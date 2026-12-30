/** Small numeric snapshot crosses the audio thread boundary, never game objects. */
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
const abs = v => Math.abs(finite(v));

// Real opening area modulates the local shear layer. A partly opened pane
// creates low-frequency turbulence; opening the opposite pane relieves it.
// This helper changes neither exterior wind nor the completely sealed cabin.
export function windowVentilation(driver,passenger,windSpeed,external=0) {
  const left=clamp(finite(driver)),right=clamp(finite(passenger));
  const speed=clamp(finite(windSpeed)/62),interior=1-clamp(finite(external));
  const shear=speed**1.55*interior;
  const ventL=Math.sqrt(left)*shear,ventR=Math.sqrt(right)*shear;
  const buffetL=4*left*(1-left)*(1-.82*right)*shear;
  const buffetR=4*right*(1-right)*(1-.82*left)*shear;
  return {ventL,ventR,buffetL,buffetR};
}

// Older stages did not expose a measured depth. These are then a clearly
// bounded fallback, not an extra simulated surface or fake traction model.
const SURFACES = Object.freeze({asphalt:0,dry:0,ice:.03,rut:.18,packed:.26,snow:.48,powder:.77,slush:.77,bank:1});
const depthFor=kind=>typeof kind==='string'&&Object.hasOwn(SURFACES,kind)?SURFACES[kind]:SURFACES.snow;
export function firingHz(rpm) {
  // 4 strokes: one firing per cylinder every two crank revolutions.
  return clamp(finite(rpm, 800), 450, 9000) * 10 / 120;
}

/** Optional context is derived from actual weather and glass animation.
 * windRelativeSpeed m/s; gust, wetness, wiperPhase (travel), wiperMotion 0..1.
 * Missing data are neutral or use the existing vehicle speed, never an invented wiper cycle.
 */
