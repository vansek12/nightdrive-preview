import { RenderPipeline, RendererUtils, NoToneMapping, ColorManagement } from 'three/webgpu';
import { setParticleFrame } from '../environment/particles.js';
import {SmaaResolve,SceneExposureMeter,supportsAdvancedImage} from './advanced-image.js';
import { Fn, If, pass, screenUV, vec2, float, textureSize, abs, exp, mix, clamp, smoothstep, depthToViewZ } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { CinemaCamera, configureBeautyMRT, cameraDefaults, cameraPreferences } from './camera-effects.js';

// Reserve only a bounded multisample attachment budget (RGBA16F x 8B,
// metric depth x 4B). A WebGL implementation rounds unsupported counts UP;
// require an actual common sample count, never blindly request 2x.
export const MSAA_ATTACHMENT_BYTES=256*1024*1024;
const supportedSamples=new WeakMap(),outputSamples=new WeakMap();
const edgeOnly=Object.freeze(Object.fromEntries(Object.keys(cameraDefaults).map(k=>[k,k==='edgeAA'])));
function capabilities(renderer){
  if(supportedSamples.has(renderer))return supportedSamples.get(renderer);
  let counts=[];
  if(renderer.backend?.isWebGPUBackend===true)counts=[4];
  else if(renderer.backend?.isWebGLBackend===true){
    try{
      const gl=renderer.getContext();
      const supported=format=>Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER,format,gl.SAMPLES)??[]);
      const color=supported(gl.RGBA16F),d24=supported(gl.DEPTH_COMPONENT24),d32=supported(gl.DEPTH_COMPONENT32F);
      counts=[4,2].filter(n=>color.includes(n)&&d24.includes(n)&&d32.includes(n));
    }catch{/* No safe common attachment formats: spatial AA remains on. */}
  }
  supportedSamples.set(renderer,counts);return counts;
}
export function sceneAASamples(renderer,{edgeAA,profile,width,height,glow=false,vectors=false,mobile=false}){
  if(!edgeAA||profile==='eco'||mobile||!Number.isFinite(width*height)||width*height<=0)return {samples:0,state:'disabled'};
  const counts=capabilities(renderer);
  const bytesPerSample=4+8*(1+Number(glow)+Number(vectors));
  const samples=counts.find(n=>n*width*height*bytesPerSample<=MSAA_ATTACHMENT_BYTES)??0;
  return {samples,state:samples?'native-msaa':counts.length?'attachment-budget':'unsupported-formats'};
}
function directSamples(renderer){
  if(outputSamples.has(renderer))return outputSamples.get(renderer);
  // renderer.samples is the configured output framebuffer sample count.
  // An externally provided WebGL context may refuse antialiasing.
  let samples=Number.isFinite(renderer.samples)&&renderer.samples>1?renderer.samples:0;
  if(renderer.backend?.isWebGLBackend){try{
    const gl=renderer.getContext();if(gl.getContextAttributes()?.antialias===false)samples=0;
  }catch{samples=0;}}
  outputSamples.set(renderer,samples);return samples;
}
// r188 PassNode.compileAsync configures the same HDR/MRT target that
// updateBefore renders. Match RenderPipeline.render()'s output state too:
// compiling the visible screen's AgX/material variant is not the beauty pass.
export const EXACT_COMPILE_TIMEOUT_MS=45000;
export class ExactCompileTimeout extends Error {
  constructor(ms){super('WebGPU: превышено время компиляции HDR ('+ms/1000+' с).');this.name='ExactCompileTimeout';this.graphicsContextLost=true;}
}
export async function compileBeautyPass(renderer,pass,timeoutMs=EXACT_COMPILE_TIMEOUT_MS){
  const target=renderer.getRenderTarget(),mrt=renderer.getMRT(),face=renderer.getActiveCubeFace?.(),mip=renderer.getActiveMipmapLevel?.();
  const tone=renderer.toneMapping,space=renderer.outputColorSpace,dither=renderer.dithering,context=renderer.contextNode,xr=renderer.xr?.enabled;
  let timer;
  try{
    renderer.toneMapping=NoToneMapping;renderer.outputColorSpace=ColorManagement.workingColorSpace;renderer.dithering=false;
    if(renderer.xr&&xr!==undefined)renderer.xr.enabled=false;
    // Never draw concurrently with an outstanding compile on this renderer.
    // A genuinely stalled native pipeline attempt is retired as a device loss;
    // explicit device destruction settles the driver's pending pipeline work.
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{
      try{renderer.backend?.device?.destroy?.();}catch{/* recovery still retires this renderer */}
      reject(new ExactCompileTimeout(timeoutMs));
    },timeoutMs);});
    await Promise.race([Promise.resolve().then(()=>pass.compileAsync(renderer)),deadline]);
  }finally{
    clearTimeout(timer);
    renderer.setRenderTarget(target,face,mip);renderer.setMRT(mrt);renderer.contextNode=context;
    renderer.toneMapping=tone;renderer.outputColorSpace=space;renderer.dithering=dither;
    if(renderer.xr&&xr!==undefined)renderer.xr.enabled=xr;
  }
}
// One beauty/depth scene draw for both GTAO and the camera response. Keep AgX
// in the renderer; light transport, AO, motion integration and glow are linear.
class ContactGraph {
  constructor(renderer, scene, camera, profile, useAO, glow, vectors, samples=0) {
    this.key=profile+':'+useAO+':'+glow+':'+vectors+':'+samples;this.samples=samples;
    // One multisampled native scene draw and attachment resolve. The
    // spatial camera filter remains a fallback or restrained edge polish.
    this.scene = pass(scene, camera, { samples });
    const color = this.scene.getTextureNode(), depth = this.scene.getTextureNode('depth');
    const {emission,flow}=configureBeautyMRT(this.scene,glow,vectors);
    const zAt = uv => depthToViewZ(depth.sample(uv).r, float(camera.near), float(camera.far), camera).negate();
    const z = zAt(screenUV);
    let occ=float(1);
    if(useAO){
      this.contact = ao(depth, null, camera);
      this.contact.samples.value = profile === 'high' ? 14 : 8;
      this.contact.resolutionScale = profile === 'high' ? 0.48 : 0.38;
      this.contact.radius.value = 0.85;
      this.contact.thickness.value = 0.28;
      this.contact.scale.value = 1.15;
      const visibility = this.contact.getTextureNode();
      const inv = vec2(1).div(vec2(textureSize(visibility, 0)));
      occ=Fn(()=>{
        const result=float(1).toVar(),sceneZ=z.toVar();
        // Outside the actual AO contribution the existing mix was exactly
        // 1, but still fetched four depth/visibility neighbours every pixel.
        // Do not sample distant sky/horizon or anything that cannot change.
        If(sceneZ.lessThan(94),()=>{
          let weighted=visibility.sample(screenUV).r,sum=float(1);
          for(const [x,y] of [[-1,0],[1,0],[0,-1],[0,1]]){
            const uv=clamp(screenUV.add(vec2(x,y).mul(inv)),.001,.999);
            const w=exp(abs(zAt(uv).sub(sceneZ)).div(sceneZ.mul(.006).add(.055)).negate()).mul(.62);
            weighted=weighted.add(visibility.sample(uv).r.mul(w));sum=sum.add(w);
          }
          const visibilityFactor=clamp(weighted.div(sum),.44,1);
          const amount=smoothstep(1.2,3.8,sceneZ).mul(.17).add(.46).mul(float(1).sub(smoothstep(28,94,sceneZ)));
          result.assign(mix(1,visibilityFactor,amount));
        });
        return result;
      })();
    }
    this.cameraFX=new CinemaCamera(color,z,emission,profile,depth,zAt,flow,samples>0);
    this.linearOutput=this.cameraFX.finish(occ,color.a);
    this.pipeline = new RenderPipeline(renderer,this.linearOutput);
    this.smaa=null;this.smaaFailed=false;this.aaMode='spatial';this.meter=null;this.meterUnavailable=false;
  }
  disableAdvanced(){
    this.smaa?.dispose();this.smaa=null;this.smaaFailed=false;
    this.meter?.dispose();this.meter=null;this.meterUnavailable=false;this.aaMode='native';
  }
  draw(renderer,scene,camera,options,budget,speed,now){
    const allowed=budget.profile!=='eco'&&budget.effectsProfile!=='eco'&&supportsAdvancedImage(renderer);
    const trySmaa=allowed&&options.edgeAA&&options.smaa;
    if(this.smaa&&(!trySmaa||!this.smaa.matches(renderer))){this.smaa.dispose();this.smaa=null;}
    if(!trySmaa)this.smaaFailed=false;
    if(trySmaa&&!this.smaa&&!this.smaaFailed){try{this.smaa=new SmaaResolve(renderer,this.linearOutput,now);}catch{this.smaaFailed=true;}}
    const ready=!!this.smaa?.ready(now);
    if(this.smaa?.failed){this.smaa.dispose();this.smaa=null;this.smaaFailed=true;}
    const metering=allowed&&options.adaptiveExposure;
    if(!metering){this.meter?.dispose();this.meter=null;this.meterUnavailable=false;}
    if(metering&&!this.meter&&!this.meterUnavailable){try{this.meter=new SceneExposureMeter(this.scene.renderTarget.texture);}catch{this.meterUnavailable=true;}}
    const baseline=renderer.toneMappingExposure;
    try{
      if(this.meter)renderer.toneMappingExposure=baseline*this.meter.factor(now);
      this.cameraFX.update(ready?{...options,edgeAA:false}:options,speed,now,camera);
      this.aaMode=options.edgeAA?(this.samples?'msaa'+this.samples+'+spatial':'spatial'):'off';
      if(ready&&this.smaa?.draw(renderer))this.aaMode='smaa';
      else{
        if(ready){this.smaa?.dispose();this.smaa=null;this.smaaFailed=true;this.cameraFX.update(options,speed,now,camera);}
        this.pipeline.render();
      }
    }finally{renderer.toneMappingExposure=baseline;}
    // The luminance reduction is downstream of the existing scene draw and
    // reads only the 1x1 target. It runs on a separate low-frequency cadence.
    this.meter?.sample(renderer,now);
  }
  dispose() {
    this.disableAdvanced();
    this.pipeline.dispose();
    this.cameraFX.dispose();
    this.contact?.dispose();
    this.scene.dispose();
  }
}

