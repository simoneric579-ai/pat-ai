import type { D1Database } from "./execution/d1Ledger";

type Env = { FLIP_DB?: D1Database; METAAPI_TOKEN?: string; METAAPI_SYNC?: { idFromName(name:string): any; get(id:any): any }; RESEND_API_KEY?: string; PASSWORD_RESET_FROM?: string };
const COOKIE = "__Host-patwin_user";
const SESSION_SECONDS = 60 * 60 * 24 * 14;
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "https://localhost", "Access-Control-Allow-Credentials": "true" };

function reply(data: unknown, status = 200, headers: Record<string,string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function readCookie(request: Request, name: string): string {
  const row = (request.headers.get("Cookie") || "").split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
  if (!row) return "";
  try { return decodeURIComponent(row.slice(name.length + 1)); } catch { return ""; }
}
async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, x => x.toString(16).padStart(2, "0")).join("");
}
// Cloudflare Workers production WebCrypto rejects PBKDF2 counts above 100,000.\nasync function passwordHash(password: string, salt: string): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 100000, hash: "SHA-256" }, material, 256);
  return Array.from(new Uint8Array(bits), x => x.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string): boolean { if (a.length !== b.length) return false; let diff = 0; for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
}
function setSession(token: string) {
  return { "Set-Cookie": COOKIE + "=" + encodeURIComponent(token) + "; Path=/; Max-Age=" + SESSION_SECONDS + "; HttpOnly; Secure; SameSite=Lax" };
}
function clearSession() {
  return { "Set-Cookie": COOKIE + "=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" };
}
export async function userSession(request: Request, db?: D1Database): Promise<{ id: string; email: string } | null> {
  if (!db) return null;
  const token = readCookie(request, COOKIE);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const row = await db.prepare(`SELECT u.id, u.email FROM app_user_sessions s JOIN app_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.status='ACTIVE' LIMIT 1`)
    .bind(await sha256(token), Math.floor(Date.now()/1000)).first<{id:string;email:string}>();
  return row || null;
}
export async function multiUserRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url), path = url.pathname, db = env.FLIP_DB;
  if (!path.startsWith("/auth/") && !path.startsWith("/api/user/")) return null;
  if (!db) return reply({ error: "Multi-user database is not configured. Apply worker/migrations/0006_multi_user_profiles.sql first." }, 503);

  if (path === "/auth/register" && request.method === "POST") {
    const body: any = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return reply({ error: "Enter a valid email address." }, 400);
    if (password.length < 12 || password.length > 128) return reply({ error: "Password must be 12–128 characters." }, 400);
    const id = crypto.randomUUID(), salt = randomToken().slice(0, 32);
    const hash = await passwordHash(password, salt);
    try {
      await db.batch([
        db.prepare("INSERT INTO app_users (id,email,password_hash,password_salt) VALUES (?,?,?,?)").bind(id,email,hash,salt),
        db.prepare("INSERT INTO app_user_preferences (user_id) VALUES (?)").bind(id)
      ]);
    } catch { return reply({ error: "An account with that email may already exist." }, 409); }
    const token = randomToken(), expires = Math.floor(Date.now()/1000) + SESSION_SECONDS;
    await db.prepare("INSERT INTO app_user_sessions (token_hash,user_id,expires_at) VALUES (?,?,?)").bind(await sha256(token),id,expires).run();
    return reply({ ok:true, user:{id,email}, expires_in:SESSION_SECONDS, trading_enabled:false }, 201, setSession(token));
  }

  if (path === "/auth/login" && request.method === "POST") {
    const body: any = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const row = await db.prepare("SELECT id,email,password_hash,password_salt FROM app_users WHERE email=? AND status='ACTIVE' LIMIT 1").bind(email).first<any>();
    if (!row || !safeEqual(await passwordHash(password,row.password_salt),row.password_hash)) return reply({ error:"Email or password is incorrect." },401);
    const token = randomToken(), expires = Math.floor(Date.now()/1000) + SESSION_SECONDS;
    await db.prepare("INSERT INTO app_user_sessions (token_hash,user_id,expires_at) VALUES (?,?,?)").bind(await sha256(token),row.id,expires).run();
    return reply({ ok:true,user:{id:row.id,email:row.email},expires_in:SESSION_SECONDS },200,setSession(token));
  }

  if (path === "/auth/logout" && request.method === "POST") {
    const token = readCookie(request,COOKIE);
    if (token) await db.prepare("DELETE FROM app_user_sessions WHERE token_hash=?").bind(await sha256(token)).run();
    return reply({ok:true},200,clearSession());
  }

  if (path === "/auth/forgot-password" && request.method === "POST") {
    const body: any = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length > 254) return reply({ error: "Enter a valid email address." }, 400);
    if (!env.RESEND_API_KEY || !env.PASSWORD_RESET_FROM) return reply({ error: "Password recovery email is not configured yet. Please try again later." }, 503);
    const now = Math.floor(Date.now()/1000);
    const emailHash = await sha256(email);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = await sha256(ip);
    const counts = await db.prepare("SELECT SUM(CASE WHEN email_hash=? THEN 1 ELSE 0 END) AS email_count, SUM(CASE WHEN ip_hash=? THEN 1 ELSE 0 END) AS ip_count FROM app_user_password_reset_requests WHERE created_at>?")
      .bind(emailHash, ipHash, now-3600).first<any>();
    if (Number(counts?.email_count || 0) < 3 && Number(counts?.ip_count || 0) < 10) {
      await db.prepare("INSERT INTO app_user_password_reset_requests (email_hash,ip_hash,created_at) VALUES (?,?,?)").bind(emailHash,ipHash,now).run();
      const userRow = await db.prepare("SELECT id,email FROM app_users WHERE email=? COLLATE NOCASE AND status='ACTIVE' LIMIT 1").bind(email).first<{id:string;email:string}>();
      if (userRow) {
        const token = randomToken();
        const tokenHash = await sha256(token);
        const expires = now + 900;
        await db.prepare("INSERT INTO app_user_password_reset_tokens (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
          .bind(crypto.randomUUID(),userRow.id,tokenHash,expires).run();
        const resetUrl = "https://pat-ai.simoneric579.workers.dev/account.html?reset=" + token;
        try {
          const mail = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({
              from: env.PASSWORD_RESET_FROM,
              to: [userRow.email],
              subject: "Reset your Patwin AI password",
              html: "<div style='font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172033'><h2>Reset your Patwin AI password</h2><p>We received a request to reset your password. This link expires in 15 minutes and can only be used once.</p><p><a href='" + resetUrl + "' style='display:inline-block;padding:12px 18px;background:#d6b66c;color:#15130e;text-decoration:none;border-radius:8px;font-weight:bold'>Reset password</a></p><p>If you did not request this, you can ignore this email. Your password will not change.</p></div>"
            })
          });
          if (!mail.ok) console.error("Password reset email provider rejected a message.");
        } catch { console.error("Password reset email delivery failed."); }
      }
    }
    return reply({ ok:true, message:"If an active Patwin AI account matches that email, a password reset link will be sent. Check your inbox and spam folder." });
  }

  if (path === "/auth/reset-password" && request.method === "POST") {
    const body: any = await request.json().catch(() => null);
    const token = typeof body?.token === "string" ? body.token : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!/^[a-f0-9]{64}$/.test(token)) return reply({ error:"This reset link is invalid or expired. Request a new one." },400);
    if (password.length < 12 || password.length > 128) return reply({ error:"Password must be 12–128 characters." },400);
    const tokenHash = await sha256(token);
    const now = Math.floor(Date.now()/1000);
    const reset = await db.prepare("SELECT user_id FROM app_user_password_reset_tokens WHERE token_hash=? AND expires_at>? AND consumed_at IS NULL LIMIT 1")
      .bind(tokenHash,now).first<{user_id:string}>();
    if (!reset) return reply({ error:"This reset link is invalid or expired. Request a new one." },400);
    const salt = randomToken().slice(0,32);
    const hash = await passwordHash(password,salt);
    const nonce = randomToken();
    const results = await db.batch([
      db.prepare("UPDATE app_user_password_reset_tokens SET consumed_at=?,consumed_nonce=? WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?").bind(now,nonce,tokenHash,now),
      db.prepare("UPDATE app_users SET password_hash=?,password_salt=? WHERE id=? AND EXISTS (SELECT 1 FROM app_user_password_reset_tokens WHERE token_hash=? AND consumed_nonce=? AND consumed_at=?)").bind(hash,salt,reset.user_id,tokenHash,nonce,now),
      db.prepare("DELETE FROM app_user_sessions WHERE user_id=?").bind(reset.user_id),
      db.prepare("DELETE FROM app_user_password_reset_tokens WHERE user_id=? AND token_hash<>?").bind(reset.user_id,tokenHash)
    ]);
    if (!Number(results?.[0]?.meta?.changes || 0)) return reply({ error:"This reset link has already been used or expired. Request a new one." },400);
    return reply({ ok:true,message:"Password reset successful. Please sign in with your new password." });
  }

  const user = await userSession(request,db);
  if (!user) return reply({ error:"User login required." },401);

  if (path === "/api/user/me" && request.method === "GET") {
    const prefs = await db.prepare("SELECT risk_per_trade_pct,daily_drawdown_limit_pct,total_drawdown_limit_pct,trading_pairs_json,trading_sessions_json,automation_mode,break_even_enabled,trailing_stop_enabled,partial_close_enabled FROM app_user_preferences WHERE user_id=?").bind(user.id).first<any>();
    const accounts = await db.prepare("SELECT id,provider,broker_name,mt5_account_login,server_name,connection_status,execution_enabled,created_at FROM app_user_broker_accounts WHERE user_id=? ORDER BY created_at DESC").bind(user.id).all?.<any>() ?? { results: [] };
    return reply({user,preferences:prefs?{...prefs,trading_pairs:JSON.parse(prefs.trading_pairs_json),trading_sessions:JSON.parse(prefs.trading_sessions_json)}:null,broker_accounts:accounts?.results||[],automation_available:false,automation_note:"Automated execution remains disabled until each broker account has an independently authenticated connection, synchronized history, and tested account-specific risk ledger."});
  }

  if (path === "/api/user/broker-accounts/status" && request.method === "GET") {
    const rows = await db.prepare("SELECT id,broker_name,server_name,metaapi_account_id,connection_status,execution_enabled,created_at FROM app_user_broker_accounts WHERE user_id=? AND provider='METAAPI' AND connection_status<>'REVOKED' ORDER BY created_at DESC").bind(user.id).all?.<any>() ?? {results:[]};
    const accounts = [];
    for (const row of rows.results || []) {
      if (!row.metaapi_account_id || !env.METAAPI_TOKEN) {
        accounts.push({id:row.id,broker_name:row.broker_name,server_name:row.server_name,connection_status:row.connection_status,live_connection_status:"UNKNOWN",terminal_state:"UNKNOWN",streaming:null,synchronized:false,execution_enabled:false});
        continue;
      }
      try {
        const response = await fetch("https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts/" + encodeURIComponent(row.metaapi_account_id), {
          headers:{"Accept":"application/json","auth-token":env.METAAPI_TOKEN}
        });
        if (!response.ok) {
          accounts.push({id:row.id,broker_name:row.broker_name,server_name:row.server_name,connection_status:row.connection_status,live_connection_status:"STATUS_UNAVAILABLE",terminal_state:"UNKNOWN",streaming:null,synchronized:false,execution_enabled:false});
          continue;
        }
        const remote:any = await response.json().catch(()=>({}));
        const live = String(remote.connectionStatus || "DISCONNECTED").toUpperCase();
        const state = String(remote.state || "UNKNOWN").toUpperCase();
        const next = live === "CONNECTED" ? "CONNECTED" : (state === "DRAFT" ? "PENDING_AUTH" : (live === "DISCONNECTED" ? "NOT_CONNECTED" : "ERROR"));
        await db.prepare("UPDATE app_user_broker_accounts SET connection_status=?,mt5_account_login=COALESCE(?,mt5_account_login),updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?")
          .bind(next,remote.login ? String(remote.login) : null,row.id,user.id).run();
        let streaming:any = null;
        if (live === "CONNECTED" && env.METAAPI_SYNC) {
          const objectName = "user:" + user.id + ":account:" + row.id;
          const stub = env.METAAPI_SYNC.get(env.METAAPI_SYNC.idFromName(objectName));
          const syncResponse = await stub.fetch("https://metaapi-sync.internal/connect", {
            method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accountId:row.metaapi_account_id})
          });
          const started = await syncResponse.json().catch(()=>({error:"Invalid streaming start response"}));
          const snapshotResponse = await stub.fetch("https://metaapi-sync.internal/status", {method:"GET"});
          streaming = await snapshotResponse.json().catch(()=>started);
        } else if (!env.METAAPI_SYNC) {
          streaming = {error:"Per-user streaming service is not bound to this Worker."};
        } else {
          streaming = {connectionStage:"waiting_for_broker_connection",synchronized:false,error:"MetaApi reports the account is not connected yet."};
        }
        const synchronized = streaming?.synchronized === true && streaming?.ordersSynchronized === true && streaming?.dealsSynchronized === true && streaming?.terminalSynchronized === true;
        accounts.push({id:row.id,broker_name:row.broker_name,server_name:row.server_name,login:remote.login?String(remote.login):null,connection_status:next,live_connection_status:live,terminal_state:state,region:remote.region||null,streaming,synchronized,execution_enabled:false});
      } catch (error) {
        accounts.push({id:row.id,broker_name:row.broker_name,server_name:row.server_name,connection_status:row.connection_status,live_connection_status:"STATUS_UNAVAILABLE",terminal_state:"UNKNOWN",streaming:null,synchronized:false,execution_enabled:false,error:error instanceof Error?error.message.slice(0,180):"Status check failed"});
      }
    }
    return reply({accounts,account_sync_note:"Each account receives its own Durable Object streaming session. SYNCED is reported only after broker connection, terminal authentication, order synchronization and deal synchronization are all confirmed. Automated execution remains disabled."});
  }

  if (path === "/api/user/broker-accounts/connect" && request.method === "POST") {
    if (!env.METAAPI_TOKEN) return reply({error:"Broker connection service is not configured. No credentials were collected."},503);
    const b: any = await request.json().catch(() => null);
    const broker = typeof b?.broker_name === "string" ? b.broker_name.trim().slice(0,80) : "";
    const server = typeof b?.server_name === "string" ? b.server_name.trim().slice(0,120) : "";
    if (!broker || !server || !/^[a-zA-Z0-9 ._()\/-]{2,120}$/.test(server)) return reply({error:"Enter your broker name and exact MT5 server name."},400);
    const existing = await db.prepare("SELECT id FROM app_user_broker_accounts WHERE user_id=? AND server_name=? AND provider='METAAPI' AND connection_status NOT IN ('REVOKED') LIMIT 1").bind(user.id,server).first<{id:string}>();
    if (existing) return reply({error:"You already have a connection request for this server. Use the existing account instead."},409);
    const accountName = ("Patwin user " + user.id.slice(0,8) + " • " + broker).slice(0,120);
    const magic = 100000 + Math.floor(Math.random()*800000000);
    const tx = crypto.randomUUID().replace(/-/g,"");
    const base = "https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai";
    let created: any;
    try {
      const response = await fetch(base + "/users/current/accounts", {
        method:"POST",
        headers:{"Content-Type":"application/json","Accept":"application/json","auth-token":env.METAAPI_TOKEN,"transaction-id":tx},
        body:JSON.stringify({name:accountName,server,platform:"mt5",magic,manualTrades:false})
      });
      created = await response.json().catch(()=>({}));
      if (response.status !== 201 || !created?.id) {
        return reply({error:response.status===202?"MetaApi is still processing broker detection. Please retry after a short wait.":(created?.message||created?.error||"MetaApi could not create a secure draft account."),details:created?.details||null},502);
      }
    } catch {
      return reply({error:"Could not reach MetaApi provisioning. Try again later."},502);
    }
    let configurationLink = "";
    try {
      const linkResponse = await fetch(base + "/users/current/accounts/" + encodeURIComponent(created.id) + "/configuration-link?ttlInDays=1", {
        method:"PUT",headers:{"Accept":"application/json","auth-token":env.METAAPI_TOKEN}
      });
      const linkData: any = await linkResponse.json().catch(()=>({}));
      if (!linkResponse.ok || typeof linkData.configurationLink !== "string") throw new Error("Configuration link unavailable.");
      configurationLink = linkData.configurationLink;
    } catch {
      // Keep the draft linked to this user so a future retry can safely recover it.
      await db.prepare("INSERT INTO app_user_broker_accounts (id,user_id,provider,broker_name,server_name,metaapi_account_id,connection_status,execution_enabled) VALUES (?,?,?,?,?,?,?,0)")
        .bind(crypto.randomUUID(),user.id,"METAAPI",broker,server,created.id,"PENDING_AUTH").run();
      return reply({error:"MetaApi draft created, but its secure configuration link could not be generated. Contact support before retrying.",account_created:true},502);
    }
    const localId=crypto.randomUUID();
    await db.prepare("INSERT INTO app_user_broker_accounts (id,user_id,provider,broker_name,server_name,metaapi_account_id,connection_status,execution_enabled) VALUES (?,?,?,?,?,?,?,0)")
      .bind(localId,user.id,"METAAPI",broker,server,created.id,"PENDING_AUTH").run();
    return reply({ok:true,account:{id:localId,broker_name:broker,server_name:server,connection_status:"PENDING_AUTH",execution_enabled:false},configuration_link:configurationLink,expires_in_hours:24,note:"MetaApi hosts the credential form. Patwin AI does not receive or store your MT5 password. Trading remains disabled until account synchronization and risk checks are completed."},201);
  }

  if (path === "/api/user/preferences" && request.method === "PUT") {
    const b: any = await request.json().catch(() => null);
    if (!b || !Number.isFinite(Number(b.risk_per_trade_pct)) || Number(b.risk_per_trade_pct)<0.1 || Number(b.risk_per_trade_pct)>2 ||
      !Number.isFinite(Number(b.daily_drawdown_limit_pct)) || Number(b.daily_drawdown_limit_pct)<0.5 || Number(b.daily_drawdown_limit_pct)>5 ||
      !Number.isFinite(Number(b.total_drawdown_limit_pct)) || Number(b.total_drawdown_limit_pct)<1 || Number(b.total_drawdown_limit_pct)>10 ||
      !Array.isArray(b.trading_pairs) || b.trading_pairs.length<1 || b.trading_pairs.length>40 ||
      !b.trading_pairs.every((x:any)=>typeof x==="string"&&/^[A-Z0-9._-]{3,20}$/.test(x)) ||
      !Array.isArray(b.trading_sessions) || !b.trading_sessions.every((x:any)=>["ASIA","LONDON","NEW_YORK"].includes(x)) ||
      !["MANUAL","CONFIRM","AUTO"].includes(b.automation_mode) ||
      !["break_even_enabled","trailing_stop_enabled","partial_close_enabled"].every(k=>typeof b[k]==="boolean")) return reply({error:"Invalid trading preferences. Risk and drawdown values are bounded; pairs and sessions must be selected explicitly."},400);
    await db.prepare(`UPDATE app_user_preferences SET risk_per_trade_pct=?,daily_drawdown_limit_pct=?,total_drawdown_limit_pct=?,trading_pairs_json=?,trading_sessions_json=?,automation_mode=?,break_even_enabled=?,trailing_stop_enabled=?,partial_close_enabled=?,updated_at=CURRENT_TIMESTAMP WHERE user_id=?`)
      .bind(Number(b.risk_per_trade_pct),Number(b.daily_drawdown_limit_pct),Number(b.total_drawdown_limit_pct),JSON.stringify([...new Set(b.trading_pairs)]),JSON.stringify([...new Set(b.trading_sessions)]),b.automation_mode,b.break_even_enabled?1:0,b.trailing_stop_enabled?1:0,b.partial_close_enabled?1:0,user.id).run();
    return reply({ok:true,saved:true,execution_enabled:false,note:"Preferences saved. AUTO is a preference only; no live order can be submitted by this profile endpoint."});
  }

  return reply({error:"Not found"},404);
}
