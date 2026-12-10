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
  }
  await ctx.close();
}
ok(!errs.length, '沒有 JavaScript 錯誤' + (errs.length ? '：' + errs.join(' / ') : ''));
await br.close();
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
