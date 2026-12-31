// 名片 CRM API（Cloudflare Workers + D1）
// 圖片存在另一個 D1 資料庫（綁定名稱 IMG）；沒有綁定時退回主資料庫 DB。
import { aiReadCard, aiStatus, mergeSides, mockAi, AiUnavailable, AI_USAGE_SCHEMA, AI_PAID_SCHEMA, SETTINGS_SCHEMA, setPaidSettings } from './ai.js';
import { MYCARD_SCHEMA, handleMyCard, handlePublic, shareMeta } from './mycard.js';
import { REMIND_SCHEMA, handleReminders, serveCalendar } from './reminders.js';
import { ORG_SCHEMA, handleOrg, handlePublicOrg, joinOrg, seedFmh, seedOrgScope, cardScope, setMaintainer, addMember, seedDefaultOrg, orgChoices, moveMembers, DEF_ORG, orgName as orgNameOf } from './org.js';
import { APPLY_SCHEMA } from './orgapply.js';
import { OAUTH_SCHEMA, handleOauth, identitiesOf, unlinkIdentity, readTicket, ticketDone, clearTicketCookie } from './oauth.js';
import { PROJECT_SCHEMA, handleProjects } from './projects.js';
import { ANN_SCHEMA, handleAnnounce } from './announce.js';
import { identify, hashPassword, verifyPassword, randomToken, sha256hex, sessionCookie, readSessionToken, SESSION_DAYS } from './auth.js';

const ROLES = ['admin', 'editor', 'viewer'];
const STATUSES = ['pending', 'approved', 'rejected', 'disabled'];
const CARD_KEYS = ['id', 'cat', 'company', 'abbr', 'name', 'ename', 'title', 'dept', 'tel', 'mobile', 'line', 'email', 'addr',
  'app', 'coop', 'r_dm', 'r_pro', 'r_sales', 'r_admin', 'r_fin', 'source', 'created', 'note', 'tags'];
