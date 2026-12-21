'use strict';
/* 名片展示（正面／背面原圖、三張個人照片）與共用的圖片工具。依賴 app.js 的全域函式。 */

const imgUrl=id=>'/api/images/'+encodeURIComponent(id);
const SIDES=[{k:'img_front',label:'正面'},{k:'img_back',label:'背面'}];
const PHOTOS=['photo1','photo2','photo3'];
const CARD_IMG=[1400,0.78];  // 名片圖：長邊 1400 像素、JPEG 品質 0.78（約 150~300KB，兼顧辨識與空間）

/* ---------- 圖片壓縮與上傳 ---------- */
function loadImageFile(file){
  return new Promise((ok,no)=>{ const img=new Image(); img.onload=()=>{ URL.revokeObjectURL(img.src); ok(img); };
    img.onerror=()=>{ URL.revokeObjectURL(img.src); no(new Error('無法讀取這張圖片（'+(file.name||'')+'）')); }; img.src=URL.createObjectURL(file); });
}
// 縮到長邊 maxSide 像素、轉成 JPEG；超過 1.4MB 會自動降低畫質再試
async function compressImage(src,maxSide=1600,quality=0.82){
  if(src instanceof Blob) src=await loadImageFile(src);
  const w0=src.naturalWidth||src.videoWidth||src.width, h0=src.naturalHeight||src.videoHeight||src.height;
  if(!w0||!h0) throw new Error('圖片尺寸不正確');
  let side=maxSide, q=quality;
  for(let tries=0;tries<8;tries++){
    const sc=Math.min(1,side/Math.max(w0,h0)), cv=document.createElement('canvas');
    cv.width=Math.round(w0*sc); cv.height=Math.round(h0*sc);
    const g=cv.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,cv.width,cv.height); g.drawImage(src,0,0,cv.width,cv.height);
    const blob=await new Promise(r=>cv.toBlob(r,'image/jpeg',q));
    if(blob && blob.size<=1400000) return blob;
    if(q>0.55) q-=0.12; else side=Math.round(side*0.75);
  }
  throw new Error('圖片無法壓縮到 1.4MB 以下');
}
async function uploadImage(blob){ const r=await api('images',{method:'POST',raw:blob}); return r.id; }
/* 縮圖與原圖：每張圖另存縮圖（長邊 480 像素，約 20~40KB），手機與慢速網路先顯示縮圖；裁切過的名片另存未裁切原圖，可檢視與下載 */
const THUMB_IMG=[480,0.7], ORIG_IMG=[2000,0.8];
const thumbUrl=id=>imgUrl(id)+'?s=t';
const origUrl=(id,dl)=>imgUrl(id)+'?s=o'+(dl?'&dl=1':'');
async function makeThumb(src){ return compressImage(src,...THUMB_IMG); }
// main：要存的圖（已裁切校正）；orig：未裁切的原圖（有裁切才給）；size：壓縮規格。回傳 {id, blob}
async function uploadCardImage(main,orig,size=CARD_IMG,send=(p,b)=>api(p,{method:p.endsWith('/thumb')?'PUT':'POST',raw:b})){
  let oid='';
  if(orig){ try{ oid=(await send('images?kind=orig',await compressImage(orig,...ORIG_IMG))).id; }catch(e){ console.warn('原圖上傳失敗',e); } }
  const blob=await compressImage(main,...size);
  const r=await send('images'+(oid?'?orig='+encodeURIComponent(oid):''),blob);
  try{ await send('images/'+encodeURIComponent(r.id)+'/thumb',await makeThumb(main)); }catch(e){ console.warn('縮圖上傳失敗',e); }
  return {id:r.id,blob};
}
// 慢速網路或手機：只顯示縮圖；其他情況先顯示縮圖，背景載入完整圖再換上
function slowNet(){ const c=navigator.connection; return !!(c&&(c.saveData||/(^|-)(2g|3g)$/.test(c.effectiveType||'')))||window.innerWidth<700; }
function progImg(id,attrs=''){ return `<img src="${thumbUrl(id)}" data-full="${esc(imgUrl(id))}" ${attrs}>`; }
function upgradeImgs(root){
  if(slowNet()) return;
  root.querySelectorAll('img[data-full]').forEach(im=>{ const f=new Image(); f.onload=()=>{ if(im.isConnected) im.src=f.src; }; f.src=im.dataset.full; im.removeAttribute('data-full'); });
}
function pickFile(multiple){
  return new Promise(ok=>{ const i=document.createElement('input'); i.type='file'; i.accept='image/*'; i.multiple=!!multiple;
    i.onchange=()=>{ const f=[...i.files]; ok(uploadOk(f,['image'],{maxFiles:30})?f:[]); }; i.click(); });
}
function lightbox(id,title){
  // 先顯示縮圖（手機很快就看得到），完整圖片載入後再換上
  const m=openModal(`<h2>${esc(title||'圖片')}</h2><div class="body" style="text-align:center"><img class="lb-img" src="${thumbUrl(id)}" alt=""><div class="muted lb-note" data-note></div></div>
    <div class="foot"><button class="btn" data-orig>檢視原始圖</button><a class="btn" href="${origUrl(id,true)}" download>下載原始圖</a><a class="btn" href="${imgUrl(id)}" target="_blank" rel="noopener">在新分頁開啟</a><button class="btn pri" data-x>關閉</button></div>`);
  m.querySelector('.modal').classList.add('wide');
  const img=m.querySelector('.lb-img'), b=m.querySelector('[data-orig]'); let orig=false;
  const full=new Image(); full.onload=()=>{ if(!orig&&img.isConnected) img.src=full.src; }; full.src=imgUrl(id);
  b.onclick=()=>{ orig=!orig; img.src=orig?origUrl(id):imgUrl(id); b.textContent=orig?'檢視校正後的圖':'檢視原始圖';
    m.querySelector('[data-note]').textContent=orig?'原始圖：拍攝或上傳時未裁切的影像（舊資料沒有原始圖時顯示目前的圖）':''; };
  m.querySelector('[data-x]').onclick=()=>m.remove();
}

