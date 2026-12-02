'use strict';
/* 名片影像基本校正：找出名片範圍 → 轉正（修正歪斜）→ 裁成名片大小 → 轉成橫式 → 自動調整亮度對比。
   純瀏覽器 canvas 運算，不需外部元件。找不到明確的名片邊緣（例如掃描器已裁好的圖）時保持原圖範圍，只做亮度校正。 */
(function(root){
  const dims=s=>[s.naturalWidth||s.videoWidth||s.width, s.naturalHeight||s.videoHeight||s.height];

  function toCanvas(src){
    const [w,h]=dims(src), c=document.createElement('canvas'); c.width=w; c.height=h;
    c.getContext('2d').drawImage(src,0,0); return c;
  }
  function rotateCanvas(src,deg){
    deg=((deg%360)+360)%360; if(!deg) return src;
    const [w,h]=dims(src), c=document.createElement('canvas'), sw=deg%180!==0;
    c.width=sw?h:w; c.height=sw?w:h;
    const g=c.getContext('2d'); g.translate(c.width/2,c.height/2); g.rotate(deg*Math.PI/180); g.drawImage(src,-w/2,-h/2); return c;
  }

  // 在縮小圖上找名片：回傳 {angle(弧度), minx,maxx,miny,maxy（旋轉後座標，縮小圖單位）, scale} 或 null
  function detect(src){
    const [W0,H0]=dims(src), s=Math.min(1,420/Math.max(W0,H0)), w=Math.max(8,Math.round(W0*s)), h=Math.max(8,Math.round(H0*s));
    const c=document.createElement('canvas'); c.width=w; c.height=h;
    const g=c.getContext('2d',{willReadFrequently:true}); g.drawImage(src,0,0,w,h);
    const p=g.getImageData(0,0,w,h).data, N=w*h;
    // 背景色：取四周邊框像素的中位數
    const br=[],bg=[],bb=[];
    for(let x=0;x<w;x++) for(const y of [0,1,h-2,h-1]){ const i=(y*w+x)*4; br.push(p[i]);bg.push(p[i+1]);bb.push(p[i+2]); }
    for(let y=0;y<h;y++) for(const x of [0,1,w-2,w-1]){ const i=(y*w+x)*4; br.push(p[i]);bg.push(p[i+1]);bb.push(p[i+2]); }
    const med=a=>{a.sort((x,y)=>x-y);return a[a.length>>1]}, R=med(br),G=med(bg),B=med(bb);
    // 與背景的色差
    const diff=new Uint8Array(N), hist=new Uint32Array(256);
    for(let i=0;i<N;i++){ const d=Math.min(255,Math.max(Math.abs(p[i*4]-R),Math.abs(p[i*4+1]-G),Math.abs(p[i*4+2]-B))); diff[i]=d; hist[d]++; }
    // Otsu 門檻，至少 28（避免把背景雜訊當成名片）
    let sum=0; for(let i=0;i<256;i++) sum+=i*hist[i];
    let sB=0,wB=0,best=0,th=28;
    for(let t=0;t<256;t++){ wB+=hist[t]; if(!wB) continue; const wF=N-wB; if(!wF) break; sB+=t*hist[t];
      const mB=sB/wB, mF=(sum-sB)/wF, v=wB*wF*(mB-mF)*(mB-mF); if(v>best){best=v;th=t;} }
    th=Math.max(th,28);
    let mask=new Uint8Array(N); for(let i=0;i<N;i++) mask[i]=diff[i]>th?1:0;
    // 膨脹 2 次，把名片邊線連起來
    for(let k=0;k<2;k++){ const m2=new Uint8Array(N);
      for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; if(mask[i]||(x>0&&mask[i-1])||(x<w-1&&mask[i+1])||(y>0&&mask[i-w])||(y<h-1&&mask[i+w])) m2[i]=1; }
      mask=m2; }
    // 從四周邊框灌水找背景；灌不到的就是前景（名片內部的白色也算進來）
    const bgm=new Uint8Array(N), st=[];
    const push=i=>{ if(!mask[i]&&!bgm[i]){bgm[i]=1;st.push(i);} };
    for(let x=0;x<w;x++){push(x);push((h-1)*w+x);} for(let y=0;y<h;y++){push(y*w);push(y*w+w-1);}
    while(st.length){ const i=st.pop(), x=i%w, y=(i-x)/w; if(x>0)push(i-1); if(x<w-1)push(i+1); if(y>0)push(i-w); if(y<h-1)push(i+w); }
    // 最大的前景連通區塊。碰到畫面邊緣的（桌緣、鍵盤、手指等）不算名片，名片要完整在畫面內才裁切
    const lab=new Int32Array(N); let bestLab=0,bestN=0,cur=0;
    for(let i=0;i<N;i++){ if(bgm[i]||lab[i]) continue; cur++; let n=0, edge=false; st.push(i); lab[i]=cur;
      while(st.length){ const j=st.pop(); n++; const x=j%w, y=(j-x)/w;
        if(x===0||y===0||x===w-1||y===h-1) edge=true;
        for(const k of [x>0?j-1:-1,x<w-1?j+1:-1,y>0?j-w:-1,y<h-1?j+w:-1]) if(k>=0&&!bgm[k]&&!lab[k]){lab[k]=cur;st.push(k);} }
      if(!edge&&n>bestN){bestN=n;bestLab=cur;} }
    if(!bestLab || bestN<N*0.04 || bestN>N*0.97) return null;   // 太小（沒找到）或幾乎整張（已經裁好）   // 太小（沒找到）或幾乎整張（已經裁好）
    // 每一列最左、最右的點 → 試 -45°~45° 找面積最小的外接矩形
    const pts=[];
    for(let y=0;y<h;y++){ let l=-1,r=-1; for(let x=0;x<w;x++) if(lab[y*w+x]===bestLab){ if(l<0)l=x; r=x; } if(l>=0){pts.push([l,y],[r+1,y],[l,y+1],[r+1,y+1]);} }
    let bestA=null;
    for(let deg=-45;deg<=45;deg+=0.5){
      const a=deg*Math.PI/180, cs=Math.cos(-a), sn=Math.sin(-a);
      let minx=1e9,maxx=-1e9,miny=1e9,maxy=-1e9;
      for(const [x,y] of pts){ const u=x*cs-y*sn, v=x*sn+y*cs; if(u<minx)minx=u; if(u>maxx)maxx=u; if(v<miny)miny=v; if(v>maxy)maxy=v; }
      const area=(maxx-minx)*(maxy-miny);
      if(!bestA||area<bestA.area-0.5) bestA={area,angle:a,minx,maxx,miny,maxy};
    }
    if(bestN/bestA.area<0.82) return null;                         // 形狀不像矩形，不冒險裁切
    const ratio=Math.max(bestA.maxx-bestA.minx,bestA.maxy-bestA.miny)/Math.min(bestA.maxx-bestA.minx,bestA.maxy-bestA.miny);
    if(ratio<1.2||ratio>2.4) return null;                          // 長寬比不像名片
    return {...bestA, scale:s};
  }

  // 自動調整亮度對比：把最暗 1%、最亮 1% 拉到 0~255（增益上限 1.8 倍，避免過度）
  function autoLevels(c){
    const g=c.getContext('2d',{willReadFrequently:true}), im=g.getImageData(0,0,c.width,c.height), p=im.data, hist=new Uint32Array(256);
    const step=Math.max(1,Math.floor(p.length/4/200000));
    let n=0; for(let i=0;i<p.length;i+=4*step){ hist[(p[i]*77+p[i+1]*150+p[i+2]*29)>>8]++; n++; }
    let lo=0,hi=255,a=0; while(lo<255&&(a+=hist[lo])<n*0.01) lo++; a=0; while(hi>0&&(a+=hist[hi])<n*0.01) hi--;
    if(hi-lo<40||(lo<6&&hi>249)) return c;
    const gain=Math.min(1.8,255/(hi-lo)), lut=new Uint8ClampedArray(256);
    for(let v=0;v<256;v++) lut[v]=(v-lo)*gain;
    for(let i=0;i<p.length;i+=4){ p[i]=lut[p[i]]; p[i+1]=lut[p[i+1]]; p[i+2]=lut[p[i+2]]; }
    g.putImageData(im,0,0); return c;
  }

  // 相機畫面上的對位框（寬 78%、長寬比 1.75，置中）
  function cropGuide(src){
    const [W,H]=dims(src); let w=W*0.78, h=w/1.75; if(h>H*0.86){ h=H*0.86; w=h*1.75; }
    const c=document.createElement('canvas'); c.width=Math.round(w); c.height=Math.round(h);
    c.getContext('2d').drawImage(src,(W-w)/2,(H-h)/2,w,h,0,0,c.width,c.height); return c;
  }
  // 主流程：回傳 {canvas, cropped}。opts.guide：相機拍攝時，偵測不到名片邊緣就裁成對位框範圍
  function autoCorrect(src,opts={}){
    const d=detect(src);
    let out;
    if(d){
      // 往內縮：抵銷偵測時膨脹的 2 像素，再多縮 1%，去掉邊緣殘留的背景與陰影
      const s=d.scale, bw=(d.maxx-d.minx)/s, bh=(d.maxy-d.miny)/s, ix=3/s+bw*0.01, iy=3/s+bh*0.01;
      out=document.createElement('canvas'); out.width=Math.round(bw-2*ix); out.height=Math.round(bh-2*iy);
      const g=out.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,out.width,out.height);
      g.translate(-(d.minx/s)-ix,-(d.miny/s)-iy); g.rotate(-d.angle); g.drawImage(src,0,0);
    } else out=opts.guide?cropGuide(src):toCanvas(src);
    if(out.height>out.width) out=rotateCanvas(out,90);             // 一律轉成橫式
    return {canvas:autoLevels(out), cropped:!!d||!!opts.guide};
  }

  root.ImgFix={autoCorrect,rotateCanvas,toCanvas,detect};
})(typeof self!=='undefined'?self:this);
