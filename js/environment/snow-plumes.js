import {DoubleSide} from 'three';
import {particlePool,putBillboard,flush,releasePool,createSkyScatter} from './particles.js';
import {createBeamSample,readBeam,flakeBeam} from './snow-optics.js';
import {randomSeed,wrap,saturate,smooth} from './noise.js';
import {wheelContact,wheelSnowRate,clamp,MAX_WINTER_DT} from './snow-state.js';

const POWDER=220,CHUNKS=112,DRIFT=120,TOTAL=POWDER+CHUNKS;
const qualityScale={eco:.42,balanced:.72,high:1,low:.42,medium:.72,ultra:1};
const finite=(v,f=0)=>Number.isFinite(v)?v:f;
// A bounded pair of streamwise, counter-rotating wake vortices. Velocity
// is tangent to the cross-section, peaks close behind a moving shell and
// vanishes far from it. Follow the actual translation (including drifting
// and reverse), rather than dragging world snow with the camera/body yaw.
export function powderWake(out,ox,height,oz,vx,vz,speed=Math.hypot(vx,vz)){
 out[0]=out[1]=out[2]=0;
 if(speed<.5)return out;
 const fx=vx/speed,fz=vz/speed,rx=-fz,rz=fx;
 const behind=-(ox*fx+oz*fz),lateral=ox*rx+oz*rz;
 if(behind<.8||behind>12||Math.abs(lateral)>4||height>2.8)return out;
 const power=Math.min(2,speed*.095)*smooth((behind-.8)/1.9)*smooth((12-behind)/7.0);
 const dy=height-.42;
 let across=0,up=0;
 for(let side=-1;side<=1;side+=2){
   const dx=lateral-side*.78,r2=dx*dx+dy*dy;
   const omega=side*power*Math.exp(-r2/1.1);
   across-=omega*dy;up+=omega*dx;
 }
 out[0]=rx*across;out[1]=up;out[2]=rz*across;
 return out;
}
// Separate ground and contact effects. All particles have persistent world
// position/velocity in bounded SoA pools; no frame allocation and no
// postprocessing/volume buffers. The caller supplies real snow contact data.
export function createSnowContactEffects(scene,{climate,sampleSurface,groundHeight=()=>0,headlights=[],tailLights=[]}={}){
 const powder=particlePool(POWDER,true,'crystal',scene),chunks=particlePool(CHUNKS,false,'crystal',scene),spindrift=particlePool(DRIFT,true,'spindrift',scene);
 // Mirror cameras see the back of the same airborne powder quads.
 powder.material.side=DoubleSide;powder.material.forceSinglePass=true;
 powder.name='Tyre contact / soft powder';chunks.name='Tyre contact / snow grains';spindrift.name='Wind / low spindrift';
 scene.add(powder,chunks,spindrift);
 const positions=new Float64Array(TOTAL*3),velocity=new Float32Array(TOTAL*3),life=new Float32Array(TOTAL),duration=new Float32Array(TOTAL),sizes=new Float32Array(TOTAL),groundLevels=new Float32Array(TOTAL),billows=new Float32Array(TOTAL);
 const carry=new Float64Array(4),cursor=new Uint16Array(2),random=randomSeed(58321),seeds=Float32Array.from({length:DRIFT*4},random);
 const beams=[createBeamSample(),createBeamSample()],lamps=scene.children.filter(o=>o.name==='Roadside light pool'),patch={},point={},rgb=new Float32Array(3),wake=new Float32Array(3);
 const skyScatter=createSkyScatter(scene);let ambient=skyScatter();
 let scale=1,clock=NaN,lastX=NaN,lastZ=NaN,advX=0,advZ=0,disposed=false,emitted=0;
 function radiance(x,y,z,car,s,out){
   out[0]=ambient[0]*.44;out[1]=ambient[1]*.44;out[2]=ambient[2]*.44;
   for(let i=0;i<2;i++){
     const l=flakeBeam(beams[i],x,y,z)*.51;
     out[0]+=l*beams[i].colour.r;out[1]+=l*beams[i].colour.g;out[2]+=l*beams[i].colour.b;
   }
   for(let i=0;i<lamps.length;i++){
     const l=lamps[i],dx=x-l.position.x,dz=z-l.position.z,dy=l.position.y-y;
     if(!l.visible||l.intensity<=0||Math.abs(dz)>16||dy<-.2)continue;
     const f=saturate(1-(dx*dx+dy*dy+dz*dz)/250)**2*(l.intensity/218)*.72;
     out[0]+=f*l.color.r;out[1]+=f*l.color.g;out[2]+=f*l.color.b;
   }
   const yaw=finite(s.yaw),sy=Math.sin(yaw),cy=Math.cos(yaw),dx=x-car.position.x,dz=z-car.position.z;
   const lx=cy*dx-sy*dz,lz=sy*dx+cy*dz,ly=y-finite(s.heave,car.position.y);
   const intensity=.48+2.4*Math.max(finite(s.brake),finite(s.handbrake));
   for(let i=0;i<tailLights.length;i++){
     const l=tailLights[i],D=lz-l.z;if(D<-.45||D>4.5)continue;
     const q=(lx-l.x)**2+(ly-l.y)**2+D*D;
     const f=saturate(1-q/14)**2*saturate((D+.45)/.9)*intensity/(1+q*1.6);
     out[0]+=f*.48;out[1]+=f*.022;out[2]+=f*.005;
   }
   return out;
 }
 function emit(s,w,j){
   wheelContact(s,w,point);if(!point.contact){carry[j]=0;return;}
   let depth=w.patch?.snowDepth;
   if(!Number.isFinite(depth)){
     patch.snowDepth=NaN;sampleSurface?.(point.x,point.z,patch);depth=finite(patch.snowDepth,climate.looseDepth);
   }
   const rate=wheelSnowRate(point,depth,16)*scale;
   if(rate<=0){carry[j]=0;return;}
   // Integral of per-contact source rate, with a bounded catch-up budget.
   carry[j]=Math.min(7,carry[j]+rate*frameDt);
   while(carry[j]>=1){
     carry[j]--;
     const coarse=random()<.25,type=coarse?1:0,cap=coarse?CHUNKS:POWDER,base=coarse?POWDER:0;
     const id=base+(cursor[type]++%cap);cursor[type]%=cap;
     const k=3*id,slip=clamp(Math.abs(point.kappa)+Math.abs(Math.sin(point.alpha)),0,2.4);
     // Fast contact shear entrains more suspended loose powder than a slow
     // wheel, especially while the rear axle drifts. Use the same source and
     // persistent real wheel contact; no extra smoke overlay or mirror pass.
     const billow=coarse?0:smooth((point.speed-8)/28)*(.42+.58*smooth(slip/.85));billows[id]=billow;
     const sideways=point.vx*point.rx+point.vz*point.rz,sign=Math.sign(sideways)||point.side;
     const backward=(Math.sign(w.omega)||Math.sign(point.vx*point.fx+point.vz*point.fz)||1);
     const kick=1.3+random()*1.9+slip*1.2,lateral=sign*(.35+Math.abs(sideways)*.12+slip*1.1);
     const track=(random()-.5)*point.width;
     positions[k]=point.x+point.rx*track;positions[k+1]=point.y+.035+random()*.067;positions[k+2]=point.z+point.rz*track;groundLevels[id]=point.y;
     // Ejection opposes wheel rolling and follows actual contact lateral
     // shear, independent of body heading. Retain the moving contact frame.
     velocity[k]=point.vx*.48-point.fx*backward*kick+point.rx*lateral;
     velocity[k+2]=point.vz*.48-point.fz*backward*kick+point.rz*lateral;
     velocity[k+1]=(coarse?1.15: .38)+random()*(coarse?2.45:1.04)+slip*(coarse?.28:.49)+.35*billow;
     duration[id]=life[id]=((coarse?.31:.67)+random()*(coarse?.37:1.12))*(1+.15*billow);
     sizes[id]=coarse?.018+random()*.043:.11+random()*.22+.12*billow;
     emitted++;
   }
 }
 let frameDt=0;
 function update(dt,car,s,camera){
   if(disposed||!camera)return;
   const now=finite(s.time,Number.isFinite(clock)?clock+dt:0);
   frameDt=clamp(Number.isFinite(clock)?now-clock:dt,0,MAX_WINTER_DT);
   const px=car.position.x,pz=car.position.z;
   const jumped=Number.isFinite(lastX)&&Math.hypot(px-lastX,pz-lastZ)>24,rewind=Number.isFinite(clock)&&now<clock;
   if(jumped||rewind){life.fill(0);carry.fill(0);}
   if(!Number.isFinite(clock)||rewind||Math.abs(now-clock)>.5){advX=now*climate.windX;advZ=now*climate.windZ;}
   else{advX+=climate.windX*frameDt;advZ+=climate.windZ*frameDt;}
   clock=now;lastX=px;lastZ=pz;ambient=skyScatter();
   readBeam(beams[0],headlights[0]);readBeam(beams[1],headlights[1]);camera.updateWorldMatrix(true,false);const view=camera.matrixWorld.elements;
   for(let j=0;j<4;j++){const w=s.wheels?.[j];if(w)emit(s,w,j);else carry[j]=0;}
   let soft=0,grains=0;
   const wakeVX=finite(s.vx),wakeVZ=finite(s.vz),wakeSpeed=Math.hypot(wakeVX,wakeVZ);
   for(let i=0;i<TOTAL;i++){
     if(!(life[i]>0))continue;
     life[i]-=frameDt;if(life[i]<=0)continue;
     const k=3*i,coarse=i>=POWDER,drag=1-Math.exp(-frameDt*(coarse?.65:2.6));
     if(coarse)wake.fill(0);
     else powderWake(wake,positions[k]-px,positions[k+1]-groundLevels[i],positions[k+2]-pz,wakeVX,wakeVZ,wakeSpeed);
     velocity[k]+=(climate.windX+wake[0]-velocity[k])*drag;velocity[k+2]+=(climate.windZ+wake[2]-velocity[k+2])*drag;
     velocity[k+1]-=(coarse?9.81:1.20)*frameDt;
     if(!coarse)velocity[k+1]+=wake[1]*drag;
     positions[k]+=velocity[k]*frameDt;positions[k+1]+=velocity[k+1]*frameDt;positions[k+2]+=velocity[k+2]*frameDt;
     const x=positions[k],y=positions[k+1],z=positions[k+2],ground=groundHeight(x,z);groundLevels[i]=ground;
     if(y<ground+.006){life[i]=0;continue;}
     const age=1-life[i]/duration[i],fade=smooth(age/.10)*smooth((1-age)/.36)*smooth((y-ground)/.055);
     const dist=Math.hypot(x-view[12],y-view[13],z-view[14]);
     if(dist>34||dist<.34)continue;
     radiance(x,y,z,car,s,rgb);
     const width=coarse?sizes[i]:sizes[i]+age*(.79+.56*billows[i]);
     const target=coarse?chunks:powder,index=coarse?grains++:soft++;
     putBillboard(target,index,view,x,y,z,width,width*(coarse?1.14:1.35),velocity[k],velocity[k+1],velocity[k+2],rgb[0],rgb[1],rgb[2],fade*(coarse?.75:.62/(1+.18*billows[i]))*(1-.32*age),coarse?1/100:0);
   }
   flush(powder,soft);flush(chunks,grains);
   // Wind lifts the loose surface in separated metre-scale streamers.
   // Three overlapping, transparent filaments share one advected world
   // centre; no screen-space fog or ever-growing trail. Sample the contact
   // snow *at each filament*: ploughed/bare surface cannot emit a veil.
   let used=0;const gust=clamp(climate.gust),n=Math.floor(DRIFT*scale*clamp(climate.intensity+.20));
   const ws=Math.hypot(climate.windX,climate.windZ),lift=smooth((ws-.34)/2.1);
   const ux=ws>.001?climate.windX/ws:1,uz=ws>.001?climate.windZ/ws:0,span=42;
   for(let i=0;lift>.005&&i<n;i++){
     const strand=i%3,g=(i-strand)*4,k=i*4,a=seeds[g],b=seeds[g+1],c=seeds[k+2],f=seeds[k+3];
     const phase=now*.57+6.2831853*seeds[g+2],curl=Math.sin(phase+.83*strand);
     const along=(strand-1)*(.64+.55*seeds[g+3]),cross=.20*curl+(f-.5)*.24;
     const rx=wrap((a-.5)*span+advX*.79+ux*along-uz*cross-px,span);
     const rz=wrap((b-.5)*span+advZ*.79+uz*along+ux*cross-pz,span);
     const x=px+rx,z=pz+rz;
     sampleSurface?.(x,z,patch);const q=Math.abs(finite(patch.offset,0));
     if(q>8.5)continue;
     const depth=finite(patch.snowDepth,climate.looseDepth);
     const h=.085+.15*c+.10*(.5+.5*curl)*lift,y=groundHeight(x,z)+h;
     const edge=saturate((span*.5-Math.max(Math.abs(rx),Math.abs(rz)))/(span*.13));
     const fade=edge*clamp(depth/.042)*lift*(.41+.59*gust)*(.57+.43*seeds[g+3]);
     if(fade<.018)continue;
     radiance(x,y,z,car,s,rgb);
     const width=.15+.21*c*lift,length=.98+.93*seeds[g+3]+.50*lift;
     putBillboard(spindrift,used++,view,x,y,z,width,length,ux,.095*curl,uz,
       rgb[0]*.91,rgb[1]*.91,rgb[2]*.91,fade*.56,0);
   }
   flush(spindrift,used);
 }
 return {update,setQuality(q){scale=qualityScale[q]??1;},mirrorExclusions:[chunks,spindrift],
   get diagnostics(){return {emitted,live:powder.count+chunks.count,spindrift:spindrift.count,capacity:TOTAL+DRIFT,bytes:positions.byteLength+velocity.byteLength+life.byteLength+duration.byteLength+sizes.byteLength+groundLevels.byteLength+billows.byteLength+seeds.byteLength};},
   dispose(){if(disposed)return;disposed=true;for(const m of [powder,chunks,spindrift]){scene.remove(m);releasePool(m);}}
 };
}
