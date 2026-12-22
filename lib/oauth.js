// Google／LINE 登入（v1.26.0，rules.md §19）：OAuth 2.0 授權碼流程＋OpenID Connect（state、nonce、PKCE）。
// 金鑰只存在 Cloudflare Worker 的祕密；沒有設定的那一家不顯示按鈕、端點回 503，不影響帳號密碼登入。
import { HttpError, json, audit, str } from './api.js';
import { identify, verifyPassword, randomToken, sha256hex, safeEqual, readCookie, b64urlToBytes, b64urlJson } from './auth.js';

export const OAUTH_SCHEMA = [
  // 帳號綁定的 Google／LINE：一律以對方的使用者 id（sub）認人，不用 Email。每個帳號每一家最多綁一個
  `CREATE TABLE IF NOT EXISTS user_identities (provider TEXT NOT NULL, sub TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    ext_email TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_login INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (provider, sub))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_identities_email ON user_identities(email, provider)`,
  // 已通過 Google／LINE 驗證、但還沒有對應帳號的人：等他綁定既有帳號或送出申請（30 分鐘有效，只存權杖雜湊）
  `CREATE TABLE IF NOT EXISTS oauth_tickets (id TEXT PRIMARY KEY, provider TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    ext_email TEXT NOT NULL DEFAULT '', email_ok INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL)`,
];

