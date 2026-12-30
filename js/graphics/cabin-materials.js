import * as T from 'three';
import {lights} from 'three/tsl';
import {Fn,If,mrt,attribute,modelViewMatrix,cameraProjectionMatrix,min,positionLocal,normalLocal,transformNormalToView,materialColor,materialNormal,materialRoughness,materialSheen,materialSheenRoughness,sin,texture,uv,uniform,smoothstep,float,vec2,vec3,screenUV,viewportTexture,mix,normalView,positionViewDirection,abs,refract,normalize,dot,positionWorld,cameraViewMatrix,vec4} from 'three/tsl';
import {createWindshieldWeather,createLivePaneWeather,makePaneDetail,makeWaterLenses,glassLiquidAvailability,glassMoistureSupply} from './glass-weather.js';
import {createGlassSnowMask} from './glass-snow-mask.js';

const sat=x=>Math.max(0,Math.min(1,x));

// Neither the driver's eyes nor the chase camera look through a forest's
// worth of air to reach the car. Inside the shell, the window returns and
// dome light already account for the openings. Keep road lighting on paint.
export function prepareVehicleLighting(scene,vehicle){
  const {body,wheels,arms,freshener}=vehicle;
  const sky=scene.children.filter(l=>l.isHemisphereLight||l.isDirectionalLight);
  const cabinSources=body.getObjectsByProperty('isPointLight',true);
  const cabin=lights([...sky,...cabinSources]);
  // The upper console and anthracite felt receive the same two physical
  // aperture sources; their differing absorption/BRDF limits the return.
  const paint=lights([...sky,...scene.children.filter(l=>l.name==='Roadside light pool')]);
  function shade(mesh,inside){
    if(!mesh.isMesh)return;
    for(const m of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
      if(!m)continue;
      m.fog=false;
      if(inside)refineDriverSurface(m);else refineExteriorFinish(m);
      if(m.isMeshStandardMaterial||m.isMeshStandardNodeMaterial)m.lightsNode=inside?cabin:paint;
      // Coplanar printed decals and stitches have no second surface.
      if(inside&&m.transparent&&m.side===T.DoubleSide)m.forceSinglePass=true;
    }
  }
  // The bonnet, mirror shells, windows and pillars remain visible from
  // the seat. Everything below them is occluded even at full head turn.
  const outside=o=>{if(o.isMesh)o.layers.set(1);};
  for(const wheel of wheels??[])wheel?.steerPivot?.traverse(outside);
  body.traverse(o=>{
    if(!o.isMesh)return;
    if(/^(?:bmw_m5_09_lod0_(?:bumper|headlight|taillight|glass[LR][HT]L|skirt|exhaust|undercarriage)|M2 (?:actual (?:front|rear) lamps|rear lamp cover|light details))/.test(o.name))outside(o);
    shade(o,!!o.material?.userData?.cabinFinish||/^(?:NightDrive \/ on-board|bmw_m5_09_cockpit_(?:interior|steering|seat|fuel|speed|tach)|M2 (?:actual interior|steering|original instrument|seat))/.test(o.name));
  });
  const interior=o=>shade(o,true);
  freshener?.traverse(interior);
  arms?.pivot?.traverse?.(interior);
  return interior;
}
const smooth=(a,b,x)=>{const t=sat((x-a)/(b-a));return t*t*(3-2*t);};
// Correct only identifiable native finish material names. Retain all original
// colour/normal channels (including settling snow's BRDF blend on the bonnet).
// Matte rubber and real automotive clearcoat must not share a mirror-gloss
// lobe. This adjusts the existing material scalars, adds no extra pass.
export function refineExteriorFinish(m){
  if(!m?.isMeshStandardMaterial&&!m?.isMeshStandardNodeMaterial)return;
  const name=m.name.replace(/ \/ settling snow$/, '');
  if(name==='body'||/BMW_M2Competition_2018Paint_Material1/i.test(name)){
    m.roughness=Math.max(m.roughness,name==='body'?.19:.17);
    if(name==='body')m.metalness=Math.min(m.metalness,.42);
  }else if(name==='tire'||name==='rubber_trim'){
    m.roughness=Math.max(m.roughness,.74);m.metalness=0;
    if(name==='rubber_trim'&&!m.map&&m.color?.r===0&&m.color.g===0&&m.color.b===0)m.color.setRGB(.012,.012,.013);
  }else if(name==='chrome')m.roughness=Math.max(m.roughness,.14);
}
function refineDriverSurface(m){
  if(m?.name==='Matte natural skin'&&m.isMeshStandardMaterial){
    // Native painted albedo and normal keep pores and knuckles. A small,
    // broad dielectric lobe is more faithful than fully chalk-matte skin.
    m.roughness=Math.min(m.roughness,.80);m.metalness=0;
  }
}
function hash(x,y){
  let h=Math.imul(x|0,0x1f1f1f1f)^Math.imul(y|0,0x6a09e667);
  h=Math.imul(h^(h>>>15),0x2c1b3c6d);return ((h^(h>>>12))>>>0)/4294967295;
}
function makeData(bytes,w,h,name,{tile=false,repeat=1}={}){
  const t=new T.DataTexture(bytes,w,h,T.RGBAFormat);
  t.name=name;t.colorSpace=T.NoColorSpace;t.generateMipmaps=true;
  t.magFilter=T.LinearFilter;t.minFilter=T.LinearMipmapLinearFilter;
  if(tile){t.wrapS=t.wrapT=T.RepeatWrapping;t.repeat.set(repeat,repeat);}
  t.needsUpdate=true;return t;
}
// Periodic, jittered grain cells. Height continuity and the coarser uneven
// creasing matter as microgrooves survive filtering in the driver view.
function cells(x,y,period){
  const ix=Math.floor(x),iy=Math.floor(y),mask=period-1;let first=9,second=9;
  for(let j=iy-1;j<=iy+1;j++)for(let i=ix-1;i<=ix+1;i++){
    const a=i&mask,b=j&mask,d=(x-i-.12-.76*hash(a,b))**2+(y-j-.12-.76*hash(a+71,b))**2;
    if(d<first){second=first;first=d;}else if(d<second)second=d;
  }
  return smooth(0,.42,second-first);
}
// Periodic, smooth lattice noise. Several independently seeded octave fields
// deform the grain rather than stamping the same Voronoi pebble or checker.
// This is an authored procedural PBR tile, generated once per finish.
function finishNoise(x,y,period,seed){
  const ix=Math.floor(x),iy=Math.floor(y),mask=period-1;
  const a=x-ix,b=y-iy,u=a*a*(3-2*a),v=b*b*(3-2*b);
  const q=(i,j)=>hash((i&mask)+seed*31,(j&mask)+seed*73);
  const lo=q(ix,iy)*(1-u)+q(ix+1,iy)*u,hi=q(ix,iy+1)*(1-u)+q(ix+1,iy+1)*u;
  return lo*(1-v)+hi*v;
}
// Tileable tangent-space grain and coupled finish density. RGB is a true
// normal map; alpha carries the differently compressed/open pore density.
// The same three existing triplanar fetches drive normal, dye, roughness
// and micro-cavity. No extra shader texture sampler/pass is introduced.
function makeFinish(finish){
  const n=256,normal=new Uint8Array(4*n*n),rough=new Uint8Array(4*n*n),cavity=new Uint8Array(4*n*n);
  const height=new Float32Array(n*n),density=new Float32Array(n*n);
  const noise=(x,y,k,id)=>finishNoise(x*k/n,y*k/n,k,id);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const grain=hash(x+311,y+173)-.5;
    // Broad compressed/exposed areas span several pores; the domain warp
    // creates creases of variable width instead of constant polygon islands.
    const p0=noise(x,y,4,9),p1=noise(x,y,8,17),patch=.64*p0+.36*p1;
    const warpU=(noise(x,y,8,31)-.5)*1.6,warpV=(noise(x,y,8,43)-.5)*1.5;
    const marrow=noise(x,y,16,19),micro=noise(x,y,64,23);
    let h;
    if(finish==='leather'){
      const pore=cells(x/8+warpU,y/8+warpV,32);
      const crease=cells(x/32+warpU*.34,y/32+warpV*.34,8);
      const small=cells(x/4+warpV*.9,y/4-warpU*.9,64);
      const pressure=.72+.40*patch;
      // Large soft wrinkles intersect finer irregular pores. Pressed areas
      // have a lower relief and a continuous attenuation, not a hard decal.
      h=.16+pressure*(.43*pore+.24*crease+.13*small)+.055*marrow+.028*grain;
    }else if(finish==='fabric'){
      const u=x*Math.PI/4+warpU*.60,v=y*Math.PI/4+warpV*.78;
      // Uneven warp/weft and irregular low-frequency felt nap. The roof
      // retains a soft fibre field at grazing angles, no hard tiled grid.
      const strand=.76+.24*noise(x,y,32,33);
      h=.34+strand*(.13*Math.cos(2*u)+.115*Math.cos(2*v)+.075*Math.sin(u+v))
        +.24*patch+.065*micro+.040*grain;
    }else{
      // Vinyl/tooling texture: pressed matte islands plus finer stippled
      // depressions, not the deep cracked grain of upholstery leather.
      const pore=cells(x/8+.57*warpU,y/8+.57*warpV,32);
      const fine=cells(x/4+warpV,y/4-warpU,64);
      h=.15+.36*pore+.17*fine+.20*patch+.055*marrow+.030*grain;
    }
    const i=x+y*n;height[i]=sat(h);
    // Correlated, but not identical to geometric height: compression and
    // material density matter to dye/roughness as well as pore topography.
    density[i]=sat(.74*height[i]+.23*patch+.03*micro+.04);
  }
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const i=x+y*n,p=4*i;
    const relief=finish==='fabric'?2.15:finish==='leather'?2.80:2.16;
    const dx=(height[(x+1)%n+y*n]-height[(x+n-1)%n+y*n])*relief;
    const dy=(height[x+((y+1)%n)*n]-height[x+((y+n-1)%n)*n])*relief;
    const len=Math.hypot(dx,dy,1);
    normal[p]=127.5*(1-dx/len);normal[p+1]=127.5*(1-dy/len);normal[p+2]=127.5*(1+1/len);normal[p+3]=Math.round(255*density[i]);
    const grain=Math.round(255*sat(.63+.32*density[i]));rough[p]=rough[p+1]=rough[p+2]=grain;rough[p+3]=255;
    const adjacent=(height[(x+1)%n+y*n]+height[(x+n-1)%n+y*n]+height[x+((y+1)%n)*n]+height[x+((y+n-1)%n)*n])*.25;
    const oc=Math.round(255*(1-Math.min(.25,Math.max(0,adjacent-height[i])*.65)));
    cavity[p]=cavity[p+1]=cavity[p+2]=oc;cavity[p+3]=255;
  }
  const opts={tile:true,repeat:1};
  const maps={normal:makeData(normal,n,n,finish+' / pore normals + finish density',opts),rough:makeData(rough,n,n,finish+' / roughness',opts),cavity:makeData(cavity,n,n,finish+' / baked micro-cavity',opts)};
  for(const t of Object.values(maps))t.anisotropy=4;
  return maps;
}

