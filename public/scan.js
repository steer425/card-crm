'use strict';
/* 掃描暫存（批號、正反面、提醒下一張）與暫存修改（依批號逐筆修正後存檔）。依賴 app.js、showcase.js。 */

let scanBatches=[];
const LAST_BATCH_KEY='crm_last_batch';
const lsGet=k=>{try{return localStorage.getItem(k)}catch(e){return null}};
const lsSet=(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}};

async function loadBatches(){ const r=await api('scan/batches'); scanBatches=r.batches; return scanBatches; }
function batchLabel(b){ return `${b.id}（${b.total||0} 張${b.pending?`，待修改 ${b.pending}`:''}${b.saved?`，已存檔 ${b.saved}`:''}）`; }
function fillBatchSelect(sel,cur){
  sel.innerHTML=scanBatches.length?scanBatches.map(b=>`<option value="${esc(b.id)}" ${b.id===cur?'selected':''}>${esc(batchLabel(b))}</option>`).join('')
    :'<option value="">（尚無批號）</option>';
  if(cur && !scanBatches.some(b=>b.id===cur) && scanBatches[0]) sel.value=scanBatches[0].id;
  return sel.value;
}

/* ---------- 文字辨識（背景佇列） ---------- */
function ocrCanvasFrom(img){
  const w0=img.naturalWidth||img.width, h0=img.naturalHeight||img.height, sc=Math.min(1,2000/Math.max(w0,h0));
  const cv=document.createElement('canvas'); cv.width=Math.round(w0*sc); cv.height=Math.round(h0*sc);
  const g=cv.getContext('2d'); g.drawImage(img,0,0,cv.width,cv.height);
  const im=g.getImageData(0,0,cv.width,cv.height), p=im.data;
  for(let i=0;i<p.length;i+=4){ let y=0.299*p[i]+0.587*p[i+1]+0.114*p[i+2]; y=Math.max(0,Math.min(255,(y-128)*1.4+128)); p[i]=p[i+1]=p[i+2]=y; }
  eraseRules(p,cv.width,cv.height);
  g.putImageData(im,0,0); return cv;
}
// 擦掉名片上的分隔線（細長的橫線、直線），避免被辨識成 ——、||| 等亂碼。
// 只擦「很長又很細」的線；整條色塊（上面可能有白字）不會被擦掉。
function eraseRules(p,W,H){
  const dark=new Uint8Array(W*H); for(let i=0;i<W*H;i++) dark[i]=p[i*4]<120?1:0;
  const T=Math.max(3,Math.round(Math.min(W,H)*0.012));
  const mark=(long,lenOf,thick)=>{ // long: 1=橫線 0=直線
    const L=long?W:H, N=long?H:W, minRun=Math.round(L*0.25), m=new Uint8Array(W*H);
    const at=(a,b)=>long?b*W+a:a*W+b;   // a：沿線方向，b：垂直方向
    for(let b=0;b<N;b++){ let st=-1;
      for(let a=0;a<=L;a++){ const d=a<L&&dark[at(a,b)];
        if(d&&st<0) st=a; else if(!d&&st>=0){ if(a-st>=minRun) for(let x=st;x<a;x++) m[at(x,b)]=1; st=-1; } } }
    // 線的粗細：沿垂直方向連續被標記的長度，太粗（色塊）就不擦
    for(let a=0;a<L;a++){ let st=-1;
      for(let b=0;b<=N;b++){ const d=b<N&&m[at(a,b)];
        if(d&&st<0) st=b; else if(!d&&st>=0){ if(b-st<=T) for(let y=Math.max(0,st-1);y<Math.min(N,b+1);y++){ const i=at(a,y); p[i*4]=p[i*4+1]=p[i*4+2]=255; } st=-1; } } }
  };
  mark(1); mark(0);
}
// 整理辨識結果：去掉分隔線變成的符號（——、___、|||、•••），只剩符號的行整行拿掉
const RULE_CH='\\-_=~—–―─━‐‒|│┃¦‖.。·•●*#／/\\\\';
function cleanOcrLines(lines){
  const EDGE='\\-_=~—–―─━‐‒|│┃¦‖•●*', run=new RegExp('['+RULE_CH+']{3,}','g'), edge=new RegExp('^['+EDGE+'\\s]+|['+EDGE+'\\s]+$','g');
  return lines.map(t=>String(t).replace(run,' ').replace(/\s[|│┃¦]\s/g,'  ').replace(edge,'').replace(/\s{2,}/g,' ').trim())
    .filter(t=>{ const core=(t.match(/[\p{L}\p{N}]/gu)||[]).length, all=t.replace(/\s/g,'').length; return core>=2&&core/all>=0.4&&!/^[lI1|!¦\s]+$/.test(t); });
}
async function ocrSide(blobOrId){
  let blob=blobOrId;
  if(typeof blobOrId==='string'){ const r=await fetch(imgUrl(blobOrId),{credentials:'same-origin'}); if(!r.ok) throw new Error('讀取圖片失敗'); blob=await r.blob(); }
  const img=await loadImageFile(blob);
  const {data}=await ocrRecognize(ocrCanvasFrom(img));
  return cleanOcrLines((data.lines&&data.lines.length?data.lines.map(l=>l.text):String(data.text||'').split('\n')).map(s=>s.trim()).filter(Boolean));
}
// AI 辨識（Cloudflare Workers AI 看圖直接找欄位）。只用免費額度：額度用完或未啟用時，這次開啟頁面期間改用本機辨識
let aiDown='';
function aiNotice(msg){ if(aiDown) return; aiDown=msg; toast(msg); }
async function aiRead(path,opt){
  if(aiDown) return null;
  try{ return await api(path,opt); }
  catch(e){ if(e.status===503&&e.data&&(e.data.code==='quota'||e.data.code==='off')) aiNotice(e.message); else console.warn('AI 辨識失敗，改用本機辨識',e); return null; }
}
// 辨識一張暫存名片（正面＋背面），結果只填入空白欄位。先用 AI，不行再用瀏覽器本機辨識
async function ocrItem(item,blobs={}){
  const ai=await aiRead('ai/images',{method:'POST',body:{front:item.front||'',back:item.back||''}});
  let guess, ocr;
  if(ai&&(Object.keys(ai.fields||{}).length||(ai.lines.front||[]).length)){
    guess=ai.fields; ocr={front:ai.lines.front||[],back:ai.lines.back||[],fields:ai.fields,src:'ai',provider:ai.provider||'',model:ai.model,at:Date.now()};
  }else{
    const front=item.front?await ocrSide(blobs.front||item.front):[];
    const back=item.back?await ocrSide(blobs.back||item.back):[];
    guess=CardGuess.guessFields(front.concat(back)).fields; ocr={front,back,src:'local',at:Date.now()};
  }
  const r=await api('scan/items/'+encodeURIComponent(item.id),{method:'PUT',body:{guess,ocr}});
  return r.item;
}
const ocrQueue=[]; let ocrBusy=false;
function enqueueOcr(item,blobs){ ocrQueue.push({item,blobs}); setThumbState(item.id,'wait'); runOcrQueue(); }
async function runOcrQueue(){
  if(ocrBusy) return; ocrBusy=true;
  while(ocrQueue.length){
    const {item,blobs}=ocrQueue.shift();
    setThumbState(item.id,'run');
    try{ const it=await ocrItem(item,blobs); setThumbState(item.id,'done',it); }
    catch(e){ setThumbState(item.id,'fail'); console.warn('辨識失敗',e); }
  }
  ocrBusy=false;
}
const thumbInfo={};  // 掃描頁縮圖：item id → {item, state}
function setThumbState(id,state,item){
  if(!thumbInfo[id]) return; thumbInfo[id].state=state; if(item) thumbInfo[id].item=item;
  const el=document.querySelector(`#scanThumbs [data-it="${CSS.escape(id)}"] .st`);
  if(el) el.textContent=OCR_ST[state]||'';
}
const OCR_ST={wait:'等待辨識',run:'辨識中…',done:'已辨識 ✓',fail:'辨識失敗（可到暫存修改重試）'};

