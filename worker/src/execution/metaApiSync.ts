/**
 * Persistent MetaApi Socket.IO synchronization client.
 *
 * This Durable Object is the one-account streaming connection used to prove
 * terminal synchronization. REST account reads alone never set synchronized=true.
 */
interface SyncStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
}
interface SyncState {
  storage: SyncStorage;
}
interface SyncEnv {
  METAAPI_TOKEN?: string;
  METAAPI_ACCOUNT_ID?: string;
  METAAPI_REGION_URL?: string;
}
type SyncStatus = {
  configured: boolean;
  connected: boolean;
  connectedToBroker: boolean;
  authenticated: boolean;
  synchronized: boolean;
  ordersSynchronized: boolean;
  dealsSynchronized: boolean;
  terminalSynchronized: boolean;
  accountId: string | null;
  lastEventAt: string | null;
  synchronizedAt: string | null;
  error: string | null;
  connectionStage?: string;
  lastServerEvent?: string | null;
  lastServerError?: string | null;
  closeCode?: number | null;
  closeReason?: string | null;
  accountRegion?: string | null;
  streamingAccountId?: string | null;
  streamingRegion?: string | null;
  accountState?: string | null;
  accountConnectionStatus?: string | null;
  configuredRegionHost?: string | null;
  provisioningCheckedAt?: string | null;
  provisioningError?: string | null;
  lastServerErrorCode?: string | number | null;
  lastServerErrorAccountId?: string | null;
  lastServerErrorRequestId?: string | null;
  lastServerErrorHost?: string | null;
  lastServerErrorDetails?: string | null;
  accountInformation?: Record<string, unknown> | null;
  positions?: unknown[];
  orders?: unknown[];
  deals?: unknown[];
  lastSequenceNumber?: number | null;
};

const EMPTY_STATUS: SyncStatus = {
  configured: false, connected: false, connectedToBroker: false,
  authenticated: false, synchronized: false, ordersSynchronized: false,
  dealsSynchronized: false, terminalSynchronized: false, accountId: null, lastEventAt: null,
  synchronizedAt: null, error: "MetaApi synchronization has not started.", connectionStage: "idle", lastServerEvent: null, lastServerError: null, closeCode: null, closeReason: null, lastServerErrorCode: null, lastServerErrorAccountId: null, lastServerErrorRequestId: null, lastServerErrorHost: null, lastServerErrorDetails: null, accountRegion: null, accountState: null, accountConnectionStatus: null, configuredRegionHost: null, provisioningCheckedAt: null, provisioningError: null,
};


async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms.")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Use the Workers runtime WebSocket client. Raw cloudflare:sockets TCP
 * connections to port 443 are rejected by the Workers egress proxy; HTTPS
 * WebSocket upgrades must use the WebSocket API instead.
 */
