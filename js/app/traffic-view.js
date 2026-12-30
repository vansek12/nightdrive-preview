// Original, unbranded winter hatchback. No external files. One shared body
// geometry (including glazing/wheels), three pairs of marker surfaces and one
// nearest-car projected low beam; no dynamic/shadow maps per NPC.
import * as T from 'three';
import {TRAFFIC_CAPACITY} from './traffic-state.js';
const clamp=(v,l,h)=>Math.max(l,Math.min(v,h));
function shell(){
  const pos=[],col=[],nor=[],mat=new T.Matrix4(),color=new T.Color(),P=new T.Vector3(),N=new T.Vector3(),
    Q=new T.Quaternion(),S=new T.Vector3(),R=new T.Matrix3();
  function append(g,tint,x=0,y=0,z=0,rx=0,ry=0,rz=0){
    color.set(tint);const g0=g.index?g.toNonIndexed():g;
    mat.compose(P.set(x,y,z),Q.setFromEuler(new T.Euler(rx,ry,rz)),S.set(1,1,1));R.getNormalMatrix(mat);
    const v=g0.attributes.position,n=g0.attributes.normal;
    for(let i=0;i<v.count;i++){P.fromBufferAttribute(v,i).applyMatrix4(mat);N.fromBufferAttribute(n,i).applyNormalMatrix(R);
      pos.push(P.x,P.y,P.z);nor.push(N.x,N.y,N.z);col.push(color.r,color.g,color.b);}
    if(g0!==g)g0.dispose();g.dispose();
  }
  function hull(rows,tint){
    const vertices=[],ring=(r)=>[[-r[1],r[2],r[0]],[r[1],r[2],r[0]],[r[3],r[4],r[0]],[-r[3],r[4],r[0]]],
      face=(a,b,c,d)=>vertices.push(...a,...b,...c,...a,...c,...d);
    const arr=rows.map(ring),first=arr[0],last=arr.at(-1);
    face(first[3],first[2],first[1],first[0]);
    for(let i=1;i<arr.length;i++)for(let j=0;j<4;j++){const k=(j+1)%4;face(arr[i-1][j],arr[i-1][k],arr[i][k],arr[i][j]);}
    face(last[0],last[1],last[2],last[3]);const geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));geo.computeVertexNormals();append(geo,tint);
  }
  hull([[-2.13,.72,.28,.72,.54],[-1.85,.85,.23,.84,.72],[-.72,.88,.25,.83,.80],[.86,.88,.25,.83,.80],[1.84,.85,.26,.80,.76],[2.03,.74,.34,.73,.68]],'#727b7d');
  hull([[-.83,.77,.78,.70,.82],[-.30,.78,.78,.67,1.35],[.78,.78,.78,.68,1.35],[1.26,.76,.78,.67,1.29],[1.58,.72,.78,.69,.88]],'#28363c');
  append(new T.BoxGeometry(1.34,.056,1.21),'#808789',0,1.355,.35);
  for(const x of [-.79,.79]){
    for(const z of [-1.32,1.29]){append(new T.CylinderGeometry(.325,.325,.215,12),'#222323',x,.325,z,0,0,Math.PI/2);
      append(new T.CylinderGeometry(.19,.19,.218,8),'#64686a',x,.325,z,0,0,Math.PI/2);}
    append(new T.BoxGeometry(.045,.49,.078),'#454b4d',x*.91,1.04,.28);
    append(new T.BoxGeometry(.14,.11,.21),'#5a6062',x*1.14,.91,-.44);
  }
  append(new T.BoxGeometry(.80,.14,.025),'#24292a',0,.49,-2.14);
  append(new T.BoxGeometry(.42,.12,.026),'#b2b7ae',0,.43,2.035);
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('normal',new T.Float32BufferAttribute(nor,3));g.setAttribute('color',new T.Float32BufferAttribute(col,3));g.computeBoundingSphere();return g;
}
function paired(w,h,d,x,y,z){
  const g=new T.BoxGeometry(w,h,d),src=g.toNonIndexed();g.dispose();
  const a=src.attributes.position,n=src.attributes.normal,p=[],norm=[];
  for(const side of [-1,1])for(let i=0;i<a.count;i++){p.push(a.getX(i)+side*x,a.getY(i)+y,a.getZ(i)+z);norm.push(n.getX(i),n.getY(i),n.getZ(i));}
  src.dispose();const geom=new T.BufferGeometry();geom.setAttribute('position',new T.Float32BufferAttribute(p,3));geom.setAttribute('normal',new T.Float32BufferAttribute(norm,3));return geom;
}
export function createTrafficView(scene,traffic){
  let kit=null;const samples=Array.from({length:TRAFFIC_CAPACITY},()=>({})),sound={distance:Infinity,pan:0,speed:0,relative:0,brake:0};
  function init(){
    const root=new T.Group();root.name='Optional oncoming traffic';scene.add(root);
    const body=shell(),front=paired(.28,.11,.07,.61,.64,-2.105),rear=paired(.20,.11,.07,.63,.66,2.045);
    const bodyMat=new T.MeshStandardMaterial({vertexColors:true,metalness:.20,roughness:.43}),
      lampMat=new T.MeshBasicMaterial({color:new T.Color('#eee5db').multiplyScalar(5.5)}),
      red=new T.Color('#e13824'),mats=[bodyMat,lampMat];
    const slots=traffic.cars.map((_,i)=>{const group=new T.Group(),brake=new T.MeshBasicMaterial({color:red.clone()});
      group.name='Lane vehicle '+i;group.rotation.order='YXZ';group.add(new T.Mesh(body,bodyMat),new T.Mesh(front,lampMat),new T.Mesh(rear,brake));
      group.visible=false;root.add(group);mats.push(brake);return {group,brake};});
    const beam=new T.SpotLight('#f0e2d0',0,45,.38,.48,2);
    beam.name='Nearest oncoming dipped beam';beam.castShadow=false;root.add(beam,beam.target);
    return {root,slots,beam,red,dispose(){scene.remove(root);for(const g of [body,front,rear])g.dispose();for(const m of mats)m.dispose();beam.dispose();}};
  }
  function update(s,quality='balanced'){
    if(traffic.mode==='off'&&!traffic.count){if(kit){kit.dispose();kit=null;}sound.distance=Infinity;return null;}
    kit??=init();
    let near=-1,best=Infinity,dx=0,dz=0;
    for(const c of traffic.cars){
      const o=kit.slots[c.slot];o.group.visible=c.active;if(!c.active)continue;
      const p=traffic.pose(c,s.time,samples[c.slot]),x=p.x-s.x,z=p.z-s.z;
      o.group.position.set(p.x,p.y,p.z);o.group.rotation.set(p.pitch,p.yaw,p.roll);
      o.brake.color.copy(kit.red).multiplyScalar(.64+4*c.brake);
      const d=x*x+z*z;if(d<best){best=d;near=c.slot;dx=x;dz=z;}
    }
    const distance=Math.sqrt(best),beam=kit.beam;
    if(near>=0&&quality!=='eco'&&distance<105){
      const group=kit.slots[near].group,p=samples[near],sin=Math.sin(p.yaw),cos=Math.cos(p.yaw),forwardY=Math.sin(p.pitch);
      beam.position.set(p.x-1.95*sin,p.y+.63+1.95*forwardY,p.z-1.95*cos);
      beam.target.position.set(p.x-25*sin,p.y+.24+25*forwardY,p.z-25*cos);
      beam.intensity=92*clamp((105-distance)/24,0,1);
    }else beam.intensity=0;
    if(near>=0&&distance<105){
      const c=traffic.cars[near],p=samples[near],r=Math.max(.4,distance);
      sound.distance=distance;sound.speed=c.speed;sound.brake=c.brake;
      sound.pan=clamp((dx*Math.cos(s.yaw)-dz*Math.sin(s.yaw))/r,-1,1);
      const relX=-Math.sin(p.yaw)*c.speed-s.vx,relZ=-Math.cos(p.yaw)*c.speed-s.vz;
      sound.relative=clamp(-(dx*relX+dz*relZ)/r,-55,55);
    }else sound.distance=Infinity;
    return sound;
  }
  return {update,get allocated(){return !!kit;},dispose(){kit?.dispose();kit=null;}};
}