/* ============ 掃描暫存 ============ */
// 左欄正面、右欄背面。拍攝或選檔後在瀏覽器做基本校正（轉正、裁成名片大小、橫式、亮度），
// 按「影像存檔」才上傳並建立暫存名片；點下方縮圖可重新編輯或刪除。
let scBatch='', scStream=null, scBusy=false, scSelToken=0, scEdit=null;
const SIDE_NAMES={front:'正面',back:'背面'};
const blankSide=()=>({orig:null,rot:0,raw:false,canvas:null,cropped:false,id:'',changed:false,guide:false});
let scSides={front:blankSide(),back:blankSide()};
TAB_HOOKS.scan={ enter(){ scanEnter(); }, leave(){ scStopCam(); } };

async function scanEnter(){
  try{ await loadBatches(); }catch(e){ alertBox(e.message); return; }
  const want=scBatch||lsGet(LAST_BATCH_KEY)||'';
  const v=fillBatchSelect($('#scanBatchSel'),want);
  await scanSelect(v);
}
async function scanSelect(id){
  if(id!==scBatch) scResetSides();
  scBatch=id||''; if(scBatch) lsSet(LAST_BATCH_KEY,scBatch);
  $('#scanNoBatch').classList.toggle('hidden',!!scBatch); $('#scanWork').classList.toggle('hidden',!scBatch);
  if(!scBatch) return;
  const token=++scSelToken;
  try{
    const r=await api('scan/batches/'+encodeURIComponent(scBatch));
    if(token!==scSelToken) return;   // 期間又切換了批號
    $('#scanThumbs').innerHTML='';
    r.items.forEach(it=>{ thumbInfo[it.id]=thumbInfo[it.id]||{item:it,state:it.ocr?'done':''}; addThumb(it); });
    scanCount(r.items.length);
  }catch(e){ alertBox(e.message); }
  scanRender(); scanMeta(); pairRender();
}
function scanMeta(){
  const b=scanBatches.find(x=>x.id===scBatch);
  $('#btnRenameBatch').classList.toggle('hidden',!scBatch);
  $('#scanBatchMeta').innerHTML=b?batchPeopleHtml(b,true):'';
}
function scanCount(n){
  $('#scanCount').textContent=`（${n} 張）`;
  const b=scanBatches.find(x=>x.id===scBatch), o=[...$('#scanBatchSel').options].find(x=>x.value===scBatch);
  if(b&&o&&b.total!==n){ b.pending=(b.pending||0)+(n-(b.total||0)); b.total=n; o.textContent=batchLabel(b); }
}
function beep(){
  try{ const A=window.AudioContext||window.webkitAudioContext; const a=new A(), o=a.createOscillator(), g=a.createGain();
    o.frequency.value=880; g.gain.value=0.08; o.connect(g); g.connect(a.destination); o.start(); setTimeout(()=>{o.frequency.value=1320},120); setTimeout(()=>{o.stop();a.close()},260); }catch(e){}
  try{ navigator.vibrate&&navigator.vibrate(120); }catch(e){}
}
function addThumb(it){
  const info=thumbInfo[it.id]||(thumbInfo[it.id]={item:it,state:''});
  const old=document.querySelector(`#scanThumbs [data-it="${CSS.escape(it.id)}"]`);
  const d=document.createElement('div'); d.className='thumb'+(scEdit&&scEdit.id===it.id?' editing':''); d.dataset.it=it.id;
  const nm=it.data&&(it.data.name||it.data.company)||'';
  d.innerHTML=`<div class="no">#${it.seq}${it.status==='pending'?' <span class="muted">點一下可編輯</span>':''}</div><img src="${thumbUrl(it.front)}" alt="" loading="lazy">${it.back?`<img src="${thumbUrl(it.back)}" alt="" loading="lazy">`:'<div class="nob">無背面</div>'}
    <div class="st">${it.status==='saved'?'已存為客戶 '+esc(it.card_id):(OCR_ST[info.state]||'')}</div>${nm?`<div class="nm">${esc(nm)}</div>`:''}`;
  if(old) old.replaceWith(d); else $('#scanThumbs').prepend(d);
}
function setUpProg(p,msg){ const b=$('#scUpProg'); if(p===null){b.classList.add('hidden');return;} b.classList.remove('hidden'); b.firstElementChild.style.width=Math.round(p*100)+'%'; b.lastElementChild.textContent=msg; }