// 標籤：存成「, 」分隔的字串。輸入可用逗號、頓號、分號或換行分隔；去掉重複（不分大小寫），每個最多 30 字、最多 30 個
function normTags(v) {
  const seen = new Set(), out = [];
  for (let t of String(v ?? '').split(/[,，;；、\n]+/)) {
    t = t.replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase()); out.push(t);
    if (out.length >= 30) break;
  }
  return out.join(', ');
}
const tagList = v => (v ? String(v).split(', ').filter(Boolean) : []);
const ROLE_KEYS = ['r_dm', 'r_pro', 'r_sales', 'r_admin', 'r_fin'];
// 名片圖片欄位：正面、背面、個人照片 1~3（值為 images.id）。只能經由圖片端點或暫存存檔設定。
const IMG_KEYS = ['img_front', 'img_back', 'photo1', 'photo2', 'photo3'];
// 系統欄位：圖片＋負責人（owner＝本企業人員的 Email，只能用「指定負責人」設定，一般編輯與匯入不會改到）
const SYS_KEYS = [...IMG_KEYS, 'owner'];
export const IMG_ID = /^[A-Za-z0-9_-]{16,40}$/;
const IMG_MAX = 1500000; // 單張圖片上限（D1 單列上限 2MB）
const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DAILY_KEEP = 30, OTHER_KEEP = 20, CHUNK = 400000;
const WIPE_PHRASE = '清空資料庫';
const JSON_MAX = 16 * 1048576;
// ui＝設置（字型、配色、首頁、選單收合）；ann_read＝已讀公告（rules.md §20）
const PREF_KEYS = ['shortcuts', 'fav_companies', 'nav', 'ui', 'ann_read'];
const STATUS_COLORS = ['gray', 'blue', 'green', 'orange', 'red', 'purple', 'teal'];
const DEFAULT_STATUSES = [['未聯絡', 'gray'], ['初次接觸', 'blue'], ['洽談中', 'orange'], ['合作中', 'green'], ['暫停', 'red']];
// 第一次使用時建立預設聯絡狀態（只做一次；之後使用者刪光也不會再出現）
// 每家企業各一份（v1.22.0）；settings 的 statuses_seeded:<企業 id> 記錄已建立過
async function seedStatuses(db, O) {
  if (!O) return;
  const key = 'statuses_seeded:' + O;
  if (await db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').bind(key).first()) return;
  const now = Date.now();
  await db.batch([...DEFAULT_STATUSES.map(([n, c], i) => db.prepare('INSERT INTO contact_statuses (org, k, name, color, sort, created_at, created_by) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
    .bind(O, n.toLowerCase(), n, c, (i + 1) * 10, now, 'system')),
  db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT DO NOTHING").bind(key)]);
}

// v1.22.0：客戶資料依企業分開（org＝orgs.id）。舊資料庫在 ensureSchema 重建這四張表（主鍵加上 org），舊資料先放 org=''，
// 再由 seedOrgScope 歸給 fmh。標籤、聯絡狀態、公司的 k 都是「同一家企業內」唯一。
const CARDS_TABLE = `CREATE TABLE IF NOT EXISTS cards (org TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (org, id))`;
const TAG_DEFS_TABLE = `CREATE TABLE IF NOT EXISTS tag_defs (org TEXT NOT NULL DEFAULT '', k TEXT NOT NULL, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', PRIMARY KEY (org, k))`;
const COMPANIES_TABLE = `CREATE TABLE IF NOT EXISTS companies (org TEXT NOT NULL DEFAULT '', k TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '', status_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '', PRIMARY KEY (org, k))`;
const STATUSES_TABLE = `CREATE TABLE IF NOT EXISTS contact_statuses (org TEXT NOT NULL DEFAULT '', k TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'gray',
    sort INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', PRIMARY KEY (org, k))`;
const REBUILD = [
  ['cards', CARDS_TABLE, 'id, data, updated_at, updated_by, deleted'],
  ['tag_defs', TAG_DEFS_TABLE, 'k, name, note, created_at, created_by'],
  ['companies', COMPANIES_TABLE, 'k, name, status, note, status_at, updated_at, updated_by'],
  ['contact_statuses', STATUSES_TABLE, 'k, name, color, sort, note, created_at, created_by'],
];
const SCOPE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_cards_updated ON cards(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_org ON cards(org, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_batches_org ON scan_batches(org, created_at)`,
  `DROP INDEX IF EXISTS idx_backups_daily`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_backups_daily_org ON backups(org, day) WHERE kind = 'daily'`,
];
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, display TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '',
    dept TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'viewer',
    status TEXT NOT NULL DEFAULT 'pending', applied_at INTEGER NOT NULL DEFAULT 0, reviewed_by TEXT NOT NULL DEFAULT '',
    reviewed_at INTEGER NOT NULL DEFAULT 0, review_note TEXT NOT NULL DEFAULT '', last_seen INTEGER NOT NULL DEFAULT 0)`,
  // 客戶名片屬於企業（v1.22.0）：主鍵＝(org, id)，每家企業各自編號，互相看不到（rules.md §15）
  CARDS_TABLE,
  `CREATE TABLE IF NOT EXISTS backups (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, day TEXT NOT NULL,
    created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL DEFAULT 0, chunks INTEGER NOT NULL DEFAULT 0,
    org TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS backup_chunks (backup_id INTEGER NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (backup_id, seq))`,
  `CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, email TEXT NOT NULL,
    action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at)`,
  `CREATE TABLE IF NOT EXISTS scan_batches (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '', org TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS scan_items (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, seq INTEGER NOT NULL,
    front TEXT NOT NULL DEFAULT '', back TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', ocr TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending', card_id TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_scan_items_batch ON scan_items(batch_id, seq)`,
  // 每個批次的處理人員：kind = create 建立批號 / scan 拍攝上傳 / edit 修改 / save 存檔為客戶 / discard 捨棄 / rename 修改批號
  `CREATE TABLE IF NOT EXISTS scan_people (batch_id TEXT NOT NULL, email TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
    first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY (batch_id, email, kind))`,
  `CREATE INDEX IF NOT EXISTS idx_scan_people_email ON scan_people(email)`,
  AI_USAGE_SCHEMA, AI_PAID_SCHEMA, SETTINGS_SCHEMA,
  // 標籤定義（標籤管理頁）：k＝小寫名稱。名片上的標籤仍存在名片資料裡；這裡多存「還沒用在名片上的標籤」與說明
  TAG_DEFS_TABLE,
  // 公司管理（v1.13.0）：k＝前端公司歸戶的鍵（同公司不同寫法會得到同一個 k）；status＝聯絡狀態名稱
  COMPANIES_TABLE,
  // 聯絡狀態定義（聯絡狀態管理頁）：k＝小寫名稱、color＝顏色代號、sort＝排列順序
  STATUSES_TABLE,
  // 個人設定（每個帳號各自一份）：標題區捷徑、我的最愛公司⋯ v＝JSON 字串
  `CREATE TABLE IF NOT EXISTS user_prefs (email TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (email, k))`,
  // 手機配對拍照：電腦端產生一次性連結（QR code），手機不用登入即可把照片傳進指定批次。只存權杖的雜湊值。
  `CREATE TABLE IF NOT EXISTS scan_pairs (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, batch_id TEXT NOT NULL, email TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0, n INTEGER NOT NULL DEFAULT 0,
    revoked INTEGER NOT NULL DEFAULT 0, ua TEXT NOT NULL DEFAULT '')`,
];
const PAIR_MS = 2 * 3600e3, PAIR_MAX_ITEMS = 500;
// 我的名片的「📱 用手機拍」：每個人一個私人批次（任何角色都可以用，只能用來拍自己的名片，rules.md §9、§10）
const MC_PHONE_NOTE = '我的名片：手機拍照';
async function myPhoneBatch(db, id, email) {
  const b = await db.prepare('SELECT id, private, created_by, note FROM scan_batches WHERE id = ?').bind(String(id || '')).first();
  return b && b.private && b.created_by === email && b.note === MC_PHONE_NOTE ? b : null;
}
// 舊資料補上處理人員（只在 scan_people 第一次建立時執行；INSERT OR IGNORE 可重複執行）
const SCAN_PEOPLE_BACKFILL = [
  `INSERT OR IGNORE INTO scan_people (batch_id, email, kind, n, first_at, last_at)
    SELECT id, created_by, 'create', 1, created_at, created_at FROM scan_batches WHERE created_by <> ''`,
  `INSERT OR IGNORE INTO scan_people (batch_id, email, kind, n, first_at, last_at)
    SELECT batch_id, updated_by, CASE status WHEN 'saved' THEN 'save' WHEN 'discarded' THEN 'discard' ELSE 'edit' END, COUNT(*), MIN(updated_at), MAX(updated_at)
    FROM scan_items WHERE updated_by <> '' GROUP BY batch_id, updated_by, status`,
];
// 帳號密碼登入需要的欄位（舊資料庫自動補上）
const USER_COLS = { username: "TEXT NOT NULL DEFAULT ''", pw_hash: "TEXT NOT NULL DEFAULT ''", pw_salt: "TEXT NOT NULL DEFAULT ''",
  pw_iter: 'INTEGER NOT NULL DEFAULT 0', must_change: 'INTEGER NOT NULL DEFAULT 0', fail_count: 'INTEGER NOT NULL DEFAULT 0',
  locked_until: 'INTEGER NOT NULL DEFAULT 0',
  self_email: 'INTEGER NOT NULL DEFAULT 0',   // 1＝用第三方登入申請、Email 是自己填的（沒有驗證過，不可拿來對應 Google 帳號，rules.md §19）
  want_org: "TEXT NOT NULL DEFAULT ''" };   // want_org：申請帳號時選的公司（v1.25.0；空白＝沒選，核准後進預設公司）
const AUTH_SCHEMA = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username COLLATE NOCASE) WHERE username <> ''`,
  `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, email TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL DEFAULT 0, ip TEXT NOT NULL DEFAULT '', ua TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_email ON sessions(email)`,
  `CREATE TABLE IF NOT EXISTS rate_events (kind TEXT NOT NULL, k TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_rate ON rate_events(kind, k, at)`,
  // 忘記密碼申請（v1.24.0）：每個帳號最多一筆；state＝pending 待處理／done 已重設／dismissed 不處理／login 本人已自行登入
  `CREATE TABLE IF NOT EXISTS pw_requests (email TEXT PRIMARY KEY, at INTEGER NOT NULL, contact TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    n INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'pending', done_at INTEGER NOT NULL DEFAULT 0, done_by TEXT NOT NULL DEFAULT '')`,
];
const IMG_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL,
    created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '')`,
];
// 圖片新增欄位：thumb 縮圖（長邊約 480 像素，手機與慢速網路先載入）、orig 未裁切原圖的圖片 id、kind = 'orig' 表示這列是原圖
const IMG_COLS = { thumb: 'BLOB', orig: "TEXT NOT NULL DEFAULT ''", kind: "TEXT NOT NULL DEFAULT ''" };
const THUMB_MAX = 200000;
let schemaReady = false;
async function ensureSchema(db, idb) {
  if (schemaReady) return;
  const hadPeople = await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'scan_people'").first();
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  if (!hadPeople) await db.batch(SCAN_PEOPLE_BACKFILL.map(s => db.prepare(s)));
  const { results: cols } = await db.prepare('PRAGMA table_info(users)').all();
  const have = new Set(cols.map(c => c.name));
  for (const [c, def] of Object.entries(USER_COLS)) {
    if (!have.has(c)) await db.prepare(`ALTER TABLE users ADD COLUMN ${c} ${def}`).run().catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
  }
  await db.batch(AUTH_SCHEMA.map(s => db.prepare(s)));
  await db.batch(OAUTH_SCHEMA.map(s => db.prepare(s)));
  // 這次登入的方式：空白＝帳號密碼、google、line（v1.26.0）
  const { results: scols } = await db.prepare('PRAGMA table_info(sessions)').all();
  if (!scols.some(c => c.name === 'via')) await db.prepare("ALTER TABLE sessions ADD COLUMN via TEXT NOT NULL DEFAULT ''").run().catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
  // 私人批次（rules.md §8）：歷史資料的暫存只有上傳的人看得到、清得到
  const { results: bcols } = await db.prepare('PRAGMA table_info(scan_batches)').all();
  if (!bcols.some(c => c.name === 'private')) {
    await db.prepare('ALTER TABLE scan_batches ADD COLUMN private INTEGER NOT NULL DEFAULT 0').run().catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
    await db.prepare("UPDATE scan_batches SET private = 1 WHERE note LIKE '歷史資料：%'").run();
  }
  await db.batch(MYCARD_SCHEMA.map(s => db.prepare(s)));
  await db.batch(REMIND_SCHEMA.map(s => db.prepare(s)));
  await db.batch(ORG_SCHEMA.map(s => db.prepare(s)));
  await db.batch(APPLY_SCHEMA.map(s => db.prepare(s)));
  await db.batch(PROJECT_SCHEMA.map(s => db.prepare(s)));
  await db.batch(ANN_SCHEMA.map(s => db.prepare(s)));
  // 客戶資料依企業分開（v1.22.0）：舊表重建成主鍵含 org；scan_batches、backups 加 org 欄
  for (const [t, create, cols] of REBUILD) {
    const { results: tc } = await db.prepare(`PRAGMA table_info(${t})`).all();
    const oc = tc.find(c => c.name === 'org');
    if (oc && oc.pk) continue;
    const tmp = t + '_v122';
    await db.batch([
      db.prepare(`DROP TABLE IF EXISTS ${tmp}`),
      db.prepare(create.replace(`IF NOT EXISTS ${t} `, `${tmp} `)),
      db.prepare(`INSERT INTO ${tmp} (org, ${cols}) SELECT ${oc ? 'org' : "''"}, ${cols} FROM ${t}`),
      db.prepare(`DROP TABLE ${t}`),
      db.prepare(`ALTER TABLE ${tmp} RENAME TO ${t}`),
    ]);
  }
  for (const t of ['scan_batches', 'backups']) {
    const { results: tc } = await db.prepare(`PRAGMA table_info(${t})`).all();
    if (!tc.some(c => c.name === 'org')) await db.prepare(`ALTER TABLE ${t} ADD COLUMN org TEXT NOT NULL DEFAULT ''`).run().catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
  }
  await db.batch(SCOPE_INDEXES.map(s => db.prepare(s)));
  const { results: ocols } = await db.prepare('PRAGMA table_info(orgs)').all();
  if (!ocols.some(c => c.name === 'card_editors')) await db.prepare(`ALTER TABLE orgs ADD COLUMN card_editors TEXT NOT NULL DEFAULT '{"groups":[],"people":[]}'`).run().catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
  await idb.batch(IMG_SCHEMA.map(s => idb.prepare(s)));
  const { results: icols } = await idb.prepare('PRAGMA table_info(images)').all();
  const ihave = new Set(icols.map(c => c.name));
  for (const [c, def] of Object.entries(IMG_COLS)) {
    if (!ihave.has(c)) await idb.prepare(`ALTER TABLE images ADD COLUMN ${c} ${def}`).run().catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
  }
  schemaReady = true;
}
export const randId = () => { const b = new Uint8Array(15); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_'); };

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });
const taipeiDay = (t = Date.now()) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);

function adminEmails(env) {
  return String(env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}
export async function audit(db, email, action, target = '', detail = '') {
  await db.prepare('INSERT INTO audit_log (at, email, action, target, detail) VALUES (?,?,?,?,?)')
    .bind(Date.now(), email, action, String(target), typeof detail === 'string' ? detail : JSON.stringify(detail)).run();
}
export function str(v, max = 500) { return String(v ?? '').trim().slice(0, max); }
// 記錄批次處理人員
function trackStmt(db, batchId, email, kind) {
  const now = Date.now();
  return db.prepare(`INSERT INTO scan_people (batch_id, email, kind, n, first_at, last_at) VALUES (?,?,?,1,?,?)
    ON CONFLICT(batch_id, email, kind) DO UPDATE SET n = n + 1, last_at = excluded.last_at`).bind(batchId, email, kind, now, now);
}
const track = (db, batchId, email, kind) => trackStmt(db, batchId, email, kind).run();
// 批號：可自行輸入，1～40 字，不可含 / \ # ? % 或控制字元
function batchIdError(id) {
  if (!id) return '請輸入批號';
  if (id.length > 40) return '批號最多 40 個字';
  if (/[\/\\#?%\u0000-\u001f\u007f]/.test(id)) return '批號不能包含 / \\ # ? % 等符號';
  return '';
}
async function nextBatchId(db) {
  const day = taipeiDay().replace(/-/g, '');
  const { results } = await db.prepare('SELECT id FROM scan_batches WHERE id LIKE ?').bind(day + '-%').all();
  const n = results.reduce((m, r) => Math.max(m, /^\d{8}-\d+$/.test(r.id) ? parseInt(r.id.split('-')[1], 10) : 0), 0);
  return day + '-' + String(n + 1).padStart(2, '0');
}

function cleanCard(input) {
  const d = {};
  for (const k of CARD_KEYS) d[k] = str(input[k], k === 'note' ? 4000 : 500);
  for (const k of ROLE_KEYS) d[k] = d[k] ? 'V' : '';
  d.tags = normTags(input.tags);
  d.id = d.id.replace(/^="?|"$/g, '');
  for (const k of IMG_KEYS) { const v = str(input[k], 40); if (IMG_ID.test(v)) d[k] = v; }
  const ow = str(input.owner, 200).toLowerCase(); if (/^[^\s@]+@[^\s@]+$/.test(ow)) d.owner = ow;
  return d;
}
// 一般編輯與匯入不會動到圖片：沿用資料庫裡原本的圖片欄位
function keepImages(d, oldData) {
  const old = typeof oldData === 'string' ? JSON.parse(oldData) : (oldData || {});
  for (const k of SYS_KEYS) { if (old[k]) d[k] = old[k]; else delete d[k]; }
  return d;
}
function validateCard(d) {
  if (!d.id) return '名片編號必填';
  if (!/^[A-Za-z0-9_-]{1,30}$/.test(d.id)) return '名片編號只能用英數字、底線、減號';
  if (!CARD_KEYS.some(k => k !== 'id' && k !== 'created' && d[k])) return '名片內容是空的';
  if (d.created && !/^\d{8}$/.test(d.created)) return '建檔日期格式需為 yyyymmdd（8 位數字）';
  if (d.email && !d.email.split(/[;；,，/\s]+/).filter(Boolean).every(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) return 'Email 格式不正確';
  return '';
}
const rowToCard = r => ({ ...JSON.parse(r.data), id: r.id, _v: r.updated_at, _by: r.updated_by, _org: r.org || '' });

async function nextId(db, O) {
  const { results } = await db.prepare('SELECT id FROM cards WHERE org = ?').bind(O).all();
  let mx = 0;
  for (const r of results) { const n = parseInt(r.id, 10); if (!isNaN(n) && n > mx && n < 1000000) mx = n; }
  return String(mx + 1).padStart(5, '0');
}

// ---------- 圖片上傳、新增暫存名片（一般登入與手機配對共用） ----------
export async function readImageBody(request, max = IMG_MAX) {
  const mime = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!IMG_TYPES.includes(mime)) throw new HttpError(400, '只接受 JPG、PNG、WebP 圖片');
  const buf = new Uint8Array(await request.arrayBuffer());
  if (!buf.length) throw new HttpError(400, '圖片是空的');
  if (buf.length > max) throw new HttpError(413, `圖片太大（上限 ${(max / 1e6).toFixed(1)}MB），請重新選擇`);
  if (!sniffOk(buf, mime)) throw new HttpError(400, '檔案內容不是圖片');
  return { mime, buf };
}
// ?kind=orig：未裁切的原圖；?orig=<id>：這張（裁切後）圖片的原圖
async function saveImage(idb, request, email, url) {
  const { mime, buf } = await readImageBody(request);
  const kind = url && url.searchParams.get('kind') === 'orig' ? 'orig' : '';
  let orig = (url && url.searchParams.get('orig')) || '';
  if (orig && !(IMG_ID.test(orig) && await idb.prepare("SELECT 1 AS x FROM images WHERE id = ? AND kind = 'orig'").bind(orig).first())) orig = '';
  const id = randId();
  await idb.prepare('INSERT INTO images (id, mime, size, data, created_at, created_by, orig, kind) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, mime, buf.length, buf, Date.now(), email, orig, kind).run();
  return { id, size: buf.length };
}
// 補上縮圖：只在還沒有縮圖時寫入（避免被換成別張）
async function saveThumb(idb, request, id) {
  if (!IMG_ID.test(id)) throw new HttpError(404, '找不到圖片');
  const { buf } = await readImageBody(request, THUMB_MAX);
  const r = await idb.prepare('UPDATE images SET thumb = ? WHERE id = ? AND thumb IS NULL').bind(buf, id).run();
  if (!r.meta.changes) {
    if (!(await idb.prepare('SELECT 1 AS x FROM images WHERE id = ?').bind(id).first())) throw new HttpError(404, '找不到圖片');
    return { ok: true, skipped: true };
  }
  return { ok: true };
}
// 私人批次只有建立的人可以看、改、清（rules.md §8）
// 批次屬於企業（v1.22.0）：只有同企業的人看得到；「我的名片：手機拍照」是個人的，跟企業無關
const isMyPhone = b => !!b && !!b.private && b.note === MC_PHONE_NOTE;
const batchVisible = (b, email, O) => !!b && (isMyPhone(b) ? b.created_by === email : !!O && b.org === O && (!b.private || b.created_by === email));
async function addScanItem(db, idb, batchId, body, email, O) {
  const batch = await db.prepare('SELECT * FROM scan_batches WHERE id = ?').bind(batchId).first();
  if (!batchVisible(batch, email, O)) throw new HttpError(404, '找不到此批號');
  const front = String(body.front || ''), back = String(body.back || '');
  if (!front || !(await imageExists(idb, front))) throw new HttpError(400, '請先上傳名片正面');
  if (back && !(await imageExists(idb, back))) throw new HttpError(400, '背面圖片不存在，請重新上傳');
  const now = Date.now(), id = randId();
  const ins = await db.prepare(`INSERT INTO scan_items (id, batch_id, seq, front, back, data, created_at, updated_at, updated_by)
    SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, '{}', ?, ?, ? FROM scan_items WHERE batch_id = ? AND status <> 'discarded' RETURNING *`)
    .bind(id, batch.id, front, back, now, now, email, batch.id).first();
  await track(db, batch.id, email, 'scan');
  return itemOut(ins);
}

// ---------- 手機配對（不需登入，憑 X-Pair 權杖；只能看批號、上傳圖片、新增暫存名片） ----------
async function handlePair(db, idb, request, body, seg, method) {
  const tok = request.headers.get('X-Pair') || '';
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(tok)) throw new HttpError(401, '連結無效，請在電腦上重新產生 QR code');
  const p = await db.prepare('SELECT * FROM scan_pairs WHERE token_hash = ?').bind(await sha256hex(tok)).first();
  if (!p || p.revoked) throw new HttpError(401, '這個連結已停用，請在電腦上重新產生 QR code');
  if (p.expires_at < Date.now()) throw new HttpError(401, '這個連結已過期，請在電腦上重新產生 QR code');
  // 每次都重新確認產生連結的人仍有編輯權限
  const u = await db.prepare('SELECT display, role, status FROM users WHERE email = ?').bind(p.email).first();
  if (!u || u.status !== 'approved') throw new HttpError(403, '產生這個連結的帳號已停用');
  const sc = await cardScope(db, p.email, u.role);
  if (!sc.edit && !(await myPhoneBatch(db, p.batch_id, p.email))) throw new HttpError(403, '產生這個連結的帳號已沒有編輯權限');
  const batch = await db.prepare('SELECT id FROM scan_batches WHERE id = ?').bind(p.batch_id).first();
  if (!batch) throw new HttpError(404, '這個批次已不存在，請在電腦上重新產生 QR code');
  const seen = () => db.prepare('UPDATE scan_pairs SET last_seen = ?, ua = ? WHERE id = ?')
    .bind(Date.now(), str(request.headers.get('User-Agent'), 200), p.id).run();
  if (method === 'GET' && seg.length === 1) {
    await seen();
    return json({ batch_id: p.batch_id, by: u.display || p.email, expires_at: p.expires_at, n: p.n });
  }
  if (method === 'POST' && seg[1] === 'images' && seg.length === 2) {
    if (p.n >= PAIR_MAX_ITEMS) throw new HttpError(429, '這個連結已傳太多張，請在電腦上重新產生 QR code');
    return json(await saveImage(idb, request, p.email, new URL(request.url)), 201);
  }
  if (method === 'PUT' && seg[1] === 'images' && seg.length === 4 && seg[3] === 'thumb') {
    const own = await idb.prepare('SELECT created_by FROM images WHERE id = ?').bind(seg[2]).first();
    if (!own || own.created_by !== p.email) throw new HttpError(404, '找不到圖片');
    return json(await saveThumb(idb, request, seg[2]));
  }
  if (method === 'POST' && seg[1] === 'items' && seg.length === 2) {
    const inc = await db.prepare('UPDATE scan_pairs SET n = n + 1, last_seen = ? WHERE id = ? AND n < ? RETURNING n').bind(Date.now(), p.id, PAIR_MAX_ITEMS).first();
    if (!inc) throw new HttpError(429, '這個連結已傳太多張，請在電腦上重新產生 QR code');
    const item = await addScanItem(db, idb, p.batch_id, body, p.email, sc.org);
    return json({ item: { id: item.id, seq: item.seq }, n: inc.n }, 201);
  }
  throw new HttpError(404, '找不到此功能');
}

// ---------- 備份 ----------
// 備份依企業分開（v1.22.0）：只備份這家企業的客戶名片；保留份數也是每家企業各自計算
async function makeBackup(db, kind, by, O) {
  if (!O) throw new HttpError(403, '您還沒有加入企業，沒有可備份的客戶名片');
  const { results } = await db.prepare('SELECT id, data, updated_at, updated_by, org FROM cards WHERE org = ? AND deleted = 0 ORDER BY id').bind(O).all();
  const cards = results.map(r => { const c = rowToCard(r); delete c._v; delete c._by; return c; });
  const text = JSON.stringify(cards);
  const chunks = [];
  for (let i = 0; i < text.length; i += CHUNK) chunks.push(text.slice(i, i + CHUNK));
  if (!chunks.length) chunks.push('[]');
  const day = taipeiDay();
  const ins = await db.prepare(
    kind === 'daily'
      ? `INSERT INTO backups (kind, day, created_at, created_by, count, chunks, org) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`
      : `INSERT INTO backups (kind, day, created_at, created_by, count, chunks, org) VALUES (?,?,?,?,?,?,?) RETURNING id`
  ).bind(kind, day, Date.now(), by, cards.length, chunks.length, O).first();
  if (!ins) return null; // 今日已有每日備份（併發時另一個請求先寫入）
  await db.batch(chunks.map((c, i) => db.prepare('INSERT INTO backup_chunks (backup_id, seq, data) VALUES (?,?,?)').bind(ins.id, i, c)));
  // 保留期限
  const keep = kind === 'daily' ? DAILY_KEEP : OTHER_KEEP;
  const cond = kind === 'daily' ? "kind = 'daily'" : "kind <> 'daily'";
  const { results: old } = await db.prepare(`SELECT id FROM backups WHERE org = ? AND ${cond} ORDER BY created_at DESC LIMIT -1 OFFSET ?`).bind(O, keep).all();
  if (old.length) {
    await db.batch(old.flatMap(o => [
      db.prepare('DELETE FROM backup_chunks WHERE backup_id = ?').bind(o.id),
      db.prepare('DELETE FROM backups WHERE id = ?').bind(o.id)]));
  }
  return { id: ins.id, count: cards.length };
}
async function dailyBackupIfNeeded(db, O) {
  if (!O) return;
  const has = await db.prepare("SELECT id FROM backups WHERE org = ? AND kind = 'daily' AND day = ?").bind(O, taipeiDay()).first();
  if (has) return;
  const any = await db.prepare('SELECT 1 AS x FROM cards WHERE org = ? LIMIT 1').bind(O).first();
  if (!any) return;
  await makeBackup(db, 'daily', 'system', O);
}
async function readBackup(db, id, O) {
  const meta = await db.prepare('SELECT * FROM backups WHERE id = ? AND org = ?').bind(id, O).first();
  if (!meta) throw new HttpError(404, '找不到此備份');
  const { results } = await db.prepare('SELECT data FROM backup_chunks WHERE backup_id = ? ORDER BY seq').bind(id).all();
  return { meta, cards: JSON.parse(results.map(r => r.data).join('') || '[]') };
}

// ---------- 批次寫入名片 ----------
async function upsertMany(db, list, email, O) {
  if (!O) throw new HttpError(403, '您還沒有加入企業，不能新增客戶名片');
  const now = Date.now();
  const stmts = list.map(d => db.prepare(
    `INSERT INTO cards (org, id, data, updated_at, updated_by, deleted) VALUES (?,?,?,?,?,0)
     ON CONFLICT(org, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by, deleted = 0`
  ).bind(O, d.id, JSON.stringify(d), now, email));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

// ---------- 主路由 ----------
// 網頁名片 /share/<連結名稱>：送出 public/share.html，並在 <head> 放入連結預覽（標題、說明、照片）
export async function serveShare(request, env, slug) {
  const page = await env.ASSETS.fetch(new Request(new URL('/share', request.url)));
  let html = await page.text(), meta = '';
  try {
    if (env.DB) { await ensureSchema(env.DB, env.IMG || env.DB); meta = await shareMeta(env.DB, slug, new URL(request.url).origin); }
  } catch (e) { console.error(e); }
  html = html.replace('<!--SHARE_META-->', meta || '<title>網頁名片</title>');
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' } });
}

export async function handle(request, env, ctx) {
  try {
    if (!env.DB) throw new HttpError(503, '尚未綁定 D1 資料庫（變數名稱需為 DB），請洽管理員。');
    // 本機開發（DEV_MODE）可用 AI_MOCK 模擬 Workers AI；正式環境不會設定 DEV_MODE
    if (env.DEV_MODE === 'true' && env.AI_MOCK && !env.AI) env = { ...env, AI: mockAi(env.AI_MOCK) };
    const db = env.DB, idb = env.IMG || env.DB;
    await ensureSchema(db, idb);
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    const method = request.method.toUpperCase();

    // 防 CSRF：所有寫入請求必須帶自訂標頭（一般表單無法偽造）
    if (method !== 'GET' && request.headers.get('X-CRM') !== '1') throw new HttpError(403, '請求來源不正確');

    const isUpload = (request.headers.get('Content-Type') || '').startsWith('image/');
    // 上傳大小檢查（rules.md §5）：圖片另在圖片端點檢查格式與大小；其他資料請求最多 16 MB
    const clen = Number(request.headers.get('Content-Length') || 0);
    if (clen > (isUpload ? IMG_MAX + 4096 : JSON_MAX)) throw new HttpError(413, isUpload ? `圖片太大，每張最多 ${(IMG_MAX / 1e6).toFixed(1)} MB` : `資料太大（${(clen / 1048576).toFixed(1)} MB），一次最多 16 MB，請分批上傳`);
    const body = method === 'GET' || method === 'DELETE' || isUpload ? {} : await request.json().catch(() => { throw new HttpError(400, '資料格式錯誤'); });
    const ip = request.headers.get('CF-Connecting-IP') || '';

    // ---- 不需登入的端點：帳號密碼登入、申請帳號、登出 ----
    if (seg[0] === 'login' && method === 'POST') return await doLogin(db, body, ip, request);
    if (seg[0] === 'register' && method === 'POST') return await doRegister(db, body, ip, request);
    if (seg[0] === 'forgot-password' && method === 'POST') return await doForgot(db, body, ip);
    // Google／LINE 登入（v1.26.0，rules.md §19）
    if (seg[0] === 'oauth') return await handleOauth({ db, env, request, url, seg, method, body, ip, h: { checkLogin, openSession } });
    if (seg[0] === 'logout' && method === 'POST') {
      const tok = readSessionToken(request);
      if (tok) await db.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256hex(tok)).run();
      // 一併清掉 Cloudflare Access 的登入 Cookie：Access 關閉後瀏覽器裡留下的舊憑證也會失效，才會回到帳號密碼登入頁
      const res = json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
      const clear = 'CF_Authorization=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';
      res.headers.append('Set-Cookie', clear);
      res.headers.append('Set-Cookie', clear + '; Domain=' + url.hostname);
      return res;
    }

    if (seg[0] === 'pair') return await handlePair(db, idb, request, body, seg, method);
    // 公開的網頁名片／LINE 名片資料（不用登入，只回傳本人勾選公開的欄位）
    // 企業加入頁（QR code）與企業 logo（不用登入；加入頁需代碼＋金鑰）
    // 申請帳號頁的公司選單（不用登入，只有公司名稱）
    if (seg[0] === 'public' && seg[1] === 'orgs' && seg.length === 2 && method === 'GET') return json({ orgs: await orgChoices(db) });
    if (seg[0] === 'public' && (seg[1] === 'org' || seg[1] === 'org-logo') && method === 'GET') return await handlePublicOrg({ db, idb, seg, url });
    if (seg[0] === 'public') return await handlePublic({ db, idb, seg, method, ctx });
    // 重要日期的行事曆訂閱（不用登入，網址含私密權杖；Google 行事曆會定期抓取）
    if (seg[0] === 'cal' && seg.length === 2 && method === 'GET') return await serveCalendar(db, seg[1].replace(/\.ics$/i, ''));

    const who = await identify(request, env, db);
    if (who.error) throw new HttpError(who.status, who.error);
    const email = who.email;

    let user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    // ADMIN_EMAILS 自動成為管理員：只限 Cloudflare Access（已驗證 Email）登入，帳號密碼申請的不算
    if (!user && (who.via === 'access' || who.via === 'dev') && adminEmails(env).includes(email)) {
      await db.prepare(`INSERT INTO users (email, display, role, status, applied_at, reviewed_by, reviewed_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(email, email.split('@')[0], 'admin', 'approved', Date.now(), 'ADMIN_EMAILS', Date.now()).run();
      await audit(db, email, 'user_bootstrap_admin', email);
      user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    }
    await seedFmh(db);
    await seedOrgScope(db);
    await seedDefaultOrg(db);
    // ---- 不需核准即可用的端點 ----
    if (seg[0] === 'me' && method === 'GET') {
      if (user && user.status === 'approved') {
        if (Date.now() - user.last_seen > 300e3) await db.prepare('UPDATE users SET last_seen = ? WHERE email = ?').bind(Date.now(), email).run();
      }
      let scope = null;
      if (user && user.status === 'approved') {
        const sc = await cardScope(db, email, user.role);
        scope = { org: sc.org, code: sc.code || '', name: sc.name, admin: sc.admin, edit: sc.edit, maint: sc.maint, reason: sc.reason };
        ctx?.waitUntil?.(dailyBackupIfNeeded(db, sc.org).catch(() => {}));
      }
      return json({ email, via: who.via, login: who.login || '', user: user ? { ...publicUser(user), logins: await identitiesOf(db, email) } : null, scope });
    }
    // 設定／修改自己的帳號與密碼（Access 登入時可先設定好，之後關掉 Access 也能用帳號密碼登入）
    if (seg[0] === 'me' && seg[1] === 'password' && method === 'PUT') {
      if (!user) throw new HttpError(403, '請先申請帳號');
      if (user.status === 'disabled') throw new HttpError(403, '您的帳號已被停用');
      if (user.pw_hash && !(await verifyPassword(String(body.current || ''), user))) throw new HttpError(400, '目前的密碼不正確');
      let username = user.username;
      if (body.username !== undefined && String(body.username).trim() !== user.username) {
        username = String(body.username).trim();
        const e = usernameError(username); if (e) throw new HttpError(400, e);
        if (await usernameTaken(db, username, email)) throw new HttpError(409, '這個帳號名稱已經有人使用');
      }
      if (!username) throw new HttpError(400, '請設定帳號名稱');
      const pw = String(body.password || '');
      const pe = passwordError(pw, username); if (pe) throw new HttpError(400, pe);
      const h = await hashPassword(pw);
      await db.prepare('UPDATE users SET username = ?, pw_hash = ?, pw_salt = ?, pw_iter = ?, must_change = 0, fail_count = 0, locked_until = 0 WHERE email = ?')
        .bind(username, h.hash, h.salt, h.iter, email).run();
      // 其他裝置的登入全部登出（目前這台保留）
      await db.prepare('DELETE FROM sessions WHERE email = ? AND id <> ?').bind(email, who.sid || '').run();
      await audit(db, email, 'password_change', email, { username });
      return json({ ok: true, username });
    }
    // 解除自己綁定的 Google／LINE
    if (seg[0] === 'me' && seg[1] === 'unlink' && method === 'POST' && seg.length === 2) {
      if (!user || user.status !== 'approved') throw new HttpError(403, '帳號尚未核准');
      await unlinkIdentity(db, email, user, body.provider, { self: true, current: body.current });
      return json({ ok: true, logins: await identitiesOf(db, email) });
    }
    // 掃描企業 QR code 加入（帳號還在等系統管理員核准時也可以先加入；核准前仍看不到客戶資料）
    if (seg[0] === 'org' && seg[1] === 'join' && method === 'POST' && seg.length === 2 && (!user || user.status !== 'approved')) {
      if (!user) throw new HttpError(403, '請先申請帳號');
      if (user.status === 'disabled' || user.status === 'rejected') throw new HttpError(403, '您的帳號無法使用，請洽管理員');
      const r = await joinOrg(db, email, user.display, body.code, body.key, 'qr');
      return json({ ok: true, already: r.already, org: { id: r.org.id, code: r.org.code } });
    }
    if (seg[0] === 'apply' && method === 'POST') {
      if (user && user.status === 'approved') throw new HttpError(400, '您的帳號已核准，不需再申請');
      if (user && user.status === 'disabled') throw new HttpError(403, '您的帳號已被停用，請洽管理員');
      const a = { display: str(body.display, 50), company: str(body.company, 100), dept: str(body.dept, 100), phone: str(body.phone, 50), reason: str(body.reason, 500) };
      if (!a.display) throw new HttpError(400, '請填寫姓名');
      await db.prepare(`INSERT INTO users (email, display, company, dept, phone, reason, role, status, applied_at) VALUES (?,?,?,?,?,?,'viewer','pending',?)
        ON CONFLICT(email) DO UPDATE SET display=excluded.display, company=excluded.company, dept=excluded.dept, phone=excluded.phone,
        reason=excluded.reason, status='pending', applied_at=excluded.applied_at, review_note=''`)
        .bind(email, a.display, a.company, a.dept, a.phone, a.reason, Date.now()).run();
      await audit(db, email, 'user_apply', email, a);
      return json({ ok: true });
    }

    // ---- 以下需已核准 ----
    if (!user || user.status !== 'approved') throw new HttpError(403, '帳號尚未核准');
    const role = user.role;
    // 客戶名片屬於企業（v1.22.0，rules.md §15）：O＝目前所屬企業；所有客戶資料（名片、掃描暫存、標籤、聯絡狀態、公司資料、備份）都只看 O 的
    const scope = await cardScope(db, email, role);
    const O = scope.org;
    const canEdit = scope.edit;
    const NO_ORG = scope.reason === 'default' ? `您目前屬於預設公司「${scope.name}」，不能使用客戶名片。請先選擇您的公司送請確認` : scope.reason === 'inactive' ? '您在公司的人員狀態已停用，不能使用客戶名片' : '您還沒有加入企業，看不到客戶名片。請向公司名片管理員索取加入的 QR code';
    const needEdit = () => { if (!O) throw new HttpError(403, NO_ORG); if (!canEdit) throw new HttpError(403, '您不是客戶名片維護人員，只能查看（請洽公司名片管理員）'); };
    const needCardAdmin = () => { if (!O) throw new HttpError(403, NO_ORG); if (!scope.admin) throw new HttpError(403, '只有公司名片管理員或系統管理員可以執行'); };
    const needAdmin = () => { if (role !== 'admin') throw new HttpError(403, '僅管理員可執行'); };

    // 我的名片的手機拍照批次：沒有就建立（任何角色）
    if (seg[0] === 'my-card' && seg[1] === 'phone-batch' && method === 'POST' && seg.length === 2) {
      let b = await db.prepare('SELECT id FROM scan_batches WHERE private = 1 AND created_by = ? AND note = ? ORDER BY created_at LIMIT 1').bind(email, MC_PHONE_NOTE).first();
      if (!b) {
        for (let tries = 0; tries < 5 && !b; tries++) {
          const id = await nextBatchId(db);
          b = await db.prepare('INSERT INTO scan_batches (id, created_at, created_by, note, private, org) VALUES (?,?,?,?,1,?) ON CONFLICT DO NOTHING RETURNING id')
            .bind(id, Date.now(), email, MC_PHONE_NOTE, O).first();
        }
        if (!b) throw new HttpError(409, '建立手機拍照批次失敗，請再試一次');
        await track(db, b.id, email, 'create');
      }
      return json({ batch_id: b.id });
    }
    // 系統公告（任何角色都看得到；管理限系統管理員）
    if (seg[0] === 'announcements') return await handleAnnounce({ db, env, url, seg, method, body, email, role });
    // 我的名片（每個帳號自己的名片；任何角色都可以用）
    // 重要日期提醒（每個帳號自己的；任何角色都可以用）
    if (seg[0] === 'reminders') return await handleReminders({ db, seg, method, body, email });
    // 企業名片管理（企業資料、組織與人員、人員狀態、名片審查、分享群組、公司名片夾）
    if (seg[0] === 'org') return await handleOrg({ db, idb, request, seg, method, body, user, role });
    // 客戶名片相關日期、公司專案管理（v1.23.0）
    if (seg[0] === 'card-dates' || seg[0] === 'projects') return await handleProjects({ db, seg, method, body, email, scope, url });
    if (seg[0] === 'my-card') return await handleMyCard({ db, idb, request, url, seg, method, body, user, role });

    // 名片
    if (seg[0] === 'cards') {
      if (method === 'GET' && seg.length === 1) {
        const incremental = url.searchParams.has('since');
        const since = parseInt(url.searchParams.get('since') || '0', 10) || 0;
        const q = incremental
          ? db.prepare('SELECT * FROM cards WHERE org = ? AND updated_at > ? ORDER BY updated_at').bind(O, since)
          : db.prepare('SELECT * FROM cards WHERE org = ? AND deleted = 0').bind(O);
        const { results } = await q.all();
        const cards = [], deleted = [];
        let maxV = since;
        for (const r of results) {
          if (r.updated_at > maxV) maxV = r.updated_at;
          if (r.deleted) deleted.push(r.id); else cards.push(rowToCard(r));
        }
        if (!incremental) { const m = await db.prepare('SELECT MAX(updated_at) AS m FROM cards WHERE org = ?').bind(O).first(); maxV = m?.m || 0; }
        return json({ cards, deleted, version: maxV, full: !incremental, org: O });
      }
      if (method === 'POST' && seg[1] === 'import') {
        needCardAdmin();
        if (!Array.isArray(body.cards) || !body.cards.length) throw new HttpError(400, '沒有可匯入的名片');
        if (body.cards.length > 20000) throw new HttpError(400, '單次最多匯入 20000 筆');
        const list = [], errors = [];
        body.cards.forEach((c, i) => { const d = cleanCard(c); const e = validateCard(d); if (e) errors.push(`第 ${i + 1} 筆（${d.id || '無編號'}）：${e}`); else list.push(d); });
        if (errors.length && !body.skipInvalid) return json({ error: '部分資料有誤', errors: errors.slice(0, 50), errorCount: errors.length }, 400);
        const exRows = (await db.prepare('SELECT id, data, deleted FROM cards WHERE org = ?').bind(O).all()).results;
        const existing = new Set(exRows.filter(r => !r.deleted).map(r => r.id));
        const oldData = new Map(exRows.map(r => [r.id, r.data]));
        // 檔案裡沒有的欄位（例如 CSV 少了「應用」欄）保留原本的資料，不要清空（rules.md §6-5）
        const given = new Map(body.cards.filter(c => c && typeof c === 'object').map(c => [String(c.id ?? '').replace(/^="?|"$/g, '').trim(), c]));
        for (const d of list) {
          if (oldData.has(d.id)) {
            keepImages(d, oldData.get(d.id));
            const old = JSON.parse(oldData.get(d.id)), src = given.get(d.id) || {};
            for (const k of CARD_KEYS) if (k !== 'id' && src[k] === undefined && old[k] !== undefined) d[k] = old[k];
          }
          else for (const k of SYS_KEYS) delete d[k];
        }
        await makeBackup(db, 'pre-import', email, O);
        await upsertMany(db, list, email, O);
        const added = list.filter(d => !existing.has(d.id)).length;
        await audit(db, email, 'card_import', '', { added, updated: list.length - added, skipped: errors.length });
        return json({ ok: true, added, updated: list.length - added, skipped: errors.length });
      }
      if (method === 'POST' && seg.length === 1) {
        needEdit();
        const d = cleanCard(body);
        for (const k of SYS_KEYS) delete d[k];
        if (!d.id) d.id = await nextId(db, O);
        if (!d.created) d.created = taipeiDay().replace(/-/g, '');
        const err = validateCard(d); if (err) throw new HttpError(400, err);
        const ex = await db.prepare('SELECT deleted FROM cards WHERE org = ? AND id = ?').bind(O, d.id).first();
        if (ex && !ex.deleted) throw new HttpError(409, '名片編號已存在');
        await upsertMany(db, [d], email, O);
        await audit(db, email, 'card_create', d.id, d);
        const r = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ?').bind(O, d.id).first();
        return json({ card: rowToCard(r) }, 201);
      }
      if (method === 'POST' && seg[1] === 'tags' && seg.length === 2) {
        // 批次加／移除標籤：ids 指定的名片；或 rename：把某個標籤改名（to 留空＝從所有名片移除）
        needEdit();
        if (body.rename) {
          const n = await renameTag(db, email, body.rename.from, body.rename.to, O);
          return json({ ok: true, changed: n });
        }
        const add = tagList(normTags((body.add || []).join(','))), remove = new Set(tagList(normTags((body.remove || []).join(','))).map(t => t.toLowerCase()));
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))];
        if (!ids.length) throw new HttpError(400, '請先選擇名片');
        if (ids.length > 5000) throw new HttpError(400, '一次最多 5000 張');
        if (!add.length && !remove.size) throw new HttpError(400, '請輸入標籤');
        const rows = (await db.prepare('SELECT * FROM cards WHERE org = ? AND deleted = 0 AND id IN (SELECT value FROM json_each(?))').bind(O, JSON.stringify(ids)).all()).results;
        const n = await retagRows(db, email, rows, add, remove);
        await audit(db, email, 'card_tags', `${n} 張`, { add, remove: [...remove], count: n });
        return json({ ok: true, changed: n });
      }
      // 指定負責人（公司名片管理員）：owner＝本公司人員 Email，空白＝取消。負責人可以修改自己負責的名片
      if (method === 'POST' && seg[1] === 'owner' && seg.length === 2) {
        needCardAdmin();
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))];
        if (!ids.length) throw new HttpError(400, '請先選擇名片');
        if (ids.length > 5000) throw new HttpError(400, '一次最多 5000 張');
        const owner = str(body.owner, 200).toLowerCase();
        if (owner && !(await db.prepare('SELECT 1 AS x FROM org_members WHERE org_id = ? AND email = ? AND deleted = 0').bind(O, owner).first()))
          throw new HttpError(400, '負責人必須是本公司的人員');
        const rows = (await db.prepare('SELECT * FROM cards WHERE org = ? AND deleted = 0 AND id IN (SELECT value FROM json_each(?))').bind(O, JSON.stringify(ids)).all()).results;
        const now = Date.now(), stmts = [];
        for (const r of rows) {
          const d = JSON.parse(r.data);
          if ((d.owner || '') === owner) continue;
          if (owner) d.owner = owner; else delete d.owner;
          stmts.push(db.prepare('UPDATE cards SET data = ?, updated_at = ?, updated_by = ? WHERE org = ? AND id = ?').bind(JSON.stringify(d), Math.max(now, r.updated_at + 1), email, O, r.id));
        }
        for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
        await audit(db, email, 'card_owner', `${stmts.length} 張`, { owner, ids: rows.map(r => r.id).slice(0, 200) });
        return json({ ok: true, changed: stmts.length });
      }
      // 轉出（移轉給別家企業）：公司名片管理員輸入對方的企業代碼＋加入金鑰（對方公司名片管理員提供；系統管理員可免金鑰）。
      // 名片移到對方企業（對方已有同編號時自動換新編號），本公司這邊標記刪除；轉出前自動備份，可從備份還原
      if (method === 'POST' && seg[1] === 'transfer' && seg.length === 2) {
        needCardAdmin();
        const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(String))];
        if (!ids.length) throw new HttpError(400, '請先選擇要轉出的名片');
        if (ids.length > 5000) throw new HttpError(400, '一次最多 5000 張');
        const code = str(body.code, 20).toLowerCase();
        const to = await db.prepare('SELECT * FROM orgs WHERE code = ? AND deleted = 0').bind(code).first();
        if (to && to.id === DEF_ORG) throw new HttpError(400, '不能把客戶名片轉給預設公司');
        if (!to || (role !== 'admin' && String(body.key || '') !== to.join_key)) throw new HttpError(404, '企業代碼或金鑰不正確（請向對方的公司名片管理員索取企業代碼與加入金鑰）');
        if (to.id === O) throw new HttpError(400, '不能轉給自己的企業');
        const rows = (await db.prepare('SELECT * FROM cards WHERE org = ? AND deleted = 0 AND id IN (SELECT value FROM json_each(?))').bind(O, JSON.stringify(ids)).all()).results;
        if (!rows.length) throw new HttpError(404, '名片不存在或已被刪除');
        const pre = await makeBackup(db, 'pre-transfer', email, O);
        const taken = new Set((await db.prepare('SELECT id FROM cards WHERE org = ? AND deleted = 0').bind(to.id).all()).results.map(r => r.id));
        let mx = 0;
        for (const id of taken) { const n = parseInt(id, 10); if (!isNaN(n) && n > mx && n < 1000000) mx = n; }
        const now = Date.now(), stmts = [], renamed = [];
        for (const r of rows) {
          const d = JSON.parse(r.data);
          delete d.owner;   // 負責人是本公司的人，轉出後清空
          let nid = r.id;
          if (taken.has(nid)) { do { nid = String(++mx).padStart(5, '0'); } while (taken.has(nid)); renamed.push({ from: r.id, to: nid }); }
          taken.add(nid); d.id = nid;
          stmts.push(db.prepare(`INSERT INTO cards (org, id, data, updated_at, updated_by, deleted) VALUES (?,?,?,?,?,0)
            ON CONFLICT(org, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by, deleted = 0`)
            .bind(to.id, nid, JSON.stringify(d), now, email));
          stmts.push(db.prepare('UPDATE cards SET deleted = 1, updated_at = ?, updated_by = ? WHERE org = ? AND id = ?').bind(Math.max(now, r.updated_at + 1), email, O, r.id));
        }
        for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
        await audit(db, email, 'card_transfer', `${rows.length} 張 → ${to.code}`, { to: to.code, from: scope.code, ids: rows.map(r => r.id).slice(0, 500), renamed, preBackup: pre?.id });
        return json({ ok: true, moved: rows.length, renamed, to: { code: to.code, name: orgNameOf(to) }, preBackup: pre?.id });
      }
      if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
        if (!O) throw new HttpError(403, NO_ORG);
        const id = seg[1];
        const cur = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ? AND deleted = 0').bind(O, id).first();
        if (!cur) throw new HttpError(404, '名片不存在或已被刪除');
        // 負責人可以修改自己負責的名片（不是維護人員也可以），刪除仍需維護人員
        if (!(canEdit || (method === 'PUT' && JSON.parse(cur.data).owner === email))) needEdit();
        const base = method === 'PUT' ? Number(body._v) : Number(url.searchParams.get('v'));
        if (base && base !== cur.updated_at) throw new HttpError(409, `這張名片剛被 ${cur.updated_by} 修改過，請重新開啟後再編輯`);
        if (method === 'DELETE') {
          const now = Date.now();
          const res = await db.prepare('UPDATE cards SET deleted = 1, updated_at = ?, updated_by = ? WHERE org = ? AND id = ? AND updated_at = ?').bind(now, email, O, id, cur.updated_at).run();
          if (!res.meta.changes) throw new HttpError(409, '名片剛被其他人修改，請重新整理');
          await audit(db, email, 'card_delete', id, cur.data);
          return json({ ok: true });
        }
        const d = keepImages(cleanCard({ ...body, id }), cur.data);
        const err = validateCard(d); if (err) throw new HttpError(400, err);
        const now = Math.max(Date.now(), cur.updated_at + 1);
        const res = await db.prepare('UPDATE cards SET data = ?, updated_at = ?, updated_by = ? WHERE org = ? AND id = ? AND updated_at = ?')
          .bind(JSON.stringify(d), now, email, O, id, cur.updated_at).run();
        if (!res.meta.changes) throw new HttpError(409, '名片剛被其他人修改，請重新整理');
        await audit(db, email, 'card_update', id, d);
        const r = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ?').bind(O, id).first();
        return json({ card: rowToCard(r) });
      }
    }

    // 標籤管理：新增、查看、改名（同名即合併）、說明、刪除
    if (seg[0] === 'tags') {
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT name, note, created_at, created_by FROM tag_defs WHERE org = ? ORDER BY name').bind(O).all();
        return json({ tags: results });
      }
      needEdit();
      const one = v => { const t = normTags(v); if (!t) throw new HttpError(400, '請輸入標籤名稱'); if (t.includes(',')) throw new HttpError(400, '標籤名稱不能有逗號、頓號或分號'); return t; };
      if (method === 'POST' && seg.length === 1) {
        const name = one(body.name), note = str(body.note, 200);
        const ins = await db.prepare('INSERT INTO tag_defs (org, k, name, note, created_at, created_by) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING k')
          .bind(O, name.toLowerCase(), name, note, Date.now(), email).first();
        if (!ins) throw new HttpError(409, `標籤「${name}」已經存在`);
        await audit(db, email, 'tag_create', name, { note });
        return json({ tag: { name, note } }, 201);
      }
      if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
        const from = one(seg[1]);
        if (method === 'DELETE') {
          const n = await renameTag(db, email, from, '', O);
          await db.prepare('DELETE FROM tag_defs WHERE org = ? AND k = ?').bind(O, from.toLowerCase()).run();
          return json({ ok: true, changed: n });
        }
        const to = body.name !== undefined ? one(body.name) : from;
        // 多人同時修改（rules.md §8）：_was_note＝開啟時看到的說明
        if (body._was_note !== undefined) {
          const d = await db.prepare('SELECT note FROM tag_defs WHERE org = ? AND k = ?').bind(O, from.toLowerCase()).first();
          if ((d?.note || '') !== String(body._was_note || '')) throw new HttpError(409, `標籤「${from}」剛被其他人修改過，請重新整理後再編輯`);
        }
        let n = 0;
        if (to !== from) n = await renameTag(db, email, from, to, O);
        if (body.note !== undefined) {
          const note = str(body.note, 200);
          await db.prepare(`INSERT INTO tag_defs (org, k, name, note, created_at, created_by) VALUES (?,?,?,?,?,?)
            ON CONFLICT(org, k) DO UPDATE SET note = excluded.note`).bind(O, to.toLowerCase(), to, note, Date.now(), email).run();
          await audit(db, email, 'tag_update', to, { note });
        }
        return json({ ok: true, changed: n, tag: { name: to } });
      }
    }

    // 個人設定：只讀寫自己的（檢視者也可以）
    if (seg[0] === 'prefs') {
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT k, v FROM user_prefs WHERE email = ?').bind(email).all();
        const prefs = {};
        for (const r of results) { try { prefs[r.k] = JSON.parse(r.v); } catch (e) {} }
        return json({ prefs });
      }
      if (method === 'PUT' && seg.length === 2) {
        if (!PREF_KEYS.includes(seg[1])) throw new HttpError(400, '不支援的設定');
        const v = JSON.stringify(body.v ?? null);
        if (v.length > 20000) throw new HttpError(400, '設定內容太長');
        await db.prepare(`INSERT INTO user_prefs (email, k, v, updated_at) VALUES (?,?,?,?)
          ON CONFLICT(email, k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at`).bind(email, seg[1], v, Date.now()).run();
        return json({ ok: true });
      }
    }

    // 聯絡狀態定義（CRUD）
    if (seg[0] === 'contact-statuses') {
      await seedStatuses(db, O);
      const list = async () => (await db.prepare(`SELECT s.name, s.color, s.sort, s.note, s.created_at, s.created_by,
        (SELECT COUNT(*) FROM companies c WHERE c.org = s.org AND lower(c.status) = s.k) AS n FROM contact_statuses s WHERE s.org = ? ORDER BY s.sort, s.name`).bind(O).all()).results;
      if (method === 'GET' && seg.length === 1) return json({ statuses: await list() });
      needEdit();
      const one = v => { const t = str(v, 20).replace(/\s+/g, ' '); if (!t) throw new HttpError(400, '請輸入狀態名稱'); return t; };
      const color = v => (STATUS_COLORS.includes(v) ? v : 'gray');
      if (method === 'POST' && seg.length === 1) {
        const name = one(body.name);
        const mx = await db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM contact_statuses WHERE org = ?').bind(O).first();
        const ins = await db.prepare('INSERT INTO contact_statuses (org, k, name, color, sort, note, created_at, created_by) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING k')
          .bind(O, name.toLowerCase(), name, color(body.color), body.sort !== undefined ? Number(body.sort) || 0 : mx.m + 10, str(body.note, 200), Date.now(), email).first();
        if (!ins) throw new HttpError(409, `聯絡狀態「${name}」已經存在`);
        await audit(db, email, 'status_create', name, { color: color(body.color) });
        return json({ statuses: await list() }, 201);
      }
      if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
        const cur = await db.prepare('SELECT * FROM contact_statuses WHERE org = ? AND k = ?').bind(O, seg[1].toLowerCase()).first();
        if (!cur) throw new HttpError(404, '找不到此聯絡狀態');
        // 多人同時修改（rules.md §8）：_was＝開啟時看到的內容，和目前不同代表別人剛改過
        const was = body._was;
        if (method === 'PUT' && was && (was.name !== cur.name || was.color !== cur.color || Number(was.sort) !== Number(cur.sort) || (was.note || '') !== (cur.note || '')))
          throw new HttpError(409, `聯絡狀態「${cur.name}」剛被其他人修改過，請重新開啟後再編輯`);
        const now = Date.now();
        if (method === 'DELETE') {
          const r = await db.prepare("UPDATE companies SET status = '', status_at = ?, updated_at = ?, updated_by = ? WHERE org = ? AND lower(status) = ?").bind(now, now, email, O, cur.k).run();
          await db.prepare('DELETE FROM contact_statuses WHERE org = ? AND k = ?').bind(O, cur.k).run();
          await audit(db, email, 'status_delete', cur.name, { companies: r.meta?.changes || 0 });
          return json({ statuses: await list(), changed: r.meta?.changes || 0 });
        }
        const name = body.name !== undefined ? one(body.name) : cur.name;
        if (name.toLowerCase() !== cur.k && await db.prepare('SELECT 1 AS x FROM contact_statuses WHERE org = ? AND k = ?').bind(O, name.toLowerCase()).first())
          throw new HttpError(409, `聯絡狀態「${name}」已經存在`);
        const stmts = [db.prepare('UPDATE contact_statuses SET k = ?, name = ?, color = ?, sort = ?, note = ? WHERE org = ? AND k = ?')
          .bind(name.toLowerCase(), name, body.color !== undefined ? color(body.color) : cur.color, body.sort !== undefined ? Number(body.sort) || 0 : cur.sort,
            body.note !== undefined ? str(body.note, 200) : cur.note, O, cur.k)];
        if (name !== cur.name) stmts.push(db.prepare('UPDATE companies SET status = ? WHERE org = ? AND lower(status) = ?').bind(name, O, cur.k));
        await db.batch(stmts);
        await audit(db, email, 'status_update', name, name !== cur.name ? { from: cur.name } : '');
        return json({ statuses: await list() });
      }
    }

    // 公司管理：聯絡狀態與備註（公司本身由名片自動歸戶，這裡只存額外資料）
    if (seg[0] === 'companies') {
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT * FROM companies WHERE org = ?').bind(O).all();
        return json({ companies: results });
      }
      if (method === 'PUT' && seg.length === 2) {
        needEdit(); await seedStatuses(db, O);
        const k = str(seg[1], 200); if (!k) throw new HttpError(400, '缺少公司');
        const cur = await db.prepare('SELECT * FROM companies WHERE org = ? AND k = ?').bind(O, k).first();
        // 多人同時修改（rules.md §8）：_v＝開啟時的 updated_at，和目前不同代表別人剛改過，不可直接蓋掉
        if (body._v !== undefined && (Number(body._v) || 0) !== (cur?.updated_at || 0))
          throw new HttpError(409, `這家公司的資料剛被 ${cur?.updated_by || '其他人'} 修改過，請重新開啟後再編輯`);
        const status = body.status !== undefined ? str(body.status, 20) : (cur?.status || '');
        if (status && !(await db.prepare('SELECT 1 AS x FROM contact_statuses WHERE org = ? AND k = ?').bind(O, status.toLowerCase()).first()))
          throw new HttpError(400, `沒有「${status}」這個聯絡狀態，請先到「聯絡狀態管理」新增`);
        const note = body.note !== undefined ? str(body.note, 1000) : (cur?.note || '');
        const name = str(body.name, 200) || cur?.name || '';
        const now = Date.now(), statusAt = status !== (cur?.status || '') ? now : (cur?.status_at || 0);
        await db.prepare(`INSERT INTO companies (org, k, name, status, note, status_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT(org, k) DO UPDATE SET name = excluded.name, status = excluded.status, note = excluded.note, status_at = excluded.status_at,
          updated_at = excluded.updated_at, updated_by = excluded.updated_by`).bind(O, k, name, status, note, statusAt, now, email).run();
        await audit(db, email, 'company_update', name || k, { status, from: cur?.status || '' });
        return json({ company: await db.prepare('SELECT * FROM companies WHERE org = ? AND k = ?').bind(O, k).first() });
      }
    }

    // 圖片
    if (seg[0] === 'images') {
      if (method === 'GET' && seg[1] === 'stats') {
        needAdmin();
        const r = await idb.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) + COALESCE(SUM(length(thumb)), 0) AS bytes,
          SUM(CASE WHEN kind <> 'orig' AND thumb IS NULL THEN 1 ELSE 0 END) AS nothumb, SUM(CASE WHEN kind = 'orig' THEN 1 ELSE 0 END) AS origs FROM images`).first();
        return json({ count: r.n, bytes: r.bytes, noThumb: r.nothumb || 0, originals: r.origs || 0, separateDb: !!env.IMG });
      }
      // 還沒有縮圖的圖片（舊資料補縮圖用）
      if (method === 'GET' && seg[1] === 'missing-thumbs') {
        needEdit();
        const { results } = await idb.prepare("SELECT id FROM images WHERE thumb IS NULL AND kind <> 'orig' ORDER BY created_at DESC LIMIT 100").all();
        const left = await idb.prepare("SELECT COUNT(*) AS n FROM images WHERE thumb IS NULL AND kind <> 'orig'").first();
        return json({ ids: results.map(r => r.id), left: left.n });
      }
      // ?s=t 縮圖（沒有縮圖時給原本的圖）、?s=o 未裁切的原圖（沒有原圖時給原本的圖）、&dl=1 下載
      if (method === 'GET' && seg.length === 2) {
        if (!IMG_ID.test(seg[1])) throw new HttpError(404, '找不到圖片');
        const sz = url.searchParams.get('s');
        let r = await idb.prepare(sz === 't' ? 'SELECT mime, data, thumb, orig FROM images WHERE id = ?' : 'SELECT mime, data, orig FROM images WHERE id = ?').bind(seg[1]).first();
        if (!r) throw new HttpError(404, '找不到圖片');
        let bytes = r.data, mime = r.mime;
        if (sz === 't' && r.thumb) { bytes = r.thumb; mime = 'image/jpeg'; }
        if (sz === 'o' && r.orig) {
          const o = await idb.prepare('SELECT mime, data FROM images WHERE id = ?').bind(r.orig).first();
          if (o) { bytes = o.data; mime = o.mime; }
        }
        const h = { 'Content-Type': mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' };
        if (url.searchParams.get('dl') === '1') {
          h['Content-Disposition'] = `attachment; filename="card_${seg[1].slice(0, 10)}${sz === 'o' ? '_original' : ''}.${mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'}"`;
          h['Cache-Control'] = 'private, no-store';
        }
        return new Response(toBytes(bytes), { headers: h });
      }
      // 上傳圖片：維護人員，或有負責名片的人（換自己負責名片的照片）
      const needImg = async () => { if (!(O && !canEdit && await db.prepare('SELECT 1 AS x FROM cards WHERE org = ? AND deleted = 0 AND instr(data, ?) > 0 LIMIT 1')
        .bind(O, JSON.stringify({ owner: email }).slice(1, -1)).first())) needEdit(); };
      if (method === 'POST' && seg.length === 1) {
        await needImg();
        return json(await saveImage(idb, request, email, url), 201);
      }
      if (method === 'PUT' && seg.length === 3 && seg[2] === 'thumb') {
        await needImg();
        return json(await saveThumb(idb, request, seg[1]));
      }
    }

    // 名片圖片欄位（正面、背面、個人照片）
    if (seg[0] === 'cards' && seg.length === 3 && seg[2] === 'images' && method === 'PUT') {
      if (!O) throw new HttpError(403, NO_ORG);
      const id = seg[1], slot = String(body.slot || ''), image = String(body.image || '');
      if (!IMG_KEYS.includes(slot)) throw new HttpError(400, '圖片位置不正確');
      if (image && !(await imageExists(idb, image))) throw new HttpError(400, '圖片不存在，請重新上傳');
      const cur = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ? AND deleted = 0').bind(O, id).first();
      if (!cur) throw new HttpError(404, '名片不存在或已被刪除');
      const d = JSON.parse(cur.data), old = d[slot] || '';
      if (!canEdit && d.owner !== email) needEdit();
      if (image) d[slot] = image; else delete d[slot];
      const now = Math.max(Date.now(), cur.updated_at + 1);
      const res = await db.prepare('UPDATE cards SET data = ?, updated_at = ?, updated_by = ? WHERE org = ? AND id = ? AND updated_at = ?')
        .bind(JSON.stringify(d), now, email, O, id, cur.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '名片剛被其他人修改，請再試一次');
      if (old && old !== image) await dropImageIfUnused(db, idb, old);
      await audit(db, email, 'card_image', id, { slot, image });
      const r = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ?').bind(O, id).first();
      return json({ card: rowToCard(r) });
    }

    // 掃描暫存
    if (seg[0] === 'scan') {
      // 檢視者只能用自己「我的名片」的手機拍照批次：產生／查詢／中斷配對、讀取批次、捨棄載入過的暫存
      if (!canEdit) {
        let ok = false;
        if (seg[1] === 'pairs' && seg.length === 2 && method === 'POST') ok = !!(await myPhoneBatch(db, body.batch_id, email));
        else if (seg[1] === 'pairs' && seg.length === 3 && (method === 'GET' || method === 'DELETE')) ok = true;   // 只查得到自己產生的配對
        else if (seg[1] === 'batches' && seg.length === 3 && method === 'GET') ok = !!(await myPhoneBatch(db, seg[2], email));
        else if (seg[1] === 'items' && seg.length === 3 && method === 'DELETE') {
          const it = await db.prepare('SELECT batch_id FROM scan_items WHERE id = ?').bind(seg[2]).first();
          ok = !!(it && await myPhoneBatch(db, it.batch_id, email));
        }
        if (!ok) needEdit();
      }
      if (seg[1] === 'batches' && seg.length === 2 && method === 'GET') {
        // 可依批號、處理人員（Email／姓名／帳號）、日期（建立或處理日期，台灣時間）查詢
        const sp = url.searchParams, q = str(sp.get('q'), 40), person = str(sp.get('person'), 100);
        const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('from') || '') ? Date.parse(sp.get('from') + 'T00:00:00+08:00') : 0;
        const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('to') || '') ? Date.parse(sp.get('to') + 'T00:00:00+08:00') + 86400e3 : 0;
        const where = ['b.org = ?', '(b.private = 0 OR b.created_by = ?)'], args = [O, email];
        if (q) { where.push("b.id LIKE ? ESCAPE '\\'"); args.push('%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%'); }
        if (person) {
          where.push(`EXISTS (SELECT 1 FROM scan_people p LEFT JOIN users u ON u.email = p.email WHERE p.batch_id = b.id
            AND (instr(lower(p.email), lower(?)) > 0 OR instr(lower(COALESCE(u.display,'')), lower(?)) > 0 OR instr(lower(COALESCE(u.username,'')), lower(?)) > 0))`);
          args.push(person, person, person);
        }
        if (from || to) {
          where.push(`(b.created_at BETWEEN ? AND ? OR EXISTS (SELECT 1 FROM scan_people p WHERE p.batch_id = b.id AND p.last_at >= ? AND p.first_at < ?))`);
          args.push(from, to ? to - 1 : 9e15, from, to || 9e15);
        }
        const limit = where.length > 2 ? 500 : 200;
        const { results } = await db.prepare(`SELECT b.*, COUNT(i.id) AS total,
          SUM(CASE WHEN i.status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN i.status = 'saved' THEN 1 ELSE 0 END) AS saved
          FROM scan_batches b LEFT JOIN scan_items i ON i.batch_id = b.id AND i.status <> 'discarded'
          WHERE ${where.join(' AND ')}
          GROUP BY b.id ORDER BY b.created_at DESC LIMIT ${limit}`).bind(...args).all();
        const ids = results.map(b => b.id), people = {};
        if (ids.length) {
          const { results: pp } = await db.prepare(`SELECT p.batch_id, p.email, p.kind, p.n, p.first_at, p.last_at, COALESCE(u.display, '') AS display
            FROM scan_people p LEFT JOIN users u ON u.email = p.email WHERE p.batch_id IN (SELECT value FROM json_each(?)) ORDER BY p.first_at`).bind(JSON.stringify(ids)).all();
          for (const r of pp) (people[r.batch_id] ||= []).push({ email: r.email, display: r.display, kind: r.kind, n: r.n, first_at: r.first_at, last_at: r.last_at });
        }
        return json({ batches: results.map(b => {
          const ps = people[b.id] || [];
          return { ...b, pending: b.pending || 0, saved: b.saved || 0, people: ps, last_at: ps.reduce((m, p) => Math.max(m, p.last_at), b.created_at) };
        }) });
      }
      // 手機配對：產生連結／查看手機是否已連線／停用
      if (seg[1] === 'pairs' && seg.length === 2 && method === 'POST') {
        const b = await db.prepare('SELECT * FROM scan_batches WHERE id = ?').bind(str(body.batch_id, 100)).first();
        if (!batchVisible(b, email, O)) throw new HttpError(404, '找不到此批號');
        // 同一人同一批次只留一條有效連結
        await db.prepare('UPDATE scan_pairs SET revoked = 1 WHERE email = ? AND batch_id = ? AND revoked = 0').bind(email, b.id).run();
        await db.prepare('DELETE FROM scan_pairs WHERE expires_at < ?').bind(Date.now() - 86400e3).run();
        const token = randomToken(24), id = randId(), now = Date.now();
        await db.prepare('INSERT INTO scan_pairs (id, token_hash, batch_id, email, created_at, expires_at) VALUES (?,?,?,?,?,?)')
          .bind(id, await sha256hex(token), b.id, email, now, now + PAIR_MS).run();
        await audit(db, email, 'scan_pair', b.id);
        return json({ id, token, batch_id: b.id, expires_at: now + PAIR_MS }, 201);
      }
      if (seg[1] === 'pairs' && seg.length === 3) {
        const p = await db.prepare('SELECT * FROM scan_pairs WHERE id = ? AND email = ?').bind(seg[2], email).first();
        if (!p) throw new HttpError(404, '找不到此配對');
        if (method === 'GET') return json({ id: p.id, batch_id: p.batch_id, last_seen: p.last_seen, n: p.n, expires_at: p.expires_at,
          active: !p.revoked && p.expires_at > Date.now(), phone: p.ua });
        if (method === 'DELETE') { await db.prepare('UPDATE scan_pairs SET revoked = 1 WHERE id = ?').bind(p.id).run(); return json({ ok: true }); }
      }
      if (seg[1] === 'next-batch-id' && method === 'GET') return json({ id: await nextBatchId(db) });
      if (seg[1] === 'batches' && seg.length === 2 && method === 'POST') {
        const note = str(body.note, 200), now = Date.now(), priv = body.private ? 1 : 0;
        let id = str(body.id, 100);
        if (id) {
          const e = batchIdError(id); if (e) throw new HttpError(400, e);
          const ins = await db.prepare('INSERT INTO scan_batches (id, created_at, created_by, note, private, org) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id')
            .bind(id, now, email, note, priv, O).first();
          if (!ins) throw new HttpError(409, `批號「${id}」已經存在，請換一個`);
        } else {
          for (let tries = 0; tries < 5; tries++) {
            id = await nextBatchId(db);
            const ins = await db.prepare('INSERT INTO scan_batches (id, created_at, created_by, note, private, org) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id')
              .bind(id, now, email, note, priv, O).first();
            if (ins) break;
            id = '';
          }
          if (!id) throw new HttpError(409, '建立批號失敗，請再試一次');
        }
        await track(db, id, email, 'create');
        await audit(db, email, 'scan_batch_create', id);
        return json({ batch: { id, created_at: now, created_by: email, note, private: priv, org: O, total: 0, pending: 0, saved: 0 } }, 201);
      }
      if (seg[1] === 'batches' && seg.length === 3 && method === 'PUT') {
        // 修改批號（連同暫存名片、處理人員紀錄一起改）與備註
        const old = await db.prepare('SELECT * FROM scan_batches WHERE id = ?').bind(seg[2]).first();
        if (!batchVisible(old, email, O)) throw new HttpError(404, '找不到此批號');
        const id = body.id !== undefined ? str(body.id, 100) : old.id;
        const note = body.note !== undefined ? str(body.note, 200) : old.note;
        if (id !== old.id) {
          const e = batchIdError(id); if (e) throw new HttpError(400, e);
          if (await db.prepare('SELECT 1 AS x FROM scan_batches WHERE id = ?').bind(id).first()) throw new HttpError(409, `批號「${id}」已經存在，請換一個`);
          await db.batch([
            db.prepare('UPDATE scan_batches SET id = ?, note = ? WHERE id = ?').bind(id, note, old.id),
            db.prepare('UPDATE scan_items SET batch_id = ? WHERE batch_id = ?').bind(id, old.id),
            db.prepare('UPDATE scan_people SET batch_id = ? WHERE batch_id = ?').bind(id, old.id),
            db.prepare('UPDATE scan_pairs SET batch_id = ? WHERE batch_id = ?').bind(id, old.id),
            trackStmt(db, id, email, 'rename'),
          ]);
          await audit(db, email, 'scan_batch_rename', id, { from: old.id, to: id });
        } else if (note !== old.note) {
          await db.prepare('UPDATE scan_batches SET note = ? WHERE id = ?').bind(note, id).run();
        }
        return json({ batch: { ...old, id, note } });
      }
      if (seg[1] === 'batches' && seg.length === 3 && method === 'GET') {
        const batch = await db.prepare('SELECT * FROM scan_batches WHERE id = ?').bind(seg[2]).first();
        if (!batchVisible(batch, email, O)) throw new HttpError(404, '找不到此批號');
        const { results } = await db.prepare("SELECT * FROM scan_items WHERE batch_id = ? AND status <> 'discarded' ORDER BY seq").bind(seg[2]).all();
        return json({ batch, items: results.map(itemOut) });
      }
      // 清空暫存（歷史資料頁）：未存檔的暫存名片捨棄、刪除沒人用的圖片；整批都沒存過任何名片時連批次一起刪除。
      // D1 每次請求的查詢數有上限（免費方案 50 次），一次只處理 3 張，回傳 left，前端重複呼叫到 left = 0。
      if (seg[1] === 'batches' && seg.length === 4 && seg[3] === 'clear' && method === 'POST') {
        const b = await db.prepare('SELECT * FROM scan_batches WHERE id = ?').bind(seg[2]).first();
        if (!batchVisible(b, email, O)) throw new HttpError(404, '找不到此批號');
        const { results: items } = await db.prepare("SELECT id, front, back FROM scan_items WHERE batch_id = ? AND status = 'pending' ORDER BY seq LIMIT 3").bind(b.id).all();
        const now = Date.now();
        if (items.length) await db.prepare("UPDATE scan_items SET status = 'discarded', updated_at = ?, updated_by = ? WHERE id IN (SELECT value FROM json_each(?))")
          .bind(now, email, JSON.stringify(items.map(i => i.id))).run();
        for (const it of items) for (const im of [it.front, it.back]) if (im) await dropImageIfUnused(db, idb, im);
        const c = await db.prepare("SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status = 'saved' THEN 1 ELSE 0 END) AS saved FROM scan_items WHERE batch_id = ?").bind(b.id).first();
        const left = c.pending || 0;
        let removed = false;
        if (!left) {
          removed = !c.saved;
          if (removed) await db.batch([
            db.prepare('DELETE FROM scan_items WHERE batch_id = ?').bind(b.id),
            db.prepare('DELETE FROM scan_people WHERE batch_id = ?').bind(b.id),
            db.prepare('DELETE FROM scan_pairs WHERE batch_id = ?').bind(b.id),
            db.prepare('DELETE FROM scan_batches WHERE id = ?').bind(b.id),
          ]);
          await audit(db, email, 'scan_batch_clear', b.id, { batchRemoved: removed });
        }
        return json({ ok: true, discarded: items.length, left, batchRemoved: removed });
      }
      if (seg[1] === 'batches' && seg.length === 4 && seg[3] === 'items' && method === 'POST') {
        return json({ item: await addScanItem(db, idb, seg[2], body, email, O) }, 201);
      }
      if (seg[1] === 'items' && seg.length >= 3) {
        const cur = await db.prepare('SELECT * FROM scan_items WHERE id = ?').bind(seg[2]).first();
        if (!cur || cur.status === 'discarded') throw new HttpError(404, '找不到此暫存名片');
        const cb = await db.prepare('SELECT * FROM scan_batches WHERE id = ?').bind(cur.batch_id).first();
        if (!batchVisible(cb, email, O)) throw new HttpError(404, '找不到此暫存名片');
        if (cur.status === 'saved' && method !== 'GET') throw new HttpError(409, `這張名片已存檔為客戶 ${cur.card_id}`);
        if (method === 'PUT' && seg.length === 3) {
          // data：使用者修改的欄位；guess：辨識結果，只填入目前空白的欄位（背景辨識不會蓋掉已手動修改的內容）
          const data = JSON.parse(cur.data || '{}');
          if (body.data && typeof body.data === 'object') {
            if (body._v && Number(body._v) !== cur.updated_at) throw new HttpError(409, '這張暫存名片剛被其他人修改，請重新開啟');
            Object.assign(data, pickFields(body.data));
          }
          if (body.guess && typeof body.guess === 'object') {
            const g = pickFields(body.guess);
            for (const k of Object.keys(g)) if (!data[k] && g[k]) data[k] = g[k];
          }
          let front = cur.front, back = cur.back;
          for (const side of ['front', 'back']) {
            if (body[side] === undefined) continue;
            const v = String(body[side] || '');
            if (side === 'front' && !v) throw new HttpError(400, '正面圖片不能移除');
            if (v && !(await imageExists(idb, v))) throw new HttpError(400, '圖片不存在，請重新上傳');
            if (side === 'front') front = v; else back = v;
          }
          const ocr = body.ocr !== undefined ? JSON.stringify(body.ocr) : cur.ocr;
          if (ocr.length > 40000) throw new HttpError(400, '辨識文字太長');
          const now = Math.max(Date.now(), cur.updated_at + 1);
          await db.prepare('UPDATE scan_items SET data = ?, ocr = ?, front = ?, back = ?, updated_at = ?, updated_by = ? WHERE id = ?')
            .bind(JSON.stringify(data), ocr, front, back, now, email, cur.id).run();
          if (body.data || body.front !== undefined || body.back !== undefined) await track(db, cur.batch_id, email, 'edit');
          for (const [o, n] of [[cur.front, front], [cur.back, back]]) if (o && o !== n) await dropImageIfUnused(db, idb, o);
          return json({ item: itemOut(await db.prepare('SELECT * FROM scan_items WHERE id = ?').bind(cur.id).first()) });
        }
        if (method === 'DELETE' && seg.length === 3) {
          await db.prepare("UPDATE scan_items SET status = 'discarded', updated_at = ?, updated_by = ? WHERE id = ?").bind(Date.now(), email, cur.id).run();
          for (const im of [cur.front, cur.back]) if (im) await dropImageIfUnused(db, idb, im);
          await track(db, cur.batch_id, email, 'discard');
          await audit(db, email, 'scan_item_discard', `${cur.batch_id}#${cur.seq}`);
          return json({ ok: true });
        }
        if (method === 'POST' && seg.length === 4 && seg[3] === 'save') {
          // 存檔：建立正式客戶名片，名片正反面圖片一併帶過去
          const d = cleanCard(body.data || {});
          for (const k of SYS_KEYS) delete d[k];
          if (!d.id) d.id = await nextId(db, O);
          if (!d.created) d.created = taipeiDay().replace(/-/g, '');
          const err = validateCard(d); if (err) throw new HttpError(400, err);
          if (!d.company && !d.name && !d.ename) throw new HttpError(400, '公司、中文姓名、英文名至少填一項');
          const ex = await db.prepare('SELECT deleted FROM cards WHERE org = ? AND id = ?').bind(O, d.id).first();
          if (ex && !ex.deleted) throw new HttpError(409, '名片編號已存在');
          if (cur.front) d.img_front = cur.front;
          if (cur.back) d.img_back = cur.back;
          const claim = await db.prepare("UPDATE scan_items SET status = 'saved', card_id = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ? AND status = 'pending'")
            .bind(d.id, JSON.stringify(pickFields(d)), Date.now(), email, cur.id).run();
          if (!claim.meta.changes) throw new HttpError(409, '這張暫存名片剛被其他人存檔或捨棄');
          try { await upsertMany(db, [d], email, O); }
          catch (e) { await db.prepare("UPDATE scan_items SET status = 'pending', card_id = '' WHERE id = ?").bind(cur.id).run(); throw e; }
          await track(db, cur.batch_id, email, 'save');
          await audit(db, email, 'card_create', d.id, { ...d, from: `${cur.batch_id}#${cur.seq}` });
          const r = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ?').bind(O, d.id).first();
          return json({ card: rowToCard(r) }, 201);
        }
        if (method === 'POST' && seg.length === 4 && seg[3] === 'merge') {
          // 合併到已有的客戶名片：data＝使用者確認後的完整欄位；img：replace＝以這張影像取代，否則只補上原本沒有的影像
          const ex = await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ? AND deleted = 0').bind(O, str(body.card_id, 40)).first();
          if (!ex) throw new HttpError(404, '要合併的名片不存在或已被刪除');
          if (body._v && Number(body._v) !== ex.updated_at) throw new HttpError(409, `名片 ${ex.id} 剛被 ${ex.updated_by} 修改過，請重新整理後再合併`);
          const old = JSON.parse(ex.data);
          const d = keepImages(cleanCard({ ...(body.data || {}), id: ex.id }), old);
          const err = validateCard(d); if (err) throw new HttpError(400, err);
          const replace = body.img === 'replace', dropped = [];
          for (const [k, v] of [['img_front', cur.front], ['img_back', cur.back]]) {
            if (!v || (d[k] && !replace)) continue;
            if (d[k] && d[k] !== v) dropped.push(d[k]);
            d[k] = v;
          }
          const claim = await db.prepare("UPDATE scan_items SET status = 'saved', card_id = ?, data = ?, updated_at = ?, updated_by = ? WHERE id = ? AND status = 'pending'")
            .bind(ex.id, JSON.stringify(pickFields(d)), Date.now(), email, cur.id).run();
          if (!claim.meta.changes) throw new HttpError(409, '這張暫存名片剛被其他人存檔或捨棄');
          const now = Math.max(Date.now(), ex.updated_at + 1);
          const res = await db.prepare('UPDATE cards SET data = ?, updated_at = ?, updated_by = ? WHERE org = ? AND id = ? AND updated_at = ?').bind(JSON.stringify(d), now, email, O, ex.id, ex.updated_at).run();
          if (!res.meta.changes) { await db.prepare("UPDATE scan_items SET status = 'pending', card_id = '' WHERE id = ?").bind(cur.id).run(); throw new HttpError(409, '名片剛被其他人修改，請重新整理'); }
          for (const im of dropped) await dropImageIfUnused(db, idb, im);
          await track(db, cur.batch_id, email, 'save');
          await audit(db, email, 'card_merge', ex.id, { ...d, from: `${cur.batch_id}#${cur.seq}` });
          return json({ card: rowToCard(await db.prepare('SELECT * FROM cards WHERE org = ? AND id = ?').bind(O, ex.id).first()) });
        }
      }
    }

    // 帳號管理（管理員）
    if (seg[0] === 'users') {
      needAdmin();
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT u.*, m.org_id AS m_org FROM users u LEFT JOIN org_members m ON m.email = u.email AND m.deleted = 0 ORDER BY (u.status = \'pending\') DESC, u.applied_at DESC').all();
        const { results: pr } = await db.prepare("SELECT r.*, u.username, u.display, u.company, u.phone, u.status FROM pw_requests r JOIN users u ON u.email = r.email WHERE r.state = 'pending' ORDER BY r.at").all();
        const ids = {};
        for (const i of (await db.prepare('SELECT email, provider FROM user_identities ORDER BY provider').all()).results) (ids[i.email] ||= []).push(i.provider);
        return json({ users: results.map(u => ({ ...publicUser(u), logins: ids[u.email] || [], org_id: u.m_org || '', want_org: u.want_org })), def_org: DEF_ORG, pw_requests: pr.map(r => ({ email: r.email, username: r.username, display: r.display, company: r.company, phone: r.phone, status: r.status,
          at: r.at, contact: r.contact, note: r.note, n: r.n })) });
      }
      // 批次更改公司（v1.25.0）
      if (method === 'POST' && seg.length === 2 && seg[1] === 'move-org') return json(await moveMembers(db, body.emails, str(body.org_id, 40), email));
      // 忘記密碼申請：不處理（例如聯絡本人後確認不是他申請的）
      if (method === 'POST' && seg.length === 3 && seg[2] === 'dismiss-forgot') {
        const target = seg[1].toLowerCase();
        const res = await db.prepare("UPDATE pw_requests SET state = 'dismissed', done_at = ?, done_by = ? WHERE email = ? AND state = 'pending'").bind(Date.now(), email, target).run();
        if (!res.meta.changes) throw new HttpError(404, '這筆申請已經處理過了');
        await audit(db, email, 'password_forgot_dismiss', target);
        return json({ ok: true });
      }
      if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
        const target = seg[1].toLowerCase();
        const u = await db.prepare('SELECT * FROM users WHERE email = ?').bind(target).first();
        if (!u) throw new HttpError(404, '找不到此帳號');
        const admins = (await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'approved'").first()).n;
        const isActiveAdmin = u.role === 'admin' && u.status === 'approved';
        if (method === 'DELETE') {
          if (target === email) throw new HttpError(400, '不能刪除自己');
          if (isActiveAdmin && admins <= 1) throw new HttpError(400, '至少需保留一位管理員');
          await db.batch([db.prepare('DELETE FROM users WHERE email = ?').bind(target), db.prepare('DELETE FROM sessions WHERE email = ?').bind(target),
            db.prepare('DELETE FROM pw_requests WHERE email = ?').bind(target), db.prepare('DELETE FROM user_identities WHERE email = ?').bind(target)]);
          await audit(db, email, 'user_delete', target);
          return json({ ok: true });
        }
        const nr = body.role ?? u.role, ns = body.status ?? u.status;
        if (!ROLES.includes(nr)) throw new HttpError(400, '角色不正確');
        if (!STATUSES.includes(ns)) throw new HttpError(400, '狀態不正確');
        if (isActiveAdmin && !(nr === 'admin' && ns === 'approved') && admins <= 1) throw new HttpError(400, '至少需保留一位管理員');
        if (target === email && ns !== 'approved') throw new HttpError(400, '不能停用自己');
        const display = body.display !== undefined ? str(body.display, 50) : u.display;
        const note = body.review_note !== undefined ? str(body.review_note, 300) : u.review_note;
        let username = u.username;
        if (body.username !== undefined && String(body.username).trim() !== u.username) {
          username = String(body.username).trim();
          if (username) { const e = usernameError(username); if (e) throw new HttpError(400, e); }
          if (username && await usernameTaken(db, username, target)) throw new HttpError(409, '這個帳號名稱已經有人使用');
        }
        const reviewed = ns !== u.status;
        const okOrg = async id => !!id && !!(await db.prepare('SELECT 1 AS x FROM orgs WHERE id = ? AND deleted = 0').bind(id).first());
        const pick = str(body.org_id, 40);
        if (pick && !(await okOrg(pick))) throw new HttpError(400, '選擇的公司不存在');
        const joinTo = pick || (await okOrg(u.want_org) ? u.want_org : DEF_ORG);
        await db.prepare('UPDATE users SET role = ?, status = ?, display = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?, username = ? WHERE email = ?')
          .bind(nr, ns, display, note, reviewed ? email : u.reviewed_by, reviewed ? Date.now() : u.reviewed_at, username, target).run();
        if (ns !== 'approved') await db.prepare('DELETE FROM sessions WHERE email = ?').bind(target).run();
        // 角色改成編輯者／檢視者：同步所屬企業的客戶名片維護人員（之後可由公司名片管理員在「企業資料」調整）
        // 核准時還沒加入任何企業 → 加入核准者指定的公司（org_id）；沒指定＝申請時選的公司；都沒有＝預設公司（v1.25.0，rules.md §18）
        const newly = ns === 'approved' && u.status !== 'approved';
        if (newly) await addMember(db, joinTo, target, display, 'added', email);
        if ((nr !== u.role || newly) && (nr === 'editor' || u.role === 'editor')) await setMaintainer(db, target, nr === 'editor', email);
        const action = reviewed ? ({ approved: 'user_approve', rejected: 'user_reject', disabled: 'user_disable', pending: 'user_reset' }[ns]) : 'user_update';
        await audit(db, email, action, target, { role: nr, status: ns, note });
        return json({ ok: true });
      }
      if (method === 'POST' && seg.length === 3 && seg[2] === 'unlink') {
        const u = await db.prepare('SELECT * FROM users WHERE email = ?').bind(seg[1].toLowerCase()).first();
        if (!u) throw new HttpError(404, '找不到此帳號');
        await unlinkIdentity(db, email, u, body.provider);
        return json({ ok: true });
      }
      if (method === 'POST' && seg.length === 3 && seg[2] === 'reset-password') {
        // 管理員重設密碼：產生一次性臨時密碼，對方登入後必須自己改
        const target = seg[1].toLowerCase();
        const u = await db.prepare('SELECT * FROM users WHERE email = ?').bind(target).first();
        if (!u) throw new HttpError(404, '找不到此帳號');
        if (!u.username) throw new HttpError(400, '請先幫這個帳號設定帳號名稱');
        const temp = tempPassword(), h = await hashPassword(temp);
        await db.batch([
          db.prepare('UPDATE users SET pw_hash = ?, pw_salt = ?, pw_iter = ?, must_change = 1, fail_count = 0, locked_until = 0 WHERE email = ?').bind(h.hash, h.salt, h.iter, target),
          db.prepare("UPDATE pw_requests SET state = 'done', done_at = ?, done_by = ? WHERE email = ? AND state = 'pending'").bind(Date.now(), email, target),
          db.prepare('DELETE FROM sessions WHERE email = ?').bind(target)]);
        await audit(db, email, 'password_reset', target);
        return json({ ok: true, username: u.username, temp });
      }
      if (method === 'POST' && seg.length === 1) {
        // 管理員直接加人（v1.22.0：加入系統管理員自己的企業；角色是編輯者時同時成為客戶名片維護人員）（預先核准）。有填帳號名稱時產生臨時密碼，對方第一次登入後改成自己的密碼
        const target = str(body.email, 200).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) throw new HttpError(400, 'Email 格式不正確');
        if (!ROLES.includes(body.role)) throw new HttpError(400, '角色不正確');
        if (body.org_id && !(await db.prepare('SELECT 1 AS x FROM orgs WHERE id = ? AND deleted = 0').bind(str(body.org_id, 40)).first())) throw new HttpError(400, '選擇的公司不存在');
        const ex = await db.prepare('SELECT email FROM users WHERE email = ?').bind(target).first();
        if (ex) throw new HttpError(409, '此 Email 已存在');
        const username = String(body.username || '').trim();
        let temp = '', h = { hash: '', salt: '', iter: 0 };
        if (username) {
          const e = usernameError(username); if (e) throw new HttpError(400, e);
          if (await usernameTaken(db, username, target)) throw new HttpError(409, '這個帳號名稱已經有人使用');
          temp = tempPassword(); h = await hashPassword(temp);
        }
        await db.prepare(`INSERT INTO users (email, display, role, status, applied_at, reviewed_by, reviewed_at, username, pw_hash, pw_salt, pw_iter, must_change)
          VALUES (?,?,?,'approved',?,?,?,?,?,?,?,?)`)
          .bind(target, str(body.display, 50), body.role, Date.now(), email, Date.now(), username, h.hash, h.salt, h.iter, username ? 1 : 0).run();
        const addTo = str(body.org_id, 40) || O || DEF_ORG;
        {
          await addMember(db, addTo, target, str(body.display, 50), 'added', email);
          if (body.role === 'editor') await setMaintainer(db, target, true, email);
        }
        await audit(db, email, 'user_add', target, { role: body.role, username, org: addTo });
        return json({ ok: true, username, temp }, 201);
      }
    }

    // 備份（管理員）
    // 備份（v1.22.0 起依企業分開：公司名片管理員與系統管理員，只看得到、還原得了自己企業的備份）
    if (seg[0] === 'backups') {
      needCardAdmin();
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT id, kind, day, created_at, created_by, count FROM backups WHERE org = ? ORDER BY created_at DESC').bind(O).all();
        return json({ backups: results });
      }
      if (method === 'POST' && seg.length === 1) {
        const b = await makeBackup(db, 'manual', email, O);
        await audit(db, email, 'backup_create', b.id);
        return json({ ok: true, ...b }, 201);
      }
      if (method === 'GET' && seg.length === 2) {
        const { meta, cards } = await readBackup(db, Number(seg[1]), O);
        await audit(db, email, 'backup_download', meta.id);
        return json({ backup: { id: meta.id, kind: meta.kind, day: meta.day, created_at: meta.created_at, count: meta.count }, cards });
      }
      if (method === 'POST' && seg.length === 3 && seg[2] === 'restore') {
        const { meta, cards } = await readBackup(db, Number(seg[1]), O);
        const pre = await makeBackup(db, 'pre-restore', email, O);
        const now = Date.now();
        await db.prepare('UPDATE cards SET deleted = 1, updated_at = ?, updated_by = ? WHERE org = ? AND deleted = 0').bind(now, email, O).run();
        await upsertMany(db, cards.map(cleanCard).filter(d => d.id), email, O);
        await audit(db, email, 'backup_restore', meta.id, { count: cards.length, preRestoreBackup: pre?.id });
        return json({ ok: true, count: cards.length, preRestoreBackup: pre?.id });
      }
    }

    // AI 名片欄位辨識（只用免費額度；用完或失敗回 503，前端改用本機辨識）
    if (seg[0] === 'ai') {
      if (method === 'GET' && seg[1] === 'status') return json(await aiStatus(db, env));
      if (method === 'PUT' && seg[1] === 'settings') {
        needAdmin();
        const v = await setPaidSettings(db, body);
        await audit(db, email, 'ai_settings', '', v);
        return json(await aiStatus(db, env));
      }
      // 我的名片的掃描（?mine=1）任何角色都可以用；其餘辨識需要編輯權限
      if (!(method === 'POST' && seg[1] === 'read' && url.searchParams.get('mine') === '1')) needEdit();
      try {
        if (method === 'POST' && seg[1] === 'read' && seg.length === 2) {
          // 直接送一張圖片（新增客戶頁），不存檔
          const { mime, buf } = await readImageBody(request);
          const r = await aiReadCard(db, env, buf, mime);
          return json({ fields: r.fields, lines: r.lines, model: r.model, provider: r.provider });
        }
        if (method === 'POST' && seg[1] === 'images' && seg.length === 2) {
          // 已上傳的正反面（掃描暫存）
          const sides = {};
          for (const k of ['front', 'back']) {
            const id = String(body[k] || '');
            if (!id) continue;
            if (!IMG_ID.test(id)) throw new HttpError(400, '圖片不存在');
            const im = await idb.prepare('SELECT mime, data FROM images WHERE id = ?').bind(id).first();
            if (!im) throw new HttpError(400, '圖片不存在');
            sides[k] = await aiReadCard(db, env, toBytes(im.data), im.mime);
          }
          if (!sides.front && !sides.back) throw new HttpError(400, '請提供圖片');
          const m = mergeSides(sides.front, sides.back);
          const used = sides.front || sides.back;
          return json({ ...m, model: used.model, provider: used.provider });
        }
      } catch (e) {
        if (e instanceof AiUnavailable) return json({ error: e.message, code: e.code }, 503);
        throw e;
      }
    }

    // 清空資料庫（管理員）：名片、標籤（在名片裡）、掃描暫存批次與處理人員；可選擇一併刪除全部圖片。
    // 帳號、備份、操作紀錄保留。清空前一定先自動備份（kind = pre-wipe），之後可從「備份」還原名片。
    if (seg[0] === 'wipe') {
      needAdmin();
      if (!O) throw new HttpError(403, NO_ORG);
      const counts = async () => {
        const c = await db.prepare(`SELECT (SELECT COUNT(*) FROM cards WHERE org = ?1 AND deleted = 0) AS cards, (SELECT COUNT(*) FROM scan_batches WHERE org = ?1 AND NOT (private = 1 AND note = ?2)) AS batches,
          (SELECT COUNT(*) FROM scan_items WHERE batch_id IN (SELECT id FROM scan_batches WHERE org = ?1 AND NOT (private = 1 AND note = ?2))) AS items`).bind(O, MC_PHONE_NOTE).first();
        const imgs = await orgImages();
        return { cards: c.cards, batches: c.batches, items: c.items, images: imgs.length, org: scope.name };
      };
      // 這家企業的客戶名片（含已刪除、可從備份還原者）與掃描暫存用到的圖片；別家企業或「我的名片」也用到的不算
      const orgImages = async () => {
        const ids = new Set();
        for (const r of (await db.prepare('SELECT data FROM cards WHERE org = ?').bind(O).all()).results) {
          try { const d = JSON.parse(r.data); for (const k of IMG_KEYS) if (d[k]) ids.add(d[k]); } catch {}
        }
        for (const r of (await db.prepare('SELECT front, back FROM scan_items WHERE batch_id IN (SELECT id FROM scan_batches WHERE org = ?)').bind(O).all()).results)
          for (const v of [r.front, r.back]) if (v) ids.add(v);
        for (const r of (await db.prepare('SELECT data FROM cards WHERE org <> ?').bind(O).all()).results) {
          try { const d = JSON.parse(r.data); for (const k of IMG_KEYS) ids.delete(d[k]); } catch {}
        }
        for (const r of (await db.prepare('SELECT data FROM my_cards').all()).results) {
          try { const d = JSON.parse(r.data); for (const k of ['photo', 'img_front', 'img_back']) ids.delete(d[k]); } catch {}
        }
        return [...ids].filter(Boolean);
      };
      if (method === 'GET' && seg.length === 1) return json(await counts());
      if (method === 'POST' && seg.length === 1) {
        if (String(body.confirm || '').trim() !== WIPE_PHRASE) throw new HttpError(400, `請輸入「${WIPE_PHRASE}」確認`);
        const before = await counts();
        const images = !!body.images, imgIds = images ? await orgImages() : [];
        const pre = await makeBackup(db, 'pre-wipe', email, O);
        const now = Date.now(), inOrg = '(SELECT id FROM scan_batches WHERE org = ?)';
        // 只清自己企業的客戶資料（別家企業的資料完全不動）；「我的名片」手機拍照批次是個人的，也保留
        await db.batch([
          db.prepare('UPDATE cards SET deleted = 1, updated_at = ?, updated_by = ? WHERE org = ? AND deleted = 0').bind(now, email, O),
          db.prepare(`DELETE FROM scan_items WHERE batch_id IN ${inOrg}`).bind(O),
          db.prepare(`DELETE FROM scan_people WHERE batch_id IN ${inOrg}`).bind(O),
          db.prepare(`DELETE FROM scan_pairs WHERE batch_id IN ${inOrg}`).bind(O),
          db.prepare('DELETE FROM scan_batches WHERE org = ? AND NOT (private = 1 AND note = ?)').bind(O, MC_PHONE_NOTE),
        ]);
        // 一併刪除圖片：只刪這家企業的客戶名片與暫存用到的（企業 logo、我的名片、別家企業的圖片保留），原圖一起刪
        if (imgIds.length) {
          const j = JSON.stringify(imgIds);
          await idb.prepare("DELETE FROM images WHERE kind = 'orig' AND id IN (SELECT orig FROM images WHERE id IN (SELECT value FROM json_each(?)))").bind(j).run();
          await idb.prepare("DELETE FROM images WHERE kind <> 'logo' AND id IN (SELECT value FROM json_each(?))").bind(j).run();
        }
        await audit(db, email, 'db_wipe', '', { ...before, images, preWipeBackup: pre?.id });
        return json({ ok: true, ...before, imagesDeleted: images, preWipeBackup: pre?.id });
      }
    }

    if (seg[0] === 'audit' && method === 'GET') {
      needAdmin();
      const { results } = await db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300').all();
      return json({ logs: results });
    }

    throw new HttpError(404, '找不到此功能');
  } catch (e) {
    if (e instanceof HttpError) return json(e.code ? { error: e.message, code: e.code } : { error: e.message }, e.status);
    console.error(e);
    return json({ error: '伺服器錯誤：' + (e && e.message || e) }, 500);
  }
}

