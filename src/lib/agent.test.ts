import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  clampConfidence,
  closePosition,
  closeReasonFor,
  detectSignals,
  isVolumeSpike,
  openPosition,
  pnlFor,
  portfolioStats,
  positionSizeUsd,
  rsiProxy,
  strongestLongPerCoin,
  volumeSpikeRatio,
  type MarketCoin,
  type Signal,
} from './agent';
import { demoCoins } from './demoData';

function coin(overrides: Partial<MarketCoin>): MarketCoin {
  return {
    id: 'solana',
    symbol: 'SOL',
    name: 'Solana',
    currentPrice: 100,
    marketCap: 1_000_000_000,
    totalVolume: 50_000_000,
    priceChange1h: 0,
    priceChange24h: 0,
    priceChange7d: 0,
    high24h: 101,
    low24h: 99,
    athChangePct: -40,
    sparkline: [100, 100, 100, 100],
    ...overrides,
  };
}

describe('clampConfidence', () => {
  it('keeps confidence inside 0 to 100', () => {
    expect(clampConfidence(-5)).toBe(0);
    expect(clampConfidence(0)).toBe(0);
    expect(clampConfidence(55.4)).toBe(55);
    expect(clampConfidence(100)).toBe(100);
    expect(clampConfidence(240)).toBe(100);
    expect(clampConfidence(Number.NaN)).toBe(0);
  });
});

describe('signal generation', () => {
  it('fires a momentum signal on a strong 24h move with 1h confirmation', () => {
    const hot = coin({ priceChange24h: 8, priceChange1h: 1.2, high24h: 104 });
    const signals = detectSignals([hot], 1000);
    const momentum = signals.find((s) => s.kind === 'momentum');
    expect(momentum).toBeDefined();
    expect(momentum?.side).toBe('long');
    expect(momentum?.reasons.length).toBeGreaterThan(0);
  });

  it('does not fire momentum when the 1h move is negative', () => {
    const fading = coin({ priceChange24h: 8, priceChange1h: -1.5 });
    const signals = detectSignals([fading], 1000);
    expect(signals.find((s) => s.kind === 'momentum')).toBeUndefined();
  });

  it('fires a trend signal when 7d and 24h align with a healthy RSI', () => {
    const rising = coin({
      priceChange7d: 12,
      priceChange24h: 3,
      sparkline: [90, 93, 91, 94, 92, 95, 93, 96, 94, 97, 95, 98],
    });
    const signals = detectSignals([rising], 1000);
    expect(signals.find((s) => s.kind === 'trend')).toBeDefined();
  });

  it('fires an oversold bounce when RSI is washed out and the hour turns green', () => {
    const washed = coin({
      priceChange7d: -14,
      priceChange1h: 0.6,
      sparkline: [120, 115, 110, 108, 105, 103, 102, 101, 100.5, 100.8],
    });
    const signals = detectSignals([washed], 1000);
    expect(signals.find((s) => s.kind === 'oversold-bounce')).toBeDefined();
  });

  it('keeps every confidence score inside 0 to 100 on the demo dataset', () => {
    const signals = detectSignals(demoCoins(), 1000);
    expect(signals.length).toBeGreaterThan(0);
    for (const signal of signals) {
      expect(signal.confidence).toBeGreaterThanOrEqual(0);
      expect(signal.confidence).toBeLessThanOrEqual(100);
    }
  });

  it('sorts signals by confidence descending', () => {
    const signals = detectSignals(demoCoins(), 1000);
    for (let i = 1; i < signals.length; i += 1) {
      expect(signals[i - 1].confidence).toBeGreaterThanOrEqual(signals[i].confidence);
    }
  });

  it('skips coins with no price or no market cap', () => {
    const dead = coin({ currentPrice: 0, priceChange24h: 20, priceChange1h: 2 });
    expect(detectSignals([dead], 1000)).toHaveLength(0);
  });
});

