'use strict';
/* Google／LINE 登入（v1.26.0，rules.md §19）：登入頁按鈕、第一次使用（綁定既有帳號或申請）、我的帳號的綁定、管理員設定說明 */
const OA_NAMES={google:'Google',line:'LINE'};
const OA_ICON={
  google:'<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9c-.6 3-2.2 5.5-4.8 7.2l7.7 6C44.4 38 47 31.8 47 24.6z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.5-.8-3-.8-4.6s.3-3.1.8-4.6l-8-6.2C1 16.5 0 20.1 0 24s1 7.500 2.600 10.800l7.900-6.200z"/><path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.700-6c-2.200 1.500-4.900 2.300-8.200 2.300-6.300 0-11.600-4.200-13.500-9.900l-7.900 6.200C6.500 42.600 14.600 48 24 48z"/></svg>',
  line:'<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#fff" d="M12 2.500C6.200 2.500 1.500 6.300 1.500 11c0 4.200 3.700 7.700 8.800 8.400.3.100.8.200.9.500.1.300.1.700 0 1l-.2 1c0 .3-.2 1.200 1 .6 1.300-.5 6.800-4 9.300-6.900 1.700-1.800 2.500-3.700 2.500-4.600 0-4.700-5.300-8.500-11.800-8.500z"/><path fill="#06C755" d="M6 8.800v4.400h2.500v-.9H7V8.800zM9.200 8.800h1v4.400h-1zM11.200 8.800v4.400h1v-2.700l2 2.700h.9V8.800h-1v2.700l-2-2.700zM16 8.800v4.400h2.600v-.9H17v-.9h1.600v-.9H17v-.8h1.600v-.9z"/></svg>'};
const OA_MSG={
  denied:'已取消登入。',
  expired:'登入已逾時，或回到了不同的瀏覽器，請在同一個瀏覽器再按一次登入。',
  fail:'無法向 Google／LINE 確認您的身分，請稍後再試。如果一直這樣，請通知管理員檢查第三方登入的設定。',
  off:'系統尚未設定這種登入方式，請用帳號密碼登入。',
  taken:'這個 Google／LINE 帳號已經綁定其他帳號。',
  pending:'您的帳號申請還在等管理員審核，核准後就能登入。',
  rejected:'您的帳號申請未通過，如有疑問請洽管理員。',
  disabled:'您的帳號已被停用，請洽管理員。'};
let oaTicket=null;   // 已通過 Google／LINE 驗證、還沒有帳號的資料

