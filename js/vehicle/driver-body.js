import * as T from 'three';
import {expApproach,finite,frameTime,ramp} from './inertial-motion.js';

// Body metres measured against the supplied E60 and F87 interiors. The
// existing arm rigs solve their shoulders from the physical wheel, while
// this seated body keeps its pelvis on the authentic seat cushion.
const V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z),X=V(1,0,0),FORWARD=V(0,0,-1);
const clamp=T.MathUtils.clamp,sat=x=>clamp(finite(x),0,1),TAU=2*Math.PI;
const FIT={
  m5:{hip:[.405,-.075],floor:.134,upper:.393,lower:.347,dead:[-.649,.286,-.712],
    brake:{hinge:[-.432,.493,-.906],probe:[-.349,.287,-.708],angle:.235},
    gas:{hinge:[-.259,.145,-.650],probe:[-.259,.258,-.619],angle:-.27}},
  m2:{hip:[.548,.205],floor:.274,upper:.430,lower:.393,dead:[-.617,.401,-.624],
    brake:{hinge:[-.421,.591,-.744],probe:[-.370,.437,-.638],angle:.215},
    gas:{hinge:[-.279,.274,-.642],probe:[-.279,.396,-.612],angle:-.25}}
};
// First source triangle of an independently connected native part. M2
// IDs refer to its original, metre-normalized Interior_Geo atlas. The
// dead pedal, fixed accelerator pedestal and dashboard remain stationary.
export const M2_PEDAL_COMPONENTS=Object.freeze({brake:Object.freeze([12922,13009]),gas:Object.freeze([23747,23819,23829,23839,23849])});
const E60_PEDAL_COMPONENTS={brake:[99,1230],gas:[129]};
const expected={m5:{brake:72,gas:61},m2:{brake:183,gas:112}};

