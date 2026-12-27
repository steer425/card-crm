'use strict';
/* 名片 CRM 雲端版前端：資料一律經 /api 讀寫 D1，所有人共用同一份。 */

/* ---------- 欄位定義 ---------- */
const FIELDS = [
  {k:'id',      label:'名片編號'},
  {k:'cat',     label:'分類'},
  {k:'company', label:'中文公司/機構', span:2},
  {k:'abbr',    label:'英文縮稱'},
  {k:'name',    label:'中文姓名'},
  {k:'ename',   label:'英文名'},
  {k:'title',   label:'職稱'},
  {k:'dept',    label:'部門'},
  {k:'tel',     label:'公司電話'},
  {k:'mobile',  label:'手機'},
  {k:'line',    label:'Line'},
  {k:'email',   label:'Email', span:2},
  {k:'addr',    label:'地址', span:3},
  {k:'app',     label:'應用'},
  {k:'coop',    label:'合作項目', span:2},
  {k:'source',  label:'認識來源'},
  {k:'created', label:'建檔日期 (yyyymmdd)'},
  {k:'note',    label:'備註', span:3, area:1},
];
const ROLE_FIELDS = [
  {k:'r_dm',label:'決策主管'},{k:'r_pro',label:'專業人員'},{k:'r_sales',label:'業務窗口'},
  {k:'r_admin',label:'行政窗口'},{k:'r_fin',label:'財務窗口'}];
const CSV_HEAD_TAGS = '標籤';
const CSV_HEAD = ['名片編號','分類','中文公司/機構','英文縮稱','中文姓名','英文名','職稱','部門','公司電話','手機','Line','Email','地址','應用','合作項目','決策\n主管','專業\n人員','業務\n窗口','行政\n窗口','財務\n窗口','認識來源','建檔日期\nyyyymmdd','備註',CSV_HEAD_TAGS];
const CSV_KEYS = ['id','cat','company','abbr','name','ename','title','dept','tel','mobile','line','email','addr','app','coop','r_dm','r_pro','r_sales','r_admin','r_fin','source','created','note','tags'];
// 欄位標題的其他寫法（v1.15.0）：使用者自己整理的 Excel 常用不同的標題，例如「公司名稱/機構」「姓名」「LINE ID」「公司地址」。
// 比對前先統一：全形半形、大小寫、空白、換行、斜線與標點都不計。新增常見寫法時加在這裡（rules.md §6）。
const CSV_ALIASES = {
  id:['名片編號','編號','卡號','名片號碼','id','no'], cat:['分類','類別','類型'],
  company:['中文公司/機構','公司名稱/機構','公司名稱','公司/機構','中文公司','中文公司名稱','公司','機構','單位','服務單位','company'],
  abbr:['英文縮稱','公司英文簡稱','英文簡稱','公司英文名稱','英文公司名稱','公司英文','公司簡稱','簡稱'],
  name:['中文姓名','姓名','名字','中文名','name'], ename:['英文名','英文姓名','英文名字','englishname'],
  title:['職稱','職位','職務','title'], dept:['部門','單位部門','department'],
  tel:['公司電話','電話','市話','辦公室電話','tel','phone'], mobile:['手機','行動電話','手機號碼','mobile','cell'],
  line:['Line','LINE ID','Line帳號','LINEID'], email:['Email','E-mail','電子郵件','電子信箱','信箱','mail'],
  addr:['地址','公司地址','通訊地址','address'], app:['應用'], coop:['合作項目'],
  r_dm:['決策主管'], r_pro:['專業人員'], r_sales:['業務窗口'], r_admin:['行政窗口'], r_fin:['財務窗口'],
  source:['認識來源','來源'], created:['建檔日期yyyymmdd','建檔日期','建立日期'], note:['備註','說明'], tags:['標籤'],
};
const csvHeadNorm=h=>String(h??'').normalize('NFKC').toLowerCase().replace(/[\s/／\\_\-.,，、:：()（）\[\]【】]/g,'');
const CSV_ALIAS_MAP=new Map(); CSV_KEYS.forEach((k,i)=>[CSV_HEAD[i],...(CSV_ALIASES[k]||[])].forEach(h=>{ const n=csvHeadNorm(h); if(!CSV_ALIAS_MAP.has(n)) CSV_ALIAS_MAP.set(n,k); }));
// 依標題列找出每個系統欄位在第幾欄。回傳 {idx:每個 CSV_KEYS 的欄位位置（-1＝沒有）, unknown:[{i,h}] 不認得的標題, keyOf:(第 i 欄→系統欄位)}
function csvHeaderMap(head){
  const idx=CSV_KEYS.map(()=>-1), unknown=[], keyOf=[];
  head.forEach((h,i)=>{ const n=csvHeadNorm(h); if(!n) return; const k=CSV_ALIAS_MAP.get(n);
    if(k&&idx[CSV_KEYS.indexOf(k)]<0){ idx[CSV_KEYS.indexOf(k)]=i; keyOf[i]=k; } else unknown.push({i,h:String(h).trim()}); });
  return {idx,unknown,keyOf};
}
// 有不認得的標題時，讓使用者選要對應到哪個欄位（或忽略）；回傳更新後的 idx，取消回傳 null
function csvMapDialog(map,sample){
  return new Promise(res=>{
    const opts=k=>'<option value="">（忽略這一欄）</option>'+CSV_KEYS.map((x,i)=>`<option value="${x}" ${x===k?'selected':''} ${map.idx[i]>=0&&x!==k?'disabled':''}>${esc(CSV_HEAD[i].replace(/\n/g,''))}</option>`).join('');
    const m=openModal(`<h2>有些欄位標題系統不認得</h2><div class="body">
      <p>下面這些欄位的標題和系統的欄位名稱不同，請選擇要對應到哪個欄位；選「忽略」的資料不會匯入。</p>
      <div class="tbl-wrap"><table><thead><tr><th class="nosort">檔案裡的標題</th><th class="nosort">第一筆資料</th><th class="nosort">對應到</th></tr></thead><tbody>
      ${map.unknown.map(u=>`<tr><td><b>${esc(u.h)}</b></td><td class="muted">${esc(String(sample&&sample[u.i]||'').slice(0,40))}</td><td><select data-col="${u.i}">${opts('')}</select></td></tr>`).join('')}
      </tbody></table></div>
      <p class="muted">已自動對應：${map.idx.map((c,i)=>c>=0?esc(CSV_HEAD[i].replace(/\n/g,'')):'').filter(Boolean).join('、')||'（無）'}</p></div>
      <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>確定</button></div>`);
    m.querySelector('[data-n]').onclick=()=>{ m.remove(); res(null); };
    m.querySelector('[data-y]').onclick=()=>{ const idx=[...map.idx];
      for(const s of m.querySelectorAll('select[data-col]')) if(s.value){ const j=CSV_KEYS.indexOf(s.value); if(idx[j]>=0&&idx[j]!==+s.dataset.col){ alertBox(`「${CSV_HEAD[j].replace(/\n/g,'')}」選了兩次，請改一個`); return; } idx[j]=+s.dataset.col; }
      m.remove(); res(idx); };
  });
}
// 客戶名片清單的欄位：與名片資料欄位一致（同「名片資料管理」），另有名片縮圖、標籤、角色、最後修改。
// hide:1＝預設不顯示，使用者可在清單的「欄位」勾選顯示（每台電腦各自保存）
const LIST_COLS = [
  {k:'_thumb',label:'名片',nosort:1,noexp:1,w:96},
  {k:'id',label:'名片編號',nw:1,lock:1},{k:'cat',label:'分類',nw:1},{k:'company',label:'中文公司/機構'},{k:'abbr',label:'英文縮稱',hide:1},
  {k:'name',label:'中文姓名',nw:1},{k:'ename',label:'英文名',m:1},{k:'title',label:'職稱',m:1},{k:'dept',label:'部門',m:1},
  {k:'tel',label:'公司電話',m:1,nw:1},{k:'mobile',label:'手機',m:1,nw:1},{k:'line',label:'Line',m:1,hide:1},{k:'email',label:'Email',m:1},
  {k:'addr',label:'地址',m:1,hide:1},{k:'app',label:'應用',m:1,hide:1},{k:'coop',label:'合作項目',m:1,hide:1},
  {k:'_roles',label:'角色',m:1,hide:1},{k:'source',label:'認識來源',m:1,hide:1},{k:'tags',label:'標籤',m:1},
  {k:'created',label:'建檔日期',m:1,nw:1},{k:'note',label:'備註',m:1,hide:1},
  {k:'_img',label:'圖片／照片',nw:1,m:1,hide:1},{k:'_v',label:'最後修改',m:1,nw:1,hide:1},{k:'_by',label:'修改人',m:1,hide:1},
  {k:'_org',label:'所屬企業',m:1,hide:1},{k:'owner',label:'負責人',m:1,nw:1}];
const ROLE_NAMES = {admin:'管理員', editor:'編輯者', viewer:'檢視者'};
const STATUS_NAMES = {pending:'待審核', approved:'已核准', rejected:'已拒絕', disabled:'已停用'};
const ACTION_NAMES = {card_create:'新增名片',card_update:'修改名片',card_delete:'刪除名片',card_import:'匯入名片',
  user_apply:'申請帳號',user_approve:'核准帳號',user_reject:'拒絕申請',user_disable:'停用帳號',user_reset:'改回待審',user_update:'修改帳號',
  user_delete:'刪除帳號',user_add:'加入帳號',user_bootstrap_admin:'初始管理員',backup_create:'手動備份',backup_download:'下載備份',backup_restore:'還原備份',db_wipe:'清空資料庫',ai_settings:'AI 設定',
  card_image:'更換名片圖片/照片',card_tags:'批次標籤',tag_rename:'標籤改名/合併',tag_delete:'刪除標籤',tag_create:'新增標籤',tag_update:'修改標籤說明',card_merge:'合併名片',scan_batch_create:'建立掃描批號',scan_item_discard:'捨棄暫存名片',
  login:'登入',login_fail:'登入失敗',password_change:'設定/修改密碼',password_reset:'重設密碼',scan_batch_rename:'修改批號',
  scan_batch_clear:'清空暫存批次',company_update:'修改公司聯絡狀態',status_create:'新增聯絡狀態',status_update:'修改聯絡狀態',status_delete:'刪除聯絡狀態',
  mycard_create:'建立我的名片',mycard_update:'修改我的名片',mycard_slug:'變更名片連結名稱',mycard_plan_req:'申請名片付費方案',mycard_plan:'設定名片方案',mycard_settings:'名片設定（LIFF／收費說明）',
  org_seed_fmh:'建立 fmh 並加入現有帳號',org_create:'新增企業',org_update:'修改企業資料',org_delete:'刪除企業',org_key:'重新產生企業 QR code',org_logo:'更換企業 logo',
  org_join:'加入企業',org_unit_create:'新增分公司／部門',org_unit_update:'修改分公司／部門',org_unit_delete:'刪除分公司／部門',org_unit_restore:'還原分公司／部門',
  org_status_create:'新增人員狀態',org_status_update:'修改人員狀態',org_status_delete:'刪除人員狀態',org_status_restore:'還原人員狀態',
  org_group_create:'新增分享群組',org_group_update:'修改分享群組',org_group_delete:'刪除分享群組',org_group_restore:'還原分享群組',
  org_member_add:'加入企業人員',org_member_update:'修改企業人員',org_member_remove:'移除企業人員',org_member_restore:'還原企業人員',org_share:'名片分享設定',
  org_review_request:'名片送公司審查',org_review_approve:'核准名片（公司認證）',org_review_reject:'退回名片',org_review_revoke:'撤銷公司認證',
  card_owner:'指定負責人',card_transfer:'轉出名片到別家企業',org_editors:'設定客戶名片維護人員',org_seed_scope:'客戶資料歸 fmh（v1.22.0）',
  oauth_link:'綁定 Google／LINE 登入',oauth_unlink:'解除 Google／LINE 綁定',password_forgot:'申請忘記密碼',password_forgot_dismiss:'忘記密碼申請不處理',org_apply:'送出公司申請',org_apply_cancel:'取消公司申請',
  org_move:'批次更改公司',org_apply_approve:'確認公司申請',org_apply_reject:'否決公司申請（名片暫停瀏覽）',org_apply_release:'解除名片暫停瀏覽',ann_create:'新增公告',ann_update:'修改公告',ann_delete:'刪除公告',ann_restore:'還原公告'};

