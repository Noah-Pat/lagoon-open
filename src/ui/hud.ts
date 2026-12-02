import { CAST, QUALITY_TIERS, VENUES } from "../core/constants";
import type { CareerState, GameState, PlayerSlot, SettingsState, ShotIntent, SpectatorCamMode, TrainingState } from "../core/types";
import { getSituationBadge, pointLabel } from "../game/rules";

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const escHtml = (s: string) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));

export class HudController {
  private msgTimer = 0;
  private fbTimers: [number, number] = [0, 0];
  private speedTimer = 0;
  public wiiConnected = false;
  public wiiLabel = "Wii Remote";
  public gpConnected = false;
  public gpLabel = "Gamepad";

  public setBootProgress(pct: number, label: string): void {
    const fill = $("bootFill"), status = $("bootStatus");
    if (fill) fill.style.width = `${Math.round(pct * 100)}%`;
    if (status) status.textContent = `Loading 3D asset: ${label}…`;
  }

  public hideBootLoader(): void { const el = $("bootLoader"); if (el) el.hidden = true; }

  public showMsg(big: string, small: string, ms: number): void {
    $("msgBig").textContent = big;
    $("msgSmall").textContent = small || "";
    $("msg").classList.add("show");
    window.clearTimeout(this.msgTimer);
    this.msgTimer = window.setTimeout(() => $("msg").classList.remove("show"), ms);
  }

  private showFeedback(id: string, slot: 0 | 1, label: string, detail?: string, isCrit = false): void {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = "";
    const b = document.createElement("b");
    b.textContent = label;
    el.append(b);
    if (detail) el.append(" · " + detail);
    el.classList.toggle("crit", !!isCrit);
    el.classList.add("show");
    window.clearTimeout(this.fbTimers[slot]);
    this.fbTimers[slot] = window.setTimeout(() => el.classList.remove("show"), 1450);
  }

  public feedback(label: string, detail?: string, isCrit = false): void { this.showFeedback("feedback", 0, label, detail, isCrit); }
  public feedback2(label: string, detail?: string, isCrit = false): void { this.showFeedback("feedback2", 1, label, detail, isCrit); }

  public updateTelemetry(game: GameState, mph?: number, isRocket?: boolean): void {
    const sp = $("speedPill"), rp = $("rallyPill");
    if (mph && mph > 20) {
      $("speedVal").textContent = String(Math.round(mph));
      sp.classList.toggle("rocket", !!isRocket);
      sp.classList.add("show");
      window.clearTimeout(this.speedTimer);
      this.speedTimer = window.setTimeout(() => sp.classList.remove("show"), 2600);
    }
    const showRally = game.rally >= 3 && game.mode !== "training";
    if (showRally) $("rallyVal").textContent = String(game.rally);
    rp.classList.toggle("show", showRally);
    $("lobBadge").classList.toggle("show", !!game.lobArmed);
  }

  public updatePing(ms: number | null): void {
    const el = $("pingPill");
    if (!el) return;
    el.hidden = ms == null;
    if (ms == null) { el.classList.remove("good", "warn", "bad"); return; }
    $("pingVal").textContent = String(ms);
    el.classList.toggle("good", ms < 60);
    el.classList.toggle("warn", ms >= 60 && ms <= 140);
    el.classList.toggle("bad", ms > 140);
  }

  public updateChargeMeter(active: boolean, power: number, intent: ShotIntent): void {
    $("chargeMeter").hidden = !active;
    if (!active) return;
    $("chargeFill").style.width = `${Math.round(power * 100)}%`;
    $("chargeLbl").textContent = intent === "slice" ? "SLICE" : intent === "drop" ? "DROP" : intent === "lob" ? "LOB" : "POWER";
  }

  private setMeter(elId: string, pinId: string, visible: boolean, pct: number): void {
    const el = document.getElementById(elId);
    if (!el) return;
    el.hidden = !visible;
    const pin = visible ? document.getElementById(pinId) : null;
    if (pin) pin.style.bottom = `${pct}%`;
  }

  public updateServeMeter(visible: boolean, pct: number): void { this.setMeter("serveMeter", "servePin", visible, pct); }
  public updateServeMeter2(visible: boolean, pct: number): void { this.setMeter("serveMeter2", "servePin2", visible, pct); }

