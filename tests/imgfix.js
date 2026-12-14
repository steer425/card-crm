// 名片影像自動處理測試（rules.md §12）：改到 public/imgfix.js 時執行 `npm run test:img`（需先 `npm run dev`，需要 Playwright）。
// 用瀏覽器畫出合成的「名片照片」（平放、歪斜、斜拍透視、上下顛倒、橫躺、白底白名片、直式名片、只有中文、已裁好的圖），
// 跑 ImgFix.process，檢查：有沒有裁切、裁切後長寬比、名片左上角的紅色標記是否回到左上角（＝方向正確）。
// 判斷方向會從 jsdelivr 下載 Tesseract；沒有網路時可設 TESS_DIR=<含 tesseract.js、tesseract.js-core、@tesseract.js-data/eng 的 node_modules> 改用本機檔案。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8788';
const TESS_DIR = process.env.TESS_DIR;
const OUT = process.env.OUT;   // 設定時把結果圖存到這個資料夾，方便人工檢查

// [名稱, 背景, CSS 變形, 種類(0 橫式中英／1 直式／2 只有中文／3 已裁好), 預期長寬比（寬/高）, 是否應裁切]
const CASES = [
  ['平放', '#333', 'rotateZ(0deg)', 0, 1.73, true],
  ['歪斜 8°', '#3a3a3a', 'rotateZ(8deg)', 0, 1.73, true],
  ['斜拍透視（木紋桌面）', 'repeating-linear-gradient(80deg,#a0703c 0 7px,#8a5d30 7px 15px,#b07a45 15px 22px)', 'rotateX(28deg) rotateZ(-6deg)', 0, 1.73, true],
  ['上下顛倒', '#777', 'rotateZ(183deg)', 0, 1.73, true],
  ['上下顛倒＋透視', '#2b3a4a', 'rotateX(-22deg) rotateZ(176deg)', 0, 1.73, true],
  ['橫躺 90°', '#222', 'rotateZ(92deg)', 0, 1.73, true],
  ['橫躺 270°（淺色桌面）', '#d8d8d0', 'rotateZ(-88deg)', 0, 1.73, true],
  ['白名片放在淺色桌面', '#ececec', 'rotateZ(5deg) rotateX(15deg)', 0, 1.73, true],
  ['直式名片', '#444', 'rotateZ(3deg)', 1, 0.577, true],
  ['直式名片橫躺', '#444', 'rotateZ(-90deg)', 1, 0.577, true],
  ['只有中文、上下顛倒', '#555', 'rotateZ(180deg)', 2, 1.73, true],
  ['已裁好的掃描圖', '#fdfdfb', 'none', 3, 1200 / 900, false],
];

