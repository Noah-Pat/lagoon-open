import {
  clamp,
  DRAG_K,
  G,
  KI,
  MAGNUS_K,
  NET,
  NETH,
  POST_H,
  POST_X,
  R,
  rand,
  SPIN_DECAY,
  VENUES,
} from "../core/constants";
import type { BallState, VenueDef } from "../core/types";

type PhysEvent = "bounce" | "net" | "splash" | null;

export interface NetHitState {
  x: number;
  y: number;
  amp: number;
  elapsed: number;
}

const INV_POST_X = 1 / POST_X;
const CORD_DELTA = POST_H - NETH;
const INV_SLIP_DEN = 1 / (1 + 1 / KI);
const INV_KI_R = 1 / (KI * R);

export function cordY(x: number): number {
  const ax = x < 0 ? -x : x;
  const r = (ax < POST_X ? ax : POST_X) * INV_POST_X;
  return NETH + CORD_DELTA * r * r;
}

export function isOverDeck(x: number, z: number, venue: VenueDef): boolean {
  const ax = x < 0 ? -x : x;
  return ax <= venue.deckHalfX && z >= venue.deckZMin && z <= venue.deckZMax;
}

export function physStep(
  b: BallState,
  dt: number,
  venue: VenueDef = VENUES.pier,
  simOnly = false,
  netHit?: NetHitState
): PhysEvent {
  const px = b.x;
  const py = b.y;
  const pz = b.z;
  let vx = b.vx;
  let vy = b.vy;
  let vz = b.vz;
  let ax = 0;
  let ay = -G;
  let az = 0;

  if (b.live) {
    const v = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const drag = -DRAG_K * v;
    const w = b.w;
    const wx = w.x;
    const wy = w.y;
    const wz = w.z;
    ax = drag * vx + MAGNUS_K * (wy * vz - wz * vy);
    ay = -G + drag * vy + MAGNUS_K * (wz * vx - wx * vz);
    az = drag * vz + MAGNUS_K * (wx * vy - wy * vx);
    const dec = 1 - SPIN_DECAY * dt;
    w.x = wx * dec;
    w.y = wy * dec;
    w.z = wz * dec;
  }

  vx += ax * dt;
  vy += ay * dt;
  vz += az * dt;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  const bx = px + vx * dt;
  const by = py + vy * dt;
  const bz = pz + vz * dt;
  b.x = bx;
  b.y = by;
  b.z = bz;

  if (!simOnly) {
    const w = b.w;
    b.rotX += (w.x * 0.06 + vz * 0.4) * dt;
    b.rotY += w.y * 0.06 * dt;
    b.rotZ += (w.z * 0.06 - vx * 0.4) * dt;
  }

  let ev: PhysEvent = null;

  // Net crossing
  if (!b.netted && pz !== bz && (pz - NET) * (bz - NET) <= 0) {
    const u = (NET - pz) / (bz - pz);
    const cx = px + (bx - px) * u;
    const cy = py + (by - py) * u;
    if ((cx < 0 ? -cx : cx) <= POST_X + R) {
      const cyCord = cordY(cx);
      const gap = cy - cyCord;
      if (gap <= R + 0.08) {
        const dir = vz > 0 ? 1 : vz < 0 ? -1 : 1;
        if (!simOnly && netHit) {
          netHit.x = cx;
          netHit.y = clamp(cy, 0.1, 1.0);
          netHit.amp = clamp(Math.sqrt(vx * vx + vz * vz) * 0.012, 0.08, 0.26);
          netHit.elapsed = 0;
        }
        if (gap > R + 0.01) {
          b.vy += 0.55;
          b.vz *= 0.84;
          b.netted = true;
          b.touched = "cord";
          ev = "net";
        } else if (gap > -R * 0.55 && vy < 1.8) {
          b.x = cx;
          b.z = NET + dir * 0.08;
          b.y = cyCord + R + 0.025;
          b.vz = dir * (simOnly ? 1.1 : rand(0.8, 1.65));
          b.vy = simOnly ? 0.5 : rand(0.35, 0.85);
          b.vx *= 0.25;
          b.w.x *= 0.1;
          b.w.y *= 0.1;
          b.w.z *= 0.1;
          b.netted = true;
          b.touched = "cord";
          ev = "net";
        } else {
          b.x = cx;
          b.z = NET - dir * 0.06;
          const avz = vz < 0 ? -vz : vz;
          b.vz = -dir * (avz * 0.14 < 1.2 ? avz * 0.14 : 1.2);
          b.vx *= 0.25;
          if (b.vy > 0) b.vy *= 0.25;
          b.netted = true;
          b.touched = "mesh";
          ev = "net";
        }
      }
    }
  }

  // Pier / Venue Deck drop-off into lagoon water!
  const axPos = b.x < 0 ? -b.x : b.x;
  const overDeck = axPos <= venue.deckHalfX && b.z >= venue.deckZMin && b.z <= venue.deckZMax;
  if (overDeck) {
    // Surface-specific ground bounce (Hard / Clay / Grass physics)
    if (b.y < R && b.vy < 0) {
      const vn = -b.vy;
      b.y = R;
      if (vn < 0.45) {
        b.vy = 0;
      } else {
        const surf = venue.physics;
        const top = b.w.x * (b.vz < 0 ? -1 : 1);
        const gripTerm = clamp((surf.grip * R * top) / (vn + 3.5), -0.26, 0.30);
        const e = clamp(surf.rest + gripTerm, 0.32, 0.90);
        const Jmax = surf.mu * (1 + e) * vn;
        const slip = b.vz - 1.15 * R * b.w.x;
        const J = clamp(slip * INV_SLIP_DEN, -Jmax, Jmax);
        b.vz = (b.vz - J) * surf.speedScale;
        b.w.x += J * INV_KI_R;
        b.vx *= 0.94 * (0.96 + 0.04 * surf.speedScale);
        const ny = e * vn;
        b.vy = ny < surf.vyCap ? ny : surf.vyCap;
        ev = "bounce";
      }
    }
    if (b.y <= R + 1e-3 && b.vy === 0) {
      const f = 1 - (1.4 + venue.physics.mu * 1.1) * dt;
      if (f > 0) {
        b.vx *= f;
        b.vz *= f;
      } else {
        b.vx = 0;
        b.vz = 0;
      }
    }
  } else if (venue.hasWater) {
    // Off the pier/deck! Falls into the water and splashes
    if (!b.splashed && b.y <= venue.waterY) {
      b.y = venue.waterY;
      b.vx *= 0.15;
      b.vy = 0;
      b.vz *= 0.15;
      b.splashed = true;
      ev = "splash";
    } else if (b.splashed) {
      b.y = venue.waterY + Math.sin(b.x * 1.2 + b.z) * 0.02;
      const wf = 1 - 3.5 * dt;
      if (wf > 0) {
        b.vx *= wf;
        b.vz *= wf;
      } else {
        b.vx = 0;
        b.vz = 0;
      }
      b.vy = 0;
    }
  } else if (b.y < R && b.vy < 0) {
    // Non-water venue ground stop
    b.y = R;
    b.vy = b.vy < -0.6 ? -b.vy * 0.45 : 0;
    b.vx *= 0.85;
    b.vz *= 0.85;
  }

  return ev;
}
