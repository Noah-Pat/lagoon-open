import { DRAG_K, G, L, MAGNUS_K, MPH, NET, R, SPIN_DECAY, VENUES } from "../core/constants";
import type { BallSpin, BallState, PredictionResult, ShotTag, VenueDef } from "../core/types";
import { cordY, physStep } from "./ballPhysics";

interface FlightSolution { vx: number; vy: number; vz: number; gap: number; }
interface LaunchSpec { mph?: number; T?: number; top?: number; side?: number; clear?: number; rocket?: boolean; crit?: boolean; tag?: ShotTag; }

const _flightOut: FlightSolution = { vx: 0, vy: 5, vz: 15, gap: 0.5 };
const _predSpin: BallSpin = { x: 0, y: 0, z: 0 };
const _predBall: BallState = {
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, w: _predSpin, rotX: 0, rotY: 0, rotZ: 0,
  visible: true, live: true, serve: false, netted: false, touched: null,
  lastHitter: 0, lastSlot: 0, bounceCount: 0, mph: 0, rocket: false, crit: false, shotTag: "drive", splashed: false,
};

function solveFlight(bx: number, by: number, bz: number, tx: number, tz: number, T: number, w0x: number, w0y: number, w0z: number): FlightSolution {
  const invT = 1 / T;
  let vx = (tx - bx) * invT, vz = (tz - bz) * invT, vy = (R - by + 0.5 * G * T * T) * invT;
  const steps = Math.max(24, Math.min(90, Math.round(T * 60))), dt = T / steps, dec = 1 - SPIN_DECAY * dt;
  let minGap = 99;

  for (let it = 0; it < 5; it++) {
    let x = bx, y = by, z = bz, cvx = vx, cvy = vy, cvz = vz, wx = w0x, wy = w0y, wz = w0z;
    minGap = 99;
    for (let s = 0; s < steps; s++) {
      const pz = z, dg = -DRAG_K * Math.sqrt(cvx * cvx + cvy * cvy + cvz * cvz);
      cvx += (dg * cvx + MAGNUS_K * (wy * cvz - wz * cvy)) * dt;
      cvy += (-G + dg * cvy + MAGNUS_K * (wz * cvx - wx * cvz)) * dt;
      cvz += (dg * cvz + MAGNUS_K * (wx * cvy - wy * cvx)) * dt;
      x += cvx * dt; y += cvy * dt; z += cvz * dt;
      wx *= dec; wy *= dec; wz *= dec;
      if ((pz - NET) * (z - NET) <= 0 && z !== pz) {
        const dt1u = dt * (1 - (NET - pz) / (z - pz));
        minGap = (y - cvy * dt1u) - cordY(x - cvx * dt1u);
      }
    }
    vx += (tx - x) * invT; vy += (R - y) * invT; vz += (tz - z) * invT;
  }
  _flightOut.vx = vx; _flightOut.vy = vy; _flightOut.vz = vz; _flightOut.gap = minGap;
  return _flightOut;
}

export function launchBall(ball: BallState, tx: number, tz: number, spec: LaunchSpec): number {
  const dir = tz < ball.z ? -1 : 1, top = spec.top || 0;
  const w0x = top * dir, w0y = spec.side || 0, w0z = Math.abs(top) * 0.08 * dir;
  const clearTarget = spec.clear ?? 0.2;
  let sol = _flightOut;
  sol.vx = 0; sol.vy = 5; sol.vz = dir * 15; sol.gap = 0.5;

  if (spec.T) {
    let T = spec.T;
    for (let k = 0; k < 6; k++) {
      sol = solveFlight(ball.x, ball.y, ball.z, tx, tz, T, w0x, w0y, w0z);
      if (sol.gap >= clearTarget) break;
      T *= 1.07;
    }
  } else {
    const targetMph = spec.mph || 80;
    let lo = 0.34, hi = 1.65;
    for (let k = 0; k < 8; k++) {
      const T = (lo + hi) * 0.5;
      sol = solveFlight(ball.x, ball.y, ball.z, tx, tz, T, w0x, w0y, w0z);
      const mph = Math.sqrt(sol.vx * sol.vx + sol.vy * sol.vy + sol.vz * sol.vz) * MPH;
      if (sol.gap < clearTarget || mph > targetMph) lo = T;
      else hi = T;
    }
  }

  const speedMph = Math.sqrt(sol.vx * sol.vx + sol.vy * sol.vy + sol.vz * sol.vz) * MPH;
  ball.vx = sol.vx; ball.vy = sol.vy; ball.vz = sol.vz;
  ball.w.x = w0x; ball.w.y = w0y; ball.w.z = w0z;
  ball.netted = false; ball.touched = null; ball.bounceCount = 0;
  ball.visible = true; ball.live = true; ball.splashed = false;
  ball.rocket = !!spec.rocket; ball.crit = !!spec.crit;
  ball.shotTag = spec.tag || "drive"; ball.mph = speedMph;
  return speedMph;
}

export function predictBall(ball: BallState, near: boolean, venue: VenueDef = VENUES.pier, forVolley = false, volleyZ = 3.5): PredictionResult {
  const s = _predBall;
  s.x = ball.x; s.y = ball.y; s.z = ball.z; s.vx = ball.vx; s.vy = ball.vy; s.vz = ball.vz;
  _predSpin.x = ball.w.x; _predSpin.y = ball.w.y; _predSpin.z = ball.w.z;
  s.visible = ball.visible; s.live = ball.live; s.serve = ball.serve;
  s.netted = ball.netted; s.touched = ball.touched; s.splashed = ball.splashed;

  let bounces = 0, hasBounce = false, fbx = 0, fbz = 0;
  for (let i = 0; i < 600; i++) {
    const ev = physStep(s, 1 / 120, venue, true);
    if (ev === "bounce" && (s.z < NET) === near && ++bounces === 1) { hasBounce = true; fbx = s.x; fbz = s.z; }
    if (ev === "splash") break;
    if (forVolley && bounces === 0 && s.y >= 0.45 && s.y <= 2.15 && (near ? s.z <= volleyZ + 0.4 && s.z > 0 : s.z >= volleyZ - 0.4 && s.z < L)) {
      return { x: s.x, z: s.z, bx: s.x, bz: s.z, volley: true };
    }
    if (bounces >= 1 && ((s.vy < 0 && s.y < 1.30) || (near ? s.z < -1.5 : s.z > L + 1.5))) {
      return { x: s.x, z: s.z, bx: fbx, bz: fbz };
    }
    if (bounces === 0 && (near ? s.z < -2.6 : s.z > L + 2.6)) {
      return near ? { x: s.x, z: -1.5, bx: s.x, bz: -1.2 } : { x: s.x, z: L + 1.5, bx: s.x, bz: L + 1.2 };
    }
  }
  return { x: s.x, z: s.z, bx: hasBounce ? fbx : s.x, bz: hasBounce ? fbz : s.z };
}
