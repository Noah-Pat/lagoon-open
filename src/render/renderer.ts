import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { Water } from "three/addons/objects/Water.js";
import { clamp, DEG, FLOODLIGHT_XZ, G, L, LANTERN_XZ, lerp, NET, PRESETS, QUALITY_TIERS, TOSS_VY, VENUES } from "../core/constants";
import type { AvatarConfig, BallState, BounceMark, GameState, PlayerSlot, PlayerState, RGB, SkyId, SkyPreset, SpectatorCamMode, TrainingState, VenueId } from "../core/types";
import type { ReplaySystem } from "../game/replay";
import { isOverDeck, type NetHitState } from "../physics/ballPhysics";
import type { AssetManager } from "./assets";
import { buildCharacterRig, type CharacterRig, poseCharacterRig } from "./characterRig";
import { CourtLife } from "./courtLife";
import { createSharedGeos, rgb, type SharedGeos } from "./geometry";
import { forEachMaterial } from "./meshOptimize";
import { createTextures, type TextureBundle } from "./textures";
import { VenueManager } from "./venues";
import { VfxSystem } from "./vfx";

const TUNE = { sun: Math.PI * 0.95, hemi: Math.PI * 0.62, env: 0.55, lantern: 6.6, exposure: 0.78, bloomK: 0.62, bloomThreshold: 0.92 };
const RING_HE_IN: RGB = [0.22, 0.98, 0.56], RING_HE_OUT: RGB = [1.0, 0.28, 0.18];
const RING_AIM_P1: RGB = [1.0, 0.86, 0.25], RING_AIM_P2: RGB = [0.40, 0.92, 0.96];
const RING_SWEET: RGB = [1.0, 0.90, 0.26], RING_DIVE: RGB = [1.0, 0.48, 0.22], RING_NEAR: RGB = [0.35, 0.94, 0.88];
const RING_WHITE: RGB = [1.0, 1.0, 1.0], RING_TOSS: RGB = [1.0, 0.90, 0.28];

const SKY_VS = `varying vec3 vDir;void main(){vec4 wp=modelMatrix*vec4(position,1.0);vDir=wp.xyz-cameraPosition;gl_Position=projectionMatrix*viewMatrix*wp;gl_Position.z=gl_Position.w;}`;
/** Baked once per sky preset: R sunlit shade, G cumulus density around 0.5, B high cirrus. X is azimuth, Y is elevation^0.6. */
const CLOUD_FS = `uniform vec3 uSunDir;uniform float uCloudCover;varying vec2 vUv;
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*0.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
vec2 h2(vec2 p){return vec2(h1(p),h1(p+vec2(57.3,113.7)));}
float wn(vec2 p,float per){vec2 i=floor(p),f=fract(p),u=f*f*(3.0-2.0*f);float a=mod(i.x,per),b=mod(i.x+1.0,per);return mix(mix(h1(vec2(a,i.y)),h1(vec2(b,i.y)),u.x),mix(h1(vec2(a,i.y+1.0)),h1(vec2(b,i.y+1.0)),u.x),u.y);}
float puff(vec2 p,float per){vec2 i=floor(p),f=fract(p);float d=1.0;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 o=vec2(float(x),float(y)),c=i+o;c.x=mod(c.x,per);vec2 r=o+0.15+0.7*h2(c)-f;d=min(d,dot(r,r));}return 1.0-sqrt(d);}
float field(vec2 P,float N,float base,float seed,out float hN){float W=6.2831853/N,x=P.x/W,best=-1.0;hN=0.0;
for(int k=-1;k<=1;k++){float id=floor(x)+float(k),m=mod(id,N);vec2 r=h2(vec2(m,seed)),s=h2(vec2(m,seed+9.0));if(h1(vec2(m,seed+4.0))>0.30+uCloudCover*1.05)continue;
float a=W*(0.34+0.34*r.y),b=a*(0.36+0.30*s.x);vec2 q=(P-vec2((id+0.3+0.4*r.x)*W,base+(s.y-0.5)*W*0.25))/vec2(a,b);float y=q.y;q.y*=y<0.0?6.0:1.0;q.x+=0.18*sin(y*2.5+r.x*6.0);float e=1.0-length(q);if(e>best){best=e;hN=y;}}
float k=smoothstep(-0.12,0.35,hN)*0.8+0.2;vec2 g=P/W;return best*0.85-0.5*smoothstep(0.04,-0.4,best)+((puff(g*4.0+seed,N*4.0)-0.55)*0.62+(puff(g*9.0+seed,N*9.0)-0.55)*0.34+(puff(g*21.0,N*21.0)-0.55)*0.17+(puff(g*48.0,N*48.0)-0.55)*0.08)*k;}
void main(){float az=(vUv.x-0.5)*6.2831853+6.2831853,el=asin(0.85*pow(vUv.y,1.0/0.6)),sEl=asin(clamp(normalize(uSunDir).y,0.0,1.0)),dAz=atan(uSunDir.x,uSunDir.z)-az;dAz=atan(sin(dAz),cos(dAz));
vec2 P=vec2(az,el),Ls=normalize(vec2(dAz*0.55,max(sEl,0.25)+0.18-el*0.4));float dens=0.0,shade=0.6,hN,hx;
for(int i=0;i<4;i++){float fi=float(i),N=i==0?23.0:i==1?15.0:i==2?10.0:6.0,base=i==0?0.028:i==1?0.085:i==2?0.19:0.40,W=6.2831853/N;
float d=field(P,N,base,fi*17.0+3.0,hN);if(d<-0.06)continue;float t=clamp((d-field(P+Ls*W*0.035,N,base,fi*17.0+3.0,hx))*2.6+0.5,0.0,1.0)*0.55+clamp((d-field(P+Ls*W*0.12,N,base,fi*17.0+3.0,hx))*1.3+0.5,0.0,1.0)*0.45;
t=clamp(t*mix(0.50,1.12,smoothstep(-0.05,0.75,hN)),0.0,1.0);shade=mix(shade,t,smoothstep(-0.02,0.05,d));dens=max(dens,clamp(d+0.5,0.0,1.0));}
vec2 c=vec2(az*3.1831,el*13.0);float w=wn(c*0.7,14.0)*2.2,s=0.0,am=0.5,pr=20.0;vec2 q=vec2(c.x,c.y+w+c.x*0.0);for(int i=0;i<5;i++){s+=wn(q,pr)*am;q*=2.0;pr*=2.0;am*=0.5;}
gl_FragColor=vec4(shade,dens,smoothstep(0.52,0.86,s)*(0.35+uCloudCover),1.0);}`;