const PROVIDERS = {
  google: { name: 'Google', id: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET', scope: 'openid email profile',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    iss: ['https://accounts.google.com', 'accounts.google.com'], extra: { prompt: 'select_account' } },
  line: { name: 'LINE', id: 'LINE_CHANNEL_ID', secret: 'LINE_CHANNEL_SECRET', scope: 'openid profile',
    auth: 'https://access.line.me/oauth2/v2.1/authorize', token: 'https://api.line.me/oauth2/v2.1/token',
    iss: ['https://access.line.me'], extra: {} },
};
const FLOW_COOKIE = 'crm_oauth', TICKET_COOKIE = 'crm_oauth_new';
const FLOW_SEC = 600, TICKET_SEC = 1800;
const setCookie = (name, v, age) => `${name}=${v}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
export const clearTicketCookie = setCookie(TICKET_COOKIE, '', 0);

const val = (env, k) => String(env[k] || '').trim();
export const oauthReady = (env, p) => !!(val(env, PROVIDERS[p].id) && val(env, PROVIDERS[p].secret));
const callbackUrl = (url, p) => `${url.origin}/api/oauth/${p}/callback`;

export async function identitiesOf(db, email) {
  return (await db.prepare('SELECT provider, name, ext_email, created_at FROM user_identities WHERE email = ? ORDER BY provider').bind(email).all()).results;
}

// 檢查 ID token。token 是伺服器用金鑰直接向 Google／LINE 的 token 端點（HTTPS）換來的；LINE 另外用 channel secret 驗 HS256 簽章。
export async function checkIdToken(p, token, env, nonce) {
  const P = PROVIDERS[p], parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('ID token 格式錯誤');
  const head = b64urlJson(parts[0]), c = b64urlJson(parts[1]);
  if (p === 'line') {
    if (head.alg !== 'HS256') throw new Error('ID token 簽章方式不符');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(val(env, P.secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('HMAC', key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]))) throw new Error('ID token 簽章不正確');
  }
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!P.iss.includes(c.iss)) throw new Error('ID token 發行者不符');
  if (!aud.map(String).includes(val(env, P.id))) throw new Error('ID token 不是給本系統的');
  if (!(Number(c.exp) > Date.now() / 1000 - 30)) throw new Error('ID token 已過期');
  if (!nonce || !safeEqual(c.nonce || '', nonce)) throw new Error('ID token nonce 不符');
  if (!c.sub) throw new Error('ID token 缺少使用者 id');
  const verified = p === 'google' && (c.email_verified === true || c.email_verified === 'true');
  const email = str(c.email, 200).toLowerCase();
  return { sub: String(c.sub), name: str(c.name, 50), email, email_ok: verified && !!email,
    // Google 對這個 Email 有權威性（Gmail 或 Google Workspace 網域），才可以拿來對應管理員加入的帳號
    authoritative: verified && (/@gmail\.com$/.test(email) || !!c.hd) };
}

async function exchange(p, code, verifier, nonce, url, env) {
  // 本機測試（DEV_MODE＋OAUTH_MOCK）：code 就是使用者資料，不連外。正式環境不會設定 DEV_MODE
  if (env.DEV_MODE === 'true' && env.OAUTH_MOCK) {
    const c = b64urlJson(code);
    return { sub: String(c.sub), name: c.name || '', email: c.email || '', email_ok: p === 'google' && !!c.email, authoritative: p === 'google' && /@gmail\.com$/.test(c.email || '') };
  }
  const P = PROVIDERS[p];
  const r = await fetch(P.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callbackUrl(url, p), client_id: val(env, P.id), client_secret: val(env, P.secret), code_verifier: verifier }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`token 端點回 ${r.status} ${j.error || ''} ${j.error_description || ''}`);
  return checkIdToken(p, j.id_token, env, nonce);
}

async function addIdentity(db, email, t) {
  const now = Date.now();
  const r = await db.prepare('INSERT INTO user_identities (provider, sub, email, name, ext_email, created_at, last_login) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
    .bind(t.provider, t.sub, email, t.name, t.ext_email, now, now).run();
  if (!r.meta.changes) return false;
  await audit(db, email, 'oauth_link', email, { provider: t.provider, name: t.name, ext_email: t.ext_email });
  return true;
}

// 目前瀏覽器持有的「已驗證、還沒有帳號」資料
export async function readTicket(db, request) {
  const tok = readCookie(request, TICKET_COOKIE);
  const t = tok && await db.prepare('SELECT * FROM oauth_tickets WHERE id = ? AND expires_at > ?').bind(await sha256hex(tok), Date.now()).first();
  if (!t) throw new HttpError(410, '第三方登入的驗證已過期，請回登入頁重新按一次');
  return t;
}
export const ticketDone = (db, t) => db.prepare('DELETE FROM oauth_tickets WHERE id = ?').bind(t.id).run();

// 綁定或解除綁定前，有密碼的帳號要再輸入一次密碼（避免別人趁電腦沒鎖時加上自己的登入方式）
async function confirmPassword(user, current) {
  if (user.pw_hash && !(await verifyPassword(String(current || ''), user))) throw new HttpError(400, '目前的密碼不正確');
}
async function currentUser(request, env, db) {
  const who = await identify(request, env, db);
  if (who.error) throw new HttpError(who.status, who.error);
  const user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(who.email).first();
  if (!user || user.status !== 'approved') throw new HttpError(403, '帳號尚未核准');
  return user;
}

// h：api.js 的共用函式（checkLogin 驗帳號密碼、openSession 建立登入）
export async function handleOauth({ db, env, request, url, seg, method, body, ip, h }) {
  if (seg.length === 1 && method === 'GET')
    return json({ providers: Object.keys(PROVIDERS).map(p => ({ id: p, name: PROVIDERS[p].name, ready: oauthReady(env, p), callback: callbackUrl(url, p) })) });

  // 已驗證、還沒有帳號的人：看自己的資料／綁定既有帳號
  if (seg[1] === 'ticket' && seg.length === 2) {
    const t = await readTicket(db, request);
    if (method === 'GET') {
      // 只有 Google 已驗證是本人的 Email 才告知有沒有帳號，不會被拿來探測別人
      const exists = !!t.email_ok && !!(await db.prepare('SELECT 1 AS x FROM users WHERE email = ?').bind(t.ext_email).first());
      return json({ provider: t.provider, provider_name: PROVIDERS[t.provider].name, name: t.name, email: t.email_ok ? t.ext_email : '', exists });
    }
    if (method === 'POST') {
      const u = await h.checkLogin(db, body, ip);
      if ((await identitiesOf(db, u.email)).some(i => i.provider === t.provider)) throw new HttpError(409, `這個帳號已經綁定另一個 ${PROVIDERS[t.provider].name} 帳號，請用密碼登入後在「我的帳號」先解除`);
      if (!await addIdentity(db, u.email, t)) throw new HttpError(409, `這個 ${PROVIDERS[t.provider].name} 帳號已經綁定其他帳號`);
      await ticketDone(db, t);
      const res = json({ ok: true }, 200, { 'Set-Cookie': await h.openSession(db, u, ip, request, t.provider) });
      res.headers.append('Set-Cookie', clearTicketCookie);
      return res;
    }
  }

  const p = seg[1];
  if (!Object.hasOwn(PROVIDERS, p) || seg.length !== 3) throw new HttpError(404, '找不到此功能');
  const P = PROVIDERS[p];

  if (seg[2] === 'start' && method === 'POST') {
    if (!oauthReady(env, p)) throw new HttpError(503, `系統尚未設定 ${P.name} 登入，請洽管理員`);
    let link = '';
    if (body.link) {
      const user = await currentUser(request, env, db);
      await confirmPassword(user, body.current);
      if ((await identitiesOf(db, user.email)).some(i => i.provider === p)) throw new HttpError(409, `已經綁定 ${P.name} 帳號，請先解除`);
      link = await sha256hex(user.email);
    }
    const state = randomToken(), nonce = randomToken(), verifier = randomToken(48);
    const challenge = (await sha256hex(verifier)).match(/../g).map(x => String.fromCharCode(parseInt(x, 16))).join('');
    const q = new URLSearchParams({ response_type: 'code', client_id: val(env, P.id), redirect_uri: callbackUrl(url, p), scope: P.scope, state, nonce,
      code_challenge: btoa(challenge).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), code_challenge_method: 'S256', ...P.extra });
    return json({ url: P.auth + '?' + q }, 200, { 'Set-Cookie': setCookie(FLOW_COOKIE, [p, state, nonce, verifier, link].join('.'), FLOW_SEC) });
  }

  if (seg[2] === 'callback' && method === 'GET') {
    const cookies = [setCookie(FLOW_COOKIE, '', 0)];
    const back = code => {
      const res = new Response(null, { status: 302, headers: { Location: code ? '/#oauth=' + code : '/', 'Cache-Control': 'no-store' } });
      for (const c of cookies) res.headers.append('Set-Cookie', c);
      return res;
    };
    if (!oauthReady(env, p)) return back('off');
    const [fp, state, nonce, verifier, link] = readCookie(request, FLOW_COOKIE).split('.');
    // state 要和「同一個瀏覽器」開始登入時的相同，否則可能是別人偽造的登入連結
    if (fp !== p || !state || !safeEqual(url.searchParams.get('state') || '', state)) return back('expired');
    if (url.searchParams.get('error') || !url.searchParams.get('code')) return back('denied');
    let who;
    try { who = await exchange(p, url.searchParams.get('code'), verifier, nonce, url, env); }
    catch (e) { console.error('oauth', p, e.message); return back('fail'); }
    const t = { provider: p, sub: who.sub, name: who.name, ext_email: who.email };
    let bound = await db.prepare('SELECT u.* FROM user_identities i JOIN users u ON u.email = i.email WHERE i.provider = ? AND i.sub = ?').bind(p, who.sub).first();

    if (link) {
      const cur = await currentUser(request, env, db).catch(() => null);
      if (!cur || await sha256hex(cur.email) !== link) return back('expired');
      if (bound) return back(bound.email === cur.email ? 'linked' : 'taken');
      return back(await addIdentity(db, cur.email, t) ? 'linked' : 'taken');
    }
    // 管理員只填 Email 加入（或以前用 Cloudflare Access 登入）的帳號，沒有密碼也沒有綁定：Google 證明是這個 Email 的本人就直接綁定。
    // 有密碼的、或 Email 是申請人自己填的，一律不靠 Email 合併。
    if (!bound && who.authoritative) {
      const u = await db.prepare(`SELECT * FROM users WHERE email = ? AND pw_hash = '' AND self_email = 0 AND status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM user_identities i WHERE i.email = users.email)`).bind(who.email).first();
      if (u && await addIdentity(db, u.email, t)) bound = u;
    }
    if (bound) {
      if (bound.status !== 'approved') return back(['pending', 'rejected'].includes(bound.status) ? bound.status : 'disabled');
      await db.prepare('UPDATE user_identities SET last_login = ?, name = ?, ext_email = ? WHERE provider = ? AND sub = ?').bind(Date.now(), who.name, who.email, p, who.sub).run();
      cookies.push(await h.openSession(db, bound, ip, request, p));
      return back('');
    }
    const tok = randomToken();
    await db.batch([
      db.prepare('DELETE FROM oauth_tickets WHERE expires_at < ? OR (provider = ? AND sub = ?)').bind(Date.now(), p, who.sub),
      db.prepare('INSERT INTO oauth_tickets (id, provider, sub, name, ext_email, email_ok, expires_at) VALUES (?,?,?,?,?,?,?)')
        .bind(await sha256hex(tok), p, who.sub, who.name, who.email, who.email_ok ? 1 : 0, Date.now() + TICKET_SEC * 1000)]);
    cookies.push(setCookie(TICKET_COOKIE, tok, TICKET_SEC));
    return back('new');
  }
  throw new HttpError(404, '找不到此功能');
}

// 解除綁定。本人：要留下至少一種登入方式；系統管理員：不限，並登出對方所有裝置
export async function unlinkIdentity(db, by, user, provider, { self, current } = {}) {
  if (!Object.hasOwn(PROVIDERS, provider)) throw new HttpError(400, '登入方式不正確');
  const list = await identitiesOf(db, user.email);
  if (!list.some(i => i.provider === provider)) throw new HttpError(404, `沒有綁定 ${PROVIDERS[provider].name} 帳號`);
  if (self) {
    await confirmPassword(user, current);
    if (!(user.pw_hash && user.username) && list.length < 2) throw new HttpError(400, '這是您唯一的登入方式，請先設定帳號名稱和密碼再解除');
  }
  await db.prepare('DELETE FROM user_identities WHERE email = ? AND provider = ?').bind(user.email, provider).run();
  if (!self) await db.prepare('DELETE FROM sessions WHERE email = ?').bind(user.email).run();
  await audit(db, by, 'oauth_unlink', user.email, { provider });
}
