// Ported from WHITE SILENCE / src/scene/polar-air.ts. Units: metres, seconds, scene-linear radiance.
import {cameraPosition,vec2,vec3,float,dot,length,mix,exp,pow,smoothstep,min,max,abs,sin,cos,texture,Fn,If} from 'three/tsl'

/** Terminal radiance of the marine layer. Forward-scattered light from a
 * wide break in the overcast is warmer than the grey anti-solar bank.
 * Used by the sky at zero elevation, surface geometry and open water alike. */
export function horizonAir(dir,haze,glow,sun,inverseVisibility,solar=sun){
  const phase=smoothstep(-.40,.98,dot(dir,solar))
  const diffusion=smoothstep(.0012,.0052,inverseVisibility)
  const cold=haze.rgb.mul(vec3(.79,.895,1.03))
  const warm=mix(haze.rgb.mul(vec3(1.11,1.054,.994)),glow.rgb,.15)
  // A hidden solar disc can still warm the low air; at civil twilight
  // only the broad forward-scattered shoulder remains, not a sharp hotspot.
  const twilight=smoothstep(-.24,-.042,solar.y).mul(float(1).sub(smoothstep(-.012,.12,solar.y)))
  const lowLight=pow(phase,4).mul(exp(abs(dir.y).mul(-7.3))).mul(twilight).mul(.17)
  const dusk=mix(mix(cold,warm,phase.mul(phase)),glow.rgb,lowLight)
  return mix(dusk,haze.rgb,diffusion.mul(.80))
}

/** Soft transmitted sunlight below open and closed stretches of the low deck.
 * World-locked, advected with the weather: space/time variation, never
 * per-frame random flicker or a multiplier on ambient/occluded surfaces. */
export function cloudTransmission(xz,wind,cover){
  const p=xz.sub(wind.mul(.65))
  const broad=sin(dot(p,vec2(.0078,-.0127)).add(.49))
  const fold=cos(dot(p,vec2(.0162,.0041)).sub(.96))
  const edge=sin(dot(p,vec2(.0233,.0130)).add(broad.mul(.65)).add(1.26))
  const density=broad.mul(.46).add(fold.mul(.32)).add(edge.mul(.22))
  const shade=smoothstep(-.65,.62,density.add(cover.sub(.60).mul(1.35)))
  return float(1).sub(shade.mul(cover.mul(.48)))
}

/** Shared radiance for sky dome and water/steel reference. The low deck has
 * a large wind shear/front, smaller ragged edges and a one-sided estimate of
 * light travelling through cloud, underneath a separate broad upper deck.
 * A layer model (not a full volumetric solver). No skyboxes or fetched assets. */
