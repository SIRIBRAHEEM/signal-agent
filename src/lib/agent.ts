// SignalAgent rules engine.
//
// Pure functions only: no network, no storage, no timers. The same
// rules drive the live signal feed, the paper trader, and the
// backtester, so what the backtest shows is what the agent would do.

export interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  currentPrice: number;
  marketCap: number;
  totalVolume: number;
  priceChange1h: number;
  priceChange24h: number;
  priceChange7d: number;
  high24h: number;
  low24h: number;
  athChangePct: number;
  sparkline: number[];
}

export type SignalKind = 'momentum' | 'volume-spike' | 'oversold-bounce' | 'trend';

export type SignalSide = 'long' | 'watch';

export interface Signal {
  id: string;
  coinId: string;
  symbol: string;
  name: string;
  kind: SignalKind;
  side: SignalSide;
  confidence: number;
  price: number;
  reasons: string[];
  createdAt: number;
}

export interface RiskSettings {
  maxPositionPct: number;
  stopLossPct: number;
  takeProfitPct: number;
  minConfidence: number;
}

export const DEFAULT_SETTINGS: RiskSettings = {
  maxPositionPct: 10,
  stopLossPct: 5,
  takeProfitPct: 12,
  minConfidence: 70,
};

export interface PaperPosition {
  id: string;
  coinId: string;
  symbol: string;
  entryPrice: number;
  sizeUsd: number;
  quantity: number;
  openedAt: number;
  signalKind: SignalKind;
  confidence: number;
  status: 'open' | 'closed';
  exitPrice?: number;
  closedAt?: number;
  closeReason?: 'stop-loss' | 'take-profit' | 'manual';
  pnlUsd?: number;
  pnlPct?: number;
}

export function clampConfidence(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Volume spike ratio: 24h volume relative to market cap, compared
 * against a baseline turnover for liquid Solana ecosystem tokens.
 * A ratio above 1.8 means turnover is running hot for that token.
 */
export function volumeSpikeRatio(coin: MarketCoin, allCoins: MarketCoin[]): number {
  const turnovers = allCoins
    .filter((c) => c.marketCap > 0 && Number.isFinite(c.totalVolume))
    .map((c) => c.totalVolume / c.marketCap)
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  if (
    turnovers.length === 0 ||
    coin.marketCap <= 0 ||
    !Number.isFinite(coin.totalVolume)
  ) {
    return 1;
  }
  const median = turnovers[Math.floor(turnovers.length / 2)];
  if (!Number.isFinite(median) || median <= 0) return 1;
  const ratio = coin.totalVolume / coin.marketCap / median;
  return Number.isFinite(ratio) ? ratio : 1;
}

export function isVolumeSpike(coin: MarketCoin, allCoins: MarketCoin[]): boolean {
  return volumeSpikeRatio(coin, allCoins) >= 1.8;
}

/**
 * RSI proxy from the 7 day sparkline: share of up moves weighted by
 * size. Returns 0-100. Below 30 reads oversold, above 70 overbought.
 */
export function rsiProxy(sparkline: number[]): number {
  const clean = sparkline.filter((v) => Number.isFinite(v));
  if (clean.length < 3) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < clean.length; i += 1) {
    const diff = clean[i] - clean[i - 1];
    if (diff >= 0) gains += diff;
    else losses += -diff;
  }
  const total = gains + losses;
  if (!Number.isFinite(total) || total === 0) return 50;
  return clampConfidence((gains / total) * 100);
}

function distanceFromHighPct(coin: MarketCoin): number {
  if (coin.high24h <= 0) return 0;
  return ((coin.currentPrice - coin.high24h) / coin.high24h) * 100;
}

function fmtPct(value: number): string {
  if (!Number.isFinite(value)) return '0.0%';
  const rounded = Math.round(value * 10) / 10;
  const clean = rounded === 0 ? 0 : rounded;
  const sign = clean > 0 ? '+' : '';
  return sign + clean.toFixed(1) + '%';
}

let signalCounter = 0;

function makeSignal(
  coin: MarketCoin,
  kind: SignalKind,
  side: SignalSide,
  confidence: number,
  reasons: string[],
  now: number,
): Signal {
  signalCounter += 1;
  return {
    id: coin.id + '-' + kind + '-' + now + '-' + signalCounter,
    coinId: coin.id,
    symbol: coin.symbol.toUpperCase(),
    name: coin.name,
    kind,
    side,
    confidence: clampConfidence(confidence),
    price: coin.currentPrice,
    reasons,
    createdAt: now,
  };
}

