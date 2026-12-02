'use strict';
/* 上傳檔案檢查（rules.md §6）：所有上傳都先經過這裡，格式或大小不符就跳出警語並阻擋。
   上限依實測訂定（見 rules.md）：超過時告訴使用者上限與如何分批，不要讓瀏覽器卡住或當掉。 */
const UPLOAD_RULES={
  image:{label:'圖片',ext:['jpg','jpeg','png','webp'],maxMB:20,hint:'請用 JPG 或 PNG 圖片（iPhone 的 HEIC 照片請先轉成 JPG，或直接用相機拍照上傳）'},
  pdf:{label:'PDF',ext:['pdf'],maxMB:50,maxPages:30,maxCards:200,hint:'請用 PDF 檔'},
  sheet:{label:'CSV／Excel',ext:['csv','xlsx'],maxMB:5,maxRows:1000,hint:'請用 CSV 或 Excel（.xlsx）檔；舊的 .xls 請在 Excel 另存成 .xlsx 或 CSV'},
  import:{label:'CSV／JSON',ext:['csv','json'],maxMB:20,maxRows:20000,hint:'請用本系統匯出的 CSV／JSON，或「名片資料管理」CSV'},
};
const fileExt=f=>(String(f&&f.name||'').match(/\.([a-z0-9]+)$/i)||['',''])[1].toLowerCase();
const fmtMB=b=>(b/1048576).toFixed(b<10485760?1:0)+' MB';
// 檢查一個或多個檔案：kinds＝允許的種類（例如 ['pdf','image']）。回傳錯誤訊息（沒問題回傳空字串）
function checkUpload(files,kinds,opt={}){
  files=[...(files||[])].filter(Boolean); if(!files.length) return '';
  const rules=kinds.map(k=>UPLOAD_RULES[k]);
  if(opt.maxFiles&&files.length>opt.maxFiles) return `一次最多選 ${opt.maxFiles} 個檔案（這次選了 ${files.length} 個），請分批上傳。`;
  for(const f of files){
    const ext=fileExt(f), r=rules.find(x=>x.ext.includes(ext))||(ext===''&&/^image\/(jpeg|png|webp)$/.test(f.type)&&kinds.includes('image')?UPLOAD_RULES.image:null);
    if(!r) return `「${f.name||'檔案'}」的格式不支援。\n${rules.map(x=>x.hint).join('\n')}`;
    if(!f.size) return `「${f.name}」是空的檔案，請重新選擇。`;
    if(f.size>r.maxMB*1048576) return `「${f.name}」太大（${fmtMB(f.size)}），${r.label} 每個檔案最多 ${r.maxMB} MB。\n請把檔案分成幾個較小的檔案後再分次上傳${r===UPLOAD_RULES.pdf?'（例如掃描時每次掃 20 頁以內，或用 PDF 工具分割）':''}。`;
  }
  return '';
}
// 檢查並在不符合時跳出警語；回傳 true 表示可以繼續
function uploadOk(files,kinds,opt){ const e=checkUpload(files,kinds,opt); if(e){ (typeof alertBox==='function'?alertBox:alert)('無法上傳：\n'+e); return false; } return true; }
// 資料筆數或頁數超過上限時，讓使用者選這次要處理的範圍（分段處理），回傳 [from,to]（1 起算）或 null（取消）
function rangeDialog({total,max,unit,what}){
  return new Promise(res=>{
    const m=openModal(`<h2>${esc(what)}超過單次上限</h2><div class="body">
      <p>這個檔案有 <b>${total}</b> ${unit}，一次最多處理 <b>${max}</b> ${unit}（再多瀏覽器可能會卡住）。</p>
      <p>請選擇這次要處理的範圍，處理完再上傳同一個檔案、選下一段：</p>
      <p>從第 <input type="number" id="rgFrom" min="1" max="${total}" value="1" style="width:90px"> ${unit}到第 <input type="number" id="rgTo" min="1" max="${total}" value="${Math.min(total,max)}" style="width:90px"> ${unit}</p>
      <p class="muted" id="rgHint"></p><div class="err" id="rgErr"></div></div>
      <div class="foot"><button class="btn" data-n>取消</button><button class="btn pri" data-y>處理這一段</button></div>`,1);
    const f=m.querySelector('#rgFrom'), t=m.querySelector('#rgTo');
    const parts=Math.ceil(total/max); m.querySelector('#rgHint').textContent=`建議分 ${parts} 次：`+Array.from({length:Math.min(parts,6)},(_,i)=>`${i*max+1}～${Math.min(total,(i+1)*max)}`).join('、')+(parts>6?'⋯':'');
    f.oninput=()=>{ t.value=Math.min(total,(+f.value||1)+max-1); };
    m.querySelector('[data-n]').onclick=()=>{ m.remove(); res(null); };
    m.querySelector('[data-y]').onclick=()=>{ const a=Math.max(1,Math.floor(+f.value||1)), b=Math.min(total,Math.floor(+t.value||a));
      if(b<a){ m.querySelector('#rgErr').textContent='結束不能小於開始'; return; }
      if(b-a+1>max){ m.querySelector('#rgErr').textContent=`一次最多 ${max} ${unit}`; return; }
      m.remove(); res([a,b]); };
  });
}
