// 驗收測試：先執行 `npm run dev`（本機 D1、DEV_MODE），再執行 `npm test`。
// 會在本機資料庫建立測試資料；不會連到正式環境。
import fs from 'node:fs';
import vm from 'node:vm';
const sandbox = { self: {} };
vm.runInNewContext(fs.readFileSync(new URL('../public/scan-guess.js', import.meta.url), 'utf8'), sandbox);
const { guessFields } = sandbox.self.CardGuess;

const BASE = process.env.BASE || 'http://localhost:8788';
let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };
const uniq = Date.now().toString(36);
const ADMIN = 'admin@example.com', ED = `ed${uniq}@test.tw`, VW = `vw${uniq}@test.tw`;

async function call(email, path, method = 'GET', body, extra = {}) {
  const headers = { 'X-CRM': '1', ...extra };
  if (email) headers['X-Dev-Email'] = email;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + '/api/' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

// ---- 掃描欄位猜測 ----
{
  const g = guessFields(['未來醫療股份有限公司', '業務部 經理', '王 小 明', 'Simon Wang', 'Tel: (02)7733-7798#303', 'Fax: (02)7733-7700', 'M: 0919-531-052', 'simon @futuremed.asia', '台北市信義區松仁路100號5樓', 'www.futuremed.asia']).fields;
  ok(g.company === '未來醫療股份有限公司', '掃描：公司 ' + g.company);
  ok(g.name === '王小明', '掃描：中文姓名 ' + g.name);
  ok(g.ename === 'Simon Wang', '掃描：英文名 ' + g.ename);
  ok(g.title === '經理' && g.dept === '業務部', `掃描：部門/職稱 ${g.dept}/${g.title}`);
  ok(g.tel && g.tel.includes('7733-7798') && g.tel.includes('303'), '掃描：公司電話含分機 ' + g.tel);
  ok(g.mobile === '0919-531-052', '掃描：手機 ' + g.mobile);
  ok(g.email === 'simon@futuremed.asia', '掃描：Email ' + g.email);
  ok(g.addr && g.addr.includes('松仁路'), '掃描：地址 ' + g.addr);
  ok(!Object.values(g).some(v => v.includes('7700')), '掃描：傳真不會被當成電話');
}

// ---- Access JWT 驗證（模擬 Cloudflare 公鑰）----
{
  const { identify } = await import('../lib/auth.js');
  const { subtle } = globalThis.crypto;
  const kp = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await subtle.exportKey('jwk', kp.publicKey)), kid: 'k1' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async u => String(u).endsWith('/cdn-cgi/access/certs') ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(u);
  const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const sign = async (payload, key = kp.privateKey) => {
    const h = b64({ alg: 'RS256', kid: 'k1' }), p = b64(payload);
    const sig = Buffer.from(await subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(h + '.' + p))).toString('base64url');
    return h + '.' + p + '.' + sig;
  };
  const env = { ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', ACCESS_AUD: 'aud123' };
  const now = Math.floor(Date.now() / 1000);
  const good = { email: 'Boss@Corp.tw', aud: ['aud123'], iss: env.ACCESS_TEAM_DOMAIN, exp: now + 600, iat: now };
  const req = t => new Request('https://x/api/me', { headers: t ? { 'Cf-Access-Jwt-Assertion': t } : {} });
  ok((await identify(req(await sign(good)), env)).email === 'boss@corp.tw', 'JWT：有效憑證通過，Email 轉小寫');
  ok((await identify(req(await sign({ ...good, aud: ['other'] })), env)).status === 401, 'JWT：別的應用程式的憑證被拒');
  ok((await identify(req(await sign({ ...good, exp: now - 3600 })), env)).status === 401, 'JWT：過期憑證被拒');
  const t = await sign(good); const forged = t.split('.'); forged[1] = b64({ ...good, email: 'hacker@x.tw' });
  ok((await identify(req(forged.join('.')), env)).status === 401, 'JWT：竄改內容被拒');
  const other = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  ok((await identify(req(await sign(good, other.privateKey)), env)).status === 401, 'JWT：別人簽的憑證被拒');
  ok((await identify(req(null), env)).status === 401, 'JWT：沒帶憑證被拒');
  ok((await identify(new Request('https://x/', { headers: { 'X-Dev-Email': 'a@b.tw' } }), env)).status === 401, 'JWT：正式環境不接受 X-Dev-Email');
  ok((await identify(req(await sign(good)), { ...env, ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN + '/cdn-cgi/access/certs' })).email === 'boss@corp.tw', 'JWT：ACCESS_TEAM_DOMAIN 直接貼 JWKS 網址也可以');
  ok((await identify(req(await sign(good)), {})).status === 503, 'JWT：未設定 ACCESS_* 回 503');
  globalThis.fetch = realFetch;
}

