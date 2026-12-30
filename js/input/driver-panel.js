import {KEY_ACTIONS,bindable,keyLabel} from './driver-input.js';
const listen=(bag,el,key,fn,opts)=>{if(!el?.addEventListener)return;el.addEventListener(key,fn,opts);bag.push(()=>el.removeEventListener(key,fn,opts));};
const descriptors={idle:'Нажмите кнопку на геймпаде для обнаружения.',ready:'Стандартный геймпад готов.',neutral:'Отпустите стик и обе педали для подключения.',unsupported:'Нестандартная раскладка не поддерживается. Используйте клавиатуру или сенсор.',disconnected:'Контроллер отключён.',unavailable:'Gamepad API недоступен. Клавиатура и сенсор работают.',off:'Ввод с геймпада отключён.'};
export function driverHint(profile,scheme){const label=k=>keyLabel(profile.key(k));
  return ['KeyW','KeyA','KeyS','KeyD'].map(label).join(' / ')+(scheme==='wasd-arrows'?' + стрелки':'')+' · '+label('Space')+' ручник · '+label('KeyR')+' сброс · '+label('KeyF')+' свет · '+label('KeyC')+' камера · '+label('KeyM')+' звук · '+label('KeyH')+' интерфейс · Esc настройки · ЛКМ обзор';
}
export function attachDriverEditor({profile,getStatus=()=>'idle',page=document,host=window}){
  const field=page.querySelector('[data-driver-editor]');
  if(!field?.querySelector)return {dispose(){},refresh(){}};
  const action=field.querySelector('[data-binding-action]'),assign=field.querySelector('[data-binding-record]'),
    msg=field.querySelector('[data-binding-message]'),pad=field.querySelector('[data-pad-enabled]'),dz=field.querySelector('[data-pad-dz]'),
    output=field.querySelector('[data-pad-value]'),diag=field.querySelector('[data-pad-status]'),restore=field.querySelector('[data-binding-reset]'),counter=field.querySelector('[data-counter-effort]');
  if(!action||!assign||!pad||!dz)return {dispose(){},refresh(){}};
  const dialog=page.querySelector('#drive-settings'),off=[];let listening=false;
  for(const [code,label] of Object.entries(KEY_ACTIONS)){const opt=page.createElement('option');opt.value=code;opt.textContent=label;action.append(opt);}
  function refresh(){
    if(!listening)assign.textContent=keyLabel(profile.key(action.value))+' · изменить';assign.setAttribute('aria-pressed',String(listening));
    if(counter)counter.checked=profile.counterBoost;pad.checked=profile.padEnabled;dz.value=String(Math.round(profile.deadzone*100));dz.disabled=!pad.checked;output.textContent=dz.value+'%';
    diag.textContent=descriptors[profile.padEnabled?getStatus():'off']??descriptors.idle;
    for(const node of page.querySelectorAll('[data-driver-key]'))node.textContent=keyLabel(profile.key(node.dataset.driverKey));
  }
  function stop(message=''){listening=false;msg.textContent=message;refresh();}
  listen(off,assign,'click',()=>{if(listening){stop();return;}listening=true;assign.textContent='Ожидаю клавишу…';msg.textContent='Нажмите клавишу. Esc отменяет; занятая клавиша поменяется местами с текущей.';refresh();});
  listen(off,action,'change',()=>stop());
  listen(off,host,'keydown',e=>{
    if(!listening)return;
    if(!dialog?.open||field.hidden||field.closest?.('[hidden]')){stop();return;}
    if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing)return; // system/browser commands are not captured
    if(e.code==='Tab'){stop('Назначение отменено.');return;}
    e.preventDefault();e.stopImmediatePropagation();
    if(e.repeat)return;
    if(e.code==='Escape'){stop('Назначение отменено.');return;}
    if(!bindable(e.code)){msg.textContent='Выберите букву, цифру, знак, стрелку или клавишу цифрового блока.';return;}
    const r=profile.rebind(action.value,e.code);if(!r)return;
    stop(KEY_ACTIONS[action.value]+': '+keyLabel(e.code)+(r.swapped?'. '+KEY_ACTIONS[r.swapped]+': '+keyLabel(profile.key(r.swapped)):'.'));
  },true);
  listen(off,dialog,'close',()=>stop());listen(off,host,'blur',()=>stop());
  listen(off,counter,'change',()=>profile.setCounterBoost(counter.checked));
  listen(off,pad,'change',()=>profile.setPad(pad.checked));
  listen(off,dz,'input',()=>profile.setDeadzone(Number(dz.value)/100));
  listen(off,restore,'click',()=>{profile.reset();stop('Стандартное управление восстановлено.');});
  listen(off,dialog?.querySelector('[data-settings-reset]'),'click',()=>{if(!field.closest('[hidden]')){profile.reset();stop();}});
  listen(off,field,'toggle',()=>{if(!field.open)stop();else refresh();});
  const unsubscribe=profile.onChange(refresh);refresh();
  return {refresh,dispose(){unsubscribe();for(const f of off)f();}};
}

