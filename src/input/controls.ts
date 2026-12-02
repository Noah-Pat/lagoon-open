import { clamp } from "../core/constants";
import type { SettingsState, ShotIntent } from "../core/types";

export type KeyAction = "drive" | "slice" | "lob" | "drop" | "up" | "down" | "left" | "right";
export type DeviceId = "kb0" | "kb1" | "mouse" | "pad0" | "pad1" | "wii";
export type DeviceOwner = 0 | 1 | 2 | "split" | "auto";
export type KeyBindSet = Record<KeyAction, string[]>;
export interface ControlsConfig { owners: Record<DeviceId, DeviceOwner>; binds: [KeyBindSet, KeyBindSet]; }

export const KEY_ACTIONS: KeyAction[] = ["drive", "slice", "lob", "drop", "up", "down", "left", "right"];
export const ACTION_LABEL: Record<KeyAction, string> = {
  drive: "Drive / Serve", slice: "Slice", lob: "Lob", drop: "Drop Shot",
  up: "Move Up", down: "Move Back", left: "Move Left", right: "Move Right",
};
export const DEVICE_DEFS: Array<{ id: DeviceId; name: string; opts: DeviceOwner[] }> = [
  { id: "kb0", name: "Keyboard · Left keys", opts: [1, 2, 0] },
  { id: "kb1", name: "Keyboard · Right keys", opts: [1, 2, 0] },
  { id: "mouse", name: "Mouse / Touch", opts: ["split", 1, 2, 0] },
  { id: "pad0", name: "Gamepad 1", opts: ["auto", 1, 2, 0] },
  { id: "pad1", name: "Gamepad 2", opts: ["auto", 1, 2, 0] },
  { id: "wii", name: "Wii Remote", opts: [1, 2, 0] },
];
export const OWNER_LABEL: Record<string, string> = { split: "Split", auto: "Auto", "1": "P1", "2": "P2", "0": "Off" };

const CONTROLS_KEY = "lagoon-open-controls";
const DEFAULT_OWNERS: Record<DeviceId, DeviceOwner> = { kb0: 1, kb1: 2, mouse: "split", pad0: "auto", pad1: "auto", wii: 1 };
const DEFAULT_BINDS: [KeyBindSet, KeyBindSet] = [
  { drive: ["Space"], slice: ["KeyX", "ShiftLeft"], lob: ["KeyC"], drop: ["KeyV"], up: ["KeyW"], down: ["KeyS"], left: ["KeyA"], right: ["KeyD"] },
  { drive: ["Enter", "NumpadEnter"], slice: ["Slash", "ShiftRight", "Numpad0"], lob: ["Period", "NumpadDecimal"], drop: ["Comma", "Quote"], up: ["ArrowUp"], down: ["ArrowDown"], left: ["ArrowLeft"], right: ["ArrowRight"] },
];
const KEY_NAMES: Record<string, string> = {
  Space: "Space", Enter: "Enter", NumpadEnter: "Num Enter", Slash: "/", Period: ".", Comma: ",", Semicolon: ";", Quote: "'",
  BracketLeft: "[", BracketRight: "]", Backslash: "\\", Minus: "-", Equal: "=", Backquote: "`", Tab: "Tab", Backspace: "Backspace",
  ShiftLeft: "L Shift", ShiftRight: "R Shift", ControlLeft: "L Ctrl", ControlRight: "R Ctrl", AltLeft: "L Alt", AltRight: "R Alt",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", NumpadDecimal: "Num .",
};
const WII_IDS = [{ vendorId: 0x057e, productId: 0x0306 }, { vendorId: 0x057e, productId: 0x0330 }];
const isWii = (d: HIDDevice) => WII_IDS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId);

export const keyName = (code: string): string =>
  KEY_NAMES[code] || code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ");

const cloneDefaultControls = (): ControlsConfig => ({
  owners: { ...DEFAULT_OWNERS }, binds: [structuredClone(DEFAULT_BINDS[0]), structuredClone(DEFAULT_BINDS[1])],
});

