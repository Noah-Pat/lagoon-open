import * as THREE from "three";
import { CITY_Y, L, lerp, NET, TAU } from "../core/constants";
import type { GameState, RGB, SkyPreset } from "../core/types";
import { pointLabel } from "../game/rules";
import { buildPrim, MeshBuilder, WHITE } from "./geometry";
import type { AssetManager } from "./assets";
import { buildFans, type FanLod, FORMAL_SHIRTS, type Seat } from "./crowd";
import { freezeStaticMatrices } from "./meshOptimize";
import { floraGeo, mkFoliageMaterial, type Placement, scatter } from "./scenery";
import { canvasTex, CITY_BOUNDS, CLASSIC_BOUNDS, ihash, mkCrestTex, mkGlassTex, mkPaverTex, mkWindowTex, type TextureBundle } from "./textures";

const vcMat = (rough = 0.75, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: 0, ...extra });

function addMesh(
  grp: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material,
  opts: { cast?: boolean; recv?: boolean; mirror?: THREE.Object3D[] } = {}
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  if (opts.cast) m.castShadow = true;
  if (opts.recv) m.receiveShadow = true;
  freezeStaticMatrices(m); grp.add(m);
  opts.mirror?.push(m);
  return m;
}

function addQuad(b: MeshBuilder, p0: RGB, p1: RGB, p2: RGB, p3: RGB, n: RGB, col: RGB, uv: Array<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]]): void {
  b.quad(
    b.vert(p0[0], p0[1], p0[2], n[0], n[1], n[2], uv[0][0], uv[0][1], col),
    b.vert(p1[0], p1[1], p1[2], n[0], n[1], n[2], uv[1][0], uv[1][1], col),
    b.vert(p2[0], p2[1], p2[2], n[0], n[1], n[2], uv[2][0], uv[2][1], col),
    b.vert(p3[0], p3[1], p3[2], n[0], n[1], n[2], uv[3][0], uv[3][1], col)
  );
}

function buildFloorGeo(x0: number, x1: number, z0: number, z1: number, y = 0.015): THREE.BufferGeometry {
  const b = new MeshBuilder();
  addQuad(b, [x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], [0, 1, 0], WHITE, [[0, 0], [0, 1], [1, 1], [1, 0]]);
  return b.build();
}

function addBeam(b: MeshBuilder, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, col: RGB): void {
  const dx = bx - ax, dy = by - ay, dz = bz - az, len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  const d0 = dx / len, d1 = dy / len, d2 = dz / len;
  const up0 = Math.abs(d1) < 0.9 ? 0 : 1, up1 = 1 - up0;
  let u0 = -d2 * up1, u1 = d2 * up0, u2 = d0 * up1 - d1 * up0;
  const ul = Math.sqrt(u0 * u0 + u1 * u1 + u2 * u2) || 1;
  u0 /= ul; u1 /= ul; u2 /= ul;
  const v0 = u1 * d2 - u2 * d1, v1 = u2 * d0 - u0 * d2, v2 = u0 * d1 - u1 * d0;
  const c0 = [1, -1, -1, 1], c1 = [1, 1, -1, -1];
  for (let k = 0; k < 4; k++) {
    const kn = (k + 1) & 3;
    const o0x = (u0 * c0[k] + v0 * c1[k]) * r, o0y = (u1 * c0[k] + v1 * c1[k]) * r, o0z = (u2 * c0[k] + v2 * c1[k]) * r;
    const o1x = (u0 * c0[kn] + v0 * c1[kn]) * r, o1y = (u1 * c0[kn] + v1 * c1[kn]) * r, o1z = (u2 * c0[kn] + v2 * c1[kn]) * r;
    const nx = o0x + o1x, ny = o0y + o1y, nz = o0z + o1z, nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const nn: RGB = [nx / nl, ny / nl, nz / nl];
    const A: RGB = [ax + o0x, ay + o0y, az + o0z], B: RGB = [ax + o1x, ay + o1y, az + o1z];
    const C: RGB = [bx + o1x, by + o1y, bz + o1z], D: RGB = [bx + o0x, by + o0y, bz + o0z];
    const e1x = B[0] - A[0], e1y = B[1] - A[1], e1z = B[2] - A[2], e2x = C[0] - A[0], e2y = C[1] - A[1], e2z = C[2] - A[2];
    if ((e1y * e2z - e1z * e2y) * nn[0] + (e1z * e2x - e1x * e2z) * nn[1] + (e1x * e2y - e1y * e2x) * nn[2] >= 0) addQuad(b, A, B, C, D, nn, col);
    else addQuad(b, D, C, B, A, nn, col);
  }
}

/** Foliage of one venue, collected by species and planted as instanced meshes. */
class Garden {
  private beds = new Map<string, Placement[]>();
  private n = 0;
  public plant(kind: string, x: number, y: number, z: number, s: number): void { const l = this.beds.get(kind) ?? []; l.push([x, y, z, s, ihash(++this.n, 131)]); this.beds.set(kind, l); }
  public grow(grp: THREE.Group, assets: AssetManager, textures: TextureBundle): void {
    const mat = mkFoliageMaterial(textures);
    for (const [kind, spots] of this.beds) {
      const im = scatter(floraGeo(assets, kind.split(":")[0]), mat, spots, 0.16, kind.startsWith("Hedge") ? 0 : 0.12, kind.startsWith("Hedge") ? 0 : undefined);
      im.receiveShadow = true; im.castShadow = !kind.startsWith("Tree"); grp.add(im);
    }
  }
}

function addBuilding(b: MeshBuilder, cx: number, cz: number, hw: number, hd: number, h: number, col: RGB, seed: number, y0 = 0): void {
  const uo = Math.floor(ihash(seed, 1) * 8) / 8, vo = Math.floor(ihash(seed, 2) * 8) / 8;
  const pts: Array<[number, number]> = [[cx - hw, cz - hd], [cx + hw, cz - hd], [cx + hw, cz + hd], [cx - hw, cz + hd]];
  for (let k = 0; k < 4; k++) {
    const [ax, az] = pts[k], [bx, bz] = pts[(k + 1) & 3], len = Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2) || 1;
    const u1 = uo + len / 24, v1 = vo + h / 28;
    addQuad(b, [bx, y0, bz], [ax, y0, az], [ax, y0 + h, az], [bx, y0 + h, bz], [(bz - az) / len, 0, -(bx - ax) / len], col, [[uo, vo], [u1, vo], [u1, v1], [uo, v1]]);
  }
  addQuad(b, [cx - hw, y0 + h, cz - hd], [cx - hw, y0 + h, cz + hd], [cx + hw, y0 + h, cz + hd], [cx + hw, y0 + h, cz - hd], [0, 1, 0], [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55], [[0.002, 0.002], [0.002, 0.002], [0.002, 0.002], [0.002, 0.002]]);
}

