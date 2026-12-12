const WORKER_DEFAULT = 'https://pat-ai.simoneric579.workers.dev';
const SYMBOLS = [
  'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD',
  'NZDUSD', 'EURGBP', 'EURJPY', 'EURCHF', 'EURAUD', 'EURNZD',
  'EURCAD', 'GBPJPY', 'GBPCHF', 'GBPAUD', 'GBPCAD', 'GBPNZD',
  'AUDJPY', 'AUDNZD', 'AUDCAD', 'AUDCHF', 'NZDJPY', 'NZDCAD',
  'NZDCHF', 'CADJPY', 'CADCHF', 'CHFJPY', 'USDZAR', 'USDMXN',
  'USDTRY', 'USDSEK', 'USDNOK', 'USDSGD', 'USDHKD', 'USDPLN',
  'USDHUF', 'USDCNH', 'EURTRY', 'EURZAR', 'GBPZAR', 'XAUUSD',
  'XAGUSD', 'XPTUSD', 'XPDUSD', 'WTI', 'BRENT', 'NATGAS',
  'COPPER', 'BTCUSD', 'ETHUSD', 'BNBUSD', 'SOLUSD', 'XRPUSD',
  'ADAUSD', 'DOGEUSD', 'AVAXUSD', 'DOTUSD', 'LINKUSD', 'LTCUSD',
  'BCHUSD', 'TRXUSD', 'TONUSD', 'SHIBUSD', 'UNIUSD', 'ATOMUSD',
  'NEARUSD', 'ETCUSD', 'XLMUSD'
];
const TF_TO_API = { '5':'5min', '15':'15min', '30':'30min', '60':'1h', '240':'4h', '1D':'1day' };
const TF_TO_MS = { '5':300000, '15':900000, '30':1800000, '60':3600000, '240':14400000, '1D':86400000 };
const $ = id => document.getElementById(id);
let chart = null;
let lastBars = [];
let activeSymbol = 'XAUUSD';
let activeTf = '60';
let aiDrawingIds = [];
let calendarDrawingIds = [];
let calendarRefreshTimer = null;
let initialised = false;
const candleCache = new Map();
const candleRequests = new Map();

function workerBase() {
  try {
    const saved = JSON.parse(localStorage.getItem('patwin_cfg') || '{}');
    const candidate = String(saved.workerUrl || WORKER_DEFAULT).replace(/\/$/, '');
    return candidate.startsWith('https://') ? candidate : WORKER_DEFAULT;
  } catch { return WORKER_DEFAULT; }
}
async function getJson(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(workerBase() + path, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Worker HTTP ' + response.status);
    return data;
  } finally { clearTimeout(timer); }
}
function toMillis(value) {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))) {
    const n = Number(value);
    return n < 100000000000 ? n * 1000 : n;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}
