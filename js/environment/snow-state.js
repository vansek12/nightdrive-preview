// One shared winter climate in SI units. The rendering and contact systems
// may consume a regional weatherAt() sample without owning a second weather clock.
export const clamp=(v,lo=0,hi=1)=>Math.max(lo,Math.min(hi,v));
export const smooth=(a,b,v)=>{const t=clamp((v-a)/(b-a));return t*t*(3-2*t);};
const finite=(v,f=0)=>Number.isFinite(v)?v:f;
export const MAX_WINTER_DT=.1;
export function createSnowClimate({intensity=.85,temperature=-7,humidity=.86,looseDepth=.038,demoScale=1}={}){
 const defaults={intensity:clamp(intensity),airTemperature:clamp(temperature,-40,15),humidity:clamp(humidity),looseDepth:clamp(looseDepth,0,.35)};
 const state={...defaults,time:0,windX:1.55,windZ:.58,gust:.32,snowfallRate:0,demoScale:clamp(demoScale,1,120)};
 function update(time,z=0,external=null){
   state.time=finite(time,state.time);
   const p=state.time*.37+finite(z)*.006;
   state.gust=clamp(finite(external?.gust,.36+.22*Math.sin(p)+.16*Math.sin(p*.43+1.8)));
   state.windX=clamp(finite(external?.windX,1.3+1.65*state.gust+.43*Math.cos(p*.59)),-8,8);
   state.windZ=clamp(finite(external?.windZ,.46+.86*Math.sin(p*.32)),-8,8);
   state.intensity=clamp(finite(external?.snowfall??external?.intensity,defaults.intensity));
   state.airTemperature=clamp(finite(external?.temperature??external?.airTemperature,defaults.airTemperature),-40,15);
   state.humidity=clamp(finite(external?.humidity,defaults.humidity));
   state.looseDepth=clamp(finite(external?.snowDepth??external?.looseDepth,defaults.looseDepth),0,.35);
   // About 8 mm/h at full heavy snowfall. Fast accumulation is separately
   // opt-in for demonstrations, never silently applied to ordinary driving.
   state.snowfallRate=clamp(finite(external?.accumulationRate,2.2e-6*state.intensity),0,.0001)*state.demoScale;
   return state;
 }
 update(0);
 return {state,update};
}

// Actual wheel contact in local/body metric and world coordinates. 4 wheels
// use their own yaw velocity, steer and longitudinal/lateral tire slip.
export function wheelContact(s,w,out){
 const yaw=finite(s.yaw),c=Math.cos(yaw),n=Math.sin(yaw);
 const lx=finite(w.x),lz=finite(w.z),dx=lx*c+lz*n,dz=-lx*n+lz*c;
 out.x=finite(s.x)+dx;out.z=finite(s.z)+dz;out.y=finite(w.roadHeight);
 const omega=finite(s.omega),vx=finite(s.vx)+omega*dz,vz=finite(s.vz)-omega*dx;
 const theta=yaw+finite(w.steer),fx=-Math.sin(theta),fz=-Math.cos(theta),rx=Math.cos(theta),rz=-Math.sin(theta);
 out.vx=vx;out.vz=vz;out.fx=fx;out.fz=fz;out.rx=rx;out.rz=rz;
 out.speed=Math.hypot(vx,vz);out.kappa=clamp(finite(w.kappa),-3,3);
 out.alpha=clamp(finite(w.alpha),-1.6,1.6);
 out.slipSpeed=Math.max(Math.abs(finite(w.slipSpeed)),Math.abs(finite(w.omega)*finite(w.radius,.33)-(vx*fx+vz*fz)));
 out.width=s.vehicleId==='m2'?(w.isFront?.245:.265):(w.isFront?.255:.285);
 out.contact=w.contact!==false;
 out.side=lx<0?-1:1;
 return out;
}
export function wheelSnowRate(contact,depth,base=18){
 if(!contact.contact||!(depth>0)||contact.speed<.06&&contact.slipSpeed<.25)return 0;
 const availability=clamp(depth/.038,0,1.5);
 return base*availability*clamp(contact.speed/15+2*Math.abs(contact.kappa)+Math.abs(Math.sin(contact.alpha)),0,3);
}

