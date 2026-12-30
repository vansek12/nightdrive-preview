import { GPUTimer } from 'three/webgpu';
import { GPUFrameProbe } from './gpu-frame-probe.js';
import { graphicsOptions, DriveBudget, firefoxWebGLCompatibility } from './budget.js';
import { chooseDevice, formatFailure, canRetryDriveDevice, chooseRememberedDevice, driveFallbackMemory } from './device.js';
import { DriveContactAO, ExactCompileTimeout } from './contact-ao.js';

// The driving simulation owns world units, controls and dt. This service owns
// the display only: one animation loop, one output transform and zero network.
// First argument is safe for visual consumers; the solver receives real elapsed
// seconds too, so bounded catch-up does not erase the discarded-time telemetry.
export function dispatchDriveFrame(advance,intervalMs){
  const wallDt=Number.isFinite(intervalMs)?Math.max(0,intervalMs)*.001:0;
  return advance(Math.min(wallDt,.125),wallDt);
}
export async function createDriveRenderer(status, presentation={}) {
  const options = graphicsOptions(location.search);
  const query=new URLSearchParams(location.search),gpuAvailable=!!navigator.gpu&&window.isSecureContext;
  let storage=null;try{storage=window.sessionStorage;}catch{}
  const fallback=driveFallbackMemory(storage);
  const remember=!query.has('fixture')&&!query.has('bench')&&!query.has('webgl')&&!query.has('renderer');
  const choose=(force,available)=>chooseDevice(force,available,undefined,{
    onFallback(){if(status&&!status.hidden)status.textContent='WebGPU недоступен. Переключение на WebGL 2…';}
  });
  const choice=await chooseRememberedDevice(options.webgl,gpuAvailable,remember,fallback,choose);
  let device=choice.device;
  const budget = new DriveBudget(options);
  const fixture=presentation.fixture;
  const profileMetrics=new URLSearchParams(location.search).get('profile')==='1';
  budget.setPresentation(presentation);
  const ao = new DriveContactAO(presentation);
  const timings=new URLSearchParams(location.search).has('bench')?[]:null;
  let probe, scene, camera, update, beforeScene=null;
  // Optional local QA sink; null in ordinary play and in the portable Kit.
  // Never run diagnostic rendering, readPixels or a second animation loop.
  let qa=null,qaEpoch=0;
  const qaEvent=name=>{try{qa?.event?.(name);}catch{/* measurement cannot stop a drive */}};
  const qaTestLoss=new URLSearchParams(location.search).get('qaRecovery')==='1';
  let width = innerWidth, height = innerHeight, appliedRatio = -1;
  let frames = 0, last = null, lastReport = -Infinity, disposed = false, recovering = false;
  let running = false, paused = false, activeToken = 0;
  let elapsed = 0, intervals = 0;
  const recent = new Float32Array(60);
  let recentCount = 0;
  let retryUsed = false, prevSubmitMs=0, lastSimMs=0;

  function setStatus(text) {
    if (!status || disposed) return;
    status.hidden = !text;
    status.textContent = text || '';
  }
  function resetClock() {
    last = null; elapsed = intervals = recentCount = 0; prevSubmitMs=0; lastSimMs=0;
    lastReport = -Infinity; budget.interrupt(); probe?.reset();resetMotionHistory();
  }
  function resetMotionHistory(){
    // Gate the existing motion-vector exposure for the first frame after a cut
    // even for a near-zero reset; the spatial AA has no persistent TAA history.
    const fx=ao.graph?.cameraFX;
    if(fx?.motion)fx.motion.last=null;
    if(fx?.shutter)fx.shutter.value=0;
    ao.graph?.meter?.resetClock();
  }
  function size(w = width, h = height) {
    const changed = w !== width || h !== height;
    width = Math.max(1, Math.round(w) || 1); height = Math.max(1, Math.round(h) || 1);
    const ratio = budget.ratio(width, height, window.devicePixelRatio || 1);
    if (!changed && Math.abs(appliedRatio - ratio) < 0.0001) return;
    device.canvas.style.width = width + 'px'; device.canvas.style.height = height + 'px';
    device.renderer.setDrawingBufferSize(width, height, ratio);
    appliedRatio = ratio;
    if (changed) { resetClock();qaEvent('resize'); }
    else probe?.reset();
  }
  function install() {
    appliedRatio = -1;
    budget.setCompatibility(firefoxWebGLCompatibility(device,navigator.userAgent));
    const { renderer } = device;qaEpoch++;
    probe = new GPUFrameProbe(new GPUTimer(renderer), renderer.backend.hasTimestamp === true);
    size(); resetClock();
    Object.assign(device.canvas.dataset, { backend: device.backend, mode: budget.mode, quality: budget.profile, compatibility:budget.compatibilityEco?'firefox-webgl2':'off', state: 'loading', frame: String(frames) });
  }
  function report(now) {
    if (now - lastReport < 500 && frames !== 1) return;
    const {renderer, canvas} = device;
    const gpuMs = probe.latest(now);
    const activeFX=ao.aaMode==='native'||ao.aaMode==='off'&&budget.passProfile==='eco'?null:ao.graph?.cameraFX;
    const meter=budget.passProfile!=='eco'?ao.graph?.meter?.diagnostics():null;
    const windowSize = Math.min(recentCount, recent.length);
    const p95 = windowSize ? recent.slice(0, windowSize).sort()[Math.ceil(windowSize * .95) - 1] : null;
    Object.assign(canvas.dataset, { backend: device.backend, state: 'running', frame: String(frames),
      quality: budget.profile, compatibility:budget.compatibilityEco?'firefox-webgl2':'off', effectsProfile:budget.effectsProfile, scale: budget.scale.toFixed(2), pixelRatio: appliedRatio.toFixed(3),
      ao: String(!!ao.graph?.contact&&budget.passProfile!=='eco'), aoResident: String(!!ao.graph?.contact), cameraFX: String(!!ao.graph && budget.passProfile !== 'eco'), bloomTargets: String(budget.passProfile === 'eco' ? 0 : (ao.graph?.cameraFX.targets.length ?? 0)), blurFactor: String(budget.passProfile === 'eco' ? 0 : (ao.graph?.cameraFX.blur.value ?? 0)), toneMapping: 'AgX',
      colorGrade:String(!!activeFX?.grade.value), edgeAA:String(ao.aaMode!=='off'), aaMode:ao.aaMode, msaaSamples:String(ao.msaaSamples), msaaState:ao.msaaState, nativeResolution:String(budget.nativeResolution), bufferWidth:String(canvas.width), bufferHeight:String(canvas.height), exposureMode:meter?.state??(ao.graph?.meterUnavailable?'unavailable':'fixed'), exposureFactor:Number.isFinite(meter?.factor)?meter.factor.toFixed(3):'1.000', lensEffects:String(!!activeFX?.lens.value),
      simMs:lastSimMs.toFixed(2), submitMs:prevSubmitMs.toFixed(2), budgetReason:String(budget.reason??''), gpuState:String(budget.mode==='auto'||profileMetrics||qa?(probe.state?.(now)??'unavailable'):'off'),
      drawCalls: String(renderer.info.render.drawCalls), triangles: String(renderer.info.render.triangles),
      fps: intervals > 0 ? (1000 * intervals / elapsed).toFixed(1) : '',
      p95: p95 === null ? '' : p95.toFixed(2), gpuMs: Number.isFinite(gpuMs) ? gpuMs.toFixed(2) : '' });
    if(timings)canvas.frameTimings=timings;
    lastReport = now; elapsed = intervals = 0;
  }
  function stopVisible(error, stage) {
    running = false; activeToken++;
    device.onFault(null);
    void device.renderer.setAnimationLoop(null).catch(() => {});
    device.canvas.dataset.state = 'error';
    qaEvent('render-stopped');
    setStatus('Ошибка ' + stage + ' (' + device.backend + '): ' + formatFailure(error)+' Перезагрузите страницу для нового запуска.');
  }

  async function recover(retired, error) {
    if (disposed || retired !== device || recovering) return;
    if (error?.graphicsContextLost)qaEvent('context-lost');
    if (!canRetryDriveDevice(retired.backend,error,retryUsed)) {
      stopVisible(error, 'рендера');
      return;
    }
    retryUsed = recovering = true; running = false; activeToken++;
    retired.onFault(null);
    setStatus(retired.backend==='WebGPU'?'Переключение на WebGL 2…':'Восстановление контекста WebGL 2…');
    try {
      await retired.renderer.setAnimationLoop(null);
      ao.dispose();
      await retired.release();
      if (disposed) return;
      const next = await chooseDevice(true, false);
      if (disposed) { await next.release(); return; }
      retired.canvas.replaceWith(next.canvas);
      device = next; install(); recovering = false;qaEvent('backend-recreated');
      // Preserve the live car/gear/route and camera state: no page reload,
      // second input listeners, or replaying an update during recovery.
      await prepare();
    } catch (reason) {
      if (!disposed) stopVisible(reason, 'восстановления');
    } finally { recovering = false; }
  }

  function prepass(renderer, now) {
    if(!beforeScene)return;
    try{beforeScene(renderer,scene,camera,now,budget.effectsProfile);}
    catch(error){beforeScene=null;console.warn('Optional prepass disabled:',formatFailure(error));}
  }
  function startupMark(name){try{globalThis.performance?.mark?.('nd:prepare:'+name);}catch{}}
  function drawInCurrentSpace(renderer,now,measureStartup=false){
    const space=scene.userData?.ndDrawSpace;
    try{
      space?.enter(camera);
      if(measureStartup)startupMark('prepass:start');
      prepass(renderer,now);
      if(measureStartup){startupMark('prepass:end');startupMark('draw:start');}
      ao.draw(renderer,scene,camera,budget,now);
      if(measureStartup)startupMark('draw:end');
    }finally{space?.leave();}
  }
  async function startupDraw(owner,token){
    const renderer=owner.renderer,now=performance.now();
    // The test-only switch compares total time to the same actual first frame,
    // not a low-quality splash or a fake playable flag. WebGL and fixtures
    // retain their original startup and fallback logic unchanged.
    if(owner.backend!=='WebGPU'||budget.profile==='eco'||query.get('qaSkipExactCompile')==='1'){
      drawInCurrentSpace(renderer,now,true);return true;
    }
    const space=scene.userData?.ndDrawSpace;
    try{
      space?.enter(camera);
      startupMark('prepass:start');prepass(renderer,now);startupMark('prepass:end');
      // Real mirror targets bind their optical materials during that prepass;
      // compile only after it, with the exact scene that will actually draw.
      setStatus('Компиляция шейдеров HDR / '+owner.backend+'…');
      startupMark('exact:start');
      try{await ao.prepareExact(renderer,scene,camera,budget,now);}
      catch(error){
        if(error instanceof ExactCompileTimeout||owner.issue)throw owner.issue??error;
        // If asynchronous compilation is unavailable for any optional graph,
        // the original actual draw remains authoritative (including MSAA retreat).
        console.warn('Exact beauty compile skipped:',formatFailure(error));
      }finally{startupMark('exact:end');}
      if(disposed||token!==activeToken)return false;
      if(owner.issue)throw owner.issue;
      setStatus('Подготовка первого кадра · '+owner.backend+'…');
      startupMark('draw:start');ao.draw(renderer,scene,camera,budget,performance.now());startupMark('draw:end');
      return true;
    }finally{space?.leave();}
  }
  function tick(now) {
    if (!running || paused || disposed || document.hidden) { last = null; return; }
    const interval = last === null ? 0 : Math.max(0, now - last);
    last = now;
    const simStart = performance.now();
    try { dispatchDriveFrame(update,interval); }
    catch (error) { stopVisible(error, 'игровой логики'); return; }
    const simMs = performance.now() - simStart; lastSimMs=simMs;
    if (interval > 0) {
      const lastProfile=budget.profile;
      budget.observe(interval, simMs, probe.recentMax(now),prevSubmitMs);
      if(lastProfile!==budget.profile){probe.reset();qaEvent('quality-change');}
      if(timings&&timings.length<10000)timings.push([now,interval,simMs,prevSubmitMs]);
      elapsed += interval; intervals++;
      recent[recentCount++ % recent.length] = interval;
    }
    const owner=device;
    try {
      size();
      owner.renderer.info.reset();
      const submitStart=performance.now();
      probe.start(now, budget.mode === 'auto'||profileMetrics||qa!==null);
      try { drawInCurrentSpace(owner.renderer,now); }
      finally { probe.finish(); prevSubmitMs=performance.now()-submitStart; }
      // A synchronous shader fault may already have stopped/recovered this
      // canvas; never overwrite its error state with 'running'.
      if (!running || owner !== device || owner.issue) return;
      frames++; report(now);
      if(qa&&interval>0){
        const i=(probe.count-1)%4;
        try{qa.frame({intervalMs:interval,simulationMs:simMs,submitMs:prevSubmitMs,submittedAt:performance.now(),
          gpuMs:probe.latest(now),gpuKey:i>=0?probe.times[i]:null,gpuEpoch:qaEpoch,info:device.renderer.info});}catch{/* optional measurement only */}
      }
    } catch (error) { void recover(device, error); }
  }

  async function prepare() {
    const owner = device, token = ++activeToken;
    let preparing = true;
    owner.onFault(err => { if (!preparing) void recover(owner, err); });
    try {
      if (owner.issue) throw owner.issue;
      fixture?.prime?.(update);
      // A Balanced/High first frame uses a different HDR/MRT render target.
      // Compiling the screen material variants first does not compile that
      // actual graph. Let its real draw create only the variants it uses.
      const precompileScreen=budget.profile==='eco'&&(!fixture||fixture.mode==='beauty');
      // Compile materials, then draw the actual post graph while still loading.
      // No driven distance and no synthetic key press during this warm-up.
      if(precompileScreen){const space=scene.userData?.ndDrawSpace;
        setStatus((budget.compatibilityEco?'Firefox: совместимый режим Auto / Eco. ':'')+'Компиляция шейдеров '+owner.backend+'… Первый запуск может занять больше времени.');
        startupMark('compile:start');
        try{space?.enter(camera);await owner.renderer.compileAsync(scene,camera);}finally{space?.leave();startupMark('compile:end');}
      }
      if (disposed || token !== activeToken) return;
      if (owner.issue) throw owner.issue;
      if(fixture){
        if(fixture.mirrors){const space=scene.userData?.ndDrawSpace;
          try{space?.enter(camera);for(let i=0;i<3;i++)prepass(owner.renderer,4050+i*100);}finally{space?.leave();}
        }
        const audit=await fixture.draw(owner.renderer,scene,camera,ao,budget);
        if(owner.issue)throw owner.issue;
        owner.canvas.dataset.audit=JSON.stringify(audit);
        frames++;report(4250);setStatus('');preparing=false;
        if(fixture.mode!=='beauty')Object.assign(owner.canvas.dataset,{ao:'false',cameraFX:'false',
          toneMapping:['base','normal','roughness','depth'].includes(fixture.mode)?'off':'AgX'});
        owner.canvas.dataset.fixture='ready';
        return;
      }
      setStatus('Подготовка первого кадра в '+owner.backend+'…');
      if(!await startupDraw(owner,token))return;
      if (owner.issue) throw owner.issue;
      // A transient failure is remembered only after the actual fallback
      // scene drew successfully; a cached retry never extends its expiry.
      if(gpuAvailable&&!choice.cached&&(remember||query.get('renderer')==='webgpu'&&owner.backend==='WebGPU'))fallback.confirmed(owner.backend);
      resetClock(); running = true; preparing = false;
      setStatus('');
      await owner.renderer.setAnimationLoop(tick);
    } catch (error) {
      if (!disposed && token === activeToken) await recover(owner, error);
    }
  }

  function onHidden() { resetClock();qaEvent(document.hidden?'hidden':'visible'); }
  function onPageHide(event) { if (!event.persisted) void dispose(); }
  async function dispose() {
    if (disposed) return;
    disposed = true; running = false; beforeScene=null; activeToken++;
    document.removeEventListener('visibilitychange', onHidden);
    window.removeEventListener('pagehide', onPageHide);
    device.onFault(null);
    await device.renderer.setAnimationLoop(null).catch(() => {});
    ao.dispose();
    fixture?.dispose();
    await device.release().catch(() => {});
  }

  install();
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pagehide', onPageHide);
  return {
    get domElement() { return device.canvas; },
    get backend() { return device.backend; },
    get quality() { return budget.profile; },
    get passQuality() { return budget.passProfile; },
    get effectsQuality(){return budget.effectsProfile;}, cameraCut:resetMotionHistory,
    setQAObserver(next){qa=next&&typeof next.frame==='function'?next:null;},
    get supportsQARecovery(){return !!(qa&&qaTestLoss&&!retryUsed&&device.backend==='WebGL 2');},
    testQARecovery(){
      // Only the explicit diagnostic URL AND local button enable this. Never
      // run a disruptive experiment automatically in a personal/shared drive.
      if(!this.supportsQARecovery||!running||disposed||recovering)return false;
      const ext=device.canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context');
      if(!ext)return false;ext.loseContext();return true;
    },
    resize: size, dispose,
    setMotion(speedMps){ao.setMotion(speedMps);},
    setBeforeScene(fn){beforeScene=typeof fn==='function'?fn:null;},
    setPaused(v){const next=Boolean(v);if(paused!==next){paused=next;qaEvent(next?'pause':'resume');resetClock();}},
    setPresentation(next){
      if(disposed)return;
      ao.setPresentation(next);
      const previous=budget.profile;
      if(!budget.setPresentation(next))return;
      // The AO graph's sample count is set at construction; a new detail level must
      // not reuse the previous graph. No graph rebuild for volume or viewport UI.
      if(previous!==budget.profile){ao.dispose();qaEvent('quality-change');}
      if(!recovering){size();resetClock();device.canvas.dataset.mode=budget.mode;}
    },
    async start(world, activeCamera, advance) {
      if (scene || disposed) throw Error('Графический цикл уже запущен или закрыт.');
      scene = world; camera = activeCamera; update = advance;
      setStatus('Подготовка первого кадра · '+device.backend+'…');
      // Place chase/cabin camera, light targets and anchored weather before the first graph build.
      update(0);
      await prepare();
    },
  };
}
