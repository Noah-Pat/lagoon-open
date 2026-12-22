import * as THREE from "three";
import { clamp, lerp, smoothstep, TAU } from "../core/constants";
import type { AvatarConfig, BallState, PlayerState, RGB } from "../core/types";
import { AssetManager, cloneWithFreshMaterials } from "./assets";
import { baseMatName, forEachMaterial, mergeUntexturedSubtree } from "./meshOptimize";
import { mkNumberTex } from "./textures";

export interface CharacterRig {
  root: THREE.Group; pelvis: THREE.Object3D; chest: THREE.Object3D; head: THREE.Object3D;
  uArmL: THREE.Object3D; lArmL: THREE.Object3D; uArmR: THREE.Object3D; lArmR: THREE.Object3D;
  racketSocketR: THREE.Object3D; racketSocketL: THREE.Object3D;
  uLegL: THREE.Object3D; lLegL: THREE.Object3D; uLegR: THREE.Object3D; lLegR: THREE.Object3D;
  tailL: THREE.Object3D; tailR: THREE.Object3D; racketMount: THREE.Group; gripHand: THREE.Object3D | null; handedness: "right" | "left";
}

const numTexCache = new Map<string, THREE.CanvasTexture>();
const _tipV = new THREE.Vector3();

export function buildCharacterRig(av: AvatarConfig, assets: AssetManager, aniso: number, withRacket = true): CharacterRig {
  const root = new THREE.Group(); root.rotation.order = "YXZ";
  const cloned = cloneWithFreshMaterials(assets.models.player); root.add(cloned);
  const req = (name: string) => { const n = cloned.getObjectByName(name); if (!n) throw new Error(`[CharacterRig] Missing bone "${name}"`); return n; };

  const pelvis = req("Pelvis"), chest = req("Chest"), head = req("Head");
  const uArmL = req("UpperArm_L"), lArmL = req("Forearm_L"), uArmR = req("UpperArm_R"), lArmR = req("Forearm_R");
  const uLegL = req("Thigh_L"), lLegL = req("Shin_L"), uLegR = req("Thigh_R"), lLegR = req("Shin_R");
  const tailL = cloned.getObjectByName("HeadbandTail_L") || new THREE.Group(), tailR = cloned.getObjectByName("HeadbandTail_R") || new THREE.Group();
  const racketSocketR = cloned.getObjectByName("RacketSocket_R") || lArmR, racketSocketL = cloned.getObjectByName("RacketSocket_L") || lArmL;
  const gripHand = withRacket ? cloned.getObjectByName(av.handedness === "left" ? "Hand_L" : "Hand_R") ?? null : null;
  const bones = [pelvis, chest, head, uArmL, lArmL, uArmR, lArmR, uLegL, lLegL, uLegR, lLegR, tailL, tailR, ...(gripHand ? [gripHand] : [])];
  for (const b of [...bones, racketSocketR, racketSocketL]) b.rotation.order = "YXZ";

  for (const acc of [av.hair, av.hat !== "none" ? av.hat : ""]) {
    const m = acc ? assets.models.accessories.get(acc) : undefined;
    if (m) { const c = cloneWithFreshMaterials(m); c.position.set(0, 0, 0); c.rotation.set(0, 0, 0); head.add(c); }
  }

  const colMap: Record<string, RGB> = {
    Mat_Skin: av.skin, Mat_Shirt: av.shirt, Mat_Stripe: av.stripe, Mat_Shorts: av.shorts, Mat_Shoe: av.shoe,
    Mat_Sole: av.shoe[0] > 0.8 && av.shoe[1] > 0.8 ? [0.75, 0.42, 0.22] : [0.95, 0.94, 0.90],
    Mat_Sock: [0.95, 0.95, 0.93], Mat_Band: av.band, Mat_Hair: av.hairColor, Mat_Accent: av.accent,
  };
  forEachMaterial(root, (mat) => { const c = colMap[baseMatName(mat)]; if (c && "color" in mat) (mat as THREE.MeshStandardMaterial).color?.setRGB(c[0], c[1], c[2]); });

  const anchor = cloned.getObjectByName("BackNumberAnchor");
  const stopAtNodes = new Set<THREE.Object3D>([...bones, racketSocketR, racketSocketL, ...(anchor ? [anchor] : [])]);
  const preserveNodes = new Set(["BackNumberAnchor"]);
  for (const b of bones) mergeUntexturedSubtree(b, { stopAtNodes, preserveNodes, label: b.name || "Bone" });

  if (av.num > 0 && anchor) {
    const nKey = `${av.num}|${av.stripe.join(",")}`;
    const nTex = numTexCache.get(nKey) ?? (() => { const t = mkNumberTex(av.num, av.stripe, aniso); numTexCache.set(nKey, t); return t; })();
    const nm = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.15), new THREE.MeshStandardMaterial({ map: nTex, transparent: true, alphaTest: 0.1, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }));
    nm.position.set(0, 0, -0.008); nm.rotation.set(0, Math.PI, 0); anchor.add(nm);
  }

  const racketMount = new THREE.Group(); racketMount.rotation.order = "YXZ"; racketMount.position.y = -0.055; // close the fist above the butt cap
  if (withRacket) {
    const rModel = assets.models.rackets[av.racket] || assets.models.rackets.coral;
    racketMount.userData.racketId = av.racket;
    racketMount.add(cloneWithFreshMaterials(rModel));
    if (!assets.models.rackets[av.racket]) {
      const target = av.racket;
      void assets.ensureModel(`racket_${target}`).then((loaded) => {
        if (racketMount.userData.racketId === target) { racketMount.clear(); racketMount.add(cloneWithFreshMaterials(loaded)); }
      });
    }
    (av.handedness === "left" ? racketSocketL : racketSocketR).add(racketMount);
  }

  return { root, pelvis, chest, head, uArmL, lArmL, uArmR, lArmR, racketSocketR, racketSocketL, uLegL, lLegL, uLegR, lLegR, tailL, tailR, racketMount, gripHand, handedness: av.handedness };
}

