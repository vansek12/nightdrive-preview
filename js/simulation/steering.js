// Directly commanded kinematic steering with physical tyre-contact self-alignment.
// The only inputs to road feel are front contact forces/loads, rolling speed and the
// physical rack. There is no road-centre, desired yaw, or drift-angle controller.
import {M5} from './vehicle-spec.js';
export const ROAD_WHEEL_LOCK=M5.roadWheelLock, HANDWHEEL_LOCK=M5.handwheelLock, STEERING_RATIO=M5.steeringRatio;
const clip=(x,l,u)=>Math.max(l,Math.min(u,x));
const approach=(value,target,distance)=>value+clip(target-value,-distance,distance);
const ease=x=>{const t=clip(x,0,1);return t*t*(3-2*t);};
// Unknown/default profiles remain the exact original path. Values must be
// finite and bounded even when a replay or stored settings are malformed.
export const usesControl2=input=>input?.controlProfile==='comfort'||input?.controlProfile==='drift'||input?.controlProfile==='realism'||input?.controlProfile==='custom';
export const controlGain=(input,key,min=50)=>Number.isFinite(input?.[key])?clip(input[key],min,150)/100:1;
export function resetSteering(s){
  s.steer=0; s.steerInput=0; s.handwheelAngle=0; s.handwheelVelocity=0;
  s.steeringAlignTorque=0; s.steeringDriverTorque=0; s.steeringScrub=0;
  s.steeringGrip=false; s.steeringGripStrength=0;
  s.steeringTravel=0; s.steeringHadTravel=false;
}

