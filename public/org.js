'use strict';
/* v1.21.0 企業名片管理（rules.md §14）
   - 企業資料：多語名稱、logo、多語多筆地址、分公司（各自的多語地址）、部門；唯一企業代碼；加入 QR code（代碼＋金鑰，可重新產生）
   - 公司名片管理員（系統管理員指定，或由公司名片管理員再指定）：維護組織、人員資料、人員狀態（刪除只做標記）、名片審查、分享群組
   - 人員狀態「名片停用」（例如已離職）→ 網頁名片／LINE 名片顯示「此名片已停用」
   - 名片審查核准 → 網頁名片／LINE 名片顯示公司認證標章（內容改過自動失效）
   - 公司名片夾：依分享設定（全公司／群組／個人／不分享）看同事的名片
   依賴 app.js（api、esc、toast、alertBox、confirmBox、busy、openModal、ListView…）、showcase.js（imgUrl、thumbUrl、compressImage、loadImageFile）、
   scan.js（qrSvg）、mycard.js（mc、mcOrg、mcLoad、meRender…）、mycard-kit.js。 */
let orgOv=null, orgCur='', orgData=null, orgMembers=null, orgCards=null, orgPeople=null, orgLoading=null;
const ORG_LANGS_DEF={'zh-TW':'繁體中文','zh-CN':'简体中文',en:'English',ja:'日本語',ko:'한국어',other:'其他'};
const ORG_MANAGE_TABS=['orgppl','orgapply','orgrev','orgstat','orggrp'];
const ORG_RV={'':'未送審',pending:'待審查',approved:'✔ 已認證',changed:'核准後內容已修改',rejected:'已退回'};
const ORG_SHARE={org:'全公司',groups:'指定群組',people:'指定個人',none:'不分享（只有自己和管理員）'};
const orgLangs=()=>(orgOv&&orgOv.langs)||ORG_LANGS_DEF;
const orgCanManage=()=>!!orgOv&&(orgOv.sys||(orgOv.mine&&orgOv.mine.role==='admin'));
const orgIsMember=()=>!!orgOv&&!!orgOv.mine&&!orgOv.mine.def;   // 預設公司不算（v1.25.0）
const orgName=id=>(orgOv&&orgOv.names&&orgOv.names[id])||'';
const orgJoinUrl=o=>`${location.origin}/join?c=${encodeURIComponent(o.code)}&k=${encodeURIComponent(o.join_key)}`;
const orgUnitName=id=>{ const u=orgData&&orgData.units.find(x=>x.id===id); return u?u.name:''; };
// 單位的完整路徑（台中分公司／業務部）
function orgUnitPath(id){ const out=[]; let u=orgData&&orgData.units.find(x=>x.id===id), i=0; while(u&&i++<20){ out.unshift(u.name); u=orgData.units.find(x=>x.id===u.parent_id); } return out.join('／'); }
const orgStatus=id=>orgData&&orgData.statuses.find(s=>s.id===id);
const orgStChip=s=>s?`<span class="st st-${esc(s.color)}">${esc(s.name)}</span>${s.card_active?'':' <span class="org-off">名片停用</span>'}${s.deleted?' <span class="muted">（已刪除的狀態）</span>':''}`:'<span class="st-none">未設定</span>';

/* ---------- 載入 ---------- */
async function orgInit(){
  try{ orgOv=await api('org'); }catch(e){ return; }
  const saved=(()=>{ try{ return localStorage.getItem('crm_org_cur')||''; }catch(e){ return ''; } })();
  orgCur=orgOv.mine?orgOv.mine.org_id:(orgOv.orgs.some(o=>o.id===saved)?saved:(orgOv.orgs[0]||{}).id||'');
  if(orgOv.sys&&saved&&orgOv.orgs.some(o=>o.id===saved)) orgCur=saved;
  orgNav();
  await loadCardPeople();
  if(typeof renderCards==='function') renderCards();
  orgJoinPending();
}
// 自己企業的人員（客戶名片「負責人」欄、指定負責人用）
let cardPeople=[];
async function loadCardPeople(){ if(typeof scope==='undefined'||!scope||!scope.org) return; try{ cardPeople=(await api(`org/${scope.org}/people`)).people||[]; }catch(e){} }
const personName=e=>(cardPeople.find(p=>p.email===e)||{}).display||e;
// 左側選單：企業資料所有人都看得到（沒加入時顯示怎麼加入）；公司名片夾要是人員；管理功能要是公司名片管理員或系統管理員
function orgNav(){
  const man=orgCanManage();
  $('#navOrgCards').classList.toggle('hidden',!orgIsMember()&&!orgOv.sys);
  ORG_MANAGE_TABS.forEach(t=>$(`#sideNav button[data-tab=${t}]`).classList.toggle('hidden',!man));
  $('#navOrgG').classList.remove('hidden');
  const b=$('#orgRevBadge'); b.textContent=orgOv.pending||''; b.classList.toggle('hidden',!orgOv.pending);
  const ab=$('#orgApplyBadge'), an=Object.values(orgOv.applies||{}).reduce((x,y)=>x+y,0); ab.textContent=an||''; ab.classList.toggle('hidden',!an);
  if(typeof renderShortcuts==='function') renderShortcuts();
  // 網址直接打開管理分頁、但沒有權限時回到企業資料
  if(ORG_MANAGE_TABS.includes(curTab)&&!man) switchTab('org');
}
async function orgLoad(force){
  if(!orgOv) await orgInit();
  if(!orgCur){ orgData=null; return null; }
  if(orgData&&orgData.org.id===orgCur&&!force) return orgData;
  if(!orgLoading) orgLoading=api('org/'+encodeURIComponent(orgCur)).then(r=>{ orgData=r; orgMembers=null; orgCards=null; orgPeople=null; return r; }).finally(()=>{ orgLoading=null; });
  return orgLoading;
}
async function orgLoadMembers(force){ if(!orgMembers||force) orgMembers=(await api(`org/${orgCur}/members`)).members; return orgMembers; }
async function orgLoadCards(force){ if(!orgCards||force) orgCards=(await api(`org/${orgCur}/cards`)).cards; return orgCards; }
async function orgLoadPeople(){ if(!orgPeople) orgPeople=(await api(`org/${orgCur}/people`)).people; return orgPeople; }
function orgSetCur(id){ orgCur=id; orgData=null; try{ localStorage.setItem('crm_org_cur',id); }catch(e){} }
async function orgRefreshOv(){ try{ orgOv=await api('org'); orgNav(); }catch(e){} }

// 每個企業分頁上方：目前的企業（系統管理員可以切換）
function orgBar(){
  const o=orgData&&orgData.org, multi=orgOv&&orgOv.sys&&orgOv.orgs.length>1;
  document.querySelectorAll('#tab-'+curTab+' .org-bar').forEach(el=>{
    el.innerHTML=!o?'':`<div class="org-cur">${o.logo?`<img src="${esc(o.logo)}" alt="">`:'<span class="org-nologo">🏛️</span>'}<b>${esc(o.name)}</b><code>${esc(o.code)}</code>
      ${orgData.manage?'<span class="chip sm">公司名片管理員</span>':''}
      ${multi?`<label class="muted">切換企業 <select data-orgpick>${orgOv.orgs.map(x=>`<option value="${esc(x.id)}" ${x.id===o.id?'selected':''}>${esc(x.name)}（${esc(x.code)}）</option>`).join('')}</select></label>`:''}</div>`;
  });
}
document.addEventListener('change',e=>{ const s=e.target.closest('[data-orgpick]'); if(!s) return; orgSetCur(s.value); const t=curTab; switchTab(t); });

