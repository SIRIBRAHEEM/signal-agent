// Backtester: replays the same signal rules over a 30 day price
// series, one candle at a time, with the same stop loss and take
// profit exits the paper trader uses. No lookahead: a decision at
// candle i only uses prices up to candle i.

import { clampConfidence, positionSizeUsd, type RiskSettings } from './agent';

export interface PricePoint {
  t: number;
  price: number;
  volume?: number;
}

export interface BacktestTrade {
  entryIndex: number;
  exitIndex: number;
  entryPrice: number;
  exitPrice: number;
  sizeUsd: number;
  pnlUsd: number;
  pnlPct: number;
  exitReason: 'stop-loss' | 'take-profit' | 'end-of-data';
  entryReason: string;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  totalReturnPct: number;
  totalPnlUsd: number;
  winRatePct: number;
  wins: number;
  losses: number;
  bestTradePct: number;
  worstTradePct: number;
  equityCurve: number[];
  startingCapital: number;
}

function sma(values: number[], endExclusive: number, period: number): number | null {
  if (endExclusive < period) return null;
  let sum = 0;
  for (let i = endExclusive - period; i < endExclusive; i += 1) sum += values[i];
  return sum / period;
}

function rsiFromSeries(prices: number[], endExclusive: number, period: number): number {
  const start = Math.max(1, endExclusive - period);
  let gains = 0;
  let losses = 0;
  for (let i = start; i < endExclusive; i += 1) {
    const diff = prices[i] - prices[i - 1];
    if (diff >= 0) gains += diff;
    else losses += -diff;
  }
  const total = gains + losses;
  if (total === 0) return 50;
  return clampConfidence((gains / total) * 100);
}

/**
 * Entry rules mirrored from the live engine, expressed on a price
 * series: trend continuation (price above the 7 period average with
 * 24h-style momentum), momentum breakout (3 period return strong),
 * and oversold bounce (RSI proxy washed out then a green candle).
 * Returns a confidence score, or 0 for no entry.
 */
export function backtestEntryConfidence(prices: number[], index: number): { confidence: number; reason: string } {
  if (index < 8 || index >= prices.length) return { confidence: 0, reason: '' };
  const denominators = [prices[index - 1], prices[index - 3], prices[index - 7]];
  if (
    !Number.isFinite(prices[index]) ||
    prices[index] <= 0 ||
    denominators.some((d) => !Number.isFinite(d) || d <= 0)
  ) {
    return { confidence: 0, reason: '' };
  }
  const price = prices[index];
  const prev = prices[index - 1];
  const dayMove = ((price - prices[index - 1]) / prices[index - 1]) * 100;
  const threeMove = ((price - prices[index - 3]) / prices[index - 3]) * 100;
  const sevenMove = ((price - prices[index - 7]) / prices[index - 7]) * 100;
  const average7 = sma(prices, index + 1, 7);
  const rsi = rsiFromSeries(prices, index + 1, 14);

  if (rsi <= 32 && price > prev && sevenMove <= -5) {
    return {
      confidence: clampConfidence(58 + (32 - rsi) * 1.2),
      reason: 'Oversold bounce, RSI proxy ' + rsi,
    };
  }
  if (threeMove >= 6 && dayMove > 0) {
    return {
      confidence: clampConfidence(60 + Math.min(30, threeMove * 2)),
      reason: 'Momentum breakout, 3 period move +' + threeMove.toFixed(1) + '%',
    };
  }
  if (average7 !== null && price > average7 && sevenMove >= 4 && rsi >= 45 && rsi <= 72) {
    return {
      confidence: clampConfidence(58 + Math.min(26, sevenMove * 1.6)),
      reason: 'Trend continuation above the 7 period average',
    };
  }
  return { confidence: 0, reason: '' };
}

export function runBacktest(
  points: PricePoint[],
  settings: RiskSettings,
  startingCapital: number = 10000,
): BacktestResult {
  const prices = points
    .map((p) => p.price)
    .filter((price) => Number.isFinite(price) && price > 0);
  const trades: BacktestTrade[] = [];
  const equityCurve: number[] = [startingCapital];
  let capital = startingCapital;
  let open: { entryIndex: number; entryPrice: number; sizeUsd: number; reason: string } | null = null;

  const closeTrade = (exitIndex: number, reason: BacktestTrade['exitReason']) => {
    if (!open) return;
    const exitPrice = prices[exitIndex];
    const pnlPct = ((exitPrice - open.entryPrice) / open.entryPrice) * 100;
    const pnlUsd = Math.round(open.sizeUsd * (pnlPct / 100) * 100) / 100;
    capital += pnlUsd;
    trades.push({
      entryIndex: open.entryIndex,
      exitIndex,
      entryPrice: open.entryPrice,
      exitPrice,
      sizeUsd: open.sizeUsd,
      pnlUsd,
      pnlPct: Math.round(pnlPct * 100) / 100,
      exitReason: reason,
      entryReason: open.reason,
    });
    open = null;
  };

  for (let i = 0; i < prices.length; i += 1) {
    if (open) {
      const pnlPct = ((prices[i] - open.entryPrice) / open.entryPrice) * 100;
      if (pnlPct <= -settings.stopLossPct) closeTrade(i, 'stop-loss');
      else if (pnlPct >= settings.takeProfitPct) closeTrade(i, 'take-profit');
    }
    if (!open && i < prices.length - 1) {
      const { confidence, reason } = backtestEntryConfidence(prices, i);
      if (confidence >= settings.minConfidence) {
        open = {
          entryIndex: i,
          entryPrice: prices[i],
          sizeUsd: positionSizeUsd(capital, settings, confidence),
          reason,
        };
      }
    }
    equityCurve.push(Math.round(capital * 100) / 100);
  }

  if (open) {
    closeTrade(prices.length - 1, 'end-of-data');
    // The final candle pushed its equity point before this close,
    // so refresh it or the curve ends on stale capital.
    equityCurve[equityCurve.length - 1] = Math.round(capital * 100) / 100;
  }

  const wins = trades.filter((t) => t.pnlUsd > 0).length;
  const losses = trades.filter((t) => t.pnlUsd <= 0).length;
  const totalPnlUsd = Math.round(trades.reduce((sum, t) => sum + t.pnlUsd, 0) * 100) / 100;
  const pcts = trades.map((t) => t.pnlPct);

  return {
    trades,
    totalReturnPct: startingCapital > 0 ? Math.round((totalPnlUsd / startingCapital) * 10000) / 100 : 0,
    totalPnlUsd,
    winRatePct: trades.length === 0 ? 0 : Math.round((wins / trades.length) * 1000) / 10,
    wins,
    losses,
    bestTradePct: pcts.length ? Math.max(...pcts) : 0,
    worstTradePct: pcts.length ? Math.min(...pcts) : 0,
    equityCurve,
    startingCapital,
  };
}
