import * as T from 'three';
import {STEERING_AXIS,STEERING_LOCK,TIRE_LOCK} from './arms-motion.js';
import {frameTime,finite,ramp,spring,resetSpring,stepSpring} from './inertial-motion.js';
const sat=T.MathUtils.clamp;
// Hanging air freshener, effective-gravity pendulum relative to the vehicle
// reference frame. The actual GLB-independent cord + cutout place the centre
// of mass about 82 mm below the mount; its swing period is ~0.57 s.
export function createAirFreshenerMotion(pivot){
  const down=new T.Vector3(0,-1,0),twistAxis=new T.Vector3(0,1,0),gravity=new T.Vector3(),rod=new T.Vector3();
  const bodyAngles=new T.Euler(0,0,0,'YXZ'),bodyRotation=new T.Quaternion(),twistRotation=new T.Quaternion();
  const x=spring(),z=spring(),twist=spring();
  let seeded=false,previousOmega=0,previousVy=0,previousTime=0;
  const length=.082,g=9.81;
  function reset(){
    for(const slot of [x,z,twist])resetSpring(slot);
    seeded=false;previousOmega=previousVy=previousTime=0;
    pivot.quaternion.identity();
  }
  return {
    reset,
    update(dt,s){
      const h=frameTime(dt),yawVel=finite(s.omega),vy=finite(s.vy),time=finite(s.time);
      if(seeded&&time+1e-4<previousTime)reset();
      if(!seeded){previousVy=vy;previousOmega=yawVel;seeded=true;}
      const vertical=h>1e-6?sat((vy-previousVy)/h,-8,12):0,yawAccel=h>1e-6?sat((yawVel-previousOmega)/h,-6,6):0;
      previousTime=time;previousVy=vy;previousOmega=yawVel;
      // The mount is additionally accelerated by yaw because it is forward
      // of the car's centre. Ax in the vehicle points toward local -Z.
      const ax=finite(s.ay)+yawAccel*pivot.position.z-yawVel*yawVel*pivot.position.x;
      const az=-finite(s.ax)-yawAccel*pivot.position.x-yawVel*yawVel*pivot.position.z;
      bodyAngles.set(finite(s.pitch),0,-finite(s.roll));
      bodyRotation.setFromEuler(bodyAngles).invert();
      gravity.set(0,-g-vertical,0).applyQuaternion(bodyRotation);
      gravity.x-=ax;gravity.z-=az;
      const downForce=sat(-gravity.y,4.0,18);
      const naturalRate=Math.sqrt(downForce/length);
      let targetX=Math.atan2(gravity.x,downForce),targetZ=Math.atan2(gravity.z,downForce);
      const range=Math.hypot(targetX,targetZ);
      if(range>.58){targetX*=.58/range;targetZ*=.58/range;}
      const angleX=stepSpring(x,targetX,h,naturalRate,.29,.68),angleZ=stepSpring(z,targetZ,h,naturalRate,.29,.68);
      rod.set(Math.tan(angleX),-1,Math.tan(angleZ)).normalize();
      const angle=rod.angleTo(down);
      if(angle>.71)rod.lerp(down,(angle-.71)/angle).normalize();
      // Rotation around the hanging thread is a smaller, separately damped
      // response to yaw. No arbitrary perpetual sine-wave swinging at rest.
      const turn=stepSpring(twist,-yawVel*.12-yawAccel*.019,h,6,.47,.23);
      pivot.quaternion.setFromUnitVectors(down,rod).multiply(twistRotation.setFromAxisAngle(twistAxis,turn));
    },
    diagnostics(){return {side:x.value,longitudinal:z.value,twist:twist.value,sideVelocity:x.velocity,longitudinalVelocity:z.velocity};}
  };
}

// Presentation only: a discontinuous keyboard/contact-rate change is eased
// over a few milliseconds while the four physical road wheels and rack stay
// untouched. The visual error is never more than 3.5 degrees, including a
// full caster reversal, and a change of travel direction is visible on the
// same presentation frame. Both hands always solve against this same rim.
function steeringPresentation(){
  const maxError=3.5*Math.PI/180;
  let value=0,previous=0,seeded=false;
  return {update(actual,h){
    if(!seeded||!(h>0)){seeded=true;value=previous=actual;return actual;}
    const step=actual-previous;
    // Higher refresh already samples the solved rim more closely. Keep the
    // ease shorter at 120 Hz so it does not accumulate a second visual step.
    const tau=sat(.004+.96*h,.012,.020);
    let next=sat(actual+(value-actual)*Math.exp(-h/tau),actual-maxError,actual+maxError);
    // Never let an easing tail keep travelling in yesterday's direction.
    if(Math.abs(step)>1e-8&&(next-value)*step<=0)
      next=sat(value+.22*step,actual-maxError,actual+maxError);
    if(Math.abs(next-actual)<.00015)next=actual;
    previous=actual;value=next;return value;
  },reset(){seeded=false;value=previous=0;}};
}

