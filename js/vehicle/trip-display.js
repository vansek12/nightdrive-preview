import * as T from 'three';
import {upcomingBend,turnWarningLevel} from '../ui/route-navigation.js';

const amber='#ffa14f',white='#eaf4fb',green='#62d57b',blue='#6daeff';
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),number=x=>Number.isFinite(x)?x:0;
// Every indicator comes from solved state or the actual cabin switches. The
// warm bar is the simulated heat fraction, not an invented coolant reading.
export function tripPresentation(s={},p={},climate=null,context={},bend={}){
  const speed=Math.max(0,number(s.speed)*3.6),turn=!!p.hints&&bend.visible===true;
  const gear=Number.isFinite(s.gear)?s.gear<0?'R':s.gear>0?(p.transmissionMode==='manual'?'M':'D')+Math.round(s.gear):'N':'—';
  const meters=turn?Math.max(0,Math.round(number(Number.isFinite(bend.distance)?bend.distance:bend.apex)/5)*5):0;
  const temp=Number.isFinite(climate?.airTemperature)?`${Math.round(climate.airTemperature)}°C`:'—';
  const warm=Number.isFinite(context.engineWarm)?clamp(context.engineWarm,0,1):null;
  return {speed,turn,side:turn?bend.side:null,meters,gear,temp,warm,distance:(Math.max(0,number(s.distance))/1000).toFixed(1),
    warning:turn?turnWarningLevel(speed,bend):'normal',advisory:turn?bend.advisoryKph:null,
    left:context.left===true,right:context.right===true,high:context.high===true};
}

