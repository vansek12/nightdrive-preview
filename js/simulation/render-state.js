// One fixed tick of latency (4.17 ms): interpolate between solved snapshots,
// never extrapolate a corner or feed presentation back into the dynamics.
// Only capture the penultimate state needed by this render update.
const pose=['x','z','y','heave','yaw','pitch','roll','ax','ay','vy','omega','speed','vFwd','vLat','handwheelAngle','steer','rpm','time'];
const wi=['steer','comp','omega'];
const wrap=d=>Math.atan2(Math.sin(d),Math.cos(d));
// World-space orientation equals yaw(Y) * pitch(X) * -roll(Z), matching
// the parent car and cabin hierarchy. Preserve that order at the render boundary.
function qYXZ(q,y,p,r){
  const sx=Math.sin(p*.5),cx=Math.cos(p*.5),sy=Math.sin(y*.5),cy=Math.cos(y*.5),sz=Math.sin(-r*.5),cz=Math.cos(-r*.5);
  q[0]=sx*cy*cz+cx*sy*sz;q[1]=cx*sy*cz-sx*cy*sz;q[2]=cx*cy*sz-sx*sy*cz;q[3]=cx*cy*cz+sx*sy*sz;
}
function orientation(out,a,b,t,qa,qb){
  if(!(t>0&&t<1))return; // exact fixed-boundary frames, no trigonometry
  if(+(a[4]!==b.yaw)+ +(a[5]!==b.pitch)+ +(a[6]!==b.roll)<2)return; // single-axis shortest arc is already exact
  qYXZ(qa,a[4],a[5],a[6]);qYXZ(qb,b.yaw,b.pitch,b.roll);
  let d=qa[0]*qb[0]+qa[1]*qb[1]+qa[2]*qb[2]+qa[3]*qb[3],sign=d<0?-1:1;
  d=Math.min(1,Math.abs(d));
  let l=1-t,r=t;
  if(d<1-1e-12){const theta=Math.acos(d),inv=1/Math.sin(theta);l=Math.sin((1-t)*theta)*inv;r=Math.sin(t*theta)*inv;}
  r*=sign;
  const x=l*qa[0]+r*qb[0],y=l*qa[1]+r*qb[1],z=l*qa[2]+r*qb[2],w=l*qa[3]+r*qb[3];
  const m23=2*(y*z-w*x);
  out.pitch=Math.asin(Math.max(-1,Math.min(1,-m23)));
  const yNext=Math.abs(m23)<.9999999?Math.atan2(2*(x*z+w*y),1-2*(x*x+y*y)):Math.atan2(2*(w*y-x*z),1-2*(y*y+z*z));
  // Continuous winding for accessors which still consume scalar yaw.
  out.yaw=a[4]+wrap(yNext-a[4]);
  out.roll=Math.abs(m23)<.9999999?-Math.atan2(2*(x*y+w*z),1-2*(x*x+z*z)):0;
}
export function createRenderState(current){
  const out=Object.create(current);
  const corners=out.wheels=current.wheels.map(w=>Object.create(w)), last=new Float64Array(pose.length+4*wi.length);
  const qa=new Float64Array(4),qb=new Float64Array(4);
  let captured=false;
  function capture(){
    let n=0;for(let i=0;i<pose.length;i++)last[n++]=current[pose[i]];
    for(let i=0;i<4;i++)for(let k=0;k<wi.length;k++)last[n++]=current.wheels[i][wi[k]];
    captured=true;
  }
  function blend(t){
    if(!captured)return;
    let n=0;for(let i=0;i<pose.length;i++){
      const k=pose[i],a=last[n++],b=current[k];const d=k==='yaw'&&Math.abs(b-a)>Math.PI?wrap(b-a):b-a;
      out[k]=a+t*d;
    }
    orientation(out,last,current,t,qa,qb);
    for(let i=0;i<4;i++)for(let k=0;k<wi.length;k++){
      const field=wi[k],a=last[n++];corners[i][field]=a+t*(current.wheels[i][field]-a);
    }
  }
  function reset(){
    // A one-shot fixture may set physics time before the first tick. Preserve
    // normal property lookup until the first pair of real snapshots exists.
    captured=false;for(const k of pose)delete out[k];
    for(const c of corners)for(const k of wi)delete c[k];
  }
  return {out,capture,blend,reset};
}