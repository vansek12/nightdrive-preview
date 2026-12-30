import * as T from 'three';
import {attribute,float,materialColor,mix,normalLocal,positionLocal,texture,smoothstep,vec3,uniform} from 'three/tsl';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {dialTexture,createCockpitInstruments,createWipers} from './cockpit.js';
import {e60SignalBindings,createCabinLamps} from './cabin-lights.js';
import {bindCabinWindows} from './cabin-controls.js';
import {wheelFrame} from './arms-motion.js';
import {bindShiftPaddles} from './paddles.js';
import {loadDriverArms} from './arms-rig.js';
import {createDriverBody} from './driver-body.js';
import {deferredDriverArms} from './startup-assets.js';
import {createHeadlightRig} from '../graphics/headlights.js';
import {createCabinSurfaceKit,createCabinWindowReturn,reconcileCabinNormals} from '../graphics/cabin-materials.js';

export function createAirFreshener(m2=false) {
  const pivot = new T.Group();
  const mat = new T.MeshStandardMaterial({
    color: 0x0b0b0c,
    roughness: 0.92,
    metalness: 0.0,
    side: T.DoubleSide,
  });

  // 43 mm thread, 70 mm high printed spruce. The physical mirror mount
  // is unchanged; the compact cutout no longer crosses the resting wipers.
  const thread=.043,cord=new T.Mesh(new T.CylinderGeometry(.00065,.00065,thread,5),mat);
  cord.position.y=-thread/2;pivot.add(cord);
  const half=[[0,0],[.007,-.010],[.0042,-.009],[.0114,-.019],[.007,-.018],
    [.0153,-.029],[.0094,-.028],[.019,-.041],[.012,-.039],[.0218,-.052],
    [.014,-.050],[.0225,-.060],[.004,-.060],[.004,-.070]];
  const shape=new T.Shape();
  half.forEach(([x,y],i)=>i?shape.lineTo(x,y):shape.moveTo(x,y));
  for(let i=half.length-1;i>0;i--)shape.lineTo(-half[i][0],half[i][1]);
  shape.closePath();
  const tree=new T.Mesh(new T.ShapeGeometry(shape),mat);
  tree.position.y=-thread;
  pivot.add(tree);

  if(m2)pivot.position.set(-.003,1.184,-.189);
  else pivot.position.set(0.001, 1.083, -0.389);
  return pivot;
}

function collectSteeringPivot(model, body) {
  const regex = /steer|swheel|volan/i;
  const exclude = /column|shaft|box|rack|link/i;

  const groups = [];
  model.traverse(o => {
    if (regex.test(o.name) && !exclude.test(o.name)) {
      groups.push(o);
    }
  });

  if (groups.length === 0) {
    console.warn('[NightDrive] Руль не найден отдельным мешем/группой в GLB.');
    return {pivot:null,frame:wheelFrame(body,null,new T.Vector3(-.4004,.775,-.442))};
  }

  console.log('[NightDrive] Найдены объекты руля:', groups.map(g => g.name));

  const topNodes = groups.filter(node => {
    let p = node.parent;
    while (p) {
      if (groups.includes(p)) return false;
      p = p.parent;
    }
    return true;
  });

  model.updateMatrixWorld(true);
  const totalBox = new T.Box3();
  for (const n of topNodes) totalBox.expandByObject(n);
  if (totalBox.isEmpty()) {
    return {pivot:null,frame:wheelFrame(body,null,new T.Vector3(-.4004,.775,-.442))};
  }

  const worldCenter = totalBox.getCenter(new T.Vector3());
  const localCenter = body.worldToLocal(worldCenter.clone());

  if (localCenter.y < 0.45 || localCenter.y > 1.25 || Math.abs(localCenter.x) > 0.85) {
    console.warn('[NightDrive] Центр найденного руля вне салона:', localCenter);
    return {pivot:null,frame:wheelFrame(body,null,new T.Vector3(-.4004,.775,-.442))};
  }

  let leather;
  model.traverse(o=>{if(o.isMesh&&/cockpit_steering_wheel_bump_leather/i.test(o.name))leather=o;});
  const frame=wheelFrame(body,leather,localCenter);
  // Rotate around the real obod center/axis rather than the steering column AABB.
  body.updateMatrixWorld(true);
  const pivot = new T.Group();
  pivot.position.copy(frame.center);
  body.add(pivot);
  pivot.updateMatrixWorld(true);

  for (const n of topNodes) {
    pivot.attach(n);
  }
  return {pivot,frame};
}

async function loadDrivingHands(body,frame,loader) {
  const rig=await loadDriverArms(body,frame,loader);
  if(rig&&typeof window!=='undefined')window.nightDriveArms=rig;
  return rig;
}