function compact(g,ids){
  const map=new Map(),vertices=[],indices=[];
  for(const id of ids){let to=map.get(id);if(to===undefined){to=vertices.length;map.set(id,to);vertices.push(id);}indices.push(to);}
  const out=new T.BufferGeometry();
  for(const [name,a] of Object.entries(g.attributes)){
    const values=new Float32Array(vertices.length*a.itemSize);
    for(let i=0;i<vertices.length;i++)for(let j=0;j<a.itemSize;j++)values[i*a.itemSize+j]=a.getComponent(vertices[i],j);
    out.setAttribute(name,new T.BufferAttribute(values,a.itemSize));
  }
  out.setIndex(indices);out.computeBoundingBox();out.computeBoundingSphere();return out;
}
function triangleComponents(g,mat){
  const p=g.attributes.position,idx=g.index,links=Int32Array.from({length:p.count},(_,i)=>i),byPoint=new Map(),temp=V();
  function find(i){while(links[i]!==i){links[i]=links[links[i]];i=links[i];}return i;}
  function union(i,j){links[find(i)]=find(j);}
  for(let i=0;i<p.count;i++){
    temp.fromBufferAttribute(p,i).applyMatrix4(mat);
    const key=temp.toArray().map(x=>Math.round(x/5e-5)).join(',');
    if(byPoint.has(key))union(i,byPoint.get(key));else byPoint.set(key,i);
  }
  for(let i=0;i<idx.count;i+=3){union(idx.getX(i),idx.getX(i+1));union(idx.getX(i),idx.getX(i+2));}
  const parts=new Map(),label=new Int32Array(idx.count/3);
  for(let i=0;i<idx.count;i+=3){const id=find(idx.getX(i));let c=parts.get(id);if(!c){c={first:i/3,indices:[]};parts.set(id,c);}label[i/3]=c.first;for(let j=0;j<3;j++)c.indices.push(idx.getX(i+j));}
  return {parts:[...parts.values()],label};
}
function closestPoint(geometry,probe){
  const pos=geometry.attributes.position,idx=geometry.index,tri=new T.Triangle(),a=V(),b=V(),c=V(),next=V(),out=V();let distance=Infinity;
  for(let i=0;i<idx.count;i+=3){
    tri.set(a.fromBufferAttribute(pos,idx.getX(i)),b.fromBufferAttribute(pos,idx.getX(i+1)),c.fromBufferAttribute(pos,idx.getX(i+2)));
    tri.closestPointToPoint(probe,next);const d=probe.distanceToSquared(next);if(d<distance){distance=d;out.copy(next);}
  }return out;
}
function pivotPedal(body,source,kind,config,geometry,owned){
  const joint=new T.Group();joint.name=`Driver ${kind} native pivot`;joint.position.fromArray(config.hinge);body.add(joint);
  const hinge=joint.position.clone(),contact=closestPoint(geometry,V(...config.probe));
  geometry.translate(-hinge.x,-hinge.y,-hinge.z);geometry.computeBoundingBox();geometry.computeBoundingSphere();
  let mesh=source;
  if(owned){mesh=new T.Mesh(geometry,source.material);mesh.name=`${source.name} / ${kind} native pedal`;mesh.renderOrder=source.renderOrder;mesh.castShadow=source.castShadow;mesh.receiveShadow=source.receiveShadow;}
  joint.add(mesh);
  return {joint,mesh,hinge,rest:contact,current:contact.clone(),amount:0,angle:config.angle,triangles:geometry.index.count/3,owned};
}
// M5 pedals live within a single material batch. Preserve its UVs, native
// normals, contact-bake data and every unrelated triangle; remove only the
// exact original components that are attached to the physical hinge.
export function bindDriverPedals(body,model,vehicle='m5'){
  const fit=FIT[vehicle],pedals={brake:null,gas:null};let sourceIndex=null,source=null;
  if(vehicle==='m5'){
    source=model.getObjectsByProperty('isMesh',true).find(o=>/cockpit_interior_metal__metal_0/i.test(o.name));
    if(source?.geometry?.index){
      body.updateWorldMatrix(true,true);const g=source.geometry,mat=body.matrixWorld.clone().invert().multiply(source.matrixWorld);
      const {parts,label}=triangleComponents(g,mat);const selected=new Set();
      for(const kind of ['brake','gas']){
        const ids=E60_PEDAL_COMPONENTS[kind],components=parts.filter(c=>ids.includes(c.first)),vertices=components.flatMap(c=>c.indices);
        if(components.length!==ids.length||vertices.length!==expected.m5[kind]*3)continue;
        const geometry=compact(g,vertices).applyMatrix4(mat);
        const b=new T.Box3().setFromBufferAttribute(geometry.attributes.position),check=V(...fit[kind].probe);
        if(b.distanceToPoint(check)>.11){geometry.dispose();continue;}
        pedals[kind]=pivotPedal(body,source,kind,fit[kind],geometry,true);for(const n of ids)selected.add(n);
      }
      if(selected.size){sourceIndex=g.index;const keep=[];for(let i=0;i<sourceIndex.count;i+=3)if(!selected.has(label[i/3]))for(let k=0;k<3;k++)keep.push(sourceIndex.getX(i+k));g.setIndex(keep);}
    }
  } else {
    // M2 adapter already separated exact connected parts from its material
    // batch, so no extra component pass runs over its 60k+ cabin triangles.
    for(const kind of ['brake','gas']){
      const mesh=body.getObjectByName(`M2 actual interior pedal ${kind}`);
      if(mesh?.geometry?.index?.count===expected.m2[kind]*3)pedals[kind]=pivotPedal(body,mesh,kind,fit[kind],mesh.geometry,false);
    }
  }
  function set(kind,value){const p=pedals[kind];if(!p)return;p.amount=sat(value);p.joint.rotation.x=p.angle*p.amount;p.current.copy(p.rest).sub(p.hinge).applyAxisAngle(X,p.joint.rotation.x).add(p.hinge);}
  function dispose(){
    for(const kind of ['brake','gas']){const p=pedals[kind];if(!p)continue;
      if(p.owned){p.mesh.geometry.dispose();}else{p.mesh.geometry.translate(p.hinge.x,p.hinge.y,p.hinge.z);p.mesh.geometry.computeBoundingBox();p.mesh.geometry.computeBoundingSphere();body.add(p.mesh);}
      p.joint.removeFromParent();
    }
    if(sourceIndex)source.geometry.setIndex(sourceIndex);
  }
  return {parts:pedals,set,dispose,contact(kind){return pedals[kind]?.current??V(...fit[kind].probe);}};
}

