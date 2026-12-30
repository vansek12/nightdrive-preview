import * as T from 'three';
import {packedSnow as naturalPacking,roadProfile as defaultProfile} from './road-shape.js';
import {clamp,MAX_WINTER_DT,wheelContact,wheelSnowRate} from './snow-state.js';

const modulo=(v,m)=>((v%m)+m)%m;
const finite=(x,f=0)=>Number.isFinite(x)?x:f;
// Fixed streaming atlas: R compaction, G remaining loose snow, B dirt,
// A retained moisture. The EXACT same CPU bytes are sampled for physics.
export function createSnowTracks({tileLength=20,tileCount=20,columns=160,rows=128,extent=6.5,profile=defaultProfile}={}){
 const width=columns,height=rows*tileCount,texels=width*height,tilePixels=columns*rows;
 const comp=new Float32Array(texels),dug=new Float32Array(texels),dirt=new Float32Array(texels),wet=new Float32Array(texels);
 const data=new Uint8Array(texels*4),cells=new Int32Array(tileCount),occupied=new Uint8Array(tileCount),dirty=new Uint8Array(tileCount);
 const activeIndices=new Uint32Array(texels),activeFlags=new Uint8Array(texels),activeCount=new Uint32Array(tileCount);
 cells.fill(-2147483648);
 for(let i=0;i<texels;i++)data[i*4+1]=255;
 const texture=new T.DataTexture(data,width,height,T.RGBAFormat);
 texture.name='Winter / bounded wheel contact tiles';texture.colorSpace=T.NoColorSpace;
 texture.minFilter=texture.magFilter=T.LinearFilter;texture.generateMipmaps=false;texture.needsUpdate=true;
 const previous=Array.from({length:4},()=>({valid:false,q:0,z:0})),current={};
 let lastTick=-1,lastUpload=-Infinity,uploads=1,stamps=0,disposed=false,needsUpload=false,climateState=null;
 const slotFor=cell=>modulo(cell,tileCount);
 const cellFor=z=>Math.floor(z/tileLength+.5);
 const offset=(x,z)=>(x-profile.curve(z))/Math.hypot(1,profile.roadSlope(z));
 function resetSlot(cell){
   const slot=slotFor(cell);if(cells[slot]===cell)return slot;
   const lo=slot*tilePixels,hi=lo+tilePixels;comp.fill(0,lo,hi);dug.fill(0,lo,hi);dirt.fill(0,lo,hi);wet.fill(0,lo,hi);
   for(let i=lo;i<hi;i++){const k=i*4;data[k]=data[k+2]=data[k+3]=0;data[k+1]=255;}
   cells[slot]=cell;activeFlags.fill(0,lo,hi);activeCount[slot]=0;occupied[slot]=dirty[slot]=0;needsUpload=true;return slot;
 }
 function pixel(q,z,cell=cellFor(z)){
   const slot=slotFor(cell);if(cells[slot]!==cell||Math.abs(q)>extent)return -1;
   const i=Math.min(columns-1,Math.max(0,Math.floor((q+extent)/(2*extent)*columns)));
   const j=Math.min(rows-1,Math.max(0,Math.floor((z-cell*tileLength+tileLength*.5)/tileLength*rows)));
   return slot*tilePixels+j*columns+i;
 }
 function physical(q,z,out={}){
   const k=pixel(q,z),base=naturalPacking(q,z);
   const compact=k<0?0:data[k*4]/255,removed=k<0?0:1-data[k*4+1]/255;
   const shoulder=clamp((Math.abs(q)-(profile.roadHalfWidth(z)-.35))/2.0);
   const baseDepth=clamp(finite(climateState?.looseDepth,.038)*(1-.66*base+2.5*shoulder),0,.35);
   // Raw R8 mark, separate from the natural+dynamic packing used by the tyre.
   out.trackCompaction=out.compaction=compact;
   out.snowDepth=Math.max(0,baseDepth*(1-.82*removed));
   out.dirt=k<0?0:data[k*4+2]/255;out.wetness=k<0?0:data[k*4+3]/255;
   // Optical microfacet roughness is not road rumble or rolling resistance.
   out.materialRoughness=clamp(.93-compact*.15-out.wetness*.14,.55,.98);
   return out;
 }
 function packed(q,z){
   const base=naturalPacking(q,z),i=pixel(q,z);
   // Preserve the original suspension coefficient law; dynamic tyre marks
   // only add local compression through the same existing mapped quantity.
   const w=i<0?0:data[i*4]/255;
   return base+(1-base)*w*.60;
 }
 // The mechanical patch is an area, unlike the point used to shade/caption a
 // single location. Integrate the same published grid cells by overlap area,
 // including streamed-tile seams. Missing/unbound cells are undisturbed snow.
 // q is cross-road metres and z follows the actual metric atlas. The
 // orientation-aware bounding extents are supplied separately for each tyre.
 function footprint(q,z,halfQ,halfZ,out){
   const q0=q-halfQ,q1=q+halfQ,z0=z-halfZ,z1=z+halfZ;
   const pw=2*extent/columns,ph=tileLength/rows,inv=1/(4*halfQ*halfZ*255);
   const cx0=Math.max(0,Math.floor((q0+extent)/pw)),cx1=Math.min(columns-1,Math.ceil((q1+extent)/pw)-1);
   let cmp=0,dugValue=0,dirtValue=0,wetValue=0;
   for(let cell=cellFor(z0),last=cellFor(z1);cell<=last;cell++){
     const slot=slotFor(cell);if(cells[slot]!==cell)continue;
     const origin=(cell-.5)*tileLength;
     const cz0=Math.max(0,Math.floor((z0-origin)/ph)),cz1=Math.min(rows-1,Math.ceil((z1-origin)/ph)-1);
     for(let j=cz0;j<=cz1;j++){
       const lowZ=origin+j*ph,zWeight=Math.max(0,Math.min(z1,lowZ+ph)-Math.max(z0,lowZ))*inv;
       for(let i=cx0;i<=cx1;i++){
         const lowQ=i*pw-extent,weight=Math.max(0,Math.min(q1,lowQ+pw)-Math.max(q0,lowQ))*zWeight;
         const k=(slot*tilePixels+j*columns+i)*4;
         cmp+=weight*data[k];dugValue+=weight*(255-data[k+1]);dirtValue+=weight*data[k+2];wetValue+=weight*data[k+3];
       }
     }
   }
   cmp=clamp(cmp);dugValue=clamp(dugValue);dirtValue=clamp(dirtValue);wetValue=clamp(wetValue);
   // Smooth analytic base packing, integrated by two-point quadrature over
   // the loaded width (no stochastic lookups and no smoothing across axles).
   const point=out.compaction,dq=.5773502691896258*halfQ;
   const base=.5*(naturalPacking(q-dq,z)+naturalPacking(q+dq,z));
   const packed=base+(1-base)*cmp*.60,diff=packed-point;
   const shoulder=clamp((Math.abs(q)-(out.roadHalfWidth-.35))/2.0);
   const depth=Math.max(0,clamp(finite(climateState?.looseDepth,.038)*(1-.66*base+2.5*shoulder),0,.35)*(1-.82*dugValue));
   out.compaction=packed;out.trackCompaction=cmp;out.snowDepth=depth;
   out.dirt=dirtValue;out.wetness=wetValue;out.materialRoughness=clamp(.93-cmp*.15-wetValue*.14,.55,.98);
   // Correct the original centre lookup, rather than multiplying grip twice.
   out.targetMu+=.035*diff;
   // An additional dissipative plough loss only in sufficiently deep, loose
   // powder. Actual wheel normal load converts Crr to force in the tyre model.
   out.targetCrr+=-.007*diff+Math.min(.045,Math.max(0,depth-.065)*.35)*(1-packed);
   out.roughness-=.04*diff;
   return out;
 }
 const scratchSurface={};
 function stamp(q,z,radius,pressure,sliding,depth,moisture){
   if(Math.abs(q)>extent+radius)return;
   const first=cellFor(z-radius),last=cellFor(z+radius);
   const pw=2*extent/columns,ph=tileLength/rows;
   for(let cell=first;cell<=last;cell++){
     const slot=slotFor(cell);if(cells[slot]!==cell)continue;
     const z0=cell*tileLength-tileLength*.5;
     const x0=Math.max(0,Math.floor((q-radius+extent)/pw)),x1=Math.min(columns-1,Math.floor((q+radius+extent)/pw));
     const y0=Math.max(0,Math.floor((z-radius-z0)/ph)),y1=Math.min(rows-1,Math.floor((z+radius-z0)/ph));
     let changed=false;
     for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
       const dx=-extent+(i+.5)*pw-q,dz=z0+(j+.5)*ph-z;
       const d=Math.hypot(dx,dz)/(radius+.045);if(d>1)continue;
       const weight=(1-d*d)*pressure,k=slot*tilePixels+j*columns+i;
       comp[k]=Math.max(comp[k],clamp(weight*.92+comp[k]*.22));
       dug[k]=Math.max(dug[k],clamp(weight*(.72+.22*sliding)*clamp(depth/.023,.3,1.3)));
       dirt[k]=clamp(dirt[k]+weight*(.025+.075*sliding));
       wet[k]=Math.max(wet[k],clamp(moisture*weight*.65+sliding*.10));
       if(!activeFlags[k]){activeFlags[k]=1;activeIndices[slot*tilePixels+activeCount[slot]++]=k;}
       changed=true;
     }
     if(changed){dirty[slot]=occupied[slot]=1;stamps++;}
   }
 }
 function decayAndPublish(dt){
   const depth=Math.max(.008,finite(climateState?.looseDepth,.038));
   const fall=finite(climateState?.snowfallRate,1.8e-6);
   // New powder fills low prints; moisture dissipates even without snow.
   const cover=Math.exp(-dt*fall/depth*3.4),dry=Math.exp(-dt*(.0028+.001*finite(climateState?.gust)));
   for(let slot=0;slot<tileCount;slot++){
     if(!occupied[slot]&&!dirty[slot])continue;
     const lo=slot*tilePixels;let changed=false,iActive=0;
     while(iActive<activeCount[slot]){
       const k=activeIndices[lo+iActive];
       comp[k]*=cover;dug[k]*=cover;dirt[k]*=cover;wet[k]*=dry;
       const a=Math.round(255*comp[k]),b=255-Math.round(255*dug[k]),c=Math.round(255*dirt[k]),d=Math.round(255*wet[k]),i=k*4;
       if(data[i]!==a||data[i+1]!==b||data[i+2]!==c||data[i+3]!==d){data[i]=a;data[i+1]=b;data[i+2]=c;data[i+3]=d;changed=true;}
       if(a||b!==255||c||d)iActive++;
       else{activeFlags[k]=0;comp[k]=dug[k]=dirt[k]=wet[k]=0;activeCount[slot]--;activeIndices[lo+iActive]=activeIndices[lo+activeCount[slot]];}
     }
     occupied[slot]=activeCount[slot]?1:0;dirty[slot]=0;if(changed)needsUpload=true;
   }
 }
 function advance(time,s,climate){
   if(disposed||!Number.isFinite(time)||time<0)return false;climateState=climate;
   const tick=Math.floor(time*10+1e-6);
   if(lastTick<0||tick<lastTick||tick-lastTick>6){
     for(const p of previous)p.valid=false;lastTick=tick-1;
   }
   if(tick<=lastTick)return false;
   const elapsed=Math.min(.6,(tick-lastTick)*.1);lastTick=tick;
   for(let j=0;j<4;j++){
     const w=s.wheels?.[j],p=previous[j];if(!w){p.valid=false;continue;}
     wheelContact(s,w,current);
     const z=current.z,q=offset(current.x,z);
     physical(q,z,scratchSurface);
     const moving=current.speed>.06||current.slipSpeed>.25;
     if(!current.contact||!moving||scratchSurface.snowDepth<.002){p.valid=false;continue;}
     const slip=clamp(Math.abs(Math.sin(current.alpha))+.45*Math.abs(current.kappa));
     const r=current.width*.5*(1+.72*slip);
     const pressure=clamp((Math.max(0,finite(w.fz,3000))/4200)**.46,.32,1.05);
     // A stationary spinning wheel marks its own footprint; a sliding wheel
     // broadens the actual swept contact path rather than tracing the yaw.
     const along=p.valid?Math.hypot(q-p.q,z-p.z):0;
     const valid=p.valid&&along<12;
     const count=valid?Math.max(1,Math.min(96,Math.ceil(along/.075))):1;
     const shift=Math.sin(current.alpha)*current.width*.24;
     for(let k=1;k<=count;k++){
       const f=k/count;
       const Q=valid?p.q+(q-p.q)*f:q,Z=valid?p.z+(z-p.z)*f:z;
       stamp(Q+shift,Z,r,pressure,slip,scratchSurface.snowDepth,scratchSurface.wetness+.12);
     }
     p.q=q;p.z=z;p.valid=true;
   }
   decayAndPublish(elapsed);
   // GPU uploads are limited to 5 Hz. The CPU physics reads the same
   // quantized semantics on every low-rate publication between these ticks.
   if(needsUpload&&tick-lastUpload>=2){texture.needsUpdate=true;needsUpload=false;lastUpload=tick;uploads++;}
   return true;
 }
 function coordinates(q,z,out){
   const cell=cellFor(z),slot=slotFor(cell);
   out[0]=(clamp((q+extent)/(2*extent))*(columns-1)+.5)/columns;
   out[1]=(slot*rows+clamp((z-cell*tileLength+tileLength*.5)/tileLength)*(rows-1)+.5)/height;
   return out;
 }
 return {texture,bindCell:resetSlot,advance,physical,footprint,packed,offset,coordinates,extent,tileLength,tileCount,columns,rows,
   get diagnostics(){return {tiles:tileCount,bytes:data.byteLength+comp.byteLength+dug.byteLength+dirt.byteLength+wet.byteLength+activeIndices.byteLength+activeFlags.byteLength,stamps,uploads,occupied:occupied.reduce((a,b)=>a+b,0),marks:activeCount.reduce((a,b)=>a+b,0)};},
   resetContact(){previous.forEach(p=>p.valid=false);},
   dispose(){if(!disposed){disposed=true;texture.dispose();}}
 };
}
