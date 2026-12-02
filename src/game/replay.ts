import { clamp, lerp } from "../core/constants";
import type { BallState, HawkEyeState, PlayerState, ReplayFrame, ReplayPlayerSnap } from "../core/types";

const MAX_FRAMES = 480; // ~4s at 120Hz or ~8s at 60Hz
const REPLAY_CLIP_SIM_SEC = 2.4;
const REPLAY_SPEED = 0.52;

const mkPlayerSnap = (): ReplayPlayerSnap => ({
  slot: 0, x: 0, z: 0, vx: 0, vz: 0, swingT: 0, swingDur: 0, swingType: "fh",
  diveT: 0, diveDir: 0, lungeT: 0, lungeDir: 0, tossArm: 0, emoteT: 0, emote: "win",
});

const mkFrame = (): ReplayFrame => ({
  t: 0, bx: 0, by: 0, bz: 0, bvis: false, brocket: false, bcrit: false, btag: "drive", brotX: 0, brotY: 0, brotZ: 0, players: [],
});

function copyPlayerSnap(d: ReplayPlayerSnap, s: PlayerState | ReplayPlayerSnap): void {
  d.slot = s.slot; d.x = s.x; d.z = s.z; d.vx = s.vx; d.vz = s.vz;
  d.swingT = s.swingT; d.swingDur = s.swingDur; d.swingType = s.swingType;
  d.diveT = s.diveT; d.diveDir = s.diveDir; d.lungeT = s.lungeT; d.lungeDir = s.lungeDir;
  d.tossArm = s.tossArm; d.emoteT = s.emoteT; d.emote = s.emote;
}

function lerpPlayer(a: ReplayPlayerSnap, b: ReplayPlayerSnap, u: number): ReplayPlayerSnap {
  const sSw = a.swingType === b.swingType && b.swingT >= a.swingT;
  const sDv = a.diveDir === b.diveDir && b.diveT >= a.diveT;
  const sLn = a.lungeDir === b.lungeDir && b.lungeT >= a.lungeT;
  const sEm = a.emote === b.emote && b.emoteT >= a.emoteT;
  return {
    slot: a.slot, x: lerp(a.x, b.x, u), z: lerp(a.z, b.z, u), vx: lerp(a.vx, b.vx, u), vz: lerp(a.vz, b.vz, u),
    swingT: sSw ? lerp(a.swingT, b.swingT, u) : a.swingT, swingDur: sSw ? lerp(a.swingDur, b.swingDur, u) : a.swingDur, swingType: a.swingType,
    diveT: sDv ? lerp(a.diveT, b.diveT, u) : a.diveT, diveDir: a.diveDir,
    lungeT: sLn ? lerp(a.lungeT, b.lungeT, u) : a.lungeT, lungeDir: a.lungeDir,
    tossArm: lerp(a.tossArm, b.tossArm, u), emoteT: sEm ? lerp(a.emoteT, b.emoteT, u) : a.emoteT, emote: a.emote,
  };
}

export class ReplaySystem {
  private ring: ReplayFrame[] = []; // Zero-GC O(1) circular ring buffer
  private head = 0;
  private count = 0;
  private simTime = 0;
  private playSimTime = 0;

  public active = false;
  public label = "INSTANT REPLAY";
  public playbackFrames: ReplayFrame[] = [];
  public playIdx = 0;
  public playTimer = 0;
  public hawkeye: HawkEyeState = { active: false, timer: 0, duration: 2.3, x: 0, z: 0, isIn: true, distCm: 0, lineLabel: "Baseline" };

  public clearBuffer(): void { this.head = this.count = this.simTime = 0; }

  public record(dt: number, ball: BallState, players: PlayerState[]): void {
    if (this.active || dt <= 0) return;
    this.simTime += dt;
    const idx = this.count < MAX_FRAMES ? (this.head + this.count++) % MAX_FRAMES : (this.head = (this.head + 1) % MAX_FRAMES, (this.head + MAX_FRAMES - 1) % MAX_FRAMES);
    const snap = (this.ring[idx] ??= mkFrame());
    snap.t = this.simTime;
    snap.bx = ball.x; snap.by = ball.y; snap.bz = ball.z;
    snap.bvis = ball.visible; snap.brocket = ball.rocket; snap.bcrit = ball.crit; snap.btag = ball.shotTag;
    snap.brotX = ball.rotX; snap.brotY = ball.rotY; snap.brotZ = ball.rotZ;

