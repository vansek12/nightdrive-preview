// Batch ONLY opaque/cutout far scenery. Source 20 m cells still own geometry,
// placement, optical materials and LOD; mirrors retain their actual camera.
// Spatial pages are deliberately bounded, rather than one giant bound across
// both sides of the car. No frame-by-frame geometry or GPU buffer allocation.
import * as T from 'three';
const PAGE=8;
const updateIndex=(attr,n)=>{if(!n)return;attr.clearUpdateRanges();attr.addUpdateRange(0,n);attr.needsUpdate=true;};
function part(mesh){return {mesh,ready:false};}
function arm(p,on){p.ready=on;p.mesh.visible=on;}
function makeRibbon(source,name){
  const g=new T.BufferGeometry(),sg=source.geometry,verts=sg.attributes.position.count,per=sg.index.count;
  for(const [key,a] of Object.entries(sg.attributes)){
    const b=new T.BufferAttribute(new a.array.constructor(a.array.length*PAGE),a.itemSize,a.normalized);
    b.setUsage(T.DynamicDrawUsage);g.setAttribute(key,b);
  }
  const ind=verts*PAGE<=65535?new Uint16Array(per*PAGE):new Uint32Array(per*PAGE);
  for(let n=0;n<PAGE;n++)for(let i=0;i<per;i++)ind[n*per+i]=sg.index.array[i]+n*verts;
  g.setIndex(new T.BufferAttribute(ind,1));g.setDrawRange(0,0);
  g.boundingBox=new T.Box3();g.boundingSphere=new T.Sphere();
  const mesh=new T.Mesh(g,source.material);mesh.name=name;mesh.receiveShadow=source.receiveShadow;
  const p=part(mesh);
  const local=new T.Box3(),shift=new T.Vector3();
  return {...p,write(slots,key,anchor){
    g.boundingBox.makeEmpty();
    for(let i=0;i<slots.length;i++){
      const s=slots[i],base=s[key].mesh.geometry,dz=s.node.position.z-anchor;
      for(const [k,a] of Object.entries(base.attributes)){
        const dest=g.attributes[k].array,start=i*a.array.length;dest.set(a.array,start);
        if(k==='position')for(let j=start+2,end=start+a.array.length;j<end;j+=3)dest[j]+=dz;
      }
      local.copy(base.boundingBox).translate(shift.set(0,0,dz));g.boundingBox.union(local);
    }
    for(const a of Object.values(g.attributes))updateIndex(a,slots.length*verts*a.itemSize);
    g.setDrawRange(0,per*slots.length);g.boundingBox.getBoundingSphere(g.boundingSphere);arm(this,slots.length>0);
  },bounds:g.boundingBox,dispose(){g.dispose();}};
}
// Frozen scenery uses world-space vertices and stationary model matrices.
// Reusing/reordering an InstancedMesh would give r188's velocity attachment
// the previous tree's transform and produce false one-frame motion streaks.
function makeStaticCopies(source,cap,name,material,tint=false){
  const sg=source.geometry,g=new T.BufferGeometry(),verts=sg.attributes.position.count,per=sg.index?.count??verts;
  for(const [key,a] of Object.entries(sg.attributes))g.setAttribute(key,new T.BufferAttribute(new a.array.constructor(a.array.length*cap),a.itemSize,a.normalized).setUsage(T.DynamicDrawUsage));
  if(tint)g.setAttribute('color',new T.BufferAttribute(new Float32Array(verts*cap*3),3).setUsage(T.DynamicDrawUsage));
  const indices=verts*cap<=65535?new Uint16Array(per*cap):new Uint32Array(per*cap);
  for(let n=0;n<cap;n++)for(let i=0;i<per;i++)indices[n*per+i]=(sg.index?sg.index.array[i]:i)+n*verts;
  g.setIndex(new T.BufferAttribute(indices,1));g.setDrawRange(0,0);g.boundingBox=new T.Box3();g.boundingSphere=new T.Sphere();
  if(!sg.boundingBox)sg.computeBoundingBox();
  const mesh=new T.Mesh(g,material);mesh.name=name;const box=new T.Box3(),normal=new T.Matrix3();let used=0;
  return {...part(mesh),bounds:g.boundingBox,reset(){used=0;g.boundingBox.makeEmpty();},
    put(m,c,transport=null){
      if(used>=cap)throw Error('Horizon batch capacity');
      const p=sg.attributes.position.array,n=sg.attributes.normal?.array,a=m.elements,b=normal.getNormalMatrix(m).elements;
      for(const [k,v] of Object.entries(sg.attributes))if(k!=='position'&&k!=='normal')g.attributes[k].array.set(v.array,used*v.array.length);
      const dst=g.attributes.position.array,dn=g.attributes.normal?.array,dc=g.attributes.color?.array,offset=used*verts*3;
      for(let j=0;j<p.length;j+=3){
        const d=offset+j,x=p[j],y=p[j+1],z=p[j+2];
        dst[d]=a[0]*x+a[4]*y+a[8]*z+a[12];dst[d+1]=a[1]*x+a[5]*y+a[9]*z+a[13];dst[d+2]=a[2]*x+a[6]*y+a[10]*z+a[14];
        if(n){const x=n[j],y=n[j+1],z=n[j+2];dn[d]=b[0]*x+b[3]*y+b[6]*z;dn[d+1]=b[1]*x+b[4]*y+b[7]*z;dn[d+2]=b[2]*x+b[5]*y+b[8]*z;}
        if(c){dc[d]=c.r;dc[d+1]=c.g;dc[d+2]=c.b;}
        if(transport&&g.attributes.forestTransport){const i=(used*verts+j/3)*2;g.attributes.forestTransport.array[i]=transport[0];g.attributes.forestTransport.array[i+1]=transport[1];}
      }
      g.boundingBox.union(box.copy(sg.boundingBox).applyMatrix4(m));used++;
    },finish(){const n=used;arm(this,n>0);g.setDrawRange(0,n*per);if(!n)return;
      for(const a of Object.values(g.attributes))updateIndex(a,n*verts*a.itemSize);g.boundingBox.getBoundingSphere(g.boundingSphere);
    },dispose(){g.dispose();}};
}
function buildPage(first,kit,impostorMaterial){
  const node=new T.Group();node.name='Distant road • static draw page';
  const road=makeRibbon(first.road.mesh,'Distant batch • road'),ground=makeRibbon(first.ground.mesh,'Distant batch • ground');
  const src=first.forest.nodes[1],forest=makeStaticCopies(src,src.instanceMatrix.count*PAGE,'Distant batch • spruce impostors',impostorMaterial,true);
  const srcLights=first.lamp.group.children;
  const lamp=[...srcLights.map((s,i)=>makeStaticCopies(s,PAGE,'Distant batch • lamp '+i,i===3?kit.bulb:s.material)),makeStaticCopies(srcLights[3],PAGE,'Distant batch • cool bulb',kit.led)];
  if(kit.dark)lamp.push(makeStaticCopies(srcLights[3],PAGE,'Distant batch / dark bulb',kit.dark));
  const parts=[road,ground,forest,...lamp],m=new T.Matrix4(),local=new T.Matrix4(),color=new T.Color();
  for(const p of parts)node.add(p.mesh);
  let geomKey=null,forestKey=null;
  return {node,parts,write(id,slots,anchor){
    const rebase=node.position.z!==anchor;node.position.z=anchor;node.userData.horizonPage=id;node.visible=true;
    const ckey=slots.map(s=>s.cell).join(','),fkey=slots.filter(s=>s.forest.nodes[1].visible).map(s=>s.cell).join(',');
    if(rebase||ckey!==geomKey){
      road.write(slots,'road',anchor);ground.write(slots,'ground',anchor);
      for(const p of lamp)p.reset();
      for(const s of slots){
        const group=s.lamp.group;if(!group.visible)continue;
        group.updateMatrix();local.copy(group.matrix);local.elements[14]+=s.node.position.z-anchor;
        group.children.forEach((source,i)=>{
          const p=i===3?(source.material===kit.led?lamp[4]:source.material===kit.dark?lamp[5]:lamp[3]):lamp[i];
          source.updateMatrix();m.multiplyMatrices(local,source.matrix);p.put(m);
        });
      }
      for(const p of lamp)p.finish();geomKey=ckey;
    }
    if(rebase||fkey!==forestKey){
      forest.reset();
      for(const s of slots){
        const mesh=s.forest.nodes[1];if(!mesh.visible)continue;const dz=s.node.position.z-anchor;
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,m);m.elements[14]+=dz;mesh.getColorAt(i,color);forest.put(m,color,mesh.forestTransport.array.subarray(i*2,i*2+2));
        }
      }
      forest.finish();forestKey=fkey;
    }
  },release(){node.visible=false;geomKey=forestKey=null;for(const p of parts)arm(p,false);},dispose(){for(const p of parts)p.dispose();}};
}
export function batchHorizon(scene,slots,length,kit){
  const root=new T.Group();root.name='Winter road • horizon draw batches';scene.add(root);
  // Logical source meshes stay inspectable (e.g. comparing seam vertices);
  // clear their render layers only after their replacements are constructed.
  const source=[],impostorMaterial=slots[0].forest.nodes[1].material.clone();
  // Source instanceColor becomes the same linear vertex-color multiplier when baked.
  impostorMaterial.vertexColors=true;
  for(const s of slots)for(const m of [s.road.mesh,s.ground.mesh,s.forest.nodes[1],...s.lamp.group.children]){
    source.push([m,m.layers.mask]);m.layers.mask=0;
  }
  const cells=new Array(slots.length),flags=new Int8Array(slots.length).fill(-1);
  const active=new Map(),free=[],bounds=new T.Box3();let rebuilds=0;
  // Two disjoint horizon spans, each at most H cells. A non-aligned span
  // hits ceil((H+PAGE-1)/PAGE) pages: reserve exactly this small bound at
  // startup. No new mesh/material/geometry UUID on turns or a 60-minute drive.
  const capacity=2*Math.ceil((slots.length/2+PAGE-1)/PAGE);
  for(let i=0;i<capacity;i++){const p=buildPage(slots[0],kit,impostorMaterial);p.release();root.add(p.node);free.push(p);}
  let lastAnchor=0;
  return {sync(anchor=0){
    let changed=anchor!==lastAnchor;lastAnchor=anchor;
    for(let i=0;i<slots.length;i++){
      const s=slots[i],f=s.node.visible?(s.forest.nodes[1].visible?2:1):0,cell=f?s.cell:null;
      if(cells[i]!==cell||flags[i]!==f){cells[i]=cell;flags[i]=f;changed=true;}
    }
    if(!changed)return;
    const wanted=new Map();
    for(const s of slots)if(s.node.visible){const id=Math.floor(s.cell/PAGE);
      let members=wanted.get(id);if(!members){members=[];wanted.set(id,members);}members.push(s);}
    for(const [id,p] of active)if(!wanted.has(id)){p.release();active.delete(id);free.push(p);}
    for(const [id,items] of wanted){
      let p=active.get(id);if(!p){p=free.pop();if(!p)throw Error('Horizon page capacity');active.set(id,p);}
      items.sort((a,b)=>a.cell-b.cell);p.write(id,items,anchor);
    }
    rebuilds++;
  },cull(frustum){
    // Wide road shoulder spheres are too coarse for 124–150m reflected views;
    // a conservative, exact transformed AABB also works for moving host scenes.
    for(const p of active.values())for(const item of p.parts){
      item.mesh.visible=item.ready&&frustum.intersectsBox(bounds.copy(item.bounds).applyMatrix4(item.mesh.matrixWorld));
    }
  },get diagnostics(){return {pageCells:PAGE,livePages:active.size,pooledPages:active.size+free.length,rebuilds};},
    dispose(){for(const p of [...active.values(),...free])p.dispose();active.clear();free.length=0;root.removeFromParent();impostorMaterial.dispose();for(const [mesh,mask] of source)mesh.layers.mask=mask;}
  };
}
