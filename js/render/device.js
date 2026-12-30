import { WebGPURenderer, AgXToneMapping, SRGBColorSpace } from 'three/webgpu';

// Always allocate a fresh canvas for an explicit fallback. A canvas that was
// already bound to WebGPU cannot subsequently be made into a WebGL context.
async function openDevice(forceGL) {
  const canvas = document.createElement('canvas');
  canvas.id = 'drive-scene';
  canvas.setAttribute('aria-label', 'Зимняя трасса NightDrive');
  const attrs = { alpha: false, antialias: true, depth: true, stencil: false, ...(forceGL?{powerPreference:'high-performance'}:{}) };
  const context = forceGL ? canvas.getContext('webgl2', attrs) : undefined;
  if (forceGL && !context) throw Error('Браузер не предоставил контекст WebGL 2.');
  const renderer = new WebGPURenderer({ ...attrs, canvas, context, forceWebGL: forceGL });
  let firstIssue, listener, closed = false;
  const fault = info => {
    if (closed || firstIssue) return;
    firstIssue = Error(info?.message || info?.reason || 'Графическое устройство недоступно.');
    // A replacement context on a new canvas is allowed once for actual
    // WebGL context loss; regular WebGL shader/logic errors must not retry.
    firstIssue.graphicsContextLost=info?.originalEvent?.type==='webglcontextlost'||info?.api==='WebGPU';
    if (listener) listener(firstIssue);
  };
  renderer.onError = renderer.onDeviceLost = fault;
  observeShaderFaults(renderer,fault);
  try {
    await renderer.init();
    if (firstIssue) throw firstIssue;
    const gpu = renderer.backend.isWebGPUBackend === true;
    if (gpu && !canvas.getContext('webgpu')) throw Error('Устройство WebGPU не предоставило контекст вывода.');
    renderer.toneMapping = AgXToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.outputColorSpace = SRGBColorSpace;
    // Explicit accounting includes scene, contact AO and resolve passes.
    renderer.info.autoReset = false;
    return {
      renderer, canvas, backend: gpu ? 'WebGPU' : 'WebGL 2',
      get issue() { return firstIssue; },
      onFault(fn) { listener = fn; },
      async release() {
        if (closed) return;
        closed = true; listener = undefined;
        try { await renderer.setAnimationLoop(null); }
        finally { await renderer.dispose(); }
      },
    };
  } catch (error) {
    closed = true;
    await renderer.dispose().catch(() => {});
    throw error;
  }
}

// Three r188 logs WebGL link failures through this public debug hook, not
// renderer.onError, and then continues compilation. Save the fault instead of
// throwing from its requestAnimationFrame/compileAsync completion callback.
export function observeShaderFaults(renderer, fault) {
  if (!renderer?.debug) return;
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const read = get => { try { return String(get() || '').trim(); } catch { return ''; } };
    const details = [
      ['program',read(() => gl.getProgramInfoLog(program))],
      ['vertex',read(() => gl.getShaderInfoLog(vertex))],
      ['fragment',read(() => gl.getShaderInfoLog(fragment))],
    ].filter(([,log])=>log).map(([stage,log])=>stage+': '+log.slice(0,125)).join('; ');
    fault({api:'WebGL 2',message:'WebGL 2: ошибка компиляции шейдера'+(details?' — '+details:'.')});
  };
}

// A browser/driver can leave requestAdapter(), requestDevice() or init()
// pending indefinitely. Three's dispose() itself waits for init(), so never
// await disposal on the timeout path. The detached canvas has no owner in the
// live scene until the winning attempt resolves; late success is retired once.
export const DRIVE_DEVICE_TIMEOUT_MS = 10000;
function attemptDevice(forceGL, open, timeoutMs) {
  const phase = 'nd:device:' + (forceGL ? 'webgl2' : 'webgpu');
  const mark = part => { try { globalThis.performance?.mark?.(phase + ':' + part); } catch {} };
  mark('start');
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      mark('timeout');
      reject(new Error((forceGL ? 'WebGL 2' : 'WebGPU') + ': превышено время инициализации (' + timeoutMs / 1000 + ' с).'));
    }, timeoutMs);
    Promise.resolve().then(() => open(forceGL)).then(device => {
      if (expired) {
        // The driver may finally recover after the fallback is already live.
        // Never install this canvas or let a cleanup failure become unhandled.
        void Promise.resolve().then(() => device?.release?.()).catch(() => {});
        return;
      }
      clearTimeout(timer);
      mark('end');
      resolve(device);
    }, error => {
      if (expired) return;
      clearTimeout(timer);
      mark('error');
      reject(error);
    });
  });
}

// Injected factory tests the actual deadline and one-retry boundary without
// pretending a CPU-only test has rendered a frame.
export async function chooseDevice(forceGL, available, open = openDevice, {
  timeoutMs = DRIVE_DEVICE_TIMEOUT_MS, onFallback = null,
} = {}) {
  const attempt = gl => attemptDevice(gl, open, timeoutMs);
  if (forceGL || !available) return attempt(true);
  try { return await attempt(false); }
  catch (first) {
    onFallback?.(first);
    try { return await attempt(true); }
    catch (second) { throw new Error('Не удалось запустить WebGPU и резервный WebGL 2: ' + (second?.message || second), { cause: first }); }
  }
}

const FALLBACK_KEY='nightdrive.renderer.fallback.v1',RETRY_AFTER=10*60*1000;
export function driveFallbackMemory(storage,clock=Date.now){
  return {
    active(){try{const info=Number(storage?.getItem(FALLBACK_KEY)),age=clock()-info;
      return info>0&&Number.isFinite(age)&&age>=0&&age<RETRY_AFTER;}catch{return false;}},
    confirmed(backend){try{if(backend==='WebGL 2')storage?.setItem(FALLBACK_KEY,String(clock()));
      else if(backend==='WebGPU')storage?.removeItem(FALLBACK_KEY);}catch{}}
  };
}
export async function chooseRememberedDevice(forceGL,available,canRemember,memory,choose=chooseDevice){
  const cached=!forceGL&&!!available&&canRemember&&memory.active();
  if(cached){
    try{return {device:await choose(true,false),cached:true};}
    catch{/* A disabled/broken GL must not prevent a fresh WebGPU attempt. */}
  }
  return {device:await choose(forceGL,available),cached:false};
}

export function formatFailure(error) {
  const message = String(error?.message ?? error ?? 'нет технического описания');
  return message.replace(/(?:https?|file):\/\/[^\s]+/gi, '[адрес]').replace(/[A-Za-z]:[\\/][^\s]+/g, '[путь]')
    .replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 360);
}

export function canRetryDriveDevice(backend,error,alreadyTried){
  return !alreadyTried&&(backend==='WebGPU'||(backend==='WebGL 2'&&error?.graphicsContextLost===true));
}
