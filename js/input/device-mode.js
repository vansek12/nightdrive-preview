/** Prefer capability and primary-input detection over user agent guessing.
 * The iPad desktop user agent and Android/iPhone UAs cover older Safari. */
export function mobileDevice(host=globalThis) {
  const nav=host.navigator;
  if(nav?.userAgentData?.mobile===true)return true;
  if(host.matchMedia?.('(pointer: coarse) and (hover: none)')?.matches)return true;
  if(/Android|iPhone|iPad|iPod/i.test(nav?.userAgent??''))return true;
  return nav?.platform==='MacIntel' && (nav?.maxTouchPoints??0)>1;
}