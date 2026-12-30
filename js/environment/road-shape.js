// RoadProfile is a pure seeded longitudinal spline and analytic metric surface.
// z remains the existing longitudinal world coordinate; arcLengthBetween()
// measures actual centreline metres without destabilising the car solver.
import {DEFAULT_SEED,normalizeSeed,seedFromSearch,cellRandom,clamp,saturate,smoother,mix,spline} from './world-seed.js';
const legacyCurve=z=>17*(Math.cos(.031*z)-1)+9*(Math.sin(.049*z+.58)-Math.sin(.58))+6*(Math.cos(.063*z+1.92)-Math.cos(1.92));

// Both tyre tracks of each lane wander together. Measure across the road
// normal so contact and mesh coordinates agree even through the hairpins.
export function trackOffset(q,z){
  const lane=q<0?-1:1;
  return .108*Math.sin(z*.43+lane*.76)+.041*Math.sin(z*1.27-lane*1.14);
}
export function packedSnow(q,z){
  return rut(q-trackOffset(q,z))*saturate(Math.abs(q)*3);
}
export function rut(q) {
  const d=(Math.abs(Math.abs(q)-1.96)-.76)/.38;
  return Math.abs(d)<2.8?Math.exp(-d*d):0;
}

const REGION=420, TRANSITION=160;
const BIOMES=Object.freeze([
  Object.freeze({name:'forest',density:1,roughness:1}),
  Object.freeze({name:'sparse',density:.46,roughness:.78}),
  Object.freeze({name:'field',density:.055,roughness:.48}),
  Object.freeze({name:'village',density:.19,roughness:.56})
]);
function biomeIndex(seed,sector){
  const u=cellRandom(seed,sector,0x1b);
  return u<.48?0:u<.68?1:u<.86?2:3;
}
// Opt-in route v2 uses bounded C2 sections: a compact bump (zero height,
// tangent and curvature at both ends) leaves long approach/recovery straights.
// Independent seeded motifs preserve reproducibility across streaming order.
const SECTION_LENGTH=740;
// The broad and S bends alternate with a straight or gentler sweep.
// Block boundaries cannot concatenate two long straights or two S bends;
// every new negative-z trip reaches a strong section after its approach.
const MOTIFS=[
  ['straight','arc','sweep','ess'],['straight','ess','sweep','arc'],
  ['sweep','arc','straight','ess'],['sweep','ess','straight','arc']
];
function sectionedRoute(seed){
  let cached;
  function sectionAt(z){
    const index=Math.floor(z/SECTION_LENGTH);
    if(cached?.index===index)return cached;
    const block=Math.floor(index/4),order=((index%4)+4)%4;
    const kind=MOTIFS[Math.floor(cellRandom(seed,block,0x81)*4)][order];
    const r=stream=>cellRandom(seed,index,stream);
    const span=450+100*r(0x82),start=index*SECTION_LENGTH+(SECTION_LENGTH-span)*(.42+.16*r(0x83));
    const sign=r(0x84)>.5?1:-1;
    const amplitude=kind==='arc'?30+14*r(0x85):kind==='ess'?9+4*r(0x85):kind==='sweep'?17+7*r(0x85):0;
    const turnout=index*SECTION_LENGTH+235+270*r(0x86);
    cached=Object.freeze({index,kind,start,span,sign,amplitude,turnout:kind==='straight'?turnout:null});
    return cached;
  }
  function bump(t){if(t<=0||t>=1)return 0;return 64*(t*(1-t))**3;}
  function raw(z){
    const s=sectionAt(z),t=(z-s.start)/s.span;
    const motif=s.kind==='ess'?bump(t*2)-bump(t*2-1):bump(t);
    return 7*spline(seed,z,1100,0x87)+s.sign*s.amplitude*motif;
  }
  const origin=raw(0);
  function widthBoost(z){
    const s=sectionAt(z);
    return s.turnout===null?0:1.55*smoother((45-Math.abs(z-s.turnout))/23);
  }
  return {sectionAt,curve:z=>raw(z)-origin,widthBoost};
}
// V3 integrates smooth heading changes instead of moving a road sideways in
// a compact bump. A tangent has a genuine non-zero heading, followed by one
// uninterrupted sweep to the opposite tangent. Each symmetric block has
// zero net lateral displacement, zero slope and curvature at its boundary.
// This permits O(1) random access far from origin, including restored trips.
const V3_BLOCK=2400;
function touringRoute(seed){
  let cached;
  const smoothIntegral=t=>t**4*(2.5+t*(-3+t));
  function blockAt(z){
    const block=Math.floor(z/V3_BLOCK);
    if(cached?.block===block)return cached;
    const r=stream=>cellRandom(seed,block,stream);
    const rare=r(0x91)<.2,sign=r(0x92)<.5?-1:1;
    const a=sign*(rare?.59+.10*r(0x93):.43+.13*r(0x93));
    const margin=220+75*r(0x94),outer=rare?260+45*r(0x95):310+75*r(0x95);
    const middle=rare?460+65*r(0x96):530+100*r(0x96);
    const tangent=(V3_BLOCK-2*(margin+outer)-middle)/2;
    const parts=[];
    let x=0,start=block*V3_BLOCK;
    const turnoutIndex=r(0x97)<.5?2:4,sideIndex=turnoutIndex===2?4:2;
    const add=(kind,span,from,to)=>{
      const index=parts.length,turnout=index===turnoutIndex?start+span*.5:null;
      const sideRoad=index===sideIndex&&r(0x98)<.64?Object.freeze({z:start+span*.5,side:r(0x99)<.5?-1:1}):null;
      parts.push(Object.freeze({index:block*7+index,kind,start,span,sign:Math.sign(to-from)||sign,amplitude:Math.abs(to-from),turnout,sideRoad,x,from,to}));
      x+=span*(from+to)*.5;start+=span;
    };
    add('straight',margin,0,0);add('sweep',outer,0,a);
    add('straight',tangent,a,a);add('arc',middle,a,-a);
    add('straight',tangent,-a,-a);add('sweep',outer,-a,0);
    add('straight',margin,0,0);
    return cached={block,parts};
  }
  function sectionAt(z){
    const {parts}=blockAt(z);
    return parts.find(s=>z<s.start+s.span)??parts[6];
  }
  function curve(z){
    const s=sectionAt(z),t=clamp((z-s.start)/s.span,0,1);
    return s.x+s.span*(s.from*t+(s.to-s.from)*smoothIntegral(t));
  }
  function widthBoost(z){
    const s=sectionAt(z);
    return s.turnout===null?0:1.55*smoother((45-Math.abs(z-s.turnout))/23);
  }
  return {sectionAt,curve,widthBoost};
}
export function createRoadProfile(value=DEFAULT_SEED,{version=1,startGrid=false}={}){
  const seed=normalizeSeed(value),defaultRoute=seed===DEFAULT_SEED;
  const route=version===3?touringRoute(seed):version===2?sectionedRoute(seed):null;version=route?version:1;
  const touring=version===3;
  // Preserve the validated default launch/reference area and a tangent-matched
  // C2 transition into new deterministic geography. Other seeds start
  // differently after the brief safe initial road.
  const blend=z=>smoother((Math.abs(z)-(defaultRoute?230:12))/(defaultRoute?240:108));
  const raw=z=>35*spline(seed,z,155,0x21)+19*spline(seed,z,56,0x22)+8*spline(seed,z,290,0x23);
  const xStart=raw(0),macro=z=>raw(z)-xStart;
  function curve(z){
    if(route)return route.curve(z);
    const t=blend(z);return t===0?legacyCurve(z):t===1?macro(z):mix(legacyCurve(z),macro(z),t);
  }
  // Existing one-metre derivative and lateral metric remain shared with the
  // tyres, road ribbons, foliage, lights and sparse landmarks.
  const roadSlope=z=>curve(z+.5)-curve(z-.5);
  const curvature=z=>(curve(z+.5)-2*curve(z)+curve(z-.5))*4/Math.hypot(1,roadSlope(z))**3;
  // The optional arcade grid extends the flat start straight to the
  // preceding streetlight. Both suspension and visible road use this grade.
  const geographyBlend=z=>route?smoother((Math.abs(z)-(startGrid&&z>0?66:0))/110):blend(z);
  // Start every new route in a continuous dark woodland. The independently
  // seeded clearing/village can emerge naturally beyond the first bend.
  const biomeBlend=z=>route?smoother((Math.abs(z)-300)/180):blend(z);
  const touringHeight=z=>4.1*spline(seed,z,330,0x24)+3.6*spline(seed,z,810,0x25);
  const heightOrigin=touring?touringHeight(0):0;
  const heightAt=(z,t)=>t===0?0:t*(touring?touringHeight(z)-heightOrigin:3.25*spline(seed,z,206,0x24)+2.5*spline(seed,z,520,0x25));
  const elevation=z=>heightAt(z,geographyBlend(z));
  const widthAt=(z,t)=>t===0?4:4+(touring?.19*t:0)+.22*t*spline(seed,z,178,0x26)+(route?.widthBoost(z)??0);
  const roadHalfWidth=z=>widthAt(z,geographyBlend(z));
  const roadBank=z=>{const t=geographyBlend(z);return t===0?0:t*clamp(curvature(z)*(touring?6.0:route?3.8:1.30),-.038,.038);};
  function biomeAt(z,out={}){
    const sector=Math.floor(z/REGION),phase=z-sector*REGION;
    const a=BIOMES[biomeIndex(seed,sector-1)],b=BIOMES[biomeIndex(seed,sector)];
    const f=smoother(phase/TRANSITION),start=biomeBlend(z);
    out.name=start<.50?'forest':(f<.50?a:b).name;
    out.density=mix(1,mix(a.density,b.density,f),start);
    out.roughness=mix(1,mix(a.roughness,b.roughness,f),start);
    out.transition=start*f;return out;
  }
  function profileAt(z,out={}){
    const t=geographyBlend(z);
    out.z=z;out.elevation=heightAt(z,t);
    out.halfWidth=widthAt(z,t);
    out.bank=t===0?0:t*clamp(curvature(z)*(touring?6.0:route?3.8:1.30),-.038,.038);
    const bt=biomeBlend(z);if(bt===0){out.terrainRoughness=1;return out;}
    const sector=Math.floor(z/REGION),f=smoother((z-sector*REGION)/TRANSITION);
    out.terrainRoughness=mix(1,mix(BIOMES[biomeIndex(seed,sector-1)].roughness,BIOMES[biomeIndex(seed,sector)].roughness,f),bt);
    return out;
  }
  const last={z:NaN};
  function roadHeight(q,z,at=null){
    // Optional identical row sample saves dozens of spline evaluations when
    // building a ribbon. Physics uses the same analytic function with no mesh.
    if(!at||at.z!==z)at=last.z===z?last:profileAt(z,last);
    const edge=Math.abs(q)-at.halfWidth,side=q<0?-1:1;
    const base=at.elevation-.011+q*at.bank;
    if(edge<=0){
      const pack=packedSnow(q,z);
      const undulation=.0045*Math.sin(z*.94+q*.85)+.0028*Math.sin(z*1.89-q*1.17);
      const depth=.025+.006*Math.sin(z*.63+side)+(touring?.004*spline(seed,z,136,0x9a):0);
      return base+(undulation*(1-.58*pack)-depth*pack)*saturate(-edge*2);
    }
    const a=saturate(edge/6.7);
    const ridge=Math.max(0,Math.sin(Math.PI*(a**.77)))**1.36;
    const wind=.24+.055*Math.sin(z*.27+side*1.72)+.036*Math.cos(z*.61-side*2.7+a*2.1)+.28*saturate((edge-2.6)/1.9)+(touring?.12*spline(seed,z,205,side<0?0x9b:0x9c):0);
    const forest=saturate((edge-5)/10);
    // Crossfall is blended out progressively on the shoulders, avoiding
    // impossible long slopes underneath the woods/open fields.
    const shoulderBank=q*at.bank*(1-smoother(edge/7));
    return at.elevation-.011+shoulderBank+ridge*wind+forest*(.16+.15*Math.sin(z*.081+q*.17)+.08*Math.sin(z*.31-q*.27))*at.terrainRoughness;
  }
  const metreScale=z=>Math.hypot(1,roadSlope(z),elevation(z+.5)-elevation(z-.5));
  function arcLengthBetween(a,b){
    if(!Number.isFinite(a)||!Number.isFinite(b))return NaN;
    const span=Math.abs(b-a);if(span===0)return 0;
    const n=Math.max(2,Math.min(200000,Math.ceil(span/4)*2)),step=span/n,first=Math.min(a,b);
    let sum=0;
    for(let i=0;i<=n;i++)sum+=metreScale(first+i*step)*(i===0||i===n?1:i%2?4:2);
    return sum*step/3;
  }
  // Signed metres along the actual centreline, retaining z as the physical
  // solver coordinate. The metric >=1 gives a strict bracket for inversion.
  // Navigation calls this at a low rate; no inverse is used in tyre substeps.
  function stationAtArcLength(z,metres){
    if(!Number.isFinite(z)||!Number.isFinite(metres)||Math.abs(metres)>1e6)return NaN;
    if(metres===0)return z;
    const sign=Math.sign(metres),target=Math.abs(metres);let lo=0,hi=target,d=target/metreScale(z);
    for(let i=0;i<32;i++){
      const at=z+sign*d,err=arcLengthBetween(z,at)-target;
      if(Math.abs(err)<1e-5||hi-lo<1e-5)return at;
      if(err>0)hi=d;else lo=d;
      const step=d-err/metreScale(at);
      d=step>lo&&step<hi?step:(lo+hi)*.5;
    }
    return z+sign*d;
  }
  function describe(z,out={}){
    profileAt(z,out);biomeAt(z,out.biome??={});
    const k=curvature(z),grade=elevation(z+.5)-elevation(z-.5);
    out.curvature=k;out.grade=grade;out.radius=Math.abs(k)>1e-8?1/Math.abs(k):Infinity;
    out.advisoryKph=clamp(3.6*Math.sqrt(1.85/Math.max(.00002,Math.abs(k))),18,95);
    out.kind=Math.abs(grade)>.014?(grade<0?'uphill':'downhill'):Math.abs(k)>(route ? .0015 : .006)?(k<0?'left':'right'):'straight';
    return out;
  }
  return Object.freeze({seed,version,sectionAt:route?.sectionAt,curve,roadSlope,roadHeight,roadHalfWidth,elevation,roadBank,curvature,profileAt,biomeAt,arcLengthBetween,stationAtArcLength,describe});
}
export const worldSeed=seedFromSearch();
export const roadProfile=createRoadProfile(worldSeed);
export const {curve,roadSlope,roadHeight,roadHalfWidth,elevation,roadBank,biomeAt,profileAt:sampleRoadProfile}=roadProfile;
