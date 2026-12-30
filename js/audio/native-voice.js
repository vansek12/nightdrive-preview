import {clamp,windowVentilation} from './drive-state.js';

// Native fallback for ROAD sound only. The actual engine-voice.js graph is
// unchanged even when AudioWorklet isn't supported.
export function createNativeRoadVoice(ctx,out) {
  const nodes = [];
  const gain=(v,dest)=>{const a=ctx.createGain();a.gain.value=v;a.connect(dest);nodes.push(a);return a;};
  const filter=(kind,hz,dest)=>{const f=ctx.createBiquadFilter();f.type=kind;f.frequency.value=hz;f.Q.value=0.56;f.connect(dest);nodes.push(f);return f;};
  const perspective=gain(.41,out), cabin=filter('lowpass',1000,perspective);
  // Reuse the native backend's single stereo noise buffer. On devices with a
  // stereo panner, place local wind and motor at the measured opening side.
  const pan=dest=>{if(typeof ctx.createStereoPanner!=='function')return null;const p=ctx.createStereoPanner();p.pan.value=0;p.connect(dest);nodes.push(p);return p;};
  const noise=ctx.createBuffer(2,Math.max(1,Math.floor(ctx.sampleRate*1.6)),ctx.sampleRate);
  let seed=0x613008;
  for(let ch=0;ch<2;ch++){
    const data=noise.getChannelData(ch);
    for(let i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[i]=seed*4.656612873077393e-10-1;}
    const blend=Math.min(128,data.length>>2);
    for(let j=0;j<blend;j++)data[data.length-blend+j]*=1-(j+1)/blend;
    for(let j=0;j<blend;j++)data[j]*=j/blend;
  }
  const hiss=ctx.createBufferSource();hiss.buffer=noise;hiss.loop=true;
  const tire=gain(0,cabin),tireBand=filter('bandpass',980,tire);
  const wind=gain(0.006,cabin),windBand=filter('lowpass',430,wind);
  const ventPan=pan(cabin),vent=gain(0,ventPan??cabin),ventBand=filter('lowpass',1500,vent);
  const buffetPan=pan(cabin),buffet=gain(0,buffetPan??cabin),buffetBand=filter('lowpass',110,buffet);
  const chassis=gain(0,cabin),chassisBand=filter('bandpass',125,chassis);
  const clack=gain(0,cabin),clackBand=filter('bandpass',720,clack);
  const rub=gain(0,cabin),rubBand=filter('bandpass',970,rub);
  const bump=gain(0,cabin),bumpBand=filter('bandpass',125,bump);
  // Same broadband contact as the worklet; reuse its one noise source (no new oscillator).
  const mesh=gain(0,cabin),meshBand=filter('bandpass',380,mesh),flex=gain(0,cabin),flexBand=filter('bandpass',235,flex);
  const arch=gain(0,cabin),archBand=filter('bandpass',1530,arch);
  const motorPan=pan(cabin),motor=gain(0,motorPan??cabin),motorBand=filter('bandpass',450,motor);
  const washer=gain(0,cabin),washerBand=filter('bandpass',2500,washer);
  const relay=gain(0,cabin),relayBand=filter('bandpass',1800,relay);
  hiss.connect(archBand);hiss.connect(ventBand);hiss.connect(buffetBand);hiss.connect(motorBand);hiss.connect(washerBand);hiss.connect(relayBand);
  hiss.connect(meshBand);hiss.connect(flexBand);hiss.connect(tireBand);hiss.connect(windBand);hiss.connect(chassisBand);hiss.connect(clackBand);hiss.connect(rubBand);hiss.connect(bumpBand);hiss.start();
  let dead=false,lastGear=null,lastBump=false,nextShift=0,nextBump=0,lastAt=ctx.currentTime,slowAx=0,slowAy=0,lastShiftSeq=null,lastSignal=null,lastMotorL=0,lastMotorR=0;
  const go=(param,value,k=.05)=>param.setTargetAtTime(value,ctx.currentTime,k);
  return {
    sourceCount:1,bufferBytes:Math.floor(ctx.sampleRate*1.6)*2*4,
    setState(p) {
      if(dead)return;
      const contact=p.contact??1,powder=p.powder??0,windSpeed=p.windSpeed??p.speed,gust=p.gust??0;
      const opening=clamp(p.windowOpen??0),perspectiveMix=p.external?1:opening*.68;
      const wet=p.wetness??0,wiper=p.wiper??0,suspension=p.suspension??0,bumped=(p.bump??0)>.30;
      go(tire.gain,((.045+.075*p.depth+.036*powder)*clamp(p.speed/20)+.12*p.slide)*contact);
      go(tireBand.frequency,1250-460*p.depth+650*p.slide+100*(p.grip??.35)+1400*(p.ice??0)+240*(p.packed??0));
      go(arch.gain,.04*Math.max(p.archL??0,p.archR??0));
      const legacyMotion=clamp(p.windowMotion??0),motorL=p.windowMotionKnown?(p.windowMotionDriver??0):(p.windowMotionDriver||(!p.windowMotionPassenger?legacyMotion:0)),motorR=p.windowMotionKnown?(p.windowMotionPassenger??0):(p.windowMotionPassenger||(!p.windowMotionDriver?legacyMotion:0));
      const motorGain=.046*Math.max(Math.abs(motorL),Math.abs(motorR))*(p.external?.32:1);
      const motorSide=clamp((Math.abs(motorR)-Math.abs(motorL))/Math.max(.05,Math.abs(motorL)+Math.abs(motorR)),-1,1);
      if(motorPan&&(motorL||motorR||p.windowSync))go(motorPan.pan,motorSide*.8,.035);
      go(motorBand.frequency,(motorL+motorR<0?390:480),.035);
      const sign=v=>Math.abs(v)>.025?Math.sign(v):0,l=sign(motorL),r=sign(motorR),changed=l!==lastMotorL||r!==lastMotorR;
      if(changed&&!p.windowSync){const at=ctx.currentTime;motor.gain.cancelScheduledValues(at);
        motor.gain.setTargetAtTime(motorGain+((l||r)?.032:.019)*(p.external?.32:1),at,.003);
        motor.gain.setTargetAtTime(motorGain,at+.013,.018);
      }else if(p.windowSync){motor.gain.cancelScheduledValues(ctx.currentTime);go(motor.gain,motorGain,.012);}
      else go(motor.gain,motorGain,.030);
      lastMotorL=l;lastMotorR=r;
      go(washer.gain,.034*(p.washer??0)*(p.external?.45:1));
      go(wind.gain,.006+.12*clamp(windSpeed/60)**1.5*(1+.20*gust));
      const {ventL,ventR,buffetL,buffetR}=windowVentilation(p.windowDriver??opening,p.windowPassenger??opening,windSpeed,p.external);
      const place=(a,b)=>clamp((b-a)/Math.max(.001,a+b),-1,1)*.86;
      go(vent.gain,.11*Math.max(ventL,ventR),.055);go(ventBand.frequency,820+1300*clamp(windSpeed/62),.09);
      go(buffet.gain,.095*Math.max(buffetL,buffetR),.08);
      if(ventPan)go(ventPan.pan,place(ventL,ventR),.06);if(buffetPan)go(buffetPan.pan,place(buffetL,buffetR),.08);
      go(chassis.gain,((.12+.19*p.depth)*Math.sqrt(clamp(p.speed/27))+.061*p.slide)*contact+.08*suspension);
      go(cabin.frequency,970+(10900-970)*perspectiveMix,.14);
      go(perspective.gain,.41+.59*perspectiveMix,.14);
      go(rubBand.frequency,780+350*wet);go(rub.gain,.045*wiper*(1-.38*wet)*(p.external ? .17 : 1));
      const at=ctx.currentTime,dt=clamp(at-lastAt,0,.2);lastAt=at;
      const ax=p.bodyAx??0,ay=p.bodyAy??0,follow=-Math.expm1(-dt/.24);
      slowAx+=(ax-slowAx)*follow;slowAy+=(ay-slowAy)*follow;
      const strain=clamp(Math.abs(ax-slowAx)+.83*Math.abs(ay-slowAy))*clamp(p.speed/2);
      go(flex.gain,.024*strain*(p.external?.17:1));
      go(meshBand.frequency,p.meshBand??125);go(mesh.gain,.029*(p.transmit??0)*(p.external?.44:1));
      const shiftSeq=Number.isFinite(p.shiftSeq)?p.shiftSeq:null;
      const shifted=shiftSeq!==null&&lastShiftSeq!==null?shiftSeq>lastShiftSeq:lastGear!==null&&p.gear!==lastGear;
      if(shifted&&at>=nextShift){
        nextShift=at+.08;clack.gain.cancelScheduledValues(at);
        clack.gain.setTargetAtTime(.14,at,.004);
        clack.gain.setTargetAtTime(0,at+.017,.024);
      }
      if(bumped&&!lastBump&&at>=nextBump){nextBump=at+.18;bump.gain.cancelScheduledValues(at);bump.gain.setTargetAtTime(.14*clamp(p.bump),at,.009);bump.gain.setTargetAtTime(0,at+.032,.045);}
      const pulse=(p.signalPulse??0)>.5;
      if(p.signalActive&&lastSignal!==null&&pulse!==lastSignal){
        relay.gain.cancelScheduledValues(at);relay.gain.setTargetAtTime((pulse?.12:.08)*(p.external?.15:1),at,.002);
        relay.gain.setTargetAtTime(0,at+.010,.009);
      }
      lastSignal=pulse;lastBump=bumped;lastGear=p.gear;lastShiftSeq=shiftSeq;
    },
    dispose(){
      if(dead)return;dead=true;
      try{hiss.stop();}catch{}hiss.disconnect();
      for(const node of nodes)node.disconnect();
    }
  };
}
