import {
  BUDDY_AVATAR, CAST, clamp, emptyMatchStats, G, L, lerp, makeSeededRng, NET, PRESETS, rand, SHOT, SVC, TOSS_VY, VENUES, WIN,
} from "../core/constants";
import type {
  AvatarConfig, BallState, BounceMark, CareerState, EndlessState, GameMode, GameState, MatchConfig, PlayerSlot, PlayerState,
  RGB, SeatKind, SettingsState, ShotIntent, ShotTag, SkyPreset, TournamentState, TrainingDrill, TrainingState, VenueId,
} from "../core/types";
import type { SoundEngine } from "../audio/soundEngine";
import type { TropicalMusicEngine } from "../audio/music";
import type { UmpireVoice } from "../audio/umpireVoice";
import type { InputController } from "../input/controls";
import { type NetHitState, physStep } from "../physics/ballPhysics";
import { launchBall, predictBall } from "../physics/solver";
import type { GameRenderer } from "../render/renderer";
import { chooseAIShot, getPartnerRival, previewAITelegraph } from "./ai";
import { computeSkillDelta, evaluateUnlocks, saveCareer, upgradeMedal } from "./career";
import { ReplaySystem } from "./replay";
import { applyPointToScore, checkLineProximity, courtHalfWidth, isDeuceSide, isInCourt, pointBannerText, serveBoxSign } from "./rules";
import { advanceEndless, createEndless, createTournament, recordTournamentResult, tournamentRoundName, tournamentVenueForRound } from "./tournament";
import { checkTrainingRingHit, createTrainingState, feedTrainingBall, spawnServeZone } from "./training";

interface EngineUiHooks {
  showMsg: (big: string, small: string, ms: number) => void;
  feedback: (label: string, detail?: string, isCrit?: boolean) => void;
  updateHud: () => void;
  updateTrainHud: () => void;
  updateTelemetry: (mph?: number, isRocket?: boolean) => void;
  updateServeMeter: (visible: boolean, pct: number) => void;
  updateServeMeter2?: (visible: boolean, pct: number) => void;
  feedback2?: (label: string, detail?: string, isCrit?: boolean) => void;
  setHint: () => void;
  showEnd: () => void;
  showTrainEnd: () => void;
  showTournamentBracket: (champion?: boolean) => void;
  showEndlessResult: () => void;
  updateReplayBanner: (visible: boolean, label?: string) => void;
  updateHawkEyeBanner: (visible: boolean, isIn?: boolean, distCm?: number, lineLabel?: string) => void;
  onNetEvent?: (e: { k: string; a: unknown[]; slot?: PlayerSlot; seq?: number }) => void;
  isNetRemoteClient?: () => boolean;
  isNetSpectator?: () => boolean;
  onNetGuestSwing?: (power: number, intent: ShotIntent) => void;
  getNetTeamNames?: () => [string, string];
  getNetSlotAvatars?: () => AvatarConfig[];
  getNetSeatKinds?: () => [SeatKind, SeatKind, SeatKind, SeatKind];
  getNetBotRivalId?: (slot: PlayerSlot) => string;
  setNetAimNext?: (who: "team0" | "team1") => void;
}

const NO_SWING = { connected: false, isServe: false, isToss: false };
const VALID_INTENTS: ShotIntent[] = ["drive", "slice", "lob", "drop"];
const FMT_LABELS: Record<MatchConfig["format"], [string, string]> = {
  "1game": ["1-Game Sprint", "1 Game"],
  "3games": ["First to 3 Games", "First to 3"],
  "6games": ["Full Set (6 Games)", "6-Game Set"],
};
const TRAIN_TITLES: Record<TrainingDrill, [string, string]> = {
  rings: ["Target Rings!", "Hit glowing rings · Build ×5.0 combo · 60s"],
  rally: ["Rally Endurance!", "Keep the accelerating rally alive · 3 lives"],
  serve: ["Serve & Return!", "Land serves & returns in the glowing zones · 60s"],
};

export function mkPlayer(slot: number, team: 0 | 1, role: "baseline" | "net", x: number, z: number, speed: number): PlayerState {
  return {
    slot, team, role, x, z, tx: x, tz: z, vx: 0, vz: 0, prevVx: 0, prevVz: 0, homeX: x, homeZ: z, run: 0, speed,
    swingT: 0, swingDur: 0.36, swingType: "fh", splitT: 0, tossArm: 0, lungeT: 0, lungeDir: 1, diveT: 0, diveDir: 1,
    telegraphT: 0, telegraphShot: null, emoteT: 0, emote: "win", tailAng: 0, react: 0, recover: 0, fatigue: 0,
    pending: null, aimTarget: null, squeakCd: 0, swingTrail: [], handedness: "right",
  };
}

export class GameEngine {
  public game: GameState;
  public ball: BallState;
  public players: PlayerState[];
  public crowd = { cheer: 0, hop: 0 };
  public netHit: NetHitState = { x: 0, y: 0.8, amp: 0, elapsed: 0 };
  public marks: BounceMark[] = [];
  public trail: Array<{ x: number; y: number; z: number }> = [];
  public nudge = { x: 0, z: 0 };
  public training: TrainingState = createTrainingState("rings");
  public tournament: TournamentState | null = null;
  public endless: EndlessState | null = null;
  public replay = new ReplaySystem();

  public netCtx: "local" | "remote" = "local";
  public netActorSlot: PlayerSlot = 0;
  public netActorSeq: number | undefined = undefined;
  public netPredictMode = false;
  public duoLastSwing = -9;
  public duoNudge = { x: 0, z: 0 };
  public duoAimNext: "team0" | "team1" | null = null;
  public lastMph = 0;
  public trophyCeremony = false;
  private pendingReplayLabel: string | null = null;
  private lastPointSnapshot = { isBig: false, label: "" };
  private _slotAvatars: AvatarConfig[] = [];
  private _visibleSlots = [true, true, false, false];
  private _rng: (a: number, b: number) => number = rand;

  constructor(
    public career: CareerState, public settings: SettingsState, public renderer: GameRenderer,
    public sfx: SoundEngine, public music: TropicalMusicEngine, public umpire: UmpireVoice,
    public input: InputController, public ui: EngineUiHooks,
  ) {
    let savedVenue: VenueId = "pier";
    try { const v = localStorage.getItem("lagoon-open-venue") as VenueId | null; if (v && VENUES[v]) savedVenue = v; } catch {}

    this.game = {
      mode: "match", phase: "title", paused: false,
      config: { discipline: "singles", format: "3games", venue: savedVenue, sky: "auto", oppId: "reef", oppPartnerId: "pippa", partnerId: "sunny" },
      pts: [0, 0], games: [0, 0], tiebreak: false, tbPts: [0, 0], server: 0, serverSlot: 0, faults: 0,
      timer: 0, tossT: 0, tossed: false, lastSwing: -9, now: 0, winner: -1, rally: 0, strokes: 0,
      hitstop: 0, slowMo: 0, lobArmed: false, lastSkillDelta: 0, newUnlocks: [], stats: emptyMatchStats(),
    };
    this.ball = {
      x: 0, y: -5, z: 0, vx: 0, vy: 0, vz: 0, w: { x: 0, y: 0, z: 0 }, rotX: 0, rotY: 0, rotZ: 0,
      visible: false, live: false, serve: false, netted: false, touched: null,
      lastHitter: -1, lastSlot: -1, bounceCount: 0, mph: 0, rocket: false, crit: false, shotTag: "drive", splashed: false,
    };
    this.players = [
      mkPlayer(0, 0, "baseline", 0.7, -0.4, 5.9), mkPlayer(1, 1, "baseline", -2.0, L + 0.8, 4.25),
      mkPlayer(2, 0, "net", -2.2, NET - 3.6, 5.6), mkPlayer(3, 1, "net", 2.2, NET + 3.6, 4.35),
    ];
  }

  public get you(): PlayerState { return this.players[0]; }
  public get cpu(): PlayerState { return this.players[1]; }
  public get partner(): PlayerState { return this.players[2]; }
  public get cpuPartner(): PlayerState { return this.players[3]; }
  private isDoubles(): boolean { return this.game.config.discipline === "doubles" && this.game.mode !== "training"; }
  private activeServerSlot(): PlayerSlot { return (this.isDoubles() ? this.game.serverSlot : this.game.server) as PlayerSlot; }

  public getActiveVenue() { return VENUES[this.game.config.venue] || VENUES.pier; }

  public setVenue(venueId: VenueId): void {
    if (!VENUES[venueId]) return;
    this.game.config.venue = venueId;
    try { localStorage.setItem("lagoon-open-venue", venueId); } catch {}
    this.updateLed();
    this.ui.updateHud();
  }

  public getActiveSkyPreset(): SkyPreset {
    if (this.settings.skyOverride !== "auto") return PRESETS[this.settings.skyOverride];
    if (this.game.config.sky !== "auto") return PRESETS[this.game.config.sky];
    return PRESETS[CAST[this.game.config.oppId]?.sky || this.getActiveVenue().defaultSky] || PRESETS.golden;
  }

  public getTeamNames(): [string, string] {
    if (this.game.mode === "net" && this.ui.getNetTeamNames) return this.ui.getNetTeamNames();
    const dbl = this.game.config.discipline === "doubles";
    if (this.game.mode === "duo") return dbl ? ["P1 + Partner", "P2 + Partner"] : ["P1", "P2"];
    const o = CAST[this.game.config.oppId] || CAST.reef;
    return dbl ? ["You + Partner", `${o.name} & ${(CAST[this.game.config.oppPartnerId] || getPartnerRival(o.id)).name}`] : ["You", o.name];
  }

