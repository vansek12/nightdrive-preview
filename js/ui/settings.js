// Local device preferences only. No account, telemetry or network access.
export const SETTINGS_KEY='nightdrive.settings.v1';
export const VEHICLES=Object.freeze({
  m5:Object.freeze({name:'BMW M5 E60',short:'M5 E60',badge:'E60',engine:'5,0 л · V10'}),
  m2:Object.freeze({name:'BMW M2 Competition F87',short:'M2 F87',badge:'F87',engine:'3,0 л · R6'})
});
// New keyboard tuning is independent of historical steeringResponse and the
// driver's legacy counterBoost. Switching back never overwrites those values.
export const CONTROL_TUNING_KEYS=Object.freeze(['controlSensitivity','controlReturn','controlTransition','controlSelfAlign','controlCounterAssist','controlThrottle','controlBrake']);
const tuning=values=>Object.freeze(Object.fromEntries(CONTROL_TUNING_KEYS.map((key,i)=>[key,values[i]])));
export const CONTROL_PROFILES=Object.freeze({
  comfort:tuning([90,100,110,100,105,90,100]),
  drift:tuning([100,100,120,110,120,100,100]),
  realism:tuning([90,95,100,100,85,85,90]),
});
// Exact previously shipped named recipes, both the original and the
// intermediate zero-assistance release. Their other six values are unchanged.
// Named presets migrate; an explicit Custom 0% remains purely manual.
const previousNamedSelfAlign=Object.freeze({comfort:Object.freeze([100,0]),drift:Object.freeze([110,0])});
const defaultTuning=tuning([100,100,100,100,100,100,100]);
export const PRACTICE_SETTINGS=Object.freeze({weatherMode:'lighter',nightMode:'night',routeMode:'endless',trafficMode:'off',snowSetup:true,stabilityMode:'off',physicsProfile:'stock',transmissionMode:'auto',gameMode:'training'});
export const DEFAULTS=Object.freeze({
  snowSetup:true,musicVolume:58,subwoofer:60,musicRattle:24,musicResponse:50,musicResonance:45,musicReflection:32,eq80:0,eq250:0,eq1000:0,eq3150:0,eq10000:0,subCutoff:88,musicBalance:0,musicFader:0,musicVibration:true,musicRepeat:'all',
  vehicle:'m2',steeringResponse:100,controlProfile:'legacy',...defaultTuning,physicsProfile:'follow',transmissionMode:'auto',gameMode:'free',stabilityMode:'off',routeSeed:'',routeMode:'endless',trafficMode:'off',weatherMode:'auto',nightMode:'night',hudVisible:true,driftHud:true,
  quality:'auto',renderScale:100,ao:true,bloom:true,motionBlur:true,filmGrain:true,vignette:true,dither:true,mirrors:true,colorGrade:true,edgeAA:true,lensEffects:false,smaa:false,adaptiveExposure:false,glassFrost:true,volume:100,muted:false,forestAmbience:true,
  camera:'cockpit',cockpitFov:74,motion:100,hands:true,gloves:false,instrumentDimmer:100,wiperMode:'intermittent',defrost:true,windowDriver:0,windowPassenger:0,domeLight:false,mirrorMiddleYaw:0,mirrorMiddlePitch:0,mirrorLeftYaw:0,mirrorLeftPitch:0,mirrorRightYaw:0,mirrorRightPitch:0,keyboard:'wasd',touchSide:'left',hints:true,
});
const enums={musicRepeat:['all','one','off'],physicsProfile:['follow','stock','comfort','drift'],transmissionMode:['auto','manual'],gameMode:['free','drift','timeTrial','training'],controlProfile:['legacy',...Object.keys(CONTROL_PROFILES),'custom'],stabilityMode:['off','dtc','dsc'],routeMode:['endless','trip5','trip15'],weatherMode:['auto','lighter','heavier'],nightMode:['night','dawn','cycle'],trafficMode:['off','rare','regular'],vehicle:Object.keys(VEHICLES),quality:['auto','eco','balanced','high'],camera:['cockpit','chase'],
  wiperMode:['off','intermittent','slow','fast'],keyboard:['wasd','wasd-arrows'],touchSide:['left','right']};
