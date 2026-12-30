// Actual rendered trunk footprints only. No shoulder/road boundary collision.
import {travelDirection} from '../ui/route-navigation.js';
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
// Conservative rounded body shell (not mirrors/arms); the original models remain intact.
const shells=Object.freeze({m5:Object.freeze({width:.89,length:2.35,corner:.22,height:1.40}),m2:Object.freeze({width:.89,length:2.22,corner:.22,height:1.39})});
const pose=(s,out={})=>{out.x=s.x;out.y=s.y??0;out.z=s.z;out.yaw=s.yaw;out.time=s.time??0;out.distance=s.distance??0;out.speed=s.speed??0;return out;};
function separation(p,t,shape){
  const dx=t.x-p.x,dz=t.z-p.z,cos=Math.cos(p.yaw),sin=Math.sin(p.yaw);
  const qx=Math.abs(dx*cos-dz*sin)-shape.width+shape.corner,qz=Math.abs(dx*sin+dz*cos)-shape.length+shape.corner;
  return Math.hypot(Math.max(0,qx),Math.max(0,qz))+Math.min(Math.max(qx,qz),0)-shape.corner-t.radius;
}
function validTree(t){return t&&Number.isFinite(t.x+t.z+t.radius)&&t.radius>0;}
function vertical(p,t,shape){
  // The actual trunk starts at its canonical forest ground position. Avoid
  // scoring a body overlap with a trunk perched above/below the car.
  return !Number.isFinite(t.y+t.height)||p.y+shape.height>=t.y&&p.y+.13<=t.y+t.height;
}
function sample(p0,p1,yawDelta,u,p){
  p.x=p0.x+(p1.x-p0.x)*u;p.y=p0.y+(p1.y-p0.y)*u;p.z=p0.z+(p1.z-p0.z)*u;p.yaw=p0.yaw+yawDelta*u;
  return p;
}
export function sweepTreeImpact(previous,current,trees,vehicleId='m5'){
  const shape=shells[vehicleId]??shells.m5;
  if(!previous||!current||!Number.isFinite(previous.x+previous.y+previous.z+previous.yaw+current.x+current.y+current.z+current.yaw))return null;
  const dx=current.x-previous.x,dz=current.z-previous.z,dyaw=wrap(current.yaw-previous.yaw),travel=Math.hypot(dx,dz),sweep=travel+Math.abs(dyaw)*Math.hypot(shape.width,shape.length);
  if(sweep<1e-5||sweep>3)return null; // teleports/reset are not impacts
  let best=null,earliest=Infinity;const p={},extent=Math.hypot(shape.width,shape.length);
  for(const tree of trees??[]){
    if(!validTree(tree))continue;
    // Bounding circle is only a broad phase; it can never end a run.
    if(Math.hypot(tree.x-current.x,tree.z-current.z)>extent+tree.radius+sweep)continue;
    const hitAt=u=>{sample(previous,current,dyaw,u,p);return vertical(p,tree,shape)&&separation(p,tree,shape)<=0;};
    // A movement starting in a footprint after an external reset is not a new
    // collision unless it pushes deeper; normal contacts resolve immediately.
    if(hitAt(0)){
      const a=separation(p,tree,shape);sample(previous,current,dyaw,1,p);
      if(!vertical(p,tree,shape)||separation(p,tree,shape)>=a-1e-6)continue;
      if(earliest>0){earliest=0;best=tree;}continue;
    }
    // Fixed tick travel is short; sample at most 5 cm of swept shell distance,
    // then bisect actual rounded footprint contact to sub-millimetre accuracy.
    const count=Math.max(1,Math.ceil(sweep/.04));let lo=0;
    for(let i=1;i<=count;i++){
      const hi=i/count;if(hi>earliest+1/count)break;
      if(!hitAt(hi)){lo=hi;continue;}
      let a=lo,b=hi;for(let j=0;j<10;j++){const m=(a+b)*.5;if(hitAt(m))b=m;else a=m;}
      if(b<earliest){earliest=b;best=tree;}break;
    }
  }
  if(!best)return null;
  const at=sample(previous,current,dyaw,earliest,{});
  return {...at,fraction:earliest,tree:{x:best.x,y:best.y,z:best.z,radius:best.radius,id:best.id,cell:best.cell},speed:Number.isFinite(current.speed)?Math.max(0,current.speed):0};
}
export function safeLanePose(profile,z,direction=-1){
  const slope=profile.roadSlope(z),width=profile.roadHalfWidth(z),dir=direction===1?1:-1;
  const q=-dir*Math.min(1.25,Math.max(.5,width-1.6));
  return {x:profile.curve(z)+q*Math.hypot(1,slope),z,yaw:wrap(Math.atan(slope)+(dir===1?Math.PI:0)),direction:dir};
}
export function createTreeImpactTracker(world,vehicleId='m5',{enabled=true}={}){
  const profile=world.roadProfile;let previous=null,current={},history=[],lastStation=NaN,lastDistance=-Infinity;const candidates=[];
  function record(s,force=false){
    if(!Number.isFinite(s.z+s.x+s.yaw+s.roadOffset)||s.inBank)return;
    if(!force&&(s.gear<1||s.vFwd<1||Math.abs(s.slipAngle)>.22||Math.abs(s.z-lastStation)<4||s.distance-lastDistance<4))return;
    const direction=travelDirection(profile,s),width=profile.roadHalfWidth(s.z),yaw=wrap(Math.atan(profile.roadSlope(s.z))+(direction===1?Math.PI:0));
    if(!force&&(Math.abs(s.roadOffset)>width-1.0||Math.abs(wrap(s.yaw-yaw))>.38))return;
    const point=safeLanePose(profile,s.z,direction);
    // Record only driven safe sections; no future bend teleport/autopilot.
    history.push({...point,distance:s.distance??0});if(history.length>96)history.shift();lastStation=s.z;lastDistance=s.distance??0;
  }
  function reset(s){previous=pose(s);history=[];lastStation=NaN;lastDistance=-Infinity;record(s,true);}
  function retry(s){
    const direction=history.at(-1)?.direction??travelDirection(profile,s);
    let best=null,bestError=Infinity,fallback=null;
    for(let i=history.length-1;i>=0;i--){const p=history[i];if(p.direction!==direction)continue;
      const behind=(s.z-p.z)*direction;if(behind<10||behind>180)continue;
      if(!fallback)fallback=p;
      const dist=profile.arcLengthBetween(p.z,s.z),error=Math.abs(dist-85);
      if(dist>=45&&dist<=145&&error<bestError){best=p;bestError=error;}
    }
    return best??fallback??history.at(-1)??safeLanePose(profile,s.z,direction);
  }
  function step(s){
    if(!enabled)return null;
    if(!previous){reset(s);return null;}
    pose(s,current);const range=Math.min(8,Math.abs(current.z-previous.z)+4);
    let hit=null;
    if(world.treeColliders&&(current.x!==previous.x||current.z!==previous.z||current.yaw!==previous.yaw)){world.treeColliders(current.z,range,candidates);hit=sweepTreeImpact(previous,current,candidates,vehicleId);}
    if(hit){const retryPose=retry(s);return {...hit,retryPose};}
    const old=previous;previous=current;current=old;record(s);return null;
  }
  return {reset,step,retry,get checkpointCount(){return history.length;}};
}
