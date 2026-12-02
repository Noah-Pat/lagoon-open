import { HW, L, NET, rand, SVC } from "../core/constants";
import type { BallState, TrainingDrill, TrainingState } from "../core/types";
import { launchBall } from "../physics/solver";

const RING_SPOTS: Array<[number, number, number]> = [
  [-3.4, 1.08, L - 1.3], [3.4, 1.08, L - 1.3], [-2.4, 1.02, NET + 3.6], [2.4, 1.02, NET + 3.6],
  [0, 1.35, L - 2.4], [-3.1, 0.85, NET + 2.2], [3.1, 0.85, NET + 2.2],
];

export function createTrainingState(drill: TrainingDrill): TrainingState {
  const st: TrainingState = {
    drill, score: 0, combo: 0, comboT: 0, time: drill === "rally" ? 0 : 60, feedT: 0.85,
    rings: [], spawned: 0, rallyStreak: 0, lives: 3, serveTarget: null, servePhase: "serve",
  };
  if (drill === "rings") for (let i = 0; i < 3; i++) spawnRing(st, i);
  else if (drill === "serve") spawnServeZone(st, true);
  return st;
}

function spawnRing(t: TrainingState, slot: number): void {
  t.spawned++;
  const gold = t.spawned % 4 === 0;
  const [x, y, z] = RING_SPOTS[(t.spawned * 3 + slot * 2) % RING_SPOTS.length];
  t.rings[slot] = { active: true, gold, baseX: x, x, y, z, r: gold ? 0.56 : 0.78, seed: Math.random() * 10, moving: gold || t.spawned >= 8 };
}

export function spawnServeZone(t: TrainingState, isServe: boolean): void {
  t.servePhase = isServe ? "serve" : "return";
  const side = Math.random() < 0.5 ? -1 : 1;
  t.serveTarget = isServe
    ? { x: side * rand(1.2, HW - 0.9), z: NET + rand(2.2, SVC - 0.8), r: 1.35, isServe: true }
    : { x: side * rand(1.6, HW - 0.8), z: L - rand(1.2, 3.6), r: 1.55, isServe: false };
}

export function feedTrainingBall(ball: BallState, t: TrainingState): void {
  const isRet = t.drill === "serve" && t.servePhase === "return";
  Object.assign(ball, {
    x: isRet ? rand(-1.6, 1.6) : rand(-1.1, 1.1), y: isRet ? 2.45 : 1.35, z: isRet ? L + 0.2 : L - 0.4,
    visible: true, live: true, serve: isRet, lastHitter: 1, lastSlot: 1,
  });
  if (isRet) {
    launchBall(ball, rand(-2.9, 2.9), NET - rand(3, SVC - 0.6), { mph: rand(92, 114), top: 95, side: rand(-110, 110), clear: 0.18, tag: "drive" });
  } else if (t.drill === "rally") {
    const T = Math.max(0.72, 1.18 - Math.min(0.42, t.rallyStreak * 0.018));
    launchBall(ball, rand(-2.8, 2.8), rand(0.9, 4.0), { T, top: 130 + t.rallyStreak * 6, side: rand(-90, 90), clear: 0.28, tag: "drive" });
  } else {
    launchBall(ball, rand(-2.5, 2.5), rand(0.5, 3.4), { T: 1.14, top: 65, side: 0, clear: 0.34, tag: "drive" });
  }
}

export function checkTrainingRingHit(t: TrainingState, ball: BallState, px: number, py: number, pz: number) {
  if (t.drill !== "rings" || !ball.live || ball.lastHitter !== 0) return null;
  for (let i = 0; i < t.rings.length; i++) {
    const rg = t.rings[i];
    if (!rg.active || (pz - rg.z) * (ball.z - rg.z) > 0 || ball.z === pz) continue;
    const u = (rg.z - pz) / (ball.z - pz);
    if (Math.hypot(px + (ball.x - px) * u - rg.x, py + (ball.y - py) * u - rg.y) > rg.r + 0.28) continue;
    t.combo++; t.comboT = 3.4;
    const mul = Math.min(5, 1 + 0.25 * (t.combo - 1));
    const pts = Math.round((rg.gold ? 250 : 100) * mul);
    t.score += pts; t.time = Math.min(60, t.time + (rg.gold ? 1.3 : 0.6));
    const out = { hit: true, pts, gold: rg.gold, mul, rx: rg.x, ry: rg.y, rz: rg.z };
    spawnRing(t, i);
    return out;
  }
  return null;
}
