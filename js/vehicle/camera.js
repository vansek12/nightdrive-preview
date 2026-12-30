import * as T from 'three';
import {finite,frameTime,ramp,wrapAngle,expApproach,spring,resetSpring,stepSpring} from './inertial-motion.js';

/** Position in metres relative to the actual BMW model (left-hand drive).
 * Wheel center is (-.4004,.77475,-.4422). Seat bounds keep the driver's
 * eye out of the side glass/roof, even when keys are held for minutes. */
// Level driver view: eye aligned with the actual steering-wheel centre.
// The neutral eye is calibrated 27 mm lower and 10 mm rearward so the real
// instrument cluster and bonnet remain visible without aiming down.
export const DRIVER_EYE=Object.freeze({x:-.4004,y:.995,z:.150});
// The recorded E34 cockpit frames place the wheel left of screen centre.
// Shift within the physical driver seat toward the centre console,
// rearward and up; the actual WebGPU comparison rejected the lower rearward eye because it clips the torso.
export const ARCADE_DRIVER_EYE=Object.freeze({x:-.350,y:1.045,z:.190});
const limits=Object.freeze({x:[-.49,-.31],y:[.985,1.135],z:[.045,.255]});
const sat=T.MathUtils.clamp;
const dv=T.MathUtils.degToRad;
const deg=T.MathUtils.radToDeg;
// No permanent artistic tilt or glance towards the passenger seat.
export const DRIVER_PITCH=0, DRIVER_YAW=0;
// The moving cabin reference shows ~10% horizontal and ~6.7% vertical
// instrument-centre travel across opposing corners. Screen-space anchors
// include perspective and FOV, so these are restrained optical bounds,
// not a claimed reconstruction of the reference game's camera variables.
export const DYNAMIC_VIEW_LIMITS=Object.freeze({pitch:dv(3.3),roll:dv(4.0),yaw:dv(9.5)});
const {pitch:pitchLimit,roll:rollLimit,yaw:lookLimit}=DYNAMIC_VIEW_LIMITS;
// Preserve small intentional movements; compress only close to the anatomical
// bound. Unlike a hard clamp this does not introduce a sudden rate corner.
const softBound=(x,limit,knee=.72)=>{
  const a=Math.abs(x),k=limit*knee;
  return a<=k?x:Math.sign(x)*(k+(limit-k)*Math.tanh((a-k)/(limit-k)));
};
export function drivingGaze(s){
  const forward=finite(s.vFwd,finite(s.speed)),speed=Math.max(0,finite(s.speed));
  const rawSlip=Number.isFinite(s.vLat)?Math.atan2(s.vLat,Math.max(1,forward)):finite(s.slipAngle);
  const slip=sat(rawSlip,-1.05,1.05),rate=sat(finite(s.omega),-2,2);
  const moving=ramp(forward,2.0,9.0)*ramp(speed,2.5,9.0),slide=ramp(Math.abs(slip),.065,.36);
  // Positive camera yaw faces left, positive body lateral velocity faces
  // right. On a clean line predict the bend; as rear grip falls away, look
  // down the *actual* direction of motion rather than the bonnet heading.
  const lead=sat(rate*.255,-dv(7),dv(7))*(1-.76*slide);
  const travel=-slip*(.32+.16*slide);
  return {look:sat(lead+travel,-lookLimit,lookLimit)*moving,
    lag:sat(-rate*.075,-dv(3.2),dv(3.2))*moving,slip,slide,moving};
}
// Per-driver neck excursion, distinct from automatic road/seat/head inertia.
export const HEAD_LOOK_LIMITS=Object.freeze({yaw:dv(86),pitchDown:dv(34),pitchUp:dv(30)});
const LOOK_EPS=dv(.025),LOOK_PIXEL=dv(.19);
export function vehicleFov(base,aspect,speed,external=false,motion=1,controlProfile='legacy'){
  const roadSpeed=3.6*Math.abs(finite(speed));
  const arcade=controlProfile==='comfort'||controlProfile==='drift'||controlProfile==='custom';
  const high=ramp(roadSpeed,arcade?42:72,arcade?140:148);
  // Reference rim size varies little as speed rises from 0 to 116 km/h.
  // A subtle 5° arcade cockpit band leaves speed sensation to true nearby
  // parallax and weather, instead of shrinking the driver's dashboard.
  // Stock/realism and chase retain their historical optical mapping.
  const baseline=external?62:sat(finite(base,74),60,90);
  const vertical=baseline+(external?9:arcade?5:10)*high*sat(finite(motion,1),0,1);
  const portrait=deg(2*Math.atan(Math.tan(dv((external?60:55)/2))/Math.max(.35,finite(aspect,1))));
  return sat(Math.max(vertical,portrait),45,112);
}

