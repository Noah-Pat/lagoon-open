import * as THREE from "three";
import { FLOODLIGHT_XZ, L, LANTERN_XZ, lerp, NET, NETH, POST_H, POST_X, smoothstep, TAU, VENUES } from "../core/constants";
import type { GameState, RGB, SkyPreset, VenueId } from "../core/types";
import type { NetHitState } from "../physics/ballPhysics";
import { AssetManager, cloneWithFreshMaterials, type ModelKey } from "./assets";
import { buildPrim, ISLANDS, islandPoint, type SharedGeos, WHITE } from "./geometry";
import { baseMatName, createInstancedPropMeshes, forEachMaterial, freezeStaticMatrices } from "./meshOptimize";
import { buildCityVenue, buildClassicVenue, type CityVenueBuild, type ClassicVenueBuild } from "./stadiumVenues";
import { ihash, type TextureBundle } from "./textures";

const vcMat = (rough = 0.75, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: rough, metalness: 0, ...extra });

function buildPierTrimGeo(deckHalfX: number, deckZMin: number, deckZMax: number, trimCol: RGB, railCol: RGB): THREE.BufferGeometry {
  return buildPrim((b) => {
    const darkWood: RGB = [0.24, 0.14, 0.08], rope: RGB = [0.76, 0.66, 0.48];
    const midZ = (deckZMin + deckZMax) * 0.5, halfZ = (deckZMax - deckZMin) * 0.5;
    for (const z of [deckZMax + 0.05, deckZMin - 0.05]) b.addBox(0, -0.35, z, deckHalfX + 0.15, 0.28, 0.16, darkWood);
    for (const sx of [-1, 1]) b.addBox(sx * (deckHalfX + 0.05), -0.35, midZ, 0.16, 0.28, halfZ + 0.15, darkWood);
    for (const z of [-5.08, L + 5.08]) b.addBox(0, 0.012, z, 9.65, 0.025, 0.08, trimCol);
    for (const sx of [-1, 1]) b.addBox(sx * 9.58, 0.012, NET, 0.08, 0.025, L / 2 + 5.16, trimCol);
    for (let z = deckZMin + 0.6; z <= deckZMax - 0.4; z += 5.8) for (const x of [-deckHalfX + 0.5, deckHalfX - 0.5]) b.addCyl(x, 0, z, 0.26, 0.24, -2.6, 0.05, 12, darkWood);
    for (let x = -8.5; x <= 8.6; x += 4.25) for (const z of [deckZMax - 0.6, deckZMin + 0.6]) b.addCyl(x, 0, z, 0.26, 0.24, -2.6, 0.05, 12, darkWood);

    const postZs = [-5.0, 0.5, 6.0, 11.885, 17.8, 23.5, 29.4];
    for (const sx of [-deckHalfX + 0.4, deckHalfX - 0.4]) {
      for (let i = 0; i < postZs.length; i++) {
        b.addCyl(sx, 0, postZs[i], 0.11, 0.10, 0, 1.05, 10, railCol);
        b.addSphere(sx, 1.08, postZs[i], 0.12, 0.09, 0.12, 10, 8, darkWood);
        if (i > 0) for (let k = 0; k < 10; k++) {
          const z0 = postZs[i - 1], z1 = postZs[i], t0 = k / 10, t1 = (k + 1) / 10;
          const y0 = 0.86 - Math.sin(t0 * Math.PI) * 0.24, y1 = 0.86 - Math.sin(t1 * Math.PI) * 0.24;
          b.addBox(sx, (y0 + y1) * 0.5, lerp(z0, z1, (t0 + t1) * 0.5), 0.025, 0.025, ((z1 - z0) / 10) * 0.52, rope);
        }
      }
    }
    const xs = [10.35, 10.95, 11.55], ys = [0.46, 0.94, 1.42];
    for (const side of [-1, 1]) for (let r = 0; r < 3; r++) {
      b.addBox(side * xs[r], ys[r], 11.2, 0.26, 0.045, 7.9, [0.58, 0.34, 0.18]);
      for (let z = 4.2; z <= 18.5; z += 3.5) b.addBox(side * xs[r], ys[r] * 0.5, z, 0.06, ys[r] * 0.5, 0.07, [0.22, 0.13, 0.08]);
    }
  });
}

