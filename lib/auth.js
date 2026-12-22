// 身分驗證：驗證 Cloudflare Access 簽發的 JWT（Cf-Access-Jwt-Assertion）。
// 不信任任何未經簽章驗證的 header；Access 環境變數未設定時一律拒絕（503），不靜默放行。

let jwksCache = { url: '', keys: null, at: 0 };

export function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const b64urlJson = s => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

// ACCESS_TEAM_DOMAIN 可填團隊網域，也可直接貼後台顯示的 JWKS 網址
const teamBase = v => String(v).trim().replace(/\/cdn-cgi\/access\/certs\/?$/, '').replace(/\/+$/, '');

async function getKeys(teamDomain, force) {
  const url = teamBase(teamDomain) + '/cdn-cgi/access/certs';
  if (!force && jwksCache.url === url && jwksCache.keys && Date.now() - jwksCache.at < 3600e3) return jwksCache.keys;
  const r = await fetch(url);
  if (!r.ok) throw new Error('無法取得 Access 公鑰');
  const j = await r.json();
  jwksCache = { url, keys: j.keys || [], at: Date.now() };
  return jwksCache.keys;
}

async function verifyAccessJwt(token, env) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256') return null;
  let keys = await getKeys(env.ACCESS_TEAM_DOMAIN, false);
  let jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) { keys = await getKeys(env.ACCESS_TEAM_DOMAIN, true); jwk = keys.find(k => k.kid === header.kid); }
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now - 30) return null;
  if (payload.nbf && payload.nbf > now + 30) return null;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const allowed = String(env.ACCESS_AUD).split(',').map(s => s.trim()).filter(Boolean);
  if (!aud.some(a => allowed.includes(a))) return null;
  const iss = teamBase(env.ACCESS_TEAM_DOMAIN);
  if (payload.iss && payload.iss.replace(/\/+$/, '') !== iss) return null;
  if (!payload.email) return null;
  return String(payload.email).toLowerCase();
}

export const readCookie = (request, name) => { try { return cookie(request, name); } catch { return ''; } };
function cookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
}

// ---------- 帳號密碼 ----------
// PBKDF2-SHA256。次數存在每個帳號上，日後可調高（Workers 免費方案每次請求 CPU 時間有限，30000 次約 5ms）。
export const PW_ITER = 30000;
const te = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function randomToken(n = 32) { return b64u(crypto.getRandomValues(new Uint8Array(n))); }
export async function sha256hex(s) { return hex(await crypto.subtle.digest('SHA-256', te.encode(s))); }
export async function hashPassword(password, saltHex, iter = PW_ITER) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return { hash: hex(bits), salt: hex(salt), iter };
}
// 固定時間比對
export function safeEqual(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
export async function verifyPassword(password, user) {
  if (!user || !user.pw_hash) { await hashPassword(password, '00'.repeat(16)); return false; } // 不存在的帳號也花一樣的時間
  const h = await hashPassword(password, user.pw_salt, user.pw_iter || PW_ITER);
  return safeEqual(h.hash, user.pw_hash);
}
export const SESSION_COOKIE = 'crm_sid';
export const SESSION_DAYS = 7;
export function sessionCookie(token, maxAge) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
export function readSessionToken(request) { return cookie(request, SESSION_COOKIE); }

// 回傳 { email, via, sid? } 或 { error, status }
// 順序：1. 帳號密碼登入的 session cookie　2. 本機測試 DEV_MODE　3. Cloudflare Access（有設定才用）
export async function identify(request, env, db) {
  const tok = readSessionToken(request);
  if (tok && db && /^[A-Za-z0-9_-]{20,80}$/.test(tok)) {
    const sid = await sha256hex(tok);
    const s = await db.prepare('SELECT * FROM sessions WHERE id = ? AND expires_at > ?').bind(sid, Date.now()).first();
    if (s) {
      const now = Date.now(), full = SESSION_DAYS * 86400e3;
      if (s.expires_at - now < full - 86400e3) await db.prepare('UPDATE sessions SET expires_at = ?, last_seen = ? WHERE id = ?').bind(now + full, now, sid).run();
      return { email: s.email, via: 'session', sid, login: s.via };
    }
  }
  // 本機開發專用：只有 DEV_MODE=true 時才接受 X-Dev-Email。正式環境絕對不要設定 DEV_MODE。
  if (env.DEV_MODE === 'true') {
    // <img> 無法帶自訂標頭，本機測試時改由 crm_dev_email cookie 帶入
    const e = request.headers.get('X-Dev-Email') || cookie(request, 'crm_dev_email');
    if (e) return { email: e.toLowerCase(), via: 'dev' };
  }
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || cookie(request, 'CF_Authorization');
  // 沒設定 Access（或已關閉）：一律要用帳號密碼登入，絕不放行
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return { status: 401, error: '尚未登入' };
  try {
    const email = await verifyAccessJwt(token, env);
    if (!email) return { status: 401, error: '登入憑證無效，請重新整理頁面' };
    return { email, via: 'access' };
  } catch (e) {
    return { status: 503, error: '驗證服務暫時無法使用：' + e.message };
  }
}
