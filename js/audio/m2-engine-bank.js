// Engine loop regions, calibrated RPM anchors and aligned crank cycles.
export const M2_RECORD_URL=new URL('../../assets/audio/m2-engine.wav',import.meta.url);
export const M2_ENGINE_REGIONS=Object.freeze([
  ['idle',49870,10,202,'both','coast'],
  ['transition-low',34765,9,118,'both','load'],
  ['coast-1300',35407,12,41,'both','coast'],
  ['cabin-coast-2100',36675,20,243,'int','coast'],
  ['coast-3000',36907,29,74,'both','coast'],
  ['coast-4000',36278,38,206,'both','coast'],
  ['exterior-coast-4500',36347,43,115,'ext','coast'],
  ['coast-5000',36768,48,39,'both','coast'],
  ['exterior-coast-5500',36817,53,31,'ext','coast'],
  ['coast-6000',36480,57,197,'both','coast'],
  ['coast-6950',36476,66,196,'both','coast'],
  ['load-1980',36859,19,125,'both','load'],
  ['load-2550',36176,24,94,'both','load'],
  ['load-3070',36269,29,272,'both','load'],
  ['cabin-load-3600',36290,34,175,'int','load'],
  ['load-4100',36526,39,181,'both','load'],
  ['load-5050',36448,48,155,'both','load'],
  ['load-5630',36792,54,121,'both','load'],
  ['load-6040',36214,57,224,'both','load'],
  ['load-6550',36373,62,24,'both','load'],
  ['load-7130',36627,68,69,'both','load'],
  ['cabin-load-7210',36218,68,268,'int','load'],
].map(([id,frames,cycles,sourceIndex,side,load])=>Object.freeze({id,frames,cycles,sourceIndex,side,load,rpm:120*32000*cycles/frames})));
export const M2_ENGINE_LANES=Object.freeze({
  intCoast:Object.freeze([0,2,3,4,5,7,9,10]),
  extCoast:Object.freeze([0,2,4,5,6,7,8,9,10]),
  intLoad:Object.freeze([0,1,11,12,13,14,15,16,17,18,19,21]),
  extLoad:Object.freeze([0,1,11,12,13,15,16,17,18,19,20]),
});