function cardHtml(kind) {
  const mark = '<div style="position:absolute;left:14px;top:14px;width:34px;height:34px;border-radius:50%;background:#e00000"></div>';
  if (kind === 2) return mark + `<div style="margin-left:46px;font-size:30px;font-weight:bold">台灣好物股份有限公司</div><div style="font-size:24px;margin-top:20px">王小明　業務經理</div>
    <div style="font-size:18px;margin-top:16px">電話 02-2345-6789　手機 0912-345-678</div><div style="font-size:16px;margin-top:8px">台北市信義區松仁路 100 號 8 樓</div>`;
  const gap = kind === 1 ? 40 : 16;
  return mark + `<div style="margin-left:46px;font-size:24px;font-weight:bold">台灣好物股份有限公司</div><div style="font-size:13px;color:#555">TAIWAN GOODS CO., LTD.</div>
    <div style="font-size:24px;margin-top:${gap}px">王小明 <span style="font-size:15px">Ming Wang</span></div><div style="font-size:15px">業務經理 Sales Manager</div>
    <div style="font-size:14px;margin-top:${gap}px;line-height:1.5">Tel: +886-2-2345-6789 ext. 123<br>Mobile: 0912-345-678<br>Email: ming.wang@taiwangoods.com.tw<br>www.taiwangoods.com.tw<br>台北市信義區松仁路 100 號 8 樓</div>`;
}

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail++; };
const br = await chromium.launch();
const ctx = await br.newContext();
if (TESS_DIR) {
  await ctx.route(/cdn\.jsdelivr\.net/, async route => {
    const u = new URL(route.request().url()); let m, f = null;
    if ((m = u.pathname.match(/^\/npm\/tesseract\.js@v?[\d.]+\/(.*)$/))) f = TESS_DIR + '/tesseract.js/' + m[1];
    else if ((m = u.pathname.match(/^\/npm\/tesseract\.js-core@v?[\d.]+\/(.*)$/))) f = TESS_DIR + '/tesseract.js-core/' + m[1];
    else if ((m = u.pathname.match(/^\/npm\/@tesseract\.js-data\/eng\/(.*)$/))) f = TESS_DIR + '/@tesseract.js-data/eng/' + m[1];
    if (!f || !fs.existsSync(f)) return route.abort();
    route.fulfill({ body: fs.readFileSync(f), headers: { 'access-control-allow-origin': '*', 'content-type': f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' } });
  });
}
const shot = await ctx.newPage();
await shot.setViewportSize({ width: 1200, height: 900 });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto(BASE + '/robots.txt');
await p.addScriptTag({ url: BASE + '/imgfix.js' });

for (const [name, bg, tf, kind, ratio, crop] of CASES) {
  const w = kind === 1 ? 300 : 520, h = kind === 1 ? 520 : 300;
  const card = kind === 3
    ? `<div style="position:relative;width:1200px;height:900px;background:#fdfdfb;padding:60px;box-sizing:border-box;font:30px sans-serif;color:#222">${cardHtml(0)}</div>`
    : `<div style="position:relative;width:${w}px;height:${h}px;background:#fdfdfb;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.35);padding:22px;box-sizing:border-box;font-family:'Noto Sans CJK TC','Noto Sans TC','Microsoft JhengHei',sans-serif;color:#222;transform:${tf}">${cardHtml(kind)}</div>`;
  await shot.setContent(`<html><body style="margin:0;width:1200px;height:900px;background:${bg};display:flex;align-items:center;justify-content:center;perspective:1100px">${card}</body></html>`);
  const png = (await shot.screenshot()).toString('base64');
  const r = await p.evaluate(async b64 => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const t0 = performance.now(), r = await ImgFix.process(img), c = r.canvas;
    // 紅色標記的位置（0~1）
    const g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data; let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) { const i = (y * c.width + x) * 4; if (d[i] > 170 && d[i + 1] < 90 && d[i + 2] < 90) { sx += x; sy += y; n++; } }
    return { w: c.width, h: c.height, cropped: !!r.method, deg: r.deg, scores: r.scores, mx: n ? sx / n / c.width : -1, my: n ? sy / n / c.height : -1, ms: Math.round(performance.now() - t0), url: c.toDataURL('image/jpeg', 0.8) };
  }, png);
  if (OUT) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(`${OUT}/${name}.jpg`, Buffer.from(r.url.split(',')[1], 'base64')); }
  const got = r.w / r.h;
  ok(r.cropped === crop && Math.abs(got - ratio) / ratio < 0.08 && r.mx >= 0 && r.mx < 0.4 && r.my < 0.4,
    `${name}：${crop ? '裁切' : '不裁切'}、長寬比 ${got.toFixed(2)}（應為 ${ratio.toFixed(2)}）、方向${r.mx >= 0 && r.mx < 0.4 && r.my < 0.4 ? '正確' : '錯誤'}（轉 ${r.deg}°，${r.ms} ms）`);
}
ok(!errs.length, '沒有 JavaScript 錯誤' + (errs.length ? '：' + errs.join(' / ') : ''));
await br.close();
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
