import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {m2SignalTriangles,wireSignalLens,createCabinLamps} from './cabin-lights.js';
import {bindCabinWindows} from './cabin-controls.js';
import {loadDriverArms} from './arms-rig.js';
import {createDriverBody,M2_PEDAL_COMPONENTS} from './driver-body.js';
import {deferredDriverArms} from './startup-assets.js';
import {fitRimLeather} from './arms-motion.js';
import {bindShiftPaddles} from './paddles.js';
import {createHeadlightRig} from '../graphics/headlights.js';
import {createCabinSurfaceKit,createCabinWindowReturn,reconcileCabinNormals} from '../graphics/cabin-materials.js';
import {measureMirrorPlane} from '../graphics/mirrors.js';
import {createAirFreshener} from './car.js';
import {advanceGaugeReading} from './cockpit.js';
import {texture,positionLocal,uniform,smoothstep} from 'three/tsl';

// Adapter for the owner-provided 2019 BMW M2 Competition GLB, Ddiaz Design,
// CC BY-NC-SA 4.0. Original source and attribution are embedded in the GLB:
// https://sketchfab.com/3d-models/2019-bmw-m2-competition-e43741a793da4e3f8e9747e31a1a8ff6
// No substitution of E60 cabin or body; split and bind the actual M2 geometry.
export const M2_MODEL='assets/models/2019_bmw_m2_competition.glb';
export const M2_DRIVER_EYE=Object.freeze({x:-.3594,y:1.120,z:.370});
// Compact arcade seat, adjusted independently for the shorter actual F87 cabin.
export const M2_ARCADE_DRIVER_EYE=Object.freeze({x:-.3594,y:1.112,z:.420});
export const M2_SEAT_LIMITS=Object.freeze({x:[-.45,-.27],y:[1.090,1.220],z:[.30,.450]});
const SHIFT_Y=.013,SHIFT_Z=.1566; // measured zero-height tyre contact and CG
const corners=['FL','FR','RL','RR'];
const wheelCentres=[[-.771,.334,-1.450+SHIFT_Z],[.771,.334,-1.450+SHIFT_Z],
  [-.770,.334,1.246+SHIFT_Z],[.770,.334,1.246+SHIFT_Z]];
const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z),sourcePoint=(x,y,z)=>v(x,y+SHIFT_Y,z+SHIFT_Z);
const sweepUp=v(0,.477,.879).normalize(),sweepRight=v(1,0,0),sweepAxis=v().crossVectors(sweepRight,sweepUp).normalize();
const clamp=T.MathUtils.clamp;
const M2_LOCK=.55*15; // calibrated F87 column, matching the M2 simulation profile
const WIPER_PARTS=[new Set([21274,21465,21495]),new Set([21839,21891,21967])];
const WIPER_MOUNTS=[sourcePoint(-.461,.939,-.951),sourcePoint(-.004,.950,-1.005)];
const WIPER_DIALS=[{inner:.122,outer:.658,start:.065,end:1.12},{inner:.245,outer:.665,start:.055,end:1.075}];

