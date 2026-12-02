import * as THREE from "three";
import { L, lerp, NETH, POST_H, POST_X, TAU } from "../core/constants";
import type { RGB } from "../core/types";
import { vnoise2 } from "./textures";

export const WHITE: RGB = [1, 1, 1];
export const rgb = (a: RGB): THREE.Color => new THREE.Color().setRGB(a[0], a[1], a[2]);
const BOX_FACES: Array<[RGB, RGB, RGB]> = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
  [[0, 1, 0], [0, 0, -1], [1, 0, 0]], [[0, -1, 0], [0, 0, 1], [1, 0, 0]],
  [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
];
const QUAD_PTS: Array<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

export class MeshBuilder {
  public p: number[] = []; public n: number[] = []; public u: number[] = []; public c: number[] = []; public i: number[] = []; public v = 0;

  public vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, col: RGB): number {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.u.push(u, v); this.c.push(col[0], col[1], col[2]);
    return this.v++;
  }
  public tri(a: number, b: number, c: number): void { this.i.push(a, b, c); }
  public quad(a: number, b: number, c: number, d: number): void { this.i.push(a, b, c, a, c, d); }

  public addBox(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, col: RGB, uvScale = 0): void {
    for (const [N, U, V] of BOX_FACES) {
      const b = this.v, sx = N[0] * hx, sy = N[1] * hy, sz = N[2] * hz;
      const ux = U[0] * hx, uy = U[1] * hy, uz = U[2] * hz, vx = V[0] * hx, vy = V[1] * hy, vz = V[2] * hz;
      for (const [pu, pv] of QUAD_PTS) {
        const px = cx + sx + ux * pu + vx * pv, py = cy + sy + uy * pu + vy * pv, pz = cz + sz + uz * pu + vz * pv;
        this.vert(px, py, pz, N[0], N[1], N[2], uvScale ? px / uvScale : pu * 0.5 + 0.5, uvScale ? pz / uvScale : pv * 0.5 + 0.5, col);
      }
      this.quad(b, b + 1, b + 2, b + 3);
    }
  }

  public addCyl(cx: number, cy: number, cz: number, r0: number, r1: number, y0: number, y1: number, seg: number, col: RGB, caps = true): void {
    const b = this.v, dy = y1 - y0, dr = r0 - r1, nl = Math.sqrt(dy * dy + dr * dr) || 1, nr = dy / nl, ny = dr / nl;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * TAU, ca = Math.cos(a), sa = Math.sin(a);
      this.vert(cx + ca * r0, cy + y0, cz + sa * r0, ca * nr, ny, sa * nr, i / seg, 0, col);
      this.vert(cx + ca * r1, cy + y1, cz + sa * r1, ca * nr, ny, sa * nr, i / seg, 1, col);
    }
    for (let i = 0; i < seg; i++) this.quad(b + i * 2, b + i * 2 + 2, b + i * 2 + 3, b + i * 2 + 1);
    if (caps) {
      for (const [rad, y, sign] of [[r1, y1, 1], [r0, y0, -1]]) {
        if (rad <= 1e-4) continue;
        const c = this.vert(cx, cy + y, cz, 0, sign, 0, 0.5, 0.5, col);
        for (let i = 0; i <= seg; i++) { const a = (i / seg) * TAU; this.vert(cx + Math.cos(a) * rad, cy + y, cz + Math.sin(a) * rad, 0, sign, 0, 0.5, 0.5, col); }
        for (let i = 0; i < seg; i++) sign > 0 ? this.tri(c, c + i + 2, c + i + 1) : this.tri(c, c + i + 1, c + i + 2);
      }
    }
  }

  public addSphere(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, segU: number, segV: number, col: RGB): void {
    const b = this.v, row = segU + 1;
    for (let j = 0; j <= segV; j++) {
      const th = (j / segV) * Math.PI, st = Math.sin(th), ct = Math.cos(th);
      for (let i = 0; i <= segU; i++) {
        const ph = (i / segU) * TAU, nx = st * Math.cos(ph), nz = st * Math.sin(ph);
        const ix = nx / rx, iy = ct / ry, iz = nz / rz, nl = Math.sqrt(ix * ix + iy * iy + iz * iz) || 1;
        this.vert(cx + nx * rx, cy + ct * ry, cz + nz * rz, ix / nl, iy / nl, iz / nl, i / segU, 1 - j / segV, col);
      }
    }
    for (let j = 0; j < segV; j++) for (let i = 0; i < segU; i++) { const a = b + j * row + i; this.quad(a, a + 1, a + row + 1, a + row); }
  }

  public build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i); g.computeBoundingSphere();
    return g;
  }
}

