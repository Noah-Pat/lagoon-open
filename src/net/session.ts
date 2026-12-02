import {
  BUDDY_AVATAR, CAST, clamp, DEFAULT_BOT_RIVALS, emptyMatchStats, generateRoomCode, isValidRoomCode,
  L, lerp, normalizeRoomCode, PRESETS, VENUES,
} from "../core/constants";
import type {
  AvatarConfig, MatchStats, NetLobbyConfig, NetMode, PlayerSlot, PlayerState, RoomPeerInfo,
  SeatAssignment, SeatKind, ShotIntent, ShotTag, SkyId, SpectatorCamMode, SwingAnimType, VenueId,
} from "../core/types";
import type { GameEngine } from "../game/engine";
import { pointBannerText } from "../game/rules";
import { physStep } from "../physics/ballPhysics";
import { fastForwardBall, restoreBall, SIM_TICK_DT, snapshotBall, StateHistoryRing, SwingPredictor } from "./prediction";
import { LanWsTransport, NET_PORT, type NetTransport, normalizeSignalUrl, resolveDefaultSignalUrl, WebRtcTransport } from "./transport";

export { NET_PORT, resolveDefaultSignalUrl };

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const SPEC_CAM_ORDER: SpectatorCamMode[] = ["umpire", "broadcast", "courtside", "follow", "orbit"];
const VALID_INTENTS: ShotIntent[] = ["drive", "slice", "lob", "drop"];
const PAN_IDX: Record<string, number> = { hit: 2, bounce: 1, net: 0, squeak: 0, splash: 0, dive: 0, slide: 0 };

const mkDefaultSeats = (): [SeatAssignment, SeatAssignment, SeatAssignment, SeatAssignment] => [
  { kind: "human", peerId: null, botRivalId: DEFAULT_BOT_RIVALS[0] },
  { kind: "bot", peerId: null, botRivalId: DEFAULT_BOT_RIVALS[1] },
  { kind: "bot", peerId: null, botRivalId: DEFAULT_BOT_RIVALS[2] },
  { kind: "bot", peerId: null, botRivalId: DEFAULT_BOT_RIVALS[3] },
];

const smoothRtt = (prev: number | undefined | null, rtt: number): number | null => {
  if (prev != null && rtt > 4000) return null;
  return prev == null ? rtt : rtt < prev ? prev * 0.35 + rtt * 0.65 : prev * 0.6 + rtt * 0.4;
};

interface NetUiHooks {
  refreshLobby: () => void;
  showTitle: () => void;
  showNetEnd: () => void;
  showMsg: (big: string, small: string, ms: number) => void;
  feedback: (label: string, detail?: string, isCrit?: boolean) => void;
  updateTelemetry: (mph?: number, isRocket?: boolean) => void;
  updateHud: () => void;
  setHint: () => void;
  updatePing: (ms: number | null) => void;
  updateSpectatorBar: () => void;
  hideOverlayForMatch: () => void;
  onChat?: (senderName: string, senderSlot: PlayerSlot | "spec", text: string, quick: boolean) => void;
  onChatReset?: () => void;
}

interface NetEvent { k: string; a: unknown[]; f?: string; n?: string; slot?: PlayerSlot; seq?: number; }

export class MultiplayerController {
  public transport: NetTransport | null = null;
  public mode: NetMode = "online";
  public role: "host" | "guest" | null = null;
  public connected = false;
  public roomCode = "";
  public signalUrl = resolveDefaultSignalUrl();
  public myPeerId = "";
  public mySlot: PlayerSlot | null = null;
  public myName = "";
  public ips: string[] = [];
  public err = "";
  public addr = "";
  public target = "";
  public pingMs: number | null = null;

  public peers = new Map<string, RoomPeerInfo>();
  public seats = mkDefaultSeats();
  public lobbyConfig: NetLobbyConfig = { discipline: "singles", format: "3games", venue: "pier", sky: "golden", soloDoublesMode: "bot" };
  public peerStats: MatchStats = emptyMatchStats();
  public aimNext: "team0" | "team1" | null = null;
  public spectatorCamMode: SpectatorCamMode = "umpire";
  public spectatorFollowSlot: PlayerSlot = 0;

  private lastCheerAt = 0;
  private simTick = 0;
  private simTickAcc = 0;
  private history = new StateHistoryRing();
  private ackSeq: [number, number, number, number] = [0, 0, 0, 0];
  private slotNudgeRaw = Array.from({ length: 4 }, () => ({ x: 0, z: 0 }));
  private slotNudgeSmooth = Array.from({ length: 4 }, () => ({ x: 0, z: 0 }));
  private slotLastSwing: [number, number, number, number] = [-9, -9, -9, -9];
  private slotLobArmed: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private peerPings = new Map<string, number>();
  private peerLastPongId = new Map<string, number>();

  private predictor = new SwingPredictor();
  private nextSwingSeq = 1;
  private estHostTick = 0;
  private hostId = "";
  private preferSpectate = false;
  private evq: NetEvent[] = [];
  private lastSend = 0;
  private sentNx = 9;
  private sentNz = 9;
  private lastNudgeT = 0;
  private lastPingT = 0;
  private pingSeq = 0;
  private lastPongId = 0;
  private pingSmooth: number | null = null;
  private lastSentPhase = "";
  private lastMarksSig = "";
  private prevPhase: string | null = null;
  private hudKey = "";

  constructor(private engine: GameEngine, private ui: NetUiHooks) {
    try { this.myName = localStorage.getItem("lagoon-name") || ""; this.addr = localStorage.getItem("lagoon-addr") || ""; } catch {}
    this.engine.renderer.vfx.mirrorCoords = (x, z) =>
      this.engine.netCtx === "remote" && this.engine.netActorSlot % 2 === 1 ? [-x, L - z] : [x, z];
    this.engine.renderer.vfx.onBroadcastFx = (f, a) => {
      if (this.isHostLive() && !this.engine.netPredictMode) this.evq.push({ k: "fx", f, a, seq: this.engine.netActorSeq });
    };
    this.engine.sfx.onBroadcastSfx = (n, a) => {
      if (this.isHostLive() && !this.engine.netPredictMode) this.evq.push({ k: "sfx", n, a, seq: this.engine.netActorSeq });
    };
  }

  public get isSpectator(): boolean { return this.connected && this.mySlot === null; }
  public get isMirroredView(): boolean { return this.mySlot === 1 || this.mySlot === 3; }
  public get localFocusSlot(): PlayerSlot { return this.mySlot === null ? this.spectatorFollowSlot : ((this.isMirroredView ? this.mySlot ^ 1 : this.mySlot) as PlayerSlot); }
  public get hasAnyPeer(): boolean { return this.getRemotePeerCount() > 0; }

