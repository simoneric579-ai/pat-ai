/**
 * Server-owned MetaApi adapter for the Headway real account.
 * Reads remain available in read-only mode. Every broker write requires
 * both server-side execution authorization flags.
 */
export interface MetaApiEnv {
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  METAAPI_REGION_URL?: string;
  EXECUTION_ENABLED?: string;
  HEADWAY_LIVE_TRADING_AUTHORIZED?: string;
}

export interface MetaApiTradeResult {
  numericCode?: number;
  stringCode?: string;
  message?: string;
  orderId?: string;
  positionId?: string;
  raw: any;
}

const ACCEPTED_CODES = new Set([
  "TRADE_RETCODE_DONE",
  "TRADE_RETCODE_DONE_PARTIAL",
  "TRADE_RETCODE_PLACED",
]);

export class MetaApiBroker {
  private readonly base: string;

  constructor(private readonly env: MetaApiEnv) {
    if (!env.METAAPI_TOKEN || !env.METAAPI_ACCOUNT_ID) {
      throw new Error("MetaApi credentials are not configured on the Worker.");
    }
    this.base =
      (env.METAAPI_REGION_URL || "https://mt-client-api-v1.new-york.agiliumtrade.ai")
        .replace(/\/+$/, "") +
      "/users/current/accounts/" +
      encodeURIComponent(env.METAAPI_ACCOUNT_ID);
  }

  private assertWriteAuthorized(): void {
    if (
      this.env.EXECUTION_ENABLED !== "true" ||
      this.env.HEADWAY_LIVE_TRADING_AUTHORIZED !== "true"
    ) {
      throw new Error("WRITE_BLOCKED: Real Headway account is in read-only mode.");
    }
  }

