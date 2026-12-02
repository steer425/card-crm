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
    let cv=null, cropped=false; try{ if(window.ImgFix){ const r=ImgFix.autoCorrect(img); cv=r.canvas; cropped=r.cropped; } }catch(e){ cv=null; }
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
  function render(){
    for(const k of ['front','back']){
      const box=document.querySelector(`.ph-side[data-side=${k}] .ph-prev`), s=sides[k];
      box.innerHTML=s?`<img src="${s.url}" alt="">`:'<span>尚未拍攝</span>';
      document.querySelector(`.ph-side[data-side=${k}] .ph-shoot`).firstChild.textContent=s?`📷 重拍${k==='front'?'正面':'背面'}`:`📷 拍${k==='front'?'正面':'背面'}`;
    }
    $('#phSend').disabled=busy||!sides.front; $('#phReset').disabled=busy||(!sides.front&&!sides.back);
    $('#phSend').textContent=sides.front&&!sides.back?'只有正面，上傳':'上傳這張';
    $('#phCount').textContent=sent?`這次已傳 ${sent} 張 ✓`:'';
  }
  function prog(p,t){ const b=$('#phProg'); if(p===null){ b.classList.add('hidden'); return; } b.classList.remove('hidden'); b.firstElementChild.style.width=Math.round(p*100)+'%'; b.lastElementChild.textContent=t; }
  function clearSides(){ for(const k of ['front','back']){ if(sides[k]) URL.revokeObjectURL(sides[k].url); sides[k]=null; } }

  document.querySelectorAll('.ph-side input[type=file]').forEach(inp=>inp.addEventListener('change',async()=>{
    const f=inp.files&&inp.files[0]; inp.value=''; if(!f) return;
    const bad=checkUpload([f],['image']); if(bad){ msg(bad,'warn'); return; }
    const k=inp.closest('.ph-side').dataset.side;
    try{ msg('處理照片中…'); const p=await prepare(f); if(sides[k]) URL.revokeObjectURL(sides[k].url); sides[k]={...p,url:URL.createObjectURL(p.blob)}; msg(''); }
    catch(e){ msg(e.message,'warn'); }
    render();
  }));
  $('#phReset').onclick=()=>{ clearSides(); msg(''); render(); };
  $('#phSend').onclick=async()=>{
    if(busy||!sides.front) return; busy=true; render();
    try{
      prog(0.1,'上傳正面…'); const fr=await upSide(sides.front);
      let bk=''; if(sides.back){ prog(0.5,'上傳背面…'); bk=await upSide(sides.back); }
      prog(0.85,'存進批次…'); const r=await call('/items',{method:'POST',body:{front:fr,back:bk}});
      sent++; clearSides(); prog(null); msg(`第 ${r.item.seq} 張已傳到電腦 ✓ 可以拍下一張`,'ok');
      try{ navigator.vibrate&&navigator.vibrate(120); }catch(e){}
    }catch(e){ prog(null); if(e.status===401||e.status===403||e.status===404) fatal(e); else msg('上傳失敗：'+e.message+'（照片還在，可以再按一次上傳）','warn'); }
    busy=false; render();
  };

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
