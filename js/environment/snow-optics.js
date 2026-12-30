import * as T from 'three';
import {Fn,If,vec2,vec3,float,uniform,texture,positionWorld,cameraPosition,normalize,
  attribute,dot,abs,min,max,smoothstep,mix,dFdx,dFdy,normalWorldGeometry} from 'three/tsl';
import {randomSeed} from './noise.js';
import {absoluteSurface} from '../render/draw-space.js';

// One tiny, repeatable texture, not an animated noise source. R stores projected
// crystal area; GBA encode a steep facet normal. Mipmapping and a soft coverage
// threshold remove unresolved crystals instead of aliasing the distant road.
export function makeCrystalAtlas(){
  const n=128,bytes=new Uint8Array(n*n*4),rand=randomSeed(22831);
  for(let i=0;i<n*n;i++){bytes[4*i+1]=bytes[4*i+3]=128;bytes[4*i+2]=185;}
  for(let j=0;j<198;j++){
    const x=rand()*n,y=rand()*n,az=rand()*Math.PI*2,elev=.055+.47*rand()**1.5;
    const nx=Math.cos(az)*Math.cos(elev),ny=Math.sin(elev),nz=Math.sin(az)*Math.cos(elev);
    const radius=.83+rand()*1.34,intensity=.69+.31*rand();
    for(let b=-3;b<=3;b++)for(let a=-3;a<=3;a++){
      const u=Math.floor(x)+a,v=Math.floor(y)+b;
      const d2=(u+.5-x)**2+(v+.5-y)**2;
      if(d2>=radius*radius)continue;
      const k=4*(((v+n)%n)*n+(u+n)%n),energy=Math.round(255*intensity*(1-d2/(radius*radius))**.45);
      if(energy<=bytes[k])continue;
      bytes[k]=energy;bytes[k+1]=Math.round(127.5*(1+nx));bytes[k+2]=Math.round(127.5*(1+ny));bytes[k+3]=Math.round(127.5*(1+nz));
    }
  }
  const map=new T.DataTexture(bytes,n,n,T.RGBAFormat);
  map.name='Snow | seeded crystal facets';map.wrapS=map.wrapT=T.RepeatWrapping;
  map.generateMipmaps=true;map.anisotropy=4;map.magFilter=T.LinearFilter;map.minFilter=T.LinearMipmapLinearFilter;map.needsUpdate=true;
  return map;
}

