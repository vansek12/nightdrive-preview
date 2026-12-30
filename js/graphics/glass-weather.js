// Persistent, bounded weather field for a real glass mesh (no canvas/DOM overlay).
// RGBA: salt/frost opacity, signed refraction slopes x/y, water-lens coverage.
// Depends only on a pane's metric layout and elapsed *simulation* time.
import * as T from 'three';
const PERIOD=6.2,SWEEP=1.6,LEAD=1.1;
const clamp=(v,lo=0,hi=1)=>Math.max(lo,Math.min(hi,v));
const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a));return t*t*(3-2*t);};
// Liquid film stays mobile near freezing and reduces smoothly as the glass
// cools. Humidity and existing meltwater retain some droplets at zero speed.
export function glassLiquidAvailability(temperature=-7,wetness=0,humidity=.75){
 const warm=smooth(-22,1,temperature),moisture=.34+.66*clamp(humidity);
 return clamp((.09+.91*warm)*moisture+clamp(wetness)*.70,.045,1);
}
// Only actual snowfall hitting the pane, existing meltwater, warm humid
// condensation or the washer supplies new liquid. Mobility is independent:
// an existing bead can run for several seconds after the snowfall ends.
export function glassMoistureSupply(climate,temperature=-7,wetness=0,washerActive=false){
 if(washerActive)return 1;
 if(!climate)return 1; // compatibility for isolated glass/material hosts
 const precip=clamp(Number.isFinite(climate.intensity)?climate.intensity:(climate.snowfallRate??0)/2.2e-6);
 const warmth=smooth(-22,-1,temperature),humidity=clamp(climate.humidity??.75);
 const condensation=.025*humidity*smooth(-10,1,temperature);
 // Catching crystals on a moving, warmer/treated automotive pane forms
 // many pinned beads at ordinary snowfall; extra precipitation saturates
 // this small pool. A near-clear cold sky cannot replenish it indefinitely.
 const intercepted=smooth(.02,.58,precip);
 return clamp(intercepted*(.50+.50*warmth)+clamp(wetness)*1.25+condensation);
}
// Two nozzle fans in the lower/middle pane. Jets broaden with height and
// leave uneven edges. They represent where fluid actually strikes the pane,
// never a uniform overlay or side/rear source.
export function washerFan(u,v){
 const vertical=smooth(.08,.19,v)*(1-smooth(.53,.71,v));
 if(vertical<=0)return 0;
 let spray=0;
 for(const center of [.28,.69]){
  const half=.045+.215*smooth(.10,.60,v);
  const local=(u-center)/half;
  const fall=1-smooth(.48,1.08,Math.abs(local));
  const rib=.87+.13*Math.cos(local*13+v*19);
  spray=Math.max(spray,vertical*fall*rib);
 }
 return spray;
}
function hash(x,y){
 let h=Math.imul(x|0,0x1f1f1f1f)^Math.imul(y|0,0x6a09e667);
 h=Math.imul(h^(h>>>15),0x2c1b3c6d);return ((h^(h>>>12))>>>0)/4294967295;
}
// Solve the actual blade segment (not just a broad painted sector). A blade
// centre is r*(cos(a),sin(a)); endpoints are +/- half on direction a+tilt.
export function bladeArrival(x,y,s){
 const dx=x-s.x,dy=y-s.y,dist=Math.hypot(dx,dy),r=s.arm??((s.inner+s.outer)/2);
 const tilt=s.tilt??.13,half=s.half??.21;
 if(!Number.isFinite(dist)||dist<=Math.abs(r*Math.sin(tilt)))return -1;
 const a=Math.atan2(dy,dx)-tilt+Math.asin(r*Math.sin(tilt)/dist);
 if(a<s.start-.008||a>s.end+.008)return -1;
 const pos=(dx-r*Math.cos(a))*Math.cos(a+tilt)+(dy-r*Math.sin(a))*Math.sin(a+tilt);
 return Math.abs(pos)<=half+.005?clamp((a-s.start)/(s.end-s.start)):-1;
}
// Precompute the outbound offset for fixed pane texels. The clock uses
// the same arithmetic as latestBladeWipe, including the previous cycle.
export function bladeWipeOffset(arrival){
 return SWEEP*Math.acos(clamp(1-2*arrival,-1,1))/(2*Math.PI);
}
export function createBladeWipeClock(now){
 const t=now+LEAD,cycle=Math.floor(t/PERIOD),phase=t-cycle*PERIOD;
 const start=cycle*PERIOD,previous=(cycle-1)*PERIOD;
 return {since:cutoff=>start+SWEEP-LEAD>=cutoff,
  lastOffset(out){const back=SWEEP-out;return (phase>=back?start+back:phase>=out?start+out:previous+back)-LEAD;}};
}
export function latestBladeWipe(now,arrival){
 if(!(arrival>=0&&arrival<=1))return -Infinity;
 const t=now+LEAD,cycle=Math.floor(t/PERIOD),phase=t-cycle*PERIOD;
 const out=SWEEP*Math.acos(clamp(1-2*arrival,-1,1))/(2*Math.PI),back=SWEEP-out;
 const last=phase>=back?cycle*PERIOD+back:phase>=out?cycle*PERIOD+out:(cycle-1)*PERIOD+back;
 return last-LEAD;
}
export function weatherAge(now,arrivals){
 let last=-Infinity;for(const arrival of arrivals)last=Math.max(last,latestBladeWipe(now,arrival));
 return Number.isFinite(last)?Math.max(0,now-last):Infinity;
}

