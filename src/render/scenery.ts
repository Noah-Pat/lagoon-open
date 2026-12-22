import * as THREE from "three";
import { TAU } from "../core/constants";
import type { SkyPreset } from "../core/types";
import type { AssetManager } from "./assets";
import { freezeStaticMatrices } from "./meshOptimize";
import type { TextureBundle } from "./textures";

/** [x, y, z, scale, seed 0..1] repeated, as baked into the island node extras by build_environment.py. */
export type Placement = [number, number, number, number, number];
const placements = (flat: unknown): Placement[] => {
  const a = (flat as number[] | undefined) ?? [];
  return Array.from({ length: Math.floor(a.length / 5) }, (_, i) => a.slice(i * 5, i * 5 + 5) as Placement);
};

export const windUniforms = { uWind: { value: 0 }, uSunBack: { value: new THREE.Vector3() }, uSunTint: { value: new THREE.Color() } };

/** Leaf cards from the painted atlas: always lit from outside the clump, swaying, and glowing a little against the sun. */
export function mkFoliageMaterial(textures: TextureBundle): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ map: textures.foliage, vertexColors: true, roughness: 0.82, side: THREE.DoubleSide, alphaTest: 0.42 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, windUniforms);
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nuniform float uWind;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
float gust=sin(uWind*1.35+instanceMatrix[3].x*0.31+instanceMatrix[3].z*0.23)+0.4*sin(uWind*3.1+position.x*2.1+position.z*1.7+instanceMatrix[3].x);
transformed.xz+=vec2(0.0042,0.0028)*gust*min(position.y*position.y,40.0);
#endif`);
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform vec3 uSunBack,uSunTint;")
      // u = -1 marks bark. MSAA extrapolates card edges past their atlas cell, so a pixel next to a cell border is dropped.
      .replace("#include <map_fragment>", `vec4 leaf=texture2D(map,max(vMapUv,vec2(0.0)));vec2 fw=max(fwidth(vMapUv),vec2(1e-6)),lt=fw*1024.0;
float rim=min(min(abs(vMapUv.x-0.5)/fw.x,abs(vMapUv.y-0.5)/fw.y),vMapUv.y>0.5?abs(vMapUv.x-0.75)/fw.x:9.0);
if(vMapUv.x>-0.5){diffuseColor.rgb*=leaf.rgb;diffuseColor.a*=leaf.a*step(1.0,rim)*(1.0+0.28*max(0.0,log2(max(max(lt.x,lt.y),1.0))));}`)
      .replace("#include <normal_fragment_begin>", "float faceDirection=1.0;vec3 normal=normalize(vNormal);vec3 nonPerturbedNormal=normal;")
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
if(vMapUv.x>-0.5)reflectedLight.directDiffuse+=diffuseColor.rgb*vec3(1.0,1.0,0.55)*uSunTint*(0.10+0.55*pow(max(dot(normalize(-vViewPosition),normalize((viewMatrix*vec4(uSunBack,0.0)).xyz)),0.0),4.0));`);
  };
  return mat;
}

const _d = new THREE.Object3D();
export function scatter(geo: THREE.BufferGeometry, mat: THREE.Material, spots: Placement[], tint = 0.16, lean = 0.12, yaw?: number): THREE.InstancedMesh {
  const im = new THREE.InstancedMesh(geo, mat, spots.length), c = new THREE.Color();
  spots.forEach(([x, y, z, s, r], i) => {
    const q = (r * 7.31) % 1;
    _d.position.set(x, y, z); _d.scale.set(s * (0.92 + q * 0.16), s * (0.88 + r * 0.24), s * (1.08 - q * 0.16));
    _d.rotation.set((q - 0.5) * lean, yaw ?? r * TAU, (r - 0.5) * lean); _d.updateMatrix(); im.setMatrixAt(i, _d.matrix);
    im.setColorAt(i, c.setRGB(1 + (q - 0.5) * tint * 2.4, 1 + (r - 0.5) * tint, 1 - q * tint));
  });
  im.computeBoundingSphere(); freezeStaticMatrices(im);
  return im;
}

export const floraGeo = (assets: AssetManager, name: string) => (assets.models.env.flora.getObjectByName(name) as THREE.Mesh).geometry;

const BALLOONS = [[-46, 31, 142, 5.5, 0xd8301c], [30, 30, 160, 6, 0x0f8a92], [88, 30, 112, 5.5, 0xf07a12], [-84, 40, 120, 6.5, 0x6a3aa8], [-110, 36, 10, 6, 0x1f6fc8]] as const;
const POD = 3, LEAP = 1.7, REST = 7.5;

/** Things that move on their own out on the lagoon: a dolphin pod, balloons and the lighthouse beam. */
class LagoonLife {
  public group = new THREE.Group();
  private dolphins: THREE.InstancedMesh; private rings: THREE.InstancedMesh; private balloons: THREE.InstancedMesh; private beam = new THREE.Group();
  private skin = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.28 });
  private cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, emissive: 0xff8a3c, emissiveIntensity: 0, side: THREE.DoubleSide });
  private beamMat = new THREE.ShaderMaterial({
    uniforms: { uK: { value: 0 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: "varying float vT,vE;void main(){vT=uv.y;vec3 n=normalize(normalMatrix*normal);vec4 mv=modelViewMatrix*vec4(position,1.0);vE=abs(dot(n,normalize(mv.xyz)));gl_Position=projectionMatrix*mv;}",
    fragmentShader: "uniform float uK;varying float vT,vE;void main(){gl_FragColor=vec4(vec3(1.0,0.86,0.58)*uK*pow(clamp(vT,0.0,1.0),2.2)*pow(clamp(vE,0.0,1.0),1.6),1.0);}",
  });

  constructor(assets: AssetManager, lamp: THREE.Vector3) {
    const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number) => { const m = new THREE.InstancedMesh(geo, mat, n); m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); return m; };
    this.dolphins = inst(floraGeo(assets, "Dolphin"), this.skin, POD);
    const ring = new THREE.RingGeometry(0.25, 1, 32, 3).rotateX(-Math.PI / 2), band = [0, 0.35, 1, 0];
    ring.setAttribute("color", new THREE.BufferAttribute(new Float32Array(Array.from({ length: ring.attributes.position.count }, (_, i) => [1, 1, 1, band[Math.floor(i / 33)] * (0.55 + 0.45 * Math.sin(i * 2.7))]).flat()), 4));
    this.rings = inst(ring, new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false, roughness: 0.6 }), POD * 2);
    this.balloons = inst(floraGeo(assets, "Balloon"), this.cloth, BALLOONS.length);
    BALLOONS.forEach((b, i) => this.balloons.setColorAt(i, new THREE.Color(b[4])));
    const cone = new THREE.CylinderGeometry(0.25, 7.5, 85, 28, 1, true).translate(0, -42.5, 0).rotateX(-Math.PI / 2 - 0.02);
    for (const ry of [0, Math.PI]) { const m = new THREE.Mesh(cone, this.beamMat); m.rotation.y = ry; this.beam.add(m); }
    this.beam.position.copy(lamp); this.beam.visible = false; this.group.add(this.beam);
  }

  public applyPreset(pr: SkyPreset): void {
    this.cloth.emissiveIntensity = Math.max(0, pr.lanternGlow - 0.4) * 0.14;
    this.beam.visible = pr.floodGlow > 0.5; this.beamMat.uniforms.uK.value = pr.id === "night" ? 0.20 : 0.13;
  }

  public update(t: number): void {
    this.beam.rotation.y = t * 0.42;
    BALLOONS.forEach(([x, y, z, s], i) => {
      _d.position.set(x + Math.sin(t * 0.013 + i * 2) * 16, y + Math.sin(t * 0.21 + i) * 1.1, z + Math.cos(t * 0.011 + i) * 9); _d.rotation.set(0, t * 0.02 + i, Math.sin(t * 0.3 + i) * 0.03); _d.scale.setScalar(s); _d.updateMatrix(); this.balloons.setMatrixAt(i, _d.matrix);
    });
    for (let i = 0; i < POD; i++) {
      const local = t - i * 0.42, turn = Math.floor(local / (LEAP + REST)), u = (local - turn * (LEAP + REST)) / LEAP, yaw = turn * 2.4 + 0.9, reach = 6.4;
      const cx = Math.sin(turn * 1.7) * 17 + Math.cos(yaw) * i * 1.9, cz = 55 + Math.cos(turn * 2.3) * 9 + Math.sin(yaw) * i * 1.4, along = (u - 0.5) * reach, live = u < 1;
      _d.position.set(cx + Math.sin(yaw) * along, -2.5 + Math.sin(Math.PI * Math.min(u, 1)) * 3.1, cz + Math.cos(yaw) * along);
      _d.rotation.set(-Math.atan2(Math.PI * 3.1 * Math.cos(Math.PI * Math.min(u, 1)), reach), yaw, Math.sin(turn * 5 + i) * 0.25); _d.scale.setScalar(live ? 1.15 + i * 0.08 : 0); _d.updateMatrix(); this.dolphins.setMatrixAt(i, _d.matrix);
      // Rings where it breaks the surface (about 0.1 and 0.9 through the leap).
      for (const [k, at] of [[0, 0.1], [1, 0.9]]) {
        const age = (u - at) * LEAP, r = age > 0 && age < 1.6 ? 0.4 + age * 1.5 : 0, o = (at - 0.5) * reach;
        _d.position.set(cx + Math.sin(yaw) * o, -1.44, cz + Math.cos(yaw) * o); _d.rotation.set(0, 0, 0); _d.scale.set(r, 1, r * (1 - Math.min(1, age * 0.1))); _d.updateMatrix(); this.rings.setMatrixAt(i * 2 + k, _d.matrix);
      }
    }
    for (const m of [this.dolphins, this.rings, this.balloons]) m.instanceMatrix.needsUpdate = true;
  }
}

export interface Scenery { group: THREE.Group; glow: THREE.MeshStandardMaterial; life: LagoonLife; }

/** Islands, jungle, palms and the stilt village around the three coastal courts. */
export function buildScenery(assets: AssetManager, textures: TextureBundle, lamp: THREE.Vector3): Scenery {
  const group = new THREE.Group(), canopy: Placement[] = [], palms: Placement[] = [];
  const ground = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94 });
  // Fine rock and turf grain that the coarse terrain mesh cannot carry.
  ground.onBeforeCompile = (s) => {
    s.uniforms.uGrain = { value: textures.waterN };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vWp;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp=position;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform sampler2D uGrain;varying vec3 vWp;")
      .replace("#include <color_fragment>", `#include <color_fragment>