function loadControls(): ControlsConfig {
  const cfg = cloneDefaultControls();
  try {
    const s = JSON.parse(localStorage.getItem(CONTROLS_KEY) || "null");
    if (s?.owners && typeof s.owners === "object") {
      for (const d of DEVICE_DEFS) if (d.opts.includes(s.owners[d.id])) cfg.owners[d.id] = s.owners[d.id];
    }
    if (Array.isArray(s?.binds)) {
      for (let i = 0; i < 2; i++) {
        const src = s.binds[i];
        if (!src || typeof src !== "object") continue;
        for (const a of KEY_ACTIONS) if (Array.isArray(src[a]) && src[a].every((x: unknown) => typeof x === "string")) cfg.binds[i][a] = [...src[a]];
      }
    }
  } catch {}
  return cfg;
}

function activeGamepads(): Gamepad[] {
  const out: Gamepad[] = [];
  try { for (const p of navigator.getGamepads?.() || []) if (p?.connected) out.push(p); } catch {}
  return out;
}

interface InputCallbacks {
  onSwing: (power: number, intent: ShotIntent) => void;
  onChargeUpdate: (active: boolean, power: number, intent: ShotIntent) => void;
  onArmLobToggle: () => void;
  onPauseToggle: () => void;
  onOverlayConfirm: () => void;
  onSkipReplay: () => boolean;
  onAudioUnlock: () => void;
  onWiiStatusChange: (connected: boolean, label: string, msg?: [string, string]) => void;
  onGamepadStatusChange: (connected: boolean, label: string) => void;
  isOverlayOpen: () => boolean;
  isServeReady: () => boolean;
  isChatOpen?: () => boolean;
  canChat?: () => boolean;
  onChatOpen?: () => void;
  onChatClose?: () => void;
  onQuickChat?: (slot: number) => void;
  isSpectator?: () => boolean;
  onSpectatorCycleCam?: () => void;
  isDuo?: () => boolean;
  onP2Swing?: (power: number, intent: ShotIntent) => void;
  getViewportSize: () => [number, number];
  getHandedness: () => "right" | "left";
}

interface HIDInputReportEvent extends Event { device: HIDDevice; reportId: number; data: DataView; }
interface HIDDevice extends EventTarget { vendorId: number; productId: number; opened: boolean; open(): Promise<void>; sendReport(reportId: number, data: BufferSource): Promise<void>; }
interface NavigatorHID extends EventTarget { getDevices(): Promise<HIDDevice[]>; requestDevice(options: { filters: Array<{ vendorId: number; productId: number }> }): Promise<HIDDevice[]>; }

export class InputController {
  public keys = new Set<string>();
  public touchy = false;
  public controls: ControlsConfig = loadControls();

  public wii = {
    dev: null as HIDDevice | null, armed: new Set<HIDDevice>(), lastErr: null as unknown, searchId: 0,
    g: { x: 0, y: 0, z: 1 }, reports: 0, lastT: 0, state: "idle" as "idle" | "armed" | "cool",
    peak: 0, startT: 0, sumX: 0, sumY: 0, sumZ: 0, sumN: 0,
    aWas: false, pWas: false, bHeld: false, dpL: false, dpR: false, dpU: false, dpD: false,
    lastMag: 0, motionPlusActive: false, gyroRoll: 0,
  };
  public gamepad = {
    connected: false, name: "", nx: 0, nz: 0, nx2: 0, nz2: 0,
    prevBtnsMap: new Map<number, boolean[]>(), chargeStart: 0, chargeIntent: "drive" as ShotIntent,
  };

  private ptrSamples = new Map<number, Array<{ x: number; y: number; t: number }>>();
  private pointerDownT = 0;
  private pointerBtn = 0;
  private pointerStartY = 0;
  private pointerPlayer: 0 | 1 | 2 = 1;
  private pointerIntent: ShotIntent = "drive";
  private keyChargeStart = 0;
  private keyChargeCode = "";
  private keyChargeIntent: ShotIntent = "drive";
  private lastSwingMs = -9000;
  private lastSwingMsP2 = -9000;
  private rebindHandler: ((code: string) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement, private settings: SettingsState, private cb: InputCallbacks) {
    this.bindPointer(); this.bindKeyboard(); this.bindHidEvents();
    window.addEventListener("gamepadconnected", (e) => {
      this.gamepad.connected = true; this.gamepad.name = e.gamepad.id.slice(0, 22);
      this.cb.onGamepadStatusChange(true, "Gamepad Ready");
    });
    window.addEventListener("gamepaddisconnected", () => {
      this.gamepad.connected = false; this.gamepad.name = "";
      this.cb.onGamepadStatusChange(false, "Gamepad");
    });
  }

