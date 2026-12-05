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

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toMarketCoin(raw: RawMarket): MarketCoin | null {
  const price = finiteOr(raw.current_price, 0);
  if (!raw.id || !raw.symbol || !raw.name || price <= 0) return null;
  return {
    id: raw.id,
    symbol: raw.symbol.toUpperCase(),
    name: raw.name,
    image: raw.image,
    currentPrice: price,
    marketCap: finiteOr(raw.market_cap, 0),
    totalVolume: finiteOr(raw.total_volume, 0),
    priceChange1h: finiteOr(raw.price_change_percentage_1h_in_currency, 0),
    priceChange24h: finiteOr(
      raw.price_change_percentage_24h_in_currency ?? raw.price_change_percentage_24h,
      0,
    ),
    priceChange7d: finiteOr(raw.price_change_percentage_7d_in_currency, 0),
    high24h: finiteOr(raw.high_24h, price),
    low24h: finiteOr(raw.low_24h, price),
    athChangePct: finiteOr(raw.ath_change_percentage, 0),
    sparkline: (raw.sparkline_in_7d?.price || []).filter(
      (v) => Number.isFinite(v) && v > 0,
    ),
  };
}

async function proxyGet(params: Record<string, string>): Promise<unknown> {
  const query = new URLSearchParams(params).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('/api/coingecko?' + query, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error('Proxy returned status ' + res.status);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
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
    const coins = data
      .map(toMarketCoin)
      .filter((c): c is MarketCoin => c !== null);
    if (coins.length === 0) {
      throw new Error('No usable markets response');
    }
    return {
      coins,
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
    const prices = (data.prices || []).filter(
      ([t, price]) => Number.isFinite(t) && Number.isFinite(price) && price > 0,
    );
    if (prices.length < 30) throw new Error('Chart too short');
    prices.sort((a, b) => a[0] - b[0]);
    const volumes = new Map(
      (data.total_volumes || [])
        .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v))
        .map(([t, v]) => [t, v]),
    );
    return {
      points: prices.map(([t, price]) => ({ t, price, volume: volumes.get(t) })),
      source: 'live',
    };
  } catch {
    return { points: demoChart(coinId), source: 'demo' };
  }
}