describe('volume spike detection', () => {
  it('flags a coin whose turnover is far above the ecosystem median', () => {
    const quiet = coin({ id: 'a', totalVolume: 10_000_000, marketCap: 1_000_000_000 });
    const quiet2 = coin({ id: 'b', totalVolume: 12_000_000, marketCap: 1_000_000_000 });
    const loud = coin({ id: 'c', totalVolume: 90_000_000, marketCap: 1_000_000_000 });
    const all = [quiet, quiet2, loud];
    expect(volumeSpikeRatio(loud, all)).toBeGreaterThan(1.8);
    expect(isVolumeSpike(loud, all)).toBe(true);
    expect(isVolumeSpike(quiet, all)).toBe(false);
  });

  it('fires a volume-spike signal for the loud coin', () => {
    const quiet = coin({ id: 'a', totalVolume: 10_000_000, marketCap: 1_000_000_000 });
    const quiet2 = coin({ id: 'b', totalVolume: 12_000_000, marketCap: 1_000_000_000 });
    const loud = coin({
      id: 'c',
      totalVolume: 90_000_000,
      marketCap: 1_000_000_000,
      priceChange24h: 4,
    });
    const signals = detectSignals([quiet, quiet2, loud], 1000);
    const spike = signals.find((s) => s.kind === 'volume-spike' && s.coinId === 'c');
    expect(spike).toBeDefined();
    expect(spike?.side).toBe('long');
  });

  it('marks a spike with flat price as watch only', () => {
    const quiet = coin({ id: 'a', totalVolume: 10_000_000, marketCap: 1_000_000_000 });
    const quiet2 = coin({ id: 'b', totalVolume: 12_000_000, marketCap: 1_000_000_000 });
    const loud = coin({ id: 'c', totalVolume: 90_000_000, marketCap: 1_000_000_000, priceChange24h: 0.5 });
    const signals = detectSignals([quiet, quiet2, loud], 1000);
    const spike = signals.find((s) => s.kind === 'volume-spike' && s.coinId === 'c');
    expect(spike?.side).toBe('watch');
  });
});

describe('rsiProxy', () => {
  it('reads high on a steady climb and low on a steady fall', () => {
    expect(rsiProxy([1, 2, 3, 4, 5, 6])).toBe(100);
    expect(rsiProxy([6, 5, 4, 3, 2, 1])).toBe(0);
    expect(rsiProxy([5, 5, 5])).toBe(50);
  });

  it('ignores non-finite sparkline points instead of reading 0', () => {
    expect(rsiProxy([100, Number.NaN, 90])).toBe(50);
    expect(rsiProxy([1, 2, Number.NaN, 4, 5, 6])).toBe(100);
  });
});

describe('bad data guards', () => {
  it('skips coins with a NaN price in detectSignals', () => {
    const bad = coin({ currentPrice: Number.NaN, priceChange24h: 20, priceChange1h: 2 });
    expect(detectSignals([bad], 1000)).toHaveLength(0);
  });

  it('volumeSpikeRatio returns 1 for NaN volume', () => {
    const bad = coin({ totalVolume: Number.NaN });
    expect(volumeSpikeRatio(bad, [bad, coin({ id: 'b' })])).toBe(1);
  });

  it('positionSizeUsd returns 0 for a NaN portfolio', () => {
    expect(positionSizeUsd(Number.NaN, DEFAULT_SETTINGS, 90)).toBe(0);
    expect(positionSizeUsd(-100, DEFAULT_SETTINGS, 90)).toBe(0);
  });

  it('pnlFor returns zeros for a NaN current price', () => {
    const signal: Signal = {
      id: 'sig-nan',
      coinId: 'solana',
      symbol: 'SOL',
      name: 'Solana',
      kind: 'momentum',
      side: 'long',
      confidence: 80,
      price: 100,
      reasons: ['test'],
      createdAt: 1000,
    };
    const position = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    expect(pnlFor(position, Number.NaN)).toEqual({ pnlUsd: 0, pnlPct: 0 });
    expect(closeReasonFor(position, Number.NaN, DEFAULT_SETTINGS)).toBeNull();
  });

  it('openPosition gives unique ids in the same millisecond', () => {
    const signal: Signal = {
      id: 'sig-id',
      coinId: 'solana',
      symbol: 'SOL',
      name: 'Solana',
      kind: 'trend',
      side: 'long',
      confidence: 80,
      price: 100,
      reasons: ['test'],
      createdAt: 1000,
    };
    const a = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    const b = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    expect(a.id).not.toBe(b.id);
  });
});