// The parked sequence (42–50 s) shows hand-over-hand turns. At road speed
// the same driver makes short corrections. Blend the actual column travel
// into the compact driving arc, independently of tyre and caster forces.
export const arcadeSteeringLimit=profile=>profile==='drift'?82*Math.PI/180:profile==='comfort'||profile==='custom'?78*Math.PI/180:0;
export const ARCADE_VISUAL_RATE=6.4; // rad/s; a relaxed road sweep, not the mechanical caster rate
export function arcadeSteeringTarget(actual,profile,speed=0,grip=1,slideLoad=0){
  const roadSpeed=Math.abs(finite(speed)),slide=sat(finite(slideLoad),0,1);
  const base=arcadeSteeringLimit(profile)*(1-.14*ramp(roadSpeed,22,40))*(1-.12*slide);
  // In the reference sustained high-speed drift has many relaxed hands
  // moments, unlike the physical caster's unheld rack. Preserve its sign
  // and actual wheel travel for mechanics while limiting that unheld pose.
  // A brief release DURING a loaded slide should not animate a second turn
  // just because grip changed. Keep the actual caster/rack as the guide; a
  // quiet straight still benefits from the existing relaxed unheld arc.
  const limit=base*(1-(1-sat(finite(grip,1),0,1))*.44*ramp(roadSpeed,12,26)*(1-.85*slide));
  return limit>0?limit*Math.tanh(finite(actual)/limit):finite(actual);
}
// A moving wheel has angular momentum in its presentation, not in the
// physical rack. The desired travelling velocity follows the same signed
// solved rack, while acceleration and its rate of change are constrained.
// This replaces the previous instantaneous velocity reset at a reversal:
// first the driver's hands load, then the wheel swings through, then the
// effort unwinds. Parking retains the available mechanical lock and rate.
function arcadeSteeringPresentation(){
  const p=spring(),gripSlot=spring(1);let seeded=false,acceleration=0,target=0,lastActual=0,slideLoad=0;
  return {update(actual,h,profile,parking,lock,speed,manual,slip){
    const want=manual?1:0;
    // High-speed drift corrections have more perceived arm/rim weight than
    // a low-speed sweep. Derive load continuously from solved slip and speed;
    // no steering axis prediction, road centre or physics write.
    const load=ramp(Math.abs(finite(speed)),18,33)*ramp(Math.abs(finite(slip)),.08,.24);
    if(!seeded){lastActual=actual;slideLoad=load;resetSpring(gripSlot,want);target=arcadeSteeringTarget(actual,profile,speed,want,slideLoad)*(1-parking)+actual*parking;seeded=true;resetSpring(p,target);return target;}
    if(!(h>0))return p.value;
    const actualRate=sat((actual-lastActual)/h,-24,24);lastActual=actual;
    // Keep the accepted hand-over-hand parking/full-lock controller intact.
    // The moving-road weight takes over only where the road grip begins;
    // preserve angular velocity across that boundary rather than reseeding.
    if(parking>=.08){
      slideLoad=0;
      const oldGrip=gripSlot.value,gripRate=manual?20:8;
      gripSlot.value+=(want-gripSlot.value)*(-Math.expm1(-gripRate*h));gripSlot.velocity=(gripSlot.value-oldGrip)/h;
      const short=arcadeSteeringTarget(actual,profile,speed,gripSlot.value);target=short+(actual-short)*parking;
      const rate=ARCADE_VISUAL_RATE+9.6*parking,steps=Math.max(1,Math.ceil(h*120)),dt=h/steps;
      for(let i=0;i<steps;i++){
        const old=p.value;
        if((target-old)*p.velocity<0)p.velocity=0;
        stepSpring(p,target,dt,21+27*parking,1,lock);
        p.value=old+sat(p.value-old,-rate*dt,rate*dt);p.velocity=sat(p.velocity,-rate,rate);
        if((target-old)*(target-p.value)<0)resetSpring(p,target);
      }
      if(Math.abs(p.value-target)<.00015&&Math.abs(p.velocity)<.004)resetSpring(p,target);
      acceleration=0;return p.value;
    }
    // Fixed substeps give the same visible torque envelope at 30, 60 and
    // high-refresh displays; no input sampling or state writes occur here.
    const steps=Math.max(1,Math.ceil(h*240)),dt=h/steps;
    // Motion already travelling towards neutral can begin unloading the
    // planted guide a fraction sooner. This bounded 32ms observation
    // cannot predict a new turn or cross the actual rack's sign.
    const unload=actual*actualRate<0?Math.min(Math.abs(actual),Math.abs(actualRate)*.032*ramp(Math.abs(finite(speed)),12,24)):0;
    const observed=actual-Math.sign(actual)*unload;
    for(let i=0;i<steps;i++){
      slideLoad+=(load-slideLoad)*(-Math.expm1(-8*dt));
      stepSpring(gripSlot,want,dt,manual?17:11,1,1);
      if(gripSlot.value<0){gripSlot.value=0;if(gripSlot.velocity<0)gripSlot.velocity=0;}
      const short=arcadeSteeringTarget(observed,profile,speed,gripSlot.value,slideLoad);
      target=short+(actual-short)*parking;
      const error=target-p.value;
      // Small loaded corrections receive extra weight; a genuine large
      // reversal retains the brisk sweep so countersteer stays readable.
      const correction=slideLoad*(1-ramp(Math.abs(error),.55,1.45));
      const rate=ARCADE_VISUAL_RATE*(1-.10*correction)+9.6*parking;
      const gain=16+25*parking-2.5*correction,servo=60+30*parking-9*correction;
      const desired=rate*Math.tanh(gain*error/rate);
      const braking=(desired-p.velocity)*p.velocity<0;
      // Retain full braking authority for a sign change: a delayed guide
      // would disguise a countersteer. The finite acceleration/jerk caps
      // soften small loaded corrections without a dead zone.
      const cap=(braking?150-25*correction:85-22*correction)+350*parking;
      const jerk=(braking?4000-1300*correction:2200-850*correction)+12000*parking;
      const wantedAccel=sat((desired-p.velocity)*servo,-cap,cap);
      acceleration+=sat(wantedAccel-acceleration,-jerk*dt,jerk*dt);
      // A limit that changes during move-off is approached with finite
      // braking rather than instantly clamping yesterday's momentum.
      let velocity=p.velocity+acceleration*dt;
      if(Math.abs(p.velocity)<=rate&&Math.abs(velocity)>rate){velocity=sat(velocity,-rate,rate);acceleration=(velocity-p.velocity)/dt;}
      let value=p.value+.5*(p.velocity+velocity)*dt;
      if(Math.abs(value)>=lock){value=sat(value,-lock,lock);if(velocity*value>0){velocity=0;acceleration=0;}}
      // Exact neutral/settled snapping is permitted only below a tiny
      // sub-pixel displacement AND negligible travel/acceleration, not
      // at a moving target reversal. Near-zero damped tail is not motion.
      p.value=value;p.velocity=velocity;
      if(Math.abs(error)<.00015&&Math.abs(p.velocity)<.004&&Math.abs(acceleration)<.08){resetSpring(p,target);acceleration=0;}
    }
    return p.value;
  },diagnostics(){return {velocity:p.velocity,acceleration,target,grip:gripSlot.value,slideLoad};},reset(){seeded=false;target=acceleration=lastActual=slideLoad=0;resetSpring(gripSlot,1);resetSpring(p);}};
}
export function createVehicleAnimation({car,body,freshener,steeringPivot,steeringFrame,paddleRig,arms,driverBody,wheels:wheelVisuals,instruments,wipers,brakeMaterials},{smoothSteering=false,controlProfile='legacy'}={}){
  let wheelAngle=0,physicalWheelAngle=0; const steerDisplay=smoothSteering?steeringPresentation():null,arcadeDisplay=arcadeSteeringPresentation();
  const pendulum=freshener?createAirFreshenerMotion(freshener):null,steerAxis=steeringFrame?.axis??STEERING_AXIS;
  const lock=finite(steeringFrame?.lock,STEERING_LOCK),tireLock=finite(steeringFrame?.tireLock,TIRE_LOCK);
  const brakeEmit=spring(.48);
  return {
    setOptions(options={}){
      if(typeof options.controlProfile==='string'&&options.controlProfile!==controlProfile){
        const wasArcade=arcadeSteeringLimit(controlProfile)>0;
        controlProfile=options.controlProfile;
        if(wasArcade!==(arcadeSteeringLimit(controlProfile)>0)){steerDisplay?.reset();arcadeDisplay.reset();}
      }
    },
    update(dt,s,wiperFrame){
      const h=frameTime(dt);
      car.position.set(finite(s.x),0,finite(s.z));car.rotation.y=finite(s.yaw);
      // Actual suspension state drives the world-space body, wheels AND
      // physical mount points. Camera head effects never feed chassis motion.
      body.position.y=finite(s.heave);body.rotation.x=finite(s.pitch);body.rotation.z=-finite(s.roll);
      instruments?.update(h,s);wipers?.update(finite(s.time),finite(s.speed),wiperFrame);
      const target=.48+2.4*Math.max(finite(s.brake),finite(s.handbrake));
      // LEDs still respond promptly; no flickering due to rack or throttle.
      const light=stepSpring(brakeEmit,target,h,28,1,3);
      for(const m of brakeMaterials??[])m.emissiveIntensity=light;
      if(wheelVisuals){
        for(let i=0;i<4;i++){
          const wv=wheelVisuals[i],wp=s.wheels?.[i];
          if(!wv||!wp)continue;
          wv.steerPivot.rotation.y=wp.isFront?finite(wp.steer):0;
          wv.steerPivot.position.y=wv.baseY+sat(finite(wp.comp,.112)-.112,-.09,.09);
          // Keep the angle bounded numerically over very long drives.
          wv.spinAngle=(wv.spinAngle-finite(wp.omega)*h)%(2*Math.PI);
          if(wv.spinAxis)wv.spinPivot.quaternion.setFromAxisAngle(wv.spinAxis,wv.spinAngle);
          else wv.spinPivot.rotation.x=wv.spinAngle;
        }
      }
      physicalWheelAngle=sat(finite(s.handwheelAngle,finite(s.steer)/tireLock*lock),-lock,lock);
      const arcade=arcadeSteeringLimit(controlProfile)>0;
      const parking=arcade?1-ramp(Math.abs(finite(s.speed)),1.6,7.8):0;
      wheelAngle=sat(arcade?arcadeDisplay.update(physicalWheelAngle,h,controlProfile,parking,lock,s.speed,s.steeringGrip!==false||Math.abs(finite(s.steerInput))>.025,s.slipAngle):steerDisplay?steerDisplay.update(physicalWheelAngle,h):physicalWheelAngle,-lock,lock);
      if(steeringPivot)steeringPivot.quaternion.setFromAxisAngle(steerAxis,wheelAngle);
      const shift=paddleRig?.update(s);
      if(shift)arms?.updatePaddles?.(shift.left,shift.right,paddleRig.contacts);
      const handsMode=arcade?(parking<.08&&Math.abs(wheelAngle)<=arcadeSteeringLimit(controlProfile)+.075?'road':'park'):false;
      arms?.update(wheelAngle,h,s,handsMode);
      driverBody?.update(h,s);
      pendulum?.update(h,s);
    },
    reset(){
      wheelAngle=physicalWheelAngle=0;steerDisplay?.reset();arcadeDisplay.reset();pendulum?.reset();resetSpring(brakeEmit,.48);
      for(const m of brakeMaterials??[])m.emissiveIntensity=.48;
      paddleRig?.reset();arms?.reset();driverBody?.reset();steeringPivot?.quaternion.identity();
      if(wheelVisuals)for(const wv of wheelVisuals)if(wv){wv.spinAngle=0;if(wv.spinAxis)wv.spinPivot.quaternion.identity();else wv.spinPivot.rotation.x=0;wv.steerPivot.rotation.y=0;}
      // Reset gauge inertia with the documented existing update API.
      // Wiper phase and other cabin controls remain owned by cockpit.js.
    },
    diagnostics(){return {wheelAngle,physicalWheelAngle,visualMode:arcadeSteeringLimit(controlProfile)>0?'arcade':'physical',controlProfile,visualSteering:arcadeSteeringLimit(controlProfile)>0?arcadeDisplay.diagnostics():null,pendulum:pendulum?.diagnostics()??null,paddles:paddleRig?.diagnostics()??null};}
  };
}
