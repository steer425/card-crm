'use strict';
/* 我的名片（v1.18.0）：名片掃描、編輯名片（專屬連結、付費自訂連結名稱）、LINE 名片、網頁名片，以及管理員的「名片方案管理」。
   我的名片是個人的資料（rules.md §8、§9）：只有本人看得到、改得到；伺服器 /api/my-card 只讀寫登入者自己的那一張。
   依賴 app.js（api、esc、toast、alertBox、busy…）、showcase.js（圖片工具）、scan.js（aiRead、ocrRecognize…）、mycard-kit.js。 */
const MK=MyCardKit;
let mc=null, mcSettings={liff_id:'',pay_note:''}, mcLoading=null, mcOrg=null, mcApply=null;   // mcOrg：所屬企業與公司認證狀態（v1.21.0）；mcApply：公司申請狀態（v1.24.0）
const MC_GROUPS={base:'基本資料',contact:'聯絡方式',social:'社群',more:'介紹'};

async function mcLoad(force){
  if(mc&&!force) return mc;
  if(!mcLoading) mcLoading=api('my-card').then(r=>{ mc=r.card; mcSettings=r.settings||mcSettings; mcOrg=r.org||null; mcApply=r.apply||null; return mc; }).finally(()=>{ mcLoading=null; });
  return mcLoading;
}
// 存檔：patch 可含 data、images、web、line、published。別的裝置先改過會回 409
async function mcSave(patch){
  try{ const r=await api('my-card',{method:'PUT',body:{...patch,_v:mc._v}}); mc=r.card; if(r.org!==undefined){ mcOrg=r.org; mcApply=r.apply||null; } return mc; }
  catch(e){ if(e.status===409){ await mcLoad(true); throw new Error(e.message+'（已重新載入最新的內容）'); } throw e; }
}
// 給共用元件用的卡片物件：依網頁名片的「公開欄位」過濾（與伺服器公開端點相同）
function mcKitCard(src){
  const m=src||mc, show=m.web.show||{}, data={}, imgs={};
  MK.FIELDS.forEach(f=>{ if(m.data[f.k]&&show[f.k]!==false) data[f.k]=m.data[f.k]; });
  MK.IMGS.forEach(f=>{ if(m.data[f.k]&&show[f.k]!==false) imgs[f.k]=true; });
  const line={...m.line}; if(line.hero!=='none'&&!imgs[line.hero]) line.hero='none';
  // 公司認證標章（與伺服器公開端點相同的條件：已核准、內容沒改過、名片有效）
  const badge=mcOrg&&mcOrg.verified&&mcOrg.org?{org:mcOrg.org.name,en:mcOrg.org.en,code:mcOrg.org.code,logo:mcOrg.org.logo?`/api/public/org-logo/${mcOrg.org.id}?v=${mcOrg.org.logo_v}`:'',at:mcOrg.rv_at}:null;
  return {slug:m.slug,data,imgs,web:m.web,line,liff_id:mcSettings.liff_id,badge,confirming:mcApply?{org:mcApply.org.name}:null};
}
const MC_HOLD='<div class="notice warn">公司沒有通過你的申請，網頁名片與 LINE 名片暫停瀏覽，別人只會看到「名片確認中」。<button type="button" class="btn sm" data-go="myedit">查看原因、重新申請</button></div>';
const mcImgUrl=k=>mc.data[k]?imgUrl(mc.data[k]):'';
const mcShareUrl=()=>location.origin+'/share/'+mc.slug;

