// Portable planar reflection pass for Three r188 WebGPURenderer (WebGPU or WebGL2).
// Bind only a mirror's glass mesh, not its housing. No game state, browser globals,
// onBeforeRender hooks, singleton renderer, external files or second animation loop.
import * as T from 'three';
import {positionLocal, texture, uniform, vec2, vec3, vec4} from 'three/tsl';

const V=()=>new T.Vector3(), M=()=>new T.Matrix4();
const PRESET={
  balanced:{width:160,hz:12,total:24},
  high:{width:240,hz:18,total:45}
};
const EPS=1e-8,MAX_STILL_AGE=240,POSE_EPS=.012;
export const MIRROR_ADJUSTMENT_LIMIT=8;

// The adjustment is a real angular tilt of the reflector about housing axes.
// Do not rotate a direction in a non-uniformly scaled mesh's local coordinates:
// that changes the physical degrees. Convert through the normal matrix instead.
function opticalFrame(mesh,localNormal,localUp=null){
  const world=mesh.matrixWorld,normalMatrix=new T.Matrix3().getNormalMatrix(world);
  const normal=localNormal.clone().applyMatrix3(normalMatrix).normalize();
  const up=localUp?localUp.clone().transformDirection(world):V().set(0,1,0).transformDirection(mesh.parent?.matrixWorld??world);
  up.addScaledVector(normal,-up.dot(normal));
  if(up.lengthSq()<EPS){up.set(1,0,0);if(Math.abs(up.dot(normal))>.99)up.set(0,0,1);up.addScaledVector(normal,-up.dot(normal));}
  up.normalize();
  return {normal,up,right:V().crossVectors(up,normal).normalize(),normalMatrix};
}
function rotateOpticalNormal(s,yaw,pitch){
  const {mesh}=s;mesh.updateWorldMatrix(true,false);
  const {normal,up,right,normalMatrix}=opticalFrame(mesh,s.baseNormal,s.opticalUp);
  return normal.applyAxisAngle(right,T.MathUtils.degToRad(pitch))
    .applyAxisAngle(up,T.MathUtils.degToRad(yaw))
    .applyMatrix3(normalMatrix.invert()).normalize();
}
// Exact homogeneous reject: if every aperture vertex is outside one clip
// plane, no triangle can touch the raster. Unlike a loose bounding sphere,
// this handles a thin lens beside (or behind) the edge of the windshield.
export function projectedMirrorAperture(pts,matrix,depthZeroToOne,width,height,result={},clip=new T.Vector4()){
  let mask=63,minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,near=false;
  for(const p of pts){
    clip.set(p.x,p.y,p.z,1).applyMatrix4(matrix);
    const {x,y,z,w}=clip;if(!Number.isFinite(x+y+z+w))return null;
    mask&=(x< -w?1:0)|(x>w?2:0)|(y< -w?4:0)|(y>w?8:0)|(z<(depthZeroToOne?0:-w)?16:0)|(z>w?32:0);
    if(w<=EPS){near=true;continue;}
    const u=x/w,v=y/w;minX=Math.min(minX,u);minY=Math.min(minY,v);maxX=Math.max(maxX,u);maxY=Math.max(maxY,v);
  }
  if(mask!==0)return null;
  // If the aperture crosses the optical plane keep the conservative bound.
  // The actual portal projection later rejects a view from its wrong side.
  if(near||!Number.isFinite(minX+minY+maxX+maxY))return Object.assign(result,{visible:true,width:Infinity,height:Infinity,area:Infinity});
  const w=Math.min(1,maxX)-Math.max(-1,minX),h=Math.min(1,maxY)-Math.max(-1,minY);
  if(!(w>0&&h>0))return null;
  return Object.assign(result,{visible:true,width:(maxX-minX)*width*.5,height:(maxY-minY)*height*.5,area:w*h*width*height*.25});
}
function unchangedPose(s,eye){
  if(!Number.isFinite(s.last)||s.captureEye.distanceToSquared(eye)>POSE_EPS*POSE_EPS)return false;
  const a=s.captureWorld.elements,b=s.mesh.matrixWorld.elements;
  const dr=(a[12]-b[12])**2+(a[13]-b[13])**2+(a[14]-b[14])**2;
  if(dr>POSE_EPS*POSE_EPS)return false;
  for(const i of [0,4,8]){
    const d=(a[i]-b[i])**2+(a[i+1]-b[i+1])**2+(a[i+2]-b[i+2])**2,scale=a[i]**2+a[i+1]**2+a[i+2]**2;
    if(d>Math.max(EPS,scale*.000003))return false;
  }
  return true;
}
function captureWidth(s,config){
  if(!Number.isFinite(s.projected.width+s.projected.height))return config.width;
  // Never reduce texel density below the glass's ACTUAL full projected size.
  // A 25% margin covers minor changes before the next capture, and buckets
  // avoid reallocating on every little head sway. The old preset remains cap.
  const desired=Math.min(config.width,Math.max(32,Math.ceil(Math.max(s.projected.width,s.projected.height*Math.max(1,s.aspect))*1.25/32)*32));
  const current=s.target?.width??0;
  return current<=config.width&&current>=desired&&desired>=current*.65?current:desired;
}

