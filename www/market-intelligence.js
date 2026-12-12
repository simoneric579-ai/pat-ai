(() => {
  const WORKER_DEFAULT = 'https://pat-ai.simoneric579.workers.dev';
  const $ = id => document.getElementById(id);
  let latestAnalysis = null;
  let latestCalendar = null;
  let busy = false;
  function workerBase() {
    try {
      const saved = JSON.parse(localStorage.getItem('patwin_cfg') || '{}');
      const url = String(saved.workerUrl || WORKER_DEFAULT).replace(/\/$/, '');
      return url.startsWith('https://') ? url : WORKER_DEFAULT;
    } catch { return WORKER_DEFAULT; }
  }
  async function api(path, options = {}) {
    const response = await fetch(workerBase() + path, { cache: 'no-store', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Worker HTTP ' + response.status);
    return data;
  }
  function makePanel() {
    if ($('institutional-intelligence-panel')) return;
    const anchor = $('tv-chart-wrap');
    if (!anchor) return;
    const panel = document.createElement('section');
    panel.id = 'institutional-intelligence-panel';
    panel.className = 'mt-4 grid grid-cols-1 xl:grid-cols-2 gap-3';
    panel.innerHTML = `
      <div class="glass rounded-2xl p-4 border border-cyan-500/20">
        <div class="flex items-center justify-between gap-2 mb-3">
          <div><div class="text-sm font-bold text-white">Economic event intelligence</div><div class="text-[10px] text-slate-400">Verified calendar • Vela chart markers • event-risk assessment</div></div>
          <span id="pi-calendar-status" class="text-[10px] rounded-lg px-2 py-1 bg-slate-800 text-slate-300">Loading…</span>
        </div>
        <div id="pi-calendar-risk" class="text-xs text-slate-300 mb-2">Checking event risk for the selected pair…</div>
        <div id="pi-calendar-events" class="space-y-2 max-h-56 overflow-auto text-xs text-slate-300"></div>
      </div>
      <div class="glass rounded-2xl p-4 border border-violet-500/20">
        <div class="flex items-center justify-between gap-2 mb-3">
          <div><div class="text-sm font-bold text-white">Eric outcome learning lab</div><div class="text-[10px] text-slate-400">Records results; never silently changes strategy rules</div></div>
          <span id="pi-learning-count" class="text-[10px] rounded-lg px-2 py-1 bg-slate-800 text-slate-300">0 closed</span>
        </div>
        <div id="pi-orderflow" class="rounded-lg bg-slate-950/50 border border-slate-800 p-2 text-[10px] text-slate-300 mb-3">Run analysis to see candle-based liquidity inferences. Actual order-book flow is not visible in OHLC.</div>
        <div id="pi-learning-stats" class="text-xs text-slate-300 mb-3">Loading recorded outcomes…</div>
        <div class="flex flex-wrap gap-2 mb-3">
          <button data-outcome="WIN" class="pi-outcome rounded-lg px-3 py-2 text-xs font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-200">Record WIN</button>
          <button data-outcome="LOSS" class="pi-outcome rounded-lg px-3 py-2 text-xs font-bold bg-rose-500/15 border border-rose-500/30 text-rose-200">Record LOSS</button>
          <button data-outcome="BREAKEVEN" class="pi-outcome rounded-lg px-3 py-2 text-xs font-bold bg-slate-700/60 border border-slate-600 text-slate-200">Record BE</button>
          <button id="pi-learning-review" class="rounded-lg px-3 py-2 text-xs font-bold bg-violet-500/15 border border-violet-500/30 text-violet-200">Review outcomes</button>
        </div>
        <div id="pi-learning-message" class="text-[10px] text-slate-400">Run a confirmed BUY/SELL setup. After it closes, record its result here. No result is inferred automatically.</div>
        <div id="pi-learning-review-output" class="mt-2 text-xs text-slate-300 whitespace-pre-wrap"></div>
      </div>`;
    anchor.insertAdjacentElement('afterend', panel);
    panel.querySelectorAll('.pi-outcome').forEach(button => button.addEventListener('click', () => recordOutcome(button.dataset.outcome)));
    $('pi-learning-review')?.addEventListener('click', reviewOutcomes);
  }
  function selectedSymbol() {
    return String($('pair-select')?.value || 'XAUUSD').replaceAll('/', '').toUpperCase();
  }
  function renderCalendar(data) {
    latestCalendar = data;
    $('pi-calendar-status').textContent = data.verified ? 'FINNHUB VERIFIED' : 'UNVERIFIED';
    $('pi-calendar-status').className = 'text-[10px] rounded-lg px-2 py-1 ' + (data.verified ? 'bg-emerald-500/15 text-emerald-200' : 'bg-amber-500/15 text-amber-200');
    $('pi-calendar-risk').textContent = data.overall_risk + (data.blocked ? ' — Avoid new entries inside the high-impact window.' : ' — Check each release before entering.');
    const host = $('pi-calendar-events');
    host.replaceChildren();
    if (!data.events?.length) {
      host.textContent = 'No verified events returned for this pair in the configured calendar window. Treat missing calendar data as unverified, not as zero risk.';
      return;
    }
    data.events.slice(0, 8).forEach(event => {
      const row = document.createElement('div');
      row.className = 'flex items-start justify-between gap-3 rounded-lg bg-slate-950/50 border border-slate-800 p-2';
      const left = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'font-semibold text-slate-100';
      title.textContent = event.currency + ' • ' + event.title;
      const time = document.createElement('div');
      time.className = 'text-[10px] text-slate-400 mt-1';
      time.textContent = new Date(event.time_utc).toLocaleString() + ' • ' + (event.minutes_to_event < 0 ? Math.abs(event.minutes_to_event) + ' min ago' : 'in ' + event.minutes_to_event + ' min');
      left.append(title, time);
      const tag = document.createElement('span');
      tag.className = 'shrink-0 rounded px-2 py-1 text-[9px] font-bold ' + (event.impact === 'High' ? 'bg-rose-500/15 text-rose-200' : event.impact === 'Medium' ? 'bg-amber-500/15 text-amber-200' : 'bg-slate-700 text-slate-300');
      tag.textContent = event.impact + ' • ' + event.volatility_score;
      row.append(left, tag);
      host.append(row);
    });
  }
  async function refreshCalendar() {
    try {
      const data = await api('/api/economic-calendar?symbol=' + encodeURIComponent(selectedSymbol()));
      renderCalendar(data);
    } catch (error) {
      $('pi-calendar-status').textContent = 'Unavailable';
      $('pi-calendar-risk').textContent = 'Calendar unavailable: ' + error.message + '. News risk is unverified.';
      $('pi-calendar-events').textContent = '';
    }
  }
  async function refreshLearning() {
    try {
      const d = await api('/api/learning/summary');
      $('pi-learning-count').textContent = d.closed_trades + ' closed';
      $('pi-learning-stats').textContent = 'Win rate: ' + d.win_rate_pct + '% • Average: ' + d.average_r + 'R • Total: ' + d.total_r + 'R • Wins/Losses/BE: ' + d.wins + '/' + d.losses + '/' + d.breakeven;
      $('pi-learning-review').disabled = !d.review_eligible;
      $('pi-learning-review').classList.toggle('opacity-40', !d.review_eligible);
      $('pi-learning-message').textContent = d.review_eligible ? 'Sample threshold reached. Review can suggest tests, but cannot change strategy automatically.' : 'Need ' + Math.max(0, 30 - d.closed_trades) + ' more closed records before a strategy review. Outcomes are evidence, not instructions.';
    } catch (error) {
      $('pi-learning-stats').textContent = 'Outcome storage unavailable: ' + error.message;
    }
  }
  function activeSignal() {
    const d = latestAnalysis;
    if (!d || !['BUY', 'SELL'].includes(String(d.signal || '').toUpperCase())) return null;
    if (d.entry_status && d.entry_status !== 'ENTRY_ZONE_ACTIVE') return null;
    return d;
  }
  async function recordOutcome(outcome) {
    if (busy) return;
    const d = activeSignal();
    if (!d) {
      $('pi-learning-message').textContent = 'No active validated BUY/SELL entry is available. WAIT and pending retests cannot be recorded as trades.';
      return;
    }
    const rDefault = outcome === 'WIN' ? 1 : outcome === 'LOSS' ? -1 : 0;
    const entered = window.prompt('Enter the realised result in R (e.g. 2, -1, 0.5). Default: ' + rDefault, String(rDefault));
    if (entered === null) return;
    const r = Number(entered);
    if (!Number.isFinite(r) || Math.abs(r) > 20) {
      $('pi-learning-message').textContent = 'Invalid R multiple. No record was saved.';
      return;
    }
    busy = true;
    try {
      const result = await api('/api/learning/outcome', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: d.symbol || selectedSymbol(), side: d.signal, outcome, rMultiple: r,
          analysisMode: d.analysis_mode || $('analysis-mode')?.value || 'super',
          timeframe: d.timeframe || $('tf-select')?.value || 'H1',
          setupModel: d.setup_model || d.setup_type || 'unknown',
          confidenceStrength: d.confidence || 0,
          newsRisk: latestCalendar?.overall_risk || 'unverified',
          timeframeAlignment: d.timeframe_alignment || d.timeframes_checked?.join('/') || 'unverified'
        })
      });
      $('pi-learning-message').textContent = result.learning_policy;
      await refreshLearning();
    } catch (error) {
      $('pi-learning-message').textContent = 'Could not save outcome: ' + error.message;
    } finally { busy = false; }
  }
  async function reviewOutcomes() {
    try {
      $('pi-learning-review-output').textContent = 'Auditing recorded results…';
      const d = await api('/api/learning/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      $('pi-learning-review-output').textContent = d.eligible ? d.review + '\\n\\nNo strategy changes were made. Human approval and forward testing are required.' : d.message;
    } catch (error) {
      $('pi-learning-review-output').textContent = 'Review unavailable: ' + error.message;
    }
  }
  window.addEventListener('patwin:analysis', event => {
    latestAnalysis = event.detail || null;
    const d = latestAnalysis;
    const eligible = !!activeSignal();
    document.querySelectorAll('.pi-outcome').forEach(button => { button.disabled = !eligible; button.classList.toggle('opacity-40', !eligible); });
    if ($('pi-learning-message')) $('pi-learning-message').textContent = eligible ? 'Active ' + d.signal + ' on ' + (d.symbol || selectedSymbol()) + '. Record the realised outcome after the trade closes.' : 'No active validated entry. Pending retests and WAIT signals are not trades.';
  });
  function boot() {
    makePanel();
    document.querySelectorAll('.pi-outcome').forEach(button => { button.disabled = true; button.classList.add('opacity-40'); });
    refreshCalendar();
    refreshLearning();
    $('pair-select')?.addEventListener('change', () => setTimeout(refreshCalendar, 500));
    setInterval(refreshCalendar, 300000);
    setInterval(refreshLearning, 60000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();