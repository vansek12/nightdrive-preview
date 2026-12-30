import {Matrix4,Vector4} from 'three';
import {
  Fn, If, abs, clamp, dot, emissive, float, fract, length, max, min, mrt, output,
  rtt, screenUV, smoothstep, sqrt, velocity, textureSize, uniform, uv, vec2, vec3, vec4
} from 'three/tsl';

// Camera-space only. No car, controls, storage, scene data, or asset paths.
export const cameraDefaults = Object.freeze({
  bloom:true, motionBlur:true, filmGrain:false, vignette:true, dither:true,
  colorGrade:true, edgeAA:true, lensEffects:false, smaa:false, adaptiveExposure:false, arcadeSpeed:false, reducedMotion:false
});
export function cameraPreferences(previous=cameraDefaults, changes={}) {
  const result={...previous};
  for(const key of Object.keys(cameraDefaults)){
    if(typeof changes?.[key]==='boolean') result[key]=changes[key];
  }
  return result;
}
export function speedBlurFactor(metresPerSecond,arcade=false) {
  const kph=Number.isFinite(metresPerSecond)?Math.abs(metresPerSecond)*3.6:0;
  // The same protected, depth-aware shutter reaches its existing strength
  // sooner in the arcade profiles; no additional render target or pass.
  const start=arcade===true?50:60,end=arcade===true?150:170;
  if(kph<=start+.000001)return 0;
  const x=Math.min(1,(kph-start)/(end-start));
  return x*x*(3-2*x);
}

// Emissive-only MRT: snow and the road can receive any headlight intensity,
// but a lit diffuse surface cannot become a glow source. No duplicate scene draw.
export function configureBeautyMRT(scenePass,glow=false,moving=false){
  if(!glow&&!moving)return {};
  const data={output};
  if(glow)data.emissive=vec4(emissive,output.a);
  // r188 native per-object + previous-camera vertex transforms, not a radial
  // approximation. B marks blended/animated film, A blends its coverage.
  if(moving)data.velocity=vec4(velocity,float(1).sub(output.a),output.a);
  const a=mrt(data);
  for(const name of ['emissive','velocity'])if(data[name])a.setBlendMode(name,a.getBlendMode('output')).setClearColor(name,0x000000,0);
  scenePass.setMRT(a);
  return {emission:glow?scenePass.getTextureNode('emissive'):null,flow:moving?scenePass.getTextureNode('velocity'):null};
}
export function configureEmission(scenePass){return configureBeautyMRT(scenePass,true,false).emission;}
const clampUV=p=>clamp(p,0,1);
function texel(t){return vec2(1).div(vec2(textureSize(t,0)));}
// AgX already maps scene-linear values to the display. A big additive toe
// close to the camera made near-black interior materials light up even when
// the actual light fell away. Keep only a small, monotonic near-field lift;
// exterior response, real zero and all neutral highlights stay unchanged.
const cabinToe=.00006, exteriorToe=.00035;
const luma=rgb=>dot(rgb,vec3(.2126,.7152,.0722));
const peak=rgb=>max(rgb.r,max(rgb.g,rgb.b));
function gradeHDR(rgb,emitted,sceneZ){
  const y=luma(rgb);
  const lift=smoothstep(1.6,4.0,sceneZ).mul(exteriorToe-cabinToe).add(cabinToe);
  const toe=float(1).add(lift.div(y.add(.0008)).mul(float(1).sub(smoothstep(.002,.016,y))));
  const cool=smoothstep(.002,.04,rgb.b.sub(rgb.r)).mul(float(1).sub(smoothstep(.05,.4,y))).mul(.16);
  const amber=smoothstep(.045,.25,emitted.r.sub(emitted.b)).mul(float(1).sub(smoothstep(1.4,4.2,sceneZ)));
  return rgb.mul(float(1).sub(cool)).add(vec3(y).mul(cool)).mul(amber.mul(.08).add(1)).mul(toe);
}
const smooth=(a,b,v)=>{const t=Math.min(1,Math.max(0,(v-a)/(b-a)));return t*t*(3-2*t);};
export function gradeNightRGB([r,g,b],emitter=[0,0,0],sceneZ=0){
  const y=.2126*r+.7152*g+.0722*b;
  const lift=cabinToe+(exteriorToe-cabinToe)*smooth(1.6,4.0,sceneZ);
  const toe=1+lift/(y+.0008)*(1-smooth(.002,.016,y));
  const cool=smooth(.002,.04,b-r)*(1-smooth(.05,.4,y))*.16;
  const amber=smooth(.045,.25,emitter[0]-emitter[2])*(1-smooth(1.4,4.2,sceneZ));
  return [r,g,b].map(c=>(c*(1-cool)+y*cool)*(1+.08*amber)*toe);
}
const perceptualLuma=rgb=>{const y=max(0,luma(rgb));return sqrt(y.div(y.add(1)));};

