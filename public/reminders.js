'use strict';
/* v1.20.0 重要日期提醒（rules.md §13）
   - 對客戶名片（或自己輸入的對象）設定生日、結婚紀念日、自訂提醒；國曆或農曆；每年重複或只提醒一次；提前 N 天通知
   - 個人的資料：只有自己看得到（伺服器 /api/reminders 只回傳自己的），任何角色都可以用
   - Google 行事曆：私密的 iCal 訂閱網址（/api/cal/<權杖>.ics），也可以單筆「加入 Google 行事曆」
   - 日期計算、行事曆格式共用 remind-core.js（伺服器產生訂閱內容也用同一份） */
const RC=window.RemindCore;
const RM_ADV=[[0,'當天'],[1,'1 天前'],[3,'3 天前'],[7,'7 天前'],[14,'14 天前'],[30,'30 天前']];
const RM_WD='日一二三四五六';
let rmData=[], rmLoaded=false, rmFeed=null;
const rmToday=()=>RC.ymd(Date.now()-new Date().getTimezoneOffset()*60000);
const rmCard=r=>r.card_id?cards.find(c=>c.id===r.card_id):null;
const rmPhone=c=>c?(c.mobile||c.tel||''):'';
// 清單的一列：名片還在就用名片目前的姓名、公司、電話、LINE
function rmRow(r,today){
  const c=rmCard(r), x={...r,person:c?(c.name||c.ename||r.person):r.person,company:c?(c.company||r.company):r.company,phone:rmPhone(c),line:c?c.line||'':''};
  const o=RC.nextOccurrence(x,today);
  x.next=o?o.date:''; x.n=o?o.n:0; x.left=o?RC.diffDays(today,o.date):99999;
  x.due=!!o&&x.left<=x.advance; x.gone=!!r.card_id&&!c;
  return x;
}
const rmRows=()=>{ const t=rmToday(); return rmData.map(r=>rmRow(r,t)); };
const rmLeftTxt=r=>!r.next?'已過':r.left===0?'今天':r.left===1?'明天':r.left+' 天後';
const rmNextTxt=r=>r.next?`${r.next.replace(/-/g,'/')}（${RM_WD[new Date(RC.parse(r.next)).getUTCDay()]}）`:'—';
const rmWhat=r=>r.kind==='custom'?r.title:RC.KINDS[r.kind].name;
const rmNth=r=>!r.year||!r.next?'':r.kind==='birthday'?r.n+' 歲':r.kind==='anniversary'?r.n+' 週年':r.repeat==='once'?'':'第 '+r.n+' 年';
const rmAdvTxt=n=>(RM_ADV.find(a=>a[0]===n)||[0,n+' 天前'])[1];
function rmGreeting(r){
  const who=r.person||'';
  if(r.kind==='birthday') return `${who} 生日快樂！祝您身體健康、萬事如意 🎂`;
  if(r.kind==='anniversary') return `${who} 結婚${r.n>0?' '+r.n+' 週年':''}紀念日快樂！祝鶼鰈情深、幸福美滿 💍`;
  return `${who} 您好，${r.title}`;
}
// LINE：開啟 LINE 選擇好友傳送祝福（手機開啟 LINE App；電腦開啟 LINE 網頁或桌面版）
const rmLineUrl=r=>'https://line.me/R/share?text='+encodeURIComponent(rmGreeting(r));
// soon＝近期提醒卡片（文字按鈕）；清單用小圖示按鈕，刪除在編輯畫面
function rmActs(r,soon){
  const g=RC.googleLink(r,rmToday());
  return `${soon?'':`<button class="btn sm" data-rmedit="${esc(r.id)}">編輯</button> `}<a class="btn sm" href="${esc(rmLineUrl(r))}" target="_blank" rel="noopener" title="開啟 LINE，選擇好友傳送祝福">💬${soon?' LINE':''}</a>`
    +(g?` <a class="btn sm" href="${esc(g)}" target="_blank" rel="noopener" title="加入 Google 行事曆${r.lunar?'（農曆只加下一次）':'（每年重複）'}">📅${soon?' Google':''}</a>`:'');
}
const rmLV=ListView($('#rmList'),{id:'reminders',title:'重要日期提醒',sort:{k:'left',dir:1},pageSize:50,mobileView:'cards',
  empty:'還沒有提醒。按「＋ 新增提醒」，或在客戶名片展示中按「🔔 設定提醒」。',
  cols:[{k:'left',label:'剩餘',nw:1,val:rmLeftTxt,html:r=>`<span class="${r.due?'rm-due':''}">${rmLeftTxt(r)}</span>`,sort:r=>String(r.left).padStart(6,'0')},
    {k:'next',label:'下一次',nw:1,val:rmNextTxt,sort:r=>r.next||'9999'},
    {k:'person',label:'對象',lock:1,nw:1,html:r=>`<b>${esc(r.person)}</b>${r.gone?' <span class="muted">（名片已刪除）</span>':''}`},
    {k:'company',label:'公司',m:1},
    {k:'kind',label:'事項',nw:1,val:r=>rmWhat(r),html:r=>`${RC.KINDS[r.kind].icon} ${esc(rmWhat(r))}`},
    {k:'date',label:'日期',nw:1,val:r=>RC.dateLabel(r),sort:r=>(r.lunar?'1':'0')+String(r.month).padStart(2,'0')+String(r.day).padStart(2,'0')},
    {k:'nth',label:'歲數／週年',nw:1,m:1,val:rmNth,sort:r=>String(r.n).padStart(4,'0')},
    {k:'advance',label:'提前通知',nw:1,val:r=>rmAdvTxt(r.advance),sort:r=>String(r.advance).padStart(3,'0')},
    {k:'repeat',label:'重複',nw:1,hide:1,val:r=>r.repeat==='once'?'只提醒一次':'每年'},
    {k:'phone',label:'電話',hide:1},
    {k:'line',label:'LINE',hide:1},
    {k:'note',label:'備註',hide:1},
    {k:'updated_at',label:'修改時間',hide:1,val:r=>fmtTime(r.updated_at),sort:r=>r.updated_at}],
  actions:r=>rmActs(r,false),
  onRow:r=>rmEdit(r.id)});

