import { DynamicResolution } from './dynamic-resolution.js';
import { mobileDevice } from '../input/device-mode.js';

// Render desktop 1080p pixel-for-pixel before dynamic resolution has
// evidence of a bottleneck. A 1600x900 cap on a 1080p canvas previously
// lost geometry detail before any AA could reconstruct it. Keep the
// original mobile/Eco ceilings and the same measured reversible DRS.
const PIXELS={eco:960*640,balanced:1920*1080,mobileBalanced:1600*900,high:2560*1440};
const PREFERRED=new Set(['auto','eco','balanced','high']);
const clampScale=n=>Math.min(1,Math.max(.60,n));

export function graphicsOptions(search='',host=globalThis){
    const values=new URLSearchParams(search),preference=values.get('quality');
    return {quality:PREFERRED.has(preference)?preference:'auto',mobile:mobileDevice(host),
        webgl:values.has('webgl')||values.get('renderer')==='webgl2',ao:values.get('ao')!=='0'};
}

// The measured Firefox WebGL2 fallback without parallel shader compilation
// can block the main thread for minutes on the HDR/MRT first frame. Keep
// automatic mode on its established direct Eco path on that exact combination.
// Explicit Balanced/High remain available, and other browsers/backends unchanged.
export function firefoxWebGLCompatibility(device,userAgent=''){
    if(device?.backend!=='WebGL 2'||!/\bFirefox\/\d/i.test(userAgent))return false;
    try{const gl=device.renderer.getContext();return !!gl&&!gl.getExtension('KHR_parallel_shader_compile');}
    catch{return false;}
}
export function pixelRatio(width,height,dpr,profile,factor){
    const w=Math.max(1,Number.isFinite(width)?width:1),h=Math.max(1,Number.isFinite(height)?height:1);
    const limit=PIXELS[profile]??PIXELS.balanced;
    return Math.min(Math.max(.5,Number.isFinite(dpr)?dpr:1),1.5,Math.sqrt(limit/(w*h)),8192/Math.max(w,h))*
        Math.min(1,Math.max(.01,Number.isFinite(factor)?factor:1));
}

