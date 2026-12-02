import * as THREE from "three";
import { CITY_Y, L, lerp, NET, TAU } from "../core/constants";
import type { GameState, RGB, SkyPreset } from "../core/types";
import { pointLabel } from "../game/rules";
import { buildPrim, MeshBuilder, WHITE } from "./geometry";
import { freezeStaticMatrices } from "./meshOptimize";
import {
  canvasTex,
  CITY_BOUNDS,
  CLASSIC_BOUNDS,
  ihash,
  mkCrestTex,
  mkGlassTex,
  mkPaverTex,
  mkWindowTex,
  type TextureBundle,
} from "./textures";

const vcMat = (rough = 0.75, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: 0, ...extra });

function buildFloorGeo(x0: number, x1: number, z0: number, z1: number, y = 0.015): THREE.BufferGeometry {
  const b = new MeshBuilder();
  const v0 = b.vert(x0, y, z0, 0, 1, 0, 0, 0, WHITE);
  const v1 = b.vert(x1, y, z0, 0, 1, 0, 1, 0, WHITE);
  const v2 = b.vert(x1, y, z1, 0, 1, 0, 1, 1, WHITE);
  const v3 = b.vert(x0, y, z1, 0, 1, 0, 0, 1, WHITE);
  b.quad(v0, v3, v2, v1);
  return b.build();
}

function addQuad(
  b: MeshBuilder,
  p0: RGB,
  p1: RGB,
  p2: RGB,
  p3: RGB,
  n: RGB,
  col: RGB,
  uv: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]]
): void {
  const v0 = b.vert(p0[0], p0[1], p0[2], n[0], n[1], n[2], uv[0][0], uv[0][1], col);
  const v1 = b.vert(p1[0], p1[1], p1[2], n[0], n[1], n[2], uv[1][0], uv[1][1], col);
  const v2 = b.vert(p2[0], p2[1], p2[2], n[0], n[1], n[2], uv[2][0], uv[2][1], col);
  const v3 = b.vert(p3[0], p3[1], p3[2], n[0], n[1], n[2], uv[3][0], uv[3][1], col);
  b.quad(v0, v1, v2, v3);
}

function addBeam(
  b: MeshBuilder,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  r: number,
  col: RGB
): void {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  const d0 = dx / len, d1 = dy / len, d2 = dz / len;
  const up0 = Math.abs(d1) < 0.9 ? 0 : 1;
  const up1 = Math.abs(d1) < 0.9 ? 1 : 0;
  let u0 = d1 * 0 - d2 * up1;
  let u1 = d2 * up0 - d0 * 0;
  let u2 = d0 * up1 - d1 * up0;
  const ul = Math.sqrt(u0 * u0 + u1 * u1 + u2 * u2) || 1;
  u0 /= ul; u1 /= ul; u2 /= ul;
  const v0 = u1 * d2 - u2 * d1;
  const v1 = u2 * d0 - u0 * d2;
  const v2 = u0 * d1 - u1 * d0;
  const cs0 = [1, -1, -1, 1];
  const cs1 = [1, 1, -1, -1];
  for (let k = 0; k < 4; k++) {
    const kn = (k + 1) & 3;
    const o0x = (u0 * cs0[k] + v0 * cs1[k]) * r;
    const o0y = (u1 * cs0[k] + v1 * cs1[k]) * r;
    const o0z = (u2 * cs0[k] + v2 * cs1[k]) * r;
    const o1x = (u0 * cs0[kn] + v0 * cs1[kn]) * r;
    const o1y = (u1 * cs0[kn] + v1 * cs1[kn]) * r;
    const o1z = (u2 * cs0[kn] + v2 * cs1[kn]) * r;
    const nx = o0x + o1x, ny = o0y + o1y, nz = o0z + o1z;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const nn: RGB = [nx / nl, ny / nl, nz / nl];
    const A: RGB = [ax + o0x, ay + o0y, az + o0z];
    const B: RGB = [ax + o1x, ay + o1y, az + o1z];
    const C: RGB = [bx + o1x, by + o1y, bz + o1z];
    const D: RGB = [bx + o0x, by + o0y, bz + o0z];
    const e1x = B[0] - A[0], e1y = B[1] - A[1], e1z = B[2] - A[2];
    const e2x = C[0] - A[0], e2y = C[1] - A[1], e2z = C[2] - A[2];
    const crx = e1y * e2z - e1z * e2y;
    const cry = e1z * e2x - e1x * e2z;
    const crz = e1x * e2y - e1y * e2x;
    if (crx * nn[0] + cry * nn[1] + crz * nn[2] >= 0) addQuad(b, A, B, C, D, nn, col);
    else addQuad(b, D, C, B, A, nn, col);
  }
}

// =========================================================================
// SHARED TINY BASE GEOMETRIES FOR INSTANCED FANS, TREES, PLANTERS & CARS
// =========================================================================
let sharedInstGeos: {
  unitBox: THREE.BufferGeometry;
  lowSphere: THREE.BufferGeometry;
  hatCyl: THREE.BufferGeometry;
  trunkCyl: THREE.BufferGeometry;
  coneCyl: THREE.BufferGeometry;
} | null = null;

function getSharedInstGeos() {
  if (sharedInstGeos) return sharedInstGeos;
  sharedInstGeos = {
    unitBox: buildPrim((b) => b.addBox(0, 0, 0, 0.5, 0.5, 0.5, WHITE)),
    lowSphere: buildPrim((b) => b.addSphere(0, 0, 0, 1, 1, 1, 6, 4, WHITE)),
    hatCyl: buildPrim((b) => b.addCyl(0, 0, 0, 0.15, 0.1, 0, 0.07, 7, WHITE)),
    trunkCyl: buildPrim((b) => b.addCyl(0, 0, 0, 0.32, 0.22, 0, 5.5, 6, WHITE, false)),
    coneCyl: buildPrim((b) => b.addCyl(0, 0, 0, 1, 0.05, 0, 1, 5, WHITE, false)),
  };
  return sharedInstGeos;
}

class InstanceBatch {
  // Flat packed [px, py, pz, sx, sy, sz, r, g, b] — zero per-instance object allocations!
  public data: number[] = [];
  public count = 0;

  public push(px: number, py: number, pz: number, sx: number, sy: number, sz: number, col: RGB): void {
    this.data.push(px, py, pz, sx, sy, sz, col[0], col[1], col[2]);
    this.count++;
  }

  public build(
    geo: THREE.BufferGeometry,
    roughness: number,
    receiveShadow: boolean,
    castShadow = false
  ): THREE.InstancedMesh {
    const mat = new THREE.MeshStandardMaterial({ roughness, metalness: 0 });
    const im = new THREE.InstancedMesh(geo, mat, Math.max(1, this.count));
    im.count = this.count;
    im.castShadow = castShadow;
    im.receiveShadow = receiveShadow;
    const matArr = im.instanceMatrix.array as Float32Array;
    const colArr = new Float32Array(Math.max(1, this.count) * 3);
    const d = this.data;
    for (let i = 0; i < this.count; i++) {
      const o = i * 9;
      const m = i * 16;
      // Direct column-major TRS (identity rotation) matrix write — 10x faster than Object3D.updateMatrix()!
      matArr[m] = d[o + 3]; matArr[m + 1] = 0; matArr[m + 2] = 0; matArr[m + 3] = 0;
      matArr[m + 4] = 0; matArr[m + 5] = d[o + 4]; matArr[m + 6] = 0; matArr[m + 7] = 0;
      matArr[m + 8] = 0; matArr[m + 9] = 0; matArr[m + 10] = d[o + 5]; matArr[m + 11] = 0;
      matArr[m + 12] = d[o]; matArr[m + 13] = d[o + 1]; matArr[m + 14] = d[o + 2]; matArr[m + 15] = 1;
      const c = i * 3;
      colArr[c] = d[o + 6]; colArr[c + 1] = d[o + 7]; colArr[c + 2] = d[o + 8];
    }
    im.instanceMatrix.needsUpdate = true;
    im.instanceColor = new THREE.InstancedBufferAttribute(colArr, 3);
    im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    freezeStaticMatrices(im);
    return im;
  }
}

const FAN_SHIRTS: RGB[] = [
  [0.92, 0.92, 0.88], [0.18, 0.28, 0.52], [0.72, 0.18, 0.16], [0.95, 0.78, 0.28],
  [0.26, 0.52, 0.38], [0.52, 0.54, 0.6], [0.86, 0.52, 0.64], [0.12, 0.12, 0.14],
  [0.58, 0.74, 0.9], [0.95, 0.95, 0.95], [0.44, 0.24, 0.5],
];
const FAN_SKINS: RGB[] = [
  [0.76, 0.50, 0.32], [0.55, 0.30, 0.16], [0.88, 0.64, 0.46], [0.36, 0.18, 0.09], [0.68, 0.42, 0.24],
];
const FAN_HATS: RGB[] = [[0.95, 0.94, 0.88], [0.86, 0.74, 0.48], [0.14, 0.2, 0.36]];
const TREE_BARK: RGB = [0.24, 0.17, 0.11];

