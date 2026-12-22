// 公司申請確認（v1.24.0，rules.md §17）：個人先做好「我的名片」→ 選公司送出申請 → 該公司的公司名片管理員確認身分真偽、設定人員狀態，或否決。
// 申請中的人「不是」企業人員：確認之前看不到公司的客戶名片、公司名片夾等任何企業資料。
// hold＝暫停瀏覽：否決後公開的網頁名片／LINE 名片暫停瀏覽，顯示「名片確認中」；重新申請也不會先恢復，
// 要等有公司確認（或加入企業）、或否決的公司按「解除暫停」才恢復，避免被否決的人自己重送就能繼續公開。
import { HttpError, json, str, audit } from './api.js';
import { orgName, addMember, cardHash, memberState, orgChoices, DEF_ORG } from './org.js';

export const APPLY_SCHEMA = [
  // state＝pending 待確認／approved 已確認／rejected 已否決／cancelled 已取消；note＝申請人說明、reply＝管理員回覆（否決原因）
  `CREATE TABLE IF NOT EXISTS org_applies (org_id TEXT NOT NULL, email TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', hold INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '', reply TEXT NOT NULL DEFAULT '', req_at INTEGER NOT NULL, rv_at INTEGER NOT NULL DEFAULT 0, rv_by TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL, PRIMARY KEY (org_id, email))`,
  `CREATE INDEX IF NOT EXISTS idx_org_applies_email ON org_applies(email)`,
];
const parse = s => { try { const o = JSON.parse(s || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };

// 還不是企業人員的人目前的申請狀態（我的名片、公開網頁名片共用）。沒有待確認也沒有被暫停時回 null。已刪除的企業不算。
export async function applyState(db, email) {
  const { results } = await db.prepare(`SELECT a.*, o.code, o.names FROM org_applies a JOIN orgs o ON o.id = a.org_id AND o.deleted = 0
    WHERE a.email = ? AND (a.state = 'pending' OR a.hold = 1) ORDER BY a.updated_at DESC`).bind(email).all();
  if (!results.length) return null;
  const p = results.find(r => r.state === 'pending'), h = results.find(r => r.hold), x = p || h;
  return { state: x.state, hold: !!h, org: { id: x.org_id, name: orgName(x) }, note: x.note, req_at: x.req_at, _v: x.updated_at,
    rejected: h ? { org: orgName(h), reply: h.reply, at: h.rv_at } : null };
}
// 已成為某企業的人員（QR code、管理員加入、還原、核准帳號）：取消其他待確認的申請、解除暫停瀏覽
export const clearAppliesStmt = (db, emailsJson) => db.prepare(`UPDATE org_applies SET hold = 0, state = CASE state WHEN 'pending' THEN 'cancelled' ELSE state END,
    updated_at = MAX(updated_at + 1, ?) WHERE email IN (SELECT value FROM json_each(?)) AND (hold = 1 OR state = 'pending')`).bind(Date.now(), emailsJson);
export const clearApplies = (db, email) => clearAppliesStmt(db, JSON.stringify([email])).run();
// 被這家企業否決（暫停中）的人不能改用 QR code 直接加入，要由管理員確認或加入
export async function heldBy(db, orgId, email) {
  return !!(await db.prepare('SELECT 1 AS x FROM org_applies WHERE org_id = ? AND email = ? AND hold = 1').bind(orgId, email).first());
}
// 待確認筆數（依企業）：{企業 id: 筆數}。orgId 空白＝全部企業（系統管理員）
export async function applyCounts(db, orgId) {
  const { results } = await db.prepare(`SELECT a.org_id, COUNT(*) AS n FROM org_applies a JOIN users u ON u.email = a.email AND u.status = 'approved'
    JOIN orgs o ON o.id = a.org_id AND o.deleted = 0 WHERE a.state = 'pending' ${orgId ? 'AND a.org_id = ?' : ''} GROUP BY a.org_id`).bind(...(orgId ? [orgId] : [])).all();
  return Object.fromEntries(results.map(r => [r.org_id, r.n]));
}

// ---------- 申請人：/api/org/apply ----------
export async function handleMyApply({ db, method, body, email, isMember }) {
  if (method === 'GET') {
    return json({ orgs: await orgChoices(db), apply: isMember ? null : await applyState(db, email) });
  }
  if (method === 'POST') {
    if (isMember) throw new HttpError(409, '您已經是企業的人員，不需要申請。要換公司請先請原公司的名片管理員將您移除');
    const o = await db.prepare('SELECT id, code, names FROM orgs WHERE id = ? AND deleted = 0 AND id <> ?').bind(str(body.org_id, 40), DEF_ORG).first();
    if (!o) throw new HttpError(400, '請選擇公司');
    const c = await db.prepare('SELECT data FROM my_cards WHERE email = ?').bind(email).first(), d = parse(c && c.data);
    if (!(d.name || d.ename)) throw new HttpError(400, '請先在「編輯名片」填好姓名並儲存，再送公司確認');
    const t = Date.now();
    await db.batch([
      // 同時只能向一家公司申請：改選別家時，原本待確認的自動取消
      db.prepare("UPDATE org_applies SET state = 'cancelled', updated_at = MAX(updated_at + 1, ?) WHERE email = ? AND org_id <> ? AND state = 'pending'").bind(t, email, o.id),
      db.prepare(`INSERT INTO org_applies (org_id, email, state, note, req_at, updated_at) VALUES (?,?,'pending',?,?,?)
        ON CONFLICT(org_id, email) DO UPDATE SET state = 'pending', note = excluded.note, req_at = excluded.req_at, updated_at = MAX(org_applies.updated_at + 1, excluded.updated_at)`)
        .bind(o.id, email, str(body.note, 300), t, t),
    ]);
    await audit(db, email, 'org_apply', o.code);
    return json({ apply: await applyState(db, email) }, 201);
  }
  if (method === 'DELETE') {
    await db.prepare("UPDATE org_applies SET state = CASE hold WHEN 1 THEN 'rejected' ELSE 'cancelled' END, updated_at = MAX(updated_at + 1, ?) WHERE email = ? AND state = 'pending'")
      .bind(Date.now(), email).run();
    await audit(db, email, 'org_apply_cancel', email);
    return json({ apply: await applyState(db, email) });
  }
  throw new HttpError(404, '找不到此功能');
}

// ---------- 公司名片管理員：/api/org/<id>/applies（呼叫前已檢查管理權限） ----------
export async function handleApplies({ db, org, seg, method, body, email }) {
  if (method === 'GET' && seg.length === 3) {
    const { results } = await db.prepare(`SELECT a.*, u.display, u.username, u.company, u.dept, u.phone, c.slug, c.data, c.published, c.updated_at AS c_v,
        (SELECT m.org_id FROM org_members m WHERE m.email = a.email AND m.deleted = 0) AS member_of
      FROM org_applies a JOIN users u ON u.email = a.email AND u.status = 'approved' LEFT JOIN my_cards c ON c.email = a.email
      WHERE a.org_id = ? AND a.state <> 'cancelled' ORDER BY a.req_at DESC`).bind(org.id).all();
    // 名片內容只給待確認、暫停中的（要看著確認）；已經處理完的只留申請紀錄
    return json({ applies: results.map(r => ({ email: r.email, state: r.state, hold: !!r.hold, note: r.note, reply: r.reply, req_at: r.req_at, rv_at: r.rv_at, rv_by: r.rv_by, _v: r.updated_at,
      display: r.display, username: r.username || '', company: r.company, dept: r.dept, phone: r.phone, member: r.member_of === org.id,
      card: r.slug && (r.state === 'pending' || r.hold) ? { slug: r.slug, data: parse(r.data), published: !!r.published, _cv: r.c_v } : null })) });
  }
  const target = String(seg[3] || '').toLowerCase();
  const a = await db.prepare("SELECT * FROM org_applies WHERE org_id = ? AND email = ? AND state <> 'cancelled'").bind(org.id, target).first();
  if (!a) throw new HttpError(404, '找不到這筆申請（可能已被本人取消）');
  if (body._v !== undefined && Number(body._v) !== a.updated_at) throw new HttpError(409, '這筆申請剛被更新過，請重新開啟後再處理');
  const t = Math.max(Date.now(), a.updated_at + 1), reply = str(body.reply, 300);

  // 解除暫停瀏覽（例如誤按否決、對方不是假冒只是選錯公司）：不會加入企業，名片恢復公開
  if (method === 'POST' && seg[4] === 'release' && seg.length === 5) {
    await db.prepare('UPDATE org_applies SET hold = 0, updated_at = ? WHERE org_id = ? AND email = ?').bind(t, org.id, target).run();
    await audit(db, email, 'org_apply_release', org.code, { email: target });
    return json({ ok: true });
  }
  if (method !== 'PUT' || seg.length !== 4) throw new HttpError(404, '找不到此功能');
  if (body.ok !== true && body.ok !== false) throw new HttpError(400, '請選擇確認或否決');
  if (a.state !== 'pending' && !(body.ok && a.hold)) throw new HttpError(409, '這筆申請已經處理過了');

  if (!body.ok) {
    if (!reply) throw new HttpError(400, '否決時請寫原因，讓對方知道');
    const res = await db.prepare("UPDATE org_applies SET state = 'rejected', hold = 1, reply = ?, rv_at = ?, rv_by = ?, updated_at = ? WHERE org_id = ? AND email = ? AND updated_at = ?")
      .bind(reply, Date.now(), email, t, org.id, target, a.updated_at).run();
    if (!res.meta.changes) throw new HttpError(409, '這筆申請剛被更新過，請重新開啟後再處理');
    await audit(db, email, 'org_apply_reject', org.code, { email: target, reply });
    return json({ ok: true });
  }

  const u = await db.prepare('SELECT display, status FROM users WHERE email = ?').bind(target).first();
  if (!u || u.status !== 'approved') throw new HttpError(400, '這個帳號目前無法使用');
  const c = await db.prepare('SELECT data, updated_at FROM my_cards WHERE email = ?').bind(target).first();
  if (!c) throw new HttpError(400, '這個人還沒有建立名片');
  if (Number(body._cv) !== c.updated_at) throw new HttpError(409, '這張名片在您確認時被本人修改過，請重新開啟確認內容後再處理');
  const st = await db.prepare('SELECT * FROM org_statuses WHERE id = ? AND org_id = ? AND deleted = 0').bind(str(body.status_id, 40), org.id).first();
  if (!st) throw new HttpError(400, '請選擇人員狀態');
  const unit = str(body.unit_id, 40);
  if (unit && !(await db.prepare('SELECT 1 AS x FROM org_units WHERE id = ? AND org_id = ? AND deleted = 0').bind(unit, org.id).first())) throw new HttpError(400, '部門／分公司不存在');
  if (await db.prepare('SELECT 1 AS x FROM org_members WHERE email = ? AND deleted = 0 AND org_id <> ?').bind(target, DEF_ORG).first()) throw new HttpError(409, '這個人目前已屬於某家企業，一個帳號同時只能屬於一家企業');
  // 先佔住這筆申請，兩位管理員同時處理時只有一位成功
  const res = await db.prepare("UPDATE org_applies SET state = 'approved', reply = ?, rv_at = ?, rv_by = ?, updated_at = ? WHERE org_id = ? AND email = ? AND updated_at = ?")
    .bind(reply, Date.now(), email, t, org.id, target, a.updated_at).run();
  if (!res.meta.changes) throw new HttpError(409, '這筆申請剛被更新過，請重新開啟後再處理');
  if (!(await addMember(db, org.id, target, u.display, 'apply', email))) throw new HttpError(409, '這個人目前已屬於其他企業，一個帳號同時只能屬於一家企業');
  // badge＝同時核准目前的名片內容（公司認證標章）；名片停用的狀態不給標章
  const badge = body.badge === true && !!st.card_active, now = Date.now();
  await db.prepare(`UPDATE org_members SET role = 'member', status_id = ?, unit_id = ?, title = ?, emp_no = ?, left_at = ?, rv_state = ?, rv_hash = ?, rv_at = ?, rv_by = ?, rv_note = '',
    updated_at = updated_at + 1, updated_by = ? WHERE org_id = ? AND email = ?`)
    .bind(st.id, unit, str(body.title, 60), str(body.emp_no, 30), st.card_active ? 0 : now, badge ? 'approved' : '', badge ? await cardHash(c.data) : '', badge ? now : 0, badge ? email : '',
      email, org.id, target).run();
  await audit(db, email, 'org_apply_approve', org.code, { email: target, status: st.name, badge });
  const ms = await memberState(db, target, c.data);
  return json({ ok: true, verified: !!(ms && ms.verified) });
}