  public updateSplitHud(active: boolean): void {
    document.getElementById("stage")?.classList.toggle("duo", active);
    for (const id of ["duoDivider", "duoTag1", "duoTag2"]) { const el = document.getElementById(id); if (el) el.hidden = !active; }
    if (!active) { document.getElementById("feedback2")?.classList.remove("show"); this.updateServeMeter2(false, 0); }
  }

  public updateReplayBanner(visible: boolean, label = "INSTANT REPLAY"): void {
    $("replayBanner").hidden = !visible;
    if (visible) $("replayLabel").textContent = label;
  }

  public updateHawkEyeBanner(visible: boolean, isIn = true, distCm = 0, lineLabel = "Line"): void {
    $("hawkeyeBanner").hidden = !visible;
    if (!visible) return;
    const v = $("hawkeyeVerdict");
    v.textContent = isIn ? "IN" : "OUT";
    v.className = `he-verdict ${isIn ? "in" : "out"}`;
    $("hawkeyeDist").textContent = `${distCm.toFixed(1)} cm · ${lineLabel}`;
  }

  public updateScoreHud(game: GameState, oppName: string, team0Name?: string, netBadge = "ONLINE"): void {
    const inMenu = game.phase === "title" || game.phase === "customizer", dbl = game.config.discipline === "doubles";
    $("score").hidden = game.mode === "training" || inMenu;
    const menuBtn = document.getElementById("menuBtn"); if (menuBtn) menuBtn.hidden = inMenu;
    const accent = document.getElementById("bsAccent"); if (accent) accent.className = `bs-accent ${game.config.venue}`;
    const vLbl = document.getElementById("bsVenueLbl"); if (vLbl) vLbl.textContent = VENUES[game.config.venue].name.toUpperCase();

    const o = CAST[game.config.oppId] || CAST.reef;
    $("youNameHud").textContent = team0Name || (game.mode === "duo" ? (dbl ? "P1 + Partner" : "P1") : (dbl ? "You + Partner" : "You"));
    $("modeTagHud").hidden = !dbl;
    $("oppNameHud").textContent = oppName;
    $("oppTierHud").textContent = game.mode === "net" ? netBadge : game.mode === "duo" ? "2P LOCAL"
      : game.mode === "endless" ? "ENDLESS" : game.mode === "tournament" ? "CUP" : o.tierLabel;
    this.updateSplitHud(game.mode === "duo" && !inMenu);

    for (const i of [0, 1] as const) {
      $("g" + i).textContent = String(game.games[i]);
      $("p" + i).textContent = pointLabel(game.pts, i, game.tiebreak, game.tbPts);
      $("srv" + i).classList.toggle("on", game.server === i);
    }
    const badge = $("scoreBadge"), txt = getSituationBadge(game);
    badge.textContent = txt; badge.hidden = !txt;
  }