export function measureMirrorPlane(mesh){
  const g=mesh.geometry, p=g?.getAttribute('position'), ix=g?.index;
  if(!p||p.count<3)return null;
  const pts=Array.from({length:p.count},(_,i)=>V().fromBufferAttribute(p,i));
  const n=V(),c=V(),u=V(),v=V(),t=V();let weight=0;
  for(let i=0,end=ix?.count??p.count;i+2<end;i+=3){
    const a=pts[ix?ix.getX(i):i],b=pts[ix?ix.getX(i+1):i+1],k=pts[ix?ix.getX(i+2):i+2];
    u.subVectors(b,a).cross(v.subVectors(k,a));const w=u.length();if(w<=0)continue;
    n.add(u);c.addScaledVector(t.copy(a).add(b).add(k),w/3);weight+=w;
  }
  if(!(weight>EPS)||n.lengthSq()<EPS*EPS)return null;
  return {pts,center:c.multiplyScalar(1/weight),normal:n.normalize()};
}

class PortalCamera extends T.PerspectiveCamera{
  // Preserve the off-axis frustum when the renderer changes WebGL/WebGPU depth
  // conventions or uses reverse-Z. Ordinary updateProjectionMatrix is symmetric.
  updateProjectionMatrix(){
    if(!this.aperture){super.updateProjectionMatrix();return;}
    const b=this.aperture;
    this.projectionMatrix.makePerspective(b.l,b.r,b.t,b.b,this.near,this.far,this.coordinateSystem,this.reversedDepth);
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
  }
}

function surfaceState(item){
  const mesh=item?.isMesh?item:item?.mesh;
  if(!mesh?.isMesh||Array.isArray(mesh.material)||!mesh.material)return null;
  const shape=measureMirrorPlane(mesh);if(!shape)return null;
  if(item.normal?.isVector3&&item.normal.lengthSq()>EPS)shape.normal.copy(item.normal).normalize();
  // Native optical frame: from the real car at binding time, not the
  // driver's head or selected camera. Tilting never rotates the housing.
  mesh.updateWorldMatrix(true,false);
  const frame=opticalFrame(mesh,shape.normal,item.up?.isVector3?item.up:null);
  const opticalUp=frame.up.transformDirection(M().copy(mesh.matrixWorld).invert());
  return {mesh,baseNormal:shape.normal.clone(),opticalUp,yaw:0,pitch:0,centerRay:V(),id:item.isMesh?(mesh.name||String(mesh.id)):(item.id||mesh.name||String(mesh.id)),shape,oldMat:mesh.material,boundMat:null,target:null,
    // Night anti-glare coating. A consumer building clear/daytime optics can
    // set reflectance=.92 and scatter=0 on any surface descriptor.
    reflectance:T.MathUtils.clamp(item.reflectance??(item.id==='middle'?.43:.49),0,1),
    scatter:T.MathUtils.clamp(item.scatter??.0034,0,.025),spread:uniform(new T.Vector2()),
    map:uniform(M()),virtual:new PortalCamera(),convexity:T.MathUtils.clamp(item.convexity??0,0,.65),farDistance:Math.max(1,item.farDistance??Infinity),last:-Infinity,count:0,failed:false,visibleNow:false,urgent:false,projected:{},captureEye:V(),captureWorld:M(),stillSkips:0,skippedAt:-Infinity};
}