/* ---------- 共用：所有欄位的表單（空白也列出） ---------- */
function mcFormHtml(d){
  return Object.entries(MC_GROUPS).map(([g,title])=>`<div class="mc-group"><div class="mc-gh">${title}</div><div class="grid">${MK.FIELDS.filter(f=>f.g===g).map(f=>`
    <div class="${f.span?'span'+f.span:''}" data-fk="${f.k}"><label>${esc(f.label)}</label>${f.area?`<textarea name="${f.k}" rows="${f.area}" placeholder="${esc(f.ph||'')}">${esc(d[f.k])}</textarea>`
      :`<input type="text" name="${f.k}" value="${esc(d[f.k])}" placeholder="${esc(f.ph||'')}">`}<div class="mc-hint"></div></div>`).join('')}</div></div>`).join('');
}
function mcReadForm(fm){ const d={}; MK.FIELDS.forEach(f=>d[f.k]=fm.elements[f.k].value.trim()); return d; }
function mcCheck(d){
  if(!d.name&&!d.ename) return '請填寫中文姓名或英文姓名';
  if(d.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return 'Email 格式不正確（只能填一個）';
  if(d.taxid&&!/^\d{8}$/.test(d.taxid)) return '統一編號需為 8 位數字';
  return '';
}
async function mcUploadImage(src){
  const blob=await compressImage(src,...CARD_IMG);
  return (await api('my-card/images',{method:'POST',raw:blob})).id;
}

/* ============ 1. 名片掃描 ============ */
let msSides={front:null,back:null};   // {cv（已校正的 canvas）, rot, url}
function msRender(){
  $('#msSides').innerHTML=['front','back'].map(k=>{ const s=msSides[k];
    return `<figure class="add-side" data-side="${k}"><figcaption>${k==='front'?'正面':'背面'}${k==='back'?'<span class="muted">（沒有可略過）</span>':''}</figcaption>
      <div class="add-prev">${s?`<img src="${esc(s.url)}" alt="">`:'<span class="muted">尚未拍攝</span>'}</div>
      <div class="add-side-btns"><button type="button" class="btn sm" data-mspick>${s?'換照片':'上傳'}</button>${s?'<button type="button" class="btn sm" data-msrot>旋轉 ↻</button><button type="button" class="btn sm danger" data-msclr>移除</button>':''}</div></figure>`; }).join('');
  $('#msRerun').disabled=!msSides.front&&!msSides.back;
}
function msSet(k,cv,id){ msSides[k]={cv,url:cv.toDataURL('image/jpeg',0.7),id:id||''}; msRender(); }
function msPick(k){ const i=$('#msFile'); i.dataset.side=k||''; i.multiple=!k; i.click(); }
$('#msFile').onchange=async e=>{
  const files=[...e.target.files], want=e.target.dataset.side||''; e.target.value='';
  if(!files.length) return;
  if(!uploadOk(files,['image'],{maxFiles:want?1:2})) return;
  try{
    const cvs=[]; for(const f of files){ const im=await loadImageFile(f); let c; try{ c=(await ImgFix.process(im)).canvas; }catch(x){ c=ImgFix.toCanvas(im); } cvs.push(c); }
    if(want) msSet(want,cvs[0]);
    else if(cvs.length===2){ msSet('front',cvs[0]); msSet('back',cvs[1]); }
    else msSet(!msSides.front?'front':!msSides.back?'back':'front',cvs[0]);
    await msRecognize();
  }catch(x){ alertBox(x.message); }
};
// 開啟相機（可選相機：內建鏡頭、USB 相機、用藍牙／手機連結的手機，rules.md §10）。
// 步驟式拍攝（v1.18.3）：1 正面 → 自動裁切 → 確認或重拍；2 背面（可略過）→ 自動裁切 → 確認或重拍；3 確認後一次放進名片掃描並辨識
$('#msCam').onclick=async()=>{
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){ msPick(''); return; }
  let st=null, step='front', pending=null, redo=false;
  const got={front:null,back:null}, NAME={front:'正面',back:'背面'};
  const m=openModal(`<h2>拍名片</h2><div class="body">
    <ol class="ph-steps" data-steps><li data-st="front">正面</li><li data-st="back">背面</li><li data-st="done">確認</li></ol>
    <h3 class="ph-q" data-q></h3>
    <div class="toolbar" data-camrow><select data-sel class="hidden" style="width:auto;max-width:100%"></select></div>
    <video playsinline muted autoplay style="width:100%;max-height:55vh;background:#000;border-radius:8px"></video>
    <div data-prev class="mc-wiz-prev hidden"></div></div>
    <div class="foot" data-btns></div>`);
  m.querySelector('.modal').classList.add('wide');
  const v=m.querySelector('video'), stop=()=>{ if(st) st.getTracks().forEach(t=>t.stop()); st=null; };
  const start=async()=>{ stop(); try{ st=await CamPick.open([1920,1080]); v.srcObject=st; await v.play(); CamPick.bind(m.querySelector('[data-sel]'),st,start); }
    catch(e){ m.remove(); alertBox('無法開啟相機：'+(e.name==='NotAllowedError'?'請允許瀏覽器使用相機':e.message)+'\n也可以改用「📱 用手機拍」或「上傳照片」。'); } };
  new MutationObserver((_,o)=>{ if(!m.isConnected){ stop(); o.disconnect(); } }).observe(m.parentNode,{childList:true});
  const img=c=>c?`<img src="${c.toDataURL('image/jpeg',0.7)}" alt="">`:'<span class="muted">沒有背面</span>';
  const render=()=>{
    const order=['front','back','done'];
    m.querySelectorAll('[data-steps] li').forEach(li=>li.className=li.dataset.st===step?'on':order.indexOf(li.dataset.st)<order.indexOf(step)?'ok':'');
    const live=step!=='done'&&!pending;
    v.classList.toggle('hidden',!live); m.querySelector('[data-camrow]').classList.toggle('hidden',!live);
    const pv=m.querySelector('[data-prev]'); pv.classList.toggle('hidden',live);
    const q=m.querySelector('[data-q]'), b=m.querySelector('[data-btns]');
    if(step==='done'){
      q.textContent='步驟 3／3：確認正面與背面';
      pv.className='mc-wiz-prev two'; pv.innerHTML=['front','back'].map(k=>`<figure><figcaption>${NAME[k]}</figcaption>${img(got[k])}<button class="btn sm" data-redo="${k}">重拍${NAME[k]}</button></figure>`).join('');
      b.innerHTML='<button class="btn" data-n>取消</button><span class="spacer"></span><button class="btn pri" data-done>✓ 完成，開始辨識</button>';
    } else if(pending){
      q.textContent=`步驟 ${step==='front'?1:2}／3：系統已自動裁切${NAME[step]}，這張可以嗎？`;
      pv.className='mc-wiz-prev'; pv.innerHTML=img(pending);
      b.innerHTML='<button class="btn" data-n>取消</button><span class="spacer"></span><button class="btn" data-retake>↺ 重拍</button><button class="btn pri" data-ok>✓ 使用這張</button>';
    } else {
      q.textContent=`步驟 ${step==='front'?1:2}／3：請把名片${NAME[step]}放在鏡頭前，按「拍${NAME[step]}」`;
      b.innerHTML=`<button class="btn" data-n>取消</button><span class="spacer"></span>${step==='back'?'<button class="btn" data-skip>沒有背面，略過</button>':''}<button class="btn pri" data-shot>📷 拍${NAME[step]}</button>`;
    }
  };
  m.addEventListener('click',e=>{
    const t=e.target.closest('button'); if(!t) return;
    if(t.dataset.n!==undefined) m.remove();
    else if(t.dataset.shot!==undefined){
      if(!v.videoWidth) return;
      const c=document.createElement('canvas'); c.width=v.videoWidth; c.height=v.videoHeight; c.getContext('2d').drawImage(v,0,0);
      t.disabled=true; t.textContent='自動裁切、轉正中…';
      ImgFix.process(c).then(r=>{ pending=r.canvas; },()=>{ pending=c; }).then(render);
    }
    else if(t.dataset.retake!==undefined){ pending=null; render(); }
    else if(t.dataset.ok!==undefined){ got[step]=pending; pending=null; step=redo||step==='back'?'done':'back'; redo=false; render(); }
    else if(t.dataset.skip!==undefined){ got.back=null; step='done'; redo=false; render(); }
    else if(t.dataset.redo!==undefined){ step=t.dataset.redo; redo=true; pending=null; render(); }
    else if(t.dataset.done!==undefined){
      m.remove();
      msSides={front:null,back:null}; msSet('front',got.front); if(got.back) msSet('back',got.back);
      busy(null,msRecognize);
    }
  });
  render(); await start();
};