class MetaApiTcpWebSocket {
  static readonly CONNECTING = WebSocket.CONNECTING;
  static readonly OPEN = WebSocket.OPEN;
  static readonly CLOSING = WebSocket.CLOSING;
  static readonly CLOSED = WebSocket.CLOSED;
  constructor(private readonly socket: WebSocket) {}
  get readyState() { return this.socket.readyState; }
  addEventListener(type: string, callback: (event: any) => void) {
    this.socket.addEventListener(type, callback as EventListener);
  }
  send(data: string) { this.socket.send(data); }
  close() { try { this.socket.close(); } catch {} }
  static async connect(raw: string, onStage: (stage: string) => Promise<void>) {
    const target = new URL(raw);
    if (target.protocol !== "wss:") throw new Error("MetaApi streaming requires wss://.");

    // Cloudflare Workers supports outbound WebSocket(url). Prefer the native
    // client first; some upstream gateways reject the fetch-based upgrade
    // path even though the Worker runtime supports it.
    let nativeFailure = "native WebSocket connection failed";
    await onStage("native_websocket_connecting");
    let nativeSocket: WebSocket | null = null;
    try {
      nativeSocket = new WebSocket(target.toString());
      await withTimeout(new Promise<void>((resolve, reject) => {
        const onOpen = () => { cleanup(); resolve(); };
        const onError = () => { cleanup(); reject(new Error("Native WebSocket transport error.")); };
        const onClose = (event: CloseEvent) => {
          cleanup();
          reject(new Error("Native WebSocket closed before opening (" + event.code + "): " + (event.reason || "no reason")));
        };
        const cleanup = () => {
          nativeSocket?.removeEventListener("open", onOpen);
          nativeSocket?.removeEventListener("error", onError);
          nativeSocket?.removeEventListener("close", onClose);
        };
        nativeSocket?.addEventListener("open", onOpen);
        nativeSocket?.addEventListener("error", onError);
        nativeSocket?.addEventListener("close", onClose);
      }), 12000, "MetaApi native WebSocket connection");
      await onStage("websocket_open_native");
      return new MetaApiTcpWebSocket(nativeSocket);
    } catch (error) {
      nativeFailure = error instanceof Error ? error.message : String(error);
      try { nativeSocket?.close(); } catch {}
    }

    // Cloudflare's documented fetch-based outbound WebSocket upgrade is the
    // fallback. The fetch URL must use https://, not wss://.
    const fetchUrl = new URL(target.toString());
    fetchUrl.protocol = "https:";
    await onStage("fetch_websocket_fallback");
    const response = await withTimeout(fetch(fetchUrl.toString(), {
      headers: { Upgrade: "websocket" },
    }), 15000, "MetaApi WebSocket HTTP upgrade");
    const socket = (response as Response & { webSocket?: WebSocket & { accept(): void } }).webSocket;
    if (!socket) {
      let detail = "";
      try { detail = (await response.text()).slice(0, 300); } catch {}
      throw new Error(
        "MetaApi WebSocket rejected both transports. Native: " + nativeFailure +
        ". Fetch upgrade: HTTP " + response.status + " " + response.statusText +
        (detail ? ": " + detail : "")
      );
    }
    socket.accept();
    await onStage("websocket_open_fetch");
    return new MetaApiTcpWebSocket(socket);
  }
}

export class MetaApiSyncDurableObject {
  private socket: MetaApiTcpWebSocket | null = null;
  private namespaceConnected = false;
  private subscribeRequestId = "";
  private synchronizeRequestId = "";
  private streamingAccountId = "";
  private streamingRegion = "";
  private accountId = "";
  private status: SyncStatus = { ...EMPTY_STATUS };

  private async updateTerminalSnapshot(patch: Record<string, unknown>) {
    const current = await this.state.storage.get<Record<string, unknown>>("terminal-snapshot") || {};
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    await this.state.storage.put("terminal-snapshot", next);
  }

  constructor(private readonly state: SyncState, private readonly env: SyncEnv) {}

  private async save(patch: Partial<SyncStatus>) {
    this.status = {
      ...this.status, ...patch,
      configured: !!(this.env.METAAPI_TOKEN && (this.accountId || this.env.METAAPI_ACCOUNT_ID)),
      accountId: this.accountId || this.env.METAAPI_ACCOUNT_ID || null,
      lastEventAt: new Date().toISOString(),
    };
    await this.state.storage.put("metaapi-sync-status", this.status);
  }

  private async load() {
    const stored = await this.state.storage.get<SyncStatus>("metaapi-sync-status");
    if (stored) this.status = stored;
    this.accountId = await this.state.storage.get<string>("metaapi-account-id") || this.env.METAAPI_ACCOUNT_ID || "";
    this.status = {
      ...EMPTY_STATUS, ...this.status,
      configured: !!(this.env.METAAPI_TOKEN && this.accountId),
      accountId: this.accountId || null,
    };
    return this.status;
  }

  private sendEvent(event: string, payload: Record<string, unknown>) {
    if (!this.socket || this.socket.readyState !== MetaApiTcpWebSocket.OPEN || !this.namespaceConnected) {
      throw new Error("MetaApi streaming socket is not ready.");
    }
    this.socket.send("42" + JSON.stringify([event, payload]));
  }