  public getRemotePeerCount(): number {
    let n = 0; for (const p of this.peers.values()) if (p.id !== this.myPeerId) n++; return n;
  }
  public getSpectators(): RoomPeerInfo[] { return Array.from(this.peers.values()).filter((p) => p.slot === null); }
  public getHumanPlayerCount(): number {
    let n = 0; for (const p of this.peers.values()) if (p.slot !== null) n++; return n;
  }
  public canStartMatch(): boolean {
    if (this.role !== "host" || !this.connected) return false;
    return this.lobbyConfig.discipline === "singles" ? this.seats[0].kind === "human" && this.seats[1].kind === "human" : this.getHumanPlayerCount() >= 2;
  }
  public isHostLive(): boolean { return this.role === "host" && this.connected && this.engine.game.mode === "net"; }
  public isRemoteClient(): boolean { return this.role === "guest" && this.connected && this.engine.game.mode === "net"; }
  public getSeatKinds(): [SeatKind, SeatKind, SeatKind, SeatKind] { return [this.seats[0].kind, this.seats[1].kind, this.seats[2].kind, this.seats[3].kind]; }
  public getBotRivalId(slot: PlayerSlot): string { return this.seats[slot].botRivalId || DEFAULT_BOT_RIVALS[slot]; }

  public getSlotAvatar(slot: PlayerSlot): AvatarConfig {
    const s = this.seats[slot];
    if (s.kind === "human" && s.peerId) { const p = this.peers.get(s.peerId); if (p) return p.avatar; }
    if (s.kind === "dual") {
      const leadId = this.seats[(slot - 2) as PlayerSlot].peerId;
      const lead = leadId ? this.peers.get(leadId) : null;
      if (lead) return lead.avatar;
    }
    return CAST[s.botRivalId]?.avatar || BUDDY_AVATAR;
  }

  public getSlotName(slot: PlayerSlot): string {
    const s = this.seats[slot];
    if (s.kind === "human" && s.peerId) return this.peers.get(s.peerId)?.name || `P${slot + 1}`;
    return s.kind === "dual" ? "Partner" : `${CAST[s.botRivalId]?.name || "Bot"} (AI)`;
  }

  public getLocalSlotAvatars(): AvatarConfig[] {
    const c = [0, 1, 2, 3].map((i) => this.getSlotAvatar(i as PlayerSlot));
    return this.isMirroredView ? [c[1], c[0], c[3], c[2]] : c;
  }

  public getLocalTeamNames(): [string, string] {
    const dbl = this.lobbyConfig.discipline === "doubles";
    const t0 = dbl ? `${this.getSlotName(0)} & ${this.getSlotName(2)}` : this.getSlotName(0);
    const t1 = dbl ? `${this.getSlotName(1)} & ${this.getSlotName(3)}` : this.getSlotName(1);
    return this.isMirroredView ? [t1, t0] : [t0, t1];
  }

  public getRoomSummaryName(): string {
    if (this.mode === "online" && this.roomCode) return `Room ${this.roomCode}`;
    const others = Array.from(this.peers.values()).filter((p) => p.id !== this.myPeerId);
    return others.length === 1 ? others[0].name : others.length > 1 ? `${others.length + 1} in room` : "LAN";
  }

  public getInviteUrl(): string {
    if (this.mode === "online" && this.roomCode) {
      const base = typeof location !== "undefined" && location.protocol.startsWith("http")
        ? `${location.origin}${location.pathname}` : `http://localhost:${NET_PORT}/`;
      return `${base}?room=${this.roomCode}`;
    }
    return `http://${this.ips[0] || (typeof location !== "undefined" ? location.hostname : "localhost")}:${NET_PORT}`;
  }

  public setSpectatorCamera(mode: SpectatorCamMode, followSlot?: PlayerSlot): void {
    this.spectatorCamMode = mode;
    if (followSlot !== undefined) this.spectatorFollowSlot = followSlot;
    this.ui.updateSpectatorBar();
  }

  public cycleSpectatorCamera(): void {
    if (!this.isSpectator) return;
    if (this.spectatorCamMode === "follow") {
      const nextSlot = ((this.spectatorFollowSlot + 1) % (this.lobbyConfig.discipline === "doubles" ? 4 : 2)) as PlayerSlot;
      if (nextSlot !== 0) { this.spectatorFollowSlot = nextSlot; this.ui.updateSpectatorBar(); return; }
      this.spectatorFollowSlot = 0;
    }
    this.spectatorCamMode = SPEC_CAM_ORDER[(SPEC_CAM_ORDER.indexOf(this.spectatorCamMode) + 1) % SPEC_CAM_ORDER.length];
    this.ui.updateSpectatorBar();
  }

  public sendSpectatorCheer(): boolean {
    if (!this.isSpectator || !this.connected || !this.transport) return false;
    const now = performance.now();
    if (now - this.lastCheerAt < 2800) return false;
    this.lastCheerAt = now;
    this.transport.sendTo(this.hostId, { t: "cheer" }, "reliable");
    this.engine.sfx.crowdGasp();
    return true;
  }

  public setSignalUrl(url: string): void {
    this.signalUrl = normalizeSignalUrl(url);
    try { localStorage.setItem("lagoon-signal-url", this.signalUrl); } catch {}
  }

  public updateLobbyConfig(partial: Partial<NetLobbyConfig>): void {
    Object.assign(this.lobbyConfig, partial);
    if (this.role === "host") { this.recomputeSeatDefaults(); if (this.connected) this.broadcastRoster(); }
    this.ui.refreshLobby();
  }

  private recomputeSeatDefaults(): void {
    const dbl = this.lobbyConfig.discipline === "doubles";
    const fill: SeatKind = this.lobbyConfig.soloDoublesMode === "dual" ? "dual" : "bot";
    for (const s of [2, 3] as const) {
      if (!dbl) {
        const pid = this.seats[s].peerId;
        if (pid) { const p = this.peers.get(pid); if (p) p.slot = null; }
        this.seats[s].peerId = null; this.seats[s].kind = "bot";
      } else if (!this.seats[s].peerId) {
        this.seats[s].kind = this.seats[(s - 2) as PlayerSlot].kind === "human" ? fill : "bot";
      }
    }
    if (!this.seats[1].peerId) this.seats[1].kind = "bot";
  }

  public requestSeat(target: PlayerSlot | "spectate"): void {
    if (!this.connected) return;
    if (this.role === "host") { this.assignPeerSeat(this.myPeerId, target); this.broadcastRoster(); this.ui.refreshLobby(); }
    else this.transport?.sendTo(this.hostId, { t: "seat", target }, "reliable");
  }