/* ---------- 📱 用手機拍（與掃描暫存、新增客戶相同：電腦顯示 QR code，手機免登入拍正反面傳回來） ----------
   照片先放在自己的私人批次「我的名片：手機拍照」（別人看不到，rules.md §8），載入後存檔或清除時從暫存移除。 */
let msPair=null, msItem=null;   // msPair：{id,token,url,batch,n,last_seen,timer,seen:Set}；msItem：目前載入的手機暫存名片
function msPairStatus(){ if(!msPair) return ''; const on=msPair.last_seen&&Date.now()-msPair.last_seen<60e3;
  return (msPair.last_seen?(on?'✓ 手機已連線':'手機已暫時離線'):'等待手機掃描 QR code…')+(msPair.n?`，已從手機傳來 ${msPair.n} 張`:''); }
function msPairRender(){
  const bar=$('#msPairBar'); if(!msPair){ bar.className='hidden'; bar.innerHTML=''; return; }
  const on=msPair.last_seen&&Date.now()-msPair.last_seen<60e3;
  bar.className='pair-bar'+(on?' on':'');
  bar.innerHTML=`<span>📱 ${esc(msPairStatus())}</span><span class="spacer"></span><button type="button" class="btn sm" data-msqr>顯示 QR code</button><button type="button" class="btn sm danger" data-msend>中斷手機連線</button>`;
  const st=document.querySelector('.modal-bg[data-ms-qr] [data-st]'); if(st) st.textContent=msPairStatus();
}
function msPairQr(){
  const m=openModal(`<h2>用手機拍我的名片</h2><div class="body pair-qr">
    <p>請用手機相機掃描下面的 QR code，在手機上拍<b>正面</b>（和<b>背面</b>）後按「上傳這張」，照片會自動出現在「名片掃描」並辨識文字。</p>
    <div class="qr">${qrSvg(msPair.url)}</div><p class="pair-st" data-st>${esc(msPairStatus())}</p>
    <p class="muted">手機不用登入。這個連結 2 小時內有效，照片只會傳到你自己的「名片掃描」（別人看不到）；不用時請按「中斷手機連線」。<br>掃不到時，也可以把連結傳到手機開啟：<br><input readonly value="${esc(msPair.url)}" data-url onclick="this.select()"></p>
  </div><div class="foot"><button class="btn danger" data-end>中斷手機連線</button><span class="spacer"></span><button class="btn" data-copy>複製連結</button><button class="btn pri" data-x>好，關閉</button></div>`,1);
  m.dataset.msQr='1';
  m.querySelector('[data-x]').onclick=()=>m.remove();
  m.querySelector('[data-end]').onclick=()=>{ m.remove(); msPairEnd(); toast('已中斷手機連線'); };
  m.querySelector('[data-copy]').onclick=async()=>{ try{ await navigator.clipboard.writeText(msPair.url); toast('已複製連結'); }catch(e){ m.querySelector('[data-url]').select(); } };
}
async function msPairStart(){
  if(!msPair){
    const batch=(await api('my-card/phone-batch',{method:'POST',body:{}})).batch_id;
    const r=await api('scan/pairs',{method:'POST',body:{batch_id:batch}});
    // 之前傳來但還沒處理的，先記下來不自動載入（避免載入舊照片）；需要時重新拍即可
    const cur=(await api('scan/batches/'+encodeURIComponent(batch))).items.filter(i=>i.status==='pending');
    msPair={id:r.id,token:r.token,url:pairUrl(r.token),batch,n:0,last_seen:0,timer:0,seen:new Set(cur.map(i=>i.id))};
    cur.forEach(i=>{ if(!msItem||i.id!==msItem.id) api('scan/items/'+encodeURIComponent(i.id),{method:'DELETE'}).catch(()=>{}); });
    msPairPoll();
  }
  msPairRender(); msPairQr();
}
async function msPairPoll(){
  if(!msPair) return; clearTimeout(msPair.timer); const me_=msPair;
  if(!document.hidden){
    try{
      const s=await api('scan/pairs/'+encodeURIComponent(me_.id)); if(msPair!==me_) return;
      me_.last_seen=s.last_seen;
      if(!s.active){ msPairEnd(); toast('手機連線已結束（連結過期或已中斷）'); return; }
      if(s.n!==me_.n){ me_.n=s.n; await msPairPull(); }
    }catch(e){ if(e.status===404){ msPairEnd(); return; } }
  }
  if(msPair===me_){ msPairRender(); me_.timer=setTimeout(msPairPoll,3000); }
}
// 手機傳來新的一張：載入正反面並辨識（只取最新的一張）
async function msPairPull(){
  const r=await api('scan/batches/'+encodeURIComponent(msPair.batch));
  const fresh=r.items.filter(i=>i.status==='pending'&&!msPair.seen.has(i.id)); if(!fresh.length) return;
  fresh.forEach(i=>msPair.seen.add(i.id));
  const it=fresh[fresh.length-1];
  beep(); toast('手機傳來名片照片');
  const q=document.querySelector('.modal-bg[data-ms-qr]'); if(q) q.remove();
  if(curTab!=='myscan') switchTab('myscan');
  if(msItem&&msItem.id!==it.id) api('scan/items/'+encodeURIComponent(msItem.id),{method:'DELETE'}).catch(()=>{});
  msItem=it; msSides={front:null,back:null};
  try{
    for(const [k,id] of [['front',it.front],['back',it.back]]) if(id){
      const img=await new Promise((ok,no)=>{ const im=new Image(); im.onload=()=>ok(im); im.onerror=()=>no(new Error('讀取手機照片失敗')); im.src=imgUrl(id); });
      msSet(k,ImgFix.toCanvas(img),id);
    }
    await msRecognize();
  }catch(x){ alertBox(x.message); }
}
function msPairEnd(){
  if(!msPair) return; clearTimeout(msPair.timer); const id=msPair.id; msPair=null;
  api('scan/pairs/'+encodeURIComponent(id),{method:'DELETE'}).catch(()=>{});
  const q=document.querySelector('.modal-bg[data-ms-qr]'); if(q) q.remove();
  msPairRender();
}
// 存檔或清除後：把已載入的手機暫存移除（圖片已存進我的名片的不會被刪掉）
function msPhoneDone(){ if(msItem){ const id=msItem.id; msItem=null; api('scan/items/'+encodeURIComponent(id),{method:'DELETE'}).catch(()=>{}); } }
$('#msPhone').onclick=e=>busy(e.target,msPairStart);
$('#msPairBar').addEventListener('click',e=>{ if(e.target.closest('[data-msqr]')) msPairQr(); if(e.target.closest('[data-msend]')){ msPairEnd(); toast('已中斷手機連線'); } });
document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&msPair) msPairPoll(); });
if(isPhoneDevice()) $('#msPhone').classList.add('hidden');

