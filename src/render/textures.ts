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
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = ihash(ix, iy), b = ihash(ix + 1, iy), c = ihash(ix, iy + 1), d = ihash(ix + 1, iy + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

/** Exact 2D value noise along a horizontal scanline (optionally power-of-two tiled when mask > 0). */
function fillNoiseRow(out: Float32Array, w: number, x0: number, dx: number, y: number, mask = 0, yOff = 0): void {
  const iy = Math.floor(y), fy = y - iy, uy = fy * fy * (3 - 2 * fy);
  const y0 = mask ? (iy & mask) + yOff : iy;
  const y1 = mask ? ((iy + 1) & mask) + yOff : iy + 1;
  const yh0 = Math.imul(y0, 668265263), yh1 = Math.imul(y1, 668265263);
  const col = (ix: number) => {
    const xh = Math.imul(mask ? ix & mask : ix, 374761393);
    let n0 = (xh + yh0) | 0; n0 = Math.imul(n0 ^ (n0 >>> 13), 1274126177);
    let n1 = (xh + yh1) | 0; n1 = Math.imul(n1 ^ (n1 >>> 13), 1274126177);
    const h0 = ((n0 ^ (n0 >>> 16)) >>> 0) * INV_U32, h1 = ((n1 ^ (n1 >>> 16)) >>> 0) * INV_U32;
    return h0 + (h1 - h0) * uy;
  };
  let prevIx = 0x7fffffff, v0 = 0, v1 = 0;
  for (let px = 0; px < w; px++) {
    const nx = x0 + px * dx, ix = Math.floor(nx);
    if (ix !== prevIx) {
      v0 = ix === prevIx + 1 ? v1 : col(ix);
      v1 = col(ix + 1);
      prevIx = ix;
    }
    const fx = nx - ix;
    out[px] = v0 + (v1 - v0) * (fx * fx * (3 - 2 * fx));
  }
}

const packRGBA = (r: number, g: number, b: number) => {
  const rb = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
  const gb = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
  const bb = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
  return IS_LE ? 0xff000000 | (bb << 16) | (gb << 8) | rb : (rb << 24) | (gb << 16) | (bb << 8) | 0xff;
};
const packGray = (v: number) => {
  const b = v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
  return IS_LE ? 0xff000000 | (b << 16) | (b << 8) | b : (b << 24) | (b << 16) | (b << 8) | 0xff;
};
const covFast = (dist: number, hw: number, invTx: number) => {
  const v = (hw - (dist < 0 ? -dist : dist)) * invTx + 0.5;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
};

function mkCanvas(w: number, h = w): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return [c, c.getContext("2d")!];
}

export function canvasTex(c: HTMLCanvasElement, wrap: THREE.Wrapping, srgb: boolean, aniso: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = wrap;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso; t.needsUpdate = true;
  return t;
}

function dataTex(data: Uint8Array<ArrayBuffer>, w: number, h: number, wrap: THREE.Wrapping, srgb: boolean, aniso: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  t.flipY = true; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = wrap;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso; t.needsUpdate = true;
  return t;
}

function heightNormalTex(hgt: Float32Array, SW: number, SH: number, strength: number, wrap: boolean, aniso: number): THREE.DataTexture {
  const d = new Uint8Array(SW * SH * 4), d32 = new Int32Array(d.buffer), swm1 = SW - 1, shm1 = SH - 1;
  for (let y = 0; y < SH; y++) {
    const row = y * SW;
    const rowU = (y > 0 ? y - 1 : wrap ? shm1 : 0) * SW;
    const rowD = (y < shm1 ? y + 1 : wrap ? 0 : shm1) * SW;
    for (let x = 0; x < SW; x++) {
      const xl = x > 0 ? x - 1 : wrap ? swm1 : 0;
      const xr = x < swm1 ? x + 1 : wrap ? 0 : swm1;
      const nx = (hgt[row + xl] - hgt[row + xr]) * strength;
      const ny = (hgt[rowD + x] - hgt[rowU + x]) * strength;
      const il = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      d32[row + x] = packRGBA(nx * il + 127.5, ny * il + 127.5, il + 127.5);
    }
  }
  return dataTex(d, SW, SH, wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping, false, aniso);
}

export interface CourtTexSet { map: THREE.Texture; rough: THREE.Texture; normal: THREE.Texture; }
export const CLASSIC_BOUNDS = { x0: -9.95, x1: 9.95, z0: -6.6, z1: L + 6.6 };
export const CITY_BOUNDS = { x0: -12.0, x1: 12.0, z0: -9.6, z1: L + 7.6 };
const COASTAL_BOUNDS = { x0: -9.5, x1: 9.5, z0: -5.0, z1: 28.77 };

