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
};

const EMPTY_STATUS: SyncStatus = {
  configured: false, connected: false, connectedToBroker: false,
  authenticated: false, synchronized: false, ordersSynchronized: false,
  dealsSynchronized: false, terminalSynchronized: false, accountId: null, lastEventAt: null,
  synchronizedAt: null, error: "MetaApi synchronization has not started.", connectionStage: "idle", lastServerEvent: null, lastServerError: null, closeCode: null, closeReason: null, lastServerErrorCode: null, lastServerErrorAccountId: null, lastServerErrorRequestId: null, lastServerErrorHost: null, lastServerErrorDetails: null, accountRegion: null, accountState: null, accountConnectionStatus: null, configuredRegionHost: null, provisioningCheckedAt: null, provisioningError: null,
};


import { connect as connectTcp } from "cloudflare:sockets";

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms.")), ms); })]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

class MetaApiTcpWebSocket {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  readyState = MetaApiTcpWebSocket.CONNECTING;
  private tcp: ReturnType<typeof connectTcp> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private listeners = new Map<string, Array<(event: any) => void>>();
  private buffer = new Uint8Array(0); private fragments: Uint8Array[] = []; private fragmentOpcode = 0;
  addEventListener(type: string, callback: (event: any) => void) { const a=this.listeners.get(type)||[]; a.push(callback); this.listeners.set(type,a); }
  private emit(type:string,event:any={}) { for(const fn of this.listeners.get(type)||[]) { try{fn(event);}catch{} } }
  private concat(a:Uint8Array,b:Uint8Array) { const o=new Uint8Array(a.length+b.length);o.set(a);o.set(b,a.length);return o; }
  private async writeFrame(opcode:number,payload:Uint8Array) {
    if(!this.writer||this.readyState!==MetaApiTcpWebSocket.OPEN) throw new Error("MetaApi TCP stream is not open.");
    const mask=crypto.getRandomValues(new Uint8Array(4)), n=payload.length; let h:Uint8Array;
    if(n<126) h=new Uint8Array([128|opcode,128|n,...mask]);
    else if(n<=65535) h=new Uint8Array([128|opcode,254,(n>>8)&255,n&255,...mask]);
    else { const x=BigInt(n);h=new Uint8Array([128|opcode,255,...new Uint8Array(8).map((_,i)=>Number((x>>BigInt((7-i)*8))&255n)),...mask]); }
    const m=new Uint8Array(n);for(let i=0;i<n;i++)m[i]=payload[i]^mask[i&3];await this.writer.write(this.concat(h,m));
  }
  send(data:string) { void this.writeFrame(1,new TextEncoder().encode(data)).catch(e=>this.fail(e)); }
  private fail(e:unknown) { this.emit("error",{message:e instanceof Error?e.message:String(e)});void this.finish(1006,e instanceof Error?e.message:String(e)); }
  private async finish(code=1000,reason="") { if(this.readyState===MetaApiTcpWebSocket.CLOSED)return;this.readyState=MetaApiTcpWebSocket.CLOSED;try{await this.tcp?.close();}catch{}this.emit("close",{code,reason,wasClean:code===1000}); }
  close() { if(this.readyState===MetaApiTcpWebSocket.CLOSED)return;this.readyState=MetaApiTcpWebSocket.CLOSING;void this.finish(1000,"closed"); }
  private async handshake(url:URL) {
    const kb=crypto.getRandomValues(new Uint8Array(16)),key=btoa(String.fromCharCode(...kb)),host=url.port?url.hostname+":"+url.port:url.hostname;
    const req="GET "+url.pathname+url.search+" HTTP/1.1\r\nHost: "+host+"\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: "+key+"\r\nSec-WebSocket-Version: 13\r\n\r\n";
    await this.writer!.write(new TextEncoder().encode(req));let res=new Uint8Array(0);
    while(true){const r=await this.reader!.read();if(r.done||!r.value)throw new Error("MetaApi closed TCP before WebSocket handshake.");res=this.concat(res,r.value);let end=-1;
      for(let i=0;i<=res.length-4;i++)if(res[i]===13&&res[i+1]===10&&res[i+2]===13&&res[i+3]===10){end=i+4;break;}
      if(end>=0){const headers=new TextDecoder().decode(res.slice(0,end));if(!/^HTTP\/1\.[01] 101\b/m.test(headers))throw new Error("MetaApi WebSocket handshake rejected: "+headers.slice(0,240).replace(/\r?\n/g," "));this.buffer=res.slice(end);return;}
      if(res.length>16384)throw new Error("MetaApi handshake headers exceeded limit.");
    }
  }
  private async readFrames() {
    while(this.readyState===MetaApiTcpWebSocket.OPEN){const r=await this.reader!.read();if(r.done)break;if(r.value?.length)this.buffer=this.concat(this.buffer,r.value);
      while(this.buffer.length>=2){const b0=this.buffer[0],b1=this.buffer[1],op=b0&15,masked=(b1&128)!==0;let n=b1&127,off=2;
        if(n===126){if(this.buffer.length<4)break;n=(this.buffer[2]<<8)|this.buffer[3];off=4;}
        else if(n===127){if(this.buffer.length<10)break;const z=new DataView(this.buffer.buffer,this.buffer.byteOffset+2,8).getBigUint64(0);if(z>16777216n)throw new Error("MetaApi frame exceeds 16 MB.");n=Number(z);off=10;}
        if(masked)off+=4;if(this.buffer.length<off+n)break;let p=this.buffer.slice(off,off+n);if(masked){const m=this.buffer.slice(off-4,off);for(let i=0;i<p.length;i++)p[i]^=m[i&3];}this.buffer=this.buffer.slice(off+n);
        if(op===8){await this.finish(1000,"MetaApi closed stream.");return;}if(op===9){await this.writeFrame(10,p);continue;}if(op===10)continue;
        if(op===0){this.fragments.push(p);if(b0&128){let all=new Uint8Array(0);for(const q of this.fragments)all=this.concat(all,q);const f=this.fragmentOpcode;this.fragments=[];this.fragmentOpcode=0;if(f===1)this.emit("message",{data:new TextDecoder().decode(all)});}continue;}
        if(op===1||op===2){if(!(b0&128)){this.fragmentOpcode=op;this.fragments=[p];continue;}if(op===1)this.emit("message",{data:new TextDecoder().decode(p)});}
      }
    }await this.finish(1006,"MetaApi TCP stream ended.");
  }
  static async connect(raw:string, onStage:(stage:string)=>Promise<void>) {
    const u=new URL(raw);if(u.protocol!=="wss:")throw new Error("MetaApi streaming requires wss://.");
    const c=new MetaApiTcpWebSocket(),tcp=connectTcp({hostname:u.hostname,port:Number(u.port||443)},{secureTransport:"on",allowHalfOpen:true});c.tcp=tcp;
    try {
      await onStage("tcp_connecting");
      await withTimeout(tcp.opened, 12000, "MetaApi TCP/TLS connection");
      c.reader=tcp.readable.getReader();c.writer=tcp.writable.getWriter();
      await onStage("websocket_handshake");
      await withTimeout(c.handshake(u), 12000, "MetaApi WebSocket handshake");
      c.readyState=MetaApiTcpWebSocket.OPEN;c.emit("open",{});void c.readFrames().catch(e=>c.fail(e));return c;
    } catch (error) { try { await tcp.close(); } catch {} throw error; }
  }
}