/* ---------- 工具 ---------- */
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(msg){const t=$('#toast');t.textContent=msg;t.classList.add('show');clearTimeout(toast._t);toast._t=setTimeout(()=>t.classList.remove('show'),2400)}
function today(){const d=new Date();return d.getFullYear()+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0')}
const fmtTime=t=>t?new Date(t).toLocaleString('zh-TW',{hour12:false}):'—';
function show(id){['#bootView','#loginView','#oauthView','#registerView','#forgotView','#applyView','#appView'].forEach(x=>$(x).classList.toggle('hidden',x!==id))}

// 本機測試：<img> 帶不了標頭，同步寫一份 cookie
try{const dev=localStorage.getItem('crm_dev_email'); if(dev) document.cookie='crm_dev_email='+encodeURIComponent(dev)+'; path=/; SameSite=Strict';}catch(e){}
async function api(path,opt={}){
  const headers={'X-CRM':'1'};
  if(opt.body!==undefined) headers['Content-Type']='application/json';
  if(opt.raw) headers['Content-Type']=opt.raw.type;
  try{const dev=localStorage.getItem('crm_dev_email'); if(dev) headers['X-Dev-Email']=dev;}catch(e){}
  let r;
  try{ r=await fetch('/api/'+path,{method:opt.method||'GET',headers,body:opt.raw?opt.raw:opt.body!==undefined?JSON.stringify(opt.body):undefined,credentials:'same-origin',cache:'no-store'}); }
  catch(e){ throw Object.assign(new Error('網路連線失敗，請檢查網路後再試'),{status:0}); }
  const ct=r.headers.get('Content-Type')||'';
  if(!ct.includes('application/json')){
    // Access 登入逾時時會被導到登入頁（回傳 HTML）
    if(r.status===200||r.status===302||r.redirected) throw Object.assign(new Error('登入已逾時，請重新整理頁面'),{status:401});
    throw Object.assign(new Error('伺服器回應異常（'+r.status+'）'),{status:r.status});
  }
  const data=await r.json();
  if(r.status===401&&me&&!opt.noExpire) sessionExpired();
  if(!r.ok) throw Object.assign(new Error(data.error||('錯誤 '+r.status)),{status:r.status,data});
  return data;
}

/* ---------- 對話框 ---------- */
function openModal(html,narrow){
  const bg=document.createElement('div');bg.className='modal-bg';
  bg.innerHTML=`<div class="modal ${narrow?'narrow':''}">${html}</div>`;
  $('#modalRoot').appendChild(bg);
  bg.addEventListener('mousedown',e=>{if(e.target===bg && !bg.dataset.locked) bg.remove()});
  const f=bg.querySelector('input:not([type=hidden]):not([readonly]),select,textarea'); if(f) setTimeout(()=>f.focus(),30);
  return bg;
}
function alertBox(msg){const m=openModal(`<h2>提示</h2><div class="body" style="white-space:pre-wrap">${esc(msg)}</div><div class="foot"><button class="btn pri" data-x>確定</button></div>`,1);m.querySelector('[data-x]').onclick=()=>m.remove()}
function confirmBox(msg,onYes,yesText='確定刪除'){
  const m=openModal(`<h2>請確認</h2><div class="body" style="white-space:pre-wrap">${esc(msg)}</div><div class="foot"><button class="btn" data-n>取消</button><button class="btn danger" data-y>${esc(yesText)}</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>{m.remove();onYes()};
}
async function busy(btn,fn){ if(btn){btn.disabled=true;} try{ return await fn(); } catch(e){ alertBox(e.message); } finally{ if(btn) btn.disabled=false; } }

/* ---------- 狀態 ---------- */
let via='', me=null, myEmail='', cards=[], cardVersion=0, loadedOnce=false, cardsRev=0, scope=null;
// v1.22.0：客戶名片屬於企業（rules.md §15）。scope＝伺服器算好的權限：org 所屬企業、edit 客戶名片維護人員、admin 公司名片管理員或系統管理員
const canEdit=()=>!!(me&&scope&&scope.edit);
const isAdmin=()=>me&&me.role==='admin';
const isCardAdmin=()=>!!(me&&scope&&scope.admin);
// 負責人（檢視者也可以）可以修改自己負責的名片
const canEditCard=c=>!!c&&(canEdit()||(!!scope&&!!scope.org&&c.owner===myEmail));

/* ---------- 啟動 ---------- */
async function boot(){
  show('#bootView');
  const oa=oaTake();   // 從 Google／LINE 登入回來的結果
  if(oa==='new'){ await showOauthNew(); return; }
  let r;
  try{ r=await api('me'); }
  catch(e){ if(e.status===401){ if(location.hash==='#register') showRegister(); else showLogin(OA_MSG[oa]); return; } $('#bootMsg').textContent=e.message; return; }
  myEmail=r.email; me=r.user; via=r.via||''; scope=r.scope||null;
  if(!me||me.status!=='approved'){ showApply(); return; }
  await enterApp();
  // 用 Google／LINE 登入的人不一定知道管理員給的臨時密碼，不強制先改
  if(me.must_change&&!r.login) myAccount(true);
  if(oa==='linked'){ toast('綁定完成，下次可以直接用這個帳號登入'); myAccount(); } else if(OA_MSG[oa]) alertBox(OA_MSG[oa]);
}
let expiredShown=false;
function sessionExpired(){
  if(expiredShown) return; expiredShown=true;
  const m=openModal('<h2>請重新登入</h2><div class="body">登入已逾時或已在其他地方登出，請重新登入。</div><div class="foot"><button class="btn pri" data-x>重新登入</button></div>',1);
  m.dataset.locked='1'; m.querySelector('[data-x]').onclick=()=>location.reload();
}
async function logout(){
  try{ await api('logout',{method:'POST',body:{},noExpire:1}); }catch(e){}
  // Access 還開著才需要到 Access 登出頁；已關閉時那個網址是 404，直接回到登入畫面
  if(via==='access'){
    try{ const r=await fetch('/cdn-cgi/access/logout',{method:'HEAD',redirect:'manual',cache:'no-store'}); if(r.status!==404){ location.href='/cdn-cgi/access/logout'; return; } }catch(e){}
  }
  location.replace('/');
}

/* ---------- 帳號密碼登入／申請帳號 ---------- */
function showLogin(msg){
  show('#loginView'); lgEye(false); $('#lgErr').textContent=msg||''; oaLoginButtons(); setTimeout(()=>$('#lgUser').focus(),30);
}
// 顯示密碼（送出時一律改回隱藏）
function lgEye(on){ $('#lgPass').type=on?'text':'password'; const b=$('#lgEye'); b.textContent=on?'隱藏密碼':'顯示密碼'; b.setAttribute('aria-pressed',String(on)); }
$('#lgEye').onclick=()=>{ lgEye($('#lgPass').type==='password'); $('#lgPass').focus(); };
// 忘記密碼：送出申請給系統管理員（不論帳號存不存在，畫面都顯示同樣的訊息）
$('#toForgot').onclick=e=>{ e.preventDefault(); show('#forgotView'); $('#fgDone').classList.add('hidden'); $('#fgFields').classList.remove('hidden'); $('#fgErr').textContent='';
  if(!$('#fgUser').value) $('#fgUser').value=$('#lgUser').value.trim(); $('#fgUser').focus(); };
$('#fgBack').onclick=e=>{ e.preventDefault(); showLogin(); };
$('#forgotForm').addEventListener('submit',async e=>{
  e.preventDefault(); const b=$('#fgSubmit'); if(b.disabled) return; b.disabled=true; $('#fgErr').textContent='';
  try{ await api('forgot-password',{method:'POST',noExpire:1,body:{username:$('#fgUser').value.trim(),contact:$('#fgContact').value.trim(),note:$('#fgNote').value.trim()}});
    $('#forgotForm').reset(); $('#fgFields').classList.add('hidden'); const d=$('#fgDone'); d.classList.remove('hidden');
    d.textContent='申請已送出。帳號資料正確的話，管理員會看到這筆申請並與您聯絡。如果一直沒有收到回覆，請確認帳號或 Email 有沒有打錯，再送一次。';
  }catch(err){ $('#fgErr').textContent=err.message; }
  finally{ b.disabled=false; }
});
$('#loginForm').addEventListener('submit',async e=>{
  e.preventDefault(); const b=$('#lgSubmit'); if(b.disabled) return; lgEye(false); b.disabled=true; $('#lgErr').textContent='';
  try{ await api('login',{method:'POST',body:{username:$('#lgUser').value.trim(),password:$('#lgPass').value},noExpire:1}); $('#lgPass').value=''; await boot(); }
  catch(err){ $('#lgErr').textContent=err.message; $('#lgPass').select(); }
  finally{ b.disabled=false; }
});
// 從企業 QR code（/join 頁）來申請帳號：申請時一併加入企業（v1.21.0）
function regJoin(){ try{ const j=JSON.parse(localStorage.getItem('crm_join')||'null'); return j&&j.c&&j.k&&Date.now()-(j.at||0)<2*86400e3?j:null; }catch(e){ return null; } }
// 公司選單：沒選＝預設公司（v1.25.0）
async function regOrgs(){
  const s=$('#rgOrg'), none='<option value="">不選擇（系統預設：人人股份有限公司）</option>', keep=s.value; if(!s.options.length) s.innerHTML=none;
  try{ s.innerHTML=none+(await api('public/orgs',{noExpire:1})).orgs.map(o=>`<option value="${esc(o.id)}">${esc(o.name)}</option>`).join(''); s.value=keep; }catch(e){}
}
let regOauth=null;   // 用 Google／LINE 驗證後來申請（不用帳號名稱和密碼）
function showRegister(t){ regOauth=t||null; show('#registerView');
  $('#rgSub').textContent=t?`填寫以下資料送出，管理員核准後即可用 ${t.provider_name} 登入。`:'填寫以下資料送出，管理員核准後即可用這組帳號密碼登入。';
  $('#rgPwF').classList.toggle('hidden',!!t); ['#rgUser','#rgPass','#rgPass2'].forEach(s=>{ $(s).disabled=!!t; });
  const em=$('#rgEmail'); em.readOnly=!!(t&&t.email); if(t){ em.value=t.email||''; $('#rgName').value=t.name||''; }
  $('#rgDone').classList.add('hidden'); $('#rgFields').classList.remove('hidden'); $('#rgErr').textContent='';
  const j=regJoin(), b=$('#rgJoin'); b.classList.toggle('hidden',!j); if(j){ b.textContent=`申請帳號後會一併加入企業「${j.name||j.c}」。`; if(j.name&&!$('#rgCompany').value) $('#rgCompany').value=j.name; }
  $('#rgOrgF').classList.toggle('hidden',!!j); if(!j) regOrgs();
  $(t?'#rgName':'#rgUser').focus(); }
$('#toRegister').onclick=e=>{ e.preventDefault(); showRegister(); };
$('#toLogin').onclick=e=>{ e.preventDefault(); showLogin(); };
$('#registerForm').addEventListener('submit',async e=>{
  e.preventDefault(); const b=$('#rgSubmit'); if(b.disabled) return; $('#rgErr').textContent='';
  if($('#rgPass').value!==$('#rgPass2').value){ $('#rgErr').textContent='兩次輸入的密碼不一樣'; return; }
  b.disabled=true;
  try{
    const jn=regJoin();
    const rr=await api('register',{method:'POST',noExpire:1,body:{...(regOauth?{oauth:true}:{username:$('#rgUser').value.trim(),password:$('#rgPass').value}),display:$('#rgName').value,email:$('#rgEmail').value.trim(),
      company:$('#rgCompany').value,dept:$('#rgDept').value,phone:$('#rgPhone').value,reason:$('#rgReason').value,want_org:jn?'':$('#rgOrg').value,...(jn?{join:{code:jn.c,key:jn.k}}:{})}});
    if(jn&&rr.org&&rr.org.code){ try{ localStorage.removeItem('crm_join'); }catch(x){} }
    const user=$('#rgUser').value.trim();
    $('#registerForm').reset(); $('#rgFields').classList.add('hidden');
    const d=$('#rgDone'); d.classList.remove('hidden');
    d.innerHTML=`申請已送出！${regOauth?'':`帳號名稱：<b>${esc(user)}</b>`}<br>${jn&&rr.org&&rr.org.code?`已一併加入企業「${esc(jn.name||jn.c)}」。<br>`:''}管理員核准後，就能用${regOauth?` ${esc(regOauth.provider_name)} `:'這組帳號密碼'}登入。<br><br><a href="#" id="rgBack">返回登入畫面</a>`;
    $('#rgBack').onclick=ev=>{ ev.preventDefault(); showLogin(); $('#lgUser').value=user; };
  }catch(err){ if(regOauth&&err.status===410) showLogin(err.message); else $('#rgErr').textContent=err.message; }
  finally{ b.disabled=false; }
});

/* ---------- 我的帳號（設定帳號名稱／修改密碼） ---------- */
function myAccount(force){
  const hasPw=me.has_password, mc=force||me.must_change;
  const m=openModal(`<h2>我的帳號</h2><div class="body">
    ${mc?'<div class="notice">您目前使用的是管理員給的臨時密碼，請先設定您自己的新密碼。</div>':''}
    ${!hasPw?`<div class="notice">${(me.logins||[]).length?'想用帳號密碼登入時，可以在這裡設定帳號名稱和密碼。':'請設定帳號名稱和密碼，之後就能直接用帳號密碼登入。'}</div>`:''}
    <div class="field"><label>Email</label><input type="text" value="${esc(myEmail)}" readonly></div>
    ${mc?'':'<div class="field"><label>Google／LINE 登入</label><div id="maOauth" class="muted">載入中…</div></div>'}
    <div class="field"><label for="maUser">帳號名稱（登入用）</label><input type="text" id="maUser" value="${esc(me.username||'')}" maxlength="30" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="3～30 個英文字母、數字或 . _ -"></div>
    ${hasPw?'<div class="field"><label for="maCur">目前的密碼</label><input type="password" id="maCur" autocomplete="current-password" maxlength="100"></div>':''}
    <div class="field"><label for="maNew">新密碼</label><input type="password" id="maNew" autocomplete="new-password" maxlength="100" placeholder="至少 8 個字，需有英文字母和數字"></div>
    <div class="field"><label for="maNew2">再輸入一次新密碼</label><input type="password" id="maNew2" autocomplete="new-password" maxlength="100"></div>
    <div class="err" id="maErr"></div></div>
    <div class="foot">${mc?'<button class="btn" data-out>登出</button>':'<button class="btn" data-n>取消</button>'}<button class="btn pri" data-y>儲存</button></div>`,1);
  if(mc){ m.dataset.locked='1'; m.querySelector('[data-out]').onclick=logout; } else m.querySelector('[data-n]').onclick=()=>m.remove();
  if(!mc) oaAccount(m.querySelector('#maOauth'));
  const err=m.querySelector('#maErr');
  m.querySelector('[data-y]').onclick=async()=>{
    const b=m.querySelector('[data-y]'); err.textContent='';
    const nw=m.querySelector('#maNew').value;
    if(nw!==m.querySelector('#maNew2').value){ err.textContent='兩次輸入的新密碼不一樣'; return; }
    b.disabled=true;
    try{
      const r=await api('me/password',{method:'PUT',body:{username:m.querySelector('#maUser').value.trim(),current:hasPw?m.querySelector('#maCur').value:'',password:nw}});
      me.username=r.username; me.has_password=true; me.must_change=false;
      m.remove(); alertBox('已儲存。之後請用以下帳號名稱和新密碼登入：\n帳號名稱：'+r.username);
    }catch(e){ err.textContent=e.message; }
    finally{ b.disabled=false; }
  };
}

/* ---------- 申請 ---------- */
function showApply(){
  show('#applyView');
  $('#apEmail').textContent=myEmail;
  $('#apLogout').onclick=e=>{ e.preventDefault(); logout(); };
  const st=$('#apStatus'), u=me;
  $('#apFields').classList.remove('hidden');
  if(u){ $('#apName').value=u.display||''; $('#apCompany').value=u.company||''; $('#apDept').value=u.dept||''; $('#apPhone').value=u.phone||''; $('#apReason').value=u.reason||''; }
  if(!u){ st.innerHTML='<div class="notice">您還沒有使用權限。請填寫以下資料送出申請，管理員核准後即可使用。</div>'; $('#apSubmit').textContent='送出申請'; }
  else if(u.status==='pending'){ st.innerHTML=`<div class="ok-box">已於 ${esc(fmtTime(u.applied_at))} 送出申請，正在等待管理員審核。核准後重新整理此頁即可使用。</div>`; $('#apSubmit').textContent='更新申請資料'; }
  else if(u.status==='rejected'){ st.innerHTML=`<div class="notice">您的申請未通過${u.review_note?'：'+esc(u.review_note):''}。如需重新申請，請修改資料後再送出。</div>`; $('#apSubmit').textContent='重新申請'; }
  else if(u.status==='disabled'){ st.innerHTML='<div class="notice">您的帳號已被停用，請洽管理員。</div>'; $('#apFields').classList.add('hidden'); }
}
$('#applyForm').addEventListener('submit',e=>{
  e.preventDefault();
  busy($('#apSubmit'),async()=>{
    await api('apply',{method:'POST',body:{display:$('#apName').value,company:$('#apCompany').value,dept:$('#apDept').value,phone:$('#apPhone').value,reason:$('#apReason').value}});
    const r=await api('me'); me=r.user; showApply(); toast('申請已送出');
  });
});

/* ---------- 進入主畫面 ---------- */
async function enterApp(){
  show('#appView');
  $('#whoName').textContent=`${me.display||myEmail}（${scope&&scope.org?(scope.admin?'公司名片管理員':scope.edit?'維護人員':'查看'):ROLE_NAMES[me.role]}）`;
  $('#whoName').title=scope&&scope.name?`所屬企業：${scope.name}`:'尚未加入企業';
  $('#noOrgNote').classList.toggle('hidden',!!(scope&&scope.org));
  $('#noOrgNote').innerHTML=scope&&scope.reason==='inactive'?'您在公司的人員狀態已停用（例如已離職），看不到客戶名片。':(scope&&scope.reason==='default'?`您目前屬於預設公司「${esc(scope.name)}」，`:'您還沒有加入企業，')+'看不到客戶名片。客戶名片屬於公司，請先做好自己的名片，再到<a href="#myedit" data-goapply>「我的名片 → 編輯名片」</a>選擇公司送請確認；或向公司名片管理員索取加入的 QR code。';
  ['#navAdd','#navScan','#navReview','#navHistory','#navCstatus','#btnBulkTag'].forEach(s=>$(s).classList.toggle('hidden',!canEdit()));
  const ga=$('#noOrgNote [data-goapply]'); if(ga) ga.onclick=e=>{ e.preventDefault(); switchTab('myedit'); };
  initTagFilter();
  ['#navUsers','#navAudit','#navMyCards'].forEach(s=>$(s).classList.toggle('hidden',!isAdmin()));
  // 資料與備份：公司名片管理員也可以用（只看得到自己企業的）；AI 設定、補縮圖、清空資料庫只有系統管理員
  $('#navData').classList.toggle('hidden',!isCardAdmin());
  document.querySelectorAll('.sys-only').forEach(x=>x.classList.toggle('hidden',!isAdmin()));
  ['#btnBulkOwner','#btnTransfer'].forEach(s=>$(s).classList.toggle('hidden',!isCardAdmin()));
  ['#navCdates','#navProjects'].forEach(s=>$(s).classList.toggle('hidden',!(scope&&scope.org)));
  document.querySelectorAll('#sideNav .side-g').forEach(g=>g.classList.toggle('hidden',![...g.querySelectorAll('button[data-tab]')].some(b=>!b.classList.contains('hidden'))));
  initSideNav(); await loadPrefs();
  $('#btnAdd').classList.toggle('hidden',!canEdit());
  $('#btnLogout').onclick=logout; $('#btnMyAcct').onclick=()=>myAccount(false);
  buildAddForm();
  switchTab(location.hash.slice(1)||ui.home||'cards');
  $('#btnSettings').onclick=()=>{ document.body.classList.remove('nav-open'); openSettings(); };
  annInit().catch(()=>{});   // 系統公告讀取失敗不影響其他功能，下次同步再試
  await loadCards(true);
  loadTagDefs(); loadCompanyMeta(); rmInit(); if(typeof orgInit==='function') orgInit();
  if(isAdmin()){ refreshPending(); if(typeof mcPlanBadge==='function') mcPlanBadge(); }
  setInterval(()=>{ if(document.visibilityState==='visible') syncNow(); },60000);
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') syncNow(); });
}

/* ---------- 同步 ---------- */
function setSync(ok,msg){const s=$('#syncState');s.className='sync '+(ok?'ok':'bad');s.textContent=ok?'● 已同步':'● '+msg;s.title=ok?'最後同步 '+new Date().toLocaleTimeString('zh-TW',{hour12:false}):msg}
async function loadCards(full){
  try{
    const r=await api('cards'+(full||!loadedOnce?'':'?since='+cardVersion));
    if(r.full){ cards=r.cards; loadedOnce=true; }
    else if(r.cards.length||r.deleted.length){
      const map=new Map(cards.map(c=>[c.id,c]));
      r.cards.forEach(c=>map.set(c.id,c)); r.deleted.forEach(id=>map.delete(id));
      cards=[...map.values()];
    }
    const changed=r.full||r.cards.length||r.deleted.length;
    cardVersion=Math.max(cardVersion,r.version||0);
    if(changed){ cardsRev++; buildCatFilter(); renderCards(); coRefresh(); }
    setSync(true);
  }catch(e){ setSync(false,e.status===401?'需重新登入':'離線'); if(full) alertBox(e.message); }
}
const syncNow=()=>{ loadCards(false); annSync(); if(isAdmin()) refreshPending(); };
// quiet＝大量存檔時先不重畫清單，最後再一次重畫
function applyLocal(card,quiet){ const i=cards.findIndex(c=>c.id===card.id); if(i>=0) cards[i]=card; else cards.push(card); cardsRev++; if(quiet) return; buildCatFilter(); renderCards(); }

/* ---------- 分頁籤 ---------- */
const TABS=['ann','cards','remind','cdates','projects','org','orgcards','orgppl','orgapply','orgrev','orgstat','orggrp','myscan','myedit','myline','myweb','mycards','companies','favs','comgmt','tagco','tags','cstatus','add','scan','review','history','users','data','audit'];
const TAB_HOOKS={};   // 其他檔案（scan.js）註冊：TAB_HOOKS.scan={enter(){},leave(){}}
let curTab='';
document.querySelectorAll('#sideNav button[data-tab]').forEach(b=>b.onclick=()=>{ switchTab(b.dataset.tab); document.body.classList.remove('nav-open'); });
function switchTab(t){
  const [name,arg]=String(t||'').split('/');
  t=name;
  if(!TABS.includes(t)) t='cards';
  if(['users','audit','mycards'].includes(t)&&!isAdmin()) t='cards';
  if(t==='data'&&!isCardAdmin()) t='cards';
  if(['cdates','projects'].includes(t)&&!(scope&&scope.org)) t='cards';
  if(['add','scan','review','history','cstatus'].includes(t)&&!canEdit()) t='cards';
  // 企業管理分頁：公司名片管理員或系統管理員（還沒載入企業資料時先放行，載入後 orgNav 會再檢查）
  if(['orgppl','orgapply','orgrev','orgstat','orggrp'].includes(t)&&typeof orgOv!=='undefined'&&orgOv&&!orgCanManage()) t='org';
  if(curTab&&curTab!==t&&TAB_HOOKS[curTab]&&TAB_HOOKS[curTab].leave) TAB_HOOKS[curTab].leave();
  curTab=t;
  document.querySelectorAll('#sideNav button[data-tab],#shortcuts button[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===t));
  TABS.forEach(x=>$('#tab-'+x).classList.toggle('hidden',x!==t));
  history.replaceState(null,'','#'+t);
  if(t==='users') renderUsers();
  if(t==='data') renderBackups();
  if(t==='audit') renderAudit();
  if(t!=='add') stopCam();
  if(TAB_HOOKS[t]&&TAB_HOOKS[t].enter) TAB_HOOKS[t].enter(arg);
}

/* ---------- 左側功能選單（可收合）與標題區捷徑 ---------- */
// 可用的功能（依權限）：取自左側選單上沒有隱藏的按鈕
function tabInfo(){ return [...document.querySelectorAll('#sideNav button[data-tab]')].filter(b=>!b.classList.contains('hidden'))
  .map(b=>({t:b.dataset.tab,icon:b.querySelector('i').textContent,label:b.querySelector('span').textContent})); }
function initSideNav(){
  $('#navToggle').onclick=()=>{
    if(window.innerWidth<=760){ document.body.classList.toggle('nav-open'); return; }
    uiSave({...ui,mini:!ui.mini}).catch(e=>alertBox(e.message));   // 收合狀態記在個人設定（設置）
  };
  $('#sideMask').onclick=()=>document.body.classList.remove('nav-open');
  document.querySelectorAll('#sideNav button[data-tab]').forEach(b=>b.title=b.querySelector('span').textContent);
}
// 個人設定（存在伺服器，換電腦也一樣）：shortcuts＝標題區捷徑；fav_companies＝我的最愛公司；ui＝設置；ann_read＝已讀公告
let prefs={shortcuts:[],fav_companies:[]};
async function loadPrefs(){
  try{ const r=await api('prefs'); prefs={shortcuts:[],fav_companies:[],...r.prefs}; uiFromPrefs(prefs); }
  catch(e){ uiSet(ui); }   // 讀不到時先用這台電腦上次的外觀
  renderShortcuts(); if(typeof favRefresh==='function') favRefresh();
}
async function savePref(k,v){ prefs[k]=v; await api('prefs/'+k,{method:'PUT',body:{v}}); }
function renderShortcuts(){
  const info=new Map(tabInfo().map(x=>[x.t,x])), list=(prefs.shortcuts||[]).filter(t=>info.has(t));
  $('#shortcuts').innerHTML=list.map(t=>{ const x=info.get(t); return `<button type="button" data-tab="${x.t}" class="${x.t===curTab?'active':''}" title="${esc(x.label)}"><i>${x.icon}</i><span>${esc(x.label)}</span></button>`; }).join('')
    +`<button type="button" class="sc-edit" id="btnShortcuts" title="管理捷徑：把常用的功能放在這裡">${list.length?'✎':'＋ 常用功能'}</button>`;
}
$('#shortcuts').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  if(b.dataset.tab) switchTab(b.dataset.tab); else shortcutManager();
});
function shortcutManager(){
  const all=tabInfo(), sel=(prefs.shortcuts||[]).filter(t=>all.some(x=>x.t===t));
  const m=openModal(`<h2>標題區捷徑</h2><div class="body"><p class="muted">勾選常用的功能，會出現在畫面最上方，一按就到。可用 ↑ ↓ 調整順序。只有你自己看得到。</p>
    <ul class="sc-list" id="scList"></ul></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`,1);
  const draw=()=>{ const order=[...sel,...all.map(x=>x.t).filter(t=>!sel.includes(t))];
    m.querySelector('#scList').innerHTML=order.map(t=>{ const x=all.find(y=>y.t===t), on=sel.includes(t), i=sel.indexOf(t);
      return `<li class="${on?'on':''}"><label><input type="checkbox" data-sc="${t}" ${on?'checked':''}> <i>${x.icon}</i> ${esc(x.label)}</label>
        ${on?`<span><button type="button" class="btn sm" data-up="${t}" ${i===0?'disabled':''}>↑</button> <button type="button" class="btn sm" data-dn="${t}" ${i===sel.length-1?'disabled':''}>↓</button></span>`:''}</li>`; }).join(''); };
  draw();
  m.querySelector('#scList').addEventListener('click',e=>{
    const c=e.target.closest('[data-sc]'); if(c){ const t=c.dataset.sc; if(c.checked){ if(!sel.includes(t)) sel.push(t); } else sel.splice(sel.indexOf(t),1); draw(); return; }
    const u=e.target.closest('[data-up]'), d=e.target.closest('[data-dn]'), t=(u||d)?.dataset[u?'up':'dn']; if(!t) return;
    const i=sel.indexOf(t), j=u?i-1:i+1; if(j<0||j>=sel.length) return; [sel[i],sel[j]]=[sel[j],sel[i]]; draw();
  });
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{ await savePref('shortcuts',[...sel]); renderShortcuts(); m.remove(); toast('已儲存捷徑'); });
}

/* ============ 名片列表 ============ */
function buildCatFilter(){
  const sel=$('#fCat'), cur=sel.value, cats=[...new Set(cards.map(c=>c.cat).filter(Boolean))].sort();
  sel.innerHTML='<option value="">全部分類</option>'+cats.map(c=>`<option ${c===cur?'selected':''}>${esc(c)}</option>`).join('')+'<option value="__none">（未分類）</option>';
  if(cur==='__none') sel.value='__none';
}
function rolesHtml(c){return ROLE_FIELDS.filter(r=>c[r.k]).map(r=>`<span class="tag">${r.label}</span>`).join('')}
// 各欄位分開查詢：每個有填的條件都要符合（AND）；同一格內用空白隔開多個字，也都要符合
const SEARCH_HAY={company:c=>[c.company,c.abbr], name:c=>[c.name,c.ename], phone:c=>[c.tel,c.mobile]};
function searchConds(){
  const o={};
  document.querySelectorAll('#searchForm [data-f]').forEach(el=>{ const v=el.value.trim(); if(v) o[el.dataset.f]=v; });
  return o;
}
function matchText(vals,q){
  const hay=vals.map(v=>String(v||'')).join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every(t=>hay.includes(t));
}
function filtered(){
  const cond=searchConds(), cat=$('#fCat').value, role=$('#fRole').value, img=$('#fImg').value, fz=fuzzyTokens($('#sf_any').value);
  const from=(cond.from||'').replace(/-/g,''), to=(cond.to||'').replace(/-/g,'');
  delete cond.from; delete cond.to;
  let list=cards.filter(c=>{
    if(cat==='__none'){ if(c.cat) return false; } else if(cat && c.cat!==cat) return false;
    if(role && !c[role]) return false;
    if(img==='1' && !(c.img_front||c.img_back)) return false;
    if(img==='0' && (c.img_front||c.img_back)) return false;
    if(from && !(c.created && c.created>=from)) return false;
    if(to && !(c.created && c.created<=to)) return false;
    if(!tagFilterOk(c)) return false;
    if(fz.length && !fuzzyMatch(c,fz)) return false;
    for(const [k,q] of Object.entries(cond)){
      const vals=SEARCH_HAY[k]?SEARCH_HAY[k](c):[c[k]];
      if(matchText(vals,q)) continue;
      if(k==='phone'){ const d=q.replace(/\D/g,''); if(d.length>=3 && vals.some(v=>String(v||'').replace(/\D/g,'').includes(d))) continue; }
      return false;
    }
    return true;
  });
  return list;
}
const hasImg=c=>!!(c.img_front||c.img_back), hasPhoto=c=>[c.photo1,c.photo2,c.photo3].some(Boolean);
const rolesText=c=>ROLE_FIELDS.filter(r=>c[r.k]).map(r=>r.label).join('、');
const cardCols=LIST_COLS.map(col=>({...col,
  ...(col.k==='_thumb'?{html:c=>hasImg(c)?`<img class="cl-thumb" loading="lazy" src="${thumbUrl(c.img_front||c.img_back)}" alt="名片">`:'<span class="cl-noimg">無圖</span>'}
  :col.k==='_v'?{val:c=>c._v?fmtTime(c._v):'',sort:c=>String(c._v||'')}
  :col.k==='_by'?{val:c=>c._by?(usersCache.find(u=>u.email===c._by)?.display||c._by):''}
  :col.k==='_org'?{val:c=>typeof orgName==='function'?orgName(c._org):''}
  :col.k==='owner'?{val:c=>c.owner?personName(c.owner):''}
  :col.k==='_roles'?{val:rolesText,html:c=>rolesHtml(c)}:col.k==='tags'?{html:c=>tagsHtml(c)}:col.k==='_img'?{val:c=>[hasImg(c)?'名片圖片':'',hasPhoto(c)?'個人照片':''].filter(Boolean).join('、'),
    html:c=>(hasImg(c)?'<span title="有名片圖片">📇</span>':'')+(hasPhoto(c)?'<span title="有個人照片">👤</span>':'')}:{})}));
// 匯出：CSV、JSON 與「資料與備份」相同格式（可再匯入），Excel 為全部欄位
const CARD_EXPORT_COLS=CSV_KEYS.map((k,i)=>({k,label:CSV_HEAD[i]==='標籤'?'標籤':CSV_HEAD[i],val:c=>ROLE_FIELDS.some(r=>r.k===k)?(c[k]?'V':''):c[k]}));
function cardTile(c,view){
  const sid=c.img_front||c.img_back, f=(l,k)=>c[k]?`<dt>${l}</dt><dd>${esc(c[k])}</dd>`:'';
  const full=view==='one';
  return `<div class="cd-tile ${full?'full':''}">${sid?`<div class="cd-img">${full?progImg(sid,'alt="名片"'):`<img loading="lazy" src="${thumbUrl(sid)}" alt="名片">`}</div>`:''}
    <div class="cd-info"><div class="cd-name"><b>${esc(c.name||c.ename||'(未填姓名)')}</b>${c.name&&c.ename?` <span class="muted">${esc(c.ename)}</span>`:''} <span class="muted">${esc(c.title||'')}</span></div>
    <div class="cd-co">${esc(c.company||c.abbr||'')}${c.dept?` <span class="muted">／${esc(c.dept)}</span>`:''}</div>
    <dl>${full?FIELDS.filter(x=>!['name','ename','title','company','dept'].includes(x.k)).map(x=>f(x.label.replace(/ \(.*\)/,''),x.k)).join(''):f('手機','mobile')+f('電話','tel')+f('Email','email')}
    ${rolesText(c)?`<dt>角色</dt><dd>${rolesHtml(c)}</dd>`:''}</dl>${tagsHtml(c)?`<div class="cd-tags">${tagsHtml(c)}</div>`:''}</div></div>`;
}
const cardLV=ListView($('#cardList'),{id:'cards',title:'名片查詢結果',cols:cardCols,sort:{k:'id',dir:1},count:false,
  exportCols:CARD_EXPORT_COLS,toCsv:rows=>toCsv(rows),toJson:rows=>JSON.stringify({version:2,exportedAt:new Date().toISOString(),cards:stripMeta(rows)},null,1),
  empty:()=>cards.length?'沒有符合條件的名片':'目前沒有名片資料',card:cardTile,
  actions:c=>`<button class="btn sm" data-view="${esc(c.id)}">檢視</button>${canEditCard(c)?` <button class="btn sm" data-edit="${esc(c.id)}">編輯</button>`:''}${canEdit()?` <button class="btn sm danger" data-del="${esc(c.id)}">刪除</button>`:''}`,
  onRow:c=>viewCard(c.id), after:b=>{ if(typeof upgradeImgs==='function') upgradeImgs(b); }});
// reset=true：查詢條件變了，回到第一頁
function renderCards(reset){
  const list=filtered();
  cardLV.set(list,reset);
  $('#stat').textContent=`共 ${list.length} 筆（全部 ${cards.length} 筆）`;
}
let qTimer; $('#searchForm').addEventListener('input',e=>{ if(e.target.tagName==='SELECT') return; clearTimeout(qTimer);qTimer=setTimeout(()=>renderCards(true),150)});
$('#searchForm').addEventListener('submit',e=>{e.preventDefault();renderCards(true)});
$('#searchForm').addEventListener('reset',()=>setTimeout(()=>renderCards(true),0));
$('#btnMoreCond').onclick=()=>{ const on=$('#searchForm').classList.toggle('show-more'); $('#btnMoreCond').textContent=on?'收合條件 ▴':'更多條件 ▾'; };
['#fCat','#fRole','#fImg'].forEach(s=>$(s).addEventListener('change',()=>renderCards(true)));
$('#cardList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  if(b.dataset.view) viewCard(b.dataset.view);
  if(b.dataset.edit) editCard(b.dataset.edit);
  if(b.dataset.del) delCard(b.dataset.del);
});
$('#btnAdd').onclick=()=>editCard(null);

// viewCard（名片展示）在 showcase.js

function fieldInputs(c,opts={}){
  const cats=[...new Set(cards.map(x=>x.cat).filter(Boolean))].sort();
  return `${FIELDS.map(f=>`<div class="${f.span?'span'+f.span:''}"><label>${f.label}${f.k==='id'&&opts.idHint?'<span class="muted">（'+opts.idHint+'）</span>':''}</label>
      ${f.area?`<textarea name="${f.k}" rows="2">${esc(c[f.k])}</textarea>`:
      `<input type="text" name="${f.k}" value="${esc(c[f.k])}" ${f.k==='cat'?`list="catList${opts.sfx||''}"`:''} ${f.k==='id'&&opts.idLocked?'readonly style="background:var(--hover)"':''}>`}</div>`).join('')}
    <div class="span3"><label>標籤 <span class="muted">（例如：2026 電腦展、潛在客戶、供應商；輸入後按 Enter）</span></label><div class="tag-slot"></div><input type="hidden" name="tags" value="${esc(c.tags||'')}"></div>
    <div class="span3"><label>角色</label><div class="checks">${ROLE_FIELDS.map(r=>`<label><input type="checkbox" name="${r.k}" ${c[r.k]?'checked':''}> ${r.label}</label>`).join('')}</div></div>
    <datalist id="catList${opts.sfx||''}">${cats.map(x=>`<option value="${esc(x)}">`).join('')}</datalist>`;
}
function readForm(fm){
  const d={}; FIELDS.forEach(f=>d[f.k]=fm.elements[f.k].value.trim());
  if(fm.elements.tags){ const box=fm.querySelector('.tag-slot'); if(box&&box._ti) fm.elements.tags.value=box._ti.get().join(', '); d.tags=fm.elements.tags.value; }
  ROLE_FIELDS.forEach(r=>d[r.k]=fm.elements[r.k].checked?'V':''); return d;
}
function localCheck(d){
  if(!d.company && !d.name && !d.ename) return '公司、中文姓名、英文名至少填一項';
  if(d.created && !/^\d{8}$/.test(d.created)) return '建檔日期格式需為 yyyymmdd（8 位數字）';
  if(d.email && !d.email.split(/[;；,，/\s]+/).filter(Boolean).every(e=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) return 'Email 格式不正確（多個請用分號隔開）';
  return '';
}

function editCard(id){
  const isNew=!id, c=isNew?{created:today()}:cards.find(x=>x.id===id); if(!c) return;
  if(isNew?!canEdit():!canEditCard(c)) return;
  const m=openModal(`<h2>${isNew?'新增名片':'編輯名片 '+esc(c.id)}</h2><form class="body" id="cardForm"><div class="grid">
    ${fieldInputs(c,{idLocked:!isNew,idHint:isNew?'留空自動編號':''})}
    </div><div class="err" id="cfErr"></div></form>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>儲存</button></div>`);
  initTagSlots(m);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  const save=()=>busy(m.querySelector('[data-y]'),async()=>{
    const d=readForm(m.querySelector('#cardForm')), er=m.querySelector('#cfErr');
    const le=localCheck(d); if(le){er.textContent=le;return;}
    try{
      const r=isNew?await api('cards',{method:'POST',body:d}):await api('cards/'+encodeURIComponent(id),{method:'PUT',body:{...d,_v:c._v}});
      applyLocal(r.card); m.remove(); toast(isNew?'已新增名片 '+r.card.id:'已儲存變更');
    }catch(e){ er.textContent=e.message; if(e.status===409||e.status===404) loadCards(false); }
  });
  m.querySelector('[data-y]').onclick=save;
  m.querySelector('#cardForm').addEventListener('submit',e=>{e.preventDefault();save()});
}
function delCard(id){
  const c=cards.find(x=>x.id===id); if(!c||!canEdit()) return;
  confirmBox(`確定要刪除名片「${c.id} ${c.name||c.ename||''}（${c.company||''}）」嗎？\n刪除後可由管理員從每日備份找回。`,()=>busy(null,async()=>{
    try{ await api('cards/'+encodeURIComponent(id)+'?v='+c._v,{method:'DELETE'}); cards=cards.filter(x=>x.id!==id); cardsRev++; buildCatFilter(); renderCards(); toast('已刪除'); }
    catch(e){ loadCards(false); throw e; }
  }));
}

/* ============ 新增客戶（掃描名片） ============ */
function buildAddForm(){ $('#addGrid').innerHTML=fieldInputs({created:today()},{idHint:'留空自動編號',sfx:'Add'}); initTagSlots($('#addGrid')); }
const addForm=$('#addForm');
addForm.addEventListener('input',e=>{ if(['name','email','mobile','company'].includes(e.target.name)) checkDup(); });
function dupHits(d){
  const hits=[], digits=s=>String(s||'').replace(/\D/g,'');
  cards.forEach(c=>{
    const why=[];
    if(d.email&&c.email&&c.email.toLowerCase()===d.email.toLowerCase()) why.push('Email');
    if(digits(d.mobile).length>=9&&digits(c.mobile).endsWith(digits(d.mobile).slice(-9))) why.push('手機');
    if(d.name&&c.name===d.name&&d.company&&c.company&&(c.company.includes(d.company)||d.company.includes(c.company))) why.push('姓名＋公司');
    if(why.length) hits.push({c,why});
  });
  return hits;
}
function dupHtml(hits){
  return hits.length?`<div class="dup">可能重複（${hits.length} 筆）：${hits.slice(0,5).map(h=>`<a href="#" data-dup="${esc(h.c.id)}">${esc(h.c.id)} ${esc(h.c.name||h.c.ename)}（${esc(h.c.company)}）</a> — ${h.why.join('、')}相同`).join('<br>')}</div>`:'';
}
function checkDup(){ $('#dupWarn').innerHTML=dupHtml(dupHits(readForm(addForm))); }
document.addEventListener('click',e=>{const a=e.target.closest('[data-dup]');if(a){e.preventDefault();viewCard(a.dataset.dup)}});
addForm.addEventListener('submit',e=>{
  e.preventDefault();
  busy(addForm.querySelector('[type=submit]'),async()=>{
    const d=readForm(addForm), er=$('#addErr');
    const le=localCheck(d); if(le){er.textContent=le;return;}
    try{ const card=await addSaveCard(d); applyLocal(card); er.textContent=''; toast('已新增客戶 '+card.id+(card.img_front?'（含名片影像）':'')); clearAdd(); addNextFromPhone(); }
    catch(x){ er.textContent=x.message; }
  });
});
$('#btnAddClear').onclick=()=>clearAdd();
function clearAdd(){ buildAddForm(); $('#addErr').textContent=''; $('#dupWarn').innerHTML=''; $('#ocrLines').innerHTML=''; $('#ocrTitle').classList.add('hidden');
  scanImg=null; if(typeof addResetSides==='function') addResetSides(); }

// 相機與影像（拍照、上傳、用手機拍）在 addcard.js；這裡負責辨識
let scanImg=null, scanRot=0;
function drawScan(){
  const src=scanImg, w0=src.naturalWidth||src.width, h0=src.naturalHeight||src.height;
  const scale=Math.min(1,2000/Math.max(w0,h0)), w=Math.round(w0*scale), h=Math.round(h0*scale);
  const cv=$('#scanCanvas'), rot=scanRot%180!==0;
  cv.width=rot?h:w; cv.height=rot?w:h;
  const g=cv.getContext('2d'); g.save(); g.translate(cv.width/2,cv.height/2); g.rotate(scanRot*Math.PI/180);
  g.drawImage(src,-w/2,-h/2,w,h); g.restore();
  // 灰階＋提高對比，有助於辨識
  const im=g.getImageData(0,0,cv.width,cv.height), p=im.data;
  for(let i=0;i<p.length;i+=4){ let y=0.299*p[i]+0.587*p[i+1]+0.114*p[i+2]; y=Math.max(0,Math.min(255,(y-128)*1.4+128)); p[i]=p[i+1]=p[i+2]=y; }
  g.putImageData(im,0,0);
  return cv;
}
let tessLoading=null, ocrWorker=null, ocrLogger=null;
function loadTesseract(){
  if(window.Tesseract) return Promise.resolve();
  if(!tessLoading) tessLoading=new Promise((ok,no)=>{const s=document.createElement('script');
    s.src='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';s.onload=ok;s.onerror=()=>{tessLoading=null;no(new Error('無法載入文字辨識元件，請檢查網路'))};document.head.appendChild(s)});
  return tessLoading;
}
function setProg(p,msg){const b=$('#ocrProgress');b.classList.remove('hidden');b.firstElementChild.style.width=Math.round(p*100)+'%';b.lastElementChild.textContent=msg}
const STAGE={'loading tesseract core':'載入辨識引擎','initializing tesseract':'初始化','loading language traineddata':'下載中文字庫（首次較久）','initializing api':'準備中','recognizing text':'辨識文字中'};
async function runOcr(){
  const cv=drawScan(); $('#ocrLines').innerHTML=''; $('#ocrTitle').classList.add('hidden');
  try{
    // 先用 AI 看圖找欄位（免費額度內），不行再用本機辨識
    setProg(0.3,'AI 辨識中…');
    let g=null;
    try{
      const src=ImgFix.rotateCanvas(ImgFix.toCanvas(scanImg),scanRot), blob=await compressImage(ImgFix.autoCorrect(src).canvas,...CARD_IMG);
      const ai=await aiRead('ai/read',{method:'POST',raw:blob});
      if(ai&&ai.lines.length) g=aiToGuess(ai.fields,ai.lines);
    }catch(e){ console.warn(e); }
    if(!g){
      setProg(0,'載入辨識元件…'); await loadTesseract();
      ocrLogger=m=>{ if(m.status) setProg(m.progress||0,(STAGE[m.status]||m.status)+'… '+Math.round((m.progress||0)*100)+'%'); };
      const {data}=await ocrRecognize(cv);
      const lines=(data.lines&&data.lines.length?data.lines.map(l=>l.text):String(data.text||'').split('\n'));
      g=CardGuess.guessFields(lines);
    }
    $('#ocrProgress').classList.add('hidden');
    if(!g.lines.length){ alertBox('沒有辨識到文字。請拍清楚一點、避免反光，或按「旋轉」試試看。'); return; }
    renderOcrLines(g); fillGuess(g.fields);
  }catch(e){ $('#ocrProgress').classList.add('hidden'); alertBox('辨識失敗：'+e.message); }
}
// 共用的辨識工作者：一次只辨識一張（掃描暫存的背景辨識也排在同一個佇列）
let ocrChain=Promise.resolve();
async function ensureOcrWorker(){
  await loadTesseract();
  if(!ocrWorker) ocrWorker=await Tesseract.createWorker(['chi_tra','eng'],1,{logger:m=>{ if(ocrLogger) try{ocrLogger(m)}catch(e){} }});
  return ocrWorker;
}
function ocrRecognize(canvas){
  const run=ocrChain.then(async()=>{ const w=await ensureOcrWorker(); return w.recognize(canvas); });
  ocrChain=run.catch(()=>{});
  return run;
}
const MAP_FIELDS=[['','（不使用）'],['company','公司'],['name','中文姓名'],['ename','英文名'],['title','職稱'],['dept','部門'],['tel','公司電話'],['mobile','手機'],['email','Email'],['line','Line'],['addr','地址'],['abbr','英文縮稱'],['note','備註']];
function renderOcrLines(g){
  $('#ocrTitle').classList.remove('hidden');
  $('#ocrLines').innerHTML=g.lines.map((l,i)=>`<div class="ocr-line ${l.field?'used':''}"><span class="txt">${esc(l.text)}</span>
    <select data-i="${i}">${MAP_FIELDS.map(([k,v])=>`<option value="${k}" ${k===l.field?'selected':''}>${v}</option>`).join('')}</select></div>`).join('');
  $('#ocrLines').querySelectorAll('select').forEach(s=>s.onchange=()=>{
    const row=s.closest('.ocr-line'), txt=row.querySelector('.txt').textContent, k=s.value; row.classList.toggle('used',!!k);
    if(!k) return;
    const el=addForm.elements[k], val=cleanFor(k,txt);
    if(k==='note'&&el.value) el.value+='\n'+val; else el.value=val;
    checkDup();
  });
}
// AI 結果轉成與本機辨識相同的格式：{fields, lines:[{text, field}]}
function aiToGuess(fields,lines){
  const key=x=>String(x).replace(/\s/g,'').toLowerCase(), taken=new Set(), fl=Object.entries(fields||{}).filter(([,v])=>key(v).length>=2);
  return {fields:fields||{},lines:lines.map(text=>{ const k=key(text); const hit=fl.find(([fk,v])=>!taken.has(fk)&&(k.includes(key(v))||key(v).includes(k)&&k.length>=3));
    if(hit) taken.add(hit[0]); return {text,field:hit?hit[0]:''}; })};
}
function cleanFor(k,t){
  t=t.replace(/^(tel|t|phone|電話|mobile|mob|m|cell|手機|行動|e-?mail|e|信箱|add|addr|address|地址|line(?:\s*id)?)\s*[:.]?\s*/i,'').trim();
  if(k==='email') return t.replace(/\s/g,'').toLowerCase();
  if(k==='name') return t.replace(/\s/g,'');
  return t;
}
function fillGuess(f){ Object.entries(f).forEach(([k,v])=>{ const el=addForm.elements[k]; if(el&&!el.value) el.value=v; }); checkDup(); }

/* ============ 帳號管理 ============ */
let usersCache=[], userSel=new Set(), defOrg='', pwRequests=[];   // pwRequests：待處理的忘記密碼申請（v1.24.0）
async function refreshPending(){
  try{ const r=await api('users'); usersCache=r.users; defOrg=r.def_org; pwRequests=r.pw_requests||[]; const n=usersCache.filter(u=>u.status==='pending').length+pwRequests.length;
    const b=$('#pendingBadge'); b.textContent=n; b.classList.toggle('hidden',!n);
  }catch(e){}
}
const userLV=ListView($('#userList'),{id:'users',title:'帳號清單',sort:{k:'applied_at',dir:-1},empty:'沒有符合的帳號',cols:[
  {k:'_sel',label:'選取',nosort:1,noexp:1,lock:1,w:52,html:u=>`<input type="checkbox" data-usel="${esc(u.email)}" aria-label="選取 ${esc(u.display||u.email)}" ${userSel.has(u.email)?'checked':''}>`},
  {k:'email',label:'Email'},
  {k:'username',label:'帳號名稱',html:u=>`${u.username?esc(u.username):'<span class="muted">—</span>'}${u.username&&!u.has_password?'<br><span class="muted">未設密碼</span>':''}${u.must_change?'<br><span class="muted">臨時密碼</span>':''}`},
  {k:'display',label:'姓名'},
  {k:'logins',label:'Google／LINE 登入',m:1,val:u=>(u.logins||[]).map(p=>OA_NAMES[p]).join('、')},
  {k:'org',label:'所屬公司',val:u=>userOrg(u),html:u=>u.org_id?esc(userOrg(u)):`<span class="muted">${u.want_org?'申請加入：'+esc(orgName(u.want_org)):'未加入'}</span>`},
  {k:'company',label:'申請時填的公司／部門',m:1,hide:1,val:u=>[u.company,u.dept].filter(Boolean).join(' / '),html:u=>`${esc([u.company,u.dept].filter(Boolean).join(' / '))}${u.phone?'<br><span class="muted">'+esc(u.phone)+'</span>':''}${u.reason?'<br><span class="muted">申請原因：'+esc(u.reason)+'</span>':''}`},
  {k:'role',label:'角色',val:u=>ROLE_NAMES[u.role]||u.role},
  {k:'status',label:'狀態',val:u=>STATUS_NAMES[u.status]||u.status,html:u=>`<span class="st-${esc(u.status)}">${esc(STATUS_NAMES[u.status]||u.status)}</span>`},
  {k:'applied_at',label:'申請時間',m:1,nw:1,val:u=>fmtTime(u.applied_at),sort:u=>u.applied_at||''},
  {k:'last_seen',label:'最後使用',hide:1,m:1,nw:1,val:u=>fmtTime(u.last_seen),sort:u=>u.last_seen||''}],
  actions:u=>`${u.status==='pending'?`<button class="btn sm pri" data-approve="${esc(u.email)}">核准</button> <button class="btn sm danger" data-reject="${esc(u.email)}">拒絕</button> `:''}<button class="btn sm" data-ue="${esc(u.email)}">編輯</button>${u.username?` <button class="btn sm" data-rp="${esc(u.email)}">重設密碼</button>`:''}${u.email!==myEmail?` <button class="btn sm danger" data-ud="${esc(u.email)}">刪除</button>`:''}`});
async function renderUsers(){
  try{ await refreshPending(); }catch(e){}
  usersShow(); pwRender();
}
/* 批次更改公司（v1.25.0）：勾選多人 → 更改公司 */
const userOrg=u=>u.org_id?orgName(u.org_id):'';
let userShown=[];
async function usersShow(reset){
  if(!orgOv) await orgInit();
  const f=$('#uOrgF'), keep=f.value;
  f.innerHTML='<option value="">全部公司</option>'+Object.entries(orgOv.names).map(([id,n])=>`<option value="${esc(id)}">${esc(n)}（${usersCache.filter(u=>u.org_id===id).length}）</option>`).join('')+'<option value="-">未加入公司</option>';
  f.value=keep;
  const q=$('#uFind').value.trim().toLowerCase();
  userShown=usersCache.filter(u=>(!f.value||(f.value==='-'?!u.org_id:u.org_id===f.value))&&(!q||[u.display,u.username,u.email,u.company,userOrg(u)].join(' ').toLowerCase().includes(q)));
  // 只保留畫面上看得到的勾選，避免改到篩選後看不到的人
  const vis=new Set(userShown.map(u=>u.email)); userSel=new Set([...userSel].filter(e=>vis.has(e)));
  userLV.set(userShown,reset); userSelUi();
}
function userSelUi(){ const b=$('#uMove'); b.disabled=!userSel.size; b.textContent=userSel.size?`更改公司（${userSel.size} 人）`:'更改公司'; }
$('#uFind').addEventListener('input',()=>usersShow(true)); $('#uOrgF').onchange=()=>usersShow(true);
$('#uAll').onclick=()=>{ userSel=new Set(userShown.map(u=>u.email)); usersShow(); };
$('#uNone').onclick=()=>{ userSel.clear(); usersShow(); };
$('#userList').addEventListener('change',e=>{ const c=e.target.closest('[data-usel]'); if(!c) return; if(c.checked) userSel.add(c.dataset.usel); else userSel.delete(c.dataset.usel); userSelUi(); });
const orgOptions=sel=>Object.entries(orgOv.names).map(([id,n])=>`<option value="${esc(id)}" ${id===sel?'selected':''}>${esc(n)}${id===defOrg?'（預設公司）':''}</option>`).join('');
$('#uMove').onclick=()=>{
  const list=usersCache.filter(u=>userSel.has(u.email));
  const m=openModal(`<h2>更改公司（${list.length} 人）</h2><div class="body">
    <div class="field"><label for="umOrg">改到哪一家公司</label><select id="umOrg"><option value="">請選擇公司</option>${orgOptions('')}</select></div>
    <p class="muted">${list.slice(0,20).map(u=>esc(u.display||u.email)+(u.org_id?`（${esc(userOrg(u))}）`:'')).join('、')}${list.length>20?`⋯等 ${list.length} 人`:''}</p>
    <div class="notice">更改後會看不到原公司的客戶名片，改成看得到新公司的。在原公司的管理員身分、部門與名片認證標章不會帶過去，人員狀態會變成新公司的預設狀態（例如在職）。</div>
    <div class="err" id="umErr"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>確定更改</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    const id=m.querySelector('#umOrg').value; if(!id){ m.querySelector('#umErr').textContent='請選擇公司'; return; }
    let r; try{ r=await api('users/move-org',{method:'POST',body:{emails:list.map(u=>u.email),org_id:id}}); }catch(e){ m.querySelector('#umErr').textContent=e.message; return; }
    m.remove(); userSel.clear();
    if(list.some(u=>u.email===myEmail)&&r.moved){ location.reload(); return; }
    orgMembers=null; orgPeople=null; await orgRefreshOv(); await renderUsers();
    toast(`已將 ${r.moved} 人改到「${r.name}」${r.skipped?`，${r.skipped} 人原本就在這家公司`:''}`);
  });
};
function resetPassword(em){
  const u=usersCache.find(x=>x.email===em);
  confirmBox(`確定重設「${u?.display||em}」（帳號 ${u?.username||''}）的密碼？\n系統會產生一組臨時密碼，對方原本的密碼和所有登入都會失效。`,()=>busy(null,async()=>{
    const r=await api('users/'+encodeURIComponent(em)+'/reset-password',{method:'POST',body:{}}); await renderUsers(); showTempPassword(r.username,r.temp);
  }),'重設密碼');
}
$('#userList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b||!isAdmin()) return;
  if(b.dataset.approve) userDialog(b.dataset.approve,'approve');
  if(b.dataset.reject) userDialog(b.dataset.reject,'reject');
  if(b.dataset.ue) userDialog(b.dataset.ue,'edit');
  if(b.dataset.rp) resetPassword(b.dataset.rp);
  if(b.dataset.ud){ const em=b.dataset.ud; confirmBox(`確定刪除帳號「${em}」？\n對方之後若再登入，會需要重新申請。`,()=>busy(null,async()=>{await api('users/'+encodeURIComponent(em),{method:'DELETE'});await renderUsers();toast('帳號已刪除')})); }
});
function userDialog(email,mode){
  const u=usersCache.find(x=>x.email===email); if(!u) return;
  const title={approve:'核准申請',reject:'拒絕申請',edit:'編輯帳號'}[mode];
  const m=openModal(`<h2>${title}：${esc(u.email)}</h2><div class="body">
    <div class="field"><label>姓名</label><input type="text" id="uDisp" value="${esc(u.display)}" maxlength="50"></div>
    ${mode==='edit'?`<div class="field"><label>帳號名稱（登入用）</label><input type="text" id="uUser" value="${esc(u.username||'')}" maxlength="30" autocapitalize="off" spellcheck="false" placeholder="3～30 個英文字母、數字或 . _ -"></div>`:''}
    ${mode!=='reject'?`<div class="field"><label>角色 <span class="muted">（編輯者＝所屬企業的客戶名片維護人員，之後可由公司名片管理員在「企業資料」調整）</span></label><select id="uRole">${Object.entries(ROLE_NAMES).map(([k,v])=>`<option value="${k}" ${(mode==='approve'?'viewer':u.role)===k?'selected':''}>${v}</option>`).join('')}</select></div>`:''}
    ${mode==='approve'?(u.org_id?`<p>所屬公司：${esc(userOrg(u))}（已用 QR code 加入）</p>`:`<div class="field"><label for="uJoin">所屬公司 <span class="muted">（${u.want_org&&orgName(u.want_org)?`申請人選擇「${esc(orgName(u.want_org))}」，請先確認身分`:'申請人沒有選公司'}）</span></label><select id="uJoin">${orgOptions(u.want_org&&orgName(u.want_org)?u.want_org:defOrg)}</select></div>`):''}
    ${mode==='edit'?`<div class="field"><label>狀態</label><select id="uStatus">${Object.entries(STATUS_NAMES).map(([k,v])=>`<option value="${k}" ${u.status===k?'selected':''}>${v}</option>`).join('')}</select></div>`:''}
    ${mode==='edit'&&(u.logins||[]).length?`<div class="field"><label>已綁定的登入方式</label><div>${u.logins.map(p=>`<button type="button" class="btn sm" data-uunlink="${esc(p)}">解除 ${esc(OA_NAMES[p])} 綁定</button>`).join(' ')}</div></div>`:''}
    ${mode==='reject'?'<div class="field"><label>拒絕原因（會顯示給申請人）</label><input type="text" id="uNote" maxlength="300"></div>':''}
    <div class="err" id="uErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn ${mode==='reject'?'danger':'pri'}" data-y>${mode==='approve'?'核准':mode==='reject'?'拒絕':'儲存'}</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelectorAll('[data-uunlink]').forEach(b=>{ b.onclick=()=>confirmBox(`確定解除「${u.display||u.email}」的 ${OA_NAMES[b.dataset.uunlink]} 綁定？\n對方會被登出，之後不能再用這個 ${OA_NAMES[b.dataset.uunlink]} 帳號登入。${u.has_password?'':'\n這個帳號沒有設定密碼，解除後請幫對方設定帳號名稱並重設密碼。'}`,()=>busy(null,async()=>{
    await api('users/'+encodeURIComponent(email)+'/unlink',{method:'POST',body:{provider:b.dataset.uunlink}}); m.remove(); await renderUsers(); toast('已解除綁定');
  }),'解除綁定'); });
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    const body={display:m.querySelector('#uDisp').value};
    if(mode==='approve'){ body.status='approved'; body.role=m.querySelector('#uRole').value; if(m.querySelector('#uJoin')) body.org_id=m.querySelector('#uJoin').value; }
    if(mode==='reject'){ body.status='rejected'; body.review_note=m.querySelector('#uNote').value; }
    if(mode==='edit'){ body.role=m.querySelector('#uRole').value; body.status=m.querySelector('#uStatus').value; body.username=m.querySelector('#uUser').value.trim(); }
    try{ await api('users/'+encodeURIComponent(email),{method:'PUT',body}); }
    catch(e){ m.querySelector('#uErr').textContent=e.message; return; }
    m.remove(); await renderUsers(); toast(mode==='approve'?'已核准':mode==='reject'?'已拒絕':'已儲存');
    if(email===myEmail){ location.reload(); }
  });
}
$('#btnAddUser').onclick=()=>{
  const m=openModal(`<h2>直接加入帳號</h2><div class="body">
    <p class="muted" style="margin-top:0">填了帳號名稱，系統會產生一組臨時密碼，請轉交給對方；對方第一次登入後會被要求改成自己的密碼。</p>
    <div class="field"><label>Email</label><input type="email" id="nuEmail"></div>
    <div class="field"><label>帳號名稱（登入用）</label><input type="text" id="nuUser" maxlength="30" autocapitalize="off" spellcheck="false" placeholder="3～30 個英文字母、數字或 . _ -"></div>
    <div class="field"><label>姓名</label><input type="text" id="nuDisp" maxlength="50"></div>
    <div class="field"><label>角色 <span class="muted">（編輯者＝所屬公司的客戶名片維護人員）</span></label><select id="nuRole">${Object.entries(ROLE_NAMES).map(([k,v])=>`<option value="${k}" ${k==='editor'?'selected':''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label for="nuOrg">所屬公司</label><select id="nuOrg">${orgOptions(scope&&scope.org||defOrg)}</select></div>
    <div class="err" id="nuErr"></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>加入</button></div>`,1);
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>busy(m.querySelector('[data-y]'),async()=>{
    let r;
    try{ r=await api('users',{method:'POST',body:{email:m.querySelector('#nuEmail').value,username:m.querySelector('#nuUser').value.trim(),display:m.querySelector('#nuDisp').value,role:m.querySelector('#nuRole').value,org_id:m.querySelector('#nuOrg').value}}); }
    catch(e){ m.querySelector('#nuErr').textContent=e.message; return; }
    m.remove(); await renderUsers(); if(r.temp) showTempPassword(r.username,r.temp); else toast('已加入');
  });
};

function showTempPassword(username,temp){
  const m=openModal(`<h2>臨時密碼</h2><div class="body">
    <p>請把以下帳號和臨時密碼轉交給對方。<b>這組密碼只會顯示這一次</b>，對方第一次登入後會被要求改成自己的密碼。</p>
    <div class="temp-pw">帳號名稱：<b>${esc(username)}</b><br>臨時密碼：<b class="mono" id="tpVal">${esc(temp)}</b></div></div>
    <div class="foot"><button class="btn" data-c>複製</button><button class="btn pri" data-x>我已記下</button></div>`,1);
  m.dataset.locked='1';
  m.querySelector('[data-c]').onclick=()=>{ navigator.clipboard?.writeText(`帳號名稱：${username}\n臨時密碼：${temp}`).then(()=>toast('已複製'),()=>toast('無法複製，請手動抄寫')); };
  m.querySelector('[data-x]').onclick=()=>m.remove();
}

/* ============ 匯入 / 匯出 / 備份 ============ */
function download(name,text,type){const b=new Blob([text],{type});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},500)}
function csvCell(v){v=String(v??'');return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v}
const stripMeta=list=>list.map(c=>{const o={};CSV_KEYS.forEach(k=>o[k]=c[k]||'');return o});
function toCsv(list){
  // 編號以 ="00001" 輸出，避免 Excel 吃掉前導零；匯入時會自動還原
  const lines=[CSV_HEAD.map(csvCell).join(',')].concat(list.map(c=>CSV_KEYS.map(k=>k==='id'?csvCell(`="${c.id}"`):csvCell(c[k])).join(',')));
  return '﻿'+lines.join('\r\n');
}
const sortById=l=>[...l].sort((a,b)=>String(a.id).localeCompare(String(b.id),'zh-Hant',{numeric:true}));
const expCsv=()=>{ download(`名片資料_${today()}.csv`,toCsv(sortById(cards)),'text/csv;charset=utf-8'); toast('已匯出 CSV'); };
$('#btnExpCsv').onclick=expCsv;
$('#btnExpJson').onclick=()=>{ download(`名片資料_${today()}.json`,JSON.stringify({version:2,exportedAt:new Date().toISOString(),cards:stripMeta(sortById(cards))},null,1),'application/json'); toast('已下載'); };

