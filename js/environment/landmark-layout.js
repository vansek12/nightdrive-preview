// At most one rare roadside scene per independently seeded 340 m sector,
// with a jittered station; the terrain/biome chooses realistic candidates.
// These are off-carriageway landmarks, not a race, hazard or scripted event.
import {cellRandom} from './world-seed.js';
import {roadProfile} from './road-shape.js';
const SECTOR_CELLS=17;
export function landmarkAtCell(cell,length=20,profile=roadProfile){
  const sector=Math.floor(cell/SECTOR_CELLS),seed=profile.seed;
  let event=sector*SECTOR_CELLS+2+Math.floor(cellRandom(seed,sector,0x71)*(SECTOR_CELLS-4));
  let turnout=null;
  if(profile.version>=2){
    // Each 340 m sector still holds at most one object. If a widened rest
    // area falls here, reserve the sector for its roadside sign and bench.
    const first=(sector*SECTOR_CELLS-.5)*length,last=first+SECTOR_CELLS*length;
    if(profile.version>=3){
      // V3 section intervals tile the route; walk boundaries only.
      for(let z=first;z<last;){
        const s=profile.sectionAt(z),t=s.turnout;
        if(t!=null&&t>=first&&t<last){turnout=t;event=Math.round(t/length);break;}
        z=Math.max(z+.001,s.start+s.span+.001);
      }
    }else for(const z of [first,last]){
      const t=profile.sectionAt(z).turnout;
      if(t!==null&&t>=first&&t<last){turnout=t;event=Math.round(t/length);break;}
    }
  }
  if(cell!==event)return null;
  const z=turnout??(cell*length+(cellRandom(seed,sector,0x72)-.5)*length*.43);
  if(profile.version<2&&Math.abs(z)<255)return null; // validated reference/start area remains untouched
  const biome=profile.biomeAt(z).name,prob=biome==='village'?.77:biome==='field'?.53:biome==='sparse'?.41:.25;
  if(turnout===null&&cellRandom(seed,sector,0x73)>prob)return null;
  const u=cellRandom(seed,sector,0x74);let side=cellRandom(seed,sector,0x75)>.5?1:-1;
  if(profile.version>=3){const access=profile.sectionAt(z).sideRoad;if(access&&Math.abs(z-access.z)<45)side=-access.side;}
  let kind=biome==='village'?(u>.58?'shelter':'house'):biome==='field'?(u>.40?'rail':'culvert'):biome==='sparse'?(u>.64?'house':u>.30?'shelter':'rail'):(u>.75?'shelter':'culvert');
  if(profile.version>=2){
    if(turnout!==null)kind='layby';
    else if(biome==='village'&&u<.27)kind='service';
    else if((biome==='forest'||biome==='sparse')&&u<.34)kind='fallen';
    else if((biome==='forest'||biome==='sparse')&&u<.55)kind='birches';
  }
  const offsets={house:10.2,shelter:5.4,rail:2.9,culvert:2.9,layby:2.55,service:11,fallen:5.0,birches:8.0};
  const q=side*(profile.roadHalfWidth(z)+offsets[kind]);
  const x=profile.curve(z)+q*Math.hypot(1,profile.roadSlope(z));
  const radius={house:4.9,shelter:3.3,culvert:3.0,rail:2.2,layby:3.2,service:7.5,fallen:4.5,birches:5.5}[kind];
  return {cell,kind,biome,side,z,q,x,radius,y:profile.roadHeight(q,z),heading:Math.atan(profile.roadSlope(z))};
}
// A rare visual-only access spur runs roughly perpendicular to the main
// tangent, not sideways in global X. Coordinates use the shared road q.
// This also defines the deterministic vegetation clearing, without new physics.
export function sideAccessAtStation(z,profile=roadProfile,reach=24){
  if(profile.version<3)return null;
  const access=profile.sectionAt(z).sideRoad;
  if(!access||Math.abs(z-access.z)>reach)return null;
  const pole=Math.round(access.z/60)*60,offset=access.z-pole;
  const mouth=access.side<0&&Math.abs(offset)<5.5?pole+(offset<0?-5.5:5.5):access.z;
  const slope=profile.roadSlope(mouth),scale=Math.hypot(1,slope);
  return {z:mouth,station:access.z,side:access.side,slope,scale};
}
const sat=x=>Math.min(1,Math.max(0,x)),smooth=x=>{x=sat(x);return x*x*(3-2*x);};
export function sideAccessCoverage(q,z,halfWidth,access){
  if(!access)return 0;
  const d=q*access.side-halfWidth;
  if(d<0||d>23)return 0;
  const across=(z-access.z+access.slope*access.side*d/access.scale)*access.scale;
  const half=2.65+1.55*(1-smooth(d/5));
  return smooth((half-Math.abs(across))/.75)*smooth(d/.30)*(1-smooth((d-18)/5));
}
export function sideAccessRuts(q,z,halfWidth,access){
  const body=sideAccessCoverage(q,z,halfWidth,access);if(!body)return 0;
  const d=q*access.side-halfWidth,across=(z-access.z+access.slope*access.side*d/access.scale)*access.scale;
  return body*Math.exp(-(((Math.abs(across)-.91)/.34)**2));
}
export function landmarkNeighbors(cell,length,profile=roadProfile){
  const found=[landmarkAtCell(cell-1,length,profile),landmarkAtCell(cell,length,profile),landmarkAtCell(cell+1,length,profile)].filter(Boolean);
  const access=sideAccessAtStation(cell*length,profile,24+length/2);
  if(access)for(const d of [4,10,16,21]){
    const z=access.z-access.slope*access.side*d/access.scale,q=access.side*(profile.roadHalfWidth(z)+d);
    found.push({kind:'side-access-clearance',x:profile.curve(z)+q*Math.hypot(1,profile.roadSlope(z)),z,q,side:access.side,radius:d===4?4.6:3.8});
  }
  return found;
}

