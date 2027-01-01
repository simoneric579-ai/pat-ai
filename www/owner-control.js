(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const symbols = ["XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "BTCUSD"];
  let expiresAt = 0;
  let refreshTimer = null;
  let busy = false;

  function apiBase() {
    try {
      const cfg = JSON.parse(localStorage.getItem("pipnex_v3_cfg") || "{}");
      return String(cfg.workerUrl || "https://pat-ai.simoneric579.workers.dev").replace(/\/$/, "");
    } catch (_) {
      return "https://pat-ai.simoneric579.workers.dev";
    }
  }
  function message(text, tone) {
    const el = $("ownerGateMessage");
    if (!el) return;
    el.textContent = text;
    el.className = "text-[11px] " + (tone === "error" ? "text-rose-300" : tone === "ok" ? "text-emerald-300" : "text-slate-400");
  }
  function setBusy(value) {
    busy = value;
    ["ownerGateArmBtn", "ownerGateDisarmBtn", "ownerGateRefreshBtn"].forEach(id => {
      const el = $(id);
      if (el) el.disabled = value;
    });
  }
  async function request(path, method, body) {
    const response = await fetch(apiBase() + path, {
      method: method || "GET",
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || ("Worker HTTP " + response.status));
    return data;
  }
  function render(data) {
    const arm = data && data.ownerArm;
    const armed = !!(data && data.armed && arm && Number(arm.expiresAt) > Date.now());
    expiresAt = armed ? Number(arm.expiresAt) : 0;
    const badge = $("ownerGateBadge");
    const state = $("ownerGateState");
    if (badge) {
      badge.textContent = armed ? "ARMED • LEASE ACTIVE" : "DISARMED • SAFE";
      badge.className = "px-2 py-1 rounded-full text-[10px] font-bold " + (armed ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300");
    }
    if (state) state.textContent = armed ? "Owner armed" : "Disarmed";
    $("ownerGateSlots").textContent = arm ? String(arm.ordersPlacedInWindow || 0) : "0";
    $("ownerGateCap").textContent = arm ? String(arm.maxOrdersPerWindow || 0) : "—";
    $("ownerGateSymbols").textContent = arm ? (Array.isArray(arm.allowedSymbols) && arm.allowedSymbols.length ? arm.allowedSymbols.join(" • ") : "No symbol allowlist (server policy)") : "Not armed";
    tick();
  }
  function tick() {
    const el = $("ownerGateCountdown");
    if (!el) return;
    if (!expiresAt || expiresAt <= Date.now()) {
      el.textContent = "—";
      if (expiresAt) {
        expiresAt = 0;
        $("ownerGateState").textContent = "Lease expired locally — refresh server status";
        $("ownerGateBadge").textContent = "VERIFY SERVER";
      }
      return;
    }
    const seconds = Math.ceil((expiresAt - Date.now()) / 1000);
    el.textContent = Math.floor(seconds / 60) + "m " + String(seconds % 60).padStart(2, "0") + "s";
  }
  async function refresh() {
    if (busy) return;
    setBusy(true);
    try {
      render(await request("/api/mt5/controller/status"));
      message("Controller status confirmed by Cloudflare.", "ok");
    } catch (error) {
      message(error.message + ". Unlock private Worker access in Settings, then refresh.", "error");
      $("ownerGateBadge").textContent = "UNAVAILABLE";
      $("ownerGateState").textContent = "Not verified";
    } finally { setBusy(false); }
  }
  async function arm() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await request("/api/mt5/controller/arm", "POST", {
        ttlSeconds: 1800, maxOrdersPerWindow: 3, allowedSymbols: symbols
      });
      render({ armed: true, ownerArm: result.ownerArm });
      message("Owner lease armed for up to 30 minutes. Broker and risk checks remain mandatory.", "ok");
    } catch (error) { message(error.message, "error"); }
    finally { setBusy(false); }
  }
  async function disarm() {
    if (busy) return;
    setBusy(true);
    try {
      await request("/api/mt5/controller/disarm", "POST", {});
      expiresAt = 0;
      render({ armed: false, ownerArm: null });
      message("Controller disarmed. No positions were closed by this action.", "ok");
    } catch (error) { message(error.message, "error"); }
    finally { setBusy(false); }
  }
  function init() {
    if (!$("ownerControlCard")) return;
    $("ownerGateArmBtn").addEventListener("click", arm);
    $("ownerGateDisarmBtn").addEventListener("click", disarm);
    $("ownerGateRefreshBtn").addEventListener("click", refresh);
    refresh();
    refreshTimer = window.setInterval(() => {
      tick();
      if (document.visibilityState === "visible" && !busy) refresh();
    }, 15000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refresh();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
