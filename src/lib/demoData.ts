// Built-in demo dataset. Used whenever the CoinGecko proxy is not
// reachable (no server key, local dev, rate limit) so the agent,
// paper trader, and backtester always have data to work with.
// Numbers are illustrative snapshots, clearly labelled as demo in
// the UI. Series are generated deterministically so tests and the
// backtest are stable across reloads.

import type { MarketCoin } from './agent';
import type { PricePoint } from './backtest';

export const TRACKED_IDS = [
  'solana',
  'usd-coin',
  'jupiter-exchange-solana',
  'raydium',
  'bonk',
  'dogwifcoin',
  'pyth-network',
  'jito-governance-token',
  'helium',
  'render-token',
  'arweave',
  'stepn',
  'orca',
  'marinade',
  'tensor',
] as const;

function seededSeries(seed: number, points: number, drift: number, volatility: number, start: number): number[] {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const out: number[] = [start];
  for (let i = 1; i < points; i += 1) {
    const shock = (next() - 0.5) * 2 * volatility;
    out.push(Math.max(0.0001, out[i - 1] * (1 + drift + shock)));
  }
  return out;
}

interface DemoSeed {
  id: string;
  symbol: string;
  name: string;
  price: number;
  marketCap: number;
  volume: number;
  change1h: number;
  change24h: number;
  change7d: number;
  seed: number;
  drift: number;
  volatility: number;
}

const SEEDS: DemoSeed[] = [
  { id: 'solana', symbol: 'SOL', name: 'Solana', price: 172.4, marketCap: 88_000_000_000, volume: 3_400_000_000, change1h: 0.8, change24h: 6.2, change7d: 11.5, seed: 101, drift: 0.0012, volatility: 0.02 },
  { id: 'usd-coin', symbol: 'USDC', name: 'USDC', price: 1.0, marketCap: 42_000_000_000, volume: 5_100_000_000, change1h: 0.0, change24h: 0.0, change7d: 0.0, seed: 102, drift: 0, volatility: 0.0004 },
  { id: 'jupiter-exchange-solana', symbol: 'JUP', name: 'Jupiter', price: 0.62, marketCap: 1_900_000_000, volume: 95_000_000, change1h: 1.1, change24h: 7.8, change7d: 9.4, seed: 103, drift: 0.001, volatility: 0.03 },
  { id: 'raydium', symbol: 'RAY', name: 'Raydium', price: 3.85, marketCap: 1_050_000_000, volume: 120_000_000, change1h: 0.9, change24h: 5.4, change7d: 14.2, seed: 104, drift: 0.0015, volatility: 0.035 },
  { id: 'bonk', symbol: 'BONK', name: 'Bonk', price: 0.0000214, marketCap: 1_550_000_000, volume: 210_000_000, change1h: 1.6, change24h: 9.1, change7d: 6.8, seed: 105, drift: 0.0008, volatility: 0.05 },
  { id: 'dogwifcoin', symbol: 'WIF', name: 'dogwifhat', price: 1.24, marketCap: 1_240_000_000, volume: 180_000_000, change1h: -0.4, change24h: 3.2, change7d: -4.5, seed: 106, drift: -0.0006, volatility: 0.045 },
  { id: 'pyth-network', symbol: 'PYTH', name: 'Pyth Network', price: 0.118, marketCap: 640_000_000, volume: 42_000_000, change1h: 0.6, change24h: 4.1, change7d: 12.6, seed: 107, drift: 0.0013, volatility: 0.032 },
  { id: 'jito-governance-token', symbol: 'JTO', name: 'Jito', price: 2.31, marketCap: 920_000_000, volume: 55_000_000, change1h: 0.3, change24h: 2.8, change7d: 10.9, seed: 108, drift: 0.0011, volatility: 0.028 },
  { id: 'helium', symbol: 'HNT', name: 'Helium', price: 2.84, marketCap: 520_000_000, volume: 18_000_000, change1h: -0.2, change24h: -3.4, change7d: -11.2, seed: 109, drift: -0.0014, volatility: 0.03 },
  { id: 'render-token', symbol: 'RENDER', name: 'Render', price: 3.42, marketCap: 1_780_000_000, volume: 88_000_000, change1h: 0.5, change24h: 5.9, change7d: 8.7, seed: 110, drift: 0.0009, volatility: 0.03 },
  { id: 'arweave', symbol: 'AR', name: 'Arweave', price: 6.15, marketCap: 410_000_000, volume: 22_000_000, change1h: 0.2, change24h: 1.8, change7d: -6.3, seed: 111, drift: -0.0007, volatility: 0.026 },
  { id: 'stepn', symbol: 'GMT', name: 'STEPN', price: 0.041, marketCap: 180_000_000, volume: 9_500_000, change1h: 0.4, change24h: -1.2, change7d: -9.8, seed: 112, drift: -0.001, volatility: 0.034 },
  { id: 'orca', symbol: 'ORCA', name: 'Orca', price: 1.86, marketCap: 120_000_000, volume: 14_000_000, change1h: 1.9, change24h: 11.3, change7d: 5.1, seed: 113, drift: 0.0006, volatility: 0.042 },
  { id: 'marinade', symbol: 'MNDE', name: 'Marinade', price: 0.052, marketCap: 95_000_000, volume: 4_200_000, change1h: 0.1, change24h: 0.9, change7d: 2.4, seed: 114, drift: 0.0003, volatility: 0.024 },
  { id: 'tensor', symbol: 'TNSR', name: 'Tensor', price: 0.09, marketCap: 68_000_000, volume: 11_000_000, change1h: 2.2, change24h: 13.6, change7d: -2.8, seed: 115, drift: -0.0003, volatility: 0.055 },
];

export function demoCoins(): MarketCoin[] {
  return SEEDS.map((s) => {
    const spark = seededSeries(s.seed, 168, s.drift, s.volatility, s.price / (1 + s.change7d / 100));
    const high24h = s.price * (1 + Math.abs(s.change24h) / 100) * 1.004;
    const low24h = s.price * (1 - Math.abs(s.change24h) / 100) * 0.996;
    return {
      id: s.id,
      symbol: s.symbol,
      name: s.name,
      currentPrice: s.price,
      marketCap: s.marketCap,
      totalVolume: s.volume,
      priceChange1h: s.change1h,
      priceChange24h: s.change24h,
      priceChange7d: s.change7d,
      high24h,
      low24h,
      athChangePct: -38,
      sparkline: spark,
    };
  });
}

/** 30 day hourly-ish series (720 points) for backtests in demo mode. */
export function demoChart(coinId: string): PricePoint[] {
  const seed = SEEDS.find((s) => s.id === coinId) || SEEDS[0];
  const prices = seededSeries(seed.seed * 7 + 3, 720, seed.drift, seed.volatility, seed.price);
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  return prices.map((price, i) => ({
    t: now - (prices.length - i) * hour,
    price,
  }));
}

export const DEMO_TRENDING = ['solana', 'bonk', 'tensor', 'orca', 'raydium'];