/* ---- 左右兩欄 ---- */
function scResetSides(){ scSides={front:blankSide(),back:blankSide()}; scEdit=null; }
function nextNo(){ if(scEdit) return scEdit.seq; let m=0; Object.values(thumbInfo).forEach(t=>{ if(t.item.batch_id===scBatch&&document.querySelector(`#scanThumbs [data-it="${CSS.escape(t.item.id)}"]`)) m=Math.max(m,t.item.seq); }); return m+1; }
function scanRender(flash){
  const f=scSides.front, b=scSides.back;
  const p=$('#scanPrompt');
  p.innerHTML=(flash?`<div class="done-msg">✅ ${esc(flash)}</div>`:'')+
    (scEdit?`<div class="big">正在編輯第 ${scEdit.seq} 張的影像</div><div class="muted">可重拍、換圖或旋轉，改好按「儲存修改」；不要這張可按「刪除這張」。</div>`
      :`<div class="big">第 ${nextNo()} 張名片</div><div class="muted">${!f.canvas?'先拍攝或選擇左邊的【正面】':!b.canvas?'接著翻面，拍攝或選擇右邊的【背面】；沒有背面可直接按「影像存檔」':'正反面都好了，請按「影像存檔」'}</div>`);
  p.classList.toggle('editing',!!scEdit);
  if(flash){ p.classList.remove('pulse'); void p.offsetWidth; p.classList.add('pulse'); }
  for(const k of ['front','back']){
    const s=scSides[k], col=$(`.side-col[data-side="${k}"]`);
    col.classList.toggle('next',!scEdit&&(k==='front'?!f.canvas:(f.canvas&&!b.canvas)));
    const pv=col.querySelector('.side-prev'); pv.innerHTML='';
    if(s.canvas){ const c=s.canvas; c.className='prev-img'; pv.appendChild(c); }
    else pv.innerHTML=`<div class="ph">${k==='front'?'尚未有正面影像':'尚未有背面影像（可留空）'}</div>`;
    col.querySelector('.side-note').textContent=!s.canvas?'':s.raw?'使用原圖':s.cropped?'已自動轉正、裁成名片大小並校正亮度':'未偵測到明確的名片邊緣，已校正亮度（可旋轉或換圖）';
    col.querySelectorAll('[data-rot],[data-clear]').forEach(x=>x.disabled=!s.canvas);
    const rawBtn=col.querySelector('[data-raw]'); rawBtn.disabled=!s.orig; rawBtn.textContent=s.raw?'改回自動裁切':'改用原圖';
    col.querySelector('[data-shoot]').textContent=scStream?`拍攝${SIDE_NAMES[k]}`:`開相機拍${SIDE_NAMES[k]}`;
  }
  // 相機畫面：點畫面中央拍攝下一面；拍好正面可直接存檔
  const want=!f.canvas?'front':!b.canvas?'back':'';
  $('#scCamShotTxt').textContent=want?`點畫面拍${SIDE_NAMES[want]}`:'正反面都拍好了，點這裡上傳';
  $('#scCamShot').classList.toggle('done',!want);
  const bar=$('#scCamBar');
  bar.classList.toggle('hidden',!f.canvas);
  $('#scCamBox').classList.toggle('has-bar',!!f.canvas);
  bar.innerHTML=f.canvas?`<span>${b.canvas?'正反面都拍好了':'正面已拍好，翻面後點畫面拍背面'}</span><button type="button" class="btn pri" data-camsave>${scEdit?'儲存修改':b.canvas?'直接上傳':'直接存檔（不拍背面）'}</button>`:'';
  $('#scSave').textContent=scEdit?'儲存修改':'影像存檔';
  $('#scSave').disabled=!f.canvas;
  $('#scCancel').classList.toggle('hidden',!scEdit&&!f.canvas&&!b.canvas);
  $('#scCancel').textContent=scEdit?'取消編輯':'清除重來';
  $('#scDel').classList.toggle('hidden',!scEdit);
  document.querySelectorAll('#scanThumbs .thumb').forEach(t=>t.classList.toggle('editing',!!scEdit&&t.dataset.it===scEdit.id));
}
// 依目前設定（自動校正/原圖、旋轉角度）重新產生欄位影像
function scProcess(k){
  const s=scSides[k]; if(!s.orig){ s.canvas=null; return; }
  let c, cropped=false;
  if(s.raw) c=ImgFix.toCanvas(s.orig);
  else { const r=ImgFix.autoCorrect(s.orig,{guide:s.guide}); c=r.canvas; cropped=r.cropped; }
  s.canvas=ImgFix.rotateCanvas(c,s.rot); s.cropped=cropped;
}
async function scSetImage(k,src,guide){
  if(!scBatch){ alertBox('請先開始新批次'); return; }
  try{
    if(src instanceof Blob) src=await loadImageFile(src);
    const s=scSides[k]; s.orig=src; s.rot=0; s.raw=false; s.changed=true; s.id=''; s.guide=!!guide;
    scProcess(k); scanRender(); beep();
    // 判斷文字方向（上下顛倒、橫躺），轉正後再顯示；使用者還可以用旋轉按鈕自己調整
    const deg=await ImgFix.uprightDeg(s.canvas);
    if(deg&&s.orig===src&&!s.rot){ s.rot=deg; scProcess(k); scanRender(); }
    if(scSides.front.canvas&&scSides.back.canvas) askUpload();
  }catch(e){ alertBox(e.message); }
}
// 正反面都有影像時詢問是否直接上傳
function askUpload(){
  if(document.querySelector('.modal[data-ask-up]')) return;
  const m=openModal(`<h2>${scEdit?'正反面都好了':'完成掃描？'}</h2><div class="body">${scEdit?`第 ${scEdit.seq} 張的正反面都有影像了，是否直接儲存修改？`:'正反面都有影像了，是否已經完成掃描，直接上傳？'}
    <div class="ask-prev">${['front','back'].map(k=>`<figure><figcaption>${SIDE_NAMES[k]}</figcaption><img src="${scSides[k].canvas.toDataURL('image/jpeg',0.6)}" alt=""></figure>`).join('')}</div>
    <p class="muted" style="margin-bottom:0">影像不滿意可以按「還要調整」，重拍、換圖或旋轉後再存檔。</p></div>
    <div class="foot"><button class="btn" data-n>還要調整</button><button class="btn pri" data-y>${scEdit?'儲存修改':'直接上傳'}</button></div>`,1);
  m.querySelector('.modal').dataset.askUp='1';
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>{ m.remove(); $('#scSave').click(); };
}
function camTap(){
  if(!scStream||scBusy) return;
  const k=!scSides.front.canvas?'front':!scSides.back.canvas?'back':'';
  if(k) scSetImage(k,grabFrame(),true); else askUpload();
}
$('#scPreview').addEventListener('click',camTap);
$('#scCamShot').addEventListener('click',camTap);
$('#scCamBar').addEventListener('click',e=>{ if(e.target.closest('[data-camsave]')) $('#scSave').click(); });
document.querySelector('.side-grid').addEventListener('click',e=>{
  const t=e.target.closest('button'); if(!t) return;
  const k=t.closest('.side-col').dataset.side, s=scSides[k];
  if(t.dataset.shoot!==undefined){ if(scStream) scSetImage(k,grabFrame(),true); else scStartCam(); }
  else if(t.dataset.pick!==undefined) pickFile(false).then(f=>{ if(f[0]) scSetImage(k,f[0]); });
  else if(t.dataset.rot!==undefined){ s.rot=(s.rot+90)%360; s.changed=true; scProcess(k); scanRender(); }
  else if(t.dataset.raw!==undefined){ s.raw=!s.raw; s.changed=true; scProcess(k); scanRender(); }
  else if(t.dataset.clear!==undefined){ scSides[k]=blankSide(); if(scEdit) scSides[k].changed=true; scanRender(); }
});
// 影像存檔／儲存修改
$('#scSave').onclick=()=>{ if(scBusy) return; scBusy=true; scSaveImages().finally(()=>{ scBusy=false; setUpProg(null); }); };
async function scSaveImages(){
  const f=scSides.front, b=scSides.back;
  if(!f.canvas){ alertBox('請先拍攝或選擇正面'); return; }
  try{
    setUpProg(0.2,'壓縮影像…');
    const blobs={}, ids={};
    for(const k of ['front','back']){
      const s=scSides[k];
      if(s.canvas&&(s.changed||!s.id)){ setUpProg(k==='front'?0.45:0.75,`上傳${SIDE_NAMES[k]}…`); const u=await uploadCardImage(s.canvas,(s.cropped||s.rot||s.guide)&&s.orig?s.orig:null); ids[k]=u.id; blobs[k]=u.blob; }
      else ids[k]=s.canvas?s.id:'';
    }
    if(scEdit){
      const r=await api('scan/items/'+encodeURIComponent(scEdit.id),{method:'PUT',body:{front:ids.front,back:ids.back}});
      thumbInfo[r.item.id]={item:r.item,state:thumbInfo[r.item.id]?.state||''};
      const changed=blobs.front||blobs.back; const seq=scEdit.seq;
      scResetSides(); addThumb(r.item);
      if(changed) enqueueOcr(r.item,blobs);
      scanRender(`第 ${seq} 張影像已更新`); toast('已儲存修改');
    }else{
      const r=await api('scan/batches/'+encodeURIComponent(scBatch)+'/items',{method:'POST',body:{front:ids.front,back:ids.back}});
      thumbInfo[r.item.id]={item:r.item,state:'wait'}; addThumb(r.item); scanCount($('#scanThumbs').children.length);
      enqueueOcr(r.item,blobs);
      scResetSides(); scanRender(`第 ${r.item.seq} 張影像已存檔！請放上下一張名片`); beep();
    }
  }catch(e){ alertBox('存檔失敗：'+e.message); }
}
$('#scCancel').onclick=()=>{ scResetSides(); scanRender(); };
$('#scDel').onclick=()=>{ if(!scEdit) return; const it=scEdit;
  confirmBox(`確定刪除第 ${it.seq} 張的暫存影像？刪除後無法復原。`,()=>busy(null,async()=>{
    await api('scan/items/'+encodeURIComponent(it.id),{method:'DELETE'});
    const el=document.querySelector(`#scanThumbs [data-it="${CSS.escape(it.id)}"]`); if(el) el.remove();
    delete thumbInfo[it.id]; scResetSides(); scanCount($('#scanThumbs').children.length); scanRender(); toast('已刪除');
  }),'確定刪除'); };
