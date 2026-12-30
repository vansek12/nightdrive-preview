import {createDriveQALog,servedQASources,availableCounter} from './drive-qa.js';
import {createPhysicsTelemetry} from '../simulation/physics-telemetry.js';
// Opt-in QA only, no global state, writes, network, input interception or work on
// game frames while off. F8 toggles; ?telemetry=1 shows it at launch.
export function attachPhysicsMonitor(physics,{initial=false,win=globalThis,doc=win.document,graphics,resources=()=>null,steeringDirection=()=>0}={}){
  let panel=null,rec=null,body=null,timer=null,log=null,latestInfo=null;
  let physicsMs=null,worldMs=null;
  const listeners=[];
  const now=()=>win.performance?.now?.()??performance.now();
  function captureResources(){
    const m=latestInfo?.memory,c=graphics?.domElement;
    return {scene:resources(),renderer:{backend:graphics?.backend??null,profile:graphics?.quality??null,effectsProfile:graphics?.effectsQuality??null,width:c?.width??null,height:c?.height??null,
      calls:availableCounter(latestInfo?.render?.drawCalls),triangles:availableCounter(latestInfo?.render?.triangles),
      geometries:availableCounter(m?.geometries),textures:availableCounter(m?.textures),targets:availableCounter(m?.renderTargets),programs:availableCounter(m?.programs),
      textureBytesReportedByRenderer:availableCounter(m?.texturesSize)},
      jsHeapBytesIfExposed:availableCounter(win.performance?.memory?.usedJSHeapSize)};
  }
  function listen(t,n,f){if(!t?.addEventListener)return;t.addEventListener(n,f);listeners.push(()=>t.removeEventListener?.(n,f));}
  function download(data,type,name){
    const url=win.URL.createObjectURL(new Blob([data],{type})),a=doc.createElement('a');
    a.href=url;a.download=name;a.click();win.setTimeout(()=>win.URL.revokeObjectURL(url),500);
  }
  function stop(){
    if(!panel)return;graphics?.setQAObserver?.(null);for(const off of listeners.splice(0))off();
    latestInfo=null;log=null;physicsMs=worldMs=null;physics.setTelemetry(null);win.clearInterval(timer);panel.remove();panel=body=rec=timer=null;
  }
  function start(){
    if(panel||!doc?.body)return;
    rec=createPhysicsTelemetry({hz:15,seconds:60});physics.setTelemetry(rec);
    log=createDriveQALog({now,resourceSnapshot:captureResources});
    graphics?.setQAObserver?.({event:name=>log?.event(name),frame:f=>{if(!log)return;latestInfo=f.info;
      f.physicsMs=physicsMs;f.worldMs=worldMs;f.handwheelAngle=physics.renderState?.handwheelAngle;
      log.frame(f);physicsMs=worldMs=null;}});
    listen(doc,'fullscreenchange',()=>log?.event(doc.fullscreenElement?'fullscreen-enter':'fullscreen-leave'));
    listen(win,'gamepadconnected',()=>log?.event('gamepad-attached'));
    listen(win,'gamepaddisconnected',()=>log?.event('gamepad-removed'));
    panel=doc.createElement('section');panel.setAttribute('aria-label','Телеметрия автомобиля');panel.dataset.physicsMonitor='1';
    panel.className='drive-diagnostics';
    const title=doc.createElement('strong');title.textContent='Диагностика поездки · F8 закрыть';panel.append(title);
    body=doc.createElement('pre');panel.append(body);
    const save=doc.createElement('button');save.type='button';save.textContent='Сохранить CSV';save.addEventListener('click',()=>{
      if(!rec)return;const data=rec.csv(),url=win.URL.createObjectURL(new Blob([data],{type:'text/csv;charset=utf-8'}));
      const link=doc.createElement('a');link.href=url;link.download='NightDrive-'+physics.state.vehicleId+'-physics.csv';link.click();win.setTimeout(()=>win.URL.revokeObjectURL(url),500);
    });
    const json=doc.createElement('button');json.type='button';json.textContent='Сохранить отчёт кадра (JSON)';
    json.addEventListener('click',async()=>{
      if(!log||json.disabled)return;const data=log.report();
      json.disabled=true;
      try{data.servedSources=await servedQASources();download(JSON.stringify(data,null,2),'application/json','NightDrive-'+physics.state.vehicleId+'-QA.json');}
      finally{json.disabled=false;}
    });
    const recovery=doc.createElement('button');recovery.type='button';recovery.textContent='Проверить потерю контекста WebGL';
    recovery.hidden=!graphics?.supportsQARecovery;
    recovery.addEventListener('click',e=>{if(!e.isTrusted||!graphics?.supportsQARecovery)return;
      recovery.textContent=graphics.testQARecovery()?'Попытка восстановления начата':'Тест недоступен';recovery.disabled=true;});
    const close=doc.createElement('button');close.type='button';close.textContent='Скрыть';close.addEventListener('click',stop);
    panel.append(save,json,recovery,close);doc.body.append(panel);
    function refresh(){
      const s=physics.state,c=physics.clock,deg=x=>(x*180/Math.PI).toFixed(1),lines=[
        (s.speed*3.6).toFixed(1)+' км/ч   vf '+s.vFwd.toFixed(2)+'   vr '+s.vLat.toFixed(2)+' м/с',
        'β '+deg(s.speed>.1?Math.atan2(s.vLat,s.vFwd):0)+'°   yaw '+deg(s.omega)+'°/с   передние '+deg(s.steer)+'°',
        'Газ '+Math.round(s.throttle*100)+'%  тормоз '+Math.round(s.brake*100)+'%  ABS '+(s.absActive?'активна':'ожидание')+' · '+(s.stabilityMode==='off'?'DSC выкл':s.stabilityMode.toUpperCase()+'  −'+Math.round(s.torqueCut*100)+'%  '+(s.stabilityBrake>0?'FR':s.stabilityBrake<0?'FL':'')+' '+Math.round(Math.abs(s.stabilityBrake))+' Н·м'),
        'tick '+c.tick+'   физика '+(1000*c.fixedDt).toFixed(2)+' мс   '+(c.frameDt?1/c.frameDt:0).toFixed(0)+' FPS',
        'Колесо   Fz / Fx / Fy (Н)    κ      α      μ'];
      for(const w of s.wheels)lines.push(w.name+'  '+Math.round(w.fz)+' / '+Math.round(w.tireFx)+' / '+Math.round(w.fy)+'    '+w.kappa.toFixed(2)+'  '+deg(w.alpha)+'°  '+w.mu.toFixed(2));
      lines.push('Буфер '+rec.samples+'/'+rec.capacity+' · запись 15 Гц');body.textContent=lines.join('\n');
    }
    refresh();timer=win.setInterval(refresh,100);
  }
  const key=e=>{if(e.code!=='F8'&&log&&e.isTrusted&&!e.repeat&&!e.isComposing&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.target?.closest?.('input,textarea,select,button,[contenteditable=true]')){
      const dir=steeringDirection(e.code);if(dir)log.steer(dir,physics.renderState?.handwheelAngle,e.timeStamp);
    }
    if(e.code!=='F8'||e.repeat||e.defaultPrevented||e.target?.closest?.('input,textarea,[contenteditable=true]'))return;e.preventDefault();if(panel)stop();else start();};
  win.addEventListener('keydown',key);if(initial)start();
  return {phase(name,ms){if(name==='physics')physicsMs=ms;else if(name==='world')worldMs=ms;},event:name=>log?.event(name),get enabled(){return Boolean(panel);},open:start,close:stop,dispose(){stop();win.removeEventListener('keydown',key);}};
}