function addPlanter(b: MeshBuilder, garden: Garden, cx: number, cz: number, hx: number, hz: number, seed: number): void {
  b.addBox(cx, 0.36, cz, hx, 0.36, hz, [0.62, 0.60, 0.56]); b.addBox(cx, 0.735, cz, hx + 0.04, 0.025, hz + 0.04, [0.72, 0.70, 0.66]);
  b.addBox(cx, 0.765, cz, hx - 0.08, 0.008, hz - 0.08, [0.12, 0.08, 0.05]);
  const along = hx > hz, len = (along ? hx : hz) * 2 - 0.5, wide = (along ? hz : hx) * 2 - 0.4;
  for (let t = 0, i = seed * 997; t <= len; t += 0.36) for (let w = 0; w <= wide; w += 0.36, i++) {
    const a = -len / 2 + t + (ihash(i, 1) - 0.5) * 0.22, c = -wide / 2 + w + (ihash(i, 2) - 0.5) * 0.2, drift = Math.sin(a * 0.9 + seed * 2) + (ihash(i, 3) - 0.5) * 1.3;
    const kind = drift > 0.75 ? "Grass" : drift > -0.1 ? "Lavender" : drift > -0.75 ? "Bloom" : "Bush";
    garden.plant(kind, cx + (along ? a : c), 0.74, cz + (along ? c : a), { Grass: 0.85, Lavender: 1, Bloom: 1.05, Bush: 0.62 }[kind] * (0.85 + 0.35 * ihash(i, 4)));
  }
}

function mkCanvasBoard(w: number, h: number, aniso: number) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const tex = canvasTex(c, THREE.ClampToEdgeWrapping, true, aniso);
  const mat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.4, roughness: 0.85 });
  return { c, g: c.getContext("2d")!, tex, mat };
}

function addPlane(w: number, h: number, mat: THREE.Material, parent: THREE.Group, x: number, y: number, z: number, ry: number): void {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z); m.rotation.y = ry; freezeStaticMatrices(m); parent.add(m);
}

function mkLampMat(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0xfff4df, emissive: 0xffd28a, emissiveIntensity: 1.0, roughness: 0.3 });
}

function mkVenueFloor(grp: THREE.Group, tex: ReturnType<TextureBundle["getCourt"]>, b: { x0: number; x1: number; z0: number; z1: number }, ns: number, mirrorHidden: THREE.Object3D[]): void {
  const mat = new THREE.MeshStandardMaterial({ map: tex.map, roughnessMap: tex.rough, normalMap: tex.normal, roughness: 1, metalness: 0 });
  mat.normalScale.set(ns, ns);
  addMesh(grp, buildFloorGeo(b.x0, b.x1, b.z0, b.z1), mat, { recv: true, mirror: mirrorHidden });
}

export interface ClassicVenueBuild {
  group: THREE.Group; lampMat: THREE.MeshStandardMaterial; mirrorHidden: THREE.Object3D[];
  applyPreset: (pr: SkyPreset) => void;
  updateBoards: (game: GameState, youLabel: string, oppLabel: string, speedMph: number, trainingScore?: number, trainingTime?: number) => void;
  tickClock: () => void;
}