export const buildPrim = (fn: (b: MeshBuilder) => void): THREE.BufferGeometry => { const b = new MeshBuilder(); fn(b); return b.build(); };

const netTop = (x: number) => { const ax = Math.abs(x) / POST_X; return NETH + (POST_H - NETH) * ax * ax; };

export const ISLANDS: Array<[number, number, number, number, number, RGB]> = [
  [-58, 92, 26, 13, 18, [0.16, 0.24, 0.20]], [-22, 108, 16, 7.5, 12, [0.18, 0.25, 0.22]],
  [48, 98, 22, 10.5, 16, [0.15, 0.22, 0.19]], [82, 74, 18, 8, 14, [0.17, 0.24, 0.20]], [-86, 56, 20, 9, 15, [0.16, 0.23, 0.20]],
];

export function islandPoint(def: [number, number, number, number, number, RGB], a: number, t: number): [number, number, number] {
  const [cx, cz, rx, h, rz] = def;
  const cr = (1 - t * 0.96) * (0.82 + 0.18 * Math.sin(a * 3 + cx) + 0.1 * Math.cos(a * 5 + cz));
  return [cx + Math.cos(a) * rx * cr, -1.6 + t ** 0.85 * h, cz + Math.sin(a) * rz * cr];
}

function buildCrowdGeos() {
  const hairShort = new THREE.SphereGeometry(1, 10, 6, 0, TAU, 0, Math.PI * 0.52);
  hairShort.scale(0.114, 0.104, 0.114); hairShort.rotateX(-0.34); hairShort.translate(0, 0.70, -0.005);
  const mkArm = (s: number) => buildPrim((b) => { b.addBox(s * 0.05, -0.17, 0.02, 0.042, 0.14, 0.042, WHITE); b.addSphere(s * 0.05, -0.32, 0.02, 0.044, 0.044, 0.044, 6, 4, WHITE); });
  return {
    head: buildPrim((b) => {
      b.addCyl(0, 0.54, 0, 0.045, 0.048, 0, 0.09, 8, WHITE);
      b.addSphere(0, 0.68, 0.01, 0.105, 0.115, 0.105, 10, 8, WHITE);
      for (const s of [-1, 1]) b.addSphere(s * 0.038, 0.695, 0.098, 0.014, 0.015, 0.01, 6, 4, [0.16, 0.14, 0.14]);
    }),
    hairShort,
    hairLong: buildPrim((b) => {
      b.addSphere(0, 0.71, -0.012, 0.116, 0.108, 0.118, 10, 7, WHITE);
      b.addBox(0, 0.61, -0.075, 0.108, 0.11, 0.048, WHITE);
      for (const s of [-1, 1]) b.addBox(s * 0.098, 0.62, -0.01, 0.028, 0.095, 0.065, WHITE);
    }),
    hairBun: buildPrim((b) => { b.addSphere(0, 0.705, -0.008, 0.113, 0.102, 0.113, 10, 6, WHITE); b.addSphere(0, 0.815, -0.055, 0.055, 0.052, 0.055, 8, 6, WHITE); }),
    sunHat: buildPrim((b) => {
      b.addCyl(0, 0.745, 0.005, 0.215, 0.20, 0, 0.018, 14, WHITE);
      b.addCyl(0, 0.76, 0.005, 0.112, 0.096, 0, 0.088, 12, WHITE);
      b.addCyl(0, 0.762, 0.005, 0.116, 0.114, 0, 0.024, 12, [0.35, 0.35, 0.38]);
    }),
    shirt: buildPrim((b) => { b.addBox(0, 0.34, 0, 0.16, 0.21, 0.10, WHITE); b.addSphere(0, 0.53, 0, 0.16, 0.05, 0.10, 8, 4, WHITE); }),
    shorts: buildPrim((b) => b.addBox(0, 0.08, 0.05, 0.15, 0.08, 0.13, WHITE)),
    legs: buildPrim((b) => { for (const s of [-1, 1]) b.addCyl(s * 0.075, -0.14, 0.13, 0.044, 0.038, 0, 0.22, 7, WHITE); }),
    shoes: buildPrim((b) => { for (const s of [-1, 1]) b.addBox(s * 0.075, -0.165, 0.165, 0.048, 0.032, 0.078, WHITE); }),
    armR: mkArm(1), armL: mkArm(-1),
    sleeveR: buildPrim((b) => b.addBox(0.05, -0.055, 0.02, 0.052, 0.07, 0.052, WHITE)),
    sleeveL: buildPrim((b) => b.addBox(-0.05, -0.055, 0.02, 0.052, 0.07, 0.052, WHITE)),
  };
}

