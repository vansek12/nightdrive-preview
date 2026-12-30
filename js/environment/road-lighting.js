import * as T from 'three';
import {Fn,If,float,vec4,uniform,positionWorld,normalWorldGeometry,smoothstep,min,max,abs,dot} from 'three/tsl';
import {roadProfile} from './road-shape.js';
import {cellRandom} from './world-seed.js';
import {absoluteSurface} from '../render/draw-space.js';
import {makeLocalScatterGeometry,makeLocalScatterMaterial,createColumnShadowField} from '../graphics/local-air-lighting.js';

// Emissive cores and depth-tested haze are separate from physical lights.
// A constant pool of nearest three point lights avoids a shader variant each
// time a lamp crosses a segment boundary; lamps beyond the range get no spill.
export const LAMP_EVERY=3;
export const coolLamp=index=>Math.abs(index%2)===1;
// Actual outages change the emitter, not a darkness overlay. Each block is
// independent, with at least six working fixtures between possible dark runs.
export function streetLampLit(profile,index){
  if(profile.version<2||Math.abs(index)<4)return true;
  const block=Math.floor(index/9),phase=index-block*9;
  const sample=cellRandom(profile.seed,block,0x93);
  const start=1+Math.floor(cellRandom(profile.seed,block,0x94)*4);
  const count=sample<.26?3:sample<.56?1:0;
  return phase<start||phase>=start+count;
}