// ---- 身分與 CSRF ----
ok((await call(null, 'me')).status === 503, '未帶 Access 憑證且未設定 ACCESS_* 時回 503（不靜默放行）');
ok((await call(ADMIN, 'apply', 'POST', {}, { 'X-CRM': '' })).status === 403, '寫入請求缺 X-CRM 標頭被拒（防 CSRF）');
const meA = await call(ADMIN, 'me');
ok(meA.data.user && meA.data.user.role === 'admin' && meA.data.user.status === 'approved', 'ADMIN_EMAILS 首次登入自動成為管理員');

// ---- 申請與審核 ----
let r = await call(ED, 'me');
ok(r.status === 200 && r.data.user === null, '新使用者尚無帳號');
ok((await call(ED, 'cards')).status === 403, '未核准者無法讀名片');
ok((await call(ED, 'apply', 'POST', { display: '' })).status === 400, '申請未填姓名被拒');
ok((await call(ED, 'apply', 'POST', { display: '編輯測試', company: 'FM', reason: '業務需要' })).status === 200, '送出申請');
ok((await call(ED, 'me')).data.user.status === 'pending', '申請後狀態為待審核');
ok((await call(ED, 'users')).status === 403, '非管理員不能看帳號列表');
r = await call(ADMIN, 'users');
ok(r.data.users.some(u => u.email === ED && u.status === 'pending'), '管理員看得到待審核申請');
ok((await call(ADMIN, 'users/' + encodeURIComponent(ED), 'PUT', { status: 'approved', role: 'editor' })).status === 200, '管理員核准為編輯者');
ok((await call(ED, 'me')).data.user.status === 'approved', '核准後可使用');
ok((await call(ADMIN, 'users', 'POST', { email: VW, display: '檢視', role: 'viewer' })).status === 201, '管理員直接加入檢視者');
ok((await call(ADMIN, 'users', 'POST', { email: VW, role: 'viewer' })).status === 409, '重複加入被拒');
ok((await call(ADMIN, 'users/' + encodeURIComponent(ADMIN), 'PUT', { role: 'viewer' })).status === 400, '不能移除最後一位管理員');
ok((await call(ADMIN, 'users/' + encodeURIComponent(ADMIN), 'DELETE')).status === 400, '不能刪除自己');

