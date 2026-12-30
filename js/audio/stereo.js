// A single streaming decoder feeds the cabin speakers, a mono subwoofer and
// its actual signal meter. Local File handles and ObjectURLs never leave this
// tab; selected File bytes persist only in same-origin IndexedDB, never upload.
const clamp=(v,l=0,h=1)=>Math.max(l,Math.min(h,v));
const finite=(v,f=0)=>Number.isFinite(v)?v:f;
const mix=(a,b,t)=>a+(b-a)*t;
export const STEREO_BANDS=Object.freeze([
  Object.freeze({key:'eq80',frequency:80}),Object.freeze({key:'eq250',frequency:250}),
  Object.freeze({key:'eq1000',frequency:1000}),Object.freeze({key:'eq3150',frequency:3150}),
  Object.freeze({key:'eq10000',frequency:10000})
]);
const REPEAT=new Set(['all','one','off']);
const AUDIO_EXT=/\.(mp3|wav|flac|ogg|aac|m4a|opus|webm|aif|aiff)$/i;
const isAudio=file=>!!file&&Number.isFinite(file.size)&&file.size>0&&typeof file.name==='string'&&(/^audio\//i.test(String(file.type))||AUDIO_EXT.test(file.name));
const fileTitle=file=>file.name.replace(/\.[^.]+$/,'').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,128)||'Мой трек';

const DB_NAME='nightdrive.music.v1', STORE_NAME='playlist', QUEUE_KEY='local';
// One atomic structured-clone record for files + their order/selection. No
// FileReader/base64/localStorage copies, no file path permissions or server.
// A failed quota/write leaves the in-memory playlist playable, with honest UI.
export function createLocalPlaylistStore(host){
  let opening=null,db=null,closed=false;
  const open=()=>{
    if(closed)return Promise.reject(Error('closed playlist storage'));
    if(!opening)opening=new Promise((resolve,reject)=>{
      let req;try{req=host.indexedDB.open(DB_NAME,1);}catch(e){reject(e);return;}
      req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains(STORE_NAME))d.createObjectStore(STORE_NAME);};
      req.onerror=()=>reject(req.error??Error('playlist storage unavailable'));
      req.onblocked=()=>reject(Error('playlist storage blocked'));
      req.onsuccess=()=>{db=req.result;if(closed){db.close();reject(Error('closed playlist storage'));return;}db.onversionchange=()=>{db.close();closed=true;};resolve(db);};
    }).catch(e=>{opening=null;throw e;});
    return opening;
  };
  async function transaction(mode,op){
    const d=await open();return new Promise((resolve,reject)=>{
      let tx,req,result;try{tx=d.transaction(STORE_NAME,mode);req=op(tx.objectStore(STORE_NAME));}catch(e){reject(e);return;}
      req.onsuccess=()=>{result=req.result;};
      req.onerror=()=>reject(req.error??Error('playlist request failed'));
      tx.oncomplete=()=>resolve(result);tx.onerror=tx.onabort=()=>reject(tx.error??Error('playlist transaction failed'));
    });
  }
  return {load:()=>transaction('readonly',s=>s.get(QUEUE_KEY)),save:record=>transaction('readwrite',s=>s.put(record,QUEUE_KEY)),close(){closed=true;db?.close();}};
}
function restoredQueue(record,host){
  if(!record||record.version!==1||!Array.isArray(record.tracks))return null;
  const tracks=record.tracks.flatMap(item=>{
    if(item?.demo===true)return [];
    const blob=item?.file;
    if(!blob||!(blob.size>0)||typeof item.name!=='string')return [];
    let file=blob;
    // Chromium preserves File; older stores may return Blob. Restore its
    // original filename explicitly instead of trusting arbitrary metadata.
    if(typeof file.name!=='string'&&typeof host.File==='function')try{file=new host.File([blob],item.name,{type:blob.type??''});}catch{return [];}
    if(!isAudio(file))return [];
    return [{file,title:fileTitle(file)}];
  });
  return {tracks,index:tracks.length?clamp(Math.trunc(finite(record.index)),0,tracks.length-1):0};
}

