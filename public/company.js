'use strict';
/* v1.13.0 公司管理、聯絡狀態管理、我的最愛
   - 公司由名片自動歸戶（organize.js 的 companyGroups()），公司的 key 就是歸戶鍵；伺服器 companies 表只存聯絡狀態與備註
   - 聯絡狀態選項存在 contact_statuses 表（聯絡狀態管理頁 CRUD）
   - 我的最愛存在個人設定 prefs.fav_companies（[{k,name}]），只有自己看得到 */
let coMeta=new Map(), csList=[];
const ST_COLORS=[['gray','灰'],['blue','藍'],['green','綠'],['orange','橘'],['red','紅'],['purple','紫'],['teal','青']];
async function loadCompanyMeta(){
  try{ const [a,b]=await Promise.all([api('companies'),api('contact-statuses')]);
    coMeta=new Map(a.companies.map(c=>[c.k,c])); csList=b.statuses; }catch(e){}
  cmStatusOptions(); coMetaRefresh();
}
function coMetaRefresh(){ if(curTab==='companies'){ coRenderTreeKeep(); coRenderRight(); } if(curTab==='comgmt') cmRender(); if(curTab==='favs') fvRender(); if(curTab==='cstatus') csRender(); }
const stOf=name=>csList.find(s=>s.name.toLowerCase()===String(name||'').toLowerCase());
const stChip=name=>{ if(!name) return '<span class="st st-none">未設定</span>'; const s=stOf(name); return `<span class="st st-${s?s.color:'gray'}">${esc(name)}</span>`; };
const stSortKey=name=>{ const s=stOf(name); return name?String(s?s.sort:9999).padStart(6,'0')+name:'~'; };
const fmtDay=t=>t?fmtTime(t).slice(0,10):'';

/* ---------- 我的最愛 ---------- */
const favList=()=>prefs.fav_companies||[];
const isFav=k=>favList().some(f=>f.k===k);
async function toggleFav(g){
  const list=favList().filter(f=>f.k!==g.key), on=!isFav(g.key);
  if(on) list.push({k:g.key,name:g.name,at:Date.now()});
  await savePref('fav_companies',list);
  toast(on?`已把「${g.name}」加入我的最愛`:`已從我的最愛移除「${g.name}」`);
  favRefresh();
}
function favRefresh(){ coMetaRefresh(); }
// 公司查詢右上方：我的最愛按鈕＋聯絡狀態（organize.js 的 coRenderRight 會呼叫）
function coExtraHead(g){
  if(g.key==='__none') return '';
  const m=coMeta.get(g.key);
  return `<div class="co-status"><button type="button" class="fav-btn ${isFav(g.key)?'on':''}" data-cofav>${isFav(g.key)?'★ 已在我的最愛':'☆ 加入我的最愛'}</button>
    <span>聯絡狀態 ${stChip(m&&m.status)}</span>${m&&m.note?`<span class="muted">備註：${esc(m.note.slice(0,60))}</span>`:''}
    ${canEdit()?'<button type="button" class="btn sm" data-costatus>修改聯絡狀態</button>':''}</div>`;
}
$('#coRight').addEventListener('click',e=>{
  const g=companyGroups().find(x=>x.key===coSel); if(!g) return;
  if(e.target.closest('[data-cofav]')) busy(e.target.closest('[data-cofav]'),()=>toggleFav(g));
  if(e.target.closest('[data-costatus]')) companyEdit(g.key);
});
function contactsHtml(g,max){
  const list=[...g.cards].sort((a,b)=>(b.r_dm?1:0)-(a.r_dm?1:0)).slice(0,max);
  return `<div class="fv-who">${list.map(c=>{ const ph=c.mobile||c.tel, em=String(c.email||'').split(/[;；,，\s]+/).find(x=>x.includes('@'));
    return `<div><b>${esc(c.name||c.ename||'')}</b> ${esc(c.title||'')}${ph?` · <a href="tel:${esc(ph.replace(/[^\d+#]/g,''))}">${esc(ph)}</a>`:''}${em?` · <a href="mailto:${esc(em)}">${esc(em)}</a>`:''}</div>`; }).join('')}
    ${g.cards.length>max?`<div class="muted">⋯ 共 ${g.cards.length} 位</div>`:''}</div>`;
}
function favRows(){
  const gs=new Map(companyGroups().map(g=>[g.key,g]));
  return favList().map(f=>{ const g=gs.get(f.k), m=coMeta.get(f.k)||{};
    return {k:f.k,name:g?g.name:f.name,g,n:g?g.cards.length:0,status:m.status||'',note:m.note||'',at:f.at||0,
      people:g?g.cards.map(c=>[c.name||c.ename,c.title,c.mobile||c.tel,c.email].filter(Boolean).join(' ')).join('；'):''}; });
}
const fvLV=ListView($('#favList'),{id:'favs',title:'我的最愛公司',sort:{k:'name',dir:1},pageSize:20,mobileView:'cards',
  empty:'還沒有我的最愛。到「公司查詢」選一家公司，按「☆ 加入我的最愛」。',
  cols:[{k:'name',label:'公司',lock:1,html:r=>`<b>${esc(r.name)}</b>${r.g?'':' <span class="muted">（目前沒有這家公司的名片）</span>'}`},
    {k:'status',label:'聯絡狀態',nw:1,html:r=>stChip(r.status),sort:r=>stSortKey(r.status)},
    {k:'n',label:'窗口',nw:1,sort:r=>String(r.n).padStart(6,'0')},
    {k:'people',label:'聯絡窗口',html:r=>r.g?contactsHtml(r.g,4):''},
    {k:'note',label:'備註',hide:1},
    {k:'at',label:'加入時間',hide:1,val:r=>fmtTime(r.at),sort:r=>r.at}],
  actions:r=>`<button class="btn sm" data-fvgo="${esc(r.k)}">查看</button> <button class="btn sm" data-fvdel="${esc(r.k)}">移除</button>`,
  onRow:r=>fvGo(r.k)});