// Zone fallback is intentional: the shipped exterior atlas overlaps and the
// cockpit/exterior UV sets differ. Local per-vertex zone masks and metric
// triplanar texture replace destructive UV repacking. 12 bounded RGBA records.
export const ZONES=Object.freeze([
 {id:'roof',n:[0,1,0],shelter:1,max:.016,initial:.0013,tau:190,heat:1.1,adh:.98},
 {id:'hood',n:[0,.95,-.31],shelter:.95,max:.012,initial:.00075,tau:58,heat:28,adh:.86},
 {id:'boot',n:[0,.96,.28],shelter:.91,max:.013,initial:.00093,tau:180,heat:2.4,adh:.8},
 {id:'doorL',n:[-1,.16,0],shelter:.52,max:.005,initial:.00006,tau:160,heat:1.6,adh:.62},
 {id:'doorR',n:[1,.16,0],shelter:.52,max:.005,initial:.00006,tau:160,heat:1.6,adh:.62},
 {id:'archL',n:[-1,.21,0],shelter:.30,max:.014,initial:.00024,tau:90,heat:3.3,adh:.72,spray:1,side:-1},
 {id:'archR',n:[1,.21,0],shelter:.30,max:.014,initial:.00024,tau:90,heat:3.3,adh:.72,spray:1,side:1},
 {id:'sillL',n:[-1,.08,0],shelter:.26,max:.009,initial:.00017,tau:140,heat:1.9,adh:.78,spray:.65,side:-1},
 {id:'sillR',n:[1,.08,0],shelter:.26,max:.009,initial:.00017,tau:140,heat:1.9,adh:.78,spray:.65,side:1},
 {id:'frontLamp',n:[0,.26,-1],shelter:.38,max:.0027,initial:.00009,tau:40,heat:11,adh:.49},
 {id:'rearLamp',n:[0,.16,1],shelter:.37,max:.0027,initial:.00011,tau:60,heat:5.5,adh:.58},
 {id:'mirror',n:[0,.75,-.4],shelter:.60,max:.006,initial:.00023,tau:120,heat:1.6,adh:.7}
].map(z=>Object.freeze({...z,n:Object.freeze(z.n)})));
export function createBodySnowState({cold=true,airTemperature=-7}={}){
 const n=ZONES.length,thickness=new Float64Array(n),wetness=new Float64Array(n),dirt=new Float64Array(n),temperature=new Float64Array(n),coverage=new Float64Array(n);
 const contact={};
 let engineWarm=0,carry=0,updates=0;
 for(let i=0;i<n;i++){thickness[i]=cold?ZONES[i].initial:0;temperature[i]=airTemperature;coverage[i]=smooth(.0002,.003,thickness[i]);}
 function advance(dt,s,climate,sampleDepth=null){
   const h=clamp(finite(dt),0,MAX_WINTER_DT);
   if(!h)return false;carry+=h;if(carry<.1-1e-8)return false;
   const step=.1;carry=Math.max(0,carry-step);
   const temp=finite(climate.airTemperature,-7),rpm=finite(s.rpm,800);
   const load=clamp(finite(s.driveInput,finite(s.throttle??s.gas??s.pedal)),0,1);
   // Ignition-off cools gradually even if the tachometer/shaft is still spinning;
   // driveInput is the real engine demand, including a reverse gear launch.
   const target=s.engineRunning!==false&&rpm>200?.68+.32*load:0;
   engineWarm+=(target-engineWarm)*(1-Math.exp(-step/(target>engineWarm?105:240)));
   const speed=Math.hypot(finite(s.vx),finite(s.vz))||Math.abs(finite(s.speed));
   const wx=finite(climate.windX)-finite(s.vx),wz=finite(climate.windZ)-finite(s.vz),relative=Math.min(65,Math.hypot(wx,wz));
   // Precipitation direction is world-space gravity + actual wind. Per-zone
   // normals are transformed by chassis yaw/pitch/roll before measuring exposure.
   // The moving shell intercepts the same flakes as the glass. Relative
   // airflow changes the windward panel, even with no ambient wind.
   const inv=1/Math.hypot(wx,1.25,wz);
   const px=-wx*inv,py=1.25*inv,pz=-wz*inv;
   const yaw=finite(s.yaw),pitch=finite(s.pitch),roll=finite(s.roll),cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch),cr=Math.cos(roll),sr=Math.sin(roll);
   let sprayL=0,sprayR=0;
   for(let j=0;j<(s.wheels?.length??0);j++){
     const w=s.wheels[j];wheelContact(s,w,contact);
     const depth=sampleDepth?sampleDepth(contact,w):finite(w.patch?.snowDepth,climate.looseDepth);
     const power=clamp(wheelSnowRate(contact,depth,1)/3);
     if(contact.side<0)sprayL+=power;else sprayR+=power;
   }
   for(let i=0;i<n;i++){
     const z=ZONES[i],v=z.n;
     const nx=v[0]*cr+v[1]*sr,ny=-v[0]*sr+v[1]*cr,nz=v[2];
     const uy=ny*cp-nz*sp,uz=ny*sp+nz*cp;
     const exposure=Math.max(0,(nx*cy+uz*sy)*px+uy*py+(-nx*sy+uz*cy)*pz)*z.shelter;
     const heat=z.heat*engineWarm/(1+relative*.022);
     const targetT=temp+heat;temperature[i]+=(targetT-temperature[i])*(1-Math.exp(-step/z.tau));
     const adhesion=z.adh*(1-.38*wetness[i]);
     const add=finite(climate.snowfallRate)*exposure*adhesion;
     const melt=Math.max(0,temperature[i])*.0000032;
     const windLoss=(.000000006+(.000000004*finite(climate.gust)))*relative*relative*(1-.75*wetness[i])*(1.15-z.adh)*smooth(.00007,.0006,thickness[i]);
     const spray=z.spray?(z.side<0?sprayL:sprayR)*z.spray:0;
     const attachment=spray*.000021*(.65+.35*wetness[i]);
     // Only phase change supplies liquid water. Sublimation/wind transport
     // removes dry grains, never wetting a sub-zero panel during acceleration.
     const melted=Math.min(thickness[i]/step,melt);
     const loss=Math.min(thickness[i]/step,melted+windLoss);
     thickness[i]=clamp(thickness[i]+step*(add+attachment-loss),0,z.max);
     coverage[i]=smooth(.0002,.003,thickness[i]);
     wetness[i]=clamp(wetness[i]+step*(melted*235+spray*.006+clamp(finite(climate.humidity))*.00007-wetness[i]*(.003+speed*.0011)));
     dirt[i]=clamp(dirt[i]+step*(spray*.009*(1-dirt[i])-dirt[i]*(loss*90+add*60)));
   }
   updates++;return true;
 }
 function serialize(){return {v:1,engineWarm,thickness:Array.from(thickness),wetness:Array.from(wetness),dirt:Array.from(dirt),temperature:Array.from(temperature)};}
 function restore(blob){
   if(blob?.v!==1||!['thickness','wetness','dirt','temperature'].every(k=>Array.isArray(blob[k])&&blob[k].length===n&&blob[k].every(Number.isFinite)))return false;
   engineWarm=clamp(finite(blob.engineWarm));
   for(let i=0;i<n;i++){thickness[i]=clamp(blob.thickness[i],0,ZONES[i].max);wetness[i]=clamp(blob.wetness[i]);dirt[i]=clamp(blob.dirt[i]);temperature[i]=clamp(blob.temperature[i],-40,70);coverage[i]=smooth(.0002,.003,thickness[i]);}
   return true;
 }
 return {thickness,wetness,dirt,temperature,coverage,advance,serialize,restore,get engineWarm(){return engineWarm;},get updates(){return updates;}};
}