// All parameters are finite and bounded even when an older preference object
// is passed. Positive balance/fader = right/rear; the mono sub stays centred.
// The fader uses complementary direct gains and a small rear reflection, not
// four independent copies of full PCM or a large impulse-response buffer.
export function stereoTuning(p={},outside=false,master=0,windowsOpen=0,sampleRate=48000){
  const eq=STEREO_BANDS.map(({key})=>clamp(finite(p[key]),-12,12));
  const openness=clamp(finite(windowsOpen)),closed=1-openness;
  const nyquist=clamp(finite(sampleRate,48000)*.46,2000,20000);
  const fader=clamp(finite(p.musicFader)/100,-1,1);
  // Prevent a user boost from clipping the music bus before the shared soft
  // limiter, while leaving zero-EQ playback at its original gain.
  const headroom=10**(-Math.max(0,...eq)/20);
  const amount=clamp(finite(p.subwoofer,60)/100),volume=clamp(finite(p.musicVolume,58)/100);
  const rattle=clamp(finite(p.musicRattle,24)/100),response=clamp(finite(p.musicResponse,50)/100),resonance=clamp(finite(p.musicResonance,45)/100),reflection=clamp(finite(p.musicReflection,32)/100);
  return {eq,subCutoff:clamp(finite(p.subCutoff,88),50,140),subGain:2.1*amount,
    balance:clamp(finite(p.musicBalance)/100,-1,1),front:(1-fader)*.5,rear:(1+fader)*.5,
    rearCutoff:Math.min(nyquist,7900+2600*openness),reflectionGain:(outside?.044:.172)*reflection*closed,
    resonanceDb:(outside?.78:4.89)*resonance*closed,rattleGain:.22*rattle*closed*(outside?.33:1),
    attack:20+52*response,release:5+10*response,vibrationGain:.76+rattle,
    shellCutoff:outside?Math.min(nyquist,mix(670,3400,openness)):nyquist,
    outputGain:.45*volume*clamp(finite(master))*headroom*(outside?mix(.27,.58,openness):1),
    vibration:p.musicVibration!==false};
}