export function skyRadiance(dir,lod,noise,u){
  const h=max(0,dir.y), horizon=smoothstep(0,.103,h)
  const projected=dir.xz.div(h.add(.106)),drift=u.wind,eyeXZ=u.stationOrigin?cameraPosition.xz.add(vec2(0,u.stationOrigin)):cameraPosition.xz
  const lower=projected.mul(vec2(.121,.168)).add(vec2(.30,.22)).add(eyeXZ.mul(.00017)).sub(drift.mul(.000102))
  const high=projected.mul(vec2(.075,.105)).add(vec2(.11,.67)).add(eyeXZ.mul(.000041)).sub(drift.mul(vec2(.000027,.000019)))
  const filter=lod.add(float(1).sub(horizon).mul(1.55))
  const a=texture(noise,high).level(filter.add(.54))
  const base=texture(noise,lower).level(filter)
  const rotated=vec2(lower.x.mul(.81).add(lower.y.mul(.44)),lower.y.mul(.84).sub(lower.x.mul(.47)))
  const shreds=texture(noise,rotated.mul(2.62).add(base.ba.sub(.5).mul(.17)).add(drift.mul(.000035))).level(filter.add(.56))
  const shifted=texture(noise,lower.add(u.sun.xz.mul(.040))).level(filter.add(.34))
  const sunward=texture(noise,lower.add(u.sun.xz.mul(.112)).add(a.rg.sub(.5).mul(.018))).level(filter.add(.78))
  const relief=shifted.b.sub(base.b).mul(u.contrast)
  const coverage=u.clouds, beam=pow(max(0,dot(dir,u.sun)),3.1)
  const front=sin(lower.x.mul(4.3).add(lower.y.mul(2.2)).add(a.b.mul(1.93)).sub(.5))
  const openness=exp(h.mul(-4.9)).mul(beam)
  const highDeck=smoothstep(.19,.79,a.b.mul(.82).add(a.a.mul(.18)).add(coverage.sub(.57).mul(.59)))
  const field=base.b.mul(.68).add(base.a.mul(.10)).add(shreds.b.mul(.16)).add(shreds.a.mul(.06))
  const density=field.sub(.5).mul(u.contrast).add(.5).add(front.mul(.084)).sub(openness.mul(.085)).add(coverage.sub(.55).mul(.75))
  const lowDeck=smoothstep(.315,.744,density)
  const air=horizonAir(dir,u.haze,u.glow,u.sun,u.fog.div(2.5),u.solar??u.sun)
  const sky=mix(u.zenith.rgb.mul(.71),air.mul(1.21),exp(h.mul(-3.9)))
  const window=mix(u.haze.rgb.mul(1.06),u.glow.rgb,.41)
  const dusk=beam.mul(.48).add(pow(beam,9).mul(.49)).mul(float(1).sub(highDeck.mul(.39)))
  const clear=mix(sky,window.mul(1.37),min(.87,dusk))
  const upper=mix(clear,mix(u.haze.rgb,window,beam.mul(.53)).mul(.72),highDeck.mul(.65))
  const belly=mix(u.zenith.rgb.mul(.26),u.haze.rgb.mul(.335),exp(h.mul(-5.3)))
  const selfShadow=smoothstep(-.23,.29,sunward.b.sub(base.b).add(relief.mul(.72)))
  const side=max(0,relief).mul(beam.mul(.93).add(.88)).mul(float(1).sub(highDeck.mul(.21)))
  const shoulder=float(1).sub(lowDeck).mul(lowDeck).mul(beam.mul(.27).add(.046))
  const opticalDepth=max(0,density.sub(.31)).mul(5.5)
  const trans=exp(opticalDepth.mul(-1.83))
  const light=belly.mul(float(.73).add(selfShadow.mul(.42)).sub(smoothstep(.54,.91,density).mul(.19)))
    .add(window.mul(side.add(shoulder).add(selfShadow.mul(beam.mul(.24).add(.051)))))
    .add(u.haze.rgb.mul(shreds.a.sub(.5).mul(.055)))
  const mass=mix(light,upper,trans.mul(.91).add(.09))
  // Torn bases trail into the lower air in separate strips of spindrift/
  // precipitation. Their projection is world-oriented and follows the wind,
  // rather than painting a vignette or a uniform horizontal strip.
  const skirtDir=vec2(dir.x.mul(.87).add(dir.z.mul(.49)),dir.z.mul(.87).sub(dir.x.mul(.49)))
  const skirt=texture(noise,skirtDir.mul(vec2(.73,.45)).add(vec2(.449,.61))
    .add(vec2(h.mul(1.2),h.mul(.48))).sub(drift.mul(.000061))).level(filter.add(.82))
  const wet=smoothstep(.39,.75,skirt.b.mul(.8).add(a.a.mul(.20))).mul(coverage)
  const veil=exp(h.mul(-13)).mul(smoothstep(0,.038,h)).mul(wet).mul(.67)
  const lowerAir=mix(mass,mix(air,u.zenith.rgb,.24),veil)
  const aerosol=smoothstep(.0027,.0127,u.fog)
  // Scud fades progressively into a marine inversion whose apparent height
  // varies with bearing, rather than forming a level strip across the frame.
  const airGap=smoothstep(0,.083,h.mul(a.b.mul(1.32).add(.52)))
  return mix(air,lowerAir,airGap.mul(float(1).sub(aerosol.mul(.85))))
}

/** Marine extinction in metres. Three vertical density samples increasingly
 * expose high points. The horizontal path average of each humidity wave is
 * integrated with a sinc term: a long ray cannot switch as one lump between
 * "all fog" and "no fog" when its end lands on the other side of a bank. */