  public saveControls(): void { try { localStorage.setItem(CONTROLS_KEY, JSON.stringify(this.controls)); } catch {} }
  public setDeviceOwner(dev: DeviceId, owner: DeviceOwner): void { this.controls.owners[dev] = owner; this.saveControls(); }
  public rebindKey(setIdx: 0 | 1, action: KeyAction, code: string): void {
    for (const s of this.controls.binds) for (const a of KEY_ACTIONS) s[a] = s[a].filter((k) => k !== code);
    this.controls.binds[setIdx][action] = [code]; this.saveControls();
  }
  public resetControls(): void { this.controls = cloneDefaultControls(); this.saveControls(); }
  public captureNextKey(handler: (code: string) => void): void { this.rebindHandler = handler; }
  public cancelKeyCapture(): void { this.rebindHandler = null; }

  public getDeviceNote(id: DeviceId): string {
    if (id === "kb0" || id === "kb1") {
      const s = this.controls.binds[id === "kb0" ? 0 : 1];
      const shots = (["drive", "slice", "lob", "drop"] as KeyAction[]).map((a) => keyName(s[a][0] || "—")).join(" · ");
      const move = (["up", "left", "down", "right"] as KeyAction[]).map((a) => keyName(s[a][0] || "—")).join("");
      return `${shots} · ${move}`;
    }
    if (id === "mouse") return "Split: left half of screen is P1, right half is P2";
    if (id === "wii") return this.wii.dev ? (this.wii.motionPlusActive ? "Connected (MotionPlus active)" : "Connected") : "Not connected (connect via Audio & Motion or Pause)";
    const p = activeGamepads()[id === "pad0" ? 0 : 1];
    if (p) return `Connected: ${p.id.replace(/\s*\(.*$/, "").slice(0, 34)}`;
    return id === "pad0" ? "Auto: P1, or P2 in Split Screen if only 1 pad" : "Auto: P2 in Split Screen · tap button to wake";
  }

  public ownerPlayer(dev: DeviceId): 0 | 1 | 2 {
    const o = this.controls.owners[dev];
    return o === 0 ? 0 : !this.cb.isDuo?.() ? 1 : o === 2 ? 2 : o === 1 ? 1 : 0;
  }

  private keyAction(code: string): { player: 0 | 1 | 2; action: KeyAction } | null {
    for (let s = 0; s < 2; s++) {
      for (const a of KEY_ACTIONS) if (this.controls.binds[s][a].includes(code)) return { player: this.ownerPlayer(s === 0 ? "kb0" : "kb1"), action: a };
    }
    return null;
  }

  private keyNudgeFor(player: 1 | 2): [number, number] {
    let nx = 0, nz = 0;
    for (let s = 0; s < 2; s++) {
      if (this.ownerPlayer(s === 0 ? "kb0" : "kb1") !== player) continue;
      const b = this.controls.binds[s], on = (a: KeyAction) => b[a].some((k) => this.keys.has(k));
      if (on("left")) nx++; if (on("right")) nx--; if (on("up")) nz++; if (on("down")) nz--;
    }
    if (this.wii.dev && this.ownerPlayer("wii") === player) {
      if (this.wii.dpL) nx++; if (this.wii.dpR) nx--; if (this.wii.dpU) nz++; if (this.wii.dpD) nz--;
    }
    return [nx, nz];
  }

  private readNudgeFor(player: 1 | 2): [number, number] {
    let [nx, nz] = this.keyNudgeFor(player);
    const gx = player === 1 ? this.gamepad.nx : this.gamepad.nx2, gz = player === 1 ? this.gamepad.nz : this.gamepad.nz2;
    if (Math.abs(gx) > 0.15) nx = clamp(nx + gx, -1, 1);
    if (Math.abs(gz) > 0.15) nz = clamp(nz + gz, -1, 1);
    return [clamp(nx, -1, 1), clamp(nz, -1, 1)];
  }

