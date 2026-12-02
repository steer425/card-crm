'use strict';
/* 歷史資料匯入：
   步驟 1：上傳 PDF（或圖片），每頁可有多張名片 → 自動找出每張名片（可手動調整）→ 切開、校正後存成一個暫存批次
   步驟 2：上傳名片資料（CSV 或 Excel），與暫存影像一一對照（依順序，或依影像辨識結果自動對照），確認後存檔
   每筆存檔前都會檢查系統裡是否已有同一人（Email、手機、姓名＋公司、名片編號），有的話提示合併。
   依賴 app.js、showcase.js、imgfix.js、organize.js、scan.js（ocrItem）的全域函式。 */

/* ---------- PDF ---------- */
let pdfjsLib=null;
async function loadPdfjs(){
  if(!pdfjsLib){ pdfjsLib=await import('/vendor/pdfjs/pdf.min.js'); pdfjsLib.GlobalWorkerOptions.workerSrc='/vendor/pdfjs/pdf.worker.min.js'; }
  return pdfjsLib;
}
const HS_PREVIEW_DPI=100, HS_CUT_DPI=220;
// 頁面來源：{kind:'pdf', doc, n} 或 {kind:'img', file}；畫成指定 dpi 的 canvas
async function hsRender(src,dpi){
  if(src.kind==='pdf'){
    const page=await src.doc.getPage(src.n), vp=page.getViewport({scale:dpi/72});
    const c=document.createElement('canvas'); c.width=Math.round(vp.width); c.height=Math.round(vp.height);
    const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height);
    await page.render({canvasContext:g,viewport:vp}).promise; page.cleanup(); return c;
  }
  const img=await loadImageFile(src.file), c=document.createElement('canvas');
  const sc=dpi===HS_PREVIEW_DPI?Math.min(1,1200/Math.max(img.naturalWidth,img.naturalHeight)):1;
  c.width=Math.round(img.naturalWidth*sc); c.height=Math.round(img.naturalHeight*sc);
  const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height); g.drawImage(img,0,0,c.width,c.height); return c;
}

/* ---------- 找出頁面上的每張名片 ----------
   掃描頁背景是白色、名片也是白色，所以用「有印刷內容的範圍」來找：先用直向空白切出欄，
   每欄依名片高度（欄寬 ÷ 1.66）估計張數，再在預期分界附近找最空白的那一列切開，最後縮到內容範圍並留邊。
   回傳的框以頁面比例（0~1）表示。 */
function hsDetect(c,pxPerMm){
  const w=c.width, h=c.height, g=c.getContext('2d',{willReadFrequently:true}), p=g.getImageData(0,0,w,h).data;
  const gray=new Uint8Array(w*h); for(let i=0;i<w*h;i++) gray[i]=(p[i*4]*77+p[i*4+1]*150+p[i*4+2]*29)>>8;
  const mm=pxPerMm, ink=t=>{ const a=new Uint8Array(w*h); for(let i=0;i<w*h;i++) a[i]=gray[i]<t?1:0; return a; };
  const A=ink(245), E=ink(250);
  const runs=(prof,min,gap)=>{ const segs=[]; let s=-1,e=-1,z=0;
    for(let i=0;i<prof.length;i++){ if(prof[i]>min){ if(s<0) s=i; z=0; e=i; } else if(s>=0&&++z>=gap){ segs.push([s,e]); s=-1; z=0; } }
    if(s>=0) segs.push([s,e]); return segs; };
  // 頁面四周 3mm 常有掃描器邊框陰影，略過
  const mx=Math.round(3*mm), colProf=new Uint32Array(w);
  for(let y=mx;y<h-mx;y++) for(let x=mx;x<w-mx;x++) colProf[x]+=A[y*w+x];
  const cols=runs(colProf,2,Math.round(2*mm)).filter(([s,e])=>e-s>30*mm);
  const boxes=[];
  for(const [cs,ce] of cols){
    const prof=new Uint32Array(h); for(let y=mx;y<h-mx;y++){ let n=0; for(let x=cs;x<=ce;x++) n+=A[y*w+x]; prof[y]=n; }
    let top=-1,bot=-1; for(let y=0;y<h;y++) if(prof[y]>2){ if(top<0) top=y; bot=y; }
    if(top<0) continue;
    const ch=(ce-cs)/1.66, n=Math.max(1,Math.round((bot-top)/ch)), r=Math.round(mm/2);
    const sm=new Float64Array(h); for(let y=0;y<h;y++){ let s=0; for(let k=-r;k<=r;k++){ const yy=y+k; if(yy>=0&&yy<h) s+=prof[yy]; } sm[y]=s; }
    const b=[top];
    for(let k=1;k<n;k++){ const ex=top+k*(bot-top)/n, rr=0.25*ch; let best=-1,bv=Infinity;
      for(let y=Math.max(0,Math.round(ex-rr));y<Math.min(h,Math.round(ex+rr));y++) if(sm[y]<bv){ bv=sm[y]; best=y; }
      b.push(best); }
    b.push(bot);
    for(let k=0;k<n;k++){
      let x0=Infinity,x1=-1,y0=Infinity,y1=-1;
      for(let y=b[k];y<=b[k+1];y++){ let rowN=0; for(let x=cs;x<=ce;x++) if(E[y*w+x]){ rowN++; if(x<x0) x0=x; if(x>x1) x1=x; } if(rowN>1){ if(y<y0) y0=y; y1=y; } }
      if(x1<0||y1<0||(x1-x0)<15*mm||(y1-y0)<10*mm) continue;
      const pad=1.5*mm;
      boxes.push({x:Math.max(0,x0-pad)/w,y:Math.max(0,y0-pad)/h,w:Math.min(w,x1-x0+2*pad)/w,h:Math.min(h,y1-y0+2*pad)/h});
    }
  }
  return boxes;
}
// 固定格線：把有內容的範圍平均切成 rows × cols
function hsGrid(c,rows,cols){
  const w=c.width,h=c.height,p=c.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data;
  let x0=w,x1=0,y0=h,y1=0; const st=Math.max(1,Math.round(w/400));
  for(let y=0;y<h;y+=st) for(let x=0;x<w;x+=st){ const i=(y*w+x)*4; if(p[i]+p[i+1]+p[i+2]<720){ if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y; } }
  if(x1<=x0||y1<=y0){ x0=0;y0=0;x1=w;y1=h; }
  const out=[], cw=(x1-x0)/cols, rh=(y1-y0)/rows;
  for(let r=0;r<rows;r++) for(let k=0;k<cols;k++) out.push({x:(x0+k*cw)/w,y:(y0+r*rh)/h,w:cw/w,h:rh/h});
  return out;
}
// 排序：row＝先由左到右再往下；col＝先由上到下再往右
function hsSort(boxes,order){
  if(!boxes.length) return boxes;
  const a=order==='col'?'x':'y', b=order==='col'?'y':'x', sz=order==='col'?'w':'h';
  const med=[...boxes].map(o=>o[sz]).sort((p,q)=>p-q)[boxes.length>>1];
  const s=[...boxes].sort((p,q)=>(p[a]+p[sz]/2)-(q[a]+q[sz]/2)), lines=[];
  for(const o of s){ const c=o[a]+o[sz]/2, L=lines[lines.length-1]; if(L&&Math.abs(c-L.c)<med*0.5) L.items.push(o); else lines.push({c,items:[o]}); }
  return lines.flatMap(L=>L.items.sort((p,q)=>p[b]-q[b]));
}

