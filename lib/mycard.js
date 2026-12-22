// 我的名片（v1.18.0）：每個帳號一張自己的名片，可掃描建立、編輯、產生 LINE 名片（Flex Message）與公開的網頁名片 /share/<連結名稱>。
// 資料分類（rules.md §8、§9）：我的名片屬於「個人的資料」，只有本人能看、能改；管理者只能設定收費方案與停止公開，不能改內容。
// 公開端點（不用登入）只回傳本人勾選公開的欄位與圖片。
import { HttpError, json, str, audit, readImageBody, randId, toBytes, IMG_ID } from './api.js';
import { memberState, badgeOut } from './org.js';
import { applyState } from './orgapply.js';

export const MYCARD_SCHEMA = [
  // data＝名片欄位、web＝網頁名片設定、line＝LINE 名片設定（都是 JSON 字串）；plan＝'' 免費 / 'paid' 付費；paid_until＝付費到期（0＝不限期）
  // plan_req＝申請付費的時間；blocked＝管理者停止公開；views＝網頁名片瀏覽次數
  `CREATE TABLE IF NOT EXISTS my_cards (email TEXT PRIMARY KEY, slug TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}',
    web TEXT NOT NULL DEFAULT '{}', line TEXT NOT NULL DEFAULT '{}', published INTEGER NOT NULL DEFAULT 0,
    plan TEXT NOT NULL DEFAULT '', paid_until INTEGER NOT NULL DEFAULT 0, plan_req INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_my_cards_slug ON my_cards(slug)`,
];

// 名片欄位（空白也列出讓使用者填寫）。前端 public/mycard.js 的 MY_FIELDS 要與這裡一致
export const MY_KEYS = ['name', 'ename', 'title', 'dept', 'company', 'abbr', 'tel', 'fax', 'mobile', 'email', 'line', 'web', 'addr',
  'taxid', 'fb', 'ig', 'intro', 'services'];
const LONG_KEYS = ['intro', 'services'];
export const MY_IMG_KEYS = ['photo', 'img_front', 'img_back'];
const THEMES = ['blue', 'green', 'orange', 'red', 'dark', 'purple'];
const LINE_BTNS = ['mobile', 'tel', 'line', 'web', 'map', 'card'];
const HERO = ['none', 'photo', 'img_front'];
// 連結名稱保留字（不能自訂成這些）
const RESERVED = new Set(['admin', 'api', 'share', 'liff', 'phone', 'app', 'www', 'login', 'logout', 'index', 'static', 'public', 'help', 'about', 'test', 'null', 'undefined']);
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/;
const AUTO_SLUG = /^[0-9a-f]{8}$/;