const SKY_FS = `uniform sampler2D uClouds;uniform vec3 uSunDir,uSunCol,uZenithCol,uHorizonCol,uOceanCol;uniform float uCloudCover,uTime,uDisc,uEnvMode,uStars;varying vec3 vDir;
float hash21(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.0-2.0*f);return mix(mix(hash21(i),hash21(i+vec2(1,0)),u.x),mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float a=0.5,s=0.0;for(int i=0;i<5;i++){s+=vnoise(p)*a;p=p*2.03+vec2(19.1,7.7);a*=0.5;}return s/0.97;}
vec3 fogSky(vec3 dir,vec3 sun){float e=pow(max(dir.y,0.0),0.44),mu=max(dot(dir,sun),0.0);return mix(uHorizonCol,uZenithCol,e)+uSunCol*(0.75*(1.0+mu*mu))*pow(1.0-e,2.0)*0.05+uSunCol*pow(mu,8.0)*0.10;}
void main(){vec3 dir=normalize(vDir),sun=normalize(uSunDir),col=fogSky(dir,sun);float up=dir.y,mu=max(dot(dir,sun),0.0),cover=clamp(uCloudCover,0.0,1.0);
if(uStars>0.01&&up>0.05){float st=hash21(floor((dir.xz/max(up,0.12))*180.0));col+=vec3(0.88,0.94,1.0)*smoothstep(0.994,0.9995,st)*uStars*(0.65+0.35*sin(uTime*3.0+st*62.0))*smoothstep(0.05,0.35,up);}
vec3 cl=texture2D(uClouds,vec2(atan(dir.x,dir.z)/6.2831853+0.5+uTime*0.0005,pow(clamp(up/0.85,0.0,1.0),0.6))).rgb;
float cirrus=cl.b*smoothstep(0.03,0.2,up)*(1.0-smoothstep(0.6,0.84,up)),cf=smoothstep(0.5,0.57,cl.g)*smoothstep(-0.01,0.02,up);
vec3 lit=uSunCol*(0.52+0.55*pow(mu,3.0))+uZenithCol*0.35+uHorizonCol*0.22,dim=uZenithCol*0.50+uHorizonCol*0.40+uSunCol*0.05;
col=mix(col,mix(dim,lit,0.75),cirrus*0.6);
vec3 cc=(mix(dim,lit,cl.r)+uSunCol*pow(mu,10.0)*(1.0-smoothstep(0.52,0.66,cl.g))*0.9)*(1.0-0.62*max(uStars-0.35,0.0)/0.65);
col=mix(col,mix(cc,uHorizonCol*0.9+uSunCol*0.06,exp(-max(up,0.0)*15.0)*0.6),cf);
cf=max(cf,cirrus*0.5);col+=uSunCol*uDisc*(1.0-cf*0.9)*smoothstep(-0.02,0.03,sun.y)*(pow(mu,220.0)*0.65+smoothstep(0.99945,0.99985,mu)*9.0);
if(uEnvMode>0.5&&dir.y<0.0)col=mix(col,uOceanCol+uHorizonCol*0.12,smoothstep(0.0,-0.12,dir.y));
gl_FragColor=vec4(col,1.0);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}`;

/** Sea floor lookup shared by both water shaders: `bed` is the body colour, `surf` the breaking foam on real coastlines. */
const seaFloor = (pos: string, wave: string) => `
vec2 shv=(${pos}-vec2(-150.0,-95.0))/300.0;vec2 shore=texture2D(uShore,shv).rg*uCoast*step(0.0,min(min(shv.x,shv.y),min(1.0-shv.x,1.0-shv.y)));
float lagoon=max(shore.g,(1.0-smoothstep(-1.5,mix(16.0,58.0,uCoast),sd))*mix(1.0,0.92,uCoast)),depth=-1.5-(shore.r*4.8-3.2),sandy=smoothstep(1.15,0.0,depth)*uCoast;
vec3 bed=mix(mix(uDeep,uShallow,smoothstep(0.0,0.85,lagoon)),vec3(0.52,0.66,0.52),sandy*0.72);bed*=1.0+(${wave})*0.35*lagoon;
float lap=0.10*sin(time*0.9+(${pos}).x*0.21+(${pos}).y*0.17),surf=smoothstep(0.34,0.06,abs(depth-0.10+lap))*0.85+smoothstep(0.16,0.0,abs(depth-0.62-0.22*sin(time*0.55+(${pos}).x*0.12)))*0.5;surf*=uCoast*step(0.02,shore.r)*(0.55+0.45*smoothstep(-0.25,0.35,${wave}));`;

const WATER_FS = `uniform sampler2D mirrorSampler,normalSampler;uniform float alpha,time,size,distortionScale,uBump;uniform vec3 sunColor,sunDirection,eye,waterColor,uShallow,uDeep,uAmbient;uniform sampler2D uShore;uniform float uCoast;varying vec4 mirrorCoord,worldPosition;
vec3 getNoise(vec2 uv){return (texture2D(normalSampler,uv/9.0+vec2(time/28.0,time/48.0)).rgb+texture2D(normalSampler,uv/11.3-vec2(time/-32.0,time/52.0)).rgb+texture2D(normalSampler,uv/41.0+vec2(time/160.0,time/150.0)).rgb+texture2D(normalSampler,uv/2.7-vec2(time/19.0,time/-23.0)).rgb*0.5)/3.5*2.0-1.0;}
float sdRect(vec2 p,vec2 c,vec2 h){vec2 q=abs(p-c)-h;return length(max(q,0.0))+min(max(q.x,q.y),0.0);}
#include <common>\n#include <packing>\n#include <bsdfs>\n#include <fog_pars_fragment>\n#include <logdepthbuf_pars_fragment>\n#include <lights_pars_begin>\n#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>
void main(){
#include <logdepthbuf_fragment>
vec3 nz=getNoise(worldPosition.xz),N=normalize(vec3(nz.x*uBump,nz.z,nz.y*uBump)),toEye=eye-worldPosition.xyz;float dist=length(toEye),sh=getShadowMask();vec3 V=toEye/dist,Ls=normalize(sunDirection);
vec3 refl=texture2D(mirrorSampler,mirrorCoord.xy/mirrorCoord.w+N.xz*(0.001+1.0/dist)*distortionScale).rgb;float fres=0.02+0.98*pow(1.0-clamp(dot(N,V)+0.07,0.0,1.0),5.0),sd=sdRect(worldPosition.xz,vec2(0.0,12.0),vec2(13.4,18.4));${seaFloor("worldPosition.xz", "nz.x+nz.y")}
vec3 col=mix(bed*(uAmbient+sunColor*clamp(dot(N,Ls)*0.65+0.35,0.0,1.0)*0.55*sh),refl,fres*0.88+0.03);
float nh=max(dot(N,normalize(Ls+V)),0.0),spark=step(0.6,fract(sin(dot(floor(worldPosition.xz*6.0),vec2(12.9898,78.233)))*43758.5453+time*0.5)),edge=abs(sd);
col+=sunColor*(pow(nh,12.0)*0.06+pow(nh,320.0)*(1.2+spark*2.5))*sh;
float foam=(1.0-smoothstep(0.1,1.7,edge))*smoothstep(0.3,0.9,sin(edge*5.5-time*2.1+worldPosition.x*0.17)*0.5+0.5)*(0.5+0.5*texture2D(normalSampler,worldPosition.xz*0.11+time*0.015).r);foam=max(foam,surf);
gl_FragColor=vec4(mix(col,vec3(0.86,0.93,0.95)*(uAmbient*1.6+sunColor*0.35*sh),clamp(foam,0.0,0.8)),alpha);
#include <tonemapping_fragment>
#include <colorspace_fragment>
#include <fog_fragment>
}`;

const FAST_WATER_VS = `varying vec3 vWorldPos;void main(){vec4 wp=modelMatrix*vec4(position,1.0);vWorldPos=wp.xyz;gl_Position=projectionMatrix*viewMatrix*wp;}`;
const FAST_WATER_FS = `uniform float time,uBump;uniform sampler2D normalSampler;uniform sampler2D uShore;uniform float uCoast;uniform vec3 sunColor,sunDirection,uShallow,uDeep,uAmbient,uSkyReflect;varying vec3 vWorldPos;
float sdRect(vec2 p,vec2 c,vec2 h){vec2 q=abs(p-c)-h;return length(max(q,0.0))+min(max(q.x,q.y),0.0);}
void main(){vec2 uv=vWorldPos.xz;vec3 nz=(texture2D(normalSampler,uv/9.0+vec2(time/28.0,time/48.0)).rgb+texture2D(normalSampler,uv/11.3-vec2(time/-32.0,time/52.0)).rgb)-1.0;
vec3 N=normalize(vec3(nz.x*uBump,nz.z,nz.y*uBump)),V=normalize(cameraPosition-vWorldPos),Ls=normalize(sunDirection);
float fres=0.04+0.92*pow(1.0-clamp(dot(N,V)+0.07,0.0,1.0),4.5),sd=sdRect(uv,vec2(0.0,12.0),vec2(13.4,18.4)),edge=abs(sd),nh=max(dot(N,normalize(Ls+V)),0.0);${seaFloor("uv", "nz.x+nz.y")}
vec3 col=mix(bed*(uAmbient+sunColor*clamp(dot(N,Ls)*0.65+0.35,0.0,1.0)*0.52),uSkyReflect,fres*0.82)+sunColor*(pow(nh,16.0)*0.07+pow(nh,240.0)*1.3);
float foam=(1.0-smoothstep(0.1,1.7,edge))*smoothstep(0.3,0.9,sin(edge*5.5-time*2.1+uv.x*0.17)*0.5+0.5);foam=max(foam,surf);
gl_FragColor=vec4(mix(col,vec3(0.86,0.93,0.95)*(uAmbient*1.5+sunColor*0.3),clamp(foam,0.0,0.75)),1.0);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}`;

