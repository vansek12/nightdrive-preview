import * as T from 'three';

// All blade users share the same simulation-time outbound and return passes.
const MODES=Object.freeze(['off','intermittent','slow','fast']);
const CYCLE={intermittent:[1.6,6.2],slow:[1.35,1.35],fast:[.85,.85]};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const phaseAt=t=>((t+1.1)%6.2+6.2)%6.2;
export const CABIN_KEYS=Object.freeze({KeyI:'ignition',KeyZ:'leftSignal',KeyX:'rightSignal',KeyB:'hazards',KeyV:'wipers',BracketLeft:'dimmerDown',BracketRight:'dimmerUp',KeyU:'hands',KeyT:'defrost',KeyG:'washer',KeyJ:'windowDriver',KeyN:'windowPassenger',KeyL:'domeLight'});

export function createWiperTimeline(){
  let mode='intermittent',custom=false,lastTime=0,next=Infinity,events=[],washQueue=0,washUntil=-Infinity,sprays=[];
  const event=(start,duration=CYCLE[mode]?.[0])=>({start,duration});
  const schedule=t=>{
    if(!Number.isFinite(next))return;
    const period=CYCLE[mode]?.[1]??1.05;
    // Preserve both finite washer strokes before skipping ancient repeated
    // dry cycles; the first regular intermittent cycle waits for its period.
    while(washQueue>0&&next<=t+1e-9){
      events.push(event(next,1.05));washQueue--;
      next+=washQueue>0?1.05:mode==='off'?Infinity:Math.max(1.05,period);
    }
    if(t-next>period*128)next+=Math.floor((t-next)/period-128)*period;
    while(next<=t+1e-9){if(mode==='off'){next=Infinity;break;}events.push(event(next));next+=period;}
    if(events.length>128)events.splice(0,events.length-128);
  };
  function reset(t=0){
    custom=mode!=='intermittent';events=[];washQueue=0;washUntil=-Infinity;sprays=[];
    next=custom&&mode!=='off'?t:Infinity;lastTime=t;
    if(custom)schedule(t);
  }
  function advance(t){
    if(t<lastTime-1e-6)reset(t);
    if(custom)schedule(t);lastTime=t;
  }
  function makeCustom(t){
    if(custom)return;
    const start=t-phaseAt(t);events=Array.from({length:6},(_,i)=>({start:start-(5-i)*6.2,duration:1.6}));custom=true;
  }
  function at(now){
    if(!custom){
      const phase=phaseAt(now),start=now-phase;
      const lastFraction=f=>f<0||f>.5?-Infinity:start+(phase>=1.6*(1-f)?1.6*(1-f):phase>=1.6*f?1.6*f:1.6*(1-f)-6.2);
      return {lastFraction,lastArrival:a=>a>=0&&a<=1?lastFraction(Math.acos(1-2*a)/(2*Math.PI)):-Infinity,since:t=>start+1.6>=t};
    }
    let i=events.length-1;while(i>=0&&events[i].start>now+1e-9)i--;
    const cur=events[i],prev=events[i-1];
    const lastFraction=f=>{
      if(f<0||f>.5)return -Infinity;
      if(cur){const b=cur.start+cur.duration*(1-f),o=cur.start+cur.duration*f;
        if(now+1e-9>=b)return b;if(now+1e-9>=o)return o;}
      return prev?prev.start+prev.duration*(1-f):-Infinity;
    };
    return {lastFraction,lastArrival:a=>a>=0&&a<=1?lastFraction(Math.acos(1-2*a)/(2*Math.PI)):-Infinity,since:t=>!!cur&&cur.start+cur.duration>=t};
  }
  const api={
    get mode(){return mode;},at,reset,
    // The local spray itself is a dated event, not just a sampled boolean.
    // Low-frequency pane uploads can recover the exact wetting interval even
    // if the pump has already stopped. Never replay a historic spray on reset.
    washerDose(from,to){
      if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return 0;
      let seconds=0;
      for(const s of sprays)seconds+=Math.max(0,Math.min(to,s.end)-Math.max(from,s.start));
      return seconds;
    },
    isWasherStroke(t){return sprays.some(s=>t>=s.park-1e-7&&t<=s.cleanUntil+1e-7);},
    setMode(nextMode,t=lastTime){
      if(!MODES.includes(nextMode)||nextMode===mode)return false;
      advance(t);
      makeCustom(t);
      const last=events.at(-1),park=Math.max(t,(last?.start??t)+(last?.duration??0));
      mode=nextMode;next=mode==='off'&&!washQueue?Infinity:park;
      schedule(t);return true;
    },
    cycle(t){return api.setMode(MODES[(MODES.indexOf(mode)+1)%MODES.length],t);},
    wash(t=lastTime){
      advance(t);if(t<washUntil||washQueue>0)return false;
      makeCustom(t);const last=events.at(-1),park=Math.max(t,(last?.start??t)+(last?.duration??0));
      washUntil=t+.42;washQueue=2;next=park;
      sprays.push({start:t,end:washUntil,park,cleanUntil:park+2.10});
      if(sprays.length>64)sprays.splice(0,sprays.length-64);
      schedule(t);return true;
    },
    sample(t){
      advance(t);
      const oldPhase=phaseAt(t),last=events.at(-1),phase=custom?(last?t-last.start:Infinity):oldPhase,duration=custom?(last?.duration??1.6):1.6;
      const active=phase>=0&&phase<duration,angle=active?phase/duration*Math.PI*2:0;
      const progress=active?(1-Math.cos(angle))*.5:0;
      return {active,progress,washerActive:t<washUntil,motion:active?clamp(Math.abs(Math.sin(angle))*1.6/duration,0,1):0,
        pass:active?(phase<duration/2?progress:1):0,deposit:active?1:clamp((phase-duration)/4.6,0,1),
        timeline:custom?api:null};
    }
  };return api;
}
export function createCabinControls(){
  const wipers=createWiperTimeline();
  const state={ignitionOn:true,signal:'off',brightness:1,hands:true,defrost:true,windowDriver:0,windowPassenger:0,domeLight:false};
  const actual={windowDriver:0,windowPassenger:0},stroke={windowDriver:null,windowPassenger:null},keys=['windowDriver','windowPassenger'];
  let blinkStart=0,now=0,motionDriver=0,motionPassenger=0;
  const duration=1.35; // bounded position trajectory; a full motor stroke is 1.35s
  // Integrated trapezoidal speed: 80ms full-stroke acceleration/deceleration,
  // constant travel in the middle. Symmetric endpoints keep the nominal time
  // and midpoint, rather than a frame-dependent interpolation or snap.
  const ease=x=>{const r=.06;x=clamp(x,0,1);return x<r? x*x/(2*r*(1-r)):x>1-r?1-(1-x)**2/(2*r*(1-r)):(x-r/2)/(1-r);};
  function retarget(key,target){
    const from=actual[key];state[key]=target;
    if(stroke[key]?.to===target)return;
    const travel=Math.abs(target-from);stroke[key]=travel>1e-8?{from,to:target,start:now,seconds:travel*duration}:null;
    if(!stroke[key])actual[key]=target;
  }
  function advance(t){
    if(!Number.isFinite(t))t=now;
    motionDriver=motionPassenger=0;
    if(t<now){now=t;for(const key of keys){stroke[key]=null;retarget(key,clamp(state[key],0,1));}return 0;}
    const dt=t-now;now=t;let movement=0;
    for(const key of keys){
      const target=clamp(Number.isFinite(state[key])?state[key]:0,0,1),m=stroke[key];
      const prev=actual[key];
      if(m){const x=(now-m.start)/m.seconds;actual[key]=x>=1?m.to:m.from+(m.to-m.from)*ease(x);if(x>=1)stroke[key]=null;}
      if((stroke[key]?.to??actual[key])!==target)retarget(key,target);
      // Motor follows the derivative of this exact glass trajectory. A
      // render repeated at the same physics time must not emit a switch click.
      // Pausing the session silences the entire driving audio mix separately.
      const active=stroke[key],x=active?clamp((now-active.start)/active.seconds,0,1):0;
      const signed=active?Math.sign(active.to-active.from)*clamp(Math.min(x/.06,(1-x)/.06,1)/.94,0,1):0;
      if(key==='windowDriver')motionDriver=signed;else motionPassenger=signed;
      // Retain original frame-average scalar for old diagnostics/consumers.
      if(dt>0)movement=Math.max(movement,Math.abs(actual[key]-prev)*duration/dt);
    }return clamp(movement,0,1);
  }
  return {state,wipers,
    restoreWindows(p,t=now){advance(t);for(const key of keys)if(Number.isFinite(p?.[key])){
      actual[key]=state[key]=clamp(p[key]/100,0,1);stroke[key]=null;
    }motionDriver=motionPassenger=0;},
    setWindowTarget(key,amount,t=now){if(Object.hasOwn(actual,key)&&Number.isFinite(amount)){advance(t);retarget(key,clamp(amount,0,1));}},
    action(name,t=now){
      advance(t);t=now;
      switch(name){
        case 'ignition':state.ignitionOn=!state.ignitionOn;break;
        case 'leftSignal':case 'rightSignal':case 'hazards':{
          const target=name==='leftSignal'?'left':name==='rightSignal'?'right':'hazards';
          state.signal=state.signal===target?'off':target;blinkStart=t;break;
        }
        case 'wipers':wipers.cycle(t);break;
        case 'dimmerDown':state.brightness=clamp(Math.round((state.brightness-.2)*10)/10,.2,1);break;
        case 'dimmerUp':state.brightness=clamp(Math.round((state.brightness+.2)*10)/10,.2,1);break;
        case 'hands':state.hands=!state.hands;break;
        case 'defrost':state.defrost=!state.defrost;break;
        case 'washer':wipers.wash(t);break;
        case 'windowDriver':case 'windowPassenger':retarget(name,state[name]>.5?0:1);break;
        case 'domeLight':state.domeLight=!state.domeLight;break;
        default:return false;
      }return true;
    },
    sample(t){
      const windowMovement=advance(t),wiper=wipers.sample(now);const lit=state.signal!=='off'&&((Math.max(0,now-blinkStart)% .8)<.4);
      return {wiper,washerActive:wiper.washerActive,windowDriver:actual.windowDriver,windowPassenger:actual.windowPassenger,windowMovement,windowMotionDriver:motionDriver,windowMotionPassenger:motionPassenger,domeLight:state.domeLight,left:lit&&(state.signal==='left'||state.signal==='hazards'),
        right:lit&&(state.signal==='right'||state.signal==='hazards')};
    },
    serialize(){return {wipers:wipers.mode,brightness:state.brightness,hands:state.hands,defrost:state.defrost,windowDriver:Math.round(state.windowDriver*100),windowPassenger:Math.round(state.windowPassenger*100),domeLight:state.domeLight};}
  };
}
export function cabinPreferences(cabin,p,t){
  if(typeof p.hands==='boolean')cabin.state.hands=p.hands;
  if(typeof p.defrost==='boolean')cabin.state.defrost=p.defrost;
  if(Number.isFinite(p.instrumentDimmer))cabin.state.brightness=clamp(p.instrumentDimmer/100,.2,1);
  if(p.wiperMode!==undefined)cabin.wipers.setMode(p.wiperMode,t);
  for(const key of ['windowDriver','windowPassenger'])if(Number.isFinite(p[key]))cabin.setWindowTarget(key,p[key]/100,t);
  if(typeof p.domeLight==='boolean')cabin.state.domeLight=p.domeLight;
}
export function attachCabinIndicators(page=document){
  const arrow=page.querySelector('[data-cabin-signals]'),engine=page.querySelector('[data-cabin-engine]');
  let last='none',lastEngine='';
  return (frame,simulation)=>{
    const state=frame.left?(frame.right?'both':'left'):(frame.right?'right':'none');
    if(arrow&&last!==state){last=state;arrow.textContent=({left:'◀',right:'▶',both:'◀ ▶',none:''})[state];}
    const status=simulation.engineStarting?'ЗАПУСК':simulation.engineRunning===false?'ДВИГАТЕЛЬ ВЫКЛ':'';
    if(engine&&lastEngine!==status){lastEngine=status;engine.textContent=status;}
  };
}


