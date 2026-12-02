import { clamp, lerp } from "../core/constants";
import type { BallState, GamePhase, Handedness, PlayerState, ShotTag, VenueDef } from "../core/types";
import { type NetHitState, physStep } from "../physics/ballPhysics";

export const SIM_TICK_HZ = 60;
export const SIM_TICK_DT = 1 / SIM_TICK_HZ;
export const MAX_REWIND_TICKS = 9; // Up to 150ms of host lag-compensated swing validation
const MAX_HISTORY_FRAMES = 28;     // ~466ms rolling buffer

export interface BallSnapshot {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  wx: number; wy: number; wz: number;
  visible: boolean; live: boolean; serve: boolean; netted: boolean;
  touched: "cord" | "mesh" | null; lastHitter: number; lastSlot: number; bounceCount: number;
  mph: number; rocket: boolean; crit: boolean; shotTag: ShotTag; splashed: boolean;
}

export interface HistoryPlayerSnap { x: number; z: number; handedness: Handedness; diveT: number; }
export interface HistoryFrame { tick: number; ball: BallSnapshot; players: HistoryPlayerSnap[]; }

function writeBallSnapshot(d: BallSnapshot, b: BallState): BallSnapshot {
  d.x = b.x; d.y = b.y; d.z = b.z; d.vx = b.vx; d.vy = b.vy; d.vz = b.vz;
  d.wx = b.w.x; d.wy = b.w.y; d.wz = b.w.z;
  d.visible = b.visible; d.live = b.live; d.serve = b.serve; d.netted = b.netted;
  d.touched = b.touched; d.lastHitter = b.lastHitter; d.lastSlot = b.lastSlot; d.bounceCount = b.bounceCount;
  d.mph = b.mph; d.rocket = b.rocket; d.crit = b.crit; d.shotTag = b.shotTag; d.splashed = b.splashed;
  return d;
}

export const snapshotBall = (b: BallState): BallSnapshot => writeBallSnapshot({} as BallSnapshot, b);

export function restoreBall(b: BallState, s: BallSnapshot): void {
  b.x = s.x; b.y = s.y; b.z = s.z; b.vx = s.vx; b.vy = s.vy; b.vz = s.vz;
  b.w.x = s.wx; b.w.y = s.wy; b.w.z = s.wz;
  b.visible = s.visible; b.live = s.live; b.serve = s.serve; b.netted = s.netted;
  b.touched = s.touched; b.lastHitter = s.lastHitter; b.lastSlot = s.lastSlot; b.bounceCount = s.bounceCount;
  b.mph = s.mph; b.rocket = s.rocket; b.crit = s.crit; b.shotTag = s.shotTag; b.splashed = s.splashed;
}

export function fastForwardBall(
  ball: BallState, seconds: number, venue: VenueDef, simOnly = true, netHit?: NetHitState,
): Array<"bounce" | "net" | "splash"> {
  const dt = clamp(seconds, 0, 0.16);
  if (dt <= 1e-5 || !ball.visible) return [];
  const steps = Math.max(1, Math.ceil(dt * 240)), h = dt / steps;
  const events: Array<"bounce" | "net" | "splash"> = [];
  for (let i = 0; i < steps; i++) {
    const ev = physStep(ball, h, venue, simOnly, netHit);
    if (ev) events.push(ev);
  }
  return events;
}

/** Zero-GC O(1) circular history ring buffer for host-side lag-compensated hit registration. */
export class StateHistoryRing {
  private ring: HistoryFrame[] = [];
  private head = 0;
  private count = 0;

  public push(tick: number, ball: BallState, players: PlayerState[]): void {
    let idx: number;
    if (this.count === 0) { idx = this.head = 0; this.count = 1; }
    else {
      const lastIdx = (this.head + this.count - 1) % MAX_HISTORY_FRAMES;
      if (this.ring[lastIdx].tick === tick) idx = lastIdx;
      else if (this.count < MAX_HISTORY_FRAMES) idx = (this.head + this.count++) % MAX_HISTORY_FRAMES;
      else { idx = this.head; this.head = (this.head + 1) % MAX_HISTORY_FRAMES; }
    }

    let frame = this.ring[idx];
    if (!frame) {
      this.ring[idx] = {
        tick, ball: snapshotBall(ball),
        players: players.map((p) => ({ x: p.x, z: p.z, handedness: p.handedness, diveT: p.diveT })),
      };
      return;
    }

    frame.tick = tick;
    writeBallSnapshot(frame.ball, ball);
    const dst = frame.players;
    while (dst.length < players.length) dst.push({ x: 0, z: 0, handedness: "right", diveT: 0 });
    dst.length = players.length;
    for (let i = 0; i < players.length; i++) {
      const p = players[i], dp = dst[i];
      dp.x = p.x; dp.z = p.z; dp.handedness = p.handedness; dp.diveT = p.diveT;
    }
  }

