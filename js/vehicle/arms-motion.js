import * as T from 'three';
export const STEERING_AXIS=new T.Vector3(0,.368,Math.sqrt(1-.368**2));
export const STEERING_LOCK=1.1*Math.PI*2;
export const TIRE_LOCK=.58;
// Native fingers and palm need roughly 13–14 cm of tangential room at the
// measured BMW rim radii. One separation is shared by seated and travelling
// hands, so a transferring hand cannot cross the guide as it uncurls.
export const HAND_SEPARATION=.82;
const clamp=T.MathUtils.clamp;
const smooth=x=>{const t=clamp(x,0,1);return t*t*(3-2*t);};
// A steering-mesh bounding box contains the horn/spokes. Its mid-depth
// is not where fingers wrap the outer leather. Sample only the ring and
// fit its depth + slight tilt in the wheel rest frame, once at loading.
export function fitRimLeather(frame,positions,transform){
  const n=24,tau=Math.PI*2,lo=new Float64Array(n).fill(Infinity),hi=new Float64Array(n).fill(-Infinity);
  const p=new T.Vector3();
  for(let i=0;i<positions.count;i++){
    p.fromBufferAttribute(positions,i);if(transform)p.applyMatrix4(transform);p.sub(frame.center);
    const x=p.dot(frame.right),y=p.dot(frame.up),r=Math.hypot(x,y);
    if(r<frame.radius-.006||r>frame.radius+2*frame.tube)continue;
    const j=(Math.round(Math.atan2(y,x)*n/tau)+n)%n,z=p.dot(frame.axis);
    lo[j]=Math.min(lo[j],z);hi[j]=Math.max(hi[j],z);
  }
  let mean=0,cos=0,sin=0;
  for(let j=0;j<n;j++){
    const prev=(j+n-1)%n,next=(j+1)%n;
    const min=Math.min(lo[prev],lo[j],lo[next]),max=Math.max(hi[prev],hi[j],hi[next]);
    if(!Number.isFinite(min+max)||max-min<.004)return frame;
    const mid=(min+max)*.5,theta=tau*j/n;
    mean+=mid/n;cos+=2*mid*Math.cos(theta)/n;sin+=2*mid*Math.sin(theta)/n;
  }
  // Body centre / column pivot are intentionally left untouched.
  frame.leather={mean,cos,sin};return frame;
}
export function depthAt(frame,seat){
  const f=frame.leather;return f?f.mean+f.cos*Math.cos(seat)+f.sin*Math.sin(seat):0;
}
export function wheelFrame(body,rim,fallback){
  const axis=STEERING_AXIS.clone(),right=new T.Vector3(1,0,0),up=new T.Vector3(0,axis.z,-axis.y);
  if(!rim?.geometry?.attributes.position)return {center:fallback.clone(),axis,right,up,radius:.181,tube:.017};
  body.updateWorldMatrix(true,false);rim.updateWorldMatrix(true,false);
  const local=new T.Matrix4().copy(body.matrixWorld).invert().multiply(rim.matrixWorld);
  const positions=rim.geometry.attributes.position,p=new T.Vector3();
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity,minN=Infinity,maxN=-Infinity;
  for(let i=0;i<positions.count;i++){
    p.fromBufferAttribute(positions,i).applyMatrix4(local);
    const x=p.dot(right),y=p.dot(up),n=p.dot(axis);
    minX=Math.min(minX,x);maxX=Math.max(maxX,x);
    minY=Math.min(minY,y);maxY=Math.max(maxY,y);
    minN=Math.min(minN,n);maxN=Math.max(maxN,n);
  }
  const center=right.clone().multiplyScalar((minX+maxX)/2)
    .addScaledVector(up,(minY+maxY)/2).addScaledVector(axis,(minN+maxN)/2);
  const outer=Math.min(maxX-minX,maxY-minY)/2,tube=.0168;
  return fitRimLeather({center,axis,right,up,radius:outer-tube,tube},positions,local);
}
export function radialAt(frame,angle,out=new T.Vector3()){return out.copy(frame.right).multiplyScalar(Math.cos(angle)).addScaledVector(frame.up,Math.sin(angle));}
export function tangentAt(frame,angle,out=new T.Vector3()){return out.copy(frame.right).multiplyScalar(-Math.sin(angle)).addScaledVector(frame.up,Math.cos(angle));}
export function rimDistance(frame,point,wheel=0){
  const d=point.clone().sub(frame.center),x=d.dot(frame.right),y=d.dot(frame.up);
  return Math.hypot(Math.hypot(x,y)-frame.radius,d.dot(frame.axis)-depthAt(frame,Math.atan2(y,x)-wheel));
}
// A closed palm and a landing palm share the same shoulder reach and grasp
// speed. Otherwise a fast reversal can land outside the wrist's reachable
// sector, then snap back inside it on the next (now "gripped") frame.
function leatherTravel(hand,angle,delta,dt,grip){
  const speed=Math.abs(delta)/dt,offset=(angle-hand.neutral)*hand.side;
  const room=Math.max(0,Math.sign(delta)*hand.side>0?hand.topReach-offset:offset+hand.bottomReach);
  const rate=grip===true?8.5+1.1*smooth((speed-6)/12):
             grip===false?4.7+1.5*smooth((speed-3)/12):6.8;
  const easy=grip===undefined?1:.22+.78*smooth(room/.18);
  return Math.sign(delta)*Math.min(Math.abs(delta),rate*dt*easy,room);
}
// A moving-driver sweep has a planted upper guide and a lower hand that
// slides along the rim rather than being dragged into an impossible wrist
// angle. At neutral both follow ten-and-two rigidly. Soft limits are C1,
// giving a readable crossover on either side while the lower palm remains
// anatomically reachable. Geometry and actual rim depth are still solved
// by the native rig every frame.
function roadSeat(h,wheel){
  const signed=wheel*h.side;
  const soft=(n,start,cap)=>n<=start?n:start+(cap-start)*Math.tanh((n-start)/(cap-start));
  const top=Math.min(h.topReach,1.30),bottom=Math.min(h.bottomReach,.90);
  const offset=signed>=0?soft(signed,top*.69,top):-soft(-signed,bottom*.60,bottom);
  return h.driveSeat+offset*h.side;
}
// Anatomical ten-and-two grip allows the guiding hand to cross the top.
// Release in order: open fingers, move out, slide to
// the new seat on the leather, return, close. The other hand always guides.
export class SteeringHands{
  constructor(lock=STEERING_LOCK,anatomical=false){
    this.lock=Number.isFinite(lock)&&lock>0?lock:STEERING_LOCK;this.anatomical=anatomical;
    this.hands=[
      {side:-1,driveSeat:anatomical?Math.PI*5/6:Math.PI-.055,restSeat:Math.PI*5/6},
      {side:1,driveSeat:anatomical?Math.PI/6:.055,restSeat:anatomical?-Math.PI*.31:-Math.PI/6}
    ];
    for(const h of this.hands){
      h.topReach=anatomical?1.56:1.05;h.bottomReach=anatomical?1.02:.77;
      h.topTransfer=anatomical?1.18:.81;h.bottomTransfer=anatomical?.78:.61;
    }
    this.reset();
  }
  clearSeat(h,seat,minimum=HAND_SEPARATION){
    if(!this.anatomical)return seat;
    const guide=this.hands.find(g=>g!==h);
    return h.side<0?Math.max(seat,guide.angle+minimum):Math.min(seat,guide.angle-minimum);
  }
  reset(){this.previous=0;this.release=null;this.regrips=0;this.parked=false;this.parkTime=0;this.arcade=false;
    for(const h of this.hands)Object.assign(h,{neutral:h.driveSeat,angle:h.driveSeat,lift:0,open:0,roll:0,lead:0,rate:0,phase:'grip',arcadeSeat:h.driveSeat,roadOffset:0});}
  step(angle,dt,telemetry,arcade=false){
    const target=Number.isFinite(angle)?clamp(angle,-this.lock,this.lock):this.previous;
    const frameDt=clamp(Number.isFinite(dt)?dt:0,0,.125);
    if(arcade==='road'&&!this.release){
      // A parking transfer in flight finishes before entering this mode.
      // On entry preserve the exact previous pose, then ease towards the
      // road grip; no teleport when the car accelerates out of full lock.
      for(const h of this.hands){
        if(this.arcade!=='road')h.roadOffset=h.angle-roadSeat(h,this.previous);
        h.neutral=h.driveSeat;
        const offsetStep=h.roadOffset*Math.expm1(-12*frameDt);
        h.roadOffset+=clamp(offsetStep,-4*frameDt,4*frameDt);
        const desired=roadSeat(h,target)+h.roadOffset;
        const travel=clamp(desired-h.angle,-10*frameDt,10*frameDt);
        h.rate=frameDt?travel/frameDt:0;h.angle+=travel;
        const sliding=frameDt&&Math.abs(travel-(target-this.previous))>.006&&
          ((target*h.side<0&&Math.abs(target)>h.bottomReach*.65)||Math.abs(h.roadOffset)>.10);
        const releaseTarget=sliding&&target*h.side<0?.075*smooth((Math.abs(target)-h.bottomReach*.65)/.40):0;
        h.open+=(releaseTarget-h.open)*(-Math.expm1(-22*frameDt));
        if(h.open<.0001)h.open=0;
        h.lift=h.roll=h.lead=0;h.phase=sliding?'slip':'grip';
      }
      this.parkTime=0;this.parked=false;this.arcade='road';this.previous=target;return this.hands;
    }
    if(arcade===true&&!this.release){
      // Finish the last parking transfer first. Ease the existing palm
      // positions back into a driving grip while following the moving rim.
      const off=telemetry?.ignitionOn===false||(telemetry?.engineRunning===false&&telemetry?.ignitionOn!==true&&!telemetry?.engineStarting);
      const still=off&&Number.isFinite(telemetry?.speed)&&Math.abs(telemetry.speed)<.25&&Math.abs(target)<.12&&telemetry?.steeringGrip!==true;
      this.parkTime=still?Math.min(.4,this.parkTime+frameDt):0;this.parked=this.parkTime>=.3999;
      for(const h of this.hands){
        h.neutral=this.parked?h.restSeat:h.driveSeat;
        if(!this.arcade)h.arcadeSeat=h.angle-this.previous;
        const slide=(h.neutral-h.arcadeSeat)*(-Math.expm1(-10*frameDt));
        h.arcadeSeat+=clamp(slide,-6*frameDt,6*frameDt);
        if(Math.abs(h.arcadeSeat-h.neutral)<1e-5)h.arcadeSeat=h.neutral;
        const pose=h.arcadeSeat+target;h.rate=frameDt?(pose-h.angle)/frameDt:0;h.angle=pose;
        h.lift=h.open=h.roll=h.lead=0;h.phase='grip';
      }
      this.arcade=true;this.release=null;this.previous=target;return this.hands;
    }
    if(this.arcade){this.arcade=false;}
    if(frameDt===0){this.previous=target;return this.hands;}
    const steps=Math.max(1,Math.ceil(frameDt*120));
    const delta=(target-this.previous)/steps;
    for(let i=0;i<steps;i++)this.advance(this.previous+delta*(i+1),delta,frameDt/steps,telemetry,arcade==='park');
    this.previous=target;return this.hands;
  }
  advance(wheel,delta,dt,telemetry,arcadePark=false){
    // At a true key-off stop, let the left hand settle at ten and the
    // right support its weight lower on the rim. Use the same push-pull
    // transfer as driving, so a supported finger never jumps off leather.
    // Ignition-on (including cranking), any steer intent or coasting
    // cancels the rest pose. Dwell and hysteresis prevent idle chatter.
    const off=telemetry?.ignitionOn===false||
      (telemetry?.engineRunning===false&&telemetry?.ignitionOn!==true&&!telemetry?.engineStarting);
    const still=(off||arcadePark)&&Number.isFinite(telemetry?.speed)&&Math.abs(telemetry.speed)<(this.parked?.60:.25)&&
      Math.abs(wheel)<(this.parked?.20:.12)&&Math.abs(delta/dt)<.20&&
      telemetry?.steeringGrip!==true&&Math.abs(telemetry?.steerInput||0)<.06&&Math.abs(telemetry?.throttle||0)<.08;
    this.parkTime=still?Math.min(.4,this.parkTime+dt):0;
    const parked=this.parkTime>=.3999;
    if(parked!==this.parked){
      this.parked=parked;
      for(const h of this.hands)h.neutral=parked?h.restSeat:h.driveSeat;
    }
    const direction=Math.sign(delta);
    let next=null;
    for(const h of this.hands){
      if(this.release?.h===h)continue;
      h.lift=0;h.open=0;h.roll=0;h.lead=0;
      // The physical column can briefly exceed 23 rad/s on caster-assisted
      // countersteer. A wrist cannot follow that rate through full lock.
      // Let the leather slide under the fingers and make a controlled
      // push-pull adjustment; never slow the actual visible steering wheel.
      let travel=leatherTravel(h,h.angle,delta,dt,telemetry?.steeringGrip);
      // A wrist accelerates along the leather, independently of the actual
      // rim angle. Open or sliding fingers may let that leather move under
      // the palm; never pull the palm off the rim or delay the column. On a
      // reversal begin the new direction now, without an old angular tail.
      const travelDirection=Math.sign(travel),lastRate=Math.sign(h.rate)===travelDirection?Math.abs(h.rate):0;
      travel=travelDirection*Math.min(Math.abs(travel),(lastRate+120*dt)*dt);
      if(this.anatomical&&travel*h.side>0){
        // A genuine crossover has both palms on one side of the wheel.
        // Leave a full hand's space at leather contact, not overlapping
        // skin. The open travelling hand has slightly more clearance.
        const other=this.hands.find(g=>g!==h),separation=(other.angle-h.angle)*h.side;
        const minimum=HAND_SEPARATION;
        travel=Math.sign(travel)*Math.min(Math.abs(travel),Math.max(0,separation-minimum));
      }
      h.angle+=travel;h.rate=travel/dt;
      const offset=h.angle-h.neutral;
      h.phase=Math.abs(travel-delta)>1e-6?'slip':'grip';
      const recenter=Math.abs(wheel)<(this.parked?.20:.045)&&Math.abs(delta)<.0025&&Math.abs(offset)>.05;
      if(!this.release&&((Math.abs(offset)>(offset*h.side>0?h.topTransfer:h.bottomTransfer)&&Math.sign(offset)===direction)||recenter)){
        if(!next||Math.abs(offset)>next.priority)next={h,dir:recenter?0:direction,priority:Math.abs(offset)};
      }
    }
    // Direct rack reversal can momentarily be faster than either wrist.
    // If both closed palms would merely slip at once, begin a physical
    // transfer immediately: keep the upper guiding palm near the moving
    // leather and release the lower/most displaced hand for its catch.
    // This does not delay or alter the actual simulated column angle.
    if(!this.release&&!next&&direction&&telemetry?.steeringGrip!==undefined&&
       this.hands.every(h=>h.phase==='slip')&&
       (Math.abs(delta/dt)>4.4||this.hands.some(h=>Math.abs(h.angle-h.neutral)>.45))){
      for(const h of this.hands){
        const away=Math.max(0,(h.angle-h.neutral)*direction);
        const priority=away+.24*(h.side*direction<0)+.10*Math.abs(h.angle-h.neutral);
        if(!next||priority>next.priority)next={h,dir:direction,priority};
      }
    }
    const r=this.release;
    if(r){
      const h=r.h,prev=h.angle;
      r.t=Math.min(1,r.t+dt/r.duration);
      const u=r.t,elapsed=u*r.duration;
      // A regrip is a contact transfer, not a pre-recorded angle tween.
      // Carry the departing hand's actual tangent velocity while the fingers
      // uncurl. Its contribution dies before the maximum reach (C1 release).
      const departure=r.from+r.entryRate*r.departTime*(-Math.expm1(-elapsed/r.departTime));
      // While airborne the palm can change where it will meet the rim. Use
      // measured wheel travel, never the key or a visually invented rack.
      // Ease out this replan before touchdown so fingers do not chase a seat.
      const speed=delta/dt,follow=1-smooth((u-.59)/.19);
      const learn=1-Math.exp(-dt*13*follow);
      const aim=this.clearSeat(h,h.neutral-.39*clamp(speed/3.5,-1,1));
      r.seat+=(aim-r.seat)*learn;
      // Match the incoming leather speed while closing, not one frame after
      // attaching. At fast caster speeds the leather still slips under skin.
      const seated=smooth((u-.67)/.26),guide=telemetry?.steeringGrip;
      r.carry+=leatherTravel(h,r.seat+r.carry,delta,dt,guide)*seated;
      const catchSeat=this.clearSeat(h,r.seat+r.carry);
      h.angle=this.clearSeat(h,T.MathUtils.lerp(departure,catchSeat,smooth((u-.04)/.87)));
      h.rate=(h.angle-prev)/dt;
      h.open=smooth(u/.22)*smooth((1-u)/.22);
      h.lift=.027*smooth((u-.08)/.22)*smooth((.92-u)/.22);
      // Unload the heel of the open palm a little. Closed fingers retain
      // the original authored wrap and the guide hand remains on the leather.
      h.roll=.15*(h.lift/.027)*h.open;
      // Lead with the thumb towards the next seat, not with a rigid flat
      // palm. Both the approach direction and the clearance come from this
      // transfer, so a reversal re-plans the reach. No twist when seated.
      const reach=(r.seat+r.carry-departure)*h.side;
      h.lead=h.lift>0?.12*clamp(reach/.70,-1,1)*(h.lift/.027)*h.open:0;
      h.phase='regrip';
      if(u>=1){h.lift=h.open=h.roll=h.lead=0;h.phase='grip';this.release=null;}
    }else if(next&&dt>0){
      const h=next.h;
      const offset=(h.angle-h.neutral)*h.side;
      const room=Math.sign(h.rate)*h.side>0?h.topReach-offset:offset+h.bottomReach;
      const departTime=clamp(room/Math.max(.001,Math.abs(h.rate)),.0001,.026);
      this.release={h,t:0,from:h.angle,seat:this.clearSeat(h,h.neutral-next.dir*.39),carry:0,departTime,
        entryRate:h.rate,duration:this.parked&&next.dir===0?.55:telemetry?.steeringGrip===true?.325:.34};
      h.phase='regrip';this.regrips++;
    }
    // When the wheel rolls through *both* palms, relax the upper thumb/
    // finger row of one glove. The opposite hand stays closed and at the
    // leather. Clearance is a small fraction of the fully-open morph.
    if(!this.release&&telemetry?.steeringGrip!==undefined&&this.hands.every(h=>h.phase==='slip')){
      const upper=this.hands[0].angle>this.hands[0].neutral?this.hands[1]:this.hands[0];
      upper.open=.09*smooth((Math.abs(delta)/Math.max(dt,1e-5)-5)/14);
    }
  }
}
const axisTmp=new T.Vector3(),bendTmp=new T.Vector3();
export function solveElbow(shoulder,wrist,pole,upper=.29,lower=.267,out=new T.Vector3()){
  const axis=axisTmp.subVectors(wrist,shoulder),distance=axis.length();axis.multiplyScalar(1/Math.max(distance,1e-6));
  const d=clamp(distance,.001,upper+lower-.0001),along=(upper*upper-lower*lower+d*d)/(2*d);
  const h=Math.sqrt(Math.max(0,upper*upper-along*along));
  const bend=bendTmp.copy(pole).addScaledVector(axis,-pole.dot(axis));
  if(bend.lengthSq()<1e-7)bend.set(0,-1,0).addScaledVector(axis,axis.y);
  return out.copy(shoulder).addScaledVector(axis,along).addScaledVector(bend.normalize(),h);
}


export { createDrivingGloveFinish } from './glove-finish.js';

