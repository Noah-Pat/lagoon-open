import { clamp, lerp } from "../core/constants";
import type { BallState, HawkEyeState, PlayerState, ReplayFrame, ReplayPlayerSnap } from "../core/types";

const MAX_FRAMES = 480; // ~4s at 120Hz or ~8s at 60Hz
const REPLAY_CLIP_SIM_SEC = 2.4;
const REPLAY_SPEED = 0.52; // Smooth 52% broadcast slow-motion at full monitor FPS (60/120/144Hz)

function mkEmptyPlayerSnap(): ReplayPlayerSnap {
  return {
    slot: 0,
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    swingT: 0,
    swingDur: 0,
    swingType: "fh",
    diveT: 0,
    diveDir: 0,
    lungeT: 0,
    lungeDir: 0,
    tossArm: 0,
    emoteT: 0,
    emote: "win",
  };
}

function mkEmptyFrame(): ReplayFrame {
  return {
    t: 0,
    bx: 0,
    by: 0,
    bz: 0,
    bvis: false,
    brocket: false,
    bcrit: false,
    btag: "drive",
    brotX: 0,
    brotY: 0,
    brotZ: 0,
    players: [],
  };
}

function copyPlayerSnap(dst: ReplayPlayerSnap, src: PlayerState | ReplayPlayerSnap): void {
  dst.slot = src.slot;
  dst.x = src.x;
  dst.z = src.z;
  dst.vx = src.vx;
  dst.vz = src.vz;
  dst.swingT = src.swingT;
  dst.swingDur = src.swingDur;
  dst.swingType = src.swingType;
  dst.diveT = src.diveT;
  dst.diveDir = src.diveDir;
  dst.lungeT = src.lungeT;
  dst.lungeDir = src.lungeDir;
  dst.tossArm = src.tossArm;
  dst.emoteT = src.emoteT;
  dst.emote = src.emote;
}

function lerpPlayer(a: ReplayPlayerSnap, b: ReplayPlayerSnap, u: number): ReplayPlayerSnap {
  const sameSwing = a.swingType === b.swingType && b.swingT >= a.swingT;
  const sameDive = a.diveDir === b.diveDir && b.diveT >= a.diveT;
  const sameLunge = a.lungeDir === b.lungeDir && b.lungeT >= a.lungeT;
  const sameEmote = a.emote === b.emote && b.emoteT >= a.emoteT;
  return {
    slot: a.slot,
    x: a.x + (b.x - a.x) * u,
    z: a.z + (b.z - a.z) * u,
    vx: a.vx + (b.vx - a.vx) * u,
    vz: a.vz + (b.vz - a.vz) * u,
    swingT: sameSwing ? a.swingT + (b.swingT - a.swingT) * u : a.swingT,
    swingDur: sameSwing ? a.swingDur + (b.swingDur - a.swingDur) * u : a.swingDur,
    swingType: a.swingType,
    diveT: sameDive ? a.diveT + (b.diveT - a.diveT) * u : a.diveT,
    diveDir: a.diveDir,
    lungeT: sameLunge ? a.lungeT + (b.lungeT - a.lungeT) * u : a.lungeT,
    lungeDir: a.lungeDir,
    tossArm: a.tossArm + (b.tossArm - a.tossArm) * u,
    emoteT: sameEmote ? a.emoteT + (b.emoteT - a.emoteT) * u : a.emoteT,
    emote: a.emote,
  };
}

export class ReplaySystem {
  // Zero-GC O(1) circular ring buffer: slots are allocated lazily up to MAX_FRAMES and recycled in place
  private ring: ReplayFrame[] = [];
  private head = 0;
  private count = 0;
  private simTime = 0;

  public active = false;
  public label = "INSTANT REPLAY";
  public playbackFrames: ReplayFrame[] = [];
  public playIdx = 0;
  public playTimer = 0;
  private playSimTime = 0;

  public hawkeye: HawkEyeState = {
    active: false,
    timer: 0,
    duration: 2.3,
    x: 0,
    z: 0,
    isIn: true,
    distCm: 0,
    lineLabel: "Baseline",
  };

  public clearBuffer(): void {
    this.head = 0;
    this.count = 0;
    this.simTime = 0;
  }

  public record(dt: number, ball: BallState, players: PlayerState[]): void {
    if (this.active || dt <= 0) return;
    // Advance monotonic simulation clock so live slow-mo never creates double-slow-mo stutter!
    this.simTime += dt;

    let writeIdx: number;
    if (this.count < MAX_FRAMES) {
      writeIdx = (this.head + this.count) % MAX_FRAMES;
      this.count++;
    } else {
      writeIdx = this.head;
      this.head = (this.head + 1) % MAX_FRAMES;
    }

    let snap = this.ring[writeIdx];
    if (!snap) {
      snap = mkEmptyFrame();
      this.ring[writeIdx] = snap;
    }