export class DriveBudget {
    constructor(options){
        this.mode=PREFERRED.has(options.quality)?options.quality:'auto';
        this.mobile=Boolean(options.mobile);
        this.allowAO=options.ao;
        this.nativeResolution=!this.mobile&&options.edgeAA===true;
        this.renderScale=Number.isFinite(options.renderScale)?clampScale(options.renderScale):1;
        this.drs=new DynamicResolution();
        this.drs.configure(this.mode==='auto',60,0);
        this.direct=false;this.directCause='';
        this.compatibility=false;
        this.profileProbe=null;this.profileBlockedUntil=0;
        this.effectsLow=false;this.fxProbe=null;this.fxBlockedUntil=0;this.fxClearMs=0;
        this.structuralMs=0;this.safeMs=0;
        this.lastProfileChange=-Infinity;
        this.reason=this.mode==='auto'?'collecting':'manual';
    }
    get compatibilityEco(){return this.mode==='auto'&&this.compatibility;}
    get profile(){return this.mode==='auto'?((this.mobile||this.direct||this.compatibilityEco)?'eco':'balanced'):this.mode;}
    // Keep the frame's attachments invariant in a live desktop Auto trial.
    // Switching from HDR/MRT to the screen recompiles every visible material.
    get passProfile(){return this.mode==='auto'&&this.direct?'balanced':this.profile;}
    setCompatibility(value){
        const enabled=Boolean(value);
        if(this.compatibility===enabled)return false;
        this.compatibility=enabled;this.direct=false;this.directCause='';
        this.profileProbe=null;this.effectsLow=false;this.fxProbe=null;
        this.structuralMs=0;this.safeMs=0;this.fxClearMs=0;
        this.drs.presentationChanged();
        this.reason=this.compatibilityEco?'firefox-webgl2-compatibility':this.mode==='auto'?'collecting':'manual';
        return true;
    }
    get scale(){return this.nativeResolution?1:this.drs.factor;}
    get effectsProfile(){return this.mode==='auto'&&this.effectsLow?'eco':this.profile;}
    get useAO(){return this.allowAO&&this.profile!=='eco';}
    setPresentation({quality,ao,renderScale,edgeAA}={}){
        const nextMode=PREFERRED.has(quality)?quality:this.mode;
        const nextAO=typeof ao==='boolean'?ao:this.allowAO;
        const nextScale=Number.isFinite(renderScale)?clampScale(renderScale):this.renderScale;
        const native=typeof edgeAA==='boolean'?(!this.mobile&&edgeAA):this.nativeResolution;
        if(nextMode===this.mode&&nextAO===this.allowAO&&nextScale===this.renderScale&&native===this.nativeResolution)return false;
        if(native!==this.nativeResolution){this.nativeResolution=native;this.drs.restart();}
        if(nextMode!==this.mode){
            this.mode=nextMode;this.direct=false;this.directCause='';
            this.drs.configure(nextMode==='auto',60,0);
            this.profileBlockedUntil=0;this.lastProfileChange=-Infinity;this.effectsLow=false;this.fxProbe=null;this.fxBlockedUntil=0;this.fxClearMs=0;
        }
        this.allowAO=nextAO;this.renderScale=nextScale;
        this.profileProbe=null;this.structuralMs=0;this.safeMs=0;
        this.drs.presentationChanged();this.reason=this.compatibilityEco?'firefox-webgl2-compatibility':this.mode==='auto'?'collecting':'manual';
        return true;
    }
    ratio(width,height,dpr){
        // Keep the Auto base resolution unchanged when complexity is switched;
        // otherwise Eco would silently double-apply the scale reduction.
        const requested=this.mode==='auto'?(this.mobile?'eco':'balanced'):this.mode;
        return pixelRatio(width,height,dpr,this.mobile&&requested==='balanced'?'mobileBalanced':requested,this.scale*this.renderScale);
    }
    switchComplexity(value,cause,reference){
        if(this.direct===value)return;
        this.direct=value;
        this.directCause=value?cause:'';
        this.lastProfileChange=this.drs.clock;
        this.structuralMs=0;this.safeMs=0;
        this.drs.presentationChanged();
        this.profileProbe=reference?{down:value,cause,from:reference,windows:0}:null;
        this.reason=value?'eco-profile-trial':'profile-recovery-trial';
    }
    observe(frameMs,updateMs,gpuMs,submitMs){
        if(this.mode!=='auto')return;
        if(this.compatibilityEco){
            // Preserve Auto resolution feedback, but do not trigger a heavy
            // optional graph solely because direct rendering is now fast.
            this.drs.observe(frameMs,updateMs,gpuMs,submitMs,!this.nativeResolution);
            this.reason='firefox-webgl2-compatibility';return;
        }
        // Keep original unknown-timer / CPU / refresh-bound logic. With measured
        // displayed GPU saturation try cheaper local effects BEFORE lowering pixel
        // density. There's no sampling or allocation added on ordinary healthy frames.
        const evidenced=Number.isFinite(gpuMs)&&gpuMs>15&&gpuMs>frameMs*.65;
        const mayTryPixels=!this.fxProbe&&(this.mobile||this.direct||this.effectsLow||!evidenced||this.drs.clock<this.fxBlockedUntil);
        const w=this.drs.observe(frameMs,updateMs,gpuMs,submitMs,!this.nativeResolution&&!this.profileProbe&&mayTryPixels);
        this.reason=this.drs.reason;
        if(!w||this.mobile)return;
        // At explicit native edge quality we trade effects/complexity first,
        // never secretly shrink 100% into a softened CSS-upscaled image.
        if(this.nativeResolution&&w.overloaded)this.reason='native-resolution-pressure';
        const now=this.drs.clock;
        if(this.fxProbe){
            const tr=this.fxProbe;tr.windows++;
            if(w.healthy||w.mean<tr.mean*.95||(w.gpuKnown&&w.gpu<tr.gpu*.90)){
                this.fxProbe=null;this.reason='effects-measured-benefit';
            }else if(tr.windows>=2){
                this.fxProbe=null;this.effectsLow=false;this.fxBlockedUntil=now+60000;
                this.reason='effects-no-benefit-restored';
            }else this.reason='effects-only-trial';
            return;
        }
        if(!this.profileProbe&&!this.direct&&!this.effectsLow&&now>=this.fxBlockedUntil&&w.overloaded&&!w.updateHeavy&&w.gpuKnown&&w.gpuBusy&&w.gpu>15&&w.gpu>w.mean*.65){
            this.effectsLow=true;this.fxProbe={windows:0,mean:w.mean,gpu:w.gpu};this.fxClearMs=0;
            this.reason='effects-before-pixels';return;
        }
        if(this.effectsLow&&!this.profileProbe){
            const room=w.healthy&&w.gpuHeadroom&&(!w.submitKnown||w.update+w.submit<10);
            this.fxClearMs=room?this.fxClearMs+w.elapsed:0;
            if(this.fxClearMs>=8000&&!this.direct&&this.scale>=.92){
                this.effectsLow=false;this.fxClearMs=0;this.fxBlockedUntil=now+6500;this.reason='effects-restored';return;
            }
        }
        if(this.profileProbe){
            const p=this.profileProbe;
            p.windows++;
            const base=p.from;
            const cpu=(w.submitKnown&&base.submitKnown)&&
                (w.update+w.submit)<(base.update+base.submit)*.82;
            const gpu=w.gpuKnown&&base.gpuKnown&&w.gpu<base.gpu*.85;
            const frame=w.mean<base.mean*.95;
            if(p.down){
                if(w.healthy||frame||cpu||gpu){
                    this.profileProbe=null;this.reason='eco-profile-benefit';
                }else if(p.windows>=2){
                    this.profileBlockedUntil=now+30000;
                    this.switchComplexity(false,'',null);this.reason='profile-unresponsive';
                }
            }else if(w.overloaded){
                // Failed upward detail probe: avoid repeated graph rebuilds.
                this.profileBlockedUntil=now+30000;
                this.switchComplexity(true,p.cause,null);
                this.reason='eco-profile-hold';
            }else if(p.windows>=2){
                this.profileProbe=null;this.reason='balanced-restored';
            }
            return;
        }
        if(!this.direct){
            const atPixelFloor=this.scale<=.70&&w.overloaded;
            const structural=w.overloaded&&(
                (w.submitKnown&&(w.updateHeavy||(w.submitHeavy&&!w.gpuBusy)))||
                (w.gpuBusy&&(w.pixelResistant||this.nativeResolution))||
                (this.nativeResolution&&!w.gpuKnown&&!w.updateHeavy)
            );
            this.structuralMs=structural?this.structuralMs+w.elapsed:0;
            if(now>=this.profileBlockedUntil&&now-this.lastProfileChange>=1800&&
               (atPixelFloor||this.structuralMs>=2100)){
                this.switchComplexity(true,atPixelFloor?'pixel-floor':'structural',w);
            }
            return;
        }
        // A healthy cap alone is not headroom: use fast delivered frames or
        // measured GPU headroom plus low update/submission overhead.
        const cpuHeadroom=w.submitKnown?w.update+w.submit<10:w.update<7;
        const headroom=w.healthy&&(w.mean<15.9||(cpuHeadroom&&w.gpuHeadroom));
        this.safeMs=headroom?this.safeMs+w.elapsed:0;
        if(this.scale>=.92&&this.safeMs>=7000&&now>=this.profileBlockedUntil&&now-this.lastProfileChange>=8000){
            const cause=this.directCause;
            this.switchComplexity(false,cause,w);
        }
    }
    interrupt(){
        if(this.fxProbe){this.fxProbe=null;this.effectsLow=false;}
        this.fxClearMs=0;
        if(this.profileProbe){
            // A hidden window or settings pause interrupted the profile trial.
            // Resume at the last accepted complexity, not an unevaluated one.
            this.direct=!this.profileProbe.down;
            this.directCause=this.direct?this.profileProbe.cause:'';
            this.profileProbe=null;this.drs.presentationChanged();
        }
        this.structuralMs=0;this.safeMs=0;this.drs.interrupt(true);
        this.reason=this.compatibilityEco?'firefox-webgl2-compatibility':this.mode==='auto'?'collecting':'manual';
    }
}
