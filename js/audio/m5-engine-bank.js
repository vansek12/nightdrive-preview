// Engine loop regions, calibrated RPM anchors and aligned crank cycles.
export const M5_RECORD_URL=new URL('../../assets/audio/m5-bank-engine.wav',import.meta.url);
export const M5_ENGINE_REGIONS=Object.freeze([
  ['idle-low',16,'onverylow',2100,1100,44441,25,'coast'],
  ['coast-mid',4,'offmid',5900,3600,41193,66,'coast'],
  ['coast-high',8,'offhigh',7000,7000,40963,79,'coast'],
  ['load-low',18,'onvlow',3300,2500,41405,36,'load'],
  ['load-mid',1,'onmid',4500,4600,40917,50,'load'],
  ['load-upper',5,'onmidhigh',5700,6000,41225,64,'load'],
  ['load-high',19,'onhigh',7000,6850,41062,78,'load'],
  ['load-redline',6,'onveryhigh',8000,8050,41238,89,'load'],
].map(([id,sourceIndex,sourceName,nominalRpm,mixRpm,frames,cycles,load])=>Object.freeze({
  id,sourceIndex,sourceName,nominalRpm,mixRpm,frames,cycles,load,side:'both',rpm:120*32000*cycles/frames
})));
const coast=Object.freeze([0,1,2]),load=Object.freeze([0,3,4,5,6,7]);
export const M5_ENGINE_LANES=Object.freeze({intCoast:coast,extCoast:coast,intLoad:load,extLoad:load});