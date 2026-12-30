// Shared RWD driveline. S85/SMG III remains the default; the F87 uses S55/M DCT.
// SI units except published RPM.
// Published anchors/ratios: BMW Group, "30 years of the BMW M5", pp.18-19:
// https://www.press.bmwgroup.com/asia/article/attachment/T0179383EN/264971
// Intermediate torque samples, clutch capacity, delays, inertias and LSD curve are game calibration.
import {M5, getVehicleSpec} from './vehicle-spec.js';
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const TAU = Math.PI * 2, RAD_RPM = 60 / TAU;
const ARCADE_BANDS_M5=Object.freeze([0,.64,.72,.752,.87,.89,.92,1]),ARCADE_BANDS_M2=Object.freeze([0,.76,.74,.757,.87,.89,.92,1]);
// Backward-compatible S85 exports used by tests/instruments.
export const IDLE_RPM=M5.idleRPM, REDLINE_RPM=M5.redline, FINAL_DRIVE=M5.finalDrive, GEAR_RATIOS=M5.gears;
const S85 = [[800,155],[1500,270],[2500,375],[3500,438],[4500,479],[5500,509],
  [6100,520],[7000,493],[7750,373000/(7750/RAD_RPM)],[8250,415]];

// The factory torque and power plateaus are known; off-boost and post-7000
// samples are plausible interpolants, not a purported measured S55 dyno sheet.
const S55 = [[750,110],[1200,200],[1600,345],[2000,475],[2350,550],[5230,550],
  [5250,302000*RAD_RPM/5250],[7000,302000*RAD_RPM/7000],[7600,345]];
function torqueAt(rpm,CURVE) {
  if (CURVE===S55 && rpm>=5250 && rpm<=7000) return 302000*RAD_RPM/rpm;
  if (rpm <= CURVE[0][0]) return CURVE[0][1];
  for (let i=1;i<CURVE.length;i++) if (rpm < CURVE[i][0]) {
    const [r,t] = CURVE[i-1], [r1,t1] = CURVE[i];
    return t + (t1-t)*(rpm-r)/(r1-r);
  }
  return CURVE.at(-1)[1];
}

export function sampleTorque(rpm,vehicleId='m5') {
  return torqueAt(rpm,vehicleId==='m2'?S55:S85);
}

