// Dedicated in-car stereo control surface. The actual stereo and preferences
// are shared with Esc > Audio; this owns no AudioContext or simulation state.
const PRESET_KEY='nightdrive.music.preset.v1';
export const DRIVER_SOUND=Object.freeze({
  eq80:2,eq250:.5,eq1000:.5,eq3150:1,eq10000:-1,
  musicResonance:45,musicReflection:32,musicFader:-50,musicBalance:0,
  subwoofer:35,musicRattle:24,musicResponse:50,subCutoff:88
});
export const FLAT_SOUND=Object.freeze({
  ...DRIVER_SOUND,eq80:0,eq250:0,eq1000:0,eq3150:0,eq10000:0,
  musicResonance:0,musicReflection:0,musicFader:0,subwoofer:0,musicRattle:0
});
const formatValue=(key,v)=>{
  if(key.startsWith('eq'))return (v>0?'+':'')+String(v).replace('.',',');
  if(key==='subCutoff')return v+' Гц';
  if(key==='musicFader'){const front=Math.round((100-v)/2);return front+' / '+(100-front);}
  if(key==='musicBalance')return v===0?'Центр':Math.abs(v)+'% '+(v<0?'Л':'П');
  return v+'%';
};
const stamp=t=>Number.isFinite(t)&&t>=0?Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0'):'0:00';
const pad=n=>String(n).padStart(2,'0');
export function attachMusicPlayer({preferences,stereo,onPause,canOpen=()=>true,page=globalThis.document,host=globalThis.window}={}){
  const dialog=page?.querySelector?.('#drive-music');
  if(!dialog||!stereo||!preferences)return null;
  const $=q=>dialog.querySelector(q),all=q=>[...dialog.querySelectorAll(q)];
  const closeButton=$('[data-music-close]'),files=$('[data-music-file]'),add=$('[data-music-add]');
  const play=$('[data-music-play]'),prev=$('[data-music-prev]'),next=$('[data-music-next]');
  const seek=$('[data-music-seek]'),time=$('[data-music-time]'),title=$('[data-music-title]');
  const count=$('[data-music-count]'),list=$('[data-music-list]'),error=$('[data-music-error]');
  const storage=$('[data-music-storage]'),driver=$('[data-music-driver]'),flat=$('[data-music-flat]');
  const custom=$('[data-music-custom]'),save=$('[data-music-save]'),presetStatus=$('[data-music-preset-status]');
  const meter=all('[data-music-meter] i'),controls=all('[data-music-pref]'),values=all('[data-music-value]');
  let ready=false,paused=false,returnTo=null,raf=0,lastPaint=-Infinity,seeking=false,signature='',myPreset=null;
  const cleanPreset=v=>v&&typeof v==='object'&&Object.keys(DRIVER_SOUND).every(k=>Number.isFinite(v[k]))?Object.fromEntries(Object.keys(DRIVER_SOUND).map(k=>[k,v[k]])):null;
  try{myPreset=cleanPreset(JSON.parse(host.localStorage?.getItem(PRESET_KEY)??'null'));}catch{}
  const off=[],listen=(el,key,fn,opts)=>{if(!el)return;el.addEventListener(key,fn,opts);off.push(()=>el.removeEventListener(key,fn,opts));};
  function syncTuning(){
    const p=preferences.value;
    for(const input of controls){
      const v=p[input.dataset.musicPref];
      if(input.type==='checkbox')input.checked=Boolean(v);else if(v!==undefined&&input.value!==String(v))input.value=String(v);
    }
    for(const output of values){const key=output.dataset.musicValue;output.textContent=formatValue(key,p[key]);}
    const matches=profile=>!!profile&&Object.keys(profile).every(k=>p[k]===profile[k]);
    driver?.classList.toggle('is-active',matches(DRIVER_SOUND));custom?.classList.toggle('is-active',matches(myPreset));
    flat?.classList.toggle('is-active',matches(FLAT_SOUND));if(custom)custom.disabled=!myPreset;
  }
  function paintTracks(tracks){
    const sig=JSON.stringify(tracks.map(t=>t.title));
    if(sig!==signature){
      signature=sig;
      list.replaceChildren(...tracks.map((t,i)=>{
        const row=page.createElement('li'),choose=page.createElement('button'),remove=page.createElement('button');
        const no=page.createElement('span'),name=page.createElement('span');
        choose.type='button';choose.dataset.musicTrack=String(i);choose.className='music-track';
        no.className='music-track-no';no.textContent=pad(i+1);name.className='music-track-name';name.textContent=t.title;
        choose.append(no,name);remove.type='button';remove.dataset.musicRemove=String(i);remove.className='music-remove';
        remove.textContent='×';remove.setAttribute('aria-label','Удалить '+t.title);
        row.append(choose,remove);return row;
      }));
      if(!tracks.length){const empty=page.createElement('li');empty.className='music-muted';empty.textContent='Плейлист пуст.';list.append(empty);}
    }
    for(const el of list.querySelectorAll('[data-music-track]')){
      const active=Number(el.dataset.musicTrack)===stereo.index;
      el.classList.toggle('is-active',active);if(active)el.setAttribute('aria-current','true');else el.removeAttribute('aria-current');
    }
  }
  function refresh(){
    if(!dialog.open)return;
    const tracks=stereo.tracks??[],loading=stereo.storageState==='loading';
    title.textContent=stereo.title||'Нет трека';count.textContent=pad(tracks.length?stereo.index+1:0)+' / '+pad(tracks.length);
    play.textContent=stereo.playing?'Ⅱ':'▶';play.setAttribute('aria-pressed',String(stereo.playing));
    play.setAttribute('aria-label',stereo.playing?'Пауза':'Воспроизвести');play.disabled=loading||!tracks.length;
    prev.disabled=!stereo.canPrevious;next.disabled=!stereo.canNext;
    seek.disabled=!stereo.canSeek;seek.max=String(stereo.duration||0);if(!seeking)seek.value=String(stereo.currentTime||0);
    const progress=stereo.duration>0?Math.min(100,100*(seeking?Number(seek.value):stereo.currentTime)/stereo.duration):0;
    seek.style.setProperty('--music-progress',progress+'%');
    time.textContent=stamp(seeking?Number(seek.value):stereo.currentTime)+' / '+stamp(stereo.duration);
    error.textContent=stereo.error||'';
    storage.textContent={loading:'Загрузка плейлиста…',saving:'Сохранение файлов на устройстве…',saved:'Музыка хранится на этом устройстве.',temporary:'Плейлист временный — браузер не смог сохранить файлы.'}[stereo.storageState]||'Плейлист временный.';
    const level=Math.min(1,Math.max(0,stereo.meterLevel??stereo.level??0));
    meter.forEach((bar,i)=>bar.classList.toggle('lit',level*meter.length>i));
    paintTracks(tracks);syncTuning();
  }
  const loop=t=>{
    if(!dialog.open)return;
    if(t-lastPaint>=90){lastPaint=t;refresh();}
    raf=host.requestAnimationFrame(loop);
  };
  function applyPreset(p){if(!p)return;for(const [k,v] of Object.entries(p))preferences.set(k,v);syncTuning();}
  function opened(){
    if(!ready||dialog.open||!canOpen())return false;
    returnTo=page.activeElement;dialog.showModal();paused=true;page.body?.classList.add('music-open');
    onPause?.(true);refresh();closeButton?.focus();
    if(host.requestAnimationFrame)raf=host.requestAnimationFrame(loop);
    return true;
  }
  function closed(){
    if(!paused)return;
    paused=false;seeking=false;if(raf&&host.cancelAnimationFrame)host.cancelAnimationFrame(raf);raf=0;
    page.body?.classList.remove('music-open');onPause?.(false);
    try{returnTo?.focus?.({preventScroll:true});}catch{}returnTo=null;
  }
  function closePanel(){if(dialog.open)dialog.close();closed();}
  listen(closeButton,'click',closePanel);listen(dialog,'close',closed);listen(dialog,'cancel',e=>{e.preventDefault();closePanel();});
  listen(host,'keydown',e=>{
    if(!dialog.open||e.repeat||e.isComposing||e.altKey||e.ctrlKey||e.metaKey)return;
    if(e.code==='Escape'||e.code==='KeyO'){e.preventDefault();e.stopImmediatePropagation();closePanel();return;}
    if(e.target?.closest?.('input,textarea,select,[contenteditable=true]'))return;
    if(e.code==='KeyK'||e.code==='BracketLeft'||e.code==='BracketRight'){
      e.preventDefault();e.stopImmediatePropagation();
      if(e.code==='KeyK')stereo.toggle();else if(e.code==='BracketLeft')stereo.previous();else stereo.next();
    }
  },true);
  listen(play,'click',()=>stereo.toggle());listen(prev,'click',()=>stereo.previous());listen(next,'click',()=>stereo.next());
  listen(add,'click',()=>files.click());listen(files,'change',()=>{if(files.files?.length)stereo.loadFiles(Array.from(files.files),{append:true});files.value='';});
  listen(list,'click',e=>{
    const remove=e.target.closest?.('[data-music-remove]'),track=e.target.closest?.('[data-music-track]');
    if(remove){stereo.remove?.(Number(remove.dataset.musicRemove));return;}
    if(track&&stereo.storageState!=='loading'&&stereo.select(Number(track.dataset.musicTrack))&&!stereo.playing)stereo.toggle();
  });
  listen(seek,'pointerdown',()=>{seeking=true;});for(const event of ['pointerup','pointercancel','blur'])listen(seek,event,()=>{seeking=false;});
  listen(seek,'input',()=>{seeking=true;refresh();});listen(seek,'change',()=>{seeking=false;stereo.seek(Number(seek.value));refresh();});
  for(const input of controls){
    const event=input.type==='range'?'input':'change';
    listen(input,event,()=>preferences.set(input.dataset.musicPref,input.type==='checkbox'?input.checked:input.type==='range'?Number(input.value):input.value));
  }
  listen(driver,'click',()=>applyPreset(DRIVER_SOUND));listen(flat,'click',()=>applyPreset(FLAT_SOUND));listen(custom,'click',()=>applyPreset(myPreset));
  listen(save,'click',()=>{
    myPreset=Object.fromEntries(Object.keys(DRIVER_SOUND).map(k=>[k,preferences.value[k]]));
    try{if(!host.localStorage)throw Error();host.localStorage.setItem(PRESET_KEY,JSON.stringify(myPreset));presetStatus.textContent='Пресет сохранён на этом устройстве.';}
    catch{presetStatus.textContent='Пресет доступен до закрытия страницы.';}
    syncTuning();
  });
  off.push(stereo.onChange?.(refresh)??(()=>{}),preferences.onChange?.(()=>{if(dialog.open)syncTuning();})??(()=>{}));
  return {get open(){return dialog.open;},openPanel:opened,closePanel,ready(){ready=true;},dispose(){ready=false;closePanel();for(const f of off)f();}};
}
