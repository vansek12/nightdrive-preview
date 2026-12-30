import * as T from 'three/webgpu';
import {withDrawSpace} from '../render/draw-space.js';
import {pass,mrt,output,diffuseColor,normalView,roughness,vec4,vec3,float,depthToViewZ,log2} from 'three/tsl';
import {configureEmission} from '../render/camera-effects.js';

export const modes=['base','normal','roughness','depth','direct','indirect','volume','glass','emissive','no-post'];

// These overrides live only in the single-frame fixture. Use the same
// vertex transforms, texture sampling, alpha tests and depth as the drive.
function isolate(renderer,scene,mode){
  const converted=new Map();
  function inspect(source){
    if(converted.has(source))return converted.get(source);
    const m=renderer.library.fromMaterial(source);
    converted.set(source,m);
    const standard=m.isMeshStandardMaterial||m.isMeshStandardNodeMaterial;
    if(mode==='glass'){
      if(m.refractionDelta)m.mrtNode=mrt({glass:vec4(m.refractionDelta,1)});
      return m;
    }
    if(mode==='volume'&&m.userData.scatter)return m;
    if(mode==='emissive'&&m.userData.controlLegend)return m;
    if(m.transparent&&!m.depthWrite){m.visible=false;return m;}
    if(mode==='volume'){
      m.setupLighting=()=>vec3(0);
    }else if(mode==='base'){
      // Read before the PBR metallic split consumes the diffuse component.
      m.setupVariants=()=>{};
      m.setupLighting=()=>diffuseColor.rgb;
    }else if(mode==='normal'||mode==='roughness'){
      const data=mode==='normal'?normalView.mul(.5).add(.5):vec3(standard?roughness:1);
      m.setupLighting=()=>data;
    }else if(mode==='direct'||mode==='indirect'){
      if(!standard)m.setupLighting=()=>vec3(0);
      m.emissiveNode=vec3(0);
      if(mode==='indirect')m.crystals=null;
      if(mode==='direct'&&m.exteriorDiffuse)m.exteriorDiffuse=null;
    }
    return m;
  }
  if(mode!=='glass'){
    scene.backgroundNode=null;scene.background=new T.Color(0);
    if(mode!=='volume')scene.fog=scene.fogNode=null;
    if(mode!=='indirect')scene.environment=null;
  }
  scene.traverse(o=>{
    if(o.isLight&&mode!=='glass'){
      const ambient=Boolean(o.isHemisphereLight||o.isAmbientLight);
      // Isolating indirect light must leave the real point source's reflected
      // energy active even while its primary direct illumination is hidden.
      if(mode==='indirect'&&o.isPointLight&&o.visible)o.userData.referenceIndirectSource=true;
      o.visible=o.visible&&(mode==='indirect'?ambient:mode==='direct'&&!ambient);
    }
    if(o.material)o.material=Array.isArray(o.material)?o.material.map(inspect):inspect(o.material);
  });
}

function diagnostic(renderer,scene,camera,mode){
  if(mode!=='no-post')isolate(renderer,scene,mode);
  const scenePass=pass(scene,camera,{samples:0});
  let result=scenePass.getTextureNode();
  if(mode==='depth'){
    const z=depthToViewZ(scenePass.getTextureNode('depth').r,float(camera.near),float(camera.far),camera).negate();
    result=vec4(vec3(log2(z.add(1)).div(Math.log2(camera.far+1))),1);
  }else if(mode==='emissive'){
    result=vec4(configureEmission(scenePass).rgb,1);
  }else if(mode==='glass'){
    scenePass.setMRT(mrt({output,glass:vec4(0)}).setClearColor('glass',0,0));
    result=vec4(scenePass.getTextureNode('glass').rgb,1);
  }
  if(mode==='base')renderer.toneMapping=T.NoToneMapping;
  const pipeline=new T.RenderPipeline(renderer,result);
  if(['depth','normal','roughness'].includes(mode))pipeline.outputColorTransform=false;
  pipeline.render();
  return {scene:scenePass,dispose(){pipeline.dispose();scenePass.dispose();}};
}

function textureInfo(t){
  if(!t?.image)return null;
  const {width,height}=t.image;
  return {name:t.name,width,height,type:t.type,format:t.format,space:t.colorSpace||'data/linear',
    mipmaps:t.generateMipmaps,min:t.minFilter,mag:t.magFilter,anisotropy:t.anisotropy};
}

// Read scene-linear samples before the display transform. The scan is
// fixture-only. Discard alpha, and skip alignment padding on narrow targets.
async function measureHDR(renderer,target,index){
  const {width,height}=target;
  const pixels=await renderer.readRenderTargetPixelsAsync(target,0,0,width,height,index);
  const stride=pixels.length/height;
  let peak=0,invalid=0,aboveOne=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*stride+4*x;
    for(let c=0;c<3;c++){
      const v=pixels[i+c];
      if((v&0x7c00)===0x7c00)invalid++;
      else if(v<0x8000){peak=Math.max(peak,v);if(v>0x3c00)aboveOne++;}
    }
  }
  return {peak:T.DataUtils.fromHalfFloat(peak),aboveOne,invalid};
}

