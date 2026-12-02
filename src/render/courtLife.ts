import * as THREE from "three";
import { BALLKID_AVATAR, clamp, lerp, NET, smoothstep, TAU, UMPIRE_AVATAR, VENUES } from "../core/constants";
import type { BallState, GameState, RGB, VenueId } from "../core/types";
import { pointLabel } from "../game/rules";
import type { AssetManager } from "./assets";
import { bakeSeatedUmpireBody, buildCharacterRig, type CharacterRig, poseBallKid, poseSeatedUmpire } from "./characterRig";
import { rgb, type SharedGeos } from "./geometry";
import { ihash } from "./textures";

type CrowdHairKind = "hairShort" | "hairLong" | "hairBun" | "sunHat";
interface CrowdSeat {
  x: number; y: number; z: number; yaw: number; seed: number; scale: number; lean: number;
  look: number; nod: number; hairKind: CrowdHairKind;
  shirt: RGB; skin: RGB; hair: RGB; hat: RGB; shorts: RGB; shoe: RGB;
}

const PAL = {
  shirt: [[0.96, 0.28, 0.16], [0.98, 0.74, 0.16], [0.16, 0.70, 0.62], [0.14, 0.34, 0.52], [0.95, 0.92, 0.84], [0.92, 0.44, 0.56]] as RGB[],
  skin: [[0.76, 0.50, 0.32], [0.55, 0.30, 0.16], [0.88, 0.64, 0.46], [0.36, 0.18, 0.09], [0.68, 0.42, 0.24]] as RGB[],
  hair: [[0.05, 0.04, 0.03], [0.22, 0.12, 0.05], [0.62, 0.46, 0.18], [0.08, 0.06, 0.06], [0.48, 0.20, 0.08]] as RGB[],
  hat: [[0.88, 0.76, 0.50], [0.95, 0.93, 0.88], [0.96, 0.42, 0.30], [0.20, 0.64, 0.62]] as RGB[],
  shorts: [[0.12, 0.18, 0.24], [0.86, 0.82, 0.74], [0.10, 0.10, 0.12], [0.20, 0.34, 0.44]] as RGB[],
  shoe: [[0.95, 0.94, 0.90], [0.18, 0.22, 0.28], [0.94, 0.40, 0.28], [0.22, 0.62, 0.60]] as RGB[],
};
const HAIR_KINDS: CrowdHairKind[] = ["hairShort", "hairShort", "hairLong", "hairLong", "hairBun", "sunHat"];

export class CourtLife {
  private crowdSeats: CrowdSeat[] = [];
  private crowdParts: Record<string, THREE.InstancedMesh> = {};
  private crowdHairGroups: Array<{ im: THREE.InstancedMesh; seats: number[] }> = [];
  private lastCrowdUpdate = -1;
  private _cm = { base: new THREE.Matrix4(), head: new THREE.Matrix4(), t: new THREE.Matrix4(), r: new THREE.Matrix4(), s: new THREE.Matrix4(), arm: new THREE.Matrix4(), tmp: new THREE.Matrix4() };
  private umpireRig: CharacterRig;
  private ballKids: Array<{ rig: CharacterRig; seed: number }> = [];
  private venueHidesUmpire = false;
  private povHidesUmpire = false;
  public mirrorHidden: THREE.Object3D[] = [];
  public gtaoHidden: THREE.Object3D[] = [];
  private ledCtx: CanvasRenderingContext2D;
  private ledTex: THREE.CanvasTexture;
  private lastLedKey = "";