export function sampleWindshieldFilm(u,v,{width=1.36,height=.80,sweeps=[]}={},includeFrost=false){
  const edge=Math.min(u,1-u,v,1-v),x=Math.floor(u*255),y=Math.floor(v*127);
  const grain=hash(x,y),patch=hash(x>>3,y>>3);
  const perimeter=1-smooth(.012,.14,edge+.016*Math.sin(u*19+.65*Math.sin(v*27))+.006*Math.sin(v*48));
  const streaks=.5+.5*Math.sin((u*118+v*13)*Math.PI*2);
  let covered=0,threshold=1,arc=0;
  for(const s of sweeps){
    const dx=u*width-s.x,dy=v*height-s.y,rad=Math.hypot(dx,dy),angle=Math.atan2(dy,dx);
    const w=smooth(s.inner-.018,s.inner+.018,rad)*(1-smooth(s.outer-.018,s.outer+.018,rad))
      *smooth(s.start-.05,s.start+.05,angle)*(1-smooth(s.end-.045,s.end+.05,angle));
    if(w>covered){
      covered=w;threshold=sat((angle-s.start)/(s.end-s.start));
      const groove=.5+.5*Math.cos(rad*490+.9*Math.sin(angle*5));
      arc=groove**10;
    }
  }
  // Persistent crystalline edges; in a wiped sector only hairline arcs
  // remain. The movable part is fine salt spray, never opaque snow.
  const frost=perimeter*(.037+.16*(.28+ .72*grain**2)*(.72+.28*patch))*(1-.89*covered);
  const clear=.004+.003*streaks, arcs=.016*arc*covered;
  const deposit=covered*(.005+.028*grain**5+.015*perimeter);
  const field=[sat(frost+clear+arcs),sat(deposit),threshold];
  if(includeFrost)field.push(sat(frost));return field;
}
function sweepData(layout){
  const w=256,h=128,bytes=new Uint8Array(4*w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const p=(y*w+x)*4,s=sampleWindshieldFilm((x+.5)/w,(y+.5)/h,layout,true);
    bytes[p]=Math.round(s[0]*255);bytes[p+1]=Math.round(s[1]*255);bytes[p+2]=Math.round(s[2]*255);bytes[p+3]=Math.round(s[3]*255);
  }
  return makeData(bytes,w,h,'Glass / frost, removable spray and blade arrival');
}
function projectUV(source,right,up){
  const geom=source.clone(),pos=geom.getAttribute('position'),p=new T.Vector3(),arr=new Float32Array(pos.count*2);
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for(let i=0;i<pos.count;i++){
    p.fromBufferAttribute(pos,i);const x=p.dot(right),y=p.dot(up);arr[2*i]=x;arr[2*i+1]=y;
    minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
  }
  for(let i=0;i<pos.count;i++){arr[2*i]=(arr[2*i]-minX)/Math.max(.0001,maxX-minX);arr[2*i+1]=(arr[2*i+1]-minY)/Math.max(.0001,maxY-minY);}
  geom.setAttribute('uv',new T.BufferAttribute(arr,2));return geom;
}