  public getOppName(): string { return this.getTeamNames()[1]; }

  public getSlotAvatars(): AvatarConfig[] {
    const out = this._slotAvatars;
    if (this.game.mode === "net" && this.ui.getNetSlotAvatars) {
      const avs = this.ui.getNetSlotAvatars();
      for (let i = 0; i < 4; i++) out[i] = avs[i] || BUDDY_AVATAR;
    } else if (this.game.mode === "duo") {
      out[0] = this.career.avatar;
      out[1] = BUDDY_AVATAR;
      out[2] = (CAST[this.game.config.partnerId] || CAST.sunny).avatar;
      out[3] = (CAST[this.game.config.oppPartnerId] || CAST.pippa).avatar;
    } else {
      const opp = CAST[this.game.config.oppId] || CAST.reef;
      out[0] = this.career.avatar;
      out[1] = opp.avatar;
      out[2] = (CAST[this.game.config.partnerId] || CAST.sunny).avatar;
      out[3] = (CAST[this.game.config.oppPartnerId] || getPartnerRival(opp.id)).avatar;
    }
    out.length = 4;
    return out;
  }

  public isNetBotSlot(slot: PlayerSlot): boolean {
    return this.game.mode === "net" && this.ui.getNetSeatKinds?.()[slot] === "bot";
  }

  public isTeamDualControl(team: 0 | 1): boolean {
    if (!this.isDoubles()) return false;
    if (this.game.mode === "duo") return !this.settings.aiPartner;
    if (this.game.mode !== "net") return !this.settings.aiPartner && team === 0;
    const kinds = this.ui.getNetSeatKinds?.();
    return !kinds || kinds[team === 0 ? 2 : 3] === "dual";
  }

  /** Rotates the entire court state 180° so Team 1 (slots 1/3) can execute identical near-court rules. */
  public mirrorWorld(): void {
    const ps = this.players;
    [ps[0], ps[1]] = [ps[1], ps[0]];
    [ps[2], ps[3]] = [ps[3], ps[2]];
    for (let i = 0; i < 4; i++) {
      const p = ps[i];
      p.slot = i; p.team = (i % 2) as 0 | 1;
      p.x = -p.x; p.tx = -p.tx; p.homeX = -p.homeX;
      p.z = L - p.z; p.tz = L - p.tz; p.homeZ = L - p.homeZ;
      p.vx = -p.vx; p.vz = -p.vz; p.prevVx = -p.prevVx; p.prevVz = -p.prevVz;
      if (p.aimTarget) p.aimTarget = { x: -p.aimTarget.x, z: L - p.aimTarget.z };
    }
    const b = this.ball;
    b.x = -b.x; b.z = L - b.z; b.vx = -b.vx; b.vz = -b.vz;
    b.w = { x: -b.w.x, y: b.w.y, z: -b.w.z };
    if (b.lastHitter >= 0) b.lastHitter = 1 - b.lastHitter;
    if (b.lastSlot >= 0) b.lastSlot ^= 1;

    const g = this.game;
    g.server = (1 - g.server) as 0 | 1;
    g.serverSlot ^= 1;
    g.pts = [g.pts[1], g.pts[0]];
    g.tbPts = [g.tbPts[1], g.tbPts[0]];
    g.games = [g.games[1], g.games[0]];
    if (g.winner >= 0) g.winner = (1 - g.winner) as 0 | 1;
    for (const q of this.trail) { q.x = -q.x; q.z = L - q.z; }
    for (const m of this.marks) { m.x = -m.x; m.z = L - m.z; }
  }

  private withMirrored(fn: () => void): void {
    this.mirrorWorld();
    try { fn(); } finally { this.mirrorWorld(); }
  }

  public startDuo(config?: Partial<MatchConfig>): void {
    this.duoLastSwing = -9; this.duoNudge.x = this.duoNudge.z = 0; this.duoAimNext = null;
    this.startMatch(config, "duo");
    this.renderer.snapGameplayCam2(this.cpu);
    this.ui.showMsg("Split Screen 2P", `${FMT_LABELS[this.game.config.format][1]} · P1 serves first`, 1700);
  }

  public duoP2Swing(power: number, intent: ShotIntent = "drive"): void {
    if (this.game.mode !== "duo" || this.game.paused) return;
    const safeIntent: ShotIntent = VALID_INTENTS.includes(intent) ? intent : "drive";
    const { x: sx, z: sz } = this.nudge;
    const savedLastSwing = this.game.lastSwing, savedLob = this.game.lobArmed;
    this.withMirrored(() => {
      this.netCtx = "remote"; this.netActorSlot = 1; this.sfx.panFlip = -1;
      this.nudge.x = this.duoNudge.x; this.nudge.z = this.duoNudge.z;
      this.game.lastSwing = this.duoLastSwing; this.game.lobArmed = false;
      try {
        this.executeNearSlotSwing(0, clamp(power, 0, 1), safeIntent, { allowDualControl: this.isTeamDualControl(1) });
      } finally {
        this.duoLastSwing = this.game.lastSwing;
        this.game.lastSwing = savedLastSwing; this.game.lobArmed = savedLob;
        this.nudge.x = sx; this.nudge.z = sz;
        this.netCtx = "local"; this.netActorSlot = 0; this.sfx.panFlip = 1;
      }
    });
    this.ui.setHint();
  }

  public getVisibleSlots(): boolean[] {
    const v = this._visibleSlots;
    if (this.game.phase === "customizer") { v[0] = true; v[1] = v[2] = v[3] = false; }
    else if (this.game.mode === "training") { v[0] = true; v[1] = this.training.drill === "rally"; v[2] = v[3] = false; }
    else { v[0] = v[1] = true; v[2] = v[3] = this.game.config.discipline === "doubles"; }
    return v;
  }

  public placePlayer(p: PlayerState, x: number, z: number): void {
    p.x = p.tx = p.homeX = x; p.z = p.tz = p.homeZ = z;
    p.vx = p.vz = p.diveT = p.lungeT = p.telegraphT = 0;
    p.swingTrail.length = 0;
  }

  public startMatch(config?: Partial<MatchConfig>, mode: GameMode = "match"): void {
    this.sfx.init(); this.sfx.ui();
    this.trophyCeremony = false; this.replay.stopReplay(); this.replay.clearBuffer();
    if (config) Object.assign(this.game.config, config);
    if (!this.game.config.oppPartnerId || this.game.config.oppPartnerId === this.game.config.oppId) {
      this.game.config.oppPartnerId = getPartnerRival(this.game.config.oppId).id;
    }

    this.ball.mph = 0;
    Object.assign(this.game, {
      mode, paused: false, pts: [0, 0], games: [0, 0], tiebreak: false, tbPts: [0, 0],
      server: 0, serverSlot: 0, faults: 0, winner: -1, hitstop: 0, slowMo: 0, newUnlocks: [], stats: emptyMatchStats(),
    });
    this.setupPoint();
    this.renderer.snapGameplayCam(this.you);
    this.music.setMood("rally", 0);

    const title = mode === "tournament" && this.tournament
      ? `${tournamentRoundName(this.tournament.round)} · vs ${this.getOppName()}`
      : mode === "endless" && this.endless
      ? `Challenger #${this.endless.wins + 1} · ${this.getOppName()}`
      : `vs ${this.getOppName()}`;
    this.ui.showMsg(title, `${FMT_LABELS[this.game.config.format][0]} · ${this.getActiveVenue().name}`, 1750);
    this.umpire.announceCall("Play!");
  }

  public startTournament(discipline: MatchConfig["discipline"], format: MatchConfig["format"]): void {
    this.tournament = createTournament(discipline, format, this.game.config.venue, this.career);
    this.ui.showTournamentBracket(false);
  }

  public launchNextTournamentMatch(): void {
    if (!this.tournament?.active) return;
    const oppId = this.tournament.opponents[this.tournament.round];
    this.startMatch({
      discipline: this.tournament.discipline, format: this.tournament.format,
      venue: tournamentVenueForRound(this.tournament), oppId,
      oppPartnerId: getPartnerRival(oppId).id, partnerId: this.tournament.partnerId, sky: "auto",
    }, "tournament");
  }

  public startEndless(discipline: MatchConfig["discipline"]): void {
    this.endless = createEndless(discipline);
    this.startMatch({
      discipline, format: "1game", venue: "pier", oppId: this.endless.currentOpp,
      oppPartnerId: getPartnerRival(this.endless.currentOpp).id, sky: "auto",
    }, "endless");
  }

  public startTraining(drill: TrainingDrill): void {
    this.sfx.init(); this.sfx.ui();
    this.trophyCeremony = false; this.replay.stopReplay();
    this.game.mode = "training"; this.game.phase = "training"; this.game.paused = false;
    this.game.config.discipline = "singles";
    this.training = createTrainingState(drill);

    this.placePlayer(this.you, 0, -0.4);
    this.you.homeX = 0; this.you.homeZ = -0.5;
    if (drill === "rally") { this.placePlayer(this.cpu, 0, L + 0.6); this.cpu.speed = 6.2; }
    Object.assign(this.ball, { visible: false, live: false, splashed: false });
    this.trail.length = 0;

    if (drill === "serve") { this.game.phase = "serveReady"; this.game.server = 0; this.placePlayer(this.you, 0.7, -0.4); }
    this.renderer.snapGameplayCam(this.you);
    this.ui.updateTrainHud(); this.ui.setHint(); this.music.setMood("rally", 0);
    this.ui.showMsg(TRAIN_TITLES[drill][0], TRAIN_TITLES[drill][1], 1800);
  }