  private assignPeerSeat(peerId: string, target: PlayerSlot | "spectate"): boolean {
    const peer = this.peers.get(peerId);
    if (!peer || (peer.isHost && target !== 0)) return false;
    if (target === "spectate") {
      if (peer.isHost && this.engine.game.mode === "net") return false;
      if (peer.slot !== null) { this.seats[peer.slot].peerId = null; this.seats[peer.slot].kind = "bot"; peer.slot = null; }
      if (peerId === this.myPeerId) this.mySlot = null;
      this.recomputeSeatDefaults();
      return true;
    }
    if ((this.lobbyConfig.discipline !== "doubles" && target >= 2) || (this.seats[target].kind === "human" && this.seats[target].peerId && this.seats[target].peerId !== peerId)) return false;
    if (peer.slot !== null) { this.seats[peer.slot].peerId = null; this.seats[peer.slot].kind = "bot"; }
    this.seats[target].peerId = peerId; this.seats[target].kind = "human"; peer.slot = target;
    if (peerId === this.myPeerId) this.mySlot = target;
    this.recomputeSeatDefaults();
    return true;
  }

  private pickInitialSeat(wantSpectate: boolean): PlayerSlot | null {
    if (wantSpectate || this.engine.game.mode === "net") return null;
    for (const s of (this.lobbyConfig.discipline === "doubles" ? [1, 2, 3, 0] : [1, 0]) as PlayerSlot[]) {
      if (this.seats[s].kind !== "human" || !this.seats[s].peerId) return s;
    }
    return null;
  }

  private broadcastRoster(): void {
    if (this.role !== "host" || !this.transport) return;
    this.transport.broadcast({
      t: "roster", cfg: this.lobbyConfig, seats: this.seats, peers: Array.from(this.peers.values()), live: this.engine.game.mode === "net" ? 1 : 0,
    }, "reliable");
  }

  private applyRosterPayload(m: Record<string, unknown>): void {
    if (m.cfg && typeof m.cfg === "object") Object.assign(this.lobbyConfig, m.cfg);
    if (Array.isArray(m.seats) && m.seats.length === 4) this.seats = m.seats as typeof this.seats;
    if (Array.isArray(m.peers)) {
      this.peers.clear();
      for (const raw of m.peers as RoomPeerInfo[]) {
        this.peers.set(raw.id, raw);
        if (raw.id === this.myPeerId) this.mySlot = raw.slot;
      }
    }
  }

  public hostOnline(nameRaw: string, customCode?: string): void {
    const norm = customCode ? normalizeRoomCode(customCode) : "";
    this.openSession("online", "host", { nameRaw, roomCode: isValidRoomCode(norm) ? norm : generateRoomCode(), spectate: false });
  }

  public joinOnline(codeRaw: string, nameRaw: string, spectate = false): void {
    const code = normalizeRoomCode(codeRaw);
    if (!isValidRoomCode(code)) { this.err = "Enter a valid 4-letter room code (e.g. PALM)."; this.ui.refreshLobby(); return; }
    this.openSession("online", "guest", { nameRaw, roomCode: code, spectate });
  }

  public connectLan(role: "host" | "guest", addrRaw: string, nameRaw: string, spectate = false): void {
    let host = String(addrRaw || "").trim().replace(/^(wss?|https?):\/\//i, "").replace(/\/.*$/, "") || "localhost";
    if (!/:\d+$/.test(host) && !host.startsWith("[")) host += ":" + NET_PORT;
    if (role === "guest") { this.addr = String(addrRaw || "").trim(); try { localStorage.setItem("lagoon-addr", this.addr); } catch {} }
    this.openSession("lan", role, { nameRaw, lanHost: host, spectate });
  }

  private openSession(mode: NetMode, role: "host" | "guest", opts: { nameRaw: string; roomCode?: string; lanHost?: string; spectate: boolean }): void {
    this.close();
    this.mode = mode; this.role = role; this.err = ""; this.roomCode = opts.roomCode || "";
    this.target = mode === "online" ? `Room ${this.roomCode}` : (opts.lanHost || "localhost");
    this.preferSpectate = opts.spectate;
    this.myName = (opts.nameRaw || this.myName || (role === "host" ? "Host" : opts.spectate ? "Spectator" : "Player")).trim().slice(0, 14) || "Player";
    try { localStorage.setItem("lagoon-name", this.myName); } catch {}

    const handlers = {
      onReady: (localId: string) => {
        this.myPeerId = localId; this.connected = true;
        if (role === "host") {
          this.hostId = localId; this.mySlot = 0;
          this.peers.set(localId, { id: localId, name: this.myName, avatar: structuredClone(this.engine.career.avatar), slot: 0, isHost: true, pingMs: 0 });
          this.seats[0] = { kind: "human", peerId: localId, botRivalId: DEFAULT_BOT_RIVALS[0] };
          this.recomputeSeatDefaults();
        }
        this.ui.refreshLobby();
      },
      onPeerOpen: (peerId: string) => {
        if (role === "guest") { if (this.mode === "online") this.hostId = peerId; this.sendJoinHello(peerId); }
        else if (this.mode === "lan") this.broadcastRoster();
        this.ui.refreshLobby();
      },
      onPeerClose: (peerId: string, reason?: string) => this.handlePeerDisconnect(peerId, reason),
      onMessage: (fromPeerId: string, msg: Record<string, unknown>) => this.onMessage(fromPeerId, msg),
      onSysInfo: (ips: string[]) => { this.ips = ips; this.ui.refreshLobby(); },
      onError: (message: string) => { this.err = message; this.ui.refreshLobby(); },
      onClose: (reason?: string) => {
        const wasPlaying = this.engine.game.mode === "net", prevErr = this.err;
        this.close(); this.err = prevErr || reason || "Disconnected.";
        if (wasPlaying) { this.ui.showTitle(); this.ui.showMsg("Match Ended", this.err, 3400); }
        else this.ui.refreshLobby();
      },
    };
    this.transport = mode === "online"
      ? new WebRtcTransport(this.roomCode, role === "host", this.signalUrl, handlers)
      : new LanWsTransport(opts.lanHost || `localhost:${NET_PORT}`, role === "host", handlers);
    this.ui.refreshLobby();
  }

  private sendJoinHello(toPeerId?: string): void {
    if (!this.transport) return;
    const msg = { t: "hello", name: this.myName, avatar: this.engine.career.avatar, spec: this.preferSpectate ? 1 : 0 };
    if (toPeerId && this.mode === "online") this.transport.sendTo(toPeerId, msg, "reliable");
    else this.transport.broadcast(msg, "reliable");
  }

  private handlePeerDisconnect(peerId: string, _reason?: string): void {
    if (this.role === "guest" && peerId === this.hostId) {
      const wasPlaying = this.engine.game.mode === "net";
      this.close(); this.err = "The host closed the room.";
      if (wasPlaying) { this.ui.showTitle(); this.ui.showMsg("Match Ended", "The host left the match.", 3400); }
      else this.ui.refreshLobby();
      return;
    }
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId); this.peerPings.delete(peerId); this.peerLastPongId.delete(peerId);
    if (this.role !== "host") return;

    if (peer.slot !== null) {
      this.seats[peer.slot].peerId = null; this.seats[peer.slot].kind = "bot";
      this.recomputeSeatDefaults();
      if (this.engine.game.mode === "net") {
        if (this.lobbyConfig.discipline === "singles") {
          this.ui.showTitle(); this.ui.showMsg("Match Ended", `${peer.name} left the match.`, 3200);
        } else {
          this.ui.showMsg("AI Subbed In", `${peer.name} left — AI took over`, 2200);
          this.evq.push({ k: "msg", a: ["AI Subbed In", `${peer.name} left — AI took over`, 2200] });
          this.ui.updateHud(); this.engine.updateLed();
        }
      }
    }
    this.broadcastRoster(); this.ui.refreshLobby(); this.ui.updateSpectatorBar();
  }

