import {
  ALL_RIVAL_IDS, CAST, clamp, CORE_RIVAL_IDS, CUSTOMIZER_PALETTES, normalizeRoomCode, PRESETS,
  QUALITY_TIERS, RACKET_CATALOG, SKY_CYCLE, TRAIL_CATALOG, VENUE_ORDER, VENUES,
} from "../core/constants";
import type { HairId, HatId, MatchDiscipline, MatchFormat, NetMode, PlayerSlot, RGB, SkyId, TrainingDrill, VenueId } from "../core/types";
import { saveCareer, saveSettings } from "../game/career";
import type { GameEngine } from "../game/engine";
import { rivalDisplayName, tournamentRoundName } from "../game/tournament";
import { ACTION_LABEL, DEVICE_DEFS, type DeviceId, type DeviceOwner, KEY_ACTIONS, type KeyAction, keyName, OWNER_LABEL } from "../input/controls";
import type { MultiplayerController } from "../net/session";
import { NET_PORT, resolveDefaultSignalUrl } from "../net/session";
import type { ChatController } from "./chat";
import { $, escHtml, type HudController } from "./hud";

const cssRgb = (c: RGB) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
const sameRgb = (a: RGB, b: RGB) => Math.abs(a[0] - b[0]) < 0.03 && Math.abs(a[1] - b[1]) < 0.03 && Math.abs(a[2] - b[2]) < 0.03;
const SURF_SHORT: Record<VenueId, string> = { pier: "Hard", cove: "Clay", terrace: "Grass", classic: "Grass", city: "Hard" };

