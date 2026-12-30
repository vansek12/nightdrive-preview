// Visual motion only. Analytic second-order response is stable at low FPS,
// variable frame intervals and during camera toggles; never feeds vehicle physics.
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
export const finite=(v,f=0)=>Number.isFinite(v)?v:f;
export const frameTime=t=>clamp(finite(t),0,.125);
export const ramp=(v,a,b)=>{const u=clamp((finite(v)-a)/(b-a),0,1);return u*u*(3-2*u);};
export const wrapAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
export function expApproach(value,target,dt,hz){
  return value+(target-value)*(-Math.expm1(-hz*frameTime(dt)));
}
export function spring(value=0){return {value,velocity:0};}
export function resetSpring(p,value=0){p.value=value;p.velocity=0;return p;}
export function stepSpring(p,target,dt,omega,damping,limit=Infinity){
  const h=frameTime(dt);
  target=clamp(finite(target),-limit,limit);
  if(!h)return p.value;
  const x=p.value-target,b=p.velocity,z=clamp(finite(damping,.8),.05,1);
  const a=omega*z, e=Math.exp(-a*h);
  let u,v;
  if(z>.9995){
    const c=b+a*x;
    u=e*(x+c*h);v=e*(b-a*c*h);
  }else{
    const w=omega*Math.sqrt(1-z*z),cos=Math.cos(w*h),sin=Math.sin(w*h);
    const c=(b+a*x)/w;
    u=e*(x*cos+c*sin);v=e*(b*cos-(a*c+w*x)*sin);
  }
  p.value=clamp(target+u,-limit,limit);
  p.velocity=Number.isFinite(v)?v:0;
  if(Math.abs(p.value)>=limit&&Math.sign(p.velocity)===Math.sign(p.value))p.velocity=0;
  return p.value;
}