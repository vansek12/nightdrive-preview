import {DEFAULTS,VEHICLES,CONTROL_TUNING_KEYS,arcadePracticeURL} from './settings.js';

const groups={vehicle:['vehicle','routeSeed','routeMode','gameMode','trafficMode','weatherMode','nightMode'],graphics:['quality','renderScale','ao','bloom','motionBlur','filmGrain','vignette','dither','mirrors','colorGrade','edgeAA','lensEffects','smaa','adaptiveExposure','glassFrost'],audio:['volume','musicVolume','subwoofer','musicRattle','musicResponse','musicResonance','musicReflection','eq80','eq250','eq1000','eq3150','eq10000','subCutoff','musicBalance','musicFader','musicVibration','musicRepeat','muted','forestAmbience'],
  camera:['camera','cockpitFov','motion','hands','gloves','mirrorMiddleYaw','mirrorMiddlePitch','mirrorLeftYaw','mirrorLeftPitch','mirrorRightYaw','mirrorRightPitch'],controls:['controlProfile','physicsProfile','transmissionMode','steeringResponse',...CONTROL_TUNING_KEYS,'snowSetup','stabilityMode','hudVisible','driftHud','keyboard','touchSide','hints','instrumentDimmer','wiperMode','defrost','windowDriver','windowPassenger','domeLight']};
const profileName={eco:'Экономный',balanced:'Баланс',high:'Высокий'};
const isCheck=node=>node.type==='checkbox';
const suffix={...Object.fromEntries(CONTROL_TUNING_KEYS.map(k=>[k,'%'])),steeringResponse:'%',instrumentDimmer:'%',renderScale:'%',volume:'%',musicVolume:'%',subwoofer:'%',musicRattle:'%',musicResponse:'%',musicResonance:'%',musicReflection:'%',motion:'%',cockpitFov:'°',eq80:' дБ',eq250:' дБ',eq1000:' дБ',eq3150:' дБ',eq10000:' дБ',subCutoff:' Гц',musicBalance:'%',musicFader:'%',windowDriver:'%',windowPassenger:'%',mirrorMiddleYaw:'°',mirrorMiddlePitch:'°',mirrorLeftYaw:'°',mirrorLeftPitch:'°',mirrorRightYaw:'°',mirrorRightPitch:'°'};

