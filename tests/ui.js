// 畫面回歸測試（rules.md §4）：每次上版前執行，確認「每一個既有功能」在畫面上都還看得到、點得到。
// 先執行 `npm run dev`，再執行 `npm run test:ui`（需要 Playwright）。只連本機，不會碰正式環境。
// 新增功能時：把它加進下面的 FEATURES（分頁、要看得到的元素），這份清單就是「功能清單」。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8788';
// [分頁, 功能名稱, 必須看得到的元素（CSS selector）]
const FEATURES = [
  ['ann', '系統公告（未讀提示、管理員新增與管理）', ['#annAdd', '#annFilter', '#annList [data-lv-view]', '#annList [data-an=edit]']],
  ['cards', '客戶名片：查詢與清單', ['#searchForm', '#cardList [data-lv-view]', '#cardList [data-lv-colbtn]', '#cardList [data-lv-exp]', '#btnBulkOwner', '#btnTransfer']],
  ['add', '新增客戶（相機、上傳照片、正反面）', ['#tab-add .scan-grid', '#btnCam', '#addSides .add-side[data-side=front]', '#addSides .add-side[data-side=back]']],
  ['remind', '重要日期提醒（近期提醒、清單、新增、同步到 Google 行事曆）', ['#rmSoon', '#rmNew', '#rmCal', '#rmFind', '#rmList [data-lv-view]', '#rmList [data-lv-exp]']],
  ['cdates', '客戶相關日期（全公司共用、加入我的提醒）', ['#cdFind', '#cdRange', '#cdKindF', '#cdList [data-lv-view]', '#cdList [data-lv-exp]']],
  ['projects', '專案管理（起訖、產品、狀態、維護人員、相關客戶、專案狀態）', ['#pjFind', '#pjType', '#pjStatusF', '#pjNew', '#pjStatusMgr', '#pjList [data-lv-view]', '#pjList [data-lv-exp]']],
  ['myscan', '我的名片：名片掃描（拍照／上傳、AI 辨識、所有欄位、存檔）', ['#msCam', '#tab-myscan label[for=msFile]', '#msSides .add-side[data-side=front]', '#msGrid input[name=name]', '#msGrid input[name=fax]', '#msSave']],
  ['myedit', '我的名片：編輯名片（公司認證、專屬連結、付費自訂連結名稱、照片、所有欄位、儲存／離開）', ['#meOrg #meOrgFill', '#meSlug code', '#meSlugIn', '#meImgs .mc-img[data-k=photo]', '#meGrid textarea[name=intro]', '#meSave', '#meLeave']],
  ['myline', '我的名片：LINE 名片（Flex 預覽、設定、分享）', ['#mlTheme .mc-sw', '#mlPrev .fx-bubble', '#mlShare', '#mlCopy', '#mlLink']],
  ['myweb', '我的名片：網頁名片（公開、顏色、公開欄位、預覽）', ['#mwPub', '#mwShow input', '#mwPrev .wc', '#mwSave', '#mwOpen']],
  ['org', '企業資料（多語名稱、logo、多語地址、分公司、企業代碼、加入 QR code；系統管理員：企業清單、新增企業）', ['#orgMain .org-prof', '#orgEdit', '#orgLogo', '#orgQrBox svg', '#orgQrBox [data-qrnew]', '#orgNew', '#orgListBox [data-lv-view]', '#orgEdPanel #orgEdSet']],
  ['orgcards', '公司名片夾（同事名片、群組／個人分享設定）', ['#ocFind', '#ocMyShare', '#ocList [data-lv-view]', '#ocList [data-lv-exp]']],
  ['orgppl', '組織與人員（分公司、部門、人員資料、狀態、移除／還原、加入人員、QR code）', ['#ouNewBranch', '#ouNewDept', '#ouDel', '#opFind', '#opDel', '#opQr', '#opAdd', '#opList [data-lv-view]', '#opList [data-opedit]']],
  ['orgapply', '公司申請確認（確認身分／否決、暫停瀏覽、解除暫停）', ['#oaState', '#oaList [data-lv-view]']],
  ['orgrev', '名片審查（核准／退回／撤銷標章）', ['#orvState', '#orvList [data-lv-view]']],
  ['orgstat', '人員狀態管理（CRUD、刪除標記、還原、名片停用）', ['#osNew', '#osDel', '#osList tbody tr', '#osList [data-osedit]']],
  ['orggrp', '分享群組（CRUD、刪除標記）', ['#ogNew', '#ogDel', '#ogList [data-lv-view]']],
  ['companies', '公司查詢（含我的最愛按鈕）', ['#coSearch', '#coTree li', '#coFav']],
  ['favs', '我的最愛', ['#favList .lv-bar']],
  ['comgmt', '公司管理（聯絡狀態）', ['#comList tbody tr', '#cmStatus']],
  ['tagco', '標籤查公司', ['#tcMode', '#tcList']],
  ['scan', '掃描暫存', ['#scanBatchSel']],
  ['review', '暫存修改', ['#rvBatchSel']],
  ['history', '歷史資料（匯入、資料庫比對、逐筆比對、併入辨識資料、暫存清空）', ['#hsFile', '#hsData', '#hsUseDb', '#hsStepAll', '#hsRecFill', '#hsClrList', '#hsClearAll']],
  ['tags', '標籤管理', ['#btnTagNew', '#tagList']],
  ['cstatus', '聯絡狀態管理', ['#btnCsNew', '#csList tbody tr']],
  ['users', '帳號管理', ['#btnAddUser', '#oaSetup', '#uFind', '#uOrgF', '#uAll', '#uMove', '#userList [data-usel]']],
  ['data', '資料與備份：匯出／備份／還原／匯入／清空', ['#btnExpCsv', '#btnExpJson', '#btnBackupNow', '#backupList [data-br]', '#backupList [data-bj]', '#fileImport', '#btnWipe', '#aiBox']],
  ['audit', '操作紀錄', ['#auditList']],
  ['mycards', '名片方案管理（LIFF ID、收費說明、方案清單）', ['#mpLiff', '#mpNote', '#mpList .lv-bar']],
];

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };
const br = await chromium.launch();
const errs = [];
for (const [label, opt] of [['電腦 1024', { viewport: { width: 1024, height: 768 } }], ['手機 390', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const ctx = await br.newContext(process.env.SHOT ? { ...opt, deviceScaleFactor: 2 } : opt);   // SHOT＝截圖存放資料夾
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(`${label}: ${e.message}`));
  p.on('dialog', d => d.dismiss());
  await p.goto(BASE + '/');
  await p.evaluate(() => localStorage.setItem('crm_dev_email', 'admin@example.com'));
  await p.goto(BASE + '/#cards'); await p.reload();
  await p.waitForSelector('#cardList .lv-bar');
  const mobile = !!opt.isMobile;
  // 每個分頁都要有選單按鈕，而且按得到（不能被擠出畫面）
  const tabs = await p.$$eval('#sideNav button[data-tab]', b => b.map(x => x.dataset.tab));
  for (const [tab, name, sels] of FEATURES) {
    ok(tabs.includes(tab), `${label}｜${name}：選單有按鈕`);
    if (mobile) { await p.click('#navToggle'); await p.waitForTimeout(250); }
    const btn = p.locator(`#sideNav button[data-tab=${tab}]`);
    await btn.scrollIntoViewIfNeeded();
    const box = await btn.boundingBox(), vw = opt.viewport.width;
    ok(box && box.x >= 0 && box.x + box.width <= vw + 1 && await btn.isVisible(), `${label}｜${name}：選單按鈕在畫面內`);
    await btn.click(); await p.waitForTimeout(500);
    ok(await p.isVisible('#tab-' + tab), `${label}｜${name}：分頁打得開`);
    for (const s of sels) {
      await p.waitForSelector(s, { state: 'attached', timeout: 4000 }).catch(() => {});
      const vis = await p.locator(s).first().isVisible().catch(() => false);
      ok(vis, `${label}｜${name}：看得到 ${s}`);
    }
  }
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}｜沒有左右捲動`);
  if (!mobile) {
    await p.click('#navToggle'); await p.waitForTimeout(200);
    ok((await p.$eval('#sideNav', e => e.getBoundingClientRect().width)) < 80, `${label}｜左側選單可收合`);
    await p.click('#navToggle');
    ok(await p.isVisible('#shortcuts #btnShortcuts'), `${label}｜標題區有捷徑管理`);
    // v1.23.0 專案管理、相關日期：新增專案（沒有結束日期＝產品）→ 加相關客戶 → 名片展示看得到相關專案與相關日期
    await p.click('#sideNav button[data-tab=projects]'); await p.waitForTimeout(500);
    await p.click('#pjNew'); await p.waitForTimeout(400);
    const pjName = 'UI 產品 ' + Date.now().toString(36);
    await p.fill('.modal #pjName', pjName); await p.fill('.modal #pjEnd', '');
    const first = await p.evaluate(() => cards[0]);
    await p.fill('.modal #pjCardFind', first.name || first.company); await p.waitForTimeout(300);
    await p.click('.modal #pjPick [data-pick]'); await p.waitForTimeout(200);
    ok(await p.isVisible('.modal #pjCards .pj-card') && await p.isVisible('.modal [data-ped=people]'), `${label}｜專案：搜尋加入相關客戶、勾選維護人員`);
    await p.click('.modal [data-y]'); await p.waitForTimeout(800);
    ok(await p.evaluate(n => pjData.some(x => x.name === n && x.product), pjName), `${label}｜專案：新增成功，沒填結束日期＝產品`);
    await p.click('#pjStatusMgr'); await p.waitForTimeout(300);
    ok(await p.isVisible('.modal #psList tr[data-id]') && await p.isVisible('.modal #psAdd'), `${label}｜專案狀態：可新增、修改、刪除`);
    await p.evaluate(() => document.querySelectorAll('#modalRoot > *').forEach(m => m.remove()));
    const pid = await p.evaluate(n => pjData.find(x => x.name === n).cards[0], pjName);
    await p.evaluate(id => viewCard(id), pid); await p.waitForTimeout(1200);
    ok((await p.textContent('.sc-extra')).includes(pjName), `${label}｜名片展示：顯示相關專案與目前狀態`);
    await p.click('.sc-extra [data-cdnew]'); await p.waitForTimeout(300);
    await p.selectOption('.modal #cdKind', 'custom'); await p.fill('.modal #cdTitle', 'UI 紀念日'); await p.dispatchEvent('.modal #cdTitle', 'input');
    await p.locator('.modal [data-y]').last().click(); await p.waitForTimeout(800);
    ok((await p.textContent('.sc-extra')).includes('UI 紀念日'), `${label}｜名片展示：新增相關日期（特殊紀念日）`);
    // 清掉測試資料
    await p.evaluate(async n => { for (const d of cdData.filter(x => x.title === 'UI 紀念日')) await api('card-dates/' + d.id, { method: 'DELETE' });
      const pj = pjData.find(x => x.name === n); await api('projects/' + pj.id, { method: 'DELETE' }); }, pjName);
    await p.evaluate(() => document.querySelectorAll('#modalRoot > *').forEach(m => m.remove()));
    // v1.22.0 客戶名片屬於企業：維護人員設定、指定負責人、轉出；沒有企業的人看不到客戶名片
    await p.click('#sideNav button[data-tab=org]'); await p.waitForTimeout(500);
    await p.click('#orgEdSet'); await p.waitForTimeout(400);
    ok(await p.isVisible('.modal [data-ed=people] input') , `${label}｜企業資料：設定客戶名片維護人員（群組／個人）`);
    await p.evaluate(() => document.querySelectorAll('#modalRoot > *').forEach(m => m.remove()));
    await p.click('#sideNav button[data-tab=cards]'); await p.waitForTimeout(300);
    await p.fill('#sf_any', '___沒有這種名片___'); await p.waitForTimeout(400);
    await p.fill('#sf_any', ''); await p.waitForTimeout(300);
    await p.click('#btnBulkOwner'); await p.waitForTimeout(300);
    ok(await p.isVisible('.modal #boWho'), `${label}｜指定負責人：可選本公司人員`);
    await p.evaluate(() => document.querySelectorAll('#modalRoot > *').forEach(m => m.remove()));
    await p.click('#btnTransfer'); await p.waitForTimeout(300);
    await p.fill('.modal #tfCode', BASE + '/join?c=abc&k=KEY123'); await p.dispatchEvent('.modal #tfCode', 'input');
    ok(await p.inputValue('.modal #tfCode') === 'abc' && await p.inputValue('.modal #tfKey') === 'KEY123', `${label}｜轉出：貼上對方加入連結自動帶入代碼與金鑰`);
    await p.evaluate(() => document.querySelectorAll('#modalRoot > *').forEach(m => m.remove()));
    const noOrg = await p.evaluate(async () => {
      const e = 'uinoorg' + Date.now().toString(36) + '@test.tw';
      await api('users', { method: 'POST', body: { email: e, display: '沒企業', role: 'editor' } });
      const fmh = scope.org; await api(`org/${fmh}/members/${encodeURIComponent(e)}`, { method: 'DELETE' });
      return e;
    });
    await p.evaluate(e => localStorage.setItem('crm_dev_email', e), noOrg); await p.reload(); await p.waitForSelector('#cardList .lv-bar');
    ok(await p.isVisible('#noOrgNote') && !(await p.isVisible('#sideNav button[data-tab=data]')) && !(await p.isVisible('#btnAdd')), `${label}｜沒有企業的人：提示加入企業、看不到客戶名片、不能新增`);
    ok(await p.evaluate(() => cards.length === 0), `${label}｜沒有企業的人：客戶名片是空的`);
    await p.evaluate(() => localStorage.setItem('crm_dev_email', 'admin@example.com')); await p.reload(); await p.waitForSelector('#cardList .lv-bar');
    ok(!(await p.isVisible('#noOrgNote')), `${label}｜切回 fmh 管理員：看得到客戶名片`);
    await p.click('#sideNav button[data-tab=add]'); await p.waitForTimeout(300);
    ok(await p.isVisible('#btnAddPhone'), `${label}｜新增客戶：有「用手機拍」（QR code）`);
    await p.click('#sideNav button[data-tab=myscan]'); await p.waitForTimeout(300);
    ok(await p.isVisible('#msPhone'), `${label}｜我的名片 名片掃描：有「用手機拍」（QR code）`);
    // 名片展示：有影像的名片可以「轉正／裁切」（v1.19.0）
    await p.click('#sideNav button[data-tab=cards]'); await p.waitForTimeout(300);
    const cid = await p.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 600; c.height = 340; const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, 600, 340); g.fillStyle = '#000'; g.font = '28px sans-serif'; g.fillText('UI TEST 0912-345-678', 30, 80);
      const id = cards[0].id, img = (await uploadCardImage(c, null)).id;
      applyLocal((await api('cards/' + encodeURIComponent(id) + '/images', { method: 'PUT', body: { slot: 'img_front', image: img } })).card);
      viewCard(id); return id;
    });
    await p.waitForSelector('.sc-wrap [data-fix]', { timeout: 4000 }).catch(() => {});
    ok(await p.isVisible('.sc-wrap [data-fix]'), `${label}｜名片展示：有「轉正／裁切」`);
    await p.click('.sc-wrap [data-fix]'); await p.waitForTimeout(800);
    ok(await p.isVisible('.fx-cv') && await p.isVisible('.fx-tools [data-r="90"]'), `${label}｜轉正／裁切：可預覽、可旋轉`);
    await p.click('.fx-tools [data-r="90"]');
    ok(!(await p.isDisabled('.modal [data-save]')), `${label}｜轉正／裁切：旋轉後可儲存`);
    await p.click('.modal [data-save]'); await p.waitForTimeout(1500);
    const saved = await p.evaluate(id => cards.find(c => c.id === id).img_front, cid);
    ok(!!saved && !(await p.isVisible('.fx-cv')), `${label}｜轉正／裁切：儲存後換成新圖片`);
    await p.evaluate(() => document.querySelectorAll('#modalRoot > *').forEach(m => m.remove()));
    // 重要日期提醒（v1.20.0）：從名片展示「🔔 設定提醒」→ 農曆生日 → 儲存 → 清單、近期提醒、Google 行事曆
    await p.evaluate(id => viewCard(id), cid); await p.waitForTimeout(300);
    ok(await p.isVisible('.sc-wrap [data-rmd]'), `${label}｜名片展示：有「🔔 設定提醒」`);
    await p.click('.sc-wrap [data-rmd]'); await p.waitForTimeout(300);
    ok(await p.isVisible('#tab-remind') && await p.isVisible('.rm-form .rm-chip'), `${label}｜設定提醒：已選好這張名片`);
    await p.click('.rm-form [data-cal="1"]');
    const t = await p.evaluate(() => { const l = RemindCore.solarToLunar(RemindCore.addDays(rmToday(), 2)); return l; });
    await p.selectOption('#rmMonth', String(t.m)); await p.selectOption('#rmDay', String(t.d)); await p.selectOption('#rmAdv', '3');
    ok((await p.textContent('#rmPrev')).includes('2 天後'), `${label}｜設定提醒：農曆換算下一次日期（2 天後）`);
    await p.click('.modal [data-y]'); await p.waitForTimeout(800);
    ok(await p.isVisible('#rmSoon .rm-item') && await p.isVisible('#rmList .lv-bar'), `${label}｜重要日期提醒：存檔後出現在近期提醒與清單`);
    ok(await p.isVisible('#remindBadge'), `${label}｜左側選單顯示快到的提醒數字`);
    ok((await p.getAttribute('#rmSoon a[href*="calendar.google.com"]', 'href') || '').includes('action=TEMPLATE'), `${label}｜近期提醒：有「加入 Google 行事曆」連結`);
    ok((await p.getAttribute('#rmSoon a[href*="line.me"]', 'href') || '').includes('line.me/R/share'), `${label}｜近期提醒：有「LINE 傳祝福」連結`);
    await p.click('#rmCal'); await p.waitForTimeout(600);
    ok(/\/api\/cal\/[A-Za-z0-9_-]+\.ics$/.test(await p.inputValue('#rmUrl')) && await p.isVisible('#rmGcal'), `${label}｜同步到 Google 行事曆：顯示訂閱網址與開啟按鈕`);
    await p.click('.rm-cal [data-x]');
    await p.evaluate(async () => { for (const r of rmData) await api('reminders/' + r.id, { method: 'DELETE' }); await rmLoad(); });
    // 企業名片管理（v1.21.0）：編輯企業資料（多語名稱、多語地址）→ 分公司 → 送審 → 核准 → 標章 → 離職停用 → 加入頁
    const stamp = Date.now().toString(36);
    await p.click('#sideNav button[data-tab=org]'); await p.waitForSelector('#orgEdit');
    const orig = await p.evaluate(() => JSON.parse(JSON.stringify(orgData.org)));   // 測試完還原企業資料
    await p.click('#orgEdit'); await p.waitForTimeout(300);
    await p.click('.modal [data-rowadd=names]');
    await p.fill('.modal [data-rows=names] .org-row:last-child [data-name]', 'Future Tech ' + stamp);
    await p.click('.modal [data-rowadd=addrs]'); await p.fill('.modal [data-rows=addrs] .org-row:last-child [data-addr]', '台北市信義區 UI 測試路 ' + stamp);
    await p.click('.modal [data-rowadd=addrs]'); await p.selectOption('.modal [data-rows=addrs] .org-row:last-child [data-lang]', 'en');
    await p.fill('.modal [data-rows=addrs] .org-row:last-child [data-addr]', 'UI Test Rd. ' + stamp);
    await p.click('.modal [data-y]'); await p.waitForTimeout(800);
    const prof = await p.textContent('#orgMain .org-prof');
    ok(prof.includes('Future Tech ' + stamp) && prof.includes('UI Test Rd. ' + stamp) && prof.includes('UI 測試路'), `${label}｜企業資料：多語名稱、多語多筆地址儲存後顯示`);
    await p.click('#sideNav button[data-tab=orgppl]'); await p.waitForSelector('#ouNewBranch');
    await p.click('#ouNewBranch'); await p.waitForTimeout(300);
    await p.fill('.modal [data-rows=names] [data-name]', 'UI分公司' + stamp);
    await p.click('.modal [data-rowadd=addrs]'); await p.fill('.modal [data-rows=addrs] .org-row:last-child [data-addr]', '台中市 UI 路 ' + stamp);
    await p.click('.modal [data-y]'); await p.waitForTimeout(800);
    ok((await p.textContent('#ouTree')).includes('UI分公司' + stamp), `${label}｜組織與人員：新增分公司（含地址）`);
    // 我的名片送審 → 名片審查核准 → 標章
    await p.evaluate(async () => { await mcLoad(true); await mcSave({ data: { ...mc.data, name: mc.data.name || 'UI 測試', title: 'UI 測試職稱' }, published: true });
      if (mcOrg && mcOrg.review === 'approved') await api(`org/${mcOrg.org.id}/review/${encodeURIComponent(myEmail)}`, { method: 'DELETE' }); await mcLoad(true); });
    await p.click('#sideNav button[data-tab=myedit]'); await p.waitForTimeout(500);
    await p.evaluate(() => { meDirty = false; meRender(); });
    ok(await p.isVisible('#meOrgSend'), `${label}｜編輯名片：有「送公司審查」`);
    await p.click('#meOrgSend'); await p.waitForTimeout(800);
    ok((await p.textContent('#meOrg')).includes('送公司審查，等公司名片管理員確認'), `${label}｜編輯名片：送審後顯示等待審查`);
    await p.click('#sideNav button[data-tab=orgrev]'); await p.waitForTimeout(800);
    await p.click(`#orvList [data-orv="admin@example.com"]`); await p.waitForTimeout(800);
    ok(await p.isVisible('.modal .org-wcbox .wc'), `${label}｜名片審查：顯示名片內容`);
    await p.click('.modal [data-rvok]'); await p.waitForTimeout(800);
    const slug = await p.evaluate(async () => { await mcLoad(true); return mcOrg.verified ? mc.slug : ''; });
    ok(!!slug, `${label}｜名片審查：核准後我的名片變成已認證`);
    await p.click('#sideNav button[data-tab=myweb]'); await p.waitForTimeout(600);
    ok(await p.isVisible('#mwPrev .wc-badge'), `${label}｜網頁名片預覽：顯示公司認證標章`);
    const sp = await ctx.newPage(); sp.on('pageerror', e => errs.push(`${label} share: ${e.message}`));
    await sp.goto(BASE + '/share/' + slug); await sp.waitForTimeout(1200);
    ok(await sp.isVisible('.wc-badge') && (await sp.textContent('.wc-badge')).includes('認證名片'), `${label}｜公開網頁名片：顯示公司認證標章`);
    // 離職 → 名片停用
    const back = await p.evaluate(async () => {
      const ms = (await api(`org/${orgCur}/members`)).members, m = ms.find(x => x.email === myEmail);
      const left = orgData.statuses.find(s => !s.card_active && !s.deleted);
      await api(`org/${orgCur}/members/${encodeURIComponent(myEmail)}`, { method: 'PUT', body: { ...m, status_id: left.id } });
      return m.status_id;
    });
    await sp.reload(); await sp.waitForTimeout(1200);
    ok(await sp.isVisible('.wc-off') && (await sp.textContent('.wc-off')).includes('此名片已停用'), `${label}｜離職：公開網頁名片顯示「此名片已停用」`);
    await p.evaluate(async (sid) => { const ms = (await api(`org/${orgCur}/members`)).members, m = ms.find(x => x.email === myEmail);
      await api(`org/${orgCur}/members/${encodeURIComponent(myEmail)}`, { method: 'PUT', body: { ...m, status_id: sid } });
      await api(`org/${orgCur}/review/${encodeURIComponent(myEmail)}`, { method: 'DELETE' }); await mcLoad(true); }, back);
    // 加入頁（QR code）
    const key = await p.evaluate(() => orgData.org.join_key);
    await sp.goto(BASE + `/join?c=fmh&k=${encodeURIComponent(key)}`); await sp.waitForTimeout(1200);
    ok((await sp.textContent('.join-org h1')).includes('新興科技未來股份有限公司') && await sp.isVisible('#jnGo'), `${label}｜加入頁：顯示企業名稱與「加入」按鈕`);
    await sp.click('#jnGo'); await sp.waitForTimeout(800);
    ok((await sp.textContent('#jnMsg')).includes('已經是'), `${label}｜加入頁：已經是人員時不重複加入`);
    await sp.goto(BASE + '/join?c=fmh&k=wrongkey'); await sp.waitForTimeout(800);
    ok((await sp.textContent('#jnMsg')).includes('不正確'), `${label}｜加入頁：錯誤的 QR code 顯示說明`);
    await sp.close();
    // 公司名片夾：分享設定
    await p.click('#sideNav button[data-tab=orgcards]'); await p.waitForTimeout(800);
    await p.click('#ocMyShare'); await p.waitForTimeout(500);
    ok(await p.isVisible('.modal input[name=osm][value=groups]') && await p.isVisible('.modal input[name=osm][value=people]'), `${label}｜公司名片夾：分享設定（全公司／群組／個人）`);
    await p.click('.modal [data-n]');
    // 人員狀態：新增 → 刪除（標記）→ 顯示已刪除
    await p.click('#sideNav button[data-tab=orgstat]'); await p.waitForTimeout(600);
    await p.click('#osNew'); await p.fill('#osName', 'UI狀態' + stamp); await p.click('#osAct'); await p.click('.modal [data-y]'); await p.waitForTimeout(600);
    ok((await p.textContent('#osList')).includes('UI狀態' + stamp), `${label}｜人員狀態：新增`);
    const sid = await p.evaluate(n => orgData.statuses.find(s => s.name === n).id, 'UI狀態' + stamp);
    await p.click(`#osList [data-osdel="${sid}"]`); await p.click('.modal [data-y]'); await p.waitForTimeout(600);
    await p.check('#osDel'); await p.waitForTimeout(300);
    ok((await p.textContent('#osList')).includes('已刪除'), `${label}｜人員狀態：刪除只做標記（勾選顯示已刪除看得到）`);
    await p.uncheck('#osDel');
    // 還原：企業資料、刪除測試建立的分公司（只做刪除標記）
    await p.evaluate(async ({ o, st }) => { await orgLoad(true);
      await api('org/' + o.id, { method: 'PUT', body: { ...o, _v: orgData.org._v } });
      for (const u of orgData.units.filter(x => x.name === 'UI分公司' + st)) await api(`org/${o.id}/units/${u.id}`, { method: 'DELETE' }); await orgLoad(true); }, { o: orig, st: stamp });
  }
  // v1.24.0 公司申請確認：選公司送出 → 名片確認中 → 否決（暫停瀏覽）→ 重新申請 → 確認；登入頁顯示密碼、忘記密碼（電腦與手機都測）
  {
    const who = 'uiap' + Date.now().toString(36), mail = who + '@test.tw';
    const as = async e => { await p.evaluate(x => x ? localStorage.setItem('crm_dev_email', x) : localStorage.removeItem('crm_dev_email'), e); };
    const go = async t => { await p.goto(BASE + '/#' + t); await p.reload(); await p.waitForTimeout(1200); };
    await p.evaluate(async ({ mail, who }) => { await api('users', { method: 'POST', body: { email: mail, display: 'UI 申請人', role: 'viewer' } });
      await api('users/' + encodeURIComponent(mail), { method: 'PUT', body: { username: who } });
      await api(`org/${scope.org}/members/${encodeURIComponent(mail)}`, { method: 'DELETE' }); }, { mail, who });
    await as(mail); await go('myedit');
    await p.fill('#meGrid input[name=name]', 'UI 申請人'); await p.click('#meSave'); await p.waitForTimeout(800);
    const slug = await p.evaluate(async () => { await mcSave({ published: true }); return mc.slug; });
    ok(await p.isVisible('#oaOrg') && await p.isVisible('#oaSend'), `${label}｜編輯名片：沒有企業的人可以選公司送請確認`);
    await p.selectOption('#oaOrg', { label: '新興科技未來股份有限公司' }); await p.fill('#oaNote', 'UI 測試'); await p.click('#oaSend'); await p.waitForTimeout(800);
    ok((await p.textContent('#meOrg')).includes('名片確認中') && await p.isVisible('#oaCancel'), `${label}｜公司申請：送出後顯示「名片確認中」`);
    const sp = await ctx.newPage(); sp.on('pageerror', e => errs.push(`${label} share: ${e.message}`));
    await sp.goto(BASE + '/share/' + slug); await sp.waitForTimeout(1000);
    ok(await sp.isVisible('.wc-wait') && (await sp.textContent('.wc')).includes('UI 申請人'), `${label}｜公開網頁名片：待確認時可瀏覽並標示「名片確認中」`);
    await as('admin@example.com'); await go('orgapply');
    ok(await p.evaluate(() => !document.querySelector('#orgApplyBadge').classList.contains('hidden')), `${label}｜公司申請確認：左側選單顯示待確認筆數`);
    await p.click(`#oaList [data-oa="${mail}"]`); await p.waitForTimeout(500);
    ok(await p.isVisible('.modal .org-wcbox .wc') && await p.isVisible('.modal #oaSt'), `${label}｜公司申請確認：看得到名片、可選人員狀態`);
    await p.click('.modal [data-no]'); await p.waitForTimeout(500);
    ok((await p.textContent('.modal #oaErr')).includes('原因'), `${label}｜否決：沒寫原因會提醒`);
    await p.fill('.modal #oaReply', 'UI 查無此人'); await p.click('.modal [data-no]'); await p.waitForTimeout(800);
    await sp.reload(); await sp.waitForTimeout(1000);
    ok((await sp.textContent('.wc-off')).includes('名片確認中') && !(await sp.textContent('body')).includes('UI 申請人'), `${label}｜否決：公開網頁名片暫停瀏覽，顯示「名片確認中」`);
    await as(mail); await go('myedit');
    ok((await p.textContent('#meOrg')).includes('UI 查無此人'), `${label}｜否決：本人看得到原因`);
    await p.waitForFunction(() => document.querySelector('#oaOrg').options.length > 1);
    await p.selectOption('#oaOrg', { label: '新興科技未來股份有限公司' }); await p.click('#oaSend'); await p.waitForTimeout(800);
    await as('admin@example.com'); await go('orgapply');
    await p.click(`#oaList [data-oa="${mail}"]`); await p.waitForTimeout(500);
    await p.click('.modal [data-ok]'); await p.waitForTimeout(1000);
    await sp.reload(); await sp.waitForTimeout(1000);
    ok(await sp.isVisible('.wc-badge') && !(await sp.isVisible('.wc-wait')), `${label}｜確認：公開網頁名片恢復並顯示公司認證標章`);
    await sp.close();
    // v1.25.0 批次更改公司
    await go('users'); await p.fill('#uFind', mail); await p.waitForTimeout(300); await p.click('#uAll');
    ok((await p.textContent('#uMove')).includes('1 人'), `${label}｜帳號管理：勾選後顯示人數`);
    await p.click('#uMove'); await p.selectOption('.modal #umOrg', 'default-renren'); await p.click('.modal [data-y]'); await p.waitForTimeout(1200);
    ok((await p.textContent('#userList')).includes('人人股份有限公司') && await p.isDisabled('#uMove'), `${label}｜帳號管理：批次更改公司成功`);
    // 登入頁
    await as(''); await ctx.clearCookies(); await p.goto(BASE + '/'); await p.reload(); await p.waitForSelector('#loginForm');
    await p.click('#toRegister'); await p.waitForTimeout(800);
    ok(await p.isVisible('#rgOrg') && (await p.textContent('#rgOrg')).includes('新興科技未來') && await p.inputValue('#rgOrg') === '', `${label}｜申請帳號：可選公司，預設不選（人人股份有限公司）`);
    await p.click('#toLogin');
    // v1.26.0 Google／LINE 登入：攔下 Google／LINE 的登入頁，直接帶回模擬的身分
    {
      await p.waitForSelector('#lgOauth .oa-google');
      ok(await p.isVisible('#lgOauth .oa-line'), `${label}｜登入頁：有 Google、LINE 登入按鈕`);
      const sub = 'ui' + Date.now(), om = `${sub}@gmail.com`;
      const idp = async route => { const u = new URL(route.request().url()), q = u.searchParams;
        const c = Buffer.from(JSON.stringify({ sub, name: 'UI LINE 使用者', email: u.host.includes('google') ? om : '' })).toString('base64url');
        await route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(q.get('redirect_uri') + '?code=' + c + '&state=' + q.get('state'))})</script>` }); };
      await p.route('https://access.line.me/**', idp); await p.route('https://accounts.google.com/**', idp);
      await p.route('**/api/register', r => r.continue({ headers: { ...r.request().headers(), 'CF-Connecting-IP': `10.81.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } }));
      await p.click('#lgOauth .oa-line'); await p.waitForSelector('#oauthView:not(.hidden)');
      ok((await p.textContent('#oaWho')).includes('UI LINE 使用者') && await p.isVisible('#oaApply') && !p.url().includes('oauth='), `${label}｜LINE 第一次登入：可綁定既有帳號或申請新帳號`);
      if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/2_first_${mobile ? 'm' : 'pc'}.png`, fullPage: true });
      await p.click('#oaApply'); await p.waitForTimeout(500);
      ok(!(await p.isVisible('#rgPass')) && await p.inputValue('#rgName') === 'UI LINE 使用者', `${label}｜用 LINE 申請：不用設定密碼，帶入姓名`);
      if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/3_apply_${mobile ? 'm' : 'pc'}.png`, fullPage: true });
      await p.fill('#rgEmail', om); await p.click('#rgSubmit'); await p.waitForSelector('#rgDone:not(.hidden)');
      ok((await p.textContent('#rgDone')).includes('用 LINE 登入'), `${label}｜用 LINE 申請：送出成功`);
      await p.click('#rgBack'); if (process.env.SHOT) { await p.waitForTimeout(500); await p.screenshot({ path: `${process.env.SHOT}/1_login_${mobile ? 'm' : 'pc'}.png` }); }
      await p.waitForSelector('#lgOauth .oa-line'); await p.click('#lgOauth .oa-line'); await p.waitForFunction(() => document.querySelector('#lgErr').textContent.includes('等管理員審核'));
      ok(true, `${label}｜核准前用 LINE 登入：顯示等待審核`);
      await fetch(BASE + '/api/users/' + encodeURIComponent(om), { method: 'PUT', headers: { 'X-CRM': '1', 'X-Dev-Email': 'admin@example.com', 'Content-Type': 'application/json' }, body: '{"status":"approved","role":"viewer"}' });
      await p.click('#lgOauth .oa-line'); await p.waitForSelector('#appView:not(.hidden)');
      await p.click('#btnMyAcct'); await p.waitForSelector('#maOauth [data-oa-unlink=line]');
      ok(await p.isVisible('#maOauth [data-oa-link=google]'), `${label}｜我的帳號：顯示 LINE 已綁定、Google 可綁定`);
      await p.click('#maOauth [data-oa-link=google]'); await p.waitForSelector('#maOauth [data-oa-unlink=google]');
      ok(true, `${label}｜我的帳號：綁定 Google 成功`);
      if (process.env.SHOT) { await p.waitForTimeout(300); await p.screenshot({ path: `${process.env.SHOT}/4_account_${mobile ? 'm' : 'pc'}.png` }); }
      await p.click('#maOauth [data-oa-unlink=google]'); await p.locator('.modal [data-y]').last().click(); await p.waitForSelector('#maOauth [data-oa-link=google]');
      ok(true, `${label}｜我的帳號：解除 Google 綁定`);
      await as('admin@example.com'); await ctx.clearCookies(); await go('users');
      await p.click('#oaSetup summary'); await p.waitForSelector('#oaSetupBox code');
      ok((await p.textContent('#oaSetupBox')).includes('/api/oauth/line/callback'), `${label}｜帳號管理：顯示第三方登入設定與回呼網址`);
      if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/5_admin_${mobile ? 'm' : 'pc'}.png` });
      await p.click(`#userList [data-ue="${om}"]`); await p.click('.modal [data-uunlink=line]'); await p.locator('.modal [data-y]').last().click(); await p.waitForTimeout(800);
      ok(!(await p.evaluate(m => usersCache.find(u => u.email === m).logins.length, om)), `${label}｜帳號管理：解除使用者的 LINE 綁定`);
      await p.evaluate(m => api('users/' + encodeURIComponent(m), { method: 'DELETE' }), om);
      await as(''); await ctx.clearCookies(); await p.goto(BASE + '/'); await p.reload(); await p.waitForSelector('#loginForm');
    }
    await p.fill('#lgPass', 'Secret123'); await p.click('#lgEye');
    ok(await p.getAttribute('#lgPass', 'type') === 'text' && (await p.textContent('#lgEye')) === '隱藏密碼', `${label}｜登入頁：顯示密碼`);
    await p.click('#lgEye'); ok(await p.getAttribute('#lgPass', 'type') === 'password', `${label}｜登入頁：再按一次隱藏密碼`);
    await p.fill('#lgUser', who); await p.click('#toForgot');
    ok(await p.inputValue('#fgUser') === who, `${label}｜忘記密碼：帶入登入頁輸入的帳號`);
    // 每次用不同的測試 IP，重複執行測試才不會碰到「同一 IP 每小時 5 次」的上限
    await p.route('**/api/forgot-password', r => r.continue({ headers: { ...r.request().headers(), 'CF-Connecting-IP': `10.78.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } }));
    await p.fill('#fgContact', '0912-345-678'); await p.click('#fgSubmit'); await p.waitForTimeout(800);
    ok((await p.textContent('#fgDone')).includes('申請已送出'), `${label}｜忘記密碼：送出申請`);
    await as('admin@example.com'); await go('users');
    ok(await p.isVisible(`#pwList [data-pwreset="${mail}"]`), `${label}｜帳號管理：看得到忘記密碼申請`);
    await p.click(`#pwList [data-pwreset="${mail}"]`); await p.click('.modal [data-y]'); await p.waitForTimeout(1000);
    ok((await p.textContent('.modal')).includes('臨時密碼') && !(await p.locator(`#pwList [data-pwreset="${mail}"]`).count()), `${label}｜帳號管理：重設密碼取得臨時密碼，申請結案`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}｜帳號管理沒有左右捲動`);
    await p.evaluate(async m => { document.querySelectorAll('#modalRoot > *').forEach(x => x.remove()); await api('users/' + encodeURIComponent(m), { method: 'DELETE' }); }, mail);
  }
  // v1.27.0 設置、系統公告、版本日期
  {
    await p.evaluate(() => localStorage.setItem('crm_dev_email', 'admin@example.com')); await ctx.clearCookies();
    const load = async h => { await p.goto(BASE + '/robots.txt'); await p.goto(BASE + '/' + (h || '')); await p.waitForSelector('#cardList .lv-bar', { state: 'attached' }); await p.waitForFunction(() => annRows.length > 0); };
    const open = async () => { if (mobile) { await p.click('#navToggle'); await p.waitForTimeout(300); } };
    await load();
    await p.evaluate(async () => { await api('prefs/ann_read', { method: 'PUT', body: { v: [] } }); await api('prefs/ui', { method: 'PUT', body: { v: { theme: 'blue', fs: 1 } } }); }); await load();
    ok(/^v\d+\.\d+\.\d+\d{4}-\d{2}-\d{2}$/.test(await p.textContent('#verBtn')) && await p.isVisible('#verBtn small'), `${label}｜標題列：版本號＋修改日期`);
    ok(await p.isVisible('#annBar') && Number(await p.textContent('#annBadge')) >= 1, `${label}｜公告：未讀提示條與數字`);
    for (let i = 0; i < 20 && await p.isVisible('#annBar'); i++) { await p.click('#annBar [data-ok]'); await p.waitForTimeout(400); }
    await load(); ok(!(await p.isVisible('#annBar')), `${label}｜公告：按「知道了」後重新整理不再提示`);
    await open(); await p.click('#navAnn'); await p.waitForTimeout(400);
    const t = '<b>UI 公告</b>' + Date.now().toString(36);
    await p.click('#annAdd'); await p.fill('.modal #anT', t); await p.fill('.modal #anB', '第一行\n第二行');
    ok(await p.evaluate(() => new Date(document.querySelector('#anE').value) - new Date(document.querySelector('#anS').value)) === 3 * 86400000, `${label}｜公告：下架時間預設三天後`);
    await p.click('.modal [data-y]'); await p.waitForSelector('.modal', { state: 'detached' }); await p.waitForTimeout(300);
    ok((await p.textContent('#annBar')).includes(t), `${label}｜公告：新增後出現提示，內容不會被當成網頁語法`);
    const act = async a => { await p.click(`#annList [data-an=${a}][data-id="${await p.evaluate(x => annRows.find(r => r.title === x).id, t)}"]`); };
    await act('down'); await p.click('.modal [data-y]'); await p.waitForTimeout(500);
    ok(!(await p.isVisible('#annBar')) && await p.evaluate(x => annState(annRows.find(r => r.title === x)), t) === '已下架', `${label}｜公告：下架`);
    await act('del'); await p.click('.modal [data-y]'); await p.waitForTimeout(500);
    ok(await p.evaluate(x => annState(annRows.find(r => r.title === x)), t) === '已刪除', `${label}｜公告：刪除`);
    // 設置
    await open(); const sb = await p.locator('#btnSettings').boundingBox();
    ok(sb.x < 20 && opt.viewport.height - sb.y - sb.height < 14, `${label}｜設置：固定在左下角`);
    await p.click('#btnSettings'); await p.click('.modal label:has([name=setTh][value=dark])'); await p.click('.modal label:has([name=setFs][value="1.3"])');
    const look = () => p.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).fontSize].join());
    ok(await look() === 'dark,18.2px', `${label}｜設置：點選立即預覽`);
    await p.click('.modal [data-n]'); ok(await look() === 'blue,14px', `${label}｜設置：取消恢復原樣`);
    await open(); await p.click('#btnSettings'); await p.click('.modal label:has([name=setTh][value=green])'); await p.click('.modal label:has([name=setFs][value="1.15"])'); await p.selectOption('.modal #setHome', 'tags');
    await p.click('.modal [data-y]'); await p.waitForSelector('.modal', { state: 'detached' });
    await p.evaluate(() => localStorage.removeItem('crm_ui')); await load();
    ok((await look()).startsWith('green,16.1') && await p.isVisible('#tab-tags'), `${label}｜設置：換電腦（沒有快取）也一樣，並先開啟選的功能`);
    // 六種配色的文字對比、四種字型大小的左右捲動
    for (const tab of ['cards', 'remind', 'projects', 'org', 'orgppl', 'myedit', 'companies', 'comgmt', 'tagco', 'history', 'users', 'data', 'ann']) {
      await p.evaluate(x => switchTab(x), tab); await p.waitForTimeout(500);
      const bad = await p.evaluate(async () => {
        const st = document.createElement('style'); st.textContent = '*{transition:none!important}'; document.head.appendChild(st);
        const num = c => { const m = c.match(/[\d.]+/g).map(Number); return m.length < 4 ? [...m, 1] : m; };
        const lum = c => { const v = c.slice(0, 3).map(x => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }); return .2126 * v[0] + .7152 * v[1] + .0722 * v[2]; };
        const bg = e => { const l = []; for (; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.backgroundImage !== 'none') return null; const c = num(s.backgroundColor); if (c[3]) l.push(c); if (c[3] === 1) break; }
          let r = [255, 255, 255]; for (const c of l.reverse()) r = r.map((x, i) => x * (1 - c[3]) + c[i] * c[3]); return r; };
        const out = new Set();
        for (const theme of Object.keys(UI_THEMES)) { uiApply({ theme, fs: 1 });
          for (const e of document.querySelectorAll('header *,#sideNav *,main *')) {
            if (!e.offsetParent || e.closest('.fx-chat,.wc-frame,option,:disabled') || ![...e.childNodes].some(n => n.nodeType === 3 && /[\w\u4e00-\u9fff]/.test(n.data))) continue;
            const b = bg(e), c = num(getComputedStyle(e).color); if (!b) continue;
            const f = c.slice(0, 3).map((x, i) => x * c[3] + b[i] * (1 - c[3])), [x, y] = [lum(f), lum(b)].sort((m, n) => n - m), k = (x + .05) / (y + .05);
            if (k < 4.5) out.add(`${theme} ${e.tagName}.${e.className}${e.id ? '#' + e.id : ''} ${k.toFixed(1)}`); } }
        for (const [fs] of UI_SIZES) { uiApply({ theme: 'blue', fs }); if (document.documentElement.scrollWidth > innerWidth + 1) out.add(`字型 ${fs} 左右捲動 ${document.documentElement.scrollWidth}`); }
        uiApply(ui); st.remove(); return [...out]; });
      ok(!bad.length, `${label}｜${tab}：六種配色看得清楚、四種字型大小沒有左右捲動${bad.length ? '：' + bad.slice(0, 12).join('；') : ''}`);
    }
    await p.evaluate(async () => { await uiSave(UI_DEFAULT); });
  }
  await ctx.close();
}
ok(!errs.length, '沒有 JavaScript 錯誤' + (errs.length ? '：' + errs.join(' / ') : ''));
await br.close();
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