export function createStereoMix(ctx,source,destination){
  const nodes=[source];
  const keep=node=>{nodes.push(node);return node;};
  function filter(from,type,frequency,q=.7071){
    const node=keep(ctx.createBiquadFilter());node.type=type;
    node.frequency.value=frequency;node.Q.value=type==='lowpass'||type==='highpass'?-3:q;
    from?.connect(node);return node;
  }
  function gain(from,value=1){const n=keep(ctx.createGain());n.gain.value=value;from?.connect(n);return n;}
  const dispose=()=>{for(const node of nodes)try{node.disconnect();}catch{};};
  try{
  const input=filter(source,'highpass',24);
  const eq=[];let equalized=input;
  for(const band of STEREO_BANDS){equalized=filter(equalized,'peaking',Math.min(band.frequency,ctx.sampleRate*.46),.84);equalized.gain.value=0;eq.push(equalized);}
  const sum=gain(null,1);
  const bass=filter(equalized,'lowpass',88),sub=gain(bass,1);
  sub.channelCount=1;sub.channelCountMode='explicit';
  const meter=keep(ctx.createAnalyser());meter.fftSize=1024;sub.connect(meter);meter.connect(sum);
  const trimRattle=filter(sub,"bandpass",103,5.4),trimReturn=gain(trimRattle,0);trimReturn.connect(sum);
  const sample=new Float32Array(meter.fftSize);
  const pan=keep(ctx.createStereoPanner?.()??ctx.createGain());pan.connect(sum);
  const front=gain(equalized,.5);front.connect(pan);
  const rearTone=filter(equalized,'lowpass',7900),rear=gain(rearTone,.5);rear.connect(pan);
  // A finite, low-level arrival from the rear seats. No feedback loop and no
  // independently playing sample. If old WebAudio lacks DelayNode, omit it.
  let reflection=null;
  if(typeof ctx.createDelay==='function'){
    const arrival=keep(ctx.createDelay(.025));arrival.delayTime.value=.008;
    rear.connect(arrival);reflection=gain(arrival,.055);reflection.connect(pan);
  }
  const resonance=filter(sum,'peaking',59,1.1);resonance.gain.value=2.2;
  const shell=filter(resonance,'lowpass',Math.min(19000,ctx.sampleRate*.46));
  const output=gain(shell,0);output.connect(destination);
  const go=(param,value,k=.022)=>{if(!param)return;param.cancelScheduledValues?.(ctx.currentTime);param.setTargetAtTime(value,ctx.currentTime,k);};
  let liveGain=0;
  return {
    tune(p,outside,master,windowsOpen=0){
      const a=stereoTuning(p,outside,master,windowsOpen,ctx.sampleRate);liveGain=a.outputGain;
      for(let i=0;i<eq.length;i++)go(eq[i].gain,a.eq[i]);
      go(bass.frequency,a.subCutoff);go(sub.gain,a.subGain,.018);go(pan.pan,a.balance);
      go(front.gain,a.front);go(rear.gain,a.rear);go(rearTone.frequency,a.rearCutoff);
      if(reflection)go(reflection.gain,a.reflectionGain);
      go(resonance.gain,a.resonanceDb);go(trimReturn.gain,a.rattleGain,.024);go(shell.frequency,a.shellCutoff,.036);go(output.gain,a.outputGain,.018);
    },
    read(){
      if(!(liveGain>0))return 0;
      meter.getFloatTimeDomainData(sample);
      let sum=0;for(let i=0;i<sample.length;i++)sum+=finite(sample[i])**2;
      return clamp(Math.sqrt(sum/sample.length)*Math.max(0,finite(output.gain.value))*10);
    },
    dispose
  };
  }catch(error){dispose();throw error;}
}

/**
 * A playlist of user-selected local File objects (or the existing explicitly
 * selected project demo). Exactly one object URL for the active item, exactly
 * one streaming decoder per session. IndexedDB retains user-owned files only.
 * `playing` is the user's intent, while `audible` follows the actual decoder.
 */
