import { CAST, clamp, DW, HW, L, NET, rand } from "../core/constants";
import type { BallState, MatchDiscipline, PlayerState, RivalDef, ShotTag } from "../core/types";

interface AIShotDecision {
  tx: number; tz: number; tag: ShotTag; top: number; side: number; T: number; clear: number; isUnforcedError: boolean;
}

const PARTNERS: Record<string, string> = { sunny: "koa", koa: "sunny", reef: "pippa", pippa: "reef", mako: "vesper", vesper: "mako", sol: "vesper" };

export function chooseAIShot(
  cpu: PlayerState, rival: RivalDef, ball: BallState, targetPlayer: PlayerState,
  discipline: MatchDiscipline, rallyCount: number, paceMult = 1, isNearPartner = false,
): AIShotDecision {
  const hw = discipline === "doubles" ? DW - 0.35 : HW - 0.25;
  const nearZ = (a: number, b: number, fa: number, fb: number) => (isNearPartner ? NET + rand(a, b) : rand(fa, fb));
  const atNet = (isNearPartner ? cpu.z > NET - 5.2 && ball.z < NET - 0.4 : cpu.z < NET + 5.2 && ball.z > NET + 0.4)
    && ball.bounceCount === 0 && ball.y < 2.3;

  const speedScale = 1 / Math.max(0.7, paceMult * (1 + Math.min(0.14, Math.max(0, rallyCount - 5) * 0.015)));
  const oppX = targetPlayer.x;
  const oppAtNet = isNearPartner ? targetPlayer.z < NET + 4.4 : targetPlayer.z > NET - 4.4;
  const open = -Math.sign(oppX || (Math.random() < 0.5 ? 1 : -1));
  const roll = Math.random();

  let T = rand(rival.t[0], rival.t[1]) * speedScale;
  let tag: ShotTag = "drive", top = rival.top, clear = 0.25;
  let tx = open * rand(hw * 0.52, hw * 0.94), tz = nearZ(6.8, 10.6, 0.9, 4.8);

  if (atNet && ball.y >= 1.95) {
    tag = "smash"; T = rand(0.5, 0.68) * speedScale; top = 55; clear = 0.2;
    tx = open * rand(hw * 0.55, hw * 0.94); tz = nearZ(4.5, 8.8, 2.5, 6.8);
  } else if (atNet) {
    tag = "volley"; T = rand(0.58, 0.78) * speedScale; top = 30; clear = 0.18;
    tx = open * rand(hw * 0.58, hw * 0.92); tz = nearZ(3.5, 7.2, 3.4, 7.4);
  } else if (oppAtNet && roll < rival.lobRate) {
    tag = "lob"; T = 1.6; clear = 2.95; top = 45;
    tx = rand(-hw * 0.75, hw * 0.75); tz = isNearPartner ? L - rand(0.9, 2.5) : rand(0.9, 2.6);
  } else if (!oppAtNet && roll < rival.dropRate && rallyCount >= 2) {
    tag = "drop"; T = 0.94; clear = 0.14; top = -225;
    tx = open * rand(hw * 0.45, hw * 0.85); tz = isNearPartner ? NET + rand(1.6, 2.7) : NET - rand(1.6, 2.7);
  } else if (roll < rival.dropRate + rival.sliceRate) {
    tag = "slice"; top = -165; clear = 0.21;
    tx = open * rand(hw * 0.48, hw * 0.9); tz = nearZ(4.5, 7.8, 3.2, 6.8);
  } else if (rival.id === "sunny") {
    tx = oppX * 0.58 + rand(-1.5, 1.5);
    tz = Math.random() < rival.short ? nearZ(4.0, 6.2, 5.2, 7.6) : nearZ(6.4, 10.2, 1.4, 5.2);
  }

  const totalErr = clamp(rival.err + Math.max(0, rallyCount - 7) * 0.0085 + cpu.fatigue * 0.06 + (cpu.recover > 0 ? 0.045 : 0), 0.012, 0.34);
  let isUnforcedError = false;
  if (!isNearPartner && Math.random() < totalErr) {
    isUnforcedError = true;
    const r = Math.random();
    if (r < 0.45) tz = rand(-1.15, -0.09);
    else if (r < 0.78) tx = (Math.random() < 0.5 ? -1 : 1) * (hw + rand(0.1, 0.85));
    else clear = 0;
  }

  const hand = rival.avatar.handedness === "left" ? -1 : 1;
  const side = tag === "slice" || tag === "drop" ? -130 * hand * Math.sign(tx || 1) : rand(-100, 120) * hand;
  return { tx, tz, tag, top, side, T, clear, isUnforcedError };
}

export function previewAITelegraph(cpu: PlayerState, rival: RivalDef, ball: BallState, target: PlayerState): void {
  if (rival.telegraph <= 0.01) return;
  const dz = Math.abs(ball.z - cpu.z);
  if (dz <= 1.2 || dz >= 4.5 || cpu.telegraphT > 0 || ball.vz <= 0) return;
  cpu.telegraphT = rival.telegraph;
  cpu.telegraphShot = target.z > NET - 4.4 && rival.lobRate > 0.25 ? "lob"
    : rival.dropRate > 0.22 && Math.random() < 0.45 ? "drop"
    : rival.sliceRate > 0.3 && Math.random() < 0.45 ? "slice" : "drive";
}

export function getPartnerRival(oppId: string): RivalDef {
  return CAST[PARTNERS[oppId] || "reef"] || CAST.reef;
}
