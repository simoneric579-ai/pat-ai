import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluatePreOrderGates, type BrokerSnapshot, type AccountPolicy } from "./preOrderChecks";
import { reserveTradeIntent, type D1Database, type D1PreparedStatement } from "./d1Ledger";
import { MetaApiBroker } from "./metaApiBroker";
import { executeControlledTrade } from "./controller";
import { reconcileAndProtect } from "./reconcileAndProtect";
import { checkNewsGate, extractSymbolCurrencies } from "./newsGate";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const snapshot = (): BrokerSnapshot => ({
  connected: true,
  synchronized: true,
  balance: 269.17,
  credit: 80,
  equity: 349.17,
  freeMargin: 349.17,
  openPositions: [],
  price: { bid: 100, ask: 100.01, time: new Date() },
  spec: {
    point: 0.01, tickSize: 0.01, tickValue: 0.01,
    minVolume: 0.01, maxVolume: 100, volumeStep: 0.01, stopsLevel: 1,
  },
});

const policy = (): AccountPolicy => ({
  allocatedCapitalUsc: 269.17,
  allocationEquityUsc: 269.17,
  excludedCreditUsc: 80,
  allocationDailyStartUsc: 269.17,
  allocationPeakUsc: 269.17,
  maxRiskPctPerTrade: 0.01,
  maxDailyDdPct: 0.05,
  maxTotalDdPct: 0.10,
  maxOpenPositions: 1,
  maxSpreadPoints: 5,
  maxQuoteAgeMs: 10_000,
  minMarginBufferRatio: 0.1,
});