export function createStereo({host,connect,store=undefined}){
  let element=null,mix=null,prefs={},uri=null,src=null,volume=0,outside=false,windowsOpen=0;
  let playing=false,available=false,error='',envelope=0,revision=0,disposed=false;
  let queue=[],selected=0,repeat='all';
  if(store===undefined){try{store=host.indexedDB?createLocalPlaylistStore(host):null;}catch{store=null;}}
  let storageState=store?'loading':'temporary',queueRevision=0,writeTail=Promise.resolve();
  function persist(){
    queueRevision++;
    if(!store)return;
    const rev=queueRevision,snapshot={version:1,index:selected,tracks:queue.map(t=>t.file?{file:t.file,name:t.file.name}:{demo:true})};
    storageState='saving';
    // Serial writes prevent an older selection or a large blob commit from
    // undoing a later playlist edit. The latest pending snapshot wins.
    writeTail=writeTail.catch(()=>{}).then(async()=>{
      if(rev!==queueRevision)return;
      try{await store.save(snapshot);if(rev===queueRevision)storageState='saved';}
      catch{if(rev===queueRevision)storageState='temporary';}
      if(!disposed)notify();
    });
  }
  const restore=store?Promise.resolve().then(()=>store.load()).then(record=>{
    if(disposed||queueRevision)return;
    const saved=restoredQueue(record,host);
    if(saved){release();queue=saved.tracks;selected=saved.index;playing=false;error='';}
    storageState='saved';notify();
  }).catch(()=>{if(!disposed&&!queueRevision){storageState='temporary';notify();}}):Promise.resolve();
  const events=new Set(),notify=()=>{for(const fn of events)fn();};
  const active=()=>queue[selected];
  const duration=()=>validSource()&&Number.isFinite(element.duration)&&element.duration>0?element.duration:0;
  const time=()=>duration()?clamp(finite(element?.currentTime),0,duration()):0;
  const audible=()=>!!(element&&src&&playing&&available&&!element.paused&&!element.ended&&!element.error);
  const canNext=()=>queue.length>1&&(selected<queue.length-1||repeat==='all');
  const canPrevious=()=>queue.length>1&&(selected>0||repeat==='all');
  function tune(){if(prefs)mix?.tune(prefs,outside,available?volume:0,windowsOpen);}
  function loop(){if(element)element.loop=repeat==='one'||(repeat==='all'&&queue.length===1);}
  function stop(){revision++;try{element?.pause();}catch{}envelope=0;}
  function fail(message='Не удалось открыть трек. Выберите другой файл.'){
    if(disposed)return;
    playing=false;error=message;stop();notify();
  }
  function validSource(){return !!(element&&src&&element.getAttribute('src')===src);}
  function finished(){
    if(!playing||!available||!element?.ended||!validSource())return;
    if(repeat==='one'){if(duration())element.currentTime=0;sync();return;}
    if(canNext()){select((selected+1)%queue.length);return;}
    if(repeat==='all'){if(duration())element.currentTime=0;sync();return;}
    playing=false;stop();notify();
  }
  function open(){
    if(element)return true;
    const audio=connect();if(!audio?.ctx||!audio.output||typeof host.Audio!=='function')return false;
    const {ctx,output}=audio,media=new host.Audio();
    media.preload='metadata';media.playsInline=true;
    mix=createStereoMix(ctx,ctx.createMediaElementSource(media),output);
    element=media;loop();tune();
    media.onerror=()=>{if(media===element&&media.error&&validSource())fail();};
    media.onended=()=>{if(media===element)finished();};
    for(const name of ['loadedmetadata','durationchange','timeupdate','seeked','playing','pause'])
      media['on'+name]=()=>{if(media===element&&!disposed)notify();};
    return true;
  }
  function prepareSource(){
    const item=active();if(!item)return false;
    if(item.file&&!uri)uri=host.URL.createObjectURL(item.file);
    src=uri;return !!src;
  }
  function sync(){
    if(!available||!playing||disposed){stop();return;}
    try{
      if(!open()||!prepareSource())return fail('Аудиоустройство недоступно.');
      if(!validSource()||element.error)element.src=src;
      loop();
      const token=++revision;
      Promise.resolve(element.play()).catch(()=>{if(token===revision&&!disposed)fail();});
    }catch{fail();}
  }
  function release(){
    stop();src=null;
    if(element){try{element.removeAttribute('src');element.load();}catch{}}
    if(uri){try{host.URL.revokeObjectURL(uri);}catch{}uri=null;}
  }
  function select(index){
    if(disposed||!Number.isInteger(index)||index<0||index>=queue.length)return false;
    if(index===selected){if(duration()){try{element.currentTime=0;}catch{}}if(playing)sync();notify();return true;}
    release();selected=index;error='';persist();
    // Keep the new item local and valid even before the audio device opens.
    try{prepareSource();}catch{fail('Не удалось открыть файл.');return false;}
    // A user-selected paused track may load metadata without playing it.
    if(!playing&&element){try{element.src=src;loop();}catch{fail();return false;}}
    sync();notify();return true;
  }
  function seek(value){if(disposed||!Number.isFinite(value)||!duration())return false;
    try{element.currentTime=clamp(value,0,duration());envelope=0;notify();return true;}catch{return false;}
  }
  function replace(items){
    release();queue=items;selected=0;error='';playing=true;persist();
    try{prepareSource();}catch{fail('Не удалось открыть файл.');return false;}
    sync();notify();return true;
  }
  return {
    load(file){
      if(disposed)return false;
      if(file&&!isAudio(file)){error='Выберите непустой аудиофайл.';notify();return false;}
      return file?replace([{file,title:fileTitle(file)}]):false;
    },
    loadFiles(files,{append=false}={}){
      if(disposed)return false;
      const values=Array.from(files??[]),items=values.filter(isAudio).map(file=>({file,title:fileTitle(file)}));
      if(!items.length){error='Выберите непустые аудиофайлы (MP3, FLAC, WAV, OGG).';notify();return false;}
      // Do not silently mix the demo into a user's selection.
      if(append&&active()?.file){queue.push(...items);error='';persist();loop();notify();return true;}
      return replace(items);
    },
    remove(index){
      if(disposed||!Number.isInteger(index)||index<0||index>=queue.length)return false;
      const wasCurrent=index===selected;
      if(wasCurrent)release();
      queue.splice(index,1);
      if(index<selected)selected--;
      selected=queue.length?Math.min(selected,queue.length-1):0;
      if(!queue.length)playing=false;
      error='';persist();loop();
      if(wasCurrent&&queue.length){
        try{prepareSource();if(!playing&&element)element.src=src;}catch{fail();return false;}
        sync();
      }
      notify();return true;
    },
    select,next(){return canNext()&&select((selected+1)%queue.length);},
    previous(){return canPrevious()?select((selected-1+queue.length)%queue.length):seek(0);},
    seek,
    toggle(){if(disposed||!queue.length||storageState==="loading")return;playing=!playing;error='';if(!playing)stop();else sync();notify();},
    configure(p){
      prefs=p??{};
      const next=REPEAT.has(p?.musicRepeat)?p.musicRepeat:'all';
      if(next!==repeat){repeat=next;loop();notify();}tune();
    },
    setOutput(on,gain){
      const changed=available!==Boolean(on),value=clamp(finite(gain));
      if(!changed&&volume===value)return;
      available=Boolean(on);volume=value;tune();if(changed)sync();
      if(!available||!volume)envelope=0;
    },
    update(dt,external,opening=0){
      const window=clamp(finite(opening));
      if(outside!==Boolean(external)||Math.abs(windowsOpen-window)>.008){outside=Boolean(external);windowsOpen=window;tune();}
      if(!mix||!audible()||!volume||!(finite(prefs?.subwoofer,60)>0)||!(finite(prefs?.musicVolume,58)>0))return envelope=0;
      const response=clamp(finite(prefs?.musicResponse,50)/100),rattle=clamp(finite(prefs?.musicRattle,24)/100);
      const energy=clamp(mix.read()*(.76+rattle)),rate=energy>envelope?20+52*response:5+10*response;
      envelope+=(energy-envelope)*(-Math.expm1(-rate*clamp(finite(dt),0,.125)));
      return prefs?.musicVibration===false?0:envelope;
    },
    onChange(fn){events.add(fn);return ()=>events.delete(fn);},
    get level(){return audible()&&volume>0&&finite(prefs?.subwoofer,60)>0&&finite(prefs?.musicVolume,58)>0?envelope:0;},
    get meterLevel(){return audible()&&volume>0&&finite(prefs?.subwoofer,60)>0&&finite(prefs?.musicVolume,58)>0?(mix?.read()??0):0;},
    get playing(){return playing;},get audible(){return audible();},get error(){return error;},
    get title(){return active()?.title??'';},get local(){return !!active()?.file;},
    get tracks(){return queue.map(({title})=>({title}));},get index(){return selected;},
    get storageState(){return storageState;},get storageReady(){return restore;},get storageSettled(){return writeTail;},
    get currentTime(){return time();},get duration(){return duration();},get canSeek(){return duration()>0;},get repeat(){return repeat;},
    get canNext(){return canNext();},get canPrevious(){return canPrevious();},
    dispose(){
      if(disposed)return;disposed=true;events.clear();
      if(element)for(const name of ['error','ended','loadedmetadata','durationchange','timeupdate','seeked','playing','pause'])element['on'+name]=null;
      release();mix?.dispose();mix=element=null;queue=[];playing=false;
      // Let the last committed edit complete even if the player is disposed.
      if(store)writeTail.finally(()=>store.close?.());
    }
  };
}
