import * as T from 'three';
import {bladeArrival,bladeWipeOffset,createBladeWipeClock,washerFan} from './glass-weather.js';
import {clamp,smooth} from '../environment/snow-state.js';

// Separate outer-pane snow/frost field. Moving liquid caps and the existing
// wipe-history field remain independent. R ice coverage, G liquid wetness,
// B thickness (relative to 2.5 mm), A fresh blade trail. All edges unwrapped.
export function createGlassSnowMask({width=1.36,height=.80,sweeps=[],side=false}={}){
 const w=side?64:96,h=side?32:48,n=w*h;
 const layout=sweeps.map((s,i)=>({...s,arm:s.arm??(sweeps.length===2?(i===0?.37:.32):(s.inner+s.outer)/2)}));
 const arrivals=layout.map(s=>Float32Array.from({length:n},(_,i)=>bladeArrival((i%w+.5)/w*width,(Math.floor(i/w)+.5)/h*height,s)));
 // Blade geometry is static: preserve the Float32 arrival quantization, but solve its angle once.
 const fractions=arrivals.map(a=>Float64Array.from(a,v=>v>=0?Math.acos(1-2*v)/(2*Math.PI):-1));
 const offsets=arrivals.map(a=>Float64Array.from(a,v=>v>=0?bladeWipeOffset(v):-1));
 const depth=new Float32Array(n),wet=new Float32Array(n),trail=new Float32Array(n),shelter=new Float32Array(n),fan=new Float32Array(n),bytes=new Uint8Array(n*4);
 const tex=new T.DataTexture(bytes,w,h,T.RGBAFormat);tex.name='Glass / outer snow frost and defrost mask';tex.colorSpace=T.NoColorSpace;tex.minFilter=tex.magFilter=T.LinearFilter;tex.generateMipmaps=false;
 let lastTime=-Infinity,temperature=-7,meanWet=0,fog=0,uploads=0,disposed=false;
 for(let i=0;i<n;i++){
   const u=(i%w+.5)/w,v=(Math.floor(i/w)+.5)/h,edge=Math.min(u,1-u,v,1-v);
   const seal=1-smooth(.015,.16,edge),top=smooth(.77,.96,v);
   shelter[i]=(side?.18:.55)+seal*.12+top*.24;
   if(!side)fan[i]=washerFan(u,v);
   // Very light frozen condensation at the seals on initial cold start,
   // not an opaque texture layer on the normal driver sightline.
   depth[i]=(.00003+.00048*seal*seal+.00016*top)*(.85+.15*Math.sin(i*1.73));
 }
 function paint(){
   let sum=0;
   for(let i=0;i<n;i++){const k=i*4;bytes[k]=Math.round(255*smooth(.00015,.0025,depth[i]));bytes[k+1]=Math.round(255*wet[i]);bytes[k+2]=Math.round(255*clamp(depth[i]/.0025));bytes[k+3]=Math.round(255*trail[i]);sum+=wet[i];}
   meanWet=sum/n;tex.needsUpdate=true;uploads++;
 }
 paint();
 function update(now,climate,engineWarm,speed=0,quality='balanced',wiperTimeline=null,washerActive=false){
   if(disposed||!Number.isFinite(now)||!climate)return false;
   // Low rate, but both directions of the exact moving blade are checked
   // analytically over the elapsed interval so missed render frames do not
   // skip a stroke. No clearing of the entire glass on a defrost switch.
   const hz=quality==='eco'?3:5,delta=now-lastTime;
   if(delta>=0&&delta<1/hz-.001)return false;
   const elapsed=Number.isFinite(delta)&&delta>=0?Math.min(.6,delta):1/hz;
   const prev=Number.isFinite(lastTime)&&delta>=0?lastTime:now-elapsed;lastTime=now;
   const air=Number.isFinite(climate.airTemperature)?climate.airTemperature:-7;
   const targetT=air+(side?5.0:15.5)*clamp(engineWarm)/(1+Math.abs(speed)*.015);
   temperature+=(targetT-temperature)*(1-Math.exp(-elapsed/(side?106:48)));
   // Interior breath/condensation is independent of the exterior's deposited
   // frost and water. A cold pane accumulates it gradually; warmed defrost
   // air removes moisture before the outer glass can fully heat up. No
   // windshield blade, washer or visual quality setting clears the inside.
   if(!side&&Number.isFinite(climate.humidity)){
     const heat=clamp(engineWarm),humid=clamp(climate.humidity);
     const dewPoint=3.0+5.0*humid; // occupied cabin proxy; not weather input to tyres
     const cold=smooth(0,17,dewPoint-temperature);
     const target=cold*(.085+.43*humid)*(1-.96*smooth(0,.82,heat));
     const tau=target>fog?43:29-19*heat;
     fog+= (target-fog)*(1-Math.exp(-elapsed/tau));
   }
   const airSpeed=Math.hypot(Number.isFinite(climate.windX)?climate.windX:0,Number.isFinite(climate.windZ)?climate.windZ:0)+Math.abs(speed);
   const snow=Number.isFinite(climate.snowfallRate)?climate.snowfallRate:0;
   const melt=Math.max(0,temperature)*.0000028,wind=Math.min(65,airSpeed)**2*3.1e-9,crossings=wiperTimeline?.at(now);
   const cutoff=prev-1e-6,trailDecay=Math.exp(-elapsed*1.6),wetDecay=.003+Math.abs(speed)*.001;
   const lastFraction=crossings?.lastFraction;
   const clock=crossings?null:createBladeWipeClock(now);
   const mayWipe=crossings?(typeof crossings.since!=='function'||crossings.since(cutoff)):clock.since(cutoff);
   const dose=side?0:typeof wiperTimeline?.washerDose==='function'?wiperTimeline.washerDose(prev,now):washerActive?elapsed:0;
   const washerRecent=!side&&(dose>0||washerActive||wiperTimeline?.isWasherStroke?.(prev)||wiperTimeline?.isWasherStroke?.(now));
   for(let i=0;i<n;i++){
     let wiped=false,wipedAt=-Infinity;
     if(mayWipe)for(let j=0;j<arrivals.length;j++){
       const a=arrivals[j][i];if(a<0)continue;
       const at=crossings?(lastFraction?crossings.lastFraction(fractions[j][i]):crossings.lastArrival(a)):clock.lastOffset(offsets[j][i]);
       if(at>cutoff){wiped=true;wipedAt=Math.max(wipedAt,at);if(!washerRecent)break;}
     }
     const frozen=depth[i],melted=Math.min(frozen/elapsed,melt);
     const loss=Math.min(frozen/elapsed,melted+wind*(1-wet[i])*.53);
     depth[i]=clamp(frozen+elapsed*(snow*shelter[i]-loss),0,.005);
     // Two broad washer fans hit the lower/middle windshield; cold-rated
     // washer fluid supplies liquid directly. The wiper still removes it
     // locally on its actual blade geometry, never via a whole-pane reset.
     // Preserve the old non-washer arithmetic exactly. A dated spray is
     // apportioned before/after the most recent physical blade passage, so
     // fresh water arriving after a sweep remains, even if the mask skipped
     // the short pump pulse. Both actual wash strokes remove liquid, not just
     // the first frame with the pump running.
     const afterDose=wiped&&dose>0&&wiperTimeline?.washerDose?Math.min(dose,wiperTimeline.washerDose(wipedAt,now)):0;
     const added=1.38*fan[i]*(dose-afterDose);
     wet[i]=clamp(wet[i]+elapsed*(melted*290-wet[i]*wetDecay)+added);
     trail[i]*=trailDecay;
     if(wiped){
       if(washerRecent)wet[i]=clamp(wet[i]*.27+depth[i]*350*smooth(-5,1,temperature)+1.38*fan[i]*afterDose);
       else wet[i]=clamp(wet[i]+depth[i]*350);
       depth[i]=Math.min(.000032,depth[i]*.075);trail[i]=.34;
     }
   }
   paint();return true;
 }
 return {texture:tex,update,get temperature(){return temperature;},get wetness(){return meanWet;},get fog(){return fog;},get uploads(){return uploads;},
   inspect(){return {width:w,height:h,depth:depth.slice(),wet:wet.slice(),trail:trail.slice(),temperature,fog};},
   dispose(){if(!disposed){disposed=true;tex.dispose();}}
 };
}
