'use strict';
/* v1.23.0 客戶名片相關日期、公司專案管理（rules.md §16）
   - 相關日期：生日、結婚紀念日、特殊紀念日（自訂）；國曆或農曆；全公司共用，客戶名片維護人員或名片負責人維護
     「客戶相關日期」分頁列出全公司的日期（依下一次日期排序），可一鍵「加入我的提醒」（個人提醒才會同步到 Google 行事曆）
   - 專案管理：名稱、代號、起訖日期（沒有結束日期＝產品）、目前狀態（可自訂）、維護人員（群組／個人）、相關客戶名片
   - 名片展示（showcase.js）下方顯示這張名片的相關日期與相關專案（含專案目前狀態）
   依賴 app.js（api、esc、toast、alertBox、confirmBox、busy、openModal、ListView、cards、scope、canEdit、canEditCard…）、
   remind-core.js（RemindCore）、reminders.js（rmToday、rmLoad、rmData）、org.js（cardPeople、personName、orgLoadPeople）。 */
const PJ_KIND={birthday:'🎂 生日',anniversary:'💍 結婚紀念日',custom:'📌 特殊紀念日'};
let cdData=[], cdLoaded=false, pjData=null, pjStatuses=[], pjCan={}, pjGroups=null;
const cdToday=()=>window.RemindCore.ymd(Date.now()-new Date().getTimezoneOffset()*60000);
const cdCard=d=>cards.find(c=>c.id===d.card_id);
const cdWho=c=>c?(c.name||c.ename||'(未填姓名)'):'（名片已刪除）';
const cdWhat=d=>d.kind==='custom'?(d.title||'特殊紀念日'):PJ_KIND[d.kind].slice(2);
function cdRow(d,today){
  const RC=window.RemindCore, c=cdCard(d), o=RC.nextOccurrence({...d,lunar:d.lunar?1:0},today);
  return {...d,person:cdWho(c),company:c?c.company||'':'',next:o?o.date:'',n:o?o.n:0,left:o?RC.diffDays(today,o.date):99999};
}
const cdLeft=r=>!r.next?'已過':r.left===0?'今天':r.left===1?'明天':r.left+' 天後';
const cdDateTxt=d=>window.RemindCore.dateLabel({...d,lunar:d.lunar?1:0});
const cdNth=r=>!r.year||!r.next?'':r.kind==='birthday'?r.n+' 歲':r.kind==='anniversary'?r.n+' 週年':'第 '+r.n+' 年';
async function cdLoad(force){ if(cdLoaded&&!force) return cdData; try{ cdData=(await api('card-dates')).dates||[]; cdLoaded=true; }catch(e){ cdData=[]; } return cdData; }
async function pjLoad(force){
  if(pjData&&!force) return pjData;
  const r=await api('projects'); pjData=r.projects||[]; pjStatuses=r.statuses||[]; pjCan=r.can||{}; return pjData;
}
const pjSt=name=>pjStatuses.find(s=>s.name===name);
const pjChip=name=>{ if(!name) return '<span class="muted">（未設定）</span>'; const s=pjSt(name); return `<span class="st st-${esc(s?s.color:'gray')}">${esc(name)}</span>`; };
const pjPeriod=p=>`${p.start_date||'（未定）'} ～ ${p.end_date||'（長期）'}`;
const pjType=p=>p.end_date?'專案':'產品';

