import * as T from 'three';

// Native E60 gauge face and real needle locations share the same model-space
// calibration. Nothing here changes the simulated speed or drivetrain.
const hubs=[-.472,-.3221], sweep=Math.PI*1.52;
const WARM_HUB=new T.Vector3(-.31764,.78591,-.7522), WARM_SWEEP=1.18;
const finite=(x,fallback=0)=>Number.isFinite(x)?x:fallback;
const ratio=(x,max=1)=>T.MathUtils.clamp(finite(x)/max,0,1);
export function instrumentTargets(s={}) {
  return [ratio(s.speed*3.6,330),ratio(s.rpm,9000)];
}
// Exponential response independent of display FPS. The tachometer follows an
// actual shift faster than the speedometer; no overshoot or invented rev sweep.
export function advanceGaugeReading(value,reading,dt,kind='speed') {
  reading=ratio(reading); value=ratio(value);
  if(!(dt>0)||!Number.isFinite(dt))return reading;
  const lambda=kind==='tach'?(reading>=value?19:15):kind==='warm'?5.5:13;
  return T.MathUtils.damp(value,reading,lambda,Math.min(dt,.25));
}
export function dialTexture(geometry) {
  const pos=geometry.attributes.position,uv=new T.BufferAttribute(new Float32Array(pos.count*2),2);
  for(let i=0;i<pos.count;i++){
    const x=pos.getX(i),dial=x<-.397?0:1;
    uv.setXY(i,(dial+.5+(x-hubs[dial])/.108)/2,.5-(pos.getY(i)-.797)/.108);
  }
  geometry.setAttribute('uv',uv);
  const canvas=document.createElement('canvas');canvas.width=2048;canvas.height=1024;
  const c=canvas.getContext('2d');
  c.fillStyle='#030302';c.fillRect(0,0,2048,1024);
  c.textAlign='center';c.textBaseline='middle';
  for(let dial=0;dial<2;dial++){
    c.save();c.translate(512+1024*dial,512);
    const steps=dial?45:33,zero=1.5*Math.PI-sweep/2;
    c.lineWidth=4;c.strokeStyle='#201c16';c.beginPath();c.arc(0,0,405,0,Math.PI*2);c.stroke();
    // E60 M dial: separated 10/20/40 km/h markings and 0.2/1k rpm ticks.
    // Narrow, crisp markings keep the amber individual glyphs visible at 720p.
    for(let i=0;i<=steps;i++){
      const n=dial?i/5:i*10,angle=zero+sweep*i/steps;
      const x=Math.cos(angle),y=Math.sin(angle),major=dial?i%5===0:i%4===0,mid=!dial&&i%2===0;
      const radius=major?332:mid?348:365,red=dial&&n>=8;
      c.strokeStyle=red?'#ff3e1b':major?'#fff9ef':mid?'#c5b7a3':'#b8aa96';c.lineWidth=major?15:mid?10:7;
      c.beginPath();c.moveTo(x*radius,y*radius);c.lineTo(x*394,y*394);c.stroke();
      if(major){c.fillStyle=red?'#ff633b':'#fff9ee';c.font=dial?'600 102px Arial':'600 91px Arial';c.fillText(String(n),x*265,y*265);}
    }
    c.fillStyle='#d3c3a9';c.font='600 42px Arial';c.fillText(dial?'1/min × 1000':'km/h',0,76);
    if(dial){
      // Small auxiliary arc below the tachometer. This is the existing native
      // heat needle, driven by the simulated engineWarm fraction (C/H, not a
      // fabricated coolant or oil temperature in degrees Celsius).
      const x=(WARM_HUB.x-hubs[1])*1024/.108,y=(.797-WARM_HUB.y)*1024/.108;
      for(let j=0;j<=4;j++){
        const a=Math.PI/2+WARM_SWEEP/2-j*WARM_SWEEP/4,co=Math.cos(a),si=Math.sin(a);
        c.strokeStyle=j===4?'#ef5f3b':'#a99881';c.lineWidth=j===0||j===4?8:5;
        c.beginPath();c.moveTo(x+co*232,y+si*232);c.lineTo(x+co*253,y+si*253);c.stroke();
      }
      c.font='600 36px Arial';c.fillStyle='#dbcab1';c.fillText('C',x-158,y+190);c.fillText('H',x+158,y+190);
    }
    c.restore();
  }
  const map=new T.CanvasTexture(canvas);map.flipY=false;map.colorSpace=T.SRGBColorSpace;map.name='E60 / calibrated illuminated dial marks';
  return map;
}