  private async request(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<any> {
    const response = await fetch(this.base + path, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      headers: {
        "auth-token": this.env.METAAPI_TOKEN!,
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });

    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        "MetaApi " +
          response.status +
          ": " +
          String(data.message || data.error || "broker request failed").slice(0, 180)
      );
    }
    return data;
  }

  private parseTradeResult(data: any): MetaApiTradeResult {
    const stringCode = typeof data?.stringCode === "string" ? data.stringCode : undefined;
    const numericCode = typeof data?.numericCode === "number" ? data.numericCode : undefined;
    const accepted =
      (stringCode && ACCEPTED_CODES.has(stringCode)) ||
      numericCode === 10009 ||
      numericCode === 10010 ||
      numericCode === 10008;

    if (!accepted) {
      const msg = String(data?.message || stringCode || numericCode || "trade rejected");
      throw new Error(`METAAPI_TRADE_REJECTED: ${msg}`);
    }

    return {
      numericCode,
      stringCode,
      message: data?.message,
      orderId: data?.orderId != null ? String(data.orderId) : undefined,
      positionId: data?.positionId != null ? String(data.positionId) : undefined,
      raw: data,
    };
  }

  // --- Read methods (safe while read-only) ---

  async account() {
    return this.request("/account-information?refreshTerminalState=true");
  }

  async specification(symbol: string) {
    return this.request("/symbols/" + encodeURIComponent(symbol) + "/specification");
  }

  async price(symbol: string) {
    return this.request("/symbols/" + encodeURIComponent(symbol) + "/current-price");
  }

  async positions(): Promise<any[]> {
    const rows = await this.request("/positions?refreshTerminalState=true");
    return Array.isArray(rows) ? rows : [];
  }

  async position(positionId: string): Promise<any | null> {
    try {
      return await this.request("/positions/" + encodeURIComponent(positionId));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("MetaApi 404:")) return null;
      throw error;
    }
  }

  /**
   * Server-side margin estimate from MetaApi's documented calculate-margin API.
   * Values are returned in the trading account's deposit currency.
   */
  async calculateMargin(input: {
    symbol: string;
    side: "BUY" | "SELL";
    volume: number;
    openPrice: number;
  }): Promise<number> {
    if (!input.symbol || !Number.isFinite(input.volume) || input.volume <= 0 ||
        !Number.isFinite(input.openPrice) || input.openPrice <= 0) {
      throw new Error("INVALID_MARGIN_REQUEST");
    }
    const result = await this.request("/calculate-margin", {
      method: "POST",
      body: JSON.stringify({
        symbol: input.symbol,
        type: input.side === "BUY" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
        volume: input.volume,
        openPrice: input.openPrice,
      }),
    });
    const margin = Number(result?.margin);
    if (!Number.isFinite(margin) || margin < 0) {
      throw new Error("MetaApi returned an invalid margin estimate.");
    }
    return margin;
  }

  async dealsByOrder(orderId: string, clientId?: string, submittedAtMs = Date.now()): Promise<any[]> {
    // MetaApi REST exposes history deals by ticket/position/time range; there is
    // no documented /history-deals/order/:orderId endpoint. Query a bounded
    // window and correlate using broker orderId and our unique clientId.
    const start = new Date(Math.max(0, submittedAtMs - 60_000)).toISOString();
    const end = new Date(Date.now() + 1_000).toISOString();
    const path = "/history-deals/time/" + encodeURIComponent(start) + "/" +
      encodeURIComponent(end) + "?offset=0&limit=1000";
    const rows = await this.request(path);
    if (!Array.isArray(rows)) return [];
    return rows.filter((deal: any) =>
      String(deal?.orderId ?? "") === String(orderId) ||
      (!!clientId && String(deal?.clientId ?? "") === clientId)
    );
  }

  // Adapter bridge for reconcileAndProtect.ts. Account IDs are checked so
  // callers cannot accidentally reconcile a different MetaApi account.
  private assertAccount(accountId: string): void {
    if (accountId !== this.env.METAAPI_ACCOUNT_ID) {
      throw new Error("METAAPI_ACCOUNT_MISMATCH");
    }
  }

  async getPositionById(accountId: string, positionId: string): Promise<any | null> {
    this.assertAccount(accountId);
    return this.position(positionId);
  }

  async getDealsByOrder(accountId: string, orderId: string): Promise<any[]> {
    this.assertAccount(accountId);
    return this.dealsByOrder(orderId);
  }

  // --- Write methods (double-gated) ---

  async submitMarketOrder(input: {
    symbol: string;
    side: "BUY" | "SELL";
    volume: number;
    stopLoss: number;
    takeProfit: number;
    clientId: string;
  }): Promise<MetaApiTradeResult> {
    this.assertWriteAuthorized();

    if (!input.symbol || !Number.isFinite(input.volume) || input.volume <= 0 ||
        !Number.isFinite(input.stopLoss) || input.stopLoss <= 0 ||
        !Number.isFinite(input.takeProfit) || input.takeProfit <= 0 ||
        !input.clientId) {
      throw new Error("INVALID_ORDER_PAYLOAD: symbol, volume, SL, and TP are required.");
    }

    const actionType = input.side === "BUY" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL";
    const data = await this.request("/trade", {
      method: "POST",
      body: JSON.stringify({
        actionType,
        symbol: input.symbol,
        volume: input.volume,
        stopLoss: input.stopLoss,
        takeProfit: input.takeProfit,
        clientId: input.clientId.slice(0, 26),
      }),
    });

    return this.parseTradeResult(data);
  }

  async modifyPosition(positionId: string, stopLoss: number, takeProfit: number): Promise<MetaApiTradeResult>;
  async modifyPosition(accountId: string, positionId: string, stopLoss: number, takeProfit: number): Promise<MetaApiTradeResult>;
  async modifyPosition(a: string, b: string | number, c: number, d?: number): Promise<MetaApiTradeResult> {
    const accountScoped = d !== undefined;
    if (accountScoped) this.assertAccount(a);
    const positionId = accountScoped ? String(b) : a;
    const stopLoss = accountScoped ? c : Number(b);
    const takeProfit = accountScoped ? Number(d) : c;
    this.assertWriteAuthorized();
    const data = await this.request("/trade", {
      method: "POST",
      body: JSON.stringify({ actionType: "POSITION_MODIFY", positionId, stopLoss, takeProfit }),
    });
    return this.parseTradeResult(data);
  }

  async closePosition(positionId: string): Promise<MetaApiTradeResult>;
  async closePosition(accountId: string, positionId: string): Promise<MetaApiTradeResult>;
  async closePosition(a: string, b?: string): Promise<MetaApiTradeResult> {
    if (b !== undefined) this.assertAccount(a);
    const positionId = b ?? a;
    this.assertWriteAuthorized();
    const data = await this.request("/trade", {
      method: "POST",
      body: JSON.stringify({ actionType: "POSITION_CLOSE_ID", positionId }),
    });
    return this.parseTradeResult(data);
  }
}
