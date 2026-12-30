import * as T from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {upcomingBend,turnWarningLevel} from '../ui/route-navigation.js';

// A real 75 x 151 mm phone on a short adjustable arm, not a screen-space HUD.
// This grip was fitted to the native F87 cockpit: the face lies in front of the
// A-pillar cladding, the base touches the measured driver-side dash top.
export const M2_PHONE=Object.freeze({width:.075,height:.151,thickness:.010,
  centre:Object.freeze([-.62,1.04,-.22]),rotation:Object.freeze([-.15,.42,0]),
  base:Object.freeze([-.64,1.026,-.36])});
const W=320,H=640,lookAhead=450,navScale=120;
const amber='#ffac60',white='#eaf3f8',quiet='#8f9eae',line='#24313d',bg='#0b1118';
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),num=x=>Number.isFinite(x)?x:0;
const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);

export function phoneNavigationPresentation(s={},p={},bend={}){
  const enabled=p.hints!==false,turn=enabled&&bend.visible===true;
  const speed=Math.max(0,num(s.speed)*3.6),distance=turn?Math.max(0,Math.round(num(bend.distance)/5)*5):null;
  const inside=turn&&(bend.inBend===true||num(bend.distance)<=.05);
  return {enabled,turn,side:turn?bend.side:null,distance,inBend:inside,speed:Math.round(speed),
    advisory:turn&&Number.isFinite(bend.advisoryKph)?bend.advisoryKph:null,
    warning:turn?turnWarningLevel(speed,bend):'normal'};
}

// Tiny schematic from the live road centreline, oriented to the road-travel
// tangent (not body yaw during a drift). No invented junctions or map tiles.
export function phoneRoutePoints(profile,s,direction,length=navScale){
  if(!profile?.curve||!profile.stationAtArcLength||!Number.isFinite(s?.z))return [];
  const z0=s.z,x0=profile.curve(z0),slope=profile.roadSlope(z0),d=direction===1?1:-1;
  const n=Math.hypot(slope,1),fx=d*slope/n,fz=d/n,rx=-fz,rz=fx;
  const points=[];
  for(let m=0;m<=length;m+=8){
    const z=profile.stationAtArcLength(z0,d*m),dx=profile.curve(z)-x0,dz=z-z0;
    if(!Number.isFinite(dx+dz))break;
    points.push({x:dx*rx+dz*rz,y:dx*fx+dz*fz});
  }
  return points;
}
function rounded(w,h,r){
  const x=-w/2,y=-h/2,s=new T.Shape();
  s.moveTo(x+r,y);s.lineTo(x+w-r,y);s.quadraticCurveTo(x+w,y,x+w,y+r);
  s.lineTo(x+w,y+h-r);s.quadraticCurveTo(x+w,y+h,x+w-r,y+h);s.lineTo(x+r,y+h);
  s.quadraticCurveTo(x,y+h,x,y+h-r);s.lineTo(x,y+r);s.quadraticCurveTo(x,y,x+r,y);s.closePath();
  return s;
}
function screenGeometry(width,height){
  const geo=new T.ShapeGeometry(rounded(width,height,.0053),6),a=geo.attributes.position,uv=new Float32Array(a.count*2);
  for(let i=0;i<a.count;i++){uv[i*2]=(a.getX(i)+width/2)/width;uv[i*2+1]=(a.getY(i)+height/2)/height;}
  geo.setAttribute('uv',new T.BufferAttribute(uv,2));return geo;
}
function cylinder(a,b,r1,r2){
  const axis=b.clone().sub(a),g=new T.CylinderGeometry(r1,r2,axis.length(),10,1);
  g.applyQuaternion(new T.Quaternion().setFromUnitVectors(v(0,1,0),axis.normalize()));g.translate(...a.clone().add(b).multiplyScalar(.5).toArray());
  const out=g.toNonIndexed();g.dispose();return out;
}
function makeMount(){
  const base=v(...M2_PHONE.base),centre=v(...M2_PHONE.centre),q=new T.Quaternion().setFromEuler(new T.Euler(...M2_PHONE.rotation,'YXZ'));
  const baseTop=base.clone().add(v(0,.012,0)),bend=v(-.64,1.045,-.302),plate=centre.clone().add(v(0,0,-.013).applyQuaternion(q));
  const geos=[cylinder(base,baseTop,.021,.022),cylinder(baseTop,bend,.010,.008),cylinder(bend,plate,.008,.008)];
  const joint=new T.SphereGeometry(.012,10,6);joint.translate(...bend.toArray());geos.push(joint.toNonIndexed());joint.dispose();
  const cradle=new T.BoxGeometry(.036,.054,.008);cradle.applyQuaternion(q);cradle.translate(...plate.toArray());geos.push(cradle.toNonIndexed());cradle.dispose();
  const result=mergeGeometries(geos);for(const g of geos)g.dispose();return result;
}

