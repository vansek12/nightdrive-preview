// Combined-slip winter tyre. Force on the CHASSIS; torque reaction on the WHEEL.
// Loaded rolling radii approximate 255/40 R19 front and 285/35 R19 rear.
import {M5} from './vehicle-spec.js';
const clamp = (x,a,b) => Math.min(b, Math.max(a,x));
export const WHEEL_RADIUS = M5.rearRadius;
export function createWheelState(name, x, z, isFront, spec=M5) {
  return {name,x,z,isFront,radius:isFront?spec.frontRadius:spec.rearRadius,inertia:isFront?spec.frontInertia:spec.rearInertia,
    tyreWorkspace:{u:0,free:0,step:0,brake:0,peak:0,ky:0,ky2:0,lat:0,mix:0,corr:1,priorX:0,priorY:0,rise:0,edgeBite:0},
    compoundGrip:isFront?spec.frontGrip:spec.rearGrip,snowSetup:false,
    omega:0,steer:0,fz:0,mu:0.46,crr:0.025,surface:'snow',comp:0.112,compVel:0,
    kappa:0,alpha:0,fx:0,fy:0,fxBody:0,fyBody:0,tireFx:0,peak:0,absFactor:1,
    absActive:false,absUntilSample:0,contact:true,contactFwd:0,contactRight:0,bumpStop:0,slipSpeed:0,driveTorque:0,brakeTorque:0,roadHeight:0,roadHeightPrev:0};
}
// This calibrated valve samples slip at 240 Hz; unlike the tyre/wheel dynamics,
// it is a discrete actuator. Keep the pressure held between samples if a
// numerical fixture (or future integrator) resolves the mechanics more finely.
// The production 1/240 s path remains exactly one original pressure update.
// A coarser integrator has only one available slip observation for the interval.
const ABS_VALVE_PERIOD=1/240;
function valveElapsed(w,h){
  if(h===ABS_VALVE_PERIOD&&!w.absUntilSample)return h;
  const phase=w.absUntilSample||0;
  // Half-open interval: sample at its start, leave its end to the next tick.
  const n=Math.max(0,Math.ceil((h-phase)/ABS_VALVE_PERIOD-1e-10));
  const next=phase+n*ABS_VALVE_PERIOD-h;
  w.absUntilSample=next<1e-11?0:next;
  return n*ABS_VALVE_PERIOD;
}
// Transient shear: for newly demanded force, only the tread length actually
// renewed during this step can take up load. Unload or reverse the old stress
// immediately: a stored force may never point with local slip and add energy.
// Apply to individual wheel impulses INSIDE the implicit longitudinal solve;
// both component magnitudes can only shrink inside the existing friction cone.
const SHEAR_LENGTH=.22; // metres; snow tyre game calibration, not OEM data
function buildForce(target,previous,budget){
  if(target>0)return Math.min(target,Math.max(0,previous)+budget);
  if(target<0)return Math.max(target,Math.min(0,previous)-budget);
  return target;
}
const brakeSpin = (v, step) => Math.sign(v)*Math.max(0,Math.abs(v)-step);

// Snow's loose layer shears under simultaneous spin and cornering. Blend a
// radial brush-like curve with directional tread grip, both individually
// friction-limited. Unlike a single slip-vector curve this preserves lateral
// response after moderate wheelspin, without ever exceeding the friction budget.

