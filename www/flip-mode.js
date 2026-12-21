(() => {
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  let stream = null, heartbeat = null, selected = "BTC/USD", candles = new Map(), lastTickAt = 0;

  function status(label, tone = "slate") {
    const el = $("flipFeedStatus");
    if (!el) return;
    el.textContent = label;
    el.className = "text-xs font-semibold " + (tone === "green" ? "text-emerald-300" : tone === "red" ? "text-rose-300" : "text-amber-300");
  }
  function selectedSymbols() {
    return ($("flipSymbols")?.value || "BTC/USD,EUR/USD,XAU/USD,GBP/USD").split(",").map(x => x.trim().toUpperCase()).filter(Boolean).slice(0, 8);
  }
  function makeCandle(symbol, timeframe, price, timestamp) {
    const ms = ({ "1m":60000, "5m":300000, "15m":900000, "30m":1800000, "1h":3600000, "4h":14400000, "1day":86400000 })[timeframe];
    const start = Math.floor(timestamp / ms) * ms;
    const key = symbol + "|" + timeframe;
    let c = candles.get(key);
    if (!c || c.time !== start) {
      c = { time:start, open:price, high:price, low:price, close:price, volume:0, provisional:true };
      candles.set(key, c);
    } else {
      c.high = Math.max(c.high, price);
      c.low = Math.min(c.low, price);
      c.close = price;
    }
    const target = symbol === selected ? $("flipCandle" + timeframe.replace(/[^a-z0-9]/gi, "")) : null;
    if (target) target.textContent = "O " + fmt(c.open) + "  H " + fmt(c.high) + "  L " + fmt(c.low) + "  C " + fmt(c.close);
  }
  function stopStream() {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    if (stream) { try { stream.close(); } catch {} }
    stream = null;
    status("DISCONNECTED", "red");
  }
  function startStream() {
    stopStream();
    const symbols = selectedSymbols();
    selected = symbols[0] || selected;
    if (!symbols.length) return status("ADD SYMBOLS", "amber");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    stream = new WebSocket(proto + "//" + location.host + "/api/market/ticks?symbols=" + encodeURIComponent(symbols.join(",")));
    status("CONNECTING");
    stream.addEventListener("open", () => {
      status("CONNECTED • SUBSCRIBING", "green");
      heartbeat = setInterval(() => { if (stream?.readyState === WebSocket.OPEN) stream.send(JSON.stringify({ action: "heartbeat" })); }, 10000);
    });
    stream.addEventListener("message", event => {
      let d; try { d = JSON.parse(event.data); } catch { return; }
      if (d.event === "proxy-status") {
        if (d.status === "connected") status("LIVE • " + (d.symbols || []).length + " SYMBOLS", "green");
        else if (d.status === "error" || d.status === "disconnected") status(d.status.toUpperCase(), "red");
        return;
      }
      if (d.event !== "price" || !Number.isFinite(Number(d.price))) return;
      const symbol = String(d.symbol || "").toUpperCase();
      const price = Number(d.price), timestamp = Number(d.timestamp) * 1000;
      if (!Number.isFinite(timestamp) || timestamp <= 0) return;
      lastTickAt = Date.now();
      ["1m","5m","15m","30m","1h","4h","1day"].forEach(tf => makeCandle(symbol, tf, price, timestamp));
      if (symbol !== selected) return;
      if ($("flipLiveSymbol")) $("flipLiveSymbol").textContent = symbol;
      if ($("flipLivePrice")) $("flipLivePrice").textContent = fmt(price);
      if ($("flipLiveStamp")) $("flipLiveStamp").textContent = new Date(timestamp).toLocaleTimeString();
      if ($("flipBidAsk")) $("flipBidAsk").textContent = d.bid != null && d.ask != null ? "Bid " + fmt(d.bid) + " • Ask " + fmt(d.ask) : "Bid/Ask unavailable";
      status("LIVE TICKS", "green");
    });
    stream.addEventListener("close", () => { if (stream) status("STREAM CLOSED — RECONNECT", "red"); });
    stream.addEventListener("error", () => status("STREAM ERROR — CHECK KEY/PLAN", "red"));
  }

  async function calculatePlan() {
    const result = $("flipPlanResult");
    result.textContent = "Calculating protected 1% plan…";
    const payload = {
      balance: Number($("flipBalance").value),
      stopDistance: Number($("flipStopDistance").value),
      pipValuePerLot: Number($("flipPipValue").value),
      dailyDrawdownPct: Number($("flipDailyDD").value || 0),
      totalDrawdownPct: Number($("flipTotalDD").value || 0),
      consecutiveLosses: Number($("flipLosses").value || 0),
      rewardRisk: Number($("flipRR").value || 2)
    };
    try {
      const response = await fetch("/api/flip-mode/plan", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Risk planner unavailable");
      result.innerHTML = "";
      const title = document.createElement("div");
      title.className = "font-bold " + (data.allowed ? "text-emerald-300" : "text-rose-300");
      title.textContent = data.allowed ? "PLAN PASSED — NOT AN ORDER" : "TRADE BLOCKED";
      result.append(title);
      const details = document.createElement("div");
      details.className = "mt-2 text-sm text-slate-200";
      details.textContent = data.allowed
        ? "Risk budget: " + fmt(data.riskCash) + " • Estimated size: " + fmt(data.estimatedLots) + " lots • Planned reward: " + fmt(data.estimatedRewardCash)
        : (data.reasons || ["Risk controls blocked this plan."]).join(" ");
      result.append(details);
      const note = document.createElement("p");
      note.className = "mt-2 text-[11px] text-slate-400";
      note.textContent = data.disclaimer || "No trade was placed.";
      result.append(note);
    } catch (error) {
      result.textContent = error.message || "Could not calculate risk plan.";
    }
  }

  document.addEventListener("click", event => {
    const tab = event.target.closest('[data-tab="flipmode"]');
    if (tab) setTimeout(startStream, 100);
    if (event.target.closest("#flipConnectBtn")) startStream();
    if (event.target.closest("#flipDisconnectBtn")) stopStream();
    if (event.target.closest("#flipCalculateBtn")) calculatePlan();
    if (event.target.closest("#flipRefreshAccountBtn")) refreshAccount();
  });
  document.addEventListener("change", event => {
    if (event.target.id === "flipSymbols") {
      const panel = $("tab-flipmode");
      if (panel?.classList.contains("active")) startStream();
    }
  });
  async function refreshAccount() {
    const connection = $("flipMt5Connection"), balance = $("flipMt5Balance");
    const equity = $("flipMt5Equity"), risk = $("flipMt5Risk");
    const message = $("flipMt5Message"), checked = $("flipMt5Checked");
    if (connection) connection.textContent = "Checking…";
    try {
      const response = await fetch("/api/mt5/status", { method:"GET", credentials:"include", cache:"no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || "Account status unavailable (" + response.status + ")");
      if (connection) {
        connection.textContent = data.connectionStatus || data.status || "UNKNOWN";
        connection.className = "font-bold mt-1 " + (data.connected ? "text-emerald-300" : "text-amber-300");
      }
      const currency = typeof data.accountCurrency === "string" && data.accountCurrency ? " " + data.accountCurrency : "";
      if (balance) balance.textContent = data.balance == null ? "Unavailable" : Number(data.balance).toLocaleString(undefined,{maximumFractionDigits:4}) + currency;
      if (equity) equity.textContent = data.equity == null ? "Unavailable" : Number(data.equity).toLocaleString(undefined,{maximumFractionDigits:4}) + currency;
      if (risk) {
        risk.textContent = data.canExecute ? "Verified" : "Locked";
        risk.className = "font-bold mt-1 " + (data.canExecute ? "text-emerald-300" : "text-amber-300");
      }
      if (message) message.textContent = data.message || "MetaApi account status received.";
      if (checked) checked.textContent = "Last checked: " + new Date(data.checkedAt || Date.now()).toLocaleString();
      // Use broker-reported account figures only; currency and contract values are not guessed.
      if (data.balance != null && Number.isFinite(Number(data.balance)) && Number(data.balance) > 0 && $("flipBalance")) $("flipBalance").value = String(data.balance);
      if (data.dailyDrawdownPct != null && $("flipDailyDD")) $("flipDailyDD").value = String(data.dailyDrawdownPct);
      if (data.totalDrawdownPct != null && $("flipTotalDD")) $("flipTotalDD").value = String(data.totalDrawdownPct);
    } catch (error) {
      if (connection) { connection.textContent = "Unavailable"; connection.className = "font-bold mt-1 text-rose-300"; }
      if (message) message.textContent = error.message || "Could not retrieve MetaApi account status.";
      if (risk) { risk.textContent = "Locked"; risk.className = "font-bold mt-1 text-amber-300"; }
    }
  }
  window.addEventListener("beforeunload", stopStream);
  window.addEventListener("DOMContentLoaded", () => {
    refreshAccount();
    fetch("/api/flip-mode/config").then(r => r.json()).then(config => {
      if ($("flipRiskLabel")) $("flipRiskLabel").textContent = config.risk.proposedRiskPct + "%";
      if ($("flipModeStatus")) $("flipModeStatus").textContent = "HYBRID • MANUAL SIGNALS NOW • AUTO EXECUTION LOCKED";
    }).catch(() => {});
  });
})();