$('#msSides').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  const k=b.closest('.add-side').dataset.side, s=msSides[k];
  if(b.dataset.mspick!==undefined) msPick(k);
  if(b.dataset.msrot!==undefined&&s){ msSet(k,ImgFix.rotateCanvas(s.cv,90)); msRecognize(); }   // 旋轉後重新上傳（不用手機原圖 id）
  if(b.dataset.msclr!==undefined){ msSides[k]=null; msRender(); }
});
$('#msRerun').onclick=e=>busy(e.target,msRecognize);
function msProg(p,t){ const b=$('#msProg'); b.classList.toggle('hidden',p<0); if(p>=0){ b.firstElementChild.style.width=Math.round(p*100)+'%'; b.lastElementChild.textContent=t; } }
// 名片辨識沒有的欄位（傳真、網站）從文字行補上
function msExtra(lines,f){
  for(const t of lines){
    if(!f.fax&&/^(fax|f|傳真)\s*[:：.]?\s*[\d(+]/i.test(t)) f.fax=t.replace(/^(fax|f|傳真)\s*[:：.]?\s*/i,'').trim();
    if(!f.web){ const m=t.match(/\b((?:https?:\/\/)?(?:www\.)[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?)/i); if(m&&!/@/.test(t)) f.web=m[1]; }
  }
  return f;
}
// AI 辨識（Cloudflare 免費額度 → 付費 AI → 瀏覽器本機辨識，與新增客戶相同的順序）
async function msRecognize(){
  const sides=['front','back'].filter(k=>msSides[k]); if(!sides.length) return;
  const fields={}, lines=[];
  try{
    for(const [i,k] of sides.entries()){
      msProg(0.2+0.4*i,`AI 辨識${k==='front'?'正面':'背面'}中…`);
      let got=null;
      try{ const blob=await compressImage(msSides[k].cv,...CARD_IMG); const ai=await aiRead('ai/read?mine=1',{method:'POST',raw:blob}); if(ai&&ai.lines.length) got={fields:ai.fields,lines:ai.lines}; }catch(x){ console.warn(x); }
      if(!got){
        msProg(0.1,'載入本機辨識…'); await loadTesseract();
        ocrLogger=m=>{ if(m.status) msProg(m.progress||0,(STAGE[m.status]||m.status)+'… '+Math.round((m.progress||0)*100)+'%'); };
        const {data}=await ocrRecognize(ocrCanvasFrom(msSides[k].cv));
        const ls=cleanOcrLines((data.lines&&data.lines.length?data.lines.map(l=>l.text):String(data.text||'').split('\n')).map(s=>s.trim()).filter(Boolean));
        got={fields:CardGuess.guessFields(ls).fields,lines:ls};
      }
      Object.entries(got.fields||{}).forEach(([fk,v])=>{ if(v&&!fields[fk]&&!fk.startsWith('_')) fields[fk]=v; });
      lines.push(...got.lines);
    }
  }finally{ msProg(-1); }
  msExtra(lines,fields);
  if(!Object.keys(fields).length){ alertBox('沒有辨識到文字。請拍清楚一點、避免反光，或按「旋轉」試試看。'); return; }
  msFill(fields);
  toast('辨識完成，請確認欄位內容');
}
// 空白欄位直接填入；已有不同內容的欄位，在下方顯示辨識結果讓使用者選擇
function msFill(f){
  const fm=$('#msForm');
  MK.FIELDS.forEach(x=>{
    const v=f[x.k]; if(!v) return;
    const el=fm.elements[x.k], hint=fm.querySelector(`[data-fk="${x.k}"] .mc-hint`);
    if(!el.value){ el.value=v; el.classList.add('mc-new'); hint.innerHTML=''; }
    else if(el.value.trim()!==String(v).trim()) hint.innerHTML=`辨識結果：<b>${esc(v)}</b> <button type="button" class="btn sm" data-use="${esc(v)}">使用</button>`;
  });
}
$('#msForm').addEventListener('click',e=>{
  const b=e.target.closest('[data-use]'); if(!b) return;
  const box=b.closest('[data-fk]'), el=box.querySelector('input,textarea'); el.value=b.dataset.use; el.classList.add('mc-new'); box.querySelector('.mc-hint').innerHTML='';
});
function msReset(){
  msSides={front:null,back:null}; msRender(); msPhoneDone(); $('#msErr').textContent='';
  $('#msGrid').innerHTML=mcFormHtml(mc?mc.data:{});
}
$('#msClear').onclick=msReset;
$('#msForm').addEventListener('submit',e=>{
  e.preventDefault();
  busy($('#msSave'),async()=>{
    const d=mcReadForm($('#msForm')), er=$('#msErr'), err=mcCheck(d); if(err){ er.textContent=err; return; }
    er.textContent='';
    const images={};
    for(const [k,slot] of [['front','img_front'],['back','img_back']]) if(msSides[k]) images[slot]=msSides[k].id||await mcUploadImage(msSides[k].cv);
    await mcSave({data:d,images});
    msSides={front:null,back:null}; msRender(); msPhoneDone();
    toast('已儲存到我的名片'+(images.img_front?'（含名片影像）':''));
    meDirty=false; switchTab('myedit');
  });
});

/* ============ 2. 編輯名片 ============ */
let meDirty=false, meImgs={};   // meImgs：這次換過的圖片（存檔時才寫入）
function meRenderSlug(){
  const paid=mc.paid, url=mcShareUrl();
  const until=mc.paid_until?new Date(mc.paid_until).toLocaleDateString('zh-TW'):'';
  $('#meSlug').innerHTML=`<div class="mc-link"><span class="muted">網頁名片網址</span><code>${esc(url)}</code>
      <button type="button" class="btn sm" data-copy="${esc(url)}">複製</button><a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener">開啟</a></div>
    ${mc.published?'':'<div class="notice">網頁名片還沒有公開，別人打開這個網址會看到「找不到」。到「網頁名片」勾選公開。</div>'}
    <div class="mc-slug">
      <label for="meSlugIn">連結名稱</label>
      <div class="mc-slug-row"><span class="muted">/share/</span><input type="text" id="meSlugIn" value="${esc(mc.slug)}" maxlength="30" ${paid?'':'disabled'} autocapitalize="off" spellcheck="false">
        ${paid?'<button type="button" class="btn sm pri" id="meSlugSave">變更</button><button type="button" class="btn sm" id="meSlugAuto" title="改回系統自動產生的 8 碼">改回系統產生</button>':''}</div>
      <div class="muted">${paid?`付費方案${until?'（到期日 '+esc(until)+'）':''}：可以自訂 3～30 個小寫英文字母、數字或減號。變更後舊的連結就不能用了，已經分享出去的連結要重新分享。`
        :'目前是免費方案：連結名稱由系統自動產生（8 碼）。<b>付費方案</b>可以自訂連結名稱（例如 /share/yourname）。'}</div>
      ${paid?'':`<div class="mc-pay">${mcSettings.pay_note?`<div class="mc-paynote">${esc(mcSettings.pay_note).replace(/\n/g,'<br>')}</div>`:''}
        ${mc.plan_req?`<span class="ok-box">已於 ${esc(fmtTime(mc.plan_req))} 申請付費方案，管理員確認繳費後就能自訂連結名稱。</span>`:'<button type="button" class="btn" id="mePlanReq">🔒 申請付費方案</button>'}</div>`}
    </div>`;
}
function meRenderImgs(){
  $('#meImgs').innerHTML=MK.IMGS.map(f=>{ const id=meImgs[f.k]!==undefined?meImgs[f.k]:mc.data[f.k];
    return `<figure class="mc-img ${f.k==='photo'?'round':''}" data-k="${f.k}"><figcaption>${f.label}</figcaption>
      <div class="mc-img-box">${id?`<img src="${esc(imgUrl(id))}" alt="">`:'<span class="muted">尚未上傳</span>'}</div>
      <div class="add-side-btns"><button type="button" class="btn sm" data-mepick>${id?'更換':'上傳'}</button>${id?'<button type="button" class="btn sm danger" data-meclr>移除</button>':''}</div></figure>`; }).join('');
}
function meRender(){
  meImgs={}; meDirty=false;
  meRenderSlug(); meRenderImgs(); if(typeof meRenderOrg==='function') meRenderOrg();
  $('#meGrid').innerHTML=mcFormHtml(mc.data); $('#meErr').textContent=''; $('#meState').textContent='';
}
$('#meForm').addEventListener('input',()=>{ meDirty=true; $('#meState').textContent='有尚未儲存的修改'; });
$('#meImgs').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  const k=b.closest('[data-k]').dataset.k;
  if(b.dataset.meclr!==undefined){ meImgs[k]=''; meDirty=true; meRenderImgs(); $('#meState').textContent='有尚未儲存的修改'; return; }
  const i=document.createElement('input'); i.type='file'; i.accept='image/jpeg,image/png,image/webp';
  i.onchange=()=>busy(b,async()=>{ const f=[...i.files]; if(!f.length||!uploadOk(f,['image'],{maxFiles:1})) return;
    const im=await loadImageFile(f[0]); let src=im;
    if(k!=='photo'){ try{ src=(await ImgFix.process(im)).canvas; }catch(x){} }
    meImgs[k]=await mcUploadImage(src); meDirty=true; meRenderImgs(); $('#meState').textContent='有尚未儲存的修改'; });
  i.click();
});
$('#meSlug').addEventListener('click',e=>{
  const c=e.target.closest('[data-copy]'); if(c){ navigator.clipboard.writeText(c.dataset.copy).then(()=>toast('已複製連結'),()=>prompt('複製這個連結',c.dataset.copy)); return; }
  if(e.target.id==='mePlanReq') busy(e.target,async()=>{ mc=(await api('my-card/plan-request',{method:'POST',body:{}})).card; meRenderSlug(); toast('已送出申請，管理員確認繳費後會開通'); });
  if(e.target.id==='meSlugSave') busy(e.target,async()=>{ const s=$('#meSlugIn').value.trim().toLowerCase();
    if(s===mc.slug) return;
    const go=()=>busy(null,async()=>{ mc=(await api('my-card/slug',{method:'PUT',body:{slug:s}})).card; meRenderSlug(); toast('連結名稱已變更'); });
    confirmBox(`把連結名稱改成「${s}」？\n舊的連結（/share/${mc.slug}）會失效，已經分享出去的要重新分享。`,go,'確定變更'); });
  if(e.target.id==='meSlugAuto') confirmBox('改回系統自動產生的 8 碼連結名稱？舊的連結會失效。',()=>busy(null,async()=>{ mc=(await api('my-card/slug',{method:'PUT',body:{auto:true}})).card; meRenderSlug(); toast('已改回系統產生的連結名稱'); }),'確定');
});
$('#meForm').addEventListener('submit',e=>{
  e.preventDefault();
  busy($('#meSave'),async()=>{
    const d=mcReadForm($('#meForm')), er=$('#meErr'), err=mcCheck(d); if(err){ er.textContent=err; return; }
    await mcSave({data:d,images:meImgs}); meRender(); toast('已儲存我的名片');
  });
});
$('#meLeave').onclick=()=>{
  const leave=()=>{ meDirty=false; meImgs={}; switchTab('cards'); };
  if(meDirty) confirmBox('有尚未儲存的修改，確定要離開嗎？（修改會放棄）',leave,'放棄修改並離開'); else leave();
};