/**
 * Scan the market snapshot and return every signal the rules fire.
 * A coin can fire more than one signal kind; the strongest one is
 * what the paper trader acts on.
 */
export function detectSignals(coins: MarketCoin[], now: number = Date.now()): Signal[] {
  const signals: Signal[] = [];

  for (const coin of coins) {
    if (
      !Number.isFinite(coin.currentPrice) ||
      coin.currentPrice <= 0 ||
      !Number.isFinite(coin.marketCap) ||
      coin.marketCap <= 0
    ) {
      continue;
    }

    const spikeRatio = volumeSpikeRatio(coin, coins);
    const rsi = rsiProxy(coin.sparkline);
    const fromHigh = distanceFromHighPct(coin);

    // Momentum: strong 24h move with 1h confirmation, not already
    // pinned at the 24h high where entries chase.
    if (coin.priceChange24h >= 5 && coin.priceChange1h >= 0.5) {
      const base = 55 + Math.min(25, coin.priceChange24h * 1.2);
      const bonus = spikeRatio >= 1.5 ? 8 : 0;
      const penalty = fromHigh > -0.5 ? 8 : 0;
      signals.push(
        makeSignal(coin, 'momentum', 'long', base + bonus - penalty, [
          '24h move ' + fmtPct(coin.priceChange24h) + ' with 1h still rising ' + fmtPct(coin.priceChange1h),
          spikeRatio >= 1.5
            ? 'Volume running ' + spikeRatio.toFixed(1) + 'x the ecosystem median turnover'
            : 'Volume steady at ' + spikeRatio.toFixed(1) + 'x median turnover',
          fromHigh > -0.5
            ? 'Price is at the 24h high, entry is late so confidence is trimmed'
            : 'Price is ' + Math.abs(fromHigh).toFixed(1) + '% below the 24h high, room before resistance',
        ], now),
      );
    }

    // Volume spike: turnover far above the ecosystem median while
    // price holds up. Early attention often shows in volume first.
    if (spikeRatio >= 1.8 && coin.priceChange24h >= -2) {
      const base = 50 + Math.min(30, (spikeRatio - 1.8) * 12);
      const bonus = coin.priceChange24h >= 3 ? 10 : 0;
      signals.push(
        makeSignal(coin, 'volume-spike', coin.priceChange24h >= 3 ? 'long' : 'watch', base + bonus, [
          '24h volume is ' + spikeRatio.toFixed(1) + 'x the median turnover across tracked tokens',
          'Price holding ' + fmtPct(coin.priceChange24h) + ' on the day while volume expands',
          'Watch for follow-through before sizing up',
        ], now),
      );
    }

    // Oversold bounce: RSI proxy washed out, deep below the high,
    // with the first green 1h candle as a turn signal.
    if (rsi <= 32 && coin.priceChange7d <= -8 && coin.priceChange1h > 0) {
      const base = 52 + Math.min(28, (32 - rsi) * 1.4 + Math.abs(coin.priceChange7d) * 0.5);
      signals.push(
        makeSignal(coin, 'oversold-bounce', 'long', base, [
          'RSI proxy at ' + rsi + ', washed out after a ' + fmtPct(coin.priceChange7d) + ' week',
          'First green hour ' + fmtPct(coin.priceChange1h) + ' suggests sellers are easing',
          'Bounce setups fail fast, stop loss stays tight',
        ], now),
      );
    }

    // Trend: 7d and 24h aligned up with a healthy RSI, the steady
    // continuation setup rather than a spike.
    if (coin.priceChange7d >= 8 && coin.priceChange24h >= 2 && rsi >= 45 && rsi <= 72) {
      const base = 58 + Math.min(24, coin.priceChange7d * 0.8);
      signals.push(
        makeSignal(coin, 'trend', 'long', base, [
          '7d trend ' + fmtPct(coin.priceChange7d) + ' and 24h ' + fmtPct(coin.priceChange24h) + ' pointing the same way',
          'RSI proxy at ' + rsi + ', strong but not stretched',
          'Continuation setup while the trend holds',
        ], now),
      );
    }
  }

  return signals.sort((a, b) => b.confidence - a.confidence);
}