  public close(): void {
    const tr = this.transport; this.transport = null;
    this.connected = false; this.role = null; this.myPeerId = ""; this.mySlot = null; this.hostId = "";
    this.peers.clear(); this.peerPings.clear(); this.peerLastPongId.clear();
    this.pingSeq = this.lastPongId = 0; this.seats = mkDefaultSeats();
    this.pingMs = this.pingSmooth = this.prevPhase = null;
    this.lastSentPhase = this.lastMarksSig = this.hudKey = "";
    this.evq.length = 0; this.history.clear(); this.predictor.reset(); this.ackSeq = [0, 0, 0, 0];
    this.ui.updatePing(null); this.ui.updateSpectatorBar(); this.ui.onChatReset?.();
    tr?.close();
  }

  public leave(): void {
    this.transport?.broadcast({ t: "bye" }, "reliable");
    this.close(); this.err = ""; this.ui.showTitle();
  }

  public pushEvent(e: { k: string; a: unknown[]; slot?: PlayerSlot; seq?: number }): void {
    if (!this.isHostLive() || this.engine.netPredictMode) return;
    this.evq.push(e);
    if (this.evq.length > 260) this.evq.splice(0, 120);
  }

  public sendChat(text: string, quick = false): boolean {
    if (!this.connected || !this.transport || !this.hasAnyPeer) return false;
    const clean = String(text || "").trim().slice(0, 160);
    if (!clean) return false;
    const msg = { t: "chat", name: this.myName, slot: this.mySlot === null ? "spec" : this.mySlot, text: clean, q: quick ? 1 : 0 };
    if (this.role === "host") this.transport.broadcast(msg, "reliable");
    else this.transport.sendTo(this.hostId, msg, "reliable");
    return true;
  }

  private onMessage(fromPeerId: string, m: Record<string, unknown>): void {
    switch (m.t) {
      case "hello": {
        if (this.role !== "host") return;
        const name = String(m.name || "Player").trim().slice(0, 14) || "Player";
        const avatar: AvatarConfig = m.avatar && typeof m.avatar === "object"
          ? { ...BUDDY_AVATAR, ...(m.avatar as Partial<AvatarConfig>) } : structuredClone(BUDDY_AVATAR);
        const existing = this.peers.get(fromPeerId);
        const slot = existing ? existing.slot : this.pickInitialSeat(!!m.spec);
        this.peers.set(fromPeerId, { id: fromPeerId, name, avatar, slot, isHost: false, pingMs: this.peerPings.get(fromPeerId) ?? null });
        if (slot !== null) { this.seats[slot].peerId = fromPeerId; this.seats[slot].kind = "human"; }
        this.recomputeSeatDefaults(); this.broadcastRoster();
        if (!existing) {
          this.engine.sfx.ui();
          this.ui.showMsg(slot === null ? "Spectator Joined" : "Player Joined!", `${name} ${slot === null ? "watching as Spectator" : `joined seat P${slot + 1}`}`, 1600);
        }
        if (this.engine.game.mode === "net" && this.transport) {
          this.transport.sendTo(fromPeerId, { t: "start", cfg: this.lobbyConfig, seats: this.seats, peers: Array.from(this.peers.values()), midMatch: 1 }, "reliable");
          this.sendImmediateSnapshotTo(fromPeerId);
        }
        this.ui.refreshLobby(); this.ui.updateSpectatorBar();
        break;
      }
      case "roster":
        if (this.role !== "guest") return;
        this.hostId = fromPeerId; this.applyRosterPayload(m);
        if (this.myPeerId && !this.peers.has(this.myPeerId)) this.sendJoinHello(this.hostId);
        this.ui.refreshLobby(); this.ui.updateSpectatorBar();
        if (this.engine.game.mode === "net") { this.ui.updateHud(); this.engine.updateLed(); }
        break;
      case "seat": {
        if (this.role !== "host" || this.engine.game.mode === "net") return;
        const target = m.target === "spectate" ? "spectate" : (Number(m.target) as PlayerSlot);
        if ((target === "spectate" || (target >= 0 && target <= 3)) && this.assignPeerSeat(fromPeerId, target)) {
          this.broadcastRoster(); this.ui.refreshLobby();
        }
        break;
      }
      case "ping":
        this.transport?.sendTo(fromPeerId, { t: "pong", ts: m.ts, id: m.id }, "reliable");
        break;
      case "pong": {
        if (typeof m.ts !== "number") break;
        const pid = typeof m.id === "number" ? m.id : 0, rtt = Math.max(1, performance.now() - m.ts);
        if (this.role === "host") {
          if (pid > 0 && pid < (this.peerLastPongId.get(fromPeerId) || 0)) break;
          if (pid > 0) this.peerLastPongId.set(fromPeerId, pid);
          const s = smoothRtt(this.peerPings.get(fromPeerId), rtt);
          if (s === null) break;
          const rounded = Math.round(s);
          this.peerPings.set(fromPeerId, rounded);
          const p = this.peers.get(fromPeerId); if (p) p.pingMs = rounded;
          let maxPing = 0; for (const v of this.peerPings.values()) if (v > maxPing) maxPing = v;
          this.pingMs = maxPing || null;
        } else {
          if (pid > 0 && pid < this.lastPongId) break;
          if (pid > 0) this.lastPongId = pid;
          const s = smoothRtt(this.pingSmooth, rtt);
          if (s === null) break;
          this.pingSmooth = s; this.pingMs = Math.round(s);
        }
        this.ui.updatePing(this.pingMs);
        break;
      }
      case "ev": if (this.role === "guest" && Array.isArray(m.ev)) for (const e of m.ev as NetEvent[]) this.applyEvent(e); break;
      case "start": if (this.role === "guest") this.guestStart(fromPeerId, m); break;
      case "s": if (this.role === "guest") this.applySnapshot(m); break;
      case "sw": {
        if (this.role !== "host") break;
        const peer = this.peers.get(fromPeerId);
        if (peer && peer.slot !== null) {
          this.handleRemoteSwing(peer.slot, Number(m.seq) || 0, Number(m.tk) || this.simTick, Number(m.p) || 0, String(m.i) as ShotIntent, clamp(Number(m.nx) || 0, -1, 1), clamp(Number(m.nz) || 0, -1, 1));
        }
        break;
      }
      case "nud": {
        if (this.role !== "host") break;
        const peer = this.peers.get(fromPeerId);
        if (peer && peer.slot !== null) { this.slotNudgeRaw[peer.slot].x = clamp(Number(m.x) || 0, -1, 1); this.slotNudgeRaw[peer.slot].z = clamp(Number(m.z) || 0, -1, 1); }
        break;
      }
      case "chat": {
        const text = typeof m.text === "string" ? m.text.trim().slice(0, 160) : "";
        if (!text) return;
        if (this.role === "host") {
          const sender = this.peers.get(fromPeerId);
          const sName = sender?.name || String(m.name || "Player");
          const sSlot: PlayerSlot | "spec" = sender && sender.slot !== null ? sender.slot : "spec";
          this.ui.onChat?.(sName, sSlot, text, !!m.q);
          this.transport?.broadcast({ t: "chat", name: sName, slot: sSlot, text, q: m.q ? 1 : 0 }, "reliable", fromPeerId);
        } else {
          const raw = m.slot;
          const mapped: PlayerSlot | "spec" = typeof raw === "number" && raw >= 0 && raw <= 3 ? ((this.isMirroredView ? raw ^ 1 : raw) as PlayerSlot) : "spec";
          this.ui.onChat?.(String(m.name || "Player"), mapped, text, !!m.q);
        }
        break;
      }
      case "cheer":
        if (this.role === "host" && this.engine.game.mode === "net") {
          this.engine.crowd.cheer = Math.min(1, this.engine.crowd.cheer + 0.35);
          this.engine.crowd.hop = 0; this.engine.sfx.crowdGasp();
        }
        break;
      case "bye": this.handlePeerDisconnect(fromPeerId, "Left the room"); break;
    }
  }