/** Unified high-speed 1024x1024 court albedo/roughness + 512x512 normal generator for all 5 venues. */
function mkVenueCourtTex(venueId: VenueId, aniso: number): CourtTexSet {
  const isClassic = venueId === "classic", isCity = venueId === "city";
  const isCove = venueId === "cove", isTerrace = venueId === "terrace", isCoastal = !isClassic && !isCity;
  const { x0, x1, z0, z1 } = isClassic ? CLASSIC_BOUNDS : isCity ? CITY_BOUNDS : COASTAL_BOUNDS;
  const S = 1024, NH = 512, spanX = x1 - x0, spanZ = z1 - z0, dx = spanX / S;
  const invTxX = S / spanX, invTxZ = S / spanZ, xStart = x0 + 0.5 * dx;

  let canvas: HTMLCanvasElement | null = null, ctx: CanvasRenderingContext2D | null = null, img: ImageData | null = null;
  let dBytes: Uint8Array<ArrayBuffer> | null = null, d32: Int32Array;
  if (isCoastal) {
    [canvas, ctx] = mkCanvas(S);
    img = ctx.createImageData(S, S);
    d32 = new Int32Array(img.data.buffer);
  } else {
    dBytes = new Uint8Array(S * S * 4);
    d32 = new Int32Array(dBytes.buffer);
  }
  const rd = new Uint8Array(S * S * 4), rd32 = new Int32Array(rd.buffer), hgt = new Float32Array(NH * NH);

  const xs = new Float32Array(S), warmX = new Float32Array(S);
  const expX1 = new Float32Array(S), expX2 = new Float32Array(S);
  for (let px = 0; px < S; px++) {
    const x = xStart + px * dx;
    xs[px] = x; warmX[px] = 1 + 0.04 * (x / 9.5);
    if (isClassic) { expX1[px] = Math.exp(-((x / 2.5) ** 2)); expX2[px] = Math.exp(-((x / 1.3) ** 2)); }
    else if (isTerrace) expX1[px] = Math.exp(-(x * x) / 6.0);
  }

  const nA = new Float32Array(S), nB = new Float32Array(S), nC = new Float32Array(S), nH = new Float32Array(NH);
  const v = VENUES[venueId];
  const [inR, inG, inB] = v.inPlayColor, [outR, outG, outB] = v.outPlayColor;
  const svcNear = NET - SVC, svcFar = NET + SVC, dwLim = DW + 0.04, hwLim = HW + 0.03;
  const sideHW = isCoastal ? 0.036 : 0.035, innerHW = isCoastal ? 0.033 : 0.032;
  const [lR, lG, lB] = isClassic ? [246, 246, 240] : isCity ? [240, 240, 234] : [248, 245, 234];
  const fA = isClassic ? 0.9 : isCity ? 0.6 : 1.4;
  const fB = isClassic ? 4.2 : isCity ? 3.0 : 5.5;
  const fH = isClassic ? 16 : isCity ? 22 : 9;
  const fineMul = isClassic || isCove ? 16 : isCity ? 7 : 9;
  const cityRoughPacked = packGray(0.62 * 255);

  for (let py = 0; py < S; py++) {
    const z = z0 + (1 - (py + 0.5) / S) * spanZ, evenY = (py & 1) === 0;
    const inPlayZ = z >= 0 && z <= L, warmZ = 0.03 * (z / L - 0.5);
    const edgeZ = isCity && (z < -9.45 || z > L + 7.45);

    if (evenY) {
      fillNoiseRow(nA, S, xStart * fA, dx * fA, z * fA);
      fillNoiseRow(nH, NH, xStart * fH, dx * fH * 2, z * fH);
      if (isCove) fillNoiseRow(nC, S, xStart * 1.2, dx * 1.2, z * 1.2);
    }
    fillNoiseRow(nB, S, xStart * fB, dx * fB, z * fB);

    let band = 1, expZ1 = 0, expZ2 = 0, hasWear = false;
    if (isClassic) {
      band = Math.floor((z - NET) / 1.49 + 100.5) & 1 ? 1.11 : 0.9;
      expZ1 = Math.max(Math.exp(-(((z + 0.75) / 1.3) ** 2)), Math.exp(-(((z - (L + 0.75)) / 1.3) ** 2)));
      expZ2 = 0.32 * Math.max(Math.exp(-(((z - svcNear) / 0.9) ** 2)), Math.exp(-(((z - svcFar) / 0.9) ** 2)));
      hasWear = expZ1 > 0.002 || expZ2 > 0.002;
      if (hasWear) fillNoiseRow(nC, S, xStart * 2.3 + 7, dx * 2.3, z * 2.3);
    } else if (isTerrace) {
      band = Math.floor((z + 10) / 1.45) & 1 ? 1.07 : 0.92;
      expZ1 = (Math.exp(-((z - 0.5) ** 2) / 1.6) + Math.exp(-((z - (L - 0.5)) ** 2) / 1.6)) * 0.42;
    }

    const zInSides = z >= -0.04 && z <= L + 0.04;
    const zInCenter = (z >= svcNear - 0.03 && z <= svcFar + 0.03) || (z >= 0 && z <= 0.34) || (z >= L - 0.34 && z <= L);
    const lcBaseRow = Math.max(covFast(z, 0.048, invTxZ), covFast(z - L, 0.048, invTxZ));
    const lcSvcRow = Math.max(covFast(z - svcNear, innerHW, invTxZ), covFast(z - svcFar, innerHW, invTxZ));
    const yHash = Math.imul(py, 668265263), yHashR = Math.imul(py + 3, 668265263);
    const row = py * S, hRow = (py >> 1) * NH;

    for (let px = 0; px < S; px++) {
      const x = xs[px], ax = x < 0 ? -x : x, inPlay = inPlayZ && ax <= DW;
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const fine = (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * fineMul;

      let r = 0, gr = 0, b = 0, w = 0, wBase = 0;
      if (isClassic) {
        const blot = (nA[px] - 0.5) * 14 + (nB[px] - 0.5) * 8;
        r = 66 * band + fine * 0.55 + blot * 0.5;
        gr = 128 * band + fine + blot;
        b = 46 * band + fine * 0.35 + blot * 0.3;
        if (hasWear) {
          wBase = expX1[px] * expZ1;
          const wRaw = Math.max(wBase, expX2[px] * expZ2);
          if (wRaw > 0.001) {
            w = Math.min(0.9, wRaw * (0.5 + 0.7 * nC[px]));
            r += (170 + fine - r) * w; gr += (146 + fine * 0.8 - gr) * w; b += (96 + fine * 0.5 - b) * w;
          }
        }
      } else if (isCity) {
        if (edgeZ || ax > 11.85) { r = 228; gr = 228; b = 222; }
        else {
          const mott = (nA[px] - 0.5) * 7 + (nB[px] - 0.5) * 4 + fine;
          r = (inPlay ? 34 : 58) + mott; gr = (inPlay ? 66 : 112) + mott; b = (inPlay ? 132 : 74) + mott;
        }
      } else {
        r = inPlay ? inR : outR; gr = inPlay ? inG : outG; b = inPlay ? inB : outB;
        const grain = (nA[px] - 0.5) * (isCove ? 20 : 12) + (nB[px] - 0.5) * 10 + fine;
        if (isTerrace) {
          const wear = Math.min(0.45, expX1[px] * expZ1);
          r *= band; gr *= band; b *= band;
          if (wear > 0.001) { r += (148 - r) * wear; gr += (128 - gr) * wear; b += (74 - b) * wear; }
        } else if (isCove) {
          const sw = Math.sin(z * 3.8 + nC[px] * 2.5) * 6;
          r += sw; gr += sw * 0.55; b += sw * 0.35;
        }
        const warm = warmX[px] + warmZ;
        r = clamp(r * warm + grain, 0, 255); gr = clamp(gr * warm + grain, 0, 255); b = clamp(b * warm + grain, 0, 255);
      }

      let lc = 0;
      if (ax <= dwLim + 0.08) {
        if (zInSides) lc = Math.max(covFast(ax - DW, sideHW, invTxX), covFast(ax - HW, innerHW, invTxX));
        if (ax <= dwLim && lcBaseRow > lc) lc = lcBaseRow;
        if (ax <= hwLim && lcSvcRow > lc) lc = lcSvcRow;
        if (zInCenter) lc = Math.max(lc, covFast(x, innerHW, invTxX));
        if (lc > 0) {
          if (isClassic && wBase > 0.002) lc *= 1 - Math.min(1, wBase) * 0.45 * (0.6 + 0.4 * vnoise2(x * 6, z * 6));
          r += (lR - r) * lc; gr += (lG - gr) * lc; b += (lB - b) * lc;
        }
      }

      const idx = row + px;
      d32[idx] = packRGBA(r, gr, b);
      if (evenY && (px & 1) === 0) {
        const hx = px >> 1;
        hgt[hRow + hx] = isClassic
          ? fine * 0.05 + (nH[hx] - 0.5) * 0.7 - w * 0.3 + lc * 0.4
          : isCity
          ? fine * 0.03 + (nH[hx] - 0.5) * 0.5 + lc * 0.4
          : fine * 0.06 + (nH[hx] - 0.5) * (isCove ? 0.9 : 0.5) + lc * 0.5;
      }

      if (isCity) {
        rd32[idx] = lc > 0 ? packGray((0.62 - 0.12 * lc) * 255) : cityRoughPacked;
      } else if (isClassic) {
        const br = 0.93 - 0.11 * w;
        rd32[idx] = packGray((br + (0.62 - br) * lc) * 255);
      } else {
        let hr = (Math.imul(px + 7, 374761393) + yHashR) | 0;
        hr = Math.imul(hr ^ (hr >>> 13), 1274126177);
        const br = isCove ? 0.92 : isTerrace ? 0.88 : inPlay ? 0.74 : 0.84;
        rd32[idx] = packGray((br + (0.46 - br) * lc + (((hr ^ (hr >>> 16)) >>> 0) * INV_U32 - 0.5) * 0.08) * 255);
      }
    }
  }

  let map: THREE.Texture;
  if (isCoastal && canvas && ctx && img) {
    ctx.putImageData(img, 0, 0);
    ctx.fillStyle = isCove ? "rgba(255,210,180,0.08)" : "rgba(12,38,36,0.055)";
    for (let i = 0; i < 36; i++) {
      const sx = (ihash(i, 11) - 0.5) * 7.4;
      const sz = i & 1 ? 0.4 + ihash(i, 17) * 2.0 : L - 0.4 - ihash(i, 19) * 2.0;
      ctx.beginPath();
      ctx.ellipse(((sx - x0) / spanX) * S, (1 - (sz - z0) / spanZ) * S, 4 + ihash(i, 23) * 9, 2 + ihash(i, 29) * 4, ihash(i, 31) * 3, 0, TAU);
      ctx.fill();
    }
    const banner = isCove ? "CORAL COVE" : isTerrace ? "EMERALD TERRACE" : "LAGOON OPEN";
    ctx.font = "900 32px 'Trebuchet MS','Arial Black',sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "rgba(255,248,236,0.55)";
    for (const cy of [(1 - (-2.2 - z0) / spanZ) * S, (1 - (L + 2.2 - z0) / spanZ) * S]) {
      ctx.save(); ctx.translate(S / 2, cy); ctx.scale(-1, 1); ctx.fillText(banner, 0, 0); ctx.restore();
    }
    map = canvasTex(canvas, THREE.ClampToEdgeWrapping, true, aniso);
  } else {
    map = dataTex(dBytes!, S, S, THREE.ClampToEdgeWrapping, true, aniso);
  }

  return {
    map,
    rough: dataTex(rd, S, S, THREE.ClampToEdgeWrapping, false, aniso),
    normal: heightNormalTex(hgt, NH, NH, isClassic ? 0.5 : isCity ? 0.45 : isCove ? 0.55 : 0.35, false, aniso),
  };
}

export const mkClassicCourtTex = (aniso: number) => mkVenueCourtTex("classic", aniso);
export const mkCityCourtTex = (aniso: number) => mkVenueCourtTex("city", aniso);

export function mkPaverTex(aniso: number): THREE.CanvasTexture {
  const [c, g] = mkCanvas(256);
  g.fillStyle = "#8d8679"; g.fillRect(0, 0, 256, 256);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 2; i++) {
    const v = 185 + Math.floor(ihash(i, j + 40) * 22);
    g.fillStyle = `rgb(${v},${v - 8},${v - 22})`; g.fillRect(i * 128 + 2, j * 64 + 2, 124, 60);
    for (let k = 0; k < 140; k++) {
      const w = v - 20 + ihash(k, i * 9 + j) * 30;
      g.fillStyle = `rgba(${w},${w - 8},${w - 22},0.5)`;
      g.fillRect(i * 128 + 2 + ihash(k, 1 + i) * 122, j * 64 + 2 + ihash(k, 2 + j) * 58, 2, 2);
    }
  }
  return canvasTex(c, THREE.RepeatWrapping, true, aniso);
}