export function createVehicleCamera({camera,arms,driverBody,driverEye=DRIVER_EYE,seatLimits=limits,arcadeDriverEye=driverEye===DRIVER_EYE?ARCADE_DRIVER_EYE:driverEye},s){
  let external=false,showHands=true;
  // With a seated avatar, the existing hold-drag can also look down at the lap.
  // The head is on the outside-only layer; the forward view is unchanged.
  const pitchDown=driverBody?dv(58):HEAD_LOOK_LIMITS.pitchDown;
  const armsVisible=()=>showHands&&(!external||Boolean(driverBody));
  const eye=new T.Vector3(driverEye.x,driverEye.y,driverEye.z);
  const seat=eye.clone(); let chaseRadius=5.6,chaseHeight=2.2;
  const headSide=spring(),headLong=spring(),headLift=spring(),headRoll=spring(),headPitch=spring(),headYaw=spring(),yawLag=spring();
  const bodyPitchView=spring(),bodyRollView=spring(),steeringLook=spring(),yawInertia=spring();
  // Brief vestibular yaw lag uses only the actual rendered chassis heading.
  // A slow rate memory cancels the lag in a steady arc; a change of yaw
  // keeps a little head momentum without teleporting the physical seat.
  let previousHeading=finite(s.yaw),bodyYawResidual=0,bodyYawRateMemory=0,headingInertia=0;
  const chaseLook=new T.Vector3();
  let chaseYaw=finite(s.yaw),currentFov=finite(camera.fov,74),cockpitFov=74,motion=1,reducedMotion=false,controlProfile='legacy';
  let fovDirty=false,fovAspect=camera.aspect;
  let collisionKick=0;
  const arcadeProfile=p=>p==='comfort'||p==='drift'||p==='custom';
  let previousVy=finite(s.vy),previousBank=Boolean(s.inBank),impact=0,lastTime=finite(s.time),speedFade=0,modeChanged=true,verticalAccel=0,roadTravel=0;
  let gazeSlip=0,gazeTarget=0,automaticYaw=0,automaticPitch=0,automaticRoll=0;
  const tmpOffset=new T.Vector3();
  const tmpEuler=new T.Euler(0,0,0,'YXZ');
  let manualYaw=0,manualPitch=0,targetYaw=0,targetPitch=0,looking=false,manualInfluence=0;
  function endHeadLook(immediate=false){
    looking=false;targetYaw=targetPitch=0;
    if(immediate)manualYaw=manualPitch=manualInfluence=0;
  }
  function updateManualLook(h){
    const rate=looking?26:12;
    manualYaw=expApproach(manualYaw,targetYaw,h,rate);
    manualPitch=expApproach(manualPitch,targetPitch,h,rate);
    // While held, a manual glance owns the optical direction even before
    // the pointer has travelled far. Blend quickly rather than snap.
    manualInfluence=expApproach(manualInfluence,looking?1:0,h,looking?30:14);
    if(manualInfluence>.99999)manualInfluence=1;
    else if(manualInfluence<.00001)manualInfluence=0;
    // Finish exactly on the familiar centred horizon rather than keeping a
    // subpixel asymmetric gaze after an exponential release.
    if(!looking){
      if(Math.abs(manualYaw)<LOOK_EPS)manualYaw=0;
      if(Math.abs(manualPitch)<LOOK_EPS)manualPitch=0;
    }
  }
  function resetDynamic(keepManual=false){
    if(!keepManual)endHeadLook(true);
    for(const node of [headSide,headLong,headLift,headRoll,headPitch,headYaw,yawLag,bodyPitchView,bodyRollView,steeringLook,yawInertia])resetSpring(node);
    previousHeading=finite(s.yaw);bodyYawResidual=bodyYawRateMemory=headingInertia=0;
    previousVy=finite(s.vy);previousBank=Boolean(s.inBank);lastTime=finite(s.time);impact=speedFade=verticalAccel=roadTravel=collisionKick=0;
    gazeSlip=gazeTarget=automaticYaw=automaticPitch=automaticRoll=0;
    chaseYaw=finite(s.yaw);chaseRadius=5.6;chaseHeight=2.2;modeChanged=true;
  }
  function applySeat(h,keys){
    const change=(x,n,p)=>((keys?.has(p)?1:0)-(keys?.has(n)?1:0))*h*x;
    seat.x=sat(seat.x+change(.18,'ArrowLeft','ArrowRight'),...seatLimits.x);
    seat.z=sat(seat.z+change(.20,'ArrowUp','ArrowDown'),...seatLimits.z);
    seat.y=sat(seat.y+change(.14,'PageDown','PageUp'),...seatLimits.y);
    // Keep an adjustable physical seat and gradual motion, not unbounded
    // free-camera movement. This preserves current arrow-key controls.
    eye.x=expApproach(eye.x,seat.x,h,14);eye.y=expApproach(eye.y,seat.y,h,14);eye.z=expApproach(eye.z,seat.z,h,14);
  }
  const api={
    get external(){return external;},
    beginHeadLook(){
      if(external)return false;
      // A new drag during recentering starts from the actual current gaze,
      // not the old target or a forced snap to dead centre.
      targetYaw=manualYaw;targetPitch=manualPitch;looking=true;return true;
    },
    dragHeadLook(dx,dy,scale=1){
      if(external||!looking||!Number.isFinite(dx)||!Number.isFinite(dy))return false;
      const weight=LOOK_PIXEL*sat(finite(scale,1),.6,2.1);
      targetYaw=sat(targetYaw-dx*weight,-HEAD_LOOK_LIMITS.yaw,HEAD_LOOK_LIMITS.yaw);
      targetPitch=sat(targetPitch-dy*weight,-pitchDown,HEAD_LOOK_LIMITS.pitchUp);
      return true;
    },
    endHeadLook,
    setOptions(options={}){
      if(typeof options.hands==='boolean'){showHands=options.hands;if(arms)arms.pivot.visible=armsVisible();}
      if(Number.isFinite(options.cockpitFov)){const next=sat(options.cockpitFov,60,90);if(cockpitFov!==next)fovDirty=true;cockpitFov=next;}
      if(Number.isFinite(options.motion)){const next=sat(options.motion,0,1);if(next===0&&motion!==0)fovDirty=true;motion=next;}
      if(typeof options.reducedMotion==='boolean'){if(options.reducedMotion&&!reducedMotion)fovDirty=true;reducedMotion=options.reducedMotion;}
      if(typeof options.controlProfile==='string'&&options.controlProfile!==controlProfile){
        const wasArcade=arcadeProfile(controlProfile),nextArcade=arcadeProfile(options.controlProfile);
        if(wasArcade!==nextArcade){
          // Apply the selected optical mapping before revealing the new seat.
          fovDirty=true;
          // Both endpoints are model-specific measured physical seats. Retain
          // relative adjustment and never clip through the body's roof/seals.
          const factor=nextArcade?1:-1;
          for(const k of ['x','y','z']){const d=factor*(arcadeDriverEye[k]-driverEye[k]);seat[k]=sat(seat[k]+d,...seatLimits[k]);eye[k]=sat(eye[k]+d,...seatLimits[k]);}
        }
        controlProfile=options.controlProfile;
      }
    },
    toggle(){
      external=!external;modeChanged=true;
      if(external)camera.layers.enable(1);else camera.layers.disable(1);
      globalThis.document?.querySelector('#frost')?.classList.toggle('hidden',external);
      if(arms)arms.pivot.visible=armsVisible();
      resetDynamic();
    },
    reset(){resetDynamic();},
    // Actual accepted collision only. A single bounded head/seat reaction
    // can be rendered at dt=0 immediately before the failure freeze.
    impact(severity=1){collisionKick=reducedMotion||motion<=0?0:sat(finite(severity,1),0,1);},
    update(dt,keys,bass=0){
      const h=frameTime(dt),yaw=finite(s.yaw),pitch=finite(s.pitch),roll=finite(s.roll),heave=finite(s.heave);
      const time=finite(s.time);
      if(time+1e-4<lastTime)resetDynamic();
      else if(time-lastTime>.30)resetDynamic(true);
      const simDelta=time-lastTime;lastTime=time;
      if(!external){applySeat(h,keys);updateManualLook(h);}
      const strength=reducedMotion?0:motion;
      const arcade=arcadeProfile(controlProfile),speed=Math.max(0,finite(s.speed)),fov=vehicleFov(cockpitFov,camera.aspect,speed,external,strength,controlProfile);
      // For a camera switch, FOV at the new camera's baseline immediately;
      // speed-related changes are otherwise slow and never jump on braking.
      const resize=camera.aspect!==fovAspect;fovAspect=camera.aspect;
      currentFov=modeChanged||fovDirty||resize?fov:expApproach(currentFov,fov,h,arcade&&!external?3.2:3.8);fovDirty=false;
      if(Math.abs(camera.fov-currentFov)>.015){camera.fov=currentFov;camera.updateProjectionMatrix();}
      if(external){
        const velYaw=speed>3.5?Math.atan2(-finite(s.vx),-finite(s.vz)):yaw;
        const slip=wrapAngle(velYaw-yaw);
        // Keep the camera behind the actual car even while reversing; velocity
        // direction contributes modest drift composition only moving forward.
        const yawTarget=yaw+sat(slip,-.62,.62)*.30*ramp(finite(s.vFwd,speed),2,8)*strength;
        chaseYaw=modeChanged||h===0||strength===0?yawTarget:chaseYaw+wrapAngle(yawTarget-chaseYaw)*(-Math.expm1(-4.3*h));
        chaseYaw=yaw+sat(wrapAngle(chaseYaw-yaw),-.64,.64);
        const sinC=Math.sin(chaseYaw),cosC=Math.cos(chaseYaw),k=ramp(speed*3.6,72,150)*strength;
        const dist=5.6+.7*k,height=2.2+.22*k;
        // Smooth a relative orbit, not an interpolated point inside a turning
        // circle or a world-space lag that places the camera over the boot.
        chaseRadius=modeChanged||h===0?dist:expApproach(chaseRadius,dist,h,7);
        const ground=finite(s.baseElevation),localHeave=heave-ground;
        const chaseTargetY=ground+height+localHeave*.35;
        chaseHeight=modeChanged||h===0?chaseTargetY:expApproach(chaseHeight,chaseTargetY,h,9);
        camera.position.set(finite(s.x)+sinC*chaseRadius,chaseHeight,finite(s.z)+cosC*chaseRadius);
        chaseLook.set(finite(s.x)-Math.sin(yaw)*3.65,ground+1.04+localHeave*.25,finite(s.z)-Math.cos(yaw)*3.65);
        camera.lookAt(chaseLook);
      }else{
        const ax=sat(finite(s.ax),-18,18),ay=sat(finite(s.ay),-18,18),vy=finite(s.vy);
        // A damped head/shoulder response to actual metre/s² forces, not
        // steering input or camera speed. Cutoffs avoid violent key changes.
        const lateral=stepSpring(headSide,-ay*(arcade?.0090:.0048),h,arcade?8.1:12,arcade?.96:.85,arcade?.061:.047);
        const longitudinal=stepSpring(headLong,ax*.0045,h,arcade?10.5:13,arcade?1:.83,.048);
        const accel=simDelta>1e-5?sat((vy-previousVy)/simDelta,-18,18):verticalAccel;
        previousVy=vy;verticalAccel=expApproach(verticalAccel,accel,h,18);
        const vertical=stepSpring(headLift,-verticalAccel*.0020,h,18,.84,.019);
        const tilt=stepSpring(headRoll,sat(ay*(arcade?.0070:.0061),-.068,.068),h,arcade?8.7:12,arcade?1:.90,.068);
        // Braking carries the head forward, opening throttle back; the
        // vestibular response braces the gaze against that body pitch.
        const nod=stepSpring(headPitch,sat(ax*.0060,-.055,.055),h,arcade?10.5:13,arcade?1:.87,.055);
        const gaze=drivingGaze(s);gazeSlip=gaze.slip;gazeTarget=gaze.look;
        const look=stepSpring(headYaw,gaze.look*(arcade?.89:1),h,arcade?7.5:11,arcade?1:.90,lookLimit);
        // Brief vestibular lag opposes chassis angular velocity during a
        // transition. The lead spring then settles down the travelled line.
        // Neither the camera nor any of its state feeds steering/physics.
        const lag=stepSpring(yawLag,gaze.lag,h,arcade?9.5:17,arcade?1:.92,dv(3.2));
        // A modest purposeful neck cue as the driver puts effort through the
        // actual rack. This is not a raw key impulse and is not active on
        // automatic caster, at rest or in reverse. The smooth sway is
        // visible without a second sharp heading change on each A/D edge.
        const effortRack=finite(s.steer),steeringHeld=s.steeringGrip===true;
        const effortTarget=arcade&&steeringHeld?sat(effortRack/.085,-1,1)*dv(2.0)*gaze.moving:0;
        const effort=stepSpring(steeringLook,effortTarget,h,5.9,1,dv(2.0));
        if(h>0){
          const delta=wrapAngle(yaw-previousHeading),hz=7.1;
          if(modeChanged||Math.abs(delta)>.52){bodyYawResidual=bodyYawRateMemory=headingInertia=0;resetSpring(yawInertia);}
          else{
            bodyYawResidual=sat((bodyYawResidual-delta)*Math.exp(-hz*h),-dv(12),dv(12));
            bodyYawRateMemory=expApproach(bodyYawRateMemory,sat(delta/h,-3,3),h,3.55);
            // Exact sampled steady-turn compensation. It decays to zero
            // when the car rotates steadily, retaining the actual sightline.
            const transient=softBound(bodyYawResidual+bodyYawRateMemory*h/Math.expm1(hz*h),dv(4.5))*gaze.moving;
            headingInertia=stepSpring(yawInertia,transient,h,22,1,dv(4.5));
          }
        }
        previousHeading=yaw;
        const bank=Boolean(s.inBank);
        let hit=0;
        if(bank&&!previousBank)hit=.65*ramp(speed,2,18);
        hit=Math.max(hit,ramp(Math.abs(verticalAccel),5,16)*.85);
        previousBank=bank;
        impact=Math.max(hit,impact*Math.exp(-h*7));
        speedFade=expApproach(speedFade,ramp(speed,1.8,14),h,6);
        // Tiny road-contact modes are spatially, not clock, driven: slow
        // down and the oscillation slows too. Real sprung-body heave and
        // vertical acceleration supply the visible bump (not a shake loop).
        roadTravel=(roadTravel+speed*h)%126;
        const distancePhase=roadTravel*2*Math.PI;
        const vibration=(ramp(finite(s.rumble),.03,.96)*.0019+impact*.0011)*speedFade*(1-ramp(speed*h,.45,.95));
        const shakeX=vibration*(.6*Math.sin(distancePhase/3.5)+.4*Math.sin(distancePhase/2.1+1.1));
        // Low-frequency seat travel driven by measured subwoofer energy.
        // Fade above the frame sampling limit to avoid visible beat aliasing.
        const seatPulse=.0032*sat(finite(bass),0,1)*Math.sin(2*Math.PI*10.8*time)*(1-ramp(h,.033,.055));
        const shakeY=vibration*(.7*Math.sin(distancePhase/2.8+.4)+.3*Math.sin(distancePhase/1.8))+seatPulse;
        // Full seat location is carried by the actual body transform even
        // when effects are disabled, so the camera never drifts through the
        // dashboard or roof. Motion preference scales head displacement,
        // horizon tilt and dynamic yaw (not actual car translation).
        const hitPose=collisionKick*strength;
        tmpOffset.set(sat(eye.x+strength*(lateral+shakeX),...seatLimits.x),
          sat(eye.y+strength*(vertical+shakeY)-.012*hitPose,seatLimits.y[0]-.015,seatLimits.y[1]+.015),
          sat(eye.z+strength*longitudinal-.045*hitPose,...seatLimits.z));
        // A deliberate glance down bends the neck forward of the torso, not
        // through its chest. The lean follows the manual look, and exactly
        // disappears at neutral; the chosen seat and driving view are intact.
        if(driverBody){
          const lean=ramp(-manualPitch,dv(19),dv(56))*manualInfluence;
          tmpOffset.z=Math.max(seatLimits.z[0]-.055,tmpOffset.z-.185*lean);
          tmpOffset.y+=.012*lean;
        }
        collisionKick*=Math.exp(-h*8);
        tmpEuler.set(pitch,yaw,-roll,'YXZ');tmpOffset.applyEuler(tmpEuler);
        camera.position.set(finite(s.x)+tmpOffset.x,heave+tmpOffset.y,finite(s.z)+tmpOffset.z);
        camera.rotation.order='YXZ';
        // Keep the horizon level at rest; follow only part of the actual
        // moving body's pitch/roll while the neck absorbs the rest. Manual
        // LMB head look remains in control and suppresses automatic pan.
        const bodyTilt=ramp(speed,.35,4.0),manualFreedom=1-manualInfluence;
        const visualPitch=arcade?stepSpring(bodyPitchView,bodyTilt*pitch*.40,h,9,1,pitchLimit):bodyTilt*pitch*.40;
        const visualRoll=arcade?stepSpring(bodyRollView,-bodyTilt*roll*.42,h,9,1,rollLimit):-bodyTilt*roll*.36;
        const autoScale=strength*manualFreedom;
        // When parked the driver's sightline rests just below the horizon,
        // then rises with road speed. Manual look retains the full range.
        const resting=arcade?dv(1.7)*(1-ramp(speed,0,10)):0;
        automaticPitch=autoScale===0?0:autoScale*sat(visualPitch-nod*.25-resting,-pitchLimit,pitchLimit);
        automaticRoll=autoScale===0?0:autoScale*sat(visualRoll-tilt*(arcade?.18:.25),-rollLimit,rollLimit);
        automaticYaw=autoScale===0?0:autoScale*(arcade?softBound(look+lag+headingInertia+effort,lookLimit):sat(look+lag,-lookLimit,lookLimit));
        camera.rotation.set(DRIVER_PITCH+sat(manualPitch+automaticPitch-dv(2.1)*hitPose,-pitchDown,HEAD_LOOK_LIMITS.pitchUp),
          yaw+DRIVER_YAW+sat(manualYaw+automaticYaw,-HEAD_LOOK_LIMITS.yaw,HEAD_LOOK_LIMITS.yaw),automaticRoll,'YXZ');
      }
      modeChanged=false;
    },
    diagnostics(){return {seat:eye.toArray(),seatTarget:seat.toArray(),lateral:headSide.value,longitudinal:headLong.value,vertical:headLift.value,tilt:headRoll.value,nod:headPitch.value,look:headYaw.value,gaze:{target:gazeTarget,slip:gazeSlip,lag:yawLag.value,headingInertia:arcadeProfile(controlProfile)?headingInertia:0,steeringEffort:arcadeProfile(controlProfile)?steeringLook.value:0,yaw:automaticYaw,pitch:automaticPitch,roll:automaticRoll},headLook:{active:looking,yaw:manualYaw,pitch:manualPitch,targetYaw,targetPitch,manualInfluence},fov:currentFov,impact,collisionKick,external};}
  };
  return api;
}
