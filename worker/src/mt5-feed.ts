import { DurableObject } from "cloudflare:workers";

export interface MetaApiFeedEnv {
  METAAPI_RELAY?: DurableObjectNamespace;
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  METAAPI_REGION_URL?: string;
  METAAPI_RELAY_SECRET?: string;
  PATWIN_WORKER_URL?: string;
  METAAPI_SYMBOLS?: string;
  EQUITY_STATE?: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const safeEqual = (a: string, b: string) => {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let mismatch = 0;
  for (let i = 0; i < x.length; i++) mismatch |= x[i] ^ y[i];
  return mismatch === 0;
};

export class MetaApiRelay extends DurableObject<MetaApiFeedEnv> {
  private starting?: Promise<void>;
  private async ensureStarted() {
    const container = this.ctx.container;
    if (!container) throw new Error("MetaApi relay container binding is missing.");
    if (!container.running) {
      if (!this.env.METAAPI_TOKEN || !this.env.METAAPI_ACCOUNT_ID || !this.env.METAAPI_RELAY_SECRET) {
        throw new Error("Configure METAAPI_TOKEN, METAAPI_ACCOUNT_ID and METAAPI_RELAY_SECRET in Worker secrets.");
      }
      const domain = (() => {
        try { return new URL(this.env.METAAPI_REGION_URL || "https://mt-client-api-v1.new-york.agiliumtrade.ai").hostname.replace(/^mt-client-api-v1\./, ""); }
        catch { return "agiliumtrade.ai"; }
      })();
      container.start({
        image: container.images.base,
        enableInternet: true,
        env: {
          METAAPI_TOKEN: this.env.METAAPI_TOKEN,
          METAAPI_ACCOUNT_ID: this.env.METAAPI_ACCOUNT_ID,
          METAAPI_DOMAIN: domain,
          METAAPI_RELAY_SECRET: this.env.METAAPI_RELAY_SECRET,
          PATWIN_WORKER_URL: this.env.PATWIN_WORKER_URL || "https://pat-ai.simoneric579.workers.dev",
          METAAPI_SYMBOLS: this.env.METAAPI_SYMBOLS || "XAUUSD,EURUSD,GBPUSD,USDJPY"
        }
      });
    }
    const port = container.getTcpPort(8080);
    let lastError = "Container did not become ready.";
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const response = await port.fetch("http://container/health");
        if (response.ok) return;
        lastError = "Container health returned HTTP " + response.status;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error(lastError);
  }

  async fetch(request: Request): Promise<Response> {
    try {
      this.starting ??= this.ensureStarted().finally(() => { this.starting = undefined; });
      await this.starting;
      const incoming = new URL(request.url);
      incoming.protocol = "http:";
      incoming.host = "container";
      return await this.ctx.container.getTcpPort(8080).fetch(new Request(incoming, request));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "MetaApi relay unavailable", feed_status: "unavailable" }, 503);
    }
  }
}

export async function metaApiFeedRoute(request: Request, env: MetaApiFeedEnv): Promise<Response> {
  if (!env.METAAPI_RELAY) return json({ error: "Cloudflare MetaApi Container is not configured.", feed_status: "not_configured" }, 503);
  const id = env.METAAPI_RELAY.idFromName("headway-primary");
  return env.METAAPI_RELAY.get(id).fetch(request);
}

export async function ingestMetaApiFeed(request: Request, env: MetaApiFeedEnv): Promise<Response> {
  if (!env.METAAPI_RELAY_SECRET) return json({ error: "METAAPI_RELAY_SECRET is not configured." }, 503);
  const supplied = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!safeEqual(supplied, env.METAAPI_RELAY_SECRET)) return json({ error: "Relay authorization failed." }, 401);
  if (!env.EQUITY_STATE) return json({ error: "Feed storage is not configured." }, 503);
  const body: any = await request.json().catch(() => null);
  if (!body || !["tick", "candle", "broker_candle"].includes(String(body.type))) return json({ error: "Invalid feed event." }, 400);
  const symbol = String(body.symbol || "").toUpperCase();
  if (!/^[A-Z0-9._-]{3,24}$/.test(symbol)) return json({ error: "Invalid broker symbol." }, 400);
  if (body.type === "tick") {
    const bid = Number(body.bid), ask = Number(body.ask);
    if (![bid, ask].every(Number.isFinite) || bid <= 0 || ask < bid) return json({ error: "Invalid broker tick." }, 400);
    await env.EQUITY_STATE.put("metaapi_feed_tick_" + symbol, JSON.stringify({ ...body, receivedAt: new Date().toISOString() }), { expirationTtl: 86400 });
    return json({ ok: true });
  }
  const tf = String(body.timeframe || "1m");
  if (!["1m", "5m", "15m", "30m", "1h", "4h", "1d"].includes(tf)) return json({ error: "Unsupported timeframe." }, 400);
  const c = body.candle || {};
  const time = Number(c.time);
  const values = [Number(c.open), Number(c.high), Number(c.low), Number(c.close)];
  if (!Number.isFinite(time) || !values.every(Number.isFinite) || values.some(v => v <= 0) || values[1] < values[2] || values[1] < Math.max(values[0], values[3]) || values[2] > Math.min(values[0], values[3])) return json({ error: "Invalid broker candle." }, 400);
  const key = "metaapi_feed_candles_" + symbol + "_" + tf;
  let rows: any[] = [];
  try { const raw = await env.EQUITY_STATE.get(key); rows = raw ? JSON.parse(raw) : []; } catch {}
  const candle = { time, open: values[0], high: values[1], low: values[2], close: values[3], tick_volume: Number(c.tick_volume || c.volume || 0), complete: c.complete === true, source: body.source || "MetaApi" };
  const index = rows.findIndex((row: any) => Number(row.time) === time);
  if (index >= 0) rows[index] = candle; else rows.push(candle);
  rows.sort((a: any, b: any) => a.time - b.time);
  await env.EQUITY_STATE.put(key, JSON.stringify(rows.slice(-500)), { expirationTtl: 604800 });
  return json({ ok: true });
}

export async function latestMetaApiFeed(request: Request, env: MetaApiFeedEnv): Promise<Response> {
  if (!env.EQUITY_STATE) return json({ error: "Feed storage is not configured." }, 503);
  const url = new URL(request.url);
  const symbol = String(url.searchParams.get("symbol") || "XAUUSD").toUpperCase();
  const timeframe = String(url.searchParams.get("tf") || "1m");
  if (!/^[A-Z0-9._-]{3,24}$/.test(symbol) || !["1m", "5m", "15m", "30m", "1h", "4h", "1d"].includes(timeframe)) return json({ error: "Invalid symbol or timeframe." }, 400);
  const [tickRaw, candlesRaw] = await Promise.all([
    env.EQUITY_STATE.get("metaapi_feed_tick_" + symbol),
    env.EQUITY_STATE.get("metaapi_feed_candles_" + symbol + "_" + timeframe)
  ]);
  let tick: any = null, candles: any[] = [];
  try { tick = tickRaw ? JSON.parse(tickRaw) : null; } catch {}
  try { candles = candlesRaw ? JSON.parse(candlesRaw) : []; } catch {}
  const ageMs = tick?.receivedAt ? Date.now() - Date.parse(tick.receivedAt) : null;
  const fresh = ageMs !== null && Number.isFinite(ageMs) && ageMs <= 15000;
  return json({ symbol, timeframe, tick, candles, feed_status: fresh ? "live" : tick ? "stale" : "waiting_for_broker_ticks", source: "Headway MT5 via MetaApi", tick_age_ms: ageMs, analysis_allowed: fresh && candles.length >= 30 });
}
