'use strict';
/* 新增客戶：名片正面／背面影像（v1.17.0）
   來源：開啟相機（電腦攝影機或手機相機）、上傳照片（一次可選正反兩張）、📱 用手機拍（電腦顯示 QR code，手機拍正反面傳回來）。
   設定影像後自動辨識文字填入欄位（只填空白欄位）；儲存客戶時影像一起存進名片（img_front／img_back）。
   手機傳來的照片先放在自己的私人批次「新增客戶：手機拍照」（別人看不到，rules.md §8），載入後存檔或清空時從暫存移除。 */
const ADD_SIDE_NAMES={front:'正面',back:'背面'};
const ADD_PHONE_NOTE='新增客戶：手機拍照';
let addSides={front:null,back:null};   // 每面：{src（Image／canvas）, rot, id（已在伺服器的圖片）, url（預覽）}
let addItem=null;                       // 目前載入的手機暫存名片（scan item）
let camStream=null;

function addBlank(){ return {front:null,back:null}; }
function addResetSides(keepItem){
  for(const k of ['front','back']){ const s=addSides[k]; if(s&&s.url&&s.url.startsWith('blob:')) URL.revokeObjectURL(s.url); }
  addSides=addBlank();
  if(addItem&&!keepItem){ api('scan/items/'+encodeURIComponent(addItem.id),{method:'DELETE'}).catch(()=>{}); }
  if(!keepItem) addItem=null;
  addRender();
}
function addRender(){
  const box=$('#addSides'); if(!box) return;
  box.innerHTML=['front','back'].map(k=>{ const s=addSides[k];
    return `<figure class="add-side" data-side="${k}"><figcaption>${ADD_SIDE_NAMES[k]}${k==='back'?'<span class="muted">（沒有可略過）</span>':''}</figcaption>
      <div class="add-prev">${s?`<img src="${esc(s.url)}" alt="${ADD_SIDE_NAMES[k]}" style="transform:rotate(${s.rot}deg)">`:'<span class="muted">尚未拍攝</span>'}</div>
      <div class="add-side-btns"><button type="button" class="btn sm" data-addpick>${s?'換照片':'上傳'}</button>${s?`<button type="button" class="btn sm" data-addrot title="向右旋轉 90 度後重新辨識">旋轉 ↻</button><button type="button" class="btn sm" data-addocr>重新辨識</button><button type="button" class="btn sm danger" data-addclr>移除</button>`:''}</div></figure>`; }).join('');
  if(camStream) $('#btnShot').textContent=!addSides.front?'拍正面':'拍背面';
}
// 把影像放進某一面，接著辨識（辨識結果只填空白欄位）
async function addSetSide(k,src,opt={}){
  const old=addSides[k]; if(old&&old.url&&old.url.startsWith('blob:')) URL.revokeObjectURL(old.url);
  let url=opt.url;
  if(!url){ const c=ImgFix.toCanvas(src); url=c.toDataURL('image/jpeg',0.7); }
  addSides[k]={src,rot:0,id:opt.id||'',url,orig:opt.orig||null};   // orig：未裁切的原圖，存檔時一併保存
  addRender();
  if(!opt.noOcr) await addOcr(k);
}
async function addOcr(k){ const s=addSides[k]; if(!s) return; scanImg=s.src; scanRot=s.rot; await runOcr(); }
// 只把一張圖放進「下一個空的面」
const addFreeSide=()=>!addSides.front?'front':!addSides.back?'back':'';