function buildIslandPalmGeometry(): THREE.BufferGeometry {
  return buildPrim((b) => {
    const ringStarts: number[] = [];
    let px = 0, py = 0;
    for (let r = 0; r <= 8; r++) {
      const t = r / 8, cx = Math.sin(t * 1.15) * 0.85, cy = t * 5.3, rad = lerp(0.24, 0.095, t);
      const tx = Math.cos(t * 1.15) * 0.9775, tl = Math.sqrt(tx * tx + 5.3 * 5.3) || 1, rx = 5.3 / tl, ry = -tx / tl;
      const col: RGB = r & 1 ? [0.26, 0.17, 0.10] : [0.19, 0.12, 0.07];
      ringStarts.push(b.v);
      for (let s = 0; s <= 7; s++) {
        const a = (s / 7) * TAU, ca = Math.cos(a), sa = Math.sin(a);
        b.vert(cx + ca * rx * rad, cy + ca * ry * rad, sa * rad, ca * rx, ca * ry, sa, s / 7, t * 4, col);
      }
      px = cx; py = cy;
    }
    for (let r = 0; r < 8; r++) for (let s = 0; s < 7; s++) b.quad(ringStarts[r] + s, ringStarts[r + 1] + s, ringStarts[r + 1] + s + 1, ringStarts[r] + s + 1);
    b.addSphere(px, py - 0.06, 0, 0.24, 0.22, 0.24, 7, 5, [0.16, 0.11, 0.06]);

    const tiers = [[5, 0, 2.75, 0.92, 0.90, 0.44, 0.08], [6, 0.52, 3.15, 0.44, 1.42, 0.48, -0.02]];
    const steps = [0, 0.26, 0.56, 0.82, 1], widths = [0.06, 0.88, 1, 0.58, 0];
    tiers.forEach(([cnt, off, len, rise, droop, wid, yOff], ti) => {
      for (let f = 0; f < cnt; f++) {
        const yaw = ((f + off) / cnt) * TAU, dx = Math.sin(yaw), dz = Math.cos(yaw), lx = dz, lz = -dx;
        const lenVar = len * (0.92 + ((f * 37 + ti * 13) % 7) * 0.026);
        const colMain: RGB = (f + ti) & 1 ? [0.12, 0.30, 0.13] : [0.08, 0.23, 0.10], rowBase: number[] = [];
        for (let k = 0; k < 5; k++) {
          const s = steps[k], dist = s * lenVar, sy = py + yOff + Math.sin(s * Math.PI * 0.78) * rise - s * s * droop;
          const hw = widths[k] * wid, ridge = hw * 0.22, sx = px + dx * dist, sz = dz * dist;
          const col: RGB = k >= 3 ? [0.15, 0.34, 0.14] : colMain;
          rowBase.push(b.v);
          if (k === 4) { for (let d = 0; d < 3; d++) b.vert(sx, sy, sz, 0, 1, 0, 0.5, 1, col); }
          else {
            b.vert(sx - lx * hw, sy - ridge, sz - lz * hw, -lx * 0.35, 0.93, -lz * 0.35, 0, s, col);
            b.vert(sx, sy + ridge * 0.45, sz, 0, 1, 0, 0.5, s, col);
            b.vert(sx + lx * hw, sy - ridge, sz + lz * hw, lx * 0.35, 0.93, lz * 0.35, 1, s, col);
          }
        }
        for (let k = 0; k < 4; k++) {
          const a = rowBase[k], c = rowBase[k + 1];
          if (k === 3) { b.tri(a, c + 1, a + 1); b.tri(a + 1, c + 1, a + 2); }
          else { b.quad(a, c, c + 1, a + 1); b.quad(a + 1, c + 1, c + 2, a + 2); }
        }
      }
    });
  });
}

