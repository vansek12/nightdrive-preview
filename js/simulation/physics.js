// RWD four-wheel rigid-body solver. Positive forward is local -Z; positive steer/yaw = left.
// Factory geometry, ratios, output and DIN/EU mass: BMW "30 years of the BMW M5" pp.18-19:
// https://www.press.bmwgroup.com/asia/article/attachment/T0179383EN/264971
// Winter friction, damping, CG, inertias, brake pressure control and LSD are calibrated game models,
// not measured BMW/tyre telemetry. Optional stability control acts through the engine and brakes.
import {createEngine} from './engine.js';
import {createRenderState} from './render-state.js';
import {getVehicleSpec,getDynamicsProfile} from './vehicle-spec.js';
import {advanceSteering,resetSteering,usesControl2,controlGain} from './steering.js';
import {computeWheelForces, createWheelState} from './tires.js';
import {advanceSprungBody, updateSuspension, sampleSurfaceAt} from './suspension.js';

export const FIXED_DT=1/240;
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
const control=v=>v===true?1:Number.isFinite(v)?clamp(v,0,1):0;
const smooth=(a,b,h,rate)=>a+(b-a)*(1-Math.exp(-rate*h));
const wrap=x=>Math.atan2(Math.sin(x),Math.cos(x));

// Game calibration. Read the last solved contacts; ask for less fuel and
// pressure on the outside front brake only while the rear is breaking away.
function stability(s,mode,h){
  s.stabilityMode=mode==='dsc'||mode==='dtc'?mode:'off';
  if(s.stabilityMode==='off'||s.gear<0||s.handbrake>.08||!s.engineRunning||s.vFwd<0){
    s.torqueCut=s.stabilityBrake=0;
    return;
  }
  const loose=mode==='dtc',l=s.wheels[2],r=s.wheels[3];
  const spin=Math.max(l.contact?l.kappa:0,r.contact?r.kappa:0);
  const traction=clamp((spin-(loose?.36:.14))/.32,0,1);
  const beta=s.slipAngle,sign=Math.sign(beta);
  const slide=clamp((Math.abs(beta)-(loose?.24:.064))/.21,0,1)*clamp((s.vFwd-2)/4,0,1);
  const cut=Math.max(.88*traction,slide);
  s.torqueCut=smooth(s.torqueCut,cut,h,cut>s.torqueCut?24:5);
  const outside=s.wheels[sign>0?1:0];
  const demand=slide*clamp((sign*s.omega-.045)/.32,0,1);
  s.stabilityBrake=outside.contact?sign*demand*Math.min(700,outside.peak*outside.radius*.85):0;
}

