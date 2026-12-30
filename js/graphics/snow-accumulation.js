import * as T from 'three';
import {attribute,uniform,texture,positionLocal,normalLocal,transformNormalToView,materialColor,materialNormal,materialRoughness,materialMetalness,materialEmissive,mix,normalize,dot,vec3,vec4,float,smoothstep,Fn,If,positionView,dFdx,dFdy} from 'three/tsl';
import {ZONES,createBodySnowState,clamp,smooth} from '../environment/snow-state.js';

// The authored model's window UVs and paint atlas overlap. Bake independent
// zone/accessibility weights into actual exterior vertices instead of editing
// those UVs or placing one white mesh over the car. All dimensions below are
// body-local metres (front -Z), and the underlying GLB remains untouched.
export function exteriorSnowPart(mesh,vehicle='m5'){
 const name=String(mesh.name??''),m=mesh.material;
 if(!mesh.isMesh||Array.isArray(m)||!m?.isMeshStandardMaterial||!mesh.geometry?.attributes?.normal)return null;
 if(/interior|seat|steer|wheel|caliper|wiper|dial|needle|optical glass|mirror(?:Left|Right|Middle)|window \/ (?:front|left|right|rear|quarter)/i.test(name))return null;
 if(vehicle==='m2'){
   if(/M2 actual (?:front|rear) lamps|M2 rear lamp cover|M2 window \/ lamp/.test(name))return /rear/.test(name)?'rearLamp':'frontLamp';
   if(/M2 .*paint|M2 .*body|M2 .*exterior|M2 .*Body_Geo|M2 original coloured details/i.test(name)&&!/badge|trim|colour(?:ed)? details/i.test(name))return 'shell';
   return null;
 }
 if(/cockpit_hooda_body__/i.test(name))return 'hood';
 if(/cockpit_mirror[LR]_body__/i.test(name))return 'mirror';
 if(/lod0_(?:headlight|taillight)/i.test(name)&&/detail_glass|head_light|tail_light|glass__/.test(name))return /taillight/i.test(name)?'rearLamp':'frontLamp';
 if(/lod0_(?:trunk|wing)a?_body__/i.test(name))return 'boot';
 if(/lod0_.*_body__/i.test(name))return 'shell';
 return null;
}
export function zoneWeights(part,x,y,z,nx,ny,nz,out=new Float32Array(12)){
 out.fill(0);const side=x<0?-1:1,up=smooth(-.04,.62,ny),outward=smooth(-.12,.62,nx*side);
 if(part==='hood'||part==='boot'){out[part==='hood'?1:2]=smooth(.47,.67,y)*up;return out;}
 if(part==='mirror'){out[11]=up*.70+.14*outward;return out;}
 if(part==='frontLamp'||part==='rearLamp'){
   const dir=part==='frontLamp'?-nz:nz;
   out[part==='frontLamp'?9:10]=.12+.35*smooth(-.15,.70,dir)+.32*up;return out;
 }
 if(part!=='shell')return out;
 // Vertical sides deposit less; wheel arch / rocker geometry receives
 // dirt and slurry even when it is sheltered from direct snowfall.
 const sideIndex=side<0?3:4,archIndex=side<0?5:6,sillIndex=side<0?7:8;
 const roof=smooth(1.04,1.25,y)*up*(1-smooth(.62,.86,Math.abs(x)));
 const hood=(1-smooth(-1.25,-.92,z))*smooth(.43,.64,y)*up;
 const boot=smooth(1.24,1.65,z)*smooth(.49,.75,y)*up;
 const mirror=smooth(.82,.93,Math.abs(x))*smooth(.80,.91,y)*(1-smooth(1.12,1.26,y))*(1-smooth(-.30,-.14,z))*smooth(-.84,-.63,z)*up;
 const upper=Math.max(roof,hood,boot,mirror);
 out[0]=roof;out[1]=hood*(1-roof);out[2]=boot*(1-roof);out[11]=mirror;
 const sideWall=outward*smooth(.53,.82,Math.abs(x))*(1-upper);
 const axleDist=Math.min(Math.abs(z+1.40),Math.abs(z-1.42));
 const arch=(1-smooth(.33,.72,axleDist))*(1-smooth(.52,.79,y))*sideWall;
 const sill=(1-smooth(.18,.37,y))*sideWall*(1-arch*.65);
 out[archIndex]=arch*.90;out[sillIndex]=sill*.88;
 out[sideIndex]=sideWall*(1-Math.max(arch,sill))*.62;
 // Front/rear bumper snow is predominantly spray and low surface exposure,
 // show it only on upward-facing ledges, never the undertray or grill cavity.
 out[1]=Math.max(out[1],(1-smooth(-2.0,-1.7,z))*up*smooth(.32,.54,y)*(.26+.34*smooth(.25,.58,ny)));
 out[2]=Math.max(out[2],smooth(1.79,2.1,z)*up*smooth(.30,.5,y)*.42);
 const sum=out.reduce((a,b)=>a+b,0);if(sum>1)for(let i=0;i<out.length;i++)out[i]/=sum;
 return out;
}