type CoastalVenueId = "pier" | "cove" | "terrace";
const COASTAL_VENUES: CoastalVenueId[] = ["pier", "cove", "terrace"];

export class VenueManager {
  public root = new THREE.Group();
  public activeVenue: VenueId = "pier";
  public netGeo: THREE.BufferGeometry;
  public tapeGeo: THREE.BufferGeometry;
  public ledScreenMesh: THREE.Mesh | null = null;
  public trophyDisplay = new THREE.Group();
  public trainingBasket = new THREE.Group();
  public mirrorHidden: THREE.Object3D[] = [];
  public gtaoHidden: THREE.Object3D[] = [];

  private pierWorld = new THREE.Group();
  private classicBuild: ClassicVenueBuild | null = null;
  private cityBuild: CityVenueBuild | null = null;
  private lastPreset: SkyPreset | null = null;
  private lastBoardArgs: [GameState, string, string, number, number | undefined, number | undefined] | null = null;
  private courtMat: THREE.MeshStandardMaterial;
  private deckMesh: THREE.Mesh;
  private deckMats: Partial<Record<CoastalVenueId, THREE.MeshStandardMaterial>> = {};
  private trimMeshes: Record<CoastalVenueId, THREE.Mesh>;
  private backdropGroups: Record<CoastalVenueId, THREE.Group>;
  private netBase: Float32Array;
  private tapeBase: Float32Array;
  private lastNetAnim = -1;
  private instancedPalms: THREE.InstancedMesh[] = [];
  private palmSpots = [{ x: -11.2, z: 27.8, ry: 0.4 }, { x: 11.2, z: 27.8, ry: -2.5 }, { x: -11.6, z: -4.4, ry: 0.9 }, { x: 11.6, z: -4.4, ry: -2.1 }];
  private _palmDummy = new THREE.Object3D();
  private _palmMat = new THREE.Matrix4();
  private boats: Array<{ obj: THREE.Object3D; x: number; z: number; s: number; dir: number; sp: number }> = [];
  private gulls = Array.from({ length: 6 }, (_, i) => ({ r: 22 + i * 7, h: 11 + (i % 3) * 3.5, ph: i * 1.3, sp: 0.16 + i * 0.025, cz: 22 + i * 6 }));
  private gullBodyIm: THREE.InstancedMesh;
  private gullWingIm: THREE.InstancedMesh;
  private _gullDummy = new THREE.Object3D();
  private _gullWingDummy = new THREE.Object3D();
  private _gullMat = new THREE.Matrix4();
  private umbrellas: Array<{ obj: THREE.Object3D; side: 0 | 1 }> = [];
  private lanternEmissives: THREE.MeshStandardMaterial[] = [];
  private floodEmissives: THREE.MeshStandardMaterial[] = [];
  private lampEmissives: THREE.MeshStandardMaterial[] = [];
  private venueLampEmissives: THREE.MeshStandardMaterial[] = [];
  private lazyMounted = new Set<string>();