export function createWindshieldWeather({width=1.36,height=.80,sweeps=[],size=[256,128]}={}){
 const [w,h]=size.map(v=>Math.max(16,Math.min(256,Math.round(v))));
 const n=w*h,layout=sweeps.map((s,i)=>({...s,arm:s.arm??(sweeps.length===2?(i===0?.37:.32):(s.inner+s.outer)/2)}));
 const arrivals=layout.map(s=>Float32Array.from({length:n},(_,i)=>bladeArrival((i%w+.5)/w*width,(Math.floor(i/w)+.5)/h*height,s)));
 const bytes=new Uint8Array(4*n),heights=new Float32Array(n),grain=new Float32Array(n),seed=new Float32Array(n);
 const outTimes=arrivals.map(a=>Float32Array.from(a,p=>p<0?-1:SWEEP*Math.acos(clamp(1-2*p,-1,1))/(2*Math.PI)));
 const covered=new Uint8Array(n),frost=new Float32Array(n),trailValue=new Float32Array(n);
 // Real, isolated elliptic droplets of varying sizes; a streak is simply
 // a longer footprint. Gradient of their height field bends the view.
 for(let cy=0;cy<12;cy++)for(let cx=0;cx<28;cx++){
   const margin=Math.min((cx+.5)/28,1-(cx+.5)/28,(cy+.5)/12,1-(cy+.5)/12); if(hash(cx+71,cy+91)>.34+.21*(1-smooth(.04,.25,margin)))continue;
   const ox=(cx+.18+.66*hash(cx,cy+413))/28*w,oy=(cy+.20+.62*hash(cx+112,cy))/12*h;
   const r=.52+hash(cx+8,cy+64)**2.4*1.50,ry=r*(1.05+.72*hash(cx-2,cy-7)**3);
   const id=hash(cx+928,cy-14);
   for(let y=Math.max(0,Math.floor(oy-ry));y<Math.min(h,Math.ceil(oy+ry));y++)
   for(let x=Math.max(0,Math.floor(ox-r));x<Math.min(w,Math.ceil(ox+r));x++){
     const dist=((x+.5-ox)/r)**2+((y+.5-oy)/ry)**2;
     if(dist>=1)continue;
     const i=y*w+x,value=(1-dist)**.64;
     if(value>heights[i]){heights[i]=value;seed[i]=id;}
   }
 }
 const sx=new Float32Array(n),sy=new Float32Array(n);
 for(let i=0;i<n;i++){
   const x=i%w,y=(i-x)/w,u=(x+.5)/w,v=(y+.5)/h,edge=Math.min(u,v,1-u,1-v);
   grain[i]=hash(x+631,y+96);covered[i]=arrivals.some(a=>a[i]>=0)?1:0;
   trailValue[i]=.4+.6*Math.sin(i*.17)**8;
   frost[i]=(1-smooth(.012,.13,edge+.013*Math.sin(u*19+.65*Math.sin(v*27))))*(.25+.75*grain[i]**2);
   sx[i]=clamp((heights[y*w+Math.min(w-1,x+1)]-heights[y*w+Math.max(0,x-1)])*1.35,-1,1);
   sy[i]=clamp((heights[Math.min(h-1,y+1)*w+x]-heights[Math.max(0,y-1)*w+x])*1.35,-1,1);
 }
 const tex=new T.DataTexture(bytes,w,h,T.RGBAFormat);tex.name='Glass / persistent drops, dirt and wipe trail';
 tex.colorSpace=T.NoColorSpace;tex.generateMipmaps=false;tex.magFilter=tex.minFilter=T.LinearFilter;
 const water=new T.DataTexture(new Uint8Array(n),w,h,T.RedFormat);
 water.name='Glass / water remaining after blade passage';
 water.minFilter=water.magFilter=T.LinearFilter;
 let last=-Infinity,meanSpeed=16,moisture=1,uploads=0,disposed=false,lastFrost=true;
 function update(now,{speed=16,quality='balanced',wiperTimeline=null,frostVisible=true,precipitation=1}={}){
   if(disposed||!Number.isFinite(now))return false;
   const hz=quality==='eco'?5:quality==='high'?16:10;
   if(frostVisible===lastFrost&&now>=last&&now-last<1/hz-.001)return false;
   lastFrost=frostVisible;
   const dt=Number.isFinite(last)&&now>last?Math.min(.5,now-last):0;
   meanSpeed+=(clamp(Number.isFinite(speed)?speed:16,0,85)-meanSpeed)*Math.min(1,dt*1.4);
   const wetSpeed=clamp(.65+meanSpeed/42,.55,2.1);
   const supply=clamp(Number.isFinite(precipitation)?precipitation:1);
   // Pinned film drains/evaporates slowly rather than popping dry with a
   // weather preference. At its local blade arrival it is removed at once.
   const tau=supply>moisture?6:20/(1+meanSpeed*.014);
   moisture+=(supply-moisture)*(1-Math.exp(-dt/tau));
   const t=now+LEAD,phase=t-Math.floor(t/PERIOD)*PERIOD,crossings=wiperTimeline?.at(now);
   // Latest wiping history is evaluated on both strokes, even when frames have
   // been skipped. Never reset the entire glass at the end of one stroke.
   for(let i=0,p=0;i<n;i++,p+=4){
     let age=Infinity;
     if(covered[i]){
       for(let j=0;j<outTimes.length;j++){
         const o=outTimes[j][i];if(o<0)continue;const b=SWEEP-o;
         age=Math.min(age,crossings?now-crossings.lastFraction(o/SWEEP):phase-(phase>=b?b:phase>=o?o:b-PERIOD));
       }
     }
     const accumulation=moisture*(covered[i]?1-Math.exp(-Math.max(0,age)*wetSpeed*.22):clamp(.70+now*.013));
     water.image.data[i]=Math.round(255*accumulation);
     const f=clamp((accumulation-seed[i]*.32)/.70);
     const droplet=heights[i]*f;
     const salt=.006+.022*grain[i]**6;
     const edgeFrost=frostVisible?frost[i]*(covered[i]?(.016+.035*accumulation):.115):0;
     const trail=covered[i]? .022*Math.exp(-age*1.7)*trailValue[i]*moisture:0;
     const dirt=(covered[i]?.043*accumulation:.061)*grain[i]**5;
     bytes[p]=Math.round(255*clamp(salt+edgeFrost+trail+dirt,0,.24));
     bytes[p+1]=Math.round(127.5*(1+sx[i]*f));bytes[p+2]=Math.round(127.5*(1+sy[i]*f));
     bytes[p+3]=Math.round(255*droplet);
   }
   last=now;water.needsUpdate=true;tex.needsUpdate=true;uploads++;return true;
 }
 update(0);
 return {texture:tex,water,width:w,height:h,update,get uploads(){return uploads;},dispose(){if(!disposed){disposed=true;water.dispose();tex.dispose();}}};
}