function hex8() { const b = new Uint8Array(4); crypto.getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); }
const parse = s => { try { const o = JSON.parse(s || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
export const isPaid = r => !!r && r.plan === 'paid' && (!r.paid_until || r.paid_until > Date.now());

export function slugError(s) {
  if (!s) return '請輸入連結名稱';
  if (!SLUG_RE.test(s)) return '連結名稱需為 3～30 個小寫英文字母、數字或減號（-），開頭和結尾不能是減號';
  if (RESERVED.has(s)) return '這個連結名稱是系統保留字，請換一個';
  return '';
}

function cleanData(input, old) {
  const d = {};
  for (const k of MY_KEYS) d[k] = str(input[k], LONG_KEYS.includes(k) ? 2000 : 300);
  d.email = d.email.replace(/\s/g, '').toLowerCase();
  if (d.web && !/^https?:\/\//i.test(d.web)) d.web = 'https://' + d.web;
  for (const k of MY_IMG_KEYS) d[k] = old[k] || '';
  return d;
}
function dataError(d) {
  if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return 'Email 格式不正確（只能填一個）';
  if (d.web && !/^https?:\/\/[^\s/$.?#][^\s]*\.[^\s]+$/i.test(d.web)) return '網站網址格式不正確';
  if (d.taxid && !/^\d{8}$/.test(d.taxid)) return '統一編號需為 8 位數字';
  for (const k of ['fb', 'ig']) if (d[k] && /\s/.test(d[k])) return (k === 'fb' ? 'Facebook' : 'Instagram') + ' 請填網址或帳號（不能有空白）';
  return '';
}
function cleanWeb(w) {
  const show = {};
  for (const k of [...MY_KEYS, ...MY_IMG_KEYS]) show[k] = w && w.show && w.show[k] === false ? false : true;
  return { theme: THEMES.includes(w && w.theme) ? w.theme : 'blue', show, qr: !(w && w.qr === false) };
}
function cleanLine(l) {
  const btns = {};
  for (const k of LINE_BTNS) btns[k] = !(l && l.btns && l.btns[k] === false);
  return { theme: THEMES.includes(l && l.theme) ? l.theme : 'blue', hero: HERO.includes(l && l.hero) ? l.hero : 'photo', btns };
}
async function getSetting(db, key) { const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first(); return r ? r.value : ''; }
async function setSetting(db, key, value) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}
async function newSlug(db) {
  for (let i = 0; i < 20; i++) {
    const s = hex8();
    if (!(await db.prepare('SELECT 1 AS x FROM my_cards WHERE slug = ?').bind(s).first())) return s;
  }
  throw new HttpError(500, '無法產生連結名稱，請再試一次');
}
function out(r) {
  return { slug: r.slug, data: parse(r.data), web: cleanWeb(parse(r.web)), line: cleanLine(parse(r.line)), published: !!r.published,
    plan: r.plan, paid: isPaid(r), paid_until: r.paid_until, plan_req: r.plan_req, blocked: !!r.blocked, views: r.views,
    created_at: r.created_at, _v: r.updated_at };
}
async function settingsOut(db) {
  return { liff_id: await getSetting(db, 'liff_id'), pay_note: await getSetting(db, 'mycard_pay_note') };
}

// 所屬企業與公司認證狀態＋公司申請狀態（v1.24.0；已經是企業人員就不看申請）
async function orgState(db, email, data) {
  const org = await memberState(db, email, data);
  return { org, apply: org && org.member && !org.org.def ? null : await applyState(db, email) };
}

// 第一次打開時自動建立：連結名稱由系統產生（8 碼），欄位先帶入帳號資料
async function ensureCard(db, user) {
  let r = await db.prepare('SELECT * FROM my_cards WHERE email = ?').bind(user.email).first();
  if (r) return r;
  const now = Date.now();
  const data = cleanData({ name: user.display, company: user.company, dept: user.dept, mobile: user.phone, email: /@/.test(user.email) ? user.email : '' }, {});
  for (let i = 0; i < 3 && !r; i++) {
    const slug = await newSlug(db);
    await db.prepare(`INSERT INTO my_cards (email, slug, data, web, line, created_at, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
      .bind(user.email, slug, JSON.stringify(data), JSON.stringify(cleanWeb({})), JSON.stringify(cleanLine({})), now, now).run().catch(() => {});
    r = await db.prepare('SELECT * FROM my_cards WHERE email = ?').bind(user.email).first();
  }
  if (!r) throw new HttpError(500, '無法建立我的名片，請再試一次');
  await audit(db, user.email, 'mycard_create', r.slug);
  return r;
}
// 只能用自己上傳的圖片（不可以拿別人的客戶名片圖片放到公開網頁）
async function ownImage(idb, id, email) {
  if (!IMG_ID.test(id)) return false;
  return !!(await idb.prepare("SELECT 1 AS x FROM images WHERE id = ? AND created_by = ? AND kind <> 'orig'").bind(id, email).first());
}
async function dropMyImage(db, idb, id) {
  if (!IMG_ID.test(id)) return;
  if (await db.prepare('SELECT 1 AS x FROM my_cards WHERE data LIKE ? LIMIT 1').bind('%"' + id + '"%').first()) return;
  if (await db.prepare('SELECT 1 AS x FROM cards WHERE data LIKE ? LIMIT 1').bind('%"' + id + '"%').first()) return;
  await idb.prepare('DELETE FROM images WHERE id = ?').bind(id).run();
}

// ---------- 登入後：/api/my-card ----------
export async function handleMyCard({ db, idb, request, url, seg, method, body, user, role }) {
  const email = user.email;
  const needAdmin = () => { if (role !== 'admin') throw new HttpError(403, '僅管理員可執行'); };

  // 管理者：名片方案管理
  if (seg[1] === 'admin') {
    needAdmin();
    if (method === 'GET' && seg.length === 2) {
      const { results } = await db.prepare(`SELECT m.*, u.display, u.username FROM my_cards m LEFT JOIN users u ON u.email = m.email ORDER BY m.updated_at DESC`).all();
      return json({ cards: results.map(r => ({ email: r.email, display: r.display || '', username: r.username || '', name: parse(r.data).name || '',
        slug: r.slug, published: !!r.published, plan: r.plan, paid: isPaid(r), paid_until: r.paid_until, plan_req: r.plan_req, blocked: !!r.blocked,
        views: r.views, created_at: r.created_at, updated_at: r.updated_at })), settings: await settingsOut(db) });
    }
    if (method === 'PUT' && seg[2] === 'settings' && seg.length === 3) {
      const liff = str(body.liff_id, 100);
      if (liff && !/^\d{6,20}-[A-Za-z0-9]{4,20}$/.test(liff)) throw new HttpError(400, 'LIFF ID 格式不正確（例如 1234567890-AbCdEfGh）');
      await setSetting(db, 'liff_id', liff);
      await setSetting(db, 'mycard_pay_note', str(body.pay_note, 1000));
      await audit(db, email, 'mycard_settings', '', { liff_id: liff });
      return json({ ok: true, settings: await settingsOut(db) });
    }
    if (method === 'PUT' && seg.length === 3) {
      const target = String(seg[2]).toLowerCase();
      const r = await db.prepare('SELECT * FROM my_cards WHERE email = ?').bind(target).first();
      if (!r) throw new HttpError(404, '這個帳號還沒有建立我的名片');
      const plan = body.plan === 'paid' ? 'paid' : '';
      const until = plan ? Math.max(0, parseInt(body.paid_until || 0, 10) || 0) : 0;
      const blocked = body.blocked === undefined ? r.blocked : (body.blocked ? 1 : 0);
      await db.prepare('UPDATE my_cards SET plan = ?, paid_until = ?, plan_req = ?, blocked = ? WHERE email = ?')
        .bind(plan, until, plan ? 0 : r.plan_req, blocked, target).run();
      await audit(db, email, 'mycard_plan', target, { plan, paid_until: until, blocked: !!blocked });
      return json({ ok: true });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // 圖片上傳（任何已核准的帳號都可以上傳自己名片的圖片）
  if (seg[1] === 'images' && method === 'POST' && seg.length === 2) {
    const { mime, buf } = await readImageBody(request);
    const id = randId();
    await idb.prepare('INSERT INTO images (id, mime, size, data, created_at, created_by, orig, kind) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, mime, buf.length, buf, Date.now(), email, '', '').run();
    return json({ id, size: buf.length }, 201);
  }

  const cur = await ensureCard(db, user);
  // org＝所屬企業與公司認證狀態（v1.21.0）：標章、名片是否被公司停用、審查進度
  if (method === 'GET' && seg.length === 1) return json({ card: out(cur), settings: await settingsOut(db), ...(await orgState(db, email, cur.data)) });

  // 存檔：欄位、圖片、網頁名片與 LINE 名片設定、是否公開。帶 _v（開啟時的版本），別的裝置先改過就回 409
  if (method === 'PUT' && seg.length === 1) {
    if (body._v !== undefined && Number(body._v) !== cur.updated_at) throw new HttpError(409, '我的名片剛在其他裝置或視窗修改過，請重新整理後再改');
    const old = parse(cur.data);
    const d = cleanData(body.data || old, old);
    const e = dataError(d); if (e) throw new HttpError(400, e);
    const imgs = body.images || {}, dropped = [];
    for (const k of MY_IMG_KEYS) {
      if (imgs[k] === undefined) continue;
      const v = String(imgs[k] || '');
      if (v && v !== old[k] && !(await ownImage(idb, v, email))) throw new HttpError(400, '圖片不存在，請重新上傳');
      if (old[k] && old[k] !== v) dropped.push(old[k]);
      d[k] = v;
    }
    const web = body.web ? cleanWeb(body.web) : cleanWeb(parse(cur.web));
    const line = body.line ? cleanLine(body.line) : cleanLine(parse(cur.line));
    const pub = body.published === undefined ? cur.published : (body.published ? 1 : 0);
    const now = Math.max(Date.now(), cur.updated_at + 1);
    const res = await db.prepare('UPDATE my_cards SET data = ?, web = ?, line = ?, published = ?, updated_at = ? WHERE email = ? AND updated_at = ?')
      .bind(JSON.stringify(d), JSON.stringify(web), JSON.stringify(line), pub, now, email, cur.updated_at).run();
    if (!res.meta.changes) throw new HttpError(409, '我的名片剛在其他裝置或視窗修改過，請重新整理後再改');
    for (const id of dropped) await dropMyImage(db, idb, id);
    await audit(db, email, 'mycard_update', cur.slug, { published: !!pub });
    const r = await db.prepare('SELECT * FROM my_cards WHERE email = ?').bind(email).first();
    return json({ card: out(r), ...(await orgState(db, email, r.data)) });
  }

  // 自訂連結名稱：付費方案才可以；免費方案只能用系統產生的 8 碼
  if (method === 'PUT' && seg[1] === 'slug' && seg.length === 2) {
    const s = String(body.slug || '').trim().toLowerCase();
    if (s === cur.slug) return json({ card: out(cur) });
    const isAuto = body.auto === true;
    if (!isAuto && !isPaid(cur)) throw Object.assign(new HttpError(402, '自訂連結名稱需要付費方案。請先申請付費方案，管理員確認繳費後即可自行設定'), { code: 'pay' });
    let slug = s;
    if (isAuto) slug = await newSlug(db);
    else { const e = slugError(slug); if (e) throw new HttpError(400, e); }
    if (!isAuto && AUTO_SLUG.test(slug)) throw new HttpError(400, '自訂連結名稱不能是 8 碼的英數字（與系統產生的格式相同），請換一個');
    if (await db.prepare('SELECT 1 AS x FROM my_cards WHERE slug = ? AND email <> ?').bind(slug, email).first()) throw new HttpError(409, '這個連結名稱已經有人使用，請換一個');
    const now = Math.max(Date.now(), cur.updated_at + 1);
    await db.prepare('UPDATE my_cards SET slug = ?, updated_at = ? WHERE email = ?').bind(slug, now, email).run();
    await audit(db, email, 'mycard_slug', slug, { from: cur.slug });
    const r = await db.prepare('SELECT * FROM my_cards WHERE email = ?').bind(email).first();
    return json({ card: out(r) });
  }

  // 申請付費方案（管理員確認繳費後在「名片方案管理」設為付費）
  if (method === 'POST' && seg[1] === 'plan-request' && seg.length === 2) {
    if (isPaid(cur)) throw new HttpError(400, '您已經是付費方案');
    await db.prepare('UPDATE my_cards SET plan_req = ? WHERE email = ?').bind(Date.now(), email).run();
    await audit(db, email, 'mycard_plan_req', cur.slug);
    const r = await db.prepare('SELECT * FROM my_cards WHERE email = ?').bind(email).first();
    return json({ card: out(r) });
  }
  throw new HttpError(404, '找不到此功能');
}

// ---------- 公開（不用登入）：/api/public/card/<slug>[/img/<欄位>] ----------
async function publicRow(db, slug) {
  slug = String(slug || '').toLowerCase();
  if (!/^[a-z0-9-]{3,30}$/.test(slug)) return null;
  const r = await db.prepare('SELECT * FROM my_cards WHERE slug = ?').bind(slug).first();
  if (!r || !r.published || r.blocked) return null;
  // 企業狀態（v1.21.0）：公司把人員設成名片停用的狀態（例如已離職）→ 名片停用；經公司審查且內容沒改過 → 加上防偽標章
  // 公司申請確認（v1.24.0）：待確認 → 照常瀏覽並標示「名片確認中」；被否決（hold）→ 暫停瀏覽
  const s = await orgState(db, r.email, r.data);
  r._org = s.org; r._apply = s.apply;
  return r;
}
export function publicCard(r, settings) {
  const d = parse(r.data), web = cleanWeb(parse(r.web)), line = cleanLine(parse(r.line)), data = {};
  for (const k of MY_KEYS) if (d[k] && web.show[k] !== false) data[k] = d[k];
  const imgs = {};
  for (const k of MY_IMG_KEYS) if (d[k] && web.show[k] !== false) imgs[k] = true;
  // LINE 名片的大圖：只用有公開的圖片
  if (line.hero !== 'none' && !imgs[line.hero]) line.hero = 'none';
  return { slug: r.slug, data, imgs, web: { theme: web.theme, qr: web.qr }, line, liff_id: settings.liff_id || '', badge: badgeOut(r._org),
    confirming: r._apply ? { org: r._apply.org.name } : null };
}
export async function handlePublic({ db, idb, seg, method, ctx }) {
  if (method !== 'GET' || seg[1] !== 'card') throw new HttpError(404, '找不到此功能');
  const r = await publicRow(db, seg[2]);
  if (!r) throw new HttpError(404, '找不到這張名片，或名片沒有公開');
  // 名片停用：明確告訴拿到名片的人「已停用」（防詐騙），不回傳任何名片內容
  if (r._org && r._org.disabled) return json({ error: `此名片已停用${r._org.org ? `（${r._org.org.name} 已停用這張名片）` : ''}，請勿再以此名片聯絡或交易。`, disabled: true,
    org: r._org.org ? r._org.org.name : '' }, 410);
  // 公司否決：暫停瀏覽，只顯示「名片確認中」，不回傳名片內容與圖片（也不說是哪家公司、為什麼）
  if (r._apply && r._apply.hold) return json({ error: '名片確認中，暫停瀏覽。這張名片的公司身分還沒有通過確認。', confirming: true }, 403);
  if (seg.length === 3) {
    ctx?.waitUntil?.(db.prepare('UPDATE my_cards SET views = views + 1 WHERE email = ?').bind(r.email).run().catch(() => {}));
    return json({ card: publicCard(r, await settingsOut(db)) });
  }
  if (seg.length === 5 && seg[3] === 'img' && MY_IMG_KEYS.includes(seg[4])) {
    const d = parse(r.data), web = cleanWeb(parse(r.web)), id = d[seg[4]];
    if (!id || web.show[seg[4]] === false) throw new HttpError(404, '沒有這張圖片');
    const im = await idb.prepare('SELECT mime, data FROM images WHERE id = ?').bind(id).first();
    if (!im) throw new HttpError(404, '沒有這張圖片');
    return new Response(toBytes(im.data), { headers: { 'Content-Type': im.mime, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
  }
  throw new HttpError(404, '找不到此功能');
}

// /share/<slug>：回傳網頁名片頁，並放入連結預覽（LINE、Facebook 分享時顯示的標題與圖片）
const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export async function shareMeta(db, slug, origin) {
  const r = await publicRow(db, slug);
  if (!r) return '<meta property="og:title" content="網頁名片">';
  if (r._org && r._org.disabled) return '<title>此名片已停用</title><meta property="og:title" content="此名片已停用">';
  if (r._apply && r._apply.hold) return '<title>名片確認中</title><meta property="og:title" content="名片確認中">';
  const c = publicCard(r, {}), d = c.data;
  const title = [d.name || d.ename, d.title].filter(Boolean).join('｜') + (d.company ? ' - ' + d.company : '');
  const desc = (d.intro || [d.mobile, d.email].filter(Boolean).join('　') || '網頁名片').slice(0, 150);
  const img = c.imgs.photo ? 'photo' : c.imgs.img_front ? 'img_front' : '';
  return `<title>${escHtml(title || '網頁名片')}</title>
<meta property="og:type" content="profile"><meta property="og:title" content="${escHtml(title || '網頁名片')}">
<meta property="og:description" content="${escHtml(desc)}"><meta property="og:url" content="${escHtml(origin + '/share/' + r.slug)}">
${img ? `<meta property="og:image" content="${escHtml(origin + '/api/public/card/' + r.slug + '/img/' + img)}">` : ''}`;
}
