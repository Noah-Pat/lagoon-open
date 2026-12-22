import * as THREE from "three";
import { BALLKID_AVATAR, NET, TAU, UMPIRE_AVATAR, VENUES } from "../core/constants";
import type { BallState, GameState } from "../core/types";
import { pointLabel } from "../game/rules";
import type { AssetManager } from "./assets";
import { bakeSeatedUmpireBody, buildCharacterRig, type CharacterRig, poseBallKid, poseSeatedUmpire } from "./characterRig";
import { animateCrowd, buildFans, type FanLod, type Seat } from "./crowd";
import { ihash } from "./textures";

export class CourtLife {
  private fans: Partial<Record<FanLod, THREE.InstancedMesh[]>> = {};
  private seats: Seat[] = [];
  private umpireRig: CharacterRig;
  private ballKids: Array<{ rig: CharacterRig; seed: number }> = [];
  public mirrorHidden: THREE.Object3D[] = [];
  private ledCtx: CanvasRenderingContext2D;
  private ledTex: THREE.CanvasTexture;
  private lastLedKey = "";

  constructor(private parent: THREE.Group, private assets: AssetManager, aniso: number, ledScreenMesh: THREE.Mesh | null) {
    let n = 0;
    for (const side of [-1, 1]) for (let r = 0; r < 3; r++) for (let k = 0; k < 23; k++, n++) {
      const z = 3.72 + k * 0.68 + (ihash(n, 5) - 0.5) * 0.12;
      if (ihash(n, 19) < 0.13 || Math.abs(z - NET + 0.7) < 0.75) continue; // empty seats and the aisle
      this.seats.push({ x: side * (10.33 + r * 0.6), y: 0.5 + r * 0.48, z, yaw: side * -Math.PI * 0.5 });
    }
    this.setCrowdLod("Hi");

    this.umpireRig = buildCharacterRig(UMPIRE_AVATAR, assets, aniso, false);
    this.umpireRig.root.position.set(-7.35, 0, NET); this.umpireRig.root.rotation.set(0, Math.PI * 0.5, 0);
    bakeSeatedUmpireBody(this.umpireRig); parent.add(this.umpireRig.root); this.mirrorHidden.push(this.umpireRig.root);

    ([[7.6, NET - 0.8, -Math.PI * 0.5], [-7.8, 22.8, Math.PI * 0.35]] as Array<[number, number, number]>).forEach(([bx, bz, yaw], i) => {
      const rig = buildCharacterRig(BALLKID_AVATAR, assets, aniso, false);
      rig.root.position.set(bx, 0, bz); rig.root.rotation.set(0, yaw, 0); rig.root.scale.setScalar(0.84);
      rig.root.traverse((o) => { o.castShadow = false; });
      parent.add(rig.root); this.ballKids.push({ rig, seed: i * 2.1 + 0.7 }); this.mirrorHidden.push(rig.root);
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

  /** Full figures on the richer tiers, light ones on Fast. */
  public setCrowdLod(lod: FanLod): void {
    if (!this.fans[lod]) {
      this.fans[lod] = [-1, 1].flatMap((side) => buildFans(this.assets, this.seats.filter((s) => s.x * side > 0), lod, side > 0 ? 500 : 0, { shadows: true }));
      this.parent.add(...this.fans[lod]!); this.mirrorHidden.push(...this.fans[lod]!);
    }
    for (const k of Object.keys(this.fans) as FanLod[]) for (const im of this.fans[k]!) im.visible = k === lod;
  }

  public setUmpireVisible(visible: boolean): void {
    this.umpireRig.root.visible = visible;
  }

  public update(t: number, cheer: number, hop: number, ball: BallState): void {
    animateCrowd(t, cheer, hop, ball);
    if (this.umpireRig.root.visible) poseSeatedUmpire(this.umpireRig, ball, cheer, t);
    for (const bk of this.ballKids) poseBallKid(bk.rig, ball, ball.live, t, bk.seed);
  }
}
