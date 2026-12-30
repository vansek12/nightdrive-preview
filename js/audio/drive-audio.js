import {createStereo} from './stereo.js';
import {createTrafficPass} from './traffic-pass.js';
import {driveSoundState} from './drive-state.js';
import {createNativeRoadVoice} from './native-voice.js';
import {createEngineVoice} from './engine-voice.js';
import {createAdaptiveEngine} from './recorded-voice.js';

// Pre-scale mixed pressure by half; the curve therefore knows ±2 full-scale
// input values and is exactly linear at ordinary listening levels. Only large
// combined exhaust/snow transients meet the soft knee, not a hard speaker clip.
export function mixLimiterCurve(size=4097){
  return Float32Array.from({length:size},(_,i)=>{
    const x=4*i/(size-1)-2,a=Math.abs(x);
    return Math.sign(x)*(a<=.72?a:.72+.22*Math.tanh((a-.72)/.22));
  });
}

// Original non-musical foley: low chassis thump, wood/snow and sheet-metal
// crunch, then brief trim rattles. No new asset requests or audio context.
export const CRASH_IMPACT_SECONDS=.78;
export function renderCrashImpact(sampleRate=48000,external=false){
  const sr=Number.isFinite(sampleRate)?Math.max(8000,Math.min(192000,sampleRate)):48000;
  const n=Math.ceil(sr*CRASH_IMPACT_SECONDS),left=new Float32Array(n),right=new Float32Array(n);
  const tau=Math.PI*2,alpha=hz=>1-Math.exp(-tau*hz/sr),aBody=alpha(195),aCrunch=alpha(external?4600:2100),aMids=alpha(780);
  let seed=0x9d1c5a71,body=0,crunch=0,mids=0,side=0;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2147483648-1;};
  const burst=(t,at,decay)=>t>=at?Math.exp(-(t-at)/decay)*Math.min(1,(t-at)/.0018):0;
  for(let i=0;i<n;i++){
    const t=i/sr,u=noise(),w=noise();body+=(u-body)*aBody;crunch+=(u-crunch)*aCrunch;mids+=(u-mids)*aMids;side+=(w-side)*aCrunch;
    const attack=Math.min(1,t/.002),end=Math.min(1,Math.max(0,(CRASH_IMPACT_SECONDS-t)/.045));
    const shell=(.47*Math.sin(tau*49*t)*Math.exp(-t/.072)+.18*Math.sin(tau*106*t)*Math.exp(-t/.045)+.072*Math.sin(tau*166*t)*Math.exp(-t/.03))*Math.min(1,t/.004);
    const crush=burst(t,0,.074)+.48*burst(t,.024,.048)+.24*burst(t,.067,.041);
    const rattle=.30*burst(t,.113,.025)+.24*burst(t,.189,.023)+.13*burst(t,.307,.037)+.07*burst(t,.442,.032);
    const middle=(crunch-body)*(.92*crush+.58*rattle)+body*(.75*Math.exp(-t/.097)+.25*rattle);
    const sharp=(crunch-mids)*(.28*crush+.34*rattle)*(external?1.2:.67);
    // Subtle cabin/body bump near .24 s aligns with the fixed head-contact beat.
    // It is much softer than the collision itself and absent outside the car.
    const head=t-.24,secondary=!external&&head>=0?.16*Math.sin(tau*68*head)*burst(t,.24,.027):0;
    const mono=(shell*(external?.70:1)+middle+sharp+secondary)*attack*end;
    const spread=side*(.20*crush+.22*rattle)*attack*end*(external?1:.62);
    left[i]=Math.tanh((mono+spread)*1.13)*.94;right[i]=Math.tanh((mono-spread)*1.13)*.94;
  }
  return [left,right];
}
export function crashImpactGain(speed){
  if(!Number.isFinite(speed)||speed<=0)return 0;
  // Contact velocity is in m/s. Strong impacts saturate at listening-safe gain.
  return .25+.78*Math.sqrt(Math.max(0,Math.min(1,speed/27)));
}

/**
 * One per driving session. Silent and allocation-light until an intentional
 * key or pointer gesture. A missing audio device must never stop the car.
 * Methods change only this game's own AudioContext, never system audio.
 */
