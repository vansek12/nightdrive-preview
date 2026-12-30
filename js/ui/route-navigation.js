// A bend sign reflects the tangent change in the current road-travel direction.
// This is an advisory only, never a steering/braking input or a mission target.
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
export const NAV_LOOK_AHEAD=450;
export function travelDirection(profile,s){
  const slope=profile.roadSlope(s.z),metric=Math.hypot(1,slope);
  const longitudinal=(s.vx*slope+s.vz)/metric;
  if(Number.isFinite(longitudinal)&&Math.abs(longitudinal)>1.3)return longitudinal>0?1:-1;
  return Math.cos(s.yaw-Math.atan(slope))>=0?-1:1;
}

// A sustained drift can point the bonnet across the road. Follow the actual
// longitudinal velocity even through slow reverse; at nearly perpendicular
// motion retain the previous navigation direction until it is unambiguous.
// Do not change travelDirection() used by other systems (traffic/trip).
function navigationDirection(profile,s,previous){
  const slope=profile.roadSlope(s.z),metric=Math.hypot(1,slope);
  const movement=Math.hypot(s.vx,s.vz),longitudinal=(s.vx*slope+s.vz)/metric;
  if(Number.isFinite(movement+longitudinal)&&Math.abs(longitudinal)>Math.max(.35,movement*.15))return Math.sign(longitudinal);
  if((previous===1||previous===-1)&&(movement>1||Math.abs(Math.cos(s.yaw-Math.atan(slope)))<.2))return previous;
  return travelDirection(profile,s);
}

function clearHint(out){
  Object.assign(out,{visible:false,side:null,direction:null,distance:null,apex:null,endDistance:null,inBend:false,apexPassed:false,radius:null,advisoryKph:null,
    entryStation:null,apexStation:null,exitStation:null,turnDegrees:null});
}
function speedAdvice(s,peak){
  const mu=Number.isFinite(s.mu)?Math.max(.05,s.mu):.35;
  const accel=clamp(mu*9.81*.62,.45,1.85);
  return Math.max(5,Math.min(95,Math.floor((3.6*Math.sqrt(accel/peak))/5)*5));
}

// V3 is a series of authored C2 heading transitions, not a series of
// threshold crossings. A wide, 24 degree sweep may never cross .0028/m.
// The whole curve has a fixed entry, exit and maximum curvature; cache its
// geometry by actual seeded section index. This also keeps advice steady
// when the near half of the same curve is all that fits in the view horizon.
const curveCache=new WeakMap();
function sectionCurve(profile,section){
  let cache=curveCache.get(profile);if(!cache){cache=new Map();curveCache.set(profile,cache);}
  if(cache.has(section.index))return cache.get(section.index);
  const start=section.start,span=section.span,delta=section.to-section.from;
  const degrees=Math.abs(Math.atan(section.to)-Math.atan(section.from))*180/Math.PI;
  let result=null;
  // Straight connectors can have a nonzero heading but no change in heading.
  if(section.kind!=='straight'&&Number.isFinite(start+span+delta+degrees)&&span>0&&degrees>=4){
    const n=48,k=t=>Math.abs(profile.curvature(start+span*t));let best=0,peak=0;
    for(let i=0;i<=n;i++){const m=k(i/n);if(m>peak){peak=m;best=i;}}
    // Refine actual geometric curvature rather than assuming midpoint: the
    // road can carry a nonzero incoming slope and curvature is metric.
    let a=Math.max(0,(best-1)/n),b=Math.min(1,(best+1)/n);
    for(let i=0;i<18;i++){
      const p=a+(b-a)/3,q=b-(b-a)/3;if(k(p)<k(q))a=p;else b=q;
    }
    const t=(a+b)*.5,refined=k(t);
    if(refined>peak){peak=refined;best=t*n;}
    if(Number.isFinite(peak)&&peak>=.0005)result={delta,degrees,peak,apex:start+span*best/n};
  }
  if(cache.size>=32)cache.delete(cache.keys().next().value);
  cache.set(section.index,result);return result;
}
function touringHint(profile,s,out,direction,maxLook){
  let probe=s.z+direction*.0001;
  const metres=(a,b)=>a===b?0:profile.arcLengthBetween(a,b);
  // Small directional epsilon selects the next section at a shared endpoint,
  // so an already exited bend cannot linger or swallow the opposite bend.
  for(let i=0;i<36;i++){
    const section=profile.sectionAt(probe);
    if(!section||!Number.isFinite(section.start+section.span)||section.span<=0)break;
    const entry=direction>0?section.start:section.start+section.span,exit=direction>0?section.start+section.span:section.start;
    const before=(entry-s.z)*direction>0,inside=!before&&(exit-s.z)*direction>0;
    const distance=before?metres(s.z,entry):0;
    if(!Number.isFinite(distance)||distance>maxLook+1e-5)break;
    const bend=sectionCurve(profile,section);
    if(bend&&(before||inside)){
      const apexPassed=(bend.apex-s.z)*direction<=0;
      Object.assign(out,{visible:true,side:Math.sign(bend.delta)*(-direction)>0?'right':'left',distance,
        apex:apexPassed?0:metres(s.z,bend.apex),endDistance:metres(s.z,exit),inBend:inside,apexPassed,
        radius:1/bend.peak,advisoryKph:speedAdvice(s,bend.peak),entryStation:entry,apexStation:bend.apex,exitStation:exit,turnDegrees:bend.degrees});
      return out;
    }
    // No upcoming meaningful section within the selected horizon. A long
    // straight should never announce its unchanged tangent as a turn.
    if((exit-s.z)*direction>maxLook||metres(s.z,exit)>maxLook+1e-5)break;
    const next=exit+direction*.0001;if((next-probe)*direction<=0)break;probe=next;
  }
  return out;
}