export function createSharedGeos() {
  const islands = buildPrim((b) => {
    const sand: RGB = [0.68, 0.56, 0.36];
    for (const def of ISLANDS) {
      const col = def[5], segU = 48, segV = 16, base = b.v, row = segU + 1;
      for (let j = 0; j <= segV; j++) for (let i = 0; i <= segU; i++) {
        const t = j / segV, a = (i / segU) * TAU, [px, py, pz] = islandPoint(def, a, t);
        const jit = (vnoise2(px * 0.4, pz * 0.4) - 0.5) * 0.12, k = 0.8 + t * 0.4 + jit;
        const c: RGB = t < 0.16 ? sand : t < 0.22 ? [lerp(sand[0], col[0], 0.5), lerp(sand[1], col[1], 0.5), lerp(sand[2], col[2], 0.5)] : [col[0] * k, col[1] * k, col[2] * k];
        const ny = 0.55 + 0.45 * t, nx = Math.cos(a) * (1 - t * 0.5), nz = Math.sin(a) * (1 - t * 0.5), nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        b.vert(px, py + (t > 0.2 ? (vnoise2(px * 0.5, pz * 0.5) - 0.5) * 0.8 : 0), pz, nx / nl, ny / nl, nz / nl, i / segU, t, c);
      }
      for (let j = 0; j < segV; j++) for (let i = 0; i < segU; i++) { const a = base + j * row + i; b.quad(a, a + 1, a + row + 1, a + row); }
    }
  });
  islands.computeVertexNormals();

  return {
    court: buildPrim((b) => {
      const v0 = b.vert(-9.5, 0.015, -5.0, 0, 1, 0, 0, 0, WHITE), v1 = b.vert(9.5, 0.015, -5.0, 0, 1, 0, 1, 0, WHITE);
      const v2 = b.vert(9.5, 0.015, L + 5.0, 0, 1, 0, 1, 1, WHITE), v3 = b.vert(-9.5, 0.015, L + 5.0, 0, 1, 0, 0, 1, WHITE);
      b.quad(v0, v3, v2, v1);
    }),
    net: buildPrim((b) => {
      for (let j = 0; j <= 8; j++) for (let i = 0; i <= 44; i++) {
        const tx = i / 44, ty = j / 8, x = lerp(-POST_X, POST_X, tx);
        b.vert(x, ty * (netTop(x) - 0.05), 0, 0, 0, -1, tx * 28, ty * 4.5, WHITE);
      }
      for (let j = 0; j < 8; j++) for (let i = 0; i < 44; i++) { const a = j * 45 + i; b.quad(a, a + 1, a + 46, a + 45); }
    }),
    netTape: buildPrim((b) => {
      const col: RGB = [0.96, 0.94, 0.88];
      for (let i = 0; i <= 44; i++) {
        const x = lerp(-POST_X, POST_X, i / 44), yt = netTop(x);
        b.vert(x, yt - 0.055, -0.022, 0, 0, -1, 0, 0, col); b.vert(x, yt, -0.022, 0, 0.5, -0.86, 0, 1, col);
        b.vert(x, yt, 0.022, 0, 0.5, 0.86, 0, 1, col); b.vert(x, yt - 0.055, 0.022, 0, 0, 1, 0, 0, col);
      }
      for (let i = 0; i < 44; i++) { const k = i * 4; b.quad(k, k + 4, k + 5, k + 1); b.quad(k + 1, k + 5, k + 6, k + 2); b.quad(k + 2, k + 6, k + 7, k + 3); }
    }),
    islands,
    crowd: buildCrowdGeos(),
    gullWing: buildPrim((b) => {
      b.tri(b.vert(0, 0, 0.08, 0, 1, 0, 0, 0, WHITE), b.vert(0.45, 0.04, -0.02, 0, 1, 0, 1, 0.5, WHITE), b.vert(0, 0, -0.08, 0, 1, 0, 0, 1, WHITE));
    }),
    ball: buildPrim((b) => b.addSphere(0, 0, 0, 1, 1, 1, 32, 22, WHITE)),
    torus: new THREE.TorusGeometry(1, 0.1, 16, 48),
  };
}

export type SharedGeos = ReturnType<typeof createSharedGeos>;