/* 已存的名片影像：手動旋轉、從原始圖重新自動裁切（v1.19.0）。onSave(新圖片 id) 由呼叫端寫回名片 */
function fixCardImage(id,title,onSave){
  const m=openModal(`<h2>${esc(title)}：轉正／裁切</h2><div class="body" style="text-align:center">
      <div class="fx-tools"><button class="btn sm" data-r="-90">↺ 左轉 90°</button><button class="btn sm" data-r="90">↻ 右轉 90°</button><button class="btn sm" data-r="180">上下顛倒 180°</button>
        <button class="btn sm" data-auto>從原始圖重新自動裁切、轉正</button><button class="btn sm" data-reset>回到目前的圖</button></div>
      <div class="fx-stage"><canvas class="fx-cv"></canvas></div><div class="muted" data-st>載入圖片中…</div></div>
    <div class="foot"><button class="btn" data-x>取消</button><button class="btn pri" data-save disabled>儲存</button></div>`);
  m.querySelector('.modal').classList.add('wide');
  const cvEl=m.querySelector('.fx-cv'), st=m.querySelector('[data-st]'), save=m.querySelector('[data-save]');
  let cur=null, base=null, orig=null, changed=false;
  const load=async u=>{ const r=await fetch(u,{credentials:'same-origin'}); if(!r.ok) throw new Error('讀取圖片失敗（'+r.status+'）'); return loadImageFile(await r.blob()); };
  const show=(c,msg)=>{ cur=c; cvEl.width=c.width; cvEl.height=c.height; cvEl.getContext('2d').drawImage(c,0,0); st.textContent=msg||''; save.disabled=!changed; };
  (async()=>{ try{ base=ImgFix.toCanvas(await load(imgUrl(id))); show(base,'用上方按鈕旋轉，或從原始圖重新自動裁切。'); }catch(e){ st.textContent=e.message; } })();
  m.addEventListener('click',async e=>{
    const t=e.target.closest('button'); if(!t||!base) return;
    if(t.dataset.x!==undefined){ m.remove(); return; }
    if(t.dataset.r){ changed=true; show(ImgFix.rotateCanvas(cur,+t.dataset.r),'已旋轉，確認沒問題後按「儲存」。'); return; }
    if(t.dataset.reset!==undefined){ changed=false; show(base,''); return; }
    if(t.dataset.auto!==undefined) return busy(t,async()=>{
      st.textContent='自動裁切、轉正中…';
      if(!orig) orig=await load(origUrl(id));
      const r=await ImgFix.process(orig); changed=true;
      show(r.canvas,(r.cropped?'已找到名片範圍並裁切':'找不到明確的名片邊緣，保留整張')+(r.deg?`，並旋轉 ${r.deg}°`:'')+'。確認沒問題後按「儲存」。'); });
    if(t.dataset.save!==undefined) return busy(t,async()=>{
      if(!orig){ try{ orig=await load(origUrl(id)); }catch(x){ orig=null; } }
      const u=await uploadCardImage(cur,orig);   // 原始圖一併保存，之後仍可「檢視原始圖」
      await onSave(u.id); m.remove(); });
  });
}

