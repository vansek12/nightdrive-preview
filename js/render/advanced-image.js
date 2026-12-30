import {RenderPipeline,RenderTarget,NodeMaterial,QuadMesh,RendererUtils,UnsignedByteType,NearestFilter,NoColorSpace,NoToneMapping,LinearSRGBColorSpace} from 'three/webgpu';
import {rtt,renderOutput,texture,vec2,vec3,vec4,dot,float,log2} from 'three/tsl';
import {ExposureState,decodeMeter,METER_LOG_MIN,METER_LOG_MAX} from './exposure-state.js';

// Exact MIT Three r188 SMAA 1x Medium: color edge detection -> search/area
// LUT weights -> neighborhood blend. Tone-map once to linear display RGB,
// apply SMAA (before sRGB), then convert once with ordinary dithering.
// Use a depthless source RTT; no second beauty render, no temporal promise.
export const supportsAdvancedImage=r=>!!(r?.backend?.isWebGPUBackend||r?.backend?.isWebGLBackend);
export class SmaaResolve{
  constructor(renderer,linearOutput,now){
    this.since=now;this.failed=false;this.alive=true;this.tone=renderer.toneMapping;this.space=renderer.outputColorSpace;
    // The pinned 66 KB addon and LUT Image elements are not loaded, parsed
    // or allocated at all during the default game boot.
    import('three/addons/tsl/display/SMAANode.js').then(({smaa})=>{
      if(!this.alive||this.failed)return;
      this.input=rtt(renderOutput(linearOutput,this.tone,LinearSRGBColorSpace,false),null,null,{depthBuffer:false,stencilBuffer:false});
      this.effect=smaa(this.input);
      this.pipeline=new RenderPipeline(renderer,renderOutput(this.effect,NoToneMapping,this.space));
      this.pipeline.outputColorTransform=false;
    }).catch(()=>{if(this.alive)this.failed=true;});
  }
  ready(now){
    if(this.failed)return false;
    // r188 embeds both lossless LUTs. Do not bind undecoded Image elements or
    // show an unfiltered/black frame while they load. Pinned upstream fields.
    const { _areaTexture:a,_searchTexture:s }=this.effect??{};
    if([a,s].every(t=>t?.image?.complete&&t.image.naturalWidth>0&&t.version>0))return true;
    if(Number.isFinite(now)&&now-this.since>4000)this.failed=true;
    return false;
  }
  matches(renderer){return this.tone===renderer.toneMapping&&this.space===renderer.outputColorSpace;}
  draw(renderer){
    // Restore external renderer state if this entirely optional graph throws.
    // Caller switches back to the original spatial resolve for this frame.
    const state=RendererUtils.saveRendererState(renderer);
    try{this.pipeline.render();return true;}
    catch{RendererUtils.restoreRendererState(renderer,state);this.failed=true;return false;}
  }
  dispose(){if(!this.alive)return;this.alive=false;this.pipeline?.dispose();this.effect?.dispose();this.input?.dispose();}
}

// One 1x1 UNORM target, 8x8 actual scene-linear samples across the central
// view (not the HUD): GPU geometric mean of Rec.709 luminance. Direct raw
// texture reference avoids triggering the original beauty pass again.
// The only CPU transfer is asynchronously reading four bytes every >=1.2 s.
export class SceneExposureMeter{
  constructor(source){
    this.state=new ExposureState();this.pending=false;this.alive=true;this.failed=false;
    this.target=new RenderTarget(1,1,{depthBuffer:false,stencilBuffer:false,type:UnsignedByteType,minFilter:NearestFilter,magFilter:NearestFilter});
    this.target.texture.name='NightDrive • luminance meter';this.target.texture.colorSpace=NoColorSpace;
    this.material=new NodeMaterial();this.material.name='NightDrive • log luminance reduce';this.material.toneMapped=false;
    const src=texture(source),weights=vec3(.2126,.7152,.0722),lo=2**METER_LOG_MIN,hi=2**METER_LOG_MAX;
    let logMean=float(0);
    for(let y=0;y<8;y++)for(let x=0;x<8;x++){
      const p=vec2(.24+(x+.5)*.52/8,.30+(y+.5)*.30/8);
      logMean=logMean.add(log2(dot(src.sample(p).rgb,weights).clamp(lo,hi)).mul(1/64));
    }
    this.material.fragmentNode=vec4(logMean.sub(METER_LOG_MIN).div(METER_LOG_MAX-METER_LOG_MIN),0,0,1);
    this.material.depthTest=false;this.material.depthWrite=false;this.quad=new QuadMesh(this.material);
  }
  fail(){this.failed=true;this.state.target=1;}
  factor(now){return this.state.advance(now);}
  sample(renderer,now){
    if(!this.alive||this.failed||this.pending||!this.state.due(now))return false;
    this.pending=true;this.state.started(now);
    let old,read;
    try{
      old=RendererUtils.resetRendererState(renderer);
      renderer.setRenderTarget(this.target);this.quad.render(renderer);
      // Submit the copy against the completed 1x1 target, never the active
      // scene attachment, and do not await it on the ordinary render path.
      read=renderer.readRenderTargetPixelsAsync(this.target,0,0,1,1);
    }catch{this.fail();this.pending=false;return false;}
    finally{if(old)RendererUtils.restoreRendererState(renderer,old);}
    Promise.resolve(read).then(pixels=>{
      if(!this.alive)return;
      const luma=decodeMeter(pixels);
      if(luma===null||!this.state.accept(luma))this.fail();
    },()=>{if(this.alive)this.fail();}).finally(()=>{
      this.pending=false;if(!this.alive)this.free();
    });
    return true;
  }
  diagnostics(){return {...this.state.diagnostics(),state:this.failed?'unavailable':this.pending?'sampling':this.state.samples?'measured':'waiting'};}
  resetClock(){this.state.resetClock();}
  free(){this.target.dispose();this.material.dispose();}
  dispose(){if(!this.alive)return;this.alive=false;if(!this.pending)this.free();}
}
