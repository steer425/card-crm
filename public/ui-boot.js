'use strict';
/* 設置（v1.27.0，rules.md §20）：放在 <head>、style.css 之前，畫面出現前先套用上次的外觀，避免閃一下預設顏色 */
const UI_KEY='crm_ui', UI_DEFAULT={theme:'blue',fs:1,home:'',mini:false};
const UI_THEMES={blue:['深藍（預設）','#1d2b3a','#1f6feb'],green:['墨綠','#17332a','#1b7f5c'],wine:['酒紅','#35181f','#a8324a'],purple:['紫色','#261d3f','#6b46c1'],gray:['石墨灰','#22272d','#44515f'],dark:['深色','#0c1117','#2f6fdb']};
const UI_SIZES=[[.9,'小'],[1,'標準'],[1.15,'大'],[1.3,'特大']];
// 不認得的值一律改回預設，舊版或壞掉的設定不會弄壞畫面
function uiClean(x){ x=x&&typeof x==='object'?x:{}; return {
  theme:Object.hasOwn(UI_THEMES,x.theme)?x.theme:UI_DEFAULT.theme, fs:UI_SIZES.some(s=>s[0]===x.fs)?x.fs:1,
  home:typeof x.home==='string'?x.home.slice(0,40):'', mini:x.mini===true}; }
function uiApply(x){ const r=document.documentElement; r.dataset.theme=x.theme; r.style.setProperty('--fs',x.fs); }
let ui=uiClean((()=>{ try{ return JSON.parse(localStorage.getItem(UI_KEY)); }catch(e){ return null; } })());
uiApply(ui);
