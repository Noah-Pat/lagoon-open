import * as THREE from "three";
import { clamp, NET } from "../core/constants";
import type { BallState, RGB } from "../core/types";
import type { AssetManager } from "./assets";
import { ihash } from "./textures";

export interface Seat { x: number; y: number; z: number; yaw: number; }
export type FanLod = "Hi" | "Lo" | "Far";

const SHIRTS: RGB[] = [[0.90, 0.20, 0.12], [0.95, 0.66, 0.12], [0.10, 0.58, 0.54], [0.10, 0.26, 0.52], [0.90, 0.88, 0.82], [0.86, 0.34, 0.48], [0.95, 0.94, 0.92], [0.46, 0.66, 0.86], [0.24, 0.48, 0.28], [0.42, 0.24, 0.50]];
export const FORMAL_SHIRTS: RGB[] = [[0.06, 0.07, 0.14], [0.10, 0.10, 0.12], [0.90, 0.89, 0.86], [0.22, 0.14, 0.11], [0.08, 0.14, 0.24]];
const SKINS: RGB[] = [[0.72, 0.44, 0.27], [0.45, 0.22, 0.11], [0.85, 0.58, 0.40], [0.26, 0.12, 0.06], [0.60, 0.34, 0.18]];
const HAIRS: RGB[] = [[0.03, 0.022, 0.018], [0.13, 0.06, 0.025], [0.55, 0.36, 0.13], [0.05, 0.035, 0.03], [0.34, 0.11, 0.04], [0.42, 0.40, 0.38]];
const PANTS: RGB[] = [[0.05, 0.09, 0.15], [0.76, 0.71, 0.60], [0.05, 0.05, 0.06], [0.12, 0.23, 0.33], [0.80, 0.80, 0.78]];
const HATS: RGB[] = [[0.86, 0.71, 0.42], [0.94, 0.92, 0.86], [0.92, 0.32, 0.20], [0.12, 0.52, 0.50], [0.08, 0.13, 0.28]];
const VARIANTS: Record<FanLod, string[]> = {
  Hi: ["Classic", "Classic", "Pony", "Bob", "Bob", "Curly", "Cap", "SunHat"], Lo: ["Short", "Short", "Long", "Long", "Hat"], Far: ["Short", "Short", "Long", "Long", "Hat"],
};

const uniforms = { uT: { value: 0 }, uCheer: { value: 0 }, uHop: { value: 0 }, uBall: { value: new THREE.Vector3(0, 0.6, NET) }, uBallLag: { value: new THREE.Vector3(0, 0.6, NET) } };

/** Seated pose animation. UV0 from build_environment.py names the tint region (x) and the moving part (y). */
const POSE = `attribute vec4 iSeed;uniform float uT,uCheer,uHop;uniform vec3 uBall,uBallLag;
void turn(inout vec2 p,inout vec2 n,float a){float c=cos(a),s=sin(a);p=vec2(c*p.x-s*p.y,s*p.x+c*p.y);n=vec2(c*n.x-s*n.y,s*n.x+c*n.y);}
void crowdPose(inout vec3 p,inout vec3 n){float part=3.0-floor(uv.y*4.0),sway=sin(uT*(1.4+iSeed.x)+iSeed.y*40.0),fan=smoothstep(0.18,0.62,uCheer*(0.55+0.9*iSeed.x))*step(0.22,iSeed.z),clap=smoothstep(0.06,0.2,uCheer)*(1.0-fan);
if(part>0.5&&part<1.5){vec3 b=(mix(uBallLag,uBall,iSeed.x)-instanceMatrix[3].xyz)*mat3(instanceMatrix);p-=vec3(0.0,0.69,0.0);
turn(p.yz,n.yz,clamp(-atan(b.y-0.7,length(b.xz))*0.6,-0.4,0.25)+(iSeed.w-0.4)*0.16);turn(p.zx,n.zx,clamp(atan(b.x,b.z),-1.15,1.15)*0.9);p+=vec3(0.0,0.69,0.0);}
if(part>1.5){float s=part>2.5?1.0:-1.0;p-=vec3(s*0.195,0.595,0.0);turn(p.zx,n.zx,-s*clap*(0.22+0.20*sin(uT*17.0+iSeed.y*30.0)));turn(p.yz,n.yz,-fan*(2.05+0.30*sin(uT*8.0+iSeed.y*30.0+s))-clap*0.35);turn(p.xy,n.xy,s*fan*0.30);p+=vec3(s*0.195,0.595,0.0);}
turn(p.xy,n.xy,sway*(0.018+0.05*uCheer)*clamp(p.y*1.6,0.0,1.0));turn(p.yz,n.yz,(iSeed.w-0.5)*0.16*smoothstep(0.0,0.3,p.y));
p.y+=max(0.0,sin(uHop+iSeed.x*2.2))*uCheer*0.16*step(0.35,iSeed.z);}`;