// Scene-linear surface constants. Dielectrics use the standard GGX F0=0.04
// (IOR 1.5); never increase specular to make a dark cabin legible.
// Coordinates and texture density in this kit are in metres.
export const cabinFinishes=Object.freeze({
  dash:   {rough:.53,metal:0,grain:'plastic',hz:17.5,bump:.30,tint:.023,ibl:.57},
  leather:{rough:.49,metal:0,grain:'leather',hz:13.0,bump:.34,tint:.012,ibl:.63},
  door:   {rough:.63,metal:0,grain:'leather',hz:14.0,bump:.34,tint:.012,ibl:.44},
  plastic:{rough:.60,metal:0,grain:'plastic',hz:19.2,bump:.26,tint:.007,ibl:.43},
  gloss:  {rough:.32,metal:0,grain:null,    hz:1,   bump:0,  tint:0,   ibl:.51},
  metal:  {rough:.35,metal:.93,grain:null,  hz:1,   bump:0,  tint:0,   ibl:.68},
  fabric: {rough:.94,metal:0,grain:'fabric',hz:18.8,bump:.30,tint:.004,ibl:.24},
  trim:   {rough:.72,metal:0,grain:null,    hz:1,   bump:0,  tint:.003,ibl:.40},
});
// The conversion to indexed glTF duplicates some vertices at UV/normal
// seams. Weld *only shading normals* at a measured coincidence: continuous
// upholstery and curved moulding gain one coherent highlight; true corners,
// seams with unrelated UVs and hard moulded borders are retained. The source
// position/index/UV arrays and all material masks remain byte-identical.
export function reconcileCabinNormals(geometry,{angleDegrees=29,positionEpsilon=.00004,uvEpsilon=.018}={}){
  const p=geometry?.getAttribute('position'),n=geometry?.getAttribute('normal'),uv=geometry?.getAttribute('uv');
  if(!p||!n||p.count!==n.count)return 0;
  const original=n.clone(),groups=new Map(),normal=new T.Vector3(),candidate=new T.Vector3(),mean=new T.Vector3();
  for(let i=0;i<p.count;i++){
    const k=Math.round(p.getX(i)/positionEpsilon)+','+Math.round(p.getY(i)/positionEpsilon)+','+Math.round(p.getZ(i)/positionEpsilon);
    let list=groups.get(k);if(!list)groups.set(k,list=[]);list.push(i);
  }
  const limit=Math.cos(T.MathUtils.degToRad(angleDegrees));let corrected=0;
  for(const list of groups.values()){
    if(list.length<2)continue;
    for(const i of list){
      normal.fromBufferAttribute(original,i).normalize();mean.copy(normal);let count=1;
      for(const j of list){
        if(i===j||uv&&(Math.abs(uv.getX(i)-uv.getX(j))>uvEpsilon||Math.abs(uv.getY(i)-uv.getY(j))>uvEpsilon))continue;
        candidate.fromBufferAttribute(original,j).normalize();const cosine=normal.dot(candidate);
        if(cosine<limit||cosine>.99998)continue;
        const weight=.55+.45*smooth(limit,.965,cosine);
        mean.addScaledVector(candidate,weight);count+=weight;
      }
      if(count<=1)continue;
      mean.normalize();if(normal.dot(mean)>.9999999)continue;
      n.setXYZ(i,mean.x,mean.y,mean.z);corrected++;
    }
  }
  if(corrected)n.needsUpdate=true;return corrected;
}