export class MetaApiSyncDurableObject {
  private socket: MetaApiTcpWebSocket | null = null;
  private namespaceConnected = false;
  private subscribeRequestId = "";
  private synchronizeRequestId = "";
  private streamingAccountId = "";
  private streamingRegion = "";
  private status: SyncStatus = { ...EMPTY_STATUS };

  constructor(private readonly state: SyncState, private readonly env: SyncEnv) {}

  private async save(patch: Partial<SyncStatus>) {
    this.status = {
      ...this.status, ...patch,
      configured: !!(this.env.METAAPI_TOKEN && this.env.METAAPI_ACCOUNT_ID),
      accountId: this.env.METAAPI_ACCOUNT_ID || null,
      lastEventAt: new Date().toISOString(),
    };
    await this.state.storage.put("metaapi-sync-status", this.status);
  }

  private async load() {
    const stored = await this.state.storage.get<SyncStatus>("metaapi-sync-status");
    if (stored) this.status = stored;
    this.status = {
      ...EMPTY_STATUS, ...this.status,
      configured: !!(this.env.METAAPI_TOKEN && this.env.METAAPI_ACCOUNT_ID),
      accountId: this.env.METAAPI_ACCOUNT_ID || null,
    };
    return this.status;
  }

  private sendEvent(event: string, payload: Record<string, unknown>) {
    if (!this.socket || this.socket.readyState !== MetaApiTcpWebSocket.OPEN || !this.namespaceConnected) {
      throw new Error("MetaApi streaming socket is not ready.");
    }
    this.socket.send("42" + JSON.stringify([event, payload]));
  }

