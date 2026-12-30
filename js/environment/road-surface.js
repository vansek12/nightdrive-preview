import * as T from 'three';
import {positionGeometry,attribute,float,uniform,texture as sampleTexture,uv,mix,smoothstep,min,normalMap,vec2,vec3,vec4,positionWorld,abs,sin,fwidth} from 'three/tsl';
import {saturate} from './noise.js';
import {absoluteSurface} from '../render/draw-space.js';
import {smoother} from './world-seed.js';

import {roadProfile,packedSnow,trackOffset,rut} from './road-shape.js';
import {sideAccessAtStation,sideAccessCoverage,sideAccessRuts} from './landmark-layout.js';
function texture(loader, url, rx, ry, srgb=false) {
  const tex=loader.load(url);tex.name=url.split('/').pop();tex.wrapS=tex.wrapT=T.RepeatWrapping;
  tex.repeat.set(rx,ry);tex.anisotropy=8;tex.generateMipmaps=true;tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;
  if(srgb)tex.colorSpace=T.SRGBColorSpace;
  return tex;
}

// Ice facets reflect the projected lights. Keep this term out of emission
// and bloom, and apply scene fog together with the other reflected light.
class SnowMaterial extends T.MeshStandardNodeMaterial {
  setupLighting(builder){
    let reflected=super.setupLighting(builder);
    if(this.exteriorDiffuse)reflected=reflected.add(this.exteriorDiffuse());
    return this.crystals?reflected.add(this.crystals):reflected;
  }
}
// Authored lower cabin envelope, in the exact mounted model's body metres.
// E60 leather/metal floor starts at y=.109-.134; M2 Interior_Geo starts
// at y=.227 after its measured scale and tyre/CG offsets. Door liners and
// firewall surround these conservative bounds. Keep tyres, sides, hood and
// windows out of the exclusion; do not flatten or move any terrain vertices.
export const COCKPIT_SNOW_BOUNDS=Object.freeze({
  m5:Object.freeze({min:Object.freeze([-.785,.108,-.955]),max:Object.freeze([.785,.85,1.23])}),
  m2:Object.freeze({min:Object.freeze([-.775,.225,-.805]),max:Object.freeze([.775,.96,1.12])})
});
// CPU counterpart used by the geometry/transform fixture: a sample below
// the authored cabin floor or outside its envelope is physical snow, not
// intrusion, regardless of tilt, yaw, station, or the choice of camera.
export function isCockpitSnowIntrusion(point,bounds){
  return point.x>bounds.min[0]&&point.x<bounds.max[0]&&point.y>bounds.min[1]&&point.y<bounds.max[1]&&point.z>bounds.min[2]&&point.z<bounds.max[2];
}
export function createCockpitSnowMask(){
  const enabled=uniform(0),localFromDraw=uniform(new T.Matrix4()),lo=uniform(new T.Vector3()),hi=uniform(new T.Vector3());
  // positionWorld is the current draw space (including the floating origin).
  // No absolute coordinates in a float32 inverse transform; body and terrain
  // are in that same frame when set from the main-scene prepass. Mirrors and
  // chase explicitly disable this visibility cut. There is no depth overlay.
  const p=localFromDraw.mul(vec4(positionWorld,1)).xyz;
  const inside=p.x.greaterThan(lo.x).and(p.x.lessThan(hi.x))
    .and(p.y.greaterThan(lo.y)).and(p.y.lessThan(hi.y))
    .and(p.z.greaterThan(lo.z)).and(p.z.lessThan(hi.z));
  const node=enabled.lessThan(.5).or(inside.not()); // true = keep fragment
  let bounds=null;
  function set(body,id,on){
    const next=COCKPIT_SNOW_BOUNDS[id];
    if(!on||!body||!next){enabled.value=0;return;}
    body.updateWorldMatrix(true,false);
    localFromDraw.value.copy(body.matrixWorld).invert();
    if(next!==bounds){lo.value.fromArray(next.min);hi.value.fromArray(next.max);bounds=next;}
    enabled.value=1;
  }
  return {node,set};
}
export function roadMaterials(optics,assetBase=new URL('../../assets/',import.meta.url),tracks=null,exteriorDiffuse=null,cockpitMask=null,referenceWinterFinish=false) {
  const dir=new URL(String(assetBase).replace(/\/?$/,'/'),import.meta.url);
  const loader=new T.TextureLoader(), base=new URL('textures/snow/Snow013_2K-JPG_',dir).href;
  const base2=new URL('textures/snow/snow2/textures/snow_02_',dir).href;
  const road=new SnowMaterial({map:texture(loader,base+'Color.jpg',1,1,true),
    normalMap:texture(loader,new URL('textures/snow/road-normal-rg.lossless.webp',dir).href,1,1),normalScale:new T.Vector2(.28,.22),
    roughness:.93,metalness:0,envMapIntensity:.038,vertexColors:true, color:0xf7f7f7});
  const ground=new SnowMaterial({map:texture(loader,base2+'diff_2k.jpg',1,1,true),
    bumpMap:texture(loader,new URL('textures/snow/snow2/textures/bank-height-r.lossless.png',dir).href,1,1),bumpScale:referenceWinterFinish?.025:.016,
    roughness:.98,metalness:0,envMapIntensity:.034,vertexColors:true,color:0xf8f8f8});
  // Packed R=ambient occlusion, G=measured roughness, B=height-derived
  // microstructure. Source AO/roughness maps from the same material set;
  // no specular fake from base colour, no independent displacement geometry.
  const roadPack=texture(loader,new URL('textures/snow/road-snow.orm.png',dir).href,1,1);
  const bankPack=texture(loader,new URL('textures/snow/snow2/textures/bank-snow.orm.png',dir).href,1,1);
  road.aoMap=road.roughnessMap=roadPack;road.aoMapIntensity=.17;
  ground.aoMap=ground.roughnessMap=bankPack;ground.aoMapIntensity=.23;
  configureSnowPBR(road,roadPack,true,tracks,referenceWinterFinish);configureSnowPBR(ground,bankPack,false,tracks,referenceWinterFinish);
  // Multiple diffuse return is stronger in loose powder than on the icy,
  // compressed carriageway. Preserve the existing direct microfacet lobe;
  // only the broad secondary snow/cloud return loses energy in glazed ruts.
  road.exteriorDiffuse=exteriorDiffuse?()=>exteriorDiffuse(float(1),float(.62).sub(attribute('packedTrack','float').mul(.16))):null;
  ground.exteriorDiffuse=exteriorDiffuse&&referenceWinterFinish?()=>exteriorDiffuse(float(1),float(.63)):exteriorDiffuse;
  if(optics){road.crystals=optics.surface(road);ground.crystals=optics.surface(null);}
  if(cockpitMask){road.maskNode=ground.maskNode=cockpitMask.node;}
  return {road,ground};
}