/* ---------- 名片展示 ---------- */
function viewCard(id){
  if(!cards.find(x=>x.id===id)) return;
  let side=0, ph=0;
  const m=openModal('<div class="sc-wrap"></div>');
  m.querySelector('.modal').classList.add('wide');
  const box=m.querySelector('.sc-wrap');
  const card=()=>cards.find(x=>x.id===id);
  const firstPhoto=c=>{ const i=PHOTOS.findIndex(k=>c[k]); return i<0?0:i; };
  ph=firstPhoto(card());
  if(!card().img_front && card().img_back) side=1;

  function render(){
    const c=card(); if(!c){ m.remove(); return; }
    const s=SIDES[side], sid=c[s.k], pid=c[PHOTOS[ph]];
    const nPhotos=PHOTOS.filter(k=>c[k]).length;
    box.innerHTML=`<h2>${esc(c.name||c.ename||'(未填姓名)')} <span class="muted" style="font-weight:400">${esc(c.title||'')}</span><br><small>${esc(c.company||'')}</small></h2>
    <div class="body">
      <div class="sc-media">
        <div class="sc-card">
          <div class="sc-tabs">${SIDES.map((x,i)=>`<button class="btn sm ${i===side?'pri':''}" data-side="${i}">${x.label}${c[x.k]?'':'（無）'}</button>`).join('')}</div>
          <div class="sc-stage card-stage">
            <button class="arrow l" data-flip title="翻面">‹</button>
            ${sid?progImg(sid,`alt="名片${s.label}" data-zoom="${esc(sid)}" data-zt="名片${s.label}"`):`<div class="empty">尚無名片${s.label}圖片</div>`}
            <button class="arrow r" data-flip title="翻面">›</button>
          </div>
          ${canEditCard(c)?`<div class="sc-act"><button class="btn sm" data-up="${s.k}">${sid?'更換':'上傳'}${s.label}</button>${sid?` <button class="btn sm" data-fix="${s.k}" title="旋轉、重新自動裁切">轉正／裁切</button> <button class="btn sm danger" data-rm="${s.k}">移除</button>`:''}</div>`:''}
        </div>
        <div class="sc-photo">
          <div class="sc-tabs"><b>個人照片</b> <span class="muted">${ph+1} / 3${nPhotos?'':'（尚無照片）'}</span></div>
          <div class="sc-stage photo-stage">
            <button class="arrow l" data-ph="-1" title="上一張">‹</button>
            ${pid?progImg(pid,`alt="個人照片 ${ph+1}" data-zoom="${esc(pid)}" data-zt="個人照片 ${ph+1}"`):`<div class="empty">照片 ${ph+1}<br>（尚未上傳）</div>`}
            <button class="arrow r" data-ph="1" title="下一張">›</button>
          </div>
          <div class="dots">${PHOTOS.map((k,i)=>`<span class="dot ${i===ph?'on':''} ${c[k]?'has':''}" data-go="${i}"></span>`).join('')}</div>
          ${canEditCard(c)?`<div class="sc-act"><button class="btn sm" data-up="${PHOTOS[ph]}">${pid?'更換':'上傳'}照片 ${ph+1}</button>${pid?` <button class="btn sm danger" data-rm="${PHOTOS[ph]}">移除</button>`:''}</div>`:''}
        </div>
      </div>
      <div class="detail"><dl>
        ${FIELDS.map(f=>`<dt>${f.label}</dt><dd style="white-space:pre-wrap">${f.k==='email'&&c.email?c.email.split(/[;；,，\s]+/).filter(Boolean).map(e=>`<a href="mailto:${esc(e)}">${esc(e)}</a>`).join('；'):esc(c[f.k])||'<span class="muted">—</span>'}</dd>`).join('')}
        <dt>角色</dt><dd>${rolesHtml(c)||'<span class="muted">—</span>'}</dd>
        <dt>標籤</dt><dd>${tagsHtml(c)||'<span class="muted">—</span>'}</dd>
        <dt>最後修改</dt><dd class="muted">${esc(c._by||'')}　${esc(fmtTime(c._v))}</dd>
        ${c.owner?`<dt>負責人</dt><dd>${esc(typeof personName==='function'?personName(c.owner):c.owner)}</dd>`:''}
      </dl><div class="sc-extra" data-extra></div></div>
    </div>
    <div class="foot"><span class="muted" style="margin-right:auto">鍵盤 ← → 可瀏覽個人照片</span><button class="btn" data-co>同公司名片</button><button class="btn" data-rmd title="生日、結婚紀念日等重要日期提醒">🔔 設定提醒</button>${canEditCard(c)?'<button class="btn" data-e>編輯資料</button>':''}<button class="btn pri" data-x>關閉</button></div>`;
    upgradeImgs(box);
    // v1.23.0：相關日期、相關專案（projects.js）
    if(typeof scExtra==='function') scExtra(c,box.querySelector('[data-extra]'));
  }
  async function setSlot(slot,file){
    const c=card(); let image='';
    if(file){
      const img=await loadImageFile(file);
      if(PHOTOS.includes(slot)) image=(await uploadCardImage(img,null,[1000,0.8])).id;
      else { const r=await ImgFix.process(img); image=(await uploadCardImage(r.canvas,r.cropped||r.deg?img:null)).id; }  // 名片正反面：自動裁成名片大小，另存原圖
    }
    await putSlot(slot,image,image?'已上傳':'已移除');
  }
  async function putSlot(slot,image,msg){
    const c=card();
    try{ const r=await api('cards/'+encodeURIComponent(c.id)+'/images',{method:'PUT',body:{slot,image}}); applyLocal(r.card); render(); toast(msg); }
    catch(e){ if(e.status===409||e.status===404) await loadCards(false); throw e; }
  }
  box.addEventListener('click',e=>{
    const t=e.target.closest('[data-side],[data-flip],[data-ph],[data-go],[data-zoom],[data-up],[data-fix],[data-rm],[data-e],[data-x],[data-co],[data-rmd]'); if(!t) return;
    if(t.dataset.co!==undefined){ m.remove(); openCompanyOf(id); return; }
    if(t.dataset.rmd!==undefined){ m.remove(); rmForCard(id); return; }
    if(t.dataset.side!==undefined){ side=+t.dataset.side; render(); }
    else if(t.dataset.flip!==undefined){ side=1-side; render(); }
    else if(t.dataset.ph){ ph=(ph+ +t.dataset.ph+3)%3; render(); }
    else if(t.dataset.go!==undefined){ ph=+t.dataset.go; render(); }
    else if(t.dataset.zoom) lightbox(t.dataset.zoom,t.dataset.zt);
    else if(t.dataset.up) pickFile(false).then(f=>{ if(f[0]) busy(t,()=>setSlot(t.dataset.up,f[0])); });
    else if(t.dataset.fix){ const slot=t.dataset.fix, lab=SIDES.find(x=>x.k===slot).label; fixCardImage(card()[slot],'名片'+lab,newId=>putSlot(slot,newId,'已更新'+lab)); }
    else if(t.dataset.rm){ const slot=t.dataset.rm; confirmBox('確定移除這張圖片？',()=>busy(null,()=>setSlot(slot,null)),'確定移除'); }
    else if(t.dataset.e!==undefined){ m.remove(); editCard(id); }
    else if(t.dataset.x!==undefined) m.remove();
  });
  const onKey=e=>{
    if(!document.body.contains(m)){ document.removeEventListener('keydown',onKey); return; }
    if($('#modalRoot').lastElementChild!==m || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if(e.key==='ArrowLeft'){ ph=(ph+2)%3; render(); } else if(e.key==='ArrowRight'){ ph=(ph+1)%3; render(); } else if(e.key==='Escape') m.remove();
  };
  document.addEventListener('keydown',onKey);
  render();
}
