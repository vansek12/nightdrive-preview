import * as T from 'three';

export const saturate = x => Math.max(0, Math.min(1, x));
export const wrap = (x, period) => x - period * Math.floor(x / period + .5);
export const smooth = x => { x = saturate(x); return x*x*(3-2*x); };
export function randomSeed(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s,1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// Periodic value noise, two value scales + signed gradients. Adapted from
// WHITE SILENCE noiseMap: fewer octaves suit the narrow, tree-framed horizon.
export function makeCloudNoise() {
  const size=128, count=size*size, out=new Uint8ClampedArray(count*4);
  const base=new Float32Array(count), fine=new Float32Array(count), rand=randomSeed(8712);
  for(let n=4;n<=64;n*=2) {
    const grid=Float32Array.from({length:n*n},()=>rand()-.5);
    const at=(x,y)=>grid[(x%n)+(y%n)*n], a0=(4/n)**.77, a1=(16/n)**.7;
    for(let i=0;i<count;i++) {
      const u=(i%size)*n/size, v=Math.floor(i/size)*n/size,x=u|0,y=v|0;
      const a=smooth(u-x),b=smooth(v-y);
      const value=(at(x,y)*(1-a)+at(x+1,y)*a)*(1-b)+(at(x,y+1)*(1-a)+at(x+1,y+1)*a)*b;
      base[i]+=a0*value;
      if(n>=16) fine[i]+=a1*value;
    }
  }
  for(let i=0;i<count;i++) {
    const x=i%size,y=Math.floor(i/size), row=i-x;
    out[i*4]=128+310*(fine[row+(x+1)%size]-fine[row+(x+size-1)%size]);
    out[i*4+1]=128+310*(fine[((y+1)%size)*size+x]-fine[((y+size-1)%size)*size+x]);
    out[i*4+2]=128+194*base[i];out[i*4+3]=128+194*fine[i];
  }
  const tex=new T.DataTexture(new Uint8Array(out.buffer),size,size);
  tex.name='NightDrive • periodic cloud field';tex.wrapS=tex.wrapT=T.RepeatWrapping;
  tex.minFilter=T.LinearMipmapLinearFilter;tex.magFilter=T.LinearFilter;
  tex.generateMipmaps=true;tex.needsUpdate=true;
  return tex;
}