  private processSocketMessage(raw: string) {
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
          accountId: this.streamingAccountId || this.env.METAAPI_ACCOUNT_ID,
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
          if (data.accountId !== (this.streamingAccountId || this.env.METAAPI_ACCOUNT_ID)) continue;
          const type = String(data.type || "");
          if (type === "authenticated") {
            void this.save({ authenticated: true, error: null });
            // MetaApi requires a second synchronize request after the terminal
            // reports authenticated; use a new requestId as in its official example.
            this.synchronizeRequestId = crypto.randomUUID();
            this.sendEvent("request", {
              accountId: this.streamingAccountId || this.env.METAAPI_ACCOUNT_ID,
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
    const accountId = this.env.METAAPI_ACCOUNT_ID;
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
      const replicas = Array.isArray(body.accountReplicas) ? body.accountReplicas as Array<Record<string, unknown>> : [];
      const connectedReplica = replicas.find(replica => replica.state === "DEPLOYED" && replica.connectionStatus === "CONNECTED" && typeof replica._id === "string" && typeof replica.region === "string");
      // Replicas have their own IDs, but streaming requests use the primary account ID.
      this.streamingAccountId = accountId;
      const replicaRegion = connectedReplica && typeof connectedReplica.region === "string" ? connectedReplica.region : null;
      // MetaApi backup region IDs map to their underlying regional API hostname.
      this.streamingRegion = replicaRegion?.startsWith("backup-") ? replicaRegion.slice("backup-".length) : (replicaRegion || region || "new-york");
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
    if (!this.env.METAAPI_TOKEN || !this.env.METAAPI_ACCOUNT_ID) {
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
    // MetaApi official Socket.IO streaming examples use the global gateway.
    // Do not derive this WebSocket host from a backup replica region.
    const base = "wss://mt-client-api-v1.agiliumtrade.agiliumtrade.ai";
    const url = base + "/ws?EIO=4&transport=websocket&auth-token=" + encodeURIComponent(this.env.METAAPI_TOKEN);
    await this.save({
      connected: false, connectedToBroker: false, authenticated: false,
      synchronized: false, ordersSynchronized: false, dealsSynchronized: false, terminalSynchronized: false,
      synchronizedAt: null, error: null, connectionStage: "opening_websocket",
    });
    try {
      const socket = await MetaApiTcpWebSocket.connect(url, stage => this.save({ connectionStage: stage, error: null }));
      socket.addEventListener("open", () => {
        void this.save({ connectionStage: "websocket_open", error: null });
      });
      this.socket = socket;
      socket.addEventListener("message", event => {
        if (typeof event.data === "string") this.processSocketMessage(event.data);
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
