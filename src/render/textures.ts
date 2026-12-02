import * as THREE from "three";
import { clamp, DW, HW, L, lerp, NET, smoothstep, SVC, TAU, VENUES } from "../core/constants";
import type { RGB, VenueId } from "../core/types";

const INV_U32 = 1 / 4294967296;
const IS_LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export function ihash(i: number, j: number): number {
  let n = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) * INV_U32;
}

export function vnoise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = ihash(ix, iy);
  const b = ihash(ix + 1, iy);
  const c = ihash(ix, iy + 1);
  const d = ihash(ix + 1, iy + 1);
  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

/**
 * Evaluates exact 2D value noise for an entire scanline x(px) = xStart + px * dx at fixed y.
 * Exploits bilinear commutativity + monotonic x to evaluate each integer cell edge at most once.
 */
function fillNoiseRow(out: Float32Array, width: number, xStart: number, dx: number, y: number): void {
  const iy = Math.floor(y);
  const iy1 = iy + 1;
  const fy = y - iy;
  const uy = fy * fy * (3 - 2 * fy);
  const yHash0 = Math.imul(iy, 668265263);
  const yHash1 = Math.imul(iy1, 668265263);

  let prevIx = 0x7fffffff;
  let v0 = 0;
  let v1 = 0;

  for (let px = 0; px < width; px++) {
    const nx = xStart + px * dx;
    const ix = Math.floor(nx);
    if (ix !== prevIx) {
      if (ix === prevIx + 1) {
        v0 = v1;
      } else {
        const xh = Math.imul(ix, 374761393);
        let n0 = (xh + yHash0) | 0;
        n0 = Math.imul(n0 ^ (n0 >>> 13), 1274126177);
        const h0 = ((n0 ^ (n0 >>> 16)) >>> 0) * INV_U32;
        let n1 = (xh + yHash1) | 0;
        n1 = Math.imul(n1 ^ (n1 >>> 13), 1274126177);
        const h1 = ((n1 ^ (n1 >>> 16)) >>> 0) * INV_U32;
        v0 = h0 + (h1 - h0) * uy;
      }
      const xh1 = Math.imul(ix + 1, 374761393);
      let n2 = (xh1 + yHash0) | 0;
      n2 = Math.imul(n2 ^ (n2 >>> 13), 1274126177);
      const h2 = ((n2 ^ (n2 >>> 16)) >>> 0) * INV_U32;
      let n3 = (xh1 + yHash1) | 0;
      n3 = Math.imul(n3 ^ (n3 >>> 13), 1274126177);
      const h3 = ((n3 ^ (n3 >>> 16)) >>> 0) * INV_U32;
      v1 = h2 + (h3 - h2) * uy;
      prevIx = ix;
    }
    const fx = nx - ix;
    const ux = fx * fx * (3 - 2 * fx);
    out[px] = v0 + (v1 - v0) * ux;
  }
}

/** Tiled power-of-two value noise scanline (matches tvnoise with mask = per - 1). */
function fillTiledNoiseRowPow2(out: Float32Array, width: number, dx: number, y: number, mask: number): void {
  const iy = Math.floor(y);
  const fy = y - iy;
  const uy = fy * fy * (3 - 2 * fy);
  const yHash0 = Math.imul((iy & mask) + 911, 668265263);
  const yHash1 = Math.imul(((iy + 1) & mask) + 911, 668265263);

  let prevIx = 0x7fffffff;
  let v0 = 0;
  let v1 = 0;

  for (let px = 0; px < width; px++) {
    const nx = px * dx;
    const ix = nx | 0;
    if (ix !== prevIx) {
      if (ix === prevIx + 1) {
        v0 = v1;
      } else {
        const xh = Math.imul(ix & mask, 374761393);
        let n0 = (xh + yHash0) | 0;
        n0 = Math.imul(n0 ^ (n0 >>> 13), 1274126177);
        const h0 = ((n0 ^ (n0 >>> 16)) >>> 0) * INV_U32;
        let n1 = (xh + yHash1) | 0;
        n1 = Math.imul(n1 ^ (n1 >>> 13), 1274126177);
        const h1 = ((n1 ^ (n1 >>> 16)) >>> 0) * INV_U32;
        v0 = h0 + (h1 - h0) * uy;
      }
      const xh1 = Math.imul((ix + 1) & mask, 374761393);
      let n2 = (xh1 + yHash0) | 0;
      n2 = Math.imul(n2 ^ (n2 >>> 13), 1274126177);
      const h2 = ((n2 ^ (n2 >>> 16)) >>> 0) * INV_U32;
      let n3 = (xh1 + yHash1) | 0;
      n3 = Math.imul(n3 ^ (n3 >>> 13), 1274126177);
      const h3 = ((n3 ^ (n3 >>> 16)) >>> 0) * INV_U32;
      v1 = h2 + (h3 - h2) * uy;
      prevIx = ix;
    }
    const fx = nx - ix;
    const ux = fx * fx * (3 - 2 * fx);
    out[px] = v0 + (v1 - v0) * ux;
  }
}

function packRGBA(r: number, g: number, b: number): number {
  const rb = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
  const gb = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
  const bb = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
  return IS_LE
    ? 0xff000000 | (bb << 16) | (gb << 8) | rb
    : (rb << 24) | (gb << 16) | (bb << 8) | 0xff;
}

function packGray(v: number): number {
  const b = v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
  return IS_LE ? 0xff000000 | (b << 16) | (b << 8) | b : (b << 24) | (b << 16) | (b << 8) | 0xff;
}

