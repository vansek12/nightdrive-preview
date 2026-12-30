// Optional 10–20 Hz fixed-tick capture. Allocates only on enable, capped ring.
// Wheels FR/FL etc use the solver's order. Fx is tractive tyre force, EXCLUDING
// rolling resistance (FxBody is inclusive). Positive sideslip is to the RIGHT.
export const surfaceIds=Object.freeze({snow:0,rut:1,slush:2,bank:3,ice:4,asphalt:5,gravel:6});
const head=['tick','time_s','x_m','z_m','distance_m','speed_mps','forward_mps','right_mps','yaw_rad','yaw_rate_rad_s','beta_rad','steer_rad','handwheel_rad','gas','brake','handbrake','ax_mps2','ay_mps2','pitch_rad','roll_rad','rpm','gear','engine_torque_Nm','axle_torque_Nm','fps','frame_dt_s','physics_dt_s','dropped_time_s'];
const wheel=['x_m','z_m','contact','surface','depth_m','mu','load_N','Fx_N','Fy_N','peak_N','wheel_speed_rad_s','slip_ratio','slip_angle_rad','u_mps','v_mps','steer_rad','compression_m','drive_Nm','brake_Nm'];
export const columns=Object.freeze([...head,...['FL','FR','RL','RR'].flatMap(n=>wheel.map(k=>n+'_'+k))]);
const size=columns.length;
export function createPhysicsTelemetry({hz=15,seconds=60,capacity}={}){
  const rates=[10,12,15,20];hz=rates.includes(hz)?hz:15;
  capacity=Number.isFinite(capacity)?Math.max(1,Math.min(2400,Math.floor(capacity))):Math.max(1,Math.min(2400,Math.ceil(hz*(Number.isFinite(seconds)?seconds:60))));
  const ring=new Float64Array(size*capacity);let pos=0,count=0,all=0;
  function sample(s,c){
    let j=pos*size;ring[j++]=c.tick;ring[j++]=s.time;ring[j++]=s.x;ring[j++]=s.z;ring[j++]=s.distance;
    ring[j++]=s.speed;ring[j++]=s.vFwd;ring[j++]=s.vLat;ring[j++]=s.yaw;ring[j++]=s.omega;
    // Unfolded beta makes a spin/reverse visible; the gameplay slip signal is folded at low speed.
    ring[j++]=s.speed>.1?Math.atan2(s.vLat,s.vFwd):0;ring[j++]=s.steer;ring[j++]=s.handwheelAngle;
    ring[j++]=s.throttle;ring[j++]=s.brake;ring[j++]=s.handbrake;ring[j++]=s.ax;ring[j++]=s.ay;
    ring[j++]=s.pitch;ring[j++]=s.roll;ring[j++]=s.rpm;ring[j++]=s.gear;
    ring[j++]=s.engineTorque;ring[j++]=s.axleTorque;ring[j++]=c.frameDt>0?1/c.frameDt:0;
    ring[j++]=c.frameDt;ring[j++]=c.fixedDt;ring[j++]=c.discardedTime;
    for(let i=0;i<4;i++){const w=s.wheels[i],p=w.patch;
      ring[j++]=p.worldX;ring[j++]=p.worldZ;ring[j++]=+w.contact;ring[j++]=Object.hasOwn(surfaceIds,w.surface)?surfaceIds[w.surface]:-1;
      ring[j++]=p.snowDepth;ring[j++]=w.mu;ring[j++]=w.fz;ring[j++]=w.tireFx;ring[j++]=w.fy;ring[j++]=w.peak;
      ring[j++]=w.omega;ring[j++]=w.kappa;ring[j++]=w.alpha;ring[j++]=w.contactFwd;ring[j++]=w.contactRight;
      ring[j++]=w.steer;ring[j++]=w.comp;ring[j++]=w.driveTorque;ring[j++]=w.brakeTorque;
    }
    pos=(pos+1)%capacity;count=Math.min(count+1,capacity);all++;
  }
  function csv(){
    const lines=[columns.join(',')];
    for(let i=0;i<count;i++){const start=((pos-count+i+capacity)%capacity)*size;
      lines.push(Array.from(ring.subarray(start,start+size),v=>Number.isFinite(v)?String(+v.toFixed(7)):'').join(','));}
    return lines.join('\r\n')+'\r\n';
  }
  return {every:240/hz,hz,capacity,sample,csv,get samples(){return count;},get total(){return all;},
    latest(out=new Float64Array(size)){if(!count)return null;const p=((pos-1+capacity)%capacity)*size;out.set(ring.subarray(p,p+size));return out;}};
}