/* ============ 3. LINE 名片 ============ */
let mlDraft=null;   // 還沒儲存的 LINE 設定
function mlRender(){
  const ln=mlDraft;
  $('#mlTheme').innerHTML=mcThemeHtml(ln.theme,'ml');
  $('#mlHero').value=ln.hero;
  $('#mlBtns').innerHTML=MK.LINE_BTNS.map(b=>`<label><input type="checkbox" data-btn="${b.k}" ${ln.btns[b.k]!==false?'checked':''}> ${b.label}</label>`).join('');
  const n=[];
  if(!mc.published) n.push('<div class="notice">要先公開「網頁名片」，LINE 名片的按鈕與圖片才能讓對方使用。<button type="button" class="btn sm" data-go="myweb">前往網頁名片</button></div>');
  if(!mcSettings.liff_id) n.push(`<div class="notice">系統還沒有設定 LINE（LIFF ID），暫時不能用「在 LINE 分享名片」選好友傳送；可以先用「用 LINE 傳網頁名片連結」。${isAdmin()?'<button type="button" class="btn sm" data-go="mycards">前往設定</button>':'請洽管理員設定。'}</div>`);
  if(mcApply&&mcApply.hold) n.unshift(MC_HOLD);
  $('#mlNotice').innerHTML=n.join('');
  mlPreview();
}
function mlCard(){ return mcKitCard({...mc,line:mlDraft}); }
function mlPreview(){
  const c=mlCard(), b=MK.buildFlex(c);
  if(b.hero) b.hero.url=mcImgUrl(c.line.hero);   // 預覽用登入後的圖片網址（還沒公開也看得到）
  $('#mlPrev').innerHTML=MK.renderFlex(b);
}
function mcThemeHtml(cur,p){ return Object.entries(MK.THEMES).map(([k,t])=>`<button type="button" class="mc-sw ${k===cur?'on':''}" data-${p}theme="${k}" style="--sw:${t.c}" title="${t.name}"><span></span>${t.name}</button>`).join(''); }
$('#mlTheme').addEventListener('click',e=>{ const b=e.target.closest('[data-mltheme]'); if(!b) return; mlDraft.theme=b.dataset.mltheme; mlRender(); });
$('#mlHero').onchange=e=>{ mlDraft.hero=e.target.value; mlPreview(); };
$('#mlBtns').addEventListener('change',e=>{ const c=e.target.closest('[data-btn]'); if(c){ mlDraft.btns[c.dataset.btn]=c.checked; mlPreview(); } });
$('#mlSave').onclick=e=>busy(e.target,async()=>{ await mcSave({line:mlDraft}); mlDraft=JSON.parse(JSON.stringify(mc.line)); mlRender(); toast('已儲存 LINE 名片設定'); });
$('#mlCopy').onclick=async()=>{
  const j=JSON.stringify(MK.flexMessage(mlCard()),null,2);
  try{ await navigator.clipboard.writeText(j); toast('已複製 Flex Message JSON（可貼到 LINE Flex Message Simulator 或官方帳號）'); }
  catch(x){ const m=openModal(`<h2>Flex Message JSON</h2><div class="body"><textarea rows="16" style="width:100%;font-family:monospace;font-size:calc(12px*var(--fs))" readonly>${esc(j)}</textarea></div><div class="foot"><button class="btn pri" data-x>關閉</button></div>`); m.querySelector('[data-x]').onclick=()=>m.remove(); }
};
$('#mlLink').onclick=()=>{ if(!mc.published){ alertBox('請先到「網頁名片」勾選公開，別人才看得到連結內容。'); return; }
  const nm=mc.data.name||mc.data.ename||''; window.open('https://line.me/R/share?text='+encodeURIComponent(nm+' 的名片 '+mcShareUrl()),'_blank','noopener'); };
