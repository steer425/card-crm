// v1.23.0：客戶名片的「相關日期」（公司共用）與「公司專案管理」。規則見 rules.md §16。
// 資料分類（rules.md §8、§15）：都屬於企業的正式資料，只有同企業的人看得到；修改一律帶開啟時的版本（_v），別人先改過回 409；刪除只做標記。
// 相關日期：客戶名片維護人員（或該名片的負責人）可以新增、修改、刪除；跟「重要日期提醒」（個人的）不同，全公司共用。
// 專案：名稱、起訖日期（沒有結束日期＝「產品」，長期維護）、目前狀態（可自訂）、維護人員（群組／個人）、相關客戶名片。
//   新增、刪除、指定維護人員：公司名片管理員；修改欄位與相關客戶：公司名片管理員或該專案的維護人員。
import '../public/remind-core.js';
import { HttpError, json, str, audit, randId } from './api.js';
import { cleanEditors } from './org.js';

const R = globalThis.RemindCore;
export const PROJECT_SCHEMA = [
  // 客戶名片的相關日期：kind＝birthday 生日／anniversary 結婚紀念日／custom 自訂（特殊紀念日）；lunar＝1 農曆；year＝0 不知道年份
  `CREATE TABLE IF NOT EXISTS card_dates (id TEXT PRIMARY KEY, org TEXT NOT NULL, card_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    month INTEGER NOT NULL, day INTEGER NOT NULL, year INTEGER NOT NULL DEFAULT 0, lunar INTEGER NOT NULL DEFAULT 0, repeat TEXT NOT NULL DEFAULT 'yearly',
    note TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_card_dates_org ON card_dates(org, card_id)`,
  // 專案：end_date＝''（沒有結束日期）就是「產品」；editors＝{groups, people}；cards＝相關客戶名片編號陣列
  `CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL, code TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', status_at INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '', editors TEXT NOT NULL DEFAULT '{"groups":[],"people":[]}', cards TEXT NOT NULL DEFAULT '[]',
    deleted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(org)`,
  // 專案狀態（每家企業自己定義）：刪除只做標記；已經用在專案上的狀態名稱照樣顯示
  `CREATE TABLE IF NOT EXISTS project_statuses (id TEXT PRIMARY KEY, org TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'gray',
    done INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS idx_project_statuses_org ON project_statuses(org)`,
];
const COLORS = ['gray', 'blue', 'green', 'orange', 'red', 'purple', 'teal'];
// done＝1 表示「結束」類的狀態（已完成、已取消），清單預設可以隱藏
const DEFAULT_PSTATUS = [['規劃中', 'gray', 0], ['進行中', 'blue', 0], ['暫停', 'orange', 0], ['已完成', 'green', 1], ['已取消', 'red', 1]];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const parse = (s, d) => { try { const o = JSON.parse(s); return o ?? d; } catch { return d; } };
const validDate = s => DATE_RE.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;

