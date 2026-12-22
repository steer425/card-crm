'use strict';
/* 公開網頁名片：讀取名片資料並顯示；加入聯絡人（vCard）、分享、傳到 LINE、QR code。 */
(function(){
  const K=MyCardKit, root=document.getElementById('wcRoot');
  const slug=(location.pathname.match(/^\/share\/([A-Za-z0-9-]+)/)||[])[1]||'';
  const qr=t=>{ const q=qrcode(0,'M'); q.addData(t); q.make(); return q.createSvgTag({cellSize:4,margin:2,scalable:true}); };
  const msg=t=>{ root.innerHTML=`<p class="wc-msg">${K.esc(t)}</p>`; };
  if(!slug){ msg('請使用完整的名片連結開啟（例如 /share/eb0d85c7）'); return; }
  fetch('/api/public/card/'+encodeURIComponent(slug.toLowerCase()),{cache:'no-store'}).then(async r=>{
    const j=await r.json().catch(()=>({}));
    // 公司已停用這張名片（例如人員離職）：明確顯示，提醒不要再用這張名片聯絡或交易（防詐騙）
    if(r.status===410&&j.disabled){ root.innerHTML=`<div class="wc-off"><div class="wc-off-i">⛔</div><h1>此名片已停用</h1><p>${K.esc(j.error||'')}</p></div>`; document.title='此名片已停用'; return; }
    // 公司否決申請：暫停瀏覽，只顯示「名片確認中」（v1.24.0）
    if(j.confirming){ root.innerHTML='<div class="wc-off wait"><div class="wc-off-i">⏳</div><h1>名片確認中</h1><p>這張名片暫停瀏覽，公司身分還沒有通過確認。</p></div>'; document.title='名片確認中'; return; }
    if(!r.ok){ msg(j.error||'找不到這張名片'); return; }
    const c=j.card;
    root.innerHTML=K.renderWeb(c,{qr});
    const d=c.data, nm=d.name||d.ename||'名片';
    document.title=[nm,d.title].filter(Boolean).join('｜')+(d.company?' - '+d.company:'');
    root.addEventListener('click',async e=>{
      const b=e.target.closest('[data-wc]'); if(!b) return;
      if(b.dataset.wc==='vcf'){
        const blob=new Blob([K.vcard(c)],{type:'text/vcard;charset=utf-8'}), a=document.createElement('a');
        a.href=URL.createObjectURL(blob); a.download=nm+'.vcf'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),5000);
      }
      if(b.dataset.wc==='share'){
        const url=K.shareUrl(c);
        if(navigator.share){ try{ await navigator.share({title:nm+' 的名片',url}); }catch(x){} return; }
        try{ await navigator.clipboard.writeText(url); b.textContent='已複製連結'; setTimeout(()=>b.textContent='分享名片',2000); }catch(x){ prompt('複製這個連結',url); }
      }
    });
  }).catch(()=>msg('網路連線失敗，請稍後再試'));
})();