  public startHostMatch(): void {
    if (!this.canStartMatch() || !this.transport) return;
    this.evq.length = 0; this.history.clear(); this.simTick = this.simTickAcc = 0;
    this.ackSeq = [0, 0, 0, 0]; this.slotLastSwing = [-9, -9, -9, -9]; this.slotLobArmed = [false, false, false, false];
    for (let i = 0; i < 4; i++) { this.slotNudgeRaw[i].x = this.slotNudgeRaw[i].z = this.slotNudgeSmooth[i].x = this.slotNudgeSmooth[i].z = 0; }
    this.aimNext = null; this.recomputeSeatDefaults();

    const { discipline, format, venue, sky } = this.lobbyConfig;
    this.engine.startMatch({ discipline, format, venue, sky }, "net");
    this.ui.hideOverlayForMatch(); this.ui.updateSpectatorBar();
    this.transport.broadcast({ t: "start", cfg: this.lobbyConfig, seats: this.seats, peers: Array.from(this.peers.values()), midMatch: 0 }, "reliable");
  }

  private handleRemoteSwing(slot: PlayerSlot, seq: number, clientTick: number, power: number, intent: ShotIntent, nx: number, nz: number): void {
    if (!this.isHostLive() || this.engine.game.paused) return;
    const safeIntent: ShotIntent = VALID_INTENTS.includes(intent) ? intent : "drive";
    const isTeam1 = slot === 1 || slot === 3, localSlot = (isTeam1 ? slot ^ 1 : slot) as 0 | 2;
    const allowDual = this.engine.isTeamDualControl(isTeam1 ? 1 : 0);

    const hist = this.engine.game.phase === "rally" && this.engine.ball.live ? this.history.lookup(clientTick) : null;
    const rewind = !!(hist && hist.rewindTicks > 0);
    const savedBall = rewind ? snapshotBall(this.engine.ball) : null;
    const savedPos = rewind ? this.engine.players.map((p) => ({ x: p.x, z: p.z })) : null;
    if (rewind && hist) {
      restoreBall(this.engine.ball, hist.frame.ball);
      for (let i = 0; i < 4; i++) { this.engine.players[i].x = hist.frame.players[i].x; this.engine.players[i].z = hist.frame.players[i].z; }
    }

    const { x: sx, z: sz } = this.engine.nudge;
    const savedLastSwing = this.engine.game.lastSwing, savedLob = this.engine.game.lobArmed;
    if (isTeam1) this.engine.mirrorWorld();
    this.engine.netCtx = "remote"; this.engine.netActorSlot = slot; this.engine.netActorSeq = seq;
    this.engine.sfx.panFlip = isTeam1 ? -1 : 1;
    this.engine.nudge.x = nx; this.engine.nudge.z = nz;
    this.engine.game.lastSwing = this.slotLastSwing[slot]; this.engine.game.lobArmed = this.slotLobArmed[slot];

    let result = { connected: false, isServe: false, isToss: false };
    try {
      result = this.engine.executeNearSlotSwing(localSlot, clamp(power, 0, 1), safeIntent, { seed: seq, allowDualControl: allowDual });
    } finally {
      this.slotLastSwing[slot] = this.engine.game.lastSwing; this.slotLobArmed[slot] = this.engine.game.lobArmed;
      this.engine.game.lastSwing = savedLastSwing; this.engine.game.lobArmed = savedLob;
      this.engine.nudge.x = sx; this.engine.nudge.z = sz;
      this.engine.netCtx = "local"; this.engine.netActorSlot = 0; this.engine.netActorSeq = undefined; this.engine.sfx.panFlip = 1;
      if (isTeam1) this.engine.mirrorWorld();
    }

    if (savedPos) {
      for (let i = 0; i < 4; i++) {
        if (i === slot && this.engine.players[i].diveT > 0.55) continue;
        this.engine.players[i].x = savedPos[i].x; this.engine.players[i].z = savedPos[i].z;
      }
    }
    if (savedBall) {
      if (result.connected && hist && hist.rewindTicks > 0) fastForwardBall(this.engine.ball, hist.rewindTicks * SIM_TICK_DT, this.engine.getActiveVenue(), true, this.engine.netHit);
      else if (!result.connected) restoreBall(this.engine.ball, savedBall);
    }
    if (seq > this.ackSeq[slot]) this.ackSeq[slot] = seq;
    this.evq.push({ k: "ack", slot, seq, a: [result.connected ? 1 : 0] });
  }