  public enterCustomizer(): void {
    this.trophyCeremony = false; this.replay.stopReplay();
    this.game.phase = "customizer"; this.game.paused = false; this.ball.visible = false;
    this.placePlayer(this.you, 0, NET - 2.6);
    this.renderer.cam.customizerYaw = 0.28;
    this.music.setMood("menu");
  }

  public setupPoint(): void {
    const d = isDeuceSide(this.game), o = CAST[this.game.config.oppId] || CAST.reef;
    const op = CAST[this.game.config.oppPartnerId] || getPartnerRival(o.id);
    const isNet = this.game.mode === "net", isDuo = this.game.mode === "duo", isDbl = this.isDoubles();
    const paceMult = this.game.mode === "endless" && this.endless ? this.endless.paceMult : 1;

    Object.assign(this.ball, {
      visible: false, live: false, serve: false, netted: false, touched: null,
      lastHitter: -1, lastSlot: -1, bounceCount: 0, rocket: false, crit: false, splashed: false,
    });
    this.trail.length = 0; this.game.rally = this.game.strokes = 0; this.game.lobArmed = false;
    this.replay.clearBuffer(); this.pendingReplayLabel = null;

    const avatars = this.getSlotAvatars();
    for (let i = 0; i < 4; i++) {
      const p = this.players[i];
      p.handedness = avatars[i].handedness;
      p.pending = p.aimTarget = p.telegraphShot = null;
      p.recover = p.fatigue = p.telegraphT = 0;
    }

    const seatKinds = isNet ? this.ui.getNetSeatKinds?.() : undefined;
    const botSpd = (s: PlayerSlot, fb: number) => CAST[this.ui.getNetBotRivalId?.(s) || ""]?.speed ?? fb;
    this.you.speed = 5.9;
    this.cpu.speed = isNet ? (seatKinds?.[1] === "bot" ? botSpd(1, 4.35) : 5.9) : isDuo ? 5.9 : o.speed * Math.min(1.25, paceMult);
    this.partner.speed = isNet ? (seatKinds?.[2] === "bot" ? botSpd(2, 4.45) : 5.9) : 5.65;
    this.cpuPartner.speed = isNet ? (seatKinds?.[3] === "bot" ? botSpd(3, 4.35) : 5.9) : isDuo ? 5.65 : op.speed * Math.min(1.22, paceMult);

    const srvSlot = this.activeServerSlot();
    const nearBase = isDbl && srvSlot === 2 ? this.partner : this.you;
    const nearNet = nearBase === this.you ? this.partner : this.you;
    const farBase = isDbl && srvSlot === 3 ? this.cpuPartner : this.cpu;
    const farNet = farBase === this.cpu ? this.cpuPartner : this.cpu;
    nearBase.role = farBase.role = "baseline";
    nearNet.role = farNet.role = "net";

    const sSign = d ? 1 : -1;
    const serverIsBot = isNet ? this.isNetBotSlot(srvSlot) : isDuo ? isDbl && srvSlot >= 2 && this.settings.aiPartner : this.game.server === 1;
    if (this.game.server === 0) {
      this.placePlayer(nearBase, sSign * 0.75, -0.4); this.placePlayer(farBase, -sSign * 2.3, L + 0.8);
    } else {
      this.placePlayer(farBase, -sSign * 0.75, L + 0.4); this.placePlayer(nearBase, sSign * 2.2, -0.85);
    }
    if (serverIsBot) {
      this.game.phase = "cpuServe"; this.game.timer = this.game.server === 0 ? 1.25 : 1.3; this.game.tossed = false;
    } else {
      this.game.phase = "serveReady";
    }
    if (isDbl) {
      this.placePlayer(nearNet, -sSign * 2.4, NET - 3.6);
      this.placePlayer(farNet, sSign * 2.4, NET + 3.6);
    }

    this.ui.updateHud(); this.ui.setHint(); this.ui.updateTelemetry(0, false); this.updateLed();
  }

  public applyJuiceCam(isCrit: boolean, isRocket: boolean, useCam2 = false): void {
    const c = useCam2 ? this.renderer.cam2 : this.renderer.cam;
    if (isRocket) { c.shake = 0.95; c.zoomPunch = 1.0; }
    else if (isCrit) { c.shake = 0.50; c.zoomPunch = 0.55; }
    else c.shake = Math.max(c.shake, 0.16);
  }

  private triggerImpactJuice(isCrit: boolean, isRocket: boolean, col: RGB): void {
    if (this.netCtx === "remote") {
      if (this.game.mode === "duo") this.applyJuiceCam(isCrit, isRocket, true);
      else this.ui.onNetEvent?.({ k: "juice", a: [isCrit, isRocket], slot: this.netActorSlot, seq: this.netActorSeq });
    } else this.applyJuiceCam(isCrit, isRocket, false);

    if (isRocket) {
      if (!this.netPredictMode) this.game.hitstop = 0.055;
      this.renderer.vfx.burstSparks(this.ball.x, this.ball.y, this.ball.z, [1, 0.94, 0.55], 38, 7.5, 0.11, 3.8);
    } else if (isCrit) {
      if (!this.netPredictMode) this.game.hitstop = 0.038;
      this.renderer.vfx.burstSparks(this.ball.x, this.ball.y, this.ball.z, col, 26, 6, 0.09, 3.2);
    } else {
      this.renderer.vfx.burstSparks(this.ball.x, this.ball.y, this.ball.z, col, 12, 3.8, 0.07, 2.2);
    }
  }

  private afterNearStrike(tx: number, reactMult = 1, isServe = false): void {
    const m = this.game.mode;
    if (m === "net" || m === "duo") {
      this.cpu.splitT = 0.24;
      if (this.game.config.discipline === "doubles") this.cpuPartner.splitT = 0.24;
      const tgt = (m === "net" ? this.netActorSlot % 2 === 1 : this.netActorSlot === 1) ? "team0" : "team1";
      if (m === "net") this.ui.setNetAimNext?.(tgt);
      else this.duoAimNext = tgt;
    } else if (m !== "training" || (!isServe && this.training.drill === "rally")) {
      this.assignFarPrediction(tx, reactMult);
    }
  }

  public humanSwing(power: number, intent: ShotIntent = "drive"): void {
    this.sfx.init();
    if (this.game.mode === "net") {
      if (this.ui.isNetSpectator?.()) return;
      if (this.ui.isNetRemoteClient?.()) { this.ui.onNetGuestSwing?.(power, intent); return; }
    }
    this.executeNearSlotSwing(0, power, intent, { allowDualControl: this.isTeamDualControl(0) });
  }