/* ---------- 相關日期：新增／編輯 ---------- */
function cdEdit(cardId,cur,after){
  const RC=window.RemindCore, c=cards.find(x=>x.id===cardId);
  const r={kind:'birthday',title:'',month:new Date().getMonth()+1,day:1,year:0,lunar:false,repeat:'yearly',note:'',...cur};
  let lunar=r.lunar?1:0;
  const m=openModal(`<h2>${cur?'編輯':'新增'}相關日期：${esc(cdWho(c))} <small class="muted">${esc(c&&c.company||'')}</small></h2><div class="body rm-form">
    <div class="rm-g2"><div class="field"><label for="cdKind">類別</label><select id="cdKind">${Object.entries(PJ_KIND).map(([k,v])=>`<option value="${k}" ${r.kind===k?'selected':''}>${v}</option>`).join('')}</select></div>
      <div class="field" id="cdTitleF"><label for="cdTitle">名稱</label><input id="cdTitle" maxlength="60" value="${esc(r.title)}" placeholder="例如：公司成立紀念日、子女生日、合約週年"></div></div>
    <div class="field"><label>日期</label><div class="rm-date"><span class="lv-seg" role="group"><button type="button" data-cal="0">國曆</button><button type="button" data-cal="1">農曆</button></span>
      <select id="cdMonth" aria-label="月"></select><select id="cdDay" aria-label="日"></select>
      <input id="cdYear" type="number" min="1900" max="2100" inputmode="numeric" value="${r.year||''}" placeholder="年份（可空白）" style="width:150px"></div></div>
    <div class="field"><label for="cdRepeat">重複</label><select id="cdRepeat"><option value="yearly">每年</option><option value="once" ${r.repeat==='once'?'selected':''}>只有一次（需填年份）</option></select></div>
    <div class="field"><label for="cdNote">備註</label><textarea id="cdNote" rows="2" maxlength="1000" placeholder="例如：喜歡的禮物、慣例">${esc(r.note)}</textarea></div>
    <div class="rm-prev" id="cdPrev"></div><div class="err" id="cdErr"></div></div>
    <div class="foot">${cur?'<button class="btn danger" data-del style="margin-right:auto">刪除</button>':''}<button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  const $m=s=>m.querySelector(s);
  function dates(){
    m.querySelectorAll('[data-cal]').forEach(b=>b.classList.toggle('on',+b.dataset.cal===lunar));
    const mo=+$m('#cdMonth').value||r.month, dy=+$m('#cdDay').value||r.day;
    $m('#cdMonth').innerHTML=Array.from({length:12},(_,i)=>`<option value="${i+1}" ${i+1===mo?'selected':''}>${lunar?RC.lunarLabel(i+1,1).replace(/初一$/,''):(i+1)+' 月'}</option>`).join('');
    const max=lunar?30:[31,29,31,30,31,30,31,31,30,31,30,31][mo-1];
    $m('#cdDay').innerHTML=Array.from({length:max},(_,i)=>`<option value="${i+1}" ${i+1===Math.min(dy,max)?'selected':''}>${lunar?RC.lunarLabel(1,i+1).slice(2):(i+1)+' 日'}</option>`).join('');
  }
  const read=()=>({card_id:cardId,kind:$m('#cdKind').value,title:$m('#cdTitle').value.trim(),month:+$m('#cdMonth').value,day:+$m('#cdDay').value,year:+$m('#cdYear').value||0,
    lunar,repeat:$m('#cdRepeat').value,note:$m('#cdNote').value.trim()});
  function prev(){
    $m('#cdTitleF').classList.toggle('hidden',$m('#cdKind').value!=='custom');
    const d=read(), e=RC.validate({...d,person:'x',advance:0});
    if(e){ $m('#cdPrev').innerHTML=`<span class="muted">${esc(e)}</span>`; return; }
    const x=cdRow({...d,id:''},cdToday());
    $m('#cdPrev').innerHTML=x.next?`下一次：<b>${esc(x.next.replace(/-/g,'/'))}</b>，${esc(cdLeft(x))}${cdNth(x)?`（${esc(cdNth(x))}）`:''}`:'<span class="muted">這個日期已經過了</span>';
  }
  dates(); prev();
  m.querySelectorAll('[data-cal]').forEach(b=>b.onclick=()=>{ lunar=+b.dataset.cal; dates(); prev(); });
  $m('#cdMonth').onchange=()=>{ dates(); prev(); };
  ['#cdDay','#cdYear','#cdRepeat','#cdTitle','#cdKind'].forEach(s=>$m(s).addEventListener('input',prev));
  $m('#cdKind').onchange=prev;
  $m('[data-n]').onclick=()=>m.remove();
  if(cur) $m('[data-del]').onclick=()=>confirmBox(`刪除「${cdWho(c)} ${cdWhat(cur)}」？`,()=>busy(null,async()=>{
    await api('card-dates/'+encodeURIComponent(cur.id)+'?v='+cur._v,{method:'DELETE'}); cdData=cdData.filter(x=>x.id!==cur.id); m.remove(); toast('已刪除'); if(after) after(); }),'刪除');
  $m('[data-y]').onclick=()=>busy($m('[data-y]'),async()=>{
    const d=read(), e=RC.validate({...d,person:'x',advance:0}); if(e){ $m('#cdErr').textContent=e; return; }
    try{ const res=cur?await api('card-dates/'+encodeURIComponent(cur.id),{method:'PUT',body:{...d,_v:cur._v}}):await api('card-dates',{method:'POST',body:d});
      cdData=cdData.filter(x=>x.id!==res.date.id).concat(res.date); m.remove(); toast(cur?'已儲存':'已新增相關日期'); if(after) after(); }
    catch(er){ $m('#cdErr').textContent=er.message; if(er.status===409||er.status===404) cdLoad(true); }
  });
}
// 複製到「重要日期提醒」（個人的，才會提前通知、同步到 Google 行事曆）
async function cdToMine(d){
  const c=cdCard(d);
  await api('reminders',{method:'POST',body:{card_id:d.card_id,person:cdWho(c),company:c?c.company||'':'',kind:d.kind,title:d.kind==='custom'?(d.title||'特殊紀念日'):'',
    month:d.month,day:d.day,year:d.year,lunar:d.lunar?1:0,repeat:d.repeat,advance:3,note:d.note}});
  if(typeof rmLoad==='function') rmLoad(); toast('已加入「重要日期提醒」（提前 3 天通知，可再修改）');
}

/* ---------- 名片展示下方：相關日期、相關專案 ---------- */
async function scExtra(c,el){
  if(!el||!scope||!scope.org) return;
  const can=canEditCard(c);
  await Promise.all([cdLoad(), pjLoad().catch(()=>[])]);
  if(!el.isConnected) return;
  const today=cdToday(), ds=cdData.filter(d=>d.card_id===c.id).map(d=>cdRow(d,today)).sort((a,b)=>a.left-b.left);
  const ps=(pjData||[]).filter(p=>p.cards.includes(c.id));
  el.innerHTML=`<h4>📅 相關日期 ${can?'<button type="button" class="btn sm" data-cdnew>＋ 新增</button>':''}</h4>
    ${ds.length?`<ul class="pj-list">${ds.map(d=>`<li><div class="pj-txt"><b>${esc(cdWhat(d))}</b> ${esc(cdDateTxt(d))} <span class="muted">下一次 ${esc(d.next?d.next.replace(/-/g,'/'):'—')}（${esc(cdLeft(d))}${cdNth(d)?'，'+esc(cdNth(d)):''}）</span>${d.note?`<div class="muted">${esc(d.note)}</div>`:''}</div>
      <span class="pj-act">${can?`<button type="button" class="btn sm" data-cded="${esc(d.id)}">編輯</button>`:''}<button type="button" class="btn sm" data-cdmine="${esc(d.id)}" title="加入我的重要日期提醒（可同步 Google 行事曆）">🔔</button></span></li>`).join('')}</ul>`
      :'<p class="muted">（沒有相關日期）</p>'}
    <h4>📁 相關專案</h4>
    ${ps.length?`<ul class="pj-list">${ps.map(p=>`<li><b>${esc(p.name)}</b> <span class="chip sm">${pjType(p)}</span> ${pjChip(p.status)} <span class="muted">${esc(pjPeriod(p))}</span> <button type="button" class="btn sm" data-pjopen="${esc(p.id)}">查看</button></li>`).join('')}</ul>`
      :'<p class="muted">（沒有相關專案）</p>'}`;
  const redo=()=>scExtra(c,el);
  el.onclick=e=>{
    const b=e.target.closest('button'); if(!b) return;
    if(b.dataset.cdnew!==undefined) cdEdit(c.id,null,redo);
    if(b.dataset.cded) cdEdit(c.id,cdData.find(x=>x.id===b.dataset.cded),redo);
    if(b.dataset.cdmine) busy(b,()=>cdToMine(cdData.find(x=>x.id===b.dataset.cdmine)));
    if(b.dataset.pjopen){ const p=pjData.find(x=>x.id===b.dataset.pjopen); if(p) pjEdit(p); }
  };
}

/* ---------- 客戶相關日期（分頁） ---------- */
const cdLV=ListView($('#cdList'),{id:'cdates',title:'客戶相關日期',sort:{k:'left',dir:1},pageSize:50,
  empty:()=>scope&&scope.org?'沒有符合的日期。在客戶名片的「名片展示」下方可以新增生日、紀念日。':'您還沒有加入企業',
  cols:[{k:'left',label:'下一次',nw:1,lock:1,val:r=>r.next?`${r.next.replace(/-/g,'/')}（${cdLeft(r)}）`:'已過',sort:r=>String(r.left).padStart(6,'0')},
    {k:'kind',label:'類別',nw:1,val:r=>cdWhat(r)},{k:'person',label:'客戶',val:r=>r.person},{k:'company',label:'公司',m:1},
    {k:'date',label:'日期',nw:1,val:r=>cdDateTxt(r)},{k:'nth',label:'歲數／週年',m:1,nw:1,val:r=>cdNth(r)},{k:'note',label:'備註',m:1},
    {k:'updated_by',label:'最後修改',m:1,hide:1,val:r=>personName(r.updated_by)}],
  actions:r=>`<button class="btn sm" data-cdview="${esc(r.card_id)}">名片</button>${canEditCard(cdCard(r))?` <button class="btn sm" data-cded="${esc(r.id)}">編輯</button>`:''} <button class="btn sm" data-cdmine="${esc(r.id)}" title="加入我的重要日期提醒">🔔 加入我的提醒</button>`,
  onRow:r=>{ if(cdCard(r)) viewCard(r.card_id); }});
function cdRender(reset){
  if(curTab!=='cdates') return;
  const today=cdToday(), days=+$('#cdRange').value, q=fuzzyTokens($('#cdFind').value), k=$('#cdKindF').value;
  const rows=cdData.map(d=>cdRow(d,today)).filter(r=>(!days||r.left<=days)&&(!k||r.kind===k)&&(!q.length||q.every(t=>fzNorm([r.person,r.company,cdWhat(r),r.note].join(' ')).includes(t))));
  cdLV.set(rows,reset); $('#cdStat').textContent=`共 ${rows.length} 筆（全部 ${cdData.length} 筆）`;
}
['#cdRange','#cdKindF'].forEach(s=>$(s).addEventListener('change',()=>cdRender(true)));
$('#cdFind').addEventListener('input',()=>cdRender(true));
$('#cdList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return; e.stopPropagation();
  if(b.dataset.cdview) viewCard(b.dataset.cdview);
  if(b.dataset.cded){ const d=cdData.find(x=>x.id===b.dataset.cded); cdEdit(d.card_id,d,()=>cdRender()); }
  if(b.dataset.cdmine) busy(b,()=>cdToMine(cdData.find(x=>x.id===b.dataset.cdmine)));
});
TAB_HOOKS.cdates={ async enter(){ await cdLoad(true); cdRender(true); } };

/* ---------- 專案管理（分頁） ---------- */
const pjEdNames=ed=>[...(ed.groups||[]).map(g=>'👪'+((pjGroups||[]).find(x=>x.id===g)||{name:g}).name),...(ed.people||[]).map(personName)].join('、');
const pjLV=ListView($('#pjList'),{id:'projects',title:'專案清單',sort:{k:'start_date',dir:-1},pageSize:50,
  empty:()=>scope&&scope.org?'還沒有專案。':'您還沒有加入企業',
  cols:[{k:'name',label:'名稱',lock:1,html:p=>`<b>${esc(p.name)}</b>${p.deleted?' <span class="org-off">已刪除</span>':''}`},{k:'code',label:'代號',m:1,nw:1},
    {k:'type',label:'類型',nw:1,val:pjType},{k:'start_date',label:'開始',nw:1},{k:'end_date',label:'結束',nw:1,val:p=>p.end_date||'（產品，長期）'},
    {k:'status',label:'目前狀態',nw:1,val:p=>p.status,html:p=>pjChip(p.status)},{k:'status_at',label:'狀態更新',m:1,nw:1,hide:1,val:p=>p.status_at?fmtTime(p.status_at):'',sort:p=>p.status_at||0},
    {k:'editors',label:'維護人員',m:1,val:p=>pjEdNames(p.editors)},{k:'ncards',label:'相關客戶',nw:1,val:p=>p.cards.length+' 張',sort:p=>String(p.cards.length).padStart(6,'0')},
    {k:'note',label:'說明',m:1,hide:1},{k:'updated_by',label:'最後修改',m:1,hide:1,val:p=>personName(p.updated_by)}],
  actions:p=>p.deleted?(pjCan.admin?`<button class="btn sm" data-pjrest="${esc(p.id)}">還原</button>`:'')
    :`<button class="btn sm" data-pjed="${esc(p.id)}">${p.can_edit?'編輯':'查看'}</button>${pjCan.admin?` <button class="btn sm danger" data-pjdel="${esc(p.id)}">刪除</button>`:''}`,
  onRow:p=>{ if(!p.deleted) pjEdit(p); }});
async function pjRender(reset){
  if(curTab!=='projects') return;
  const type=$('#pjType').value, st=$('#pjStatusF').value, done=$('#pjDone').checked, q=fuzzyTokens($('#pjFind').value);
  $('#pjStatusF').innerHTML='<option value="">全部狀態</option>'+pjStatuses.filter(s=>!s.deleted).map(s=>`<option ${s.name===st?'selected':''}>${esc(s.name)}</option>`).join('');
  const rows=pjData.filter(p=>(!type||pjType(p)===type)&&(!st||p.status===st)&&(done||!(pjSt(p.status)||{}).done||p.deleted)
    &&(!q.length||q.every(t=>fzNorm([p.name,p.code,p.note,p.status].join(' ')).includes(t))));
  pjLV.set(rows,reset);
  $('#pjStat').textContent=`共 ${rows.filter(p=>!p.deleted).length} 個（專案 ${pjData.filter(p=>!p.deleted&&p.end_date).length}、產品 ${pjData.filter(p=>!p.deleted&&!p.end_date).length}）`;
  ['#pjNew','#pjStatusMgr','#pjDelWrap'].forEach(s=>$(s).classList.toggle('hidden',!pjCan.admin));
}
async function pjReload(reset){ pjData=null; await pjLoad(); if(!pjGroups&&scope&&scope.org){ try{ pjGroups=((await api('org/'+scope.org)).groups||[]).filter(g=>!g.deleted); }catch(e){ pjGroups=[]; } } pjRender(reset); }
['#pjType','#pjStatusF','#pjDone'].forEach(s=>$(s).addEventListener('change',()=>pjRender(true)));
$('#pjFind').addEventListener('input',()=>pjRender(true));
$('#pjDel').addEventListener('change',async()=>{ const r=await api('projects'+($('#pjDel').checked?'?deleted=1':'')); pjData=r.projects; pjRender(true); });
$('#pjNew').onclick=()=>pjEdit(null);
$('#pjStatusMgr').onclick=pjStatusDialog;
$('#pjList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return; e.stopPropagation();
  const p=pjData.find(x=>x.id===(b.dataset.pjed||b.dataset.pjdel||b.dataset.pjrest));
  if(b.dataset.pjed) pjEdit(p);
  if(b.dataset.pjdel) confirmBox(`刪除專案「${p.name}」？（只做刪除標記，可以還原）`,()=>busy(null,async()=>{ await api('projects/'+p.id,{method:'DELETE'}); await pjReload(); toast('已刪除'); }),'刪除');
  if(b.dataset.pjrest) busy(b,async()=>{ await api('projects/'+p.id+'/restore',{method:'POST',body:{}}); $('#pjDel').dispatchEvent(new Event('change')); toast('已還原'); });
});
TAB_HOOKS.projects={ async enter(){ try{ await pjReload(true); }catch(e){ alertBox(e.message); } } };

function pjEdit(p){
  const ro=!!p&&!p.can_edit, admin=!!pjCan.admin, x=p||{name:'',code:'',start_date:cdToday(),end_date:'',status:(pjStatuses.find(s=>!s.deleted)||{}).name||'',note:'',editors:{groups:[],people:[]},cards:[]};
  let sel=[...x.cards];
  const dis=ro?'disabled':'';
  const m=openModal(`<h2>${p?(ro?'專案：':'編輯專案：')+esc(p.name):'新增專案'}</h2><div class="body pj-form">
    <div class="rm-g2"><div class="field"><label for="pjName">名稱</label><input id="pjName" maxlength="100" value="${esc(x.name)}" ${dis}></div>
      <div class="field"><label for="pjCode">代號（選填）</label><input id="pjCode" maxlength="40" value="${esc(x.code)}" ${dis}></div></div>
    <div class="rm-g2"><div class="field"><label for="pjStart">開始日期</label><input id="pjStart" type="date" value="${esc(x.start_date)}" ${dis}></div>
      <div class="field"><label for="pjEnd">結束日期 <span class="muted">（不填＝產品，長期維護）</span></label><input id="pjEnd" type="date" value="${esc(x.end_date)}" ${dis}></div></div>
    <div class="field"><label for="pjStatus">目前狀態</label><select id="pjStatus" ${dis}><option value="">（未設定）</option>${pjStatuses.filter(s=>!s.deleted||s.name===x.status).map(s=>`<option ${s.name===x.status?'selected':''}>${esc(s.name)}</option>`).join('')}</select>
      ${p&&p.status_at?`<span class="muted">（${esc(fmtTime(p.status_at))} 更新）</span>`:''}</div>
    <div class="field"><label for="pjNote">說明</label><textarea id="pjNote" rows="3" maxlength="4000" ${dis}>${esc(x.note)}</textarea></div>
    <div class="field"><label>維護人員 ${admin?'':'<span class="muted">（由公司名片管理員指定）</span>'}</label><div id="pjEdBox"></div></div>
    <div class="field"><label>相關客戶名片（<span data-nc>${sel.length}</span> 張）</label><div id="pjCards"></div>
      ${ro?'':'<input type="search" id="pjCardFind" placeholder="輸入姓名、公司、手機搜尋客戶名片加入" autocomplete="off"><div class="rm-pick" id="pjPick"></div>'}</div>
    <div class="err" id="pjErr"></div></div>
    <div class="foot"><button class="btn" data-n>${ro?'關閉':'取消'}</button>${ro?'':`<button class="btn pri" data-y>${p?'儲存':'新增'}</button>`}</div>`,1);
  const $m=s=>m.querySelector(s);
  // 維護人員：管理員可勾選群組／個人；其他人只看名單
  (async()=>{ const ppl=await orgLoadPeople().catch(()=>cardPeople), gs=pjGroups||[];
    $m('#pjEdBox').innerHTML=admin?`<div class="org-sharepick" data-ped="groups">${gs.length?gs.map(g=>`<label class="chk"><input type="checkbox" value="${esc(g.id)}" ${x.editors.groups.includes(g.id)?'checked':''}> 👪 ${esc(g.name)}</label>`).join(''):'<span class="muted">（沒有群組）</span>'}</div>
      <input type="search" class="org-pfind" placeholder="搜尋人員"><div class="org-sharepick" data-ped="people">${(ppl||[]).map(u=>`<label class="chk" data-pn="${esc(u.display+' '+u.email)}"><input type="checkbox" value="${esc(u.email)}" ${x.editors.people.includes(u.email)?'checked':''}> ${esc(u.display)}</label>`).join('')}</div>`
      :`<div>${esc(pjEdNames(x.editors))||'<span class="muted">（未指定）</span>'}</div>`;
    const f=$m('#pjEdBox .org-pfind'); if(f) f.oninput=e=>{ const t=e.target.value.trim().toLowerCase(); m.querySelectorAll('#pjEdBox [data-pn]').forEach(l=>l.classList.toggle('hidden',!!t&&!l.dataset.pn.toLowerCase().includes(t))); };
  })();
  function drawCards(){
    $m('[data-nc]').textContent=sel.length;
    $m('#pjCards').innerHTML=sel.length?sel.map(id=>{ const c=cards.find(y=>y.id===id); return `<span class="chip pj-card">${c?`<a href="#" data-pcv="${esc(id)}">${esc(cdWho(c))}</a> <span class="muted">${esc(c.company||'')}</span>`:esc(id)+'（已刪除）'}${ro?'':` <button type="button" class="chip-x" data-rm="${esc(id)}" title="移除">×</button>`}</span>`; }).join(' '):'<span class="muted">（沒有）</span>';
  }
  drawCards();
  m.addEventListener('click',e=>{
    const a=e.target.closest('[data-pcv]'); if(a){ e.preventDefault(); viewCard(a.dataset.pcv); return; }
    const r=e.target.closest('[data-rm]'); if(r){ sel=sel.filter(id=>id!==r.dataset.rm); drawCards(); }
    const k=e.target.closest('[data-pick]'); if(k){ if(!sel.includes(k.dataset.pick)) sel.push(k.dataset.pick); drawCards(); $m('#pjCardFind').value=''; $m('#pjPick').innerHTML=''; $m('#pjCardFind').focus(); }
  });
  if(!ro) $m('#pjCardFind').oninput=()=>{ const q=fuzzyTokens($m('#pjCardFind').value);
    const hits=q.length?cards.filter(c=>!sel.includes(c.id)&&q.every(t=>fzNorm([c.name,c.ename,c.company,c.abbr,c.mobile,c.tel,c.email].join(' ')).includes(t))).slice(0,8):[];
    $m('#pjPick').innerHTML=hits.map(c=>`<button type="button" data-pick="${esc(c.id)}"><b>${esc(cdWho(c))}</b> ${esc(c.title||'')} <span class="muted">${esc(c.company||'')}</span></button>`).join('')
      +(q.length&&!hits.length?'<div class="muted" style="padding:6px">找不到符合的名片</div>':''); };
  $m('[data-n]').onclick=()=>m.remove();
  if(!ro) $m('[data-y]').onclick=()=>busy($m('[data-y]'),async()=>{
    const pick=f=>[...m.querySelectorAll(`[data-ped=${f}] input:checked`)].map(i=>i.value);
    const body={name:$m('#pjName').value.trim(),code:$m('#pjCode').value.trim(),start_date:$m('#pjStart').value,end_date:$m('#pjEnd').value,status:$m('#pjStatus').value,
      note:$m('#pjNote').value.trim(),cards:sel,_v:x._v};
    if(admin) body.editors={groups:pick('groups'),people:pick('people')};
    if(!body.name){ $m('#pjErr').textContent='請輸入專案名稱'; return; }
    try{ await api('projects'+(p?'/'+p.id:''),{method:p?'PUT':'POST',body}); m.remove(); toast(p?'已儲存':'已新增專案'); await pjReload(); }
    catch(e){ $m('#pjErr').textContent=e.message; if(e.status===409) pjReload(); }
  });
}
// 專案狀態（公司名片管理員）：新增、修改、刪除標記、還原；done＝結束類（清單預設隱藏）
function pjStatusDialog(){
  const m=openModal(`<h2>專案狀態</h2><div class="body"><p class="muted" style="margin-top:0">「結束」類的狀態（例如已完成、已取消）在專案清單預設隱藏。刪除只做標記，可以還原；改名時用這個狀態的專案一起改。</p>
    <div id="psList"></div><h4>新增狀態</h4><div class="org-row"><input id="psName" maxlength="30" placeholder="狀態名稱"><select id="psColor">${['gray','blue','green','orange','red','purple','teal'].map(c=>`<option value="${c}">${c}</option>`).join('')}</select>
    <label class="muted"><input type="checkbox" id="psDone"> 結束類</label><button class="btn pri" id="psAdd">新增</button></div><div class="err" id="psErr"></div></div>
    <div class="foot"><button class="btn pri" data-x>關閉</button></div>`,1);
  const $m=s=>m.querySelector(s);
  const draw=()=>{ $m('#psList').innerHTML=`<table class="tbl"><tr><th>名稱</th><th>顏色</th><th>結束類</th><th>排序</th><th></th></tr>${pjStatuses.map(s=>`<tr data-id="${esc(s.id)}" class="${s.deleted?'muted':''}">
      <td><input data-k="name" value="${esc(s.name)}" maxlength="30" ${s.deleted?'disabled':''}>${s.deleted?' （已刪除）':''}</td>
      <td><select data-k="color" ${s.deleted?'disabled':''}>${['gray','blue','green','orange','red','purple','teal'].map(c=>`<option ${c===s.color?'selected':''}>${c}</option>`).join('')}</select> <span class="st st-${esc(s.color)}">　</span></td>
      <td><input type="checkbox" data-k="done" ${s.done?'checked':''} ${s.deleted?'disabled':''}></td><td><input data-k="sort" type="number" value="${s.sort}" style="width:70px" ${s.deleted?'disabled':''}></td>
      <td>${s.deleted?`<button class="btn sm" data-rest>還原</button>`:`<button class="btn sm" data-save>儲存</button> <button class="btn sm danger" data-del>刪除</button>`}</td></tr>`).join('')}</table>`; };
  draw();
  const done=r=>{ pjStatuses=r.statuses; draw(); $m('#psErr').textContent=''; };
  $m('#psList').onclick=e=>{
    const b=e.target.closest('button'), tr=e.target.closest('tr'); if(!b||!tr) return;
    const s=pjStatuses.find(x=>x.id===tr.dataset.id), v=k=>tr.querySelector(`[data-k=${k}]`);
    if(b.dataset.save!==undefined) busy(b,async()=>{ try{ done(await api('projects/statuses/'+s.id,{method:'PUT',body:{name:v('name').value,color:v('color').value,done:v('done').checked,sort:+v('sort').value,_v:s._v}})); toast('已儲存'); }catch(er){ $m('#psErr').textContent=er.message; } });
    if(b.dataset.del!==undefined) busy(b,async()=>done(await api('projects/statuses/'+s.id,{method:'DELETE'})));
    if(b.dataset.rest!==undefined) busy(b,async()=>{ try{ done(await api('projects/statuses/'+s.id+'/restore',{method:'POST',body:{}})); }catch(er){ $m('#psErr').textContent=er.message; } });
  };
  $m('#psAdd').onclick=()=>busy($m('#psAdd'),async()=>{ try{ done(await api('projects/statuses',{method:'POST',body:{name:$m('#psName').value,color:$m('#psColor').value,done:$m('#psDone').checked}})); $m('#psName').value=''; }catch(er){ $m('#psErr').textContent=er.message; } });
  $m('[data-x]').onclick=()=>{ m.remove(); pjRender(); };
}