/* ---------- 共用：多語名稱、多語地址的編輯列 ---------- */
const orgLangSel=(v)=>`<select data-lang>${Object.entries(orgLangs()).map(([k,l])=>`<option value="${k}" ${k===v?'selected':''}>${esc(l)}</option>`).join('')}</select>`;
function orgNameRows(list){
  return `<div class="org-rows" data-rows="names">${(list.length?list:[{lang:'zh-TW',name:'',abbr:''}]).map(n=>`<div class="org-row">${orgLangSel(n.lang)}
    <input type="text" data-name placeholder="名稱" maxlength="120" value="${esc(n.name)}"><input type="text" data-abbr placeholder="簡稱（選填）" maxlength="60" value="${esc(n.abbr||'')}">
    <button type="button" class="btn sm danger" data-rowdel title="刪除這一列">✕</button></div>`).join('')}</div><button type="button" class="btn sm" data-rowadd="names">＋ 其他語言名稱</button>`;
}
function orgAddrRows(list){
  return `<div class="org-rows" data-rows="addrs">${list.map(a=>`<div class="org-row">${orgLangSel(a.lang)}
    <input type="text" data-label placeholder="標示（例如 總公司、工廠）" maxlength="40" value="${esc(a.label||'')}"><input type="text" data-addr class="org-addr" placeholder="地址" maxlength="300" value="${esc(a.addr)}">
    <button type="button" class="btn sm danger" data-rowdel title="刪除這一列">✕</button></div>`).join('')}</div><button type="button" class="btn sm" data-rowadd="addrs">＋ 新增地址（可多筆、多語言）</button>`;
}
function orgRowsBind(d){
  d.addEventListener('click',e=>{
    const del=e.target.closest('[data-rowdel]'); if(del){ del.closest('.org-row').remove(); return; }
    const add=e.target.closest('[data-rowadd]'); if(!add) return;
    const box=d.querySelector(`[data-rows=${add.dataset.rowadd}]`), tmp=document.createElement('div');
    tmp.innerHTML=add.dataset.rowadd==='names'?orgNameRows([{lang:'en',name:'',abbr:''}]):orgAddrRows([{lang:'zh-TW',label:'',addr:' '}]);
    const row=tmp.querySelector('.org-row'); row.querySelectorAll('input').forEach(i=>i.value=i.value.trim()); box.appendChild(row); row.querySelector('input').focus();
  });
}
const orgReadNames=d=>[...d.querySelectorAll('[data-rows=names] .org-row')].map(r=>({lang:r.querySelector('[data-lang]').value,name:r.querySelector('[data-name]').value.trim(),abbr:r.querySelector('[data-abbr]').value.trim()})).filter(n=>n.name||n.abbr);
const orgReadAddrs=d=>[...d.querySelectorAll('[data-rows=addrs] .org-row')].map(r=>({lang:r.querySelector('[data-lang]').value,label:r.querySelector('[data-label]').value.trim(),addr:r.querySelector('[data-addr]').value.trim()})).filter(a=>a.addr);
const orgAddrHtml=list=>list.length?`<ul class="org-addrs">${list.map(a=>`<li><span class="chip sm">${esc(orgLangs()[a.lang]||a.lang)}</span>${a.label?`<b>${esc(a.label)}</b> `:''}${esc(a.addr)}</li>`).join('')}</ul>`:'<span class="muted">（未填）</span>';

/* ============ 企業資料 ============ */
const orgListEl=document.createElement('div');   // 企業清單（系統管理員）：畫面重畫時把同一個清單放回去，保留排序與欄寬
const orgListLV=ListView(orgListEl,{id:'orgs',title:'企業清單',sort:{k:'created_at',dir:1},pageSize:20,
  cols:[{k:'logo',label:'Logo',nosort:1,noexp:1,w:60,html:r=>r.logo?`<img class="org-logo-sm" src="${esc(r.logo)}" alt="">`:''},
    {k:'name',label:'企業名稱',lock:1},{k:'code',label:'企業代碼',nw:1},{k:'members',label:'人數',nw:1,sort:r=>String(r.members).padStart(6,'0')},
    {k:'created_at',label:'建立時間',nw:1,val:r=>fmtTime(r.created_at),sort:r=>r.created_at}],
  onRow:r=>{ orgSetCur(r.id); orgRenderMain(); }});