// Optical only: compacted wheel-track cores can polish into a thin frozen
// crust, even before the player's first tyre stamp. A loose snow shoulder is
// still a diffuse, highly rough dielectric. The optical terms read precisely
// the existing packed/wet/removed surface data and the same scanned grains.
// Keep the coefficients in one place for a CPU material/radiance fixture.
const ICE_FINISH=Object.freeze({onset:.43,full:.88,wet:.18,removed:.10,coverBase:.78,coverGrain:.18,
  roughBase:.19,roughGrain:.13,roughCrust:.05,diffuseBase:.57,diffuseGrain:.12,normalReduction:.70});
// Snow scanned height is reused at two metric frequencies. Compare the
// *same* local substrate with and without compression, not the current
// lamp colour or the camera exposure. Values are relative diffuse reflectance.
// Rave34 start/stop footage clearly shows broad, polished packed wheel
// contacts with elongated lamp reflections. Keep the powder between contacts
// rough; the difference belongs to material, not the physical tyre solver.
const REFERENCE_ICE_FINISH=Object.freeze({onset:.31,full:.76,wet:.18,removed:.10,coverBase:.86,coverGrain:.13,
  roughBase:.145,roughGrain:.10,roughCrust:.038,diffuseBase:.62,diffuseGrain:.11,normalReduction:.89});
const SNOW_FINISH=Object.freeze({looseGrain:.44,loosePacked:.22,laneGrain:.12,
  bankGrain:.26,bankPacked:.48,bankDrift:.44,
  grooveBase:.052,grooveDrift:.055,grooveGrain:.036,lip:.040,
  powderNormal:1.04,grainNormal:.18,packedNormal:.47,removedNormal:.11});