function rawBox(b){return b.clone().translate(v(0,-SHIFT_Y,-SHIFT_Z));}
function componentData(g){
  const pos=g.attributes.position,index=g.index;
  if(!pos||!index)throw Error('M2 source geometry must be indexed');
  const links=new Int32Array(pos.count),spatial=new Map(),tmp=v();
  for(let i=0;i<links.length;i++)links[i]=i;
  function find(i){while(links[i]!==i){links[i]=links[links[i]];i=links[i];}return i;}
  function union(a,b){links[find(a)]=find(b);}
  for(let i=0;i<links.length;i++){
    tmp.fromBufferAttribute(pos,i);tmp.y-=SHIFT_Y;tmp.z-=SHIFT_Z;
    const k=tmp.toArray().map(x=>Math.round(x/5e-5)).join(',');
    if(spatial.has(k))union(i,spatial.get(k));else spatial.set(k,i);
  }
  for(let i=0;i<index.count;i+=3){union(index.getX(i),index.getX(i+1));union(index.getX(i),index.getX(i+2));}
  const islands=new Map(),labels=new Int32Array(index.count/3);
  for(let i=0;i<index.count;i+=3){
    const id=find(index.getX(i));let c=islands.get(id);
    if(!c){c={first:i/3,indices:[],box:new T.Box3()};islands.set(id,c);}
    labels[i/3]=c.first;
    for(let k=0;k<3;k++){const ix=index.getX(i+k);c.indices.push(ix);c.box.expandByPoint(tmp.fromBufferAttribute(pos,ix));}
  }
  return {labels,parts:new Map(Array.from(islands.values()).map(c=>[c.first,c]))};
}
// Compact every subset. A full-size cloned POSITION array would make the
// individual mirror/wheel/gauge bounds extend over the entire car and waste RAM.
function subset(g,indices){
  if(!indices.length)return null;
  const indicesOut=new Uint32Array(indices.length),mapping=new Map(),used=[];
  for(let i=0;i<indices.length;i++){
    const src=indices[i];let dst=mapping.get(src);
    if(dst===undefined){dst=used.length;used.push(src);mapping.set(src,dst);}
    indicesOut[i]=dst;
  }
  const geo=new T.BufferGeometry();
  for(const [name,a] of Object.entries(g.attributes)){
    const arr=new Float32Array(used.length*a.itemSize);
    for(let i=0;i<used.length;i++)for(let k=0;k<a.itemSize;k++)arr[i*a.itemSize+k]=a.getComponent(used[i],k);
    geo.setAttribute(name,new T.BufferAttribute(arr,a.itemSize));
  }
  geo.setIndex(new T.BufferAttribute(used.length<=65535?Uint16Array.from(indicesOut):indicesOut,1));
  geo.computeBoundingBox();geo.computeBoundingSphere();return geo;
}
function split(g,choose){
  const sets=new Map(),p=g.attributes.position,index=g.index,uv=g.attributes.uv;
  if(!index)throw Error('Expected indexed M2 primitive');
  const c=v(),a=v(),b=v(),d=v(),u=new T.Vector2();
  for(let i=0;i<index.count;i+=3){
    const ids=[index.getX(i),index.getX(i+1),index.getX(i+2)];
    a.fromBufferAttribute(p,ids[0]);b.fromBufferAttribute(p,ids[1]);d.fromBufferAttribute(p,ids[2]);
    c.copy(a).add(b).add(d).multiplyScalar(1/3);c.y-=SHIFT_Y;c.z-=SHIFT_Z;
    if(uv)u.set((uv.getX(ids[0])+uv.getX(ids[1])+uv.getX(ids[2]))/3,(uv.getY(ids[0])+uv.getY(ids[1])+uv.getY(ids[2]))/3);
    const key=choose(i/3,c,u,ids);
    if(key===null)continue;let list=sets.get(key);if(!list){list=[];sets.set(key,list);}list.push(...ids);
  }
  return new Map(Array.from(sets,([key,indices])=>[key,subset(g,indices)]));
}
function actualSteering(c){
  if(!c)return false;const b=rawBox(c.box);
  // Whole connected components only: leather rim, spoke, switches, paddles,
  // BMW mark. Leave the fixed column, stalks, dashboard and seat in place.
  return b.min.x>-.555&&b.max.x<-.160&&b.min.y>.69&&b.max.y<1.064&&b.min.z>-.454&&b.max.z<-.229;
}
function steeringFrameFromRim(g){
  const pos=g.attributes.position,axis=v(0,.362,.9322).normalize(),right=v(1,0,0),up=v().crossVectors(axis,right).normalize();
  const box=new T.Box3();const p=v();
  for(let i=0;i<pos.count;i++){
    p.fromBufferAttribute(pos,i);box.expandByPoint(v(p.dot(right),p.dot(up),p.dot(axis)));
  }
  const q=box.getCenter(v()),span=box.getSize(v()),tube=.0167;
  const radius=Math.min(span.x,span.y)*.5-tube,center=right.clone().multiplyScalar(q.x).addScaledVector(up,q.y).addScaledVector(axis,q.z);
  if(radius<.15||radius>.20)throw Error('M2 steering rim geometry does not match');
  return fitRimLeather({center,axis,right,up,radius,tube,lock:M2_LOCK,tireLock:.55},pos);
}
function add(parent,g,m,name){
  if(!g)return null;
  const mesh=new T.Mesh(g,m);mesh.name=name;mesh.renderOrder=m.transparent?0:-2;parent.add(mesh);return mesh;
}
function batch(groups,geometry,material){
  const key=material.uuid+'|'+Object.keys(geometry.attributes).sort().join(',')+'|'+Boolean(geometry.index);
  let group=groups.get(key);if(!group){group={material,geos:[]};groups.set(key,group);}
  group.geos.push(geometry);
}
function mergeBatch(groups,parent,pivot,name){
  for(const {material,geos} of groups.values()){
    const out=geos.length===1?geos[0]:mergeGeometries(geos,false);
    if(!out)throw Error('M2 wheel geometry could not be batched');
    if(geos.length>1)for(const g of geos)g.dispose();
    out.translate(-pivot.x,-pivot.y,-pivot.z);out.computeBoundingBox();out.computeBoundingSphere();add(parent,out,material,name);
  }
}
function ancestorMatches(node,pattern){for(let p=node;p;p=p.parent)if(pattern.test(p.name))return true;return false;}
function angularPlane(g,along,across){
  const p=v(),box=new T.Box2();for(let i=0;i<g.attributes.position.count;i++){p.fromBufferAttribute(g.attributes.position,i);box.expandByPoint(new T.Vector2(p.dot(across),p.dot(along)));}
  return box;
}

