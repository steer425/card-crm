// 身分驗證：驗證 Cloudflare Access 簽發的 JWT（Cf-Access-Jwt-Assertion）。
// 不信任任何未經簽章驗證的 header；Access 環境變數未設定時一律拒絕（503），不靜默放行。

let jwksCache = { url: '', keys: null, at: 0 };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = s => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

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

function cookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
}

// 回傳 { email } 或 { error, status }
export async function identify(request, env) {
  // 本機開發專用：只有 DEV_MODE=true 時才接受 X-Dev-Email。正式環境絕對不要設定 DEV_MODE。
  if (env.DEV_MODE === 'true') {
    // <img> 無法帶自訂標頭，本機測試時改由 crm_dev_email cookie 帶入
    const e = request.headers.get('X-Dev-Email') || cookie(request, 'crm_dev_email');
    if (e) return { email: e.toLowerCase() };
  }
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    return { status: 503, error: '系統尚未完成設定（缺少 ACCESS_TEAM_DOMAIN / ACCESS_AUD），請洽管理員。' };
  }
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || cookie(request, 'CF_Authorization');
  if (!token) return { status: 401, error: '尚未登入' };
  try {
    const email = await verifyAccessJwt(token, env);
    if (!email) return { status: 401, error: '登入憑證無效，請重新整理頁面' };
    return { email };
  } catch (e) {
    return { status: 503, error: '驗證服務暫時無法使用：' + e.message };
  }
}