function collectWheelPivots(model, body) {
  const wheelRegex = /^bmw_m5_09_wheel_wheel_tire_(?:00\d)?$/;
  const wheelGroups = [];
  const calipers = {FL: [], FR: [], RL: [], RR: []};
  const rotors = {FL: [], FR: [], RL: [], RR: []};

  model.traverse(o => {
    const n = o.name;
    if (!n) return;
    if (wheelRegex.test(n)) {
      wheelGroups.push(o);
      return;
    }
    const calMatch = /^bmw_m5_09_caliper(lf|rf|lr|rr)_lod0_caliper(?:LF|RF|LR|RR)_caliper_$/.exec(n);
    if (calMatch) {
      const key = {lf: 'FL', rf: 'FR', lr: 'RL', rr: 'RR'}[calMatch[1]];
      calipers[key].push(o);
      return;
    }
    const rotMatch = /^bmw_m5_09_rotor(lf|rf|lr|rr)_lod0_rotor(?:LF|RF|LR|RR)_(?:hub|rotor)_$/.exec(n);
    if (rotMatch) {
      const key = {lf: 'FL', rf: 'FR', lr: 'RL', rr: 'RR'}[rotMatch[1]];
      rotors[key].push(o);
    }
  });

  if (wheelGroups.length !== 4) {
    console.warn('[NightDrive] Ожидалось 4 группы колёс, найдено:', wheelGroups.length, wheelGroups.map(w => w.name));
  }

  model.updateMatrixWorld(true);
  body.updateMatrixWorld(true);

  const cornerMap = {FL: 0, FR: 1, RL: 2, RR: 3};
  const result = [null, null, null, null];

  for (const wg of wheelGroups) {
    const box = new T.Box3().setFromObject(wg);
    if (box.isEmpty()) continue;
    const worldCenter = box.getCenter(new T.Vector3());
    const localCenter = body.worldToLocal(worldCenter.clone());

    const key = (localCenter.x < 0 ? 'L' : 'R');
    const fb = (localCenter.z < 0 ? 'F' : 'R');
    const corner = fb + key; // FL, FR, RL, RR
    const idx = cornerMap[corner];

    const steerPivot = new T.Group();
    steerPivot.name = `wheel_steer_${corner}`;
    steerPivot.position.copy(localCenter);
    body.add(steerPivot);
    steerPivot.updateMatrixWorld(true);

    const spinPivot = new T.Group();
    spinPivot.name = `wheel_spin_${corner}`;
    steerPivot.add(spinPivot);
    spinPivot.updateMatrixWorld(true);

    spinPivot.attach(wg);
    for (const r of rotors[corner]) spinPivot.attach(r);
    for (const c of calipers[corner]) steerPivot.attach(c);

    result[idx] = {
      name: corner,
      steerPivot,
      spinPivot,
      baseY: localCenter.y,
      spinAngle: 0,
    };
    console.log(`[NightDrive] Колесо ${corner} привязано:`, wg.name, localCenter.toArray().map(v => +v.toFixed(3)));
  }

  return result;
}

// Illuminate the actual center-stack button glyphs already authored in the E60 atlas.
// The split only assigns a different material to triangles on the original
// controls. It adds no screen-space labels, fake console, or new geometry.
export function illuminateCenterControls(mesh) {
  const geo=mesh.geometry,mat=mesh.material;
  const pos=geo?.getAttribute('position'),uv=geo?.getAttribute('uv');
  if(!pos||!uv||!mat?.map||Array.isArray(mat))return 0;
  const index=geo.index,count=index?.count??pos.count,off=[],on=[];
  for(let k=0;k+2<count;k+=3){
    const a=index?index.getX(k):k,b=index?index.getX(k+1):k+1,c=index?index.getX(k+2):k+2;
    const x=(pos.getX(a)+pos.getX(b)+pos.getX(c))/3,y=(pos.getY(a)+pos.getY(b)+pos.getY(c))/3,z=(pos.getZ(a)+pos.getZ(b)+pos.getZ(c))/3;
    const u=(uv.getX(a)+uv.getX(b)+uv.getX(c))/3,v=(uv.getY(a)+uv.getY(b)+uv.getY(c))/3;
    const legend=mat.transparent ? (v>.19&&v<.63&&u<.55)||(v>.84&&y>.62)||(v>.43&&v<.58&&u>.56&&u<.84)
      : u>.005&&u<.525&&v>.19&&v<.55;
    const label=Math.abs(x)<.29&&y>.4&&y<.85&&z>-.88&&z<-.50&&legend;
    (label?on:off).push(a,b,c);
  }
  if(!on.length||!off.length)return 0;
  const split=geo.clone();split.setIndex([...off,...on]);split.clearGroups();split.addGroup(0,off.length,0);split.addGroup(off.length,on.length,1);
  const amber=mat.clone();amber.name='Cabin / original control glyphs';
  amber.emissive=new T.Color(0xffa87c);
  amber.emissiveMap=mat.map;
  // Filtered white lettering carries fractional coverage. Suppress the
  // black backing of the printed inserts, even on opaque alpha islands.
  if(amber.isNodeMaterial){
    const ink=texture(mat.map).r;
    const marks=ink.mul(smoothstep(.005,.06,ink));
    const dim=uniform(1);amber.controlDimmerNode=dim;
    amber.emissiveNode=vec3(3.65,1.30,.48).mul(marks).mul(dim);
  }
  amber.userData.controlLegend=true;
  mesh.geometry=split;mesh.material=[mat,amber];return on.length/3;
}