function directional(k) {
  const q=Math.abs(k);
  return k/Math.sqrt(0.52+q*q)*(1-0.12*clamp((q-1.6)/4,0,1));
}
function radialFactor(q2){
  return (1-0.18*clamp((Math.sqrt(q2)-2.1)/5.5,0,1))/Math.sqrt(1+q2);
}
// Reusable patch workspace: no closures allocated per wheel per 240 Hz step.
function contactAt(w,kx,final=false){
    const q=w.tyreWorkspace, {ky,ky2,lat,mix:mixShare,corr:correction,peak}=q;
    const longitudinal=directional(kx), radial=radialFactor(kx*kx+ky2);
    // Lateral tread blocks load up against the snow as a driven tyre
    // shears across it. Reallocate the directional force inside the same
    // friction circle. Neither pure rolling nor straight traction changes.
    const side=lat*(1+q.edgeBite*kx*kx/(1+kx*kx));
    const directionalSq=longitudinal*longitudinal+side*side;
    const lim=directionalSq>1?1/Math.sqrt(directionalSq):1;
    const fx=(1-mixShare)*kx*radial+mixShare*longitudinal*lim;
    // The original convex blend is already inside the unit friction circle.
    // When the new lateral term does not grow it, the implicit longitudinal
    // iterations need not compute fy; solve both channels only on the final pass.
    if(!final && correction<=1 && !q.edgeBite) return buildForce(peak*fx,q.priorX,q.rise);
    const mix=clamp((Math.abs(kx)-.365)/2.372,0,1);
    const lateralCorrection=correction+(1-correction)*mix*mix*(3-2*mix);
    const fy=lateralCorrection*((1-mixShare)*ky*radial+mixShare*side*lim);
    const combinedSq=fx*fx+fy*fy;
    const combined=combinedSq>1?1/Math.sqrt(combinedSq):1;
    if(final)w.fy=buildForce(peak*fy*combined,q.priorY,q.rise);
    return buildForce(peak*fx*combined,q.priorX,q.rise);
}
function kappaAt(w,omega) {
  const rim=omega*w.radius,u=w.tyreWorkspace.u;
  return (rim-u)/Math.max(1.7,Math.abs(u),Math.abs(rim));
}
function balance(w,omega){
  const q=w.tyreWorkspace,fx=contactAt(w,kappaAt(w,omega)/.16);
  return omega-brakeSpin(q.free-w.radius*q.step*fx,q.brake*q.step);
}
export function computeWheelForces(w, h, vFwd, vRight, yawRate, drive, serviceBrake, parkingBrake, tuning=null) {
  const f = vFwd+w.x*yawRate, r = vRight+w.z*yawRate;
  const c=Math.cos(w.steer), s=Math.sin(w.steer), u=f*c-r*s, v=f*s+r*c;
  w.contactFwd=u;w.contactRight=v;
  // Fixed, non-configurable ABS: controls ONLY hydraulic demand, never the mechanical rear lever.
  const valveDt=valveElapsed(w,h);
  if(valveDt>0){
    const brakingSlip = -Math.sign(u)*w.kappa;
    if (serviceBrake>1 && Math.abs(u)>2 && parkingBrake<15) {
      if (brakingSlip>0.20) w.absFactor = Math.max(0.04, w.absFactor - 12*valveDt);
      else if (brakingSlip<0.12) w.absFactor = Math.min(1, w.absFactor + 4*valveDt);
    } else w.absFactor=1;
  }
  w.absActive = serviceBrake>1 && w.absFactor<0.97 && Math.abs(u)>2;
  const brake = serviceBrake*w.absFactor + parkingBrake;
  w.driveTorque=drive; w.brakeTorque=brake;
  const step = h/w.inertia, free=w.omega + drive*step;
  const muLoad = clamp(1-0.075*(w.fz/4550-1),0.84,1.08);
  // Studded winter compound calibration: packed-snow grip is stronger than
  // polished ice. Front and rear compound/load response are slightly different.
  // Virtual winter tyre profile: preserve the contact's surface gradient and absolute
  // mu ordering. Ice remains distinctly more slippery than packed snow; dry tarmac
  // receives much less gain. The same envelope applies to acceleration and braking.
  let effectiveMu=w.mu;
  if(tuning){
    const ice=.16*tuning.iceGrip,snow=.45*tuning.snowGrip,dry=.88*tuning.dryGrip;
    effectiveMu=w.mu<=.16?w.mu*tuning.iceGrip:w.mu<.45?ice+(snow-ice)*(w.mu-.16)/.29:w.mu<.88?snow+(dry-snow)*(w.mu-.45)/.43:w.mu*tuning.dryGrip;
    if(!w.isFront)effectiveMu*=tuning.rearGrip;
  }
  const peak = w.contact ? effectiveMu*w.fz*muLoad*w.compoundGrip : 0;
  const scaleY = w.isFront ? 0.145 : 0.155, scaleX=0.16;
  // A rear tyre with a large lateral deformation still generates directional
  // grip while the tread spins. This resists a spin without yaw braking or
  // engine torque control, and still allows power/handbrake entry into a drift.
  const snowRear=w.snowSetup&&!w.isFront;
  const slide=clamp((Math.abs(v)/Math.max(1,Math.abs(u))-(snowRear?.10:.16))/.40,0,1);
  const support=slide*slide*(3-2*slide);
  const mixShare=w.isFront?.29:.55+((tuning?tuning.rearMix:snowRear?.96:.84)-.55)*support;
  const ky = -v / (Math.max(1.0,Math.abs(u))*scaleY);
  const lat=directional(ky), ky2=ky*ky;
  // Snow shear has a broad peak at about 8–12 degrees, unlike the old
  // saturation-only brush curve, whose pure-slip maximum occurred at 22–24°.
  // Feather the brush into a C1 peak and a gradual post-peak force loss.
  // Peak factors and residual shear are calibrated game coefficients, not
  // published tyre data. Longitudinal spin changes the resultant slip direction,
  // so retain directional tread grip in a combined slide rather than multiply
  // two independent severe losses (which made the rear spin without warning).
  const brushY=(1-mixShare)*ky*radialFactor(ky2)+mixShare*lat;
  const tanSlip=Math.abs(v)/Math.max(1.0,Math.abs(u));
  const peakAt=w.isFront?0.1907602:0.181735; // tan(10.8°), tan(10.3°)
  const shoulder=peakAt*0.768;
  const maxY=w.isFront?.90:tuning?tuning.maxRearY:.87, fall=tuning?tuning.fall:.070;
  let pure=Math.abs(brushY);
  if(tanSlip>=peakAt) {
    const p=(tanSlip-peakAt)/(1-peakAt);
    pure=maxY*(1-fall*p*p/(.25+p*p));
  } else if(tanSlip>shoulder) {
    const p=(tanSlip-shoulder)/(peakAt-shoulder);
    pure+=(maxY-pure)*p*p*(3-2*p);
  }
  const correction=Math.abs(brushY)>1e-8?pure/Math.abs(brushY):1;
  const q=w.tyreWorkspace;
  q.edgeBite=tuning&&!w.isFront?tuning.edgeBite*support:snowRear?.38*support:0;
  q.u=u;q.free=free;q.step=step;q.brake=brake;q.peak=peak;
  q.priorX=w.tireFx;q.priorY=w.fy;
  const rollSpeed=Math.max(Math.abs(u),Math.abs(w.omega*w.radius)),nearRest=clamp((3.0-rollSpeed)/1.6,0,1);
  q.rise=peak*Math.min(1,rollSpeed*h/(tuning?tuning.shearLength:SHEAR_LENGTH)+nearRest*nearRest);
  q.ky=ky;q.ky2=ky2;q.lat=lat;q.mix=mixShare;q.corr=correction;
  // Implicit wheel/contact solution: even a freely rolling wheel at parking speed is stable.
  let lo=brakeSpin(free-w.radius*step*peak, brake*step), hi=brakeSpin(free+w.radius*step*peak, brake*step);
  let next=lo;
  if (hi>lo+1e-10) {
    const near=clamp(w.omega,lo,hi);
    if (Math.abs(balance(w,near))<1e-8) next=near;
    else {
      for(let j=0;j<12;j++){const mid=(lo+hi)*0.5; if(balance(w,mid)>0) hi=mid; else lo=mid;}
      next=(lo+hi)*0.5;
    }
  }
  w.omega=next;
  w.kappa=kappaAt(w,next); w.alpha=Math.atan2(v,Math.max(1.0,Math.abs(u)));
  w.peak=peak; w.tireFx=contactAt(w,w.kappa/scaleX,true);
  // Rolling resistance is a separate terrain loss, not an extra source of traction.
  const crr=tuning ? .025+(w.crr-.025)*(w.crr>.05?tuning.bankCrR:1) : w.crr;
  w.fx=w.tireFx-crr*w.fz*clamp(u/0.75,-1,1);
  w.fxBody=w.fx*c+w.fy*s;
  w.fyBody=-w.fx*s+w.fy*c;
  w.slipSpeed=Math.hypot(next*w.radius-u,v);
}