  public hostStep(dt: number): void {
    if (!this.isHostLive()) return;
    this.simTickAcc += dt;
    while (this.simTickAcc >= SIM_TICK_DT) {
      this.simTickAcc -= SIM_TICK_DT; this.simTick++;
      this.history.push(this.simTick, this.engine.ball, this.engine.players);
    }
    const k = clamp(dt * 12, 0, 1);
    for (let s = 1; s < 4; s++) {
      this.slotNudgeSmooth[s].x = lerp(this.slotNudgeSmooth[s].x, this.slotNudgeRaw[s].x, k);
      this.slotNudgeSmooth[s].z = lerp(this.slotNudgeSmooth[s].z, this.slotNudgeRaw[s].z, k);
    }
    if (this.aimNext === "team1") { this.engine.mirrorWorld(); this.engine.aimNearTeam(); this.engine.mirrorWorld(); }
    else if (this.aimNext === "team0") this.engine.aimNearTeam();
    this.aimNext = null;

    const dbl = this.lobbyConfig.discipline === "doubles";
    if (dbl && this.seats[2].kind === "human") this.engine.applyNudgeForSlot(2, this.slotNudgeSmooth[2].x, this.slotNudgeSmooth[2].z, dt);
    if (this.seats[1].kind === "human" || (dbl && this.seats[3].kind === "human")) {
      this.engine.mirrorWorld();
      if (this.seats[1].kind === "human") this.engine.applyNudgeForSlot(0, this.slotNudgeSmooth[1].x, this.slotNudgeSmooth[1].z, dt);
      if (dbl && this.seats[3].kind === "human") this.engine.applyNudgeForSlot(2, this.slotNudgeSmooth[3].x, this.slotNudgeSmooth[3].z, dt);
      this.engine.mirrorWorld();
    }
  }

  private packPlayer(p: PlayerState) {
    return [
      r2(p.x), r2(p.z), r2(p.vx), r2(p.vz), r2(p.swingT), r2(p.swingDur), p.swingType,
      r2(p.splitT), r2(p.tossArm), r2(p.lungeT), p.lungeDir, r2(p.diveT), p.diveDir, r2(p.emoteT), p.emote,
      p.aimTarget ? r2(p.aimTarget.x) : null, p.aimTarget ? r2(p.aimTarget.z) : null, p.role === "net" ? 1 : 0,
    ];
  }

  private buildSnapshotPayload(): Record<string, unknown> {
    const g = this.engine.game, b = this.engine.ball;
    const active = g.config.discipline === "doubles" ? this.engine.players : this.engine.players.slice(0, 2);
    const payload: Record<string, unknown> = {
      t: "s", tk: this.simTick, ack: [...this.ackSeq], ph: g.phase, pts: g.pts, tb: g.tiebreak ? 1 : 0, tbp: g.tbPts,
      gm: g.games, sv: g.server, svs: g.serverSlot, fl: g.faults, ra: g.rally, tt: r2(g.tossT), wn: g.winner,
      b: [
        r3(b.x), r3(b.y), r3(b.z), r2(b.vx), r2(b.vy), r2(b.vz), r2(b.w.x), r2(b.w.y), r2(b.w.z),
        b.visible ? 1 : 0, b.live ? 1 : 0, b.rocket ? 1 : 0, b.crit ? 1 : 0, b.shotTag, b.lastHitter, b.bounceCount, b.serve ? 1 : 0, b.splashed ? 1 : 0,
      ],
      ps: active.map((p) => this.packPlayer(p)), cr: r2(this.engine.crowd.cheer),
    };
    if (g.phase === "matchOver") payload.st = g.stats;
    if (this.engine.netHit.amp > 0.002) {
      const nh = this.engine.netHit;
      payload.nh = [r2(nh.x), r2(nh.y), r2(nh.amp), r2(nh.elapsed)];
    }
    const mkSig = this.engine.marks.map((m) => `${r2(m.x)},${r2(m.z)},${m.out ? 1 : 0}`).join(";");
    if (mkSig !== this.lastMarksSig) {
      this.lastMarksSig = mkSig;
      payload.mk = this.engine.marks.map((m) => [r2(m.x), r2(m.z), m.out ? 1 : 0, r2(m.age)]);
    }
    return payload;
  }

  private sendImmediateSnapshotTo(peerId: string): void {
    if (!this.transport) return;
    const payload = this.buildSnapshotPayload(); payload.urg = 1;
    this.transport.sendTo(peerId, payload, "reliable");
  }

  public hostSendSnapshot(): void {
    const nowMs = performance.now();
    if (this.connected && this.transport && this.hasAnyPeer && nowMs - this.lastPingT > 1000) {
      this.lastPingT = nowMs;
      this.transport.broadcast({ t: "ping", ts: nowMs, id: ++this.pingSeq }, "reliable");
    }
    if (!this.isHostLive() || !this.transport) return;

    const g = this.engine.game, hasEvents = this.evq.length > 0, phaseChanged = g.phase !== this.lastSentPhase;
    const livePhase = g.phase === "rally" || g.phase === "toss" || g.phase === "cpuServe";
    const interval = livePhase ? (this.mode === "online" ? 1 / 30 : 0.04) : 0.1;
    if (phaseChanged || hasEvents || g.now - this.lastSend >= interval || g.now < this.lastSend) {
      this.lastSend = g.now; this.lastSentPhase = g.phase;
      const payload = this.buildSnapshotPayload();
      if (phaseChanged) payload.urg = 1;
      const delivery = phaseChanged ? "reliable" : "unreliable";
      if (this.mode === "lan") {
        if (phaseChanged || this.transport.getBufferedAmount("") <= 8192) this.transport.broadcast(payload, delivery);
      } else {
        for (const peer of this.peers.values()) {
          if (peer.id !== this.myPeerId && (phaseChanged || this.transport.getBufferedAmount(peer.id) <= 8192)) {
            this.transport.sendTo(peer.id, payload, delivery);
          }
        }
      }
    }
    if (hasEvents) this.transport.broadcast({ t: "ev", ev: this.evq.splice(0) }, "reliable");
  }

  public guestSwing(power: number, intent: ShotIntent): void {
    if (this.isSpectator || this.mySlot === null || !this.transport) return;
    const g = this.engine.game;
    if (g.now - g.lastSwing < 0.22 || g.phase === "title" || g.phase === "matchOver") return;
    if (g.lobArmed && intent !== "slice" && intent !== "drop") intent = "lob";

    const seq = this.nextSwingSeq++;
    this.transport.sendTo(this.hostId, {
      t: "sw", seq, tk: Math.round(this.estHostTick), p: r3(power), i: intent, nx: r2(this.engine.nudge.x), nz: r2(this.engine.nudge.z),
    }, "reliable");

    const res = this.engine.executeNearSlotSwing(this.localFocusSlot as 0 | 2, power, intent, {
      seed: seq, allowDualControl: this.engine.isTeamDualControl(0), predictOnly: true,
    });
    if (res.connected) {
      this.predictor.begin({ seq, sentAtMs: performance.now(), predictedHit: !res.isToss, predictedPhase: g.phase, predictedHitter: 0 });
    }
  }

