import * as T from 'three';
import {firPhotoPixels} from './forest-atlas-photo.js';
import {randomSeed, smooth, saturate} from './noise.js';
import {roadProfile} from './road-shape.js';
import {DEFAULT_SEED,cellRandom} from './world-seed.js';
import {absolutePoint} from '../render/draw-space.js';
import {landmarkNeighbors} from './landmark-layout.js';
import {uniform,positionGeometry,positionLocal,modelWorldMatrix,vec2,vec3,vec4,dot,sin,attribute,referenceAttribute,instanceColor,vertexColor,texture,uv,select,smoothstep,float,mix} from 'three/tsl';

// Original, deterministic needle foliage atlas. Thousands of thin, staggered
// needles and several snow clumps follow real branching stems, not a solid
// triangular green polygon. Two padded cells share one alpha-tested material.
function needlesAtlas(referenceCrown=false) {
  // Use real photographed needle silhouettes, layered into the same compact
  // native folded-branch UV layout. Runtime cost equals the old painted atlas.
  if(referenceCrown){const tex=new T.DataTexture(firPhotoPixels(),512,256);
    tex.name='Fir / Poly Haven CC0 photo needle atlas + local snow';tex.colorSpace=T.SRGBColorSpace;
    tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;tex.generateMipmaps=true;
    tex.anisotropy=4;tex.needsUpdate=true;return tex;}
  const size=256,w=size*2,h=size,data=new Uint8Array(w*h*4);
  const rand=randomSeed(0x5cec0781);
  function stroke(x0,y0,x1,y1,radius,r,g,b,alpha=1) {
    const vx=x1-x0,vy=y1-y0,len2=vx*vx+vy*vy,reach=radius+.58;
    const minX=Math.max(4,Math.floor(Math.min(x0,x1)-reach)),maxX=Math.min(size-5,Math.ceil(Math.max(x0,x1)+reach)),
      minY=Math.max(4,Math.floor(Math.min(y0,y1)-reach)),maxY=Math.min(size-5,Math.ceil(Math.max(y0,y1)+reach));
    const opacity=1-(1-alpha)**Math.max(1,radius*1.24);
    for(let py=minY;py<=maxY;py++)for(let px=minX;px<=maxX;px++){
      const dx=px+.5-x0,dy=py+.5-y0,t=len2?saturate((dx*vx+dy*vy)/len2):0;
      const ex=dx-t*vx,ey=dy-t*vy,d2=ex*ex+ey*ey;
      if(d2>=reach*reach)continue;
      const v=saturate(reach-Math.sqrt(d2))*opacity*smooth((size-4-px)/12);
      const j=(py*w+px)*4,old=data[j+3]/255,a=v+old*(1-v);
      if(!a)continue;
      data[j]=(r*v+data[j]*old*(1-v))/a;data[j+1]=(g*v+data[j+1]*old*(1-v))/a;
      data[j+2]=(b*v+data[j+2]*old*(1-v))/a;data[j+3]=255*a;
    }
  }
  const packs=[];
  const center=u=>128+12*Math.sin((u-.35)*Math.PI)+3*Math.sin(u*7.9);
  stroke(12,center(.05),243,center(.95),2.20,51,54,49);
  for(let i=0;i<15;i++)for(const side of [-1,1]){
    const u=.045+i*.055+(rand()-.5)*.044;
    const ax=u*size,ay=center(u);
    const height=96*Math.pow(Math.sin(Math.PI*u),.77)*(1-.35*u)*(.42+.67*rand());
    const bx=Math.min(245,ax+11+height*.50),by=ay+side*height;
    // A shaded core under the individual needles keeps the entire spray
    // legible when the mip chain integrates it into a distant snow bough.
    // Paired dense pads around branch forks separate slow, heavy clumps
    // of snow from the fine, hanging fringe. Bake once for both LODs.
    if((i+(side>0?1:0))%3!==0){
      const f=.24+.25*rand(),cx=ax+(bx-ax)*f,cy=ay+(by-ay)*f;
      packs.push({x:cx,y:cy,sx:7+height*.17,sy:5+height*.105,shade:.79+.19*rand()});
      stroke(ax,ay,cx,cy,2.1+height*.047,51,60,55,.77);
      stroke(cx,cy,bx*.72+ax*.28,by*.72+ay*.28,1.4+height*.025,52,61,55,.74);
    }
    const tuft=Math.min(4.3,1.65+height*.044);
    stroke(ax,ay,bx,by,tuft,50,57,54,.57);
    stroke(ax,ay,bx,by,.68,51,55,49);
    const length=Math.hypot(bx-ax,by-ay),dx=(bx-ax)/length,dy=(by-ay)/length;
    // Fork the primary spray into real sprigs, each with a separate
    // hanging stem, dark undercut and densely needled taper.
    for(let fork=0;fork<3;fork++){
      const ft=.24+fork*.23+(rand()-.5)*.12,fx=ax+(bx-ax)*ft,fy=ay+(by-ay)*ft;
      const arm=(13+20*rand())*(1-ft*.55),sign=fork%2?1:-1;
      const ex=fx+arm*(dx*.72-dy*sign*.68),ey=fy+arm*(dy*.72+dx*sign*.68);
      stroke(fx,fy,ex,ey,1.08+rand()*.65,43,52,48,.91);
      const n=Math.max(4,Math.round(arm*.51));
      for(let k=1;k<=n;k++){
        const f=k/(n+1),tx=fx+(ex-fx)*f,ty=fy+(ey-fy)*f;
        const thin=(7+10*rand())*(1-.65*f);
        for(const wing of [-1,1]){
          const a=Math.atan2(ey-fy,ex-fx)+wing*(.49+.43*rand());
          stroke(tx,ty,tx+thin*Math.cos(a),ty+thin*Math.sin(a),.62+rand()*.27,
            42+rand()*12,51+rand()*14,46+rand()*12,.95);
        }
      }
      if((fork+i)%2===0){
        packs.push({x:fx+(ex-fx)*.37,y:fy+(ey-fy)*.37,sx:5+arm*.25,sy:4+arm*.16,shade:.81+.18*rand()});
        stroke(fx,fy,fx+(ex-fx)*.54,fy+(ey-fy)*.54,2.4+arm*.065,46,57,51,.88);
      }
    }
    const n=Math.round(length/3.15);
    for(let k=0;k<n;k++){
      const f=(k+.5)/n,tx=ax+(bx-ax)*f,ty=ay+(by-ay)*f;
      const len=(8+rand()*12)*(1-.56*f),shade=.84+.22*rand();
      for(const wing of [-1,1]){
        const direction=.47+.31*rand(),spread=.71+.24*rand();
        const ex=tx+len*(dx*direction-dy*wing*spread),ey=ty+len*(dy*direction+dx*wing*spread);
        const green=53+rand()*13;
        stroke(tx,ty,ex,ey,.66+rand()*.24,49*shade,(green+2)*shade,51*shade,.92);
      }
    }
  }
  for(let i=0;i<65;i++){
    const u=.08+i*.0131,side=i%2?1:-1,x=u*size,y=center(u);
    const length=19*(1-u)*(.5+rand()*.6);
    stroke(x,y,x+length*.64,y+side*length,.65,39,58,33,.93);
  }
  // The snow cell shares exactly the same cutout coverage. Snow deposits
  // on isolated upper boughs, and falls off near the thin needle tips.
  // Raster only the local footprint of each powder pocket. No full-atlas
  // scan per pocket, and no repeated distance calculation for covered stems.
  const powder=new Float32Array(size*h);
  for(const a of packs){
    const x0=Math.max(0,Math.floor(a.x-1.28*a.sx)),x1=Math.min(size-1,Math.ceil(a.x+1.28*a.sx));
    const y0=Math.max(0,Math.floor(a.y-1.48*a.sy)),y1=Math.min(h-1,Math.ceil(a.y+1.48*a.sy));
    for(let x=x0;x<=x1;x++){
      const t=(x-a.x)/a.sx,line=.16*Math.sin(3*t+a.y*.15);
      for(let y=y0;y<=y1;y++){
        const d=t*t+((y-a.y)/a.sy-line)**2,j=y*size+x;
        if(d<1.6)powder[j]=Math.max(powder[j],smooth((1.45-d)*1.8)*a.shade);
      }
    }
  }
  for(let y=0;y<h;y++)data.copyWithin((y*w+size)*4,y*w*4,(y*w+size)*4);
  for(let y=0;y<h;y++)for(let x=0;x<size;x++){
    const j=(y*w+x)*4,k=j+size*4,deposit=powder[y*size+x];
    if(!data[j+3]||!deposit)continue;
    // Thin dark melt lines, compact white caps around branch forks and
    // granular crowns rather than tinting an entire needle card white.
    // Tiny, repeatable grain is a material property of packed powder,
    // rather than a repeating colour stripe on all the finest needles.
    let hsh=Math.imul(x+23,0x27d4eb2d)^Math.imul(y+71,0x165667b1);
    hsh=Math.imul(hsh^(hsh>>>15),0x85ebca6b);const grain=((hsh^(hsh>>>13))>>>0)/4294967295;
    const granular=.84+.14*grain+.030*Math.sin(x*.39+y*.18)*Math.sin(y*.59);
    const cap=smooth(deposit*1.13)*granular;
    // Broken dark undercuts between compacted snow pockets and foliage;
    // the actual cutout remains byte-identical to the dry needle atlas.
    const rim=smooth((deposit-.12)*1.9)*(1-smooth((deposit-.45)*2.0));
    const shadow=1-rim*(.10+.08*Math.sin(x*.24-y*.13)**2);
    data[k]=(data[k]*(1-cap)+208*cap)*shadow;
    data[k+1]=(data[k+1]*(1-cap)+215*cap)*shadow;
    data[k+2]=(data[k+2]*(1-cap)+218*cap)*shadow;
  }
  // Extend edge RGB under transparent pixels to avoid black mip fringes.
  for(let i=0;i<data.length;i+=4)if(!data[i+3]){
    data[i]=46;data[i+1]=54;data[i+2]=50;
  }
  const tex=new T.DataTexture(data,w,h);
  tex.name='Spruce branch atlas • procedural needles & snow';tex.colorSpace=T.SRGBColorSpace;
  tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;tex.generateMipmaps=true;
  tex.anisotropy=4;tex.needsUpdate=true;return tex;
}

