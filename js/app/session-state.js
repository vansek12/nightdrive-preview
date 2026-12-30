// Local, versioned trip checkpoint; no account, network, identifiers or wall-clock
// progress. A restart always leaves the car stopped and controls released.
import {ZONES} from '../environment/snow-state.js';
import {validateDestination} from './travel-route.js';
const PREFIX='nightdrive.trip.v1.';
const MODEL=['m5','m2'],MAX_BYTES=8192,PERIOD=12,MAX_STATION=1e6,MAX_TIME=31536000,MAX_DIST=2e9;
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const number=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
export const tripKey=id=>MODEL.includes(id)?PREFIX+id:null;
export function tripPolicy(search=''){
  const q=new URLSearchParams(search);
  // Capture, reference, benchmark and explicitly selected routes are isolated:
  // opening a friend/test URL must not read or overwrite the normal checkpoint.
  // Every explicit URL (including future diagnostics) is a temporary trip.
  // Never let an externally supplied fresh/seed/vehicle link erase a local save.
  const enabled=q.size===0;
  return {enabled,restore:enabled};
}
export function roadVersionForTrip(search='',checkpoint=null){
  const q=new URLSearchParams(search);
  if(q.has('practice'))return 1;
  // Fixed captures retain their legacy route unless a separate diagnostic flag opts in.
  const version=v=>v==='3'||v===3?3:v==='2'||v===2?2:1;
  if(q.get('fixture')==='1')return version(q.get('qaRoadVersion'));
  if(q.size)return version(q.get('roadVersion'));
  return checkpoint?version(checkpoint.roadVersion):3;
}
function bodyState(b){
  if(!record(b)||b.v!==1||!number(b.engineWarm,0,1))return null;
  for(const name of ['thickness','wetness','dirt','temperature'])if(!Array.isArray(b[name])||b[name].length!==ZONES.length)return null;
  if(!ZONES.every((z,i)=>number(b.thickness[i],0,z.max)&&number(b.wetness[i],0,1)&&number(b.dirt[i],0,1)&&number(b.temperature[i],-40,70)))return null;
  return {v:1,engineWarm:b.engineWarm,thickness:b.thickness.slice(),wetness:b.wetness.slice(),dirt:b.dirt.slice(),temperature:b.temperature.slice()};
}
function validCore(v,id){
  return record(v)&&v.v===1&&v.vehicle===id&&MODEL.includes(id)&&Number.isInteger(v.seed)&&number(v.seed,0,0xffffffff)&&
    number(v.z,-MAX_STATION,MAX_STATION)&&number(v.q,-64,64)&&number(v.time,0,MAX_TIME)&&number(v.distance,0,MAX_DIST)&&
    (v.direction===-1||v.direction===1);
}
export function decodeTrip(raw,id){
  if(typeof raw!=='string'||raw.length>MAX_BYTES)return null;
  try{const v=JSON.parse(raw);if(!validCore(v,id))return null;
    const result={v:1,vehicle:id,seed:v.seed,z:v.z,q:v.q,time:v.time,distance:v.distance,direction:v.direction,body:bodyState(v.body)};
    if(v.roadVersion===2||v.roadVersion===3)result.roadVersion=v.roadVersion;else if(v.roadVersion!==undefined&&v.roadVersion!==1)return null;
    const destination=validateDestination(v.destination);if(destination)result.destination=destination;
    if(record(v.atmosphere)&&v.atmosphere.v===1)result.atmosphere=v.atmosphere;
    return result;
  }catch{return null;}
}
export function encodeTrip(s,world,body){
  if(!s||!world||!MODEL.includes(s.vehicleId)||!Number.isFinite(s.z))return null;
  const slope=world.roadProfile?.roadSlope(s.z),curve=world.curve?.(s.z),roadYaw=Math.atan(slope);
  const q=(s.x-curve)/Math.hypot(1,slope);
  if(!Number.isFinite(q+roadYaw+s.yaw))return null;
  const v={v:1,vehicle:s.vehicleId,seed:world.seed,z:s.z,q:clamp(q,-64,64),time:s.time,distance:s.distance,
    direction:Math.cos(s.yaw-roadYaw)>=0?-1:1,body:null};
  try{v.body=bodyState(body?.serialize?.());}catch{}
  const roadVersion=world.roadVersion??world.roadProfile?.version;
  if(roadVersion===2||roadVersion===3)v.roadVersion=roadVersion;
  const dest=validateDestination(world.saveDestination?.());if(dest)v.destination=dest;
  const air=world.saveTripAtmosphere?.();if(air?.v===1)v.atmosphere=air;
  if(!validCore(v,s.vehicleId))return null;
  // Weather is regenerated exactly from seed, simulation time and station;
  // no wall clock, raw atlas or untrusted weather override affects physics.
  const w=world.weatherAt?.(v.time,v.z);
  if(w&&['clear','light','storm'].includes(w.mode))v.weather=w.mode;
  return JSON.stringify(v);
}
export function parkedPose(checkpoint,world){
  if(!checkpoint||checkpoint.seed!==world.seed||!validCore(checkpoint,checkpoint.vehicle))return null;
  const roadVersion=world.roadVersion??world.roadProfile?.version;
  if(roadVersion!==undefined&&roadVersion!==(checkpoint.roadVersion??1))return null;
  const {z}=checkpoint,slope=world.roadProfile.roadSlope(z),width=world.roadHalfWidth(z);
  if(!Number.isFinite(slope+width)||width<2.8)return null;
  // Do not reload into a bank, barrier or uncontrolled drift. Keep the saved
  // lateral lane where a stopped vehicle fits, otherwise use nearest safe lane.
  const limit=width-1.10,q=clamp(checkpoint.q,-limit,limit),x=world.curve(z)+q*Math.hypot(1,slope);
  if(!Number.isFinite(x))return null;
  const yaw=Math.atan(slope)+(checkpoint.direction===1?Math.PI:0);
  return {x,z,yaw:Math.atan2(Math.sin(yaw),Math.cos(yaw)),time:checkpoint.time,distance:checkpoint.distance,body:checkpoint.body,
    seed:checkpoint.seed};
}
export function createTripStore(storage,id,search=''){
  const policy=tripPolicy(search),key=tripKey(id);let resumed=null,enabled=Boolean(key)&&policy.enabled,available=Boolean(storage),lastAttempt=0,lastText=null;
  if(enabled&&policy.restore&&available){try{lastText=storage.getItem(key);resumed=decodeTrip(lastText,id);}catch{available=false;lastText=null;}}
  if(resumed)lastAttempt=resumed.time;
  function save(s,world,body,force=false){
    if(!enabled||!storage||s.vehicleId!==id||(!force&&s.time-lastAttempt<PERIOD))return false;
    lastAttempt=s.time;const text=encodeTrip(s,world,body);if(!text||text===lastText)return false;
    try{storage.setItem(key,text);available=storage.getItem(key)===text;if(available)lastText=text;return available;}catch{available=false;return false;}
  }
  function clear(model=id){const k=tripKey(model);if(!enabled||!k||!storage)return false;
    try{storage.removeItem(k);return storage.getItem(k)===null;}catch{available=false;return false;}}
  function disable(){enabled=false;}
  return {policy,get checkpoint(){return resumed;},get available(){return available&&enabled;},save,clear,disable};
}