const ICO = {
  play: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  trophy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`,
  flame: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>`,
  target: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>`,
  wifi: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`,
  gear: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg>`,
  sun: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`,
  star: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  sound: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  pad: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/></svg>`,
};

const HAIRS: Array<{ id: HairId; label: string }> = [
  { id: "Hair_Classic", label: "Classic" }, { id: "Hair_Ponytail", label: "Ponytail" },
  { id: "Hair_Mohawk", label: "Mohawk" }, { id: "Hair_Curly", label: "Curly" }, { id: "Hair_Bob", label: "Bob" },
];
const HATS: Array<{ id: HatId; label: string }> = [
  { id: "none", label: "None" }, { id: "Hat_Visor", label: "Visor" }, { id: "Hat_Cap", label: "Cap" }, { id: "Hat_Captain", label: "Captain" },
];
const DISC_OPTS: Array<[MatchDiscipline, string]> = [["singles", "Singles (1v1)"], ["doubles", "Doubles (2v2)"]];
const FMT_OPTS: Array<[MatchFormat, string]> = [["1game", "1 Game"], ["3games", "First to 3"], ["6games", "6-Game Set"]];

const statsGridHtml = (items: Array<[string | number, string]>) =>
  `<div class="stats-grid">${items.map(([v, l]) => `<div class="stat-box"><div class="sv">${v}</div><div class="sl">${l}</div></div>`).join("")}</div>`;
const segBtns = (attr: string, opts: Array<[string, string, string?]>, cur: string, disabled = false) =>
  opts.map(([val, lbl, title]) => `<button type="button" data-${attr}="${val}" aria-pressed="${cur === val}"${disabled ? " disabled" : ""}${title ? ` title="${escHtml(title)}"` : ""}>${lbl}</button>`).join("");

type SettingsReturn = "title" | "pause" | "net" | "close";
type SettingsTab = "audio" | "controls";

export class MenuController {
  private wiiMeterInterval: number | null = null;
  private lobbyTab: NetMode = "online";
  private joinCodeDraft = "";

  constructor(private engine: GameEngine, private net: MultiplayerController, private hud: HudController, private chat: ChatController) {}

  private sfxClick = () => { this.engine.sfx.init(); this.engine.sfx.ui(); };
  private onEach = (sel: string, fn: (b: HTMLButtonElement) => void) =>
    document.querySelectorAll<HTMLButtonElement>(sel).forEach((b) => { b.onclick = () => fn(b); });
  private onId = (id: string, fn: () => void) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  private unlockToastHtml = () =>
    this.engine.game.newUnlocks.length ? `<div class="unlock-toast">🎉 ${this.engine.game.newUnlocks.map(escHtml).join(" · ")}</div>` : "";

  private clearMeters(): void {
    this.engine.input.cancelKeyCapture();
    if (this.wiiMeterInterval !== null) { clearInterval(this.wiiMeterInterval); this.wiiMeterInterval = null; }
  }

  private quickSettingsHtml(opts: { showVenue: boolean; disableVenue?: boolean; showAudioBtn?: boolean }): string {
    const s = this.engine.settings, v = this.engine.getActiveVenue();
    const sky = s.skyOverride === "auto" ? "Sky: Auto" : `Sky: ${this.engine.getActiveSkyPreset().label.split(" ")[0]}`;
    return `<div class="quick-settings" role="group" aria-label="Quick settings">
      <button type="button" class="qs-btn" id="qsCtlBtn">${ICO.pad}<span>Controls</span></button>
      ${opts.showAudioBtn ? `<button type="button" class="qs-btn" id="qsAudioBtn">${ICO.gear}<span>Audio &amp; Motion</span></button>` : ""}
      <button type="button" class="qs-btn" id="qsWiiBtn" title="Connect Wii Remote via WebHID"><span class="led${this.hud.wiiConnected ? " on" : ""}" id="qsWiiLed"></span><span id="qsWiiLbl">${escHtml(this.hud.wiiLabel)}</span></button>
      ${opts.showVenue ? `<button type="button" class="qs-btn" id="qsVenueBtn"${opts.disableVenue ? ' disabled title="Host picks the court"' : ""}><span class="venue-dot ${v.id}"></span><span id="qsVenueLbl">Court: ${escHtml(v.shortName)}</span></button>` : ""}
      <button type="button" class="qs-btn" id="qsSkyBtn">${ICO.sun}<span id="qsSkyLbl">${escHtml(sky)}</span></button>
      <button type="button" class="qs-btn" id="qsQualBtn">${ICO.star}<span id="qsQualLbl">Quality: ${escHtml(QUALITY_TIERS[s.qualityIdx]?.name || "Ultra")}</span></button>
      <button type="button" class="qs-btn" id="qsSndBtn" aria-pressed="${!s.muted}">${ICO.sound}<span id="qsSndLbl">${s.muted ? "Muted" : "Sound: On"}</span></button>
    </div>`;
  }

  private bindQuickSettings(returnTo: SettingsReturn, onVenueChanged?: () => void): void {
    const s = this.engine.settings;
    this.onId("qsCtlBtn", () => { this.sfxClick(); this.showSettings(returnTo, "controls"); });
    this.onId("qsAudioBtn", () => { this.sfxClick(); this.showSettings(returnTo, "audio"); });
    this.onId("qsWiiBtn", () => { this.engine.sfx.init(); void this.engine.input.connectWii(true); });
    const venueBtn = document.getElementById("qsVenueBtn") as HTMLButtonElement | null;
    if (venueBtn && !venueBtn.disabled) {
      venueBtn.onclick = () => {
        this.sfxClick();
        const next = VENUE_ORDER[(VENUE_ORDER.indexOf(this.engine.game.config.venue) + 1) % VENUE_ORDER.length];
        this.engine.setVenue(next);
        const lbl = document.getElementById("qsVenueLbl"); if (lbl) lbl.textContent = `Court: ${VENUES[next].shortName}`;
        const dot = venueBtn.querySelector(".venue-dot"); if (dot) dot.className = `venue-dot ${next}`;
        onVenueChanged?.();
      };
    }
    this.onId("qsSkyBtn", () => {
      this.sfxClick();
      s.skyOverride = SKY_CYCLE[(SKY_CYCLE.indexOf(s.skyOverride) + 1) % SKY_CYCLE.length];
      saveSettings(s); this.hud.updateToolbar(s, this.engine.getActiveSkyPreset().label);
    });
    this.onId("qsQualBtn", () => {
      this.sfxClick();
      s.qualityIdx = (s.qualityIdx + 1) % QUALITY_TIERS.length;
      saveSettings(s); this.engine.renderer.setQuality(s.qualityIdx);
      this.hud.updateToolbar(s, this.engine.getActiveSkyPreset().label);
    });
    this.onId("qsSndBtn", () => {
      this.engine.sfx.init(); s.muted = !s.muted; saveSettings(s);
      this.engine.sfx.applyVolumes(); this.hud.updateToolbar(s, this.engine.getActiveSkyPreset().label);
    });
  }

  private openCard(html: string, opts: { sideDock?: boolean; variant?: "" | "hub-card" | "wide-card" } = {}): void {
    this.clearMeters(); this.chat.unmountEmbedded(); this.chat.syncHudVisibility(false);
    const ov = $("overlay"), card = $("card");
    ov.classList.toggle("side-dock", !!opts.sideDock);
    card.className = `card chip${opts.variant ? " " + opts.variant : ""}`;
    card.innerHTML = html;
    ov.hidden = false; $("hint").hidden = true;
  }

  public closeOverlay(): void {
    this.clearMeters(); this.chat.unmountEmbedded();
    $("overlay").hidden = true; $("overlay").classList.remove("side-dock");
    this.chat.syncHudVisibility(this.net.connected && this.net.hasAnyPeer && this.engine.game.mode === "net");
  }

  public isOverlayOpen(): boolean { return !$("overlay").hidden; }
  public openJoinRoomCode(code: string): void { this.lobbyTab = "online"; this.joinCodeDraft = normalizeRoomCode(code); this.showLanLobby(); }

  public showTitle(): void {
    if (this.engine.game.mode === "net") this.net.close();
    this.engine.trophyCeremony = false; this.engine.replay.stopReplay();
    Object.assign(this.engine.game, { mode: "match", phase: "title", paused: false });
    this.engine.music.setMood("menu");
    this.hud.updateScoreHud(this.engine.game, this.engine.getOppName());
    this.hud.updateTrainHud(this.engine.training, this.engine.career, false);
    this.hud.updateSpectatorBar(false, this.net.spectatorCamMode, this.net.spectatorFollowSlot, 0);

    const cfg = this.engine.game.config, c = this.engine.career;
    const selOpp = CAST[cfg.oppId] || CAST.reef, selVenue = VENUES[cfg.venue] || VENUES.pier;
    const sol = CAST.sol, solLocked = !c.bossUnlocked;
    const crest = (a: typeof sol.avatar) => `background:linear-gradient(135deg,${cssRgb(a.shirt)},${cssRgb(a.shorts)});border-color:${cssRgb(a.stripe)}`;
    const coreCards = CORE_RIVAL_IDS.map((id) => {
      const o = CAST[id];
      return `<button type="button" class="opp-card" data-opp="${o.id}" aria-pressed="${cfg.oppId === o.id}"><div class="opp-top"><span class="rival-crest" style="${crest(o.avatar)}">${o.name[0]}</span><div class="opp-meta"><span class="opp-nm">${o.name}</span><span class="opp-tier">${o.tierLabel} · ${SURF_SHORT[o.venue]}</span></div><span class="opp-crown">${c.crowns[o.id] ? "★" : ""}</span></div><div class="opp-desc">${o.desc}</div></button>`;
    }).join("");
    const modes: Array<[string, string, string, string, string, string]> = [
      ["cup", "cupBtn", ICO.trophy, "3 Rounds", "Lagoon Cup", "Knockout bracket &amp; trophy ceremony"],
      ["endless", "endlessBtn", ICO.flame, `Best ${c.endlessBest}`, "King of the Pier", "Endless rising-pace streak"],
      ["train", "trainBtn", ICO.target, "3 Drills", "Training", "Rings, rally &amp; serve blitz"],
      ["lan", "lanBtn", ICO.wifi, "Online · LAN", "Online &amp; LAN", "4-letter code, 2v2 &amp; Spectate"],
    ];

    this.openCard(`
      <div class="hub-header">
        <div class="hub-brand">
          <div class="eyebrow">${escHtml(c.title)} · Tropical Pier Circuit</div>
          <div class="hub-title-row"><h1>Lagoon Open</h1><span class="hub-sub">Wii-style auto-run arcade tennis</span></div>
        </div>
        <div class="hub-profile">
          <div class="skill-pill" title="Reach 1000 Skill for PRO rank & Captain Sol"><span>Skill ${c.skill}</span><span class="mini-bar"><i style="width:${clamp((c.skill / 1000) * 100, 3, 100)}%"></i></span>${c.skill >= 1000 ? `<span class="pro">PRO</span>` : ""}</div>
          <button class="profile-btn" id="customBtn" type="button"><span class="kit-dot" style="background:${cssRgb(c.avatar.shirt)};border-color:${cssRgb(c.avatar.stripe)}"></span><span>Avatar #${c.avatar.num}</span></button>
          <button class="profile-btn" id="careerBtn" type="button"><span>🏆 ${c.cupsWon}</span><span>Trophies</span></button>
          <button class="profile-btn" id="hubSettingsBtn" type="button" title="Audio, Controls &amp; Wii Settings">${ICO.gear}<span>Settings</span></button>
        </div>
      </div>
      <div class="hub-grid">
        <div class="hub-left">
          <div class="sec-lbl"><span>Venue &amp; Surface Physics</span><span>${selVenue.physics.label}</span></div>
          <div class="venue-strip" role="group" aria-label="Venue">${VENUE_ORDER.map((vid) => {
            const v = VENUES[vid];
            return `<button type="button" class="venue-btn" data-venue="${vid}" aria-pressed="${cfg.venue === vid}"><span class="venue-dot ${vid}"></span><span class="venue-info"><span class="venue-nm">${v.name}</span><span class="venue-surf">${v.surfaceLabel}</span></span></button>`;
          }).join("")}</div>
          <div class="sec-lbl"><span>Select Challenger</span><span>${Object.keys(c.crowns).length}/7 Defeated</span></div>
          <div class="opps">${coreCards}</div>
          <button type="button" class="boss-bar${solLocked ? " locked" : ""}" data-opp="sol" aria-pressed="${cfg.oppId === "sol"}" ${solLocked ? "disabled" : ""}>
            <div class="boss-bar-left"><span class="rival-crest" style="${solLocked ? "background:rgba(255,210,63,0.16);border-color:rgba(255,210,63,0.5);color:var(--sun)" : crest(sol.avatar)}">${solLocked ? "?" : "S"}</span><div class="boss-bar-txt"><span class="opp-nm">${solLocked ? "Secret Legend · ???" : `${sol.name} ${c.crowns.sol ? "★" : ""}`}</span><span class="opp-desc">${solLocked ? "Win the Lagoon Cup or reach PRO (1000 Skill) to unlock." : sol.desc}</span></div></div>
            <span class="boss-badge">${solLocked ? "LOCKED" : "LEGEND"}</span>
          </button>
        </div>
        <div class="hub-right">
          <div class="launch-box">
            <div class="sec-lbl"><span>Quick Match</span><span>${cfg.discipline === "doubles" ? "Doubles 2v2" : "Singles 1v1"} · ${FMT_OPTS.find((f) => f[0] === cfg.format)?.[1]}</span></div>
            <div class="matchup-head"><div class="matchup-vs">vs ${escHtml(selOpp.name)}</div><div class="matchup-sub">${selVenue.name}</div></div>
            <div class="seg full" role="group" aria-label="Discipline">${segBtns("disc", DISC_OPTS, cfg.discipline)}</div>
            <div class="seg full" role="group" aria-label="Match Length">${segBtns("fmt", FMT_OPTS, cfg.format)}</div>
            <div class="cta-split"><button class="play" id="playBtn" type="button">${ICO.play}<span>Play Match</span></button><button class="play alt" id="duoBtn" type="button" title="Local 2-Player Split Screen">2P Split</button></div>
          </div>
          <div class="sec-lbl"><span>Game Modes</span></div>
          <div class="mode-grid">${modes.map(([cls, id, ico, tag, nm, sub]) => `<button class="mode-tile ${cls}" id="${id}" type="button"><div class="mode-tile-top"><span class="mode-ico">${ico}</span><span class="mode-tag">${tag}</span></div><span class="mode-nm">${nm}</span><span class="mode-sub">${sub}</span></button>`).join("")}</div>
        </div>
      </div>
      ${this.quickSettingsHtml({ showVenue: false })}
      <div class="keybar">
        <div class="keybar-items"><span class="key-item"><kbd>LMB</kbd> / <kbd>Space</kbd> Drive</span><span class="key-item"><kbd>RMB</kbd> / <kbd>X</kbd> Slice</span><span class="key-item"><kbd>V</kbd> / <kbd>S+RMB</kbd> Drop</span><span class="key-item"><kbd>C</kbd> Lob</span><span class="key-item"><kbd>WASD</kbd> Shade / Net</span></div>
        <span class="keybar-ctrl">${this.hud.gpConnected ? escHtml(this.hud.gpLabel) : "Gamepad & Wii Remote Ready"}</span>
      </div>`, { variant: "hub-card" });

    this.onEach("[data-disc]", (b) => { this.sfxClick(); cfg.discipline = b.dataset.disc as MatchDiscipline; this.showTitle(); });
    this.onEach("[data-fmt]", (b) => { this.sfxClick(); cfg.format = b.dataset.fmt as MatchFormat; this.showTitle(); });
    this.onEach("[data-venue]", (b) => { this.sfxClick(); this.engine.setVenue(b.dataset.venue as VenueId); this.showTitle(); });
    this.onEach("[data-opp]:not(:disabled)", (b) => { this.sfxClick(); cfg.oppId = b.dataset.opp!; this.showTitle(); });
    $("playBtn").onclick = () => { this.closeOverlay(); this.engine.startMatch(undefined, "match"); };
    $("duoBtn").onclick = () => { this.closeOverlay(); this.engine.startDuo(); };
    $("cupBtn").onclick = () => { this.sfxClick(); this.engine.startTournament(cfg.discipline, cfg.format); };
    $("trainBtn").onclick = () => { this.sfxClick(); this.showTrainingMenu(); };
    $("endlessBtn").onclick = () => { this.closeOverlay(); this.engine.startEndless(cfg.discipline); };
    $("lanBtn").onclick = () => { this.sfxClick(); this.showLanLobby(); };
    $("customBtn").onclick = () => { this.sfxClick(); this.showCustomizer(); };
    $("careerBtn").onclick = () => { this.sfxClick(); this.showCareer(); };
    $("hubSettingsBtn").onclick = () => { this.sfxClick(); this.showSettings("title", "audio"); };
    this.bindQuickSettings("title");
  }

  public showTrainingMenu(): void {
    const c = this.engine.career, v = VENUES[this.engine.game.config.venue];
    const medal = (m: string) => ({ gold: "🥇 Gold Medal", silver: "🥈 Silver Medal", bronze: "🥉 Bronze Medal" }[m] || "No medal yet");
    const drills: Array<[TrainingDrill, string, string, string]> = [
      ["rings", "Target Rings", "60s corner-painting challenge. Chain hits through moving gold rings up to a ×5.0 multiplier.", `${c.trainingBest.rings} pts`],
      ["rally", "Rally Endurance", "Survive an accelerating rally with 3 lives. Sharpens swing timing & desperation Dive saves.", `${c.trainingBest.rally} streak`],
      ["serve", "Serve & Return Blitz", "Alternate Rocket Serves and 110+ MPH return bombs into glowing bonus court targets.", `${c.trainingBest.serve} pts`],
    ];
    this.openCard(`
      <div class="top-meta"><div class="eyebrow">Training Circuit · ${v.name}</div><div class="skill-pill"><span>${v.surfaceLabel}</span></div></div>
      <h1>Training Drills</h1>
      <p class="lede">Earn medals to unlock the <b>Aero Carbon</b> racket frame and <b>Twilight Pulse</b> swing trail.</p>
      <div class="drill-grid">${drills.map(([id, nm, desc, best]) => `<button type="button" class="drill-card" data-drill="${id}"><span class="drill-nm">${nm}</span><span class="drill-medal">${medal(c.trainingMedals[id])}</span><span class="drill-desc">${desc}</span><span class="drill-best">Personal Best: ${best}</span></button>`).join("")}</div>
      <div class="row"><button class="play ghost" id="trBack" type="button">Back to Hub</button></div>`, { variant: "wide-card" });
    this.onEach("[data-drill]", (b) => { this.closeOverlay(); this.engine.startTraining(b.dataset.drill as TrainingDrill); });
    $("trBack").onclick = () => { this.engine.sfx.ui(); this.showTitle(); };
  }

  public showCustomizer(): void {
    this.engine.enterCustomizer();
    const av = this.engine.career.avatar, c = this.engine.career;
    const swatchRow = (label: string, key: "skin" | "hairColor" | "shirt" | "stripe" | "shorts", pal: RGB[]) =>
      `<div class="swatch-line"><span class="swatch-name">${label}</span><div class="swatches">${pal.map((col, i) => `<button type="button" class="swatch" data-pal="${key}" data-idx="${i}" style="background:${cssRgb(col)}" aria-pressed="${sameRgb(av[key], col)}" aria-label="${label} color ${i + 1}"></button>`).join("")}</div></div>`;

    this.openCard(`
      <div class="drawer-head"><div class="top-meta"><div class="eyebrow">Live 3D Studio Preview</div><div class="skill-pill"><span>Jersey #${av.num}</span></div></div><h2>Player &amp; Racket</h2></div>
      <div class="drawer-body">
        <div class="cust-group">
          <div class="cust-lbl"><span>Stance &amp; Jersey Number</span></div>
          <div class="split-row">
            <div class="seg">${segBtns("hand", [["right", "Right-Handed"], ["left", "Left-Handed"]], av.handedness)}</div>
            <div class="row"><button type="button" class="btn" id="numDec" aria-label="Decrease jersey number">−</button><b>#${av.num}</b><button type="button" class="btn" id="numInc" aria-label="Increase jersey number">+</button></div>
          </div>
        </div>
        <div class="cust-group">
          <div class="cust-lbl"><span>Racket Frame</span><span class="val-tag">${escHtml(RACKET_CATALOG.find((r) => r.id === av.racket)?.name || "Coral Pro")}</span></div>
          <div class="seg">${RACKET_CATALOG.map((r) => { const ok = c.unlockedRackets.includes(r.id); return `<button type="button" data-racket="${r.id}" aria-pressed="${av.racket === r.id}" ${ok ? "" : `disabled title="${r.unlockHint}"`}>${ok ? r.name : "🔒 " + r.name}</button>`; }).join("")}</div>
        </div>
        <div class="cust-group">
          <div class="cust-lbl"><span>Swing Trail</span><span class="val-tag">${escHtml(TRAIL_CATALOG.find((t) => t.id === av.trail)?.name || "Solar Flare")}</span></div>
          <div class="seg">${TRAIL_CATALOG.map((t) => { const ok = c.unlockedTrails.includes(t.id); return `<button type="button" data-trail="${t.id}" aria-pressed="${av.trail === t.id}" ${ok ? "" : `disabled title="${t.unlockHint}"`}>${ok ? t.name : "🔒 " + t.name}</button>`; }).join("")}</div>
        </div>
        <div class="cust-group">
          <div class="cust-lbl"><span>Hairstyle &amp; Headgear</span></div>
          <div class="seg full">${HAIRS.map((h) => `<button type="button" data-hair="${h.id}" aria-pressed="${av.hair === h.id}">${h.label}</button>`).join("")}</div>
          <div class="seg full">${HATS.map((h) => { const ok = c.unlockedHats.includes(h.id); return `<button type="button" data-hat="${h.id}" aria-pressed="${av.hat === h.id}" ${ok ? "" : "disabled"}>${ok ? h.label : "🔒 " + h.label}</button>`; }).join("")}</div>
        </div>
        <div class="cust-group"><div class="cust-lbl"><span>Appearance</span></div>${swatchRow("Skin", "skin", CUSTOMIZER_PALETTES.skins)}${swatchRow("Hair", "hairColor", CUSTOMIZER_PALETTES.hairs)}</div>
        <div class="cust-group"><div class="cust-lbl"><span>Match Kit Colors</span></div>${swatchRow("Shirt", "shirt", CUSTOMIZER_PALETTES.clothes)}${swatchRow("Trim", "stripe", CUSTOMIZER_PALETTES.clothes)}${swatchRow("Shorts", "shorts", CUSTOMIZER_PALETTES.clothes)}</div>
      </div>
      <div class="drawer-foot"><button class="play" id="custDone" type="button">Save &amp; Back to Hub</button></div>`, { sideDock: true });

    const refresh = () => { this.engine.sfx.ui(); saveCareer(c); this.showCustomizer(); };
    this.onEach("[data-hand]", (b) => { av.handedness = b.dataset.hand as "right" | "left"; refresh(); });
    $("numDec").onclick = () => { av.num = av.num <= 1 ? 99 : av.num - 1; refresh(); };
    $("numInc").onclick = () => { av.num = av.num >= 99 ? 1 : av.num + 1; refresh(); };
    this.onEach("[data-racket]:not(:disabled)", (b) => { av.racket = b.dataset.racket as typeof av.racket; refresh(); });
    this.onEach("[data-trail]:not(:disabled)", (b) => { av.trail = b.dataset.trail as typeof av.trail; refresh(); });
    this.onEach("[data-hair]", (b) => { av.hair = b.dataset.hair as HairId; refresh(); });
    this.onEach("[data-hat]:not(:disabled)", (b) => { av.hat = b.dataset.hat as HatId; refresh(); });
    this.onEach("[data-pal]", (b) => {
      const k = b.dataset.pal as "skin" | "hairColor" | "shirt" | "stripe" | "shorts";
      const col = (k === "skin" ? CUSTOMIZER_PALETTES.skins : k === "hairColor" ? CUSTOMIZER_PALETTES.hairs : CUSTOMIZER_PALETTES.clothes)[Number(b.dataset.idx)];
      av[k] = [...col] as RGB; if (k === "shirt") av.accent = [...col] as RGB;
      refresh();
    });
    $("custDone").onclick = () => { this.engine.sfx.ui(); saveCareer(c); this.showTitle(); };
  }

  public showCareer(): void {
    const c = this.engine.career;
    const chips = ALL_RIVAL_IDS.map((id) => {
      const won = !!c.crowns[id], nm = CAST[id].secret && !c.bossUnlocked ? "???" : CAST[id].name;
      return `<span class="crown-chip${won ? " won" : ""}">${won ? "★ " : ""}${escHtml(nm)}</span>`;
    }).join("");
    this.openCard(`
      <div class="top-meta"><div class="eyebrow">Career Profile · ${escHtml(c.title)}</div><div class="skill-pill"><span>Skill ${c.skill}</span>${c.skill >= 1000 ? `<span class="pro">PRO</span>` : ""}</div></div>
      <h1>Trophy Case</h1>
      <div class="skill-box"><div class="skill-head"><span>Skill Rating (PRO &amp; ${c.bossUnlocked ? "Captain Sol" : "Secret Legend"} at 1000)</span><span>${c.skill} / 2000</span></div><div class="skill-bar"><div class="skill-fill" style="width:${clamp((c.skill / 2000) * 100, 1, 100)}%"></div><div class="skill-mark"></div></div></div>
      ${statsGridHtml([[`${c.wins}–${c.losses}`, "Record"], [`${c.cupsWon} 🏆`, "Lagoon Cups"], [c.endlessBest, "Pier Streak"], [c.fastestServe || "—", "Top MPH"], [c.aces, "Career Aces"], [c.longestRally, "Max Rally"], [`${c.unlockedRackets.length}/5`, "Rackets"], [`${c.unlockedTrails.length}/5`, "Trails"]])}
      <div class="cust-group"><div class="cust-lbl"><span>Rival Crowns</span></div><div class="crown-chips">${chips}</div></div>
      <div class="row"><button class="play" id="carBack" type="button">Back to Hub</button></div>`, { variant: "wide-card" });
    $("carBack").onclick = () => { this.engine.sfx.ui(); this.showTitle(); };
  }

  public showTournamentBracket(champion = false): void {
    const t = this.engine.tournament;
    if (!t) { this.showTitle(); return; }
    const colHtml = (rIdx: number, title: string) => `<div class="b-col"><div class="b-hdr">${title}</div>${t.rounds[rIdx].map((m, mi) => `
      <div class="b-match ${t.active && t.round === rIdx && mi === 0 ? "active" : ""}">
        <div class="b-row ${m.winner === m.p1 ? "win" : ""}"><span>${escHtml(rivalDisplayName(m.p1))}</span><span>${m.score && m.winner === m.p1 ? m.score : ""}</span></div>
        <div class="b-row ${m.winner === m.p2 ? "win" : ""}"><span>${escHtml(rivalDisplayName(m.p2))}</span><span>${m.score && m.winner === m.p2 ? m.score : ""}</span></div>
      </div>`).join("")}</div>`;
    this.openCard(`
      <div class="eyebrow">Lagoon Cup · ${t.discipline === "doubles" ? "Doubles 2v2" : "Singles"} Knockout</div>
      <h1>${champion ? "Cup Champion! 🏆" : t.active ? tournamentRoundName(t.round) : "Eliminated"}</h1>
      ${this.unlockToastHtml()}
      <div class="bracket">${colHtml(0, "Quarterfinals")}${colHtml(1, "Semifinals")}${colHtml(2, "Final")}</div>
      <div class="row">${t.active ? `<button class="play" id="cupNext" type="button">${ICO.play}<span>Play ${tournamentRoundName(t.round)}</span></button>` : `<button class="play gold" id="cupAgain" type="button">New Lagoon Cup</button>`}<button class="play ghost" id="cupHome" type="button">Main Menu</button></div>`, { variant: "wide-card" });
    if (t.active) $("cupNext").onclick = () => { this.closeOverlay(); this.engine.launchNextTournamentMatch(); };
    else $("cupAgain").onclick = () => this.engine.startTournament(t.discipline, t.format);
    $("cupHome").onclick = () => { this.engine.sfx.ui(); this.showTitle(); };
  }

  public showSettings(returnTo: SettingsReturn = "title", tab: SettingsTab = "audio"): void {
    const s = this.engine.settings, wasPaused = this.engine.game.paused;
    if (this.engine.game.phase !== "title" && this.engine.game.mode !== "net") this.engine.game.paused = true;

    const goBack = () => {
      this.engine.input.cancelKeyCapture();
      if (returnTo === "title" || this.engine.game.phase === "title") this.showTitle();
      else if (returnTo === "pause") this.showPause();
      else if (returnTo === "net") this.showNetMenu();
      else { this.engine.game.paused = wasPaused; this.closeOverlay(); }
    };
    const tabBar = `<div class="settings-head"><div><div class="eyebrow">Audio, Motion &amp; Input Routing</div><h1>Settings</h1></div><div class="seg settings-tabs" role="tablist" aria-label="Settings section">${segBtns("stab", [["audio", "Audio &amp; Motion"], ["controls", "Controls &amp; Keys"]], tab)}</div></div>`;

    if (tab === "controls") {
      const inp = this.engine.input;
      const cell = (si: 0 | 1, a: KeyAction) => `<button type="button" data-set="${si}" data-act="${a}">${escHtml(inp.controls.binds[si][a].map(keyName).join(" / ") || "—")}</button>`;
      this.openCard(`
        ${tabBar}
        <p class="lede">Pick who uses each controller. In split screen <b>P1</b> plays the near court (left half) and <b>P2</b> the far court (right half). Outside split screen every device not set to <b>Off</b> plays as you.</p>
        <div class="controls-grid">
          <div class="cust-group"><div class="cust-lbl"><span>Device Assignment</span></div><div class="ctl-rows">${DEVICE_DEFS.map((d) => `
            <div class="ctl-row"><div class="ctl-meta"><b>${escHtml(d.name)}</b><span class="note">${escHtml(inp.getDeviceNote(d.id))}</span></div><div class="seg" role="group" aria-label="${escHtml(d.name)}">${d.opts.map((o) => `<button type="button" data-dev="${d.id}" data-opt="${String(o)}" aria-pressed="${inp.controls.owners[d.id] === o}">${OWNER_LABEL[String(o)]}</button>`).join("")}</div></div>`).join("")}</div></div>
          <div class="cust-group">
            <div class="cust-lbl"><span>Keyboard Keys</span><span class="val-tag">Click to rebind · Esc cancels</span></div>
            <table class="keymap"><thead><tr><th>Action</th><th>Left keys</th><th>Right keys</th></tr></thead><tbody>${KEY_ACTIONS.map((a) => `<tr><td>${ACTION_LABEL[a]}</td><td>${cell(0, a)}</td><td>${cell(1, a)}</td></tr>`).join("")}</tbody></table>
            <div class="ctl-legend"><span><b>Gamepad:</b> A/RT drive · B/LT slice · X drop · Y lob · Stick nudge · Start pause</span><span><b>Wii Remote:</b> Swing drive · Hold B slice · A toss/lob · D-pad nudge · + pause</span></div>
          </div>
        </div>
        <div class="row"><button class="play" id="setClose" type="button">Done</button><button class="play ghost" id="ctlReset" type="button">Reset Defaults</button></div>`, { variant: "wide-card" });

      this.onEach("[data-stab]", (b) => { this.engine.sfx.ui(); this.showSettings(returnTo, b.dataset.stab as SettingsTab); });
      this.onEach("[data-dev]", (b) => {
        this.engine.sfx.ui();
        const r = b.dataset.opt!;
        inp.setDeviceOwner(b.dataset.dev as DeviceId, r === "split" || r === "auto" ? r : (Number(r) as DeviceOwner));
        this.showSettings(returnTo, "controls");
      });
      this.onEach(".keymap button", (b) => {
        this.engine.sfx.ui();
        document.querySelectorAll(".keymap button.wait").forEach((x) => x.classList.remove("wait"));
        b.classList.add("wait"); b.textContent = "Press a key…";
        inp.captureNextKey((code) => { if (code !== "Escape") inp.rebindKey(Number(b.dataset.set) as 0 | 1, b.dataset.act as KeyAction, code); this.showSettings(returnTo, "controls"); });
      });
      $("ctlReset").onclick = () => { this.engine.sfx.ui(); inp.resetControls(); this.showSettings(returnTo, "controls"); };
      $("setClose").onclick = () => { this.engine.sfx.ui(); goBack(); };
      return;
    }

    const rng = (lbl: string, id: string, vid: string, val: number, min: number, max: number, step: number, fmt: string) =>
      `<div class="setting-row"><span>${lbl}</span><span class="setting-ctrl"><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"><span class="range-val" id="${vid}">${fmt}</span></span></div>`;
    const sw = (lbl: string, id: string, checked: boolean) =>
      `<div class="setting-row"><span>${lbl}</span><input class="switch" id="${id}" type="checkbox" ${checked ? "checked" : ""}></div>`;

    this.openCard(`
      ${tabBar}
      <div class="settings-grid">
        <div class="cust-group">
          <div class="cust-lbl"><span>Audio Mixer</span></div>
          ${rng("Master Volume", "sMaster", "vMaster", s.masterVol, 0, 1, 0.05, `${Math.round(s.masterVol * 100)}%`)}
          ${rng("Tropical Music", "sMusic", "vMusic", s.musicVol, 0, 1, 0.05, `${Math.round(s.musicVol * 100)}%`)}
          ${rng("Court SFX", "sSfx", "vSfx", s.sfxVol, 0, 1, 0.05, `${Math.round(s.sfxVol * 100)}%`)}
          ${rng("Umpire Voice", "sVoice", "vVoice", s.voiceVol, 0, 1, 0.05, `${Math.round(s.voiceVol * 100)}%`)}
          ${sw("Music During Rallies", "sRallyMus", s.rallyMusic)}
          ${sw("Spoken Umpire Callouts", "sVoiceOn", s.umpireVoice)}
          ${sw('Crowd Reactions<br><span class="note">Synthesized cheers &amp; gasps</span>', "sCrowdSfx", s.crowdAudio)}
        </div>
        <div class="cust-group">
          <div class="cust-lbl"><span>Gameplay &amp; Wii Motion</span></div>
          ${sw('Doubles AI Partner<br><span class="note">Off = Classic Dual-Control</span>', "sAiPart", s.aiPartner)}
          ${sw('Mouse Hover-Flick<br><span class="note">No-click cursor swings</span>', "sHover", s.hoverFlick)}
          <div class="setting-row"><span>Wii Remote</span><button type="button" class="qs-btn" id="qsWiiBtn"><span class="led${this.hud.wiiConnected ? " on" : ""}" id="qsWiiLed"></span><span id="qsWiiLbl">${escHtml(this.hud.wiiLabel)}</span></button></div>
          ${rng("Wii Sensitivity", "sWiiSens", "vWiiSens", s.wiiSensitivity, 0.6, 1.8, 0.1, `${s.wiiSensitivity.toFixed(1)}×`)}
          ${sw("MotionPlus Gyro Assist", "sWiiMp", s.wiiMotionPlus)}
          <div class="setting-row"><span>Live Wii Swing G-Meter</span><div class="g-meter"><div class="g-fill" id="wiiGFill"></div></div></div>
        </div>
      </div>
      <div class="row"><button class="play" id="setClose" type="button">Done</button><button class="play ghost" id="setTestVoice" type="button">Test Umpire Voice</button></div>`, { variant: "wide-card" });

    const numVal = (id: string) => Number(($<HTMLInputElement>(id)).value), chkVal = (id: string) => ($<HTMLInputElement>(id)).checked;
    const apply = () => {
      s.masterVol = numVal("sMaster"); s.musicVol = numVal("sMusic"); s.sfxVol = numVal("sSfx"); s.voiceVol = numVal("sVoice");
      s.wiiSensitivity = numVal("sWiiSens"); s.rallyMusic = chkVal("sRallyMus"); s.umpireVoice = chkVal("sVoiceOn");
      s.crowdAudio = chkVal("sCrowdSfx"); s.aiPartner = chkVal("sAiPart"); s.hoverFlick = chkVal("sHover"); s.wiiMotionPlus = chkVal("sWiiMp");
      $("vMaster").textContent = `${Math.round(s.masterVol * 100)}%`; $("vMusic").textContent = `${Math.round(s.musicVol * 100)}%`;
      $("vSfx").textContent = `${Math.round(s.sfxVol * 100)}%`; $("vVoice").textContent = `${Math.round(s.voiceVol * 100)}%`;
      $("vWiiSens").textContent = `${s.wiiSensitivity.toFixed(1)}×`;
      saveSettings(s); this.engine.sfx.applyVolumes(); this.engine.music.refreshSettings();
    };
    for (const id of ["sMaster", "sMusic", "sSfx", "sVoice", "sRallyMus", "sVoiceOn", "sCrowdSfx", "sAiPart", "sHover", "sWiiSens", "sWiiMp"]) $(id).oninput = apply;
    this.onEach("[data-stab]", (b) => { apply(); this.engine.sfx.ui(); this.showSettings(returnTo, b.dataset.stab as SettingsTab); });
    this.onId("qsWiiBtn", () => { this.engine.sfx.init(); void this.engine.input.connectWii(true); });
    $("setTestVoice").onclick = () => { this.engine.sfx.init(); this.engine.umpire.announceCall("Fifteen, Love. Lagoon Open!"); };
    $("setClose").onclick = () => { apply(); this.engine.sfx.ui(); goBack(); };
    this.wiiMeterInterval = window.setInterval(() => {
      const fill = document.getElementById("wiiGFill");
      if (fill) fill.style.width = `${clamp((this.engine.input.wii.lastMag / 4.5) * 100, 0, 100)}%`;
    }, 60);
  }

  public showPause(): void {
    this.engine.game.paused = true;
    this.openCard(`
      <div class="eyebrow">Match Paused · ${escHtml(this.engine.getActiveVenue().name)}</div>
      <h1>Timeout</h1>
      <p class="lede">Switch courts, lighting, quality, sound, or controls below, or jump straight back into the rally.</p>
      <div class="row"><button class="play" id="resumeBtn" type="button">${ICO.play}<span>Resume</span></button><button class="play alt" id="restartBtn" type="button">Restart</button><button class="play ghost" id="homeBtn" type="button">Main Menu</button></div>
      <div class="sec-lbl"><span>Settings</span></div>
      ${this.quickSettingsHtml({ showVenue: true, showAudioBtn: true })}`);
    $("resumeBtn").onclick = () => { this.engine.sfx.ui(); this.engine.game.paused = false; this.closeOverlay(); };
    $("restartBtn").onclick = () => {
      this.engine.sfx.ui(); this.engine.game.paused = false; this.closeOverlay();
      if (this.engine.game.mode === "training") this.engine.startTraining(this.engine.training.drill);
      else if (this.engine.game.mode === "duo") this.engine.startDuo();
      else this.engine.startMatch(undefined, this.engine.game.mode);
    };
    $("homeBtn").onclick = () => { this.engine.sfx.ui(); this.showTitle(); };
    this.bindQuickSettings("pause", () => {
      const eb = document.querySelector("#card .eyebrow"); if (eb) eb.textContent = `Match Paused · ${this.engine.getActiveVenue().name}`;
    });
  }

  public showEnd(): void {
    if (this.engine.game.mode === "net") { this.showNetEnd(); return; }
    if (this.engine.game.mode === "duo") { this.showDuoEnd(); return; }
    const g = this.engine.game, c = this.engine.career, w = g.winner, o = CAST[g.config.oppId] || CAST.reef, d = g.lastSkillDelta;
    const nextId = ALL_RIVAL_IDS[ALL_RIVAL_IDS.indexOf(o.id) + 1] || null;
    const nextOk = nextId && (!CAST[nextId].secret || c.bossUnlocked) ? nextId : null;
    this.openCard(`
      <div class="top-meta"><div class="eyebrow">${w === 0 ? "Pier Champion" : `${o.name} keeps the court`}</div><div class="skill-pill"><span>Skill ${c.skill}</span>${c.skill >= 1000 ? `<span class="pro">PRO</span>` : ""}</div></div>
      <div class="final-row"><h1>${w === 0 ? "You Win!" : "Tough Match"}</h1><div class="final">${g.games[0]}–${g.games[1]}</div></div>
      ${this.unlockToastHtml()}
      <div class="skill-box"><div class="skill-head"><span>Skill Rating (PRO at 1000)</span><span class="skill-delta ${d >= 0 ? "up" : "dn"}">${d >= 0 ? "+" : ""}${d}</span></div><div class="skill-bar"><div class="skill-fill" style="width:${clamp((c.skill / 2000) * 100, 1, 100)}%"></div><div class="skill-mark"></div></div></div>
      ${statsGridHtml([[g.stats.fastestServe || "—", "Top MPH"], [g.stats.aces, "Aces"], [g.stats.winners, "Winners"], [g.stats.longestRally, "Max Rally"]])}
      <div class="row"><button class="play" id="rematchBtn" type="button">Rematch</button>${w === 0 && nextOk ? `<button class="play alt" id="nextBtn" type="button">Challenge ${CAST[nextOk].name}</button>` : ""}<button class="play ghost" id="homeBtn" type="button">Main Menu</button></div>`);
    $("rematchBtn").onclick = () => { this.closeOverlay(); this.engine.startMatch(undefined, "match"); };
    if (w === 0 && nextOk) $("nextBtn").onclick = () => { this.closeOverlay(); this.engine.startMatch({ oppId: nextOk, venue: CAST[nextOk].venue }, "match"); };
    $("homeBtn").onclick = () => this.showTitle();
  }

  public showTrainEnd(): void {
    const tr = this.engine.training, c = this.engine.career;
    this.openCard(`
      <div class="eyebrow">Training Complete · Medal: ${c.trainingMedals[tr.drill].toUpperCase()}</div>
      <div class="final-row"><h1>${tr.score >= c.trainingBest[tr.drill] && tr.score > 0 ? "New Record!" : "Nice Session!"}</h1><div class="final">${tr.score}</div></div>
      ${this.unlockToastHtml()}
      <p class="lede">Personal Best: <b>${c.trainingBest[tr.drill]}</b>.</p>
      <div class="row"><button class="play" id="againBtn" type="button">Play Again</button><button class="play alt" id="drillsBtn" type="button">All Drills</button><button class="play ghost" id="homeBtn" type="button">Main Menu</button></div>`);
    $("againBtn").onclick = () => { this.closeOverlay(); this.engine.startTraining(tr.drill); };
    $("drillsBtn").onclick = () => this.showTrainingMenu();
    $("homeBtn").onclick = () => this.showTitle();
  }

  public showEndlessResult(): void {
    const wins = this.engine.endless?.wins ?? 0;
    this.openCard(`
      <div class="eyebrow">King of the Pier · Endless Run Over</div>
      <div class="final-row"><h1>${wins >= 5 ? "Pier Legend!" : "Great Run!"}</h1><div class="final">${wins} Wins</div></div>
      ${this.unlockToastHtml()}
      <p class="lede">All-time Endless Best: <b>${this.engine.career.endlessBest} consecutive wins</b>.</p>
      <div class="row"><button class="play" id="endAgain" type="button">Run Again</button><button class="play ghost" id="endHome" type="button">Main Menu</button></div>`);
    $("endAgain").onclick = () => { this.closeOverlay(); this.engine.startEndless(this.engine.game.config.discipline); };
    $("endHome").onclick = () => this.showTitle();
  }

  public showDuoEnd(): void {
    const g = this.engine.game, w = g.winner;
    this.openCard(`
      <div class="eyebrow">Split Screen 2P · ${VENUES[g.config.venue].name}</div>
      <div class="final-row"><h1>${w === 0 ? "P1" : "P2"} Wins!</h1><div class="final">${g.games[0]}–${g.games[1]}</div></div>
      ${statsGridHtml([[g.stats.fastestServe || "—", "Top MPH"], [g.stats.aces, "Aces"], [g.stats.winners, "Winners"], [g.stats.longestRally, "Max Rally"]])}
      <p class="lede">${w === 0 ? "P1 takes the pier from the near court." : "P2 takes the pier from the far court."}</p>
      <div class="row"><button class="play" id="duoRematchBtn" type="button">${ICO.play}<span>Rematch</span></button><button class="play ghost" id="duoHomeBtn" type="button">Main Menu</button></div>`);
    $("duoRematchBtn").onclick = () => { this.closeOverlay(); this.engine.startDuo(); };
    $("duoHomeBtn").onclick = () => { this.engine.sfx.ui(); this.showTitle(); };
  }

  private async copyText(text: string, btn: HTMLButtonElement, defaultLabel: string): Promise<void> {
    let ok = false;
    if (navigator.clipboard && window.isSecureContext) { try { await navigator.clipboard.writeText(text); ok = true; } catch {} }
    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.cssText = "position:fixed;opacity:0"; document.body.appendChild(ta); ta.focus(); ta.select();
      try { ok = document.execCommand("copy"); } catch {}
      document.body.removeChild(ta);
    }
    this.engine.sfx.ui(); btn.textContent = ok ? "Copied ✓" : "Select & Cmd+C";
    window.setTimeout(() => { if (btn.isConnected) btn.textContent = defaultLabel; }, 1800);
  }

  public showLanLobby(): void {
    this.engine.game.phase = "title";
    this.hud.updateSpectatorBar(false, this.net.spectatorCamMode, this.net.spectatorFollowSlot, 0);
    if (this.net.connected) this.lobbyTab = this.net.mode;

    const served = location.protocol.startsWith("http") && String(location.port) === String(NET_PORT);
    const joinVal = this.net.addr || (served ? location.hostname : "");
    const lc = this.net.lobbyConfig, isGuest = this.net.role === "guest", isConnected = this.net.connected, tab = this.lobbyTab;
    const venOpts = VENUE_ORDER.map((v): [string, string, string] => [v, VENUES[v].shortName, `${VENUES[v].name} (${VENUES[v].surfaceLabel})`]);
    const skyOpts = (["noon", "golden", "twilight", "night"] as SkyId[]).map((sk): [string, string] => [sk, PRESETS[sk].label.split(" ")[0]]);

    this.openCard(`
      <div class="top-meta"><div class="eyebrow">${tab === "online" ? "Online Multiplayer · 4-Letter Room Code · P2P" : "Local LAN · Zero-Internet Wi-Fi"}</div><div class="skill-pill"><span id="lanPill">Offline</span></div></div>
      <h1>Online &amp; LAN</h1>
      <div class="net-tabs" role="tablist" aria-label="Multiplayer connection mode">
        <button type="button" class="net-tab" data-nettab="online" aria-pressed="${tab === "online"}" ${isConnected ? "disabled" : ""}>Online (Room Code)</button>
        <button type="button" class="net-tab" data-nettab="lan" aria-pressed="${tab === "lan"}" ${isConnected ? "disabled" : ""}>Local LAN (Wi-Fi)</button>
      </div>
      <label class="field">Your Display Name<input id="lanName" maxlength="14" autocomplete="off" spellcheck="false" value="${escHtml(this.net.myName)}" placeholder="Player"></label>
      <div class="cust-group">
        <div class="cust-lbl"><span>Match Settings</span><span class="val-tag" id="lanCtrlTag">${isGuest ? "Controlled by Host" : "Host Controls"}</span></div>
        <div class="split-row"><div class="seg">${segBtns("ldisc", DISC_OPTS, lc.discipline, isGuest)}</div><div class="seg">${segBtns("lfmt", FMT_OPTS, lc.format, isGuest)}</div></div>
        <div class="split-row" id="lanSoloFillRow" ${lc.discipline === "doubles" ? "" : "hidden"}><span class="note">Empty Doubles Seats:</span><div class="seg">${segBtns("lfill", [["bot", "AI Bot Fill"], ["dual", "Dual-Control"]], lc.soloDoublesMode, isGuest)}</div></div>
        <div class="split-row"><div class="seg">${segBtns("lven", venOpts, lc.venue, isGuest)}</div><div class="seg">${segBtns("lsky", skyOpts, lc.sky, isGuest)}</div></div>
      </div>
      <div id="lanConnectGrid">${tab === "online" ? `
        <div class="lan-grid">
          <div class="lan-box"><b>Host Room</b><span class="note">Instant 4-letter room code for up to 4 players &amp; 6 spectators.</span><button class="play alt" id="hostBtn" type="button">Host Room</button></div>
          <div class="lan-box"><b>Join or Watch</b><input id="roomCodeInput" class="code-input" maxlength="4" autocomplete="off" spellcheck="false" placeholder="PALM" value="${escHtml(this.joinCodeDraft)}" aria-label="4-letter room code"><div class="join-actions"><button class="play alt" id="joinBtn" type="button">Join Game</button><button class="play ghost" id="watchBtn" type="button">Watch</button></div></div>
        </div>
        <details class="adv-signal" style="margin-top:8px"><summary><span>Advanced: Signaling Server</span><span id="sigUrlPreview">${escHtml(this.net.signalUrl)}</span></summary><div class="adv-signal-body"><input id="signalUrlInput" autocomplete="off" spellcheck="false" value="${escHtml(this.net.signalUrl)}" aria-label="Signaling server URL"><button class="lan-copy-btn" id="sigSaveBtn" type="button">Apply</button><button class="lan-copy-btn" id="sigResetBtn" type="button">Default</button></div></details>` : `
        <div class="lan-grid">
          <div class="lan-box"><b>Host LAN</b><span class="note">Requires <b>python3 lagoon-server.py</b> (port ${NET_PORT}) running locally.</span><button class="play alt" id="hostLanBtn" type="button">Host LAN</button></div>
          <div class="lan-box"><b>Join or Watch LAN</b><input id="lanAddr" autocomplete="off" spellcheck="false" placeholder="192.168.1.23" value="${escHtml(joinVal)}" aria-label="Host LAN address"><div class="join-actions"><button class="play alt" id="joinLanBtn" type="button">Join Game</button><button class="play ghost" id="watchLanBtn" type="button">Watch</button></div></div>
        </div>`}</div>
      <div id="lanRoomHero" hidden></div>
      <div id="lanSeatArea" class="seat-section" hidden></div>
      <div class="lan-status" id="lanStatus" aria-live="polite"></div>
      <div id="lanLobbyChat" hidden></div>
      <div class="row"><button class="play" id="lanStart" type="button" hidden>${ICO.play}<span>Start Match</span></button><button class="play ghost" id="lanBack" type="button">${isConnected ? "Leave Room" : "Back to Hub"}</button></div>`, { variant: "wide-card" });

    const nameIn = $<HTMLInputElement>("lanName");
    nameIn.oninput = () => { this.net.myName = nameIn.value.slice(0, 14); };
    this.onEach("[data-nettab]:not(:disabled)", (b) => { this.engine.sfx.ui(); this.lobbyTab = b.dataset.nettab as NetMode; this.net.err = ""; this.showLanLobby(); });
    const cfgBind = <K extends keyof typeof lc>(attr: string, key: K) =>
      this.onEach(`[data-${attr}]:not(:disabled)`, (b) => { this.engine.sfx.ui(); this.net.updateLobbyConfig({ [key]: b.dataset[attr] }); this.showLanLobby(); });
    cfgBind("ldisc", "discipline"); cfgBind("lfmt", "format"); cfgBind("lfill", "soloDoublesMode"); cfgBind("lven", "venue"); cfgBind("lsky", "sky");

    if (tab === "online") {
      const codeIn = document.getElementById("roomCodeInput") as HTMLInputElement | null;
      if (codeIn) {
        codeIn.oninput = () => { codeIn.value = normalizeRoomCode(codeIn.value); this.joinCodeDraft = codeIn.value; };
        codeIn.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); this.net.joinOnline(codeIn.value, nameIn.value, false); } };
      }
      this.onId("hostBtn", () => { this.engine.sfx.ui(); this.net.hostOnline(nameIn.value); });
      this.onId("joinBtn", () => { this.engine.sfx.ui(); this.net.joinOnline(codeIn?.value || "", nameIn.value, false); });
      this.onId("watchBtn", () => { this.engine.sfx.ui(); this.net.joinOnline(codeIn?.value || "", nameIn.value, true); });
      const syncSig = () => {
        const inp = document.getElementById("signalUrlInput") as HTMLInputElement | null; if (inp) inp.value = this.net.signalUrl;
        const prev = document.getElementById("sigUrlPreview"); if (prev) prev.textContent = this.net.signalUrl;
        this.engine.sfx.ui();
      };
      this.onId("sigSaveBtn", () => { const inp = document.getElementById("signalUrlInput") as HTMLInputElement | null; if (inp) { this.net.setSignalUrl(inp.value); syncSig(); } });
      this.onId("sigResetBtn", () => { try { localStorage.removeItem("lagoon-signal-url"); } catch {} this.net.signalUrl = resolveDefaultSignalUrl(); syncSig(); });
    } else {
      const addrIn = document.getElementById("lanAddr") as HTMLInputElement | null;
      this.onId("hostLanBtn", () => { this.engine.sfx.ui(); this.net.connectLan("host", "localhost", nameIn.value, false); });
      this.onId("joinLanBtn", () => { this.engine.sfx.ui(); this.net.connectLan("guest", addrIn?.value || "", nameIn.value, false); });
      this.onId("watchLanBtn", () => { this.engine.sfx.ui(); this.net.connectLan("guest", addrIn?.value || "", nameIn.value, true); });
      if (addrIn) addrIn.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); this.net.connectLan("guest", addrIn.value, nameIn.value, false); } };
    }

    $("lanStart").onclick = () => this.net.startHostMatch();
    $("lanBack").onclick = () => {
      this.engine.sfx.ui();
      if (this.net.connected || this.net.transport) { this.net.close(); this.showLanLobby(); } else this.showTitle();
    };
    this.refreshLanLobby();
  }

  public refreshLanLobby(): void {
    const st = document.getElementById("lanStatus");
    if (!st) return;
    const lc = this.net.lobbyConfig, isGuest = this.net.role === "guest", isConn = this.net.connected, isOnline = this.net.mode === "online";

    const ctrlTag = document.getElementById("lanCtrlTag"); if (ctrlTag) ctrlTag.textContent = isGuest ? "Controlled by Host" : "Host Controls";
    const fillRow = document.getElementById("lanSoloFillRow"); if (fillRow) fillRow.hidden = lc.discipline !== "doubles";
    document.querySelectorAll<HTMLButtonElement>("[data-nettab]").forEach((b) => { b.disabled = isConn || !!this.net.transport; });
    const syncSeg = (attr: string, cur: string) => document.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`).forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset[attr] === cur)); b.disabled = isGuest;
    });
    syncSeg("ldisc", lc.discipline); syncSeg("lfmt", lc.format); syncSeg("lfill", lc.soloDoublesMode); syncSeg("lven", lc.venue); syncSeg("lsky", lc.sky);

    const grid = document.getElementById("lanConnectGrid"); if (grid) grid.hidden = isConn;
    const back = document.getElementById("lanBack"); if (back) back.textContent = isConn || this.net.transport ? "Leave Room" : "Back to Hub";

    const hero = document.getElementById("lanRoomHero");
    if (hero) {
      if (isConn && ((isOnline && this.net.roomCode) || (!isOnline && this.net.role === "host"))) {
        const shareUrl = this.net.getInviteUrl(), isCode = isOnline && !!this.net.roomCode;
        const ips = this.net.ips.length ? this.net.ips.map((ip) => `<span class="ip">${escHtml(ip)}</span>`).join(" or ") : "<i>localhost</i>";
        hero.hidden = false;
        hero.innerHTML = `<div class="room-code-hero"><div class="room-code-meta"><span class="room-code-lbl">${isCode ? "Room Code · WebRTC P2P" : "Local LAN Host"}</span>${isCode ? `<span class="room-code-badge">${escHtml(this.net.roomCode)}</span>` : `<div>${ips}</div>`}</div><div class="lan-share-row" style="margin-top:0"><code class="lan-url" id="lanShareUrl">${escHtml(shareUrl)}</code><button class="lan-copy-btn" id="lanCopyBtn" type="button">${isCode ? "Copy Invite Link" : "Copy Link"}</button>${isCode ? `<button class="lan-copy-btn" id="codeCopyBtn" type="button">Copy Code</button>` : ""}</div></div>`;
        const linkBtn = document.getElementById("lanCopyBtn") as HTMLButtonElement | null;
        if (linkBtn) linkBtn.onclick = () => void this.copyText(shareUrl, linkBtn, isCode ? "Copy Invite Link" : "Copy Link");
        const codeBtn = document.getElementById("codeCopyBtn") as HTMLButtonElement | null;
        if (codeBtn) codeBtn.onclick = () => void this.copyText(this.net.roomCode, codeBtn, "Copy Code");
      } else { hero.hidden = true; hero.innerHTML = ""; }
    }

    const seatArea = document.getElementById("lanSeatArea");
    if (seatArea) {
      if (isConn) {
        const isDbl = lc.discipline === "doubles";
        const seatHtml = (slot: PlayerSlot, roleLbl: string) => {
          const seat = this.net.seats[slot], peer = seat.peerId ? this.net.peers.get(seat.peerId) : null;
          const isMine = this.net.mySlot === slot, isHost = !!peer?.isHost, occ = seat.kind === "human" && !!peer, canClick = !occ && isGuest;
          const av = this.net.getSlotAvatar(slot);
          const name = occ ? peer.name : seat.kind === "dual" ? "Open · Dual-Control" : `Open · ${CAST[seat.botRivalId]?.name || "Bot"} (AI)`;
          const pCls = isHost ? "host" : isMine ? "you" : canClick ? "join" : "";
          const pTxt = isHost ? "Host" : isMine ? "You" : occ ? `P${slot + 1}` : canClick ? "Sit Here" : seat.kind === "dual" ? "Dual" : "AI";
          return `<button type="button" class="seat-card ${isMine ? "mine" : occ ? "occupied" : "open"}" data-seat="${slot}" ${canClick ? "" : "disabled"}><span class="seat-card-left"><span class="seat-dot" style="background:${cssRgb(av.shirt)};border-color:${cssRgb(av.stripe)}"></span><span class="seat-name">${escHtml(name)}</span></span><span class="seat-pill ${pCls}">${roleLbl} · ${pTxt}</span></button>`;
        };
        const specs = this.net.getSpectators();
        const chips = specs.length ? specs.map((sp) => `<span class="spec-chip">${escHtml(sp.name)}${sp.id === this.net.myPeerId ? " (You)" : ""}</span>`).join("") : `<span class="note">None yet — up to 6 spectators can watch live.</span>`;
        seatArea.hidden = false;
        seatArea.innerHTML = `
          <div class="seat-grid">
            <div class="seat-team team0"><div class="seat-team-hdr"><span>Team A · Near Court</span><span>${isDbl ? "2 Seats" : "1 Seat"}</span></div>${seatHtml(0, "P1")}${isDbl ? seatHtml(2, "P3") : ""}</div>
            <div class="seat-team team1"><div class="seat-team-hdr"><span>Team B · Far Court</span><span>${isDbl ? "2 Seats" : "1 Seat"}</span></div>${seatHtml(1, "P2")}${isDbl ? seatHtml(3, "P4") : ""}</div>
          </div>
          <div class="spec-strip"><div class="spec-strip-names"><b>Spectators (${specs.length}/6):</b>${chips}</div>${isGuest ? `<button type="button" class="spec-switch-btn" id="seatSpecBtn" aria-pressed="${this.net.isSpectator}">${this.net.isSpectator ? "Spectating ✓" : "Watch as Spectator"}</button>` : ""}</div>`;
        this.onEach("#lanSeatArea [data-seat]:not(:disabled)", (b) => { this.engine.sfx.ui(); this.net.requestSeat(Number(b.dataset.seat) as PlayerSlot); });
        this.onId("seatSpecBtn", () => { this.engine.sfx.ui(); this.net.requestSeat("spectate"); });
      } else { seatArea.hidden = true; seatArea.innerHTML = ""; }
    }

    const humans = this.net.getHumanPlayerCount(), specs = this.net.getSpectators().length;
    let html = "", cls = "";
    if (this.net.transport && !isConn) html = `Connecting to <b>${escHtml(this.net.target)}</b>…`;
    else if (isConn && this.net.role === "host") {
      html = this.net.canStartMatch() ? `<b>${humans} player${humans > 1 ? "s" : ""}</b>${specs ? ` &amp; <b>${specs} spectator${specs > 1 ? "s" : ""}</b>` : ""} ready — press <b>Start Match</b>!`
        : isOnline ? `Room <b>${escHtml(this.net.roomCode)}</b> is live! Share the code or invite link — waiting for at least 1 opponent to join.` : `LAN room is live! Waiting for a buddy to join on Wi-Fi.`;
      cls = "ok";
    } else if (isConn && isGuest) {
      const roleDesc = this.net.isSpectator ? "Seated as <b>Spectator</b> (Umpire Chair POV)" : `Seated in <b>P${(this.net.mySlot ?? 0) + 1}</b>`;
      html = this.net.hasAnyPeer ? `Connected! ${roleDesc} · ${VENUES[lc.venue].name} (${lc.discipline}). Waiting for host to start…` : `Connected to server. Waiting for host…`;
      cls = "ok";
    } else {
      html = this.net.err || (this.lobbyTab === "online" ? `Press <b>Host Room</b> for a 4-letter code, or enter a friend's code to play or spectate.` : `Local LAN uses <b>python3 lagoon-server.py</b> (port ${NET_PORT}) with zero internet required.`);
      if (this.net.err) cls = "err";
    }
    st.innerHTML = html; st.className = `lan-status ${cls}`;

    const pill = document.getElementById("lanPill");
    if (pill) pill.textContent = isConn ? (this.net.hasAnyPeer ? `${humans}P${specs ? ` · ${specs}W` : ""}` : this.net.role === "host" ? (isOnline ? `Code ${this.net.roomCode}` : "Hosting") : "Connected") : "Offline";
    const startBtn = document.getElementById("lanStart") as HTMLButtonElement | null;
    if (startBtn) {
      startBtn.hidden = !(this.net.role === "host" && isConn);
      startBtn.disabled = !this.net.canStartMatch();
      startBtn.title = this.net.canStartMatch() ? "Start multiplayer match" : "Waiting for at least 2 seated players";
    }
    const chatSlot = document.getElementById("lanLobbyChat");
    if (chatSlot) {
      const show = isConn && this.net.hasAnyPeer;
      chatSlot.hidden = !show;
      if (show) this.chat.mountEmbedded(chatSlot, "lobby"); else this.chat.unmountEmbedded();
    }
  }

  public showNetMenu(): void {
    const modeLabel = this.net.mode === "online" ? `Room ${this.net.roomCode}` : "LAN Match";
    this.openCard(`
      <div class="eyebrow">${escHtml(modeLabel)} · Live</div>
      <h1>${this.net.isSpectator ? "Spectator Menu" : "Timeout?"}</h1>
      <p class="lede">${this.net.isSpectator ? "Switch cameras anytime with Tab or jump back to the live broadcast." : `The rally stays live for ${escHtml(this.net.getRoomSummaryName())} while this menu is open.`}</p>
      <div class="row"><button class="play" id="resumeBtn" type="button">Back to Court</button><button class="play ghost" id="leaveBtn" type="button">${this.net.isSpectator ? "Stop Watching" : "Leave Match"}</button></div>
      <div class="sec-lbl"><span>Settings</span></div>
      ${this.quickSettingsHtml({ showVenue: false, showAudioBtn: true })}`);
    $("resumeBtn").onclick = () => { this.engine.sfx.ui(); this.closeOverlay(); };
    $("leaveBtn").onclick = () => { this.engine.sfx.ui(); this.net.leave(); };
    this.bindQuickSettings("net");
  }

  public showNetEnd(): void {
    const g = this.engine.game, isHost = this.net.role === "host", stats = isHost ? g.stats : this.net.peerStats;
    const [t0, t1] = this.net.getLocalTeamNames(), prefix = this.net.mode === "online" ? `Room ${this.net.roomCode}` : "LAN Match";
    const headline = this.net.isSpectator ? `${escHtml(g.winner === 0 ? t0 : t1)} Wins!` : g.winner === 0 ? "You Win!" : `${escHtml(t1)} Wins`;
    const eyebrow = `${prefix} · ${this.net.isSpectator ? "Final" : g.winner === 0 ? "Pier Champion" : "Runner-up"}`;
    this.openCard(`
      <div class="top-meta"><div class="eyebrow">${escHtml(eyebrow)}</div></div>
      <div class="final-row"><h1>${headline}</h1><div class="final">${g.games[0]}–${g.games[1]}</div></div>
      ${statsGridHtml([[stats.fastestServe || "—", "Top MPH"], [stats.aces, "Aces"], [stats.winners, "Winners"], [stats.longestRally, "Max Rally"]])}
      <p class="lede">${isHost ? "Ready for another? Start an instant rematch for the whole room." : "Waiting for host to start a rematch…"}</p>
      <div id="lanPostChat"></div>
      <div class="row">${isHost ? `<button class="play" id="rematchBtn" type="button">Rematch</button>` : ""}<button class="play ghost" id="leaveBtn" type="button">Leave Room</button></div>`);
    const postChat = document.getElementById("lanPostChat");
    if (postChat && this.net.connected && this.net.hasAnyPeer) this.chat.mountEmbedded(postChat, "post");
    if (isHost) $("rematchBtn").onclick = () => (this.net.canStartMatch() ? this.net.startHostMatch() : this.showLanLobby());
    $("leaveBtn").onclick = () => { this.engine.sfx.ui(); this.net.leave(); };
  }
}