// 從 Google／LINE 回來時，結果放在網址 #oauth=xxx；讀完立刻清掉
const oaTake=()=>{ const m=location.hash.match(/^#oauth=([a-z]+)$/); if(!m) return ''; history.replaceState(null,'',location.pathname); return m[1]; };
const oaProviders=async()=>(await api('oauth',{noExpire:1})).providers;
const oaBtn=(p,text)=>`<button type="button" class="btn oa-btn oa-${p}" data-oa-go="${p}">${OA_ICON[p]}<span>${text}</span></button>`;
async function oaStart(p,extra){
  // Google 不允許在 LINE 內建的瀏覽器登入，改用手機的瀏覽器開啟
  if(p==='google'&&/\bLine\//i.test(navigator.userAgent)){ location.href='/?openExternalBrowser=1'; return; }
  const r=await api(`oauth/${p}/start`,{method:'POST',noExpire:1,body:extra||{}});
  location.href=r.url;
}
async function oaLoginButtons(){
  const box=$('#lgOauth');
  try{
    const l=(await oaProviders()).filter(p=>p.ready);
    box.innerHTML=l.length?`<div class="oa-or"><span>或</span></div>${l.map(p=>oaBtn(p.id,p.id==='google'?'使用 Google 帳號登入':'使用 LINE 登入')).join('')}`:'';
    box.classList.toggle('hidden',!l.length);
  }catch(e){ box.classList.add('hidden'); }   // 讀不到時只顯示帳號密碼登入
}
$('#lgOauth').addEventListener('click',async e=>{
  const b=e.target.closest('[data-oa-go]'); if(!b||b.disabled) return; b.disabled=true; $('#lgErr').textContent='';
  try{ await oaStart(b.dataset.oaGo); }catch(err){ $('#lgErr').textContent=err.message; }
  finally{ setTimeout(()=>{ b.disabled=false; },1500); }
});

/* 第一次用 Google／LINE 登入：綁定既有帳號，或申請新帳號 */
async function showOauthNew(){
  try{ oaTicket=await api('oauth/ticket',{noExpire:1}); }catch(e){ showLogin(e.message); return; }
  const t=oaTicket;
  show('#oauthView'); $('#oaErr').textContent=''; $('#oaPass').value='';
  $('#oaWho').innerHTML=`已確認您的 ${esc(t.provider_name)} 帳號：<b>${esc(t.name||t.email||'（沒有名稱）')}</b>${t.email&&t.name?`（${esc(t.email)}）`:''}`;
  $('#oaHint').textContent=t.exists?`這個 Email 已經有帳號。請輸入原本的帳號密碼完成綁定，之後就能直接用 ${t.provider_name} 登入。`:`如果您已經有名片 CRM 帳號，請輸入帳號密碼完成綁定，之後就能直接用 ${t.provider_name} 登入。`;
  $('#oaNew').classList.toggle('hidden',t.exists); $('#oaForgot').classList.toggle('hidden',!t.exists);
  if(t.exists) $('#oaUser').value=t.email;
}
$('#oauthForm').addEventListener('submit',async e=>{
  e.preventDefault(); const b=$('#oaSubmit'); if(b.disabled) return; b.disabled=true; $('#oaErr').textContent='';
  try{ await api('oauth/ticket',{method:'POST',noExpire:1,body:{username:$('#oaUser').value.trim(),password:$('#oaPass').value}});
    const n=oaTicket.provider_name; oaTicket=null; $('#oauthForm').reset(); await boot(); toast(`已綁定 ${n}，下次可以直接用 ${n} 登入`); }
  catch(err){ if(err.status===410) showLogin(err.message); else{ $('#oaErr').textContent=err.message; $('#oaPass').select(); } }
  finally{ b.disabled=false; }
});
$('#oaBack').onclick=e=>{ e.preventDefault(); oaTicket=null; showLogin(); };
$('#oaApply').onclick=()=>showRegister(oaTicket);

/* 我的帳號：登入方式 */
async function oaAccount(box,close){
  let ps; try{ ps=await oaProviders(); }catch(e){ box.textContent=e.message; return; }
  const mine=Object.fromEntries((me.logins||[]).map(l=>[l.provider,l]));
  const rows=ps.filter(p=>p.ready||mine[p.id]);
  if(!rows.length){ box.closest('.field').remove(); return; }
  box.innerHTML=rows.map(p=>{ const l=mine[p.id]; return `<div class="oa-row"><span class="oa-ic oa-${p.id}">${OA_ICON[p.id]}</span><span class="oa-t"><b>${esc(p.name)}</b> ${l?`<span class="muted">已綁定${l.name||l.ext_email?'：'+esc(l.name||l.ext_email):''}</span>`:'<span class="muted">未綁定</span>'}</span>
    <button type="button" class="btn sm" data-oa-${l?'un':''}link="${p.id}">${l?'解除綁定':'綁定'}</button></div>`; }).join('');
  box.onclick=e=>{
    const b=e.target.closest('button'); if(!b) return; const un=b.dataset.oaUnlink, p=un||b.dataset.oaLink; if(!p) return;
    const run=async current=>{
      if(!un){ await oaStart(p,{link:true,current}); return; }
      me.logins=(await api('me/unlink',{method:'POST',body:{provider:p,current}})).logins; toast(`已解除 ${OA_NAMES[p]} 綁定`); oaAccount(box,close);
    };
    if(!me.has_password&&!un){ busy(b,()=>run('')); return; }
    const m=openModal(`<h2>${un?'解除':'綁定'} ${OA_NAMES[p]}</h2><div class="body"><p style="margin-top:0">${un?`解除後就不能再用這個 ${OA_NAMES[p]} 帳號登入。`:`接著會到 ${OA_NAMES[p]} 確認身分，完成後就能用 ${OA_NAMES[p]} 登入這個帳號。`}</p>
      ${me.has_password?'<div class="field"><label for="oaCur">目前的密碼</label><input type="password" id="oaCur" autocomplete="current-password" maxlength="100"></div>':''}<div class="err"></div></div>
      <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${un?'解除綁定':'前往 '+OA_NAMES[p]}</button></div>`,1);
    m.querySelector('[data-n]').onclick=()=>m.remove();
    m.querySelector('[data-y]').onclick=async()=>{ const y=m.querySelector('[data-y]'); y.disabled=true;
      try{ await run(me.has_password?m.querySelector('#oaCur').value:''); if(un) m.remove(); }catch(err){ m.querySelector('.err').textContent=err.message; } y.disabled=false; };
  };
}

/* 帳號管理：Google／LINE 登入設定狀態與回呼網址（系統管理員） */
$('#oaSetup').addEventListener('toggle',async()=>{
  if(!$('#oaSetup').open) return; const box=$('#oaSetupBox');
  try{
    const K={google:['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','Google Cloud Console 的「OAuth 用戶端」→ 已授權的重新導向 URI'],line:['LINE_CHANNEL_ID','LINE_CHANNEL_SECRET','LINE Developers 的 LINE Login channel → LINE Login 分頁 → Callback URL']};
    box.innerHTML=(await oaProviders()).map(p=>`<p><b>${esc(p.name)}</b>：${p.ready?'<span class="st-approved">已設定</span>':'<span class="st-pending">尚未設定</span>（登入頁不會顯示按鈕）'}<br>
      <span class="muted">回呼網址，填到 ${K[p.id][2]}：</span><br><code>${esc(p.callback)}</code> <button type="button" class="btn sm" data-oacopy="${esc(p.callback)}">複製</button><br>
      <span class="muted">金鑰存到 Cloudflare Worker「設定 → 變數和祕密」，類型選「祕密」，名稱：</span><code>${K[p.id][0]}</code>、<code>${K[p.id][1]}</code></p>`).join('');
  }catch(e){ box.textContent=e.message; }
});
$('#oaSetupBox').addEventListener('click',e=>{ const b=e.target.closest('[data-oacopy]'); if(b) navigator.clipboard?.writeText(b.dataset.oacopy).then(()=>toast('已複製'),()=>toast('無法複製，請手動選取')); });
