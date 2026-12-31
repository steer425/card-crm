'use strict';
/* 設置（左下角，v1.27.0，rules.md §20）：字型大小、配色、個人設定。存在伺服器 prefs.ui，每個帳號一份；localStorage 只是快取 */
function uiSet(x){ ui=uiClean(x); uiApply(ui); document.body.classList.toggle('nav-mini',ui.mini); try{ localStorage.setItem(UI_KEY,JSON.stringify(ui)); }catch(e){} }
// 登入後呼叫一次：以伺服器的設定為準，沒有設定過就用預設值（不沿用同一台電腦上一個人的設定）
// 沒存過設置的人沿用舊版記在這台電腦的選單收合狀態
function uiFromPrefs(prefs){ let mini=false; try{ mini=localStorage.getItem('crm_nav_mini')==='1'; }catch(e){} uiSet(prefs.ui||{...UI_DEFAULT,mini}); }
async function uiSave(x){ const old=ui; uiSet(x); try{ await savePref('ui',ui); }catch(e){ uiSet(old); throw e; } }

function openSettings(){
  const now={...ui}, d={...ui};
  const m=openModal(`<h2>設置</h2><div class="body">
    <h3 class="set-h" id="setFs">字型大小</h3><div class="seg" role="radiogroup" aria-labelledby="setFs">${UI_SIZES.map(([v,n])=>`<label><input type="radio" name="setFs" value="${v}" ${v===d.fs?'checked':''}><span style="font-size:${14*v}px">${n}</span></label>`).join('')}</div>
    <h3 class="set-h" id="setTh">配色</h3><div class="themes" role="radiogroup" aria-labelledby="setTh">${Object.entries(UI_THEMES).map(([k,[n,a,b]])=>`<label><input type="radio" name="setTh" value="${k}" ${k===d.theme?'checked':''}><span class="sw" style="background:linear-gradient(90deg,${a} 50%,${b} 50%)"></span>${n}</label>`).join('')}</div>
    <h3 class="set-h">個人設定</h3>
    <label for="setHome">登入後先開啟</label><select id="setHome"><option value="">系統預設（客戶名片）</option>${tabInfo().map(x=>`<option value="${esc(x.t)}">${esc(x.icon+' '+x.label)}</option>`).join('')}</select>
    <p><label style="display:inline-flex;gap:6px;color:var(--text)"><input type="checkbox" id="setMini" ${d.mini?'checked':''}> 左側選單預設收合（電腦版）</label></p>
    <p class="muted">以上設定會記在您的帳號，換電腦登入也一樣，不影響其他人。</p></div>
    <div class="foot"><button type="button" class="btn" data-def>恢復預設</button><span class="spacer" style="flex:1"></span><button type="button" class="btn" data-n>取消</button><button type="button" class="btn pri" data-y>儲存</button></div>`);
  m.dataset.locked='1'; setTimeout(()=>m.querySelector('[name=setFs]:checked')?.focus(),30); const q=s=>m.querySelector(s); q('#setHome').value=d.home; if(q('#setHome').selectedIndex<0) q('#setHome').value='';
  m.addEventListener('change',e=>{ if(e.target.name==='setFs') d.fs=+e.target.value; if(e.target.name==='setTh') d.theme=e.target.value; uiApply(d); });   // 立即預覽
  q('[data-def]').onclick=()=>{ Object.assign(d,UI_DEFAULT); q(`[name=setFs][value="1"]`).checked=true; q('[name=setTh][value=blue]').checked=true; q('#setHome').value=''; q('#setMini').checked=false; uiApply(d); };
  q('[data-n]').onclick=()=>{ uiApply(now); m.remove(); };
  q('[data-y]').onclick=()=>busy(q('[data-y]'),async()=>{ await uiSave({...d,home:q('#setHome').value,mini:q('#setMini').checked}); m.remove(); toast('設定已儲存'); });
}