function pushFan(
  bodies: InstanceBatch,
  heads: InstanceBatch,
  hats: InstanceBatch,
  x: number,
  y: number,
  z: number,
  facesX: boolean,
  i: number,
  shirts = FAN_SHIRTS
): void {
  const sh = shirts[Math.floor(ihash(i, 3) * shirts.length)];
  const sk = FAN_SKINS[Math.floor(ihash(i, 5) * FAN_SKINS.length)];
  const lean = (ihash(i, 9) - 0.5) * 0.06;
  if (facesX) bodies.push(x, y + 0.27, z, 0.22, 0.48, 0.34, sh);
  else bodies.push(x, y + 0.27, z, 0.34, 0.48, 0.22, sh);
  heads.push(x + (facesX ? lean : 0), y + 0.64, z + (facesX ? 0 : lean), 0.1, 0.115, 0.1, sk);
  if (ihash(i, 11) < 0.22) {
    hats.push(x, y + 0.72, z, 1, 1, 1, FAN_HATS[Math.floor(ihash(i, 13) * FAN_HATS.length)]);
  }
}

function pushTree(
  trunks: InstanceBatch,
  crowns: InstanceBatch,
  x: number,
  z: number,
  s: number,
  i: number,
  leaf: RGB[],
  y0 = 0
): void {
  trunks.push(x, y0, z, s, s, s, TREE_BARK);
  const n = 3 + Math.floor(ihash(i, 2) * 2);
  for (let k = 0; k < n; k++) {
    const a = ihash(i, k + 4) * TAU;
    const rr = (0.6 + ihash(i, k + 9)) * s;
    const c = leaf[Math.floor(ihash(i, k + 15) * leaf.length)];
    crowns.push(
      x + Math.cos(a) * rr * 1.2,
      y0 + (6.2 + ihash(i, k + 21) * 2.4) * s,
      z + Math.sin(a) * rr * 1.2,
      2.3 * s,
      2.0 * s,
      2.3 * s,
      c
    );
  }
}

interface FigurePalette {
  shirt: RGB;
  sleeve?: RGB;
  legs: RGB;
  skin: RGB;
  shoes?: RGB;
  cap?: RGB;
}

function addFigure(
  b: MeshBuilder,
  x: number,
  y0: number,
  z: number,
  face: "+x" | "-x" | "+z" | "-z",
  pose: "stand" | "crouch" | "sit",
  c: FigurePalette
): void {
  const fx = face === "+x" ? 1 : face === "-x" ? -1 : 0;
  const fz = face === "+z" ? 1 : face === "-z" ? -1 : 0;
  const ax = fz !== 0 ? 1 : 0;
  const az = fx !== 0 ? 1 : 0;
  const P = (a: number, h: number, f: number): RGB => [x + ax * a + fx * f, y0 + h, z + az * a + fz * f];
  const box = (a: number, h: number, f: number, ha: number, hh: number, hf: number, col: RGB) => {
    const [px, py, pz] = P(a, h, f);
    b.addBox(px, py, pz, ax ? ha : hf, hh, az ? ha : hf, col);
  };
  if (pose === "stand") {
    for (const s of [-1, 1]) {
      box(s * 0.09, 0.42, 0, 0.065, 0.42, 0.075, c.legs);
      box(s * 0.09, 0.04, 0.05, 0.06, 0.04, 0.12, c.shoes || [0.95, 0.95, 0.95]);
    }
    box(0, 1.12, 0, 0.17, 0.28, 0.1, c.shirt);
    for (const s of [-1, 1]) box(s * 0.215, 1.1, 0, 0.045, 0.27, 0.05, c.sleeve || c.shirt);
    const [hx, hy, hz] = P(0, 1.53, 0);
    b.addSphere(hx, hy, hz, 0.1, 0.115, 0.1, 8, 6, c.skin);
    if (c.cap) {
      b.addCyl(hx, hy, hz, 0.105, 0.1, 0.02, 0.1, 8, c.cap);
      box(0, 1.6, 0.1, 0.08, 0.012, 0.07, c.cap);
    }
  } else if (pose === "crouch") {
    for (const s of [-1, 1]) {
      box(s * 0.1, 0.24, 0.05, 0.065, 0.24, 0.08, c.legs);
      box(s * 0.1, 0.45, 0.14, 0.065, 0.06, 0.13, c.legs);
    }
    box(0, 0.78, 0.02, 0.17, 0.26, 0.11, c.shirt);
    for (const s of [-1, 1]) box(s * 0.2, 0.6, 0.17, 0.045, 0.2, 0.05, c.sleeve || c.shirt);
    const [hx, hy, hz] = P(0, 1.17, 0.05);
    b.addSphere(hx, hy, hz, 0.1, 0.115, 0.1, 8, 6, c.skin);
    if (c.cap) {
      b.addCyl(hx, hy, hz, 0.105, 0.1, 0.02, 0.1, 8, c.cap);
      box(0, 1.24, 0.15, 0.08, 0.012, 0.07, c.cap);
    }
  } else {
    for (const s of [-1, 1]) {
      box(s * 0.09, 0.06, 0.2, 0.065, 0.06, 0.2, c.legs);
      box(s * 0.09, -0.22, 0.38, 0.06, 0.24, 0.06, c.legs);
    }
    box(0, 0.38, 0, 0.17, 0.26, 0.1, c.shirt);
    for (const s of [-1, 1]) box(s * 0.215, 0.3, 0.1, 0.045, 0.2, 0.05, c.sleeve || c.shirt);
    const [hx, hy, hz] = P(0, 0.78, 0);
    b.addSphere(hx, hy, hz, 0.1, 0.115, 0.1, 8, 6, c.skin);
    if (c.cap) b.addCyl(hx, hy, hz, 0.105, 0.1, 0.02, 0.1, 8, c.cap);
  }
}

function addUmpireChair(b: MeshBuilder, ux: number, uz: number, frame: RGB, seat: RGB, canopy: RGB | null): void {
  for (const dx of [-0.26, 0.26]) {
    for (const dz of [-0.24, 0.24]) b.addCyl(ux + dx, 0, uz + dz, 0.03, 0.025, 0, 1.65, 8, frame);
  }
  b.addBox(ux, 1.66, uz, 0.30, 0.035, 0.28, seat);
  b.addBox(ux - 0.26, 1.98, uz, 0.035, 0.32, 0.26, seat);
  for (const y of [0.5, 0.95, 1.38]) b.addBox(ux, y, uz + 0.26, 0.28, 0.025, 0.05, frame);
  b.addCyl(ux - 0.22, 0, uz - 0.22, 0.02, 0.02, 1.66, 2.55, 6, frame);
  b.addCyl(ux - 0.22, 0, uz + 0.22, 0.02, 0.02, 1.66, 2.55, 6, frame);
  if (canopy) b.addBox(ux, 2.58, uz, 0.48, 0.03, 0.42, canopy);
}

function addBench(b: MeshBuilder, bx: number, bz: number, seat: RGB, leg: RGB): void {
  b.addBox(bx, 0.45, bz, 0.22, 0.035, 0.95, seat);
  b.addBox(bx + Math.sign(bx) * 0.18, 0.78, bz, 0.03, 0.12, 0.95, seat);
  b.addBox(bx, 0.22, bz - 0.75, 0.18, 0.22, 0.04, leg);
  b.addBox(bx, 0.22, bz + 0.75, 0.18, 0.22, 0.04, leg);
}

function addBuilding(
  b: MeshBuilder,
  cx: number,
  cz: number,
  hw: number,
  hd: number,
  h: number,
  col: RGB,
  seed: number,
  y0 = 0
): void {
  const uo = Math.floor(ihash(seed, 1) * 8) / 8;
  const vo = Math.floor(ihash(seed, 2) * 8) / 8;
  const corners: Array<[number, number]> = [
    [cx - hw, cz - hd],
    [cx + hw, cz - hd],
    [cx + hw, cz + hd],
    [cx - hw, cz + hd],
  ];
  for (let k = 0; k < 4; k++) {
    const [ax, az] = corners[k];
    const [bx, bz] = corners[(k + 1) & 3];
    const len = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az)) || 1;
    const nx = (bz - az) / len;
    const nz = -(bx - ax) / len;
    const u1 = uo + len / 24;
    const v1 = vo + h / 28;
    addQuad(b, [bx, y0, bz], [ax, y0, az], [ax, y0 + h, az], [bx, y0 + h, bz], [nx, 0, nz], col, [
      [uo, vo],
      [u1, vo],
      [u1, v1],
      [uo, v1],
    ]);
  }
  const rc: RGB = [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55];
  const ru: Array<[number, number]> = [[0.002, 0.002], [0.002, 0.002], [0.002, 0.002], [0.002, 0.002]];
  addQuad(
    b,
    [cx - hw, y0 + h, cz - hd],
    [cx - hw, y0 + h, cz + hd],
    [cx + hw, y0 + h, cz + hd],
    [cx + hw, y0 + h, cz - hd],
    [0, 1, 0],
    rc,
    ru
  );
}

