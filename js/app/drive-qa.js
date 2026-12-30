// Optional, local-only engineering measurements. No network, input interception or
// render work while disabled. Percentiles use reproducible 0.125 ms bins; maxima
// are exact. No invented GPU timings, hardware utilization or input-to-photon.
const finite=Number.isFinite, nonnegative=n=>finite(n)&&n>=0;
const WIDTH=.125, LIMIT=512, NB=LIMIT/WIDTH;
function distribution(){
  const bins=new Uint32Array(NB+1);let n=0,sum=0,max=0;
  function add(v){if(!nonnegative(v))return false;
    bins[Math.min(NB,Math.floor(v/WIDTH))]++;n++;sum+=v;max=Math.max(max,v);return true;}
  function value(q){if(!n)return null;const rank=Math.ceil(n*q);let total=0;
    for(let i=0;i<bins.length;i++){total+=bins[i];if(total>=rank)return i===NB?max:Math.min(max,(i+1)*WIDTH);}
    return max;}
  return {add,summary:()=>({n,meanMs:n?sum/n:null,p50Ms:value(.5),p95Ms:value(.95),p99Ms:value(.99),maxMs:n?max:null})};
}
const lifecycle=new Set(['pause','resume','hidden','visible','resize','fullscreen-enter','fullscreen-leave','gamepad-attached','gamepad-removed','context-lost','backend-recreated','render-stopped','quality-change','car-reset','tree-impact','turn-retry','run-restart','pagehide']);
const clean=n=>nonnegative(n)?n:null;
export function createDriveQALog({now=()=>performance.now(),warmupMs=3000,resourceSnapshot=()=>null}={}){
  const born=now(),warmup=Math.max(0,Number(warmupMs)||0),events=[],resources=[];
  const series=Object.fromEntries(['interval','simulationWall','physics','world','submission','gpu','steeringEventToRenderSubmit'].map(k=>[k,distribution()]));
  const caps={over16_67:0,over20:0,over33_33:0,over50:0,over100:0};
  let active=0,accepted=0,excluded=0,settle=warmup,all=0,gpuEpoch=null,gpuKey=null,pending=null;
  let inputExpired=0,inputOverwritten=0,nextMinute=0,resourceDrops=0,eventDrops=0,over33point3=0;
  function event(type){
    if(!lifecycle.has(type))return;
    if(events.length===96){events.shift();eventDrops++;}
    events.push({event:type,atMs:Math.round(now()-born),activeMs:Math.round(active)});
    if(['pause','resume','hidden','visible','context-lost','backend-recreated','car-reset','tree-impact','turn-retry','run-restart','quality-change','resize'].includes(type)){
      settle=warmup;pending=null;gpuKey=gpuEpoch=null;
    }
  }
  function steer(direction,angle,timestamp){
    const t=now();
    if(Math.abs(direction)!==1||!finite(angle)||!finite(timestamp)||timestamp<0||timestamp>t+1||t-timestamp>2000||settle>0)return;
    if(pending)inputOverwritten++;
    pending={direction,angle,at:timestamp};
  }
  function snapshot(reason){
    let data=null;try{data=resourceSnapshot()??null;}catch{}
    const row={reason,activeMs:Math.round(active),sampledMs:Math.round(accepted),resources:data};
    if(reason!=='export'){
      if(resources.length>=121){resources.splice(1,1);resourceDrops++;}
      resources.push(row);
    }
    return row;
  }
  function frame(f){
    const d=f.intervalMs;if(!finite(d)||d<=0)return;
    active+=d;all++;
    if(settle>0){settle=Math.max(0,settle-d);excluded++;return;}
    accepted+=d;series.interval.add(d);
    series.simulationWall.add(f.simulationMs);series.physics.add(f.physicsMs);series.world.add(f.worldMs);series.submission.add(f.submitMs);
    if(nonnegative(f.gpuMs)&&finite(f.gpuKey)&&(gpuEpoch!==f.gpuEpoch||gpuKey!==f.gpuKey)){
      gpuKey=f.gpuKey;gpuEpoch=f.gpuEpoch;series.gpu.add(f.gpuMs);
    }
    if(d>1000/60)caps.over16_67++;if(d>20)caps.over20++;if(d>1000/30)caps.over33_33++;
    if(d>33.3)over33point3++;if(d>50)caps.over50++;if(d>100)caps.over100++;
    if(pending){const latency=f.submittedAt-pending.at;
      if(latency>2000){inputExpired++;pending=null;}
      else if(latency>=0&&(f.handwheelAngle-pending.angle)*pending.direction>=Math.PI/1800){
        series.steeringEventToRenderSubmit.add(latency);pending=null;
      }
    }
    if(active>=nextMinute){snapshot(nextMinute===0?'first-sampled-frame':'minute');nextMinute=(Math.floor(active/60000)+1)*60000;}
  }
  function report(){
    const timing=Object.fromEntries(Object.entries(series).map(([k,v])=>[k,v.summary()]));
    const i=timing.interval,eligible=accepted>=10000&&i.n>=120;
    return {schema:1,scope:'Active browser tab; local opt-in samples only',wallMs:Math.max(0,now()-born),activeMs:active,measuredMs:accepted,
      framesObserved:all,warmupFramesExcluded:excluded,warmupMs:warmup,timing,longFrames:{...caps},
      percentileMethod:'Upper bound of 0.125 ms bins (<512 ms); clamp to exact maximum. Overflow percentiles use the observed maximum.',
      budget60Hz:{eligible,criteria:'proposal only: p95 <=20 ms and p99 <=33.3 ms; require >=10 measured seconds and >=120 frames',
        withinSample:eligible?(i.n-caps.over20>=Math.ceil(i.n*.95)&&i.n-over33point3>=Math.ceil(i.n*.99)):null},
      input:{method:'Physical steering-key event to first submitted render state moved >=0.1 degrees in that direction; excludes display scanout. Not input-to-photon.',
        expired:inputExpired,replaced:inputOverwritten,pending:!!pending},
      availability:{gpu:timing.gpu.n?'async GPU timer samples':'not yet measured or unsupported',cpu:'CPU wall time of instrumented sections, not device utilization',
        inputToPhoton:'not measured',vramTotal:'unavailable in browser; resource counters are not total VRAM'},
      resources:[...resources,snapshot('export')],resourceSamplesTruncated:resourceDrops,events:events.slice(),eventsTruncated:eventDrops};
  }
  return {frame,steer,event,report};
}
// Fixed public source list only. Export runs off the render path. This is explicitly
// a sample of served source bytes, NOT a hash of the mutable, entire release.
const sourceNames=['../app/session.js','../render/pipeline.js','../simulation/physics.js','../simulation/steering.js','../simulation/vehicle-spec.js','../environment/world.js','../audio/drive-audio.js'];
export async function servedQASources({fetcher=globalThis.fetch,subtle=globalThis.crypto?.subtle}={}){
  if(typeof fetcher!=='function'||!subtle)return {scope:'no source digest available',hashes:null};
  try{
    const rows=await Promise.all(sourceNames.map(async name=>{
      const response=await fetcher(new URL(name,import.meta.url),{credentials:'omit',cache:'no-store',redirect:'error',mode:'same-origin'});
      if(!response.ok)throw Error('missing source');const bytes=await response.arrayBuffer();
      const digest=new Uint8Array(await subtle.digest('SHA-256',bytes));return [name.replace(/^\.\.\//,'js/'),Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('')];
    }));
    return {scope:'The named public modules as served at export, not the full runtime or cached module identity. Match to release manifest.',hashes:Object.fromEntries(rows)};
  }catch{return {scope:'source digest unavailable',hashes:null};}
}
export const availableCounter=clean;