// The native atlas is authored with 36–40 sRGB level dial substrate;
// using that whole albedo as the emission map lights the whole disk orange.
// Let only printed markings emit, retaining their coverage and colour.
export function m2DialEmissionMask(rgba,width,height){
  const out=new Uint8Array(rgba.length);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=4*(y*width+x),sx=x*512/width,sy=y*512/height;
    out[i+3]=255;
    if(sy<.77*512||sx>=.46*512)continue;
    const r=rgba[i],g=rgba[i+1],b=rgba[i+2],peak=Math.max(r,g,b);
    const strength=clamp((peak-54)/201,0,1)*255;
    if(strength===0)continue;
    // Neutral numerals become BMW amber through the material colour;
    // original redline channels stay red and coloured detail isn't flattened.
    out[i]=Math.round(strength*r/peak);out[i+1]=Math.round(strength*g/peak);out[i+2]=Math.round(strength*b/peak);
  }
  return out;
}
// The 512² source atlas contains separate radio/preset text, climate and
// lamp-control icons. Only these authored ink islands can emit. Exclude
// whole trim swatches, the M badge, safety decals and the instrument dials.
export function m2ControlEmissionMask(rgba,width,height){
  const out=new Uint8Array(rgba.length);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=4*(y*width+x),sx=x*512/width,sy=y*512/height;
    out[i+3]=255;
    const radio=sx>=23&&sx<299&&sy>=131&&sy<159;
    const symbols=sx<244&&((sy>=314&&sy<389)||(sx>=66&&sy>=273&&sy<314));
    const blue=sx<80&&sy>=239&&sy<256;
    if(!radio&&!symbols&&!blue)continue;
    const r=rgba[i],g=rgba[i+1],b=rgba[i+2],peak=Math.max(r,g,b);
    // Native label backing is RGB 33–55; avoid turning a grey button into
    // a luminous rectangle. The mask is linear intensity, not albedo.
    const strength=clamp((peak-(blue?70:60))/(220-(blue?70:60)),0,1);
    if(!strength)continue;
    const red=r>g+32&&r>b+28;
    const cold=b>r+30&&g>r+20;
    const tint=red?[1,.035,.012]:cold?[.035,.52,1]:[1,.30,.055];
    for(let k=0;k<3;k++)out[i+k]=Math.round(255*strength*tint[k]);
  }
  return out;
}
function controlAtlas(source){
  if(!source?.image||typeof document==='undefined')return null;
  const image=source.image,canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return null;
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const rgba=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const mask=new T.DataTexture(m2ControlEmissionMask(rgba,canvas.width,canvas.height),canvas.width,canvas.height,T.RGBAFormat);
  mask.name='M2 / native control legend emission mask';
  for(const key of ['flipY','minFilter','magFilter','wrapS','wrapT','generateMipmaps','channel'])mask[key]=source[key];
  mask.anisotropy=8;mask.colorSpace=T.NoColorSpace;mask.needsUpdate=true;return mask;
}
function bindM2ControlBacklight(material,mask){
  if(!mask||!material?.isNodeMaterial)return;
  // Native body-space positions, measured from the projected actual GLB
  // radio/climate faces, and left lamp rotary switch. No projection overlays
  // or replacement buttons; repeated atlas islands on seats/trim stay dark.
  const p=positionLocal,inside=(axis,lo,hi)=>smoothstep(lo,lo+.015,axis).mul(smoothstep(hi-.015,hi,axis).oneMinus());
  const center=inside(p.x,-.20,.22).mul(inside(p.y,.50,1.035)).mul(inside(p.z,-.83,-.18));
  const lamp=inside(p.x,-.735,-.53).mul(inside(p.y,.63,.94)).mul(inside(p.z,-.50,-.22));
  const dim=uniform(1);material.controlDimmerNode=dim;
  material.userData.controlLegend=true;material.userData.ignitionLegend=true;
  material.emissiveNode=texture(mask).rgb.mul(center.max(lamp)).mul(dim).mul(3.0);
  // Remain discoverable in material diagnostics and the shared dispose pass.
  material.emissiveMap=mask;
}
function dialMap(source){
  if(!source?.image||typeof document==='undefined')return {map:source,emission:null};
  const image=source.image,canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)return {map:source,emission:null};
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height),b=pixels.data;
  // Original M2 dial atlas has two REST-position needles painted into it.
  // Remove only the two painted red needles (not fuel, numerals, redline or
  // M mark); real physical needles are then animated over the authored faces.
  for(const [ax,ay,bx,by] of [[59,449,23,428],[178,449,142,428]]){
    const dx=bx-ax,dy=by-ay,length2=dx*dx+dy*dy;
    for(let y=Math.max(0,Math.floor((Math.min(ay,by)-7)*canvas.height/512));y<Math.min(canvas.height,Math.ceil((Math.max(ay,by)+7)*canvas.height/512));y++){
      for(let x=Math.max(0,Math.floor((Math.min(ax,bx)-7)*canvas.width/512));x<Math.min(canvas.width,Math.ceil((Math.max(ax,bx)+7)*canvas.width/512));x++){
        const sx=x*512/canvas.width,sy=y*512/canvas.height,t=clamp(((sx-ax)*dx+(sy-ay)*dy)/length2,0,1);
        if(Math.hypot(sx-ax-dx*t,sy-ay-dy*t)>5.1)continue;
        const i=4*(y*canvas.width+x),r=b[i],g=b[i+1],bl=b[i+2];
        if(r>g+7&&r>bl+7||g>r+6&&bl>r+4)b[i]=b[i+1]=b[i+2]=36;
      }
    }
  }
  ctx.putImageData(pixels,0,0);
  const map=new T.CanvasTexture(canvas);map.name='M2 / original dial art with independent needles';
  for(const key of ['flipY','colorSpace','minFilter','magFilter','wrapS','wrapT','generateMipmaps'])map[key]=source[key];
  map.anisotropy=8;
  const emission=new T.DataTexture(m2DialEmissionMask(b,canvas.width,canvas.height),canvas.width,canvas.height,T.RGBAFormat);
  emission.name='M2 / native marking-only emission mask';
  for(const key of ['flipY','minFilter','magFilter','wrapS','wrapT','generateMipmaps'])emission[key]=map[key];
  emission.colorSpace=T.SRGBColorSpace;emission.anisotropy=8;emission.needsUpdate=true;
  return {map,emission};
}
function createM2Instruments(body){
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute([-.003,-.002,0,.003,-.002,0,.038,0,0,-.003,.002,0],3));
  geometry.setIndex([0,1,2,0,2,3]);geometry.computeVertexNormals();
  const material=new T.MeshBasicMaterial({color:0xff4723,side:T.DoubleSide});
  const axis=v(0,.268,.964).normalize(),up=v().crossVectors(axis,v(1,0,0)).normalize();
  const base=new T.Matrix4().makeBasis(v(1,0,0),up,axis),baseQ=new T.Quaternion().setFromRotationMatrix(base);
  const q=new T.Quaternion(),localZ=v(0,0,1),zero=T.MathUtils.degToRad(210),arc=T.MathUtils.degToRad(239);
  const mounts=[sourcePoint(-.41841,.91654,-.58288),sourcePoint(-.29158,.91448,-.58171)].map((hub,i)=>{
    const needle=new T.Mesh(geometry,material);needle.name='M2 actual '+(i?'tachometer':'speedometer')+' needle';
    needle.position.copy(hub).addScaledVector(axis,.0018);needle.renderOrder=-2;body.add(needle);
    return {needle,value:0};
  });
  const api={mounts,update(dt,s){
    const goal=[clamp((s.speed||0)*3.6/300,0,1),clamp((s.rpm||0)/8000,0,1)];
    for(let i=0;i<2;i++){
      const m=mounts[i];m.value=advanceGaugeReading(m.value,goal[i],dt,i?'tach':'speed');
      m.needle.quaternion.copy(baseQ).multiply(q.setFromAxisAngle(localZ,zero-m.value*arc));
    }
  }};
  api.update(0,{speed:0,rpm:0});return api;
}
function createM2Wipers(body,pieces,surfaces){
  const mounts=pieces.map((meshes,i)=>{
    const pivot=new T.Group();pivot.name='M2 actual windscreen wiper '+i;pivot.position.copy(WIPER_MOUNTS[i]);body.add(pivot);
    for(const mesh of meshes){mesh.geometry.translate(-pivot.position.x,-pivot.position.y,-pivot.position.z);mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();pivot.add(mesh);}
    return pivot;
  });
  return {mounts,update(time,speed=0,frame=null){
    const phase=((time+1.1)%6.2+6.2)%6.2,sweep=frame?.progress??(phase<1.6?(1-Math.cos(phase/1.6*Math.PI*2))*.5:0);
    for(let i=0;i<2;i++)mounts[i].quaternion.setFromAxisAngle(sweepAxis,sweep*(WIPER_DIALS[i].end-WIPER_DIALS[i].start));
    const pass=phase<.8?sweep:phase<1.6?1:0,deposit=phase<1.6?1:clamp((phase-1.6)/4.6,0,1);
    surfaces.setWiperSweep(frame?.pass??pass,frame?.deposit??deposit,{time,speed,wiperTimeline:frame?.timeline,washerActive:frame?.washerActive===true});
  }};
}
function mirrorDescriptors(meshes){
  const driver=v(M2_DRIVER_EYE.x,M2_DRIVER_EYE.y,M2_DRIVER_EYE.z),result=[];
  for(const [id,mesh] of meshes){
    const shape=measureMirrorPlane(mesh);if(!shape)throw Error('M2 actual mirror geometry missing');
    const inRay=shape.center.clone().sub(driver).normalize(),outRay=v(id==='left'?-.24:id==='right'?.29:0,id==='middle'?-.014:-.029,1).normalize();
    result.push({mesh,id,normal:outRay.sub(inRay).normalize(),convexity:id==='middle'?0:.44,farDistance:id==='middle'?150:124});
  }
  return result.sort((a,b)=>['middle','left','right'].indexOf(a.id)-['middle','left','right'].indexOf(b.id));
}