// The original LCD has no UVs or artwork. Use its native rectangle, not a
// floating HUD: amber gear plus green blinkers and blue beam status only when active.
function gearDisplay(model){
  const panel=model.getObjectsByProperty('isMesh',true).find(o=>o.material?.name==='digital_gauge');
  if(!panel||!globalThis.document?.createElement)return;
  const g=panel.geometry,pos=g.attributes.position;g.computeBoundingBox();
  const {min,max}=g.boundingBox,uv=new T.BufferAttribute(new Float32Array(pos.count*2),2);
  for(let i=0;i<pos.count;i++)uv.setXY(i,(pos.getX(i)-min.x)/Math.max(1e-8,max.x-min.x),(max.y-pos.getY(i))/Math.max(1e-8,max.y-min.y));
  g.setAttribute('uv',uv);
  const canvas=document.createElement('canvas');canvas.width=256;canvas.height=320;
  const c=canvas.getContext('2d'),map=new T.CanvasTexture(canvas);
  map.flipY=false;map.colorSpace=T.SRGBColorSpace;map.name='BMW / gear and actual status';
  const m=panel.material;m.map=m.emissiveMap=map;m.emissive=new T.Color(0xffffff);m.emissiveIntensity=1.36;
  let previous;
  function arrow(x,sign){
    c.save();c.translate(x,225);c.scale(sign,1);c.fillStyle='#58d774';c.beginPath();c.moveTo(-26,-8);c.lineTo(3,-8);c.lineTo(3,-19);c.lineTo(25,0);c.lineTo(3,19);c.lineTo(3,8);c.lineTo(-26,8);c.closePath();c.fill();c.restore();
  }
  return (gear,context={})=>{
    const value=Number.isFinite(gear)?gear<0?'R':gear>0?String(Math.round(gear)):'N':'N';
    const signature=[value,!!context.left,!!context.right,!!context.high].join(':');
    if(previous===signature)return;previous=signature;
    c.fillStyle='#030201';c.fillRect(0,0,256,320);
    c.fillStyle='#ffae5d';c.textAlign='center';c.textBaseline='middle';c.font='600 132px Arial';c.fillText(value,128,121);
    if(context.left)arrow(48,-1);if(context.right)arrow(208,1);
    if(context.high){c.strokeStyle='#75bcff';c.lineWidth=7;c.beginPath();c.arc(125,225,18,-Math.PI/2,Math.PI/2);c.stroke();for(const y of [212,225,238]){c.beginPath();c.moveTo(98,y);c.lineTo(118,y);c.stroke();}}
    map.needsUpdate=true;
  };
}

// Exact hub locations from the two gauge needle POSITION streams in the
// existing BMW GLB; transform original mesh about its actual hub.
export function createCockpitInstruments(model) {
  const display=gearDisplay(model);
  const speed=model.getObjectByName('bmw_m5_09_cockpit_speed_min_gauge_needle_'),tach=model.getObjectByName('bmw_m5_09_cockpit_tach_min_gauge_needle_');
  const heat=model.getObjectByName('bmw_m5_09_cockpit_interior_gauge_needle_');
  const axis=new T.Vector3(0,.13,1).normalize();
  const temp=new T.Quaternion(),matrix=new T.Matrix4(),a=new T.Matrix4(),b=new T.Matrix4();
  const mounts=[{node:speed,hub:new T.Vector3(hubs[0],.797,-.754),value:0,kind:'speed'},
    {node:tach,hub:new T.Vector3(hubs[1],.797,-.754),value:0,kind:'tach'},
    {node:heat,hub:WARM_HUB,value:.5,kind:'warm'}];
  for(const mount of mounts){if(!mount.node)continue;mount.node.updateMatrix();mount.base=mount.node.matrix.clone();mount.node.matrixAutoUpdate=false;}
  let context={};
  return {
    setContext(value={}){context=value;},
    update(dt,s) {
      display?.(s.gear,context);
      const reading=[...instrumentTargets(s),ratio(context.engineWarm)];
      mounts.forEach((mount,i)=>{
        if(!mount.node||(i===2&&!Number.isFinite(context.engineWarm)))return;
        mount.value=advanceGaugeReading(mount.value,reading[i],dt,mount.kind);
        const h=mount.hub;temp.setFromAxisAngle(axis,i===2?(mount.value-.5)*WARM_SWEEP:-mount.value*sweep);
        matrix.makeRotationFromQuaternion(temp);a.makeTranslation(h.x,h.y,h.z);b.makeTranslation(-h.x,-h.y,-h.z);
        mount.node.matrix.copy(mount.base).multiply(a).multiply(matrix).multiply(b);mount.node.matrixWorldNeedsUpdate=true;
      });
    },diagnostics(){return mounts.map(m=>({kind:m.kind,value:m.value,present:!!m.node}));}
  };
}