function addPlanter(
  b: MeshBuilder,
  cones: InstanceBatch,
  bushes: InstanceBatch,
  spikes: InstanceBatch,
  cx: number,
  cz: number,
  hx: number,
  hz: number,
  seed: number
): void {
  const stone: RGB = [0.46, 0.46, 0.44];
  const soil: RGB = [0.16, 0.11, 0.07];
  b.addBox(cx, 0.36, cz, hx, 0.36, hz, stone);
  b.addBox(cx, 0.73, cz, hx - 0.06, 0.01, hz - 0.06, soil);
  const along = hx > hz;
  const len = (along ? hx : hz) * 2 - 0.4;
  const wide = (along ? hz : hx) * 2 - 0.3;
  const grass: RGB[] = [[0.74, 0.7, 0.48], [0.62, 0.64, 0.4], [0.8, 0.76, 0.56]];
  const green: RGB[] = [[0.24, 0.42, 0.18], [0.3, 0.48, 0.2]];
  const lav: RGB[] = [[0.52, 0.42, 0.78], [0.6, 0.48, 0.84], [0.46, 0.36, 0.7]];
  let i = seed * 997;
  for (let t = 0; t < len; t += 0.42) {
    for (let w = 0; w < wide; w += 0.42) {
      i++;
      const a = -len / 2 + t + (ihash(i, 1) - 0.5) * 0.2;
      const c = -wide / 2 + w + 0.2 + (ihash(i, 2) - 0.5) * 0.15;
      const px = cx + (along ? a : c);
      const pz = cz + (along ? c : a);
      const kind = ihash(i, 3);
      if (kind < 0.42) {
        cones.push(px, 0.72, pz, 0.24, 0.55 + ihash(i, 4) * 0.25, 0.24, green[Math.floor(ihash(i, 5) * 2)]);
        for (let k = 0; k < 3; k++) {
          const an = ihash(i, k + 6) * TAU;
          cones.push(
            px + Math.cos(an) * 0.12,
            1.22,
            pz + Math.sin(an) * 0.12,
            0.05,
            0.65 + ihash(i, k + 9) * 0.25,
            0.05,
            grass[k]
          );
        }
      } else if (kind < 0.85) {
        bushes.push(px, 0.9, pz, 0.24, 0.17, 0.24, green[1]);
        for (let k = 0; k < 4; k++) {
          const an = ihash(i, k + 12) * TAU;
          const rr = 0.06 + ihash(i, k + 16) * 0.12;
          spikes.push(
            px + Math.cos(an) * rr,
            1.12 + ihash(i, k + 20) * 0.1,
            pz + Math.sin(an) * rr,
            0.05,
            0.18,
            0.05,
            lav[k % 3]
          );
        }
      } else {
        bushes.push(px, 0.88, pz, 0.28, 0.2, 0.28, green[0]);
      }
    }
  }
}

interface CanvasBoard {
  c: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  mat: THREE.MeshStandardMaterial;
}

function mkCanvasBoard(w: number, h: number, aniso: number): CanvasBoard {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const tex = canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso);
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    emissiveMap: tex,
    emissive: 0xffffff,
    emissiveIntensity: 0.4,
    roughness: 0.85,
  });
  return { c, g: c.getContext("2d")!, tex, mat };
}

function addPlane(
  w: number,
  h: number,
  mat: THREE.Material,
  parent: THREE.Group,
  x: number,
  y: number,
  z: number,
  ry: number
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z);
  m.rotation.y = ry;
  freezeStaticMatrices(m);
  parent.add(m);
  return m;
}

export interface ClassicVenueBuild {
  group: THREE.Group;
  lampMat: THREE.MeshStandardMaterial;
  gtaoHidden: THREE.Object3D[];
  mirrorHidden: THREE.Object3D[];
  applyPreset: (pr: SkyPreset) => void;
  updateBoards: (
    game: GameState,
    youLabel: string,
    oppLabel: string,
    speedMph: number,
    trainingScore?: number,
    trainingTime?: number
  ) => void;
  tickClock: () => void;
}

