// 企業名片管理（v1.21.0）：企業資料（多語名稱、logo、多語多筆地址、分公司、部門）、唯一企業代碼與加入 QR code、
// 公司名片管理員、人員狀態（可自訂，刪除只做標記）、離職停用名片、公司審查後的防偽標章、群組／個人分享。規則見 rules.md §14。
// 資料分類（rules.md §8）：企業資料、人員、狀態、群組屬於「該企業共用的正式資料」——只有該企業的公司名片管理員（與系統管理員）能改，
// 修改一律帶開啟時的版本（_v＝updated_at），別人先改過就回 409。一個帳號同時只屬於一家企業（標章對應的企業才不會混淆）。
import { HttpError, json, str, audit, randId, readImageBody, toBytes } from './api.js';
import { applyCounts, clearApplies, clearAppliesStmt, heldBy, handleMyApply, handleApplies } from './orgapply.js';

export const ORG_SCHEMA = [
  // names＝[{lang, name, abbr}]（多語名稱）、addrs＝[{lang, label, addr}]（多語、多筆地址）、join_key＝加入用金鑰（QR code 內含，可重新產生）
  `CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, code TEXT NOT NULL, names TEXT NOT NULL DEFAULT '[]', addrs TEXT NOT NULL DEFAULT '[]',
    tel TEXT NOT NULL DEFAULT '', fax TEXT NOT NULL DEFAULT '', web TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', taxid TEXT NOT NULL DEFAULT '',
    logo TEXT NOT NULL DEFAULT '', join_key TEXT NOT NULL DEFAULT '', join_open INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '',
    card_editors TEXT NOT NULL DEFAULT '{"groups":[],"people":[]}',
    deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  // 企業代碼全系統唯一（不分大小寫；已刪除的企業也保留代碼，避免被別人拿去冒用）
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_orgs_code ON orgs(code)`,
  // 組織：type＝branch 分公司／據點（有地址）、dept 部門（parent_id 可指向分公司或其他部門）
  `CREATE TABLE IF NOT EXISTS org_units (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, parent_id TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'dept',
    names TEXT NOT NULL DEFAULT '[]', addrs TEXT NOT NULL DEFAULT '[]', tel TEXT NOT NULL DEFAULT '', fax TEXT NOT NULL DEFAULT '',
    sort INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_org_units_org ON org_units(org_id)`,
  // 人員狀態：card_active＝這個狀態的人名片是否有效（0＝名片停用，例如已離職）
  `CREATE TABLE IF NOT EXISTS org_statuses (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'gray',
    card_active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_org_statuses_org ON org_statuses(org_id)`,
  // 人員：role＝admin 公司名片管理員／member；rv_*＝名片審查（rv_hash＝核准當時名片內容的雜湊，內容改過標章就失效）
  // share＝公司名片夾的分享設定 {mode:'org'|'groups'|'people'|'none', groups:[], people:[]}；deleted＝移除標記（不真的刪掉）
  `CREATE TABLE IF NOT EXISTS org_members (org_id TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
    display TEXT NOT NULL DEFAULT '', unit_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', emp_no TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', status_id TEXT NOT NULL DEFAULT '', join_via TEXT NOT NULL DEFAULT '',
    joined_at INTEGER NOT NULL, left_at INTEGER NOT NULL DEFAULT 0,
    rv_state TEXT NOT NULL DEFAULT '', rv_hash TEXT NOT NULL DEFAULT '', rv_req_at INTEGER NOT NULL DEFAULT 0, rv_at INTEGER NOT NULL DEFAULT 0,
    rv_by TEXT NOT NULL DEFAULT '', rv_note TEXT NOT NULL DEFAULT '', share TEXT NOT NULL DEFAULT '{"mode":"org"}',
    deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER NOT NULL DEFAULT 0, deleted_by TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '', PRIMARY KEY (org_id, email))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_org_members_one ON org_members(email) WHERE deleted = 0`,
  // 分享群組：members＝帳號 Email 陣列（必須是同企業的人員）
  `CREATE TABLE IF NOT EXISTS org_groups (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    members TEXT NOT NULL DEFAULT '[]', deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_org_groups_org ON org_groups(org_id)`,
];

export const LANGS = { 'zh-TW': '繁體中文', 'zh-CN': '简体中文', en: 'English', ja: '日本語', ko: '한국어', other: '其他' };
export const ORG_COLORS = ['gray', 'blue', 'green', 'orange', 'red', 'purple', 'teal'];
const DEFAULT_STATUSES = [['在職', 'green', 1], ['留職停薪', 'orange', 0], ['已離職', 'red', 0]];
const SHARE_MODES = ['org', 'groups', 'people', 'none'];
export const CODE_RE = /^[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?$/;
// 名片審查比對的內容（我的名片欄位＋圖片）：與 lib/mycard.js 的 MY_KEYS、MY_IMG_KEYS 一致
const RV_KEYS = ['name', 'ename', 'title', 'dept', 'company', 'abbr', 'tel', 'fax', 'mobile', 'email', 'line', 'web', 'addr',
  'taxid', 'fb', 'ig', 'intro', 'services', 'photo', 'img_front', 'img_back'];
export const FMH = { code: 'fmh', name: '新興科技未來股份有限公司' };

// 預設公司（v1.25.0，rules.md §18）：申請帳號沒選公司的人都在這裡。成員彼此不認識，所以它只是「尚未歸屬」的集合，
// 不是真正共用資料的企業：沒有客戶名片、成員互相看不到、不能審查名片；成員仍可向真正的公司送出申請。
export const DEF_ORG = 'default-renren';
export const DEF_NAME = '人人股份有限公司';

const parse = (s, d) => { try { const o = JSON.parse(s); return o ?? d; } catch { return d; } };
const joinKey = () => randId().slice(0, 16);
export function codeError(c) {
  if (!c) return '請輸入企業代碼';
  if (!CODE_RE.test(c)) return '企業代碼需為 1～20 個小寫英文字母、數字或減號（-），開頭和結尾不能是減號';
  return '';
}
// 多語名稱：[{lang, name, abbr}]，至少要有一個名稱
function cleanNames(v) {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const n = { lang: LANGS[x && x.lang] ? x.lang : 'other', name: str(x && x.name, 120), abbr: str(x && x.abbr, 60) };
    if (n.name || n.abbr) out.push(n);
    if (out.length >= 10) break;
  }
  return out;
}
function cleanAddrs(v) {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const a = { lang: LANGS[x && x.lang] ? x.lang : 'other', label: str(x && x.label, 40), addr: str(x && x.addr, 300) };
    if (a.addr) out.push(a);
    if (out.length >= 20) break;
  }
  return out;
}
export const orgName = o => { const n = parse(o && o.names, []); const tw = n.find(x => x.lang === 'zh-TW' && x.name) || n.find(x => x.name); return tw ? tw.name : (o && o.code) || ''; };
const orgEnName = o => { const n = parse(o && o.names, []).find(x => x.lang === 'en' && (x.name || x.abbr)); return n ? n.name || n.abbr : ''; };
const unitName = u => { const n = parse(u && u.names, []); const tw = n.find(x => x.lang === 'zh-TW' && x.name) || n.find(x => x.name); return tw ? tw.name : ''; };