  public executeNearSlotSwing(
    localSlot: 0 | 2, power: number, intent: ShotIntent = "drive",
    opts?: { seed?: number; allowDualControl?: boolean; predictOnly?: boolean },
  ): { connected: boolean; isServe: boolean; isToss: boolean } {
    if (!opts?.predictOnly) {
      if (this.replay.active || this.replay.hawkeye.active) { this.skipBroadcastOverlay(); return NO_SWING; }
      if (this.game.paused) return NO_SWING;
    }

    const prevRng = this._rng, prevPredict = this.netPredictMode;
    this._rng = opts?.seed !== undefined ? makeSeededRng(opts.seed) : rand;
    this.netPredictMode = !!opts?.predictOnly;

    try {
      const ph = this.game.phase;
      if (ph === "title" || ph === "matchOver" || ph === "trainOver" || ph === "customizer") return NO_SWING;
      if (!opts?.predictOnly && this.game.now - this.game.lastSwing < 0.25) return NO_SWING;

      const isDbl = this.isDoubles(), dual = opts?.allowDualControl ?? this.isTeamDualControl(0);

      if (ph === "serveReady" || ph === "toss") {
        if (this.game.server !== 0) return NO_SWING;
        const expectedSrv = (isDbl ? this.game.serverSlot : 0) as 0 | 2;
        if (isDbl && !dual && expectedSrv !== localSlot) return NO_SWING;
        const serverP = this.players[expectedSrv] || this.you;
        this.game.lastSwing = this.game.now;

        if (ph === "serveReady") {
          const hand = serverP.handedness === "left" ? -1 : 1;
          Object.assign(this.ball, {
            x: serverP.x + 0.2 * hand, y: 1.55, z: serverP.z + 0.35, vx: 0, vy: TOSS_VY, vz: 0, w: { x: 0, y: 0, z: 0 },
            visible: true, live: false, netted: false, rocket: false, crit: false, splashed: false,
          });
          serverP.tossArm = 1; this.game.phase = "toss"; this.game.tossT = 0; this.ui.setHint();
          return { connected: true, isServe: false, isToss: true };
        }
        this.serveHit(serverP, power, intent);
        return { connected: true, isServe: true, isToss: false };
      }

      if (ph !== "rally" && ph !== "training") return NO_SWING;
      this.game.lastSwing = this.game.now;

      let hitter = this.players[localSlot] || this.you;
      if (isDbl && dual) {
        const d0 = Math.hypot(this.ball.x - this.you.x, this.ball.z - this.you.z);
        const d2 = Math.hypot(this.ball.x - this.partner.x, this.ball.z - this.partner.z);
        hitter = d2 < d0 - 0.15 ? this.partner : this.you;
      }

      const b = this.ball;
      const useLob = intent === "lob" || (this.game.lobArmed && intent !== "slice" && intent !== "drop");
      this.game.lobArmed = false; this.ui.updateTelemetry();

      if (!b.live || b.lastHitter !== 1 || (b.serve && b.bounceCount === 0 && b.z > NET)) {
        hitter.swingT = hitter.swingDur = 0.32; hitter.swingType = "fh";
        this.ui.feedback("Swing", "wait for the ball");
        return NO_SWING;
      }

      const dz = b.z - hitter.z, dx = b.x - hitter.x, absDx = Math.abs(dx);
      const isSmash = b.y >= 1.95 && b.z > NET - 4.8 && absDx < WIN.smash.diveX && dz <= WIN.smash.early && dz >= WIN.smash.late;
      const isVolley = !isSmash && b.bounceCount === 0 && hitter.z > NET - SVC - 0.8 && dz <= WIN.volley.early && dz >= WIN.volley.late && b.y >= WIN.volley.yLo && b.y <= WIN.volley.yHi;
      const shotKey: ShotTag = isSmash ? "smash" : isVolley ? "volley" : useLob ? "lob" : intent === "drop" ? "drop" : intent === "slice" ? "slice" : "drive";
      const win = isSmash ? WIN.smash : isVolley ? WIN.volley : useLob ? WIN.lob : intent === "drop" ? WIN.drop : WIN.ground;
      const volleyOk = b.bounceCount >= 1 || isVolley || isSmash || b.z > 4.2;
      const isDive = absDx > win.x && absDx <= win.diveX && dz <= win.early + 0.25 && dz >= win.late - 0.25 && b.y <= win.yHi && volleyOk && b.z <= NET - 0.25;

      if (!isDive && (b.z > NET - 0.25 || dz > win.early || dz < win.late || absDx > win.x || b.y > win.yHi || !volleyOk)) {
        hitter.swingT = hitter.swingDur = 0.32; hitter.swingType = dx <= 0 ? "fh" : "bh";
        if (b.vz < 0 && dz > win.early && dz < 9.5) this.ui.feedback("Too early", "let it come to you");
        else if (dz < win.late) this.ui.feedback("Too late", "swing sooner");
        return NO_SWING;
      }

      const hw = courtHalfWidth(this.game.config.discipline);
      const tau = clamp((dz - win.sweet) / (dz >= win.sweet ? win.early - win.sweet : win.sweet - win.late), -1, 1);
      const side = Math.sign(dx) || 1;
      const open = -Math.sign((this.game.mode === "training" ? 0 : this.cpu.x) || side);
      const aim = clamp(-side * tau * (0.38 + 0.62 * Math.abs(tau)) + clamp(0.55 * open + 0.35 * this.nudge.x, -1, 1) * (1 - Math.abs(tau)), -1, 1);

      const finalTag: ShotTag = isDive ? "lob" : shotKey;
      const sh = SHOT[finalTag];
      const depth = isDive ? this._rng(6.2, 8.6) : tau > 0 ? lerp(sh.depthSweet, sh.depthEarly, tau) : lerp(sh.depthSweet, sh.depthLate, -tau);
      const miss = isDive ? 0.35 : 0.06 + 0.16 * Math.abs(tau) * (1.05 - 0.28 * power);
      const tx = aim * (hw - 0.26) + this._rng(-miss, miss), tz = NET + depth + this._rng(-miss, miss);

      const cross = clamp(tau, 0, 1), line = clamp(-tau, 0, 1);
      const wantMph = sh.T ? 0 : ((sh.mphSweet || 80) * (1 - cross - line) + (sh.mphCross || 70) * cross + (sh.mphLine || 75) * line) * (0.76 + 0.28 * power);
      const isCrit = !isDive && (isSmash || (Math.abs(tau) < 0.26 && power >= 0.68));
      const hand = hitter.handedness === "left" ? -1 : 1, fore = dx * hand <= 0;

      hitter.swingDur = hitter.swingT = isSmash ? 0.44 : finalTag === "slice" || finalTag === "drop" ? 0.36 : 0.38;
      hitter.swingType = isDive ? "dive" : isSmash ? "smash" : finalTag === "drop" || finalTag === "slice" || finalTag === "lob" ? finalTag : fore ? "fh" : "bh";

      if (isDive) {
        hitter.diveT = 0.62; hitter.diveDir = -side; hitter.recover = 0.55; hitter.x += Math.sign(dx) * 0.65;
        this.sfx.dive(hitter.x);
        this.renderer.vfx.burstDust(hitter.x, hitter.z, 18, this.getActiveVenue().physics.dustColor);
      } else if (absDx > 1.35) { hitter.lungeT = 0.32; hitter.lungeDir = -side; }

      const mph = launchBall(b, tx, tz, {
        mph: wantMph, T: isDive ? 1.48 : sh.T, top: sh.top * (0.75 + 0.35 * power),
        side: sh.side * aim * hand, clear: isDive ? 2.1 : sh.clear, crit: isCrit, tag: finalTag,
      });
      this.trail.length = 0; this.lastMph = mph; b.lastHitter = 0; b.lastSlot = hitter.slot; b.serve = false;

      if (!opts?.predictOnly) {
        this.game.rally++; this.game.strokes++;
        if (this.game.rally > this.game.stats.longestRally) this.game.stats.longestRally = this.game.rally;
        if (this.game.rally > this.career.longestRally && this.netCtx === "local") { this.career.longestRally = this.game.rally; saveCareer(this.career); }
        if (this.game.rally >= 7 && this.game.rally % 4 === 3) { this.sfx.crowdGasp(); this.crowd.cheer = Math.max(this.crowd.cheer, 0.38); }
        if (this.game.mode === "training" && this.training.drill === "rally") {
          this.training.rallyStreak++; this.training.score = Math.max(this.training.score, this.training.rallyStreak);
          this.ui.updateTrainHud();
        }
      }

      this.sfx.hit(isDive ? 0.55 : power, isSmash ? "smash" : finalTag, b.x);
      this.rumbleHit(isSmash ? 130 : isDive ? 95 : isCrit ? 78 : finalTag === "drop" ? 28 : 52);
      const sparkCol: RGB = finalTag === "drop" ? [0.65, 1, 0.72] : finalTag === "slice" ? [0.45, 0.96, 1] : isSmash ? [1, 0.86, 0.28] : [1, 0.68, 0.24];
      this.triggerImpactJuice(isCrit, false, sparkCol);
      if (isSmash && !opts?.predictOnly) this.lastPointSnapshot = { isBig: true, label: "SMASH REPLAY" };

      const label = isDive ? "DIVE SAVE!" : isSmash ? "SMASH!" : isVolley ? "VOLLEY!" : finalTag === "drop" ? "DROP SHOT!" : useLob ? "LOB!"
        : Math.abs(tau) < 0.26 ? (isCrit ? "PERFECT!" : "Clean") : tau > 0 ? "Early · Cross" : "Late · Line";
      const sub = finalTag === "drop" ? "feather touch" : finalTag === "slice" ? "slice" : finalTag === "lob" ? "high arc" : fore ? "forehand" : "backhand";
      this.ui.feedback(label, `${Math.round(mph)} MPH · ${sub}`, isCrit || isSmash || isDive);
      this.ui.updateTelemetry(mph, false); this.updateLed();
      if (!opts?.predictOnly) this.afterNearStrike(tx, 1, false);
      return { connected: true, isServe: false, isToss: false };
    } finally {
      this._rng = prevRng; this.netPredictMode = prevPredict;
    }
  }

  private serveHit(serverP: PlayerState, power: number, intent: ShotIntent): void {
    const dtA = Math.abs(this.game.tossT - TOSS_VY / G);
    const isRocket = dtA <= 0.075 && power >= 0.56 && intent !== "slice", isSlice = intent === "slice";
    const tq = isRocket ? 1 : clamp(1 - Math.max(0, dtA - 0.075) / 0.32, 0, 1);
    const targetMph = isRocket ? 126 + 8 * (1 - dtA / 0.075) + 4 * clamp((power - 0.56) / 0.44, 0, 1)
      : dtA > 0.36 ? 64 + 14 * power : 78 + 34 * tq * (0.55 + 0.45 * power);

    const s = this.game.mode === "training" && this.training.serveTarget ? Math.sign(this.training.serveTarget.x || 1) : serveBoxSign(this.game);
    const e = 1 - tq;
    const tx = s * this._rng(0.75, 3.25) + e * this._rng(-1, 1) * 2.1;
    const tz = NET + SVC * (0.48 + 0.42 * power) + e * this._rng(-1, 1.15) * 2.6;
    const hand = serverP.handedness === "left" ? -1 : 1;

    serverP.swingDur = serverP.swingT = 0.42; serverP.swingType = "serve";
    const mph = launchBall(this.ball, tx, tz, {
      mph: targetMph, top: isSlice ? -85 : isRocket ? 115 : 80, side: (isSlice ? -210 : 55) * s * hand,
      clear: isRocket ? 0.14 : 0.2, rocket: isRocket, crit: isRocket || tq > 0.82, tag: isSlice ? "slice" : "drive",
    });
    this.trail.length = 0; this.lastMph = mph;
    Object.assign(this.ball, { serve: true, lastHitter: 0, lastSlot: serverP.slot });
    this.game.phase = this.game.mode === "training" ? "training" : "rally";
    this.game.strokes = this.game.rally = 1;
    this.ui.setHint();

    const rMph = Math.round(mph);
    if (!this.netPredictMode && this.netCtx === "local") {
      if (rMph > this.game.stats.fastestServe) this.game.stats.fastestServe = rMph;
      if (rMph > this.career.fastestServe) { this.career.fastestServe = rMph; saveCareer(this.career); }
    }

    this.sfx.hit(isRocket ? 1 : power, isRocket ? "rocket" : isSlice ? "slice" : "drive", this.ball.x);
    this.rumbleHit(isRocket ? 135 : 70);
    this.triggerImpactJuice(tq > 0.8, isRocket, isRocket ? [1, 0.96, 0.65] : [1, 0.8, 0.3]);
    this.ui.feedback(isRocket ? "ROCKET SERVE!" : tq > 0.78 ? "Clean Serve" : tq > 0.42 ? "Off the toss" : "Mistimed", `${rMph} MPH${isSlice ? " · slice" : ""}`, isRocket);
    this.ui.updateTelemetry(mph, isRocket); this.updateLed();
    if (!this.netPredictMode) this.afterNearStrike(tx, isRocket ? 1.18 : 0.65, true);
  }