export function poseCharacterRig(C: CharacterRig, p: PlayerState, ball: BallState, now: number, dt: number, isNear: boolean, recordTrail = false): void {
  const spd = Math.sqrt(p.vx * p.vx + p.vz * p.vz), runAmp = clamp(spd / 5.2, 0, 1);
  p.run += dt * (2.5 + 8.5 * runAmp);
  p.splitT = Math.max(0, p.splitT - dt); p.swingT = Math.max(0, p.swingT - dt); p.tossArm = Math.max(0, p.tossArm - dt * 1.4);
  p.lungeT = Math.max(0, p.lungeT - dt); p.diveT = Math.max(0, p.diveT - dt); p.telegraphT = Math.max(0, p.telegraphT - dt); p.emoteT = Math.max(0, p.emoteT - dt);

  const s = Math.sin(p.run), split = p.splitT > 0 ? Math.sin((1 - p.splitT / 0.24) * Math.PI) : 0, hs = C.handedness === "left" ? -1 : 1;
  let rootY = 0.88 - 0.05 * (1 - runAmp) + Math.abs(s) * 0.03 * runAmp + split * 0.09;
  let pelvRx = 0.08, pelvRy = 0, pelvRz = 0;
  let spineRx = 0.14 + clamp((isNear ? p.vz : -p.vz) * 0.04, -0.1, 0.24), spineRy = 0, spineRz = clamp((isNear ? -p.vx : p.vx) * 0.04, -0.18, 0.18);
  let offRx = -0.32 - s * 0.45 * runAmp, offRz = -0.45 - split * 0.15, offFRx = -0.82;
  let domRx = -0.38 + s * 0.40 * runAmp, domRy = -0.20, domRz = 0.58 + split * 0.15, domFRx = -0.95, rackRx = -1.15, rackRz = 0;
  let uLegLRx = -0.36 + s * 0.62 * runAmp, uLegLRz = -0.08 - split * 0.12, lLegLRx = 0.52 + Math.max(0, -s) * 0.65 * runAmp - split * 0.22;
  let uLegRRx = -0.36 - s * 0.62 * runAmp, uLegRRz = 0.08 + split * 0.12, lLegRRx = 0.52 + Math.max(0, s) * 0.65 * runAmp - split * 0.22;

  if (p.tossArm > 0) {
    const k = smoothstep(0, 1, p.tossArm);
    offRz = lerp(offRz, -2.55, k); offRx = lerp(offRx, 0.18, k); offFRx = lerp(offFRx, -0.15, k);
    domRx = lerp(domRx, 0.35, k); domRz = lerp(domRz, 1.85, k); domFRx = lerp(domFRx, -1.35, k); rackRx = lerp(rackRx, -1.35, k); rackRz = lerp(0, -1.40, k);
    spineRy = lerp(spineRy, -0.32 * hs, k); pelvRy = lerp(pelvRy, -0.20 * hs, k);
  }
  if (p.telegraphT > 0 && p.swingT <= 0) {
    const tk = smoothstep(0, 0.22, p.telegraphT), shot = p.telegraphShot || "drive";
    if (shot === "lob") { spineRx = lerp(spineRx, 0.36, tk); domRx = lerp(domRx, 0.48, tk); domRz = lerp(domRz, 0.82, tk); rackRx = lerp(rackRx, -0.52, tk); }
    else if (shot === "slice" || shot === "drop") { spineRy = lerp(spineRy, -0.28 * hs, tk); domRx = lerp(domRx, -0.95, tk); domRz = lerp(domRz, 0.92, tk); rackRx = lerp(rackRx, -1.65, tk); }
    else { spineRy = lerp(spineRy, -0.45 * hs, tk); domRx = lerp(domRx, 0.32, tk); domRy = lerp(domRy, -0.58, tk); domRz = lerp(domRz, 1.15, tk); rackRz = lerp(rackRz, -1.1, tk); }
  }
  if (p.swingT > 0) {
    const rawU = 1 - p.swingT / (p.swingDur || 0.36);
    const u = rawU < 0.45 ? (rawU / 0.45) ** 2 * 0.48 : 0.48 + ((rawU - 0.45) / 0.55) * 0.52;
    const k1 = smoothstep(0, 0.48, u), k2 = smoothstep(0.48, 1.0, u), st = p.swingType || "fh";
    const s3 = (a: number, b: number, c: number) => lerp(lerp(a, b, k1), c, k2);
    if (st === "fh") {
      spineRy = s3(-0.42, 0.12, 0.52) * hs; pelvRy = spineRy * 0.65;
      domRx = s3(0.28, -0.65, -1.02); domRy = s3(-0.62, -0.16, 0.38); domRz = s3(1.22, 0.92, 0.48); domFRx = s3(-0.95, -0.42, -1.25); rackRx = s3(-1.10, -1.20, -1.45); rackRz = s3(-1.35, -1.20, 0.75);
    } else if (st === "bh") {
      spineRy = s3(0.42, -0.08, -0.50) * hs; pelvRy = spineRy * 0.65;
      domRx = s3(-0.18, -0.55, -0.88); domRy = s3(0.45, -0.35, -0.55); domRz = s3(-0.35, 0.25, 0.78); domFRx = s3(-1.18, -0.32, -0.28); rackRx = s3(-1.05, -1.15, -1.45); rackRz = s3(1.35, 1.15, -0.70);
    } else if (st === "slice" || st === "drop") {
      const sf = st === "drop" ? 0.62 : 1.0;
      spineRx = lerp(0.08, 0.38 * sf, u); domRx = s3(-1.05 * sf, 0.18, 0.58 * sf); domRz = s3(0.90, 0.55, 0.28);
      domFRx = lerp(-0.72, -1.10, u); rackRx = s3(-1.70, -0.78, 0.08 * sf); rackRz = lerp(-0.38, 0.48 * sf, u);
    } else if (st === "lob") {
      spineRx = s3(0.36, 0.14, -0.10); domRx = s3(0.42, -0.82, -1.45); domRz = s3(0.85, 0.55, 0.35); domFRx = lerp(-1.15, -0.25, u); rackRx = s3(-0.45, -1.25, -1.85);
    } else if (st === "smash" || st === "serve") {
      rootY += Math.sin(clamp(rawU / 0.72, 0, 1) * Math.PI) * (st === "smash" ? 0.24 : 0.13);
      spineRx = s3(0.32, -0.14, 0.22); spineRy = s3(-0.42, 0.22, 0.52) * hs;
      domRx = s3(0.30, -2.55, -0.75); domRz = s3(2.05, 0.30, -0.10); domFRx = s3(-1.30, -0.10, -0.40); rackRx = s3(-1.35, -0.30, -0.25); rackRz = s3(-1.35, 0, 0.45);
    }
  }
  if (p.lungeT > 0) { const lk = Math.min(1, p.lungeT * 4); spineRx = lerp(spineRx, 0.40, lk); spineRz = lerp(spineRz, -0.32 * (p.lungeDir || 1), lk); rootY -= 0.12 * lk; }
  if (p.diveT > 0) {
    const dk = Math.sin(clamp(p.diveT / 0.62, 0, 1) * Math.PI), dir = p.diveDir || 1;
    rootY = lerp(rootY, 0.34, dk); pelvRz = lerp(pelvRz, -1.08 * dir, dk); pelvRx = lerp(pelvRx, 0.32, dk); spineRz = lerp(spineRz, -0.25 * dir, dk);
    domRz = lerp(domRz, 2.55, dk); domRx = lerp(domRx, -0.55, dk); domFRx = lerp(domFRx, -0.15, dk);
    uLegLRx = lerp(uLegLRx, 0.45, dk); uLegRRx = lerp(uLegRRx, 0.55, dk); lLegLRx = lerp(lLegLRx, 0.18, dk); lLegRRx = lerp(lLegRRx, 0.25, dk);
  }
  if (p.emoteT > 0) {
    if (p.emote === "win") {
      const eu = 1 - p.emoteT / 1.4; rootY += Math.abs(Math.sin(eu * Math.PI * 2)) * 0.24;
      offRz = -2.55; domRz = 2.55; domRx = -0.2 + Math.sin(eu * TAU * 3) * 0.25; offFRx = domFRx = -0.35;
    } else { spineRx = 0.48; offRz = -0.22; domRz = 0.22; offFRx = domFRx = -0.4; }
  }

  let headRy = 0, headRx = -0.10;
  if (ball.visible) {
    const lx = isNear ? ball.x - p.x : p.x - ball.x, lz = isNear ? ball.z - p.z : p.z - ball.z;
    headRy = clamp(Math.atan2(lx, Math.max(1.0, lz)) * 0.55, -0.65, 0.65);
    headRx = clamp(-Math.atan2(ball.y - 1.55, Math.sqrt(lx * lx + lz * lz) + 0.5) * 0.6, -0.55, 0.35);
  }
  p.tailAng = lerp(p.tailAng || 0, clamp(-spd * 0.18 + Math.sin(now * 3.4 + p.slot * 2) * 0.12, -0.85, 0.35), clamp(dt * 9, 0, 1));

  C.root.position.set(p.x, 0, p.z); C.root.rotation.set(0, isNear ? 0 : Math.PI, 0);
  C.pelvis.position.set(0, rootY, 0); C.pelvis.rotation.set(pelvRx, pelvRy, pelvRz);
  C.chest.rotation.set(spineRx, spineRy, spineRz); C.head.rotation.set(headRx, headRy, 0);
  const right = C.handedness === "right";
  C.uArmL.rotation.set(right ? offRx : domRx, right ? -0.14 : domRy, right ? -offRz : domRz);
  C.lArmL.rotation.set(right ? offFRx : domFRx, 0, 0);
  C.uArmR.rotation.set(right ? domRx : offRx, right ? -domRy : 0.14, right ? -domRz : offRz);
  C.lArmR.rotation.set(right ? domFRx : offFRx, 0, 0);
  // The racket model points along +Y while the forearm hangs along -Y, so half a turn lines the two up. The wrist takes part of the angle.
  C.racketSocketR.rotation.set(right ? Math.PI + rackRx : 0, 0, right ? -rackRz : 0);
  C.racketSocketL.rotation.set(right ? 0 : Math.PI + rackRx, 0, right ? 0 : rackRz);
  if (C.gripHand) C.gripHand.rotation.set(rackRx * 0.45, 0, 0);
  C.uLegL.rotation.set(uLegLRx, 0, -uLegLRz); C.lLegL.rotation.set(lLegLRx, 0, 0);
  C.uLegR.rotation.set(uLegRRx, 0, -uLegRRz); C.lLegR.rotation.set(lLegRRx, 0, 0);
  C.tailL.rotation.set(0.35 + p.tailAng, -0.25, -0.2); C.tailR.rotation.set(0.35 + p.tailAng * 0.85, 0.25, 0.2);

  if (recordTrail) {
    if (p.swingT > 0.04) {
      C.root.updateMatrixWorld(true);
      const sock = right ? C.racketSocketR : C.racketSocketL;
      _tipV.set(0, 0.68, 0).applyMatrix4(sock.matrixWorld);
      const tx = _tipV.x, ty = _tipV.y, tz = _tipV.z;
      _tipV.set(0, 0.44, 0).applyMatrix4(sock.matrixWorld);
      p.swingTrail.push([tx, ty, tz, _tipV.x, _tipV.y, _tipV.z]);
      if (p.swingTrail.length > 15) p.swingTrail.shift();
    } else if (p.swingTrail.length) p.swingTrail.shift();
  }
}

