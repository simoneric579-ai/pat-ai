/* Patwin AI Vision Anylaser overlays + News IQ helper. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const allowed = new Set(['SUPPLY_ZONE','DEMAND_ZONE','ENTRY','STOP','TP1','TP2','BOS','CHOCH','LIQUIDITY','FVG','NOTE']);
  const colors = {
    SUPPLY_ZONE: '#fb7185', DEMAND_ZONE: '#34d399', ENTRY: '#38bdf8',
    STOP: '#f87171', TP1: '#fbbf24', TP2: '#a78bfa', BOS: '#60a5fa',
    CHOCH: '#f0abfc', LIQUIDITY: '#f59e0b', FVG: '#22d3ee', NOTE: '#e2e8f0'
  };

  function drawAnnotations(data) {
    const img = $('uploadedPreview');
    const stage = $('visionImageStage');
    const canvas = $('visionOverlayCanvas');
    const legend = $('visionOverlayLegend');
    if (!img || !stage || !canvas || !img.src) return;
    const items = (Array.isArray(data.overlay_elements) ? data.overlay_elements : [])
      .filter((a) => a && allowed.has(a.kind) &&
        [a.x1,a.y1,a.x2,a.y2].every((v) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1000));
    if (!items.length) {
      canvas.classList.add('hidden');
      if (legend) { legend.textContent = 'No chart locations were clear enough to annotate reliably.'; legend.classList.remove('hidden'); }
      return;
    }
    const paint = () => {
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      canvas.style.width = rect.width + 'px';
      canvas.style.height = rect.height + 'px';
      canvas.classList.remove('hidden');
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.lineWidth = 2;
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      for (const a of items) {
        const x1 = Number(a.x1) / 1000 * rect.width;
        const y1 = Number(a.y1) / 1000 * rect.height;
        const x2 = Number(a.x2) / 1000 * rect.width;
        const y2 = Number(a.y2) / 1000 * rect.height;
        const color = colors[a.kind] || colors.NOTE;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        if (a.kind === 'SUPPLY_ZONE' || a.kind === 'DEMAND_ZONE' || a.kind === 'FVG') {
          const left = Math.min(x1, x2), top = Math.min(y1, y2);
          const width = Math.max(2, Math.abs(x2 - x1)), height = Math.max(2, Math.abs(y2 - y1));
          ctx.globalAlpha = 0.16; ctx.fillRect(left, top, width, height);
          ctx.globalAlpha = 0.95; ctx.strokeRect(left, top, width, height);
        } else {
          ctx.setLineDash(a.kind === 'LIQUIDITY' ? [5,4] : []);
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          ctx.setLineDash([]);
        }
        const label = String(a.label || a.kind).slice(0, 48);
        const tx = Math.max(2, Math.min(rect.width - 150, Math.min(x1, x2) + 3));
        const ty = Math.max(13, Math.min(rect.height - 3, Math.min(y1, y2) - 4));
        const tw = Math.min(148, ctx.measureText(label).width + 10);
        ctx.globalAlpha = 0.9; ctx.fillStyle = '#07111f'; ctx.fillRect(tx, ty - 12, tw, 17);
        ctx.globalAlpha = 1; ctx.fillStyle = color; ctx.fillText(label, tx + 5, ty);
      }
      ctx.globalAlpha = 1;
    };
    if (img.complete && img.naturalWidth) requestAnimationFrame(paint);
    else img.addEventListener('load', paint, { once: true });
    if (window.ResizeObserver) {
      if (stage.__patwinResizeObserver) stage.__patwinResizeObserver.disconnect();
      stage.__patwinResizeObserver = new ResizeObserver(paint);
      stage.__patwinResizeObserver.observe(img);
    } else window.addEventListener('resize', paint, { passive: true });
    if (legend) {
      legend.replaceChildren();
      for (const kind of [...new Set(items.map(x => x.kind))]) {
        const chip = document.createElement('span');
        chip.textContent = kind.replaceAll('_',' ');
        chip.style.color = colors[kind] || '#e2e8f0';
        legend.appendChild(chip);
      }
      legend.classList.remove('hidden');
    }
  }

  // Intercept only the Vision response; the original response remains untouched for the app.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    let url = '';
    try { url = typeof args[0] === 'string' ? args[0] : args[0].url; } catch (_) {}
    if (url.includes('/api/analyze-chart') && response.ok) {
      response.clone().json().then(drawAnnotations).catch(() => {});
    }
    return response;
  };

  async function runNewsIq() {
    const button = $('newsIqAnalyzeBtn');
    const output = $('newsIqOutput');
    if (!button || !output) return;
    button.disabled = true; button.textContent = 'Analyzing…';
    output.textContent = 'Eric AI is evaluating the economic events, macro drivers and news notes independently of chart analysis…';
    try {
      const response = await nativeFetch('/api/news-iq', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: ($('newsIqSymbol') || {}).value || 'XAUUSD',
          headline: ($('newsIqNotes') || {}).value || ''
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'News IQ request failed.');
      const rows = [];
      rows.push('MARKET: ' + (($('newsIqSymbol') || {}).value || 'XAUUSD'));
      rows.push('CALENDAR SOURCE: ' + (data.source || 'unavailable'));
      rows.push('CALENDAR STATUS: ' + (data.calendar_status || 'unverified'));
      rows.push('RISK: ' + (data.overall_risk_tier || 'Unverified') + (data.overall_volatility_score == null ? '' : ' (' + data.overall_volatility_score + '/100)'));
      rows.push('GUIDANCE: ' + (data.trading_guidance || 'Wait for verified data'));
      rows.push('PREDICTED NEWS BIAS: ' + (data.predicted_signal || 'WAIT') + ' (independent macro/news forecast; not a technical trade signal)');
      if (data.calendar_error) rows.push('DATA NOTE: ' + data.calendar_error);
      if (Array.isArray(data.events) && data.events.length) {
        rows.push('', 'RELEVANT EVENTS:');
        for (const e of data.events.slice(0, 8)) {
          const time = e.time_utc ? new Date(e.time_utc).toLocaleString('en-GB', { timeZone: 'Africa/Kampala', dateStyle: 'short', timeStyle: 'short' }) : 'time unavailable';
          rows.push('• ' + time + ' EAT | ' + (e.currency || '') + ' | ' + (e.impact || 'impact unknown') + ' | ' + (e.title || 'Event') +
            ' | Actual: ' + (e.actual ?? '—') + ' | Forecast: ' + (e.estimate ?? '—') + ' | Previous: ' + (e.previous ?? '—'));
        }
      }
      rows.push('', 'ERIC AI NEWS ANALYSIS:', data.eric_briefing || 'No AI briefing returned.');
      rows.push('', 'Use this as scenario analysis, not a guaranteed directional prediction or trade instruction.');
      output.textContent = rows.join('\n');
    } catch (error) {
      output.textContent = 'News IQ unavailable: ' + (error && error.message ? error.message : 'Unknown error') +
        '\nCheck private access, the configured economic calendar and Gemini model access. No directional forecast is fabricated when the AI service is unavailable.';
    } finally {
      button.disabled = false; button.textContent = 'Run News IQ Analysis';
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const button = $('newsIqAnalyzeBtn');
    if (button) button.addEventListener('click', runNewsIq);
    const image = $('uploadedPreview');
    if (image) image.addEventListener('load', () => {
      const canvas = $('visionOverlayCanvas');
      if (canvas && !canvas.classList.contains('hidden')) canvas.dispatchEvent(new Event('patwin-redraw'));
    });
  });
  window.PatwinVisionOverlay = { draw: drawAnnotations };
})();