// Input contract: an ordinary THREE.SpotLight in metres and its target. No car,
// renderer, game loop or camera class is required from the application.
export function createBeamSample(){
  return {origin:new T.Vector3(),axis:new T.Vector3(0,0,-1),right:new T.Vector3(1,0,0),up:new T.Vector3(0,1,0),colour:new T.Color(),gain:0,outer:.84,inner:.94,reach:58,tanAngle:1,cookie:null,cookieMode:0};
}
export function readBeam(out,light){
  if(!light?.isSpotLight||!light.visible||!(light.intensity>0)){out.gain=0;return;}
  for(let obj=light.parent;obj;obj=obj.parent)if(!obj.visible){out.gain=0;return;}
  light.getWorldPosition(out.origin);light.target.getWorldPosition(out.axis);out.axis.sub(out.origin);
  if(out.axis.lengthSq()<1e-8){const e=light.matrixWorld.elements;out.axis.set(-e[8],-e[9],-e[10]);}
  out.axis.normalize();out.colour.copy(light.color);
  out.gain=Math.min(3,light.intensity/145);
  out.outer=Math.cos(light.angle);out.inner=Math.max(out.outer+.0003,Math.cos(light.angle*(1-light.penumbra)));
  out.reach=Math.min(65,light.distance>0?light.distance:65);
  // SpotLight's projector has +Y up, camera right = axis × +Y.
  // Only game-authored RGBA projector DataTextures are sampled; generic
  // SpotLights retain the original procedural cone exactly.
  const map=light.map,im=map?.image,mode=map?.name==='Optics / dipped beam'?1:map?.name==='Optics / driving beam'?2:0;
  out.cookieMode=mode;out.cookie=mode&&im?.data?.length===im.width*im.height*4?im:null;
  out.tanAngle=Math.tan(light.angle);
  out.right.set(-out.axis.z,0,out.axis.x);
  if(out.right.lengthSq()>1e-8)out.right.normalize();else out.right.set(1,0,0);
  out.up.crossVectors(out.right,out.axis).normalize();
}
// CPU projector at the exact flake position. Bilinear green/luminance
// irradiance (the lens' monochrome cookie; its subtle blue fringe belongs
// to the actual scene-light texture), no additional texture or projection.
export function flakeCookie(b,dx,dy,dz,along){
  const im=b.cookie;if(!im)return 1;
  const scale=1/Math.max(.001,2*b.tanAngle*along);
  const u=.5+(dx*b.right.x+dy*b.right.y+dz*b.right.z)*scale;
  const v=.5+(dx*b.up.x+dy*b.up.y+dz*b.up.z)*scale;
  if(u<=0||u>=1||v<=0||v>=1)return 0;
  const w=im.width,h=im.height,a=Math.max(0,Math.min(w-1,u*w-.5)),c=Math.max(0,Math.min(h-1,v*h-.5));
  const i=a|0,j=c|0,r=Math.min(w-1,i+1),t=Math.min(h-1,j+1),fx=a-i,fy=c-j,data=im.data;
  const m0=data[4*(j*w+i)+1]*(1-fx)+data[4*(j*w+r)+1]*fx,m1=data[4*(t*w+i)+1]*(1-fx)+data[4*(t*w+r)+1]*fx;
  return (m0*(1-fy)+m1*fy)*(2.10/255);
}
// For particles only. No allocations and no per-flake scene lights.
export function flakeBeam(b,x,y,z){
  if(b.gain===0)return 0;
  let dx=x-b.origin.x,dy=y-b.origin.y,dz=z-b.origin.z;
  const along=dx*b.axis.x+dy*b.axis.y+dz*b.axis.z;
  if(along<=0||along>b.reach)return 0;
  const d2=dx*dx+dy*dy+dz*dz;if(d2>b.reach*b.reach)return 0;
  const t=Math.max(0,Math.min(1,(along/Math.sqrt(Math.max(.001,d2))-b.outer)/(b.inner-b.outer)));
  const fade=Math.min(1,Math.max(0,(b.reach*b.reach-d2)/Math.max(1,.34*b.reach*b.reach)));
  return b.gain*t*t*(3-2*t)*fade/(1+.00285*d2)*flakeCookie(b,dx,dy,dz,along);
}
// The physical point lamp's 32 m range is a diffuse budget cutoff, not an
// opaque shell where a distant luminous bulb stops reflecting. Extend ONLY
// the incident radiance available to the low-roughness ice lobe. Subtract
// the renderer's original smooth point attenuation so the same near-field
// direct specular is never counted twice. Maintain the actual 1/r² falloff.
export const ICE_LAMP_REACH=68;
// Finite emitter/pixel footprint guard for an unresolved grazing microfacet.
// The previous 20 ceiling clipped over 70% of the *ordinary* .245 roughness
// GGX peak at a real alignment; 80 preserves that lobe without permitting
// unbounded subpixel fireflies for the narrowest admissible .20 ice.
export const ICE_LAMP_PEAK=80;
export function extraIceLampFalloff(distance,lightRange=32){
  if(!Number.isFinite(distance)||distance<=8||distance>=ICE_LAMP_REACH)return 0;
  const gate=r=>Math.max(0,1-(distance/r)**4)**2;
  return Math.max(0,gate(ICE_LAMP_REACH)-gate(lightRange))/(distance*distance);
}
// One dielectric GGX lobe from the actual incident lamp. The partially
// melted, re-frozen skin has a smaller IOR contrast than air-to-plastic.
// Export the same scalar response for deterministic optical tests.
export function iceSpecularResponse(roughness,nl,nv,nh,vh){
  if(nl<=0||nv<=0||nh<=0)return 0;
  const a2=roughness**4,D=a2/(Math.PI*Math.max(1e-8,1+(a2-1)*nh*nh)**2);
  const V=.5/Math.max(.0001,nl*Math.sqrt(a2+(1-a2)*nv*nv)+nv*Math.sqrt(a2+(1-a2)*nl*nl));
  return Math.min(ICE_LAMP_PEAK,nl*D*V*(.019+.981*(1-vh)**5));
}
export function createSnowOptics(){
  const atlas=makeCrystalAtlas(),samples=[createBeamSample(),createBeamSample()];
  const u=samples.map(b=>({origin:uniform(b.origin),axis:uniform(b.axis),colour:uniform(b.colour),
    shape:uniform(new T.Vector4(0,1,.84,.97))}));
  const grade=uniform(1);
  let sources=[],street=[];
  const surface=(track)=>{
    // PBR roughness/ambient occlusion belongs to road-surface; this module only returns localized crystal response.
    return Fn(()=>{
      const pos=absoluteSurface,film=track?.iceFilmNode?.toVar();
      const xy=vec2(pos.x.add(pos.z.mul(.171)),pos.z.sub(pos.x.mul(.171))).mul(.254);
      // Compute gradients before non-uniform flow control on both backends.
      const dx=dFdx(xy).toVar(),dy=dFdy(xy).toVar(),sum=vec3(0).toVar();
      const toEye=cameraPosition.sub(positionWorld).toVar(),eyeDist2=dot(toEye,toEye);
      If(grade.greaterThan(0).and(eyeDist2.lessThan(1156)).and(u[0].shape.x.add(u[1].shape.x).greaterThan(0)),()=>{
        const field=texture(atlas,xy).grad(dx,dy).toVar(),cover=smoothstep(.15,.80,field.r).toVar();
        If(cover.greaterThan(.001),()=>{
          const facet=normalize(field.gba.mul(2).sub(1)).toVar();
          const eyeDir=normalize(toEye).toVar();
          const viewLow=float(1).sub(smoothstep(.32,.68,abs(eyeDir.y)));
          // Retro-reflection from nearly vertical microscopic ice faces:
          // response peaks only when the actual lamp & eye bisector meets
          // this facet. No clock input; a paused camera has stable highlights.
          for(const lamp of u){
            const toLamp=lamp.origin.sub(pos).toVar(),d2=dot(toLamp,toLamp).toVar();
            const l=normalize(toLamp).toVar(),angle=dot(l.negate(),lamp.axis);
            const cone=smoothstep(lamp.shape.z,lamp.shape.w,angle);
            const reach=float(1).sub(smoothstep(lamp.shape.y.mul(.64),lamp.shape.y,d2));
            const graze=float(1).sub(smoothstep(.27,.64,abs(l.y)));
            const h=normalize(l.add(eyeDir)),alignment=smoothstep(.929,.993,dot(facet,h));
            const power=lamp.shape.x.mul(cone).mul(reach).mul(graze).mul(alignment.mul(alignment))
              .div(float(1).add(d2.mul(.013)));
            sum.addAssign(lamp.colour.mul(power));
          }
          sum.mulAssign(viewLow.mul(cover).mul(grade).mul(float(1).sub(smoothstep(484,1156,eyeDist2))).mul(.49));
          if(track){
            // Dry packed grain and glazed rut film are distinct substrates.
            // Loose snow retains discrete crystal returns; a polished film
            // returns its continuous GGX lobe rather than a second powder
            // sparkle. Reuse the already computed physical film mask.
            const retention=film?float(1).sub(max(attribute('packedTrack','float').mul(.46),film.mul(.68))):float(1).sub(attribute('packedTrack','float').mul(.46));
            sum.mulAssign(retention);
          }
        });
      });
      if(film&&street.length){
        If(grade.greaterThan(0).and(eyeDist2.lessThan(1156)).and(film.greaterThan(.28)),()=>{
          const eyeDir=normalize(toEye).toVar();
          // A thin re-frozen film fills the fine bottom of a rut; its
          // macro-normal follows the road but is flatter than the broken
          // compressed granular substrate. Actual scanned grains vary its
          // roughness and effective coverage (without time-based noise).
          const n=normalize(mix(normalWorldGeometry,vec3(0,1,0),.68)).toVar();
          const nv=dot(n,eyeDir).clamp(.001,1).toVar();
          const r=track.iceRoughnessNode.mul(.88).add(.025).clamp(track.referenceWinterFinish?.15:.20,.36).toVar();
          const a2=r.mul(r).pow(2).toVar();
          const roadReturn=vec3(0).toVar();
          If(nv.lessThan(.60),()=>{
            for(const lamp of street){
              const delta=lamp.position.sub(pos).toVar(),d2=dot(delta,delta).toVar();
              If(lamp.active.greaterThan(0).and(d2.greaterThan(64)).and(d2.lessThan(ICE_LAMP_REACH**2)),()=>{
                const l=normalize(delta).toVar(),h=normalize(l.add(eyeDir)).toVar();
                const nl=dot(n,l).clamp(0,1),nh=dot(n,h).clamp(0,1),vh=dot(eyeDir,h).clamp(0,1);
                If(nl.greaterThan(.005).and(nh.greaterThan(.86)),()=>{
                  const gate=range2=>float(1).sub(d2.div(range2).pow(2)).max(0).pow(2);
                  const tail=gate(ICE_LAMP_REACH**2).sub(gate(lamp.range2)).max(0).div(d2.max(1));
                  const D=a2.div(float(1).add(a2.sub(1).mul(nh.mul(nh))).max(.0001).pow(2).mul(Math.PI));
                  const V=float(.5).div(nl.mul(a2.add(float(1).sub(a2).mul(nv.mul(nv))).sqrt())
                    .add(nv.mul(a2.add(float(1).sub(a2).mul(nl.mul(nl))).sqrt())).max(.0001));
                  const F=float(1).sub(vh).pow(5).mul(.981).add(.019);
                  const spec=nl.mul(D).mul(V).mul(F).min(ICE_LAMP_PEAK);
                  // This is the same real lamp's radiometric colour node
                  // including its directional hood, vehicle occlusion, and
                  // column visibility. No extra light object or emission.
                  roadReturn.addAssign(lamp.incident.mul(tail).mul(spec));
                });
              });
            }
          });
          // Avoid adding the tail to dry powder or to unresolved distant
          // fragments. It is an outdoor reflected-light contribution and
          // is fogged by the same surface pass as the built-in GGX response.
          const continuity=track.iceGrainNode.mul(.40).add(.60);
          sum.addAssign(roadReturn.mul(film).mul(continuity).mul(float(1).sub(smoothstep(784,1156,eyeDist2))));
        });
      }
      return sum;
    })();
  };
  // Retroreflective tape sends light back towards its actual source.
  // Viewers far from the headlamp axis see only the ordinary painted post.
  function markerReturn(){
    const eye=normalize(cameraPosition.sub(positionWorld));
    let power=float(0);
    for(const lamp of u){
      const offset=absoluteSurface.sub(lamp.origin),axis=normalize(offset);
      const cone=smoothstep(lamp.shape.z,lamp.shape.w,dot(axis,lamp.axis));
      const alignment=smoothstep(.979,.999,dot(eye,axis.negate()));
      const d2=dot(offset,offset);
      const range=float(1).sub(smoothstep(lamp.shape.y.mul(.45),lamp.shape.y.max(.01),d2));
      power=power.add(cone.mul(alignment).mul(lamp.shape.x).mul(range).div(d2.mul(.0018).add(1)));
    }
    // Frosted retroreflector: still red and source-directional, not a row of
    // emissive-looking beacons under the near-field headlamp.
    return vec3(.29,.027,.014).mul(power);
  }
  return {surface,markerReturn,
    setStreetLights(lights=[]){street=Array.from(lights||[]).filter(l=>l?.isPointLight&&l.colorNode?.isNode).slice(0,3).map(light=>({light,
      position:uniform(light.position),range2:uniform(light.distance**2||32**2),active:uniform(0),incident:light.colorNode}));},
    setLights(lights=[]){sources=Array.from(lights||[]).filter(l=>l?.isSpotLight).slice(0,2);},
    update(){for(let i=0;i<2;i++){const b=samples[i];readBeam(b,sources[i]);u[i].shape.value.set(b.gain,b.reach*b.reach,b.outer,b.inner);}
      for(const q of street){q.active.value=q.light.visible&&q.light.intensity>0?1:0;q.range2.value=q.light.distance**2||32**2;}},
    setQuality(q){grade.value=q==='eco'||q==='low'?0:q==='balanced'||q==='medium'?.72:1;},
    dispose(){atlas.dispose();}
  };
}