// 點縮圖：待修改的載入兩欄重新編輯；已存成客戶的開啟客戶名片
$('#scanThumbs').addEventListener('click',async e=>{
  const t=e.target.closest('[data-it]'); if(!t||scBusy) return;
  const it=(thumbInfo[t.dataset.it]||{}).item; if(!it) return;
  if(it.status==='saved'){ viewCard(it.card_id); return; }
  scBusy=true;
  try{
    setUpProg(0.5,'載入影像…');
    const load=async id=>{ const r=await fetch(imgUrl(id),{credentials:'same-origin'}); if(!r.ok) throw new Error('讀取圖片失敗'); return loadImageFile(await r.blob()); };
    const sides={front:blankSide(),back:blankSide()};
    for(const k of ['front','back']) if(it[k]){ const img=await load(it[k]); Object.assign(sides[k],{orig:img,raw:true,id:it[k],canvas:ImgFix.toCanvas(img)}); }
    scSides=sides; scEdit=it; scanRender(); $('#scanPrompt').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){ alertBox(e.message); }
  finally{ scBusy=false; setUpProg(null); }
});
$('#scanBatchSel').onchange=e=>scanSelect(e.target.value);
$('#btnNewBatch').onclick=e=>busy(e.target,async()=>{
  const sug=(await api('scan/next-batch-id')).id;
  batchDialog({title:'開始新批次',id:sug,note:'',ok:'建立批次',
    hint:'已帶入系統建議的批號，可以直接使用，也可以改成自己的編號（最多 40 個字，不能有 / \\ # ? %）。',
    async save(id,note){ const r=await api('scan/batches',{method:'POST',body:{id,note}});
      await loadBatches(); fillBatchSelect($('#scanBatchSel'),r.batch.id); await scanSelect(r.batch.id); toast('新批號 '+r.batch.id); }});
});
$('#btnRenameBatch').onclick=()=>{ const b=scanBatches.find(x=>x.id===scBatch); if(b) renameBatch(b,async nb=>{ fillBatchSelect($('#scanBatchSel'),nb); await scanSelect(nb); }); };
$('#btnBatchQuery').onclick=()=>batchQuery();
$('#rvBatchQuery').onclick=()=>batchQuery();

/* ---------- 批號對話框、修改批號、批次查詢 ---------- */
function batchDialog(o){
  const m=openModal(`<h2>${esc(o.title)}</h2><div class="body">
    ${o.hint?`<p class="muted" style="margin-top:0">${esc(o.hint)}</p>`:''}
    <div class="field"><label for="bdId">批號</label><input type="text" id="bdId" maxlength="40" value="${esc(o.id)}"></div>
    <div class="field"><label for="bdNote">說明（選填）</label><input type="text" id="bdNote" maxlength="200" value="${esc(o.note||'')}" placeholder="例如：12/2 展覽、王經理交來的名片"></div>
    <div class="err" id="bdErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${esc(o.ok)}</button></div>`,1);
  const inp=m.querySelector('#bdId'); setTimeout(()=>inp.select(),40);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  const go=async()=>{ const b=m.querySelector('[data-y]'); if(b.disabled) return; b.disabled=true; m.querySelector('#bdErr').textContent='';
    try{ await o.save(inp.value.trim(),m.querySelector('#bdNote').value.trim()); m.remove(); }
    catch(e){ m.querySelector('#bdErr').textContent=e.message; }
    finally{ b.disabled=false; } };
  m.querySelector('[data-y]').onclick=go;
  m.querySelectorAll('input').forEach(i=>i.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); go(); } }));
}
function renameBatch(b,after){
  batchDialog({title:'修改批號',id:b.id,note:b.note,ok:'儲存',hint:`目前批號：${b.id}。修改後，這一批的暫存名片和處理紀錄會一起改到新批號。`,
    async save(id,note){
      const r=await api('scan/batches/'+encodeURIComponent(b.id),{method:'PUT',body:{id,note}});
      if(lsGet(LAST_BATCH_KEY)===b.id) lsSet(LAST_BATCH_KEY,r.batch.id);
      if(scBatch===b.id) scBatch=r.batch.id;
      if(rvBatch===b.id) rvBatch=r.batch.id;
      await loadBatches(); toast(r.batch.id!==b.id?'批號已改為 '+r.batch.id:'已儲存');
      if(after) await after(r.batch.id);
    }});
}
const PEOPLE_KIND={create:'建立',scan:'拍攝上傳',edit:'修改',save:'存檔',discard:'捨棄',rename:'改批號'};
const pName=p=>p.display||p.email;
function batchPeopleHtml(b,short){
  const by={}; (b.people||[]).forEach(p=>{ (by[p.email]||=( {name:pName(p),email:p.email,k:[]} )).k.push(p); });
  const creator=(b.people||[]).find(p=>p.kind==='create');
  const list=Object.values(by).map(x=>`<span class="pp" title="${esc(x.email)}"><b>${esc(x.name)}</b> ${x.k.map(p=>esc(PEOPLE_KIND[p.kind]||p.kind)+(p.n>1&&p.kind!=='create'?' '+p.n:'')).join('、')}</span>`).join(short?'　':'<br>');
  if(short) return `建立：${esc(creator?pName(creator):b.created_by||'—')}　${esc(fmtTime(b.created_at))}${b.note?'　說明：'+esc(b.note):''}${list?'<br>處理人員：'+list:''}`;
  return list||'<span class="muted">—</span>';
}
function batchQuery(){
  const m=openModal(`<h2>批次查詢</h2><div class="body">
    <form class="bq-form" id="bqForm" autocomplete="off">
      <div><label for="bqQ">批號</label><input type="search" id="bqQ" placeholder="輸入批號的任一段"></div>
      <div><label for="bqP">處理人員</label><input type="search" id="bqP" placeholder="姓名、帳號或 Email"></div>
      <div><label for="bqFrom">日期</label><div class="range"><input type="date" id="bqFrom"><span>～</span><input type="date" id="bqTo"></div></div>
      <div class="bq-btns"><button class="btn pri" type="submit">查詢</button> <button class="btn" type="button" data-clear>清除</button></div>
    </form>
    <div class="stat" id="bqStat" style="margin:8px 0"></div>
    <div id="bqList"></div>
    </div><div class="foot"><button class="btn pri" data-x>關閉</button></div>`);
  m.querySelector('.modal').classList.add('wide');
  m.querySelector('[data-x]').onclick=()=>m.remove();
  let rows=[];
  const creatorOf=b=>{ const cr=(b.people||[]).find(p=>p.kind==='create'); return cr?pName(cr):b.created_by||'—'; };
  const lv=ListView(m.querySelector('#bqList'),{id:'batches',title:'掃描批次',sort:{k:'created_at',dir:-1},pageSize:20,empty:'沒有符合的批次',count:false,cols:[
    {k:'id',label:'批號',nw:1,val:b=>b.id+(b.note?'\n'+b.note:''),sort:b=>b.id,html:b=>`<b>${esc(b.id)}</b>${b.note?`<br><span class="muted">${esc(b.note)}</span>`:''}`},
    {k:'created_at',label:'建立',nw:1,val:b=>creatorOf(b)+' '+fmtTime(b.created_at),sort:b=>b.created_at||'',html:b=>`${esc(creatorOf(b))}<br><span class="muted">${esc(fmtTime(b.created_at))}</span>`},
    {k:'people',label:'處理人員',val:b=>Object.values((b.people||[]).reduce((o,p)=>{ (o[p.email]||=( {n:pName(p),k:[]} )).k.push(PEOPLE_KIND[p.kind]||p.kind); return o; },{})).map(x=>x.n+' '+x.k.join('、')).join('\n'),html:b=>batchPeopleHtml(b)},
    {k:'total',label:'張數',nw:1,sort:b=>String(b.total).padStart(6,'0'),val:b=>`${b.total} 張`+(b.pending?`，待修改 ${b.pending}`:'')+(b.saved?`，已存檔 ${b.saved}`:''),html:b=>`${b.total} 張${b.pending?`<br><span class="muted">待修改 ${b.pending}</span>`:''}${b.saved?`<br><span class="muted">已存檔 ${b.saved}</span>`:''}`},
    {k:'last_at',label:'最後處理',m:1,nw:1,val:b=>fmtTime(b.last_at),sort:b=>b.last_at||''}],
    actions:b=>`<button class="btn sm pri" data-open="${esc(b.id)}">開啟</button> <button class="btn sm" data-ren="${esc(b.id)}">修改批號</button>`});
  const run=async()=>{
    const qs=new URLSearchParams(); [['q','#bqQ'],['person','#bqP'],['from','#bqFrom'],['to','#bqTo']].forEach(([k,s])=>{ const v=m.querySelector(s).value.trim(); if(v) qs.set(k,v); });
    m.querySelector('#bqStat').textContent='查詢中…';
    try{ rows=(await api('scan/batches'+(qs.toString()?'?'+qs:''))).batches; }catch(e){ m.querySelector('#bqStat').textContent=e.message; return; }
    m.querySelector('#bqStat').textContent=`共 ${rows.length} 個批次`+(rows.length>=500?'（只顯示最近 500 個，請加條件縮小範圍）':'');
    lv.set(rows,true);
  };
  m.querySelector('#bqForm').addEventListener('submit',e=>{ e.preventDefault(); run(); });
  m.querySelector('[data-clear]').onclick=()=>{ m.querySelector('#bqForm').reset(); run(); };
  m.querySelector('#bqList').addEventListener('click',e=>{
    const t=e.target.closest('[data-open],[data-ren]'); if(!t) return;
    const id=t.dataset.open??t.dataset.ren, b=rows.find(x=>x.id===id); if(!b) return;
    if(t.dataset.open!==undefined){ m.remove(); lsSet(LAST_BATCH_KEY,b.id); switchTab('review/'+b.id); }
    else renameBatch(b,async nb=>{ await run(); if(curTab==='scan'){ fillBatchSelect($('#scanBatchSel'),scBatch); scanMeta(); } if(curTab==='review'){ fillBatchSelect($('#rvBatchSel'),rvBatch); } });
  });
  run();
}
$('#btnGoReview').onclick=()=>{ if(scBatch) lsSet(LAST_BATCH_KEY,scBatch); switchTab('review/'+scBatch); };