function grit(){
 const size=128,bytes=new Uint8Array(size*size*4),height=new Float32Array(size*size);
 const hash=(x,y)=>{let a=Math.imul(x,0x1f1f1f1f)^Math.imul(y,0x6a09e667);a=Math.imul(a^(a>>>15),0x2c1b3c6d);return ((a^(a>>>12))>>>0)/4294967295;};
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const j=x+y*size,cloud=.5+.24*Math.cos(x*Math.PI/16+.6*Math.sin(y*Math.PI/12))+.17*Math.sin(y*Math.PI/16+x*Math.PI/32);
   height[j]=clamp(cloud*.58+.34*hash(x,y)+.12*hash(x>>2,y>>2));
 }
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const i=x+y*size,j=i*4;
   const du=(height[(x+1)%size+y*size]-height[(x+size-1)%size+y*size])*.72;
   const dv=(height[x+((y+1)%size)*size]-height[x+((y+size-1)%size)*size])*.72;
   bytes[j]=Math.round(255*height[i]);bytes[j+1]=Math.round(127.5*(1+du));bytes[j+2]=Math.round(127.5*(1+dv));bytes[j+3]=255;
 }
 const tex=new T.DataTexture(bytes,size,size);tex.name='Exterior snow / clumps and tangent slopes';tex.colorSpace=T.NoColorSpace;
 tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;tex.generateMipmaps=true;tex.needsUpdate=true;return tex;
}