export function createCarPhysics(world,startX=1.4,startZ=0,vehicleId='m5',afterWinterStep=null,afterStep=null) {
  const spec=getVehicleSpec(vehicleId);
  const {mass:MASS,wheelbase:WHEELBASE,frontTrack:FRONT_TRACK,rearTrack:REAR_TRACK,
    frontShare:FRONT_SHARE,iYaw:I_YAW,idleRPM:IDLE_RPM}=spec;
  const engine=createEngine(spec.id), f=-WHEELBASE*(1-FRONT_SHARE), r=WHEELBASE*FRONT_SHARE;
  const wheels=[createWheelState('FL',-FRONT_TRACK/2,f,true,spec),createWheelState('FR',FRONT_TRACK/2,f,true,spec),
    createWheelState('RL',-REAR_TRACK/2,r,false,spec),createWheelState('RR',REAR_TRACK/2,r,false,spec)];
  const s={x:startX,z:startZ,time:0,distance:0,wheels,vehicleId:spec.id,idleRPM:IDLE_RPM,redline:spec.redline};
  const centre={}; let accumulator=0, intentTime=0, recorder=null,inputAtTick=null,rackSource=null,pendingShift=0;
  let arcadeCarry=0,arcadeLift=0,arcadeSteerTime=0,arcadeCounterTime=0,arcadeExitBias=0,arcadeEntryAbs=0,arcadePeakAbs=0,arcadeEntrySpeed=0,arcadeDriftSign=0,arcadeCorrectionAngle=0,keyboardSteerAge=0,keyboardSteerSign=0,keyboardLastActive=0,keyboardGapAge=.30,keyboardRapidTime=0,arcadeSteerBlend=0,arcadeCruiseRelease=0,arcadeAssistApplied=0,arcadeReleaseRate=25,impactFrozen=false,inAfterStep=false,stepX=0,stepZ=0,stepYaw=0;
  const clock={fixedDt:FIXED_DT,tick:0,alpha:0,frameDt:0,acceptedDt:0,steps:0,discardedTime:0};
  const render=createRenderState(s);
  function initialise(parkedYaw=null) {
    const origin=sampleSurfaceAt(world,s.x,s.z,centre);
    Object.assign(s,{baseElevation:origin.baseElevation,y:origin.baseElevation,yaw:parkedYaw??origin.roadYaw,pitch:0,roll:0,
      vx:0,vy:0,vz:0,omega:0,pitchVel:0,rollVel:0,steerInput:0,steer:0,
      throttle:0,brake:0,handbrake:0,driveInput:0,speed:0,vFwd:0,vLat:0,
      ignitionOn:true,engineRunning:true,engineStarting:false,slipAngle:0,driftIntensity:0,gear:1,shiftSeq:0,shiftFrom:1,shiftTo:1,shiftSource:null,shiftAt:0,rpm:IDLE_RPM,engineTorque:0,engineAvailableTorque:0,axleTorque:0,ax:0,ay:0,heave:origin.baseElevation,
      surface:centre.surface,mu:centre.targetMu,roadOffset:centre.offset,roadYaw:centre.roadYaw,
      inBank:centre.inBank,rumble:0.14,absActive:false,stabilityMode:'off',torqueCut:0,stabilityBrake:0,shiftTimer:0,limiterCut:false});
    accumulator=0;clock.alpha=clock.steps=0;intentTime=0;rackSource=null;pendingShift=0;arcadeCarry=arcadeLift=arcadeSteerTime=arcadeCounterTime=arcadeExitBias=arcadeEntryAbs=arcadePeakAbs=arcadeEntrySpeed=arcadeDriftSign=arcadeCorrectionAngle=0;keyboardSteerAge=keyboardSteerSign=keyboardLastActive=keyboardRapidTime=arcadeSteerBlend=arcadeCruiseRelease=arcadeAssistApplied=0;keyboardGapAge=.30;arcadeReleaseRate=25;impactFrozen=false;engine.reset();s.engineAvailableTorque=engine.state.availableTorque;resetSteering(s);render.reset();
    for(const w of wheels){Object.assign(w,createWheelState(w.name,w.x,w.z,w.isFront,spec));}
    updateSuspension(wheels,world,s,FIXED_DT,Math.sin(s.yaw),Math.cos(s.yaw),true,spec);
  }
  initialise();
  function reset(){
    // Return to lane on the current stretch, not to the start of the entire journey.
    const tangent=sampleSurfaceAt(world,s.x,s.z,centre);
    s.x=tangent.cx+1.2/Math.cos(tangent.roadYaw);
    initialise();
  }
  function step(h,input) {
    s.time+=h;
    const throttle=control(input.throttle), brake=control(input.brake);
    // Legacy accelerator is the raw driver's request, irrespective of entry speed,
    // keyboard/trigger/touch source, lateral load, or drift angle. Torque
    // curve, differential, tyre envelope and the real selected ESC mode
    // remain downstream; there is no hidden corner-pedal governor.
    const enhanced=usesControl2(input),tuning=getDynamicsProfile(input.physicsProfile);
    // Match the exact keyboard-source tag, not a later replay/QA override.
    // Analogue inputs own their old response and remain a lower bound when
    // combined with a keyboard pedal. Release is the driver's raw request.
    const keyGas=input.keyboardThrottle>0&&input.keyboardThrottle===throttle;
    const keyBrake=input.keyboardBrake>0&&input.keyboardBrake===brake;
    s.throttle=enhanced&&keyGas?Math.min(throttle,Math.max(s.throttle,control(input.analogThrottleFloor))+h*10*controlGain(input,'controlThrottle')):throttle;
    if(enhanced&&keyBrake&&brake>s.brake){
      const floor=control(input.analogBrakeFloor),floorBrake=smooth(s.brake,floor,h,floor>s.brake?9:13);
      s.brake=Math.max(floorBrake,smooth(s.brake,brake,h,9*controlGain(input,'controlBrake')));
    }else s.brake=smooth(s.brake,brake,h,brake>s.brake?9:13);
    s.handbrake=smooth(s.handbrake,control(input.handbrake),h,control(input.handbrake)>s.handbrake?16:21);
    const axis=control(input.left)-control(input.right),held=input.steeringHeld===true,analog=input.steeringAnalog===true;
    // Carry only the input DEVICE kind through a released rack; no remembered
    // direction, momentum, or target. Touch and gamepad steering/release keep
    // the original response independently of a selected keyboard profile.
    if(held||Math.abs(axis)>1e-5)rackSource=!analog&&(Math.abs(axis)>=.999||(held&&Math.abs(axis)<1e-5))?'keyboard':'analog';
    else if(rackSource===null&&(keyGas||keyBrake))rackSource='keyboard';
    const digitalSign=rackSource==='keyboard'&&!analog&&Math.abs(axis)>=.999?Math.sign(axis):0;
    if(!digitalSign)keyboardSteerAge=0;
    else keyboardSteerAge=Math.min(.35,(digitalSign===keyboardSteerSign?keyboardSteerAge:0)+h);
    keyboardSteerSign=digitalSign;
    // Observe actual sign edges only: a tiny gap between alternating keys is
    // not the same as deliberately surrendering control to the yaw helper.
    // Keep this separate from the physical rack and never replay old input.
    keyboardRapidTime=Math.max(0,keyboardRapidTime-h);
    if(digitalSign){
      if(keyboardLastActive&&digitalSign!==keyboardLastActive&&keyboardGapAge<=.12)keyboardRapidTime=1.35;
      keyboardLastActive=digitalSign;keyboardGapAge=0;
    }else if(rackSource==='keyboard'&&!analog)keyboardGapAge=Math.min(.30,keyboardGapAge+h);
    else{keyboardLastActive=keyboardRapidTime=0;keyboardGapAge=.30;}
    advanceSteering(s,wheels,axis,h,WHEELBASE,held,spec,analog,input.countersteerEffort!==false,input.steeringResponse/100,enhanced&&rackSource==='keyboard'?input:null,arcadeEntrySpeed,keyboardSteerAge,keyboardRapidTime,arcadeCruiseRelease);
    const sin=Math.sin(s.yaw),cos=Math.cos(s.yaw);
    const vf=-sin*s.vx-cos*s.vz, vr=cos*s.vx-sin*s.vz;
    const ignition=input.engineOn!==false,engaged=ignition&&engine.state.engineRunning;
    const wantReverse=engaged&&engine.state.gear>0 && brake>0.3 && !throttle;
    const wantForward=engaged&&engine.state.gear<0 && throttle>0.3 && !brake;
    if((wantReverse||wantForward) && Math.abs(vf)<0.48 && s.speed<0.7){
      intentTime+=h;
      if(intentTime>0.50) {engine.changeDirection(wantReverse);intentTime=0;}
    } else intentTime=0;
    const reverse=engine.state.gear<0;
    const service=engaged&&reverse?s.throttle:s.brake;
    stability(s,input.stabilityMode,h);
    const gas=engaged?(reverse?s.brake:s.throttle)*(1-service)*(1-s.torqueCut):0;
    s.driveInput=gas;
    // Arcade drift support follows deliberate pedal intent, not the instantaneous
    // clutch fuel/shift state. A brief W release while feathering should not
    // repeatedly invoke a full slide exit. Long lift and actual brake still do.
    if(tuning&&engaged&&!reverse&&s.stabilityMode==='off'&&s.handbrake<.08){
      const target=clamp((throttle-.08)/.35,0,1);
      if(brake>.05){arcadeCarry=arcadeLift=0;}
      else if(target>0){arcadeCarry=target;arcadeLift=0;}
      else {arcadeLift+=h;if(arcadeLift>.10)arcadeCarry=smooth(arcadeCarry,0,h,15);}
      const manualSteer=held||Math.abs(axis)>1e-5;
      const lastSteerTime=arcadeSteerTime;
      arcadeSteerTime=manualSteer?arcadeSteerTime+h:0;
      // Do not re-enable the yaw-assist moment in a single release tick.
      // The player's raw rack input still acts immediately; only helper
      // authority blends back, never a remembered steering command.
      const softKeyboard=enhanced&&rackSource==='keyboard'&&input.controlProfile!=='realism';
      // A quick true-drift correction gets its support back promptly; a longer
      // command gets a slower handoff. Both avoid the discontinuous full jump.
      if(!manualSteer&&lastSteerTime>0){
        const t=clamp((lastSteerTime-.10)/.15,0,1);arcadeReleaseRate=25+125*(1-t*t*(3-2*t));
        // Observe what the car was actually doing at release. A near-straight
        // correction and a genuine loaded drift must not switch into each
        // other's assistance mode just because residual yaw grows later.
        const q=softKeyboard?clamp((.24-Math.abs(s.slipAngle))/.16,0,1):0;
        arcadeCruiseRelease=q*q*(3-2*q);
      }else if(manualSteer||!softKeyboard)arcadeCruiseRelease=0;
      if(Math.abs(s.slipAngle)>.40)arcadeCruiseRelease=0;
      // At highway speed during actual rapid left/right alternation, avoid
      // pulsing the additional yaw moment for the 1–3 frames between keys.
      // Continuous hands-off restores the normal helper within ~.10 s.
      const rapid=clamp((s.speed-36)/5,0,1)*clamp((keyboardRapidTime-.60)/.10,0,1),gap=clamp(keyboardGapAge/.075,0,1),releaseFade=1-.70*rapid*(1-gap*gap*(3-2*gap));
      arcadeSteerBlend=softKeyboard?smooth(arcadeSteerBlend,manualSteer?1:0,h,manualSteer?40:arcadeReleaseRate*releaseFade):0;
      const beta=s.slipAngle,ab=Math.abs(beta),sign=Math.sign(beta);
      if(ab<(arcadeCorrectionAngle>0?.025:.075)||sign!==arcadeDriftSign){arcadeEntryAbs=arcadePeakAbs=arcadeEntrySpeed=arcadeExitBias=arcadeCounterTime=arcadeCorrectionAngle=0;arcadeDriftSign=sign;}
      const correctionSpeed=clamp((s.speed-24.5)/3,0,1);
      if(!softKeyboard||!correctionSpeed||axis*beta>.025||arcadeCarry<.20||brake>.05)arcadeCorrectionAngle=0;
      if(ab>.12){arcadeEntrySpeed=Math.max(arcadeEntrySpeed,s.speed);if(!arcadeEntryAbs||axis*beta>.025)arcadeEntryAbs=Math.max(arcadeEntryAbs,ab);}
      // For the keyboard arcade modes, remember the attained slide angle, not
      // a target heading. A real released power slide must not automatically
      // unwind to a smaller speed-dependent preset. Deliberate countersteer
      // still controls the current slide, never gets recorded as a new entry.
      if(softKeyboard&&ab>.20&&arcadeCarry>.5&&axis*beta>=-.024&&arcadeExitBias<.12)
        arcadePeakAbs=Math.max(arcadePeakAbs,Math.min(ab,.60));
      const priorCounterTime=arcadeCounterTime;
      arcadeCounterTime=axis*beta<-.024&&ab>.10?arcadeCounterTime+h:0;
      // A completed correction is not a request for the helper to continue
      // countersteering after the key is released. If the car remains in a
      // loaded drift, keep its newly measured angle, rather than unwinding
      // it further or restoring the angle before the correction. Long lift
      // and service brake explicitly retain their own exit authority.
      const carried=clamp((s.speed-22)/6,0,1)*clamp((Math.max(arcadePeakAbs,arcadeEntryAbs)-.24)/.08,0,1);
      const previousCorrection=clamp(arcadeCorrectionAngle/.20,0,1)*correctionSpeed;
      const releaseSlip=.22-.03*carried-.085*previousCorrection;
      if(softKeyboard&&!manualSteer&&priorCounterTime>.18&&ab<=releaseSlip)arcadeCorrectionAngle=0;
      if(softKeyboard&&!manualSteer&&priorCounterTime>.18&&arcadeCarry>.5&&brake<=.05&&ab>releaseSlip){
        arcadeCorrectionAngle=correctionSpeed?Math.min(ab,.60):0;
        arcadeCruiseRelease*=1-clamp((ab-.085)/.09,0,1)*previousCorrection;
        arcadePeakAbs=Math.min(ab,.60);
        arcadeEntryAbs=Math.min(arcadeEntryAbs||ab,ab);
        arcadeExitBias*=1-clamp((ab-releaseSlip)/(.10-.035*carried),0,1);
        arcadeReleaseRate+=(60*carried+100*previousCorrection)*clamp((.36-ab)/.12,0,1);
      }
      const counterStart=softKeyboard?.18:.12,counterRamp=softKeyboard?.22:.16;
      if(arcadeCounterTime>counterStart){const q=clamp((arcadeCounterTime-counterStart)/counterRamp,0,1);arcadeExitBias=Math.max(arcadeExitBias,softKeyboard?q*q*(3-2*q):q);}
      else arcadeExitBias=smooth(arcadeExitBias,0,h,1.8);
    }else arcadeCarry=arcadeLift=arcadeSteerTime=arcadeCounterTime=arcadeExitBias=arcadeEntryAbs=arcadePeakAbs=arcadeEntrySpeed=arcadeDriftSign=arcadeCorrectionAngle=arcadeSteerBlend=arcadeCruiseRelease=arcadeAssistApplied=0;
    updateSuspension(wheels,world,s,h,sin,cos,false,spec,tuning);
    const drive=engine.update(h,gas,vf,wheels[2],wheels[3],
      s.handbrake>0.30 || (service>0.3&&Math.abs(vf)<2),ignition,input.snowSetup===true,tuning,input.transmissionMode==='manual',pendingShift,s.slipAngle,input.controlProfile!=='legacy'&&input.controlProfile!=='realism');
    pendingShift=0;
    let forward=0,right=0,moment=0, bankForward=0,bankRight=0, supported=false; s.absActive=false;
    for(let i=0;i<4;i++){
      const w=wheels[i];
      w.snowSetup=input.snowSetup===true;
      const extra=w.isFront?Math.max(0,i===0?-s.stabilityBrake:s.stabilityBrake):0;
      computeWheelForces(w,h,vf,vr,s.omega,i===2?drive.torqueRL:i===3?drive.torqueRR:0,
        w.isFront?Math.min(spec.brakeFront,service*spec.brakeFront+extra):service*spec.brakeRear,w.isFront?0:s.handbrake*spec.parkingBrake,tuning);
      // Off-road snow is a separate terrain contact: compression, friction and
      // damping act at each contacting corner, not as a scripted recentering.
      const patch=w.patch;
      let bankF=0, bankR=0;
      // Powder and sidewall reactions need a supported footprint, not just X/Z overlap.
      supported ||= w.contact;
      if(w.contact&&patch.edge>0){
        const ns=Math.sin(patch.roadYaw), nc=Math.cos(patch.roadYaw);
        const nx=nc*cos+ns*sin, nf=-sin*nc+cos*ns; // outward normal in body basis
        const vn=(vf+w.x*s.omega)*nf+(vr+w.z*s.omega)*nx;
        const sign=Math.sign(patch.offset), outward=sign*vn;
        const depth=patch.edge;
        const plough=(tuning?tuning.bankPlough:1)*1350*(1-Math.exp(-depth*1.1))*clamp(vn/0.85,-1,1);
        const penetration=Math.max(0,patch.absOff-(patch.roadHalfWidth+2));
        const wall=penetration>0?Math.max(0,
          2100*penetration*penetration+12500*Math.max(0,penetration-.65)**2+
          7000*penetration*outward):0;
        const force=-plough-sign*wall;
        bankF=force*nf;bankR=force*nx;
      }
      forward+=w.fxBody+bankF; right+=w.fyBody+bankR;
      bankForward+=bankF; bankRight+=bankR;
      // tau_y = z*F_right + x*F_forward in the game's coordinate system.
      moment+=w.z*(w.fyBody+bankR)+w.x*(w.fxBody+bankF);
      s.absActive ||= w.absActive;
    }
    const aero=0.5*1.225*spec.dragArea*s.speed;
    forward-=aero*vf; right-=aero*vr;
    // Tyres apply at the ground, while compressed snow pushes mainly against
    // wheel hubs and bumper. Use the correspondingly shorter pitch/roll lever.
    advanceSprungBody(wheels,s,h,forward-bankForward*0.83,right-bankRight*0.83,spec);
    let Fx=-sin*forward+cos*right, Fz=-cos*forward-sin*right;
    // Gravity projects along the authored macroscopic road plane. Apply this
    // external force at COM, not a second CG contact-height moment. Snow micro
    // height is already felt through each spring and must not tilt the whole road.
    // A free-flying body still has vertical gravity in advanceSprungBody; the
    // road-plane projection represents a ground constraint and cannot act in air.
    if(supported&&(world.elevation||world.roadBank)){
      const cross=world.roadBank?.(s.z)??0;
      const dz=world.roadGrade?.(s.z)??(world.elevation?world.elevation(s.z+.5)-world.elevation(s.z-.5):0);
      if(Number.isFinite(dz)&&Number.isFinite(cross)&&(dz!==0||cross!==0)){
        const gx=cross/Math.sqrt(1+centre.slope*centre.slope),gz=dz-gx*centre.slope;
        const normalPush=-MASS*9.81/(1+gx*gx+gz*gz);
        Fx+=normalPush*gx;Fz+=normalPush*gz;
      }
    }
    s.vx+=h*Fx/MASS; s.vz+=h*Fz/MASS;
    // Explicit arcade handling assistance: bound chassis rotation relative to
    // the *measured* direction of motion. At speed under throttle, a genuine
    // forward drift carries angle while following the driver's turning request;
    // the helper never pulls the car towards a road/route or adds linear force.
    // Fade as the driver deliberately steers, touches the brake/handbrake, loses
    // load, or spins beyond recoverable bounds. DSC/DTC remain separate.
    if(tuning&&engaged&&supported&&vf>4&&s.stabilityMode==='off'&&s.handbrake<.08
      &&(wheels[0].contact||wheels[1].contact)&&(wheels[2].contact||wheels[3].contact)){
      // A low-load or icy contact cannot deliver the same virtual support
      // as four loaded winter-tyre patches. This uses the solved contact
      // budget, not the road label or centreline, so airborne/split grip
      // still matters.
      let load=0,capacity=0;for(const w of wheels){load+=w.fz;capacity+=w.peak;}
      const contactAuthority=clamp(load/(.8*MASS*9.81),0,1)*clamp((capacity/Math.max(1,load)-.10)/.42,0,1);
      const beta=Math.atan2(vr,vf),ab=Math.abs(beta),sign=Math.sign(beta),
        speedGate=clamp((vf-4)/8,0,1),
        correctionSpeed=clamp((s.speed-24.5)/3,0,1),
        corrected=clamp((arcadeCorrectionAngle-.075)/.075,0,1)*correctionSpeed,
        slipGate=(clamp((ab-.12)/.15,0,1)*(1-corrected)+clamp((ab-.025)/.07,0,1)*corrected)*clamp((1.12-ab)/.32,0,1),
        carry=arcadeCarry,manualSteer=held||Math.abs(axis)>1e-5,
        effort=clamp(arcadeSteerTime/.055,0,1),softKeyboard=enhanced&&rackSource==='keyboard'&&input.controlProfile!=='realism',manualAuthority=softKeyboard?1-.95*arcadeSteerBlend*arcadeSteerBlend*(3-2*arcadeSteerBlend):manualSteer?1-.95*effort*effort*(3-2*effort):1,
        authority=contactAuthority*speedGate*slipGate*(.78+.22*carry)*(1-clamp(service*.35,0,1))*manualAuthority;
      // Correct low-angle *uncommanded rotation*, not lateral position or
      // absolute heading. A loaded RWD rear axle can keep growing yaw after
      // a short key pulse (or after unequal rut contacts with W held) even
      // though its rack is already zero. Smoothly withdraw this damper as an
      // actual slide begins, as physical steering leaves centre, or while
      // the driver holds either steering key. No linear force is added.
      // Intent is scalar (never a remembered direction). Fade the extra
      // neutral authority smoothly away if an actual large slide develops.
      const cruiseSpeed=clamp((s.speed-20)/6,0,1),cruiseSlip=clamp((.34-ab)/.14,0,1);
      const cruise=softKeyboard&&!manualSteer?arcadeCruiseRelease*cruiseSpeed*cruiseSpeed*(3-2*cruiseSpeed)*cruiseSlip*cruiseSlip*(3-2*cruiseSlip):0;
      if(softKeyboard&&!manualSteer){
        const naturalCalm=clamp((.14-ab)/.10,0,1),extendedCalm=clamp((.30-ab)/.19,0,1),calm=naturalCalm+(extendedCalm-naturalCalm)*cruise,
          rackCalm=clamp((.045-Math.abs(s.steer))/.035,0,1),
          yawCalm=clamp((.24-Math.abs(s.omega))/.13,0,1);
        // Above ordinary road speed, don't withdraw neutral assistance merely
        // because a short correction left angular momentum. That creates a
        // cliff: at ~14 degrees/s the damper disappears while the body is
        // still almost straight, then the growing sideslip activates drift
        // capture. Cap the requested decay instead, with no yaw-angle target.
        const fastCalm=clamp((s.speed-20)/6,0,1),high=fastCalm*fastCalm*(3-2*fastCalm);
        const yawGate=yawCalm*yawCalm*(3-2*yawCalm);
        const quiet=calm*calm*(3-2*calm)*rackCalm*rackCalm*(3-2*rackCalm)*speedGate*contactAuthority*manualAuthority*(yawGate+(1-yawGate)*high);
        const decay=-s.omega*7,limited=clamp(decay,-.65,.65),correction=clamp(decay+(limited-decay)*high-.72*moment/I_YAW,-2,2);
        moment+=I_YAW*correction*quiet;
      }
      if(authority>0){
        const v2=vf*vf+vr*vr;
        // betaDot = yawRate + velocity-direction-rate in the chassis frame.
        const motionRate=(vf*right-vr*forward)/(MASS*v2);
        // More moderate angle at motorway speed: large drifts remain possible
        // from deliberate steering; released support doesn't grow them by itself.
        const high=clamp((Math.max(s.speed,arcadeEntrySpeed)*3.6-122)/23,0,1),low=clamp((95-s.speed*3.6)/25,0,1),nominal=tuning.driftAngle*(1-.30*high);
        const entryCap=arcadeEntryAbs>=.36?nominal:Math.min(nominal,Math.max(.24,arcadeEntryAbs+.045));
        const presetAngle=nominal+(entryCap-nominal)*low;
        // Above the normal speed-table angle, preserve established angle on
        // power rather than commanding negative beta rate simply because
        // the car entered a turn faster. Bound the floor to 34 degrees so
        // large loss-of-control angles are still recoverable. Braking, lift,
        // and a sustained opposite command retain their own unwind path.
        const peakGate=clamp((arcadePeakAbs-.40)/.08,0,1);
        const naturalTarget=softKeyboard?presetAngle+Math.max(0,arcadePeakAbs*.985-presetAngle)*peakGate*peakGate*(3-2*peakGate):presetAngle,
          targetAngle=arcadeCorrectionAngle>0?naturalTarget+(arcadeCorrectionAngle-naturalTarget)*correctionSpeed:naturalTarget,
          retain=carry*(1-arcadeExitBias);
        const carryRate=retain*clamp((targetAngle-ab)*1.25,-.65,.42)-(1-retain)*Math.min(.78,ab*1.85);
        // A released cruising correction must settle, not use a shallow
        // residual slide as permission to accelerate toward the drift preset.
        const targetBetaRate=sign*(carryRate*(1-cruise)-cruise*Math.min(.52,ab*1.5));
        // The helper may regulate drift without restarting a fight with the
        // driver's chassis motion. At speed, a lower feedback gain slows its
        // corrective acceleration; steady-state carried angle is unchanged.
        const fastSlide=softKeyboard?clamp((s.speed-26)/14,0,1)*clamp((ab-.14)/.18,0,1):0;
        const accel=clamp((targetBetaRate-motionRate-s.omega)*(8-.90*fastSlide*clamp((ab-.26)/.18,0,1))-moment/I_YAW,-tuning.yawAssist,tuning.yawAssist);
        let applied=accel*authority;
        if(softKeyboard&&!manualSteer){
          const fine=fastSlide;
          // Limit growth of the *additional* yaw moment after a high-speed
          // drift correction, not the driver's tyre steering or natural yaw.
          // Never retain an old sign or minimum magnitude when authority is
          // lost: corrective input and brake remain immediately effective.
          const prior=Math.sign(applied)===Math.sign(arcadeAssistApplied)?Math.abs(arcadeAssistApplied):0;
          const limited=Math.sign(applied)*Math.min(Math.abs(applied),prior+h*45);
          applied+=(limited-applied)*fine;
          // Bound extra rotation generated by the helper during recovery:
          // it can oppose tyre acceleration, but cannot amplify a natural
          // transient beyond the remaining acceleration headroom.
          if(ab>.22||arcadeCorrectionAngle>0){
            const natural=moment/I_YAW;
            const large=clamp((ab-.30)/.18,0,1);
            const limit=Math.max(Math.abs(natural),3.8-.8*large*large*(3-2*large));
            applied=clamp(applied,-limit-natural,limit-natural);
          }
        }
        arcadeAssistApplied=softKeyboard?applied:0;
        moment+=I_YAW*applied;
      }else arcadeAssistApplied=0;
    }else arcadeAssistApplied=0;
    s.omega+=h*moment/I_YAW;
    s.yaw=wrap(s.yaw+s.omega*h);
    const dx=h*s.vx,dz=h*s.vz;
    s.x+=dx; s.z+=dz; s.distance+=Math.hypot(dx,dz);
    sampleSurfaceAt(world,s.x,s.z,centre);
    const sn=Math.sin(s.yaw),cn=Math.cos(s.yaw);
    s.vFwd=-sn*s.vx-cn*s.vz; s.vLat=cn*s.vx-sn*s.vz; s.speed=Math.hypot(s.vx,s.vz);
    s.ax=smooth(s.ax,(-sn*Fx-cn*Fz)/MASS,h,8);
    s.ay=smooth(s.ay,(cn*Fx-sn*Fz)/MASS,h,8);
    s.ignitionOn=engine.state.ignitionOn;s.engineRunning=engine.state.engineRunning;s.engineStarting=engine.state.engineStarting;
    s.engineTorque=engine.state.engineTorque;s.engineAvailableTorque=engine.state.availableTorque;s.axleTorque=engine.state.axleTorque;
    if(s.shiftSeq!==engine.state.shiftSeq){s.shiftSeq=engine.state.shiftSeq;s.shiftFrom=engine.state.shiftFrom;s.shiftTo=engine.state.shiftTo;s.shiftSource=engine.state.shiftSource;s.shiftAt=s.time;}
    s.gear=engine.state.gear; s.rpm=engine.state.rpm; s.shiftTimer=engine.state.shiftTimer; s.limiterCut=engine.state.limiterCut;
    s.baseElevation=centre.baseElevation;s.surface=centre.surface; s.mu=centre.targetMu; s.roadOffset=centre.offset;s.roadYaw=centre.roadYaw;s.inBank=centre.inBank;
    s.rumble=s.inBank?0.92:s.surface==='slush'?0.50:s.surface==='rut'?0.10:0.20;
    s.slipAngle=Math.atan2(s.vLat,Math.max(1,Math.abs(s.vFwd)));
    const drift=clamp((Math.abs(s.slipAngle)-0.07)/0.52,0,1)*clamp((s.speed-2)/3.2,0,1);
    s.driftIntensity=smooth(s.driftIntensity,drift,h,7);
  }
  function freezeImpact(p=null){
    // A caller can move to the first-contact point along *this solved tick*
    // only. Ignore unrelated coordinates, and keep the hit pose if no point.
    if(inAfterStep&&p&&Number.isFinite(p.x)&&Number.isFinite(p.z)){
      const dx=s.x-stepX,dz=s.z-stepZ,len=dx*dx+dz*dz;
      if(len>1e-12){const t=((p.x-stepX)*dx+(p.z-stepZ)*dz)/len;
        if(t>=-1e-6&&t<=1+1e-6&&Math.hypot(p.x-stepX-t*dx,p.z-stepZ-t*dz)<.03){
          const fraction=clamp(t,0,1);s.x=stepX+fraction*dx;s.z=stepZ+fraction*dz;s.yaw=wrap(stepYaw+fraction*wrap(s.yaw-stepYaw));s.distance-=(1-fraction)*Math.sqrt(len);
        }
      }
    }
    impactFrozen=true;accumulator=0;pendingShift=0;arcadeCarry=arcadeLift=arcadeSteerTime=arcadeCounterTime=arcadeExitBias=arcadeEntryAbs=arcadePeakAbs=arcadeEntrySpeed=arcadeDriftSign=arcadeCorrectionAngle=0;keyboardSteerAge=keyboardSteerSign=keyboardLastActive=keyboardRapidTime=arcadeSteerBlend=arcadeCruiseRelease=arcadeAssistApplied=0;keyboardGapAge=.30;arcadeReleaseRate=25;
    Object.assign(s,{vx:0,vy:0,vz:0,omega:0,pitchVel:0,rollVel:0,steerInput:0,handwheelVelocity:0,steeringDriverTorque:0,steeringGrip:false,steeringGripStrength:0,
      throttle:0,brake:0,handbrake:0,driveInput:0,speed:0,vFwd:0,vLat:0,ax:0,ay:0,ignitionOn:false,engineRunning:false,engineStarting:false,rpm:0,engineTorque:0,engineAvailableTorque:0,axleTorque:0,
      slipAngle:0,driftIntensity:0,absActive:false,torqueCut:0,stabilityBrake:0,shiftTimer:0,limiterCut:false});
    for(const w of wheels)Object.assign(w,{omega:0,kappa:0,alpha:0,fx:0,fy:0,fxBody:0,fyBody:0,tireFx:0,driveTorque:0,brakeTorque:0,slipSpeed:0,absActive:false});
    sampleSurfaceAt(world,s.x,s.z,centre);s.roadOffset=centre.offset;s.roadYaw=centre.roadYaw;s.surface=centre.surface;s.mu=centre.targetMu;s.inBank=centre.inBank;
    render.reset();return true;
  }
  function restartAt(p){
    if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.z)||p.yaw!==undefined&&!Number.isFinite(p.yaw))return false;
    const time=p.time??s.time,distance=p.distance??s.distance;
    if(!Number.isFinite(time)||time<s.time-1e-8||!Number.isFinite(distance)||distance<0)return false;
    s.x=p.x;s.z=p.z;s.time=Math.max(time,s.time);s.distance=distance;initialise(p.yaw===undefined?null:wrap(p.yaw));return true;
  }
  return {state:s,renderState:render.out,clock,reset,freezeImpact,restartAt,
    requestShift(direction){pendingShift=impactFrozen?0:direction===-1||direction===1?direction:0;},
    // At cold start only. Prime actual wheel contact in the restored direction
    // before either a physics tick or a visible interpolated frame.
    restoreParked(p){
      if(clock.tick!==0||!p||!Number.isFinite(p.yaw)||!Number.isFinite(p.time)||p.time<0||!Number.isFinite(p.distance)||p.distance<0)return false;
      s.time=p.time;s.distance=p.distance;initialise(wrap(p.yaw));return true;
    },
    setTelemetry(r){recorder=r&&typeof r.sample==='function'&&Number.isInteger(r.every)&&r.every>0?r:null;},
    // Test/replay input changes arrive on exact integer ticks, independent of RAF.
    // Normal sessions keep this off and use the real keyboard/touch input.
    setTickInput(fn){inputAtTick=typeof fn==='function'?fn:null;},
    update(dt,input={}){
    if (impactFrozen || !Number.isFinite(dt) || dt<=0) return;
    // A resumed tab must not fast-forward or spend seconds catching up.
    // Process elapsed time in at most 50 ms batches of 240 Hz physical
    // substeps. Keep the existing 125 ms total hitch budget: a steady 10 FPS
    // still advances 100 ms, not 50 ms, while background hitches cannot spiral.
    let remaining=Math.min(dt,0.125);
    clock.frameDt=dt;clock.acceptedDt=remaining;clock.discardedTime+=dt-remaining;clock.steps=0;
    let pending=Math.floor((accumulator+remaining+1e-10)/FIXED_DT);
    while(remaining>1e-12){
      const slice=Math.min(remaining,.05); remaining-=slice;
      accumulator+=slice;
      const n=Math.floor((accumulator+1e-10)/FIXED_DT);
      accumulator=Math.max(0,accumulator-n*FIXED_DT);
      for(let i=0;i<n;i++){
        if(--pending===0)render.capture();
        if(afterStep){stepX=s.x;stepZ=s.z;stepYaw=s.yaw;}
        step(FIXED_DT,inputAtTick?(inputAtTick(clock.tick,s,input)??input):input);
        clock.tick++;clock.steps++;
        if(afterStep){
          inAfterStep=true;let result;try{result=afterStep(FIXED_DT,s,clock);}finally{inAfterStep=false;}
          if(result===false||impactFrozen){
            // No later ticks (or interpolation from pre-impact position) in
            // this RAF. The session can show a crash and explicitly restart.
            accumulator=0;clock.alpha=0;const actual=clock.steps*FIXED_DT;
            clock.discardedTime+=Math.max(0,clock.acceptedDt-actual);clock.acceptedDt=actual;render.reset();return;
          }
        }
        // Sample actual post-solve contacts at 10 Hz. Frame-rate-dependent atlas
        // mutation between ticks would otherwise feed different grip back to the tyres.
        if(clock.tick%24===0){
          world.advanceSnow?.(.10,s);
          // Same solved contacts and same climate epoch on fast and slow displays.
          afterWinterStep?.(.10,s);
        }
        if(recorder&&clock.tick%recorder.every===0)recorder.sample(s,clock);
      }
    }
    clock.alpha=clamp(accumulator/FIXED_DT,0,1);render.blend(clock.alpha);
  }};
}