export function bakeSeatedUmpireBody(C: CharacterRig): void {
  C.pelvis.position.set(0, 1.84, 0); C.pelvis.rotation.set(-0.08, 0, 0); C.chest.rotation.set(0.06, 0, 0);
  C.uLegL.rotation.set(-1.42, 0, -0.06); C.lLegL.rotation.set(1.48, 0, 0); C.uLegR.rotation.set(-1.42, 0, 0.06); C.lLegR.rotation.set(1.48, 0, 0);
  C.uArmL.rotation.set(-0.65, 0, 0.25); C.lArmL.rotation.set(-0.75, 0, 0);
  mergeUntexturedSubtree(C.pelvis, { stopAtNodes: new Set<THREE.Object3D>([C.head, C.uArmR]), label: "UmpireSeatedBody" });
}

export function poseSeatedUmpire(C: CharacterRig, ball: BallState, cheer: number, now: number): void {
  const g = smoothstep(0.3, 0.9, cheer);
  C.uArmR.rotation.set(lerp(-0.65, -1.35, g), 0, lerp(-0.25, -0.65, g)); C.lArmR.rotation.set(lerp(-0.75, -0.30, g), 0, 0);
  let ry = Math.sin(now * 0.7) * 0.12, rx = 0.08;
  if (ball.visible) {
    const dx = ball.x - C.root.position.x, dz = ball.z - C.root.position.z;
    ry = clamp(Math.atan2(-dz, Math.max(2.0, dx)) * 0.85, -0.85, 0.85);
    rx = clamp(-Math.atan2(ball.y - 2.35, Math.sqrt(dx * dx + dz * dz) + 1.0) * 0.6, -0.45, 0.45);
  }
  C.head.rotation.set(rx, ry, 0);
}

