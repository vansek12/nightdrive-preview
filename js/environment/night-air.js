import * as T from 'three';
import {cameraPosition, positionWorld, positionWorldDirection, uniform, float, fog, normalize, vec3, dot, smoothstep, max, min, mix, atan, tan, exp, Fn, If, diffuseColor, normalWorldGeometry} from 'three/tsl';
import {materialColor,output,vec4,array,Loop} from 'three/tsl';
import {winterNightFog, horizonAir, skyRadiance} from './air-transport.js';
import {makeCloudNoise,smooth} from './noise.js';
import {clamp} from './world-seed.js';
import {absolutePoint,absoluteSurface,drawOriginZ} from '../render/draw-space.js';
import {streetFixtureDistribution,streetFixtureDistributionAt} from './road-lighting.js';

// One low-resolution linear HDR light probe for car paint/trim. Adapted from
// WHITE SILENCE Atmosphere.lightProbe. Snow stays rough; no "wet road" overlay.
function makeProbe() {
  const w=128,h=64,out=new Uint16Array(w*h*4),half=T.DataUtils.toHalfFloat;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const phi=(x+.5)/w*2*Math.PI-Math.PI, alt=((y+.5)/h-.5)*Math.PI;
    const up=Math.sin(alt), toward=Math.cos(phi-1.1)*Math.cos(alt);
    const sky=smooth((up+.05)/.12),horizon=Math.exp(-((up-.07)**2)/.09);
    const cloud=Math.sin(4*phi+.7)*Math.sin(alt*9+.18)+.41*Math.cos(8*phi-alt*11);
    const window=Math.max(0,toward)**4*Math.exp(-((up-.23)**2)/.065);
    const treeLine=smooth((up-.028-.035*Math.sin(phi*17)-.015*Math.cos(phi*39))/.18);
    const air=(.003+.013*horizon+.0012*cloud+.034*window)*(.2+.8*treeLine);
    const ground=.0012+.0042*Math.max(0,-up)+.0018*horizon;
    const t=ground+(air-ground)*sky,k=(y*w+x)*4;
    out[k]=half(t*.95);out[k+1]=half(t*.97);out[k+2]=half(t);out[k+3]=half(1);
  }
  const map=new T.DataTexture(out,w,h,T.RGBAFormat,T.HalfFloatType);
  map.name='NightDrive • overcast night probe';
  map.mapping=T.EquirectangularReflectionMapping;map.colorSpace=T.LinearSRGBColorSpace;
  map.minFilter=map.magFilter=T.LinearFilter;map.needsUpdate=true;return map;
}

// Appearance-only kilometre-scale overcast adapted to a 200 m forest corridor.
// Moonlit direction, dry headlight foreground, denser low banks; one output transform.
// Relative scatterer concentration at an actual lamp. Coherent drifting banks
// are evaluated at three fixed emitters, not by ray marching on every pixel.
// Clear air keeps a small background population; headlamps/ambient are separate.
export function streetAirConcentration(snow,humidity,x,z,windX,windZ){
  const s=clamp(snow,0,1),h=clamp(humidity,0,1),px=x-windX*.48,pz=z-windZ*.48;
  const bank=.56*Math.sin(px*.083+pz*.046)+.44*Math.sin(px*-.041+pz*.093+1.7);
  return (.29+.34*h+1.22*s+.55*s*s)*(1+.18*s*bank);
}
// Actual ambient radiance in the medium is incident irradiance integrated
// over solid angle, not the terminal sky/background display colour. A
// dark forest-facing aerosol cannot glow like a bright horizon behind it.
export function ambientMediumLuminance(skyIrradiance,groundIrradiance,moonIrradiance,cosine){
  return (.76*skyIrradiance+.24*groundIrradiance)/Math.PI+moonIrradiance*airPhase(cosine,.60);
}
export function airPhase(cosine,g=.66){
  const c=Math.max(-1,Math.min(1,cosine));return (1-g*g)/(4*Math.PI*Math.max(.003,1+g*g-2*g*c)**1.5);
}
// Integrate inverse-square incident power along a finite ray segment using
// two-point Gaussian quadrature in angular coordinates. This is precisely
// the integral of 1/(b²+t²) without a 3D texture or volume render pass.
// A finite source kernel avoids singularity at its luminous core.
export const AIR_SOURCE_RANGE=39;
// The nearby lamp has its own depth-tested 3D cone, bright core and local
// snow radiance. A far-field single-scatter sphere is an approximation;
// near the observer its huge solid angle overestimates the diffuse veil and
// double-counts that local cone. Blend the broad integral in only after the
// source is separated from the eye. Local Eco core remains independently lit.
// Squared range avoids another sqrt in the per-lamp shader path.
export function wideLampScatterWeight(distanceSquared,modern=false){
  const low=modern?11:9,high=modern?31:25,floor=modern?.035:.14;
  const u=clamp((distanceSquared-low**2)/(high**2-low**2),0,1);
  return floor+(1-floor)*u*u*(3-2*u);
}
const wideLampScatterNode=(distanceSquared,modern=false)=>smoothstep((modern?11:9)**2,(modern?31:25)**2,distanceSquared).mul(modern?.965:.86).add(modern?.035:.14);