function allocation(s,w,h){
  if(!s.target){
    // Linear HDR (not sRGB screenshot bytes) so the main lens tonemaps only once.
    s.target=new T.RenderTarget(w,h,{type:T.HalfFloatType,colorSpace:T.LinearSRGBColorSpace,
      minFilter:T.LinearFilter,magFilter:T.LinearFilter,generateMipmaps:false,
      samples:0,depthBuffer:true,stencilBuffer:false});
    s.target.texture.name='Optics / '+s.id;
    const q=s.map.mul(vec4(positionLocal,1));
    // TSL render-target UVs use the upper-left origin on both backends;
    // TextureNode handles the actual GL Y flip for a framebuffer texture.
    let ndc=q.xy.div(q.w);
    if(s.convexity>0){
      // A convex side lens gathers a larger angular field. The RTT is widened
      // physically below; this curved remap then distributes it across the glass.
      // The centre lens remains unwarped and uses the original exact ray law.
      ndc=ndc.mul(vec2(1+s.convexity,1+s.convexity*.58));
      const r2=ndc.dot(ndc).mul(.5).clamp(0,1.08);
      ndc=ndc.mul(r2.mul(s.convexity*.22).add(1-s.convexity*.19));
    }
    const uv=vec2(ndc.x.mul(.5).add(.5),ndc.y.mul(-.5).add(.5)).clamp(.004,.996);
    const mat=new T.MeshBasicNodeMaterial();mat.name='Optics / '+s.id;
    // The silver-backed return stays sharp. A weak front-surface scatter
    // uses the same capture. Weights conserve energy and never lift black.
    const src=texture(s.target.texture,uv);
    let echo=src.rgb;
    if(s.scatter>0){
      const d=s.spread,d2=d.mul(vec2(1,-1));
      echo=echo.mul(.84).add(src.sample(uv.add(d)).rgb.add(src.sample(uv.sub(d)).rgb)
        .add(src.sample(uv.add(d2)).rgb).add(src.sample(uv.sub(d2)).rgb).mul(.04));
    }
    mat.colorNode=echo.mul(vec3(.986,.997,1)).mul(s.reflectance);mat.fog=false;
    mat.side=s.oldMat.side;s.boundMat=mat;
  }else if(s.target.width!==w||s.target.height!==h)s.target.setSize(w,h);
  s.spread.value.set(s.scatter,s.scatter*w/h*.76);
}

function release(s){
  if(s.mesh.material===s.boundMat)s.mesh.material=s.oldMat;
  s.boundMat?.dispose();s.target?.dispose();s.boundMat=null;s.target=null;
  s.last=s.skippedAt=-Infinity;s.failed=false;s.visibleNow=s.urgent=false;
}