// 對名片加上／移除標籤，回傳有變動的張數
async function retagRows(db, email, rows, add, remove) {
  const now = Date.now(), changed = [];
  for (const r of rows) {
    const d = JSON.parse(r.data), before = d.tags || '';
    const kept = tagList(before).filter(t => !remove.has(t.toLowerCase()));
    d.tags = normTags([...kept, ...add].join(','));
    if (d.tags !== before) changed.push(db.prepare('UPDATE cards SET data = ?, updated_at = ?, updated_by = ? WHERE org = ? AND id = ?').bind(JSON.stringify(d), Math.max(now, r.updated_at + 1), email, r.org, r.id));
  }
  for (let i = 0; i < changed.length; i += 100) await db.batch(changed.slice(i, i + 100));
  return changed.length;
}
// 標籤改名（改成已有的標籤＝合併）；to 空白＝從所有名片移除。標籤定義表一併更新
async function renameTag(db, email, fromRaw, toRaw, O) {
  const from = normTags(fromRaw), to = normTags(toRaw);
  if (!from || from.includes(',')) throw new HttpError(400, '請指定一個要修改的標籤');
  if (to.includes(',')) throw new HttpError(400, '新名稱只能是一個標籤');
  const rows = (await db.prepare('SELECT * FROM cards WHERE org = ? AND deleted = 0 AND instr(lower(data), ?) > 0').bind(O, JSON.stringify(from.toLowerCase()).slice(1, -1)).all()).results
    .filter(r => tagList(JSON.parse(r.data).tags).some(t => t.toLowerCase() === from.toLowerCase()));
  const n = await retagRows(db, email, rows, to ? tagList(to) : [], new Set([from.toLowerCase()]));
  const def = await db.prepare('SELECT * FROM tag_defs WHERE org = ? AND k = ?').bind(O, from.toLowerCase()).first();
  if (def) {
    if (!to) await db.prepare('DELETE FROM tag_defs WHERE org = ? AND k = ?').bind(O, def.k).run();
    else if (to.toLowerCase() === def.k) await db.prepare('UPDATE tag_defs SET name = ? WHERE org = ? AND k = ?').bind(to, O, def.k).run();
    else {
      const tgt = await db.prepare('SELECT * FROM tag_defs WHERE org = ? AND k = ?').bind(O, to.toLowerCase()).first();
      await db.batch([
        tgt ? db.prepare('UPDATE tag_defs SET note = ? WHERE org = ? AND k = ?').bind(tgt.note || def.note, O, tgt.k)
          : db.prepare('INSERT INTO tag_defs (org, k, name, note, created_at, created_by) VALUES (?,?,?,?,?,?)').bind(O, to.toLowerCase(), to, def.note, def.created_at, def.created_by),
        db.prepare('DELETE FROM tag_defs WHERE org = ? AND k = ?').bind(O, def.k)]);
    }
  }
  await audit(db, email, to ? 'tag_rename' : 'tag_delete', to ? `${from} → ${to}` : from, { count: n });
  return n;
}
function itemOut(r) {
  let data = {}, ocr = null;
  try { data = JSON.parse(r.data || '{}'); } catch {}
  try { ocr = r.ocr ? JSON.parse(r.ocr) : null; } catch {}
  return { id: r.id, batch_id: r.batch_id, seq: r.seq, front: r.front, back: r.back, data, ocr, status: r.status,
    card_id: r.card_id, created_at: r.created_at, _v: r.updated_at, _by: r.updated_by };
}
function pickFields(o) {
  const d = {};
  for (const k of CARD_KEYS) if (o[k] !== undefined) d[k] = str(o[k], k === 'note' ? 4000 : 500);
  for (const k of ROLE_KEYS) if (d[k] !== undefined) d[k] = d[k] ? 'V' : '';
  if (d.tags !== undefined) d.tags = normTags(o.tags);
  return d;
}
export const toBytes = v => v instanceof ArrayBuffer ? new Uint8Array(v) : ArrayBuffer.isView(v) ? v : Uint8Array.from(v || []);
function sniffOk(b, mime) {
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (mime === 'image/png') return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  if (mime === 'image/webp') return String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP';
  return false;
}
async function imageExists(idb, id) {
  return IMG_ID.test(id) && !!(await idb.prepare("SELECT 1 AS x FROM images WHERE id = ? AND kind <> 'orig'").bind(id).first());
}
// 圖片不再被任何名片（含已刪除、可從備份還原者）或待處理暫存引用時才真正刪除
async function dropImageIfUnused(db, idb, id) {
  if (!IMG_ID.test(id)) return;
  const inCard = await db.prepare('SELECT 1 AS x FROM cards WHERE data LIKE ? LIMIT 1').bind('%"' + id + '"%').first();
  if (inCard) return;
  if (await db.prepare('SELECT 1 AS x FROM my_cards WHERE data LIKE ? LIMIT 1').bind('%"' + id + '"%').first()) return;
  const inScan = await db.prepare("SELECT 1 AS x FROM scan_items WHERE (front = ? OR back = ?) AND status = 'pending' LIMIT 1").bind(id, id).first();
  if (inScan) return;
  const { results } = await db.prepare('SELECT data FROM backup_chunks WHERE instr(data, ?) > 0 LIMIT 1').bind(id).all();
  if (results.length) return; // 仍在備份中，保留以便還原後圖片還在
  const row = await idb.prepare('SELECT orig FROM images WHERE id = ?').bind(id).first();
  await idb.prepare('DELETE FROM images WHERE id = ?').bind(id).run();
  if (row && row.orig) await idb.prepare("DELETE FROM images WHERE id = ? AND kind = 'orig'").bind(row.orig).run();
}