// The white patches on this plastic atlas double as unpainted mask data.
// Only the two gauge-surround rings sample its pure-white swatch. Mark the
// existing vertices once in part space: no new draw call, extra draw mesh,
// recolouring of legends, or per-fragment distance-to-hub calculation.
function finishInstrumentBezels(mesh){
  const pos=mesh.geometry?.attributes.position,mat=mesh.material;
  if(!pos||!mat?.isMeshStandardNodeMaterial)return;
  const mask=new Float32Array(pos.count);let active=0;
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i);
    if(x<-.553||x>-.239||y<.726||y>.867||z<-.778||z>-.730)continue;
    const r=Math.min(Math.hypot(x+.472,y-.797),Math.hypot(x+.3221,y-.797));
    if(r>.040&&r<.067){mask[i]=1;active++;}
  }
  if(!active)return;
  const g=mesh.geometry.clone();
  g.setAttribute('dialBezel',new T.BufferAttribute(mask,1));
  const result=mat.clone();
  const bead=attribute('dialBezel','float').mul(smoothstep(.40,.85,materialColor.r));
  // Blackened satin ABS, not a self-lit white ring. Keep a little
  // reflected edge under the gauge cover, never dim the orange ticks.
  result.colorNode=mat.colorNode.mul(mix(float(1),float(.095),bead));
  mesh.geometry=g;mesh.material=result;
}

// The original silver E60 paint is still on the outer mirror cap. The
// aft-facing return around the glass is dark polymer, which must not use
// the same 53% linear, nearly polished silver as the hood and body.
function finishMirrorShell(mesh,scene){
  const orig=mesh.material;
  if(!orig?.isMeshStandardMaterial)return;
  const shell=new T.MeshStandardNodeMaterial();
  T.MeshStandardMaterial.prototype.copy.call(shell,orig);
  const bezel=smoothstep(-.654,-.602,positionLocal.z).mul(smoothstep(-.32,.42,normalLocal.z));
  shell.colorNode=mix(materialColor.rgb,vec3(.014,.015,.016),bezel);
  shell.metalnessNode=mix(float(orig.metalness),float(0),bezel);
  shell.roughnessNode=mix(float(Math.max(.23,orig.roughness)),float(.71),bezel);
  if(scene.environment){shell.envMap=scene.environment;shell.envMapIntensity=scene.environmentIntensity*.68;}
  mesh.material=shell;
}