function barkHeight(){
  const n=256,bytes=new Uint8Array(n*n),rand=randomSeed(819);
  // Elongated, randomly broken bark plates on a toroidal grid. The
  // nearest two sites define real jagged fissures with varying widths,
  // rather than repeating the same smooth sine rib down the trunk.
  const nx=24,ny=7,sites=Array.from({length:nx*ny},()=>[.5+(rand()-.5)*.81,.5+(rand()-.5)*.74,rand()]);
  const wrap=(v,m)=>(v%m+m)%m;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const u=x*2*Math.PI/n,v=y*2*Math.PI/n;
    const sx=x/n*nx+.27*Math.sin(v*2+u*4)+.11*Math.cos(v*9-u*6),
      sy=y/n*ny+.14*Math.sin(5*u+3*v)+.075*Math.sin(11*u-2*v);
    const cx=Math.floor(sx),cy=Math.floor(sy);
    let nearest=Infinity,next=Infinity,tone=.5;
    for(let j=cy-2;j<=cy+2;j++)for(let i=cx-2;i<=cx+2;i++){
      const p=sites[wrap(j,ny)*nx+wrap(i,nx)],du=sx-i-p[0],dv=(sy-j-p[1])*.86;
      const distance=du*du+dv*dv;
      if(distance<nearest){next=nearest;nearest=distance;tone=p[2];}
      else if(distance<next)next=distance;
    }
    const edge=next-nearest,deep=1-smooth(edge/.21),ridge=smooth(edge/.48);
    const flow=u+.025*Math.sin(v*3+u*4)+.011*Math.cos(v*9-u*6);
    const hair=(.5+.5*Math.cos(flow*51+Math.sin(v*7-u*3)))**9;
    const split=.5+.5*Math.sin(3*v+6*u+Math.sin(7*v));
    const rough=111+ridge*53+(tone-.5)*49-deep*103-hair*19*split+rand()*19;
    bytes[y*n+x]=Math.round(Math.max(0,Math.min(255,rough)));
  }
  const map=new T.DataTexture(bytes,n,n,T.RedFormat);
  map.name='Spruce / bark fissures';map.wrapS=map.wrapT=T.RepeatWrapping;
  map.generateMipmaps=true;map.anisotropy=4;map.magFilter=T.LinearFilter;
  map.minFilter=T.LinearMipmapLinearFilter;map.needsUpdate=true;
  return map;
}

// Sparse open tips have an almost full sky hemisphere; buried branches
// cannot see it through the several overlapping needle layers above them.
// Estimate the diffuse sky-view factor from crown depth (not camera position
// or lamp position). Bake the same scalar field for both LODs to avoid
// brightness changes during streaming; no map lookups or per-frame updates.
function crownSkyAccess(geometry,shrub=false){
  const pos=geometry.attributes.position,ao=new Float32Array(pos.count);
  for(let i=0;i<pos.count;i++){
    const y=saturate(pos.getY(i)),radial=Math.hypot(pos.getX(i),pos.getZ(i));
    const radius=shrub?.48*(1-.59*y):.252*Math.pow(1-y,.75)+.022;
    const exposed=smooth((radial/Math.max(.018,radius)-.13)/.96);
    const opening=smooth((y-.77)/.22);
    // Retain a small ground-side bounce under the densest boughs and
    // progressively return to the unoccluded response at the outer tips.
    ao[i]=.22+.78*Math.max(exposed,opening);
  }
  geometry.setAttribute('canopySkyAccess',new T.BufferAttribute(ao,1));return geometry;
}

