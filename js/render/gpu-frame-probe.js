// From WHITE SILENCE src/sim/gpu-frame-probe.ts; actual asynchronous GPU timestamps.
// Query lifetime is limited to one in-flight measurement. Never wait for it in
// the render callback, and never fabricate a GPU duration from CPU timing.
const PRESENT_MS=2800,STALLED_MS=5000,MAX_INVALID=4;
export class GPUFrameProbe {
    timer;
    supported;
    wanted=false;
    broken=false;
    active=false;
    pending=false;
    when=0;
    pendingAt=0;
    next=0;
    revision=0;
    count=0;
    seq=0;
    invalid=0;
    times=new Float64Array(4);
    durations=new Float64Array(4);
    constructor(timer,supported){this.timer=timer;this.supported=Boolean(supported);}
    /** Ignore outstanding results from another render size/profile or hidden tab. */
    reset(){this.revision++;this.count=0;this.next=0;this.invalid=0;}
    start(now,on){
        on=Boolean(on);
        if(this.wanted!==on){this.wanted=on;this.reset();}
        if(!on||!this.supported||this.broken||this.pending||this.active||now<this.next)return;
        this.when=now;this.next=now+460+(this.seq++%3)*127;
        try{this.timer.begin();this.active=true;}
        catch{this.broken=true;this.count=0;}
    }
    finish(){
        if(!this.active)return;
        this.active=false;this.pending=true;this.pendingAt=this.when;
        const rev=this.revision,at=this.when;
        const invalid=()=>{
            if(rev!==this.revision)return;
            if(++this.invalid>=MAX_INVALID){this.broken=true;this.count=0;}
        };
        try{
            void Promise.resolve(this.timer.end()).then(r=>{
                if(rev!==this.revision||!this.wanted)return;
                if(!r||!Number.isFinite(r.delta)||r.delta<=0){invalid();return;}
                this.invalid=0;
                const i=this.count++%4;
                this.times[i]=at;this.durations[i]=r.delta;
            }).catch(()=>{
                // Rejections from retired render targets must not poison the
                // new profile; transient invalid/disjoint measurements can retry.
                invalid();
            }).finally(()=>{this.pending=false;});
        }catch{
            if(rev===this.revision){this.broken=true;this.count=0;}
            this.pending=false;
        }
    }
    stalled(now){return this.pending&&now-this.pendingAt>STALLED_MS;}
    /** Require repeated, recent evidence before vetoing a DRS quality change. */
    recentMax(now){
        if(!this.wanted||!this.supported||this.broken||this.stalled(now))return;
        let n=0,max=0;
        for(let i=0;i<Math.min(4,this.count);i++){
            const age=now-this.times[i];
            if(age>=0&&age<=PRESENT_MS){n++;max=Math.max(max,this.durations[i]);}
        }
        return n>=3?max:undefined;
    }
    latest(now){
        if(!this.count||!this.wanted||!this.supported||this.broken||this.stalled(now))return;
        const i=(this.count-1)%4,age=now-this.times[i];
        if(age>=0&&age<=PRESENT_MS)return this.durations[i];
    }
    state(now){
        return !this.wanted?'off':!this.supported||this.broken||this.stalled(now)?'unavailable':
            this.latest(now)!==undefined?'measured':'collecting';
    }
}
