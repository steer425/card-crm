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
  g.putImageData(im,0,0); return cv;
}
async function ocrSide(blobOrId){
  let blob=blobOrId;
  if(typeof blobOrId==='string'){ const r=await fetch(imgUrl(blobOrId),{credentials:'same-origin'}); if(!r.ok) throw new Error('讀取圖片失敗'); blob=await r.blob(); }
  const img=await loadImageFile(blob);
  const {data}=await ocrRecognize(ocrCanvasFrom(img));
  return (data.lines&&data.lines.length?data.lines.map(l=>l.text):String(data.text||'').split('\n')).map(s=>s.trim()).filter(Boolean);
}
// 辨識一張暫存名片（正面＋背面），結果只填入空白欄位
async function ocrItem(item,blobs={}){
  const front=item.front?await ocrSide(blobs.front||item.front):[];
  const back=item.back?await ocrSide(blobs.back||item.back):[];
  const g=CardGuess.guessFields(front.concat(back));
  const r=await api('scan/items/'+encodeURIComponent(item.id),{method:'PUT',body:{guess:g.fields,ocr:{front,back,at:Date.now()}}});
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
  scanRender();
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
  d.innerHTML=`<div class="no">#${it.seq}${it.status==='pending'?' <span class="muted">點一下可編輯</span>':''}</div><img src="${imgUrl(it.front)}" alt="" loading="lazy">${it.back?`<img src="${imgUrl(it.back)}" alt="" loading="lazy">`:'<div class="nob">無背面</div>'}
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
  }catch(e){ alertBox(e.message); }
}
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
async function sideBlob(k){ const s=scSides[k]; return s.canvas?await compressImage(s.canvas,...CARD_IMG):null; }
async function scSaveImages(){
  const f=scSides.front, b=scSides.back;
  if(!f.canvas){ alertBox('請先拍攝或選擇正面'); return; }
  try{
    setUpProg(0.2,'壓縮影像…');
    const blobs={}, ids={};
    for(const k of ['front','back']){
      const s=scSides[k];
      if(s.canvas&&(s.changed||!s.id)){ blobs[k]=await sideBlob(k); setUpProg(k==='front'?0.45:0.75,`上傳${SIDE_NAMES[k]}…`); ids[k]=await uploadImage(blobs[k]); }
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
  const r=await api('scan/batches',{method:'POST',body:{}});
  await loadBatches(); fillBatchSelect($('#scanBatchSel'),r.batch.id); await scanSelect(r.batch.id); toast('新批號 '+r.batch.id);
});
$('#btnGoReview').onclick=()=>{ if(scBatch) lsSet(LAST_BATCH_KEY,scBatch); switchTab('review/'+scBatch); };

/* ---- 相機（橫式畫面，拍下的範圍就是畫面上看到的範圍） ---- */
const CAM_RATIO=16/9;
async function scStartCam(){
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){ alertBox('這個瀏覽器無法開啟相機，請改用「選擇圖片檔」（手機選檔時也可以直接拍照）。'); return; }
  try{
    scStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080},aspectRatio:{ideal:CAM_RATIO}},audio:false});
    const v=$('#scVideo'); v.srcObject=scStream; await v.play();
    $('#scCamBox').classList.remove('hidden'); $('#scCamOff').classList.remove('hidden'); $('#scCam').classList.add('hidden');
    scanRender();
  }catch(e){ alertBox('無法開啟相機：'+(e.name==='NotAllowedError'?'請允許瀏覽器使用相機':e.message)+'\n也可以改用「選擇圖片檔」。'); }
}
function grabFrame(){
  const v=$('#scVideo'), vw=v.videoWidth, vh=v.videoHeight;
  let sx=0,sy=0,sw=vw,sh=vh;                      // 只取畫面上看得到的橫式範圍（直拿手機時裁掉上下）
  if(vw/vh>CAM_RATIO){ sw=Math.round(vh*CAM_RATIO); sx=(vw-sw)/2; } else { sh=Math.round(vw/CAM_RATIO); sy=(vh-sh)/2; }
  const c=document.createElement('canvas'); c.width=sw; c.height=sh; c.getContext('2d').drawImage(v,sx,sy,sw,sh,0,0,sw,sh); return c;
}
function scStopCam(){ if(scStream){scStream.getTracks().forEach(t=>t.stop());scStream=null;}
  $('#scCamBox').classList.add('hidden'); $('#scCamOff').classList.add('hidden'); $('#scCam').classList.remove('hidden');
  if(curTab==='scan') scanRender(); }
$('#scCam').onclick=scStartCam;
$('#scCamOff').onclick=scStopCam;

// 一次匯入多個檔案：依檔名排序；勾選「兩兩配對」時每兩個檔案為一張（正、反）。同樣會自動校正。
$('#scMulti').onchange=e=>{
  const files=[...e.target.files].sort((a,b)=>a.name.localeCompare(b.name,'zh-Hant',{numeric:true})); e.target.value='';
  if(!files.length) return;
  if(!scBatch){ alertBox('請先開始新批次'); return; }
  if(scEdit){ alertBox('請先儲存或取消目前的編輯。'); return; }
  const hasBack=$('#scanHasBack').checked, n=hasBack?Math.ceil(files.length/2):files.length;
  const pairs=[]; for(let i=0;i<files.length;i+=hasBack?2:1) pairs.push([files[i],hasBack?files[i+1]:null]);
  const preview=pairs.slice(0,4).map((p,i)=>`第 ${i+1} 張：${p[0].name}${p[1]?' ＋ '+p[1].name:''}`).join('\n');
  confirmBox(`共 ${files.length} 個檔案，將建立 ${n} 張名片（依檔名排序${hasBack?'，每兩個檔案為正面、背面':''}）：\n${preview}${pairs.length>4?'\n…':''}${hasBack&&files.length%2?'\n\n注意：檔案數是單數，最後一張沒有背面。':''}`,()=>multiUpload(pairs),'開始上傳');
};
async function fixAndCompress(file){ const img=await loadImageFile(file); return compressImage(ImgFix.autoCorrect(img).canvas,...CARD_IMG); }
async function multiUpload(pairs){
  if(scBusy) return; scBusy=true;
  let done=0;
  try{
    for(const [f,b] of pairs){
      setUpProg(done/pairs.length,`校正並上傳第 ${done+1} / ${pairs.length} 張…`);
      const fb=await fixAndCompress(f), fid=await uploadImage(fb);
      let bb=null, bid='';
      if(b){ bb=await fixAndCompress(b); bid=await uploadImage(bb); }
      const r=await api('scan/batches/'+encodeURIComponent(scBatch)+'/items',{method:'POST',body:{front:fid,back:bid}});
      thumbInfo[r.item.id]={item:r.item,state:'wait'}; addThumb(r.item); enqueueOcr(r.item,{front:fb,back:bb});
      done++;
    }
    scanCount($('#scanThumbs').children.length);
    scanRender(`已匯入 ${done} 張名片，背景辨識中`); beep();
  }catch(e){ alertBox(`上傳到第 ${done+1} 張時失敗：${e.message}\n前 ${done} 張已保存。`); }
  finally{ scBusy=false; setUpProg(null); }
}

/* ============ 暫存修改 ============ */
let rvBatch='', rvItems=[], rvCur=null, rvDirty=false;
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
function rvOpen(id){
  rvCur=rvItems.find(i=>i.id===id)||null; rvDirty=false; rvRenderList();
  const ed=$('#rvEditor');
  if(!rvCur){ ed.innerHTML='<p class="muted">這個批號還沒有名片。</p>'; return; }
  const it=rvCur, idx=rvItems.indexOf(it), saved=it.status==='saved';
  const d={created:today(),...it.data};
  // 辨識出的每一行，並標出系統猜測的欄位（正面在前、背面在後）
  const lines=it.ocr?CardGuess.guessFields([...(it.ocr.front||[]),...(it.ocr.back||[])]).lines.map(l=>({t:l.text,f:l.field})):[];
  ed.innerHTML=`<div class="rv-head"><h3 class="h" style="margin:0">批號 ${esc(it.batch_id)}　第 ${it.seq} 張 ${saved?`<span class="tag ok">已存檔為客戶 ${esc(it.card_id)}</span>`:''}</h3>
      <span class="spacer"></span><button class="btn sm" data-nav="-1" ${idx<=0?'disabled':''}>‹ 上一筆</button><button class="btn sm" data-nav="1" ${idx>=rvItems.length-1?'disabled':''}>下一筆 ›</button></div>
    <div class="rv-imgs">${[['front','正面'],['back','背面']].map(([k,l])=>`<div><div class="muted">${l}</div>${it[k]?`<img src="${imgUrl(it[k])}" alt="${l}" data-zoom="${esc(it[k])}" data-zt="${l}">`:'<div class="ph">無</div>'}
      ${saved?'':`<button class="btn sm" data-replace="${k}">${it[k]?'更換':'上傳'}${l}</button>`}</div>`).join('')}</div>
    ${saved?`<div class="ok-box">這張已存成客戶名片。<a href="#" data-open="${esc(it.card_id)}">開啟客戶名片 ${esc(it.card_id)}</a></div>`:`
    <h3 class="h">辨識結果 ${it.ocr?'<span class="muted">（選擇每一行要放到哪個欄位）</span>':''}</h3>
    ${lines.length?`<div class="rv-lines">${lines.map((l,i)=>`<div class="ocr-line ${l.f?'used':''}"><span class="txt">${esc(l.t)}</span>
      <select data-li="${i}">${MAP_FIELDS.map(([k,v])=>`<option value="${k}" ${k===l.f?'selected':''}>${v}</option>`).join('')}</select></div>`).join('')}</div>`
      :`<p class="muted">${it.ocr?'沒有辨識到文字，請直接在下方輸入。':'尚未辨識。'} <button class="btn sm" data-ocr>${it.ocr?'重新辨識':'立即辨識'}</button></p>`}
    <form id="rvForm"><h3 class="h">客戶資料</h3><div class="grid">${fieldInputs(d,{idHint:'留空自動編號',sfx:'Rv'})}</div>
      <div class="err" id="rvErr"></div><div id="rvDup"></div>
      <div class="toolbar" style="margin-top:12px">
        <button type="button" class="btn danger" data-discard>捨棄這張</button>
        ${lines.length?'<button type="button" class="btn" data-ocr>重新辨識</button>':''}
        <span class="spacer"></span><span class="stat" id="rvSaveState"></span>
        <button type="button" class="btn" data-draft>暫存修改</button>
        <button type="submit" class="btn pri">存檔為客戶名片</button>
      </div></form>`}`;
  if(!saved){
    const fm=rvForm();
    ed.querySelectorAll('[data-li]').forEach(s=>s.onchange=()=>{
      const k=s.value; s.closest('.ocr-line').classList.toggle('used',!!k); if(!k) return;
      const el=fm.elements[k], val=cleanFor(k,lines[+s.dataset.li].t);
      if(k==='note'&&el.value) el.value+='\n'+val; else el.value=val;
      rvDirty=true; rvDupCheck();
    });
    fm.addEventListener('input',()=>{ rvDirty=true; $('#rvSaveState').textContent='尚未儲存'; rvDupCheck(); });
    fm.addEventListener('submit',e=>{ e.preventDefault(); rvSave(fm.querySelector('[type=submit]')); });
    rvDupCheck();
  }
}
function rvDupCheck(){ const fm=rvForm(); if(fm) $('#rvDup').innerHTML=dupHtml(dupHits(readForm(fm))); }
$('#rvEditor').addEventListener('click',async e=>{
  const t=e.target.closest('[data-nav],[data-zoom],[data-replace],[data-ocr],[data-discard],[data-draft],[data-open]'); if(!t||!rvCur) return;
  if(t.dataset.nav){ const i=rvItems.indexOf(rvCur)+ +t.dataset.nav; if(rvItems[i]){ await rvAutoSave(); rvOpen(rvItems[i].id); } }
  else if(t.dataset.zoom) lightbox(t.dataset.zoom,t.dataset.zt);
  else if(t.dataset.open){ e.preventDefault(); viewCard(t.dataset.open); }
  else if(t.dataset.replace){ const side=t.dataset.replace, f=(await pickFile(false))[0]; if(!f) return;
    busy(t,async()=>{ await rvAutoSave(); const id=await uploadImage(await fixAndCompress(f));
      const r=await api('scan/items/'+encodeURIComponent(rvCur.id),{method:'PUT',body:{[side]:id}}); rvReplace(r.item); rvOpen(r.item.id); toast('已更換'); }); }
  else if(t.dataset.ocr!==undefined) busy(t,async()=>{ await rvAutoSave(); t.textContent='辨識中…（第一次需下載字庫）'; const it=await ocrItem(rvCur); rvReplace(it); rvOpen(it.id); toast('辨識完成，已填入空白欄位'); });
  else if(t.dataset.draft!==undefined) busy(t,async()=>{ rvDirty=true; await rvAutoSave(true); toast('已暫存'); });
  else if(t.dataset.discard!==undefined) confirmBox(`確定捨棄第 ${rvCur.seq} 張名片？\n捨棄後圖片會一併刪除，無法復原。`,()=>busy(null,async()=>{
    const cur=rvCur; await api('scan/items/'+encodeURIComponent(cur.id),{method:'DELETE'});
    const i=rvItems.indexOf(cur); rvItems.splice(i,1); rvDirty=false;
    const next=rvItems.slice(i).find(x=>x.status==='pending')||rvItems.find(x=>x.status==='pending')||rvItems[0];
    rvOpen(next?next.id:null); toast('已捨棄');
  }),'確定捨棄');
});
function rvReplace(it){ const i=rvItems.findIndex(x=>x.id===it.id); if(i>=0) rvItems[i]=it; if(rvCur&&rvCur.id===it.id) rvCur=it; }
async function rvAutoSave(throwErr){
  const fm=rvForm(); if(!rvDirty||!fm||!rvCur||rvCur.status!=='pending') return;
  const d=readForm(fm), cur=rvCur;
  try{ const r=await api('scan/items/'+encodeURIComponent(cur.id),{method:'PUT',body:{data:d,_v:cur._v}}); rvReplace(r.item); rvDirty=false;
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
