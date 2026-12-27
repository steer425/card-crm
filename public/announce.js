'use strict';
/* 系統公告（畫面，v1.27.0，rules.md §20）。伺服器：lib/announce.js。所有人看發布中的公告；系統管理員可新增、修改、下架、刪除、還原 */
const ANN_DAY=86400000, ANN_DAYS=3;   // 預設發布三天
let annRows=[], annSkew=0, annLv=null;
const annNow=()=>Date.now()+annSkew;
const annState=r=>r.deleted?'已刪除':annNow()<r.start_at?'排程中':annNow()<r.end_at?'發布中':'已下架';
const annCls={'發布中':'st-green','排程中':'st-blue','已下架':'st-gray','已刪除':'st-red'};
const annRead=()=>Array.isArray(prefs.ann_read)?prefs.ann_read:[];
const annLive=()=>annRows.filter(r=>annState(r)==='發布中').sort((a,b)=>b.start_at-a.start_at);
const annUnread=()=>annLive().filter(r=>!annRead().includes(r.id));
async function annLoad(){ const r=await api('announcements'+(isAdmin()?'?all=1':'')); annRows=r.rows; annSkew=r.now-Date.now(); annAt=Date.now(); annDraw(); }
async function annMark(ids){ const s=[...new Set([...ids,...annRead()])].slice(0,200); if(ids.some(i=>!annRead().includes(i))) await savePref('ann_read',s); annDraw(); }

function annDraw(){
  const un=annUnread(), b=$('#annBadge'); b.textContent=un.length; b.classList.toggle('hidden',!un.length);
  const bar=$('#annBar'), a=un[0]; bar.classList.toggle('hidden',!a);
  if(a){ bar.innerHTML=`📢 <b>${esc(a.title)}</b><button type="button" class="btn sm" data-see>查看</button><button type="button" class="btn sm" data-ok>知道了</button>`;
    bar.querySelector('[data-see]').onclick=()=>annShow(a); bar.querySelector('[data-ok]').onclick=()=>annMark([a.id]).catch(e=>alertBox(e.message)); }
  if(!annLv) annLv=ListView($('#annList'),{id:'announcements',title:'系統公告',empty:'目前沒有公告',cols:[
    {k:'title',label:'標題',lock:1,html:r=>`<span class="${annState(r)==='發布中'&&!annRead().includes(r.id)?'ann-new':''}">${esc(r.title)}</span>`},
    {k:'state',label:'狀態',val:annState,html:r=>`<span class="st ${annCls[annState(r)]}">${annState(r)}</span>`},
    {k:'kind',label:'類型',m:1,val:r=>r.kind==='release'?'版本更新':'一般公告'},
    {k:'start_at',label:'發布時間',val:r=>fmtTime(r.start_at),sort:r=>r.start_at},
    {k:'end_at',label:'下架時間',m:1,val:r=>fmtTime(r.end_at),sort:r=>r.end_at},
    {k:'body',label:'內容',hide:1}],
    onRow:annShow,
    actions:isAdmin()?r=>r.deleted?`<button class="btn sm" data-an="restore" data-id="${esc(r.id)}">還原</button>`:
      `<button class="btn sm" data-an="edit" data-id="${esc(r.id)}">編輯</button> ${annState(r)==='已下架'?`<button class="btn sm" data-an="again" data-id="${esc(r.id)}">再發布 ${ANN_DAYS} 天</button>`:`<button class="btn sm" data-an="down" data-id="${esc(r.id)}">下架</button>`} <button class="btn sm danger" data-an="del" data-id="${esc(r.id)}">刪除</button>`:null});
  const f=$('#annFilter').value; $('#annFilter').classList.toggle('hidden',!isAdmin()); $('#annAdd').classList.toggle('hidden',!isAdmin());
  annLv.set([...annRows].sort((x,y)=>y.start_at-x.start_at).filter(r=>!isAdmin()?annState(r)==='發布中':f?annState(r)===f:!r.deleted));
}
function annShow(r){
  const m=openModal(`<h2>${esc(r.title)}</h2><div class="body"><p class="muted" style="margin-top:0">${fmtTime(r.start_at)} ～ ${fmtTime(r.end_at)}</p><div class="ann-body">${esc(r.body)}</div></div><div class="foot"><button class="btn pri" data-x>關閉</button></div>`);
  m.querySelector('[data-x]').onclick=()=>m.remove(); if(annState(r)==='發布中') annMark([r.id]).catch(()=>{}); }
