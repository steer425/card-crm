// 驗收測試：先執行 `npm run dev`（本機 D1、DEV_MODE），再執行 `npm test`。
// 會在本機資料庫建立測試資料；不會連到正式環境。
import fs from 'node:fs';
import vm from 'node:vm';
const sandbox = { self: {} };
vm.runInNewContext(fs.readFileSync(new URL('../public/scan-guess.js', import.meta.url), 'utf8'), sandbox);
const { guessFields } = sandbox.self.CardGuess;
const { MY_KEYS: MY_KEYS_ALL } = await import('../lib/mycard.js');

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
  ok((await identify(req(await sign(good)), {})).status === 401, 'JWT：未設定 ACCESS_*（Access 已關閉）時不接受 Access 憑證，要帳號密碼登入');
  globalThis.fetch = realFetch;
}

// ---- 身分與 CSRF ----
ok((await call(null, 'me')).status === 401, '未登入時回 401（顯示登入畫面，不靜默放行）');
ok((await call(ADMIN, 'apply', 'POST', {}, { 'X-CRM': '' })).status === 403, '寫入請求缺 X-CRM 標頭被拒（防 CSRF）');
const meA = await call(ADMIN, 'me');
const FMH = meA.data.scope.org;   // 系統管理員所屬的企業（fmh）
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
ok((await call(ADMIN, 'users/' + encodeURIComponent(ED), 'PUT', { status: 'approved', role: 'editor', org_id: FMH })).status === 200, '管理員核准為編輯者');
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
  ok((await fetch(BASE + '/api/images/' + imgA)).status === 401, '未登入讀不到圖片');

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
  {
    const cur = (await call(ED, 'scan/batches/' + bid)).data.items.find(i => i.id === it1.id);
    r = await call(ED, 'scan/items/' + it1.id, 'PUT', { data: cur.data, _v: cur._v, ocr: { front: ['手改辨識文字'], back: [], edited: true } });
    ok(r.status === 200 && r.data.item.ocr.front[0] === '手改辨識文字' && r.data.item.ocr.edited === true, '手動修改的辨識文字可暫存');
    ok((await call(ED, 'scan/items/' + it1.id, 'PUT', { ocr: { front: ['x'.repeat(50000)], back: [] } })).status === 400, '辨識文字過長被拒（不會存成壞掉的資料）');
  }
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
  // 自行輸入批號、修改批號、處理人員紀錄與查詢
  const myB = '展覽A-' + uniq;
  ok((await call(ED, 'scan/batches', 'POST', { id: 'a/b' })).status === 400, '批號含 / 被拒');
  r = await call(ED, 'scan/batches', 'POST', { id: myB, note: '測試展覽' });
  ok(r.status === 201 && r.data.batch.id === myB, '自行輸入批號 ' + myB);
  ok((await call(ADMIN, 'scan/batches', 'POST', { id: myB })).status === 409, '批號重複被拒');
  ok(/^\d{8}-\d{2}$/.test((await call(ED, 'scan/next-batch-id')).data.id), '系統建議批號');
  r = await call(ED, `scan/batches/${encodeURIComponent(myB)}/items`, 'POST', { front: (await up(ED, jpeg())).data.id });
  const itX = r.data.item;
  await call(ADMIN, 'scan/items/' + itX.id, 'PUT', { data: { company: '甲公司' + uniq } });
  const newB = myB + '-改';
  ok((await call(ED, `scan/batches/${encodeURIComponent(myB)}`, 'PUT', { id: bid })).status === 409, '改成已存在的批號被拒');
  r = await call(ED, `scan/batches/${encodeURIComponent(myB)}`, 'PUT', { id: newB });
  ok(r.status === 200 && r.data.batch.id === newB, '修改批號');
  r = await call(ED, 'scan/batches/' + encodeURIComponent(newB));
  ok(r.data.items.length === 1 && r.data.items[0].id === itX.id && r.data.items[0].batch_id === newB, '修改批號後暫存名片跟著搬過去');
  ok((await call(ED, 'scan/batches/' + encodeURIComponent(myB))).status === 404, '舊批號已不存在');
  r = await call(ED, 'scan/batches?q=' + encodeURIComponent('A-' + uniq));
  const fb = r.data.batches.find(b => b.id === newB);
  ok(r.data.batches.length === 1 && fb, '依批號查詢');
  const kinds = fb.people.map(p => p.email + ':' + p.kind + ':' + p.n).sort().join(',');
  ok(fb.people.some(p => p.email === ED && p.kind === 'create') && fb.people.some(p => p.email === ED && p.kind === 'scan')
    && fb.people.some(p => p.email === ADMIN && p.kind === 'edit') && fb.people.some(p => p.email === ED && p.kind === 'rename'), '處理人員紀錄：' + kinds);
  ok(fb.people.find(p => p.email === ED && p.kind === 'create').display === '編輯測試', '處理人員顯示姓名');
  r = await call(ED, 'scan/batches?person=' + encodeURIComponent('編輯測試'));
  ok(r.data.batches.some(b => b.id === newB) && r.data.batches.some(b => b.id === bid), '依處理人員姓名查詢');
  r = await call(ED, 'scan/batches?person=' + encodeURIComponent('nobody-' + uniq));
  ok(r.data.batches.length === 0, '查無此人員');
  const td = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  r = await call(ED, `scan/batches?from=${td}&to=${td}&q=${encodeURIComponent(uniq)}`);
  ok(r.data.batches.some(b => b.id === newB), '依日期查詢');
  r = await call(ED, `scan/batches?from=2001-01-01&to=2001-01-02&q=${encodeURIComponent(uniq)}`);
  ok(r.data.batches.length === 0, '日期範圍外查不到');
  r = await call(ED, 'scan/batches');
  ok(r.data.batches.find(b => b.id === bid).people.some(p => p.kind === 'save' && p.email === ED), '存檔人員有紀錄');
  r = await call(ADMIN, 'images/stats');
  ok(r.status === 200 && r.data.count >= 2 && typeof r.data.bytes === 'number', `圖片空間統計（${r.data.count} 張，獨立資料庫 ${r.data.separateDb}）`);
}