// Offline, hemisphere-weighted local occlusion from this car's original opaque
// triangles (separate rotating wheel); no per-frame rays, no extra sampler.
// Reproduce from assets with tools/bake-e60-contact.py. Keys and a position
// signature guard against applying it to a new export with reordered vertices.
/* BEGIN E60 CONTACT BAKE */
const e60ContactBake={"bmw_m5_09_cockpit_interior_bump_leather__bump_leather_0":[1502,2051164963,"eHIkuIZUVpdGR2ZiZoImIv8DZjYmJiViZWUlJf8DUlRlZKVVVUVUVVVUVUiHVVAAERYiJmlEWUMI/w4AAgIAAf8QAFUmYRVROTMhVHRVkiWDgXAiERES/wMAAQEAAAH/EQABARISIiUiaiYVABD/HAABE/8GAAIiAAATIoZaVVUzc1lyEQR3aP8FAAeIm6qlURd4kRIWZ3MzQ0MjJVdyKZR0lEVVUQATVDJxgSgyIACIMiAUCwgTEQAAEARGZTMkITk6csFBAAACIiESJP8EREWGaVlnjKyWppERAGETEhIRFEEBERD/BgABAf8cAAEAABD/AwAQ/wsAASERABARESP/AwABESQyESEkRlZTMzicqWZECREgAkDAQTAZaCIAAf8MABD/BAACYP8JAAEREf8EAAEQ/wQAMzRDqiAAABFVqqgzWIhFRBEUUiAANVIREBABABAAEAAAEAEhAAIQAgAABEt3NkQzIiAAAARQAhIwARyJd5YAARcnOCFFEwH/BAAQEhMjJRg3SWlHRpT/BABZNnSYIjNERARkd2EiIzViAAEjEQH/AxARABNFEjITIQIS/wMiMzEieLIkRkNSIkJFQhIREP8DAAEAABABAAAVZFMiExERABAQEv8DAAICEQSCMBEyIBVDMBAQABAAASOVxDJDN1MERERFVVAC/wMAAQABEAARAAAzAEQRRERIiWmKszIREBH/BiIjOJKZKXMiABFAETCHYWIiMoJkWEmTpiI5lohYe4VnZWZWVYh4g2IiIiEWZmdVtWZVVoV3EP8IAAM0/wNEZVREO7uZqJd4hVOFg5JywYlo"],"bmw_m5_09_cockpit_interior_cloth__cloth_0":[315,2566348002,"NDNAAAAKi4pzMzMwERAKiIq0ZmRCVFInmZZkRERAAAAJiInDMzMwEBAZfHl0ZGRiUlJGlpaXV1RJkAAJQCEQEAEAAxESJERDRVEWY2RhEBIUoAADIQEACIm2ZVRHdniIh3iYtEmXhmZlVUVVVTRCJlJiERIkQ/8DIxAAATIxIBh6pmu6lmRGl4d3dEERIiMQAAZpypZqqIRHd3iZZEA="],"bmw_m5_09_cockpit_interior_headliner__headliner_0":[1634,1427987398,"EQAAARD/AwD/BEQzM0REAAD/BEQzM0REAAD/BEQzM0RErczYuoyMu4qLrNy4uMvIyKi928y4iIcHyTAIEWAFEhX/AwADUAJAMJQRQQAAEAAAU/8HAA3QIP8KAAEAEAABAQADOEFDWqzNeIiLzL3/BAAwMBD/AwAwADAjAAP/BAADAxAJNAWQUKAgBAeTAQEREP8IAIQhYSWCQVEQADNEEgEEAgVVWlcgMCAxMaNBMiRVdzMjQkU1JBAABmERIxFhYXGRFxAAAiIwAAAEBAAAAxAAAEFACwGYU1EAEAAAERD/BwAxAAARAAH/BgAC/w8AAiD/AwAIkhI2YhEgUgAAQEts29rblQClAFYAMhEzQUACFAAAAQH/BQATEAEQAiAgA/8JAAFwQCIqFAYhE/8DACj/BAAyACBQEiIwBP8FADAREP8EAAEAAQCHEf8EAAEAARMjMQBEAUQgAAUAQP8EABAzEEBCFCJVpVVQQxAwMgYFEjNEMkZzUlM0ogABFQAAA2IzJDAAFZNYGxIBAAMhUyEhQVEiETFBMgAAMhUwEAESJTqR/wgAIP8EAIkhAAAQAAExAAACMAIlAAWTpGZhpczbvbD/AwAC/wMAAhD/AwABIP8DACeIqKq7poRABEhniKiqu6D/BwBCMAAQdFExAAABcSAkACIQAgAAIAAQBAATAgQGAmD/AwAJSRAGEAAAFARHa0RDNIg7ERAQAABl/wQAAhH/AwADZihhFf8EAAMhIP8EAEcQYP8DAAMkYCEAAAMg/wkABldqQzgzojABAABAAABBUVEVURUmYFD/BAAnhVH/BAASeFFQ/wMAASeBAf8EAAFxEP8EAAGGUP8EAAJoITIVVzFlQhKEEP8GABAiIiH/GQACASIiAf8GAAFIXFT/BQABIwAQ/wMAASP/BQASaEERAAACogAAEhWJzdyqgRE="],"bmw_m5_09_cockpit_interior_leather__leather_0":[4835,378138210,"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"],"bmw_m5_09_cockpit_interior_metal__metal_0":[2110,3988896438,"REWF3dD/AwABAAAQ/wQAAf8HAAEAMAAAEAAAMQAAERK7u1VVpYXJuren1rUREXZSh0VVZqzcaFh3qmVlzMqIVpaWVVWs3FhYzKxmhmAZAACKelVmaYqai4t4NTZxKHuLipqYEREAYAAAARISMyMiEhByMhIjQAEBBBQjEf8DABD/CQAgAABiAQAAZjQRI4QiAAAk/wNVVEQkAAABFFMAEyMzIjcAAQAQAAMiInZlVBM2NzU1NBEREiEBAAExIkJCREURETRBM0D/AwAgIgARIP8GAAc3/wN3dmdydmhXmoipmHWFqIWIrLW1ZVhVVoWFpViYkidleGiap3c3N/8Dd2JyIiMyIiMzEREhISIyEQESEREiJBQkUyZjYzITY2VVQzESNDMxIiIjIzNDAAERESIhEREiAAERARAREhAhFTdWNiIRARJERVV2ZmVoRnd5iKiXczAyI0VWhXkRFCMS/wQRE0RCIkb/A1VSJDRpZDMyERIiIyMxIxD/CAAwUP8DADASETMjVERGmXeBQgoKkGCmiGbEAiNSEBEiIAAREiISERIjMRERIREQAAEREQASERD/CAAREjKipBGZiMtVAFb/AyJ3eIgzMyOYmKm8vMuHmHeoEQtAAAACO5VkEAAQAAAzNgABC6CBUACcqpYRUr1BcJf/AwBCiBH/BAAaGnf/BgARARCRNXBgYyI4Yf8EzM3M3d3MzHQiKhkidElnlA0BhSgYGLoAEURXZVIxERIg/wQAARETNUMQIjUiIhKZRFR0REExQjRUMCMyEQABERExIQERNFQQIAAU/wsAAQEQ/w8AIhEiETNENBEUWYiZd1VESIiHaIqpmTFRJ2dmNREzISJTQYFrqreqeHWaqv8IAFckVEZsoP8DAAuXdWZYSHh3VSUiISM0RTZnERQjIkERFCERARZVIihlVVVHiIISERET/wQREv8DRGVWZmRDNEZEQjIjMzZnI2UhKGZmM0NDIRIiIkWIhmRD/wMzNEP/BTM8u5d3VmdKu4d3ZlZDIlU0/wMzEREiRBEAM0NmRDR1JVl6iUeWlEH/BQAREf8FABATEhEidTJBcv8EM1URNpkzRFUzIRIjdXeZaruHAER3d6mnEf8FAAgREAAB/wMA/wURIv8HERIUNVVVQzEjIiIREVVXVoy8RWFVQkFSAP8EARAAACMSExIRETNFREQjMpupmoZVVYaaqZtZWHhZ/w4A/wMiIRES/wgi/w4AupmoZVVYaaqZtZWFhZn/CyIRESI="],"bmw_m5_09_cockpit_interior_mottled__mottled_0":[276,2193956002,"I3lWhZpVWpNlmWMAAgA2BgZXMWiGWJh4lTkRAwKRkZZnigEZgAgAElAIhQAAgAmHNQAICGZXeIdxEWQjOEdopnUgCAAFCAaJiTxdSjc3tESFhlVgBTd5WFWlURQBEADM3cDA/wMAB3gZiFV1VntcyLrN28xpKbaJhzIABhAHVWdQATVRYAFDp3eI"],"bmw_m5_09_cockpit_interior_plastic__plastic_0":[15799,3171952517,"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"],"bmw_m5_09_cockpit_steering_wheel_bump_leather__bump_leather_0":[1778,621031248,"qqZmqqiI/wQAAzQ0FCL/AwIxAAESQRNUQBIUU0RCJWL/AwA0IAAAAf8MABD/AwABEzAARDEg/wYAEzQSIzUyEBACERAAEQH/AwAQAAAQAAABRDAQABMjQwEAAAETRDD/BgABETQzMyMzEP8DAAIAAAEjREMhAkMgQyD/CAACJRP/CAABEiAAA/8HACAAACRDUSAQ/wkAEQASImP/AwARM4kSODcxEP8FAAEy/wwAERD/AwAQ/wMAAQAAATRAABRoQgAAi3IQAAAzqahDAABmmZdlVDJ3VUQRI2IREjNFQyS5ucIiIkjc3WSEMy2GVkY0BBUQCZSbV2U2VmUkVCU0IzESIiESImIiUUARFFdpqoZVQzEDREYxRiAwEDN0QhEg/w0AAQATIAAJUf8DAAE3mZcgBHa4QyEiISIiyCJqvaUjPKIhESEiAkMzQjM0VXmTUREQBUm0EP8GAEFBYkERJDVEVlqq3dYTJWmAAAM4MyEQAAH/AwABAf8HACNSEAAAAf8HABAAABASRP8EAAH/DgASNEAAACQwAkMiADMyNDH/AwAQ/wUAAv8DABAUM/8IAAEzREQxAAAERmZqiqhQ/w4AAf8EABIhERAAI/8DM0QzEAEh/woAARAAADEAAAMQAAIQAAMQAAIQAAIAASL/AwACIf8EABEjEAABMhATMf8EABMx/wUAE/8DABAAATM0IQAAEjT/BQAg/wcAIRIzEDYiZWVVVTIkNCRUEkAhMkRThVd6sP8QAAH/BQACJP8IAAEh/wMANEMjECYCRBZVd6pVRJuYZzU0ZkRURFRUm5hERTVmVUc2AREzMv8DIv8DRFX/AyJERFVUI1ZkQiIohmZkQzIiFEd2d3N2ERMxEiM1IjIjNliHBCIiJERHIiM0RmZoJTZkQiIoiFNCMzMiiGYzVVUzhmM1VVMyiIU0IzMyETMRIjNWEUR3aHc3IiIkREd4hWMyIyIkAAEyM0S7zN3d3M3d3cy6RDMzMv8FAA=="],"bmw_m5_09_cockpit_steering_wheel_bump_plastic__bump_plastic_0":[642,4166560027,"EhMhIhL/AyIhERESEv8FAP8EAQABA0UzIhVYmZgiJCY7S1sREiAAEAABEBERIlRCIhIUp0IjU5WUk5KCMv8EEf8DAAESEQAQAhK9qsapbddnaHdomcZszLzM3dzGvNzcy9zd3MZsiYtszNzMy/8EzM28zcy8rJvLxiERM9ipvIgyRDaIa7OHUmRZeKyrh2ESIwAAEP8NAAEAEP8MAAH/AwABEP8GAP8HERADIBD/AxEXM0NmVVUmNDR3d1hVRmZEVWZmMzNEZnd3ZkQzM2ZmVGRmZHWFdnH/CREA/woRIv8DEv8FEQD/BBEA/wUREhEVEgMFEhIREAAQ/wwAEREAAAH/BhE="],"bmw_m5_09_cockpit_steering_wheel_plastic__plastic_0":[1903,1216809970,"MzaGmZ3dmZVTMzM1UVESIVEAAQETFRAQAAEREP8EAAEAEAEBEhQiVoVTVXViIkRDM2Zpmd3SIlVTMxIjEyEi/wMyEAAgIDAgMQEREBABEAEiESIiMv8DIgARQlydm2aJSCQiMiRYk6WDQ8mcIjNFKEhSdYIkMiiZRRLNyYOts5wBAQQUoxEhIhITlEEBAQATrMijRFXK28y9zNy6zBMBAAAQABD/BAC8u8vMEhEQARD/BgAEBWRxYxmbUgEkMkKHUiQzIiERFiNh/wQA/wMiEkJEJKhkQjIiym2hF7zTEzMwAACaY/8DM2sBKnp0UgMAGczYuszYEXMACXc5MAV4m5h5aqq6qtvMxYNAUABAEAMncgEZTMwrDMwAAhIQ/wMAARAAAQNENiACNVBxMUFGWFd2WSM1VBIzRDIQAiM4tqMQJ4QVIjIhETM3RmyogiEkEBN6hKamPNvNJCIiRCIhIAACEAAHIAD/AzM1MzNbtzIiIjMzBSICESIpNAASIxZZplQzIleESslhIQFgAEJTdLMAu6IAAzuqqnMDMAupuMRyJSADp8qIcwAGyZUAEZenADliIRV1jKyCKd3AACAAACN6qqIjnLy7ckSLe4U0uqZqMAmYddy7xmdmaszMmZe8u82mZmbMvLwAZhAIhgAi/wMgJ3iEJUESYWFwICd3mbODAQMCBFhEZoj/AzBnSIdqapFSuqkmJ73IyXfNzMy1QDAwDaoKEBBUALmqq1hqulNUMzIjREMyATExIUh6AiIkWBsoJv8GAHFBQRICEkEEREIAEAAgNAERdlloc0RWhVdDZpxzEZRREkQhFUkzIyM0d0VVUzZlY0RMyqVFUzmbuZmXIhREREV4UzIlZXdUVTNVIiIzVUMiMzZkVUQiIlW6ulRVMxIWurrdEhIhIhISEREAEzNoqd0xM2ip3d26q0UREhIhIhISEREQhQERIiukNERCNEIkYmJDIlVFVDQxEyERIyNVVUVERFQzETJEFERFVVMzMiEUICAmdUiAFlBAIDE2ZESDspKXdnAAESRERFZnRUMzM0RVaLvd3dvdlzJN/wPdu6y8zd3d2XIkRFdmVEREMzM0RVaKvLvKu/8D3dy7maq73cvdzJupqGf/A0RWdpnGu8v/A8zH/wNEVnaZzLuZqrvNtGiFWImarM3cy7dyIDd4hmmFZ2iFVsyZh4hVdIiFaHaGWIZVV3MgJ3u83dD/DgAHiGZnV3WWapZXZ3aId3A="]};
/* END E60 CONTACT BAKE */
export function bindCabinContact(mesh){
  const record=e60ContactBake[mesh.name],g=mesh.geometry,p=g?.getAttribute('position');
  if(!record||p?.count!==record[0])return false;
  let hash=2166136261;
  for(let i=0;i<p.count;i++)for(const v of [p.getX(i),p.getY(i),p.getZ(i)])
    hash=Math.imul(hash^Math.round(v*4096),16777619);
  if((hash>>>0)!==record[1])return false;
  const bytes=atob(record[2]),out=new Float32Array(p.count);let at=0;
  for(let i=0;i<bytes.length&&at<p.count;i++){
    let val=bytes.charCodeAt(i),count=1;
    if(val===255){count=bytes.charCodeAt(++i);val=bytes.charCodeAt(++i);}
    for(let n=0;n<count&&at<p.count;n++){
      out[at++]=1-(4/255)*(val>>4);if(at<p.count)out[at++]=1-(4/255)*(val&15);
    }
  }
  if(at!==p.count)return false;
  g.setAttribute('cabinContact',new T.BufferAttribute(out,1));return true;
}