const annLocal=t=>{ const d=new Date(t), p=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
function annForm(r){
  const s0=r?r.start_at:annNow(), m=openModal(`<h2>${r?'編輯公告':'新增公告'}</h2><div class="body"><div class="grid">
    <div class="span3"><label for="anT">標題 *</label><input type="text" id="anT" maxlength="100" value="${esc(r?.title)}"></div>
    <div class="span3"><label for="anB">內容 *</label><textarea id="anB" rows="8" maxlength="5000">${esc(r?.body)}</textarea></div>
    <div><label for="anS">發布時間</label><input type="datetime-local" id="anS" value="${annLocal(s0)}"></div>
    <div><label for="anE">下架時間（預設 ${ANN_DAYS} 天後）</label><input type="datetime-local" id="anE" value="${annLocal(r?r.end_at:s0+ANN_DAYS*ANN_DAY)}"></div>
    </div><div class="err" id="anErr" role="alert"></div></div><div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>${r?'儲存':'發布'}</button></div>`);
  m.dataset.locked='1'; const q=s=>m.querySelector(s); let own=!!r; const s1=q('#anS').value, e1=q('#anE').value;
  q('#anE').oninput=()=>{ own=true; }; q('#anS').oninput=()=>{ const t=+new Date(q('#anS').value); if(!own&&t) q('#anE').value=annLocal(t+ANN_DAYS*ANN_DAY); };
  q('[data-n]').onclick=()=>m.remove();
  q('[data-y]').onclick=()=>busy(q('[data-y]'),async()=>{
    // 時間沒有改就送原本的值，不會因為畫面只到「分」而少掉秒數
    const st=q('#anS').value===s1?s0:+new Date(q('#anS').value), en=r&&q('#anE').value===e1?r.end_at:!own?st+ANN_DAYS*ANN_DAY:+new Date(q('#anE').value);
    const b={title:q('#anT').value.trim(),body:q('#anB').value.trim(),start_at:st,end_at:en,rev:r?.rev};
    const err=!b.title?'請填標題':!b.body?'請填內容':!(st&&en)?'請填發布與下架時間':en<=st?'下架時間要晚於發布時間':''; if(err){ q('#anErr').textContent=err; return; }
    await api('announcements'+(r?'/'+r.id:''),{method:r?'PUT':'POST',body:b}); m.remove(); toast(r?'公告已儲存':'公告已建立'); await annLoad(); });
}
// 每 60 秒同步時呼叫：每 5 分鐘才向伺服器要一次；中間到期的公告由 annDraw 依時間收起
let annAt=0;
function annSync(){ if(Date.now()-annAt<300000){ if(annLv) annDraw(); return; } annLoad().catch(()=>{}); }
function annInit(){   // 進入主畫面、載入 prefs 之後呼叫一次
  $('#annAdd').onclick=()=>annForm(); $('#annFilter').onchange=annDraw;
  $('#annList').addEventListener('click',e=>{ const b=e.target.closest('[data-an]'); if(!b) return; const r=annRows.find(x=>x.id===b.dataset.id), a=b.dataset.an; if(!r) return;
    const put=x=>busy(b,async()=>{ await api('announcements/'+r.id,{method:'PUT',body:{title:r.title,body:r.body,start_at:r.start_at,end_at:r.end_at,rev:r.rev,...x}}); await annLoad(); });
    if(a==='edit') annForm(r);
    if(a==='again') put({start_at:annNow(),end_at:annNow()+ANN_DAYS*ANN_DAY});
    if(a==='down') confirmBox(`確定下架「${r.title}」？使用者會立刻看不到。`,()=>put({start_at:Math.min(r.start_at,annNow()-1),end_at:annNow()}),'確定下架');
    if(a==='del') confirmBox(`確定刪除「${r.title}」？之後可以在「已刪除」裡還原。`,()=>busy(b,async()=>{ await api('announcements/'+r.id,{method:'DELETE'}); await annLoad(); }));
    if(a==='restore') busy(b,async()=>{ await api('announcements/'+r.id+'/restore',{method:'POST',body:{}}); await annLoad(); }); });
  return annLoad();
}