export function poseBallKid(C: CharacterRig, ball: BallState, live: boolean, now: number, seed: number): void {
  const c = live ? 1.0 : 0.25;
  C.pelvis.position.set(0, lerp(0.84, 0.62, c), 0); C.pelvis.rotation.set(lerp(0.08, 0.35, c), 0, 0);
  C.chest.rotation.set(lerp(0.10, 0.38, c), 0, Math.sin(now * 1.8 + seed) * 0.03);
  C.uLegL.rotation.set(lerp(-0.22, -0.92, c), 0, -0.10); C.lLegL.rotation.set(lerp(0.32, 1.42, c), 0, 0);
  C.uLegR.rotation.set(lerp(-0.22, -0.92, c), 0, 0.10); C.lLegR.rotation.set(lerp(0.32, 1.42, c), 0, 0);
  C.uArmL.rotation.set(-0.55, 0, 0.32); C.lArmL.rotation.set(-0.65, 0, 0);
  C.uArmR.rotation.set(-0.55, 0, -0.32); C.lArmR.rotation.set(-0.65, 0, 0);
  let ry = 0;
  if (ball.visible) {
    const dx = ball.x - C.root.position.x, dz = ball.z - C.root.position.z, fx = Math.sin(C.root.rotation.y), fz = Math.cos(C.root.rotation.y);
    ry = clamp(Math.atan2(dx * fz - dz * fx, Math.max(2.0, dx * fx + dz * fz)) * 0.65, -0.75, 0.75);
  }
  C.head.rotation.set(-0.08, ry, 0);
}