export async function cardHash(dataJson) {
  const d = parse(dataJson, {}) || {}, o = {};
  for (const k of RV_KEYS) o[k] = String(d[k] ?? '');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(o)));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function seedOrgStatuses(db, orgId, by) {
  const now = Date.now();
  await db.batch(DEFAULT_STATUSES.map(([n, c, a], i) => db.prepare('INSERT INTO org_statuses (id, org_id, name, color, card_active, sort, created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(randId(), orgId, n, c, a, (i + 1) * 10, now, now, by)));
}
// 新加入的人預設狀態：排序最前面、名片有效、沒刪除的狀態
async function defaultStatus(db, orgId) {
  const r = await db.prepare('SELECT id FROM org_statuses WHERE org_id = ? AND deleted = 0 AND card_active = 1 ORDER BY sort, created_at LIMIT 1').bind(orgId).first();
  return r ? r.id : '';
}
async function createOrg(db, { code, names, addrs = [], by }) {
  const id = randId(), now = Date.now();
  await db.prepare(`INSERT INTO orgs (id, code, names, addrs, join_key, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(id, code, JSON.stringify(names), JSON.stringify(addrs), joinKey(), now, by, now, by).run();
  await seedOrgStatuses(db, id, by);
  return id;
}

// v1.21.0 一次性：建立 fmh（新興科技未來股份有限公司），現有帳號全部加入 fmh（系統管理員同時是 fmh 的公司名片管理員），
// 現有客戶名片標記為 fmh 所有。要等資料庫裡有帳號才執行（全新的資料庫第一個管理員登入後才建立）。
let fmhDone = false;
export async function seedFmh(db) {
  if (fmhDone) return;
  if (await db.prepare("SELECT 1 AS x FROM settings WHERE key = 'org_fmh_seeded'").first()) { fmhDone = true; return; }
  if (!(await db.prepare("SELECT 1 AS x FROM users WHERE status = 'approved' LIMIT 1").first())) return;
  let o = await db.prepare('SELECT id FROM orgs WHERE code = ?').bind(FMH.code).first();
  const id = o ? o.id : await createOrg(db, { code: FMH.code, names: [{ lang: 'zh-TW', name: FMH.name, abbr: '' }], by: 'system' });
  const st = await defaultStatus(db, id), now = Date.now();
  await db.prepare(`INSERT OR IGNORE INTO org_members (org_id, email, role, display, status_id, join_via, joined_at, updated_at, updated_by)
    SELECT ?, email, CASE role WHEN 'admin' THEN 'admin' ELSE 'member' END, display, ?, 'seed', ?, ?, 'system' FROM users WHERE status = 'approved'`)
    .bind(id, st, now, now).run();
  await db.prepare("UPDATE cards SET org = ? WHERE org = ''").bind(id).run();
  await db.prepare("INSERT INTO settings (key, value) VALUES ('org_fmh_seeded', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(id).run();
  await audit(db, 'system', 'org_seed_fmh', FMH.code, { org: id });
  fmhDone = true;
}

// v1.25.0：建立預設公司（固定 id，可重複執行；代碼 renren 被用掉時自動換一個）
let defDone = false;
export async function seedDefaultOrg(db) {
  if (defDone) return;
  const has = () => db.prepare('SELECT 1 AS x FROM orgs WHERE id = ?').bind(DEF_ORG).first();
  if (!(await has())) {
    const now = Date.now(), names = JSON.stringify([{ lang: 'zh-TW', name: DEF_NAME, abbr: '' }]);
    for (const code of ['renren', 'renren-default', 'renren-' + randId().slice(0, 6).toLowerCase().replace(/[^a-z0-9]/g, '0')]) {
      const r = await db.prepare(`INSERT OR IGNORE INTO orgs (id, code, names, join_key, join_open, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,0,?,'system',?,'system')`)
        .bind(DEF_ORG, code, names, joinKey(), now, now).run();
      if (r.meta.changes) { await seedOrgStatuses(db, DEF_ORG, 'system'); await audit(db, 'system', 'org_create', code, { default: true }); }
      if (await has()) break;
    }
  }
  defDone = true;
}
// 要加入真正的公司前，先離開預設公司（刪除標記）
const leaveDefault = (db, email, by) => db.prepare('UPDATE org_members SET deleted = 1, deleted_at = ?, deleted_by = ?, updated_at = updated_at + 1, updated_by = ? WHERE org_id = ? AND email = ? AND deleted = 0')
  .bind(Date.now(), by, by, DEF_ORG, email).run();
// 可以選的公司（申請帳號頁、送請確認）：不含預設公司，只有名稱
export async function orgChoices(db) {
  const { results } = await db.prepare('SELECT id, code, names FROM orgs WHERE deleted = 0 AND id <> ? ORDER BY created_at').bind(DEF_ORG).all();
  return results.map(o => ({ id: o.id, name: orgName(o) }));
}
// 系統管理員批次更改公司：每個人離開原本的企業、以一般人員加入新企業。一律用整批的 SQL（D1 每次請求的查詢數有限，不可以一個人一個查詢）
export async function moveMembers(db, emails, orgId, by) {
  const o = await db.prepare('SELECT id, code, names, card_editors FROM orgs WHERE id = ? AND deleted = 0').bind(orgId).first();
  if (!o) throw new HttpError(400, '請選擇公司');
  const list = [...new Set((Array.isArray(emails) ? emails : []).map(x => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) throw new HttpError(400, '請先勾選要更改的人員');
  if (list.length > 500) throw new HttpError(400, '一次最多更改 500 人，請分批處理');
  const { results: us } = await db.prepare(`SELECT u.email, u.role FROM users u WHERE u.email IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.email = u.email AND m.org_id = ? AND m.deleted = 0)`).bind(JSON.stringify(list), o.id).all();
  if (!us.length) return { moved: 0, skipped: list.length, name: orgName(o) };
  const st = await defaultStatus(db, o.id), t = Date.now(), js = JSON.stringify(us.map(u => u.email)), IN = 'email IN (SELECT value FROM json_each(?))';
  const stmts = [
    db.prepare(`UPDATE org_members SET deleted = 1, deleted_at = ?, deleted_by = ?, updated_at = MAX(updated_at + 1, ?), updated_by = ? WHERE deleted = 0 AND ${IN}`).bind(t, by, t, by, js),
    db.prepare(`INSERT INTO org_members (org_id, email, display, status_id, join_via, joined_at, updated_at, updated_by) SELECT ?, email, display, ?, 'moved', ?, ?, ? FROM users WHERE ${IN}
      ${REJOIN}`).bind(o.id, st, t, t + 1, by, js),
  ];
  if (o.id !== DEF_ORG) {
    stmts.push(clearAppliesStmt(db, js));
    // 帳號角色是「編輯者」的人同時成為新公司的客戶名片維護人員（與核准帳號相同）
    const ed = cleanEditors(parse(o.card_editors, {})), add = us.filter(u => u.role === 'editor' && !ed.people.includes(u.email)).map(u => u.email);
    if (add.length) stmts.push(db.prepare('UPDATE orgs SET card_editors = ?, updated_at = MAX(updated_at + 1, ?), updated_by = ? WHERE id = ?').bind(JSON.stringify({ ...ed, people: [...ed.people, ...add] }), t, by, o.id));
  }
  await db.batch(stmts);
  await audit(db, by, 'org_move', o.code, { emails: us.map(u => u.email) });
  return { moved: us.length, skipped: list.length - us.length, name: orgName(o) };
}

// v1.22.0 一次性：客戶資料依企業分開。舊資料（org=''）的掃描暫存、標籤、聯絡狀態、公司資料、備份歸給 fmh；
// fmh 的客戶名片維護人員＝目前的「編輯者」（升級後原本能改客戶名片的人照樣能改）。
let scopeDone = false;
export async function seedOrgScope(db) {
  if (scopeDone) return;
  if (await db.prepare("SELECT 1 AS x FROM settings WHERE key = 'org_scope_v122'").first()) { scopeDone = true; return; }
  const f = await db.prepare("SELECT value FROM settings WHERE key = 'org_fmh_seeded'").first();
  if (!f) return;   // fmh 還沒建立（全新資料庫還沒有帳號）
  const id = f.value;
  const { results: eds } = await db.prepare("SELECT email FROM users WHERE status = 'approved' AND role = 'editor'").all();
  const stmts = ['cards', 'scan_batches', 'tag_defs', 'companies', 'contact_statuses', 'backups']
    .map(t => db.prepare(`UPDATE OR IGNORE ${t} SET org = ? WHERE org = ''`).bind(id));
  stmts.push(db.prepare('UPDATE orgs SET card_editors = ? WHERE id = ?').bind(JSON.stringify({ groups: [], people: eds.map(r => r.email) }), id));
  if (await db.prepare("SELECT 1 AS x FROM settings WHERE key = 'statuses_seeded'").first())
    stmts.push(db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING').bind('statuses_seeded:' + id, '1'));
  stmts.push(db.prepare("INSERT INTO settings (key, value) VALUES ('org_scope_v122', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(id));
  await db.batch(stmts);
  await audit(db, 'system', 'org_seed_scope', FMH.code, { editors: eds.length });
  scopeDone = true;
}
export const cleanEditors = v => {
  const s = v && typeof v === 'object' ? v : {};
  const list = (a, lower) => [...new Set((Array.isArray(a) ? a : []).map(x => lower ? String(x).trim().toLowerCase() : String(x).trim()).filter(Boolean))].slice(0, 500);
  return { groups: list(s.groups), people: list(s.people, true) };
};
// 客戶名片的權限範圍（v1.22.0，rules.md §15）：
// org＝目前所屬企業（沒有企業、或人員狀態是「名片停用」例如已離職 → ''，看不到任何客戶資料）
// admin＝系統管理員或公司名片管理員（備份、還原、匯入、轉出、指定負責人）；edit＝admin 或公司指定的客戶名片維護人員（群組／個人）
export async function cardScope(db, email, role) {
  const none = { org: '', name: '', admin: false, edit: false, maint: false, reason: 'no-org' };
  const m = await db.prepare(`SELECT m.org_id, m.role, s.card_active, o.code, o.names, o.card_editors FROM org_members m
    JOIN orgs o ON o.id = m.org_id AND o.deleted = 0 LEFT JOIN org_statuses s ON s.id = m.status_id
    WHERE m.email = ? AND m.deleted = 0`).bind(email).first();
  if (!m) return none;
  if (m.org_id === DEF_ORG) return { ...none, name: orgName({ names: m.names, code: m.code }), reason: 'default' };
  if (m.card_active === 0) return { ...none, reason: 'inactive' };
  const ed = cleanEditors(parse(m.card_editors, {}));
  let maint = ed.people.includes(email);
  if (!maint && ed.groups.length) {
    const { results } = await db.prepare('SELECT members FROM org_groups WHERE org_id = ? AND deleted = 0 AND id IN (SELECT value FROM json_each(?))')
      .bind(m.org_id, JSON.stringify(ed.groups)).all();
    maint = results.some(g => parse(g.members, []).includes(email));
  }
  const admin = role === 'admin' || m.role === 'admin';
  return { org: m.org_id, code: m.code, name: orgName({ names: m.names, code: m.code }), admin, edit: admin || maint, maint, reason: '' };
}

// 重新加入（以前被移除過）：回復成一般人員，不沿用以前的管理員權限、部門與名片審查結果
const REJOIN = `ON CONFLICT(org_id, email) DO UPDATE SET deleted = 0, deleted_at = 0, deleted_by = '', role = 'member', unit_id = '', rv_state = '', rv_hash = '',
    status_id = excluded.status_id, left_at = 0, join_via = excluded.join_via, joined_at = excluded.joined_at, updated_at = excluded.updated_at, updated_by = excluded.updated_by`;
// 系統管理員核准或直接新增帳號時，把還沒有企業的人加入指定企業（已屬於某企業的人不動；以前被移除過的恢復）
export async function addMember(db, orgId, email, display, via, by) {
  if (await db.prepare('SELECT 1 AS x FROM org_members WHERE email = ? AND deleted = 0 AND (org_id <> ? OR org_id = ?)').bind(email, DEF_ORG, orgId).first()) return false;
  if (orgId !== DEF_ORG) await leaveDefault(db, email, by);
  const st = await defaultStatus(db, orgId), now = Date.now();
  await db.prepare(`INSERT INTO org_members (org_id, email, display, status_id, join_via, joined_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?) ${REJOIN}`).bind(orgId, email, str(display, 50), st, via, now, now, by).run();
  if (orgId !== DEF_ORG) await clearApplies(db, email);   // 進預設公司不算確認過身分，暫停瀏覽要保留
  await audit(db, by, 'org_member_add', email, { org: orgId, via });
  return true;
}
// 系統管理員在帳號管理把角色改成「編輯者」／「檢視者」時，同步加入／移出所屬企業的客戶名片維護人員（個人）
export async function setMaintainer(db, email, on, by) {
  const m = await db.prepare('SELECT o.id, o.card_editors FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.email = ? AND m.deleted = 0').bind(email).first();
  if (!m) return false;
  const ed = cleanEditors(parse(m.card_editors, {}));
  const has = ed.people.includes(email);
  if (on === has) return false;
  ed.people = on ? [...ed.people, email] : ed.people.filter(x => x !== email);
  await db.prepare('UPDATE orgs SET card_editors = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(JSON.stringify(ed), Date.now(), by, m.id).run();
  return true;
}

// 某個帳號目前的企業與名片狀態（我的名片、公開網頁名片、LINE 名片共用）。
// 回傳 {org, member, status, disabled, verified, review}；被移除（刪除標記）的人若最後狀態是「名片停用」，仍維持停用。
export async function memberState(db, email, cardData) {
  const m = await db.prepare(`SELECT m.*, s.name AS s_name, s.color AS s_color, s.card_active AS s_active, s.deleted AS s_deleted
    FROM org_members m LEFT JOIN org_statuses s ON s.id = m.status_id WHERE m.email = ? ORDER BY m.deleted, m.updated_at DESC LIMIT 1`).bind(email).first();
  if (!m) return null;
  const o = await db.prepare('SELECT * FROM orgs WHERE id = ?').bind(m.org_id).first();
  const active = m.s_active === null || m.s_active === undefined ? true : !!m.s_active;
  if (!o || o.deleted) return m.deleted || active ? null : { org: null, disabled: true, status: { name: m.s_name || '' } };
  const org = { id: o.id, code: o.code, name: orgName(o), en: orgEnName(o), logo: !!o.logo, logo_v: o.updated_at, def: o.id === DEF_ORG };
  if (m.deleted) return active ? null : { org, disabled: true, status: { name: m.s_name || '' }, removed: true };
  let review = m.rv_state, verified = false;
  if (m.rv_state === 'approved') {
    const same = cardData !== undefined && m.rv_hash && m.rv_hash === await cardHash(cardData);
    verified = active && !!same; if (!same) review = 'changed';
  }
  return { org, member: { role: m.role, display: m.display, title: m.title, unit_id: m.unit_id }, disabled: !active,
    status: { id: m.status_id, name: m.s_name || '', color: m.s_color || 'gray', active }, verified, review,
    rv_at: m.rv_at, rv_req_at: m.rv_req_at, rv_note: m.rv_note, manage: m.role === 'admin' };
}
// 公開名片上的標章資料（只放企業名稱、logo 網址、審查日期）
export const badgeOut = st => st && st.verified && st.org ? { org: st.org.name, en: st.org.en, code: st.org.code,
  logo: st.org.logo ? `/api/public/org-logo/${st.org.id}?v=${st.org.logo_v}` : '', at: st.rv_at } : null;

function orgOut(o, manage) {
  const r = { id: o.id, code: o.code, name: orgName(o), names: parse(o.names, []), addrs: parse(o.addrs, []), tel: o.tel, fax: o.fax, web: o.web,
    email: o.email, taxid: o.taxid, logo: o.logo ? `/api/public/org-logo/${o.id}?v=${o.updated_at}` : '', note: o.note, join_open: !!o.join_open,
    created_at: o.created_at, def: o.id === DEF_ORG, _v: o.updated_at };
  if (manage) r.join_key = o.join_key;
  return r;
}
const unitOut = u => ({ id: u.id, parent_id: u.parent_id, type: u.type, name: unitName(u), names: parse(u.names, []), addrs: parse(u.addrs, []),
  tel: u.tel, fax: u.fax, sort: u.sort, deleted: !!u.deleted, _v: u.updated_at });
const statusOut = s => ({ id: s.id, name: s.name, color: s.color, card_active: !!s.card_active, sort: s.sort, note: s.note, deleted: !!s.deleted, _v: s.updated_at });
const groupOut = g => ({ id: g.id, name: g.name, note: g.note, members: parse(g.members, []), deleted: !!g.deleted, _v: g.updated_at });
function cleanShare(v) {
  const s = v && typeof v === 'object' ? v : {};
  const mode = SHARE_MODES.includes(s.mode) ? s.mode : 'org';
  const list = (a, lower) => [...new Set((Array.isArray(a) ? a : []).map(x => lower ? String(x).trim().toLowerCase() : String(x).trim()).filter(Boolean))].slice(0, 500);
  return { mode, groups: mode === 'groups' ? list(s.groups) : [], people: mode === 'people' ? list(s.people, true) : [] };
}

// 加入企業（掃描 QR code）：代碼＋金鑰都對、企業開放加入；一個人同時只能屬於一家企業
export async function joinOrg(db, email, display, code, key, via) {
  code = String(code || '').trim().toLowerCase();
  const o = await db.prepare('SELECT * FROM orgs WHERE code = ? AND deleted = 0').bind(code).first();
  if (!o || !key || String(key) !== o.join_key) throw new HttpError(404, '企業代碼或加入連結不正確（可能已重新產生），請向公司名片管理員索取新的 QR code');
  if (!o.join_open) throw new HttpError(403, '這家企業目前暫停以 QR code 加入，請洽公司名片管理員');
  const cur = await db.prepare('SELECT org_id FROM org_members WHERE email = ? AND deleted = 0').bind(email).first();
  if (cur && cur.org_id !== DEF_ORG) {
    if (cur.org_id === o.id) return { org: o, already: true };
    const other = await db.prepare('SELECT * FROM orgs WHERE id = ?').bind(cur.org_id).first();
    throw new HttpError(409, `您目前是「${orgName(other)}」的人員，一個帳號同時只能屬於一家企業。請先請該公司的名片管理員將您移除`);
  }
  if (o.id === DEF_ORG) throw new HttpError(403, '這家是系統的預設公司，不能用 QR code 加入');
  if (await heldBy(db, o.id, email)) throw new HttpError(403, `「${orgName(o)}」沒有通過您的公司申請，不能用 QR code 加入，請洽該公司的名片管理員`);
  const now = Date.now(), st = await defaultStatus(db, o.id);
  await leaveDefault(db, email, email);
  const old = await db.prepare('SELECT 1 AS x FROM org_members WHERE org_id = ? AND email = ?').bind(o.id, email).first();
  if (old) await db.prepare(`UPDATE org_members SET deleted = 0, deleted_at = 0, deleted_by = '', role = 'member', unit_id = '', status_id = ?, left_at = 0, join_via = ?, joined_at = ?,
    rv_state = '', rv_hash = '', updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?`).bind(st, via, now, now, email, o.id, email).run();
  else await db.prepare(`INSERT INTO org_members (org_id, email, display, status_id, join_via, joined_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(o.id, email, str(display, 50), st, via, now, now, email).run();
  await clearApplies(db, email);
  await audit(db, email, 'org_join', o.code, { via });
  return { org: o, already: false };
}

// ---------- 公開（不用登入）：/api/public/org/<代碼>?k=金鑰、/api/public/org-logo/<企業 id> ----------
export async function handlePublicOrg({ db, idb, seg, url }) {
  if (seg[1] === 'org' && seg.length === 3) {
    const o = await db.prepare('SELECT * FROM orgs WHERE code = ? AND deleted = 0').bind(String(seg[2]).toLowerCase()).first();
    if (!o || url.searchParams.get('k') !== o.join_key) throw new HttpError(404, '企業代碼或加入連結不正確（可能已重新產生），請向公司名片管理員索取新的 QR code');
    return json({ org: { code: o.code, name: orgName(o), en: orgEnName(o), logo: o.logo ? `/api/public/org-logo/${o.id}?v=${o.updated_at}` : '', join_open: !!o.join_open } });
  }
  if (seg[1] === 'org-logo' && seg.length === 3) {
    const o = await db.prepare('SELECT logo FROM orgs WHERE id = ? AND deleted = 0').bind(String(seg[2])).first();
    if (!o || !o.logo) throw new HttpError(404, '沒有 logo');
    const im = await idb.prepare('SELECT mime, data FROM images WHERE id = ?').bind(o.logo).first();
    if (!im) throw new HttpError(404, '沒有 logo');
    return new Response(toBytes(im.data), { headers: { 'Content-Type': im.mime, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
  }
  throw new HttpError(404, '找不到此功能');
}

// ---------- 登入後：/api/org… ----------
export async function handleOrg({ db, idb, request, seg, method, body, user, role }) {
  const email = user.email, isSys = role === 'admin';
  const now = () => Date.now();
  const myRow = await db.prepare('SELECT * FROM org_members WHERE email = ? AND deleted = 0').bind(email).first();

  // 加入企業（已登入的人掃描 QR code）
  if (seg[1] === 'join' && method === 'POST' && seg.length === 2) {
    const r = await joinOrg(db, email, user.display, body.code, body.key, 'qr');
    return json({ ok: true, already: r.already, org: { id: r.org.id, code: r.org.code, name: orgName(r.org) } });
  }
  // 公司申請確認（v1.24.0）：申請人選公司送出、查看、取消
  if (seg[1] === 'apply' && seg.length === 2) return await handleMyApply({ db, method, body, email, isMember: !!myRow && myRow.org_id !== DEF_ORG });
  // 總覽：我屬於哪家企業、我管理的企業；系統管理員看到全部企業。names＝全部企業的名稱（客戶名片「所屬企業」欄用）
  if (method === 'GET' && seg.length === 1) {
    const { results } = await db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM org_members m WHERE m.org_id = o.id AND m.deleted = 0) AS n
      FROM orgs o WHERE o.deleted = 0 ORDER BY o.created_at`).all();
    const names = Object.fromEntries(results.map(o => [o.id, orgName(o)]));
    const visible = isSys ? results : results.filter(o => myRow && o.id === myRow.org_id);
    let pending = 0;
    if (myRow && myRow.role === 'admin') pending = (await db.prepare("SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND deleted = 0 AND rv_state = 'pending'").bind(myRow.org_id).first()).n;
    const applies = isSys ? await applyCounts(db) : myRow && myRow.role === 'admin' ? await applyCounts(db, myRow.org_id) : {};
    return json({ applies, orgs: visible.map(o => ({ id: o.id, code: o.code, name: orgName(o), members: o.n, logo: o.logo ? `/api/public/org-logo/${o.id}?v=${o.updated_at}` : '', created_at: o.created_at })),
      names, mine: myRow ? { org_id: myRow.org_id, role: myRow.role, def: myRow.org_id === DEF_ORG } : null, sys: isSys, langs: LANGS, pending });
  }
  // 系統管理員：新增企業
  if (method === 'POST' && seg.length === 1) {
    if (!isSys) throw new HttpError(403, '僅系統管理員可以新增企業');
    const code = str(body.code, 20).toLowerCase(), e = codeError(code); if (e) throw new HttpError(400, e);
    const names = cleanNames(body.names); if (!names.some(n => n.name)) throw new HttpError(400, '請填寫企業名稱');
    if (await db.prepare('SELECT 1 AS x FROM orgs WHERE code = ?').bind(code).first()) throw new HttpError(409, '這個企業代碼已經有人使用，請換一個');
    const id = await createOrg(db, { code, names, addrs: cleanAddrs(body.addrs), by: email });
    await audit(db, email, 'org_create', code, { names });
    return json({ id }, 201);
  }

  const org = await db.prepare('SELECT * FROM orgs WHERE id = ? AND deleted = 0').bind(String(seg[1] || '')).first();
  const isMember = !!org && !!myRow && myRow.org_id === org.id;
  // 不是這家企業的人（也不是系統管理員）一律 404，不透露企業是否存在
  if (!org || (!isMember && !isSys)) throw new HttpError(404, '找不到這家企業');
  const manage = isSys || (isMember && myRow.role === 'admin');
  const needManage = () => { if (!manage) throw new HttpError(403, '只有公司名片管理員可以執行'); };
  const touchOrg = () => db.prepare('UPDATE orgs SET updated_at = ?, updated_by = ? WHERE id = ?').bind(Math.max(now(), org.updated_at + 1), email, org.id).run();
  const units = async (all) => (await db.prepare(`SELECT * FROM org_units WHERE org_id = ? ${all ? '' : 'AND deleted = 0'} ORDER BY sort, updated_at`).bind(org.id).all()).results.map(unitOut);
  const statuses = async () => (await db.prepare('SELECT * FROM org_statuses WHERE org_id = ? ORDER BY sort, created_at').bind(org.id).all()).results.map(statusOut);
  const groups = async () => (await db.prepare('SELECT * FROM org_groups WHERE org_id = ? ORDER BY deleted, name').bind(org.id).all()).results.map(groupOut);
  const sub = seg[2] || '';

  // 企業詳細資料：人員都可以看（加入金鑰只給管理員）
  if (method === 'GET' && seg.length === 2) {
    // 一般人員也拿得到群組名稱（設定自己名片的分享對象用），但看不到成員名單
    const gs = await groups();
    return json({ org: orgOut(org, manage), units: await units(manage), statuses: await statuses(),
      editors: manage ? cleanEditors(parse(org.card_editors, {})) : undefined,
      groups: manage ? gs : gs.filter(g => !g.deleted).map(g => ({ id: g.id, name: g.name })),
      manage, me: isMember ? { role: myRow.role } : null, langs: LANGS });
  }
  // 修改企業資料（代碼也可以改；改代碼後舊的 QR code 失效）
  if (method === 'PUT' && seg.length === 2) {
    needManage();
    if (Number(body._v) !== org.updated_at) throw new HttpError(409, '企業資料剛被別人修改過，請重新開啟後再改');
    const code = body.code === undefined ? org.code : str(body.code, 20).toLowerCase();
    const e = codeError(code); if (e) throw new HttpError(400, e);
    if (code !== org.code && await db.prepare('SELECT 1 AS x FROM orgs WHERE code = ? AND id <> ?').bind(code, org.id).first()) throw new HttpError(409, '這個企業代碼已經有人使用，請換一個');
    const names = cleanNames(body.names); if (!names.some(n => n.name)) throw new HttpError(400, '請至少填寫一個企業名稱');
    const web = str(body.web, 300), mail = str(body.email, 200).toLowerCase(), taxid = str(body.taxid, 20);
    if (web && !/^https?:\/\/\S+\.\S+$/i.test(web)) throw new HttpError(400, '網站網址格式不正確（需以 https:// 開頭）');
    if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) throw new HttpError(400, 'Email 格式不正確');
    if (taxid && !/^\d{8}$/.test(taxid)) throw new HttpError(400, '統一編號需為 8 位數字');
    const t = Math.max(now(), org.updated_at + 1);
    const res = await db.prepare(`UPDATE orgs SET code = ?, names = ?, addrs = ?, tel = ?, fax = ?, web = ?, email = ?, taxid = ?, note = ?, join_open = ?,
      updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?`)
      .bind(code, JSON.stringify(names), JSON.stringify(cleanAddrs(body.addrs)), str(body.tel, 60), str(body.fax, 60), web, mail, taxid, str(body.note, 1000),
        body.join_open === undefined ? org.join_open : (body.join_open ? 1 : 0), t, email, org.id, org.updated_at).run();
    if (!res.meta.changes) throw new HttpError(409, '企業資料剛被別人修改過，請重新開啟後再改');
    await audit(db, email, 'org_update', code, { from: code !== org.code ? org.code : undefined, names });
    return json({ org: orgOut(await db.prepare('SELECT * FROM orgs WHERE id = ?').bind(org.id).first(), true) });
  }
  // 系統管理員：刪除企業（刪除標記；代碼保留不可再用；標章立即消失）
  if (method === 'DELETE' && seg.length === 2) {
    if (!isSys) throw new HttpError(403, '僅系統管理員可以刪除企業');
    if (org.id === DEF_ORG) throw new HttpError(400, '預設公司不能刪除');
    const t = now();
    await db.batch([
      db.prepare('UPDATE orgs SET deleted = 1, updated_at = ?, updated_by = ? WHERE id = ?').bind(t, email, org.id),
      // 人員一併標記移除，才能加入其他企業（資料保留，不真的刪掉）
      db.prepare('UPDATE org_members SET deleted = 1, deleted_at = ?, deleted_by = ?, updated_at = ?, updated_by = ? WHERE org_id = ? AND deleted = 0').bind(t, email, t, email, org.id),
    ]);
    await audit(db, email, 'org_delete', org.code);
    return json({ ok: true });
  }
  // 重新產生加入金鑰（舊 QR code 立即失效）
  if (sub === 'key' && method === 'POST' && seg.length === 3) {
    needManage();
    const k = joinKey(), t = Math.max(now(), org.updated_at + 1);
    await db.prepare('UPDATE orgs SET join_key = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(k, t, email, org.id).run();
    await audit(db, email, 'org_key', org.code);
    return json({ join_key: k, _v: t });
  }
  // logo：上傳圖片（內容直接放在請求本文）／移除
  if (sub === 'logo' && seg.length === 3 && (method === 'POST' || method === 'DELETE')) {
    needManage();
    let id = '';
    if (method === 'POST') {
      const { mime, buf } = await readImageBody(request);
      id = randId();
      await idb.prepare('INSERT INTO images (id, mime, size, data, created_at, created_by, orig, kind) VALUES (?,?,?,?,?,?,?,?)')
        .bind(id, mime, buf.length, buf, Date.now(), email, '', 'logo').run();
    }
    const t = Math.max(now(), org.updated_at + 1);
    await db.prepare('UPDATE orgs SET logo = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(id, t, email, org.id).run();
    if (org.logo && org.logo !== id && !(await db.prepare('SELECT 1 AS x FROM orgs WHERE logo = ?').bind(org.logo).first()))
      await idb.prepare("DELETE FROM images WHERE id = ? AND kind = 'logo'").bind(org.logo).run();
    await audit(db, email, 'org_logo', org.code, { removed: !id });
    return json({ logo: id ? `/api/public/org-logo/${org.id}?v=${t}` : '', _v: t });
  }

  // ---- 公司申請確認（v1.24.0）----
  if (sub === 'applies') { needManage(); return await handleApplies({ db, org, seg, method, body, email }); }

  // ---- 客戶名片維護人員（v1.22.0）：指定群組或個人可以新增、修改、刪除本公司的客戶名片 ----
  if (sub === 'editors' && seg.length === 3 && method === 'PUT') {
    needManage();
    if (body._v !== undefined && Number(body._v) !== org.updated_at) throw new HttpError(409, '企業資料剛被別人修改過，請重新開啟後再改');
    const ed = cleanEditors(body);
    const { results: ms } = await db.prepare('SELECT email FROM org_members WHERE org_id = ? AND deleted = 0').bind(org.id).all();
    const mem = new Set(ms.map(r => r.email));
    const bad = ed.people.filter(e => !mem.has(e));
    if (bad.length) throw new HttpError(400, `這些人不是本公司人員：${bad.join('、')}`);
    const { results: gs } = await db.prepare('SELECT id FROM org_groups WHERE org_id = ? AND deleted = 0').bind(org.id).all();
    const gid = new Set(gs.map(r => r.id));
    ed.groups = ed.groups.filter(g => gid.has(g));
    const t = Math.max(now(), org.updated_at + 1);
    await db.prepare('UPDATE orgs SET card_editors = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(JSON.stringify(ed), t, email, org.id).run();
    await audit(db, email, 'org_editors', org.code, ed);
    return json({ editors: ed, _v: t });
  }

  // ---- 組織（分公司、部門）----
  if (sub === 'units') {
    needManage();
    const uid = seg[3];
    const read = (b, old = {}) => {
      const type = b.type === 'branch' ? 'branch' : b.type === 'dept' ? 'dept' : (old.type || 'dept');
      const names = cleanNames(b.names);
      if (!names.some(n => n.name)) throw new HttpError(400, type === 'branch' ? '請填寫分公司名稱' : '請填寫部門名稱');
      return { type, names, addrs: type === 'branch' ? cleanAddrs(b.addrs) : [], parent_id: str(b.parent_id, 40), tel: str(b.tel, 60), fax: str(b.fax, 60),
        sort: Math.max(0, Math.min(99999, parseInt(b.sort, 10) || 0)) };
    };
    const checkParent = async (pid, selfId) => {
      if (!pid) return;
      // 上層必須是同企業、沒刪除；不可以把自己（或自己的下層）設成上層
      const all = (await db.prepare('SELECT id, parent_id FROM org_units WHERE org_id = ? AND deleted = 0').bind(org.id).all()).results;
      const map = new Map(all.map(u => [u.id, u.parent_id]));
      if (!map.has(pid)) throw new HttpError(400, '上層單位不存在');
      for (let p = pid, i = 0; p && i < 50; p = map.get(p), i++) if (p === selfId) throw new HttpError(400, '不可以把單位放到自己底下');
    };
    if (method === 'POST' && seg.length === 3) {
      const u = read(body); await checkParent(u.parent_id, null);
      const id = randId(), t = now();
      await db.prepare('INSERT INTO org_units (id, org_id, parent_id, type, names, addrs, tel, fax, sort, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id, org.id, u.parent_id, u.type, JSON.stringify(u.names), JSON.stringify(u.addrs), u.tel, u.fax, u.sort, t, email).run();
      await audit(db, email, 'org_unit_create', org.code, { id, type: u.type, names: u.names });
      return json({ units: await units(true) }, 201);
    }
    const old = uid && await db.prepare('SELECT * FROM org_units WHERE id = ? AND org_id = ?').bind(uid, org.id).first();
    if (!old) throw new HttpError(404, '找不到這個單位');
    if (method === 'PUT' && seg.length === 4) {
      if (Number(body._v) !== old.updated_at) throw new HttpError(409, '這個單位剛被別人修改過，請重新開啟後再改');
      const u = read(body, old); await checkParent(u.parent_id, old.id);
      const res = await db.prepare(`UPDATE org_units SET parent_id = ?, type = ?, names = ?, addrs = ?, tel = ?, fax = ?, sort = ?, updated_at = ?, updated_by = ?
        WHERE id = ? AND updated_at = ?`).bind(u.parent_id, u.type, JSON.stringify(u.names), JSON.stringify(u.addrs), u.tel, u.fax, u.sort,
        Math.max(now(), old.updated_at + 1), email, old.id, old.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '這個單位剛被別人修改過，請重新開啟後再改');
      await audit(db, email, 'org_unit_update', org.code, { id: old.id, names: u.names });
      return json({ units: await units(true) });
    }
    if ((method === 'DELETE' && seg.length === 4) || (method === 'POST' && seg[4] === 'restore' && seg.length === 5)) {
      const del = method === 'DELETE' ? 1 : 0;
      if (!del && old.parent_id && !(await db.prepare('SELECT 1 AS x FROM org_units WHERE id = ? AND deleted = 0').bind(old.parent_id).first()))
        throw new HttpError(400, '上層單位已刪除，請先還原上層單位');
      await db.prepare('UPDATE org_units SET deleted = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(del, Math.max(now(), old.updated_at + 1), email, old.id).run();
      await audit(db, email, del ? 'org_unit_delete' : 'org_unit_restore', org.code, { id: old.id, name: unitName(old) });
      return json({ units: await units(true) });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // ---- 人員狀態（CRUD，刪除只做標記）----
  if (sub === 'statuses') {
    needManage();
    const sid = seg[3];
    const read = b => {
      const name = str(b.name, 30); if (!name) throw new HttpError(400, '請輸入狀態名稱');
      return { name, color: ORG_COLORS.includes(b.color) ? b.color : 'gray', card_active: b.card_active === false || b.card_active === 0 ? 0 : 1,
        sort: Math.max(0, Math.min(99999, parseInt(b.sort, 10) || 0)), note: str(b.note, 300) };
    };
    const dup = async (name, except) => db.prepare('SELECT 1 AS x FROM org_statuses WHERE org_id = ? AND deleted = 0 AND lower(name) = lower(?) AND id <> ?').bind(org.id, name, except || '').first();
    if (method === 'POST' && seg.length === 3) {
      const s = read(body); if (await dup(s.name)) throw new HttpError(409, '已經有同名的狀態');
      const t = now();
      await db.prepare('INSERT INTO org_statuses (id, org_id, name, color, card_active, sort, note, created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind(randId(), org.id, s.name, s.color, s.card_active, s.sort, s.note, t, t, email).run();
      await audit(db, email, 'org_status_create', org.code, s);
      return json({ statuses: await statuses() }, 201);
    }
    const old = sid && await db.prepare('SELECT * FROM org_statuses WHERE id = ? AND org_id = ?').bind(sid, org.id).first();
    if (!old) throw new HttpError(404, '找不到這個狀態');
    if (method === 'PUT' && seg.length === 4) {
      if (Number(body._v) !== old.updated_at) throw new HttpError(409, '這個狀態剛被別人修改過，請重新開啟後再改');
      const s = read(body); if (await dup(s.name, old.id)) throw new HttpError(409, '已經有同名的狀態');
      const res = await db.prepare('UPDATE org_statuses SET name = ?, color = ?, card_active = ?, sort = ?, note = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?')
        .bind(s.name, s.color, s.card_active, s.sort, s.note, Math.max(now(), old.updated_at + 1), email, old.id, old.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '這個狀態剛被別人修改過，請重新開啟後再改');
      await audit(db, email, 'org_status_update', org.code, { id: old.id, ...s });
      return json({ statuses: await statuses() });
    }
    if ((method === 'DELETE' && seg.length === 4) || (method === 'POST' && seg[4] === 'restore' && seg.length === 5)) {
      const del = method === 'DELETE' ? 1 : 0;
      if (!del && await dup(old.name, old.id)) throw new HttpError(409, '已經有同名的狀態，請先改名再還原');
      // 刪除只做標記：用這個狀態的人保持原狀（名片是否有效照舊），清單會標示「已刪除的狀態」，新加入的人不會用到它
      await db.prepare('UPDATE org_statuses SET deleted = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(del, Math.max(now(), old.updated_at + 1), email, old.id).run();
      await audit(db, email, del ? 'org_status_delete' : 'org_status_restore', org.code, { id: old.id, name: old.name });
      return json({ statuses: await statuses() });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // ---- 分享群組 ----
  if (sub === 'groups') {
    needManage();
    const gid = seg[3];
    const read = async b => {
      const name = str(b.name, 40); if (!name) throw new HttpError(400, '請輸入群組名稱');
      const want = [...new Set((Array.isArray(b.members) ? b.members : []).map(x => String(x).trim().toLowerCase()).filter(Boolean))];
      const ok = new Set((await db.prepare('SELECT email FROM org_members WHERE org_id = ? AND deleted = 0').bind(org.id).all()).results.map(r => r.email));
      return { name, note: str(b.note, 300), members: want.filter(x => ok.has(x)).slice(0, 2000) };
    };
    if (method === 'GET' && seg.length === 3) return json({ groups: await groups() });
    if (method === 'POST' && seg.length === 3) {
      const g = await read(body), t = now();
      await db.prepare('INSERT INTO org_groups (id, org_id, name, note, members, created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)')
        .bind(randId(), org.id, g.name, g.note, JSON.stringify(g.members), t, t, email).run();
      await audit(db, email, 'org_group_create', org.code, { name: g.name, n: g.members.length });
      return json({ groups: await groups() }, 201);
    }
    const old = gid && await db.prepare('SELECT * FROM org_groups WHERE id = ? AND org_id = ?').bind(gid, org.id).first();
    if (!old) throw new HttpError(404, '找不到這個群組');
    if (method === 'PUT' && seg.length === 4) {
      if (Number(body._v) !== old.updated_at) throw new HttpError(409, '這個群組剛被別人修改過，請重新開啟後再改');
      const g = await read(body);
      const res = await db.prepare('UPDATE org_groups SET name = ?, note = ?, members = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?')
        .bind(g.name, g.note, JSON.stringify(g.members), Math.max(now(), old.updated_at + 1), email, old.id, old.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '這個群組剛被別人修改過，請重新開啟後再改');
      await audit(db, email, 'org_group_update', org.code, { name: g.name, n: g.members.length });
      return json({ groups: await groups() });
    }
    if ((method === 'DELETE' && seg.length === 4) || (method === 'POST' && seg[4] === 'restore' && seg.length === 5)) {
      const del = method === 'DELETE' ? 1 : 0;
      await db.prepare('UPDATE org_groups SET deleted = ?, updated_at = ?, updated_by = ? WHERE id = ?').bind(del, Math.max(now(), old.updated_at + 1), email, old.id).run();
      await audit(db, email, del ? 'org_group_delete' : 'org_group_restore', org.code, { name: old.name });
      return json({ groups: await groups() });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // ---- 人員 ----
  if (sub === 'members') {
    const target = seg[3] ? String(seg[3]).toLowerCase() : '';
    // 清單（管理員）：含已移除的人、帳號狀態、我的名片與審查狀態
    if (method === 'GET' && seg.length === 3) {
      needManage();
      const { results } = await db.prepare(`SELECT m.*, u.username, u.display AS u_display, u.status AS u_status, c.slug, c.data AS c_data, c.published, c.updated_at AS c_v
        FROM org_members m LEFT JOIN users u ON u.email = m.email LEFT JOIN my_cards c ON c.email = m.email WHERE m.org_id = ? ORDER BY m.deleted, m.joined_at`).bind(org.id).all();
      const out = [];
      for (const r of results) {
        const cd = parse(r.c_data, {}) || {};
        let review = r.rv_state;
        if (review === 'approved' && (!r.c_data || r.rv_hash !== await cardHash(r.c_data))) review = 'changed';
        out.push({ email: r.email, username: r.username || '', display: r.display || r.u_display || '', account: r.u_status || '', role: r.role,
          unit_id: r.unit_id, title: r.title, emp_no: r.emp_no, phone: r.phone, note: r.note, status_id: r.status_id, join_via: r.join_via,
          joined_at: r.joined_at, left_at: r.left_at, deleted: !!r.deleted, deleted_at: r.deleted_at, deleted_by: r.deleted_by,
          review, rv_at: r.rv_at, rv_req_at: r.rv_req_at, rv_by: r.rv_by, rv_note: r.rv_note, share: cleanShare(parse(r.share, {})),
          card: r.slug ? { slug: r.slug, name: cd.name || cd.ename || '', title: cd.title || '', dept: cd.dept || '', company: cd.company || '',
            mobile: cd.mobile || '', email: cd.email || '', photo: cd.photo || '', published: !!r.published, _cv: r.c_v } : null,
          _v: r.updated_at });
      }
      return json({ members: out });
    }
    // 加入人員：用帳號名稱或 Email 指定已存在的帳號（不列出系統的帳號清單）
    if (method === 'POST' && seg.length === 3) {
      needManage();
      const who = str(body.who, 200);
      if (!who) throw new HttpError(400, '請輸入帳號名稱或 Email');
      const u = await db.prepare('SELECT email, display, status FROM users WHERE email = ? OR (username = ? COLLATE NOCASE AND username <> \'\')').bind(who.toLowerCase(), who).first();
      if (!u) throw new HttpError(404, '找不到這個帳號（請確認帳號名稱或 Email，對方需先申請帳號，或請對方掃描企業 QR code 加入）');
      const cur = await db.prepare('SELECT org_id FROM org_members WHERE email = ? AND deleted = 0').bind(u.email).first();
      if (cur && cur.org_id === org.id) throw new HttpError(409, '這個人已經是本企業的人員');
      if (cur && cur.org_id !== DEF_ORG) throw new HttpError(409, '這個人目前屬於其他企業，一個帳號同時只能屬於一家企業');
      const t = now(), st = await defaultStatus(db, org.id), r = body.role === 'admin' ? 'admin' : 'member';
      if (cur) await leaveDefault(db, u.email, email);
      const old = await db.prepare('SELECT 1 AS x FROM org_members WHERE org_id = ? AND email = ?').bind(org.id, u.email).first();
      if (old) await db.prepare(`UPDATE org_members SET deleted = 0, deleted_at = 0, deleted_by = '', role = ?, status_id = ?, left_at = 0, join_via = 'added', joined_at = ?,
        rv_state = '', rv_hash = '', updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?`).bind(r, st, t, t, email, org.id, u.email).run();
      else await db.prepare(`INSERT INTO org_members (org_id, email, role, display, status_id, join_via, joined_at, updated_at, updated_by) VALUES (?,?,?,?,?,'added',?,?,?)`)
        .bind(org.id, u.email, r, u.display, st, t, t, email).run();
      if (org.id !== DEF_ORG) await clearApplies(db, u.email);
      await audit(db, email, 'org_member_add', org.code, { email: u.email, role: r });
      return json({ ok: true, email: u.email }, 201);
    }
    const m = target && await db.prepare('SELECT * FROM org_members WHERE org_id = ? AND email = ?').bind(org.id, target).first();
    if (!m) throw new HttpError(404, '找不到這個人員');
    // 分享設定：管理員或本人可以改
    if (seg[4] === 'share' && method === 'PUT' && seg.length === 5) {
      if (!manage && target !== email) throw new HttpError(403, '只能設定自己的名片分享');
      if (m.deleted) throw new HttpError(400, '這個人員已被移除');
      const s = cleanShare(body);
      if (s.mode === 'groups') {
        const ok = new Set((await db.prepare('SELECT id FROM org_groups WHERE org_id = ? AND deleted = 0').bind(org.id).all()).results.map(r => r.id));
        s.groups = s.groups.filter(g => ok.has(g)); if (!s.groups.length) throw new HttpError(400, '請至少選一個群組');
      }
      if (s.mode === 'people') {
        const ok = new Set((await db.prepare('SELECT email FROM org_members WHERE org_id = ? AND deleted = 0').bind(org.id).all()).results.map(r => r.email));
        s.people = s.people.filter(p => ok.has(p) && p !== target); if (!s.people.length) throw new HttpError(400, '請至少選一個人');
      }
      await db.prepare('UPDATE org_members SET share = ?, updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?')
        .bind(JSON.stringify(s), Math.max(now(), m.updated_at + 1), email, org.id, target).run();
      await audit(db, email, 'org_share', org.code, { email: target, ...s });
      return json({ share: s });
    }
    needManage();
    if (method === 'PUT' && seg.length === 4) {
      if (Number(body._v) !== m.updated_at) throw new HttpError(409, '這個人員的資料剛被別人修改過，請重新開啟後再改');
      if (m.deleted) throw new HttpError(400, '這個人員已被移除，請先還原');
      const unit = str(body.unit_id, 40), sid = str(body.status_id, 40);
      if (unit && !(await db.prepare('SELECT 1 AS x FROM org_units WHERE id = ? AND org_id = ? AND deleted = 0').bind(unit, org.id).first())) throw new HttpError(400, '部門／分公司不存在');
      const st = sid ? await db.prepare('SELECT * FROM org_statuses WHERE id = ? AND org_id = ?').bind(sid, org.id).first() : null;
      if (sid && (!st || (st.deleted && sid !== m.status_id))) throw new HttpError(400, '人員狀態不存在');
      const r = body.role === 'admin' ? 'admin' : 'member';
      const was = m.status_id ? await db.prepare('SELECT card_active FROM org_statuses WHERE id = ?').bind(m.status_id).first() : null;
      const wasActive = !was || !!was.card_active, isActive = !st || !!st.card_active;
      const left = !isActive && wasActive ? now() : isActive ? 0 : m.left_at;
      const res = await db.prepare(`UPDATE org_members SET display = ?, unit_id = ?, title = ?, emp_no = ?, phone = ?, note = ?, role = ?, status_id = ?, left_at = ?,
        updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ? AND updated_at = ?`)
        .bind(str(body.display, 50), unit, str(body.title, 60), str(body.emp_no, 30), str(body.phone, 50), str(body.note, 500), r, sid, left,
          Math.max(now(), m.updated_at + 1), email, org.id, target, m.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '這個人員的資料剛被別人修改過，請重新開啟後再改');
      await audit(db, email, 'org_member_update', org.code, { email: target, role: r, status: st ? st.name : '', card_active: isActive });
      return json({ ok: true });
    }
    // 移除人員（刪除標記，可還原）
    if (method === 'DELETE' && seg.length === 4) {
      if (m.deleted) return json({ ok: true });
      await db.prepare('UPDATE org_members SET deleted = 1, deleted_at = ?, deleted_by = ?, updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?')
        .bind(now(), email, Math.max(now(), m.updated_at + 1), email, org.id, target).run();
      await audit(db, email, 'org_member_remove', org.code, { email: target });
      return json({ ok: true });
    }
    if (method === 'POST' && seg[4] === 'restore' && seg.length === 5) {
      if (!m.deleted) return json({ ok: true });
      if (await db.prepare('SELECT 1 AS x FROM org_members WHERE email = ? AND deleted = 0 AND org_id <> ?').bind(target, DEF_ORG).first()) throw new HttpError(409, '這個人目前屬於其他企業，無法還原');
      await leaveDefault(db, target, email);
      await db.prepare("UPDATE org_members SET deleted = 0, deleted_at = 0, deleted_by = '', updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?")
        .bind(Math.max(now(), m.updated_at + 1), email, org.id, target).run();
      if (org.id !== DEF_ORG) await clearApplies(db, target);
      await audit(db, email, 'org_member_restore', org.code, { email: target });
      return json({ ok: true });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // ---- 名片審查：本人送審、管理員核准／退回 ----
  if (sub === 'review') {
    if (org.id === DEF_ORG) throw new HttpError(400, '預設公司不審查名片，請先選擇您的公司送請確認');
    if (method === 'POST' && seg.length === 3) {
      if (!isMember) throw new HttpError(403, '只有本企業的人員可以送審');
      const st = await memberState(db, email);
      if (st && st.disabled) throw new HttpError(400, '您的名片已被公司停用，無法送審');
      const c = await db.prepare('SELECT data FROM my_cards WHERE email = ?').bind(email).first();
      const d = parse(c && c.data, {}) || {};
      if (!c || !(d.name || d.ename)) throw new HttpError(400, '請先在「編輯名片」填好姓名並儲存，再送公司審查');
      await db.prepare("UPDATE org_members SET rv_state = 'pending', rv_req_at = ?, rv_note = '', updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?")
        .bind(now(), Math.max(now(), myRow.updated_at + 1), email, org.id, email).run();
      await audit(db, email, 'org_review_request', org.code);
      return json({ ok: true });
    }
    if (method === 'PUT' && seg.length === 4) {
      needManage();
      const target = String(seg[3]).toLowerCase();
      const m = await db.prepare('SELECT * FROM org_members WHERE org_id = ? AND email = ? AND deleted = 0').bind(org.id, target).first();
      if (!m) throw new HttpError(404, '找不到這個人員');
      const c = await db.prepare('SELECT data, updated_at FROM my_cards WHERE email = ?').bind(target).first();
      if (!c) throw new HttpError(400, '這個人還沒有建立名片');
      // 審查時看到的內容（_cv＝名片版本）與目前不同＝本人剛改過，要重新看過再核准
      if (body._cv !== undefined && Number(body._cv) !== c.updated_at) throw new HttpError(409, '這張名片在您審查時被本人修改過，請重新開啟確認內容後再審查');
      const okv = body.ok === true;
      if (okv) {
        const st = await memberState(db, target, c.data);
        if (st && st.disabled) throw new HttpError(400, `這個人的狀態是「${st.status.name}」（名片停用），不能核准`);
      }
      const note = str(body.note, 300);
      if (!okv && !note) throw new HttpError(400, '退回時請寫原因，讓對方知道要改什麼');
      await db.prepare('UPDATE org_members SET rv_state = ?, rv_hash = ?, rv_at = ?, rv_by = ?, rv_note = ?, updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?')
        .bind(okv ? 'approved' : 'rejected', okv ? await cardHash(c.data) : '', now(), email, note, Math.max(now(), m.updated_at + 1), email, org.id, target).run();
      await audit(db, email, okv ? 'org_review_approve' : 'org_review_reject', org.code, { email: target, note });
      return json({ ok: true });
    }
    // 管理員：撤銷標章
    if (method === 'DELETE' && seg.length === 4) {
      needManage();
      const target = String(seg[3]).toLowerCase();
      await db.prepare("UPDATE org_members SET rv_state = '', rv_hash = '', rv_at = ?, rv_by = ?, updated_at = ?, updated_by = ? WHERE org_id = ? AND email = ?")
        .bind(now(), email, now(), email, org.id, target).run();
      await audit(db, email, 'org_review_revoke', org.code, { email: target });
      return json({ ok: true });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // 預設公司的成員互相不認識：一般人員看不到別人的名單與名片
  const hideOthers = org.id === DEF_ORG && !manage;
  // 同企業的人員名單（只有姓名與帳號；設定「分享給指定個人」用，本企業人員都可以讀）
  if (sub === 'people' && method === 'GET' && seg.length === 3) {
    const { results } = await db.prepare(`SELECT m.email, m.display, u.display AS u_display, u.username FROM org_members m LEFT JOIN users u ON u.email = m.email
      WHERE m.org_id = ? AND m.deleted = 0 ${hideOthers ? 'AND m.email = ?' : ''} ORDER BY m.display`).bind(...(hideOthers ? [org.id, email] : [org.id])).all();
    return json({ people: results.map(r => ({ email: r.email, display: r.display || r.u_display || r.username || r.email.split('@')[0] })) });
  }
  // ---- 公司名片夾：依分享設定列出我看得到的同事名片（管理員與本人一律看得到） ----
  if (sub === 'cards' && method === 'GET' && seg.length === 3) {
    const myGroups = new Set((await db.prepare('SELECT id, members FROM org_groups WHERE org_id = ? AND deleted = 0').bind(org.id).all()).results
      .filter(g => parse(g.members, []).includes(email)).map(g => g.id));
    const { results } = await db.prepare(`SELECT m.*, s.name AS s_name, s.card_active, c.slug, c.data AS c_data, c.published, c.blocked, c.web
      FROM org_members m LEFT JOIN org_statuses s ON s.id = m.status_id JOIN my_cards c ON c.email = m.email WHERE m.org_id = ? AND m.deleted = 0`).bind(org.id).all();
    const out = [];
    for (const r of results) {
      const active = r.card_active === null || r.card_active === undefined ? true : !!r.card_active;
      const sh = cleanShare(parse(r.share, {}));
      const self = r.email === email;
      const can = manage || self || (active && (sh.mode === 'org' || (sh.mode === 'groups' && sh.groups.some(g => myGroups.has(g))) || (sh.mode === 'people' && sh.people.includes(email))));
      if (!can || (hideOthers && !self)) continue;
      const d = parse(r.c_data, {}) || {}, verified0 = r.c_data;
      // 同事看到的欄位依本人「網頁名片」的公開欄位設定（管理員與本人看得到全部）
      if (!manage && !self) { const show = (parse(r.web, {}) || {}).show || {}; for (const k of Object.keys(d)) if (show[k] === false) delete d[k]; }
      const verified = active && r.rv_state === 'approved' && r.rv_hash === await cardHash(verified0);
      out.push({ email: r.email, slug: r.slug, data: d, published: !!r.published && !r.blocked, unit_id: r.unit_id, member_title: r.title,
        status: r.s_name || '', active, verified, share: (manage || self) ? sh : undefined, self });
    }
    return json({ cards: out });
  }
  throw new HttpError(404, '找不到此功能');
}
