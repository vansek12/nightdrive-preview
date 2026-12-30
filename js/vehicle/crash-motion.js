// Presentation-only, non-graphic reaction to accepted tree impact.
// Curves were exported from Blender, and the original hand rig/IK is reused.
import * as T from 'three';
import {sampleDriverMotion} from './driver-motion-curves.js';
import {depthAt,solveElbow} from './arms-motion.js';
// Timing measured from the owner's Rave34 recording, 125.25–127.35 s:
// first violent forward nod, then a slow collapse into the wheel; the red
// result wash begins after ~1.1 s and stays over the real cockpit.
export const CRASH_CONTACT_SECONDS=.24, CRASH_SETTLE_SECONDS=1.85, CRASH_UI_SECONDS=1.08, CRASH_FADE_SECONDS=.56, CRASH_SECONDS=2.05;
const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z),q=()=>new T.Quaternion(),m=()=>new T.Matrix4();
const clamp=x=>T.MathUtils.clamp(Number.isFinite(x)?x:0,0,1),unit=v(1,1,1),zAxis=v(0,0,1),worldUp=v(0,1,0);
const validVec=a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite);
function curve(name,p){return clamp(sampleDriverMotion(name,p));}
export function crashEnvelope(p){
  const t=clamp(p)*CRASH_SECONDS,body=clamp(t/.76);
  const fadePhase=clamp((t-CRASH_UI_SECONDS)/CRASH_FADE_SECONDS);
  // The head does NOT spring back to the normal driving seat after the hit.
  // Measured continued sag, while the initial contact is quick and the
  // shoulders/forearms relax before the screen appears.
  const settlePhase=clamp((t-CRASH_CONTACT_SECONDS)/(CRASH_SETTLE_SECONDS-CRASH_CONTACT_SECONDS));
  // Smooth initial acceleration into a long, gently decelerating collapse.
  const collapse=1-Math.pow(1-settlePhase,2.25);
  return {recoil:curve('crashRecoil',body),slump:curve('crashSlump',body),release:curve('crashRelease',body),
    rush:curve('steerRelease',clamp(t/CRASH_CONTACT_SECONDS)),rebound:collapse,
    fade:curve('steerRelease',fadePhase)};
}
// Camera represents the eye, not the forehead. Contact pose lies behind and
// just below the upper leather (forehead is above the eyes; the camera
// never enters the real wheel or its horn).
export function crashHeadTargets(eye,frame,severity=1){
  const amount=.70+.30*clamp(severity),axis=frame.axis?.clone?.().normalize()??v(0,.368,.93).normalize(),up=frame.up?.clone?.().normalize()??v(0,axis.z,-axis.y),
    radius=T.MathUtils.clamp(frame.radius??.18,.14,.23),tube=T.MathUtils.clamp(frame.tube??.017,.01,.03);
  const upper=frame.center.clone().addScaledVector(up,radius).addScaledVector(axis,depthAt(frame,Math.PI/2));
  // The first impulse travels most of the available distance with the head
  // still raised; the unconscious driver then sags forward/down. Keep the
  // eyes above the horn and behind the leather plane so the glowing gauges
  // remain readable through the real, upright wheel, as in the recording.
  const contact=upper.clone().addScaledVector(axis,tube+.180).addScaledVector(up,-.005);
  const settle=upper.clone().addScaledVector(axis,tube+.105).addScaledVector(up,-.025);
  const contactGoal=eye.clone().lerp(contact,amount),settleGoal=eye.clone().lerp(settle,amount);
  // The instruments sit behind the steering wheel. Point the gaze below
  // their centre with an additional pitch offset (not an artificial zoom).
  const target=frame.center.clone().add(v(0,.035,-.275));
  return {contact:contactGoal,settle:settleGoal,target,upper,axis,up};
}
function poseBone(a,bone,head,tail,restDir,restQ){
  const orient=q().setFromUnitVectors(restDir,tail.clone().sub(head).normalize()).multiply(restQ);
  const desired=m().copy(a.model.matrixWorld).multiply(m().compose(head,orient,unit));
  bone.parent.updateWorldMatrix(true,false);
  m().copy(bone.parent.matrixWorld).invert().multiply(desired).decompose(bone.position,bone.quaternion,bone.scale);
  bone.scale.copy(unit);bone.updateMatrixWorld(true);
}
function snapshotArms(arms,driverBody){
  const rig=arms?.crashRig??arms;
  if(!rig?.pivot?.visible||rig.source!=='skeletal'||!Array.isArray(rig.arms))return [];
  const bodyInfo=driverBody?.diagnostics?.(),result=[];
  for(const a of rig.arms){
    if(!a?.model?.matrix||!a.upper||!a.forearm||!a.state||!a.pose||!a.shoulder?.isVector3||!a.cuff?.isVector3)continue;
    const p0=v().setFromMatrixPosition(a.model.matrix),q0=q().setFromRotationMatrix(a.model.matrix);
    const side=a.side<0?'left':'right',leg=bodyInfo?.[side];
    // Relax onto each actual thigh, not through the wheel or centre console.
    const p1=validVec(leg?.hip)&&validVec(leg?.knee)?v().fromArray(leg.hip).lerp(v().fromArray(leg.knee),.68):a.shoulder.clone().add(v(0,-.25,-.30));
    p1.y+=.10;p1.x+=a.side*.018;
    const midTip=a.model.userData?.middleTip,forward=validVec(midTip)?v().fromArray(midTip).sub(a.wm).normalize():v(0,1,0);
    const present=forward.applyQuaternion(q0),relaxed=v(a.side*.08,-.32,-1).normalize();
    const q1=q().setFromUnitVectors(present,relaxed).multiply(q0).normalize();
    result.push({a,p0,q0,p1,q1,shoulder:a.shoulder.clone(),pole0:a.pole?.clone?.()??v(a.side*.39,-1,.12),fingers:a.pose.map(p=>({p,start:p.bone.quaternion.clone()}))});
  }
  return result;
}
function poseArms(items,release,slump,recoil){
  for(const {a,p0,q0,p1,q1,shoulder,pole0,fingers} of items){
    const palm=p0.clone().lerp(p1,release),orientation=q().copy(q0).slerp(q1,release);
    // The wrist clears the leather while the existing release pose opens.
    palm.z+=.045*Math.sin(Math.PI*release);palm.y-=.008*recoil*(1-release);
    const s=shoulder.clone().add(v(0,-.018*slump,-.016*slump));
    const cuffLocal=a.cm.clone().applyQuaternion(orientation),cuff=palm.clone().add(cuffLocal);
    const delta=cuff.clone().sub(s),reach=Math.max(.08,a.upperLength+a.foreLength-.0001),near=Math.abs(a.upperLength-a.foreLength)+.001;
    if(delta.length()>reach||delta.length()<near){cuff.copy(s).add(delta.setLength(T.MathUtils.clamp(delta.length(),near,reach)));palm.copy(cuff).sub(cuffLocal);}
    a.model.matrix.compose(palm,orientation,unit);a.model.matrixWorldNeedsUpdate=true;a.model.updateWorldMatrix(true,true);
    for(const {p,start} of fingers)p.bone.quaternion.copy(start).slerp(p.release,release);
    a.model.updateWorldMatrix(true,true);
    const elbow=solveElbow(s,cuff,pole0.clone().lerp(v(a.side*.39,-1,.12).normalize(),release),a.upperLength,a.foreLength,v());
    const inverse=m().copy(a.model.matrix).invert();
    const S=s.clone().applyMatrix4(inverse),E=elbow.clone().applyMatrix4(inverse),C=cuff.clone().applyMatrix4(inverse);
    poseBone(a,a.upper,S,E,a.restUpperDir,a.restUpperQ);poseBone(a,a.forearm,E,C,a.restForeDir,a.restForeQ);
    a.shoulder.copy(s);a.elbow.copy(elbow);a.cuff.copy(cuff);a.base.copy(palm);
    a.wrist.copy(a.wm).applyMatrix4(a.model.matrix);a.heel.copy(a.hm).applyMatrix4(a.model.matrix);a.direction.subVectors(a.wrist,a.heel).normalize();
  }
}
// Loss of consciousness is an optical falloff of reflected light, not a
// blanket CSS blackout: the backlit analogue instruments and actual LCD
// remain bright. Snapshot existing sources and IBL scalars, never change
// emissive materials, geometry, light count, or any running-game setting.
export function captureCrashVision(scene,body){
  const localLights=new Set(),envs=new Map(),lights=new Map();
  body?.traverse?.(o=>{
    if(o.isLight)localLights.add(o);
    if(!o.isMesh)return;
    for(const mat of Array.isArray(o.material)?o.material:[o.material])
      if(mat&&Number.isFinite(mat.envMapIntensity))envs.set(mat,mat.envMapIntensity);
  });
  scene?.traverse?.(o=>{if(o.isLight&&Number.isFinite(o.intensity))lights.set(o,o.intensity);});
  const environment=scene?.environmentIntensity;
  return {apply(amount){
    const t=clamp(amount);
    for(const [light,base] of lights){
      const final=localLights.has(light)||light.isHemisphereLight||light.isDirectionalLight ? .025 : .16;
      light.intensity=base*T.MathUtils.lerp(1,final,t);
    }
    for(const [mat,base] of envs)mat.envMapIntensity=base*T.MathUtils.lerp(1,.025,t);
    if(Number.isFinite(environment))scene.environmentIntensity=environment*T.MathUtils.lerp(1,.16,t);
  },restore(){
    for(const [light,base] of lights)light.intensity=base;
    for(const [mat,base] of envs)mat.envMapIntensity=base;
    if(Number.isFinite(environment))scene.environmentIntensity=environment;
  }};
}
export function createCrashMotion({scene,camera,body,steeringFrame,steeringPivot,arms,driverBody,instruments}={}){
  let pose=null,elapsed=0,active=false,parts=[],wheelStart=null,instrumentState=null,vision=null;
  function begin({severity=1,external=false,enabled=true,state=null}={}){
    vision?.restore();vision=null;active=Boolean(enabled);elapsed=0;pose=null;parts=[];wheelStart=null;instrumentState=state?{...state}:null;
    if(!active)return false;
    const amount=.70+.30*clamp(severity);
    if(!external&&camera?.position?.isVector3&&camera?.quaternion?.isQuaternion&&body?.matrixWorld&&steeringFrame?.center?.isVector3){
      body.updateWorldMatrix(true,false);
      const p0=camera.position.clone(),q0=camera.quaternion.clone();
      const eye=body.worldToLocal(p0.clone());
      const head=crashHeadTargets(eye,steeringFrame,severity);
      const pHit=body.localToWorld(head.contact),pRest=body.localToWorld(head.settle),target=body.localToWorld(head.target);
      const bodyQ=body.getWorldQuaternion(q()),up=worldUp.clone().applyQuaternion(bodyQ),right=v(1,0,0).applyQuaternion(bodyQ);
      const look=(from,down,roll)=>{
        const gaze=target.clone().sub(from).applyAxisAngle(right,-down*amount).add(from);
        return q().setFromRotationMatrix(m().lookAt(from,gaze,up)).multiply(q().setFromAxisAngle(zAxis,roll*amount));
      };
      pose={p0,q0,pHit,pRest,qHit:look(pHit,.18,.018),qRest:look(pRest,.36,.025)};
      if(steeringPivot?.quaternion?.isQuaternion)wheelStart=steeringPivot.quaternion.clone();
    }
    parts=snapshotArms(arms,driverBody);return true;
  }
  function step(dt){
    if(!active)return {active:false,progress:1,fade:1,ui:true};
    // Presentation time only, bounded on a sluggish/backgrounded frame.
    const frameDt=T.MathUtils.clamp(Number.isFinite(dt)?dt:0,0,.125);
    elapsed=Math.min(CRASH_SECONDS,elapsed+frameDt);
    const progress=elapsed/CRASH_SECONDS,c=crashEnvelope(progress);
    if(pose&&scene){vision??=captureCrashVision(scene,body);vision.apply(curve('steerRelease',clamp((elapsed-.19)/.78)));}
    if(pose){
      camera.position.copy(pose.p0).lerp(pose.pHit,c.rush).lerp(pose.pRest,c.rebound);
      camera.quaternion.copy(pose.q0).slerp(pose.qHit,c.rush).slerp(pose.qRest,c.rebound);camera.updateMatrixWorld?.();
    }
    // Released wheel relaxes toward the upright visual position after the
    // real chassis has stopped. No physical rack or tyre state is written.
    if(wheelStart)steeringPivot.quaternion.copy(wheelStart).slerp(q(),curve('steerRelease',clamp((elapsed-.04)/.33)));
    if(instrumentState)instruments?.update(frameDt,instrumentState);
    poseArms(parts,c.release,c.slump,c.recoil);active=elapsed<CRASH_SECONDS;
    if(!active){pose=null;parts=[];wheelStart=null;instrumentState=null;}
    return {active,progress,fade:active?c.fade:1,ui:elapsed>=CRASH_UI_SECONDS};
  }
  function cancel({restoreVision=true}={}){active=false;elapsed=0;pose=null;parts=[];wheelStart=null;instrumentState=null;if(restoreVision){vision?.restore();vision=null;}}
  return {begin,step,cancel,get active(){return active;}};
}