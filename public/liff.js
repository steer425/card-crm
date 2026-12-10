'use strict';
/* LINE 名片分享（LIFF）：取得公開的名片資料 → 產生 Flex Message → liff.shareTargetPicker 讓使用者選擇好友或群組傳送。
   需要：管理員在「名片方案管理」填入 LIFF ID；LINE Developers 的 LIFF 設定開啟 shareTargetPicker。 */
(async function(){
  const K=MyCardKit, $=s=>document.getElementById(s);
  const say=t=>{ $('lfMsg').textContent=t; $('lfMsg').hidden=!t; };
  const q=new URLSearchParams(location.search);
  let slug=q.get('slug')||'';
  // 從 liff.line.me 轉過來時，參數可能放在 liff.state
  if(!slug&&q.get('liff.state')){ try{ slug=new URLSearchParams(q.get('liff.state').replace(/^[^?]*\?/,'')).get('slug')||''; }catch(e){} }
  if(!slug){ say('連結不完整：缺少名片連結名稱'); return; }
  let c;
  try{ const r=await fetch('/api/public/card/'+encodeURIComponent(slug.toLowerCase()),{cache:'no-store'}); const j=await r.json(); if(!r.ok) throw new Error(j.error||'找不到這張名片'); c=j.card; }
  catch(e){ say(e.message||'網路連線失敗'); return; }
  const msgObj=K.flexMessage(c);
  $('lfPrev').innerHTML=K.renderFlex(msgObj.contents);
  $('lfWeb').href=K.shareUrl(c);
  if(!c.liff_id||!window.liff){ say('系統尚未設定 LINE（LIFF ID），目前只能分享網頁名片連結。'); $('lfBtns').hidden=false; $('lfShare').hidden=true; return; }
  try{ await liff.init({liffId:c.liff_id}); }
  catch(e){ say('LINE 初始化失敗：'+(e.message||e)); $('lfBtns').hidden=false; $('lfShare').hidden=true; return; }
  say(''); $('lfBtns').hidden=false;
  $('lfShare').onclick=async()=>{
    try{
      if(!liff.isLoggedIn()){ liff.login({redirectUri:location.href}); return; }
      if(!liff.isApiAvailable('shareTargetPicker')){ say('這個環境不能選擇傳送對象，請在手機的 LINE 裡開啟，或請管理員在 LINE Developers 開啟 shareTargetPicker。'); return; }
      const r=await liff.shareTargetPicker([msgObj],{isMultiple:true});
      if(r) { say('已傳送 ✅'); if(liff.isInClient()) setTimeout(()=>liff.closeWindow(),1200); }
    }catch(e){ say('傳送失敗：'+(e.message||e)); }
  };
})();