/* ---- 相機：自己把影像畫成橫式預覽（不依賴瀏覽器的 object-fit，iPhone 直拿也一樣），拍下的範圍＝預覽範圍 ---- */
const CAM_RATIO=16/9;
let scRaf=0;
function camCrop(v){
  const vw=v.videoWidth, vh=v.videoHeight; let sx=0,sy=0,sw=vw,sh=vh;
  if(vw/vh>CAM_RATIO){ sw=Math.round(vh*CAM_RATIO); sx=Math.round((vw-sw)/2); } else { sh=Math.round(vw/CAM_RATIO); sy=Math.round((vh-sh)/2); }
  return {sx,sy,sw,sh};
}
function camLoop(){
  const v=$('#scVideo'), c=$('#scPreview');
  if(!scStream) return;
  if(v.videoWidth&&v.videoHeight){
    const box=$('#scCamBox'), dpr=Math.min(2,window.devicePixelRatio||1), W=Math.round(box.clientWidth*dpr), H=Math.round(W/CAM_RATIO);
    if(c.width!==W||c.height!==H){ c.width=W; c.height=H; }
    const r=camCrop(v); c.getContext('2d').drawImage(v,r.sx,r.sy,r.sw,r.sh,0,0,W,H);
  }
  scRaf=requestAnimationFrame(camLoop);
}
async function scStartCam(){
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){ alertBox('這個瀏覽器無法開啟相機，請改用「選擇圖片檔」（手機選檔時也可以直接拍照）。'); return; }
  try{
    scStream=await CamPick.open([3840,2160]);
    const v=$('#scVideo'); v.srcObject=scStream; await v.play();
    CamPick.bind($('#scCamSel'),scStream,()=>{ scStopCam(); scStartCam(); });
    $('#scCamBox').classList.remove('hidden');
    cancelAnimationFrame(scRaf); camLoop();
    scanRender(); $('#scCamBox').scrollIntoView({behavior:'smooth',block:'center'});
  }catch(e){ scStream=null; alertBox('無法開啟相機：'+(e.name==='NotAllowedError'?'請允許瀏覽器使用相機':e.message)+'\n也可以改用「選擇圖片檔」。'); }
}
function grabFrame(){
  const v=$('#scVideo'), r=camCrop(v), c=document.createElement('canvas'); c.width=r.sw; c.height=r.sh;
  c.getContext('2d').drawImage(v,r.sx,r.sy,r.sw,r.sh,0,0,r.sw,r.sh); return c;
}
function scStopCam(){ cancelAnimationFrame(scRaf); if(scStream){scStream.getTracks().forEach(t=>t.stop());scStream=null;}
  $('#scCamBox').classList.add('hidden'); if(curTab==='scan') scanRender(); }
$('#scCamOff').onclick=scStopCam;

async function fixAndUpload(file){ const img=await loadImageFile(file), r=await ImgFix.process(img); return (await uploadCardImage(r.canvas,r.cropped||r.deg?img:null)).id; }

/* ============ 暫存修改 ============ */
let rvBatch='', rvItems=[], rvCur=null, rvDirty=false, rvOcrEdit=null;
TAB_HOOKS.review={ enter(arg){ reviewEnter(arg); }, leave(){ rvAutoSave(); } };

async function reviewEnter(arg){
  try{ await loadBatches(); }catch(e){ alertBox(e.message); return; }
  const v=fillBatchSelect($('#rvBatchSel'),arg||rvBatch||lsGet(LAST_BATCH_KEY)||'');
  await rvSelectBatch(v);
}
async function rvSelectBatch(id){
  await rvAutoSave();
  rvBatch=id||''; if(rvBatch) lsSet(LAST_BATCH_KEY,rvBatch);
  if(!rvBatch){ rvItems=[]; rvCur=null; $('#rvList').innerHTML=''; $('#rvBatchInfo').textContent=''; $('#rvEditor').innerHTML='<p class="muted">還沒有掃描批號，請先到「掃描暫存」掃描名片。</p>'; return; }
  try{ const r=await api('scan/batches/'+encodeURIComponent(rvBatch)); rvItems=r.items; }catch(e){ alertBox(e.message); return; }
  const want=lsGet('crm_review_item'); lsSet('crm_review_item','');
  const first=rvItems.find(i=>i.id===want)||rvItems.find(i=>i.status==='pending')||rvItems[0];
  rvRenderList(); rvOpen(first?first.id:null);
}
function rvRenderList(){
  const p=rvItems.filter(i=>i.status==='pending').length, s=rvItems.length-p;
  $('#rvBatchInfo').textContent=rvItems.length?`共 ${rvItems.length} 張：待修改 ${p}、已存檔 ${s}`:'這個批號還沒有名片';
  $('#rvList').innerHTML=rvItems.map(i=>{ const d=i.data||{};
    return `<button class="rv-item ${rvCur&&rvCur.id===i.id?'on':''} ${i.status}" data-rv="${esc(i.id)}"><span class="no">#${i.seq}</span>
      <span class="t">${esc(d.name||d.ename||'')}${d.company?`<small>${esc(d.company)}</small>`:''}${!d.name&&!d.ename&&!d.company?'<small class="muted">'+(i.ocr?'（未辨識出姓名）':'（尚未辨識）')+'</small>':''}</span>
      <span class="b">${i.status==='saved'?'已存檔':'待修改'}</span></button>`; }).join('');
}
$('#rvBatchSel').onchange=e=>rvSelectBatch(e.target.value);
$('#rvList').addEventListener('click',async e=>{ const b=e.target.closest('[data-rv]'); if(!b) return; await rvAutoSave(); rvOpen(b.dataset.rv); });

