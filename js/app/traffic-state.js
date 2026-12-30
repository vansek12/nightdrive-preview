// Optional oncoming road users. Fixed 10 Hz from the same clock as wheel
// contacts, metrically integrated along the actual road; no steering assistance
// or collision impulses are ever injected into the player's car.
import {cellRandom,clamp} from '../environment/world-seed.js';
import {travelDirection} from '../ui/route-navigation.js';
import {sampleSurfaceAt} from '../simulation/suspension.js';
export const TRAFFIC_CAPACITY=3, TRAFFIC_SAFE_HORIZON=710;
const caps={off:0,rare:1,regular:3};
const coord=(p,z,sign)=>p.curve(z)+(-sign*p.roadHalfWidth(z)*.5)*Math.hypot(1,p.roadSlope(z));
export function trafficPose(p,z,dir,out={}){
  const q=-dir*p.roadHalfWidth(z)*.5,grad=p.elevation(z+.5)-p.elevation(z-.5);
  out.z=z;out.x=coord(p,z,dir);out.y=p.roadHeight(q,z);
  // Model nose is local -Z; finite difference of the lane centre includes
  // both width and curvature so its body does not cut bends in the road.
  const dx=coord(p,z+.25,dir)-coord(p,z-.25,dir);
  out.yaw=Math.atan2(dx,.5)+(dir>0?Math.PI:0);
  out.pitch=Math.atan2(dir*grad,Math.hypot(1,dx*2));out.roll=-dir*Math.atan(p.roadBank(z));
  out.q=q;return out;
}
export function createTrafficState(world){
  const profile=world.roadProfile,seed=profile.seed;
  const cars=Array.from({length:TRAFFIC_CAPACITY},(_,slot)=>({slot,active:false,generation:0,z:0,previousZ:0,time:0,speed:0,brake:0})),
    scratch={},wx={};
  let mode='off',count=0,next=0,sequence=0,spawned=0,lastSpawnDistance=0,peak=0;
  function set(value,t=0){const chosen=Object.hasOwn(caps,value)?value:'off';if(chosen===mode)return;
    if(mode==='off'&&chosen!=='off')next=t;mode=chosen;}
  function spawn(s){
    // All supported far clips are <=640 m. Add a hard longitudinal margin
    // irrespective of fog or graphics settings; + distance is never a spawn
    // in the player's collision volume, even through a hairpin on another seed.
    const forward=travelDirection(profile,s),dir=-forward,seq=sequence++,rnd=k=>cellRandom(seed,seq,0xc0+k);
    const dist=TRAFFIC_SAFE_HORIZON+50+rnd(1)*75,z=s.z+forward*dist,slot=cars.find(c=>!c.active);
    next=s.time+(mode==='rare'?48:16)+(mode==='rare'?35:17)*rnd(2);
    if(!slot||cars.some(c=>c.active&&Math.abs(z-c.z)<70))return;
    Object.assign(slot,{active:true,id:seq,dir,z,previousZ:z,time:s.time,cruise:13.6+6.6*rnd(3),
      speed:10,brake:0,nextDecision:0,limit:10,braking:2.1,mu:.45,visibility:170,generation:slot.generation+1});
    lastSpawnDistance=dist;spawned++;count++;peak=Math.max(peak,count);
  }
  function decision(c,t){
    const p=profile,dir=c.dir,x=coord(p,c.z,dir);
    c.mu=clamp(sampleSurfaceAt(world,x,c.z,scratch).targetMu,.08,1.2);
    c.visibility=world.weatherAt(t,c.z,wx).visibility;
    // Comfortable lateral/longitudinal budgets, not a safety guarantee.
    const lat=.44*c.mu*9.81,brake=.55*c.mu*9.81;
    let limit=Math.min(c.cruise,Math.sqrt(Math.max(9,brake*Math.max(10,c.visibility-14))));
    let station=c.z,previous=0;
    for(const ahead of [0,8,21,41,69,101]){
      if(ahead>previous)station=p.stationAtArcLength(station,(ahead-previous)*dir);
      const k=Math.max(.00002,Math.abs(p.curvature(station)));
      limit=Math.min(limit,Math.sqrt(lat/k+2*brake*ahead));previous=ahead;
    }
    c.limit=limit;c.braking=brake;c.nextDecision=t+.5;
  }
  function step(dt,s){
    if(mode==='off'&&!count)return;
    const h=clamp(Number.isFinite(dt)?dt:0,0,.1);
    if(!h||!Number.isFinite(s.time+s.z+s.x))return;
    if(mode!=='off'&&count<caps[mode]&&s.time>=next)spawn(s);
    for(const c of cars){if(!c.active)continue;
      const dz=c.z-s.z;
      // Do not pop a visible car on setting changes or on a U-turn. Objects
      // retire only outside *all* supported views, including rear mirrors.
      if(Math.abs(dz)>TRAFFIC_SAFE_HORIZON&&(mode==='off'||dz*c.dir>0||Math.abs(dz)>1150)){
        c.active=false;count--;continue;
      }
      if(s.time>=c.nextDecision)decision(c,s.time);
      let target=c.limit,clearance=Infinity;
      const q=(s.x-profile.curve(s.z))/Math.hypot(1,profile.roadSlope(s.z)),lane=-c.dir*profile.roadHalfWidth(s.z)*.5;
      const ownAhead=(s.z-c.z)*c.dir;
      if(ownAhead>=0&&ownAhead<95&&Math.abs(lane-q)<1.9){
        clearance=Math.max(0,ownAhead-6.3);
        // Include finite pedal response instead of overshooting a stopped car.
        target=Math.min(target,Math.sqrt(2*c.braking*Math.max(0,clearance-.75*c.speed)));
      }
      for(const other of cars){if(other===c||!other.active||other.dir!==c.dir)continue;
        const ahead=(other.z-c.z)*c.dir;
        if(ahead>0&&ahead<85)target=Math.min(target,Math.sqrt(other.speed**2+2*c.braking*Math.max(0,ahead-9)));
      }
      const a=clamp((target-c.speed)*1.6,-Math.max(c.braking,target<3?4.5:0),1.2),v=Math.max(0,c.speed+h*a);
      const ds=Math.min(clearance,(c.speed+v)*.5*h);
      c.previousZ=c.z;c.z=profile.stationAtArcLength(c.z,c.dir*ds);
      c.speed=clearance<=ds+.001?0:v;c.time=s.time;c.brake=clamp((-a-.18)/2.4,0,1);
    }
  }
  function pose(c,time,out){
    const u=clamp((time-c.time)/.10,0,1);
    return trafficPose(profile,c.previousZ+(c.z-c.previousZ)*u,c.dir,out);
  }
  function reset(value,t=0){for(const c of cars)c.active=false;mode='off';count=0;next=t;sequence=0;spawned=0;lastSpawnDistance=0;peak=0;set(value,t);}
  return {set,step,pose,reset,cars,get mode(){return mode;},get count(){return count;},
    diagnostics:()=>({mode,active:count,capacity:TRAFFIC_CAPACITY,peak,spawned,lastSpawnDistance})};
}