    const dst = snap.players;
    while (dst.length < players.length) dst.push(mkPlayerSnap());
    dst.length = players.length;
    for (let i = 0; i < players.length; i++) copyPlayerSnap(dst[i], players[i]);
  }

  public triggerReplay(label: string): boolean {
    if (this.count < 18) return false;
    const startT = this.ring[(this.head + this.count - 1) % MAX_FRAMES].t - REPLAY_CLIP_SIM_SEC;
    let startOffset = 0;
    while (startOffset < this.count - 2 && this.ring[(this.head + startOffset) % MAX_FRAMES].t < startT) startOffset++;
    const outLen = this.count - startOffset;
    if (outLen < 2) return false;
    this.playbackFrames.length = outLen;
    for (let i = 0; i < outLen; i++) this.playbackFrames[i] = this.ring[(this.head + startOffset + i) % MAX_FRAMES];
    this.active = true; this.label = label; this.playIdx = 0; this.playTimer = 0;
    this.playSimTime = this.playbackFrames[0].t;
    return true;
  }

  public stepReplay(dt: number): ReplayFrame | null {
    const frames = this.playbackFrames;
    if (!this.active || frames.length < 2) return null;
    this.playTimer += dt;
    this.playSimTime += dt * REPLAY_SPEED;
    if (this.playSimTime >= frames[frames.length - 1].t) { this.stopReplay(); return null; }

    while (this.playIdx + 1 < frames.length - 1 && frames[this.playIdx + 1].t <= this.playSimTime) this.playIdx++;
    const a = frames[this.playIdx], b = frames[this.playIdx + 1];
    const u = clamp((this.playSimTime - a.t) / Math.max(1e-6, b.t - a.t), 0, 1);
    const dx = b.bx - a.bx, dy = b.by - a.by, dz = b.bz - a.bz;
    const ok = a.bvis && b.bvis && dx * dx + dy * dy + dz * dz <= 9;
    const players = a.players.map((pa, i) => (b.players[i]?.slot === pa.slot ? lerpPlayer(pa, b.players[i], u) : pa));
    return {
      t: this.playSimTime,
      bx: ok ? lerp(a.bx, b.bx, u) : a.bx, by: ok ? lerp(a.by, b.by, u) : a.by, bz: ok ? lerp(a.bz, b.bz, u) : a.bz,
      bvis: a.bvis && (b.bvis || u < 0.5), brocket: a.brocket || b.brocket, bcrit: a.bcrit || b.bcrit,
      btag: u < 0.5 ? a.btag : b.btag,
      brotX: ok ? lerp(a.brotX, b.brotX, u) : a.brotX, brotY: ok ? lerp(a.brotY, b.brotY, u) : a.brotY, brotZ: ok ? lerp(a.brotZ, b.brotZ, u) : a.brotZ,
      players,
    };
  }

  public stopReplay(): void {
    this.active = false; this.playbackFrames.length = 0; this.playIdx = this.playTimer = this.playSimTime = 0;
  }

  public triggerHawkEye(x: number, z: number, isIn: boolean, distMeters: number, lineLabel: string): void {
    Object.assign(this.hawkeye, { active: true, timer: 0, duration: 2.15, x, z, isIn, distCm: Math.max(0.1, Math.round(distMeters * 1000) / 10), lineLabel });
  }

  public stepHawkEye(dt: number): boolean {
    if (!this.hawkeye.active) return false;
    this.hawkeye.timer += dt;
    if (this.hawkeye.timer >= this.hawkeye.duration) { this.hawkeye.active = false; return false; }
    return true;
  }

  public skipAny(): boolean {
    if (this.hawkeye.active) { this.hawkeye.active = false; return true; }
    if (this.active) { this.stopReplay(); return true; }
    return false;
  }
}