let shared: { mat: THREE.MeshStandardMaterial; depth: THREE.MeshDepthMaterial } | null = null;
const materials = () => (shared ??= (() => {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\nattribute vec3 iSkin,iShirt,iPants,iHair,iHat;${POSE}`)
      .replace("#include <color_vertex>", "#include <color_vertex>\nfloat rg=floor(uv.x*8.0);vColor.rgb*=rg<0.5?iSkin:rg<1.5?iShirt:rg<2.5?iPants:rg<3.5?iHair:rg<4.5?vec3(1.0):iHat;")
      .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nvec3 posed=position;crowdPose(posed,objectNormal);")
      .replace("#include <begin_vertex>", "vec3 transformed=posed;");
  };
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${POSE}`).replace("#include <begin_vertex>", "vec3 transformed=position,unused=vec3(0.0);crowdPose(transformed,unused);");
  };
  return { mat, depth };
})());

const _d = new THREE.Object3D();
/** One instanced mesh per hairstyle for a block of seats. Keep blocks compact so whole stands can be culled. */
export function buildFans(assets: AssetManager, seats: Seat[], lod: FanLod, salt: number, opts: { shirts?: RGB[]; shadows?: boolean } = {}): THREE.InstancedMesh[] {
  const groups = new Map<string, number[]>(), names = VARIANTS[lod], shirts = opts.shirts ?? SHIRTS;
  seats.forEach((_, i) => { const n = names[Math.floor(ihash(i + salt, 57) * names.length)]; groups.set(n, [...(groups.get(n) ?? []), i]); });
  return [...groups].map(([name, idx]) => {
    const src = (assets.models.env.crowd.getObjectByName(`Fan_${lod}_${name}`) as THREE.Mesh).geometry, geo = new THREE.BufferGeometry();
    geo.setIndex(src.index); for (const k of ["position", "normal", "color", "uv"]) geo.setAttribute(k, src.attributes[k]);
    const tint = (attr: string, pal: RGB[], h: number) => geo.setAttribute(attr, new THREE.InstancedBufferAttribute(new Float32Array(idx.flatMap((i) => {
      const k = 0.86 + 0.24 * ihash(i + salt, h + 1); return pal[Math.floor(ihash(i + salt, h) * pal.length)].map((v) => v * k);
    })), 3));
    tint("iSkin", SKINS, 21); tint("iShirt", shirts, 9); tint("iPants", PANTS, 41); tint("iHair", HAIRS, 33); tint("iHat", HATS, 71);
    geo.setAttribute("iSeed", new THREE.InstancedBufferAttribute(new Float32Array(idx.flatMap((i) => [13, 83, 61, 29].map((h) => ihash(i + salt, h)))), 4));
    const im = new THREE.InstancedMesh(geo, materials().mat, idx.length);
    idx.forEach((i, j) => {
      const s = seats[i], k = 0.94 + ihash(i + salt, 5) * 0.13;
      _d.position.set(s.x, s.y, s.z); _d.rotation.set(0, s.yaw + (ihash(i + salt, 7) - 0.5) * 0.24, 0); _d.scale.set(k * (0.96 + ihash(i + salt, 11) * 0.12), k, k); _d.updateMatrix();
      im.setMatrixAt(j, _d.matrix);
    });
    im.receiveShadow = true; im.castShadow = !!opts.shadows; im.customDepthMaterial = materials().depth; im.matrixAutoUpdate = false;
    im.computeBoundingSphere(); im.boundingSphere!.radius += 0.6;
    return im;
  });
}

let last = -1;
export function animateCrowd(t: number, cheer: number, hop: number, ball: BallState): void {
  const dt = last < 0 ? 0.016 : clamp(t - last, 0, 0.1); last = t;
  uniforms.uT.value = t % 1000; uniforms.uCheer.value = cheer; uniforms.uHop.value = hop % (Math.PI * 200);
  const x = ball.visible ? ball.x : 0, y = ball.visible ? ball.y : 0.6, z = ball.visible ? ball.z : NET;
  for (const [u, rate] of [[uniforms.uBall, 11], [uniforms.uBallLag, 3.4]] as const) { const k = 1 - Math.exp(-dt * rate), v = u.value; v.set(v.x + (x - v.x) * k, v.y + (y - v.y) * k, v.z + (z - v.z) * k); }
}