// Spatial FXAA 3.11-style coverage reconstruction: locate the nearest
// contrast step, find the endpoints of its staircase, then blend across
// the edge normal by a fraction of a texel. Five samples on flat pixels.
// No full-screen defocus, new targets, image history or jittered projection.
function edgeFilter(color,p,center,high,multisampled){
  const d=texel(color),m=perceptualLuma(center).toVar();
  const sample=(x,y)=>perceptualLuma(color.sample(clampUV(p.add(d.mul(vec2(x,y))))).rgb).toVar();
  const n=sample(0,-1),s=sample(0,1),w=sample(-1,0),e=sample(1,0);
  const hi=max(m,max(max(n,s),max(w,e))),lo=min(m,min(min(n,s),min(w,e))),range=hi.sub(lo).toVar();
  const result=center.toVar();
  If(range.greaterThan(max(.014,hi.mul(.085))),()=>{
    const nw=sample(-1,-1),ne=sample(1,-1),sw=sample(-1,1),se=sample(1,1);
    const edgeH=abs(nw.add(sw).sub(w.mul(2))).add(abs(n.add(s).sub(m.mul(2))).mul(2)).add(abs(ne.add(se).sub(e.mul(2))));
    const edgeV=abs(nw.add(ne).sub(n.mul(2))).add(abs(w.add(e).sub(m.mul(2))).mul(2)).add(abs(sw.add(se).sub(s.mul(2))));
    const horizontal=edgeH.greaterThanEqual(edgeV);
    const axis=horizontal.select(vec2(0,1),vec2(1,0)),tangent=horizontal.select(vec2(1,0),vec2(0,1)).mul(d);
    const sideNeg=horizontal.select(n,w),sidePos=horizontal.select(s,e);
    const gn=abs(sideNeg.sub(m)),gp=abs(sidePos.sub(m)),neg=gn.greaterThanEqual(gp);
    const normal=axis.mul(d).mul(neg.select(-1,1)),opposite=neg.select(sideNeg,sidePos);
    const threshold=max(gn,gp).mul(.25).max(.001),average=m.add(opposite).mul(.5).toVar();
    const edgePos=p.add(normal.mul(.5));
    const a=float(1).toVar(),b=float(1).toVar();
    const along=(at,sign)=>perceptualLuma(color.sample(clampUV(edgePos.add(tangent.mul(at.mul(sign))))).rgb).sub(average);
    const va=along(a,-1).toVar(),vb=along(b,1).toVar();
    // Search absolutely spaced endpoints (not repeated whole-frame taps).
    for(const distance of high?[2,3.5,6,12]:[2,4,9]){
      If(abs(va).lessThan(threshold),()=>{a.assign(distance);va.assign(along(a,-1));});
      If(abs(vb).lessThan(threshold),()=>{b.assign(distance);vb.assign(along(b,1));});
    }
    const closer=a.lessThan(b),end=closer.select(va,vb),dist=min(a,b);
    const crosses=end.greaterThanEqual(0).notEqual(m.greaterThanEqual(average));
    const edgeOffset=crosses.select(float(.5).sub(dist.div(a.add(b))).max(0),0);
    const nearby=n.add(s).add(w).add(e).mul(2).add(nw).add(ne).add(sw).add(se).div(12);
    const ratio=abs(nearby.sub(m)).div(range.max(.0001)).clamp(0,1);
    const shaped=ratio.mul(ratio).mul(float(3).sub(ratio.mul(2)));
    // Subpixel coverage preserves thin moving wires, needles and highlights;
    // keep the strength bounded so any ordinary one-pixel text stays legible.
    const detail=shaped.mul(shaped).mul(high?.78:.72);
    let offset=max(edgeOffset,detail).min(high?.56:.52);
    if(multisampled){
      // Raster coverage already interpolates silhouette pixels. Retain the
      // optical resolve for subpixel material/foliage details, but don't
      // soften a genuine partially covered native MSAA edge a second time.
      const coverage=m.sub(lo).div(range.max(.0001)).clamp(0,1);
      const partial=smoothstep(.07,.25,min(coverage,float(1).sub(coverage)));
      offset=offset.mul(float(1).sub(partial.mul(.8)));
    }
    result.assign(color.sample(clampUV(p.add(normal.mul(offset)))).rgb);
  });
  return result;
}
function quarter(node){
  return rtt(node,null,null,{depthBuffer:false,stencilBuffer:false,resolutionScale:.25});
}