function fvGo(k){ const g=companyGroups().find(x=>x.key===k); if(!g){ alertBox('目前沒有這家公司的名片。'); return; }
  coSel=k; coDept=''; coCard=''; coOpen.add(k); $('#coSearch').value=''; switchTab('companies'); }
function fvRender(reset){ const q=fuzzyTokens($('#fvFind').value);
  const rows=favRows().filter(r=>!q.length||q.every(t=>fzNorm(r.name+r.people+r.note+r.status).includes(t)));
  $('#fvStat').textContent=`共 ${favList().length} 家`; fvLV.set(rows,reset); }
$('#fvFind').addEventListener('input',()=>fvRender(true));
$('#favList').addEventListener('click',e=>{
  const go=e.target.closest('[data-fvgo]'); if(go){ e.stopPropagation(); fvGo(go.dataset.fvgo); return; }
  const d=e.target.closest('[data-fvdel]'); if(d){ e.stopPropagation(); const k=d.dataset.fvdel, f=favList().find(x=>x.k===k);
    busy(d,async()=>{ await savePref('fav_companies',favList().filter(x=>x.k!==k)); toast(`已移除「${f?f.name:''}」`); favRefresh(); }); return; }
  if(e.target.closest('a')) e.stopPropagation();
});
TAB_HOOKS.favs={ enter(){ fvRender(); } };

/* ---------- 公司管理 ---------- */
function cmRows(){
  return companyGroups().filter(g=>g.key!=='__none').map(g=>{ const m=coMeta.get(g.key)||{}, tags=new Set(); g.cards.forEach(c=>tagsOf(c).forEach(t=>tags.add(t)));
    return {k:g.key,name:g.name,abbr:g.abbr,aliases:g.aliases.join('、'),n:g.cards.length,depts:g.depts.length,status:m.status||'',status_at:m.status_at||0,note:m.note||'',
      updated_by:m.updated_by||'',fav:isFav(g.key),tags:[...tags].join(', '),people:g.cards.map(c=>c.name||c.ename).filter(Boolean).join('、')}; });
}
const cmLV=ListView($('#comList'),{id:'companies-mgmt',title:'公司管理',sort:{k:'name',dir:1},pageSize:50,empty:'沒有符合的公司',
  cols:[{k:'fav',label:'★',nw:1,val:r=>r.fav?'★':'',html:r=>r.fav?'<span style="color:#e0a800">★</span>':''},
    {k:'name',label:'公司名稱',lock:1,html:r=>`<b>${esc(r.name)}</b>`},
    {k:'abbr',label:'英文／縮稱',m:1},
    {k:'aliases',label:'名稱寫法',hide:1},
    {k:'n',label:'窗口數',nw:1,sort:r=>String(r.n).padStart(6,'0')},
    {k:'depts',label:'部門數',hide:1,sort:r=>String(r.depts).padStart(6,'0')},
    {k:'status',label:'聯絡狀態',nw:1,html:r=>stChip(r.status),sort:r=>stSortKey(r.status)},
    {k:'status_at',label:'狀態更新',nw:1,m:1,val:r=>fmtDay(r.status_at),sort:r=>r.status_at||0},
    {k:'note',label:'備註',html:r=>esc(r.note.length>80?r.note.slice(0,80)+'⋯':r.note),val:r=>r.note},
    {k:'people',label:'窗口',hide:1},
    {k:'tags',label:'標籤',hide:1},
    {k:'updated_by',label:'修改人',hide:1,val:r=>r.updated_by?userName(r.updated_by):''}],
  actions:r=>`<button class="btn sm" data-cmgo="${esc(r.k)}">查看</button>${canEdit()?` <button class="btn sm" data-cmedit="${esc(r.k)}">編輯</button>`:''}`,
  onRow:r=>canEdit()?companyEdit(r.k):fvGo(r.k)});
