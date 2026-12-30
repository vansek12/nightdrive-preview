// The cursor remains the player's ordinary browser cursor. We handle only
// an intentional hold-drag that began on the actual 3D canvas. No Pointer
// Lock, global mouse hooks, cursor warping, keyboard or vehicle-input writes.
const UI_OVERLAYS=[
  '#hud #top-bar > *','#hud #turn-hint','#hud #cluster','#hud #drift-box','#hud #help',
  '#touch-controls .touch-wheel','#touch-controls .touch-drive-pedals','#touch-controls .touch-actions',
  '.settings-launch','#status:not([hidden])'
].join(',');
export function overSceneUi(page,host,x,y){
  if(page?.querySelector?.('#drive-settings')?.open)return true;
  if(!Number.isFinite(x)||!Number.isFinite(y))return true;
  for(const node of page?.querySelectorAll?.(UI_OVERLAYS)??[]){
    if(node.hidden)continue;
    const rect=node.getBoundingClientRect?.();
    if(!rect||rect.width<=0||rect.height<=0||x<rect.left||x>=rect.right||y<rect.top||y>=rect.bottom)continue;
    const style=host.getComputedStyle?.(node);
    if(style&&(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)===0))continue;
    return true;
  }
  return false;
}
const finger=e=>e.pointerType==='touch'||e.pointerType==='pen';
function touchSensitivity(canvas){
  const r=canvas.getBoundingClientRect?.();
  // CSS pixels, not device pixels. A short drag on a phone should turn a
  // comparable part of the neck's range as one on a desktop.
  const extent=Math.min(r?.width??600,r?.height??600);
  return Math.max(.85,Math.min(2.1,660/Math.max(240,extent)));
}

export function attachHeadLook({view,getCanvas,enabled=()=>true,page=globalThis.document,host=globalThis}){
  let active=null,disposed=false;
  const cleanup=[];
  const listen=(target,type,fn,options)=>{
    if(!target?.addEventListener)return;
    target.addEventListener(type,fn,options);cleanup.push(()=>target.removeEventListener(type,fn,options));
  };
  function allowed(){return !disposed&&!page?.hidden&&!view.external&&enabled();}
  function release(immediate=false){
    // Remove ownership before releasing capture; browsers can dispatch
    // lostpointercapture synchronously. An unrelated pointer never gets touched.
    const drag=active;active=null;
    view.endHeadLook(immediate);
    if(drag){try{if(drag.canvas.hasPointerCapture?.(drag.id))drag.canvas.releasePointerCapture(drag.id);}catch{}}
  }
  function reconcile(){
    if(active&&(!allowed()||active.canvas!==getCanvas()))release(true);
  }
  function down(e){
    reconcile();
    if(active||!allowed()||e.defaultPrevented)return;
    const canvas=getCanvas();
    // Hit testing must start on this exact canvas. In particular, never
    // take over a steering slider, pedal or a transparent HUD's visible area.
    if(!canvas||e.target!==canvas||overSceneUi(page,host,e.clientX,e.clientY))return;
    if(e.button!==0||(!finger(e)&&e.pointerType!=='mouse'))return;
    if(!Number.isFinite(e.pointerId)||!view.beginHeadLook())return;
    active={id:e.pointerId,canvas,x:e.clientX,y:e.clientY,touch:finger(e),scale:finger(e)?touchSensitivity(canvas):1};
    // Ordinary DOM capture routes this pointer's events if it leaves the
    // canvas; it neither locks nor hides/moves the desktop cursor.
    try{canvas.setPointerCapture?.(e.pointerId);}catch{}
    if(e.cancelable)e.preventDefault();
  }
  function move(e){
    reconcile();
    if(!active||e.pointerId!==active.id)return;
    if(!active.touch&&Number.isFinite(e.buttons)&&!(e.buttons&1)){release(false);return;}
    if(!Number.isFinite(e.clientX)||!Number.isFinite(e.clientY))return;
    const dx=e.clientX-active.x,dy=e.clientY-active.y;
    active.x=e.clientX;active.y=e.clientY;
    if(!view.dragHeadLook(dx,dy,active.scale))release(true);
    if(e.cancelable)e.preventDefault();
  }
  const up=e=>{if(active&&active.id===e.pointerId)release(false);};
  const interrupted=e=>{if(active&&active.id===e.pointerId)release(true);};
  function out(e){
    // If capture was unavailable and the pointer leaves the browser, there
    // may never be a matching pointerup. The next hover must not keep looking.
    if(active&&active.id===e.pointerId&&e.relatedTarget===null&&!active.canvas.hasPointerCapture?.(active.id))release(true);
  }
  const cancel=()=>release(true);
  listen(host,'pointerdown',down,{capture:true,passive:false});
  listen(host,'pointermove',move,{capture:true,passive:false});
  listen(host,'pointerup',up,true);
  listen(host,'pointercancel',interrupted,true);
  listen(host,'lostpointercapture',interrupted,true);
  listen(host,'pointerout',out,true);
  listen(host,'blur',cancel);
  listen(host,'pagehide',cancel);
  listen(host,'orientationchange',cancel);
  listen(host,'keydown',e=>{if(e.code==='Escape')cancel();},true);
  listen(page,'visibilitychange',()=>{if(page.hidden)cancel();});
  return {get active(){return active?.id??null;},cancel,reconcile,
    dispose(){if(disposed)return;disposed=true;cancel();for(const off of cleanup)off();}
  };
}