async function seedPStatuses(db, O, by) {
  const key = 'pstatus_seeded:' + O;
  if (await db.prepare('SELECT 1 AS x FROM settings WHERE key = ?').bind(key).first()) return;
  const now = Date.now();
  await db.batch([...DEFAULT_PSTATUS.map(([n, c, d], i) => db.prepare('INSERT INTO project_statuses (id, org, name, color, done, sort, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?)')
    .bind(randId(), O, n, c, d, (i + 1) * 10, now, by)),
  db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT DO NOTHING").bind(key)]);
}
const dateOut = r => ({ id: r.id, card_id: r.card_id, kind: r.kind, title: r.title, month: r.month, day: r.day, year: r.year, lunar: !!r.lunar,
  repeat: r.repeat, note: r.note, created_by: r.created_by, updated_by: r.updated_by, _v: r.updated_at });
const projOut = r => ({ id: r.id, name: r.name, code: r.code, start_date: r.start_date, end_date: r.end_date, product: !r.end_date, status: r.status,
  status_at: r.status_at, note: r.note, editors: cleanEditors(parse(r.editors, {})), cards: parse(r.cards, []), deleted: !!r.deleted,
  created_at: r.created_at, created_by: r.created_by, updated_by: r.updated_by, _v: r.updated_at });
const pstOut = r => ({ id: r.id, name: r.name, color: r.color, done: !!r.done, sort: r.sort, note: r.note, deleted: !!r.deleted, _v: r.updated_at });

function cleanDate(b) {
  const n = (v, d = 0) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : d; };
  return { kind: ['birthday', 'anniversary', 'custom'].includes(b.kind) ? b.kind : '', title: str(b.title, 60),
    month: n(b.month), day: n(b.day), year: n(b.year), lunar: b.lunar ? 1 : 0, repeat: b.repeat === 'once' ? 'once' : 'yearly', note: str(b.note, 1000) };
}

// /api/card-dates…、/api/projects…（登入且已核准；scope 由 api.js 算好）
export async function handleProjects({ db, seg, method, body, email, scope, url }) {
  const O = scope.org;
  if (!O) {
    if (method === 'GET' && seg.length === 1) return json(seg[0] === 'projects' ? { projects: [], statuses: [], can: {} } : { dates: [] });
    throw new HttpError(403, '您還沒有加入企業，看不到客戶資料');
  }
  const now = () => Date.now();
  const card = async id => await db.prepare('SELECT id, data FROM cards WHERE org = ? AND id = ? AND deleted = 0').bind(O, String(id || '')).first();
  // 名片的維護權：客戶名片維護人員，或這張名片的負責人
  const canCard = c => scope.edit || (!!c && parse(c.data, {}).owner === email);

  // ---------- 客戶名片相關日期 ----------
  if (seg[0] === 'card-dates') {
    if (method === 'GET' && seg.length === 1) {
      const cid = url.searchParams.get('card');
      const q = cid ? db.prepare('SELECT * FROM card_dates WHERE org = ? AND card_id = ? AND deleted = 0 ORDER BY month, day').bind(O, cid)
        : db.prepare('SELECT d.* FROM card_dates d JOIN cards c ON c.org = d.org AND c.id = d.card_id AND c.deleted = 0 WHERE d.org = ? AND d.deleted = 0 ORDER BY d.month, d.day').bind(O);
      return json({ dates: (await q.all()).results.map(dateOut) });
    }
    if (method === 'POST' && seg.length === 1) {
      const c = await card(body.card_id);
      if (!c) throw new HttpError(404, '名片不存在或已被刪除');
      if (!canCard(c)) throw new HttpError(403, '您不是客戶名片維護人員（也不是這張名片的負責人），只能查看');
      const d = cleanDate(body), e = R.validate({ ...d, person: c.id, advance: 0 }); if (e) throw new HttpError(400, e);
      const n = await db.prepare('SELECT COUNT(*) AS n FROM card_dates WHERE org = ? AND card_id = ? AND deleted = 0').bind(O, c.id).first();
      if (n.n >= 50) throw new HttpError(400, '每張名片最多 50 個相關日期');
      const id = randId(), t = now();
      await db.prepare(`INSERT INTO card_dates (id, org, card_id, kind, title, month, day, year, lunar, repeat, note, created_at, created_by, updated_at, updated_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, O, c.id, d.kind, d.title, d.month, d.day, d.year, d.lunar, d.repeat, d.note, t, email, t, email).run();
      await audit(db, email, 'card_date_create', c.id, d);
      return json({ date: dateOut(await db.prepare('SELECT * FROM card_dates WHERE id = ?').bind(id).first()) }, 201);
    }
    if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
      const cur = await db.prepare('SELECT * FROM card_dates WHERE id = ? AND org = ? AND deleted = 0').bind(seg[1], O).first();
      if (!cur) throw new HttpError(404, '找不到這個日期（可能已被刪除）');
      if (!canCard(await card(cur.card_id))) throw new HttpError(403, '您不是客戶名片維護人員（也不是這張名片的負責人），只能查看');
      const base = method === 'PUT' ? Number(body._v) : Number(url.searchParams.get('v'));
      if (base && base !== cur.updated_at) throw new HttpError(409, `這個日期剛被 ${cur.updated_by} 修改過，請重新開啟後再改`);
      const t = Math.max(now(), cur.updated_at + 1);
      if (method === 'DELETE') {
        await db.prepare('UPDATE card_dates SET deleted = 1, updated_at = ?, updated_by = ? WHERE id = ?').bind(t, email, cur.id).run();
        await audit(db, email, 'card_date_delete', cur.card_id, dateOut(cur));
        return json({ ok: true });
      }
      const d = cleanDate(body), e = R.validate({ ...d, person: cur.card_id, advance: 0 }); if (e) throw new HttpError(400, e);
      const res = await db.prepare(`UPDATE card_dates SET kind = ?, title = ?, month = ?, day = ?, year = ?, lunar = ?, repeat = ?, note = ?, updated_at = ?, updated_by = ?
        WHERE id = ? AND updated_at = ?`).bind(d.kind, d.title, d.month, d.day, d.year, d.lunar, d.repeat, d.note, t, email, cur.id, cur.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '這個日期剛被其他人修改過，請重新開啟後再改');
      await audit(db, email, 'card_date_update', cur.card_id, d);
      return json({ date: dateOut(await db.prepare('SELECT * FROM card_dates WHERE id = ?').bind(cur.id).first()) });
    }
    throw new HttpError(404, '找不到此功能');
  }

  // ---------- 專案管理 ----------
  await seedPStatuses(db, O, 'system');
  const statuses = async () => (await db.prepare('SELECT * FROM project_statuses WHERE org = ? ORDER BY sort, name').bind(O).all()).results.map(pstOut);
  const groupsOf = async () => (await db.prepare('SELECT id, members FROM org_groups WHERE org_id = ? AND deleted = 0').bind(O).all()).results
    .map(g => ({ id: g.id, members: parse(g.members, []) }));
  const isEditor = (p, gs) => { const ed = cleanEditors(parse(p.editors, {})); return ed.people.includes(email) || gs.some(g => ed.groups.includes(g.id) && g.members.includes(email)); };
  const needAdmin = () => { if (!scope.admin) throw new HttpError(403, '只有公司名片管理員可以執行'); };
  const cleanCards = async ids => {
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(x => String(x).trim()).filter(Boolean))].slice(0, 2000);
    if (!list.length) return [];
    const { results } = await db.prepare('SELECT id FROM cards WHERE org = ? AND deleted = 0 AND id IN (SELECT value FROM json_each(?))').bind(O, JSON.stringify(list)).all();
    const ok = new Set(results.map(r => r.id));
    return list.filter(x => ok.has(x));
  };
  const cleanEd = async v => {
    const ed = cleanEditors(v);
    const mem = new Set((await db.prepare('SELECT email FROM org_members WHERE org_id = ? AND deleted = 0').bind(O).all()).results.map(r => r.email));
    const bad = ed.people.filter(e => !mem.has(e));
    if (bad.length) throw new HttpError(400, `這些人不是本公司人員：${bad.join('、')}`);
    const gid = new Set((await groupsOf()).map(g => g.id));
    return { groups: ed.groups.filter(g => gid.has(g)), people: ed.people };
  };
  const readProj = async (b, old) => {
    const name = str(b.name ?? old?.name, 100); if (!name) throw new HttpError(400, '請輸入專案名稱');
    const start = str(b.start_date ?? old?.start_date, 10), end = str(b.end_date ?? old?.end_date, 10);
    if (start && !validDate(start)) throw new HttpError(400, '開始日期格式需為 yyyy-mm-dd');
    if (end && !validDate(end)) throw new HttpError(400, '結束日期格式需為 yyyy-mm-dd');
    if (start && end && end < start) throw new HttpError(400, '結束日期不能早於開始日期');
    const status = str(b.status ?? old?.status, 30);
    if (status && status !== old?.status && !(await db.prepare('SELECT 1 AS x FROM project_statuses WHERE org = ? AND name = ? AND deleted = 0').bind(O, status).first()))
      throw new HttpError(400, `沒有「${status}」這個專案狀態，請先到「專案狀態」新增`);
    return { name, code: str(b.code ?? old?.code, 40), start, end, status, note: str(b.note ?? old?.note, 4000) };
  };

  if (seg[0] === 'projects' && seg[1] === 'statuses') {
    if (method === 'GET' && seg.length === 2) return json({ statuses: await statuses() });
    needAdmin();
    const read = (b, old = {}) => {
      const name = str(b.name ?? old.name, 30).replace(/\s+/g, ' '); if (!name) throw new HttpError(400, '請輸入狀態名稱');
      return { name, color: COLORS.includes(b.color) ? b.color : (old.color || 'gray'), done: b.done === undefined ? (old.done || 0) : (b.done ? 1 : 0),
        sort: b.sort === undefined ? (old.sort || 0) : Math.max(0, Math.min(99999, parseInt(b.sort, 10) || 0)), note: str(b.note ?? old.note, 200) };
    };
    const dup = async (name, id) => !!(await db.prepare('SELECT 1 AS x FROM project_statuses WHERE org = ? AND name = ? AND deleted = 0 AND id <> ?').bind(O, name, id || '').first());
    if (method === 'POST' && seg.length === 2) {
      const s = read(body); if (await dup(s.name)) throw new HttpError(409, `專案狀態「${s.name}」已經存在`);
      if (body.sort === undefined) s.sort = ((await db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM project_statuses WHERE org = ?').bind(O).first()).m || 0) + 10;
      await db.prepare('INSERT INTO project_statuses (id, org, name, color, done, sort, note, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(randId(), O, s.name, s.color, s.done, s.sort, s.note, now(), email).run();
      await audit(db, email, 'project_status_create', s.name);
      return json({ statuses: await statuses() }, 201);
    }
    const cur = seg[2] && await db.prepare('SELECT * FROM project_statuses WHERE id = ? AND org = ?').bind(seg[2], O).first();
    if (!cur) throw new HttpError(404, '找不到這個專案狀態');
    if (method === 'PUT' && seg.length === 3) {
      if (Number(body._v) !== cur.updated_at) throw new HttpError(409, '這個狀態剛被別人修改過，請重新開啟後再改');
      const s = read(body, cur); if (await dup(s.name, cur.id)) throw new HttpError(409, `專案狀態「${s.name}」已經存在`);
      const stmts = [db.prepare('UPDATE project_statuses SET name = ?, color = ?, done = ?, sort = ?, note = ?, updated_at = ?, updated_by = ? WHERE id = ?')
        .bind(s.name, s.color, s.done, s.sort, s.note, Math.max(now(), cur.updated_at + 1), email, cur.id)];
      // 改名時，用這個狀態的專案一起改
      if (s.name !== cur.name) stmts.push(db.prepare('UPDATE projects SET status = ? WHERE org = ? AND status = ?').bind(s.name, O, cur.name));
      await db.batch(stmts);
      await audit(db, email, 'project_status_update', s.name, s.name !== cur.name ? { from: cur.name } : '');
      return json({ statuses: await statuses() });
    }
    if (method === 'DELETE' && seg.length === 3) {
      await db.prepare('UPDATE project_statuses SET deleted = 1, updated_at = ?, updated_by = ? WHERE id = ?').bind(Math.max(now(), cur.updated_at + 1), email, cur.id).run();
      await audit(db, email, 'project_status_delete', cur.name);
      return json({ statuses: await statuses() });
    }
    if (method === 'POST' && seg.length === 4 && seg[3] === 'restore') {
      if (await dup(cur.name, cur.id)) throw new HttpError(409, `已經有另一個「${cur.name}」，不能還原`);
      await db.prepare('UPDATE project_statuses SET deleted = 0, updated_at = ?, updated_by = ? WHERE id = ?').bind(Math.max(now(), cur.updated_at + 1), email, cur.id).run();
      await audit(db, email, 'project_status_restore', cur.name);
      return json({ statuses: await statuses() });
    }
    throw new HttpError(404, '找不到此功能');
  }

  if (seg[0] === 'projects') {
    if (method === 'GET' && seg.length === 1) {
      const all = url.searchParams.get('deleted') === '1' && scope.admin;
      const { results } = await db.prepare(`SELECT * FROM projects WHERE org = ? ${all ? '' : 'AND deleted = 0'} ORDER BY deleted, (end_date = '') DESC, start_date DESC, name`).bind(O).all();
      const gs = await groupsOf();
      return json({ projects: results.map(r => ({ ...projOut(r), can_edit: scope.admin || isEditor(r, gs) })), statuses: await statuses(),
        can: { create: scope.admin, admin: scope.admin } });
    }
    if (method === 'POST' && seg.length === 1) {
      needAdmin();
      const p = await readProj(body), ed = await cleanEd(body.editors), cs = await cleanCards(body.cards), t = now(), id = randId();
      await db.prepare(`INSERT INTO projects (id, org, name, code, start_date, end_date, status, status_at, note, editors, cards, created_at, created_by, updated_at, updated_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, O, p.name, p.code, p.start, p.end, p.status, p.status ? t : 0, p.note, JSON.stringify(ed), JSON.stringify(cs), t, email, t, email).run();
      await audit(db, email, 'project_create', p.name, { ...p, cards: cs.length });
      return json({ project: { ...projOut(await db.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first()), can_edit: true } }, 201);
    }
    const cur = seg[1] && await db.prepare('SELECT * FROM projects WHERE id = ? AND org = ?').bind(seg[1], O).first();
    if (!cur) throw new HttpError(404, '找不到這個專案');
    if (method === 'PUT' && seg.length === 2) {
      if (cur.deleted) throw new HttpError(400, '這個專案已刪除，請先還原');
      const gs = await groupsOf();
      if (!scope.admin && !isEditor(cur, gs)) throw new HttpError(403, '您不是這個專案的維護人員，只能查看');
      if (Number(body._v) !== cur.updated_at) throw new HttpError(409, `這個專案剛被 ${cur.updated_by} 修改過，請重新開啟後再改`);
      const p = await readProj(body, cur);
      // 維護人員只有公司名片管理員可以改（專案維護人員不能把自己以外的人加進來或移掉）
      const ed = scope.admin && body.editors !== undefined ? await cleanEd(body.editors) : cleanEditors(parse(cur.editors, {}));
      const cs = body.cards !== undefined ? await cleanCards(body.cards) : parse(cur.cards, []);
      const t = Math.max(now(), cur.updated_at + 1);
      const res = await db.prepare(`UPDATE projects SET name = ?, code = ?, start_date = ?, end_date = ?, status = ?, status_at = ?, note = ?, editors = ?, cards = ?,
        updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?`).bind(p.name, p.code, p.start, p.end, p.status, p.status !== cur.status ? t : cur.status_at,
        p.note, JSON.stringify(ed), JSON.stringify(cs), t, email, cur.id, cur.updated_at).run();
      if (!res.meta.changes) throw new HttpError(409, '這個專案剛被其他人修改過，請重新開啟後再改');
      await audit(db, email, 'project_update', p.name, { status: p.status, from: p.status !== cur.status ? cur.status : undefined, end: p.end, cards: cs.length });
      return json({ project: { ...projOut(await db.prepare('SELECT * FROM projects WHERE id = ?').bind(cur.id).first()), can_edit: true } });
    }
    if (method === 'DELETE' && seg.length === 2) {
      needAdmin();
      await db.prepare('UPDATE projects SET deleted = 1, updated_at = ?, updated_by = ? WHERE id = ?').bind(Math.max(now(), cur.updated_at + 1), email, cur.id).run();
      await audit(db, email, 'project_delete', cur.name);
      return json({ ok: true });
    }
    if (method === 'POST' && seg.length === 3 && seg[2] === 'restore') {
      needAdmin();
      await db.prepare('UPDATE projects SET deleted = 0, updated_at = ?, updated_by = ? WHERE id = ?').bind(Math.max(now(), cur.updated_at + 1), email, cur.id).run();
      await audit(db, email, 'project_restore', cur.name);
      return json({ ok: true });
    }
  }
  throw new HttpError(404, '找不到此功能');
}