export function createDriveAudio({host=globalThis, page=host.document, vehicleId='m5'}={}) {
  const selected=vehicleId==='m2'?'m2':'m5';
  let ctx=null, master=null, headroom=null, limiter=null, engine=null, voice=null, pending=null, backend='waiting';
  let forest=null,forestEnabled=true,traffic=null,impactMaster=null,impactSource=null,impactGain=0,impactConsumed=false,impactCount=0;
  const impactBuffers=new Map();
  let volume=1, disposed=false, activated=false, muted=false, paused=false, musicMenu=false, focused=true, timer=0, elapsed=0;
  let latest=null, latestAcoustic=null, external=false, lastGear=null, lastShift=null,lastPulse=null,lastSignal=null,lastWasher=null, lastWindowL=0,lastWindowR=0,wakePending=null;
  const isHidden=()=>Boolean(page?.hidden)||!focused;
  const allowed=()=>!disposed&&activated&&!muted&&volume>0&&!isHidden();
  const live=()=>allowed()&&!paused;
  const musicLive=()=>allowed()&&(!paused||musicMenu);
  const impactLive=()=>allowed()&&Boolean(impactSource);
  function releaseImpact(stop=true){
    if(!impactSource)return;
    const source=impactSource;impactSource=null;source.onended=null;
    if(stop)try{source.stop();}catch{}
    try{source.disconnect();}catch{}
  }
  const stereo=createStereo({host,connect(){return {ctx,output:headroom};}});
  const on=(t,k,f)=>t?.addEventListener?.(k,f), off=(t,k,f)=>t?.removeEventListener?.(k,f);
  const ctl=()=>driveSoundState(latest??{},external,latestAcoustic);
  const clearNap=()=>{if(timer){host.clearTimeout(timer);timer=0;}};
  function level() {
    if(!allowed())releaseImpact();
    stereo.setOutput(musicLive()&&!!ctx,volume);
    if(!ctx||!master) return;
    forest?.setAudible(forestEnabled&&live());
    const gain=master.gain, at=ctx.currentTime;
    gain.cancelScheduledValues(at);
    gain.setTargetAtTime(live()?0.92*volume:0,at,live()?0.042:0.018);
    if(impactMaster){const p=impactMaster.gain;p.cancelScheduledValues(at);p.setTargetAtTime(impactLive()?.92*volume*impactGain:0,at,.003);}
  }
  function resume() {
    if(!ctx||ctx.state==='running'||ctx.state==='closed'||wakePending) return;
    try{wakePending=Promise.resolve(ctx.resume()).catch(()=>{}).finally(()=>{wakePending=null;});}catch{}
  }
  function nap() {
    clearNap(); level();
    if(live()||musicLive()||impactLive()||!ctx||ctx.state==='closed') return;
    timer=host.setTimeout(()=>{
      timer=0;
      if(!live()&&!musicLive()&&!impactLive()&&ctx?.state==='running') {
        try{Promise.resolve(ctx.suspend()).then(()=>{if(live()||musicLive()||impactLive())resume();}).catch(()=>{});}catch{}
      }
    },110);
  }
  function workletVoice(node) {
    return {
      sourceCount:1,bufferBytes:0,setState: s=>node.port.postMessage(s),
      dispose(){node.onprocessorerror=null;node.port.postMessage(null);node.disconnect();node.port.close();}
    };
  }
  function fallback(context) {
    if(disposed||ctx!==context) return;
    try {
      voice=createNativeRoadVoice(context,master); backend='native'; voice.setState({...ctl(),windowSync:true}); level();
    } catch {backend=engine?'engine-only':'unavailable';}
  }
  async function setup(context) {
    // The engine graph is instantiated once and runs identically on every
    // browser. Only the ambience route can change after worklet failure.
    try {
      engine=createAdaptiveEngine(context,master,host,selected==='m2'?(c,o)=>createEngineVoice(c,o,6):createEngineVoice,selected);engine.setState(ctl());
    } catch {backend='unavailable';return;}
    if(!context.audioWorklet||typeof host.AudioWorkletNode!=='function') {fallback(context);return;}
    try {
      await context.audioWorklet.addModule(new URL('./drive-processor.js',import.meta.url));
      if(disposed||ctx!==context) return;
      const node=new host.AudioWorkletNode(context,'nightdrive-v10',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2]});
      node.connect(master); voice=workletVoice(node); backend='worklet';
      node.onprocessorerror=()=>{
        // A runtime error silences that processor permanently. Stay playable
        // using the native, bounded fallback rather than retrying each frame.
        if(disposed||backend!=='worklet')return;
        voice?.dispose(); voice=null; fallback(context);
      };
      voice.setState({...ctl(),windowSync:true}); level();
    } catch {fallback(context);}
  }
  function activate(event) {
    if(event?.isTrusted===false||event?.repeat||disposed||isHidden()) return;
    // Touch/pen transient user activation is available at pointerup/touchend,
    // not necessarily pointerdown on iOS. Use a single lazy AudioContext.
    if(event?.type==='pointerdown'&&['touch','pen'].includes(event.pointerType))return;
    activated=true; if((paused&&!musicMenu)||muted||volume<=0)return;
    clearNap();
    if(!ctx) {
      const Context=host.AudioContext??host.webkitAudioContext;
      if(!Context){backend='unavailable';return;}
      try {
        ctx=new Context({latencyHint:'interactive'});master=ctx.createGain();master.gain.value=0;
        headroom=ctx.createGain();headroom.gain.value=.5;
        limiter=ctx.createWaveShaper();limiter.curve=mixLimiterCurve();
        try{limiter.oversample='2x';}catch{}
        master.connect(headroom);headroom.connect(limiter);limiter.connect(ctx.destination);
        impactMaster=ctx.createGain();impactMaster.gain.value=0;impactMaster.connect(headroom);
        // Recorded ambience omitted from the public preview.
      }
      catch {backend='unavailable';return;}
    }
    resume();
    if(!engine&&!pending&&backend!=='unavailable'){
      backend='loading';pending=setup(ctx).finally(()=>{pending=null;});
    }
    level();
  }
  function sync() {
    if(live()) {clearNap();resume();const p=ctl();engine?.setState(p);voice?.setState({...p,windowSync:true});level();}
    else if(musicLive()){clearNap();resume();level();}
    else nap();
  }
  const blur=()=>{focused=false;sync();},focus=()=>{focused=true;sync();};
  on(host,'keydown',activate);on(host,'pointerdown',activate);on(host,'pointerup',activate);on(host,'touchend',activate);
  on(host,'blur',blur);on(host,'focus',focus);on(page,'visibilitychange',sync);
  return {
    stereo,
    // Music player is the only pause surface allowed to preview the stereo.
    // Master driving/engine bus stays muted and background focus still wins.
    setMusicMenu(value){if(disposed)return;const next=Boolean(value);if(musicMenu===next)return;musicMenu=next;if(next&&activated&&!ctx&&allowed())activate();sync();},
    update(dt,state,isExternal=false,acoustic=null) {
      if(disposed) return;
      // Keep references on this thread only. DSP runs on its own clock
      // between updates; upload at ~30 Hz, with immediate gear/camera changes.
      const perspective=Boolean(isExternal), switched=perspective!==external;
      latest=state;latestAcoustic=acoustic; external=perspective;
      if(!engine||!live())return;
      elapsed+=Number.isFinite(dt)?Math.max(0,Math.min(0.25,dt)):0;

      const direction=x=>Math.abs(x??0)>.025?Math.sign(x):0;
      const windowL=direction(acoustic?.windowMotionDriver??acoustic?.windowMotion??acoustic?.windowMovement),windowR=direction(acoustic?.windowMotionPassenger??acoustic?.windowMotion??acoustic?.windowMovement);
      // A genuine motor edge is delivered immediately, without waiting for
      // the normal 30Hz state update. During mute/pause only latest state is
      // retained; `sync()` clears old detents rather than replaying them.
      const event=lastShift!==state?.shiftSeq||lastPulse!==acoustic?.signalPulse||lastSignal!==acoustic?.signalActive||lastWasher!==acoustic?.washerActive||windowL!==lastWindowL||windowR!==lastWindowR;
      if(elapsed+1e-8<1/30&&!switched&&!event&&lastGear===state?.gear)return;
      elapsed=0;lastGear=state?.gear;lastShift=state?.shiftSeq;lastPulse=acoustic?.signalPulse;lastSignal=acoustic?.signalActive;lastWasher=acoustic?.washerActive;lastWindowL=windowL;lastWindowR=windowR;
      if(acoustic?.traffic){traffic??=createTrafficPass(ctx,master);traffic.update(acoustic.traffic,external);}
      else if(traffic){traffic.dispose();traffic=null;}
      const p=ctl();forest?.setScene(external,acoustic?.gust,p.windowOpen);engine.setState(p);voice?.setState(p);
    },
    // A confirmed new collision consumes the event even when muted, unavailable
    // or hidden: never replay an old crash after the next gesture/unmute.
    playCrashImpact({speed,external:isExternal=external}={}) {
      if(disposed||impactConsumed||!crashImpactGain(speed))return false;
      impactConsumed=true;
      if(!allowed()||!ctx||ctx.state!=='running'||!impactMaster)return false;
      try{
        const perspective=Boolean(isExternal);let buffer=impactBuffers.get(perspective);
        if(!buffer){const channels=renderCrashImpact(ctx.sampleRate,perspective);buffer=ctx.createBuffer(2,channels[0].length,ctx.sampleRate);
          channels.forEach((v,i)=>buffer.getChannelData(i).set(v));impactBuffers.set(perspective,buffer);}
        const source=ctx.createBufferSource();source.buffer=buffer;source.connect(impactMaster);impactSource=source;impactGain=crashImpactGain(speed);
        source.onended=()=>{if(impactSource===source){releaseImpact(false);sync();}};
        clearNap();
        // Unlike the gameplay master, the impact survives gameplay pause. User
        // mute, zero volume and focus always silence it immediately.
        const p=impactMaster.gain,at=ctx.currentTime,v=.92*volume*impactGain;
        p.cancelScheduledValues(at);if(p.setValueAtTime)p.setValueAtTime(v,at);else p.value=v;
        source.start(ctx.currentTime);impactCount++;
        return true;
      }catch{releaseImpact();sync();return false;}
    },
    stopCrashImpact(){if(disposed)return;releaseImpact();impactConsumed=false;sync();},
    setPaused(value){
      if(disposed)return;const desired=Boolean(value);if(desired===paused)return;paused=desired;
      if(!paused&&activated&&!muted&&!ctx&&!isHidden())activate();sync();
    },
    setForestEnabled(value){forestEnabled=!!value;forest?.setAudible(forestEnabled&&live());},
    setMuted(value) {
      if(disposed)return;
      const desired=Boolean(value); if(desired===muted)return;
      muted=desired;
      if(!muted&&(!paused||musicMenu)&&activated&&!ctx&&!isHidden())activate();
      sync();
    },
    setVolume(value) {
      if(disposed||typeof value!=='number'||!Number.isFinite(value))return;
      const desired=Math.max(0,Math.min(1,value));if(desired===volume)return;
      volume=desired;
      if(volume>0&&!muted&&(!paused||musicMenu)&&activated&&!ctx&&!isHidden())activate();
      sync();
    },
    get volume(){return volume;},
    get engineSource(){return engine?.source??'waiting';},
    get engineBank(){return engine?.bankId??'none';},
    diagnostics(){return {bank:engine?.bankId??'none',source:engine?.source??'waiting',roadBackend:backend,forestActive:forest?.active??false,engineVoices:engine?.sourceCount??0,roadVoices:voice?.sourceCount??0,decodedBufferBytes:(engine?.bufferBytes??0)+(voice?.bufferBytes??0),music:stereo.playing,subLevel:stereo.level,crashImpactActive:!!impactSource,crashImpactCount:impactCount};},
    get muted(){return muted;},
    get status(){return disposed?'disposed':backend;},
    dispose(){
      if(disposed)return;disposed=true;clearNap();
      off(host,'keydown',activate);off(host,'pointerdown',activate);off(host,'pointerup',activate);off(host,'touchend',activate);
      off(host,'blur',blur);off(host,'focus',focus);off(page,'visibilitychange',sync);
      releaseImpact();impactBuffers.clear();stereo.dispose();traffic?.dispose();traffic=null;forest?.dispose();forest=null;
      if(voice){voice.dispose();voice=null;}
      if(engine){engine.dispose();engine=null;}
      if(ctx){
        master?.disconnect();impactMaster?.disconnect();headroom?.disconnect();limiter?.disconnect();
        if(ctx.state!=='closed')try{Promise.resolve(ctx.close()).catch(()=>{});}catch{}
      }
      latest=null;latestAcoustic=null;ctx=null;master=null;headroom=null;limiter=null;impactMaster=null;
    }
  };
}