export function buildClassicVenue(textures: TextureBundle, assets: AssetManager): ClassicVenueBuild {
  const grp = new THREE.Group(), mirrorHidden: THREE.Object3D[] = [];
  mkVenueFloor(grp, textures.getCourt("classic"), CLASSIC_BOUNDS, 0.4, mirrorHidden);

  const S = new MeshBuilder(), P = new MeshBuilder(), T = new MeshBuilder(), Lmp = new MeshBuilder();
  const garden = new Garden(), chairs: Seat[] = [], stands = new Map<string, { lod: FanLod; seats: Seat[] }>();
  const sit = (stand: string, lod: FanLod, x: number, y: number, z: number, yaw: number, taken = true) => {
    chairs.push({ x, y, z, yaw });
    if (taken && ihash(chairs.length, 31) < 0.9) { const st = stands.get(stand) ?? { lod, seats: [] }; st.seats.push({ x, y, z, yaw }); stands.set(stand, st); }
  };
  const aisle = (z: number) => [-0.4, NET - 0.7, 22.8].some((a) => Math.abs(z - a) < 0.62);
  const wallG: RGB = [0.035, 0.15, 0.08], wallTop: RGB = [0.05, 0.2, 0.11], seatG: RGB = [0.07, 0.27, 0.15];
  const conc: RGB = [0.42, 0.44, 0.40], conc2: RGB = [0.38, 0.4, 0.37], trim: RGB = [0.92, 0.9, 0.84];
  const purple: RGB = [0.36, 0.18, 0.44], dark: RGB = [0.03, 0.09, 0.05], steel: RGB = [0.82, 0.84, 0.86], roofUnder: RGB = [0.60, 0.64, 0.62];
  const ROOF_Y = 14.6, LZ0 = -5.4, LZ1 = 29.2, LZC = (LZ0 + LZ1) / 2, LZH = (LZ1 - LZ0) / 2;

  addQuad(S, [-320, -0.01, -320], [-320, -0.01, 340], [320, -0.01, 340], [320, -0.01, -320], [0, 1, 0], [0.07, 0.17, 0.05]);

  for (const sx of [-1, 1]) {
    S.addBox(sx * 9.76, 0.37, NET, 0.05, 0.37, L / 2 + 6.6, wallG);
    S.addBox(sx * 9.76, 0.76, NET, 0.07, 0.025, L / 2 + 6.6, wallTop);
    S.addBox(sx * 9.705, 0.6, NET, 0.005, 0.03, L / 2 + 6.6, purple);
  }
  for (const [ez, dir] of [[-6.62, -1], [L + 6.62, 1]] as Array<[number, number]>) {
    S.addBox(0, 1.1, ez + dir * 0.05, 10.05, 1.1, 0.05, wallG);
    S.addBox(0, 2.22, ez + dir * 0.05, 10.1, 0.03, 0.08, wallTop);
    for (let x = -9.2; x <= 9.21; x += 0.92) if (Math.abs(x) > 5.6) for (const [y, k] of [[0, 1.05], [0.95, 1.0]]) garden.plant("Hedge", x, y, ez - dir * 0.10, k);
  }

  for (const sx of [-1, 1]) {
    for (let r = 0; r < 6; r++) {
      const x = 10.35 + r * 0.6, y = 0.46 + r * 0.48;
      S.addBox(sx * x, (y - 0.04) / 2, LZC, 0.3, (y - 0.04) / 2, LZH, r & 1 ? conc : conc2);
      for (const ez of [LZ0 - 0.05, LZ1 + 0.05]) S.addBox(sx * x, (y + 0.4) / 2, ez, 0.3, (y + 0.4) / 2, 0.05, wallG);
      // The three front rows around the net belong to CourtLife, which seats its own detailed spectators there.
      for (let z = 3.72 - 13 * 0.68; z < LZ1 - 0.3; z += 0.68) if (!aisle(z)) sit(`low${sx}`, "Lo", sx * (x - 0.02), y + 0.04, z, sx * -Math.PI / 2, r > 2 || z < 3.4 || z > 19);
      for (const a of [-0.4, NET - 0.7, 22.8]) { S.addBox(sx * x, y - 0.02, a, 0.29, 0.02, 0.5, [0.66, 0.67, 0.62]); S.addBox(sx * (x - 0.28), y + 0.005, a, 0.02, 0.008, 0.5, [0.9, 0.82, 0.3]); }
    }
    S.addBox(sx * 13.82, 2.0, LZC, 0.08, 2.0, LZH + 0.1, wallG);
    S.addBox(sx * 15.3, 2.1, LZC, 0.12, 2.1, LZH, wallG);
    S.addBox(sx * 15.22, 4.05, LZC, 0.06, 0.06, LZH, trim);
    for (let r = 0; r < 12; r++) {
      const x = 15.6 + r * 0.72, y = 4.2 + r * 0.52;
      S.addBox(sx * x, y / 2, LZC, 0.36, y / 2, LZH, r & 1 ? conc : conc2);
      for (let z = LZ0 + 0.4; z < LZ1 - 0.3; z += 0.66) if (!aisle(z)) sit(`up${sx}`, "Far", sx * x, y + 0.05, z, sx * -Math.PI / 2);
    }
    S.addBox(sx * 20.2, ROOF_Y + 0.2, LZC, 5.4, 0.2, LZH + 1.4, roofUnder);
    S.addBox(sx * 14.92, ROOF_Y + 0.1, LZC, 0.08, 0.5, LZH + 1.4, steel);
    S.addBox(sx * 20.2, ROOF_Y - 0.6, LZC, 5.3, 0.6, LZH + 1.3, roofUnder);
    for (let z = LZ0; z <= LZ1 + 0.1; z += (LZ1 - LZ0) / 5) S.addBox(sx * 15.25, (4.2 + ROOF_Y) / 2, z, 0.09, (ROOF_Y - 4.2) / 2, 0.09, steel);
  }

  for (const [z0, dir, rows] of [[L + 7.5, 1, 14], [-8.4, -1, 10]] as Array<[number, number, number]>) {
    const rise = dir > 0 ? 0.5 : 0.42;
    for (let r = 0; r < rows; r++) {
      const z = z0 + dir * r * 0.75, y = 1.9 + r * rise;
      S.addBox(0, y / 2, z, 24.6, y / 2, 0.38, r & 1 ? conc : conc2);
      for (let x = -23.8; x <= 23.81; x += 0.68) {
        const inBox = dir > 0 && r < 4 && Math.abs(x) < 4.0;
        if (!inBox && [-14, 0, 14].some((a) => Math.abs(x - a) < 0.6)) continue;
        sit(inBox ? "box" : `end${dir}${Math.sign(x)}`, inBox ? "Lo" : "Far", x, y + 0.05, z, dir > 0 ? Math.PI : 0);
      }
    }
    const zb = z0 + dir * rows * 0.75, yt = 1.9 + rows * rise, zm = (z0 + zb) / 2, zhd = Math.abs(zb - z0) / 2;
    S.addBox(0, (yt + 1.2) / 2, zb, 24.8, (yt + 1.2) / 2, 0.12, wallG);
    S.addBox(0, ROOF_Y + 0.2, zm + dir * 0.6, 25.6, 0.2, zhd + 1.4, roofUnder);
    S.addBox(0, ROOF_Y + 0.1, z0 - dir * 0.75, 25.6, 0.5, 0.08, steel);
    S.addBox(0, ROOF_Y - 0.6, zm + dir * 0.6, 25.5, 0.6, zhd + 1.3, roofUnder);
    for (const sx of [-1, 1]) S.addBox(sx * 24.75, (yt + 1.2) / 2, zm, 0.12, (yt + 1.2) / 2, zhd, wallG);
    if (dir > 0) {
      S.addBox(0, 1.75, z0 - 0.42, 4.3, 0.2, 0.05, [0.42, 0.27, 0.14]);
      for (const sx of [-1, 1]) S.addBox(sx * 4.3, 2.4, z0 + 1.1, 0.05, 0.85, 1.55, [0.42, 0.27, 0.14]);
      S.addBox(0, yt + 3.4, zb - 0.1, 5.4, 2.2, 0.18, dark);
    }
  }

  const TZ = [-4.5, 1.8, 8.1, 14.4, 20.7, 27.0, 33.3];
  for (const tz of TZ) {
    const top = (i: number): [number, number] => { const x = -15.8 + 3.16 * i; return [x, ROOF_Y + 1.0 + 2.6 * (1 - (x / 15.8) ** 2)]; };
    for (let i = 0; i < 10; i++) {
      const [xa, ya] = top(i), [xb, yb] = top(i + 1);
      addBeam(T, xa, ya, tz, xb, yb, tz, 0.11, steel);
      addBeam(T, xa, ROOF_Y + 0.5, tz, xb, ROOF_Y + 0.5, tz, 0.08, steel);
      addBeam(T, xa, ROOF_Y + 0.5, tz, xa, ya, tz, 0.05, steel);
      addBeam(T, xa, ROOF_Y + 0.5, tz, xb, yb, tz, 0.045, steel);
    }
  }
  for (const [x, yo] of [[-8, 1.95], [0, 2.6], [8, 1.95]]) addBeam(T, x, ROOF_Y + 1.0 + yo, TZ[0], x, ROOF_Y + 1.0 + yo, TZ[TZ.length - 1], 0.07, steel);

  const judges: Seat[] = [];
  for (const [lx, lz, f] of [[-7.0, -4.2, "+x"], [7.0, -4.2, "-x"], [-7.0, L + 4.2, "+x"], [7.0, L + 4.2, "-x"]] as Array<[number, number, "+x" | "-x"]>) {
    P.addBox(lx, 0.45, lz, 0.22, 0.03, 0.22, seatG);
    P.addBox(lx, 0.22, lz, 0.18, 0.22, 0.18, dark);
    P.addBox(lx - (f === "+x" ? 0.2 : -0.2), 0.75, lz, 0.03, 0.3, 0.22, seatG);
    judges.push({ x: lx, y: 0.48, z: lz, yaw: f === "+x" ? Math.PI / 2 : -Math.PI / 2 });
  }
  for (const [fx, fz] of [[-9.1, -5.6], [9.1, -5.6], [-9.1, L + 5.6], [9.1, L + 5.6], [-9.3, NET - 6], [9.3, NET + 6]]) {
    P.addBox(fx, 0.22, fz, 0.38, 0.22, 0.55, wallG); P.addBox(fx, 0.45, fz, 0.41, 0.02, 0.58, trim);
    for (let k = 0; k < 12; k++) garden.plant(k % 4 ? "Bloom" : "Bush", fx + ((k % 3) - 1) * 0.24, 0.42, fz + (Math.floor(k / 3) - 1.5) * 0.27, k % 4 ? 0.95 : 0.5);
  }
  for (const bx of [-11.8, 11.8]) S.addBox(bx, 3.3, L + 7.16, 1.9, 0.75, 0.05, dark);
  S.addBox(2.9, 2.85, L + 6.72, 0.62, 0.62, 0.06, dark);

  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * TAU + ihash(i, 1) * 0.1, r = 52 + ihash(i, 2) * 30;
    garden.plant(i % 2 ? "Tree_A" : "Tree_B", Math.sin(a) * r * 0.85, i % 2 ? -7 : -2, NET + Math.cos(a) * (i % 2 ? r : r + 9), 2.0 + ihash(i, 3) * 0.9);
  }
  for (const sx of [-1, 1]) for (let z = -3.5; z <= 27.5; z += 3.1) Lmp.addBox(sx * 14.95, ROOF_Y - 0.55, z, 0.07, 0.12, 0.4, WHITE);
  for (const tz of TZ) for (let x = -12; x <= 12.1; x += 4) Lmp.addBox(x, ROOF_Y + 0.36, tz, 0.15, 0.07, 0.15, WHITE);

  addMesh(grp, S.build(), vcMat(0.86), { recv: true });
  addMesh(grp, P.build(), vcMat(0.7), { cast: true, recv: true });
  addMesh(grp, T.build(), vcMat(0.45, { metalness: 0.3 }), { cast: true });
  garden.grow(grp, assets, textures);
  // Tip-up stadium chairs, coloured in soft random blocks.
  const chairGeo = buildPrim((b) => { b.addBox(0, -0.035, 0.02, 0.215, 0.022, 0.19, WHITE); b.addBox(0, 0.20, -0.20, 0.215, 0.20, 0.022, WHITE); });
  const chairIm = new THREE.InstancedMesh(chairGeo, vcMat(0.55), chairs.length), o = new THREE.Object3D(), tone = new THREE.Color();
  chairs.forEach((c, i) => { const k = 0.8 + ihash(i, 77) * 0.45; o.position.set(c.x, c.y, c.z); o.rotation.y = c.yaw; o.updateMatrix(); chairIm.setMatrixAt(i, o.matrix); chairIm.setColorAt(i, tone.setRGB(seatG[0] * k, seatG[1] * k, seatG[2] * k)); });
  chairIm.receiveShadow = true; chairIm.computeBoundingSphere(); freezeStaticMatrices(chairIm); grp.add(chairIm);
  let salt = 4000;
  for (const [name, st] of stands) grp.add(...buildFans(assets, st.seats, st.lod, (salt += 3000), name === "box" ? { shirts: FORMAL_SHIRTS } : {}));
  grp.add(...buildFans(assets, judges, "Hi", 900, { shirts: [[0.88, 0.86, 0.78]], shadows: true }));
  const lampMat = mkLampMat();
  addMesh(grp, Lmp.build(), lampMat);

  const scoreboard = mkCanvasBoard(1024, 368, textures.aniso);
  addPlane(10.0, 3.6, scoreboard.mat, grp, 0, 12.3, L + 17.68, Math.PI);
  addPlane(3.6, 1.3, scoreboard.mat, grp, 11.8, 3.3, L + 7.08, Math.PI);
  const speedBoard = mkCanvasBoard(512, 192, textures.aniso);
  addPlane(3.4, 1.27, speedBoard.mat, grp, -11.8, 3.3, L + 7.08, Math.PI);

  const crestTex = mkCrestTex(textures.aniso);
  const crestMat = new THREE.MeshStandardMaterial({ map: crestTex, emissiveMap: crestTex, emissive: 0xffffff, emissiveIntensity: 0.06, transparent: true, roughness: 0.8 });
  for (const cx of [-4.6, 4.6]) { addPlane(1.25, 1.25, crestMat, grp, cx, 1.25, L + 6.5, Math.PI); addPlane(1.25, 1.25, crestMat, grp, cx, 1.25, -6.5, 0); }

  const clockFace = mkCanvasBoard(256, 256, textures.aniso);
  clockFace.mat.transparent = true;
  addPlane(1.1, 1.1, clockFace.mat, grp, 2.9, 2.85, L + 6.64, Math.PI);

  let lastBoardKey = "", lastSpeed = -1, clockMinute = -1;
  const drawClock = () => {
    const { g, c, tex } = clockFace, S2 = c.width, r = S2 / 2 - 6, now = new Date();
    g.clearRect(0, 0, S2, S2);
    for (const [col, rad] of [["#1a3d2a", r + 4], ["#f6f3ea", r - 10]] as Array<[string, number]>) { g.fillStyle = col; g.beginPath(); g.arc(128, 128, rad, 0, TAU); g.fill(); }
    g.strokeStyle = "#1b1b1b"; g.lineCap = "round";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU; g.lineWidth = i % 3 ? 4 : 8;
      g.beginPath(); g.moveTo(128 + Math.sin(a) * (r - 22), 128 - Math.cos(a) * (r - 22)); g.lineTo(128 + Math.sin(a) * (r - 40), 128 - Math.cos(a) * (r - 40)); g.stroke();
    }
    const hand = (a: number, len: number, w: number) => { g.lineWidth = w; g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.sin(a) * len, 128 - Math.cos(a) * len); g.stroke(); };
    hand((((now.getHours() % 12) + now.getMinutes() / 60) / 12) * TAU, r * 0.5, 10);
    hand((now.getMinutes() / 60) * TAU, r * 0.75, 7);
    tex.needsUpdate = true; clockMinute = now.getMinutes();
  };
  const drawSpeed = (mph: number) => {
    const rd = Math.round(mph); if (rd === lastSpeed) return; lastSpeed = rd;
    const { g, c, tex } = speedBoard;
    g.fillStyle = "#0b1410"; g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = "#1e5a3a"; g.lineWidth = 8; g.strokeRect(8, 8, c.width - 16, c.height - 16);
    g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "700 28px 'Trebuchet MS',sans-serif"; g.fillStyle = "#9fb8a8"; g.fillText("SERVE SPEED", c.width / 2, 42);
    g.font = "900 92px 'Trebuchet MS','Arial Black',sans-serif"; g.fillStyle = rd >= 120 ? "#ff825c" : "#f2d35b";
    g.fillText(rd > 20 ? `${rd} mph` : "— mph", c.width / 2, 122);
    tex.needsUpdate = true;
  };
  const updateBoards = (game: GameState, youLabel: string, oppLabel: string, speedMph: number, trainingScore?: number, trainingTime?: number) => {
    drawSpeed(speedMph);
    const key = game.mode === "training" ? `tr|${trainingScore}|${Math.floor(trainingTime || 0)}`
      : `${youLabel}|${oppLabel}|${game.games.join()}|${game.pts.join()}|${game.tbPts.join()}|${game.tiebreak}|${game.server}|${game.phase === "title"}`;
    if (key === lastBoardKey) return; lastBoardKey = key;
    const { g, c, tex } = scoreboard, W2 = c.width, H2 = c.height;
    g.fillStyle = "#0b1410"; g.fillRect(0, 0, W2, H2);
    g.strokeStyle = "#1e5a3a"; g.lineWidth = 10; g.strokeRect(10, 10, W2 - 20, H2 - 20);
    g.fillStyle = "#d9b44a"; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "900 54px 'Trebuchet MS','Arial Black',sans-serif"; g.fillText("LAGOON OPEN", W2 / 2, 62);
    g.fillStyle = "rgba(217,180,74,0.5)"; g.fillRect(40, 102, W2 - 80, 4);
    if (game.mode === "training") {
      g.font = "700 32px 'Trebuchet MS',sans-serif"; g.fillStyle = "#9fb8a8"; g.fillText("TRAINING CIRCUIT", W2 / 2, 148);
      g.font = "900 92px 'Trebuchet MS','Arial Black',sans-serif"; g.fillStyle = "#f2d35b";
      g.fillText(`${trainingScore || 0} PTS   ·   ${Math.ceil(trainingTime || 0)}s`, W2 / 2, 256);
    } else {
      g.font = "700 30px 'Trebuchet MS',sans-serif"; g.fillStyle = "#9fb8a8"; g.fillText("GAMES", 700, 132); g.fillText("POINTS", 880, 132);
      ([[youLabel, 0], [oppLabel, 1]] as Array<[string, 0 | 1]>).forEach(([nm, i], k) => {
        const y = 200 + k * 108;
        g.textAlign = "left"; g.font = "900 62px 'Trebuchet MS','Arial Black',sans-serif"; g.fillStyle = "#f4f1e6";
        g.fillText(String(nm).toUpperCase().slice(0, 12), 96, y);
        if (game.server === i && game.phase !== "title") { g.fillStyle = "#e8d25a"; g.beginPath(); g.arc(60, y, 13, 0, TAU); g.fill(); }
        g.textAlign = "center"; g.fillStyle = "#f2d35b";
        g.fillText(String(game.games[i]), 700, y);
        g.fillText(game.phase === "title" ? "0" : pointLabel(game.pts, i, game.tiebreak, game.tbPts), 880, y);
      });
    }
    tex.needsUpdate = true;
  };
  drawSpeed(0); drawClock();
  {
    const { g, c, tex } = scoreboard;
    g.fillStyle = "#0b1410"; g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = "#1e5a3a"; g.lineWidth = 10; g.strokeRect(10, 10, c.width - 20, c.height - 20);
    g.fillStyle = "#d9b44a"; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "900 64px 'Trebuchet MS','Arial Black',sans-serif"; g.fillText("LAGOON OPEN · CLASSIC LAWN", c.width / 2, c.height / 2);
    tex.needsUpdate = true;
  }

  return {
    group: grp, lampMat, mirrorHidden, updateBoards,
    applyPreset(pr) {
      lampMat.emissiveIntensity = 0.6 + pr.lanternGlow + pr.floodGlow * 0.85;
      const bGlow = 0.3 + pr.lanternGlow * 0.18;
      scoreboard.mat.emissiveIntensity = speedBoard.mat.emissiveIntensity = clockFace.mat.emissiveIntensity = bGlow;
    },
    tickClock() { if (new Date().getMinutes() !== clockMinute) drawClock(); },
  };
}

