'use strict';
/* 手機拍名片（配對頁）。權杖放在網址 # 後面，不會送到伺服器記錄；每次請求以 X-Pair 標頭帶上。 */
(function(){
  const $=s=>document.querySelector(s);
  const token=(location.hash.match(/[#&]t=([A-Za-z0-9_-]+)/)||[])[1]||'';
  const CARD_IMG=[1400,0.78];
  const sides={front:null,back:null};   // 每面：{blob（校正後）, thumb, orig（未裁切原圖，有裁切才有）, url}
  let sent=0, busy=false;

  async function call(path,opt={}){
    const headers={'X-CRM':'1','X-Pair':token};
    if(opt.body!==undefined) headers['Content-Type']='application/json';
    if(opt.raw) headers['Content-Type']=opt.raw.type;
    let r;
    try{ r=await fetch('/api/pair'+path,{method:opt.method||'GET',headers,body:opt.raw||(opt.body!==undefined?JSON.stringify(opt.body):undefined),cache:'no-store',credentials:'omit'}); }
    catch(e){ throw new Error('網路連線失敗，請檢查手機網路後再試'); }
    const d=await r.json().catch(()=>({error:'伺服器回應異常（'+r.status+'）'}));
    if(!r.ok) throw Object.assign(new Error(d.error||('錯誤 '+r.status)),{status:r.status});
    return d;
  }
  function msg(t,kind){ const m=$('#phMsg'); m.textContent=t; m.className='notice'+(kind?' '+kind:''); m.classList.toggle('hidden',!t); }
  function fatal(e){ msg(e.message,'warn'); $('#phWork').classList.add('hidden'); }

  function loadImg(file){
    return new Promise((ok,no)=>{ const img=new Image(); img.onload=()=>{ URL.revokeObjectURL(img.src); ok(img); };
      img.onerror=()=>{ URL.revokeObjectURL(img.src); no(new Error('無法讀取這張照片')); }; img.src=URL.createObjectURL(file); });
  }
  async function compress(src,maxSide,quality){
    const w0=src.width, h0=src.height; let side=maxSide, q=quality;
    for(let i=0;i<8;i++){
      const sc=Math.min(1,side/Math.max(w0,h0)), c=document.createElement('canvas'); c.width=Math.round(w0*sc); c.height=Math.round(h0*sc);
      const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(src,0,0,c.width,c.height);
      const b=await new Promise(r=>c.toBlob(r,'image/jpeg',q));
      if(b&&b.size<=1400000) return b;
      if(q>0.55) q-=0.12; else side=Math.round(side*0.75);
    }
    throw new Error('照片無法壓縮到 1.4MB 以下');
  }
  // 與電腦版相同：找出名片範圍、轉正、裁成名片大小、調亮度後壓縮；另做縮圖，有裁切時保留原圖
  async function prepare(file){
    const img=await loadImg(file);
    let cv=null, cropped=false; try{ if(window.ImgFix){ const r=await ImgFix.process(img); cv=r.canvas; cropped=r.cropped||!!r.deg; } }catch(e){ cv=null; }
    if(!cv){ cv=document.createElement('canvas'); cv.width=img.naturalWidth; cv.height=img.naturalHeight; cv.getContext('2d').drawImage(img,0,0); }
    const blob=await compress(cv,...CARD_IMG), thumb=await compress(cv,480,0.7);
    let orig=null; if(cropped){ const oc=document.createElement('canvas'); oc.width=img.naturalWidth; oc.height=img.naturalHeight; oc.getContext('2d').drawImage(img,0,0); orig=await compress(oc,2000,0.8); }
    return {blob,thumb,orig};
  }
  async function upSide(s){
    let oid=''; if(s.orig){ try{ oid=(await call('/images?kind=orig',{method:'POST',raw:s.orig})).id; }catch(e){} }
    const r=await call('/images'+(oid?'?orig='+encodeURIComponent(oid):''),{method:'POST',raw:s.blob});
    try{ await call('/images/'+encodeURIComponent(r.id)+'/thumb',{method:'PUT',raw:s.thumb}); }catch(e){}
    return r.id;
  }
  // 步驟：front 拍正面 → back 拍背面（可略過）→ done 確認後一次上傳。pending＝剛拍好、等使用者確認的那一張
  let step='front', pending=null;
  const NAME={front:'正面',back:'背面'};
  function render(){
    document.querySelectorAll('#phSteps li').forEach(li=>{ const st=li.dataset.st, order=['front','back','done'];
      li.className=st===step?'on':order.indexOf(st)<order.indexOf(step)?'ok':''; });
    const prev=$('#phPrev'), both=$('#phBoth'), btns=$('#phBtns');
    const img=u=>u?`<img src="${u}" alt="">`:'<span>尚未拍攝</span>';
    if(step==='done'){
      $('#phQ').textContent='步驟 3／3：確認正面與背面，一次上傳';
      prev.classList.add('hidden'); both.classList.remove('hidden');
      both.innerHTML=['front','back'].map(k=>`<figure><figcaption>${NAME[k]}</figcaption><div class="ph-prev">${sides[k]?img(sides[k].url):'<span>沒有背面</span>'}</div>
        <button class="btn" data-redo="${k}">重拍${NAME[k]}</button></figure>`).join('');
      btns.innerHTML=`<button class="btn pri big" data-send ${busy?'disabled':''}>⬆ 上傳正面與背面</button>`;
    } else {
      prev.classList.remove('hidden'); both.classList.add('hidden');
      const n=step==='front'?1:2, s=pending||sides[step];
      $('#phQ').textContent=pending?`步驟 ${n}／3：系統已自動裁切${NAME[step]}，這張可以嗎？`:`步驟 ${n}／3：請拍名片${NAME[step]}`+(step==='back'?'（沒有背面可略過）':'');
      prev.innerHTML=img(s&&s.url);
      btns.innerHTML=pending?`<button class="btn big" data-shoot>↺ 重拍</button><button class="btn pri big" data-ok>✓ 使用這張</button>`
        :`<button class="btn pri big" data-shoot>📷 拍${NAME[step]}</button>${step==='back'?'<button class="btn big" data-skip>沒有背面，略過</button>':''}`;
    }
    $('#phCount').textContent=sent?`這次已傳 ${sent} 張 ✓`:'';
  }
  function prog(p,t){ const b=$('#phProg'); if(p===null){ b.classList.add('hidden'); return; } b.classList.remove('hidden'); b.firstElementChild.style.width=Math.round(p*100)+'%'; b.lastElementChild.textContent=t; }
  function clearSides(){ for(const k of ['front','back']){ if(sides[k]) URL.revokeObjectURL(sides[k].url); sides[k]=null; } if(pending){ URL.revokeObjectURL(pending.url); pending=null; } }
  let redo='';   // 從確認畫面回去重拍某一面：拍好後直接回到確認畫面
  $('#phFile').addEventListener('change',async()=>{
    const inp=$('#phFile'), f=inp.files&&inp.files[0]; inp.value=''; if(!f) return;
    const bad=checkUpload([f],['image']); if(bad){ msg(bad,'warn'); return; }
    try{ msg('自動裁切、轉正中…'); const p=await prepare(f); if(pending) URL.revokeObjectURL(pending.url); pending={...p,url:URL.createObjectURL(p.blob)}; msg(''); }
    catch(e){ msg(e.message,'warn'); }
    render();
  });
  $('#phBtns').addEventListener('click',async e=>{
    const b=e.target.closest('button'); if(!b||busy) return;
    if(b.dataset.shoot!==undefined){ $('#phFile').click(); return; }
    if(b.dataset.ok!==undefined&&pending){
      if(sides[step]) URL.revokeObjectURL(sides[step].url);
      sides[step]=pending; pending=null;
      step=redo||step==='back'?'done':'back'; redo=''; render(); return;
    }
    if(b.dataset.skip!==undefined){ if(sides.back) URL.revokeObjectURL(sides.back.url); sides.back=null; step='done'; redo=''; render(); return; }
    if(b.dataset.send!==undefined) return send();
  });
  $('#phBoth').addEventListener('click',e=>{ const b=e.target.closest('[data-redo]'); if(!b||busy) return; step=b.dataset.redo; redo='done'; pending=null; render(); $('#phFile').click(); });
  async function send(){
    if(busy||!sides.front) return; busy=true; render();
    try{
      prog(0.1,'上傳正面…'); const fr=await upSide(sides.front);
      let bk=''; if(sides.back){ prog(0.5,'上傳背面…'); bk=await upSide(sides.back); }
      prog(0.85,'傳到電腦…'); const r=await call('/items',{method:'POST',body:{front:fr,back:bk}});
      sent++; clearSides(); step='front'; prog(null); msg(`第 ${r.item.seq} 張已傳到電腦 ✓ 可以拍下一張`,'ok');
      try{ navigator.vibrate&&navigator.vibrate(120); }catch(e){}
    }catch(e){ prog(null); if(e.status===401||e.status===403||e.status===404) fatal(e); else msg('上傳失敗：'+e.message+'（照片還在，可以再按一次上傳）','warn'); }
    busy=false; render();
  }

  (async()=>{
    if(!token){ fatal(new Error('連結不完整，請用手機重新掃描電腦上的 QR code。')); return; }
    try{
      const r=await call('');
      $('#phBatch').textContent=r.batch_id; $('#phBy').textContent='　由 '+r.by+' 開啟';
      msg(''); $('#phWork').classList.remove('hidden'); render();
      // 定時回報「手機仍在線上」，電腦端才看得到連線狀態
      setInterval(()=>{ if(!document.hidden) call('').catch(e=>{ if(e.status===401||e.status===403||e.status===404) fatal(e); }); },20000);
    }catch(e){ fatal(e); }
  })();
})();