  private guestStart(fromPeerId: string, m: Record<string, unknown>): void {
    this.hostId = fromPeerId; this.engine.sfx.init();
    const g = this.engine.game;
    g.mode = "net"; g.paused = false;
    this.applyRosterPayload(m);

    g.config.discipline = this.lobbyConfig.discipline; g.config.format = this.lobbyConfig.format;
    g.config.venue = VENUES[this.lobbyConfig.venue as VenueId] ? this.lobbyConfig.venue : "pier";
    g.config.sky = PRESETS[this.lobbyConfig.sky as SkyId] ? this.lobbyConfig.sky : "golden";
    Object.assign(g, {
      pts: [0, 0], tbPts: [0, 0], tiebreak: false, games: [0, 0], server: this.isMirroredView ? 1 : 0,
      serverSlot: this.isMirroredView ? 1 : 0, faults: 0, winner: -1, hitstop: 0, slowMo: 0, phase: "serveReady",
    });
    this.prevPhase = null; this.hudKey = ""; this.predictor.reset();
    this.engine.marks.length = this.engine.trail.length = 0;
    for (const p of this.engine.players) { p.netX = undefined; p.swingTrail.length = 0; }

    this.ui.hideOverlayForMatch(); this.ui.updateHud(); this.ui.setHint(); this.ui.updateSpectatorBar();
    this.engine.renderer.snapGameplayCam(this.engine.players[this.localFocusSlot] || this.engine.you);
    this.engine.music.setMood("rally", 0);

    const [t0, t1] = this.getLocalTeamNames();
    this.ui.showMsg(
      this.isSpectator ? `Spectating: ${t0} vs ${t1}` : `vs ${t1}`,
      `${VENUES[g.config.venue].name} · ${this.isSpectator ? "Press Tab to switch cameras" : this.lobbyConfig.discipline === "doubles" ? "Doubles 2v2" : "Singles 1v1"}`,
      1900,
    );
  }

  private unpackPlayer(p: PlayerState, a: unknown[], mir: boolean): void {
    const nx = mir ? -Number(a[0]) : Number(a[0]), nz = mir ? L - Number(a[1]) : Number(a[1]);
    if (p.netX === undefined) { p.x = p.tx = nx; p.z = p.tz = nz; }
    p.netX = nx; p.netZ = nz; p.vx = mir ? -Number(a[2]) : Number(a[2]); p.vz = mir ? -Number(a[3]) : Number(a[3]);
    p.swingT = Number(a[4]); p.swingDur = Number(a[5]); p.swingType = String(a[6]) as SwingAnimType;
    p.splitT = Number(a[7]); p.tossArm = Number(a[8]); p.lungeT = Number(a[9]); p.lungeDir = Number(a[10]);
    p.diveT = Number(a[11]); p.diveDir = Number(a[12]); p.emoteT = Number(a[13]); p.emote = String(a[14]) as "win" | "lose";
    p.aimTarget = a[15] == null ? null : { x: mir ? -Number(a[15]) : Number(a[15]), z: mir ? L - Number(a[16]) : Number(a[16]) };
    if (a[17] !== undefined) p.role = a[17] ? "net" : "baseline";
  }

  private applySnapshot(s: Record<string, unknown>): void {
    const g = this.engine.game;
    if (g.mode !== "net") return;
    const mir = this.isMirroredView, nowMs = performance.now();
    if (typeof s.tk === "number") this.estHostTick = s.tk;

    const myAck = this.mySlot !== null && Array.isArray(s.ack) ? (Number(s.ack[this.mySlot]) || 0) : 0;
    if (!this.predictor.shouldHoldPrediction(myAck, nowMs)) { g.phase = s.ph as GameEngine["game"]["phase"]; g.tossT = Number(s.tt); }

    const flipPair = (p: [number, number]): [number, number] => (mir ? [p[1], p[0]] : [p[0], p[1]]);
    g.pts = flipPair(s.pts as [number, number]);
    g.tiebreak = !!s.tb;
    g.tbPts = flipPair((s.tbp as [number, number]) || [0, 0]);
    g.games = flipPair(s.gm as [number, number]);
    g.server = (mir ? 1 - Number(s.sv) : Number(s.sv)) as 0 | 1;
    const rawSvs = s.svs !== undefined ? Number(s.svs) : Number(s.sv);
    g.serverSlot = mir ? rawSvs ^ 1 : rawSvs;
    g.faults = Number(s.fl); g.rally = Number(s.ra);
    g.winner = Number(s.wn) >= 0 ? ((mir ? 1 - Number(s.wn) : Number(s.wn)) as 0 | 1) : -1;
    if (s.st && typeof s.st === "object") this.peerStats = s.st as MatchStats;

    const b = s.b as unknown[], cur = this.engine.ball, rawH = Number(b[14]);
    const authBall: GameEngine["ball"] = {
      ...cur,
      x: mir ? -Number(b[0]) : Number(b[0]), y: Number(b[1]), z: mir ? L - Number(b[2]) : Number(b[2]),
      vx: mir ? -Number(b[3]) : Number(b[3]), vy: Number(b[4]), vz: mir ? -Number(b[5]) : Number(b[5]),
      w: { x: mir ? -Number(b[6]) : Number(b[6]), y: Number(b[7]), z: mir ? -Number(b[8]) : Number(b[8]) },
      visible: !!b[9], live: !!b[10], rocket: !!b[11], crit: !!b[12], shotTag: String(b[13]) as ShotTag,
      lastHitter: rawH >= 0 ? (mir ? 1 - rawH : rawH) : -1, bounceCount: Number(b[15]), serve: !!b[16], splashed: !!b[17],
    };

    const recon = this.predictor.reconcile(authBall, cur, myAck, this.pingMs || 0, this.engine.getActiveVenue(), nowMs);
    if (recon === "idle") {
      const halfRtt = clamp((this.pingMs || 0) * 0.0004, 0, 0.055);
      if (authBall.visible && authBall.live && halfRtt > 0.003) fastForwardBall(authBall, halfRtt, this.engine.getActiveVenue(), true);
      const smooth = cur.visible && authBall.visible && cur.live && authBall.live && cur.lastHitter === authBall.lastHitter
        && cur.bounceCount === authBall.bounceCount && Math.hypot(authBall.x - cur.x, authBall.y - cur.y, authBall.z - cur.z) < 1.5;
      const bx = smooth ? lerp(cur.x, authBall.x, 0.55) : authBall.x;
      const by = smooth ? lerp(cur.y, authBall.y, 0.55) : authBall.y;
      const bz = smooth ? lerp(cur.z, authBall.z, 0.55) : authBall.z;
      restoreBall(cur, snapshotBall(authBall));
      cur.x = bx; cur.y = by; cur.z = bz;
    } else if (recon === "rollback") this.engine.trail.length = 0;

    const ps = s.ps as unknown[][];
    if (ps?.length >= 2) {
      for (let i = 0; i < Math.min(ps.length, 4); i++) this.unpackPlayer(this.engine.players[mir ? i ^ 1 : i], ps[i], mir);
    }
    this.engine.crowd.cheer = Number(s.cr);
    const nh = s.nh as number[] | undefined;
    if (nh) Object.assign(this.engine.netHit, { x: mir ? -nh[0] : nh[0], y: nh[1], amp: nh[2], elapsed: nh[3] });
    if (Array.isArray(s.mk)) {
      this.engine.marks = (s.mk as number[][]).map((m) => ({ x: mir ? -m[0] : m[0], z: mir ? L - m[1] : m[1], out: !!m[2], age: m[3] }));
    }
    for (const e of (s.ev as NetEvent[]) || []) this.applyEvent(e);

    const hk = `${g.pts.join()}|${g.tbPts.join()}|${g.games.join()}|${g.server}|${g.serverSlot}|${g.tiebreak}`;
    if (hk !== this.hudKey) { this.hudKey = hk; this.ui.updateHud(); this.engine.updateLed(); }
    if (g.phase !== this.prevPhase) {
      this.prevPhase = g.phase; this.ui.setHint(); this.ui.updateTelemetry();
      if (g.phase === "matchOver") { this.engine.ball.visible = false; this.ui.showNetEnd(); }
    }
  }

