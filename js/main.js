import {createPreferences,switchVehicle} from './ui/settings.js';
import {startVehicleDownloads} from './vehicle/startup-assets.js';
const status=document.querySelector('#status');
const recover=document.querySelector('#vehicle-recover');
const safeMessage = error => String(error?.message ?? error ?? 'Неизвестная ошибка')
  .replace(/(?:https?|file):\/\/[^\s]+/gi,'[адрес]').replace(/[A-Za-z]:[\\/][^\s]+/g,'[путь]').slice(0,240);
const requests=new AbortController();
window.addEventListener('pagehide',event=>{if(!event.persisted)requests.abort();});
try {
  status.textContent='Загрузка игровых модулей…';
  let storage=null;try{storage=window.localStorage;}catch{}
  const fixed=new URLSearchParams(location.search).get('fixture')==='1';
  const initial=createPreferences(fixed?null:storage,location.search).value;
  const id=initial.vehicle,eagerHands=fixed||initial.hands&&initial.camera==='cockpit';
  const downloads=startVehicleDownloads(id,document.baseURI,globalThis.fetch,requests.signal,{eagerHands});
  // The chosen GLB parser can decode images/geometry as the renderer opens,
  // independently of Three's GPU compilation. The fixture retains its own
  // explicit DefaultLoadingManager barrier and does not pre-parse.
  if(!fixed)void import('three/addons/loaders/GLTFLoader.js').then(({GLTFLoader})=>downloads.prime(new GLTFLoader())).catch(()=>{});
  const {startDrive}=await import('./app/session.js');
  await startDrive(status,downloads);
} catch(error) {
  requests.abort();
  status.hidden=false;
  status.textContent='Ошибка запуска: '+safeMessage(error)+'\nЗакрой BAT и запусти снова.';
  console.error(error);
  if(document.body.dataset.vehicle==='m2'&&recover){
    // If a friend's old BAT did not yet expose a new asset or the M2 GLB
    // failed to load, offer a deliberate way back. Never auto-reload.
    recover.hidden=false;
    recover.addEventListener('click',()=>{
      recover.disabled=true;
      try{
        let storage=null;try{storage=window.localStorage;}catch{}
        switchVehicle(createPreferences(storage,location.search),'m5',location);
      }catch{recover.disabled=false;}
    });
  }
}