const KIND_NAMES={daily:'每日自動',manual:'手動','pre-import':'匯入前','pre-restore':'還原前','pre-wipe':'清空前','pre-transfer':'轉出前'};
const backupLV=ListView($('#backupList'),{id:'backups',title:'備份清單',sort:{k:'created_at',dir:-1},pageSize:20,empty:'尚無備份。系統會在今天第一次有人使用時自動建立。',cols:[
  {k:'created_at',label:'時間',nw:1,val:b=>fmtTime(b.created_at),sort:b=>b.created_at||''},{k:'kind',label:'類型',val:b=>KIND_NAMES[b.kind]||b.kind},
  {k:'count',label:'筆數',sort:b=>String(b.count).padStart(9,'0')},{k:'created_by',label:'建立者',m:1}],
  actions:b=>`<button class="btn sm" data-bj="${b.id}">JSON</button> <button class="btn sm" data-bc="${b.id}">CSV</button> <button class="btn sm danger" data-br="${b.id}" data-n="${b.count}" data-t="${esc(fmtTime(b.created_at))}">還原</button>`});
async function renderBackups(){
  try{
    const r=await api('backups');
    $('#backupStat').textContent=r.backups.length?`共 ${r.backups.length} 份`:'尚無備份';
    if(isAdmin()) api('images/stats').then(s=>{ $('#imgStat').textContent=`目前圖片 ${s.count} 張（其中原始圖 ${s.originals} 張），約 ${(s.bytes/1048576).toFixed(1)} MB（免費額度每個資料庫 500 MB）。`;
      $('#thumbBar').classList.toggle('hidden',!s.noThumb); $('#btnThumbs').textContent=`為舊圖片產生縮圖（${s.noThumb} 張）`; }).catch(()=>{});
    if(isAdmin()) api('ai/status').then(renderAi).catch(()=>{});
    backupLV.set(r.backups);
  }catch(e){ alertBox(e.message); }
}
$('#backupList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  if(b.dataset.bj||b.dataset.bc) busy(b,async()=>{
    const id=b.dataset.bj||b.dataset.bc, r=await api('backups/'+id), day=r.backup.day.replace(/-/g,'');
    if(b.dataset.bj) download(`名片備份_${day}_${id}.json`,JSON.stringify({version:2,backup:r.backup,cards:r.cards},null,1),'application/json');
    else download(`名片備份_${day}_${id}.csv`,toCsv(r.cards),'text/csv;charset=utf-8');
  });
  if(b.dataset.br) confirmBox(`將以 ${b.dataset.t} 的備份（${b.dataset.n} 筆）取代本公司目前全部的客戶名片（別家企業不受影響）。\n還原前會自動先備份目前資料。`,()=>busy(null,async()=>{
    const r=await api('backups/'+b.dataset.br+'/restore',{method:'POST',body:{}}); cardVersion=0; await loadCards(true); await renderBackups(); alertBox(`已還原 ${r.count} 筆名片。`);
  }),'確定還原');
});
/* AI 名片辨識：免費（Cloudflare）→ 付費 API（Claude／OpenAI，有金鑰才用，有花費上限）→ 本機辨識 */
const usd=n=>'US$'+Number(n||0).toFixed(n>=1?2:4);
function renderAi(a){
  const p=a.paid, any=p.providers.some(x=>x.configured);
  $('#aiBox').innerHTML=`<ol class="ai-steps">
    <li><b>Cloudflare AI（免費）</b>：${a.enabled?`今天已用 ${a.neurons} / ${a.limit}（約 ${a.calls} 次）。只用免費額度，用完自動換下一個；台灣時間每天早上 8 點重置。`:'未啟用。'}</li>
    <li><b>付費 AI（選用）</b>：${any?`今天花費 ${usd(p.spent_today)}／上限 ${usd(p.daily_usd)}，本月 ${usd(p.spent_month)}／上限 ${usd(p.monthly_usd)}（${p.calls_month} 次）。${p.enabled?'':'<b>目前已暫停使用。</b>'}`:'尚未設定金鑰，不會使用、不會產生費用。'}
      <ul>${p.providers.map(x=>`<li>${esc(x.name)}：${x.configured?`✓ 已設定（模型 ${esc(x.model)}）`:'未設定'}</li>`).join('')}</ul></li>
    <li><b>瀏覽器本機辨識</b>：上面都不能用時自動使用（免費）。</li></ol>
    <form id="aiPaidForm" class="ai-form">
      <label><input type="checkbox" name="enabled" ${p.enabled?'checked':''}> 免費額度用完時使用付費 AI</label>
      <label>優先順序 <select name="order">${[['claude','openai'],['openai','claude']].map(o=>`<option value="${o.join(',')}" ${o.join(',')===p.order.join(',')?'selected':''}>${o.map(k=>k==='claude'?'Claude':'OpenAI').join(' → ')}</option>`).join('')}</select></label>
      <label>每日上限 US$ <input name="daily_usd" type="number" min="0" max="20" step="0.05" value="${p.daily_usd}"></label>
      <label>每月上限 US$ <input name="monthly_usd" type="number" min="0" max="200" step="0.5" value="${p.monthly_usd}"></label>
      <button class="btn pri" type="submit">儲存設定</button><span class="stat" data-st></span>
    </form>
    <details class="ai-help"><summary>如何設定 Claude／OpenAI 金鑰</summary>
      <p>金鑰不會存在系統資料庫，只放在 Cloudflare 後台（加密保存），網頁上看不到。</p>
      <ol><li>取得金鑰：Claude 到 <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a>「API Keys」→「Create Key」；OpenAI 到 <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com/api-keys</a>「Create new secret key」。兩家都要先在帳單頁面儲值（例如 US$5）才能使用；也建議在那邊設定花費上限。</li>
      <li>登入 <a href="https://dash.cloudflare.com" target="_blank" rel="noopener">dash.cloudflare.com</a> →「Workers &amp; Pages」→ 點 <b>fm-card-crm</b> →「Settings（設定）」→「Variables and Secrets（變數和密碼）」→「+ Add」。</li>
      <li>Type 選 <b>Secret</b>，Variable name 填 <code>ANTHROPIC_API_KEY</code>（Claude）或 <code>OPENAI_API_KEY</code>（OpenAI），Value 貼上金鑰 →「Deploy」。</li>
      <li>回到這頁重新整理，上面會顯示「✓ 已設定」。不想用時，在 Cloudflare 刪掉那個 Secret，或取消上面的勾選。</li></ol></details>`;
  const f=$('#aiPaidForm');
  if(!isAdmin()){ f.querySelectorAll('input,select,button').forEach(x=>x.disabled=true); return; }
  f.onsubmit=e=>{ e.preventDefault(); busy(f.querySelector('[type=submit]'),async()=>{
    const r=await api('ai/settings',{method:'PUT',body:{enabled:f.enabled.checked,order:f.order.value.split(','),daily_usd:+f.daily_usd.value,monthly_usd:+f.monthly_usd.value}});
    renderAi(r); toast('已儲存 AI 設定'); }); };
}
/* 舊圖片補縮圖：在瀏覽器把原圖縮小後上傳（伺服器無法縮圖） */
$('#btnThumbs').onclick=e=>busy(e.target,async()=>{
  const bad=new Set(); let done=0;
  for(;;){
    const r=await api('images/missing-thumbs'), ids=r.ids.filter(id=>!bad.has(id));
    if(!ids.length) break;
    let k=0;
    for(const id of ids){
      k++;
      try{ const res=await fetch(imgUrl(id),{credentials:'same-origin'}); if(!res.ok) throw new Error(res.status);
        await api('images/'+encodeURIComponent(id)+'/thumb',{method:'PUT',raw:await makeThumb(await loadImageFile(await res.blob()))}); done++; }
      catch(x){ bad.add(id); }
      $('#thumbStat').textContent=`已完成 ${done} 張，剩下約 ${Math.max(0,r.left-k)} 張…`;
    }
  }
  $('#thumbStat').textContent=`完成：產生 ${done} 張縮圖${bad.size?`，${bad.size} 張無法處理`:''}。`; renderBackups();
});
/* 清空資料庫：一定要先下載備份，並親手輸入確認文字 */
const WIPE_PHRASE='清空資料庫';
const dlCardsJson=()=>download(`名片資料_清空前備份_${today()}.json`,JSON.stringify({version:2,exportedAt:new Date().toISOString(),cards:stripMeta(sortById(cards))},null,1),'application/json');
$('#btnWipe').onclick=e=>busy(e.target,async()=>{
  const n=await api('wipe');
  const m=openModal(`<h2>清空資料庫</h2><div class="body wipe-box">
    <div class="notice warn">這個動作會刪除「${esc(n.org||'')}」所有人看到的客戶資料，請小心操作。其他企業的資料不受影響。</div>
    <p><b>會刪除：</b></p><ul><li>本公司的客戶名片 ${n.cards} 張（包含標籤）</li><li>掃描暫存 ${n.batches} 個批次、${n.items} 張暫存名片（暫存不在備份裡，清空後無法還原）</li></ul>
    <p><b>會保留：</b>所有帳號與密碼、備份紀錄、操作紀錄。</p>
    <p><b>步驟 1</b>　先把目前的名片下載到電腦保存：<br><button class="btn" data-dl>下載名片備份（JSON）</button> <span class="muted" data-dlok></span></p>
    <p><b>步驟 2</b>　<label><input type="checkbox" data-img> 一併刪除本公司客戶名片的圖片（${n.images} 張，刪除後<b>無法復原</b>；不勾選則圖片保留，還原備份後名片圖片仍在）</label></p>
    <p><b>步驟 3</b>　請輸入「<b>${WIPE_PHRASE}</b>」確認：<br><input data-ph autocomplete="off" placeholder="${WIPE_PHRASE}"></p>
  </div><div class="foot"><button class="btn" data-n>取消</button><button class="btn danger" data-y disabled>確定清空</button></div>`,1);
  let dl=false; const y=m.querySelector('[data-y]'), ph=m.querySelector('[data-ph]');
  const upd=()=>{ y.disabled=!(dl&&ph.value.trim()===WIPE_PHRASE); };
  m.querySelector('[data-dl]').onclick=()=>{ dlCardsJson(); dl=true; m.querySelector('[data-dlok]').textContent='✓ 已下載'; upd(); };
  ph.oninput=upd;
  m.querySelector('[data-n]').onclick=()=>m.remove();
  y.onclick=()=>busy(y,async()=>{
    const r=await api('wipe',{method:'POST',body:{confirm:ph.value.trim(),images:m.querySelector('[data-img]').checked}});
    m.remove();
    const d=openModal(`<h2>已清空</h2><div class="body">已刪除名片 ${r.cards} 張、暫存批次 ${r.batches} 個${r.imagesDeleted?`、圖片 ${r.images} 張`:''}。<br>清空前的備份已存在「備份」清單（類型：清空前），需要時可以還原。</div><div class="foot"><button class="btn pri" data-x>確定</button></div>`,1);
    d.dataset.locked='1'; d.querySelector('[data-x]').onclick=()=>location.reload();
  });
});
$('#btnBackupNow').onclick=e=>busy(e.target,async()=>{ const r=await api('backups',{method:'POST',body:{}}); await renderBackups(); toast(`已備份 ${r.count} 筆`); });