  private applyEvent(e: NetEvent): void {
    if ((e.slot !== undefined && e.slot !== this.mySlot) || (e.k !== "ack" && e.k !== "pt" && e.k !== "msg" && this.predictor.shouldSuppressEvent(e.seq))) return;
    const a = e.a || [], mir = this.isMirroredView, vfx = this.engine.renderer.vfx;
    const tx = (v: unknown) => (mir ? -Number(v) : Number(v)), tz = (v: unknown) => (mir ? L - Number(v) : Number(v));

    switch (e.k) {
      case "fx":
        if (e.f === "dust") vfx.burstDust(tx(a[0]), tz(a[1]), Number(a[2]), a[3] as [number, number, number]);
        else if (e.f === "splash") vfx.burstSplash(tx(a[0]), tz(a[1]), Number(a[2]));
        else if (e.f === "sparks") vfx.burstSparks(tx(a[0]), Number(a[1]), tz(a[2]), a[3] as [number, number, number], Number(a[4]), Number(a[5]), Number(a[6]), Number(a[7]));
        else if (e.f === "confetti") vfx.burstConfetti(tx(a[0]), Number(a[1]), tz(a[2]), Number(a[3]));
        break;
      case "sfx": {
        const name = String(e.n), sfxObj = this.engine.sfx as unknown as Record<string, (...args: unknown[]) => void>;
        if (typeof sfxObj[name] !== "function") break;
        const b = a.slice();
        if (mir) {
          if (PAN_IDX[name] !== undefined) b[PAN_IDX[name]] = -(Number(b[PAN_IDX[name]]) || 0);
          if (name === "point") b[0] = !b[0];
        }
        sfxObj[name](...b);
        break;
      }
      case "msg": this.ui.showMsg(String(a[0]), String(a[1]), Number(a[2])); break;
      case "pt": {
        const [w, reason, isGame, isMatch, pts, sv, tb] = a as [0 | 1, string, boolean, boolean, [number, number], 0 | 1, boolean];
        const [t0, t1] = this.getLocalTeamNames(), lw = (mir ? 1 - w : w) as 0 | 1;
        const [big, sub] = pointBannerText(lw, reason, isGame, isMatch, mir ? [pts[1], pts[0]] : [pts[0], pts[1]], (mir ? 1 - sv : sv) as 0 | 1, this.isSpectator ? (lw === 0 ? t0 : t1) : t1, !!tb);
        this.ui.showMsg(big, sub, isMatch ? 2400 : 1750);
        this.engine.umpire.announcePoint(big, sub, isMatch);
        break;
      }
      case "fb": this.ui.feedback(String(a[0]), String(a[1]), !!a[2]); break;
      case "tel": this.engine.lastMph = Number(a[0]); this.ui.updateTelemetry(Number(a[0]), !!a[1]); this.engine.updateLed(); break;
      case "juice": this.engine.applyJuiceCam(!!a[0], !!a[1]); break;
      case "rum": this.engine.input.rumble(Number(a[0])); break;
      case "rumP": this.engine.input.rumblePattern(a[0] as number[]); break;
    }
  }

  public guestTick(dt: number): void {
    this.estHostTick += dt * 60;
    const now = performance.now();
    if (!this.isSpectator && this.transport) {
      const [nx, nz] = this.engine.input.readNudge(), a = clamp(dt * 12, 0, 1);
      this.engine.nudge.x = lerp(this.engine.nudge.x, nx, a); this.engine.nudge.z = lerp(this.engine.nudge.z, nz, a);
      if (nx !== this.sentNx || nz !== this.sentNz || ((nx || nz) && now - this.lastNudgeT > 200)) {
        this.sentNx = nx; this.sentNz = nz; this.lastNudgeT = now;
        this.transport.sendTo(this.hostId, { t: "nud", x: nx, z: nz }, "unreliable");
      }
    }
    if (this.connected && this.transport && this.hostId && now - this.lastPingT > 1000) {
      this.lastPingT = now; this.transport.sendTo(this.hostId, { t: "ping", ts: now, id: ++this.pingSeq }, "reliable");
    }

    const k = clamp(dt * 18, 0, 1);
    for (const p of this.engine.players) {
      if (p.netX !== undefined && p.netZ !== undefined) {
        p.x = lerp(p.x + p.vx * dt * 0.35, p.netX, k); p.z = lerp(p.z + p.vz * dt * 0.35, p.netZ, k);
      }
    }
    const venue = this.engine.getActiveVenue();
    if (this.engine.ball.visible) {
      const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
      for (let i = 0; i < n; i++) physStep(this.engine.ball, h, venue, false, this.engine.netHit);
    }
    if (this.engine.netHit.amp > 0.001) { this.engine.netHit.elapsed += dt; this.engine.netHit.amp *= Math.exp(-dt * 4.2); }
    this.engine.crowd.hop += dt * 11; this.engine.sfx.tickAmbiance(dt, venue.isCoastal);

    const g = this.engine.game, srvSlot = (g.config.discipline === "doubles" ? g.serverSlot : g.server) as PlayerSlot;
    const myServing = !this.isSpectator && g.phase === "toss" && g.server === 0 && (srvSlot === this.localFocusSlot || (srvSlot === 2 && this.engine.isTeamDualControl(0)));
    this.engine.ui.updateServeMeter(myServing && this.engine.ball.visible, clamp((this.engine.ball.y - 1.1) / 2.1, 0, 1) * 100);

    if (this.engine.ball.visible && this.engine.ball.live) {
      this.engine.trail.push({ x: this.engine.ball.x, y: this.engine.ball.y, z: this.engine.ball.z });
      if (this.engine.trail.length > 24) this.engine.trail.shift();
    } else if (this.engine.trail.length) this.engine.trail.shift();

    this.engine.renderer.vfx.updateParticles(dt, venue.waterY);
    const focusP = this.engine.players[this.localFocusSlot] || this.engine.you;
    this.engine.renderer.updateCamera(dt, g, focusP, this.engine.ball, this.engine.replay, false,
      this.isSpectator ? { active: true, mode: this.spectatorCamMode, followPlayer: focusP } : undefined);
  }
}