export function createBodySnowKit(body,{vehicleId='m5',brakeMaterials=null,airTemperature=-7,classify=exteriorSnowPart}={}){
 const state=createBodySnowState({airTemperature}),profile=uniform(1),map=grit(),entries=[];
 const totals=new Uint32Array(12),rot=new T.Matrix4(),inv=new T.Matrix4(),normalMatrix=new T.Matrix3(),p=new T.Vector3(),n=new T.Vector3(),weights=new Float32Array(12);
 const channels=Array.from({length:4},()=>Array.from({length:3},()=>uniform(new T.Vector4())));
 const names=['snowWeightsA','snowWeightsB','snowWeightsC'];
 function refresh(){
   const arrays=[state.coverage,state.thickness,state.wetness,state.dirt];
   for(let c=0;c<4;c++)for(let row=0;row<3;row++){
     const a=arrays[c],i=row*4;
     if(c===1)channels[c][row].value.set(a[i]/ZONES[i].max,a[i+1]/ZONES[i+1].max,a[i+2]/ZONES[i+2].max,a[i+3]/ZONES[i+3].max);
     else channels[c][row].value.set(a[i],a[i+1],a[i+2],a[i+3]);
   }
 }
 body.updateWorldMatrix(true,true);inv.copy(body.matrixWorld).invert();
 body.traverse(mesh=>{
   const part=classify(mesh,vehicleId);if(!part)return;
   const geom=mesh.geometry,positions=geom.attributes.position,normals=geom.attributes.normal;
   rot.multiplyMatrices(inv,mesh.matrixWorld);normalMatrix.getNormalMatrix(rot);
   const attrs=Array.from({length:3},()=>new Float32Array(positions.count*4));let exposed=0;
   // Do not change any original UVs or geometric positions. One batch of
   // tiny attributes applies to the actual existing shell, preserving LOD.
   for(let i=0;i<positions.count;i++){
     p.fromBufferAttribute(positions,i).applyMatrix4(rot);n.fromBufferAttribute(normals,i).applyMatrix3(normalMatrix).normalize();
     zoneWeights(part,p.x,p.y,p.z,n.x,n.y,n.z,weights);
     let sum=0;for(let j=0;j<12;j++){const v=weights[j];attrs[j>>2][i*4+(j&3)]=v;if(v>.1)totals[j]++;sum+=v;}if(sum>.01)exposed++;
   }
   if(!exposed)return;
   for(let i=0;i<3;i++)geom.setAttribute(names[i],new T.BufferAttribute(attrs[i],4));
   const original=mesh.material,m=original.isMeshPhysicalMaterial?new T.MeshPhysicalNodeMaterial():new T.MeshStandardNodeMaterial();
   (original.isMeshPhysicalMaterial?T.MeshPhysicalMaterial:T.MeshStandardMaterial).prototype.copy.call(m,original);
   const W=names.map(name=>attribute(name,'vec4'));
   const stateNode=i=>dot(W[0],channels[i][0]).add(dot(W[1],channels[i][1])).add(dot(W[2],channels[i][2])).clamp(0,1);
   const cover=stateNode(0),thick=stateNode(1),moist=stateNode(2),mud=stateNode(3);
   const metric=positionLocal.mul(5.5),N=normalLocal,b=N.mul(N);
   // Keep only the low-frequency coverage on distant LODs. A real branch
   // skips all three triplanar fetches on distant/eco fragments; explicit
   // gradients are computed before non-uniform flow control on both backends.
   const detail=float(1).sub(smoothstep(12,28,positionView.length())).mul(profile);
   const field=Fn(()=>{
     const dx=dFdx(metric).toVar(),dy=dFdy(metric).toVar(),result=vec4(.50,0,0,0).toVar();
     If(detail.greaterThan(.001),()=>{
       const a=texture(map,metric.yz).grad(dx.yz,dy.yz).toVar();
       const d=texture(map,metric.zx).grad(dx.zx,dy.zx).toVar();
       const c=texture(map,metric.xy).grad(dx.xy,dy.xy).toVar();
       const slope=t=>t.gb.mul(2).sub(1);
       const delta=vec3(0,slope(a)).mul(b.x).add(vec3(slope(d).y,0,slope(d).x).mul(b.y)).add(vec3(slope(c),0).mul(b.z));
       result.assign(vec4(a.r.mul(b.x).add(d.r.mul(b.y)).add(c.r.mul(b.z)),delta));
     });
     return result;
   })().toVar();
   const clump=mix(.50,field.x,detail); 
   const threshold=clump.mul(.72).add(.12);
   // Area coverage, not intermediate full-panel metallic. Most pixels are
   // pure snow dielectric or pure original paint; narrow filtered boundaries
   // blend their BRDF inputs and retain the authored normal/roughness maps.
   let snow=mix(cover,smoothstep(threshold.sub(.075),threshold.add(.075),cover.mul(1.12)),detail);
   const lamp=part==='frontLamp'||part==='rearLamp';if(lamp)snow=snow.mul(.38);
   const clean=vec3(.69,.718,.746).mul(float(1).sub(moist.mul(.16)));
   const powder=mix(clean,vec3(.29,.267,.235),mud.mul(.82)).mul(clump.mul(.10).add(.95));
   m.colorNode=mix(original.colorNode??materialColor.rgb,powder,snow);
   m.metalnessNode=mix(original.metalnessNode??materialMetalness,float(0),snow);
   m.roughnessNode=mix(original.roughnessNode??materialRoughness,clump.mul(.10).add(.82).sub(moist.mul(.20)).clamp(.65,.94),snow);
   const snowNormal=normalize(transformNormalToView(N.add(field.yzw.mul(thick.mul(.17).add(.11)).mul(detail))));
   m.normalNode=normalize(mix(original.normalNode??materialNormal,snowNormal,snow));
   // Preserve original light power and the actual headlamp rig. Modest local
   // melt/deposit can dull a lens; never turn off the beam or brake lamps.
   if(lamp)m.emissiveNode=(original.emissiveNode??materialEmissive).mul(float(1).sub(snow.mul(.30)));
   for(const name of ['aoNode','opacityNode','emissiveNode'])if(!m[name]&&original[name])m[name]=original[name];
   m.name=original.name+' / settling snow';mesh.material=m;entries.push({mesh,original,m,geom,part});
   if(brakeMaterials?.has?.(original))brakeMaterials.add(m);
   else if(Array.isArray(brakeMaterials)&&brakeMaterials.includes(original))brakeMaterials.push(m);
 });
 refresh();let disposed=false;
 return {state,update(dt,s,climate,sampleDepth){if(disposed)return false;const changed=state.advance(dt,s,climate,sampleDepth);if(changed)refresh();return changed;},
   setQuality(q){profile.value=q==='eco'?0:q==='balanced'?.64:1;},
   serialize:state.serialize,restore(snapshot){const ok=state.restore(snapshot);if(ok)refresh();return ok;},
   get diagnostics(){return {surfaces:entries.length,zones:Object.fromEntries(ZONES.map((z,i)=>[z.id,{vertices:totals[i],thickness:state.thickness[i],coverage:state.coverage[i],wetness:state.wetness[i],temperature:state.temperature[i]}])),updates:state.updates};},
   dispose(){if(disposed)return;disposed=true;for(const e of entries){if(e.mesh.material===e.m)e.mesh.material=e.original;for(const name of names)e.geom.deleteAttribute(name);if(brakeMaterials?.delete)brakeMaterials.delete(e.m);else if(Array.isArray(brakeMaterials)){const k=brakeMaterials.indexOf(e.m);if(k>=0)brakeMaterials.splice(k,1);}e.m.dispose();}map.dispose();}
 };
}