// Move only the two authored front panes. A source artist's LF/RF labels
// need not agree with the driving orientation after the model's transforms.
// Measure each pane in actual body metres and map the travel into its parent.
export function bindCabinWindows(body,panes){
  body.updateWorldMatrix(true,true);
  const inverse=body.matrixWorld.clone().invert(),matrix=new T.Matrix4(),point=new T.Vector3(),box=new T.Box3();
  const bindings=panes.filter(mesh=>mesh?.geometry?.attributes?.position&&mesh.parent).map(mesh=>{
    matrix.multiplyMatrices(inverse,mesh.matrixWorld);box.makeEmpty();
    const vertices=mesh.geometry.attributes.position;
    for(let i=0;i<vertices.count;i++)box.expandByPoint(point.fromBufferAttribute(vertices,i).applyMatrix4(matrix));
    const side=box.getCenter(point).x<0?'driver':'passenger',height=box.max.y-box.min.y;
    const parentInverse=mesh.parent.matrixWorld.clone().invert();
    const center=new T.Vector3().applyMatrix4(body.matrixWorld).applyMatrix4(parentInverse);
    // Slight outward travel follows the side glazing rake into the door skin;
    // the whole pane lives below the belt line by the end of its movement.
    const delta=new T.Vector3((side==='driver'?-1:1)*Math.min(.045,height*.1),-height-.012,0)
      .applyMatrix4(body.matrixWorld).applyMatrix4(parentInverse).sub(center);
    return {mesh,side,height,origin:mesh.position.clone(),delta,originalVisible:mesh.visible,open:0};
  });
  return {set(driver=0,passenger=0){
    for(const b of bindings){
      const input=b.side==='driver'?driver:passenger,open=clamp(Number.isFinite(input)?input:0,0,1);
      if(open===b.open)continue;b.open=open;b.mesh.position.copy(b.origin).addScaledVector(b.delta,open);
      b.mesh.visible=b.originalVisible&&open<.999;
    }
  },dispose(){for(const b of bindings){b.mesh.position.copy(b.origin);b.mesh.visible=b.originalVisible;b.open=0;}},diagnostics(){return bindings.map(b=>({side:b.side,mesh:b.mesh.name,height:b.height,position:b.open,visible:b.mesh.visible,travel:b.delta.toArray()}));}};
}