// ---- 名片 CRUD 與同步 ----
const v0 = (await call(ED, 'cards')).data.version;
r = await call(ED, 'cards', 'POST', { company: '測試公司' + uniq, name: '測試人', email: 'a@b.tw; c@d.tw' });
ok(r.status === 201 && r.data.card.id, '編輯者新增名片（自動編號 ' + (r.data.card && r.data.card.id) + '）');
const card = r.data.card;
ok(/^\d{8}$/.test(card.created), '自動填入建檔日期');
ok((await call(VW, 'cards', 'POST', { company: 'x' })).status === 403, '檢視者不能新增');
ok((await call(VW, 'cards')).data.cards.some(c => c.id === card.id), '其他人立刻讀得到（同一份資料）');
r = await call(VW, 'cards?since=' + v0);
ok(!r.data.full && r.data.cards.length >= 1 && r.data.cards.some(c => c.id === card.id), '增量同步只回傳變更的名片');
ok((await call(ED, 'cards', 'POST', { id: card.id, company: 'dup' })).status === 409, '編號重複被拒');
ok((await call(ED, 'cards', 'POST', { company: 'x', email: 'bad' })).status === 400, 'Email 格式錯誤被拒');
r = await call(ED, 'cards/' + card.id, 'PUT', { ...card, title: '經理' });
ok(r.status === 200 && r.data.card.title === '經理', '修改名片');
ok((await call(ADMIN, 'cards/' + card.id, 'PUT', { ...card, title: '舊版覆蓋' })).status === 409, '用舊版本覆蓋別人剛改的內容會被擋（409）');
const cur = r.data.card;
ok((await call(ED, 'cards/' + card.id + '?v=' + cur._v, 'DELETE')).status === 200, '刪除名片');
r = await call(VW, 'cards?since=' + cur._v);
ok(r.data.deleted.includes(card.id), '增量同步會帶出被刪除的編號');
ok(!(await call(VW, 'cards')).data.cards.some(c => c.id === card.id), '刪除後列表不再出現');

// ---- 匯入、備份、還原 ----
const seedPath = process.env.SEED;
if (seedPath && fs.existsSync(seedPath)) {
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8')).cards;
  ok((await call(ED, 'cards/import', 'POST', { cards: seed })).status === 403, '編輯者不能批次匯入');
  r = await call(ADMIN, 'cards/import', 'POST', { cards: seed });
  ok(r.status === 200 && r.data.added + r.data.updated === seed.length, `管理員匯入 ${seed.length} 筆（新增 ${r.data && r.data.added}、更新 ${r.data && r.data.updated}）`);
}
const total = (await call(ADMIN, 'cards')).data.cards.length;
r = await call(ADMIN, 'backups');
ok(r.data.backups.some(b => b.kind === 'pre-import') || !seedPath, '匯入前自動備份');
await call(ADMIN, 'me'); await new Promise(s => setTimeout(s, 800));
r = await call(ADMIN, 'backups');
ok(r.data.backups.some(b => b.kind === 'daily'), '今日自動備份已建立');
const dailyCount = r.data.backups.filter(b => b.kind === 'daily').length;
await call(ADMIN, 'me'); await new Promise(s => setTimeout(s, 500));
ok((await call(ADMIN, 'backups')).data.backups.filter(b => b.kind === 'daily').length === dailyCount, '同一天不會重複建立每日備份');
r = await call(ADMIN, 'backups', 'POST', {});
ok(r.status === 201 && r.data.count === total, `手動備份 ${r.data.count} 筆`);
const bid = r.data.id;
ok((await call(ED, 'backups')).status === 403, '編輯者不能看備份');
r = await call(ADMIN, 'backups/' + bid);
ok(r.data.cards.length === total, '下載備份內容完整');
const victim = (await call(ADMIN, 'cards')).data.cards[0];
await call(ADMIN, 'cards/' + victim.id + '?v=' + victim._v, 'DELETE');
ok((await call(ADMIN, 'cards')).data.cards.length === total - 1, '模擬誤刪一筆');
r = await call(ADMIN, 'backups/' + bid + '/restore', 'POST', {});
ok(r.status === 200 && (await call(ADMIN, 'cards')).data.cards.some(c => c.id === victim.id), '從備份還原後找回誤刪的名片');
ok((await call(ADMIN, 'cards')).data.cards.length === total, '還原後筆數正確');