function rvForm(){ return $('#rvForm'); }
let rvMode=lsGet('crm_rv_mode')==='full'?'full':'map', rvPick='';
function rvOpen(id){
  if(!rvCur||rvCur.id!==id){ rvDirty=false; rvOcrEdit=null; }
  rvCur=rvItems.find(i=>i.id===id)||null; rvPick=''; rvRenderList();
  const ed=$('#rvEditor');
  if(!rvCur){ ed.innerHTML='<p class="muted">這個批號還沒有名片。</p>'; return; }
  const it=rvCur, idx=rvItems.indexOf(it), saved=it.status==='saved';
  const d={created:today(),...it.data};
  // 辨識出的每一行（正面在前、背面在後），可手動修改；並標出系統猜測的欄位
  const lines=rvLines(it);
  ed.innerHTML=`<div class="rv-head"><h3 class="h" style="margin:0">批號 ${esc(it.batch_id)}　第 ${it.seq} 張 ${saved?`<span class="tag ok">已存檔為客戶 ${esc(it.card_id)}</span>`:''}</h3>
      <span class="spacer"></span><button class="btn sm" data-nav="-1" ${idx<=0?'disabled':''}>‹ 上一筆</button><button class="btn sm" data-nav="1" ${idx>=rvItems.length-1?'disabled':''}>下一筆 ›</button></div>
    <div class="rv-imgs">${[['front','正面'],['back','背面']].map(([k,l])=>`<div><div class="muted">${l}</div>${it[k]?progImg(it[k],`alt="${l}" data-zoom="${esc(it[k])}" data-zt="${l}"`):'<div class="ph">無</div>'}
      ${saved?'':`<button class="btn sm" data-replace="${k}">${it[k]?'更換':'上傳'}${l}</button>`}</div>`).join('')}</div>
    ${saved?`<div class="ok-box">這張已存成客戶名片。<a href="#" data-open="${esc(it.card_id)}">開啟客戶名片 ${esc(it.card_id)}</a></div>`:`
    ${lines.length?`<div class="rv-modes"><button type="button" class="btn sm ${rvMode==='map'?'pri':''}" data-mode="map">欄位辨識</button><button type="button" class="btn sm ${rvMode==='full'?'pri':''}" data-mode="full">全文字</button>
      <span class="muted">${rvMode==='map'?'每一行選擇要放到哪個欄位；辨識錯的字可以直接在框裡修改':'左邊是辨識到的全部文字，可直接修改，再複製到右邊欄位'}</span>
      <span class="spacer"></span>${it.ocr&&it.ocr.src==='ai'?`<span class="ai-tag" title="由 AI 看圖辨識欄位（${esc(it.ocr.model||'')}）">AI 辨識${({claude:'（Claude）',openai:'（OpenAI）'})[it.ocr.provider]||''}</span>`:it.ocr?'<span class="ai-tag" title="瀏覽器本機文字辨識">本機辨識</span>':''}<button type="button" class="btn sm" data-ocr>重新辨識</button></div>`
      :`<p class="muted">${it.ocr?'沒有辨識到文字，請直接在下方輸入。':'尚未辨識。'} <button class="btn sm" data-ocr>${it.ocr?'重新辨識':'立即辨識'}</button></p>`}
    <div class="${lines.length&&rvMode==='full'?'rv-split':''}">
    ${!lines.length?'':rvMode==='map'?`<div class="rv-lines">${lines.map((l,i)=>`${i===0||l.side!==lines[i-1].side?`<div class="ft-side">${l.side==='front'?'正面':'背面'}</div>`:''}<div class="ocr-line ${l.f?'used':''}"><input type="text" class="ln-in" data-side="${l.side}" data-i="${l.i}" value="${esc(l.t)}" title="可直接修改辨識錯的字">
      <select data-li="${i}">${MAP_FIELDS.map(([k,v])=>`<option value="${k}" ${k===l.f?'selected':''}>${v}</option>`).join('')}</select></div>`).join('')}</div>`
      :`<div class="rv-full"><div class="ft-all-h">全部文字（可自由選取、複製）</div><textarea class="ft-all" rows="5" readonly title="全部文字，可自由選取">${esc(lines.map(l=>l.t).join('\n'))}</textarea><div class="ft-hint">文字框可直接修改。按「選取」（變藍色）再點右邊的欄位就會填入；也可以按「複製」，或用左邊的 ⋮⋮ 拖曳到欄位。</div>
        ${lines.map((l,i)=>`${i===0||l.side!==lines[i-1].side?`<div class="ft-side">${l.side==='front'?'正面':'背面'}</div>`:''}<div class="ft-line" data-li="${i}"><span class="ft-drag" draggable="true" title="拖曳到欄位">⋮⋮</span><input type="text" class="ln-in" data-side="${l.side}" data-i="${l.i}" value="${esc(l.t)}"><button type="button" class="ft-copy" data-pickln="${i}" title="選取後再點右邊欄位">選取</button><button type="button" class="ft-copy" data-copy="${i}" title="複製這一行">複製</button></div>`).join('')}
        </div>`}
    <form id="rvForm"><h3 class="h">客戶資料</h3><div class="grid">${fieldInputs(d,{idHint:'留空自動編號',sfx:'Rv'})}</div>
      <div class="err" id="rvErr"></div><div id="rvDup"></div>
      <div class="toolbar" style="margin-top:12px">
        <button type="button" class="btn danger" data-discard>捨棄這張</button>
        ${lines.length?'<button type="button" class="btn" data-ocr>重新辨識</button>':''}
        <span class="spacer"></span><span class="stat" id="rvSaveState"></span>
        <button type="button" class="btn" data-draft>暫存修改</button>
        <button type="submit" class="btn pri">存檔為客戶名片</button>
      </div></form></div>`}`;
  upgradeImgs(ed);
  if(!saved){
    const fm=rvForm(); initTagSlots(fm);
    ed.querySelectorAll('select[data-li]').forEach(s=>s.onchange=()=>{
      const k=s.value; s.closest('.ocr-line').classList.toggle('used',!!k); if(!k) return;
      const el=fm.elements[k], val=cleanFor(k,lines[+s.dataset.li].t);
      if(!val) return;
      if(k==='note'&&el.value) el.value+='\n'+val; else el.value=val;
      rvDirty=true; rvDupCheck();
    });
    fm.addEventListener('input',()=>{ rvDirty=true; $('#rvSaveState').textContent='尚未儲存'; rvDupCheck(); });
    // 全文字：先點一行，再點欄位就填入
    fm.addEventListener('click',e=>{
      const el=e.target.closest('input[type=text],textarea'); if(!el||!rvPick) return;
      const v=cleanFor(el.name,rvPick);
      el.value=!el.value?v:el.tagName==='TEXTAREA'?el.value+'\n'+v:el.value+' '+v;
      rvPick=''; ed.querySelectorAll('.ft-line.on').forEach(x=>x.classList.remove('on'));
      el.dispatchEvent(new Event('input',{bubbles:true})); el.classList.add('flash'); setTimeout(()=>el.classList.remove('flash'),600);
    });
    ed.querySelectorAll('.ft-drag').forEach(h=>h.addEventListener('dragstart',e=>e.dataTransfer.setData('text/plain',lines[+h.parentElement.dataset.li].t)));
    // 手動修改辨識文字：存回這張暫存名片的辨識結果（切換或「暫存修改」時一起儲存）
    ed.querySelectorAll('.ln-in').forEach(inp=>inp.addEventListener('input',()=>{
      const v=inp.value, side=inp.dataset.side, i=+inp.dataset.i;
      lines.forEach(l=>{ if(l.side===side&&l.i===i) l.t=v; });
      const o=rvOcrEdit||(rvOcrEdit={front:[...(it.ocr.front||[])],back:[...(it.ocr.back||[])]}); o[side][i]=v;
      const all=ed.querySelector('.ft-all'); if(all) all.value=lines.map(l=>l.t).join('\n');
      rvDirty=true; $('#rvSaveState').textContent='尚未儲存';
    }));
    fm.addEventListener('submit',e=>{ e.preventDefault(); rvSave(fm.querySelector('[type=submit]')); });
    rvDupCheck();
  }
}
function rvDupCheck(){ const fm=rvForm(); if(fm) $('#rvDup').innerHTML=dupHtml(dupHits(readForm(fm))); }
$('#rvEditor').addEventListener('click',async e=>{
  const t=e.target.closest('[data-nav],[data-zoom],[data-replace],[data-ocr],[data-discard],[data-draft],[data-open],[data-mode],[data-copy],[data-pickln]'); if(!t||!rvCur) return;
  if(t.dataset.mode){ if(t.dataset.mode===rvMode) return; await rvAutoSave(); rvMode=t.dataset.mode; lsSet('crm_rv_mode',rvMode); rvOpen(rvCur.id); }
  else if(t.dataset.copy!==undefined){ const v=lineText(t); try{ await navigator.clipboard.writeText(v); toast('已複製：'+v); }catch(x){ toast('無法複製，請手動選取文字'); } }
  else if(t.dataset.pickln!==undefined){ const row=t.closest('.ft-line'), on=!row.classList.contains('on');
    $('#rvEditor').querySelectorAll('.ft-line.on').forEach(x=>x.classList.remove('on')); if(on){ row.classList.add('on'); rvPick=lineText(t); toast('再點右邊要填入的欄位'); } else rvPick=''; }
  else if(t.dataset.nav){ const i=rvItems.indexOf(rvCur)+ +t.dataset.nav; if(rvItems[i]){ await rvAutoSave(); rvOpen(rvItems[i].id); } }
  else if(t.dataset.zoom) lightbox(t.dataset.zoom,t.dataset.zt);
  else if(t.dataset.open){ e.preventDefault(); viewCard(t.dataset.open); }
  else if(t.dataset.replace){ const side=t.dataset.replace, f=(await pickFile(false))[0]; if(!f) return;
    busy(t,async()=>{ await rvAutoSave(); const id=await fixAndUpload(f);
      const r=await api('scan/items/'+encodeURIComponent(rvCur.id),{method:'PUT',body:{[side]:id}}); rvReplace(r.item); rvOpen(r.item.id); toast('已更換'); }); }
  else if(t.dataset.ocr!==undefined){
    const go=()=>busy(t,async()=>{ await rvAutoSave(); t.textContent='辨識中…'; const it=await ocrItem(rvCur); rvReplace(it); rvOpen(it.id); toast('辨識完成，已填入空白欄位'); });
    if(rvCur.ocr&&rvCur.ocr.edited) confirmBox('重新辨識會用新的辨識結果取代你手動修改過的辨識文字（右邊已填的欄位不會被改掉）。確定要重新辨識？',go,'重新辨識'); else go();
  }
  else if(t.dataset.draft!==undefined) busy(t,async()=>{ rvDirty=true; await rvAutoSave(true); toast('已暫存'); });
  else if(t.dataset.discard!==undefined) confirmBox(`確定捨棄第 ${rvCur.seq} 張名片？\n捨棄後圖片會一併刪除，無法復原。`,()=>busy(null,async()=>{
    const cur=rvCur; await api('scan/items/'+encodeURIComponent(cur.id),{method:'DELETE'});
    const i=rvItems.indexOf(cur); rvItems.splice(i,1); rvDirty=false;
    const next=rvItems.slice(i).find(x=>x.status==='pending')||rvItems.find(x=>x.status==='pending')||rvItems[0];
    rvOpen(next?next.id:null); toast('已捨棄');
  }),'確定捨棄');
});
// 這張名片的辨識行：{side, i（在該面辨識結果中的位置）, t 文字, f 系統猜的欄位}
function rvLines(it){
  if(!it.ocr) return [];
  const src=[...(it.ocr.front||[]).map((t,i)=>({side:'front',i,t})),...(it.ocr.back||[]).map((t,i)=>({side:'back',i,t}))];
  const key=x=>String(x).replace(/\s/g,'').toLowerCase(), used=new Set();
  // AI 辨識：依 AI 找到的欄位值標出對應的行
  if(it.ocr.fields){
    const fl=Object.entries(it.ocr.fields).filter(([,v])=>key(v).length>=2), taken=new Set();
    return src.filter(l=>String(l.t).trim()).map(l=>{ const k=key(l.t); let f='';
      const hit=fl.find(([fk,v])=>!taken.has(fk)&&(k.includes(key(v))||key(v).includes(k)&&k.length>=3));
      if(hit){ taken.add(hit[0]); f=hit[0]; }
      return {...l,f}; });
  }
  const guess=CardGuess.guessFields(src.map(l=>l.t)).lines;
  return src.filter(l=>String(l.t).trim()).map(l=>{ const k=key(l.t); let f='';
    const gi=guess.findIndex((g,j)=>!used.has(j)&&(key(g.text)===k||(k&&key(g.text).length>=2&&k.includes(key(g.text)))));
    if(gi>=0){ used.add(gi); f=guess[gi].field; }
    return {...l,f}; });
}
function lineText(btn){ const inp=btn.closest('.ft-line,.ocr-line').querySelector('.ln-in'); return inp?inp.value.trim():''; }
function rvReplace(it){ const i=rvItems.findIndex(x=>x.id===it.id); if(i>=0) rvItems[i]=it; if(rvCur&&rvCur.id===it.id) rvCur=it; }
async function rvAutoSave(throwErr){
  const fm=rvForm(); if(!rvDirty||!fm||!rvCur||rvCur.status!=='pending') return;
  const d=readForm(fm), cur=rvCur, body={data:d,_v:cur._v};
  if(rvOcrEdit){ body.ocr={...cur.ocr,front:rvOcrEdit.front.map(x=>x.trim()),back:rvOcrEdit.back.map(x=>x.trim()),edited:true}; }
  try{ const r=await api('scan/items/'+encodeURIComponent(cur.id),{method:'PUT',body}); rvReplace(r.item); rvDirty=false; rvOcrEdit=null;
    const st=$('#rvSaveState'); if(st&&rvCur===r.item) st.textContent='已暫存 '+new Date().toLocaleTimeString('zh-TW',{hour12:false}); rvRenderList(); }
  catch(e){ if(throwErr) throw e; toast('暫存失敗：'+e.message); }
}
async function rvSave(btn){
  const fm=rvForm(), cur=rvCur, d=readForm(fm), er=$('#rvErr');
  const le=localCheck(d); if(le){ er.textContent=le; return; }
  await busy(btn,async()=>{
    try{
      const r=await api('scan/items/'+encodeURIComponent(cur.id)+'/save',{method:'POST',body:{data:d}});
      applyLocal(r.card); rvDirty=false;
      rvReplace({...cur,status:'saved',card_id:r.card.id,data:d});
      toast('已存檔為客戶名片 '+r.card.id);
      const i=rvItems.findIndex(x=>x.id===cur.id);
      const next=rvItems.slice(i+1).find(x=>x.status==='pending')||rvItems.find(x=>x.status==='pending');
      if(next) rvOpen(next.id);
      else { rvOpen(cur.id); alertBox(`批號 ${rvBatch} 的名片已全部處理完成！`); }
    }catch(e){ er.textContent=e.message; }
  });
}
$('#rvOcrAll').onclick=e=>busy(e.target,async()=>{
  await rvAutoSave();
  const todo=rvItems.filter(i=>i.status==='pending'&&!i.ocr);
  if(!todo.length){ toast('本批都已辨識過了'); return; }
  const b=$('#rvOcrProg'); b.classList.remove('hidden');
  let n=0;
  try{
    for(const it of todo){
      b.firstElementChild.style.width=Math.round(n/todo.length*100)+'%'; b.lastElementChild.textContent=`辨識第 ${n+1} / ${todo.length} 張…（第一次需下載約 20MB 字庫）`;
      const nu=await ocrItem(it); rvReplace(nu); n++; rvRenderList();
      if(rvCur&&rvCur.id===nu.id&&!rvDirty) rvOpen(nu.id);
    }
    toast(`已辨識 ${n} 張`);
  }finally{ b.classList.add('hidden'); }
});
window.addEventListener('beforeunload',e=>{ if(rvDirty){ rvAutoSave(); e.preventDefault(); e.returnValue=''; } });

