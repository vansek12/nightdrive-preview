// 2.5D four-corner chassis: sprung heave/pitch/roll driven by contact loads and CG moments.
// Road width and visual rut centres match the generated forest, not a second track.
import {M5} from './vehicle-spec.js';
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
export const G=9.81, MASS=M5.mass, WHEELBASE=M5.wheelbase, FRONT_TRACK=M5.frontTrack, REAR_TRACK=M5.rearTrack;
export const FRONT_SHARE=M5.frontShare, CG_HEIGHT=M5.cgHeight, I_YAW=M5.iYaw, I_PITCH=M5.iPitch, I_ROLL=M5.iRoll;
export const REST_LENGTH=0.112;


export function sampleSurfaceAt(world,x,z,out={}) {
  const centre = world.curve(z), slope=(world.curve(z+0.5)-world.curve(z-0.5));
  const off=(x-centre)/Math.sqrt(1+slope*slope), abs=Math.abs(off);
  const rut=world.packedSnow?world.packedSnow(off,z):clamp(1-Math.abs(Math.abs(abs-1.96)-.76)/.43,0,1); // soft compacted bands rather than hidden guide rails
  const width=world.roadHalfWidth?world.roadHalfWidth(z):4,edge=abs-width;
  const shoulder=clamp((abs-(width-.35))/.70,0,1), bank=clamp((abs-(width+.35))/1.8,0,1);
  const surface=abs>=width+.35?'bank':abs>=width-.35?'slush':rut>0.42?'rut':'snow';
  out.cx=centre; out.roadYaw=Math.atan(slope); out.offset=off; out.absOff=abs; out.slope=slope;
  out.targetMu=0.45+0.035*rut - 0.12*shoulder - 0.055*bank;
  out.targetCrr=0.028-0.007*rut + 0.045*shoulder + 0.155*bank;
  out.height=world.roadHeight ? world.roadHeight(off,z) : (0.45*Math.sin(z*0.55)+0.4*Math.sin(z*1.52+abs*0.65)+0.15*Math.sin(z*2.7))*
    (0.008+0.012*shoulder) - 0.012*rut + bank*bank*0.16;
  out.surface=surface;out.inBank=abs>=width+.35;out.bankDepth=Math.max(0,abs-(width+.35));
  out.edge=edge;out.worldX=x;out.worldZ=z;out.roadHalfWidth=width;out.baseElevation=world.elevation?.(z)??0;
  // Actual coordinates and local contact state, sampled without allocating. The
  // same CPU snow atlas is shared with the visible ruts; never apply its grip twice.
  // Optional surface overrides are ABSOLUTE values, e.g. a measured snow/ice strip.
  out.compaction=rut;out.trackCompaction=0;out.snowDepth=.028-.011*rut+.09*shoulder+.18*bank;
  out.wetness=0;out.dirt=0;out.roughness=.14-.04*rut+.22*shoulder+.48*bank;
  world.sampleSnowContact?.(x,z,out);
  // The atlas exposes the raw mark for materials/diagnostics. Contact, powder
  // and acoustics use the exact same effective packing already used for mu/crr.
  if(world.packedSnow)out.compaction=rut;
  return out;
}

export function updateSuspension(wheels,world,s,h,sinY,cosY,prime=false,spec=M5,tuning=null) {
  const {mass:MASS,frontShare:FRONT_SHARE}=spec;
  for (const w of wheels) {
    const p = sampleSurfaceAt(world,s.x+w.x*cosY+w.z*sinY,s.z-w.x*sinY+w.z*cosY,w.patch??= {});
    if(world.snowTracks?.footprint){
      const steered=w.isFront?w.steer:0,c=Math.cos(steered),n=Math.sin(steered);
      const cs=cosY*c-sinY*n,sn=sinY*c+cosY*n,inv=1/Math.hypot(1,p.slope);
      // Across-road projection and world Z projection of this tyre's own
      // oriented footprint. Width from the modeled tyres; loaded length
      // ~0.14 m in snow is a calibration, not measured contact telemetry.
      const ax=(cs+sn*p.slope)*inv,az=(-sn+cs*p.slope)*inv;
      const halfWidth=spec.id==='m2'?(w.isFront?.1225:.1325):(w.isFront?.1275:.1425),halfLength=.07;
      world.snowTracks.footprint(p.offset,p.worldZ,Math.hypot(halfWidth*ax,halfLength*az),Math.hypot(halfWidth*sn,halfLength*cs),p);
      // Area already mixes the local surface in metres. A second 14/s time
      // blur here would stretch transitions over vehicle-scale distances.
      w.mu=p.targetMu;w.crr=p.targetCrr;
    }else{
      // Legacy/custom landscapes without an area-sampling contract.
      w.mu += (p.targetMu-w.mu)*(prime?1:1-Math.exp(-14*h));
      w.crr += (p.targetCrr-w.crr)*(prime?1:1-Math.exp(-14*h));
    }
    w.surface=p.surface;
    // The road mesh is the top of the loose snow, not a rigid launch ramp.
    // In a deep snowbank a tyre penetrates and compacts powder, and dampers
    // have a high-speed blow-off instead of infinite velocity-dependent force.
    const softDepth=clamp((p.absOff-(p.roadHalfWidth+.10))/1.7,0,1);
    const compressedHeight=p.height-Math.max(0,p.height-p.baseElevation)*0.63*softDepth;
    w.roadHeightPrev=prime?compressedHeight:w.roadHeight; w.roadHeight=compressedHeight;
    const mountY=s.y-w.z*s.pitch-w.x*s.roll; // positive pitch=nose up, positive roll=right down
    const travel=w.roadHeight-mountY;
    const travelV=prime?0:(w.roadHeight-w.roadHeightPrev)/h - (s.vy-w.z*s.pitchVel-w.x*s.rollVel);
    w.comp=REST_LENGTH+clamp(travel,-0.10,0.10);w.compVel=travelV;w.bumpStop=160000*Math.max(0,travel-.078);
    const preload=MASS*G*0.5*(w.isFront?FRONT_SHARE:1-FRONT_SHARE);
    w.fz=preload+(w.isFront?spec.springFront:spec.springRear)*travel+(travelV>0?spec.dampBump:spec.dampRebound)*(tuning?tuning.damper:1)*(Math.sign(travelV)*(Math.min(1.15,Math.abs(travelV))+0.18*Math.max(0,Math.abs(travelV)-1.15)))
      + w.bumpStop;
  }
  for(let first=0;first<4;first+=2){
    const left=wheels[first],right=wheels[first+1];
    const antiRoll=(left.comp-right.comp)*(first===0?spec.rollFront:spec.rollRear);
    left.fz+=antiRoll; right.fz-=antiRoll;
  }
  for(const w of wheels){w.fz=clamp(w.fz,0,MASS*G*0.7); w.contact=w.fz>1;}
}
export function advanceSprungBody(wheels,s,h,forwardForce,rightForce,spec=M5) {
  const {mass:MASS,cgHeight:CG_HEIGHT,iPitch:I_PITCH,iRoll:I_ROLL}=spec;
  let lift=-MASS*G, pitch=CG_HEIGHT*forwardForce, roll=-CG_HEIGHT*rightForce;
  for(const w of wheels){lift+=w.fz; pitch-=w.z*w.fz; roll-=w.x*w.fz;}
  s.vy+=h*lift/MASS; s.y+=h*s.vy;
  s.pitchVel+=h*pitch/I_PITCH; s.pitch+=h*s.pitchVel;
  s.rollVel+=h*roll/I_ROLL; s.roll+=h*s.rollVel;
  s.heave=s.y;
}