// Airflow over an unswept pane pulls a pinned bead into a shallow taper.
// Evaluate the SAME irregular tracks in UV for optical depth (all presets)
// and the signed liquid normal (refractive presets). Static wet film is
// independent of the velocity blur of airborne snow passing outside it.
function visitSideTracks(w,h,seed,hit){
 const rnd=(i,j)=>hash(i+seed*79,j-seed*137);
 for(let i=0;i<100;i++){
   const u0=-.15+1.15*rnd(i,17),v0=.003+.994*rnd(i,83);
   const length=.022+.27*rnd(i,418)**1.85;
   const tilt=(rnd(i,94)-.38)*.17,phase=rnd(i,156)*6.28318;
   const broad=i%4===0,thick=(broad?.0040:.0021)+.0033*rnd(i,267)**2;
   const strength=(broad?.27:.16)+.34*rnd(i,553);
   for(let x=Math.max(0,Math.floor(w*u0));x<Math.min(w,Math.ceil(w*(u0+length)));x++){
     const t=clamp(((x+.5)/w-u0)/length);
     const shape=smooth(0,.09,t)*(1-smooth(.40,1,t));
     if(shape<.015)continue;
     const cy=h*(v0+(tilt*t+(.013+.006*rnd(i,298))*Math.sin(phase+t*4))*length);
     const r=Math.max(.56,h*thick*(.48+.65*shape)*(1+.12*Math.sin(13*t+phase)));
     for(let y=Math.max(0,Math.floor(cy-r));y<Math.min(h,Math.ceil(cy+r));y++){
       const q=(y+.5-cy)/r,across=clamp(1-q*q);
       if(across<=0)continue;
       hit(y*w+x,strength*shape*across**.83,shape*q*(.72+.28*across),tilt);
     }
   }
 }
}