// Synchronous geometry adapter used by the real GLTFLoader path and tests.
// The source's 1,050 meshes contain hundreds of disconnected wheel polygons.
// Bake transforms once and merge per physical wheel/caliper and material;
// do not merge wheels into the chassis or animate brake calipers with spin.
export function adaptM2Model(model,body,surfaces){
  const rig=new T.Group();rig.scale.setScalar(100);rig.rotation.y=Math.PI;rig.position.set(0,SHIFT_Y,SHIFT_Z);rig.add(model);rig.updateMatrixWorld(true);
  const sources=[];model.traverse(o=>{if(o.isMesh)sources.push(o);});
  const wheelBatches=corners.map(()=>new Map()),caliperBatches=corners.map(()=>new Map()),spinAxes=new Array(4);
  const signalTargets=[];
  const steering=[],wiperMeshes=[[],[]],mirrors=new Map(),brakeMaterials=[],actualWindows=new Map();
  let rimGeometry=null,dialTris=0,sourceTris=0,keptTris=0;
  let mainAtlas=null,controlMask=null;
  function keep(parent,g,mat,name){
    if(!g)return null;keptTris+=g.index.count/3;return add(parent,g,mat,name);
  }
  for(const mesh of sources){
    const g=mesh.geometry.clone().applyMatrix4(mesh.matrixWorld),m=mesh.material;
    if(Array.isArray(m)||!g.index)throw Error('Unexpected primitive in M2 source');
    sourceTris+=g.index.count/3;g.computeBoundingBox();
    if(ancestorMatches(mesh,/3DWheel[_ ](?:Front|Rear)/i)||ancestorMatches(mesh,/CalliperBody[_ ](?:Front|Rear)/i)){
      const p=g.boundingBox.getCenter(v()),id=(p.z<0?0:2)+(p.x<0?0:1);
      const groups=ancestorMatches(mesh,/CalliperBody[_ ](?:Front|Rear)/i)?caliperBatches:wheelBatches;
      if(groups===wheelBatches&&!spinAxes[id]){
        let axle=mesh;while(axle&&!/3DWheel[_ ](?:Front|Rear)/i.test(axle.name))axle=axle.parent;
        if(!axle)throw Error('Missing M2 wheel axis');
        const axis=v(1,0,0).transformDirection(axle.matrixWorld);
        spinAxes[id]=axis.x<0?axis.negate():axis;
      }
      batch(groups[id],g,m);keptTris+=g.index.count/3;continue;
    }
    const name=mesh.name;
    // The exported model includes a second inner copy of each window. One
    // real optical surface per pane avoids double refraction/transmission.
    if(/WindowInside_Geo/i.test(name)){g.dispose();continue;}
    if(/Window_Geo/i.test(name)&&!/red_glass/i.test(name)){
      const {labels}=componentData(g);
      const parts=split(g,id=>{
        const i=labels[id];return i===0?'front':i===190?'right':i===1668?'left':i===276?'quarterL':i===331?'quarterR':i===386?'rear':'lamp';
      });
      const lamp=m.clone();lamp.transmission=0;lamp.depthWrite=false;lamp.transparent=true;lamp.opacity=.13;lamp.color.set(0xd0d8dd);lamp.roughness=.15;
      for(const [key,geo] of parts){
        const pane=keep(body,geo,key==='lamp'?lamp:m,'M2 window / '+key);
        if(key!=='lamp')actualWindows.set(key,pane);
      }
      g.dispose();continue;
    }
    if(/red_glass/i.test(name)){
      const mat=m.clone();mat.transmission=0;mat.transparent=true;mat.depthWrite=false;mat.opacity=.23;mat.color.set(0x750a07);mat.roughness=.18;
      keep(body,g,mat,'M2 rear lamp cover');continue;
    }
    if(/Interior_Geo/i.test(name)){
      reconcileCabinNormals(g,{angleDegrees:24,uvEpsilon:.012});
      const data=componentData(g),partId=data.labels,steerIds=new Set([...data.parts.values()].filter(actualSteering).map(c=>c.first));
      if(!steerIds.has(48505))throw Error('M2 3D steering wheel not found');
      mainAtlas=m.map;
      const cabin=surfaces.tuneSurface(m,'plastic','cabin'),rim=surfaces.tuneSurface(m,'leather','rim');
      const headliner=surfaces.tuneSurface(m,'fabric','headliner'),dash=surfaces.tuneSurface(m,'dash','cabin'),door=surfaces.tuneSurface(m,'door','cabin');
      // Actual joined F87 shell (dash, pillars, headliner) and the two
      // separate near-door cards share a source atlas. Keep the UVs and
      // original normals, but identify physically different finish regions.
      const shell=[...data.parts.values()].find(c=>{const b=rawBox(c.box);return b.min.x<-.7&&b.max.x>.7&&b.max.y>1.3&&b.min.y<.3&&c.indices.length>45000;})?.first;
      const doors=new Set([...data.parts.values()].filter(c=>{const b=rawBox(c.box);return (b.min.x>.63||b.max.x<-.63)&&b.min.y<.44&&b.max.y>1.03&&b.min.z<-.60&&b.max.z>.40&&c.indices.length>5000;}).map(c=>c.first));
      const gauge=cabin.clone();gauge.name='M2 original speedometer & tachometer';
      const dial=dialMap(mainAtlas);gauge.map=dial.map;gauge.emissiveMap=dial.emission;
      gauge.emissive=new T.Color(dial.emission?0xff9858:0x000000);gauge.emissiveIntensity=1.35;gauge.metalness=0;gauge.roughness=.84;
      // Printed dial glass is a separate surface; the interior metallic
      // swatch classifier and pebbled trim must not transfer to its ink.
      gauge.metalnessNode=null;gauge.roughnessNode=null;gauge.roughnessMap=null;gauge.colorNode=null;gauge.normalNode=null;
      controlMask=controlAtlas(mainAtlas);bindM2ControlBacklight(cabin,controlMask);bindM2ControlBacklight(dash,controlMask);
      const chunks=split(g,(i,c,u)=>{
        const id=partId[i];
        if(id===48505)return 'rim';
        if(steerIds.has(id))return 'steer';
        if(M2_PEDAL_COMPONENTS.brake.includes(id))return 'pedal:brake';
        if(M2_PEDAL_COMPONENTS.gas.includes(id))return 'pedal:gas';
        if(c.x>-.49&&c.x<-.20&&c.y>.86&&c.y<.975&&c.z>-.61&&c.z<-.56&&u.x<.46&&u.x>=0&&u.y>.77&&u.y<.997)return 'gauge';
        if(doors.has(id))return 'door';
        if(id===shell&&c.y>1.205&&c.z>-.40)return 'headliner';
        if(id===shell&&c.y>.82&&c.y<1.035&&c.z<-.51)return 'dash';
        return 'body';
      });
      for(const [key,geo] of chunks){
        if(key==='body')keep(body,geo,cabin,'M2 actual interior');
        else if(key.startsWith('pedal:'))keep(body,geo,cabin,'M2 actual interior pedal '+key.slice(6));
        else if(key==='headliner')keep(body,geo,headliner,'M2 actual headliner finish');
        else if(key==='dash')keep(body,geo,dash,'M2 actual dashboard finish');
        else if(key==='door')keep(body,geo,door,'M2 actual door finish');
        else if(key==='gauge'){dialTris+=geo.index.count/3;keep(body,geo,gauge,'M2 original instrument faces');}
        else {
          const obj=keep(body,geo,key==='rim'?rim:cabin,'M2 steering / '+key);steering.push(obj);
          if(key==='rim')rimGeometry=geo;
        }
      }
      g.dispose();continue;
    }
    if(/Coloured_Geo/i.test(name)){
      const {labels}=componentData(g);
      const parts=split(g,(i,c,u)=>{
        const id=labels[i];
        if(id===23784)return 'mirror:middle';
        if(WIPER_PARTS[0].has(id))return 'wiper:0';
        if(WIPER_PARTS[1].has(id))return 'wiper:1';
        // Authored side mirror optical glass uses the silver atlas swatch,
        // separated from connected surrounding trim/door/housing polygons.
        if(Math.abs(c.x)>.79&&c.y>.94&&c.y<1.09&&c.z>-.49&&c.z<-.36&&u.x>.02&&u.x<.10&&u.y>.65&&u.y<.73)
          return 'mirror:'+(c.x<0?'left':'right');
        return 'body';
      });
      for(const [key,geo] of parts){
        if(key.startsWith('mirror:')){
          const mat=new T.MeshStandardMaterial({color:0x151719,metalness:.78,roughness:.27,side:T.DoubleSide});
          mirrors.set(key.slice(7),keep(body,geo,mat,'M2 optical glass / '+key.slice(7)));
        }else if(key.startsWith('wiper:')){
          const i=Number(key.slice(6)),mat=new T.MeshStandardMaterial({color:0x111315,metalness:.13,roughness:.86});
          wiperMeshes[i].push(keep(body,geo,mat,'M2 actual wiper geometry '+i));
        }else keep(body,geo,m,'M2 original coloured details');
      }
      g.dispose();continue;
    }
    if(/Badge_Geo/i.test(name)){
      const data=componentData(g),steerIds=new Set([...data.parts.values()].filter(actualSteering).map(c=>c.first));
      const parts=split(g,i=>steerIds.has(data.labels[i])?'steer':'body');
      for(const [key,geo] of parts){const obj=keep(body,geo,m,'M2 original badges '+key);if(key==='steer')steering.push(obj);}
      g.dispose();continue;
    }
    if(/Light_Geo/i.test(name)){
      const flags=m2SignalTriangles(g),marks={front:[],rear:[]};
      const parts=split(g,(i,c)=>{const region=c.z<-1.65?'front':c.z>1.65?'rear':'body';if(marks[region])marks[region].push(flags[i]?(c.x<0?1:2):0);return region;});
      for(const [key,geo] of parts){
        if(key==='body'){keep(body,geo,m,'M2 light details');continue;}
        const mat=m.clone();mat.emissiveMap=m.map;mat.emissive=new T.Color(key==='front'?0xe8f1ff:0xff1509);mat.emissiveIntensity=key==='front'?1.3:.48;
        if(key==='rear')brakeMaterials.push(mat);const lens=keep(body,geo,mat,'M2 actual '+key+' lamps');
        const signal=wireSignalLens(lens,marks[key]);if(signal)signalTargets.push(signal);
      }
      g.dispose();continue;
    }
    if(/InteriorTilling/i.test(name)){keep(body,g,surfaces.tuneSurface(m,'fabric','cabin'),'M2 seat fabric');continue;}
    keep(body,g,m,'M2 '+name);
  }
  if(!rimGeometry||dialTris<40||mirrors.size!==3||actualWindows.size!==6||wiperMeshes.some(g=>!g.length))throw Error('Incomplete M2 cabin: actual pane, rim, gauges, wipers or mirrors not found');
  const frame=steeringFrameFromRim(rimGeometry),steeringPivot=new T.Group();steeringPivot.name='M2 physical steering column';steeringPivot.position.copy(frame.center);body.add(steeringPivot);
  for(const mesh of steering){mesh.geometry.translate(-frame.center.x,-frame.center.y,-frame.center.z);mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();steeringPivot.add(mesh);}
  const paddleRig=bindShiftPaddles(steeringPivot,frame,'m2');
  const wheels=corners.map((name,i)=>{
    const pivot=v(...wheelCentres[i]),steerPivot=new T.Group(),spinPivot=new T.Group();
    steerPivot.name='M2 wheel steer '+name;steerPivot.position.copy(pivot);spinPivot.name='M2 wheel spin '+name;steerPivot.add(spinPivot);body.add(steerPivot);
    if(!wheelBatches[i].size||!caliperBatches[i].size)throw Error('Incomplete M2 wheel '+name);
    mergeBatch(wheelBatches[i],spinPivot,pivot,'M2 wheel '+name);
    mergeBatch(caliperBatches[i],steerPivot,pivot,'M2 brake '+name);
    return {name,steerPivot,spinPivot,baseY:pivot.y,spinAxis:spinAxes[i],spinAngle:0};
  });
  const front=actualWindows.get('front'),box=angularPlane(front.geometry,sweepUp,sweepRight),size=box.getSize(new T.Vector2());
  // Projected native M2 rubber blade segments at park (metres). Their
  // unequal lengths, arm centres and tilt differ from the E60 defaults.
  // Preserve the actual animated stroke delta, but use the native parked
  // blade angles in the shared exterior water/snow arrival field.
  const nativeBlade=[{arm:.389,half:.263,tilt:-.126,start:.103},{arm:.468,half:.217,tilt:.048,start:.266}];
  const sweeps=WIPER_MOUNTS.map((mount,i)=>({x:mount.dot(sweepRight)-box.min.x,y:mount.dot(sweepUp)-box.min.y,...WIPER_DIALS[i],...nativeBlade[i],end:nativeBlade[i].start+WIPER_DIALS[i].end-WIPER_DIALS[i].start}));
  surfaces.tuneGlass(front,{right:sweepRight.toArray(),up:sweepUp.toArray(),width:size.x,height:size.y,sweeps});
  for(const [id,mesh] of actualWindows){
    if(id==='front')continue;
    const rear=id==='rear'||id.startsWith('quarter'),right=id==='rear'?v(1,0,0):v(0,0,1),up=id==='rear'?v(0,.398,-.917).normalize():v(0,1,0);
    const dims=angularPlane(mesh.geometry,up,right).getSize(new T.Vector2());
    surfaces.tuneSideGlass(mesh,{rear,right:right.toArray(),up:up.toArray(),width:dims.x,height:dims.y,seed:['left','right','rear','quarterL','quarterR'].indexOf(id)+61});
  }
  const mirrorSurfaces=mirrorDescriptors(mirrors),instruments=createM2Instruments(body),wipers=createM2Wipers(body,wiperMeshes,surfaces);
  // Source scene was never mounted to the live vehicle. Its textures and
  // materials are shared with baked parts, but unused original CPU buffers
  // may be freed once all subsets and batches are finished.
  const sourceGeos=new Set(sources.map(o=>o.geometry));for(const g of sourceGeos)g.dispose();rig.remove(model);
  const cabinLamps=createCabinLamps(body,signalTargets),disposeCabinLamps=cabinLamps.dispose;
  cabinLamps.dispose=()=>{disposeCabinLamps();controlMask?.dispose();};
  const cabinWindows=bindCabinWindows(body,[actualWindows.get('left'),actualWindows.get('right')]);
  return {wheels,cabinLamps,cabinWindows,steeringFrame:frame,steeringPivot,paddleRig,mirrorSurfaces,instruments,wipers,brakeMaterials,
    modelStats:{sourceMeshes:sources.length,sourceTriangles:sourceTris,keptTriangles:keptTris,dialTris}};
}
async function loadArms(body,frame,loader){return loadDriverArms(body,frame,loader);}
export async function createM2Car(scene,{loader=new GLTFLoader(),downloads=null,deferHands=false}={}){
  if(downloads)loader=downloads.wrap(loader);
  const car=new T.Group(),body=new T.Group();car.name='BMW M2 Competition';car.rotation.order=body.rotation.order='YXZ';car.add(body);
  const streetLights=scene.children.filter(l=>l.isPointLight&&l.name==='Roadside light pool');
  const surfaces=createCabinSurfaceKit(streetLights,{environment:scene.environment,environmentIntensity:scene.environmentIntensity});
  try{
    const {scene:model}=await loader.loadAsync(M2_MODEL),visuals=adaptM2Model(model,body,surfaces);
    const arms=deferHands?deferredDriverArms(()=>loadArms(body,visuals.steeringFrame,loader)):await loadArms(body,visuals.steeringFrame,loader);
    const driverBody=createDriverBody(body,model,visuals.steeringFrame,{vehicle:'m2'});
    const camera=new T.PerspectiveCamera(74,(globalThis.innerWidth??1600)/Math.max(1,globalThis.innerHeight??900),.025,260);
    camera.position.copy(M2_DRIVER_EYE);
    const optics=createHeadlightRig(body,{mounts:[[-.66,.657+SHIFT_Y,-1.898+SHIFT_Z],[.66,.657+SHIFT_Y,-1.898+SHIFT_Z]],color:0xf5f9ff,lowPower:228,highPower:335,lowPitch:.025});
    const bounce=createCabinWindowReturn(body,{streetLights,headlights:optics.lights,driverWindow:true,
      front:[-.06,1.07,-.69+SHIFT_Z],sideX:.80,sideY:1.02,sideZ:-.30+SHIFT_Z,reach:1.58,apertureProfile:'m2'});
    const updateBounce=(dt)=>{bounce.update();visuals.cabinLamps.applyDome(bounce.light,[0,1.295,-.12],dt);};
    const cabinSurfaces={updateBounce,setGlassFrost:surfaces.setGlassFrost,setWinterState:surfaces.setWinterState,get winterWetness(){return surfaces.winterWetness;},get maps(){return surfaces.maps;},get framebuffer(){return surfaces.framebuffer;},setQuality(profile,external=false){surfaces.setQuality(profile,external);},dispose(){surfaces.dispose();bounce.dispose();}};
    scene.add(car,camera);
    if(typeof window!=='undefined'&&arms)window.nightDriveArms=arms;
    const freshener=createAirFreshener(true);body.add(freshener);
    return {car,body,camera,arms,driverBody,lights:optics.lights,optics,cabinSurfaces,freshener,
      driverEye:M2_DRIVER_EYE,arcadeDriverEye:M2_ARCADE_DRIVER_EYE,seatLimits:M2_SEAT_LIMITS,...visuals};
  }catch(error){surfaces.dispose();car.traverse(o=>{if(o.isMesh)o.geometry?.dispose();});throw new Error('BMW M2: '+(error?.message??String(error)),{cause:error});}
}
