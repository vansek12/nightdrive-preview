// Original filtered road hiss from one exterior pass. No borrowed engine
// samples: the BMW bank is untouched. One fixed loop, not a source per frame.
export function createTrafficPass(ctx,output){
  let src=null,bus=null,filter=null,pan=null,failed=false,closed=false;
  const set=(p,v,t)=>p?.setTargetAtTime(v,ctx.currentTime,t);
  function open(){
    if(failed||closed||src)return;
    try{
      const rate=Math.min(24000,ctx.sampleRate||24000),n=Math.trunc(rate*1.8),b=ctx.createBuffer(1,n,rate),data=b.getChannelData(0);
      let seed=0x70ac51,p=0;for(let i=0;i<n;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const w=seed/2147483648-1;p+=.12*(w-p);data[i]=.42*p+.13*w;}
      // Make the loop wrap continuously; no gain gate on every pass.
      const k=Math.round(.08*rate);for(let i=0;i<k;i++){const f=(i+1)/k;data[n-k+i]=data[n-k+i]*(1-f)+data[i]*f;}
      src=ctx.createBufferSource();src.buffer=b;src.loop=true;src.loopStart=k/rate;
      filter=ctx.createBiquadFilter();filter.type='lowpass';filter.Q.value=.52;
      pan=ctx.createStereoPanner?.()??ctx.createGain();bus=ctx.createGain();bus.gain.value=0;
      src.connect(filter);filter.connect(pan);pan.connect(bus);bus.connect(output);src.start();
    }catch{failed=true;disposeNodes();}
  }
  function disposeNodes(){if(src)try{src.stop();}catch{}for(const n of [src,filter,pan,bus])try{n?.disconnect();}catch{}src=filter=pan=bus=null;}
  return {update(data,exterior){
      if(closed)return;
      const d=data?.distance,ok=Number.isFinite(d)&&d<100;
      if(ok)open();if(!bus)return;
      const speed=Math.max(0,Math.min(30,data?.speed||0)),atten=ok?Math.max(0,1-d/100)/(1+(Math.max(d-2,0)/9)**1.35):0;
      set(bus.gain,atten*(exterior?.58:.19)*Math.min(1,speed/15),.085);
      if(!ok)return;
      set(filter.frequency,exterior?1850+speed*72:780+speed*39,.12);
      set(pan.pan,Math.max(-1,Math.min(1,data.pan||0)),.065);
      set(src.playbackRate,Math.max(.7,Math.min(1.6,(.83+speed*.016)*343/(343-Math.max(-55,Math.min(55,data.relative||0))))),.09);
    },get active(){return !!src;},dispose(){closed=true;disposeNodes();}};
}
