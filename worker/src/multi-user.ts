import type { D1Database } from "./execution/d1Ledger";

type Env = { FLIP_DB?: D1Database };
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
async function passwordHash(password: string, salt: string): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 310000, hash: "SHA-256" }, material, 256);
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

  const user = await userSession(request,db);
  if (!user) return reply({ error:"User login required." },401);

  if (path === "/api/user/me" && request.method === "GET") {
    const prefs = await db.prepare("SELECT risk_per_trade_pct,daily_drawdown_limit_pct,total_drawdown_limit_pct,trading_pairs_json,trading_sessions_json,automation_mode,break_even_enabled,trailing_stop_enabled,partial_close_enabled FROM app_user_preferences WHERE user_id=?").bind(user.id).first<any>();
    const accounts = await db.prepare("SELECT id,provider,broker_name,mt5_account_login,server_name,connection_status,execution_enabled,created_at FROM app_user_broker_accounts WHERE user_id=? ORDER BY created_at DESC").bind(user.id).all?.<any>() ?? { results: [] };
    return reply({user,preferences:prefs?{...prefs,trading_pairs:JSON.parse(prefs.trading_pairs_json),trading_sessions:JSON.parse(prefs.trading_sessions_json)}:null,broker_accounts:accounts?.results||[],automation_available:false,automation_note:"Automated execution remains disabled until each broker account has an independently authenticated connection, synchronized history, and tested account-specific risk ledger."});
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
