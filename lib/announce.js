// 系統公告（v1.27.0，rules.md §20）：所有已核准的人看得到「發布中」的公告；系統管理員可新增、修改、下架、再發布、刪除、還原。
// 逾期下架：查詢時比對伺服器時間，不需要排程；資料保留給管理員查。刪除只做標記。
// 每次上版自動發布：正式網站（環境變數 PROD_HOST）第一次有人使用新版本時，用 version.js 最上面一筆更新紀錄建立公告。
import '../public/version.js';
import { HttpError, json, audit, randId } from './api.js';

const DAY = 86400000;
export const ANN_DAYS = 3;   // 預設發布天數
export const ANN_SCHEMA = [
  // kind＝manual（管理員建立）／release（上版自動建立）；ver＝版本號，唯一，同一版只會有一則；rev＝修改次數（避免互相蓋掉）
  `CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'manual', ver TEXT UNIQUE,
    title TEXT NOT NULL, body TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, by_email TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS idx_announcements_end ON announcements(deleted, end_at)`,
];

let done = '';   // 這個執行個體已經檢查過的版本，不用每次都寫資料庫
async function releaseNotice(db, env, host) {
  const { version, log } = globalThis.AppVersion, c = log[0];
  if (!env.PROD_HOST || host !== env.PROD_HOST || done === version) return;
  if (c.v !== version) throw new Error('version.js 的 APP_VERSION 與 CHANGELOG 第一筆不一致');
  const now = Date.now();
  await db.prepare(`INSERT INTO announcements (id, kind, ver, title, body, start_at, end_at, by_email, created_at, updated_at)
    VALUES (?,'release',?,?,?,?,?,'system',?,?) ON CONFLICT(ver) DO NOTHING`)
    .bind(randId(), version, `系統更新 v${version}（${c.date}）`, c.items.map(x => '・' + x).join('\n'), now, now + ANN_DAYS * DAY, now, now).run();
  done = version;
}

function clean(b) {
  const title = String(b.title ?? '').trim(), body = String(b.body ?? '').trim();
  const start = b.start_at ?? Date.now(), end = b.end_at ?? start + ANN_DAYS * DAY;
  if (!title || title.length > 100) throw new HttpError(400, '標題請輸入 1～100 個字');
  if (!body || body.length > 5000) throw new HttpError(400, '內容請輸入 1～5000 個字');
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end > 4102444800000) throw new HttpError(400, '發布或下架時間不正確');
  if (end <= start) throw new HttpError(400, '下架時間要晚於發布時間');
  return { title, body, start, end };
}

// /api/announcements[?all=1]、/api/announcements/<id>、/api/announcements/<id>/restore
export async function handleAnnounce({ db, env, url, seg, method, body, email, role }) {
  const now = Date.now(), id = seg[1], admin = role === 'admin';
  if (method === 'GET' && seg.length === 1) {
    await releaseNotice(db, env, url.host).catch(e => console.error('releaseNotice', e));   // 自動公告失敗不影響使用
    const all = admin && url.searchParams.get('all') === '1';
    const { results } = all ? await db.prepare('SELECT * FROM announcements ORDER BY start_at DESC LIMIT 500').all()
      : await db.prepare('SELECT id, kind, ver, title, body, start_at, end_at, rev, deleted FROM announcements WHERE deleted = 0 AND start_at <= ? AND end_at > ? ORDER BY start_at DESC LIMIT 100').bind(now, now).all();
    return json({ rows: results, now });
  }
  if (!admin) throw new HttpError(403, '只有系統管理員可以管理公告');
  if (method === 'POST' && seg.length === 1) {
    const v = clean(body), nid = randId();
    await db.prepare('INSERT INTO announcements (id, title, body, start_at, end_at, by_email, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(nid, v.title, v.body, v.start, v.end, email, now, now).run();
    await audit(db, email, 'ann_create', v.title);
    return json({ id: nid }, 201);
  }
  const r = id && await db.prepare('SELECT * FROM announcements WHERE id = ?').bind(id).first();
  if (!r) throw new HttpError(404, '找不到這則公告');
  if (method === 'PUT' && seg.length === 2) {
    const v = clean(body);
    const u = await db.prepare('UPDATE announcements SET title = ?, body = ?, start_at = ?, end_at = ?, by_email = ?, updated_at = ?, rev = rev + 1 WHERE id = ? AND rev = ? AND deleted = 0')
      .bind(v.title, v.body, v.start, v.end, email, now, id, Number(body.rev) || 0).run();
    if (!u.meta.changes) throw new HttpError(409, '這則公告剛剛被其他人修改過，請重新開啟再改');
    await audit(db, email, 'ann_update', v.title);
    return json({ ok: true });
  }
  const restore = method === 'POST' && seg.length === 3 && seg[2] === 'restore';
  if (restore || (method === 'DELETE' && seg.length === 2)) {
    await db.prepare('UPDATE announcements SET deleted = ?, updated_at = ?, rev = rev + 1 WHERE id = ?').bind(restore ? 0 : 1, now, id).run();
    await audit(db, email, restore ? 'ann_restore' : 'ann_delete', r.title);
    return json({ ok: true });
  }
  throw new HttpError(404, '找不到此功能');
}