// V3 only: sparse bend furniture, independently seeded from rare buildings.
// Signed curvature gives the safe outer shoulder; neither posts nor rail
// segments enter the lane or block the widened rest area.
export function bendFurnitureAtCell(cell,length=20,profile=roadProfile){
  if(profile.version<3)return [];
  const z=cell*length,k=profile.curvature(z),side=-Math.sign(k);
  if(!side||Math.abs(k)<.0026)return [];
  const section=profile.sectionAt(z);
  if(section.turnout!=null&&Math.abs(z-section.turnout)<55)return [];
  if(section.sideRoad&&Math.abs(z-section.sideRoad.z)<45)return [];
  const make=(station,offset)=>{
    const q=side*(profile.roadHalfWidth(station)+offset);
    return {z:station,q,x:profile.curve(station)+q*Math.hypot(1,profile.roadSlope(station)),y:profile.roadHeight(q,station),heading:Math.atan(profile.roadSlope(station)),side};
  };
  const records=[];
  if(landmarkNeighbors(cell,length,profile).some(v=>v.side===side&&Math.abs(v.z-z)<18&&['rail','culvert','fallen','layby'].includes(v.kind)))return records;
  // Repeated boards every 40 m on genuinely significant bends, independent
  // of stream order; two faces guide travel in either direction.
  if(((cell%2)+2)%2===0&&Math.abs(k)>.0030)records.push({...make(z,1.35),kind:'chevron'});
  const run=Math.floor(cell/9);
  if(Math.abs(k)>.00325&&cellRandom(profile.seed,run,0x781)>.30){
    // Four short, slope-conforming metal spans avoid a long chord slicing a
    // curved carriageway. Endpoints share stations exactly at cell seams.
    const start=z-length/2, step=length/4;
    for(let i=0;i<4;i++){
      const a=start+i*step,b=a+step;
      if(Math.sign(profile.curvature((a+b)/2))!==-side)continue;
      records.push({...make(a,1.90),end:make(b,1.90),kind:'guardrail'});
    }
  }
  return records;
}
