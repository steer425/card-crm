// 產生 public/remind-core.js 的農曆表（1900～2100）。用 Node 內建的 Intl 中國曆（ICU）推算，只在開發時執行：
//   node tools/gen-lunar-table.mjs
// 每個農曆年 6 個十六進位字元：bit0-5＝正月初一距離當年 1 月 1 日幾天、bit6-9＝閏幾月（0＝無）、bit10 起＝各月大小（1＝30 天，依月份順序，含閏月）
const f = new Intl.DateTimeFormat('en-u-ca-chinese', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
const years = new Map();
let cur = null;
for (let t = Date.UTC(1900, 0, 1); t < Date.UTC(2101, 2, 1); t += 864e5) {
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const y = +p.relatedYear, leap = /bis/.test(p.month), m = parseInt(p.month, 10), d = +p.day;
  if (d === 1) {
    if (m === 1 && !leap) { cur = { y, ny: t, months: [], leap: 0 }; years.set(y, cur); }
    if (cur) { if (leap) cur.leap = m; cur.months.push(0); }
  }
  if (cur && cur.months.length) cur.months[cur.months.length - 1] = d;
}
let out = '';
for (let y = 1900; y <= 2100; y++) {
  const c = years.get(y);
  const ny = Math.round((c.ny - Date.UTC(y, 0, 1)) / 864e5);
  if (ny > 63 || c.months.some(n => n !== 29 && n !== 30) || c.months.length !== (c.leap ? 13 : 12)) throw new Error('bad ' + y);
  let bits = 0; c.months.forEach((n, i) => { if (n === 30) bits |= 1 << i; });
  out += (ny | c.leap << 6 | bits << 10).toString(16).padStart(6, '0');
}
console.log(out);