vec3 g1=texture2D(uGrain,vWp.xz*0.11).rgb+texture2D(uGrain,vec2(vWp.x+vWp.z,vWp.y*1.7)*0.13).rgb-1.0;
diffuseColor.rgb*=clamp(1.0+(g1.x+g1.y)*0.55,0.6,1.5);`);
  };
  const timber = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 });
  const glow = new THREE.MeshStandardMaterial({ color: 0x3a2c1c, roughness: 0.35, emissive: 0xffb45a, emissiveIntensity: 0 });
  for (const node of [...assets.models.env.islands.children]) {
    const m = new THREE.Mesh((node as THREE.Mesh).geometry, node.name === "VillageGlow" ? glow : node.name === "Village" ? timber : ground);
    freezeStaticMatrices(m); group.add(m);
    canopy.push(...placements(node.userData.canopy)); palms.push(...placements(node.userData.palms));
  }
  const leaves = mkFoliageMaterial(textures);
  // Split by side of the net so the half behind the camera is culled.
  for (const ahead of [true, false]) {
    const near = (p: Placement) => (p[2] > 20) === ahead;
    group.add(scatter(floraGeo(assets, "Canopy"), leaves, canopy.filter(near), 0.22, 0.3));
    ["Palm_A", "Palm_B", "Palm_C"].forEach((n, k) => group.add(scatter(floraGeo(assets, n), leaves, palms.filter((p, i) => near(p) && i % 3 === k))));
  }
  const life = new LagoonLife(assets, lamp); group.add(life.group);
  return { group, glow, life };
}