// User pause and a lost-focus/device safety hold are separate reasons. Foregrounding or closing settings
// never clears the latter. Only clicking/tapping the explicit Resume button (also keyboard-accessible) does.
export function attachDriveInterruption({setPaused,onPadLost,enabled=true,page=document,host=window}){
  const modal=page.querySelector('#drive-interrupted'),button=page.querySelector('[data-drive-resume]'),label=page.querySelector('[data-pause-reason]');
  const off=[];let user=false,reason='',ready=false,emitted=false,focused=true,confirmDown='';
  function paint(){
    if(!enabled)return;
    const show=!!reason&&ready&&!user&&!page.hidden&&focused;
    if(show&&label)label.textContent=reason==='controller'?'Геймпад отключён. Подключите его или продолжите с клавиатуры.':'Игра потеряла фокус. Машина останется на паузе, пока вы не продолжите.';
    if(show&&!modal?.open){modal?.showModal?.();}
    if(!show&&modal?.open)modal.close?.();
  }
  function sync(){
    const next=user||!!reason;
    if(next!==emitted){emitted=next;setPaused(next);}
    paint();
  }
  function interrupt(why){if(!enabled||!ready)return;confirmDown='';reason=why;sync();}
  function resume(){if(!ready||!reason||page.hidden||!focused||user)return false;confirmDown='';reason='';sync();return true;}
  listen(off,host,'blur',()=>{focused=false;interrupt('focus');});
  listen(off,host,'focus',()=>{focused=true;paint();});
  listen(off,page,'visibilitychange',()=>{if(page.hidden)interrupt('focus');else{focused=page.hasFocus?.()??true;paint();}});
  listen(off,host,'pagehide',event=>{if(event.persisted)interrupt('focus');});
  listen(off,host,'pageshow',()=>{focused=page.hasFocus?.()??true;paint();});
  listen(off,host,'gamepaddisconnected',e=>onPadLost?.(e.gamepad?.index));
  listen(off,button,'click',resume);
  listen(off,modal,'cancel',e=>e.preventDefault());
  // A native held Enter can click an autofocus button on every repeat. Never let a key held
  // before returning to the tab, or a stale Space keyup, accept the safety dialog.
  const activation=e=>e.code==='Enter'||e.code==='NumpadEnter'||e.code==='Space';
  const cancelKey=e=>{e.preventDefault();e.stopImmediatePropagation();};
  listen(off,host,'keydown',e=>{
    if(!reason||user)return;
    if(e.code==='Escape'){cancelKey(e);return;} // do not open settings behind the modal
    if(e.target!==button||!activation(e))return;
    if(e.repeat){cancelKey(e);return;}
    confirmDown=e.code; // preserve native Enter/Space activation and assistive button clicks
  },true);
  listen(off,host,'keyup',e=>{
    if(!reason||user||e.target!==button||!activation(e))return;
    if(confirmDown!==e.code)cancelKey(e);
    confirmDown='';
  },true);
  return {interrupt,resume,setUser(value){user=!!value;confirmDown='';sync();},get held(){return !!reason;},
    ready(){ready=true;focused=page.hasFocus?.()??true;if(enabled&&(page.hidden||!focused))interrupt('focus');else paint();},
    dispose(){ready=false;for(const f of off)f();if(modal?.open)modal.close?.();}};
}