// Fine glass optics independent of the per-tick moisture field. The pattern is
// generated once at the pane's scale: front edge condensation has pinprick
// droplets, while an unswept side pane collects larger wind-driven smears.
// RGB channels: pinpoints / liquid bodies / shallow wind traces.
export function makePaneDetail(kind='front',{seed=1}={}){
 const side=kind==='side',w=side?384:1024,h=side?192:512,n=w*h;
 const layers=[new Float32Array(n),new Float32Array(n),new Float32Array(n)];
 const rand=(x,y)=>hash(x+seed*157,y-seed*271);
 function mark(channel,x,y,rx,ry,power,angle=0,irregular=0){
  const co=Math.cos(angle),si=Math.sin(angle);
  const reach=Math.max(rx,ry)+1;
  for(let j=Math.max(0,Math.floor(y-reach));j<Math.min(h,Math.ceil(y+reach));j++)
  for(let i=Math.max(0,Math.floor(x-reach));i<Math.min(w,Math.ceil(x+reach));i++){
   const dx=i+.5-x,dy=j+.5-y;
   const a=(co*dx+si*dy)/rx,b=(-si*dx+co*dy)/ry;
   const wobble=1+irregular*Math.sin(a*5+b*3+x*.13);
   const d=(a*a+b*b)*wobble;
   if(d>=1)continue;
   const ix=j*w+i,v=power*(1-d)**.65;
   layers[channel][ix]=Math.max(layers[channel][ix],v);
  }
 }
 if(!side){
  // Roughly follows the reference: thick fine beads at the roof seal, a
  // sparse lower edge, and virtually nothing inside the blade-cleared centre.
  for(let j=0;j<72;j++)for(let i=0;i<144;i++){
   const u=(i+.13+.74*rand(i,j+19))/144,v=(j+.12+.76*rand(i+61,j))/72;
   const roofLine=.73+.028*Math.sin(u*19+.4)+.011*Math.sin(u*47);
   const top=smooth(roofLine,.96,v),edge=Math.max(1-smooth(.015,.11,u),smooth(.89,.985,u));
   const bottom=1-smooth(.03,.085,v);
   const patch=.77+.16*Math.sin(u*23+v*11)+.065*Math.sin(u*56-v*23);
   const density=.006+top*.61*patch+edge*.075+bottom*.038;
   if(rand(i+99,j+412)>density)continue;
   const r=.64+rand(i+14,j)**3.0*.95;
   const drift=rand(i+314,j+37)>.83;
   mark(0,u*w,v*h,r,r*(drift?1.32+.49*rand(i,j-42):.74+.39*rand(i,j-42)),.30+.61*rand(i+252,j),rand(i,j+13)-.5,.22);
  }
  // Wispy salt arcs remain even after the moving blades have cleared spray.
  // Kept almost sub-pixel in the normal road-view area.
 }else{
  // Scattered small beads in clusters with empty spaces. Dot sizes and the
  // elongated droplets use the physical left/right pane, not screen pixels.
  for(let j=0;j<41;j++)for(let i=0;i<81;i++){
   const u=(i+.10+.80*rand(i,j+31))/81,v=(j+.10+.80*rand(i+31,j))/41;
   const cluster=.47+.24*Math.sin(u*19+v*11)+.16*Math.sin(u*31-v*19);
   if(rand(i+114,j+16)>cluster)continue;
   const r=.58+rand(i,j+456)**2.5*1.70;
   mark(0,u*w,v*h,r,r*(.82+.42*rand(i+26,j)),.30+.54*rand(i+301,j),.12,.14);
  }
  // Irregular clusters of much larger side droplets; horizontally stretched
  // by slipstream. They are filled uneven smears, never hollow white rings.
  for(let i=0;i<118;i++){
   const u=rand(i,514),v=rand(i,816),r=1.5+rand(i,91)**1.6*4.3;
   // The Rave34 side pane shows real pinned, rounded water caps even as
   // fine airborne filaments race horizontally behind them. Only a smaller
   // subset becomes a short attached smear under airflow; keep both layers.
   const sliding=rand(i,417)>.76;
   const rx=r*(sliding?1.38+rand(i,327)*1.05:.94+rand(i,327)*.36);
   const ry=r*(sliding?.58+rand(i,78)*.36:.82+rand(i,78)*.32);
   mark(1,u*w,v*h,rx,ry,.43+.47*rand(i,155),-.14+.29*rand(i,18),.22);
  }
  visitSideTracks(w,h,seed,(idx,coverage)=>{layers[2][idx]=Math.max(layers[2][idx],coverage);});
 }
 const data=new Uint8Array(n*4);
 for(let i=0;i<n;i++){
   data[4*i]=Math.round(255*clamp(layers[0][i]));
   data[4*i+1]=Math.round(255*clamp(layers[1][i]));
   data[4*i+2]=Math.round(255*clamp(layers[2][i]));
   data[4*i+3]=255;
 }
 const tex=new T.DataTexture(data,w,h,T.RGBAFormat);tex.name=side?'Glass / side droplets and slipstream streaks':'Glass / fine roof-edge condensation';
 tex.colorSpace=T.NoColorSpace;tex.generateMipmaps=true;tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;
 tex.needsUpdate=true;return tex;
}

