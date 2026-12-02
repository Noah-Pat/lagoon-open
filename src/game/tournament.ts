import { CAST, CORE_RIVAL_IDS, VENUE_ORDER } from "../core/constants";
import type { CareerState, EndlessState, MatchDiscipline, MatchFormat, TournamentState, VenueId } from "../core/types";

export function createTournament(discipline: MatchDiscipline, format: MatchFormat, venue: VenueId, career: CareerState): TournamentState {
  const pool = career.bossUnlocked ? [...CORE_RIVAL_IDS, "sol"] : [...CORE_RIVAL_IDS];
  const qfOpp = pool[Math.random() < 0.5 ? 0 : 1], sfOpp = pool[Math.random() < 0.5 ? 2 : 3];
  const finPool = career.bossUnlocked ? ["mako", "vesper", "sol"] : ["mako", "vesper"];
  const finOpp = finPool[Math.floor(Math.random() * finPool.length)];
  const rem = pool.filter((id) => id !== qfOpp && id !== sfOpp && id !== finOpp);
  const [f1 = "koa", f2 = "pippa", f3 = "mako", f4 = "Kai"] = rem;

  return {
    active: true, discipline, format, venue, round: 0,
    opponents: [qfOpp, sfOpp, finOpp], partnerId: qfOpp === "sunny" ? "koa" : "sunny",
    rounds: [
      [
        { round: 0, p1: "YOU", p2: qfOpp, winner: null, score: "" },
        { round: 0, p1: sfOpp, p2: f1, winner: sfOpp, score: "3–1" },
        { round: 0, p1: f2, p2: f3, winner: f2, score: "3–2" },
        { round: 0, p1: finOpp, p2: f4, winner: finOpp, score: "3–0" },
      ],
      [
        { round: 1, p1: "TBD", p2: sfOpp, winner: null, score: "" },
        { round: 1, p1: f2, p2: finOpp, winner: finOpp, score: "3–1" },
      ],
      [{ round: 2, p1: "TBD", p2: finOpp, winner: null, score: "" }],
    ],
  };
}

export function recordTournamentResult(t: TournamentState, won: boolean, scoreText: string) {
  const m = t.rounds[t.round][0];
  m.score = scoreText; m.winner = won ? "YOU" : m.p2;
  if (!won || t.round === 2) { t.active = false; return { tournamentOver: true, champion: won }; }
  t.rounds[++t.round][0].p1 = "YOU";
  return { tournamentOver: false, champion: false };
}

export const tournamentRoundName = (round: number): string => (["Quarterfinal", "Semifinal", "Championship Final"][round] || "Championship Final");
export const tournamentVenueForRound = (t: TournamentState): VenueId => VENUE_ORDER[(VENUE_ORDER.indexOf(t.venue) + t.round) % VENUE_ORDER.length];
export const rivalDisplayName = (id: string): string => (id === "YOU" ? "You" : id === "TBD" ? "TBD" : CAST[id]?.name || id);

export const createEndless = (discipline: MatchDiscipline): EndlessState => ({
  active: true, wins: 0, paceMult: 1, discipline, currentOpp: CORE_RIVAL_IDS[0],
});

export function advanceEndless(e: EndlessState, bossUnlocked: boolean): { oppId: string; venue: VenueId } {
  e.wins++;
  e.paceMult = Math.min(1.38, 1 + e.wins * 0.045);
  const ladder = bossUnlocked ? [...CORE_RIVAL_IDS, "sol"] : CORE_RIVAL_IDS;
  e.currentOpp = ladder[e.wins % ladder.length];
  return { oppId: e.currentOpp, venue: VENUE_ORDER[e.wins % VENUE_ORDER.length] };
}