  private assignFarPrediction(tx: number, reactMult = 1): void {
    const rival = CAST[this.game.config.oppId] || CAST.reef;
    this.cpu.splitT = 0.24;
    this.cpu.pending = predictBall(this.ball, false, this.getActiveVenue());
    this.cpu.react = this.game.mode === "training" ? 0.04 : rival.react * reactMult;
    if (Math.abs(tx) > 3.2) { this.cpu.recover = 0.34; this.cpu.fatigue = Math.min(1, this.cpu.fatigue + 0.14); }
    if (this.game.config.discipline === "doubles") {
      this.cpuPartner.splitT = 0.24;
      this.cpuPartner.pending = predictBall(this.ball, false, this.getActiveVenue(), true, this.cpuPartner.z);
      this.cpuPartner.react = rival.react * 0.85;
    }
  }

  private cpuServe(): void {
    const isDbl = this.isDoubles(), srvSlot = this.activeServerSlot();
    const srvP = this.players[srvSlot] || this.cpu, isNear = srvP.team === 0;
    const o = CAST[(this.game.mode === "net" ? this.ui.getNetBotRivalId?.(srvSlot) : undefined) || this.game.config.oppId] || CAST.reef;
    const s = serveBoxSign(this.game);
    let tx = s * rand(0.7, 3.45), tz = isNear ? NET + rand(3.5, 6) : NET - rand(3.5, 6);
    if (Math.random() < o.err * 0.65) {
      if (Math.random() < 0.6) tz = isNear ? NET + rand(6.6, 7.6) : NET - rand(6.6, 7.6);
      else tx = s * rand(4.3, 5);
    }
    srvP.swingDur = srvP.swingT = 0.4; srvP.swingType = "serve";
    const paceMult = this.game.mode === "endless" && this.endless ? this.endless.paceMult : 1;
    const mph = launchBall(this.ball, tx, tz, {
      mph: (80 + o.tier * 6.5) * Math.min(1.18, paceMult), top: 75 + o.tier * 12,
      side: 45 * s * (srvP.handedness === "left" ? -1 : 1), clear: 0.2, tag: "drive",
    });
    this.trail.length = 0; this.lastMph = mph;
    Object.assign(this.ball, { serve: true, lastHitter: srvP.team, lastSlot: srvP.slot });
    this.game.phase = "rally"; this.game.strokes = this.game.rally = 1;
    this.ui.setHint(); this.sfx.hit(0.75, "drive", this.ball.x); this.ui.updateTelemetry(mph, false);
    if (isNear) {
      this.cpu.splitT = 0.24; if (isDbl) this.cpuPartner.splitT = 0.24;
      if (this.game.mode === "net") this.ui.setNetAimNext?.("team1"); else this.assignFarPrediction(tx);
    } else {
      this.you.splitT = 0.24; if (isDbl) this.partner.splitT = 0.24;
      this.aimNearTeam();
    }
  }

  public aimNearTeam(): void {
    const venue = this.getActiveVenue(), isDbl = this.isDoubles();
    const baseP = isDbl && this.partner.role === "baseline" ? this.partner : this.you;
    const netP = baseP === this.you ? this.partner : this.you;
    const t = predictBall(this.ball, true, venue, baseP.homeZ > NET - SVC - 0.5, baseP.homeZ);

    if (!isDbl) {
      baseP.aimTarget = { x: t.bx, z: t.bz };
      baseP.tx = lerp(baseP.homeX, clamp(t.x - 0.48 * (baseP.handedness === "left" ? -1 : 1), -6.5, 6.5), 0.84);
      baseP.tz = lerp(baseP.homeZ, clamp(t.z, -1.75, NET - 1), 0.84);
      return;
    }

    const netT = predictBall(this.ball, true, venue, true, netP.homeZ);
    if (netT.volley && Math.abs(netT.x - netP.x) < 3.4 && this.ball.y < 2.4) {
      netP.aimTarget = { x: netT.bx, z: netT.bz };
      netP.tx = clamp(netT.x, -5.6, 5.6); netP.tz = clamp(netT.z, NET - 5.2, NET - 1.1);
      baseP.aimTarget = { x: t.bx, z: t.bz };
      baseP.tx = clamp(t.x * 0.65, -5.2, 5.2); baseP.tz = clamp(t.z, -1.6, NET - 4);
    } else {
      baseP.aimTarget = { x: t.bx, z: t.bz };
      baseP.tx = lerp(baseP.homeX, clamp(t.x - 0.45, -6.4, 6.4), 0.84);
      baseP.tz = lerp(baseP.homeZ, clamp(t.z, -1.75, NET - 1.2), 0.84);
      netP.aimTarget = null; netP.tx = clamp(-Math.sign(t.x || 1) * 2.1, -4.6, 4.6); netP.tz = NET - 3.6;
    }
  }

  private cpuTry(): void {
    const b = this.ball;
    if (!b.live) return;
    const isNet = this.game.mode === "net", isDbl = this.isDoubles();

    if (isDbl && b.lastHitter === 1 && (isNet ? this.isNetBotSlot(2) : this.settings.aiPartner)) {
      const p = this.partner;
      const ready = (p.z > NET - 5.2 && b.bounceCount === 0 && b.z < NET - 0.4 && b.y < 2.25)
        || (p.role === "baseline" && !b.serve && b.bounceCount === 1 && b.z < NET);
      if (ready && Math.abs(b.x - p.x) < 1.25 && Math.abs(b.z - p.z) < 0.78 && b.y < 2.55) {
        const rival = CAST[(isNet ? this.ui.getNetBotRivalId?.(2) : this.game.config.partnerId) || "sunny"] || CAST.sunny;
        const dec = chooseAIShot(p, rival, b, this.cpu, "doubles", this.game.rally, 1, true);
        p.swingDur = p.swingT = 0.36;
        p.swingType = dec.tag === "smash" || dec.tag === "slice" ? dec.tag : b.x - p.x <= 0 ? "fh" : "bh";
        const mph = launchBall(b, dec.tx, dec.tz, { T: dec.T, top: dec.top, side: dec.side, clear: dec.clear, tag: dec.tag });
        this.trail.length = 0; this.lastMph = mph; b.lastHitter = 0; b.lastSlot = 2; b.serve = false;
        this.game.rally++; this.game.strokes++;
        this.sfx.hit(0.74, dec.tag, b.x); this.ui.feedback("PARTNER SHOT!", `${Math.round(mph)} MPH`);
        this.ui.updateTelemetry(mph, false); this.updateLed();
        if (isNet) this.ui.setNetAimNext?.("team1"); else this.assignFarPrediction(dec.tx);
        return;
      }
    }

    if (b.lastHitter !== 0) return;
    const isAiMode = this.game.mode === "match" || this.game.mode === "tournament" || this.game.mode === "endless"
      || (this.game.mode === "training" && this.training.drill === "rally");
    const farCands: PlayerState[] = [];
    if (isNet) { if (isDbl && this.isNetBotSlot(3)) farCands.push(this.cpuPartner); if (this.isNetBotSlot(1)) farCands.push(this.cpu); }
    else if (this.game.mode === "duo") { if (isDbl && this.settings.aiPartner) farCands.push(this.cpuPartner); }
    else if (isAiMode) { if (isDbl) farCands.push(this.cpuPartner); farCands.push(this.cpu); }
    if (!farCands.length) return;

    const paceMult = this.game.mode === "endless" && this.endless ? this.endless.paceMult : 1;
    for (const f of farCands) {
      const rival = isNet ? CAST[this.ui.getNetBotRivalId?.(f.slot as PlayerSlot) || "reef"] || CAST.reef
        : f.slot === 3 ? CAST[this.game.config.oppPartnerId] || getPartnerRival(this.game.config.oppId)
        : CAST[this.game.config.oppId] || CAST.reef;

      previewAITelegraph(f, rival, b, this.you);
      const atNet = f.z < NET + 5.2 && b.bounceCount === 0 && b.z > NET + 0.4 && b.y < 2.25;
      if (!atNet && (b.serve || b.bounceCount !== 1)) continue;

      const reach = (f.recover > 0 && Math.abs(b.x - f.x) > 1.2 ? rival.reach * 0.62 : rival.reach) * (this.game.mode === "training" ? 1.55 : 1);
      if (Math.abs(b.x - f.x) >= reach || Math.abs(b.z - f.z) >= 0.74 || b.y >= 2.65) continue;

      if (this.game.mode === "training" && this.training.drill === "rally") {
        f.swingDur = f.swingT = 0.36; f.swingType = b.x - f.x <= 0 ? "fh" : "bh";
        const mph = launchBall(b, rand(-2.8, 2.8), rand(0.9, 4.1), {
          T: Math.max(0.72, 1.16 - Math.min(0.42, this.training.rallyStreak * 0.018)),
          top: 140 + this.training.rallyStreak * 6, side: rand(-80, 80), clear: 0.28, tag: "drive",
        });
        this.trail.length = 0; b.lastHitter = 1; b.lastSlot = 1;
        this.sfx.hit(0.68, "drive", b.x); this.ui.updateTelemetry(mph, false); this.aimNearTeam();
        f.tx = 0; f.tz = L + 0.6; f.pending = null;
        return;
      }

      const dec = chooseAIShot(f, rival, b, this.you, this.game.config.discipline, this.game.rally, paceMult, false);
      f.swingDur = f.swingT = 0.36; f.telegraphT = 0;
      const hand = f.handedness === "left" ? -1 : 1;
      f.swingType = dec.tag === "drop" || dec.tag === "slice" || dec.tag === "smash" ? dec.tag : (b.x - f.x) * hand <= 0 ? "fh" : "bh";

      const mph = launchBall(b, dec.tx, dec.tz, { T: dec.T, top: dec.top, side: dec.side, clear: dec.clear, tag: dec.tag });
      this.trail.length = 0; this.lastMph = mph; b.lastHitter = 1; b.lastSlot = f.slot; b.serve = false;
      this.game.rally++; this.game.strokes++;
      this.sfx.hit(0.7, dec.tag, b.x); this.ui.updateTelemetry(mph, false); this.updateLed();
      this.you.splitT = 0.24; if (isDbl) this.partner.splitT = 0.24;
      this.aimNearTeam();
      if (f.role === "baseline") { f.tx = 0; f.tz = rival.rush > 0.5 && Math.random() < 0.42 ? NET + 3.4 : L + 0.75; }
      else { f.tx = clamp(-Math.sign(dec.tx || 1) * 2.2, -4.4, 4.4); f.tz = NET + 3.5; }
      f.pending = null;
      return;
    }
  }