    snap.t = this.simTime;
    snap.bx = ball.x;
    snap.by = ball.y;
    snap.bz = ball.z;
    snap.bvis = ball.visible;
    snap.brocket = ball.rocket;
    snap.bcrit = ball.crit;
    snap.btag = ball.shotTag;
    snap.brotX = ball.rotX;
    snap.brotY = ball.rotY;
    snap.brotZ = ball.rotZ;

    const pLen = players.length;
    const dstPlayers = snap.players;
    while (dstPlayers.length < pLen) dstPlayers.push(mkEmptyPlayerSnap());
    if (dstPlayers.length > pLen) dstPlayers.length = pLen;
    for (let i = 0; i < pLen; i++) {
      copyPlayerSnap(dstPlayers[i], players[i]);
    }
  }

  public triggerReplay(label: string): boolean {
    if (this.count < 18) return false;
    const lastSlot = (this.head + this.count - 1) % MAX_FRAMES;
    const endT = this.ring[lastSlot].t;
    const startT = endT - REPLAY_CLIP_SIM_SEC;

    let startOffset = 0;
    while (startOffset < this.count - 2) {
      const f = this.ring[(this.head + startOffset) % MAX_FRAMES];
      if (f.t >= startT) break;
      startOffset++;
    }

    const outLen = this.count - startOffset;
    if (outLen < 2) return false;
    this.playbackFrames.length = outLen;
    for (let i = 0; i < outLen; i++) {
      this.playbackFrames[i] = this.ring[(this.head + startOffset + i) % MAX_FRAMES];
    }

    this.active = true;
    this.label = label;
    this.playIdx = 0;
    this.playTimer = 0;
    this.playSimTime = this.playbackFrames[0].t;
    return true;
  }

  public stepReplay(dt: number): ReplayFrame | null {
    if (!this.active || this.playbackFrames.length < 2) return null;
    this.playTimer += dt;
    this.playSimTime += dt * REPLAY_SPEED;

    const frames = this.playbackFrames;
    const lastT = frames[frames.length - 1].t;
    if (this.playSimTime >= lastT) {
      this.stopReplay();
      return null;
    }

    while (this.playIdx + 1 < frames.length - 1 && frames[this.playIdx + 1].t <= this.playSimTime) {
      this.playIdx++;
    }

    const a = frames[this.playIdx];
    const b = frames[this.playIdx + 1];
    const span = Math.max(1e-6, b.t - a.t);
    const u = clamp((this.playSimTime - a.t) / span, 0, 1);

    const dx = b.bx - a.bx;
    const dy = b.by - a.by;
    const dz = b.bz - a.bz;
    const ballJump = dx * dx + dy * dy + dz * dz > 9.0;
    const interpBall = a.bvis && b.bvis && !ballJump;

    const pLen = a.players.length;
    const players: ReplayPlayerSnap[] = new Array(pLen);
    for (let i = 0; i < pLen; i++) {
      const pa = a.players[i];
      const pb = b.players[i];
      players[i] = pb && pb.slot === pa.slot ? lerpPlayer(pa, pb, u) : pa;
    }

    return {
      t: this.playSimTime,
      bx: interpBall ? lerp(a.bx, b.bx, u) : a.bx,
      by: interpBall ? lerp(a.by, b.by, u) : a.by,
      bz: interpBall ? lerp(a.bz, b.bz, u) : a.bz,
      bvis: a.bvis && (b.bvis || u < 0.5),
      brocket: a.brocket || b.brocket,
      bcrit: a.bcrit || b.bcrit,
      btag: u < 0.5 ? a.btag : b.btag,
      brotX: interpBall ? lerp(a.brotX, b.brotX, u) : a.brotX,
      brotY: interpBall ? lerp(a.brotY, b.brotY, u) : a.brotY,
      brotZ: interpBall ? lerp(a.brotZ, b.brotZ, u) : a.brotZ,
      players,
    };
  }

  public stopReplay(): void {
    this.active = false;
    this.playbackFrames.length = 0;
    this.playIdx = 0;
    this.playTimer = 0;
    this.playSimTime = 0;
  }

  public triggerHawkEye(x: number, z: number, isIn: boolean, distMeters: number, lineLabel: string): void {
    this.hawkeye.active = true;
    this.hawkeye.timer = 0;
    this.hawkeye.duration = 2.15;
    this.hawkeye.x = x;
    this.hawkeye.z = z;
    this.hawkeye.isIn = isIn;
    this.hawkeye.distCm = Math.max(0.1, Math.round(distMeters * 1000) / 10);
    this.hawkeye.lineLabel = lineLabel;
  }

  public stepHawkEye(dt: number): boolean {
    if (!this.hawkeye.active) return false;
    this.hawkeye.timer += dt;
    if (this.hawkeye.timer >= this.hawkeye.duration) {
      this.hawkeye.active = false;
      return false;
    }
    return true;
  }

  public skipAny(): boolean {
    if (this.hawkeye.active) {
      this.hawkeye.active = false;
      return true;
    }
    if (this.active) {
      this.stopReplay();
      return true;
    }
    return false;
  }
}
