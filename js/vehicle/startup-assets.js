// Only the selected BMW and (when actually visible) the driver rig. Fetch
// and decode each GLB once. Early parsing overlaps renderer initialization
// without creating a renderer, touching a GPU target or choosing a backend.
const carFiles=Object.freeze({m5:'assets/models/2009_bmw_m5_e60.glb',m2:'assets/models/2019_bmw_m2_competition.glb'});
const handFile='assets/models/driving-hand-skeletal.glb';
const mark=name=>{try{globalThis.performance?.mark?.(name);}catch{/* measurement only */}};
export function startVehicleDownloads(id, base, fetcher=globalThis.fetch, signal,{eagerHands=true}={}){
  if(!Object.hasOwn(carFiles,id))throw Error('Unknown vehicle at startup');
  const selected=carFiles[id],jobs=new Map();
  function get(path){
    let record=jobs.get(path);if(record)return record;
    const url=new URL(path,base);record={url,bytes:null,parsed:null};jobs.set(path,record);
    const role=path===selected?'body':'hands';
    record.bytes=Promise.resolve().then(()=>{mark('nd:fetch:'+role+':start');return fetcher(url.href,{credentials:'same-origin',signal,priority:path===selected?'high':'low'});}).then(response=>{
      if(!response.ok)throw Error('Не удалось загрузить '+path.split('/').pop()+' (HTTP '+response.status+').');
      return response.arrayBuffer();
    }).then(data=>{mark('nd:fetch:'+role+':end');return data;});
    // Optional work may finish/fail before the scene is assembled. Preserve
    // exactly that failure for the caller; never silently start a second fetch.
    record.bytes.catch(()=>{});return record;
  }
  function parse(path,loader){
    const job=get(path),role=path===selected?'body':'hands';
    if(!job.parsed){
      job.parsed=job.bytes.then(data=>{if(signal?.aborted)throw signal.reason??Error('Aborted');mark('nd:decode:'+role+':start');return loader.parseAsync(data,new URL('./',job.url).href);}).then(gltf=>{mark('nd:decode:'+role+':end');return gltf;});
      job.parsed.catch(()=>{});job.bytes=null;
    }
    return job.parsed;
  }
  get(selected);if(eagerHands)get(handFile);
  return {id,eagerHands,
    // Start the critical decode before the session awaits renderer init. A
    // fixed QA capture may opt out so its loading-manager barrier is unchanged.
    prime(loader){if(signal?.aborted)return;parse(selected,loader);if(eagerHands)parse(handFile,loader);},
    wrap(loader){return {loadAsync(path){if(signal?.aborted)return Promise.reject(signal.reason??Error('Aborted'));return path===selected||path===handFile?parse(path,loader):loader.loadAsync(path);}};}
  };
}

// A stable interface for the camera, vehicle animation and paddle handoff.
// Hidden means no download, no decode, no skeleton or sleeve update. A
// requested rig is constructed once, posed at the actual current wheel and
// paddle state before reveal, and can never reveal stale work after dispose.
export function deferredDriverArms(load){
  let rig=null,pending=null,visible=false,disposed=false,failed=false;
  let latestAngle=0,latestState=null,latestArcade=false,latestGloves=false,paddleLeft=0,paddleRight=0,paddleContacts=null;
  function ensure(){
    if(pending||disposed||failed)return pending;
    pending=Promise.resolve().then(()=>disposed?null:load()).then(value=>{
      if(disposed){value?.pivot?.removeFromParent?.();return null;}
      if(!value?.pivot){failed=true;return null;}rig=value;
      rig.pivot.visible=false;api.onReady?.(rig);rig.setGloves?.(latestGloves);
      if(paddleContacts)rig.updatePaddles?.(paddleLeft,paddleRight,paddleContacts);
      rig.update?.(latestAngle,0,latestState,latestArcade);
      rig.pivot.visible=visible;
      return rig;
    }).catch(error=>{failed=true;console.warn('[NightDrive] deferred driver rig unavailable:',error);return null;});
    return pending;
  }
  const pivot={get visible(){return visible;},set visible(next){visible=Boolean(next);if(rig){
    if(visible){if(paddleContacts)rig.updatePaddles?.(paddleLeft,paddleRight,paddleContacts);rig.update?.(latestAngle,0,latestState,latestArcade);}rig.pivot.visible=visible;
  }else if(visible)ensure();}};
  const api={pivot,get crashRig(){return visible?rig:null;},get source(){return rig?.source??(failed?'unavailable':'deferred');},get ready(){return pending;},
    update(angle,dt,state,arcade=false){latestAngle=angle;latestState=state;latestArcade=arcade;if(rig&&visible)rig.update?.(angle,dt,state,arcade);},
    setGloves(enabled){latestGloves=enabled===true;rig?.setGloves?.(latestGloves);},
    updatePaddles(left,right,contacts){paddleLeft=left;paddleRight=right;paddleContacts=contacts;if(rig&&visible)rig.updatePaddles?.(left,right,contacts);},
    readout(){return rig?.readout?.()??null;},paddleDiagnostics(){return rig?.paddleDiagnostics?.()??null;},
    reset(){latestAngle=0;latestState=null;latestArcade=false;paddleLeft=paddleRight=0;paddleContacts=null;rig?.reset?.();},
    dispose(){disposed=true;visible=false;if(rig){rig.pivot.visible=false;rig.dispose?.();rig.pivot.removeFromParent?.();rig=null;}latestState=paddleContacts=null;}
  };
  return api;
}