export function driveSoundState(s = {}, external = false, acoustic = null) {
  const rpm = clamp(finite(s.rpm, 800), 450, 9000);
  const speed = clamp(abs(s.speed), 0, 100);
  const gear = Math.round(clamp(finite(s.gear, 1), -1, 7));
  const pedal = clamp(finite(s.driveInput, finite(gear === -1 ? s.brake : s.throttle)));
  const cut = s.limiterCut ? 1 : 0, shifting = finite(s.shiftTimer)>0?1:0;
  const torqueKnown=Number.isFinite(s.engineTorque)&&Number.isFinite(s.engineAvailableTorque)&&s.engineAvailableTorque>1;
  const engineLoad=torqueKnown?clamp(s.engineTorque/s.engineAvailableTorque,-1,1):pedal;
  // A cut/SMG torque interruption cuts pressure, not the driver's intent. Keep
  // the current load timbre over these short events or every ignition pulse
  // would crossfade to a different recording (especially stationary wheelspin).
  const load=(cut||shifting)&&engineLoad<0?pedal:clamp(engineLoad);
  let scrubL=0,scrubR=0,spin=0,pack=0,weight=0,totalLoad=0,forceKnown=false,
    roughSum=0,gripSum=0,compactionSum=0,suspension=0,bump=0,iceSum=0,packedSum=0,archL=0,archR=0;
  if(Array.isArray(s.wheels)){
    for(let i=0;i<Math.min(4,s.wheels.length);i++){
      const w=s.wheels[i];if(!w)continue;
      const fzKnown=Number.isFinite(w.fz);forceKnown ||= fzKnown||w.contact===false;
      if(w.contact===false||(fzKnown&&w.fz<=1))continue;
      const wheelLoad=fzKnown?clamp(w.fz/4400,0,1.8):1;
      const sk=Math.min(2,abs(w.kappa)),a=Math.min(1.35,abs(w.alpha));
      const surfaceVelocity=Math.min(115,abs(w.omega)*clamp(finite(w.radius,.33),.2,.6));
      // Actual contact slip velocity and force from the solver. Fallback only
      // for older snapshots; no independent force or vehicle motion is inferred.
      const oldSlip=Math.max(speed*Math.sin(a),(speed+surfaceVelocity)*.45*Math.min(1,sk));
      const slip=clamp(Number.isFinite(w.slipSpeed)?abs(w.slipSpeed):oldSlip,0,80);
      const mu=clamp(finite(w.mu,.35),.03,1.2);
      const measuredForce=fzKnown&&Number.isFinite(w.tireFx)&&Number.isFinite(w.fy);
      const friction=measuredForce?clamp(Math.hypot(w.tireFx,w.fy)/Math.max(100,w.fz*mu)):1;
      const e=clamp(slip/14*Math.sqrt(wheelLoad)*(.25+.75*Math.sqrt(friction)));
      if(i%2===0)scrubL=Math.max(scrubL,e);else scrubR=Math.max(scrubR,e);
      spin=Math.max(spin,e);
      const patch=w.patch??{};const kind=w.surface??patch.surface??s.surface;
      const measuredDepth=finite(patch.snowDepth,finite(w.snowDepth,NaN));
      const depth=Number.isFinite(measuredDepth)?clamp(measuredDepth/.12):depthFor(kind);
      const compaction=clamp(finite(patch.compaction,kind==='rut'?.78:kind==='snow'?.48:.12));
      pack+=depth*wheelLoad;weight+=wheelLoad;totalLoad+=wheelLoad;
      roughSum+=clamp(finite(patch.roughness,finite(s.rumble,.15)))*wheelLoad;
      gripSum+=mu*wheelLoad;compactionSum+=compaction*wheelLoad;
      // Actual surface labels/continuous patch data distinguish a smooth ice
      // hiss from brittle compacted snow. Do not equate any low grip with ice.
      const ice=clamp(finite(patch.iceFraction,kind==='ice'?1:0));
      const packed=(1-ice)*(kind==='rut'||kind==='packed'?Math.max(.60,compaction):kind==='snow'?compaction*.7:0);
      iceSum+=ice*wheelLoad;packedSum+=packed*wheelLoad;
      // Loose snow striking the wheel arch requires a loaded, moving/slipping
      // contact. This is separate from the continuous tyre contact noise.
      const shower=clamp(depth*(1-.65*compaction)*(speed/22+slip/16)*Math.sqrt(wheelLoad));
      if(i%2===0)archL=Math.max(archL,shower);else archR=Math.max(archR,shower);
      const velocity=abs(w.compVel),compression=finite(w.comp,.112);
      suspension=Math.max(suspension,clamp(velocity/.85)*Math.sqrt(wheelLoad));
      const stop=typeof w.bumpStop==='boolean'?(w.bumpStop?1:0):Number.isFinite(w.bumpStop)?clamp(w.bumpStop/1800):clamp((compression-.19)/.022);
      bump=Math.max(bump,stop*clamp(velocity/.34)*Math.sqrt(wheelLoad));
    }
  }
  const contact=forceKnown?clamp(totalLoad/4):1;
  const slide=Math.max(clamp(abs(s.driftIntensity))*clamp(speed/5)*contact,spin);
  const depth=clamp(weight?pack/weight:forceKnown?0:depthFor(s.surface));
  const rough=clamp(weight?roughSum/weight:finite(s.rumble,.15));
  const grip=clamp(weight?gripSum/weight:finite(s.mu,.35),.03,1.2);
  const compaction=weight?compactionSum/weight:0;
  const powder=clamp(depth*(.50+.50*(1-compaction))*(speed/20+.85*slide)*contact);
  const ice=clamp(weight?iceSum/weight:forceKnown?0:s.surface==='ice'?1:0);
  const packed=clamp(weight?packedSum/weight:forceKnown?0:((s.surface==='rut'||s.surface==='packed') ? .8 : 0));
  const windowDriver=clamp(finite(acoustic?.windowDriver,finite(acoustic?.windowOpen)));
  const windowPassenger=clamp(finite(acoustic?.windowPassenger,finite(acoustic?.windowOpen)));
  const windowOpen=clamp(finite(acoustic?.windowOpen,(windowDriver+windowPassenger)*.5));
  const legacyMotion=clamp(finite(acoustic?.windowMotion,finite(acoustic?.windowMovement)));
  const windowMotionKnown=Number.isFinite(acoustic?.windowMotionDriver)||Number.isFinite(acoustic?.windowMotionPassenger);
  const windowMotionDriver=clamp(finite(acoustic?.windowMotionDriver,windowMotionKnown?0:legacyMotion),-1,1);
  const windowMotionPassenger=clamp(finite(acoustic?.windowMotionPassenger,windowMotionKnown?0:legacyMotion),-1,1);
  const windowMotion=Math.max(legacyMotion,Math.abs(windowMotionDriver),Math.abs(windowMotionPassenger));
  const signalPulse=acoustic?.signalPulse===true||finite(acoustic?.signalPulse)>0 ? 1:0;
  const signalActive=acoustic?.signalActive===true||finite(acoustic?.signalActive)>0 ? 1:0;
  const washer=acoustic?.washerActive===true ? 1:0;
  const windSpeed=clamp(finite(acoustic?.windRelativeSpeed,speed),0,100),gust=clamp(finite(acoustic?.gust));
  const wetness=clamp(finite(acoustic?.wetness));
  // Phase is the actual blade travel, not a local audio clock. The cosine
  // sweep's derivative is zero at both ends; a supplied measured speed wins.
  const phase=clamp(finite(acoustic?.wiperPhase));
  const wiper=acoustic?.wiperActive===true?clamp(finite(acoustic.wiperMotion,Math.sqrt(Math.max(0,4*phase*(1-phase))))):0;
  // Mechanical contact pressure, not a second combustion voice. This band
  // requires axle torque and measured rear-wheel rotation: free revs, neutral
  // and a stationary stalled drivetrain cannot invent a transmission sound.
  const wl=s.wheels?.[2]?.omega,wr=s.wheels?.[3]?.omega;
  const carrier=Number.isFinite(wl)&&Number.isFinite(wr)?Math.abs((wl+wr)*.5)/(2*Math.PI):0;
  const torque=finite(s.axleTorque),transmit=gear!==0&&s.engineRunning!==false?
    clamp(Math.abs(torque)/2600)*clamp(carrier/3.5):0;
  // Broad housing colour follows the active ratio and input/output speed.
  // Casing resonances are artistic, not a claim about literal OEM gear teeth.
  const meshBand=clamp(125+.95*rpm/60+carrier*(9+14/Math.max(1,Math.abs(gear)))+(torque<0?75:0),100,1700);
  const ax=clamp(finite(s.ax)/9.81,-1,1),ay=clamp(finite(s.ay)/9.81,-1,1);
  return {
    rpm,pedal,load,engineLoad,transmit,meshBand,bodyAx:ax,bodyAy:ay,speed,gear,engineActive:s.engineRunning===false?0:1,slide,depth,rough,grip,contact,powder,
    suspension:clamp(suspension),bump:clamp(bump),windSpeed,gust,wiper,wetness,
    ice,packed,archL,archR,windowDriver,windowPassenger,windowOpen,windowMotion,windowMotionDriver,windowMotionPassenger,windowMotionKnown,signalPulse,signalActive,washer,
    shiftSeq:Number.isFinite(s.shiftSeq)?Math.max(0,Math.trunc(s.shiftSeq)):null,
    bias:clamp((scrubR-scrubL)*.58,-.5,.5),external:external?1:0,cut,shifting,
  };
}
