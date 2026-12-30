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


  async function refreshBrokerStatus() {
    const statusEl=$("flipBrokerStatus"), detail=$("flipBrokerDetails"), symbol=($("flipBrokerSymbol")?.value||"XAUUSD").trim().toUpperCase();
    if(statusEl)statusEl.textContent="CHECKING";
    if(detail)detail.textContent="Requesting live broker account and symbol data…";
    try {
      const response=await fetch("/api/flip-mode/broker-status?symbol="+encodeURIComponent(symbol),{cache:"no-store"});
      const data=await response.json();
      if(!response.ok||!data.verified)throw new Error(data.error||data.reason||"Broker data not verified.");
      if(statusEl){statusEl.textContent="BROKER VERIFIED • EXECUTION LOCKED";statusEl.className="text-amber-300 font-bold";}
      if(detail)detail.textContent=(data.account.broker||"Headway")+" • "+(data.account.server||"MT5")+" • "+data.account.currency+" • Cash balance "+fmt(data.account.balance)+" • Credit bonus "+fmt(data.account.credit)+" • Equity "+fmt(data.account.equity)+" • Used margin "+fmt(data.account.margin)+" • Free margin "+fmt(data.account.freeMargin)+" • "+symbol+" bid "+data.quote.bid+" / ask "+data.quote.ask+" • "+(data.quote.fresh?"fresh broker tick":"STALE TICK");
      if($("flipBalance"))$("flipBalance").value=data.account.balance;
      updateAdaptiveDailyTarget(Number(data.account.balance),String(data.account.currency||""));
    } catch(error) {
      if(statusEl){statusEl.textContent="NOT VERIFIED";statusEl.className="text-rose-300 font-bold";}
      if(detail)detail.textContent=error.message||"Configure METAAPI_TOKEN and METAAPI_ACCOUNT_ID in Cloudflare Worker secrets.";
    }
  }
  async function brokerSizePreview() {
    const output=$("flipBrokerSizeResult"); if(output)output.textContent="Calculating from broker tick value and volume step…";
    try {
      const response=await fetch("/api/flip-mode/size-preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({symbol:$("flipBrokerSymbol").value,side:$("flipBrokerSide").value,stopLoss:Number($("flipBrokerSL").value)})});
      const data=await response.json();
      if(!output)return;
      output.replaceChildren();
      const title=document.createElement("div");
      title.className="font-bold "+(data.allowed?"text-emerald-300":"text-rose-300");
      title.textContent=data.allowed?"BROKER SIZE PREVIEW — NO ORDER SENT":"SIZING BLOCKED — NO ORDER SENT";
      output.append(title);
      const lines=[];
      if(data.entry!=null)lines.push("Entry / SL: "+data.entry+" / "+data.stopLoss+" • distance "+fmt(data.stopDistancePrice));
      if(data.accountCurrency)lines.push("Account: "+data.accountCurrency+" • cash balance "+fmt(data.accountBalance)+" • credit bonus "+fmt(data.accountCredit)+" • equity "+fmt(data.accountEquity));
      if(data.accountMargin!=null||data.accountFreeMargin!=null)lines.push("Used margin / free margin: "+fmt(data.accountMargin)+" / "+fmt(data.accountFreeMargin)+" • margin level "+(data.marginLevel==null?"unavailable":fmt(data.marginLevel)+"%"));
      if(data.equityLessBalanceAndCredit!=null)lines.push("Equity change after balance + credit: "+fmt(data.equityLessBalanceAndCredit)+" (floating P/L and other account adjustments may affect this).");
      if(data.currencyDigits!=null)lines.push("Broker currency digits: "+data.currencyDigits);
      if(data.riskCash!=null)lines.push("1% risk budget (cash balance only; credit excluded): "+fmt(data.riskCash)+" "+(data.accountCurrency||""));
      if(data.lossPerLot!=null)lines.push("Estimated loss per 1.00 lot: "+fmt(data.lossPerLot)+" "+(data.accountCurrency||""));
      if(data.minVolume!=null)lines.push("Broker minimum volume / step: "+data.minVolume+" / "+data.volumeStep);
      if(data.minimumVolumeRiskCash!=null)lines.push("Estimated loss at minimum volume: "+fmt(data.minimumVolumeRiskCash)+" "+(data.accountCurrency||"")+" ("+fmt(data.minimumVolumeRiskPct)+"% of reported balance)");
      if(data.rawLots!=null)lines.push("Calculated unrounded volume: "+data.rawLots+" lots");
      if(data.estimatedLots>0)lines.push("Permitted preview volume: "+data.estimatedLots+" lots • estimated loss "+fmt(data.estimatedRiskCash)+" "+data.accountCurrency);
      (data.reasons||(!response.ok?[data.error||"Broker sizing unavailable."]:[])).forEach(reason=>lines.push("BLOCK: "+reason));
      const details=document.createElement("div");
      details.className="mt-2 text-sm text-slate-200 whitespace-pre-line";
      details.textContent=lines.join("\n");
      output.append(details);
      const note=document.createElement("p");
      note.className="mt-2 text-[11px] text-slate-400";
      note.textContent=data.disclaimer||"Preview only. No order is sent.";
      output.append(note);
    } catch(error){if(output)output.textContent=error.message||"Broker sizing unavailable.";}
  }



  async function refreshMetaApiSync() {
    const put=(id,value)=>{const el=$(id);if(el)el.textContent=value==null||value===""?"—":String(value);};
    put("mt5SyncState","CHECKING");
    try {
      const response=await fetch("/api/mt5/sync/status",{cache:"no-store"});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||"MT5 sync status unavailable");
      const flag=v=>v===true?"CONNECTED":v===false?"NOT CONNECTED":"UNKNOWN";
      put("mt5SyncConnected",flag(data.connected));
      put("mt5SyncBroker",flag(data.connectedToBroker));
      put("mt5SyncAuth",flag(data.authenticated));
      put("mt5SyncTerminal",flag(data.terminalSynchronized));
      put("mt5SyncOrders",flag(data.ordersSynchronized));
      put("mt5SyncDeals",flag(data.dealsSynchronized));
      put("mt5SyncStage",data.connectionStage||data.stage||"—");
      put("mt5SyncEvent",data.lastEventAt||"No server event received");
      put("mt5SyncError",data.error||"No reported error");
      put("mt5SyncState",data.synchronized===true&&data.connectedToBroker===true&&data.authenticated===true&&data.terminalSynchronized===true?"SYNCHRONIZED":"NOT SYNCHRONIZED");
      const raw=$("mt5SyncRaw");if(raw)raw.textContent=JSON.stringify(data,null,2);
    } catch(error) {put("mt5SyncState","STATUS ERROR");put("mt5SyncError",error.message||"Could not read MT5 sync status");}
  }
  async function connectMetaApiSync() {
    const button=$("mt5SyncConnectBtn");if(button){button.disabled=true;button.textContent="Connecting…";}
    try {
      const response=await fetch("/api/mt5/sync/connect",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"MetaApi sync connection request failed");
      setTimeout(refreshMetaApiSync,1500);setTimeout(refreshMetaApiSync,5000);
    } catch(error) {const el=$("mt5SyncError");if(el)el.textContent=error.message||"Connection request failed";refreshMetaApiSync();}
    finally {if(button){button.disabled=false;button.textContent="Connect / Restart Sync";}}
  }
  window.refreshMetaApiSync=refreshMetaApiSync;
  document.addEventListener("click",event=>{
    if(event.target.closest("#mt5SyncRefreshBtn"))refreshMetaApiSync();
    if(event.target.closest("#mt5SyncConnectBtn"))connectMetaApiSync();
  });

  const GROWTH_KEY = "patwin_flip_growth_v1";
  const GROWTH_START = 2.69, GROWTH_TARGET = 15, GROWTH_RISK_PCT = 10;
  function growthState() {
    try { const v=JSON.parse(localStorage.getItem(GROWTH_KEY)||"null"); if(v&&Array.isArray(v.trades)&&Number.isFinite(v.balance))return v; } catch(_) {}
    return {balance:GROWTH_START,trades:[]};
  }
  const TARGET_PREF_KEY = "patwin_flip_daily_target_pct_v1";
  let verifiedTargetBalance = null, verifiedTargetCurrency = "";
  function updateAdaptiveDailyTarget(balance, currency) {
    if (!Number.isFinite(balance) || balance <= 0) return;
    verifiedTargetBalance = balance; verifiedTargetCurrency = currency || "";
    renderAdaptiveDailyTarget();
  }
  function renderAdaptiveDailyTarget() {
    const rateEl=$("flipDailyTargetPct"),valueEl=$("flipDailyTargetValue"),basisEl=$("flipDailyTargetBasis"),noteEl=$("flipDailyTargetNote");
    if(!valueEl||!basisEl)return;
    const pct=Math.min(2,Math.max(0.1,Number(rateEl?.value)||2));
    if(rateEl&&String(rateEl.value)!==String(pct))rateEl.value=String(pct);
    try{localStorage.setItem(TARGET_PREF_KEY,String(pct));}catch(_){}
    if(!Number.isFinite(verifiedTargetBalance)||verifiedTargetBalance<=0){valueEl.textContent="Waiting for verified broker balance";basisEl.textContent="No estimate from an unverified/manual balance.";return;}
    const raw=verifiedTargetBalance*pct/100, target=Math.min(2000,raw), currency=verifiedTargetCurrency||"account currency";
    valueEl.textContent=fmt(target)+" "+currency;
    basisEl.textContent=fmt(pct)+"% of "+fmt(verifiedTargetBalance)+" "+currency+" cash balance";
    if(noteEl)noteEl.textContent="Adaptive benchmark: "+fmt(target)+" "+currency+" per broker day. It scales with the verified cash balance and is capped at 2,000 "+currency+". A target is not guaranteed.";
  }
  function loadAdaptiveTargetPreference(){
    try{const saved=Number(localStorage.getItem(TARGET_PREF_KEY));if(Number.isFinite(saved)&&saved>=0.1&&saved<=2&&$("flipDailyTargetPct"))$("flipDailyTargetPct").value=String(saved);}catch(_){}
    renderAdaptiveDailyTarget();
  }
  function renderGrowth() {
    const s=growthState(), pct=Math.max(0,Math.min(100,(s.balance/GROWTH_TARGET)*100));
    if($("flipGrowthProgress"))$("flipGrowthProgress").style.width=pct+"%";
    if($("flipGrowthSummary"))$("flipGrowthSummary").textContent="Tracked allocation: "+fmt(s.balance)+" USC • Remaining: "+fmt(Math.max(0,GROWTH_TARGET-s.balance))+" USC • Initial max risk/trade: "+fmt(GROWTH_START*GROWTH_RISK_PCT/100)+" USC";
    if($("flipGrowthHistory"))$("flipGrowthHistory").textContent=s.trades.length?s.trades.slice(-5).reverse().map(t=>t.result.toUpperCase()+" "+(t.pnl>=0?"+":"")+fmt(t.pnl)+" USC").join("  •  "):"No results recorded yet.";
  }
  function recordGrowthResult() {
    const value=Number($("flipGrowthPnl")?.value), result=$("flipGrowthResult")?.value;
    if(!Number.isFinite(value)||value<=0){alert("Enter a positive closed-trade P/L amount in USC.");return;}
    const s=growthState(), pnl=result==="loss"?-value:value;
    s.balance=Number(Math.max(0,s.balance+pnl).toFixed(2));s.trades.push({pnl,result,time:new Date().toISOString()});
    try{localStorage.setItem(GROWTH_KEY,JSON.stringify(s));}catch(_){alert("Could not save tracker on this device.");return;}
    $("flipGrowthPnl").value="";renderGrowth();
  }
  function resetGrowth() {
    if(!confirm("Reset the separate growth tracker to 2.69 USC and clear its history?"))return;
    try{localStorage.removeItem(GROWTH_KEY);}catch(_){} renderGrowth();
  }

  document.addEventListener("click", event => {
    const tab = event.target.closest('[data-tab="flipmode"]');
    if (tab) setTimeout(startStream, 100);
    if (event.target.closest("#flipConnectBtn")) startStream();
    if (event.target.closest("#flipDisconnectBtn")) stopStream();
    if (event.target.closest("#flipCalculateBtn")) calculatePlan();
    if (event.target.closest("#flipBrokerRefreshBtn")) refreshBrokerStatus();
    if (event.target.closest("#flipBrokerSizeBtn")) brokerSizePreview();
    if (event.target.closest("#flipGrowthRecordBtn")) recordGrowthResult();
    if (event.target.closest("#flipGrowthResetBtn")) resetGrowth();
    if (event.target.closest("#flipDailyTargetPct")) renderAdaptiveDailyTarget();
  });
  document.addEventListener("change", event => {
    if (event.target.id === "flipSymbols") {
      const panel = $("tab-flipmode");
      if (panel?.classList.contains("active")) startStream();
    }
  });
  window.addEventListener("beforeunload", stopStream);
  window.addEventListener("DOMContentLoaded", () => {
    fetch("/api/flip-mode/config").then(r => r.json()).then(config => {
      if ($("flipRiskLabel")) $("flipRiskLabel").textContent = config.risk.proposedRiskPct + "%";
      if ($("flipModeStatus")) $("flipModeStatus").textContent = "HYBRID • MANUAL SIGNALS NOW • AUTO EXECUTION LOCKED";
    }).catch(() => {});
    refreshBrokerStatus();
    renderGrowth();
    loadAdaptiveTargetPreference();
  });
})();
