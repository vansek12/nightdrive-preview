import * as T from 'three';
import {createSkeletalArmsRig,SKELETAL_DRIVER_ASSET} from './arms-skeletal.js';
import {SteeringHands,radialAt,tangentAt,depthAt,rimDistance,solveElbow,createDrivingGloveFinish} from './arms-motion.js';

const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z), TAU=Math.PI*2;
const up=v(0,1,0), right=v(1,0,0), clamp=T.MathUtils.clamp;
const lerp=T.MathUtils.lerp;
const wristPoint=v(.036,-.040,.085);
const heelPoint=v(.030,-.018,.052);
const color=c=>new T.Color(c);

// A driving glove is not an FPS trigger hand. The palm, four separate curled
// fingers and opposed thumb are authored around the leather's cross section.
// Canonical x is away from the wheel centre; y runs towards the thumb along
// the rim; z points toward the driver's chest. All dimensions are metres.
function wrap(a,r){
  const bend=a.y/r, rr=r+a.x;
  return v(rr*Math.cos(bend)-r,rr*Math.sin(bend),a.z);
}
function grainTexture(cloth=false){
  const n=128,bytes=new Uint8Array(n*n*4);let state=1979;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    state=(Math.imul(state,1664525)+1013904223)|0;
    const noise=((state>>>24)/255-.5);
    // Broad, distorted compression ridges survive mip levels at cockpit
    // distance; fine interlaced yarns/pores are only visible close up.
    // Tile both frequencies seamlessly. This same 128^2 surface map
    // supplies millimetre-scale relief: no extra normal texture or pass.
    const u=x*TAU/n,w=y*TAU/n;
    const seamPhase=2*w+1.13*Math.sin(u)+.67*Math.sin(2*u-w);
    const crest=Math.pow(.5+.5*Math.cos(seamPhase),4);
    const crease=Math.pow(.5+.5*Math.cos(seamPhase+1.55),3);
    const slub=.55*Math.sin(3*u+2*w)+.45*Math.cos(2*u-5*w);
    const weave=cloth?Math.cos(22*u+1.12*Math.sin(3*w))*Math.sin(31*w+.42*Math.cos(2*u)):
      Math.sin(17*u+2.6*Math.sin(3*w))*Math.cos(19*w+1.8*Math.sin(4*u));
    const c=cloth?166+36*crest-46*crease+19*slub+26*weave+26*noise:
      181+15*weave+10*slub+24*noise;
    const i=4*(y*n+x);bytes[i]=bytes[i+1]=bytes[i+2]=c;bytes[i+3]=255;
  }
  const t=new T.DataTexture(bytes,n,n,T.RGBAFormat);t.wrapS=t.wrapT=T.RepeatWrapping;
  t.magFilter=T.LinearFilter;t.minFilter=T.LinearMipmapLinearFilter;t.generateMipmaps=true;t.needsUpdate=true;return t;
}
// Continuous textile silhouette through the elbow (no stacked cylinders,
// stretched GLB sleeves, or hard right-angle joins). Four clothing folds are
// baked into the cross sections. The two meshes update only ~500 vertices.
function sleeveGeometry(side,anatomical=false){
  const samples=[0,.16,.28,.39,.45,.50,.55,.61,.68,.74,.80,.85,.888,.909,.926,.944,.958,.973,.987,1];
  const radii=anatomical?[.060,.057,.055,.050,.049,.048,.045,.053,.045,.053,.043,.047,.039,.043,.034,.033,.031,.029,.026,.0215]:[.055,.052,.050,.046,.045,.045,.043,.047,.044,.047,.039,.043,.037,.039,.032,.0315,.030,.028,.024,.0165];
  const n=16, count=samples.length*n,indices=[],colors=[],uv=[];
  // Dark brushed winter canvas with a darker knit termination; the longitudinal
  // seam is attached to the sleeve, not to the world axes.
  const base=color(0x3d3935),knit=color(0x2a2724);
  for(let i=0;i<samples.length;i++)for(let j=0;j<n;j++){
    const k=i*n+j,jn=i*n+(j+1)%n,a=TAU*j/n,t=samples[i];
        const dye=.88+.09*Math.sin(4*a+side*11*t)+.07*Math.cos(3*a-17*t);
    const shade=(j===0?.64:j===1||j===n-1?1.06:1)*dye*(i>=14?.79+.19*Math.sin(i*2):1);
    const col=i>13?knit:base;colors.push(col.r*shade,col.g*shade,col.b*shade);uv.push(j/n*3,t*7);
    if(i<samples.length-1)indices.push(k,jn,k+n,jn,jn+n,k+n);
  }
  const g=new T.BufferGeometry(),pos=new T.BufferAttribute(new Float32Array(count*3),3),nor=new T.BufferAttribute(new Float32Array(count*3),3);
  pos.setUsage(T.DynamicDrawUsage);nor.setUsage(T.DynamicDrawUsage);
  g.setAttribute('position',pos);g.setAttribute('normal',nor);
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3));g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.setIndex(indices);
  const a=v(),b=v(),dir=v(),w=v(),d=v(),p=v(),c=v(),x=v(),y=v(),cs=[],sn=[];
  for(let i=0;i<n;i++){cs.push(Math.cos(TAU*i/n));sn.push(Math.sin(TAU*i/n));}
  const prev=[v(),v(),v(),v()],bendDir=v(),thumb=v(),uAxis=v(),vAxis=v();
  const radii0=Float32Array.from({length:count},(_,k)=>{
    const i=Math.floor(k/n),j=k%n,t=samples[i],aj=TAU*j/n;
    return radii[i]*(1+(anatomical?.072:.035)*Math.sin(3*aj+side*7*t)+(anatomical?.047:.024)*Math.sin(5*aj-23*t));
  });
  const bunch=samples.map(t=>t<=.3||t>=.80?0:Math.sin(Math.PI*(t-.3)/.5)**2*Math.cos(19*Math.PI*(t-.49))*(anatomical?.0053:.0038));
  const slopeAt=values=>samples.map((t,i)=>{
    const hi=Math.min(i+1,samples.length-1),lo=Math.max(i-1,0);
    return (values[hi]-values[lo])/((samples[hi]-samples[lo])*.52);
  });
  const baseSlope=slopeAt(radii),creaseSlope=slopeAt(bunch);
  let seeded=false;
  function pose(S,E,W,thumbAxis){
    // Identical seated inputs are common. Especially in pause/at idle,
    // don't rebuild two dynamic VBOs per arm per frame.
    if(seeded&&S.distanceToSquared(prev[0])<1e-12&&E.distanceToSquared(prev[1])<1e-12&&
       W.distanceToSquared(prev[2])<1e-12&&thumbAxis.distanceToSquared(prev[3])<1e-12)return;
    prev[0].copy(S);prev[1].copy(E);prev[2].copy(W);prev[3].copy(thumbAxis);seeded=true;
    const su=a.subVectors(S,E),sw=b.subVectors(W,E);
    d.copy(su).normalize();dir.copy(sw).normalize();
    const elbowFlex=clamp(1+d.dot(dir),0,1.35);bendDir.copy(d).add(dir).normalize();
    // Recover pronation from the real thumb direction projected on the
    // forearm, so the knit panel follows the wrist but the upper jacket
    // stays seated at the shoulder. Both cars use their actual wheel frame.
    uAxis.copy(up).addScaledVector(dir,-dir.y).normalize();vAxis.crossVectors(dir,uAxis);
    thumb.copy(thumbAxis).addScaledVector(dir,-thumbAxis.dot(dir));
    const twist=clamp(Math.atan2(thumb.dot(vAxis),thumb.dot(uAxis)),-1.47,1.47);
    function center(t,out){
      if(t<.40)return out.copy(S).lerp(E,t/.50);
      if(t>.60)return out.copy(E).lerp(W,(t-.50)/.50);
      const f=(t-.40)/.20;
      return out.copy(E).addScaledVector(su,.20*(1-f)**2).addScaledVector(sw,.20*f*f);
    }
    for(let i=0;i<samples.length;i++){
      const t=samples[i];center(t,c);center(Math.min(t+.002,1),p);center(Math.max(0,t-.002),d);
      dir.subVectors(p,d).normalize();
      w.copy(up).addScaledVector(dir,-dir.y);
      if(w.lengthSq()<1e-8)w.copy(right).addScaledVector(dir,-dir.x);
      w.normalize();x.crossVectors(dir,w).normalize();
      const f=clamp((t-.35)/.59,0,1),theta=twist*f*f*(3-2*f),ct=Math.cos(theta),st=Math.sin(theta);
      uAxis.copy(w).multiplyScalar(ct).addScaledVector(x,st);
      x.multiplyScalar(ct).addScaledVector(w,-st);w.copy(uAxis);
      // The inner elbow compresses its fabric; the outside remains taut.
      const intoW=bendDir.dot(w),intoX=bendDir.dot(x),crease=elbowFlex*bunch[i];
      // Match the normal to the actual slope of each cuff fold.
      const restSlope=baseSlope[i],flexSlope=elbowFlex*creaseSlope[i];
      for(let j=0;j<n;j++){
        const k=i*n+j,csj=cs[j],snj=sn[j];
        const inner=Math.max(0,intoW*csj+intoX*snj);
        const r=radii0[k]+crease*inner*inner,slope=clamp(restSlope+flexSlope*inner*inner,-.95,.95);
        y.copy(w).multiplyScalar(csj).addScaledVector(x,snj*.89);
        p.copy(c).addScaledVector(y,r);
        pos.setXYZ(k,p.x,p.y,p.z);
        y.copy(w).multiplyScalar(csj).addScaledVector(x,snj/.89).addScaledVector(dir,-slope).normalize();nor.setXYZ(k,y.x,y.y,y.z);
      }
    }
    pos.needsUpdate=true;nor.needsUpdate=true;
  }
  return {geometry:g,pose};
}

