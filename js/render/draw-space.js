// Atomic render-only floating origin. Authoring/simulation/interpolation/save
// keep double-precision absolute stations. During *all* draws (mirrors+beauty)
// a single parent translation puts the camera and every moving mesh into a
// common small frame. An exception unwinds it before any simulation update.
import {uniform,vec3,positionWorld} from 'three/tsl';
export const DRAW_LIMIT=2048,PRECISION_TRIGGER=32768; // first float32 spacing >3 mm
export const drawOriginZ=uniform(0).onRenderUpdate(frame=>frame.scene?.userData?.ndActiveOrigin??0);
export const absolutePoint=p=>vec3(p.x,p.y,p.z.add(drawOriginZ));
export const absoluteSurface=absolutePoint(positionWorld);
export function createDrawSpace(scene){
  let origin=0,epoch=0,inside=false,oldZ=0,detached=null,eyeZ=0,changed=false;
  const fixed=[];
  function choose(z){
    if(!Number.isFinite(z)||inside)return false;
    if(origin===0&&Math.abs(z)<PRECISION_TRIGGER)return false;
    if(origin!==0&&Math.abs(z-origin)<DRAW_LIMIT)return false;
    // Keep an overlap when returning to the origin, not a flapping threshold.
    const next=Math.abs(z)<PRECISION_TRIGGER-DRAW_LIMIT?0:Math.round(z/DRAW_LIMIT)*DRAW_LIMIT;
    if(next===origin)return false;
    origin=next;epoch++;return true;
  }
  function enter(camera){
    if(inside)throw Error('Nested render origin');inside=true;
    changed=origin!==0;
    camera.userData.ndOriginEpoch=epoch;scene.userData.ndActiveOrigin=origin;
    if(!changed)return;
    oldZ=scene.position.z;scene.position.z=oldZ-origin;
    // Keep scene-global illumination directions stationary. The generic moon
    // has an unparented origin target, and a hemisphere's position encodes up.
    fixed.length=0;
    for(const o of scene.children)if(o.isHemisphereLight||o.isDirectionalLight&&!o.target?.parent){
      fixed.push(o,o.position.z);o.position.z+=origin;
    }
    let parent=camera;while(parent&&parent!==scene)parent=parent.parent;
    if(!parent){if(camera.parent)throw Error('Floating origin camera must belong to scene or be detached');detached=camera;eyeZ=camera.position.z;camera.position.z-=origin;}
    scene.updateWorldMatrix(true,false);camera.updateWorldMatrix(true,false);
  }
  function leave(){
    if(!inside)return;inside=false;scene.userData.ndActiveOrigin=0;
    if(changed){scene.position.z=oldZ;for(let i=0;i<fixed.length;i+=2)fixed[i].position.z=fixed[i+1];
      fixed.length=0;if(detached){detached.position.z=eyeZ;detached.updateWorldMatrix(true,false);detached=null;}
      scene.updateWorldMatrix(true,false);changed=false;}
  }
  const api={choose,enter,leave,get originZ(){return origin;},get epoch(){return epoch;},dispose(){leave();if(scene.userData.ndDrawSpace===api)delete scene.userData.ndDrawSpace;delete scene.userData.ndActiveOrigin;}};
  scene.userData.ndDrawSpace=api;return api;
}
// Runtime paths use the same enter/leave for reflected passes and post. Never
// advance the game a second time for a coordinate change or device recovery.
export function withDrawSpace(scene,camera,draw){
  const space=scene?.userData?.ndDrawSpace;if(!space)return draw();
  try{space.enter(camera);return draw();}finally{space.leave();}
}
