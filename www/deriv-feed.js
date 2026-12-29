(function () {
  'use strict';
  const ENDPOINT = 'wss://api.derivws.com/trading/v1/options/ws/public';
  let socket = null, connectPromise = null, nextId = 100;
  let symbols = [], subscriptions = new Map(), pending = new Map();

  function send(payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('Deriv WebSocket is not connected.');
    socket.send(JSON.stringify(payload));
  }
  function connect() {
    if (socket && socket.readyState === WebSocket.OPEN && symbols.length) return Promise.resolve(symbols);
    if (connectPromise) return connectPromise;
    connectPromise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; connectPromise = null; reject(new Error('Deriv symbol discovery timed out.')); }
      }, 12000);
      try {
        socket = new WebSocket(ENDPOINT);
        socket.onopen = () => {
          try { send({ active_symbols: 'brief', req_id: 1 }); }
          catch (e) { clearTimeout(timer); settled = true; connectPromise = null; reject(e); }
        };
        socket.onmessage = event => {
          let data;
          try { data = JSON.parse(event.data); } catch (_) { return; }
          if (data.error) {
            const req = data.req_id && pending.get(data.req_id);
            if (req) { pending.delete(data.req_id); req.reject(new Error(data.error.message || 'Deriv request failed')); }
            if (data.req_id === 1 && !settled) { settled = true; clearTimeout(timer); connectPromise = null; reject(new Error(data.error.message || 'Deriv symbol discovery failed')); }
            return;
          }
          if (data.msg_type === 'active_symbols') {
            symbols = Array.isArray(data.active_symbols) ? data.active_symbols : [];
            if (!settled) { settled = true; clearTimeout(timer); resolve(symbols); }
            return;
          }
          if (data.msg_type === 'candles') {
            const req = pending.get(data.req_id);
            if (req) {
              pending.delete(data.req_id);
              const subId = data.subscription && data.subscription.id;
              if (subId) subscriptions.set(String(subId), req.onUpdate);
              req.resolve({ candles: Array.isArray(data.candles) ? data.candles : [], subscriptionId: subId || null });
            }
            return;
          }
          if (data.msg_type === 'history') {
            const req = pending.get(data.req_id);
            if (req) {
              pending.delete(data.req_id);
              req.resolve({ history: data.history || { times: [], prices: [] } });
            }
            return;
          }
          if (data.msg_type === 'ohlc') {
            const subId = data.subscription && String(data.subscription.id);
            const callback = subId && subscriptions.get(subId);
            if (callback && data.ohlc) callback(data.ohlc);
          }
        };
        socket.onerror = () => {
          if (!settled) { settled = true; clearTimeout(timer); connectPromise = null; reject(new Error('Deriv public WebSocket connection failed.')); }
        };
        socket.onclose = () => {
          socket = null; connectPromise = null; symbols = [];
          for (const req of pending.values()) req.reject(new Error('Deriv WebSocket disconnected.'));
          pending.clear(); subscriptions.clear();
        };
      } catch (e) {
        clearTimeout(timer); settled = true; connectPromise = null; reject(e);
      }
    });
    return connectPromise;
  }
  async function getCandles(symbol, granularity, count, onUpdate, subscribe = true) {
    await connect();
    const reqId = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(reqId); reject(new Error('Deriv candle history timed out for ' + symbol)); }, 15000);
      pending.set(reqId, {
        onUpdate: candle => { try { onUpdate && onUpdate(candle); } catch (_) {} },
        resolve: result => { clearTimeout(timer); resolve(result); },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      try {
        send({
          ticks_history: symbol,
          style: 'candles',
          granularity: Number(granularity),
          count: Math.max(30, Math.min(500, Number(count) || 200)),
          end: 'latest',
          adjust_start_time: 1,
          subscribe: subscribe ? 1 : undefined,
          req_id: reqId
        });
      } catch (e) { clearTimeout(timer); pending.delete(reqId); reject(e); }
    });
  }
  async function getTickActivity(symbol, count = 5000) {
    await connect();
    const reqId = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(reqId); reject(new Error('Deriv tick activity history timed out for ' + symbol)); }, 15000);
      pending.set(reqId, {
        resolve: result => { clearTimeout(timer); resolve(result.history || { times: [], prices: [] }); },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      try {
        send({ ticks_history: symbol, style: 'ticks', count: Math.max(100, Math.min(5000, Number(count) || 5000)), end: 'latest', req_id: reqId });
      } catch (e) { clearTimeout(timer); pending.delete(reqId); reject(e); }
    });
  }
  function clearSubscriptions() {
    for (const id of subscriptions.keys()) {
      try { send({ forget: id, req_id: ++nextId }); } catch (_) {}
    }
    subscriptions.clear();
  }
  function normalize(value) { return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function symbolForPair(pair) {
    const wanted = normalize(pair);
    const aliases = {
      XAUUSD: ['XAUUSD', 'GOLDUSD', 'GOLD'],
      XAGUSD: ['XAGUSD', 'SILVERUSD', 'SILVER'],
      XPTUSD: ['XPTUSD', 'PLATINUMUSD', 'PLATINUM'],
      XPDUSD: ['XPDUSD', 'PALLADIUMUSD', 'PALLADIUM'],
      WTI: ['WTI', 'USOIL', 'CRUDEOIL', 'USOILUSD'],
      BRENT: ['BRENT', 'UKOIL', 'BRENT'],
      NATGAS: ['NATGAS', 'NATURALGAS', 'NGAS'],
      COPPER: ['COPPER', 'XCUUSD']
    };
    const accepted = new Set([wanted, ...(aliases[wanted] || [])]);
    for (const item of symbols) {
      const code = String(item.underlying_symbol || item.symbol || '');
      const stripped = code.replace(/^(frx|cry)/i, '');
      const display = normalize(item.underlying_symbol_name || item.display_name || '');
      if (accepted.has(normalize(stripped)) || accepted.has(display)) return code;
    }
    return null;
  }
  window.PatwinDerivFeed = {
    connect,
    getSymbols: () => symbols.slice(),
    symbolForPair,
    getCandles,
    getTickActivity,
    clearSubscriptions,
    disconnect: () => { clearSubscriptions(); if (socket) socket.close(); socket = null; connectPromise = null; symbols = []; }
  };
})();