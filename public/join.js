'use strict';
/* 加入企業頁（v1.21.0，rules.md §14）：掃描企業 QR code 開啟。 */
(async function(){
  const $=s=>document.getElementById(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const q=new URLSearchParams(location.search), c=(q.get('c')||'').trim().toLowerCase(), k=(q.get('k')||'').trim();
  const say=(t,cls)=>{ const m=$('jnMsg'); m.className=cls||'notice'; m.innerHTML=t; };
  const btns=h=>{ $('jnBtns').innerHTML=h; $('jnBtns').classList.toggle('hidden',!h); };
  const headers=()=>{ const h={'X-CRM':'1','Content-Type':'application/json'}; try{ const d=localStorage.getItem('crm_dev_email'); if(d) h['X-Dev-Email']=d; }catch(e){} return h; };
  if(!c||!k){ say('連結不完整，請重新掃描公司提供的 QR code。','notice warn'); return; }
  let org;
  try{ const r=await fetch('/api/public/org/'+encodeURIComponent(c)+'?k='+encodeURIComponent(k),{cache:'no-store'}); const j=await r.json(); if(!r.ok) throw new Error(j.error||'找不到這家企業'); org=j.org; }
  catch(e){ say(esc(e.message||'網路連線失敗'),'notice warn'); return; }
  $('jnOrg').innerHTML=`<div class="join-org">${org.logo?`<img src="${esc(org.logo)}" alt="">`:'<div class="join-nologo">🏛️</div>'}<h1>${esc(org.name)}</h1>${org.en?`<div class="muted">${esc(org.en)}</div>`:''}<div class="muted">企業代碼 ${esc(org.code)}</div></div>`;
  document.title='加入 '+org.name;
  if(!org.join_open){ say('這家企業目前暫停用 QR code 加入，請洽公司名片管理員。','notice warn'); return; }
  const remember=()=>{ try{ localStorage.setItem('crm_join',JSON.stringify({c,k,name:org.name,at:Date.now()})); }catch(e){} };
  let me=null;
  try{ const r=await fetch('/api/me',{headers:headers(),cache:'no-store',credentials:'same-origin'}); if(r.ok) me=await r.json(); }catch(e){}
  if(!me||!me.user){
    remember();
    say(`要加入「${esc(org.name)}」，請先登入名片 CRM。還沒有帳號的話，按「申請帳號並加入」，申請送出時會一併加入企業（帳號仍要系統管理員核准）。`);
    btns(`<a class="btn pri" href="/">登入後加入</a><a class="btn" href="/#register">申請帳號並加入</a>`);
    return;
  }
  say(`你目前登入的是 <b>${esc(me.user.display||me.email)}</b>。按「加入」就會成為「${esc(org.name)}」的人員。`);
  btns('<button class="btn pri" id="jnGo">加入</button>');
  $('jnGo').onclick=async()=>{
    $('jnGo').disabled=true;
    try{
      const r=await fetch('/api/org/join',{method:'POST',headers:headers(),credentials:'same-origin',body:JSON.stringify({code:c,key:k})}); const j=await r.json();
      if(!r.ok) throw new Error(j.error||'加入失敗');
      try{ localStorage.removeItem('crm_join'); }catch(e){}
      say(j.already?`你已經是「${esc(org.name)}」的人員。`:`✅ 已加入「${esc(org.name)}」！到「我的名片 → 編輯名片」可以把名片送公司審查，取得公司認證標章。`,'ok-box');
      btns(me.user.status==='approved'?'<a class="btn pri" href="/#myedit">開啟名片 CRM</a>':'');
    }catch(e){ say(esc(e.message),'notice warn'); $('jnGo').disabled=false; }
  };
})();
