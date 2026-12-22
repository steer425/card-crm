'use strict';
/* v1.24.0 公司申請確認（rules.md §17）
   - 申請人（還沒加入企業）：做好「我的名片」→ 編輯名片上方選公司 → 送出申請；確認前名片標示「名片確認中」
   - 公司名片管理員：「企業 → 公司申請確認」看名片、確認身分、設定人員狀態與部門；或否決（名片暫停瀏覽）、解除暫停
   依賴 app.js、org.js（orgData、orgLoad、orgBar、orgKitCard、orgUnitPath…）、mycard.js（mc、mcOrg、mcApply、mcLoad）、mycard-kit.js。 */

/* ============ 申請人：我的名片 → 編輯名片 ============ */
// 回傳 html；由 meRenderOrg 在「還沒加入企業」時呼叫
function oaMineHtml(){
  const a=mcApply; let st='';
  if(a&&a.hold) st+=`<div class="notice warn"><b>名片確認中：暫停瀏覽</b><br>「${esc(a.rejected.org)}」沒有通過你的公司申請${a.rejected.reply?`：${esc(a.rejected.reply)}`:''}。別人打開你的網頁名片只會看到「名片確認中」。修正名片後可以重新申請，公司確認通過才會恢復。</div>`;
  if(a&&a.state==='pending') st+=`<div class="notice"><b>名片確認中</b>：已於 ${esc(fmtTime(a.req_at))} 向「${esc(a.org.name)}」送出申請，等該公司的名片管理員確認你的身分。</div>`;
  if(mcOrg&&mcOrg.org&&mcOrg.org.def&&!st) st=`<p class="muted">你目前屬於預設公司「${esc(mcOrg.org.name)}」。</p>`;
  return `<h3 class="h">公司申請確認</h3>${st}
    ${a&&a.state==='pending'?'<div class="toolbar mc-actions"><button type="button" class="btn" id="oaCancel">取消申請</button></div>'
      :`<p class="muted">名片做好並儲存後，選擇你的公司送出申請。公司名片管理員確認你的身分後，你就會加入公司；確認前看不到公司的客戶名片。也可以掃描公司提供的企業 QR code 直接加入。</p>
    <div class="oa-form"><div><label for="oaOrg">公司</label><select id="oaOrg"><option value="">載入中…</option></select></div>
      <div class="oa-note"><label for="oaNote">說明（選填，例如部門、到職日、主管姓名）</label><input type="text" id="oaNote" maxlength="300"></div>
      <button type="button" class="btn pri" id="oaSend">送請公司確認</button></div>`}`;
}
async function oaMineBind(){
  const sel=$('#oaOrg'); if(!sel) return;
  try{ const r=await api('org/apply'); if(!sel.isConnected) return;
    sel.innerHTML='<option value="">請選擇公司</option>'+r.orgs.map(o=>`<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
  }catch(e){ sel.innerHTML='<option value="">讀取公司清單失敗，請重新整理</option>'; }
}
$('#meOrg').addEventListener('click',e=>{
  if(e.target.id==='oaSend'){
    if(meDirty){ alertBox('名片有尚未儲存的修改，請先按「儲存」再送出申請。'); return; }
    if(!$('#oaOrg').value){ alertBox('請選擇公司'); return; }
    busy(e.target,async()=>{ mcApply=(await api('org/apply',{method:'POST',body:{org_id:$('#oaOrg').value,note:$('#oaNote').value.trim()}})).apply; meRenderOrg(); toast('已送出，等公司確認'); });
  }
  if(e.target.id==='oaCancel') confirmBox('取消公司申請？',()=>busy(null,async()=>{ mcApply=(await api('org/apply',{method:'DELETE'})).apply; meRenderOrg(); toast('已取消申請'); }),'取消申請');
});

/* ============ 公司名片管理員：公司申請確認 ============ */
let oaRows=[];
const oaState=r=>r.state==='pending'?'待確認':r.state==='approved'?'已確認':r.hold?'已否決（暫停瀏覽）':'已否決';
const oaLV=ListView($('#oaList'),{id:'org-applies',title:'公司申請確認',sort:{k:'req_at',dir:-1},pageSize:50,mobileView:'cards',empty:'沒有符合的申請。',
  cols:[{k:'_ph',label:'照片',nosort:1,noexp:1,w:56,html:r=>r.card&&r.card.data.photo?`<img class="org-ph" src="${esc(thumbUrl(r.card.data.photo))}" alt="" loading="lazy">`:'<span class="org-ph none">👤</span>'},
    {k:'display',label:'申請人',lock:1,nw:1,val:r=>r.display||r.username||r.email},
    {k:'state',label:'狀態',nw:1,val:oaState,html:r=>`<span class="org-rv org-rv-${esc(r.state)}">${esc(oaState(r))}</span>`},
    {k:'name',label:'名片姓名',nw:1,m:1,val:r=>r.card?r.card.data.name||r.card.data.ename||'':''},
    {k:'title',label:'名片職稱',m:1,val:r=>r.card?[r.card.data.dept,r.card.data.title].filter(Boolean).join(' '):''},
    {k:'ccompany',label:'名片公司',m:1,val:r=>r.card?r.card.data.company||'':''},
    {k:'note',label:'申請說明'},
    {k:'req_at',label:'申請時間',nw:1,val:r=>fmtTime(r.req_at),sort:r=>r.req_at},
    {k:'rv_at',label:'處理時間',nw:1,m:1,val:r=>r.rv_at?fmtTime(r.rv_at):'',sort:r=>r.rv_at},
    {k:'rv_by',label:'處理人員',m:1,hide:1},{k:'reply',label:'否決原因',m:1},
    {k:'email',label:'帳號 Email',m:1,hide:1},{k:'phone',label:'帳號電話',m:1,hide:1}],
  actions:r=>r.card?`<button class="btn sm pri" data-oa="${esc(r.email)}">${r.state==='pending'?'確認身分':'查看'}</button>`:'',
  onRow:r=>{ if(r.card) oaOpen(r); }});
async function oaRender(reset){
  if(curTab!=='orgapply'||!orgData) return;
  oaRows=(await api(`org/${orgCur}/applies`)).applies;
  const f=$('#oaState').value, n=oaRows.filter(r=>r.state==='pending').length;
  $('#oaStat').textContent=`待確認 ${n} 筆`;
  if(n) orgOv.applies[orgCur]=n; else delete orgOv.applies[orgCur];
  orgNav();
  // 系統管理員：其他企業也有待確認的申請時，提供切換
  const others=orgOv.sys?Object.entries(orgOv.applies).filter(([id])=>id!==orgCur):[];
  $('#oaOther').innerHTML=others.length?`<div class="notice">其他企業也有待確認的申請：${others.map(([id,k])=>`<button type="button" class="btn sm" data-oaorg="${esc(id)}">${esc(orgName(id))}（${k}）</button>`).join(' ')}</div>`:'';
  oaLV.set(oaRows.filter(r=>!f||(f==='hold'?r.hold:r.state===f)),reset);
}
$('#oaState').onchange=()=>oaRender(true).catch(e=>alertBox(e.message));
$('#oaOther').addEventListener('click',e=>{ const b=e.target.closest('[data-oaorg]'); if(b){ orgSetCur(b.dataset.oaorg); switchTab('orgapply'); } });
$('#oaList').addEventListener('click',e=>{ const b=e.target.closest('[data-oa]'); if(!b) return; e.stopPropagation(); oaOpen(oaRows.find(r=>r.email===b.dataset.oa)); });
function oaOpen(r){
  const c=r.card, sts=orgData.statuses.filter(s=>!s.deleted), units=orgData.units.filter(u=>!u.deleted);
  const row=(l,v)=>v?`<div><label>${l}</label>${esc(v)}</div>`:'';
  const d=openModal(`<h2>公司申請確認：${esc(r.display||r.email)}</h2><div class="body">
    <div class="org-rvhead"><span class="org-rv org-rv-${esc(r.state)}">${esc(oaState(r))}</span><span class="muted">申請：${esc(fmtTime(r.req_at))}</span></div>
    ${r.hold?`<div class="notice warn">曾被否決，名片暫停瀏覽中${r.reply?`（原因：${esc(r.reply)}）`:''}。</div>`:''}
    <div class="org-info">${row('帳號 Email',r.email)}${row('帳號電話',r.phone)}${row('申請帳號時填的公司／部門',[r.company,r.dept].filter(Boolean).join(' / '))}${row('申請說明',r.note)}</div>
    <p class="muted">請用公司自己的人事資料核對，確認這個人真的是「${esc(orgData.org.name)}」的員工。確認後他會加入公司，看得到公司的客戶名片。</p>
    <div class="org-wcbox">${MyCardKit.renderWeb(orgKitCard({slug:c.slug,data:c.data}),{img:k=>imgUrl(c.data[k]),preview:1})}</div>
    <div class="grid org-grid">
      <div><label>人員狀態</label><select id="oaSt">${sts.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}${s.card_active?'':'（名片停用）'}</option>`).join('')}</select></div>
      <div class="span2"><label>部門／分公司</label><select id="oaUnit"><option value="">（未指定）</option>${units.map(u=>`<option value="${esc(u.id)}">${esc(orgUnitPath(u.id))}</option>`).join('')}</select></div>
      <div><label>職稱</label><input type="text" id="oaTitle" maxlength="60" value="${esc(c.data.title||'')}"></div>
      <div><label>員工編號</label><input type="text" id="oaEmp" maxlength="30"></div>
    </div>
    <label class="muted"><input type="checkbox" id="oaBadge" checked> 名片內容也正確，同時顯示「✔ 公司認證名片」標章</label>
    <div class="field" style="margin-top:12px"><label for="oaReply">否決原因（否決時必填，申請人看得到）</label><input type="text" id="oaReply" maxlength="300"></div>
    <div class="err" id="oaErr"></div></div>
    <div class="foot">${r.hold?'<button class="btn" data-rel>解除暫停瀏覽</button>':''}<span class="spacer"></span><button class="btn" data-n>取消</button>${r.state==='pending'?'<button class="btn danger" data-no>否決</button>':''}<button class="btn pri" data-ok>✔ 確認是本公司員工</button></div>`);
  d.querySelector('.wc-btns')?.remove();
  const q=s=>d.querySelector(s), path=`org/${orgCur}/applies/${encodeURIComponent(r.email)}`;
  const send=(btn,fn,msg)=>busy(btn,async()=>{ q('#oaErr').textContent='';
    try{ await fn(); }catch(e){ q('#oaErr').textContent=e.message; return; }
    d.remove(); orgMembers=null; orgPeople=null; orgCards=null; await oaRender(); toast(msg); });
  q('[data-n]').onclick=()=>d.remove();
  q('[data-ok]').onclick=e=>send(e.target,()=>api(path,{method:'PUT',body:{ok:true,status_id:q('#oaSt').value,unit_id:q('#oaUnit').value,title:q('#oaTitle').value.trim(),emp_no:q('#oaEmp').value.trim(),badge:q('#oaBadge').checked,_v:r._v,_cv:c._cv}}),'已確認，已加入公司人員');
  if(q('[data-no]')) q('[data-no]').onclick=e=>send(e.target,()=>api(path,{method:'PUT',body:{ok:false,reply:q('#oaReply').value.trim(),_v:r._v}}),'已否決，這張名片暫停瀏覽');
  if(q('[data-rel]')) q('[data-rel]').onclick=()=>confirmBox('解除暫停瀏覽？\n名片會恢復公開，但這個人不會加入公司。',()=>send(null,()=>api(path+'/release',{method:'POST',body:{_v:r._v}}),'已解除暫停'),'解除暫停');
}
TAB_HOOKS.orgapply={ async enter(){ try{ await orgLoad(); orgBar(); if(orgData) await oaRender(true); }catch(e){ alertBox(e.message); } } };

/* ============ 系統管理員：忘記密碼申請（帳號管理上方） ============ */
const pwLV=ListView($('#pwList'),{id:'pw-requests',title:'忘記密碼申請',sort:{k:'at',dir:-1},pageSize:20,mobileView:'cards',empty:'沒有待處理的申請',
  cols:[{k:'display',label:'姓名',lock:1,nw:1,val:r=>r.display||r.email},{k:'username',label:'帳號名稱',nw:1},{k:'email',label:'Email',m:1,hide:1},
    {k:'phone',label:'帳號登記的電話',nw:1,html:r=>r.phone?esc(r.phone):'<span class="muted">（沒有登記）</span>'},
    {k:'contact',label:'申請時留的聯絡方式'},{k:'note',label:'說明',m:1},
    {k:'status',label:'帳號狀態',nw:1,m:1,hide:1,val:r=>STATUS_NAMES[r.status]||r.status},
    {k:'at',label:'申請時間',nw:1,val:r=>fmtTime(r.at)+(r.n>1?`（共 ${r.n} 次）`:''),sort:r=>r.at}],
  actions:r=>`<button class="btn sm pri" data-pwreset="${esc(r.email)}">重設密碼</button> <button class="btn sm" data-pwno="${esc(r.email)}">不處理</button>`});
function pwRender(){ $('#pwPanel').classList.toggle('hidden',!pwRequests.length); pwLV.set(pwRequests); }
$('#pwList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b||!isAdmin()) return;
  if(b.dataset.pwreset) resetPassword(b.dataset.pwreset);
  if(b.dataset.pwno) confirmBox('不處理這筆忘記密碼申請？\n對方的密碼不會改變，之後仍可再次申請。',()=>busy(null,async()=>{ await api('users/'+encodeURIComponent(b.dataset.pwno)+'/dismiss-forgot',{method:'POST',body:{}}); await renderUsers(); toast('已移除申請'); }),'不處理');
});