function normaliseBars(values) {
  return (Array.isArray(values) ? values : []).map(row => ({
    time: toMillis(row.datetime ?? row.time ?? row.timestamp),
    open: Number(row.open ?? row.o),
    high: Number(row.high ?? row.h),
    low: Number(row.low ?? row.l),
    close: Number(row.close ?? row.c),
    volume: Number(row.volume ?? row.v ?? 0) || 0
  })).filter(bar => Number.isFinite(bar.time) &&
    [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite))
    .sort((a, b) => a.time - b.time)
    .filter((bar, i, all) => i === 0 || bar.time !== all[i - 1].time);
}
async function fetchBars(ticker, timeframe, range = {}) {
  const symbol = String(ticker || activeSymbol).replaceAll('/', '').toUpperCase();
  const interval = TF_TO_API[String(timeframe)] || '1h';
  const key = symbol + ':' + interval;
  let cached = candleCache.get(key);
  // Restore a very recent candle snapshot after an app restart so returning
  // to a pair does not always require a full history round-trip.
  if (!cached) {
    try {
      const saved = JSON.parse(localStorage.getItem('patwin_vela_candles_v1_' + key) || 'null');
      if (saved && Date.now() - saved.at < 30000 && Array.isArray(saved.bars)) {
        cached = saved;
        candleCache.set(key, saved);
      }
    } catch {}
  }
  let sourceBars;
  if (cached && Date.now() - cached.at < 30000) {
    sourceBars = cached.bars;
  } else {
    let request = candleRequests.get(key);
    if (!request) {
      request = getJson('/market-candles?symbol=' + encodeURIComponent(symbol) + '&interval=' + encodeURIComponent(interval))
        .then(data => {
          const rows = normaliseBars(data.values || data.candles || data.data || []);
          if (!rows.length) throw new Error(data.error || 'No candle history returned for ' + symbol);
          const snapshot = { at: Date.now(), bars: rows.slice(-180) };
          candleCache.set(key, snapshot);
          try { localStorage.setItem('patwin_vela_candles_v1_' + key, JSON.stringify(snapshot)); } catch {}
          return rows;
        }).finally(() => candleRequests.delete(key));
      candleRequests.set(key, request);
    }
    sourceBars = await request;
  }
  let bars = sourceBars.slice();
  if (Number.isFinite(range.from)) bars = bars.filter(bar => bar.time >= range.from);
  if (Number.isFinite(range.to)) bars = bars.filter(bar => bar.time <= range.to);
  if (Number.isFinite(range.limit) && range.limit > 0) bars = bars.slice(-range.limit);
  if (symbol === activeSymbol && String(timeframe) === activeTf) lastBars = bars.slice(-500);
  return bars;
}
const patwinProvider = {
  listSymbols() {
    return SYMBOLS.map(ticker => ({
      ticker,
      description: ticker === 'XAUUSD' ? 'Gold Spot' : ticker === 'XAGUSD' ? 'Silver Spot' : ticker,
      type: {"EURUSD":"forex","GBPUSD":"forex","USDJPY":"forex","USDCHF":"forex","USDCAD":"forex","AUDUSD":"forex","NZDUSD":"forex","EURGBP":"forex","EURJPY":"forex","EURCHF":"forex","EURAUD":"forex","EURNZD":"forex","EURCAD":"forex","GBPJPY":"forex","GBPCHF":"forex","GBPAUD":"forex","GBPCAD":"forex","GBPNZD":"forex","AUDJPY":"forex","AUDNZD":"forex","AUDCAD":"forex","AUDCHF":"forex","NZDJPY":"forex","NZDCAD":"forex","NZDCHF":"forex","CADJPY":"forex","CADCHF":"forex","CHFJPY":"forex","USDZAR":"forex","USDMXN":"forex","USDTRY":"forex","USDSEK":"forex","USDNOK":"forex","USDSGD":"forex","USDHKD":"forex","USDPLN":"forex","USDHUF":"forex","USDCNH":"forex","EURTRY":"forex","EURZAR":"forex","GBPZAR":"forex","XAUUSD":"commodity","XAGUSD":"commodity","XPTUSD":"commodity","XPDUSD":"commodity","WTI":"commodity","BRENT":"commodity","NATGAS":"commodity","COPPER":"commodity","BTCUSD":"crypto","ETHUSD":"crypto","BNBUSD":"crypto","SOLUSD":"crypto","XRPUSD":"crypto","ADAUSD":"crypto","DOGEUSD":"crypto","AVAXUSD":"crypto","DOTUSD":"crypto","LINKUSD":"crypto","LTCUSD":"crypto","BCHUSD":"crypto","TRXUSD":"crypto","TONUSD":"crypto","SHIBUSD":"crypto","UNIUSD":"crypto","ATOMUSD":"crypto","NEARUSD":"crypto","ETCUSD":"crypto","XLMUSD":"crypto"}[ticker] || 'forex'
    }));
  },
  async getBars(ticker, timeframe, range) {
    return fetchBars(ticker, timeframe, range);
  },
  subscribe(ticker, timeframe, onBar) {
    let stopped = false;
    let busy = false;
    const symbol = String(ticker || activeSymbol).replaceAll('/', '').toUpperCase();
    const tf = String(timeframe);
    const duration = TF_TO_MS[tf] || 3600000;
    const poll = async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        const quote = await getJson('/market-data?symbol=' + encodeURIComponent(symbol));
        const price = Number(quote.price ?? quote.close ?? quote.last);
        const quoteTime = toMillis(quote.timestamp || Date.now());
        if (!(price > 0) || !Number.isFinite(quoteTime) || Date.now() - quoteTime > 180000) return;
        const last = lastBars[lastBars.length - 1];
        if (!last || symbol !== activeSymbol || tf !== activeTf) return;
        const bucket = Math.floor(quoteTime / duration) * duration;
        // Do not fabricate a new candle's open when the Worker candle endpoint
        // has not yet rolled to the new interval. Wait for its verified OHLC bar.
        if (bucket > last.time) return;
        const liveBar = { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price };
        if (symbol === activeSymbol && tf === activeTf) lastBars = [...lastBars.slice(0, -1), liveBar];
        onBar(liveBar);
      } catch (error) {
        console.info('PAT-AI Vela feed poll:', error.message);
      } finally { busy = false; }
    };
    const timer = setInterval(poll, 12000);
    poll();
    return () => { stopped = true; clearInterval(timer); };
  }
};