// A real local decoder state, independent of the route advisory. The default
// demo title is not advertised as playing until the driver actually selects it.
export function mediaPresentation(stereo){
  const duration=Math.max(0,number(stereo?.duration)),elapsed=clamp(number(stereo?.currentTime),0,duration||0);
  const playing=stereo?.playing===true,audible=stereo?.audible===true;
  const active=!!stereo&&(stereo.local===true||playing||audible||duration>0);
  const clean=String(stereo?.title??'').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim();
  const count=Array.isArray(stereo?.tracks)?stereo.tracks.length:0;
  return {active,playing,audible,title:active?(clean||'Без названия'):'Выбрать музыку',elapsed,duration,
    progress:duration?elapsed/duration:0,index:count?clamp(Math.round(number(stereo?.index))+1,1,count):0,count,
    local:stereo?.local===true,level:clamp(number(stereo?.level),0,1),error:!!stereo?.error};
}
const mediaClock=t=>`${Math.floor(t/60)}:${String(Math.floor(t%60)).padStart(2,'0')}`;
function titleLines(title){
  const chars=Array.from(title),max=27;
  if(chars.length<=max)return [title];
  let first=chars.slice(0,max).join(''),at=first.lastIndexOf(' ');
  if(at<12)at=max;
  const a=chars.slice(0,at).join('').trim(),rest=chars.slice(at).join('').trim(),more=Array.from(rest);
  return [a,more.length>max?more.slice(0,max-1).join('')+'…':rest];
}
// Two measured dashboard recesses in the original BMWs. Single existing
// texture for navigation, actual operating state and stereo. No HUD layer.
export function createTripDisplay(body,vehicleId,profile){
  if(!globalThis.document?.createElement)return null;
  const m2=vehicleId==='m2',canvas=document.createElement('canvas');canvas.width=640;canvas.height=256;
  const ctx=canvas.getContext('2d'),map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;map.name='NightDrive / trip display';
  const face=new T.MeshStandardMaterial({color:0x101419,roughness:.36,emissive:0xffffff,emissiveMap:map});
  const display=new T.Mesh(new T.PlaneGeometry(m2?.178:.189,m2?.071:.076),face);
  display.name=m2?'NightDrive / on-board media':'NightDrive / on-board navigation';
  if(m2){display.position.set(-.005,.998,-.420);display.rotation.set(-.266,-.133,0,'YXZ');}
  else{display.position.set(.001,.819,-.747);display.rotation.x=.30;}
  body.add(display);
  const bend={};let nextNav=-1,nextPaint=-1,previousTime=-1,previousSignal='',previousData=null;
  function drawText(text,x,y,size,color,align='left',width=640){ctx.fillStyle=color;ctx.font='600 '+size+'px Arial';ctx.textAlign=align;ctx.textBaseline='alphabetic';ctx.fillText(String(text),x,y,width);}
  function drawArrow(direction,color){
    ctx.save();ctx.translate(95,85);if(direction==='left')ctx.scale(-1,1);
    ctx.strokeStyle=color;ctx.lineWidth=20;ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();
    ctx.moveTo(-26,56);ctx.lineTo(-26,5);
    if(direction){ctx.quadraticCurveTo(-26,-23,6,-23);ctx.lineTo(59,-23);ctx.moveTo(23,-59);ctx.lineTo(59,-23);ctx.lineTo(23,13);}
    else{ctx.lineTo(-26,-48);ctx.moveTo(-62,-12);ctx.lineTo(-26,-48);ctx.lineTo(10,-12);}
    ctx.stroke();ctx.restore();
  }
  function statusArrow(x,y,sign){
    ctx.save();ctx.translate(x,y);ctx.scale(sign,1);ctx.fillStyle=green;ctx.beginPath();ctx.moveTo(-14,-4);ctx.lineTo(0,-4);ctx.lineTo(0,-11);ctx.lineTo(15,0);ctx.lineTo(0,11);ctx.lineTo(0,4);ctx.lineTo(-14,4);ctx.closePath();ctx.fill();ctx.restore();
  }
  function beamIcon(x,y){
    ctx.strokeStyle=blue;ctx.lineWidth=4;ctx.beginPath();ctx.arc(x+1,y,10,-Math.PI/2,Math.PI/2);ctx.stroke();
    for(const dy of [-7,0,7]){ctx.beginPath();ctx.moveTo(x-15,y+dy);ctx.lineTo(x-1,y+dy);ctx.stroke();}
  }
  function heatBar(w){
    if(w===null)return;
    // Thermometer and a proportional warm-up bar; no numerical engine deg C.
    ctx.strokeStyle=amber;ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(310,210);ctx.lineTo(310,229);ctx.stroke();
    ctx.fillStyle=amber;ctx.beginPath();ctx.arc(310,231,5,0,Math.PI*2);ctx.fill();
    for(let i=0;i<5;i++){ctx.fillStyle=w>0&&i<Math.ceil(w*5)?amber:'#493226';ctx.fillRect(323+i*14,219,10,16);}
  }
  function drawMedia(d){
    const m=d.media;ctx.fillStyle='#080b0f';ctx.fillRect(0,0,640,256);
    drawText('MEDIA',20,39,31,amber,'left',150);
    drawText(m.playing?'▶':m.active?'Ⅱ':'O',622,39,29,white,'right',90);
    ctx.fillStyle='#392d24';ctx.fillRect(19,54,602,2);
    const lines=titleLines(m.title);
    drawText(lines[0],20,112,49,white,'left',600);
    if(lines.length>1)drawText(lines[1],20,162,43,white,'left',600);
    else drawText(m.error?'Файл недоступен':m.active?(m.playing?'ВОСПРОИЗВЕДЕНИЕ':'ПАУЗА'):'O  ·  ЛОКАЛЬНЫЕ ФАЙЛЫ',20,163,32,amber,'left',600);
    ctx.fillStyle='#3b3e40';ctx.fillRect(20,184,600,7);
    if(m.progress>0){ctx.fillStyle=amber;ctx.fillRect(20,184,600*m.progress,7);}
    drawText(m.active?mediaClock(m.elapsed)+' / '+mediaClock(m.duration):'—:—',20,233,35,amber,'left',280);
    if(m.active&&m.count)drawText(`${m.index} / ${m.count}`,620,233,35,white,'right',172);
    else drawText(d.temp,620,233,35,white,'right',172);
  }
  return {
    update(s,p,stereo,external,climate=null,context={}){
      if(external)return;
      if(s.time<previousTime)nextNav=nextPaint=-1;previousTime=s.time;
      face.emissiveIntensity=.69*clamp(Number.isFinite(p.instrumentDimmer)?p.instrumentDimmer/100:1,0,1);
      // Actual indicator edges repaint immediately, while normal LCD text
      // updates at the previous 5/10 Hz budget rather than every render frame.
      const sig=[!!context.left,!!context.right,!!context.high,m2?stereo?.title:'',m2?stereo?.playing:false,m2?stereo?.index:0,m2?stereo?.error:''].join(':');
      if(s.time<nextPaint&&sig===previousSignal)return;previousSignal=sig;nextPaint=s.time+(stereo?.playing?.10:.20);
      if(!m2&&s.time>=nextNav){upcomingBend(profile,s,bend,450);nextNav=s.time+.2;}
      const d=tripPresentation(s,p,climate,context,bend);previousData=d;
      if(m2){d.media=mediaPresentation(stereo);drawMedia(d);map.needsUpdate=true;return;}
      const warn=d.warning==='red'?'#ff633b':amber;
      ctx.fillStyle=d.warning==='red'?'#230b07':d.warning==='amber'?'#1a1109':'#080a0d';ctx.fillRect(0,0,640,256);
      if(p.hints)drawArrow(d.side,warn);
      const x=p.hints?205:24;
      const value=d.turn?`${d.meters} м`:`${Math.round(d.speed)} км/ч`;
      drawText(value,x,108,d.turn?94:82,d.warning==='red'?warn:white,'left',410);
      drawText(d.turn?`≈ ${d.advisory} км/ч`:p.hints?'ПРЯМО':'',x+3,163,51,d.turn?warn:amber,'left',410);
      // Lamps share the actual switch pulse; don't color inactive icons or
      // take space from the principal navigation value.
      if(d.left)statusArrow(528,24,-1);if(d.high)beamIcon(568,24);if(d.right)statusArrow(612,24,1);
      ctx.fillStyle='#402e21';ctx.fillRect(14,183,612,3);
      drawText(d.gear,21,240,53,amber,'left',105);
      if(stereo?.playing){
        drawText(stereo.title,140,237,42,amber,'left',365);
        const n=Math.round(7*clamp(number(stereo.level),0,1));
        for(let i=0;i<7;i++){ctx.fillStyle=i<n?amber:'#544332';ctx.fillRect(520+i*13,237-i*4,8,7+i*4);}
      }else{
        drawText(d.temp,137,239,45,amber,'left',150);heatBar(d.warm);
        drawText(`${d.distance} км`,611,239,44,white,'right',209);
      }
      map.needsUpdate=true;
    },
    diagnostics(){return previousData?{...previousData}:null;},
    dispose(){display.removeFromParent();display.geometry.dispose();face.dispose();map.dispose();}
  };
}