// The five original horizontal centre-vent blades have just five profile
// rails each. Chamfer their three long, visible folds in mesh space, with
// a 0.65 mm maximum cut and a quadratic middle rail for a rounded edge.
// Original UVs, baked contacts, authored silhouette ends and draw count stay.
export function bevelVentBlades(mesh){
  const g=mesh.geometry,attrs=g?.attributes,idx=g?.index;
  if(!attrs?.cabinContact||!idx||attrs.position.count!==15799||!/cockpit_interior_plastic__/i.test(mesh.name))return 0;
  const starts=[10320,10330,10340,10380,10390],base=g.getAttribute('position');
  for(const a of starts){
    if(Math.abs(base.getX(a)+.14935)>.004||Math.abs(base.getX(a+1)-.15654)>.004)return 0;
  }
  const tails=Object.fromEntries(Object.keys(attrs).map(k=>[k,[]]));
  const pos=i=>new T.Vector3().fromBufferAttribute(base,i);
  const oldIndices=Array.from(idx.array),outside=[];
  for(let k=0;k<oldIndices.length;k+=3){
    const tri=oldIndices.slice(k,k+3);
    if(!starts.some(a=>tri.every(i=>i>=a&&i<a+10)))outside.push(...tri);
  }
  if(outside.length!==oldIndices.length-5*24)return 0;
  let next=base.count;
  function vertex(ids,w,n){
    const v=next++;
    for(const [key,a] of Object.entries(attrs)){
      for(let j=0;j<a.itemSize;j++){
        const component=key==='normal'?n.getComponent(j):ids.reduce((sum,id,t)=>sum+w[t]*a.getComponent(id,j),0);
        tails[key].push(component);
      }
    }
    return v;
  }
  for(const a of starts){
    const src=[[0,1],[2,3],[5,4],[7,6],[9,8]].map(row=>row.map(i=>i+a));const rails=[src[0]];
    for(let i=1;i<4;i++){
      const rows=[[],[],[]],along=pos(src[i][1]).sub(pos(src[i][0])).normalize();
      for(let side=0;side<2;side++){
        const ids=[src[i-1][side],src[i][side],src[i+1][side]],a0=pos(ids[0]),b=pos(ids[1]),c=pos(ids[2]);
        const ab=b.clone().sub(a0),bc=c.clone().sub(b);
        const u=Math.min(.24,.00065/Math.max(.00001,ab.length())),v=Math.min(.24,.00065/Math.max(.00001,bc.length()));
        const na=along.clone().cross(ab).normalize(),nb=along.clone().cross(bc).normalize();
        rows[0].push(vertex(ids,[u,1-u,0],na));rows[1].push(vertex(ids,[u*.25,1-(u+v)*.25,v*.25],na.clone().add(nb).normalize()));
        rows[2].push(vertex(ids,[0,1-v,v],nb));
      }
      rails.push(...rows);
    }
    rails.push(src[4]);
    for(let i=1;i<rails.length;i++){const [l,r]=rails[i-1],[ll,rr]=rails[i];outside.push(l,r,ll,ll,r,rr);}
  }
  const revised=new T.BufferGeometry();
  for(const [key,a] of Object.entries(attrs)){
    const array=new a.array.constructor(next*a.itemSize);array.set(a.array);
    const result=new T.BufferAttribute(array,a.itemSize,a.normalized);
    for(let i=0;i<tails[key].length;i++)result.setComponent(base.count+Math.floor(i/a.itemSize),i%a.itemSize,tails[key][i]);
    revised.setAttribute(key,result);
  }
  revised.setIndex(outside);revised.computeBoundingBox();revised.computeBoundingSphere();
  mesh.geometry=revised;mesh.userData.ventChamfers=starts.length;return starts.length;
}

