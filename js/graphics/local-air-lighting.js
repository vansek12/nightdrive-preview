import * as T from 'three';
import {Fn,If,float,vec4,uniform,positionWorld,cameraPosition,modelWorldMatrix,modelWorldMatrixInverse,positionLocal,attribute,dot,normalize,exp,max,min,abs,smoothstep,mix} from 'three/tsl';

const sat=x=>Math.max(0,Math.min(1,x));
const ramp=(a,b,x)=>{const t=sat((x-a)/(b-a));return t*t*(3-2*t);};
export const columnBudget=q=>q==='eco'||q==='low'?0:q==='high'||q==='ultra'?3:2;
// A soft shadow proxy for an actual opaque vertical cylinder. It only removes
// *this* source's direct light. No decal painted black over ambient snow.
export function columnLightVisibility(receiver,emitter,column){
  const dx=receiver.x-emitter.x,dz=receiver.z-emitter.z,dy=receiver.y-emitter.y;
  const len2=dx*dx+dz*dz;
  if(len2<.001||column.radius<=0)return 1;
  const t=((column.x-emitter.x)*dx+(column.z-emitter.z)*dz)/len2;
  const p=emitter.y+t*dy,dist=Math.hypot(emitter.x+t*dx-column.x,emitter.z+t*dz-column.z);
  const extra=Math.min(.35,.035+Math.max(0,1-t)*Math.sqrt(len2)*.012);
  const block=(1-ramp(column.radius-extra,column.radius+extra,dist))*
    ramp(.001,.012,t)*(1-ramp(.94,.995,t))*ramp(column.y-.12,column.y+.035,p)*
    (1-ramp(column.y+column.height-.08,column.y+column.height+.14,p));
  return 1-.91*block;
}
function blockNode(pos,src,base,height) {
  const horizontal=pos.xz.sub(src.xz).toVar(),len2=max(.001,dot(horizontal,horizontal)).toVar();
  const t=dot(base.xz.sub(src.xz),horizontal).div(len2).toVar();
  const y=mix(src.y,pos.y,t),distance=base.xz.sub(src.xz.add(horizontal.mul(t))).length();
  const extra=min(.35,float(.035).add(max(0,float(1).sub(t)).mul(len2.sqrt()).mul(.012)));
  const block=float(1).sub(smoothstep(base.w.sub(extra),base.w.add(extra),distance));
  const between=smoothstep(.001,.012,t).mul(float(1).sub(smoothstep(.94,.995,t)));
  const vertical=smoothstep(base.y.sub(.12),base.y.add(.035),y)
    .mul(float(1).sub(smoothstep(base.y.add(height).sub(.08),base.y.add(height).add(.14),y)));
  return block.mul(between).mul(vertical);
}
// Fixed uniforms and bounded nearest selection. No scene reflection/capture,
// CPU-projected maps, shadow scene, new materials, or allocation per frame.
export function createColumnShadowField(capacity=3){
  const n=Math.max(1,Math.min(3,capacity|0));
  const cells=Array.from({length:n},()=>({base:uniform(new T.Vector4()),height:uniform(0),score:Infinity}));
  const enabled=uniform(0),count=uniform(0);
  let budget=0;
  function setQuality(q,limit=n){budget=Math.min(n,Math.max(0,limit|0),columnBudget(q));enabled.value=budget?1:0;count.value=0;}
  function setOccluders(list,origin,direction=null,reach=40){
    count.value=0;if(!budget||!origin)return;
    for(const slot of cells){slot.score=Infinity;slot.base.value.w=0;}
    for(const c of list||[]){
      if(!(c.radius>0&&c.height>0)||!Number.isFinite(c.x+c.y+c.z+c.radius+c.height))continue;
      const dx=c.x-origin.x,dz=c.z-origin.z,d2=dx*dx+dz*dz;
      if(d2<.18||d2>reach*reach)continue;
      const len=Math.sqrt(d2);
      let score=d2;
      if(direction){
        const ahead=(dx*direction.x+dz*direction.z)/Math.max(.001,len);
        if(ahead<.43)continue;
        score=d2/(.1+ahead*ahead);
      }
      for(let j=0;j<budget;j++)if(score<cells[j].score){
        for(let k=budget-1;k>j;k--){cells[k].score=cells[k-1].score;cells[k].base.value.copy(cells[k-1].base.value);cells[k].height.value=cells[k-1].height.value;}
        const cell=cells[j];cell.score=score;cell.base.value.set(c.x,c.y,c.z,c.radius);cell.height.value=c.height;break;
      }
    }
    for(let i=0;i<budget;i++)if(Number.isFinite(cells[i].score))count.value++;
  }
  function visibility(source,receiver=positionWorld){
    return Fn(()=>{
      const result=float(1).toVar();
      If(enabled.greaterThan(0).and(count.greaterThan(0)),()=>{
        const occlusion=float(0).toVar();
        for(let i=0;i<n;i++)If(count.greaterThan(i),()=>{
          occlusion.assign(max(occlusion,blockNode(receiver,source,cells[i].base,cells[i].height)));
        });
        result.assign(float(1).sub(occlusion.mul(.91)));
      });
      return result;
    })();
  }
  setQuality('balanced');
  return {setQuality,setOccluders,visibility,get count(){return count.value;},get budget(){return budget;},
    inspect(){return cells.slice(0,count.value).map(c=>[...c.base.value.toArray(),c.height.value]);}};
}

