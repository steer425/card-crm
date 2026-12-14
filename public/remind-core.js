'use strict';
/* v1.20.0 重要日期提醒：日期計算與行事曆格式（瀏覽器與伺服器共用，rules.md §13）
   - 瀏覽器：一般 <script> 載入，使用 window.RemindCore
   - 伺服器（lib/reminders.js）、測試：import 這個檔案後使用 globalThis.RemindCore
   - 日期一律用 'YYYY-MM-DD' 字串（不含時區）；農曆用內建表（1900～2100，由 tools/gen-lunar-table.mjs 產生），不依賴瀏覽器的農曆支援 */
(function(){
const LUNAR='5b4a1e1d48313a942659295c192c2e2a6c2255591815a82b2d64205d48951d48286c959d2c9430292c2452ad590ab42c15ac212da4d636a4297649df3a483234942669359b29582e0ad82356d5171b502b3aa4207a48963a482834999d14ac2f295c244ad9592d682c1b50223b24d71d24295a4dde2a4c3114ac26296d9a2ab42d15a8236d55182e902b2d24206a4c952a542854b5dc14d82f2ab42456a95a36c82c3690227524d735282a2a561e2a5c301558262ad59b2b542d1b48233a95183a942b192820325cd42a6c275569dd15a82f2da4245d495a2d482d2c9421592d16292c2952ae1e0ab43015b4252da59b36a42e36482374951834942b6936a02958320ad82716d5dc1b542f3aa4247a495a3a482d3498222958d6295c28535a1e0d68311b54253b255b1d242e1a4c2354ad1714ac2a296c1f55689515a8276d55dc2e90302d24256a4d592a542c14b42129b5162ad42856aa5e17483136942675299b39282e32542354b91815582a2ad41f56c8951b48283a959c3c942f192825325d5912ac2b156c202b58d62da4295d4ade2d48312c9426692d9b292c2d12ac22156d5716b42a2da81f6d48953648287495dd34942f29542452b55912d82c16d42036a8d63b24297a4a1f3a483134982629599b295c2d1358221b55171d542a1d24203a4cd41a4c2754addc14ac2f296c2355695915a82c2d94215d29162d24296a561e2a543114b4252ab59a2ad42d16a8232e951736942a3528207254d53258276539dc15582f2ad42456c9591b482c3a94213929171a2c28325e1d12ac30156c252b599a2da82d1d48235c95182d142a2a2c1f526c9412ac27';
const LY0=1900, LY1=2100, DAY=864e5;
const pad=n=>String(n).padStart(2,'0');
const ymd=t=>{ const d=new Date(t); return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate()); };
const parse=s=>{ const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s||'')); return m?Date.UTC(+m[1],+m[2]-1,+m[3]):NaN; };
const addDays=(s,n)=>ymd(parse(s)+n*DAY);
const diffDays=(a,b)=>Math.round((parse(b)-parse(a))/DAY);
const isLeapYear=y=>(y%4===0&&y%100!==0)||y%400===0;
const monthDays=(y,m)=>new Date(Date.UTC(y,m,0)).getUTCDate();
// 某個農曆年：正月初一（UTC 毫秒）、閏月（0＝無）、各月天數（依順序，含閏月）
function lunarYear(y){
  if(y<LY0||y>LY1) return null;
  const v=parseInt(LUNAR.substr((y-LY0)*6,6),16), leap=(v>>6)&15, n=leap?13:12, lens=[];
  for(let i=0;i<n;i++) lens.push((v>>(10+i))&1?30:29);
  return {ny:Date.UTC(y,0,1)+(v&63)*DAY,leap,lens};
}
// 農曆 → 國曆。閏月出生的視為同一個月（一般習慣）；該月只有 29 天時，三十日改用廿九
function lunarToSolar(y,m,d){
  const L=lunarYear(y); if(!L||m<1||m>12||d<1||d>30) return '';
  let idx=m-1; if(L.leap&&m>L.leap) idx++;
  let t=L.ny; for(let i=0;i<idx;i++) t+=L.lens[i]*DAY;
  return ymd(t+(Math.min(d,L.lens[idx])-1)*DAY);
}
// 國曆 → 農曆 {y,m,d,leap}
function solarToLunar(s){
  const t=parse(s); if(isNaN(t)) return null;
  let y=new Date(t).getUTCFullYear(), L=lunarYear(y);
  if(!L) return null;
  if(t<L.ny){ y--; L=lunarYear(y); if(!L) return null; }
  let off=Math.round((t-L.ny)/DAY), i=0;
  while(i<L.lens.length&&off>=L.lens[i]){ off-=L.lens[i]; i++; }
  let m=i+1, leap=false;
  if(L.leap){ if(i===L.leap){ m=L.leap; leap=true; } else if(i>L.leap) m=i; }
  return {y,m,d:off+1,leap};
}
const LM=['正','二','三','四','五','六','七','八','九','十','冬','臘'];
const LD=d=>d<=10?'初'+'一二三四五六七八九十'[d-1]:d<20?'十'+'一二三四五六七八九'[d-11]:d===20?'二十':d<30?'廿'+'一二三四五六七八九'[d-21]:'三十';
const lunarLabel=(m,d,leap)=>(leap?'閏':'')+LM[m-1]+'月'+LD(d);

