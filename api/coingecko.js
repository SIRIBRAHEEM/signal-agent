// Server-side CoinGecko proxy (Vercel serverless function).
//
// The CoinGecko API key lives only in the server environment variable
// COINGECKO_API_KEY. It is never sent to the browser, never bundled
// into frontend code, and never committed to git.
//
// This is not an open proxy. Only the allowlisted CoinGecko paths and
// query values below are forwarded. Everything else is rejected.

const COINGECKO_BASE = 'https://pro-api.coingecko.com/api/v3';

const ALLOWED_IDS = new Set([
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
]);

const MARKET_CHART_PATH = /^coins\/([a-z0-9-]+)\/market_chart$/;

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('x-content-type-options', 'nosniff');
  // Error responses must never be cached by the CDN: a cached 429 or
  // 502 would keep the app on demo data after CoinGecko recovers.
  if (status !== 200) {
    res.setHeader('cache-control', 'no-store');
  }
  res.end(JSON.stringify(body));
}

function parseList(value) {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const apiKey = (process.env.COINGECKO_API_KEY || '').trim();
  if (!apiKey) {
    return sendJson(res, 500, { error: 'CoinGecko API key is not set on the server' });
  }

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return sendJson(res, 400, { error: 'Bad request URL' });
  }

  const path = (url.searchParams.get('path') || '').replace(/^\/+|\/+$/g, '');
  const chartMatch = path.match(MARKET_CHART_PATH);
  const isMarkets = path === 'coins/markets';
  const isTrending = path === 'search/trending';

  if (!isMarkets && !isTrending && !chartMatch) {
    return sendJson(res, 400, { error: 'CoinGecko path not allowed' });
  }

  const upstream = new URL(COINGECKO_BASE + '/' + path);

  if (isMarkets) {
    const ids = parseList(url.searchParams.get('ids'));
    if (ids.length === 0 || ids.some((id) => !ALLOWED_IDS.has(id))) {
      return sendJson(res, 400, { error: 'CoinGecko ids not allowed' });
    }
    const vsCurrency = url.searchParams.get('vs_currency') || 'usd';
    if (vsCurrency !== 'usd') {
      return sendJson(res, 400, { error: 'CoinGecko currency not allowed' });
    }
    upstream.searchParams.set('ids', ids.join(','));
    upstream.searchParams.set('vs_currency', 'usd');
    upstream.searchParams.set('order', 'market_cap_desc');
    upstream.searchParams.set('per_page', '50');
    upstream.searchParams.set('page', '1');
    upstream.searchParams.set('sparkline', 'true');
    upstream.searchParams.set('price_change_percentage', '1h,24h,7d');
  }

  if (chartMatch) {
    const coinId = chartMatch[1];
    if (!ALLOWED_IDS.has(coinId)) {
      return sendJson(res, 400, { error: 'CoinGecko coin id not allowed' });
    }
    const vsCurrency = url.searchParams.get('vs_currency') || 'usd';
    if (vsCurrency !== 'usd') {
      return sendJson(res, 400, { error: 'CoinGecko currency not allowed' });
    }
    const days = url.searchParams.get('days') || '30';
    if (days !== '30' && days !== '7' && days !== '90') {
      return sendJson(res, 400, { error: 'CoinGecko days value not allowed' });
    }
    upstream.searchParams.set('vs_currency', 'usd');
    upstream.searchParams.set('days', days);
  }

  let upstreamRes;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    upstreamRes = await fetch(upstream, {
      headers: {
        accept: 'application/json',
        'x-cg-pro-api-key': apiKey,
      },
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    return sendJson(res, 502, { error: 'CoinGecko request could not be completed' });
  }

  if (!upstreamRes.ok) {
    clearTimeout(timer);
    const status = upstreamRes.status === 429 ? 429 : 502;
    return sendJson(res, status, {
      error: 'CoinGecko request failed with status ' + upstreamRes.status,
    });
  }

  let data;
  try {
    data = await upstreamRes.json();
  } catch {
    clearTimeout(timer);
    return sendJson(res, 502, { error: 'CoinGecko returned invalid JSON' });
  }
  clearTimeout(timer);

  // Short shared cache so repeat page loads do not burn API calls.
  res.setHeader('cache-control', 'public, s-maxage=30, stale-while-revalidate=60');
  return sendJson(res, 200, data);
}
