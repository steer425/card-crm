// 名片 CRM API（Cloudflare Pages Functions + D1）
import { identify } from './auth.js';

const ROLES = ['admin', 'editor', 'viewer'];
const STATUSES = ['pending', 'approved', 'rejected', 'disabled'];
const CARD_KEYS = ['id', 'cat', 'company', 'abbr', 'name', 'ename', 'title', 'dept', 'tel', 'mobile', 'line', 'email', 'addr',
  'app', 'coop', 'r_dm', 'r_pro', 'r_sales', 'r_admin', 'r_fin', 'source', 'created', 'note'];
const ROLE_KEYS = ['r_dm', 'r_pro', 'r_sales', 'r_admin', 'r_fin'];
const DAILY_KEEP = 30, OTHER_KEEP = 20, CHUNK = 400000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, display TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '',
    dept TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'viewer',
    status TEXT NOT NULL DEFAULT 'pending', applied_at INTEGER NOT NULL DEFAULT 0, reviewed_by TEXT NOT NULL DEFAULT '',
    reviewed_at INTEGER NOT NULL DEFAULT 0, review_note TEXT NOT NULL DEFAULT '', last_seen INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_cards_updated ON cards(updated_at)`,
  `CREATE TABLE IF NOT EXISTS backups (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, day TEXT NOT NULL,
    created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL DEFAULT 0, chunks INTEGER NOT NULL DEFAULT 0)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_backups_daily ON backups(day) WHERE kind = 'daily'`,
  `CREATE TABLE IF NOT EXISTS backup_chunks (backup_id INTEGER NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (backup_id, seq))`,
  `CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, email TEXT NOT NULL,
    action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at)`,
];
let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  schemaReady = true;
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });
const taipeiDay = (t = Date.now()) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);

function adminEmails(env) {
  return String(env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}
async function audit(db, email, action, target = '', detail = '') {
  await db.prepare('INSERT INTO audit_log (at, email, action, target, detail) VALUES (?,?,?,?,?)')
    .bind(Date.now(), email, action, String(target), typeof detail === 'string' ? detail : JSON.stringify(detail)).run();
}
function str(v, max = 500) { return String(v ?? '').trim().slice(0, max); }

function cleanCard(input) {
  const d = {};
  for (const k of CARD_KEYS) d[k] = str(input[k], k === 'note' ? 4000 : 500);
  for (const k of ROLE_KEYS) d[k] = d[k] ? 'V' : '';
  d.id = d.id.replace(/^="?|"$/g, '');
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
const rowToCard = r => ({ ...JSON.parse(r.data), id: r.id, _v: r.updated_at, _by: r.updated_by });

async function nextId(db) {
  const { results } = await db.prepare('SELECT id FROM cards').all();
  let mx = 0;
  for (const r of results) { const n = parseInt(r.id, 10); if (!isNaN(n) && n > mx && n < 1000000) mx = n; }
  return String(mx + 1).padStart(5, '0');
}

// ---------- 備份 ----------
async function makeBackup(db, kind, by) {
  const { results } = await db.prepare('SELECT id, data, updated_at, updated_by FROM cards WHERE deleted = 0 ORDER BY id').all();
  const cards = results.map(r => { const c = rowToCard(r); delete c._v; delete c._by; return c; });
  const text = JSON.stringify(cards);
  const chunks = [];
  for (let i = 0; i < text.length; i += CHUNK) chunks.push(text.slice(i, i + CHUNK));
  if (!chunks.length) chunks.push('[]');
  const day = taipeiDay();
  const ins = await db.prepare(
    kind === 'daily'
      ? `INSERT INTO backups (kind, day, created_at, created_by, count, chunks) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`
      : `INSERT INTO backups (kind, day, created_at, created_by, count, chunks) VALUES (?,?,?,?,?,?) RETURNING id`
  ).bind(kind, day, Date.now(), by, cards.length, chunks.length).first();
  if (!ins) return null; // 今日已有每日備份（併發時另一個請求先寫入）
  await db.batch(chunks.map((c, i) => db.prepare('INSERT INTO backup_chunks (backup_id, seq, data) VALUES (?,?,?)').bind(ins.id, i, c)));
  // 保留期限
  const keep = kind === 'daily' ? DAILY_KEEP : OTHER_KEEP;
  const cond = kind === 'daily' ? "kind = 'daily'" : "kind <> 'daily'";
  const { results: old } = await db.prepare(`SELECT id FROM backups WHERE ${cond} ORDER BY created_at DESC LIMIT -1 OFFSET ?`).bind(keep).all();
  if (old.length) {
    await db.batch(old.flatMap(o => [
      db.prepare('DELETE FROM backup_chunks WHERE backup_id = ?').bind(o.id),
      db.prepare('DELETE FROM backups WHERE id = ?').bind(o.id)]));
  }
  return { id: ins.id, count: cards.length };
}
async function dailyBackupIfNeeded(db) {
  const has = await db.prepare("SELECT id FROM backups WHERE kind = 'daily' AND day = ?").bind(taipeiDay()).first();
  if (has) return;
  const any = await db.prepare('SELECT 1 AS x FROM cards LIMIT 1').first();
  if (!any) return;
  await makeBackup(db, 'daily', 'system');
}
async function readBackup(db, id) {
  const meta = await db.prepare('SELECT * FROM backups WHERE id = ?').bind(id).first();
  if (!meta) throw new HttpError(404, '找不到此備份');
  const { results } = await db.prepare('SELECT data FROM backup_chunks WHERE backup_id = ? ORDER BY seq').bind(id).all();
  return { meta, cards: JSON.parse(results.map(r => r.data).join('') || '[]') };
}

// ---------- 批次寫入名片 ----------
async function upsertMany(db, list, email) {
  const now = Date.now();
  const stmts = list.map(d => db.prepare(
    `INSERT INTO cards (id, data, updated_at, updated_by, deleted) VALUES (?,?,?,?,0)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by, deleted = 0`
  ).bind(d.id, JSON.stringify(d), now, email));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
}

// ---------- 主路由 ----------
export async function handle(request, env, ctx) {
  try {
    if (!env.DB) throw new HttpError(503, '尚未綁定 D1 資料庫（變數名稱需為 DB），請洽管理員。');
    const db = env.DB;
    await ensureSchema(db);
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    const method = request.method.toUpperCase();

    // 防 CSRF：所有寫入請求必須帶自訂標頭（一般表單無法偽造）
    if (method !== 'GET' && request.headers.get('X-CRM') !== '1') throw new HttpError(403, '請求來源不正確');

    const who = await identify(request, env);
    if (who.error) throw new HttpError(who.status, who.error);
    const email = who.email;

    let user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    if (!user && adminEmails(env).includes(email)) {
      await db.prepare(`INSERT INTO users (email, display, role, status, applied_at, reviewed_by, reviewed_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(email, email.split('@')[0], 'admin', 'approved', Date.now(), 'ADMIN_EMAILS', Date.now()).run();
      await audit(db, email, 'user_bootstrap_admin', email);
      user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
    }
    const body = method === 'GET' || method === 'DELETE' ? {} : await request.json().catch(() => { throw new HttpError(400, '資料格式錯誤'); });

    // ---- 不需核准即可用的端點 ----
    if (seg[0] === 'me' && method === 'GET') {
      if (user && user.status === 'approved') {
        if (Date.now() - user.last_seen > 300e3) await db.prepare('UPDATE users SET last_seen = ? WHERE email = ?').bind(Date.now(), email).run();
        ctx?.waitUntil?.(dailyBackupIfNeeded(db).catch(() => {}));
      }
      return json({ email, user: user ? publicUser(user) : null });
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
    const canEdit = role === 'admin' || role === 'editor';
    const needEdit = () => { if (!canEdit) throw new HttpError(403, '您沒有編輯權限'); };
    const needAdmin = () => { if (role !== 'admin') throw new HttpError(403, '僅管理員可執行'); };

    // 名片
    if (seg[0] === 'cards') {
      if (method === 'GET' && seg.length === 1) {
        const incremental = url.searchParams.has('since');
        const since = parseInt(url.searchParams.get('since') || '0', 10) || 0;
        const q = incremental
          ? db.prepare('SELECT * FROM cards WHERE updated_at > ? ORDER BY updated_at').bind(since)
          : db.prepare('SELECT * FROM cards WHERE deleted = 0');
        const { results } = await q.all();
        const cards = [], deleted = [];
        let maxV = since;
        for (const r of results) {
          if (r.updated_at > maxV) maxV = r.updated_at;
          if (r.deleted) deleted.push(r.id); else cards.push(rowToCard(r));
        }
        if (!incremental) { const m = await db.prepare('SELECT MAX(updated_at) AS m FROM cards').first(); maxV = m?.m || 0; }
        return json({ cards, deleted, version: maxV, full: !incremental });
      }
      if (method === 'POST' && seg[1] === 'import') {
        needAdmin();
        if (!Array.isArray(body.cards) || !body.cards.length) throw new HttpError(400, '沒有可匯入的名片');
        if (body.cards.length > 20000) throw new HttpError(400, '單次最多匯入 20000 筆');
        const list = [], errors = [];
        body.cards.forEach((c, i) => { const d = cleanCard(c); const e = validateCard(d); if (e) errors.push(`第 ${i + 1} 筆（${d.id || '無編號'}）：${e}`); else list.push(d); });
        if (errors.length && !body.skipInvalid) return json({ error: '部分資料有誤', errors: errors.slice(0, 50), errorCount: errors.length }, 400);
        const existing = new Set((await db.prepare('SELECT id FROM cards WHERE deleted = 0').all()).results.map(r => r.id));
        await makeBackup(db, 'pre-import', email);
        await upsertMany(db, list, email);
        const added = list.filter(d => !existing.has(d.id)).length;
        await audit(db, email, 'card_import', '', { added, updated: list.length - added, skipped: errors.length });
        return json({ ok: true, added, updated: list.length - added, skipped: errors.length });
      }
      if (method === 'POST' && seg.length === 1) {
        needEdit();
        const d = cleanCard(body);
        if (!d.id) d.id = await nextId(db);
        if (!d.created) d.created = taipeiDay().replace(/-/g, '');
        const err = validateCard(d); if (err) throw new HttpError(400, err);
        const ex = await db.prepare('SELECT deleted FROM cards WHERE id = ?').bind(d.id).first();
        if (ex && !ex.deleted) throw new HttpError(409, '名片編號已存在');
        await upsertMany(db, [d], email);
        await audit(db, email, 'card_create', d.id, d);
        const r = await db.prepare('SELECT * FROM cards WHERE id = ?').bind(d.id).first();
        return json({ card: rowToCard(r) }, 201);
      }
      if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
        needEdit();
        const id = seg[1];
        const cur = await db.prepare('SELECT * FROM cards WHERE id = ? AND deleted = 0').bind(id).first();
        if (!cur) throw new HttpError(404, '名片不存在或已被刪除');
        const base = method === 'PUT' ? Number(body._v) : Number(url.searchParams.get('v'));
        if (base && base !== cur.updated_at) throw new HttpError(409, `這張名片剛被 ${cur.updated_by} 修改過，請重新開啟後再編輯`);
        if (method === 'DELETE') {
          const now = Date.now();
          const res = await db.prepare('UPDATE cards SET deleted = 1, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?').bind(now, email, id, cur.updated_at).run();
          if (!res.meta.changes) throw new HttpError(409, '名片剛被其他人修改，請重新整理');
          await audit(db, email, 'card_delete', id, cur.data);
          return json({ ok: true });
        }
        const d = cleanCard({ ...body, id });
        const err = validateCard(d); if (err) throw new HttpError(400, err);
        const now = Math.max(Date.now(), cur.updated_at + 1);
        const res = await db.prepare('UPDATE cards SET data = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?')
          .bind(JSON.stringify(d), now, email, id, cur.updated_at).run();
        if (!res.meta.changes) throw new HttpError(409, '名片剛被其他人修改，請重新整理');
        await audit(db, email, 'card_update', id, d);
        const r = await db.prepare('SELECT * FROM cards WHERE id = ?').bind(id).first();
        return json({ card: rowToCard(r) });
      }
    }

    // 帳號管理（管理員）
    if (seg[0] === 'users') {
      needAdmin();
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT * FROM users ORDER BY (status = \'pending\') DESC, applied_at DESC').all();
        return json({ users: results.map(publicUser) });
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
          await db.prepare('DELETE FROM users WHERE email = ?').bind(target).run();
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
        const reviewed = ns !== u.status;
        await db.prepare('UPDATE users SET role = ?, status = ?, display = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE email = ?')
          .bind(nr, ns, display, note, reviewed ? email : u.reviewed_by, reviewed ? Date.now() : u.reviewed_at, target).run();
        const action = reviewed ? ({ approved: 'user_approve', rejected: 'user_reject', disabled: 'user_disable', pending: 'user_reset' }[ns]) : 'user_update';
        await audit(db, email, action, target, { role: nr, status: ns, note });
        return json({ ok: true });
      }
      if (method === 'POST' && seg.length === 1) {
        // 管理員直接加人（預先核准，對方第一次登入即可使用）
        const target = str(body.email, 200).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) throw new HttpError(400, 'Email 格式不正確');
        if (!ROLES.includes(body.role)) throw new HttpError(400, '角色不正確');
        const ex = await db.prepare('SELECT email FROM users WHERE email = ?').bind(target).first();
        if (ex) throw new HttpError(409, '此 Email 已存在');
        await db.prepare(`INSERT INTO users (email, display, role, status, applied_at, reviewed_by, reviewed_at) VALUES (?,?,?,'approved',?,?,?)`)
          .bind(target, str(body.display, 50), body.role, Date.now(), email, Date.now()).run();
        await audit(db, email, 'user_add', target, { role: body.role });
        return json({ ok: true }, 201);
      }
    }

    // 備份（管理員）
    if (seg[0] === 'backups') {
      needAdmin();
      if (method === 'GET' && seg.length === 1) {
        const { results } = await db.prepare('SELECT id, kind, day, created_at, created_by, count FROM backups ORDER BY created_at DESC').all();
        return json({ backups: results });
      }
      if (method === 'POST' && seg.length === 1) {
        const b = await makeBackup(db, 'manual', email);
        await audit(db, email, 'backup_create', b.id);
        return json({ ok: true, ...b }, 201);
      }
      if (method === 'GET' && seg.length === 2) {
        const { meta, cards } = await readBackup(db, Number(seg[1]));
        await audit(db, email, 'backup_download', meta.id);
        return json({ backup: { id: meta.id, kind: meta.kind, day: meta.day, created_at: meta.created_at, count: meta.count }, cards });
      }
      if (method === 'POST' && seg.length === 3 && seg[2] === 'restore') {
        const { meta, cards } = await readBackup(db, Number(seg[1]));
        const pre = await makeBackup(db, 'pre-restore', email);
        const now = Date.now();
        await db.prepare('UPDATE cards SET deleted = 1, updated_at = ?, updated_by = ? WHERE deleted = 0').bind(now, email).run();
        await upsertMany(db, cards.map(cleanCard).filter(d => d.id), email);
        await audit(db, email, 'backup_restore', meta.id, { count: cards.length, preRestoreBackup: pre?.id });
        return json({ ok: true, count: cards.length, preRestoreBackup: pre?.id });
      }
    }

    if (seg[0] === 'audit' && method === 'GET') {
      needAdmin();
      const { results } = await db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300').all();
      return json({ logs: results });
    }

    throw new HttpError(404, '找不到此功能');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: '伺服器錯誤：' + (e && e.message || e) }, 500);
  }
}

function publicUser(u) {
  return { email: u.email, display: u.display, company: u.company, dept: u.dept, phone: u.phone, reason: u.reason,
    role: u.role, status: u.status, applied_at: u.applied_at, reviewed_by: u.reviewed_by, reviewed_at: u.reviewed_at,
    review_note: u.review_note, last_seen: u.last_seen };
}