  private onBounce(): void {
    const b = this.ball, venue = this.getActiveVenue();
    this.sfx.bounce(Math.hypot(b.vx, b.vy, b.vz), b.x, venue.physics);
    this.renderer.vfx.burstDust(b.x, b.z, venue.id === "cove" ? 14 : 8, venue.physics.dustColor);
    if (!b.live) return;

    if (this.game.mode === "training") { this.onTrainingBounce(); return; }

    const near = b.z < NET, hitter = b.lastHitter as 0 | 1, recv = (1 - hitter) as 0 | 1, disc = this.game.config.discipline;
    if (b.serve) {
      const check = checkLineProximity(b.x, b.z, near, true, disc, this.game);
      this.marks.push({ x: b.x, z: b.z, out: !check.isIn, age: 0 });
      if (b.netted && check.isIn) {
        b.live = false; this.ui.showMsg("Let", "Take that serve again", 1100);
        this.umpire.announceCall("Let. First serve."); this.sfx.crowdGasp();
        if (this.game.mode === "net") this.ui.onNetEvent?.({ k: "msg", a: ["Let", "Take that serve again", 1100] });
        this.game.phase = "between"; this.game.timer = 1.2;
        return;
      }
      if (!check.isIn) { this.triggerCloseHawkEye(check, b.x, b.z); this.fault(); return; }
      b.serve = false; b.bounceCount = 1;
      return;
    }

    if (near !== (recv === 0)) {
      this.marks.push({ x: b.x, z: b.z, out: true, age: 0 });
      this.pointTo(recv, b.netted ? "Into the net" : "Fell short");
      return;
    }
    if (++b.bounceCount === 1) {
      const check = checkLineProximity(b.x, b.z, near, false, disc, this.game);
      this.marks.push({ x: b.x, z: b.z, out: !check.isIn, age: 0 });
      if (!check.isIn) { this.triggerCloseHawkEye(check, b.x, b.z); this.pointTo(recv, "Out!"); }
    } else {
      this.pointTo(hitter, hitter === 0 ? "Winner!" : "Too quick");
    }
  }

  private onTrainingBounce(): void {
    const b = this.ball, t = this.training;
    b.bounceCount++;
    if (t.drill === "rings") {
      if (b.lastHitter === 1 && b.bounceCount >= 2) { t.combo = 0; b.live = false; this.ui.updateTrainHud(); this.ui.feedback("Missed ball", "combo reset"); }
      if (b.lastHitter === 0 && b.bounceCount >= 1) { this.marks.push({ x: b.x, z: b.z, out: !isInCourt(b.x, b.z, false), age: 0 }); b.live = false; }
      return;
    }
    if (t.drill === "rally") {
      if (b.lastHitter === 0 && b.bounceCount === 1) {
        const ok = isInCourt(b.x, b.z, false);
        this.marks.push({ x: b.x, z: b.z, out: !ok, age: 0 });
        if (!ok || b.z < NET) this.loseRallyLife("Out!");
      } else if (b.lastHitter === 1 && b.bounceCount >= 2) this.loseRallyLife("Missed!");
      return;
    }
    const resetServeDrill = (nextServe: boolean) => {
      spawnServeZone(t, nextServe);
      this.game.phase = nextServe ? "serveReady" : "training";
      this.placePlayer(this.you, nextServe ? 0.7 : 0, nextServe ? -0.4 : -0.7);
      if (!nextServe) t.feedT = 0.8;
      this.ui.updateTrainHud(); this.ui.setHint();
    };
    if (b.lastHitter === 0 && b.bounceCount === 1) {
      const tgt = t.serveTarget, ok = !!tgt && Math.hypot(b.x - tgt.x, b.z - tgt.z) <= tgt.r + 0.35;
      this.marks.push({ x: b.x, z: b.z, out: !ok, age: 0 }); b.live = false;
      if (ok && tgt) {
        t.combo++;
        const mul = Math.min(5, 1 + 0.25 * (t.combo - 1)), pts = Math.round((b.rocket ? 350 : 180) * mul);
        t.score += pts;
        this.renderer.vfx.burstSparks(b.x, 0.2, b.z, [0.24, 0.96, 0.88], 28, 6, 0.09, 3.2);
        this.sfx.ring(t.combo, b.rocket);
        this.ui.feedback(b.rocket ? `ROCKET BULLSEYE! +${pts}` : `BULLSEYE! +${pts}`, `×${mul.toFixed(2)}`, true);
      } else { t.combo = 0; this.ui.feedback("Missed Zone", "keep swinging"); }
      resetServeDrill(!t.serveTarget?.isServe);
    } else if (b.lastHitter === 1 && b.bounceCount >= 2) {
      b.live = false; t.combo = 0; this.ui.feedback("Ace got past you", "next serve!");
      resetServeDrill(true);
    }
  }

  private triggerCloseHawkEye(check: ReturnType<typeof checkLineProximity>, x: number, z: number): void {
    if (this.game.mode === "net" || !check.isCloseCall) return;
    this.replay.triggerHawkEye(x, z, check.isIn, check.distMeters, check.lineLabel);
    this.sfx.hawkeye(check.isIn);
    this.ui.updateHawkEyeBanner(true, check.isIn, this.replay.hawkeye.distCm, check.lineLabel);
  }

  private loseRallyLife(msg: string): void {
    this.ball.live = false; this.training.lives--; this.training.rallyStreak = 0;
    this.sfx.crowdGasp(); this.ui.feedback(msg, `${this.training.lives} lives left`); this.ui.updateTrainHud();
    if (this.training.lives <= 0) this.finishTraining(); else this.training.feedT = 1.1;
  }

  private finishTraining(): void {
    this.game.phase = "trainOver"; this.ball.visible = false;
    const earned = upgradeMedal(this.career, this.training.drill, this.training.score);
    this.game.newUnlocks = evaluateUnlocks(this.career); saveCareer(this.career);
    this.music.setMood("victory");
    if (earned !== "none") this.sfx.point(true, true, false);
    this.ui.showTrainEnd();
  }

  private fault(): void {
    this.game.faults++; this.ball.live = false;
    if (this.game.faults >= 2) { this.pointTo((1 - this.game.server) as 0 | 1, "Double fault"); return; }
    this.ui.showMsg("Fault", "Second serve", 1150);
    this.umpire.announceCall("Fault. Second serve.");
    if (this.game.mode === "net") this.ui.onNetEvent?.({ k: "msg", a: ["Fault", "Second serve", 1150] });
    this.sfx.crowdGasp();
    this.game.phase = "between"; this.game.timer = this.replay.hawkeye.active ? 2.35 : 1.25;
    this.ui.setHint();
  }