/* ---------- 上傳照片：一次可選兩張（第一張正面、第二張背面） ---------- */
function addPick(k){
  const inp=$('#fileImg'); inp.dataset.side=k||''; inp.multiple=!k; inp.click();
}
$('#fileImg').onchange=async e=>{
  const files=[...e.target.files], want=e.target.dataset.side||''; e.target.value=''; e.target.removeAttribute('capture');
  if(!files.length) return;
  if(!uploadOk(files,['image'],{maxFiles:want?1:2})) return;
  try{
    // 和掃描暫存相同：自動找出名片範圍、修正透視、轉正（含上下顛倒）、裁切
    setProg(0.1,'自動裁切、轉正中…');
    const imgs=[]; for(const f of files){ const im=await loadImageFile(f); let c, orig=null; try{ const r=await ImgFix.process(im); c=r.canvas; if(r.cropped||r.deg) orig=im; }catch(x){ c=ImgFix.toCanvas(im); } imgs.push({c,orig}); }
    if(want){ await addSetSide(want,imgs[0].c,{orig:imgs[0].orig}); return; }
    if(imgs.length===2){ await addSetSide('front',imgs[0].c,{noOcr:1,orig:imgs[0].orig}); await addSetSide('back',imgs[1].c,{noOcr:1,orig:imgs[1].orig}); await addOcr('front'); await addOcr('back'); return; }
    await addSetSide(addFreeSide()||'front',imgs[0].c,{orig:imgs[0].orig});
  }catch(x){ $('#ocrProgress').classList.add('hidden'); alertBox(x.message); }
};
$('#addSides').addEventListener('click',e=>{
  const t=e.target.closest('button'); if(!t) return;
  const k=t.closest('.add-side').dataset.side, s=addSides[k];
  if(t.dataset.addpick!==undefined) addPick(k);
  else if(t.dataset.addrot!==undefined&&s){ s.rot=(s.rot+90)%360; s.id=''; addRender(); addOcr(k); }
  else if(t.dataset.addocr!==undefined&&s) addOcr(k);
  else if(t.dataset.addclr!==undefined){ addSides[k]=null; addRender(); }
});
$('#addSides').addEventListener('click',e=>{ const im=e.target.closest('.add-prev img'); if(im){ const s=addSides[im.closest('.add-side').dataset.side]; if(s&&s.id) lightbox(s.id,'名片'); } });

/* ---------- 開啟相機：先拍正面，再拍背面 ---------- */
$('#btnCam').onclick=async()=>{
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){ const inp=$('#fileImg'); inp.setAttribute('capture','environment'); addPick(addFreeSide()||'front'); return; }
  try{
    camStream=await CamPick.open([1920,1080]);
    const v=$('#camVideo'); v.srcObject=camStream; await v.play();
    CamPick.bind($('#addCamSel'),camStream,()=>{ stopCam(); $('#btnCam').click(); });
    v.classList.remove('hidden');
    $('#btnShot').classList.remove('hidden'); $('#btnCamOff').classList.remove('hidden'); $('#btnCam').classList.add('hidden');
    addRender();
  }catch(e){ alertBox('無法開啟相機：'+(e.name==='NotAllowedError'?'請允許瀏覽器使用相機':e.message)+'\n也可以改用「📱 用手機拍」或「上傳照片」。'); }
};
function stopCam(){ if(camStream){camStream.getTracks().forEach(t=>t.stop());camStream=null;} $('#camVideo').classList.add('hidden');
  $('#btnShot').classList.add('hidden'); $('#btnCamOff').classList.add('hidden'); $('#addCamSel').classList.add('hidden'); $('#btnCam').classList.remove('hidden'); }
$('#btnCamOff').onclick=stopCam;
$('#btnShot').onclick=async()=>{
  const v=$('#camVideo'); if(!v.videoWidth) return;
  const c=document.createElement('canvas'); c.width=v.videoWidth; c.height=v.videoHeight; c.getContext('2d').drawImage(v,0,0);
  const k=addFreeSide()||'back', r=await ImgFix.process(c);
  if(k==='back') stopCam();   // 正反面都拍好就關相機
  await addSetSide(k,r.canvas,{orig:r.cropped||r.deg?c:null});
};