export function createPlanarMirrors({surfaces=[],exclude=[],reflectionMaterial=null}={}){
  function drawReflection(object,scene,camera,geometry,material,group,lights,clip,pass){
    activeRenderer.renderObject(object,scene,camera,geometry,reflectionMaterial(material),group,lights,clip,pass);
  }
  const entries=surfaces.map(surfaceState).filter(Boolean);
  const hidden=[...new Set([...entries.map(s=>s.mesh),...exclude.filter(x=>x?.isObject3D)])];
  const oldVisible=new Array(hidden.length);
  const eye=V(),C=V(),N=V(),up=V(),point=V(),right=V(),negN=V(),localEye=V();
  const axis=new T.Matrix3(),basis=M(),viewModel=M(),H=M(),capture=M(),frustum=new T.Frustum();
  const mainVP=M(),apertureVP=M(),clip=new T.Vector4(),tmp=M(),q=new T.Quaternion(),viewport=new T.Vector4(),scissor=new T.Vector4(),outputSize=new T.Vector2();
  let activeRenderer,disposed=false,busy=false,nextPass=-Infinity,previousNow=-Infinity,meanFrame=1000/60,passCount=0,cursor=0,offscreenSkips=0,stillSkips=0,urgentPasses=0,phantomSlots=0,reflectionDraws=0,reflectionTriangles=0;

  // Mirror of the actual eye in the optical plane. The view looks down the plane
  // normal and has an asymmetric frustum exactly enclosing the aperture; this
  // is equivalent to reflecting the eye ray at every point instead of mounting
  // an ordinary backwards-facing camera. No near-plane car geometry leaks.
  function project(s,camera,renderer){
    const {mesh,shape,virtual:vc}=s,world=mesh.matrixWorld;
    C.copy(shape.center).applyMatrix4(world);
    N.copy(shape.normal).applyMatrix3(axis.getNormalMatrix(world)).normalize();
    const d=point.subVectors(eye,C).dot(N);
    if(!(d>.015))return false;
    vc.position.copy(eye).addScaledVector(N,-2*d);
    camera.getWorldQuaternion(q);up.set(0,1,0).applyQuaternion(q);
    right.crossVectors(N,up);
    if(right.lengthSq()<EPS){up.set(1,0,0);if(Math.abs(up.dot(N))>.99)up.set(0,0,1);right.crossVectors(N,up);}
    right.normalize();up.crossVectors(right,N).normalize();
    vc.quaternion.setFromRotationMatrix(basis.makeBasis(right,up,negN.copy(N).negate()));
    vc.updateMatrixWorld(true);vc.layers.mask=camera.layers.mask;
    // Project the physical frame from the real eye onto its optical plane.
    // For ordinary flat mirrors this matrix is the identity on the surface.
    // It also handles a tilted adjustable glass inside a fixed aperture.
    localEye.copy(eye).applyMatrix4(tmp.copy(world).invert());
    const n=shape.normal,k=-n.dot(shape.center),dl=n.dot(localEye)+k;
    const {x,y,z}=localEye;
    H.set(dl-x*n.x,-x*n.y,-x*n.z,-x*k,
          -y*n.x,dl-y*n.y,-y*n.z,-y*k,
          -z*n.x,-z*n.y,dl-z*n.z,-z*k,
          -n.x,-n.y,-n.z,dl-k);
    viewModel.multiplyMatrices(vc.matrixWorldInverse,world).multiply(H);
    let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
    for(const v of shape.pts){
      point.copy(v).applyMatrix4(viewModel);
      if(!Number.isFinite(point.x)||!(point.z<-.001))return false;
      const ix=point.x/-point.z,iy=point.y/-point.z;
      l=Math.min(l,ix);r=Math.max(r,ix);b=Math.min(b,iy);t=Math.max(t,iy);
    }
    if(!(r-l>EPS&&t-b>EPS))return false;
    s.aspect=(r-l)/(t-b);
    const dx=(r-l)*(.015+s.convexity*.5),dy=(t-b)*(.015+s.convexity*.29);
    vc.near=Math.max(.01,d-.002);vc.far=Math.max(vc.near+.25,Math.min(camera.far,s.farDistance));
    vc.coordinateSystem=renderer.coordinateSystem??camera.coordinateSystem;
    vc.aperture={l:(l-dx)*vc.near,r:(r+dx)*vc.near,t:(t+dy)*vc.near,b:(b-dy)*vc.near};
    vc.updateProjectionMatrix();capture.multiplyMatrices(vc.projectionMatrix,viewModel);
    // Measured centre ray, not a crop/shift offset; used only for optics QA.
    s.centerRay.subVectors(C,eye).normalize().reflect(N);
    return true;
  }

  function draw(s,renderer,scene,now,config){
    const {mesh,virtual:vc}=s;
    const width=captureWidth(s,config),height=Math.min(width,Math.max(32,Math.round(width/Math.max(1,s.aspect)/8)*8));
    allocation(s,width,height);
    const oldTarget=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),mip=renderer.getActiveMipmapLevel();
    const mrt=renderer.getMRT(),scissorTest=renderer.getScissorTest();
    renderer.getViewport(viewport);renderer.getScissor(scissor);
    const auto=renderer.autoClear,autoColor=renderer.autoClearColor,autoDepth=renderer.autoClearDepth;
    const shadowUpdate=renderer.shadowMap?.autoUpdate,shadowDirty=renderer.shadowMap?.needsUpdate;
    const simple=reflectionMaterial&&renderer.setRenderObjectFunction&&!renderer.getRenderObjectFunction?.();
    for(let i=0;i<hidden.length;i++)oldVisible[i]=hidden[i].visible;
    try{
      for(const o of hidden)o.visible=false;
      renderer.autoClear=renderer.autoClearColor=renderer.autoClearDepth=true;
      if(renderer.shadowMap){renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=false;}
      renderer.setMRT(null);renderer.setScissorTest(false);
      // Three.RenderTarget owns its physical-pixel viewport/scissor; never resize canvas/DPR.
      const calls=renderer.info?.render?.drawCalls??0,triangles=renderer.info?.render?.triangles??0;
      if(simple)renderer.setRenderObjectFunction(drawReflection);
      renderer.setRenderTarget(s.target);renderer.render(scene,vc);
      reflectionDraws+=Math.max(0,(renderer.info?.render?.drawCalls??calls)-calls);
      reflectionTriangles+=Math.max(0,(renderer.info?.render?.triangles??triangles)-triangles);
    }finally{
      if(simple)renderer.setRenderObjectFunction(null);
      renderer.setRenderTarget(oldTarget,face,mip);renderer.setMRT(mrt);
      renderer.setViewport(viewport);renderer.setScissor(scissor);renderer.setScissorTest(scissorTest);
      renderer.autoClear=auto;renderer.autoClearColor=autoColor;renderer.autoClearDepth=autoDepth;
      if(renderer.shadowMap){renderer.shadowMap.autoUpdate=shadowUpdate;renderer.shadowMap.needsUpdate=shadowDirty;}
      for(let i=0;i<hidden.length;i++)hidden[i].visible=oldVisible[i];
    }
    // A cached image remains attached to its own lens as the vehicle advances;
    // a stale world-space projector would slide the image off the glass.
    s.map.value.copy(capture);mesh.material=s.boundMat;s.last=s.skippedAt=now;s.captureEye.copy(eye);s.captureWorld.copy(mesh.matrixWorld);s.count++;passCount++;
  }

  return {
    setAdjustment(id,yaw=0,pitch=0){
      const s=entries.find(x=>x.id===id);if(!s||disposed||!Number.isFinite(yaw)||!Number.isFinite(pitch))return false;
      yaw=T.MathUtils.clamp(yaw,-MIRROR_ADJUSTMENT_LIMIT,MIRROR_ADJUSTMENT_LIMIT);pitch=T.MathUtils.clamp(pitch,-MIRROR_ADJUSTMENT_LIMIT,MIRROR_ADJUSTMENT_LIMIT);
      if(s.yaw===yaw&&s.pitch===pitch)return true;
      s.yaw=yaw;s.pitch=pitch;
      // Physical rotation on measured housing axes, including any authored
      // scale/rotation. Returning to zero is byte-exact on the base plane.
      s.shape.normal.copy(yaw===0&&pitch===0?s.baseNormal:rotateOpticalNormal(s,yaw,pitch));
      s.last=s.skippedAt=-Infinity;s.urgent=s.visibleNow;
      if(s.boundMat&&s.mesh.material===s.boundMat)s.mesh.material=s.oldMat;
      return true;
    },
    update({renderer,scene,camera,now,quality='balanced',external=false,enabled=true,dynamic=true}){
      if(disposed||busy||!entries.length)return false;
      if(renderer!==activeRenderer){for(const s of entries)release(s);activeRenderer=renderer;nextPass=previousNow=-Infinity;meanFrame=1000/60;}
      const config=PRESET[quality];
      const stale=s=>{if(s.boundMat&&s.mesh.material===s.boundMat)s.mesh.material=s.oldMat;s.last=s.skippedAt=-Infinity;s.visibleNow=s.urgent=false;};
      if(!renderer||!scene||!camera?.isPerspectiveCamera||!config||external||!enabled){
        for(const s of entries)stale(s);
        nextPass=previousNow=-Infinity;meanFrame=1000/60;return false;
      }
      if(!Number.isFinite(now))return false;
      const frame=now-previousNow;
      if(frame<0||frame>250){
        nextPass=-Infinity;meanFrame=1000/60;
        if(Number.isFinite(previousNow))for(const s of entries)stale(s);
      }else if(frame>0){meanFrame+=(frame-meanFrame)*.12;}
      previousNow=now;
      const period=(1000/config.total)*Math.max(1,Math.min(3,(meanFrame-15)/17));
      camera.updateWorldMatrix(true,false);eye.setFromMatrixPosition(camera.matrixWorld);
      mainVP.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(mainVP,camera.coordinateSystem,camera.reversedDepth);
      if(renderer.getDrawingBufferSize)renderer.getDrawingBufferSize(outputSize);
      else outputSize.set(renderer.domElement?.width??Infinity,renderer.domElement?.height??Infinity);
      const zeroToOne=camera.coordinateSystem===T.WebGPUCoordinateSystem||camera.reversedDepth;
      let urgent=null,normal=null;
      // Classify ALWAYS, even before a capture slot. A lens entering the
      // real aperture should never display an image from before a head turn.
      busy=true;
      try{
        for(let off=0;off<entries.length;off++){
          const i=(cursor+off)%entries.length,s=entries[i],was=s.visibleNow;
          let parent=s.mesh.parent;while(parent?.visible)parent=parent.parent;
          s.mesh.updateWorldMatrix(true,false);
          C.copy(s.shape.center).applyMatrix4(s.mesh.matrixWorld);
          N.copy(s.shape.normal).applyMatrix3(axis.getNormalMatrix(s.mesh.matrixWorld)).normalize();
          const front=point.subVectors(eye,C).dot(N)>.015;
          const coarse=!s.failed&&s.mesh.visible&&!parent&&front&&s.mesh.layers.test(camera.layers)&&frustum.intersectsObject(s.mesh);
          const visible=coarse&&projectedMirrorAperture(s.shape.pts,apertureVP.multiplyMatrices(mainVP,s.mesh.matrixWorld),zeroToOne,outputSize.x,outputSize.y,s.projected,clip);
          if(!visible){
            if(was&&s.boundMat&&s.mesh.material===s.boundMat)s.mesh.material=s.oldMat;
            s.visibleNow=false;s.urgent=false;offscreenSkips++;
            // A sphere-only false positive previously consumed a capture
            // slot. Reclaim that actual GPU traversal, rather than spending
            // the freed slot on an unrequested higher refresh of other lenses.
            // Already culled ordinary lenses consume no slot at all.
            if(coarse&&!normal&&now-Math.max(s.last,s.skippedAt)+.6>=1000/config.hz)normal={s,i,skip:true};
            continue;
          }
          s.visibleNow=true;
          const age=now-s.last,still=unchangedPose(s,eye);
          if(!was&&s.count>0){
            const fresh=still&&age<(dynamic?1000/config.hz:MAX_STILL_AGE)&&s.target;
            if(fresh){s.mesh.material=s.boundMat;s.urgent=false;}
            else {s.urgent=true;if(s.mesh.material===s.boundMat)s.mesh.material=s.oldMat;s.last=-Infinity;}
          }
          const due=now-s.last+.6>=1000/config.hz;
          // The caller can explicitly attest there are no moving reflected
          // subjects. Moving eyes/glass or a live traffic scene retain the
          // original cadence; a parked stable lens still refreshes lighting.
          if(due&&!s.urgent&&!dynamic&&still&&age<MAX_STILL_AGE&&s.target&&captureWidth(s,config)<=s.target.width){s.stillSkips++;stillSkips++;continue;}
          if(s.urgent&&!urgent)urgent={s,i};
          else if(due&&!normal)normal={s,i};
        }
        if(!urgent&&now+.6<nextPass)return false;
        const candidate=urgent??normal;
        if(!candidate)return false;
        const {s,i}=candidate;
        if(candidate.skip){
          // If the original optical frustum was invalid, the old controller
          // would also have skipped it: don't charge a phantom scene slot.
          if(project(s,camera,renderer)){
            s.skippedAt=now;phantomSlots++;
            nextPass=now-nextPass<period*.95&&now>=nextPass?nextPass+period:now+period;
          }
          cursor=(i+1)%entries.length;return false;
        }
        if(!project(s,camera,renderer)){
          // Back-facing/impossible aperture: do not bind stale reflected UVs.
          if(s.mesh.material===s.boundMat)s.mesh.material=s.oldMat;
          s.visibleNow=s.urgent=false;offscreenSkips++;cursor=(i+1)%entries.length;return false;
        }
        const immediate=s.urgent;
        try{draw(s,renderer,scene,now,config);}
        catch(e){
          release(s);s.failed=true; // optional effect must not take down the drive
          console.warn('[PlanarMirrors] Capture disabled for',s.id,e?.message??e);
        }
        s.urgent=false;if(immediate&&!s.failed)urgentPasses++;
        nextPass=now-nextPass<period*.95&&now>=nextPass?nextPass+period:now+period;
        cursor=(i+1)%entries.length;return !s.failed;
      }finally{busy=false;}
    },
    get diagnostics(){return {passes:passCount,offscreenSkips,stillSkips,urgentPasses,phantomSlots,reflectionDraws,reflectionTriangles,surfaces:entries.map(s=>({id:s.id,yaw:s.yaw,pitch:s.pitch,normal:s.shape.normal.toArray(),updates:s.count,
      live:!!s.boundMat&&s.mesh.material===s.boundMat,ray:s.boundMat&&s.mesh.material===s.boundMat?s.centerRay.toArray():null,visible:s.visibleNow,stillSkips:s.stillSkips,width:s.target?.width??0,height:s.target?.height??0,failed:s.failed}))};},
    dispose(){if(disposed)return;disposed=true;for(const s of entries)release(s);}
  };
}
