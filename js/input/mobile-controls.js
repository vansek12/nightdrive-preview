import {mobileDevice} from './device-mode.js';
import {createTouchState,steeringAxis,touchPedals} from './touch-state.js';

const isFinger=e=>e.pointerType==='touch'||e.pointerType==='pen';
const getFullscreen=page=>page.fullscreenElement??page.webkitFullscreenElement??page.webkitCurrentFullScreenElement??null;
// Only page fullscreen, not video-only iPhone APIs or browser chrome hacks.
// The method and permission may exist yet still reject, so actual state
// always comes from fullscreenElement, never from a requested transition.
// See https://developer.mozilla.org/docs/Web/API/Fullscreen_API/Guide
export function pageFullscreenAction(page){
  const element=page.documentElement;
  if(getFullscreen(page)){
    if(page.fullscreenElement&&typeof page.exitFullscreen==='function')return ()=>page.exitFullscreen();
    if(typeof page.webkitExitFullscreen==='function')return ()=>page.webkitExitFullscreen();
    if(typeof page.webkitCancelFullScreen==='function')return ()=>page.webkitCancelFullScreen();
    if(typeof page.exitFullscreen==='function')return ()=>page.exitFullscreen();
    return null;
  }
  if(typeof element?.requestFullscreen==='function')return page.fullscreenEnabled!==false?()=>element.requestFullscreen():null;
  if(page.webkitFullscreenEnabled!==false&&typeof element?.webkitRequestFullscreen==='function')return ()=>element.webkitRequestFullscreen();
  return null;
}

/** Touch controls are only visible on handhelds (or after real touch on
 * a hybrid). Capturing the desktop mouse, installing global mouse hooks,
 * issuing pointer lock or forcing device orientation are deliberately absent. */