export function snowTextureResponse({grain=.55,packed=.55,drift=.5,film=0,core=0,lip=0}={}){
  const f=SNOW_FINISH;
  return {road:1+((grain-.55)*f.looseGrain+(packed-.55)*f.loosePacked)*(1-film*.34),
    rut:1-core*(f.grooveBase+f.grooveDrift*drift+f.grooveGrain*grain)+lip*f.lip,
    bank:1+(grain-.55)*f.bankGrain,
    normal:f.powderNormal*(1+(grain-.55)*f.grainNormal)};
}
export function compactedIceFinish(worn,crust,grain,wet=0,removed=0,referenceWinterFinish=false){
  const f=referenceWinterFinish?REFERENCE_ICE_FINISH:ICE_FINISH,step=(a,b,x)=>{const t=saturate((x-a)/(b-a));return t*t*(3-2*t);};
  const film=step(f.onset,f.full,worn+wet*f.wet+removed*f.removed)*(f.coverBase+f.coverGrain*step(.20,.75,crust));
  const roughness=f.roughBase+f.roughGrain*grain+f.roughCrust*(1-crust);
  return {film,roughness,diffuse:1-film*(1-f.diffuseBase-f.diffuseGrain*grain),normalScale:1-film*f.normalReduction};
}

// A continuous world-locked mask over the existing wheel contact profile.
// Physical depression is still exactly from roadHeight; only surface
// reflectance and sub-polygon irregularity change. Clean ice is not watery.
export function configureSnowPBR(m,pack,isRoad,tracks=null,referenceWinterFinish=false){
  m.referenceWinterFinish=referenceWinterFinish;
  // Settled powder covers the dark recesses in the source scan. Mix its
  // near-white *diffuse reflectance* in linear light; this is not emission,
  // exposure or a camera filter. Real lights still create the broad pools.
  // Preserve real scan detail at the driver distances (mips and anisotropic
  // filtering still eliminate sub-pixel texture shimmer). Compensate the
  // scan's measured darker average instead of globally brightening snow.
  const scan=sampleTexture(m.map,uv()).bias(isRoad?(referenceWinterFinish?.06:-.22):-.03).rgb.mul(isRoad?1.23:1.17);
  const powder=isRoad?vec3(.82,.823,.83):vec3(.76,.767,.775);
  const base=uniform(m.color).mul(mix(powder,scan,isRoad?(referenceWinterFinish?.57:.77):.66));
  const packed=sampleTexture(pack,uv()).bias(.25);
  const world=absoluteSurface.xz;
  const granular=sampleTexture(pack,world.mul(.87)).bias(.35).b;
  const drifts=sampleTexture(pack,world.mul(.071)).b;
  const loose=drifts.mul(.74).add(granular.mul(.26));
  const contactTile=tracks?sampleTexture(tracks.texture,attribute('snowTileUV','vec2')):null;
  const tileMask=tracks?attribute('snowTileMask','float'):float(0);
  const compaction=contactTile?contactTile.r.mul(tileMask):float(0);
  const removed=contactTile?float(1).sub(contactTile.g).mul(tileMask):float(0);
  const trackDirt=contactTile?contactTile.b.mul(tileMask):float(0);
  const trackWet=contactTile?contactTile.a.mul(tileMask):float(0);
  if(isRoad){
    const q=uv().x.mul(3.7).sub(4),z=absoluteSurface.z;
    // Wheel-centre offsets in road metres, with a second slightly wandering
    // contact patch inside each compressed rut. Filter out unresolved tread.
    const lane=abs(q.sub(attribute('trackShift','float'))).sub(1.96);
    const center=abs(lane).sub(.76);
    // Two thin, irregular plough ridges run beside each tyre rut.
    // The grooves receive packed-grey slush at their centres; feathered
    // margins leave individual frozen-tread and churned powder flecks.
    const f=referenceWinterFinish?REFERENCE_ICE_FINISH:ICE_FINISH,g=SNOW_FINISH;
    // Real rut centres and depression are unchanged. Feather the scuffed
    // margins with the existing sampled grain, not identical paint stripes.
    const warp=loose.sub(.5).mul(.32).add(granular.sub(.55).mul(.10))
      .add(sin(z.mul(.59).add(q.mul(.61))).mul(.048));
    const groove=abs(center.add(warp));
    const contact=float(1).sub(smoothstep(referenceWinterFinish?.085:.06,float(referenceWinterFinish?.40:.34).add(drifts.sub(.5).mul(.10)),groove));
    const core=float(1).sub(smoothstep(referenceWinterFinish?.050:.035,referenceWinterFinish?.29:.23,groove));
    const lip=smoothstep(.12,.20,groove).mul(float(1).sub(smoothstep(.23,.36,groove)));
    const phase=z.add(abs(center).mul(.69)).mul(41).add(loose.sub(.5).mul(1.7));
    const tread=sin(phase).mul(float(1).sub(smoothstep(.9,3.1,fwidth(phase)))).mul(contact);
    const baseWorn=attribute('packedTrack','float').mul(.51).add(contact.mul(.49));
    const worn=baseWorn.add(float(1).sub(baseWorn).mul(compaction.mul(.8)));
    const crust=mix(loose,packed.b,.48);
    // Packed icy patches reflect the actual projected street lamps and
    // headlights with the *existing* direct GGX lobe. This is not a second
    // illumination term, emissive stripe, mirror RT, SSR, or extra texture.
    // At grazing view the light's elongated reflection naturally follows
    // the camera/illuminant bisector; grains interrupt it within each rut.
    const rutFilm=smoothstep(f.onset,f.full,worn.add(trackWet.mul(f.wet)).add(removed.mul(f.removed)))
      .mul(smoothstep(.20,.75,crust).mul(f.coverGrain).add(f.coverBase));
    // The ref's parked shots show the fixture reflected across patches of
    // previously polished *carriageway*, not just the four dark tyre grooves.
    // This thin, broken ice exposure is absent from the outer powder banks.
    const glaze=smoothstep(.25,.72,crust).mul(.31).add(.18).mul(float(1).sub(smoothstep(2.9,3.65,abs(q))));
    const film=referenceWinterFinish?rutFilm.max(glaze):rutFilm;
    const iceRough=granular.mul(f.roughGrain).add(float(1).sub(crust).mul(f.roughCrust)).add(f.roughBase);
    const iceDiffuse=granular.mul(f.diffuseGrain).add(f.diffuseBase);
    // A soft tread sits in the physical, wandering tyre groove. Only one
    // normal fetch: milled snow should not shimmer as a second gritty track.
    // The dry, broken crust keeps the source's finer relief, while the
    // compacted/glazed patch has less micro-height and shallower tread.
    const coarse=sampleTexture(m.normalMap,uv()).bias(-.12).xy.mul(2).sub(1);
    const smoothing=float(1).sub(film.mul(f.normalReduction));
    const slope=coarse.mul(referenceWinterFinish?.75:g.powderNormal).mul(granular.sub(.55).mul(g.grainNormal).add(1)).mul(float(1).sub(worn.mul(g.packedNormal).add(removed.mul(g.removedNormal)))).mul(smoothing)
      .add(vec2(center.add(warp).mul(contact.add(lip.mul(1.1))).mul(.74),tread.mul(referenceWinterFinish?.042:.091).mul(smoothing).mul(granular.mul(.55).add(.45))));
    m.normalNode=normalMap(vec3(slope.mul(.5).add(.5),1));
    let dryRough=mix(packed.g.mul(.13).add(.827),crust.mul(.19).add(.68),worn).add(tread.mul(.012));
    // Break the long compressed strips with low-frequency scanned grains,
    // keeping their average reflectance and the soft powdered finish.
    const scuff=loose.sub(.55).mul(g.laneGrain).mul(worn);
    if(tracks)dryRough=dryRough.sub(compaction.mul(.05)).sub(trackWet.mul(.13)).clamp(.57,.98);
    m.roughnessNode=mix(dryRough,iceRough,film).clamp(.19,.98);
    // A continuous polished film visibility feeds the separate *distant
    // specular only* incident-energy tail from the actual lamp fixture.
    // These are two existing texture samples, not a new mask image.
    m.iceFilmNode=film;m.iceRoughnessNode=iceRough;m.iceGrainNode=granular;
    m.colorNode=base.mul(crust.mul(.25).add(.923).sub(worn.mul(.09)).add(tread.mul(.017)).add(scuff))
      .mul(float(1).sub(trackDirt.mul(.19)).sub(removed.mul(.06))).mul(mix(float(1),iceDiffuse,film))
      .mul(float(1).sub(core.mul(referenceWinterFinish?.035:g.grooveBase).add(core.mul(referenceWinterFinish?.038:g.grooveDrift).mul(drifts)).add(core.mul(referenceWinterFinish?.024:g.grooveGrain).mul(granular))).add(lip.mul(referenceWinterFinish?.026:g.lip)))
      .mul(float(1).add(granular.sub(.55).mul(g.looseGrain).add(packed.b.sub(.55).mul(g.loosePacked)).mul(float(1).sub(film.mul(.34)))));
  }else{
    m.roughnessNode=min(.985,float(.81).add(packed.g.mul(.11)).add(loose.mul(.075)));
    m.colorNode=base.mul(loose.sub(.5).mul(SNOW_FINISH.bankDrift).add(1.02)).mul(packed.b.sub(.5).mul(SNOW_FINISH.bankPacked).add(.99))
      .mul(granular.sub(.55).mul(SNOW_FINISH.bankGrain).add(1))
      .mul(float(1).sub(compaction.mul(.11)).sub(trackDirt.mul(.19)));
    if(tracks)m.roughnessNode=m.roughnessNode.sub(compaction.mul(.09)).sub(trackWet.mul(.14)).max(.60);
  }
}