// Downsample actual emissive HDR. The ordinary halo threshold excludes the
// readable E60 instrument markings; alpha carries the very bright practical
// light source mask for a separate, thin horizontal lens scatter.
function makeBloom(source,high){
  const step = texel(source),p=uv();
  const extract=rgb=>{
    const power=peak(rgb);
    const ordinary=smoothstep(1.60,3.1,power);
    const glare=smoothstep(4.0,8.0,power);
    const limited=rgb.mul(float(10).div(power.max(10)));
    return vec4(limited.mul(ordinary),glare);
  };
  // Integrate all sixteen source pixels *after* the nonlinear emission gate.
  // A one-pixel practical can move through all 16 phases of the quarter-res
  // grid without its lens streak vanishing every few frames. This costs
  // eleven extra quarter-res fetches, no full-resolution buffer or pass.
  let bright=vec4(0);
  for(const y of [-1.5,-.5,.5,1.5])for(const x of [-1.5,-.5,.5,1.5])
    bright=bright.add(extract(source.sample(clampUV(p.add(step.mul(vec2(x,y))))).rgb));
  const down=quarter(bright.mul(1/16));
  const q=texel(down),rad=high?1.95:1.75;
  let glow=down.sample(p).rgb.mul(.20);
  for(const [x,y] of [[-1,0],[1,0],[0,-1],[0,1]])
    glow=glow.add(down.sample(clampUV(p.add(q.mul(vec2(x*rad,y*rad))))).rgb.mul(.10));
  for(const [x,y] of [[-.85,-.85],[.85,-.85],[-.85,.85],[.85,.85]])
    glow=glow.add(down.sample(clampUV(p.add(q.mul(vec2(x*rad,y*rad))))).rgb.mul(.07));
  for(const [x,y] of [[-1,0],[1,0],[0,-1],[0,1]])
    glow=glow.add(down.sample(clampUV(p.add(q.mul(vec2(x*rad*2,y*rad*2))))).rgb.mul(.03));
  const blurred=quarter(vec4(glow,1));

  // The lens scatter is confined to real hot emitters. Compact and broad
  // tents overlap at every output size: a high-DPI framebuffer must not
  // split a point light into a row of separate dots.
  let short=vec3(0);
  for(let i=-5;i<=5;i++){
    const s=down.sample(clampUV(p.add(q.mul(vec2(i,0)))));
    const w=(6-Math.abs(i))/36;
    short=short.add(s.rgb.mul(smoothstep(.001,.038,s.a)).mul(w));
  }
  const compact=quarter(vec4(short,1));
  let broad=vec3(0);
  const spread=min(q.x.mul(5.5),.0135);
  for(let i=-7;i<=7;i++){
    const w=(8-Math.abs(i))/64;
    broad=broad.add(compact.sample(clampUV(p.add(vec2(spread.mul(i),0)))).rgb.mul(w));
  }
  const streak=quarter(vec4(broad,1));
  const line=streak.sample(screenUV).rgb;
  return {halo:blurred.sample(screenUV).rgb.mul(high?.23:.19),
    streak:line.mul(.81).add(vec3(luma(line)).mul(.19)).mul(high?.22:.17),
    targets:[down,blurred,compact,streak]};
}

