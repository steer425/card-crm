// 重要日期提醒（v1.20.0）：對客戶名片（或自己輸入的對象）設定生日、結婚紀念日、自訂提醒，每年重複或只提醒一次，可提前通知。
// 資料分類（rules.md §8、§13）：提醒屬於「個人的資料」，只有建立的人看得到、改得到（管理者也不例外），任何角色都可以用。
// Google 行事曆整合：每個人一個私密的 iCal 訂閱網址 /api/cal/<權杖>.ics（不用登入，Google 會定期抓取）；可隨時重設權杖讓舊網址失效。
import '../public/remind-core.js';
import { HttpError, json, str, audit, randId } from './api.js';

const R = globalThis.RemindCore;
export const REMIND_SCHEMA = [
  // kind＝birthday／anniversary／custom；lunar＝1 農曆；repeat＝yearly／once；advance＝提前幾天通知；year＝0 表示不知道年份
  // person／company＝對象姓名與公司（指定客戶名片時另存一份，名片被刪除後仍看得到）；card_id＝客戶名片編號（可空白）
  `CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, email TEXT NOT NULL, card_id TEXT NOT NULL DEFAULT '',
    person TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    month INTEGER NOT NULL, day INTEGER NOT NULL, year INTEGER NOT NULL DEFAULT 0, lunar INTEGER NOT NULL DEFAULT 0,
    repeat TEXT NOT NULL DEFAULT 'yearly', advance INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_reminders_email ON reminders(email)`,
  // 行事曆訂閱權杖（每人一個）
  `CREATE TABLE IF NOT EXISTS cal_feeds (email TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_fetch INTEGER NOT NULL DEFAULT 0)`,
];
const MAX_PER_USER = 2000;
export const TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;

function clean(b) {
  const n = (v, d = 0) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : d; };
  return {
    card_id: str(b.card_id, 50), person: str(b.person, 100), company: str(b.company, 200),
    kind: ['birthday', 'anniversary', 'custom'].includes(b.kind) ? b.kind : '', title: str(b.title, 60),
    month: n(b.month), day: n(b.day), year: n(b.year), lunar: b.lunar ? 1 : 0,
    repeat: b.repeat === 'once' ? 'once' : 'yearly', advance: n(b.advance, 0), note: str(b.note, 1000),
  };
}
async function getToken(db, email, reset) {
  if (!reset) { const r = await db.prepare('SELECT token FROM cal_feeds WHERE email = ?').bind(email).first(); if (r) return r.token; }
  const token = randId() + randId().slice(0, 8);
  await db.prepare(`INSERT INTO cal_feeds (email, token, created_at) VALUES (?,?,?)
    ON CONFLICT(email) DO UPDATE SET token = excluded.token, created_at = excluded.created_at, last_fetch = 0`).bind(email, token, Date.now()).run();
  return token;
}
const feedOut = async (db, email, reset) => {
  const token = await getToken(db, email, reset);
  const f = await db.prepare('SELECT last_fetch FROM cal_feeds WHERE email = ?').bind(email).first();
  return { token, path: `/api/cal/${token}.ics`, last_fetch: f?.last_fetch || 0 };
};

