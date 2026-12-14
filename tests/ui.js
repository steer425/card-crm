// 畫面回歸測試（rules.md §4）：每次上版前執行，確認「每一個既有功能」在畫面上都還看得到、點得到。
// 先執行 `npm run dev`，再執行 `npm run test:ui`（需要 Playwright）。只連本機，不會碰正式環境。
// 新增功能時：把它加進下面的 FEATURES（分頁、要看得到的元素），這份清單就是「功能清單」。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8788';
// [分頁, 功能名稱, 必須看得到的元素（CSS selector）]
const FEATURES = [
  ['cards', '客戶名片：查詢與清單', ['#searchForm', '#cardList [data-lv-view]', '#cardList [data-lv-colbtn]', '#cardList [data-lv-exp]']],
  ['add', '新增客戶（相機、上傳照片、正反面）', ['#tab-add .scan-grid', '#btnCam', '#addSides .add-side[data-side=front]', '#addSides .add-side[data-side=back]']],
  ['remind', '重要日期提醒（近期提醒、清單、新增、同步到 Google 行事曆）', ['#rmSoon', '#rmNew', '#rmCal', '#rmFind', '#rmList [data-lv-view]', '#rmList [data-lv-exp]']],
  ['myscan', '我的名片：名片掃描（拍照／上傳、AI 辨識、所有欄位、存檔）', ['#msCam', '#tab-myscan label[for=msFile]', '#msSides .add-side[data-side=front]', '#msGrid input[name=name]', '#msGrid input[name=fax]', '#msSave']],
  ['myedit', '我的名片：編輯名片（專屬連結、付費自訂連結名稱、照片、所有欄位、儲存／離開）', ['#meSlug code', '#meSlugIn', '#meImgs .mc-img[data-k=photo]', '#meGrid textarea[name=intro]', '#meSave', '#meLeave']],
  ['myline', '我的名片：LINE 名片（Flex 預覽、設定、分享）', ['#mlTheme .mc-sw', '#mlPrev .fx-bubble', '#mlShare', '#mlCopy', '#mlLink']],
  ['myweb', '我的名片：網頁名片（公開、顏色、公開欄位、預覽）', ['#mwPub', '#mwShow input', '#mwPrev .wc', '#mwSave', '#mwOpen']],
  ['companies', '公司查詢（含我的最愛按鈕）', ['#coSearch', '#coTree li', '#coFav']],
  ['favs', '我的最愛', ['#favList .lv-bar']],
  ['comgmt', '公司管理（聯絡狀態）', ['#comList tbody tr', '#cmStatus']],
  ['tagco', '標籤查公司', ['#tcMode', '#tcList']],
  ['scan', '掃描暫存', ['#scanBatchSel']],
  ['review', '暫存修改', ['#rvBatchSel']],
  ['history', '歷史資料（匯入、資料庫比對、逐筆比對、併入辨識資料、暫存清空）', ['#hsFile', '#hsData', '#hsUseDb', '#hsStepAll', '#hsRecFill', '#hsClrList', '#hsClearAll']],
  ['tags', '標籤管理', ['#btnTagNew', '#tagList']],
  ['cstatus', '聯絡狀態管理', ['#btnCsNew', '#csList tbody tr']],
  ['users', '帳號管理', ['#btnAddUser', '#userList']],
  ['data', '資料與備份：匯出／備份／還原／匯入／清空', ['#btnExpCsv', '#btnExpJson', '#btnBackupNow', '#backupList [data-br]', '#backupList [data-bj]', '#fileImport', '#btnWipe', '#aiBox']],
  ['audit', '操作紀錄', ['#auditList']],
  ['mycards', '名片方案管理（LIFF ID、收費說明、方案清單）', ['#mpLiff', '#mpNote', '#mpList .lv-bar']],
];

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };
const br = await chromium.launch();
const errs = [];
for (const [label, opt] of [['電腦 1024', { viewport: { width: 1024, height: 768 } }], ['手機 390', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  const ctx = await br.newContext(opt);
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
  }
  await ctx.close();
}
ok(!errs.length, '沒有 JavaScript 錯誤' + (errs.length ? '：' + errs.join(' / ') : ''));
await br.close();
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