const qaShots=new Set(['cockpit','lamp','approach','oncoming','snow','corner','drift','parked','cruise','paddle']);
// These optional captures feed the same public driver-input object into the
// ordinary 240Hz solver. No pose/speed/yaw teleport or keyboard/mouse event.
export function scriptedShotInput(shot,index,input,s,curve){
  if(index<0||!qaShots.has(shot))return;
  input.throttle=0;input.brake=0;input.left=0;input.right=0;input.handbrake=0;
  if(shot==='corner'||shot==='drift'){
    followRoad(input,s,curve);
    // Motor enough to build momentum first. The ordinary solver owns the
    // resulting angle; record actual speed/slip, never a requested label.
    if(index<260){input.throttle=.92;return;}
    input.left=shot==='drift'?.88:.38;input.right=0;
    input.throttle=shot==='drift'?.80:.42;
    input.handbrake=shot==='drift'&&index>=278&&index<299?1:0;
  }else if(shot==='paddle'){followRoad(input,s,curve);input.throttle=.68;}else if(shot==='approach')followRoad(input,s,curve);
  else if(shot==='oncoming'||shot==='parked')input.brake=1;
}
export function createFixture(debug,{capture=false,shot,sequence=false}={}){
  const mode=modes.includes(debug)?debug:'beauty';
  let check,index=-1,primed=false,advanceFrame=null,nextIndex=0;
  const shots={cockpit:0,lamp:0,approach:105,oncoming:7200,snow:200,corner:321,drift:307,parked:120,cruise:12,paddle:600};
  const valid=qaShots.has(shot);
  return {
    input:valid?(i,s,c)=>scriptedShotInput(shot,index,i,s,c):null,
    prime(advance){
      if(!valid||primed)return;primed=true;advanceFrame=advance;
      for(let i=0;i<shots[shot];i++){index=i;advance(1/60,1/60);
        if(shot==='oncoming'&&i%6===0){const d=this.oncomingDistance?.();if(Number.isFinite(d)&&d>25&&d<52)break;}
        if(shot==='paddle'){const e=this.paddleShift?.();if(e?.source==='auto'&&e.to===e.from+1&&e.age>=.025)break;}
      }
      nextIndex=Math.max(0,index+1);index=-1;
    },
    mode,
    mirrors:['beauty','glass','no-post'].includes(mode),
    async draw(renderer,scene,camera,ao,budget){
      const drawAt=t=>withDrawSpace(scene,camera,()=>{if(mode==='beauty')ao.draw(renderer,scene,camera,budget,t);else check=diagnostic(renderer,scene,camera,mode);});
      drawAt(4250);
      const mainCanvas=renderer.domElement;
      // Copy the presented render immediately (one explicitly requested, bounded
      // fixture only), before async MRT inspection or swapchain discard. No
      // diagnostic readback in gameplay; no reliance on OS screen capture.
      if(capture&&mainCanvas.width<=1920&&mainCanvas.height<=1080){
        const copy=mainCanvas.ownerDocument.createElement('canvas');
        copy.width=mainCanvas.width;copy.height=mainCanvas.height;
        const ctx=copy.getContext('2d',{alpha:false});
        if(ctx){
          const read=()=>{ctx.drawImage(mainCanvas,0,0);return copy.toDataURL('image/png');};
          mainCanvas.qaFramePng=read();
          if(sequence&&mode==='beauty'&&valid&&advanceFrame&&mainCanvas.width<=1920&&mainCanvas.height<=1080){
            // Four real consecutive render outputs on a prescribed 30Hz capture
            // clock; do not infer display FPS or motion quality from one still.
            this.firstView={position:camera.position.toArray(),quaternion:camera.quaternion.toArray(),fov:camera.fov};
            const frames=[{i:0,at:0,pose:this.pose?.()??null,png:mainCanvas.qaFramePng}];
            for(let i=1;i<4;i++){
              for(let j=0;j<2;j++){index=nextIndex++;advanceFrame(1/60,1/60);}
              index=-1;drawAt(4250+i*1000/30);
              frames.push({i,at:i/30,pose:this.pose?.()??null,png:read()});
            }
            mainCanvas.qaFrameSequence=frames;
            // Keep the main audit metadata aligned with the primary PNG;
            // per-frame poses are separately retained in the sequence.
            this.firstPose=frames[0].pose;
          }
        }
      }
      const graph=check??ao.graph,target=graph?.scene?.renderTarget;
      const targets=target?[...target.textures,target.depthTexture,graph.contact?.getTextureNode().value,
        ...(graph.cameraFX?.targets??[]).map(t=>t.value)].filter(Boolean):[];
      const textures=new Set([scene.environment,...(this.glass?.maps??[])].filter(Boolean));
      scene.traverse(o=>{
        for(const m of Array.isArray(o.material)?o.material:[o.material]){
          if(!m)continue;
          for(const k of ['map','normalMap','bumpMap','roughnessMap','aoMap','emissiveMap'])
            if(m[k]?.isTexture)textures.add(m[k]);
        }
      });
      const lights=[];
      scene.traverseVisible(o=>{if(o.isLight)lights.push(o.type);});
      const hdr=mode==='beauty'&&target?{
        scene:await measureHDR(renderer,target,0),emissive:await measureHDR(renderer,target,1)
      }:null;
      return {mode,shot:valid?shot:null,pose:this.firstPose??this.pose?.()??null,quality:budget.profile,hdr,lights,exposure:renderer.toneMappingExposure,targets:targets.map(textureInfo),
        maps:Array.from(textures,textureInfo),hdrFrameIndex:mainCanvas.qaFrameSequence?3:0,camera:this.firstView?.position??camera.position.toArray(),quaternion:this.firstView?.quaternion??camera.quaternion.toArray(),
        fov:this.firstView?.fov??camera.fov,glass:textureInfo(this.glass?.framebuffer)};
    },
    dispose(){check?.dispose();}
  };
}

// Repeatable moving capture. Only drive through the ordinary input channels.
export function followRoad(input,s,curve){
  const look=5+.5*s.speed;
  const target=Math.atan2(s.x-curve(s.z-look)-1.2,look);
  const turn=10*(target-s.yaw-.22*s.omega)/look;
  input.left=Math.max(0,turn);
  input.right=Math.max(0,-turn);
  input.throttle=Math.max(0,Math.min(.48,(10-s.speed)*.28));
}
