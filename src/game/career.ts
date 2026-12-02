import { clamp, DEFAULT_AVATAR, DEFAULT_SETTINGS } from "../core/constants";
import type { CareerState, HatId, RacketId, RivalDef, SettingsState, TrailSkinId, TrainingDrill } from "../core/types";

const CAREER_KEY = "lagoon-open-v3-career";
const SETTINGS_KEY = "lagoon-open-v3-settings";
const MEDAL_CUTS: Record<TrainingDrill, [number, number, number]> = { rings: [1200, 2600, 4500], rally: [12, 24, 40], serve: [900, 1900, 3200] };
const MEDAL_RANK = { none: 0, bronze: 1, silver: 2, gold: 3 };

const readJson = (key: string) => { try { const r = localStorage.getItem(key); return r ? JSON.parse(r) : null; } catch { return null; } };
const writeJson = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };

export function defaultCareer(): CareerState {
  return {
    skill: 0, wins: 0, losses: 0, streak: 0, bestStreak: 0, aces: 0, fastestServe: 0, longestRally: 0,
    trainingBest: { rings: 0, rally: 0, serve: 0 }, trainingMedals: { rings: "none", rally: "none", serve: "none" },
    crowns: {}, cupsWon: 0, endlessBest: 0,
    unlockedRackets: ["classic", "coral"], unlockedTrails: ["default", "lagoon"], unlockedHats: ["none", "Hat_Visor", "Hat_Cap"],
    bossUnlocked: false, title: "Pier Rookie", avatar: structuredClone(DEFAULT_AVATAR),
  };
}

export function loadCareer(): CareerState {
  const d = defaultCareer(), p = readJson(CAREER_KEY);
  if (!p) return d;
  const uniq = <T>(a: T[], b?: T[]) => Array.from(new Set([...a, ...(b || [])]));
  return {
    ...d, ...p,
    trainingBest: { ...d.trainingBest, ...p.trainingBest },
    trainingMedals: { ...d.trainingMedals, ...p.trainingMedals },
    crowns: { ...d.crowns, ...p.crowns },
    avatar: { ...d.avatar, ...p.avatar },
    unlockedRackets: uniq(d.unlockedRackets, p.unlockedRackets),
    unlockedTrails: uniq(d.unlockedTrails, p.unlockedTrails),
    unlockedHats: uniq(d.unlockedHats, p.unlockedHats),
  };
}

export const saveCareer = (career: CareerState): void => writeJson(CAREER_KEY, career);
export const loadSettings = (): SettingsState => ({ ...DEFAULT_SETTINGS, ...(readJson(SETTINGS_KEY) || {}) });
export const saveSettings = (s: SettingsState): void => writeJson(SETTINGS_KEY, s);

export function computeSkillDelta(
  career: CareerState, win: boolean, opp: RivalDef,
  m: { gamesFor: number; gamesAgainst: number; aces: number; streakBefore: number },
): number {
  const expect = 1 / (1 + Math.pow(10, -((career.skill - (80 + opp.tier * 240)) / 420) * 1.1));
  let d = ((win ? 1 : 0) - expect) * 48 * (1 + opp.tier * 0.22);
  d += (m.gamesFor - m.gamesAgainst) * 4.2 * (win ? 1 : 0.6) + m.aces * (win ? 3.5 : 1.4);
  if (win) d *= 1 + Math.min(m.streakBefore, 6) * 0.05;
  else if (career.skill < 120) d *= 0.45;
  return clamp(Math.round(d), win ? 8 : -65, win ? 105 : -4);
}

export function evaluateUnlocks(career: CareerState): string[] {
  const newly: string[] = [];
  const grant = <T>(list: T[], id: T, msg: string) => { if (!list.includes(id)) { list.push(id); newly.push(msg); } };
  const medals = Object.values(career.trainingMedals);

  if (career.skill >= 400 || medals.some((m) => m !== "none")) grant<RacketId>(career.unlockedRackets, "carbon", "Racket Unlocked: Aero Carbon");
  if (career.wins >= 3) grant<TrailSkinId>(career.unlockedTrails, "sunset", "Swing Trail Unlocked: Coral Sunset");
  if (medals.includes("gold")) grant<TrailSkinId>(career.unlockedTrails, "plasma", "Swing Trail Unlocked: Twilight Pulse");
  if (career.cupsWon >= 1 || career.skill >= 1000) {
    grant<RacketId>(career.unlockedRackets, "gold", "Racket Unlocked: Sol Champion");
    grant<TrailSkinId>(career.unlockedTrails, "gold", "Swing Trail Unlocked: Gilded Arc");
    if (!career.bossUnlocked) { career.bossUnlocked = true; newly.push("Secret Boss Unlocked: Captain Sol!"); }
  }
  if (career.crowns.sol || career.endlessBest >= 5) {
    grant<RacketId>(career.unlockedRackets, "flame", "Racket Unlocked: Volcanic Legend");
    grant<HatId>(career.unlockedHats, "Hat_Captain", "Headgear Unlocked: Captain's Yacht Cap");
  }

  career.title = career.crowns.sol ? "Lagoon Legend"
    : career.cupsWon >= 1 ? "Cup Champion"
    : career.skill >= 1000 ? "Pier Pro"
    : career.skill >= 500 ? "Circuit Contender"
    : career.wins >= 1 ? "Club Challenger" : "Pier Rookie";
  return newly;
}

export function upgradeMedal(career: CareerState, drill: TrainingDrill, score: number): "none" | "bronze" | "silver" | "gold" {
  const [b, s, g] = MEDAL_CUTS[drill];
  const earned = score >= g ? "gold" : score >= s ? "silver" : score >= b ? "bronze" : "none";
  if (MEDAL_RANK[earned] > MEDAL_RANK[career.trainingMedals[drill]]) career.trainingMedals[drill] = earned;
  if (score > career.trainingBest[drill]) career.trainingBest[drill] = score;
  return earned;
}
