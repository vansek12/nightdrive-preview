// NightDrive-specific adapter. The reusable render pass in js/graphics knows nothing about BMW.
import * as T from 'three';
import {measureMirrorPlane} from '../graphics/mirrors.js';
const V=()=>new T.Vector3();

// Optional vehicle adapter. Keep this out of the call path for other browser games:
// createPlanarMirrors({surfaces:[myGlassMesh]}) just uses the authored plane.
// Restrict binding to the original three optical materials, not chrome, headlights,
// windows, body panels or a guessed nearest piece of the model.
export function findVehicleMirrorFaces(root,{driverEye=[-.40,1.105,.035]}={}){
  // Pitch the adjustable optical glass towards the snow-covered rear road,
  // preserving its true rearward ray and original housing.
  const names={mirrormiddle:['middle',0,-.034,1],mirrorleft:['left',-.24,-.048,1],mirrorright:['right',.29,-.048,1]};
  const result=[];root.updateWorldMatrix(true,true);
  root.traverse(mesh=>{
    if(!mesh.isMesh||Array.isArray(mesh.material))return;
    const def=names[mesh.material?.name?.toLowerCase()];if(!def)return;
    const shape=measureMirrorPlane(mesh);if(!shape)return;
    // The exported E60 centre glass is dead straight: from the real left-hand
    // seat it points 43 degrees towards the passenger-side trees. Model the
    // adjustable optical glass (not the fixed housing). Calibration is ONCE,
    // from the nominal seat, not from the moving eye; head movement stays physical.
    const C=shape.center.clone().applyMatrix4(mesh.matrixWorld);
    const eye=V().fromArray(driverEye).applyMatrix4(root.matrixWorld);
    const inRay=V().subVectors(C,eye).normalize();
    const outRay=V().set(def[1],def[2],def[3]).transformDirection(root.matrixWorld);
    const normal=outRay.sub(inRay).normalize()
      .applyMatrix3(new T.Matrix3().getNormalMatrix(mesh.matrixWorld).invert()).normalize();
    // Clear winter-road optics: measured reference median return is 31 (centre) and 33 (side) sRGB, not a nearly black night-dip lens.
    // Use the cabin's physical up axis, not a possibly angled node in the GLB
    // or the world horizon when the parked vehicle is already on a slope.
    const up=V().set(0,1,0).transformDirection(root.matrixWorld).transformDirection(new T.Matrix4().copy(mesh.matrixWorld).invert());
    result.push({mesh,id:def[0],normal,up,convexity:def[0]==='middle'?0:.44,farDistance:def[0]==='middle'?150:124,reflectance:def[0]==='middle'?.80:.84});
  });
  return result.sort((a,b)=>['middle','left','right'].indexOf(a.id)-['middle','left','right'].indexOf(b.id));
}
