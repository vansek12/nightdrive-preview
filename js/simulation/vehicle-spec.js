// Static, per-vehicle inputs to the same rear-drive, four-corner solver (SI units).
// Existing E60 S85 / SMG III calibration. See BMW "30 years of the BMW M5", pp.18-19:
// https://www.press.bmwgroup.com/asia/article/attachment/T0179383EN/264971
// F87 M2 Competition, European DCT geometry, DIN/EU weights, tyres, output and ratios:
// https://www.press.bmwgroup.com/global/article/attachment/T0286574EN/419610
// S55 7600 rpm limit: https://newsroom.bmwgroup.com/americas/the-first-ever-2019-bmw-m2-competition/
// Winter tyre radii are *loaded rolling* radii, not the outer visual mesh.
// Spring/damper rates, CG, axle split, inertias, brake moments, boost dynamics,
// efficiencies and differential locking are game calibrations, not measured telemetry.
const frozen = Object.freeze;
const handwheelLock=2.2*Math.PI;
export const M5 = frozen({
  id:'m5', idleRPM:800, redline:8250, mass:1855, wheelbase:2.889,
  frontTrack:1.580, rearTrack:1.566, frontShare:.520, cgHeight:.53,
  iYaw:3150, iPitch:2700, iRoll:810,
  springFront:37400, springRear:35100, dampBump:3000, dampRebound:4250,
  rollFront:14200, rollRear:10100,
  frontRadius:.333, rearRadius:.331, frontInertia:1.38, rearInertia:1.55, frontGrip:1.12, rearGrip:1.09,
  // Calibrated mechanical/pneumatic trail (m), free-rack catch damping (N m s/rad).
  mechanicalTrail:.073, pneumaticTrail:.022, catchDamping:2.40,highSpeedRackReturn:4.2,
  handwheelLock, roadWheelLock:.58, steeringRatio:handwheelLock/.58, steeringFeedback:1, driverHandRate:1, freeColumnDamping:1.12,
  dragArea:.31*2.26, brakeFront:1850, brakeRear:1160, parkingBrake:2500,
  gears:frozen({'-1':-3.985,0:0,1:3.985,2:2.652,3:1.806,4:1.392,5:1.159,6:1,7:.833}),
  finalDrive:3.615, engineInertia:.29, clutchCapacity:580, efficiency:.91,
  upBase:3450, upLoad:4200, downBase:1500, downLoad:1500,
  upTime:.11, downTime:.19, dualClutch:false, turbo:false,
  diffRate:28, diffCoast:450, diffExtra:0,
});
// Mass with the standard EU 75 kg driver/luggage allowance (1575 kg DIN + 75 kg).
// The supplied GLB measures 2.696 m between axle meshes vs the native 2.693 m,
// ~.332 m free tyre radius. The 245/35R19 and 265/35R19 working radii below
// allow tyre deflection; physical track is measured at the OEM contact centres.
export const M2 = frozen({
  id:'m2', idleRPM:750, redline:7600, mass:1650, wheelbase:2.693,
  frontTrack:1.579, rearTrack:1.601, frontShare:.520, cgHeight:.50,
  iYaw:2610, iPitch:2110, iRoll:685,
  springFront:33900, springRear:32700, dampBump:2740, dampRebound:3850,
  rollFront:12200, rollRear:8700,
  frontRadius:.319, rearRadius:.326, frontInertia:1.26, rearInertia:1.42, frontGrip:1.12, rearGrip:1.16,
  // Central 15:1 steering; approximate mechanical lock from the 11.7 m turning circle.
  // More road feedback through the lighter EPS column. Neither wheel position nor yaw is imposed.
  mechanicalTrail:.0583333333333, pneumaticTrail:.0366666666667, catchDamping:3.17,highSpeedRackReturn:.28,
  handwheelLock:.55*15, roadWheelLock:.55, steeringRatio:15, steeringFeedback:2.1, driverHandRate:1.26, freeColumnDamping:.35,
  dragArea:.36*2.21, brakeFront:1710, brakeRear:1070, parkingBrake:2270,
  gears:frozen({'-1':-4.172,0:0,1:4.806,2:2.593,3:1.701,4:1.277,5:1,6:.844,7:.671}),
  finalDrive:3.462, engineInertia:.22, clutchCapacity:630, efficiency:.93,
  upBase:2780, upLoad:4360, downBase:1200, downLoad:1280,
  upTime:.065, downTime:.105, dualClutch:true, turbo:true,
  diffRate:30, diffCoast:130, diffExtra:350,
});

// Opt-in game calibration, not OEM tyre/suspension data. Stock retains the original solver.
// Increase the winter traction budget while retaining lower grip on ice than packed snow,
// and keep a combined-slip lateral reserve rather than adding a road-direction force.
const DYNAMICS = frozen({
  comfort:frozen({snowGrip:1.75,iceGrip:1.42,dryGrip:1.12,rearGrip:1.02,edgeBite:.70,rearMix:.94,maxRearY:.93,fall:.04,shearLength:.30,bankCrR:.42,bankPlough:.36,damper:1.12,yawAssist:6.5,driftAngle:.45}),
  drift:frozen({snowGrip:1.64,iceGrip:1.35,dryGrip:1.08,rearGrip:.97,edgeBite:.88,rearMix:.97,maxRearY:.93,fall:.035,shearLength:.28,bankCrR:.42,bankPlough:.36,damper:1.08,yawAssist:7.0,driftAngle:.55}),
});
export function getDynamicsProfile(id) { return Object.hasOwn(DYNAMICS,id)?DYNAMICS[id]:null; }

export function getVehicleSpec(id='m5') { return id==='m2' ? M2 : M5; }