// Light, physical windscreen wipers. Coordinates fit the front windshield
// bounds measured in the existing GLB, not screen-space decoration.
export function createWipers(body,onSweep) {
  const group = new T.Group();
  group.name = 'Front windshield wipers';
  body.add(group);
  const material = new T.MeshStandardMaterial({color:0x111315,roughness:.85,metalness:.18});
  const rod = new T.CylinderGeometry(.01,.01,1,6);
  const bladeShape = new T.BoxGeometry(.012,.012,1);
  const up = new T.Vector3(0,.466,.885), across=new T.Vector3(1,0,0), normal=new T.Vector3(0,.885,-.466);
  const axisY=new T.Vector3(0,1,0),axisZ=new T.Vector3(0,0,1);
  const end=new T.Vector3(),a=new T.Vector3(),b=new T.Vector3(),dir=new T.Vector3(),v=new T.Vector3();
  const wipers=[-.45,.11].map((x,i)=>{
    const anchor=new T.Vector3(x,.861,-1.035).addScaledVector(normal,.025);
    const arm=new T.Mesh(rod,material),blade=new T.Mesh(bladeShape,material);
    group.add(arm,blade);
    return {anchor,arm,blade,i};
  });
  const beam=(mesh,p,q,axis)=>{
    dir.subVectors(q,p);
    const len=dir.length();
    mesh.position.copy(p).addScaledVector(dir,.5);
    mesh.quaternion.setFromUnitVectors(axis,dir.multiplyScalar(1/Math.max(len,1e-5)));
    mesh.scale.set(1,axis===axisY?len:1,axis===axisZ?len:1);
  };
  return {
    update(time,speed=16,frame=null) {
      const phase=((time+1.1)%6.2+6.2)%6.2;
      const sweep=frame?.progress??(phase<1.6?(1-Math.cos(phase/1.6*Math.PI*2))*.5:0);
      // The outbound stroke clears fine spray by angle (not the whole
      // windshield at once); it slowly collects again between strokes.
      if(onSweep){
        const pass=phase<.8?sweep:phase<1.6?1:0;
        const deposit=phase<1.6?1:T.MathUtils.clamp((phase-1.6)/4.6,0,1);
        onSweep(frame?.pass??pass,frame?.deposit??deposit,{time,speed,wiperTimeline:frame?.timeline,washerActive:frame?.washerActive===true});
      }
      for(const {anchor,arm,blade,i} of wipers){
        const angle=.07+sweep*(i===0?1.07:1.04);
        v.copy(across).multiplyScalar(Math.cos(angle)).addScaledVector(up,Math.sin(angle));
        end.copy(anchor).addScaledVector(v,i===0?.37:.32);
        beam(arm,anchor,end,axisY);
        // Flat blade extends either side of the arm's attachment; kept on the glass plane.
        const tilt=angle+.13;
        dir.copy(across).multiplyScalar(Math.cos(tilt)).addScaledVector(up,Math.sin(tilt));
        a.copy(end).addScaledVector(dir,-.21);
        b.copy(end).addScaledVector(dir,.21);
        beam(blade,a,b,axisZ);
      }
    }
  };
}