$('#mlShare').onclick=async()=>{
  if(!mc.published){ alertBox('請先到「網頁名片」勾選公開，LINE 名片才能分享。'); return; }
  if(!mcSettings.liff_id){ alertBox('系統還沒有設定 LINE 的 LIFF ID。'+(isAdmin()?'請到「名片方案管理」設定。':'請洽管理員設定。')+'\n目前可以先用「用 LINE 傳網頁名片連結」。'); return; }
  if(JSON.stringify(mlDraft)!==JSON.stringify(mc.line)) await busy($('#mlShare'),async()=>{ await mcSave({line:mlDraft}); });
  const u=MK.liffUrl(mcKitCard());
  if(isPhoneDevice()){ location.href=u; return; }
  const m=openModal(`<h2>在 LINE 分享名片</h2><div class="body pair-qr"><p>用手機相機或 LINE 掃描 QR code，會在 LINE 裡開啟分享畫面，選擇好友或群組就能送出 LINE 名片。</p>
    <div class="qr">${qrSvg(u)}</div><p class="muted"><input readonly value="${esc(u)}" onclick="this.select()"></p></div>
    <div class="foot"><a class="btn" href="${esc(u)}" target="_blank" rel="noopener">在這台電腦開啟</a><button class="btn pri" data-x>關閉</button></div>`,1);
  m.querySelector('[data-x]').onclick=()=>m.remove();
};