// The physical road stays exactly unchanged. Small deposits added to the
// top of compressible roadside snow (4.27-7.5m from centreline) expose an
// irregular ploughed berm silhouette under lateral lights. The ground below
// remains the shared roadHeight surface sampled by the suspension.
export function snowSurfaceHeight(q,z,profile=roadProfile,at=null) {
  const edge=Math.abs(q)-(at?.halfWidth??profile.roadHalfWidth(z)),base=profile.roadHeight(q,z,at);
  if(edge<.27)return base;
  const side=q<0?-1:1,edgeEnvelope=saturate((edge-.27)/.6);
  // Ploughed snow falls in interlocking irregular lobes along the actual
  // road. Slow wind-driven depth variations overlap small scooped pockets.
  const path=1.03+.23*Math.sin(z*.31+side*.79)+.13*Math.sin(z*.97+side);
  const pack=saturate(.58+.34*Math.sin(z*.24+side*1.8)+.20*Math.cos(z*.73-side*3.1));
  const lip=Math.exp(-((edge-path)**2)/.36)*(.045+.18*pack);
  const thrown=Math.exp(-((edge-1.9-.38*Math.sin(z*.20+side))**2)/1.50)*(.04+.075*Math.sin(z*.46+side)*Math.sin(z*.17-.8));
  const berm=(lip+thrown)*edgeEnvelope*(1-saturate((edge-3.1)/1.8));
  // Localised low mounds/concave pockets under the forest. Never change
  // the tyre solver/sampleHeight: these are visual snow over the ground.
  const outer=saturate((edge-3.0)/2.8)*(1-saturate((edge-21)/12));
  const waves=Math.sin(z*.237+edge*.81+side)*Math.sin(z*.11-edge*.29+side*2.2);
  const lee=Math.sin(z*.059+edge*.58-side*.9)*Math.cos(edge*.19-z*.26);
  const hummocks=(.025+.085*Math.max(0,waves)**1.35+.060*Math.max(0,lee)+.03*Math.sin(z*.91+edge*1.7))*outer;
  const access=profile.version>=3?(at?._visualAccess!==undefined?at._visualAccess:sideAccessAtStation(z,profile)):null;
  const cleared=sideAccessCoverage(q,z,at?.halfWidth??profile.roadHalfWidth(z),access);
  return base+Math.max(0,berm+hummocks)*(1-.92*cleared);
}
// Reusable analytic ribbons, one packed ribbon + one geometry for both
// shoulders. End rows sample the same world coordinates in adjacent chunks.
// Vary only the shoulder beyond the actual wheel tracks. Canonical
// columns retain their spacing/connectivity and the road/ground seam
// samples the exact same physical q for every profile.
export function physicalRoadOffset(q,halfWidth){
  if(Math.abs(q)<=3.35)return q;
  return q+Math.sign(q)*(halfWidth-4)*smoother((Math.abs(q)-3.35)/.65);
}
// Small immutable topology templates. Geometry-specific BufferAttribute
// objects retain normal upload/disposal ownership; the CPU index data need
// not be regenerated for every cell (including horizon page source cells).
const ribbonIndexTemplates=new Map();
export function makeSurface(isRoad,length,material,options={}) {
  // Retain original (tracks) API used by standalone GraphicsKit consumers.
  const {profile=roadProfile,rows=32,tracks=null,trackEnabled=true}=options?.texture?{tracks:options}:options??{};
  const edges=[4,4.27,4.51,4.75,5.02,5.33,5.68,6.15,6.75,7.50,8.4,9.6,10.7,13,17,25,40,62];
  const spans=isRoad?[Array.from({length:81},(_,i)=>-4+i*.1)]:
    [edges.map(v=>-v).reverse(),edges];
  let columns=0;for(const q of spans) columns+=q.length;
  const verts=(rows+1)*columns;
  const pos=new Float32Array(verts*3), normal=new Float32Array(verts*3),
    color=new Float32Array(verts*3), uv=new Float32Array(verts*2);
  // The actual vertices, normals, track UVs and cross-section are
  // identical at all distances. Resample only the longitudinal indices.
  // Shoulder halves occupy contiguous ranges, so an excluded side costs
  // no vertex submissions and no additional draw call.
  const strides=rows>8?[1,2,4]:[1],key=rows+':'+spans.map(s=>s.length).join(',');
  let cached=ribbonIndexTemplates.get(key);
  if(!cached){
    cached=strides.map(stride=>{
      const ids=new Uint16Array(Math.ceil(rows/stride)*spans.reduce((sum,span)=>sum+span.length-1,0)*6);
      const segments=[];let c=0,k=0;
      for(const span of spans){
        const offset=k;
        for(let r=0;r<rows;r+=stride){
          const next=Math.min(rows,r+stride);
          for(let i=0;i<span.length-1;i++){
            const a=r*columns+c+i,b=a+1,d=next*columns+c+i,e=d+1;
            ids[k++]=a;ids[k++]=d;ids[k++]=b;ids[k++]=b;ids[k++]=d;ids[k++]=e;
          }
        }
        segments.push({offset,count:k-offset});c+=span.length;
      }
      return {ids,segments};
    });
    // One static index buffer per geometry. All LOD ranges are packed
    // inside it; camera/quality changes never allocate or upload a new
    // index buffer and disposal releases the only GPU index resource.
    const all=new Uint16Array(cached.reduce((n,x)=>n+x.ids.length,0)),levels=[];let offset=0;
    for(const x of cached){
      all.set(x.ids,offset);
      levels.push({offset,count:x.ids.length,segments:x.segments.map(seg=>({offset:offset+seg.offset,count:seg.count}))});
      offset+=x.ids.length;
    }
    cached={all,levels};ribbonIndexTemplates.set(key,cached);
  }
  const indices=cached.levels;
  const sideBounds=spans.map(()=>new T.Box3()),drawBox=new T.Box3();
  let active=0;
  const geo=new T.BufferGeometry();
  for(const [name,data,size] of [['position',pos,3],['normal',normal,3],['color',color,3],['uv',uv,2]]) {
    geo.setAttribute(name,new T.BufferAttribute(data,size).setUsage(T.DynamicDrawUsage));
  }
  if(tracks){
    // Horizon shares the material (and its attribute layout), but has zero
    // mask: only the 20 active detailed cells own wheel-contact atlas slots.
    geo.setAttribute('snowTileUV',new T.BufferAttribute(new Float32Array(verts*2),2).setUsage(T.DynamicDrawUsage));
    geo.setAttribute('snowTileMask',new T.BufferAttribute(new Float32Array(verts),1).setUsage(T.DynamicDrawUsage));
  }
  if(isRoad){
    const packed=new Float32Array(verts),initial=spans[0].map(rut);
    for(let i=0;i<verts;i++)packed[i]=initial[i%columns];
    geo.setAttribute('trackShift',new T.BufferAttribute(new Float32Array(verts),1).setUsage(T.DynamicDrawUsage));
    geo.setAttribute('packedTrack',new T.BufferAttribute(packed,1));
  }
  geo.setIndex(new T.BufferAttribute(cached.all,1));geo.setDrawRange(indices[0].offset,indices[0].count);
  geo.userData.columns=columns;
  const mesh=new T.Mesh(geo,material);mesh.name=isRoad?'Packed wheel tracks':'Snow banks and forest floor';
  mesh.receiveShadow=true;
  const norm=new T.Vector3(), cols=spans.flat(),row={},before={},after={};
  const height=isRoad?(q,z,at)=>profile.roadHeight(q,z,at):(q,z,at)=>snowSurfaceHeight(q,z,profile,at);
  const packedAttr=geo.attributes.packedTrack,trackUV=geo.attributes.snowTileUV,trackMask=geo.attributes.snowTileMask;
  function place(z0) {
    const cell=Math.round(z0/length),slot=tracks?((cell%tracks.tileCount)+tracks.tileCount)%tracks.tileCount:0;
    for(let r=0;r<=rows;r++){
      const lz=-length/2+length*r/rows,z=z0+lz,center=profile.curve(z),slope=profile.roadSlope(z),scale=Math.hypot(1,slope);
      const scaleZ=(Math.hypot(1,profile.roadSlope(z+.07))-Math.hypot(1,profile.roadSlope(z-.07)))/.14;
      profile.profileAt(z,row);profile.profileAt(z-.07,before);profile.profileAt(z+.07,after);
      if(!isRoad&&profile.version>=3){row._visualAccess=sideAccessAtStation(z,profile);before._visualAccess=sideAccessAtStation(z-.07,profile);after._visualAccess=sideAccessAtStation(z+.07,profile);}
      for(let i=0;i<columns;i++){
        const q=physicalRoadOffset(cols[i],row.halfWidth),x=q*scale+center,k=r*columns+i,n=k*3;
        pos[n]=x;pos[n+1]=height(q,z,row);pos[n+2]=lz;
        const dq=(height(q+.04,z,row)-height(q-.04,z,row))/.08;
        const dz=(height(q,z+.07,after)-height(q,z-.07,before))/.14-dq*(slope+q*scaleZ)/scale;
        norm.set(-dq/scale,1,-dz).normalize().toArray(normal,n);
        if(isRoad)geo.attributes.trackShift.array[k]=trackOffset(q,z);
        const worn=isRoad?packedSnow(q,z):0, shoulder=isRoad?0:saturate((Math.abs(q)-7)/14);
        if(packedAttr)packedAttr.array[k]=worn;
        const grain=Math.sin(q*2.1+z*.37)*Math.sin(z*1.28+q*.63);
        const plough=Math.sin(z*.145+Math.cos(q*2.2)*.80)*Math.sin(q*2.85+z*.07);
        const teeth=Math.cos(q*11.7+Math.sin(z*.47)*.47)*Math.cos(z*4.85+q*1.1);
        const ridge=saturate((Math.abs(q)-row.halfWidth+.60)/.60)*(1-saturate((Math.abs(q)-row.halfWidth-.50)/2.0));
        // The ploughed crown scatters differently from shaded wind-packed
        // bank hollows. Keep the four compressed contact troughs, but avoid
        // four identical clean "paint stripes": local dirt and bank geometry
        // add irregular broad variation coherent at chunk boundaries.
        const whorls=Math.sin(q*.41+z*.51)*Math.cos(z*.173-q*.9);
        const hollow=saturate(Math.abs(dq)*1.6)*shoulder;
        const wear=isRoad?(.071+.049*plough+.014*teeth+.038*whorls):0;
        const access=row._visualAccess,accessShade=!isRoad&&access? .075*sideAccessCoverage(q,z,row.halfWidth,access)+.14*sideAccessRuts(q,z,row.halfWidth,access):0;
        const shade=.985-worn*wear-shoulder*.13-hollow*.065+grain*(isRoad?.013:.009)+ridge*.025+plough*(isRoad?.022:.016)-accessShade;
        color[n]=shade;color[n+1]=shade;color[n+2]=shade;
        if(tracks&&trackEnabled){
          // Same physical transverse q and the owning cell at shared end rows.
          trackUV.array[k*2]=(saturate((q+tracks.extent)/(2*tracks.extent))*(tracks.columns-1)+.5)/tracks.columns;
          trackUV.array[k*2+1]=(slot*tracks.rows+(r/rows)*(tracks.rows-1)+.5)/(tracks.rows*tracks.tileCount);
          trackMask.array[k]=1-saturate((Math.abs(q)-tracks.extent+.30)/.30);
        }
        uv[k*2]=isRoad?(q+4)/3.7:(x/4.2);
        const d=isRoad?4.1:4.2;uv[k*2+1]=lz/d+((z0/d)%1);
      }
    }
    for(const key of ['position','normal','color','uv']) geo.attributes[key].needsUpdate=true;
    if(packedAttr)packedAttr.needsUpdate=geo.attributes.trackShift.needsUpdate=true;
    if(trackUV)trackUV.needsUpdate=trackMask.needsUpdate=true;
    geo.computeBoundingBox();geo.computeBoundingSphere();
    // Lateral world x is monotonically ordered along each row: only
    // endpoints are needed, using conservative y/z extents of the full
    // ribbon. Avoid any new pass over thousands of surface vertices.
    let col=0;
    for(let i=0;i<spans.length;i++){
      const b=sideBounds[i];b.copy(geo.boundingBox);let minX=Infinity,maxX=-Infinity;
      for(let r=0;r<=rows;r++){
        minX=Math.min(minX,pos[(r*columns+col)*3]);
        maxX=Math.max(maxX,pos[(r*columns+col+spans[i].length-1)*3]);
      }
      b.min.x=minX;b.max.x=maxX;col+=spans[i].length;
    }
  }
  function lod(distance,quality='balanced'){
    if(indices.length===1)return;
    const mid=quality==='eco'?40:quality==='high'?76:56;
    const distant=quality==='eco'?84:quality==='high'?148:112;
    const next=distance<(active===0?mid+12:mid)?0:distance<(active<2?distant+12:distant)?1:2;
    if(next!==active){active=next;geo.setDrawRange(indices[active].offset,indices[active].count);}
  }
  function cull(frustum){
    const {segments,offset,count}=indices[active];
    if(segments.length===1){
      mesh.visible=frustum.intersectsBox(drawBox.copy(sideBounds[0]).applyMatrix4(mesh.matrixWorld));
      geo.setDrawRange(offset,count);return;
    }
    const a=frustum.intersectsBox(drawBox.copy(sideBounds[0]).applyMatrix4(mesh.matrixWorld));
    const b=frustum.intersectsBox(drawBox.copy(sideBounds[1]).applyMatrix4(mesh.matrixWorld));
    mesh.visible=a||b;
    if(a&&b)geo.setDrawRange(offset,count);
    else if(a||b){const segment=segments[a?0:1];geo.setDrawRange(segment.offset,segment.count);}
    else geo.setDrawRange(0,0);
  }
  return {mesh,place,lod,cull};
}

