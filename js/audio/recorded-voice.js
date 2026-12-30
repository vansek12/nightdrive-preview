import {clamp} from './drive-state.js';
import {M2_RECORD_URL,M2_ENGINE_REGIONS,M2_ENGINE_LANES} from './m2-engine-bank.js';

// Each mono loop contains complete 720-degree crank cycles. Sample counts preserve calibrated pitch.
export const RECORD_RATE=32000;
export const RECORD_URL=new URL('../../assets/audio/s85-engine.wav',import.meta.url);
export const ENGINE_REGIONS=Object.freeze([
  ['idle',52800,55],['coast-low',60235,80],['coast-mid',22957,55],
  ['coast-road',17347,110],['coast-high',51859,420],['load-low',25600,55],
  ['load-mid',18981,65],['load-intake',41490,235],['load-rasp',26865,230],
  ['load-redline',17860,175],
].map(([id,frames,bankCycles])=>Object.freeze({id,frames,bankCycles,rpm:24*RECORD_RATE*bankCycles/frames})));
const COAST=[0,1,2,3,4],DRIVE=[0,5,6,7,8,9];
// Legacy V10 keeps all region boundaries and controls intact, including direct
// API callers. Production sessions select their own bank; M5 can fall back to
// the existing recording atlas before relying on procedural emergency audio.
export function makeRecordingBank(id,url,regions,lanes){return Object.freeze({id,url,regions,lanes,frames:regions.reduce((a,b)=>a+b.frames,0)});}
export const LEGACY_RECORD_BANK=makeRecordingBank('s85-legacy',RECORD_URL,ENGINE_REGIONS,{intCoast:COAST,extCoast:COAST,intLoad:DRIVE,extLoad:DRIVE});
export const M2_RECORD_BANK=makeRecordingBank('m2-bank',M2_RECORD_URL,M2_ENGINE_REGIONS,M2_ENGINE_LANES);
async function banksForM5(){
  try{const m=await import('./m5-engine-bank.js');return [makeRecordingBank('m5-bank',m.M5_RECORD_URL,m.M5_ENGINE_REGIONS,m.M5_ENGINE_LANES),LEGACY_RECORD_BANK];}
  catch{return [LEGACY_RECORD_BANK];}
}
const ease=x=>x*x*(3-2*x);
// Some engine regions intentionally transpose a recording across a
// different RPM interval. Keep their mix anchor separate from the measured
// crank speed, which remains the only value used for playbackRate.
const mixAnchor=r=>r.mixRpm??r.rpm;
const addLayer=(weights,lane,rpm,gain,regions)=>{
  if(gain<=0)return;
  if(rpm<=mixAnchor(regions[lane[0]])){weights[lane[0]]+=gain;return;}
  for(let k=1;k<lane.length;k++){
    const i=lane[k-1],j=lane[k],a=mixAnchor(regions[i]),b=mixAnchor(regions[j]);
    if(rpm>b)continue;
    const ratio=Math.log(rpm/a)/Math.log(b/a);const t=ease(clamp((ratio-.20)/.60));
    weights[i]+=gain*(1-t);weights[j]+=gain*t;return;
  }weights[lane[lane.length-1]]+=gain;
};
export function recordedControls(p,w,bank=LEGACY_RECORD_BANK){
  w??=new Float64Array(bank.regions.length);
  const rpm=clamp(Number.isFinite(p?.rpm)?p.rpm:800,450,9000),pedal=clamp(Number.isFinite(p?.pedal)?p.pedal:0);
  const external=p?.external?1:clamp(p?.windowOpen??0)*.42,rev=clamp((rpm-730)/7530);
  const interrupt=1-(p?.shifting ? .65 : 0),cut=p?.cut ? .46 : 1;
  // A limiter or clutch interruption cuts pressure, not the driver's throttle position.
  // Otherwise a wheelspinning engine would jump between two microphone takes each ignition cut.
  const load=clamp(Number.isFinite(p?.load)?p.load:pedal),amount=ease(clamp((load-.02)/.92));
  w.fill(0);
  addLayer(w,bank.lanes.intCoast,rpm,(1-external)*(1-amount),bank.regions);
  addLayer(w,bank.lanes.intLoad,rpm,(1-external)*amount,bank.regions);
  addLayer(w,bank.lanes.extCoast,rpm,external*(1-amount),bank.regions);
  addLayer(w,bank.lanes.extLoad,rpm,external*amount,bank.regions);
  // Linear gains sum to unity: coherent engine orders are not exaggerated
  // by equal-power crossfades. A narrower middle blend keeps one microphone
  // dominant near each RPM anchor and preserves the raw recorded timbre.
  const power=(.24+.20*Math.sqrt(rev)+.43*load+.19*load*rev)*(.31+.69*interrupt)*(.42+.58*cut);
  const shelfDb=(1-external)*(-2.1+.65*load);
  return {rpm,weights:w,power:power*(.91+.09*external)*(p?.engineActive===0?0:1),shelfDb};
}