  private async processSocketMessage(raw: string) {
    // Engine.IO may combine multiple packets in one WebSocket frame.
    for (const packet of raw.split("\x1e")) {
      if (!packet) continue;
      if (packet.startsWith("0")) {
        // Engine.IO open packet. Establish the Socket.IO namespace.
        void this.save({ connectionStage: "engine_open" });
        if (this.socket?.readyState === MetaApiTcpWebSocket.OPEN) this.socket.send("40");
        continue;
      }
      if (packet === "2") {
        this.socket?.send("3");
        void this.save({});
        continue;
      }
      if (packet.startsWith("1")) {
        this.namespaceConnected = false;
        void this.save({ connected: false, connectedToBroker: false, authenticated: false, synchronized: false, error: "MetaApi Socket.IO session closed." });
        this.socket?.close();
        continue;
      }
      if (packet.startsWith("40")) {
        this.namespaceConnected = true;
        void this.save({ connectionStage: "socketio_namespace_connected" });
        // Official MetaApi sequence: subscribe first, wait for the
        // synchronization: authenticated event, then send synchronize.
        this.subscribeRequestId = crypto.randomUUID();
        this.sendEvent("request", {
          accountId: this.streamingAccountId || this.accountId,
          type: "subscribe",
          requestId: this.subscribeRequestId,
        });
        continue;
      }
      if (packet.startsWith("42")) {
        let message: unknown;
        try { message = JSON.parse(packet.slice(2)); } catch { continue; }
        if (!Array.isArray(message) || typeof message[0] !== "string") continue;
        const event = message[0];
        const data = message[1] && typeof message[1] === "object" ? message[1] as Record<string, unknown> : {};
        void this.save({ lastServerEvent: event + (data.type ? ":" + String(data.type) : "") });
        if (event === "response") {
          const requestId = String(data.requestId || "");
          if (requestId === this.subscribeRequestId) void this.save({ connectionStage: "subscribe_acknowledged", error: null });
          else if (requestId === this.synchronizeRequestId) void this.save({ connectionStage: "synchronize_acknowledged", error: null });
        } else if (event === "synchronization") {
          if (data.accountId !== (this.streamingAccountId || this.accountId)) continue;
          const type = String(data.type || "");
          if (type === "authenticated") {
            void this.save({ authenticated: true, error: null });
            // MetaApi requires a second synchronize request after the terminal
            // reports authenticated; use a new requestId as in its official example.
            this.synchronizeRequestId = crypto.randomUUID();
            this.sendEvent("request", {
              accountId: this.streamingAccountId || this.accountId,
              type: "synchronize",
              requestId: this.synchronizeRequestId,
              startingDealTime: new Date(Date.now() - 7 * 86400_000).toISOString(),
              startingHistoryOrderTime: new Date(Date.now() - 7 * 86400_000).toISOString(),
            });
          } else if (type === "status") {
            const connected = data.connected === true;
            const authenticated = data.authenticated === true;
            void this.save({
              connected,
              connectedToBroker: connected,
              authenticated,
              synchronized: connected && authenticated ? this.status.synchronized : false,
              terminalSynchronized: connected && authenticated ? this.status.terminalSynchronized : false,
              error: connected && authenticated ? null : "MetaApi terminal is not connected and authenticated.",
            });
          } else if (type === "orderSynchronizationFinished") {
            void this.save({ ordersSynchronized: true });
            this.refreshSynchronizedFlag();
          } else if (type === "dealSynchronizationFinished") {
            void this.save({ dealsSynchronized: true });
            this.refreshSynchronizedFlag();
          } else if (type === "accountInformation") {
            if (data.accountInformation && typeof data.accountInformation === "object") void this.updateTerminalSnapshot({ accountInformation: data.accountInformation, lastSequenceNumber: data.sequenceNumber ?? null });
          } else if (type === "positions") {
            void this.updateTerminalSnapshot({ positions: Array.isArray(data.positions) ? data.positions.slice(0, 500) : [], lastSequenceNumber: data.sequenceNumber ?? null });
          } else if (type === "orders") {
            void this.updateTerminalSnapshot({ orders: Array.isArray(data.orders) ? data.orders.slice(0, 500) : [], lastSequenceNumber: data.sequenceNumber ?? null });
          } else if (type === "deals") {
            void this.updateTerminalSnapshot({ deals: Array.isArray(data.deals) ? data.deals.slice(-1000) : [], lastSequenceNumber: data.sequenceNumber ?? null });
          } else if (type === "update") {
            const current: any = await this.state.storage.get("terminal-snapshot") || {};
            const patch: Record<string, unknown> = {};
            if (Array.isArray(data.updatedPositions) || Array.isArray(data.removedPositionIds)) {
              const items = new Map<string, any>((current.positions || []).map((p: any) => [String(p.id ?? p.ticket), p]));
              for (const id of (Array.isArray(data.removedPositionIds) ? data.removedPositionIds : []) as unknown[]) items.delete(String(id));
              for (const p of (Array.isArray(data.updatedPositions) ? data.updatedPositions : []) as any[]) items.set(String(p.id ?? p.ticket), p);
              patch.positions = Array.from(items.values()).slice(-500);
            }
            if (Array.isArray(data.updatedOrders) || Array.isArray(data.completedOrderIds)) {
              const items = new Map<string, any>((current.orders || []).map((o: any) => [String(o.id ?? o.ticket), o]));
              for (const id of (Array.isArray(data.completedOrderIds) ? data.completedOrderIds : []) as unknown[]) items.delete(String(id));
              for (const o of (Array.isArray(data.updatedOrders) ? data.updatedOrders : []) as any[]) items.set(String(o.id ?? o.ticket), o);
              patch.orders = Array.from(items.values()).slice(-500);
            }
            if (Array.isArray(data.deals)) patch.deals = [...(current.deals || []), ...data.deals].slice(-1000);
            if (data.sequenceNumber !== undefined) patch.lastSequenceNumber = data.sequenceNumber;
            if (Object.keys(patch).length) void this.updateTerminalSnapshot(patch);
          }
        } else if (event === "processingError") {
          const messageText = String(data.message || data.error || "MetaApi synchronization error").slice(0, 900);
          const detail = [
            typeof data.name === "string" ? data.name : "",
            typeof data.code === "string" ? data.code : "",
            typeof data.stringCode === "string" ? data.stringCode : "",
            typeof data.numericCode === "number" ? String(data.numericCode) : "",
            messageText,
          ].filter(Boolean).join(": ").slice(0, 1200);
          const safeDetails = data.details && typeof data.details === "object"
            ? JSON.stringify(data.details).slice(0, 700)
            : typeof data.details === "string" ? data.details.slice(0, 700) : null;
          void this.save({
            synchronized: false,
            connectionStage: "processing_error",
            lastServerError: detail,
            error: detail,
            lastServerErrorCode: typeof data.stringCode === "string" ? data.stringCode : typeof data.code === "string" ? data.code : typeof data.numericCode === "number" ? data.numericCode : null,
            lastServerErrorAccountId: typeof data.accountId === "string" ? data.accountId : null,
            lastServerErrorRequestId: typeof data.requestId === "string" ? data.requestId : null,
            lastServerErrorHost: typeof data.host === "string" ? data.host : null,
            lastServerErrorDetails: safeDetails || JSON.stringify({
              type: data.type ?? null,
              accountId: data.accountId ?? null,
              requestId: data.requestId ?? null,
              host: data.host ?? null,
              metadata: data.metadata ?? null,
            }).slice(0, 700),
          }).then(() => {
            // A processingError means this subscription attempt has failed.
            // Do not keep a heartbeat-alive socket that can never authenticate.
            try { this.socket?.close(); } catch {}
            void this.state.storage.setAlarm(Date.now() + 10_000);
          });
        }
        continue;
      }
      if (packet.startsWith("44")) {
        let detail = "MetaApi Socket.IO namespace connection failed.";
        try {
          const parsed = JSON.parse(packet.slice(2));
          if (parsed && typeof parsed.message === "string") detail += " " + parsed.message.slice(0, 180);
          else if (parsed && typeof parsed === "object") detail += " " + JSON.stringify(parsed).slice(0, 180);
        } catch { detail += " Packet: " + packet.slice(0, 180); }
        void this.save({ synchronized: false, connectionStage: "socketio_connect_error", error: detail });
        this.socket?.close();
        continue;
      }
      if (packet.startsWith("4") && !packet.startsWith("40") && !packet.startsWith("42")) {
        void this.save({ connectionStage: "engine_or_socketio_error", error: ("MetaApi server error packet: " + packet.slice(0, 200)).slice(0, 240) });
        continue;
      }
    }
  }

