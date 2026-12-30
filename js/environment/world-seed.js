// Independent deterministic streams, with no mutable global RNG or frame order.
// The high 32 bits of integer stations also participate (including negative
// stations), so the route does not repeat after a 32-bit cell wrap.
export const DEFAULT_SEED=0x5cec0781;
export const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export const saturate=x=>clamp(x,0,1);
export const smoother=x=>{x=saturate(x);return x*x*x*(x*(x*6-15)+10);};
export const mix=(a,b,t)=>a+(b-a)*t;
function avalanche(v){
  v=Math.imul(v^(v>>>16),0x7feb352d);v=Math.imul(v^(v>>>15),0x846ca68b);
  return (v^(v>>>16))>>>0;
}
export function normalizeSeed(value){
  if(typeof value==='number'&&Number.isFinite(value))return Math.trunc(value)>>>0;
  if(typeof value!=='string')return DEFAULT_SEED;
  const text=value.trim().slice(0,128);
  if(!text)return DEFAULT_SEED;
  if(/^\d{1,10}$/.test(text))return Number(text)>>>0;
  let hash=2166136261;
  for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);
  return avalanche(hash);
}
export function seedFromSearch(search=globalThis.location?.search??''){
  return normalizeSeed(new URLSearchParams(search).get('seed'));
}
export function cellRandom(seed,cell,stream=0){
  const n=Math.floor(Number.isFinite(cell)?cell:0);
  return avalanche((seed>>>0)^Math.imul(n|0,0x9e3779b1)^Math.imul(Math.floor(n/4294967296)|0,0x85ebca77)^Math.imul(stream|0,0x27d4eb2d))/4294967296;
}
// Uniform cubic B-spline, convex hull bounded by its 4 stateless seeded
// controls. Position, first and second derivative are continuous at knots.
// Scalar only: no arrays/objects allocated on the physics hot path.
export function spline(seed,z,spacing,stream){
  const u=z/spacing,n=Math.floor(u),t=u-n,t2=t*t,t3=t2*t;
  const a=cellRandom(seed,n-1,stream)*2-1,b=cellRandom(seed,n,stream)*2-1,
    c=cellRandom(seed,n+1,stream)*2-1,d=cellRandom(seed,n+2,stream)*2-1;
  return ((1-t)**3*a+(3*t3-6*t2+4)*b+(-3*t3+3*t2+3*t+1)*c+t3*d)/6;
}
