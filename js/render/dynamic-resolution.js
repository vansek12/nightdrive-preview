// Presentation-only budget: frame cadence, update and submission wall time and
// sampled GPU timestamp durations are distinct observations. No simulation dt
// is altered by this controller.
const scales=[1,.92,.84,.76,.70,.65], caps=[30,45,60,75];
const validTarget=n=>n===30||n===45||n===60?n:60;
const finiteMs=n=>Number.isFinite(n)&&n>=0;
export class DynamicResolution {
    enabled=false;
    target=60;
    changes=0;
    level=0;
    clock=0;
    settle=0;
    lastChange=0;
    lastProbe=-Infinity;
    probeBlockedUntil=0;
    healthyMs=0;
    blockUntil=0;
    blockMean=0;
    blockGpu=false;
    trial=null;
    lastWindow=null;
    reason='collecting';
    n=0; span=0; simulation=0; submission=0; submitCount=0; late=0;
    gpuSpan=0; gpuCount=0; gpuHeadroomFrames=0;
    get factor(){return scales[this.level];}
    configure(on,requested,cap){
        const target=Math.min(validTarget(requested),caps.includes(cap)?cap:Infinity);
        if(this.enabled===on&&this.target===target)return;
        this.enabled=on;this.target=target;this.restart();
    }
    clearBucket(){
        this.n=0;this.span=0;this.simulation=0;this.submission=0;this.submitCount=0;this.late=0;
        this.gpuSpan=0;this.gpuCount=0;this.gpuHeadroomFrames=0;
    }
    /** Keep scale, but never average focus/loading/menu stalls into play. */
    interrupt(rollbackTrial=false){
        if(rollbackTrial&&this.trial){this.level=this.trial.level;this.changes++;}
        this.clearBucket();this.healthyMs=0;this.settle=this.clock+950;this.lastWindow=null;
        this.trial=null;this.reason='collecting';
    }
    presentationChanged(){
        // A different graph, base scale or scene complexity invalidates evidence
        // that lowering resolution did not help a previous presentation.
        this.blockUntil=0;this.blockMean=0;this.blockGpu=false;this.interrupt();
    }
    restart(){
        this.level=0;this.lastChange=this.clock;this.lastProbe=-Infinity;this.probeBlockedUntil=0;
        this.presentationChanged();
    }
    observe(interval,updateMs,gpuMs,submitMs,allowScale=true){
        if(!this.enabled||!finiteMs(interval)||interval<=0||!finiteMs(updateMs))return;
        if(interval>5000){this.interrupt(true);return;}
        const budget=1000/this.target;
        const ms=Math.min(interval,10*budget);
        this.clock+=ms;
        if(this.clock<this.settle)return;
        this.n++;this.span+=ms;this.simulation+=Math.min(updateMs,ms);
        if(finiteMs(submitMs)){this.submitCount++;this.submission+=Math.min(submitMs,10*budget);}
        if(Number.isFinite(gpuMs)&&gpuMs>0){
            this.gpuCount++;this.gpuSpan+=gpuMs;
            if(gpuMs<budget*.76)this.gpuHeadroomFrames++;
        }
        if(ms>budget*1.10)this.late++;
        if(this.span<1050||this.n<(this.late===this.n&&this.span/Math.max(1,this.n)>budget*2.7?4:10))return;
        const mean=this.span/this.n, update=this.simulation/this.n;
        const submitKnown=this.submitCount>=this.n*.65,submit=submitKnown?this.submission/this.submitCount:undefined;
        const gpuKnown=this.gpuCount>=this.n*.65,gpu=gpuKnown?this.gpuSpan/this.gpuCount:undefined;
        const gpuHeadroom=gpuKnown&&this.gpuHeadroomFrames/this.gpuCount>.65;
        const gpuBusy=gpuKnown&&!gpuHeadroom&&gpu>=budget*.80;
        const updateHeavy=update>budget*.78&&update>mean*.60;
        const submitHeavy=submitKnown&&(submit+update)>budget*.84&&(submit+update)>mean*.62&&submit>budget*.24;
        const overloaded=mean>budget*1.15&&this.late/this.n>.29;
        const healthy=mean<=budget*1.045;
        let cause=!overloaded?(healthy?'healthy':'near-budget'):
            updateHeavy?'update-wall':gpuBusy?'gpu-time':submitHeavy?'submission-wall':
            gpuHeadroom?'display-or-scheduling':'unclassified';
        const win={mean,update,submit,gpu,gpuKnown,gpuHeadroom,gpuBusy,updateHeavy,submitHeavy,submitKnown,
            overloaded,healthy,cause,elapsed:this.span,pixelResistant:false,changed:false};
        this.lastWindow=win;
        this.reason=cause;
        this.healthyMs=healthy?this.healthyMs+this.span:0;
        this.clearBucket();
        // Compare one lower buffer with the former one before cutting further.
        // GPU timestamps, if available, are evidence of a benefit even if a
        // display refresh boundary hides the change in delivered frame cadence.
        if(this.trial){
            const tr=this.trial;
            // Do not conclude until two settled windows; shader compilation and
            // delayed timestamp results from resizing can contaminate the first.
            tr.windows++;
            const frameGain=mean<tr.mean*.95;
            const gpuGain=gpuKnown&&tr.gpu!==undefined&&gpu<tr.gpu*.92;
            if(healthy||frameGain||gpuGain){
                this.trial=null;
            }else if(tr.windows>=2){
                this.level=tr.level;
                this.blockUntil=gpuKnown?this.clock+60000:Infinity;this.blockMean=mean;this.blockGpu=gpuKnown;
                this.lastChange=this.clock;this.changes++;this.interrupt();
                win.pixelResistant=true;win.changed=true;
                this.lastWindow=win;this.reason='scale-unresponsive';
                return win;
            }else{
                this.reason='scale-trial';
                return win;
            }
        }
        if(!allowScale)return win;
        // A failed resolution trial on a 30 Hz display / non-pixel bottleneck
        // should not run every few seconds. A substantially different workload
        // or newly available GPU telemetry may overturn the prior evidence.
        if(this.blockUntil>this.clock&&(
            (gpuKnown&&!this.blockGpu)||
            (this.blockMean>0&&Math.abs(mean-this.blockMean)>this.blockMean*.20)
        ))this.blockUntil=0;
        const blocked=this.clock<this.blockUntil;
        if(overloaded&&!updateHeavy&&!(submitHeavy&&!gpuBusy)&&!gpuHeadroom&&
          !blocked&&this.level<scales.length-1&&this.clock-this.lastChange>=1750){
            if(this.clock-this.lastProbe<8500)this.probeBlockedUntil=this.clock+24000;
            const trial={level:this.level,mean,gpu,windows:0};
            this.lastProbe=-Infinity;
            this.level++;this.lastChange=this.clock;this.changes++;this.interrupt();
            this.trial=trial;win.changed=true;this.lastWindow=win;
            this.reason=gpuBusy?'gpu-scale-trial':'scale-trial';
        }else if(healthy&&this.level>0&&this.healthyMs>=5500&&this.clock>=this.probeBlockedUntil){
            this.level--;this.lastProbe=this.lastChange=this.clock;this.changes++;this.interrupt();
            this.lastWindow=win;win.changed=true;this.reason='scale-recovery';
        }else if(blocked&&overloaded&&!updateHeavy&&!submitHeavy){
            this.reason=gpuBusy?'non-pixel-gpu-pressure':'scale-unresponsive';
            win.pixelResistant=true;
        }
        return win;
    }
}