  private refreshSynchronizedFlag() {
    const terminalSynchronized =
      this.status.connectedToBroker &&
      this.status.authenticated &&
      this.status.ordersSynchronized &&
      this.status.dealsSynchronized;
    if (terminalSynchronized && !this.status.terminalSynchronized) {
      void this.save({ terminalSynchronized: true });
    }
    if (terminalSynchronized && !this.status.synchronized) {
      void this.save({ synchronized: true, synchronizedAt: new Date().toISOString(), error: null });
    }
  }

  private async checkProvisioningAccount() {
    const token = this.env.METAAPI_TOKEN;
    const accountId = this.accountId || this.env.METAAPI_ACCOUNT_ID;
    if (!token || !accountId) return;
    const configuredRegionHost = (() => {
      try { return new URL(this.env.METAAPI_REGION_URL || "https://mt-client-api-v1.london.agiliumtrade.ai").hostname; }
      catch { return null; }
    })();
    try {
      const response = await fetch("https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/" + encodeURIComponent(accountId), {
        method: "GET",
        headers: { "auth-token": token, "Accept": "application/json" },
      });
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      if (!response.ok) {
        const detail = String(body.message || body.error || ("HTTP " + response.status)).slice(0, 220);
        await this.save({
          configuredRegionHost,
          provisioningCheckedAt: new Date().toISOString(),
          provisioningError: detail,
        });
        return;
      }
      const region = typeof body.region === "string" ? body.region : null;
      const state = typeof body.state === "string" ? body.state : null;
      const connectionStatus = typeof body.connectionStatus === "string" ? body.connectionStatus : null;
      // This stream subscribes using the PRIMARY account ID, so it must use
      // the primary account's region. A connected backup replica is not a
      // reason to route the primary account ID to the backup region.
      this.streamingAccountId = accountId;
      this.streamingRegion = region || "london";
      await this.save({
        accountRegion: region,
        accountState: state,
        accountConnectionStatus: connectionStatus,
        streamingAccountId: this.streamingAccountId,
        streamingRegion: this.streamingRegion,
        configuredRegionHost: "mt-client-api-v1." + this.streamingRegion + ".agiliumtrade.ai",
        provisioningCheckedAt: new Date().toISOString(),
        provisioningError: null,
      });
    } catch (error) {
      await this.save({
        configuredRegionHost,
        provisioningCheckedAt: new Date().toISOString(),
        provisioningError: error instanceof Error ? error.message.slice(0, 220) : "Provisioning API request failed.",
      });
    }
  }

