// Data layer. Talks to the server-side CoinGecko proxy only.
// The browser never sees an API key. When the proxy is missing or
// fails, callers fall back to the built-in demo dataset and the UI
// shows a DEMO badge instead of LIVE.

import type { MarketCoin } from './lib/agent';
import type { PricePoint } from './lib/backtest';
import { TRACKED_IDS, demoChart, demoCoins, DEMO_TRENDING } from './lib/demoData';

export type DataSource = 'live' | 'demo';

export interface MarketsResult {
  coins: MarketCoin[];
  source: DataSource;
  fetchedAt: number;
  note: string;
}

interface RawMarket {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  current_price: number;
  market_cap: number;
  total_volume: number;
  price_change_percentage_1h_in_currency?: number | null;
  price_change_percentage_24h_in_currency?: number | null;
  price_change_percentage_7d_in_currency?: number | null;
  price_change_percentage_24h?: number | null;
  high_24h: number;
  low_24h: number;
  ath_change_percentage?: number | null;
  sparkline_in_7d?: { price: number[] };
}

function toMarketCoin(raw: RawMarket): MarketCoin {
  return {
    id: raw.id,
    symbol: (raw.symbol || '').toUpperCase(),
    name: raw.name,
    image: raw.image,
    currentPrice: raw.current_price || 0,
    marketCap: raw.market_cap || 0,
    totalVolume: raw.total_volume || 0,
    priceChange1h: raw.price_change_percentage_1h_in_currency ?? 0,
    priceChange24h: raw.price_change_percentage_24h_in_currency ?? raw.price_change_percentage_24h ?? 0,
    priceChange7d: raw.price_change_percentage_7d_in_currency ?? 0,
    high24h: raw.high_24h || raw.current_price || 0,
    low24h: raw.low_24h || raw.current_price || 0,
    athChangePct: raw.ath_change_percentage ?? 0,
    sparkline: raw.sparkline_in_7d?.price || [],
  };
}

async function proxyGet(params: Record<string, string>): Promise<unknown> {
  const query = new URLSearchParams(params).toString();
  const res = await fetch('/api/coingecko?' + query, {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('Proxy returned status ' + res.status);
  }
  return res.json();
}

export async function fetchMarkets(): Promise<MarketsResult> {
  try {
    const data = (await proxyGet({
      path: 'coins/markets',
      ids: TRACKED_IDS.join(','),
      vs_currency: 'usd',
    })) as RawMarket[];
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('Empty markets response');
    }
    return {
      coins: data.map(toMarketCoin),
      source: 'live',
      fetchedAt: Date.now(),
      note: 'Live CoinGecko data through the server proxy',
    };
  } catch {
    return {
      coins: demoCoins(),
      source: 'demo',
      fetchedAt: Date.now(),
      note: 'Demo dataset in use. Set COINGECKO_API_KEY on the server for live data.',
    };
  }
}

export async function fetchTrending(): Promise<{ ids: string[]; source: DataSource }> {
  try {
    const data = (await proxyGet({ path: 'search/trending' })) as {
      coins?: Array<{ item?: { id?: string } }>;
    };
    const ids = (data.coins || [])
      .map((entry) => entry.item?.id || '')
      .filter((id) => (TRACKED_IDS as readonly string[]).includes(id));
    return { ids: ids.length ? ids : DEMO_TRENDING, source: ids.length ? 'live' : 'demo' };
  } catch {
    return { ids: DEMO_TRENDING, source: 'demo' };
  }
}

export async function fetchChart(coinId: string): Promise<{ points: PricePoint[]; source: DataSource }> {
  try {
    const data = (await proxyGet({
      path: 'coins/' + coinId + '/market_chart',
      vs_currency: 'usd',
      days: '30',
    })) as { prices?: Array<[number, number]>; total_volumes?: Array<[number, number]> };
    const prices = data.prices || [];
    if (prices.length < 30) throw new Error('Chart too short');
    const volumes = new Map((data.total_volumes || []).map(([t, v]) => [t, v]));
    return {
      points: prices.map(([t, price]) => ({ t, price, volume: volumes.get(t) })),
      source: 'live',
    };
  } catch {
    return { points: demoChart(coinId), source: 'demo' };
  }
}