/* ============ 4. 網頁名片 ============ */
let mwDraft=null, mwPubDraft=false;
function mwRender(){
  const url=mcShareUrl();
  $('#mwLink').innerHTML=`<div class="mc-link"><span class="muted">網址</span><code>${esc(url)}</code><button type="button" class="btn sm" data-copy="${esc(url)}">複製</button>
    <span class="muted">瀏覽 ${mc.views||0} 次</span></div>${mc.blocked?'<div class="notice warn">管理員已停止公開你的網頁名片，請洽管理員。</div>':''}${mcApply&&mcApply.hold?MC_HOLD:''}`;
  $('#mwPub').checked=mwPubDraft;
  $('#mwTheme').innerHTML=mcThemeHtml(mwDraft.theme,'mw');
  $('#mwQr').checked=mwDraft.qr!==false;
  $('#mwShow').innerHTML=[...MK.FIELDS,...MK.IMGS].map(f=>{ const has=!!mc.data[f.k];
    return `<label class="${has?'':'muted'}" title="${has?'':'這個欄位還沒有填'}"><input type="checkbox" data-show="${f.k}" ${mwDraft.show[f.k]!==false?'checked':''}> ${esc(f.label)}</label>`; }).join('');
  $('#mwOpen').href=url;
  mwPreview();
}
function mwPreview(){
  const c=mcKitCard({...mc,web:mwDraft});
  $('#mwPrev').innerHTML=MK.renderWeb(c,{img:k=>mcImgUrl(k),qr:t=>qrSvg(t)});
}
$('#mwTheme').addEventListener('click',e=>{ const b=e.target.closest('[data-mwtheme]'); if(!b) return; mwDraft.theme=b.dataset.mwtheme; mwRender(); });
$('#mwQr').onchange=e=>{ mwDraft.qr=e.target.checked; mwPreview(); };
$('#mwPub').onchange=e=>{ mwPubDraft=e.target.checked; };
$('#mwShow').addEventListener('change',e=>{ const c=e.target.closest('[data-show]'); if(c){ mwDraft.show[c.dataset.show]=c.checked; mwPreview(); } });
$('#mwLink').addEventListener('click',e=>{ const c=e.target.closest('[data-copy]'); if(c) navigator.clipboard.writeText(c.dataset.copy).then(()=>toast('已複製連結'),()=>prompt('複製這個連結',c.dataset.copy)); });
$('#mwSave').onclick=e=>busy(e.target,async()=>{
  await mcSave({web:mwDraft,published:mwPubDraft});
  mwDraft=JSON.parse(JSON.stringify(mc.web)); mwPubDraft=mc.published; mwRender();
  toast(mc.published?'已儲存，網頁名片已公開':'已儲存（網頁名片未公開）');
});
$('#mwEdit').onclick=()=>switchTab('myedit');
$('#mwPrev').addEventListener('click',e=>{ const a=e.target.closest('a,button'); if(a){ e.preventDefault(); toast('這是預覽；按「開啟網頁名片」可以實際操作'); } });
$('#mwQrBtn').onclick=()=>{ const u=mcShareUrl();
  const m=openModal(`<h2>網頁名片 QR code</h2><div class="body pair-qr"><p>${mc.published?'讓對方用手機掃描，就能打開你的網頁名片。':'<b>網頁名片還沒有公開</b>，對方掃描後會看到「找不到」。'}</p><div class="qr">${qrSvg(u)}</div><p class="muted">${esc(u)}</p></div>
    <div class="foot"><button class="btn pri" data-x>關閉</button></div>`,1); m.querySelector('[data-x]').onclick=()=>m.remove(); };
document.addEventListener('click',e=>{ const g=e.target.closest('#tab-myline [data-go],#tab-myweb [data-go]'); if(g) switchTab(g.dataset.go); });