  public isBackHeld(): boolean { return this.keyNudgeFor(1)[1] < -0.4 || this.gamepad.nz < -0.45; }
  public isBackHeldP2(): boolean { return this.keyNudgeFor(2)[1] < -0.4 || this.gamepad.nz2 < -0.45; }
  public readNudge(): [number, number] { return this.readNudgeFor(1); }
  public readNudgeP2(): [number, number] { return this.readNudgeFor(2); }

  public poll(nowMs: number): void {
    const [start, intent]: [number, ShotIntent] =
      this.pointerDownT > 0 && this.pointerPlayer === 1 ? [this.pointerDownT, this.pointerIntent]
      : this.keyChargeStart > 0 ? [this.keyChargeStart, this.keyChargeIntent]
      : this.gamepad.chargeStart > 0 ? [this.gamepad.chargeStart, this.gamepad.chargeIntent] : [0, "drive"];
    const held = start > 0 ? nowMs - start : 0;
    if (held > 110 && !this.cb.isOverlayOpen()) this.cb.onChargeUpdate(true, clamp((held - 90) / 340, 0.25, 1), intent);
    else this.cb.onChargeUpdate(false, 0, "drive");
    this.pollGamepad(nowMs);
  }

  private playerAt(clientX: number): 0 | 1 | 2 {
    const o = this.controls.owners.mouse;
    if (o === 0) return 0;
    if (!this.cb.isDuo?.()) return 1;
    if (o !== "split") return o === 2 ? 2 : 1;
    const r = this.canvas.getBoundingClientRect();
    return clientX - r.left >= r.width * 0.5 ? 2 : 1;
  }

  private lastSwingFor(p: 0 | 1 | 2): number { return p === 2 && this.cb.isDuo?.() ? this.lastSwingMsP2 : this.lastSwingMs; }

  private fireSwingFor(p: 0 | 1 | 2, power: number, intent: ShotIntent): void {
    if (!p) return;
    if (p === 2 && this.cb.isDuo?.()) { this.lastSwingMsP2 = performance.now(); this.cb.onP2Swing?.(power, intent); return; }
    this.lastSwingMs = performance.now(); this.cb.onChargeUpdate(false, 0, "drive"); this.cb.onSwing(power, intent);
  }

