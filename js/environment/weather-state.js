// Continuous, random-access weather on the simulation clock. No wall clock,
// frame-rate-dependent dice throws, unbounded history or extra grip model.
// snowDepth is undisturbed ambient cover; the shared SnowClimate/track
// sampler alone accumulates, compacts and turns it into physical pressure.
import {DEFAULT_SEED,normalizeSeed,cellRandom,clamp,smoother,mix,spline} from './world-seed.js';
const PERIOD=240, HEAVY_END=120, HEAVY_FADE=32;
const CLEAR=Object.freeze({snowfall:.025,visibility:295,windX:.66,windZ:.15,temperature:-18,humidity:.62});
const LIGHT=Object.freeze({snowfall:.58,visibility:170,windX:1.17,windZ:.36,temperature:-14.5,humidity:.86});
const HEAVY=Object.freeze({snowfall:.88,visibility:116,windX:1.75,windZ:.60,temperature:-12,humidity:.92});
const STORM=Object.freeze({snowfall:.95,visibility:72,windX:4.7,windZ:2.05,temperature:-10,humidity:.95});
const PRESET=[CLEAR,LIGHT,STORM],ORDERS=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
// Separate meteorological phase from the historical clear/light/storm save labels.
export function weatherPhase(snowfall,windX,windZ){
  if(snowfall<.15)return 'clear';
  if(snowfall<.79)return 'light';
  return Math.hypot(windX,windZ)>3.65?'blizzard':'heavy';
}
const startPreset=p=>p===STORM?HEAVY:p;
const integratedFade=(from,to,part,duration)=>{
  if(part>=duration)return duration*.5*(from+to)+(part-duration)*to;
  const x=part/duration;
  return part*from+duration*(to-from)*(x**6-3*x**5+2.5*x**4);
};
export function createWeatherState(value=DEFAULT_SEED) {
  const seed=normalizeSeed(value),transition=35+65*cellRandom(seed,0,0x52);
  function preset(index){
    if(index<=0)return LIGHT;
    const block=Math.floor((index-1)/3),order=ORDERS[Math.floor(cellRandom(seed,block,0x51)*6)];
    return PRESET[order[(index-1)%3]];
  }
  // Integrate the same C2 weather wind that particles use. Each complete
  // seeded block contains all 3 presets once; transition corrections telescope
  // because the fade time is constant for this seed. O(1), even after a day.
  function integrate(t,key){
    const i=Math.floor(t/PERIOD),part=t-i*PERIOD;
    if(i===0)return LIGHT[key]*t;
    const previous=preset(i-1),current=preset(i),first=startPreset(current);
    const groups=Math.floor((i-1)/3),rest=(i-1)%3;
    let whole=PERIOD*(LIGHT[key]+groups*(CLEAR[key]+LIGHT[key]+STORM[key]));
    let storms=groups;
    for(let k=1;k<=rest;k++){
      const p=preset(groups*3+k);whole+=PERIOD*p[key];if(p===STORM)storms++;
    }
    // Retain every seeded slot and the original mode ordering. A storm slot
    // begins with calm heavy snow, then develops wind-blown blizzard. Its
    // area correction is identical in each complete seeded block, hence O(1).
    whole+=storms*(HEAVY[key]-STORM[key])*(HEAVY_END+HEAVY_FADE*.5-transition*.5);
    whole+=transition*.5*(LIGHT[key]-previous[key]);
    const firstPart=current===STORM?Math.min(part,HEAVY_END):part;
    whole+=integratedFade(previous[key],first[key],firstPart,transition);
    if(current===STORM&&part>HEAVY_END)whole+=integratedFade(HEAVY[key],STORM[key],part-HEAVY_END,HEAVY_FADE);
    return whole;
  }
  function at(time,z=0,out={}){
    const t=Math.max(0,Number.isFinite(time)?time:0),station=Number.isFinite(z)?z:0;
    const index=Math.floor(t/PERIOD),part=t-index*PERIOD,prev=preset(index-1),next=preset(index);
    const alpha=index===0?1:smoother(part/transition);
    const first=startPreset(next),stormAlpha=next===STORM?smoother((part-HEAVY_END)/HEAVY_FADE):0;
    const sample=key=>mix(mix(prev[key],first[key],alpha),next[key],stormAlpha);
    const spatialFade=smoother((Math.abs(station)-230)/240),front=spline(seed,station,490,0x53)*spatialFade;
    const phase=cellRandom(seed,0,0x54)*Math.PI*2;
    const gust=.5+.25*Math.sin(t*.16+station*.014+phase)+.25*Math.sin(t*.071-station*.007);
    // Keep global wind velocity exactly the derivative of the advective
    // offsets. Local gust/spatial variations drive the finite snow volume,
    // canopy flutter and ambient audio without changing the route.
    const wiggleX=.52,wiggleZ=.28,wx=.13,wz=.17;
    out.time=t;out.snowfall=clamp(sample('snowfall')+front*.045,0,1);
    out.visibility=clamp(sample('visibility')*(1+front*.13),62,330);
    out.windX=sample('windX')+wiggleX*wx*Math.cos(t*wx+phase);
    out.windZ=sample('windZ')+wiggleZ*wz*Math.cos(t*wz);
    out.windOffsetX=integrate(t,'windX')+wiggleX*(Math.sin(t*wx+phase)-Math.sin(phase));
    out.windOffsetZ=integrate(t,'windZ')+wiggleZ*Math.sin(t*wz);
    out.gust=clamp(gust*(.35+.65*out.snowfall),0,1);
    out.temperature=sample('temperature')+front*1.1;
    out.humidity=sample('humidity');
    out.snowDepth=.038+front*.014;
    out.accumulationRate=out.snowfall*2.2e-6;
    out.mode=out.snowfall<.15?'clear':out.snowfall>.79?'storm':'light';
    out.phase=weatherPhase(out.snowfall,out.windX,out.windZ);
    return out;
  }
  return Object.freeze({seed,period:PERIOD,transition,at});
}