// 登入後：/api/reminders…（任何角色；只讀寫自己的）
export async function handleReminders({ db, seg, method, body, email }) {
  const mine = async () => (await db.prepare('SELECT * FROM reminders WHERE email = ? ORDER BY month, day').bind(email).all()).results;
  if (seg[1] === 'feed' && seg.length === 2 && method === 'GET') return json({ feed: await feedOut(db, email) });
  if (seg[1] === 'feed' && seg[2] === 'reset' && seg.length === 3 && method === 'POST') {
    const feed = await feedOut(db, email, true);
    await audit(db, email, 'reminder_feed_reset', email);
    return json({ feed });
  }
  if (method === 'GET' && seg.length === 1) return json({ reminders: await mine() });
  if (method === 'POST' && seg.length === 1) {
    const d = clean(body), e = R.validate(d); if (e) throw new HttpError(400, e);
    const n = await db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE email = ?').bind(email).first();
    if (n.n >= MAX_PER_USER) throw new HttpError(400, `每個人最多 ${MAX_PER_USER} 個提醒，請先刪除不需要的提醒`);
    const id = randId(), now = Date.now();
    await db.prepare(`INSERT INTO reminders (id, email, card_id, person, company, kind, title, month, day, year, lunar, repeat, advance, note, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, email, d.card_id, d.person, d.company, d.kind, d.title, d.month, d.day, d.year, d.lunar,
      d.repeat, d.advance, d.note, now, now).run();
    await audit(db, email, 'reminder_create', d.person, { kind: d.kind, card: d.card_id });
    return json({ reminder: await db.prepare('SELECT * FROM reminders WHERE id = ?').bind(id).first() }, 201);
  }
  if (seg.length === 2 && (method === 'PUT' || method === 'DELETE')) {
    // 別人的提醒一律當作不存在（404），不透露是否存在
    const cur = await db.prepare('SELECT * FROM reminders WHERE id = ? AND email = ?').bind(seg[1], email).first();
    if (!cur) throw new HttpError(404, '找不到這個提醒（可能已被刪除）');
    if (method === 'DELETE') {
      await db.prepare('DELETE FROM reminders WHERE id = ?').bind(cur.id).run();
      await audit(db, email, 'reminder_delete', cur.person, { kind: cur.kind });
      return json({ ok: true });
    }
    // 同一個人在兩台裝置同時修改（rules.md §8）：_v＝開啟時的 updated_at
    if (body._v !== undefined && Number(body._v) !== cur.updated_at) throw new HttpError(409, '這個提醒剛在其他裝置修改過，請重新開啟後再編輯');
    const d = clean({ ...cur, ...body }), e = R.validate(d); if (e) throw new HttpError(400, e);
    const now = Math.max(Date.now(), cur.updated_at + 1);
    await db.prepare(`UPDATE reminders SET card_id=?, person=?, company=?, kind=?, title=?, month=?, day=?, year=?, lunar=?, repeat=?, advance=?, note=?, updated_at=?
      WHERE id = ?`).bind(d.card_id, d.person, d.company, d.kind, d.title, d.month, d.day, d.year, d.lunar, d.repeat, d.advance, d.note, now, cur.id).run();
    await audit(db, email, 'reminder_update', d.person, { kind: d.kind });
    return json({ reminder: await db.prepare('SELECT * FROM reminders WHERE id = ?').bind(cur.id).first() });
  }
  throw new HttpError(404, '找不到此功能');
}

// 不用登入：/api/cal/<權杖>.ics（Google 行事曆、Apple 行事曆、Outlook 訂閱用）
export async function serveCalendar(db, token) {
  const nf = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!TOKEN_RE.test(token)) return nf();
  const f = await db.prepare(`SELECT f.email, u.status FROM cal_feeds f JOIN users u ON u.email = f.email WHERE f.token = ?`).bind(token).first();
  if (!f || f.status !== 'approved') return nf();   // 帳號停用後網址立即失效
  const { results } = await db.prepare(`SELECT r.*, c.data AS cdata, c.deleted AS cdel FROM reminders r LEFT JOIN cards c ON c.id = r.card_id AND r.card_id <> ''
    AND c.org = (SELECT m.org_id FROM org_members m WHERE m.email = r.email AND m.deleted = 0)
    WHERE r.email = ?`).bind(f.email).all();
  const list = results.map(r => {
    let c = {}; if (r.cdata && !r.cdel) { try { c = JSON.parse(r.cdata) || {}; } catch {} }
    return { ...r, person: c.name || c.ename || r.person, company: c.company || r.company, phone: c.mobile || c.tel || '', line: c.line || '' };
  });
  const now = Date.now();
  await db.prepare('UPDATE cal_feeds SET last_fetch = ? WHERE token = ?').bind(now, token).run();
  return new Response(R.buildIcs(list), { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300',
    'Content-Disposition': 'inline; filename="reminders.ics"', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' } });
}