// PCM rather than a lossy decoder: precisely defined loop points on Chrome,
// Firefox and mobile Safari. The entire bank is under 660 KiB and never fetched
// before enabling game audio. Invalid/old/HTML responses fail closed to synth.
export function readEngineBank(bytes,ctx,bank=LEGACY_RECORD_BANK){
  const FRAMES=bank.frames;
  if(!(bytes instanceof ArrayBuffer)||bytes.byteLength!==44+FRAMES*2)throw Error('Incorrect engine recording bank length');
  const v=new DataView(bytes),str=(off,n)=>String.fromCharCode(...new Uint8Array(bytes,off,n));
  if(str(0,4)!=='RIFF'||v.getUint32(4,true)!==bytes.byteLength-8||str(8,8)!=='WAVEfmt '||v.getUint32(16,true)!==16||
     v.getUint16(20,true)!==1||v.getUint16(22,true)!==1||v.getUint32(24,true)!==RECORD_RATE||v.getUint32(28,true)!==RECORD_RATE*2||
     v.getUint16(32,true)!==2||v.getUint16(34,true)!==16||str(36,4)!=='data'||v.getUint32(40,true)!==FRAMES*2)throw Error('Invalid engine recording format');
  let off=44;return bank.regions.map(({frames})=>{
    const audio=ctx.createBuffer(1,frames,RECORD_RATE),out=audio.getChannelData(0);
    for(let i=0;i<frames;i++,off+=2)out[i]=v.getInt16(off,true)/32768;
    return audio;
  });
}
export function createRecordedVoice(ctx,out,buffers,initial={},bank=LEGACY_RECORD_BANK){
  const regions=bank.regions;
  if(buffers.length!==regions.length)throw Error('Incomplete engine recordings');
  const nodes=[],sources=[],weights=[],mix=new Float64Array(regions.length);
  const n=a=>(nodes.push(a),a);
  let dead=false;
  function dispose(){if(dead)return;dead=true;for(const s of sources)try{s.stop();}catch{}for(const v of nodes)try{v.disconnect();}catch{}}
  try{
    const tone=n(ctx.createBiquadFilter()),main=n(ctx.createGain());
    const p0=recordedControls(initial,mix,bank);tone.type='highshelf';tone.frequency.value=2200;tone.gain.value=p0.shelfDb;
    main.gain.value=p0.power;tone.connect(main);main.connect(out);
    for(let i=0;i<buffers.length;i++){const source=n(ctx.createBufferSource()),g=n(ctx.createGain());sources.push(source);
      source.buffer=buffers[i];source.loop=true;source.loopStart=0;source.loopEnd=regions[i].frames/RECORD_RATE;
      source.playbackRate.value=p0.rpm/regions[i].rpm;g.gain.value=p0.weights[i];
      source.connect(g);g.connect(tone);weights.push(g.gain);}
    // The sample preparation phase-aligns crank orders across bands. After
    // this single start time all layers follow one continuous virtual shaft.
    const at=ctx.currentTime;for(const s of sources)s.start(at);
    return {sourceCount:sources.length,bufferBytes:bank.frames*4,setState(p){if(dead)return;const t=recordedControls(p,mix,bank),now=ctx.currentTime;
      for(let i=0;i<sources.length;i++){sources[i].playbackRate.setTargetAtTime(t.rpm/regions[i].rpm,now,bank===LEGACY_RECORD_BANK ? .025 : .035);weights[i].setTargetAtTime(t.weights[i],now,.048);}
      tone.gain.setTargetAtTime(t.shelfDb,now,.095);main.gain.setTargetAtTime(t.power,now,.036);
    },dispose};
  }catch(e){dispose();throw e;}
}
export function createAdaptiveEngine(ctx,out,host,makeFallback,vehicleId='legacy'){
  if(typeof host?.fetch!=='function')return {source:'synth-fallback',bankId:'none',...makeFallback(ctx,out)};
  const sub=ctx.createGain(),tap=ctx.createGain();sub.gain.value=0;tap.gain.value=0;sub.connect(out);tap.connect(out);
  let synth=null,sample=null,latest={rpm:800,pedal:0},dead=false,retire=0,source='loading-recordings',bankId='none';
  const Abort=host.AbortController??globalThis.AbortController,abort=typeof Abort==='function'?new Abort():null;
  const startFallback=()=>{
    if(dead||sample||synth)return;
    try{synth=makeFallback(ctx,sub);synth.setState(latest);sub.gain.setTargetAtTime(1,ctx.currentTime,.042);source='synth-fallback';}
    catch{source='unavailable';}
  };
  // On a normal connection the previous synthetic voice is never even
  // constructed. A very slow tunnel or a failed request still leaves the car
  // playable with audio until the local PCM bank becomes available.
  const slow=host.setTimeout(startFallback,1100);
  const timeout=host.setTimeout(()=>{abort?.abort();startFallback();},18000);
  const dropSynth=()=>{retire=0;synth?.dispose();synth=null;sub.disconnect();};
  (async()=>{try{
    // Legacy/M2 resolution is synchronous: neither requests a second car's data.
    const banks=vehicleId==='m5'?await banksForM5():vehicleId==='m2'?[M2_RECORD_BANK]:[LEGACY_RECORD_BANK];
    for(const bank of banks){
      if(dead||abort?.signal.aborted)return;
      try{const res=await host.fetch(bank.url,{signal:abort?.signal,credentials:'same-origin',referrerPolicy:'no-referrer'});
        if(dead||abort?.signal.aborted)return;if(!res.ok)throw Error('Engine bank unavailable');const blob=await res.arrayBuffer();
        if(dead||abort?.signal.aborted)return;const buffers=readEngineBank(blob,ctx,bank);
        sample=createRecordedVoice(ctx,tap,buffers,latest,bank);bankId=bank.id;
        const now=ctx.currentTime;tap.gain.setTargetAtTime(1,now,.038);source='recordings';
        if(synth){sub.gain.setTargetAtTime(0,now,.032);retire=host.setTimeout(dropSynth,325);}return;
      }catch{if(dead||abort?.signal.aborted)return;}
    }
    startFallback();
  }catch{startFallback();}finally{host.clearTimeout(timeout);host.clearTimeout(slow);}})();
  return {get source(){return source;},get bankId(){return bankId;},get sourceCount(){return (sample?.sourceCount??0)+(synth?.sourceCount??0);},get bufferBytes(){return (sample?.bufferBytes??0)+(synth?.bufferBytes??0);},setState(p){if(!dead){latest=p;synth?.setState(p);sample?.setState(p);}},
    dispose(){if(dead)return;dead=true;abort?.abort();host.clearTimeout(timeout);host.clearTimeout(slow);if(retire)host.clearTimeout(retire);
      synth?.dispose();sample?.dispose();synth=null;sample=null;sub.disconnect();tap.disconnect();}};
}