export function buildClassicVenue(textures: TextureBundle): ClassicVenueBuild {
  const grp = new THREE.Group();
  const gtaoHidden: THREE.Object3D[] = [];
  const mirrorHidden: THREE.Object3D[] = [];
  const ig = getSharedInstGeos();

  const courtTex = textures.getCourt("classic");
  const floorMat = new THREE.MeshStandardMaterial({
    map: courtTex.map,
    roughnessMap: courtTex.rough,
    normalMap: courtTex.normal,
    roughness: 1,
    metalness: 0,
  });
  floorMat.normalScale.set(0.55, 0.55);
  const floor = new THREE.Mesh(
    buildFloorGeo(CLASSIC_BOUNDS.x0, CLASSIC_BOUNDS.x1, CLASSIC_BOUNDS.z0, CLASSIC_BOUNDS.z1),
    floorMat
  );
  floor.receiveShadow = true;
  freezeStaticMatrices(floor);
  grp.add(floor);
  mirrorHidden.push(floor);

  const S = new MeshBuilder(); // stadium stands, walls, ground
  const P = new MeshBuilder(); // courtside furniture, officials, ball kids, flower boxes
  const T = new MeshBuilder(); // open arched roof steel trusses
  const Lmp = new MeshBuilder(); // batched roof floodlight pods + truss lamps (1 draw call)

  // Instanced batches (reduces ~220k static fan/tree vertices to < 250 shared vertices!)
  const fanBodies = new InstanceBatch();
  const fanHeads = new InstanceBatch();
  const fanHats = new InstanceBatch();
  const treeTrunks = new InstanceBatch();
  const treeCrowns = new InstanceBatch();

  const wallG: RGB = [0.035, 0.15, 0.08];
  const wallTop: RGB = [0.05, 0.2, 0.11];
  const seatG: RGB = [0.07, 0.27, 0.15];
  const conc: RGB = [0.42, 0.44, 0.40];
  const conc2: RGB = [0.38, 0.4, 0.37];
  const trim: RGB = [0.92, 0.9, 0.84];
  const purple: RGB = [0.36, 0.18, 0.44];
  const dark: RGB = [0.03, 0.09, 0.05];
  const steel: RGB = [0.82, 0.84, 0.86];
  const roofUnder: RGB = [0.1, 0.13, 0.12];
  const ROOF_Y = 14.6;

  // Surrounding parkland lawn
  addQuad(S, [-320, -0.01, -320], [-320, -0.01, 340], [320, -0.01, 340], [320, -0.01, -320], [0, 1, 0], [0.07, 0.17, 0.05]);

  // Low side walls in front of courtside crowd, tall ivy-draped back screens at both ends
  for (const sx of [-1, 1]) {
    S.addBox(sx * 9.99, 0.37, NET, 0.05, 0.37, L / 2 + 6.6, wallG);
    S.addBox(sx * 9.99, 0.76, NET, 0.07, 0.025, L / 2 + 6.6, wallTop);
    S.addBox(sx * 9.95, 0.6, NET, 0.005, 0.03, L / 2 + 6.6, purple);
  }
  for (const [ez, dir] of [[-6.62, -1], [L + 6.62, 1]] as Array<[number, number]>) {
    S.addBox(0, 1.1, ez + dir * 0.05, 10.05, 1.1, 0.05, wallG);
    S.addBox(0, 2.22, ez + dir * 0.05, 10.1, 0.03, 0.08, wallTop);
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 5; j++) {
        const k = i * 7 + j;
        if (Math.abs(-9.75 + i * 0.5) < 6.2 || ihash(k, ez > 0 ? 3 : 4) < 0.35) continue;
        const sh = 0.6 + ihash(k, 8) * 0.6;
        S.addBox(
          -9.75 + i * 0.5 + (ihash(k, 9) - 0.5) * 0.2,
          0.25 + j * 0.42 + ihash(k, 10) * 0.15,
          ez - dir * 0.012,
          0.28,
          0.22,
          0.012,
          [0.05 * sh, 0.2 * sh, 0.06 * sh]
        );
      }
    }
  }

  // Lower & upper side stands (leaving exact seats open for the 72 animated ball-tracking fans!)
  const LZ0 = -5.4;
  const LZ1 = 29.2;
  let fan = 0;
  for (const sx of [-1, 1]) {
    for (let r = 0; r < 6; r++) {
      const x = 10.35 + r * 0.6;
      const y = 0.46 + r * 0.48;
      S.addBox(sx * x, (y - 0.04) / 2, (LZ0 + LZ1) / 2, 0.3, (y - 0.04) / 2, (LZ1 - LZ0) / 2, r & 1 ? conc : conc2);
      S.addBox(sx * x, y - 0.02, (LZ0 + LZ1) / 2, 0.22, 0.025, (LZ1 - LZ0) / 2, seatG);
      for (const ez of [LZ0 - 0.05, LZ1 + 0.05]) S.addBox(sx * x, (y + 0.4) / 2, ez, 0.3, (y + 0.4) / 2, 0.05, wallG);
      const step = r < 3 ? 0.66 : 0.62;
      for (let z = LZ0 + 0.35; z < LZ1 - 0.3; z += step) {
        if (r < 3) {
          const k = (z - 3.8) / 1.32;
          if (z > 3.4 && z < 18.7 && Math.abs(k - Math.round(k)) < 0.3) continue;
        }
        if (Math.abs(z - NET) < 0.5 && r < 2) continue;
        if (ihash(fan, 31) < 0.86) pushFan(fanBodies, fanHeads, fanHats, sx * x, y, z, true, fan);
        fan++;
      }
    }
    S.addBox(sx * 13.82, 2.0, (LZ0 + LZ1) / 2, 0.08, 2.0, (LZ1 - LZ0) / 2 + 0.1, wallG);

    // Upper tier
    const UZ0 = -5.4;
    const UZ1 = 29.2;
    S.addBox(sx * 15.3, 2.1, (UZ0 + UZ1) / 2, 0.12, 2.1, (UZ1 - UZ0) / 2, wallG);
    S.addBox(sx * 15.22, 4.05, (UZ0 + UZ1) / 2, 0.06, 0.06, (UZ1 - UZ0) / 2, trim);
    for (let r = 0; r < 12; r++) {
      const x = 15.6 + r * 0.72;
      const y = 4.2 + r * 0.52;
      S.addBox(sx * x, y / 2, (UZ0 + UZ1) / 2, 0.36, y / 2, (UZ1 - UZ0) / 2, r & 1 ? conc : conc2);
      S.addBox(sx * (x - 0.05), y + 0.02, (UZ0 + UZ1) / 2, 0.24, 0.03, (UZ1 - UZ0) / 2, seatG);
      for (let z = UZ0 + 0.4; z < UZ1 - 0.3; z += 0.62) {
        if (ihash(fan, 31) < 0.86) pushFan(fanBodies, fanHeads, fanHats, sx * x, y, z, true, fan);
        fan++;
      }
    }
    // Roof overhang & steel columns
    S.addBox(sx * 20.2, ROOF_Y + 0.2, (UZ0 + UZ1) / 2, 5.4, 0.2, (UZ1 - UZ0) / 2 + 1.4, roofUnder);
    S.addBox(sx * 14.92, ROOF_Y + 0.1, (UZ0 + UZ1) / 2, 0.08, 0.5, (UZ1 - UZ0) / 2 + 1.4, steel);
    S.addBox(sx * 20.2, ROOF_Y - 0.6, (UZ0 + UZ1) / 2, 5.3, 0.6, (UZ1 - UZ0) / 2 + 1.3, roofUnder);
    for (let z = UZ0; z <= UZ1 + 0.1; z += (UZ1 - UZ0) / 5) {
      S.addBox(sx * 15.25, (4.2 + ROOF_Y) / 2, z, 0.09, (ROOF_Y - 4.2) / 2, 0.09, steel);
    }
  }

  // End stands (full width, closing corners) + wooden Players' Box in the far stand
  const boxShirts: RGB[] = [
    [0.1, 0.12, 0.2], [0.16, 0.16, 0.18], [0.93, 0.92, 0.88], [0.32, 0.22, 0.18], [0.12, 0.2, 0.32],
  ];
  for (const [z0, dir, rows] of [[L + 7.5, 1, 14], [-8.4, -1, 10]] as Array<[number, number, number]>) {
    const rise = dir > 0 ? 0.5 : 0.42;
    for (let r = 0; r < rows; r++) {
      const z = z0 + dir * r * 0.75;
      const y = 1.9 + r * rise;
      S.addBox(0, y / 2, z, 24.6, y / 2, 0.38, r & 1 ? conc : conc2);
      S.addBox(0, y + 0.02, z - dir * 0.05, 24.4, 0.03, 0.24, seatG);
      for (let x = -24.0; x <= 24.01; x += 0.62) {
        const inBox = dir > 0 && r < 4 && Math.abs(x) < 4.0;
        if (Math.abs(x) < 0.4 && !inBox) continue;
        if (inBox || ihash(fan, 31) < 0.86) {
          pushFan(fanBodies, fanHeads, fanHats, x, y, z, false, fan, inBox ? boxShirts : FAN_SHIRTS);
        }
        fan++;
      }
    }
    const zb = z0 + dir * rows * 0.75;
    const yt = 1.9 + rows * rise;
    S.addBox(0, (yt + 1.2) / 2, zb, 24.8, (yt + 1.2) / 2, 0.12, wallG);
    S.addBox(0, ROOF_Y + 0.2, (z0 + zb) / 2 + dir * 0.6, 25.6, 0.2, Math.abs(zb - z0) / 2 + 1.4, roofUnder);
    S.addBox(0, ROOF_Y + 0.1, z0 - dir * 0.75, 25.6, 0.5, 0.08, steel);
    S.addBox(0, ROOF_Y - 0.6, (z0 + zb) / 2 + dir * 0.6, 25.5, 0.6, Math.abs(zb - z0) / 2 + 1.3, roofUnder);
    for (const sx of [-1, 1]) {
      S.addBox(sx * 24.75, (yt + 1.2) / 2, (z0 + zb) / 2, 0.12, (yt + 1.2) / 2, Math.abs(zb - z0) / 2, wallG);
    }
    if (dir > 0) {
      S.addBox(0, 1.75, z0 - 0.42, 4.3, 0.2, 0.05, [0.42, 0.27, 0.14]);
      for (const sx of [-1, 1]) S.addBox(sx * 4.3, 2.4, z0 + 1.1, 0.05, 0.85, 1.55, [0.42, 0.27, 0.14]);
      S.addBox(0, yt + 3.4, zb - 0.1, 5.4, 2.2, 0.18, dark);
    }
  }

  // Open retractable-roof steel trusses spanning the court
  const TZ = [-4.5, 1.8, 8.1, 14.4, 20.7, 27.0, 33.3];
  for (const tz of TZ) {
    const N = 10;
    const X0 = -15.8;
    const span = 31.6;
    const top = (i: number): [number, number] => {
      const x = X0 + (span * i) / N;
      return [x, ROOF_Y + 1.0 + 2.6 * (1 - (x / 15.8) ** 2)];
    };
    for (let i = 0; i < N; i++) {
      const [xa, ya] = top(i);
      const [xb, yb] = top(i + 1);
      addBeam(T, xa, ya, tz, xb, yb, tz, 0.11, steel);
      addBeam(T, xa, ROOF_Y + 0.5, tz, xb, ROOF_Y + 0.5, tz, 0.08, steel);
      addBeam(T, xa, ROOF_Y + 0.5, tz, xa, ya, tz, 0.05, steel);
      addBeam(T, xa, ROOF_Y + 0.5, tz, xb, yb, tz, 0.045, steel);
    }
  }
  for (const [x, yo] of [[-8, 1.95], [0, 2.6], [8, 1.95]] as Array<[number, number]>) {
    addBeam(T, x, ROOF_Y + 1.0 + yo, TZ[0], x, ROOF_Y + 1.0 + yo, TZ[TZ.length - 1], 0.07, steel);
  }

  // Courtside umpire, line judges, ball kids, players' benches with towels/bags, flower boxes
  const official: FigurePalette = {
    shirt: [0.12, 0.16, 0.3],
    sleeve: [0.12, 0.16, 0.3],
    legs: [0.82, 0.8, 0.72],
    skin: [0.88, 0.66, 0.5],
    shoes: [0.15, 0.1, 0.08],
  };
  const kid: FigurePalette = {
    shirt: [0.1, 0.16, 0.36],
    legs: [0.1, 0.16, 0.36],
    skin: [0.76, 0.5, 0.32],
    cap: [0.1, 0.16, 0.36],
  };
  const kid2: FigurePalette = { ...kid, skin: [0.55, 0.32, 0.18] };

  addUmpireChair(P, -7.35, NET, [0.06, 0.2, 0.12], seatG, [0.06, 0.22, 0.12]);
  addFigure(P, -7.35, 1.69, NET, "+x", "sit", { ...official, cap: [0.94, 0.94, 0.9] });
  for (const bz of [NET - 2.6, NET + 2.4]) {
    addBench(P, 7.55, bz, seatG, dark);
    P.addBox(7.55, 0.5, bz + 0.3, 0.2, 0.02, 0.18, purple);
    P.addBox(7.55, 0.5, bz - 0.4, 0.2, 0.02, 0.18, trim);
    P.addCyl(7.3, 0, bz - 0.2, 0.18, 0.18, 0, 0.55, 10, [0.08, 0.28, 0.16]);
    P.addBox(8.3, 0.2, bz + 0.2, 0.22, 0.2, 0.5, bz > NET ? [0.9, 0.9, 0.88] : [0.12, 0.12, 0.14]);
  }
  const lineJudges: Array<[number, number, "+x" | "-x"]> = [
    [-7.0, -4.2, "+x"], [7.0, -4.2, "-x"], [-7.0, L + 4.2, "+x"], [7.0, L + 4.2, "-x"],
  ];
  for (const [lx, lz, f] of lineJudges) {
    P.addBox(lx, 0.45, lz, 0.22, 0.03, 0.22, seatG);
    P.addBox(lx, 0.22, lz, 0.18, 0.22, 0.18, dark);
    P.addBox(lx - (f === "+x" ? 0.2 : -0.2), 0.75, lz, 0.03, 0.3, 0.22, seatG);
    addFigure(P, lx, 0.48, lz, f, "sit", {
      ...official,
      shirt: [0.9, 0.88, 0.8],
      sleeve: [0.9, 0.88, 0.8],
      legs: [0.12, 0.16, 0.3],
    });
  }
  addFigure(P, -6.75, 0, NET + 0.7, "+x", "crouch", kid);
  addFigure(P, 6.75, 0, NET - 0.7, "-x", "crouch", kid2);
  const backKids: Array<[number, number, "+z" | "-z"]> = [
    [-3.4, -5.9, "+z"], [3.4, -5.9, "+z"], [-3.4, L + 5.9, "-z"], [3.4, L + 5.9, "-z"],
  ];
  for (const [bx, bz, f] of backKids) addFigure(P, bx, 0, bz, f, "stand", bx > 0 ? kid2 : kid);

  const flowers: RGB[] = [[0.62, 0.36, 0.78], [0.95, 0.95, 0.96], [0.78, 0.3, 0.6], [0.5, 0.5, 0.9]];
  for (const [fx, fz] of [
    [-9.3, -6.15], [9.3, -6.15], [-9.3, L + 6.15], [9.3, L + 6.15], [-9.55, NET - 4], [9.55, NET + 4],
  ]) {
    P.addBox(fx, 0.25, fz, 0.42, 0.25, 0.3, wallG);
    for (let k = 0; k < 9; k++) {
      P.addSphere(
        fx + (ihash(k, Math.round(fx * 7)) - 0.5) * 0.7,
        0.55 + ihash(k, 3) * 0.12,
        fz + (ihash(k, Math.round(fz * 3)) - 0.5) * 0.45,
        0.12,
        0.1,
        0.12,
        6,
        4,
        flowers[Math.floor(ihash(k, Math.round(fx + fz)) * flowers.length)]
      );
    }
  }

  // Frames for corner boards & clock
  for (const bx of [-12.6, 12.6]) S.addBox(bx, 3.3, L + 7.16, 1.9, 0.75, 0.05, dark);
  S.addBox(2.9, 2.85, L + 6.72, 0.62, 0.62, 0.06, dark);

  // Parkland trees beyond the stadium (instanced!)
  const leaf: RGB[] = [[0.08, 0.2, 0.06], [0.1, 0.24, 0.07], [0.06, 0.16, 0.05]];
  for (let i = 0; i < 46; i++) {
    const a = (i / 46) * TAU + ihash(i, 1) * 0.1;
    const r = 56 + ihash(i, 2) * 26;
    pushTree(treeTrunks, treeCrowns, Math.sin(a) * r * 0.85, NET + Math.cos(a) * r, 2.2 + ihash(i, 3) * 0.9, i, leaf);
  }

  // Batched roof floodlight pods + truss lamps (1 draw call)
  for (const sx of [-1, 1]) {
    for (let z = -3.5; z <= 27.5; z += 3.1) Lmp.addBox(sx * 14.95, ROOF_Y - 0.55, z, 0.07, 0.12, 0.4, WHITE);
  }
  for (const tz of TZ) {
    for (let x = -12; x <= 12.1; x += 4) Lmp.addBox(x, ROOF_Y + 0.36, tz, 0.15, 0.07, 0.15, WHITE);
  }

  const sMesh = new THREE.Mesh(S.build(), vcMat(0.86));
  sMesh.receiveShadow = true;
  freezeStaticMatrices(sMesh);
  grp.add(sMesh);

  const pMesh = new THREE.Mesh(P.build(), vcMat(0.7));
  pMesh.castShadow = true;
  pMesh.receiveShadow = true;
  freezeStaticMatrices(pMesh);
  grp.add(pMesh);

  const tMesh = new THREE.Mesh(T.build(), vcMat(0.45, { metalness: 0.3 }));
  tMesh.castShadow = true;
  freezeStaticMatrices(tMesh);
  grp.add(tMesh);
  gtaoHidden.push(tMesh);

  // Instanced stadium fans + parkland trees (5 tiny draw calls, ~95% less geometry VRAM!)
  const fanBodyIm = fanBodies.build(ig.unitBox, 0.86, true);
  const fanHeadIm = fanHeads.build(ig.lowSphere, 0.72, true);
  const fanHatIm = fanHats.build(ig.hatCyl, 0.8, false);
  const trunkIm = treeTrunks.build(ig.trunkCyl, 0.92, false);
  const crownIm = treeCrowns.build(ig.lowSphere, 0.9, false);
  grp.add(fanBodyIm, fanHeadIm, fanHatIm, trunkIm, crownIm);
  gtaoHidden.push(fanBodyIm, fanHeadIm, fanHatIm, trunkIm, crownIm);

  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xfff4df,
    emissive: 0xffd28a,
    emissiveIntensity: 1.0,
    roughness: 0.3,
  });
  const lmpMesh = new THREE.Mesh(Lmp.build(), lampMat);
  freezeStaticMatrices(lmpMesh);
  grp.add(lmpMesh);
  gtaoHidden.push(lmpMesh);

  // Live boards: overhead scoreboard, corner scoreboard, serve-speed board, crests, analog clock
  const scoreboard = mkCanvasBoard(1024, 368, textures.aniso);
  addPlane(10.0, 3.6, scoreboard.mat, grp, 0, 1.9 + 14 * 0.5 + 3.4, L + 7.5 + 14 * 0.75 - 0.32, Math.PI);
  addPlane(3.6, 1.3, scoreboard.mat, grp, 12.6, 3.3, L + 7.08, Math.PI);

  const speedBoard = mkCanvasBoard(512, 192, textures.aniso);
  addPlane(3.4, 1.27, speedBoard.mat, grp, -12.6, 3.3, L + 7.08, Math.PI);

  const crestTex = mkCrestTex(textures.aniso);
  const crestMat = new THREE.MeshStandardMaterial({
    map: crestTex,
    emissiveMap: crestTex,
    emissive: 0xffffff,
    emissiveIntensity: 0.06,
    transparent: true,
    roughness: 0.8,
  });
  for (const cx of [-4.6, 4.6]) {
    addPlane(1.25, 1.25, crestMat, grp, cx, 1.25, L + 6.5, Math.PI);
    addPlane(1.25, 1.25, crestMat, grp, cx, 1.25, -6.5, 0);
  }

  const clockFace = mkCanvasBoard(256, 256, textures.aniso);
  clockFace.mat.transparent = true;
  addPlane(1.1, 1.1, clockFace.mat, grp, 2.9, 2.85, L + 6.64, Math.PI);

  let lastBoardKey = "";
  let lastSpeed = -1;
  let clockMinute = -1;

  const drawClock = () => {
    const { g, c, tex } = clockFace;
    const S2 = c.width;
    const r = S2 / 2 - 6;
    const now = new Date();
    g.clearRect(0, 0, S2, S2);
    g.fillStyle = "#1a3d2a";
    g.beginPath();
    g.arc(S2 / 2, S2 / 2, r + 4, 0, TAU);
    g.fill();
    g.fillStyle = "#f6f3ea";
    g.beginPath();
    g.arc(S2 / 2, S2 / 2, r - 10, 0, TAU);
    g.fill();
    g.strokeStyle = "#1b1b1b";
    g.lineCap = "round";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      g.lineWidth = i % 3 ? 4 : 8;
      g.beginPath();
      g.moveTo(S2 / 2 + Math.sin(a) * (r - 22), S2 / 2 - Math.cos(a) * (r - 22));
      g.lineTo(S2 / 2 + Math.sin(a) * (r - 40), S2 / 2 - Math.cos(a) * (r - 40));
      g.stroke();
    }
    const hand = (a: number, len: number, w: number) => {
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(S2 / 2, S2 / 2);
      g.lineTo(S2 / 2 + Math.sin(a) * len, S2 / 2 - Math.cos(a) * len);
      g.stroke();
    };
    hand((((now.getHours() % 12) + now.getMinutes() / 60) / 12) * TAU, r * 0.5, 10);
    hand((now.getMinutes() / 60) * TAU, r * 0.75, 7);
    tex.needsUpdate = true;
    clockMinute = now.getMinutes();
  };

  const drawSpeed = (mph: number) => {
    const rounded = Math.round(mph);
    if (rounded === lastSpeed) return;
    lastSpeed = rounded;
    const { g, c, tex } = speedBoard;
    const W2 = c.width;
    const H2 = c.height;
    g.fillStyle = "#0b1410";
    g.fillRect(0, 0, W2, H2);
    g.strokeStyle = "#1e5a3a";
    g.lineWidth = 8;
    g.strokeRect(8, 8, W2 - 16, H2 - 16);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "700 28px 'Trebuchet MS',sans-serif";
    g.fillStyle = "#9fb8a8";
    g.fillText("SERVE SPEED", W2 / 2, 42);
    g.font = "900 92px 'Trebuchet MS','Arial Black',sans-serif";
    g.fillStyle = rounded >= 120 ? "#ff825c" : "#f2d35b";
    g.fillText(rounded > 20 ? `${rounded} mph` : "— mph", W2 / 2, 122);
    tex.needsUpdate = true;
  };

  const updateBoards = (
    game: GameState,
    youLabel: string,
    oppLabel: string,
    speedMph: number,
    trainingScore?: number,
    trainingTime?: number
  ) => {
    drawSpeed(speedMph);
    const key =
      game.mode === "training"
        ? `tr|${trainingScore}|${Math.floor(trainingTime || 0)}`
        : `${youLabel}|${oppLabel}|${game.games.join()}|${game.pts.join()}|${game.tbPts.join()}|${game.tiebreak}|${game.server}|${game.phase === "title"}`;
    if (key === lastBoardKey) return;
    lastBoardKey = key;

    const { g, c, tex } = scoreboard;
    const W2 = c.width;
    const H2 = c.height;
    g.fillStyle = "#0b1410";
    g.fillRect(0, 0, W2, H2);
    g.strokeStyle = "#1e5a3a";
    g.lineWidth = 10;
    g.strokeRect(10, 10, W2 - 20, H2 - 20);
    g.fillStyle = "#d9b44a";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "900 54px 'Trebuchet MS','Arial Black',sans-serif";
    g.fillText("LAGOON OPEN", W2 / 2, 62);
    g.fillStyle = "rgba(217,180,74,0.5)";
    g.fillRect(40, 102, W2 - 80, 4);

    if (game.mode === "training") {
      g.font = "700 32px 'Trebuchet MS',sans-serif";
      g.fillStyle = "#9fb8a8";
      g.fillText("TRAINING CIRCUIT", W2 / 2, 148);
      g.font = "900 92px 'Trebuchet MS','Arial Black',sans-serif";
      g.fillStyle = "#f2d35b";
      g.fillText(`${trainingScore || 0} PTS   ·   ${Math.ceil(trainingTime || 0)}s`, W2 / 2, 256);
    } else {
      g.font = "700 30px 'Trebuchet MS',sans-serif";
      g.fillStyle = "#9fb8a8";
      g.fillText("GAMES", 700, 132);
      g.fillText("POINTS", 880, 132);
      const rows: Array<[string, 0 | 1]> = [
        [youLabel, 0],
        [oppLabel, 1],
      ];
      rows.forEach(([nm, i], k) => {
        const y = 200 + k * 108;
        g.textAlign = "left";
        g.font = "900 62px 'Trebuchet MS','Arial Black',sans-serif";
        g.fillStyle = "#f4f1e6";
        g.fillText(String(nm).toUpperCase().slice(0, 12), 96, y);
        if (game.server === i && game.phase !== "title") {
          g.fillStyle = "#e8d25a";
          g.beginPath();
          g.arc(60, y, 13, 0, TAU);
          g.fill();
        }
        g.textAlign = "center";
        g.fillStyle = "#f2d35b";
        g.fillText(String(game.games[i]), 700, y);
        g.fillText(game.phase === "title" ? "0" : pointLabel(game.pts, i, game.tiebreak, game.tbPts), 880, y);
      });
    }
    tex.needsUpdate = true;
  };

  drawSpeed(0);
  drawClock();
  {
    const { g, c, tex } = scoreboard;
    g.fillStyle = "#0b1410";
    g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = "#1e5a3a";
    g.lineWidth = 10;
    g.strokeRect(10, 10, c.width - 20, c.height - 20);
    g.fillStyle = "#d9b44a";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = "900 64px 'Trebuchet MS','Arial Black',sans-serif";
    g.fillText("LAGOON OPEN · CLASSIC LAWN", c.width / 2, c.height / 2);
    tex.needsUpdate = true;
  }

  return {
    group: grp,
    lampMat,
    gtaoHidden,
    mirrorHidden,
    applyPreset(pr: SkyPreset) {
      lampMat.emissiveIntensity = 0.6 + pr.lanternGlow + pr.floodGlow * 0.85;
      const bGlow = 0.3 + pr.lanternGlow * 0.18;
      scoreboard.mat.emissiveIntensity = bGlow;
      speedBoard.mat.emissiveIntensity = bGlow;
      clockFace.mat.emissiveIntensity = bGlow;
    },
    updateBoards,
    tickClock() {
      if (new Date().getMinutes() !== clockMinute) drawClock();
    },
  };
}