function drawingsKey(symbol, timeframe) {
  return 'patwin_vela_drawings_' + symbol + '_' + timeframe;
}
function saveUserDrawings() {
  if (!chart?.drawings) return;
  try { localStorage.setItem(drawingsKey(activeSymbol, activeTf), JSON.stringify(chart.drawings.toJSON())); } catch {}
}
function restoreUserDrawings() {
  if (!chart?.drawings) return;
  try {
    const saved = localStorage.getItem(drawingsKey(activeSymbol, activeTf));
    if (saved) chart.drawings.fromJSON(JSON.parse(saved));
  } catch (error) { console.info('Could not restore Vela drawings:', error.message); }
}
function setStatus(message, isError = false) {
  const status = $('vela-chart-status');
  if (!status) return;
  status.textContent = message;
  status.className = 'absolute left-3 bottom-3 z-20 rounded-lg border px-3 py-1.5 text-[10px] ' +
    (isError ? 'border-amber-500/40 bg-slate-950/95 text-amber-200' : 'border-slate-700 bg-slate-950/90 text-slate-300');
}
function timeframeFor(tf) {
  return ({ M5:'5', M15:'15', M30:'30', H1:'60', H4:'240', D1:'1D' })[tf] || '60';
}
function symbolFor(pair) { return String(pair || 'XAU/USD').replaceAll('/', '').toUpperCase(); }


async function refreshCalendarMarkers() {
  if (!chart?.drawings) return;
  try {
    const data = await getJson('/api/economic-calendar?symbol=' + encodeURIComponent(activeSymbol));
    calendarDrawingIds.forEach(id => { try { chart.drawings.remove(id); } catch {} });
    calendarDrawingIds = [];
    const events = Array.isArray(data.events) ? data.events : [];
    const rangeStart = lastBars[0]?.time ?? 0;
    const rangeEnd = (lastBars[lastBars.length - 1]?.time ?? 0) + (TF_TO_MS[activeTf] || 3600000) * 24;
    events.filter(e => e.impact === 'High' || e.impact === 'Medium').forEach(event => {
      const time = Date.parse(event.time_utc);
      if (!Number.isFinite(time) || time < rangeStart || time > rangeEnd || !lastBars.length) return;
      try {
        const drawing = chart.drawings.add('vline', {
          paneId: 'price',
          anchors: [{ time, price: lastBars[lastBars.length - 1].close }],
          text: (event.impact === 'High' ? 'HIGH' : 'MED') + ' • ' + event.currency + ' • ' + event.title
        });
        if (drawing?.id) calendarDrawingIds.push(drawing.id);
      } catch (error) {
        console.info('Vela calendar marker skipped:', error.message);
      }
    });
    const risk = data.blocked ? ' • HIGH-IMPACT WINDOW — CAUTION' : ' • calendar checked';
    setStatus('Vela • ' + activeSymbol + ' • ' + events.length + ' calendar events' + risk);
  } catch (error) {
    console.info('Calendar overlay unavailable:', error.message);
  }
}

