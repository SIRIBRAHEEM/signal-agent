import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchChart, fetchMarkets, fetchTrending, type DataSource } from './api';
import {
  DEFAULT_SETTINGS,
  closePosition,
  closeReasonFor,
  detectSignals,
  openPosition,
  pnlFor,
  portfolioStats,
  strongestLongPerCoin,
  volumeSpikeRatio,
  type MarketCoin,
  type PaperPosition,
  type RiskSettings,
  type Signal,
} from './lib/agent';
import { runBacktest, type BacktestResult } from './lib/backtest';
import { EquityChart, Sparkline } from './components/charts';

const STARTING_CAPITAL = 10000;
const SCAN_INTERVAL_MS = 60000;

interface LogEntry {
  id: number;
  time: number;
  level: 'info' | 'signal' | 'trade' | 'warn';
  message: string;
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the app keeps working in memory.
  }
}

function fmtUsd(value: number): string {
  if (!Number.isFinite(value)) return '$0';
  return (value < 0 ? '-$' : '$') + Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function fmtPrice(value: number): string {
  if (!Number.isFinite(value) || value < 0) return 'n/a';
  if (value >= 100) return '$' + value.toFixed(2);
  if (value >= 1) return '$' + value.toFixed(3);
  if (value >= 0.01) return '$' + value.toFixed(4);
  return '$' + value.toFixed(7);
}

function fmtPct(value: number): string {
  if (!Number.isFinite(value)) return '0.0%';
  const rounded = Math.round(value * 10) / 10;
  const clean = rounded === 0 ? 0 : rounded;
  return (clean > 0 ? '+' : '') + clean.toFixed(1) + '%';
}

const SETTING_RANGES: Record<keyof RiskSettings, [number, number]> = {
  maxPositionPct: [1, 50],
  stopLossPct: [1, 30],
  takeProfitPct: [2, 60],
  minConfidence: [0, 100],
};

function cleanSettings(raw: Partial<RiskSettings> | null | undefined): RiskSettings {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(SETTING_RANGES) as Array<keyof RiskSettings>) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      const [min, max] = SETTING_RANGES[key];
      out[key] = Math.max(min, Math.min(max, value));
    }
  }
  return out;
}

const SIGNAL_KINDS = ['momentum', 'volume-spike', 'oversold-bounce', 'trend'];

function cleanPositions(raw: unknown): PaperPosition[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (p): p is PaperPosition =>
      !!p &&
      typeof p === 'object' &&
      typeof (p as PaperPosition).id === 'string' &&
      typeof (p as PaperPosition).coinId === 'string' &&
      typeof (p as PaperPosition).symbol === 'string' &&
      Number.isFinite((p as PaperPosition).entryPrice) &&
      (p as PaperPosition).entryPrice > 0 &&
      Number.isFinite((p as PaperPosition).sizeUsd) &&
      ((p as PaperPosition).status === 'open' || (p as PaperPosition).status === 'closed') &&
      SIGNAL_KINDS.includes((p as PaperPosition).signalKind),
  );
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const KIND_LABEL: Record<Signal['kind'], string> = {
  momentum: 'Momentum',
  'volume-spike': 'Volume spike',
  'oversold-bounce': 'Oversold bounce',
  trend: 'Trend',
};