const ranges={musicRattle:[0,100,1],musicResponse:[0,100,1],musicResonance:[0,100,1],musicReflection:[0,100,1],eq80:[-12,12,.5],eq250:[-12,12,.5],eq1000:[-12,12,.5],eq3150:[-12,12,.5],eq10000:[-12,12,.5],subCutoff:[50,140,1],musicBalance:[-100,100,5],musicFader:[-100,100,5],windowDriver:[0,100,5],windowPassenger:[0,100,5],mirrorMiddleYaw:[-8,8,1],mirrorMiddlePitch:[-8,8,1],mirrorLeftYaw:[-8,8,1],mirrorLeftPitch:[-8,8,1],mirrorRightYaw:[-8,8,1],mirrorRightPitch:[-8,8,1],steeringResponse:[70,130,5],controlSensitivity:[50,150,5],controlReturn:[50,150,5],controlTransition:[50,150,5],controlSelfAlign:[0,150,5],controlCounterAssist:[0,150,5],controlThrottle:[50,150,5],controlBrake:[50,150,5],instrumentDimmer:[20,100,20],renderScale:[60,100,5],volume:[0,100,1],musicVolume:[0,100,1],subwoofer:[0,100,5],cockpitFov:[60,90,1],motion:[0,100,5]};
function valid(key,v,fallback=DEFAULTS[key]){
  if(key==='routeSeed')return typeof v==='string'?v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,48):'';
  if(Object.hasOwn(enums,key))return enums[key].includes(v)?v:fallback;
  if(Object.hasOwn(ranges,key)){
    if(typeof v!=='number'||!Number.isFinite(v))return fallback;
    const [min,max,step]=ranges[key];return Math.max(min,Math.min(max,min+Math.round((v-min)/step)*step));
  }
  return typeof v==='boolean'?v:fallback;
}
// A slider edit changes a named recipe to Custom; keep the arcade chassis
// rather than silently reverting to stock. The explicit physics selector wins.
export function resolvePhysicsProfile(p){
  if(p.physicsProfile!=='follow')return p.physicsProfile;
  return p.controlProfile==='drift'?'drift':['comfort','custom'].includes(p.controlProfile)?'comfort':'stock';
}
export function normalizeSettings(obj){
  const source=obj&&typeof obj==='object'&&!Array.isArray(obj)?obj:{};
  const profile=valid('controlProfile',source.controlProfile);
  const preset=Object.hasOwn(CONTROL_PROFILES,profile)?CONTROL_PROFILES[profile]:null;
  const settings=Object.fromEntries(Object.keys(DEFAULTS).map(k=>[k,valid(k,source[k],preset?.[k]??DEFAULTS[k])]));
  // Both old named recipes used the same six other scalars. The original
  // 100/110% values now use adaptive slide assistance; the brief 0% recipe
  // migrates to that same factory value. A missing value uses the current
  // preset below. Never reinterpret an expressly customized manual 0%.
  if(preset&&Object.hasOwn(previousNamedSelfAlign,profile)&&previousNamedSelfAlign[profile].includes(source.controlSelfAlign)&&
    CONTROL_TUNING_KEYS.every(k=>k==='controlSelfAlign'||source[k]===preset[k]))settings.controlSelfAlign=preset.controlSelfAlign;
  // Retain every valid explicitly stored scalar; a manually tuned preset is
  // no longer the named factory recipe. Old v1 records have no profile => legacy.
  if(preset&&CONTROL_TUNING_KEYS.some(k=>settings[k]!==preset[k]))settings.controlProfile='custom';
  return settings;
}
export function createPreferences(storage,search='',{practice=false}={}){
  let saved,available=Boolean(storage);
  try{saved=JSON.parse(storage?.getItem(SETTINGS_KEY)??'null');}
  catch(e){if(!(e instanceof SyntaxError))available=false;}
  let disk=normalizeSettings(saved);const session={...disk};
  // Explicit test/share URLs override this session, never other saved preferences.
  const q=new URLSearchParams(search);
  if(enums.quality.includes(q.get('quality')))session.quality=q.get('quality');
  if(enums.vehicle.includes(q.get('vehicle')))session.vehicle=q.get('vehicle');
  if(['0','1'].includes(q.get('ao')))session.ao=q.get('ao')==='1';
  for(const key of ['physicsProfile','transmissionMode','gameMode'])if(enums[key].includes(q.get(key)))session[key]=q.get(key);
  // Test links choose a deterministic profile in this session only. A normal
  // unrelated preference edit must not persist the URL-selected preset.
  const profile=q.get('controlProfile');
  if(profile==='legacy'||Object.hasOwn(CONTROL_PROFILES,profile)){
    session.controlProfile=profile;
    if(profile!=='legacy')Object.assign(session,CONTROL_PROFILES[profile]);
  }
  const practiceValues=practice?{...PRACTICE_SETTINGS,...(Number.isInteger(practice.seed)?{routeSeed:String(practice.seed)}:{})}:null;
  if(practiceValues){
    if(q.get('arcadePractice')==='1')practiceValues.physicsProfile='follow';
    for(const key of ['physicsProfile','transmissionMode'])if(enums[key].includes(q.get(key)))practiceValues[key]=q.get(key);
    Object.assign(session,practiceValues);
  }
  const persist=k=>!practiceValues||!Object.hasOwn(practiceValues,k);
  const listeners=new Set();
  function write(){
    try{
      const data=JSON.stringify(disk);
      storage?.setItem(SETTINGS_KEY,data);
      // Some private/cross-origin modes ignore writes. The explicit garage
      // switch needs to know whether a fresh process can recover this value.
      available=Boolean(storage)&&storage.getItem(SETTINGS_KEY)===data;
    }catch{available=false;}
  }
  function apply(patch){
    const keys=Object.keys(patch);
    const stored=keys.filter(k=>persist(k));
    if(keys.every(k=>patch[k]===session[k])&&stored.every(k=>patch[k]===disk[k]))return false;
    const previous={...session};Object.assign(session,patch);
    if(stored.some(k=>patch[k]!==disk[k])){for(const k of stored)disk[k]=patch[k];write();}
    for(const listener of listeners)listener({...session},previous);return true;
  }
  // The profile and all its scalars travel in one transaction. Explicitly
  // editing a session-only preset is an intentional new custom recipe, not
  // a partial merge into an older unrelated disk profile.
  const currentTuning=()=>Object.fromEntries(CONTROL_TUNING_KEYS.map(k=>[k,session[k]]));
  return {
    get value(){return {...session};}, get saved(){return available;},
    onChange(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    set(key,value){
      if(!Object.hasOwn(DEFAULTS,key))return false;
      const next=valid(key,value);
      if(key==='controlProfile'){
        if(Object.hasOwn(CONTROL_PROFILES,next))return apply({controlProfile:next,...CONTROL_PROFILES[next]});
        if(next==='custom')return apply({controlProfile:next,...currentTuning()});
        return apply({controlProfile:'legacy'});
      }
      if(CONTROL_TUNING_KEYS.includes(key)&&session.controlProfile!=='legacy'){
        if(next===session[key])return false;
        return apply({...currentTuning(),[key]:next,controlProfile:'custom'});
      }
      return apply({[key]:next});
    },
    reset(keys=Object.keys(DEFAULTS)){
      const patch=Object.fromEntries(Array.from(keys).filter(k=>Object.hasOwn(DEFAULTS,k)).map(k=>[k,practiceValues&&Object.hasOwn(practiceValues,k)?practiceValues[k]:DEFAULTS[k]]));
      if(!Object.hasOwn(patch,'controlProfile')&&session.controlProfile!=='legacy'&&CONTROL_TUNING_KEYS.some(k=>Object.hasOwn(patch,k)))
        apply({...currentTuning(),...patch,controlProfile:'custom'});
      else apply(patch);
    },
  };
}
// The existing steering20 route remains the same deterministic test. An explicit
// arcade-practice link enables the distinct profile session-only; neither link
// reads or writes normal checkpoints. Return drops all explicit overrides.
export function arcadePracticeURL(href,vehicleId,controlProfile,practice=false){
  const url=new URL(href);url.search='';url.hash='';
  if(!practice){url.searchParams.set('practice','steering20');url.searchParams.set('arcadePractice','1');url.searchParams.set('vehicle',Object.hasOwn(VEHICLES,vehicleId)?vehicleId:DEFAULTS.vehicle);url.searchParams.set('controlProfile',['comfort','drift'].includes(controlProfile)?controlProfile:'comfort');}
  return url.href;
}
// Make one explicit navigation. A stale query must not take precedence over a
// new garage choice; a blocked/ephemeral local store still works in this tab.
// No automatic retries or navigation on preference-change events.
export function vehicleSwitchURL(href,vehicleId,persisted){
  if(!Object.hasOwn(VEHICLES,vehicleId))throw new Error('Invalid vehicle');
  const url=new URL(href);
  if(persisted)url.searchParams.delete('vehicle');else url.searchParams.set('vehicle',vehicleId);
  return url.href;
}
export function switchVehicle(preferences,vehicleId,location,{freshTrip=false}={}){
  if(!Object.hasOwn(VEHICLES,vehicleId))return false;
  preferences.set('vehicle',vehicleId);
  let target=vehicleSwitchURL(location.href,vehicleId,preferences.saved);
  if(freshTrip){const url=new URL(target);url.searchParams.set('newTrip','1');target=url.href;}
  if(target===new URL(location.href).href) location.reload();
  else location.replace(target);
  return true;
}
const arrows={ArrowUp:'KeyW',ArrowDown:'KeyS',ArrowLeft:'KeyA',ArrowRight:'KeyD'};
export function mapDriveKeys(keys,scheme,scratch){
  if(scheme!=='wasd-arrows')return keys;
  scratch.clear();for(const k of keys)scratch.add(Object.hasOwn(arrows,k)?arrows[k]:k);return scratch;
}
