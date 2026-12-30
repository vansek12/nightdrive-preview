import * as T from 'three';
import {sampleDriverMotion} from './driver-motion-curves.js';
import {SteeringHands,HAND_SEPARATION,radialAt,tangentAt,depthAt,rimDistance,solveElbow,createDrivingGloveFinish} from './arms-motion.js';

const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z),q=()=>new T.Quaternion(),m=()=>new T.Matrix4();
const clamp=T.MathUtils.clamp;
const smooth=x=>{const t=clamp(x,0,1);return t*t*(3-2*t);};
const digits=/(?:index|middle|ring|little|thumb)[123]$/;
export const SKELETAL_DRIVER_ASSET='assets/models/driving-hand-skeletal.glb';

// Blender exports the actual local bone rotations at its three authored
// library frames (grip/release/paddle). Interpolate quaternions, never
// reshape source vertices. The same skin bones and clips are used in each
// righthanded local arm root, with independently authored mirrored meshes.
function library(gltf,side,vehicle,bones){
  const clip=gltf.animations.find(a=>a.name===`ND_${side}_${vehicle}_PoseLibrary`);
  if(!clip)throw Error('Missing Blender hand pose library '+side+'/'+vehicle);
  const poses=[];
  for(const bone of bones.values()){
    if(!digits.test(bone.name))continue;
    const track=clip.tracks.find(t=>t.name===bone.name+'.quaternion');
    if(!track||track.times.length<3)throw Error('Missing Blender phalanx rotation '+bone.name);
    const sampler=track.createInterpolant(new Float32Array(4)),first=track.times[0],last=track.times[track.times.length-1];
    const sample=t=>new T.Quaternion().fromArray(sampler.evaluate(t)).normalize();
    poses.push({bone,grip:sample(first),release:sample((first+last)/2),paddle:sample(last)});
  }
  if(poses.length!==15)throw Error('Incomplete Blender finger chain');
  return poses;
}
function rootPoint(root,bone,out=v()){
  bone.updateWorldMatrix(true,false);return out.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(m().copy(root.matrixWorld).invert());
}
function bonePoint(root,bone,p,out=v()){
  bone.updateWorldMatrix(true,false);return out.copy(p).applyMatrix4(bone.matrixWorld).applyMatrix4(m().copy(root.matrixWorld).invert());
}
function bindMatrix(mesh,bone){
  const i=mesh.skeleton.bones.indexOf(bone);
  if(i<0)throw Error('Invalid Blender skin joint '+bone.name);
  return m().copy(mesh.skeleton.boneInverses[i]).invert();
}
function armParts(gltf,life,vehicle){
  const side=life<0?'L':'R',root=gltf.scene.getObjectByName('ND_'+side+'_Root');
  if(!root)throw Error('Missing Blender driver root '+side);
  const bones=new Map(),skin=[];
  root.traverse(o=>{if(o.isBone)bones.set(o.name,o);if(o.isSkinnedMesh)skin.push(o);});
  const hand=skin.find(o=>o.name==='ND_'+side+'_Hand'),sleeve=skin.find(o=>o.name==='ND_'+side+'_Sleeve');
  if(!hand||!sleeve||!hand.geometry.attributes.skinIndex||!hand.geometry.attributes.skinWeight||bones.size<20)throw Error('Invalid Blender hand/sleeve skeleton '+side);
  const upper=bones.get(side+'_upper'),forearm=bones.get(side+'_forearm'),middle=[1,2,3].map(i=>bones.get(side+'_middle'+i));
  if(!upper||!forearm||middle.some(x=>!x))throw Error('Missing deform arm joints '+side);
  const meta=root.userData,toVector=k=>{const a=meta[k];if(!Array.isArray(a)||a.length!==3||!a.every(Number.isFinite))throw Error('Missing Blender landmark '+k);return v().fromArray(a);};
  const wrist=toVector('wrist'),heel=toVector('heel'),cuff=toVector('cuff'),shoulder=toVector('shoulder'),elbow=toVector('elbow'),tip=toVector('middleTip');
  // Bone inverse bind matrices are from the true native Armature rest
  // state, not the current animated pose. Fit the sleeve to solved joints
  // by rotation only; no scale or keyframed translation on finger bones.
  const bu=bindMatrix(sleeve,upper),bf=bindMatrix(sleeve,forearm);
  const tipLocal=tip.clone().applyMatrix4(m().copy(bindMatrix(hand,middle[2])).invert());
  const points=middle.map(b=>v().setFromMatrixPosition(bindMatrix(hand,b)));points.push(tip.clone());
  const lens=points.slice(0,3).map((p,i)=>p.distanceTo(points[i+1]));
  for(const sk of skin){
    sk.frustumCulled=false;sk.castShadow=false;
    if(sk.material){
      // Preserve the photographed skin and authored twill in the native GLB.
      // Cloth is a diffuse dielectric rather than varnished plastic: use a
      // separate reflection budget and enough normal relief for grazing lamps
      // to resolve its weave, while leaving direct illumination and dye intact.
      const mat=sk.material,isCloth=sk===sleeve;
      mat.metalness=0;mat.roughness=isCloth?.96:.86;
      mat.envMapIntensity=isCloth?.085:.14;
      // A neutral scan tint retains the photographed skin grain/hue but avoids
      // over-bright wax-like palms in cold cabin lighting.
      if(!isCloth)mat.color.setRGB(.78,.78,.78);
      if(mat.isMeshPhysicalMaterial)mat.specularIntensity=isCloth?.35:.50;
      if(mat.normalMap){
        const strength=isCloth?1.12:.94;
        mat.normalScale.set(Math.sign(mat.normalScale.x||1)*strength,Math.sign(mat.normalScale.y||1)*strength);
      }
      // Filter the existing UVs obliquely without extra textures or draw calls.
      for(const map of [mat.map,mat.normalMap])if(map&&map.anisotropy<4){map.anisotropy=4;map.needsUpdate=true;}
    }
  }
  root.matrixAutoUpdate=false;
  return {side:life,label:side,model:root,mesh:hand,cloth:sleeve,bones,upper,forearm,middle,lens,tipLocal,
    pose:library(gltf,side,vehicle,bones),restUpperQ:q().setFromRotationMatrix(bu),restForeQ:q().setFromRotationMatrix(bf),
    restUpperDir:elbow.clone().sub(shoulder).normalize(),restForeDir:cuff.clone().sub(elbow).normalize(),
    upperLength:shoulder.distanceTo(elbow),foreLength:elbow.distanceTo(cuff),
    wm:wrist,hm:heel,cm:cuff,radial:v(),tangent:v(),gripRadial:v(),gripTangent:v(),rimAxis:v(),gripAxis:v(),
    base:v(),rim:v(),shoulder:v(),elbow:v(),wrist:v(),heel:v(),cuff:v(),pole:v(),direction:v(),state:null,paddle:null};
}
function orientArmBone(a,bone,head,tail,restDir,restQ){
  const dir=tail.clone().sub(head).normalize();
  const orient=q().setFromUnitVectors(restDir,dir).multiply(restQ);
  const local=m().compose(head,orient,v(1,1,1));
  bone.parent.updateWorldMatrix(true,false);
  const desired=m().copy(a.model.matrixWorld).multiply(local);
  const parentInv=m().copy(bone.parent.matrixWorld).invert();
  parentInv.multiply(desired).decompose(bone.position,bone.quaternion,bone.scale);
  bone.scale.setScalar(1);
  bone.updateMatrixWorld(true);
}
function paddleWorld(frame,contact,angle,out=v()){
  const c=Math.cos(angle),s=Math.sin(angle);
  return out.copy(frame.center).addScaledVector(frame.right,contact.x*c-contact.y*s)
    .addScaledVector(frame.up,contact.x*s+contact.y*c).addScaledVector(frame.axis,contact.z+.0005);
}
// A constrained three-bone IK correction starts from the actual authored
// paddle pose. It only operates inside reach, preserves every phalange
// length, and never modifies a skin buffer. This is an actual reach to the
// moving lever face (right/upshift, left/downshift), not a canned wave.
function refinePaddle(a,target,amount){
  const root=a.model,b=a.middle,lens=a.lens,head=b.map(bone=>rootPoint(root,bone)),tip=bonePoint(root,b[2],a.tipLocal);
  head.push(tip);const origin=head[0].clone(),reach=lens.reduce((s,x)=>s+x,0),dist=origin.distanceTo(target);
  if(dist>reach+.004)return {reachable:false,error:tip.distanceTo(target)*1000};
  const goal=tip.clone().lerp(target,amount),p=head.map(x=>x.clone());
  for(let k=0;k<14;k++){
    p[3].copy(goal);for(let i=2;i>=0;i--)p[i].sub(p[i+1]).normalize().multiplyScalar(lens[i]).add(p[i+1]);
    p[0].copy(origin);for(let i=0;i<3;i++)p[i+1].sub(p[i]).normalize().multiplyScalar(lens[i]).add(p[i]);
  }
  for(let i=0;i<3;i++){
    const bone=b[i],a0=rootPoint(root,bone),tail=i<2?rootPoint(root,b[i+1]):bonePoint(root,bone,a.tipLocal);
    const delta=q().setFromUnitVectors(tail.sub(a0).normalize(),p[i+1].clone().sub(p[i]).normalize());
    const invRoot=m().copy(root.matrixWorld).invert();
    bone.updateWorldMatrix(true,false);bone.parent.updateWorldMatrix(true,false);
    const localBoneQ=q().setFromRotationMatrix(m().copy(invRoot).multiply(bone.matrixWorld));
    const localParentQ=q().setFromRotationMatrix(m().copy(invRoot).multiply(bone.parent.matrixWorld));
    bone.quaternion.copy(localParentQ.invert().multiply(delta).multiply(localBoneQ)).normalize();
    bone.updateMatrixWorld(true);
  }
  return {reachable:true,error:bonePoint(root,b[2],a.tipLocal).distanceTo(target)*1000};
}