// Fine woven texture, not an exaggerated checkerboard. Both trousers and
// jacket share a tiny tile and use geometry colour for broad folded shading.
function fabricTexture(){
  const n=64,data=new Uint8Array(n*n*4);let seed=2026;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    seed=(Math.imul(seed,1664525)+1013904223)|0;
    const noise=(seed>>>24)/255-.5,warp=Math.sin(TAU*x/4+.14*Math.sin(TAU*y/n)),weft=Math.sin(TAU*y/4+.18*Math.sin(TAU*x/n));
    const h=clamp(Math.round(180+24*warp+19*weft+14*warp*weft+11*noise),0,255),i=4*(y*n+x);
    data[i]=data[i+1]=data[i+2]=h;data[i+3]=255;
  }
  const texture=new T.DataTexture(data,n,n,T.RGBAFormat);texture.name='Driver jacket and trousers fine woven relief';texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.magFilter=T.LinearFilter;texture.minFilter=T.LinearMipmapLinearFilter;texture.generateMipmaps=true;texture.needsUpdate=true;return texture;
}
function coloredGeometry(rings,n,colors,uvScale=1){
  const pos=new Float32Array(rings*n*3),uv=new Float32Array(rings*n*2),rgb=new Float32Array(rings*n*3),ids=[];
  for(let i=0;i<rings;i++)for(let j=0;j<n;j++){
    const k=i*n+j;uv[2*k]=uvScale*j/n;uv[2*k+1]=uvScale*i/(rings-1);
    const c=colors(i,j,j/n*TAU);rgb.set([c.r,c.g,c.b],3*k);
    if(i<rings-1){const next=i*n+(j+1)%n;ids.push(k,next,k+n,next,next+n,k+n);}
  }
  for(let j=1;j<n-1;j++){ids.push(0,j+1,j,(rings-1)*n,(rings-1)*n+j,(rings-1)*n+j+1);}
  const g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(pos,3));g.setAttribute('uv',new T.BufferAttribute(uv,2));g.setAttribute('color',new T.BufferAttribute(rgb,3));g.setIndex(ids);return g;
}
function reverseWinding(g){const a=g.index.array;for(let i=0;i<a.length;i+=3){const v=a[i+1];a[i+1]=a[i+2];a[i+2]=v;}g.index.needsUpdate=true;}
function finish(g){g.attributes.position.needsUpdate=true;g.computeVertexNormals();g.computeBoundingBox();g.computeBoundingSphere();}
function torsoGeometry(frame,fit){
  const c=frame.center,sy=c.y+.060,sz=c.z+.505,h=fit.hip[0],z=fit.hip[1]+.045;
  // Cross sections in world metres: lower jacket hem, waist, rib cage,
  // shoulder cap and collar taper. Wide shoulder cap joins the sleeve bones.
  const rings=[
    [h-.092,.121,.078,z-.015],[h-.047,.142,.094,z-.01],[h,.149,.097,z],[h+.045,.153,.096,z+.010],
    [h+(sy-h)*.36,.157,.092,z+(sz-z)*.37],[h+(sy-h)*.52,.164,.095,z+(sz-z)*.54],
    [h+(sy-h)*.70,.181,.096,z+(sz-z)*.69],[sy-.055,.214,.094,sz-.004],[sy-.018,.235,.093,sz+.005],
    [sy+.012,.230,.086,sz+.006],[sy+.030,.165,.072,sz+.007],[sy+.039,.094,.053,sz+.012],
    [sy+.048,.064,.047,sz+.014],[sy+.051,.049,.040,sz+.014]
  ],n=32,jacket=new T.Color(0x252a2f),zip=new T.Color(0x171919),seam=new T.Color(0x202323);
  const geo=coloredGeometry(rings.length,n,(i,j,a)=>{
    const d=Math.sin(3*a+i*.76)*.045+Math.cos(5*a-i*.42)*.027;
    if(i===0)return new T.Color(0x3c4145).multiplyScalar(1+d);
    if(j===0&&i<12)return zip.clone().multiplyScalar(1+d);
    if(i===1||i===12||j===8||j===24)return seam.clone().multiplyScalar(1+d);
    return jacket.clone().multiplyScalar(1+d);
  },6);
  for(let i=0;i<rings.length;i++)for(let j=0;j<n;j++){
    const [y,rx,rz,z0]=rings[i],a=TAU*j/n,fold=(.0023*Math.sin(5*a+i*.84)+.0017*Math.cos(8*a-i*.79))*Math.sin(Math.PI*i/(rings.length-1));
    geo.attributes.position.setXYZ(i*n+j,c.x+Math.sin(a)*(rx+fold),y+.002*Math.sin(a*3+i),z0-Math.cos(a)*(rz+fold));
  }reverseWinding(geo);finish(geo);return geo;
}
// A soft pant leg loft bends as one piece over the solved thigh/knee/shin.
// This is not two rigid cylinders overlapping at a floating spherical joint.
const legRadii=[.084,.093,.092,.087,.081,.075,.069,.061,.060,.062,.057,.050,.045,.039,.037,.036,.035];
function makeLeg(side,material,parent){
  const n=24,base=new T.Color(0x3c4145),seam=new T.Color(0x2a2e32);
  const g=coloredGeometry(legRadii.length,n,(i,j,a)=>{
    const shade=1+.046*Math.cos(a*3+i*.55)+.05*Math.sin(a*5-i*1.1);
    return (j===0||j===12||i===15?seam:base).clone().multiplyScalar(shade);
  },5);g.attributes.position.setUsage(T.DynamicDrawUsage);
  const m=new T.Mesh(g,material);m.name=`Driver ${side} folded trousers`;parent.add(m);return {g,m,n,knee:V(),ankle:V(),hip:V(),shoe:null,quaternion:new T.Quaternion(),heel:V(),toe:V()};
}
function kneeIK(hip,ankle,upper,lower,knee,temp){
  const axis=temp.copy(ankle).sub(hip),d=clamp(axis.length(),.04,upper+lower-.0001);axis.normalize();
  const along=(upper*upper-lower*lower+d*d)/(2*d),height=Math.sqrt(Math.max(0,upper*upper-along*along));
  // Knee rises toward the dashboard, foot stays on the pedal path.
  const pole=V(0,.82,-.57).addScaledVector(axis,-V(0,.82,-.57).dot(axis)).normalize();
  knee.copy(hip).addScaledVector(axis,along).addScaledVector(pole,height);
}
function legPose(leg){
  const {g,n,knee,ankle,hip}=leg,upper=V().subVectors(knee,hip),lower=V().subVectors(ankle,knee),center=V(),tangent=V(),side=V(),other=V(),p=V(),upperDir=upper.clone().normalize(),lowerDir=lower.clone().normalize();
  for(let i=0;i<legRadii.length;i++){
    const t=i/(legRadii.length-1),k=.53,blend=clamp((t-.43)/.20,0,1);
    if(t<=k)center.copy(hip).addScaledVector(upper,t/k);else center.copy(knee).addScaledVector(lower,(t-k)/(1-k));
    tangent.copy(upperDir).lerp(lowerDir,blend).normalize();
    side.copy(X).addScaledVector(tangent,-X.dot(tangent)).normalize();other.crossVectors(tangent,side).normalize();
    for(let j=0;j<n;j++){
      const a=j/n*TAU,crease=Math.exp(-(((t-.52)/.13)**2)),fold=.0038*Math.sin(4*a+i*1.58)*crease+.0018*Math.sin(5*a+2.25*i),r=legRadii[i]+fold;
      p.copy(center).addScaledVector(side,Math.cos(a)*r).addScaledVector(other,Math.sin(a)*r*(.87+.10*t));g.attributes.position.setXYZ(i*n+j,p.x,p.y,p.z);
    }
  }finish(g);
}
function shoeGeometry(){
  // Outline loft along local negative Z (heel->toe); low flattened rubber
  // outsole, shaped leather instep, rounded toe and ankle throat.
  const rows=[[.016,.031,.038],[.004,.044,.065],[-.033,.050,.094],[-.070,.049,.083],[-.105,.050,.065],[-.143,.053,.054],[-.186,.054,.045],[-.222,.045,.035],[-.242,.025,.023],[-.249,.006,.010]],n=24;
  const leather=new T.Color(0x252627),rubber=new T.Color(0x131515),stitch=new T.Color(0x3e4140);
  const g=coloredGeometry(rows.length,n,(i,j,a)=>{
    if(Math.sin(a)<=-.62)return rubber.clone();
    if((i===4||i===5||i===6)&&Math.sin(a)>.78)return stitch.clone().multiplyScalar(.7);
    return leather.clone().multiplyScalar(1+.10*Math.cos(a*2)+.04*Math.sin(i*2+a));
  },2);
  for(let i=0;i<rows.length;i++)for(let j=0;j<n;j++){
    const [z,w,h]=rows[i],a=TAU*j/n,top=Math.max(0,Math.sin(a));
    g.attributes.position.setXYZ(i*n+j,Math.cos(a)*w,.010+h*top+.009*Math.min(0,Math.sin(a)),z);
  }reverseWinding(g);finish(g);return g;
}
function headGeometry(frame){
  const c=frame.center,y=c.y+.060,z=c.z+.505;
  // head only appears in chase view (layer 1); first-person and all live
  // interior mirror captures cannot intersect a face or the driver's eyes.
  const rows=[[y+.053,.049,.046,z+.027],[y+.100,.049,.049,z+.035],[y+.124,.056,.059,z+.048],
    [y+.142,.065,.067,z+.061],[y+.158,.077,.077,z+.070],[y+.180,.088,.084,z+.076],[y+.203,.091,.086,z+.079],
    [y+.227,.090,.089,z+.078],[y+.246,.084,.085,z+.079],[y+.266,.079,.077,z+.080],[y+.285,.065,.063,z+.079],
    [y+.300,.048,.045,z+.078],[y+.307,.019,.019,z+.077],[y+.309,.003,.003,z+.076]],n=40,skin=new T.Color(0xa77b60),hair=new T.Color(0x27221e),shadow=new T.Color(0x73503e);
  const g=coloredGeometry(rows.length,n,(i,j,a)=>{
    const front=Math.cos(a),hairLine=i>=11||i>=10&&front<.78||i>=8&&front<-.05||i>=6&&front<-.75;
    if(hairLine)return hair.clone().multiplyScalar(1+.12*Math.cos(j*2.7+i*.8));
    if(i===6&&front>.66&&front<.93)return shadow.clone();
    return skin.clone().multiplyScalar(1+.045*Math.cos(a*2+i*.45));
  },1);
  for(let i=0;i<rows.length;i++)for(let j=0;j<n;j++){
    const [yy,rx,rz,zz]=rows[i],a=TAU*j/n,front=Math.cos(a),frontTip=Math.exp(-((Math.sin(a)/.21)**2))*Math.max(0,front),nose=(i===5?.008:i===6?.018:i===7?.012:0)*frontTip;
    const ears=(i===5||i===6||i===7)?.010*Math.exp(-((front/.29)**2)):0;
    g.attributes.position.setXYZ(i*n+j,c.x+Math.sin(a)*(rx+ears),yy,zz-front*rz-nose);
  }reverseWinding(g);finish(g);return g;
}