/** Strongest long signal per coin, used by the paper trader. */
export function strongestLongPerCoin(signals: Signal[]): Map<string, Signal> {
  const best = new Map<string, Signal>();
  for (const signal of signals) {
    if (signal.side !== 'long') continue;
    const current = best.get(signal.coinId);
    if (!current || signal.confidence > current.confidence) {
      best.set(signal.coinId, signal);
    }
  }
  return best;
}

/**
 * Position size in USD for a new paper trade. The risk budget is
 * maxPositionPct of the portfolio, scaled down for lower confidence
 * signals so a 70 confidence trade risks less than a 95 one.
 */
export function positionSizeUsd(
  portfolioUsd: number,
  settings: RiskSettings,
  confidence: number,
): number {
  if (!Number.isFinite(portfolioUsd) || portfolioUsd <= 0) return 0;
  const pct = Number.isFinite(settings.maxPositionPct)
    ? Math.max(0, Math.min(100, settings.maxPositionPct))
    : 0;
  const maxUsd = (portfolioUsd * pct) / 100;
  const scale = clampConfidence(confidence) / 100;
  return Math.round(maxUsd * scale * 100) / 100;
}

export function pnlFor(position: PaperPosition, currentPrice: number): { pnlUsd: number; pnlPct: number } {
  if (
    position.entryPrice <= 0 ||
    !Number.isFinite(position.entryPrice) ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0 ||
    !Number.isFinite(position.sizeUsd)
  ) {
    return { pnlUsd: 0, pnlPct: 0 };
  }
  const pnlPct = ((currentPrice - position.entryPrice) / position.entryPrice) * 100;
  const pnlUsd = position.sizeUsd * (pnlPct / 100);
  return {
    pnlUsd: Math.round(pnlUsd * 100) / 100,
    pnlPct: Math.round(pnlPct * 100) / 100,
  };
}

export function closeReasonFor(
  position: PaperPosition,
  currentPrice: number,
  settings: RiskSettings,
): 'stop-loss' | 'take-profit' | null {
  const { pnlPct } = pnlFor(position, currentPrice);
  if (pnlPct <= -settings.stopLossPct) return 'stop-loss';
  if (pnlPct >= settings.takeProfitPct) return 'take-profit';
  return null;
}

let positionCounter = 0;

export function openPosition(
  signal: Signal,
  portfolioUsd: number,
  settings: RiskSettings,
  now: number = Date.now(),
): PaperPosition {
  const sizeUsd = positionSizeUsd(portfolioUsd, settings, signal.confidence);
  positionCounter += 1;
  return {
    id: 'pos-' + signal.coinId + '-' + now + '-' + positionCounter,
    coinId: signal.coinId,
    symbol: signal.symbol,
    entryPrice: signal.price,
    sizeUsd,
    quantity: signal.price > 0 ? sizeUsd / signal.price : 0,
    openedAt: now,
    signalKind: signal.kind,
    confidence: signal.confidence,
    status: 'open',
  };
}

export function closePosition(
  position: PaperPosition,
  exitPrice: number,
  reason: 'stop-loss' | 'take-profit' | 'manual',
  now: number = Date.now(),
): PaperPosition {
  const { pnlUsd, pnlPct } = pnlFor(position, exitPrice);
  return {
    ...position,
    status: 'closed',
    exitPrice,
    closedAt: now,
    closeReason: reason,
    pnlUsd,
    pnlPct,
  };
}

export interface PortfolioStats {
  openCount: number;
  closedCount: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  winRatePct: number;
  totalPnlUsd: number;
}

export function portfolioStats(
  positions: PaperPosition[],
  priceByCoin: Map<string, number>,
): PortfolioStats {
  let realized = 0;
  let unrealized = 0;
  let wins = 0;
  let closed = 0;
  let open = 0;
  for (const position of positions) {
    if (position.status === 'closed') {
      closed += 1;
      realized += position.pnlUsd || 0;
      if ((position.pnlUsd || 0) > 0) wins += 1;
    } else {
      open += 1;
      const price = priceByCoin.get(position.coinId);
      if (price !== undefined) unrealized += pnlFor(position, price).pnlUsd;
    }
  }
  return {
    openCount: open,
    closedCount: closed,
    realizedPnlUsd: Math.round(realized * 100) / 100,
    unrealizedPnlUsd: Math.round(unrealized * 100) / 100,
    winRatePct: closed === 0 ? 0 : Math.round((wins / closed) * 1000) / 10,
    totalPnlUsd: Math.round((realized + unrealized) * 100) / 100,
  };
}