export function createMobileControls(root,{page=document,host=window,onAction=()=>{},mode}={}) {
  const state=createTouchState();
  const captures=new Map(), cleanup=[];
  let ready=false, enabled=false, handSeen=false, disposed=false, paused=false;
  let fullscreenTimer=null,noticeTimer=null,fullscreenPending=false;
  const setTimeoutLocal=host.setTimeout?.bind(host)??globalThis.setTimeout;
  const clearTimeoutLocal=host.clearTimeout?.bind(host)??globalThis.clearTimeout;
  const interactive=()=>enabled&&!disposed&&!paused&&!page.hidden;
  const forced=mode??new URLSearchParams(host.location?.search??'').get('touch');
  const steer=root.querySelector('[data-drive-input="steering"]');
  const held=Object.fromEntries(touchPedals.map(k=>[k,root.querySelector('[data-drive-input="'+k+'"]')]));
  const actions=root.querySelectorAll('[data-drive-action]');
  const fullscreen=Array.from(actions).find(el=>el.dataset.driveAction==='fullscreen');
  const fullscreenLabel=fullscreen?.querySelector?.('[data-fullscreen-label]');
  const notice=root.querySelector('[data-touch-notice]');
  const iphone=/iPhone|iPod/i.test(host.navigator?.userAgent??'');
  function clearNotice(){
    if(noticeTimer!==null){clearTimeoutLocal(noticeTimer);noticeTimer=null;}
    if(notice)notice.textContent='';
  }
  function showNotice(message){
    clearNotice();if(!notice||disposed)return;
    notice.textContent=message;
    noticeTimer=setTimeoutLocal(clearNotice,4500);
  }
  function fullscreenState(){
    if(!fullscreen)return;
    const active=Boolean(getFullscreen(page));
    root.dataset.fullscreen=String(active);
    fullscreen.setAttribute('aria-pressed',String(active));fullscreen.classList.toggle('is-on',active);
    const label=active?'Выйти из полноэкранного режима':'Во весь экран';
    fullscreen.setAttribute('aria-label',label);fullscreen.setAttribute('title',label);
    if(fullscreenLabel)fullscreenLabel.textContent=active?'Выход':'Экран';
    fullscreen.disabled=fullscreenPending;
  }
  function endFullscreen(error=false){
    if(fullscreenTimer!==null){clearTimeoutLocal(fullscreenTimer);fullscreenTimer=null;}
    fullscreenPending=false;
    if(disposed)return;
    fullscreenState();clear();
    if(error&&enabled&&!paused)showNotice('Браузер не разрешил переключить полный экран.');
  }
  function toggleFullscreen(){
    if(!interactive()||fullscreenPending)return;
    clear();clearNotice();
    const action=pageFullscreenAction(page);
    if(!action){
      showNotice(iphone?'На iPhone браузер не предоставляет полноэкранный режим для страницы игры.':'Этот браузер не предоставляет полноэкранный режим для страницы игры.');
      fullscreenState();return;
    }
    const before=Boolean(getFullscreen(page));fullscreenPending=true;fullscreenState();
    // This call is synchronous in the click stack to keep transient user
    // activation. Safari's prefixed form may return void; watch its event
    // and end the pending state even if the browser omits the event.
    try{
      const result=action();
      if(fullscreenPending)fullscreenTimer=setTimeoutLocal(()=>endFullscreen(before===Boolean(getFullscreen(page))),2200);
      if(result&&typeof result.then==='function')Promise.resolve(result).then(
        ()=>{if(fullscreenPending&&before!==Boolean(getFullscreen(page)))endFullscreen();},
        ()=>{if(fullscreenPending)endFullscreen(true);}
      );
    }catch{endFullscreen(true);}
  }
  const primary=host.matchMedia?.('(pointer: coarse) and (hover: none)');
  const orientation=host.matchMedia?.('(orientation: landscape)');
  const listen=(el,name,handler,options)=>{if(!el?.addEventListener)return;el.addEventListener(name,handler,options);cleanup.push(()=>el.removeEventListener(name,handler,options));};
  function render() {
    const value=Math.round(state.steering*100);
    steer?.style.setProperty('--thumb-position',(50+state.steering*37).toFixed(2)+'%');
    steer?.classList.toggle('is-held',state.steeringHeld);
    if(steer)steer.setAttribute('aria-valuenow',String(value));
    for(const action of touchPedals)held[action]?.classList.toggle('is-held',state.held(action));
    root.dataset.steering=String(value);
  }
  function release(id) {
    if(!state.release(id))return;
    const owner=captures.get(id);captures.delete(id);
    try{if(owner?.hasPointerCapture(id))owner.releasePointerCapture(id);}catch{}
    render();
  }
  function clear() {
    state.clear();
    const previous=Array.from(captures);captures.clear();
    for(const [id,owner] of previous){try{if(owner.hasPointerCapture(id))owner.releasePointerCapture(id);}catch{}}
    render();
  }
  function sync() {
    enabled=ready&&(forced==='1'||(forced!=='0'&&(mobileDevice(host)||handSeen)));
    root.hidden=!enabled;
    page.body.classList.toggle('touch-drive',enabled);
    if(!enabled){clear();clearNotice();}
    fullscreenState();
  }
  function bind(node,action) {
    if(!node)return;
    listen(node,'pointerdown',e=>{
      if(!interactive()||!isFinger(e)||!(e.button===0||e.button===undefined))return;
      const value=action==='steering'?steeringAxis(e.clientX,node.getBoundingClientRect()):0;
      if(!state.press(action,e.pointerId,value))return;
      try{node.setPointerCapture(e.pointerId);captures.set(e.pointerId,node);}
      // Capture can fail after early cancellation; global up/cancel still releases.
      catch{}
      if(e.cancelable)e.preventDefault();
      render();
    },{passive:false});
    if(action==='steering')listen(node,'pointermove',e=>{
      if(!interactive()||!isFinger(e)||state.actionFor(e.pointerId)!=='steering')return;
      if(state.move(e.pointerId,steeringAxis(e.clientX,node.getBoundingClientRect())))render();
      if(e.cancelable)e.preventDefault();
    },{passive:false});
    listen(node,'lostpointercapture',e=>release(e.pointerId));
  }
  bind(steer,'steering');
  touchPedals.forEach((action,index)=>{
    const node=held[action],id=-2-index;bind(node,action);
    const key=e=>e.code==='Space'||e.code==='Enter'||e.key===' ';
    listen(node,'keydown',e=>{
      if(!interactive()||!key(e))return;
      if(e.cancelable)e.preventDefault();e.stopPropagation();
      if(state.press(action,id))render();
    });
    listen(node,'keyup',e=>{if(key(e)){release(id);e.preventDefault();e.stopPropagation();}});
    listen(node,'blur',()=>release(id));
  });
  // Handle releases even when setPointerCapture failed or the finger went
  // outside its control. Ignore unregistered IDs so native UI is unaffected.
  listen(host,'pointerup',e=>release(e.pointerId),true);
  listen(host,'pointercancel',e=>release(e.pointerId),true);
  // A capture denied by the browser must not freeze the old steering value
  // if the finger subsequently leaves the small control.
  listen(host,'pointermove',e=>{
    if(!interactive()||!isFinger(e)||captures.has(e.pointerId)||state.actionFor(e.pointerId)!=='steering')return;
    if(state.move(e.pointerId,steeringAxis(e.clientX,steer.getBoundingClientRect())))render();
    if(e.cancelable)e.preventDefault();
  },{capture:true,passive:false});
  listen(host,'pointerdown',e=>{
    if(isFinger(e)&&!handSeen&&!paused&&!e.target?.closest?.('#drive-settings')){handSeen=true;if(!enabled)sync();}
  },true);
  listen(host,'blur',clear);
  listen(host,'pagehide',clear);
  listen(page,'visibilitychange',()=>{if(page.hidden)clear();});
  listen(primary,'change',sync);
  listen(orientation,'change',clear);
  listen(host,'orientationchange',clear);
  listen(root,'contextmenu',e=>{if(interactive()&&e.cancelable)e.preventDefault();});
  listen(page,'fullscreenchange',()=>endFullscreen());
  listen(page,'webkitfullscreenchange',()=>endFullscreen());
  listen(page,'fullscreenerror',()=>{if(fullscreenPending)endFullscreen(true);});
  listen(page,'webkitfullscreenerror',()=>{if(fullscreenPending)endFullscreen(true);});
  for(const node of actions)listen(node,'click',()=>{
    if(!interactive())return;
    if(node.dataset.driveAction==='fullscreen')toggleFullscreen();else onAction(node.dataset.driveAction);
  });

  // Keyboard activation remains possible if a switch-access user selects the
  // mobile steering control; normal A/D keyboard driving still has precedence.
  // Non-persistent on keyup or focus-loss to prevent a virtual key sticking.
  const keySteer={'ArrowLeft':-1,'ArrowRight':1,'Home':-1,'End':1};
  const keyboardId=-1;
  listen(steer,'keydown',e=>{
    if(!interactive()||!Object.hasOwn(keySteer,e.key))return;
    if(e.cancelable)e.preventDefault();e.stopPropagation();
    if(!state.press('steering',keyboardId,keySteer[e.key]))state.move(keyboardId,keySteer[e.key]);
    render();
  });
  listen(steer,'keyup',e=>{if(Object.hasOwn(keySteer,e.key)){release(keyboardId);e.stopPropagation();}});
  listen(steer,'blur',()=>release(keyboardId));

  sync();
  return {state,ready(){if(!disposed){ready=true;sync();}},clear,
    setPaused(on){
      paused=Boolean(on);root.inert=paused;clear();clearNotice();
    },
    setToggle(action,value){
      const el=root.querySelector('[data-drive-action="'+action+'"]');
      el?.setAttribute('aria-pressed',String(Boolean(value)));
      if(el)el.classList.toggle('is-on',Boolean(value));
    },
    dispose(){if(disposed)return;disposed=true;clear();clearNotice();
      if(fullscreenTimer!==null){clearTimeoutLocal(fullscreenTimer);fullscreenTimer=null;}
      fullscreenPending=false;
      for(const stop of cleanup)stop();root.hidden=true;page.body.classList.remove('touch-drive');}
  };
}