// Analytic elliptical caps in pane space. RG hold signed surface slopes,
// B holds antialiased coverage, A is the moisture threshold for each bead.
// A separate low-bandwidth field changes under the wipers. Never re-upload
// multi-megapixel normals when only the blade or a light moves.
export function makeWaterLenses(side=false,seed=1,width=.85814,height=.39907){
 const w=side?Math.ceil(width*1280/64)*64:2048,h=side?Math.ceil(height*1280/64)*64:1152;
 const bytes=new Uint8Array(w*h*4);
 for(let i=0;i<bytes.length;i+=4)bytes[i]=bytes[i+1]=128;
 const rand=(i,j)=>hash(i+seed*179,j-seed*253);
 for(let i=0;i<(side?Math.round(2600*w*h/(2048*1024)):32000);i++){
   const u=rand(i,1),v=rand(i,2),edge=Math.min(u,1-u,v,1-v);
   const patch=.73+.18*Math.sin(u*29+v*13)+.09*Math.sin(v*49-u*17);
   // The roof seal carries many tiny beads; no dense coarse orange
   // droplets around the entire view, especially over the wiped roadway.
   // Clusters of small adhered beads with dry gaps. The side glass no
   // longer carries equally sized inflated circular menisci everywhere.
   // Condensation on the forward pane gathers at the top seal.
   const roofLine=.73+.029*Math.sin(u*19+.4)+.009*Math.sin(u*47);
   const density=side?.64:.25+.18*smooth(roofLine,.96,v)+.04*(1-smooth(.02,.13,edge));
   if(rand(i,3)>patch*density)continue;
   // Irregular capillary contact line: tens of thousands of fine lenses
   // dominate numerically, a small minority form larger asymmetric beads.
   // Two populations of explicit adhered caps. Most are tiny condensate,
   // but coalesced drops on the unswept side pane can measure 4-9mm.
   // The former distribution put nearly all of them below a screen pixel.
   const sizeRoll=rand(i,113),coalesced=sizeRoll>(side?.91:.976+.014*smooth(.70,1,v));
   const r=coalesced?(side?5.1+4.4*rand(i,4):4.25+3.75*rand(i,4)):
     (side?1.26:1.04)+rand(i,4)**2.7*(side?3.9:3.65);
   const stretched=rand(i,19)>(side?.84:.77);
   const rx=r*(side?(stretched?1.45+.62*rand(i,22):.89+.31*rand(i,13)):1+.16*rand(i,22));
   const ry=r*(side?(stretched?.58+.27*rand(i,17):.91+.40*rand(i,5)):1+.63*rand(i,5)**3);
   const cx=u*w,cy=v*h,tilt=(rand(i,6)-.5)*.75+(side?.20:0),phase=6.2831853*rand(i,81);
   const threshold=Math.round(255*(.04+rand(i,7)*.55));
   for(let y=Math.max(0,Math.floor(cy-ry));y<Math.min(h,cy+ry+1);y++)
   for(let x=Math.max(0,Math.floor(cx-rx-ry));x<Math.min(w,cx+rx+ry+1);x++){
     const v=(y+.5-cy)/ry,u=(x+.5-cx)/rx-tilt*v;
     // A skewed water cap (pinned, elongated or a sagging pear) with
     // noncircular contact line and a softly rounded, non-hollow interior.
     const a=u+.075*v*v*Math.sin(phase),b=v-.10*u*u;
     const wobble=1+.075*Math.cos(phase+4.1*a-3.1*b)+.045*Math.sin(phase*.6+6.2*b);
     const d=(a*a*(1+.18*b)+b*b)*wobble;
     const cover=smooth(-.04,.16,(1-d))*smooth(-.06,.12,(1-d)*r*.23);
     const k=4*(x+y*w);
     if(cover*255<=bytes[k+2])continue;
     // Slopes of the cap apex/water film: no huge annular normal ridge
     // made by forcing a perfectly round sphere into every pixel.
     const slope=.92*(1-smooth(.78,1.16,d))/Math.sqrt(Math.max(.55,1-.35*d));
     bytes[k]=128+Math.round(126*clamp((a*(1+.32*b)+.055*Math.cos(phase))*slope,-1,1));
     bytes[k+1]=128+Math.round(126*clamp((b+.16*a*a-tilt*a)*slope*r/ry,-1,1));
     bytes[k+2]=Math.round(255*cover);bytes[k+3]=threshold;
   }
 }
 if(side)visitSideTracks(w,h,seed,(idx,coverage,slope,tilt)=>{
   const k=idx*4,alpha=Math.round(255*coverage*.91);
   if(alpha<=bytes[k+2])return;
   // Trails bend across the length of the liquid ribbon, not along it.
   // Their much shallower lens avoids making the forest swim in a sheet.
   bytes[k]=128-Math.round(126*slope*tilt*.23);
   bytes[k+1]=128+Math.round(126*slope*.29);
   bytes[k+2]=alpha;bytes[k+3]=32;
 });
 const tex=new T.DataTexture(bytes,w,h);
 tex.name='Glass / water lens normals';tex.colorSpace=T.NoColorSpace;
 tex.generateMipmaps=true;tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;
 tex.anisotropy=4;tex.needsUpdate=true;return tex;
}


