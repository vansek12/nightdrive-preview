// A destination is a point on the *road*, not accumulated odometer length.
// Driving backwards increases the remaining distance. It never gates free drive.
import {travelDirection} from '../ui/route-navigation.js';
const metres=Object.freeze({'trip5':5000,'trip15':15000});
const finite=n=>Number.isFinite(n)&&Math.abs(n)<=1.05e6;
export function validateDestination(v){
  if(!v||v.v!==1||!Object.hasOwn(metres,v.mode)||!finite(v.startZ)||!finite(v.endZ)||Math.abs(v.endZ-v.startZ)<1||
    Math.abs(v.endZ-v.startZ)>metres[v.mode]+.05||(v.direction!==1&&v.direction!==-1)||
    Math.sign(v.endZ-v.startZ)!==v.direction||typeof v.arrived!=='boolean')return null;
  return {v:1,mode:v.mode,startZ:v.startZ,endZ:v.endZ,direction:v.direction,arrived:v.arrived};
}
export function createDestination(profile){
  let active=null,lastZ=NaN,remaining=Infinity,lastTime=-Infinity;
  function set(mode,s,saved=null){
    if(!Object.hasOwn(metres,mode)){active=null;remaining=Infinity;lastZ=NaN;return;}
    if(active?.mode===mode)return;
    const restore=validateDestination(saved),z=s.z,dir=travelDirection(profile,s),len=metres[mode];
    active=restore?.mode===mode?restore:{v:1,mode,startZ:z,direction:dir,endZ:profile.stationAtArcLength(z,dir*len),arrived:false};
    lastZ=z;remaining=active.startZ===z?len:profile.arcLengthBetween(z,active.endZ)*Math.sign((active.endZ-z)*active.direction);
    lastTime=-Infinity;update(s,true);
  }
  function update(s,force=false){
    if(!active||active.arrived||!Number.isFinite(s.z)||!force&&s.time-lastTime<.18)return;
    lastTime=s.time;
    // Usually this integral spans <5 m, never repeatedly summing the trip.
    if(lastZ!==s.z){remaining-=Math.sign(s.z-lastZ)*active.direction*profile.arcLengthBetween(lastZ,s.z);lastZ=s.z;}
    const lane=(s.x-profile.curve(s.z))/Math.hypot(1,profile.roadSlope(s.z));
    if(remaining<=2&&Math.abs(lane)<=profile.roadHalfWidth(s.z)+.5){active.arrived=true;remaining=0;}
  }
  return {set,update,get active(){return active;},get remaining(){return active?Math.max(0,remaining):Infinity;},
    save:()=>active?{...active}:null};
}

// An explicit, isolated steering 2.0 practice drive. This is a fixed slice of
// the existing seeded generator, never an alternate road or driving input.
// A query chooses only the start/seed; the ordinary car solver owns the run.
export const STEERING20_PRACTICE=Object.freeze({
  id:'steering20',seed:1012,startZ:-355,endZ:-855,
  stages:Object.freeze([
    {id:'straight',startZ:-355,endZ:-490,fromM:0,toM:135.2},
    {id:'long-right',startZ:-490,endZ:-565,fromM:135.2,toM:210.7},
    {id:'S',startZ:-565,endZ:-760,fromM:210.7,toM:407.0},
    {id:'brake',startZ:-760,endZ:-855,fromM:407.0,toM:503.2}
  ].map(Object.freeze))
});
export function practiceRoute(search=''){
  const q=search instanceof URLSearchParams?search:new URLSearchParams(search);
  return q.get('practice')==='steering20'&&q.get('fixture')!=='1'?STEERING20_PRACTICE:null;
}