export function createSkeletalArmsRig(body,frame,gltf){
  const model=new T.Group();model.name='Blender driver / two signed skin rigs';
  const vehicle=frame.radius>.175?'m5':'m2',arms=[armParts(gltf,-1,vehicle),armParts(gltf,1,vehicle)];
  for(const a of arms)model.add(a.model);body.add(model);
  const motion=new SteeringHands(frame.lock,true),paddleAmount=[0,0],paddleContacts=[null,null];
  const sourceMaterials=arms.map(a=>a.mesh.material);let gloveFinish=null,gloves=false;
  function setGloves(enabled=false){
    enabled=enabled===true;if(gloves===enabled)return;gloves=enabled;
    if(gloves&&!gloveFinish)gloveFinish=createDrivingGloveFinish(sourceMaterials[0]);
    arms.forEach((a,i)=>a.mesh.material=gloves?gloveFinish.material:sourceMaterials[i]);
  }
  const inv=m(),S=v(),E=v(),C=v(),tmp=v();let relaxedRoad=0,roadEffort=0;
  function updatePaddles(left,right,contacts){
    paddleAmount[0]=clamp(Number.isFinite(left)?left:0,0,1);paddleAmount[1]=clamp(Number.isFinite(right)?right:0,0,1);
    paddleContacts[0]=contacts?.left??null;paddleContacts[1]=contacts?.right??null;
  }
  function update(angle,dt,s,arcade=false){
    const priorWheel=motion.previous,h=clamp(Number.isFinite(dt)?dt:0,0,.125);
    const hands=motion.step(angle,dt,s,arcade);
    relaxedRoad+=((arcade==='road'?1:0)-relaxedRoad)*(-Math.expm1(-12*h));
    // These are actual evaluated Blender timing curves. Sample the force
    // envelope from the signed PRESENTATION velocity, not from a key or
    // physical caster torque. Both shoulder roots participate in the push;
    // the guide remains exactly on the native BMW leather.
    if(h>0){
      const velocity=(motion.previous-priorWheel)/h;
      const targetEffort=arcade==='road'?Math.sign(velocity)*sampleDriverMotion('steerEffort',Math.abs(velocity)/6.4):0;
      roadEffort+=(targetEffort-roadEffort)*(-Math.expm1(-18*h));
      if(Math.abs(roadEffort)<.0001&&Math.abs(targetEffort)<.0001)roadEffort=0;
    }
    for(let i=0;i<2;i++){
      const a=arms[i],state=hands[i],raw=paddleAmount[i],contact=paddleContacts[i];a.state=state;
      let theta=state.angle;
      const amount=contact&&state.phase!=='regrip'?raw:0;
      if(amount>.001){
        // Slide a short distance on the leather toward the actual paddle
        // during the pulse, not a long forced arm teleport. Opposite
        // closed guide remains in contact. Angles crossing ±π use the
        // shortest arc.
        const aim=Math.atan2(contact.y,contact.x)+motion.previous;
        const gap=Math.atan2(Math.sin(aim-theta),Math.cos(aim-theta));
        theta+=clamp(gap,-.24,.24)*amount;
        const other=hands[1-i].angle;theta=a.side<0?Math.max(theta,other+HAND_SEPARATION):Math.min(theta,other-HAND_SEPARATION);
      }
      a.visualAngle=theta;
      radialAt(frame,theta,a.radial);tangentAt(frame,theta,a.tangent);
      const seat=theta-motion.previous,f=frame.leather;
      const slope=f?(-f.cos*Math.sin(seat)+f.sin*Math.cos(seat))/frame.radius:0;
      a.rimAxis.copy(frame.axis).addScaledVector(a.tangent,-slope).normalize();a.tangent.addScaledVector(frame.axis,slope).normalize();
      a.rim.copy(frame.center).addScaledVector(a.radial,frame.radius).addScaledVector(frame.axis,depthAt(frame,seat));
      a.base.copy(a.rim).addScaledVector(a.radial,state.lift*.78).addScaledVector(a.rimAxis,state.lift*.93);
      // A high guide palm should roll gently around the leather so the
      // elbow can hang below the shoulder, rather than forcing the entire
      // upper arm to follow the old raised wrist axis. This rotates around
      // the actual torus contact, not a detached hand or a scaled skeleton.
      const upperRoad=relaxedRoad*smooth(((theta-state.driveSeat)*a.side-.28)/.75);
      a.effectiveRoll=state.roll-.32*upperRoad;
      a.effectiveLead=state.lead-.14*upperRoad;
      const cs=Math.cos(a.effectiveRoll),sn=Math.sin(a.effectiveRoll);
      a.gripRadial.copy(a.radial).multiplyScalar(cs).addScaledVector(a.rimAxis,-sn);
      a.gripAxis.copy(a.rimAxis).multiplyScalar(cs).addScaledVector(a.radial,sn);
      // Both sides use a positive determinant root. The left scan/bones
      // were already reflected in Blender; never negative-scale a skin.
      const lead=a.effectiveLead*a.side,cl=Math.cos(lead),sl=Math.sin(lead);
      a.gripTangent.copy(a.tangent).multiplyScalar(cl).addScaledVector(a.gripAxis,sl);a.gripAxis.multiplyScalar(cl).addScaledVector(a.tangent,-sl);
      a.model.matrix.makeBasis(a.gripRadial,a.gripTangent,a.gripAxis).setPosition(a.base);
      a.model.matrixWorldNeedsUpdate=true;a.model.updateWorldMatrix(true,true);
      for(const p of a.pose){
        p.bone.quaternion.copy(p.grip).slerp(p.release,state.open);
        if(amount&&p.bone.name.includes('middle'))p.bone.quaternion.slerp(p.paddle,amount);
      }
      a.model.updateWorldMatrix(true,true);
      a.wrist.copy(a.wm).applyMatrix4(a.model.matrix);a.heel.copy(a.hm).applyMatrix4(a.model.matrix);a.cuff.copy(a.cm).applyMatrix4(a.model.matrix);
      // The shoulder protracts slightly at a long crossover, just as a
      // seated driver reaches across the rim; no change at neutral.
      const extension=clamp(Math.abs(theta-state.neutral)/1.30,0,1);
      const reachBlend=extension*extension*(3-2*extension);
      a.shoulder.copy(frame.center);a.shoulder.x+=a.side*(.198+.007*reachBlend)+clamp(-(s?.ay||0)*.0012,-.008,.008);
      // A small whole-girdle weight shift plus alternate shoulder
      // protraction is the visible bracing action; it never raises the
      // corrected road elbow back into the windshield or moves the palms.
      const push=roadEffort*a.side;
      a.shoulder.x-=.008*roadEffort;
      a.shoulder.y+=.060-.020*relaxedRoad-.004*Math.abs(roadEffort);
      a.shoulder.z+=.505-(.020-.017*relaxedRoad)*reachBlend+.004*relaxedRoad-.016*Math.max(0,push)+.005*Math.max(0,-push)+clamp((s?.ax||0)*.001,-.008,.008);
      a.direction.subVectors(a.wrist,a.heel).normalize();
      // Choose the physical elbow point closest to the source wrist axis,
      // balanced with a downwards elbow pole. This is the Blender rest
      // alignment, so the wrist neither kinks sideways nor draws both
      // elbows into the central hub when regripping across the wheel.
      const ax=a.cuff.clone().sub(a.shoulder).normalize();
      const down=v(a.side*(.45-.07*relaxedRoad),-1,0);down.addScaledVector(ax,-down.dot(ax)).normalize();
      const guide=a.cuff.clone().addScaledVector(a.direction,a.foreLength).sub(a.shoulder);
      guide.addScaledVector(ax,-guide.dot(ax)).normalize();
      // The neutral pose keeps its authored down/guide blend. When a
      // seated hand reaches the lower or crossover sector, rotate the
      // elbow around the shoulder/cuff IK circle toward the wrist axis;
      // the same fixed arm lengths and leather seat are retained.
      const excursion=clamp(Math.abs(theta-state.neutral)/(vehicle==='m2'?1.17:1.07),0,1);
      const authoredWeight=clamp(.32+(vehicle==='m2'?.31:.36)*excursion*excursion*(3-2*excursion)+.03*state.open,.32,.71);
      // Outside road motion retain the full-lock transfer pole. On a road
      // crossover deliberately drop the elbow rather than chasing the angle
      // of the driver's raised wrist, which previously put elbows above shoulders.
      const weight=T.MathUtils.lerp(authoredWeight,.035,upperRoad);
      a.pole.copy(down).lerp(guide,weight).normalize();
      solveElbow(a.shoulder,a.cuff,a.pole,a.upperLength,a.foreLength,a.elbow);
      inv.copy(a.model.matrix).invert();S.copy(a.shoulder).applyMatrix4(inv);E.copy(a.elbow).applyMatrix4(inv);C.copy(a.cuff).applyMatrix4(inv);
      orientArmBone(a,a.upper,S,E,a.restUpperDir,a.restUpperQ);
      orientArmBone(a,a.forearm,E,C,a.restForeDir,a.restForeQ);
      a.paddle={amount:raw,reachable:false,error:null};
      if(amount>.001){
        const target=paddleWorld(frame,contact,motion.previous).applyMatrix4(inv);
        const info=refinePaddle(a,target,amount);
        a.paddle={amount:raw,reachable:info.reachable,error:info.error,target:target.toArray()};
      }
    }
  }
  const rig={pivot:model,model,arms,frame,source:'skeletal',updatePaddles,update,setGloves,get gloves(){return gloves;},
    paddleDiagnostics(){return {left:arms[0].paddle,right:arms[1].paddle};},
    readout(){return {wheelAngle:motion.previous,parked:motion.parked,regrips:motion.regrips,radius:frame.radius,tube:frame.tube,center:frame.center.toArray(),axis:frame.axis.toArray(),
      source:'skeletal',steeringEffort:roadEffort,hands:arms.map(a=>({name:a.label==='L'?'Left':'Right',side:a.side,angle:a.visualAngle,phase:a.state.phase,lift:a.state.lift,open:a.state.open,roll:a.effectiveRoll,lead:a.effectiveLead,
        palm:a.base.toArray(),rim:a.rim.toArray(),heel:a.heel.toArray(),wrist:a.wrist.toArray(),elbow:a.elbow.toArray(),shoulder:a.shoulder.toArray(),rimDistance:rimDistance(frame,a.base,motion.previous),
        wristBendDeg:T.MathUtils.radToDeg(a.direction.angleTo(tmp.subVectors(a.elbow,a.wrist).normalize())),targetError:a.paddle?.error??0}))};},
    reset(){motion.reset();relaxedRoad=roadEffort=0;updatePaddles(0,0,null);update(0,0);},dispose(){setGloves(false);gloveFinish?.dispose();gloveFinish=null;}};
  rig.reset();return rig;
}
