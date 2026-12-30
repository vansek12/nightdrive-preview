import {clamp,windowVentilation} from './drive-state.js';

const TAU=Math.PI*2;
const clip=x=>x/(1+Math.abs(x)*.82);
const rngNext=seed=>(Math.imul(seed,1664525)+1013904223)>>>0;
const alpha=(hz,rate)=>Math.min(.995,1-Math.exp(-TAU*hz/rate));
const lerp=(a,b,t)=>a+(b-a)*t;
const idle=()=>({speed:0,gear:1,transmit:0,meshBand:125,bodyAx:0,bodyAy:0,slide:0,depth:.48,rough:.15,bias:0,external:0,contact:1,powder:0,grip:.35,suspension:0,bump:0,windSpeed:0,gust:0,wiper:0,wetness:0,ice:0,packed:0,archL:0,archR:0,windowOpen:0,windowDriver:0,windowPassenger:0,windowMotion:0,windowMotionDriver:0,windowMotionPassenger:0,washer:0,signalPulse:0,signalActive:0});
/**
 * Ambient stereo sound and mechanical shift transient only.
 * NO combustion waveform, RPM oscillator or exhaust layer in the worklet.
 * EngineVoice owns those independently of the choice of road backend.
 */
export class DriveSynth {
  constructor(sampleRate=48000,seed=0x85e60) {
    this.sr=Number.isFinite(sampleRate)?clamp(sampleRate,8000,192000):48000;
    this.t=idle();this.p=idle();
    this.seed=seed>>>0;this.seed2=(seed^0x93aeb129)>>>0;
    this.memory=new Float64Array(20);this.slowAx=0;this.slowAy=0;this.shiftHz=82;
    this.shiftAmp=0;this.shiftPhase=0;this.grain=0;this.lastGear=null;this.shiftCooldown=0;this.bumpAmp=0;this.bumpCooldown=0;this.lastBump=false;this.lastShiftSeq=null;this.lastSignal=null;this.relayAmp=0;this.archGrainL=0;this.archGrainR=0;
    this.motorPhaseL=0;this.motorPhaseR=0;this.motorClickL=0;this.motorClickR=0;this.lastMotorL=0;this.lastMotorR=0;
  }
  setState(value) {
    if(!value)return;
    const t=this.t;
    for(const key of ['speed','gear','slide','depth','rough','bias','external','contact','powder','grip','suspension','bump','windSpeed','gust','wiper','wetness','ice','packed','archL','archR','windowOpen','windowDriver','windowPassenger','windowMotion','washer','signalPulse','signalActive']){
      if(!Number.isFinite(value[key]))continue;
      const min=key==='gear'?-1:key==='bias'?-.5:0;
      const max=key==='speed'||key==='windSpeed'?100:key==='gear'?7:key==='bias'?.5:key==='grip'?1.2:1;
      t[key]=clamp(value[key],min,max);
    }
    // Actual signed motion from the controller. An older caller may send
    // only the max magnitude; then use a centered motor, never a false side.
    const oldMotion=Number.isFinite(value.windowMotion)?clamp(value.windowMotion):0;
    const leftMotion=Number.isFinite(value.windowMotionDriver)?clamp(value.windowMotionDriver,-1,1):oldMotion;
    const rightMotion=Number.isFinite(value.windowMotionPassenger)?clamp(value.windowMotionPassenger,-1,1):oldMotion;
    t.windowMotionDriver=value.windowMotionKnown?leftMotion:leftMotion||(!rightMotion?oldMotion:0);
    t.windowMotionPassenger=value.windowMotionKnown?rightMotion:rightMotion||(!leftMotion?oldMotion:0);
    const sign=v=>Math.abs(v)>.025?Math.sign(v):0,l=sign(t.windowMotionDriver),r=sign(t.windowMotionPassenger);
    if(value.windowSync){this.motorClickL=this.motorClickR=0;this.p.windowMotionDriver=t.windowMotionDriver;this.p.windowMotionPassenger=t.windowMotionPassenger;}
    else{if(l!==this.lastMotorL)this.motorClickL=l?(this.lastMotorL?.72:1):.55;
      if(r!==this.lastMotorR)this.motorClickR=r?(this.lastMotorR?.72:1):.55;}
    this.lastMotorL=l;this.lastMotorR=r;
    if(Number.isFinite(value.transmit))t.transmit=clamp(value.transmit);
    if(Number.isFinite(value.meshBand))t.meshBand=clamp(value.meshBand,100,1700);
    if(Number.isFinite(value.bodyAx))t.bodyAx=clamp(value.bodyAx,-1,1);
    if(Number.isFinite(value.bodyAy))t.bodyAy=clamp(value.bodyAy,-1,1);
    const currentGear=Math.round(t.gear);
    const shiftSeq=Number.isFinite(value.shiftSeq)?value.shiftSeq:null;
    const shifted=shiftSeq!==null&&this.lastShiftSeq!==null?shiftSeq>this.lastShiftSeq:this.lastGear!==null&&currentGear!==this.lastGear;
    if(shifted&&this.shiftCooldown<=0){
      this.shiftAmp=t.speed>1||value.pedal>.1?1:.37;
      this.shiftPhase=0;this.shiftCooldown=.08;this.shiftHz=78+8*this.seed2/4294967296;
    }
    this.lastGear=currentGear;this.lastShiftSeq=shiftSeq;
    const pulse=t.signalPulse>.5;
    if(t.signalActive>.5&&this.lastSignal!==null&&pulse!==this.lastSignal)this.relayAmp=pulse?1:.72;
    this.lastSignal=pulse;
    const bumped=t.bump>.30;
    if(bumped&&!this.lastBump&&this.bumpCooldown<=0){this.bumpAmp=t.bump;this.bumpCooldown=.18;}
    this.lastBump=bumped;
  }
  render(left,right){
    const n=left.length,t=this.t,p=this.p,sr=this.sr,m=this.memory;
    if(!n)return;
    const approach=1-Math.exp(-n/(sr*.045)),cam=1-Math.exp(-n/(sr*.18));
    for(const k of ['speed','slide','depth','rough','bias','contact','powder','grip','suspension','windSpeed','gust','wiper','wetness','transmit','meshBand','bodyAx','bodyAy','ice','packed','archL','archR','windowOpen','windowDriver','windowPassenger','windowMotion','windowMotionDriver','windowMotionPassenger','washer'])p[k]+=(t[k]-p[k])*approach;
    p.external+=(t.external-p.external)*cam;
    const ext=p.external,opening=p.windowOpen,outsideMix=ext+(1-ext)*opening*.68,roll=clamp(p.speed/27),wind=clamp(p.windSpeed/62);
    // Contact forces drive the snow crush and scrub. No dry squeal oscillator,
    // no powder from an unloaded wheel, and no new oscillator/sample assets.
    const grainRate=(p.speed*(2.1+2.8*p.depth)+50*p.slide)*p.contact*(.65+.65*p.powder+.40*p.packed)*(1-.72*p.ice);
    const gritAmp=(.018+.046*p.depth+.060*p.powder+.028*p.rough+.025*p.packed)*(roll+.6*p.slide)*p.contact;
    const tireAmp=((.09+.12*p.depth)*Math.sqrt(roll)+.21*p.slide)*p.contact;
    const windAmp=(.007+.19*wind**1.55)*(1+.22*p.gust*wind);
    const snow1=alpha(220+400*p.depth+100*roll+250*p.ice,sr);
    const snow2=alpha(1570+1800*p.slide-450*p.depth+260*p.grip+1850*p.ice+320*p.packed,sr);
    const wind1=alpha(50+85*wind,sr),wind2=alpha(420+880*wind,sr);
    const glassL=alpha(lerp(980,11200,ext+(1-ext)*p.windowDriver*.73),sr),glassR=alpha(lerp(980,11200,ext+(1-ext)*p.windowPassenger*.73),sr);
    const chassisLow=alpha(39,sr),chassisHigh=alpha(178+28*p.depth,sr);
    const roadThrum=((.32+.42*p.depth)*Math.sqrt(roll)+.28*p.slide)*p.contact+.13*p.suspension;
    const settle=-Math.expm1(-n/(sr*.24));
    this.slowAx+=(p.bodyAx-this.slowAx)*settle;this.slowAy+=(p.bodyAy-this.slowAy)*settle;
    // Tiny trim movement on a change of chassis load, not a permanent drone
    // proportional to speed or cornering force. Constant acceleration settles.
    const flex=Math.min(1,Math.abs(p.bodyAx-this.slowAx)+.83*Math.abs(p.bodyAy-this.slowAy))*clamp(p.speed/2);
    const flexAmp=.034*flex*lerp(1,.17,ext),flexBand=alpha(270,sr);
    const meshLo=alpha(.65*p.meshBand,sr),meshHi=alpha(1.48*p.meshBand,sr);
    const gearAmp=.046*p.transmit*lerp(1,.44,ext);
    const rub1=alpha(280+160*p.wetness,sr),rub2=alpha(1280+520*p.wetness,sr);
    const rubAmp=.055*p.wiper*(.60+.40*(1-p.wetness))*lerp(1,.17,ext);
    const dampShift=Math.exp(-1/(.034*sr)),dampBump=Math.exp(-1/(.054*sr));
    const dampGrain=Math.exp(-1/((.0025+.0035*p.depth)*sr));
    const weatherLevel=lerp(.19,1,outsideMix);
    const archDamp=Math.exp(-1/(.012*sr)),relayDamp=Math.exp(-1/(.012*sr));
    const vents=windowVentilation(p.windowDriver,p.windowPassenger,p.windSpeed,ext);
    const motorL=.050*Math.abs(p.windowMotionDriver)*lerp(1,.32,ext),motorR=.050*Math.abs(p.windowMotionPassenger)*lerp(1,.32,ext);
    const motorStepL=(p.windowMotionDriver<0?184:218)/sr,motorStepR=(p.windowMotionPassenger<0?184:218)/sr;
    const motorClickDamp=Math.exp(-1/(.017*sr));
    const washerAmp=.035*p.washer*lerp(1,.45,ext);
    const archRateL=105*p.archL,archRateR=105*p.archR;
    const archAmpL=.12*p.archL,archAmpR=.12*p.archR;
    const motorBand=alpha(450,sr),relayBand=alpha(2200,sr),washerBand=alpha(3600,sr);
    const leftScrub=1-p.bias,rightScrub=1+p.bias,shiftStep=this.shiftHz*TAU/sr;
    let seed=this.seed,seed2=this.seed2,shift=this.shiftAmp,phase=this.shiftPhase,grain=this.grain,bump=this.bumpAmp,relay=this.relayAmp,archL=this.archGrainL,archR=this.archGrainR;
    let motorPhaseL=this.motorPhaseL,motorPhaseR=this.motorPhaseR,motorClickL=this.motorClickL,motorClickR=this.motorClickR;
    for(let i=0;i<n;i++){
      seed=rngNext(seed);seed2=rngNext(seed2);
      const white=seed*4.656612873077393e-10-1,whiteR=seed2*4.656612873077393e-10-1;
      m[0]+=(white-m[0])*snow1;m[1]+=(white-m[1])*snow2;
      m[2]+=(whiteR-m[2])*snow1;m[3]+=(whiteR-m[3])*snow2;
      m[4]+=(white-m[4])*wind1;m[5]+=(white-m[5])*wind2;
      m[6]+=(whiteR-m[6])*wind1;m[7]+=(whiteR-m[7])*wind2;
      if(seed < grainRate/sr*4294967296)grain=.55+.45*Math.abs(whiteR);
      grain*=dampGrain;
      const grit=grain*gritAmp;
      if(seed<archRateL/sr*4294967296)archL=.55+.45*Math.abs(whiteR);
      if(seed2<archRateR/sr*4294967296)archR=.55+.45*Math.abs(white);
      archL*=archDamp;archR*=archDamp;
      const roadL=(m[1]-m[0])*(tireAmp+grit)*leftScrub+(m[5]-m[4])*windAmp+archL*archAmpL*(m[1]-m[0]);
      const roadR=(m[3]-m[2])*(tireAmp+grit)*rightScrub+(m[7]-m[6])*windAmp+archR*archAmpR*(m[3]-m[2]);
      shift*=dampShift;phase+=shiftStep;if(phase>=TAU)phase-=TAU;
      // Brief fixed-frequency gearbox clack, NOT a repeating combustion tone.
      const clack=shift*(.075*Math.sin(phase)+.034*(m[3]-m[2]))*lerp(.55,1,ext);
      const mid=(white+whiteR)*.5;
      m[8]+=(mid-m[8])*chassisHigh;m[9]+=(mid-m[9])*chassisLow;
      bump*=dampBump;
      m[14]+=(mid-m[14])*meshLo;m[15]+=(mid-m[15])*meshHi;m[16]+=(mid-m[16])*flexBand;
      const shell=(m[8]-m[9])*(roadThrum+.23*bump)*lerp(1,.28,ext)
        +(m[15]-m[14])*gearAmp+(m[16]-m[8])*flexAmp;
      // A restrained rubber-on-glass noise carried by actual blade motion;
      // no independent wiper clock or repeating prerecorded click.
      m[12]+=(mid-m[12])*rub1;m[13]+=(mid-m[13])*rub2;
      const wipe=(m[13]-m[12])*rubAmp;
      m[17]+=(mid-m[17])*motorBand;m[18]+=(mid-m[18])*relayBand;m[19]+=(mid-m[19])*washerBand;
      relay*=relayDamp;
      const accessories=washerAmp*(m[19]-m[12])+relay*.085*(m[18]-m[17])*lerp(1,.15,ext);
      // Small mechanical armature whirr mixed to the measured side, with a
      // bounded switch/stop detent. No repeated sample or independent timer.
      motorPhaseL=(motorPhaseL+motorStepL)%1;motorPhaseR=(motorPhaseR+motorStepR)%1;
      motorClickL*=motorClickDamp;motorClickR*=motorClickDamp;
      const motorNoise=m[17]-m[9],motorTransient=(m[18]-m[17])*.043*lerp(1,.32,ext);
      const leftMotor=motorL*(motorNoise+.12*(1-4*Math.abs(motorPhaseL-.5)))+motorClickL*motorTransient;
      const rightMotor=motorR*(motorNoise+.12*(1-4*Math.abs(motorPhaseR-.5)))+motorClickR*motorTransient;
      // Wind shear sneaks in through the open strip; a cracked single pane
      // buffets, while cross-ventilation relieves low-frequency pressure.
      const leftVent=.096*vents.ventL*(m[5]-m[4])+.072*vents.buffetL*m[4];
      const rightVent=.096*vents.ventR*(m[7]-m[6])+.072*vents.buffetR*m[6];
      const cabinRoad=(roadL+roadR)*.46;
      const l=shell+clack+wipe+accessories+leftMotor+.24*rightMotor+leftVent+.18*rightVent+weatherLevel*lerp(cabinRoad+.08*roadL,roadL,outsideMix);
      const r=shell+clack+wipe+accessories+rightMotor+.24*leftMotor+rightVent+.18*leftVent+weatherLevel*lerp(cabinRoad+.08*roadR,roadR,outsideMix);
      m[10]+=(l-m[10])*glassL;m[11]+=(r-m[11])*glassR;
      left[i]=clip(right?m[10]:(m[10]+m[11])*.5);
      if(right)right[i]=clip(m[11]);
    }
    this.shiftAmp=shift;this.shiftPhase=phase;this.grain=grain;this.seed=seed;this.seed2=seed2;
    this.relayAmp=relay;this.archGrainL=archL;this.archGrainR=archR;
    this.motorPhaseL=motorPhaseL;this.motorPhaseR=motorPhaseR;this.motorClickL=motorClickL;this.motorClickR=motorClickR;
    this.bumpAmp=bump;this.bumpCooldown=Math.max(0,this.bumpCooldown-n/sr);this.shiftCooldown=Math.max(0,this.shiftCooldown-n/sr);
  }
}
