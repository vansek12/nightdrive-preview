import * as T from 'three';
import {createWorld} from '../environment/world.js';
import {createSkyMeter} from '../environment/travel-weather.js';
import {createTrafficState} from './traffic-state.js';
import {createTrafficView} from './traffic-view.js';
import {createDestination,practiceRoute} from './travel-route.js';
import {createWeather} from '../environment/weather.js';
import {createSnowContactEffects} from '../environment/snow-plumes.js';
import {createBodySnowKit} from '../graphics/snow-accumulation.js';
import {prepareVehicleLighting} from '../graphics/cabin-materials.js';
import {createCar} from '../vehicle/car.js';
import {createCarPhysics} from '../simulation/physics.js';
import {attachPhysicsMonitor} from './physics-monitor.js';
import {createDriverProfile,createGamepadDriver,mixGamepad} from '../input/driver-input.js';
import {attachDriverEditor,attachDriveInterruption,driverHint} from '../input/driver-panel.js';
import {keys, initControls} from '../input/controls.js';
import {createMobileControls} from '../input/mobile-controls.js';
import {attachHeadLook} from '../input/head-look.js';
import {mergeDriveInput} from '../input/touch-state.js';
import {createDriveRenderer} from '../render/pipeline.js';
import {createCabinControls,cabinPreferences,CABIN_KEYS,attachCabinIndicators} from '../vehicle/cabin-controls.js';
import {createVehicleAnimation} from '../vehicle/animation.js';
import {createCrashMotion} from '../vehicle/crash-motion.js';
import {createVehicleCamera,DRIVER_EYE} from '../vehicle/camera.js';
import {createHud} from '../ui/hud.js';
import {createTripDisplay} from '../vehicle/trip-display.js';
import {createPhoneNavigation} from '../vehicle/phone-navigation.js';
import {createDriveAudio} from '../audio/drive-audio.js';
import {createPlanarMirrors} from '../graphics/mirrors.js';
import {findVehicleMirrorFaces} from '../vehicle/mirror-faces.js';
import {createPreferences,mapDriveKeys,VEHICLES,switchVehicle,CONTROL_TUNING_KEYS,resolvePhysicsProfile} from '../ui/settings.js';
import {attachSettingsPanel} from '../ui/settings-panel.js';
import {attachMusicPlayer} from '../ui/music-player.js';
import {createTripStore,parkedPose,roadVersionForTrip} from './session-state.js';
import {createDriveModes,createDriveRecords} from './drive-modes.js';
import {createTreeImpactTracker,safeLanePose} from './tree-impact.js';