function pineGeometry(near,referenceCrown=false) {
  const pos=[],col=[],uv=[],branchStyle=[],bark=new T.Color('#514d46'),snow=new T.Color('#d2d6d5');
  const blade=new T.Color('#ededeb'),r0=randomSeed(43771);
  const point=(ang,r,y,t=0)=>[Math.cos(ang)*r-Math.sin(ang)*t,y,Math.sin(ang)*r+Math.cos(ang)*t];
  const leader=y=>[.023*y*y-.011*y+.0025*Math.sin(9*y)*y,.018*y*y+.004*Math.sin(7*y)*y];
  let branchKind=0;
  const tri=(a,b,c,ac,bc,cc,au=[0,0],bu=[0,0],cu=[0,0])=>{
    pos.push(...a,...b,...c);col.push(ac.r,ac.g,ac.b,bc.r,bc.g,bc.b,cc.r,cc.g,cc.b);uv.push(...au,...bu,...cu);branchStyle.push(branchKind,branchKind,branchKind);
  };
  const trunkStages=near?7:2,trunkSides=near?12:6;
  function stem(i,y){
    const ang=i*2*Math.PI/trunkSides,o=leader(y);
    // Fissured, flared butt at road height, lean only farther up the stem.
    const rib=1+.09*Math.sin(3*ang+.4)+.065*Math.cos(5*ang-y*3);
    const radius=.0205*(1-.83*Math.max(0,y))*rib+.0045*Math.exp(-Math.max(0,y)*23);
    return [o[0]+radius*Math.cos(ang),y,o[1]+radius*Math.sin(ang)];
  }
  for(let k=0;k<trunkStages;k++)for(let i=0;i<trunkSides;i++){
    const y0=-.038+k*.998/trunkStages,y1=-.038+(k+1)*.998/trunkStages;
    const a=stem(i,y0),b=stem(i+1,y0),c=stem(i+1,y1),d=stem(i,y1);
    const u=i/trunkSides,v=k*6/trunkStages,u1=(i+1)/trunkSides,v1=(k+1)*6/trunkStages;
    const dk=bark.clone().multiplyScalar(.62+.12*Math.sin(i*2.41+k*.58)),lt=bark.clone().multiplyScalar(.91+.06*Math.cos(i*3.13+k));
    tri(a,d,b,lt,lt,dk,[u,v],[u,v1],[u1,v]);tri(b,d,c,dk,lt,dk,[u1,v],[u,v1],[u1,v1]);
  }
  const sprays=[];
  // A spruce is a collection of boughs, not sixteen complete circular skirts:
  // whole sectors have old shorter wood, and the leeward side holds more snow.
  for(let k=0;k<20;k++){
    const f=k/20,y=.115+.897*f+(r0()-.5)*.042,branches=5,phase=k*2.399963+r0()*.92;
    for(let j=0;j<branches;j++){
      const r=randomSeed(14031+k*1193+j*181),angle=phase+(j+(r()-.5)*.69)*Math.PI*2/branches;
      const base=y+(r()-.5)*.068*(1-.58*f),o=leader(base),lee=.52+.48*Math.cos(angle-.68+.74*f);
      const radius=(referenceCrown?.335:.293)*(1-f)**(referenceCrown?.91:.81)*(.56+.51*r())*(.74+.26*lee)*(.83+.17*Math.cos(angle*2.7+6*f));
      const load=saturate(.07+.64*lee+.52*r()-.22),sweep=(r()-.5)*.45,hook=.18+.25*r();
      const depth=referenceCrown?.075+.25*load-.04*f:.10+.40*load-.05*f;
      const at=(t,w=0,h=0)=>{
        const q=point(angle,radius*t,base+radius*(-depth*Math.sin(t*Math.PI*.71)+hook*Math.max(0,t-.65)**1.4)+h,radius*sweep*t*t+w);
        q[0]+=o[0];q[2]+=o[1];return q;
      };
      if(!near&&(j+k)%3===1)continue;
      branchKind=k>=8?2:1;
      if(near){
        const d=.0028*(1-.59*f);
        tri(at(0,-d),at(0,d),at(.49,0,d*.45),bark,bark,bark);
        tri(at(.38,0,-d*.61),at(.38,0,d*.61),at(.91),bark,bark,bark);
      }
      // A folded terminal fan wraps the main bowed axis. Lateral fans split
      // at different points and droop downwards, not vertically stacked cards.
      const fan=(t0,t1,z,width,depth,kind,variant)=>{
        const tile=load+variant*.35>.53?.5:0;
        const tint=blade.clone().multiplyScalar(.67+.24*variant+.07*lee);
        const mid=.35+.26*variant,dir=z>=0?1:-1;
        const p=(u,v)=>{
          const c=t0+(t1-t0)*u,spread=width*(.20+.80*Math.pow(Math.sin(Math.PI*(.075+.90*u)),referenceCrown?.60:.8));
          const cross=v*spread,curv=Math.sin(u*Math.PI);
          // Near outer sprigs are genuinely crossed through the primary
          // bough plane; their fine photographed needles hang in depth.
          const crossAngle=referenceCrown&&near&&kind===2?dir*(.78+.48*variant):0;
          const crossH=cross*Math.sin(crossAngle),crossW=cross*Math.cos(crossAngle);
          const size=radius;
          return at(c-(z===0?0:cross/size*.37*dir),
            z*u*(1-.32*curv)+crossW,
            -depth*u*u+size*.052*curv-Math.abs(v)*spread*(referenceCrown?.27+.19*load:.52+.46*load)+crossW*(variant-.5)*(referenceCrown?.33:.54)+crossH);
        };
        const v=(u,cross)=>({pt:p(u,cross),uv:[tile+.012+.476*u,.5+cross*.485]});
        const apex=v(1,0),left=v(mid,-1),center=v(mid,0),right=v(mid,1),root=v(0,0);
        const batch=(a,b,c)=>sprays.push([a,b,c,tint,branchKind]);
        if(kind===1){batch(v(.12,-1),v(.12,1),apex);return;}
        if(kind===2){batch(v(0,-.43),left,right);batch(left,apex,right);return;}
        batch(root,left,center);batch(root,center,right);batch(left,apex,center);batch(center,apex,right);
      };
      // The main fan carries the branch fork and its gravitational snow load.
      fan(.06,.91,0,radius*((referenceCrown?.185:.155)+.038*r()),radius*(.07+.10*load),4,r());
      for(let n=0;n<(near?4:2);n++){
        const side=n%2===0?-1:1,quality=r(),start=.13+n*.16+.12*r(),outer=n>=2;
        fan(start,Math.min(1.09,start+(outer?.19:.36)+.12*r()),side*radius*(outer?.22:.32+.20*quality),
          radius*(outer?(referenceCrown?.105:.082)+.045*r():(referenceCrown?.145:.12)+.04*r()),radius*((referenceCrown?.11:.14)+.24*load+.11*r()),near?(outer?2:4):1,quality);
      }
      // One small rounded pillow projects from high-load woody forks. Its
      // top/belly shading and broken perimeter have genuine parallax close
      // up; the middle LOD retains its equivalent cap in the needle texture.
      if(near&&load>.68&&k<17){
        const t=.32+.28*r(),w=radius*(.057+.026*r()),len=.14+.09*r();
        const top=at(t,0,w*.85),a=at(t-len),b=at(t-.025,-w),c=at(t+len*.85),d=at(t+.04,w*.78);
        const dusk=snow.clone().multiplyScalar(.30),mid=snow.clone().multiplyScalar(.52),lit=snow.clone().multiplyScalar(.72);
        tri(a,top,b,mid,lit,dusk);tri(b,top,c,dusk,lit,mid);tri(c,top,d,mid,lit,mid);tri(d,top,a,mid,lit,mid);
      }
    }
  }
  // Leafless birch limbs use the same anchored trunk and the existing wood
  // material. A separate set of tapered, asymmetric branches is selected
  // by a per-tree style in the shader. No extra scene nodes or draw calls.
  branchKind=3;
  const birchRand=randomSeed(70113),birchBark=bark.clone().multiplyScalar(1.38);
  const twig=(a,b,w,angle)=>{
    const ca=Math.cos(angle)*w,sa=Math.sin(angle)*w;
    tri([a[0]-ca,a[1],a[2]-sa],[a[0]+ca,a[1],a[2]+sa],b,birchBark,bark,birchBark);
  };
  for(let k=0;k<8;k++){
    const y=.32+k*.072,ang=k*2.399963+(birchRand()-.5)*.8,r=.18*(1-.64*k/8)*(.63+.45*birchRand()),o=leader(y);
    const origin=[o[0],y,o[1]],joint=point(ang,r*.48,y+.11),tip=point(ang,r,y+.20+(birchRand()-.5)*.055);
    twig(origin,joint,.006*(1-k*.072),ang+Math.PI/2);twig(joint,tip,.0041*(1-k*.065),ang+Math.PI/2);
    if(near){
      twig(origin,joint,.0048,ang);twig(joint,tip,.0029,ang);
      for(const wing of [-1,1]){
        const end=point(ang+wing*.51,r*.89,y+.23+birchRand()*.035);
        twig(joint,end,.0022,ang);twig(end,point(ang+wing*.68,r*1.04,y+.27),.0014,ang);
      }
    }
  }
  const opaqueCount=pos.length/3;
  for(const [a,b,c,t,kind] of sprays){branchKind=kind;tri(a.pt,b.pt,c.pt,t,t,t,a.uv,b.uv,c.uv);}
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geo.setAttribute('branchStyle',new T.Float32BufferAttribute(branchStyle,1));
  geo.setAttribute('color',new T.Float32BufferAttribute(col,3));geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geo.addGroup(0,opaqueCount,0);geo.addGroup(opaqueCount,pos.length/3-opaqueCount,1);
  geo.computeVertexNormals();
  // Follow the same ribbed, tapered mesh rather than replacing every
  // stem normal with a perfect cylindrical normal. Shape and collision
  // radius are unchanged; the small vertical and azimuthal variation is
  // geometric, not a local light or a darkening overlay.
  const da=.0025,dy=.0025;
  for(let i=0;i<trunkStages*trunkSides*6;i++){
    const a=uv[2*i]*2*Math.PI,y=pos[3*i+1],k=a*trunkSides/(2*Math.PI),dk=da*trunkSides/(2*Math.PI);
    const pa=stem(k-dk,y),pb=stem(k+dk,y),ya=stem(k,y-dy),yb=stem(k,y+dy);
    const tx=pb[0]-pa[0],ty=pb[1]-pa[1],tz=pb[2]-pa[2],ax=yb[0]-ya[0],ay=yb[1]-ya[1],az=yb[2]-ya[2];
    const nx=ay*tz-az*ty,ny=az*tx-ax*tz,nz=ax*ty-ay*tx,len=Math.hypot(nx,ny,nz)||1;
    geo.attributes.normal.setXYZ(i,nx/len,ny/len,nz/len);
  }
  // The cut-out fan is a folded branch, not a collection of detached flat
  // triangles. Smooth only duplicated foliage vertices along the same UV
  // edges, preserving the actual folded profile and all opaque snow facets.
  const normals=geo.attributes.normal,folds=new Map();
  for(let i=opaqueCount;i<normals.count;i++){
    const key=[pos[i*3],pos[i*3+1],pos[i*3+2],uv[i*2],uv[i*2+1]].map(v=>Math.round(v*1e7)).join(',');
    let entry=folds.get(key);if(!entry){entry={x:0,y:0,z:0,ids:[]};folds.set(key,entry);}
    entry.x+=normals.getX(i);entry.y+=normals.getY(i);entry.z+=normals.getZ(i);entry.ids.push(i);
  }
  for(const entry of folds.values()){
    if(entry.ids.length<2)continue;
    const n=Math.hypot(entry.x,entry.y,entry.z);if(n<1e-6)continue;
    const x=entry.x/n,y=entry.y/n,z=entry.z/n;
    for(const i of entry.ids){
      const nx=normals.getX(i),ny=normals.getY(i),nz=normals.getZ(i);
      if(nx*x+ny*y+nz*z<.36)continue;
      const rx=nx*.32+x*.68,ry=ny*.32+y*.68,rz=nz*.32+z*.68,len=Math.hypot(rx,ry,rz)||1;
      normals.setXYZ(i,rx/len,ry/len,rz/len);
    }
  }
  geo.computeBoundingSphere();return geo;
}
// Low irregular conifer undergrowth. All needle planes share a single
// alpha-tested atlas/material; the entire layer is a single draw per chunk.
// Smaller axial needles, alternating left/right deflections, rough snow caps;
// a low profile preserves the readable road and doesn't form walls of trees.
function brushGeometry(){
  const p=[],c=[],u=[],styles=[],rand=randomSeed(918357);
  let brushKind=1;
  const tri=(a,b,d,uvA,uvB,uvD,shade)=>{
    p.push(...a,...b,...d);u.push(...uvA,...uvB,...uvD);styles.push(brushKind,brushKind,brushKind);
    for(let i=0;i<3;i++)c.push(shade*.94,shade,shade*.95);
  };
  for(let i=0;i<15;i++){
    const level=i<8?0:i<13?1:2,angle=i*2.39996+(rand()-.5)*.8;
    const len=(level===0?.46:level===1?.32:.19)*(.62+rand()*.54),
      slope=.20+rand()*.29,base=.07+level*.24+rand()*.055;
    const ca=Math.cos(angle),sa=Math.sin(angle),width=len*(.52+rand()*.23);
    const snow=rand()<.42,tile=snow?.5:0;
    brushKind=i%3===0?2:1;
    for(let strip=0;strip<(level===0?2:1);strip++){
      const tilt=strip===0?.2:-.89,tw=width*(strip===0?1:.62);
      const pt=(x,t)=>{
        const radial=x*len,across=t*tw*(.82+.18*x);
        return [radial*ca-across*sa,base+slope*x+.06*Math.sin(Math.PI*x)+tilt*across,radial*sa+across*ca];
      };
      const a=pt(.02,-1),b=pt(.02,1),d=pt(1,-.60),e=pt(1,.60);
      const uv0=[tile+.022,.025],uv1=[tile+.022,.975],uv2=[tile+.485,.025],uv3=[tile+.485,.975];
      const shade=(strip===0?.94:.61)*(.86+.14*rand());
      tri(a,d,b,uv0,uv2,uv1,shade);tri(b,d,e,uv1,uv2,uv3,shade);
    }
  }
  // A low broken twig/log shares the opaque core of the dry needle
  // atlas. The pine-tinted understory subset is a sparser woody floor;
  // no tall debris is placed in the car's drivable corridor.
  brushKind=3;
  const woodUV=[.067,.466],a=[-.64,.046,.09],b=[.56,.062,-.06];
  for(const [dy,dz] of [[.031,0],[0,.042]]){
    const c=[a[0],a[1]+dy,a[2]+dz],d=[b[0],b[1]+dy*.53,b[2]+dz*.53];
    tri(a,b,c,woodUV,woodUV,woodUV,.72);tri(c,b,d,woodUV,woodUV,woodUV,.86);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(p,3));
  geo.setAttribute('branchStyle',new T.Float32BufferAttribute(styles,1));
  geo.setAttribute('color',new T.Float32BufferAttribute(c,3));
  geo.setAttribute('uv',new T.Float32BufferAttribute(u,2));
  geo.computeVertexNormals();geo.computeBoundingSphere();return geo;
}
// Bake two perpendicular views of the *same* authored spruce, rather than a
// separate solid Christmas-tree triangle. A coarse alpha/colour pyramid level
// retains the silhouette at distance without per-frame impostor rendering.
// Shared linear diffuse reflectance multiplier for the actual bark relief
// and the CPU-baked horizon representation. Snow facets skip wood grain.
export function forestBarkFinish(height,birch=false,snow=0){
  const wood=birch?1.95*(.52+.75*height):.72+.40*height;
  return wood+(1-wood)*snow;
}
function horizonAtlas(tree,needles,bark,style=0){
  const cell=96,h=192,w=cell*2,data=new Uint8Array(w*h*4),zbuf=new Float32Array(w*h).fill(-Infinity);
  const a=tree.attributes,src=needles.image.data,tw=needles.image.width>>2,th=needles.image.height>>2,tex=new Uint8Array(tw*th*4);
  for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
    let alpha=0,red=0,green=0,blue=0;
    for(let v=0;v<4;v++)for(let u=0;u<4;u++){
      const s=((y*4+v)*tw*4+x*4+u)*4,k=src[s+3];alpha+=k;red+=src[s]*k;green+=src[s+1]*k;blue+=src[s+2]*k;
    }
    const p=(y*tw+x)*4;
    if(alpha){tex[p]=red/alpha;tex[p+1]=green/alpha;tex[p+2]=blue/alpha;}
    tex[p+3]=alpha/16;
  }
  // Average the same fine bark texture at the approximate far-card mip
  // footprint. A distant trunk retains broad plate contrast without Moire.
  const dim=32,barkMip=new Float32Array(dim*dim),bd=bark.image.data,bw=bark.image.width,step=bw/dim;
  for(let y=0;y<dim;y++)for(let x=0;x<dim;x++){
    let sum=0;for(let j=0;j<step;j++)for(let i=0;i<step;i++)sum+=bd[(y*step+j)*bw+x*step+i];
    barkMip[y*dim+x]=sum/(step*step*255);
  }
  const barkSample=(u,v)=>barkMip[Math.floor((v-Math.floor(v))*dim)*dim+Math.floor((u-Math.floor(u))*dim)];
  const tone=Uint8Array.from({length:1025},(_,i)=>255*(i/1024)**.4545);
  const pos=a.position.array,uv=a.uv.array,col=a.color.array,norm=a.normal.array,wood=tree.groups[0].count;
  const branch=tree.attributes.branchStyle.array;
  for(let view=0;view<2;view++){
    const across=view?2:0,depth=view?0:2,sign=view?-1:1;
    for(let i=0;i<a.position.count;i+=3){
      const kind=branch[i];
      if(!forestBranchVisible(style,kind))continue;
      const ids=[i,i+1,i+2],x=ids.map(n=>(.5+pos[n*3+across])*cell),y=ids.map(n=>pos[n*3+1]*h);
      const det=(y[1]-y[2])*(x[0]-x[2])+(x[2]-x[1])*(y[0]-y[2]);
      if(Math.abs(det)<.01)continue;
      const loX=Math.max(0,Math.floor(Math.min(...x))),hiX=Math.min(cell-1,Math.ceil(Math.max(...x))),
        loY=Math.max(0,Math.floor(Math.min(...y))),hiY=Math.min(h-1,Math.ceil(Math.max(...y)));
      const foliage=i>=wood,light=.85+.15*Math.max(0,norm[i*3+1]);
      const pi=i*3,ui=i*2,z0=pos[pi+depth],z1=pos[pi+3+depth],z2=pos[pi+6+depth];
      for(let py=loY;py<=hiY;py++)for(let px=loX;px<=hiX;px++){
        const dx=px+.5-x[2],dy=py+.5-y[2],b0=((y[1]-y[2])*dx+(x[2]-x[1])*dy)/det,b1=((y[2]-y[0])*dx+(x[0]-x[2])*dy)/det,b2=1-b0-b1;
        if(Math.min(b0,b1,b2)<0)continue;
        const at=py*w+view*cell+px,z=sign*(b0*z0+b1*z1+b2*z2);
        let sample=0,coverage=255;
        if(foliage){
          const u=b0*uv[ui]+b1*uv[ui+2]+b2*uv[ui+4],v=b0*uv[ui+1]+b1*uv[ui+3]+b2*uv[ui+5];
          sample=(Math.min(th-1,Math.max(0,Math.floor(v*th)))*tw+Math.min(tw-1,Math.max(0,Math.floor(u*tw))))*4;
          coverage=tex[sample+3];if(coverage<65)continue;
        }
        // Accumulate alpha independently of iteration order: back-facing
        // needles fill the holes in front needles, even if submitted later.
        const prev=data[at*4+3];data[at*4+3]=coverage+prev*(1-coverage/255);
        if(z<=zbuf[at])continue;
        zbuf[at]=z;
        const bareRed=b0*col[pi]+b1*col[pi+3]+b2*col[pi+6];
        const finish=foliage?1:forestBarkFinish(barkSample(b0*uv[ui]+b1*uv[ui+2]+b2*uv[ui+4],b0*uv[ui+1]+b1*uv[ui+3]+b2*uv[ui+5]),style===2,smooth((bareRed-.105)/.075));
        for(let c=0;c<3;c++){
          const linear=(b0*col[pi+c]+b1*col[pi+3+c]+b2*col[pi+6+c])*light*finish;
          data[at*4+c]=(foliage?tex[sample+c]/255:1)*tone[Math.max(0,Math.min(1024,Math.round(linear*1024)))];
        }
      }
    }
  }
  for(let i=0;i<data.length;i+=4)if(!data[i+3]){data[i]=51;data[i+1]=56;data[i+2]=53;}
  const map=new T.DataTexture(data,w,h);map.name='Spruce / baked crown, two azimuths';
  map.colorSpace=T.SRGBColorSpace;map.generateMipmaps=true;map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;
  return map;
}
function horizonGeometry(){
  const p=[],uv=[],index=[];
  for(const a of [0,Math.PI/2]){
    const c=Math.cos(a)*.5,s=Math.sin(a)*.5,n=p.length/3;
    p.push(-c,0,-s,c,0,s,-c,1,-s,c,1,s);
    const u=a===0?0:.5;uv.push(u,0,u+.5,0,u,1,u+.5,1);index.push(n,n+1,n+2,n+1,n+3,n+2);
  }
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(p,3));g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  // Far instanced cards use their own stand transport; static horizon pages
  // copy that same pair into this vertex attribute during baking.
  g.setAttribute('forestTransport',new T.BufferAttribute(new Float32Array(p.length/3*2).fill(1),2));
  g.setIndex(index);g.computeVertexNormals();g.computeBoundingBox();g.computeBoundingSphere();return g;
}
// Outdoor woody/needle diffuse reflection sees the same cloud/snow return
// as the road, reduced by its existing physical canopy sky access.
// The authored tint already varies per tree, and survives culling, the
// middle-distance ring, rebase and static horizon batches. Use that stable
// scalar as the species key instead of consuming another instance buffer.
export function forestStyleForTone(r){return r<.72?2:r<.82?1:0;}
export function forestBranchVisible(style,kind){return kind===0||(style===0?kind===1||kind===2:style===1?kind===2:kind===3);}
function styleNode(c){return select(c.lessThan(.72),2,select(c.lessThan(.82),1,0));}
function standNode(builder){
  return builder.object?.isInstancedMesh&&builder.object.forestTransport?referenceAttribute('forestTransport','vec2'):
    builder.geometry?.attributes?.forestTransport?attribute('forestTransport','vec2'):vec2(1);
}
class ForestSurfaceMaterial extends T.MeshStandardNodeMaterial {
  setupLighting(builder){
    const stand=standNode(builder),crown=attribute('canopySkyAccess','float');
    // Incident street/beam and diffuse sky energy are attenuated by the
    // actual intervening stand; never reduce GLB/atlas reflectance or use
    // camera distance as a surrogate for being behind the roadside crowns.
    const reflected=super.setupLighting(builder).mul(stand.x);
    return this.exteriorDiffuse?reflected.add(this.exteriorDiffuse(crown.mul(stand.y),crown.mul(.35).add(.45))):reflected;
  }
}
class ForestImpostorMaterial extends T.MeshStandardNodeMaterial {
  setupDiffuseColor(builder){
    const c=builder.object.isInstancedMesh?instanceColor.r:vertexColor().r;
    const style=styleNode(c),v=uv();
    const prev=this.colorNode;
    this.colorNode=texture(this.styleAtlas,vec2(v.x,v.y.add(style).div(3)));
    super.setupDiffuseColor(builder);
    this.colorNode=prev;
  }
  copy(source){super.copy(source);this.styleAtlas=source.styleAtlas;return this;}
  setupLighting(builder){return super.setupLighting(builder).mul(standNode(builder).x);}
}
export function forestPrototypes(exteriorDiffuse=null,referenceCrown=false) {
  const atlas=needlesAtlas(referenceCrown),bark=barkHeight(),near=crownSkyAccess(pineGeometry(true,referenceCrown)),far=crownSkyAccess(pineGeometry(false,referenceCrown)),horizonMap=horizonAtlas(near,atlas,bark);
  const pineMap=horizonAtlas(near,atlas,bark,1),birchMap=horizonAtlas(near,atlas,bark,2),
    {width,height}=horizonMap.image,stylePixels=new Uint8Array(width*height*4*3);
  [horizonMap,pineMap,birchMap].forEach((m,i)=>stylePixels.set(m.image.data,i*width*height*4));
  const styleAtlas=new T.DataTexture(stylePixels,width,height*3);styleAtlas.name='Winter crown silhouettes / spruce, Scots pine, birch';
  styleAtlas.colorSpace=T.SRGBColorSpace;styleAtlas.generateMipmaps=true;styleAtlas.minFilter=T.LinearMipmapLinearFilter;styleAtlas.magFilter=T.LinearFilter;styleAtlas.needsUpdate=true;
  pineMap.dispose();birchMap.dispose();
  const solid=new ForestSurfaceMaterial({vertexColors:true,color:0xffffff,
    roughness:.95,metalness:0,envMapIntensity:.045,bumpMap:bark,bumpScale:.0064});
  // Keep the accepted side of a cutout opaque. In the HDR pass fractional
  // sample coverage also attenuated the intervening lamp light on fine twigs.
  const sprays=new ForestSurfaceMaterial({vertexColors:true,color:0xffffff,
    map:atlas,alphaTest:referenceCrown?.24:.32,side:T.DoubleSide,roughness:.92,metalness:0,envMapIntensity:.022});
  const species=styleNode(instanceColor.r),kind=attribute('branchStyle','float');
  const keep=kind.lessThan(.5).or(species.lessThan(.5).and(kind.lessThan(2.5))).or(species.equal(1).and(kind.equal(2))).or(species.equal(2).and(kind.equal(3)));
  solid.maskNode=sprays.maskNode=keep;
  // Use the existing bark texture for diffuse grain and the material
  // roughness. Opaque powder pillows are identified by their authored
  // albedo, not by light, camera distance or a new geometry attribute.
  const relief=texture(bark,uv()).r,powder=smoothstep(.105,.18,vertexColor().r);
  const woody=select(species.equal(2),relief.mul(.75).add(.52).mul(1.95),relief.mul(.40).add(.72));
  solid.colorNode=vec3(mix(woody,float(1),powder));
  solid.roughnessNode=mix(relief.mul(.12).add(.84),float(.975),powder);
  // Dry needles retain a subtle wax response; granular powder remains
  // matte. Existing atlas sample also carries the physical alpha cutout.
  const deposit=smoothstep(.12,.48,texture(atlas,uv()).g);
  sprays.roughnessNode=mix(float(.90),float(.975),deposit);
  // PhysicalLightingModel applies aoNode exclusively to the INDIRECT
  // diffuse/IBL lobes. Direct beam/reflected light from road lamps and
  // headlights still sees the original snow albedo and bark material.
  solid.aoNode=sprays.aoNode=attribute('canopySkyAccess','float');
  solid.exteriorDiffuse=sprays.exteriorDiffuse=exteriorDiffuse;
  // NodeMaterial applies instancing before positionNode in r188. Use the
  // instance-position and translation for one coherent world wave, and
  // original vertex height for anchored bending. Bark, branch geometry
  // AND its snow atlas move together, not a second animated overlay.
  const wind=uniform(new T.Vector2()),clock=uniform(0);
  const world=absolutePoint(modelWorldMatrix.mul(vec4(positionLocal,1))).xz;
  const phase=dot(world,vec2(.036,.024)).add(clock.mul(.68));
  const wave=sin(phase).mul(.29).add(sin(phase.mul(.47).add(clock.mul(.21))).mul(.17)).add(.54);
  const bend=positionGeometry.y.clamp(0,1).pow(2).mul(.022).mul(wave);
  const sway=positionLocal.add(vec3(wind.x,0,wind.y).mul(bend));
  solid.positionNode=sprays.positionNode=sway;
  const horizonMat=new ForestImpostorMaterial({color:0xffffff,map:horizonMap,alphaTest:referenceCrown?.25:.30,
    transparent:false,side:T.DoubleSide,roughness:1,metalness:0,envMapIntensity:.02});
  horizonMat.styleAtlas=styleAtlas;
  return {near,far,understory:crownSkyAccess(brushGeometry(),true),mat:[solid,sprays],
    horizon:horizonGeometry(),horizonMat,
    setWind(time,weather){clock.value=Number.isFinite(time)?time:0;const k=.55+.45*(weather?.gust??.35);
      wind.value.set(Math.max(-6,Math.min(6,(weather?.windX??1.17)*k)),Math.max(-6,Math.min(6,(weather?.windZ??.36)*k)));},
    dispose(){this.near.dispose();this.far.dispose();this.understory.dispose();this.horizon.dispose();atlas.dispose();bark.dispose();horizonMap.dispose();styleAtlas.dispose();horizonMat.dispose();for(const m of this.mat)m.dispose();}};
}
const TREE_COUNT=36,UNDER_COUNT=18;
function treeSeed(profile,cell,salt){return (Math.imul(cell^salt,16807)^0xcdd1f93^(profile.seed^DEFAULT_SEED))>>>0;}
// Integrate a bounded, road-facing optical path through the generated stand.
// A first-row spruce still receives the full existing physical light. Deeper
// crowns see a reduced sky hemisphere and must receive photons through the
// nearer tree layer. Use their actual longitudinal spacing, crown width and
// height, and the density of this biome, not the current camera or its LOD.
export function forestStandTransport(target,records){
  if(target.band===0)return {beam:1,sky:1};
  const side=Math.sign(target.off),depth=Math.max(0,Math.abs(target.off)-10.9),density=saturate(target.density??1);
  let blockers=0,localCount=0;
  for(const other of records){
    if(other===target||Math.sign(other.off)!==side)continue;
    localCount++;
    if(Math.abs(other.off)>=Math.abs(target.off)-.30||other.band>target.band)continue;
    const reach=.65+other.sz*.33+target.sz*.13;
    const overlap=smooth(1-Math.abs(other.station-target.station)/reach);
    const height=.30+.70*saturate(other.h/Math.max(.5,target.h*.72));
    blockers+=overlap*height;
  }
  // Empty landmark/sparse stands admit more light; fixed per-tree fractions
  // survive mirrors, culling, rebasing and the near/mid/horizon LOD change.
  const packing=density*Math.min(1,localCount/17);
  const beamTau=.27*depth*packing+1.15*blockers;
  const skyTau=.17*depth*packing+.90*blockers;
  return {beam:.015+.985*Math.exp(-beamTau),sky:.035+.965*Math.exp(-skyTau)};
}
export function forestRecords(cell,z0,length,profile=roadProfile){
  const rand=randomSeed(treeSeed(profile,cell,0x759d9d13)),records=[],biome={},landmarks=landmarkNeighbors(cell,length,profile);
  for(let i=0;i<TREE_COUNT;i++){
    const side=i%2===0?-1:1,band=i%3,offsetRand=rand(),
      lz=band===0?((Math.floor(i/6)+.19+.62*offsetRand)/6-.5)*length:(offsetRand-.5)*length;
    const cluster=.5+.5*Math.sin(cell*.791+side*2.1);
    const off=side*((band===0?7.20:band===1?10.3:16.5)+(band===0?3.9:band===1?10:19)*rand()+(profile.version>=2?Math.max(0,profile.roadHalfWidth(z0+lz)-4):0));
    const young=band===1&&(i%4<2);
    const h=young?2.45+rand()*4.6:band===0?10.3+rand()*7.8:band===1?8.9+rand()*10.7:11.2+rand()*9.0;
    const sx=h*(band===1?.56+.28*rand():band===0?.37+.35*rand():.53+.25*rand()),station=z0+lz,roadScale=Math.hypot(1,profile.roadSlope(station));
    const x=profile.curve(station)+off*roadScale,y=profile.roadHeight(off,station)-.04;
    const sz=sx*(.79+rand()*.28),rx=(rand()-.5)*.064,ry=rand()*6.283,rz=(rand()-.5)*.061;
    const tone=(.68+.32*rand())*(.93+.07*cluster),r=tone*(.98+.06*rand()),b=tone*(.90+.10*cluster);
    const density=profile.biomeAt(station,biome).density;
    const grouping=.71+.29*(.5+.5*Math.sin(station*.043+side*1.72+band*.77));
    const keep=density>.999999||cellRandom(profile.seed,cell,0x300+i)<density*grouping;
    if(!keep||landmarks.some(l=>(l.x-x)**2+(l.z-station)**2<(l.radius+.45)**2))continue;
    records.push({i,band,x,y,lz,station,off,density,sx,h,sz,rx,ry,rz,r,g:tone,b});
  }
  for(const record of records)record.transport=forestStandTransport(record,records);
  return records;
}
function treeMesh(geometry,material,count,name){
  const m=new T.InstancedMesh(geometry,material,count);m.name=name;
  m.instanceColor=new T.InstancedBufferAttribute(new Float32Array(count*3),3);
  // The main forest already consumes vertex, instance and previous-frame
  // motion buffers. Put this small per-instance pair in r188's storage
  // buffer path (WebGL fallback exposes it as an instanced attribute).
  m.forestTransport=new T.StorageInstancedBufferAttribute(new Float32Array(count*2).fill(1),2).setUsage(T.DynamicDrawUsage);
  m.addEventListener('dispose',()=>m.forestTransport.dispose());
  return m;
}
function writeTree(o,color,record,meshes,slot){
  o.position.set(record.x,record.y,record.lz);o.scale.set(record.sx,record.h,record.sz);
  o.rotation.set(record.rx,record.ry,record.rz,'YXZ');o.updateMatrix();color.setRGB(record.r,record.g,record.b);
  for(const m of meshes){m.setMatrixAt(slot,o.matrix);m.setColorAt(slot,color);m.forestTransport.setXY(slot,record.transport.beam,record.transport.sky);}
}
export function makeForest(shared,length,profile=roadProfile) {
  const n=TREE_COUNT,underCount=UNDER_COUNT,near=treeMesh(shared.near,shared.mat,n,'Spruce • detailed'),
    far=treeMesh(shared.far,shared.mat,n,'Spruce • silhouette'),card=treeMesh(shared.horizon,shared.horizonMat,n,'Spruce • near-range impostors');
  const understory=treeMesh(shared.understory,shared.mat[1],underCount,'Snow-laden forest understory');
  const o=new T.Object3D(),color=new T.Color();
  // Stable world-space records for shadows and culling. Only living trees
  // from the chosen biome have proxies; no invisible shadow columns in fields.
  const occluders=[],columns=Array.from({length:n/3},()=>({x:0,y:0,z:0,radius:0,height:0}));
  // Geometry-authored trunk radius near the contact plane, not the broad
  // needle-crown bound. Keep a conservative circular core of the actual
  // tapered stem: minimum cross-scale and .021 local stem radius.
  const colliders=Array.from({length:n},()=>({x:0,y:0,z:0,radius:0,height:0,cell:0,id:''}));
  const boxes=Array.from({length:n},()=>new T.Box3()),brushBoxes=Array.from({length:underCount},()=>new T.Box3());
  const treeBounds=new T.Box3(),brushBounds=new T.Box3();
  const brushMatrices=new Float32Array(16*underCount),brushColors=new Float32Array(3*underCount),brushLight=new Float32Array(2*underCount),brushIds=new Int16Array(underCount);
  let brushCount=0;
  const matrices=new Float32Array(16*n),colors=new Float32Array(3*n),standLight=new Float32Array(2*n);
  shared.near.computeBoundingBox();shared.far.computeBoundingBox();
  // The crossed cards are a bake of these same tree projections. Their
  // outside padding is alpha-transparent. Two atlas texels of extra local
  // margin cover filtered cutout edges at every world scale.
  const bounds=shared.near.boundingBox.clone().union(shared.far.boundingBox).expandByScalar(.025);
  shared.horizon.computeBoundingBox();shared.understory.computeBoundingBox();
  const nearIds=new Int16Array(n),farIds=new Int16Array(n),cardIds=new Int16Array(n);let occupied=0;
  function compact(frustum,m,ids,bs,union,ms,cs,ls,size){
    // Early rejection saves all per-instance tests for an invisible cell.
    // Always recompute for each view: no forward-only visibility mask.
    if(!size||!frustum.intersectsBox(union)){m.count=0;return;}
    let count=0,changed=false;
    for(let i=0;i<size;i++){
      if(!frustum.intersectsBox(bs[i]))continue;
      if(ids[count]===i){count++;continue;}
      ids[count]=i;changed=true;
      for(let j=0;j<16;j++)m.instanceMatrix.array[count*16+j]=ms[i*16+j];
      for(let j=0;j<3;j++)m.instanceColor.array[count*3+j]=cs[i*3+j];
      m.forestTransport.array[count*2]=ls[i*2];m.forestTransport.array[count*2+1]=ls[i*2+1];
      count++;
    }
    m.count=count;if(changed)m.instanceMatrix.needsUpdate=m.instanceColor.needsUpdate=m.forestTransport.needsUpdate=true;
  }
  function cull(frustum){
    const m=near.visible?near:card.visible?card:far,ids=m===near?nearIds:m===card?cardIds:farIds;
    compact(frustum,m,ids,boxes,treeBounds,matrices,colors,standLight,occupied);
    if(understory.visible)compact(frustum,understory,brushIds,brushBoxes,brushBounds,brushMatrices,brushColors,brushLight,brushCount);
  }
  function place(cell,z0) {
    const records=forestRecords(cell,z0,length,profile),nActual=records.length;
    occupied=nActual;occluders.length=0;treeBounds.makeEmpty();brushBounds.makeEmpty();
    for(const m of [near,far,card,understory]){m.instanceMatrix.array.fill(0);m.instanceColor.array.fill(0);m.forestTransport.array.fill(1);}
    for(let j=0;j<nActual;j++){
      const rec=records[j];writeTree(o,color,rec,[near,far,card],j);
      boxes[j].copy(bounds).applyMatrix4(o.matrix).expandByScalar(.16);
      boxes[j].min.z+=z0;boxes[j].max.z+=z0;
      treeBounds.union(boxes[j]);
      nearIds[j]=farIds[j]=cardIds[j]=j;
      const trunk=colliders[j];Object.assign(trunk,{x:rec.x,y:rec.y,z:rec.station,
        radius:Math.min(rec.sx,rec.sz)*.021,height:rec.h*.975,cell,id:cell+':'+rec.i});
      if(rec.band===0){const c=columns[occluders.length];Object.assign(c,{x:rec.x,y:rec.y,z:rec.station,radius:rec.sx*.024,height:rec.h*.975});occluders.push(c);}
    }
    near.count=far.count=card.count=nActual;matrices.set(near.instanceMatrix.array);colors.set(near.instanceColor.array);standLight.set(near.forestTransport.array);
    const underRand=randomSeed((Math.imul(cell^0x912cd815,19081)^0x277c7a6d^(profile.seed^DEFAULT_SEED))>>>0);
    const biome={},landmarks=landmarkNeighbors(cell,length,profile);let ucount=0;
    for(let i=0;i<underCount;i++){
      const side=i%2===0?-1:1,lz=(underRand()-.5)*length,station=z0+lz,off=side*(6.85+underRand()*5.28+(profile.version>=2?Math.max(0,profile.roadHalfWidth(station)-4):0));
      const h=.39+underRand()**1.38*1.93,w=h*(.94+underRand()*.37);
      const x=profile.curve(station)+off*Math.hypot(1,profile.roadSlope(station)),y=profile.roadHeight(off,station)-.028;
      o.position.set(x,y,lz);o.rotation.set((underRand()-.5)*.12,underRand()*6.283,(underRand()-.5)*.13,'YXZ');
      o.scale.set(w,h,w*(.77+underRand()*.39));o.updateMatrix();
      const tone=.77+.23*underRand(),density=profile.biomeAt(station,biome).density;
      if((density<.999999&&cellRandom(profile.seed,cell,0x500+i)>Math.min(1,density*1.45))||
        landmarks.some(l=>(l.x-x)**2+(l.z-station)**2<(l.radius+.3)**2))continue;
      understory.setMatrixAt(ucount,o.matrix);const deadwood=cellRandom(profile.seed,cell,0x770+i)<.18;
      color.setRGB(deadwood?.69:tone*.98,tone,tone*.94);understory.setColorAt(ucount,color);
      const transport=forestStandTransport({off,station,h,sz:w,band:Math.abs(off)<9.4?0:1,density},records);
      understory.forestTransport.setXY(ucount,transport.beam,transport.sky);
      const b=brushBoxes[ucount];b.copy(shared.understory.boundingBox).applyMatrix4(o.matrix).expandByScalar(.16);
      b.min.z+=z0;b.max.z+=z0;brushBounds.union(b);brushIds[ucount]=ucount;ucount++;
    }
    understory.count=brushCount=ucount;brushMatrices.set(understory.instanceMatrix.array);brushColors.set(understory.instanceColor.array);brushLight.set(understory.forestTransport.array);
    for(const m of [near,far,card,understory]){m.instanceMatrix.needsUpdate=true;m.instanceColor.needsUpdate=true;m.forestTransport.needsUpdate=true;m.computeBoundingSphere();}
  }
  let tier=0;card.visible=false;far.visible=false;
  function lod(distance,quality='balanced'){
    const enter=quality==='eco'?16:quality==='high'?44:31;
    const distant=quality==='eco'?88:quality==='high'?172:132;
    tier=distance<(tier===0?enter+12:enter)?0:distance<(tier<2?distant+12:distant)?1:2;
    near.visible=tier===0;far.visible=tier===1;card.visible=tier===2;
    understory.visible=quality!=='eco'&&distance<(quality==='high'?50:37);
  }
  function appendTrunks(z,range,out){
    for(let i=0;i<occupied;i++){const c=colliders[i];if(Math.abs(c.z-z)<=range)out.push(c);}
  }
  return {near,far,card,understory,place,lod,cull,appendTrunks,shadowOccluders:()=>occluders,treeCount:()=>occupied};
}
export function makeHorizonForest(shared,length,profile=roadProfile){
  const middle=treeMesh(shared.far,shared.mat,TREE_COUNT,'Spruce • horizon transition');
  const far=treeMesh(shared.horizon,shared.horizonMat,TREE_COUNT,'Spruce • distant impostors');
  const nodes=[middle,far],o=new T.Object3D(),color=new T.Color();let close=false,count=0;
  const boxes=Array.from({length:TREE_COUNT},()=>new T.Box3());
  const matrices=new Float32Array(TREE_COUNT*16),colors=new Float32Array(TREE_COUNT*3),standLight=new Float32Array(TREE_COUNT*2),ids=new Int16Array(TREE_COUNT);
  shared.far.computeBoundingBox();
  const bounds=shared.far.boundingBox;
  // Only cull the directly rendered transition mesh; the authored far
  // instances remain the immutable input to the horizon page baker.
  function cull(frustum){
    let visible=0,changed=false;
    for(let i=0;i<count;i++){
      if(!frustum.intersectsBox(boxes[i]))continue;
      if(ids[visible]!==i){
        ids[visible]=i;changed=true;
        middle.instanceMatrix.array.set(matrices.subarray(i*16,i*16+16),visible*16);
        middle.instanceColor.array.set(colors.subarray(i*3,i*3+3),visible*3);
        middle.forestTransport.array.set(standLight.subarray(i*2,i*2+2),visible*2);
      }
      visible++;
    }
    middle.count=visible;
    if(changed)middle.instanceMatrix.needsUpdate=middle.instanceColor.needsUpdate=middle.forestTransport.needsUpdate=true;
  }
  function place(cell,z0){
    const records=forestRecords(cell,z0,length,profile);count=records.length;
    for(const m of nodes){m.instanceMatrix.array.fill(0);m.instanceColor.array.fill(0);m.forestTransport.array.fill(1);m.count=count;}
    for(let i=0;i<count;i++){
      writeTree(o,color,records[i],nodes,i);
      boxes[i].copy(bounds).applyMatrix4(o.matrix).expandByScalar(.16);
      boxes[i].min.z+=z0;boxes[i].max.z+=z0;
      ids[i]=i;
    }
    matrices.set(middle.instanceMatrix.array);colors.set(middle.instanceColor.array);standLight.set(middle.forestTransport.array);
    for(const m of nodes){m.instanceMatrix.needsUpdate=true;m.instanceColor.needsUpdate=true;m.forestTransport.needsUpdate=true;m.computeBoundingSphere();}
  }
  function lod(distance,quality){
    // Use the identical existing medium spruce around the near pool's
    // exchange boundary; switch to four-triangle impostors farther out.
    const threshold=quality==='high'?172:quality==='balanced'?132:88;
    close=distance<(close?threshold+15:threshold);middle.visible=close;far.visible=!close;
  }
  return {nodes,place,lod,cull,treeCount:()=>count,dispose(){for(const m of nodes)m.dispose();}};
}