  public pointTo(w: 0 | 1, reason: string): void {
    this.ball.live = false; this.game.faults = 0;
    const o = CAST[this.game.config.oppId] || CAST.reef;
    const isNet = this.game.mode === "net", isPvp = isNet || this.game.mode === "duo";
    if (this.game.strokes === 1 && w === this.game.server && (isPvp || this.game.server === 0)) {
      reason = "ACE!";
      if (w === 0) { this.game.stats.aces++; if (!isPvp) this.career.aces++; }
      this.lastPointSnapshot = { isBig: true, label: "ACE REPLAY" };
    } else if (this.ball.touched === "cord" && (isPvp || w === 0)) reason = "Net cord!";
    if (w === 0 && (reason === "Winner!" || reason === "ACE!" || reason === "Net cord!")) this.game.stats.winners++;

    const { isGame, isMatch, snapshotPts, snapshotTb, snapshotServer } = applyPointToScore(this.game, w);
    if (isMatch) { this.game.slowMo = 0.72; this.lastPointSnapshot = { isBig: true, label: "MATCH POINT REPLAY" }; }
    if (isMatch && !isPvp) {
      const delta = computeSkillDelta(this.career, w === 0, o, {
        gamesFor: this.game.games[0], gamesAgainst: this.game.games[1], aces: this.game.stats.aces, streakBefore: this.career.streak,
      });
      this.game.lastSkillDelta = delta;
      this.career.skill = clamp(this.career.skill + delta, 0, 2000);
      if (w === 0) { this.career.wins++; this.career.bestStreak = Math.max(this.career.bestStreak, ++this.career.streak); this.career.crowns[o.id] = true; }
      else { this.career.losses++; this.career.streak = 0; }
      this.game.newUnlocks = evaluateUnlocks(this.career); saveCareer(this.career);
    }

    const [big, sub] = pointBannerText(w, reason, isGame, isMatch, snapshotPts, snapshotServer, this.getOppName(), snapshotTb);
    if (isNet) this.ui.onNetEvent?.({ k: "pt", a: [w, reason, isGame, isMatch, snapshotPts, snapshotServer, snapshotTb] });

    const [winP, loseP] = w === 0 ? [[this.you, this.partner], [this.cpu, this.cpuPartner]] : [[this.cpu, this.cpuPartner], [this.you, this.partner]];
    for (const p of winP) { p.emote = "win"; p.emoteT = 1.4; }
    for (const p of loseP) { p.emote = "lose"; p.emoteT = 1.4; }

    const bigEvent = isMatch || isGame || reason === "ACE!", pat = isGame ? [85, 55, 85] : [65];
    const dbl = this.game.config.discipline === "doubles";
    if (w === 0) {
      this.crowd.cheer = bigEvent ? 1 : 0.58; this.crowd.hop = 0;
      this.input.rumblePattern(pat);
      if (isNet && dbl) this.ui.onNetEvent?.({ k: "rumP", a: [pat], slot: 2 });
    } else {
      this.crowd.cheer = isPvp ? (bigEvent ? 1 : 0.55) : 0.25;
      if (isNet) {
        this.ui.onNetEvent?.({ k: "rumP", a: [pat], slot: 1 });
        if (dbl) this.ui.onNetEvent?.({ k: "rumP", a: [pat], slot: 3 });
      }
    }
    if ((w === 0 || isPvp) && bigEvent) {
      const lead = w === 0 ? this.you : this.cpu, dz = w === 0 ? 1 : -1;
      this.renderer.vfx.burstConfetti(lead.x, isMatch ? 1.5 : 1.8, lead.z + dz * (isMatch ? 2 : 1.5), isMatch ? 100 : 48);
    }

    this.ui.showMsg(big, sub, isMatch ? 2500 : 1800);
    this.sfx.point(w === 0, isGame, isMatch);
    this.umpire.announcePoint(big, sub, isMatch);
    if (isMatch) this.music.setMood("victory"); else if (isGame) this.music.setMood("transition");
    if (!isPvp && this.lastPointSnapshot.isBig && !this.replay.hawkeye.active) this.pendingReplayLabel = this.lastPointSnapshot.label;
    this.lastPointSnapshot = { isBig: false, label: "" };

    this.game.phase = "pointOver";
    this.game.timer = isMatch ? 2.4 : this.replay.hawkeye.active ? 2.45 : 1.85;
    this.ui.updateHud(); this.ui.setHint(); this.updateLed();
  }

  public skipBroadcastOverlay(): boolean {
    if (!this.replay.skipAny()) return false;
    this.ui.updateReplayBanner(false); this.ui.updateHawkEyeBanner(false);
    this.music.setMood(this.game.phase === "matchOver" ? "victory" : "rally");
    return true;
  }

  private rumbleHit(ms: number): void {
    if (this.netCtx === "remote") this.ui.onNetEvent?.({ k: "rum", a: [ms], slot: this.netActorSlot, seq: this.netActorSeq });
    else this.input.rumble(ms);
  }

  public updateLed(): void {
    const [t0, t1] = this.getTeamNames();
    this.renderer.courtLife.updateLedScoreboard(this.game, t0, t1, this.lastMph, this.training.score, this.training.time);
    this.renderer.venues.updateClassicBoards(this.game, t0, t1, this.lastMph, this.training.score, this.training.time);
  }

  public movePlayer(p: PlayerState, dt: number): void {
    p.prevVx = p.vx; p.prevVz = p.vz;
    const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz);
    const step = Math.min(d, p.speed * (p.diveT > 0 ? 0.25 : p.recover > 0 ? 0.72 : 1) * dt);
    if (d > 0.01) {
      const inv = 1 / d, vScale = step / Math.max(dt, 1e-4);
      p.vx = dx * inv * vScale; p.vz = dz * inv * vScale;
      p.x += dx * inv * step; p.z += dz * inv * step;
    } else { p.vx *= 0.8; p.vz *= 0.8; }