  constructor(scene: THREE.Scene, private textures: TextureBundle, geos: SharedGeos, private assets: AssetManager) {
    scene.add(this.root); this.root.add(this.pierWorld);
    this._palmDummy.rotation.order = this._gullDummy.rotation.order = this._gullWingDummy.rotation.order = "YXZ";

    const netPosts = new THREE.Mesh(buildPrim((b) => {
      for (const sx of [-1, 1]) { b.addCyl(sx * POST_X, 0, NET, 0.065, 0.06, 0, POST_H + 0.06, 16, [0.10, 0.16, 0.20]); b.addSphere(sx * POST_X, POST_H + 0.08, NET, 0.072, 0.05, 0.072, 12, 8, [0.95, 0.92, 0.84]); }
      b.addBox(0, NETH * 0.5, NET, 0.035, NETH * 0.5, 0.015, [0.94, 0.92, 0.86]);
    }), vcMat(0.62));
    netPosts.castShadow = netPosts.receiveShadow = true; freezeStaticMatrices(netPosts);
    this.root.add(netPosts); this.mirrorHidden.push(netPosts);

    const pierCourt = textures.getCourt("pier");
    this.courtMat = new THREE.MeshStandardMaterial({ map: pierCourt.map, roughnessMap: pierCourt.rough, normalMap: pierCourt.normal, roughness: 1, metalness: 0 });
    this.courtMat.normalScale.set(0.6, 0.6);
    const courtMesh = new THREE.Mesh(geos.court, this.courtMat); courtMesh.receiveShadow = true; freezeStaticMatrices(courtMesh);
    this.pierWorld.add(courtMesh); this.mirrorHidden.push(courtMesh);

    const pierDeck = textures.getDeck("pier");
    this.deckMats.pier = new THREE.MeshStandardMaterial({ map: pierDeck.map, normalMap: pierDeck.normal, roughness: 0.78 });
    this.deckMesh = new THREE.Mesh(buildPrim((b) => b.addBox(0, -0.22, 12.0, 13.0, 0.22, 18.0, WHITE, 2.4)), this.deckMats.pier);
    this.deckMesh.castShadow = this.deckMesh.receiveShadow = true; freezeStaticMatrices(this.deckMesh); this.pierWorld.add(this.deckMesh);

    this.trimMeshes = {
      pier: new THREE.Mesh(buildPierTrimGeo(13.0, -6.0, 30.0, [0.16, 0.30, 0.30], [0.42, 0.25, 0.14]), vcMat(0.74)),
      cove: new THREE.Mesh(buildPierTrimGeo(13.4, -6.2, 30.4, [0.76, 0.42, 0.26], [0.82, 0.72, 0.56]), vcMat(0.84)),
      terrace: new THREE.Mesh(buildPierTrimGeo(13.4, -6.2, 30.4, [0.94, 0.93, 0.88], [0.94, 0.93, 0.88]), vcMat(0.70)),
    };
    this.backdropGroups = { pier: new THREE.Group(), cove: new THREE.Group(), terrace: new THREE.Group() };
    for (const k of COASTAL_VENUES) {
      this.trimMeshes[k].castShadow = this.trimMeshes[k].receiveShadow = true;
      this.trimMeshes[k].visible = this.backdropGroups[k].visible = k === "pier";
      freezeStaticMatrices(this.trimMeshes[k]);
      this.pierWorld.add(this.trimMeshes[k], this.backdropGroups[k]);
    }

    const pierBackRail = new THREE.Mesh(buildPrim((b) => {
      for (let x = -12.6; x <= 12.7; x += 4.2) { b.addCyl(x, 0, 29.4, 0.11, 0.10, 0, 1.05, 10, [0.42, 0.25, 0.14]); b.addSphere(x, 1.08, 29.4, 0.12, 0.09, 0.12, 10, 8, [0.24, 0.14, 0.08]); }
      b.addBox(0, 0.84, 29.4, 12.6, 0.03, 0.03, [0.76, 0.66, 0.48]);
    }), vcMat(0.76));
    pierBackRail.castShadow = true; freezeStaticMatrices(pierBackRail); this.backdropGroups.pier.add(pierBackRail);

    const islands = new THREE.Mesh(geos.islands, vcMat(0.95)); freezeStaticMatrices(islands);
    this.pierWorld.add(islands); this.gtaoHidden.push(islands);
    if (assets.models.props.lighthouse) {
      const lh = cloneWithFreshMaterials(assets.models.props.lighthouse);
      lh.position.set(48, 7.6, 98); lh.traverse((o) => { o.castShadow = false; });
      this.collectEmissives(lh, "Mat_LampGlow", this.lampEmissives); freezeStaticMatrices(lh);
      this.pierWorld.add(lh); this.gtaoHidden.push(lh);
    }

    this.netGeo = geos.net; this.tapeGeo = geos.netTape;
    this.netBase = (this.netGeo.attributes.position.array as Float32Array).slice();
    this.tapeBase = (this.tapeGeo.attributes.position.array as Float32Array).slice();
    for (const [geo, mat] of [
      [this.netGeo, new THREE.MeshStandardMaterial({ map: textures.net, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.9 })],
      [this.tapeGeo, vcMat(0.8, { side: THREE.DoubleSide })],
    ] as Array<[THREE.BufferGeometry, THREE.Material]>) {
      const m = new THREE.Mesh(geo, mat); m.position.z = NET; m.castShadow = true; freezeStaticMatrices(m);
      this.root.add(m); this.mirrorHidden.push(m); this.gtaoHidden.push(m);
    }

    this.buildCourtsideProps();

    this.trainingBasket.position.set(3.2, 0, L - 0.6); this.trainingBasket.visible = false;
    this.root.add(this.trainingBasket); this.mirrorHidden.push(this.trainingBasket);
    this.trophyDisplay.position.set(0, 0, NET - 2.6); this.trophyDisplay.visible = false;
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.85, 24), new THREE.MeshStandardMaterial({ color: 0xf6f0e4, roughness: 0.35 }));
    plinth.position.y = 0.425; plinth.castShadow = plinth.receiveShadow = true;
    this.trophyDisplay.add(plinth); this.root.add(this.trophyDisplay); this.mirrorHidden.push(this.trophyDisplay);

    for (const bt of [{ x: -34, z: 54, s: 1.35, dir: 1, sp: 0.7 }, { x: 42, z: 72, s: 1.15, dir: -1, sp: 0.5 }]) {
      const obj = cloneWithFreshMaterials(assets.models.props.sailboat);
      obj.traverse((o) => { o.castShadow = false; }); obj.rotation.order = "YXZ"; obj.scale.setScalar(bt.s);
      this.pierWorld.add(obj); this.boats.push({ obj, ...bt }); this.gtaoHidden.push(obj);
    }

    const gullMat = new THREE.MeshStandardMaterial({ color: 0xf6f4ee, roughness: 0.8, side: THREE.DoubleSide });
    const gullBodyGeo = buildPrim((b) => { b.addSphere(0, 0, 0, 0.12, 0.08, 0.34, 10, 7, WHITE); b.addSphere(0, 0.04, 0.30, 0.07, 0.07, 0.08, 8, 6, WHITE); });
    this.gullBodyIm = new THREE.InstancedMesh(gullBodyGeo, gullMat, 6);
    this.gullWingIm = new THREE.InstancedMesh(geos.gullWing, gullMat, 12);
    for (const im of [this.gullBodyIm, this.gullWingIm]) { im.frustumCulled = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.pierWorld.add(im); this.gtaoHidden.push(im); }
  }

  private collectEmissives(root: THREE.Object3D, matName: string, out: THREE.MeshStandardMaterial[]): void {
    forEachMaterial(root, (m) => { if (baseMatName(m) === matName) out.push(m as THREE.MeshStandardMaterial); });
  }

  private ensureLazy(key: ModelKey, mount: (model: THREE.Group) => void): void {
    if (this.lazyMounted.has(key)) return;
    this.lazyMounted.add(key);
    void this.assets.ensureModel(key).then(mount).catch(() => this.lazyMounted.delete(key));
  }

  private buildCourtsideProps(): void {
    const a = this.assets.models.props;
    const chair = cloneWithFreshMaterials(a.umpire_chair); chair.position.set(-7.35, 0, NET); freezeStaticMatrices(chair);
    this.pierWorld.add(chair); this.mirrorHidden.push(chair);

    for (const [bx, bz, ry, side] of [[7.75, NET + 2.5, 0, 0], [-7.75, NET - 2.9, Math.PI, 1]] as Array<[number, number, number, 0 | 1]>) {
      const bu = cloneWithFreshMaterials(a.bench_umbrella); bu.position.set(bx, 0, bz); bu.rotation.y = ry; freezeStaticMatrices(bu);
      this.pierWorld.add(bu); this.umbrellas.push({ obj: bu, side }); this.mirrorHidden.push(bu);
    }

    const sb = cloneWithFreshMaterials(a.scoreboard_led); sb.position.set(7.4, 0, NET - 5.2); sb.rotation.y = Math.PI + 0.36; freezeStaticMatrices(sb);
    this.pierWorld.add(sb); this.mirrorHidden.push(sb);
    const scr = sb.getObjectByName("LED_Screen"); if (scr && (scr as THREE.Mesh).isMesh) this.ledScreenMesh = scr as THREE.Mesh;

    this.instancedPalms = createInstancedPropMeshes(a.palm_tree, this.palmSpots.map((s) => ({ x: s.x, y: 0, z: s.z, ry: s.ry })), { castShadow: true, receiveShadow: true, dynamic: true });
    this.pierWorld.add(...this.instancedPalms);

    const islandPalms = new THREE.InstancedMesh(buildIslandPalmGeometry(), vcMat(0.88, { side: THREE.DoubleSide }), ISLANDS.length * 3);
    const dummy = new THREE.Object3D();
    let idx = 0;
    ISLANDS.forEach((def, k) => {
      for (let i = 0; i < 3; i++) {
        const [ix, iy, iz] = islandPoint(def, ihash(i, k * 13 + 1) * TAU, 0.2 + 0.22 * ihash(i + 5, k)), sc = 1.45 + ihash(i, k + 40) * 0.7;
        dummy.position.set(ix, iy - 0.55 * sc, iz); dummy.scale.setScalar(sc);
        dummy.rotation.set((ihash(i, 3) - 0.5) * 0.18, ihash(i, k + 50) * TAU, (ihash(i, 4) - 0.5) * 0.18); dummy.updateMatrix();
        islandPalms.setMatrixAt(idx++, dummy.matrix);
      }
    });
    islandPalms.instanceMatrix.needsUpdate = true; freezeStaticMatrices(islandPalms);
    this.pierWorld.add(islandPalms); this.gtaoHidden.push(islandPalms);

    const mountInst = (tpl: THREE.Group, insts: Array<{ x: number; y: number; z: number; ry: number }>, matName: string, out: THREE.MeshStandardMaterial[]) => {
      for (const im of createInstancedPropMeshes(tpl, insts, { castShadow: true, receiveShadow: true })) {
        this.collectEmissives(im, matName, out); freezeStaticMatrices(im); this.pierWorld.add(im); this.gtaoHidden.push(im);
      }
    };
    mountInst(a.pier_lantern, LANTERN_XZ.map(([x, z]) => ({ x, y: 0, z, ry: x < 0 ? Math.PI : 0 })), "Mat_LanternGlow", this.lanternEmissives);
    mountInst(a.floodlight_tower, FLOODLIGHT_XZ.map(([x, z, ry]) => ({ x, y: 0, z, ry })), "Mat_FloodGlow", this.floodEmissives);
  }

  public setTrainingBasketVisible(visible: boolean): void {
    this.trainingBasket.visible = visible;
    if (visible) this.ensureLazy("ball_basket", (m) => { const b = cloneWithFreshMaterials(m); freezeStaticMatrices(b); this.trainingBasket.add(b); });
  }

  public setTrophyVisible(visible: boolean): void {
    this.trophyDisplay.visible = visible;
    if (visible) this.ensureLazy("lagoon_trophy", (m) => { const t = cloneWithFreshMaterials(m); t.position.y = 0.85; t.scale.setScalar(1.35); this.trophyDisplay.add(t); });
  }

  public setVenue(venueId: VenueId): void {
    this.activeVenue = venueId;
    const isCoastal = venueId === "pier" || venueId === "cove" || venueId === "terrace";
    this.pierWorld.visible = isCoastal;

    if (venueId === "cove") {
      this.ensureLazy("coral_cove_arch", (m) => {
        const a = cloneWithFreshMaterials(m); a.position.set(0, 0, 28.8); a.rotation.y = Math.PI;
        this.collectEmissives(a, "Mat_VenueLampGlow", this.venueLampEmissives); freezeStaticMatrices(a);
        this.backdropGroups.cove.add(a); if (this.lastPreset) this.applyPresetGlow(this.lastPreset);
      });
    } else if (venueId === "terrace") {
      this.ensureLazy("emerald_pavilion", (m) => {
        const p = cloneWithFreshMaterials(m); p.position.set(0, 0, 28.6); p.rotation.y = Math.PI;
        this.collectEmissives(p, "Mat_VenueLampGlow", this.venueLampEmissives); freezeStaticMatrices(p);
        this.backdropGroups.terrace.add(p); if (this.lastPreset) this.applyPresetGlow(this.lastPreset);
      });
    } else if (venueId === "classic" && !this.classicBuild) {
      this.classicBuild = buildClassicVenue(this.textures); this.root.add(this.classicBuild.group);
      this.gtaoHidden.push(...this.classicBuild.gtaoHidden); this.mirrorHidden.push(...this.classicBuild.mirrorHidden);
      if (this.lastPreset) this.classicBuild.applyPreset(this.lastPreset);
      if (this.lastBoardArgs) this.classicBuild.updateBoards(...this.lastBoardArgs);
    } else if (venueId === "city" && !this.cityBuild) {
      this.cityBuild = buildCityVenue(this.textures); this.root.add(this.cityBuild.group);
      this.gtaoHidden.push(...this.cityBuild.gtaoHidden); this.mirrorHidden.push(...this.cityBuild.mirrorHidden);
      if (this.lastPreset) this.cityBuild.applyPreset(this.lastPreset);
    }

    if (this.classicBuild) this.classicBuild.group.visible = venueId === "classic";
    if (this.cityBuild) this.cityBuild.group.visible = venueId === "city";

    if (isCoastal) {
      const tex = this.textures.getCourt(venueId);
      this.courtMat.map = tex.map; this.courtMat.roughnessMap = tex.rough; this.courtMat.normalMap = tex.normal;
      this.deckMesh.material = this.deckMats[venueId] ??= (() => {
        const dt = this.textures.getDeck(venueId);
        return new THREE.MeshStandardMaterial({ map: dt.map, normalMap: dt.normal, roughness: venueId === "cove" ? 0.86 : venueId === "terrace" ? 0.90 : 0.78 });
      })();
      for (const k of COASTAL_VENUES) this.trimMeshes[k].visible = this.backdropGroups[k].visible = k === venueId;
      const uCols = VENUES[venueId].umbrellaColors;
      for (const u of this.umbrellas) forEachMaterial(u.obj, (m) => { if (baseMatName(m) === "Mat_CanopyA") (m as THREE.MeshStandardMaterial).color.setRGB(...uCols[u.side]); });
    }
  }

  public updateClassicBoards(game: GameState, youLabel: string, oppLabel: string, speedMph: number, trainingScore?: number, trainingTime?: number): void {
    this.lastBoardArgs = [game, youLabel, oppLabel, speedMph, trainingScore, trainingTime];
    this.classicBuild?.updateBoards(game, youLabel, oppLabel, speedMph, trainingScore, trainingTime);
  }

  public applyPresetGlow(pr: SkyPreset): void {
    this.lastPreset = pr;
    const setEm = (list: THREE.MeshStandardMaterial[], r: number, g: number, b: number, inten: number) => {
      for (const m of list) { m.emissive.setRGB(r, g, b); m.emissiveIntensity = inten; }
    };
    setEm(this.lanternEmissives, 1.0, 0.72, 0.34, 0.4 + pr.lanternGlow);
    setEm(this.floodEmissives, 0.95, 0.97, 1.0, pr.floodGlow);
    setEm(this.lampEmissives, 1.0, 0.85, 0.48, 0.5 + pr.lanternGlow * 1.3);
    setEm(this.venueLampEmissives, 1.0, 0.76, 0.40, 0.22 + pr.lanternGlow * 0.36);
    this.classicBuild?.applyPreset(pr); this.cityBuild?.applyPreset(pr);
  }

  private deformNetGeo(geo: THREE.BufferGeometry, base: Float32Array, t: number, hit: boolean, nh: NetHitState): void {
    const p = geo.attributes.position.array as Float32Array;
    for (let i = 0; i < p.length; i += 3) {
      let x = base[i], z = base[i + 2]; const y = base[i + 1], k = 0.025 * (y < 0 ? 0 : y > 1.25 ? 1.25 : y);
      z += Math.sin(t * 2.2 + x * 1.1 + y * 4.0) * k * 0.45;
      x += Math.cos(t * 1.7 + y * 5.0) * k * 0.2;
      if (hit) {
        const d = Math.sqrt((x - nh.x) ** 2 + (y - nh.y) ** 2);
        z += Math.exp(-d * 1.35) * Math.sin(d * 9.0 - nh.elapsed * 26.0) * nh.amp * smoothstep(0, 0.18, y);
      }
      p[i] = x; p[i + 1] = y; p[i + 2] = z;
    }
    geo.attributes.position.needsUpdate = true;
  }

  public animate(t: number, netHit: NetHitState): void {
    const hit = netHit.amp > 0.001;
    if (hit || this.lastNetAnim < 0 || t - this.lastNetAnim >= 1 / 30) {
      this.lastNetAnim = t;
      this.deformNetGeo(this.netGeo, this.netBase, t, hit, netHit);
      this.deformNetGeo(this.tapeGeo, this.tapeBase, t, hit, netHit);
    }
    if (this.pierWorld.visible) {
      if (this.instancedPalms.length) {
        this.palmSpots.forEach((sp, i) => {
          const sw = Math.sin(t * 1.15 + i * 1.7) * 0.04;
          this._palmDummy.position.set(sp.x, 0, sp.z); this._palmDummy.rotation.set(sw, sp.ry, sw * 0.7); this._palmDummy.scale.setScalar(1); this._palmDummy.updateMatrix();
          for (const im of this.instancedPalms) {
            const rel = im.userData.localRelMatrix as THREE.Matrix4 | undefined;
            im.setMatrixAt(i, rel ? this._palmMat.multiplyMatrices(this._palmDummy.matrix, rel) : this._palmDummy.matrix);
          }
        });
        for (const im of this.instancedPalms) im.instanceMatrix.needsUpdate = true;
      }
      for (const bt of this.boats) {
        bt.obj.position.set(bt.x + Math.sin(t * 0.08 * bt.sp + bt.z) * 14 * bt.dir, -1.42 + Math.sin(t * 1.4 + bt.x) * 0.12, bt.z);
        bt.obj.rotation.set(0, bt.dir > 0 ? Math.PI * 0.42 : -Math.PI * 0.58, Math.sin(t * 1.1 + bt.z) * 0.07);
      }
      this.gulls.forEach((g, i) => {
        const a = t * g.sp + g.ph, flap = Math.sin(t * 11 + g.ph) * 0.55;
        this._gullDummy.position.set(Math.cos(a) * g.r, g.h + Math.sin(t * 0.9 + g.ph) * 0.7, g.cz + Math.sin(a) * g.r * 0.55);
        this._gullDummy.rotation.set(0, Math.atan2(-Math.sin(a) * g.r, Math.cos(a) * g.r * 0.55), 0); this._gullDummy.updateMatrix();
        this.gullBodyIm.setMatrixAt(i, this._gullDummy.matrix);
        for (const [k, ry] of [[0, 0], [1, Math.PI]]) {
          this._gullWingDummy.rotation.set(0, ry, flap); this._gullWingDummy.updateMatrix();
          this.gullWingIm.setMatrixAt(i * 2 + k, this._gullMat.multiplyMatrices(this._gullDummy.matrix, this._gullWingDummy.matrix));
        }
      });
      this.gullBodyIm.instanceMatrix.needsUpdate = this.gullWingIm.instanceMatrix.needsUpdate = true;
    } else if (this.activeVenue === "classic") this.classicBuild?.tickClock();
    if (this.trophyDisplay.visible) this.trophyDisplay.rotation.y = t * 0.85;
  }
}
