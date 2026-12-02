'use strict';
/* 共用清單元件。所有清單（查詢結果、帳號、備份、紀錄⋯）一律用這個，規則見 rules.md「清單顯示規則」：
   1. 欄寬可拖拉調整並保存（每台電腦、每個清單各自保存）；每個欄位都可排序
   2. 可切換「表格／卡片／逐筆」，逐筆＝單筆資料的卡片式瀏覽（上一筆、下一筆）
   3. 可選每頁筆數（10、20、50、100、200、全部）
   4. 可匯出 CSV、JSON、Excel（.xlsx）、PDF（開啟列印視窗，選「另存為 PDF」）

   用法：const lv=ListView(容器, {id, title, cols, ...}); lv.set(資料陣列, 是否回到第一頁);
   cols：[{k, label, val(r)→排序與匯出用的文字, html(r)→畫面顯示, sort(r)→排序值(選填), w 預設寬度, m 手機隱藏, nw 不換行, nosort, noexp, hide 預設不顯示（可在「欄位」勾選顯示）, lock 一定顯示}]
   其他選項：sort:{k,dir}, pageSize, actions(r)→操作按鈕 html, onRow(r,e) 點一筆, rowClass(r), card(r,view)→自訂卡片內容 html（view 為 cards 或 one）,
            empty 沒資料時的文字, count:false 不顯示筆數, exportCols（CSV/JSON/Excel 要輸出的欄位，預設同 cols）,
            toCsv(rows)/toJson(rows) 自訂匯出內容（例如名片要能再匯入） */