    p.squeakCd = Math.max(0, p.squeakCd - dt);
    const sp = Math.hypot(p.vx, p.vz), psp = Math.hypot(p.prevVx, p.prevVz);
    if (p.squeakCd <= 0 && sp > 2.4 && psp > 2.4 && (p.vx * p.prevVx + p.vz * p.prevVz) / (sp * psp) < 0.25) {
      const venue = this.getActiveVenue(), isClay = venue.id === "cove";
      if (isClay) this.sfx.slide(p.x); else this.sfx.squeak(p.x);
      this.renderer.vfx.burstDust(p.x, p.z, isClay ? 10 : 5, venue.physics.dustColor);
      p.squeakCd = 0.45;
    }
  }

  public applyNudgeForSlot(slot: 0 | 2, nx: number, nz: number, dt: number): void {
    if (this.game.phase !== "rally" && this.game.phase !== "training") return;
    const p = this.players[slot] || this.you, isNetRole = p.role === "net";
    p.homeX = clamp(p.homeX + nx * 3.4 * dt, -5.6, 5.6);
    p.homeZ = clamp(p.homeZ + nz * 3.8 * dt, isNetRole ? NET - 6.2 : -1.6, isNetRole ? NET - 1.05 : NET - 1.15);
    if (!this.ball.live || this.ball.lastHitter !== 1) {
      const a = clamp(dt * 4.5, 0, 1);
      p.tx = lerp(p.tx, p.homeX, a); p.tz = lerp(p.tz, p.homeZ, a);
    }
  }

  public applyNudgeMove(dt: number): void { this.applyNudgeForSlot(0, this.nudge.x, this.nudge.z, dt); }

  public update(rawDt: number): void {
    if (this.game.paused) return;
    if (this.replay.hawkeye.active) {
      if (!this.replay.stepHawkEye(rawDt)) this.ui.updateHawkEyeBanner(false);
      this.renderer.vfx.updateParticles(rawDt * 0.4, this.getActiveVenue().waterY);
      this.renderer.updateCamera(rawDt, this.game, this.you, this.ball, this.replay, this.trophyCeremony);
      return;
    }
    if (this.replay.active) { this.stepReplayPlayback(rawDt); return; }
    if (this.game.hitstop > 0) {
      this.game.hitstop -= rawDt;
      this.renderer.cam.shake = Math.max(0, this.renderer.cam.shake - rawDt * 1.8);
      return;
    }

    const dt = this.game.slowMo > 0 ? ((this.game.slowMo -= rawDt), rawDt * 0.38) : rawDt;
    const venue = this.getActiveVenue();
    this.sfx.tickAmbiance(dt, venue.isCoastal);
    if (this.netHit.amp > 0.001) { this.netHit.elapsed += dt; this.netHit.amp *= Math.exp(-dt * 4.2); }
    this.crowd.cheer = Math.max(0, this.crowd.cheer - dt * 0.35);
    this.crowd.hop += dt * 11;

    const [nx, nz] = this.input.readNudge(), na = clamp(dt * 12, 0, 1);
    this.nudge.x = lerp(this.nudge.x, nx, na); this.nudge.z = lerp(this.nudge.z, nz, na);
    this.applyNudgeMove(dt);

    if (this.game.mode === "duo") {
      const [nx2, nz2] = this.input.readNudgeP2();
      this.duoNudge.x = lerp(this.duoNudge.x, nx2, na); this.duoNudge.z = lerp(this.duoNudge.z, nz2, na);
      if (this.duoAimNext === "team0") this.aimNearTeam();
      else if (this.duoAimNext === "team1") this.withMirrored(() => this.aimNearTeam());
      this.duoAimNext = null;
      this.withMirrored(() => this.applyNudgeForSlot(0, this.duoNudge.x, this.duoNudge.z, dt));
    }

    const ph = this.game.phase;
    if (ph === "pointOver" || ph === "between") {
      this.game.timer -= rawDt;
      if (this.game.timer <= 0) {
        if (ph === "pointOver" && this.pendingReplayLabel && this.replay.triggerReplay(this.pendingReplayLabel)) {
          const lbl = this.pendingReplayLabel; this.pendingReplayLabel = null; this.trail.length = 0;
          this.ui.updateReplayBanner(true, lbl); this.music.setMood("replay");
          if (this.game.winner >= 0) this.game.phase = "matchOver";
          return;
        }
        if (ph === "pointOver" && this.game.winner >= 0) { this.game.phase = "matchOver"; this.ball.visible = false; this.finishMatchFlow(); }
        else { this.music.setMood("rally", clamp(this.game.games[0] + this.game.games[1], 0, 8) / 8); this.setupPoint(); }
      }
    }

    if (ph === "cpuServe") {
      this.game.timer -= dt;
      if (!this.game.tossed && this.game.timer < 0.56) {
        this.game.tossed = true;
        const srvP = this.players[this.activeServerSlot()] || this.cpu;
        Object.assign(this.ball, {
          x: srvP.x + 0.18, y: 1.6, z: srvP.z + (srvP.team === 0 ? 0.35 : -0.35),
          vx: 0, vy: 5.2, vz: 0, w: { x: 0, y: 0, z: 0 }, visible: true, live: false, netted: false, splashed: false,
        });
        srvP.tossArm = 1;
      }
      if (this.game.tossed && this.ball.vy < 0.15) this.cpuServe();
    }

    if (ph === "toss") {
      this.game.tossT += dt;
      const yPct = clamp((this.ball.y - 1.1) / 2.1, 0, 1) * 100, srvSlot = this.activeServerSlot();
      const showP1 = this.game.mode !== "net" ? this.game.server === 0 : srvSlot === 0 || (srvSlot === 2 && this.isTeamDualControl(0));
      const showP2 = this.game.mode === "duo" && this.game.server === 1;
      this.ui.updateServeMeter(showP1, yPct); this.ui.updateServeMeter2?.(showP2, yPct);
      if (this.ball.y < 1.05 && this.ball.vy < 0) {
        this.ball.visible = false; this.ui.updateServeMeter(false, 0); this.ui.updateServeMeter2?.(false, 0);
        this.game.phase = "serveReady";
        if (showP1) this.ui.feedback("Missed the toss", "click or swing to toss again");
        else if (showP2) this.ui.feedback2?.("Missed the toss", "Enter or click right half to toss again");
        else this.ui.onNetEvent?.({ k: "fb", a: ["Missed the toss", "swing to toss again", false], slot: srvSlot });
        this.ui.setHint();
      }
    } else { this.ui.updateServeMeter(false, 0); this.ui.updateServeMeter2?.(false, 0); }

    if (this.game.mode === "training" && (ph === "training" || ph === "serveReady" || ph === "toss")) this.tickTraining(dt, ph);

    const n = Math.max(1, Math.ceil(dt / (1 / 240))), h = dt / n;
    for (let i = 0; i < n; i++) {
      if (this.ball.visible) {
        const px = this.ball.x, py = this.ball.y, pz = this.ball.z;
        const ev = physStep(this.ball, h, venue, false, this.netHit);
        if (this.game.mode === "training" && this.training.drill === "rings") {
          const hit = checkTrainingRingHit(this.training, this.ball, px, py, pz);
          if (hit) {
            this.renderer.vfx.burstSparks(hit.rx, hit.ry, hit.rz, hit.gold ? [1, 0.88, 0.22] : [0.22, 0.96, 0.98], 34, 6.5, 0.1, 3.6);
            this.sfx.ring(this.training.combo, hit.gold); this.input.rumble(hit.gold ? 95 : 42);
            this.crowd.cheer = Math.min(1, this.crowd.cheer + 0.35); this.crowd.hop = 0;
            this.ui.feedback(hit.gold ? `GOLD TARGET! +${hit.pts}` : `TARGET! +${hit.pts}`, `×${hit.mul.toFixed(2)} combo`, hit.gold);
            this.ui.updateTrainHud();
          }
        }
        if (ev === "bounce") this.onBounce();
        else if (ev === "splash") {
          this.renderer.vfx.burstSplash(this.ball.x, this.ball.z, venue.waterY); this.sfx.splash(this.ball.x);
          if (this.ball.live) {
            const hitter = this.ball.lastHitter as 0 | 1, recv = (1 - hitter) as 0 | 1;
            if (this.game.mode === "training") { this.ball.live = false; if (this.training.drill === "rally") this.loseRallyLife("Splashed!"); }
            else if (this.ball.serve) this.fault();
            else this.pointTo(this.ball.bounceCount >= 1 ? hitter : recv, "Splashdown!");
          }
        } else if (ev === "net" && this.ball.live) {
          this.sfx.net(this.ball.x);
          this.renderer.vfx.burstSparks(this.ball.x, this.ball.y, NET, [1, 0.96, 0.85], 12, 3.2, 0.06, 2);
        }
      }
      this.cpuTry();
    }

    for (const f of [this.cpu, this.cpuPartner]) {
      f.recover = Math.max(0, f.recover - dt);
      if (f.pending && f.react > 0 && (f.react -= dt) <= 0) {
        const t = f.pending;
        const rival = CAST[f.slot === 3 ? this.game.config.oppPartnerId : this.game.config.oppId] || CAST.reef;
        if (f.slot === 3) { f.tx = clamp(t.x, -5.2, 5.2); f.tz = clamp(t.z, NET + 1.4, NET + 5.8); }
        else if (t.bz < rival.rushZ && Math.random() < rival.rush) { f.tx = clamp(t.x, -4.8, 4.8); f.tz = NET + 2.4; }
        else { f.tx = clamp(t.x + (t.x > f.x ? -0.45 : 0.45), -6.5, 6.5); f.tz = clamp(t.z, NET + 1.8, L + 2.8); }
        f.pending = null;
      }
    }

    const vis = this.getVisibleSlots();
    for (let i = 0; i < this.players.length; i++) if (vis[i]) this.movePlayer(this.players[i], dt);
    if (this.game.mode !== "net" && (ph === "rally" || ph === "toss" || ph === "pointOver")) this.replay.record(dt, this.ball, this.players);
    if (this.ball.visible && this.ball.live) {
      this.trail.push({ x: this.ball.x, y: this.ball.y, z: this.ball.z });
      if (this.trail.length > 24) this.trail.shift();
    } else if (this.trail.length) this.trail.shift();

    for (let i = this.marks.length - 1; i >= 0; i--) if ((this.marks[i].age += dt) > 1.5) this.marks.splice(i, 1);
    this.renderer.vfx.updateParticles(dt, venue.waterY);
    this.renderer.updateCamera(dt, this.game, this.you, this.ball, this.replay, this.trophyCeremony);
    if (this.game.mode === "duo") this.renderer.updateCamera2(dt, this.game, this.cpu, this.ball);
  }

  private stepReplayPlayback(rawDt: number): void {
    const frame = this.replay.stepReplay(rawDt);
    if (!frame) {
      this.ui.updateReplayBanner(false);
      if (this.game.phase === "matchOver") { this.music.setMood("victory"); this.finishMatchFlow(); }
      else { this.music.setMood("rally"); this.setupPoint(); }
      return;
    }
    const { x: px, y: py, z: pz } = this.ball;
    Object.assign(this.ball, {
      x: frame.bx, y: frame.by, z: frame.bz, visible: frame.bvis, rocket: frame.brocket,
      crit: frame.bcrit, shotTag: frame.btag, rotX: frame.brotX, rotY: frame.brotY, rotZ: frame.brotZ,
    });
    if (frame.bvis) {
      if (this.trail.length && Math.hypot(frame.bx - px, frame.by - py, frame.bz - pz) > 3) this.trail.length = 0;
      this.trail.push({ x: frame.bx, y: frame.by, z: frame.bz });
      if (this.trail.length > 26) this.trail.shift();
    } else if (this.trail.length) this.trail.shift();
    for (const ps of frame.players) {
      const p = this.players[ps.slot];
      if (!p) continue;
      Object.assign(p, ps);
      const spd = Math.hypot(p.vx, p.vz);
      if (spd > 0.25) p.run += spd * rawDt * 0.52 * 2.1;
    }
    this.renderer.vfx.updateParticles(rawDt * 0.52, this.getActiveVenue().waterY);
    this.renderer.updateCamera(rawDt, this.game, this.you, this.ball, this.replay, this.trophyCeremony);
  }

  private tickTraining(dt: number, ph: GameState["phase"]): void {
    const t = this.training, timed = t.drill === "rings" || t.drill === "serve";
    t.time = timed ? Math.max(0, t.time - dt) : t.time + dt;
    if (t.comboT > 0 && (t.comboT -= dt) <= 0) t.combo = 0;
    for (const rg of t.rings) {
      if (rg.active && rg.moving) rg.x = rg.baseX + Math.sin(this.game.now * (rg.gold ? 1.65 : 1) + rg.seed) * (rg.gold ? 1.55 : 0.95);
    }
    if (ph === "training") {
      t.feedT -= dt;
      const feed = t.feedT <= 0 && (t.drill === "rings" ? !this.ball.live || this.ball.z > NET + 2
        : t.drill === "rally" ? !this.ball.live : t.servePhase === "return" && !this.ball.live);
      if (feed) { feedTrainingBall(this.ball, t); this.sfx.hit(0.55, "drive", this.ball.x); this.aimNearTeam(); t.feedT = 2.05; }
    }
    this.ui.updateTrainHud(); this.updateLed();
    if (timed && t.time <= 0) this.finishTraining();
  }

  private finishMatchFlow(): void {
    const won = this.game.winner === 0;
    if (this.game.mode === "tournament" && this.tournament) {
      const res = recordTournamentResult(this.tournament, won, `${this.game.games[0]}–${this.game.games[1]}`);
      if (res.champion) {
        this.career.cupsWon++; this.game.newUnlocks = evaluateUnlocks(this.career); saveCareer(this.career);
        this.trophyCeremony = true; this.renderer.vfx.burstConfetti(0, 2.2, NET - 2.6, 140);
      }
      this.ui.showTournamentBracket(res.champion);
      return;
    }
    if (this.game.mode === "endless" && this.endless) {
      const saveBest = () => {
        if (this.endless!.wins > this.career.endlessBest) {
          this.career.endlessBest = this.endless!.wins; this.game.newUnlocks = evaluateUnlocks(this.career); saveCareer(this.career);
        }
      };
      if (won) {
        const next = advanceEndless(this.endless, this.career.bossUnlocked);
        saveBest();
        this.ui.showMsg(`Win Streak: ${this.endless.wins}!`, `Next Challenger: ${CAST[next.oppId]?.name || next.oppId} · Faster pace!`, 2000);
        setTimeout(() => {
          if (this.game.mode === "endless" && this.endless?.active) {
            this.startMatch({ oppId: next.oppId, venue: next.venue, discipline: this.endless.discipline, format: "1game" }, "endless");
          }
        }, 2100);
      } else { this.endless.active = false; saveBest(); this.ui.showEndlessResult(); }
      return;
    }
    this.ui.showEnd();
  }
}
