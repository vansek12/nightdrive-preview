import {randomSeed,wrap,saturate,smooth} from './noise.js';
import {createBeamSample,readBeam,flakeBeam} from './snow-optics.js';
import {streetFixtureDistributionAt} from './road-lighting.js';
import {particlePool,putBillboard,flush,releasePool,createSkyScatter,createCrystalField} from './particles.js';

const LARGE=1280,CAP=4096,SPRAY=150,TAU=Math.PI*2;
const bounceAlong=[3,6.6,12.4],bounceAcross=[1.45,2.1,2.95],bounceArea=[10,20,36];
const fineFill={low:0,medium:.42,high:1,ultra:1};
const yields={low:.50,medium:.76,high:1,ultra:1};

// Optional presentation-only dimensions in vehicle-local metres (forward = -Z).
// Generic integrations may pass {rearSlipAngle,speed,vx,vz,brake,tailIntensity}
// without the driving game's wheels, body model or physics engine.
const defaultShell={halfWidth:1.02,halfLength:2.49,height:1.6};
const defaultWheels=[{x:-.79,z:1.48},{x:.79,z:1.48}];
const defaultTails=[{x:-.76,y:.67,z:2.20},{x:.76,y:.67,z:2.20}];
const driftStart=Math.PI/18; // lower than this is normal cornering, not a drift cloud.
export const wheelPlume=(angle,contact=true)=>contact&&Number.isFinite(angle)?smooth((Math.abs(angle)-driftStart)/.31):0;
export function tailScatter(x,y,z,lamps,power){
  let light=0;
  if(!(power>0))return 0;
  for(let i=0;i<lamps.length;i++){
    const p=lamps[i],dz=z-p.z;
    if(dz<-.78||dz>4.5)continue;
    const dx=x-p.x,dy=y-p.y,d2=dx*dx+dy*dy+dz*dz;
    if(d2>=20)continue;
    // Wide rear-facing lens, with a little side/downward spill into the plume
    // directly beside its tyre. A moving car leaves unlit snow behind it.
    const facing=smooth((dz+.78)/.93),fall=saturate(1-d2/20);
    light+=facing*fall*fall/(1+1.6*d2);
  }
  return Math.min(1.7,light*power);
}
// Bounded, shared world-space wind waves. Layer motion varies spatially
// (gust travels through the road and forest), with faster eddies fluttering
// each flake. Values and analytic derivatives share a stable absolute clock.
export function windDisplacement(out,t,x,z,p=0,vx=0,vz=0){
  const phase=x*.106+z*.073+t*.51,eddy=x*.238-z*.182+t*.83+p;
  const a=Math.sin(phase),b=Math.cos(phase),e=Math.sin(eddy),f=Math.cos(eddy);
  out[0]=.79*a+.21*e;out[1]=.15*f;out[2]=.44*b-.25*e;
  const wave=.51+.106*vx+.073*vz,swirl=.83+.238*vx-.182*vz;
  out[3]=.79*b*wave+.21*f*swirl;out[4]=-.15*e*swirl;out[5]=-.44*a*wave-.25*f*swirl;
  return out;
}
// Fixed mass response: dust and tiny plates follow the moving air faster,
// heavier clusters retain a larger terminal velocity and resist eddies.
// A seed's coefficient is time-independent, so the integrated wind position
// and the velocity used by the shutter remain exact derivatives.
export function snowWindCoupling(small,mass){
  return small?.80+.38*mass:.69+.45*mass;
}
// Analytical snow trajectory; camera is only the sampling window. Car speed
// changes apparent streak angle, never the world-space direction of snowfall.
export function createWeather(scene,options={}) {
  const box=options.vehicleShell??defaultShell,rear=options.rearWheels??defaultWheels,tail=options.tailLights??defaultTails;
  const beams=[createBeamSample(),createBeamSample()];
  const linked=options.headlights!==undefined;
  let sources=options.headlights??[];
  const winter=options.climate??null;
  const flakes=particlePool(winter?LARGE:CAP,false,winter?'aggregate':'crystal',scene),spray=particlePool(SPRAY,true,'crystal',scene);
  const fineFlakes=winter?particlePool(CAP-LARGE,false,'fine',scene):null;
  if(fineFlakes){fineFlakes.name='Airborne snow / fine';scene.add(fineFlakes);}
  scene.add(flakes,spray);
  const skyScatter=createSkyScatter(scene);
  const prng=randomSeed(3189),seeds=Float32Array.from({length:CAP*4},prng);
  const pos=new Float64Array(SPRAY*3),vel=new Float32Array(SPRAY*3),life=new Float32Array(SPRAY),duration=new Float32Array(SPRAY);
  const nearbyLamps=scene.children.filter(o=>o.name==='Roadside light pool'),gust=new Float32Array(6),lampDelta={x:0,y:0,z:0};
  const crystals=winter&&!options.legacySpeedTraces?createCrystalField(scene,nearbyLamps,true):null;
  const referenceWorld=!!(winter&&!options.legacySpeedTraces&&nearbyLamps.some(l=>l.userData.streetOpticsV3));
  // Fixed quadrature of the real road/shoulder diffuse return. Each point
  // has an area weight and the spectrum of actual incident light at the snow.
  // Stored per frame, never raycast or upload an additional texture.
  const bouncePatch=new Float64Array(6*6);
  let fill=1,fine=1,cachedEye=null,cachedCar=null,clock=0,cursor=0,emitCarry=0,prevX=NaN,prevZ=NaN;
  let weatherClock=NaN,advX=0,advZ=0;const regionalSample={};
  function snow(dt,car,s,camera) {
    const eye=camera||cachedEye||(cachedEye=scene.children.find(x=>x.isPerspectiveCamera));if(!eye)return;
    if(car!==cachedCar&&!linked){sources=[];car.traverse?.(o=>{if(o.isSpotLight&&sources.length<2)sources.push(o);});cachedCar=car;}
    readBeam(beams[0],sources[0]);readBeam(beams[1],sources[1]);
    eye.updateWorldMatrix(true,false);const view=eye.matrixWorld.elements,ex=view[12],ey=view[13],ez=view[14];
    const px=car.position.x,pz=car.position.z,py=options.groundHeight?.(px,pz)??car.position.y??0;
    const vehicleY=winter&&Number.isFinite(s.heave)?s.heave:py,yaw=s.yaw??car.rotation?.y??0,sy=Math.sin(yaw),cy=Math.cos(yaw);
    const vx=s.vx||0,vz=s.vz||0,speed=s.speed||0;
    const shutterEnabled=scene.userData?.particleShutter!==false;
    const rasterHeight=scene.userData?.snowRasterHeight??0;
    // One pixel on the actual drawing buffer, not CSS pixels. On small
    // displays the energy-conserving footprint prevents subpixel twinkle.
    const pixelSlope=rasterHeight>0?2/(rasterHeight*Math.abs(eye.projectionMatrix.elements[5])):0;
    // In the render integration snow is explicitly excluded from all mirror
    // passes. A velocity billboard lies wholly in the eye's right/up plane;
    // none of its corners can cross the eye plane. Other multi-view hosts
    // with an unbound weather volume retain their full 360-degree field.
    const forwardOnly=!!(rasterHeight>0&&eye.isPerspectiveCamera&&options.disableLegacySpray&&options.cullAirborne!==false);
    clock=Number.isFinite(s.time)?s.time:clock+dt;
    const t=clock,regional=options.weatherAt?.(t,pz,regionalSample);
    const wx=regional?.windX??(winter?winter.windX:1.17+.207*Math.cos(t*.23)),wz=regional?.windZ??(winter?winter.windZ:.36+.052*Math.cos(t*.13));
    if(regional){advX=regional.windOffsetX;advZ=regional.windOffsetZ;weatherClock=t;}
    else if(winter){
      if(!Number.isFinite(weatherClock)||t<weatherClock||t-weatherClock>.50){advX=wx*t;advZ=wz*t;}
      else {const step=Math.max(0,Math.min(.10,t-weatherClock));advX+=wx*step;advZ+=wz*step;}
      weatherClock=t;
    }
    const driftX=(winter||regional)?advX:1.17*t+.9*Math.sin(t*.23),driftZ=(winter||regional)?advZ:.36*t+.4*Math.sin(t*.13);
    const tails=Math.max(0,Number.isFinite(s.tailIntensity)?s.tailIntensity:.48+2.4*Math.max(s.brake||0,s.handbrake||0));
    const b0=beams[0],b1=beams[1],ambient=skyScatter();
    const speedMps=Math.hypot(vx,vz),flow=shutterEnabled?smooth((speedMps-4)/24):0;
    // A longer optical exposure for part of the fine crystal population is
    // essential to readable 60/110/145 km/h motion without global scene blur.
    // The existing coarse flakes/near lumps remain independently visible.
    const fineFlow=shutterEnabled&&winter&&!options.legacySpeedTraces?saturate((speedMps-4)/36):0;
    for(let k=0;k<6;k++){
      const side=k%2?-1:1,band=k>>1,long=-bounceAlong[band],across=side*bounceAcross[band];
      const x=px+cy*across+sy*long,z=pz-sy*across+cy*long,y=(options.groundHeight?.(x,z)??py)+.025;
      const a=flakeBeam(b0,x,y,z),b=flakeBeam(b1,x,y,z),weight=bounceArea[band];
      const j=k*6;
      bouncePatch[j]=x;bouncePatch[j+1]=y;bouncePatch[j+2]=z;
      bouncePatch[j+3]=weight*(a*b0.colour.r+b*b1.colour.r);
      bouncePatch[j+4]=weight*(a*b0.colour.g+b*b1.colour.g);
      bouncePatch[j+5]=weight*(a*b0.colour.b+b*b1.colour.b);
    }
    // Car-centred 30 m primary volume, dense central detail and a sparse outer
    // skirt. Absolute analytic seeds only wrap at the faded outer boundary.
    const anchorY=py+5.9;
    let used=0,fineUsed=0;
    // Thin each diameter population independently. Cutting the concatenated
    // array at the climate budget used to remove *all* fine snow in ordinary
    // Balanced weather. The accepted seed of one stratum never changes when
    // the other stratum is disabled, or as the simulation crosses a gust.
    const density=winter?saturate(winter.intensity):1;
    crystals?.update(px,py,pz,t,driftX,driftZ,wx,wz,s,sy,cy,beams,ambient,density,fill,shutterEnabled,pixelSlope);
    const coarseCount=Math.floor(LARGE*fill*density),fineCount=Math.floor((CAP-LARGE)*fine*density);
    // At higher optical exposure the previously thinned fine stratum can
    // resolve additional crystals traversing the peripheral view. Reuse its
    // existing capacity; the ordinary stationary population stays unchanged.
    const extraMax=Math.floor(Math.min(CAP-LARGE-fineCount,fineCount*.34));
    const extraCount=Math.ceil(extraMax*fineFlow);
    for(let slot=0;slot<coarseCount+fineCount+extraCount;slot++){
      const i=slot<coarseCount?slot:LARGE+slot-coarseCount,extra=slot>=coarseCount+fineCount;
      const exposureFill=extra?saturate((extraMax*fineFlow-(slot-coarseCount-fineCount))/4):1;
      if(exposureFill<.015)continue;
      const n=i*4,a=seeds[n],b=seeds[n+1],c=seeds[n+2],f=seeds[n+3];
      // Additional smaller crystals in a low layer around the headlights.
      // Their slower terminal velocity keeps the finest snow airborne longer.
      const small=i>=LARGE,close=winter?(small?i%3!==1:i%2===0):i%3===0;
      const aggregate=small?0:smooth((f-.50)/.48);
      const fall=winter?(small?.30+f*.79:.65+f*.85):(small?.52+f*1.1:1.15+f*1.72);
      const coupling=winter?snowWindCoupling(small,f):.69+.45*f;
      const turbulence=winter?(small?1.025:1):1;
      // A third/deeper stratum represents unresolved crystals in a parcel
      // of air. It belongs to the world, not a second camera-space starfield.
      const distant=small&&!close&&i%4===0;
      const span=winter?(small?(close?9.8:distant?57:22):close?6.65:(i%5===0?42:16)):
        (small?(close?11:distant?57:29):close?8.6:(i%4===0?42:19));
      const sway=.38*Math.sin(t*(.54+.49*f)+TAU*b);
      const rx=wrap((a-.5)*span+driftX*coupling+sway-px,span);
      const rz=wrap((b-.5)*span+driftZ*coupling-.7*sway-pz,span);
      const height=winter?(small?(distant?8:close?3.6:5):close?3.15:9):(small?(distant?8:5.2):close?5.8:15);
      const anchor=small?py+(distant?3.5:close?1.75:2.28):close?py+(winter?1.52:2.35):anchorY;
      const ry=wrap((c-.5)*height-t*fall-anchor,height);
      const outerFade=saturate((.5*span-Math.max(Math.abs(rx),Math.abs(rz)))/(.105*span));
      if(outerFade<.045)continue;
      const rawX=px+rx,rawZ=pz+rz,rawY=anchor+ry;
      const rawDepth=-(view[8]*(rawX-ex)+view[9]*(rawY-ey)+view[10]*(rawZ-ez));
      // Max analytic displacement is <1.31 m in any view direction.
      if(forwardOnly&&rawDepth< -1.33)continue;
      const wobble=.38*Math.cos(t*(.54+.49*f)+TAU*b)*(.54+.49*f);
      const driftVX=wx*coupling+wobble,driftVZ=wz*coupling-.7*wobble;
      windDisplacement(gust,t,rawX,rawZ,TAU*b,driftVX,driftVZ);
      const x=rawX+turbulence*gust[0],y=rawY+turbulence*gust[1],z=rawZ+turbulence*gust[2];
      if(y<py+.03||y>py+12)continue;
      const cameraDepth=rawDepth-turbulence*(view[8]*gust[0]+view[9]*gust[1]+view[10]*gust[2]);
      if(forwardOnly&&cameraDepth<=0)continue;
      const tx=x-ex,ty=y-ey,tz=z-ez,dist=Math.sqrt(tx*tx+ty*ty+tz*tz);
      // Only oblique paths are admitted into the additional exposure set.
      // The forward route's point density and radiance do not change.
      const ratio2=extra&&cameraDepth>.12?(Math.max(0,dist*dist-cameraDepth*cameraDepth)/(cameraDepth*cameraDepth)):0;
      const traceFill=extra?exposureFill*smooth((ratio2-.25)/.40):1;
      if(traceFill<.04)continue;
      const fade=traceFill*smooth((dist-.42)/(winter?.44:.91))*outerFade*
        smooth((y-py-.025)/.30)*smooth((py+12-y)/2.1)*saturate((58-dist)/18);
      if(fade<.06)continue;
      const ox=x-px,oz=z-pz,lx=cy*ox-sy*oz,lz=sy*ox+cy*oz;
      if(y<vehicleY+box.height&&Math.abs(lx)<box.halfWidth&&Math.abs(lz)<box.halfLength)continue;
      // Sky/headlight contributions are evaluated after vehicle exclusion,
      // and the falling volume itself remains anchored to absolute seeds.
      let br=0,bg=0,bb=0;
      if(winter&&dist<24){
        for(let j=0;j<bouncePatch.length;j+=6){
          const h=y-bouncePatch[j+1];if(h<=0)continue;
          const dx=x-bouncePatch[j],dz=z-bouncePatch[j+2];
          const d2=dx*dx+dz*dz+h*h+1.6;
          // Lambertian solid angle of a snow patch; snow albedo and diffuse
          // angular scattering folded into one fixed quadrature coefficient.
          const f=.46*h/(d2*Math.sqrt(d2));
          br+=f*bouncePatch[j+3];bg+=f*bouncePatch[j+4];bb+=f*bouncePatch[j+5];
        }
      }
      const light0=flakeBeam(b0,x,y,z),light1=flakeBeam(b1,x,y,z);
      const tailRed=lz>0&&lz<8&&Math.abs(lx)<5?tailScatter(lx,y-vehicleY,lz,tail,tails):0;
      let lr=0,lg=0,lb=0;
      // The visible bulb's actual spectrum and intensity matter. No baked
      // orange snowfall everywhere: the lower cone of each fixed lamp alone.
      for(let j=0;j<nearbyLamps.length;j++){
        const l=nearbyLamps[j],dz=z-l.position.z,dy=l.position.y-y;
        if(!l.visible||l.intensity<=0||Math.abs(dz)>15||dy<-.7)continue;
        const lampX=x-l.position.x,d=lampX*lampX+dy*dy+dz*dz;
        if(d>=260)continue;
        // A crystal seen against the luminaire has a stronger forward
        // scattering lobe than a side-lit crystal. No camera-space tint.
        const cosNumer=Math.max(0,lampX*(ex-x)-dy*(ey-y)+dz*(ez-z));
        const forward=cosNumer*cosNumer/Math.max(.0001,d*dist*dist);
        let fixture=1;
        if(l.userData.roadAxis){
          lampDelta.x=lampX;lampDelta.y=-dy;lampDelta.z=dz;
          fixture=streetFixtureDistributionAt(lampDelta,l.userData.roadAxis,l.userData.streetOpticsV3);
        }
        // Real baffled roadside fixtures do not illuminate overhead or the
        // forest behind them like an omnidirectional orange sphere.
        const strength=saturate(1-d/260)**2*.82*(l.intensity/218)*smooth((dy+.5)/1.1)*(.80+.72*forward)*fixture;
        lr+=strength*l.color.r;lg+=strength*l.color.g;lb+=strength*l.color.b;
      }
      // Peripheral flakes close to the glass are out of focus. Spread
      // their energy across the blur disk instead of enlarging bright dots.
      // F is a persistent mass class, not random pixel noise. Single plates
      // and the broad, soft aggregates that rush past a side window have
      // different silhouettes. Distant seeds represent small *parcels* of
      // unresolved, low-fill crystals, not gigantic solid flakes.
      const near=smooth((5.5-dist)/4.3);
      const size=small?(distant?.029+.015*f:close?.008+.010*f:.016+.014*f):
        .010+.018*f*f+aggregate*(.022+.018*c);
      // Very near aggregates of many crystals produce a soft finite disk,
      // not a sharp point. Distant and fine snow stay individually resolved.
      const defocus=(.010+(referenceWorld?.043:.078)*aggregate*aggregate)*near;
      // A few very close flakes in the old volume grew into 60–90 px
      // opaque blobs when parked. A real snow crystal seen through the side
      // pane has a finite angular bokeh footprint; preserve its metric centre
      // while limiting only the oversized near aggregate, not the fine field.
      const blurSize=size+defocus;
      const opticalSize=winter&&!options.legacySpeedTraces&&!small&&cameraDepth>0?Math.min(blurSize,Math.max(.006,cameraDepth*(.030+.010*flow))):blurSize;
      const width=Math.max(opticalSize,.72*Math.max(0,cameraDepth)*pixelSlope);
      const spatialFill=small?(distant?.48:close?.94:.65):1;
      const areaCoverage=spatialFill*Math.min(1,size/opticalSize)*(opticalSize/width)**2;
      // Surface scatter from the nearby snow banks weakly fills flakes just
      // beyond the side glass. It's constrained by actual lights and distance,
      // not a screen overlay or constant brightness across the forest.
      const bounce=smooth((6.4-dist)/4.3)*(.048+.044*aggregate)*(referenceWorld?(small?.38:.72):1);
      // In the rotating vehicle frame v_rel = v - V - omega × r.
      const yawRate=s.omega||0;
      const dx=driftVX+turbulence*gust[3]-vx-yawRate*oz,dz=driftVZ+turbulence*gust[5]-vz+yawRate*ox;
      const run=width*(1.06+.33*b);
      // Ice clusters have a broad return lobe under local lamps. It is
      // driven by actual lamp power/colour, and vanishes on an unlit road.
      const scatter=(.72+.56*c)*(referenceWorld&&small?1.55:1),direct=.86+.62*aggregate,streetY=.2126*lr+.7152*lg+.0722*lb;
      const head0=direct*light0+bounce*b0.gain*(b0.cookie?.23:1),head1=direct*light1+bounce*b1.gain*(b1.cookie?.23:1);
      const street=.73+.51*aggregate;
      // Real lamp colours still dominate their own pool; short exposures in
      // the weakly lit distance no longer turn snow into pointed orange chips.
      // Frame-rate independent shutter. The moving coarse stratum reaches
      // about 1/32 s; projected travel remains bounded at the central sightline.
      const lineExposure=small&&(extra||i%2===0)?fineFlow*(.62+.38*b):0;
      const exposure=shutterEnabled?(1+.32*b+(!small?(winter?2.45:.62)*flow*f:0))/120:0;
      putBillboard(small&&fineFlakes?fineFlakes:flakes,small&&fineFlakes?fineUsed++:used++,view,x,y,z,width,run,dx,-fall+turbulence*gust[4],dz,
         ambient[0]*scatter*.94+head0*b0.colour.r+head1*b1.colour.r+br+street*lr+.16*streetY+tailRed*.58,
         ambient[1]*scatter*.97+head0*b0.colour.g+head1*b1.colour.g+bg+street*lg+.16*streetY+tailRed*.024,
         ambient[2]*scatter+head0*b0.colour.b+head1*b1.colour.b+bb+street*lb+.16*streetY+tailRed*.009,fade*areaCoverage,exposure,small?0:flow*(.42+.58*f),lineExposure,.45*Math.max(0,cameraDepth)*pixelSlope,lineExposure*(.026+.023*f));
    }
    flush(flakes,used);if(fineFlakes)flush(fineFlakes,fineUsed);
    // Full winter integration supplies the independent 4-contact/slip pool.
    // Keep the older minimal generic API for other small graphics consumers.
    if(options.disableLegacySpray){flush(spray,0);return;}
    // Wheel contact powder: rate is per second; a stationary car never emits.
    if(Number.isFinite(prevX)&&Math.abs(px-prevX)+Math.abs(pz-prevZ)>19){life.fill(0);emitCarry=0;}
    prevX=px;prevZ=pz;
    const wheelState=s.wheels;
    // Locate two actual rear contacts. Dynamic fishtail, one-wheel unloading and
    // real left/right slip remain distinct. Generic vehicles can supply just an angle.
    let left=null,right=null;
    if(wheelState)for(let i=0;i<wheelState.length;i++){
      const w=wheelState[i];if(w.isFront!==false)continue;
      if(!left)left=w;else{right=w;break;}
    }
    const fallback=s.rearSlipAngle??s.slipAngle??(s.driftIntensity||0)*.59;
    const a=wheelPlume(left?.alpha??fallback,left?.contact!==false),b=wheelPlume(right?.alpha??fallback,right?.contact!==false);
    const rate=speed>3.1?Math.min(100,(a+b)*(.70+.30*saturate((speed-3.1)/12))*(s.inBank?52:45))*fill:0;
    emitCarry=Math.min(9,emitCarry+Math.min(.125,dt)*rate);
    while(emitCarry>=1){
      emitCarry--;const id=cursor;cursor=(cursor+1)%SPRAY;
      const choose=prng()*(a+b)<a?0:1,w=choose===0?left:right;
      const slip=choose===0?a:b;
      const side=w?.x??rear[choose].x,long=w?.z??rear[choose].z,k=id*3;
      pos[k]=px+side*cy+long*sy;pos[k+1]=(w?.roadHeight??py)+.11+prng()*.09;pos[k+2]=pz-side*sy+long*cy;
      const kick=1.1+prng()*1.7+slip*1.4;
      vel[k]=vx*.24+side*cy*kick+sy*.57+wx*.22;vel[k+1]=.80+prng()*(.65+slip);vel[k+2]=vz*.24-side*sy*kick+cy*.57+wz*.22;
      duration[id]=life[id]=.52+.40*prng();
    }
    used=0;
    for(let i=0;i<SPRAY;i++) {
      if(life[i]<=0)continue; life[i]-=dt;if(life[i]<=0)continue;
      const k=i*3;pos[k]+=vel[k]*dt;pos[k+1]+=vel[k+1]*dt;pos[k+2]+=vel[k+2]*dt;
      // Vorticity folds the growing cloud, then wind entrains it. Use
      // aerodynamic drag rather than a velocity that follows today's car.
      windDisplacement(gust,t,pos[k],pos[k+2],i*.71);
      const drag=Math.min(1,dt*1.5);
      vel[k]+=(wx+gust[3]-vel[k])*drag;
      vel[k+2]+=(wz+gust[5]-vel[k+2])*drag;
      vel[k+1]-=2.6*dt;if(pos[k+1]<.04){life[i]=0;continue;}
      const age=1-life[i]/duration[i],fade=smooth(age/.10)*smooth((1-age)/.43),width=.14+.62*age;
      const sx=pos[k]-px,sz=pos[k+2]-pz;
      const red=tailScatter(cy*sx-sy*sz,pos[k+1]-py,sy*sx+cy*sz,tail,tails);
      const snowLight=.35*(flakeBeam(b0,pos[k],pos[k+1],pos[k+2])+flakeBeam(b1,pos[k],pos[k+1],pos[k+2]));
      putBillboard(spray,used++,view,pos[k],pos[k+1],pos[k+2],width,width*(1.42-.26*age),vel[k],vel[k+1],vel[k+2],
        ambient[0]+snowLight+red*.93,ambient[1]+snowLight+red*.045,ambient[2]+snowLight+red*.012,
        fade*(1-.48*age));
    }
    flush(spray,used);
  }
  return {mirrorExclusions:[flakes,spray,fineFlakes,crystals?.mesh].filter(Boolean),update:(dt,car,phys={},camera)=>snow(dt,car,phys,camera),
    setQuality(value){const fraction=typeof value==='number'?value:yields[String(value).toLowerCase()];
      if(Number.isFinite(fraction)){
        fill=saturate(fraction);
        fine=typeof value==='number'?fill:fineFill[String(value).toLowerCase()];
      }},
    dispose(){crystals?.dispose();scene.remove(flakes,spray);releasePool(flakes);releasePool(spray);if(fineFlakes){scene.remove(fineFlakes);releasePool(fineFlakes);}}};
}