export function createDriverBody(body,model,frame,{vehicle='m5'}={}){
  const fit=FIT[vehicle];if(!fit||!frame?.center)return null;
  const pedals=bindDriverPedals(body,model,vehicle),root=new T.Group();root.name='Complete seated NightDrive driver';body.add(root);
  const fabric=fabricTexture(),cloth=new T.MeshStandardMaterial({vertexColors:true,roughness:.93,metalness:0,bumpMap:fabric,bumpScale:.00125,envMapIntensity:.27}),shoes=new T.MeshStandardMaterial({vertexColors:true,roughness:.83,metalness:0,envMapIntensity:.12}),skin=new T.MeshStandardMaterial({vertexColors:true,roughness:.84,metalness:0,envMapIntensity:.12});
  for(const m of [cloth,shoes,skin]){m.userData.cabinFinish=true;m.fog=false;}
  const jacket=new T.Mesh(torsoGeometry(frame,fit),cloth);jacket.name='Driver fitted jacket torso';root.add(jacket);
  const head=new T.Mesh(headGeometry(frame),skin);head.name='Driver neck and head (exterior only)';head.layers.set(1);root.add(head);
  const left=makeLeg('left',cloth,root),right=makeLeg('right',cloth,root),shoeShape=shoeGeometry();
  for(const [i,l] of [left,right].entries()){
    l.hip.set(frame.center.x+(i===0?-.092:.092),fit.hip[0],fit.hip[1]);
    l.shoe=new T.Mesh(shoeShape,shoes);l.shoe.name=`Driver ${i?'right':'left'} fitted shoe`;root.add(l.shoe);
  }
  const footLength=.212,dead=V(...fit.dead),target=V(),dir=V(),tmp=V(),ankleLocal=V(0,.078,-.041);
  let gas=0,brake=0,shift=0,last=null,lastTime=-Infinity,disposed=false;
  function poseFoot(leg,contact,side){
    // Keep heel near the real sloping carpet and the shoe sole touching
    // the native paddle contact; ankle IK tracks the same rigid shoe.
    const heelX=contact.x+(side<0?-.010:.012),floor=fit.floor+(vehicle==='m2'?.018:0)*Math.max(0,contact.z+.66);
    const rise=clamp(contact.y-floor,-.03,footLength*.965),dx=contact.x-heelX;
    leg.heel.set(heelX,contact.y-rise,contact.z+Math.sqrt(Math.max(.001,footLength*footLength-rise*rise-dx*dx)));
    dir.subVectors(contact,leg.heel).normalize();leg.quaternion.setFromUnitVectors(FORWARD,dir);
    leg.shoe.position.copy(leg.heel);leg.shoe.quaternion.copy(leg.quaternion);
    leg.ankle.copy(ankleLocal).applyQuaternion(leg.quaternion).add(leg.heel);
    leg.toe.copy(FORWARD).multiplyScalar(footLength).applyQuaternion(leg.quaternion).add(leg.heel);
    kneeIK(leg.hip,leg.ankle,fit.upper,fit.lower,leg.knee,tmp);legPose(leg);
  }
  function redraw(){
    pedals.set('gas',gas);pedals.set('brake',brake);
    poseFoot(right,pedals.contact('gas'),1);
    target.copy(dead).lerp(pedals.contact('brake'),shift);target.y+=.023*Math.sin(Math.PI*shift);poseFoot(left,target,-1);
  }
  function reset(){gas=brake=shift=0;last=null;lastTime=-Infinity;redraw();}
  function update(dt,s={}){
    if(disposed)return;
    const h=frameTime(dt),time=finite(s.time);
    if(time+1e-5<lastTime)reset();lastTime=time;
    // Reverse requests swap pedal meaning just as the real physics does;
    // handbrake/traction control do not fabricate a service-brake foot press.
    const reverse=s.gear<0,g=sat(reverse?s.brake:s.throttle),b=sat(reverse?s.throttle:s.brake);
    gas=expApproach(gas,g,h,g>gas?27:23);
    shift=expApproach(shift,(b>.018||brake>.045)?1:0,h,b>.018?27:8.5);
    if(shift>.9998)shift=1;if(shift<.0002)shift=0;
    brake=expApproach(brake,b*ramp(shift,.60,.94),h,b>brake?32:25);
    if(gas<.0001)gas=0;if(gas>.9999)gas=1;if(brake<.0001)brake=0;if(brake>.9999)brake=1;
    if(!last||Math.abs(last[0]-gas)+Math.abs(last[1]-brake)+Math.abs(last[2]-shift)>.00008){redraw();last=[gas,brake,shift];}
  }
  function dispose(){if(disposed)return;disposed=true;pedals.dispose();root.removeFromParent();jacket.geometry.dispose();head.geometry.dispose();left.g.dispose();right.g.dispose();shoeShape.dispose();fabric.dispose();cloth.dispose();shoes.dispose();skin.dispose();}
  function diagnostics(){
    const detail=l=>({heel:l.heel.toArray(),toe:l.toe.toArray(),ankle:l.ankle.toArray(),knee:l.knee.toArray(),hip:l.hip.toArray(),shoeQuat:l.quaternion.toArray(),upper:l.hip.distanceTo(l.knee),lower:l.knee.distanceTo(l.ankle)});
    const pedal=k=>{const p=pedals.parts[k];return p&&{angle:p.angle*p.amount,amount:p.amount,hinge:p.hinge.toArray(),contact:p.current.toArray(),rest:p.rest.toArray(),nativeTriangles:p.triangles};};
    return {vehicle,gas,brake,shift,left:detail(left),right:detail(right),pedals:{gas:pedal('gas'),brake:pedal('brake')},brakeToeGap:left.toe.distanceTo(pedals.contact('brake')),gasToeGap:right.toe.distanceTo(pedals.contact('gas')),headLayer:head.layers.mask};
  }
  reset();return {root,update,reset,dispose,setVisible(visible){root.visible=!!visible;},diagnostics};
}