function publicUser(u) {
  return { email: u.email, display: u.display, company: u.company, dept: u.dept, phone: u.phone, reason: u.reason,
    role: u.role, status: u.status, applied_at: u.applied_at, reviewed_by: u.reviewed_by, reviewed_at: u.reviewed_at,
    review_note: u.review_note, last_seen: u.last_seen, username: u.username || '', has_password: !!u.pw_hash, must_change: !!u.must_change };
}

// ---------- 帳號密碼 ----------
const LOCK_FAILS = 5, LOCK_MS = 15 * 60e3, IP_FAILS = 30, IP_WINDOW = 15 * 60e3, REG_PER_HOUR = 5;
function usernameError(n) {
  if (!/^[A-Za-z0-9._-]{3,30}$/.test(n)) return '帳號名稱需為 3～30 個英文字母、數字或 . _ -';
  if (n.includes('@')) return '帳號名稱不能含 @';
  return '';
}
function passwordError(pw, username) {
  if (pw.length < 8) return '密碼至少 8 個字';
  if (pw.length > 100) return '密碼太長';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return '密碼需同時包含英文字母和數字';
  if (username && pw.toLowerCase().includes(username.toLowerCase())) return '密碼不能包含帳號名稱';
  return '';
}
async function usernameTaken(db, username, exceptEmail) {
  return !!(await db.prepare('SELECT email FROM users WHERE username = ? COLLATE NOCASE AND email <> ?').bind(username, exceptEmail || '').first());
}
function tempPassword() {
  const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', d = '23456789', all = a + d;
  const r = crypto.getRandomValues(new Uint8Array(10));
  let s = a[r[0] % a.length] + d[r[1] % d.length];
  for (let i = 2; i < 10; i++) s += all[r[i] % all.length];
  return s;
}
async function rateCount(db, kind, k, windowMs) {
  return (await db.prepare('SELECT COUNT(*) AS n FROM rate_events WHERE kind = ? AND k = ? AND at > ?').bind(kind, k, Date.now() - windowMs).first()).n;
}
async function rateAdd(db, kind, k) {
  await db.prepare('INSERT INTO rate_events (kind, k, at) VALUES (?,?,?)').bind(kind, k, Date.now()).run();
}
// 檢查帳號密碼與帳號狀態，成功回傳使用者資料（一般登入、第三方登入綁定既有帳號共用，失敗次數限制相同）
async function checkLogin(db, body, ip) {
  const name = String(body.username || '').trim(), pw = String(body.password || '');
  if (!name || !pw) throw new HttpError(400, '請輸入帳號和密碼');
  if (ip && await rateCount(db, 'login_fail', ip, IP_WINDOW) >= IP_FAILS) throw new HttpError(429, '登入失敗次數太多，請 15 分鐘後再試');
  const u = await db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR (email = ? AND username <> \'\')').bind(name, name.toLowerCase()).first();
  const now = Date.now();
  if (u && u.locked_until > now) throw new HttpError(429, `密碼錯誤太多次，帳號暫時鎖住，請 ${Math.ceil((u.locked_until - now) / 60e3)} 分鐘後再試`);
  if (!(await verifyPassword(pw, u))) {
    if (ip) await rateAdd(db, 'login_fail', ip);
    if (u) {
      const n = u.fail_count + 1;
      await db.prepare('UPDATE users SET fail_count = ?, locked_until = ? WHERE email = ?').bind(n >= LOCK_FAILS ? 0 : n, n >= LOCK_FAILS ? now + LOCK_MS : 0, u.email).run();
      await audit(db, u.email, 'login_fail', u.email, { ip });
    }
    throw new HttpError(401, '帳號或密碼錯誤');
  }
  if (u.fail_count) await db.prepare('UPDATE users SET fail_count = 0 WHERE email = ?').bind(u.email).run();
  if (u.status === 'pending') throw new HttpError(403, '您的帳號申請還在等管理員審核，核准後就能登入。');
  if (u.status === 'rejected') throw new HttpError(403, '您的帳號申請未通過' + (u.review_note ? '：' + u.review_note : '') + '。如有疑問請洽管理員。');
  if (u.status !== 'approved') throw new HttpError(403, '您的帳號已被停用，請洽管理員。');
  return u;
}
async function doLogin(db, body, ip, request) {
  const u = await checkLogin(db, body, ip);
  return json({ ok: true, must_change: !!u.must_change }, 200, { 'Set-Cookie': await openSession(db, u, ip, request, '') });
}
// 建立登入（呼叫前要先確認身分與 status = approved），回傳要設定的 Cookie。via：空白＝帳號密碼、google、line
async function openSession(db, u, ip, request, via) {
  const now = Date.now(), token = randomToken(), sid = await sha256hex(token), maxAge = SESSION_DAYS * 86400;
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM rate_events WHERE at < ?').bind(now - 86400e3),
    // 本人想起密碼、已自行登入：忘記密碼申請不用再處理
    db.prepare("UPDATE pw_requests SET state = 'login', done_at = ? WHERE email = ? AND state = 'pending'").bind(now, u.email),
    db.prepare('INSERT INTO sessions (id, email, created_at, expires_at, last_seen, ip, ua, via) VALUES (?,?,?,?,?,?,?,?)')
      .bind(sid, u.email, now, now + maxAge * 1000, now, ip, str(request.headers.get('User-Agent'), 200), via),
  ]);
  await audit(db, u.email, 'login', u.email, via ? { ip, via } : { ip });
  return sessionCookie(token, maxAge);
}
// 忘記密碼申請（v1.24.0）：留下申請給系統管理員，由管理員聯絡本人後重設。
// 不論帳號存不存在都回同樣的訊息，避免被拿來探測有哪些帳號；同一 IP 每小時最多 5 次。申請本身不會改動密碼。
async function doForgot(db, body, ip) {
  if (ip && await rateCount(db, 'forgot', ip, 3600e3) >= REG_PER_HOUR) throw new HttpError(429, '申請次數太多，請一小時後再試，或直接聯絡管理員');
  const name = str(body.username, 200), contact = str(body.contact, 100), note = str(body.note, 300);
  if (!name) throw new HttpError(400, '請輸入帳號名稱或 Email');
  if (!contact) throw new HttpError(400, '請留下聯絡方式，管理員才能把臨時密碼交給您');
  if (ip) await rateAdd(db, 'forgot', ip);
  const u = await db.prepare("SELECT email FROM users WHERE (username = ? COLLATE NOCASE AND username <> '') OR email = ?").bind(name, name.toLowerCase()).first();
  if (u) {
    await db.prepare(`INSERT INTO pw_requests (email, at, contact, note) VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET
      n = CASE state WHEN 'pending' THEN n + 1 ELSE 1 END, at = excluded.at, contact = excluded.contact, note = excluded.note, state = 'pending', done_at = 0, done_by = ''`)
      .bind(u.email, Date.now(), contact, note).run();
    await audit(db, u.email, 'password_forgot', u.email, { ip, contact });
  }
  return json({ ok: true });
}
// body.oauth：用 Google／LINE 驗證後申請，不用帳號名稱和密碼；Google 已驗證的 Email 不能改（rules.md §19）
async function doRegister(db, body, ip, request) {
  if (ip && await rateCount(db, 'register', ip, 3600e3) >= REG_PER_HOUR) throw new HttpError(429, '申請次數太多，請稍後再試');
  const t = body.oauth ? await readTicket(db, request) : null;
  const username = t ? '' : String(body.username || '').trim(), pw = String(body.password || '');
  const email = t && t.email_ok ? t.ext_email : str(body.email, 200).toLowerCase();
  const a = { display: str(body.display, 50), company: str(body.company, 100), dept: str(body.dept, 100), phone: str(body.phone, 50), reason: str(body.reason, 500) };
  let e = t ? '' : usernameError(username) || passwordError(pw, username);
  if (!e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) e = 'Email 格式不正確';
  if (!e && !a.display) e = '請填寫姓名';
  if (e) throw new HttpError(400, e);
  // 從企業 QR code 來申請：先確認代碼與金鑰正確，申請送出後一併加入企業（帳號仍要系統管理員核准）
  const join = body.join && typeof body.join === 'object' ? body.join : null;
  if (join) {
    const o = await db.prepare('SELECT join_key, join_open FROM orgs WHERE code = ? AND deleted = 0').bind(String(join.code || '').toLowerCase()).first();
    if (!o || String(join.key || '') !== o.join_key) throw new HttpError(400, '企業加入連結不正確或已失效，請向公司名片管理員索取新的 QR code');
    if (!o.join_open) throw new HttpError(403, '這家企業目前暫停以 QR code 加入，請洽公司名片管理員');
  }
  // 選擇的公司只是申請人自己填的，核准帳號時由系統管理員決定要不要加入
  const want = join ? '' : str(body.want_org, 40);
  if (want && !(await orgChoices(db)).some(o => o.id === want)) throw new HttpError(400, '選擇的公司不存在，請重新選擇');
  const ex = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (ex && !(ex.status === 'rejected' && !ex.pw_hash && !(await identitiesOf(db, email)).length)) throw new HttpError(409, '這個 Email 已經有帳號或申請中，請直接登入或洽管理員');
  if (username && await usernameTaken(db, username, email)) throw new HttpError(409, '這個帳號名稱已經有人使用，請換一個');
  const h = t ? { hash: '', salt: '', iter: 0 } : await hashPassword(pw);
  if (ip) await rateAdd(db, 'register', ip);
  const now = Date.now();
  const save = [db.prepare(`INSERT INTO users (email, display, company, dept, phone, reason, role, status, applied_at, username, pw_hash, pw_salt, pw_iter)
    VALUES (?,?,?,?,?,?,'viewer','pending',?,?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET display=excluded.display, company=excluded.company, dept=excluded.dept, phone=excluded.phone, reason=excluded.reason,
      status='pending', applied_at=excluded.applied_at, review_note='', username=excluded.username, pw_hash=excluded.pw_hash, pw_salt=excluded.pw_salt, pw_iter=excluded.pw_iter`)
    .bind(email, a.display, a.company, a.dept, a.phone, a.reason, now, username, h.hash, h.salt, h.iter),
  db.prepare('UPDATE users SET want_org = ?, self_email = ? WHERE email = ?').bind(want, t && !t.email_ok ? 1 : 0, email)];
  // 同一批寫入：這個 Google／LINE 已被綁定時（重複送出）主鍵衝突，整批取消
  if (t) save.push(db.prepare('INSERT INTO user_identities (provider, sub, email, name, ext_email, created_at) VALUES (?,?,?,?,?,?)').bind(t.provider, t.sub, email, t.name, t.ext_email, now));
  try { await db.batch(save); }
  catch (err) { if (t && /UNIQUE/i.test(err.message)) throw new HttpError(409, '這個第三方帳號已經申請過了，請等管理員核准'); throw err; }
  if (t) await ticketDone(db, t);
  await audit(db, email, 'user_apply', email, { ...a, username, want_org: want, ...(t ? { via: t.provider } : {}) });
  let org = null;
  if (join) { try { const r = await joinOrg(db, email, a.display, join.code, join.key, 'register'); org = { code: r.org.code }; } catch (err) { org = { error: err.message }; } }
  return json({ ok: true, org }, 201, t ? { 'Set-Cookie': clearTicketCookie } : {});
}
