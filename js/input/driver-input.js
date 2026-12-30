// Device-local driver inputs. No ID, device serial, telemetry or network access.
export const DRIVER_KEY='nightdrive.driver-input.v1';
export const KEY_ACTIONS=Object.freeze({
  KeyW:'Газ',KeyS:'Тормоз / задний ход',KeyA:'Руль влево',KeyD:'Руль вправо',Space:'Ручной тормоз',
  KeyC:'Вид камеры',KeyF:'Фары',KeyR:'Вернуть на дорогу',KeyM:'Звук',KeyH:'Интерфейс',
  KeyI:'Зажигание',KeyZ:'Левый поворотник',KeyX:'Правый поворотник',KeyB:'Аварийка',
  KeyV:'Дворники',KeyU:'Руки водителя',KeyT:'Обогрев стекла',BracketLeft:'Приборы: темнее',BracketRight:'Приборы: ярче',
  ArrowLeft:'Сиденье влево',ArrowRight:'Сиденье вправо',ArrowUp:'Сиденье вперёд',ArrowDown:'Сиденье назад',
  PageUp:'Сиденье выше',PageDown:'Сиденье ниже',KeyQ:'Передача ниже',KeyE:'Передача выше',KeyG:'Омыватель',KeyJ:'Левое окно',KeyN:'Правое окно',KeyL:'Свет салона'
});
const names=Object.keys(KEY_ACTIONS);
const addedKeys=['KeyQ','KeyE','KeyG','KeyJ','KeyN','KeyL'];
const arrows=Object.freeze({ArrowUp:'KeyW',ArrowDown:'KeyS',ArrowLeft:'KeyA',ArrowRight:'KeyD'});
const safe=/^(?:Key[A-Z]|Digit[0-9]|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal)|Arrow(?:Up|Down|Left|Right)|Page(?:Up|Down)|Home|End|Space|Bracket(?:Left|Right)|Comma|Period|Slash|Semicolon|Quote|Backslash|Backquote|Minus|Equal|Intl(?:Backslash|Yen|Ro))$/;
export const bindable=code=>typeof code==='string'&&safe.test(code);
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
export function keyLabel(code){return ({Space:'Пробел',ArrowUp:'↑',ArrowDown:'↓',ArrowLeft:'←',ArrowRight:'→',PageUp:'PgUp',PageDown:'PgDn',BracketLeft:'[',BracketRight:']',Comma:',',Period:'.',Slash:'/',Semicolon:';',Quote:"'",Backslash:'\\',Minus:'−',Equal:'=',Backquote:'`'})[code]??String(code).replace(/^Key|^Digit/,'').replace(/^Numpad/,'Num ');}
export function createDriverProfile(storage){
  let map=new Map(),inverse=new Map(),deadzone=.12,padEnabled=true,counterBoost=true;const listeners=new Set();
  function install(candidate){
    const inverseNext=new Map();
    for(const action of names){const key=candidate.get(action)??action;
      if(!bindable(key)||inverseNext.has(key))return false;
      inverseNext.set(key,action);
    }
    map=candidate;inverse=inverseNext;return true;
  }
  install(new Map());
  try{const item=JSON.parse(storage?.getItem(DRIVER_KEY)??'null');if(item?.version===1){
    const candidate=new Map();
    for(const name of names)if(Object.hasOwn(item.binding??{},name)&&item.binding[name]!==name)candidate.set(name,item.binding[name]);
    // A v1 save may have assigned previously free Q/E/G/J/N/L to another action.
    // Preserve all old bindings and assign each new missing action a free
    // key rather than rejecting the entire custom mapping. Explicit new-action swaps
    // in newer saves remain valid and use the normal duplicate validation.
    const used=new Set(names.filter(name=>!addedKeys.includes(name)||Object.hasOwn(item.binding??{},name)).map(name=>candidate.get(name)??name));
    for(const name of addedKeys)if(!Object.hasOwn(item.binding??{},name)){
      let key=name;
      if(used.has(key))key=names.find(k=>!used.has(k)&&!addedKeys.includes(k))??Array.from({length:26},(_,i)=>'Key'+String.fromCharCode(65+i)).find(k=>!used.has(k)&&!addedKeys.includes(k));
      if(key){used.add(key);if(key!==name)candidate.set(name,key);}
    }
    install(candidate);if(Number.isFinite(item.deadzone))deadzone=clamp(item.deadzone,.02,.4);if(typeof item.pad==='boolean')padEnabled=item.pad;if(typeof item.counterBoost==='boolean')counterBoost=item.counterBoost;
  }}catch{}
  function publish(){const data=JSON.stringify({version:1,binding:Object.fromEntries(map),deadzone,pad:padEnabled,counterBoost});try{storage?.setItem(DRIVER_KEY,data);}catch{}for(const f of listeners)f();}
  return {
    get counterBoost(){return counterBoost;},get deadzone(){return deadzone;},get padEnabled(){return padEnabled;},get customized(){return map.size>0;},
    key(action){return map.get(action)??action;},
    canonical(raw){return inverse.get(raw)??null;},
    mapped(raw,scheme,scratch){scratch.clear();for(const key of raw){const code=inverse.get(key);if(!code)continue;
      // Preserve the alternative preset without stealing physical arrows that the player reassigned.
      scratch.add(scheme==='wasd-arrows'&&key===code&&Object.hasOwn(arrows,code)?arrows[code]:code);
    }return scratch;},
    rebind(action,physical){if(!Object.hasOwn(KEY_ACTIONS,action)||!bindable(physical))return null;
      const previous=map.get(action)??action,occupant=inverse.get(physical);if(previous===physical)return {swapped:null};
      const next=new Map(map);
      const put=(a,k)=>{if(a===k)next.delete(a);else next.set(a,k);};
      if(occupant)put(occupant,previous);put(action,physical);
      if(!install(next))return null;publish();return {swapped:occupant??null};
    },
    setDeadzone(value){if(!Number.isFinite(value))return;const v=clamp(value,.02,.4);if(v!==deadzone){deadzone=v;publish();}},
    setPad(value){if(typeof value==='boolean'&&value!==padEnabled){padEnabled=value;publish();}},
    setCounterBoost(value){if(typeof value==='boolean'&&value!==counterBoost){counterBoost=value;publish();}},
    reset(){install(new Map());deadzone=.12;padEnabled=true;counterBoost=true;publish();},
    onChange(fn){listeners.add(fn);return ()=>listeners.delete(fn);}
  };
}
const button=(pad,i)=>{const entry=pad.buttons?.[i];return clamp(Number.isFinite(entry?.value)?entry.value:entry?.pressed?1:0,0,1);};
const stick=(v,dz)=>Number.isFinite(v)&&Math.abs(v)>dz?Math.sign(v)*clamp((Math.abs(v)-dz)/(1-dz),0,1):0;
const neutral=out=>{out.steer=out.gas=out.brake=out.handbrake=out.shiftRequest=0;out.active=false;return out;};
// Only standard mapping: steering from the left stick, independent RT/LT triggers.
// Unknown wheel/pedal mappings are never guessed. No haptics, ID capture or stored hardware info.
export function createGamepadDriver({navigator:nav=globalThis.navigator,onDisconnect=()=>{}}={}){
  const out=neutral({});let slot=-1,armed=false,engaged=false,lastBumpers=0,reported='idle';
  const reset=()=>{armed=false;engaged=false;lastBumpers=0;neutral(out);};
  function lose(index){if(index!==slot||slot<0)return;const used=engaged;slot=-1;reset();reported='disconnected';if(used)onDisconnect();}
  return {state:out,reset,lose,get status(){return reported;},
    poll(profile){
      neutral(out);if(!profile.padEnabled){slot=-1;reset();reported='off';return out;}
      let pads;try{pads=nav?.getGamepads?.();}catch{}if(!pads){if(slot>=0)lose(slot);reported='unavailable';return out;}
      let pad=slot>=0?pads[slot]:null;
      if(slot>=0&&(!pad||pad.connected===false||pad.mapping!=='standard')){lose(slot);return out;}
      if(!pad){let other=false;
        for(let i=0;i<pads.length;i++){const p=pads[i];if(!p||p.connected===false)continue;
          if(p.mapping==='standard'){pad=p;slot=i;break;}other=true;}
        if(!pad){reported=other?'unsupported':'idle';return out;}
      }
      const d=profile.deadzone,steer=stick(pad.axes?.[0],d),gas=button(pad,7),brake=button(pad,6),handbrake=button(pad,0);
      // Small analogue trigger noise is not acceleration. Unlike steering, both pedal axes remain independent.
      const g=gas<=.025?0:(gas-.025)/.975,b=brake<=.025?0:(brake-.025)/.975,h=handbrake<=.04?0:handbrake;
      const bumpers=Number(button(pad,4)>.5)|Number(button(pad,5)>.5)<<1;
      if(!armed){if(steer||g||b||h||bumpers){reported='neutral';return out;}armed=true;}
      const rising=bumpers&~lastBumpers;lastBumpers=bumpers;
      // Standard LB/RB paddles: a fresh single edge only; never repeat while
      // held or deliver a simultaneous ambiguous command after interruption.
      out.shiftRequest=bumpers===1&&rising===1?-1:bumpers===2&&rising===2?1:0;
      reported='ready';out.steer=steer;out.gas=g;out.brake=b;out.handbrake=h;
      out.active=!!(steer||g||b||h||out.shiftRequest);engaged||=out.active;return out;
    }};
}
// Preserve R3's digital release model. Only intentional input outside the
// stick deadzone controls the analogue rack; deliberate keyboard/touch takes precedence.
export function mixGamepad(input,keys,touch,pad){
  const keySteer=keys.has('KeyA')||keys.has('KeyD'),touchSteer=!!touch?.steeringHeld;
  input.steeringAnalog=touchSteer&&!keySteer;
  // Source tag only. An analogue trigger or touch pedal keeps its own response.
  // Pass the exact target so a later replay/QA override cannot inherit keyboard shaping.
  input.keyboardThrottle=keys.has('KeyW')&&!touch?.held('throttle')&&!(pad?.gas>=input.throttle)?input.throttle:0;
  input.analogThrottleFloor=input.keyboardThrottle&&Number.isFinite(pad?.gas)?pad.gas:0;
  input.keyboardBrake=keys.has('KeyS')&&!touch?.held('brake')&&!(pad?.brake>=input.brake)?input.brake:0;
  input.analogBrakeFloor=input.keyboardBrake&&Number.isFinite(pad?.brake)?pad.brake:0;
  if(!pad)return input;
  if(!keySteer&&!touchSteer&&pad.steer){input.left=Math.max(0,-pad.steer);input.right=Math.max(0,pad.steer);input.steeringHeld=true;input.steeringAnalog=true;}
  input.throttle=Math.max(+input.throttle||0,pad.gas);input.brake=Math.max(+input.brake||0,pad.brake);
  input.handbrake=Math.max(+input.handbrake||0,pad.handbrake);return input;
}
