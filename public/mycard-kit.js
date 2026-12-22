'use strict';
/* 我的名片共用元件（v1.18.0）：網頁名片畫面、LINE 名片（Flex Message）、vCard、各種連結。
   主程式（mycard.js 的預覽）、公開網頁名片（share.html）、LINE 分享頁（liff.html）都用這一份，畫面才會一致。
   卡片資料格式（同 /api/public/card/<slug>）：{slug, data:{欄位}, imgs:{photo:true,...}, web:{theme,qr}, line:{theme,hero,btns}, liff_id} */
(function(root){
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // 名片欄位（與 lib/mycard.js 的 MY_KEYS 一致）。group：base 基本、contact 聯絡、social 社群、more 介紹
  const FIELDS=[
    {k:'name',label:'中文姓名',g:'base'},{k:'ename',label:'英文姓名',g:'base'},{k:'title',label:'職稱',g:'base'},{k:'dept',label:'部門',g:'base'},
    {k:'company',label:'公司名稱',g:'base',span:2},{k:'abbr',label:'公司英文名稱／簡稱',g:'base'},
    {k:'mobile',label:'手機',g:'contact'},{k:'tel',label:'公司電話（分機用 #）',g:'contact'},{k:'fax',label:'傳真',g:'contact'},
    {k:'email',label:'Email',g:'contact',span:2},{k:'line',label:'LINE ID',g:'contact',ph:'例如 abc123 或 @官方帳號'},
    {k:'web',label:'網站',g:'contact',span:2,ph:'https://'},{k:'taxid',label:'統一編號',g:'contact'},
    {k:'addr',label:'地址',g:'contact',span:3},
    {k:'fb',label:'Facebook',g:'social',ph:'網址或帳號'},{k:'ig',label:'Instagram',g:'social',ph:'網址或帳號'},
    {k:'intro',label:'自我介紹',g:'more',span:3,area:3},{k:'services',label:'服務項目',g:'more',span:3,area:3,ph:'一行一項'},
  ];
  const IMGS=[{k:'photo',label:'大頭照'},{k:'img_front',label:'名片正面'},{k:'img_back',label:'名片背面'}];
  const THEMES={blue:{name:'海藍',c:'#1f5fbf'},green:{name:'森綠',c:'#1a7a55'},orange:{name:'暖橘',c:'#c75a1c'},red:{name:'酒紅',c:'#a3324b'},dark:{name:'墨黑',c:'#2b2f36'},purple:{name:'靛紫',c:'#5b45a8'}};
  const color=t=>(THEMES[t]||THEMES.blue).c;
  const LINE_BTNS=[{k:'mobile',label:'撥打手機'},{k:'tel',label:'撥打公司電話'},{k:'line',label:'加 LINE 好友'},{k:'web',label:'開啟網站'},{k:'map',label:'地圖導航'},{k:'card',label:'查看網頁名片'}];

  /* ---------- 連結 ---------- */
  const telUri=v=>{ const t=String(v||'').split(/[\/、,，;；]/)[0].replace(/(分機|ext\.?|轉)/ig,'#'); const [main,ext]=t.split('#'); const n=main.replace(/[^\d+]/g,''); return n.length>=6?'tel:'+n+(ext&&ext.replace(/\D/g,'')?','+ext.replace(/\D/g,''):''):''; };
  const firstEmail=v=>String(v||'').split(/[;；,，\s]+/).find(x=>/@/.test(x))||'';
  function lineUrl(v){ v=String(v||'').trim(); if(!v) return ''; if(/^https?:\/\//i.test(v)) return v;
    return v.startsWith('@')?'https://line.me/R/ti/p/'+encodeURIComponent(v):'https://line.me/ti/p/~'+encodeURIComponent(v); }
  const mapUrl=a=>a?'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(a):'';
  const social=(v,base)=>{ v=String(v||'').trim(); if(!v) return ''; if(/^https?:\/\//i.test(v)) return v; return base+encodeURIComponent(v.replace(/^@/,'')); };
  const safeUrl=u=>/^(https?:|tel:|mailto:)/i.test(u)?u:'';
  function links(d){
    return {mobile:telUri(d.mobile),tel:telUri(d.tel),email:firstEmail(d.email)?'mailto:'+firstEmail(d.email):'',line:lineUrl(d.line),
      web:d.web&&/^https?:\/\//i.test(d.web)?d.web:'',map:mapUrl(d.addr),fb:social(d.fb,'https://www.facebook.com/'),ig:social(d.ig,'https://www.instagram.com/')};
  }
  const shareUrl=(c,origin)=>(origin||location.origin)+'/share/'+c.slug;
  const liffUrl=c=>c.liff_id?'https://liff.line.me/'+c.liff_id+'?slug='+encodeURIComponent(c.slug):'';
  const pubImg=(c,k,origin)=>(origin||location.origin)+'/api/public/card/'+encodeURIComponent(c.slug)+'/img/'+k;

  /* ---------- 網頁名片 ---------- */
  // opt.img(k)：圖片網址（預設為公開網址）；opt.preview：預覽（按鈕不動作）；opt.qr(text)：產生 QR code SVG 的函式
  function renderWeb(c,opt={}){
    const d=c.data||{}, L=links(d), th=color(c.web&&c.web.theme), img=opt.img||(k=>pubImg(c,k,opt.origin));
    const nm=d.name||d.ename||'（未填姓名）', initial=(d.name||d.ename||'?').trim().charAt(0).toUpperCase();
    const act=[['mobile','📱','手機'],['tel','☎️','電話'],['email','✉️','Email'],['line','💬','LINE'],['web','🌐','網站'],['map','📍','地圖'],['fb','📘','Facebook'],['ig','📷','Instagram']]
      .filter(([k])=>L[k]).map(([k,ic,lb])=>`<a class="wc-act" href="${esc(safeUrl(L[k]))}" ${/^https?:/.test(L[k])?'target="_blank" rel="noopener"':''}><i>${ic}</i><span>${lb}</span></a>`).join('');
    const row=(lb,v,href)=>v?`<div class="wc-row"><span class="wc-lb">${lb}</span><span class="wc-v">${href?`<a href="${esc(safeUrl(href))}" ${/^https?:/.test(href)?'target="_blank" rel="noopener"':''}>${esc(v)}</a>`:esc(v)}</span></div>`:'';
    const lines=s=>esc(s).replace(/\n/g,'<br>');
    const svc=d.services?`<ul class="wc-svc">${String(d.services).split(/\n+/).map(x=>x.trim()).filter(Boolean).map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:'';
    const cardImgs=['img_front','img_back'].filter(k=>c.imgs&&c.imgs[k]).map(k=>`<img src="${esc(img(k))}" alt="${k==='img_front'?'名片正面':'名片背面'}" loading="lazy">`).join('');
    const url=shareUrl(c,opt.origin);
    // 公司認證標章（v1.21.0）：只有伺服器判定「經公司審查、內容沒改過、名片有效」時才有 c.badge
    const B=c.badge, host=(opt.origin||location.origin).replace(/^https?:\/\//,'');
    const badge=B?`<details class="wc-badge"><summary>${B.logo?`<img src="${esc((opt.origin||'')+B.logo)}" alt="">`:''}<span><b>✔ ${esc(B.org)} 認證名片</b>${B.en?`<small>${esc(B.en)}</small>`:''}</span></summary>
      <p>這張名片的內容已經由「${esc(B.org)}」審查確認${B.at?`（${esc(new Date(B.at).toLocaleDateString('zh-TW'))}）`:''}，是該公司的正式人員名片。名片內容被修改、或人員離職時，標章會自動消失。</p>
      <p>防詐騙提醒：請確認瀏覽器網址是 <b>${esc(host)}/share/${esc(c.slug)}</b>。標章只會出現在這個網站上，截圖或其他網址上的標章都不算數。</p></details>`:'';
    // 公司申請確認（v1.24.0）：公司還沒確認這個人的身分
    const wait=c.confirming?`<div class="wc-wait"><b>⏳ 名片確認中</b><br>「${esc(c.confirming.org)}」還沒有確認這張名片的公司身分。</div>`:'';
    return `<div class="wc" style="--wc:${th}">
      <div class="wc-top"></div>
      <div class="wc-head">
        <div class="wc-photo">${c.imgs&&c.imgs.photo?`<img src="${esc(img('photo'))}" alt="">`:`<span>${esc(initial)}</span>`}</div>
        <h1 class="wc-name">${esc(nm)}</h1>
        ${d.name&&d.ename?`<div class="wc-ename">${esc(d.ename)}</div>`:''}
        ${d.title||d.dept?`<div class="wc-title">${esc([d.dept,d.title].filter(Boolean).join('　'))}</div>`:''}
        ${d.company||d.abbr?`<div class="wc-co">${esc(d.company||'')}${d.company&&d.abbr?'<br>':''}${d.abbr?`<span>${esc(d.abbr)}</span>`:''}</div>`:''}
      </div>
      ${badge}${wait}
      ${act?`<div class="wc-acts">${act}</div>`:''}
      <div class="wc-sec">
        ${row('手機',d.mobile,L.mobile)}${row('電話',d.tel,L.tel)}${row('傳真',d.fax)}${row('Email',d.email,L.email)}${row('LINE',d.line,L.line)}
        ${row('網站',d.web,L.web)}${row('地址',d.addr,L.map)}${row('統一編號',d.taxid)}${row('Facebook',d.fb,L.fb)}${row('Instagram',d.ig,L.ig)}
      </div>
      ${d.intro?`<div class="wc-sec"><h2>自我介紹</h2><p>${lines(d.intro)}</p></div>`:''}
      ${svc?`<div class="wc-sec"><h2>服務項目</h2>${svc}</div>`:''}
      ${cardImgs?`<div class="wc-sec wc-imgs"><h2>名片</h2>${cardImgs}</div>`:''}
      <div class="wc-btns">
        <button type="button" class="wc-btn pri" data-wc="vcf">加入聯絡人</button>
        <button type="button" class="wc-btn" data-wc="share">分享名片</button>
        <a class="wc-btn line" data-wc="line" href="${esc(liffUrl(c)||'https://line.me/R/share?text='+encodeURIComponent(nm+' 的名片 '+url))}" target="_blank" rel="noopener">傳到 LINE</a>
      </div>
      ${c.web&&c.web.qr!==false&&opt.qr?`<div class="wc-qr">${opt.qr(url)}<div>掃描 QR code 開啟這張名片</div></div>`:''}
    </div>`;
  }

  /* ---------- vCard（加入聯絡人） ---------- */
  function vcard(c,origin){
    const d=c.data||{}, e=s=>String(s||'').replace(/\\/g,'\\\\').replace(/\n/g,'\\n').replace(/([,;])/g,'\\$1');
    const L=['BEGIN:VCARD','VERSION:3.0'];
    const nm=d.name||d.ename||'';
    L.push('FN:'+e(nm)); L.push('N:'+e(nm)+';;;;');
    if(d.company||d.dept) L.push('ORG:'+e(d.company||d.abbr)+(d.dept?';'+e(d.dept):''));
    if(d.title) L.push('TITLE:'+e(d.title));
    if(d.mobile) L.push('TEL;TYPE=CELL:'+e(d.mobile));
    if(d.tel) L.push('TEL;TYPE=WORK,VOICE:'+e(d.tel));
    if(d.fax) L.push('TEL;TYPE=WORK,FAX:'+e(d.fax));
    String(d.email||'').split(/[;；,，\s]+/).filter(x=>/@/.test(x)).forEach(m=>L.push('EMAIL;TYPE=INTERNET:'+e(m)));
    if(d.addr) L.push('ADR;TYPE=WORK:;;'+e(d.addr)+';;;;');
    if(d.web) L.push('URL:'+e(d.web));
    L.push('URL;TYPE=名片:'+e(shareUrl(c,origin)));
    const note=[d.ename&&d.name?'英文姓名：'+d.ename:'',d.line?'LINE：'+d.line:'',d.taxid?'統一編號：'+d.taxid:'',d.intro||''].filter(Boolean).join('\n');
    if(note) L.push('NOTE:'+e(note));
    L.push('END:VCARD');
    return L.join('\r\n')+'\r\n';
  }

  /* ---------- LINE 名片（Flex Message） ---------- */
  // 依名片資料產生一則 Flex Message（bubble）。LINE 的按鈕只接受 http(s)、tel、line 連結，所以 Email 不做按鈕（放在內容）
  function buildFlex(c,origin){
    origin=origin||location.origin;
    const d=c.data||{}, ln=c.line||{}, btns=ln.btns||{}, th=color(ln.theme), L=links(d);
    const T=(text,o={})=>({type:'text',text:String(text),wrap:true,...o});
    const info=[['手機',d.mobile],['電話',d.tel],['Email',firstEmail(d.email)],['LINE',d.line],['地址',d.addr]].filter(([,v])=>v)
      .map(([k,v])=>({type:'box',layout:'baseline',spacing:'sm',contents:[T(k,{size:'xs',color:'#8a8f98',flex:2,wrap:false}),T(v,{size:'sm',color:'#333333',flex:7})]}));
    const body=[];
    // 公司認證標章（LINE 名片只能用文字；點「查看網頁名片」可看到完整標章與說明）
    if(c.badge) body.push({type:'box',layout:'baseline',spacing:'sm',margin:'none',contents:[T('✔ '+c.badge.org+' 認證名片',{size:'xs',color:'#1a7a55',weight:'bold'})]});
    if(c.confirming) body.push(T('⏳ 名片確認中',{size:'xs',color:'#a55a00',weight:'bold'}));
    if(d.company) body.push(T(d.company,{size:'xs',color:'#8a8f98',margin:c.badge||c.confirming?'sm':'none'}));
    body.push(T(d.name||d.ename||'（未填姓名）',{size:'xl',weight:'bold',color:'#111111',margin:d.company?'sm':'none'}));
    if(d.name&&d.ename) body.push(T(d.ename,{size:'sm',color:'#666666'}));
    if(d.title||d.dept) body.push(T([d.dept,d.title].filter(Boolean).join('　'),{size:'sm',color:th,weight:'bold',margin:'sm'}));
    if(info.length){ body.push({type:'separator',margin:'lg'}); body.push({type:'box',layout:'vertical',margin:'lg',spacing:'sm',contents:info}); }
    const card=shareUrl(c,origin);
    const acts=[['mobile','撥打手機',L.mobile],['tel','撥打公司電話',L.tel],['line','加 LINE 好友',L.line],['web','開啟網站',L.web],['map','地圖導航',L.map],['card','查看網頁名片',card]]
      .filter(([k,,u])=>btns[k]!==false&&u);
    const bubble={type:'bubble',size:'mega'};
    if(ln.hero&&ln.hero!=='none'&&c.imgs&&c.imgs[ln.hero])
      bubble.hero={type:'image',url:pubImg(c,ln.hero,origin),size:'full',aspectMode:ln.hero==='photo'?'cover':'fit',aspectRatio:ln.hero==='photo'?'1:1':'16:9',backgroundColor:'#f4f5f7',
        action:{type:'uri',label:'網頁名片',uri:card}};
    bubble.body={type:'box',layout:'vertical',paddingAll:'20px',contents:body};
    if(acts.length) bubble.footer={type:'box',layout:'vertical',spacing:'sm',paddingAll:'14px',contents:acts.map(([k,lb,u],i)=>({type:'button',height:'sm',
      style:i===0?'primary':'secondary',...(i===0?{color:th}:{}),action:{type:'uri',label:lb,uri:u}}))};
    bubble.styles={hero:{backgroundColor:'#f4f5f7'}};
    return bubble;
  }
  const flexMessage=(c,origin)=>({type:'flex',altText:((c.data&&(c.data.name||c.data.ename))||'')+' 的名片',contents:buildFlex(c,origin)});

  // 在瀏覽器預覽 Flex（只支援上面用到的元件），外觀接近 LINE 聊天室裡看到的樣子
  function renderFlex(b){
    const sz={xxs:10,xs:11,sm:13,md:14,lg:16,xl:19,xxl:22};
    const node=n=>{
      if(!n) return '';
      if(n.type==='text') return `<div class="fx-t" style="font-size:${sz[n.size]||14}px;color:${esc(n.color||'#111')};${n.weight==='bold'?'font-weight:700;':''}${n.flex!==undefined?'flex:'+n.flex+';':''}${n.margin&&n.margin!=='none'?'margin-top:6px;':''}${n.wrap===false?'white-space:nowrap;':''}">${esc(n.text)}</div>`;
      if(n.type==='separator') return '<hr class="fx-sep">';
      if(n.type==='button') return `<a class="fx-b ${n.style==='primary'?'pri':''}" ${n.color?`style="background:${esc(n.color)}"`:''} href="${esc(safeUrl(n.action.uri)||'#')}" target="_blank" rel="noopener">${esc(n.action.label)}</a>`;
      if(n.type==='box') return `<div class="fx-box ${n.layout}" style="${n.margin&&n.margin!=='none'?'margin-top:12px;':''}${n.paddingAll?'padding:'+n.paddingAll+';':''}">${(n.contents||[]).map(node).join('')}</div>`;
      return '';
    };
    return `<div class="fx-bubble">${b.hero?`<div class="fx-hero" style="aspect-ratio:${b.hero.aspectRatio.replace(':','/')}"><img src="${esc(b.hero.url)}" alt="" style="object-fit:${b.hero.aspectMode==='cover'?'cover':'contain'}"></div>`:''}${node(b.body)}${b.footer?node(b.footer):''}</div>`;
  }

  root.MyCardKit={FIELDS,IMGS,THEMES,LINE_BTNS,color,links,shareUrl,liffUrl,pubImg,renderWeb,vcard,buildFlex,flexMessage,renderFlex,esc};
})(typeof self!=='undefined'?self:this);
