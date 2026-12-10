'use strict';
/* 選擇相機（v1.18.1，rules.md §10）：電腦有多支相機時（內建鏡頭、USB 相機、用藍牙連結的手機），讓使用者選要用哪一支，並記住選擇。
   Windows 11「手機連結」可把 Android 手機當成電腦的相機（設定 → 藍牙與裝置 → 行動裝置 → 開啟「作為連線的相機使用」），
   連好後手機會出現在這個選單裡。所有「開啟相機」的功能一律用 CamPick.open() 取得畫面，並用 CamPick.bind() 放相機選單。 */
const CamPick=(()=>{
  const KEY='crm_cam_id';
  const saved=()=>{ try{ return localStorage.getItem(KEY)||''; }catch(e){ return ''; } };
  const save=id=>{ try{ id?localStorage.setItem(KEY,id):localStorage.removeItem(KEY); }catch(e){} };
  // hi：要求的解析度 [寬, 高]
  async function open(hi=[1920,1080]){
    const base={width:{ideal:hi[0]},height:{ideal:hi[1]}}, id=saved();
    if(id){
      try{ return await navigator.mediaDevices.getUserMedia({video:{...base,deviceId:{exact:id}},audio:false}); }
      catch(e){ if(e.name==='NotAllowedError') throw e; save(''); }   // 之前選的相機不在了（例如手機斷線）：改用預設
    }
    return navigator.mediaDevices.getUserMedia({video:{...base,facingMode:{ideal:'environment'}},audio:false});
  }
  async function list(){ try{ return (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput'); }catch(e){ return []; } }
  // 把相機選單放進 sel（<select>）；stream＝目前開著的畫面；onChange(deviceId) 由呼叫的功能重新開相機
  async function bind(sel,stream,onChange){
    const cams=await list(), cur=stream&&stream.getVideoTracks()[0]&&stream.getVideoTracks()[0].getSettings().deviceId||'';
    sel.innerHTML=cams.map((c,i)=>`<option value="${esc(c.deviceId)}" ${c.deviceId===cur?'selected':''}>${esc(c.label||('相機 '+(i+1)))}</option>`).join('');
    sel.classList.toggle('hidden',cams.length<2);
    sel.title='選擇相機（用藍牙／手機連結的手機也會出現在這裡）';
    sel.onchange=()=>{ save(sel.value); onChange(sel.value); };
  }
  return {open,list,bind,save};
})();