// One shared draw for paired snow delineators. The stripe follows each
// cylinder's local height, including minor tilt and partial burial.
export function makeSnowMarkers(optics,count,length,profile=roadProfile) {
  const geo=new T.CylinderGeometry(.048,.058,1,10);
  const m=new SnowMaterial({roughness:.72,metalness:0});
  const h=positionGeometry.y;
  const band=smoothstep(.145,.168,h).mul(float(1).sub(smoothstep(.275,.303,h)));
  // Rave34 reference 64 s: exposed white reflective stake, red band high
  // above the snow. The buried stem may stay darker; no luminous white mesh.
  const paint=mix(vec3(.25,.25,.24),vec3(.70,.71,.71),smoothstep(-.30,-.16,h));
  m.colorNode=mix(paint,vec3(.49,.047,.028),band);
  m.crystals=optics.markerReturn().mul(band);
  const mesh=new T.InstancedMesh(geo,m,2*count),mount=new T.Object3D();
  mesh.name='Roadside snow markers';
  function place(first) {
    const anchor=mesh.parent?.userData?.ndDrawSpace?.originZ??0;mesh.position.z=anchor;
    for(let i=0;i<2*count;i++){
      const side=i%2?1:-1;let z=(first+Math.floor(i/2))*length+7;
      let q=side*(profile.roadHalfWidth(z)+.44+.08*Math.sin(z*.081));
      const access=sideAccessAtStation(z,profile);
      if(sideAccessCoverage(q,z,profile.roadHalfWidth(z),access)>.10){z+=z<access.z?-5:5;q=side*(profile.roadHalfWidth(z)+.44+.08*Math.sin(z*.081));}
      mount.position.set(profile.curve(z)+q*Math.hypot(1,profile.roadSlope(z)),snowSurfaceHeight(q,z,profile)+.29,z-anchor);
      mount.rotation.z=.039*Math.sin(z*.44+side);
      mount.updateMatrix();mesh.setMatrixAt(i,mount.matrix);
    }
    mesh.instanceMatrix.needsUpdate=true;
    mesh.computeBoundingSphere();
  }
  return {mesh,place,dispose(){mesh.removeFromParent();mesh.dispose();geo.dispose();m.dispose();}};
}