export class DriveContactAO {
  constructor(options={}) {
    this.options=cameraPreferences(cameraDefaults,options);
    this.graph=null; this.offSince=-1;this.speed=0;this.msaaSamples=0;this.msaaState='uninitialized';this.aaMode='off';this.failedMSAA=new WeakSet();this.savedRenderer={};
  }
  setPresentation(next){this.options=cameraPreferences(this.options,next);}
  setMotion(speedMps){this.speed=Number.isFinite(speedMps)?speedMps:0;}
  async prepareExact(renderer,scene,camera,budget,now){
    if(renderer.backend?.isWebGPUBackend!==true||budget.profile==='eco')return false;
    // Use the ordinary draw's graph selection, including the same MSAA
    // allocation budget and particle attachment format. Do not render here.
    const graph=this.draw(renderer,scene,camera,budget,now,true);
    if(!graph||typeof graph.scene.compileAsync!=='function')return false;
    await compileBeautyPass(renderer,graph.scene);return true;
  }
  draw(renderer, scene, camera, budget, now, prepareOnly=false) {
    // RTT auto-sizing rounds down: avoid allocating a zero-sized quarter buffer
    // if a host briefly gives the canvas a 1px dimension while relaying out.
    const canvas=renderer.domElement, canAllocate=!canvas||(canvas.width>=4&&canvas.height>=4);
    const profile=budget.passProfile??budget.profile;
    const o=this.options, active=profile!=='eco'&&canAllocate,useAO=active&&!!(budget.allowAO??budget.useAO);
    const direct=directSamples(renderer);
    // If desktop Auto enters Eco on an adapter with no native output AA,
    // retain only the cheap edge resolve rather than disable requested AA.
    const retainEdge=!active&&canAllocate&&budget.mode==='auto'&&!budget.compatibilityEco&&budget.nativeResolution&&o.edgeAA&&direct===0;
    const withCamera=retainEdge||active&&(o.bloom||o.filmGrain||o.vignette||o.motionBlur||o.colorGrade||o.edgeAA||o.adaptiveExposure||(o.lensEffects&&profile==='high'));
    if(scene?.userData)scene.userData.particleShutter=!!o.motionBlur&&!o.reducedMotion; // Metric flake trails do not need a post graph, even on Eco.
    const previousDither=renderer.dithering;
    renderer.dithering=active&&o.dither;
    try{
      if(!useAO&&!withCamera){
        if(prepareOnly)return null;
        if(this.graph){
          this.graph.disableAdvanced();
          if(this.offSince<0)this.offSince=now;
          else if(now-this.offSince>=1800)this.dispose();
        }
        setParticleFrame(scene,null,canvas?.height);
        this.msaaSamples=direct;this.msaaState=direct?'native-output':'native-output-unavailable';this.aaMode=direct?'native':'off';
        renderer.render(scene,camera);
        return;
      }
      this.offSince=-1;
      const bloom=active&&o.bloom;
      // Full motion data costs an extra HDR attachment. Reserve it for
      // manually selected High on WebGPU; Balanced, Eco and WebGL keep
      // their previous target budget: Balanced/WebGL use camera/depth motion,
      // Eco has only the independently exposed snow particles.
      const vectors=active&&o.motionBlur&&!o.reducedMotion&&profile==='high'&&renderer.backend?.isWebGPUBackend===true;
      const aa=budget.mode==='auto'&&o.edgeAA?{samples:0,state:'auto-spatial'}:
        sceneAASamples(renderer,{edgeAA:o.edgeAA,profile,width:canvas?.width,height:canvas?.height,glow:bloom,vectors,mobile:budget.mobile});
      const failed=this.failedMSAA.has(renderer);
      this.msaaState=failed?'allocation-failed':aa.state;
      const draw=(samples)=>{
        const key=profile+':'+useAO+':'+bloom+':'+vectors+':'+samples;
        if(this.graph?.key!==key){
          this.graph?.dispose(); this.graph=null;
          this.graph=new ContactGraph(renderer,scene,camera,profile,useAO,bloom,vectors,samples);
        }
        setParticleFrame(scene,this.graph.scene.renderTarget,canvas?.height);
        if(prepareOnly)return this.graph;
        const preferences=retainEdge?edgeOnly:o;
        this.graph.draw(renderer,scene,camera,preferences,budget,this.speed,now);
        this.msaaSamples=samples;this.aaMode=this.graph.aaMode;
      };
      const samples=failed?0:aa.samples;
      if(prepareOnly)return draw(samples);
      const state=samples?RendererUtils.saveRendererState(renderer,this.savedRenderer):null;
      const xrEnabled=renderer.xr?.enabled;
      try{draw(samples);}
      catch(error){
        if(!samples)throw error;
        // One reversible retreat per device, not a render/recompile loop.
        this.failedMSAA.add(renderer);this.msaaState='allocation-failed';
        if(state)RendererUtils.restoreRendererState(renderer,state);
        if(renderer.xr&&xrEnabled!==undefined)renderer.xr.enabled=xrEnabled;
        this.graph?.dispose();this.graph=null;draw(0);
      }
    } finally {renderer.dithering=previousDither;}
  }
  dispose() { this.graph?.dispose(); this.graph=null; this.offSince=-1; }
}

