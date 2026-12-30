import * as T from 'three';
import {createSnowOptics} from './snow-optics.js';
import {createDrawSpace} from '../render/draw-space.js';
import {createNightAir} from './night-air.js';
import {roadProfile,createRoadProfile} from './road-shape.js';
import {createSnowClimate} from './snow-state.js';
import {createSnowTracks} from './snow-tracks.js';
import {roadMaterials,makeSurface,makeSnowMarkers,createCockpitSnowMask} from './road-surface.js';
import {forestPrototypes,makeForest,makeHorizonForest} from './forest.js';
import {lampKit,makeLamp,makeHorizonLamp,lampLights} from './road-lighting.js';
import {createWorldStream,createStreamLookahead,CELL_LENGTH,NEAR_COUNT,HORIZON_COUNT,visualStationSpacing} from './world-stream.js';
import {createWeatherState} from './weather-state.js';
import {createTripAtmosphere} from './travel-weather.js';
import {batchHorizon} from './horizon-batches.js';
import {createLandmarkKit,createLandmarkPool} from './landmarks.js';

const LENGTH=CELL_LENGTH,COUNT=NEAR_COUNT,FAR=HORIZON_COUNT;
export function createWorld(scene,options={}) {
  const profile=options.profile??(options.seed!==undefined||options.roadVersion>=2?createRoadProfile(options.seed??roadProfile.seed,{version:options.roadVersion,startGrid:options.startGrid}):roadProfile);
  const {curve,roadHeight,elevation,roadHalfWidth,roadBank,seed}=profile;
  const drawSpace=options.floatingOrigin?createDrawSpace(scene):null;
  const stream=createWorldStream({length:LENGTH,nearCount:COUNT,horizonCount:FAR});
  const weather=createWeatherState(seed),tripAir=createTripAtmosphere(options.atmosphere),currentWeather={},snowSample={};
  const weatherAt=(t,z,out={})=>tripAir.apply(weather.at(t,z,out));
  const climate=createSnowClimate(options.snowClimate),tracks=createSnowTracks({tileLength:LENGTH,tileCount:COUNT,profile});
  climate.update(0,0,weatherAt(0,0,snowSample));
  const cockpitMask=createCockpitSnowMask();
  const optics=createSnowOptics(),air=createNightAir(scene),mats=roadMaterials(optics,options.assetBase,tracks,air.exteriorDiffuse,cockpitMask,profile.version>=3),trees=forestPrototypes(air.exteriorDiffuse,profile.version>=3),kit=lampKit(profile.version);
  const lights=lampLights(scene,LENGTH,profile),ring=new T.Group();ring.name='Winter road • streaming ring';scene.add(ring);
  const farRing=new T.Group();farRing.name='Winter road • horizon ring';scene.add(farRing);
  const landmarkKit=createLandmarkKit(profile.version),landmarks=createLandmarkPool(scene,landmarkKit,LENGTH,profile,Math.ceil((COUNT+2*FAR)/17)+2);
  air.setLamps(lights.lights);optics.setStreetLights(lights.lights);
  const markers=makeSnowMarkers(optics,COUNT,LENGTH,profile);scene.add(markers.mesh);
  const slots=Array.from({length:COUNT},()=>{
    const node=new T.Group(),road=makeSurface(true,LENGTH,mats.road,{profile,tracks}),ground=makeSurface(false,LENGTH,mats.ground,{profile,tracks});
    const forest=makeForest(trees,LENGTH,profile),lamp=makeLamp(kit,LENGTH,profile);
    node.add(road.mesh,ground.mesh,forest.near,forest.far,lamp.group,forest.understory,forest.card);ring.add(node);
    return {cell:null,node,road,ground,forest,lamp};
  });
  const horizon=Array.from({length:2*FAR},()=>{
    const node=new T.Group(),road=makeSurface(true,LENGTH,mats.road,{profile,rows:4,tracks,trackEnabled:false}),ground=makeSurface(false,LENGTH,mats.ground,{profile,rows:4,tracks,trackEnabled:false});
    road.mesh.name='Horizon road ribbon';ground.mesh.name='Horizon snow floor';
    const forest=makeHorizonForest(trees,LENGTH,profile),lamp=makeHorizonLamp(kit,profile);
    node.add(road.mesh,ground.mesh,...forest.nodes,lamp.group);node.visible=false;farRing.add(node);
    return {cell:null,ready:false,node,road,ground,forest,lamp};
  });
  const activeFar=new Map(),batches=batchHorizon(scene,horizon,LENGTH,kit);
  const previousRender=scene.onBeforeRender,frustum=new T.Frustum(),vp=new T.Matrix4();
  const physicalFrustum=new T.Frustum(),authoredVP=new T.Matrix4();
  scene.onBeforeRender=function(renderer,scene,camera,...args){
    previousRender.call(this,renderer,scene,camera,...args);
    vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(vp,camera.coordinateSystem,camera.reversedDepth);
    let treeFrustum=frustum;
    if(scene.userData.ndActiveOrigin){
      authoredVP.multiplyMatrices(vp,scene.matrixWorld);
      physicalFrustum.setFromProjectionMatrix(authoredVP,camera.coordinateSystem,camera.reversedDepth);treeFrustum=physicalFrustum;
    }
    for(const slot of slots){
      slot.forest.cull(treeFrustum);
      // Per-camera range: invisible shoulder halves do not submit any
      // triangles, including main, live reflections and chase/head-look.
      slot.road.cull(frustum);slot.ground.cull(frustum);
    }
    for(const slot of horizon)if(slot.node.visible&&slot.forest.nodes[0].visible)slot.forest.cull(treeFrustum);
    batches.cull(frustum);
  };
  let quality=['eco','balanced','high'].includes(options.initialQuality)?options.initialQuality:'balanced',previousPlan=null,remaps=0,nearRemaps=0,farRemaps=0,lastRemapMs=0,maxRemapMs=0;
  let station=0,pendingFar=0,lastFarPrepMs=0,maxFarPrepMs=0,idleId=null,disposed=false;
  const shadowColumns=[],desiredSet=new Set(),freeSlots=[],nearbyCols=[];
  const now=()=>globalThis.performance?.now?.()??Date.now();
  const lookahead=createStreamLookahead();let deferredFrames=0;
  const drawReach=()=>quality==='eco'?380:quality==='high'?660:570;
  // Only ready geometry in the draw envelope is mandatory. Up to two
  // extra cells can be predicted ahead without spending cold-start time
  // on the unrendered portion of the fixed safety pool.
  const prefetchReach=()=>drawReach()+Math.min(40,lookahead.values().lookaheadM*.6);
  optics.setQuality(quality);lights.setQuality?.(quality);air.setQuality?.(quality);
  function place(slot,cell){
    slot.cell=cell;const z0=cell*LENGTH;slot.node.position.z=z0;
    if(slot.ready===undefined)tracks.bindCell(cell);
    slot.road.place(z0);slot.ground.place(z0);slot.forest.place(cell,z0);slot.lamp.place(cell,z0);
    slot.lamp.setQuality?.(quality);
  }
  function prepareFar(maxDistance=Infinity){
    if(!pendingFar||disposed)return false;
    let choice=null,rank=Infinity;
    for(const slot of horizon){
      if(slot.cell===null||slot.ready)continue;
      const delta=slot.cell*LENGTH-station;if(Math.abs(delta)>maxDistance)continue;
      const d=lookahead.priority(delta);if(d<rank){choice=slot;rank=d;}
    }
    if(!choice)return false;
    const started=now();place(choice,choice.cell);choice.ready=true;pendingFar--;farRemaps++;
    lastFarPrepMs=now()-started;lookahead.measured(lastFarPrepMs);maxFarPrepMs=Math.max(maxFarPrepMs,lastFarPrepMs);return true;
  }
  function idlePrepare(){
    if(disposed||idleId!==null||!pendingFar||typeof globalThis.requestIdleCallback!=='function')return;
    let timeout=700,eligible=false;
    const reach=drawReach(),prefetch=prefetchReach();
    for(const slot of horizon)if(slot.cell!==null&&!slot.ready&&Math.abs(slot.cell*LENGTH-station)<=prefetch){
      eligible=true;timeout=Math.min(timeout,lookahead.deadline(slot.cell*LENGTH-station,reach-20));
    }
    if(!eligible)return;
    idleId=globalThis.requestIdleCallback(deadline=>{
      idleId=null;if(disposed)return;
      if(deadline.timeRemaining()>lookahead.spare()||deadline.didTimeout)prepareFar(prefetchReach());
      idlePrepare();
    },{timeout});
  }
  function applyLods(z){
    for(const slot of slots){
      const distance=Math.abs(z-slot.cell*LENGTH);
      slot.forest.lod(distance,quality);slot.road.lod(distance,quality);slot.ground.lod(distance,quality);
    }
    const reach=drawReach();
    // Atomic: a newly visible cell or a higher quality selection is
    // prepared before its visibility bit is enabled; no hole at the edge.
    while(prepareFar(reach)){}
    for(const slot of horizon){
      const distance=Math.abs(z-slot.cell*LENGTH);slot.node.visible=slot.ready&&distance<=reach;
      if(slot.node.visible)slot.forest.lod(distance,quality);
    }
    batches.sync(drawSpace?.originZ??0);
  }
  function update(z,time) {
    if(disposed||!Number.isFinite(z))return;station=z;drawSpace?.choose(z);
    if(Number.isFinite(time)){
      weatherAt(time,z,currentWeather);
      lookahead.observe(z,time,currentWeather.visibility);
      air.update(time,currentWeather,elevation(z));trees.setWind(time,currentWeather);
    }
    const plan=stream.update(z);
    if(plan!==previousPlan){
      deferredFrames=0;
      const start=now(),jump=!previousPlan||Math.abs(plan.centre-previousPlan.centre)>1;previousPlan=plan;remaps++;
      // Near and horizon cells are disjoint and every shared edge has the
      // identical analytic profile. Collision queries are available before
      // rendering; only newly exposed pooled slots rebuild geometry.
      for(const cell of plan.near){
        const slot=slots[((cell%COUNT)+COUNT)%COUNT];
        if(slot.cell!==cell){place(slot,cell);nearRemaps++;}
      }
      desiredSet.clear();for(const cell of plan.far)desiredSet.add(cell);
      freeSlots.length=0;
      for(const [cell,slot] of activeFar){
        if(!desiredSet.has(cell)){
          activeFar.delete(cell);if(!slot.ready)pendingFar--;
          slot.cell=null;slot.ready=false;slot.node.visible=false;
        }
      }
      for(const slot of horizon)if(slot.cell===null)freeSlots.push(slot);
      for(const cell of plan.far){
        if(activeFar.has(cell))continue;
        const slot=freeSlots.pop();slot.cell=cell;slot.ready=false;slot.node.visible=false;
        slot.node.position.z=cell*LENGTH;activeFar.set(cell,slot);pendingFar++;
      }
      // Build the fog-visible envelope immediately; far horizon cells behind
      // dense winter fog fill lazily via idle/per-frame prep for faster startup.
      const eagerReach=Math.min(drawReach(),260);
      while(prepareFar(eagerReach)){}
      if(!jump)idlePrepare();
      landmarks.update(plan);markers.place(plan.lo);
      shadowColumns.length=0;
      const station=plan.centre*LENGTH,originX=curve(station);nearbyCols.length=0;
      for(const slot of slots){if(Math.abs(slot.cell-plan.centre)>3)continue;
        for(const column of slot.forest.shadowOccluders())nearbyCols.push(column);
        for(const column of slot.lamp.shadowOccluders())nearbyCols.push(column);
      }
      nearbyCols.sort((a,b)=>(a.x-originX)**2+(a.z-station)**2-((b.x-originX)**2+(b.z-station)**2));
      for(const column of nearbyCols.slice(0,32))shadowColumns.push(column);
      lights.setOccluders?.(shadowColumns);
      lastRemapMs=now()-start;maxRemapMs=Math.max(maxRemapMs,lastRemapMs);
    }else if(pendingFar){
      // Safari/continuous busy frames have no idle time: prepare at most
      // one far cell on a frame without a detailed near remap.
      // A scheduler with no real idle slice must not accumulate debt into
      // the next near-cell boundary. Give it at most two render frames;
      // the >640 m buffer exceeds that at all supported road speeds.
      if(typeof globalThis.requestIdleCallback!=='function'||++deferredFrames>=2)prepareFar(prefetchReach());
      idlePrepare();
    }
    applyLods(z);lights.update(z);optics.update();
  }
  update(Number.isFinite(options.startZ)?options.startZ:0,Number.isFinite(options.startTime)?options.startTime:0);
  function sampleSnowContact(x,z,out={}){
    const q=tracks.offset(x,z);out.offset=q;return tracks.physical(q,z,out);
  }
  function treeColliders(z,range=8,out=[]){
    out.length=0;if(!Number.isFinite(z)||!Number.isFinite(range)||range<0)return out;
    // The streamed detailed ring already owns every populated near tree.
    // Culling is camera-dependent, so do not make a trunk non-solid solely
    // because it happens to be behind the driver's current viewing direction.
    for(const slot of slots)if(slot.cell!==null&&Math.abs(z-slot.cell*LENGTH)<=range+LENGTH*.5)
      slot.forest.appendTrunks(z,range,out);
    return out;
  }
  function advanceSnow(_dt,s){
    // This is invoked by the fixed-step solver, never by world.update/render.
    climate.update(s.time,s.z,weatherAt(s.time,s.z,snowSample));
    return tracks.advance(s.time,s,climate.state);
  }
  return {seed,roadVersion:profile.version??1,curve,roadHeight,roadHalfWidth,elevation,roadBank,roadProfile:profile,packedSnow:tracks.packed,
    snowClimate:climate.state,snowTracks:tracks,advanceSnow,sampleSnowContact,treeColliders,reflectionMaterial:air.reflectionMaterial,
    groundHeight:(x,z)=>roadHeight(tracks.offset(x,z),z),
    update,weatherAt,setTripAtmosphere:tripAir.set,saveTripAtmosphere:tripAir.save,get weatherState(){return currentWeather;},setSnowLights:optics.setLights,setCockpitSnowMask:cockpitMask.set,shadowOccluders:()=>shadowColumns,
    setVehicleOccluder(body,vehicleId){lights.setVehicle(body,vehicleId);const headlights=[];
      body?.traverse(o=>{if(o.isSpotLight&&headlights.length<2)headlights.push(o);});optics.setLights(headlights);},
    setEffectsQuality(q){lights.setQuality?.(q);for(const slot of slots)slot.lamp.setQuality?.(q);},
    setQuality(value){if(value===quality)return;quality=value;optics.setQuality(value);lights.setQuality?.(value);air.setQuality?.(value);for(const slot of slots)slot.lamp.setQuality?.(value);if(previousPlan)applyLods(station);},
    renderDistance(q=quality){return q==='eco'?360:q==='high'?640:550;},
    diagnostics(){const p=stream.current;return {seed,roadVersion:profile.version??1,preload:lookahead.values(),batches:batches.diagnostics,nearCells:slots.length,horizonCells:horizon.length,visibleHorizon:horizon.filter(s=>s.node.visible).length,
      landmarks:landmarks.count(),centre:p?.centre,visibleMin:p?.visibleMin,visibleMax:p?.visibleMax,
      remaps,nearRemaps,farRemaps,pendingFar,preparedHorizon:horizon.length-pendingFar,lastRemapMs,maxRemapMs,lastFarPrepMs,maxFarPrepMs,visualStationSpacingM:visualStationSpacing(station-(drawSpace?.originZ??0)),originZ:drawSpace?.originZ??0,originEpoch:drawSpace?.epoch??0};},
    dispose(){
      disposed=true;if(idleId!==null)globalThis.cancelIdleCallback?.(idleId);idleId=null;
      scene.onBeforeRender=previousRender;
      drawSpace?.dispose();batches.dispose();markers.dispose();lights.dispose();air.dispose();optics.dispose();tracks.dispose();scene.remove(ring,farRing);
      landmarks.dispose();landmarkKit.dispose();activeFar.clear();
      for(const s of slots){s.road.mesh.geometry.dispose();s.ground.mesh.geometry.dispose();
        s.forest.near.dispose();s.forest.far.dispose();s.forest.card.dispose();s.forest.understory.dispose();s.lamp.geom.dispose();}
      for(const s of horizon){s.road.mesh.geometry.dispose();s.ground.mesh.geometry.dispose();s.forest.dispose();}
      for(const m of Object.values(mats)){m.map?.dispose();m.normalMap?.dispose();m.bumpMap?.dispose();m.aoMap?.dispose();if(m.roughnessMap!==m.aoMap)m.roughnessMap?.dispose();m.dispose();}
      for(const o of Object.values(kit))o.dispose();
      trees.dispose();
    }
  };
}