/** Facade tile of 8 x 8 windows: masonry, framed sashes with sky reflections, half-drawn blinds, and the matching night lights. */
export function mkWindowTex(aniso: number): { map: THREE.CanvasTexture; lit: THREE.CanvasTexture } {
  const S = 1024, C = S / 8, [a, ga] = mkCanvas(S), [e, ge] = mkCanvas(S);
  ga.fillStyle = "#cbc7be"; ga.fillRect(0, 0, S, S); ge.fillStyle = "#000"; ge.fillRect(0, 0, S, S);
  for (let y = 0; y < S; y += 8) for (let x = -(y & 8); x < S; x += 16) { const v = ihash(x, y); ga.fillStyle = `rgba(${v < 0.5 ? "90,80,70" : "255,250,240"},${0.05 + Math.abs(v - 0.5) * 0.22})`; ga.fillRect(x, y, 15, 7); }
  for (let j = 0; j < 8; j++) {
    ga.fillStyle = "rgba(60,54,48,0.22)"; ga.fillRect(0, j * C + C - 9, S, 5); ga.fillStyle = "rgba(255,252,244,0.35)"; ga.fillRect(0, j * C + C - 14, S, 5);
    for (let i = 0; i < 8; i++) {
      const x = i * C + 24, y = j * C + 20, w = 80, h = 82, r = ihash(i, j + 77), blind = ihash(i, j + 51) < 0.45 ? h * (0.15 + ihash(i, j + 52) * 0.45) : 0;
      ga.fillStyle = "rgba(40,36,32,0.45)"; ga.fillRect(x - 6, y - 4, w + 12, h + 8);
      ga.fillStyle = "#ece8de"; ga.fillRect(x - 5, y - 5, w + 10, h + 9); ga.fillRect(x - 10, y + h + 3, w + 20, 7);
      const gr = ga.createLinearGradient(x, y, x + w * 0.5, y + h); gr.addColorStop(0, r < 0.5 ? "#7d9db4" : "#6a8aa4"); gr.addColorStop(0.45, "#3a4e60"); gr.addColorStop(1, "#1c2733");
      ga.fillStyle = gr; ga.fillRect(x, y, w, h);
      if (blind) { ga.fillStyle = "rgba(226,218,200,0.85)"; ga.fillRect(x, y, w, blind); ga.fillStyle = "rgba(120,110,95,0.35)"; for (let k = 4; k < blind; k += 6) ga.fillRect(x, y + k, w, 1.5); }
      ga.fillStyle = "#ece8de"; ga.fillRect(x + w / 2 - 2.5, y, 5, h); ga.fillRect(x, y + h * 0.42, w, 4);
      if (ihash(i, j + 91) < 0.42) {
        ge.fillStyle = ihash(i, j + 3) < 0.75 ? "#ffcf8e" : "#cfe0ff"; ge.globalAlpha = 0.55 + 0.45 * ihash(i, j + 5); ge.fillRect(x, y + blind * 0.6, w, h - blind * 0.6); ge.globalAlpha = 1;
        ge.fillStyle = "#000"; ge.fillRect(x + w / 2 - 2.5, y, 5, h); ge.fillRect(x, y + h * 0.42, w, 4);
      }
    }
  }
  return { map: canvasTex(a, THREE.RepeatWrapping, true, aniso), lit: canvasTex(e, THREE.RepeatWrapping, true, aniso) };
}