  private async connect() {
    await this.load();
    await this.checkProvisioningAccount();
    if (!this.env.METAAPI_TOKEN || !this.accountId) {
      await this.save({ connected: false, connectedToBroker: false, authenticated: false, synchronized: false, error: "MetaApi token or account ID is missing." });
      return this.status;
    }
    if (this.socket && (this.socket.readyState === MetaApiTcpWebSocket.OPEN || this.socket.readyState === MetaApiTcpWebSocket.CONNECTING)) {
      if (this.status.connectionStage !== "processing_error" && this.status.connectionStage !== "processing_error_then_closed") {
        return this.status;
      }
      // A prior processingError leaves the WebSocket open but unusable.
      // Explicit connect must replace that failed session.
      try { this.socket.close(); } catch {}
      this.socket = null;
      this.namespaceConnected = false;
    }
    // Use the primary account's documented regional API host and the
    // Socket.IO path shown in MetaApi's subscribe example (/ws, no trailing slash).
    const region = this.streamingRegion || "london";
    const url = new URL("wss://mt-client-api-v1." + region + ".agiliumtrade.ai/ws");
    url.searchParams.set("EIO", "4");
    url.searchParams.set("transport", "websocket");
    url.searchParams.set("auth-token", this.env.METAAPI_TOKEN);
    await this.save({
      connected: false, connectedToBroker: false, authenticated: false,
      synchronized: false, ordersSynchronized: false, dealsSynchronized: false, terminalSynchronized: false,
      synchronizedAt: null, error: null, connectionStage: "opening_websocket",
    });
    try {
      const socket = await MetaApiTcpWebSocket.connect(url.toString(), stage => this.save({ connectionStage: stage, error: null }));
      socket.addEventListener("open", () => {
        void this.save({ connectionStage: "websocket_open", error: null });
      });
      this.socket = socket;
      // A completed transport handshake is distinct from broker connection
      // and terminal authentication, which are confirmed by later events.
      await this.save({ connected: true, connectionStage: "websocket_open", error: null });
      socket.addEventListener("message", event => {
        if (typeof event.data === "string") void this.processSocketMessage(event.data);
      });
      socket.addEventListener("error", () => {
        void this.save({ connected: false, connectedToBroker: false, synchronized: false, error: "MetaApi streaming WebSocket error." });
      });
      socket.addEventListener("close", event => {
        this.namespaceConnected = false;
        this.socket = null;
        const reason = String(event.reason || "").slice(0, 160);
        const priorError = this.status.lastServerError || this.status.error;
        const closeDetail = `WebSocket closed (${event.code})${reason ? `: ${reason}` : ""}; reconnect scheduled.`;
        void this.save({ connected: false, connectedToBroker: false, authenticated: false, synchronized: false, connectionStage: this.status.lastServerError ? "processing_error_then_closed" : "websocket_closed", closeCode: event.code, closeReason: reason || null, error: priorError ? `${priorError} | ${closeDetail}`.slice(0, 400) : closeDetail });
        void this.state.storage.setAlarm(Date.now() + 10_000);
      });
      await this.state.storage.setAlarm(Date.now() + 60_000);
    } catch (error) {
      await this.save({ connected: false, connectedToBroker: false, authenticated: false, synchronized: false, connectionStage: "websocket_connect_failed", error: error instanceof Error ? error.message.slice(0, 240) : "Unable to open MetaApi streaming connection." });
      await this.state.storage.setAlarm(Date.now() + 10_000);
    }
    return this.status;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/connect" && request.method === "POST") {
      const body: any = await request.json().catch(() => ({}));
      const requestedAccountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
      if (!/^[a-f0-9-]{20,64}$/i.test(requestedAccountId)) return Response.json({error:"A valid MetaApi account ID is required."},{status:400});
      const existing = await this.state.storage.get<string>("metaapi-account-id");
      if (existing && existing !== requestedAccountId) return Response.json({error:"This synchronization instance is already bound to another account."},{status:409});
      this.accountId = requestedAccountId;
      await this.state.storage.put("metaapi-account-id", requestedAccountId);
      const status = await this.connect();
      return Response.json(status, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/status" && request.method === "GET") {
      return Response.json(await this.load(), { headers: { "Cache-Control": "no-store" } });
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const eventAge = Date.now() - Date.parse(String(this.status.lastEventAt || ""));
    const socketHealthy = !!this.socket &&
      this.socket.readyState === MetaApiTcpWebSocket.OPEN &&
      this.status.connectionStage !== "processing_error" &&
      this.status.connectionStage !== "processing_error_then_closed" &&
      Number.isFinite(eventAge) && eventAge >= 0 && eventAge < 60_000;
    if (!socketHealthy) {
      try { this.socket?.close(); } catch {}
      this.socket = null;
      this.namespaceConnected = false;
      await this.save({
        connected: false, connectedToBroker: false, authenticated: false,
        synchronized: false, terminalSynchronized: false, ordersSynchronized: false, dealsSynchronized: false, error: "MetaApi synchronization heartbeat expired; reconnecting.",
      });
      await this.connect();
    } else {
      await this.state.storage.setAlarm(Date.now() + 60_000);
    }
  }
}