export async function startDrive(status,downloads=null) {
  const startupMark=name=>{try{globalThis.performance?.mark?.('nd:'+name);}catch{/* measurement only */}};startupMark('session:start');
  let local=null;try{local=window.localStorage;}catch{}
  const params=new URLSearchParams(location.search);
  const reducedMotion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const fixed=params.get('fixture')==='1',practice=practiceRoute(params);
  const point=params.get('station');
  const shot=params.get('qaShot');
  // A bounded QA-only station allows matching lamp/rut angles across offline captures.
  const testStation=params.has('qaStation')?Number(params.get('qaStation')):NaN;
  const startGrid=!practice&&!fixed&&point==='gate'&&['2','3'].includes(params.get('roadVersion'));
  const station=practice?.startZ??(fixed?(Number.isFinite(testStation)&&Math.abs(testStation)<=5000?testStation:point==='lamp'||shot==='lamp'?86:point==='amber'||shot==='approach'?-86:19):startGrid?56:0);
  const fixture=fixed?(await import('./graphics-check.js')).createFixture(params.get('debug'),{capture:params.get('qaFrame')==='1',shot:params.get('qaShot'),sequence:params.get('qaMotion')==='1'}):null;
  const route=!fixed&&params.has('route')&&(params.has('bench')||params.has('movie'))
    ?(await import('./graphics-check.js')).followRoad:null;
  const smallQA=fixed&&params.get('qaFrame')==='1'&&['eco','balanced','high'].includes(params.get('fixtureQuality'));
  const fixedSearch=new URLSearchParams({quality:smallQA?params.get('fixtureQuality'):'high'});
  if(Object.hasOwn(VEHICLES,params.get('vehicle')))fixedSearch.set('vehicle',params.get('vehicle'));
  if(params.has('controlProfile'))fixedSearch.set('controlProfile',params.get('controlProfile'));
  const prefs=createPreferences(fixed?null:local,fixed?'?'+fixedSearch:location.search,{practice});
  if(fixed&&shot==='oncoming')prefs.set('trafficMode','regular');
  if(fixed&&shot==='snow')prefs.set('weatherMode','heavier');
  if(fixed&&shot==='parked')prefs.set('wiperMode','off');
  if(fixed)document.body.classList.add('cinematic-view');
  let current=prefs.value;
  const vehicleId=current.vehicle,choice=VEHICLES[vehicleId];
  const trip=createTripStore(local,vehicleId,location.search);
  document.body.dataset.vehicle=vehicleId;
  if(practice)document.body.dataset.practice=practice.id;
  document.title='Night Drive • '+choice.short;
  for(const node of document.querySelectorAll('[data-active-vehicle]'))node.textContent=choice.short;
  for(const node of document.querySelectorAll('[data-active-vehicle-badge]'))node.textContent=choice.badge;
  const presentation=p=>({quality:p.quality,ao:p.ao,renderScale:p.renderScale/100,bloom:p.bloom,motionBlur:p.motionBlur,arcadeSpeed:['comfort','drift','custom'].includes(p.controlProfile)&&p.motion>0,reducedMotion:p.motion===0||!!reducedMotion?.matches,filmGrain:p.filmGrain,vignette:p.vignette,dither:p.dither,colorGrade:p.colorGrade,edgeAA:p.edgeAA,lensEffects:p.lensEffects,smaa:p.smaa,adaptiveExposure:p.adaptiveExposure});
  const scene = new T.Scene();
  scene.background = new T.Color(0x0b0f15);
  scene.fog = new T.FogExp2(0x10161e, 0.029);
  status.textContent = choice.name+' · Инициализация графики…';
  startupMark('renderer:start');
  // Adapter creation is asynchronous. Generate the road and decode the car
  // during that wait, then reconcile any device-specific quality limits.
  const opening=createDriveRenderer(status,{...presentation(current),fixture}).then(renderer=>{
    startupMark('renderer:end');return renderer;
  });
  scene.add(new T.HemisphereLight(0x7388a3,0x1c222a,0.44));
  // The one-shot capture cannot rely on a later frame to pick up a slow map.
  const loading=fixed?new Promise(resolve=>{T.DefaultLoadingManager.onLoad=resolve;}):null;
  const routeSeed=practice?.seed??trip.checkpoint?.seed??(params.has('seed')?params.get('seed'):current.routeSeed||undefined);
  startupMark('world:start');
  const world = createWorld(scene,{initialQuality:current.quality,seed:routeSeed,roadVersion:roadVersionForTrip(location.search,trip.checkpoint),startGrid,startZ:trip.checkpoint?.z??station,startTime:trip.checkpoint?.time??0,floatingOrigin:true,atmosphere:{intensity:current.weatherMode,sky:current.nightMode,time:trip.checkpoint?.time??0,snapshot:trip.checkpoint?.atmosphere},snowClimate:{demoScale:params.get('snowDemo')==='1'?120:1}});
  startupMark('world:end');
  const restored=parkedPose(trip.checkpoint,world);
  if(restored){
    // Prepare actual chunks and the shared deterministic climate before solving
    // any wheel contact. This initial empty wheel list never stamps the atlas.
    world.update(restored.z,restored.time);
    world.advanceSnow(.10,{time:restored.time,z:restored.z,wheels:[]});
  }
  const tailLights=vehicleId==='m2'?[{x:-.63,y:.85,z:2.18},{x:.63,y:.85,z:2.18}]:
    [{x:-.76,y:.67,z:2.20},{x:.76,y:.67,z:2.20}];
  const weather = createWeather(scene,{climate:world.snowClimate,weatherAt:world.weatherAt,groundHeight:world.groundHeight,disableLegacySpray:true,tailLights,legacySpeedTraces:fixed&&params.get('qaSnow')==='legacy',
    ...(vehicleId==='m2'?{vehicleShell:{halfWidth:.87,halfLength:2.41,height:1.45},rearWheels:[{x:-.77,z:1.403},{x:.77,z:1.403}]}:{})
  });
  status.textContent = 'Загрузка '+choice.name+' и салона…';
  // Keep the heavier second vehicle completely out of the default M5 load.
  // Choosing in the garage restarts the entire session, including physics
  // and audio; no mixed assets or two live renderers.
  const files={downloads:downloads?.id===vehicleId?downloads:null,deferHands:!fixed&&(!current.hands||current.camera!=='cockpit')};
  startupMark('vehicle:start');
  const build=vehicleId==='m2'?import('../vehicle/m2-car.js').then(m=>m.createM2Car(scene,files)):createCar(scene,files);
  const [graphics,vehicle]=await Promise.all([opening,Promise.resolve(build).then(model=>{
    startupMark('vehicle:end');return model;
  })]);
  document.body.prepend(graphics.domElement);
  world.setQuality?.(graphics.quality);
  const bodySnow=createBodySnowKit(vehicle.body,{vehicleId,brakeMaterials:vehicle.brakeMaterials,airTemperature:world.snowClimate.airTemperature});
  if(restored?.body)bodySnow.restore(restored.body);
  const contactSnow=createSnowContactEffects(scene,{climate:world.snowClimate,sampleSurface:world.sampleSnowContact,
    groundHeight:world.groundHeight,headlights:vehicle.lights,tailLights});
  const snowPatch={},sampleSnowDepth=(contact,w)=>Number.isFinite(w?.patch?.snowDepth)?w.patch.snowDepth:world.sampleSnowContact(contact.x,contact.z,snowPatch).snowDepth;
  if(fixed){
    await loading;
    T.DefaultLoadingManager.onLoad=undefined;
    fixture.glass=vehicle.cabinSurfaces;fixture.snow={body:bodySnow,tracks:world.snowTracks,contacts:contactSnow,climate:world.snowClimate};
  }
  world.setVehicleOccluder?.(vehicle.body,vehicleId);world.setSnowLights?.(vehicle.lights);
  const {car,camera,lights} = vehicle;
  const traffic=createTrafficState(world),trafficView=createTrafficView(scene,traffic),destination=createDestination(world.roadProfile),meterSky=createSkyMeter();
  world.saveDestination=destination.save;
  const modes=createDriveModes(world,createDriveRecords(local,vehicleId,trip.policy.enabled&&!fixed),traffic);
  const impacts=createTreeImpactTracker(world,vehicleId,{enabled:!fixed&&!params.has('bench')&&!params.has('movie')});
  let crash=null,pendingImpact=null,attemptTime=0,attemptDistance=0;
  const afterWinterStep=(dt,solved)=>{bodySnow.update(dt,solved,world.snowClimate,sampleSnowDepth);traffic.step(dt,solved);};
  const physics = createCarPhysics(world,restored?.x??world.curve(station)+1.4,restored?.z??station,vehicleId,afterWinterStep,(dt,solved)=>{
    const hit=impacts.step(solved);
    if(hit){pendingImpact=hit;modes.impact();physics.freezeImpact(hit);return false;}
    modes.step(dt,solved);
  });
  const s = physics.state, motion=physics.renderState;
  if(restored)physics.restoreParked(restored);
  impacts.reset(s);attemptTime=s.time;attemptDistance=s.distance;
  if(fixed)s.time=4.25;
  // Visual-only fixture: prescribe an initial rolling state before the first
  // ordinary fixed-step solver tick, to compare snow optics at the same speed.
  // This is not a measured acceleration test and never applies to gameplay.
  if(fixed&&(shot==='cruise'||shot==='paddle')){
    const qaSpeed=params.has('qaSpeed')?Number(params.get('qaSpeed')):NaN;
    const speed=(shot==='cruise'?([0,60,110,145].includes(qaSpeed)?qaSpeed:100):vehicleId==='m2'?15:20)/3.6;
    Object.assign(s,{speed,vFwd:speed,vLat:0,vx:-Math.sin(s.yaw)*speed,vz:-Math.cos(s.yaw)*speed});
    for(const w of s.wheels)w.omega=speed/w.radius;
  }
  vehicle.cabinSurfaces?.setWinterState?.(world.snowClimate,bodySnow.state.engineWarm);
  const cabin=createCabinControls(),showCabin=attachCabinIndicators();let cabinFrame=null;
  if(fixed&&shot==='parked')cabin.action('ignition',s.time);
  const animation = createVehicleAnimation(vehicle,{smoothSteering:true,controlProfile:current.controlProfile});
  const view = createVehicleCamera(vehicle,motion); let crashPresentationPending=false; const crashMotion=createCrashMotion({...vehicle,scene});
  view.setOptions({controlProfile:current.controlProfile});
  const hud = createHud(world,destination,modes);
  const tripDisplay=createTripDisplay(vehicle.body,vehicleId,world.roadProfile);
  const phoneNav=vehicleId==='m2'?createPhoneNavigation(vehicle.body,world.roadProfile):null;
  // Ordinary startup uses the existing phone immediately; only photographic QA waits for the native asset.
  if(fixed&&phoneNav?.ready)await phoneNav.ready;
  const shadeDriver=prepareVehicleLighting(scene,vehicle);
  if(files.deferHands&&vehicle.arms)vehicle.arms.onReady=rig=>rig.pivot.traverse(shadeDriver);
  const audio = createDriveAudio({vehicleId});
  const acousticContext={windRelativeSpeed:0,gust:0,wetness:0,wiperPhase:0,wiperActive:false,wiperMotion:0,windowOpen:0,windowMotion:0,windowMotionDriver:0,windowMotionPassenger:0,signalActive:false,signalPulse:false};
  const driverEye=vehicle.driverEye??DRIVER_EYE;
  const surfaces=vehicle.mirrorSurfaces??findVehicleMirrorFaces(vehicle.body,{driverEye:view.diagnostics?.()?.seat??[driverEye.x,driverEye.y,driverEye.z]});
  const mirrors=createPlanarMirrors({surfaces,reflectionMaterial:world.reflectionMaterial,exclude:[vehicle.body,...(weather.mirrorExclusions??[]),...contactSnow.mirrorExclusions]});
  if(fixture)fixture.oncomingDistance=()=>{
    const a=traffic.cars.filter(c=>c.active&&c.z<s.z);return a.length?Math.min(...a.map(c=>s.z-c.z)):null;
  };
  if(fixture)fixture.paddleShift=()=>({from:s.shiftFrom,to:s.shiftTo,source:s.shiftSource,age:motion.time-s.shiftAt});
  if(fixture)fixture.pose=()=>({seed:world.seed,roadVersion:world.roadVersion,particleShutter:scene.userData.particleShutter===true,tick:physics.clock.tick,vehicle:vehicleId,
    position:[s.x,s.y,s.z],orientation:[s.yaw,s.pitch,s.roll],speedMps:s.speed,slipRad:s.slipAngle,
    weather:world.weatherState?.mode??null,traffic:traffic.diagnostics(),oncomingDistanceM:fixture.oncomingDistance(),simTime:s.time,highBeam:high,engineRunning:s.engineRunning,ignitionOn:s.ignitionOn,handwheelAngle:s.handwheelAngle,gear:s.gear,rpm:s.rpm,shiftSeq:s.shiftSeq,shiftAt:s.shiftAt,shiftFrom:s.shiftFrom,shiftTo:s.shiftTo,shiftSource:s.shiftSource,paddles:animation.diagnostics().paddles,handsPaddle:vehicle.arms?.paddleDiagnostics?.()??null,driverBody:vehicle.driverBody?.diagnostics?.()??null,phoneNavigation:phoneNav?.diagnostics?.()??null});
  const qaKeys=new Set(),qaMapped=new Set();
  const physicsMonitor=attachPhysicsMonitor(physics,{initial:params.has('telemetry'),graphics,
    steeringDirection:code=>{qaKeys.clear();qaKeys.add(code);const result=driver.customized?driver.mapped(qaKeys,current.keyboard,qaMapped):mapDriveKeys(qaKeys,current.keyboard,qaMapped);
      return result.has('KeyA')?1:result.has('KeyD')?-1:0;},
    resources:()=>({vehicle:vehicleId,world:world.diagnostics?.(),weather:world.weatherState?.mode??null,
      fixedDt:physics.clock.fixedDt,fixedTick:physics.clock.tick,discardedPhysicsSeconds:physics.clock.discardedTime,
      position:{x:s.x,z:s.z,distance:s.distance},speedMps:s.speed,renderHandwheelRad:motion.handwheelAngle,driverBody:vehicle.driverBody?.diagnostics?.()??null,visualSteering:animation.diagnostics?.()??null,
      camera:{external:view.external,fov:camera.fov,position:camera.position.toArray(),quaternion:camera.quaternion.toArray()},
      cabin:{gloves:current.gloves,hands:current.hands,brightness:cabin.state.brightness,signal:cabin.state.signal,high,defrost:cabin.state.defrost,domeLight:cabin.state.domeLight,windowDriver:cabinFrame?.windowDriver??0,windowPassenger:cabinFrame?.windowPassenger??0,windowMotionDriver:cabinFrame?.windowMotionDriver??0,windowMotionPassenger:cabinFrame?.windowMotionPassenger??0,wiperMode:cabin.wipers.mode,wiperProgress:cabinFrame?.wiper?.progress??0,washer:!!cabinFrame?.washerActive,instruments:vehicle.instruments?.diagnostics?.()??null,mirrors:mirrors.diagnostics?.surfaces??[],media:tripDisplay?.diagnostics?.()?.media??null,phoneNavigation:phoneNav?.diagnostics?.()??null},
      preferences:{controlProfile:current.controlProfile,physicsProfile:current.physicsProfile,resolvedPhysicsProfile:resolvePhysicsProfile(current),transmissionMode:current.transmissionMode,...Object.fromEntries(CONTROL_TUNING_KEYS.map(k=>[k,current[k]])),steeringResponse:current.steeringResponse,stabilityMode:current.stabilityMode,quality:current.quality,renderScale:current.renderScale,ao:current.ao,mirrors:current.mirrors,edgeAA:current.edgeAA,motionBlur:current.motionBlur},
      audio:audio.diagnostics?.()??null})});
  let mirrorReport=-Infinity;
  graphics.setBeforeScene?.((renderer,scene,camera,now,quality)=>{
    meterSky(renderer,world.weatherState.twilight);
    // Mirror camera draws the actual exterior without a cockpit-only cut.
    world.setCockpitSnowMask?.(null,vehicleId,false);
    mirrors.update({renderer,scene,camera,now,quality,external:view.external,enabled:current.mirrors,dynamic:traffic.cars.some(c=>c.active)});
    world.setCockpitSnowMask?.(vehicle.body,vehicleId,!view.external);
    if(fixed||now-mirrorReport>500){const d=mirrors.diagnostics;const c=graphics.domElement; c.dataset.mirrorCaptures=String(d.passes); c.dataset.mirrorLive=String(d.surfaces.filter(x=>x.live).length); c.dataset.mirrorFailed=String(d.surfaces.filter(x=>x.failed).length); c.dataset.reflectionDraws=String(d.reflectionDraws??0);c.dataset.reflectionTriangles=String(d.reflectionTriangles??0);c.dataset.mirrorOffscreenSkips=String(d.offscreenSkips??0);c.dataset.mirrorStillSkips=String(d.stillSkips??0);c.dataset.mirrorUrgentPasses=String(d.urgentPasses??0);if(fixed)c.dataset.mirrors=JSON.stringify(d.surfaces);mirrorReport=now;}
  });
  animation.update(0,motion,cabin.sample(motion.time).wiper);
  view.update(0,keys);
  world.update(s.z,s.time);
  vehicle.optics?.setOccluders?.(world.shadowOccluders?.()??[]);
  vehicle.cabinSurfaces?.setQuality?.(graphics.quality,view.external);
  let stopKeyboard=initControls(), paused=false;
  const headLook=attachHeadLook({view,getCanvas:()=>graphics.domElement,enabled:()=>!fixed&&!paused&&status.hidden});
  const mappedKeys=new Set(),ignoreUntilUp=new Set();
  const driver=createDriverProfile(fixed?null:local);
  const gamepad=createGamepadDriver({navigator:window.navigator,onDisconnect:()=>pauseGate.interrupt('controller')});
  const driverEditor=attachDriverEditor({profile:driver,getStatus:()=>gamepad.status});
  const pauseGate=attachDriveInterruption({enabled:!fixed&&!params.has('bench')&&!params.has('movie'),setPaused:setGamePaused,onPadLost:index=>gamepad.lose(index)});
  let firstResumedFrame=false;
  const driveLegend=()=>{document.querySelector('#help').title=driverHint(driver,current.keyboard);};
  const stopDriver=driver.onChange(()=>{gamepad.reset();driveLegend();});
  const ignoreRepeat=e=>{
    if(!ignoreUntilUp.has(e.code))return;
    if(!e.repeat){ignoreUntilUp.delete(e.code);return;}
    e.preventDefault();e.stopImmediatePropagation();
  };
  const clearIgnore=e=>ignoreUntilUp.delete(e.code);
  addEventListener('keydown',ignoreRepeat,true);addEventListener('keyup',clearIgnore,true);
  let high = false;
  let panel,musicPlayer=null;
  let weatherQuality,effectsQuality, audioStatus,engineSource,engineBank;
  const mobile = createMobileControls(document.querySelector('#touch-controls'), {onAction:action});
  function sync(p,previous={}){
    current=p;modes.set(p.gameMode,s);document.body.dataset.controlProfile=p.controlProfile;document.body.dataset.transmissionMode=p.transmissionMode;
    const gearButtons=document.querySelector('#touch-gears');if(gearButtons)gearButtons.hidden=p.transmissionMode!=='manual';
    if(p.gloves!==previous.gloves)vehicle.arms?.setGloves?.(p.gloves);cabinPreferences(cabin,p,motion.time);
    if(p.glassFrost!==previous.glassFrost)vehicle.cabinSurfaces?.setGlassFrost?.(p.glassFrost);
    if(p.weatherMode!==previous.weatherMode||p.nightMode!==previous.nightMode)world.setTripAtmosphere(p.weatherMode,p.nightMode,s.time);
    if(p.trafficMode!==previous.trafficMode)traffic.set(p.trafficMode,s.time);
    if(p.routeMode!==previous.routeMode)destination.set(p.routeMode,s,previous.routeMode===undefined?trip.checkpoint?.destination:null);
    document.body.dataset.hudVisible=p.hudVisible?'on':'off';document.body.dataset.driftHud=p.driftHud?'on':'off';
    if(p.forestAmbience!==previous.forestAmbience)audio.setForestEnabled(p.forestAmbience);
    if(p.volume!==previous.volume)audio.setVolume(p.volume/100);
    if(['musicVolume','subwoofer','eq80','eq250','eq1000','eq3150','eq10000','subCutoff','musicBalance','musicFader','musicVibration','musicRepeat','musicRattle','musicResponse','musicResonance','musicReflection'].some(k=>p[k]!==previous[k]))audio.stereo?.configure(p);
    if(p.muted!==previous.muted){
      audio.setMuted(p.muted);
      const label=document.querySelector('#sound-state');
      label.textContent=p.muted?'ЗВУК ВЫКЛ':'ЗВУК';label.classList.toggle('off',p.muted);
      mobile.setToggle('sound',p.muted);
    }
    if(['quality','renderScale','ao','bloom','motionBlur','filmGrain','vignette','dither','colorGrade','edgeAA','lensEffects','smaa','adaptiveExposure','controlProfile','motion'].some(k=>p[k]!==previous[k]))
      graphics.setPresentation(presentation(p));
    if(p.camera!==previous.camera){
      if((p.camera==='chase')!==view.external){headLook.cancel();view.toggle();graphics.cameraCut?.();}
      mobile.setToggle('camera',view.external);
    }
    if(p.motion!==previous.motion||p.cockpitFov!==previous.cockpitFov||p.hands!==previous.hands||p.controlProfile!==previous.controlProfile)view.setOptions({cockpitFov:p.cockpitFov,motion:p.motion/100,hands:p.hands,reducedMotion:!!reducedMotion?.matches,controlProfile:p.controlProfile});
    if(p.controlProfile!==previous.controlProfile)animation.setOptions?.({controlProfile:p.controlProfile});
    for(const id of ['middle','left','right']){const prefix='mirror'+id[0].toUpperCase()+id.slice(1),y=prefix+'Yaw',x=prefix+'Pitch';if(p[y]!==previous[y]||p[x]!==previous[x])mirrors.setAdjustment?.(id,p[y],p[x]);}
    document.body.dataset.wheelSide=p.touchSide;document.body.dataset.driveHints=p.hints?'on':'off';hud.setHints(p.hints&&(!phoneNav||view.external));
    if(p.keyboard!==previous.keyboard)driveLegend();
  }
  const unwatch=prefs.onChange(sync);sync(current);cabin.restoreWindows?.(current,s.time);
  const motionPreferenceChange=()=>{view.setOptions({reducedMotion:!!reducedMotion?.matches});graphics.setPresentation(presentation(current));if(crash&&reducedMotion?.matches)settleCrashPresentation();};
  reducedMotion?.addEventListener?.('change',motionPreferenceChange);
  panel=attachSettingsPanel({preferences:prefs,activeVehicle:vehicleId,stereo:audio.stereo,practice:!!practice,
    getCabinState:()=>cabin.state,onCabinAction:applyCabin,getDriveStats:()=>modes.snapshot.stats,canOpen:()=>!crash&&!musicPlayer?.open,
    onVehicleChange:id=>id!==vehicleId&&switchVehicle(prefs,id,window.location,{freshTrip:!trip.clear(id)}),
    display:()=>{const c=graphics.domElement;return {backend:graphics.backend,profile:graphics.quality,width:c.width,height:c.height,fps:Number(c.dataset.fps),gpuMs:Number(c.dataset.gpuMs),p95:Number(c.dataset.p95),aaMode:c.dataset.aaMode,msaaSamples:Number(c.dataset.msaaSamples),msaaState:c.dataset.msaaState,nativeResolution:c.dataset.nativeResolution==='true',budgetReason:c.dataset.budgetReason,exposureMode:c.dataset.exposureMode,exposureFactor:Number(c.dataset.exposureFactor)};},
    onPause:on=>{pauseGate.setUser(on);if(on)driverEditor.refresh();}});
  if(!fixed&&audio.stereo)musicPlayer=attachMusicPlayer({preferences:prefs,stereo:audio.stereo,
    canOpen:()=>!crash&&!panel.open&&!pauseGate.held,onPause:on=>{audio.setMusicMenu?.(on);pauseGate.setUser(on);}});
  function setGamePaused(on){
    paused=on;gamepad.reset();physics.requestShift?.(0);
    if(on){headLook.cancel();for(const k of keys)ignoreUntilUp.add(k);stopKeyboard?.();stopKeyboard=null;}
    else if(!stopKeyboard){firstResumedFrame=true;stopKeyboard=initControls();}
    keys.clear();mobile.setPaused?.(on);mobile.clear();graphics.setPaused(on);audio.setPaused?.(on);audio.setMuted(current.muted);
  }
  function applyCabin(name){
    if(!cabin.action(name,motion.time))return false;
    if(name==='hands')prefs.set('hands',cabin.state.hands);
    else if(name==='defrost')prefs.set('defrost',cabin.state.defrost);
    else if(name==='wipers')prefs.set('wiperMode',cabin.wipers.mode);
    else if(name==='windowDriver'||name==='windowPassenger')prefs.set(name,Math.round(cabin.state[name]*100));
    else if(name==='domeLight')prefs.set(name,cabin.state.domeLight);
    else if(name==='dimmerDown'||name==='dimmerUp')prefs.set('instrumentDimmer',Math.round(cabin.state.brightness*100));
    return true;
  }
  function action(name) {
    if(paused||applyCabin(name))return;
    if(name==='shiftDown'||name==='shiftUp'){physics.requestShift?.(name==='shiftDown'?-1:1);}
    else if(name==='camera'){
      prefs.set('camera',view.external?'cockpit':'chase');
    } else if(name==='lights'){
      high=!high;
      if(vehicle.optics)vehicle.optics.setHighBeam(high);else for(const light of lights)light.intensity=high?250:145;
      mobile.setToggle('lights',high);
    } else if(name==='reset'){
      headLook.cancel();mobile.clear();
      physicsMonitor.event?.('car-reset');graphics.cameraCut?.();physics.reset();modes.reset(s);impacts.reset(s);world.snowTracks?.resetContact();animation.reset();view.reset();hud.reset();
    } else if(name==='cinematic'){
      prefs.set('hudVisible',!current.hudVisible);
    } else if(name==='sound'){
      prefs.set('muted',!current.muted);
    }
  }
  const actionKeys={...CABIN_KEYS,KeyC:'camera',KeyF:'lights',KeyR:'reset',KeyM:'sound',KeyH:'cinematic'};
  const keyAction=e=>{
    if(paused||e.repeat||e.isComposing||e.altKey||e.ctrlKey||e.metaKey||e.defaultPrevented||e.target?.closest?.('input,textarea,select,button,[contenteditable=true]'))return;
    const binding=driver.canonical(e.code);
    if(binding==='KeyQ'||binding==='KeyE'){e.preventDefault();physics.requestShift?.(binding==='KeyQ'?-1:1);return;}
    if(!binding&&e.code==='KeyK'){e.preventDefault();audio.stereo?.toggle();return;}
    if(!binding&&e.code==='KeyO'){e.preventDefault();musicPlayer?.openPanel();return;}
    const name=actionKeys[binding];if(name){e.preventDefault();action(name);}
  };
  addEventListener('keydown',keyAction,true);
  const crashDialog=document.querySelector('#drive-crash'),retryButton=document.querySelector('[data-crash-retry]'),restartButton=document.querySelector('[data-crash-start]'),menuButton=document.querySelector('[data-crash-menu]'),crashDetails=document.querySelector('[data-crash-details]'),crashSpeed=document.querySelector('[data-crash-speed]');
  if(crashDialog)crashDialog.hidden=true;
  let crashConfirmDown='',crashUIReady=false;
  function showCrashResults(alpha){
    if(!crashDialog)return;
    crashDialog.style?.setProperty?.('--crash-alpha',String(alpha));
    if(crashDialog.hidden){crashDialog.dataset.reaction='on';crashDialog.hidden=false;crashDialog.showModal?.();}
  }
  function settleCrashPresentation(){
    crashMotion.cancel({restoreVision:false});crashPresentationPending=false;
    if(!crash)return;
    showCrashResults(1);crashUIReady=true;
    if(retryButton)retryButton.disabled=false;if(restartButton)restartButton.disabled=false;if(menuButton)menuButton.disabled=false;
    if(crashDialog){delete crashDialog.dataset.reaction;crashDialog.style?.removeProperty?.('--crash-alpha');retryButton?.focus?.();}
    graphics.setPaused(true);
  }
  function endRun(hit){
    if(crash)return;
    const stats=modes.snapshot;
    crash={...hit,score:stats.total,time:Math.max(0,s.time-attemptTime),distance:Math.max(0,s.distance-attemptDistance)};
    document.body.dataset.crashed='on';crashConfirmDown='';crashUIReady=false;
    if(retryButton)retryButton.disabled=true;if(restartButton)restartButton.disabled=true;if(menuButton)menuButton.disabled=true;
    physicsMonitor.event?.('tree-impact',{speedKmh:hit.speed*3.6,tree:hit.tree.id,z:hit.z});
    // Persist a safe driven approach, not the wreck. No writes in explicit/test URLs.
    trip.save({...s,x:hit.retryPose.x,z:hit.retryPose.z,yaw:hit.retryPose.yaw},world,bodySnow,true);
    graphics.cameraCut?.();view.impact?.(Math.min(1,hit.speed/22));
    pauseGate.setUser(true);
    const crashSound=audio.playCrashImpact?.({speed:hit.speed,external:view.external})===true;
    physicsMonitor.event?.('crash-impact-audio',{played:crashSound,speedKmh:hit.speed*3.6});
    // Input, ordinary driving audio and physics are paused immediately. Allow only the
    // renderer to run the bounded post-impact reaction; no gameplay ticks.
    crashPresentationPending=!reducedMotion?.matches&&current.motion>0;
    if(crashPresentationPending){
      graphics.setPaused(false);
    }
    const km=(crash.distance/1000).toFixed(3).replace('.',','),score=n=>Math.round(n).toLocaleString('ru-RU');
    const stamp=`${Math.floor(crash.time/60)}:${String(Math.floor(crash.time%60)).padStart(2,'0')}.${String(Math.floor(crash.time*100)%100).padStart(2,'0')}`;
    if(crashDetails)crashDetails.textContent=(stats.mode==='drift'?`${score(crash.score)} очков · Рекорд ${score(stats.best)} / `:'')+`${km} км / ${stamp}`;
    if(crashSpeed)crashSpeed.textContent=`${Math.round(hit.speed*3.6)} км/ч при ударе`;
    // LCD throttles repaints by simulation time; the frozen zero-speed state
    // must be shown even if the previous driving update was just painted.
    tripDisplay?.update({...s,time:s.time+.25},current,audio.stereo,view.external,world.snowClimate,{left:cabinFrame?.left,right:cabinFrame?.right,high,engineWarm:bodySnow.state.engineWarm});
    phoneNav?.update({...s,time:s.time+.25},current,view.external);
    if(!crashPresentationPending)settleCrashPresentation();
  }
  function resumeRun(start=false){
    if(!crash||!crashUIReady)return false;
    const p=start?safeLanePose(world.roadProfile,station,-1):crash.retryPose;
    const time=s.time,distance=start?0:s.distance;
    // Stream the target before the suspension samples it; retain exact seed.
    world.update(p.z,time);world.snowTracks?.resetContact();
    if(!physics.restartAt({...p,time,distance}))return false; audio.stopCrashImpact?.();settleCrashPresentation();crashMotion.cancel();
    if(start){destination.set('endless',s);destination.set(current.routeMode,s);traffic.reset?.(current.trafficMode,time);}
    modes.reset(s);impacts.reset(s);attemptTime=s.time;attemptDistance=s.distance;
    animation.reset();view.reset();hud.reset();graphics.cameraCut?.();
    physicsMonitor.event?.(start?'run-restart':'turn-retry',{z:s.z});
    crash=null;pendingImpact=null;crashConfirmDown='';crashUIReady=false;delete document.body.dataset.crashed;
    if(crashDialog){if(crashDialog.open)crashDialog.close?.();crashDialog.hidden=true;}
    trip.save(s,world,bodySnow,true);
    pauseGate.setUser(false);return true;
  }
  const retryRun=()=>resumeRun(false),restartRun=()=>resumeRun(true),menuRun=()=>{if(resumeRun(true))panel.openPanel?.();},keepCrash=e=>e.preventDefault();
  retryButton?.addEventListener('click',retryRun);restartButton?.addEventListener('click',restartRun);menuButton?.addEventListener('click',menuRun);crashDialog?.addEventListener('cancel',keepCrash);
  const activation=e=>e.code==='Enter'||e.code==='NumpadEnter'||e.code==='Space';
  const crashKeyDown=e=>{
    if(!crash)return;
    if(['Escape','KeyR','KeyT','KeyQ'].includes(e.code)){
      e.preventDefault();e.stopImmediatePropagation();
      if(crashUIReady&&!e.repeat&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.isComposing){
        if(e.code==='KeyR')restartRun();else if(e.code==='KeyT')retryRun();else if(e.code==='KeyQ')menuRun();
      }return;
    }
    if((e.target===retryButton||e.target===restartButton||e.target===menuButton)&&activation(e)){
      if(!crashUIReady){e.preventDefault();e.stopImmediatePropagation();return;}
      if(e.repeat){e.preventDefault();e.stopImmediatePropagation();return;}crashConfirmDown=e.code;
    }
  };
  const crashKeyUp=e=>{if(crash&&(e.target===retryButton||e.target===restartButton||e.target===menuButton)&&activation(e)){if(crashConfirmDown!==e.code){e.preventDefault();e.stopImmediatePropagation();}crashConfirmDown='';}};
  addEventListener('keydown',crashKeyDown,true);addEventListener('keyup',crashKeyUp,true);
  const resize = () => {
    camera.aspect = innerWidth/Math.max(1,innerHeight);
    camera.updateProjectionMatrix();
    graphics.resize(innerWidth,innerHeight);
  };
  addEventListener('resize',resize);
  resize();
  const input = {throttle:false,brake:false,left:false,right:false,handbrake:false};
  let saveAvailable=trip.available;const tripStatus=document.querySelector('[data-trip-status]');
  function updateTripStatus(){if(tripStatus)tripStatus.textContent=practice?'Тестовый маршрут 2.0 · 1012 · обычная поездка не сохраняется.':!trip.policy.enabled?'Этот маршрут по ссылке не изменяет обычное сохранение.':trip.available?'Поездка сохраняется на устройстве. После перезагрузки машина остановится на сохранённом месте.':'Сохранение на устройстве недоступно.';}
  await graphics.start(scene,camera,(dt,wallDt=dt) => {
    if(crash){
      if(crashMotion.active){
        const reaction=crashMotion.step(wallDt);
        if(reaction.ui)showCrashResults(reaction.fade);
        if(!reaction.active)settleCrashPresentation();
      }
      return;
    }
    if(paused)return;
    const pad=fixed||route?null:gamepad.poll(driver);
    if(paused)return; // A polled detach may have interrupted this very frame.
    if(pad?.shiftRequest)physics.requestShift?.(pad.shiftRequest);
    if(firstResumedFrame){dt=0;wallDt=0;firstResumedFrame=false;}
    const driveKeys=driver.customized?driver.mapped(keys,current.keyboard,mappedKeys):mapDriveKeys(keys,current.keyboard,mappedKeys);
    mergeDriveInput(input,driveKeys,mobile.state);mixGamepad(input,driveKeys,mobile.state,pad);
    input.countersteerEffort=driver.counterBoost;
    input.steeringResponse=current.steeringResponse;
    input.controlProfile=current.controlProfile;for(const key of CONTROL_TUNING_KEYS)input[key]=current[key];
    input.physicsProfile=resolvePhysicsProfile(current);input.transmissionMode=current.transmissionMode;
    input.snowSetup=current.snowSetup;
    input.stabilityMode=current.stabilityMode;
    if(route&&input.throttle)route(input,s,world.curve);
    fixture?.input?.(input,s,world.curve);
    input.engineOn=cabin.state.ignitionOn;
    const qaActive=physicsMonitor.enabled;
    const physicsStart=qaActive?performance.now():0;
    physics.update(wallDt,input);
    if(pendingImpact){const hit=pendingImpact;pendingImpact=null;endRun(hit);}
    if(qaActive)physicsMonitor.phase('physics',performance.now()-physicsStart);
    vehicle.cabinSurfaces?.setWinterState?.(world.snowClimate,cabin.state.defrost?bodySnow.state.engineWarm:0);
    graphics.setMotion?.(s.speed);
    const cab=cabinFrame=cabin.sample(motion.time);vehicle.instruments?.setContext?.({left:cab.left,right:cab.right,high,engineWarm:bodySnow.state.engineWarm});animation.update(dt,motion,cab.wiper);
    vehicle.cabinLamps?.set(cab.left,cab.right,cabin.state.brightness,cab.domeLight,cabin.state.ignitionOn);showCabin(cab,s);
    vehicle.cabinWindows?.set(cab.windowDriver??0,cab.windowPassenger??0);
    const windowsOpen=((cab.windowDriver??0)+(cab.windowPassenger??0))*.5;
    acousticContext.windowOpen=windowsOpen;acousticContext.windowDriver=cab.windowDriver??0;acousticContext.windowPassenger=cab.windowPassenger??0;acousticContext.windowMotion=cab.windowMovement??0;acousticContext.windowMotionDriver=cab.windowMotionDriver??0;acousticContext.windowMotionPassenger=cab.windowMotionPassenger??0;acousticContext.washerActive=!!cab.washerActive;
    acousticContext.signalActive=cabin.state.signal!=='off';acousticContext.signalPulse=cab.left||cab.right;
    const bass=audio.stereo?.update(dt,view.external,windowsOpen)??0;
    headLook.reconcile();view.update(dt,driveKeys,reducedMotion?.matches?0:bass);
    if(crashPresentationPending){
      crashPresentationPending=false;
      if(!crashMotion.begin({severity:Math.min(1,crash.speed/22),external:view.external,enabled:!reducedMotion?.matches&&current.motion>0,state:s}))settleCrashPresentation();
    }
    const worldStart=qaActive?performance.now():0;
    world.update(s.z,s.time);
    if(qaActive)physicsMonitor.phase('world',performance.now()-worldStart);
    if (weatherQuality !== graphics.quality) {
      weatherQuality = graphics.quality;
      world.setQuality?.(graphics.quality);
      const far=world.renderDistance?.(graphics.quality);if(far&&camera.far!==far){camera.far=far;camera.updateProjectionMatrix();}
      bodySnow.setQuality(weatherQuality);
    }
    const effectQ=graphics.effectsQuality??graphics.quality;
    if(effectQ!==effectsQuality){
      effectsQuality=effectQ;world.setEffectsQuality?.(effectQ);vehicle.optics?.setQuality(effectQ);
      weather.setQuality?.(({eco:'low',balanced:'medium',high:'high'})[effectQ]??'medium');contactSnow.setQuality(effectQ);
    }
    vehicle.optics?.setOccluders?.(world.shadowOccluders?.()??[]);
    vehicle.cabinSurfaces?.setQuality?.(graphics.passQuality??graphics.quality,view.external);
    vehicle.cabinSurfaces?.updateBounce?.(dt);
    tripDisplay?.update(s,current,audio.stereo,view.external,world.snowClimate,{left:cab.left,right:cab.right,high,engineWarm:bodySnow.state.engineWarm});
    phoneNav?.update(s,current,view.external);
    acousticContext.traffic=trafficView.update(motion,effectQ);
    destination.update(s);
    // Synchronize this before the first weather tick, including fixture prime and live toggles.
    scene.userData.particleShutter=!!current.motionBlur&&current.motion>0&&!reducedMotion?.matches;
    weather.update(dt,car,s,camera);
    contactSnow.update(dt,car,s,camera);
    hud.update(dt,s,graphics.domElement.dataset.fps);
    if(!crash)trip.save(s,world,bodySnow);
    if(trip.available!==saveAvailable){saveAvailable=trip.available;updateTripStatus();}
    const climate=world.snowClimate;
    acousticContext.windRelativeSpeed=Math.hypot(climate.windX-s.vx,climate.windZ-s.vz);
    acousticContext.gust=climate.gust;
    acousticContext.wetness=vehicle.cabinSurfaces?.winterWetness??0;
    acousticContext.wiperActive=cab.wiper.active;
    acousticContext.wiperPhase=cab.wiper.progress;
    acousticContext.wiperMotion=cab.wiper.motion;
    if(!crash)audio.update(dt,s,view.external,acousticContext);
    if(engineSource!==audio.engineSource){engineSource=audio.engineSource;document.body.dataset.engineVoice=engineSource;}
    if(engineBank!==audio.engineBank){engineBank=audio.engineBank;document.body.dataset.engineBank=engineBank;}
    if (audioStatus !== audio.status) {
      audioStatus = audio.status;
      document.body.dataset.audio = audioStatus;
    }
  });
  if(status.hidden){startupMark('first-playable');mobile.ready();panel.ready();musicPlayer?.ready();pauseGate.ready();}
  // New trip is explicit. If browser storage refuses deletion, start on an
  // isolated URL instead of loading the previous checkpoint again.
  const newTrip=document.querySelector('[data-trip-new]');
  let confirmUntil=0,confirmTimer=null;
  const resetConfirm=()=>{confirmUntil=0;if(newTrip)newTrip.textContent='Новая поездка';};
  const startNewTrip=()=>{
    const now=performance.now();
    if(confirmUntil===0||now>confirmUntil){confirmUntil=now+6000;newTrip.textContent='Подтвердить сброс';clearTimeout(confirmTimer);confirmTimer=setTimeout(resetConfirm,6000);return;}
    const cleared=trip.clear();trip.disable();clearTimeout(confirmTimer);
    const url=new URL(location.href);if(trip.policy.enabled&&!cleared)url.searchParams.set('newTrip','1');
    if(url.href===location.href)location.reload();else location.replace(url.href);
  };
  if(newTrip){newTrip.addEventListener('click',startNewTrip);newTrip.disabled=!status.hidden;}
  updateTripStatus();
  const saveOnHide=()=>{if(document.hidden){if(crash){audio.stopCrashImpact?.();settleCrashPresentation();}else trip.save(s,world,bodySnow,true);}};
  document.addEventListener('visibilitychange',saveOnHide);
  const onPageHide=(event) => {if(crash){audio.stopCrashImpact?.();settleCrashPresentation();}
    if(!crash)trip.save(s,world,bodySnow,true);
    if (event.persisted) return;
    removeEventListener('pagehide',onPageHide);
    document.removeEventListener('visibilitychange',saveOnHide);newTrip?.removeEventListener('click',startNewTrip);clearTimeout(confirmTimer);
    retryButton?.removeEventListener('click',retryRun);restartButton?.removeEventListener('click',restartRun);menuButton?.removeEventListener('click',menuRun);crashDialog?.removeEventListener('cancel',keepCrash);if(crashDialog?.open)crashDialog.close?.();removeEventListener('keydown',crashKeyDown,true);removeEventListener('keyup',crashKeyUp,true);
    reducedMotion?.removeEventListener?.('change',motionPreferenceChange);pauseGate.dispose();stopDriver();driverEditor.dispose();headLook.dispose();physicsMonitor.dispose();musicPlayer?.dispose();panel.dispose();unwatch();mobile.dispose();stopKeyboard?.();removeEventListener('keydown',ignoreRepeat,true);removeEventListener('keyup',clearIgnore,true);removeEventListener('keydown',keyAction,true);removeEventListener('resize',resize);
    trafficView.dispose();vehicle.arms?.dispose?.();vehicle.driverBody?.dispose?.();vehicle.cabinLamps?.dispose();vehicle.cabinWindows?.dispose?.();audio.dispose();mirrors.dispose();vehicle.optics?.dispose();bodySnow.dispose();contactSnow.dispose();vehicle.cabinSurfaces?.dispose();
    tripDisplay?.dispose();phoneNav?.dispose();
    graphics.dispose();
    world.dispose?.();
    weather.dispose?.();
  };
  addEventListener('pagehide',onPageHide);
}
