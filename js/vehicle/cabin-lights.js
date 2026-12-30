import * as T from 'three';

// Three groups use the authored triangles, UVs and lens reflections. The
// original one-draw mesh is restored whenever neither signal is illuminated.
export function wireSignalLens(mesh,marks){
  const original=mesh.geometry,base=mesh.material,index=original.index,count=index?.count??original.attributes.position.count;
  if(!base||Array.isArray(base)||marks.length!==count/3)return null;
  const sets=[[],[],[]];
  for(let f=0;f<marks.length;f++){const a=sets[marks[f]??0];for(let j=f*3;j<f*3+3;j++)a.push(index?index.getX(j):j);}
  if(!(sets[1].length+sets[2].length))return null;
  // Shallow attribute references: no second position/normal/UV upload.
  const lit=new T.BufferGeometry();for(const [k,v] of Object.entries(original.attributes))lit.setAttribute(k,v);
  let ofs=0;for(let i=0;i<3;i++){if(sets[i].length)lit.addGroup(ofs,sets[i].length,i);ofs+=sets[i].length;}
  lit.setIndex(sets[0].concat(sets[1],sets[2]));lit.boundingSphere=original.boundingSphere;lit.boundingBox=original.boundingBox;
  const amber=base.clone();amber.name=base.name+' / amber direction indicator';
  amber.emissive=new T.Color(0xff820e);amber.emissiveIntensity=3.1;amber.emissiveMap=null;
  const materials=[base,base,base];let prev=-1;
  return {counts:[sets[1].length/3,sets[2].length/3],set(left,right){
    const mask=(left&&sets[1].length?1:0)|(right&&sets[2].length?2:0);if(mask===prev)return;prev=mask;
    materials[1]=(mask&1)?amber:base;materials[2]=(mask&2)?amber:base;
    mesh.geometry=mask?lit:original;mesh.material=mask?materials:base;
  },dispose(){mesh.geometry=original;mesh.material=base;amber.dispose();
    // Do not dispose shared attributes while the returned car still uses them.
    for(const k of Object.keys(lit.attributes))lit.deleteAttribute(k);lit.dispose();
  }};
}

// F87 LightA GLB uses one grey atlas shared across all lamps. The marked
// first triangles identify the four authored optical islands per side, not
// an invented glowing strip. Preserve the dedicated tail/brake channels.
export function m2SignalTriangles(g){
  const idx=g.index,par=Int32Array.from({length:g.attributes.position.count},(_,i)=>i);
  const find=v=>{while(par[v]!==v){par[v]=par[par[v]];v=par[v];}return v;};
  for(let j=0;j<idx.count;j+=3){const a=idx.getX(j);par[find(a)]=find(idx.getX(j+1));par[find(a)]=find(idx.getX(j+2));}
  const islands=new Set();
  for(const first of [2207,2231,2255,6148,6166,6190,9900,11333])if(first*3<idx.count)islands.add(find(idx.getX(first*3)));
  const tags=Uint8Array.from({length:idx.count/3},(_,f)=>islands.has(find(idx.getX(f*3)))?1:0);
  // A changed GLB must not amber unrelated bodywork.
  return tags.reduce((a,b)=>a+b,0)===254?tags:new Uint8Array(tags.length);
}

export function e60SignalBindings(model){
  const channels=[];
  for(const mesh of model.getObjectsByProperty('isMesh',true)){
    const match=/lod0_(headlight|taillight)([LR])_(textured_reflector|detail_glass_clear)__/.exec(mesh.name);
    if(!match)continue;
    const front=match[1]==='headlight';
    if(match[3]!== (front?'textured_reflector':'detail_glass_clear'))continue;
    const g=mesh.geometry,idx=g.index,uv=g.attributes.uv;if(!uv)continue;
    const side=match[2]==='L'?1:2;
    const marks=Uint8Array.from({length:(idx?.count??uv.count)/3},(_,f)=>{
      if(!front)return side; // complete clear upper rear signal segment, not red brake or reverse.
      let u=0,v=0;for(let j=0;j<3;j++){const i=idx?idx.getX(f*3+j):f*3+j;u+=uv.getX(i)/3;v+=uv.getY(i)/3;}
      return ((u>.040&&u<.238&&v>.133&&v<.492)||(u>.928&&u<1&&v>.192&&v<.272))?side:0;
    });
    const target=wireSignalLens(mesh,marks);if(target)channels.push(target);
  }return channels;
}

export function createCabinLamps(body,signals){
  const illuminated=new Map(),unlit=new Map(),legends=new Map();
  body.traverse(mesh=>{
    if(!mesh.isMesh)return;
    for(const m of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
      if(m&&/^(gauge_emissive|digital_gauge|gauge_needle|M2 original speedometer & tachometer)$/i.test(m.name)&&Number.isFinite(m.emissiveIntensity)&&m.emissiveIntensity>0)illuminated.set(m,m.emissiveIntensity);
      if(m?.userData?.controlLegend){const node=m.controlDimmerNode;legends.set(m,{node,base:m.emissiveIntensity??1});}
      if(/^M2 actual (tachometer|speedometer) needle$/.test(mesh.name)&&m?.isMeshBasicMaterial)unlit.set(m,m.color.clone());
    }
  });
  let brightness=1,legendPower=true,dome=false,amount=0;
  const domeColor=new T.Color(0xffdfbb),domePosition=new T.Vector3(),rgb=new T.Color(),weightedDome=new T.Color();
  return {signals,illuminated,get domeLight(){return dome;},set(left,right,dimmer,domeLight=false,ignitionOn=true){
    dome=domeLight===true;
    for(const s of signals)s.set(left,right);
    const power=ignitionOn!==false;
    if(dimmer===brightness&&power===legendPower)return;
    brightness=dimmer;legendPower=power;
    for(const [m,v] of illuminated)m.emissiveIntensity=v*dimmer;
    for(const [m,c] of unlit)m.color.copy(c).multiplyScalar(dimmer);
    for(const [m,{node,base}] of legends){
      const level=m.userData.ignitionLegend&&!power?0:dimmer;
      if(node)node.value=level;else m.emissiveIntensity=base*level;
    }
  },
  // Reuse the already present, spatially bounded cabin return light.
  // Blend actual incoming light with an equivalent local dome source using
  // the existing bounded emitter. The cabin responds gradually, not a cut;
  // no new light, render variant or global tint. Calls without dt retain
  // the instantaneous diagnostic contract.
  applyDome(light,position,dt){if(!light)return;
    const target=dome?1:0;
    amount=Number.isFinite(dt)?amount+(target-amount)*(-Math.expm1(-12*Math.max(0,Math.min(dt,.1)))):target;
    if(Math.abs(amount-target)<.001)amount=target;
    if(!amount)return;
    if(amount===1){light.position.fromArray(position);light.color.copy(domeColor);light.intensity=.24;return;}
    domePosition.fromArray(position);
    const a=light.intensity*(1-amount),b=.24*amount,total=a+b;
    if(total>1e-8){rgb.copy(light.color).multiplyScalar(a).add(weightedDome.copy(domeColor).multiplyScalar(b)).multiplyScalar(1/total);light.color.copy(rgb);}
    light.position.lerp(domePosition,amount);light.intensity=total;
  },
  dispose(){for(const s of signals)s.dispose();}};
}
