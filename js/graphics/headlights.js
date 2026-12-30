import * as T from 'three';
import {absolutePoint,absoluteSurface} from '../render/draw-space.js';
import {Fn,texture,lightPosition} from 'three/tsl';
import {makeLocalScatterGeometry,makeLocalScatterMaterial,createColumnShadowField} from './local-air-lighting.js';

const clamp01=x=>Math.max(0,Math.min(1,x));
const ramp=(a,b,x)=>{const t=clamp01((x-a)/(b-a));return t*t*(3-2*t);};

// UV is the actual spotlight projector, looking down local -Z; +v is up.
// A horizontal dipped cutoff below oncoming eyes, a passenger-side upsweep,
// a broad foreground fill and a concentrated hot region. Not a measured IES.
export function sampleHeadlightProjection(u,v,{high=false,leftTraffic=false}={}) {
  const x=(leftTraffic?1-u:u)-.5,y=v-.5;
  const cutoff=.006+.036*ramp(-.018,.16,x);
  // Two overlapping reflectors merge on granular snow. Use a wide, soft
  // shoulder below the cutoff rather than concentrating a blue hotspot on
  // each rut; the asymmetrical cutoff and far beam remain real projector UVs.
  const clipped=1-ramp(cutoff-.017,cutoff+.012,y);
  const shoulder=Math.exp(-((x-.032)**2/.095+(y+.052)**2/.012));
  const foreground=Math.exp(-(x*x/.27+(y+.137)**2/.084));
  // The outer dipped projector baffle limits shoulder glare. Keep the
  // central road and traffic-side upsweep unchanged; the reference has
  // cool shoulder snow outside a distinct warm projector footprint.
  const lateral=1-.86*ramp(.205,.445,Math.abs(x));
  const dipped=clipped*(.38*foreground+.62*shoulder)*lateral;
  // High beam keeps the near road lit; additional central lobe reaches further
  // and above the dipped cutoff instead of just making the same patch brighter.
  const hot=Math.exp(-(x*x/.024+(y+.006)**2/.015));
  const highFill=Math.exp(-(x*x/.125+(y+.025)**2/.046));
  const edge=(1-ramp(.39,.5,Math.abs(x)))*(1-ramp(.40,.50,Math.abs(y)));
  return clamp01((high?Math.max(.89*dipped,.73*hot+.27*highFill):dipped)*edge);
}
function makeCookie(high,leftTraffic,size=128){
  const pixels=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=(x+.5)/size,v=(y+.5)/size,l=sampleHeadlightProjection(u,v,{high,leftTraffic});
    const i=4*(y*size+x);
    // Extremely slight cold lens fringe at the dipped cutoff only.
    const edge=!high?Math.exp(-((v-.512)**2)/.00013)*.045:0;
    pixels[i]=Math.round(255*l*(1-edge));pixels[i+1]=Math.round(255*l);
    pixels[i+2]=Math.round(255*Math.min(1,l*(1+edge)));pixels[i+3]=255;
  }
  const map=new T.DataTexture(pixels,size,size,T.RGBAFormat);
  map.name=high?'Optics / driving beam':'Optics / dipped beam';
  map.colorSpace=T.NoColorSpace;map.minFilter=map.magFilter=T.LinearFilter;
  map.generateMipmaps=false;map.needsUpdate=true;return map;
}

// Units: metres, +Y up, -Z forward. Mounts are parent-local [x,y,z].
// High and low use the same two light objects; quality changes never recompile
// all road materials. Parent can be a car, a train or an arbitrary fixture.
export function createHeadlightRig(parent,options={}){
  const {
    mounts=[[-.62,.62,-1.8],[.62,.62,-1.8]],color=0xfff4e3,leftTraffic=false,
    lowPower=145,highPower=250,lowRange=118,highRange=174,
    lowPitch=.027,highPitch=.009,angle=.625,decay=1.18,
    outward=.025,hazeStrength=.044
  }=options;
  const group=new T.Group();group.name='Optics / twin projector rig';parent.add(group);
  const maps=[makeCookie(false,leftTraffic),makeCookie(true,leftTraffic)];
  const lowGeo=makeLocalScatterGeometry({axial:8,cutoff:.35}),highGeo=makeLocalScatterGeometry({axial:10,cutoff:.85});
  const scatter=makeLocalScatterMaterial(color,{strength:hazeStrength,reach:68,anisotropy:.18});
  const lights=[],shafts=[],shadows=[],forward=new T.Vector3(0,0,-1),axis=new T.Vector3();
  const origin=new T.Vector3(),worldTarget=new T.Vector3(),direction=new T.Vector3();
  for(const [x,y,z] of mounts){
    const l=new T.SpotLight(color,lowPower,lowRange,angle,.56,decay);
    l.name='Optics / projected headlamp';l.position.set(x,y,z);
    l.map=maps[0];l.castShadow=false;group.add(l,l.target);lights.push(l);
    const field=createColumnShadowField(3);shadows.push(field);
    // Keep the existing light projector and multiply only its projected
    // incident radiance by a few local analytic occluders.
    l.colorNode=Fn(([coord])=>texture(maps[0],coord.xy).onRenderUpdate(()=>l.map).rgb.mul(2.10).mul(field.visibility(absolutePoint(lightPosition(l)),absoluteSurface)));
    const mesh=new T.Mesh(lowGeo,scatter.material);mesh.name='Optics / air scatter';mesh.position.copy(l.position);
    mesh.renderOrder=2;group.add(mesh);shafts.push(mesh);
  }
  let high=false,quality='balanced',dead=false;
  function apply(){
    if(dead)return;
    for(let i=0;i<lights.length;i++){
      const l=lights[i],mesh=shafts[i],s=Math.sign(mounts[i][0]);
      const pitch=high?highPitch:lowPitch, len=high?33:24;
      axis.set(s*outward,-pitch,-1).normalize();
      l.target.position.copy(l.position).addScaledVector(axis,40);
      l.intensity=high?highPower:lowPower;l.distance=high?highRange:lowRange;l.map=maps[Number(high)];
      mesh.visible=quality!=='eco'&&quality!=='low';mesh.quaternion.setFromUnitVectors(forward,axis);
      mesh.geometry=high?highGeo:lowGeo;shadows[i].setQuality(quality);
      mesh.scale.set(len*(high?.245:.295),len*(high?.085:.064),len);
    }
    scatter.strength.value=hazeStrength*(high?1.24:1.02)*(quality==='high'?1:.68);
    scatter.reach.value=high?78:60;
  }
  apply();
  function setOccluders(list){
    if(dead)return;
    for(let i=0;i<lights.length;i++){
      if(!shadows[i].budget)continue;
      lights[i].getWorldPosition(origin);lights[i].target.getWorldPosition(worldTarget);
      direction.subVectors(worldTarget,origin).normalize();
      shadows[i].setOccluders(list,origin,direction,high?55:39);
    }
  }
  return {group,lights,shafts,shadows,setOccluders,setHighBeam(on){high=Boolean(on);apply();},setQuality(value){quality=value;apply();},
    get high(){return high;},dispose(){if(dead)return;dead=true;group.removeFromParent();for(const l of lights)l.dispose();
      maps.forEach(t=>t.dispose());lowGeo.dispose();highGeo.dispose();scatter.dispose();}};
}