const KINDS={birthday:{icon:'🎂',name:'生日'},anniversary:{icon:'💍',name:'結婚紀念日'},custom:{icon:'📌',name:'自訂'}};
// 提醒日期的文字：國曆 12/20、農曆 冬月初六；有年份時加上年份
function dateLabel(r){
  const md=r.lunar?'農曆 '+lunarLabel(r.month,r.day,false):r.month+'/'+r.day;
  return r.year?(r.lunar?r.year+' 年 '+md:r.year+'/'+r.month+'/'+r.day):md;
}
// 在 [from, to] 之間的每一次（含）。n＝第幾年（生日＝歲數、紀念日＝週年），沒填年份時為 0
function occurrences(r,from,to){
  const out=[], y0=+from.slice(0,4)-1, y1=+to.slice(0,4);
  for(let y=y0;y<=y1;y++){
    if(r.repeat==='once'&&y!==r.year) continue;
    if(r.year&&y<r.year) continue;
    let date;
    if(r.lunar) date=lunarToSolar(y,r.month,r.day);
    else { const d=r.month===2&&r.day===29&&!isLeapYear(y)?28:Math.min(r.day,monthDays(y,r.month)); date=y+'-'+pad(r.month)+'-'+pad(d); }
    if(!date||date<from||date>to) continue;
    out.push({date,n:r.year?y-r.year:0});
  }
  return out;
}
const nextOccurrence=(r,today)=>occurrences(r,today,addDays(today,800))[0]||null;
function summary(r,n){
  const who=r.person||'（未指定對象）';
  if(r.kind==='birthday') return '🎂 '+who+' '+(n>0?n+' 歲':'')+'生日';
  if(r.kind==='anniversary') return '💍 '+who+(n>0?' 結婚 '+n+' 週年':' 結婚紀念日');
  return '📌 '+who+'：'+(r.title||'重要日期')+(n>0&&r.repeat!=='once'?'（第 '+n+' 年）':'');
}
function details(r){
  return [r.company&&'公司：'+r.company, r.phone&&'電話：'+r.phone, r.line&&'LINE：'+r.line,
    '日期：'+dateLabel(r)+(r.lunar?'（農曆，每年國曆日期不同）':''), r.note&&'備註：'+r.note].filter(Boolean).join('\n');
}
// ---- iCalendar（.ics）----
const icsText=s=>String(s||'').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n');
// 每行最多 75 位元組（UTF-8），超過時折行（下一行開頭一個空白）
function fold(line){
  const enc=new TextEncoder(); if(enc.encode(line).length<=75) return line;
  const out=[]; let cur='', bytes=0;
  for(const ch of line){ const b=enc.encode(ch).length; if(bytes+b>(out.length?74:75)){ out.push(cur); cur=''; bytes=0; } cur+=ch; bytes+=b; }
  out.push(cur); return out.join('\r\n ');
}
const icsDate=s=>s.replace(/-/g,'');
// 提醒（VALARM）：當天早上 9 點；提前 N 天時為 N 天前早上 9 點（全天事件從 0 點起算）
const trigger=n=>n>0?'-PT'+(n*24-9)+'H':'PT9H';
/* 產生行事曆內容。Google 行事曆訂閱時不會套用 VALARM，所以「提前通知」另外產生一個「⏰ N 天後」的事件，
   保證在 Google 行事曆上看得到；Apple 行事曆、Outlook 會照 VALARM 跳通知。
   每次都重新產生「去年 1 月 1 日～三年後」的每一次（不用 RRULE），農曆、2/29、歲數才會正確。 */