describe("pre-order risk gates", () => {
  it("sizes from isolated equity and never exceeds 1% risk", () => {
    const result = evaluatePreOrderGates({
      side: "BUY", stopLoss: 99.9, takeProfit: 100.3,
      requestedVolumeLots: 1, estimatedRequiredMarginUsc: 0.1,
      snap: snapshot(), news: { healthy: true, blackoutActive: false },
      policy: policy(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rawRealEquity).toBeCloseTo(269.17, 6);
    expect(result.maxRiskUsc).toBeLessThanOrEqual(2.6917 + 1e-9);
    expect(result.finalVolume).toBeGreaterThanOrEqual(0.01);
  });


  it("uses only settled allocation equity for sizing, not broker balance or bonus credit", () => {
    const p = policy();
    p.allocationEquityUsc = 3.10;
    p.allocationDailyStartUsc = 3.10;
    p.allocationPeakUsc = 3.10;
    const s = snapshot();
    s.balance = 1000;
    s.credit = 900;
    s.equity = 1900;
    s.freeMargin = 1900;
    const result = evaluatePreOrderGates({
      side: "BUY", stopLoss: 99.9, takeProfit: 100.3,
      requestedVolumeLots: 1, estimatedRequiredMarginUsc: 0.1,
      snap: s, news: { healthy: true, blackoutActive: false }, policy: p,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.realEquity).toBeCloseTo(3.10, 8);
    expect(result.maxRiskUsc).toBeCloseTo(0.031, 8);
  });

  it("halts when the isolated allocation breaches its own daily drawdown", () => {
    const p = policy();
    p.allocationEquityUsc = 255.71;
    p.allocationDailyStartUsc = 269.17;
    p.allocationPeakUsc = 269.17;
    const result = evaluatePreOrderGates({
      side: "BUY", stopLoss: 99.9, takeProfit: 100.3,
      requestedVolumeLots: 1, estimatedRequiredMarginUsc: 0.1,
      snap: snapshot(), news: { healthy: true, blackoutActive: false }, policy: p,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.halt).toBe(true);
  });

  it("blocks a second open position under the single-position account policy", () => {
    const s = snapshot();
    s.openPositions = [{ id: "existing-1", symbol: "EURUSD", volume: 0.01, type: "POSITION_TYPE_BUY" }];
    const result = evaluatePreOrderGates({
      side: "BUY", stopLoss: 99.9, takeProfit: 100.3,
      requestedVolumeLots: 0.01, estimatedRequiredMarginUsc: 0.1,
      snap: s, news: { healthy: true, blackoutActive: false }, policy: policy(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("Maximum open positions");
  });

  it("blocks spreads above the 40-point execution ceiling", () => {
    const s = snapshot();
    s.price = { bid: 100, ask: 100.50, time: new Date() };
    const p = policy();
    p.maxSpreadPoints = 40;
    const result = evaluatePreOrderGates({
      side: "BUY", stopLoss: 99, takeProfit: 102,
      requestedVolumeLots: 0.01, estimatedRequiredMarginUsc: 0.1,
      snap: s, news: { healthy: true, blackoutActive: false }, policy: p,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("Spread too wide");
  });

  it("fails closed when the calendar feed is unavailable", () => {
    const result = evaluatePreOrderGates({
      side: "BUY", stopLoss: 99.9, takeProfit: 100.3,
      requestedVolumeLots: 1, estimatedRequiredMarginUsc: 0.1,
      snap: snapshot(), news: { healthy: false, blackoutActive: false, reason: "stale" },
      policy: policy(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("News feed unavailable");
  });
});

class FakeStatement implements D1PreparedStatement {
  values: unknown[] = [];
  constructor(readonly sql: string, private readonly db: FakeD1) {}
  bind(...values: unknown[]) { this.values = values; return this; }
  async run<T = unknown>() { return { success: true } as any; }
  async first<T = unknown>() {
    if (this.sql.includes("SELECT id, reservation_token, status")) {
      return (this.db.row as T | null);
    }
    if (this.sql.includes("SELECT") && this.sql.includes("kill_switch")) {
      return ({ kill_switch: this.db.killSwitch ? 1 : 0, unresolved: 0 } as T);
    }
    return null;
  }
}

class FakeD1 implements D1Database {
  row: { id: string; reservation_token: string; status: string } | null = null;
  killSwitch = false;
  lastReservationSql = "";
  prepare(sql: string) { return new FakeStatement(sql, this); }
  async batch(statements: D1PreparedStatement[]) {
    const insert = statements[0] as FakeStatement;
    this.lastReservationSql = insert.sql;
    if (!this.killSwitch && !this.row && insert.sql.includes("INSERT OR IGNORE INTO trade_intents")) {
      const [id, key, token] = insert.values as string[];
      this.row = { id, reservation_token: token, status: "PENDING" };
      void key;
    }
    return statements.map(() => ({ success: true }));
  }
}

describe("D1 idempotency reservation", () => {
  it("reserves once and identifies a replay as a duplicate", async () => {
    const db = new FakeD1();
    const input = {
      idempotencyKey: "signal-001:XAUUSD:BUY",
      signalId: "signal-001",
      symbol: "XAUUSD",
      side: "BUY" as const,
      request: { stopLoss: 2000, takeProfit: 2010 },
    };
    const first = await reserveTradeIntent(db, input);
    const replay = await reserveTradeIntent(db, input);
    expect(first.result).toBe("RESERVED");
    expect(replay.result).toBe("DUPLICATE");
    expect(db.lastReservationSql).toContain("'PENDING'");
    if (first.result !== "RESERVED" || replay.result !== "DUPLICATE") {
      throw new Error("Expected first reservation and duplicate replay.");
    }
    expect(replay).toMatchObject({ intentId: first.intentId, status: "PENDING" });
  });
});

describe("MetaApi adapter authorization", () => {
  it("blocks writes unless both server authorization flags are true", async () => {
    const broker = new MetaApiBroker({
      METAAPI_TOKEN: "test-token",
      METAAPI_ACCOUNT_ID: "test-account",
    });
    await expect(broker.submitMarketOrder({
      symbol: "XAUUSD", side: "BUY", volume: 0.01,
      stopLoss: 2000, takeProfit: 2010, clientId: "test-intent",
    })).rejects.toThrow("WRITE_BLOCKED");
  });

  it("implements account-scoped protection methods and rejects a mismatched account", async () => {
    const broker = new MetaApiBroker({
      METAAPI_TOKEN: "test-token",
      METAAPI_ACCOUNT_ID: "headway-account",
    });
    await expect(broker.getPositionById("another-account", "position-1"))
      .rejects.toThrow("METAAPI_ACCOUNT_MISMATCH");
    await expect(broker.modifyPosition("another-account", "position-1", 99, 102))
      .rejects.toThrow("METAAPI_ACCOUNT_MISMATCH");
    await expect(broker.closePosition("another-account", "position-1"))
      .rejects.toThrow("METAAPI_ACCOUNT_MISMATCH");
  });

  it("accepts a broker-confirmed placed response when both flags are enabled", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      numericCode: 10008, orderId: "order-123",
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const broker = new MetaApiBroker({
      METAAPI_TOKEN: "test-token",
      METAAPI_ACCOUNT_ID: "test-account",
      EXECUTION_ENABLED: "true",
      HEADWAY_LIVE_TRADING_AUTHORIZED: "true",
    });
    const result = await broker.submitMarketOrder({
      symbol: "XAUUSD", side: "BUY", volume: 0.01,
      stopLoss: 2000, takeProfit: 2010, clientId: "test-intent",
    });
    expect(result.orderId).toBe("order-123");
    expect(result.numericCode).toBe(10008);
  });
});

describe("MetaApi margin estimation", () => {
  it("uses the documented account calculate-margin endpoint and validates the result", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toContain("/calculate-margin");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        symbol: "XAUUSD", type: "ORDER_TYPE_BUY", volume: 0.01, openPrice: 2000,
      });
      return new Response(JSON.stringify({ margin: 12.5 }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const broker = new MetaApiBroker({
      METAAPI_TOKEN: "test-token", METAAPI_ACCOUNT_ID: "test-account",
    });
    await expect(broker.calculateMargin({
      symbol: "XAUUSD", side: "BUY", volume: 0.01, openPrice: 2000,
    })).resolves.toBe(12.5);
  });

  it("fails closed on an invalid margin response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({}), {
      status: 200, headers: { "Content-Type": "application/json" },
    })));
    const broker = new MetaApiBroker({
      METAAPI_TOKEN: "test-token", METAAPI_ACCOUNT_ID: "test-account",
    });
    await expect(broker.calculateMargin({
      symbol: "XAUUSD", side: "BUY", volume: 0.01, openPrice: 2000,
    })).rejects.toThrow("invalid margin estimate");
  });
});

describe("MetaApi history correlation", () => {
  it("correlates fills through the documented MetaApi history-deals time-range endpoint", async () => {
    const now = Date.now();
    const matching = { orderId: "order-77", clientId: "intent-77", price: 100, volume: 0.01 };
    const unrelated = { orderId: "other-order", clientId: "other", price: 200, volume: 0.02 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/history-deals/time/");
      expect(String(input)).not.toContain("/history-deals/order/");
      return new Response(JSON.stringify([matching, unrelated]), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const broker = new MetaApiBroker({
      METAAPI_TOKEN: "test-token", METAAPI_ACCOUNT_ID: "test-account",
    });
    const deals = await broker.dealsByOrder("order-77", "intent-77", now);
    expect(deals).toEqual([matching]);
  });
});

describe("execution controller", () => {
  it("rejects a request without the server execution secret before broker access", async () => {
    const response = await executeControlledTrade(
      new Request("https://worker.test/api/mt5/execute", { method: "POST" }),
      { MT5_EXECUTION_SECRET: "server-secret" },
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "Unauthorized execution request." });
  });

  it("fails closed when a correctly authenticated request has no persistent sync bridge", async () => {
    const response = await executeControlledTrade(
      new Request("https://worker.test/api/mt5/execute", {
        method: "POST",
        headers: { "X-Execution-Secret": "server-secret" },
      }),
      { MT5_EXECUTION_SECRET: "server-secret" },
    );
    expect(response.status).toBe(423);
    expect(await response.json()).toMatchObject({
      status: "EXECUTION_LOCKED",
      broker_order_submitted: false,
      synchronization: { synchronized: false },
    });
  });
});

describe("post-fill protection", () => {
  it("repairs missing SL/TP and verifies the broker position is protected", async () => {
    let position: any = {
      id: "position-1", openPrice: 100, volume: 0.01, stopLoss: 0, takeProfit: 0,
    };
    const broker = {
      getPositionById: vi.fn(async () => position),
      getDealsByOrder: vi.fn(async () => []),
      modifyPosition: vi.fn(async (_account: string, _id: string, sl: number, tp: number) => {
        position = { ...position, stopLoss: sl, takeProfit: tp };
      }),
      closePosition: vi.fn(async () => ({ ok: true })),
    };
    const onHalt = vi.fn(async () => {});
    const onAlert = vi.fn(async () => {});
    const result = await reconcileAndProtect({
      broker, accountId: "account-1", positionId: "position-1",
      orderId: "order-1", intendedSl: 99, intendedTp: 102,
      point: 0.01, tolerancePoints: 1, modifyRetries: 2,
      onHalt, onAlert,
    });
    expect(broker.modifyPosition).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: "PROTECTED", positionId: "position-1",
      verifiedSl: 99, verifiedTp: 102,
    });
    expect(onHalt).not.toHaveBeenCalled();
  });
});

describe("symbol-aware news gate", () => {
  const now = Date.parse("2026-12-22T12:00:00.000Z");
  const feed = (events: Array<{currency:string;impact:"LOW"|"MEDIUM"|"HIGH";timeUtc:string;title:string}>) =>
    async () => ({ fetchedAtMs: now, events });

  it("blocks a high-impact event for either currency in the traded pair", async () => {
    const result = await checkNewsGate({
      symbol: "EURUSD",
      nowMs: now,
      fetchFeed: feed([{ currency: "USD", impact: "HIGH", timeUtc: "2026-12-22T12:05:00.000Z", title: "US CPI" }]),
    });
    expect(result).toMatchObject({ healthy: true, blackoutActive: true });
  });

  it("does not block on unrelated currencies or medium-impact events", async () => {
    const result = await checkNewsGate({
      symbol: "EURUSD",
      nowMs: now,
      fetchFeed: feed([
        { currency: "JPY", impact: "HIGH", timeUtc: "2026-12-22T12:05:00.000Z", title: "Japan data" },
        { currency: "EUR", impact: "MEDIUM", timeUtc: "2026-12-22T12:05:00.000Z", title: "Euro data" },
      ]),
    });
    expect(result).toMatchObject({ healthy: true, blackoutActive: false });
  });

  it("fails closed on stale, future-dated and unavailable feeds", async () => {
    const stale = await checkNewsGate({
      symbol: "XAUUSD", nowMs: now,
      fetchFeed: async () => ({ fetchedAtMs: now - 16 * 60_000, events: [] }),
    });
    const future = await checkNewsGate({
      symbol: "XAUUSD", nowMs: now,
      fetchFeed: async () => ({ fetchedAtMs: now + 1, events: [] }),
    });
    const unavailable = await checkNewsGate({
      symbol: "XAUUSD", nowMs: now,
      fetchFeed: async () => { throw new Error("calendar offline"); },
    });
    expect(stale.healthy).toBe(false);
    expect(future.healthy).toBe(false);
    expect(unavailable.healthy).toBe(false);
  });

  it("extracts base and quote currencies and handles metals", () => {
    expect(extractSymbolCurrencies("EUR/USD")).toEqual(["EUR", "USD"]);
    expect(extractSymbolCurrencies("XAUUSD")).toEqual(["XAU", "USD"]);
  });
});
