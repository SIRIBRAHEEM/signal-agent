# SignalAgent

SignalAgent is an autonomous market agent for the Solana ecosystem. It watches
CoinGecko market data for 15 tracked Solana ecosystem tokens, runs a transparent
rules engine to generate trading signals with reasons and confidence scores,
paper trades the strongest setups under user-set risk rules, and backtests the
same rules on 30 day chart data. Everything runs in the browser: no wallet, no
real orders, no paid services.

Built for the Long Tail AI Agents track.

## What it does

- Watches CoinGecko data: trending tokens, top movers, and volume spikes from
  the `coins/markets` endpoint, with a trending cross-check from
  `search/trending`.
- Generates four kinds of signals, each with plain-language reasons and a
  0-100 confidence score:
  - Momentum: strong 24h move with 1h confirmation.
  - Volume spike: 24h turnover far above the ecosystem median.
  - Oversold bounce: washed-out RSI proxy after a deep weekly drop, with the
    first green hour as a turn signal.
  - Trend: 7d and 24h moves aligned with a healthy RSI proxy.
- Agent log: every scan step is written to a timestamped log so the user can
  see exactly what the agent checked and decided.
- Paper auto-trade: when enabled, the agent opens paper positions on long
  signals that clear the minimum confidence threshold, tracks live PnL, and
  closes positions on stop loss or take profit rules. Positions can also be
  closed manually.
- Backtest: replays the same entry and exit rules over 30 days of
  `market_chart` data, candle by candle with no lookahead, and reports trades,
  win rate, total return, best and worst trade, and an equity curve.
- Risk settings: max position size as a percent of portfolio, stop loss
  percent, take profit percent, and minimum confidence. Position size scales
  with signal confidence.
- Scan controls: a Scan now button plus an optional auto scan every 60
  seconds.

## Data and the LIVE badge

Market data comes from CoinGecko through a server-side proxy
(`api/coingecko.js`, a Vercel serverless function). The API key lives only in
the server environment variable `COINGECKO_API_KEY`; it is never sent to the
browser and never appears in the frontend code. The proxy is an allowlist, not
an open relay: only `coins/markets`, `coins/{id}/market_chart`, and
`search/trending` for the 15 tracked token ids are forwarded, GET only, with an
8 second timeout and generic error responses.

The header shows a LIVE badge only when the proxy returns real data. When the
proxy is unavailable (local dev, no key, rate limit), the app falls back to a
built-in demo dataset, shows a DEMO badge, and every feature, including the
backtest, keeps working on demo series.

## Run it

```bash
npm install
npm run dev
```

For live data on Vercel, set `COINGECKO_API_KEY` in the project environment
variables and deploy. The `api/coingecko.js` function is picked up
automatically.

## Tests and build

```bash
npm test
npm run build
```

Unit tests cover the rules engine (signal generation, confidence bounds,
volume spike detection, RSI proxy), position sizing from risk settings, paper
PnL and exit rules, portfolio stats, and the backtester math (entries, stop
loss and take profit exits, win rate, equity curve).

## Design

Light slate and blue control-room dashboard: white cards on a pale slate
background, Inter type with JetBrains Mono for numbers, status lights (green,
amber, red dots) for feed and agent state, confidence bars on every signal,
sparklines on movers, and an equity curve for backtests.

## Honest limits

- Paper trading only. No wallet connection and no real orders are placed.
- Signals are rule-based heuristics, not financial advice.
- Demo data is illustrative and labelled as such in the UI.
- Settings, positions, and the agent log persist in localStorage on the
  device where the app is used.