  private bindPointer(): void {
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") this.touchy = true;
      this.ptrSamples.set(e.pointerId, []); this.cb.onAudioUnlock();
      if (this.cb.isChatOpen?.()) { this.cb.onChatClose?.(); return; }
      if (this.cb.onSkipReplay() || this.cb.isOverlayOpen() || this.cb.isSpectator?.() || e.pointerType !== "mouse") return;
      const player = this.playerAt(e.clientX);
      if (!player) return;
      this.pointerDownT = performance.now(); this.pointerBtn = e.button; this.pointerStartY = e.clientY; this.pointerPlayer = player;
      const back = player === 2 ? this.isBackHeldP2() : this.isBackHeld();
      this.pointerIntent = e.button === 1 || e.altKey ? "lob" : e.button === 2 || e.shiftKey ? (back ? "drop" : "slice") : "drive";
    });

    this.canvas.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") this.touchy = true;
      if (this.cb.isOverlayOpen() || this.cb.isSpectator?.() || (e.pointerType !== "touch" && !this.settings.hoverFlick)) return;
      const t = performance.now();
      let samples = this.ptrSamples.get(e.pointerId);
      if (!samples) this.ptrSamples.set(e.pointerId, (samples = []));
      samples.push({ x: e.clientX, y: e.clientY, t });
      while (samples.length && t - samples[0].t > 85) samples.shift();
      if (samples.length < 3) return;
      const a = samples[0], b = samples[samples.length - 1], dtm = b.t - a.t;
      if (dtm < 12) return;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
      const [W, H] = this.cb.getViewportSize(), v = (d / dtm) / Math.min(W, H) * 1000, thr = this.touchy ? 2.0 : 2.75;
      const player = this.playerAt(a.x);
      if (!player || v <= thr || t - this.lastSwingFor(player) <= 280) return;
      const up = -dy / (d || 1);
      const intent: ShotIntent = up > 0.84 && v < thr + 1.6 ? "lob" : up < -0.58 && v < thr + 1.2 ? "drop" : up < -0.42 ? "slice" : "drive";
      this.pointerDownT = 0; this.fireSwingFor(player, clamp((v - thr) / 4.8, 0.22, 1), intent); samples.length = 0;
    });

    this.canvas.addEventListener("pointercancel", (e) => this.ptrSamples.delete(e.pointerId));
    this.canvas.addEventListener("pointerup", (e) => {
      this.ptrSamples.delete(e.pointerId);
      if (e.pointerType !== "mouse" || !this.pointerDownT) return;
      const held = performance.now() - this.pointerDownT; this.pointerDownT = 0;
      if (this.cb.isOverlayOpen() || this.cb.isSpectator?.() || !this.pointerPlayer) return;
      const pwr = held < 130 ? 0.68 : clamp((held - 70) / 310, 0.5, 1);
      const back = this.pointerPlayer === 2 ? this.isBackHeldP2() : this.isBackHeld();
      let intent = this.pointerIntent;
      if (this.pointerBtn === 0 && this.pointerStartY - e.clientY > 34) intent = "lob";
      else if (this.pointerBtn === 2 && (e.clientY - this.pointerStartY > 38 || back)) intent = "drop";
      this.fireSwingFor(this.pointerPlayer, pwr, intent);
    });
  }

  private bindKeyboard(): void {
    window.addEventListener("keydown", (e) => {
      if (this.rebindHandler) { e.preventDefault(); const fn = this.rebindHandler; this.rebindHandler = null; fn(e.code); return; }
      if (e.metaKey || e.ctrlKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (this.cb.isChatOpen?.()) { if (e.code === "Escape") { e.preventDefault(); this.cb.onChatClose?.(); } return; }

      if (!this.cb.isOverlayOpen() && this.cb.canChat?.()) {
        if (e.code === "KeyT") {
          e.preventDefault(); this.keys.clear(); this.keyChargeStart = 0; this.keyChargeCode = "";
          this.cb.onChargeUpdate(false, 0, "drive"); this.cb.onChatOpen?.(); return;
        }
        if (!e.repeat && /^Digit[1-4]$/.test(e.code)) {
          e.preventDefault(); this.cb.onAudioUnlock(); this.cb.onQuickChat?.(Number(e.code.charAt(5)) - 1); return;
        }
      }

      this.keys.add(e.code); this.cb.onAudioUnlock();
      if (this.cb.onSkipReplay()) { e.preventDefault(); return; }
      if (e.code === "Escape" || e.code === "KeyP") { e.preventDefault(); this.cb.onPauseToggle(); return; }
      if (e.code === "Tab" && !this.cb.isOverlayOpen() && this.cb.isSpectator?.()) { e.preventDefault(); this.cb.onSpectatorCycleCam?.(); return; }
      if (e.code === "Enter" && this.cb.isOverlayOpen()) { e.preventDefault(); this.cb.onOverlayConfirm(); return; }
      if (this.cb.isOverlayOpen() || e.repeat || this.cb.isSpectator?.()) return;

      const ka = this.keyAction(e.code);
      if (!ka) return;
      e.preventDefault();
      if (!ka.player) return;
      const back = ka.player === 2 ? this.isBackHeldP2() : this.isBackHeld();
      if (ka.action === "drive") {
        if (ka.player === 1 && !this.cb.isServeReady()) { this.keyChargeStart = performance.now(); this.keyChargeCode = e.code; this.keyChargeIntent = "drive"; }
        else this.fireSwingFor(ka.player, 0.78, "drive");
      } else if (ka.action === "slice") this.fireSwingFor(ka.player, 0.74, back ? "drop" : "slice");
      else if (ka.action === "lob") this.fireSwingFor(ka.player, 0.72, "lob");
      else if (ka.action === "drop") this.fireSwingFor(ka.player, 0.56, "drop");
    });

    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
      if (this.keyChargeStart > 0 && e.code === this.keyChargeCode) {
        const held = performance.now() - this.keyChargeStart, intent = this.keyChargeIntent;
        this.keyChargeStart = 0; this.keyChargeCode = "";
        if (!this.cb.isOverlayOpen() && !this.cb.isChatOpen?.()) {
          this.fireSwingFor(1, held < 120 ? 0.74 : clamp((held - 60) / 310, 0.56, 1), intent);
        }
      }
    });
  }

  private pollGamepad(nowMs: number): void {
    this.gamepad.nx = this.gamepad.nz = this.gamepad.nx2 = this.gamepad.nz2 = 0;
    const list = activeGamepads();
    if (!list.length) return;
    if (!this.gamepad.connected) {
      this.gamepad.connected = true; this.gamepad.name = list[0].id.slice(0, 22);
      this.cb.onGamepadStatusChange(true, list.length >= 2 ? "2 Gamepads" : "Gamepad Ready");
    }
    const duo = !!this.cb.isDuo?.(), auto: Array<1 | 2> = duo ? (list.length >= 2 ? [1, 2] : [2, 2]) : [1, 1];

    for (let pi = 0; pi < Math.min(list.length, 2); pi++) {
      const pad = list[pi], o = this.controls.owners[pi === 0 ? "pad0" : "pad1"];
      const player: 0 | 1 | 2 = o === "auto" ? auto[pi] : o === 0 ? 0 : !duo ? 1 : o === 2 ? 2 : 1;
      const prev = this.gamepad.prevBtnsMap.get(pad.index) || new Array<boolean>(16).fill(false);
      const pr = (i: number) => !!(pad.buttons[i]?.pressed || (pad.buttons[i]?.value ?? 0) > 0.5);
      const dn = (i: number) => pr(i) && !prev[i], up = (i: number) => !pr(i) && prev[i];

      if (player !== 0) {
        const ax = Math.abs(pad.axes[0] || 0) > 0.2 ? -(pad.axes[0] || 0) : 0;
        const az = Math.abs(pad.axes[1] || 0) > 0.2 ? -(pad.axes[1] || 0) : 0;
        const nx = clamp(ax + (pr(14) ? 1 : 0) - (pr(15) ? 1 : 0), -1, 1);
        const nz = clamp(az + (pr(12) ? 1 : 0) - (pr(13) ? 1 : 0), -1, 1);
        if (player === 1) { this.gamepad.nx = clamp(this.gamepad.nx + nx, -1, 1); this.gamepad.nz = clamp(this.gamepad.nz + nz, -1, 1); }
        else { this.gamepad.nx2 = clamp(this.gamepad.nx2 + nx, -1, 1); this.gamepad.nz2 = clamp(this.gamepad.nz2 + nz, -1, 1); }
      }

      const saveBtns = () => { const next = new Array<boolean>(16); for (let i = 0; i < 16; i++) next[i] = pr(i); this.gamepad.prevBtnsMap.set(pad.index, next); };
      if (dn(0) || dn(1) || dn(2) || dn(3) || dn(9)) { this.cb.onAudioUnlock(); if (this.cb.onSkipReplay()) { saveBtns(); continue; } }

      if (dn(9)) this.cb.onPauseToggle();
      else if (this.cb.isOverlayOpen()) { if (dn(0)) this.cb.onOverlayConfirm(); }
      else if (player !== 0 && !this.cb.isSpectator?.()) {
        const back = player === 2 ? this.isBackHeldP2() : this.isBackHeld();
        if (player === 1) {
          if (dn(0)) { if (this.cb.isServeReady()) this.fireSwingFor(1, 0.75, "drive"); else { this.gamepad.chargeStart = nowMs; this.gamepad.chargeIntent = "drive"; } }
          if (up(0) && this.gamepad.chargeStart > 0) {
            const held = nowMs - this.gamepad.chargeStart; this.gamepad.chargeStart = 0;
            this.fireSwingFor(1, held < 120 ? 0.74 : clamp((held - 60) / 310, 0.56, 1), "drive");
          }
          if (dn(7)) this.fireSwingFor(1, 0.8, "drive");
          if (dn(1) || dn(6)) this.fireSwingFor(1, 0.74, back ? "drop" : "slice");
        } else {
          if (dn(0) || dn(7)) this.fireSwingFor(2, 0.8, "drive");
          if (dn(1) || dn(6)) this.fireSwingFor(2, 0.74, back ? "drop" : "slice");
        }
        if (dn(2)) this.fireSwingFor(player, 0.56, "drop");
        if (dn(3)) this.fireSwingFor(player, 0.72, "lob");
      }
      saveBtns();
    }
  }

  public rumble(ms: number): void {
    const d = this.wii.dev;
    if (d) d.sendReport(0x11, new Uint8Array([0x11])).then(() => setTimeout(() => d.sendReport(0x11, new Uint8Array([0x10])).catch(() => {}), ms)).catch(() => {});
    for (const p of activeGamepads()) {
      const act = (p as unknown as { vibrationActuator?: { playEffect?: (t: string, o: Record<string, number>) => Promise<void> } })?.vibrationActuator;
      if (act?.playEffect) {
        act.playEffect("dual-rumble", { startDelay: 0, duration: ms, weakMagnitude: clamp(ms / 130, 0.25, 0.9), strongMagnitude: clamp(ms / 150, 0.2, 0.85) }).catch(() => {});
        break;
      }
    }
  }

  public rumblePattern(arr: number[]): void {
    let t = 0; arr.forEach((ms, i) => { if (i % 2 === 0) setTimeout(() => this.rumble(ms), t); t += ms; });
  }

  private setWiiReporting(d: HIDDevice): Promise<void> {
    return d.sendReport(0x12, new Uint8Array([0x04, this.settings.wiiMotionPlus && this.wii.motionPlusActive ? 0x35 : 0x31]));
  }

  private async armWii(d: HIDDevice): Promise<void> {
    try { if (!d.opened) await d.open(); } catch (e) { this.wii.lastErr = e; return; }
    if (!this.wii.armed.has(d)) { d.addEventListener("inputreport", (ev) => this.onWiiReport(ev as HIDInputReportEvent)); this.wii.armed.add(d); }
    try { await d.sendReport(0x15, new Uint8Array([0x00])); } catch (e) { this.wii.lastErr = e; }
    if (this.settings.wiiMotionPlus) {
      try {
        const buf = new Uint8Array(21); buf.set([0x04, 0xa6, 0x00, 0xfe, 0x01, 0x04]);
        await d.sendReport(0x16, buf); this.wii.motionPlusActive = true;
      } catch { this.wii.motionPlusActive = false; }
    }
    try { await this.setWiiReporting(d); } catch (e) { this.wii.lastErr = e; }
  }

  public async connectWii(interactive = true): Promise<void> {
    if (this.wii.dev) return;
    const navHid = (navigator as unknown as { hid?: NavigatorHID }).hid;
    if (!navHid) { if (interactive) this.cb.onWiiStatusChange(false, "Wii Remote", ["Wii Remote", "Needs Chrome or Edge on desktop"]); return; }
    let devs: HIDDevice[] = [];
    try {
      devs = (await navHid.getDevices()).filter(isWii);
      if (!devs.length && interactive) await navHid.requestDevice({ filters: WII_IDS });
      devs = (await navHid.getDevices()).filter(isWii);
    } catch (e) { this.cb.onWiiStatusChange(false, "Wii Remote", ["Device Picker", (e as Error).message || String(e)]); return; }
    if (!devs.length) return;
    this.cb.onWiiStatusChange(false, "Searching…"); this.wii.lastErr = null;
    const id = ++this.wii.searchId;
    await Promise.all(devs.map((d) => this.armWii(d)));
    setTimeout(() => {
      if (this.wii.dev || id !== this.wii.searchId) return;
      this.cb.onWiiStatusChange(false, "Wii Remote", interactive
        ? ["No remote answered", this.wii.lastErr ? String((this.wii.lastErr as Error).message || this.wii.lastErr) : "Press a button on the synced remote & retry"]
        : undefined);
    }, 2000);
  }

  private bindHidEvents(): void {
    const navHid = (navigator as unknown as { hid?: NavigatorHID }).hid;
    if (!navHid?.addEventListener) return;
    navHid.addEventListener("disconnect", (ev) => {
      const d = (ev as unknown as { device: HIDDevice }).device;
      this.wii.armed.delete(d);
      if (d === this.wii.dev) { this.wii.dev = null; this.wii.motionPlusActive = false; this.cb.onWiiStatusChange(false, "Wii Remote"); }
    });
    navHid.addEventListener("connect", (ev) => {
      const d = (ev as unknown as { device: HIDDevice }).device;
      if (isWii(d) && !this.wii.dev) void this.armWii(d);
    });
  }

  private onWiiReport(e: HIDInputReportEvent): void {
    if (!this.wii.dev) {
      this.wii.dev = e.device; this.wii.reports = 0; this.wii.state = "idle";
      e.device.sendReport(0x11, new Uint8Array([0x10])).catch(() => {});
      this.cb.onWiiStatusChange(true, this.wii.motionPlusActive ? "Wii Motion+" : "Wii Ready", ["Wii Remote Connected", "Swing like a real racket!"]);
      this.rumble(140);
    }
    if (e.device !== this.wii.dev) return;
    const dv = e.data;
    if (e.reportId === 0x20) { this.setWiiReporting(this.wii.dev).catch(() => {}); return; }
    if (e.reportId !== 0x31 && e.reportId !== 0x30 && e.reportId !== 0x35) return;

    const b0 = dv.getUint8(0), b1 = dv.getUint8(1), w = this.wii;
    w.dpL = !!(b0 & 1); w.dpR = !!(b0 & 2); w.dpD = !!(b0 & 4); w.dpU = !!(b0 & 8);
    const a = !!(b1 & 8), pauseBtn = !!(b1 & 0x80) || !!(b0 & 0x10), wp = this.ownerPlayer("wii");
    w.bHeld = !!(b1 & 4);

    if (a && !w.aWas) {
      this.cb.onAudioUnlock();
      if (this.cb.onSkipReplay()) { w.aWas = a; return; }
      if (this.cb.isOverlayOpen()) this.cb.onOverlayConfirm();
      else if (this.cb.isServeReady()) this.fireSwingFor(wp, 0.75, "drive");
      else if (wp === 1) this.cb.onArmLobToggle();
    }
    if (pauseBtn && !w.pWas) this.cb.onPauseToggle();
    w.aWas = a; w.pWas = pauseBtn;
    if ((e.reportId !== 0x31 && e.reportId !== 0x35) || dv.byteLength < 5) return;
    if (e.reportId === 0x35 && dv.byteLength >= 11 && (dv.getUint8(10) & 2)) {
      w.gyroRoll = ((dv.getUint8(6) | ((dv.getUint8(9) & 0xfc) << 6)) - 8063) / 2000;
    }

    const now = performance.now(), dt = w.lastT ? clamp((now - w.lastT) / 1000, 0.002, 0.05) : 0.01;
    w.lastT = now; w.reports++;
    const rx = (dv.getUint8(2) - 0x80) / 25, ry = (dv.getUint8(3) - 0x80) / 25, rz = (dv.getUint8(4) - 0x80) / 25;
    const alpha = 1 - Math.exp(-dt / (w.state === "armed" ? 2 : 0.18));
    w.g.x += (rx - w.g.x) * alpha; w.g.y += (ry - w.g.y) * alpha; w.g.z += (rz - w.g.z) * alpha;
    if (w.reports < 15) return;

    const lx = rx - w.g.x, ly = ry - w.g.y, lz = rz - w.g.z;
    const mag = Math.hypot(lx, ly, lz) * clamp(this.settings.wiiSensitivity || 1, 0.5, 2);
    w.lastMag = mag;
    const lastMs = this.lastSwingFor(wp);
    if (w.state === "cool") { if (mag < 1 && now - lastMs > 300) w.state = "idle"; return; }
    if (w.state === "idle" && mag > 1.7 && now - lastMs > 300) {
      w.state = "armed"; w.peak = mag; w.startT = now; w.sumX = lx; w.sumY = ly; w.sumZ = lz; w.sumN = 1;
    } else if (w.state === "armed") {
      if (mag > w.peak) w.peak = mag;
      if (mag >= w.peak * 0.7) { w.sumX += lx; w.sumY += ly; w.sumZ += lz; w.sumN++; }
      if (now - w.startT > 75) {
        if (w.peak >= 1.85) {
          const gln = Math.hypot(w.g.x, w.g.y, w.g.z) || 1;
          const up = (w.sumX * w.g.x + w.sumY * w.g.y + w.sumZ * w.g.z) / (w.sumN * gln);
          const gyroSlice = w.motionPlusActive && w.gyroRoll * (this.cb.getHandedness() === "left" ? -1 : 1) < -1.1;
          const intent: ShotIntent = w.bHeld && (w.dpD || w.peak < 2.35) ? "drop" : w.bHeld || up < -0.55 || gyroSlice ? "slice" : "drive";
          this.fireSwingFor(wp, clamp((w.peak - 1.55) / 3.1, 0.18, 1), intent);
          w.state = "cool";
        } else w.state = "idle";
      }
    }
  }
}