export default function App() {
  const [coins, setCoins] = useState<MarketCoin[]>([]);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [source, setSource] = useState<DataSource>('demo');
  const [sourceNote, setSourceNote] = useState('');
  const [trending, setTrending] = useState<string[]>([]);
  const [log, setLog] = useState<LogEntry[]>(() => load('signalagent-log', []));
  const [positions, setPositions] = useState<PaperPosition[]>(() =>
    cleanPositions(load<unknown>('signalagent-positions', [])),
  );
  const [settings, setSettings] = useState<RiskSettings>(() =>
    cleanSettings(load<Partial<RiskSettings> | null>('signalagent-settings', null)),
  );
  const [autoTrade, setAutoTrade] = useState<boolean>(() => load('signalagent-autotrade', false));
  const [autoScan, setAutoScan] = useState<boolean>(() => load('signalagent-autoscan', false));
  const [scanning, setScanning] = useState(false);
  const [lastScan, setLastScan] = useState<number | null>(null);
  const [backtestCoin, setBacktestCoin] = useState('solana');
  const [backtest, setBacktest] = useState<BacktestResult | null>(null);
  const [backtestSource, setBacktestSource] = useState<DataSource>('demo');
  const [backtesting, setBacktesting] = useState(false);

  const logIdRef = useRef(
    log.reduce((max, entry) => Math.max(max, Number.isFinite(entry.id) ? entry.id : 0), 0) + 1,
  );
  const stateRef = useRef({ positions, settings, autoTrade });
  stateRef.current = { positions, settings, autoTrade };

  const addLog = useCallback((level: LogEntry['level'], message: string) => {
    const entry: LogEntry = { id: logIdRef.current, time: Date.now(), level, message };
    logIdRef.current += 1;
    setLog((prev) => {
      const next = [entry, ...prev].slice(0, 120);
      save('signalagent-log', next);
      return next;
    });
  }, []);

  const updatePositions = useCallback((next: PaperPosition[]) => {
    setPositions(next);
    save('signalagent-positions', next);
  }, []);

  const runScan = useCallback(async () => {
    setScanning(true);
    addLog('info', 'Scan started. Fetching Solana ecosystem markets from CoinGecko.');
    try {
      const [markets, trend] = await Promise.all([fetchMarkets(), fetchTrending()]);
      setCoins(markets.coins);
      setSource(markets.source);
      setSourceNote(markets.note);
      setTrending(trend.ids);
      addLog(
        markets.source === 'live' ? 'info' : 'warn',
        markets.source === 'live'
          ? 'Live data received for ' + markets.coins.length + ' tokens.'
          : 'Live proxy unavailable, running on the built-in demo dataset.',
      );

      const now = Date.now();
      const found = detectSignals(markets.coins, now);
      setSignals(found);
      setLastScan(now);
      addLog('info', 'Rules engine checked momentum, volume spikes, oversold bounces and trends.');

      const strong = found.filter((s) => s.confidence >= stateRef.current.settings.minConfidence && s.side === 'long');
      addLog(
        'signal',
        found.length + ' signals fired, ' + strong.length + ' at or above the ' + stateRef.current.settings.minConfidence + ' confidence threshold.',
      );
      for (const signal of strong.slice(0, 4)) {
        addLog('signal', signal.symbol + ' ' + KIND_LABEL[signal.kind] + ' signal at ' + signal.confidence + ' confidence. ' + signal.reasons[0] + '.');
      }

      const priceByCoin = new Map(markets.coins.map((c) => [c.id, c.currentPrice]));
      let nextPositions = [...stateRef.current.positions];

      // Exit rules first: stop loss and take profit on open positions.
      nextPositions = nextPositions.map((position) => {
        if (position.status !== 'open') return position;
        const price = priceByCoin.get(position.coinId);
        if (price === undefined) return position;
        const reason = closeReasonFor(position, price, stateRef.current.settings);
        if (!reason) return position;
        const closed = closePosition(position, price, reason, now);
        addLog(
          'trade',
          'Closed ' + closed.symbol + ' on ' + (reason === 'stop-loss' ? 'stop loss' : 'take profit') +
            ' at ' + fmtPrice(price) + ', PnL ' + fmtUsd(closed.pnlUsd || 0) + ' (' + fmtPct(closed.pnlPct || 0) + ').',
        );
        return closed;
      });

      // Entry rules: paper auto-trade the strongest long per coin.
      if (stateRef.current.autoTrade) {
        const stats = portfolioStats(nextPositions, priceByCoin);
        const portfolioUsd = STARTING_CAPITAL + stats.totalPnlUsd;
        const openCoins = new Set(nextPositions.filter((p) => p.status === 'open').map((p) => p.coinId));
        const best = strongestLongPerCoin(found);
        for (const signal of best.values()) {
          if (signal.confidence < stateRef.current.settings.minConfidence) continue;
          if (openCoins.has(signal.coinId)) continue;
          const position = openPosition(signal, portfolioUsd, stateRef.current.settings, now);
          nextPositions = [position, ...nextPositions];
          addLog(
            'trade',
            'Paper trade opened: ' + position.symbol + ' ' + fmtUsd(position.sizeUsd) + ' at ' + fmtPrice(position.entryPrice) +
              ' on a ' + KIND_LABEL[signal.kind].toLowerCase() + ' signal (' + signal.confidence + ' confidence).',
          );
        }
      } else {
        addLog('info', 'Paper auto-trade is off. Signals are shown but no positions were opened.');
      }

      updatePositions(nextPositions);
      addLog('info', 'Scan complete.');
    } catch {
      addLog('warn', 'Scan failed. Keeping the last snapshot and positions unchanged.');
    } finally {
      setScanning(false);
    }
  }, [addLog, updatePositions]);

  useEffect(() => {
    runScan();
    // Run once on mount; later scans come from the button or the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoScan) return;
    const timer = setInterval(runScan, SCAN_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [autoScan, runScan]);

  const runBacktestNow = useCallback(async () => {
    setBacktesting(true);
    addLog('info', 'Backtest started on 30 day chart data for ' + backtestCoin + '.');
    try {
      const { points, source: chartSource } = await fetchChart(backtestCoin);
      const result = runBacktest(points, settings, STARTING_CAPITAL);
      setBacktest(result);
      setBacktestSource(chartSource);
      addLog(
        'signal',
        'Backtest done: ' + result.trades.length + ' trades, win rate ' + result.winRatePct + '%, total return ' +
          fmtPct(result.totalReturnPct) + ' (' + fmtUsd(result.totalPnlUsd) + ').',
      );
    } catch {
      addLog('warn', 'Backtest failed. Keeping the previous result.');
    } finally {
      setBacktesting(false);
    }
  }, [backtestCoin, settings, addLog]);

  const priceByCoin = useMemo(() => new Map(coins.map((c) => [c.id, c.currentPrice])), [coins]);
  const stats = useMemo(() => portfolioStats(positions, priceByCoin), [positions, priceByCoin]);
  const movers = useMemo(
    () => [...coins].sort((a, b) => Math.abs(b.priceChange24h) - Math.abs(a.priceChange24h)).slice(0, 5),
    [coins],
  );
  const spiking = useMemo(
    () => coins.filter((c) => volumeSpikeRatio(c, coins) >= 1.8).length,
    [coins],
  );

  const updateSetting = (key: keyof RiskSettings, value: number) => {
    if (!Number.isFinite(value)) return;
    const [min, max] = SETTING_RANGES[key];
    const next = { ...settings, [key]: Math.max(min, Math.min(max, value)) };
    setSettings(next);
    save('signalagent-settings', next);
  };

  const manualClose = (position: PaperPosition) => {
    const price = priceByCoin.get(position.coinId) ?? position.entryPrice;
    const closed = closePosition(position, price, 'manual');
    updatePositions(positions.map((p) => (p.id === position.id ? closed : p)));
    addLog('trade', 'Manually closed ' + closed.symbol + ' at ' + fmtPrice(price) + ', PnL ' + fmtUsd(closed.pnlUsd || 0) + '.');
  };

  const agentStatus = scanning ? 'amber' : source === 'live' ? 'green' : 'amber';
  const agentStatusLabel = scanning ? 'Scanning' : source === 'live' ? 'Live feed connected' : 'Demo feed';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="./logo.svg" alt="SignalAgent logo" width="40" height="40" />
          <div>
            <h1>SignalAgent</h1>
            <p>Autonomous market agent for the Solana ecosystem</p>
          </div>
        </div>
        <div className="topbar-status">
          <span className={'badge ' + (source === 'live' ? 'badge-live' : 'badge-demo')}>
            {source === 'live' ? 'LIVE' : 'DEMO'}
          </span>
          <span className="status-light">
            <span className={'dot dot-' + agentStatus} />
            {agentStatusLabel}
          </span>
          <span className="status-light">
            <span className={'dot ' + (autoTrade ? 'dot-green' : 'dot-red')} />
            Paper auto-trade {autoTrade ? 'on' : 'off'}
          </span>
          <span className="status-light">
            <span className={'dot ' + (autoScan ? 'dot-green' : 'dot-amber')} />
            Auto scan {autoScan ? 'every 60s' : 'manual'}
          </span>
        </div>
      </header>

      <section className="stats-row">
        <div className="stat-card">
          <span className="stat-label">Portfolio (paper)</span>
          <span className="stat-value">{fmtUsd(STARTING_CAPITAL + stats.totalPnlUsd)}</span>
          <span className={'stat-sub ' + (stats.totalPnlUsd >= 0 ? 'up' : 'down')}>
            {fmtUsd(stats.totalPnlUsd)} total PnL
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Open positions</span>
          <span className="stat-value">{stats.openCount}</span>
          <span className="stat-sub">{fmtUsd(stats.unrealizedPnlUsd)} unrealized</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Closed trades</span>
          <span className="stat-value">{stats.closedCount}</span>
          <span className="stat-sub">{stats.winRatePct}% win rate</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Active signals</span>
          <span className="stat-value">{signals.length}</span>
          <span className="stat-sub">{spiking} volume spikes right now</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Last scan</span>
          <span className="stat-value stat-time">{lastScan ? fmtTime(lastScan) : 'Not yet'}</span>
          <span className="stat-sub">{sourceNote}</span>
        </div>
      </section>

      <main className="grid">
        <section className="card card-wide">
          <div className="card-head">
            <h2>Signal feed</h2>
            <div className="head-actions">
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={autoTrade}
                  onChange={(e) => {
                    setAutoTrade(e.target.checked);
                    save('signalagent-autotrade', e.target.checked);
                    addLog('info', 'Paper auto-trade turned ' + (e.target.checked ? 'on' : 'off') + '.');
                  }}
                />
                Paper auto-trade
              </label>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={autoScan}
                  onChange={(e) => {
                    setAutoScan(e.target.checked);
                    save('signalagent-autoscan', e.target.checked);
                    addLog('info', 'Auto scan turned ' + (e.target.checked ? 'on (every 60 seconds)' : 'off') + '.');
                  }}
                />
                Auto scan
              </label>
              <button className="btn btn-primary" onClick={runScan} disabled={scanning}>
                {scanning ? 'Scanning...' : 'Scan now'}
              </button>
            </div>
          </div>
          {signals.length === 0 ? (
            <p className="empty">No signals from the last scan. The agent keeps watching for momentum, volume spikes, oversold bounces and trends.</p>
          ) : (
            <ul className="signal-list">
              {signals.map((signal) => (
                <li key={signal.id} className="signal-item">
                  <div className="signal-main">
                    <div className="signal-title">
                      <strong>{signal.symbol}</strong>
                      <span className={'chip chip-' + signal.kind}>{KIND_LABEL[signal.kind]}</span>
                      <span className={'chip ' + (signal.side === 'long' ? 'chip-long' : 'chip-watch')}>
                        {signal.side === 'long' ? 'Long setup' : 'Watch'}
                      </span>
                      {trending.includes(signal.coinId) && <span className="chip chip-trending">Trending</span>}
                    </div>
                    <ul className="signal-reasons">
                      {signal.reasons.map((reason, i) => (
                        <li key={i}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="signal-side">
                    <span className="signal-price">{fmtPrice(signal.price)}</span>
                    <div className="confidence">
                      <span className="confidence-label">Confidence {signal.confidence}</span>
                      <div className="confidence-bar">
                        <div
                          className={
                            'confidence-fill ' +
                            (signal.confidence >= settings.minConfidence ? 'fill-strong' : 'fill-weak')
                          }
                          style={{ width: signal.confidence + '%' }}
                        />
                      </div>
                      <span className="confidence-note">
                        {signal.confidence >= settings.minConfidence ? 'Above trade threshold' : 'Below trade threshold'}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Risk settings</h2>
          </div>
          <div className="settings">
            <label>
              Max position size (% of portfolio)
              <input
                type="number"
                min={1}
                max={50}
                value={settings.maxPositionPct}
                onChange={(e) => updateSetting('maxPositionPct', Number(e.target.value))}
              />
            </label>
            <label>
              Stop loss (%)
              <input
                type="number"
                min={1}
                max={30}
                value={settings.stopLossPct}
                onChange={(e) => updateSetting('stopLossPct', Number(e.target.value))}
              />
            </label>
            <label>
              Take profit (%)
              <input
                type="number"
                min={2}
                max={60}
                value={settings.takeProfitPct}
                onChange={(e) => updateSetting('takeProfitPct', Number(e.target.value))}
              />
            </label>
            <label>
              Minimum confidence to trade (0-100)
              <input
                type="number"
                min={0}
                max={100}
                value={settings.minConfidence}
                onChange={(e) => updateSetting('minConfidence', Number(e.target.value))}
              />
            </label>
            <p className="settings-note">
              Position size scales with confidence: a signal at 80 confidence risks 80% of the max position.
              Settings apply to paper trades and to the backtester.
            </p>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Top movers and spikes</h2>
          </div>
          <ul className="mover-list">
            {movers.map((coin) => (
              <li key={coin.id} className="mover-item">
                <div>
                  <strong>{coin.symbol}</strong>
                  <span className="mover-name">{coin.name}</span>
                </div>
                <Sparkline values={coin.sparkline} positive={coin.priceChange24h >= 0} />
                <div className="mover-numbers">
                  <span>{fmtPrice(coin.currentPrice)}</span>
                  <span className={coin.priceChange24h >= 0 ? 'up' : 'down'}>{fmtPct(coin.priceChange24h)}</span>
                  <span className="mover-spike">
                    Vol {volumeSpikeRatio(coin, coins).toFixed(1)}x median
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="card card-wide">
          <div className="card-head">
            <h2>Paper positions</h2>
            <span className="card-note">
              Realized {fmtUsd(stats.realizedPnlUsd)} - Unrealized {fmtUsd(stats.unrealizedPnlUsd)}
            </span>
          </div>
          {positions.length === 0 ? (
            <p className="empty">
              No paper positions yet. Turn on paper auto-trade and run a scan: the agent opens a position when a
              long signal clears your confidence threshold, then exits on your stop loss or take profit rules.
            </p>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Signal</th>
                    <th>Entry</th>
                    <th>Size</th>
                    <th>Now / Exit</th>
                    <th>PnL</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((position) => {
                    const nowPrice = priceByCoin.get(position.coinId) ?? position.entryPrice;
                    const live = position.status === 'open' ? pnlFor(position, nowPrice) : null;
                    const pnlUsd = position.status === 'open' ? live?.pnlUsd ?? 0 : position.pnlUsd ?? 0;
                    const pnlPct = position.status === 'open' ? live?.pnlPct ?? 0 : position.pnlPct ?? 0;
                    return (
                      <tr key={position.id}>
                        <td><strong>{position.symbol}</strong></td>
                        <td>{KIND_LABEL[position.signalKind]} ({position.confidence})</td>
                        <td>{fmtPrice(position.entryPrice)}</td>
                        <td>{fmtUsd(position.sizeUsd)}</td>
                        <td>{fmtPrice(position.status === 'open' ? nowPrice : position.exitPrice ?? nowPrice)}</td>
                        <td className={pnlUsd >= 0 ? 'up' : 'down'}>
                          {fmtUsd(pnlUsd)} ({fmtPct(pnlPct)})
                        </td>
                        <td>
                          {position.status === 'open'
                            ? 'Open'
                            : 'Closed - ' + (position.closeReason === 'stop-loss' ? 'stop loss' : position.closeReason === 'take-profit' ? 'take profit' : 'manual')}
                        </td>
                        <td>
                          {position.status === 'open' && (
                            <button className="btn btn-small" onClick={() => manualClose(position)}>
                              Close
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card card-wide">
          <div className="card-head">
            <h2>Backtest: same rules, last 30 days</h2>
            <div className="head-actions">
              <select value={backtestCoin} onChange={(e) => setBacktestCoin(e.target.value)} aria-label="Backtest token">
                {coins.map((coin) => (
                  <option key={coin.id} value={coin.id}>
                    {coin.symbol} - {coin.name}
                  </option>
                ))}
              </select>
              <button className="btn btn-primary" onClick={runBacktestNow} disabled={backtesting}>
                {backtesting ? 'Running...' : 'Run backtest'}
              </button>
            </div>
          </div>
          {!backtest ? (
            <p className="empty">
              Pick a token and run the backtest. The engine replays 30 days of CoinGecko chart data candle by candle
              with your current risk settings, no lookahead, and reports trades, win rate and return.
            </p>
          ) : (
            <div>
              <div className="backtest-stats">
                <div><span>Trades</span><strong>{backtest.trades.length}</strong></div>
                <div><span>Win rate</span><strong>{backtest.winRatePct}%</strong></div>
                <div>
                  <span>Total return</span>
                  <strong className={backtest.totalPnlUsd >= 0 ? 'up' : 'down'}>
                    {fmtPct(backtest.totalReturnPct)} ({fmtUsd(backtest.totalPnlUsd)})
                  </strong>
                </div>
                <div><span>Best trade</span><strong className="up">{fmtPct(backtest.bestTradePct)}</strong></div>
                <div><span>Worst trade</span><strong className="down">{fmtPct(backtest.worstTradePct)}</strong></div>
                <div>
                  <span>Data</span>
                  <strong>{backtestSource === 'live' ? 'CoinGecko 30D' : 'Demo series'}</strong>
                </div>
              </div>
              <EquityChart values={backtest.equityCurve} />
              {backtest.trades.length > 0 && (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Entry reason</th>
                        <th>Entry</th>
                        <th>Exit</th>
                        <th>Exit rule</th>
                        <th>PnL</th>
                      </tr>
                    </thead>
                    <tbody>
                      {backtest.trades.slice(0, 12).map((trade, i) => (
                        <tr key={i}>
                          <td>{trade.entryReason}</td>
                          <td>{fmtPrice(trade.entryPrice)}</td>
                          <td>{fmtPrice(trade.exitPrice)}</td>
                          <td>{trade.exitReason}</td>
                          <td className={trade.pnlUsd >= 0 ? 'up' : 'down'}>
                            {fmtUsd(trade.pnlUsd)} ({fmtPct(trade.pnlPct)})
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="card card-wide">
          <div className="card-head">
            <h2>Agent log</h2>
            <button
              className="btn btn-small"
              onClick={() => {
                setLog([]);
                save('signalagent-log', []);
              }}
            >
              Clear log
            </button>
          </div>
          {log.length === 0 ? (
            <p className="empty">The agent log is empty. Run a scan to see every step the agent takes.</p>
          ) : (
            <ul className="log-list">
              {log.map((entry) => (
                <li key={entry.id} className={'log-item log-' + entry.level}>
                  <span className="log-time">{fmtTime(entry.time)}</span>
                  <span className={'dot ' + (entry.level === 'trade' ? 'dot-green' : entry.level === 'warn' ? 'dot-amber' : entry.level === 'signal' ? 'dot-blue' : 'dot-slate')} />
                  <span>{entry.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      <footer className="footer">
        <p>
          SignalAgent is a paper trading research tool. Signals are rule-based, not financial advice, and no real
          orders are placed. Market data comes from CoinGecko through a server-side proxy; without a server key the
          app runs on a built-in demo dataset.
        </p>
      </footer>
    </div>
  );
}