export function canvasTex(c: HTMLCanvasElement, wrap: THREE.Wrapping, srgb: boolean, aniso: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = wrap;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

function dataTex(
  data: Uint8Array<ArrayBuffer>,
  width: number,
  height: number,
  wrap: THREE.Wrapping,
  srgb: boolean,
  aniso: number
): THREE.DataTexture {
  const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  t.flipY = true;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = wrap;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

function heightNormalTexRect(hgt: Float32Array, SW: number, SH: number, strength: number, aniso: number): THREE.DataTexture {
  const d = new Uint8Array(SW * SH * 4);
  const d32 = new Int32Array(d.buffer);
  const swm1 = SW - 1;
  const shm1 = SH - 1;

  for (let y = 0; y < SH; y++) {
    const row = y * SW;
    const rowU = (y > 0 ? y - 1 : 0) * SW;
    const rowD = (y < shm1 ? y + 1 : shm1) * SW;

    // Left edge (x = 0)
    {
      const nx = (hgt[row] - hgt[row + 1]) * strength;
      const ny = (hgt[rowD] - hgt[rowU]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[row] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }

    // Branchless interior
    for (let x = 1; x < swm1; x++) {
      const i = row + x;
      const nx = (hgt[i - 1] - hgt[i + 1]) * strength;
      const ny = (hgt[rowD + x] - hgt[rowU + x]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[i] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }

    // Right edge (x = swm1)
    {
      const i = row + swm1;
      const nx = (hgt[i - 1] - hgt[i]) * strength;
      const ny = (hgt[rowD + swm1] - hgt[rowU + swm1]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[i] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }
  }
  return dataTex(d, SW, SH, THREE.ClampToEdgeWrapping, false, aniso);
}

function heightNormalTex(
  hgt: Float32Array,
  S: number,
  strength: number,
  wrap: boolean,
  aniso: number
): THREE.DataTexture {
  const d = new Uint8Array(S * S * 4);
  const d32 = new Int32Array(d.buffer);
  const sm1 = S - 1;

  for (let y = 0; y < S; y++) {
    const row = y * S;
    const rowU = (y > 0 ? y - 1 : wrap ? sm1 : 0) * S;
    const rowD = (y < sm1 ? y + 1 : wrap ? 0 : sm1) * S;

    // x = 0
    {
      const xl = wrap ? sm1 : 0;
      const nx = (hgt[row + xl] - hgt[row + 1]) * strength;
      const ny = (hgt[rowD] - hgt[rowU]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[row] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }

    // Branchless interior
    for (let x = 1; x < sm1; x++) {
      const i = row + x;
      const nx = (hgt[i - 1] - hgt[i + 1]) * strength;
      const ny = (hgt[rowD + x] - hgt[rowU + x]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[i] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }

    // x = sm1
    {
      const i = row + sm1;
      const xr = wrap ? 0 : sm1;
      const nx = (hgt[i - 1] - hgt[row + xr]) * strength;
      const ny = (hgt[rowD + sm1] - hgt[rowU + sm1]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[i] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }
  }
  return dataTex(d, S, S, wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping, false, aniso);
}

export interface CourtTexSet {
  map: THREE.Texture;
  rough: THREE.Texture;
  normal: THREE.Texture;
}

export const CLASSIC_BOUNDS = { x0: -9.95, x1: 9.95, z0: -6.6, z1: L + 6.6 };
export const CITY_BOUNDS = { x0: -12.0, x1: 12.0, z0: -9.6, z1: L + 7.6 };

function covFast(dist: number, hw: number, invTx: number): number {
  const v = (hw - (dist < 0 ? -dist : dist)) * invTx + 0.5;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function mkClassicCourtTex(aniso: number): CourtTexSet {
  const { x0, x1, z0, z1 } = CLASSIC_BOUNDS;
  const SW = 1024;
  const SH = 1024;
  const NHW = 512;
  const NHH = 512;
  const spanX = x1 - x0;
  const spanZ = z1 - z0;
  const dx = spanX / SW;
  const invTxX = SW / spanX;
  const invTxZ = SH / spanZ;
  const xStart = x0 + 0.5 * dx;

  const d = new Uint8Array(SW * SH * 4);
  const d32 = new Int32Array(d.buffer);
  const rd = new Uint8Array(SW * SH * 4);
  const rd32 = new Int32Array(rd.buffer);
  const hgt = new Float32Array(NHW * NHH);

  // Precompute x-only terms (Gaussians & coordinates)
  const xs = new Float32Array(SW);
  const expXBase = new Float32Array(SW);
  const expXSvc = new Float32Array(SW);
  for (let px = 0; px < SW; px++) {
    const x = xStart + px * dx;
    xs[px] = x;
    const xb = x / 2.5;
    expXBase[px] = Math.exp(-xb * xb);
    const xt = x / 1.3;
    expXSvc[px] = Math.exp(-xt * xt);
  }

  const n09 = new Float32Array(SW);
  const n42 = new Float32Array(SW);
  const n23 = new Float32Array(SW);
  const n16 = new Float32Array(NHW);

  const svcNear = NET - SVC;
  const svcFar = NET + SVC;
  const dwLim = DW + 0.04;
  const hwLim = HW + 0.03;

  for (let py = 0; py < SH; py++) {
    const z = z0 + (1 - (py + 0.5) / SH) * spanZ;
    const band = Math.floor((z - NET) / 1.49 + 100.5) & 1 ? 1.11 : 0.9;
    const rBase = 66 * band;
    const gBase = 128 * band;
    const bBase = 46 * band;

    const zb0 = (z + 0.75) / 1.3;
    const zb1 = (z - (L + 0.75)) / 1.3;
    const eZBase0 = Math.exp(-zb0 * zb0);
    const eZBase1 = Math.exp(-zb1 * zb1);
    const expZBase = eZBase0 > eZBase1 ? eZBase0 : eZBase1;

    const zt0 = (z - svcNear) / 0.9;
    const zt1 = (z - svcFar) / 0.9;
    const eZSvc0 = Math.exp(-zt0 * zt0);
    const eZSvc1 = Math.exp(-zt1 * zt1);
    const expZSvc = 0.32 * (eZSvc0 > eZSvc1 ? eZSvc0 : eZSvc1);
    const hasWearRow = expZBase > 0.002 || expZSvc > 0.002;
    const evenY = (py & 1) === 0;

    if (evenY) {
      fillNoiseRow(n09, SW, xStart * 0.9, dx * 0.9, z * 0.9);
      fillNoiseRow(n16, NHW, xStart * 16, dx * 32, z * 16);
    }
    fillNoiseRow(n42, SW, xStart * 4.2, dx * 4.2, z * 4.2);
    if (hasWearRow) {
      fillNoiseRow(n23, SW, xStart * 2.3 + 7, dx * 2.3, z * 2.3);
    }

    const zInSides = z >= -0.04 && z <= L + 0.04;
    const zInSvcCenter = z >= svcNear - 0.03 && z <= svcFar + 0.03;
    const zInTick = (z >= 0 && z <= 0.34) || (z >= L - 0.34 && z <= L);
    const lcBaseRow = Math.max(covFast(z, 0.048, invTxZ), covFast(z - L, 0.048, invTxZ));
    const lcSvcRow = Math.max(covFast(z - svcNear, 0.032, invTxZ), covFast(z - svcFar, 0.032, invTxZ));
    const yHash = Math.imul(py, 668265263);
    const row = py * SW;
    const hRow = (py >> 1) * NHW;

    for (let px = 0; px < SW; px++) {
      const x = xs[px];
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const fine = (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * 16;

      const blot = (n09[px] - 0.5) * 14 + (n42[px] - 0.5) * 8;
      let r = rBase + fine * 0.55 + blot * 0.5;
      let gr = gBase + fine + blot;
      let b = bBase + fine * 0.35 + blot * 0.3;

      let w = 0;
      let wBase = 0;
      if (hasWearRow) {
        wBase = expXBase[px] * expZBase;
        const wSvc = expXSvc[px] * expZSvc;
        const wRaw = wBase > wSvc ? wBase : wSvc;
        if (wRaw > 0.001) {
          w = wRaw * (0.5 + 0.7 * n23[px]);
          if (w > 0.9) w = 0.9;
          r = r + (170 + fine - r) * w;
          gr = gr + (146 + fine * 0.8 - gr) * w;
          b = b + (96 + fine * 0.5 - b) * w;
        }
      }

      let lc = 0;
      const ax = x < 0 ? -x : x;
      if (ax <= dwLim + 0.08) {
        if (zInSides) {
          const c1 = covFast(ax - DW, 0.035, invTxX);
          const c2 = covFast(ax - HW, 0.032, invTxX);
          lc = c1 > c2 ? c1 : c2;
        }
        if (ax <= dwLim && lcBaseRow > lc) lc = lcBaseRow;
        if (ax <= hwLim && lcSvcRow > lc) lc = lcSvcRow;
        if (zInSvcCenter || zInTick) {
          const cc = covFast(x, 0.032, invTxX);
          if (cc > lc) lc = cc;
        }
        if (lc > 0) {
          if (wBase > 0.002) {
            const wb = wBase > 1 ? 1 : wBase;
            lc *= 1 - wb * 0.45 * (0.6 + 0.4 * vnoise2(x * 6, z * 6));
          }
          r = r + (246 - r) * lc;
          gr = gr + (246 - gr) * lc;
          b = b + (240 - b) * lc;
        }
      }

      const idx = row + px;
      d32[idx] = packRGBA(r, gr, b);
      if (evenY && (px & 1) === 0) {
        const hx = px >> 1;
        hgt[hRow + hx] = fine * 0.05 + (n16[hx] - 0.5) * 0.7 - w * 0.3 + lc * 0.4;
      }
      const baseRough = 0.93 - 0.11 * w;
      const rough = (baseRough + (0.62 - baseRough) * lc) * 255;
      rd32[idx] = packGray(rough);
    }
  }

  return {
    map: dataTex(d, SW, SH, THREE.ClampToEdgeWrapping, true, aniso),
    rough: dataTex(rd, SW, SH, THREE.ClampToEdgeWrapping, false, aniso),
    normal: heightNormalTexRect(hgt, NHW, NHH, 0.5, aniso),
  };
}

export function mkCityCourtTex(aniso: number): CourtTexSet {
  const { x0, x1, z0, z1 } = CITY_BOUNDS;
  const SW = 1024;
  const SH = 1024;
  const NHW = 512;
  const NHH = 512;
  const spanX = x1 - x0;
  const spanZ = z1 - z0;
  const dx = spanX / SW;
  const invTxX = SW / spanX;
  const invTxZ = SH / spanZ;
  const xStart = x0 + 0.5 * dx;

  const d = new Uint8Array(SW * SH * 4);
  const d32 = new Int32Array(d.buffer);
  const rd = new Uint8Array(SW * SH * 4);
  const rd32 = new Int32Array(rd.buffer);
  const hgt = new Float32Array(NHW * NHH);

  const xs = new Float32Array(SW);
  for (let px = 0; px < SW; px++) xs[px] = xStart + px * dx;

  const n06 = new Float32Array(SW);
  const n30 = new Float32Array(SW);
  const n22 = new Float32Array(NHW);

  const svcNear = NET - SVC;
  const svcFar = NET + SVC;
  const dwLim = DW + 0.04;
  const hwLim = HW + 0.03;
  const roughBasePacked = packGray(0.62 * 255);

  for (let py = 0; py < SH; py++) {
    const z = z0 + (1 - (py + 0.5) / SH) * spanZ;
    const inPlayZ = z >= 0 && z <= L;
    const edgeZ = z < -9.45 || z > L + 7.45;
    const evenY = (py & 1) === 0;

    if (evenY) {
      fillNoiseRow(n06, SW, xStart * 0.6, dx * 0.6, z * 0.6);
      fillNoiseRow(n22, NHW, xStart * 22.0, dx * 44.0, z * 22.0);
    }
    fillNoiseRow(n30, SW, xStart * 3.0, dx * 3.0, z * 3.0);

    const zInSides = z >= -0.04 && z <= L + 0.04;
    const zInSvcCenter = z >= svcNear - 0.03 && z <= svcFar + 0.03;
    const zInTick = (z >= 0 && z <= 0.34) || (z >= L - 0.34 && z <= L);
    const lcBaseRow = Math.max(covFast(z, 0.048, invTxZ), covFast(z - L, 0.048, invTxZ));
    const lcSvcRow = Math.max(covFast(z - svcNear, 0.032, invTxZ), covFast(z - svcFar, 0.032, invTxZ));
    const yHash = Math.imul(py, 668265263);
    const row = py * SW;
    const hRow = (py >> 1) * NHW;

    for (let px = 0; px < SW; px++) {
      const x = xs[px];
      const ax = x < 0 ? -x : x;
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const fine = (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * 7;

      let r: number;
      let gr: number;
      let b: number;
      if (edgeZ || ax > 11.85) {
        r = 228;
        gr = 228;
        b = 222;
      } else {
        const mott = (n06[px] - 0.5) * 7 + (n30[px] - 0.5) * 4 + fine;
        if (inPlayZ && ax <= DW) {
          r = 34 + mott;
          gr = 66 + mott;
          b = 132 + mott;
        } else {
          r = 58 + mott;
          gr = 112 + mott;
          b = 74 + mott;
        }
      }

      let lc = 0;
      if (ax <= dwLim + 0.08) {
        if (zInSides) {
          const c1 = covFast(ax - DW, 0.035, invTxX);
          const c2 = covFast(ax - HW, 0.032, invTxX);
          lc = c1 > c2 ? c1 : c2;
        }
        if (ax <= dwLim && lcBaseRow > lc) lc = lcBaseRow;
        if (ax <= hwLim && lcSvcRow > lc) lc = lcSvcRow;
        if (zInSvcCenter || zInTick) {
          const cc = covFast(x, 0.032, invTxX);
          if (cc > lc) lc = cc;
        }
        if (lc > 0) {
          r = r + (240 - r) * lc;
          gr = gr + (240 - gr) * lc;
          b = b + (234 - b) * lc;
        }
      }

      const idx = row + px;
      d32[idx] = packRGBA(r, gr, b);
      if (evenY && (px & 1) === 0) {
        const hx = px >> 1;
        hgt[hRow + hx] = fine * 0.03 + (n22[hx] - 0.5) * 0.5 + lc * 0.4;
      }
      rd32[idx] = lc > 0 ? packGray((0.62 + (0.5 - 0.62) * lc) * 255) : roughBasePacked;
    }
  }

  return {
    map: dataTex(d, SW, SH, THREE.ClampToEdgeWrapping, true, aniso),
    rough: dataTex(rd, SW, SH, THREE.ClampToEdgeWrapping, false, aniso),
    normal: heightNormalTexRect(hgt, NHW, NHH, 0.45, aniso),
  };
}

export function mkPaverTex(aniso: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  g.fillStyle = "#8d8679";
  g.fillRect(0, 0, S, S);
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 2; i++) {
      const v = 196 + Math.floor(ihash(i, j + 40) * 22) - 11;
      g.fillStyle = `rgb(${v},${v - 8},${v - 22})`;
      g.fillRect(i * 128 + 2, j * 64 + 2, 124, 60);
      for (let k = 0; k < 140; k++) {
        const w = v - 20 + ihash(k, i * 9 + j) * 30;
        g.fillStyle = `rgba(${w},${w - 8},${w - 22},0.5)`;
        g.fillRect(i * 128 + 2 + ihash(k, 1 + i) * 122, j * 64 + 2 + ihash(k, 2 + j) * 58, 2, 2);
      }
    }
  }
  return canvasTex(c, THREE.RepeatWrapping, true, aniso);
}

export function mkWindowTex(aniso: number): { map: THREE.CanvasTexture; lit: THREE.CanvasTexture } {
  const S = 256;
  const a = document.createElement("canvas");
  const e = document.createElement("canvas");
  a.width = a.height = e.width = e.height = S;
  const ga = a.getContext("2d")!;
  const ge = e.getContext("2d")!;
  ga.fillStyle = "#c9c6bf";
  ga.fillRect(0, 0, S, S);
  ge.fillStyle = "#000";
  ge.fillRect(0, 0, S, S);
  for (let j = 0; j < 8; j++) {
    for (let i = 0; i < 8; i++) {
      const x = i * 32 + 5;
      const y = j * 32 + 6;
      const k = ihash(i, j + 77);
      ga.fillStyle = k < 0.5 ? "#2a3440" : "#34404c";
      ga.fillRect(x, y, 22, 20);
      ga.fillStyle = "rgba(255,255,255,0.08)";
      ga.fillRect(x, y, 22, 6);
      if (ihash(i, j + 91) < 0.38) {
        ge.fillStyle = ihash(i, j + 3) < 0.7 ? "#ffd59a" : "#cfe4ff";
        ge.fillRect(x, y, 22, 20);
      }
    }
  }
  return {
    map: canvasTex(a, THREE.RepeatWrapping, true, aniso),
    lit: canvasTex(e, THREE.RepeatWrapping, true, aniso),
  };
}

export function mkGlassTex(aniso: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  g.fillStyle = "#9fb4c4";
  g.fillRect(0, 0, S, S);
  for (let j = 0; j < 8; j++) {
    g.fillStyle = "#5a6670";
    g.fillRect(0, j * 32, S, 6);
  }
  for (let i = 0; i < 8; i++) {
    g.fillStyle = "#3d464e";
    g.fillRect(i * 32, 0, 3, S);
  }
  return canvasTex(c, THREE.RepeatWrapping, true, aniso);
}

export function mkCrestTex(aniso: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  g.strokeStyle = "#d8c27a";
  g.lineWidth = 7;
  g.beginPath();
  g.arc(S / 2, S / 2, S / 2 - 8, 0, TAU);
  g.stroke();
  g.lineWidth = 2.5;
  g.beginPath();
  g.arc(S / 2, S / 2, S / 2 - 20, 0, TAU);
  g.stroke();
  for (const s of [-1, 1]) {
    g.save();
    g.translate(S / 2, S / 2);
    g.rotate(s * 0.62);
    g.lineWidth = 6;
    g.beginPath();
    g.ellipse(0, -34, 26, 36, 0, 0, TAU);
    g.stroke();
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(0, 2);
    g.lineTo(0, 70);
    g.stroke();
    g.restore();
  }
  g.fillStyle = "#e9e3c8";
  g.beginPath();
  g.arc(S / 2, S / 2 + 50, 13, 0, TAU);
  g.fill();
  g.font = "900 19px 'Trebuchet MS',sans-serif";
  g.fillStyle = "#d8c27a";
  g.textAlign = "center";
  g.fillText("LAGOON OPEN", S / 2, S - 44);
  return canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso);
}

function mkCourtTex(venueId: VenueId, aniso: number): CourtTexSet {
  const v = VENUES[venueId];
  const S = 1024;
  const NH = 512;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  const img = g.createImageData(S, S);
  const d32 = new Int32Array(img.data.buffer);

  const rd = new Uint8Array(S * S * 4);
  const rd32 = new Int32Array(rd.buffer);
  const hgt = new Float32Array(NH * NH);

  const x0 = -9.5;
  const z0 = -5.0;
  const spanX = 19.0;
  const spanZ = 33.77;
  const dx = spanX / S;
  const invTxX = S / spanX;
  const invTxZ = S / spanZ;
  const xStart = x0 + 0.5 * dx;

  const isCove = venueId === "cove";
  const isTerrace = venueId === "terrace";
  const fineMul = isCove ? 16 : 9;
  const n14Mul = isCove ? 20 : 12;
  const hgtMul = isCove ? 0.9 : 0.5;
  const inR = v.inPlayColor[0], inG = v.inPlayColor[1], inB = v.inPlayColor[2];
  const outR = v.outPlayColor[0], outG = v.outPlayColor[1], outB = v.outPlayColor[2];

  const xs = new Float32Array(S);
  const warmX = new Float32Array(S);
  const expXTerr = isTerrace ? new Float32Array(S) : null;
  for (let px = 0; px < S; px++) {
    const x = xStart + px * dx;
    xs[px] = x;
    warmX[px] = 1 + 0.04 * (x / 9.5);
    if (expXTerr) expXTerr[px] = Math.exp(-(x * x) / 6.0);
  }

  const n14 = new Float32Array(S);
  const n55 = new Float32Array(S);
  const n90 = new Float32Array(NH);
  const n12 = isCove ? new Float32Array(S) : null;

  const svcNear = NET - SVC;
  const svcFar = NET + SVC;
  const dwLim = DW + 0.04;
  const hwLim = HW + 0.03;

  for (let py = 0; py < S; py++) {
    const z = z0 + (1 - (py + 0.5) / S) * spanZ;
    const inPlayZ = z >= 0 && z <= L;
    const warmZ = 0.03 * (z / L - 0.5);
    const evenY = (py & 1) === 0;

    if (evenY) {
      fillNoiseRow(n14, S, xStart * 1.4, dx * 1.4, z * 1.4);
      fillNoiseRow(n90, NH, xStart * 9.0, dx * 18.0, z * 9.0);
      if (n12) fillNoiseRow(n12, S, xStart * 1.2, dx * 1.2, z * 1.2);
    }
    fillNoiseRow(n55, S, xStart * 5.5, dx * 5.5, z * 5.5);

    let stripeMul = 1;
    let wearZ = 0;
    if (isTerrace) {
      stripeMul = Math.floor((z + 10) / 1.45) & 1 ? 1.07 : 0.92;
      const dn = z - 0.5;
      const df = z - (L - 0.5);
      wearZ = (Math.exp(-(dn * dn) / 1.6) + Math.exp(-(df * df) / 1.6)) * 0.42;
    }

    const zInSides = z >= -0.04 && z <= L + 0.04;
    const zInSvcCenter = z >= svcNear - 0.03 && z <= svcFar + 0.03;
    const zInTick = (z >= 0 && z <= 0.34) || (z >= L - 0.34 && z <= L);
    const lcBaseRow = Math.max(covFast(z, 0.048, invTxZ), covFast(z - L, 0.048, invTxZ));
    const lcSvcRow = Math.max(covFast(z - svcNear, 0.033, invTxZ), covFast(z - svcFar, 0.033, invTxZ));
    const yHash = Math.imul(py, 668265263);
    const yHashR = Math.imul(py + 3, 668265263);
    const row = py * S;
    const hRow = (py >> 1) * NH;

    for (let px = 0; px < S; px++) {
      const x = xs[px];
      const ax = x < 0 ? -x : x;
      const inPlay = inPlayZ && ax <= DW;
      let r = inPlay ? inR : outR;
      let gr = inPlay ? inG : outG;
      let b = inPlay ? inB : outB;

      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const fine = (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * fineMul;
      const grain = (n14[px] - 0.5) * n14Mul + (n55[px] - 0.5) * 10 + fine;

      if (isTerrace) {
        let wear = expXTerr![px] * wearZ;
        if (wear > 0.45) wear = 0.45;
        r = r * stripeMul;
        gr = gr * stripeMul;
        b = b * stripeMul;
        if (wear > 0.001) {
          r += (148 - r) * wear;
          gr += (128 - gr) * wear;
          b += (74 - b) * wear;
        }
      } else if (isCove) {
        const sweep = Math.sin(z * 3.8 + n12![px] * 2.5) * 6;
        r += sweep;
        gr += sweep * 0.55;
        b += sweep * 0.35;
      }

      const warm = warmX[px] + warmZ;
      r = r * warm + grain;
      gr = gr * warm + grain;
      b = b * warm + grain;
      if (r < 0) r = 0; else if (r > 255) r = 255;
      if (gr < 0) gr = 0; else if (gr > 255) gr = 255;
      if (b < 0) b = 0; else if (b > 255) b = 255;

      let lc = 0;
      if (ax <= dwLim + 0.08) {
        if (zInSides) {
          const c1 = covFast(ax - DW, 0.036, invTxX);
          const c2 = covFast(ax - HW, 0.033, invTxX);
          lc = c1 > c2 ? c1 : c2;
        }
        if (ax <= dwLim && lcBaseRow > lc) lc = lcBaseRow;
        if (ax <= hwLim && lcSvcRow > lc) lc = lcSvcRow;
        if (zInSvcCenter || zInTick) {
          const cc = covFast(x, 0.033, invTxX);
          if (cc > lc) lc = cc;
        }
        if (lc > 0) {
          r += (248 - r) * lc;
          gr += (245 - gr) * lc;
          b += (234 - b) * lc;
        }
      }

      const idx = row + px;
      d32[idx] = packRGBA(r, gr, b);
      if (evenY && (px & 1) === 0) {
        const hx = px >> 1;
        hgt[hRow + hx] = fine * 0.06 + (n90[hx] - 0.5) * hgtMul + lc * 0.5;
      }

      let hr = (Math.imul(px + 7, 374761393) + yHashR) | 0;
      hr = Math.imul(hr ^ (hr >>> 13), 1274126177);
      const rNoise = (((hr ^ (hr >>> 16)) >>> 0) * INV_U32 - 0.5) * 0.08;
      const baseRough = isCove ? 0.92 : isTerrace ? 0.88 : inPlay ? 0.74 : 0.84;
      const rough = (baseRough + (0.46 - baseRough) * lc + rNoise) * 255;
      rd32[idx] = packGray(rough);
    }
  }

  g.putImageData(img, 0, 0);

  // Scuff / clay slide / grass wear marks near baselines
  g.fillStyle = isCove ? "rgba(255,210,180,0.08)" : "rgba(12,38,36,0.055)";
  for (let i = 0; i < 36; i++) {
    const sx = (ihash(i, 11) - 0.5) * 7.4;
    const sz = i & 1 ? 0.4 + ihash(i, 17) * 2.0 : L - 0.4 - ihash(i, 19) * 2.0;
    const cx = ((sx - x0) / spanX) * S;
    const cy = (1 - (sz - z0) / spanZ) * S;
    g.beginPath();
    g.ellipse(cx, cy, 4 + ihash(i, 23) * 9, 2 + ihash(i, 29) * 4, ihash(i, 31) * 3, 0, TAU);
    g.fill();
  }

  // Venue label printed on court apron
  const banner = isCove ? "CORAL COVE" : isTerrace ? "EMERALD TERRACE" : "LAGOON OPEN";
  g.font = "900 32px 'Trebuchet MS','Arial Black',sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(255,248,236,0.55)";
  const cyNear = (1 - (-2.2 - z0) / spanZ) * S;
  const cyFar = (1 - (L + 2.2 - z0) / spanZ) * S;
  g.save();
  g.translate(S / 2, cyNear);
  g.scale(-1, 1);
  g.fillText(banner, 0, 0);
  g.restore();
  g.save();
  g.translate(S / 2, cyFar);
  g.scale(-1, 1);
  g.fillText(banner, 0, 0);
  g.restore();

  return {
    map: canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso),
    rough: dataTex(rd, S, S, THREE.ClampToEdgeWrapping, false, aniso),
    normal: heightNormalTex(hgt, NH, isCove ? 0.55 : 0.35, false, aniso),
  };
}

function mkPierTex(aniso: number): { map: THREE.DataTexture; normal: THREE.DataTexture } {
  const S = 512;
  const d = new Uint8Array(S * S * 4);
  const d32 = new Int32Array(d.buffer);
  const hgt = new Float32Array(S * S);

  const plankR = new Float32Array(8);
  const plankG = new Float32Array(8);
  const plankB = new Float32Array(8);
  const plankButt = new Float32Array(8);
  for (let p = 0; p < 8; p++) {
    const t = ihash(p, 3);
    plankR[p] = lerp(164, 200, t);
    plankG[p] = lerp(104, 136, t);
    plankB[p] = lerp(60, 86, t);
    plankButt[p] = (0.17 + p * 0.37) % 1;
  }
  const crownLut = new Float32Array(64);
  for (let lx = 0; lx < 64; lx++) crownLut[lx] = Math.sin((lx / 63) * Math.PI) * 0.35;

  const wRow = new Float32Array(S);
  const plankPhase = new Float32Array(8);
  const plankDyButtSq = new Float32Array(8);
  const plankAtButt = new Uint8Array(8);
  const inv48 = 1 / 48;

  for (let py = 0; py < S; py++) {
    const v = py / S;
    const dyTop = (v - 0.07) * S;
    const dyTopSq = dyTop * dyTop;
    const row = py * S;
    const yHash = Math.imul(py, 668265263);
    if ((py & 1) === 0) fillNoiseRow(wRow, S, 0, inv48, py * inv48);

    for (let p = 0; p < 8; p++) {
      const wob = Math.sin(v * TAU * 2 + p) * 1.4;
      plankPhase[p] = (v * 24 + wob) * Math.PI;
      const butt = plankButt[p];
      plankAtButt[p] = Math.abs(v - butt) < 0.004 ? 1 : 0;
      const dyb = (v - butt - 0.03) * S;
      plankDyButtSq[p] = dyb * dyb;
    }

    for (let px = 0; px < S; px++) {
      const plank = px >> 6;
      const localX = px & 63;
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const hRand = ((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5;

      const gs = Math.sin(plankPhase[plank] + localX * 0.35);
      const grain = gs * 9 + hRand * 6;
      const weather = 0.92 + 0.08 * wRow[px];
      let r = (plankR[plank] + grain) * weather;
      let gr = (plankG[plank] + grain * 0.8) * weather;
      let b = (plankB[plank] + grain * 0.6) * weather;
      let h = gs * 0.12 + hRand * 0.05 + crownLut[localX];

      if (localX < 3 || plankAtButt[plank]) {
        r *= 0.46;
        gr *= 0.44;
        b *= 0.42;
        h = -1.2;
      }

      const nx = localX - 32;
      if (nx > -18 && nx < 18) {
        const dx1 = nx - 14;
        const dx2 = nx + 14;
        const dx1Sq = dx1 * dx1;
        const dx2Sq = dx2 * dx2;
        const dybSq = plankDyButtSq[plank];
        if (
          dx1Sq + dyTopSq < 6.76 ||
          dx2Sq + dyTopSq < 6.76 ||
          dx1Sq + dybSq < 6.76 ||
          dx2Sq + dybSq < 6.76
        ) {
          r *= 0.32;
          gr *= 0.32;
          b *= 0.34;
          h -= 0.4;
        }
      }

      const idx = row + px;
      d32[idx] = packRGBA(r, gr, b);
      hgt[idx] = h;
    }
  }
  return {
    map: dataTex(d, S, S, THREE.RepeatWrapping, true, aniso),
    normal: heightNormalTex(hgt, S, 0.9, true, aniso),
  };
}

function mkLimestoneTex(aniso: number): { map: THREE.DataTexture; normal: THREE.DataTexture } {
  const S = 512;
  const d = new Uint8Array(S * S * 4);
  const d32 = new Int32Array(d.buffer);
  const hgt = new Float32Array(S * S);
  const nRow = new Float32Array(S);
  const inv18 = 1 / 18;

  for (let py = 0; py < S; py++) {
    const row = py >> 6;
    const offY = py & 63;
    const rowShift = row & 1 ? 64 : 0;
    const rowTileBase = row * 17;
    const rowOff = py * S;
    const yHash = Math.imul(py, 668265263);
    fillNoiseRow(nRow, S, 0, inv18, py * inv18);

    for (let px = 0; px < S; px++) {
      const shifted = px + rowShift;
      const offX = shifted & 127;
      const tileId = (shifted >> 7) + rowTileBase;
      const tv = ihash(tileId, 19);
      let r = 212 + 20 * tv;
      let gr = 188 + 20 * tv;
      let b = 154 + 20 * tv;

      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const n = (nRow[px] - 0.5) * 14 + (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * 8;
      let h = n * 0.04;
      if (offX < 3 || offY < 3) {
        r *= 0.72;
        gr *= 0.7;
        b *= 0.68;
        h = -0.9;
      }
      const idx = rowOff + px;
      d32[idx] = packRGBA(r + n, gr + n, b + n);
      hgt[idx] = h;
    }
  }
  return {
    map: dataTex(d, S, S, THREE.RepeatWrapping, true, aniso),
    normal: heightNormalTex(hgt, S, 0.7, true, aniso),
  };
}

function mkTerraceLawnTex(aniso: number): { map: THREE.DataTexture; normal: THREE.DataTexture } {
  const S = 512;
  const d = new Uint8Array(S * S * 4);
  const d32 = new Int32Array(d.buffer);
  const hgt = new Float32Array(S * S);
  const nRow = new Float32Array(S);
  const inv16 = 1 / 16;

  for (let py = 0; py < S; py++) {
    const rowOff = py * S;
    const yHash = Math.imul(py, 668265263);
    fillNoiseRow(nRow, S, 0, inv16, py * inv16);

    for (let px = 0; px < S; px++) {
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const n = nRow[px] * 18 + (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * 14;
      const idx = rowOff + px;
      d32[idx] = packRGBA(42 + n * 0.6, 102 + n, 46 + n * 0.5);
      hgt[idx] = n * 0.05;
    }
  }
  return {
    map: dataTex(d, S, S, THREE.RepeatWrapping, true, aniso),
    normal: heightNormalTex(hgt, S, 0.5, true, aniso),
  };
}

function mkNetTex(aniso: number): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, S, S);
  g.strokeStyle = "rgba(242,238,230,0.95)";
  g.lineWidth = 4.5;
  for (let i = 0; i <= S; i += 32) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, S); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(S, i); g.stroke();
  }
  return canvasTex(c, THREE.RepeatWrapping, true, aniso);
}

function mkBallTex(aniso: number): THREE.DataTexture {
  const W2 = 256;
  const H2 = 128;
  const SEAM_N = 160;
  const d = new Uint8Array(W2 * H2 * 4);
  const d32 = new Int32Array(d.buffer);

  const seamX = new Float32Array(SEAM_N);
  const seamY = new Float32Array(SEAM_N);
  const seamZ = new Float32Array(SEAM_N);
  for (let i = 0; i < SEAM_N; i++) {
    const phi = (i / SEAM_N) * TAU;
    const th = Math.PI * 0.5 + Math.sin(2 * phi) * 0.62;
    const st = Math.sin(th);
    seamX[i] = st * Math.cos(phi);
    seamY[i] = Math.cos(th);
    seamZ[i] = st * Math.sin(phi);
  }

  const cosLon = new Float32Array(W2);
  const sinLon = new Float32Array(W2);
  const centerIdx = new Int16Array(W2);
  for (let px = 0; px < W2; px++) {
    const u = (px + 0.5) / W2;
    const lon = (u - 0.5) * TAU;
    cosLon[px] = Math.cos(lon);
    sinLon[px] = Math.sin(lon);
    const lonPos = lon < 0 ? lon + TAU : lon;
    centerIdx[px] = Math.round((lonPos / TAU) * SEAM_N);
  }

  const nRow = new Float32Array(W2);
  const COS_SEAM_OUTER = Math.cos(0.11); // Beyond 0.11 rad, both sm and edge are strictly 0

  for (let py = 0; py < H2; py++) {
    const v = (py + 0.5) / H2;
    const lat = (v - 0.5) * Math.PI;
    const cl = Math.cos(lat);
    const sy = Math.sin(lat);
    // Seam latitude is bounded by |lat_s| <= 0.62; skip seam search when |lat| > 0.74
    const nearSeamBand = lat >= -0.74 && lat <= 0.74;
    const row = py * W2;
    const yHash = Math.imul(py, 668265263);
    fillNoiseRow(nRow, W2, 0, 0.25, py * 0.25);

    for (let px = 0; px < W2; px++) {
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const fuzz = (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * 18 + (nRow[px] - 0.5) * 16;
      let r = 228 + fuzz;
      let gr = 246 + fuzz * 0.8;
      let b = 52 + fuzz * 0.6;

      if (nearSeamBand) {
        const sx = cl * cosLon[px];
        const sz = cl * sinLon[px];
        const cIdx = centerIdx[px];
        let bestDot = -1;
        // Local window ±6 samples covers ±0.235 rad (> 0.11 / cos(0.74)), exact global max inside seam band
        for (let k = cIdx - 6; k <= cIdx + 6; k++) {
          const i = k < 0 ? k + SEAM_N : k >= SEAM_N ? k - SEAM_N : k;
          const dot = sx * seamX[i] + sy * seamY[i] + sz * seamZ[i];
          if (dot > bestDot) bestDot = dot;
        }
        if (bestDot > COS_SEAM_OUTER) {
          const best = Math.acos(bestDot >= 1 ? 1 : bestDot);
          const sm = 1 - smoothstep(0.055, 0.082, best);
          const edge = smoothstep(0.055, 0.075, best) * (1 - smoothstep(0.075, 0.11, best));
          const dim = 1 - edge * 0.22;
          r = r * dim + (250 - r * dim) * sm;
          gr = gr * dim + (248 - gr * dim) * sm;
          b = b * dim + (240 - b * dim) * sm;
        }
      }

      d32[row + px] = packRGBA(r, gr, b);
    }
  }
  const t = dataTex(d, W2, H2, THREE.RepeatWrapping, true, aniso);
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function mkWaterNormals(aniso: number): THREE.DataTexture {
  const S = 256;
  const hgt = new Float32Array(S * S);
  const r8 = new Float32Array(S);
  const r16 = new Float32Array(S);
  const r32 = new Float32Array(S);

  const cos3u = new Float32Array(S);
  const sin3u = new Float32Array(S);
  const cos2u = new Float32Array(S);
  const sin2u = new Float32Array(S);
  for (let x = 0; x < S; x++) {
    const u = x / S;
    const a3 = TAU * 3 * u;
    const a2 = -TAU * 2 * u;
    cos3u[x] = Math.cos(a3);
    sin3u[x] = Math.sin(a3);
    cos2u[x] = Math.cos(a2);
    sin2u[x] = Math.sin(a2);
  }

  for (let y = 0; y < S; y++) {
    const v = y / S;
    fillTiledNoiseRowPow2(r8, S, 8 / S, v * 8, 7);
    fillTiledNoiseRowPow2(r16, S, 16 / S, v * 16, 15);
    fillTiledNoiseRowPow2(r32, S, 32 / S, v * 32, 31);

    const b2 = TAU * 2 * v;
    const cos2v = Math.cos(b2);
    const sin2v = Math.sin(b2);
    const b5 = TAU * 5 * v;
    const cos5v = Math.cos(b5);
    const sin5v = Math.sin(b5);
    const row = y * S;

    for (let x = 0; x < S; x++) {
      // sin(a + b) = sin(a)cos(b) + cos(a)sin(b)
      const s1 = sin3u[x] * cos2v + cos3u[x] * sin2v;
      const s2 = sin2u[x] * cos5v + cos2u[x] * sin5v;
      hgt[row + x] = r8[x] * 0.55 + r16[x] * 0.28 + r32[x] * 0.12 + s1 * 0.05 + s2 * 0.03;
    }
  }
  return heightNormalTex(hgt, S, 9.0, true, aniso);
}

export function mkNumberTex(num: number, col: RGB, aniso: number): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, S, S);
  if (num > 0) {
    g.font = "900 94px 'Lilita One','Arial Black',sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    const cs = col.map((v) => Math.round(Math.pow(clamp(v, 0, 1), 1 / 2.2) * 255));
    g.lineWidth = 8;
    g.strokeStyle = "rgba(0,0,0,0.28)";
    g.strokeText(String(num), S / 2, S / 2 + 5);
    g.fillStyle = `rgb(${cs[0]},${cs[1]},${cs[2]})`;
    g.fillText(String(num), S / 2, S / 2 + 5);
  }
  return canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso);
}

export interface TextureBundle {
  aniso: number;
  getCourt: (venueId: VenueId) => CourtTexSet;
  getDeck: (venueId: VenueId) => { map: THREE.Texture; normal: THREE.Texture };
  net: THREE.Texture;
  ball: THREE.Texture;
  waterN: THREE.Texture;
}

export function createTextures(aniso: number): TextureBundle {
  // Generate only the default Lagoon Pier textures upfront (~65% faster initial boot);
  // other venue textures synthesize lazily on first selection and stay cached.
  const courtCache: Partial<Record<VenueId, CourtTexSet>> = {
    pier: mkCourtTex("pier", aniso),
  };
  const deckCache: Partial<Record<VenueId, { map: THREE.Texture; normal: THREE.Texture }>> = {
    pier: mkPierTex(aniso),
  };
  deckCache.pier!.map.repeat.set(1, 1);

  return {
    aniso,
    getCourt(venueId: VenueId): CourtTexSet {
      let set = courtCache[venueId];
      if (!set) {
        if (venueId === "classic") set = mkClassicCourtTex(aniso);
        else if (venueId === "city") set = mkCityCourtTex(aniso);
        else set = mkCourtTex(venueId, aniso);
        courtCache[venueId] = set;
      }
      return set;
    },
    getDeck(venueId: VenueId): { map: THREE.Texture; normal: THREE.Texture } {
      let set = deckCache[venueId];
      if (!set) {
        if (venueId === "cove") {
          set = mkLimestoneTex(aniso);
          set.map.repeat.set(4, 5);
          set.normal.repeat.set(4, 5);
        } else if (venueId === "terrace") {
          set = mkTerraceLawnTex(aniso);
          set.map.repeat.set(6, 8);
          set.normal.repeat.set(6, 8);
        } else {
          set = mkPierTex(aniso);
          set.map.repeat.set(1, 1);
        }
        deckCache[venueId] = set;
      }
      return set;
    },
    net: mkNetTex(aniso),
    ball: mkBallTex(aniso),
    waterN: mkWaterNormals(aniso),
  };
}