// The particular E60 M5 has a speed-sensitive M differential lock; it is
// not an assumption about all E60 trim levels. The F87 Competition has an
// Active M Differential. These are passive speed/torque-based approximations,
// not a copy of the factory electronics. An open bench diff is represented by
// zero lock capacity; it cannot transfer extra torque away from a spinning wheel.
// OEM: https://www.press.bmwgroup.com/usa/article/attachment/T0018520EN_US/36431#page=29
// https://www.press.bmwgroup.com/united-kingdom/article/detail/T0280161EN_GB/
export function splitAxleTorque(axleTorque,leftOmega,rightOmega,spec,out){
  const maxLock=spec.diffExtra?spec.diffCoast+spec.diffExtra*clamp(Math.abs(axleTorque)/1800,0,1):spec.diffCoast;
  const lock=clamp((leftOmega-rightOmega)*spec.diffRate,-maxLock,maxLock);
  out.torqueRL=axleTorque*.5-lock;out.torqueRR=axleTorque*.5+lock;
  return out;
}
export function createEngine(vehicleId='m5') {
  const spec=getVehicleSpec(vehicleId);
  const {idleRPM:IDLE_RPM,redline:REDLINE_RPM,finalDrive:FINAL_DRIVE,gears:GEAR_RATIOS,
    efficiency:EFF,engineInertia:ENGINE_I,clutchCapacity:MAX_CLUTCH}=spec;
  const curve=spec.turbo?S55:S85,band=spec.turbo?ARCADE_BANDS_M2:ARCADE_BANDS_M5;
  const roadUp=(gear,load)=>{const coast=spec.upBase*(gear<=2?.89:1);return coast+(band[gear]*REDLINE_RPM-coast)*load;};
  let previousRatio=0,shiftDuration=0,crossfading=false,boost=0,manualHold=0,autoDemand=0;
  const e = {};
  const out = {torqueRL:0, torqueRR:0};
  function reset(){
    previousRatio=0;shiftDuration=0;crossfading=false;boost=0;manualHold=0;autoDemand=0;
    Object.assign(e,{rpm:IDLE_RPM, gear:1, shaft:IDLE_RPM/RAD_RPM, clutch:0,
      ignitionOn:true, engineRunning:true, engineStarting:false, shiftTimer:0, shiftCooldown:0, shiftSeq:0, shiftFrom:1, shiftTo:1, shiftSource:null, limiterCut:false, axleTorque:0, engineTorque:0, availableTorque:torqueAt(IDLE_RPM,curve)});
  }
  function shift(gear, duration,source='auto') {
    if (e.gear === gear) return;
    // A compact approximation of the two clutch torque paths: on a DCT
    // upshift hand off from outgoing to incoming ratio instead of opening
    // both clutches. One total clutch impulse; no second source of torque.
    crossfading=spec.dualClutch && e.gear>0 && gear===e.gear+1;
    previousRatio=GEAR_RATIOS[e.gear]*FINAL_DRIVE;
    shiftDuration=duration;
    // Presentation metadata only: no change to clutch, ratios or shift policy.
    e.shiftSeq++;e.shiftFrom=e.gear;e.shiftTo=gear;e.shiftSource=source;
    e.gear = gear;
    e.shiftTimer = duration;
    e.shiftCooldown = duration + 0.38;
    if (!crossfading) e.clutch = 0;
  }
  // The wheel forces from the last 1/240s step estimate the external axle load.
  // This implicit clutch impulse conserves angular momentum instead of prescribing RPM from road speed.
  function update(h, gas, forwardSpeed, left, right, disengage, ignition=true, snowSetup=false, tuning=null, manual=false, request=0, slipAngle=0, arcadeAuto=true) {
    // Default driving never visits this branch. With fuel cut, the clutch
    // opens and the engine rotor loses speed without braking the driven axle.
    if(!ignition||!e.engineRunning){
      const target=ignition?IDLE_RPM/RAD_RPM:0;
      const speed=e.shaft;
      e.ignitionOn=ignition;
      const rate=ignition?(target>speed?240:460):90+speed*3.0;
      e.shaft=speed<target?Math.min(target,speed+rate*h):Math.max(target,speed-rate*h);
      e.engineTorque=(e.shaft-speed)*ENGINE_I/h;
      e.rpm=e.shaft*RAD_RPM;e.engineRunning=ignition&&e.shaft===target;
      e.engineStarting=ignition&&!e.engineRunning;
      e.clutch=e.axleTorque=e.availableTorque=0;
      e.shiftTimer=e.shiftCooldown=0;e.limiterCut=false;
      previousRatio=shiftDuration=boost=manualHold=autoDemand=0;crossfading=false;
      out.torqueRL=out.torqueRR=0;return out;
    }
    e.shiftTimer = Math.max(0, e.shiftTimer-h);
    e.shiftCooldown = Math.max(0, e.shiftCooldown-h);
    manualHold=Math.max(0,manualHold-h);
    const sportAuto=!!tuning&&arcadeAuto&&!manual;
    autoDemand=sportAuto?autoDemand+(gas-autoDemand)*(1-Math.exp(-h*(gas>autoDemand?16:2.4))):0;
    let ratio = GEAR_RATIOS[e.gear]*FINAL_DRIVE;
    const axleSpeed = 0.5*(left.omega+right.omega);
    const coupledRpm = Math.max(0, axleSpeed*ratio*RAD_RPM);
    const groundRpm = Math.abs(forwardSpeed)*Math.abs(ratio)*RAD_RPM / left.radius;
    // Do not upshift repeatedly just because the rear wheels are spinning on snow.
    // A paddle/key command is one-shot. Do not select neutral/reverse or over-rev
    // the engine by a downshift on either high road speed OR a spinning rear axle.
    if(request && e.gear>0 && !e.shiftCooldown && !disengage){
      const next=e.gear+Math.sign(request), projected=Math.max(groundRpm,coupledRpm)*GEAR_RATIOS[next]/GEAR_RATIOS[e.gear];
      if(next>=1&&next<=7&&(request>0||projected<REDLINE_RPM*.94)){
        shift(next,request>0?spec.upTime:spec.downTime,'manual');manualHold=1.6;
      }
    }
    if (e.gear > 0 && !e.shiftCooldown && !disengage && !manual && !manualHold) {
      if(sportAuto){
        // The reference HUD changes around 46/78/120 km/h in the E60's
        // loaded lower gears. Calibrate road-speed bands from the real ratios
        // and redline; the F87 uses its own shorter first gear. Never select
        // a tall gear solely because the driven axle spins beyond road speed.
        const demand=Math.max(gas,autoDemand),sport=clamp((demand-.12)/.5,0,1);
        const slide=Math.abs(slipAngle)>.13&&forwardSpeed>5;
        // Short gas feathers on a slide are not cruise requests. A real long
        // lift/brake may coast in the engaged gear, but won't shift it up.
        const up=roadUp(e.gear,slide?1:sport);
        // A winter launch on unusually low grip can move from first to a
        // taller ratio to avoid grinding against a free-wheel limiter. It
        // still needs road speed, and cannot cascade into highway gears.
        const iceLaunch=e.gear===1&&gas>.7&&Math.max(left.mu??1,right.mu??1)<.27&&coupledRpm>REDLINE_RPM*.94&&groundRpm>REDLINE_RPM*.43;
        if(e.gear<7&&gas>.055&&(iceLaunch||(groundRpm>up&&coupledRpm>up*.94))) shift(e.gear+1,spec.upTime);
        else if(e.gear>1&&demand>.40){
          // Choose the shortest useful safe ratio, with a separate lower
          // threshold so a kick-down cannot bounce straight back up. Both the
          // road-synchronous AND actual spinning axle speeds must be safe.
          let target=e.gear;
          for(let next=1;next<e.gear;next++){
            const rel=GEAR_RATIOS[next]/GEAR_RATIOS[e.gear];
            if(groundRpm*rel<roadUp(next,slide?1:sport)*.90&&Math.max(groundRpm,coupledRpm)*rel<REDLINE_RPM*.94){target=next;break;}
          }
          if(target<e.gear&&(!slide||e.gear-target>=2||groundRpm<REDLINE_RPM*(spec.turbo?.42:.46)))
            shift(target,spec.downTime+.04*(e.gear-target-1));
        }else if(e.gear>1&&!slide&&coupledRpm<spec.downBase+spec.downLoad*demand&&groundRpm<(spec.downBase+spec.downLoad*demand)*1.12&&
          Math.max(groundRpm,coupledRpm)*GEAR_RATIOS[e.gear-1]/GEAR_RATIOS[e.gear]<REDLINE_RPM*.9)shift(e.gear-1,spec.downTime);
      }else{
      const spinning=(Math.abs(left.kappa)+Math.abs(right.kappa))*0.5>0.33;
      const up=spec.upBase+spec.upLoad*gas, down=spec.downBase+spec.downLoad*gas;
      // Winter automatic shift: don't grind against the limiter in first gear
      // when driven wheels are moving much faster than the car. This changes
      // the selected ratio only; it is not traction control or torque vectoring.
      // BMW SMG Drivelogic also provides a winter programme with early engagement
      // of taller ratios (BMW press kit https://www.press.bmwgroup.com/usa/article/attachment/T0018520EN_US/36431#page=22).
      // On loose snow hold the ratio until the car, not just its driven
      // axle, has gained speed. Do not cut the accelerator to cap slip.
      // Short first gear can hand over earlier. Hold second through
      // the corner so accelerating out doesn't immediately shift again.
      // Arcade winter automatic can take a taller ratio once the road speed
      // supports it, instead of holding a spinning first/second against the limiter.
      // A genuine slide holds the chosen gear except near a limiter or lugging.
      const arcadeUp=tuning&&spinning&&e.gear<7&&coupledRpm>REDLINE_RPM*.92 && groundRpm*GEAR_RATIOS[e.gear+1]/GEAR_RATIOS[e.gear]>down+350;
      const slideHold=tuning&&Math.abs(slipAngle)>.17&&coupledRpm>down*.72&&coupledRpm<REDLINE_RPM*.91;
      const minimum=snowSetup?(e.gear===1?.54:e.gear===2?.78:.72):(spinning?.23:.67);
      if (e.gear < 7 && (arcadeUp||(!slideHold&&coupledRpm > up && groundRpm > up*minimum))) shift(e.gear+1, spec.upTime);
      else if (e.gear > 1 && !slideHold && coupledRpm < down && groundRpm < down*1.12 &&
        groundRpm*GEAR_RATIOS[e.gear-1]/GEAR_RATIOS[e.gear] < REDLINE_RPM*0.9) shift(e.gear-1, spec.downTime);
      }
    }
    ratio = GEAR_RATIOS[e.gear]*FINAL_DRIVE;
    const overlap=crossfading && e.shiftTimer>0;
    if (overlap) {
      const t=clamp(1-e.shiftTimer/shiftDuration,0,1);
      ratio=previousRatio+(ratio-previousRatio)*t*t*(3-2*t);
    }
    const shaftRpm = Math.max(0, axleSpeed*ratio*RAD_RPM);
    if (e.rpm >= REDLINE_RPM) e.limiterCut = true;
    if (e.rpm < REDLINE_RPM - 185) e.limiterCut = false;
    const fuel = (e.limiterCut || (e.shiftTimer > 0 && !overlap)) ? 0 : gas;
    const overrun = 13 + 80*clamp((e.rpm-IDLE_RPM)/(REDLINE_RPM-IDLE_RPM),0,1);
    const idle = clamp((IDLE_RPM + 12 - e.rpm)*1.1 + (1-gas)*13,0,120);
    // Twin-turbo response follows load continuously; zero spurious boost at idle.
    let available=torqueAt(e.rpm,curve);
    if (spec.turbo) {
      boost+=(gas-boost)*(1-Math.exp(-h*(gas>boost?7:13)));
      available*=.68+.32*boost;
    }
    e.availableTorque=available;
    const combustion = fuel*available - (1-fuel)*overrun + idle;
    const launch = clamp(0.055 + (e.rpm-950)/1650 + 0.15*gas,0,1);
    const clutchTarget = (disengage || (e.shiftTimer && !overlap) || (!gas && shaftRpm < 950)) ? 0 :
      Math.max(clamp((shaftRpm-900)/480, 0,1), gas > 0.012 ? launch : 0);
    e.clutch += (clutchTarget - e.clutch)*(1-Math.exp(-(clutchTarget<e.clutch?30:8)*h));
    const freeShaft = e.shaft + combustion*h/ENGINE_I;
    const invWheel = 0.25*(1/left.inertia + 1/right.inertia);
    const freeAxle = axleSpeed - 0.5*h*(left.radius*left.tireFx/left.inertia + right.radius*right.tireFx/right.inertia);
    const mismatch = freeShaft - ratio*freeAxle;
    // Power flows through an efficient gear pair in both directions. Friction must dissipate energy.
    const eff = mismatch >= 0 ? EFF : 1/EFF;
    const impulse = clamp(mismatch / (1/ENGINE_I + ratio*ratio*eff*invWheel),
      -e.clutch*MAX_CLUTCH*h, e.clutch*MAX_CLUTCH*h);
    e.shaft = clamp(freeShaft-impulse/ENGINE_I, (IDLE_RPM-65)/RAD_RPM, (REDLINE_RPM+140)/RAD_RPM);
    e.rpm = e.shaft*RAD_RPM;
    e.engineTorque = combustion;
    e.axleTorque = impulse/h*ratio*eff;
    // Speed-sensitive variable differential; redistribution sums exactly to total axle torque.
    return splitAxleTorque(e.axleTorque,left.omega,right.omega,spec,out);
  }
  reset();
  return {state:e, reset, changeDirection:(reverse)=>shift(reverse?-1:1,0.20,'direction'), update};
}