async function orgRenderMain(){
  const box=$('#orgMain');
  await orgLoad();
  orgBar();
  // 沒有加入任何企業（也不是系統管理員）
  if(!orgData&&!orgOv.sys){
    box.innerHTML=`<div class="panel pad"><h3 class="h">尚未加入企業</h3>
      <p>請向公司的名片管理員索取<b>企業 QR code</b>，用手機相機掃描後就會加入公司。加入後可以把「我的名片」送公司審查，取得公司認證的防偽標章。</p>
      <p>沒有 QR code 時，可以先做好自己的名片，再選擇公司送請確認。<button type="button" class="btn" id="orgGoApply">前往編輯名片</button></p>
      <div class="field"><label for="orgJoinUrl">或貼上加入連結</label><div class="org-row"><input type="url" id="orgJoinUrl" placeholder="https://…/join?c=…&k=…"><button class="btn pri" id="orgJoinGo">加入</button></div></div></div>`;
    $('#orgGoApply').onclick=()=>switchTab('myedit');
    $('#orgJoinGo').onclick=()=>busy($('#orgJoinGo'),async()=>{ let u; try{ u=new URL($('#orgJoinUrl').value.trim()); }catch(e){ throw new Error('連結格式不正確'); }
      await orgJoin(u.searchParams.get('c'),u.searchParams.get('k')); });
    return;
  }
  let sysHtml='';
  if(orgOv.sys) sysHtml=`<div class="panel pad"><div class="toolbar" style="margin:0 0 8px"><h3 class="h" style="margin:0">全部企業（系統管理員）</h3><span class="spacer"></span><button class="btn pri" id="orgNew">＋ 新增企業</button></div><div id="orgListBox"></div></div>`;
  if(!orgData){ box.innerHTML=sysHtml; orgMountList(); return; }
  const o=orgData.org, man=orgData.manage, branches=orgData.units.filter(u=>u.type==='branch'&&!u.deleted);
  box.innerHTML=`<div class="panel pad org-prof">
      <div class="org-head">${o.logo?`<img class="org-logo" src="${esc(o.logo)}" alt="logo">`:'<div class="org-logo none">🏛️</div>'}
        <div><h2>${esc(o.name)}</h2>${o.names.filter(n=>n.name!==o.name||n.abbr).map(n=>`<div class="muted"><span class="chip sm">${esc(orgLangs()[n.lang]||n.lang)}</span>${esc(n.name)}${n.abbr?`（${esc(n.abbr)}）`:''}</div>`).join('')}
          <div>企業代碼 <code class="org-code">${esc(o.code)}</code></div></div>
        <span class="spacer"></span>
        ${man?`<div class="org-head-btns"><button class="btn pri" id="orgEdit">編輯企業資料</button><button class="btn" id="orgLogo">${o.logo?'更換 logo':'上傳 logo'}</button>${o.logo?'<button class="btn danger" id="orgLogoDel">移除 logo</button>':''}</div>`:''}</div>
      <div class="org-info">
        <div><label>總公司地址</label>${orgAddrHtml(o.addrs)}</div>
        ${[['電話',o.tel],['傳真',o.fax],['網站',o.web],['Email',o.email],['統一編號',o.taxid]].filter(x=>x[1]).map(([l,v])=>`<div><label>${l}</label>${esc(v)}</div>`).join('')}
        ${o.note?`<div><label>說明</label>${esc(o.note).replace(/\n/g,'<br>')}</div>`:''}
      </div>
      <h3 class="h">分公司／據點</h3>
      ${branches.length?branches.map(b=>`<div class="org-branch"><b>🏢 ${esc(b.name)}</b>${b.names.filter(n=>n.name!==b.name).map(n=>` <span class="muted">${esc(n.name)}</span>`).join('')}${b.tel?` <span class="muted">☎ ${esc(b.tel)}</span>`:''}${orgAddrHtml(b.addrs)}</div>`).join('')
        :`<p class="muted">還沒有分公司。${man?'到「組織與人員」新增。':''}</p>`}
    </div>
    ${man?`<div class="panel pad org-qr-panel"><h3 class="h">加入 QR code</h3><div id="orgQrBox"></div></div>`:''}
    ${man?`<div class="panel pad" id="orgEdPanel"><div class="toolbar" style="margin:0 0 6px"><h3 class="h" style="margin:0">客戶名片維護人員</h3><span class="spacer"></span><button class="btn" id="orgEdSet">設定維護人員</button></div>
      <p class="muted" style="margin-top:0">客戶名片屬於公司資產，只有本公司的人看得到。這裡指定的群組或個人可以新增、修改、刪除客戶名片（含掃描暫存、標籤、公司聯絡狀態）；其他人只能查看。公司名片管理員一律可以維護，並可以備份、還原、匯出、轉出、指定負責人。</p>
      <div id="orgEdNow"></div></div>`:''}
    ${sysHtml}`;
  if(man) orgQrRender($('#orgQrBox'));
  if(man){ orgEdShow(); $('#orgEdSet').onclick=orgEdDialog; }
  if(orgOv.sys) orgMountList();
}
// 客戶名片維護人員（v1.22.0）：群組＋個人
async function orgEdShow(){
  const ed=orgData.editors||{groups:[],people:[]}, ppl=await orgLoadPeople();
  const gs=ed.groups.map(id=>(orgData.groups||[]).find(g=>g.id===id)).filter(Boolean);
  $('#orgEdNow').innerHTML=`<div><label class="muted">群組</label> ${gs.length?gs.map(g=>`<span class="chip">${esc(g.name)}（${g.members.length} 人）</span>`).join(' '):'<span class="muted">（無）</span>'}</div>
    <div style="margin-top:4px"><label class="muted">個人</label> ${ed.people.length?ed.people.map(e=>`<span class="chip">${esc((ppl.find(p=>p.email===e)||{}).display||e)}</span>`).join(' '):'<span class="muted">（無）</span>'}</div>`;
}
async function orgEdDialog(){
  const ed=orgData.editors||{groups:[],people:[]}, ppl=await orgLoadPeople(), groups=(orgData.groups||[]).filter(g=>!g.deleted);
  const d=openModal(`<h2>客戶名片維護人員</h2><div class="body">
    <div class="field"><label>群組（群組成員都可以維護）</label><div class="org-sharepick" data-ed="groups">${groups.length?groups.map(g=>`<label class="chk"><input type="checkbox" value="${esc(g.id)}" ${ed.groups.includes(g.id)?'checked':''}> ${esc(g.name)} <span class="muted">${g.members.length} 人</span></label>`).join(''):'<span class="muted">還沒有群組（到「分享群組」建立）</span>'}</div></div>
    <div class="field"><label>個人（<span data-n2>${ed.people.length}</span> 人）</label><input type="search" class="org-pfind" placeholder="搜尋人員">
      <div class="org-sharepick" data-ed="people">${ppl.map(p=>`<label class="chk" data-pn="${esc(p.display+' '+p.email)}"><input type="checkbox" value="${esc(p.email)}" ${ed.people.includes(p.email)?'checked':''}> ${esc(p.display)}</label>`).join('')}</div></div>
    <div class="err" data-err></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  d.querySelector('.org-pfind').oninput=e=>{ const t=e.target.value.trim().toLowerCase(); d.querySelectorAll('[data-pn]').forEach(l=>l.classList.toggle('hidden',!!t&&!l.dataset.pn.toLowerCase().includes(t))); };
  d.addEventListener('change',()=>{ d.querySelector('[data-n2]').textContent=d.querySelectorAll('[data-ed=people] input:checked').length; });
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const pick=f=>[...d.querySelectorAll(`[data-ed=${f}] input:checked`)].map(i=>i.value);
    try{ const r=await api(`org/${orgCur}/editors`,{method:'PUT',body:{groups:pick('groups'),people:pick('people'),_v:orgData.org._v}});
      orgData.editors=r.editors; orgData.org._v=r._v; d.remove(); orgEdShow(); toast('已儲存維護人員');
      if(scope&&scope.org===orgCur){ const m=await api('me'); scope=m.scope; } }
    catch(e){ d.querySelector('[data-err]').textContent=e.message; }
  });
}
function orgMountList(){
  const b=$('#orgListBox'); if(!b) return;
  b.appendChild(orgListEl);
  orgListLV.set(orgOv.orgs);
  $('#orgNew').onclick=orgNewDialog;
}
function orgQrRender(box){
  const o=orgData.org, url=orgJoinUrl(o);
  box.innerHTML=`<div class="org-qr"><div class="org-qr-img">${qrSvg(url)}</div><div>
    <p>人員用手機相機掃描這個 QR code，就會加入「${esc(o.name)}」（還沒有帳號的人會先申請帳號，帳號仍要系統管理員核准）。</p>
    <div class="mc-link"><code>${esc(url)}</code><button type="button" class="btn sm" data-copy="${esc(url)}">複製連結</button><button type="button" class="btn sm" data-qrdl>下載 QR code</button></div>
    <p class="muted">${o.join_open?'目前開放用 QR code 加入。':'<b>目前暫停用 QR code 加入</b>（在「編輯企業資料」可以開放）。'}QR code 外流時按「重新產生」，舊的 QR code 會立即失效。</p>
    <button type="button" class="btn danger sm" data-qrnew>重新產生 QR code</button></div></div>`;
  box.querySelector('[data-copy]').onclick=e=>navigator.clipboard.writeText(url).then(()=>toast('已複製加入連結'),()=>prompt('複製這個連結',url));
  box.querySelector('[data-qrdl]').onclick=()=>download(`${o.code}_加入QRcode.svg`,box.querySelector('svg').outerHTML,'image/svg+xml');
  box.querySelector('[data-qrnew]').onclick=()=>confirmBox('重新產生加入 QR code？舊的 QR code 與連結會立即失效，已經印出或傳出去的要換新的。',()=>busy(null,async()=>{
    const r=await api(`org/${o.id}/key`,{method:'POST',body:{}}); o.join_key=r.join_key; o._v=r._v; orgQrRender(box); toast('已重新產生，舊的 QR code 已失效'); }),'重新產生');
}
function orgNewDialog(){
  const d=openModal(`<h2>新增企業</h2><div class="body">
    <div class="field"><label>企業代碼（全系統唯一，1～20 個小寫英文字母、數字或減號）</label><input type="text" id="onCode" maxlength="20" autocapitalize="off" placeholder="例如 fmh"></div>
    <div class="field"><label>企業名稱（可以加其他語言）</label>${orgNameRows([])}</div>
    <div class="field"><label>總公司地址（選填，可多筆、多語言）</label>${orgAddrRows([])}</div>
    <div class="err" id="onErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>新增</button></div>`);
  orgRowsBind(d);
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    try{ const r=await api('org',{method:'POST',body:{code:d.querySelector('#onCode').value.trim().toLowerCase(),names:orgReadNames(d),addrs:orgReadAddrs(d)}});
      d.remove(); await orgRefreshOv(); orgSetCur(r.id); orgRenderMain(); toast('已新增企業'); }
    catch(e){ d.querySelector('#onErr').textContent=e.message; }
  });
}
function orgEditDialog(){
  const o=orgData.org;
  const d=openModal(`<h2>編輯企業資料</h2><div class="body">
    <div class="field"><label>企業代碼（全系統唯一；變更後舊的 QR code 失效）</label><input type="text" id="oeCode" maxlength="20" autocapitalize="off" value="${esc(o.code)}"></div>
    <div class="field"><label>企業名稱（各種語言）</label>${orgNameRows(o.names)}</div>
    <div class="field"><label>總公司地址（可多筆、多語言）</label>${orgAddrRows(o.addrs)}</div>
    <div class="grid org-grid">
      <div><label>電話</label><input type="text" id="oeTel" maxlength="60" value="${esc(o.tel)}"></div>
      <div><label>傳真</label><input type="text" id="oeFax" maxlength="60" value="${esc(o.fax)}"></div>
      <div><label>統一編號</label><input type="text" id="oeTax" maxlength="8" value="${esc(o.taxid)}"></div>
      <div class="span2"><label>網站</label><input type="url" id="oeWeb" maxlength="300" placeholder="https://" value="${esc(o.web)}"></div>
      <div><label>Email</label><input type="email" id="oeMail" maxlength="200" value="${esc(o.email)}"></div>
      <div class="span3"><label>說明（選填）</label><textarea id="oeNote" rows="2" maxlength="1000">${esc(o.note)}</textarea></div>
    </div>
    <label class="muted"><input type="checkbox" id="oeOpen" ${o.join_open?'checked':''}> 開放用 QR code 加入</label>
    <p class="muted">分公司與部門在「組織與人員」設定。</p>
    <div class="err" id="oeErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`);
  orgRowsBind(d);
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const q=s=>d.querySelector(s).value.trim();
    const body={code:q('#oeCode').toLowerCase(),names:orgReadNames(d),addrs:orgReadAddrs(d),tel:q('#oeTel'),fax:q('#oeFax'),taxid:q('#oeTax'),web:q('#oeWeb'),email:q('#oeMail'),note:q('#oeNote'),join_open:d.querySelector('#oeOpen').checked,_v:o._v};
    if(body.code!==o.code&&!confirm(`企業代碼改成「${body.code}」後，舊的加入 QR code 會失效，確定？`)) return;
    try{ await api('org/'+o.id,{method:'PUT',body}); d.remove(); await orgLoad(true); await orgRefreshOv(); orgRenderMain(); toast('已儲存企業資料'); }
    catch(e){ d.querySelector('#oeErr').textContent=e.message; if(e.status===409){ await orgLoad(true); } }
  });
}
$('#orgMain').addEventListener('click',e=>{
  const id=e.target.id;
  if(id==='orgEdit') orgEditDialog();
  if(id==='orgLogo'){
    const i=document.createElement('input'); i.type='file'; i.accept='image/jpeg,image/png,image/webp';
    i.onchange=()=>busy(e.target,async()=>{ const f=[...i.files]; if(!f.length||!uploadOk(f,['image'],{maxFiles:1})) return;
      const blob=await compressImage(await loadImageFile(f[0]),600,0.9);
      await api(`org/${orgCur}/logo`,{method:'POST',raw:blob}); await orgLoad(true); await orgRefreshOv(); orgRenderMain(); toast('已更新 logo'); });
    i.click();
  }
  if(id==='orgLogoDel') confirmBox('移除企業 logo？',()=>busy(null,async()=>{ await api(`org/${orgCur}/logo`,{method:'DELETE'}); await orgLoad(true); await orgRefreshOv(); orgRenderMain(); }),'移除');
});
TAB_HOOKS.org={ async enter(){ try{ await orgRenderMain(); }catch(e){ alertBox(e.message); } } };

/* ---------- 加入企業（QR code） ---------- */
async function orgJoin(code,key){
  if(!code||!key) throw new Error('加入連結不完整，請重新掃描 QR code');
  const r=await api('org/join',{method:'POST',body:{code,key}});
  try{ localStorage.removeItem('crm_join'); }catch(e){}
  orgOv=null; orgData=null; await orgInit(); if(typeof mcLoad==='function'&&mc) await mcLoad(true).catch(()=>{});
  alertBox(r.already?`你已經是「${r.org.name||r.org.code}」的人員。`:`已加入「${r.org.name||r.org.code}」！\n到「我的名片 → 編輯名片」可以把名片送公司審查，取得公司認證標章。`);
  if(curTab==='org') orgRenderMain();
}
// 從 /join 頁登入回來：自動問要不要加入
function orgJoinPending(){
  let j=null; try{ j=JSON.parse(localStorage.getItem('crm_join')||'null'); }catch(e){}
  if(!j||!j.c||!j.k) return;
  if(Date.now()-(j.at||0)>2*86400e3){ try{ localStorage.removeItem('crm_join'); }catch(e){} return; }
  confirmBox(`要加入企業「${j.name||j.c}」嗎？（你剛才掃描了這家企業的 QR code）`,()=>busy(null,()=>orgJoin(j.c,j.k)),'加入');
}