function userName(e){ return (typeof usersCache!=='undefined'&&usersCache.find(u=>u.email===e)?.display)||e; }
function cmStatusOptions(){
  const sel=$('#cmStatus'), cur=sel.value;
  sel.innerHTML='<option value="">全部聯絡狀態</option>'+csList.map(s=>`<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')+'<option value="__none">（未設定）</option>';
  if([...sel.options].some(o=>o.value===cur)) sel.value=cur;
}
function cmRender(reset){
  const q=fuzzyTokens($('#cmFind').value), st=$('#cmStatus').value, fav=$('#cmFav').checked;
  const rows=cmRows().filter(r=>(!st||(st==='__none'?!r.status:r.status.toLowerCase()===st.toLowerCase()))&&(!fav||r.fav)
    &&(!q.length||q.every(t=>fzNorm(r.name+r.abbr+r.aliases+r.note+r.people+r.tags).includes(t))));
  $('#cmStat').textContent=`${rows.length} 家公司`; cmLV.set(rows,reset);
}
$('#cmFind').addEventListener('input',()=>{ clearTimeout(cmRender._t); cmRender._t=setTimeout(()=>cmRender(true),150); });
$('#cmStatus').addEventListener('change',()=>cmRender(true));
$('#cmFav').addEventListener('change',()=>cmRender(true));
$('#cmToStatus').onclick=()=>switchTab('cstatus');
$('#comList').addEventListener('click',e=>{
  const go=e.target.closest('[data-cmgo]'); if(go){ e.stopPropagation(); fvGo(go.dataset.cmgo); return; }
  const ed=e.target.closest('[data-cmedit]'); if(ed){ e.stopPropagation(); companyEdit(ed.dataset.cmedit); }
});
TAB_HOOKS.comgmt={ async enter(){ $('#cmToStatus').classList.toggle('hidden',!canEdit()); cmRender(); await loadCompanyMeta(); } };
function companyEdit(k){
  const g=companyGroups().find(x=>x.key===k); if(!g) return;
  const m=coMeta.get(k)||{};
  const d=openModal(`<h2>${esc(g.name)}</h2><div class="body">
    <p class="muted">${g.cards.length} 位窗口${m.status_at?`　狀態更新：${esc(fmtTime(m.status_at))}`:''}${m.updated_by?`（${esc(userName(m.updated_by))}）`:''}</p>
    <div class="field"><label>聯絡狀態</label><select id="cmSt"><option value="">（未設定）</option>${csList.map(s=>`<option value="${esc(s.name)}" ${s.name.toLowerCase()===String(m.status||'').toLowerCase()?'selected':''}>${esc(s.name)}</option>`).join('')}</select></div>
    <div class="field"><label>備註</label><textarea id="cmNote" rows="4" maxlength="1000" placeholder="例如：上次聯絡內容、下次要做的事">${esc(m.note||'')}</textarea></div>
    ${csList.length?'':'<p class="muted">還沒有聯絡狀態選項，請先到「聯絡狀態管理」新增。</p>'}
    <div class="err" id="cmErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const r=await api('companies/'+encodeURIComponent(k),{method:'PUT',body:{name:g.name,status:d.querySelector('#cmSt').value,note:d.querySelector('#cmNote').value,_v:m.updated_at||0}});
    coMeta.set(k,r.company); d.remove(); toast('已儲存'); coMetaRefresh(); api('contact-statuses').then(x=>{ csList=x.statuses; if(curTab==='cstatus') csRender(); }).catch(()=>{});
  });
}

