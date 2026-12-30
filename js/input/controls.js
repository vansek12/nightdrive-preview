export const keys = new Set();

export function initControls(host=globalThis,page=host.document) {
  const prevent=code=>code.startsWith('Arrow')||code.startsWith('Page')||code==='Space';
  const down=e=>{
    if(e.defaultPrevented||e.isComposing||e.altKey||e.ctrlKey||e.metaKey||(e.repeat&&!keys.has(e.code))||e.target?.closest?.('input,textarea,select,[contenteditable=true]'))return;
    if(prevent(e.code)&&e.target?.closest?.('button,[role=slider]'))return;
    keys.add(e.code);if(prevent(e.code))e.preventDefault();
  };
  const up=e=>keys.delete(e.code),clear=()=>keys.clear(),hidden=()=>{if(page?.hidden)clear();};
  host.addEventListener('keydown',down);host.addEventListener('keyup',up);
  host.addEventListener('blur',clear);host.addEventListener('pagehide',clear);
  page?.addEventListener('visibilitychange',hidden);
  return ()=>{clear();host.removeEventListener('keydown',down);host.removeEventListener('keyup',up);
    host.removeEventListener('blur',clear);host.removeEventListener('pagehide',clear);
    page?.removeEventListener('visibilitychange',hidden);};
}