/* ============ 公司名片夾 ============ */
function orgKitCard(c){
  const d=c.data||{}, imgs={}; ['photo','img_front','img_back'].forEach(k=>{ if(d[k]) imgs[k]=true; });
  return {slug:c.slug,data:d,imgs,web:{theme:'blue',qr:false},line:{},liff_id:'',
    badge:c.verified&&orgData?{org:orgData.org.name,en:(orgData.org.names.find(n=>n.lang==='en')||{}).name||'',code:orgData.org.code,logo:orgData.org.logo,at:0}:null};
}
const ocLV=ListView($('#ocList'),{id:'org-cards',title:'公司名片夾',sort:{k:'name',dir:1},pageSize:50,mobileView:'cards',empty:'沒有可以看的名片（同事還沒建立名片，或沒有分享給你）。',
  cols:[{k:'_ph',label:'照片',nosort:1,noexp:1,w:56,html:r=>r.data.photo?`<img class="org-ph" src="${esc(thumbUrl(r.data.photo))}" alt="" loading="lazy">`:'<span class="org-ph none">👤</span>'},
    {k:'name',label:'姓名',lock:1,nw:1,val:r=>r.data.name||r.data.ename||'',html:r=>`<b>${esc(r.data.name||r.data.ename||'（未填）')}</b>${r.verified?' <span class="org-ok" title="經公司審查認證">✔</span>':''}${r.self?' <span class="chip sm">我</span>':''}`},
    {k:'ename',label:'英文姓名',m:1,hide:1,val:r=>r.data.ename||''},
    {k:'unit',label:'部門／分公司',val:r=>orgUnitPath(r.unit_id)||r.data.dept||''},
    {k:'title',label:'職稱',val:r=>r.data.title||r.member_title||''},
    {k:'mobile',label:'手機',nw:1,m:1,val:r=>r.data.mobile||''},{k:'tel',label:'電話',nw:1,m:1,val:r=>r.data.tel||''},
    {k:'email',label:'Email',m:1,val:r=>r.data.email||''},{k:'line',label:'LINE',m:1,hide:1,val:r=>r.data.line||''},
    {k:'status',label:'狀態',nw:1,m:1,hide:1,val:r=>r.status+(r.active?'':'（名片停用）')},
    {k:'share',label:'分享',nw:1,m:1,val:r=>r.share?ORG_SHARE[r.share.mode]:''}],
  actions:r=>`${r.published?`<a class="btn sm" href="/share/${esc(r.slug)}" target="_blank" rel="noopener" title="開啟網頁名片">🌐</a> `:''}${r.share?`<button class="btn sm" data-ocshare="${esc(r.email)}">分享設定</button>`:''}`,
  onRow:r=>ocView(r)});
async function ocRender(reset){
  await orgLoad(); orgBar();
  if(!orgData){ ocLV.set([],true); $('#ocStat').textContent='尚未加入企業'; return; }
  const list=await orgLoadCards();
  $('#ocUnit').innerHTML='<option value="">全部部門</option>'+orgData.units.filter(u=>!u.deleted).map(u=>`<option value="${esc(u.id)}">${esc(orgUnitPath(u.id))}</option>`).join('');
  $('#ocUnit').value=ocRender._u||'';
  const q=typeof fuzzyTokens==='function'?fuzzyTokens($('#ocFind').value):[], u=$('#ocUnit').value;
  const rows=list.filter(c=>(!u||c.unit_id===u)&&(!q.length||q.every(t=>fzNorm([c.data.name,c.data.ename,c.data.dept,c.data.title,c.data.mobile,c.data.tel,c.data.email,orgUnitPath(c.unit_id)].join(' ')).includes(t))));
  $('#ocStat').textContent=`共 ${list.length} 張名片`;
  $('#ocMyShare').classList.toggle('hidden',!orgIsMember()||orgOv.mine.org_id!==orgCur);
  ocLV.set(rows,reset);
}
$('#ocFind').addEventListener('input',()=>{ clearTimeout(ocRender._t); ocRender._t=setTimeout(()=>ocRender(true),150); });
$('#ocUnit').addEventListener('change',()=>{ ocRender._u=$('#ocUnit').value; ocRender(true); });
$('#ocList').addEventListener('click',e=>{ const b=e.target.closest('[data-ocshare]'); if(!b) return; e.stopPropagation(); const c=orgCards.find(x=>x.email===b.dataset.ocshare); if(c) orgShareDialog(c.email,c.share,c.data.name||c.data.ename); });
$('#ocMyShare').onclick=()=>busy($('#ocMyShare'),async()=>{ const list=await orgLoadCards(); const c=list.find(x=>x.self);
  if(!c){ alertBox('你還沒有建立「我的名片」。到「我的名片 → 編輯名片」建立後，就可以設定分享。'); return; } orgShareDialog(c.email,c.share,'我'); });