/* ---------- 聯絡狀態管理（CRUD） ---------- */
const csLV=ListView($('#csList'),{id:'contact-statuses',title:'聯絡狀態',sort:{k:'sort',dir:1},pageSize:50,empty:'還沒有聯絡狀態，按右上「＋ 新增聯絡狀態」。',
  cols:[{k:'sort',label:'順序',nw:1,sort:r=>String(r.sort).padStart(8,'0')},
    {k:'name',label:'狀態名稱',lock:1,html:r=>stChip(r.name)},
    {k:'color',label:'顏色',val:r=>(ST_COLORS.find(c=>c[0]===r.color)||['',''])[1]},
    {k:'n',label:'公司數',nw:1,sort:r=>String(r.n).padStart(6,'0')},
    {k:'note',label:'說明'},
    {k:'created_by',label:'建立者',hide:1,val:r=>r.created_by==='system'?'系統預設':userName(r.created_by)}],
  actions:r=>`<button class="btn sm" data-csedit="${esc(r.name)}">編輯</button> <button class="btn sm danger" data-csdel="${esc(r.name)}">刪除</button>`,
  onRow:r=>csEdit(r.name)});
function csRender(reset){ $('#csStat').textContent=`共 ${csList.length} 種狀態`; csLV.set(csList,reset); }
TAB_HOOKS.cstatus={ async enter(){ csRender(); await loadCompanyMeta(); csRender(); } };
$('#btnCsNew').onclick=()=>csEdit(null);
$('#csList').addEventListener('click',e=>{
  const ed=e.target.closest('[data-csedit]'); if(ed){ e.stopPropagation(); csEdit(ed.dataset.csedit); return; }
  const del=e.target.closest('[data-csdel]'); if(del){ e.stopPropagation(); const s=stOf(del.dataset.csdel); if(!s) return;
    confirmBox(`確定刪除聯絡狀態「${s.name}」？${s.n?`\n有 ${s.n} 家公司是這個狀態，刪除後會變成「未設定」。`:''}`,()=>busy(null,async()=>{
      const r=await api('contact-statuses/'+encodeURIComponent(s.name),{method:'DELETE'}); csList=r.statuses; await loadCompanyMeta(); csRender(); toast('已刪除'); }),'刪除'); }
});
function csEdit(name){
  const x=name?stOf(name):null;
  const d=openModal(`<h2>${x?'編輯聯絡狀態':'新增聯絡狀態'}</h2><div class="body">
    <div class="field"><label>狀態名稱</label><input type="text" id="csName" maxlength="20" value="${esc(x?x.name:'')}" placeholder="例如：已報價"></div>
    <div class="field"><label>顏色</label><select id="csColor">${ST_COLORS.map(([c,l])=>`<option value="${c}" ${(x?x.color:'blue')===c?'selected':''}>${l}</option>`).join('')}</select> <span id="csPrev"></span></div>
    <div class="field"><label>順序（數字小的排前面）</label><input type="number" id="csSort" value="${x?x.sort:(csList.reduce((m,s)=>Math.max(m,s.sort),0)+10)}"></div>
    <div class="field"><label>說明（選填）</label><input type="text" id="csNote" maxlength="200" value="${esc(x?x.note:'')}"></div>
    ${x&&x.n?`<p class="muted">目前有 ${x.n} 家公司是這個狀態，改名會一起更新。</p>`:''}
    <div class="err" id="csErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${x?'儲存':'新增'}</button></div>`,1);
  const prev=()=>{ d.querySelector('#csPrev').innerHTML=`<span class="st st-${d.querySelector('#csColor').value}">${esc(d.querySelector('#csName').value||'預覽')}</span>`; };
  d.querySelector('#csColor').onchange=prev; d.querySelector('#csName').oninput=prev; prev();
  d.querySelector('[data-n]').onclick=()=>d.remove();
  d.querySelector('[data-y]').onclick=()=>busy(d.querySelector('[data-y]'),async()=>{
    const body={name:d.querySelector('#csName').value.trim(),color:d.querySelector('#csColor').value,sort:Number(d.querySelector('#csSort').value)||0,note:d.querySelector('#csNote').value};
    if(!body.name){ d.querySelector('#csErr').textContent='請輸入狀態名稱'; return; }
    const r=x?await api('contact-statuses/'+encodeURIComponent(x.name),{method:'PUT',body:{...body,_was:{name:x.name,color:x.color,sort:x.sort,note:x.note||''}}}):await api('contact-statuses',{method:'POST',body});
    csList=r.statuses; d.remove(); await loadCompanyMeta(); csRender(); toast(x?'已儲存':'已新增');
  });
}