export function lampAirScatterAt(eye,point,source,{intensity=285,axis={x:0,y:1},ground=0,density=1,concentration=1,modern=false}={}){
  const dx=point.x-eye.x,dy=point.y-eye.y,dz=point.z-eye.z,d=Math.hypot(dx,dy,dz);if(d<=1.05||!(intensity>0))return 0;
  const dir={x:dx/d,y:dy/d,z:dz/d},o={x:source.x-eye.x,y:source.y-eye.y,z:source.z-eye.z};
  const tc=o.x*dir.x+o.y*dir.y+o.z*dir.z,cross2=Math.max(0,o.x*o.x+o.y*o.y+o.z*o.z-tc*tc);
  if(cross2>=AIR_SOURCE_RANGE**2)return 0;const span=Math.sqrt(AIR_SOURCE_RANGE**2-cross2),lo=Math.max(1.05,tc-span),hi=Math.min(d,tc+span);if(hi<=lo)return 0;
  const b=Math.sqrt(cross2+2.25),a0=Math.atan((lo-tc)/b),a1=Math.atan((hi-tc)/b);let result=0;
  const step=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
  for(const u of [.211324865405187,.788675134594813]){
    const t=tc+b*Math.tan(a0+(a1-a0)*u),q={x:eye.x+dir.x*t-source.x,y:eye.y+dir.y*t-source.y,z:eye.z+dir.z*t-source.z};
    const r=Math.hypot(q.x,q.y,q.z),ct=-(dir.x*q.x+dir.y*q.y+dir.z*q.z)/Math.max(.001,r);
    const sigma=(.0084+.0152*Math.exp(-Math.max(0,source.y+q.y-ground)/2.65))*density;
    const trans=Math.exp(-sigma*(r+t));const envelope=step(2.4,6.6,r)*(1-step(31,AIR_SOURCE_RANGE,r));
    result+=.5*streetFixtureDistributionAt(q,axis,modern)*airPhase(ct)*sigma*.92*trans*envelope;
  }
  return Math.max(0,result*(a1-a0)/b*intensity*concentration*wideLampScatterWeight(o.x*o.x+o.y*o.y+o.z*o.z,modern)*step(1.1,3.8,d));
}
// Secondary scattering of the broad real lamp-lit snow patch. The old
// direct ray integral accounts for only the hood's narrow outgoing cone;
// it cannot illuminate air above the reflected white surface. Integrate
// that diffuse return separately over a finite 36 m ray, with the lamp's
// exact colour/power, albedo averaged over the footprint, and Beer-Lambert
// attenuation. No extra light object, billboard, or unlit fog colour.
const BOUNCE_HALF=18,BOUNCE_ALBEDO=.235;
const step23=(a,b,x)=>{const u=clamp((x-a)/(b-a),0,1);return u*u*(3-2*u);};
// Relative to the *actual* lamp socket. +across points toward the carriageway.
// This is an averaged secondary snow radiator, broader than direct light but
// with a finite emitting patch and no substantial rear/upper forest spill.
export function streetDiffuseFootprintAt(along,across,height,cool=false,modern=false){
  const along2=(along-(cool?13:2))**2/(cool?625:580);
  const across2=(across-(modern&&!cool?3.2:cool?-4.5:-1.5))**2/(modern&&!cool?76:196);
  const vertical=modern?(cool?1-step23(2.7,12,height):1-step23(1.7,8.5,height)):1-step23(3,14,height);
  const rear=modern?(1-(cool?.16:.74)*step23(0,7,-across)):1;
  const tail=modern?(1-.65*step23(12,34,Math.abs(along-(cool?13:2))))*(1-.46*step23(4,12,Math.abs(across-(cool?-4.5:3.2)))):1;
  return Math.exp(-along2-across2)*vertical*rear*tail;
}
function streetDiffuseFootprintNode(along,across,height,cool,modern){
  const long=along.sub(mix(2,13,cool)),side=across.sub(mix(modern?3.2:-1.5,-4.5,cool));
  const along2=long.mul(long).div(mix(580,625,cool)),across2=side.mul(side).div(mix(modern?76:196,196,cool));
  const vertical=float(1).sub(smoothstep(modern?mix(1.7,2.7,cool):3,modern?mix(8.5,12,cool):14,height));
  const rear=modern?float(1).sub(smoothstep(0,7,across.negate()).mul(mix(.74,.16,cool))):float(1);
  const tail=modern?float(1).sub(smoothstep(12,34,long.abs()).mul(.65)).mul(float(1).sub(smoothstep(4,12,side.abs()).mul(.46))):float(1);
  return exp(along2.add(across2).negate()).mul(vertical).mul(rear).mul(tail);
}
export function lampSnowBounceAt(eye,point,source,{intensity=285,axis={x:0,y:1},density=1,concentration=1,cool=false,modern=false}={}){
  const dx=point.x-eye.x,dy=point.y-eye.y,dz=point.z-eye.z,d=Math.hypot(dx,dy,dz);
  if(d<=1.05||!(intensity>0)||!(density>0)||!(concentration>0))return 0;
  const vx=dx/d,vy=dy/d,vz=dz/d,ox=source.x-eye.x,oy=source.y-eye.y,oz=source.z-eye.z;
  const along=ox*vx+oy*vy+oz*vz,lo=Math.max(1.05,along-BOUNCE_HALF),hi=Math.min(d,along+BOUNCE_HALF);
  const cross2=Math.max(0,ox*ox+oy*oy+oz*oz-along*along);
  if(hi<=lo||cross2>=29**2)return 0;
  const step=(a,b,x)=>{const u=clamp((x-a)/(b-a),0,1);return u*u*(3-2*u);};
  let sum=0;
  for(const sample of [.211324865405187,.788675134594813]){
    const t=lo+(hi-lo)*sample,x=eye.x+vx*t-source.x,z=eye.z+vz*t-source.z,h=Math.max(.15,eye.y+vy*t-source.y+5.63);
    const u=x*axis.x+z*axis.y,v=x*axis.y-z*axis.x-3.1;
    const footprint=Math.exp(-((u-(cool?6:1))**2/(cool?196:121)+v*v/(cool?84:modern?42:52)));
    const radius=cool?9:7,solidAngle=2*Math.PI*(1-h/Math.sqrt(h*h+radius*radius));
    const sigma=(.0084+.0152*Math.exp(-h/2.65))*density;
    sum+=footprint*solidAngle*sigma*airPhase(-vy,.20)*Math.exp(-sigma*(t+h+1.5));
  }
  return sum*(hi-lo)*.5*intensity*concentration*BOUNCE_ALBEDO/(Math.PI*5.63**2)*wideLampScatterWeight(ox*ox+oy*oy+oz*oz,modern)*(1-step(23**2,29**2,cross2))*step(1.1,3.8,d);
}
// Eco/Auto previously skipped the entire lamp integral. Keep one bounded
// midpoint estimate of the reflected patch and a cheap analytic local
// aerosol lobe around the actual bulb. Its ray segment is clipped by the
// opaque receiver (or finite sky ray); no cone mesh or extra render pass.
export function lampEcoScatterAt(eye,point,source,{intensity=285,axis={x:0,y:1},density=1,concentration=1,cool=false,modern=false}={}){
  const dx=point.x-eye.x,dy=point.y-eye.y,dz=point.z-eye.z,d=Math.hypot(dx,dy,dz);
  if(d<=1.05||!(intensity>0)||!(density>0)||!(concentration>0))return 0;
  const vx=dx/d,vy=dy/d,vz=dz/d,ox=source.x-eye.x,oy=source.y-eye.y,oz=source.z-eye.z;
  const along=ox*vx+oy*vy+oz*vz,cross2=Math.max(0,ox*ox+oy*oy+oz*oz-along*along);
  if(cross2>=29**2)return 0;
  const step=(a,b,x)=>{const u=clamp((x-a)/(b-a),0,1);return u*u*(3-2*u);};
  const lo=Math.max(1.05,along-BOUNCE_HALF),hi=Math.min(d,along+BOUNCE_HALF);
  let reflected=0,local=0;
  if(hi>lo){
    const t=(lo+hi)*.5,x=eye.x+vx*t-source.x,z=eye.z+vz*t-source.z,h=Math.max(.15,eye.y+vy*t-source.y+5.63);
    const u=x*axis.x+z*axis.y-(cool?6:1),v=x*axis.y-z*axis.x-3.1;
    const footprint=Math.exp(-(u*u/(cool?196:121)+v*v/(cool?84:modern?42:52)));
    const solidAngle=2*Math.PI*(1-h/Math.sqrt(h*h+(cool?81:49)));
    const sigma=(.0084+.0152*Math.exp(-h/2.65))*density;
    reflected=(hi-lo)*footprint*solidAngle*sigma/(4*Math.PI)*Math.exp(-sigma*(t+h+1.5))*.66*BOUNCE_ALBEDO/(Math.PI*5.63**2);
  }
  const a=Math.max(1.05,along-7),b=Math.min(d,along+7);
  if(b>a&&cross2<14**2){
    const sigma=.0084*density;
    local=(b-a)/14*Math.exp(-cross2/24)*sigma*.019*Math.exp(-sigma*Math.max(1,along))*(1-step(10**2,14**2,cross2));
  }
  return (reflected*wideLampScatterWeight(ox*ox+oy*oy+oz*oz,modern)+local)*intensity*concentration*(1-step(23**2,29**2,cross2))*step(1.1,3.8,d);
}
export function createNightAir(scene) {
  const previous={background:scene.background,backgroundNode:scene.backgroundNode,fog:scene.fog,
    fogNode:scene.fogNode,environment:scene.environment,environmentIntensity:scene.environmentIntensity};
  const cover=uniform(.68),density=uniform(1),localGround=uniform(0),noise=makeCloudNoise(),env=makeProbe();
  const keyDirection=new T.Vector3(-.64,.43,-.65).normalize(), wind=uniform(new T.Vector2()),fogDetail=uniform(1);
  // True terminal overcast behind the tree silhouettes stays dark at night.
  // Local lamp-lit air, snow irradiance and material lighting are independent
  // of these terminal sky colours (the measured road haze comes from lamps).
  const u={sun:uniform(keyDirection),wind,stationOrigin:drawOriginZ,zenith:uniform(new T.Color('#080a0c')),
    haze:uniform(new T.Color('#131619')),glow:uniform(new T.Color('#1c2025')),
    clouds:cover,contrast:float(1.16),fog:uniform(.0066)};
  scene.background=new T.Color('#010102');
  scene.backgroundNode=skyRadiance(positionWorldDirection,float(.33),noise,u);
  scene.fog=new T.FogExp2('#030405',.015);
  const ray=normalize(positionWorld.sub(cameraPosition));
  const mediumSky=uniform(new T.Color(0)),mediumMoon=uniform(new T.Color(0)),dawnAmount=uniform(0);
  const phase=(c,g)=>float(1-g*g).div(float(1+g*g).sub(c.clamp(-1,1).mul(2*g)).max(.003).pow(1.5).mul(4*Math.PI));
  const extinction=winterNightFog(positionWorld,cameraPosition,wind,fogDetail,.0084,density,localGround,drawOriginZ);
  const distantAir=horizonAir(ray,u.haze,u.glow,u.sun,u.fog.div(2.5));
  // The measured reference has readable cool-gray distant forest even away
  // from the dipped projector. Low clouds supply a small incident radiance
  // to outdoor aerosol; it is not an increase to extinction or exposure.
  const ambient=mix(mediumSky.add(mediumMoon.mul(phase(dot(ray,u.sun),.60))).add(vec3(.004,.006,.010)),distantAir,dawnAmount);
  scene.fogNode=fog(ambient,extinction);
  let snowfall=.58,humidity=.86,exteriorLamps=[];
  // The small rear-view targets still see the real road, tyre tracks, trees
  // and lights. At 160-240 px the normal, ice and occluder detail is subpixel.
  // Use one diffuse return per lamp, sharing the live weather and sky probes.
  const reflections=new Map();
  function reflectionMaterial(source){
    if(!source.isMeshStandardMaterial&&!source.isMeshStandardNodeMaterial)return source;
    if(reflections.has(source))return reflections.get(source);
    const m=new T.MeshBasicNodeMaterial();
    m.name='Reflection / '+source.name;
    for(const k of ['color','map','side','alphaTest','vertexColors','positionNode'])if(source[k]!=null)m[k]=source[k];
    const up=normalWorldGeometry.y.mul(.5).add(.5).clamp(0,1);
    const y=positionWorld.y.sub(localGround).max(0);
    const lit=Fn(()=>{
      const light=mediumSky.mul(2).add(vec3(.021,.027,.035)).mul(up.mul(.85).add(.15)).toVar();
      for(const lamp of exteriorLamps){
        const d=absoluteSurface.sub(lamp.p).toVar();
        const reach=dot(d.xz,d.xz);
        const pool=exp(reach.mul(-1/246)).mul(.0024).add(float(.095).div(reach.add(32)));
        // V3 mirror return uses the same road-facing baffle. In the compact
        // mirror target we omit subpixel normals but must not paint the rear
        // of a tree with the broad warm pool behind its opaque reflector.
        const gate=lamp.modern?streetDiffuseFootprintNode(dot(d.xz,lamp.axis),d.x.mul(lamp.axis.y).sub(d.z.mul(lamp.axis.x)),y,lamp.cool,true):float(1).sub(smoothstep(3,14,y));
        light.addAssign(lamp.rgb.mul(lamp.surfacePower).mul(pool).mul(up.mul(.78).add(.22)).mul(gate));
      }
      return light;
    })();
    m.fog=false;
    m.colorNode=vec4((source.colorNode||materialColor).rgb.mul(lit),materialColor.a);
    const d=positionWorld.sub(cameraPosition).length();
    const mist=float(1).sub(exp(d.mul(density).mul(-.023)));
    const glow=uniform(source.emissive).mul(uniform(source.emissiveIntensity));
    m.outputNode=vec4(mix(output.rgb.add(glow),mediumSky.add(vec3(.008,.010,.016)),mist),output.a);
    reflections.set(source,m);
    return m;
  }
  // Bounded outgoing Lambert radiance from the exposed snow/forest's upper
  // hemisphere. Lower snow bounce and re-scattering by low cloud form a
  // secondary, wide area source centred on the actual luminaires. Unlike the
  // unoccluded global hemisphere light, this component cannot enter an opaque
  // passenger cabin. Geometry coordinates and actual lamp color/power make
  // it identical in the main view, mirror cameras and all world stations.
  function exteriorDiffuse(skyAccess=float(1),powderReturn=float(1)){
    return Fn(()=>{
      const up=normalWorldGeometry.y.mul(.5).add(.5).clamp(0,1);
      // Irradiance integrated over the exposed sky and ground hemispheres,
      // divided by pi for diffuse reflection. The measured snowy night has
      // a cool open sky; the dark cabin only sees its small window solid angle.
      const radiance=vec3(.024,.028,.034).mul(up.mul(.76).add(.24)).toVar();
      for(const light of exteriorLamps){
        const delta=absoluteSurface.sub(light.p),along=dot(delta.xz,light.axis),across=delta.x.mul(light.axis.y).sub(delta.z.mul(light.axis.x));
        // The same finite real lamp illumination yields a broad snow-return
        // patch. Amber is deliberately brighter locally in the new reference;
        // this is material irradiance, not added aerosol or a global color wash.
        // Secondary white-light patch follows the elongated asymmetric
        // streetlight reflector: along the approach lane and the broad
        // ploughed snow beyond the pole, in fixed road-world coordinates.
        // A cool lamp already behind the camera contributes only its tail;
        // the next amber hood is not painted with the preceding LED pool.
        const footprint=streetDiffuseFootprintNode(along,across,absoluteSurface.y.sub(localGround),light.cool,light.modern);
        const warmReturn=light.modern?vec3(1.43,1.64,1.52):vec3(1.62,2.52,2.35);
        const returnRadiance=light.rgb.mul(light.surfacePower.div(285).clamp(0,1.85)).mul(mix(warmReturn,vec3(light.modern?.90:.94),light.cool));
        radiance.addAssign(returnRadiance.mul(footprint).mul(up.mul(.52).add(.48)).mul(powderReturn));
      }
      return diffuseColor.rgb.mul(radiance).mul(skyAccess).mul(float(1).sub(dawnAmount));
    })();
  }
  function setLamps(lights){
    const baseline=streetAirConcentration(.58,.86,0,0,0,0);
    const modern=lights.every(l=>l.userData.streetOpticsV3===true);
    const lamps=lights.map(l=>({p:uniform(l.position),rgb:uniform(l.color),axis:uniform(l.userData.roadAxis??new T.Vector2(0,1)),modern, 
      surfacePower:uniform(0).onRenderUpdate(()=>l.visible||l.userData.referenceIndirectSource===true?l.intensity:0),
      cool:uniform(0).onRenderUpdate(()=>l.userData.coolLamp?1:0),
      power:uniform(1).onRenderUpdate(()=>l.visible&&l.intensity>0?l.intensity*streetAirConcentration(snowfall,humidity,l.position.x,l.position.z,wind.value.x,wind.value.y)/baseline:0)}));
    exteriorLamps=lamps;
    if(!lamps.length)return;
    // Keep a single shader body for the three changing light slots. Their
    // values remain live uniforms, including outages and weather changes.
    const positions=array(lamps.map(l=>vec4(l.p,l.power)));
    const colours=array(lamps.map(l=>vec4(l.rgb,l.cool)));
    const axes=array(lamps.map(l=>l.axis));
    // One finite single-scattering integral per visible lamp, with the same
    // directional fixture as its direct surface light. Use inverse-square
    // angular coordinates to resolve the bright region near the source with
    // two bounded quadrature points (no ray march, no duplicate volume pass).
    const integrate=Fn(([direction,distance])=>{
      const sum=vec3(0).toVar();
      If(distance.greaterThan(1.05),()=>{
        const eye=absolutePoint(cameraPosition).toVar();
        Loop(lamps.length,({i})=>{
          const pos=positions.element(i),colour=colours.element(i);
          const lamp={p:pos.xyz,power:pos.w,rgb:colour.rgb,cool:colour.w,axis:axes.element(i)};
          const offset=lamp.p.sub(eye).toVar(),along=dot(offset,direction).toVar();
          const sourceDistance2=dot(offset,offset).toVar(),wide=wideLampScatterNode(sourceDistance2,modern);
          const cross2=max(0,sourceDistance2.sub(along.mul(along))).toVar();
          If(lamp.power.greaterThan(0).and(cross2.lessThan(AIR_SOURCE_RANGE**2)),()=>{
            // A snow cloud under the reflector is broader than the bulb.
            // Integrate only the part in front of the first opaque surface.
            // Fade before the next socket enters the three-light pool.
            // The V3 amber aerosol pocket follows the reflector toward the
            // road, not an isotropic orange veil behind the pole. Keep the
            // bright local bulb core and concentrated low snow scatter.
            const column=offset.sub(vec3(0,modern?4.25:3.55,0)).add(modern?vec3(lamp.axis.y,0,lamp.axis.x.negate()).mul(mix(2.55,.65,lamp.cool)):vec3(0));
            const t=dot(column,direction).toVar();
            const radial2=max(0,dot(column,column).sub(t.mul(t)));
            const path=smoothstep(-12,10,distance.sub(t)).mul(smoothstep(-4,12,t));
            const falloff=exp(t.max(0).mul(-.016)).mul(float(1).sub(smoothstep(56,83,t)));
            // V3 separates the low snow-lit air from the small luminous
            // bulb. The old 5.7m isotropic envelope looked like amber paint
            // over the entire side window; keep the road's glow without it.
            const cloud=exp(radial2.div(modern?mix(14,32,lamp.cool):46).negate()).mul(modern?mix(.00076,.00104,lamp.cool):.00102)
              .add(exp(cross2.mul(modern?-1/5:-1/8)).mul(modern?.00250:.00255));
            const spectrum=lamp.rgb.mul(mix(modern?vec3(1,1.16,1.25):vec3(1,1.52,1.65),vec3(1),lamp.cool));
            sum.addAssign(spectrum.mul(lamp.power).mul(cloud).mul(path).mul(falloff).mul(density).mul(wide));
            If(fogDetail.greaterThan(0),()=>{
            const half=float(AIR_SOURCE_RANGE**2).sub(cross2).sqrt().toVar();
            const lo=max(1.05,along.sub(half)),hi=min(distance,along.add(half));
            If(hi.greaterThan(lo),()=>{
              const b=cross2.add(2.25).sqrt().toVar(),a0=atan(lo.sub(along).div(b)).toVar(),a1=atan(hi.sub(along).div(b)).toVar();
              const optical=float(0).toVar();
              for(const sample of [.211324865405187,.788675134594813]){
                const t=along.add(b.mul(tan(mix(a0,a1,sample)))).toVar();
                const q=eye.add(direction.mul(t)).sub(lamp.p).toVar(),r=q.length().toVar();
                const cos=dot(direction,q.negate().div(r.max(.001)));
                const sigma=float(.0084).add(exp(max(0,lamp.p.y.add(q.y).sub(localGround)).mul(-1/2.65)).mul(.0152)).mul(density);
                const trans=exp(sigma.mul(r.add(t)).negate());
                // The authored hanging local cone already owns 0..~6m;
                // avoid a second bright envelope through nearby opaque trees.
                const envelope=smoothstep(2.4,6.6,r).mul(float(1).sub(smoothstep(31,AIR_SOURCE_RANGE,r)));
                optical.addAssign(streetFixtureDistribution(q,lamp.axis,modern).mul(phase(cos,.66)).mul(sigma).mul(.46).mul(trans).mul(envelope));
              }
              sum.addAssign(lamp.rgb.mul(lamp.power).mul(a1.sub(a0).div(b)).mul(optical).mul(wide));
            });
            // Low-albedo average of the finite reflective snow patch, not a
            // second direct fixture. The reflected hemisphere fills the air
            // around the road and lamp even outside the hood's beam cone.
            If(cross2.lessThan(29**2),()=>{
              const low=max(1.05,along.sub(BOUNCE_HALF)),high=min(distance,along.add(BOUNCE_HALF));
              If(high.greaterThan(low),()=>{
                const reflected=float(0).toVar();
                for(const sample of [.211324865405187,.788675134594813]){
                  const t=mix(low,high,sample).toVar(),q=eye.add(direction.mul(t)).sub(lamp.p).toVar();
                  const h=max(.15,q.y.add(5.63)).toVar();
                  const u=dot(q.xz,lamp.axis).sub(mix(1,6,lamp.cool)),v=q.x.mul(lamp.axis.y).sub(q.z.mul(lamp.axis.x)).sub(3.1);
                  const footprint=exp(u.mul(u).div(mix(121,196,lamp.cool)).add(v.mul(v).div(mix(modern?42:52,84,lamp.cool))).negate());
                  const radius2=mix(49,81,lamp.cool),solidAngle=float(1).sub(h.div(h.mul(h).add(radius2).sqrt())).mul(2*Math.PI);
                  const sigma=float(.0084).add(exp(h.mul(-1/2.65)).mul(.0152)).mul(density);
                  const trans=exp(sigma.mul(t.add(h).add(1.5)).negate());
                  reflected.addAssign(footprint.mul(solidAngle).mul(sigma).mul(phase(direction.y.negate(),.20)).mul(trans));
                }
                const power=lamp.power.mul((.5*BOUNCE_ALBEDO)/(Math.PI*5.63**2));
                const envelope=float(1).sub(smoothstep(23**2,29**2,cross2));
                sum.addAssign(lamp.rgb.mul(power).mul(high.sub(low)).mul(reflected).mul(envelope).mul(wide));
              });
            });
            }).Else(()=>{
              If(cross2.lessThan(29**2),()=>{
                const low=max(1.05,along.sub(BOUNCE_HALF)),high=min(distance,along.add(BOUNCE_HALF));
                const reflected=float(0).toVar(),local=float(0).toVar();
                If(high.greaterThan(low),()=>{
                  const t=mix(low,high,.5).toVar(),q=eye.add(direction.mul(t)).sub(lamp.p).toVar();
                  const h=max(.15,q.y.add(5.63)).toVar();
                  const u=dot(q.xz,lamp.axis).sub(mix(1,6,lamp.cool)),v=q.x.mul(lamp.axis.y).sub(q.z.mul(lamp.axis.x)).sub(3.1);
                  const footprint=exp(u.mul(u).div(mix(121,196,lamp.cool)).add(v.mul(v).div(mix(modern?42:52,84,lamp.cool))).negate());
                  const radius2=mix(49,81,lamp.cool),solidAngle=float(1).sub(h.div(h.mul(h).add(radius2).sqrt())).mul(2*Math.PI);
                  const sigma=float(.0084).add(exp(h.mul(-1/2.65)).mul(.0152)).mul(density);
                  const trans=exp(sigma.mul(t.add(h).add(1.5)).negate());
                  reflected.assign(high.sub(low).mul(footprint).mul(solidAngle).mul(sigma).mul(trans).mul(.66*BOUNCE_ALBEDO/(4*Math.PI*Math.PI*5.63**2)));
                });
                const a=max(1.05,along.sub(7)),b=min(distance,along.add(7));
                If(b.greaterThan(a).and(cross2.lessThan(14**2)),()=>{
                  const sigma=float(.0084).mul(density),edge=float(1).sub(smoothstep(10**2,14**2,cross2));
                  local.assign(b.sub(a).div(14).mul(exp(cross2.mul(-1/24))).mul(sigma).mul(.019).mul(exp(sigma.mul(max(1,along)).negate())).mul(edge));
                });
                const envelope=float(1).sub(smoothstep(23**2,29**2,cross2));
                sum.addAssign(lamp.rgb.mul(lamp.power).mul(reflected.mul(wide).add(local)).mul(envelope));
              });
            });
          });
        });
      });
      return sum.mul(smoothstep(1.1,3.8,distance));
    });
    // Background remains the true backlit overcast; the medium is no longer
    // assigned that distant background radiance when shading dark trees.
    scene.backgroundNode=scene.backgroundNode.add(integrate(normalize(positionWorldDirection),float(160)));
    const scattered=integrate(ray,positionWorld.sub(cameraPosition).length());
    scene.fogNode=fog(ambient.add(scattered.div(extinction.max(.001))),extinction);
  }
  // Night without urban skyglow: indirect material energy, not exposure.
  // The actual lamps, headlight emitters and local scattering keep their output.
  scene.environment=env;scene.environmentIntensity=.22;
  const fill=scene.children.find(o=>o.isHemisphereLight);
  const oldFill=fill?{a:fill.color.clone(),b:fill.groundColor.clone(),i:fill.intensity}:null;
  if(fill) {fill.color.set('#b5bdc4');fill.groundColor.set('#858689');fill.intensity=.028;}
  const moon=new T.DirectionalLight('#c5c9cc',.006);
  moon.name='NightDrive • filtered moon';moon.position.copy(keyDirection).multiplyScalar(90);
  scene.add(moon); // directional; origin target is the origin and never changes
  function updateMedium(){
    if(fill){const a=.76*fill.intensity/Math.PI,b=.24*fill.intensity/Math.PI;mediumSky.value.setRGB(fill.color.r*a+fill.groundColor.r*b,fill.color.g*a+fill.groundColor.g*b,fill.color.b*a+fill.groundColor.b*b);}
    else mediumSky.value.setRGB(0,0,0);
    mediumMoon.value.copy(moon.color).multiplyScalar(moon.intensity);
  }
  updateMedium();
  // Scene-linear radiance, not a screen overlay. A lower night source is
  // blended to the original explicit dawn endpoint (no darker dawn).
  const dusk={zenith:new T.Color('#696e80'),haze:new T.Color('#8a8489'),glow:new T.Color('#ceac8e'),
    key:new T.Color('#e6c6a5'),fill:new T.Color('#b6bfd0'),
    fog:new T.Color('#141515').lerp(new T.Color('#8a8489'),.78),
    sky:new T.Color('#040506').lerp(new T.Color('#696e80'),.80)},
    night={zenith:u.zenith.value.clone(),haze:u.haze.value.clone(),glow:u.glow.value.clone(),
      key:moon.color.clone(),fill:fill?.color.clone(),fog:scene.fog.color.clone(),sky:scene.background.clone()};
  let lastDawn=0;
  return {
    setLamps,exteriorDiffuse,reflectionMaterial,
    setQuality(q){fogDetail.value=q==='eco'||q==='low'?0:1;},
    update(t,weather=null,ground=0){
      localGround.value=Number.isFinite(ground)?ground:0;
      snowfall=Number.isFinite(weather?.snowfall)?weather.snowfall:.58;
      humidity=Number.isFinite(weather?.humidity)?weather.humidity:.86;
      const dawn=clamp(Number.isFinite(weather?.twilight)?weather.twilight:0,0,1);
      if(dawn!==lastDawn){
        lastDawn=dawn;dawnAmount.value=dawn;u.zenith.value.lerpColors(night.zenith,dusk.zenith,dawn);u.haze.value.lerpColors(night.haze,dusk.haze,dawn);
        u.glow.value.lerpColors(night.glow,dusk.glow,dawn);moon.color.lerpColors(night.key,dusk.key,dawn);
        moon.intensity=.006+(.304-.006)*dawn;scene.environmentIntensity=.22+(.91-.22)*dawn;
        if(fill){fill.color.lerpColors(night.fill,dusk.fill,dawn);fill.intensity=.028+(.49-.028)*dawn;}
        updateMedium();
        // Keep the old exact dawn blend for fallback Fog/clear colour too,
        // even though the night endpoint is much darker.
        scene.fog.color.lerpColors(night.fog,dusk.fog,dawn);
        scene.background.lerpColors(night.sky,dusk.sky,dawn);
      }
      if(weather&&Number.isFinite(weather.visibility)&&weather.visibility>0){
        // Visibility is the true weather state (metres), not an exposure or
        // emergency fog to erase a terrain seam. The former light-snow
        // scene remains exactly the neutral multiplier at 170 m.
        const factor=clamp(170/weather.visibility,.55,2.7);
        density.value=factor;u.fog.value=.0066*factor;
        cover.value=clamp(.68+(weather.snowfall-.58)*.36,.40,.91);
        if(scene.fog?.isFogExp2)scene.fog.density=.015*factor;
        wind.value.set(weather.windOffsetX,weather.windOffsetZ);
      }else{
        density.value=1;u.fog.value=.0066;cover.value=.68;if(scene.fog?.isFogExp2)scene.fog.density=.015;
        wind.value.set(1.17*t+.9*Math.sin(t*.23),.36*t+.4*Math.sin(t*.13));
      }
    },
    dispose(){
      for(const m of reflections.values())m.dispose();
      reflections.clear();
      scene.remove(moon);env.dispose();noise.dispose();
      scene.backgroundNode?.dispose();scene.fogNode?.dispose();
      Object.assign(scene,previous);
      if(oldFill){fill.color.copy(oldFill.a);fill.groundColor.copy(oldFill.b);fill.intensity=oldFill.i;}
    }
  };
}