/* ---------- 步驟 1：頁面預覽與切割 ---------- */
let hsPages=[];   // {src, url(預覽圖), boxes:[{x,y,w,h}], aspect, back(是否為背面頁)}
let hsFileName='';
function hsOpt(){ return {mode:$('#hsMode').value,rows:Math.max(1,Math.min(12,+$('#hsRows').value||5)),cols:Math.max(1,Math.min(6,+$('#hsCols').value||2)),order:$('#hsOrder').value,back:$('#hsBack').value}; }
async function hsLoadFiles(files){
  hsPages=[]; hsFileName=files[0]?files[0].name:''; hsDraw(); $('#hsStat').textContent='讀取中…';
  try{
    for(const f of files){
      if(/pdf$/i.test(f.type)||/\.pdf$/i.test(f.name)){
        const lib=await loadPdfjs();
        const doc=await lib.getDocument({data:new Uint8Array(await f.arrayBuffer()),wasmUrl:'/vendor/pdfjs/wasm/',isEvalSupported:false}).promise;
        const maxP=UPLOAD_RULES.pdf.maxPages-hsPages.length;
        let from=1, to=doc.numPages;
        if(doc.numPages>maxP){   // 頁數太多：分段處理，讓使用者選這次的頁數範圍
          $('#hsStat').textContent='';
          const r=await rangeDialog({total:doc.numPages,max:Math.max(1,maxP),unit:'頁',what:'PDF 頁數'});
          if(!r){ doc.destroy(); hsPages=[]; hsDraw(); return; }
          [from,to]=r; hsFileName+=`（第 ${from}～${to} 頁）`;
        }
        for(let n=from;n<=to;n++) hsPages.push({src:{kind:'pdf',doc,n},boxes:[]});
      } else if(/^image\//.test(f.type)) hsPages.push({src:{kind:'img',file:f},boxes:[]});
    }
    if(!hsPages.length) throw new Error('請選擇 PDF 或 JPG／PNG 檔');
    for(let i=0;i<hsPages.length;i++){
      $('#hsStat').textContent=`分析第 ${i+1} / ${hsPages.length} 頁…`;
      const c=await hsRender(hsPages[i].src,HS_PREVIEW_DPI);
      hsPages[i].aspect=c.height/c.width; hsPages[i].canvas=c;
      hsPages[i].url=URL.createObjectURL(await new Promise(r=>c.toBlob(r,'image/jpeg',0.8)));
    }
    hsRedetect();
  }catch(e){ hsPages=[]; hsDraw(); $('#hsStat').textContent=''; alertBox('無法讀取檔案：'+e.message); }
}
function hsRedetect(){
  const o=hsOpt();
  hsPages.forEach((pg,i)=>{
    pg.back=o.back!=='none'&&i%2===1;
    const c=pg.canvas; if(!c) return;
    const pxmm=pg.src.kind==='pdf'?HS_PREVIEW_DPI/25.4:c.width/(c.width>c.height?297:210);
    let b=o.mode==='grid'?hsGrid(c,o.rows,o.cols):hsDetect(c,pxmm);
    if(o.mode!=='grid'&&!b.length) b=[{x:0,y:0,w:1,h:1}];
    pg.boxes=b;
  });
  hsSortAll(); hsDraw();
}
function hsSortAll(){ const o=hsOpt(); hsPages.forEach(pg=>{ pg.boxes=hsSort(pg.boxes,o.order); }); }
// 背面頁：依位置找對應的正面（翻面掃描時左右相反）
function hsBackOf(front,i){
  const o=hsOpt(), pg=hsPages[i+1]; if(o.back==='none'||!pg||!pg.back) return null;
  const cx=front.x+front.w/2, cy=front.y+front.h/2, tx=o.back==='mirror'?1-cx:cx;
  let best=null,bd=Infinity; for(const b of pg.boxes){ const d=Math.hypot(b.x+b.w/2-tx,b.y+b.h/2-cy); if(d<bd){ bd=d; best=b; } }
  return bd<Math.max(front.w,front.h)*0.6?best:null;
}
function hsCount(){ return hsPages.reduce((n,pg)=>n+(pg.back?0:pg.boxes.length),0); }
function hsDraw(){
  const box=$('#hsPages'), o=hsOpt();
  $('#hsGridOpt').classList.toggle('hidden',o.mode!=='grid');
  if(!hsPages.length){ box.innerHTML=''; $('#hsSplit').disabled=true; $('#hsStat').textContent=''; return; }
  let seq=0;
  box.innerHTML=hsPages.map((pg,i)=>`<div class="hs-page ${pg.back?'back':''}" data-pg="${i}">
    <div class="hs-ptitle">第 ${i+1} 頁${pg.back?'（背面）':''}　<span class="muted">${pg.back?'背面會依位置自動對到前一頁的正面':`${pg.boxes.length} 張`}</span></div>
    <div class="hs-canvas" style="aspect-ratio:${1/(pg.aspect||1.414)}"><img src="${pg.url||''}" alt="" draggable="false">
    ${pg.boxes.map((b,j)=>`<div class="hs-box" style="left:${b.x*100}%;top:${b.y*100}%;width:${b.w*100}%;height:${b.h*100}%"><span class="hs-n">${pg.back?'背':++seq}</span><button type="button" class="hs-x" data-pg="${i}" data-bx="${j}" title="移除這個框">×</button></div>`).join('')}</div></div>`).join('');
  const n=hsCount();
  $('#hsStat').textContent=`共 ${hsPages.length} 頁，找到 ${n} 張名片。框不對時：按 × 移除，或在頁面上拖拉畫出新的框。`;
  $('#hsSplit').disabled=!n;
}
// 移除框、拖拉新增框
$('#hsPages').addEventListener('click',e=>{ const x=e.target.closest('.hs-x'); if(!x) return; hsPages[+x.dataset.pg].boxes.splice(+x.dataset.bx,1); hsDraw(); });
$('#hsPages').addEventListener('pointerdown',e=>{
  const cv=e.target.closest('.hs-canvas'); if(!cv||e.target.closest('.hs-x')||e.button) return;
  e.preventDefault(); const i=+cv.parentElement.dataset.pg, r=cv.getBoundingClientRect();
  const p0={x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height}, d=document.createElement('div'); d.className='hs-box drawing'; cv.appendChild(d);
  const cur=ev=>{ const x=Math.min(1,Math.max(0,(ev.clientX-r.left)/r.width)), y=Math.min(1,Math.max(0,(ev.clientY-r.top)/r.height));
    return {x:Math.min(x,p0.x),y:Math.min(y,p0.y),w:Math.abs(x-p0.x),h:Math.abs(y-p0.y)}; };
  const mv=ev=>{ const b=cur(ev); Object.assign(d.style,{left:b.x*100+'%',top:b.y*100+'%',width:b.w*100+'%',height:b.h*100+'%'}); };
  const up=ev=>{ removeEventListener('pointermove',mv); removeEventListener('pointerup',up); const b=cur(ev); d.remove();
    if(b.w*r.width>25&&b.h*r.height>15){ hsPages[i].boxes.push(b); hsPages[i].boxes=hsSort(hsPages[i].boxes,hsOpt().order); hsDraw(); } };
  addEventListener('pointermove',mv); addEventListener('pointerup',up);
});
$('#hsFile').onchange=e=>{ const f=[...e.target.files]; e.target.value=''; if(f.length&&uploadOk(f,['pdf','image'],{maxFiles:30})) hsLoadFiles(f); };
['#hsMode','#hsRows','#hsCols','#hsBack'].forEach(s=>$(s).addEventListener('change',hsRedetect));
$('#hsOrder').addEventListener('change',()=>{ hsSortAll(); hsDraw(); });
$('#hsReset').onclick=hsRedetect;

function hsCrop(c,b,padMm,pxmm){
  const pad=padMm*pxmm, x=Math.max(0,b.x*c.width-pad), y=Math.max(0,b.y*c.height-pad);
  const w=Math.min(c.width-x,b.w*c.width+2*pad), h=Math.min(c.height-y,b.h*c.height+2*pad);
  const o=document.createElement('canvas'); o.width=Math.round(w); o.height=Math.round(h);
  o.getContext('2d').drawImage(c,x,y,w,h,0,0,o.width,o.height); return o;
}
// 校正：在留了邊的裁切圖上找名片邊緣並轉正；找不到邊緣（白底白卡）就用內容範圍
function hsFix(crop){ try{ const r=ImgFix.autoCorrect(crop); if(r.cropped&&r.canvas.width*r.canvas.height>crop.width*crop.height*0.5) return r.canvas; }catch(e){} return crop.height>crop.width?ImgFix.rotateCanvas(crop,90):crop; }
$('#hsSplit').onclick=()=>busy($('#hsSplit'),async()=>{
  const total=hsCount(); if(!total) return;
  if(total>UPLOAD_RULES.pdf.maxCards){ alertBox(`這次共 ${total} 張名片，一次最多切 ${UPLOAD_RULES.pdf.maxCards} 張。\n請重新上傳 PDF 並選較少的頁數（分幾次處理），或移除不要的框。`); return; }
  const want=$('#hsBatchId').value.trim();
  const note=('歷史資料：'+hsFileName).slice(0,200);
  const b=(await api('scan/batches',{method:'POST',body:{id:want,note,private:1}})).batch;
  const prog=$('#hsProg'); prog.classList.remove('hidden');
  let done=0, fail=0;
  for(let i=0;i<hsPages.length;i++){
    const pg=hsPages[i]; if(pg.back||!pg.boxes.length) continue;
    const c=await hsRender(pg.src,HS_CUT_DPI), pxmm=pg.src.kind==='pdf'?HS_CUT_DPI/25.4:c.width/(c.width>c.height?297:210);
    const bp=hsPages[i+1]&&hsPages[i+1].back?{pg:hsPages[i+1],c:await hsRender(hsPages[i+1].src,HS_CUT_DPI)}:null;
    for(const bx of pg.boxes){
      prog.firstElementChild.style.width=Math.round(done/total*100)+'%'; prog.lastElementChild.textContent=`切割並上傳第 ${done+1} / ${total} 張…`;
      try{
        const raw=hsCrop(c,bx,2,pxmm), front=await uploadCardImage(hsFix(raw),raw);
        let back='';
        const bb=bp&&hsBackOf(bx,i); if(bb){ const rb=hsCrop(bp.c,bb,2,pxmm); back=(await uploadCardImage(hsFix(rb),rb)).id; }
        await api('scan/batches/'+encodeURIComponent(b.id)+'/items',{method:'POST',body:{front:front.id,back}});
      }catch(e){ fail++; console.warn('上傳失敗',e); }
      done++;
    }
  }
  prog.classList.add('hidden');
  try{ lsSet(LAST_BATCH_KEY,b.id); }catch(e){}
  hsPages=[]; hsDraw();
  await hsLoadBatches(b.id);
  alertBox(`已把 ${done-fail} 張名片存進暫存批次「${b.id}」。${fail?`\n有 ${fail} 張上傳失敗，請再試一次。`:''}\n\n下一步：在「步驟 2」上傳這批名片的資料（CSV 或 Excel）來對照。`);
  $('#hsStep2').scrollIntoView({behavior:'smooth',block:'start'});
});

/* ---------- 讀取 CSV／Excel ---------- */
async function readXlsx(buf){
  const u8=new Uint8Array(buf), dv=new DataView(buf); let e=u8.length-22;
  while(e>=0&&dv.getUint32(e,true)!==0x06054b50) e--;
  if(e<0) throw new Error('不是有效的 Excel（.xlsx）檔');
  const files={}; let p=dv.getUint32(e+16,true);
  for(let i=0;i<dv.getUint16(e+10,true);i++){
    const method=dv.getUint16(p+10,true), csize=dv.getUint32(p+20,true), nl=dv.getUint16(p+28,true), el=dv.getUint16(p+30,true), cl=dv.getUint16(p+32,true), off=dv.getUint32(p+42,true);
    const name=new TextDecoder().decode(u8.slice(p+46,p+46+nl));
    files[name]={method,csize,off}; p+=46+nl+el+cl;
  }
  const read=async name=>{ const f=files[name]; if(!f) return '';
    const lo=f.off, start=lo+30+dv.getUint16(lo+26,true)+dv.getUint16(lo+28,true), data=u8.slice(start,start+f.csize);
    if(f.method===0) return new TextDecoder().decode(data);
    if(f.method!==8) throw new Error('Excel 壓縮格式不支援');
    if(typeof DecompressionStream==='undefined') throw new Error('瀏覽器太舊，無法讀取 Excel，請改存成 CSV 再上傳');
    return await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text(); };
  const xml=s=>new DOMParser().parseFromString(s,'application/xml');
  const wb=xml(await read('xl/workbook.xml')), rels=xml(await read('xl/_rels/workbook.xml.rels'));
  const sh=wb.getElementsByTagName('sheet')[0]; if(!sh) throw new Error('Excel 裡沒有工作表');
  const rid=sh.getAttribute('r:id')||sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');
  let target=[...rels.getElementsByTagName('Relationship')].find(r=>r.getAttribute('Id')===rid)?.getAttribute('Target')||'worksheets/sheet1.xml';
  target=target.replace(/^\//,''); if(!target.startsWith('xl/')) target='xl/'+target;
  const ss=[...xml(await read('xl/sharedStrings.xml')||'<sst/>').getElementsByTagName('si')].map(si=>[...si.getElementsByTagName('t')].map(t=>t.textContent).join(''));
  const col=r=>{ let n=0; for(const ch of r.replace(/\d+/g,'')) n=n*26+ch.charCodeAt(0)-64; return n-1; };
  const rows=[];
  for(const row of xml(await read(target)).getElementsByTagName('row')){
    const out=[];
    for(const c of row.getElementsByTagName('c')){
      const t=c.getAttribute('t'), v=c.getElementsByTagName('v')[0], is=c.getElementsByTagName('is')[0];
      let val=t==='s'?ss[+(v?v.textContent:0)]:t==='inlineStr'?(is?[...is.getElementsByTagName('t')].map(x=>x.textContent).join(''):''):(v?v.textContent:'');
      out[c.getAttribute('r')?col(c.getAttribute('r')):out.length]=val??'';
    }
    rows[(+row.getAttribute('r')||rows.length+1)-1]=Array.from(out,x=>x??'');
  }
  return Array.from(rows,r=>r||[]);
}
// 依標題對應到系統欄位（標題與「名片資料管理」格式相同，空白與換行不計）
// 找標題列：前 10 列裡認得最多欄位標題的那一列（標題可用其他寫法，例如「姓名」「公司名稱/機構」，見 app.js 的 CSV_ALIASES）
function hsHeadRow(rows){
  let hi=-1, best=1;
  rows.slice(0,10).forEach((r,i)=>{ const n=csvHeaderMap(r).idx.filter(x=>x>=0).length; if(n>best){ best=n; hi=i; } });
  return hi;
}
function hsRowsToCards(rows,idxOverride){
  const hi=hsHeadRow(rows);
  if(hi<0) throw new Error('找不到標題列（第一列要有欄位名稱，例如「名片編號」「姓名」「公司」）');
  const idx=idxOverride||csvHeaderMap(rows[hi]).idx;
  return rows.slice(hi+1).map((r,i)=>{ const d={_row:hi+i+2}; CSV_KEYS.forEach((k,j)=>{ if(idx[j]>=0) d[k]=String(r[idx[j]]??'').trim(); });
    d.id=String(d.id||'').replace(/^="?|"$/g,''); ROLE_FIELDS.forEach(f=>{ d[f.k]=d[f.k]&&!/^(0|n|no|否|false)$/i.test(d[f.k])?'V':''; }); return d; })
    .filter(d=>['company','name','ename','email','mobile','tel'].some(k=>d[k]));
}

/* ---------- 步驟 2：對照、重複檢查、存檔 ---------- */
let hsBatch='', hsItems=[], hsRows=[], hsDataName='';
const hsMap=new Map();   // 暫存名片 id → 資料列索引（-1＝不對應）
const hsAct=new Map();   // 'it:<id>' 或 'row:<i>' → {act:'new'|'merge'|'skip', target:card id}
const hsDone=new Map();  // 同上 key → 存檔結果文字
async function hsLoadBatches(sel){
  const r=await api('scan/batches');
  const list=r.batches.filter(b=>b.pending>0||b.id===sel);
  const cur=sel||$('#hsBatchSel').value;
  $('#hsBatchSel').innerHTML='<option value="">（請選擇暫存批次）</option>'+list.map(b=>`<option value="${esc(b.id)}">${esc(b.id)}（待處理 ${b.pending} 張）${b.note?' '+esc(b.note.slice(0,30)):''}</option>`).join('');
  if(list.some(b=>b.id===cur)) $('#hsBatchSel').value=cur;
  await hsLoadItems();
}
async function hsLoadItems(){
  hsBatch=$('#hsBatchSel').value; hsItems=[];
  if(hsBatch){ const r=await api('scan/batches/'+encodeURIComponent(hsBatch)); hsItems=r.items.filter(i=>i.status==='pending'); }
  hsAutoMap(false); hsRender2();
}
const hsDigits=s=>String(s||'').replace(/\D/g,'').replace(/^886/,'0');
const hsMails=s=>String(s||'').toLowerCase().split(/[;；,，\s/]+/).filter(x=>x.includes('@'));
function hsRec(it){ const o=it.ocr||{}; return o.fields&&Object.keys(o.fields).length?o.fields:(o.src?it.data||{}:null); }
// 資料列與辨識結果的吻合分數
function hsScore(d,f){
  if(!f) return null; let s=0;
  if(hsMails(d.email).some(m=>hsMails(f.email).includes(m))) s+=3;
  const dm=hsDigits(d.mobile), fm=hsDigits(f.mobile)+' '+hsDigits(f.tel); if(dm.length>=8&&fm.includes(dm.slice(-8))) s+=3;
  const nm=x=>fzNorm(x); if(d.name&&nm(f.name)&&(nm(f.name).includes(nm(d.name))||nm(d.name).includes(nm(f.name)))) s+=3;
  if(d.ename&&f.ename&&nm(f.ename).includes(nm(d.ename))) s+=1;
  if(d.company&&f.company&&coNorm(d.company)&&(coNorm(f.company).includes(coNorm(d.company))||coNorm(d.company).includes(coNorm(f.company)))) s+=1;
  return s;
}
// 預設依順序對應；byRec＝依辨識結果，吻合度高的先配對，其餘依順序
function hsAutoMap(byRec){
  hsMap.clear(); hsAct.clear(); hsDone.clear();
  const used=new Set();
  if(byRec){
    const pairs=[]; hsItems.forEach(it=>{ const f=hsRec(it); if(f) hsRows.forEach((d,j)=>{ const s=hsScore(d,f); if(s>=3) pairs.push([s,it.id,j]); }); });
    pairs.sort((a,b)=>b[0]-a[0]); for(const [,id,j] of pairs) if(!hsMap.has(id)&&!used.has(j)){ hsMap.set(id,j); used.add(j); }
  }
  let j=0; for(const it of hsItems){ if(hsMap.has(it.id)) continue; while(j<hsRows.length&&used.has(j)) j++; if(j<hsRows.length){ hsMap.set(it.id,j); used.add(j); j++; } else hsMap.set(it.id,-1); }
}
// 重複檢查用的索引（Email、手機後 8 碼、姓名）：資料多時不用每筆都掃過全部名片（v1.14.0：786 筆 × 852 張曾讓瀏覽器卡住 30 秒）
let hsIdx={rev:-1};
function hsIndex(){
  if(hsIdx.rev===cardsRev&&hsIdx.n===cards.length) return hsIdx;
  const mail=new Map(), mob=new Map(), nm=new Map(), pos=new Map();
  const add=(m,k,c)=>{ if(!k) return; let a=m.get(k); if(!a) m.set(k,a=[]); a.push(c); };
  cards.forEach((c,i)=>{ pos.set(c,i); hsMails(c.email).forEach(x=>add(mail,x,c)); const dg=hsDigits(c.mobile); if(dg.length>=8) add(mob,dg.slice(-8),c); add(nm,fzNorm(c.name),c); });
  return hsIdx={rev:cardsRev,n:cards.length,mail,mob,nm,pos};
}
// 重複檢查：Email、手機、姓名＋公司視為同一人；只有名片編號相同時另外提示（存檔時改用新編號）
function hsDups(d){
  const out=[], mails=hsMails(d.email), mob=hsDigits(d.mobile), nm=fzNorm(d.name), co=coNorm(d.company), ix=hsIndex(), cand=new Set();
  mails.forEach(m=>(ix.mail.get(m)||[]).forEach(c=>cand.add(c)));
  if(mob.length>=8) (ix.mob.get(mob.slice(-8))||[]).forEach(c=>cand.add(c));
  if(nm) (ix.nm.get(nm)||[]).forEach(c=>cand.add(c));
  for(const c of [...cand].sort((a,b)=>ix.pos.get(a)-ix.pos.get(b))){
    const why=[];
    if(mails.length&&hsMails(c.email).some(m=>mails.includes(m))) why.push('Email 相同');
    if(mob.length>=8&&hsDigits(c.mobile).slice(-8)===mob.slice(-8)) why.push('手機相同');
    if(nm&&fzNorm(c.name)===nm&&(!co||!coNorm(c.company)||coNorm(c.company)===co)) why.push('姓名'+(co?'與公司':'')+'相同');
    if(why.length) out.push({c,why});
  }
  return out.sort((a,b)=>b.why.length-a.why.length);
}
let hsIds={rev:-1};
function hsIdOf(id){ if(hsIds.rev!==cardsRev||hsIds.n!==cards.length) hsIds={rev:cardsRev,n:cards.length,m:new Map(cards.map(c=>[c.id,c]))}; return hsIds.m.get(id)||null; }
function hsEntries(){
  const list=hsItems.map(it=>{ const j=hsMap.get(it.id)??-1; return {key:'it:'+it.id,it,j,d:j>=0?hsRows[j]:hsUseDb()?hsRecRow(it):null}; });
  const used=new Set(list.map(e=>e.j)); hsRows.forEach((d,j)=>{ if(!used.has(j)) list.push({key:'row:'+j,it:null,j,d}); });
  for(const e of list){
    e.rec=e.it?hsRec(e.it):null; e.score=e.d&&!e.d._rec?hsScore(e.d,e.rec):null;
    if(e.d&&e.d._dupRev!==cardsRev){ e.d._dups=hsDups(e.d); e.d._dupRev=cardsRev; }
    e.dups=e.d?e.d._dups:[]; e.idTaken=e.d&&e.d.id?hsIdOf(e.d.id):null;
    if(!hsAct.has(e.key)) hsAct.set(e.key,!e.d?{act:'skip'}:e.dups.length?{act:'merge',target:e.dups[0].c.id}:{act:'new'});
    e.a=hsAct.get(e.key); e.done=hsDone.get(e.key);
  }
  return list;
}
const hsLine=(d,keys)=>keys.map(([l,k])=>d&&d[k]?`<div><span class="muted">${l}</span> ${esc(d[k])}</div>`:'').join('');
const HS_SHOW=[['編號','id'],['公司','company'],['姓名','name'],['英文','ename'],['職稱','title'],['電話','tel'],['手機','mobile'],['Email','email'],['地址','addr']];
const HS_PICK_MAX=60;   // 資料筆數超過時，對照改用輸入列號
const HS_COLS=[
    {k:'seq',label:'#',nw:1,val:e=>e.it?String(e.it.seq):'—',sort:e=>e.it?String(e.it.seq).padStart(5,'0'):'99999'+String(e.j).padStart(5,'0')},
    {k:'img',label:'影像',nosort:1,noexp:1,html:e=>e.it?`<img class="hs-thumb" src="${thumbUrl(e.it.front)}" data-zoom="${esc(e.it.front)}" alt="名片" loading="lazy">`:'<span class="muted">（沒有影像）</span>'},
    {k:'data',label:'對應的資料',val:e=>e.d?`${e.d._rec?'影像辨識':'第 '+e.d._row+' 列'} ${e.d.id||''} ${e.d.name||e.d.ename||''} ${e.d.company||''}`:'',sort:e=>e.d?String(e.d._row).padStart(6,'0'):'',
      html:e=>(e.it&&hsRows.length?(hsRows.length<=HS_PICK_MAX?`<select class="hs-pick" data-it="${esc(e.it.id)}"><option value="-1">（不對應，留在暫存）</option>${hsRows.map((d,j)=>`<option value="${j}" ${j===e.j?'selected':''}>第 ${d._row} 列：${esc([d.id,d.name||d.ename,d.company].filter(Boolean).join(' ').slice(0,40))}</option>`).join('')}</select>`
        // 資料很多時不用下拉選單（每張影像一個上千項的選單會讓畫面變慢），改成輸入列號
        :`<label class="hs-row">對應第 <input type="number" class="hs-pick" data-it="${esc(e.it.id)}" data-byrow="1" value="${e.d?e.d._row:''}" placeholder="列號" min="1"> 列 <span class="muted">（空白＝不對應）</span></label>`):e.d?`<b>第 ${e.d._row} 列</b>`:'')
        +(e.d?(e.d._rec?'<div class="hs-note">沒有資料列，用影像辨識資料和系統現有名片比對</div>':'')+`<div class="hs-d">${hsLine(e.d,HS_SHOW)}</div>`:'')},
    {k:'rec',label:'影像辨識',m:1,val:e=>e.rec?[e.rec.name,e.rec.company,e.rec.mobile,e.rec.email].filter(Boolean).join(' '):'',html:e=>e.rec?`<div class="hs-d">${hsLine(e.rec,HS_SHOW.slice(1))}</div>`+(e.d&&!e.done&&hsRecDiff(e.d,e.rec).length?`<button type="button" class="btn sm hs-recin" data-recin="${esc(e.key)}">併入辨識資料（${hsRecDiff(e.d,e.rec).length} 欄）</button>`:''):(e.it?'<span class="muted">尚未辨識</span>':'')},
    {k:'score',label:'吻合',nw:1,val:e=>e.score==null?'':e.score>=3?'吻合':e.score>0?'部分吻合':'不符',sort:e=>e.score==null?'':String(e.score+10),
      html:e=>e.score==null?'':e.score>=3?'<span class="hs-ok">✓ 吻合</span>':e.score>0?'<span class="hs-warn">部分吻合</span>':'<span class="hs-bad">✗ 不符</span>'},
    {k:'dup',label:'重複檢查',val:e=>e.dups.map(x=>`${x.c.id} ${x.c.name||x.c.ename||''}（${x.why.join('、')}）`).join('；')+(e.idTaken&&!e.dups.some(x=>x.c===e.idTaken)?`編號 ${e.d.id} 已被 ${e.idTaken.name||e.idTaken.company} 使用`:''),
      html:e=>!e.d?'':(e.dups.length?e.dups.slice(0,3).map(x=>`<div class="hs-dup">⚠ 已有 <a href="#" data-card="${esc(x.c.id)}">${esc(x.c.id)} ${esc(x.c.name||x.c.ename||'')}</a> <span class="muted">${esc(x.c.company||'')}（${esc(x.why.join('、'))}）</span></div>`).join(''):'<span class="hs-ok">沒有重複</span>')
        +(e.idTaken&&!e.dups.some(x=>x.c===e.idTaken)?`<div class="muted">編號 ${esc(e.d.id)} 已被「${esc(e.idTaken.name||e.idTaken.company||'')}」使用，存檔時改用新編號</div>`:'')},
    {k:'act',label:'處理方式',nw:1,val:e=>e.done||({new:'新增',merge:'合併到 '+e.a.target,skip:'略過'}[e.a.act]),
      html:e=>e.done?`<span class="hs-ok">${esc(e.done)}</span>`:!e.d?'<span class="muted">留在暫存</span>':`${e.a.final?'<div class="hs-note">✎ 已逐筆確認</div>':''}<select class="hs-act" data-key="${esc(e.key)}"><option value="new" ${e.a.act==='new'?'selected':''}>新增名片</option>${e.dups.map(x=>`<option value="merge:${esc(x.c.id)}" ${e.a.act==='merge'&&e.a.target===x.c.id?'selected':''}>合併到 ${esc(x.c.id)} ${esc(x.c.name||'')}</option>`).join('')}<option value="skip" ${e.a.act==='skip'?'selected':''}>略過</option></select><div><button type="button" class="btn sm" data-step="${esc(e.key)}" style="margin-top:6px">逐筆比對／編輯</button></div>`}];
const hsLV=ListView($('#hsMatch'),{id:'history-match',title:'歷史資料對照',sort:{k:'seq',dir:1},pageSize:20,count:false,
  empty:()=>hsBatch?'這個批次沒有待處理的名片，也還沒上傳資料':'請先選擇暫存批次，或在步驟 1 上傳 PDF',
  cols:HS_COLS,
  card:e=>`<div class="hs-cardv">${e.it?`<img class="hs-thumb big" src="${thumbUrl(e.it.front)}" data-zoom="${esc(e.it.front)}" alt="名片">`:''}<dl>${HS_COLS.filter(c=>c.k!=='img').map(c=>`<dt>${esc(c.label)}</dt><dd>${c.html(e)}</dd>`).join('')}</dl></div>`});
function hsRender2(reset){
  const list=hsEntries();
  hsLV.set(list,reset);
  const n=k=>list.filter(e=>!e.done&&e.d&&e.a.act===k).length;
  const unmatched=list.filter(e=>e.it&&!e.d).length, noImg=list.filter(e=>!e.it&&e.d).length, bad=list.filter(e=>e.score!=null&&e.score<3).length;
  $('#hsMatchStat').innerHTML=hsBatch||hsRows.length?`影像 ${hsItems.length} 張、資料 ${hsRows.length} 筆${hsDataName?'（'+esc(hsDataName)+'）':''}。將新增 <b>${n('new')}</b>、合併 <b>${n('merge')}</b>、略過 ${n('skip')}`
    +(unmatched?`；${unmatched} 張影像沒有對應資料（會留在暫存）`:'')+(noImg?`；${noImg} 筆資料沒有影像（只存文字）`:'')+(bad?`；<span class="hs-bad">${bad} 張對照可能不符，請檢查</span>`:''):'';
  $('#hsSave').disabled=!(n('new')+n('merge')); $('#hsStepAll').disabled=!list.some(e=>e.d&&!e.done);
  $('#hsDbHint').textContent=hsUseDb()&&hsItems.some(it=>!hsRec(it))?`還有 ${hsItems.filter(it=>!hsRec(it)).length} 張影像沒辨識，請先按「辨識影像來核對」才能和系統資料比對`:'';
  $('#hsRecFill').disabled=!list.some(e=>e.d&&!e.done&&e.score>=3&&hsRecDiff(e.d,e.rec).some(f=>!e.d[f.k]));
  $('#hsAi').disabled=!hsItems.length; $('#hsRecMap').disabled=!hsItems.some(it=>hsRec(it))||!hsRows.length;
}
$('#hsBatchSel').addEventListener('change',()=>busy(null,hsLoadItems));
$('#hsData').onchange=async e=>{
  const f=e.target.files[0]; e.target.value=''; if(!f) return;
  if(/\.xls$/i.test(f.name)){ alertBox('無法上傳：\n請在 Excel 另存成 .xlsx 或 CSV 再上傳'); return; }
  if(!uploadOk([f],['sheet'])) return;
  try{
    let rows;
    if(/\.xlsx$/i.test(f.name)) rows=await readXlsx(await f.arrayBuffer());
    else if(/\.xls$/i.test(f.name)) throw new Error('請在 Excel 另存成 .xlsx 或 CSV 再上傳');
    else { let t=await f.text(); if(t.includes('�')){ try{ t=new TextDecoder('big5').decode(await f.arrayBuffer()); }catch(x){} } rows=parseCsv(t.replace(/^﻿/,'')); }
    const hi=hsHeadRow(rows), map=hi>=0?csvHeaderMap(rows[hi]):null;
    let idx=null; if(map&&map.unknown.length){ idx=await csvMapDialog(map,rows[hi+1]); if(!idx) return; }
    let list=hsRowsToCards(rows,idx), name=f.name;
    if(!list.length) throw new Error('檔案裡沒有名片資料');
    const max=UPLOAD_RULES.sheet.maxRows;
    if(list.length>max){   // 筆數太多：分段處理
      const r=await rangeDialog({total:list.length,max,unit:'筆',what:'資料筆數'}); if(!r) return;
      list=list.slice(r[0]-1,r[1]); name+=`（第 ${r[0]}～${r[1]} 筆）`;
    }
    hsRows=list; hsDataName=name;
    hsAutoMap(hsItems.some(it=>hsRec(it))); hsRender2(true);
    toast(`已讀取 ${hsRows.length} 筆資料`);
  }catch(x){ alertBox('無法讀取資料檔：'+x.message); }
};
$('#hsMatch').addEventListener('change',e=>{
  const p=e.target.closest('.hs-pick'); if(p){ const id=p.dataset.it;
    let j=+p.value;
    if(p.dataset.byrow){ const v=p.value.trim(); j=v?hsRows.findIndex(d=>String(d._row)===v):-1;
      if(v&&j<0){ toast(`資料裡沒有第 ${v} 列`); setTimeout(()=>hsRender2(),0); return; } }
    // 同一筆資料只能對到一張影像：被搶走的那張改成不對應
    if(j>=0) for(const [k,v] of hsMap) if(v===j&&k!==id) hsMap.set(k,-1);
    hsMap.set(id,j); hsAct.delete('it:'+id); setTimeout(()=>hsRender2(),0); return; }   // 等輸入框的 blur 結束再重畫
  const a=e.target.closest('.hs-act'); if(a){ const v=a.value, old=hsAct.get(a.dataset.key)||{}; hsAct.set(a.dataset.key,{...(v.startsWith('merge:')?{act:'merge',target:v.slice(6)}:{act:v}),final:old.final}); hsRender2(); }
});
$('#hsMatch').addEventListener('click',e=>{
  const z=e.target.closest('[data-zoom]'); if(z){ lightbox(z.dataset.zoom,'名片'); return; }
  const st=e.target.closest('[data-step]'); if(st){ hsStepDialog(st.dataset.step); return; }
  const ri=e.target.closest('[data-recin]'); if(ri){ const x=hsEntries().find(v=>v.key===ri.dataset.recin); if(x) hsRecDialog(x); return; }
  const c=e.target.closest('[data-card]'); if(c){ e.preventDefault(); viewCard(c.dataset.card); }
});
/* 影像辨識資料併入對照的資料列（v1.16.0）：辨識出的欄位比資料檔多或不同時，逐欄選擇要不要用辨識結果 */
const HS_REC_FIELDS=FIELDS.filter(f=>!['id','cat','created','note'].includes(f.k)).map(f=>({k:f.k,label:f.label.replace(/ \(.*\)/,'')}));
function hsRecDiff(d,rec){ if(!d||!rec) return []; return HS_REC_FIELDS.filter(f=>{ const v=String(rec[f.k]||'').trim(); return v&&v!==String(d[f.k]||'').trim(); }); }
function hsRecApply(d,rec,keys){ for(const k of keys){ const v=String(rec[k]||'').trim(); if(v) d[k]=v; } d._dupRev=-1; }
function hsRecDialog(e){
  const diff=hsRecDiff(e.d,e.rec); if(!diff.length){ toast('辨識資料沒有可以併入的欄位'); return; }
  const m=openModal(`<h2>併入影像辨識資料：第 ${e.d._row} 列</h2><div class="body">
    <p style="margin-top:0">勾選要用「影像辨識」內容的欄位（預設只勾資料檔空白的欄位）。只會改這次對照中的資料，按「確認並儲存」才會存檔。</p>
    ${e.it?`<div class="hs-imgs"><div><img src="${thumbUrl(e.it.front)}" data-zoom="${esc(e.it.front)}" alt="名片"></div></div>`:''}
    <div class="tbl-wrap"><table class="hs-merge"><thead><tr><th class="nosort"><input type="checkbox" id="riAll" title="全選"></th><th class="nosort">欄位</th><th class="nosort">資料檔</th><th class="nosort">影像辨識</th></tr></thead><tbody>
    ${diff.map(f=>`<tr><td><input type="checkbox" name="ri" value="${f.k}" ${e.d[f.k]?'':'checked'}></td><td class="nw">${esc(f.label)}</td>
      <td>${e.d[f.k]?esc(e.d[f.k]):'<span class="muted">（空白）</span>'}</td><td>${esc(e.rec[f.k])}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>併入勾選的欄位</button></div>`,1);
  m.querySelector('#riAll').onchange=ev=>m.querySelectorAll('input[name=ri]').forEach(c=>{ c.checked=ev.target.checked; });
  m.querySelector('[data-n]').onclick=()=>m.remove();
  m.querySelector('[data-y]').onclick=()=>{
    const keys=[...m.querySelectorAll('input[name=ri]:checked')].map(c=>c.value); m.remove();
    if(!keys.length) return;
    hsRecApply(e.d,e.rec,keys); hsAct.delete(e.key); hsRender2(); toast(`已併入 ${keys.length} 個欄位`);
  };
}
$('#hsRecFill').onclick=()=>{
  const list=hsEntries().filter(e=>e.d&&!e.done&&e.score>=3);
  let rows=0, n=0;
  for(const e of list){ const keys=hsRecDiff(e.d,e.rec).filter(f=>!e.d[f.k]).map(f=>f.k); if(keys.length){ hsRecApply(e.d,e.rec,keys); hsAct.delete(e.key); rows++; n+=keys.length; } }
  hsRender2(); toast(rows?`已補入 ${rows} 筆、共 ${n} 個空白欄位`:'沒有可以補入的空白欄位');
};
$('#hsRecMap').onclick=()=>{ hsAutoMap(true); hsRender2(); toast('已依辨識結果重新對照'); };
$('#hsAi').onclick=()=>busy($('#hsAi'),async()=>{
  const todo=hsItems.filter(it=>!hsRec(it)); if(!todo.length){ toast('這批影像都已辨識過'); return; }
  const prog=$('#hsProg2'); prog.classList.remove('hidden'); let i=0;
  for(const it of todo){
    prog.firstElementChild.style.width=Math.round(i/todo.length*100)+'%'; prog.lastElementChild.textContent=`辨識第 ${++i} / ${todo.length} 張…`;
    try{ const n=await ocrItem(it); Object.assign(it,n); }catch(e){ console.warn('辨識失敗',e); }
  }
  prog.classList.add('hidden');
  if(hsRows.length) hsAutoMap(true);
  hsRender2(); toast('辨識完成，已依辨識結果對照');
});

// 合併對話框：每個欄位選要保留哪一個（預設：原本有資料就保留原本的，原本空白才用新的）；標籤合在一起
const HS_FIELDS=[...FIELDS.filter(f=>f.k!=='id').map(f=>({k:f.k,label:f.label.replace(/ \(.*\)/,'')})),...ROLE_FIELDS.map(r=>({k:r.k,label:r.label,role:1}))];
function hsMergeData(old,nu,pick){
  const d={...old}; for(const f of HS_FIELDS){ const ch=pick&&pick[f.k]; if(ch==='new'||(!ch&&!old[f.k]&&nu[f.k])) d[f.k]=nu[f.k]; }
  d.tags=[...new Set([...tagsOf(old),...splitTags(nu.tags)])].join(', '); return d;
}
function hsMergeDialog(e,c){
  return new Promise(res=>{
    const diff=HS_FIELDS.filter(f=>(e.d[f.k]||'')!==(c[f.k]||'')&&(e.d[f.k]||c[f.k])&&!(f.role&&!e.d[f.k]));
    const hasImg=!!(c.img_front||c.img_back);
    const m=openModal(`<h2>發現重複：合併到 ${esc(c.id)} ${esc(c.name||c.ename||'')}？</h2><div class="body">
      <p style="margin-top:0">系統裡已有這個人（${esc((e.dups.find(x=>x.c===c)||{why:[]}).why.join('、')||'由你選擇')}）。請選擇每個欄位要保留的內容：</p>
      ${diff.length?`<div class="tbl-wrap"><table class="hs-merge"><thead><tr><th class="nosort">欄位</th><th class="nosort">系統現有</th><th class="nosort">這次上傳</th></tr></thead><tbody>
      ${diff.map(f=>{ const keepOld=!!c[f.k]; return `<tr><td class="nw">${esc(f.label)}</td>
        <td><label class="hs-opt"><input type="radio" name="mf_${f.k}" value="old" ${keepOld?'checked':''}> ${c[f.k]?esc(c[f.k]):'<span class="muted">（空白）</span>'}</label></td>
        <td><label class="hs-opt"><input type="radio" name="mf_${f.k}" value="new" ${keepOld?'':'checked'}> ${e.d[f.k]?esc(e.d[f.k]):'<span class="muted">（空白）</span>'}</label></td></tr>`; }).join('')}</tbody></table></div>`
      :'<p class="muted">兩邊資料相同，合併只會補上影像與標籤。</p>'}
      ${e.it?`<div class="hs-imgs"><div><div class="muted">系統現有影像</div>${hasImg?`<img src="${thumbUrl(c.img_front||c.img_back)}" alt="">`:'<div class="muted">（沒有）</div>'}</div><div><div class="muted">這次的影像</div><img src="${thumbUrl(e.it.front)}" alt=""></div></div>
        ${hasImg?'<label class="hs-opt"><input type="checkbox" id="mImg"> 用這次的影像取代原本的名片影像</label>':'<p class="muted">原本沒有名片影像，合併時會加上這次的影像。</p>'}`:''}
      <label class="hs-opt" style="margin-top:10px"><input type="checkbox" id="mAll"> 之後的重複資料都用預設方式合併，不再詢問</label></div>
      <div class="foot"><button class="btn" data-skip>略過這筆</button><button class="btn" data-new>改為新增一張</button><button class="btn pri" data-y>合併</button></div>`);
    m.dataset.locked='1';
    const pick=()=>{ const p={}; diff.forEach(f=>{ const r=m.querySelector(`input[name=mf_${f.k}]:checked`); if(r) p[f.k]=r.value; }); return p; };
    const done=v=>{ const all=m.querySelector('#mAll').checked; m.remove(); res({...v,all}); };
    m.querySelector('[data-y]').onclick=()=>done({act:'merge',pick:pick(),img:m.querySelector('#mImg')&&m.querySelector('#mImg').checked?'replace':'fill'});
    m.querySelector('[data-new]').onclick=()=>done({act:'new'});
    m.querySelector('[data-skip]').onclick=()=>done({act:'skip'});
  });
}
const hsClean=d=>{ const o={}; CSV_KEYS.forEach(k=>{ if(d[k]!==undefined) o[k]=d[k]; }); return o; };
const HS_ALLNEW=()=>Object.fromEntries(HS_FIELDS.map(f=>[f.k,'new']));
// 存一筆：act＝new／merge；pick＝每欄要用哪邊（逐筆確認過的一律用畫面上編輯後的內容）
async function hsSaveOne(e,act,target,pick,img){
  if(act==='merge'){
    const c=cards.find(x=>x.id===target); if(!c) throw new Error('找不到要合併的名片 '+target);
    const data=hsClean(hsMergeData(c,e.d,pick));
    const r=e.it?await api('scan/items/'+encodeURIComponent(e.it.id)+'/merge',{method:'POST',body:{card_id:c.id,data,_v:c._v,img:img||'fill'}})
      :await api('cards/'+encodeURIComponent(c.id),{method:'PUT',body:{...c,...data,_v:c._v}});
    applyLocal(r.card,true); hsDone.set(e.key,'✓ 已合併到 '+c.id); return 'merge';
  }
  const data=hsClean(e.d); if(data.id&&cards.some(c=>c.id===data.id)) data.id='';
  const post=async dd=>e.it?api('scan/items/'+encodeURIComponent(e.it.id)+'/save',{method:'POST',body:{data:dd}}):api('cards',{method:'POST',body:dd});
  let r; try{ r=await post(data); }catch(x){ if(x.status===409&&/編號/.test(x.message)&&data.id){ data.id=''; r=await post(data); } else throw x; }
  applyLocal(r.card,true); hsDone.set(e.key,'✓ 已新增 '+r.card.id); return 'new';
}
$('#hsSave').onclick=()=>busy($('#hsSave'),async()=>{
  const list=hsEntries().filter(e=>e.d&&!e.done&&e.a.act!=='skip');
  if(!list.length) return;
  await loadCards(false);   // 先拿最新資料再比對
  let auto=false, nNew=0, nMerge=0, nSkip=0, errs=[];
  const prog=$('#hsProg2'); prog.classList.remove('hidden');
  for(let i=0;i<list.length;i++){
    const e=list[i]; prog.firstElementChild.style.width=Math.round(i/list.length*100)+'%'; prog.lastElementChild.textContent=`存檔第 ${i+1} / ${list.length} 筆…`;
    let act=e.a.act, target=e.a.target, pick=null, img=e.a.img||'fill';
    // 存檔前再檢查一次（上傳後可能有人新增了同一人）；逐筆確認過的照使用者的選擇
    if(act==='new'&&!e.a.final){ const d2=hsDups(e.d); if(d2.length){ act='merge'; target=d2[0].c.id; e.dups=d2; } }
    if(act==='merge'){
      const c=cards.find(x=>x.id===target);
      if(!c) act='new';
      else if(e.a.final) pick=HS_ALLNEW();
      else if(!auto){ prog.classList.add('hidden'); const r=await hsMergeDialog(e,c); prog.classList.remove('hidden'); act=r.act; pick=r.pick; img=r.img||'fill'; auto=r.all&&r.act==='merge'; }
    }
    try{
      if(act==='skip'){ nSkip++; hsAct.set(e.key,{act:'skip'}); continue; }
      if((await hsSaveOne(e,act,target,pick,img))==='merge') nMerge++; else nNew++;
    }catch(x){ errs.push(`${e.d.name||e.d.company||'第 '+e.d._row+' 列'}：${x.message}`); hsDone.delete(e.key); }
  }
  prog.classList.add('hidden');
  buildCatFilter(); renderCards(); coRefresh();
  hsRender2();
  alertBox(`完成：新增 ${nNew} 張、合併 ${nMerge} 張${nSkip?`、略過 ${nSkip} 張`:''}。${errs.length?`\n\n以下 ${errs.length} 筆沒有存成功：\n`+errs.slice(0,20).join('\n'):''}`);
});

/* ---------- 與現有資料庫比對、逐筆比對編輯（v1.16.0） ---------- */
// 勾選後，沒有對應資料列的影像用辨識結果當資料，和系統現有名片比對（找同一人、合併或新增）
const hsUseDb=()=>!!($('#hsUseDb')&&$('#hsUseDb').checked);
const hsRecRows=new Map();
function hsRecRow(it){
  const rec=hsRec(it); if(!rec) return null;
  let d=hsRecRows.get(it.id); if(d) return d;
  d={_row:'辨識',_rec:1}; CSV_KEYS.forEach(k=>{ if(k!=='id'&&rec[k]) d[k]=String(rec[k]).trim(); });
  hsRecRows.set(it.id,d); return d;
}
$('#hsUseDb').addEventListener('change',()=>{
  // 沒有資料列的影像重新判斷處理方式（原本是「留在暫存」）
  for(const it of hsItems) if((hsMap.get(it.id)??-1)<0){ hsAct.delete('it:'+it.id); }
  hsRender2();
});
$('#hsStepAll').onclick=()=>hsStepDialog();
// 逐筆比對：影像、影像辨識、資料檔、系統現有名片並排，中間一欄可直接編輯；可以一筆一筆存檔
function hsStepDialog(startKey){
  let list=hsEntries().filter(e=>e.d&&!e.done);
  if(!list.length){ toast('沒有需要比對的資料'); return; }
  let i=Math.max(0,list.findIndex(e=>e.key===startKey));
  const m=openModal(`<h2 id="stT"></h2><div class="body" id="stB"></div>
    <div class="foot"><span class="muted" id="stPos" style="margin-right:auto;align-self:center"></span><button class="btn" data-prev>‹ 上一筆</button><button class="btn" data-next>下一筆 ›</button><button class="btn" data-close>關閉</button><button class="btn pri" data-save>存檔這一筆</button></div>`);
  m.firstElementChild.classList.add('wide'); m.dataset.locked='1';
  const form=()=>m.querySelector('#stForm');
  const cardOf=e=>e.a.act==='merge'?cards.find(c=>c.id===e.a.target):null;
  // 畫面上編輯的內容寫回這筆資料（之後按「確認並儲存」也照這個內容）
  const keep=()=>{
    const e=list[i], f=form(); if(!f||hsDone.get(e.key)) return;
    const v=f.querySelector('#stAct').value; const a=v.startsWith('merge:')?{act:'merge',target:v.slice(6)}:{act:v};
    if(a.act!=='skip'){ for(const x of HS_FIELDS){ const el=f.elements['f_'+x.k]; if(!el) continue; e.d[x.k]=x.role?(el.checked?'V':''):el.value.trim(); } e.d._dupRev=-1; }
    const im=f.querySelector('#stImg'); hsAct.set(e.key,{...a,final:1,img:im&&im.checked?'replace':'fill'});
  };
  const draw=()=>{
    const e=list[i]; e.a=hsAct.get(e.key)||e.a; const c=cardOf(e), rec=e.rec||{}, raw=e.d._rec?null:e.d;
    m.querySelector('#stT').textContent=`逐筆比對：${e.it?'影像 #'+e.it.seq:''}${e.d._rec?'（影像辨識資料）':'　資料第 '+e.d._row+' 列'}`;
    m.querySelector('#stPos').textContent=`第 ${i+1} / ${list.length} 筆`;
    m.querySelector('[data-prev]').disabled=i===0; m.querySelector('[data-next]').disabled=i===list.length-1;
    if(hsDone.get(e.key)){ m.querySelector('#stB').innerHTML=`<p class="hs-ok">${esc(hsDone.get(e.key))}</p>`; m.querySelector('[data-save]').disabled=true; return; }
    m.querySelector('[data-save]').disabled=false;
    // 合併時，編輯欄的初始值＝合併預設結果（原本有資料保留原本的，空白才用新的）；已逐筆確認過的照確認內容
    const base=c&&!e.a.final?hsMergeData(c,e.d,null):e.d;
    const cell=(v,src)=>v?`<span>${esc(v)}</span> <button type="button" class="btn sm" data-use="${src}" title="用這個值">←</button>`:'<span class="muted">—</span>';
    m.querySelector('#stB').innerHTML=`<form id="stForm" class="st-grid" onsubmit="return false">
      <div class="st-imgs">${e.it?`<img src="${thumbUrl(e.it.front)}" data-zoomst="${esc(e.it.front)}" alt="名片正面">${e.it.back?`<img src="${thumbUrl(e.it.back)}" data-zoomst="${esc(e.it.back)}" alt="名片背面">`:''}`:'<div class="muted">（沒有影像）</div>'}</div>
      <div>
        <div class="field"><label>處理方式</label><select id="stAct"><option value="new" ${e.a.act==='new'?'selected':''}>新增名片</option>${e.dups.map(x=>`<option value="merge:${esc(x.c.id)}" ${e.a.act==='merge'&&e.a.target===x.c.id?'selected':''}>合併到 ${esc(x.c.id)} ${esc(x.c.name||x.c.ename||'')}（${esc(x.why.join('、'))}）</option>`).join('')}<option value="skip" ${e.a.act==='skip'?'selected':''}>略過</option></select>
          ${e.dups.length?'':'<div class="muted">系統裡沒有找到同一人（依 Email、手機、姓名＋公司比對）</div>'}</div>
        ${c&&e.it&&(c.img_front||c.img_back)?'<label class="hs-opt"><input type="checkbox" id="stImg" '+(e.a.img==='replace'?'checked':'')+'> 用這次的影像取代系統現有的名片影像</label>':''}
        <div class="tbl-wrap"><table class="hs-merge st-tbl"><thead><tr><th class="nosort">欄位</th><th class="nosort">要存的內容（可修改）</th><th class="nosort">影像辨識</th>${raw?'<th class="nosort">資料檔</th>':''}${c?`<th class="nosort">系統現有 ${esc(c.id)}</th>`:''}</tr></thead><tbody>
        ${HS_FIELDS.map(f=>{ const v=base[f.k]||''; return `<tr data-k="${f.k}"><td class="nw">${esc(f.label)}</td>
          <td>${f.role?`<input type="checkbox" name="f_${f.k}" ${v?'checked':''}>`:f.k==='note'?`<textarea name="f_${f.k}" rows="2">${esc(v)}</textarea>`:`<input type="text" name="f_${f.k}" value="${esc(v)}">`}</td>
          <td>${f.role?'':cell(rec[f.k],'rec')}</td>${raw?`<td>${f.role?(raw[f.k]?'✓':''):cell(raw[f.k],'raw')}</td>`:''}${c?`<td>${f.role?(c[f.k]?'✓':''):cell(c[f.k],'card')}</td>`:''}</tr>`; }).join('')}
        </tbody></table></div>
        <p class="muted">按「←」把那一欄的內容放進「要存的內容」。按「上一筆／下一筆」會保留你的修改；「存檔這一筆」會馬上存進系統。</p>
        <div class="err" id="stErr"></div>
      </div></form>`;
    const f=form();
    // 改成合併到某張名片時，空白的欄位用系統現有的內容補上（編輯欄看得到，可以再改）
    f.querySelector('#stAct').onchange=()=>{ keep(); const e2=list[i], c2=cardOf({a:hsAct.get(e2.key)}); if(c2) for(const x of HS_FIELDS) if(!e2.d[x.k]&&c2[x.k]) e2.d[x.k]=c2[x.k]; draw(); };
    f.addEventListener('click',ev=>{
      const u=ev.target.closest('[data-use]'); if(u){ const k=u.closest('tr').dataset.k, src=u.dataset.use; const val=src==='rec'?rec[k]:src==='raw'?raw[k]:c[k];
        const el=f.elements['f_'+k]; if(el){ el.value=String(val||'').trim(); el.classList.add('st-chg'); } return; }
      const z=ev.target.closest('[data-zoomst]'); if(z) lightbox(z.dataset.zoomst,'名片');
    });
  };
  const go=d=>{ keep(); i=Math.max(0,Math.min(list.length-1,i+d)); draw(); };
  m.querySelector('[data-prev]').onclick=()=>go(-1);
  m.querySelector('[data-next]').onclick=()=>go(1);
  m.querySelector('[data-close]').onclick=()=>{ keep(); m.remove(); hsRender2(); };
  m.querySelector('[data-save]').onclick=()=>busy(m.querySelector('[data-save]'),async()=>{
    keep(); const e=list[i], a=hsAct.get(e.key);
    if(a.act==='skip'){ go(1); return; }
    if(!HS_FIELDS.some(f=>!f.role&&e.d[f.k])){ m.querySelector('#stErr').textContent='至少要有一個欄位有資料'; return; }
    try{ await hsSaveOne(e,a.act,a.target,HS_ALLNEW(),a.img); }
    catch(x){ m.querySelector('#stErr').textContent=x.message+(x.status===409?'（請關閉後重新整理再試）':''); return; }
    buildCatFilter(); renderCards(); coRefresh(); hsRender2();
    toast(hsDone.get(e.key)||'已存檔');
    if(i<list.length-1) go(1); else draw();
  });
  draw();
}
TAB_HOOKS.history={ enter(){ hsLoadBatches().catch(e=>alertBox(e.message)); hsClrLoad(); } };

/* ---------- 暫存資料清空（v1.13.0） ---------- */
let hsClrRows=[];
const hsClrLV=ListView($('#hsClrList'),{id:'history-clear',title:'歷史資料暫存批次',sort:{k:'created_at',dir:-1},pageSize:20,
  empty:'沒有可清空的暫存資料。',
  cols:[{k:'id',label:'批號',nw:1,lock:1},{k:'note',label:'備註'},
    {k:'created_at',label:'建立時間',nw:1,m:1,val:b=>fmtTime(b.created_at),sort:b=>b.created_at},
    {k:'pending',label:'未存檔',nw:1,sort:b=>String(b.pending).padStart(6,'0')},
    {k:'saved',label:'已存檔',nw:1,sort:b=>String(b.saved).padStart(6,'0')}],
  actions:b=>`<button class="btn sm danger" data-hsclr="${esc(b.id)}">清空</button>`});
async function hsClrLoad(){
  try{ const r=await api('scan/batches'), all=$('#hsClrAll').checked;
    // 只列自己建立的批次（rules.md §8）：別人的歷史資料本來就看不到；一般掃描批次是共用的，只能清自己建立的
    hsClrRows=r.batches.filter(b=>(b.pending>0||!b.saved)&&b.created_by===myEmail&&(all||b.private||String(b.note||'').startsWith('歷史資料')));
    hsClrLV.set(hsClrRows); $('#hsClearAll').disabled=!hsClrRows.length; }catch(e){ alertBox(e.message); }
}
$('#hsClrAll').addEventListener('change',hsClrLoad);
// 一次清一批：伺服器每次只處理 3 張，重複呼叫到清完
async function hsClear(list){
  const prog=$('#hsProg3'), total=list.reduce((n,b)=>n+(b.pending||0),0)||1; let done=0, removed=0;
  prog.classList.remove('hidden');
  try{
    for(const b of list){
      for(let guard=0;guard<2000;guard++){
        prog.firstElementChild.style.width=Math.round(done/total*100)+'%'; prog.lastElementChild.textContent=`清空 ${b.id}：已處理 ${done} / ${total} 張…`;
        const r=await api('scan/batches/'+encodeURIComponent(b.id)+'/clear',{method:'POST',body:{}});
        done+=r.discarded; if(!r.left){ if(r.batchRemoved) removed++; break; }
      }
    }
  }finally{ prog.classList.add('hidden'); }
  toast(`已清空 ${done} 張暫存名片${removed?`，刪除 ${removed} 個批次`:''}`);
  await hsClrLoad(); await hsLoadBatches();
}
$('#hsClrList').addEventListener('click',e=>{
  const b=e.target.closest('[data-hsclr]'); if(!b) return;
  const x=hsClrRows.find(r=>r.id===b.dataset.hsclr); if(!x) return;
  confirmBox(`確定清空批次「${x.id}」？\n${x.pending} 張未存檔的暫存名片與影像會刪除${x.saved?`；已存檔的 ${x.saved} 張不受影響`:'，批次也會一起刪除'}。`,()=>busy(null,()=>hsClear([x])),'清空');
});
$('#hsClearAll').onclick=()=>{
  const n=hsClrRows.reduce((s,b)=>s+b.pending,0);
  confirmBox(`確定清空列出的 ${hsClrRows.length} 個批次？\n共 ${n} 張未存檔的暫存名片與影像會刪除（已存成客戶名片的不受影響）。`,()=>busy($('#hsClearAll'),()=>hsClear([...hsClrRows])),'全部清空');
};