/* ============ 用手機拍（電腦顯示 QR code，手機掃描後拍照，照片即時出現在本批） ============ */
// 手機上直接開系統時不需要配對，「拍攝正面」就是用手機相機。
const isPhoneDevice=()=>{ try{ return matchMedia('(pointer:coarse)').matches&&Math.min(screen.width,screen.height)<820; }catch(e){ return false; } };
let scPair=null;   // {id, token, batch, url, expires_at, n, last_seen, timer}
function pairUrl(token){ return location.origin+'/phone#t='+token; }
function qrSvg(text){
  const q=qrcode(0,'M'); q.addData(text); q.make();
  return q.createSvgTag({cellSize:5,margin:3,scalable:true});
}
async function pairStart(){
  if(!scBatch){ alertBox('請先選擇或開始一個批次'); return; }
  if(!(scPair&&scPair.batch===scBatch)){
    pairEnd(true);
    const r=await api('scan/pairs',{method:'POST',body:{batch_id:scBatch}});
    scPair={id:r.id,token:r.token,batch:r.batch_id,url:pairUrl(r.token),expires_at:r.expires_at,n:0,last_seen:0,timer:0};
    pairPoll();
  }
  pairShowQr();
}
function pairStatusText(){
  if(!scPair) return '';
  const on=scPair.last_seen&&Date.now()-scPair.last_seen<60e3;
  return (scPair.last_seen?(on?'✓ 手機已連線':'手機已暫時離線（手機畫面關閉或沒網路）'):'等待手機掃描 QR code…')+(scPair.n?`，已從手機傳來 ${scPair.n} 張`:'');
}
function pairShowQr(){
  const m=openModal(`<h2>用手機拍名片</h2><div class="body pair-qr">
    <p>請用手機相機掃描下面的 QR code，就能用手機拍名片。拍好的照片會直接出現在這個批次（<b>${esc(scPair.batch)}</b>）。</p>
    <div class="qr">${qrSvg(scPair.url)}</div>
    <p class="pair-st" data-st>${esc(pairStatusText())}</p>
    <p class="muted">手機不用登入。這個連結 2 小時內有效，只能把照片傳進這個批次；不用時請按「中斷手機連線」。<br>掃不到時，也可以把連結傳到手機開啟：<br><input readonly value="${esc(scPair.url)}" data-url onclick="this.select()"></p>
  </div><div class="foot"><button class="btn danger" data-end>中斷手機連線</button><span class="spacer"></span><button class="btn" data-copy>複製連結</button><button class="btn pri" data-x>好，關閉</button></div>`,1);
  m.dataset.pairQr='1';
  m.querySelector('[data-x]').onclick=()=>m.remove();
  m.querySelector('[data-end]').onclick=()=>{ m.remove(); pairEnd(); toast('已中斷手機連線'); };
  m.querySelector('[data-copy]').onclick=async()=>{ try{ await navigator.clipboard.writeText(scPair.url); toast('已複製連結'); }catch(e){ m.querySelector('[data-url]').select(); } };
}
function pairRender(){
  const bar=$('#scPairBar'); if(!bar) return;
  if(!scPair||scPair.batch!==scBatch){ bar.classList.add('hidden'); bar.innerHTML=''; return; }
  const on=scPair.last_seen&&Date.now()-scPair.last_seen<60e3;
  bar.className='pair-bar'+(on?' on':'');
  bar.innerHTML=`<span>📱 ${esc(pairStatusText())}</span><span class="spacer"></span><button class="btn sm" data-pqr>顯示 QR code</button><button class="btn sm danger" data-pend>中斷手機連線</button>`;
  const st=document.querySelector('.modal-bg [data-st]'); if(st) st.textContent=pairStatusText();
}
async function pairPoll(){
  if(!scPair) return;
  clearTimeout(scPair.timer);
  const me_=scPair;
  if(!document.hidden){
    try{
      const s=await api('scan/pairs/'+encodeURIComponent(me_.id));
      if(scPair!==me_) return;
      me_.batch=s.batch_id; me_.last_seen=s.last_seen; me_.expires_at=s.expires_at;
      if(!s.active){ pairEnd(true); toast('手機連線已結束（連結過期或已中斷）'); return; }
      if(s.n!==me_.n){ me_.n=s.n; await pairPullItems(me_.batch); }
    }catch(e){ if(e.status===404){ pairEnd(true); return; } }
  }
  if(scPair===me_){ pairRender(); me_.timer=setTimeout(pairPoll,3000); }
}
// 把手機傳來的新名片加到縮圖並在這台電腦排入文字辨識
async function pairPullItems(batch){
  const r=await api('scan/batches/'+encodeURIComponent(batch));
  let added=0;
  for(const it of r.items){
    if(thumbInfo[it.id]) continue;
    thumbInfo[it.id]={item:it,state:it.ocr?'done':''}; added++;
    if(curTab==='scan'&&scBatch===batch) addThumb(it);
    if(!it.ocr) enqueueOcr(it);
  }
  if(added){
    if(curTab==='scan'&&scBatch===batch) scanCount(r.items.length);
    beep(); toast(`手機傳來 ${added} 張名片`);
  }
}
function pairEnd(){
  if(!scPair) return;
  clearTimeout(scPair.timer);
  const id=scPair.id; scPair=null;
  api('scan/pairs/'+encodeURIComponent(id),{method:'DELETE'}).catch(()=>{});
  const q=document.querySelector('.modal-bg[data-pair-qr]'); if(q) q.remove();
  pairRender();
}
$('#btnPhone').onclick=e=>busy(e.target,pairStart);
$('#scPairBar').addEventListener('click',e=>{
  if(e.target.closest('[data-pqr]')) pairShowQr();
  if(e.target.closest('[data-pend]')){ pairEnd(); toast('已中斷手機連線'); }
});
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&scPair) pairPoll(); });
if(isPhoneDevice()) $('#btnPhone').classList.add('hidden');