// The M2 interior source has a metallic master shader across its entire
// grayscale atlas, unlike the E60's independent material swatches. Preserve
// its effective diffuse contribution when converting dark dye to a dielectric;
// only neutral middle-gray authored trim keeps a metal BRDF. White lettering,
// bright icons and coloured badges remain non-metallic. No scene gains.
export function sourceInteriorReflectance(material,kind){
  return material?.normalMap&&material?.map&&material.metalness>.48&&['dash','door','leather','plastic','fabric'].includes(kind)?material.metalness:0;
}
export function createCabinSurfaceKit(streetLights=[],{environment=null,environmentIntensity=1}={}){
  const lamps=streetLights.map(l=>({position:uniform(l.position),color:uniform(l.color),
    power:uniform(1).onRenderUpdate(()=>l.visible?l.intensity/220:0)}));
  const fb=new T.FramebufferTexture();fb.minFilter=fb.magFilter=T.LinearFilter;
  fb.generateMipmaps=false;fb.type=T.HalfFloatType;fb.colorSpace=T.LinearSRGBColorSpace;
  const background=viewportTexture(screenUV,null,fb);
  const finishes=new Map(),clones=new Map(),glasses=[],sides=[],slipstream=uniform(.2);
  const weatherFrame={quality:'balanced',speed:0,frostVisible:true};let winterClimate=null,winterWarm=0;
  // One presentation uniform affects all frost-bearing optical paths. It
  // does not modify the accumulating mask or the real wiper/defrost state.
  const frostVisibility=uniform(1).setName('nightDriveGlassFrost');
  let profile=null,external=false;
  function tuneSurface(material,kind='trim',aperture='open',baked=false){
    if(!material?.isMeshStandardMaterial)return material;
    let variants=clones.get(material);if(!variants){variants=new Map();clones.set(material,variants);}
    const key=kind+':'+aperture+':'+baked;
    if(variants.has(key))return variants.get(key);
    // An actual cloth sheen lobe responds to incident light at grazing angles:
    // black headlining does not emit, while a lamp can pick up the fabric edge.
    const woven=kind==='fabric'&&!material.transparent;
    const m=woven?new T.MeshPhysicalNodeMaterial():new T.MeshStandardNodeMaterial();
    T.MeshStandardMaterial.prototype.copy.call(m,material);
    if(woven){m.sheen=aperture==='headliner'?.10:.40;m.sheenRoughness=.94;m.sheenColor.setRGB(.13,.13,.13);
      if(aperture==='headliner')m.specularIntensity=.30;}
    variants.set(key,m);
    // Keep baked albedo details, normals, original texture transforms and any
    // authored roughness map. This clone never edits shared exterior material.
    const f0=cabinFinishes[kind]??cabinFinishes.trim;
    const leather=f0.grain==='leather',grain=Boolean(f0.grain),sourceMetal=sourceInteriorReflectance(material,kind);
    // M2's single interior master shader exports every surface with metal
    // factors >=.62; neither upholstery nor molded roof ABS is chrome.
    const m2Finish=sourceMetal>0;
    if(m2Finish&&woven&&aperture==='headliner'){m.specularIntensity=.18;m.sheen=.075;}
    m.userData.cabinFinish=kind;m.userData.cabinAperture=aperture;m.roughness=f0.rough;m.metalness=f0.metal;
    if(f0.tint&&!grain){
      // Measured atlas samples on these surfaces are neutral (12,11,12),
      // not wood. Preserve printed albedo and locally lift only the dyed black
      // material's diffuse reflectance; no baked shine, scene-wide tint or exposure.
      const dyed=materialColor.rgb.mul(1-f0.tint).add(vec3(f0.tint*.985,f0.tint,f0.tint*1.015));
      // glTF BLEND decals (e.g. printed legends and stitching) carry coverage
      // in baseColorTexture.a, not alphaMap. r188 promotes a vec3 colorNode
      // to vec4(rgb,1), silently filling every transparent texel. Keep the
      // original coverage; opacity/alphaMap still apply once in NodeMaterial.
      m.colorNode=m.transparent&&m.map?vec4(dyed,materialColor.a):dyed;
    }
    if(environment){m.envMap=environment;m.envMapIntensity=environmentIntensity*f0.ibl;}
    for(const t of [m.map,m.normalMap,m.roughnessMap])if(t)t.anisotropy=8;
    // Diffuse sky and the environment probe see only a small solid angle
    // through the windows. The headliner, shaded side of the wheel and
    // deep console return less ambient than exposed door/dash top edges.
    // Analytic lights and the light escaping through an open window still
    // illuminate these materials normally; this is indirect AO, not a
    // screen mask, an exposure lift/crush, or a multiplier on the beauty.
    // The snow-lit edges in the cold reference are upper, upward-facing
    // sill/dash surfaces. Limit a real dye/finish variant to those same
    // model-space surfaces. Keep the opaque headliner, seat, lower door,
    // console and wheel at the original dark reflectance.
    const nearSill=aperture==='cabin'&&['door','dash','plastic'].includes(kind);
    const exposedTop=nearSill?smoothstep(.15,.80,normalLocal.y)
      .mul(smoothstep(.70,.90,positionLocal.y))
      .mul(kind==='dash'?float(1):smoothstep(.50,.75,abs(positionLocal.x))):float(0);
    let windowAccess=float(1);
    if(aperture!=='open'){
      const top=smoothstep(-.15,.85,normalLocal.y);
      const side=smoothstep(.52,.79,abs(positionLocal.x));
      if(aperture==='headliner')windowAccess=float(.18).add(side.mul(.18));
      else if(aperture==='rim')windowAccess=float(.36).add(top.mul(.27));
      else windowAccess=float(.30).add(top.mul(.21)).add(side.mul(.32));
      if(nearSill)windowAccess=windowAccess.add(exposedTop.mul(.12)).min(1);
    }
    if(grain){
      const key=f0.grain;
      if(!finishes.has(key))finishes.set(key,makeFinish(key));
      const f=finishes.get(key);
      // Metric projections in the original GLB part coordinates. The
      // tiny atlas islands are used only for the authored print and tint.
      // Felt/nap clusters on a roof are larger than the tightly grained
      // seats, still measured in body metres. Do not upscale individual
      // cloth beyond a few millimetres or turn a pillar into sandpaper.
      const p=positionLocal.mul(aperture==='headliner'?f0.hz*.77:f0.hz);
      const n=normalLocal,weights=n.mul(n);
      const a=texture(f.normal,p.yz),b=texture(f.normal,p.zx),c=texture(f.normal,p.xy);
      const structure=a.a.mul(weights.x).add(b.a.mul(weights.y)).add(c.a.mul(weights.z));
      // Metric, aperiodic mesoscopic pigment/finish variation, wavelengths
      // roughly 60–180 mm. Independent phase fields avoid tile repetitions
      // across broad door panels/dash and introduce no extra map fetch.
      const q=positionLocal;
      const broad=sin(dot(q,vec3(46,27,17)).add(sin(dot(q,vec3(17,21,31))).mul(.9))).mul(.50)
        .add(sin(dot(q,vec3(-21,57,38))).mul(.32)).add(sin(dot(q,vec3(91,-13,45))).mul(.18));
      const slopes=t=>t.xy.mul(2).sub(1);
      const delta=vec3(0,slopes(a)).mul(weights.x).add(vec3(slopes(b).y,0,slopes(b).x).mul(weights.y))
        .add(vec3(slopes(c),0).mul(weights.z));
      m.metalness=0;
      // Metric relief adds tangent microfacets; preserve the authored M2
      // normal field rather than replacing it with procedural plastic.
      const lateral=delta.sub(n.mul(dot(n,delta)));
      const m2Roof=m2Finish&&kind==='plastic'&&aperture==='cabin'?smoothstep(1.09,1.21,positionLocal.y):float(0);
      const m2Door=m2Finish&&kind==='door';
      // Preserve the actual atlas normal field, but soften its exaggerated
      // pore/edge detail on the F87 seat-side vinyl and upper ABS.
      const relief=transformNormalToView(n.add(lateral.mul(broad.mul(.12).add(1).mul(f0.bump*(m2Door?.58:1)).mul(float(1).sub(m2Roof.mul(.55))))));
      if(!m.normalMap&&!m.bumpMap){
        m.normalMap=f.normal;m.normalScale.setScalar(f0.bump);m.normalNode=normalize(relief);
      }else if(m2Finish){
        const nativeWeight=(m2Door?float(.56):float(1)).mul(float(1).sub(m2Roof.mul(.65))).mul(aperture==='headliner'?.62:1);
        m.normalNode=normalize(mix(transformNormalToView(n),materialNormal,nativeWeight).add(relief.sub(transformNormalToView(n)).mul(.65)));
      }else m.normalNode=normalize(materialNormal.add(relief.sub(transformNormalToView(n)).mul(.78)));
      // Retain an authored roughness atlas (notably the M2), modulating
      // its original sampler rather than replacing it with a uniform value.
      // Smaller variations keep broad leather highlights soft and avoid a
      // gold-looking, polished strip at the driver window.
      const roughBase=m.roughnessMap?materialRoughness:float(m.roughness);
      // Native E60 uses the same plastic atlas for the roof switch housing
      // and the dashboard. The roof housing is satin dark molded ABS, not
      // the exposed dashboard vinyl. Select the actual model-space roof
      // portion (no screen mask, no lighting or albedo on switch legends).
      const upperHousing=kind==='plastic'&&material.name==='plastic'&&aperture==='cabin'?smoothstep(1.045,1.135,positionLocal.y):m2Roof;
      if(!m.roughnessMap)m.roughnessMap=f.rough;
      const worn=kind==='door'||kind==='dash'?smoothstep(.15,.83,n.y).mul(kind==='door'?.055:.038):float(0);
      m.roughnessNode=structure.sub(.56).mul(leather?.43:f0.grain==='fabric'?.18:.30).add(broad.mul(leather?.060:.045))
        .add(roughBase).add(upperHousing.mul(.24)).add(m2Door?.17:0).sub(worn).sub(exposedTop.mul(kind==='door'?.045:kind==='dash'?.040:.035)).clamp(.35,1);
      if(m2Finish)m.roughnessNode=m.roughnessNode.max(m2Roof.mul(.86));
      if(woven){
        // The existing cloth sheen follows irregular nap density rather
        // than treating the entire roof/seat as one uniform glossy sheet.
        m.sheenNode=materialSheen.mul(structure.mul(.64).add(.68).add(broad.mul(.16)).clamp(.65,1.35));
        m.sheenRoughnessNode=materialSheenRoughness.add(structure.sub(.56).mul(.14)).clamp(.76,1);
      }
      // Preserve source dye/print; the pore field modulates diffuse absorption
      // at measured millimetre scales. The tiny black atlas swatches do not
      // justify raising every dark dielectric by seven times in linear light.
            let dye=materialColor.rgb;
      if(sourceMetal>0){
        const luma=dot(dye,vec3(.2126,.7152,.0722));
        const chroma=dye.r.max(dye.g).max(dye.b).sub(dye.r.min(dye.g).min(dye.b));
        const neutral=float(1).sub(smoothstep(.025,.11,chroma));
        // M2 atlas: near-black plastic/vinyl source swatches are mostly
        // 26--58 sRGB; middle-grey inlay/brightwork uses a separate glint.
        const bright=smoothstep(m2Door?.105:.042,m2Door?.20:.13,luma).mul(float(1).sub(smoothstep(.44,.67,luma))).mul(neutral).mul(float(1).sub(m2Roof));
        const dyeLoss=float(1).sub(smoothstep(.045,.15,luma)).mul(sourceMetal);
        dye=dye.mul(float(1).sub(dyeLoss));
        if(kind!=='fabric'&&kind!=='leather'){
          // Real aluminum controls/handles retain their metal lobe; use satin
          // roughness rather than turning plastic rim edges into chrome.
          m.metalnessNode=bright.mul(sourceMetal);
          m.roughnessNode=m.roughnessNode.add(bright.mul(kind==='plastic'?.14:.06)).clamp(.35,1);
        }
      }
      const dyed=dye.mul(1-f0.tint).add(vec3(f0.tint));
      // Black exposed vinyl/leather is still only a few percent reflective
      // in linear light. Raise its real diffuse albedo, never add emission
      // or a highlight on source pixels whose material is absent.
      const upperDye=exposedTop.mul(kind==='door'?(m2Door?.009:.023):kind==='dash'?.059:.015);
      let pigmented=dyed.add(vec3(1).sub(dyed).mul(upperDye));
      // Native headliner atlas uses a tiny flat near-black swatch. Real
      // anthracite felt has a neutral absorbing base (rather than shiny
      // amber plastic when the side lamp passes) and its own fibre lobe.
      if(aperture==='headliner')pigmented=pigmented.mul(.72);
      if(!m.transparent){const ink=float(1).sub(smoothstep(.055,.20,dot(materialColor.rgb,vec3(.2126,.7152,.0722))));
        pigmented=pigmented.mul(float(1).sub(upperHousing.mul(ink).mul(.56)));}
      if(!m.transparent){
        // The old shader varied only the original almost-black atlas texel
        // before adding dye and upper-surface pigment. Consequently most
        // of the final vinyl remained completely uniform. Material pores
        // and compressed/worn zones vary the final physical reflectance.
        // Authored light icons, stitching, coloured trim and lettering
        // keep their original colour/fine coverage.
        const luma=dot(materialColor.rgb,vec3(.2126,.7152,.0722));
        const textile=f0.grain==='fabric';
        // Opaque headliner/seat cloth is itself a dyed fibre surface (not
        // icon ink); retain its local nap variation even on a lighter
        // authored atlas. Plastic icons and bright metal labels stay gated.
        const dark= textile?float(1):float(1).sub(smoothstep(leather?.06:.04,leather?.22:.18,luma));
        const variation=structure.sub(.56).mul(m2Door?.38:leather?.78:textile?.94:.65)
          .add(broad.mul(m2Door?.11:leather?.20:textile?.28:.18)).clamp(textile?-.35:-.30,textile?.35:.30);
        pigmented=pigmented.mul(variation.mul(dark).add(1));
      }
      m.colorNode=m.transparent&&m.map?vec4(pigmented,materialColor.a):pigmented;
      if(!m.aoMap){m.aoMap=f.cavity;m.aoNode=structure.mul(.18).add(.875).min(1);}
    }
    if(aperture!=='open'){
      // An existing authored AO map keeps its UV transform and value.
      const localAO=m.aoNode??(m.aoMap?texture(m.aoMap).r.sub(1).mul(m.aoMapIntensity).add(1):float(1));
      m.aoNode=localAO.mul(windowAccess);
      if(baked)m.aoNode=m.aoNode.mul(attribute('cabinContact','float'));
    }
    return m;
  }
  function tuneGlass(mesh,{right=[1,0,0],up=[0,1,0],width=1.36,height=.80,sweeps=[]}={}){
    const source=mesh.geometry,oldMaterial=mesh.material;
    const geo=projectUV(source,new T.Vector3(...right).normalize(),new T.Vector3(...up).normalize());
    const film=sweepData({width,height,sweeps});
    const mat=new T.MeshPhysicalNodeMaterial({color:0xbac7c9,roughness:.36,metalness:0,
      emissive:0x232e36,emissiveIntensity:.08,side:T.DoubleSide,transparent:true,
      depthWrite:false,forceSinglePass:true,transmission:0});
    const weather=createWindshieldWeather({width,height,sweeps});
    const live=createLivePaneWeather({width,height,sweeps}),ice=createGlassSnowMask({width,height,sweeps});
    const icing=texture(ice.texture,uv()).mul(frostVisibility),liquid=uniform(1),moisture=uniform(1);
    // Invisible inside condensation at startup; vent-cleared lower centre
    // and denser upper/side seals are real pane UVs. This is separate from
    // exterior ice, capillary drops and the moving blade trail. The same
    // accessibility switch hides the presentation but not physical history.
    const fogLevel=uniform(0).setName('nightDriveInsideCondensation');
    const roofFog=smoothstep(.22,.96,uv().y),edgeFog=smoothstep(.26,.49,abs(uv().x.sub(.5)));
    const interiorFog=fogLevel.mul(roofFog.mul(.56).add(edgeFog.mul(.22)).add(.22)).mul(frostVisibility);
    const detail=makePaneDetail('front'),packed=texture(film,uv()),drops=texture(weather.texture,uv()),speckle=texture(detail,uv()).r.mul(moisture.mul(.72).add(.28));
    const mobile=texture(live.texture,uv());
    const Fresnel=float(1).sub(abs(normalView.dot(positionViewDirection)).clamp(0,1)).pow(3.0).mul(.052);
    const dust=packed.r.sub(packed.a.mul(float(1).sub(frostVisibility))).max(0).mul(.29).add(drops.r.mul(.56)).clamp(0,.18);
    const wet=drops.a;
    const edge=abs(drops.g.sub(.5)).add(abs(drops.b.sub(.5))).mul(2).clamp(0,1);
    // Cheap physical layer: dirty glass scatters, clean parts remain clear.
    // The alpha is local to the pane and barely visible along the driver's sightline.
    mat.opacityNode=dust.add(wet.mul(.16)).add(edge.mul(.065)).add(Fresnel).add(speckle.mul(.72))
      .add(mobile.b.mul(liquid.mul(.24).add(.12))).add(mobile.a.mul(liquid.mul(.34))).add(icing.r.mul(.43)).add(icing.g.mul(.08)).add(interiorFog.mul(.31)).clamp(.003,.75);
    mat.colorNode=mix(vec3(.48,.53,.58),vec3(.68,.72,.76),edge.mul(.59).add(speckle.mul(.79)).add(mobile.b.mul(.48)).add(icing.r.mul(.81)).add(interiorFog.mul(.64)).clamp(0,1));
    // No glow on falling caps in fallback; real scene lights illuminate them.
    mat.emissiveIntensity=0;mat.fog=false;
    mat.name='Glass / evolving frost and spray';mesh.geometry=geo;mesh.material=mat;
    glasses.push({right,up,mesh,source,oldMaterial,geo,mat,film,detail,weather,live,ice,icing,liquid,moisture,interiorFog,fogLevel,dust,wet,edge,Fresnel,drops,speckle,refract:null});
    return mat;
  }
  // Effective optical thickness of the tinted/reflective door pane rises
  // towards grazing incidence. Two dielectric interfaces add the Schlick
  // loss, and the absorbing layer follows Beer-Lambert transmission.
  // Normal incidence stays mostly clear; even at a glancing view the real
  // exterior retains at least a 12% optical path. This is not a screen mask.
  function doorTransmission(){
    const cosine=abs(dot(normalView,positionViewDirection)).clamp(0,1);
    const schlick=float(1).sub(cosine).pow(5).mul(.96).add(.04);
    const absorb=float(-.44).mul(float(1).div(cosine.max(.14)).sub(1)).exp();
    return absorb.mul(float(1).sub(schlick).pow(2)).mul(.72).clamp(.12,.72);
  }
  function tuneSideGlass(mesh,{right=[0,0,1],up=[0,1,0],width=.85814,height=.39907,seed=sides.length+19,rear=false}={}){
    const source=mesh.geometry,oldMaterial=mesh.material;
    const geo=projectUV(source,new T.Vector3(...right).normalize(),new T.Vector3(...up).normalize());
    const pattern=makePaneDetail('side',{seed}),spots=texture(pattern,uv());
    // +U points forward on the actual side pane in the model's coordinates.
    // The rear central pane uses its horizontal axis, so has no lateral jet.
    const live=createLivePaneWeather({width,height,side:true,seed,airflow:-Math.sign(right[2])}),ice=createGlassSnowMask({width,height,side:true});
    const icing=texture(ice.texture,uv()).mul(frostVisibility),liquid=uniform(1),moisture=uniform(1);
    const mobile=texture(live.texture,uv());
    const grazing=float(1).sub(abs(normalView.dot(positionViewDirection)).clamp(0,1)).pow(3).mul(.033);
    // Side panes have no windshield blade; their marks are anchored to their
    // own surface. The illuminated snow/lamps reveal wet bodies, and faint
    // slipstream tracks run rearward. A dry middle does not become opaque.
    const film=spots.r.mul(.47).add(spots.g.mul(.59)).add(spots.b.mul(slipstream.mul(.23).add(.32))).mul(moisture);
    const mat=new T.MeshPhysicalNodeMaterial({color:0xbfc6c9,roughness:.43,metalness:0,
      emissive:0x445159,emissiveIntensity:.11,side:T.DoubleSide,transparent:true,
      depthWrite:false,forceSinglePass:true,transmission:0});
    const surface=mix(vec3(.45,.49,.52),vec3(.72,.74,.77),spots.g.mul(.85).add(spots.r.mul(.38))
      .add(mobile.b.mul(.50)).add(icing.r.mul(.74)).clamp(0,1));
    const staticAlpha=film.add(grazing).add(.005).clamp(.005,.68);
    const scatterAlpha=staticAlpha.add(mobile.b.mul(liquid.mul(.27).add(.12))).add(mobile.a.mul(liquid.mul(.34))).add(icing.r.mul(.48)).add(icing.g.mul(.09)).min(.82);
    // Eco still transmits the live background: the absorbed part contributes
    // no light. Only the actual moisture and surface response return light.
    const transmission=rear?null:doorTransmission();
    if(transmission){
      const alpha=float(1).sub(transmission.mul(float(1).sub(scatterAlpha)));
      mat.opacityNode=alpha;mat.colorNode=surface.mul(scatterAlpha.div(alpha));
      mat.emissiveIntensity=0;
      mat.emissiveNode=vec3(.058,.073,.085).mul(staticAlpha.div(alpha));
    }else{ mat.opacityNode=scatterAlpha;mat.colorNode=surface; }
    mat.fog=false;
    mat.name='Glass / side droplets and slipstream';mesh.geometry=geo;mesh.material=mat;
    sides.push({right,up,mesh,source,oldMaterial,geo,mat,pattern,live,ice,icing,liquid,moisture,width,height,seed,rear,dust:film,Fresnel:grazing,transmission,tracks:spots.b.mul(moisture)});return mat;
  }
  function refraction(glass){
    if(glass.refract)return glass.refract;
    const side=!!glass.pattern;
    glass.lenses=makeWaterLenses(side,glass.seed,glass.width,glass.height);
    const field=texture(glass.lenses,uv());
    const water=side?glass.moisture:texture(glass.weather.water,uv()).r;
    const growth=smoothstep(field.a,field.a.add(.23),water).mul(glass.liquid.mul(.35).add(.65));
    const mobile=texture(glass.live.texture,uv());
    const running=mobile.b.mul(glass.liquid.mul(.7).add(.3)),runSlope=mobile.rg.mul(255).sub(128).div(126);
    // Pinned sub-millimetre condensate remains at the roof seal; large drops
    // and capillary paths are independently advected in the persistent pool.
    const fine=side?float(0):glass.speckle.mul(water.mul(.66).add(.49)).min(1);
    const wet=field.b.mul(growth).max(running).max(fine.mul(.73));
    const slope=field.rg.mul(255).sub(128).div(126).mul(growth);
    const film=side?vec2(slipstream.mul(.055).mul(glass.moisture),0):glass.drops.gb.sub(128/255).mul(.16);
    const localSlope=mix(slope,runSlope,smoothstep(.015,.22,running)).add(film);
    const basis=v=>normalize(modelViewMatrix.mul(vec4(vec3(...v),0)).xyz);
    const N=normalView,V=positionViewDirection;
    const gradient=basis(glass.right).mul(localSlope.x).add(basis(glass.up).mul(localSlope.y));
    const cap=normalize(N.add(gradient.sub(N.mul(dot(N,gradient))).mul(.72)));
    // Snell displacement relative to a dry parallel pane. Project the
    // differential ray in camera space, fading at the seal and frame edge.
    const transmittedRay=n=>refract(V.negate(),n,1/1.333);
    const delta=transmittedRay(cap).sub(transmittedRay(N));
    const offset=cameraProjectionMatrix.mul(vec4(delta,0));
    const ndc=screenUV.mul(vec2(2,-2)).add(vec2(-1,1));
    const margin=p=>min(min(p.x,p.y),min(float(1).sub(p.x),float(1).sub(p.y)));
    const safe=smoothstep(.002,.035,margin(screenUV)).mul(smoothstep(.009,.058,margin(uv())));
    // A millimetric bead bends its transmitted ray, but the prior strong
    // differential made each side-water cap a thick distorting ring around
    // the whole circumference. Short optical path, no change to dry glass.
    const aperture=side?.010:.018;
    const bend=offset.xy.sub(ndc.mul(offset.w)).mul(vec2(aperture,-aperture)).mul(safe);
    const sample=background.sample(screenUV.add(bend).clamp(.001,.999)).rgb;
    const fresnel=float(1).sub(abs(dot(cap,V)).clamp(0,1)).pow(5).mul(.98).add(.02);
    const coverage=side?wet:wet.max(glass.wet.mul(.30));
    const capEdge=smoothstep(.055,.52,dot(localSlope,localSlope));
    // Broad body return plus a *one-sided* rim from the incident dome.
    // Upper-facing normals see the sky/road contrast along the real pane;
    // a symmetric magnitude of slope would paint a bright circle.
    const capCrown=smoothstep(-.13,.37,localSlope.y.negate().add(localSlope.x.mul(.19)));
    const softBody=smoothstep(.12,.72,wet);
    const rim=capEdge.mul(capCrown);
    const viewRay=normalize(transmittedRay(cap));
    const scatter=side?glass.dust.mul(.105):glass.dust.mul(.21).add(glass.speckle.mul(.07));
    const frosting=glass.icing.r,condensate=glass.icing.g,cabinFog=side?float(0):glass.interiorFog;
    const veil=scatter.add(glass.Fresnel).add(frosting.mul(.33)).add(condensate.mul(.025)).add(cabinFog.mul(.27)).clamp(0,.54);
    // Lamp positions and the real camera determine highlights on each cap.
    // Forward scattering is confined to water, independent of dry glass tint.
    const glint=vec3(0).toVar(),forward=vec3(0).toVar();
    Fn(()=>{
      for(const lamp of lamps){
        const lightView=cameraViewMatrix.mul(vec4(lamp.position,1));
        const clip=cameraProjectionMatrix.mul(lightView);
        const center=clip.xy.div(clip.w.max(.01)).mul(vec2(.5,-.5)).add(.5);
        const onScreen=clip.w.greaterThan(.1).and(center.x.greaterThan(0)).and(center.x.lessThan(1)).and(center.y.greaterThan(0)).and(center.y.lessThan(1));
        If(onScreen,()=>{
          const delta=lamp.position.sub(positionWorld);
          const dir=normalize(cameraViewMatrix.mul(vec4(delta,0)).xyz);
          const alignment=dot(viewRay,dir).clamp(0,1);
          const lobe=alignment.pow(108).mul(.70).add(alignment.pow(32).mul(.12)).mul(smoothstep(.01,.32,dot(N,dir.negate())));
          const incident=lamp.color.mul(lamp.power).div(dot(delta,delta).mul(.0025).add(1));
          const source=background.sample(center.clamp(.001,.999)).rgb;
          const visible=smoothstep(.018,.38,source.r.max(source.b))
            .mul(smoothstep(0,.016,margin(center))).mul(smoothstep(.1,2,clip.w));
          glint.addAssign(incident.mul(lobe).mul(visible));
          const alignmentEye=dot(normalize(lightView.xyz),V.negate()).clamp(0,1);
          const phase=alignmentEye.pow(62).mul(.15).add(alignmentEye.pow(370).mul(.38));
          forward.addAssign(incident.mul(visible).mul(phase));
        });
      }
    })();
    const mat=new T.MeshBasicNodeMaterial({side:T.DoubleSide,transparent:true,depthWrite:false,forceSinglePass:true});
    const transmitted=mix(sample,background.rgb,side?.22:.12).mul(vec3(.977,.99,1))
      .mul(float(1).sub(fresnel.mul(wet).add(softBody.mul(wet).mul(side?.13:.075))));
    const reflected=glint.mul(wet).mul(fresnel.mul(1.7).add(.48))
      .mul(fine.mul(.95).add(running.mul(.38)).add(rim.mul(.70)).add(.83));
    const mist=water.mul(.055).add(glass.dust.mul(1.35)).add(wet.mul(.18)).add(frosting.mul(.55)).add(condensate.mul(.045)).add(cabinFog.mul(.31)).clamp(0,.68);
    const alpha=coverage.mul(.91).add(veil.mul(1.45)).max(mist).clamp(.012,.98);
    const through=mix(transmitted,background.rgb,veil).mul(float(1).sub(frosting.mul(.31).add(cabinFog.mul(.17))));
    // Actual refracted incident radiance provides the micro-focusing return
    // of tiny water caps. Dark sky produces no lit points by itself; the
    // road/sky/luminaires are what produce the reference's fine pale beads.
    // Curved water lenses concentrate the scene radiance locally. Use the
    // cap's own slope and coverage, not an emissive dot or display overlay.
    // Microfocus on each filled bead samples the actual incident scene.
    // Roof condensate catches pinpricks of the illuminated road/sky through
    // the lens; on side glass a shallow crown and body replace hollow rings.
    const microIncident=sample.max(background.rgb.mul(.72));
    const microReturn=microIncident.mul(fine.mul(1.02)
      .add(wet.mul(side?.075:.11).add(rim.mul(wet).mul(.19)).add(softBody.mul(side?.055:.08)))
      .add(running.mul(.35)).add(frosting.mul(.17))).mul(float(1).sub(fresnel.mul(.36)));
    // Condensation microlenses around the front seal also collect incident
    // radiance from the illuminated snow/road below their own viewing ray.
    // The wider acceptance angle of these tiny caps is not the narrow
    // transmitted ray of a large bead. It uses the same framebuffer copy
    // (no additional render pass) and is exactly black if the scene is black.
    // Large pinned droplets see a broader cone of the illuminated snow
    // below the dark exterior ray. It supplies a soft, directional body
    // return on the *side* pane too, not self-luminous white dots.
    // A black scene still gives zero return; no new framebuffer/pass.
    const roadRay=normalize(V.negate().add(vec3(0,side?-.44:-.30,0)));
    const roadClip=cameraProjectionMatrix.mul(vec4(roadRay,0));
    const roadUV=roadClip.xy.div(roadClip.w.max(.01)).mul(vec2(.5,-.5)).add(.5);
    const incident=background.sample(roadUV.clamp(.001,.999)).rgb;
    const groundAperture=smoothstep(.002,.045,margin(roadUV));
    const broadBody=softBody.mul(wet).mul(capCrown.mul(.38).add(.62));
    // Alpha denotes fractional illuminated bead area. Divide by the
    // material alpha only to avoid attenuating each subpixel bead twice.
    const collect=fine.mul(.35).add(broadBody.mul(side?.23:.12)).add(rim.mul(wet).mul(side?.16:.09))
      .add(running.mul(.10)).mul(groundAperture).mul(float(1).sub(fresnel.mul(.5)));
    const sealReturn=incident.mul(collect.div(alpha));
    const surface=reflected.add(forward.mul(mist.div(alpha))).add(microReturn).add(sealReturn);
    if(glass.transmission){
      // A wet ribbon slightly clears microscopic scattering on the coating.
      // Apply absorption to transmission only; real lamp glints stay bright.
      const tau=mix(glass.transmission,float(1),glass.tracks.mul(.14).max(mobile.a.mul(.19)));
      const a=float(1).sub(tau.mul(float(1).sub(alpha)));
      // Ordinary alpha-over yields tau*(1-alpha)*liveScene +
      // tau*alpha*refractedScene + alpha*reflections. Nothing is opaque or
      // frozen, and no copy/filter pass is added to the existing glass.
      mat.opacityNode=a;
      mat.colorNode=through.mul(tau).add(surface).mul(alpha.div(a));
      mat.refractionDelta=abs(sample.sub(background.rgb)).mul(coverage).mul(tau);
    }else{
      mat.colorNode=through.add(surface);mat.opacityNode=alpha;
      mat.refractionDelta=abs(sample.sub(background.rgb)).mul(coverage);
    }
    // Reject history on moving liquid. Transparent, truly dry centre
    // preserves the opaque road's vectors rather than stamping zero over it.
    // Other MRT layouts ignore the unattached velocity target entirely.
    const reactive=coverage.mul(1.9).add(veil.mul(.7)).clamp(0,1);
    mat.mrtNode=mrt({velocity:vec4(0,0,1,reactive)});
    mat.name='Glass / local screen refraction';mat.fog=false;
    glass.refract=mat;
    return mat;
  }
  function setQuality(next='balanced',chase=false){
    const changed=profile!==next||external!==Boolean(chase);profile=next;external=Boolean(chase);
    if(!changed)return;
    for(const g of [...glasses,...sides]){
      const visibleSide=external?g.rear:!g.rear;
      g.mesh.material=visibleSide&&(profile==='high'||profile==='balanced')?refraction(g):g.mat;
    }
  }
  return {tuneSurface,tuneGlass,tuneSideGlass,setQuality,
    setGlassFrost(enabled=true){weatherFrame.frostVisible=enabled!==false;frostVisibility.value=weatherFrame.frostVisible?1:0;},
    get glassFrostEnabled(){return weatherFrame.frostVisible;},
    setWinterState(climate,engineWarm=0){winterClimate=climate;winterWarm=sat(engineWarm);},
    get winterWetness(){let sum=0;for(let i=0;i<glasses.length;i++)sum+=glasses[i].ice.wetness;return glasses.length?sum/glasses.length:0;},
    setWiperSweep(_progress,_deposit,frame=null){
      if(Number.isFinite(frame?.speed))slipstream.value=sat(frame.speed/27);
      if(Number.isFinite(frame?.time)){
        const time=frame.time,speed=Number.isFinite(frame.speed)?frame.speed:0;
        weatherFrame.speed=speed;weatherFrame.quality=external?'eco':profile;weatherFrame.wiperTimeline=frame.wiperTimeline;
        for(let i=0;i<glasses.length;i++){
          const g=glasses[i];
          if(winterClimate){g.ice.update(time,winterClimate,winterWarm,speed,weatherFrame.quality,frame.wiperTimeline,frame.washerActive);g.liquid.value=glassLiquidAvailability(g.ice.temperature,g.ice.wetness,winterClimate.humidity);g.fogLevel.value=g.ice.fog;}
          // The washer has its own local fans; do not activate a blanket
          // moisture source covering untouchable corners of the windshield.
          const supply=glassMoistureSupply(winterClimate,g.ice.temperature,g.ice.wetness);
          const washing=frame.washerActive||frame.wiperTimeline?.isWasherStroke?.(time);
          weatherFrame.precipitation=supply;g.weather.update(time,weatherFrame);
          g.live.update(time,speed,weatherFrame.quality,true,false,frame.wiperTimeline,washing?Math.max(.67,g.liquid.value):g.liquid.value,supply);g.moisture.value=g.live.moisture;
        }
        // Keep simulation history even for a pane not currently visible.
        // Upload only the visible side set; the first returned view catches up.
        for(let i=0;i<sides.length;i++){
          const g=sides[i],quality=external===g.rear?profile:'eco';
          if(winterClimate){g.ice.update(time,winterClimate,winterWarm,speed,quality);g.liquid.value=glassLiquidAvailability(g.ice.temperature,g.ice.wetness,winterClimate.humidity);}
          const supply=glassMoistureSupply(winterClimate,g.ice.temperature,g.ice.wetness);
          g.live.update(time,speed,quality,!g.rear||external,false,null,g.liquid.value,supply);g.moisture.value=g.live.moisture;
        }
      }
    },
    get framebuffer(){return background.value;},
    get maps(){return [...glasses,...sides].flatMap(g=>[g.lenses,g.film,g.pattern,g.detail,g.weather?.water,g.weather?.texture,g.live?.texture,g.ice?.texture]);},
    dispose(){
      background.dispose();fb.dispose();
      for(const {mesh,source,oldMaterial,geo,mat,film,detail,weather,live,ice,refract,lenses} of glasses){
        if(mesh.geometry===geo)mesh.geometry=source;if(mesh.material===mat||mesh.material===refract)mesh.material=oldMaterial;
        geo.dispose();mat.dispose();film.dispose();detail.dispose();weather.dispose();live.dispose();ice.dispose();refract?.dispose();lenses?.dispose();
      }
      for(const {mesh,source,oldMaterial,geo,mat,pattern,live,ice,refract,lenses} of sides){if(mesh.geometry===geo)mesh.geometry=source;if(mesh.material===mat||mesh.material===refract)mesh.material=oldMaterial;geo.dispose();mat.dispose();pattern.dispose();live.dispose();ice.dispose();refract?.dispose();lenses?.dispose();}
      glasses.length=0;sides.length=0;for(const variants of clones.values())for(const m of variants.values())m.dispose();clones.clear();
      for(const f of finishes.values()){f.normal.dispose();f.rough.dispose();f.cavity.dispose();}finishes.clear();
    }};
}

