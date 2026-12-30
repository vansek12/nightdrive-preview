// Bounded deterministic streaming indices. Full-resolution 20m slots cover
// the player's safety envelope; 2×24 cheap horizon cells extend topology
// to ~680m each way. No object is created on an unchanged cell.
export const CELL_LENGTH=20,NEAR_COUNT=20,HORIZON_COUNT=24;
// Prediction schedules only offscreen work. The fixed geometric coverage,
// pool sizes and eager collision envelope are deliberately independent of fog.
export function createStreamLookahead(){
  let lastTime=null,lastZ=0,v=0,seeing=0,cost=0,tail=0,speed=0,lead=0;
  const bound=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
  function observe(z,t,visibility){
    if(!Number.isFinite(t+z))return;
    if(lastTime!==null){
      const dt=t-lastTime,dz=z-lastZ;
      // Teleports/reload/focus recovery must not turn into kilometres/sec of preload.
      if(dt>0&&dt<=1&&Math.abs(dz)<=96*dt+.45)v=bound(dz/dt,-92,92);
      else if(dt!==0||Math.abs(dz)>.45)v=0;
    }
    lastTime=t;lastZ=z;speed=Math.abs(v);seeing=bound(((Number(visibility)||100)-60)/260,0,1);
    lead=Math.min(70,speed*((.20+seeing*.65)+.001*cost*2));
  }
  function measured(ms){if(Number.isFinite(ms)&&ms>=0){cost=cost===0?ms:cost*.8+ms*.2;tail=Math.max(ms,tail*.94);}}
  function priority(delta){return Math.max(0,Math.abs(delta)-(delta*v>0?lead:0));}
  function deadline(delta,drawEnd){
    const toward=delta*v>0,dist=Math.max(0,Math.abs(delta)-drawEnd);
    if(!toward||speed<.5)return 700;
    // In a clear winter evening the horizon reads earlier; in poor visibility
    // prefer spare time. Never defer a physically visible surface for this.
    return Math.round(bound(300*dist/speed*(1.38-.63*seeing)-cost*2,36,700));
  }
  return {observe,measured,priority,deadline,spare(){return bound(Math.max(cost,tail)+.35,.8,12);},
    values(){return {speedZ:v,lookaheadM:lead,prepEwmaMs:cost,prepAllowanceMs:Math.max(cost,tail)+.35};}};
}

export function createWorldStream({length=CELL_LENGTH,nearCount=NEAR_COUNT,horizonCount=HORIZON_COUNT}={}){
  if(!Number.isFinite(length)||length<=0||!Number.isInteger(nearCount)||nearCount<4||nearCount%2!==0||
     !Number.isInteger(horizonCount)||horizonCount<0||horizonCount>60)throw new Error('Invalid stream budget');
  let current=null;
  function update(z){
    if(!Number.isFinite(z))return current;
    const centre=Math.floor(z/length+.5);
    if(current?.centre===centre)return current;
    const lo=centre-nearCount/2,hi=lo+nearCount-1;
    const near=Array.from({length:nearCount},(_,i)=>lo+i);
    const far=[...Array.from({length:horizonCount},(_,i)=>lo-horizonCount+i),
      ...Array.from({length:horizonCount},(_,i)=>hi+1+i)];
    current=Object.freeze({centre,lo,hi,near:Object.freeze(near),far:Object.freeze(far),
      visibleMin:(lo-horizonCount-.5)*length,visibleMax:(hi+horizonCount+.5)*length});
    return current;
  }
  return {update,get current(){return current;},length,nearCount,horizonCount};
}
// IEEE-754 float32 station granularity only (not GPU/frame-time data).
// Relative GPU station granularity, distinct from physical double-precision s.
// The production draw-space handles origin changes for all cameras and draws.
export function visualStationSpacing(z){
  const n=Math.abs(Number.isFinite(z)?z:0);
  return n===0?2**-149:Math.max(2**-149,2**(Math.floor(Math.log2(n))-23));
}
