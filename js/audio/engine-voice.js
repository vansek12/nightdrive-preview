import {clamp,firingHz} from './drive-state.js';

const TAU=Math.PI*2;
const lerp=(a,b,t)=>a+(b-a)*t;
const BASE_RPM=1200,CYCLES=16;
const rand=s=>(Math.imul(s,1664525)+1013904223)>>>0;

// Original synthesized combustion pressure, not a recording. The two
// five-cylinder banks share one 720-degree crank. Cylinder amplitudes and
// acoustic travel times differ; stochastic cycle variation is bounded and
// never creates the static beating of separately detuned oscillators.
const cylinders=Object.freeze([
  {bank:0,amp:.97,arrival:.0015},{bank:1,amp:.96,arrival:.0032},
  {bank:0,amp:1.04,arrival:.0004},{bank:1,amp:.91,arrival:.0043},
  {bank:0,amp:.94,arrival:.0018},{bank:1,amp:1.06,arrival:.0029},
  {bank:0,amp:1.08,arrival:.0008},{bank:1,amp:1.01,arrival:.0044},
  {bank:0,amp:.99,arrival:.0016},{bank:1,amp:1.02,arrival:.0036},
]);
export function combustionPattern(cylinderCount=10){
  const count=cylinderCount===6?6:10;
  const events=[[],[]];let seed=0x5F85E60;
  for(let cyc=0;cyc<CYCLES;cyc++)for(let cylinder=0;cylinder<count;cylinder++){
    const c=cylinders[cylinder];seed=rand(seed);const ampJitter=(seed/4294967296-.5)*.24;
    seed=rand(seed);const jitter=(seed/4294967296-.5)*.0024;
    events[c.bank].push({phase:cyc+(count===10?cylinder*.1:cylinder/count)+c.arrival+jitter,amp:c.amp*(1+ampJitter)});
  }
  return events;
}

/**
 * Pressure wave with a finite opening ramp, combustion pulse, blowdown
 * decay and expansion rarefaction. Rounded waveform removes the sharp
 * static saw discontinuity. A low-pass windowed-sinc then band-limits the
 * template for all playable pitches (bank resonance comes after resampling).
 */
