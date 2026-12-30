export const touchPedals = Object.freeze(['throttle','brake','handbrake']);
const valid = new Set(['steering',...touchPedals]);
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));

/** Finger position measured from the visible centre of the wheel track.
 * A small centre dead zone and blended cubic progression give precision
 * on long curves without sacrificing the quick full-lock needed for drift. */
export function steeringAxis(clientX, rect) {
  if(!Number.isFinite(clientX)||!Number.isFinite(rect?.left)||!(rect?.width>0))return 0;
  const raw=clamp((clientX-rect.left-rect.width*.5)/(rect.width*.42),-1,1);
  const x=clamp((Math.abs(raw)-.065)/.935,0,1);
  return x===0?0:Math.sign(raw)*(.72*x+.28*x*x*x);
}

/** There is only one analog thumbstick, but any number of independent
 * pedal fingers. Releasing one finger never releases another action. */
export function createTouchState() {
  const pointerToAction=new Map();
  const holds={throttle:new Set(),brake:new Set(),handbrake:new Set()};
  let steerPointer=null, steer=0;
  const state={
    get steering(){return steer;},
    get steeringHeld(){return steerPointer!==null;},
    held(action){return Boolean(holds[action]?.size);},
    has(id){return pointerToAction.has(id);},
    actionFor(id){return pointerToAction.get(id);},
    press(action,id,value=0) {
      if(!valid.has(action)||!Number.isFinite(id)||pointerToAction.has(id))return false;
      if(action==='steering') {
        if(steerPointer!==null)return false;
        steerPointer=id;steer=Number.isFinite(value)?clamp(value,-1,1):0;
      } else holds[action].add(id);
      pointerToAction.set(id,action);return true;
    },
    move(id,value) {
      if(steerPointer!==id||!Number.isFinite(value))return false;
      const next=clamp(value,-1,1);
      const changed=next!==steer;steer=next;return changed;
    },
    release(id) {
      const action=pointerToAction.get(id);if(!action)return false;
      pointerToAction.delete(id);
      if(action==='steering'){steerPointer=null;steer=0;}else holds[action].delete(id);
      return true;
    },
    clear(){
      pointerToAction.clear();steerPointer=null;steer=0;
      for(const set of Object.values(holds))set.clear();
    }
  };
  return state;
}

/** Preserve existing WASD and Space. The analog value feeds exactly the
 * same [0,1] inputs as a keyboard, not an additional car/steering solver. */
export function mergeDriveInput(out, keys, touch) {
  const l=keys.has('KeyA'),r=keys.has('KeyD');
  const a=touch?.steering||0;
  const direction=l||r?Number(r)-Number(l):a;
  out.left=Math.max(0,-direction);out.right=Math.max(0,direction);
  out.steeringHeld=Boolean(l||r||touch?.steeringHeld);
  out.throttle=keys.has('KeyW')||touch?.held('throttle')?1:0;
  out.brake=keys.has('KeyS')||touch?.held('brake')?1:0;
  out.handbrake=keys.has('Space')||touch?.held('handbrake')?1:0;
  return out;
}