describe('position sizing by risk settings', () => {
  it('sizes at maxPositionPct of portfolio scaled by confidence', () => {
    const settings = { ...DEFAULT_SETTINGS, maxPositionPct: 10 };
    expect(positionSizeUsd(10000, settings, 100)).toBe(1000);
    expect(positionSizeUsd(10000, settings, 50)).toBe(500);
    expect(positionSizeUsd(10000, settings, 0)).toBe(0);
  });

  it('respects a tighter max position setting', () => {
    const settings = { ...DEFAULT_SETTINGS, maxPositionPct: 4 };
    expect(positionSizeUsd(10000, settings, 100)).toBe(400);
  });
});

describe('paper positions and PnL', () => {
  const signal: Signal = {
    id: 'sig-1',
    coinId: 'solana',
    symbol: 'SOL',
    name: 'Solana',
    kind: 'momentum',
    side: 'long',
    confidence: 80,
    price: 100,
    reasons: ['test'],
    createdAt: 1000,
  };

  it('opens a position sized from the signal confidence', () => {
    const position = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    expect(position.sizeUsd).toBe(800);
    expect(position.quantity).toBe(8);
    expect(position.status).toBe('open');
  });

  it('computes PnL in USD and percent', () => {
    const position = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    const up = pnlFor(position, 110);
    expect(up.pnlPct).toBe(10);
    expect(up.pnlUsd).toBe(80);
    const down = pnlFor(position, 95);
    expect(down.pnlPct).toBe(-5);
    expect(down.pnlUsd).toBe(-40);
  });

  it('closes on stop loss and take profit rules', () => {
    const position = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    expect(closeReasonFor(position, 94, DEFAULT_SETTINGS)).toBe('stop-loss');
    expect(closeReasonFor(position, 113, DEFAULT_SETTINGS)).toBe('take-profit');
    expect(closeReasonFor(position, 104, DEFAULT_SETTINGS)).toBeNull();
  });

  it('records exit price, reason and PnL when closing', () => {
    const position = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    const closed = closePosition(position, 112, 'take-profit', 3000);
    expect(closed.status).toBe('closed');
    expect(closed.exitPrice).toBe(112);
    expect(closed.pnlPct).toBe(12);
    expect(closed.pnlUsd).toBe(96);
  });

  it('aggregates portfolio stats across open and closed positions', () => {
    const winner = closePosition(openPosition(signal, 10000, DEFAULT_SETTINGS, 2000), 110, 'manual', 3000);
    const loser = closePosition(openPosition(signal, 10000, DEFAULT_SETTINGS, 2000), 90, 'manual', 3000);
    const openPos = openPosition(signal, 10000, DEFAULT_SETTINGS, 2000);
    const stats = portfolioStats([winner, loser, openPos], new Map([['solana', 105]]));
    expect(stats.openCount).toBe(1);
    expect(stats.closedCount).toBe(2);
    expect(stats.realizedPnlUsd).toBe(0);
    expect(stats.winRatePct).toBe(50);
    expect(stats.unrealizedPnlUsd).toBe(40);
  });
});

describe('strongestLongPerCoin', () => {
  it('keeps only the highest confidence long signal per coin', () => {
    const base: Signal = {
      id: 'a',
      coinId: 'solana',
      symbol: 'SOL',
      name: 'Solana',
      kind: 'trend',
      side: 'long',
      confidence: 60,
      price: 100,
      reasons: [],
      createdAt: 1,
    };
    const stronger = { ...base, id: 'b', confidence: 85 };
    const watch = { ...base, id: 'c', confidence: 99, side: 'watch' as const };
    const best = strongestLongPerCoin([base, stronger, watch]);
    expect(best.get('solana')?.id).toBe('b');
    expect(best.size).toBe(1);
  });
});