function ocView(c){
  const d=openModal(`<h2>${esc(c.data.name||c.data.ename||'名片')}</h2><div class="body org-wcbox">${MyCardKit.renderWeb(orgKitCard(c),{img:k=>imgUrl(c.data[k]),preview:1})}</div>
    <div class="foot">${c.published?`<a class="btn" href="/share/${esc(c.slug)}" target="_blank" rel="noopener">開啟網頁名片</a>`:'<span class="muted">對方沒有公開網頁名片</span>'}<button class="btn pri" data-x>關閉</button></div>`);
  d.querySelector('.wc-btns')?.remove();
  d.querySelector('[data-x]').onclick=()=>d.remove();
}
async function orgShareDialog(email,share,who){
  const [ppl]=await Promise.all([orgLoadPeople()]);
  const s=share||{mode:'org',groups:[],people:[]}, groups=(orgData.groups||[]).filter(g=>!g.deleted);
  const d=openModal(`<h2>名片分享設定${who?`：${esc(who)}`:''}</h2><div class="body">
    <p class="muted">設定誰可以在「公司名片夾」看到這張名片（本人與公司名片管理員一律看得到）。公開的網頁名片連結不受影響。</p>
    ${Object.entries(ORG_SHARE).map(([k,l])=>`<label class="org-radio"><input type="radio" name="osm" value="${k}" ${s.mode===k?'checked':''}> ${esc(l)}</label>`).join('')}
    <div class="org-sharepick" data-for="groups">${groups.length?groups.map(g=>`<label class="chk"><input type="checkbox" value="${esc(g.id)}" ${s.groups.includes(g.id)?'checked':''}> ${esc(g.name)}</label>`).join(''):'<span class="muted">還沒有群組（公司名片管理員在「分享群組」建立）</span>'}</div>
    <div class="org-sharepick" data-for="people"><input type="search" class="org-pfind" placeholder="搜尋同事">${ppl.filter(p=>p.email!==email).map(p=>`<label class="chk" data-pn="${esc(p.display)}"><input type="checkbox" value="${esc(p.email)}" ${s.people.includes(p.email)?'checked':''}> ${esc(p.display)}</label>`).join('')}</div>
    <div class="err" data-err></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  const sync=()=>{ const m=d.querySelector('input[name=osm]:checked').value; d.querySelectorAll('.org-sharepick').forEach(x=>x.classList.toggle('hidden',x.dataset.for!==m)); };
  d.querySelectorAll('input[name=osm]').forEach(r=>r.onchange=sync); sync();
  d.querySelector('.org-pfind').oninput=e=>{ const t=e.target.value.trim().toLowerCase(); d.querySelectorAll('[data-pn]').forEach(l=>l.classList.toggle('hidden',!!t&&!l.dataset.pn.toLowerCase().includes(t))); };
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const mode=d.querySelector('input[name=osm]:checked').value;
    const pick=f=>[...d.querySelectorAll(`[data-for=${f}] input[type=checkbox]:checked`)].map(i=>i.value);
    try{ await api(`org/${orgCur}/members/${encodeURIComponent(email)}/share`,{method:'PUT',body:{mode,groups:pick('groups'),people:pick('people')}});
      d.remove(); orgCards=null; orgMembers=null; toast('已儲存分享設定'); if(curTab==='orgcards') ocRender(); if(curTab==='orgppl') opRender(); }
    catch(e){ d.querySelector('[data-err]').textContent=e.message; }
  });
}
TAB_HOOKS.orgcards={ async enter(){ try{ orgCards=null; await ocRender(true); }catch(e){ alertBox(e.message); } } };

/* ============ 組織與人員 ============ */
function ouRender(){
  const all=orgData.units, showDel=$('#ouDel').checked, list=all.filter(u=>showDel||!u.deleted);
  const kids=pid=>list.filter(u=>u.parent_id===pid&&(pid===''||list.some(p=>p.id===pid))||(pid===''&&u.parent_id&&!list.some(p=>p.id===u.parent_id))).sort((a,b)=>a.sort-b.sort||a.name.localeCompare(b.name));
  const node=(u,depth)=>`<li class="${u.deleted?'org-del':''}"><span class="org-unit">${u.type==='branch'?'🏢':'🗂️'} <b>${esc(u.name)}</b>${u.names.filter(n=>n.name!==u.name).map(n=>` <span class="muted">${esc(n.name)}</span>`).join('')}
      ${u.type==='branch'&&u.addrs.length?`<span class="muted">（${u.addrs.length} 個地址）</span>`:''}${u.deleted?' <span class="org-off">已刪除</span>':''}
      <span class="org-unit-btns">${u.deleted?`<button class="btn sm" data-ourest="${esc(u.id)}">還原</button>`:`<button class="btn sm" data-ouadd="${esc(u.id)}" title="在底下新增部門">＋ 部門</button><button class="btn sm" data-ouedit="${esc(u.id)}">編輯</button><button class="btn sm danger" data-oudel="${esc(u.id)}">刪除</button>`}</span></span>
      ${depth<8?`<ul>${kids(u.id).map(k=>node(k,depth+1)).join('')}</ul>`:''}</li>`;
  const top=kids('');
  $('#ouTree').innerHTML=top.length?`<ul class="org-tree">${top.map(u=>node(u,0)).join('')}</ul>`:'<p class="muted">還沒有分公司或部門。按右上「＋ 分公司」或「＋ 部門」新增。</p>';
}
function ouEdit(u,type,parent){
  const x=u||{type,names:[],addrs:[],parent_id:parent||'',tel:'',fax:'',sort:0};
  const others=orgData.units.filter(v=>!v.deleted&&(!u||v.id!==u.id));
  const d=openModal(`<h2>${u?'編輯':'新增'}${x.type==='branch'?'分公司／據點':'部門'}</h2><div class="body">
    <div class="field"><label>名稱（各種語言）</label>${orgNameRows(x.names)}</div>
    ${x.type==='branch'?`<div class="field"><label>地址（可多筆、多語言）</label>${orgAddrRows(x.addrs.length?x.addrs:[])}</div>
      <div class="grid org-grid"><div><label>電話</label><input type="text" id="ouTel" maxlength="60" value="${esc(x.tel)}"></div><div><label>傳真</label><input type="text" id="ouFax" maxlength="60" value="${esc(x.fax)}"></div></div>`:''}
    <div class="grid org-grid"><div class="span2"><label>上層單位</label><select id="ouParent"><option value="">（最上層）</option>${others.map(v=>`<option value="${esc(v.id)}" ${v.id===x.parent_id?'selected':''}>${esc(orgUnitPath(v.id))}</option>`).join('')}</select></div>
      <div><label>順序（數字小的排前面）</label><input type="number" id="ouSort" value="${x.sort||0}"></div></div>
    <div class="err" id="ouErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${u?'儲存':'新增'}</button></div>`);
  orgRowsBind(d);
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const body={type:x.type,names:orgReadNames(d),addrs:x.type==='branch'?orgReadAddrs(d):[],parent_id:d.querySelector('#ouParent').value,sort:Number(d.querySelector('#ouSort').value)||0,
      tel:d.querySelector('#ouTel')?d.querySelector('#ouTel').value.trim():'',fax:d.querySelector('#ouFax')?d.querySelector('#ouFax').value.trim():'',_v:x._v};
    try{ const r=await api(`org/${orgCur}/units${u?'/'+u.id:''}`,{method:u?'PUT':'POST',body}); orgData.units=r.units; d.remove(); ouRender(); opRender(); toast(u?'已儲存':'已新增'); }
    catch(e){ d.querySelector('#ouErr').textContent=e.message; }
  });
}
$('#ouNewBranch').onclick=()=>ouEdit(null,'branch');
$('#ouNewDept').onclick=()=>ouEdit(null,'dept');
$('#ouDel').onchange=()=>ouRender();
$('#ouTree').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  const u=id=>orgData.units.find(x=>x.id===id);
  if(b.dataset.ouedit) ouEdit(u(b.dataset.ouedit));
  if(b.dataset.ouadd) ouEdit(null,'dept',b.dataset.ouadd);
  if(b.dataset.oudel) confirmBox(`刪除「${u(b.dataset.oudel).name}」？（只做刪除標記，可以還原；底下的部門會一起隱藏）`,()=>busy(null,async()=>{ orgData.units=(await api(`org/${orgCur}/units/${b.dataset.oudel}`,{method:'DELETE'})).units; ouRender(); }),'刪除');
  if(b.dataset.ourest) busy(b,async()=>{ orgData.units=(await api(`org/${orgCur}/units/${b.dataset.ourest}/restore`,{method:'POST',body:{}})).units; ouRender(); });
});
const ORG_VIA={seed:'v1.21.0 現有帳號',qr:'掃描 QR code',added:'管理員加入',apply:'公司申請確認',moved:'系統管理員更改公司',register:'申請帳號時加入'};
const ORG_ACCT={approved:'',pending:'帳號待核准',rejected:'帳號未通過',disabled:'帳號停用'};
const opLV=ListView($('#opList'),{id:'org-members',title:'企業人員',sort:{k:'display',dir:1},pageSize:50,mobileView:'cards',empty:'沒有符合的人員。',
  rowClass:r=>r.deleted?'org-del':'',
  cols:[{k:'display',label:'姓名',lock:1,nw:1,html:r=>`<b>${esc(r.display||r.username||r.email)}</b>${r.role==='admin'?' <span class="chip sm" title="公司名片管理員">管理員</span>':''}${r.deleted?' <span class="org-off">已移除</span>':''}`},
    {k:'username',label:'帳號',nw:1,m:1,val:r=>(r.username||r.email)+(ORG_ACCT[r.account]?`（${ORG_ACCT[r.account]}）`:'')},
    {k:'unit',label:'部門／分公司',val:r=>orgUnitPath(r.unit_id)},
    {k:'title',label:'職稱'},{k:'emp_no',label:'員工編號',nw:1,m:1},
    {k:'status',label:'狀態',nw:1,val:r=>{ const s=orgStatus(r.status_id); return s?s.name+(s.card_active?'':'（名片停用）'):''; },html:r=>orgStChip(orgStatus(r.status_id))},
    {k:'review',label:'名片審查',nw:1,m:1,val:r=>ORG_RV[r.review]||''},
    {k:'share',label:'分享',nw:1,m:1,hide:1,val:r=>ORG_SHARE[r.share.mode]},
    {k:'phone',label:'電話',m:1,hide:1},{k:'email',label:'Email',m:1,hide:1},{k:'note',label:'備註',m:1,hide:1},
    {k:'joined_at',label:'加入時間',nw:1,m:1,hide:1,val:r=>fmtTime(r.joined_at),sort:r=>r.joined_at},
    {k:'join_via',label:'加入方式',nw:1,m:1,hide:1,val:r=>ORG_VIA[r.join_via]||r.join_via},
    {k:'left_at',label:'離職時間',nw:1,m:1,hide:1,val:r=>r.left_at?fmtTime(r.left_at):'',sort:r=>r.left_at}],
  actions:r=>r.deleted?`<button class="btn sm" data-oprest="${esc(r.email)}">還原</button>`:`<button class="btn sm" data-opedit="${esc(r.email)}">編輯</button> <button class="btn sm danger" data-opdel="${esc(r.email)}">移除</button>`,
  onRow:r=>{ if(!r.deleted) opEdit(r); }});