// Bounded indirect snow return at the driver window.
export function createInstrumentSpill(parent,{position=[0,.80,-.65],color=0xff932d,power=.045,reach=.78}={}){
  const l=new T.PointLight(color,power,reach,2);l.name='Cabin / snow bounce';l.position.fromArray(position);
  l.castShadow=false;parent.add(l);return {light:l,dispose(){l.removeFromParent();l.dispose();}};
}

// One spatially bounded diffuse return for the whole cockpit, reused across
// quality tiers. The optional driver-side aperture separates the near
// door return from the light entering through the windscreen.
export function createCabinWindowReturn(parent,{streetLights=[],headlights=[],front=[-.05,1.10,-.70],
  sideX=.77,sideY=1.10,sideZ=-.27,reach=1.65,driverWindow=false,apertureProfile='e60'}={}){
  const m2Aperture=apertureProfile==='m2';
  const rig=createInstrumentSpill(parent,{position:front,color:0xffffff,power:0,reach:Math.min(reach,1.56)});
  // The door aperture is separated from the windscreen by the A pillar.
  // Its broad return reaches the front of the wheel and the driver's hands.
  // The previous point sat directly on the A-pillar's lower seal, bathing
  // the roof/A-pillar and glove in warm orange. The reflected source is
  // below the side glass on the snow-facing sill, not above the window.
  const door=driverWindow?createInstrumentSpill(parent,{position:[-sideX+(m2Aperture?.34:.18),sideY-.145,sideZ+(m2Aperture?.30:.12)],power:0,reach:m2Aperture?.72:.62}):null;
  if(door)door.light.userData.cabinSideAperture=true;
  const sideRadiance=new T.Color(),contribution=new T.Color();
  const light=rig.light,point=new T.Vector3(),inv=new T.Matrix4(),sum=new T.Color(),weighted=new T.Vector3();
  const windowP=new T.Vector3(...front),frontP=windowP.clone(),sideP=new T.Vector3();
  // Reflected road radiance enters at the lower portion of the glass, not
  // at the roof seal. Keep its equivalent diffuse source clear of the headliner.
  // The virtual source represents the projected diffuse windshield area,
  // toward its upper central edge rather than a bulb hidden behind the
  // fascia. Evaluate delivered energy at the actual aperture separately.
  // This reaches visible dashboard faces; the roof faces away from it.
  frontP.y+=driverWindow?.205:-.21;
  if(driverWindow){frontP.x=.13;frontP.z+=.315;}
  let total=0;
  function collect(p,colour,k){
    if(!(k>0))return;
    sum.r+=k*colour.r;sum.g+=k*colour.g;sum.b+=k*colour.b;
    const y=k*(.2126*colour.r+.7152*colour.g+.0722*colour.b);
    weighted.addScaledVector(p,y);total+=y;
  }
  function windowTerm(p,axisX,axisZ,lamp,factor,source=p){
    const x=point.x-p.x,y=point.y-p.y,z=point.z-p.z,d2=x*x+y*y+z*z;
    // Finite reach and projected opening area: no second lamp shining
    // through the roof or through the back of an opaque dashboard.
    if(d2>=900||d2<.0001)return;
    const cos=Math.max(0,(x*axisX+z*axisZ)/Math.sqrt(d2));
    // The projected opening closes near grazing/overhead angles. Diffuse
    // interior return is only a small fraction of the direct road light,
    // which is already evaluated by the streetlight and its roof occluders.
    const opening=smooth(.12,.58,cos);
    // The upper seal blocks steep source angles. A small snow-bounced
    // fraction remains, but a streetlight above the roof cannot act as
    // a diffuse fill sitting inside the passenger compartment.
    const upperSky=.18+.82*(1-smooth(.40,.82,Math.max(0,y)/Math.sqrt(d2)));
    const k=factor*lamp.intensity*cos*opening*upperSky*(1-d2/900)**2/(25+d2);
    collect(source,lamp.color,Math.min(door&&factor>=.10?.28:.10,k));
  }
  function update(){
    sum.setRGB(0,0,0);total=0;weighted.set(0,0,0);
    sideRadiance.setRGB(0,0,0);
    parent.updateWorldMatrix(true,false);inv.copy(parent.matrixWorld).invert();
    for(const beam of headlights){
      if(!beam.visible||beam.parent?.visible===false||!(beam.intensity>0))continue;
      // Diffuse return from the nearby road, proportional to the actual beam.
      collect(frontP,beam.color,Math.min(door?.050:.045,(door?.013:.013)*beam.intensity/192));
      if(door)sideRadiance.add(contribution.copy(beam.color).multiplyScalar(Math.min(.016,.0028*beam.intensity/192)));
    }
    for(const lamp of streetLights){
      if(!lamp.visible||!(lamp.intensity>0))continue;
      lamp.getWorldPosition(point).applyMatrix4(inv);
      windowTerm(windowP,0,-1,lamp,door?.18:.035,frontP);
      const sign=point.x<0?-1:1;
      sideP.set(sign*sideX,sideY-.15,sideZ);
      // Snow reflected from a lit side aperture is visible even from a
      // farther real lamp; retain the same bounded sum and steep-ray seal.
      if(!door)windowTerm(sideP,sign,0,lamp,.048);
      if(door){
        // The shared forward snow patch can receive an off-axis roadside
        // practical even when that lamp is outside the windshield's direct
        // view. Approximate its diffuse return into the dashboard base by
        // the actual lamp's power, incidence and finite projected distance.
        // The opaque roof shadow excludes sources over the occupied cabin;
        // this is not a second direct streetlamp or an ambient fill.
        const roofShadow= Math.abs(point.x)<.90&&point.z>-.95&&point.z<.90;
        const snowDx=point.x,snowDy=Math.max(0,point.y),snowDz=point.z+3.3;
        const snowD2=snowDx*snowDx+snowDy*snowDy+snowDz*snowDz;
        if(!roofShadow&&snowD2<361&&snowD2>.01){
          const cosine=snowDy/Math.sqrt(snowD2),reach=(1-snowD2/361)**2;
          collect(frontP,lamp.color,Math.min(.35,.16*lamp.intensity*cosine*reach/(35+snowD2)));
        }
        const distance2=point.distanceToSquared(door.light.position);
        const distance=Math.sqrt(distance2),up=Math.max(0,point.y-door.light.position.y)/Math.max(.001,distance);
        // An overhead practical has little projected opening through the
        // vertical side pane. A modest bounced component remains, while
        // distant snow-lit shoulders retain their real cold/warm return.
        const seal=.22+.78*(1-smooth(.40,.82,up));
        const solidAngle=smooth(0,3,-point.x)*(1-smooth(5,25,distance))*seal;
        sideRadiance.add(contribution.copy(lamp.color).multiplyScalar(solidAngle*lamp.intensity*.036/(35+distance2)));
      }
    }
    // Bound combined source power independently of lamp overlap. Preserve
    // hue, aperture position and energy ratios rather than clipping channels.
    const peak=Math.max(sum.r,sum.g,sum.b);
    const cap=door?.50:.08;
    light.color.copy(sum);if(peak>cap)light.color.multiplyScalar(cap/peak);
    light.intensity=total>1e-8?1:0;
    if(total>1e-8)light.position.copy(weighted).multiplyScalar(1/total);
    else light.position.copy(frontP);
    if(door){
      const peak=Math.max(sideRadiance.r,sideRadiance.g,sideRadiance.b);
      door.light.color.copy(sideRadiance);
      door.light.intensity=peak>0?Math.min(1,(m2Aperture?.022:.080)/peak):0;
    }
  }
  update();return {light,update,dispose(){rig.dispose();door?.dispose();}};
}