export function createArmsRig(body,frame,geo,sourceMaterial=null){
  if(!geo?.attributes?.position||!geo.morphAttributes?.position?.length)throw Error('Missing authored driving hand or release morph');
  const pivot=new T.Group();pivot.name='Driver / seated steering grip';body.add(pivot);
  const texture=sourceMaterial?null:grainTexture(),fabric=grainTexture(true);
  // The leather back and two pale stitched chevrons share the original
  // morphing vertices. Keep the source colours and the contact geometry.
  geo=geo.clone();
  const pos=geo.attributes.position,paint=geo.attributes.color;
  if(paint){
    for(let i=0;i<pos.count;i++){
      const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
      // Keep dark winter leather; lighter, warm wear belongs on the
      // knuckles and cuff, not an emissive wash over the entire glove.
      const seam=z-.48*Math.abs(y+.014);
      const piping=x>.028&&Math.abs(y+.014)<.026&&Math.min(Math.abs(seam-.04),Math.abs(seam-.052))<.003;
      const wear=clamp((z-.014)/.043,0,1);
      const gain=piping?2.8:.79+.39*wear;
      paint.setXYZ(i,paint.getX(i)*gain*(1+.34*wear),paint.getY(i)*gain*(1+.06*wear),paint.getZ(i)*gain*(1-.17*wear));
    }
  }
    // Preserve the supplied scan's UV, skin albedo and normal detail. Both
  // meshes share the same optimized source PBR material; no baked camera
  // lighting or retinting of the scan, and no new shader passes.
  const real=!!sourceMaterial;
  const gloveMat=real?sourceMaterial.clone():new T.MeshStandardMaterial({vertexColors:true,roughness:.76,metalness:0,envMapIntensity:.32,map:texture,bumpMap:texture,bumpScale:.00055});
  if(real){
    gloveMat.metalness=0;gloveMat.roughnessMap=null;gloveMat.roughness=Math.max(.90,gloveMat.roughness);gloveMat.envMapIntensity=.17;
    gloveMat.vertexColors=false;
  }
  const clothMat=new T.MeshStandardMaterial({vertexColors:true,roughness:.96,metalness:0,envMapIntensity:.17,map:fabric,bumpMap:fabric,bumpScale:.00125});
  const motion=new SteeringHands(frame.lock,real);
  const arms=[-1,1].map(side=>{
    const mesh=new T.Mesh(geo,gloveMat);mesh.matrixAutoUpdate=false;mesh.frustumCulled=false;
    const sleeve=sleeveGeometry(side,real),cloth=new T.Mesh(sleeve.geometry,clothMat);cloth.frustumCulled=false;
    mesh.name=(side<0?'Left ':'Right ')+(real?'anatomical driving hand':'driving glove');cloth.name=side<0?'Left jacket sleeve':'Right jacket sleeve';
    pivot.add(cloth,mesh);
    return {side,mesh,cloth,sleeve,radial:v(),tangent:v(),gripTangent:v(),gripRadial:v(),rimAxis:v(),gripAxis:v(),base:v(),rim:v(),shoulder:v(),elbow:v(),wrist:v(),heel:v(),pole:v(),direction:v(),state:null};
  });
    // The retargeted scan's wrist is inside the wheel's radial line.
  // Its measured cuff and heel follow the broad dorsal palm, not the
  // former skinny, side-on glove. Keep fallback landmarks separate.
  const wm=wrap(real?v(-.038,-.039,.068):wristPoint,frame.radius),
    hm=wrap(real?v(-.026,-.027,.058):heelPoint,frame.radius),
    seam=wrap(real?v(-.048,-.046,.080):v(.034,-.037,.078),frame.radius);
  const tmp=v(),cuff=v();
  function at(a,p,out){return out.copy(a.base).addScaledVector(a.gripRadial,p.x).addScaledVector(a.gripTangent,p.y).addScaledVector(a.gripAxis,p.z);}
  function update(angle,dt,s,arcade=false){
    const hands=motion.step(angle,dt,s,arcade);
    for(let i=0;i<2;i++){
      const a=arms[i],state=hands[i];a.state=state;
      radialAt(frame,state.angle,a.radial);tangentAt(frame,state.angle,a.tangent);
      const seat=state.angle-motion.previous,f=frame.leather;
      const slope=f?(-f.cos*Math.sin(seat)+f.sin*Math.cos(seat))/frame.radius:0;
      a.rimAxis.copy(frame.axis).addScaledVector(a.tangent,-slope).normalize();
      a.tangent.addScaledVector(frame.axis,slope).normalize().multiplyScalar(a.side);
      a.rim.copy(frame.center).addScaledVector(a.radial,frame.radius).addScaledVector(frame.axis,depthAt(frame,seat));
      // Draw the unweighted hand towards the driver across the rim,
      // not straight outward towards a side window.
      a.base.copy(a.rim).addScaledVector(a.radial,state.lift*.78).addScaledVector(a.rimAxis,state.lift*.93);
      // Roll about the tangent through the rim, not the centre of the hub.
      // Use the identical lifted basis for the glove landmarks and sleeve IK.
      const cs=Math.cos(state.roll),sn=Math.sin(state.roll);
      a.gripRadial.copy(a.radial).multiplyScalar(cs).addScaledVector(a.rimAxis,-sn);
      a.gripAxis.copy(a.rimAxis).multiplyScalar(cs).addScaledVector(a.radial,sn);
      const cl=Math.cos(state.lead),sl=Math.sin(state.lead);
      a.gripTangent.copy(a.tangent).multiplyScalar(cl).addScaledVector(a.gripAxis,sl);
      a.gripAxis.multiplyScalar(cl).addScaledVector(a.tangent,-sl);
      a.mesh.matrix.makeBasis(a.gripRadial,a.gripTangent,a.gripAxis).setPosition(a.base);
      a.mesh.matrixWorldNeedsUpdate=true;a.mesh.morphTargetInfluences[0]=state.open;
      at(a,wm,a.wrist);at(a,hm,a.heel);at(a,seam,cuff);
      a.shoulder.copy(frame.center);a.shoulder.x+=a.side*.178+clamp(-(s?.ay||0)*.0012,-.008,.008);
      a.shoulder.y+=.084;a.shoulder.z+=.522+clamp((s?.ax||0)*.001,-.008,.008);
      // The pole favours an elbow below the palm. The cuff and forearm
      // continue the same axis; neither elbow is pivoted at the thumb.
      a.direction.subVectors(a.wrist,a.heel).normalize();
      a.pole.copy(cuff).addScaledVector(a.direction,.267).sub(a.shoulder);
      a.pole.y-=.14;a.pole.x+=a.side*(.005+.008*state.open);
      solveElbow(a.shoulder,cuff,a.pole,.283,.259,a.elbow);
      a.sleeve.pose(a.shoulder,a.elbow,cuff,a.gripTangent);
    }
  }
  function readout(){return {wheelAngle:motion.previous,parked:motion.parked,regrips:motion.regrips,radius:frame.radius,tube:frame.tube,center:frame.center.toArray(),axis:frame.axis.toArray(),
    hands:arms.map(a=>({name:a.side<0?'Left':'Right',side:a.side,angle:a.state.angle,phase:a.state.phase,lift:a.state.lift,open:a.state.open,roll:a.state.roll,lead:a.state.lead,
      palm:a.base.toArray(),rim:a.rim.toArray(),heel:a.heel.toArray(),wrist:a.wrist.toArray(),elbow:a.elbow.toArray(),shoulder:a.shoulder.toArray(),rimDistance:rimDistance(frame,a.base,motion.previous),
      wristBendDeg:T.MathUtils.radToDeg(a.direction.angleTo(tmp.subVectors(a.elbow,a.wrist).normalize())),targetError:0}))};}
  let gloveFinish=null,gloves=false;
  function setGloves(enabled=false){if(!real)return;enabled=enabled===true;if(gloves===enabled)return;gloves=enabled;
    if(gloves&&!gloveFinish)gloveFinish=createDrivingGloveFinish(gloveMat);
    for(const a of arms)a.mesh.material=gloves?gloveFinish.material:gloveMat;
  }
  const rig={pivot,model:pivot,arms,frame,source:real?'anatomical':'fallback',update,readout,setGloves,get gloves(){return real?gloves:true;},reset(){motion.reset();update(0,0);},dispose(){setGloves(false);gloveFinish?.dispose();gloveFinish=null;}};rig.reset();return rig;
}

export const DRIVER_HAND_ASSET='assets/models/driving-hand.glb';
export const DRIVER_GLOVE_FALLBACK='assets/models/driving-glove.glb';
export async function loadDriverArms(body,frame,loader){
  try{
    const gltf=await loader.loadAsync(SKELETAL_DRIVER_ASSET);
    const hand=gltf.scene.getObjectByName('ND_R_Hand');
    if(!hand?.material?.map||!hand?.material?.normalMap)throw Error('Missing Blender skin PBR textures');
    return createSkeletalArmsRig(body,frame,gltf);
  }catch(error){console.warn('[NightDrive] Blender driver rig unavailable; trying legacy glove:',error);}
  try{
    const {scene}=await loader.loadAsync(DRIVER_GLOVE_FALLBACK);let mesh;
    scene.traverse(o=>{if(o.isMesh&&o.geometry?.morphAttributes?.position?.length)mesh=o;});
    if(!mesh)throw Error('Missing emergency glove geometry');
    return createArmsRig(body,frame,mesh.geometry,null);
  }catch(error){console.warn('[NightDrive] Driver fallback unavailable:',error);return null;}
}