// Reproject the current view-space point into the previous camera. The
// previous image is never sampled, so disocclusions cannot leave trails.
export class ShutterMotion {
  constructor(){
    this.previous=new Matrix4();
    this.world=new Matrix4();
    this.projection=new Matrix4();
    this.clipZ=new Vector4();
    this.interval=0;
    this.last=null;
  }
  update(camera,now,speed){
    camera.updateMatrixWorld();
    const dt=now-this.last, m=camera.matrixWorld.elements, last=this.world.elements, p=camera.projectionMatrix.elements;
    const epoch=camera.userData?.ndOriginEpoch??0;
    const travel=Math.hypot(m[12]-last[12],m[13]-last[13],m[14]-last[14]);
    // Transform discontinuities in the same Camera instance (e.g. cockpit to
    // chase, respawn, head snap or zoom) must not produce a full-frame flash.
    const basisDot=i=>m[i]*last[i]+m[i+1]*last[i+1]+m[i+2]*last[i+2];
    const continuous=this.camera===camera&&this.epoch===epoch&&basisDot(0)>.94&&basisDot(8)>.94
      &&Math.abs(p[0]-this.p0)<Math.abs(p[0])*.065&&Math.abs(p[5]-this.p5)<Math.abs(p[5])*.065
      &&this.near===camera.near&&this.far===camera.far&&this.coord===camera.coordinateSystem&&this.reverse===camera.reversedDepth;
    this.interval=continuous&&this.last!==null&&dt>0&&dt<100&&Math.abs(speed)>.25
      &&travel<1+Math.abs(speed)*dt*.002?Math.min(2,20/dt):0;
    this.projection.multiplyMatrices(this.previous,camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    // Reconstruct homogeneous clip Z/W from the same metric depth used for
    // bilateral gating. Reading projection coefficients handles GL [-1,1],
    // GPU [0,1], reversed depth and off-axis projections without guessing.
    this.clipZ.set(-p[10],p[14],-p[11],p[15]);
    this.previous.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    this.world.copy(camera.matrixWorld);this.p0=p[0];this.p5=p[5];this.near=camera.near;this.far=camera.far;
    this.coord=camera.coordinateSystem;this.reverse=camera.reversedDepth;this.epoch=epoch;this.last=now;this.camera=camera;
  }
}

export class CinemaCamera {
  constructor(color,sceneZ,emission,profile,depth=null,zAt=null,flowField=null,multisampled=false){
    const high=profile==='high';
    this.sceneZ=sceneZ;
    this.motion=new ShutterMotion();
    this.hasMotionField=!!flowField;
    this.shutterMode=depth&&profile!=='eco'?(flowField?'objects':zAt?'camera':'off'):'off';
    const prevClipFromNow=uniform(this.motion.projection),clipZW=uniform(this.motion.clipZ);
    this.shutter=uniform(0);

    this.blur=uniform(0);this.grain=uniform(0);this.corner=uniform(0);this.phase=uniform(0);
    this.grade=uniform(0);this.edgeAA=uniform(0);this.lens=uniform(0);this.high=high;
    const bloom=emission?makeBloom(emission,high):null;
    this.targets=bloom?.targets??[];
    this.bloomNode=bloom?.halo??vec3(0);
    this.streakNode=bloom?.streak.mul(smoothstep(1.1,4.0,sceneZ))??vec3(0);
    this.emitted=emission?emission.sample(screenUV).rgb:vec3(0);
    const center=screenUV.sub(vec2(.5,.5)), dist=length(center);
    this.beauty=Fn(()=>{
      const raw=color.sample(screenUV).rgb, sample=raw.toVar();
      If(this.edgeAA.greaterThan(.5),()=>{sample.assign(edgeFilter(color,screenUV,raw,high,multisampled));});
      const value=sample.toVar();
      // Same-frame exposure: never sample a previous colour buffer. On GPU
      // High prefer real per-object velocities; otherwise reuse beauty depth
      // and the previous optical pose. No duplicate scene draw, MRT or RTT.
      if(this.shutterMode!=='off')If(this.shutter.greaterThan(0).and(sceneZ.greaterThan(2.15)),()=>{
        const size=vec2(textureSize(color,0));
        let travel,trust;
        if(flowField){
          const f=flowField.sample(screenUV).toVar();
          travel=f.xy.mul(vec2(-.5,.5)); // previous - current, top-origin UV
          trust=float(1).sub(smoothstep(.018,.14,f.b));
        }else{
          const z=clipZW.x.mul(sceneZ).add(clipZW.y),w=clipZW.z.mul(sceneZ).add(clipZW.w);
          const ndc=screenUV.mul(vec2(2,-2)).add(vec2(-1,1));
          const prev=prevClipFromNow.mul(vec4(ndc.mul(w),z,w)).toVar();
          // Divide only for positions in front of the previous optical plane.
          travel=prev.xy.div(max(prev.w,.001)).sub(ndc).mul(vec2(.5,-.5));
          trust=smoothstep(.20,1,prev.w);
        }
        // Bound the *length*, not the direction. Horizontal strafes, body
        // yaw and forward parallax come from the transforms; the quiet road
        // centre does not acquire a fake radial streak. Near cockpit/hood,
        // dashboard, mirrors, opaque wiper and HUD have no exposure here.
        const flank=smoothstep(.10,.48,max(abs(center.x),abs(center.y).mul(.64)));
        const travelPx=travel.mul(size).mul(this.shutter).mul(trust)
          .mul(smoothstep(2.15,4.4,sceneZ)).mul(flank.mul(.76).add(.24)).toVar();
        const extent=length(travelPx).toVar();
        If(extent.greaterThan(.48),()=>{
          const cap=size.y.mul(flank.mul(33).add(3)).div(1080).clamp(1,42);
          const spanPx=min(cap,extent).toVar();
          const delta=travelPx.mul(spanPx.div(extent.max(.0001))).div(size);
          const total=sample.toVar(),weight=float(1).toVar();
          const y0=flowField?null:luma(raw).toVar();
          const addTap=(fraction)=>{
            const point=clampUV(screenUV.add(delta.mul(fraction)));
            // Device depth loses precision at distance; reject both directions
            // across silhouettes in metres. Filters never read through pillars.
            const srcZ=zAt?zAt(point):null;
            const same=srcZ?float(1).sub(smoothstep(sceneZ.mul(.15).add(.12),sceneZ.mul(.36).add(.24),abs(srcZ.sub(sceneZ))))
              .mul(smoothstep(2.15,3.0,srcZ)):depth.sample(point).r.sub(depth.sample(screenUV).r).abs().lessThan(.008).select(1,0);
            const source=color.sample(point).rgb.toVar();
            // Blended snow/windshield glints need not own depth. Where the
            // native coverage mask is unavailable, preserve strong isolated
            // intensity outliers rather than dragging them across dark trees.
            let reactive=float(1);
            if(!flowField){
              const y1=luma(source).toVar(),lo=min(y0,y1),diff=abs(y1.sub(y0));
              const darkGuard=float(1).sub(smoothstep(lo.mul(1.25).add(.006),lo.mul(3.0).add(.018),diff));
              const hotGuard=float(1).sub(smoothstep(.42,.80,y0).mul(smoothstep(.006,.026,diff)));
              reactive=darkGuard.mul(hotGuard);
            }
            const wgt=same.mul(reactive).mul(float(1).sub(abs(fraction).mul(.72)));
            total.addAssign(source.mul(wgt));weight.addAssign(wgt);
          };
          // Four neighbours normally; six for actually wide peripheral motion
          // or native object velocities. Same exposure support on both paths.
          const wide=spanPx.greaterThan(9);
          const step=flowField?float(1/6):wide.select(1/6,1/4);
          for(const i of [-2,-1,1,2])addTap(step.mul(i));
          if(flowField){addTap(float(-.5));addTap(float(.5));}
          else If(wide,()=>{addTap(float(-.5));addTap(float(.5));});
          value.assign(total.div(weight));
        });
      });
      // Optional, sub-two-pixel edge dispersion at 1600px. Protect the
      // center, near cockpit and dashboard text; no barrel warping or fake flare.
      if(high){
        If(this.lens.greaterThan(.5).and(dist.greaterThan(.40)),()=>{
          const delta=center.mul(smoothstep(.40,.70,dist)).mul(smoothstep(3,10,sceneZ)).mul(texel(color)).mul(1.7);
          const outward=color.sample(clampUV(screenUV.add(delta))).r;
          const inward=color.sample(clampUV(screenUV.sub(delta))).b;
          value.assign(vec3(value.r.add(outward.sub(raw.r).mul(.42)),value.g,value.b.add(inward.sub(raw.b).mul(.42))).max(0));
        });
      }
      return value;
    })();
    const pixel=screenUV.mul(vec2(textureSize(color,0))).floor();
    const grain=fract(fract(dot(pixel,vec2(.06711056,.00583715)).add(this.phase)).mul(52.9829189)).sub(.5);
    this.filmGain=float(1).sub(smoothstep(.23,.71,dist).mul(this.corner))
      .mul(float(1).add(grain.mul(this.grain)));
  }
  update(options,speed,now,camera){
    if(camera)this.motion.update(camera,now,speed);

    this.blur.value=options.motionBlur&&!options.reducedMotion?speedBlurFactor(speed,options.arcadeSpeed):0;
    // A speed-ramped photographic exposure, nominally 20 ms at the top end.
    // Camera motion is per-render, so scale inversely with the actual frame
    // interval. Cuts/long stalls reset. No expensive taps below the selected speed onset.
    this.shutter.value=camera&&this.shutterMode!=='off'?Math.min(1.6,this.motion.interval)*Math.sqrt(this.blur.value):0;
    this.corner.value=options.vignette?.10:0;
    this.grade.value=options.colorGrade?1:0;
    this.edgeAA.value=options.edgeAA?1:0;
    this.lens.value=options.lensEffects&&this.high?1:0;
    this.grain.value=options.filmGrain?.016:0;
    this.phase.value=options.filmGrain?(Math.floor((Number.isFinite(now)?now:0)*.021)%1024)*.618034:0;
  }
  finish(occlusion,alpha){
    // Evaluate the expensive spatial AA/shutter exactly once. Reuse its
    // values for both diffuse visibility and preserved emissive radiance.
    return Fn(()=>{
      const beauty=this.beauty.toVar(),emitted=this.emitted.toVar();
      const diffuse=beauty.sub(emitted).max(0).toVar(),value=beauty.min(emitted).toVar();
      // In an exactly black or purely emissive sample AO contributes zero.
      // Retain every original AA neighbourhood edge and HDR light source.
      If(peak(diffuse).greaterThan(0),()=>{value.addAssign(diffuse.mul(occlusion));});
      If(this.grade.greaterThan(.5),()=>{value.assign(gradeHDR(value,emitted,this.sceneZ));});
      return vec4(value.add(this.bloomNode).add(this.streakNode).mul(this.filmGain),alpha);
    })();
  }
  dispose(){for(const target of this.targets)target.dispose();}
}