/* ============ 名片方案管理（管理員） ============ */
const PLAN_TXT=r=>r.paid?'付費':r.plan==='paid'?'付費（已到期）':'免費';
const mpLV=ListView($('#mpList'),{id:'mycards',title:'名片方案',sort:{k:'plan_req',dir:-1},empty:'還沒有人建立我的名片',cols:[
  {k:'display',label:'帳號姓名',val:r=>r.display||r.email},
  {k:'email',label:'Email',m:1},
  {k:'name',label:'名片姓名',m:1},
  {k:'slug',label:'連結名稱',nw:1,html:r=>`<a href="/share/${esc(r.slug)}" target="_blank" rel="noopener">${esc(r.slug)}</a>`},
  {k:'published',label:'公開',nw:1,val:r=>r.blocked?'已停止':r.published?'公開':'未公開'},
  {k:'plan',label:'方案',nw:1,val:PLAN_TXT,sort:r=>(r.paid?'2':r.plan?'1':'0')},
  {k:'paid_until',label:'到期日',nw:1,m:1,val:r=>r.plan==='paid'?(r.paid_until?new Date(r.paid_until).toLocaleDateString('zh-TW'):'不限期'):'',sort:r=>r.paid_until},
  {k:'plan_req',label:'申請付費',nw:1,val:r=>r.plan_req?fmtTime(r.plan_req):'',sort:r=>r.plan_req},
  {k:'views',label:'瀏覽次數',nw:1,m:1,sort:r=>String(r.views).padStart(9,'0')},
  {k:'updated_at',label:'最後修改',nw:1,m:1,hide:1,val:r=>fmtTime(r.updated_at),sort:r=>r.updated_at},
],actions:r=>`<button class="btn sm" data-mpplan="${esc(r.email)}">設定方案</button>`});
let mpRows=[];
async function mcPlanBadge(){
  try{ const r=await api('my-card/admin'); mpRows=r.cards; const n=mpRows.filter(x=>x.plan_req&&!x.paid).length; const b=$('#planBadge'); b.textContent=n; b.classList.toggle('hidden',!n); return r; }catch(e){ return null; }
}
async function mpRender(){
  const r=await mcPlanBadge(); if(!r) return;
  mcSettings=r.settings; $('#mpLiff').value=r.settings.liff_id||''; $('#mpNote').value=r.settings.pay_note||'';
  $('#mpEndpoint').textContent=location.origin+'/liff';
  mpLV.set(mpRows);
}
$('#mpSet').addEventListener('submit',e=>{ e.preventDefault(); $('#mpErr').textContent='';
  busy(e.target.querySelector('[type=submit]'),async()=>{ try{ const r=await api('my-card/admin/settings',{method:'PUT',body:{liff_id:$('#mpLiff').value.trim(),pay_note:$('#mpNote').value}}); mcSettings=r.settings; toast('已儲存設定'); }catch(x){ $('#mpErr').textContent=x.message; } }); });
$('#mpList').addEventListener('click',e=>{
  const b=e.target.closest('[data-mpplan]'); if(!b) return;
  const r=mpRows.find(x=>x.email===b.dataset.mpplan); if(!r) return;
  const d=r.paid_until?new Date(r.paid_until+8*3600e3).toISOString().slice(0,10):'';
  const m=openModal(`<h2>設定名片方案：${esc(r.display||r.email)}</h2><form class="body" data-f>
    ${r.plan_req&&!r.paid?`<div class="notice">對方於 ${esc(fmtTime(r.plan_req))} 申請付費方案。確認繳費後選「付費」。</div>`:''}
    <div class="field"><label>方案</label><div class="checks"><label><input type="radio" name="plan" value="" ${r.plan!=='paid'?'checked':''}> 免費（連結名稱由系統產生）</label><label><input type="radio" name="plan" value="paid" ${r.plan==='paid'?'checked':''}> 付費（可自訂連結名稱）</label></div></div>
    <div class="field"><label>付費到期日 <span class="muted">（留空＝不限期）</span></label><input type="date" name="until" value="${esc(d)}"></div>
    <div class="field"><label><input type="checkbox" name="blocked" ${r.blocked?'checked':''}> 停止公開這張網頁名片（例如內容不當）</label></div>
    <div class="err" data-err></div></form>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    const f=m.querySelector('[data-f]'), u=f.until.value?new Date(f.until.value+'T23:59:59+08:00').getTime():0;
    try{ await api('my-card/admin/'+encodeURIComponent(r.email),{method:'PUT',body:{plan:f.plan.value,paid_until:u,blocked:f.blocked.checked}}); m.remove(); toast('已儲存'); mpRender(); }
    catch(x){ m.querySelector('[data-err]').textContent=x.message; }
  });
});

/* ---------- 分頁切換 ---------- */
async function mcEnter(fn){
  try{ await mcLoad(!(curTab==='myedit'&&meDirty)); fn(); }
  catch(e){ alertBox('讀取我的名片失敗：'+e.message); }
}
TAB_HOOKS.myscan={enter(){ mcEnter(()=>{ if(!msSides.front&&!msSides.back) msReset(); else msRender(); }); }};
TAB_HOOKS.myedit={enter(){ if(meDirty&&mc){ meRenderSlug(); return; } mcEnter(meRender); }};
TAB_HOOKS.myline={enter(){ mcEnter(()=>{ mlDraft=JSON.parse(JSON.stringify(mc.line)); mlRender(); }); }};
TAB_HOOKS.myweb={enter(){ mcEnter(()=>{ mwDraft=JSON.parse(JSON.stringify(mc.web)); mwPubDraft=mc.published; mwRender(); }); }};
TAB_HOOKS.mycards={enter(){ mpRender(); }};
msRender();