export function createPhoneNavigation(body,profile){
  if(!body||!globalThis.document?.createElement)return null;
  const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;
  const ctx=canvas.getContext('2d');if(!ctx)return null;
  const map=new T.CanvasTexture(canvas);map.name='NightDrive / M2 phone navigation';map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;
  const shell=new T.MeshStandardMaterial({name:'Phone graphite bezel',color:0x15191e,metalness:.22,roughness:.48,fog:false});
  const holderMaterial=new T.MeshStandardMaterial({name:'Phone matte mount',color:0x151719,metalness:.08,roughness:.86,fog:false});
  const glass=new T.MeshStandardMaterial({name:'Phone optical display',color:0x020303,roughness:.7,emissive:0xffffff,emissiveMap:map,emissiveIntensity:.80,fog:false});
  for(const mat of [shell,holderMaterial,glass])mat.userData.cabinFinish=true;
  const root=new T.Group();root.name='M2 mounted smartphone';body.add(root);
  const grip=new T.Mesh(makeMount(),holderMaterial);grip.name='M2 phone dash mount';root.add(grip);
  const phone=new T.Group();phone.name='M2 phone chassis';phone.position.set(...M2_PHONE.centre);phone.rotation.set(...M2_PHONE.rotation,'YXZ');root.add(phone);
  const frameGeo=new T.ExtrudeGeometry(rounded(M2_PHONE.width-.002,M2_PHONE.height-.002,.008),{depth:M2_PHONE.thickness-.002,bevelEnabled:true,bevelSize:.001,bevelThickness:.001,bevelSegments:1,curveSegments:6,steps:1});
  frameGeo.translate(0,0,-(M2_PHONE.thickness-.002)/2);
  const frame=new T.Mesh(frameGeo,shell);frame.name='M2 phone body';phone.add(frame);
  const faceGeo=screenGeometry(M2_PHONE.width-.006,M2_PHONE.height-.008),face=new T.Mesh(faceGeo,glass);face.position.z=M2_PHONE.thickness/2+.0004;face.name='M2 phone active display';phone.add(face);
  let previousTime=-Infinity,nextPaint=-Infinity,lastData=null,lastZ=NaN,lastDirection=0,lastHints=null;const bend={};
  function text(value,x,y,size,color=white,weight=600,maxWidth=W-24){ctx.font=`${weight} ${size}px Arial`;ctx.fillStyle=color;ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillText(String(value),x,y,maxWidth);}
  function box(x,y,w,h,r,color){ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();}
  function arrow(side,color){
    ctx.save();ctx.translate(W/2,167);if(side==='left')ctx.scale(-1,1);
    ctx.strokeStyle=color;ctx.lineWidth=21;ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();
    if(side){ctx.moveTo(-44,66);ctx.lineTo(-44,-6);ctx.quadraticCurveTo(-44,-43,-4,-43);ctx.lineTo(50,-43);ctx.moveTo(15,-79);ctx.lineTo(50,-43);ctx.lineTo(15,-7);}
    else{ctx.moveTo(0,67);ctx.lineTo(0,-65);ctx.moveTo(-40,-25);ctx.lineTo(0,-65);ctx.lineTo(40,-25);}
    ctx.stroke();ctx.restore();
  }
  function routeMap(points){
    box(18,410,W-36,183,16,'#101b25');
    ctx.save();ctx.beginPath();ctx.rect(21,413,W-42,177);ctx.clip();
    // Scale continuously in real meters, shrink only if the sampled curve would
    // leave the display. Start at the current road station at the bottom.
    const maxX=Math.max(36,...points.map(p=>Math.abs(p.x))),maxY=Math.max(90,...points.map(p=>Math.max(0,p.y)));
    const scale=Math.min(118/maxX,148/maxY,1.52),px=x=>W/2+x*scale,py=y=>573-y*scale;
    ctx.lineJoin='round';ctx.lineCap='round';ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(px(p.x),py(p.y)):ctx.moveTo(px(p.x),py(p.y)));
    ctx.strokeStyle='#243a4b';ctx.lineWidth=20;ctx.stroke();ctx.strokeStyle='#8da6b6';ctx.lineWidth=4;ctx.stroke();
    ctx.beginPath();ctx.moveTo(W/2,558);ctx.lineTo(W/2+10,579);ctx.lineTo(W/2,574);ctx.lineTo(W/2-10,579);ctx.closePath();ctx.fillStyle='#ffae65';ctx.fill();ctx.restore();
  }
  function render(d,points){
    ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);
    // Real phone status/earpiece and home indicator, no simulated notifications.
    box(117,9,86,8,4,'#020507');box(108,615,104,5,3,'#63707b');
    text('МАРШРУТ',W/2,66,21,quiet,600);
    ctx.fillStyle=line;ctx.fillRect(26,79,W-52,2);
    const ink=d.warning==='red'?'#ff785f':amber;
    if(!d.enabled){text('НАВИГАЦИЯ',W/2,228,31,quiet);text('ВЫКЛ.',W/2,275,37,white);text(`${d.speed} км/ч`,W/2,363,46,white);return;}
    arrow(d.side,ink);
    if(d.turn){
      text(d.inBend?'ПОВОРОТ':`${d.distance} м`,W/2,294,d.inBend?39:67,white,700);
      text(d.side==='left'?'НАЛЕВО':'НАПРАВО',W/2,334,25,ink,700);
      if(d.advisory!==null){box(37,350,W-74,45,11,d.warning==='red'?'#381b1d':'#202b34');text(`≈ ${d.advisory} км/ч`,W/2,383,30,ink,700);}
    }else{
      text('ПРЯМО',W/2,289,54,white,700);
      text(`${d.speed} км/ч`,W/2,355,36,quiet,600);
    }
    if(points.length>1)routeMap(points);
  }
  return {
    root,face,
    update(s={},p={},external=false){
      root.visible=!external;if(external)return;
      const time=num(s.time);if(time<previousTime)nextPaint=-Infinity;previousTime=time;
      glass.emissiveIntensity=.80*(.45+.55*clamp(Number.isFinite(p.instrumentDimmer)?p.instrumentDimmer/100:1,0,1));
      const enabled=p.hints!==false;if(time<nextPaint&&lastHints===enabled)return;
      if(enabled)upcomingBend(profile,s,bend,lookAhead);else {bend.visible=false;bend.direction=null;}
      const direction=bend.direction===1||bend.direction===-1?bend.direction:0;
      const data=phoneNavigationPresentation(s,p,bend);lastHints=enabled;nextPaint=time+.20;
      // A parked car or unchanged frame never uploads a redundant texture.
      if(lastData&&JSON.stringify(data)===JSON.stringify(lastData)&&direction===lastDirection&&Math.abs(num(s.z)-lastZ)<.5)return;
      const points=enabled&&direction?phoneRoutePoints(profile,s,direction):[];
      render(data,points);lastData=data;lastZ=num(s.z);lastDirection=direction;map.needsUpdate=true;
    },
    diagnostics(){return lastData?{...lastData,direction:lastDirection}:null;},
    dispose(){root.removeFromParent();for(const mesh of [grip,frame,face])mesh.geometry.dispose();for(const mat of [shell,holderMaterial,glass])mat.dispose();map.dispose();}
  };
}