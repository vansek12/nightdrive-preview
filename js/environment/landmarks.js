import * as T from 'three';
import {mergeGeometries} from '../../vendor/three-r188/examples/jsm/utils/BufferGeometryUtils.js';
import {landmarkAtCell,bendFurnitureAtCell} from './landmark-layout.js';
import {roadProfile} from './road-shape.js';
// Shared low-poly roadside shapes and materials; no external model or dynamic
// point-light budget. A warm house window really emits, but is not a fake
// floating light source. Every structure sits outside the playable lane.
function roofGeometry(){
  const p=new Float32Array([
    -.5,0,-.5,.5,0,-.5,0,.62,-.5,
    .5,0,.5,-.5,0,.5,0,.62,.5,
    -.5,0,.5,-.5,0,-.5,0,.62,-.5, -.5,0,.5,0,.62,-.5,0,.62,.5,
    .5,0,-.5,.5,0,.5,0,.62,.5, .5,0,-.5,0,.62,.5,0,.62,-.5
  ]);
  const g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(p,3));g.computeVertexNormals();return g;
}
export function createLandmarkKit(version=1){
  const box=new T.BoxGeometry(1,1,1),roof=roofGeometry(),pipe=new T.CylinderGeometry(.5,.5,1,8);
  const mats={
    timber:new T.MeshStandardMaterial({color:'#3e3931',roughness:.97}),
    concrete:new T.MeshStandardMaterial({color:'#777c7d',roughness:.94}),
    snow:new T.MeshStandardMaterial({color:'#dce3e6',roughness:.99}),
    metal:new T.MeshStandardMaterial({color:'#59636a',roughness:.76,metalness:.18}),
    trim:new T.MeshStandardMaterial({color:'#252c31',roughness:.85}),
    glass:new T.MeshStandardMaterial({color:'#28343b',roughness:.25,metalness:.18}),
    lit:new T.MeshStandardMaterial({color:'#4c3522',emissive:'#ffb66d',emissiveIntensity:1.55,roughness:.87}),
    sign:new T.MeshStandardMaterial({color:'#425b7c',roughness:.74}),
    reflector:new T.MeshStandardMaterial({color:'#ddb7a2',roughness:.65})
  };
  if(version>=2)Object.assign(mats,{
    bark:new T.MeshStandardMaterial({color:'#817b71',roughness:.99}),
    station:new T.MeshStandardMaterial({color:'#794b38',roughness:.86})
  });
  function add(group,mat,x,y,z,sx,sy,sz,g=box){
    const m=new T.Mesh(g,mats[mat]);m.position.set(x,y,z);m.scale.set(sx,sy,sz);group.add(m);return m;
  }
  function house(){
    const g=new T.Group();g.name='Small snow-covered woodland home';
    add(g,'concrete',0,.17,0,4.7,.34,4.2);
    add(g,'timber',0,1.52,0,4.6,2.4,4.12);
    add(g,'trim',0,2.77,0,5.04,1.25,4.67,roof);
    add(g,'snow',0,2.88,0,5.15,1.27,4.78,roof);
    add(g,'trim',1.22,3.8,.69,.32,1.2,.35);
    add(g,'snow',1.22,4.39,.69,.45,.09,.43);
    add(g,'trim',-1.08,1.43,-2.083,1.18,1.03,.095);
    add(g,'lit',-1.08,1.43,-2.14,.86,.75,.03);
    add(g,'trim',-1.08,1.43,-2.167,.07,.75,.025);
    add(g,'trim',-1.08,1.43,-2.167,.86,.065,.025);
    add(g,'trim',1.07,1.21,-2.085,.84,1.78,.09);
    add(g,'glass',2.313,1.55,-.84,.045,.66,.82);
    add(g,'lit',-2.313,1.5,.47,.035,.68,.77);
    return bake(g);
  }
  function shelter(){
    const g=new T.Group();g.name='Roadside shelter and snow-covered bench';
    add(g,'concrete',0,.09,0,3.4,.18,2.1);
    for(const x of [-1.4,1.4])for(const z of [-.8,.8])add(g,'metal',x,1.12,z,.10,2.24,.10);
    add(g,'trim',0,2.27,0,3.2,.13,2.0);
    add(g,'snow',0,2.39,0,3.34,.14,2.13);
    add(g,'glass',0,1.25,.84,2.80,1.66,.08);
    add(g,'glass',-1.42,1.23,.20,.08,1.55,1.27);
    add(g,'timber',0,.56,.52,2.25,.13,.42);
    for(const x of [-.83,.83])add(g,'metal',x,.29,.52,.08,.54,.08);
    add(g,'metal',2.12,1.20,-.73,.065,2.4,.065,pipe);add(g,'sign',2.12,2.15,-.73,.47,.47,.065);
    add(g,'snow',2.12,2.16,-.77,.27,.12,.02);return bake(g);
  }
  function rail(){
    const g=new T.Group();g.name='Snow-covered guardrail';
    const span=9.4;
    for(const z of [-.4,-.14,.14,.4])add(g,'metal',0,.43,z*span,.10,.86,.12);
    add(g,'metal',0,.73,0,.18,.21,span);
    add(g,'snow',0,.855,0,.20,.055,span);
    for(const z of [-.43,.43])add(g,'reflector',-.10,.76,z*span,.025,.13,.15);
    return bake(g);
  }
  const mergedStatic=[];
  function footbridge(){
    const g=new T.Group();g.name='Small snow-covered footbridge';
    // Separate foundations carry a timber deck across a drainage way. The
    // centre is intentionally open below the deck, never a solid block or
    // painted aperture. All dimensions in metres, outside the carriageway.
    for(const z of [-1.52,1.52]){
      const a=add(g,'concrete',0,.12,z,1.90,.70,.66);a.name='Footbridge abutment';
      add(g,'snow',0,.485,z,1.94,.075,.68);
      add(g,'timber',0,.18,z*1.35,1.52,.23,.55);
      add(g,'snow',0,.32,z*1.35,1.55,.055,.56);
    }
    for(const x of [-.54,.54]){const beam=add(g,'timber',x,.48,0,.19,.28,3.54);beam.name='Footbridge main beam';}
    for(let i=0;i<10;i++){
      const z=-1.60+i*.355;const plank=add(g,'timber',0,.69,z,1.62,.12,.348);plank.name='Footbridge deck plank';
      add(g,'snow',0,.778,z,1.52,.055,.29);
    }
    for(const x of [-.77,.77]){
      for(const z of [-1.55,0,1.55])add(g,'metal',x,1.13,z,.075,.88,.075);
      const r=add(g,'metal',x,1.57,0,.095,.085,3.18);r.name='Footbridge handrail';
      add(g,'snow',x,1.64,0,.10,.045,3.19);add(g,'metal',x,1.12,0,.055,.055,3.14);
    }
    // Bake static construction once, not 44 draw calls per bridge. Every
    // slot shares these four immutable geometries as well as their materials.
    return bake(g,'Footbridge / ');
  }
  function bake(g,label=g.name+' / '){
    const batches=new Map();
    for(const child of g.children){
      child.updateMatrix();const geom=child.geometry.clone().applyMatrix4(child.matrix);
      // Merge only identical material and vertex layouts. The little house's
      // authored faceted roof has no UVs/index; leave its original layout
      // intact rather than inventing attributes or changing shading.
      const key=child.material.uuid+'|'+Boolean(geom.index)+'|'+Object.keys(geom.attributes).sort().join(',');
      if(!batches.has(key))batches.set(key,{material:child.material,parts:[]});
      batches.get(key).parts.push(geom);
    }
    g.clear();
    for(const {material,parts} of batches.values()){
      const combined=mergeGeometries(parts,false);for(const p of parts)p.dispose();
      const mesh=new T.Mesh(combined,material);mesh.name=label+Object.keys(mats).find(k=>mats[k]===material);combined.computeBoundingSphere();g.add(mesh);mergedStatic.push(combined);
    }
    return g;
  }
  function layby(){
    const g=new T.Group();g.name='Snowbound roadside rest area';
    add(g,'metal',0,1.14,-1.05,.075,2.28,.075,pipe);
    add(g,'sign',0,2.04,-1.06,.59,.63,.08);
    // White P geometry on both faces stays legible in headlamps.
    for(const z of [-1.108,-1.012]){
      add(g,'snow',-.105,2.04,z,.064,.40,.015);
      add(g,'snow',.006,2.21,z,.24,.065,.015);
      add(g,'snow',.006,2.04,z,.24,.065,.015);
      add(g,'snow',.095,2.135,z,.065,.195,.015);
    }
    add(g,'timber',.15,.66,.68,1.85,.13,.45);
    add(g,'snow',.15,.745,.68,1.8,.05,.43);
    for(const x of [-.57,.82])add(g,'metal',x,.34,.68,.10,.62,.22);
    return bake(g);
  }
  function service(){
    const g=new T.Group();g.name='Small rural fuel stop';
    add(g,'concrete',1.22,.19,0,6.8,.38,5.6);
    add(g,'timber',2.24,1.5,1.38,4.0,2.42,2.8);
    add(g,'snow',2.24,2.78,1.38,4.2,.22,3.0);
    add(g,'lit',2.1,1.55,-.03,1.5,.75,.05);
    add(g,'trim',3.65,1.18,-.045,.65,1.98,.07);
    add(g,'station',-.35,3.07,-1.12,5.2,.32,4.6);
    add(g,'snow',-.35,3.28,-1.12,5.27,.14,4.67);
    for(const x of [-2.57,1.83]){
      add(g,'concrete',x,1.58,-1.12,.21,2.77,.21);
      add(g,'lit',x,2.88,-1.32,.68,.035,.28);
    }
    for(const z of [-2.04,.04]){
      add(g,'station',-.7,.83,z,.48,1.47,.38);
      add(g,'glass',-.7,1.18,z-.20,.32,.38,.04);
      add(g,'reflector',-.7,.45,z-.203,.32,.28,.035);
      add(g,'metal',-.35,.73,z,.045,1.14,.055);
    }
    return bake(g);
  }
  function branch(g,a,b,width,mat){
    const start=new T.Vector3(...a),end=new T.Vector3(...b),delta=end.clone().sub(start),mid=start.clone().addScaledVector(delta,.5);
    const m=add(g,mat,mid.x,mid.y,mid.z,width,delta.length(),width,pipe);
    m.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),delta.normalize());return m;
  }
  function fallen(){
    const g=new T.Group();g.name='Fallen timber under fresh snow';
    branch(g,[-.6,.38,-2.5],[.45,.57,2.65],.49,'timber');
    branch(g,[-.6,.56,-2.45],[.45,.75,2.6],.33,'snow');
    for(let i=0;i<5;i++){
      const z=-1.85+i*.94,side=i%2?1:-1;
      branch(g,[z*.19,.48,z],[z*.19+side*(.8+i*.10),.28+i*.08,z+.63],.12-.012*i,'timber');
    }
    return bake(g);
  }
  function birches(){
    const g=new T.Group();g.name='Bare birches at the spruce edge';
    for(const [x,z,h,bend] of [[-.85,-1.6,6.9,-.35],[1.3,.15,8.4,.51],[-1.0,1.9,5.2,.29]]){
      const top=[x+bend,h,z+.19];
      branch(g,[x,0,z],[x+bend*.48,h*.52,z+.05],.24,'bark');
      branch(g,[x+bend*.48,h*.52,z+.05],top,.12,'bark');
      for(let i=0;i<6;i++){
        const f=.38+i*.085,angle=i*2.39,reach=1.65*(1-f);
        const a=[x+bend*f,h*f,z],b=[a[0]+Math.cos(angle)*reach,a[1]+1.18,a[2]+Math.sin(angle)*reach];
        branch(g,a,b,.065,'timber');
        branch(g,b,[b[0]+Math.cos(angle+.8)*.55,b[1]+.65,b[2]+Math.sin(angle+.8)*.55],.024,'timber');
        add(g,'trim',a[0],a[1]-.12,z,.245,.055,.245,pipe);
      }
    }
    return bake(g);
  }
  const prototypes={house:house(),shelter:shelter(),rail:rail(),culvert:footbridge()};
  if(version>=2)Object.assign(prototypes,{layby:layby(),service:service(),fallen:fallen(),birches:birches()});
  return {prototypes,dispose(){box.dispose();roof.dispose();pipe.dispose();for(const geo of mergedStatic)geo.dispose();for(const m of Object.values(mats))m.dispose();}};
}
export function makeLandmark(kit,length,profile=roadProfile){
  const group=new T.Group();group.name='Pooled roadside landmark';group.visible=false;
  const choices={};for(const [kind,p] of Object.entries(kit.prototypes)){choices[kind]=p.clone(true);choices[kind].visible=false;group.add(choices[kind]);}
  let record=null;
  function place(cell,z0,chosen=landmarkAtCell(cell,length,profile)){
    record=chosen;group.visible=record!==null;
    for(const [kind,node] of Object.entries(choices))node.visible=record?.kind===kind;
    if(!record)return;
    group.position.set(record.x,record.y,record.z-z0);
    const facing=['house','shelter','service'].includes(record.kind)?record.side*Math.PI/2:0;
    group.rotation.order='YXZ';
    group.rotation.y=record.heading+facing;
    group.rotation.x=['house','shelter','service','birches'].includes(record.kind)?0:-Math.atan(profile.elevation(record.z+.5)-profile.elevation(record.z-.5));
  }
  return {group,place,get record(){return record;}};
}


