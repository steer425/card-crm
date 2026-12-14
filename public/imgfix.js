'use strict';
/* 名片影像自動校正（v1.19.0 起）：
   1. 找出名片範圍：先用「與背景的色差」，找不到再用「邊緣強度」（白名片放在淺色桌面也找得到）。
   2. 找四個角、修正透視（斜斜拍的梯形名片拉回長方形），同時轉正歪斜，裁掉名片以外的背景。
   3. 轉成橫式、自動調整亮度對比。
   4. （非同步）判斷文字方向：用本機文字辨識比較 0°／180°（必要時 90°／270°），把上下顛倒或橫躺的名片轉正。
   全部在瀏覽器以 canvas 運算，不上傳、不花 AI 額度。找不到明確的名片邊緣（例如掃描器已裁好的圖）時保持原圖範圍。 */
(function(root){
  const dims=s=>[s.naturalWidth||s.videoWidth||s.width, s.naturalHeight||s.videoHeight||s.height];
  const mk=(w,h)=>{ const c=document.createElement('canvas'); c.width=Math.max(1,Math.round(w)); c.height=Math.max(1,Math.round(h)); return c; };

  function toCanvas(src){
    const [w,h]=dims(src), c=mk(w,h); c.getContext('2d').drawImage(src,0,0); return c;
  }
  function rotateCanvas(src,deg){
    deg=((deg%360)+360)%360; if(!deg) return src;
    const [w,h]=dims(src), sw=deg%180!==0, c=mk(sw?h:w,sw?w:h);
    const g=c.getContext('2d'); g.translate(c.width/2,c.height/2); g.rotate(deg*Math.PI/180); g.drawImage(src,-w/2,-h/2); return c;
  }
  function scaledCanvas(src,maxSide){
    const [w,h]=dims(src), s=Math.min(1,maxSide/Math.max(w,h)), c=mk(w*s,h*s);
    c.getContext('2d').drawImage(src,0,0,c.width,c.height); return {c,s};
  }

  /* ---------- 1. 找名片範圍 ---------- */
  const DET=420;   // 偵測用縮小圖的長邊
  function dilate(mask,w,h,times){
    for(let k=0;k<times;k++){ const m2=new Uint8Array(w*h);
      for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; if(mask[i]||(x>0&&mask[i-1])||(x<w-1&&mask[i+1])||(y>0&&mask[i-w])||(y<h-1&&mask[i+w])) m2[i]=1; }
      mask=m2; }
    return mask;
  }
  function otsu(hist,N,minT){
    let sum=0; for(let i=0;i<256;i++) sum+=i*hist[i];
    let sB=0,wB=0,best=0,th=minT;
    for(let t=0;t<256;t++){ wB+=hist[t]; if(!wB) continue; const wF=N-wB; if(!wF) break; sB+=t*hist[t];
      const mB=sB/wB, mF=(sum-sB)/wF, v=wB*wF*(mB-mF)*(mB-mF); if(v>best){best=v;th=t;} }
    return Math.max(th,minT);
  }
  // 遮罩 A：與背景（四周邊框的中位色）的色差
  function maskByColor(p,w,h){
    const N=w*h, br=[],bg=[],bb=[];
    const add=(x,y)=>{ const i=(y*w+x)*4; br.push(p[i]);bg.push(p[i+1]);bb.push(p[i+2]); };
    for(let x=0;x<w;x++) for(const y of [0,1,h-2,h-1]) add(x,y);
    for(let y=0;y<h;y++) for(const x of [0,1,w-2,w-1]) add(x,y);
    const med=a=>{a.sort((x,y)=>x-y);return a[a.length>>1]}, R=med(br),G=med(bg),B=med(bb);
    const diff=new Uint8Array(N), hist=new Uint32Array(256);
    for(let i=0;i<N;i++){ const d=Math.min(255,Math.max(Math.abs(p[i*4]-R),Math.abs(p[i*4+1]-G),Math.abs(p[i*4+2]-B))); diff[i]=d; hist[d]++; }
    const th=otsu(hist,N,28), mask=new Uint8Array(N);
    for(let i=0;i<N;i++) mask[i]=diff[i]>th?1:0;
    return dilate(mask,w,h,2);
  }
  // 遮罩 B：邊緣強度（名片與背景顏色接近時，名片邊線仍是一條明顯的亮暗變化）
  function maskByEdge(p,w,h){
    const N=w*h, gy=new Float32Array(N);
    for(let i=0;i<N;i++) gy[i]=p[i*4]*0.299+p[i*4+1]*0.587+p[i*4+2]*0.114;
    // 先模糊一次，減少紙紋、木紋雜訊
    const bl=new Float32Array(N);
    for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){ const i=y*w+x; bl[i]=(gy[i]*4+gy[i-1]+gy[i+1]+gy[i-w]+gy[i+w])/8; }
    const mag=new Uint8Array(N), hist=new Uint32Array(256);
    for(let y=2;y<h-2;y++) for(let x=2;x<w-2;x++){ const i=y*w+x;
      const gx=bl[i+1-w]+2*bl[i+1]+bl[i+1+w]-bl[i-1-w]-2*bl[i-1]-bl[i-1+w];
      const gv=bl[i+w-1]+2*bl[i+w]+bl[i+w+1]-bl[i-w-1]-2*bl[i-w]-bl[i-w+1];
      const m=Math.min(255,Math.sqrt(gx*gx+gv*gv)/4); mag[i]=m; hist[m|0]++; }
    // 門檻：取前 12% 強的邊緣，至少 10
    let acc=0, th=255; for(;th>0;th--){ acc+=hist[th]; if(acc>N*0.12) break; }
    th=Math.max(th,10);
    const mask=new Uint8Array(N); for(let i=0;i<N;i++) mask[i]=mag[i]>th?1:0;
    return dilate(mask,w,h,2);
  }

  // 從遮罩找名片：回傳四個角（縮小圖座標，順序：左上、右上、右下、左下，依名片本身的方向）或 null
  function findCard(mask,w,h,maxFill=1){
    const N=w*h, bgm=new Uint8Array(N), st=[];
    // 從四周邊框灌水找背景；灌不到的就是前景（名片內部的白色也算進來）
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
    if(!bestLab || bestN<N*0.04 || bestN>N*0.97) return null;   // 太小（沒找到）或幾乎整張（已經裁好）
    // 用邊緣找時：名片＝一圈邊線圍住的紙面，裡面大多不是邊緣；如果整塊幾乎都是邊緣，那是一堆文字或花紋，不是名片
    if(maxFill<1){ let e=0; for(let i=0;i<N;i++) if(lab[i]===bestLab&&mask[i]) e++; if(e/bestN>maxFill) return null; }
    // 邊界點：每一列最左最右、每一欄最上最下
    const pts=[];
    for(let y=0;y<h;y++){ let l=-1,r=-1; for(let x=0;x<w;x++) if(lab[y*w+x]===bestLab){ if(l<0)l=x; r=x; } if(l>=0) pts.push([l,y+0.5],[r+1,y+0.5]); }
    for(let x=0;x<w;x++){ let t=-1,b=-1; for(let y=0;y<h;y++) if(lab[y*w+x]===bestLab){ if(t<0)t=y; b=y; } if(t>=0) pts.push([x+0.5,t],[x+0.5,b+1]); }
    // 試 -45°~45° 找面積最小的外接矩形（大致方向）
    let R=null;
    for(let deg=-45;deg<=45;deg+=0.5){
      const a=deg*Math.PI/180, cs=Math.cos(-a), sn=Math.sin(-a);
      let minx=1e9,maxx=-1e9,miny=1e9,maxy=-1e9;
      for(const [x,y] of pts){ const u=x*cs-y*sn, v=x*sn+y*cs; if(u<minx)minx=u; if(u>maxx)maxx=u; if(v<miny)miny=v; if(v>maxy)maxy=v; }
      const area=(maxx-minx)*(maxy-miny);
      if(!R||area<R.area-0.5) R={area,a,cs,sn,minx,maxx,miny,maxy};
    }
    const RW=R.maxx-R.minx, RH=R.maxy-R.miny;
    if(RW<8||RH<8) return null;
    // 四個邊各自用最小平方法擬合直線（避開圓角），交點＝四個角 → 可修正透視
    const side={l:[],r:[],t:[],b:[]}, tol=Math.min(RW,RH)*0.18;
    for(const [x,y] of pts){
      const u=x*R.cs-y*R.sn, v=x*R.sn+y*R.cs, d={l:u-R.minx,r:R.maxx-u,t:v-R.miny,b:R.maxy-v};
      let k='l'; for(const q of ['r','t','b']) if(d[q]<d[k]) k=q;
      if(d[k]>tol) continue;
      const along=(k==='l'||k==='r')?(v-R.miny)/RH:(u-R.minx)/RW;
      if(along<0.12||along>0.88) continue;
      side[k].push((k==='l'||k==='r')?[v,u]:[u,v]);
    }
    const fit=(arr,def)=>{   // 回傳 [a,b]：座標2 = a*座標1 + b
      if(arr.length<6) return [0,def];
      let sx=0,sy=0,sxx=0,sxy=0; for(const [x,y] of arr){ sx+=x; sy+=y; sxx+=x*x; sxy+=x*y; }
      const n=arr.length, den=n*sxx-sx*sx; if(Math.abs(den)<1e-6) return [0,def];
      let a=(n*sxy-sx*sy)/den; const b=(sy-a*sx)/n;
      if(Math.abs(a)>0.25) return [0,def];   // 太斜，不可信
      return [a,b];
    };
    const L=fit(side.l,R.minx), Rr=fit(side.r,R.maxx), T=fit(side.t,R.miny), B=fit(side.b,R.maxy);
    // 左右邊：u = a*v + b；上下邊：v = a*u + b
    const meet=(V,H)=>{ const u=(V[0]*H[1]+V[1])/(1-V[0]*H[0]); return [u,H[0]*u+H[1]]; };
    let q=[meet(L,T),meet(Rr,T),meet(Rr,B),meet(L,B)];
    const rc=[[R.minx,R.miny],[R.maxx,R.miny],[R.maxx,R.maxy],[R.minx,R.maxy]];
    if(q.some((c,i)=>!isFinite(c[0])||!isFinite(c[1])||Math.hypot(c[0]-rc[i][0],c[1]-rc[i][1])>Math.min(RW,RH)*0.25)) q=rc;
    const quadArea=Math.abs(q.reduce((s,c,i)=>{ const d=q[(i+1)%4]; return s+c[0]*d[1]-d[0]*c[1]; },0))/2;
    if(bestN/quadArea<0.86 || bestN/R.area<0.72) return null;      // 形狀不像四邊形名片，不冒險裁切
    const top=Math.hypot(q[1][0]-q[0][0],q[1][1]-q[0][1]), bot=Math.hypot(q[2][0]-q[3][0],q[2][1]-q[3][1]);
    const lft=Math.hypot(q[3][0]-q[0][0],q[3][1]-q[0][1]), rgt=Math.hypot(q[2][0]-q[1][0],q[2][1]-q[1][1]);
    const ratio=Math.max(top+bot,lft+rgt)/Math.min(top+bot,lft+rgt);
    if(ratio<1.15||ratio>2.6) return null;                           // 長寬比不像名片
    // 轉回縮小圖座標
    const quad=q.map(([u,v])=>[u*R.cs+v*R.sn, -u*R.sn+v*R.cs]);
    return {quad, angle:R.a, area:bestN};
  }

  // 在縮小圖上找名片：回傳 {quad（原圖座標）, angle, method} 或 null
  function detect(src){
    const [W0,H0]=dims(src), s=Math.min(1,DET/Math.max(W0,H0)), w=Math.max(8,Math.round(W0*s)), h=Math.max(8,Math.round(H0*s));
    const c=mk(w,h), g=c.getContext('2d',{willReadFrequently:true}); g.drawImage(src,0,0,w,h);
    const p=g.getImageData(0,0,w,h).data;
    let r=findCard(maskByColor(p,w,h),w,h), method='color';
    if(!r){ r=findCard(maskByEdge(p,w,h),w,h,0.75); method='edge'; }
    if(!r) return null;
    return {quad:r.quad.map(([x,y])=>[x/s,y/s]), angle:r.angle, method, scale:s};
  }

  /* ---------- 2. 透視修正 ---------- */
  // 求把目的地矩形 (0,0)-(W,H) 對應到來源四邊形的投影矩陣（8 個參數）
  function homography(W,H,q){
    const D=[[0,0],[W,0],[W,H],[0,H]], A=[], bv=[];
    for(let i=0;i<4;i++){ const [u,v]=D[i], [x,y]=q[i];
      A.push([u,v,1,0,0,0,-u*x,-v*x]); bv.push(x);
      A.push([0,0,0,u,v,1,-u*y,-v*y]); bv.push(y); }
    for(let c=0;c<8;c++){   // 高斯消去
      let piv=c; for(let r=c+1;r<8;r++) if(Math.abs(A[r][c])>Math.abs(A[piv][c])) piv=r;
      [A[c],A[piv]]=[A[piv],A[c]]; [bv[c],bv[piv]]=[bv[piv],bv[c]];
      if(Math.abs(A[c][c])<1e-12) return null;
      for(let r=0;r<8;r++){ if(r===c) continue; const f=A[r][c]/A[c][c]; if(!f) continue;
        for(let k=c;k<8;k++) A[r][k]-=f*A[c][k]; bv[r]-=f*bv[c]; } }
    return bv.map((v,i)=>v/A[i][i]);
  }
  // 把來源圖中的四邊形 q（原圖座標）拉成 W×H 的長方形；inset＝四周再往內裁掉的像素
  function warpQuad(src,q,W,H,ix,iy){
    const [W0,H0]=dims(src), f=Math.min(1,3000/Math.max(W0,H0));   // 很大的照片先縮小，避免手機記憶體不足
    const sc=mk(W0*f,H0*f), sg=sc.getContext('2d',{willReadFrequently:true}); sg.drawImage(src,0,0,sc.width,sc.height);
    const sw=sc.width, sh=sc.height, sp=sg.getImageData(0,0,sw,sh).data;
    const k=Math.min(1,f*1.02), OW=Math.max(1,Math.round((W-2*ix)*k)), OH=Math.max(1,Math.round((H-2*iy)*k));
    const hm=homography(W,H,q.map(([x,y])=>[x*f,y*f])); if(!hm) return null;
    const out=mk(OW,OH), og=out.getContext('2d'), im=og.createImageData(OW,OH), op=im.data;
    const [a,b,c,d,e,g2,h1,h2]=hm;
    for(let j=0;j<OH;j++){ const v=iy+(j+0.5)/k;
      for(let i=0;i<OW;i++){ const u=ix+(i+0.5)/k, z=h1*u+h2*v+1, x=(a*u+b*v+c)/z-0.5, y=(d*u+e*v+g2)/z-0.5;
        const o=(j*OW+i)*4;
        let x0=Math.floor(x), y0=Math.floor(y); const fx=x-x0, fy=y-y0;
        if(x0<0){x0=0;} if(y0<0){y0=0;} if(x0>sw-2) x0=sw-2; if(y0>sh-2) y0=sh-2;
        const p00=(y0*sw+x0)*4, p10=p00+4, p01=p00+sw*4, p11=p01+4;
        for(let ch=0;ch<3;ch++){ const t=sp[p00+ch]*(1-fx)+sp[p10+ch]*fx, bt=sp[p01+ch]*(1-fx)+sp[p11+ch]*fx; op[o+ch]=t*(1-fy)+bt*fy; }
        op[o+3]=255; } }
    og.putImageData(im,0,0); return out;
  }

  /* ---------- 3. 亮度對比 ---------- */
  // 自動調整亮度對比：把最暗 1%、最亮 1% 拉到 0~255（增益上限 1.8 倍，避免過度）
  function autoLevels(c){
    const g=c.getContext('2d',{willReadFrequently:true}), im=g.getImageData(0,0,c.width,c.height), p=im.data, hist=new Uint32Array(256);
    const step=Math.max(1,Math.floor(p.length/4/200000));
    let n=0; for(let i=0;i<p.length;i+=4*step){ hist[(p[i]*77+p[i+1]*150+p[i+2]*29)>>8]++; n++; }
    let lo=0,hi=255,a=0; while(lo<255&&(a+=hist[lo])<n*0.01) lo++; a=0; while(hi>0&&(a+=hist[hi])<n*0.01) hi--;
    if(hi-lo<40||(lo<6&&hi>249)) return c;
    // 增益被限制在 1.8 倍時，以最亮的地方（名片紙面）為準對齊到白色，避免文字少的白名片整張變暗（v1.19.0 修正）
    const gain=Math.min(1.8,255/(hi-lo)), lut=new Uint8ClampedArray(256);
    for(let v=0;v<256;v++) lut[v]=255-(hi-v)*gain;
    for(let i=0;i<p.length;i+=4){ p[i]=lut[p[i]]; p[i+1]=lut[p[i+1]]; p[i+2]=lut[p[i+2]]; }
    g.putImageData(im,0,0); return c;
  }

  // 相機畫面上的對位框（寬 78%、長寬比 1.75，置中）
  function cropGuide(src){
    const [W,H]=dims(src); let w=W*0.78, h=w/1.75; if(h>H*0.86){ h=H*0.86; w=h*1.75; }
    const c=mk(w,h); c.getContext('2d').drawImage(src,(W-w)/2,(H-h)/2,w,h,0,0,c.width,c.height); return c;
  }
  // 斜拍時遠端會被壓扁：用四個角推算名片真正的長寬比（Zhang & He 白板校正法，假設光軸在畫面中央）。算不出來回傳 0
  function trueRatio(q,W0,H0){
    const u0=W0/2, v0=H0/2, m1=[...q[0],1], m2=[...q[1],1], m4=[...q[2],1], m3=[...q[3],1];
    const cr=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]], dt=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
    const k2=dt(cr(m1,m4),m3)/dt(cr(m2,m4),m3), k3=dt(cr(m1,m4),m2)/dt(cr(m3,m4),m2);
    const n2=m2.map((v,i)=>k2*v-m1[i]), n3=m3.map((v,i)=>k3*v-m1[i]);
    if(Math.abs(n2[2])<1e-9||Math.abs(n3[2])<1e-9) return 0;   // 幾乎沒有透視
    const f2=-((n2[0]*n3[0]-(n2[0]*n3[2]+n2[2]*n3[0])*u0+n2[2]*n3[2]*u0*u0)+(n2[1]*n3[1]-(n2[1]*n3[2]+n2[2]*n3[1])*v0+n2[2]*n3[2]*v0*v0))/(n2[2]*n3[2]);
    if(!(f2>0)) return 0;
    const nn=n=>((n[0]-u0*n[2])**2+(n[1]-v0*n[2])**2)/f2+n[2]*n[2];
    const r=Math.sqrt(nn(n2)/nn(n3));
    return isFinite(r)?r:0;
  }
  function cropQuad(src,d){
    const q=d.quad, len=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
    let W=Math.max(len(q[0],q[1]),len(q[3],q[2])), H=Math.max(len(q[0],q[3]),len(q[1],q[2]));
    // 明顯透視（對邊長度差 4% 以上）時，用推算的長寬比修正被壓扁的那一邊
    const skew=Math.max(Math.abs(len(q[0],q[1])-len(q[3],q[2]))/W, Math.abs(len(q[0],q[3])-len(q[1],q[2]))/H);
    if(skew>0.04){ const [W0,H0]=dims(src), r=trueRatio(q,W0,H0), lr=Math.max(r,1/r);
      if(r&&lr>=1.15&&lr<=2.6){ if(W/H>r) H=W/r; else W=H*r; } }
    // 往內縮：抵銷偵測時膨脹的 2 像素（縮小圖單位），再多縮 1%，去掉邊緣殘留的背景與陰影
    const ix=2.5/d.scale+W*0.01, iy=2.5/d.scale+H*0.01;
    if(W-2*ix<20||H-2*iy<20) return null;
    return warpQuad(src,q,W,H,ix,iy);
  }
  // 主流程（同步）：回傳 {canvas, cropped}。opts.guide：相機拍攝時，偵測不到名片邊緣就裁成對位框範圍
  function autoCorrect(src,opts={}){
    let d=null, out=null;
    try{ d=detect(src); if(d) out=cropQuad(src,d); }catch(e){ console.warn('名片偵測失敗',e); out=null; }
    if(!out){ d=null; out=opts.guide?cropGuide(src):toCanvas(src); }
    if(out.height>out.width) out=rotateCanvas(out,90);             // 先轉成橫式；直式名片與上下顛倒由 upright() 判斷
    return {canvas:autoLevels(out), cropped:!!d||!!opts.guide, method:d?d.method:''};
  }

  /* ---------- 4. 文字方向（上下顛倒、橫躺） ---------- */
  // 用瀏覽器本機文字辨識（Tesseract，英文＋數字模型約 3 MB，第一次下載後瀏覽器會記住）比較各方向「看得懂的字」有多少。
  // 名片幾乎都有電話號碼、Email、英文，所以只用英文模型就能判斷，速度快、不花 AI 額度。
  const TESS_URL='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  let tessLoad=null, owP=null, disabled=false;
  function loadTess(){
    if(root.Tesseract) return Promise.resolve();
    if(!tessLoad) tessLoad=new Promise((ok,no)=>{ const s=document.createElement('script'); s.src=TESS_URL; s.onload=ok;
      s.onerror=()=>{ tessLoad=null; no(new Error('無法載入文字辨識元件')); }; document.head.appendChild(s); });
    return tessLoad;
  }
  function orientWorker(){
    if(!owP) owP=(async()=>{ await loadTess(); const w=await root.Tesseract.createWorker('eng',1);
      await w.setParameters({tessedit_pageseg_mode:'11'}); return w; })().catch(e=>{ owP=null; throw e; });
    return owP;
  }
  const timeout=(p,ms)=>Promise.race([p,new Promise((_,no)=>setTimeout(()=>no(new Error('timeout')),ms))]);
  // 「看得懂的字」分數：信心 ≥ 70 的英數字詞，依長度加權
  function textScore(data){
    let s=0; for(const wd of (data&&data.words)||[]){ const t=String(wd.text||'').replace(/[^A-Za-z0-9@]/g,'');
      if(t.length>=2&&wd.confidence>=70) s+=Math.min(t.length,12)*wd.confidence/100; }
    return Math.round(s*10)/10;
  }
  // 回傳 {deg（要再順時針轉幾度：0/90/180/270）, scores}；無法判斷時 deg=0
  async function upright(cv,opts={}){
    if(disabled||root.IMGFIX_NO_ORIENT) return {deg:0,scores:{},skipped:true};
    const t0=Date.now();
    const w=await timeout(orientWorker(),opts.loadTimeout||45000);
    const base=scaledCanvas(cv,1100).c, scores={};
    const sc=async deg=>{ if(scores[deg]===undefined) scores[deg]=textScore((await w.recognize(rotateCanvas(base,deg))).data); return scores[deg]; };
    await sc(0); await sc(180);
    let best=scores[0]>=scores[180]?0:180;
    // 0° 與 180° 都幾乎讀不到字：可能是直式名片（目前被轉成橫的），再試 90°／270°
    if(Math.max(scores[0],scores[180])<6){ await sc(90); await sc(270);
      for(const d of [90,270]) if(scores[d]>=6&&scores[d]>scores[best]*2) best=d; }
    // 要有明顯差距才轉，避免沒有英數字的名片被亂轉
    if(best!==0&&!(scores[best]>=6&&scores[best]>=scores[0]*1.6+2)) best=0;
    return {deg:best,scores,ms:Date.now()-t0};
  }
  // 完整流程（非同步）：裁切校正 → 判斷方向並轉正。opts.orient=false 時不判斷方向
  async function process(src,opts={}){
    const r=autoCorrect(src,opts); r.deg=0;
    if(opts.orient!==false){
      try{ const o=await upright(r.canvas,opts); r.deg=o.deg; r.scores=o.scores; if(o.deg) r.canvas=rotateCanvas(r.canvas,o.deg); }
      catch(e){ console.warn('名片方向判斷略過：',e.message); }
    }
    return r;
  }
  // 只回傳角度（給自己管理旋轉角度的畫面用，例如掃描暫存）
  async function uprightDeg(cv,opts){ try{ return (await upright(cv,opts)).deg; }catch(e){ console.warn('名片方向判斷略過：',e.message); return 0; } }

  root.ImgFix={autoCorrect,process,upright,uprightDeg,rotateCanvas,toCanvas,detect,textScore,_disable:v=>{disabled=!!v;}};
})(typeof self!=='undefined'?self:this);