// ---- 帳號密碼登入／申請帳號 ----
{
  const IP = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const pc = async (path, method = 'GET', body, cookie, extra = {}) => {
    const headers = { 'X-CRM': '1', 'CF-Connecting-IP': IP, ...extra };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(BASE + '/api/' + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch {}
    const sc = r.headers.get('Set-Cookie') || '';
    return { status: r.status, data, setCookie: sc, cookie: (sc.match(/crm_sid=[^;]*/) || [''])[0] };
  };
  const RU = 'ru' + uniq, RE = `ru${uniq}@test.tw`, PW = 'Abc12345xyz';
  ok((await pc('register', 'POST', { username: 'a', password: PW, display: 'x', email: RE })).status === 400, '申請：帳號名稱太短被拒');
  ok((await pc('register', 'POST', { username: RU, password: 'abcdefgh', display: 'x', email: RE })).status === 400, '申請：密碼沒有數字被拒');
  ok((await pc('register', 'POST', { username: RU, password: RU + '123', display: 'x', email: RE })).status === 400, '申請：密碼含帳號名稱被拒');
  ok((await pc('register', 'POST', { username: RU, password: PW, display: '', email: RE })).status === 400, '申請：沒填姓名被拒');
  r = await pc('register', 'POST', { username: RU, password: PW, display: '申請測試', email: RE, company: 'FM', reason: '測試' });
  ok(r.status === 201, '申請帳號成功');
  ok((await pc('register', 'POST', { username: RU.toUpperCase(), password: PW, display: 'x', email: 'other' + RE })).status === 409, '帳號名稱重複（不分大小寫）被拒');
  ok((await pc('register', 'POST', { username: 'zz' + uniq, password: PW, display: 'x', email: RE })).status === 409, 'Email 已申請被拒');
  r = await pc('login', 'POST', { username: RU, password: PW });
  ok(r.status === 403 && !r.cookie, '待審核不能登入：' + r.data?.error);
  let u = (await call(ADMIN, 'users')).data.users.find(x => x.email === RE);
  ok(u && u.status === 'pending' && u.username === RU && u.has_password && !('pw_hash' in u) && !('pw_salt' in u), '管理員看得到申請（不會看到密碼雜湊）');
  ok((await call(ADMIN, 'users/' + encodeURIComponent(RE), 'PUT', { status: 'approved', role: 'editor', org_id: FMH })).status === 200, '管理員核准帳號密碼申請');
  ok((await pc('login', 'POST', { username: RU, password: 'Wrong1234' })).status === 401, '密碼錯誤被拒');
  ok((await pc('login', 'POST', { username: 'nobody' + uniq, password: PW })).status === 401, '不存在的帳號回同樣訊息');
  r = await pc('login', 'POST', { username: RU.toUpperCase(), password: PW });
  ok(r.status === 200 && r.cookie && /HttpOnly/i.test(r.setCookie) && /Secure/i.test(r.setCookie) && /SameSite=Lax/i.test(r.setCookie), '登入成功（帳號不分大小寫），Cookie 為 HttpOnly/Secure');
  const ck = r.cookie;
  r = await pc('me', 'GET', undefined, ck);
  ok(r.status === 200 && r.data.email === RE && r.data.via === 'session' && r.data.user.role === 'editor', '用登入 Cookie 取得身分');
  ok((await pc('cards', 'GET', undefined, ck)).status === 200, '登入後可讀名片');
  r = await pc('login', 'POST', { username: RE, password: PW });
  ok(r.status === 200 && r.cookie, '也可以用 Email 登入');
  const ck2 = r.cookie;
  ok((await pc('me', 'GET', undefined, 'crm_sid=' + 'x'.repeat(43))).status === 401, '偽造的 Cookie 無效');
  // 修改密碼
  ok((await pc('me/password', 'PUT', { current: 'Wrong1234', password: 'New12345abc' }, ck)).status === 400, '改密碼：目前密碼錯誤被拒');
  ok((await pc('me/password', 'PUT', { current: PW, password: 'short1' }, ck)).status === 400, '改密碼：新密碼太短被拒');
  ok((await pc('me/password', 'PUT', { current: PW, password: 'New12345abc' }, ck)).status === 200, '改密碼成功');
  ok((await pc('me', 'GET', undefined, ck)).status === 200, '改密碼後目前這台仍保持登入');
  ok((await pc('me', 'GET', undefined, ck2)).status === 401, '改密碼後其他裝置被登出');
  ok((await pc('login', 'POST', { username: RU, password: PW })).status === 401, '舊密碼不能再用');
  // 登出
  r = await pc('logout', 'POST', {}, ck);
  ok(r.status === 200 && /CF_Authorization=;[^,]*Max-Age=0/.test(r.setCookie), '登出（同時清掉 Access 舊憑證）');
  ok((await pc('me', 'GET', undefined, ck)).status === 401, '登出後 Cookie 失效');
  // 鎖定
  for (let i = 0; i < 5; i++) await pc('login', 'POST', { username: RU, password: 'Bad' + i + 'xxxxx' });
  r = await pc('login', 'POST', { username: RU, password: 'New12345abc' });
  ok(r.status === 429, '連續錯 5 次帳號鎖 15 分鐘（正確密碼也暫時不行）');
  // 管理員重設密碼 → 臨時密碼，登入後必須改
  r = await call(ADMIN, 'users/' + encodeURIComponent(RE) + '/reset-password', 'POST', {});
  ok(r.status === 200 && r.data.temp && r.data.username === RU, '管理員重設密碼，取得臨時密碼');
  r = await pc('login', 'POST', { username: RU, password: r.data.temp });
  ok(r.status === 200 && r.data.must_change, '重設後解除鎖定，用臨時密碼登入並要求改密碼');
  ok((await pc('me', 'GET', undefined, r.cookie)).data.user.must_change === true, 'me 顯示需改密碼');
  const ck3 = r.cookie;
  await call(ADMIN, 'users/' + encodeURIComponent(RE), 'PUT', { status: 'disabled' });
  ok((await pc('cards', 'GET', undefined, ck3)).status === 401, '停用帳號後登入立即失效');
  ok((await pc('login', 'POST', { username: RU, password: 'whatever1' })).status !== 200, '停用帳號不能登入');
  // Access 使用者先設定帳號密碼（之後關掉 Access 也能登入）
  r = await call(ED, 'me/password', 'PUT', { username: 'ed' + uniq, password: 'Edpass1234' });
  ok(r.status === 200, 'Access 登入者可設定帳號名稱與密碼');
  r = await pc('login', 'POST', { username: 'ed' + uniq, password: 'Edpass1234' });
  ok(r.status === 200, '設定後可以用帳號密碼登入');
  ok((await call(ADMIN, 'users', 'POST', { email: `nu${uniq}@test.tw`, username: 'ed' + uniq, role: 'viewer' })).status === 409, '直接加入時帳號名稱重複被拒');
  r = await call(ADMIN, 'users', 'POST', { email: `nu${uniq}@test.tw`, username: 'nu' + uniq, display: '新人', role: 'viewer' });
  ok(r.status === 201 && r.data.temp, '直接加入帳號並產生臨時密碼');
  ok((await pc('login', 'POST', { username: 'nu' + uniq, password: r.data.temp })).data?.must_change === true, '新加入者用臨時密碼登入需改密碼');
  r = await call(ADMIN, 'audit');
  ok(['login', 'login_fail', 'password_change', 'password_reset'].every(a => r.data.logs.some(l => l.action === a)), '登入／密碼相關操作有紀錄');
}

// ---- 標籤 ----
{
  r = await call(ED, 'cards', 'POST', { company: '標籤公司' + uniq, name: '標籤人', tags: '潛在客戶, 2026 電腦展、潛在客戶；供應商 ,  ' });
  ok(r.status === 201 && r.data.card.tags === '潛在客戶, 2026 電腦展, 供應商', '標籤整理：分隔符號統一、去重複、去空白 → ' + r.data.card.tags);
  const t1 = r.data.card;
  r = await call(ED, 'cards', 'POST', { company: '標籤公司' + uniq + '股份有限公司', name: '標籤人二' });
  const t2 = r.data.card;
  r = await call(ED, 'cards/tags', 'POST', { ids: [t1.id, t2.id], add: ['VIP' + uniq], remove: ['供應商'] });
  ok(r.status === 200 && r.data.changed === 2, '批次加標籤 / 移除標籤');
  let all = (await call(ED, 'cards')).data.cards;
  const g1 = all.find(c => c.id === t1.id), g2 = all.find(c => c.id === t2.id);
  ok(g1.tags === '潛在客戶, 2026 電腦展, VIP' + uniq && g2.tags === 'VIP' + uniq, '批次標籤結果正確');
  ok((await call(VW, 'cards/tags', 'POST', { ids: [t1.id], add: ['x'] })).status === 403, '檢視者不能改標籤');
  r = await call(ED, 'cards/tags', 'POST', { rename: { from: 'vip' + uniq, to: '重要客戶' + uniq } });
  ok(r.status === 200 && r.data.changed === 2, '標籤改名（不分大小寫）');
  all = (await call(ED, 'cards')).data.cards;
  ok(all.find(c => c.id === t2.id).tags === '重要客戶' + uniq, '改名後名片上的標籤已更新');
  r = await call(ED, 'cards/tags', 'POST', { rename: { from: '重要客戶' + uniq, to: '' } });
  all = (await call(ED, 'cards')).data.cards;
  ok(r.data.changed === 2 && !all.find(c => c.id === t2.id).tags, '刪除標籤：從所有名片移除');
  // 匯入舊格式（沒有 tags 欄位）不會清掉原本的標籤
  const cur = all.find(c => c.id === t1.id), { tags, _v, _by, ...noTags } = cur;
  r = await call(ADMIN, 'cards/import', 'POST', { cards: [{ ...noTags, title: '匯入改職稱' }] });
  all = (await call(ED, 'cards')).data.cards;
  const after = all.find(c => c.id === t1.id);
  ok(r.status === 200 && after.title === '匯入改職稱' && after.tags === cur.tags, '匯入沒有標籤欄的資料，保留原本標籤');
  r = await call(ADMIN, 'cards/import', 'POST', { cards: [{ ...noTags, tags: '新標籤' }] });
  ok((await call(ED, 'cards')).data.cards.find(c => c.id === t1.id).tags === '新標籤', '匯入有標籤欄時以匯入為準');
}

// ---- 縮圖、原始圖、AI 辨識 ----
{
  const jpeg = (n = 2000) => { const b = new Uint8Array(n); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; for (let i = 3; i < n; i++) b[i] = (i * 7) % 256; return b; };
  const up = async (who, bytes, q = '', method = 'POST', path = 'images') => {
    const res = await fetch(BASE + '/api/' + path + q, { method, headers: { 'X-CRM': '1', 'X-Dev-Email': who, 'Content-Type': 'image/jpeg' }, body: bytes });
    let data = null; try { data = await res.json(); } catch {} return { status: res.status, data };
  };
  const get = async (id, q = '') => { const res = await fetch(BASE + '/api/images/' + id + q, { headers: { 'X-Dev-Email': ADMIN } }); return { status: res.status, len: (await res.arrayBuffer()).byteLength, cd: res.headers.get('Content-Disposition') }; };
  const o = await up(ED, jpeg(5000), '?kind=orig');
  const m = await up(ED, jpeg(3000), '?orig=' + o.data.id);
  ok(o.status === 201 && m.status === 201, '圖片：上傳原始圖與校正後的圖');
  ok((await get(m.data.id, '?s=t')).len === 3000, '縮圖：還沒有縮圖時給原本的圖');
  ok((await up(ED, jpeg(800), '', 'PUT', `images/${m.data.id}/thumb`)).status === 200, '縮圖：上傳縮圖');
  ok((await get(m.data.id, '?s=t')).len === 800 && (await get(m.data.id)).len === 3000, '縮圖：?s=t 取縮圖、原本網址仍是完整圖');
  ok((await up(ED, jpeg(900), '', 'PUT', `images/${m.data.id}/thumb`)).data.skipped === true && (await get(m.data.id, '?s=t')).len === 800, '縮圖：已有縮圖不會被換掉');
  ok((await up(VW.replace('vw', 'vx'), jpeg(900), '', 'PUT', `images/${m.data.id}/thumb`)).status === 403, '縮圖：沒權限不能上傳');
  ok((await up(ED, new Uint8Array(250000).fill(0xff), '', 'PUT', `images/${m.data.id}/thumb`)).status === 413, '縮圖：太大被拒');
  const og = await get(m.data.id, '?s=o&dl=1');
  ok(og.len === 5000 && /attachment/.test(og.cd) && /original/.test(og.cd), '原始圖：可檢視與下載');
  ok((await get(o.data.id ? m.data.id : '', '?s=o')).len === 5000, '原始圖：?s=o 取原始圖');
  const plain = await up(ED, jpeg(1200));
  ok((await get(plain.data.id, '?s=o')).len === 1200, '原始圖：沒有原始圖時給目前的圖');
  ok((await call(ED, 'images/missing-thumbs')).data.ids.includes(plain.data.id) && !(await call(ED, 'images/missing-thumbs')).data.ids.includes(o.data.id), '縮圖：可列出還沒有縮圖的圖片（不含原始圖）');
  const pb = 'AI測試-' + uniq; await call(ED, 'scan/batches', 'POST', { id: pb });
  ok((await call(ED, `scan/batches/${encodeURIComponent(pb)}/items`, 'POST', { front: o.data.id })).status === 400, '原始圖不能當名片圖使用');
  const st = await call(ED, 'images/stats');
  ok(st.status === 403, '圖片統計限管理員');
  const s2 = (await call(ADMIN, 'images/stats')).data;
  ok(s2.originals >= 1 && s2.noThumb >= 1, `圖片統計含原始圖 ${s2.originals}、未有縮圖 ${s2.noThumb}`);
  // 捨棄暫存時連同原始圖一起刪
  const it = (await call(ED, `scan/batches/${encodeURIComponent(pb)}/items`, 'POST', { front: m.data.id })).data.item;
  await call(ED, 'scan/items/' + it.id, 'DELETE');
  ok((await get(m.data.id)).len === 0 || (await fetch(BASE + '/api/images/' + o.data.id, { headers: { 'X-Dev-Email': ADMIN } })).status === 404, '捨棄後原始圖一併刪除');
  // AI（本機用模擬 AI）
  const a0 = (await call(ED, 'ai/status')).data;
  ok(a0.enabled && a0.limit <= 9500, `AI：已啟用，每日上限 ${a0.limit}（低於免費 10,000）`);
  const img = (await up(ED, jpeg(4000))).data.id;
  let r2 = await call(ED, 'ai/images', 'POST', { front: img, back: img });
  ok(r2.status === 200 && r2.data.fields.company === '未來醫療股份有限公司' && r2.data.fields.name === '王小明' && r2.data.fields.email === 'simon@futuremed.asia', 'AI：欄位辨識並整理（姓名去空白、Email 小寫）');
  ok(!('fax' in r2.data.fields) && r2.data.lines.front.length > 3 && r2.data.lines.back.length > 3, 'AI：不在系統欄位的不收、正反面文字行');
  const a1 = (await call(ED, 'ai/status')).data;
  ok(a1.calls === a0.calls + 2 && a1.neurons > a0.neurons, `AI：記錄用量（${a1.neurons} neurons）`);
  r2 = await fetch(BASE + '/api/ai/read', { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': ED, 'Content-Type': 'image/jpeg' }, body: jpeg(3000) });
  ok(r2.status === 200 && (await r2.json()).fields.mobile === '0919-531-052', 'AI：直接送圖片辨識（新增客戶）');
  ok((await call(VW, 'ai/images', 'POST', { front: img })).status === 403, 'AI：沒有編輯權限不能用');
  ok((await call(ED, 'ai/images', 'POST', {})).status === 400, 'AI：沒給圖片被拒');
}

// ---- AI 免費額度保護（單元測試）----
{
  const { aiReadCard, mockAi, parseAiJson, normalizeAi, aiLimit } = await import('../lib/ai.js');
  const { DatabaseSync } = await import('node:sqlite');
  const AI = await import('../lib/ai.js');
  // 記憶體 SQLite 模擬 D1；row 取得今天的免費用量
  const fakeDb = () => {
    const raw = new DatabaseSync(':memory:');
    for (const sql of [AI.AI_USAGE_SCHEMA, AI.AI_PAID_SCHEMA, AI.SETTINGS_SCHEMA]) raw.exec(sql);
    const db = { raw, prepare(sql) { let args = []; const st = raw.prepare(sql); return {
      bind(...a) { args = a; return this; },
      async first() { const r = st.get(...args); return r ? { ...r } : null; },
      async all() { return { results: st.all(...args).map(r => ({ ...r })) }; },
      async run() { const r = st.run(...args); return { meta: { changes: r.changes } }; } }; } };
    Object.defineProperty(db, 'row', { get() { return raw.prepare('SELECT calls, neurons, fails FROM ai_usage WHERE day = ?').get(AI.aiDay()) || { calls: 0, neurons: 0, fails: 0 }; } });
    db.setUsage = (calls, neurons) => raw.prepare('INSERT OR REPLACE INTO ai_usage (day, calls, neurons) VALUES (?,?,?)').run(AI.aiDay(), calls, neurons);
    return db;
  };
  ok(aiLimit({}) === 8000 && aiLimit({ AI_DAILY_NEURONS: '50000' }) === 9500, 'AI 額度：預設 8000，設定再高也不超過 9500（免費 10,000 以內）');
  ok(parseAiJson({ response: '說明\n```json\n{"name":"甲"}\n```' }).name === '甲' && parseAiJson({ response: { name: '乙' } }).name === '乙' && parseAiJson({ response: 'no json' }) === null, 'AI：解析各種回應格式');
  ok(normalizeAi({ name: 'N/A', tel: ['02-1', '02-2'] }).fields.tel === '02-1；02-2' && !normalizeAi({ name: 'N/A' }).fields.name, 'AI：整理空值與陣列');
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
  let db = fakeDb();
  ok((await aiReadCard(db, {}, bytes).catch(e => e)).code === 'off', 'AI：沒有綁定時回報未啟用（改用本機）');
  ok((await aiReadCard(db, { AI: mockAi('1'), AI_OFF: '1' }, bytes).catch(e => e)).code === 'off', 'AI：可用 AI_OFF 關閉');
  db.setUsage(1, 7900);
  let called = false;
  const spy = { async run() { called = true; return { response: '{}' }; } };
  ok((await aiReadCard(db, { AI: spy }, bytes).catch(e => e)).code === 'quota' && !called, 'AI：快到每日上限就不再呼叫（不會產生費用）');
  db = fakeDb();
  ok((await aiReadCard(db, { AI: mockAi('quota') }, bytes).catch(e => e)).code === 'quota' && db.row.neurons >= 8000, 'AI：Cloudflare 回報免費額度用完，當天停用');
  ok((await aiReadCard(db, { AI: mockAi('1') }, bytes).catch(e => e)).code === 'quota', 'AI：停用後同一天不再呼叫');
  db = fakeDb();
  ok((await aiReadCard(db, { AI: mockAi('fail') }, bytes).catch(e => e)).code === 'error', 'AI：模型錯誤時回報（前端改用本機辨識）');
  db = fakeDb();
  const ok1 = await aiReadCard(db, { AI: mockAi('1') }, bytes);
  ok(ok1.fields.company && db.row.neurons > 0 && db.row.neurons < 200, `AI：每次約 ${db.row.neurons} neurons`);
}

// ---- 付費 AI 備援與花費上限（單元測試，記憶體 SQLite）----
{
  const { DatabaseSync } = await import('node:sqlite');
  const ai = await import('../lib/ai.js');
  const d1 = () => {
    const raw = new DatabaseSync(':memory:');
    for (const sql of [ai.AI_USAGE_SCHEMA, ai.AI_PAID_SCHEMA, ai.SETTINGS_SCHEMA]) raw.exec(sql);
    return { raw, prepare(sql) { let args = []; const st = raw.prepare(sql); return {
      bind(...a) { args = a; return this; },
      async first() { const r = st.get(...args); return r ? { ...r } : null; },
      async all() { return { results: st.all(...args).map(r => ({ ...r })) }; },
      async run() { const r = st.run(...args); return { meta: { changes: r.changes } }; } }; } };
  };
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
  const DEV = { DEV_MODE: 'true' };
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  let db = d1();
  let r = await ai.aiReadCard(db, { ...DEV, AI: ai.mockAi('1'), ANTHROPIC_API_KEY: 'mock' }, bytes);
  ok(r.provider === 'cloudflare' && (await ai.paidStatus(db, { ANTHROPIC_API_KEY: 'mock' })).calls_today === 0, '付費 AI：免費可用時不用付費');
  r = await ai.aiReadCard(db, { ...DEV, AI: ai.mockAi('quota'), ANTHROPIC_API_KEY: 'mock', OPENAI_API_KEY: 'mock' }, bytes);
  ok(r.provider === 'claude' && r.model === 'claude-haiku-5-5' && r.fields.name === '陳大文' && r.fields.email === 'chen@paid.tw', '付費 AI：免費用完改用 Claude（預設 claude-haiku-5-5）');
  let st = await ai.paidStatus(db, { ANTHROPIC_API_KEY: 'mock' });
  ok(st.calls_today === 1 && st.spent_today > 0 && st.spent_today < 0.01, `付費 AI：記錄花費 US$${st.spent_today}`);
  db = d1();
  ok((await ai.aiReadCard(db, { ...DEV, AI: ai.mockAi('quota') }, bytes).catch(e => e)).code === 'quota', '付費 AI：沒有金鑰就不用（改用本機辨識）');
  r = await ai.aiReadCard(db, { ...DEV, ANTHROPIC_API_KEY: 'mockfail', OPENAI_API_KEY: 'mock' }, bytes);
  ok(r.provider === 'openai' && r.model === 'gpt-4.1-mini', '付費 AI：Claude 失敗改用 OpenAI（預設 gpt-4.1-mini）');
  await ai.setPaidSettings(db, { order: ['openai', 'claude'] });
  r = await ai.aiReadCard(db, { ...DEV, ANTHROPIC_API_KEY: 'mock', OPENAI_API_KEY: 'mock' }, bytes);
  ok(r.provider === 'openai', '付費 AI：可設定先用 OpenAI');
  await ai.setPaidSettings(db, { enabled: false });
  ok((await ai.aiReadCard(db, { ...DEV, ANTHROPIC_API_KEY: 'mock' }, bytes).catch(e => e)).code === 'off', '付費 AI：暫停後不使用');
  db = d1();
  await ai.setPaidSettings(db, { daily_usd: 0.02, monthly_usd: 3 });
  db.raw.prepare("INSERT INTO ai_paid (day, provider, calls, usd) VALUES (?, 'claude', 50, 0.015)").run(today);
  const e1 = await ai.aiReadCard(db, { ...DEV, ANTHROPIC_API_KEY: 'mock' }, bytes).catch(e => e);
  ok(e1.code === 'quota' && /今天/.test(e1.message), '付費 AI：到每日上限就不再呼叫');
  db = d1();
  await ai.setPaidSettings(db, { daily_usd: 1, monthly_usd: 0.5 });
  db.raw.prepare("INSERT INTO ai_paid (day, provider, calls, usd) VALUES (?, 'openai', 100, 0.495)").run(today.slice(0, 8) + '01');
  const e2 = await ai.aiReadCard(db, { ...DEV, ANTHROPIC_API_KEY: 'mock' }, bytes).catch(e => e);
  ok(e2.code === 'quota' && /本月|今天/.test(e2.message), '付費 AI：到每月上限就不再呼叫');
  const c = ai.cleanPaidSettings({ daily_usd: 999, monthly_usd: -5, order: ['x', 'openai'] });
  ok(c.daily_usd === 20 && c.monthly_usd === 3 && c.order.join() === 'openai,claude', '付費 AI：上限有最大值、順序只接受已知廠商');
  ok(!(await ai.paidStatus(db, {})).providers.some(p => p.configured), '付費 AI：狀態顯示未設定金鑰');
}

// ---- 付費 AI：實際送出的請求格式（本機假伺服器）----
{
  const http = await import('node:http');
  const { DatabaseSync } = await import('node:sqlite');
  const ai = await import('../lib/ai.js');
  const seen = {};
  const card = JSON.stringify({ company: '格式測試有限公司', name: '林小華', lines: ['格式測試有限公司', '林小華'] });
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      const body = JSON.parse(b || '{}'); seen[req.url] = { body, headers: req.headers };
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/messages') res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
        content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: '```json\n' + card + '\n```' }], usage: { input_tokens: 1700, output_tokens: 350 } }));
      else res.end(JSON.stringify({ choices: [{ message: { content: card } }], usage: { prompt_tokens: 1200, completion_tokens: 200 } }));
    });
  });
  await new Promise(r => srv.listen(0, r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  const raw = new DatabaseSync(':memory:');
  for (const sql of [ai.AI_USAGE_SCHEMA, ai.AI_PAID_SCHEMA, ai.SETTINGS_SCHEMA]) raw.exec(sql);
  const db = { prepare(sql) { let args = []; const st = raw.prepare(sql); return { bind(...a) { args = a; return this; },
    async first() { const r = st.get(...args); return r ? { ...r } : null; }, async run() { const r = st.run(...args); return { meta: { changes: r.changes } }; } }; } };
  const img = new Uint8Array([0xff, 0xd8, 0xff, 9, 9, 9]);
  let r = await ai.aiReadCard(db, { ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_BASE_URL: base }, img);
  const m = seen['/v1/messages'];
  ok(r.provider === 'claude' && r.fields.company === '格式測試有限公司', 'Claude：解析回應（略過 thinking 區塊）');
  ok(m && (m.headers['x-api-key'] === 'sk-test' || m.headers.authorization === 'Bearer sk-test') && m.body.model === 'claude-haiku-5-5' && m.body.output_config.effort === 'low'
    && m.body.messages[0].content[0].type === 'image' && m.body.messages[0].content[0].source.type === 'base64' && m.body.messages[0].content[0].source.media_type === 'image/jpeg', 'Claude：請求格式（金鑰、模型、低 effort、base64 圖片）');
  r = await ai.aiReadCard(db, { OPENAI_API_KEY: 'sk-oa', OPENAI_BASE_URL: base + '/v1' }, img);
  const o = seen['/v1/chat/completions'];
  ok(r.provider === 'openai' && r.fields.name === '林小華' && o.headers.authorization === 'Bearer sk-oa' && o.body.model === 'gpt-4.1-mini'
    && /^data:image\/jpeg;base64,/.test(o.body.messages[0].content[1].image_url.url), 'OpenAI：請求格式與解析');
  const st = await ai.paidStatus(db, {});
  ok(Math.abs(st.spent_today - ((1700 * 0.1 + 350 * 0.5) + (1200 * 0.4 + 200 * 1.6)) / 1e6) < 1e-4, `付費 AI：依實際用量計價 US$${st.spent_today}`);
  srv.close();
}

// ---- AI 設定（管理員）----
{
  let r = await call(ED, 'ai/settings', 'PUT', { daily_usd: 1 });
  ok(r.status === 403, 'AI 設定：只有管理員能改');
  r = await call(ADMIN, 'ai/settings', 'PUT', { enabled: true, order: ['openai', 'claude'], daily_usd: 0.5, monthly_usd: 4 });
  ok(r.status === 200 && r.data.paid.daily_usd === 0.5 && r.data.paid.order[0] === 'openai', 'AI 設定：儲存上限與順序');
  r = await call(ED, 'ai/status');
  ok(r.data.paid.providers.length === 2 && r.data.paid.monthly_usd === 4, 'AI 狀態：含付費設定與廠商');
  await call(ADMIN, 'ai/settings', 'PUT', { enabled: true, order: ['claude', 'openai'], daily_usd: 0.3, monthly_usd: 3 });
}

// ---- 共用清單元件：Excel 匯出檔格式（不需瀏覽器）----
{
  const vm = await import('node:vm'), fsm = await import('node:fs');
  const ctx = { esc: x => String(x), TextEncoder, Uint8Array, DataView, Array, String, Math, Object, JSON };
  vm.createContext(ctx); vm.runInContext(fsm.readFileSync(new URL('../public/listview.js', import.meta.url), 'utf8') + ';this.lvXlsx=lvXlsx;', ctx);
  const z = ctx.lvXlsx(['編號', '公司'], [['00012', '甲公司 & <乙>'], ['00013', '']], '名片');
  const dv = new DataView(z.buffer), e = z.length - 22;
  const names = []; let p = dv.getUint32(e + 16, true);
  for (let i = 0; i < dv.getUint16(e + 10, true); i++) { const n = dv.getUint16(p + 28, true); names.push(new TextDecoder().decode(z.slice(p + 46, p + 46 + n))); p += 46 + n + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true); }
  const txt = new TextDecoder().decode(z);
  ok(dv.getUint32(0, true) === 0x04034b50 && dv.getUint32(e, true) === 0x06054b50 && names.includes('xl/worksheets/sheet1.xml') && names.length === 6, '清單匯出：Excel 檔為合法 zip（6 個檔案）');
  ok(txt.includes('<t xml:space="preserve">00012</t>') && txt.includes('甲公司 &amp; &lt;乙&gt;'), '清單匯出：Excel 保留前導零並跳脫特殊字元');
}

// ---- 標籤管理（CRUD）與歷史資料合併 ----
{
  const T = '標籤測試' + uniq;
  ok((await call(VW, 'tags', 'POST', { name: T })).status === 403, '標籤：檢視者不能新增');
  let r = await call(ED, 'tags', 'POST', { name: T, note: '說明' });
  ok(r.status === 201, '標籤：新增（還沒用在名片上）');
  ok((await call(ED, 'tags', 'POST', { name: T.toUpperCase() })).status === 409, '標籤：同名（不分大小寫）不能重複新增');
  ok((await call(ED, 'tags', 'POST', { name: 'a,b' })).status === 400, '標籤：名稱不能含逗號');
  r = await call(VW, 'tags');
  ok(r.status === 200 && r.data.tags.some(t => t.name === T && t.note === '說明'), '標籤：查看清單（含說明）');
  const c1 = (await call(ED, 'cards', 'POST', { name: '標籤人' + uniq, tags: T + ',另一個' + uniq })).data.card;
  r = await call(ED, 'tags/' + encodeURIComponent(T), 'PUT', { name: T + '新', note: '說明二' });
  let cc = (await call(ED, 'cards')).data.cards.find(c => c.id === c1.id);
  ok(r.status === 200 && r.data.changed === 1 && cc.tags.includes(T + '新') && !cc.tags.split(', ').includes(T), '標籤：改名同時更新名片');
  r = await call(ED, 'tags');
  ok(r.data.tags.some(t => t.name === T + '新' && t.note === '說明二') && !r.data.tags.some(t => t.name === T), '標籤：改名後定義與說明跟著改');
  r = await call(ED, 'tags/' + encodeURIComponent(T + '新'), 'PUT', { name: '另一個' + uniq });
  cc = (await call(ED, 'cards')).data.cards.find(c => c.id === c1.id);
  ok(cc.tags === '另一個' + uniq, '標籤：改成已有的標籤＝合併');
  r = await call(ED, 'tags/' + encodeURIComponent('另一個' + uniq), 'DELETE');
  cc = (await call(ED, 'cards')).data.cards.find(c => c.id === c1.id);
  ok(r.status === 200 && r.data.changed === 1 && !cc.tags && !(await call(ED, 'tags')).data.tags.some(t => t.name.startsWith('另一個' + uniq) || t.name.startsWith(T)), '標籤：刪除會從名片移除');

  // 暫存名片合併到已有名片：只補空白、加上影像；不覆蓋原有影像（除非選取代）
  const jpeg = () => { const b = new Uint8Array(1500); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; return b; };
  const up = async () => (await (await fetch(BASE + '/api/images', { method: 'POST', headers: { 'X-CRM': '1', 'Content-Type': 'image/jpeg', 'X-Dev-Email': ED }, body: jpeg() })).json()).id;
  const bid = (await call(ED, 'scan/batches', 'POST', { id: 'H-' + uniq, note: '歷史資料' })).data.batch.id;
  const it = (await call(ED, `scan/batches/${bid}/items`, 'POST', { front: await up() })).data.item;
  const it2 = (await call(ED, `scan/batches/${bid}/items`, 'POST', { front: await up() })).data.item;
  const base = (await call(ED, 'cards', 'POST', { name: '合併人' + uniq, title: '舊職稱' })).data.card;
  r = await call(ED, `scan/items/${it.id}/merge`, 'POST', { card_id: base.id, _v: base._v, data: { name: '合併人' + uniq, title: '舊職稱', mobile: '0912-000-111' } });
  ok(r.status === 200 && r.data.card.mobile === '0912-000-111' && r.data.card.img_front === it.front && r.data.card.title === '舊職稱', '合併：補上欄位與影像');
  r = await call(ED, `scan/items/${it.id}/merge`, 'POST', { card_id: base.id, data: { name: 'x' } });
  ok(r.status === 409, '合併：同一張暫存不能合併兩次');
  const v2 = r.status && (await call(ED, 'cards')).data.cards.find(c => c.id === base.id);
  r = await call(ED, `scan/items/${it2.id}/merge`, 'POST', { card_id: base.id, _v: v2._v, data: { name: '合併人' + uniq } });
  ok(r.status === 200 && r.data.card.img_front === it.front, '合併：預設不覆蓋原有影像');
  ok((await call(ED, `scan/items/${it2.id}/merge`, 'POST', { card_id: 'nope' })).status === 409, '合併：已存檔的暫存不能再合併');
  ok((await call(VW, `scan/items/${it2.id}/merge`, 'POST', { card_id: base.id })).status === 403, '合併：檢視者不能用');
}