// Physically inspired Henyey-Greenstein phase function with a conservative
// forward lobe, and bounded optical thickness as the primary energy control.
// The sparse slices approximate the integral over the lamp cone, not true
// participating-media ray marching or opaque cone meshes.
export function scatterPhase(cosTheta,g=.24){
  const a=Math.max(-1,Math.min(1,cosTheta));
  return (1-g*g)/Math.pow(1+g*g-2*g*a,1.5);
}
// Three orthogonal sets of midpoint samples. An oblique ray crosses a
// fraction |v_i| of each stack per unit length. Weight by |v_i| again
// so their combined integral is independent of orientation and slice count.
export function makeLocalScatterGeometry({axial=8,crossed=3,cutoff=1,concentrate=false}={}){
  const pos=[],step=[],axis=[],indices=[];
  for(let dim=0;dim<3;dim++){
    const count=dim===2?axial:Math.max(8,2*crossed);
    for(let i=0;i<count;i++){
      // Densify cells near the luminaire, preserving each cell's
      // integration weight. Uniform planes miss most of the near field.
      const map=u=>concentrate?u*Math.abs(u):u;
      const a0=map(dim===2?i/count:2*i/count-1);
      const a1=map(dim===2?(i+1)/count:2*(i+1)/count-1);
      const t=(a0+a1)*.5,offset=t;
      const start=pos.length/3;
      for(const [a,b] of [[-1,0],[1,0],[1,1],[-1,1]]){
        const z=dim===2?t:Math.abs(offset)+(1-Math.abs(offset))*b;
        const x=dim===0?offset:a*z,y=dim===1?offset:dim===2?(2*b-1)*z:a*z;
        pos.push(x,y,-z);
        axis.push(+(dim===0),+(dim===1),+(dim===2));
        step.push(a1-a0);
      }
      indices.push(start,start+1,start+2,start,start+2,start+3);
    }
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geo.setAttribute('scatterStep',new T.Float32BufferAttribute(step,1));
  geo.setAttribute('scatterAxis',new T.Float32BufferAttribute(axis,3));
  geo.setAttribute('scatterCutoff',new T.Float32BufferAttribute(step.map(()=>cutoff),1));
  geo.setIndex(indices);geo.computeBoundingSphere();return geo;
}
export function makeLocalScatterMaterial(color,{strength=.10,reach=50,anisotropy=.20,street=false}={}){
  const k=uniform(strength),distance=uniform(reach),g=Math.max(0,Math.min(.48,anisotropy));
  const mat=new T.MeshBasicNodeMaterial({color,transparent:true,opacity:1,depthWrite:false,depthTest:true,
    blending:T.AdditiveBlending,side:T.DoubleSide,forceSinglePass:true,toneMapped:true,fog:false});
  const ray=positionWorld.sub(modelWorldMatrix.mul(vec4(0,0,0,1)).xyz),toEye=cameraPosition.sub(positionWorld),range=toEye.length();
  const phase=float(1-g*g).div(float(1+g*g).sub(dot(normalize(ray),normalize(toEye)).mul(2*g)).pow(1.5));
  const fall=exp(range.mul(-.017)).mul(float(1).sub(smoothstep(distance.mul(.72),distance,range)));
  const view=normalize(modelWorldMatrixInverse.mul(vec4(toEye,0)).xyz);
  const ds=abs(dot(view,attribute('scatterAxis','vec3'))).mul(attribute('scatterStep','float'));
  const z=positionLocal.z.negate(),slope=positionLocal.xy.div(max(.001,z));
  const r2=dot(slope,slope),cut=attribute('scatterCutoff','float');
  const profile=max(0,float(1).sub(r2)).pow(2).mul(float(1).sub(smoothstep(cut.sub(.16),cut,slope.y)));
  const window=smoothstep(.005,.12,z).mul(float(1).sub(smoothstep(.6,1,z)));
  const sourceFalloff=float(1).div(dot(ray,ray).mul(.18).add(1));
  // Street luminaires have a wide reflector and bright near field.
  // Scatter follows the fixture in world space with a soft aperture edge.
  const reflector=float(1).sub(smoothstep(.04,1,r2)).mul(smoothstep(.001,.043,z))
    .mul(float(1).sub(smoothstep(.64,1,z)));
  const streetFalloff=float(1).div(dot(ray,ray).mul(.42).add(.24));
  const optical=(street?reflector.mul(streetFalloff):profile.mul(window).mul(sourceFalloff)).mul(ds).mul(k);
  mat.opacityNode=float(1).sub(exp(optical.negate())).mul(phase).mul(fall);
  mat.userData.scatter=true;
  return {material:mat,strength:k,reach:distance,dispose(){mat.dispose();}};
}