import { DW, HW, L, NET, SVC } from "../core/constants";
import type { GameState, MatchDiscipline, MatchFormat } from "../core/types";

type ScoreSlice = Pick<GameState, "pts" | "tiebreak" | "tbPts" | "server">;
const targetGames = (f: MatchFormat) => (f === "1game" ? 1 : f === "6games" ? 6 : 3);

export const courtHalfWidth = (d: MatchDiscipline): number => (d === "doubles" ? DW : HW);
export const isDeuceSide = (g: Pick<GameState, "pts" | "tiebreak" | "tbPts">): boolean =>
  ((g.tiebreak ? g.tbPts[0] + g.tbPts[1] : g.pts[0] + g.pts[1]) % 2) === 0;

export const serveBoxSign = (g: ScoreSlice): number => (g.server === 0 ? (isDeuceSide(g) ? -1 : 1) : isDeuceSide(g) ? 1 : -1);

function isServeIn(x: number, z: number, g: ScoreSlice): boolean {
  const zOk = g.server === 0 ? z >= NET && z <= NET + SVC + 0.06 : z <= NET && z >= NET - SVC - 0.06;
  const xs = x * serveBoxSign(g);
  return zOk && xs >= -0.05 && xs <= HW + 0.06;
}

export function isInCourt(x: number, z: number, near: boolean, d: MatchDiscipline = "singles"): boolean {
  return Math.abs(x) <= courtHalfWidth(d) + 0.06 && (near ? z >= -0.06 && z < NET : z > NET && z <= L + 0.06);
}

export function checkLineProximity(x: number, z: number, near: boolean, isServe: boolean, d: MatchDiscipline, g: ScoreSlice) {
  if (isServe) {
    const dSvc = Math.abs(z - (g.server === 0 ? NET + SVC : NET - SVC));
    const dSide = Math.abs(Math.abs(x) - HW), dMid = Math.abs(x);
    let minD = dSvc, lineLabel = "Service Line";
    if (dSide < minD) { minD = dSide; lineLabel = "Sideline"; }
    if (dMid < minD) { minD = dMid; lineLabel = "Center Line"; }
    return { isIn: isServeIn(x, z, g), distMeters: minD, lineLabel, isCloseCall: minD <= 0.14 };
  }
  const dBase = Math.abs(z - (near ? 0 : L)), dSide = Math.abs(Math.abs(x) - courtHalfWidth(d));
  const minD = Math.min(dBase, dSide);
  return {
    isIn: isInCourt(x, z, near, d), distMeters: minD, isCloseCall: minD <= 0.15,
    lineLabel: dSide < dBase ? (d === "doubles" ? "Doubles Sideline" : "Sideline") : "Baseline",
  };
}

function rotateServerSlot(g: GameState): void {
  if (g.config.discipline === "doubles") {
    g.serverSlot = (g.serverSlot + 1) % 4;
    g.server = (g.serverSlot % 2) as 0 | 1;
  } else {
    g.serverSlot = g.server;
  }
}

export function applyPointToScore(game: GameState, winner: 0 | 1) {
  const snapshotServer = game.server, snapshotTb = game.tiebreak;
  let isGame = false, isMatch = false, enteredTiebreak = false;

  if (game.tiebreak) {
    game.tbPts[winner]++;
    const snapshotPts: [number, number] = [game.tbPts[0], game.tbPts[1]];
    const a = game.tbPts[winner], b = game.tbPts[1 - winner];
    if (a >= 7 && a - b >= 2) {
      isGame = isMatch = true; game.games[winner]++; game.winner = winner; game.tiebreak = false;
    } else if ((game.tbPts[0] + game.tbPts[1]) % 2 === 1) {
      game.server = (1 - game.server) as 0 | 1; rotateServerSlot(game);
    }
    return { isGame, isMatch, enteredTiebreak, snapshotPts, snapshotTb, snapshotServer };
  }

  game.pts[winner]++;
  const snapshotPts: [number, number] = [game.pts[0], game.pts[1]];
  const a = game.pts[winner], b = game.pts[1 - winner];
  if (a >= 4 && a - b >= 2) {
    isGame = true; game.games[winner]++; game.pts = [0, 0];
    game.server = (1 - game.server) as 0 | 1; rotateServerSlot(game);
    const ga = game.games[winner], gb = game.games[1 - winner];
    if (game.config.format === "6games") {
      if (ga >= 6 && ga - gb >= 2) { isMatch = true; game.winner = winner; }
      else if (ga === 6 && gb === 6) { game.tiebreak = true; game.tbPts = [0, 0]; enteredTiebreak = true; }
    } else if (ga >= targetGames(game.config.format)) {
      isMatch = true; game.winner = winner;
    }
  }
  return { isGame, isMatch, enteredTiebreak, snapshotPts, snapshotTb, snapshotServer };
}

export function pointLabel(pts: [number, number], i: 0 | 1, tiebreak: boolean, tbPts: [number, number]): string {
  if (tiebreak) return String(tbPts[i]);
  const a = pts[i], b = pts[1 - i];
  return a >= 3 && b >= 3 ? (a > b ? "AD" : "40") : ["0", "15", "30", "40"][Math.min(a, 3)];
}

function callScoreFor(pts: [number, number], server: 0 | 1, oname: string, tiebreak = false): string {
  const ps = pts[server], pr = pts[1 - server];
  if (tiebreak) return ps === pr ? `${ps} all` : `${ps}–${pr}`;
  const [a, b] = pts, N = ["Love", "15", "30", "40"];
  if (a >= 3 && b >= 3) return a === b ? "Deuce" : `Advantage ${a > b ? "You" : oname}`;
  return ps === pr ? `${N[ps]} all` : `${N[ps]}–${N[pr]}`;
}

export function pointBannerText(
  w: 0 | 1, reason: string, isGame: boolean, isMatch: boolean, pts: [number, number], server: 0 | 1, oname: string, tiebreak = false,
): [string, string] {
  if (reason === "Winner!" || reason === "Too quick") reason = w === 0 ? "Winner!" : "Too quick";
  const sub = isMatch ? (w === 0 ? "Game, Set & Match!" : `${oname} takes the match`)
    : isGame ? (w === 0 ? "Game, You!" : `Game, ${oname}`)
    : callScoreFor(pts, server, oname, tiebreak);
  return [reason, sub];
}

export function getSituationBadge(game: GameState): string {
  if (game.tiebreak) {
    const [a, b] = game.tbPts;
    return (a >= 6 && a > b) || (b >= 6 && b > a) ? "MATCH POINT" : "TIEBREAK";
  }
  const target = targetGames(game.config.format), [ga, gb] = game.games, [a, b] = game.pts;
  const isMatchG = (gw: number, gl: number) => (game.config.format === "6games" ? gw >= 5 && gw >= gl + 1 : gw >= target - 1);
  if (a >= 3 && a > b) return isMatchG(ga, gb) ? "MATCH POINT" : game.server === 1 ? "BREAK POINT" : "GAME POINT";
  if (b >= 3 && b > a) return isMatchG(gb, ga) ? "MATCH POINT" : game.server === 0 ? "BREAK POINT" : "";
  return a >= 3 && a === b ? "DEUCE" : "";
}
