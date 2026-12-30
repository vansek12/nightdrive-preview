// Scoring consumes solved fixed-step telemetry; it never writes car state or driver input.
import {travelDirection} from '../ui/route-navigation.js';
const KEY='nightdrive.records.v1',MODES=['free','drift','timeTrial','training'];
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),number=(v,max)=>Number.isFinite(v)&&v>=0?Math.min(v,max):0;
const blank=()=>({bestScore:0,totalScore:0,distance:0,duration:0,bestAngle:0,bestSpeed:0,series:0,trials:{}});
export function createDriveRecords(storage,vehicleId,enabled=true){
  const id=vehicleId==='m2'?'m2':'m5';let all={},record=blank();
  if(enabled)try{
    const raw=storage?.getItem(KEY);const parsed=raw&&raw.length<24000?JSON.parse(raw):null;
    if(parsed?.v===1&&parsed.cars&&typeof parsed.cars==='object'){
      for(const car of ['m5','m2']){
        const v=parsed.cars[car];if(!v||typeof v!=='object')continue;
        const clean=blank();for(const k of Object.keys(clean))if(k!=='trials')clean[k]=number(v[k],1e9);
        for(const [k,t] of Object.entries(v.trials??{}).slice(-24))if(/^\d+:[12]:-?\d+:[-1]+$/.test(k)&&number(t,7200)>0)clean.trials[k]=number(t,7200);
        all[car]=clean;
      }
      record=all[id]??blank();
    }
  }catch{}
  function write(){if(!enabled||!storage)return;all[id]=record;try{storage.setItem(KEY,JSON.stringify({v:1,cars:all}));}catch{}}
  return {get value(){return {...record,trials:{...record.trials}};},series(v){
    if(!enabled)return;
    record.bestScore=Math.max(record.bestScore,number(v.score,1e9));record.totalScore=number(record.totalScore+v.score,1e9);
    record.distance=number(record.distance+v.distance,1e9);record.duration=number(record.duration+v.duration,1e9);
    record.bestAngle=Math.max(record.bestAngle,v.angle);record.bestSpeed=Math.max(record.bestSpeed,v.speed);record.series=number(record.series+1,1e9);write();
  },trial(course,seconds){if(!enabled||!number(seconds,7200))return;const old=record.trials[course];
    if(old&&old<=seconds)return;
    delete record.trials[course];record.trials[course]=seconds;
    for(const k of Object.keys(record.trials).slice(0,-24))delete record.trials[k];write();
  }};
}
const emptySeries=()=>({distance:0,duration:0,angle:0,speed:0,score:0,multiplier:1,transitions:0});
// The existing traffic is visual/kinematic and does not inject player impulses.
// A real geometric overlap invalidates a score or trial, never changes dynamics.
const otherPose={};
export function overlapsTraffic(traffic,s){
  if(!traffic?.count)return false;
  const a=s.yaw,w=.88,l=s.vehicleId==='m2'?2.27:2.38;
  for(const c of traffic.cars){if(!c.active||Math.abs(c.z-s.z)>6.5)continue;
    traffic.pose(c,s.time,otherPose);const b=otherPose.yaw,dx=otherPose.x-s.x,dz=otherPose.z-s.z;
    if(!Number.isFinite(a+b+dx+dz))continue;
    const ca=Math.cos(b-a),sa=Math.sin(b-a),ac=Math.abs(ca),as=Math.abs(sa),bw=.84,bl=2.03;
    const project=t=>dx*Math.cos(t)-dz*Math.sin(t),cross=t=>dx*Math.sin(t)+dz*Math.cos(t);
    if(Math.abs(project(a))<=w+bw*ac+bl*as&&Math.abs(cross(a))<=l+bw*as+bl*ac&&
       Math.abs(project(b))<=bw+w*ac+l*as&&Math.abs(cross(b))<=bl+w*as+l*ac)return true;
  }
  return false;
}
export function createDriveModes(world,records,traffic=null){
  let elapsed=0,localBest=0;
  const profile=world.roadProfile;let mode='free',active=null,last=null,total=0,neutral=0,lastSign=0,newSign=0,opposite=0,prevZ=NaN,prevDistance=NaN,trial=null;
  function end(valid,reason){
    if(active){const qualified=valid&&active.duration>=.6&&active.distance>=5;
      last={...active,score:qualified?Math.round(active.score):0,valid:qualified,reason};
      if(qualified&&mode==='drift'){total+=last.score;localBest=Math.max(localBest,last.score);records.series(last);}}
    active=null;neutral=0;lastSign=newSign=opposite=0;
  }
  function reset(s,next=mode){
    elapsed=0;
    end(false,'reset');mode=MODES.includes(next)?next:'free';last=null;total=0;prevZ=s?.z??NaN;prevDistance=s?.distance??NaN;
    trial=mode==='timeTrial'?{phase:'stop',time:0,remaining:1000,startZ:null,direction:0,course:null}:null;
  }
  function set(next,s){if(next!==mode)reset(s,next);}
  function onRoad(s){
    const width=profile.roadHalfWidth(s.z);if(!Number.isFinite(width+s.roadOffset))return false;
    if(s.inBank||Math.abs(s.roadOffset)>width-.65)return false;
    if(!Array.isArray(s.wheels))return true;
    let contact=0,banks=0;
    for(const w of s.wheels)if(w.contact){contact++;if(w.patch?.inBank)banks++;if(w.patch?.edge>1.1)return false;}
    return contact>=2&&banks<2;
  }
  function stepTrial(dt,s,road,dz,delta){
    if(trial.phase==='finished'||trial.phase==='failed')return;
    if(trial.phase==='stop'){
      if(s.speed<.5&&road){trial.phase='ready';trial.startZ=s.z;trial.direction=travelDirection(profile,s);
        trial.course=`${world.seed}:${world.roadVersion??profile.version??1}:${Math.round(s.z)}:${trial.direction}`;}
      return;
    }
    if(!road||delta>5||s.gear<0||s.vFwd<-.5){trial.phase='failed';return;}
    if(trial.phase==='ready'){
      if(s.speed<.15&&Math.abs(s.z-trial.startZ)<.04)return;
      if(dz*trial.direction<=0){trial.phase='failed';return;}trial.phase='running';
    }
    trial.time+=dt;
    // Small exact arc segments keep the course a road distance, not an odometer.
    if(dz!==0)trial.remaining-=Math.sign(dz)*trial.direction*profile.arcLengthBetween(s.z-dz,s.z);
    if(trial.time>7200){trial.phase='failed';return;}
    if(trial.remaining<=0){trial.remaining=0;trial.phase='finished';records.trial(trial.course,trial.time);}
  }
  function step(dt,s){
    if(!(dt>0&&dt<=.2)||!Number.isFinite(s.speed+s.slipAngle+s.vFwd+s.z+s.distance)){end(false,'invalid');prevZ=prevDistance=NaN;return;}
    const dz=Number.isFinite(prevZ)?s.z-prevZ:0,delta=Number.isFinite(prevDistance)?s.distance-prevDistance:0;prevZ=s.z;prevDistance=s.distance;
    if(mode==='drift'&&(elapsed>0||s.speed>.15&&delta>0))elapsed+=dt;
    const angle=Math.abs(s.slipAngle),sign=Math.sign(s.slipAngle);
    if(!active&&!trial&&(angle<.13||s.speed<5||s.vFwd<1))return;
    const road=onRoad(s),impact=s.collision===true||overlapsTraffic(traffic,s),discontinuity=delta<-.001||delta>Math.max(3,dt*s.speed*2+.3)||Math.abs(dz)>Math.max(3,dt*s.speed*2+.3);
    if(trial&&trial.phase!=='finished'&&trial.phase!=='failed'){if(discontinuity||impact)trial.phase='failed';else stepTrial(dt,s,road,dz,delta);}
    if(discontinuity||!road||impact||s.gear<1||s.vFwd<-.2||angle>1.10){end(false,discontinuity?'reset':!road||impact?'contact':'spin');return;}
    if(s.speed<2.5){end(true,'stop');return;}
    const scoring=angle>=.13&&s.speed>=5&&s.vFwd>1&&delta>0;
    if(!scoring){if(active){neutral+=dt;if(neutral>.45)end(true,'straight');}return;}
    if(!active){active=emptySeries();lastSign=sign;}
    neutral=0;
    if(sign!==lastSign&&angle>.20){
      if(sign!==newSign){newSign=sign;opposite=0;}opposite+=dt;
      if(opposite>=.18){lastSign=sign;opposite=0;active.transitions++;active.multiplier=Math.min(3,1+active.transitions*.25);}
    }else{opposite=0;newSign=0;}
    active.distance+=Math.max(0,delta);active.duration+=dt;active.angle=Math.max(active.angle,angle*180/Math.PI);active.speed=Math.max(active.speed,s.speed*3.6);
    const edgeDistance=profile.roadHalfWidth(s.z)-Math.abs(s.roadOffset);let outer=-Infinity;
    for(const w of s.wheels??[])if(w.contact&&Number.isFinite(w.patch?.edge))outer=Math.max(outer,w.patch.edge);
    // Actual nearest contact approaching the edge, never a bank/plough bonus.
    const near=Number.isFinite(outer)?outer>=-.7&&outer<=-.02:edgeDistance>=.9&&edgeDistance<1.6,edgeBonus=near?1.12:1;
    active.score+=Math.max(0,delta)*(angle*180/Math.PI)*clamp(s.speed/18,.5,1.8)*.21*active.multiplier*edgeBonus;
  }
  function impact(){end(false,'contact');if(trial&&trial.phase!=='finished')trial.phase='failed';}
  return {set,reset,step,impact,get snapshot(){const saved=records.value;return {mode,active:active?{...active}:null,last:last?{...last}:null,total,elapsed,best:Math.max(localBest,saved.bestScore),stats:saved,
    trial:trial?{...trial,best:saved.trials[trial.course]??0}:null};}};
}