export interface CityVenueBuild {
  group: THREE.Group; lampMat: THREE.MeshStandardMaterial; mirrorHidden: THREE.Object3D[];
  applyPreset: (pr: SkyPreset) => void;
}

export function buildCityVenue(textures: TextureBundle, assets: AssetManager): CityVenueBuild {
  const grp = new THREE.Group(), mirrorHidden: THREE.Object3D[] = [];
  mkVenueFloor(grp, textures.getCourt("city"), CITY_BOUNDS, 0.16, mirrorHidden);

  const S = new MeshBuilder(), P = new MeshBuilder(), B = new MeshBuilder(), GL = new MeshBuilder();
  const R = new MeshBuilder(), D = new MeshBuilder(), Lmp = new MeshBuilder();
  const garden = new Garden();
  const metal: RGB = [0.2, 0.22, 0.24], teak: RGB = [0.55, 0.36, 0.2], stone: RGB = [0.74, 0.72, 0.67];
  const conc: RGB = [0.56, 0.55, 0.52], Y = CITY_Y, TX0 = -16.4, TX1 = 16.4, TZ0 = -17.4, TZ1 = L + 13.8, TZC = (TZ0 + TZ1) / 2, TZH = (TZ1 - TZ0) / 2;

  const q = (x: number, z: number): [number, number] => [x / 2.4, z / 2.4];
  for (const [a0, a1, b0, b1] of [
    [TX0, CITY_BOUNDS.x0, TZ0, TZ1], [CITY_BOUNDS.x1, TX1, TZ0, TZ1],
    [CITY_BOUNDS.x0, CITY_BOUNDS.x1, TZ0, CITY_BOUNDS.z0], [CITY_BOUNDS.x0, CITY_BOUNDS.x1, CITY_BOUNDS.z1, TZ1],
  ]) addQuad(D, [a0, 0.008, b0], [a0, 0.008, b1], [a1, 0.008, b1], [a1, 0.008, b0], [0, 1, 0], WHITE, [q(a0, b0), q(a0, b1), q(a1, b1), q(a1, b0)]);

  addBuilding(B, 0, TZC, TX1, TZH, -Y, [0.78, 0.74, 0.68], 3, Y);
  for (const [cx, cz, hx, hz] of [[0, TZ0, TX1 + 0.15, 0.15], [0, TZ1, TX1 + 0.15, 0.15], [TX1, TZC, 0.15, TZH]]) S.addBox(cx, 0.06, cz, hx, 0.08, hz, stone);

  addBuilding(GL, -27, TZC + 4, 10.6, TZH + 10, 96, [0.86, 0.92, 0.98], 7, 6.2);
  addBuilding(GL, -29.5, TZC + 4, 13.1, TZH + 10, 6.2 - Y, [0.55, 0.62, 0.68], 8, Y);
  S.addBox(-16.5, 6.0, TZC + 4, 0.25, 0.25, TZH + 10, [0.3, 0.32, 0.34]);
  for (let z = TZ0; z <= TZ1 + 0.1; z += (TZ1 - TZ0) / 6) S.addBox(-16.6, 3.0, z, 0.25, 3.0, 0.25, [0.3, 0.32, 0.34]);

  const BZ0 = 2.6, BZ1 = 21.2, BZC = (BZ0 + BZ1) / 2, BZH = (BZ1 - BZ0) / 2;
  for (const sx of [-1, 1]) {
    for (let r = 0; r < 3; r++) {
      const x = 10.35 + r * 0.6, y = 0.46 + r * 0.48;
      S.addBox(sx * x, (y - 0.04) / 2, BZC, 0.3, (y - 0.04) / 2, BZH, stone);
      S.addBox(sx * x, y - 0.015, BZC, 0.24, 0.022, BZH, teak);
    }
    for (const ez of [BZ0 - 0.05, BZ1 + 0.05]) S.addBox(sx * 10.95, 0.62, ez, 0.9, 0.62, 0.05, stone);
    addPlanter(S, garden, sx * 12.95, NET, 0.75, (L + 12) / 2, sx > 0 ? 1 : 2);
  }
  addPlanter(S, garden, 0, L + 9.3, 12.2, 0.9, 3);
  for (const [i, x] of [-10.2, -5.0, 5.0, 10.2].entries()) garden.plant(i & 1 ? "Tree_B" : "Tree_A", x, 0.7, L + 9.3, 0.56);

  for (const sx of [-1, 1]) for (const lz of [-1.5, 25.2]) {
    S.addCyl(sx * 14.3, 0, lz, 0.07, 0.06, 0, 5.7, 8, metal);
    S.addBox(sx * 13.75, 5.62, lz, 0.6, 0.04, 0.05, metal);
    S.addBox(sx * 13.15, 5.52, lz, 0.26, 0.07, 0.16, metal);
    Lmp.addBox(sx * 13.15, 5.43, lz, 0.23, 0.025, 0.14, WHITE);
  }

  for (const [ax, az, bx, bz] of [[TX1 - 0.1, TZ0 + 0.1, TX1 - 0.1, TZ1 - 0.1], [TX0 + 2, TZ1 - 0.1, TX1 - 0.1, TZ1 - 0.1], [TX0 + 2, TZ0 + 0.1, TX1 - 0.1, TZ0 + 0.1]]) {
    const len = Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2) || 1;
    addQuad(R, [ax, 0.08, az], [bx, 0.08, bz], [bx, 1.15, bz], [ax, 1.15, az], [0, 0, 1], WHITE);
    addBeam(S, ax, 1.18, az, bx, 1.18, bz, 0.035, metal);
    for (let t = 0; t <= len; t += 1.6) S.addBox(lerp(ax, bx, t / len), 0.575, lerp(az, bz, t / len), 0.02, 0.575, 0.02, metal);
  }

  const PZ0 = -15.6, PZ1 = -10.2, PX = 9.0, PH = 3.3;
  for (const x of [-PX, -PX / 3, PX / 3, PX]) for (const z of [PZ0, PZ1]) P.addBox(x, PH / 2, z, 0.09, PH / 2, 0.09, metal);
  for (const z of [PZ0, PZ1]) P.addBox(0, PH, z, PX + 0.3, 0.14, 0.09, metal);
  for (let x = -PX; x <= PX + 0.01; x += 0.5) P.addBox(x, PH + 0.2, (PZ0 + PZ1) / 2, 0.05, 0.07, (PZ1 - PZ0) / 2 + 0.5, teak);
  for (const [x, z] of [[-5.5, -12.9], [-1.2, -12.9], [4.0, -12.9]]) {
    P.addCyl(x, 0, z, 0.06, 0.06, 0, 0.72, 8, metal);
    P.addCyl(x, 0, z, 0.45, 0.45, 0.72, 0.76, 14, [0.92, 0.9, 0.86]);
    for (const s of [-1, 1]) {
      const cx = x + s * 0.75;
      P.addCyl(cx, 0, z, 0.24, 0.24, 0.44, 0.48, 12, [0.32, 0.38, 0.3]);
      for (const [lx, lz] of [[0.15, 0.15], [-0.15, 0.15], [0.15, -0.15], [-0.15, -0.15]]) P.addBox(cx + lx, 0.22, z + lz, 0.012, 0.22, 0.012, metal);
      P.addBox(cx + s * 0.22, 0.74, z, 0.015, 0.28, 0.2, [0.32, 0.38, 0.3]);
    }
  }
  P.addCyl(-1.2, 0.76, -12.9, 0.04, 0.04, 0, 0.26, 8, [0.85, 0.83, 0.78]);

  for (const [lx, lz] of [[0.18, 0.18], [-0.18, 0.18], [0.18, -0.18], [-0.18, -0.18]]) P.addBox(3.0 + lx, 0.4, -7.4 + lz, 0.012, 0.4, 0.012, metal);
  for (const y of [0.42, 0.78]) {
    for (const s of [-1, 1]) { P.addBox(3.0, y, -7.4 + s * 0.19, 0.2, 0.012, 0.012, metal); P.addBox(3.0 + s * 0.19, y, -7.4, 0.012, 0.012, 0.2, metal); }
  }
  for (let k = 0; k < 14; k++) P.addSphere(3.0 + (ihash(k, 1) - 0.5) * 0.28, 0.48 + (k % 4) * 0.07, -7.4 + (ihash(k, 2) - 0.5) * 0.28, 0.034, 0.034, 0.034, 6, 4, [0.86, 0.95, 0.3]);
  P.addCyl(7.55, 0, NET + 4.4, 0.22, 0.24, 0, 0.9, 12, [0.24, 0.3, 0.26]);

  addQuad(S, [-600, Y, -600], [-600, Y, 62], [600, Y, 62], [600, Y, -600], [0, 1, 0], [0.24, 0.24, 0.23]);
  addQuad(S, [-700, Y, 300], [-700, Y, 900], [700, Y, 900], [700, Y, 300], [0, 1, 0], [0.24, 0.24, 0.23]);
  S.addBox(0, Y - 1.2, 62, 600, 1.2, 0.6, [0.4, 0.38, 0.35]);
  S.addBox(0, Y - 1.2, 300, 700, 1.2, 0.6, [0.4, 0.38, 0.35]);
  addQuad(S, [-60, Y + 0.02, TZ0 - 14], [-60, Y + 0.02, 58], [60, Y + 0.02, 58], [60, Y + 0.02, TZ0 - 14], [0, 1, 0], [0.06, 0.065, 0.07]);
  S.addBox(0, Y + 0.08, TZC, TX1 + 3.5, 0.08, TZH + 3.5, conc);
  S.addBox(0, Y + 0.08, 52, 60, 0.08, 6, conc);
  for (let x = -58; x < 58; x += 6) S.addBox(x, Y + 0.03, TZ1 + 10, 1.5, 0.01, 0.08, [0.85, 0.66, 0.12]);

  let ti = 0;
  const street = (x: number, z: number) => garden.plant(ti++ & 1 ? "Tree_A" : "Tree_B", x, Y, z, 1.15 + ihash(ti, 6) * 0.3);
  for (let z = TZ0 - 1.5; z <= TZ1 + 1.6; z += 7.4) street(TX1 + 2.4, z);
  for (let x = -10; x <= TX1 + 2; x += 7.4) { street(x, TZ1 + 2.4); street(x, TZ0 - 2.4); }
  for (let x = -55; x <= 55; x += 6.5) street(x, 50 + ihash(ti, 8) * 4);

  const carCols: RGB[] = [[0.7, 0.1, 0.08], [0.9, 0.9, 0.88], [0.08, 0.1, 0.14], [0.2, 0.32, 0.56], [0.6, 0.62, 0.64], [0.92, 0.72, 0.12]];
  const car = (cx: number, cz: number, alongX: boolean, i: number) => {
    const c = carCols[Math.floor(ihash(i, 7) * 6)], [hx, hz] = alongX ? [2.1, 0.88] : [0.88, 2.1], [cx2, cz2] = alongX ? [1.15, 0.8] : [0.8, 1.15];
    S.addBox(cx, Y + 0.6, cz, hx, 0.32, hz, c);
    S.addBox(cx, Y + 1.12, cz, cx2, 0.24, cz2, [0.08, 0.1, 0.13]);
    S.addBox(cx, Y + 1.38, cz, cx2 * 0.96, 0.03, cz2 * 0.96, c);
  };
  let ci = 0;
  for (let x = -40; x <= 40; x += 5.6) if (ihash(ci++, 19) < 0.6) car(x, TZ1 + 6.2, true, ci);
  for (let z = -10; z <= 40; z += 5.6) if (ihash(ci++, 19) < 0.5) car(TX1 + 6.2, z, false, ci);

  const bCols: RGB[] = [[0.78, 0.74, 0.68], [0.62, 0.6, 0.58], [0.72, 0.56, 0.46], [0.5, 0.56, 0.62], [0.86, 0.84, 0.8], [0.56, 0.42, 0.36]];
  const gCols: RGB[] = [[0.8, 0.88, 0.96], [0.7, 0.8, 0.9], [0.86, 0.9, 0.92], [0.62, 0.72, 0.8]];
  let bi = 0;
  const bld = (cx: number, cz: number, w: number, d: number, h: number, glassK = 0.35) => {
    if (ihash(bi, 12) < glassK) addBuilding(GL, cx, cz, w / 2, d / 2, h, gCols[Math.floor(ihash(bi, 8) * 4)], bi, Y);
    else addBuilding(B, cx, cz, w / 2, d / 2, h, bCols[Math.floor(ihash(bi, 8) * 6)], bi, Y);
    if (ihash(bi, 9) < 0.15 && h < 50) { S.addCyl(cx, Y + h, cz, 1.1, 1.1, 1.4, 3.6, 8, [0.42, 0.3, 0.22]); S.addCyl(cx, Y + h, cz, 1.15, 0.05, 3.6, 4.6, 8, [0.3, 0.22, 0.16]); }
    else if (Math.abs(cz) < 110) { // parapet, stair head and air handlers on roofs near enough to read
      for (const [px, pz, hx, hz] of [[0, -d / 2, w / 2, 0.15], [0, d / 2, w / 2, 0.15], [-w / 2, 0, 0.15, d / 2], [w / 2, 0, 0.15, d / 2]]) S.addBox(cx + px, Y + h + 0.35, cz + pz, hx, 0.45, hz, [0.55, 0.53, 0.5]);
      S.addBox(cx + (ihash(bi, 21) - 0.5) * w * 0.4, Y + h + 1.2, cz + (ihash(bi, 22) - 0.5) * d * 0.4, 1.5, 1.2, 1.3, [0.60, 0.57, 0.53]);
      for (let k = 0; k < 3; k++) { const ax = cx + (ihash(bi, 23 + k) - 0.5) * w * 0.7, az = cz + (ihash(bi, 26 + k) - 0.5) * d * 0.7; S.addBox(ax, Y + h + 0.5, az, 0.8, 0.45, 0.6, [0.66, 0.68, 0.7]); S.addCyl(ax, Y + h, az, 0.42, 0.42, 0.95, 1.05, 10, [0.2, 0.21, 0.23]); }
    }
    bi++;
  };
  for (let x = 30; x < 140; x += 16) for (let z = -60; z < 46; z += 16) bld(x + ihash(bi, 1) * 3, z + ihash(bi, 2) * 3, 10 + ihash(bi, 3) * 4, 10 + ihash(bi, 4) * 4, 12 + ihash(bi, 5) * (x < 60 ? 18 : 30), 0.2);
  for (let x = -150; x < -40; x += 17) for (let z = -80; z < 46; z += 17) bld(x + ihash(bi, 1) * 3, z, 11 + ihash(bi, 3) * 4, 11 + ihash(bi, 4) * 4, 30 + ihash(bi, 5) * 80, 0.45);
  for (let x = -40; x < 40; x += 16) for (let z = -95; z < -32; z += 16) bld(x, z + ihash(bi, 2) * 3, 11 + ihash(bi, 3) * 4, 11 + ihash(bi, 4) * 3, 24 + ihash(bi, 5) * 60, 0.4);
  for (let row = 0; row < 4; row++) for (let x = -330; x < 330; x += 15 + row * 3) {
    const h = 18 + ihash(bi, 5) * (16 + row * 14) + (Math.abs(x + 30) < 110 ? 16 : 0) + (ihash(bi, 7) < 0.14 ? 30 + ihash(bi, 6) * 60 : 0);
    bld(x + ihash(bi, 1) * 5, 318 + row * 28 + ihash(bi, 2) * 6, 11 + ihash(bi, 3) * 7, 12 + ihash(bi, 4) * 7, h, 0.5);
  }
  addBuilding(GL, -30, 372, 13, 13, 165, [0.82, 0.9, 0.98], 99, Y);
  addBuilding(GL, -30, 372, 9, 9, 192, [0.86, 0.92, 0.98], 98, Y);
  S.addCyl(-30, Y + 192, 372, 0.8, 0.15, 0, 55, 8, [0.85, 0.87, 0.9]);

  const BX = 95, BW = 8, deckY = Y + 10, z0 = 36, z1 = 326, t1 = 112, t2 = 250, top = Y + 62;
  const stoneB: RGB = [0.6, 0.5, 0.4], cab: RGB = [0.3, 0.28, 0.26];
  S.addBox(BX, deckY, (z0 + z1) / 2, BW, 0.6, (z1 - z0) / 2, [0.36, 0.34, 0.32]);
  for (const tz of [t1, t2]) {
    for (const sx of [-1, 1]) S.addBox(BX + sx * (BW - 1.2), (Y + top) / 2, tz, 1.7, (top - Y) / 2, 2.4, stoneB);
    S.addBox(BX, top - 4, tz, BW + 0.5, 2.5, 2.3, stoneB);
    S.addBox(BX, deckY + 14, tz, BW + 0.5, 1.6, 2.2, stoneB);
  }
  const cy = (z: number) => z < t1 ? lerp(deckY + 1, top, (z - z0) / (t1 - z0)) - 7 * Math.sin((Math.PI * (z - z0)) / (t1 - z0))
    : z > t2 ? lerp(top, deckY + 1, (z - t2) / (z1 - t2)) - 7 * Math.sin((Math.PI * (z - t2)) / (z1 - t2))
    : top - (top - deckY - 3) * 4 * ((z - t1) / (t2 - t1)) * (1 - (z - t1) / (t2 - t1));
  for (const sx of [-1, 1]) for (let z = z0, x = BX + sx * (BW - 0.5); z < z1; z += 5) {
    addBeam(S, x, cy(z), z, x, cy(z + 5), z + 5, 0.3, cab);
    if (z > z0 + 4) addBeam(S, x, deckY + 0.6, z, x, cy(z), z, 0.06, cab);
  }

  const winTex = mkWindowTex(textures.aniso);
  const cityWinMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: winTex.map, emissiveMap: winTex.lit, emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.72, metalness: 0.08 });
  const cityGlassMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: mkGlassTex(textures.aniso), emissiveMap: winTex.lit, emissive: 0xffffff, emissiveIntensity: 0.1, roughness: 0.08, metalness: 0.85 });
  addMesh(grp, B.build(), cityWinMat, { recv: true });
  addMesh(grp, GL.build(), cityGlassMat, { recv: true });
  addMesh(grp, S.build(), vcMat(0.8), { recv: true });
  addMesh(grp, P.build(), vcMat(0.6, { metalness: 0.2 }), { cast: true, recv: true });
  garden.grow(grp, assets, textures);
  addMesh(grp, D.build(), new THREE.MeshStandardMaterial({ map: mkPaverTex(textures.aniso), roughness: 0.82 }), { recv: true, mirror: mirrorHidden });
  addMesh(grp, R.build(), new THREE.MeshPhysicalMaterial({ color: 0xd8eef2, transparent: true, opacity: 0.16, roughness: 0.05, metalness: 0, side: THREE.DoubleSide, depthWrite: false }), { mirror: mirrorHidden });
  const lampMat = mkLampMat();
  addMesh(grp, Lmp.build(), lampMat);

  return {
    group: grp, lampMat, mirrorHidden,
    applyPreset(pr) {
      lampMat.emissiveIntensity = 0.6 + pr.lanternGlow + pr.floodGlow * 0.85;
      cityWinMat.emissiveIntensity = 0.12 + pr.lanternGlow * 0.42;
      cityGlassMat.emissiveIntensity = 0.04 + pr.lanternGlow * 0.3;
    },
  };
}