// Mobile meltwater on the real pane, independent of fixed condensed pinpoints.
// Fixed-size SoA pool and a bounded ring of previously deposited positions.
// RG = signed local optical slope, B = head/ribbon coverage, A = wet ribbon.
// Only this small pane texture changes; the high-res bead atlas stays resident.
export function createLivePaneWeather({width=1.36,height=.80,sweeps=[],side=false,seed=1,airflow=-1,size=null}={}){
 width=clamp(Number.isFinite(width)?width:1.36,.05,2.5);height=clamp(Number.isFinite(height)?height:.8,.05,1.8);
 const dimension=(value,fallback,max)=>Math.round(clamp(Number.isFinite(value)?value:fallback,32,max));
 const w=dimension(size?.[0],side?192:384,384),h=dimension(size?.[1],side?96:192,192),n=w*h;
 const stepHz=60,history=12,stride=5,lifeTrail=history*stride/stepHz;
 const count=Math.max(24,Math.min(side?80:92,Math.round((side?220:84)*width*height)));
 const px=width/w,py=height/h,minPixel=Math.max(px,py);
 const bytes=new Uint8Array(n*4),empty=new Uint8Array(bytes.length);
 for(let k=0;k<empty.length;k+=4)empty[k]=empty[k+1]=128;
 const tex=new T.DataTexture(bytes,w,h,T.RGBAFormat);
 tex.name='Glass / mobile meltwater and deposited trails';
 tex.colorSpace=T.NoColorSpace;tex.generateMipmaps=false;tex.magFilter=tex.minFilter=T.LinearFilter;
 const x=new Float64Array(count),y=new Float64Array(count),vx=new Float64Array(count),vy=new Float64Array(count);
 const radius=new Float64Array(count),born=new Float64Array(count),die=new Float64Array(count),next=new Float64Array(count);
 const active=new Uint8Array(count),generation=new Uint32Array(count),cursor=new Uint8Array(count),used=new Uint8Array(count);
 const hx=new Float64Array(count*history),hy=new Float64Array(count*history),ht=new Float64Array(count*history);
 const layout=sweeps.map((s,i)=>({...s,arm:s.arm??(sweeps.length===2?(i===0?.37:.32):(s.inner+s.outer)/2)}));
 const arrivals=layout.map(s=>Float32Array.from({length:n},(_,i)=>{
   const a=bladeArrival((i%w+.5)*px,(Math.floor(i/w)+.5)*py,s);
   return a<0?-1:SWEEP*Math.acos(clamp(1-2*a,-1,1))/(2*Math.PI);
 }));
 let step=0,lastPaint=-Infinity,uploads=0,salt=0,air=0,liquid=1,source=1,moisture=1,disposed=false,sweepAt=0,sweepPhase=0,timeline=null,paintCrossings=null;
 let washerRemainder=0,washerCursor=0,washerSpawns=0;
 const rnd=(i,k)=>hash(i+seed*137+generation[i]*503+salt,k-seed*193);
 function remember(i,time){
   const j=i*history+cursor[i];hx[j]=x[i];hy[j]=y[i];ht[j]=time;
   cursor[i]=(cursor[i]+1)%history;used[i]=Math.min(history,used[i]+1);
 }
 function spawn(i,time,initial,washed=false){
   generation[i]++;
   const u=.025+.95*rnd(i,11),v=rnd(i,23);
   x[i]=u*width;
   // Most moving drops are released at the melting roof/side seals. A small
   // population is fresh spray on the pane instead of a uniform curtain.
   y[i]=height*(side?(initial?.08+.89*v:.58+.405*v):(rnd(i,31)<.76?.74+.255*v:.06+.9*v));
   radius[i]=(side?.0026:.0020)+(side?.0062:.0053)*rnd(i,47)**2.1;
   vx[i]=0;vy[i]=-(.014+.019*rnd(i,53));
   if(washed){
     // Jet impact releases beads on the front only; each starts inside one
     // of the same two fan footprints that feeds the wetness field.
     const v=.19+.36*rnd(i,113),center=washerSpawns%2?.28:.69;
     const widthFan=.045+.215*smooth(.10,.60,v);
     x[i]=width*(center+(rnd(i,117)*2-1)*widthFan*.70);y[i]=height*v;
     radius[i]=.0018+.0037*rnd(i,119)**2;vy[i]=-(.023+.03*rnd(i,122));
     washerSpawns++;
   }
   born[i]=time;die[i]=time+4.4+7.0*rnd(i,63);next[i]=0;active[i]=1;
   cursor[i]=used[i]=0;remember(i,time);
 }
 function reset(start){
   step=start;lastPaint=-Infinity;salt=Math.floor(start/120)*359;
   generation.fill(0);active.fill(0);air=0;moisture=source;
   washerRemainder=0;washerCursor=0;washerSpawns=0;
   used.fill(0);
   for(let i=0;i<count;i++){
     if(source>=1||hash(i+seed*137,salt+103)<source)spawn(i,step/stepHz,true);
     else next[i]=step/stepHz+.25+2*hash(i+seed*137,118);
   }
 }
 function stop(i,time){
   remember(i,time);active[i]=0;
   // The old path evaporates/drains before the slot is recycled.
   next[i]=time+lifeTrail+.45+2.1*rnd(i,79);
 }
 function bladeCrossed(x,y,from,to,crossings){
   for(let j=0;j<layout.length;j++){
     const a=bladeArrival(x,y,layout[j]);
     if(a>=0&&(crossings?crossings.lastArrival(a):latestBladeWipe(to,a))>=from-1e-7)return true;
   }
   return false;
 }
 function simulate(to,speed){
   const targetAir=clamp(speed/27,0,1);
   air+=(targetAir-air)*.035;
   const tau=source>moisture?6:20/(1+speed*.014);
   moisture+=(source-moisture)*(1-Math.exp(-1/(stepHz*tau)));
   const now=to/stepHz,prev=(to-1)/stepHz;
   if(!side&&timeline?.washerDose){
     washerRemainder+=timeline.washerDose(prev,now)*105;
     // A short pump provides at most 45 fresh beads. Recycle a dormant slot
     // or replace fluid already in the fan region; untouched distant trails
     // don't vanish because the player actuated the pump.
     while(washerRemainder>=1){
       washerRemainder-=1;
       for(let n=0;n<count;n++){
         const i=(washerCursor+n)%count;
         if(active[i]&&washerFan(x[i]/width,y[i]/height)<.25)continue;
         spawn(i,now,false,true);washerCursor=(i+1)%count;break;
       }
     }
   }
   const phase=((now+LEAD)%PERIOD+PERIOD)%PERIOD;
   const crossings=timeline?.at(now);
   const bladeActive=layout.length&&(crossings?crossings.since(prev):phase<=SWEEP+1/stepHz);
   for(let i=0;i<count;i++){
     if(!active[i]){
       if(now<next[i])continue;
       // Deterministic refill attempts; dry panes keep old paths until they
       // expire, but do not continuously manufacture new meltwater.
       if(source>=1||hash(i+seed*137+generation[i]*503+salt,to)<source){spawn(i,now,false);}
       else{next[i]=now+1.5+1.8*hash(i+seed*137,to+41);continue;}
     }
     const oldX=x[i],oldY=y[i];
     const mass=clamp((radius[i]-.002)/.006),wander=rnd(i,91)*2-1;
     // Gravity is projected down V. Slipstream pulls door droplets rearward
     // along U; on the raked windshield it merely slows most falling beads
     // and develops a small outward bias near the pillars.
     const down=-(.014+.061*mass+.012*rnd(i,97));
     const gust=air*air;
     const targetX=side?airflow*gust*(.045+.22*mass)+wander*.007:
       gust*(oldX/width-.5)*(.012+.048*mass)+wander*.005;
     const targetY=side?down*(1-.28*gust):Math.min(-.009,down+.018*gust*(1-mass));
     // Adhesion/loss of contact supplies inertia. No resetting UV each frame.
     const mobility=.075*Math.max(.04,liquid);
     vx[i]+=(targetX*liquid-vx[i])*mobility;
     vy[i]+=(targetY*liquid-vy[i])*mobility;
     x[i]+=vx[i]/stepHz;y[i]+=vy[i]/stepHz;
     if(bladeActive&&(bladeCrossed(x[i],y[i],prev,now,crossings)||bladeCrossed(oldX,oldY,prev,now,crossings))){
       stop(i,now);continue;
     }
     if(x[i]<-.012||x[i]>width+.012||y[i]<-.012||y[i]>height+.012||now>=die[i]){
       stop(i,now);continue;
     }
     if(to%stride===0)remember(i,now);
   }
 }
 function wiped(i,deposited){
   for(let j=0;j<arrivals.length;j++){
     const o=arrivals[j][i];if(o<0)continue;
     const b=SWEEP-o;
     const time=paintCrossings?paintCrossings.lastFraction(o/SWEEP):sweepAt+(sweepPhase>=b?b:sweepPhase>=o?o:b-PERIOD);
     if(time>deposited+1e-7)return true;
   }
   return false;
 }
 function stamp(i,coverage,slopeX,slopeY,trail,deposited){
   if(coverage<=.008||wiped(i,deposited))return;
   const k=i*4,a=Math.round(255*coverage);
   if(trail>0)bytes[k+3]=Math.max(bytes[k+3],Math.round(255*trail));
   if(a<=bytes[k+2])return;
   bytes[k]=128+Math.round(126*clamp(slopeX,-1,1));
   bytes[k+1]=128+Math.round(126*clamp(slopeY,-1,1));bytes[k+2]=a;
 }
 function head(i,time){
   const X=x[i],Y=y[i],r=radius[i],v=Math.hypot(vx[i],vy[i]);
   const ax=v>.001?vx[i]/v:0,ay=v>.001?vy[i]/v:-1;
   const long=r*(1.32+clamp(v/.15)*.76),range=Math.max(long*1.12,minPixel*.65),wide=Math.max(r,minPixel*.54);
   for(let j=Math.max(0,Math.floor((Y-range)/py));j<Math.min(h,Math.ceil((Y+range)/py));j++)
   for(let k=Math.max(0,Math.floor((X-range)/px));k<Math.min(w,Math.ceil((X+range)/px));k++){
     const dx=(k+.5)*px-X,dy=(j+.5)*py-Y;
     const a=(dx*ax+dy*ay)/Math.max(long,minPixel*.63),b=(-dx*ay+dy*ax)/wide;
     // Front of a sliding bead is broader, the tail narrows into the
     // already deposited ribbon. This head is optically full, not an O.
     const q=a*a+b*b*(1-.38*a);
     if(q>=1.02)continue;
     const cover=clamp((1-q)*2.1+.04);
     const edge=.87*(1-smooth(.76,1.09,q));
     stamp(j*w+k,cover,((a-.16*b*b)*ax*.70-b*ay)*edge,((a-.16*b*b)*ay*.70+b*ax)*edge,0,time-.038);
   }
 }
 function ribbon(i,x0,y0,x1,y1,deposited,now){
   const age=now-deposited;if(age<0||age>lifeTrail)return;
   const dx=x1-x0,dy=y1-y0,len=Math.hypot(dx,dy);if(len<.0004)return;
   const ax=dx/len,ay=dy/len;
   const fade=1-smooth(.07,lifeTrail,age);
   const r=Math.max(minPixel*.62,radius[i]*(side?.56:.44))*(.63+.37*fade);
   const strength=fade*(side?.78:.61);
   for(let j=Math.max(0,Math.floor((Math.min(y0,y1)-r)/py));j<Math.min(h,Math.ceil((Math.max(y0,y1)+r)/py));j++)
   for(let k=Math.max(0,Math.floor((Math.min(x0,x1)-r)/px));k<Math.min(w,Math.ceil((Math.max(x0,x1)+r)/px));k++){
     const X=(k+.5)*px-x0,Y=(j+.5)*py-y0;
     const t=clamp((X*ax+Y*ay)/len),ddx=X-dx*t,ddy=Y-dy*t;
     const radial=(ddx*ddx+ddy*ddy)/(r*r);if(radial>=1)continue;
     const cross=clamp((-ddx*ay+ddy*ax)/r,-1,1);
     const coverage=(1-radial)**.65*strength;
     const bend=cross*.47*fade;
     stamp(j*w+k,coverage,-ay*bend,ax*bend,coverage,deposited);
   }
 }
 function paint(time){
   bytes.set(empty);
   sweepPhase=((time+LEAD)%PERIOD+PERIOD)%PERIOD;sweepAt=time-sweepPhase;paintCrossings=timeline?.at(time);
   for(let i=0;i<count;i++){
     const base=i*history;
     let xp=x[i],yp=y[i];
     for(let q=0;q<used[i];q++){
       const k=base+(cursor[i]+history-1-q)%history,t=ht[k];
       if(time-t>lifeTrail)break;
       ribbon(i,hx[k],hy[k],xp,yp,t,time);
       xp=hx[k];yp=hy[k];
     }
     if(active[i])head(i,time);
   }
   tex.needsUpdate=true;uploads++;lastPaint=step;
 }
 function update(now,speed=0,quality='balanced',paintEnabled=true,force=false,wiperTimeline=null,liquidAvailability=1,precipitation=1){
   timeline=wiperTimeline;
   source=clamp(Number.isFinite(precipitation)?precipitation:1);
   liquid=clamp(Number.isFinite(liquidAvailability)?liquidAvailability:1,.045,1);
   if(disposed||!Number.isFinite(now)||now<0||now>1e8)return false;
   speed=Number.isFinite(speed)?clamp(Math.abs(speed),0,85):0;
   const target=Math.floor(now*stepHz+1e-6);
   // Limit a suspended tab's recovery cost. Normal animation advances every
   // deterministic tick, irrespective of how frequently its texture uploads.
   if(target<step||target-step>120)reset(Math.max(0,target-90));
   for(;step<target;){simulate(step+1,speed);step++;}
   const period=quality==='high'?3:quality==='eco'?8:4;
   if(!paintEnabled||(!force&&step-lastPaint<period))return false;
   paint(step/stepHz);return true;
 }
 reset(0);update(0,0,'balanced');
 return {texture:tex,width:w,height:h,count,update,get moisture(){return moisture;},get uploads(){return uploads;},
   // No diagnostic snapshots in the render loop. The tests explicitly copy.
   inspect(){return {step,air,washerSpawns,active:active.slice(),generation:generation.slice(),x:x.slice(),y:y.slice(),radius:radius.slice(),born:born.slice(),next:next.slice()};},
   dispose(){if(!disposed){disposed=true;tex.dispose();}}
 };
}
