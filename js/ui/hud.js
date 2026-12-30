import * as T from 'three';
import {upcomingBend,turnWarningLevel} from './route-navigation.js';

const SURFACE_NAMES = {
  ice: 'ЛЁД', asphalt: 'АСФАЛЬТ', gravel: 'ГРАВИЙ', rut: 'КОЛЕЯ',
  snow: 'СНЕГ',
  slush: 'РЫХЛЫЙ',
  bank: 'СУГРОБ',
};

// Readouts have no children. Avoid replacing their text nodes 20 times/s while parked.
function put(node,text){if(node && node.textContent!==text) node.textContent=text;}
const points=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0});
function runTime(seconds){
  const cs=Math.floor(seconds*100);
  return Math.floor(cs/6000)+':'+String(Math.floor(cs/100)%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0');
}

export function createHud(world,destination=null,modes=null) {
const speedEl = document.querySelector('#speed');
const helpEl = document.querySelector('#help');
const distEl = document.querySelector('#distance');
const gearEl = document.querySelector('#gear');
const rpmArc = document.querySelector('#rpm-arc');
const gearArc = document.querySelector('#gear-arc');
const hud=document.querySelector('#hud'),score=document.querySelector('#run-score'),clock=document.querySelector('#run-time');
const best=document.querySelector('#run-best'),total=document.querySelector('#run-points'),combo=document.querySelector('#run-combo');
const fpsEl=document.querySelector('#run-fps');
const revs = document.querySelector('#revs');
const stability = document.querySelector('#stability');
const surfaceEl = document.querySelector('#surface');
const driftBox = document.querySelector('#drift-box');
const driftStats = document.querySelector('#drift-stats');
const driftLabel=document.querySelector('#drift-label'),modeDetail=document.querySelector('#drive-mode-detail'),modeRecord=document.querySelector('#drive-mode-record');
const turnHint = document.querySelector('#turn-hint');
const turnArrow = document.querySelector('#turn-arrow');
const turnDir = document.querySelector('#turn-dir');
const turnSpeed = document.querySelector('#turn-speed');
  let driftDist = 0, rolling = false;
  let refresh = 0,navRefresh=.25,hints=true;const advisory={};
  return {
    reset() { driftDist = 0; refresh = 0; navRefresh=.25; },
    setHints(on){hints=Boolean(on);navRefresh=.25;if(!hints&&turnHint)turnHint.hidden=true;},
    update(dt, s, fps) {
      // DOM updates at 20 Hz; distance still integrates each simulation frame.
      const isDrifting = s.driftIntensity > 0.20 && s.speed > 5.0;
      if (isDrifting) driftDist += s.speed * dt;
      else if (s.driftIntensity < 0.08) driftDist = 0;
      refresh += dt;navRefresh+=dt;
      if (refresh < 0.05) return;
      refresh = 0;
      const speedKmh = s.speed * 3.6;
    put(speedEl,String(Math.round(speedKmh)));
    // Keep the basic controls on the road and restore the whole key strip at rest.
    const compactHelp=rolling?speedKmh>3:speedKmh>8;
    if(compactHelp!==rolling){rolling=compactHelp;helpEl?.classList.toggle('rolling',rolling);}
    const dest=destination?.active;
    if(!dest){
      const meters=Math.max(0,Math.floor(s.distance));
      put(distEl,'∞ '+(meters<1000?meters+' м':(meters/1000).toFixed(2).replace('.',',')+' км'));
    }
    else if(dest.arrived)put(distEl,'Маршрут пройден · свободная езда');
    else {const m=destination.remaining;put(distEl,'До точки: '+(m>=1000?(m/1000).toFixed(1).replace('.',',')+' км':Math.ceil(m)+' м'));}
    put(gearEl,s.gear < 0 ? 'R' : String(s.gear));

    const idle=Number.isFinite(s.idleRPM)?s.idleRPM:800;
    const redline=Number.isFinite(s.redline)&&s.redline>idle?s.redline:8250;
    const rpmPct = T.MathUtils.clamp((s.rpm-idle)/Math.max(1,redline-idle),0,1);
    put(revs,Math.round(s.rpm/10)*10+' об/мин');
    if(stability){
      put(stability,s.stabilityMode==='dsc'?'DSC':s.stabilityMode==='dtc'?'DTC':'');
      stability.classList.toggle('intervenes',s.torqueCut>.05||!!s.stabilityBrake);
    }
    if (rpmArc) {
      const offset=(106.8*(1-rpmPct)).toFixed(1);
      if(rpmArc.style.strokeDashoffset!==offset)rpmArc.style.strokeDashoffset=offset;
      rpmArc.classList.toggle('redline', rpmPct > 0.86);
      if(gearArc){
        if(gearArc.style.strokeDashoffset!==offset)gearArc.style.strokeDashoffset=offset;
        gearArc.classList.toggle('redline',rpmPct>.86);
      }
    }

    put(surfaceEl,SURFACE_NAMES[s.surface] || 'СНЕГ');
    surfaceEl.classList.toggle('warn', s.inBank || s.surface === 'slush' || s.surface === 'ice');

    const driftDeg = Math.round(Math.abs(T.MathUtils.radToDeg(s.slipAngle)));
    const game=modes?.snapshot,mode=game?.mode??'free',series=game?.active,trial=game?.trial;
    if(hud&&hud.dataset.mode!==mode){
      hud.dataset.mode=mode;
      if(score)score.hidden=mode!=='drift';
      if(clock)clock.hidden=mode!=='drift';
    }
    if(mode==='drift'){
      put(clock,runTime(game.elapsed??0));
      put(best,'Лучшая серия  '+points.format(game.best)+' оч.');
      put(total,points.format(game.total)+' оч.');
      put(combo,series?'+'+points.format(series.score)+'  ×'+series.multiplier.toFixed(2).replace('.',','):'');
    }
    if(fpsEl){
      fpsEl.hidden=mode!=='drift'||!(Number(fps)>0);
      if(!fpsEl.hidden)put(fpsEl,Math.round(Number(fps))+' FPS');
    }
    if(driftBox){
      if(driftBox.dataset.mode!==mode)driftBox.dataset.mode=mode;
      driftBox.classList.toggle('active',Boolean(trial||series||isDrifting));
    }
    if(modeDetail)modeDetail.hidden=true;if(modeRecord)modeRecord.hidden=true;
    if(trial){
      const states={stop:'Остановитесь для старта',ready:'Начните движение',running:'Заезд на время',finished:'Финиш',failed:'Заезд отменён · сброс R'};
      put(driftLabel,states[trial.phase]);put(driftStats,`${trial.time.toFixed(1)} с · ${Math.ceil(trial.remaining)} м`);
      if(modeRecord){modeRecord.hidden=false;put(modeRecord,trial.best?`Лучшее: ${trial.best.toFixed(1)} с`:'Рекорд этого участка: —');}
    }else{
      put(driftLabel,mode==='training'?'ТРЕНИРОВКА':'ЗАНОС');
      if(series||isDrifting){
        const metres=(series?.distance??driftDist).toFixed(1).replace('.',',');
        put(driftStats,`${driftDeg}° · ${metres} м`+(series&&mode!=='drift'?' · '+series.duration.toFixed(1)+' с':''));
      }
      if(modeDetail&&series&&mode!=='drift'){modeDetail.hidden=false;put(modeDetail,`${Math.round(speedKmh)} км/ч в заносе`);}
    }

    // Actual upcoming curvature in physical road metres, no simulated driver.
    if(turnHint&&hints&&navRefresh>=.25){
      navRefresh=0;upcomingBend(world.roadProfile,s,advisory);turnHint.hidden=!advisory.visible;
      if(advisory.visible){
        const right=advisory.side==='right';put(turnArrow,right?'↱':'↰');
        put(turnDir,(right?'Направо':'Налево')+(advisory.distance>0?' · '+Math.round(advisory.distance)+' м':''));
        put(turnSpeed,'≈ '+advisory.advisoryKph+' км/ч');
        turnHint.dataset.level=turnWarningLevel(speedKmh,advisory);
        turnHint.title='Ориентировочная скорость по геометрии и сцеплению, не гарантия безопасности.';
      }
    }

    }
  };
}