// Direct, bounded angle control at the tyres' fixed update frequency. The
// previous handwheelVelocity never carries signed inertia: releasing or
// reversing a key immediately changes direction. On arcade highway steering,
// its magnitude along the CURRENT target only bounds how fast rate can grow.
// Form an actual loaded-front-axle rolling target on release, not a lane,
// road-curvature, car yaw or position target.
export function advanceSteering(s,wheels,axis,h,base,held=false,spec=M5,analog=false,manualCounterBoost=true,response,tuning=null,arcadeEntrySpeed=0,keyboardSteerAge=1,keyboardRapidTime=0,arcadeCruiseRelease=0){
  const {roadWheelLock:lock,handwheelLock:wheelLock,steeringRatio:ratio}=spec;
  const angle=s.handwheelAngle,speed=Math.max(0,s.speed);
  axis=clip(Number.isFinite(axis)?axis:0,-1,1);
  const slip=Number.isFinite(s.slipAngle)?s.slipAngle:Math.atan2(s.vLat,Math.max(1,Math.abs(s.vFwd)));
  const engaged=held||Math.abs(axis)>1e-5;
  let load=0,weight=0,line=0,rolling=0,roadTorque=0;
  const t=Math.tan(s.steer);
  for(let i=0;i<2;i++){
    const w=wheels[i];
    if(!w.contact||!(w.fz>0))continue;
    load+=w.fz;
    const f=s.vFwd+w.x*s.omega,r=s.vLat+w.z*s.omega;
    rolling+=Math.abs(f)*.5;
    const gr=(w.peak>0?w.peak:w.fz*Math.max(.1,w.mu??.45));
    if(f>.8){line-=Math.atan2(r,f)*gr;weight+=gr;}
    // Observe actual contact self-aligning moments for telemetry; they
    // never become an accumulated acceleration of the handwheel.
    const blend=f/Math.hypot(f,.9),a=(w.alpha||0)/.17,k=(w.kappa||0)/.21;
    const trail=spec.mechanicalTrail+blend*spec.pneumaticTrail/(1+a*a+k*k);
    const den=1+w.x*t/base,lever=(1+t*t)/(den*den+t*t);
    roadTorque+=(w.fy||0)*trail*lever/ratio;
  }
  const validLoad=load>0,rollLine=weight>0?line/weight:0;
  const movement=clip(rolling/4,0,1),driveGain=Number.isFinite(response)?clip(response,.70,1.30):1;
  const enhanced=usesControl2(tuning)&&!analog; let target=angle,rate=0;
  if(engaged){
    const digital=!analog&&Math.abs(axis)>=.999;
    // Keep speed-sensitive lock as a stable, symmetric command range, not
    // as a delayed/inertial control. The thumb/stick owns its full range.
    // Smaller ordinary cruising lock; real sideslip continuously restores it.
    const arcadeKeyboard=enhanced&&digital&&tuning.controlProfile!=='realism'&&(tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift');
    const cruisePrecision=arcadeKeyboard?ease((speed-8)/16)*(1-ease((Math.abs(slip)-.045)/.22)):0;
    const centerLock=lock/(1+.0030*speed*speed)*(1-.50*cruisePrecision);
    const counter=axis*slip<-.024;
    // Enhanced counter assistance is a held opposing key's steering authority,
    // not a yaw/road-position target. A zero slider removes the extra lock
    // and effort while leaving normal steering under the player's command.
    const assist=enhanced?controlGain(tuning,'controlCounterAssist',0):1;
    const slideLock=Math.min(lock,Math.abs(slip)*(counter ? (enhanced&&digital ? .65+.17*assist : .82) : .65)+.08*(1-.52*cruisePrecision));
    target=axis*ratio*(digital?Math.max(centerLock,slideLock):lock);
    const sign=Math.sign(target-angle),unwind=clip(-angle*sign/.92,0,1);
    const skid=clip((Math.abs(slip)-.04)/.28,0,1);
    const high=clip((speed-16)/12,0,1);
    const base=9.9*(1-.16*high*(1-skid));
    const extra=unwind*8.5+(counter&&digital&&manualCounterBoost?3.2*skid:0);
    // A held analogue position uses a fast kinematic approach with no tail
    // after release; tiny A/D dabs still have a finite direct travel.
    rate=(digital?(base+extra)*driveGain:16.5+unwind*4)*spec.driverHandRate;
    if(enhanced&&digital){
      // Spatial, memoryless rate shaping: gentle entry near centre on fast
      // straights, progressively full travel as the key remains held, and
      // no previous-velocity tail. During a real loaded slide the launch
      // ease fades out; a deliberate opposite command keeps its own boost.
      const calm=1-ease((Math.abs(slip)-.04)/.16),speedFine=.35+.65*ease((speed-8)/18);
      const launch=1-calm*.36*(1-ease(Math.abs(angle)/.66))*speedFine*(1-unwind);
      const landing=1-calm*.45*(1-ease(Math.abs(target-angle)/.38));
      // Initial sensitivity fades out with actual sustained slip. A precision
      // preset must not slow the base hand effort at a genuine countersteer.
      const driver=base*launch*(1+(controlGain(tuning,'controlSensitivity')-1)*calm);
      const reversal=unwind*8.5*controlGain(tuning,'controlTransition');
      const help=counter?3.2*skid*assist:0;
      // Arcade keyboard: a dab on a fast straight should have a small rack
      // excursion, not expose the same launch rate as a deliberate held turn.
      // Hold age is reset on release or each new direction. This is bounded
      // gain scheduling, not filtering the axis or carrying its old sign.
      // Real slides restore the full steering range; slew remains bounded.
      const arcade=tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift';
      const precision=arcade&&tuning.controlProfile!=='realism'?
        1-calm*.58*ease((speed-10)/14)*(1-ease((keyboardSteerAge-.045)/.30)):1;
      rate=((driver+reversal)*precision+help)*landing*spec.driverHandRate;
      if(arcade&&tuning.controlProfile!=='realism'){
        // Bound actual road-wheel slew on medium/long turns and in an established
        // slide. Cap in road-wheel radians/sec (not steering-column ratio).
        const moving=ease((speed-8)/12),loaded=ease((Math.abs(slip)-.04)/.28);
        const launchRamp=.72+.28*ease(keyboardSteerAge/.28);
        const finish=.45+.55*ease(Math.abs(target-angle)/(.040*ratio));
        const maxRate=(.40+.45*loaded+.45*unwind)*launchRamp*finish*ratio*controlGain(tuning,'controlTransition');
        rate+=(Math.min(rate,maxRate)-rate)*moving;
      }
    }
  }else if(validLoad){
    // When the tyres roll sideways the unheld wheel follows their travel
    // line, including the front axle offset from COM. At a stop, centre.
    // Measured adhesion determines return speed only; no inertia memory.
    // Caster/jacking grows with actual front rolling angle. More
    // responsive steering geometry (M2's larger feedback coefficient)
    // retains a small static centring moment at large loaded slip; near
    // the centre the wheel follows the measured rolling line exactly.
    const centering=.08*clip((spec.steeringFeedback-1)/1.1,0,1)*clip((Math.abs(rollLine)-.15)/.17,0,1);
    target=clip(rollLine*movement*(1-centering),-lock,lock)*ratio;
    const grip=clip(weight/3800,0,1);
    rate=(10.5+9.5*grip+4*clip(Math.abs(slip)/.30,0,1))*spec.driverHandRate;
    // Bound the *instantaneous* rim travel on the loaded contact line;
    // straight return <= 848 deg/s, high-slip return <= 1593 deg/s.
    // No remembered previous motion, acceleration, or damping filter.
    rate=Math.min(rate,14.8+13*clip(Math.max(Math.abs(slip),Math.abs(rollLine))/.055,0,1));
    if(enhanced){
      const selfAlign=controlGain(tuning,'controlSelfAlign',0);
      // Blend towards the real front-contact rolling direction. Above 100%
      // increase rate rather than aiming beyond the measured rolling line.
      // At zero, a released rack only returns towards neutral; no yaw target.
      // Comfort, Drift and Custom use arcade caster ONLY during a genuine
      // forward slide. A short correction on a straight cannot turn the
      // released wheel in the opposite direction. At ~8 degrees body slip
      // the gate begins smoothly; at ~16 degrees it reaches full authority.
      // The contacted front wheels must actually be rolling in a compatible
      // counter direction; neither desired yaw nor road centre is consulted.
      // Named Realism retains the unrestricted physical caster calibration.
      const adaptive=tuning.controlProfile!=='realism';
      // A sequence of highway corrections can transiently reach 8–10° slip
      // as the chassis follows the last key. Do not treat that alone as a
      // request for opposite hands-off caster. A true 19–30° drift still has
      // the full contact-line authority; the additional threshold fades out.
      const alternation=adaptive&&(tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift')?ease((speed-34)/6)*ease(keyboardRapidTime/.25):0;
      const genuine=adaptive?ease((Math.abs(slip)-.14-.04*alternation)/.14)*ease((Math.max(0,s.vFwd)-3)/8)
        *ease((Math.max(0,-Math.sign(slip)*rollLine)-.025)/.07):1;
      target*=adaptive?Math.min(.98,selfAlign*.98)*genuine:Math.min(1,selfAlign);
      // A low-angle keyboard correction released at road speed isn't a
      // request for caster to enter an opposite lock. True drift caster keeps
      // its original range; the correction classification fades at real slip.
      if(adaptive&&(tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift')){
        const cruising=arcadeCruiseRelease*ease((speed-20)/6)*(1-ease((Math.abs(slip)-.20)/.14));
        target*=1-cruising;
      }
      // On an actual high-speed arcade slide, leave a small front tyre slip
      // angle instead of aligning exactly with its rolling line. It produces
      // real lateral contact force into the turn (no path/heading target).
      if(adaptive&&(tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift')){
        const high=ease((speed-22)/12),loadedSlide=ease((Math.abs(slip)-.16)/.22);
        const fast=ease((Math.max(speed,arcadeEntrySpeed)-37)/3.3),bite=spec.id==='m5'?.12+.13*fast:.065+.07*fast;
        target*=1-bite*high*loadedSlide;
      }
      const localSlip=Math.max(Math.abs(slip),Math.abs(rollLine));
      // Below 100%, blend only the physical rolling target. Return governs
      // the neutral approach independently; disabling caster does not make
      // the released handwheel hang in the previous direction. Above 100%
      // only the natural contact-response rate grows.
      const loadedRate=1+Math.max(0,selfAlign-1)*ease(localSlip/.18)*genuine;
      const calm=1-ease((localSlip-.025)/.07);
      const finish=1-calm*.32*(1-ease(Math.abs(target-angle)/.28));
      rate=Math.min(34,rate*controlGain(tuning,'controlReturn')*Math.max(.35,loadedRate)*finish);
      if(adaptive&&genuine>0&&selfAlign>0){
        // Bound assisted rack travel and ease its last part near the actual
        // contact target. The strength fades continuously, including 0→5%;
        // approach() cannot overshoot it or keep an old angular impulse.
        const limit=(12+13*genuine)*(1+Math.max(0,selfAlign-1)*.25)*controlGain(tuning,'controlReturn');
        const smoothed=Math.min(rate,limit)*(.50+.50*ease(Math.abs(target-angle)/.35));
        rate+=(smoothed-rate)*genuine*Math.min(1,selfAlign);
      }
      if(adaptive&&(tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift')){
        const moving=ease((speed-8)/12),loaded=ease((localSlip-.06)/.20),
          maxRate=(1.75-.25*loaded)*ratio*controlGain(tuning,'controlReturn');
        rate+=(Math.min(rate,maxRate)-rate)*moving;
      }
    }
  }
  if(enhanced&&tuning.controlProfile!=='realism'&&(tuning.physicsProfile==='comfort'||tuning.physicsProfile==='drift')){
    const highway=ease((speed-34)/6),error=target-angle;
    if(highway>0){
      // Do not jump the physical rack from a leftward sweep to full rightward
      // speed on one tick. Limit growth of velocity ALONG the new target;
      // discard old-direction velocity completely so no command lag/tail.
      // Actual steady held lock and true front-contact target stay unchanged.
      const same=Math.max(0,Math.sign(error)*(s.handwheelVelocity||0));
      const loaded=ease((Math.abs(slip)-.04)/.22),rise=(engaged?20+16*loaded:60-22*loaded)*ratio;
      const limited=Math.min(rate,same+rise*Math.max(0,h));
      rate+=(limited-rate)*highway;
      if(!engaged){
        // A 3-degree cruise correction must not snap back at the same
        // 100 degree/s rack rate as a large recovery. Keep finite arrival
        // (small positive floor), and retain strong true-slide countersteer.
        const small=1-ease((Math.abs(slip)-.07)/.18),proportional=.58*ratio+22*Math.abs(error);
        rate+=(Math.min(rate,proportional)-rate)*highway*small;
      }
    }
  }
  const q=clip(approach(angle,target,Math.max(0,h)*rate),-wheelLock,wheelLock);
  s.handwheelAngle=q; s.handwheelVelocity=h>0?(q-angle)/h:0; s.steer=q/ratio;
  s.steerInput=axis;s.steeringGrip=engaged;s.steeringGripStrength=engaged?1:0;
  s.steeringAlignTorque=validLoad?roadTorque:0;
  s.steeringDriverTorque=engaged?clip((target-angle)*8,-34,34):0;
  s.steeringScrub=0;s.steeringTravel=rollLine*ratio;s.steeringHadTravel=weight>0;
  const tan=Math.tan(s.steer);
  for(let i=0;i<2;i++)wheels[i].steer=Math.atan(tan/(1+wheels[i].x*tan/base));
}