export function mkGlassTex(aniso: number): THREE.CanvasTexture {
  const S = 512, C = S / 8, [c, g] = mkCanvas(S);
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const v = ihash(i, j + 7), gr = g.createLinearGradient(0, j * C, 0, (j + 1) * C);
    gr.addColorStop(0, `hsl(${204 + v * 10} ${26 + v * 14}% ${66 + v * 10}%)`); gr.addColorStop(1, `hsl(208 30% ${50 + v * 12}%)`);
    g.fillStyle = gr; g.fillRect(i * C, j * C, C, C);
    g.fillStyle = "#69767f"; g.fillRect(i * C, j * C, C, 13); g.fillStyle = "#cfd8dd"; g.fillRect(i * C, j * C + 12, C, 2);
    g.fillStyle = "#4b565e"; g.fillRect(i * C, j * C, 4, C); g.fillStyle = "rgba(255,255,255,0.35)"; g.fillRect(i * C + 4, j * C, 1.5, C);
  }
  return canvasTex(c, THREE.RepeatWrapping, true, aniso);
}

export function mkCrestTex(aniso: number): THREE.CanvasTexture {
  const [c, g] = mkCanvas(256);
  g.strokeStyle = "#d8c27a";
  for (const [lw, r] of [[7, 120], [2.5, 108]]) { g.lineWidth = lw; g.beginPath(); g.arc(128, 128, r, 0, TAU); g.stroke(); }
  for (const s of [-1, 1]) {
    g.save(); g.translate(128, 128); g.rotate(s * 0.62);
    g.lineWidth = 6; g.beginPath(); g.ellipse(0, -34, 26, 36, 0, 0, TAU); g.stroke();
    g.lineWidth = 9; g.beginPath(); g.moveTo(0, 2); g.lineTo(0, 70); g.stroke(); g.restore();
  }
  g.fillStyle = "#e9e3c8"; g.beginPath(); g.arc(128, 178, 13, 0, TAU); g.fill();
  g.font = "900 19px 'Trebuchet MS',sans-serif"; g.fillStyle = "#d8c27a"; g.textAlign = "center";
  g.fillText("LAGOON OPEN", 128, 212);
  return canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso);
}