export function airFogFactor(world,eye,inverseVisibility,wind=vec2(0)){
  const layer=(y)=>exp(max(0,y).mul(-1/19))
  const mean=layer(eye.y).add(layer(eye.y.add(world.y).mul(.5)).mul(4)).add(layer(world.y)).div(6)
  const dense=smoothstep(.0012,.0052,inverseVisibility)
  const mid=world.xz.add(eye.xz).mul(.5).sub(wind.mul(.50)),span=world.xz.sub(eye.xz)
  const integrated=(axis,phase)=>{
    const step=max(.0001,abs(dot(span,axis)).mul(.5))
    return sin(dot(mid,axis).add(phase)).mul(sin(step).div(step))
  }
  const banks=integrated(vec2(.0097,.0145),.38).mul(.65).add(integrated(vec2(-.0173,.0045),1.81).mul(.35))
  const humid=mean.mul(float(1).add(banks.mul(dense.mul(.21).add(.34))))
  const ray=length(world.sub(eye)).mul(inverseVisibility)
  const optical=ray.mul(humid.mul(1.62).add(1.15))
  // Clear foreground at normal visibility, fuller low-lying extinction in
  // the middle distance; horizontal near-surface haze fills a whiteout.
  const near=ray.mul(humid.mul(dense.mul(.78).add(.22)).add(dense.mul(.30).add(.12)))
  return float(1).sub(exp(mix(near,optical,smoothstep(.08,.75,ray)).negate()))
}

// Winter night (metres): a faint elevated aerosol plus a shallow, mobile
// ground inversion. Simpson samples of the vertical profile, analytic mean
// of the horizontal waves, exponential transmittance. At the windshield the
// extinction is almost zero; distant trees and lamps gradually lose contrast.
export function winterNightFog(world,eye,wind,detail,base=.0084,scale=1,ground=0,stationOrigin=0){
  const ray=length(world.sub(eye));
  return Fn(()=>{
    const r=ray.mul(.015).mul(scale);
    const factor=float(1).sub(exp(r.mul(r).negate())).toVar();
    If(detail.greaterThan(0),()=>{
      const profile=(height)=>exp(max(0,height.sub(ground)).mul(-1/2.65));
      const layer=profile(eye.y).add(profile(world.y)).add(profile(eye.y.add(world.y).mul(.5)).mul(4)).div(6);
      const mid=world.xz.add(eye.xz).mul(.5).add(vec2(0,stationOrigin)).sub(wind.mul(.45)),span=world.xz.sub(eye.xz);
      const mean=(axis,phase)=>{
        const half=max(.0001,abs(dot(span,axis)).mul(.5));
        return sin(dot(mid,axis).add(phase)).mul(sin(half).div(half));
      };
      const bank=mean(vec2(.037,.013),.57).mul(.56).add(mean(vec2(-.011,.052),1.87).mul(.44));
      const low=layer.mul(float(.0152).add(bank.mul(.0046)));
      const optical=ray.mul(float(base).add(low)).mul(scale).mul(mix(.43,1,smoothstep(3,34,ray)));
      factor.assign(float(1).sub(exp(optical.negate())));
    });
    // Extinction starts in outside air, not on the near-clipped upholstery.
    // Preserve the measured long-path scattering without tinting black trim.
    return factor.mul(smoothstep(.90,4.0,ray));
  })();
}
export function winterNightFogAt(world,eye,wind={x:0,y:0},detail=true,base=.0084,scale=1,ground=0){
  const dx=world.x-eye.x,dy=world.y-eye.y,dz=world.z-eye.z,d=Math.hypot(dx,dy,dz);
  const outdoor=Math.max(0,Math.min(1,(d-.90)/3.10)),clear=outdoor*outdoor*(3-2*outdoor);
  if(!detail)return (1-Math.exp(-((.015*d*scale)**2)))*clear;
  const local=y=>Math.exp(-Math.max(0,y-ground)/2.65),layer=(local(eye.y)+local(world.y)+4*local((eye.y+world.y)*.5))/6;
  const x=(world.x+eye.x)*.5-.45*wind.x,z=(world.z+eye.z)*.5-.45*wind.y;
  function mean(a,b,phase){const half=Math.max(.0001,Math.abs(a*dx+b*dz)*.5);return Math.sin(a*x+b*z+phase)*Math.sin(half)/half;}
  const bank=.56*mean(.037,.013,.57)+.44*mean(-.011,.052,1.87);
  const t=Math.max(0,Math.min(1,(d-3)/31)),optical=d*(base+layer*(.0152+bank*.0046))*scale*(.43+.57*t*t*(3-2*t));
  return (1-Math.exp(-optical))*clear;
}