const OutputGradeShader = {
  uniforms: {
    tDiffuse: { value: null }, tAO: { value: null }, tBloom: { value: null }, uAoStrength: { value: 0 }, uBloomEnable: { value: 0 },
    uVignette: { value: 0.3 }, uSat: { value: 1.12 }, uFlare: { value: 0.3 }, uSunVis: { value: 0 },
    uSunUV: { value: new THREE.Vector2(-2, -2) }, uSunCol: { value: new THREE.Vector3(1, 0.8, 0.5) }, uAspect: { value: 1 }, uTime: { value: 0 },
  },
  vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
  fragmentShader: `uniform sampler2D tDiffuse,tAO,tBloom;uniform float uAoStrength,uBloomEnable,uVignette,uSat,uFlare,uSunVis,uAspect,uTime;uniform vec2 uSunUV;uniform vec3 uSunCol;varying vec2 vUv;
void main(){vec3 col=texture2D(tDiffuse,vUv).rgb;
if(uAoStrength>0.001){col*=mix(1.0,texture2D(tAO,vUv).r,uAoStrength*(1.0-smoothstep(0.95,2.2,dot(col,vec3(0.2126,0.7152,0.0722)))));}
if(uBloomEnable>0.5)col+=texture2D(tBloom,vUv).rgb;
gl_FragColor=vec4(col,1.0);
#include <tonemapping_fragment>
#include <colorspace_fragment>
col=gl_FragColor.rgb;col=mix(vec3(dot(col,vec3(0.2126,0.7152,0.0722))),col,uSat);
vec2 asp=vec2(uAspect,1.0),d=(vUv-uSunUV)*asp,gd=(vUv-mix(vec2(0.5),1.0-uSunUV,0.68))*asp,gd2=(vUv-mix(vec2(0.5),1.0-uSunUV,1.25))*asp;
float fl=exp(-dot(d,d)*30.0)*0.16+exp(-dot(d,d)*160.0)*0.24+exp(-dot(gd,gd)*90.0)*0.05+smoothstep(0.045,0.035,length(gd2))*0.03;
float edge=smoothstep(0.0,0.06,uSunUV.x)*smoothstep(0.0,0.06,uSunUV.y)*smoothstep(0.0,0.06,1.0-uSunUV.x)*smoothstep(0.0,0.06,1.0-uSunUV.y);
col+=uSunCol*fl*uFlare*uSunVis*edge;vec2 q=vUv-0.5;col*=clamp(1.0-dot(q,q)*uVignette,0.0,1.0);
float n=fract(sin(dot(gl_FragCoord.xy+fract(uTime)*91.0,vec2(12.9898,78.233)))*43758.5453);
gl_FragColor=vec4(clamp(col+(n-0.5)*(1.5/255.0),0.0,1.0),1.0);}`,
};

const AV_RGB_KEYS: Array<"skin" | "hairColor" | "shirt" | "stripe" | "shorts" | "shoe" | "band" | "accent"> = ["skin", "hairColor", "shirt", "stripe", "shorts", "shoe", "band", "accent"];
function avatarsEqual(a: AvatarConfig | null, b: AvatarConfig): boolean {
  if (!a) return false; if (a === b) return true;
  if (a.hair !== b.hair || a.hat !== b.hat || a.num !== b.num || a.handedness !== b.handedness || a.racket !== b.racket || a.trail !== b.trail) return false;
  return AV_RGB_KEYS.every((k) => a[k][0] === b[k][0] && a[k][1] === b[k][1] && a[k][2] === b[k][2]);
}

interface CameraRig { ex: number; ey: number; ez: number; tx: number; ty: number; tz: number; shake: number; zoomPunch: number; orbitA: number; customizerYaw: number; }
const mkCam = (): CameraRig => ({ ex: 0, ey: 5.5, ez: -9.8, tx: 0, ty: 0.9, tz: 11.5, shake: 0, zoomPunch: 0, orbitA: 0, customizerYaw: 0.25 });
function lerpCam(c: CameraRig, ex: number, ey: number, ez: number, tx: number, ty: number, tz: number, k: number): void {
  c.ex = lerp(c.ex, ex, k); c.ey = lerp(c.ey, ey, k); c.ez = lerp(c.ez, ez, k);
  c.tx = lerp(c.tx, tx, k); c.ty = lerp(c.ty, ty, k); c.tz = lerp(c.tz, tz, k);
}

export class GameRenderer {
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public composer: EffectComposer;
  public W = 1; public H = 1; public DPR = 1; public qualIdx = 0;
  public cam = mkCam(); public cam2 = mkCam();
  public textures: TextureBundle; public geos: SharedGeos; public venues: VenueManager; public courtLife: CourtLife; public vfx: VfxSystem;
  public appliedPreset: SkyPreset | null = null;

  private splitOn = false; private pmrem: THREE.PMREMGenerator;
  private sun: THREE.DirectionalLight; private sunTarget = new THREE.Object3D(); private hemi: THREE.HemisphereLight;
  private lanternLights: THREE.PointLight[] = []; private floodLights: THREE.PointLight[] = []; private ballLight: THREE.PointLight;
  private sky: THREE.Mesh; private envScene = new THREE.Scene(); private envCache = new Map<SkyId, THREE.WebGLRenderTarget>();
  private sceneFog = new THREE.Fog(0x8899aa, 80, 240);
  private skyUniforms: Record<string, { value: unknown }>;
  private cloudRT = new THREE.WebGLRenderTarget(4096, 1024, { depthBuffer: false, wrapS: THREE.RepeatWrapping }); private cloudQuad: FullScreenQuad | null = null; private cloudSky: SkyId | null = null; private shadersStale = true;
  private water: THREE.Mesh | null = null; private waterIsPlanar = false; private waterFrame = 0;
  private gtaoPass: GTAOPass | null = null; private bloomPass: UnrealBloomPass; private gradePass: ShaderPass;
  private ballMesh: THREE.Mesh; private ballMat: THREE.MeshPhysicalMaterial;
  private ringMeshes: THREE.Mesh[] = [];
  private playerRigs: Array<CharacterRig | null> = [null, null, null, null];
  private rigAvatarCache: Array<AvatarConfig | null> = [null, null, null, null];
  private _mirrorSaved: THREE.Object3D[] = [];
  private dummyWhiteTex: THREE.DataTexture; private dummyBlackTex: THREE.DataTexture;
  private lastRenderCalls = 0; private lastRenderTris = 0; private lastShadowTime = -1;
  private lastShadowSize = 0; private lastMirror = -1; private lastSamples = -1;
  private _sunDir = new THREE.Vector3(); private _sunP = new THREE.Vector3(); private _fwd = new THREE.Vector3(); private _projV = new THREE.Vector3();
  private _smashCue = { x: 0, z: 0 }; private _serveTarget = { x: 0, z: 0, r: 0 };
  private maxAniso: number;