  constructor(parent: THREE.Group, geos: SharedGeos, assets: AssetManager, aniso: number, ledScreenMesh: THREE.Mesh | null) {
    let idx = 0;
    const pick = <T,>(arr: T[], salt: number) => arr[Math.floor(ihash(idx, salt) * arr.length)];
    for (const side of [-1, 1]) {
      const xs = [10.35, 10.95, 11.55], ys = [0.50, 0.98, 1.46], yaw = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      for (let r = 0; r < 3; r++) for (let k = 0; k < 12; k++, idx++) {
        this.crowdSeats.push({
          x: side * xs[r], y: ys[r], z: 3.8 + k * 1.32 + (ihash(idx, 5) - 0.5) * 0.14, yaw,
          seed: ihash(idx, 13), scale: 0.93 + ihash(idx, 61) * 0.13, lean: (ihash(idx, 83) - 0.3) * 0.12, look: 0, nod: 0,
          hairKind: pick(HAIR_KINDS, 57), shirt: pick(PAL.shirt, 9), skin: pick(PAL.skin, 21),
          hair: pick(PAL.hair, 33), hat: pick(PAL.hat, 71), shorts: pick(PAL.shorts, 41), shoe: pick(PAL.shoe, 97),
        });
      }
    }

    const addInst = (geo: THREE.BufferGeometry, rough: number, count: number, colorAt: (i: number) => RGB, cast = false) => {
      const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: rough, vertexColors: !!geo.attributes.color }), count);
      for (let i = 0; i < count; i++) im.setColorAt(i, rgb(colorAt(i)));
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.castShadow = cast; im.receiveShadow = true; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.frustumCulled = false;
      parent.add(im); this.mirrorHidden.push(im); this.gtaoHidden.push(im);
      return im;
    };
    const partDefs: Array<[keyof SharedGeos["crowd"], "skin" | "shirt" | "shorts" | "shoe", number, boolean]> = [
      ["head", "skin", 0.6, true], ["shirt", "shirt", 0.85, true], ["shorts", "shorts", 0.85, false],
      ["legs", "skin", 0.6, false], ["shoes", "shoe", 0.75, false], ["armR", "skin", 0.6, false],
      ["armL", "skin", 0.6, false], ["sleeveR", "shirt", 0.85, false], ["sleeveL", "shirt", 0.85, false],
    ];
    for (const [k, ck, r, cast] of partDefs) {
      this.crowdParts[k] = addInst(geos.crowd[k], r, this.crowdSeats.length, (i) => this.crowdSeats[i][ck], cast);
    }
    this.crowdParts.shorts.instanceMatrix = this.crowdParts.legs.instanceMatrix = this.crowdParts.shoes.instanceMatrix = this.crowdParts.shirt.instanceMatrix;
    this.crowdParts.sleeveR.instanceMatrix = this.crowdParts.armR.instanceMatrix;
    this.crowdParts.sleeveL.instanceMatrix = this.crowdParts.armL.instanceMatrix;

    for (const hk of ["hairShort", "hairLong", "hairBun", "sunHat"] as CrowdHairKind[]) {
      const seats = this.crowdSeats.map((s, i) => (s.hairKind === hk ? i : -1)).filter((i) => i >= 0);
      if (seats.length) {
        this.crowdHairGroups.push({
          im: addInst(geos.crowd[hk], hk === "sunHat" ? 0.7 : 0.78, seats.length, (j) => (hk === "sunHat" ? this.crowdSeats[seats[j]].hat : this.crowdSeats[seats[j]].hair)),
          seats,
        });
      }
    }

    this.umpireRig = buildCharacterRig(UMPIRE_AVATAR, assets, aniso, false);
    this.umpireRig.root.position.set(-7.35, 0, NET); this.umpireRig.root.rotation.set(0, Math.PI * 0.5, 0);
    bakeSeatedUmpireBody(this.umpireRig); parent.add(this.umpireRig.root); this.mirrorHidden.push(this.umpireRig.root);

    ([[7.6, NET - 0.8, -Math.PI * 0.5], [-7.8, 22.8, Math.PI * 0.35]] as Array<[number, number, number]>).forEach(([bx, bz, yaw], i) => {
      const rig = buildCharacterRig(BALLKID_AVATAR, assets, aniso, false);
      rig.root.position.set(bx, 0, bz); rig.root.rotation.set(0, yaw, 0); rig.root.scale.setScalar(0.84);
      rig.root.traverse((o) => { o.castShadow = false; });
      parent.add(rig.root); this.ballKids.push({ rig, seed: i * 2.1 + 0.7 }); this.mirrorHidden.push(rig.root); this.gtaoHidden.push(rig.root);
    });

    const ledCanvas = document.createElement("canvas"); ledCanvas.width = 512; ledCanvas.height = 256;
    this.ledCtx = ledCanvas.getContext("2d")!;
    this.ledTex = new THREE.CanvasTexture(ledCanvas);
    this.ledTex.colorSpace = THREE.SRGBColorSpace; this.ledTex.anisotropy = aniso;
    if (ledScreenMesh) {
      ledScreenMesh.material = new THREE.MeshStandardMaterial({ map: this.ledTex, emissiveMap: this.ledTex, emissive: 0xffffff, emissiveIntensity: 0.95, roughness: 0.25, metalness: 0.1 });
    }
  }

  public updateLedScoreboard(game: GameState, youLabel: string, oppLabel: string, speedMph: number, trainingScore?: number, trainingTime?: number): void {
    const key = game.mode === "training" ? `tr|${trainingScore}|${Math.floor(trainingTime || 0)}|${Math.round(speedMph)}`
      : `${game.config.venue}|${youLabel}|${oppLabel}|${game.games.join()}|${game.pts.join()}|${game.tbPts.join()}|${game.tiebreak}|${game.server}|${Math.round(speedMph)}`;
    if (key === this.lastLedKey) return; this.lastLedKey = key;

    const g = this.ledCtx, W = 512, H = 256;
    g.fillStyle = "#071821"; g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(56,178,160,0.12)"; for (let y = 0; y < H; y += 6) g.fillRect(0, y, W, 1);
    g.fillStyle = "#0f3344"; g.fillRect(0, 0, W, 46);
    g.fillStyle = "#ffd23f"; g.font = "900 22px 'Trebuchet MS','Arial Black',sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
    g.fillText(`LAGOON OPEN · ${VENUES[game.config.venue].name.toUpperCase()}`, 18, 24);

    if (game.mode === "training") {
      g.fillStyle = "#5ce1e6"; g.font = "900 26px 'Trebuchet MS',sans-serif"; g.fillText("TRAINING CIRCUIT", 24, 92);
      g.fillStyle = "#ffd23f"; g.font = "900 72px 'Trebuchet MS',sans-serif"; g.fillText(String(trainingScore || 0), 24, 175);
      g.fillStyle = "#fff8ec"; g.textAlign = "right"; g.font = "900 44px 'Trebuchet MS',sans-serif"; g.fillText(`${(trainingTime || 0).toFixed(0)}s`, W - 26, 175);
    } else {
      ([[youLabel, 0, 108], [oppLabel, 1, 176]] as Array<[string, 0 | 1, number]>).forEach(([nm, i, y]) => {
        g.fillStyle = "rgba(255,248,236,0.06)"; g.fillRect(14, y - 26, W - 28, 52);
        if (game.server === i) { g.fillStyle = "#ffd23f"; g.beginPath(); g.arc(34, y, 8, 0, TAU); g.fill(); }
        g.fillStyle = "#fff8ec"; g.textAlign = "left"; g.font = "900 25px 'Trebuchet MS',sans-serif"; g.fillText(nm.toUpperCase().slice(0, 14), 52, y + 1);
        g.fillStyle = "#ffd23f"; g.textAlign = "center"; g.font = "900 38px 'Trebuchet MS',sans-serif"; g.fillText(String(game.games[i]), 360, y + 1);
        g.fillStyle = "rgba(92,225,230,0.18)"; g.fillRect(402, y - 22, 86, 44);
        g.fillStyle = "#5ce1e6"; g.font = "900 36px 'Trebuchet MS',sans-serif"; g.fillText(pointLabel(game.pts, i, game.tiebreak, game.tbPts), 445, y + 1);
      });
    }
    g.fillStyle = "#0a222e"; g.fillRect(0, 214, W, 42);
    g.fillStyle = "#9ad3d8"; g.textAlign = "left"; g.font = "800 18px 'Trebuchet MS',sans-serif";
    g.fillText(game.tiebreak ? "TIEBREAK" : game.config.discipline === "doubles" ? "DOUBLES 2v2" : "SINGLES", 18, 236);
    if (speedMph > 20) {
      g.fillStyle = speedMph >= 120 ? "#ff6b4a" : "#ffd23f"; g.textAlign = "right"; g.font = "900 24px 'Trebuchet MS',sans-serif";
      g.fillText(`${Math.round(speedMph)} MPH`, W - 18, 236);
    }
    this.ledTex.needsUpdate = true;
  }

  public setVenueMode(venueId: VenueId): void {
    this.venueHidesUmpire = venueId === "classic";
    this.umpireRig.root.visible = !this.venueHidesUmpire && !this.povHidesUmpire;
    for (const bk of this.ballKids) bk.rig.root.visible = !this.venueHidesUmpire;
  }

  public setUmpireVisible(visible: boolean): void {
    this.povHidesUmpire = !visible;
    this.umpireRig.root.visible = !this.venueHidesUmpire && !this.povHidesUmpire;
  }

  public update(t: number, cheer: number, hop: number, ball: BallState): void {
    const minStep = cheer > 0.05 || ball.live ? 1 / 60 : 1 / 30;
    if (this.lastCrowdUpdate < 0 || t - this.lastCrowdUpdate >= minStep) {
      const stepDt = this.lastCrowdUpdate < 0 ? 0.016 : clamp(t - this.lastCrowdUpdate, 0, 0.1);
      this.lastCrowdUpdate = t;
      const armK = smoothstep(0.2, 0.85, cheer), { shirt: bodyIm, head: headIm, armR: armRIm, armL: armLIm } = this.crowdParts;
      const { base, head: headM, t: tr, r: rot, s: scl, arm, tmp } = this._cm;
      const fx = ball.visible ? ball.x : 0, fy = ball.visible ? ball.y : 0.6, fz = ball.visible ? ball.z : NET;

      for (let i = 0; i < this.crowdSeats.length; i++) {
        const s = this.crowdSeats[i], sw = Math.sin(t * 2.1 + s.seed * TAU);
        const hp = cheer > 0.01 ? Math.max(0, Math.sin(hop + s.seed * 2.2)) * cheer * 0.18 : 0;
        base.makeRotationY(s.yaw).setPosition(s.x, s.y + hp, s.z).multiply(rot.makeRotationZ(sw * 0.03)).multiply(scl.makeScale(s.scale, s.scale, s.scale));
        bodyIm.setMatrixAt(i, base);

        const dx = fx - s.x, dz = fz - s.z;
        let look = Math.atan2(dx, dz) - s.yaw;
        if (look > Math.PI) look -= TAU; else if (look < -Math.PI) look += TAU;
        const k = Math.min(1, stepDt * (3.2 + s.seed * 4.0));
        s.look += (clamp(look, -1.1, 1.1) - s.look) * k;
        s.nod += (clamp(-Math.atan2(fy - s.y - 0.7, Math.sqrt(dx * dx + dz * dz)) * 0.6, -0.35, 0.25) + s.lean - s.nod) * k;
        headM.multiplyMatrices(base, tr.makeTranslation(0, 0.56, 0)).multiply(rot.makeRotationY(s.look)).multiply(rot.makeRotationX(s.nod)).multiply(tr.makeTranslation(0, -0.56, 0));
        headIm.setMatrixAt(i, headM);

        const ang = lerp(0.12, 2.25, armK) + sw * (0.08 + 0.18 * cheer);
        armRIm.setMatrixAt(i, tmp.multiplyMatrices(base, arm.makeRotationZ(ang).setPosition(0.16, 0.52, 0)));
        armLIm.setMatrixAt(i, tmp.multiplyMatrices(base, arm.makeRotationZ(-ang).setPosition(-0.16, 0.52, 0)));
      }
      for (const grp of this.crowdHairGroups) {
        for (let j = 0; j < grp.seats.length; j++) { headIm.getMatrixAt(grp.seats[j], headM); grp.im.setMatrixAt(j, headM); }
        grp.im.instanceMatrix.needsUpdate = true;
      }
      bodyIm.instanceMatrix.needsUpdate = headIm.instanceMatrix.needsUpdate = armRIm.instanceMatrix.needsUpdate = armLIm.instanceMatrix.needsUpdate = true;
    }
    if (this.umpireRig.root.visible) poseSeatedUmpire(this.umpireRig, ball, cheer, t);
    for (const bk of this.ballKids) if (bk.rig.root.visible) poseBallKid(bk.rig, ball, ball.live, t, bk.seed);
  }
}