  public latestTick(): number {
    return this.count ? this.ring[(this.head + this.count - 1) % MAX_HISTORY_FRAMES].tick : 0;
  }

  public lookup(targetTick: number): { frame: HistoryFrame; rewindTicks: number } | null {
    if (!this.count) return null;
    const latest = this.latestTick(), clamped = clamp(Math.round(targetTick), latest - MAX_REWIND_TICKS, latest);
    let chosen = this.ring[this.head];
    for (let i = this.count - 1; i >= 0; i--) {
      const f = this.ring[(this.head + i) % MAX_HISTORY_FRAMES];
      if (f.tick <= clamped) { chosen = f; break; }
    }
    return { frame: chosen, rewindTicks: Math.max(0, latest - chosen.tick) };
  }

  public clear(): void { this.head = this.count = 0; }
}

export interface PendingSwing {
  seq: number; sentAtMs: number; predictedHit: boolean; predictedPhase: GamePhase; predictedHitter: number;
}
export type ReconcileOutcome = "idle" | "hold" | "matched" | "rollback";

/** Guest-side 0ms local swing predictor & mispredict rollback reconciler. */
export class SwingPredictor {
  public pending: PendingSwing | null = null;
  private suppressedSeqs: number[] = [];

  public begin(entry: PendingSwing): void {
    this.pending = entry;
    if (entry.predictedHit) {
      this.suppressedSeqs.push(entry.seq);
      if (this.suppressedSeqs.length > 16) this.suppressedSeqs.shift();
    }
  }

  public shouldHoldPrediction(ackedSeq: number, nowMs: number): boolean {
    if (!this.pending || ackedSeq >= this.pending.seq) return false;
    if (nowMs - this.pending.sentAtMs > 240) { this.pending = null; return false; }
    return true;
  }

  public shouldSuppressEvent(seq: number | undefined): boolean {
    return seq !== undefined && this.suppressedSeqs.includes(seq);
  }

  public reconcile(
    authBall: BallState, localBall: BallState, ackedSeq: number, rttMs: number, venue: VenueDef, nowMs = performance.now(),
  ): ReconcileOutcome {
    if (!this.pending) return "idle";
    if (this.shouldHoldPrediction(ackedSeq, nowMs)) return "hold";

    const pred = this.pending;
    this.pending = null;

    const ext: BallState = { ...authBall, w: { ...authBall.w } };
    const halfRtt = clamp((rttMs || 0) * 0.0005, 0, 0.08);
    if (ext.visible && ext.live && halfRtt > 0.002) fastForwardBall(ext, halfRtt, venue, true);

    const dx = ext.x - localBall.x, dy = ext.y - localBall.y, dz = ext.z - localBall.z;
    const sameHitter = ext.lastHitter === pred.predictedHitter;
    const hitAgreed = pred.predictedHit ? sameHitter && ext.live : !localBall.live || sameHitter;

    if (hitAgreed && Math.sqrt(dx * dx + dy * dy + dz * dz) < 0.65) {
      const bx = lerp(localBall.x, ext.x, 0.45), by = lerp(localBall.y, ext.y, 0.45), bz = lerp(localBall.z, ext.z, 0.45);
      restoreBall(localBall, snapshotBall(ext));
      localBall.x = bx; localBall.y = by; localBall.z = bz;
      return "matched";
    }

    const idx = this.suppressedSeqs.indexOf(pred.seq);
    if (idx !== -1) this.suppressedSeqs.splice(idx, 1);
    restoreBall(localBall, snapshotBall(ext));
    return "rollback";
  }

  public reset(): void { this.pending = null; this.suppressedSeqs.length = 0; }
}