function parseCsv(text){
  const rows=[];let row=[],cell='',q=false;
  for(let i=0;i<text.length;i++){const ch=text[i];
    if(q){ if(ch==='"'){ if(text[i+1]==='"'){cell+='"';i++} else q=false } else cell+=ch; }
    else if(ch==='"') q=true; else if(ch===','){row.push(cell);cell=''} else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&text[i+1]==='\n')i++; row.push(cell);rows.push(row);row=[];cell=''} else cell+=ch;
  }
  if(cell!==''||row.length){row.push(cell);rows.push(row)}
  return rows;
}
function cardsFromCsv(text,idxOverride){
  const rows=parseCsv(text.replace(/^﻿/,''));
  if(rows.length<2) throw new Error('CSV 沒有資料');
  const idx=idxOverride||csvHeaderMap(rows[0]).idx;
  if(idx[0]<0) throw new Error('找不到「名片編號」欄位（也可以寫成：'+CSV_ALIASES.id.slice(1).join('、')+'）。請確認第一列是欄位標題。');
  // 檔案裡沒有的欄位不帶（不是空白），伺服器會保留系統原本的資料，不會被清空（rules.md §6-5）
  return rows.slice(1).map(r=>{const d={}; CSV_KEYS.forEach((k,i)=>{ if(idx[i]>=0) d[k]=(r[idx[i]]||'').trim(); });
    ROLE_FIELDS.forEach(f=>{ if(d[f.k]!==undefined) d[f.k]=d[f.k]&&!/^(0|n|no|否|false|x)$/i.test(d[f.k])?'V':''; });
    d.id=String(d.id||'').replace(/^="?|"$/g,''); return d;})
    .filter(d=>d.id && CSV_KEYS.slice(1).some(k=>d[k]));
}
$('#fileImport').onchange=e=>{
  const f=e.target.files[0]; if(!f) return;
  if(!uploadOk([f],['import'])){ e.target.value=''; return; }
  const rd=new FileReader();
  rd.onload=async()=>{
    e.target.value='';
    let list;
    try{
      let txt=new TextDecoder('utf-8').decode(rd.result);
      if(txt.includes('\ufffd')){ try{ txt=new TextDecoder('big5').decode(rd.result); }catch(x){} }   // Excel 存的 Big5 CSV
      if(/\.json$/i.test(f.name)||/^\s*[\[{]/.test(txt)){ const d=JSON.parse(txt); list=Array.isArray(d)?d:d.cards; if(!Array.isArray(list)) throw new Error('JSON 裡找不到 cards'); }
      else {
        // 標題有不認得的欄位時先請使用者對應，避免資料默默不見
        const rows=parseCsv(txt.replace(/^﻿/,'')), map=rows.length?csvHeaderMap(rows[0]):null;
        let idx=null; if(map&&map.unknown.length){ idx=await csvMapDialog(map,rows[1]); if(!idx) return; }
        list=cardsFromCsv(txt,idx);
        const got=(idx||map.idx).map((c,i)=>c>=0?CSV_HEAD[i].replace(/\n/g,''):'').filter(Boolean);
        list._cols=`讀到的欄位：${got.join('、')}。\n檔案裡沒有的欄位，系統原本的資料會保留。`;
      }
    }catch(x){ alertBox('無法讀取檔案：'+x.message); return; }
    if(list.length>UPLOAD_RULES.import.maxRows){ alertBox(`無法匯入：\n檔案有 ${list.length} 筆名片，一次最多匯入 ${UPLOAD_RULES.import.maxRows} 筆，請分成幾個檔案分次匯入。`); return; }
    const colNote=list._cols||''; list=stripMeta(list);
    const exists=new Set(cards.map(c=>c.id)), upd=list.filter(c=>exists.has(c.id)).length;
    confirmBox(`檔案中有 ${list.length} 筆名片：新增 ${list.length-upd} 筆、更新 ${upd} 筆。\n${colNote?colNote+'\n':''}匯入前系統會先自動備份。`,()=>doImport(list,false),'確定匯入');
  };
  rd.readAsArrayBuffer(f);
};
function doImport(list,skipInvalid){
  busy(null,async()=>{
    try{
      const r=await api('cards/import',{method:'POST',body:{cards:list,skipInvalid}});
      cardVersion=0; await loadCards(true);
      alertBox(`匯入完成：新增 ${r.added} 筆、更新 ${r.updated} 筆${r.skipped?`、略過有誤 ${r.skipped} 筆`:''}。`);
    }catch(x){
      if(x.data&&x.data.errors){ confirmBox(`有 ${x.data.errorCount} 筆資料有誤：\n${x.data.errors.slice(0,10).join('\n')}${x.data.errorCount>10?'\n…':''}\n\n要略過這些、只匯入正確的嗎？`,()=>doImport(list,true),'略過並匯入'); }
      else throw x;
    }
  });
}

/* ============ 操作紀錄 ============ */
const auditLV=ListView($('#auditList'),{id:'audit',title:'操作紀錄',sort:{k:'at',dir:-1},empty:'尚無紀錄',cols:[
  {k:'at',label:'時間',nw:1,val:l=>fmtTime(l.at),sort:l=>l.at||''},{k:'email',label:'使用者'},{k:'action',label:'動作',val:l=>ACTION_NAMES[l.action]||l.action},{k:'target',label:'對象'}]});
async function renderAudit(){
  try{
    const r=await api('audit');
    auditLV.set(r.logs,true);
  }catch(e){ alertBox(e.message); }
}
$('#btnAuditReload').onclick=renderAudit;

document.addEventListener('DOMContentLoaded',()=>{
  const vb=$('#verBtn'); vb.innerHTML=`v${esc(APP_VERSION)}<small>${esc(APP_DATE)}</small>`; vb.onclick=showChangelog;
  boot();
});
function showChangelog(){
  const m=openModal(`<h2>版本更新紀錄（目前 v${esc(APP_VERSION)}，${esc(APP_DATE)} 修改）</h2><div class="body changelog">${CHANGELOG.map(r=>`<h3>v${esc(r.v)} <span class="muted">${esc(r.date)}</span></h3><ul>${r.items.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`).join('')}</div><div class="foot"><button class="btn pri" data-x>關閉</button></div>`);
  m.querySelector('[data-x]').onclick=()=>m.remove();
}