async function boot() {
  if (initialised) return;
  initialised = true;
  const host = $('vela-chart');
  if (!host) return;
  try {
    setStatus('Loading chart engine…');
    const { Vela } = await import('https://esm.sh/@luxalgo/vela@0.11.2?bundle');
    chart = new Vela(host, {
      symbol: 'patwin:' + activeSymbol,
      timeframe: activeTf,
      bars: 100,
      live: true,
      theme: 'dark',
      nativeBackend: 'auto',
      drawings: {
        tools: ['trendline','ray','hline','vline','box','ellipse','fibretracement','fibextension','position','fairvaluegap','orderblock','liquidity','text']
      }
    });
    chart.data.registerProvider('patwin', patwinProvider);
    await chart.ready();
    restoreUserDrawings();
    ['drawing:created','drawing:edited','drawing:removed','drawing:history','drawing:replaced'].forEach(event => {
      chart.on(event, saveUserDrawings);
    });
    chart.on('market:changed', () => {
      restoreUserDrawings();
      lastBars = [];
    });
    setStatus('Chart ready • live quote updates');
    const pending = window.PATWIN_PENDING_ANALYSIS;
    if (pending) drawAnalysis(pending);
    await refreshCalendarMarkers();
    if (calendarRefreshTimer) clearInterval(calendarRefreshTimer);
    calendarRefreshTimer = setInterval(refreshCalendarMarkers, 300000);
    const pair = document.getElementById('pair-select')?.value || 'XAU/USD';
    const tf = document.querySelector('#tf-buttons .tf-btn.bg-cyan-500\\/20')?.dataset.tf || 'H1';
    if (symbolFor(pair) !== activeSymbol || timeframeFor(tf) !== activeTf) setMarket(pair, tf);
  } catch (error) {
    console.error('Vela chart could not start:', error);
    host.innerHTML = '<div class="h-full min-h-[420px] flex flex-col items-center justify-center gap-3 p-5 text-center text-slate-300"><strong class="text-white">Vela chart could not load</strong><span class="text-xs text-slate-400">The analyser and Worker remain available. Check your connection and reload the chart.</span><button id="vela-retry" class="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-4 py-2 text-xs font-semibold text-cyan-200">Retry chart</button></div>';
    $('vela-retry')?.addEventListener('click', () => { initialised = false; host.replaceChildren(); boot(); });
    setStatus('Chart engine unavailable • analyser is still running', true);
  }
}
function setMarket(pair, tf) {
  const nextSymbol = symbolFor(pair);
  const nextTf = timeframeFor(tf);
  if (!chart) { activeSymbol = nextSymbol; activeTf = nextTf; return; }
  if (nextSymbol === activeSymbol && nextTf === activeTf) return;
  saveUserDrawings();
  activeSymbol = nextSymbol;
  activeTf = nextTf;
  lastBars = [];
  try {
    chart.setMarket({ symbol: 'patwin:' + activeSymbol, timeframe: activeTf });
    setStatus('Loading ' + activeSymbol + ' • ' + tf + ' from PAT-AI Worker…');
    setTimeout(refreshCalendarMarkers, 2500);
  } catch (error) {
    console.error('Vela market switch failed:', error);
    setStatus('Could not switch chart market: ' + error.message, true);
  }
}
function drawAnalysis(analysis) {
  window.PATWIN_PENDING_ANALYSIS = analysis;
  if (!chart?.drawings || !lastBars.length) return;
  try {
    aiDrawingIds.forEach(id => chart.drawings.remove(id));
    aiDrawingIds = [];
    const firstTime = lastBars[Math.max(0, lastBars.length - 35)].time;
    const lastTime = lastBars[lastBars.length - 1].time + (TF_TO_MS[activeTf] || 3600000) * 18;
    const zones = Array.isArray(analysis.zones) ? analysis.zones : [];
    zones.slice(0, 6).forEach(zone => {
      const a = Number(zone.proximal_price ?? zone.proximal);
      const b = Number(zone.distal_price ?? zone.distal);
      if (!(a > 0 && b > 0) || a === b) return;
      const drawing = chart.drawings.add('box', {
        paneId: 'price',
        anchors: [
          { time: firstTime, price: Math.max(a, b) },
          { time: lastTime, price: Math.min(a, b) }
        ]
      });
      if (drawing?.id) aiDrawingIds.push(drawing.id);
    });
    setStatus('Vela • ' + activeSymbol + ' • ' + zones.length + ' AI zones • drawings editable');
  } catch (error) {
    console.info('Vela AI zone drawing skipped:', error.message);
    setStatus('Vela ready • AI drawings could not be placed', true);
  }
}
window.PatwinVelaChart = { setMarket, drawAnalysis, getChart: () => chart };
boot();
