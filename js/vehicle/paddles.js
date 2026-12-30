import * as T from 'three';

// The two supplied models contain unlabeled but geometrically discrete
// paddles behind the actual steering spokes. Never substitute stalks,
// dashboard buttons or generated props for absent physical geometry.
const signs={left:-1,right:1},Y=new T.Vector3(0,1,0);
const clamp=T.MathUtils.clamp,ease=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
function compact(g,ids){
  const remap=new Map(),vertices=[],index=[];
  for(const id of ids){let to=remap.get(id);if(to===undefined){to=vertices.length;remap.set(id,to);vertices.push(id);}index.push(to);}
  const out=new T.BufferGeometry();
  for(const [name,a] of Object.entries(g.attributes)){
    const values=new Float32Array(vertices.length*a.itemSize);
    for(let i=0;i<vertices.length;i++)for(let j=0;j<a.itemSize;j++)values[i*a.itemSize+j]=a.getComponent(vertices[i],j);
    out.setAttribute(name,new T.BufferAttribute(values,a.itemSize));
  }
  out.setIndex(index);out.computeBoundingBox();out.computeBoundingSphere();return out;
}
function connected(g,positions){
  const n=positions.length,parents=Int32Array.from({length:n},(_,i)=>i),byPoint=new Map();
  const find=i=>{while(parents[i]!==i){parents[i]=parents[parents[i]];i=parents[i];}return i;};
  const union=(i,j)=>{parents[find(i)]=find(j);};
  for(let i=0;i<n;i++){
    const p=positions[i],key=[p.x,p.y,p.z].map(x=>Math.round(x/5e-5)).join(',');
    if(byPoint.has(key))union(i,byPoint.get(key));else byPoint.set(key,i);
  }
  const idx=g.index;for(let i=0;i<idx.count;i+=3){union(idx.getX(i),idx.getX(i+1));union(idx.getX(i),idx.getX(i+2));}
  const parts=new Map(),label=new Int32Array(idx.count/3);
  for(let i=0;i<idx.count;i+=3){
    const k=find(idx.getX(i));label[i/3]=k;
    if(!parts.has(k))parts.set(k,{key:k,ids:[],box:new T.Box3()});const part=parts.get(k);
    for(let j=0;j<3;j++){const v=idx.getX(i+j);part.ids.push(v);part.box.expandByPoint(positions[v]);}
  }
  return {parts:[...parts.values()],label};
}
function isPaddle(part,side,vehicle){
  const sign=signs[side],b=part.box,min=sign>0?b.min.x:-b.max.x,max=sign>0?b.max.x:-b.min.x;
  if(vehicle==='m2')return part.ids.length===220*3&&min>.070&&min<.105&&max>.13&&max<.156&&b.max.y-b.min.y>.075&&b.min.z<-.03&&b.max.z<.008;
  return part.ids.length===154*3&&min>.060&&min<.087&&max>.125&&max<.145&&b.max.y>.072&&b.min.z<-.05&&b.max.z<-.031;
}
// Returned contacts are canonical XYZ in steering-wheel coordinates: X right,
// Y up the wheel plane, +Z toward the driver. This is the identical basis
// used by the articulated finger rig. No guessed facial point on a stalk.
export function bindShiftPaddles(pivot,frame,vehicle='m5'){
  const parts={left:null,right:null};
  if(!pivot||!frame)return createPaddleMotion(parts);
  const mesh=pivot.getObjectsByProperty('isMesh',true).find(m=>vehicle==='m2'?m.name==='M2 steering / steer':/cockpit_steering_wheel_plastic__plastic_0/i.test(m.name));
  if(!mesh?.geometry?.index)return createPaddleMotion(parts);
  pivot.updateWorldMatrix(true,true);const g=mesh.geometry,mat=new T.Matrix4().copy(pivot.matrixWorld).invert().multiply(mesh.matrixWorld);
  const p=new T.Vector3(),pos=g.getAttribute('position'),canon=[];
  for(let i=0;i<pos.count;i++){
    p.fromBufferAttribute(pos,i).applyMatrix4(mat);canon.push(new T.Vector3(p.dot(frame.right),p.dot(frame.up),p.dot(frame.axis)));
  }
  const {parts:components,label}=connected(g,canon),selected=new Set();
  const toBody=x=>frame.right.clone().multiplyScalar(x.x).addScaledVector(frame.up,x.y).addScaledVector(frame.axis,x.z);
  for(const side of ['left','right']){
    const candidates=components.filter(c=>isPaddle(c,side,vehicle));
    if(candidates.length!==1)continue;const component=candidates[0],b=component.box,sign=signs[side];
    const outer=sign>0?b.max.x:-b.min.x,inner=sign>0?b.min.x:-b.max.x;
    const hinge=new T.Vector3(sign*(inner+.009),b.min.y+(b.max.y-b.min.y)*.45,(b.min.z+b.max.z)*.5);
    // Find an *actual triangle point* on the driver-facing upper paddle end.
    const probe=new T.Vector3(sign*(outer-.007),b.min.y+(b.max.y-b.min.y)*.72,b.max.z+.026);
    const tri=new T.Triangle(),nearest=new T.Vector3(),rest=new T.Vector3();let distance=Infinity;
    for(let i=0;i<component.ids.length;i+=3){tri.set(canon[component.ids[i]],canon[component.ids[i+1]],canon[component.ids[i+2]]);tri.closestPointToPoint(probe,nearest);const d=probe.distanceToSquared(nearest);if(d<distance){distance=d;rest.copy(nearest);}}
    const lever=Math.max(.02,Math.abs(rest.x-hinge.x));
    const angle=Math.asin(clamp(.0055/lever,.085,.20));
    const joint=new T.Group();joint.name=`${vehicle.toUpperCase()} ${side} actual paddle pivot`;joint.position.copy(toBody(hinge));
    const geometry=compact(g,component.ids).applyMatrix4(mat).translate(-joint.position.x,-joint.position.y,-joint.position.z);
    geometry.computeBoundingBox();geometry.computeBoundingSphere();
    const blade=new T.Mesh(geometry,mesh.material);blade.name=`${vehicle.toUpperCase()} ${side} actual shift paddle`;blade.renderOrder=mesh.renderOrder;blade.castShadow=mesh.castShadow;blade.receiveShadow=mesh.receiveShadow;
    joint.add(blade);pivot.add(joint);selected.add(component.key);
    parts[side]={joint,blade,axis:frame.up.clone(),hinge,rest,contact:rest.clone(),angle,sign,triangles:component.ids.length/3,amount:0};
  }
  if(selected.size){const keep=[],idx=g.index;for(let i=0;i<idx.count;i+=3)if(!selected.has(label[i/3]))keep.push(idx.getX(i),idx.getX(i+1),idx.getX(i+2));g.setIndex(keep);}
  return createPaddleMotion(parts);
}
// No timer from input repetition. Use the accepted simulation shift identity
// and its timestamp. Mechanical reach/pull and spring return belong to a
// single event; the opposite paddle and both parking selectors stay at rest.
export function createPaddleMotion(parts={left:null,right:null}){
  let seen=0,start=-Infinity,active=null,lastTime=-Infinity,nextGear=0,fromGear=0,source=null,events=0;
  const contacts={left:parts.left?.contact??null,right:parts.right?.contact??null};
  function amountFor(side,value){const p=parts[side];if(!p)return;p.amount=value;
    const angle=-p.sign*p.angle*value;p.joint.quaternion.setFromAxisAngle(p.axis,angle);
    p.contact.copy(p.rest).sub(p.hinge).applyAxisAngle(Y,angle).add(p.hinge);
  }
  function reset(){seen=0;start=lastTime=-Infinity;active=null;nextGear=fromGear=events=0;source=null;amountFor('left',0);amountFor('right',0);}
  function update(s){
    const t=Number.isFinite(s?.time)?s.time:0;
    if(t+1e-6<lastTime)reset();lastTime=t;
    const seq=Number.isInteger(s?.shiftSeq)?s.shiftSeq:0;
    if(seq!==seen){seen=seq;const from=s.shiftFrom,to=s.shiftTo;
      if(from>0&&to>0&&Math.abs(to-from)===1&&(s.shiftSource==='auto'||s.shiftSource==='manual')){
        active=to>from?'right':'left';start=Number.isFinite(s.shiftAt)?s.shiftAt:t;nextGear=to;fromGear=from;source=s.shiftSource;events++;
      }else{active=null;start=-Infinity;}
    }
    const age=Math.max(0,t-start),value=age<.064?ease(age/.064):age<.105?1:age<.245?1-ease((age-.105)/.14):0;
    amountFor('left',active==='left'?value:0);amountFor('right',active==='right'?value:0);
    if(age>=.245)active=null;
    return {left:parts.left?.amount??0,right:parts.right?.amount??0};
  }
  return {parts,contacts,update,reset,
    diagnostics(){return {events,seen,fromGear,nextGear,source,active,left:parts.left?.amount??0,right:parts.right?.amount??0,targets:{left:contacts.left?.toArray()??null,right:contacts.right?.toArray()??null}};}};
}