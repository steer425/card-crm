'use strict';
/* 智慧分類與快速檢索：標籤、跨欄位模糊搜尋、同公司自動歸戶與「公司查詢」。依賴 app.js、showcase.js 的全域函式。 */

/* ============ 標籤 ============ */
let tagDefs=[];   // 伺服器上的標籤定義（含還沒用在名片上的標籤與說明）
const tagsOf=c=>c&&c.tags?String(c.tags).split(', ').filter(Boolean):[];
function splitTags(v){ const seen=new Set(), out=[];
  for(let t of String(v||'').split(/[,，;；、\n]+/)){ t=t.replace(/\s+/g,' ').trim().slice(0,30); if(t&&!seen.has(t.toLowerCase())){ seen.add(t.toLowerCase()); out.push(t); } }
  return out; }
function allTags(onlyCards){ const m=new Map(); cards.forEach(c=>tagsOf(c).forEach(t=>{ const k=t.toLowerCase(), o=m.get(k); if(o) o.n++; else m.set(k,{t,n:1}); }));
  if(!onlyCards) tagDefs.forEach(d=>{ const k=d.name.toLowerCase(); if(!m.has(k)) m.set(k,{t:d.name,n:0}); });
  return [...m.values()].sort((a,b)=>b.n-a.n||a.t.localeCompare(b.t,'zh-Hant')); }
const tagChip=(t,x)=>`<span class="chip" data-tag="${esc(t)}">${esc(t)}${x?`<button type="button" class="chip-x" data-untag="${esc(t)}" title="移除">×</button>`:''}</span>`;
const tagsHtml=c=>tagsOf(c).map(t=>`<span class="chip sm">${esc(t)}</span>`).join('');

// 標籤輸入框：打字後按 Enter 或逗號加入，會提示已用過的標籤。opts.onChange(tags)
function tagInput(box,tags,opts={}){
  let cur=[...tags]; const dl='tagdl'+Math.random().toString(36).slice(2,8);
  box.classList.add('tagbox');
  const draw=()=>{
    box.innerHTML=cur.map(t=>tagChip(t,true)).join('')+`<input type="text" list="${dl}" placeholder="${esc(cur.length?'':(opts.placeholder||'輸入標籤後按 Enter'))}" maxlength="30"><datalist id="${dl}">${allTags().filter(x=>!cur.some(c=>c.toLowerCase()===x.t.toLowerCase())).map(x=>`<option value="${esc(x.t)}">`).join('')}</datalist>`;
    const inp=box.querySelector('input');
    inp.addEventListener('keydown',e=>{
      if(e.key==='Enter'||e.key===','||e.key==='，'){ if(inp.value.trim()){ e.preventDefault(); add(inp.value); } else if(e.key==='Enter'&&opts.enterSubmits===false) e.preventDefault(); }
      else if(e.key==='Backspace'&&!inp.value&&cur.length){ cur.pop(); changed(); }
    });
    inp.addEventListener('change',()=>{ if(inp.value&&allTags().some(x=>x.t===inp.value)) add(inp.value); });  // 從提示清單選取
    inp.addEventListener('blur',()=>{ if(inp.value.trim()&&opts.addOnBlur!==false) add(inp.value,true); });
  };
  const changed=(keepFocus=true)=>{ draw(); if(keepFocus) box.querySelector('input').focus(); opts.onChange&&opts.onChange(cur); };
  const add=(v,blur)=>{ const n=splitTags(v).filter(t=>!cur.some(c=>c.toLowerCase()===t.toLowerCase())); cur=cur.concat(n).slice(0,30); changed(!blur); };
  box.addEventListener('click',e=>{ const x=e.target.closest('[data-untag]'); if(x){ cur=cur.filter(t=>t!==x.dataset.untag); changed(); } else if(e.target===box) box.querySelector('input').focus(); });
  draw();
  return { get:()=>{ const v=box.querySelector('input').value; if(v.trim()) add(v,true); return cur; }, peek:()=>cur, set:t=>{ cur=[...t]; draw(); } };
}

// 名片表單（新增、編輯、暫存修改）裡的標籤欄位
function initTagSlots(root){ root.querySelectorAll('.tag-slot').forEach(box=>{ const hid=box.parentElement.querySelector('input[name=tags]');
  box._ti=tagInput(box,splitTags(hid.value),{onChange(t){ hid.value=t.join(', '); hid.dispatchEvent(new Event('input',{bubbles:true})); }}); }); }

