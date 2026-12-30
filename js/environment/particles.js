import * as T from 'three';
import {attribute,screenUV,viewportDepthTexture,linearDepth,cameraNear,cameraFar,smoothstep} from 'three/tsl';
import {Fn,uniform,vec2,vec3,vec4,float,sin,fract,dot,uv,mix,varyingProperty,modelViewMatrix,cameraProjectionMatrix,cameraViewMatrix,positionGeometry} from 'three/tsl';
import {streetFixtureDistribution} from './road-lighting.js';
import {randomSeed,saturate} from './noise.js';

// Physical-size, velocity-oriented triangles (hardware WebGPU points are only
// one pixel). Ported from WHITE SILENCE PolarWeather particleMap/place/upload.
function grain(powder,variant='crystal') {
  const w=24,h=32,data=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const u=(x+.5)/w*2-1,v=(y+.5)/h*2-1;
    const j=(x+y*w)*4;data[j]=data[j+1]=data[j+2]=255;
    if(powder&&variant==='spindrift'){
      // An elongated, porous streamer. The centreline bends and the loose
      // grains taper away at BOTH ends, not a solid white brushstroke.
      const q=u-.16*Math.sin(5.2*v)-.09*Math.sin(11*v+.7),r=q/.70;
      const ends=saturate(1-v*v),body=saturate(1-r*r);
      const ridges=.72+.28*Math.sin(11*q+5*v)*Math.cos(5*q-8*v);
      data[j+3]=255*ends*ends*body*body*ridges*.82;
    }else if(powder){
      const shape=saturate(1-u*u-v*v),grain=.75+.25*Math.sin(u*11+v*5)*Math.cos(v*9-u*4);
      data[j+3]=255*saturate(shape*1.1)**1.68*grain*.59;
    }else{
      // Shutter-integrated crystal: narrow centre, feathered sides and two
      // rounded ends. Stretching a hard spherical sprite made bright petals.
      const end=saturate((1-Math.abs(v))/.43),wing=saturate(1-u*u);
      const sigma=.34+.18*end;
      const profile=Math.exp(-.5*u*u/(sigma*sigma))*wing*wing;
      const compact=Math.exp(-2.2*(u*u+v*v))*saturate((1-u*u-v*v)/.55);
      if(variant==='aggregate'){
        // Several out-of-focus crystals in a clump, including a dense
        // centre, a secondary lobe and a feathered perimeter. Avoid star
        // decals and preserve the base grain's mip chain at distance.
        const top=Math.exp(-2.8*((u+.14)**2+(v-.28)**2));
        const side=Math.exp(-6.3*((u-.35)**2+(v+.23)**2));
        const band=saturate(1-u*u)*saturate((1-v*v)/.55);
        data[j+3]=255*saturate((.54*top+.44*compact+.22*side)*band);
      }else data[j+3]=255*(variant==='fine'?.96:.90)*profile*end*end*(3-2*end);
    }
  }
  const t=new T.DataTexture(data,w,h);t.magFilter=T.LinearFilter;t.minFilter=T.LinearMipmapLinearFilter;
  t.generateMipmaps=true;t.needsUpdate=true;return t;
}
// Small, wind-carried ice between the nearby aggregates and the next lamp.
// The static seeds are uploaded once. Wrap the *world* displacement on the
// CPU in double precision, including at a floating-origin change. Project
// the velocity of each crystal in the vertex shader, so that looking around
// and drifting change the direction of the streaks without advancing time.
// The GPU field is the unresolved suspended ice layer, not a second set of
// hero snowfall streaks. Keep its fill count constant at all speeds (no
// births/deaths from throttle), and distribute less energy as exposure grows.
// Real long oblique filaments are already rendered by the bounded CPU pools.
export function crystalFieldOptics(speedMps,shutterEnabled=true,pixelSlope=0,referenceOptics=false){
  const speed=Number.isFinite(speedMps)?Math.abs(speedMps):0;
  const q=saturate((speed-4)/36),flow=q*q*(3-2*q);
  if(!referenceOptics)return {shutter:shutterEnabled?.008-.002*flow:0,
    widthSlope:Math.max(.0012,Number.isFinite(pixelSlope)?pixelSlope*.86:0),
    opacity:.49-.18*(shutterEnabled?flow:0),fill:.62};
  return {shutter:shutterEnabled?.008+.019*flow:0,
    // Full raster footprint > one pixel, feathered below. A <one-pixel
    // line skips between raster centres and looks like dotted digital rain.
    widthSlope:Math.max(.0015,Number.isFinite(pixelSlope)?pixelSlope*1.52:0),
    opacity:.52+.13*(shutterEnabled?flow:0),fill:.90};
}
export function createCrystalField(scene,lamps,referenceOptics=false){
  // Same GPU seeds, tighter active volume at V3: winter crystals are
  // concentrated around the actual driven corridor rather than dispersed
  // uniformly through a 34m square (most were unlit behind trees).
  const capacity=30720,span=referenceOptics?22:34,height=referenceOptics?4.8:7,random=randomSeed(7127);
  const seeds=Float32Array.from({length:capacity*4},random);
  const plane=new T.PlaneGeometry(),geometry=new T.InstancedBufferGeometry();
  geometry.setIndex(plane.index);
  for(const key of ['position','uv'])geometry.setAttribute(key,plane.attributes[key]);
  geometry.setAttribute('iceSeed',new T.InstancedBufferAttribute(seeds,4));
  const material=new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false,fog:false});
  const mesh=new T.Mesh(geometry,material);
  mesh.name='Airborne snow / suspended ice';mesh.frustumCulled=false;mesh.renderOrder=-2;
  const phase=uniform(new T.Vector3()),motion=uniform(new T.Vector4()),heading=uniform(new T.Vector2());
  const sky=uniform(new T.Color()),optics=uniform(new T.Vector2());
  const projectors=Array.from({length:2},()=>({origin:uniform(new T.Vector3()),axis:uniform(new T.Vector3(0,0,-1)),up:uniform(new T.Vector3(0,1,0)),power:uniform(new T.Color()),shape:uniform(new T.Vector4(.84,.94,65**2,1)),dipped:uniform(0)}));
  const lights=lamps.map(l=>({position:uniform(new T.Vector3()),power:uniform(new T.Color()),axis:uniform(new T.Vector2(0,1)),directional:!!l.userData.roadAxis,modern:!!l.userData.streetOpticsV3}));
  const tint=varyingProperty('vec4');
  material.vertexNode=Fn(()=>{
    const seed=attribute('iceSeed','vec4'),mass=seed.w;
    const fall=mass.mul(.6).add(.45);
    const p=fract(seed.xyz.add(vec3(phase.x,phase.y.mul(fall),phase.z))).sub(vec3(.5,0,.5)).mul(vec3(span,height,span)).toVar();
    const point=modelViewMatrix.mul(vec4(p,1)).xyz.toVar(),depth=point.z.negate().max(.15);
    const distance2=dot(p.xz,p.xz);
    // The unresolved field can pass near the *side* of the car, but not
    // through the actual cabin. A conservative envelope protects both BMWs;
    // the old spherical exclusion deleted virtually all nearby side filaments.
    const alongCar=dot(heading,p.xz),acrossCar=dot(vec2(heading.y,heading.x.negate()),p.xz);
    const bodyClearance=alongCar.abs().sub(2.55).max(acrossCar.abs().sub(1.05)).max(p.y.sub(1.62));
    const fade=(referenceOptics?smoothstep(.04,.44,bodyClearance):smoothstep(6.6,15,distance2)).mul(smoothstep(0,.6,p.y)).mul(smoothstep(height-.9,height,p.y).oneMinus())
      .mul(smoothstep(referenceOptics?72:144,referenceOptics?119:289,distance2).oneMinus());
    // Same physical beam pose and downward reflector as the resolved CPU
    // flakes. The suspended micro-field uses a cheap geometric dipped cutoff
    // instead of sampling another texture per vertex; near CPU flakes sample
    // the real projector cookie. The residual broad return is diffuse snow,
    // not a constant lamp-coloured sphere around the car or the pole.
    const forward=dot(heading,p.xz).div(distance2.max(.01).sqrt());
    const front=smoothstep(.35,.95,forward).mul(.85).add(.15);
    const diffuse=front.mul(smoothstep(1,7,p.y).oneMinus()).mul(referenceOptics?.22:.10);
    const light=sky.toVar();
    for(const source of projectors){
      const d=p.sub(source.origin),d2=dot(d,d),along=dot(d,source.axis);
      const cone=smoothstep(source.shape.x,source.shape.y,along.div(d2.max(.001).sqrt()));
      const reach=smoothstep(source.shape.z.mul(.64),source.shape.z,d2).oneMinus();
      const elevation=dot(d,source.up).div(along.max(.01).mul(source.shape.w).mul(2));
      const cutoff=mix(1,smoothstep(.008,.060,elevation).oneMinus(),source.dipped);
      const direct=cone.mul(reach).mul(cutoff).div(d2.mul(.00285).add(1));
      light.addAssign(source.power.mul(direct.add(diffuse)));
    }
    for(const lamp of lights){
      const d=p.sub(lamp.position),radial=smoothstep(0,440,dot(d,d)).oneMinus().pow(2);
      const angular=lamp.directional?streetFixtureDistribution(d,lamp.axis,lamp.modern):1;
      light.addAssign(lamp.power.mul(radial).mul(angular));
    }
    // Irregular, mass-dependent flutter is the local velocity derivative
    // of the wind, not an arbitrary screen-space line angle. It is smallest
    // for heavy clusters and does not change the world-space seed count.
    const eddy=sin(seed.x.mul(41.8).add(phase.y.mul(7.7))).mul(float(1).sub(mass).mul(1.7));
    const eddy2=sin(seed.z.mul(37.1).add(phase.y.mul(5.2))).mul(float(1).sub(mass).mul(1.1));
    const v=cameraViewMatrix.mul(vec4(motion.x.sub(motion.z.mul(p.z)).add(referenceOptics?eddy:0),fall.negate().add(referenceOptics?eddy2.mul(.4):0),motion.y.add(motion.z.mul(p.x)).add(referenceOptics?eddy2:0),0)).xyz;
    const projected=v.xy.add(point.xy.mul(v.z.div(depth)));
    const speed=projected.length(),axis=projected.div(speed.max(.001));
    // Fine suspended crystals remain compact in the central sightline;
    // only oblique paths become longer. Existing near CPU flakes retain
    // their large soft silhouettes and longer side-window streaks.
    const angle2=dot(point.xy,point.xy).div(depth.mul(depth));
    const oblique=smoothstep(referenceOptics?.025:.15,referenceOptics?.64:.80,angle2);
    // Resolve many slender, low-contrast filaments rather than a few
    // warm opaque rods. Near axis, the same shutter yields compact grains.
    const minWidth=depth.mul(optics.x).mul(referenceOptics?mass.mul(.61).add(.84):1);
    const width=mass.mul(referenceOptics?.006:.012).add(referenceOptics?.004:.005).max(minWidth).min(depth.mul(referenceOptics?.0058:.0045));
    // Varied orientation, mass, crystal shape and temporal exposure creates
    // thousands of distinct filaments/points instead of equal-length lines.
    const filament=referenceOptics?seed.y.mul(.82).add(.31):1;
    const streak=speed.mul(motion.w).mul(mass.mul(.72).add(.28)).mul(filament)
      .min(depth.mul(oblique.mul(referenceOptics?.19:.105).add(referenceOptics?.019:.009)).mul(filament));
    const shift=axis.mul(positionGeometry.y.mul(width.add(streak))).add(vec2(axis.y,axis.x.negate()).mul(positionGeometry.x.mul(width)));
    const energy=width.div(width.add(streak.mul(.88))).pow(referenceOptics?.26:.70);
    tint.assign(vec4((referenceOptics?light.div(light.mul(.65).add(1)):light).mul(mass.mul(.84).add(.31)),fade.mul(energy).mul(optics.y)));
    return cameraProjectionMatrix.mul(vec4(point.xy.add(shift),point.z,1));
  })();
  const edge=uv().mul(2).sub(1).abs();
  const shape=referenceOptics?
    // Smooth integrated shutter profile, feathered across width and tapered
    // separately along the two ends. Width now covers contiguous raster
    // samples at 720p and low internal render resolutions.
    smoothstep(0,1,edge.x).oneMinus().mul(smoothstep(.44,1,edge.y).oneMinus()):
    smoothstep(.03,1,edge.x.mul(edge.x).add(edge.y.pow(4))).oneMinus();
  material.colorNode=vec4(tint.rgb,tint.a.mul(shape));
  scene.add(mesh);
  return {mesh,
    update(x,y,z,t,dx,dz,wx,wz,s,sy,cy,beams,ambient,density,fill,shutter,pixelSlope){
      const visual=crystalFieldOptics(Math.hypot(s.vx||0,s.vz||0),shutter,pixelSlope,referenceOptics);
      geometry.instanceCount=Math.floor(capacity*density*fill*visual.fill);
      mesh.visible=geometry.instanceCount>0;if(!mesh.visible)return;
      mesh.position.set(x,y,z);
      phase.value.set(((dx-x)%span)/span,-t/height,((dz-z)%span)/span);
      heading.value.set(-sy,-cy);
      motion.value.set(wx-(s.vx||0),wz-(s.vz||0),s.omega||0,visual.shutter);
      optics.value.set(visual.widthSlope,visual.opacity);
      sky.value.fromArray(ambient).multiplyScalar(referenceOptics?13.5:5);
      for(let i=0;i<projectors.length;i++){
        const b=beams[i],source=projectors[i];
        if(!b){source.power.value.setRGB(0,0,0);continue;}
        source.power.value.copy(b.colour).multiplyScalar((referenceOptics?.38:.51)*b.gain);
        source.origin.value.copy(b.origin).sub(mesh.position);
        source.axis.value.copy(b.axis);source.up.value.copy(b.up);
        source.shape.value.set(b.outer,b.inner,b.reach*b.reach,b.tanAngle);
        source.dipped.value=b.cookieMode===1?1:0;
      }
      for(let i=0;i<lights.length;i++){
        const lamp=lamps[i],slot=lights[i];
        slot.position.value.copy(lamp.position).sub(mesh.position);
        slot.power.value.copy(lamp.color).multiplyScalar(lamp.visible?lamp.intensity/(referenceOptics?435:365):0);
        if(slot.directional)slot.axis.value.copy(lamp.userData.roadAxis);
      }
    },
    dispose(){mesh.removeFromParent();geometry.dispose();material.dispose();}
  };
}
// Register only the bounded pools that participate in the beauty pass. One
// copied opaque depth texture is shared across transparent particles; never
// sample the depth attachment currently being written. Eco/direct, MSAA,
// stencil, mirrors and depth-less hosts retain the normal geometry tests.
const poolScenes=new WeakMap(),poolBindings=new WeakMap();
function installOpacity(entry,depth){
  const {mesh,base,range}=entry;
  if(entry.bound===depth)return;
  entry.bound=depth;
  const gap=depth?linearDepth(depth.r).sub(linearDepth()).mul(cameraFar.sub(cameraNear)):null;
  mesh.material.opacityNode=gap?base.mul(smoothstep(0,range,gap)):base;
  mesh.material.needsUpdate=true;
}
function disposeDepth(s){s.copy?.dispose();s.seed?.dispose();s.copy=s.seed=null;}
export function setParticleFrame(scene,target,rasterHeight){
  if(!scene?.userData)return;
  const s=poolScenes.get(scene);if(!s)return;
  scene.userData.snowRasterHeight=Number.isFinite(rasterHeight)?rasterHeight:0;
  const source=target?.depthTexture;
  const compatible=source?.isDepthTexture&&source.format===T.DepthFormat&&!target.stencilBuffer&&target.samples===0;
  const type=compatible?source.type:null;
  if(type===s.type)return;
  s.type=type;
  if(type!==null&&s.seed?.type!==type){
    disposeDepth(s);
    s.seed=new T.DepthTexture(1,1,type);
    s.seed.name='Snow / shared opaque depth copy';
    s.copy=viewportDepthTexture(screenUV,null,s.seed);
  }
  for(const entry of s.entries)installOpacity(entry,compatible?s.copy:null);
  scene.userData.snowSoftDepth=!!compatible;
}
export function createSkyScatter(scene){
  // Capture the static light rig once; re-read actual visibility, power and
  // colour every update. An unlit black scene has exactly zero snow radiance.
  const lights=scene.children.filter(o=>o.isHemisphereLight||o.isAmbientLight||o.isDirectionalLight),out=new Float32Array(3);
  return ()=>{
    const bg=scene.background?.isColor?scene.background:null;
    out[0]=(bg?.r??0)*.17;out[1]=(bg?.g??0)*.17;out[2]=(bg?.b??0)*.17;
    for(const l of lights){
      if(!l.visible||!(l.intensity>0))continue;
      const p=l.intensity*(l.isDirectionalLight?.17:.21),g=l.groundColor,c=l.color;
      out[0]+=p*(g?(c.r+g.r)*.5:c.r);out[1]+=p*(g?(c.g+g.g)*.5:c.g);out[2]+=p*(g?(c.b+g.b)*.5:c.b);
    }
    return out;
  };
}
export function particlePool(cap,powder=false,variant='crystal',scene=null) {
  const mesh=new T.InstancedMesh(new T.PlaneGeometry(),new T.MeshBasicNodeMaterial({
    map:grain(powder,variant),transparent:true,opacity:powder?.48:.84,depthWrite:false,alphaTest:.006,
    // Radiance and range fade are already evaluated per particle. Avoid
    // integrating the distant volume a second time on transparent quads.
    side:T.FrontSide,fog:false}),cap);
  mesh.name=powder?'Tyre powder':'Airborne snow';mesh.renderOrder=-1;mesh.count=0;mesh.frustumCulled=false;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(cap*3),3).setUsage(T.DynamicDrawUsage);
  const a=new T.InstancedBufferAttribute(new Float32Array(cap),1).setUsage(T.DynamicDrawUsage);
  mesh.geometry.setAttribute('particleOpacity',a);
  const base=attribute('particleOpacity','float').mul(mesh.material.opacity);mesh.material.opacityNode=base;
  if(scene){
    let state=poolScenes.get(scene);if(!state){state={entries:new Set(),copy:null,seed:null,type:null};poolScenes.set(scene,state);}
    const entry={mesh,base,range:powder?.22:.055,bound:null};state.entries.add(entry);poolBindings.set(mesh,{scene,state,entry});
    if(state.type!==null)installOpacity(entry,state.copy);
  }
  return mesh;
}
// Local projective velocity, including the radial expansion of forward
// travel in an off-axis side window. Camera-forward travel now stretches
// the flakes horizontally in the side glass, even with no lateral wind.
// Keep geometry as true world-space billboards, not screen-fixed sprites.
export function putBillboard(mesh,i,cam,x,y,z,w,h,dx,dy,dz,r,g,b,opacity=1,shutter=0,peripheralExposure=0,lineExposure=0,minLineWidth=0,lineTime=0) {
  // Keep authored particle physics in Float64 but upload local centres.
  if(i===0)mesh.position.z=mesh.parent?.userData?.ndDrawSpace?.originZ??0;
  const m=mesh.instanceMatrix.array,colors=mesh.instanceColor.array,j=i*16,k=i*3;
  let sx=cam[0]*dx+cam[1]*dy+cam[2]*dz,sy=cam[4]*dx+cam[5]*dy+cam[6]*dz;
  if(shutter>0){
    const px=x-cam[12],py=y-cam[13],pz=z-cam[14];
    const zView=-(cam[8]*px+cam[9]*py+cam[10]*pz);
    if(zView>.12){
      const vx=cam[0]*px+cam[1]*py+cam[2]*pz,vy=cam[4]*px+cam[5]*py+cam[6]*pz;
      const vz=cam[8]*dx+cam[9]*dy+cam[10]*dz;
      const inv=1/Math.max(.35,zView);
      sx+=vx*inv*vz;sy+=vy*inv*vz;
      const projected=Math.sqrt(sx*sx+sy*sy);
      // Fixed photographic shutter, bounded near streaks. The center of a
      // stationary flake is not displaced by camera speed.
      // At the reference 74-degree cockpit FOV, limit the apparent
      // streak to ~6 px per 1080p picture height. Depth is in metres;
      // nearby air no longer becomes huge one-metre rods at motorway speeds.
      // A large crystal rushing past a side window spans more of the
      // image than one near the road's vanishing point. Preserve the old
      // short-trace limit for stationary views, fine snow and generic hosts.
      const baseCap=Math.min(.23,zView*.0083);
      const angle2=(vx*vx+vy*vy)*inv*inv;
      const q=peripheralExposure>0?saturate((angle2-.09)*1.12):0;
      const lobe=peripheralExposure*q*q*(3-2*q);
      // The oblique near window sees a much longer shutter trace than
      // the head-on road. Reserve the second lobe for steep perspective:
      // no central extension or camera-space streak sprites.
      const oblique=saturate((angle2-.35)*.85);
      const ordinaryCap=Math.min(zView*.095,baseCap+lobe*Math.min(.90,zView*(.073+.115*oblique)));
      // A thin crystal is exposed along its own projective motion ray, not
      // stretched across a screen-space radial mask. At motorway speed the
      // oblique window has much longer filaments; the forward road remains
      // a short, depth-bounded exposure. Zero at rest/reduced motion.
      const lineAngle=saturate((angle2-.07)/.48),line=lineExposure*lineAngle*lineAngle*(3-2*lineAngle);
      const cap=line>0?Math.max(ordinaryCap,Math.min(1.7,zView*(.0083+.28*line))):ordinaryCap;
      const lineShape=saturate(line*2.0);
      if(lineShape>0)w=Math.max(minLineWidth,w*(1-.46*lineShape));
      const shape=.77+.23*saturate(w/.030);
      const swept=Math.min(cap,projected*(shutter+lineTime*lineAngle))*shape;
      // Preserve the collected energy as the existing bright trace becomes
      // longer, instead of making a bright opaque rod across the side glass.
      if(swept>baseCap*shape)opacity*=Math.pow((h+baseCap*shape)/(h+swept),(.78-.36*lineShape));
      // A longer trace distributes the same crystal over more image area.
      // Keep large peripheral flakes readable without full-opacity white rods.
      opacity*=1+.10*lineShape;opacity/=Math.sqrt(1+(.22-.14*lineShape)*swept/Math.max(.012,h));h+=swept;
    }
  }
  const norm=Math.sqrt(sx*sx+sy*sy);
  if(norm>.0001){sx/=norm;sy/=norm;}else{sx=0;sy=1;}
  const ax=sy*w,ay=-sx*w,bx=sx*h,by=sy*h;
  m[j]=cam[0]*ax+cam[4]*ay;m[j+1]=cam[1]*ax+cam[5]*ay;m[j+2]=cam[2]*ax+cam[6]*ay;m[j+3]=0;
  m[j+4]=cam[0]*bx+cam[4]*by;m[j+5]=cam[1]*bx+cam[5]*by;m[j+6]=cam[2]*bx+cam[6]*by;m[j+7]=0;
  m[j+8]=cam[8];m[j+9]=cam[9];m[j+10]=cam[10];m[j+11]=0;
  m[j+12]=x;m[j+13]=y;m[j+14]=z-mesh.position.z;m[j+15]=1;
  colors[k]=r;colors[k+1]=g;colors[k+2]=b;mesh.geometry.attributes.particleOpacity.array[i]=opacity;
}
export function flush(mesh,n) {
  mesh.count=n;mesh.visible=n>0;
  for(const a of [mesh.instanceMatrix,mesh.instanceColor,mesh.geometry.attributes.particleOpacity]){
    a.clearUpdateRanges();if(n){a.addUpdateRange(0,n*a.itemSize);a.needsUpdate=true;}
  }
}
export function releasePool(p){
  const reg=poolBindings.get(p);
  if(reg){reg.state.entries.delete(reg.entry);poolBindings.delete(p);if(!reg.state.entries.size){disposeDepth(reg.state);poolScenes.delete(reg.scene);delete reg.scene.userData.snowSoftDepth;delete reg.scene.userData.snowRasterHeight;}}
  p.material.map.dispose();p.material.dispose();p.geometry.dispose();p.dispose();
}