async function opRender(reset){
  if(curTab!=='orgppl'||!orgData) return;
  const list=await orgLoadMembers(), q=typeof fuzzyTokens==='function'?fuzzyTokens($('#opFind').value):[], st=$('#opStatus').value, del=$('#opDel').checked;
  const keep=$('#opStatus').value;
  $('#opStatus').innerHTML='<option value="">全部狀態</option>'+orgData.statuses.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}${s.deleted?'（已刪除）':''}</option>`).join('');
  $('#opStatus').value=keep;
  const rows=list.filter(m=>(del||!m.deleted)&&(!st||m.status_id===st)&&(!q.length||q.every(t=>fzNorm([m.display,m.username,m.email,m.title,m.emp_no,orgUnitPath(m.unit_id),m.note].join(' ')).includes(t))));
  $('#opStat').textContent=`共 ${list.filter(m=>!m.deleted).length} 人${list.some(m=>m.deleted)?`（另有 ${list.filter(m=>m.deleted).length} 人已移除）`:''}`;
  opLV.set(rows,reset);
}
$('#opFind').addEventListener('input',()=>{ clearTimeout(opRender._t); opRender._t=setTimeout(()=>opRender(true),150); });
$('#opStatus').onchange=()=>opRender(true); $('#opDel').onchange=()=>opRender(true);
$('#opList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return; e.stopPropagation();
  const m=email=>orgMembers.find(x=>x.email===email);
  if(b.dataset.opedit) opEdit(m(b.dataset.opedit));
  if(b.dataset.opdel){ const x=m(b.dataset.opdel); confirmBox(`從企業移除「${x.display||x.email}」？\n只做移除標記，資料保留、可以還原。\n（人員離職請改用「編輯 → 狀態：已離職」，名片才會停用。）`,()=>busy(null,async()=>{
    await api(`org/${orgCur}/members/${encodeURIComponent(x.email)}`,{method:'DELETE'}); await orgLoadMembers(true); opRender(); toast('已移除'); }),'移除'); }
  if(b.dataset.oprest) busy(b,async()=>{ await api(`org/${orgCur}/members/${encodeURIComponent(b.dataset.oprest)}/restore`,{method:'POST',body:{}}); await orgLoadMembers(true); opRender(); toast('已還原'); });
});
function opEdit(m){
  const units=orgData.units.filter(u=>!u.deleted), sts=orgData.statuses.filter(s=>!s.deleted||s.id===m.status_id);
  const d=openModal(`<h2>人員資料：${esc(m.display||m.email)}</h2><div class="body">
    <p class="muted">帳號：${esc(m.username||m.email)}${ORG_ACCT[m.account]?`（${ORG_ACCT[m.account]}）`:''}　加入：${esc(fmtTime(m.joined_at))}（${esc(ORG_VIA[m.join_via]||m.join_via)}）</p>
    <div class="grid org-grid">
      <div><label>姓名</label><input type="text" id="opDisp" maxlength="50" value="${esc(m.display)}"></div>
      <div class="span2"><label>部門／分公司</label><select id="opUnit"><option value="">（未指定）</option>${units.map(u=>`<option value="${esc(u.id)}" ${u.id===m.unit_id?'selected':''}>${esc(orgUnitPath(u.id))}</option>`).join('')}</select></div>
      <div><label>職稱</label><input type="text" id="opTitle" maxlength="60" value="${esc(m.title)}"></div>
      <div><label>員工編號</label><input type="text" id="opEmp" maxlength="30" value="${esc(m.emp_no)}"></div>
      <div><label>電話</label><input type="text" id="opPhone" maxlength="50" value="${esc(m.phone)}"></div>
      <div class="span2"><label>狀態</label><select id="opSt">${sts.map(s=>`<option value="${esc(s.id)}" ${s.id===m.status_id?'selected':''}>${esc(s.name)}${s.card_active?'':'（名片停用）'}${s.deleted?'（已刪除）':''}</option>`).join('')}</select></div>
      <div><label>&nbsp;</label><label class="muted"><input type="checkbox" id="opRole" ${m.role==='admin'?'checked':''}> 公司名片管理員</label></div>
      <div class="span3"><label>備註</label><input type="text" id="opNote" maxlength="500" value="${esc(m.note)}"></div>
    </div>
    <div id="opStWarn"></div>
    <div class="err" id="opErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`);
  const warn=()=>{ const s=orgStatus(d.querySelector('#opSt').value); d.querySelector('#opStWarn').innerHTML=s&&!s.card_active?`<div class="notice">「${esc(s.name)}」是名片停用的狀態：儲存後，這個人的網頁名片與 LINE 名片會顯示「此名片已停用」，公司認證標章也會消失。</div>`:''; };
  d.querySelector('#opSt').onchange=warn; warn();
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const q=s=>d.querySelector(s).value.trim();
    try{ await api(`org/${orgCur}/members/${encodeURIComponent(m.email)}`,{method:'PUT',body:{display:q('#opDisp'),unit_id:q('#opUnit'),title:q('#opTitle'),emp_no:q('#opEmp'),phone:q('#opPhone'),
        status_id:q('#opSt'),role:d.querySelector('#opRole').checked?'admin':'member',note:q('#opNote'),_v:m._v}});
      d.remove(); await orgLoadMembers(true); opRender(); if(m.email===myEmail) orgRefreshOv(); toast('已儲存'); }
    catch(e){ d.querySelector('#opErr').textContent=e.message; if(e.status===409) await orgLoadMembers(true); }
  });
}
$('#opAdd').onclick=()=>{
  const d=openModal(`<h2>加入人員</h2><div class="body">
    <p class="muted">輸入對方的帳號名稱或 Email（對方需要先有帳號）。還沒有帳號的人，請他掃描「📱 加入 QR code」，申請帳號時會一併加入。</p>
    <div class="field"><label>帳號名稱或 Email</label><input type="text" id="opWho" maxlength="200" autocapitalize="off"></div>
    <label class="muted"><input type="checkbox" id="opWhoAdm"> 設為公司名片管理員</label>
    <div class="err" id="opWErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>加入</button></div>`,1);
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    try{ await api(`org/${orgCur}/members`,{method:'POST',body:{who:d.querySelector('#opWho').value.trim(),role:d.querySelector('#opWhoAdm').checked?'admin':'member'}});
      d.remove(); await orgLoadMembers(true); orgPeople=null; opRender(); toast('已加入'); }
    catch(e){ d.querySelector('#opWErr').textContent=e.message; }
  });
};
$('#opQr').onclick=()=>{ const d=openModal(`<h2>加入 QR code</h2><div class="body" id="opQrBox"></div><div class="foot"><button class="btn pri" data-x>關閉</button></div>`); orgQrRender(d.querySelector('#opQrBox')); d.querySelector('[data-x]').onclick=()=>d.remove(); };
TAB_HOOKS.orgppl={ async enter(){ try{ await orgLoad(); orgBar(); if(!orgData) return; ouRender(); orgMembers=null; await opRender(true); }catch(e){ alertBox(e.message); } } };

/* ============ 名片審查 ============ */
const orvLV=ListView($('#orvList'),{id:'org-review',title:'名片審查',sort:{k:'rv_req_at',dir:-1},pageSize:50,mobileView:'cards',empty:'沒有符合的名片。',
  cols:[{k:'_ph',label:'照片',nosort:1,noexp:1,w:56,html:r=>r.card&&r.card.photo?`<img class="org-ph" src="${esc(thumbUrl(r.card.photo))}" alt="" loading="lazy">`:'<span class="org-ph none">👤</span>'},
    {k:'display',label:'人員',lock:1,nw:1,val:r=>r.display||r.username||r.email},
    {k:'name',label:'名片姓名',nw:1,val:r=>r.card?r.card.name:'（尚未建立名片）'},
    {k:'title',label:'名片職稱',m:1,val:r=>r.card?[r.card.dept,r.card.title].filter(Boolean).join(' '):''},
    {k:'company',label:'名片公司',m:1,val:r=>r.card?r.card.company:''},
    {k:'review',label:'審查狀態',nw:1,val:r=>ORG_RV[r.review]||'',html:r=>`<span class="org-rv org-rv-${esc(r.review||'none')}">${esc(ORG_RV[r.review]||'')}</span>`},
    {k:'rv_req_at',label:'送審時間',nw:1,m:1,val:r=>r.rv_req_at?fmtTime(r.rv_req_at):'',sort:r=>r.rv_req_at},
    {k:'rv_at',label:'審查時間',nw:1,m:1,val:r=>r.rv_at?fmtTime(r.rv_at):'',sort:r=>r.rv_at},
    {k:'rv_note',label:'退回原因',m:1,hide:1},
    {k:'status',label:'人員狀態',nw:1,m:1,hide:1,val:r=>{ const s=orgStatus(r.status_id); return s?s.name:''; }}],
  actions:r=>r.card?`<button class="btn sm pri" data-orv="${esc(r.email)}">審查</button>`:'',
  onRow:r=>{ if(r.card) orvOpen(r.email); }});