export async function createCar(scene,{loader=new GLTFLoader(),downloads=null,deferHands=false}={}) {
  if(downloads)loader=downloads.wrap(loader);
  const car = new T.Group();
  car.rotation.order = 'YXZ';
  scene.add(car);

  const body = new T.Group();
  body.rotation.order = 'YXZ';
  car.add(body);

  const {scene: model} = await loader.loadAsync('assets/models/2009_bmw_m5_e60.glb');
  model.rotation.y = Math.PI;
  body.add(model);

  const brakeMaterials = new Set();
  const tunedMaterials = new Set();
  const streetLights=scene.children.filter(l=>l.isPointLight&&l.name==='Roadside light pool');
  const surfaces = createCabinSurfaceKit(streetLights,{environment:scene.environment,environmentIntensity:scene.environmentIntensity});
  model.traverse(o => {
    if (!o.isMesh) return;
    if(!o.material.transparent)o.renderOrder=-2;
    if (/bmw_m5_09_cockpit_glassF_window_/i.test(o.name)) {
      // The GLB uses a window atlas. Fit a separate mask to this pane's
      // measured local glass plane; never paint the side windows or mirrors.
      surfaces.tuneGlass(o,{right:[1,0,0],up:[0,.466,.885],width:1.3733,height:.795,
        sweeps:[{x:.23665,y:.041,inner:.16,outer:.58,start:.07,end:1.14},
                {x:.79665,y:.041,inner:.11,outer:.53,start:.07,end:1.11}]});
    } else if (/bmw_m5_09_cockpit_glass(?:LF|RF)_window_/i.test(o.name)) {
      surfaces.tuneSideGlass(o,{seed:o.name.includes('LF_')?19:20});
    } else if (/bmw_m5_09_(?:cockpit|lod0)_glass[LR][MR]_window_/i.test(o.name)) {
      const quarter=o.name.includes('lod0');
      surfaces.tuneSideGlass(o,{rear:true,width:quarter?.249:.622,height:quarter?.27:.365,
        seed:(quarter?31:41)+(o.name.includes('glassL')?1:0)});
    } else if (/bmw_m5_09_lod0_glassR_window_/i.test(o.name)) {
      surfaces.tuneSideGlass(o,{rear:true,right:[1,0,0],up:[0,.40,-.917],width:1.162,height:.667,seed:51});
    } else if (/bmw_m5_09_cockpit_(?:interior|steering_wheel)_/i.test(o.name)) {
      const wheel=/steering_wheel/i.test(o.name),baked=bindCabinContact(o);
      if(/(?:bump_leather|interior_leather|interior_plastic)__/.test(o.name))o.userData.cabinReconciledNormals=reconcileCabinNormals(o.geometry);
      if(baked)bevelVentBlades(o);
      const tune=m=>{
        if (/gauge|display|emiss|mirror|window|glass/i.test(m.name)) return m;
        // The GLB reuses bump_leather on the dash top and the wheel rim:
        // same atlas, distinct real parts. This classification belongs to E60.
        const kind=wheel&&/leather/i.test(m.name)?'leather'
          :!wheel&&/^bump_leather$/.test(m.name)?'dash'
          :/leather/i.test(m.name)?'door'
          :/plastic|mottled/i.test(m.name)?'plastic'
          :/reflector/i.test(m.name)?'gloss'
          :/cloth|liner|stitch/i.test(m.name)?'fabric'
          :/metal|chrome/i.test(m.name)?'metal':'trim';
        return surfaces.tuneSurface(m,kind,/headliner/i.test(m.name)?'headliner':wheel?'rim':'cabin',baked);
      };
      o.material = Array.isArray(o.material) ? o.material.map(tune) : tune(o.material);
      if(/cockpit_interior_plastic__/i.test(o.name))finishInstrumentBezels(o);
    } else if(/cockpit_mirror[LR]_body__/i.test(o.name)){
      finishMirrorShell(o,scene);
    }
    if(/bmw_m5_09_cockpit_interior_(?:badge|plastic)_/i.test(o.name))illuminateCenterControls(o);
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (tunedMaterials.has(m)) continue;
      tunedMaterials.add(m);
      if (/gauge|display|emiss|cluster|speedo|tacho|dash.*light|button|radio|climate|icon/i.test(m.name)) {
        const needle=/needle/i.test(m.name);
        m.emissive = new T.Color(needle?0xff4920:0xff780d);
        m.emissiveIntensity = needle?2.50:2.35;
        if(m.name==='gauge_emissive')m.map=dialTexture(o.geometry);
        if(m.name==='digital_gauge')m.emissiveIntensity=0;
        // The gauge texture masks numerals; an untextured display
        // blank remains dim instead of becoming a rectangular orange lamp.
        if (m.map) {m.map.anisotropy=8;m.emissiveMap = m.map;}
      }
      if (/^mirrorMiddle$|^mirrorLeft$|^mirrorRight$/i.test(m.name)) {
        m.color?.multiplyScalar(.50);
        m.envMapIntensity = .22;
        m.roughness = .24;
      }
      if (/^head_light$/i.test(m.name)) {
        m.emissive = new T.Color(0xd9e8ff);
        m.emissiveIntensity = 3.2;
      }
      if (/^tail_light_lod0$|^detail_glass_red$/i.test(m.name)) {
        m.emissive = new T.Color(0xc7190a);
        m.emissiveIntensity = .48;
        brakeMaterials.add(m);
      }
      if (/^window$|^glass$/i.test(m.name)) {
        m.transmission = 0;
        m.transparent = true;
        m.opacity = 0.08;
        m.roughness = 0.25;
        m.depthWrite = false;
      }
    }
  });

  const {pivot: steeringPivot, frame: steeringFrame} = collectSteeringPivot(model, body);
  const paddleRig=bindShiftPaddles(steeringPivot,steeringFrame,'m5');
  const wheels = collectWheelPivots(model, body);
  const instruments = createCockpitInstruments(model);
  const cabinLamps=createCabinLamps(body,e60SignalBindings(model));
  const cabinWindows=bindCabinWindows(body,model.getObjectsByProperty('isMesh',true).filter(m=>/bmw_m5_09_cockpit_glass(?:LF|RF)_window_/i.test(m.name)));
  const wipers = createWipers(body,surfaces.setWiperSweep);
  const freshener = createAirFreshener();
  body.add(freshener);

  const arms = deferHands?deferredDriverArms(()=>loadDrivingHands(body,steeringFrame,loader)):await loadDrivingHands(body,steeringFrame,loader);

  const driverBody=createDriverBody(body,model,steeringFrame);
  const camera = new T.PerspectiveCamera(74, innerWidth / innerHeight, 0.025, 260);
  camera.position.set(-0.40, 1.08, 0.12);
  scene.add(camera);

  // Vehicle-specific mount locations stay in this adapter. Both optics
  // modules also run in an unrelated scene without the BMW model or physics.
  const optics=createHeadlightRig(body,{mounts:[[-.66,.56,-2.1],[.66,.56,-2.1]],color:0xffd2a1,lowPower:355,highPower:510,lowPitch:.025,hazeStrength:.060});
  const lights=optics.lights;
  // The actual low/high beam, lamp position, colour and car heading drive
  // a single indirect return; the same light serves both side apertures.
  const windowBounce=createCabinWindowReturn(body,{streetLights,headlights:lights,driverWindow:true,
    front:[-.07,1.125,-.73],sideX:.76,sideY:1.10,sideZ:-.30,reach:1.65});
  const updateBounce=(dt)=>{windowBounce.update();cabinLamps.applyDome(windowBounce.light,[0,1.255,-.12],dt);};
  const cabinSurfaces={updateBounce,setGlassFrost:surfaces.setGlassFrost,setWinterState:surfaces.setWinterState,get winterWetness(){return surfaces.winterWetness;},get maps(){return surfaces.maps;},get framebuffer(){return surfaces.framebuffer;},setQuality(profile,external=false){surfaces.setQuality?.(profile,external);},dispose(){surfaces.dispose();windowBounce.dispose();}};

  return {car, body, camera, lights, optics, cabinSurfaces, freshener, steeringPivot, steeringFrame, paddleRig, arms, driverBody, wheels, instruments, wipers, brakeMaterials,cabinLamps,cabinWindows};
}