function pulseShape(width,closing,sr,maxPitch,cycleSize){
  const n=Math.ceil(width*cycleSize),rise=closing>3.2?.067:.13,pressure=new Float64Array(n);
  for(let i=0;i<n;i++){
    const t=i/Math.max(1,n-1),attack=t<rise?Math.sin(Math.PI/2*t/rise)**2:1;
    const tail=Math.exp(-closing*t),rarefaction=(closing>3.2?.21:.46)*Math.sin(Math.PI*t)**2;
    pressure[i]=attack*(tail*(1-t)**1.25-rarefaction)*(Math.sin(Math.PI*t)**.21);
  }
  // 57 tap Blackman-windowed sinc. On pitch-up to 9000rpm the cutoff
  // remains < 0.38 × output sample rate. Zero padded, including attack.
  const k=28,fc=.36/maxPitch,kernel=new Float64Array(2*k+1);let unity=0;
  for(let j=-k;j<=k;j++){
    const u=j/k,w=.42+.5*Math.cos(Math.PI*u)+.08*Math.cos(2*Math.PI*u);
    const v=w*(j===0?2*fc:Math.sin(TAU*fc*j)/(Math.PI*j));
    kernel[j+k]=v;unity+=v;
  }
  const out=new Float64Array(n+2*k);
  for(let j=0;j<out.length;j++){
    let sum=0;for(let tap=0;tap<kernel.length;tap++){
      const i=j-tap;if(i>=0&&i<n)sum+=pressure[i]*kernel[tap];
    }
    out[j]=sum/unity;
  }
  return {samples:out,offset:k};
}
export function generateCombustionBanks(sr=48000,cylinderCount=10) {
  sr=clamp(Number.isFinite(sr)?sr:48000,8000,96000);
  const cycleSize=Math.round(sr*120/BASE_RPM),actualBase=120*sr/cycleSize,len=cycleSize*CYCLES;
  const pattern=combustionPattern(cylinderCount),maxPitch=9000/actualBase;
  const widths=[.096,.037],damping=[2.45,3.8],buffers=[];
  for(let bank=0;bank<2;bank++)for(let load=0;load<2;load++){
    const width=widths[load]*(bank===0?1:.94);
    const pulse=pulseShape(width,damping[load]*(bank===0?1:1.08),sr,maxPitch,cycleSize);
    const wave=new Float32Array(len);
    for(const ev of pattern[bank]){
      const position=ev.phase*cycleSize-pulse.offset;
      const i0=Math.floor(position),frac=position-i0;
      for(let j=0;j<pulse.samples.length;j++){
        const i=(i0+j+len)%len,amp=ev.amp*pulse.samples[j];
        wave[i]+=amp*(1-frac);wave[(i+1)%len]+=amp*frac;
      }
    }
    let mean=0,peak=0;for(const x of wave)mean+=x/len;
    for(let i=0;i<len;i++){wave[i]-=mean;peak=Math.max(peak,Math.abs(wave[i]));}
    for(let i=0;i<len;i++)wave[i]*=.9/Math.max(.001,peak);
    buffers.push(wave);
  }
  return {buffers,sampleRate:sr,cycleSize,baseRPM:actualBase,cycles:CYCLES};
}
export function engineTargets(p,cylinderCount=10) {
  const six=cylinderCount===6,hz=six?firingHz(p.rpm)*.6:firingHz(p.rpm),pedal=clamp(Number.isFinite(p.load)?p.load:p.pedal);
  const torqueCut=1-.86*p.shifting,limiter=1-.84*p.cut,load=pedal*torqueCut*limiter;
  const openness=p.external?1:clamp(p.windowOpen??0)*.55;
  const rev=clamp((p.rpm-800)/7450),overrun=clamp((p.rpm-1450)/4300)*(1-pedal);
  return {
    hz,rpm:hz*(six?20:12),
    // At higher load the short, hotter combustion pulse is more prominent,
    // but no phase reset or independent detuning is involved.
    morph:clamp(.10+.74*load+.16*rev),
    cutoff:550+1280*rev+load*(1870+5100*rev),
    pipeCenter:355+485*rev+160*load,
    intakeCenter:840+1230*rev+410*load,
    raspCenter:1420+2260*rev+450*load,
    cabinCutoff:lerp(980+2250*rev+940*load,13500,openness),
    gain:(.27+.54*load+.19*rev+.13*overrun)*(0.42+.58*torqueCut)*(0.48+.52*limiter)*(p.engineActive===0?0:1),
    bodyGain:.34+.20*(1-rev)+.10*overrun,
    pipeGain:.48+.24*load+.16*rev,
    intakeGain:.05+.20*load+.48*rev*load,
    raspGain:.018+.10*load+.49*rev**1.25*load,
    pressureGain:.68+.39*load+.12*rev,
    breathGain:.011+.058*overrun+load*(.04+.095*rev),
    perspective:lerp(.68,1,openness),
  };
}
export function exhaustCurve(size=2049){
  // Mild pressure saturation, continuous odd function avoids dc offset and
  // alias-prone hard clipping. Resonances are deliberately not overdriven.
  return Float32Array.from({length:size},(_,i)=>Math.tanh(2.05*(2*i/(size-1)-1))/1.43);
}
function noiseBuffer(ctx){
  const buf=ctx.createBuffer(1,Math.floor(ctx.sampleRate*2.7),ctx.sampleRate),d=buf.getChannelData(0);
  let seed=0x6B33D4,low=0;
  for(let i=0;i<d.length;i++){seed=rand(seed);const white=seed*4.656612873077393e-10-1;low+=(white-low)*.09;d[i]=.74*white+.26*low;}
  const ramp=Math.min(192,d.length>>3);
  for(let i=0;i<ramp;i++){d[i]*=i/ramp;d[d.length-1-i]*=i/ramp;}
  return buf;
}
export function createEngineVoice(ctx,out,cylinderCount=10){
  const nodes=[],sources=[];
  const attach=node=>{nodes.push(node);return node;};
  const gain=(v,dest)=>{const a=attach(ctx.createGain());a.gain.value=v;a.connect(dest);return a;};
  const filter=(type,hz,q,dest)=>{const f=attach(ctx.createBiquadFilter());f.type=type;f.frequency.value=hz;f.Q.value=q;f.connect(dest);return f;};
  const perspective=gain(.68,out),cabin=filter('lowpass',980,.45,perspective);
  const power=gain(.23,cabin),shift=gain(1,power);
  const exhaust=attach(ctx.createWaveShaper());exhaust.curve=exhaustCurve();
  try{exhaust.oversample='2x';}catch{}
  exhaust.connect(shift);
  const throttleFilter=filter('lowpass',550,.62,exhaust);
  const pipeGain=gain(.48,throttleFilter),pipe=filter('bandpass',355,.88,pipeGain);
  const bodyGain=gain(.54,throttleFilter),body=filter('lowpass',215,.6,bodyGain);
  const direct=gain(.64,throttleFilter),intakeGain=gain(.05,throttleFilter);
  const intake=filter('bandpass',840,.92,intakeGain);
  const raspGain=gain(.018,throttleFilter),rasp=filter('bandpass',1420,.88,raspGain);
  const pressure=gain(.68,direct);
  pressure.connect(body);pressure.connect(pipe);pressure.connect(intake);pressure.connect(rasp);
  // Shared synthesized aspiration: broadband flow, not a constant
  // independent pitched tone. Relative strength follows real throttle.
  const breathGain=gain(.009,shift),breath=filter('bandpass',1050,.57,breathGain);
  const grain=attach(ctx.createBufferSource());grain.buffer=noiseBuffer(ctx);grain.loop=true;
  grain.connect(breath);sources.push(grain);
  const sample=generateCombustionBanks(ctx.sampleRate,cylinderCount),morphGains=[],bankSources=[];
  for(let i=0;i<sample.buffers.length;i++){
    const wave=sample.buffers[i],buffer=ctx.createBuffer(1,wave.length,sample.sampleRate);
    buffer.getChannelData(0).set(wave);
    const source=attach(ctx.createBufferSource());source.buffer=buffer;source.loop=true;
    source.playbackRate.value=800/sample.baseRPM;
    const level=gain((i%2===0?.9:.1)*(i<2?.56:.44),pressure);
    source.connect(level);morphGains.push(level);sources.push(source);bankSources.push(source);
  }
  // Identical start time and playback rate keep the two pressure banks
  // locked through the whole drive, including mobile fallback.
  const at=ctx.currentTime;for(const source of sources)source.start(at);
  let dead=false,lastGear=null;
  const slew=(param,value,k=.05)=>param.setTargetAtTime(value,ctx.currentTime,k);
  return {
    sourceCount:sources.length,bufferBytes:sample.buffers.reduce((bytes,w)=>bytes+w.length*4,0)+Math.floor(ctx.sampleRate*2.7)*4,
    setState(p){
      if(dead)return;const t=engineTargets(p,cylinderCount);
      for(const src of bankSources)slew(src.playbackRate,t.rpm/sample.baseRPM,.026);
      for(let i=0;i<morphGains.length;i++)slew(morphGains[i].gain,(i%2===0?1-t.morph:t.morph)*(i<2?.56:.44),.049);
      const safe=x=>Math.min(x,ctx.sampleRate*.42);
      slew(throttleFilter.frequency,safe(t.cutoff),.058);slew(pipe.frequency,safe(t.pipeCenter),.07);
      slew(intake.frequency,safe(t.intakeCenter),.07);
      slew(rasp.frequency,safe(t.raspCenter),.072);slew(raspGain.gain,t.raspGain,.055);slew(pressure.gain,t.pressureGain,.045);
      slew(breath.frequency,safe(t.intakeCenter+250),.10);slew(breathGain.gain,t.breathGain,.068);
      slew(bodyGain.gain,t.bodyGain,.08);slew(pipeGain.gain,t.pipeGain,.08);
      slew(intakeGain.gain,t.intakeGain,.07);slew(cabin.frequency,safe(t.cabinCutoff),.15);
      slew(power.gain,t.gain,.045);slew(perspective.gain,t.perspective,.15);
      if(lastGear!==null&&p.gear!==lastGear){
        const now=ctx.currentTime;shift.gain.cancelScheduledValues(now);
        shift.gain.setTargetAtTime(.35,now,.009);
        shift.gain.setTargetAtTime(1,now+.037,.057);
      }
      lastGear=p.gear;
    },
    dispose(){
      if(dead)return;dead=true;
      for(const src of sources)try{src.stop();}catch{}
      for(const n of nodes)n.disconnect();
    }
  };
}
