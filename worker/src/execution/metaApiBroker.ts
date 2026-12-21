/**
 * Server-owned MetaApi adapter for the Headway real account.
 * All methods are server-side only. This module does not expose credentials
 * and does not place an order unless submitMarketOrder is explicitly called
 * by the guarded execution controller.
 */
export interface MetaApiEnv {
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  METAAPI_REGION_URL?: string;
}
export interface MetaApiPosition {
  id: string; symbol: string; type: string; volume: number;
  openPrice: number; stopLoss: number; takeProfit: number;
}
export class MetaApiBroker {
  private readonly base: string;
  constructor(private readonly env: MetaApiEnv) {
    if (!env.METAAPI_TOKEN || !env.METAAPI_ACCOUNT_ID) {
      throw new Error("MetaApi credentials are not configured on the Worker.");
    }
    this.base = (env.METAAPI_REGION_URL || "https://mt-client-api-v1.new-york.agiliumtrade.ai").replace(/\\/+$/, "") +
      "/users/current/accounts/" + encodeURIComponent(env.METAAPI_ACCOUNT_ID);
  }
  private async request(path: string, init: RequestInit = {}): Promise<any> {
    const response = await fetch(this.base + path, {
      ...init,
      headers: {
        "auth-token": this.env.METAAPI_TOKEN!,
        "Accept": "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {})
      }
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error("MetaApi " + response.status + ": " +
        String(data.message || data.error || "broker request failed").slice(0, 180));
    }
    return data;
  }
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
    try { return await this.request("/positions/" + encodeURIComponent(positionId)); }
    catch (error) {
      if (error instanceof Error && error.message.startsWith("MetaApi 404:")) return null;
      throw error;
    }
  }
  async dealsByOrder(orderId: string): Promise<any[]> {
    const rows = await this.request("/history-deals/ticket/" + encodeURIComponent(orderId));
    return Array.isArray(rows) ? rows : [];
  }
  async submitMarketOrder(input: {
    symbol: string; side: "BUY" | "SELL"; volume: number;
    stopLoss: number; takeProfit: number; clientId: string;
  }): Promise<{ orderId: string; numericCode: number; stringCode: string }> {
    if (!input.symbol || !Number.isFinite(input.volume) || input.volume <= 0 ||
        !Number.isFinite(input.stopLoss) || input.stopLoss <= 0 ||
        !Number.isFinite(input.takeProfit) || input.takeProfit <= 0 ||
        !input.clientId) throw new Error("Invalid broker order payload.");
    const result = await this.request("/trade", {
      method: "POST",
      body: JSON.stringify({
        actionType: input.side === "BUY" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
        symbol: input.symbol, volume: input.volume,
        stopLoss: input.stopLoss, takeProfit: input.takeProfit,
        stopLossUnits: "ABSOLUTE_PRICE", takeProfitUnits: "ABSOLUTE_PRICE",
        clientId: input.clientId, comment: "Patwin Eric AI Flip Mode"
      })
    });
    if (!result || !result.orderId || Number(result.numericCode) !== 10009) {
      throw new Error("MetaApi did not confirm order acceptance: " +
        String(result?.stringCode || result?.message || "unknown broker result"));
    }
    return { orderId: String(result.orderId), numericCode: Number(result.numericCode), stringCode: String(result.stringCode) };
  }
  async modifyPosition(positionId: string, stopLoss: number, takeProfit: number) {
    return this.request("/trade", { method: "POST", body: JSON.stringify({
      actionType: "POSITION_MODIFY", positionId, stopLoss, takeProfit,
      stopLossUnits: "ABSOLUTE_PRICE", takeProfitUnits: "ABSOLUTE_PRICE"
    }) });
  }
  async closePosition(positionId: string) {
    return this.request("/trade", { method: "POST", body: JSON.stringify({
      actionType: "POSITION_CLOSE_ID", positionId
    }) });
  }
}