  constructor(private canvas: HTMLCanvasElement, private assets: AssetManager, initialQual = 0) {
    this.qualIdx = clamp(initialQual, 0, QUALITY_TIERS.length - 1);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace; this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false; this.renderer.shadowMap.needsUpdate = true;
    this.maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    this.scene = new THREE.Scene(); this.scene.fog = this.sceneFog;
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.25, 900);
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    this.sunTarget.position.set(0, 1, 12); this.scene.add(this.sunTarget);
    this.sun = new THREE.DirectionalLight(0xffffff, TUNE.sun); this.sun.target = this.sunTarget; this.sun.castShadow = true;
    Object.assign(this.sun.shadow.camera, { left: -19, right: 19, top: 19, bottom: -19, near: 6, far: 105 });
    this.sun.shadow.bias = -0.00025; this.sun.shadow.normalBias = 0.022; this.sun.shadow.mapSize.set(2048, 2048);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x222222, TUNE.hemi);
    this.ballLight = new THREE.PointLight(0xfff0a0, 0, 5, 1.6);
    this.scene.add(this.sun, this.hemi, this.ballLight);

    for (const [lx, lz] of LANTERN_XZ) { const pl = new THREE.PointLight(0xffaa55, 0, 14, 1); pl.position.set(lx - Math.sign(lx) * 0.42, 2.95, lz); this.scene.add(pl); this.lanternLights.push(pl); }
    for (const [fx, fz] of FLOODLIGHT_XZ) { const fl = new THREE.PointLight(0xeef5ff, 0, 38, 1.1); fl.position.set(fx * 0.78, 8.6, fz * 0.88 + 1.5); this.scene.add(fl); this.floodLights.push(fl); }

    this.skyUniforms = {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Vector3(1, 1, 1) },
      uZenithCol: { value: new THREE.Vector3() }, uHorizonCol: { value: new THREE.Vector3() },
      uOceanCol: { value: new THREE.Vector3(0.012, 0.05, 0.1) }, uCloudCover: { value: 0.5 }, uTime: { value: 0 }, uStars: { value: 0 }, uClouds: { value: this.cloudRT.texture },
    };
    const mkSkyMat = (disc: number, envMode: number) => new THREE.ShaderMaterial({
      uniforms: { ...this.skyUniforms, uDisc: { value: disc }, uEnvMode: { value: envMode } },
      vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: true, depthFunc: THREE.LessEqualDepth, fog: false,
    });
    const skyGeo = new THREE.SphereGeometry(500, 48, 24);
    this.sky = new THREE.Mesh(skyGeo, mkSkyMat(1, 0)); this.sky.frustumCulled = false; this.sky.renderOrder = 2;
    this.scene.add(this.sky); this.envScene.add(new THREE.Mesh(skyGeo, mkSkyMat(0, 1)));

    this.textures = createTextures(this.maxAniso); this.geos = createSharedGeos();
    this.venues = new VenueManager(this.scene, this.textures, this.geos, assets);
    this.courtLife = new CourtLife(this.venues.root, assets, this.maxAniso, this.venues.ledScreenMesh);
    this.vfx = new VfxSystem(this.scene);

    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(this.geos.torus, new THREE.MeshStandardMaterial({ color: 0x33eeff, emissive: 0x33eeff, emissiveIntensity: 2, roughness: 0.25, metalness: 0.2 }));
      m.castShadow = true; m.rotation.order = "YXZ"; m.visible = false; this.venues.root.add(m); this.ringMeshes.push(m);
    }

    this.ballMat = new THREE.MeshPhysicalMaterial({ map: this.textures.ball, roughness: 0.9, sheen: 1, sheenRoughness: 0.45, sheenColor: new THREE.Color(0.9, 1.0, 0.35), emissive: 0xffffff, emissiveMap: this.textures.ball, emissiveIntensity: 0 });
    this.ballMesh = new THREE.Mesh(this.geos.ball, this.ballMat);
    this.ballMesh.castShadow = this.ballMesh.receiveShadow = true; this.ballMesh.rotation.order = "YXZ"; this.venues.root.add(this.ballMesh);

    this.dummyWhiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); this.dummyWhiteTex.needsUpdate = true;
    this.dummyBlackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); this.dummyBlackTex.needsUpdate = true;

    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: 4 }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    try {
      this.gtaoPass = new GTAOPass(this.scene, this.camera, 2, 2);
      this.gtaoPass.updateGtaoMaterial({ radius: 0.42, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 8, distanceFallOff: 1.0 });
      this.gtaoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 1, samples: 8 });
      this.gtaoPass.blendIntensity = 0.80; this.gtaoPass.output = GTAOPass.OUTPUT.Off; this.gtaoPass.needsSwap = false;
      // Reuse the beauty pass depth: no second geometry pass, and nothing in view can be missing from the occlusion.
      this.composer.renderTarget2.depthTexture = new THREE.DepthTexture(2, 2, THREE.UnsignedIntType);
      this.gtaoPass.setGBuffer(this.composer.renderTarget2.depthTexture, undefined as unknown as THREE.Texture);
      this.composer.addPass(this.gtaoPass);
    } catch { this.gtaoPass = null; }

    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.4, 0.55, TUNE.bloomThreshold);
    this.bloomPass.needsSwap = false;
    const bClear = new THREE.Color(0, 0, 0), bOld = new THREE.Color(), dirX = new THREE.Vector2(1, 0), dirY = new THREE.Vector2(0, 1);
    this.bloomPass.render = (r, _wb, rb) => {
      const bp = this.bloomPass as unknown as {
        threshold: number; strength: number; radius: number; nMips: number; highPassUniforms: Record<string, { value: unknown }>;
        materialHighPassFilter: THREE.ShaderMaterial; renderTargetBright: THREE.WebGLRenderTarget;
        renderTargetsHorizontal: THREE.WebGLRenderTarget[]; renderTargetsVertical: THREE.WebGLRenderTarget[];
        separableBlurMaterials: THREE.ShaderMaterial[]; compositeMaterial: THREE.ShaderMaterial; bloomTintColors: THREE.Vector3[];
        fsQuad: { material: THREE.Material; render: (rr: THREE.WebGLRenderer) => void };
      };
      r.getClearColor(bOld); const oa = r.getClearAlpha(), oac = r.autoClear;
      r.autoClear = false; r.setClearColor(bClear, 0);
      bp.highPassUniforms.tDiffuse.value = rb.texture; bp.highPassUniforms.luminosityThreshold.value = bp.threshold;
      bp.fsQuad.material = bp.materialHighPassFilter; r.setRenderTarget(bp.renderTargetBright); r.clear(); bp.fsQuad.render(r);
      let inp = bp.renderTargetBright;
      for (let i = 0; i < bp.nMips; i++) {
        const bm = bp.separableBlurMaterials[i]; bp.fsQuad.material = bm;
        bm.uniforms.colorTexture.value = inp.texture; bm.uniforms.direction.value = dirX; r.setRenderTarget(bp.renderTargetsHorizontal[i]); r.clear(); bp.fsQuad.render(r);
        bm.uniforms.colorTexture.value = bp.renderTargetsHorizontal[i].texture; bm.uniforms.direction.value = dirY; r.setRenderTarget(bp.renderTargetsVertical[i]); r.clear(); bp.fsQuad.render(r);
        inp = bp.renderTargetsVertical[i];
      }
      bp.fsQuad.material = bp.compositeMaterial;
      bp.compositeMaterial.uniforms.bloomStrength.value = bp.strength; bp.compositeMaterial.uniforms.bloomRadius.value = bp.radius; bp.compositeMaterial.uniforms.bloomTintColors.value = bp.bloomTintColors;
      r.setRenderTarget(bp.renderTargetsHorizontal[0]); r.clear(); bp.fsQuad.render(r);
      r.setClearColor(bOld, oa); r.autoClear = oac;
    };
    this.composer.addPass(this.bloomPass);

    this.gradePass = new ShaderPass(OutputGradeShader);
    this.gradePass.material.toneMapped = true; this.gradePass.needsSwap = false;
    this.gradePass.uniforms.tAO.value = this.gtaoPass ? this.gtaoPass.gtaoMap : this.dummyWhiteTex;
    this.gradePass.uniforms.tBloom.value = this.bloomPass.renderTargetsHorizontal[0].texture;
    this.composer.addPass(this.gradePass);

    this.resize();
    for (const id of ["golden", "noon", "twilight", "night"] as SkyId[]) this.getOrBakeSkyEnv(PRESETS[id]);
  }

  private withHidden(saved: THREE.Object3D[], objs: Array<THREE.Object3D | null>, fn: () => void): void {
    saved.length = 0;
    for (let i = 0; i < objs.length; i++) { const o = objs[i]; if (o?.visible) { saved.push(o); o.visible = false; } }
    fn();
    for (let i = 0; i < saved.length; i++) saved[i].visible = true;
    saved.length = 0;
  }

  public getPerfStats() {
    return {
      calls: this.lastRenderCalls, triangles: this.lastRenderTris, geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures, programs: this.renderer.info.programs?.length || 0,
      quality: QUALITY_TIERS[this.qualIdx]?.name || "?", dpr: this.DPR,
    };
  }

  public projectWorldToScreen(x: number, y: number, z: number, out: { x: number; y: number; visible: boolean }): void {
    this._projV.set(x, y, z).project(this.camera);
    out.visible = this._projV.z >= -1 && this._projV.z <= 1;
    out.x = (this._projV.x * 0.5 + 0.5) * this.W; out.y = (-this._projV.y * 0.5 + 0.5) * this.H;
  }

  private buildWater(res: number): void {
    if (this.water) {
      this.scene.remove(this.water);
      const m = this.water.material as THREE.ShaderMaterial; m.uniforms?.mirrorSampler?.value?.dispose(); m.dispose();
      this.water.geometry.dispose(); this.water = null;
    }
    const vDef = VENUES[this.venues.activeVenue];
    if (res <= 0) {
      this.waterIsPlanar = false;
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          time: { value: 0 }, uBump: { value: 1.25 }, normalSampler: { value: this.textures.waterN },
          sunDirection: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color(1, 1, 1) },
          uShallow: { value: rgb([0.045, 0.50, 0.47]) }, uDeep: { value: rgb([0.008, 0.075, 0.16]) }, uShore: { value: this.textures.shore }, uCoast: { value: vDef.isCoastal ? 1 : 0 },
          uAmbient: { value: new THREE.Color(0.3, 0.3, 0.3) }, uSkyReflect: { value: new THREE.Color(0.25, 0.45, 0.65) },
        },
        vertexShader: FAST_WATER_VS, fragmentShader: FAST_WATER_FS,
      });
      this.water = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), mat);
    } else {
      this.waterIsPlanar = true; this.waterFrame = 0;
      const w = new Water(new THREE.PlaneGeometry(1400, 1400), {
        textureWidth: res, textureHeight: res, waterNormals: this.textures.waterN,
        sunDirection: new THREE.Vector3(0, 1, 0), sunColor: 0xffffff, waterColor: 0x001e0f, distortionScale: 2.2, fog: true,
      });
      Object.assign(w.material.uniforms, { uShallow: { value: rgb([0.045, 0.50, 0.47]) }, uDeep: { value: rgb([0.008, 0.075, 0.16]) }, uShore: { value: this.textures.shore }, uCoast: { value: vDef.isCoastal ? 1 : 0 }, uAmbient: { value: new THREE.Color(0.3, 0.3, 0.3) }, uBump: { value: 1.35 } });
      w.material.fragmentShader = WATER_FS; w.material.needsUpdate = true; w.receiveShadow = true;
      const origMirror = w.onBeforeRender;
      w.onBeforeRender = (r, sc, cam, g, mat, grp) => {
        if ((this.waterFrame++ & 1) === 1) return;
        this.withHidden(this._mirrorSaved, [...this.venues.mirrorHidden, ...this.courtLife.mirrorHidden, this.vfx.group, this.ballMesh, ...this.playerRigs.map((pr) => pr?.root || null)], () => origMirror.call(w, r, sc, cam, g, mat, grp));
      };
      this.water = w;
    }
    this.water.rotation.x = -Math.PI / 2; this.water.position.y = vDef.waterY; this.water.visible = vDef.hasWater;
    this.scene.add(this.water);
    if (this.appliedPreset) this.applyWaterPreset(this.appliedPreset);
  }

  private applyWaterPreset(pr: SkyPreset): void {
    if (!this.water) return;
    const u = (this.water.material as THREE.ShaderMaterial).uniforms;
    u.sunDirection.value.set(...pr.sunDir).normalize(); u.sunColor.value.setRGB(...pr.sunCol);
    u.uAmbient.value.setRGB(pr.sky[0] * 0.9 + pr.zenith[0] * 0.4, pr.sky[1] * 0.9 + pr.zenith[1] * 0.4, pr.sky[2] * 0.9 + pr.zenith[2] * 0.4);
    if (!this.waterIsPlanar && u.uSkyReflect) u.uSkyReflect.value.setRGB(pr.horizon[0] * 0.65 + pr.zenith[0] * 0.35, pr.horizon[1] * 0.65 + pr.zenith[1] * 0.35, pr.horizon[2] * 0.65 + pr.zenith[2] * 0.35);
  }

  private setSkyUniforms(pr: SkyPreset): void {
    this._sunDir.set(...pr.sunDir).normalize();
    (this.skyUniforms.uSunDir.value as THREE.Vector3).copy(this._sunDir);
    (this.skyUniforms.uSunCol.value as THREE.Vector3).set(...pr.sunCol);
    (this.skyUniforms.uZenithCol.value as THREE.Vector3).set(...pr.zenith);
    (this.skyUniforms.uHorizonCol.value as THREE.Vector3).set(...pr.horizon);
    this.skyUniforms.uCloudCover.value = pr.cloud;
    this.skyUniforms.uStars.value = pr.id === "night" ? 1 : pr.id === "twilight" ? 0.35 : 0;
    if (this.cloudSky === pr.id) return;
    this.cloudSky = pr.id;
    this.cloudQuad ??= new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { uSunDir: this.skyUniforms.uSunDir, uCloudCover: this.skyUniforms.uCloudCover }, depthTest: false, depthWrite: false, fragmentShader: CLOUD_FS,
      vertexShader: "varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}",
    }));
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.cloudRT); this.cloudQuad.render(this.renderer); this.renderer.setRenderTarget(prev);
  }

  private getOrBakeSkyEnv(pr: SkyPreset): THREE.WebGLRenderTarget {
    return this.envCache.get(pr.id) ?? (() => {
      this.setSkyUniforms(pr); this.skyUniforms.uTime.value = 0;
      const rt = this.pmrem.fromScene(this.envScene, 0, 0.1, 1000);
      this.envCache.set(pr.id, rt); return rt;
    })();
  }

  public applyPreset(pr: SkyPreset): void {
    const envRT = this.getOrBakeSkyEnv(pr), vDef = VENUES[this.venues.activeVenue];
    this.setSkyUniforms(pr);
    this.sun.position.copy(this.sunTarget.position).addScaledVector(this._sunDir, 55);
    this.sun.color.setRGB(...pr.sunCol); this.sun.intensity = TUNE.sun;
    this.hemi.color.setRGB(...pr.sky); this.hemi.groundColor.setRGB(...pr.ground); this.hemi.intensity = TUNE.hemi;
    this.sceneFog.color.setRGB(pr.horizon[0] * 0.85 + pr.zenith[0] * 0.15, pr.horizon[1] * 0.85 + pr.zenith[1] * 0.15, pr.horizon[2] * 0.85 + pr.zenith[2] * 0.15);
    this.sceneFog.near = pr.fogNear * vDef.fogK; this.sceneFog.far = pr.fogFar * 1.25 * vDef.fogK;

    this.lanternLights.forEach((pl, i) => {
      if (vDef.lightPositions[i]) pl.position.set(...vDef.lightPositions[i]);
      const c = pr.pointCol[i], mx = Math.max(c[0], c[1], c[2], 1e-4);
      pl.color.setRGB(c[0] / mx, c[1] / mx, c[2] / mx);
      pl.intensity = i < pr.pointCount ? mx * TUNE.lantern * vDef.lightIntensityScale : 0;
      pl.distance = pr.pointDist * vDef.lightDistScale;
    });
    this.floodLights.forEach((fl, i) => { if (vDef.floodPositions[i]) fl.position.set(...vDef.floodPositions[i]); fl.intensity = pr.floodIntensity * 35; });
    this.venues.applyPresetGlow(pr);
    this.renderer.toneMappingExposure = pr.exposure * TUNE.exposure * pr.presetExposure;
    this.bloomPass.strength = pr.bloom.strength * TUNE.bloomK;
    this.bloomPass.radius = clamp(0.25 + pr.bloom.spread * 0.2, 0, 1);
    this.bloomPass.threshold = TUNE.bloomThreshold * (0.75 + pr.bloom.threshold * 0.3);
    const gu = this.gradePass.uniforms, smx = Math.max(...pr.sunCol);
    gu.uVignette.value = pr.vignette * 1.1; gu.uFlare.value = pr.flare;
    gu.uSunCol.value.set(pr.sunCol[0] / smx, pr.sunCol[1] / smx, pr.sunCol[2] / smx);
    this.applyWaterPreset(pr);
    this.scene.environment = envRT.texture; this.scene.environmentIntensity = TUNE.env; this.appliedPreset = pr;
  }

  public setQuality(idx: number): void { this.qualIdx = clamp(idx, 0, QUALITY_TIERS.length - 1); this.resize(); }
  public setSplit(on: boolean): void { if (on !== this.splitOn) { this.splitOn = on; this.resize(); } }

  public resize(): void {
    const q = QUALITY_TIERS[this.qualIdx];
    this.DPR = Math.min(q.dprCap, window.devicePixelRatio || 1);
    this.W = Math.max(1, this.canvas.clientWidth); this.H = Math.max(1, this.canvas.clientHeight);
    const viewW = this.splitOn ? Math.max(1, Math.floor(this.W / 2)) : this.W;
    this.renderer.setPixelRatio(this.DPR); this.renderer.setSize(this.W, this.H, false);
    if (this.lastSamples !== q.msaa) {
      this.composer.renderTarget2.samples = q.msaa; this.composer.renderTarget2.dispose();
      this.composer.renderTarget1.samples = 0; this.composer.renderTarget1.dispose(); this.lastSamples = q.msaa;
    }
    this.composer.setPixelRatio(this.DPR); this.composer.setSize(viewW, this.H); this.composer.renderTarget1.setSize(1, 1);
    const halfW = Math.max(2, Math.floor(viewW * this.DPR * 0.5)), halfH = Math.max(2, Math.floor(this.H * this.DPR * 0.5));
    if (this.lastShadowSize !== q.shadow) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; this.lastShadowSize = q.shadow;
    }
    if (this.lastMirror !== q.mirror) { this.buildWater(q.mirror); this.lastMirror = q.mirror; }
    this.courtLife.setCrowdLod(q.mirror > 0 ? "Hi" : "Lo");
    this.bloomPass.enabled = q.bloom; if (q.bloom) this.bloomPass.setSize(halfW, halfH);
    const gu = this.gradePass.uniforms;
    gu.uBloomEnable.value = q.bloom ? 1 : 0; gu.tBloom.value = q.bloom ? this.bloomPass.renderTargetsHorizontal[0].texture : this.dummyBlackTex;
    if (this.gtaoPass) {
      this.gtaoPass.enabled = q.ao; this.gtaoPass.setSize(q.ao ? halfW : 2, q.ao ? halfH : 2);
      gu.uAoStrength.value = q.ao ? 0.80 : 0; gu.tAO.value = q.ao ? this.gtaoPass.gtaoMap : this.dummyWhiteTex;
    } else { gu.uAoStrength.value = 0; gu.tAO.value = this.dummyWhiteTex; }
    this.camera.aspect = viewW / this.H; this.camera.updateProjectionMatrix();
  }

  public ensurePlayerRig(slot: number, avatar: AvatarConfig): CharacterRig {
    const ex = this.playerRigs[slot];
    if (ex && avatarsEqual(this.rigAvatarCache[slot], avatar)) return ex;
    if (ex) {
      ex.root.parent?.remove(ex.root);
      ex.root.traverse((o) => { if ((o as THREE.Mesh).isMesh && o.name.includes("_Merged")) (o as THREE.Mesh).geometry?.dispose(); });
      forEachMaterial(ex.root, (m) => { if (!m.userData?.sharedVertexPbr) m.dispose(); });
    }
    const rig = buildCharacterRig(avatar, this.assets, this.maxAniso, true);
    this.venues.root.add(rig.root); this.playerRigs[slot] = rig; this.rigAvatarCache[slot] = structuredClone(avatar);
    return rig;
  }

  public snapGameplayCam(you: PlayerState): void { Object.assign(this.cam, { ex: you.x * 0.5, ey: 4.9, ez: -9.6, tx: 0, ty: 0.95, tz: NET }); }
  public snapGameplayCam2(p2: PlayerState): void { Object.assign(this.cam2, { ex: -p2.x * 0.5, ey: 4.9, ez: -9.6, tx: 0, ty: 0.95, tz: NET }); }

  public updateCamera2(dt: number, game: GameState, p2: PlayerState, ball: BallState): void {
    this.cam2.shake = Math.max(0, this.cam2.shake - dt * 3.4); this.cam2.zoomPunch = Math.max(0, this.cam2.zoomPunch - dt * 2.4);
    if (game.phase === "title" || game.phase === "matchOver" || game.phase === "trainOver") {
      this.cam2.orbitA += dt * 0.14;
      lerpCam(this.cam2, Math.sin(this.cam2.orbitA) * 14.5, 6.2 + Math.sin(this.cam2.orbitA * 1.5) * 0.8, NET - Math.cos(this.cam2.orbitA) * 21.5, 0, 1.0, NET, clamp(dt * 2, 0, 1));
      return;
    }
    const px = -p2.x, bx = ball.visible ? -ball.x : 0, by = ball.visible ? ball.y : 0, bz = ball.visible ? L - ball.z : NET;
    lerpCam(
      this.cam2,
      clamp(px * 0.45 + bx * 0.12, -4.4, 4.4), 4.8 + (ball.visible ? clamp(by * 0.14, 0, 0.9) : 0),
      -9.6 + (ball.visible ? clamp((bz - NET) * 0.04, -0.5, 0.7) : 0),
      clamp(bx * 0.24 + px * 0.14, -2.8, 2.8), 0.85 + (ball.visible ? clamp(by * 0.14, 0, 1.0) : 0),
      NET + (ball.visible ? clamp((bz - NET) * 0.22, -2.4, 3.0) : 0), clamp(dt * 4.5, 0, 1)
    );
  }

  private placeCamera(c: CameraRig, mirrored: boolean, aspect: number): void {
    this.camera.fov = ((aspect < 1 ? 56 : 45) * DEG - c.zoomPunch * 0.09) / DEG;
    this.camera.aspect = aspect; this.camera.updateProjectionMatrix();
    const shX = (Math.random() - 0.5) * c.shake * 0.24, shY = (Math.random() - 0.5) * c.shake * 0.18;
    if (mirrored) { this.camera.position.set(-(c.ex + shX), c.ey + shY, L - c.ez); this.camera.lookAt(-c.tx, c.ty, L - c.tz); }
    else { this.camera.position.set(c.ex + shX, c.ey + shY, c.ez); this.camera.lookAt(c.tx, c.ty, c.tz); }
    this.camera.updateMatrixWorld(); this.sky.position.copy(this.camera.position);
  }

  private updateLensFlare(aspect: number, now: number): void {
    this._sunP.copy(this.camera.position).addScaledVector(this._sunDir, 100);
    this.camera.getWorldDirection(this._fwd);
    const gu = this.gradePass.uniforms;
    if (this._fwd.dot(this._sunDir) > 0.05) { this._sunP.project(this.camera); gu.uSunUV.value.set(this._sunP.x * 0.5 + 0.5, this._sunP.y * 0.5 + 0.5); gu.uSunVis.value = 1; }
    else { gu.uSunUV.value.set(-2, -2); gu.uSunVis.value = 0; }
    gu.uAspect.value = aspect; gu.uTime.value = now;
  }

  public updateCamera(dt: number, game: GameState, you: PlayerState, ball: BallState, replay: ReplaySystem, trophyCeremony: boolean, spectator?: { active: boolean; mode: SpectatorCamMode; followPlayer: PlayerState }): void {
    this.cam.shake = Math.max(0, this.cam.shake - dt * 3.4); this.cam.zoomPunch = Math.max(0, this.cam.zoomPunch - dt * 2.4);
    const ph = game.phase;
    const inUmp = !!spectator?.active && spectator.mode === "umpire" && !replay.active && !replay.hawkeye.active && ph !== "title" && ph !== "matchOver" && ph !== "trainOver";
    this.courtLife.setUmpireVisible(!inUmp);

    if (replay.hawkeye.active) {
      const he = replay.hawkeye;
      lerpCam(this.cam, he.x + (he.x >= 0 ? 1.85 : -1.85), lerp(2.2, 0.78, clamp(he.timer / 0.55, 0, 1)), he.z - 2.25, he.x, 0.08, he.z, clamp(dt * 7.5, 0, 1));
    } else if (replay.active) {
      const a = 0.65 + replay.playTimer * 0.22;
      lerpCam(this.cam, Math.sin(a) * 9.5, 3.1, NET - Math.cos(a) * 10.5, clamp(ball.x * 0.65, -4, 4), clamp(0.85 + ball.y * 0.3, 0.7, 2.5), clamp(ball.z, 2, 21), clamp(dt * 5, 0, 1));
    } else if (ph === "customizer") {
      this.cam.customizerYaw += dt * 0.22;
      lerpCam(this.cam, you.x + Math.sin(this.cam.customizerYaw) * 3.05, 1.48, you.z + Math.cos(this.cam.customizerYaw) * 3.05, you.x, 1.05, you.z, clamp(dt * 6, 0, 1));
    } else if (trophyCeremony) {
      this.cam.orbitA += dt * 0.32;
      lerpCam(this.cam, Math.sin(this.cam.orbitA) * 3.8, 1.9, NET - 2.6 - Math.cos(this.cam.orbitA) * 3.8, 0, 1.18, NET - 2.6, clamp(dt * 3, 0, 1));
    } else if (ph === "title" || ph === "matchOver" || ph === "trainOver") {
      this.cam.orbitA += dt * 0.14;
      lerpCam(this.cam, Math.sin(this.cam.orbitA) * 14.5, 6.2 + Math.sin(this.cam.orbitA * 1.5) * 0.8, NET - Math.cos(this.cam.orbitA) * 21.5, 0, 1.0, NET, clamp(dt * 2, 0, 1));
    } else if (spectator?.active) {
      const m = spectator.mode, bx = ball.visible ? ball.x : 0, by = ball.visible ? ball.y : 1, bz = ball.visible ? ball.z : NET;
      if (m === "umpire") lerpCam(this.cam, -6.78, 2.55, NET, clamp(bx * 0.5 + 1.2, -3, 6), clamp(0.95 + by * 0.26, 0.85, 2.5), clamp(lerp(NET, bz, 0.78), 1.2, 22.5), clamp(dt * 7.5, 0, 1));
      else if (m === "broadcast") lerpCam(this.cam, clamp(bx * 0.16, -2.6, 2.6), 7.6, -12.6, clamp(bx * 0.22, -2.8, 2.8), 0.9, NET, clamp(dt * 4.2, 0, 1));
      else if (m === "courtside") lerpCam(this.cam, 8.9, 1.62, NET - 2.4, clamp(bx * 0.45, -4.5, 4.5), clamp(0.85 + by * 0.25, 0.8, 2.3), clamp(bz, 1.5, 22.2), clamp(dt * 6.2, 0, 1));
      else if (m === "follow") lerpCam(this.cam, clamp(spectator.followPlayer.x * 0.45, -4.4, 4.4), 5.2, spectator.followPlayer.team === 1 ? L + 10 : -10, clamp(bx * 0.24, -2.8, 2.8), clamp(0.8 + by * 0.12, 0.8, 1.8), NET, clamp(dt * 5, 0, 1));
      else { this.cam.orbitA += dt * 0.2; lerpCam(this.cam, Math.sin(this.cam.orbitA) * 14.2, 6.6 + Math.sin(this.cam.orbitA * 1.4) * 0.7, NET - Math.cos(this.cam.orbitA) * 19.5, 0, 1, NET, clamp(dt * 3.2, 0, 1)); }
    } else {
      const srv = ph === "serveReady" || ph === "toss";
      lerpCam(
        this.cam,
        srv ? you.x * 0.52 : clamp(you.x * 0.36 + (ball.visible ? ball.x * 0.14 : 0), -4.4, 4.4),
        srv ? 4.75 : 5.45 - this.cam.zoomPunch * 0.35, srv ? -9.2 : -10.2 + clamp((you.z + 0.8) * 0.24, -0.4, 2.3),
        ball.visible ? clamp(ball.x * 0.22, -2.5, 2.5) : you.x * 0.2, ball.visible ? clamp(0.75 + ball.y * 0.12, 0.75, 1.75) : 0.95,
        srv ? NET + 0.6 : NET - 0.3, clamp(dt * 4.5, 0, 1)
      );
    }
  }

  private drawPlayerCue(p: PlayerState, ball: BallState, now: number, far: boolean, aimCol: RGB): void {
    if (p.aimTarget && ball.bounceCount === 0 && (far ? p.aimTarget.z > NET : p.aimTarget.z < NET)) {
      this.vfx.drawRing(p.aimTarget.x, 0.024, p.aimTarget.z, 0.34 + Math.sin(now * 14) * 0.05, aimCol, 0.76, 0.74, 0);
    }
    const dz = far ? p.z - ball.z : ball.z - p.z, dx = Math.abs(ball.x - p.x);
    if (dz > -1.1 && dz < 3.6 && dx < 3.5) {
      const sw = Math.abs(dz - 0.26) < 0.42 && dx <= 2.25, dv = dx > 2.25 && dx <= 3.45;
      this.vfx.drawRing(p.x, 0.026, p.z + (far ? -0.25 : 0.25), clamp(0.45 + Math.abs(dz - 0.26) * 0.24, 0.45, 1.25), sw ? RING_SWEET : dv ? RING_DIVE : dz < 1.85 ? RING_NEAR : RING_WHITE, sw ? 0.94 : 0.48, 0.78, sw ? 1 : 0);
    }
  }

  /** Start every missing shader at once: the driver then links them side by side, not one by one as each is first drawn. */
  private precompile(): void {
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.composer.renderTarget2); this.renderer.compile(this.scene, this.camera); this.renderer.setRenderTarget(prev);
  }

  public render(params: {
    now: number; dt: number; preset: SkyPreset; venueId: VenueId; game: GameState; players: PlayerState[]; avatars: AvatarConfig[];
    visibleSlots: boolean[]; ball: BallState; netHit: NetHitState; crowdCheer: number; crowdHop: number; marks: BounceMark[];
    trail: Array<{ x: number; y: number; z: number }>; training: TrainingState; replay: ReplaySystem; trophyCeremony: boolean;
    focusSlot?: PlayerSlot; isSpectator?: boolean;
  }): void {
    const { now, dt, preset, venueId, game, players, avatars, visibleSlots, ball, netHit, crowdCheer, crowdHop, marks, trail, training, replay, trophyCeremony } = params;
    const focusSlot: PlayerSlot = params.focusSlot ?? 0, isSpectator = !!params.isSpectator;

    if (this.venues.activeVenue !== venueId) {
      this.venues.setVenue(venueId);
      const vDef = VENUES[venueId];
      if (this.water) { this.water.visible = vDef.hasWater; this.water.position.y = vDef.waterY; }
      this.appliedPreset = null; this.renderer.shadowMap.needsUpdate = true;
    }
    if (this.appliedPreset !== preset) { this.applyPreset(preset); this.renderer.shadowMap.needsUpdate = true; this.shadersStale = true; }
    if (!game.paused && (this.lastShadowTime < 0 || now - this.lastShadowTime >= 1 / 62)) { this.lastShadowTime = now; this.renderer.shadowMap.needsUpdate = true; }

    this.venues.setTrophyVisible(trophyCeremony); this.venues.setTrainingBasketVisible(game.mode === "training");
    this.setSplit(game.mode === "duo" && game.phase !== "title");
    const viewW = this.splitOn ? Math.max(1, Math.floor(this.W / 2)) : this.W, aspect = viewW / this.H;
    this.placeCamera(this.cam, false, aspect);
    this.skyUniforms.uTime.value = now;
    if (this.water) (this.water.material as THREE.ShaderMaterial).uniforms.time.value = now;

    for (let i = 0; i < players.length; i++) {
      const rig = this.ensurePlayerRig(i, avatars[i]); rig.root.visible = visibleSlots[i];
      if (visibleSlots[i]) poseCharacterRig(rig, players[i], ball, now, dt, players[i].team === 0, i === focusSlot);
    }

    this.ballMesh.visible = ball.visible;
    if (ball.visible) {
      this.ballMesh.position.set(ball.x, ball.y, ball.z); this.ballMesh.rotation.set(ball.rotX, ball.rotY, ball.rotZ);
      this.ballMesh.scale.setScalar(ball.rocket ? 0.115 : 0.095);
      this.ballMat.emissiveIntensity = ball.rocket ? 1.6 : ball.crit ? 0.7 : 0.02;
      this.ballMat.emissive.setRGB(1, ball.rocket ? 0.92 : 1, ball.rocket ? 0.6 : 1);
      this.ballLight.position.copy(this.ballMesh.position); this.ballLight.intensity = ball.rocket ? 2.2 : ball.crit ? 0.8 : 0;
      this.ballLight.color.setRGB(1, ball.rocket ? 0.9 : 0.85, ball.rocket ? 0.55 : 0.4);
    } else this.ballLight.intensity = 0;

    this.venues.animate(now, netHit); this.courtLife.update(now, crowdCheer, crowdHop, ball);

    for (let i = 0; i < this.ringMeshes.length; i++) this.ringMeshes[i].visible = false;
    if (game.mode === "training" && training.drill === "rings") {
      training.rings.forEach((rg, i) => {
        const m = this.ringMeshes[i]; if (!m || !rg.active) return;
        m.visible = true; m.position.set(rg.x, rg.y, rg.z); m.rotation.set(0, Math.sin(now * 1.8 + rg.seed) * 0.18, 0);
        m.scale.setScalar(rg.r * (1 + Math.sin(now * 6 + rg.seed) * 0.06));
        const mat = m.material as THREE.MeshStandardMaterial, rC = rg.gold ? 1 : 0.22, gC = rg.gold ? 0.86 : 0.94, bC = rg.gold ? 0.2 : 0.96;
        mat.color.setRGB(rC, gC, bC); mat.emissive.setRGB(rC, gC, bC); mat.emissiveIntensity = rg.gold ? 3.4 : 2.5;
      });
    }

    const focusP = players[focusSlot] || players[0];
    let smashCue: { x: number; z: number } | null = null;
    if (!isSpectator && ball.visible && ball.live && ball.lastHitter === 1 && ball.y >= 1.95 && ball.z < NET && ball.z > NET - 5.2 && !replay.active) {
      this._smashCue.x = ball.x; this._smashCue.z = ball.z; smashCue = this._smashCue;
    }
    let serveTarget: { x: number; z: number; r: number } | null = null;
    if (game.mode === "training" && training.drill === "serve" && training.serveTarget) {
      this._serveTarget.x = training.serveTarget.x; this._serveTarget.z = training.serveTarget.z; this._serveTarget.r = training.serveTarget.r; serveTarget = this._serveTarget;
    }

    this.vfx.renderVfx(this.camera, this.H, this.DPR, now, ball, marks, trail, focusP, avatars[focusSlot]?.trail || avatars[0].trail, isOverDeck(ball.x, ball.z, VENUES[venueId]), smashCue, serveTarget, () => {
      if (replay.hawkeye.active) {
        const he = replay.hawkeye;
        this.vfx.drawRing(he.x, 0.032, he.z, 0.26 + Math.sin(now * 14) * 0.04, he.isIn ? RING_HE_IN : RING_HE_OUT, 0.96, 0.65, 1);
      }
      if (!isSpectator && !replay.active && ball.visible && ball.live) {
        if (ball.lastHitter === 1 && (game.phase === "rally" || game.phase === "training")) {
          let activeNear = focusP;
          if (focusSlot === 0 && game.config.discipline === "doubles" && visibleSlots[2] && game.mode !== "net" &&
            (ball.x - players[2].x) ** 2 + (ball.z - players[2].z) ** 2 < (ball.x - focusP.x) ** 2 + (ball.z - focusP.z) ** 2) activeNear = players[2];
          this.drawPlayerCue(activeNear, ball, now, false, RING_AIM_P1);
        }
        if (game.mode === "duo" && ball.lastHitter === 0 && game.phase === "rally") this.drawPlayerCue(players[1], ball, now, true, RING_AIM_P2);
      }
      if (game.phase === "toss" && ball.visible) {
        const dtA = Math.abs(game.tossT - TOSS_VY / G);
        if (dtA < 0.16) { const k = 1 - dtA / 0.16; this.vfx.drawRing(ball.x, 0.026, ball.z, 0.25 + k * 0.45, RING_TOSS, k * 0.88, 0.72, 1); }
      }
    });

    if (this.shadersStale) { this.shadersStale = false; this.precompile(); }
    this.renderer.info.autoReset = false; this.renderer.info.reset();
    if (!this.splitOn) { this.updateLensFlare(aspect, now); this.composer.render(); }
    else {
      this.renderer.setScissorTest(true);
      this.updateLensFlare(aspect, now); this.renderer.setViewport(0, 0, viewW, this.H); this.renderer.setScissor(0, 0, viewW, this.H); this.composer.render();
      this.renderer.shadowMap.needsUpdate = false; this.placeCamera(this.cam2, true, aspect); this.updateLensFlare(aspect, now);
      this.renderer.setViewport(viewW, 0, this.W - viewW, this.H); this.renderer.setScissor(viewW, 0, this.W - viewW, this.H); this.composer.render();
      this.renderer.setScissorTest(false); this.renderer.setViewport(0, 0, this.W, this.H);
    }
    this.lastRenderCalls = this.renderer.info.render.calls; this.lastRenderTris = this.renderer.info.render.triangles;
  }
}