/* ---------- 儲存：影像上傳後連同資料存成名片 ---------- */
async function addSaveCard(d){
  const ids={};
  for(const k of ['front','back']){
    const s=addSides[k]; if(!s) continue;
    if(!s.id){ const cv=ImgFix.rotateCanvas(ImgFix.toCanvas(s.src),s.rot); s.id=(await uploadCardImage(cv,s.orig||null)).id; }
    ids[k]=s.id;
  }
  let card=(await api('cards',{method:'POST',body:d})).card;
  for(const [k,slot] of [['front','img_front'],['back','img_back']]) if(ids[k]){
    try{ card=(await api('cards/'+encodeURIComponent(card.id)+'/images',{method:'PUT',body:{slot,image:ids[k]}})).card; }
    catch(x){ toast(`客戶已新增，但${ADD_SIDE_NAMES[k]}影像沒存成功：${x.message}`); }
  }
  return card;
}

/* ---------- 📱 用手機拍：電腦顯示 QR code，手機拍正反面傳到自己的私人批次，電腦自動載入 ---------- */
let addPair=null;   // {id, token, url, batch, n, last_seen, expires_at, timer, queue:[item]}
async function addPhoneBatch(){
  const r=await api('scan/batches');
  const b=r.batches.find(x=>x.private&&x.created_by===myEmail&&x.note===ADD_PHONE_NOTE);
  if(b) return b.id;
  return (await api('scan/batches',{method:'POST',body:{note:ADD_PHONE_NOTE,private:1}})).batch.id;
}
async function addPairStart(){
  if(!addPair){
    const batch=await addPhoneBatch();
    const r=await api('scan/pairs',{method:'POST',body:{batch_id:batch}});
    // 先記下批次裡已有的名片：之前沒處理完的也放進待載入
    const cur=(await api('scan/batches/'+encodeURIComponent(batch))).items.filter(i=>i.status==='pending');
    addPair={id:r.id,token:r.token,url:pairUrl(r.token),batch,n:0,last_seen:0,expires_at:r.expires_at,timer:0,seen:new Set(cur.map(i=>i.id)),queue:addItem?cur.filter(i=>i.id!==addItem.id):cur};
    addPairPoll();
  }
  addPairQr();
}
function addPairStatus(){
  if(!addPair) return '';
  const on=addPair.last_seen&&Date.now()-addPair.last_seen<60e3;
  return (addPair.last_seen?(on?'✓ 手機已連線':'手機已暫時離線'):'等待手機掃描 QR code…')+(addPair.n?`，已從手機傳來 ${addPair.n} 張`:'');
}
function addPairQr(){
  const m=openModal(`<h2>用手機拍名片</h2><div class="body pair-qr">
    <p>請用手機相機掃描下面的 QR code，在手機上拍<b>正面</b>（和<b>背面</b>）後按「上傳這張」，照片會自動出現在「新增客戶」並辨識文字。</p>
    <div class="qr">${qrSvg(addPair.url)}</div>
    <p class="pair-st" data-st>${esc(addPairStatus())}</p>
    <p class="muted">手機不用登入。這個連結 2 小時內有效，照片只會傳到你自己的「新增客戶」（別人看不到）；不用時請按「中斷手機連線」。<br>掃不到時，也可以把連結傳到手機開啟：<br><input readonly value="${esc(addPair.url)}" data-url onclick="this.select()"></p>
  </div><div class="foot"><button class="btn danger" data-end>中斷手機連線</button><span class="spacer"></span><button class="btn" data-copy>複製連結</button><button class="btn pri" data-x>好，關閉</button></div>`,1);
  m.dataset.addPairQr='1';
  m.querySelector('[data-x]').onclick=()=>m.remove();
  m.querySelector('[data-end]').onclick=()=>{ m.remove(); addPairEnd(); toast('已中斷手機連線'); };
  m.querySelector('[data-copy]').onclick=async()=>{ try{ await navigator.clipboard.writeText(addPair.url); toast('已複製連結'); }catch(e){ m.querySelector('[data-url]').select(); } };
}
function addPairRender(){
  const bar=$('#addPairBar');
  if(!addPair){ bar.className='hidden'; bar.innerHTML=''; return; }
  const on=addPair.last_seen&&Date.now()-addPair.last_seen<60e3;
  bar.className='pair-bar'+(on?' on':'');
  const q=addPair.queue.length;
  bar.innerHTML=`<span>📱 ${esc(addPairStatus())}${q?`；<b>還有 ${q} 張等待載入</b>`:''}</span><span class="spacer"></span>${q?'<button class="btn sm pri" data-anext>載入下一張</button>':''}<button class="btn sm" data-aqr>顯示 QR code</button><button class="btn sm danger" data-aend>中斷手機連線</button>`;
  const st=document.querySelector('.modal-bg[data-add-pair-qr] [data-st]'); if(st) st.textContent=addPairStatus();
}
async function addPairPoll(){
  if(!addPair) return;
  clearTimeout(addPair.timer);
  const me_=addPair;
  if(!document.hidden){
    try{
      const s=await api('scan/pairs/'+encodeURIComponent(me_.id));
      if(addPair!==me_) return;
      me_.last_seen=s.last_seen; me_.expires_at=s.expires_at;
      if(!s.active){ addPairEnd(); toast('手機連線已結束（連結過期或已中斷）'); return; }
      if(s.n!==me_.n){ me_.n=s.n; await addPairPull(); }
    }catch(e){ if(e.status===404){ addPairEnd(); return; } }
  }
  if(addPair===me_){ addPairRender(); me_.timer=setTimeout(addPairPoll,3000); }
}
async function addPairPull(){
  const r=await api('scan/batches/'+encodeURIComponent(addPair.batch));
  const fresh=r.items.filter(i=>i.status==='pending'&&!addPair.seen.has(i.id));
  if(!fresh.length) return;
  fresh.forEach(i=>{ addPair.seen.add(i.id); addPair.queue.push(i); });
  beep(); toast(`手機傳來 ${fresh.length} 張名片`);
  const q=document.querySelector('.modal-bg[data-add-pair-qr]'); if(q) q.remove();
  // 畫面上還沒有影像、也還沒填資料時直接載入；否則等使用者存檔或按「載入下一張」
  if(!addSides.front&&!addSides.back&&!addFormDirty()) await addNextFromPhone();
}
function addFormDirty(){ const d=readForm(addForm); return Object.entries(d).some(([k,v])=>v&&!['created','cat'].includes(k)); }
async function addNextFromPhone(){
  if(!addPair||!addPair.queue.length){ addPairRender(); return; }
  const it=addPair.queue.shift();
  // 目前載入、還沒存檔的那張放回待載入的最後面（不丟掉）
  if(addItem) addPair.queue.push(addItem);
  addItem=null; clearAdd();
  addItem=it;
  if(curTab!=='add') switchTab('add');
  try{
    for(const [k,id] of [['front',it.front],['back',it.back]]) if(id){
      const img=await new Promise((ok,no)=>{ const im=new Image(); im.onload=()=>ok(im); im.onerror=()=>no(new Error('讀取手機照片失敗')); im.src=imgUrl(id); });
      await addSetSide(k,img,{id,url:imgUrl(id),noOcr:1});
    }
    addPairRender();
    await addOcr('front'); if(it.back) await addOcr('back');
  }catch(x){ alertBox(x.message); }
}
function addPairEnd(){
  if(!addPair) return;
  clearTimeout(addPair.timer);
  const id=addPair.id; addPair=null;
  api('scan/pairs/'+encodeURIComponent(id),{method:'DELETE'}).catch(()=>{});
  const q=document.querySelector('.modal-bg[data-add-pair-qr]'); if(q) q.remove();
  addPairRender();
}
$('#btnAddPhone').onclick=e=>busy(e.target,addPairStart);
$('#addPairBar').addEventListener('click',e=>{
  if(e.target.closest('[data-aqr]')) addPairQr();
  if(e.target.closest('[data-aend]')){ addPairEnd(); toast('已中斷手機連線'); }
  if(e.target.closest('[data-anext]')) busy(e.target,addNextFromPhone);
});
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&addPair) addPairPoll(); });
if(isPhoneDevice()) $('#btnAddPhone').classList.add('hidden');
addRender();
