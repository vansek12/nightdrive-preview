import * as T from 'three';

// A real garment finish for the native hand scan, not a second hand or
// overlaid glove geometry. Both mirrored Blender hands use the same UV atlas.
// A curved palm grip panel and a ventilated dorsal panel stay well inside
// the existing palm islands (native scan UVs; wrist and finger seams are
// outside these panels). This leaves all authored skin vertices, joints,
// wheel clearance and sleeve geometry exactly as they were.
const N=384,TAU=2*Math.PI;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
function hash(x,y,seed=0){let s=Math.imul(x,0x45d9f3b)^Math.imul(y,0x27d4eb2d)^Math.imul(seed+31,0x85ebca6b);s=Math.imul(s^(s>>>15),0x2c1b3c6d);return ((s^(s>>>12))>>>0)/4294967295;}
function noise(u,v,n,seed){
  const x=u*n,y=v*n,i=Math.floor(x),j=Math.floor(y),a=smooth(0,1,x-i),b=smooth(0,1,y-j);
  const h=(dx,dy)=>hash((i+dx+n)%n,(j+dy+n)%n,seed);
  const l=h(0,0)*(1-a)+h(1,0)*a,r=h(0,1)*(1-a)+h(1,1)*a;
  return l*(1-b)+r*b;
}
function pebble(u,v){
  const n=104,x=u*n,y=v*n,i=Math.floor(x),j=Math.floor(y);let a=9,b=9;
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    const px=i+dx,py=j+dy,hx=(px+n)%n,hy=(py+n)%n;
    const d=(x-px-.16-.68*hash(hx,hy,7))**2+(y-py-.16-.68*hash(hx,hy,8))**2;
    if(d<a){b=a;a=d;}else if(d<b)b=d;
  }
  // Irregular shallow valleys between pebble grains, rather than fabric-like sinusoidal ribs.
  return smooth(.02,.24,Math.sqrt(b)-Math.sqrt(a));
}
function panel(u,v,cx,cy,rx,ry){
  const x=(u-cx)/rx,y=(v-cy)/ry,r=Math.hypot(x,y),theta=Math.atan2(y,x);
  const inside=1-smooth(.94,1.015,r);
  const edge=Math.exp(-(((r-.975)/.018)**2));
  const dash=.5+.5*Math.cos(theta*31);
  const stitch=Math.exp(-(((r-.895)/.012)**2))*smooth(.45,.78,dash);
  return {inside,edge,stitch};
}
export function drivingGloveSample(u,v){
  const palm=panel(u,v,.325,.520,.109,.106),back=panel(u,v,.649,.516,.105,.082);
  const p=palm.inside,d=back.inside,stitch=Math.max(palm.stitch,back.stitch),edge=Math.max(palm.edge,back.edge);
  // Sparse little perforations only in the dorsal leather panel. The actual
  // solid glove still casts/receives as an opaque mesh; holes are pores in the
  // finished material, deliberately not alpha cutouts or painted fake skin.
  const py=v/.021,iy=Math.floor(py),px=u/.021+(iy%2)*.5,ix=Math.floor(px);
  const hole=Math.hypot(px-ix-.5,py-iy-.5),vent=(1-smooth(.085,.15,hole))*d;
  const grain=pebble(u,v),m=noise(u,v,23,71),f=noise(u,v,256,28);
  let value=48+9*(grain-.5)+9*(m-.5)+5*(f-.5)+4*d-7*p-11*edge+16*stitch-19*vent;
  // Palm contact is slightly rougher than the smooth upper leather.
  const rough=clamp(.65+.13*p-.06*d+.045*(f-.5)+.055*edge-.055*stitch+.12*vent,.52,.86);
  const relief=.34*(grain-.5)+.09*(f-.5)+.06*(m-.5)+.13*d+.12*p-.25*edge+.20*stitch-.50*vent;
  return {value,rough,relief,palm:p,dorsal:d,vent,stitch};
}
export function makeDrivingGloveMaps(size=N){
  const count=size*size,colors=new Uint8Array(count*4),normal=new Uint8Array(count*4),rough=new Uint8Array(count*4),height=new Float32Array(count);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=y*size+x,k=4*i,s=drivingGloveSample((x+.5)/size,(y+.5)/size),c=s.value;
    colors[k]=clamp(Math.round(c*1.025),0,255);colors[k+1]=clamp(Math.round(c),0,255);colors[k+2]=clamp(Math.round(c*.96),0,255);colors[k+3]=255;
    rough[k]=rough[k+1]=rough[k+2]=Math.round(255*s.rough);rough[k+3]=255;height[i]=s.relief;
  }
  const at=(x,y)=>height[((y+size)%size)*size+(x+size)%size];
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=4*(y*size+x),dx=.48*(at(x-1,y)-at(x+1,y)),dy=.48*(at(x,y-1)-at(x,y+1)),len=Math.hypot(dx,dy,1);
    normal[i]=Math.round(127.5+127.5*dx/len);normal[i+1]=Math.round(127.5+127.5*dy/len);normal[i+2]=Math.round(127.5+127.5/len);normal[i+3]=255;
  }
  function map(data,colorSpace,name){
    const texture=new T.DataTexture(data,size,size,T.RGBAFormat);texture.name=name;texture.colorSpace=colorSpace;texture.wrapS=texture.wrapT=T.RepeatWrapping;
    texture.magFilter=T.LinearFilter;texture.minFilter=T.LinearMipmapLinearFilter;texture.generateMipmaps=true;texture.flipY=false;texture.anisotropy=4;texture.needsUpdate=true;return texture;
  }
  const diffuse=map(colors,T.SRGBColorSpace,'Driving glove / leather grain, palm & perforations'),normals=map(normal,T.NoColorSpace,'Driving glove / sewn micro relief'),roughness=map(rough,T.NoColorSpace,'Driving glove / leather & grip roughness');
  return {diffuse,normals,roughness,dispose(){diffuse.dispose();normals.dispose();roughness.dispose();}};
}
export function createDrivingGloveFinish(source){
  const maps=makeDrivingGloveMaps(),material=source.clone();
  // Keep the existing cabin light list on node materials; no new light/mesh/pass.
  if(source.lightsNode)material.lightsNode=source.lightsNode;
  material.name='Driving gloves / sewn charcoal leather';material.color.setHex(0xffffff);material.map=maps.diffuse;material.normalMap=maps.normals;
  material.normalScale.set(.72,.72);material.roughness=1;material.roughnessMap=maps.roughness;material.metalness=0;material.metalnessMap=null;material.vertexColors=false;
  material.bumpMap=null;
  return {material,dispose(){material.dispose();maps.dispose();}};
}