async function rmLoad(){
  try{ rmData=(await api('reminders')).reminders; rmLoaded=true; }catch(e){ return; }
  rmBadge(); if(curTab==='remind') rmRender();
}
// 左側選單的數字：已進入提前通知期間（含當天）的提醒
function rmBadge(){ const n=rmRows().filter(r=>r.due).length, b=$('#remindBadge'); b.textContent=n; b.classList.toggle('hidden',!n); b.title=n?`${n} 個重要日期快到了`:''; }
function rmRender(reset){
  const rows=rmRows(), q=fuzzyTokens($('#rmFind').value), k=$('#rmKind').value, rg=$('#rmRange').value;
  const list=rows.filter(r=>(!k||r.kind===k)&&(!rg||(r.next&&r.left<=+rg))&&(!q.length||q.every(t=>fzNorm([r.person,r.company,rmWhat(r),r.note,r.line,r.phone].join(' ')).includes(t))));
  $('#rmStat').textContent=`共 ${rmData.length} 個提醒`;
  rmLV.set(list,reset);
  const soon=rows.filter(r=>r.due).sort((a,b)=>a.left-b.left);
  $('#rmSoon').innerHTML=`<h3 style="margin:0 0 8px">🔔 近期提醒 <span class="muted" style="font-size:calc(13px*var(--fs));font-weight:400">（依各提醒的「提前通知」天數）</span></h3>`+(soon.length
    ?`<div class="rm-soon">${soon.map(r=>`<div class="rm-item ${r.left===0?'today':''}"><div><b class="rm-due">${esc(rmLeftTxt(r))}</b> <span class="muted">${esc(rmNextTxt(r))}</span><br>
      ${RC.KINDS[r.kind].icon} <b>${esc(r.person)}</b> ${esc(rmWhat(r))}${rmNth(r)?`（${esc(rmNth(r))}）`:''}${r.company?`<br><span class="muted">${esc(r.company)}</span>`:''}</div>
      <div class="rm-acts">${r.phone?`<a class="btn sm" href="tel:${esc(r.phone.replace(/[^\d+#]/g,''))}">📞</a> `:''}${rmActs(r,true)}</div></div>`).join('')}</div>`
    :'<p class="muted" style="margin:0">最近沒有需要注意的日期。</p>');
  rmBadge();
}
$('#rmFind').addEventListener('input',()=>{ clearTimeout(rmRender._t); rmRender._t=setTimeout(()=>rmRender(true),150); });
$('#rmKind').addEventListener('change',()=>rmRender(true));
$('#rmRange').addEventListener('change',()=>rmRender(true));
$('#rmNew').onclick=()=>rmEdit(null);
$('#rmCal').onclick=()=>rmCalendar();
$('#rmList').addEventListener('click',e=>{
  if(e.target.closest('a')){ e.stopPropagation(); return; }
  const ed=e.target.closest('[data-rmedit]'); if(ed){ e.stopPropagation(); rmEdit(ed.dataset.rmedit); return; }
});
TAB_HOOKS.remind={ async enter(){ rmRender(); await rmLoad(); } };
function rmInit(){ rmLoad(); setInterval(()=>{ if(document.visibilityState==='visible') rmBadge(); },3600e3); }