export function attachSettingsPanel({preferences,onPause,display,activeVehicle=preferences.value.vehicle,onVehicleChange,onCabinAction,getCabinState,getDriveStats,stereo,practice=false,canOpen=()=>true,page=document,host=window}){
  const dialog=page.querySelector('#drive-settings'),launchers=[...page.querySelectorAll('[data-settings-open]')];
  const tabs=[...dialog.querySelectorAll('[role=tab]')],panes=[...dialog.querySelectorAll('[role=tabpanel]')];
  const controls=[...dialog.querySelectorAll('[data-pref]')], outputs=[...dialog.querySelectorAll('[data-value]')];
  const metrics=dialog.querySelector('[data-display-status]'),local=dialog.querySelector('[data-storage]');
  const savedNotice=dialog.querySelector('[data-notice]'),tablist=dialog.querySelector('[role=tablist]');
  let active='vehicle',ready=false,paused=false,returnTo=null;
  let draftVehicle=activeVehicle,switching=false;
  const vehicleControl=dialog.querySelector('[data-pref=vehicle]');
  const currentName=dialog.querySelector('[data-garage-current]');
  const engine=dialog.querySelector('[data-garage-engine]');
  const applyVehicle=dialog.querySelector('[data-vehicle-apply]');
  const vehicleCredits=dialog.querySelector('[data-vehicle-credits]');
  function syncGarage(){
    const item=VEHICLES[draftVehicle]??VEHICLES[activeVehicle];
    vehicleControl.value=draftVehicle;
    vehicleControl.disabled=switching;
    currentName.textContent=VEHICLES[activeVehicle].name;
    engine.textContent=item.engine;
    const hero=dialog.querySelector('[data-showroom]');
    if(hero){
      hero.dataset.model=draftVehicle;
      hero.querySelector('strong').textContent=item.name;
      hero.querySelector('small').textContent=draftVehicle===activeVehicle?'В заезде':'Выбрано в гараже';
      hero.querySelector('p').textContent=item.engine+'   /   '+(draftVehicle==='m5'?'SMG III':'DCT')+'   /   Задний привод';
    }
    applyVehicle.disabled=switching||draftVehicle===activeVehicle;
    applyVehicle.textContent=switching?'Загрузка…':'Начать заезд на '+item.short;
    vehicleCredits.hidden=activeVehicle!=='m2'&&draftVehicle!=='m2';
  }
  const off=[];function listen(el,k,f,o){el.addEventListener(k,f,o);off.push(()=>el.removeEventListener(k,f,o));}
  if(stereo){
    const play=dialog.querySelector('#nd-play'),file=dialog.querySelector('#nd-file'),demo=dialog.querySelector('#nd-demo');
    const track=dialog.querySelector('#nd-track'),playlist=dialog.querySelector('#nd-playlist'),seek=dialog.querySelector('#nd-seek'),time=dialog.querySelector('#nd-track-time'),prev=dialog.querySelector('#nd-prev'),next=dialog.querySelector('#nd-next'),append=dialog.querySelector('#nd-append');
    let appendFiles=false,playlistSignature='',seeking=false;
    const stamp=t=>Number.isFinite(t)&&t>=0?Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0'):'—';
    function refresh(){
      track.textContent=stereo.error||stereo.title||'Нет трека';
      play.textContent=stereo.playing?'На паузу':'Включить';
      play.setAttribute('aria-pressed',String(stereo.playing));
      demo.hidden=true;
      if(!stereo.loadFiles)return;
      const tracks=stereo.tracks??[],signature=JSON.stringify(tracks.map(t=>t.title));
      if(playlist&&signature!==playlistSignature&&playlist.replaceChildren&&page.createElement){playlistSignature=signature;
        playlist.replaceChildren(...tracks.map((t,i)=>{const o=page.createElement('option');o.value=String(i);o.textContent=t.title;return o;}));}
      if(playlist){playlist.value=String(stereo.index);playlist.disabled=tracks.length<2;}
      if(prev)prev.disabled=tracks.length<2;if(next)next.disabled=tracks.length<2;
      if(seek){seek.disabled=!stereo.canSeek;seek.max=String(stereo.duration||0);if(!seeking)seek.value=String(stereo.currentTime||0);}
      if(time)time.textContent=stamp(stereo.currentTime)+' / '+stamp(stereo.duration);
    }
    listen(play,'click',()=>stereo.toggle());
    listen(dialog.querySelector('#nd-choose'),'click',()=>{appendFiles=false;file.click();});
    if(append)listen(append,'click',()=>{appendFiles=true;file.click();});
    if(prev)listen(prev,'click',()=>stereo.previous?.());if(next)listen(next,'click',()=>stereo.next?.());
    if(playlist)listen(playlist,'change',()=>stereo.select?.(Number(playlist.value)));
    if(seek){listen(seek,'pointerdown',()=>{seeking=true;});for(const event of ['pointerup','pointercancel','blur'])listen(seek,event,()=>{seeking=false;});listen(seek,'change',()=>{seeking=false;stereo.seek?.(Number(seek.value));});}
    listen(file,'change',()=>{if(file.files.length){if(stereo.loadFiles)stereo.loadFiles(Array.from(file.files),{append:appendFiles});else stereo.load(file.files[0]);}file.value='';appendFiles=false;});
    listen(demo,'click',()=>stereo.load(null));
    off.push(stereo.onChange(refresh));refresh();
  }
  const practiceButton=dialog.querySelector('[data-arcade-practice]');
  if(practiceButton){practiceButton.textContent=practice?'Вернуться к обычной поездке':'Проверить аркаду на маршруте 1012';
    listen(practiceButton,'click',()=>host.location.replace(arcadePracticeURL(host.location.href,activeVehicle,preferences.value.controlProfile,practice)));}
  function tab(name,focus=false){
    if(!Object.hasOwn(groups,name))return;active=name;
    for(const t of tabs){const on=t.dataset.tab===name;t.setAttribute('aria-selected',String(on));t.tabIndex=on?0:-1;if(on&&focus)t.focus();}
    for(const p of panes)p.hidden=p.dataset.pane!==name;
    tabs.find(t=>t.dataset.tab===name)?.scrollIntoView?.({inline:'nearest',block:'nearest'});
    dialog.querySelector('.settings-scroll').scrollTop=0;savedNotice.textContent='';
  }
  function stats(){
    const m=display();if(!m?.backend){metrics.textContent='Данные рендера пока недоступны';return;}
    const bits=[m.backend,profileName[m.profile]||m.profile];
    if(m.width&&m.height)bits.push(m.width+' × '+m.height);
    if(Number.isFinite(m.fps)&&m.fps>0)bits.push(Math.round(m.fps)+' FPS до паузы');
    if(Number.isFinite(m.gpuMs)&&m.gpuMs>0)bits.push(m.gpuMs.toFixed(1)+' мс GPU');
    if(Number.isFinite(m.p95)&&m.p95>0)bits.push('P95 '+m.p95.toFixed(1)+' мс');
    if(Number.isFinite(m.msaaSamples)&&m.msaaSamples>1)bits.push('MSAA '+m.msaaSamples+'\u00d7');
    if(m.aaMode==='smaa')bits.push('SMAA 1x');
    else if(m.aaMode==='spatial')bits.push('Пространственное AA');
    const aaReasons={'attachment-budget':'MSAA: \u043b\u0438\u043c\u0438\u0442 \u0432\u0438\u0434\u0435\u043e\u043f\u0430\u043c\u044f\u0442\u0438','unsupported-formats':'MSAA: \u043d\u0435 \u043f\u043e\u0434\u0434\u0435\u0440\u0436\u0438\u0432\u0430\u0435\u0442\u0441\u044f','allocation-failed':'MSAA: \u0441\u0431\u043e\u0439 \u0431\u0443\u0444\u0435\u0440\u0430'};
    if(aaReasons[m.msaaState])bits.push(aaReasons[m.msaaState]);
    if(m.nativeResolution&&m.budgetReason==='native-resolution-pressure')bits.push('\u0420\u0430\u0437\u0440\u0435\u0448\u0435\u043d\u0438\u0435 \u0444\u0438\u043a\u0441\u0438\u0440\u043e\u0432\u0430\u043d\u043e: \u0441\u043d\u0438\u0437\u044c\u0442\u0435 \u043c\u0430\u0441\u0448\u0442\u0430\u0431 \u0438\u043b\u0438 \u0433\u0440\u0430\u0444\u0438\u043a\u0443');
    if(m.exposureMode==='measured'||(m.exposureMode==='sampling'&&Number.isFinite(m.exposureFactor)&&m.exposureFactor!==1))bits.push('Экспозиция ×'+m.exposureFactor.toFixed(2));
    metrics.textContent=bits.filter(Boolean).join(' · ');
  }
  const commands=onCabinAction?Array.from(dialog.querySelectorAll('[data-cabin-command]')):[];
  function syncCabin(){
    const s=getCabinState?.();if(!s)return;
    const values={ignition:s.ignitionOn,leftSignal:s.signal==='left',rightSignal:s.signal==='right',hazards:s.signal==='hazards',domeLight:s.domeLight,windowDriver:s.windowDriver>.5,windowPassenger:s.windowPassenger>.5};
    for(const b of commands)if(Object.hasOwn(values,b.dataset.cabinCommand))b.setAttribute('aria-pressed',String(!!values[b.dataset.cabinCommand]));
    const i=dialog.querySelector('[data-engine-command-label]');if(i)i.textContent=s.ignitionOn?'Заглушить':'Запустить';
  }
  for(const b of commands)listen(b,'click',()=>{onCabinAction?.(b.dataset.cabinCommand);syncCabin();});
  function sync(){
    const p=preferences.value;
    for(const c of controls){const k=c.dataset.pref;if(k==='vehicle')continue;if(isCheck(c))c.checked=p[k];else c.value=String(p[k]);}
    const practiceHelp=dialog.querySelector('[data-practice-help]');if(practiceHelp)practiceHelp.hidden=!practice;
    const legacy=p.controlProfile==='legacy';
    for(const row of dialog.querySelectorAll('[data-legacy-control]')??[])row.hidden=!legacy;
    for(const row of dialog.querySelectorAll('[data-enhanced-control]')??[])row.hidden=legacy;
    syncGarage();syncCabin();
    const recordNode=dialog.querySelector('[data-drive-records]'),saved=getDriveStats?.();if(recordNode&&saved)recordNode.textContent=practice?'В тренировке личный зачёт не меняется.':`Лучшая серия: ${Math.round(saved.bestScore)} оч. · Всего: ${Math.round(saved.totalScore)} оч. · ${Math.round(saved.series)} серий · ${(saved.distance/1000).toFixed(2)} км в заносе · ${Math.round(saved.duration)} с · Макс. ${Math.round(saved.bestAngle)}° / ${Math.round(saved.bestSpeed)} км/ч`;
    for(const o of outputs){const k=o.dataset.value;o.textContent=p[k]+suffix[k];}
    const ao=controls.find(c=>c.dataset.pref==='ao');
    ao.disabled=p.quality==='eco';ao.closest('.set-row').classList.toggle('is-disabled',ao.disabled);
    dialog.querySelector('[data-ao-help]').textContent=ao.disabled?'В экономном профиле отключены.':'Затемнение в местах соприкосновения объектов. В автоматическом режиме зависит от нагрузки.';
    for(const key of ['bloom','motionBlur','filmGrain','vignette','dither','mirrors','colorGrade','edgeAA','lensEffects']){const c=controls.find(c=>c.dataset.pref===key);c.disabled=p.quality==='eco';c.closest('.set-row').classList.toggle('is-disabled',c.disabled);}
    for(const key of ['smaa','adaptiveExposure']){const c=controls.find(c=>c.dataset.pref===key);c.disabled=p.quality==='eco'||(key==='smaa'&&!p.edgeAA);c.closest('.set-row').classList.toggle('is-disabled',c.disabled);}
    const fov=controls.find(c=>c.dataset.pref==='cockpitFov');fov.disabled=p.camera==='chase';
    fov.closest('.set-row').classList.toggle('is-disabled',fov.disabled);
    local.textContent=preferences.saved?'На этом устройстве':'Только в этой вкладке';stats();
  }
  function opened(){
    if(!ready||dialog.open||!canOpen())return;
    draftVehicle=activeVehicle;switching=false;returnTo=page.activeElement;dialog.showModal();paused=true;onPause(true);
    for(const l of launchers)l.setAttribute('aria-expanded','true');
    sync();tab(active,true);page.body.classList.add('settings-open');
  }
  function close(){if(dialog.open&&!switching)dialog.close();}
  function closed(){
    if(!paused)return;paused=false;onPause(false);page.body.classList.remove('settings-open');
    for(const l of launchers)l.setAttribute('aria-expanded','false');
    const canvas=page.querySelector('#drive-scene');
    if(canvas){canvas.tabIndex=-1;canvas.focus({preventScroll:true});}else returnTo?.focus?.({preventScroll:true});
  }
  for(const l of launchers)listen(l,'click',opened);
  for(const b of dialog.querySelectorAll('[data-settings-close]'))listen(b,'click',close);
  listen(dialog,'close',closed);listen(dialog,'cancel',e=>{e.preventDefault();close();});
  listen(host,'keydown',e=>{
    if(e.code!=='Escape'||e.repeat||e.isComposing||e.altKey||e.ctrlKey||e.metaKey||!ready||e.defaultPrevented)return;
    // A native select popup consumes its own Escape before dispatching dialog cancel.
    if(!dialog.open){e.preventDefault();opened();}
  });
  for(const t of tabs)listen(t,'click',()=>tab(t.dataset.tab));
  listen(tablist,'keydown',e=>{
    const i=tabs.indexOf(page.activeElement);if(i<0)return;
    let n;if(e.key==='Home')n=0;else if(e.key==='End')n=tabs.length-1;
    else if(['ArrowRight','ArrowDown'].includes(e.key))n=(i+1)%tabs.length;
    else if(['ArrowLeft','ArrowUp'].includes(e.key))n=(i+tabs.length-1)%tabs.length;
    else return;e.preventDefault();tab(tabs[n].dataset.tab,true);
  });
  for(const c of controls){
    if(c.dataset.pref==='vehicle')continue;
    const commit=()=>preferences.set(c.dataset.pref,isCheck(c)?c.checked:c.type==='range'?c.valueAsNumber:c.value);
    listen(c,c.type==='range'?'input':'change',commit);
  }
  listen(vehicleControl,'change',()=>{
    if(switching)return;
    const id=vehicleControl.value;
    if(Object.hasOwn(VEHICLES,id)){draftVehicle=id;syncGarage();}
    savedNotice.textContent='';
  });
  listen(applyVehicle,'click',()=>{
    if(switching||draftVehicle===activeVehicle||!Object.hasOwn(VEHICLES,draftVehicle))return;
    switching=true;syncGarage();
    try{
      if(onVehicleChange?.(draftVehicle)!==true)throw new Error('Navigation unavailable');
    }catch{
      switching=false;syncGarage();savedNotice.textContent='Не удалось начать заезд. Попробуйте ещё раз.';
    }
  });
  const mirrorsReset=dialog.querySelector('[data-mirrors-reset]');
  if(mirrorsReset)listen(mirrorsReset,'click',()=>{preferences.reset(['mirrorMiddleYaw','mirrorMiddlePitch','mirrorLeftYaw','mirrorLeftPitch','mirrorRightYaw','mirrorRightPitch']);savedNotice.textContent='Положение зеркал восстановлено.';});
  listen(dialog.querySelector('[data-settings-reset]'),'click',()=>{
    if(switching)return;
    if(active==='vehicle'){draftVehicle=DEFAULTS.vehicle;preferences.reset(groups.vehicle.filter(k=>k!=='vehicle'));syncGarage();savedNotice.textContent='Выбран '+VEHICLES[DEFAULTS.vehicle].short+'. Параметры поездки сброшены.';return;}
    preferences.reset(groups[active]);savedNotice.textContent='Настройки раздела сброшены.';
  });
  const unwatch=preferences.onChange(()=>{if(dialog.open)sync();});
  return {get open(){return dialog.open;},openPanel:opened,openAudio(){active='audio';opened();},closePanel:close,
    ready(){ready=true;for(const l of launchers)l.hidden=false;},
    dispose(){ready=false;close();closed();unwatch();for(const fn of off)fn();for(const l of launchers)l.hidden=true;}
  };
}