const LV_SIZES=[10,20,50,100,200,0];
const lvNarrow=()=>window.matchMedia&&matchMedia('(max-width:760px)').matches;
function lvLoad(id){ try{ return JSON.parse(localStorage.getItem('crm_lv_'+id)||'{}')||{}; }catch(e){ return {}; } }
function lvSave(id,st){ try{ localStorage.setItem('crm_lv_'+id,JSON.stringify(st)); }catch(e){} }
const lvStr=v=>Array.isArray(v)?v.join(', '):String(v??'').trim();
const lvStamp=()=>{ const d=new Date(), p=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}`; };

function ListView(root,o){
  const allCols=o.cols, saved=lvLoad(o.id);
  const st={sort:o.sort?o.sort.k:null,dir:o.sort?o.sort.dir||1:1,ps:o.pageSize??50,view:'table',w:{},show:{},...saved};
  // 顯示哪些欄位：使用者勾選的優先，否則依欄位預設（hide＝預設不顯示）
  const shown=c=>c.lock||(st.show[c.k]!==undefined?!!st.show[c.k]:!c.hide);
  let cols=allCols.filter(shown);
  if(st.sort&&!allCols.some(c=>c.k===st.sort&&!c.nosort)) st.sort=o.sort?o.sort.k:null;
  if(!LV_SIZES.includes(+st.ps)) st.ps=50;
  let all=[], rows=[], page=1, one=0;
  const save=()=>lvSave(o.id,{sort:st.sort,dir:st.dir,ps:st.ps,view:st.view,w:st.w,show:st.show});
  const val=(c,r)=>lvStr(c.val?c.val(r):r[c.k]);
  const cellHtml=(c,r)=>c.html?c.html(r):esc(val(c,r));
  root.classList.add('lv');
  root.innerHTML=`<div class="lv-bar">
      ${o.count===false?'':'<span class="stat lv-count"></span>'}<span class="spacer"></span>
      <div class="lv-seg" role="group" aria-label="檢視方式"><button type="button" data-lv-view="table">表格</button><button type="button" data-lv-view="cards">卡片</button><button type="button" data-lv-view="one" title="單筆資料卡片式瀏覽">逐筆</button></div>
      <label class="lv-sortsel">排序 <select data-lv-sort>${allCols.filter(c=>!c.nosort).map(c=>`<option value="${esc(c.k)}|1">${esc(c.label)} ↑</option><option value="${esc(c.k)}|-1">${esc(c.label)} ↓</option>`).join('')}</select></label>
      <label class="lv-ps">每頁 <select data-lv-ps>${LV_SIZES.map(n=>`<option value="${n}">${n||'全部'}</option>`).join('')}</select></label>
      <span class="lv-menu"><button type="button" class="btn sm" data-lv-exp>匯出 ▾</button><span class="lv-pop hidden">
        <button type="button" data-lv-fmt="csv">CSV</button><button type="button" data-lv-fmt="json">JSON</button><button type="button" data-lv-fmt="xlsx">Excel</button><button type="button" data-lv-fmt="pdf">PDF</button></span></span>
      ${allCols.length>3?`<span class="lv-menu"><button type="button" class="btn sm" data-lv-colbtn>欄位 ▾</button><span class="lv-pop lv-cols hidden">
        ${allCols.map(c=>`<label><input type="checkbox" data-lv-col="${esc(c.k)}" ${c.lock?'disabled':''}> ${esc(c.label)}</label>`).join('')}
        <button type="button" data-lv-coldef>恢復預設欄位</button></span></span>`:''}
      <button type="button" class="btn sm lv-rw" data-lv-rw title="欄寬恢復成自動">重設欄寬</button>
    </div><div class="lv-body"></div>
    <div class="pager lv-pager"><button type="button" class="btn sm" data-lv-pg="first">⏮</button><button type="button" class="btn sm" data-lv-pg="prev">上一頁</button><span class="stat lv-info"></span><button type="button" class="btn sm" data-lv-pg="next">下一頁</button><button type="button" class="btn sm" data-lv-pg="last">⏭</button></div>`;
  const body=root.querySelector('.lv-body'), q=s=>root.querySelector(s);
  q('[data-lv-ps]').value=String(st.ps);

  function sortRows(){
    rows=[...all];
    const c=allCols.find(x=>x.k===st.sort); if(!c) return;
    const key=r=>lvStr(c.sort?c.sort(r):val(c,r));
    rows.sort((a,b)=>{ const x=key(a), y=key(b); if(!x!==!y) return x?-1:1;   // 空白一律排最後
      return x.localeCompare(y,'zh-Hant',{numeric:true})*st.dir; });
  }
  const fixedW=()=>!lvNarrow()&&Object.keys(st.w).length>0;
  const wOf=c=>st.w[c.k]||c.w||120;
  function thead(){
    return `<tr>${cols.map(c=>{ const s=!c.nosort, on=st.sort===c.k;
      return `<th class="${s?'':'nosort'} ${c.m?'hide-m':''} ${on?'sorted':''}" data-lv-k="${esc(c.k)}" ${s?'title="點一下排序，再點一次反向"':''}>${esc(c.label)}${s?`<span class="sort-ind">${on?(st.dir>0?'▲':'▼'):'⇅'}</span>`:''}<span class="lv-rz" data-lv-rz="${esc(c.k)}" title="拖拉調整欄寬"></span></th>`; }).join('')}${o.actions?'<th class="nosort" data-lv-k="_act">操作<span class="lv-rz" data-lv-rz="_act"></span></th>':''}</tr>`;
  }
  function cardHtml(r,i){
    const inner=o.card?o.card(r,st.view):`<dl>${cols.map(c=>{ const h=cellHtml(c,r); return h&&h.trim()?`<dt>${esc(c.label)}</dt><dd>${h}</dd>`:''; }).join('')}</dl>`;
    return `<div class="lv-card ${o.onRow?'clickable':''} ${o.rowClass?o.rowClass(r):''}" data-lv-i="${i}">${inner}${o.actions?`<div class="actions lv-card-act">${o.actions(r)}</div>`:''}</div>`;
  }
  function render(){
    const n=rows.length, ps=+st.ps||n||1, pages=Math.max(1,Math.ceil(n/ps));
    if(page>pages) page=pages; if(page<1) page=1;
    if(one>=n) one=Math.max(0,n-1);
    root.querySelectorAll('[data-lv-view]').forEach(b=>b.classList.toggle('on',b.dataset.lvView===st.view));
    root.dataset.view=st.view;
    const ss=q('[data-lv-sort]'); ss.value=`${st.sort}|${st.dir}`; q('.lv-sortsel').classList.toggle('hidden',st.view==='table'||!ss.options.length);
    const cnt=q('.lv-count'); if(cnt) cnt.textContent=`共 ${n} 筆`;
    q('.lv-rw').classList.toggle('hidden',st.view!=='table'||!Object.keys(st.w).length);
    const empty=`<div class="muted lv-empty">${esc(typeof o.empty==='function'?o.empty():o.empty||'沒有資料')}</div>`;
    const pg=(a,b,t)=>{ q('[data-lv-pg=first]').disabled=q('[data-lv-pg=prev]').disabled=a; q('[data-lv-pg=last]').disabled=q('[data-lv-pg=next]').disabled=b; q('.lv-info').textContent=t; };
    if(st.view==='one'){
      body.innerHTML=n?`<div class="lv-one">${cardHtml(rows[one],one)}</div>`:empty;
      q('[data-lv-pg=prev]').textContent='上一筆'; q('[data-lv-pg=next]').textContent='下一筆';
      pg(one<=0,one>=n-1,n?`第 ${one+1} / ${n} 筆`:'');
    }else{
      q('[data-lv-pg=prev]').textContent='上一頁'; q('[data-lv-pg=next]').textContent='下一頁';
      const start=(page-1)*ps, slice=rows.slice(start,start+ps);
      if(st.view==='cards') body.innerHTML=n?`<div class="lv-cards">${slice.map((r,j)=>cardHtml(r,start+j)).join('')}</div>`:empty;
      else{
        const fx=fixedW(), all=[...cols,...(o.actions?[{k:'_act',w:160}]:[])];
        body.innerHTML=`<div class="tbl-wrap"><table class="${fx?'lv-fixed':''}" ${fx?`style="width:${all.reduce((s,c)=>s+wOf(c),0)}px"`:''}>
          ${fx?`<colgroup>${all.map(c=>`<col data-lv-col="${esc(c.k)}" style="width:${wOf(c)}px">`).join('')}</colgroup>`:''}
          <thead>${thead()}</thead><tbody>${slice.length?slice.map((r,j)=>`<tr class="${o.onRow?'clickable':''} ${o.rowClass?o.rowClass(r):''}" data-lv-i="${start+j}">${cols.map(c=>`<td class="${c.m?'hide-m':''} ${c.nw?'nw':''}">${cellHtml(c,r)}</td>`).join('')}${o.actions?`<td class="actions">${o.actions(r)}</td>`:''}</tr>`).join('')
            :`<tr><td colspan="${all.length}" class="muted lv-empty">${esc(typeof o.empty==='function'?o.empty():o.empty||'沒有資料')}</td></tr>`}</tbody></table></div>`;
      }
      pg(page<=1,page>=pages,n?`第 ${page} / ${pages} 頁`:'');
    }
    q('.lv-pager').classList.toggle('hidden',st.view!=='one'&&n<=ps&&page===1);
    if(o.after) o.after(body);
  }

  // 欄寬：拖拉標題右緣；第一次拖拉時把目前畫面寬度固定下來
  root.addEventListener('pointerdown',e=>{
    const h=e.target.closest('[data-lv-rz]'); if(!h||lvNarrow()) return;
    e.preventDefault(); e.stopPropagation();
    const table=root.querySelector('table'); if(!table) return;
    if(!fixedW()){ table.querySelectorAll('thead th').forEach(th=>{ st.w[th.dataset.lvK]=Math.round(th.getBoundingClientRect().width); }); render(); }
    const k=h.dataset.lvRz, t=root.querySelector('table'), col=t.querySelector(`col[data-lv-col="${CSS.escape(k)}"]`);
    const x0=e.clientX, w0=st.w[k]||120, tw0=parseFloat(t.style.width)||t.getBoundingClientRect().width;
    root.classList.add('lv-resizing');
    const mv=ev=>{ const w=Math.max(40,Math.round(w0+ev.clientX-x0)); st.w[k]=w; if(col) col.style.width=w+'px'; t.style.width=(tw0+w-w0)+'px'; };
    const up=()=>{ removeEventListener('pointermove',mv); removeEventListener('pointerup',up); root.classList.remove('lv-resizing'); save(); render(); };
    addEventListener('pointermove',mv); addEventListener('pointerup',up);
  });
  root.addEventListener('click',e=>{
    const t=e.target;
    if(t.closest('[data-lv-rz]')) return;
    const th=t.closest('th[data-lv-k]');
    if(th){ if(th.classList.contains('nosort')) return; const k=th.dataset.lvK; if(st.sort===k) st.dir=-st.dir; else { st.sort=k; st.dir=1; } save(); sortRows(); render(); return; }
    const v=t.closest('[data-lv-view]'); if(v){ const firstOnPage=(page-1)*(+st.ps||rows.length);
      if(v.dataset.lvView==='one'&&st.view!=='one') one=Math.min(firstOnPage,Math.max(0,rows.length-1));
      if(st.view==='one'&&v.dataset.lvView!=='one'&&+st.ps) page=Math.floor(one/+st.ps)+1;
      st.view=v.dataset.lvView; save(); render(); return; }
    const p=t.closest('[data-lv-pg]'); if(p){ const a=p.dataset.lvPg, pages=Math.max(1,Math.ceil(rows.length/(+st.ps||rows.length||1)));
      if(st.view==='one') one=a==='first'?0:a==='last'?rows.length-1:a==='prev'?one-1:one+1;
      else page=a==='first'?1:a==='last'?pages:a==='prev'?page-1:page+1;
      render(); if(st.view!=='one') root.scrollIntoView({block:'nearest'}); return; }
    if(t.closest('[data-lv-exp]')){ q('[data-lv-exp]+.lv-pop').classList.toggle('hidden'); return; }
    if(t.closest('[data-lv-colbtn]')){ const p=q('.lv-cols'); allCols.forEach(c=>{ p.querySelector(`[data-lv-col="${CSS.escape(c.k)}"]`).checked=shown(c); }); p.classList.toggle('hidden'); return; }
    if(t.closest('[data-lv-coldef]')){ st.show={}; cols=allCols.filter(shown); save(); q('.lv-cols').classList.add('hidden'); render(); return; }
    if(t.closest('.lv-cols')) return;
    const f=t.closest('[data-lv-fmt]'); if(f){ q('[data-lv-exp]+.lv-pop').classList.add('hidden'); exportAs(f.dataset.lvFmt); return; }
    if(t.closest('[data-lv-rw]')){ st.w={}; save(); render(); return; }
    if(!o.onRow||t.closest('button,a,input,select,textarea,label,.lv-bar,.lv-pager')) return;
    const r=t.closest('[data-lv-i]'); if(!r||(getSelection&&getSelection().toString())) return;
    const row=rows[+r.dataset.lvI]; if(row) o.onRow(row,e);
  });
  document.addEventListener('click',e=>{ const mm=e.target.closest('.lv-menu'); root.querySelectorAll('.lv-menu').forEach(m=>{ if(m!==mm) m.querySelector('.lv-pop').classList.add('hidden'); }); });
  root.addEventListener('change',e=>{ const cb=e.target.closest('[data-lv-col]'); if(!cb) return; st.show[cb.dataset.lvCol]=cb.checked; cols=allCols.filter(shown); save(); render(); });
  q('[data-lv-sort]').addEventListener('change',e=>{ const [k,d]=e.target.value.split('|'); st.sort=k; st.dir=+d; save(); sortRows(); render(); });
  q('[data-lv-ps]').addEventListener('change',e=>{ const first=(page-1)*(+st.ps||rows.length); st.ps=+e.target.value; page=st.ps?Math.floor(first/st.ps)+1:1; save(); render(); });

  function exportAs(fmt){
    if(!rows.length){ toast('目前沒有資料可以匯出'); return; }
    const name=`${o.title||'清單'}_${lvStamp()}`;
    const ec=fmt==='pdf'?cols.filter(c=>!c.noexp):(o.exportCols||cols.filter(c=>!c.noexp));
    const head=ec.map(c=>c.label), data=rows.map(r=>ec.map(c=>val(c,r)));
    if(fmt==='csv'){ const cell=v=>/[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;
      lvDownload(name+'.csv',[o.toCsv?o.toCsv(rows):'﻿'+[head,...data].map(r=>r.map(cell).join(',')).join('\r\n')],'text/csv;charset=utf-8'); }
    else if(fmt==='json') lvDownload(name+'.json',[o.toJson?o.toJson(rows):JSON.stringify(data.map(r=>Object.fromEntries(head.map((h,i)=>[h.replace(/\n/g,''),r[i]]))),null,1)],'application/json');
    else if(fmt==='xlsx') lvDownload(name+'.xlsx',[lvXlsx(head,data,o.title||'清單')],'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    else if(fmt==='pdf'){ lvPrint(name,o.title||'清單',head,data); return; }
    toast(`已匯出 ${rows.length} 筆`);
  }
  if(lvNarrow()&&!saved.view&&o.mobileView) st.view=o.mobileView;
  return {
    set(list,reset){ all=list||[]; if(reset){ page=1; one=0; } sortRows(); render(); },
    render, rows:()=>rows, root,
    get page(){ return page; }, set page(v){ page=v; render(); },
    goTo(pred){ const i=rows.findIndex(pred); if(i<0) return; one=i; if(+st.ps) page=Math.floor(i/+st.ps)+1; render(); },
  };
}

function lvDownload(name,parts,type){ const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob(parts,{type})); a.download=name; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },1000); }

// PDF：開啟列印對話框（中文字型由瀏覽器處理），選「另存為 PDF」即可存檔
function lvPrint(fileName,title,head,data){
  const f=document.createElement('iframe'); f.setAttribute('aria-hidden','true'); f.style.cssText='position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(f);
  const d=f.contentDocument, e=s=>esc(s).replace(/\n/g,'<br>');
  d.open(); d.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(fileName)}</title><style>
    @page{size:A4 landscape;margin:10mm}body{font-family:"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif;font-size:9pt;color:#000;margin:0}
    h1{font-size:13pt;margin:0 0 2px}p{margin:0 0 8px;color:#444}table{border-collapse:collapse;width:100%}
    th,td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top;word-break:break-word}th{background:#eee}
    thead{display:table-header-group}tr{page-break-inside:avoid}</style></head><body>
    <h1>${esc(title)}</h1><p>共 ${data.length} 筆　匯出時間 ${esc(new Date().toLocaleString('zh-TW',{hour12:false}))}</p>
    <table><thead><tr>${head.map(h=>`<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${data.map(r=>`<tr>${r.map(v=>`<td>${e(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`);
  d.close();
  setTimeout(()=>{ try{ f.contentWindow.focus(); f.contentWindow.print(); }catch(err){} setTimeout(()=>f.remove(),120000); },300);
  toast('已開啟列印視窗：印表機選「另存為 PDF」即可存成 PDF 檔');
}

/* ---------- Excel（.xlsx）：純文字儲存格，不需外部程式庫 ---------- */
function lvXlsx(head,data,sheet){
  const x=s=>String(s??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const cn=i=>{ let s=''; i++; while(i){ const m=(i-1)%26; s=String.fromCharCode(65+m)+s; i=(i-m-1)/26; } return s; };
  const len=v=>[...String(v||'').split('\n')[0]].reduce((n,ch)=>n+(ch.charCodeAt(0)>255?2:1),0);
  const widths=head.map((h,i)=>Math.min(60,Math.max(6,len(h)+2,...data.slice(0,500).map(r=>len(r[i])+1))));
  const row=(r,ri,s)=>`<row r="${ri}">${r.map((v,ci)=>v===''&&!s?'':`<c r="${cn(ci)}${ri}" t="inlineStr"${s?' s="1"':''}><is><t xml:space="preserve">${x(v)}</t></is></c>`).join('')}</row>`;
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main', rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships', pk='http://schemas.openxmlformats.org/package/2006/relationships';
  const sheetXml=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${row(head,1,1)}${data.map((r,i)=>row(r,i+2)).join('')}</sheetData></worksheet>`;
  const name=String(sheet).replace(/[\[\]:*?/\\]/g,' ').slice(0,31)||'Sheet1';
  const files=[
    ['[Content_Types].xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pk}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="${x(name)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pk}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ['xl/worksheets/sheet1.xml',sheetXml]];
  return lvZip(files.map(([n,s])=>[n,new TextEncoder().encode(s)]));
}
// 不壓縮（stored）的 zip
function lvZip(files){
  const T=lvZip.t||(lvZip.t=Array.from({length:256},(_,n)=>{ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; return c>>>0; }));
  const crc=b=>{ let c=0xFFFFFFFF; for(let i=0;i<b.length;i++) c=T[(c^b[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; };
  const parts=[], central=[]; let off=0;
  const hdr=(sig,fields)=>{ const b=new Uint8Array(fields.reduce((s,[,n])=>s+n,4)), v=new DataView(b.buffer); v.setUint32(0,sig,true); let p=4;
    for(const [val,n] of fields){ n===2?v.setUint16(p,val,true):v.setUint32(p,val,true); p+=n; } return b; };
  for(const [name,data] of files){
    const nm=new TextEncoder().encode(name), c=crc(data), dt=[0x5021,2],dd=[0x5A21,2];   // 2025-01-01 10:01
    const loc=hdr(0x04034b50,[[20,2],[0x0800,2],[0,2],dt,dd,[c,4],[data.length,4],[data.length,4],[nm.length,2],[0,2]]);
    parts.push(loc,nm,data);
    central.push(hdr(0x02014b50,[[20,2],[20,2],[0x0800,2],[0,2],dt,dd,[c,4],[data.length,4],[data.length,4],[nm.length,2],[0,2],[0,2],[0,2],[0,2],[0,4],[off,4]]),nm);
    off+=loc.length+nm.length+data.length;
  }
  const cdSize=central.reduce((s,b)=>s+b.length,0);
  const end=hdr(0x06054b50,[[0,2],[0,2],[files.length,2],[files.length,2],[cdSize,4],[off,4],[0,2]]);
  const all=[...parts,...central,end], out=new Uint8Array(all.reduce((s,b)=>s+b.length,0)); let p=0; for(const b of all){ out.set(b,p); p+=b.length; }
  return out;
}