// ---- v1.13.0 公司管理、聯絡狀態、個人設定（捷徑／我的最愛）、歷史資料暫存清空 ----
{
  let r = await call(VW, 'contact-statuses');
  ok(r.status === 200 && r.data.statuses.length >= 1, '聯絡狀態：所有人可讀，預設選項已建立 ' + (r.data.statuses || []).map(s => s.name).join('、'));
  ok((await call(VW, 'contact-statuses', 'POST', { name: 'x' })).status === 403, '聯絡狀態：檢視者不能新增');
  const sn = 'T狀態' + uniq.slice(-4);
  r = await call(ED, 'contact-statuses', 'POST', { name: sn, color: 'purple', note: '測試' });
  ok(r.status === 201 && r.data.statuses.some(s => s.name === sn && s.color === 'purple'), '聯絡狀態：編輯者可新增');
  ok((await call(ED, 'contact-statuses', 'POST', { name: sn })).status === 409, '聯絡狀態：重複名稱被拒');
  ok((await call(ED, 'contact-statuses', 'POST', { name: 'bad', color: '<x>' })).data.statuses.find(s => s.name === 'bad').color === 'gray', '聯絡狀態：不合法顏色改成灰色');
  await call(ED, 'contact-statuses/bad', 'DELETE');
  const ck = 'tco' + uniq;
  ok((await call(VW, 'companies/' + ck, 'PUT', { status: sn })).status === 403, '公司：檢視者不能改聯絡狀態');
  ok((await call(ED, 'companies/' + ck, 'PUT', { status: '不存在的狀態' })).status === 400, '公司：不存在的聯絡狀態被拒');
  r = await call(ED, 'companies/' + ck, 'PUT', { name: '測試公司', status: sn, note: '<b>備註</b>' });
  ok(r.status === 200 && r.data.company.status === sn && r.data.company.status_at > 0 && r.data.company.note === '<b>備註</b>', '公司：設定聯絡狀態與備註');
  const at1 = r.data.company.status_at;
  r = await call(ED, 'companies/' + ck, 'PUT', { note: '只改備註' });
  ok(r.data.company.status === sn && r.data.company.status_at === at1, '公司：只改備註時聯絡狀態與狀態時間不變');
  ok((await call(VW, 'companies')).data.companies.some(c => c.k === ck && c.name === '測試公司'), '公司：檢視者可讀公司清單');
  ok((await call(VW, 'contact-statuses')).data.statuses.find(s => s.name === sn).n === 1, '聯絡狀態：顯示使用中的公司數');
  const sn2 = sn + '改';
  r = await call(ED, 'contact-statuses/' + encodeURIComponent(sn), 'PUT', { name: sn2, sort: 5 });
  ok(r.status === 200 && (await call(ED, 'companies')).data.companies.find(c => c.k === ck).status === sn2, '聯絡狀態：改名時公司一起更新');
  r = await call(ED, 'contact-statuses/' + encodeURIComponent(sn2), 'DELETE');
  ok(r.status === 200 && r.data.changed === 1 && (await call(ED, 'companies')).data.companies.find(c => c.k === ck).status === '', '聯絡狀態：刪除後公司變成未設定');
  const logs = (await call(ADMIN, 'audit')).data.logs;
  ok(['status_create', 'status_update', 'status_delete', 'company_update'].every(a => logs.some(l => l.action === a)), '聯絡狀態／公司：有操作紀錄');

  ok((await call(VW, 'prefs/hack', 'PUT', { v: 1 })).status === 400, '個人設定：不支援的設定被拒');
  ok((await call(VW, 'prefs/shortcuts', 'PUT', { v: ['companies', 'favs'] })).status === 200, '個人設定：檢視者可存捷徑');
  ok((await call(VW, 'prefs/fav_companies', 'PUT', { v: [{ k: ck, name: '測試公司' }] })).status === 200, '個人設定：可存我的最愛');
  r = await call(VW, 'prefs');
  ok(r.data.prefs.shortcuts.join() === 'companies,favs' && r.data.prefs.fav_companies[0].k === ck, '個人設定：讀回自己的捷徑與我的最愛');
  ok(!(await call(ED, 'prefs')).data.prefs.fav_companies, '個人設定：別人看不到我的最愛');
  ok((await call(VW, 'prefs/shortcuts', 'PUT', { v: 'x'.repeat(30000) })).status === 400, '個人設定：內容太長被拒');

  // 歷史資料暫存清空：一次處理 3 張，重複呼叫到 left = 0；整批沒存過名片的批次一起刪除
  const jpeg = i => { const b = new Uint8Array(1500); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = i; b[4] = uniq.charCodeAt(0); return b; };
  const up = async i => (await (await fetch(BASE + '/api/images', { method: 'POST', headers: { 'X-CRM': '1', 'Content-Type': 'image/jpeg', 'X-Dev-Email': ED }, body: jpeg(i) })).json()).id;
  const hb = 'HC-' + uniq;
  await call(ED, 'scan/batches', 'POST', { id: hb, note: '歷史資料：test.pdf' });
  const imgs = [];
  for (let i = 0; i < 5; i++) { const id = await up(i); imgs.push(id); await call(ED, `scan/batches/${hb}/items`, 'POST', { front: id }); }
  ok((await call(VW, `scan/batches/${hb}/clear`, 'POST', {})).status === 403, '暫存清空：檢視者不能用');
  r = await call(ED, `scan/batches/${hb}/clear`, 'POST', {});
  ok(r.status === 200 && r.data.discarded === 3 && r.data.left === 2 && !r.data.batchRemoved, '暫存清空：第一次處理 3 張，還剩 2 張');
  r = await call(ED, `scan/batches/${hb}/clear`, 'POST', {});
  ok(r.data.left === 0 && r.data.batchRemoved, '暫存清空：清完後沒存過名片的批次一起刪除');
  ok((await call(ED, 'scan/batches/' + hb)).status === 404, '暫存清空：批次已不存在');
  ok((await fetch(BASE + '/api/images/' + imgs[0], { headers: { 'X-Dev-Email': ED } })).status === 404, '暫存清空：沒人用的影像已刪除');
  // 有存過名片的批次：只清未存檔的，批次與已存檔名片保留
  const hb2 = 'HC2-' + uniq;
  await call(ED, 'scan/batches', 'POST', { id: hb2, note: '歷史資料：b.pdf' });
  const i1 = (await call(ED, `scan/batches/${hb2}/items`, 'POST', { front: await up(7) })).data.item;
  await call(ED, `scan/batches/${hb2}/items`, 'POST', { front: await up(8) });
  const sv = await call(ED, `scan/items/${i1.id}/save`, 'POST', { data: { id: 'HC' + uniq, name: '暫存清空測試' } });
  r = await call(ED, `scan/batches/${hb2}/clear`, 'POST', {});
  const left = (await call(ED, 'scan/batches/' + hb2)).data;
  ok(sv.status === 201 && r.data.left === 0 && !r.data.batchRemoved && left.items.length === 1 && left.items[0].status === 'saved', '暫存清空：已存檔的名片與批次保留');
  ok((await call(ED, 'cards')).data.cards.some(c => c.id === 'HC' + uniq), '暫存清空：客戶名片不受影響');
}