// ---- 圖片、掃描暫存 ----
{
  const jpeg = (n = 2000) => { const b = new Uint8Array(n); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; for (let i = 3; i < n; i++) b[i] = i % 256; return b; };
  const up = async (who, bytes, type = 'image/jpeg') => {
    const h = { 'X-CRM': '1', 'Content-Type': type, 'X-Dev-Email': who };
    const r = await fetch(BASE + '/api/images', { method: 'POST', headers: h, body: bytes });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  r = await up(ED, jpeg());
  ok(r.status === 201 && r.data.id, '編輯者上傳圖片');
  const imgA = r.data.id;
  ok((await up(VW, jpeg())).status === 403, '檢視者不能上傳圖片');
  ok((await up(ED, new TextEncoder().encode('<html>'), 'image/png')).status === 400, '不是圖片的檔案被拒');
  ok((await up(ED, new Uint8Array(10), 'text/html')).status !== 201, '不接受的檔案類型被拒');
  ok((await up(ED, jpeg(1600000))).status === 413, '超過 1.5MB 被拒');
  let g = await fetch(BASE + '/api/images/' + imgA, { headers: { 'X-Dev-Email': VW } });
  const got = new Uint8Array(await g.arrayBuffer());
  ok(g.status === 200 && g.headers.get('Content-Type') === 'image/jpeg' && got.length === 2000 && got[1000] === 1000 % 256, '讀回圖片內容一致');
  g = await fetch(BASE + '/api/images/' + imgA, { headers: { Cookie: 'crm_dev_email=' + encodeURIComponent(VW) } });
  ok(g.status === 200, '本機測試可用 cookie 讀圖片（<img> 標籤）');
  ok((await fetch(BASE + '/api/images/' + imgA)).status === 503, '未登入讀不到圖片');

  ok((await call(VW, 'scan/batches')).status === 403, '檢視者不能用掃描暫存');
  r = await call(ED, 'scan/batches', 'POST', {});
  ok(r.status === 201 && /^\d{8}-\d{2}$/.test(r.data.batch.id), '建立批號 ' + r.data.batch.id);
  const bid = r.data.batch.id;
  const r2 = await call(ED, 'scan/batches', 'POST', {});
  ok(r2.data.batch.id !== bid && r2.data.batch.id.slice(0, 8) === bid.slice(0, 8), '同一天第二批號遞增 ' + r2.data.batch.id);
  ok((await call(ED, `scan/batches/${bid}/items`, 'POST', { front: 'nonexistent_image_id_xx' })).status === 400, '正面圖片不存在被拒');
  r = await call(ED, `scan/batches/${bid}/items`, 'POST', { front: imgA });
  ok(r.status === 201 && r.data.item.seq === 1, '第 1 張只有正面');
  const it1 = r.data.item;
  const imgB = (await up(ED, jpeg(3000))).data.id;
  r = await call(ED, 'scan/items/' + it1.id, 'PUT', { back: imgB });
  ok(r.data.item.back === imgB, '補上背面');
  const imgC = (await up(ED, jpeg())).data.id, imgD = (await up(ED, jpeg())).data.id;
  r = await call(ED, `scan/batches/${bid}/items`, 'POST', { front: imgC, back: imgD });
  ok(r.data.item.seq === 2, '第 2 張序號自動遞增');
  const it2 = r.data.item;
  r = await call(ED, 'scan/items/' + it1.id, 'PUT', { data: { name: '手改姓名' } });
  r = await call(ED, 'scan/items/' + it1.id, 'PUT', { guess: { name: '辨識姓名', company: '辨識公司' + uniq }, ocr: { front: ['a'], back: [] } });
  ok(r.data.item.data.name === '手改姓名' && r.data.item.data.company === '辨識公司' + uniq && r.data.item.ocr.front[0] === 'a', '背景辨識只填空白欄位，不蓋掉手動修改');
  ok((await call(ED, 'scan/items/' + it1.id, 'PUT', { data: { name: 'x' }, _v: 1 })).status === 409, '暫存修改版本衝突被擋');
  r = await call(ED, 'scan/batches/' + bid);
  ok(r.data.items.length === 2, '依批號讀出 2 張');
  ok((await call(ED, `scan/items/${it1.id}/save`, 'POST', { data: { title: '只有職稱' } })).status === 400, '存檔時公司/姓名都空被拒');
  r = await call(ED, `scan/items/${it1.id}/save`, 'POST', { data: { ...r.data.items[0].data, title: '協理', img_front: imgD } });
  ok(r.status === 201 && r.data.card.img_front === imgA && r.data.card.img_back === imgB && r.data.card.title === '協理', '存檔為客戶名片，正反面圖片帶入（不能偷改成別張）');
  let saved = r.data.card;
  ok((await call(ED, `scan/items/${it1.id}/save`, 'POST', { data: { name: 'again' } })).status === 409, '已存檔的不能重複存檔');
  ok((await call(VW, 'cards')).data.cards.some(c => c.id === saved.id && c.img_front === imgA), '其他人同步看得到新名片與圖片');
  r = await call(ED, 'cards/' + saved.id, 'PUT', { ...saved, img_front: '', img_back: imgC, title: '副總' });
  ok(r.data.card.img_front === imgA && r.data.card.img_back === imgB && r.data.card.title === '副總', '一般編輯不會動到圖片');
  saved = r.data.card;
  const imgP = (await up(ED, jpeg())).data.id;
  r = await call(ED, `cards/${saved.id}/images`, 'PUT', { slot: 'photo2', image: imgP });
  ok(r.status === 200 && r.data.card.photo2 === imgP, '上傳個人照片 2');
  ok((await call(VW, `cards/${saved.id}/images`, 'PUT', { slot: 'photo1', image: imgP })).status === 403, '檢視者不能改照片');
  ok((await call(ED, `cards/${saved.id}/images`, 'PUT', { slot: 'hack', image: imgP })).status === 400, '圖片位置不正確被拒');
  r = await call(ADMIN, 'cards/import', 'POST', { cards: [{ ...saved, img_front: '', photo2: '', note: '匯入更新' }] });
  const after = (await call(ADMIN, 'cards')).data.cards.find(c => c.id === saved.id);
  ok(after.note === '匯入更新' && after.img_front === imgA && after.photo2 === imgP, '重新匯入 CSV/JSON 不會清掉圖片');
  r = await call(ED, `cards/${saved.id}/images`, 'PUT', { slot: 'photo2', image: '' });
  ok(!r.data.card.photo2, '移除個人照片');
  ok((await fetch(BASE + '/api/images/' + imgP, { headers: { 'X-Dev-Email': ED } })).status === 200, '還在備份裡的照片先保留（還原後圖片才不會不見）');
  const imgQ = (await up(ED, jpeg())).data.id;
  await call(ED, `cards/${saved.id}/images`, 'PUT', { slot: 'photo3', image: imgQ });
  const imgR = (await up(ED, jpeg())).data.id;
  r = await call(ED, `cards/${saved.id}/images`, 'PUT', { slot: 'photo3', image: imgR });
  ok(r.data.card.photo3 === imgR, '更換個人照片 3');
  ok((await fetch(BASE + '/api/images/' + imgQ, { headers: { 'X-Dev-Email': ED } })).status === 404, '被換掉、也不在備份裡的舊照片會真的刪掉');
  ok((await call(ED, 'scan/items/' + it2.id, 'DELETE')).status === 200, '捨棄第 2 張');
  ok((await fetch(BASE + '/api/images/' + imgC, { headers: { 'X-Dev-Email': ED } })).status === 404, '捨棄後圖片一併刪除');
  r = await call(ED, 'scan/batches');
  const bl = r.data.batches.find(b => b.id === bid);
  ok(bl.total === 1 && bl.saved === 1 && bl.pending === 0, '批號統計正確（捨棄的不算）');
  r = await call(ADMIN, 'images/stats');
  ok(r.status === 200 && r.data.count >= 2 && typeof r.data.bytes === 'number', `圖片空間統計（${r.data.count} 張，獨立資料庫 ${r.data.separateDb}）`);
}

// ---- 停用 ----
await call(ADMIN, 'users/' + encodeURIComponent(VW), 'PUT', { status: 'disabled' });
ok((await call(VW, 'cards')).status === 403, '停用後無法讀取');
ok((await call(VW, 'apply', 'POST', { display: 'x' })).status === 403, '停用者不能自行重新申請');
r = await call(ADMIN, 'audit');
ok(['user_apply', 'user_approve', 'card_create', 'card_update', 'card_delete', 'backup_restore'].every(a => r.data.logs.some(l => l.action === a)), '操作紀錄完整');

console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