export function upcomingBend(profile,s,out={},lookAhead=0){
  const previous=out.direction;clearHint(out);
  if(!profile?.stationAtArcLength||!Number.isFinite(s?.z))return out;
  const direction=navigationDirection(profile,s,previous),touring=profile.version===3&&typeof profile.sectionAt==='function'&&typeof profile.arcLengthBetween==='function';
  out.direction=direction;
  const horizon=Number.isFinite(lookAhead)&&lookAhead>0?clamp(lookAhead,0,3000):touring?NAV_LOOK_AHEAD:clamp(42+Math.max(0,s.speed||0)*2.8,58,150);
  if(touring)return touringHint(profile,s,out,direction,horizon);
  // Preserve the legacy geometric fallback for non-V3 route profiles and
  // imported roads that do not expose the touring section table. Discover
  // entry in the horizon, then follow that one signed curve to its full peak.
  const step=6,threshold=profile.version>=2?.0028:.0038;
  let first=-1,side=0,peak=0,apex=0,station=s.z,entry=null,apexStation=null,exit=null,endDistance=null;
  for(let distance=0;distance<=horizon+1800;distance+=step){
    if(first<0&&distance>horizon)break;
    const k=profile.curvature(station),m=Math.abs(k),turnSign=Math.sign(k)*(-direction);
    if(first<0){if(m>=threshold){first=apex=distance;side=turnSign;peak=m;entry=apexStation=station;}}
    else if(turnSign!==side||m<.0022){exit=station;endDistance=distance;break;}
    else if(m>peak){peak=m;apex=distance;apexStation=station;}
    station=profile.stationAtArcLength(station,direction*step);
  }
  if(first<0)return out;
  Object.assign(out,{visible:true,side:side>0?'right':'left',distance:first,radius:1/peak,apex,advisoryKph:speedAdvice(s,peak),
    inBend:first===0,endDistance,entryStation:entry,apexStation,exitStation:exit});
  return out;
}

// One visual-only severity rule shared by the HUD and physical trip display.
// Entrance distance drives warning before the curve; inside it the bend is
// immediate. Legacy callers supplying only apex remain supported.
export function turnWarningLevel(speedKmh,bend){
  const near=Number.isFinite(bend?.distance)?bend.distance:bend?.apex;
  if(!bend?.visible||!Number.isFinite(speedKmh+bend.advisoryKph+near))return 'normal';
  const excess=speedKmh-bend.advisoryKph;
  return (excess>30&&near<145)||(excess>15&&near<70)||(excess>5&&near<35)?'red':excess>5&&near<120?'amber':'normal';
}