// The old tungsten-like practical and modern neutral LED remain physically
// separate fixtures. Use one spectrum for road spill, illuminated snow and
// the warm bulk of the glass bulb; the amber lamp is the brighter practical.
// The Rave34 warm pool is visibly stronger than the cool LED, not a
// white-balanced replacement. Keep independent real fixture spectra/powers.
export const STREET_EMISSION=Object.freeze({
  warm:Object.freeze({color:'#ff8a20',intensity:750}),
  cool:Object.freeze({color:'#cce4ff',intensity:285})
});
// V3 photometric calibration: similar warm road energy through a less
// monochromatic sodium-like spectrum, brighter cold LED practical. Legacy
// V1/V2 remain exact and all consumers receive the actual light spectrum.
export const STREET_EMISSION_V3=Object.freeze({
  warm:Object.freeze({color:'#ffa747',intensity:650}),
  cool:Object.freeze({color:'#cce4ff',intensity:320})
});
export const streetEmission=version=>version>=3?STREET_EMISSION_V3:STREET_EMISSION;
const bendHint=(profile,z)=>Math.atan2(profile.curve(z+1)-profile.curve(z-1),2);
const lampOffset=(profile,z)=>profile.roadHalfWidth(z)-4;
const lampBase=(profile,z)=>profile.elevation(z)-(4.88+lampOffset(profile,z))*profile.roadBank(z);
function socket(profile,z,target) {
  const t=bendHint(profile,z),c=Math.cos(t),s=Math.sin(t),off=3.30+lampOffset(profile,z);
  target.set(profile.curve(z)-off*c,lampBase(profile,z)+5.63,z+off*s);
  return target;
}
function makeHalo(){
  const n=96,data=new Uint8Array(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const dx=((x+.5)/n-.5)*2,dy=((y+.5)/n-.5)*2;
    const r2=dx*dx+dy*dy,i=(x+y*n)*4;
    data[i]=data[i+1]=data[i+2]=255;
    // Small lamp core surrounded by a broad, softly decaying scattering
    // envelope; no hard disk and no ambient light in unlit sky.
    const soft=Math.exp(-2.2*r2)*.40,near=Math.exp(-12*r2)*.27,core=Math.exp(-85*r2)*.43;
    data[i+3]=r2>=1?0:Math.round(255*(soft+near+core)*(1-r2)**1.4);
  }
  const map=new T.DataTexture(data,n,n);map.colorSpace=T.SRGBColorSpace;
  map.generateMipmaps=true;map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;return map;
}
function makeStreak(){
  const w=192,h=24,data=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const dx=((x+.5)/w-.5)*2,dy=((y+.5)/h-.5)*2;
    // Thin horizontal anamorphic flare with a tight luminous core.
    const along=Math.exp(-5.2*dx*dx)*(1-dx*dx)**1.2;
    const across=Math.exp(-24*dy*dy)+Math.exp(-5.5*dy*dy)*.22;
    const v=Math.min(1,Math.abs(dx)>=1?0:along*across),i=(x+y*w)*4;
    data[i]=data[i+1]=data[i+2]=255;data[i+3]=Math.round(255*v);
  }
  const map=new T.DataTexture(data,w,h);map.colorSpace=T.SRGBColorSpace;
  map.generateMipmaps=true;map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.needsUpdate=true;return map;
}
// Soft geometric self-shadow, not a second render. Point-to-area lamp rays
// are intersected with the measured E60 roof and chassis in body coordinates.
// Real openings remain lit at grazing angles; overhead light cannot teleport
// through the opaque roof. The lower plate contributes contact under the car.
// The approximation is local to the vehicle, not a global shadow-map claim.
// E60 GLB cabin coordinates: centre headliner reaches 1.266 m while its
// outer skin reaches 1.319 m. The former 1.215 m plane and 1.205 m early
// cut-off illuminated both headliner and visor through opaque steel.
const roof={y:1.278,x:.58,z0:-.34,z1:1.00,radius:.14,feather:.05,near:.0015,full:.011};
// The eaves/upper rail are lower and wider than the crown. A second
// thin sheet approximates this curvature without shadowing the open windows.
const eaves={y:1.249,x:.67,z0:-.44,z1:1.045,radius:.125,feather:.05,near:.0015,full:.011};
// The opaque headliner extends below the outer roof skin. At oblique
// incidence its edge also shades the upper rim of the steering wheel.
const header={y:1.159,x:.674,z0:-.411,z1:1.023,radius:.125,feather:.057};
// F87's authored vertices after model scale/CG alignment: headliner up to
// 1.392 m, painted crown up to 1.434 m. The windshield is farther back
// than E60's, so the crown, eaves and header each use their own z span.
const m2Roof={...roof,y:1.405,x:.53,z0:.08,z1:1.15};
const m2Eaves={...eaves,y:1.346,z0:-.12,z1:1.18};
const m2Header={...header,y:1.295,z0:-.18,z1:1.21};
// Actual F87 GLB ray intersections under the adjacent LED: opaque dashboard
// top at y=.979-1.000, z=-.70..-.48. This shades the lower controls/hub, not
// the true exposed top skin, unobstructed outer side, or E60 dashboard.
const m2Dash={y:.988,x:.56,z0:-.88,z1:-.44,radius:.075,feather:.025,near:.0015,full:.011};
const belt={y:.82,x:.785,z0:-1.10,z1:1.32,radius:.15,feather:.055};
const chassis={y:.43,x:.82,z0:-2.06,z1:2.20,radius:.24,feather:.19};
function occlusionNode(p,l,panel) {
  const relative=l.sub(p),distance=float(panel.y).sub(p.y);
  const t=distance.div(max(.0001,relative.y));
  const cross=p.add(relative.mul(t));
  const x=float(panel.x).sub(abs(cross.x));
  const z=min(cross.z.sub(panel.z0),float(panel.z1).sub(cross.z));
  const corner=max(0,float(panel.radius).sub(abs(x.sub(z))));
  const margin=min(x,z).sub(corner.mul(corner).mul(.25/panel.radius)), f=panel.feather;
  return smoothstep(-f,f,margin).mul(smoothstep(panel.near??.011,panel.full??.09,distance))
    .mul(smoothstep(.01,.08,relative.y.sub(distance)));
}
// Intersect the light segment with the near side of the greenhouse.
// A-pillars rake back towards the roof. Keep the space between posts open.
function postNode(p,l){
  const d=l.sub(p),side=d.x.sign();
  const t=float(.715).sub(p.x.mul(side)).div(max(abs(d.x),.0001));
  const q=p.add(d.mul(t));
  const edge=min(abs(q.z.add(1.05).sub(q.y.sub(.82).mul(1.78))),abs(q.z.sub(.25)));
  return float(1).sub(smoothstep(.04,.084,edge))
    .mul(smoothstep(.79,.84,q.y)).mul(float(1).sub(smoothstep(1.19,1.235,q.y)))
    .mul(smoothstep(.001,.01,t)).mul(float(1).sub(smoothstep(.99,1,t)));
}
// The opaque upper side rail extends beyond the flat crown/eaves. Intersect
// the ray with its outer side at x=.785m: a tall lamp beside the vehicle
// must not shine into the wheel/visor just above the open side-window edge.
// This models sheet metal, not a local multiplier on all cabin lighting.
function upperRailNode(p,l,f87,normal){
  const d=l.sub(p),side=d.x.sign(),t=float(.785).sub(p.x.mul(side)).div(max(abs(d.x),.0001));
  const q=p.add(d.mul(t)),shift=f87.mul(.20),up=f87.mul(.105);
  const solid=smoothstep(float(1.115).add(up),float(1.195).add(up),q.y)
    .mul(float(1).sub(smoothstep(float(1.345).add(up),float(1.46).add(up),q.y)))
    .mul(smoothstep(float(-.64).add(shift),float(-.50).add(shift),q.z))
    .mul(float(1).sub(smoothstep(float(1.05).add(shift),float(1.19).add(shift),q.z)))
    .mul(smoothstep(.001,.010,t)).mul(float(1).sub(smoothstep(.99,1,t)));
  const inside=smoothstep(.70,.77,p.y).mul(float(1).sub(smoothstep(.775,.805,abs(p.x))))
    .mul(smoothstep(-1.22,-1.05,p.z)).mul(float(1).sub(smoothstep(1.16,1.30,p.z)));
  // Upward/outward-facing high outer skins are not the inner headliner.
  const painted=smoothstep(.68,.75,abs(p.x)).mul(smoothstep(1.10,1.19,p.y))
    .mul(smoothstep(.18,.45,max(normal.y,normal.x.mul(p.x.sign()))));
  return solid.mul(inside).mul(float(1).sub(painted));
}
export function localCarLightVisibility(receiver,emitter,variant='m5',receiverNormal=null) {
  const clamp=x=>Math.max(0,Math.min(1,x)),smooth01=x=>{x=clamp(x);return x*x*(3-2*x);};
  function block(panel) {
    const dy=emitter.y-receiver.y,h=panel.y-receiver.y,t=h/Math.max(.0001,dy);
    const x=receiver.x+(emitter.x-receiver.x)*t,z=receiver.z+(emitter.z-receiver.z)*t;
    const a=panel.x-Math.abs(x),b=Math.min(z-panel.z0,panel.z1-z);
    const margin=Math.min(a,b)-.25/panel.radius*Math.max(0,panel.radius-Math.abs(a-b))**2;
    return smooth01((margin+panel.feather)/(2*panel.feather))*smooth01((h-(panel.near??.011))/((panel.full??.09)-(panel.near??.011)))
      *smooth01((dy-h-.01)/.07);
  }
  const dx=emitter.x-receiver.x,t=(.715-receiver.x*Math.sign(dx))/Math.max(.0001,Math.abs(dx));
  const y=receiver.y+t*(emitter.y-receiver.y),z=receiver.z+t*(emitter.z-receiver.z);
  const edge=Math.min(Math.abs(z+1.05-(y-.82)*1.78),Math.abs(z-.25));
  const post=smooth01((.084-edge)/.044)*smooth01((y-.79)/.05)*smooth01((1.235-y)/.045)
    *smooth01((t-.001)/.009)*smooth01((1-t)/.01);
  const ceiling=variant==='m2'?Math.max(block(m2Roof),block(m2Eaves),block(m2Header)):Math.max(block(roof),block(eaves),block(header));
  const outer=variant==='m2'&&receiverNormal?smooth01((receiver.y-1.22)/.065)*smooth01((receiverNormal.y-.04)/.21):0;
  const f=variant==='m2'?1:0,step=(a,b,x)=>smooth01((x-a)/(b-a)),side=Math.sign(dx),tr=(.785-receiver.x*side)/Math.max(.0001,Math.abs(dx));
  const qy=receiver.y+tr*(emitter.y-receiver.y),qz=receiver.z+tr*(emitter.z-receiver.z),shift=f*.20,up=f*.105;
  const rail=step(1.115+up,1.195+up,qy)*(1-step(1.345+up,1.46+up,qy))*step(-.64+shift,-.50+shift,qz)*(1-step(1.05+shift,1.19+shift,qz))*step(.001,.01,tr)*(1-step(.99,1,tr));
  const inside=step(.70,.77,receiver.y)*(1-step(.775,.805,Math.abs(receiver.x)))*step(-1.22,-1.05,receiver.z)*(1-step(1.16,1.30,receiver.z));
  const painted=receiverNormal?step(.68,.75,Math.abs(receiver.x))*step(1.10,1.19,receiver.y)*step(.18,.45,Math.max(receiverNormal.y,receiverNormal.x*Math.sign(receiver.x))):0;
  const dash=f?block(m2Dash)*step(.68,.76,receiver.y)*(1-step(.72,.80,Math.abs(receiver.x)))*step(-1.0,-.90,receiver.z)*(1-step(-.25,-.16,receiver.z)):0;
  return 1-.97*Math.max(ceiling*(1-outer),block(chassis),block(belt),post,rail*inside*(1-painted),dash);
}
function makeOccluder(){
  const inverse=uniform(new T.Matrix4()),f87=uniform(0);
  const choose=(a,b)=>{const p={...a};for(const k of ['y','x','z0','z1'])p[k]=float(a[k]).add(f87.mul(b[k]-a[k]));return p;};
  const crown=choose(roof,m2Roof),rail=choose(eaves,m2Eaves),liner=choose(header,m2Header);
  const emitters=[];
  let vehicle=null;
  const local=(point)=>inverse.mul(vec4(point,1)).xyz;
  return {setVehicle(body,id){vehicle=body||null;f87.value=(id==='m2'||(id==null&&body?.parent?.name==='BMW M2 Competition'))?1:0;},
    update(){
      if(vehicle){vehicle.updateWorldMatrix(true,false);inverse.value.copy(vehicle.matrixWorld).invert();}
      for(const entry of emitters){
        if(!vehicle){entry.proximity.value=0;continue;}
        // Lamp position in E60 local metres. Recalculate once per frame on CPU;
        // at 60 m lamp spacing, at most one light has non-zero mask budget.
        const p=entry.relative.value.copy(entry.source.value).applyMatrix4(inverse.value);
        const t=Math.max(0,Math.min(1,(24-Math.hypot(p.x,p.z))/6));
        entry.proximity.value=t*t*(3-2*t);
      }
    },
    visibility(source) {
      const relative=uniform(new T.Vector3()),proximity=uniform(0);
      emitters.push({source,relative,proximity});
      return Fn(()=>{
        const visibility=float(1).toVar();
        // Uniform light-culling first: distant street lamps never touch the
        // per-pixel vehicle model. Then early-out for forest, sky, higher paint
        // and road pixels outside the compact soft-contact-shadow footprint.
        If(proximity.greaterThan(.001),()=>{
          const p=local(absoluteSurface).toVar();
          const x=abs(p.x),z=abs(p.z);
          If(x.lessThan(4.8).and(z.lessThan(6.7)).and(p.y.greaterThan(-1.0)).and(p.y.lessThan(crown.y)),()=>{
            const bounds=float(1).sub(smoothstep(3.2,4.8,x).max(smoothstep(4.9,6.7,z)));
            const body=max(occlusionNode(p,relative,chassis),occlusionNode(p,relative,belt));
            const ceiling=max(occlusionNode(p,relative,crown),max(occlusionNode(p,relative,rail),occlusionNode(p,relative,liner))).toVar();
            const localN=inverse.mul(vec4(normalWorldGeometry,0)).xyz;
            If(f87.greaterThan(.5),()=>{
              // The high upward-facing F87 paint/eave skin is outside the
              // cabin, not the underside of its ceiling panel. Keep its
              // direct light without putting a screen mask on the image.
              ceiling.mulAssign(float(1).sub(smoothstep(1.22,1.285,p.y).mul(smoothstep(.04,.25,localN.y))));
              const dash=occlusionNode(p,relative,m2Dash).mul(smoothstep(.68,.76,p.y))
                .mul(float(1).sub(smoothstep(.72,.80,x))).mul(smoothstep(-1.0,-.90,p.z))
                .mul(float(1).sub(smoothstep(-.25,-.16,p.z)));
              ceiling.assign(max(ceiling,dash));
            });
            const carBlock=max(body,max(ceiling,max(postNode(p,relative),upperRailNode(p,relative,f87,localN))));
            visibility.assign(float(1).sub(carBlock.mul(bounds).mul(proximity).mul(.97)));
          });
        });
        return visibility;
      })();
    }};
}
export function lampKit(version=1) {
  const modern=version>=3,emission=streetEmission(version),warmColor=emission.warm.color,coolColor=emission.cool.color;
  const bulb=new T.MeshStandardMaterial({color:0x101010,roughness:.5,emissive:new T.Color(18.5,9.2,2.1),emissiveIntensity:1});
  const led=new T.MeshStandardMaterial({color:0x101010,roughness:.5,emissive:new T.Color(10.7,11.0,11.8),emissiveIntensity:1});
  const dark=version>=2?new T.MeshStandardMaterial({color:'#3c4143',roughness:.43}):undefined;
  const enamel=new T.MeshStandardMaterial({color:'#39464b',roughness:.72,metalness:.18});
  const timber=new T.MeshStandardMaterial({color:'#524339',roughness:.96});
  const map=makeHalo(),halo=new T.SpriteMaterial({map,color:'#ff9d3b',transparent:true,
    opacity:.38,blending:T.AdditiveBlending,depthWrite:false,depthTest:true});
  halo.color.set(warmColor).multiplyScalar(modern?1.50:2.4);
  const coolHalo=halo.clone();coolHalo.color.setRGB(1.15,1.26,1.38);halo.opacity=modern?.51:.74;coolHalo.opacity=modern?.55:.63;
  const streakMap=makeStreak(),streak=new T.SpriteMaterial({map:streakMap,color:'#ff9d3b',transparent:true,
    opacity:.23,blending:T.AdditiveBlending,depthWrite:false,depthTest:true});
  streak.color.set(warmColor).multiplyScalar(1.65);
  const coolStreak=streak.clone();coolStreak.color.setRGB(1.10,1.20,1.30);streak.opacity=.18;
  // Local 3D pool. Unlike a billboard it casts an actual world-facing
  // silhouette and disappears behind opaque geometry or into distance.
  const beam=makeLocalScatterGeometry({axial:12,crossed:7,concentrate:true});
  const warm=makeLocalScatterMaterial(warmColor,{strength:modern?.125:.18,reach:95,anisotropy:.38,street:true});
  const cold=makeLocalScatterMaterial(coolColor,{strength:modern?.119:.125,reach:95,anisotropy:.38,street:true});
  const veil=warm.material,coolVeil=cold.material;
  const wire=new T.LineBasicMaterial({color:version>=3?'#3c4650':'#272b2f',fog:true});
  return {bulb,led,...(dark?{dark}:{}),enamel,timber,halo,coolHalo,streak,coolStreak,streakMap,veil,coolVeil,wire,map,beam,post:new T.CylinderGeometry(.075,.115,5.95,6),
    arm:new T.BoxGeometry(1.76,.085,.09),hood:new T.BoxGeometry(.61,.15,.25),
    core:new T.BoxGeometry(.36,.055,.17)};
}
function fixtureDetail(profile,cool,kit,post,hood){
  if(profile.version<3)return;
  post.scale.set(cool?.86:1,1,cool?.86:1);
  hood.scale.set(cool?1.12:1,cool?.76:1,cool?1.05:1);
}
export function makeLamp(kit,length,profile=roadProfile) {
  const group=new T.Group();group.name='Road lamp and cable';
  const base=new T.Group();group.add(base);let core,post,hood;
  for(const [geo,mat,x,y] of [
    [kit.post,kit.timber,-4.88,2.94],[kit.arm,kit.enamel,-4.02,5.82],
    [kit.hood,kit.enamel,-3.3,5.77],[kit.core,kit.bulb,-3.3,5.663]
  ]){const mesh=new T.Mesh(geo,mat);mesh.position.set(x,y,0);base.add(mesh);if(geo===kit.core)core=mesh;if(geo===kit.post)post=mesh;if(geo===kit.hood)hood=mesh;}
  const halo=new T.Sprite(kit.halo);halo.position.set(-3.3,5.65,0);halo.scale.set(3.9,3.2,1);base.add(halo);
  const streak=new T.Sprite(kit.streak);streak.position.set(-3.3,5.65,0);streak.scale.set(16.5,1.1,1);base.add(streak);
  const veil=new T.Mesh(kit.beam,kit.veil);veil.position.set(-3.3,5.63,0);
  veil.quaternion.setFromUnitVectors(new T.Vector3(0,0,-1),new T.Vector3(.14,-1,0).normalize());
  veil.scale.set(10.6,9.4,6.2);base.add(veil);
  const postShadow={x:0,y:0,z:0,radius:.115,height:5.935},shadows=[];
  let quality='balanced',lit=true;
  const geom=new T.BufferGeometry(),verts=new Float32Array(11*3);
  geom.setAttribute('position',new T.BufferAttribute(verts,3).setUsage(T.DynamicDrawUsage));
  const span=new T.Line(geom,kit.wire);group.add(span);
  function place(cell,z0) {
    group.visible=(cell%LAMP_EVERY===0);shadows.length=group.visible?1:0;
    if(!group.visible)return;shadows[0]=postShadow;
    const index=cell/LAMP_EVERY,cool=coolLamp(index);
    lit=streetLampLit(profile,index);
    fixtureDetail(profile,cool,kit,post,hood);postShadow.radius=profile.version>=3&&cool?.115*.86:.115;
    core.material=lit?(cool?kit.led:kit.bulb):(kit.dark??kit.enamel);
    halo.visible=lit;setQuality(quality);
    halo.material=cool?kit.coolHalo:kit.halo;halo.scale.set(cool?(profile.version>=3?5.3:6.6):profile.version>=3?5.6:8.3,cool?(profile.version>=3?4.8:6.0):profile.version>=3?4.6:7.8,1);
    streak.material=cool?kit.coolStreak:kit.streak;streak.scale.set(cool?8:7,.72,1);veil.material=cool?kit.coolVeil:kit.veil;
    const za=z0,zb=z0-LAMP_EVERY*length,ta=bendHint(profile,za),tb=bendHint(profile,zb);
    const wa=lampOffset(profile,za),wb=lampOffset(profile,zb),ya=lampBase(profile,za),yb=lampBase(profile,zb);
    base.position.set(profile.curve(za)-wa*Math.cos(ta),ya,wa*Math.sin(ta));base.rotation.y=ta;
    postShadow.x=profile.curve(za)-(4.88+wa)*Math.cos(ta);postShadow.z=za+(4.88+wa)*Math.sin(ta);postShadow.y=ya;
    // Endpoints meet the next pole through bends, changing widths and grades.
    const ax=postShadow.x,az=postShadow.z-za;
    const bx=profile.curve(zb)-(4.88+wb)*Math.cos(tb),bz=zb-za+(4.88+wb)*Math.sin(tb);
    for(let i=0;i<11;i++){const t=i/10;verts[i*3]=ax+(bx-ax)*t;
      verts[i*3+1]=ya+(yb-ya)*t+5.72-.93*Math.sin(t*Math.PI);verts[i*3+2]=az+(bz-az)*t;}
    geom.attributes.position.needsUpdate=true;geom.computeBoundingSphere();
  }
  function setQuality(q){quality=q;veil.visible=lit&&q!=='eco'&&q!=='low';streak.visible=lit&&q!=='eco'&&q!=='low';}
  return {group,place,geom,setQuality,shadowOccluders:()=>shadows};
}
// Distant silhouette and real emissive lamp core from the same fixture.
// No extra light, scatter volume, halo, wire draw or shadow beyond the local
// light pool; the geometry switches to the identical source on approach.
export function makeHorizonLamp(kit,profile=roadProfile){
  const group=new T.Group();group.name='Far road lamp';let core,post,hood;
  for(const [geo,mat,x,y] of [
    [kit.post,kit.timber,-4.88,2.94],[kit.arm,kit.enamel,-4.02,5.82],
    [kit.hood,kit.enamel,-3.3,5.77],[kit.core,kit.bulb,-3.3,5.663]]){
    const m=new T.Mesh(geo,mat);m.position.set(x,y,0);group.add(m);if(geo===kit.core)core=m;if(geo===kit.post)post=m;if(geo===kit.hood)hood=m;
  }
  function place(cell,z){
    group.visible=cell%LAMP_EVERY===0;if(!group.visible)return;
    const theta=bendHint(profile,z),off=lampOffset(profile,z);
    group.position.set(profile.curve(z)-off*Math.cos(theta),lampBase(profile,z),off*Math.sin(theta));
    group.rotation.y=theta;const index=cell/LAMP_EVERY,cool=coolLamp(index);fixtureDetail(profile,cool,kit,post,hood);core.material=streetLampLit(profile,index)?(cool?kit.led:kit.bulb):(kit.dark??kit.enamel);
  }
  return {group,place};
}
// The reflector directs the beam toward the carriageway, not behind its
// roadside pole. The forward pool and its actual ice reflection remain
// unchanged. This is the back side of the emitter in road-local metres.
export function streetBacklightFactor(across,down){
  const t=Math.max(0,Math.min(1,(-across/Math.max(.16,down)-.06)/.62));return 1-.84*t*t*(3-2*t);
}
// One angular output for both the real point emitter and airborne incident
// radiance. Keep the rear baffle / downward shade identical in each path.
export function streetFixtureDistribution(delta,axis,modern=false){
  const down=delta.y.negate(),along=dot(delta.xz,axis),across=delta.x.mul(axis.y).sub(delta.z.mul(axis.x));
  const aperture=down.max(.16);
  const spread=along.mul(along).mul(.12).add(across.mul(across).mul(modern?.46:.36)).div(aperture.mul(aperture));
  const hood=float(1).sub(smoothstep(.32,modern?1.80:1.95,spread)).mul(modern?.955:.93).add(modern?.045:.07);
  const back=float(1).sub(smoothstep(.06,modern?.62:.68,across.negate().div(aperture)).mul(modern?.92:.84));
  return hood.mul(back).mul(smoothstep(modern?-.10:-.40,1.55,down).mul(modern?.99:.96).add(modern?.01:.04));
}
export function streetFixtureDistributionAt(delta,axis={x:0,y:1},modern=false){
  const step=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
  const down=-delta.y,along=delta.x*axis.x+delta.z*axis.y,across=delta.x*axis.y-delta.z*axis.x,ap=Math.max(.16,down);
  const spread=(.12*along*along+(modern?.46:.36)*across*across)/(ap*ap);
  const back=modern?1-.92*step(.06,.62,-across/ap):streetBacklightFactor(across,down);
  return ((modern?.045:.07)+(modern?.955:.93)*(1-step(.32,modern?1.80:1.95,spread)))*back*((modern?.01:.04)+(modern?.99:.96)*step(modern?-.10:-.40,1.55,down));
}
export function lampLights(scene,length,profile=roadProfile) {
  const modern=profile.version>=3,emission=streetEmission(profile.version),interval=LAMP_EVERY*length,occluder=makeOccluder(),powers=[],fields=[],roadAxes=[];
  const lights=Array.from({length:3},(_,i)=>{
    const l=new T.PointLight('#ffc080',170,32,2);l.name='Roadside light pool';
    const source=uniform(l.position),power=uniform(new T.Color());
    // Downward, elongated street distribution. The reflector sends more light
    // along the road than across it and very little into high branches. Keep a
    // soft outer penumbra; don't hide vegetation with a screen-space shadow.
    const delta=absoluteSurface.sub(source),axis=uniform(new T.Vector2(0,1));roadAxes.push(axis);
    l.userData.roadAxis=axis.value;l.userData.streetOpticsV3=modern;
    const fixtureShade=streetFixtureDistribution(delta,axis,modern);
    // PointLightNode uses this color node directly as linear radiant intensity.
    const field=createColumnShadowField(2);field.setQuality('balanced',1);fields.push(field);
    // At 60 m spacing the adjacent socket is at least 30 m minus its
    // lateral mount offset away in Z. Only the middle lamp can enter the
    // 24 m vehicle shadow field. Shorter custom segments keep all three.
    const carMask=i===1||interval<60?occluder.visibility(source):float(1);
    l.colorNode=power.mul(fixtureShade).mul(carMask).mul(field.visibility(source,absoluteSurface));
    powers.push(power);scene.add(l);return l;
  });
  let prior=NaN,previousList=null,quality='balanced';
  function refreshFields(list){if(!list)return; for(let i=0;i<lights.length;i++)fields[i].setOccluders(list,lights[i].position,null,23);}
  function setOccluders(list){previousList=list;refreshFields(list);}
  function setQuality(q){if(q===quality)return;quality=q;for(const f of fields)f.setQuality(q,q==='balanced'||q==='medium'?1:2);refreshFields(previousList);}
  return {lights,setVehicle:occluder.setVehicle,setOccluders,setQuality,update(z){const center=Math.round(z/interval);if(center!==prior){prior=center;
    for(let i=0;i<3;i++){const index=center-1+i,light=lights[i],cool=coolLamp(index);
      light.color.set(cool?emission.cool.color:emission.warm.color);
      const heading=bendHint(profile,index*interval);roadAxes[i].value.set(Math.sin(heading),Math.cos(heading));
      light.intensity=streetLampLit(profile,index)?(cool?emission.cool.intensity:emission.warm.intensity):0;light.userData.coolLamp=cool;
      powers[i].value.copy(light.color).multiplyScalar(light.intensity);
      socket(profile,index*interval,light.position);}refreshFields(previousList);}occluder.update();},
    dispose(){for(const l of lights)scene.remove(l);}};
}
