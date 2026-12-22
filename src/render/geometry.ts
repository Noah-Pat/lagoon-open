import * as THREE from "three";
import { L, lerp, NETH, POST_H, POST_X, TAU } from "../core/constants";
import type { RGB } from "../core/types";

export const WHITE: RGB = [1, 1, 1];
export const rgb = (a: RGB): THREE.Color => new THREE.Color().setRGB(a[0], a[1], a[2]);
const BOX_FACES: Array<[RGB, RGB, RGB]> = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
  [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]],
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

export function createSharedGeos() {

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
    gullWing: buildPrim((b) => {
      b.tri(b.vert(0, 0, 0.08, 0, 1, 0, 0, 0, WHITE), b.vert(0.45, 0.04, -0.02, 0, 1, 0, 1, 0.5, WHITE), b.vert(0, 0, -0.08, 0, 1, 0, 0, 1, WHITE));
    }),
    ball: buildPrim((b) => b.addSphere(0, 0, 0, 1, 1, 1, 32, 22, WHITE)),
    torus: new THREE.TorusGeometry(1, 0.1, 16, 48),
  };
}

export type SharedGeos = ReturnType<typeof createSharedGeos>;