// Four permanent draw batches for V3 bend furniture. No object allocations
// per frame; local instance coordinates remain precise on long journeys.
function createBendFurniture(ring,profile,length,capacity){
  const box=new T.BoxGeometry(1,1,1), mount=new T.Object3D(),axis=new T.Vector3(0,0,1),delta=new T.Vector3();
  const make=(name,opts,max)=>{
    const material=new T.MeshStandardMaterial(opts),mesh=new T.InstancedMesh(box,material,max);
    mesh.name=name;mesh.count=0;mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);ring.add(mesh);
    return mesh;
  };
  const max=capacity*17,metal=make('Roadside galvanized posts and guardrail',{color:'#697276',roughness:.71,metalness:.22},max*12),
    snow=make('Snow along roadside barrier',{color:'#cfdae0',roughness:.98},max*4),
    board=make('Retroreflective ivory chevron boards',{color:'#e4e0ce',roughness:.58,emissive:'#c5b79b',emissiveIntensity:.07},max),
    arrow=make('Oxide red bend chevrons',{color:'#9c2c22',roughness:.72,emissive:'#842018',emissiveIntensity:.055},max*4);
  const batches=[metal,snow,board,arrow];
  let anchor=0;
  function put(batch,x,y,z,sx,sy,sz,heading=0,roll=0){
    mount.position.set(x,y,z-anchor);mount.rotation.set(0,heading,roll,'YXZ');mount.scale.set(sx,sy,sz);
    mount.updateMatrix();batch.setMatrixAt(batch.count++,mount.matrix);
  }
  function rail(batch,a,b,y,sx,sy){
    delta.set(b.x-a.x,b.y-a.y,b.z-a.z);const span=delta.length();
    mount.position.set((a.x+b.x)/2,(a.y+b.y)/2+y,(a.z+b.z)/2-anchor);
    mount.quaternion.setFromUnitVectors(axis,delta.normalize());mount.scale.set(sx,sy,span+.025);
    mount.updateMatrix();batch.setMatrixAt(batch.count++,mount.matrix);
  }
  function update(plan){
    anchor=plan.centre*length;for(const m of batches){m.position.z=anchor;m.count=0;}
    for(const cell of [...plan.near,...plan.far]){const furniture=bendFurnitureAtCell(cell,length,profile);for(const a of furniture){
      if(a.kind==='chevron'){
        put(metal,a.x,a.y+.68,a.z,.075,1.36,.075,a.heading);
        put(board,a.x,a.y+1.33,a.z,.68,.44,.055,a.heading);
        // Two red arms per face. Viewed from either direction the arrow
        // points into the same physical bend rather than into the woods.
        const sign=-a.side,c=Math.cos(a.heading),s=Math.sin(a.heading);
        for(const face of [-1,1])for(const arm of [-1,1]){
          const ox=.015*sign,oz=face*.035;
          put(arrow,a.x+ox*c+oz*s,a.y+1.33+arm*.088,a.z-ox*s+oz*c,.266,.085,.015,a.heading,sign*arm*-.70);
        }
      }else{
        const b=a.end;
        put(metal,a.x,a.y+.31,a.z,.105,.76,.14,a.heading);
        rail(metal,a,b,.65,.16,.23);rail(snow,a,b,.793,.18,.055);
        if(!furniture.some(v=>v.kind===`guardrail`&&v.z===b.z))put(metal,b.x,b.y+.31,b.z,.105,.76,.14,b.heading);
      }
    }}
    for(const m of batches){m.instanceMatrix.needsUpdate=true;m.computeBoundingSphere();m.visible=m.count>0;}
  }
  return {update,dispose(){for(const m of batches){m.removeFromParent();m.dispose();m.material.dispose();}box.dispose();}};
}
// A rare landmark remains the same pooled object while passing between the
// horizon and detailed stream; one object per possible sector, not all four
// prototypes cloned in every terrain cell.
export function createLandmarkPool(scene,kit,length,profile,capacity){
  const ring=new T.Group();ring.name='Winter road • rare landmark pool';scene.add(ring);
  const slots=Array.from({length:capacity},()=>{
    const item=makeLandmark(kit,length,profile);ring.add(item.group);return item;
  });
  const active=new Map();let previous=null;const furniture=profile.version>=3?createBendFurniture(ring,profile,length,capacity):null;
  function update(plan){
    if(previous===plan)return;previous=plan;furniture?.update(plan);
    const desired=new Map();
    for(const cell of [...plan.near,...plan.far]){const record=landmarkAtCell(cell,length,profile);if(record)desired.set(cell,record);}
    if(desired.size>slots.length)throw Error('Landmark stream capacity');
    const used=new Set();
    for(const [cell,item] of active){if(desired.has(cell))used.add(item);else{item.place(cell,0,null);active.delete(cell);}}
    for(const [cell,record] of desired){
      if(active.has(cell))continue;
      const item=slots.find(v=>!used.has(v));used.add(item);item.place(cell,0,record);active.set(cell,item);
    }
  }
  return {ring,update,count:()=>active.size,dispose(){furniture?.dispose();ring.removeFromParent();active.clear();}};
}