/* ============ 跨欄位模糊搜尋 ============ */
// 不分大小寫、全形半形、臺/台、空白與符號（電話 0919-531-052 打 0919531052 也找得到）；找不到時容許打錯一兩個字
const FUZZY_KEYS=['id','cat','company','abbr','name','ename','title','dept','tel','mobile','line','email','addr','app','coop','source','note','tags'];
const fzNorm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/臺/g,'台').replace(/[\s\-_.,，。、:：;；()（）\[\]【】/\\#＃+'"`~|]/g,'');
const fzCache=new WeakMap();
function fzHay(c){ let h=fzCache.get(c); if(!h){ h=FUZZY_KEYS.map(k=>fzNorm(c[k])).filter(Boolean); h.push(fzNorm(ROLE_FIELDS.filter(r=>c[r.k]).map(r=>r.label).join(''))); fzCache.set(c,h); } return h; }
// 最多容許 k 個字不同的「子字串」比對（Sellers 演算法）
function approxIn(p,t,k){
  const m=p.length; let prev=new Array(m+1); for(let i=0;i<=m;i++) prev[i]=i;
  for(let j=0;j<t.length;j++){ const cur=[0]; for(let i=1;i<=m;i++) cur[i]=Math.min(prev[i]+1,cur[i-1]+1,prev[i-1]+(p[i-1]===t[j]?0:1)); if(cur[m]<=k) return true; prev=cur; }
  return false;
}
function fuzzyTokens(q){ return String(q||'').split(/\s+/).map(fzNorm).filter(Boolean); }
function fuzzyMatch(c,toks){
  if(!toks.length) return true;
  const hay=fzHay(c);
  return toks.every(t=>{
    if(hay.some(h=>h.includes(t))) return true;
    const k=/^\d+$/.test(t)?0:t.length>=8?2:t.length>=4?1:0;   // 短字、純數字不做錯字容許，避免亂配
    return k>0&&hay.some(h=>h.length>=t.length-k&&approxIn(t,h,k));
  });
}

/* ============ 同公司自動歸戶 ============ */
const FREE_MAIL=/^(gmail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|qq|163|126|sina|hinet|seed|pchome|kimo|yahoo\.com|aol|proton|protonmail)\./;
function coNorm(s){
  let t=String(s||'').normalize('NFKC').toLowerCase().replace(/臺/g,'台').replace(/[\s.,，。、'"()（）]/g,'');
  t=t.replace(/(股份有限公司|有限公司|股份公司|公司|集團|企業社)$/,'').replace(/股份?$/,'').replace(/(coltd|co|ltd|limited|inc|incorporated|corp|corporation|company|llc|gmbh|plc|sa)+$/,'');
  return t;
}
function mailDomain(c){ const e=String(c.email||'').split(/[;；,，\s]+/).find(x=>x.includes('@')); if(!e) return ''; const d=e.split('@')[1].toLowerCase(); return FREE_MAIL.test(d)?'':d; }
let coCache={rev:-1,groups:null,subDept:new Map()};
// 名片的部門：有填部門就用；沒填但公司欄位帶了部門（例如「XX醫院眼科部」）就用那段
function deptOf(c){ return String(c.dept||'').trim()||coCache.subDept.get(c)||'（未填部門）'; }
function companyGroups(){
  if(coCache.rev===cardsRev&&coCache.groups) return coCache.groups;
  const byKey=new Map(), abbrMap=new Map(), domMap=new Map();
  for(const c of cards){ const k=coNorm(c.company); if(!k) continue;
    if(c.abbr) abbrMap.set(coNorm(c.abbr),abbrMap.get(coNorm(c.abbr))||k);
    const d=mailDomain(c); if(d) domMap.set(d,domMap.get(d)||k); }
  const keyOf=c=>{ const k=coNorm(c.company); if(k) return k;
    const a=c.abbr&&coNorm(c.abbr); if(a) return abbrMap.get(a)||'abbr:'+a;
    const d=mailDomain(c); if(d&&domMap.has(d)) return domMap.get(d);
    return ''; };
  // 公司欄位連部門一起寫的（例如「台北榮民總醫院眼科部」）併到母公司，部門取後半段
  const keyOfCard=new Map(cards.map(c=>[c,keyOf(c)])), keys=[...new Set(keyOfCard.values())].filter(Boolean).sort((a,b)=>b.length-a.length);
  const SUB=/^.{1,12}(部|科|室|組|處|中心|課|所|系|院區|分院|分公司|分行|辦事處|事業群|事業部)$/, parentOf=new Map(), subDept=new Map();
  for(const k of keys){ const par=keys.find(p=>p!==k&&p.length>=4&&k.startsWith(p)&&SUB.test(k.slice(p.length))); if(par) parentOf.set(k,par); }
  const root=k=>{ let r=k, n=0; while(parentOf.has(r)&&n++<5) r=parentOf.get(r); return r; };
  for(const c of cards){ const k=keyOfCard.get(c); if(parentOf.has(k)){ const r=root(k); keyOfCard.set(c,r);
    if(!String(c.dept||'').trim()) subDept.set(c,k.slice(r.length)); } }
  for(const c of cards){ const k=keyOfCard.get(c);
    let g=byKey.get(k); if(!g){ g={key:k,names:new Map(),cards:[]}; byKey.set(k,g); }
    g.cards.push(c); const nm=parentOf.has(coNorm(c.company))?'':(c.company||c.abbr||''); if(nm) g.names.set(nm,(g.names.get(nm)||0)+1); }
  if(!byKey.size) return (coCache={rev:cardsRev,groups:[],subDept}).groups;
  const groups=[...byKey.values()].map(g=>{
    if(g.key&&!g.names.size) g.cards.forEach(c=>{ const nm=c.company||c.abbr||''; if(nm) g.names.set(nm,1); });
    const name=g.key?[...g.names.entries()].sort((a,b)=>b[1]-a[1]||b[0].length-a[0].length)[0][0]:'（未填公司）';
    const abbr=[...new Set(g.cards.map(c=>c.abbr).filter(Boolean))].join('、');
    const depts=new Map(); g.cards.forEach(c=>{ const d=String(c.dept||'').trim()||subDept.get(c)||'（未填部門）'; depts.set(d,(depts.get(d)||0)+1); });
    return {key:g.key||'__none',name,abbr,aliases:[...g.names.keys()],cards:g.cards,depts:[...depts.entries()].sort((a,b)=>a[0]==='（未填部門）'?1:b[0]==='（未填部門）'?-1:a[0].localeCompare(b[0],'zh-Hant'))};
  }).sort((a,b)=>a.key==='__none'?1:b.key==='__none'?-1:a.name.localeCompare(b.name,'zh-Hant'));
  coCache={rev:cardsRev,groups,subDept};
  return groups;
}

/* ============ 公司查詢 ============ */
let coSel='', coDept='', coCard='', coOpen=new Set(), coSide=0;
const coLV=ListView($('#coList'),{id:'company-cards',title:'公司窗口',sort:{k:'dept',dir:1},pageSize:20,empty:'這家公司沒有名片',
  cols:[{k:'name',label:'姓名',nw:1,val:c=>c.name||c.ename,html:c=>esc(c.name||c.ename||'')+(c.name&&c.ename?`<br><span class="muted">${esc(c.ename)}</span>`:'')},
    {k:'title',label:'職稱'},{k:'dept',label:'部門',val:c=>c.dept||coCache.subDept.get(c)||''},
    {k:'phone',label:'手機／電話',m:1,nw:1,val:c=>c.mobile||c.tel},{k:'email',label:'Email',m:1},{k:'tags',label:'標籤',html:tagsHtml}],
  rowClass:c=>c.id===coCard?'sel':'',
  onRow(c){ coCard=c.id; coSide=0; coLV.render(); coRenderDetail(); if(window.innerWidth<900) $('#coDetail').scrollIntoView({behavior:'smooth',block:'start'}); }});
TAB_HOOKS.companies={ enter(){ coRenderTree(); coRenderRight(); } };
function coRenderTree(){
  const q=fuzzyTokens($('#coSearch').value), multi=$('#coMulti').checked;
  let gs=companyGroups().filter(g=>!q.length||q.every(t=>fzNorm(g.name+g.abbr+g.aliases.join('')).includes(t)||g.cards.some(c=>fuzzyMatch(c,[t]))));
  if(multi) gs=gs.filter(g=>g.cards.length>1&&g.key!=='__none');
  if($('#coFav').checked) gs=gs.filter(g=>isFav(g.key));
  $('#coStat').textContent=`${gs.length} 家公司`;
  $('#coTree').innerHTML=gs.length?gs.map(g=>{ const open=coOpen.has(g.key)||(q.length&&gs.length<=5);
    return `<li class="${g.key===coSel?'on':''}"><div class="co-node" data-co="${esc(g.key)}"><button type="button" class="tw" data-tw="${esc(g.key)}" title="展開部門">${g.depts.length>1||g.depts[0][0]!=='（未填部門）'?(open?'▾':'▸'):'·'}</button><span class="nm">${isFav(g.key)?'<span class="fav" title="我的最愛">★</span>':''}${esc(g.name)}</span><span class="n">${g.cards.length}</span></div>
      ${open?`<ul>${g.depts.map(([d,n])=>`<li class="${g.key===coSel&&coDept===d?'on':''}"><div class="co-node dept" data-co="${esc(g.key)}" data-dept="${esc(d)}"><span class="nm">${esc(d)}</span><span class="n">${n}</span></div></li>`).join('')}</ul>`:''}</li>`; }).join('')
    :'<li class="muted" style="padding:12px">沒有符合的公司</li>';
}
function coRenderRight(){
  const g=companyGroups().find(x=>x.key===coSel);
  if(!g){ $('#coHead').innerHTML='<span class="muted">請從左邊選擇一家公司</span>'; coLV.set([],true); coLV._key=''; $('#coDetail').innerHTML='<p class="muted">點選上方的名片，這裡會顯示名片與標籤。</p>'; return; }
  const list=g.cards.filter(c=>!coDept||deptOf(c)===coDept);
  const tagCount=new Map(); g.cards.forEach(c=>tagsOf(c).forEach(t=>tagCount.set(t,(tagCount.get(t)||0)+1)));
  $('#coHead').innerHTML=`<div><b class="co-title">${esc(g.name)}</b>${coDept?` <span class="muted">／ ${esc(coDept)}</span> <button class="btn sm" data-alldept>看全部部門</button>`:''}</div>
    <div class="muted" style="font-size:calc(12px*var(--fs));margin-top:2px">共 ${g.cards.length} 位窗口、${g.depts.length} 個部門${g.abbr?'　英文：'+esc(g.abbr):''}${g.aliases.length>1?'　名稱寫法：'+g.aliases.map(esc).join('、'):''}</div>
    ${tagCount.size?`<div style="margin-top:4px">${[...tagCount.entries()].sort((a,b)=>b[1]-a[1]).map(([t,n])=>`<span class="chip sm">${esc(t)} ${n}</span>`).join('')}</div>`:''}
    ${typeof coExtraHead==='function'?coExtraHead(g):''}`;
  coLV.set(list,coLV._key!==g.key+'|'+coDept); coLV._key=g.key+'|'+coDept;
  if(!list.some(c=>c.id===coCard)) coCard='';
  coRenderDetail();
}
function coRenderDetail(){
  const c=cards.find(x=>x.id===coCard), box=$('#coDetail');
  if(!c){ box.innerHTML='<p class="muted">點選上方的名片，這裡會顯示名片與標籤。</p>'; return; }
  if(!c[SIDES[coSide].k]&&c[SIDES[1-coSide].k]) coSide=1-coSide;
  const sid=c[SIDES[coSide].k];
  box.innerHTML=`<div class="co-card">
    <div class="co-img">${sid?progImg(sid,`alt="名片" data-zoom="${esc(sid)}"`):'<div class="ph">尚無名片圖片</div>'}
      ${c.img_front&&c.img_back?`<div class="sc-tabs">${SIDES.map((s,i)=>`<button class="btn sm ${i===coSide?'pri':''}" data-coside="${i}">${s.label}</button>`).join('')}</div>`:''}</div>
    <div class="co-info"><h3>${esc(c.name||c.ename||'(未填姓名)')} <span class="muted" style="font-weight:400">${esc(c.title||'')}</span></h3>
      <dl>${[['部門','dept'],['手機','mobile'],['公司電話','tel'],['Email','email'],['Line','line'],['地址','addr'],['名片編號','id']].filter(([,k])=>c[k]).map(([l,k])=>`<dt>${l}</dt><dd>${esc(c[k])}</dd>`).join('')}</dl>
      <div class="co-tags"><b>標籤</b>${canEdit()?'<div id="coTagBox"></div><div class="stat" id="coTagState"></div>':`<div>${tagsHtml(c)||'<span class="muted">（無）</span>'}</div>`}</div>
      <div class="toolbar" style="margin-top:8px"><button class="btn sm" data-coview>名片展示</button>${canEdit()?'<button class="btn sm" data-coedit>編輯資料</button>':''}</div></div></div>`;
  upgradeImgs(box);
  if(canEdit()){
    let t=null;
    tagInput($('#coTagBox'),tagsOf(c),{placeholder:'輸入標籤後按 Enter',onChange(tags){ clearTimeout(t); $('#coTagState').textContent='儲存中…';
      t=setTimeout(async()=>{ const cur=cards.find(x=>x.id===c.id); if(!cur) return;
        try{ const r=await api('cards/'+encodeURIComponent(cur.id),{method:'PUT',body:{...cur,tags:tags.join(','),_v:cur._v}}); applyLocal(r.card); $('#coTagState').textContent='已儲存'; coRenderList(); }
        catch(e){ $('#coTagState').textContent='儲存失敗：'+e.message; if(e.status===409) loadCards(false); } },500); }});
  }
}
function coRenderList(){ const keep=coCard; coRenderTreeKeep(); const g=companyGroups().find(x=>x.key===coSel); if(!g) return;
  coLV.set(g.cards.filter(c=>!coDept||deptOf(c)===coDept)); coCard=keep; }
function coRenderTreeKeep(){ const st=$('#coTree').scrollTop; coRenderTree(); $('#coTree').scrollTop=st; }
$('#coSearch').addEventListener('input',()=>{ clearTimeout(coRenderTree._t); coRenderTree._t=setTimeout(coRenderTree,150); });
$('#coMulti').addEventListener('change',coRenderTree);
$('#coFav').addEventListener('change',coRenderTree);
$('#coTree').addEventListener('click',e=>{
  const tw=e.target.closest('[data-tw]'); if(tw){ const k=tw.dataset.tw; coOpen.has(k)?coOpen.delete(k):coOpen.add(k); coRenderTreeKeep(); return; }
  const n=e.target.closest('[data-co]'); if(!n) return;
  coSel=n.dataset.co; coDept=n.dataset.dept||''; coCard=''; if(!coDept) coOpen.add(coSel);
  coRenderTreeKeep(); coRenderRight();
  if(window.innerWidth<900) $('#coHead').scrollIntoView({behavior:'smooth',block:'start'});
});
$('#coRight').addEventListener('click',e=>{
  if(e.target.closest('[data-alldept]')){ coDept=''; coRenderTreeKeep(); coRenderRight(); return; }
  const s=e.target.closest('[data-coside]'); if(s){ coSide=+s.dataset.coside; coRenderDetail(); return; }
  const z=e.target.closest('[data-zoom]'); if(z){ lightbox(z.dataset.zoom,'名片'); return; }
  if(e.target.closest('[data-coview]')) viewCard(coCard);
  if(e.target.closest('[data-coedit]')) editCard(coCard);
});
// 名片資料同步後，若正在看公司查詢就更新
function coRefresh(){ tcRefresh(); if(curTab==='companies'){ coRenderTreeKeep(); const a=document.activeElement; if(!(a&&a.closest&&a.closest('#coDetail'))) coRenderRight(); } }
// 從客戶名片清單跳到該公司
function openCompanyOf(id){ const c=cards.find(x=>x.id===id); if(!c) return; const g=companyGroups().find(x=>x.cards.includes(c)); if(!g) return;
  coSel=g.key; coDept=''; coCard=id; coOpen.add(g.key); $('#coSearch').value=''; switchTab('companies'); }

/* ============ 標籤查公司 ============ */
const tcSel=new Set();   // 勾選的標籤（小寫）
const lc=t=>t.toLowerCase();
// 公司是否符合：all＋co＝公司所有窗口的標籤合起來包含全部；all＋card＝某一張名片就有全部；any＝有任一個
function tcMatch(g){
  const want=[...tcSel]; if(!want.length) return null;
  const mode=$('#tcMode').value, scope=$('#tcScope').value;
  const hit=g.cards.filter(c=>{ const h=new Set(tagsOf(c).map(lc)); return mode==='all'&&scope==='card'?want.every(t=>h.has(t)):want.some(t=>h.has(t)); });
  if(!hit.length) return null;
  if(mode==='all'&&scope==='co'){ const u=new Set(g.cards.flatMap(c=>tagsOf(c).map(lc))); if(!want.every(t=>u.has(t))) return null; }
  const tags=new Set(hit.flatMap(c=>tagsOf(c)).filter(t=>tcSel.has(lc(t))));
  return {g,hit,tags:[...tags]};
}
const tcLV=ListView($('#tcList'),{id:'tag-companies',title:'標籤查公司',sort:{k:'name',dir:1},
  empty:()=>tcSel.size?'沒有符合的公司':'請在上方勾選標籤',
  cols:[{k:'name',label:'公司／機構',html:r=>`<b>${esc(r.g.name)}</b>`,val:r=>r.g.name},
    {k:'abbr',label:'英文縮稱',m:1,val:r=>r.g.abbr},
    {k:'matched',label:'符合的標籤',val:r=>r.tags,html:r=>r.tags.map(t=>`<span class="chip sm">${esc(t)}</span>`).join('')},
    {k:'hitn',label:'符合窗口數',nw:1,val:r=>r.hit.length+' / '+r.g.cards.length,sort:r=>String(r.hit.length).padStart(6,'0')},
    {k:'people',label:'符合的窗口',val:r=>r.hit.map(c=>[c.name||c.ename,c.title].filter(Boolean).join(' ')).join('、'),
      html:r=>r.hit.slice(0,8).map(c=>`<span class="tc-p">${esc(c.name||c.ename||'(未填姓名)')}${c.title?` <span class="muted">${esc(c.title)}</span>`:''}</span>`).join('')+(r.hit.length>8?`<span class="muted">…等 ${r.hit.length} 位</span>`:'')},
    {k:'depts',label:'部門',m:1,val:r=>[...new Set(r.hit.map(deptOf))].join('、')},
    {k:'alltags',label:'公司全部標籤',m:1,val:r=>[...new Set(r.g.cards.flatMap(tagsOf))],html:r=>[...new Set(r.g.cards.flatMap(tagsOf))].map(t=>`<span class="chip sm ${tcSel.has(lc(t))?'on':''}">${esc(t)}</span>`).join('')}],
  onRow:r=>{ coSel=r.g.key; coDept=''; coCard=r.hit[0]?r.hit[0].id:''; coOpen.add(r.g.key); $('#coSearch').value=''; switchTab('companies'); }});
function tcRenderTags(){
  const f=fzNorm($('#tcFind').value), ts=allTags();
  for(const t of [...tcSel]) if(!ts.some(x=>lc(x.t)===t)) tcSel.delete(t);   // 標籤被改名或刪除
  $('#tcTags').innerHTML=ts.length?ts.filter(x=>!f||fzNorm(x.t).includes(f)||tcSel.has(lc(x.t))).map(x=>`<label class="tc-tag ${tcSel.has(lc(x.t))?'on':''}"><input type="checkbox" value="${esc(lc(x.t))}" ${tcSel.has(lc(x.t))?'checked':''}> ${esc(x.t)} <span class="n">${x.n}</span></label>`).join('')||'<span class="muted">沒有符合的標籤</span>'
    :'<span class="muted">目前還沒有標籤。可在名片的「編輯」「公司查詢」或「批次標籤」加標籤。</span>';
}
function tcRender(reset){
  const res=tcSel.size?companyGroups().filter(g=>g.key!=='__none').map(tcMatch).filter(Boolean):[];
  tcLV.set(res,reset);
  $('#tcStat').textContent=tcSel.size?`已勾選 ${tcSel.size} 個標籤，符合 ${res.length} 家公司（${res.reduce((n,r)=>n+r.hit.length,0)} 位窗口）`:'';
}
TAB_HOOKS.tagco={ enter(){ tcRenderTags(); tcRender(); } };
$('#tcTags').addEventListener('change',e=>{ const cb=e.target.closest('input[type=checkbox]'); if(!cb) return;
  cb.checked?tcSel.add(cb.value):tcSel.delete(cb.value); cb.parentElement.classList.toggle('on',cb.checked); tcRender(true); });
$('#tcFind').addEventListener('input',tcRenderTags);
['#tcMode','#tcScope'].forEach(s=>$(s).addEventListener('change',()=>{ $('#tcScope').disabled=$('#tcMode').value==='any'; tcRender(true); }));
$('#tcClear').onclick=()=>{ tcSel.clear(); tcRenderTags(); tcRender(true); };
function tcRefresh(){ if(curTab==='tagco'){ tcRenderTags(); tcRender(); } }

/* ============ 客戶名片：標籤篩選、批次標籤、標籤管理、複製 Email ============ */
let sfTags=null;
function initTagFilter(){ sfTags=tagInput($('#sfTags'),[],{placeholder:'選擇或輸入標籤',addOnBlur:true,enterSubmits:false,onChange(){ renderCards(true); }}); }
function tagFilterOk(c){ const want=sfTags?sfTags.peek():[]; if(!want.length) return true;
  const have=new Set(tagsOf(c).map(t=>t.toLowerCase()));
  return $('#fTagMode').value==='any'?want.some(t=>have.has(t.toLowerCase())):want.every(t=>have.has(t.toLowerCase())); }
$('#fTagMode').addEventListener('change',()=>renderCards(true));
$('#searchForm').addEventListener('reset',()=>{ if(sfTags) sfTags.set([]); });
$('#btnBulkTag').onclick=()=>{
  const list=filtered(); if(!list.length){ alertBox('目前查詢結果沒有名片'); return; }
  const m=openModal(`<h2>批次標籤</h2><div class="body"><p style="margin-top:0">對目前查詢結果的 <b>${list.length}</b> 張名片：</p>
    <div class="field"><label>加上標籤</label><div id="btAdd"></div></div>
    <div class="field"><label>移除標籤</label><div id="btRm"></div></div>
    <p class="muted">提示：先用上方條件或模糊搜尋找出要的名片，再按「批次標籤」。</p><div class="err" id="btErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>套用</button></div>`,1);
  const a=tagInput(m.querySelector('#btAdd'),[],{enterSubmits:false}), r=tagInput(m.querySelector('#btRm'),[],{enterSubmits:false,placeholder:'要移除的標籤'});
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    const add=a.get(), rm=r.get(); if(!add.length&&!rm.length){ m.querySelector('#btErr').textContent='請輸入要加上或移除的標籤'; return; }
    const res=await api('cards/tags',{method:'POST',body:{ids:list.map(c=>c.id),add,remove:rm}});
    m.remove(); await loadCards(false); toast(`已更新 ${res.changed} 張名片的標籤`);
  });
};
$('#btnTagMgr').onclick=tagManager;
/* ============ v1.22.0 指定負責人、轉出（公司名片管理員；對象＝目前查詢結果） ============ */
$('#btnBulkOwner').onclick=()=>{
  const list=filtered(); if(!list.length){ alertBox('目前查詢結果沒有名片'); return; }
  const m=openModal(`<h2>指定負責人</h2><div class="body"><p style="margin-top:0">把目前查詢結果的 <b>${list.length}</b> 張名片指定給：</p>
    <div class="field"><label>負責人（本公司人員）</label><select id="boWho"><option value="">（取消負責人）</option>${cardPeople.map(p=>`<option value="${esc(p.email)}">${esc(p.display)}（${esc(p.email)}）</option>`).join('')}</select></div>
    <p class="muted">負責人可以修改自己負責的名片（即使不是維護人員）；名片清單可以用「負責人」欄排序、篩選。</p><div class="err" id="boErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>套用</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    try{ const r=await api('cards/owner',{method:'POST',body:{ids:list.map(c=>c.id),owner:m.querySelector('#boWho').value}});
      m.remove(); await loadCards(false); toast(`已更新 ${r.changed} 張名片的負責人`); }
    catch(e){ m.querySelector('#boErr').textContent=e.message; }
  });
};
$('#btnTransfer').onclick=()=>{
  const list=filtered(); if(!list.length){ alertBox('目前查詢結果沒有名片'); return; }
  const m=openModal(`<h2>轉出客戶名片到別家企業</h2><div class="body">
    <div class="notice warn">把目前查詢結果的 <b>${list.length}</b> 張名片移轉給別家企業：對方會收到名片，本公司這邊就看不到了（轉出前自動備份，可從「資料與備份」還原）。</div>
    <p class="muted">請向對方的公司名片管理員索取<b>企業代碼</b>與<b>加入金鑰</b>（在對方「企業資料」的加入 QR code 連結裡：…/join?c=<b>代碼</b>&amp;k=<b>金鑰</b>，也可以直接貼上整個連結）。${isAdmin()?'系統管理員可以不填金鑰。':''}</p>
    <div class="field"><label>對方企業代碼或加入連結</label><input type="text" id="tfCode" autocomplete="off" placeholder="例如 abc 或 https://…/join?c=abc&k=…"></div>
    <div class="field"><label>加入金鑰</label><input type="text" id="tfKey" autocomplete="off"></div>
    <p class="muted">負責人會清空；對方已有相同名片編號時自動換新編號。</p><div class="err" id="tfErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn danger" data-y>確定轉出</button></div>`,1);
  const code=m.querySelector('#tfCode'), key=m.querySelector('#tfKey');
  code.oninput=()=>{ try{ const u=new URL(code.value.trim()); if(u.searchParams.get('c')){ code.value=u.searchParams.get('c'); key.value=u.searchParams.get('k')||''; } }catch(e){} };
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    if(!code.value.trim()){ m.querySelector('#tfErr').textContent='請輸入對方的企業代碼'; return; }
    try{ const r=await api('cards/transfer',{method:'POST',body:{ids:list.map(c=>c.id),code:code.value.trim(),key:key.value.trim()}});
      m.remove(); await loadCards(false);
      alertBox(`已把 ${r.moved} 張名片轉出到「${r.to.name}」。`+(r.renamed.length?`\n其中 ${r.renamed.length} 張在對方換了新編號：${r.renamed.slice(0,10).map(x=>x.from+'→'+x.to).join('、')}${r.renamed.length>10?'…':''}`:'')); }
    catch(e){ m.querySelector('#tfErr').textContent=e.message; }
  });
};
/* ============ 標籤管理（分頁）：新增、查看、改名／合併、說明、刪除 ============ */
async function loadTagDefs(){ try{ tagDefs=(await api('tags')).tags||[]; }catch(e){} return tagDefs; }
function tagRows(){
  const m=new Map(allTags(true).map(x=>[x.t.toLowerCase(),{t:x.t,n:x.n,note:'',by:'',at:0}]));
  for(const d of tagDefs){ const k=d.name.toLowerCase(), o=m.get(k)||{t:d.name,n:0}; m.set(k,{...o,note:d.note||'',by:d.created_by||'',at:d.created_at||0}); }
  return [...m.values()];
}
const tagLV=ListView($('#tagList'),{id:'tags',title:'標籤清單',sort:{k:'n',dir:-1},pageSize:50,
  empty:()=>$('#tgFind').value?'沒有符合的標籤':'目前還沒有標籤，按「＋ 新增標籤」建立。',
  cols:[{k:'t',label:'標籤',html:x=>`<a href="#" data-q="${esc(x.t)}" title="查看有這個標籤的名片"><span class="chip">${esc(x.t)}</span></a>`},
    {k:'note',label:'說明'},
    {k:'n',label:'名片數',nw:1,val:x=>x.n+' 張',sort:x=>String(x.n).padStart(6,'0')},
    {k:'cos',label:'公司數',nw:1,m:1,val:x=>tagCompanyCount(x.t)+' 家',sort:x=>String(tagCompanyCount(x.t)).padStart(6,'0')},
    {k:'at',label:'建立',m:1,nw:1,val:x=>x.at?fmtTime(x.at)+(x.by?' '+x.by:''):'',sort:x=>x.at||''}],
  actions:x=>`<button class="btn sm" data-q="${esc(x.t)}">查看名片</button>${canEdit()?` <button class="btn sm" data-tedit="${esc(x.t)}">編輯</button> <button class="btn sm danger" data-tdel="${esc(x.t)}">刪除</button>`:''}`,
  onRow:x=>tagEdit(x.t)});
function tagCompanyCount(t){ const k=t.toLowerCase(); return companyGroups().filter(g=>g.cards.some(c=>tagsOf(c).some(x=>x.toLowerCase()===k))).length; }
function renderTagPage(reset){ const f=fzNorm($('#tgFind').value); const rows=tagRows().filter(x=>!f||fzNorm(x.t+x.note).includes(f));
  tagLV.set(rows,reset); $('#tgStat').textContent=`共 ${tagRows().length} 個標籤`; $('#btnTagNew').classList.toggle('hidden',!canEdit()); }
TAB_HOOKS.tags={ async enter(){ renderTagPage(); await loadTagDefs(); renderTagPage(); } };
$('#tgFind').addEventListener('input',()=>renderTagPage(true));
function tagManager(){ switchTab('tags'); }
function tagEdit(name){
  const x=name?tagRows().find(r=>r.t===name):null, ro=!canEdit();
  if(ro&&x){ $('#searchForm').reset(); setTimeout(()=>{ sfTags.set([x.t]); switchTab('cards'); renderCards(true); },0); return; }
  const m=openModal(`<h2>${x?'編輯標籤':'新增標籤'}</h2><div class="body">
    <div class="field"><label>標籤名稱</label><input type="text" id="tgName" maxlength="30" value="${esc(x?x.t:'')}" placeholder="例如：2026 電腦展"></div>
    <div class="field"><label>說明（選填）</label><input type="text" id="tgNote" maxlength="200" value="${esc(x?x.note:'')}" placeholder="這個標籤的用途"></div>
    ${x?`<p class="muted">目前有 ${x.n} 張名片使用這個標籤。改名會一起更新這些名片；改成已有的標籤名稱會<b>合併</b>成一個。</p>`:''}
    <div class="err" id="tgErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${x?'儲存':'新增'}</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  const go=async()=>{
    const nm=splitTags(m.querySelector('#tgName').value), note=m.querySelector('#tgNote').value.trim(), err=m.querySelector('#tgErr');
    if(nm.length!==1){ err.textContent=nm.length?'一次只能輸入一個標籤（不要用逗號、頓號）':'請輸入標籤名稱'; return; }
    const to=nm[0];
    if(!x){ await api('tags',{method:'POST',body:{name:to,note}}); m.remove(); await loadTagDefs(); renderTagPage(); toast(`已新增標籤「${to}」`); return; }
    const other=to.toLowerCase()!==x.t.toLowerCase()&&tagRows().find(r=>r.t.toLowerCase()===to.toLowerCase());
    const doIt=async()=>{ const r=await api('tags/'+encodeURIComponent(x.t),{method:'PUT',body:{name:to,note,_was_note:x.note||''}}); m.remove(); await loadCards(false); await loadTagDefs(); renderTagPage();
      toast(other?`已合併到「${other.t}」，更新 ${r.changed} 張名片`:to!==x.t?`已改名，更新 ${r.changed} 張名片`:'已儲存'); };
    if(other){ confirmBox(`「${other.t}」已經存在（${other.n} 張名片）。\n確定把「${x.t}」合併到「${other.t}」？合併後只剩一個標籤。`,()=>busy(null,doIt),'合併'); return; }
    await doIt();
  };
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),go);
  m.querySelector('#tgNote').addEventListener('keydown',e=>{ if(e.key==='Enter') m.querySelector('[data-y]').click(); });
}
$('#btnTagNew').onclick=()=>tagEdit(null);
$('#tagList').addEventListener('click',e=>{
  const q=e.target.closest('[data-q]'); if(q){ e.preventDefault(); e.stopPropagation(); const t=q.dataset.q; $('#searchForm').reset(); setTimeout(()=>{ sfTags.set([t]); switchTab('cards'); renderCards(true); },0); return; }
  const ed=e.target.closest('[data-tedit]'); if(ed){ tagEdit(ed.dataset.tedit); return; }
  const del=e.target.closest('[data-tdel]'); if(del){ const t=del.dataset.tdel, x=tagRows().find(r=>r.t===t);
    confirmBox(`確定刪除標籤「${t}」？${x&&x.n?`\n會從 ${x.n} 張名片上移除這個標籤（名片本身不會刪除）。`:''}`,()=>busy(null,async()=>{
      const r=await api('tags/'+encodeURIComponent(t),{method:'DELETE'}); await loadCards(false); await loadTagDefs(); renderTagPage(); toast(r.changed?`已刪除，並從 ${r.changed} 張名片移除`:'已刪除'); }),'刪除標籤'); }
});
$('#btnCopyEmails').onclick=async()=>{
  const em=[...new Set(filtered().flatMap(c=>String(c.email||'').split(/[;；,，\s]+/).filter(x=>x.includes('@'))))];
  if(!em.length){ alertBox('目前查詢結果沒有 Email'); return; }
  const text=em.join('; ');
  try{ await navigator.clipboard.writeText(text); toast(`已複製 ${em.length} 個 Email，可貼到郵件的收件人或密件副本`); }
  catch(e){ const m=openModal(`<h2>Email 清單（${em.length} 個）</h2><div class="body"><textarea rows="8" readonly style="width:100%">${esc(text)}</textarea></div><div class="foot"><button class="btn pri" data-x>關閉</button></div>`,1); m.querySelector('[data-x]').onclick=()=>m.remove(); m.querySelector('textarea').select(); }
};