/* ---------- 新增／編輯提醒 ---------- */
// preset：{card_id} 從名片展示進來時預先選好對象
function rmEdit(id,preset){
  const cur=id?rmData.find(x=>x.id===id):null; if(id&&!cur){ alertBox('找不到這個提醒（可能已被刪除）'); return; }
  const r={kind:'birthday',month:new Date().getMonth()+1,day:1,year:0,lunar:0,repeat:'yearly',advance:3,note:'',title:'',card_id:'',person:'',company:'',...cur,...preset};
  let card=r.card_id?cards.find(c=>c.id===r.card_id):null;
  if(card){ r.person=card.name||card.ename||r.person; r.company=card.company||r.company; }
  const m=openModal(`<h2>${cur?'編輯提醒':'新增提醒'}</h2><div class="body rm-form">
    <div class="field"><label>對象（客戶名片）</label><div id="rmWho"></div></div>
    <div class="rm-g2"><div class="field"><label for="rmKindIn">提醒事項</label><select id="rmKindIn">${Object.entries(RC.KINDS).map(([k,v])=>`<option value="${k}" ${r.kind===k?'selected':''}>${v.icon} ${v.name}</option>`).join('')}</select></div>
      <div class="field" id="rmTitleF"><label for="rmTitle">事項名稱</label><input id="rmTitle" maxlength="60" value="${esc(r.title)}" placeholder="例如：合約續約、公司週年慶、拜訪"></div></div>
    <div class="field"><label>日期</label><div class="rm-date">
      <span class="lv-seg" role="group"><button type="button" data-cal="0">國曆</button><button type="button" data-cal="1">農曆</button></span>
      <select id="rmMonth" aria-label="月"></select><select id="rmDay" aria-label="日"></select>
      <input id="rmYear" type="number" min="1900" max="2100" inputmode="numeric" value="${r.year||''}" style="width:150px"></div>
      <div class="muted rm-hint" id="rmYearHint"></div></div>
    <div class="rm-g2"><div class="field"><label for="rmRepeat">重複</label><select id="rmRepeat"><option value="yearly">每年</option><option value="once" ${r.repeat==='once'?'selected':''}>只提醒一次（需填年份）</option></select></div>
      <div class="field"><label for="rmAdv">提前通知</label><select id="rmAdv">${RM_ADV.map(([n,t])=>`<option value="${n}" ${r.advance===n?'selected':''}>${t}</option>`).join('')}${RM_ADV.some(a=>a[0]===r.advance)?'':`<option value="${r.advance}" selected>${r.advance} 天前</option>`}</select></div></div>
    <div class="field"><label for="rmNote">備註</label><textarea id="rmNote" rows="2" maxlength="1000" placeholder="例如：喜歡的禮物、上次送了什麼">${esc(r.note)}</textarea></div>
    <div class="rm-prev" id="rmPrev"></div>
    <div class="err" id="rmErr"></div></div>
    <div class="foot">${cur?'<button class="btn danger" data-del style="margin-right:auto">刪除</button>':''}<button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  const $m=s=>m.querySelector(s);
  if(cur) $m('[data-del]').onclick=()=>confirmBox(`確定刪除「${r.person} ${rmWhat(r)}」的提醒？\n（已訂閱的行事曆下次更新時也會移除）`,()=>busy(null,async()=>{
    await api('reminders/'+encodeURIComponent(cur.id),{method:'DELETE'}); rmData=rmData.filter(x=>x.id!==cur.id); m.remove(); toast('已刪除'); rmRender(); }));
  // 對象：搜尋客戶名片（輸入後列出最多 8 筆，不做上千個選項的下拉選單，rules.md §5-5）；或自己輸入姓名
  function who(){
    const box=$m('#rmWho');
    if(card){ box.innerHTML=`<div class="rm-chip"><span>📇 <b>${esc(card.name||card.ename||'')}</b> ${esc(card.title||'')} <span class="muted">${esc(card.company||'')}</span>${card.line?` <span class="muted">· LINE ${esc(card.line)}</span>`:''}</span>
      <button type="button" class="btn sm" data-chg>更換</button></div>`; $m('[data-chg]').onclick=()=>{ card=null; r.card_id=''; who(); $m('#rmFindCard').focus(); }; return; }
    box.innerHTML=`<input type="search" id="rmFindCard" placeholder="輸入姓名、公司、手機或 LINE 搜尋客戶名片" autocomplete="off"><div class="rm-pick" id="rmPick"></div>
      <div class="rm-g2" style="margin-top:6px"><input id="rmPerson" maxlength="100" placeholder="或直接輸入對象姓名（不在名片裡的人）" value="${esc(r.card_id?'':r.person)}"><input id="rmCompany" maxlength="200" placeholder="公司（可空白）" value="${esc(r.card_id?'':r.company)}"></div>`;
    const inp=$m('#rmFindCard');
    inp.oninput=()=>{ const q=fuzzyTokens(inp.value);
      const hits=q.length?cards.filter(c=>q.every(t=>fzNorm([c.name,c.ename,c.company,c.abbr,c.mobile,c.tel,c.line,c.email].join(' ')).includes(t))).slice(0,8):[];
      $m('#rmPick').innerHTML=hits.map(c=>`<button type="button" data-pick="${esc(c.id)}"><b>${esc(c.name||c.ename||'(未填姓名)')}</b> ${esc(c.title||'')} <span class="muted">${esc(c.company||'')}${c.line?' · LINE '+esc(c.line):''}</span></button>`).join('')
        +(q.length&&!hits.length?'<div class="muted" style="padding:6px">找不到符合的名片，可在下方直接輸入姓名</div>':''); };
    $m('#rmPick').onclick=e=>{ const b=e.target.closest('[data-pick]'); if(!b) return; card=cards.find(c=>c.id===b.dataset.pick); r.card_id=card.id; who(); prev(); };
  }
  let lunar=r.lunar?1:0;
  function dates(){
    m.querySelectorAll('[data-cal]').forEach(b=>b.classList.toggle('on',+b.dataset.cal===lunar));
    const mo=+$m('#rmMonth').value||r.month, dy=+$m('#rmDay').value||r.day;
    $m('#rmMonth').innerHTML=Array.from({length:12},(_,i)=>`<option value="${i+1}" ${i+1===mo?'selected':''}>${lunar?RC.lunarLabel(i+1,1).replace(/初一$/,''):(i+1)+' 月'}</option>`).join('');
    const max=lunar?30:[31,29,31,30,31,30,31,31,30,31,30,31][mo-1];
    $m('#rmDay').innerHTML=Array.from({length:max},(_,i)=>`<option value="${i+1}" ${i+1===Math.min(dy,max)?'selected':''}>${lunar?RC.lunarLabel(1,i+1).slice(2):(i+1)+' 日'}</option>`).join('');
  }
  function kindUi(){
    const k=$m('#rmKindIn').value;
    $m('#rmTitleF').classList.toggle('hidden',k!=='custom');
    const y=$m('#rmYear');
    y.placeholder=k==='birthday'?'出生年（可空白）':k==='anniversary'?'結婚年（可空白）':'年份（可空白）';
    $m('#rmYearHint').textContent=(k==='birthday'?'填出生年會顯示幾歲生日':k==='anniversary'?'填結婚年會顯示結婚幾週年':'只提醒一次時要填年份')+(lunar?'；農曆每年對應的國曆日期不同，系統會自動換算':'');
  }
  function read(){
    return {card_id:card?card.id:'',person:card?(card.name||card.ename||''):($m('#rmPerson')?.value||'').trim(),company:card?(card.company||''):($m('#rmCompany')?.value||'').trim(),
      kind:$m('#rmKindIn').value,title:$m('#rmTitle').value.trim(),month:+$m('#rmMonth').value,day:+$m('#rmDay').value,year:+$m('#rmYear').value||0,lunar,
      repeat:$m('#rmRepeat').value,advance:+$m('#rmAdv').value,note:$m('#rmNote').value.trim()};
  }
  function prev(){
    const d=read(), e=RC.validate({...d,person:d.person||'x'});
    if(e){ $m('#rmPrev').innerHTML=`<span class="muted">${esc(e)}</span>`; return; }
    const x=rmRow({...d,id:''},rmToday());
    $m('#rmPrev').innerHTML=x.next?`下一次：<b>${esc(rmNextTxt(x))}</b>，${esc(rmLeftTxt(x))}${rmNth(x)?`（${esc(rmNth(x))}）`:''}${d.lunar?`<br><span class="muted">農曆 ${esc(RC.lunarLabel(d.month,d.day))}</span>`:''}`
      :'<span class="muted">這個日期已經過了（只提醒一次）</span>';
  }
  who(); dates(); kindUi(); prev();
  m.querySelectorAll('[data-cal]').forEach(b=>b.onclick=()=>{ lunar=+b.dataset.cal; dates(); kindUi(); prev(); });
  $m('#rmMonth').onchange=()=>{ dates(); prev(); };
  ['#rmDay','#rmYear','#rmRepeat','#rmAdv','#rmTitle'].forEach(s=>$m(s).addEventListener('input',prev));
  $m('#rmKindIn').onchange=()=>{ kindUi(); prev(); };
  m.addEventListener('input',e=>{ if(e.target.id==='rmPerson') prev(); });
  $m('[data-n]').onclick=()=>m.remove();
  $m('[data-y]').onclick=()=>busy($m('[data-y]'),async()=>{
    const d=read(), err=RC.validate(d); if(err){ $m('#rmErr').textContent=err; return; }
    try{
      const res=cur?await api('reminders/'+encodeURIComponent(cur.id),{method:'PUT',body:{...d,_v:cur.updated_at}}):await api('reminders',{method:'POST',body:d});
      rmData=rmData.filter(x=>x.id!==res.reminder.id).concat(res.reminder);
    }catch(e){ if(e.status===409||e.status===404) rmLoad(); throw e; }
    m.remove(); toast(cur?'已儲存':'已新增提醒'); rmRender();
  });
}
// 名片展示的「🔔 設定提醒」
function rmForCard(cardId){ switchTab('remind'); rmEdit(null,{card_id:cardId}); }

/* ---------- Google 行事曆（iCal 訂閱）---------- */
async function rmCalendar(){
  if(!rmFeed) rmFeed=(await api('reminders/feed')).feed;
  const m=openModal('<div class="rm-cal"></div>',1), box=m.querySelector('.rm-cal');
  const draw=()=>{
    const url=location.origin+rmFeed.path, webcal=url.replace(/^https?:/,'webcal:');
    box.innerHTML=`<h2>📅 同步到 Google 行事曆</h2><div class="body">
      <p>用下面這個<b>你自己專屬的訂閱網址</b>，在 Google 行事曆「以網址新增」一次，之後新增、修改、刪除的提醒都會自動同步過去（Google 約每數小時到一天更新一次）。</p>
      <div class="rm-url"><input id="rmUrl" readonly value="${esc(url)}"><button class="btn" data-copy>複製</button></div>
      <div class="toolbar" style="margin:10px 0"><a class="btn pri" id="rmGcal" href="${esc('https://calendar.google.com/calendar/r?cid='+encodeURIComponent(webcal))}" target="_blank" rel="noopener">在 Google 行事曆開啟</a>
        <a class="btn" href="${esc(webcal)}" title="iPhone／Mac 行事曆、Outlook">Apple／Outlook 訂閱</a></div>
      <ol class="rm-steps"><li>按「在 Google 行事曆開啟」，確認新增「名片 CRM 重要日期」。如果畫面沒有反應：電腦版 Google 行事曆左側「其他日曆」旁的 <b>＋</b> →「<b>以網址新增</b>」→ 貼上網址 →「新增日曆」。</li>
        <li>手機的 Google 行事曆 App 會自動出現（同一個 Google 帳號）。</li>
        <li><b>通知</b>：Google 不會套用訂閱日曆裡的提醒設定，所以系統在「提前通知」那天另外放一個「⏰ N 天後⋯」的事件，在行事曆上一定看得到；想要手機跳通知，可在 Google 行事曆把這個日曆的「全天活動通知」打開。Apple 行事曆、Outlook 會照每個提醒的提前通知天數跳通知。</li></ol>
      <p class="muted">⚠ 這個網址不用登入就能看到你的提醒，請不要分享給別人。不小心外流時按「重設網址」，舊網址立即失效（要在 Google 行事曆重新訂閱）。${rmFeed.last_fetch?`<br>行事曆最後一次來抓資料：${esc(fmtTime(rmFeed.last_fetch))}`:'<br>還沒有行事曆來抓過資料。'}</p></div>
      <div class="foot"><button class="btn danger" data-reset style="margin-right:auto">重設網址</button><button class="btn pri" data-x>關閉</button></div>`;
    box.querySelector('[data-copy]').onclick=async()=>{ const i=box.querySelector('#rmUrl'); i.select(); try{ await navigator.clipboard.writeText(i.value); }catch(e){ document.execCommand('copy'); } toast('已複製訂閱網址'); };
    box.querySelector('[data-x]').onclick=()=>m.remove();
    box.querySelector('[data-reset]').onclick=()=>confirmBox('重設後舊的訂閱網址立即失效，已經訂閱的 Google 行事曆要用新網址重新訂閱。確定重設？',
      ()=>busy(null,async()=>{ rmFeed=(await api('reminders/feed/reset',{method:'POST',body:{}})).feed; draw(); toast('已重設訂閱網址'); }),'確定重設');
  };
  draw();
}