async function orvRender(reset){
  if(curTab!=='orgrev'||!orgData) return;
  const list=(await orgLoadMembers()).filter(m=>!m.deleted), f=$('#orvState').value;
  const rows=list.filter(m=>!f||(f==='none'?!m.review:m.review===f));
  const n=list.filter(m=>m.review==='pending').length;
  $('#orvStat').textContent=`待審查 ${n} 張`;
  orgOv.pending=n; orgNav();
  orvLV.set(rows,reset);
}
$('#orvState').onchange=()=>orvRender(true);
$('#orvList').addEventListener('click',e=>{ const b=e.target.closest('[data-orv]'); if(!b) return; e.stopPropagation(); orvOpen(b.dataset.orv); });
async function orvOpen(email){
  const [members,cardsList]=await Promise.all([orgLoadMembers(true),orgLoadCards(true)]);
  const m=members.find(x=>x.email===email), c=cardsList.find(x=>x.email===email);
  if(!m||!c){ alertBox('找不到這張名片'); return; }
  const s=orgStatus(m.status_id), off=s&&!s.card_active;
  const d=openModal(`<h2>名片審查：${esc(m.display||m.email)}</h2><div class="body">
    <div class="org-rvhead"><span class="org-rv org-rv-${esc(m.review||'none')}">${esc(ORG_RV[m.review]||'')}</span>
      ${m.rv_req_at?`<span class="muted">送審：${esc(fmtTime(m.rv_req_at))}</span>`:''}${m.rv_at?`<span class="muted">上次審查：${esc(fmtTime(m.rv_at))}</span>`:''}</div>
    ${off?`<div class="notice">這個人的狀態是「${esc(s.name)}」（名片停用），不能核准。</div>`:''}
    <p class="muted">請確認姓名、職稱、部門、電話、Email、地址都正確，而且是公司的正式資料。核准後網頁名片與 LINE 名片會顯示「✔ ${esc(orgData.org.name)} 認證名片」。</p>
    <div class="org-wcbox">${MyCardKit.renderWeb({...orgKitCard(c),badge:null},{img:k=>imgUrl(c.data[k]),preview:1})}</div>
    <div class="field"><label>退回原因（退回時必填，對方會在「編輯名片」看到）</label><input type="text" id="orvNote" maxlength="300" value="${esc(m.review==='rejected'?m.rv_note:'')}"></div>
    <div class="err" id="orvErr"></div></div>
    <div class="foot">${m.review==='approved'||m.review==='changed'?'<button class="btn danger" data-rvoff>撤銷標章</button>':''}<span class="spacer"></span><button class="btn" data-n>取消</button><button class="btn danger" data-rvno>退回</button><button class="btn pri" data-rvok ${off?'disabled':''}>✔ 核准</button></div>`);
  d.querySelector('.wc-btns')?.remove();
  d.querySelector('[data-n]').onclick=()=>d.remove();
  const send=(ok)=>busy(d.querySelector(ok?'[data-rvok]':'[data-rvno]'),async()=>{
    try{ await api(`org/${orgCur}/review/${encodeURIComponent(email)}`,{method:'PUT',body:{ok,note:d.querySelector('#orvNote').value.trim(),_cv:m.card._cv}});
      d.remove(); orgMembers=null; orgCards=null; await orvRender(); toast(ok?'已核准，名片會顯示公司認證標章':'已退回'); if(email===myEmail&&typeof mcLoad==='function') mcLoad(true).catch(()=>{}); }
    catch(e){ d.querySelector('#orvErr').textContent=e.message; }
  });
  d.querySelector('[data-rvok]').onclick=()=>send(true);
  d.querySelector('[data-rvno]').onclick=()=>send(false);
  const off2=d.querySelector('[data-rvoff]');
  if(off2) off2.onclick=()=>confirmBox('撤銷這張名片的公司認證標章？',()=>busy(null,async()=>{ await api(`org/${orgCur}/review/${encodeURIComponent(email)}`,{method:'DELETE'}); d.remove(); orgMembers=null; await orvRender(); toast('已撤銷標章'); }),'撤銷');
}
TAB_HOOKS.orgrev={ async enter(){ try{ await orgLoad(); orgBar(); orgMembers=null; await orvRender(true); }catch(e){ alertBox(e.message); } } };

/* ============ 人員狀態管理（CRUD，刪除只做標記） ============ */
const ORG_COLORS=[['gray','灰'],['blue','藍'],['green','綠'],['orange','橘'],['red','紅'],['purple','紫'],['teal','青']];
const osLV=ListView($('#osList'),{id:'org-statuses',title:'人員狀態',sort:{k:'sort',dir:1},pageSize:50,empty:'還沒有人員狀態。',
  rowClass:r=>r.deleted?'org-del':'',
  cols:[{k:'sort',label:'順序',nw:1,sort:r=>String(r.sort).padStart(8,'0')},
    {k:'name',label:'狀態名稱',lock:1,html:r=>`<span class="st st-${esc(r.color)}">${esc(r.name)}</span>${r.deleted?' <span class="org-off">已刪除</span>':''}`},
    {k:'card_active',label:'名片',nw:1,val:r=>r.card_active?'有效':'停用',html:r=>r.card_active?'✓ 有效':'<span class="org-off">停用</span>'},
    {k:'n',label:'人數',nw:1,sort:r=>String(r.n).padStart(6,'0')},
    {k:'note',label:'說明'}],
  actions:r=>r.deleted?`<button class="btn sm" data-osrest="${esc(r.id)}">還原</button>`:`<button class="btn sm" data-osedit="${esc(r.id)}">編輯</button> <button class="btn sm danger" data-osdel="${esc(r.id)}">刪除</button>`,
  onRow:r=>{ if(!r.deleted) osEdit(r); }});
async function osRender(reset){
  if(curTab!=='orgstat'||!orgData) return;
  const ms=await orgLoadMembers(), del=$('#osDel').checked;
  const rows=orgData.statuses.filter(s=>del||!s.deleted).map(s=>({...s,n:ms.filter(m=>!m.deleted&&m.status_id===s.id).length}));
  $('#osStat').textContent=`共 ${orgData.statuses.filter(s=>!s.deleted).length} 種狀態`;
  osLV.set(rows,reset);
}
$('#osDel').onchange=()=>osRender(true);
$('#osNew').onclick=()=>osEdit(null);
$('#osList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return; e.stopPropagation();
  const s=orgStatus(b.dataset.osedit||b.dataset.osdel||b.dataset.osrest);
  if(b.dataset.osedit) osEdit(s);
  if(b.dataset.osdel) confirmBox(`刪除人員狀態「${s.name}」？\n只做刪除標記，可以還原。已經是這個狀態的人保持原狀，新加入的人不會用到它。`,()=>busy(null,async()=>{ orgData.statuses=(await api(`org/${orgCur}/statuses/${s.id}`,{method:'DELETE'})).statuses; osRender(); toast('已刪除（可還原）'); }),'刪除');
  if(b.dataset.osrest) busy(b,async()=>{ orgData.statuses=(await api(`org/${orgCur}/statuses/${s.id}/restore`,{method:'POST',body:{}})).statuses; osRender(); toast('已還原'); });
});
function osEdit(s){
  const x=s||{name:'',color:'blue',card_active:true,sort:orgData.statuses.reduce((m,v)=>Math.max(m,v.sort),0)+10,note:''};
  const d=openModal(`<h2>${s?'編輯人員狀態':'新增人員狀態'}</h2><div class="body">
    <div class="field"><label>狀態名稱</label><input type="text" id="osName" maxlength="30" value="${esc(x.name)}" placeholder="例如：試用期、外派"></div>
    <div class="field"><label>顏色</label><select id="osColor">${ORG_COLORS.map(([c,l])=>`<option value="${c}" ${x.color===c?'selected':''}>${l}</option>`).join('')}</select> <span id="osPrev"></span></div>
    <label class="muted"><input type="checkbox" id="osAct" ${x.card_active?'checked':''}> 名片有效（取消勾選＝這個狀態的人名片停用，例如已離職）</label>
    <div class="field"><label>順序（數字小的排前面；新加入的人預設用最前面、名片有效的狀態）</label><input type="number" id="osSort" value="${x.sort}"></div>
    <div class="field"><label>說明（選填）</label><input type="text" id="osNote" maxlength="300" value="${esc(x.note)}"></div>
    <div class="err" id="osErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${s?'儲存':'新增'}</button></div>`,1);
  const prev=()=>{ d.querySelector('#osPrev').innerHTML=`<span class="st st-${d.querySelector('#osColor').value}">${esc(d.querySelector('#osName').value||'預覽')}</span>`; };
  d.querySelector('#osColor').onchange=prev; d.querySelector('#osName').oninput=prev; prev();
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const body={name:d.querySelector('#osName').value.trim(),color:d.querySelector('#osColor').value,card_active:d.querySelector('#osAct').checked,sort:Number(d.querySelector('#osSort').value)||0,note:d.querySelector('#osNote').value.trim(),_v:x._v};
    try{ orgData.statuses=(await api(`org/${orgCur}/statuses${s?'/'+s.id:''}`,{method:s?'PUT':'POST',body})).statuses; d.remove(); osRender(); toast(s?'已儲存':'已新增'); }
    catch(e){ d.querySelector('#osErr').textContent=e.message; }
  });
}
TAB_HOOKS.orgstat={ async enter(){ try{ await orgLoad(true); orgBar(); orgMembers=null; await osRender(true); }catch(e){ alertBox(e.message); } } };

/* ============ 分享群組 ============ */
const ogLV=ListView($('#ogList'),{id:'org-groups',title:'分享群組',sort:{k:'name',dir:1},pageSize:50,empty:'還沒有群組。按右上「＋ 新增群組」。',
  rowClass:r=>r.deleted?'org-del':'',
  cols:[{k:'name',label:'群組名稱',lock:1,html:r=>`<b>${esc(r.name)}</b>${r.deleted?' <span class="org-off">已刪除</span>':''}`},
    {k:'n',label:'人數',nw:1,val:r=>String(r.members.length),sort:r=>String(r.members.length).padStart(6,'0')},
    {k:'who',label:'成員',val:r=>r.members.map(e=>{ const m=(orgMembers||[]).find(x=>x.email===e); return m?(m.display||m.username||e):e; }).join('、')},
    {k:'note',label:'說明',m:1}],
  actions:r=>r.deleted?`<button class="btn sm" data-ogrest="${esc(r.id)}">還原</button>`:`<button class="btn sm" data-ogedit="${esc(r.id)}">編輯</button> <button class="btn sm danger" data-ogdel="${esc(r.id)}">刪除</button>`,
  onRow:r=>{ if(!r.deleted) ogEdit(r); }});
