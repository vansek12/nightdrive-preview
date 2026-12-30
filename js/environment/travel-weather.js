// Preferences mix into the authoritative weather sample. No new grip law or
// weather clock. The wind field + its integrated offsets remain a matched pair.
import {clamp,smoother,mix} from './world-seed.js';
import {weatherPhase} from './weather-state.js';
const INTENSITY=['auto','lighter','heavier'],SKIES=['night','dawn','cycle'],FADE=45,CYCLE=36*60;
const valid=(s,a)=>a.includes(s)?s:a[0];
function channel(modes,initial,at,restore){
  const count=modes.length,unit=i=>modes.map((_,k)=>Number(k===i));
  let target=valid(initial,modes),start=at-FADE,from=unit(modes.indexOf(target));
  const ok=r=>r&&r.target===target&&Number.isFinite(r.start)&&r.start<=at&&r.start>=-FADE&&
    Array.isArray(r.from)&&r.from.length===count&&r.from.every(n=>Number.isFinite(n)&&n>=0&&n<=1)&&Math.abs(r.from.reduce((a,b)=>a+b,0)-1)<1e-6;
  if(ok(restore)){start=restore.start;from=restore.from.slice();}
  const scratch=new Float64Array(count);
  function weights(t){
    const alpha=smoother((t-start)/FADE),i=modes.indexOf(target);
    for(let k=0;k<count;k++)scratch[k]=mix(from[k],Number(i===k),alpha);return scratch;
  }
  return {weights,set(mode,t){mode=valid(mode,modes);if(mode===target||!Number.isFinite(t))return;
    from=Array.from(weights(t));start=t;target=mode;},save:()=>({target,start,from:from.slice()})};
}
export function createTripAtmosphere({intensity='auto',sky='night',time=0,snapshot=null}={}){
  const at=Number.isFinite(time)?Math.max(0,time):0;
  const snow=channel(INTENSITY,intensity,at,snapshot?.snow),light=channel(SKIES,sky,at,snapshot?.light);
  function apply(w){
    const t=w.time,sw=snow.weights(t),lw=light.weights(t);
    // Air state is continuous. Undisturbed snow depth, rut compaction and
    // wheel loads are NOT overwritten by clicking a weather preference.
    if(sw[1]>0||sw[2]>0){
      const base=w.snowfall;
      w.snowfall=clamp(base*sw[0]+base*.38*sw[1]+(.55+.45*base)*sw[2],0,1);
      w.visibility=clamp(w.visibility*sw[0]+Math.min(360,w.visibility*1.35+26)*sw[1]+Math.max(55,w.visibility*.68)*sw[2],55,360);
      w.humidity=clamp(w.humidity+(sw[2]-.65*sw[1])*.04,0,1);
      w.gust=clamp(w.gust*(1+.10*sw[2]-.15*sw[1]),0,1);
      w.accumulationRate=w.snowfall*2.2e-6;w.mode=w.snowfall<.15?'clear':w.snowfall>.79?'storm':'light';
    }
    w.phase=weatherPhase(w.snowfall,w.windX,w.windZ);
    const phase=(t%CYCLE)/CYCLE,solar=.5-.5*Math.cos(2*Math.PI*phase);
    w.twilight=lw[1]+lw[2]*smoother((solar-.22)/.78);
    return w;
  }
  return {apply,set(intensity,sky,time){snow.set(intensity,time);light.set(sky,time);},
    save:()=>{const a=snow.save(),b=light.save();return a.target==='auto'&&b.target==='night'&&a.from[0]===1&&b.from[0]===1?null:{v:1,snow:a,light:b};}};
}
// Meter the brighter real sky: do not globally expose the original constant
// night or use gain to hide material problems. Handles backend replacement.
export function createSkyMeter(){
  const baseline=new WeakMap();
  return (renderer,v)=>{if(!renderer||!Number.isFinite(renderer.toneMappingExposure))return;
    if(!baseline.has(renderer))baseline.set(renderer,renderer.toneMappingExposure);
    const value=baseline.get(renderer)/(1+.18*clamp(Number.isFinite(v)?v:0,0,1));
    if(renderer.toneMappingExposure!==value)renderer.toneMappingExposure=value;};
}