export interface CityVenueBuild {
  group: THREE.Group;
  lampMat: THREE.MeshStandardMaterial;
  gtaoHidden: THREE.Object3D[];
  mirrorHidden: THREE.Object3D[];
  applyPreset: (pr: SkyPreset) => void;
}

export function buildCityVenue(textures: TextureBundle): CityVenueBuild {
  const grp = new THREE.Group();
  const gtaoHidden: THREE.Object3D[] = [];
  const mirrorHidden: THREE.Object3D[] = [];
  const ig = getSharedInstGeos();

  const courtTex = textures.getCourt("city");
  const floorMat = new THREE.MeshStandardMaterial({
    map: courtTex.map,
    roughnessMap: courtTex.rough,
    normalMap: courtTex.normal,
    roughness: 1,
    metalness: 0,
  });
  floorMat.normalScale.set(0.5, 0.5);
  const floor = new THREE.Mesh(
    buildFloorGeo(CITY_BOUNDS.x0, CITY_BOUNDS.x1, CITY_BOUNDS.z0, CITY_BOUNDS.z1),
    floorMat
  );
  floor.receiveShadow = true;
  freezeStaticMatrices(floor);
  grp.add(floor);
  mirrorHidden.push(floor);

  const S = new MeshBuilder();
  const P = new MeshBuilder();
  const B = new MeshBuilder();
  const GL = new MeshBuilder();
  const R = new MeshBuilder();
  const D = new MeshBuilder();
  const Lmp = new MeshBuilder();

  // Instanced foliage, trees, and parked cars (reduces ~80k baked verts to ~200 shared verts!)
  const plantCones = new InstanceBatch();
  const plantBushes = new InstanceBatch();
  const plantSpikes = new InstanceBatch();
  const treeTrunks = new InstanceBatch();
  const treeCrowns = new InstanceBatch();

  const metal: RGB = [0.2, 0.22, 0.24];
  const teak: RGB = [0.55, 0.36, 0.2];
  const stone: RGB = [0.74, 0.72, 0.67];
  const conc: RGB = [0.56, 0.55, 0.52];
  const asphalt: RGB = [0.06, 0.065, 0.07];
  const Y = CITY_Y;
  const TX0 = -16.4;
  const TX1 = 16.4;
  const TZ0 = -17.4;
  const TZ1 = L + 13.8;

  // Terrace stone paving surrounding the hard court
  {
    const k = 1 / 2.4;
    const q = (x: number, z: number): [number, number] => [x * k, z * k];
    const strips: Array<[number, number, number, number]> = [
      [TX0, CITY_BOUNDS.x0, TZ0, TZ1],
      [CITY_BOUNDS.x1, TX1, TZ0, TZ1],
      [CITY_BOUNDS.x0, CITY_BOUNDS.x1, TZ0, CITY_BOUNDS.z0],
      [CITY_BOUNDS.x0, CITY_BOUNDS.x1, CITY_BOUNDS.z1, TZ1],
    ];
    for (const [a0, a1, b0, b1] of strips) {
      addQuad(
        D,
        [a0, 0.008, b0],
        [a0, 0.008, b1],
        [a1, 0.008, b1],
        [a1, 0.008, b0],
        [0, 1, 0],
        WHITE,
        [q(a0, b0), q(a0, b1), q(a1, b1), q(a1, b0)]
      );
    }
  }

  // Podium building beneath the terrace + stone edge coping
  addBuilding(B, 0, (TZ0 + TZ1) / 2, TX1, (TZ1 - TZ0) / 2, -Y, [0.78, 0.74, 0.68], 3, Y);
  for (const [cx, cz, hx, hz] of [
    [0, TZ0, TX1 + 0.15, 0.15],
    [0, TZ1, TX1 + 0.15, 0.15],
    [TX1, (TZ0 + TZ1) / 2, 0.15, (TZ1 - TZ0) / 2],
  ]) {
    S.addBox(cx, 0.06, cz, hx, 0.08, hz, stone);
  }

  // Adjacent glass curtain-wall tower (-X side) with recessed double-height lobby
  addBuilding(GL, -27, (TZ0 + TZ1) / 2 + 4, 10.6, (TZ1 - TZ0) / 2 + 10, 96, [0.86, 0.92, 0.98], 7, 6.2);
  addBuilding(GL, -29.5, (TZ0 + TZ1) / 2 + 4, 13.1, (TZ1 - TZ0) / 2 + 10, 6.2 - Y, [0.55, 0.62, 0.68], 8, Y);
  S.addBox(-16.5, 6.0, (TZ0 + TZ1) / 2 + 4, 0.25, 0.25, (TZ1 - TZ0) / 2 + 10, [0.3, 0.32, 0.34]);
  for (let z = TZ0; z <= TZ1 + 0.1; z += (TZ1 - TZ0) / 6) {
    S.addBox(-16.6, 3.0, z, 0.25, 3.0, 0.25, [0.3, 0.32, 0.34]);
  }

  // Stone steps with teak benches under the 72 animated spectators (exact seat alignment)
  const BZ0 = 2.6;
  const BZ1 = 21.2;
  for (const sx of [-1, 1]) {
    for (let r = 0; r < 3; r++) {
      const x = 10.35 + r * 0.6;
      const y = 0.46 + r * 0.48;
      S.addBox(sx * x, (y - 0.04) / 2, (BZ0 + BZ1) / 2, 0.3, (y - 0.04) / 2, (BZ1 - BZ0) / 2, stone);
      S.addBox(sx * x, y - 0.015, (BZ0 + BZ1) / 2, 0.24, 0.022, (BZ1 - BZ0) / 2, teak);
    }
    for (const ez of [BZ0 - 0.05, BZ1 + 0.05]) S.addBox(sx * 10.95, 0.62, ez, 0.9, 0.62, 0.05, stone);
    addPlanter(S, plantCones, plantBushes, plantSpikes, sx * 12.95, NET, 0.75, (L + 12) / 2, sx > 0 ? 1 : 2);
  }
  addPlanter(S, plantCones, plantBushes, plantSpikes, 0, L + 9.3, 12.2, 0.9, 3);
  const leaf: RGB[] = [[0.2, 0.38, 0.12], [0.26, 0.46, 0.16], [0.18, 0.34, 0.1]];
  let ti = 0;
  for (const x of [-10.2, -5.0, 5.0, 10.2]) pushTree(treeTrunks, treeCrowns, x, L + 9.3, 0.6, ti++, leaf, 0.7);

  // Slim corner lamp posts + glowing lenses
  for (const sx of [-1, 1]) {
    for (const lz of [-1.5, 25.2]) {
      S.addCyl(sx * 14.3, 0, lz, 0.07, 0.06, 0, 5.7, 8, metal);
      S.addBox(sx * 13.75, 5.62, lz, 0.6, 0.04, 0.05, metal);
      S.addBox(sx * 13.15, 5.52, lz, 0.26, 0.07, 0.16, metal);
      Lmp.addBox(sx * 13.15, 5.43, lz, 0.23, 0.025, 0.14, WHITE);
    }
  }

  // Translucent glass balustrade along open terrace edges
  const RH = 1.15;
  for (const [ax, az, bx, bz] of [
    [TX1 - 0.1, TZ0 + 0.1, TX1 - 0.1, TZ1 - 0.1],
    [TX0 + 2, TZ1 - 0.1, TX1 - 0.1, TZ1 - 0.1],
    [TX0 + 2, TZ0 + 0.1, TX1 - 0.1, TZ0 + 0.1],
  ]) {
    const len = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az)) || 1;
    addQuad(R, [ax, 0.08, az], [bx, 0.08, bz], [bx, RH, bz], [ax, RH, az], [0, 0, 1], WHITE);
    addBeam(S, ax, RH + 0.03, az, bx, RH + 0.03, bz, 0.035, metal);
    for (let t = 0; t <= len; t += 1.6) {
      S.addBox(lerp(ax, bx, t / len), RH / 2, lerp(az, bz, t / len), 0.02, RH / 2, 0.02, metal);
    }
  }

  // Steel & teak pergola lounge behind near baseline
  const PZ0 = -15.6;
  const PZ1 = -10.2;
  const PX = 9.0;
  const PH = 3.3;
  for (const x of [-PX, -PX / 3, PX / 3, PX]) {
    for (const z of [PZ0, PZ1]) P.addBox(x, PH / 2, z, 0.09, PH / 2, 0.09, metal);
  }
  for (const z of [PZ0, PZ1]) P.addBox(0, PH, z, PX + 0.3, 0.14, 0.09, metal);
  for (let x = -PX; x <= PX + 0.01; x += 0.5) {
    P.addBox(x, PH + 0.2, (PZ0 + PZ1) / 2, 0.05, 0.07, (PZ1 - PZ0) / 2 + 0.5, teak);
  }
  for (const [x, z] of [[-5.5, -12.9], [-1.2, -12.9], [4.0, -12.9]]) {
    P.addCyl(x, 0, z, 0.06, 0.06, 0, 0.72, 8, metal);
    P.addCyl(x, 0, z, 0.45, 0.45, 0.72, 0.76, 14, [0.92, 0.9, 0.86]);
    for (const s of [-1, 1]) {
      const cx = x + s * 0.75;
      P.addCyl(cx, 0, z, 0.24, 0.24, 0.44, 0.48, 12, [0.32, 0.38, 0.3]);
      for (const [lx, lz] of [[0.15, 0.15], [-0.15, 0.15], [0.15, -0.15], [-0.15, -0.15]]) {
        P.addBox(cx + lx, 0.22, z + lz, 0.012, 0.22, 0.012, metal);
      }
      P.addBox(cx + s * 0.22, 0.74, z, 0.015, 0.28, 0.2, [0.32, 0.38, 0.3]);
    }
  }
  P.addCyl(-1.2, 0.76, -12.9, 0.04, 0.04, 0, 0.26, 8, [0.85, 0.83, 0.78]);

  // Baseline ball hopper + modern rooftop umpire chair + teak benches
  {
    const hx = 3.0;
    const hz = -7.4;
    for (const [lx, lz] of [[0.18, 0.18], [-0.18, 0.18], [0.18, -0.18], [-0.18, -0.18]]) {
      P.addBox(hx + lx, 0.4, hz + lz, 0.012, 0.4, 0.012, metal);
    }
    for (const y of [0.42, 0.78]) {
      P.addBox(hx, y, hz + 0.19, 0.2, 0.012, 0.012, metal);
      P.addBox(hx, y, hz - 0.19, 0.2, 0.012, 0.012, metal);
      P.addBox(hx + 0.19, y, hz, 0.012, 0.012, 0.2, metal);
      P.addBox(hx - 0.19, y, hz, 0.012, 0.012, 0.2, metal);
    }
    for (let k = 0; k < 14; k++) {
      P.addSphere(
        hx + (ihash(k, 1) - 0.5) * 0.28,
        0.48 + (k % 4) * 0.07,
        hz + (ihash(k, 2) - 0.5) * 0.28,
        0.034,
        0.034,
        0.034,
        6,
        4,
        [0.86, 0.95, 0.3]
      );
    }
  }
  addUmpireChair(P, -7.35, NET, metal, teak, null);
  for (const bz of [NET - 2.6, NET + 2.4]) addBench(P, 7.55, bz, teak, metal);
  P.addCyl(7.55, 0, NET + 4.4, 0.22, 0.24, 0, 0.9, 12, [0.24, 0.3, 0.26]);

  // Street level, avenue, riverside promenade, street trees & parked cars
  addQuad(S, [-600, Y, -600], [-600, Y, 62], [600, Y, 62], [600, Y, -600], [0, 1, 0], [0.24, 0.24, 0.23]);
  addQuad(S, [-700, Y, 300], [-700, Y, 900], [700, Y, 900], [700, Y, 300], [0, 1, 0], [0.24, 0.24, 0.23]);
  S.addBox(0, Y - 1.2, 62, 600, 1.2, 0.6, [0.4, 0.38, 0.35]);
  S.addBox(0, Y - 1.2, 300, 700, 1.2, 0.6, [0.4, 0.38, 0.35]);
  addQuad(S, [-60, Y + 0.02, TZ0 - 14], [-60, Y + 0.02, 58], [60, Y + 0.02, 58], [60, Y + 0.02, TZ0 - 14], [0, 1, 0], asphalt);
  S.addBox(0, Y + 0.08, (TZ0 + TZ1) / 2, TX1 + 3.5, 0.08, (TZ1 - TZ0) / 2 + 3.5, conc);
  S.addBox(0, Y + 0.08, 52, 60, 0.08, 6, conc);
  for (let x = -58; x < 58; x += 6) S.addBox(x, Y + 0.03, TZ1 + 10, 1.5, 0.01, 0.08, [0.85, 0.66, 0.12]);

  const sleaf: RGB[] = [[0.16, 0.34, 0.1], [0.22, 0.42, 0.14], [0.14, 0.3, 0.09]];
  for (let z = TZ0 - 1.5; z <= TZ1 + 1.6; z += 7.4) pushTree(treeTrunks, treeCrowns, TX1 + 2.4, z, 1.35, ti++, sleaf, Y);
  for (let x = -10; x <= TX1 + 2; x += 7.4) {
    pushTree(treeTrunks, treeCrowns, x, TZ1 + 2.4, 1.35, ti++, sleaf, Y);
    pushTree(treeTrunks, treeCrowns, x, TZ0 - 2.4, 1.35, ti++, sleaf, Y);
  }
  for (let x = -55; x <= 55; x += 9) pushTree(treeTrunks, treeCrowns, x, 50, 1.3, ti++, sleaf, Y);

  const carCols: RGB[] = [
    [0.7, 0.1, 0.08], [0.9, 0.9, 0.88], [0.08, 0.1, 0.14], [0.2, 0.32, 0.56], [0.6, 0.62, 0.64], [0.92, 0.72, 0.12],
  ];
  const car = (cx: number, cz: number, alongX: boolean, i: number) => {
    const c = carCols[Math.floor(ihash(i, 7) * carCols.length)];
    const glass: RGB = [0.08, 0.1, 0.13];
    const [hx, hz] = alongX ? [2.1, 0.88] : [0.88, 2.1];
    const [cx2, cz2] = alongX ? [1.15, 0.8] : [0.8, 1.15];
    S.addBox(cx, Y + 0.6, cz, hx, 0.32, hz, c);
    S.addBox(cx, Y + 1.12, cz, cx2, 0.24, cz2, glass);
    S.addBox(cx, Y + 1.38, cz, cx2 * 0.96, 0.03, cz2 * 0.96, c);
  };
  let ci = 0;
  for (let x = -40; x <= 40; x += 5.6) if (ihash(ci++, 19) < 0.6) car(x, TZ1 + 6.2, true, ci);
  for (let z = -10; z <= 40; z += 5.6) if (ihash(ci++, 19) < 0.5) car(TX1 + 6.2, z, false, ci);

  // Downtown blocks & skyline across the river
  const bCols: RGB[] = [
    [0.78, 0.74, 0.68], [0.62, 0.6, 0.58], [0.72, 0.56, 0.46],
    [0.5, 0.56, 0.62], [0.86, 0.84, 0.8], [0.56, 0.42, 0.36],
  ];
  const gCols: RGB[] = [
    [0.8, 0.88, 0.96], [0.7, 0.8, 0.9], [0.86, 0.9, 0.92], [0.62, 0.72, 0.8],
  ];
  let bi = 0;
  const bld = (cx: number, cz: number, w: number, d: number, h: number, glassK = 0.35) => {
    if (ihash(bi, 12) < glassK) addBuilding(GL, cx, cz, w / 2, d / 2, h, gCols[Math.floor(ihash(bi, 8) * gCols.length)], bi, Y);
    else addBuilding(B, cx, cz, w / 2, d / 2, h, bCols[Math.floor(ihash(bi, 8) * bCols.length)], bi, Y);
    if (ihash(bi, 9) < 0.15 && h < 50) {
      S.addCyl(cx, Y + h, cz, 1.1, 1.1, 1.4, 3.6, 8, [0.42, 0.3, 0.22]);
      S.addCyl(cx, Y + h, cz, 1.15, 0.05, 3.6, 4.6, 8, [0.3, 0.22, 0.16]);
    }
    bi++;
  };
  for (let x = 30; x < 140; x += 16) {
    for (let z = -60; z < 46; z += 16) {
      bld(x + ihash(bi, 1) * 3, z + ihash(bi, 2) * 3, 10 + ihash(bi, 3) * 4, 10 + ihash(bi, 4) * 4, 12 + ihash(bi, 5) * (x < 60 ? 18 : 30), 0.2);
    }
  }
  for (let x = -150; x < -40; x += 17) {
    for (let z = -80; z < 46; z += 17) {
      bld(x + ihash(bi, 1) * 3, z, 11 + ihash(bi, 3) * 4, 11 + ihash(bi, 4) * 4, 30 + ihash(bi, 5) * 80, 0.45);
    }
  }
  for (let x = -40; x < 40; x += 16) {
    for (let z = -95; z < -32; z += 16) {
      bld(x, z + ihash(bi, 2) * 3, 11 + ihash(bi, 3) * 4, 11 + ihash(bi, 4) * 3, 24 + ihash(bi, 5) * 60, 0.4);
    }
  }
  for (let row = 0; row < 4; row++) {
    for (let x = -330; x < 330; x += 15 + row * 3) {
      const tall = ihash(bi, 7) < 0.14 ? 30 + ihash(bi, 6) * 60 : 0;
      const h = 18 + ihash(bi, 5) * (16 + row * 14) + (Math.abs(x + 30) < 110 ? 16 : 0) + tall;
      bld(x + ihash(bi, 1) * 5, 318 + row * 28 + ihash(bi, 2) * 6, 11 + ihash(bi, 3) * 7, 12 + ihash(bi, 4) * 7, h, 0.5);
    }
  }

  // Supertall centerpiece with setback crown and spire
  addBuilding(GL, -30, 372, 13, 13, 165, [0.82, 0.9, 0.98], 99, Y);
  addBuilding(GL, -30, 372, 9, 9, 192, [0.86, 0.92, 0.98], 98, Y);
  S.addCyl(-30, Y + 192, 372, 0.8, 0.15, 0, 55, 8, [0.85, 0.87, 0.9]);

  // Suspension bridge across the river
  {
    const BX = 95;
    const BW = 8;
    const deckY = Y + 10;
    const z0 = 36;
    const z1 = 326;
    const t1 = 112;
    const t2 = 250;
    const top = Y + 62;
    const stoneB: RGB = [0.6, 0.5, 0.4];
    const cab: RGB = [0.3, 0.28, 0.26];
    S.addBox(BX, deckY, (z0 + z1) / 2, BW, 0.6, (z1 - z0) / 2, [0.36, 0.34, 0.32]);
    for (const tz of [t1, t2]) {
      for (const sx of [-1, 1]) S.addBox(BX + sx * (BW - 1.2), (Y + top) / 2, tz, 1.7, (top - Y) / 2, 2.4, stoneB);
      S.addBox(BX, top - 4, tz, BW + 0.5, 2.5, 2.3, stoneB);
      S.addBox(BX, deckY + 14, tz, BW + 0.5, 1.6, 2.2, stoneB);
    }
    const cy = (z: number) => {
      if (z < t1) return lerp(deckY + 1, top, (z - z0) / (t1 - z0)) - 7 * Math.sin((Math.PI * (z - z0)) / (t1 - z0));
      if (z > t2) return lerp(top, deckY + 1, (z - t2) / (z1 - t2)) - 7 * Math.sin((Math.PI * (z - t2)) / (z1 - t2));
      const u = (z - t1) / (t2 - t1);
      return top - (top - deckY - 3) * 4 * u * (1 - u);
    };
    for (const sx of [-1, 1]) {
      const x = BX + sx * (BW - 0.5);
      for (let z = z0; z < z1; z += 5) {
        addBeam(S, x, cy(z), z, x, cy(z + 5), z + 5, 0.3, cab);
        if (z > z0 + 4) addBeam(S, x, deckY + 0.6, z, x, cy(z), z, 0.06, cab);
      }
    }
  }

  // Materials
  const winTex = mkWindowTex(textures.aniso);
  const cityWinMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: winTex.map,
    emissiveMap: winTex.lit,
    emissive: 0xffffff,
    emissiveIntensity: 0.2,
    roughness: 0.72,
    metalness: 0.08,
  });
  const cityGlassMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: mkGlassTex(textures.aniso),
    emissiveMap: winTex.lit,
    emissive: 0xffffff,
    emissiveIntensity: 0.1,
    roughness: 0.08,
    metalness: 0.85,
  });

  const bMesh = new THREE.Mesh(B.build(), cityWinMat);
  bMesh.receiveShadow = true;
  freezeStaticMatrices(bMesh);
  grp.add(bMesh);
  gtaoHidden.push(bMesh);

  const glMesh = new THREE.Mesh(GL.build(), cityGlassMat);
  glMesh.receiveShadow = true;
  freezeStaticMatrices(glMesh);
  grp.add(glMesh);
  gtaoHidden.push(glMesh);

  const sMesh = new THREE.Mesh(S.build(), vcMat(0.8));
  sMesh.receiveShadow = true;
  freezeStaticMatrices(sMesh);
  grp.add(sMesh);

  const pMesh = new THREE.Mesh(P.build(), vcMat(0.6, { metalness: 0.2 }));
  pMesh.castShadow = true;
  pMesh.receiveShadow = true;
  freezeStaticMatrices(pMesh);
  grp.add(pMesh);

  // Instanced planter foliage & street/terrace trees
  const coneIm = plantCones.build(ig.coneCyl, 0.88, true);
  const bushIm = plantBushes.build(ig.lowSphere, 0.88, true);
  const spikeIm = plantSpikes.build(ig.unitBox, 0.85, false);
  const trunkIm = treeTrunks.build(ig.trunkCyl, 0.92, false);
  const crownIm = treeCrowns.build(ig.lowSphere, 0.88, true);
  grp.add(coneIm, bushIm, spikeIm, trunkIm, crownIm);
  gtaoHidden.push(coneIm, bushIm, spikeIm, trunkIm, crownIm);

  const paverMesh = new THREE.Mesh(
    D.build(),
    new THREE.MeshStandardMaterial({ map: mkPaverTex(textures.aniso), roughness: 0.82 })
  );
  paverMesh.receiveShadow = true;
  freezeStaticMatrices(paverMesh);
  grp.add(paverMesh);
  mirrorHidden.push(paverMesh);

  const railGlass = new THREE.Mesh(
    R.build(),
    new THREE.MeshPhysicalMaterial({
      color: 0xd8eef2,
      transparent: true,
      opacity: 0.16,
      roughness: 0.05,
      metalness: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
  );
  freezeStaticMatrices(railGlass);
  grp.add(railGlass);
  gtaoHidden.push(railGlass);
  mirrorHidden.push(railGlass);

  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xfff4df,
    emissive: 0xffd28a,
    emissiveIntensity: 1.0,
    roughness: 0.3,
  });
  const lmpMesh = new THREE.Mesh(Lmp.build(), lampMat);
  freezeStaticMatrices(lmpMesh);
  grp.add(lmpMesh);
  gtaoHidden.push(lmpMesh);

  return {
    group: grp,
    lampMat,
    gtaoHidden,
    mirrorHidden,
    applyPreset(pr: SkyPreset) {
      lampMat.emissiveIntensity = 0.6 + pr.lanternGlow + pr.floodGlow * 0.85;
      cityWinMat.emissiveIntensity = 0.12 + pr.lanternGlow * 0.42;
      cityGlassMat.emissiveIntensity = 0.04 + pr.lanternGlow * 0.3;
    },
  };
}
