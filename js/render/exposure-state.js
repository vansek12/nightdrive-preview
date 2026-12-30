// A local camera meter, unrelated to simulation, user identity or network.
// A single normalized 8-bit log-luminance reduction spans -9..+4 stops.
export const EXPOSURE_SAMPLE_MS=1200;
export const EXPOSURE_RANGE=Object.freeze([.88,1.12]);
export const METER_LOG_MIN=-9,METER_LOG_MAX=4;
export function decodeMeter(pixel){
  if(!(pixel instanceof Uint8Array)||pixel.length<4||pixel[3]!==255)return null;
  return 2**(METER_LOG_MIN+(METER_LOG_MAX-METER_LOG_MIN)*pixel[0]/255);
}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export function meterTarget(luminance){
  if(!Number.isFinite(luminance)||luminance<=0)return null;
  // Middle-gray camera target, attenuated response and hard +/-12% guard.
  // Black a-pillar, brief lamp flash or an outlier cannot blow up exposure.
  return clamp((.18/luminance)**.20,...EXPOSURE_RANGE);
}
export class ExposureState{
  constructor(){this.factor=1;this.target=1;this.last=null;this.lastSample=-Infinity;this.luminance=null;this.samples=0;}
  due(now){return Number.isFinite(now)&&now-this.lastSample>=EXPOSURE_SAMPLE_MS;}
  started(now){if(Number.isFinite(now))this.lastSample=now;}
  accept(luminance){const t=meterTarget(luminance);if(t===null)return false;
    this.luminance=luminance;this.target=t;this.samples++;return true;}
  advance(now){if(!Number.isFinite(now))return this.factor;
    const dt=this.last===null?0:clamp((now-this.last)/1000,0,.25);this.last=now;
    // Slow asymmetric eye adaptation. Clamp long stalls/hidden gaps rather
    // than stepping straight to the target on a return to the tab.
    const tau=this.target>this.factor?3.2:1.6;
    this.factor=clamp(this.factor+(this.target-this.factor)*(-Math.expm1(-dt/tau)),...EXPOSURE_RANGE);
    return this.factor;}
  resetClock(){this.last=null;}
  diagnostics(){return {factor:this.factor,target:this.target,luminance:this.luminance,samples:this.samples};}
}
