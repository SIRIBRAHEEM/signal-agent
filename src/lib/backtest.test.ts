import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './agent';
import { backtestEntryConfidence, runBacktest, type PricePoint } from './backtest';
import { demoChart } from './demoData';

function points(prices: number[]): PricePoint[] {
  return prices.map((price, i) => ({ t: i * 3600_000, price }));
}

describe('backtestEntryConfidence', () => {
  it('stays flat on a flat series', () => {
    const prices = new Array(40).fill(100);
    const result = backtestEntryConfidence(prices, 30);
    expect(result.confidence).toBe(0);
  });

  it('fires on a momentum breakout', () => {
    const prices = [100, 100, 100, 100, 100, 100, 100, 100, 102, 104, 108];
    const result = backtestEntryConfidence(prices, 10);
    expect(result.confidence).toBeGreaterThanOrEqual(70);
    expect(result.reason).toContain('Momentum');
  });

  it('never exceeds 100 confidence', () => {
    const prices = [100, 100, 100, 100, 100, 100, 100, 100, 130, 160, 200];
    const result = backtestEntryConfidence(prices, 10);
    expect(result.confidence).toBeLessThanOrEqual(100);
  });
});

describe('runBacktest math', () => {
  it('makes no trades on a flat series', () => {
    const result = runBacktest(points(new Array(60).fill(100)), DEFAULT_SETTINGS, 10000);
    expect(result.trades).toHaveLength(0);
    expect(result.totalPnlUsd).toBe(0);
    expect(result.winRatePct).toBe(0);
  });

  it('books a take profit when price runs after a breakout entry', () => {
    const prices = [
      100, 100, 100, 100, 100, 100, 100, 100, 102, 104, 108, 112, 116, 121, 126, 130,
    ];
    const settings = { ...DEFAULT_SETTINGS, minConfidence: 70, takeProfitPct: 12, stopLossPct: 5 };
    const result = runBacktest(points(prices), settings, 10000);
    expect(result.trades.length).toBeGreaterThanOrEqual(1);
    const first = result.trades[0];
    expect(first.exitReason).toBe('take-profit');
    expect(first.pnlPct).toBeGreaterThanOrEqual(12);
    expect(first.pnlUsd).toBeGreaterThan(0);
    expect(result.wins).toBeGreaterThanOrEqual(1);
  });

  it('books a stop loss when price drops after entry', () => {
    const prices = [
      100, 100, 100, 100, 100, 100, 100, 100, 102, 104, 108, 100, 92, 88, 85, 84,
    ];
    const settings = { ...DEFAULT_SETTINGS, minConfidence: 70, takeProfitPct: 12, stopLossPct: 5 };
    const result = runBacktest(points(prices), settings, 10000);
    expect(result.trades.length).toBeGreaterThanOrEqual(1);
    const first = result.trades[0];
    expect(first.exitReason).toBe('stop-loss');
    expect(first.pnlPct).toBeLessThanOrEqual(-5);
    expect(first.pnlUsd).toBeLessThan(0);
  });

  it('total PnL equals the sum of trade PnL and return is relative to capital', () => {
    const result = runBacktest(demoChart('solana'), DEFAULT_SETTINGS, 10000);
    const sum = result.trades.reduce((acc, t) => acc + t.pnlUsd, 0);
    expect(Math.abs(result.totalPnlUsd - Math.round(sum * 100) / 100)).toBeLessThan(0.01);
    expect(result.totalReturnPct).toBe(Math.round((result.totalPnlUsd / 10000) * 10000) / 100);
  });

  it('win rate matches wins over total trades', () => {
    const result = runBacktest(demoChart('raydium'), DEFAULT_SETTINGS, 10000);
    if (result.trades.length > 0) {
      expect(result.winRatePct).toBe(Math.round((result.wins / result.trades.length) * 1000) / 10);
      expect(result.wins + result.losses).toBe(result.trades.length);
    }
  });

  it('sizes positions from capital and risk settings', () => {
    const prices = [
      100, 100, 100, 100, 100, 100, 100, 100, 102, 104, 108, 112, 116, 121, 126, 130,
    ];
    const settings = { ...DEFAULT_SETTINGS, minConfidence: 70, maxPositionPct: 10 };
    const result = runBacktest(points(prices), settings, 10000);
    expect(result.trades[0].sizeUsd).toBeLessThanOrEqual(1000);
    expect(result.trades[0].sizeUsd).toBeGreaterThan(0);
  });

  it('produces an equity curve with one point per candle plus the start', () => {
    const series = points(new Array(30).fill(100));
    const result = runBacktest(series, DEFAULT_SETTINGS, 5000);
    expect(result.equityCurve).toHaveLength(31);
    expect(result.equityCurve[0]).toBe(5000);
  });

  it('ends the equity curve on final capital after an end-of-data close', () => {
    const prices = [
      100, 100, 100, 100, 100, 100, 100, 100, 102, 104, 108, 110, 111,
    ];
    const settings = { ...DEFAULT_SETTINGS, minConfidence: 70, takeProfitPct: 60, stopLossPct: 30 };
    const result = runBacktest(points(prices), settings, 10000);
    expect(result.trades.length).toBeGreaterThanOrEqual(1);
    expect(result.trades[result.trades.length - 1].exitReason).toBe('end-of-data');
    expect(result.equityCurve[result.equityCurve.length - 1]).toBe(
      Math.round((10000 + result.totalPnlUsd) * 100) / 100,
    );
  });

  it('ignores zero and NaN prices instead of producing Infinity returns', () => {
    const prices = [100, 100, 100, 100, 100, 100, 100, 100, 0, Number.NaN, 108, 112, 116];
    const result = runBacktest(points(prices), DEFAULT_SETTINGS, 10000);
    expect(Number.isFinite(result.totalReturnPct)).toBe(true);
    expect(Number.isFinite(result.totalPnlUsd)).toBe(true);
    for (const value of result.equityCurve) expect(Number.isFinite(value)).toBe(true);
  });

  it('backtestEntryConfidence returns 0 when a lookback price is zero', () => {
    const prices = [100, 100, 100, 0, 100, 100, 100, 100, 102, 104, 108];
    expect(backtestEntryConfidence(prices, 10).confidence).toBe(0);
  });

  it('runs on the built-in demo series for every tracked coin without throwing', () => {
    for (const id of ['solana', 'bonk', 'tensor', 'helium']) {
      const result = runBacktest(demoChart(id), DEFAULT_SETTINGS, 10000);
      expect(result.startingCapital).toBe(10000);
      expect(Number.isFinite(result.totalReturnPct)).toBe(true);
    }
  });
});