async function ogRender(reset){
  if(curTab!=='orggrp'||!orgData) return;
  await orgLoadMembers();
  const del=$('#ogDel').checked, list=orgData.groups||[];
  $('#ogStat').textContent=`共 ${list.filter(g=>!g.deleted).length} 個群組`;
  ogLV.set(list.filter(g=>del||!g.deleted),reset);
}
$('#ogDel').onchange=()=>ogRender(true);
$('#ogNew').onclick=()=>ogEdit(null);
$('#ogList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return; e.stopPropagation();
  const g=orgData.groups.find(x=>x.id===(b.dataset.ogedit||b.dataset.ogdel||b.dataset.ogrest));
  if(b.dataset.ogedit) ogEdit(g);
  if(b.dataset.ogdel) confirmBox(`刪除群組「${g.name}」？（只做刪除標記，可以還原；分享給這個群組的名片，群組成員就看不到了）`,()=>busy(null,async()=>{ orgData.groups=(await api(`org/${orgCur}/groups/${g.id}`,{method:'DELETE'})).groups; ogRender(); }),'刪除');
  if(b.dataset.ogrest) busy(b,async()=>{ orgData.groups=(await api(`org/${orgCur}/groups/${g.id}/restore`,{method:'POST',body:{}})).groups; ogRender(); });
});
function ogEdit(g){
  const x=g||{name:'',note:'',members:[]}, ms=orgMembers.filter(m=>!m.deleted);
  const d=openModal(`<h2>${g?'編輯群組':'新增群組'}</h2><div class="body">
    <div class="field"><label>群組名稱</label><input type="text" id="ogName" maxlength="40" value="${esc(x.name)}" placeholder="例如：業務部、主管"></div>
    <div class="field"><label>說明（選填）</label><input type="text" id="ogNote" maxlength="300" value="${esc(x.note)}"></div>
    <div class="field"><label>成員（<span id="ogN">${x.members.length}</span> 人）</label><input type="search" class="org-pfind" placeholder="搜尋人員">
      <div class="org-sharepick">${ms.map(m=>`<label class="chk" data-pn="${esc([m.display,m.username,orgUnitPath(m.unit_id)].join(' '))}"><input type="checkbox" value="${esc(m.email)}" ${x.members.includes(m.email)?'checked':''}> ${esc(m.display||m.username||m.email)} <span class="muted">${esc(orgUnitPath(m.unit_id))}</span></label>`).join('')}</div></div>
    <div class="err" id="ogErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${g?'儲存':'新增'}</button></div>`,1);
  d.querySelector('.org-pfind').oninput=e=>{ const t=e.target.value.trim().toLowerCase(); d.querySelectorAll('[data-pn]').forEach(l=>l.classList.toggle('hidden',!!t&&!l.dataset.pn.toLowerCase().includes(t))); };
  d.addEventListener('change',()=>{ d.querySelector('#ogN').textContent=d.querySelectorAll('.org-sharepick input:checked').length; });
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const body={name:d.querySelector('#ogName').value.trim(),note:d.querySelector('#ogNote').value.trim(),members:[...d.querySelectorAll('.org-sharepick input:checked')].map(i=>i.value),_v:x._v};
    try{ orgData.groups=(await api(`org/${orgCur}/groups${g?'/'+g.id:''}`,{method:g?'PUT':'POST',body})).groups; d.remove(); ogRender(); toast(g?'已儲存':'已新增'); }
    catch(e){ d.querySelector('#ogErr').textContent=e.message; }
  });
}
TAB_HOOKS.orggrp={ async enter(){ try{ await orgLoad(true); orgBar(); orgMembers=null; await ogRender(true); }catch(e){ alertBox(e.message); } } };

/* ============ 我的名片 → 編輯名片：公司認證 ============ */
function meRenderOrg(){
  const box=$('#meOrg'); if(!box) return;
  const s=mcOrg;
  // 還沒加入企業，或已被原公司移除：顯示公司申請（v1.24.0）
  if(!s||!s.org||s.removed||s.org.def){
    box.innerHTML=(s&&s.disabled?`<div class="notice warn">你的名片已被公司停用（狀態：${esc(s.status.name)}）。網頁名片與 LINE 名片會顯示「此名片已停用」。</div>`:'')+oaMineHtml();
    oaMineBind();
    return;
  }
  const o=s.org, rv=s.review||'';
  let st='';
  if(s.disabled) st=`<div class="notice warn">「${esc(o.name)}」已停用你的名片（狀態：${esc(s.status.name)}）。網頁名片與 LINE 名片會顯示「此名片已停用」，請洽公司名片管理員。</div>`;
  else if(s.verified) st=`<div class="ok-box">✔ 已通過公司審查（${esc(new Date(s.rv_at).toLocaleDateString('zh-TW'))}），網頁名片與 LINE 名片會顯示「${esc(o.name)} 認證名片」標章。<br><span class="muted">修改名片內容後標章會消失，需要重新送審。</span></div>`;
  else if(rv==='pending') st=`<div class="notice">已於 ${esc(fmtTime(s.rv_req_at))} 送公司審查，等公司名片管理員確認。</div>`;
  else if(rv==='changed') st='<div class="notice">名片內容在核准後修改過，公司認證標章已暫停顯示。確認內容正確後請重新送審。</div>';
  else if(rv==='rejected') st=`<div class="notice warn">公司退回了你的名片${s.rv_note?`：${esc(s.rv_note)}`:''}。修改後可以重新送審。</div>`;
  else st='<p class="muted">名片還沒有送公司審查。送審通過後，網頁名片與 LINE 名片會顯示公司的防偽標章。</p>';
  const canSend=!s.disabled&&!s.verified&&rv!=='pending';
  box.innerHTML=`<h3 class="h">公司認證</h3><div class="org-cur">${o.logo?`<img src="/api/public/org-logo/${esc(o.id)}?v=${esc(o.logo_v)}" alt="">`:'<span class="org-nologo">🏛️</span>'}<b>${esc(o.name)}</b>
      ${s.status&&s.status.name?`<span class="st st-${esc(s.status.color||'gray')}">${esc(s.status.name)}</span>`:''}</div>${st}
    <div class="toolbar mc-actions">${canSend?'<button type="button" class="btn pri" id="meOrgSend">送公司審查</button>':''}<button type="button" class="btn" id="meOrgFill">套用公司資料</button></div>`;
}
$('#meOrg').addEventListener('click',e=>{
  if(e.target.id==='meOrgSend') busy(e.target,async()=>{
    if(meDirty){ alertBox('名片有尚未儲存的修改，請先按「儲存」再送審。'); return; }
    await api(`org/${mcOrg.org.id}/review`,{method:'POST',body:{}}); await mcLoad(true); meRenderOrg(); toast('已送公司審查');
  });
  if(e.target.id==='meOrgFill') busy(e.target,()=>meOrgFill());
});
// 套用公司資料：選地點（總公司／分公司）與語言，把公司名稱、英文名稱、地址、電話、傳真、網站、統一編號填進表單（還沒儲存）
async function meOrgFill(){
  const r=await api('org/'+encodeURIComponent(mcOrg.org.id)), o=r.org, locs=[{id:'',name:'總公司',addrs:o.addrs,tel:o.tel,fax:o.fax},...r.units.filter(u=>u.type==='branch'&&!u.deleted)];
  const langs=r.langs||ORG_LANGS_DEF;
  const d=openModal(`<h2>套用公司資料</h2><div class="body">
    <div class="field"><label>地點</label><select id="mfLoc">${locs.map((l,i)=>`<option value="${i}">${esc(l.name)}</option>`).join('')}</select></div>
    <div class="field"><label>地址</label><select id="mfAddr"></select></div>
    <div class="field"><label>名片上的公司名稱</label><select id="mfName">${o.names.map((n,i)=>`<option value="${i}">${esc(langs[n.lang]||n.lang)}：${esc(n.name)}</option>`).join('')}</select></div>
    <p class="muted">會把公司名稱、英文名稱、地址、電話、傳真、網站、統一編號填進表單（空白的不會蓋掉你原本填的），確認後再按「儲存」。</p></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>套用</button></div>`,1);
  const fillAddr=()=>{ const l=locs[+d.querySelector('#mfLoc').value]; d.querySelector('#mfAddr').innerHTML=(l.addrs.length?l.addrs:[{lang:'',addr:''}]).map((a,i)=>`<option value="${i}">${a.addr?`${esc(langs[a.lang]||a.lang)}${a.label?'・'+esc(a.label):''}：${esc(a.addr)}`:'（沒有地址）'}</option>`).join(''); };
  d.querySelector('#mfLoc').onchange=fillAddr; fillAddr();
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>{
    const l=locs[+d.querySelector('#mfLoc').value], a=l.addrs[+d.querySelector('#mfAddr').value], n=o.names[+d.querySelector('#mfName').value]||{};
    const en=o.names.find(x=>x.lang==='en')||{};
    const set={company:n.name,abbr:n.lang==='en'?(n.abbr||''):(en.name||en.abbr||''),addr:a?a.addr:'',tel:l.tel||o.tel,fax:l.fax||o.fax,web:o.web,taxid:o.taxid};
    const fm=$('#meForm');
    Object.entries(set).forEach(([k,v])=>{ if(v&&fm.elements[k]) fm.elements[k].value=v; });
    meDirty=true; $('#meState').textContent='有尚未儲存的修改'; d.remove(); toast('已套用，請確認後按「儲存」');
  };
}