function mkDeckTex(kind: "pier" | "cove" | "terrace", aniso: number): { map: THREE.DataTexture; normal: THREE.DataTexture } {
  const S = 512, d = new Uint8Array(S * S * 4), d32 = new Int32Array(d.buffer), hgt = new Float32Array(S * S);
  const nRow = new Float32Array(S);
  const plankR = new Float32Array(8), plankG = new Float32Array(8), plankB = new Float32Array(8), plankButt = new Float32Array(8);
  const crownLut = new Float32Array(64), plankPhase = new Float32Array(8), plankDyButtSq = new Float32Array(8), plankAtButt = new Uint8Array(8);
  if (kind === "pier") {
    for (let p = 0; p < 8; p++) {
      const t = ihash(p, 3);
      plankR[p] = lerp(164, 200, t); plankG[p] = lerp(104, 136, t); plankB[p] = lerp(60, 86, t); plankButt[p] = (0.17 + p * 0.37) % 1;
    }
    for (let lx = 0; lx < 64; lx++) crownLut[lx] = Math.sin((lx / 63) * Math.PI) * 0.35;
  }
  const step = kind === "pier" ? 1 / 48 : kind === "cove" ? 1 / 18 : 1 / 16;

  for (let py = 0; py < S; py++) {
    const v = py / S, row = py * S, yHash = Math.imul(py, 668265263);
    if (kind !== "pier" || (py & 1) === 0) fillNoiseRow(nRow, S, 0, step, py * step);
    const dyTopSq = ((v - 0.07) * S) ** 2;
    if (kind === "pier") {
      for (let p = 0; p < 8; p++) {
        plankPhase[p] = (v * 24 + Math.sin(v * TAU * 2 + p) * 1.4) * Math.PI;
        plankAtButt[p] = Math.abs(v - plankButt[p]) < 0.004 ? 1 : 0;
        plankDyButtSq[p] = ((v - plankButt[p] - 0.03) * S) ** 2;
      }
    }
    const tileRow = py >> 6, offY = py & 63, rowShift = tileRow & 1 ? 64 : 0, tileBase = tileRow * 17;

    for (let px = 0; px < S; px++) {
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const hRand = ((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5;
      const idx = row + px;

      if (kind === "pier") {
        const p = px >> 6, lx = px & 63, gs = Math.sin(plankPhase[p] + lx * 0.35);
        const grain = gs * 9 + hRand * 6, weather = 0.92 + 0.08 * nRow[px];
        let r = (plankR[p] + grain) * weather, gr = (plankG[p] + grain * 0.8) * weather, b = (plankB[p] + grain * 0.6) * weather;
        let h = gs * 0.12 + hRand * 0.05 + crownLut[lx];
        if (lx < 3 || plankAtButt[p]) { r *= 0.46; gr *= 0.44; b *= 0.42; h = -1.2; }
        const nx = lx - 32;
        if (nx > -18 && nx < 18) {
          const d1 = (nx - 14) ** 2, d2 = (nx + 14) ** 2, dyb = plankDyButtSq[p];
          if (d1 + dyTopSq < 6.76 || d2 + dyTopSq < 6.76 || d1 + dyb < 6.76 || d2 + dyb < 6.76) { r *= 0.32; gr *= 0.32; b *= 0.34; h -= 0.4; }
        }
        d32[idx] = packRGBA(r, gr, b); hgt[idx] = h;
      } else if (kind === "cove") {
        const sh = px + rowShift, tv = ihash((sh >> 7) + tileBase, 19);
        let r = 212 + 20 * tv, gr = 188 + 20 * tv, b = 154 + 20 * tv;
        const n = (nRow[px] - 0.5) * 14 + hRand * 8;
        let h = n * 0.04;
        if ((sh & 127) < 3 || offY < 3) { r *= 0.72; gr *= 0.70; b *= 0.68; h = -0.9; }
        d32[idx] = packRGBA(r + n, gr + n, b + n); hgt[idx] = h;
      } else {
        const n = nRow[px] * 18 + hRand * 14;
        d32[idx] = packRGBA(42 + n * 0.6, 102 + n, 46 + n * 0.5); hgt[idx] = n * 0.05;
      }
    }
  }
  return {
    map: dataTex(d, S, S, THREE.RepeatWrapping, true, aniso),
    normal: heightNormalTex(hgt, S, S, kind === "pier" ? 0.9 : kind === "cove" ? 0.7 : 0.5, true, aniso),
  };
}

function mkNetTex(aniso: number): THREE.CanvasTexture {
  const [c, g] = mkCanvas(256);
  g.strokeStyle = "rgba(242,238,230,0.95)"; g.lineWidth = 4.5;
  for (let i = 0; i <= 256; i += 32) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke();
  }
  return canvasTex(c, THREE.RepeatWrapping, true, aniso);
}

function mkBallTex(aniso: number): THREE.DataTexture {
  const W2 = 256, H2 = 128, SEAM_N = 160, COS_OUTER = Math.cos(0.11);
  const d = new Uint8Array(W2 * H2 * 4), d32 = new Int32Array(d.buffer);
  const sxA = new Float32Array(SEAM_N), syA = new Float32Array(SEAM_N), szA = new Float32Array(SEAM_N);
  for (let i = 0; i < SEAM_N; i++) {
    const phi = (i / SEAM_N) * TAU, th = Math.PI * 0.5 + Math.sin(2 * phi) * 0.62, st = Math.sin(th);
    sxA[i] = st * Math.cos(phi); syA[i] = Math.cos(th); szA[i] = st * Math.sin(phi);
  }
  const cosL = new Float32Array(W2), sinL = new Float32Array(W2), cIdxA = new Int16Array(W2), nRow = new Float32Array(W2);
  for (let px = 0; px < W2; px++) {
    const lon = ((px + 0.5) / W2 - 0.5) * TAU;
    cosL[px] = Math.cos(lon); sinL[px] = Math.sin(lon);
    cIdxA[px] = Math.round(((lon < 0 ? lon + TAU : lon) / TAU) * SEAM_N);
  }
  for (let py = 0; py < H2; py++) {
    const lat = ((py + 0.5) / H2 - 0.5) * Math.PI, cl = Math.cos(lat), sy = Math.sin(lat);
    const nearBand = lat >= -0.74 && lat <= 0.74, row = py * W2, yHash = Math.imul(py, 668265263);
    fillNoiseRow(nRow, W2, 0, 0.25, py * 0.25);
    for (let px = 0; px < W2; px++) {
      let hn = (Math.imul(px, 374761393) + yHash) | 0;
      hn = Math.imul(hn ^ (hn >>> 13), 1274126177);
      const fuzz = (((hn ^ (hn >>> 16)) >>> 0) * INV_U32 - 0.5) * 18 + (nRow[px] - 0.5) * 16;
      let r = 228 + fuzz, gr = 246 + fuzz * 0.8, b = 52 + fuzz * 0.6;
      if (nearBand) {
        const sx = cl * cosL[px], sz = cl * sinL[px], cIdx = cIdxA[px];
        let bestDot = -1;
        for (let k = cIdx - 6; k <= cIdx + 6; k++) {
          const i = k < 0 ? k + SEAM_N : k >= SEAM_N ? k - SEAM_N : k;
          const dot = sx * sxA[i] + sy * syA[i] + sz * szA[i];
          if (dot > bestDot) bestDot = dot;
        }
        if (bestDot > COS_OUTER) {
          const best = Math.acos(bestDot >= 1 ? 1 : bestDot);
          const sm = 1 - smoothstep(0.055, 0.082, best);
          const dim = 1 - smoothstep(0.055, 0.075, best) * (1 - smoothstep(0.075, 0.11, best)) * 0.22;
          r = r * dim + (250 - r * dim) * sm; gr = gr * dim + (248 - gr * dim) * sm; b = b * dim + (240 - b * dim) * sm;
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
  const S = 256, hgt = new Float32Array(S * S);
  const r8 = new Float32Array(S), r16 = new Float32Array(S), r32 = new Float32Array(S);
  const c3 = new Float32Array(S), s3 = new Float32Array(S), c2 = new Float32Array(S), s2 = new Float32Array(S);
  for (let x = 0; x < S; x++) {
    const u = x / S;
    c3[x] = Math.cos(TAU * 3 * u); s3[x] = Math.sin(TAU * 3 * u);
    c2[x] = Math.cos(-TAU * 2 * u); s2[x] = Math.sin(-TAU * 2 * u);
  }
  for (let y = 0; y < S; y++) {
    const v = y / S, c2v = Math.cos(TAU * 2 * v), s2v = Math.sin(TAU * 2 * v), c5v = Math.cos(TAU * 5 * v), s5v = Math.sin(TAU * 5 * v);
    fillNoiseRow(r8, S, 0, 8 / S, v * 8, 7, 911);
    fillNoiseRow(r16, S, 0, 16 / S, v * 16, 15, 911);
    fillNoiseRow(r32, S, 0, 32 / S, v * 32, 31, 911);
    for (let x = 0; x < S; x++) {
      hgt[y * S + x] = r8[x] * 0.55 + r16[x] * 0.28 + r32[x] * 0.12 + (s3[x] * c2v + c3[x] * s2v) * 0.05 + (s2[x] * c5v + c2[x] * s5v) * 0.03;
    }
  }
  return heightNormalTex(hgt, S, S, 9.0, true, aniso);
}

export function mkNumberTex(num: number, col: RGB, aniso: number): THREE.CanvasTexture {
  const [c, g] = mkCanvas(128);
  if (num > 0) {
    g.font = "900 94px 'Lilita One','Arial Black',sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    const cs = col.map((v) => Math.round(clamp(v, 0, 1) ** (1 / 2.2) * 255));
    g.lineWidth = 8; g.strokeStyle = "rgba(0,0,0,0.28)"; g.strokeText(String(num), 64, 69);
    g.fillStyle = `rgb(${cs[0]},${cs[1]},${cs[2]})`; g.fillText(String(num), 64, 69);
  }
  return canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso);
}

/** 1024 atlas read by the leaf cards in flora.glb: leaf spray, palm frond, grass, lavender and flowers. */
function mkFoliageTex(aniso: number): THREE.DataTexture {
  const S = 1024, H = S / 2, [, g] = mkCanvas(S);
  let n = 0;
  const rnd = (a: number, b: number) => a + (b - a) * ihash(++n, 77);
  const hsl = (h: number, s: number, l: number) => `hsl(${h} ${s}% ${l}%)`;
  const leaf = (x: number, y: number, ang: number, len: number, wid: number, h: number, s: number, l: number) => {
    g.save(); g.translate(x, y); g.rotate(ang);
    const gr = g.createLinearGradient(0, 0, len, 0); gr.addColorStop(0, hsl(h + 8, s, l * 0.62)); gr.addColorStop(0.6, hsl(h, s, l)); gr.addColorStop(1, hsl(h - 10, s, l * 1.22));
    g.fillStyle = gr; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(len * 0.42, -wid, len, 0); g.quadraticCurveTo(len * 0.42, wid, 0, 0); g.fill();
    g.strokeStyle = hsl(h - 14, s * 0.8, l * 1.3); g.globalAlpha = 0.55; g.lineWidth = Math.max(1, wid * 0.10); g.beginPath(); g.moveTo(len * 0.05, 0); g.lineTo(len * 0.9, 0); g.stroke(); g.restore();
  };
  const cell = (x: number, y: number, w: number, h: number, draw: () => void) => { g.save(); g.beginPath(); g.rect(x + 3, y + 3, w - 6, h - 6); g.clip(); g.translate(x, y); draw(); g.restore(); };

  cell(0, 0, H, H, () => {
    for (let ring = 0; ring < 4; ring++) for (let i = 0, k = [26, 22, 16, 9][ring]; i < k; i++) {
      const a = (i / k) * TAU + rnd(-0.2, 0.2), r = [138, 92, 48, 8][ring] * rnd(0.85, 1.1);
      leaf(H / 2 + Math.cos(a) * r, H / 2 + Math.sin(a) * r, a + rnd(-0.6, 0.6), rnd(78, 112), rnd(24, 36), rnd(88, 112), rnd(40, 52), rnd(24, 31) + ring * 3.2);
    }
  });
  cell(H, 0, H, H, () => {
    for (let i = 0; i < 46; i++) for (const s of [-1, 1]) {
      const t = i / 45, x = 14 + t * (H - 40), len = (H * 0.5 - 8) * Math.min(1, 0.45 + t * 2.2) * (1 - 0.72 * t ** 3) * rnd(0.88, 1.02);
      leaf(x, H / 2, s * (1.12 - t * 0.62 + rnd(-0.05, 0.05)), len, rnd(7.5, 10.5), rnd(82, 104), rnd(42, 54), rnd(25, 34));
    }
    g.strokeStyle = hsl(66, 38, 42); g.lineCap = "round";
    for (let i = 0; i < 40; i++) { g.lineWidth = 9 - i * 0.19; g.beginPath(); g.moveTo((i / 40) * (H - 14), H / 2); g.lineTo(((i + 1) / 40) * (H - 14), H / 2); g.stroke(); }
  });
  cell(0, H, H, H, () => { for (let i = 0; i < 60; i++) { const x = H / 2 + rnd(-150, 150); leaf(x, H, -Math.PI / 2 + (x - H / 2) / 520 + rnd(-0.32, 0.32), rnd(250, 490), rnd(9, 15), rnd(74, 100), rnd(38, 50), rnd(28, 40)); } });
  cell(H, H, H / 2, H, () => {
    for (let i = 0; i < 26; i++) leaf(H / 4 + rnd(-52, 52), H, -Math.PI / 2 + rnd(-0.4, 0.4), rnd(130, 240), rnd(6, 10), rnd(92, 112), 26, rnd(34, 44));
    for (let i = 0; i < 9; i++) {
      const x0 = H / 4 + rnd(-34, 34), x1 = 22 + (i / 8) * (H / 2 - 44), y1 = rnd(24, 120);
      g.strokeStyle = hsl(100, 24, 40); g.lineWidth = 4; g.beginPath(); g.moveTo(x0, H); g.quadraticCurveTo(x0, H * 0.5, x1, y1); g.stroke();
      for (let k = 0; k < 26; k++) { const t = k / 25; g.fillStyle = hsl(rnd(258, 280), rnd(38, 56), rnd(48, 68)); g.beginPath(); g.ellipse(x1 + (x0 - x1) * t * t * 0.4 + rnd(-9, 9) * (0.4 + t), y1 + t * 150, rnd(5, 9), rnd(6, 10), 0, 0, TAU); g.fill(); }
    }
  });
  cell(H * 1.5, H, H / 2, H, () => {
    for (let i = 0; i < 34; i++) leaf(H / 4 + rnd(-40, 40), H - rnd(0, 60), -Math.PI / 2 + rnd(-1.1, 1.1), rnd(120, 230), rnd(20, 32), rnd(92, 118), rnd(38, 48), rnd(24, 34));
    for (let i = 0; i < 15; i++) {
      const x = rnd(30, H / 2 - 30), y = rnd(50, H * 0.62), r = rnd(20, 31), hue = [344, 12, 42, 328][i % 4];
      for (let k = 0; k < 6; k++) { const a = (k / 6) * TAU + i; g.fillStyle = hsl(hue, 78, rnd(60, 74)); g.beginPath(); g.ellipse(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, r * 0.55, r * 0.4, a, 0, TAU); g.fill(); }
      g.fillStyle = hsl(48, 90, 62); g.beginPath(); g.arc(x, y, r * 0.24, 0, TAU); g.fill();
    }
  });
  // Give clear texels a leaf colour, otherwise the mip chain pulls black fringes into every edge.
  const px = new Uint8Array(g.getImageData(0, 0, S, S).data.buffer);
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] < 8) { px[i] = 62; px[i + 1] = 92; px[i + 2] = 40; px[i + 3] = 0; }
  const t = dataTex(px, S, S, THREE.ClampToEdgeWrapping, true, aniso); t.flipY = false; // glTF UV origin
  return t;
}

/** Sea floor baked by build_environment.py: R is height, G is lagoon tint. */
function loadShoreMap(): THREE.Texture {
  const t = new THREE.TextureLoader().load("./models/env/shore.png");
  t.flipY = false; t.colorSpace = THREE.NoColorSpace;
  return t;
}

export interface TextureBundle {
  foliage: THREE.Texture; shore: THREE.Texture;
  aniso: number;
  getCourt: (venueId: VenueId) => CourtTexSet;
  getDeck: (venueId: VenueId) => { map: THREE.Texture; normal: THREE.Texture };
  net: THREE.Texture;
  ball: THREE.Texture;
  waterN: THREE.Texture;
}

export function createTextures(aniso: number): TextureBundle {
  const courtCache: Partial<Record<VenueId, CourtTexSet>> = { pier: mkVenueCourtTex("pier", aniso) };
  const deckCache: Partial<Record<VenueId, { map: THREE.Texture; normal: THREE.Texture }>> = { pier: mkDeckTex("pier", aniso) };
  return {
    aniso,
    getCourt: (id) => (courtCache[id] ??= mkVenueCourtTex(id, aniso)),
    getDeck: (id) => {
      let set = deckCache[id];
      if (!set) {
        const k = id === "cove" || id === "terrace" ? id : "pier";
        set = mkDeckTex(k, aniso);
        if (k === "cove") { set.map.repeat.set(4, 5); set.normal.repeat.set(4, 5); }
        else if (k === "terrace") { set.map.repeat.set(6, 8); set.normal.repeat.set(6, 8); }
        deckCache[id] = set;
      }
      return set;
    },
    net: mkNetTex(aniso),
    ball: mkBallTex(aniso),
    waterN: mkWaterNormals(aniso), foliage: mkFoliageTex(aniso), shore: loadShoreMap(),
  };
}