function buildIcs(list,opt={}){
  const today=opt.today||ymd(Date.now()+8*3600e3), from=(+today.slice(0,4)-1)+'-01-01', to=addDays(today,365*3);
  const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+/,'');
  const L=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//card-crm//reminders//ZH-TW','CALSCALE:GREGORIAN','METHOD:PUBLISH',
    'X-WR-CALNAME:'+icsText(opt.name||'名片 CRM 重要日期'),'X-WR-TIMEZONE:Asia/Taipei','REFRESH-INTERVAL;VALUE=DURATION:PT6H','X-PUBLISHED-TTL:PT6H'];
  const ev=(uid,date,sum,desc,alarm)=>{
    L.push('BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+stamp,'DTSTART;VALUE=DATE:'+icsDate(date),'DTEND;VALUE=DATE:'+icsDate(addDays(date,1)),
      'SUMMARY:'+icsText(sum),'DESCRIPTION:'+icsText(desc),'TRANSP:TRANSPARENT');
    if(alarm!=null) L.push('BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:'+icsText(sum),'TRIGGER:'+trigger(alarm),'END:VALARM');
    L.push('END:VEVENT');
  };
  for(const r of list){
    const adv=Math.max(0,Math.min(60,r.advance|0));
    for(const o of occurrences(r,from,to)){
      const sum=summary(r,o.n), desc=details(r);
      ev(r.id+'-'+o.date+'@card-crm',o.date,sum,desc,adv);
      if(adv>0){ const pre=addDays(o.date,-adv); if(pre>=from) ev(r.id+'-'+o.date+'-pre@card-crm',pre,'⏰ '+adv+' 天後（'+(+o.date.slice(5,7))+'/'+(+o.date.slice(8))+'）'+sum,desc,null); }
    }
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n')+'\r\n';
}
// 「加入 Google 行事曆」連結：國曆每年重複的用 RRULE；農曆或單次的只加下一次（農曆每年國曆日期不同）
function googleLink(r,today){
  const o=nextOccurrence(r,today); if(!o) return '';
  const q=new URLSearchParams({action:'TEMPLATE',text:summary(r,r.repeat==='once'?o.n:0),
    dates:icsDate(o.date)+'/'+icsDate(addDays(o.date,1)),details:details(r)});
  if(!r.lunar&&r.repeat!=='once') q.set('recur','RRULE:FREQ=YEARLY'+(r.month===2&&r.day===29?';BYMONTH=2;BYMONTHDAY=-1':''));
  return 'https://calendar.google.com/calendar/render?'+q.toString();
}
// 檢查輸入（伺服器與畫面共用）
function validate(r){
  if(!KINDS[r.kind]) return '請選擇提醒事項';
  if(r.kind==='custom'&&!r.title) return '自訂提醒請輸入事項名稱';
  if(!r.person) return '請指定對象（從客戶名片選擇或輸入姓名）';
  if(!(r.month>=1&&r.month<=12)) return '請輸入月份（1～12）';
  if(r.lunar){ if(!(r.day>=1&&r.day<=30)) return '農曆日期請輸入 1～30'; }
  else if(!(r.day>=1&&r.day<=monthDays(2000,r.month))) return r.month+' 月沒有 '+r.day+' 日';
  if(r.year&&(r.year<1900||r.year>2100)) return '年份請輸入 1900～2100（不知道可以留空）';
  if(!r.lunar&&r.year&&r.month===2&&r.day===29&&!isLeapYear(r.year)) return r.year+' 年沒有 2/29';
  if(r.repeat==='once'&&!r.year) return '只提醒一次的請填年份';
  if(!(r.advance>=0&&r.advance<=60)) return '提前通知請輸入 0～60 天';
  return '';
}
const api={LUNAR_RANGE:[LY0,LY1],KINDS,ymd,parse,addDays,diffDays,lunarToSolar,solarToLunar,lunarLabel,dateLabel,occurrences,nextOccurrence,summary,details,buildIcs,googleLink,validate,fold};
(typeof globalThis!=='undefined'?globalThis:self).RemindCore=api;
})();