// ---- v1.14.0 上傳大小檢查（伺服器端）----
{
  const big = JSON.stringify({ cards: [{ id: 'x', note: 'x'.repeat(17 * 1048576) }] });
  const r = await fetch(BASE + '/api/cards/import', { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': ADMIN, 'Content-Type': 'application/json' }, body: big });
  const d = await r.json().catch(() => ({}));
  ok(r.status === 413 && /16 MB/.test(d.error || ''), '上傳檢查：超過 16 MB 的資料請求被拒並說明上限');
  const im = new Uint8Array(1600000); im[0] = 0xff; im[1] = 0xd8; im[2] = 0xff;
  const r2 = await fetch(BASE + '/api/images', { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': ED, 'Content-Type': 'image/jpeg' }, body: im });
  ok(r2.status === 413, '上傳檢查：太大的圖片被拒');
  const r3 = await fetch(BASE + '/api/images', { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': ED, 'Content-Type': 'application/pdf' }, body: new Uint8Array(100) });
  ok(r3.status === 400, '上傳檢查：不是圖片格式被拒');
}
// ---- 上傳檔案檢查（前端共用規則，單元測試）----
{
  const sb = { alertBox() {}, openModal() {}, esc: s => s };
  vm.runInNewContext(fs.readFileSync(new URL('../public/upload-rules.js', import.meta.url), 'utf8') + ';this.checkUpload=checkUpload;this.R=UPLOAD_RULES;', sb);
  const F = (name, size, type = '') => ({ name, size, type });
  ok(sb.checkUpload([F('a.pdf', 5675846)], ['pdf']) === '', '上傳檢查：5.7 MB PDF 可以');
  ok(/太大/.test(sb.checkUpload([F('a.pdf', 51 * 1048576)], ['pdf'])), '上傳檢查：超過 50 MB 的 PDF 被擋');
  ok(/格式不支援/.test(sb.checkUpload([F('a.xls', 1000)], ['sheet'])), '上傳檢查：.xls 被擋');
  ok(/格式不支援/.test(sb.checkUpload([F('a.heic', 1000)], ['image'])), '上傳檢查：HEIC 被擋並說明');
  ok(/空的/.test(sb.checkUpload([F('a.csv', 0)], ['sheet'])), '上傳檢查：空檔案被擋');
  ok(sb.checkUpload([F('photo', 1000, 'image/jpeg')], ['image']) === '', '上傳檢查：手機相機沒有副檔名的 JPG 可以');
  ok(/最多選 30/.test(sb.checkUpload(Array.from({ length: 31 }, () => F('a.jpg', 10)), ['image'], { maxFiles: 30 })), '上傳檢查：檔案數量上限');
  ok(sb.R.sheet.maxRows === 1000 && sb.R.pdf.maxPages === 30, '上傳檢查：筆數與頁數上限設定');
}

// ---- v1.15.0 CSV 欄位標題的其他寫法、特殊符號（單元測試）----
{
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const pick = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
  const code = pick('const CSV_HEAD_TAGS', '// 客戶名片清單的欄位') + pick('function parseCsv', 'function cardsFromCsv') + ';this.m=csvHeaderMap;this.p=parseCsv;this.K=CSV_KEYS;';
  const sb = {}; vm.runInNewContext(code, sb);
  const csv = '\ufeff名片編號,分類,公司名稱/機構,公司英文簡稱,姓名,英文姓名,職稱,部門,公司電話,手機,LINE ID,Email,公司地址,自訂欄\n'
    + '01048,G01,聯合醫事法政研究中心,united medical,劉威佐,"Dr. Wei-Tso (Wayne), LIU",律師／專利代理人,,(02)7755-7538#12,,,wayne.liu@umed.com.tw,"Bldg 1/885 Mountain Hwy, Bayswater VIC 3153澳洲",x\n';
  const rows = sb.p(csv.replace(/^\ufeff/, '')), mp = sb.m(rows[0]);
  const d = Object.fromEntries(sb.K.map((k, i) => [k, mp.idx[i] >= 0 ? rows[1][mp.idx[i]] : undefined]));
  ok(d.company === '聯合醫事法政研究中心' && d.abbr === 'united medical' && d.name === '劉威佐' && d.line === '' && d.addr.startsWith('Bldg 1/885'), 'CSV 標題：公司名稱/機構、公司英文簡稱、姓名、LINE ID、公司地址都對應得到');
  ok(d.ename === 'Dr. Wei-Tso (Wayne), LIU' && d.title === '律師／專利代理人' && d.tel === '(02)7755-7538#12', 'CSV 特殊符號：引號內逗號、括號、全形斜線、# 分機都保留');
  ok(mp.unknown.length === 1 && mp.unknown[0].h === '自訂欄', 'CSV 標題：不認得的欄位會列出來讓使用者選');
  ok(sb.m(['中文公司/機構', '英文縮稱', '中文姓名', 'Line', '建檔日期\nyyyymmdd']).unknown.length === 0, 'CSV 標題：系統原本的標題仍然認得');
  ok(sb.m(['ＥＭＡＩＬ', ' 手 機 ']).idx.filter(x => x >= 0).length === 2, 'CSV 標題：全形、大小寫、空白不影響');
}

// ---- v1.15.1 匯入時檔案沒有的欄位保留原本資料 ----
{
  const id = 'KP' + uniq.slice(-6);
  await call(ADMIN, 'cards/import', 'POST', { cards: [{ id, company: '保留公司', name: '保留測試', app: '應用A', addr: '台北市', tags: 'T保留' }] });
  const r = await call(ADMIN, 'cards/import', 'POST', { cards: [{ id, name: '保留測試', email: 'keep@test.tw' }] });
  const c = (await call(ADMIN, 'cards')).data.cards.find(x => x.id === id);
  ok(r.status === 200 && c.email === 'keep@test.tw' && c.app === '應用A' && c.addr === '台北市' && c.company === '保留公司' && c.tags === 'T保留', '匯入：檔案沒有的欄位保留原本資料（不會被清空）');
  await call(ADMIN, 'cards/import', 'POST', { cards: [{ id, name: '保留測試', addr: '' }] });
  ok((await call(ADMIN, 'cards')).data.cards.find(x => x.id === id).addr === '', '匯入：檔案有這一欄但是空白時才清空');
}

// ---- v1.18.0 我的名片（個人資料、專屬連結、付費自訂連結名稱、公開網頁名片／LINE 名片）----
{
  const jpeg = i => { const b = new Uint8Array(1800); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = i; for (let k = 4; k < 1800; k++) b[k] = (k * 3 + i) % 256; return b; };
  const upMine = async (who, bytes) => { const res = await fetch(BASE + '/api/my-card/images', { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': who, 'Content-Type': 'image/jpeg' }, body: bytes }); return { status: res.status, data: await res.json().catch(() => null) }; };
  const pub = async (slug, sub = '') => { const res = await fetch(BASE + '/api/public/card/' + slug + sub); return { status: res.status, ct: res.headers.get('Content-Type'), data: (res.headers.get('Content-Type') || '').includes('json') ? await res.json() : null }; };
  let r = await call(VW, 'my-card');
  ok(r.status === 200 && /^[0-9a-f]{8}$/.test(r.data.card.slug), '我的名片：第一次打開自動建立，連結名稱系統產生 8 碼（檢視者也能用）');
  const vw = r.data.card;
  ok(vw.data.name === '檢視' && vw.published === false && vw.paid === false, '我的名片：預先帶入帳號姓名、預設不公開、免費方案');
  ok(MY_KEYS_ALL.every(k => k in vw.data), '我的名片：所有欄位都有（空白也列出）');
  const ed = (await call(ED, 'my-card')).data.card;
  ok(ed.slug !== vw.slug, '我的名片：每個人各自一張、連結名稱不同');
  ok((await call(VW, 'my-card', 'PUT', { data: { name: '陳小華', email: 'bad' }, _v: vw._v })).status === 400, '我的名片：Email 格式錯誤被擋');
  ok((await call(VW, 'my-card', 'PUT', { data: { name: '陳小華', taxid: '123' }, _v: vw._v })).status === 400, '我的名片：統一編號格式錯誤被擋');
  r = await call(VW, 'my-card', 'PUT', { data: { name: '陳小華', ename: 'Hua Chen', title: '經理', company: '測試公司', mobile: '0912-345-678', tel: '(02)1234-5678#12', email: 'hua@test.tw', line: 'hua_line', web: 'www.test.tw', addr: '台北市信義路1號', intro: '你好\n我是小華', fax: '02-1234-0000' }, _v: vw._v });
  ok(r.status === 200 && r.data.card.data.web === 'https://www.test.tw' && r.data.card.data.ename === 'Hua Chen', '我的名片：儲存（網址自動補 https://）');
  const v1 = r.data.card._v;
  ok((await call(VW, 'my-card', 'PUT', { data: { name: '舊視窗' }, _v: vw._v })).status === 409, '我的名片：用舊版本存檔被擋（另一個裝置剛改過）');
  ok((await call(VW, 'my-card')).data.card.data.name === '陳小華', '我的名片：別的裝置的修改沒被蓋掉');
  ok((await call(ED, 'my-card')).data.card.data.name !== '陳小華', '我的名片：別人看不到、改不到我的名片（只讀寫自己的）');
  // 公開
  ok((await pub(vw.slug)).status === 404, '網頁名片：還沒公開時公開連結回 404');
  r = await call(VW, 'my-card', 'PUT', { published: true, web: { theme: 'green', show: { fax: false } }, _v: v1 });
  ok(r.status === 200 && r.data.card.published && r.data.card.web.theme === 'green', '網頁名片：公開、設定顏色');
  let p = await pub(vw.slug);
  ok(p.status === 200 && p.data.card.data.name === '陳小華' && p.data.card.data.mobile === '0912-345-678', '網頁名片：公開後不用登入就讀得到');
  ok(!('fax' in p.data.card.data) && !('_v' in p.data.card) && !('plan' in p.data.card), '網頁名片：取消勾選的欄位（傳真）與內部資料不會公開');
  ok(!JSON.stringify(p.data).includes(VW), '網頁名片：不會洩漏帳號 Email');
  ok((await pub(vw.slug.toUpperCase())).status === 200, '網頁名片：連結名稱不分大小寫');
  let h = await fetch(BASE + '/share/' + vw.slug); let html = await h.text();
  ok(h.status === 200 && html.includes('og:title') && html.includes('陳小華') && html.includes('mycard-kit.js'), '網頁名片：/share/<連結名稱> 頁面含連結預覽（標題）');
  h = await fetch(BASE + '/share/zz-not-exist-' + uniq); html = await h.text();
  ok(h.status === 200 && !html.includes('陳小華'), '網頁名片：不存在的連結也能開頁（顯示找不到）');
  // 圖片：只能用自己上傳的
  let im = await upMine(VW, jpeg(1));
  ok(im.status === 201 && im.data.id, '我的名片：檢視者也能上傳自己名片的照片');
  const other = await upMine(ED, jpeg(2));
  let cur = (await call(VW, 'my-card')).data.card;
  ok((await call(VW, 'my-card', 'PUT', { images: { photo: other.data.id }, _v: cur._v })).status === 400, '我的名片：不能把別人上傳的圖片放進自己的公開名片');
  r = await call(VW, 'my-card', 'PUT', { images: { photo: im.data.id }, _v: cur._v });
  ok(r.status === 200 && r.data.card.data.photo === im.data.id && r.data.card.data.name === '陳小華', '我的名片：設定大頭照（其他欄位保留）');
  p = await pub(vw.slug, '/img/photo');
  ok(p.status === 200 && p.ct === 'image/jpeg', '網頁名片：公開的大頭照不用登入就讀得到');
  ok((await pub(vw.slug, '/img/img_back')).status === 404, '網頁名片：沒有的圖片回 404');
  r = await call(VW, 'my-card', 'PUT', { web: { theme: 'green', show: { fax: false, photo: false } }, _v: r.data.card._v });
  ok((await pub(vw.slug, '/img/photo')).status === 404 && !(await pub(vw.slug)).data.card.imgs.photo, '網頁名片：取消勾選大頭照後不公開');
  r = await call(VW, 'my-card', 'PUT', { line: { theme: 'red', hero: 'photo', btns: { map: false } }, web: { theme: 'green', show: { fax: false } }, _v: r.data.card._v });
  p = await pub(vw.slug);
  ok(p.data.card.line.theme === 'red' && p.data.card.line.hero === 'photo' && p.data.card.line.btns.map === false, 'LINE 名片：設定（顏色、大圖、按鈕）');
  // 連結名稱：免費只能系統產生；付費才能自訂
  const want = 'hua-' + uniq;
  r = await call(VW, 'my-card/slug', 'PUT', { slug: want });
  ok(r.status === 402 && r.data.code === 'pay', '連結名稱：免費方案不能自訂（提示付費）');
  ok((await call(VW, 'my-card/admin')).status === 403, '名片方案管理：非管理員不能用');
  r = await call(VW, 'my-card/plan-request', 'POST', {});
  ok(r.status === 200 && r.data.card.plan_req > 0, '連結名稱：申請付費方案');
  r = await call(ADMIN, 'my-card/admin');
  ok(r.status === 200 && r.data.cards.some(c => c.email === VW && c.plan_req > 0 && c.slug === vw.slug), '名片方案管理：管理員看得到申請');
  ok((await call(ADMIN, 'my-card/admin/' + encodeURIComponent(VW), 'PUT', { plan: 'paid', paid_until: 0 })).status === 200, '名片方案管理：設為付費');
  cur = (await call(VW, 'my-card')).data.card;
  ok(cur.paid && cur.plan_req === 0, '連結名稱：付費方案生效、申請清除');
  ok((await call(VW, 'my-card/slug', 'PUT', { slug: 'api' })).status === 400, '連結名稱：保留字被擋');
  ok((await call(VW, 'my-card/slug', 'PUT', { slug: 'A b' })).status === 400, '連結名稱：格式錯誤被擋');
  ok((await call(VW, 'my-card/slug', 'PUT', { slug: 'abcdef12' })).status === 400, '連結名稱：不能自訂成 8 碼系統格式');
  ok([400, 409].includes((await call(VW, 'my-card/slug', 'PUT', { slug: ed.slug })).status), '連結名稱：別人的連結名稱不能用');
  r = await call(VW, 'my-card/slug', 'PUT', { slug: want.toUpperCase() });
  ok(r.status === 200 && r.data.card.slug === want, '連結名稱：付費後可自訂（自動轉小寫）');
  ok((await pub(want)).status === 200 && (await pub(vw.slug)).status === 404, '連結名稱：新連結可用、舊連結失效');
  ok((await call(ED, 'my-card/slug', 'PUT', { slug: want })).status === 402, '連結名稱：別人（免費）不能搶用');
  await call(ADMIN, 'my-card/admin/' + encodeURIComponent(ED), 'PUT', { plan: 'paid' });
  ok((await call(ED, 'my-card/slug', 'PUT', { slug: want })).status === 409, '連結名稱：已被使用的不能重複');
  ok((await call(ADMIN, 'my-card/admin/' + encodeURIComponent(ED), 'PUT', { plan: 'paid', paid_until: Date.now() - 1000 })).status === 200 && !(await call(ED, 'my-card')).data.card.paid, '名片方案：付費到期後回到免費');
  // 管理者停止公開
  await call(ADMIN, 'my-card/admin/' + encodeURIComponent(VW), 'PUT', { plan: 'paid', blocked: true });
  ok((await pub(want)).status === 404 && (await call(VW, 'my-card')).data.card.blocked, '名片方案管理：停止公開後連結回 404');
  await call(ADMIN, 'my-card/admin/' + encodeURIComponent(VW), 'PUT', { plan: 'paid', blocked: false });
  ok((await pub(want)).status === 200, '名片方案管理：恢復公開');
  // 設定
  ok((await call(ADMIN, 'my-card/admin/settings', 'PUT', { liff_id: 'bad id', pay_note: '' })).status === 400, '名片設定：LIFF ID 格式錯誤被擋');
  r = await call(ADMIN, 'my-card/admin/settings', 'PUT', { liff_id: '1234567890-AbCdEfGh', pay_note: 'NT$300／年' });
  ok(r.status === 200 && (await pub(want)).data.card.liff_id === '1234567890-AbCdEfGh' && (await call(VW, 'my-card')).data.settings.pay_note === 'NT$300／年', '名片設定：LIFF ID 與收費說明');
  await call(ADMIN, 'my-card/admin/settings', 'PUT', { liff_id: '', pay_note: '' });
  // AI 辨識：我的名片的掃描任何角色都可以用
  const ai = async (who, q) => (await fetch(BASE + '/api/ai/read' + q, { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': who, 'Content-Type': 'image/jpeg' }, body: jpeg(3) })).status;
  ok(await ai(VW, '') === 403, '名片掃描：檢視者不能用一般 AI 辨識');
  ok(await ai(VW, '?mine=1') !== 403, '名片掃描：檢視者可以用 AI 辨識自己的名片');
  ok((await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'mycard_slug'), '我的名片：有操作紀錄');
  // 共用元件：vCard、Flex Message
  const sb = { self: {} };
  vm.runInNewContext(fs.readFileSync(new URL('../public/mycard-kit.js', import.meta.url), 'utf8'), sb);
  const K = sb.self.MyCardKit, card = (await pub(want)).data.card;
  const vc = K.vcard(card, 'https://x.tw');
  ok(vc.startsWith('BEGIN:VCARD') && vc.includes('FN:陳小華') && vc.includes('TEL;TYPE=CELL:0912-345-678') && vc.includes('URL;TYPE=名片:https://x.tw/share/' + want), 'vCard：加入聯絡人格式');
  const fx = K.flexMessage(card, 'https://x.tw');
  const uris = JSON.stringify(fx).match(/"uri":"[^"]+"/g) || [];
  ok(fx.type === 'flex' && fx.contents.type === 'bubble' && fx.altText.includes('陳小華'), 'LINE 名片：產生 Flex Message');
  ok(uris.length && uris.every(u => /"uri":"(https:|tel:)/.test(u)), 'LINE 名片：按鈕連結都是 LINE 接受的格式（https、tel）');
  ok(JSON.stringify(fx).includes('tel:0912345678') && JSON.stringify(fx).includes('tel:0212345678,12') && !JSON.stringify(fx).includes('google.com/maps'), 'LINE 名片：電話含分機、關掉的按鈕不會出現');
  ok(K.FIELDS.map(f => f.k).sort().join() === [...MY_KEYS_ALL].sort().join(), '前端欄位與伺服器欄位一致');
  // 📱 用手機拍（我的名片）：任何角色都能用，但只能用在自己的「我的名片：手機拍照」批次
  {
    const pcall = async (tok, path, method = 'GET', body, raw) => {
      const headers = { 'X-CRM': '1', 'X-Pair': tok };
      if (raw) headers['Content-Type'] = 'image/jpeg'; else if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(BASE + '/api/pair' + path, { method, headers, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
      return { status: res.status, data: await res.json().catch(() => null) };
    };
    let b = await call(VW, 'my-card/phone-batch', 'POST', {});
    ok(b.status === 200 && b.data.batch_id, '名片掃描手機拍：檢視者取得自己的手機拍照批次');
    ok((await call(VW, 'my-card/phone-batch', 'POST', {})).data.batch_id === b.data.batch_id, '名片掃描手機拍：同一人只有一個批次');
    const mb = b.data.batch_id;
    ok((await call(ED, 'scan/batches/' + encodeURIComponent(mb))).status === 404, '名片掃描手機拍：別人看不到這個批次');
    ok((await call(VW, 'scan/batches', 'POST', { note: '別的', private: 1 })).status === 403, '名片掃描手機拍：檢視者仍不能建立一般批次');
    ok((await call(VW, 'scan/batches', 'GET')).status === 403, '名片掃描手機拍：檢視者仍不能看掃描暫存清單');
    const pr = await call(VW, 'scan/pairs', 'POST', { batch_id: mb });
    ok(pr.status === 201 && pr.data.token, '名片掃描手機拍：檢視者可產生 QR code 連結');
    const tok = pr.data.token;
    ok((await pcall(tok, '')).status === 200, '名片掃描手機拍：手機免登入連線');
    const f = await pcall(tok, '/images', 'POST', undefined, jpeg(9));
    ok(f.status === 201, '名片掃描手機拍：手機上傳正面');
    const it = await pcall(tok, '/items', 'POST', { front: f.data.id });
    ok(it.status === 201, '名片掃描手機拍：手機送出名片');
    ok((await call(VW, 'scan/pairs/' + pr.data.id)).data.n === 1, '名片掃描手機拍：電腦看到傳來 1 張');
    const items = (await call(VW, 'scan/batches/' + encodeURIComponent(mb))).data.items;
    ok(items.length >= 1 && items.some(x => x.front === f.data.id), '名片掃描手機拍：電腦讀得到照片');
    cur = (await call(VW, 'my-card')).data.card;
    ok((await call(VW, 'my-card', 'PUT', { images: { img_front: f.data.id }, web: { show: {} }, _v: cur._v })).status === 200, '名片掃描手機拍：手機照片直接存進我的名片');
    ok((await call(VW, 'scan/items/' + it.data.item.id, 'DELETE')).status === 200, '名片掃描手機拍：存檔後移除暫存');
    ok((await pub(want, '/img/img_front')).status === 200, '名片掃描手機拍：移除暫存後名片圖片仍在');
    ok((await call(VW, 'scan/pairs/' + pr.data.id, 'DELETE')).status === 200 && (await pcall(tok, '')).status === 401, '名片掃描手機拍：中斷後連結失效');
  }
}

let vwFeed = '';
// ---- v1.20.0 重要日期提醒（個人資料、農曆、行事曆訂閱）----
{
  await import('../public/remind-core.js');
  const R = globalThis.RemindCore;
  // 農曆表與 ICU（Node 內建 Intl 中國曆）逐日比對
  const f = new Intl.DateTimeFormat('en-u-ca-chinese', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
  let bad = 0;
  for (let t = Date.UTC(1901, 2, 1); t < Date.UTC(2100, 10, 1); t += 864e5 * 5) {
    const s = R.ymd(t), p = Object.fromEntries(f.formatToParts(new Date(t)).map(x => [x.type, x.value])), l = R.solarToLunar(s);
    if (l.y !== +p.relatedYear || l.m !== parseInt(p.month, 10) || l.d !== +p.day || l.leap !== /bis/.test(p.month)) bad++;
    if (!l.leap && R.lunarToSolar(l.y, l.m, l.d) !== s) bad++;
  }
  ok(bad === 0, '提醒：農曆表 1901～2100 與 Intl 中國曆一致（國曆↔農曆）');
  ok(R.lunarToSolar(2026, 11, 6) === '2026-12-14' && R.lunarLabel(11, 6) === '冬月初六', '提醒：農曆冬月初六＝2026/12/14');
  ok(R.lunarToSolar(2025, 6, 30) === '2025-07-24' && R.lunarToSolar(2025, 7, 1) === '2025-08-23', '提醒：閏六月年份，六月與七月換算正確（閏月不算）');
  const leap = { id: 'a', kind: 'birthday', person: '王小明', month: 2, day: 29, year: 1980, lunar: 0, repeat: 'yearly', advance: 3 };
  ok(R.occurrences(leap, '2027-01-01', '2028-12-31').map(o => o.date).join() === '2027-02-28,2028-02-29', '提醒：2/29 生日在平年改成 2/28');
  ok(R.nextOccurrence(leap, '2026-12-14').n === 47, '提醒：有出生年時算出幾歲');
  ok(R.validate({ ...leap, repeat: 'once', year: 0 }) && R.validate({ ...leap, month: 4, day: 31 }) && !R.validate(leap), '提醒：輸入檢查（只提醒一次要年份、4/31 不存在）');
  const ics = R.buildIcs([{ ...leap, note: '喜歡紅酒, 不喝咖啡;' }], { today: '2026-12-14' });
  ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.includes('DTSTART;VALUE=DATE:20270228') && ics.includes('SUMMARY:🎂 王小明 47 歲生日'), 'iCal：全天事件、歲數');
  ok(ics.includes('TRIGGER:-PT63H') && ics.includes('SUMMARY:⏰ 3 天後（2/28）🎂 王小明 47 歲生日') && ics.includes('DTSTART;VALUE=DATE:20270225'), 'iCal：提前 3 天的 VALARM 與「⏰ 3 天後」預告事件');
  ok(ics.includes('喜歡紅酒\\, 不喝咖啡\\;') && ics.split('\r\n').every(l => new TextEncoder().encode(l).length <= 75), 'iCal：特殊字元跳脫、每行不超過 75 位元組');
  ok(/recur=RRULE%3AFREQ%3DYEARLY/.test(R.googleLink(leap, '2026-12-14')) && !/recur=/.test(R.googleLink({ ...leap, lunar: 1, month: 8, day: 15 }, '2026-12-14')), 'Google 連結：國曆每年重複、農曆只加下一次');

  // API：個人的資料，別人看不到、改不到
  const cid = (await call(ADMIN, 'cards')).data.cards[0];
  r = await call(ED, 'reminders', 'POST', { card_id: cid.id, person: cid.name, kind: 'birthday', month: 8, day: 15, year: 1970, lunar: 1, advance: 7, note: '中秋生日' });
  ok(r.status === 201 && r.data.reminder.lunar === 1 && r.data.reminder.email === ED, '提醒 API：新增（農曆生日、指定客戶名片）');
  const rid = r.data.reminder.id, v0 = r.data.reminder.updated_at;
  ok((await call(ED, 'reminders', 'POST', { person: '某人', kind: 'custom', month: 1, day: 1 })).status === 400, '提醒 API：自訂提醒沒填事項名稱被擋');
  ok((await call(ED, 'reminders', 'POST', { kind: 'birthday', month: 2, day: 30 })).status === 400, '提醒 API：沒指定對象、日期不存在被擋');
  r = await call(VW, 'reminders', 'POST', { person: '陳太太', kind: 'anniversary', month: 5, day: 20, year: 2000, advance: 1 });
  ok(r.status === 201, '提醒 API：檢視者也可以用（個人資料）');
  const vwId = r.data.reminder.id;
  ok(!(await call(ED, 'reminders')).data.reminders.some(x => x.id === vwId) && !(await call(ADMIN, 'reminders')).data.reminders.some(x => x.id === rid), '提醒 API：只看得到自己的（管理者也看不到別人的）');
  ok((await call(ADMIN, 'reminders/' + rid, 'PUT', { note: 'x' })).status === 404 && (await call(ADMIN, 'reminders/' + rid, 'DELETE')).status === 404, '提醒 API：別人的提醒改不到、刪不到');
  r = await call(ED, 'reminders/' + rid, 'PUT', { advance: 3, _v: v0 });
  ok(r.status === 200 && r.data.reminder.advance === 3 && r.data.reminder.lunar === 1, '提醒 API：修改（沒給的欄位保留）');
  ok((await call(ED, 'reminders/' + rid, 'PUT', { advance: 14, _v: v0 })).status === 409, '提醒 API：舊版本存檔被擋（409）');
  // 行事曆訂閱
  const feed = (await call(ED, 'reminders/feed')).data.feed;
  ok(feed && /^\/api\/cal\/[A-Za-z0-9_-]{20,40}\.ics$/.test(feed.path) && (await call(ED, 'reminders/feed')).data.feed.path === feed.path, '行事曆：取得固定的私密訂閱網址');
  let cr = await fetch(BASE + feed.path);
  let body = await cr.text();
  ok(cr.status === 200 && (cr.headers.get('Content-Type') || '').startsWith('text/calendar') && body.includes('BEGIN:VEVENT'), '行事曆：不用登入可訂閱（text/calendar）');
  ok(body.includes((cid.name || cid.ename)) && body.includes('農曆') && !body.includes('陳太太'), '行事曆：只有自己的提醒、對象用名片目前的姓名');
  ok((await call(ED, 'reminders/feed')).data.feed.last_fetch > 0, '行事曆：記錄最後一次被抓取的時間');
  ok((await fetch(BASE + '/api/cal/AAAAAAAAAAAAAAAAAAAAAAAAAAAA.ics')).status === 404, '行事曆：錯誤的網址 404');
  const nf = (await call(ED, 'reminders/feed/reset', 'POST', {})).data.feed;
  ok(nf.path !== feed.path && (await fetch(BASE + feed.path)).status === 404 && (await fetch(BASE + nf.path)).status === 200, '行事曆：重設網址後舊網址失效');
  ok((await call(ED, 'reminders/' + rid, 'DELETE')).status === 200 && !(await (await fetch(BASE + nf.path)).text()).includes('中秋生日'), '提醒 API：刪除後行事曆也移除');
  vwFeed = (await call(VW, 'reminders/feed')).data.feed.path;
  ok((await fetch(BASE + vwFeed)).status === 200, '行事曆：檢視者也有自己的訂閱網址');
  ok((await call(ED, 'audit')).status === 403 || (await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'reminder_create'), '提醒 API：有操作紀錄');
}

// ---- 停用 ----
await call(ADMIN, 'users/' + encodeURIComponent(VW), 'PUT', { status: 'disabled' });
ok((await call(VW, 'cards')).status === 403, '停用後無法讀取');
ok((await call(VW, 'apply', 'POST', { display: 'x' })).status === 403, '停用者不能自行重新申請');
ok((await fetch(BASE + vwFeed)).status === 404, '行事曆：帳號停用後訂閱網址立即失效');
r = await call(ADMIN, 'audit');
ok(['user_apply', 'user_approve', 'card_create', 'card_update', 'card_delete', 'backup_restore'].every(a => r.data.logs.some(l => l.action === a)), '操作紀錄完整');

// ---- 手機配對拍照 ----
{
  const jpeg = (n = 2000) => { const b = new Uint8Array(n); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; for (let i = 3; i < n; i++) b[i] = i % 256; return b; };
  const pcall = async (tok, path, method = 'GET', body, raw) => {
    const headers = { 'X-CRM': '1' }; if (tok) headers['X-Pair'] = tok;
    if (raw) headers['Content-Type'] = 'image/jpeg'; else if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + '/api/pair' + path, { method, headers, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
    let data = null; try { data = await res.json(); } catch {}
    return { status: res.status, data };
  };
  const pb = '手機配對-' + uniq;
  await call(ED, 'scan/batches', 'POST', { id: pb });
  ok((await call(VW, 'scan/pairs', 'POST', { batch_id: pb })).status === 403, '配對：檢視者不能產生手機連結');
  let p = await call(ED, 'scan/pairs', 'POST', { batch_id: pb });
  ok(p.status === 201 && p.data.token && p.data.id, '配對：產生手機連結');
  const tok = p.data.token, pid = p.data.id;
  ok((await pcall('', '')).status === 401, '配對：沒有權杖被拒');
  ok((await pcall('x'.repeat(30), '')).status === 401, '配對：錯誤權杖被拒');
  ok((await call(ED, 'scan/pairs/' + pid)).data.last_seen === 0, '配對：手機尚未連線');
  let q = await pcall(tok, '');
  ok(q.status === 200 && q.data.batch_id === pb, '配對：手機免登入讀到批號');
  ok((await call(ED, 'scan/pairs/' + pid)).data.last_seen > 0, '配對：電腦端看得到手機已連線');
  ok((await call(ADMIN, 'scan/pairs/' + pid)).status === 404, '配對：別人看不到我的配對');
  const f = await pcall(tok, '/images', 'POST', undefined, jpeg());
  const b = await pcall(tok, '/images', 'POST', undefined, jpeg(3000));
  ok(f.status === 201 && b.status === 201, '配對：手機上傳正反面');
  q = await pcall(tok, '/items', 'POST', { front: f.data.id, back: b.data.id });
  ok(q.status === 201 && q.data.item.seq === 1 && q.data.n === 1, '配對：存進批次第 1 張');
  r = await call(ED, 'scan/batches/' + encodeURIComponent(pb));
  ok(r.data.items.length === 1 && r.data.items[0].front === f.data.id && r.data.items[0].back === b.data.id, '配對：電腦端看到手機傳來的名片');
  ok((await call(ED, 'scan/pairs/' + pid)).data.n === 1, '配對：電腦端計數 1 張');
  ok((await pcall(tok, '/items', 'POST', { front: 'bogusbogusbogusbogus' })).status === 400, '配對：圖片不存在被拒');
  ok((await pcall(tok, '/../cards')).status !== 200 && (await pcall(tok, '/cards')).status === 404, '配對：權杖不能做其他事');
  // 改批號後，手機照樣傳進同一批
  const pb2 = pb + '改';
  await call(ED, 'scan/batches/' + encodeURIComponent(pb), 'PUT', { id: pb2 });
  ok((await pcall(tok, '')).data.batch_id === pb2, '配對：修改批號後手機跟著換批號');
  // 產生新連結後舊的失效；中斷後失效
  p = await call(ED, 'scan/pairs', 'POST', { batch_id: pb2 });
  ok((await pcall(tok, '')).status === 401, '配對：同一批重新產生連結，舊連結失效');
  ok((await pcall(p.data.token, '')).status === 200, '配對：新連結可用');
  await call(ED, 'scan/pairs/' + p.data.id, 'DELETE');
  ok((await pcall(p.data.token, '')).status === 401 && (await call(ED, 'scan/pairs/' + p.data.id)).data.active === false, '配對：中斷後手機連結失效');
  // 產生連結的人被降為檢視者，連結立即失效
  p = await call(ED, 'scan/pairs', 'POST', { batch_id: pb2 });
  await call(ADMIN, 'users/' + encodeURIComponent(ED), 'PUT', { role: 'viewer' });
  ok((await pcall(p.data.token, '')).status === 403, '配對：產生者失去編輯權限後連結失效');
  await call(ADMIN, 'users/' + encodeURIComponent(ED), 'PUT', { role: 'editor' });
}

// ---- 多人同時作業（rules.md §8）：歷史資料暫存各自獨立；共用資料不能互相蓋掉 ----
{
  const jpeg = i => { const b = new Uint8Array(1500); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = i; b[4] = 77; b[5] = uniq.charCodeAt(1); return b; };
  const up = async (who, i) => (await (await fetch(BASE + '/api/images', { method: 'POST', headers: { 'X-CRM': '1', 'Content-Type': 'image/jpeg', 'X-Dev-Email': who }, body: jpeg(i) })).json()).id;
  const pa = 'HS甲-' + uniq, pb = 'HS乙-' + uniq;
  r = await call(ED, 'scan/batches', 'POST', { id: pa, note: '歷史資料：甲.pdf', private: 1 });
  ok(r.status === 201 && r.data.batch.private === 1, '多人：建立私人批次（歷史資料）');
  await call(ADMIN, 'scan/batches', 'POST', { id: pb, note: '歷史資料：乙.pdf', private: 1 });
  const ia = (await call(ED, `scan/batches/${encodeURIComponent(pa)}/items`, 'POST', { front: await up(ED, 1) })).data.item;
  ok(!!ia, '多人：自己的私人批次可以加入名片');
  const lsE = (await call(ED, 'scan/batches')).data.batches.map(b => b.id), lsA = (await call(ADMIN, 'scan/batches')).data.batches.map(b => b.id);
  ok(lsE.includes(pa) && !lsE.includes(pb), '多人：批次清單只看得到自己的歷史資料');
  ok(lsA.includes(pb) && !lsA.includes(pa), '多人：別人（包括管理者）看不到我的歷史資料');
  ok(!(await call(ADMIN, 'scan/batches?q=' + encodeURIComponent('HS甲'))).data.batches.length, '多人：用批號查詢也查不到別人的歷史資料');
  ok((await call(ADMIN, 'scan/batches/' + encodeURIComponent(pa))).status === 404, '多人：不能開啟別人的歷史資料批次');
  ok((await call(ADMIN, `scan/batches/${encodeURIComponent(pa)}/items`, 'POST', { front: await up(ADMIN, 2) })).status === 404, '多人：不能把名片加進別人的批次');
  ok((await call(ADMIN, `scan/batches/${encodeURIComponent(pa)}`, 'PUT', { note: 'x' })).status === 404, '多人：不能改別人的批次');
  ok((await call(ADMIN, `scan/batches/${encodeURIComponent(pa)}/clear`, 'POST', {})).status === 404, '多人：不能清空別人的歷史資料');
  ok((await call(ADMIN, 'scan/items/' + ia.id, 'PUT', { data: { name: '亂改' } })).status === 404, '多人：不能改別人批次裡的暫存名片');
  ok((await call(ADMIN, 'scan/items/' + ia.id + '/save', 'POST', { data: { name: 'x' } })).status === 404, '多人：不能存別人批次裡的暫存名片');
  ok((await call(ADMIN, 'scan/pairs', 'POST', { batch_id: pa })).status === 404, '多人：不能替別人的批次產生手機配對');
  r = await call(ED, `scan/batches/${encodeURIComponent(pa)}/clear`, 'POST', {});
  ok(r.status === 200 && r.data.discarded === 1 && r.data.batchRemoved, '多人：自己清空自己的批次');
  ok((await call(ADMIN, 'scan/batches')).data.batches.some(b => b.id === pb), '多人：我清空不影響別人的批次');
  await call(ADMIN, `scan/batches/${encodeURIComponent(pb)}/clear`, 'POST', {});
  // 一般掃描批次仍是共用的（同一批可多人一起處理）
  const sb = 'SC共用-' + uniq; await call(ED, 'scan/batches', 'POST', { id: sb });
  ok((await call(ADMIN, 'scan/batches')).data.batches.some(b => b.id === sb && !b.private), '多人：一般掃描批次維持共用');
  // 共用資料：開啟後別人先改了，再存會被擋（不會蓋掉別人的修改）
  const ck = 'co-' + uniq;
  const sn = (await call(ED, 'contact-statuses')).data.statuses[0];
  r = await call(ED, 'companies/' + ck, 'PUT', { name: '同時公司', note: '甲', _v: 0 });
  const v1 = r.data.company.updated_at;
  ok(r.status === 200, '同時修改：公司第一次儲存');
  ok((await call(ADMIN, 'companies/' + ck, 'PUT', { note: '乙', _v: 0 })).status === 409, '同時修改：別人以「還沒有資料」的版本存檔被擋');
  ok((await call(ADMIN, 'companies/' + ck, 'PUT', { note: '乙', _v: v1 })).status === 200, '同時修改：版本正確可存');
  r = await call(ED, 'companies/' + ck, 'PUT', { note: '甲改', _v: v1 });
  ok(r.status === 409 && /修改過/.test(r.data.error || ''), '同時修改：用舊版本存公司資料被擋並提示');
  ok((await call(ED, 'companies')).data.companies.find(c => c.k === ck).note === '乙', '同時修改：別人的修改沒被蓋掉');
  ok((await call(ED, 'contact-statuses/' + encodeURIComponent(sn.name), 'PUT', { note: '新說明', _was: { ...sn, note: '別的' } })).status === 409, '同時修改：聯絡狀態被別人改過時被擋');
  ok((await call(ED, 'contact-statuses/' + encodeURIComponent(sn.name), 'PUT', { note: sn.note || '', _was: sn })).status === 200, '同時修改：聯絡狀態版本正確可存');
  const tg = 'T同時' + uniq; await call(ED, 'tags', 'POST', { name: tg, note: '原說明' });
  await call(ADMIN, 'tags/' + encodeURIComponent(tg), 'PUT', { note: '管理者改', _was_note: '原說明' });
  ok((await call(ED, 'tags/' + encodeURIComponent(tg), 'PUT', { note: '我改', _was_note: '原說明' })).status === 409, '同時修改：標籤說明被別人改過時被擋');
  await call(ED, 'tags/' + encodeURIComponent(tg), 'DELETE');
}

// ---- v1.21.0 企業名片管理（企業資料、加入 QR code、公司名片管理員、人員狀態、防偽標章、群組／個人分享、fmh）----
{
  const jpeg = i => { const b = new Uint8Array(1600); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = i; for (let k = 4; k < 1600; k++) b[k] = (k * 5 + i) % 256; return b; };
  const pub = async (path) => { const res = await fetch(BASE + '/api/public/' + path); return { status: res.status, ct: res.headers.get('Content-Type'), data: (res.headers.get('Content-Type') || '').includes('json') ? await res.json() : null }; };
  const O3 = `o3${uniq}@test.tw`, code = 't' + uniq;
  await call(ADMIN, 'users/' + encodeURIComponent(VW), 'PUT', { status: 'approved', role: 'viewer' }); // 前面「停用」測試停用了 VW，這裡恢復
  let r = await call(ADMIN, 'org');
  const fmhId = Object.keys(r.data.names).find(k => r.data.names[k] === '新興科技未來股份有限公司');
  ok(r.status === 200 && fmhId, '企業：已建立 fmh（新興科技未來股份有限公司）');
  ok(r.data.mine && r.data.mine.org_id === fmhId && r.data.mine.role === 'admin', '企業：現有帳號加入 fmh，系統管理員同時是 fmh 的公司名片管理員');
  ok((await call(ADMIN, 'cards')).data.cards.some(c => c._org === fmhId), '企業：現有客戶名片標記為 fmh 所有');
  ok((await call(ED, 'org', 'POST', { code, names: [{ lang: 'zh-TW', name: 'x' }] })).status === 403, '企業：只有系統管理員可以新增企業');
  ok((await call(ADMIN, 'org', 'POST', { code: 'Bad Code!', names: [{ lang: 'zh-TW', name: 'x' }] })).status === 400, '企業：代碼格式錯誤被擋');
  ok((await call(ADMIN, 'org', 'POST', { code: 'fmh', names: [{ lang: 'zh-TW', name: 'x' }] })).status === 409, '企業：代碼重複被擋（全系統唯一）');
  ok((await call(ADMIN, 'org', 'POST', { code, names: [] })).status === 400, '企業：沒填名稱被擋');
  r = await call(ADMIN, 'org', 'POST', { code: code.toUpperCase(), names: [{ lang: 'zh-TW', name: '測試企業' + uniq }, { lang: 'en', name: 'Test Corp', abbr: 'TC' }] });
  ok(r.status === 201 && r.data.id, '企業：系統管理員新增企業（代碼自動轉小寫）');
  const oid = r.data.id;
  let o = (await call(ADMIN, 'org/' + oid)).data;
  ok(o.org.code === code && o.org.names.length === 2 && o.org.join_key && o.statuses.map(s => s.name).join() === '在職,留職停薪,已離職', '企業：多語名稱、加入金鑰、預設三個人員狀態');
  ok(o.statuses.find(s => s.name === '已離職').card_active === false && o.statuses.find(s => s.name === '在職').card_active === true, '企業：「已離職」預設名片停用');
  r = await call(ADMIN, 'org/' + oid, 'PUT', { ...o.org, addrs: [{ lang: 'zh-TW', label: '總公司', addr: '台北市信義區松仁路100號' }, { lang: 'en', label: 'HQ', addr: '100 Songren Rd., Taipei' }, { lang: 'ja', addr: '台北市信義区松仁路100号' }], tel: '02-1234-5678', taxid: '12345678', _v: o.org._v });
  ok(r.status === 200 && r.data.org.addrs.length === 3 && r.data.org.addrs[1].lang === 'en', '企業：多語、多筆地址');
  ok((await call(ADMIN, 'org/' + oid, 'PUT', { ...o.org, tel: 'x', _v: o.org._v })).status === 409, '企業：用舊版本存檔被擋（409）');
  ok((await call(ADMIN, 'org/' + oid, 'PUT', { ...r.data.org, taxid: '123' })).status === 400, '企業：統一編號格式錯誤被擋');
  // 組織：分公司（多語地址）、部門
  r = await call(ADMIN, `org/${oid}/units`, 'POST', { type: 'branch', names: [{ lang: 'zh-TW', name: '台中分公司' }], addrs: [{ lang: 'zh-TW', addr: '台中市西屯區1號' }, { lang: 'en', addr: '1 Xitun, Taichung' }], tel: '04-1234' });
  ok(r.status === 201 && r.data.units[0].type === 'branch' && r.data.units[0].addrs.length === 2, '組織：新增分公司（多語地址）');
  const br = r.data.units[0];
  r = await call(ADMIN, `org/${oid}/units`, 'POST', { type: 'dept', names: [{ lang: 'zh-TW', name: '業務部' }], parent_id: br.id });
  const dept = r.data.units.find(u => u.type === 'dept');
  ok(r.status === 201 && dept && dept.parent_id === br.id, '組織：分公司底下新增部門');
  ok((await call(ADMIN, `org/${oid}/units/${br.id}`, 'PUT', { ...br, parent_id: dept.id, _v: br._v })).status === 400, '組織：不可以把單位放到自己底下');
  // 加入：QR code（代碼＋金鑰）
  ok((await pub(`org/${code}?k=wrong`)).status === 404, '加入：金鑰錯誤時公開頁回 404');
  r = await pub(`org/${code}?k=${o.org.join_key}`);
  ok(r.status === 200 && r.data.org.name === '測試企業' + uniq && !('join_key' in r.data.org), '加入：掃描 QR code 不用登入就看得到企業名稱');
  // v1.22.0：核准帳號時會自動加入核准者的企業（fmh）；這裡先把 ED、VW 從 fmh 移除，才能測試用 QR code 加入別家企業
  for (const e of [ED, VW]) await call(ADMIN, `org/${fmhId}/members/${encodeURIComponent(e)}`, 'DELETE');
  ok((await call(ED, 'org/join', 'POST', { code, key: 'wrong' })).status === 404, '加入：金鑰錯誤不能加入');
  ok((await call(ED, 'org/join', 'POST', { code, key: o.org.join_key })).status === 200, '加入：掃描 QR code 直接加入');
  ok((await call(ED, 'org/join', 'POST', { code, key: o.org.join_key })).data.already === true, '加入：重複掃描不會重複加入');
  ok((await call(VW, 'org/join', 'POST', { code, key: o.org.join_key })).status === 200, '加入：檢視者也可以加入');
  const fk = (await call(ADMIN, 'org/' + fmhId)).data.org.join_key;
  ok((await call(ED, 'org/join', 'POST', { code: 'fmh', key: fk })).status === 409, '加入：一個帳號同時只能屬於一家企業');
  await call(ADMIN, 'users', 'POST', { email: O3, display: '第三人', role: 'viewer' });
  ok((await call(ADMIN, `org/${fmhId}/members`)).data.members.some(m => m.email === O3 && !m.deleted), '人員：系統管理員直接新增的帳號自動加入自己的企業（v1.22.0）');
  await call(ADMIN, `org/${fmhId}/members/${encodeURIComponent(O3)}`, 'DELETE');
  ok((await call(O3, 'org/' + oid)).status === 404, '企業：不是這家企業的人看不到（404）');
  ok((await call(ED, `org/${oid}/members`)).status === 403, '人員：一般人員不能管理');
  // 公司名片管理員
  let ms = (await call(ADMIN, `org/${oid}/members`)).data.members;
  let m = ms.find(x => x.email === ED);
  ok(m && m.join_via === 'qr' && m.status_id === o.statuses[0].id, '人員：加入後預設狀態「在職」');
  ok((await call(ADMIN, `org/${oid}/members/${encodeURIComponent(ED)}`, 'PUT', { ...m, role: 'admin' })).status === 200, '人員：系統管理員指定公司名片管理員');
  ok((await call(ED, `org/${oid}/members`)).status === 200 && (await call(ED, 'org/' + oid)).data.manage === true, '人員：公司名片管理員可以管理（不需要系統管理員角色）');
  ok((await call(ED, `org/${oid}/members`, 'POST', { who: 'nobody-' + uniq })).status === 404, '人員：加入不存在的帳號被擋');
  ok((await call(ED, `org/${oid}/members`, 'POST', { who: O3 })).status === 201, '人員：公司名片管理員用 Email 加入人員');
  ms = (await call(ED, `org/${oid}/members`)).data.members; m = ms.find(x => x.email === VW);
  r = await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}`, 'PUT', { ...m, unit_id: dept.id, title: '專員', emp_no: 'A001', display: '陳小華' });
  ok(r.status === 200, '人員：維護人員資料（部門、職稱、員工編號）');
  ok((await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}`, 'PUT', { ...m, title: '舊版' })).status === 409, '人員：用舊版本存檔被擋（409）');
  // 人員狀態 CRUD（刪除只做標記）
  r = await call(ED, `org/${oid}/statuses`, 'POST', { name: '外派', color: 'blue', card_active: true });
  ok(r.status === 201 && r.data.statuses.some(s => s.name === '外派'), '人員狀態：新增');
  ok((await call(ED, `org/${oid}/statuses`, 'POST', { name: '外派' })).status === 409, '人員狀態：同名被擋');
  let st = r.data.statuses.find(s => s.name === '外派');
  r = await call(ED, `org/${oid}/statuses/${st.id}`, 'PUT', { ...st, name: '外派中' });
  ok(r.status === 200 && r.data.statuses.some(s => s.name === '外派中'), '人員狀態：修改');
  r = await call(ED, `org/${oid}/statuses/${st.id}`, 'DELETE');
  ok(r.status === 200 && r.data.statuses.find(s => s.id === st.id).deleted === true, '人員狀態：刪除只做標記（資料還在）');
  r = await call(ED, `org/${oid}/statuses/${st.id}/restore`, 'POST', {});
  ok(r.status === 200 && r.data.statuses.find(s => s.id === st.id).deleted === false, '人員狀態：可以還原');
  // 名片審查 → 防偽標章
  let mine = (await call(VW, 'my-card')).data;
  const slug = mine.card.slug;
  ok(mine.org && mine.org.org.id === oid && !mine.org.verified, '標章：我的名片顯示所屬企業，尚未審查');
  if (!mine.card.published) mine = { card: (await call(VW, 'my-card', 'PUT', { published: true, _v: mine.card._v })).data.card };
  ok((await call(VW, `org/${oid}/review`, 'POST', {})).status === 200, '標章：本人送公司審查');
  ms = (await call(ED, `org/${oid}/members`)).data.members; m = ms.find(x => x.email === VW);
  ok(m.review === 'pending' && m.card && m.card._cv, '標章：管理員看得到待審查的名片');
  ok((await call(ED, `org/${oid}/review/${encodeURIComponent(VW)}`, 'PUT', { ok: false })).status === 400, '標章：退回一定要寫原因');
  ok((await call(ED, `org/${oid}/review/${encodeURIComponent(VW)}`, 'PUT', { ok: true, _cv: 1 })).status === 409, '標章：審查時本人改過名片 → 409，要重新看過');
  ok((await call(ED, `org/${oid}/review/${encodeURIComponent(VW)}`, 'PUT', { ok: true, _cv: m.card._cv })).status === 200, '標章：公司名片管理員核准');
  let p = await pub('card/' + slug);
  ok(p.status === 200 && p.data.card.badge && p.data.card.badge.org === '測試企業' + uniq && p.data.card.badge.en === 'Test Corp', '標章：公開網頁名片顯示公司認證標章');
  ok(!JSON.stringify(p.data).includes(VW) && !JSON.stringify(p.data).includes(o.org.join_key), '標章：公開資料不含帳號 Email 與加入金鑰');
  mine = (await call(VW, 'my-card')).data;
  ok(mine.org.verified === true && mine.org.review === 'approved', '標章：我的名片顯示「已通過公司審查」');
  r = await call(VW, 'my-card', 'PUT', { data: { ...mine.card.data, title: '自封總經理' }, _v: mine.card._v });
  ok(r.status === 200 && r.data.org.verified === false && r.data.org.review === 'changed', '標章：核准後本人改了內容 → 標章失效，要重新送審');
  ok(!(await pub('card/' + slug)).data.card.badge, '標章：內容改過後公開名片不再顯示標章（防偽）');
  r = await call(VW, 'my-card', 'PUT', { data: { ...mine.card.data }, _v: r.data.card._v });
  ok(r.data.org.verified === true, '標章：改回核准時的內容，標章恢復');
  // logo
  const lres = await fetch(BASE + `/api/org/${oid}/logo`, { method: 'POST', headers: { 'X-CRM': '1', 'X-Dev-Email': ED, 'Content-Type': 'image/jpeg' }, body: jpeg(3) });
  const lj = await lres.json();
  ok(lres.status === 200 && lj.logo, '企業：上傳 logo');
  p = await pub('card/' + slug);
  ok(p.data.card.badge.logo && (await fetch(BASE + p.data.card.badge.logo)).headers.get('Content-Type') === 'image/jpeg', '標章：顯示企業 logo（不用登入）');
  // 離職 → 名片停用
  o = (await call(ED, 'org/' + oid)).data;
  const left = o.statuses.find(s => s.name === '已離職'), active = o.statuses.find(s => s.name === '在職');
  ms = (await call(ED, `org/${oid}/members`)).data.members; m = ms.find(x => x.email === VW);
  ok((await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}`, 'PUT', { ...m, status_id: left.id })).status === 200, '離職：公司名片管理員設定人員已離職');
  p = await pub('card/' + slug);
  ok(p.status === 410 && p.data.disabled && /已停用/.test(p.data.error) && !p.data.card, '離職：網頁名片／LINE 名片顯示「此名片已停用」，不再回傳名片內容');
  let html = await (await fetch(BASE + '/share/' + slug)).text();
  ok(html.includes('此名片已停用') && !html.includes('陳小華'), '離職：/share 連結預覽也顯示已停用');
  ok((await call(VW, 'my-card')).data.org.disabled === true, '離職：本人的我的名片顯示已被公司停用');
  ok((await call(VW, `org/${oid}/review`, 'POST', {})).status === 400, '離職：名片停用的人不能送審');
  ms = (await call(ED, `org/${oid}/members`)).data.members; m = ms.find(x => x.email === VW);
  ok(m.left_at > 0, '離職：記錄離職時間');
  ok((await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}`, 'DELETE')).status === 200, '人員：移除（刪除標記）');
  ms = (await call(ED, `org/${oid}/members`)).data.members;
  ok(ms.find(x => x.email === VW).deleted === true, '人員：移除後資料還在（標記已移除）');
  ok((await pub('card/' + slug)).status === 410, '離職：移除後名片仍維持停用（不會因為移除而恢復）');
  ok((await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}/restore`, 'POST', {})).status === 200, '人員：可以還原');
  ms = (await call(ED, `org/${oid}/members`)).data.members; m = ms.find(x => x.email === VW);
  await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}`, 'PUT', { ...m, status_id: active.id });
  p = await pub('card/' + slug);
  ok(p.status === 200 && p.data.card.badge, '離職：改回「在職」後名片與標章恢復');
  // 公司名片夾：群組／個人分享
  ok((await call(O3, `org/${oid}/cards`)).data.cards.some(c => c.email === VW), '分享：預設分享給全公司（同事看得到）');
  r = await call(ED, `org/${oid}/groups`, 'POST', { name: '業務群組', members: [ED, 'stranger@x.tw'] });
  ok(r.status === 201 && r.data.groups[0].members.join() === ED, '分享：建立群組（非本企業的人自動排除）');
  const g = r.data.groups[0];
  ok((await call(O3, `org/${oid}/members/${encodeURIComponent(VW)}/share`, 'PUT', { mode: 'none' })).status === 403, '分享：不能改別人的分享設定');
  ok((await call(VW, `org/${oid}/members/${encodeURIComponent(VW)}/share`, 'PUT', { mode: 'groups', groups: [g.id] })).status === 200, '分享：本人設定只分享給群組');
  ok(!(await call(O3, `org/${oid}/cards`)).data.cards.some(c => c.email === VW), '分享：不在群組的人看不到');
  await call(ED, `org/${oid}/groups/${g.id}`, 'PUT', { ...g, members: [ED, O3] });
  ok((await call(O3, `org/${oid}/cards`)).data.cards.some(c => c.email === VW), '分享：加進群組後看得到');
  ok((await call(ED, `org/${oid}/members/${encodeURIComponent(VW)}/share`, 'PUT', { mode: 'people', people: [ED] })).status === 200, '分享：公司名片管理員設定分享給指定個人');
  ok(!(await call(O3, `org/${oid}/cards`)).data.cards.some(c => c.email === VW), '分享：沒被指定的人看不到');
  await call(VW, `org/${oid}/members/${encodeURIComponent(VW)}/share`, 'PUT', { mode: 'people', people: [O3] });
  const seen = (await call(O3, `org/${oid}/cards`)).data.cards.find(c => c.email === VW);
  ok(seen && !seen.share && seen.verified === true, '分享：被指定的人看得到（含認證狀態，看不到分享設定）');
  ok((await call(ED, `org/${oid}/groups/${g.id}`, 'DELETE')).status === 200 && (await call(ED, `org/${oid}/groups`)).data.groups.find(x => x.id === g.id).deleted, '分享：刪除群組只做標記');
  // 重新產生金鑰 → 舊 QR code 失效
  const nk = (await call(ED, `org/${oid}/key`, 'POST', {})).data.join_key;
  ok(nk && nk !== o.org.join_key && (await pub(`org/${code}?k=${o.org.join_key}`)).status === 404, '加入：重新產生金鑰後舊 QR code 失效');
  // 申請帳號時一併加入
  const NU = `qj${uniq}`, RIP = { 'CF-Connecting-IP': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  ok((await call(null, 'register', 'POST', { username: NU + 'x', password: 'abcd1234', display: '新人', email: NU + 'x@test.tw', join: { code, key: 'bad' } }, RIP)).status === 400, '加入：申請帳號時帶錯的金鑰被擋');
  r = await call(null, 'register', 'POST', { username: NU, password: 'abcd1234', display: '新人', email: NU + '@test.tw', join: { code, key: nk } }, RIP);
  ok(r.status === 201 && r.data.org && r.data.org.code === code, '加入：沒有帳號的人掃描後申請帳號並加入企業');
  ms = (await call(ED, `org/${oid}/members`)).data.members;
  ok(ms.some(x => x.email === NU + '@test.tw' && x.account === 'pending' && x.join_via === 'register'), '加入：管理員看得到新人（帳號待系統管理員核准）');
  ok((await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'org_review_approve') && (await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'org_join'), '企業：有操作紀錄');
  // 刪除企業（系統管理員）：標章消失、人員可再加入別家
  ok((await call(ED, 'org/' + oid, 'DELETE')).status === 403, '企業：公司名片管理員不能刪除企業');
  ok((await call(ADMIN, 'org/' + oid, 'DELETE')).status === 200, '企業：系統管理員刪除企業（刪除標記）');
  p = await pub('card/' + slug);
  ok(p.status === 200 && !p.data.card.badge, '企業：刪除後標章消失');
  ok((await call(ADMIN, 'org', 'POST', { code, names: [{ lang: 'zh-TW', name: 'x' }] })).status === 409, '企業：刪除的企業代碼不能再被使用（防冒用）');
  ok((await call(VW, 'org')).data.mine === null, '企業：企業刪除後人員不再屬於該企業');
}

// ---- v1.22.0 客戶名片依企業分開、維護人員、負責人、轉出、備份 ----
{
  const code2 = 'u' + uniq, A2 = `a2${uniq}@test.tw`, M2 = `m2${uniq}@test.tw`, V2 = `v2${uniq}@test.tw`, G2 = `g2${uniq}@test.tw`, NO = `no${uniq}@test.tw`;
  let r = await call(ADMIN, 'org');
  const fmhId = Object.keys(r.data.names).find(k => r.data.names[k] === '新興科技未來股份有限公司');
  r = await call(ADMIN, 'org', 'POST', { code: code2, names: [{ lang: 'zh-TW', name: '分開測試' + uniq }] });
  const o2 = r.data.id;
  for (const e of [A2, M2, V2, G2, NO]) {
    await call(ADMIN, 'users', 'POST', { email: e, display: e.slice(0, 2), role: 'viewer' });
    await call(ADMIN, `org/${fmhId}/members/${encodeURIComponent(e)}`, 'DELETE');
  }
  for (const e of [A2, M2, V2, G2]) await call(ADMIN, `org/${o2}/members`, 'POST', { who: e, role: e === A2 ? 'admin' : 'member' });
  const me2 = (await call(A2, 'me')).data.scope;
  ok(me2.org === o2 && me2.admin && me2.edit && !me2.maint, '權限：公司名片管理員可以維護與管理本公司客戶名片');
  ok((await call(M2, 'me')).data.scope.edit === false, '權限：一般人員預設只能查看');
  const noScope = (await call(NO, 'me')).data.scope;
  ok(noScope.org === '' && noScope.reason === 'no-org', '權限：沒有企業的人 scope 為空');
  ok((await call(NO, 'cards')).data.cards.length === 0, '分開：沒有企業的人看不到任何客戶名片');
  ok((await call(NO, 'cards', 'POST', { company: 'x', name: 'y' })).status === 403, '分開：沒有企業的人不能新增');
  // 兩家企業各自編號，互相看不到
  r = await call(A2, 'cards', 'POST', { company: '二號公司客戶' + uniq, name: '客戶甲', tags: '二號標籤' + uniq });
  ok(r.status === 201 && r.data.card._org === o2, '分開：新名片屬於建立者的企業');
  const c2 = r.data.card;
  const fmhCards = (await call(ADMIN, 'cards')).data.cards;
  ok(!fmhCards.some(c => c.company === '二號公司客戶' + uniq), '分開：fmh 看不到別家企業的客戶名片');
  ok(!(await call(A2, 'cards')).data.cards.some(c => c._org === fmhId), '分開：別家企業看不到 fmh 的客戶名片');
  const sameId = fmhCards.find(c => c.id === c2.id);
  ok(!sameId || sameId.company !== c2.company, '分開：名片編號每家企業各自計算');
  if (sameId) {
    ok((await call(ADMIN, 'cards/' + c2.id, 'PUT', { ...sameId })).status === 200 && (await call(A2, 'cards')).data.cards.find(c => c.id === c2.id).company === c2.company, '分開：同編號修改 fmh 的名片不影響別家企業');
  }
  r = await call(A2, 'tags', 'POST', { name: '只在二號' + uniq });
  ok(r.status === 201 && !(await call(ADMIN, 'tags')).data.tags.some(t => t.name === '只在二號' + uniq), '分開：標籤管理各企業分開');
  const st2 = (await call(A2, 'contact-statuses')).data.statuses;
  ok(st2.length === 5, '分開：新企業有自己的預設聯絡狀態');
  ok((await call(A2, 'contact-statuses', 'POST', { name: '二號專屬' + uniq })).status === 201 && !(await call(ADMIN, 'contact-statuses')).data.statuses.some(x => x.name === '二號專屬' + uniq), '分開：聯絡狀態各企業分開');
  ok((await call(A2, 'companies/k' + uniq, 'PUT', { name: '二號公司客戶' + uniq, status: '二號專屬' + uniq, note: '機密備註' })).status === 200, '分開：公司備註');
  ok(!(await call(ADMIN, 'companies')).data.companies.some(x => x.note === '機密備註' && x.k === 'k' + uniq), '分開：公司聯絡狀態與備註各企業分開');
  r = await call(A2, 'scan/batches', 'POST', { note: '二號批次' });
  const b2 = r.data.batch.id;
  ok(!(await call(ADMIN, 'scan/batches')).data.batches.some(b => b.id === b2) && (await call(ADMIN, 'scan/batches/' + encodeURIComponent(b2))).status === 404, '分開：掃描暫存批次各企業分開');
  // 維護人員：個人、群組
  ok((await call(M2, 'cards', 'POST', { company: 'x', name: 'y' })).status === 403, '維護：不是維護人員不能新增');
  ok((await call(M2, `org/${o2}/editors`, 'PUT', { people: [M2] })).status === 403, '維護：一般人員不能設定維護人員');
  ok((await call(A2, `org/${o2}/editors`, 'PUT', { people: [M2, NO] })).status === 400, '維護：非本公司人員不能指定');
  r = await call(A2, `org/${o2}/editors`, 'PUT', { people: [M2] });
  ok(r.status === 200 && (await call(A2, `org/${o2}`)).data.editors.people.includes(M2), '維護：公司名片管理員指定個人');
  ok((await call(M2, 'me')).data.scope.edit && (await call(M2, 'cards', 'POST', { company: '維護新增' + uniq, name: 'z' })).status === 201, '維護：被指定的人可以新增客戶名片');
  ok((await call(M2, 'backups')).status === 403, '維護：維護人員不能備份還原（只有管理員）');
  r = await call(A2, `org/${o2}/groups`, 'POST', { name: '業務群' + uniq, members: [G2] });
  const gid = (r.data.groups || []).find(g => g.name === '業務群' + uniq)?.id || r.data.group?.id || r.data.id;
  ok(!!gid, '維護：建立群組');
  ok((await call(G2, 'cards', 'POST', { company: 'g', name: 'g' })).status === 403, '維護：群組成員還沒被指定前不能新增');
  await call(A2, `org/${o2}/editors`, 'PUT', { people: [M2], groups: [gid] });
  ok((await call(G2, 'me')).data.scope.edit === true, '維護：指定群組後群組成員可以維護');
  // 負責人
  ok((await call(M2, 'cards/owner', 'POST', { ids: [c2.id], owner: V2 })).status === 403, '負責人：維護人員不能指定（只有管理員）');
  ok((await call(A2, 'cards/owner', 'POST', { ids: [c2.id], owner: ADMIN })).status === 400, '負責人：必須是本公司人員');
  r = await call(A2, 'cards/owner', 'POST', { ids: [c2.id], owner: V2 });
  let cv = (await call(V2, 'cards')).data.cards.find(c => c.id === c2.id);
  ok(r.status === 200 && r.data.changed === 1 && cv.owner === V2, '負責人：公司名片管理員指定負責人');
  r = await call(V2, 'cards/' + c2.id, 'PUT', { ...cv, title: '負責人改的' });
  ok(r.status === 200 && r.data.card.owner === V2, '負責人：負責人（檢視者）可以修改自己負責的名片，負責人欄不會被一般編輯改掉');
  ok((await call(V2, 'cards/' + c2.id, 'DELETE')).status === 403, '負責人：負責人不能刪除（需維護人員）');
  const other = (await call(A2, 'cards')).data.cards.find(c => c.company === '維護新增' + uniq);
  ok((await call(V2, 'cards/' + other.id, 'PUT', { ...other, title: 'x' })).status === 403, '負責人：不是自己負責的名片不能改');
  // 人員狀態停用（例如已離職）→ 看不到客戶名片
  const sts = (await call(A2, `org/${o2}`)).data.statuses, left = sts.find(x => x.name === '已離職');
  const mv = (await call(A2, `org/${o2}/members`)).data.members.find(m => m.email === M2);
  await call(A2, `org/${o2}/members/${encodeURIComponent(M2)}`, 'PUT', { ...mv, status_id: left.id, _v: mv._v });
  ok((await call(M2, 'me')).data.scope.reason === 'inactive' && (await call(M2, 'cards')).data.cards.length === 0, '權限：人員狀態「已離職」後看不到客戶名片');
  // 備份（公司名片管理員）：只備份本公司
  r = await call(A2, 'backups', 'POST', {});
  ok(r.status === 201 && r.data.count === (await call(A2, 'cards')).data.cards.length, '備份：公司名片管理員備份本公司的客戶名片');
  const bid = r.data.id;
  ok(!(await call(ADMIN, 'backups')).data.backups.some(b => b.id === bid), '備份：別家企業看不到這份備份');
  ok((await call(ADMIN, 'backups/' + bid)).status === 404 && (await call(ADMIN, `backups/${bid}/restore`, 'POST', {})).status === 404, '備份：別家企業不能下載、還原');
  ok((await call(A2, 'backups/' + bid)).data.cards.some(c => c.id === c2.id), '備份：下載備份');
  // 轉出：移轉給別家企業
  const fk = (await call(ADMIN, 'org/' + fmhId)).data.org.join_key;
  ok((await call(A2, 'cards/transfer', 'POST', { ids: [c2.id], code: 'fmh', key: 'wrong' })).status === 404, '轉出：金鑰錯誤被擋');
  ok((await call(G2, 'cards/transfer', 'POST', { ids: [c2.id], code: 'fmh', key: fk })).status === 403, '轉出：維護人員不能轉出（只有管理員）');
  const fmhBefore = (await call(ADMIN, 'cards')).data.cards.length;
  r = await call(A2, 'cards/transfer', 'POST', { ids: [c2.id], code: 'fmh', key: fk });
  ok(r.status === 200 && r.data.moved === 1 && r.data.preBackup, '轉出：輸入對方企業代碼＋金鑰後轉出（先自動備份）');
  const moved = (await call(ADMIN, 'cards')).data.cards.find(c => c.company === '二號公司客戶' + uniq);
  ok(moved && moved._org === fmhId && !moved.owner && (await call(ADMIN, 'cards')).data.cards.length === fmhBefore + 1, '轉出：對方企業收到名片（負責人清空）');
  ok(!r.data.renamed.length || moved.id === r.data.renamed[0].to, '轉出：對方已有同編號時自動換新編號');
  ok(!(await call(A2, 'cards')).data.cards.some(c => c.id === c2.id), '轉出：本公司這邊不再有這張名片');
  ok((await call(A2, 'audit')).status === 403 && (await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'card_transfer'), '轉出：有操作紀錄');
  // 清理：把轉進 fmh 的測試名片刪掉
  await call(ADMIN, 'cards/' + moved.id, 'DELETE');
  // 系統管理員把角色改成編輯者 → 同步成為所屬企業的維護人員
  await call(ADMIN, 'users/' + encodeURIComponent(V2), 'PUT', { role: 'editor' });
  ok((await call(A2, `org/${o2}`)).data.editors.people.includes(V2), '維護：帳號角色改成編輯者時同步成為企業的維護人員');
  await call(ADMIN, 'org/' + o2, 'DELETE');
}

// ---- v1.23.0 客戶名片相關日期、公司專案管理 ----
{
  const code3 = 'p' + uniq, A3 = `a3${uniq}@test.tw`, E3 = `e3${uniq}@test.tw`, V3 = `v3${uniq}@test.tw`;
  let r = await call(ADMIN, 'org');
  const fmhId = Object.keys(r.data.names).find(k => r.data.names[k] === '新興科技未來股份有限公司');
  const o3 = (await call(ADMIN, 'org', 'POST', { code: code3, names: [{ lang: 'zh-TW', name: '專案測試' + uniq }] })).data.id;
  for (const e of [A3, E3, V3]) { await call(ADMIN, 'users', 'POST', { email: e, display: e.slice(0, 2), role: 'viewer' }); await call(ADMIN, `org/${fmhId}/members/${encodeURIComponent(e)}`, 'DELETE'); }
  for (const e of [A3, E3, V3]) await call(ADMIN, `org/${o3}/members`, 'POST', { who: e, role: e === A3 ? 'admin' : 'member' });
  const c = (await call(A3, 'cards', 'POST', { company: '日期測試公司', name: '壽星' })).data.card;
  // 相關日期
  ok((await call(V3, 'card-dates', 'POST', { card_id: c.id, kind: 'birthday', month: 5, day: 20 })).status === 403, '相關日期：只能查看的人不能新增');
  ok((await call(A3, 'card-dates', 'POST', { card_id: c.id, kind: 'birthday', month: 2, day: 30 })).status === 400, '相關日期：日期不正確被擋');
  ok((await call(A3, 'card-dates', 'POST', { card_id: 'nope', kind: 'birthday', month: 5, day: 20 })).status === 404, '相關日期：名片不存在被擋');
  r = await call(A3, 'card-dates', 'POST', { card_id: c.id, kind: 'birthday', month: 5, day: 20, year: 1980, note: '喜歡茶' });
  ok(r.status === 201 && r.data.date.year === 1980, '相關日期：維護人員新增生日');
  const d1 = r.data.date;
  r = await call(A3, 'card-dates', 'POST', { card_id: c.id, kind: 'custom', title: '公司成立紀念日', month: 8, day: 15, lunar: true });
  ok(r.status === 201 && r.data.date.lunar === true, '相關日期：農曆特殊紀念日');
  ok((await call(A3, 'card-dates', 'POST', { card_id: c.id, kind: 'custom', month: 8, day: 15 })).status === 400, '相關日期：特殊紀念日要有名稱');
  ok((await call(V3, 'card-dates?card=' + c.id)).data.dates.length === 2, '相關日期：全公司都看得到（共用）');
  ok((await call(ADMIN, 'card-dates')).data.dates.every(d => d.card_id !== c.id || d.id !== d1.id), '相關日期：別家企業看不到');
  ok((await call(A3, 'card-dates/' + d1.id, 'PUT', { ...d1, day: 21, _v: d1._v - 1 })).status === 409, '相關日期：用舊版本修改被擋（409）');
  r = await call(A3, 'card-dates/' + d1.id, 'PUT', { ...d1, day: 21 });
  ok(r.status === 200 && r.data.date.day === 21, '相關日期：修改');
  // 負責人可以維護自己負責名片的日期
  await call(A3, 'cards/owner', 'POST', { ids: [c.id], owner: V3 });
  ok((await call(V3, 'card-dates', 'POST', { card_id: c.id, kind: 'anniversary', month: 10, day: 10 })).status === 201, '相關日期：名片負責人可以新增');
  ok((await call(A3, 'card-dates/' + d1.id + '?v=' + r.data.date._v, 'DELETE')).status === 200 && (await call(A3, 'card-dates?card=' + c.id)).data.dates.length === 2, '相關日期：刪除（標記）');
  // 專案
  r = await call(V3, 'projects');
  ok(r.status === 200 && r.data.statuses.map(s => s.name).join() === '規劃中,進行中,暫停,已完成,已取消' && !r.data.can.create, '專案：預設五個專案狀態；一般人員不能新增');
  ok((await call(V3, 'projects', 'POST', { name: 'x' })).status === 403, '專案：一般人員不能新增');
  ok((await call(A3, 'projects', 'POST', { name: '' })).status === 400, '專案：名稱必填');
  ok((await call(A3, 'projects', 'POST', { name: 'x', start_date: '2026-05-01', end_date: '2026-04-01' })).status === 400, '專案：結束早於開始被擋');
  ok((await call(A3, 'projects', 'POST', { name: 'x', status: '沒有這個' })).status === 400, '專案：狀態要先定義');
  r = await call(A3, 'projects', 'POST', { name: '智慧醫療專案', code: 'P-01', start_date: '2026-01-01', end_date: '2026-12-31', status: '進行中', editors: { people: [E3] }, cards: [c.id, 'nope'] });
  ok(r.status === 201 && !r.data.project.product && r.data.project.cards.join() === c.id && r.data.project.editors.people[0] === E3, '專案：新增（起訖、狀態、維護人員；不存在的名片自動略過）');
  const p1 = r.data.project;
  r = await call(A3, 'projects', 'POST', { name: '名片 CRM 產品', start_date: '2025-06-01', status: '進行中' });
  ok(r.status === 201 && r.data.project.product === true, '專案：不填結束日期＝產品');
  ok((await call(V3, 'projects/' + p1.id, 'PUT', { ...p1, status: '暫停' })).status === 403, '專案：不是維護人員不能修改');
  r = await call(E3, 'projects/' + p1.id, 'PUT', { ...p1, status: '暫停', editors: { people: [E3, V3] } });
  ok(r.status === 200 && r.data.project.status === '暫停' && r.data.project.status_at > 0 && r.data.project.editors.people.join() === E3, '專案：維護人員可以改狀態，但不能改維護人員');
  ok((await call(E3, 'projects/' + p1.id, 'PUT', { ...p1, status: '進行中' })).status === 409, '專案：用舊版本修改被擋（409）');
  ok((await call(V3, 'projects')).data.projects.find(p => p.id === p1.id).can_edit === false && (await call(E3, 'projects')).data.projects.find(p => p.id === p1.id).can_edit === true, '專案：清單標示誰可以編輯');
  ok(!(await call(ADMIN, 'projects')).data.projects.some(p => p.id === p1.id), '專案：別家企業看不到');
  // 專案狀態
  ok((await call(E3, 'projects/statuses', 'POST', { name: '驗收中' })).status === 403, '專案狀態：只有公司名片管理員可以管理');
  r = await call(A3, 'projects/statuses', 'POST', { name: '驗收中', color: 'purple' });
  ok(r.status === 201 && r.data.statuses.some(s => s.name === '驗收中'), '專案狀態：新增');
  ok((await call(A3, 'projects/statuses', 'POST', { name: '驗收中' })).status === 409, '專案狀態：名稱重複被擋');
  const ps = r.data.statuses.find(s => s.name === '暫停');
  r = await call(A3, 'projects/statuses/' + ps.id, 'PUT', { ...ps, name: '暫緩' });
  ok(r.status === 200 && (await call(A3, 'projects')).data.projects.find(p => p.id === p1.id).status === '暫緩', '專案狀態：改名時專案一起改');
  r = await call(A3, 'projects/statuses/' + ps.id, 'DELETE');
  ok(r.data.statuses.find(s => s.id === ps.id).deleted === true && (await call(A3, 'projects')).data.projects.find(p => p.id === p1.id).status === '暫緩', '專案狀態：刪除只做標記，專案上的狀態照樣顯示');
  ok((await call(A3, 'projects/statuses/' + ps.id + '/restore', 'POST', {})).data.statuses.find(s => s.id === ps.id).deleted === false, '專案狀態：還原');
  // 刪除、還原
  ok((await call(E3, 'projects/' + p1.id, 'DELETE')).status === 403, '專案：維護人員不能刪除');
  ok((await call(A3, 'projects/' + p1.id, 'DELETE')).status === 200 && !(await call(A3, 'projects')).data.projects.some(p => p.id === p1.id), '專案：刪除（標記）');
  ok((await call(A3, 'projects?deleted=1')).data.projects.some(p => p.id === p1.id && p.deleted), '專案：管理員看得到已刪除的');
  ok((await call(A3, 'projects/' + p1.id + '/restore', 'POST', {})).status === 200, '專案：還原');
  ok((await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'project_create') && (await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'card_date_create'), '專案、相關日期：有操作紀錄');
  ok((await call(`np${uniq}@test.tw`, 'projects')).status === 403, '專案：未核准者不能用');
  await call(ADMIN, 'org/' + o3, 'DELETE');
}

// ---- v1.24.0 忘記密碼申請、公司申請確認 ----
{
  const IP = `10.77.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, H = { 'CF-Connecting-IP': IP };
  const FE = `fg${uniq}@test.tw`, FU = 'fg' + uniq;
  await call(ADMIN, 'users', 'POST', { email: FE, username: FU, display: '忘記密碼', role: 'viewer' });
  const pwList = async () => (await call(ADMIN, 'users')).data.pw_requests;
  ok((await call('', 'forgot-password', 'POST', { username: FU }, H)).status === 400, '忘記密碼：沒留聯絡方式被擋');
  r = await call('', 'forgot-password', 'POST', { username: FU.toUpperCase(), contact: '0912-000-111', note: '換手機' }, H);
  const r2 = await call('', 'forgot-password', 'POST', { username: 'nobody' + uniq, contact: 'x' }, H);
  ok(r.status === 200 && r2.status === 200 && JSON.stringify(r.data) === JSON.stringify(r2.data), '忘記密碼：不用登入就能申請；帳號不存在也回同樣訊息');
  let q = (await pwList()).filter(x => x.email === FE);
  ok(q.length === 1 && q[0].contact === '0912-000-111' && q[0].note === '換手機' && !(await pwList()).some(x => x.username === 'nobody' + uniq), '忘記密碼：管理員後台看得到申請');
  await call('', 'forgot-password', 'POST', { username: FE, contact: 'line:abc' }, H);
  q = (await pwList()).filter(x => x.email === FE);
  ok(q.length === 1 && q[0].n === 2 && q[0].contact === 'line:abc', '忘記密碼：重複申請只留一筆（累計次數）；也可以用 Email 申請');
  ok(!('pw_requests' in ((await call(ED, 'users')).data || {})) && (await call(ED, 'users/' + encodeURIComponent(FE) + '/dismiss-forgot', 'POST', {})).status === 403, '忘記密碼：非系統管理員看不到、不能處理');
  r = await call(ADMIN, 'users/' + encodeURIComponent(FE) + '/reset-password', 'POST', {});
  ok(r.data.temp && !(await pwList()).some(x => x.email === FE), '忘記密碼：重設後申請結案');
  const temp = r.data.temp;
  await call('', 'forgot-password', 'POST', { username: FU, contact: 'x' }, H);
  ok((await call('', 'login', 'POST', { username: FU, password: temp })).data?.must_change === true && !(await pwList()).some(x => x.email === FE), '忘記密碼：送出申請不會改動密碼；本人自行登入後申請自動結案');
  ok((await call('', 'forgot-password', 'POST', { username: FU, contact: 'x' }, H)).status === 200, '忘記密碼：結案後可以再申請');
  ok((await call('', 'forgot-password', 'POST', { username: FU, contact: 'x' }, H)).status === 429, '忘記密碼：同一 IP 每小時最多 5 次');
  ok((await call(ADMIN, 'users/' + encodeURIComponent(FE) + '/dismiss-forgot', 'POST', {})).status === 200 && !(await pwList()).some(x => x.email === FE), '忘記密碼：可以選擇不處理');

  // 公司申請確認
  const mk = async (code, admin) => { const id = (await call(ADMIN, 'org', 'POST', { code: code + uniq, names: [{ lang: 'zh-TW', name: '公司' + code }] })).data.id;
    await call(admin, 'apply', 'POST', { display: '管理' + code }); await call(ADMIN, 'users/' + encodeURIComponent(admin), 'PUT', { status: 'approved', role: 'viewer' });
    await call(ADMIN, `org/${id}/members`, 'POST', { who: admin, role: 'admin' }); return id; };
  const AA = `aa${uniq}@test.tw`, BA = `ba${uniq}@test.tw`, P = `pp${uniq}@test.tw`;
  const oa = await mk('oa', AA), ob = await mk('ob', BA);
  await call(P, 'apply', 'POST', { display: '王小明' });
  ok((await call(P, 'org/apply', 'POST', { org_id: oa })).status === 403, '公司申請：帳號未核准不能申請');
  await call(ADMIN, 'users/' + encodeURIComponent(P), 'PUT', { status: 'approved', role: 'viewer' });
  ok((await call(P, 'me')).data.scope.org === '', '核准帳號：沒選公司的進預設公司，看不到客戶名片');
  ok((await call(P, 'org/apply', 'POST', { org_id: oa })).status === 400, '公司申請：還沒做名片不能申請');
  let my = (await call(P, 'my-card')).data.card;
  my = (await call(P, 'my-card', 'PUT', { data: { ...my.data, name: '王小明', title: '工程師', company: '公司oa' }, published: true, _v: my._v })).data.card;
  const pub = () => call('', 'public/card/' + my.slug), P_ = encodeURIComponent(P);
  ok((await call(P, 'org/apply')).data.orgs.some(o => o.id === oa) && (await call(P, 'org/apply', 'POST', { org_id: 'nope' })).status === 400, '公司申請：可以選公司；不存在的公司被擋');
  r = await call(P, 'org/apply', 'POST', { org_id: oa, note: '研發部' });
  ok(r.status === 201 && r.data.apply.state === 'pending' && !r.data.apply.hold, '公司申請：送出後是待確認');
  r = await pub();
  ok(r.status === 200 && r.data.card.confirming.org === '公司oa' && !r.data.card.badge, '公司申請：待確認時名片照常瀏覽，標示「名片確認中」');
  ok((await call(P, 'me')).data.scope.org === '' && (await call(P, 'org/' + oa)).status === 404 && (await call(P, 'cards')).data.cards.length === 0, '公司申請：待確認時看不到公司任何資料');
  ok((await call(AA, 'org')).data.applies[oa] === 1 && !(await call(AA, 'org')).data.applies[ob] && (await call(ADMIN, 'org')).data.applies[oa] === 1, '公司申請：管理員看得到自己公司的待確認筆數');
  ok((await call(BA, `org/${oa}/applies`)).status === 404 && (await call(P, `org/${oa}/applies`)).status === 404 && (await call(FE, `org/${oa}/applies`)).status === 404, '公司申請：別家公司、一般人看不到申請');
  let a = (await call(AA, `org/${oa}/applies`)).data.applies.find(x => x.email === P);
  ok(a.state === 'pending' && a.note === '研發部' && a.card.data.name === '王小明', '公司申請：管理員看得到申請與名片內容');
  const put = (who, body) => call(who, `org/${oa}/applies/${P_}`, 'PUT', body);
  ok((await put(BA, { ok: false, reply: 'x', _v: a._v })).status === 404, '公司申請：別家公司的管理員不能處理');
  ok((await put(AA, { ok: false, _v: a._v })).status === 400, '公司申請：否決要寫原因');
  ok((await put(AA, { ok: false, reply: '查無此人', _v: a._v - 1 })).status === 409, '公司申請：用舊版本處理被擋（409）');
  ok((await put(AA, { ok: false, reply: '查無此人', _v: a._v })).status === 200, '公司申請：否決');
  r = await pub();
  ok(r.status === 403 && r.data.confirming && r.data.error.includes('名片確認中') && !JSON.stringify(r.data).includes('王小明') && !JSON.stringify(r.data).includes('查無此人'), '否決：名片暫停瀏覽，顯示「名片確認中」，不洩漏內容與原因');
  const page = await (await fetch(`${BASE}/share/${my.slug}`)).text();
  ok(page.includes('<title>名片確認中</title>') && !page.includes('王小明') && (await call('', `public/card/${my.slug}/img/photo`)).status === 403, '否決：分享連結預覽與圖片也暫停');
  r = await call(P, 'my-card');
  ok(r.data.apply.hold && r.data.apply.rejected.reply === '查無此人', '否決：本人看得到原因');
  const key = (await call(AA, 'org/' + oa)).data.org.join_key;
  ok((await call(P, 'org/join', 'POST', { code: 'oa' + uniq, key })).status === 403, '否決：不能改用同公司的 QR code 直接加入');
  r = await call(P, 'org/apply', 'POST', { org_id: oa });
  ok(r.data.apply.state === 'pending' && r.data.apply.hold && (await pub()).status === 403, '否決後重新申請：仍暫停瀏覽，等確認通過才恢復');
  r = await call(P, 'org/apply', 'DELETE');
  ok(r.data.apply.state === 'rejected' && (await pub()).status === 403, '否決後取消重新申請：仍暫停瀏覽');
  r = await call(P, 'org/apply', 'POST', { org_id: ob });
  ok(r.data.apply.org.id === ob && r.data.apply.hold && (await pub()).status === 403, '否決後改向別家公司申請：仍暫停瀏覽');
  a = (await call(AA, `org/${oa}/applies`)).data.applies.find(x => x.email === P);
  ok((await call(AA, `org/${oa}/applies/${P_}/release`, 'POST', { _v: a._v })).status === 200 && (await pub()).status === 200, '解除暫停：名片恢復瀏覽');
  r = await call(P, 'org/apply', 'POST', { org_id: oa });
  ok(r.data.apply.org.id === oa && !(await call(BA, `org/${ob}/applies`)).data.applies.length, '公司申請：改選別家時，原本待確認的自動取消');
  a = (await call(AA, `org/${oa}/applies`)).data.applies.find(x => x.email === P);
  const sts = (await call(AA, 'org/' + oa)).data.statuses, on = sts.find(s => s.card_active);
  my = (await call(P, 'my-card', 'PUT', { data: { ...my.data, title: '資深工程師' }, _v: my._v })).data.card;
  ok((await put(AA, { ok: true, status_id: on.id, badge: true, _v: a._v, _cv: a.card._cv })).status === 409, '確認：審查時名片被本人改過要重新看（409）');
  a = (await call(AA, `org/${oa}/applies`)).data.applies.find(x => x.email === P);
  ok((await put(AA, { ok: true, _v: a._v, _cv: a.card._cv })).status === 400, '確認：要選人員狀態');
  r = await put(AA, { ok: true, status_id: on.id, title: '資深工程師', emp_no: 'E9', badge: true, _v: a._v, _cv: a.card._cv });
  ok(r.status === 200 && r.data.verified, '確認：成功並顯示公司認證標章');
  const m = (await call(AA, `org/${oa}/members`)).data.members.find(x => x.email === P);
  ok(m && m.role === 'member' && m.status_id === on.id && m.emp_no === 'E9' && m.join_via === 'apply' && (await call(P, 'me')).data.scope.org === oa, '確認：加入公司人員，狀態、職稱、員工編號正確');
  r = await pub();
  ok(r.status === 200 && r.data.card.badge.org === '公司oa' && !r.data.card.confirming, '確認：公開名片顯示標章，「名片確認中」消失');
  ok((await put(AA, { ok: false, reply: 'x' })).status === 409 && (await call(P, 'org/apply', 'POST', { org_id: ob })).status === 409, '確認後：不能再否決同一筆申請；已是人員不能再申請別家');
  const logs = (await call(ADMIN, 'audit')).data.logs;
  ok(['password_forgot', 'org_apply', 'org_apply_reject', 'org_apply_approve', 'org_apply_release'].every(x => logs.some(l => l.action === x)), '忘記密碼、公司申請：有操作紀錄');
  await call(ADMIN, 'org/' + oa, 'DELETE'); await call(ADMIN, 'org/' + ob, 'DELETE');
}

// ---- v1.25.0 預設公司「人人股份有限公司」、批次更改公司 ----
{
  const E_ = encodeURIComponent, DEF = (await call(ADMIN, 'users')).data.def_org, U = i => `mv${i}${uniq}@test.tw`;
  const users = async () => Object.fromEntries((await call(ADMIN, 'users')).data.users.map(u => [u.email, u]));
  r = await call(ADMIN, 'org');
  ok(r.data.names[DEF] === '人人股份有限公司' && r.data.orgs.filter(o => o.name === '人人股份有限公司').length === 1, '預設公司：自動建立「人人股份有限公司」，只有一家');
  r = await call('', 'public/orgs');
  ok(r.status === 200 && r.data.orgs.some(o => o.id === FMH) && !r.data.orgs.some(o => o.id === DEF) && Object.keys(r.data.orgs[0]).join() === 'id,name', '申請帳號：不用登入可讀公司選單（只有名稱，不含預設公司）');
  const reg = (i, x) => call('', 'register', 'POST', { username: 'mv' + i + uniq, password: 'Abc12345xyz', display: '移動' + i, email: U(i), ...x }, { 'CF-Connecting-IP': `10.79.${Math.floor(Math.random() * 250)}.${i}` });
  ok((await reg(0, { want_org: 'nope' })).status === 400, '申請帳號：不存在的公司被擋');
  await reg(1, {}); await reg(2, {}); await reg(3, { want_org: FMH });
  ok((await users())[U(3)].want_org === FMH && !(await users())[U(3)].org_id, '申請帳號：選的公司給管理員參考，核准前不會加入');
  for (const i of [1, 2, 3]) await call(ADMIN, 'users/' + E_(U(i)), 'PUT', { status: 'approved', role: i === 2 ? 'editor' : 'viewer' });
  let us = await users();
  ok(us[U(1)].org_id === DEF && us[U(2)].org_id === DEF && us[U(3)].org_id === FMH, '核准：沒選公司的進「人人」，有選的進所選公司');
  r = await call(U(1), 'me');
  ok(r.data.scope.org === '' && r.data.scope.reason === 'default' && (await call(U(1), 'cards')).data.cards.length === 0 && (await call(U(2), 'cards', 'POST', { name: 'x' })).status === 403, '預設公司：看不到任何客戶名片，編輯者也不能新增');
  await call(U(1), 'my-card'); await call(U(2), 'my-card');
  ok((await call(U(1), `org/${DEF}/people`)).data.people.map(p => p.email).join() === U(1) && (await call(U(1), `org/${DEF}/cards`)).data.cards.every(c => c.self) && (await call(U(1), `org/${DEF}/members`)).status === 403, '預設公司：成員互相看不到名單與名片');
  ok((await call(U(1), `org/${DEF}/review`, 'POST', {})).status === 400 && (await call(ADMIN, 'org/' + DEF, 'DELETE')).status === 400, '預設公司：不能做公司認證、不能刪除');
  // 在預設公司的人仍可向公司申請；否決後的暫停不受影響
  let c1 = (await call(U(1), 'my-card')).data.card;
  await call(U(1), 'my-card', 'PUT', { data: { ...c1.data, name: '移動1' }, published: true, _v: c1._v });
  ok((await call(U(1), 'org/apply', 'POST', { org_id: DEF })).status === 400 && (await call(U(1), 'org/apply', 'POST', { org_id: FMH })).status === 201, '預設公司：成員可以選真正的公司送請確認');
  await call(ADMIN, `org/${FMH}/applies/${E_(U(1))}`, 'PUT', { ok: false, reply: 'x' });
  ok((await call('', 'public/card/' + c1.slug)).status === 403, '預設公司：申請被否決照樣暫停瀏覽');
  // 批次更改公司
  ok((await call(ED, 'users/move-org', 'POST', { emails: [U(1)], org_id: FMH })).status === 403, '批次更改公司：只有系統管理員可以');
  ok((await call(ADMIN, 'users/move-org', 'POST', { emails: [], org_id: FMH })).status === 400 && (await call(ADMIN, 'users/move-org', 'POST', { emails: [U(1)], org_id: 'nope' })).status === 400, '批次更改公司：沒選人、公司不存在被擋');
  r = await call(ADMIN, 'users/move-org', 'POST', { emails: [U(1), U(2), U(3)], org_id: FMH });
  us = await users();
  ok(r.data.moved === 2 && r.data.skipped === 1 && [1, 2, 3].every(i => us[U(i)].org_id === FMH), '批次更改公司：一次改多人，原本就在的略過');
  ok((await call(U(1), 'me')).data.scope.org === FMH && !(await call(U(1), 'me')).data.scope.edit && (await call(U(2), 'me')).data.scope.edit, '批次更改公司：立即看得到新公司；編輯者成為維護人員');
  ok((await call('', 'public/card/' + c1.slug)).status === 200, '批次更改公司：管理員指定公司後解除暫停瀏覽');
  // 換到別家再換回來：不沿用以前的管理員身分
  const oc = (await call(ADMIN, 'org', 'POST', { code: 'mv' + uniq, names: [{ lang: 'zh-TW', name: '搬家公司' }] })).data.id;
  let m1 = (await call(ADMIN, `org/${FMH}/members`)).data.members.find(x => x.email === U(1));
  await call(ADMIN, `org/${FMH}/members/${E_(U(1))}`, 'PUT', { ...m1, role: 'admin' });
  ok((await call(U(1), 'me')).data.scope.admin === true, '（準備）設為公司名片管理員');
  await call(ADMIN, 'users/move-org', 'POST', { emails: [U(1)], org_id: oc });
  ok((await call(U(1), 'me')).data.scope.org === oc && !(await call(U(1), 'me')).data.scope.admin && (await call(U(1), 'cards')).data.cards.length === 0 && (await call(U(1), 'org/' + FMH)).status === 404, '批次更改公司：看不到原公司的資料，管理員身分不帶過去');
  await call(ADMIN, 'users/move-org', 'POST', { emails: [U(1)], org_id: FMH });
  ok((await call(U(1), 'me')).data.scope.admin === false, '批次更改公司：換回來也不會自動恢復管理員身分');
  await call(ADMIN, 'users/move-org', 'POST', { emails: [U(1), U(2)], org_id: DEF });
  const key = (await call(ADMIN, 'org/' + oc)).data.org.join_key;
  ok((await users())[U(1)].org_id === DEF && (await call(U(1), 'org/join', 'POST', { code: 'mv' + uniq, key })).status === 200 && (await users())[U(1)].org_id === oc, '預設公司：可以用 QR code 直接加入真正的公司');
  ok((await call(ADMIN, `org/${oc}/members`, 'POST', { who: U(2) })).status === 201 && (await users())[U(2)].org_id === oc, '預設公司：公司名片管理員可以直接加入');
  const dk = (await call(ADMIN, 'org/' + DEF)).data.org;
  ok((await call(U(3), 'org/join', 'POST', { code: dk.code, key: dk.join_key })).status === 403, '預設公司：不能用 QR code 加入');
  ok((await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'org_move'), '批次更改公司：有操作紀錄');
  await call(ADMIN, 'org/' + oc, 'DELETE');
}

// ---- v1.26.0 Google／LINE 登入 ----
{
  const { checkIdToken, handleOauth } = await import('../lib/oauth.js');
  const { createHmac, createHash } = await import('node:crypto');
  const env = { GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', LINE_CHANNEL_ID: '123', LINE_CHANNEL_SECRET: 'ls' };
  const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const tok = (c, secret = 'ls', alg = 'HS256') => { const x = b64({ alg }) + '.' + b64(c); return x + '.' + createHmac('sha256', secret).update(x).digest('base64url'); };
  const exp = Math.floor(Date.now() / 1000) + 600;
  const bad = async (...a) => { try { await checkIdToken(...a); return false; } catch { return true; } };
  const L = { iss: 'https://access.line.me', aud: '123', sub: 'U1', exp, nonce: 'n', name: '小明', email: 'x@gmail.com' }, G = { iss: 'https://accounts.google.com', aud: 'gid', sub: 'g1', exp, nonce: 'n', email: 'A@Gmail.com', email_verified: true };
  const l = await checkIdToken('line', tok(L), env, 'n'), g = await checkIdToken('google', tok(G), env, 'n');
  ok(l.sub === 'U1' && !l.email_ok && !l.authoritative && g.email === 'a@gmail.com' && g.email_ok && g.authoritative, 'ID token：有效憑證通過；LINE 的 Email 不當作已驗證');
  ok(await bad('line', tok(L, 'other'), env, 'n') && await bad('line', tok(L, 'ls', 'none'), env, 'n'), 'ID token：LINE 簽章不對被拒');
  ok(await bad('google', tok({ ...G, aud: 'x' }), env, 'n') && await bad('google', tok({ ...G, iss: 'https://evil' }), env, 'n') && await bad('google', tok({ ...G, exp: 1 }), env, 'n') && await bad('google', tok(G), env, 'm') && await bad('google', tok({ ...G, nonce: undefined }), env, ''), 'ID token：對象、發行者、期限、nonce 不對被拒');
  ok(!(await checkIdToken('google', tok({ ...G, email: 'a@corp.tw' }), env, 'n')).authoritative && !(await checkIdToken('google', tok({ ...G, email_verified: false }), env, 'n')).email_ok, 'ID token：非 Gmail／Workspace 或未驗證的 Email 不拿來對應帳號');
  // 用假的 token 端點跑完整的換取流程（PKCE、redirect_uri、金鑰）
  {
    const st = { bind: () => st, first: async () => null, run: async () => ({ meta: { changes: 1 } }), all: async () => ({ results: [] }) }, db = { prepare: () => st, batch: async () => [] };
    const url = new URL('https://crm.test/api/oauth/line/start');
    const s = await handleOauth({ db, env, request: new Request(url, { method: 'POST' }), url, seg: ['oauth', 'line', 'start'], method: 'POST', body: {} });
    const q = new URL((await s.json()).url).searchParams, ck = s.headers.get('Set-Cookie').split(';')[0];
    const real = globalThis.fetch; let sent;
    globalThis.fetch = async (u, o) => { sent = { u: String(u), b: o.body }; return new Response(JSON.stringify({ id_token: tok({ ...L, nonce: q.get('nonce') }) })); };
    const cb = new URL('https://crm.test/api/oauth/line/callback?code=abc&state=' + q.get('state'));
    const r2 = await handleOauth({ db, env, request: new Request(cb, { headers: { Cookie: ck } }), url: cb, seg: ['oauth', 'line', 'callback'], method: 'GET', body: {} });
    globalThis.fetch = real;
    ok(r2.headers.get('Location') === '/#oauth=new' && sent.u === 'https://api.line.me/oauth2/v2.1/token' && sent.b.get('redirect_uri') === q.get('redirect_uri') && sent.b.get('client_secret') === 'ls'
      && createHash('sha256').update(sent.b.get('code_verifier')).digest('base64url') === q.get('code_challenge') && !q.toString().includes('ls&'), '第三方登入：換取身分時 PKCE、回呼網址、金鑰正確，金鑰不出現在網址');
    let code = 0; try { await handleOauth({ db, env: {}, request: new Request(url, { method: 'POST' }), url, seg: ['oauth', 'google', 'start'], method: 'POST', body: {} }); } catch (e) { code = e.status; }
    ok(code === 503, '第三方登入：沒有設定金鑰時回 503');
  }

  // 模擬瀏覽器（cookie）
  const Br = () => { const jar = {}; const f = async (path, method = 'GET', body) => {
    const x = await fetch(BASE + '/api/' + path, { method, redirect: 'manual', headers: { 'X-CRM': '1', 'CF-Connecting-IP': `10.80.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ') }, body: body && JSON.stringify(body) });
    for (const c of x.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (v) jar[k] = v; else delete jar[k]; }
    return { status: x.status, loc: x.headers.get('Location'), data: await x.json().catch(() => null) }; };
    f.jar = jar;
    f.oauth = async (p, who, extra) => { const s = await f(`oauth/${p}/start`, 'POST', extra || {}); if (s.status !== 200) return s; return f(`oauth/${p}/callback?code=${b64(who)}&state=${new URL(s.data.url).searchParams.get('state')}`); };
    return f; };
  const E_ = encodeURIComponent, PW = 'Abc12345xyz', M = n => `oa${n}${uniq}@test.tw`, S = n => n + uniq;
  const approve = m => call(ADMIN, 'users/' + E_(m), 'PUT', { status: 'approved', role: 'viewer' });
  const users = async () => Object.fromEntries((await call(ADMIN, 'users')).data.users.map(u => [u.email, u]));
  let b = Br();
  ok((await b('oauth')).data.providers.every(p => p.ready && p.callback.endsWith(`/api/oauth/${p.id}/callback`)) && !JSON.stringify((await b('oauth')).data).includes('secret'), '第三方登入：可讀取啟用狀態與回呼網址，不含金鑰');
  await b('oauth/google/start', 'POST', {});
  ok((await b(`oauth/google/callback?code=${b64({ sub: 'x' })}&state=wrong`)).loc === '/#oauth=expired' && (await Br()(`oauth/google/callback?code=${b64({ sub: 'x' })}&state=`)).loc === '/#oauth=expired', '第三方登入：state 不符或別的瀏覽器被拒');
  // LINE 新的人：申請 → 核准前不能登入 → 核准後直接登入
  const lw = { sub: S('L1'), name: 'LINE 小明' };
  r = await b.oauth('line', lw);
  ok(r.loc === '/#oauth=new' && (await b('me')).status === 401 && (await b('oauth/ticket')).data.name === 'LINE 小明', '新的人：驗證後還沒有登入，只能申請或綁定');
  ok((await Br()('oauth/ticket')).status === 410 && (await Br()('register', 'POST', { oauth: true, display: 'x', email: M(9) })).status === 410, '新的人：沒有驗證過的瀏覽器不能申請');
  r = await b('register', 'POST', { oauth: true, display: '小明', email: M(1) });
  ok(r.status === 201 && (await users())[M(1)].status === 'pending' && (await users())[M(1)].logins.join() === 'line' && (await b.oauth('line', lw)).loc === '/#oauth=pending' && (await b('me')).status === 401, '新的人：送出申請後要等管理員核准');
  await approve(M(1));
  r = await b.oauth('line', lw); const me1 = (await b('me')).data;
  ok(r.loc === '/' && me1.email === M(1) && me1.login === 'line' && me1.scope.reason === 'default', '核准後：LINE 直接登入，沒選公司的在「人人」');
  // Email 自己填的，不可以被同 Email 的 Google 接管
  let b2 = Br();
  r = await b2.oauth('google', { sub: S('G9'), name: 'x', email: M(1).replace('@test.tw', '@gmail.com') });
  await b2('register', 'POST', { oauth: true, display: 'x', email: 'other@test.tw' });
  ok(r.loc === '/#oauth=new' && (await users())[M(1).replace('@test.tw', '@gmail.com')] && !(await users())['other@test.tw'], 'Google 申請：一律用 Google 驗證過的 Email，不能改');
  const self = `self${uniq}@gmail.com`; b2 = Br(); await b2.oauth('line', { sub: S('L2'), name: 'y' }); await b2('register', 'POST', { oauth: true, display: 'y', email: self }); await approve(self);
  await call(ADMIN, `users/${E_(self)}/unlink`, 'POST', { provider: 'line' });
  ok((await Br().oauth('google', { sub: S('G2'), email: self })).loc === '/#oauth=new', '安全：自己填的 Email 相同也不會自動合併');
  // 既有帳密帳號
  const pwu = `pw${uniq}@gmail.com`, un = 'oapw' + uniq;
  await Br()('register', 'POST', { username: un, password: PW, display: '帳密', email: pwu }); await approve(pwu);
  b = Br(); const gw = { sub: S('G3'), name: 'G 帳密', email: pwu };
  r = await b.oauth('google', gw);
  ok(r.loc === '/#oauth=new' && (await b('oauth/ticket')).data.exists === true && (await b('me')).status === 401, '安全：有密碼的帳號，Google Email 相同也要先輸入密碼');
  ok((await b('register', 'POST', { oauth: true, display: 'x' })).status === 409 && (await b('oauth/ticket', 'POST', { username: un, password: 'wrong1234' })).status === 401, '綁定既有帳號：密碼錯被拒，不能重複申請');
  r = await b('oauth/ticket', 'POST', { username: un, password: PW });
  ok(r.status === 200 && (await b('me')).data.user.logins[0].provider === 'google' && (await Br().oauth('google', gw)).loc === '/', '綁定既有帳號：密碼正確後綁定並登入，之後直接登入');
  ok((await b('oauth/ticket')).status === 410, '綁定既有帳號：驗證資料只能用一次');
  // 我的帳號：綁定／解除
  ok((await b.oauth('line', { sub: S('L3') }, { link: true })).status === 400, '我的帳號綁定：要輸入目前的密碼');
  ok((await b.oauth('line', lw, { link: true, current: PW })).loc === '/#oauth=taken', '我的帳號綁定：別人已綁定的 LINE 不能再綁');
  ok((await b.oauth('line', { sub: S('L3'), name: 'L3' }, { link: true, current: PW })).loc === '/#oauth=linked' && (await b('me')).data.user.logins.length === 2, '我的帳號綁定：同一帳號可同時綁 Google 和 LINE');
  ok((await b('me/unlink', 'POST', { provider: 'google', current: 'x' })).status === 400 && (await b('me/unlink', 'POST', { provider: 'google', current: PW })).data.logins.length === 1 && (await Br().oauth('google', gw)).loc === '/#oauth=new', '解除綁定：要輸入密碼，解除後不能再用');
  const b1 = Br(); await b1.oauth('line', lw);
  ok((await b1('me/unlink', 'POST', { provider: 'line' })).status === 400, '解除綁定：唯一的登入方式不能解除');
  ok((await call(ED, `users/${E_(M(1))}/unlink`, 'POST', { provider: 'line' })).status === 403 && (await call(ADMIN, `users/${E_(M(1))}/unlink`, 'POST', { provider: 'line' })).status === 200 && (await b1('me')).status === 401, '管理員解除綁定：對方立即登出；一般人不能');
  // 管理員只填 Email 加入的帳號
  const add = `add${uniq}@gmail.com`; await call(ADMIN, 'users', 'POST', { email: add, display: '預先加入', role: 'viewer' });
  ok((await Br().oauth('line', { sub: S('L5'), email: add })).loc === '/#oauth=new' && (await Br().oauth('google', { sub: S('G5'), email: add })).loc === '/', '管理員用 Email 加入的帳號：本人用 Google 可直接登入，LINE 不行');
  await call(ADMIN, 'users/' + E_(add), 'PUT', { status: 'disabled' });
  ok((await Br().oauth('google', { sub: S('G5'), email: add })).loc === '/#oauth=disabled', '停用的帳號：第三方登入也被擋');
  await call(ADMIN, 'users/' + E_(add), 'DELETE');
  ok((await Br().oauth('google', { sub: S('G5'), email: add })).loc === '/#oauth=new', '刪除帳號：綁定一併刪除');
  // 被拒絕的第三方申請：別人不能用帳密覆蓋同一個 Email（否則原本的 LINE 會登入別人的帳號）
  const rej = M(7), b7 = Br(); await b7.oauth('line', { sub: S('L7') }); await b7('register', 'POST', { oauth: true, display: 'z', email: rej }); await call(ADMIN, 'users/' + E_(rej), 'PUT', { status: 'rejected' });
  ok((await Br()('register', 'POST', { username: 'rj' + uniq, password: PW, display: 'z', email: rej })).status === 409, '安全：已綁定第三方登入的申請不能被別人用同一 Email 覆蓋');
  const logs = (await call(ADMIN, 'audit')).data.logs;
  ok(['oauth_link', 'oauth_unlink'].every(x => logs.some(q => q.action === x)), '第三方登入：綁定與解除有操作紀錄');
  for (const m of [M(1), self, pwu, rej, M(1).replace('@test.tw', '@gmail.com')]) await call(ADMIN, 'users/' + E_(m), 'DELETE');
}

// ---- v1.27.0 系統公告、設置 ----
{
  const D = 86400000, get = async (who, q = '') => (await call(who, 'announcements' + q)).data.rows;
  const vs = {}; vm.runInNewContext(fs.readFileSync(new URL('../public/version.js', import.meta.url), 'utf8') + ';this.V=AppVersion;', vs);
  ok(vs.V.version === vs.V.log[0].v && /^\d{4}-\d{2}-\d{2}$/.test(vs.V.date), `版本：APP_VERSION 與更新紀錄第一筆一致（v${vs.V.version} ${vs.V.date}）`);
  ok((await call(null, 'announcements')).status === 401, '公告：未登入看不到');
  await Promise.all([get(VW), get(ED), get(ADMIN)]);
  const rel = (await get(ADMIN, '?all=1')).filter(x => x.ver === vs.V.version);
  ok(rel.length === 1 && rel[0].kind === 'release' && rel[0].end_at - rel[0].start_at === 3 * D && rel[0].title.includes(vs.V.date), '公告：上版自動發布一則，三天，不重複');
  ok((await call(VW, 'announcements', 'POST', { title: 'x', body: 'y' })).status === 403 && (await call(ED, 'announcements', 'POST', { title: 'x', body: 'y' })).status === 403, '公告：不是系統管理員不能新增');
  ok((await call(ADMIN, 'announcements', 'POST', { title: ' ', body: 'y' })).status === 400, '公告：沒有標題被拒');
  ok((await call(ADMIN, 'announcements', 'POST', { title: 'x', body: 'y', start_at: Date.now(), end_at: Date.now() - 1 })).status === 400, '公告：下架早於發布被拒');
  const T = '測試公告' + uniq; r = await call(ADMIN, 'announcements', 'POST', { title: T, body: '內容' });
  const id = r.data.id, one = async () => (await get(ADMIN, '?all=1')).find(x => x.id === id), seen = async () => (await get(VW)).some(x => x.id === id);
  let a = await one();
  ok(r.status === 201 && a.end_at - a.start_at === 3 * D && await seen(), '公告：新增後預設發布三天，大家都看得到');
  ok(!('by_email' in (await get(VW))[0]) && !(await get(VW, '?all=1')).some(x => x.deleted || x.end_at <= Date.now()), '公告：一般人拿不到管理資料');
  ok((await call(VW, 'announcements/' + id, 'PUT', a)).status === 403 && (await call(VW, 'announcements/' + id, 'DELETE')).status === 403 && (await call(VW, `announcements/${id}/restore`, 'POST', {})).status === 403, '公告：一般人不能修改、刪除、還原');
  ok((await call(ADMIN, 'announcements/' + id, 'PUT', { ...a, title: T + '改' })).status === 200 && (await one()).title === T + '改', '公告：修改');
  ok((await call(ADMIN, 'announcements/' + id, 'PUT', a)).status === 409, '公告：用舊內容覆蓋別人剛改的被擋（409）');
  a = await one(); await call(ADMIN, 'announcements/' + id, 'PUT', { ...a, start_at: Date.now() - 4 * D, end_at: Date.now() - D });
  ok(!(await seen()) && !!(await one()), '公告：逾期自動下架，管理員仍查得到');
  a = await one(); await call(ADMIN, 'announcements/' + id, 'PUT', { ...a, start_at: Date.now() + D, end_at: Date.now() + 4 * D });
  ok(!(await seen()), '公告：還沒到發布時間看不到');
  a = await one(); await call(ADMIN, 'announcements/' + id, 'PUT', { ...a, start_at: Date.now() - 1000, end_at: Date.now() + D });
  ok(await seen(), '公告：再發布');
  await call(ADMIN, 'announcements/' + id, 'DELETE'); ok(!(await seen()) && (await one()).deleted === 1, '公告：刪除只做標記');
  await call(ADMIN, `announcements/${id}/restore`, 'POST', {}); ok(await seen(), '公告：還原');
  await call(ADMIN, 'announcements/' + id, 'DELETE');
  const logs = (await call(ADMIN, 'audit')).data.logs;
  ok(['ann_create', 'ann_update', 'ann_delete', 'ann_restore'].every(x => logs.some(l => l.action === x)), '公告：都有操作紀錄');
  ok((await call(VW, 'prefs/ui', 'PUT', { v: { theme: 'green', fs: 1.15 } })).status === 200 && (await call(VW, 'prefs')).data.prefs.ui.theme === 'green' && !((await call(ED, 'prefs')).data.prefs.ui), '設置：存在自己的帳號，不影響別人');
}

// ---- 清空資料庫（最後才做；做完從清空前備份還原）----
{
  const before = (await call(ADMIN, 'wipe')).data;
  ok(before.cards > 0 && typeof before.images === 'number', `清空：預覽筆數（名片 ${before.cards}、批次 ${before.batches}、圖片 ${before.images}）`);
  ok((await call(ED, 'wipe', 'POST', { confirm: '清空資料庫' })).status === 403, '清空：編輯者不能清空');
  ok((await call(ADMIN, 'wipe', 'POST', { confirm: '清空' })).status === 400, '清空：確認文字不對被拒');
  const sample = (await call(ADMIN, 'cards')).data.cards.find(c => c.img_front);
  const imgBefore = (await call(ADMIN, 'images/stats')).data.count;
  r = await call(ADMIN, 'wipe', 'POST', { confirm: '清空資料庫' });
  ok(r.status === 200 && r.data.cards === before.cards && r.data.preWipeBackup, '清空：執行成功並先自動備份');
  const now = (await call(ADMIN, 'wipe')).data;
  ok(now.cards === 0 && now.batches === 0 && now.items === 0, '清空：名片與掃描暫存都清空');
  ok((await call(ADMIN, 'images/stats')).data.count === imgBefore, '清空：沒勾選時圖片保留');
  ok((await call(ADMIN, 'me')).data.user.role === 'admin' && (await call(ED, 'me')).data.user.status === 'approved', '清空：帳號保留');
  ok((await call(ED, 'cards')).data.cards.length === 0, '清空：其他人也看不到名片');
  const bk = (await call(ADMIN, 'backups')).data.backups.find(x => x.id === r.data.preWipeBackup);
  ok(bk && bk.kind === 'pre-wipe' && bk.count === before.cards, '清空：備份清單有「清空前」備份');
  r = await call(ADMIN, `backups/${bk.id}/restore`, 'POST', {});
  const back = (await call(ADMIN, 'cards')).data.cards;
  ok(r.status === 200 && back.length === before.cards, '清空：可從清空前備份還原全部名片');
  if (sample) ok((await fetch(BASE + '/api/images/' + back.find(c => c.id === sample.id).img_front, { headers: { 'X-Dev-Email': ADMIN } })).status === 200, '清空：還原後名片圖片仍在');
  ok((await call(ADMIN, 'audit')).data.logs.some(l => l.action === 'db_wipe'), '清空：有操作紀錄');
}

console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