  public updateSpectatorBar(visible: boolean, camMode: SpectatorCamMode, followSlot: PlayerSlot, watcherCount: number, followLabel?: string): void {
    const bar = document.getElementById("specBar");
    if (!bar) return;
    bar.hidden = !visible;
    document.body.classList.toggle("is-spectating", visible);
    if (!visible) return;
    const c = document.getElementById("specCount"); if (c) c.textContent = `LIVE · ${Math.max(1, watcherCount)} watching`;
    const f = document.getElementById("specFollowBtn"); if (f) f.textContent = followLabel ? `Follow: ${followLabel}` : `Follow P${followSlot + 1}`;
    bar.querySelectorAll<HTMLButtonElement>("[data-scam]").forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.scam === camMode)));
  }

  public updateTrainHud(t: TrainingState, career: CareerState, visible: boolean): void {
    $("trainHud").hidden = !visible;
    const menuBtn = document.getElementById("menuBtn"); if (menuBtn && visible) menuBtn.hidden = false;
    if (!visible) return;
    const isRally = t.drill === "rally";
    $("trScoreLbl").textContent = isRally ? "Streak" : "Score";
    $("trComboLbl").textContent = isRally ? "Lives" : "Combo";
    $("trTimeLbl").textContent = isRally ? "Elapsed" : "Time";
    $("trScore").textContent = String(isRally ? t.rallyStreak : t.score);
    $("trCombo").textContent = isRally ? "♥".repeat(Math.max(0, t.lives)) : `×${Math.min(5, 1 + 0.25 * Math.max(0, t.combo - 1)).toFixed(2)}`;
    const te = $("trTime");
    te.textContent = isRally ? `${t.time.toFixed(0)}s` : t.time.toFixed(1);
    te.classList.toggle("low", !isRally && t.time < 10);
    $("trBest").textContent = String(Math.max(career.trainingBest[t.drill], t.score));
  }

  public setHint(
    game: GameState, oppName: string, wii: boolean, gp: boolean, touchy: boolean, training: TrainingState,
    opts?: { isSpectator?: boolean; myFocusSlot?: PlayerSlot; serverName?: string },
  ): void {
    const h = $("hint"), ph = game.phase;
    let txt = "";
    if (opts?.isSpectator && game.mode === "net" && ph !== "title" && ph !== "matchOver") {
      txt = `<strong>Spectating Live.</strong> Press <strong>Tab</strong> to switch camera · <strong>T</strong> chat · <strong>1–4</strong> quick-chat`;
    } else if (game.mode === "duo") {
      if (ph === "serveReady" || ph === "toss") {
        txt = game.server === 0
          ? `<strong>P1 Serve:</strong> Space / LMB left half · <strong>WASD</strong> shade · <strong>P2:</strong> Enter / Arrows / Right half`
          : `<strong>P2 Serve:</strong> Enter / LMB right half · <strong>Arrows</strong> shade · <strong>P1:</strong> Space / WASD / Left half`;
      } else if (ph === "rally") {
        txt = `<strong>P1:</strong> Space Drive · X Slice · C Lob · WASD &nbsp;|&nbsp; <strong>P2:</strong> Enter Drive · / Slice · . Lob · Arrows (or Gamepad)`;
      }
    } else {
      const how = wii ? "swing Wii Remote" : gp ? "press A (hold to charge)" : touchy ? "swipe" : "click LMB (hold to charge) or press Space";
      const isMyServe = game.server === 0 && (game.config.discipline !== "doubles" || game.mode !== "net" || game.serverSlot === (opts?.myFocusSlot ?? 0));
      const chatTip = game.mode === "net" ? " · <strong>T</strong> chat · <strong>1–4</strong> quick" : "";
      if ((ph === "serveReady" || ph === "toss") && game.mode === "net" && !isMyServe) {
        txt = `<strong>${escHtml(opts?.serverName || oppName)} is serving.</strong> Get ready! · <strong>T</strong> chat · <strong>1–4</strong> quick-chat`;
      } else if (ph === "serveReady") txt = `<strong>Your serve.</strong> ${cap(how)} to toss, then strike at the golden apex for a <strong>Rocket Serve</strong>!${chatTip}`;
      else if (ph === "toss") txt = `<strong>Strike at the golden peak!</strong> Hit the top zone for 130+ MPH.`;
      else if (ph === "cpuServe" || ph === "rally") txt = `${cap(how)} · <strong>RMB / X</strong> slice · <strong>V / S+RMB</strong> drop shot · <strong>C</strong> lob · <strong>WASD</strong> shade/rush net${chatTip}.`;
      else if (ph === "training") {
        txt = training.drill === "rings" ? `Hit glowing rings for ×5.0 combos! <strong>Early</strong> = cross-court · <strong>Late</strong> = down the line · <strong>V</strong> = drop shot.`
          : training.drill === "rally" ? `Keep the accelerating rally alive! Don't miss 3 times — extreme reaches trigger an auto-<strong>Dive Save</strong>.`
          : `Land serves & blistering returns inside the glowing target zones!`;
      }
    }
    h.innerHTML = txt; h.hidden = !txt;
  }

  public updateToolbar(settings: SettingsState, skyLabel: string): void {
    const set = (id: string, txt: string) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set("qsSkyLbl", settings.skyOverride === "auto" ? "Sky: Auto" : `Sky: ${skyLabel.split(" ")[0]}`);
    set("qsQualLbl", `Quality: ${QUALITY_TIERS[settings.qualityIdx]?.name || "Ultra"}`);
    set("qsSndLbl", settings.muted ? "Muted" : "Sound: On");
    document.getElementById("qsSndBtn")?.setAttribute("aria-pressed", String(!settings.muted));
  }

  public updateWiiToolbar(connected: boolean, label: string): void {
    this.wiiConnected = connected; this.wiiLabel = label;
    document.getElementById("qsWiiLed")?.classList.toggle("on", connected);
    const lbl = document.getElementById("qsWiiLbl"); if (lbl) lbl.textContent = label;
  }

  public updateGamepadToolbar(connected: boolean, label: string): void { this.gpConnected = connected; this.gpLabel = label; }
}
