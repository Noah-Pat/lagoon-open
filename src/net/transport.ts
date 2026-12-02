import type { NetMode } from "../core/types";

export const NET_PORT = 8765;
export type DeliveryMode = "reliable" | "unreliable";

export interface TransportHandlers {
  onReady: (localId: string) => void;
  onPeerOpen: (peerId: string) => void;
  onPeerClose: (peerId: string, reason?: string) => void;
  onMessage: (fromPeerId: string, msg: Record<string, unknown>) => void;
  onSysInfo?: (ips: string[], peerIds: string[]) => void;
  onError: (message: string) => void;
  onClose: (reason?: string) => void;
}

export interface NetTransport {
  readonly kind: NetMode;
  readonly localId: string;
  readonly isHost: boolean;
  sendTo(peerId: string, payload: unknown, mode?: DeliveryMode): void;
  broadcast(payload: unknown, mode?: DeliveryMode, excludePeerId?: string): void;
  getBufferedAmount(peerId: string): number;
  close(): void;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];

function detachCloseWs(ws: WebSocket | null): void {
  if (!ws) return;
  ws.onclose = ws.onerror = ws.onmessage = null;
  try { ws.close(); } catch {}
}

export function resolveDefaultSignalUrl(): string {
  const envUrl = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_SIGNAL_URL;
  if (envUrl?.trim()) return envUrl.trim().replace(/\/+$/, "");
  try { const saved = localStorage.getItem("lagoon-signal-url"); if (saved?.trim()) return saved.trim().replace(/\/+$/, ""); } catch {}
  if (typeof location !== "undefined" && location.protocol.startsWith("http") && location.host) {
    return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
  }
  return `ws://localhost:${NET_PORT}`;
}

export function normalizeSignalUrl(raw: string): string {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return resolveDefaultSignalUrl();
  if (/^https:\/\//i.test(s)) return s.replace(/^https:\/\//i, "wss://");
  if (/^http:\/\//i.test(s)) return s.replace(/^http:\/\//i, "ws://");
  return /^wss?:\/\//i.test(s) ? s : `wss://${s}`;
}

interface RtcPeerEntry {
  peerId: string; pc: RTCPeerConnection; ctrl: RTCDataChannel | null; state: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[]; remoteDescSet: boolean; opened: boolean; closed: boolean;
}

/** Star-topology WebRTC P2P transport with ordered "ctrl" + unordered 0-retransmit "state" DataChannels. */
export class WebRtcTransport implements NetTransport {
  public readonly kind: NetMode = "online";
  public localId = "";
  public readonly isHost: boolean;

  private sigWs: WebSocket | null = null;
  private peers = new Map<string, RtcPeerEntry>();
  private closed = false;
  private hostId = "host";
  private readyFired = false;
  private iceServers: RTCIceServer[];

  constructor(
    private roomCode: string, isHost: boolean, private signalBaseUrl: string,
    private handlers: TransportHandlers, extraIceServers?: RTCIceServer[],
  ) {
    this.isHost = isHost;
    this.iceServers = extraIceServers?.length ? [...DEFAULT_ICE_SERVERS, ...extraIceServers] : DEFAULT_ICE_SERVERS;
    this.connectSignaling();
  }

  private connectSignaling(): void {
    const base = normalizeSignalUrl(this.signalBaseUrl);
    let ws: WebSocket;
    try { ws = new WebSocket(`${base}/signal/${encodeURIComponent(this.roomCode)}?role=${this.isHost ? "host" : "guest"}`); }
    catch { this.handlers.onError(`Invalid signaling server URL (${base}).`); return; }
    this.sigWs = ws;

    ws.onerror = () => {
      if (this.closed || this.readyFired) return;
      this.handlers.onError(this.isHost
        ? `Couldn't reach signaling server (${base}). Start lagoon-server.py locally or configure a deployed Cloudflare signaling URL in Advanced.`
        : `Couldn't join room ${this.roomCode}. Check the 4-letter code and make sure the host's room is open.`);
    };
    ws.onclose = () => {
      if (this.closed || this.readyFired) return;
      this.handlers.onError(this.isHost ? `Disconnected from signaling server (${base}).` : `Room ${this.roomCode} was not found or is full.`);
      this.handlers.onClose(this.isHost ? "Signaling disconnected" : "Room unavailable");
    };
    ws.onmessage = (ev) => {
      try { void this.onSignalMessage(JSON.parse(String(ev.data)) as Record<string, unknown>); } catch {}
    };
  }

  private sendSignal(obj: unknown): void {
    if (this.sigWs?.readyState === WebSocket.OPEN) this.sigWs.send(JSON.stringify(obj));
  }

  private async onSignalMessage(msg: Record<string, unknown>): Promise<void> {
    if (this.closed) return;
    switch (msg.t) {
      case "welcome":
        this.localId = String(msg.id || (this.isHost ? "host" : "guest"));
        this.hostId = String(msg.hostId || "host");
        if (this.isHost && !this.readyFired) { this.readyFired = true; this.handlers.onReady(this.localId); }
        break;
      case "peer-joined":
        if (this.isHost && msg.peerId) await this.createOfferForPeer(String(msg.peerId));
        break;
      case "peer-left": {
        if (!this.isHost) return;
        const pid = String(msg.peerId || ""), e = this.peers.get(pid);
        if (e && !e.opened) this.teardownPeer(pid, "Peer left before connecting");
        break;
      }
      case "host-left":
        if (!this.isHost && !this.readyFired) {
          this.handlers.onError("The host closed the room."); this.close(); this.handlers.onClose("Host closed the room");
        }
        break;
      case "offer":
        if (!this.isHost) { this.hostId = String(msg.from || this.hostId); await this.handleOfferFromHost(this.hostId, msg.sdp as RTCSessionDescriptionInit); }
        break;
      case "answer": {
        if (!this.isHost) return;
        const e = this.peers.get(String(msg.from || ""));
        if (!e || e.closed) return;
        await e.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit));
        e.remoteDescSet = true; await this.flushPendingIce(e);
        break;
      }
      case "ice": {
        const cand = msg.candidate as RTCIceCandidateInit | undefined, e = this.peers.get(String(msg.from || ""));
        if (!cand || !e || e.closed) return;
        if (e.remoteDescSet) { try { await e.pc.addIceCandidate(new RTCIceCandidate(cand)); } catch {} }
        else e.pendingIce.push(cand);
        break;
      }
    }
  }

  private createPeerEntry(peerId: string): RtcPeerEntry {
    if (this.peers.has(peerId)) this.teardownPeer(peerId);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const entry: RtcPeerEntry = { peerId, pc, ctrl: null, state: null, pendingIce: [], remoteDescSet: false, opened: false, closed: false };
    this.peers.set(peerId, entry);

    pc.onicecandidate = (ev) => { if (ev.candidate && !this.closed) this.sendSignal({ t: "ice", to: peerId, candidate: ev.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === "disconnected") {
        window.setTimeout(() => { if (!entry.closed && (pc.connectionState === "disconnected" || pc.connectionState === "failed")) this.teardownPeer(peerId, "Connection lost"); }, 3500);
      } else if (st === "failed" || st === "closed") this.teardownPeer(peerId, "Connection closed");
    };
    return entry;
  }

  private bindChannel(entry: RtcPeerEntry, ch: RTCDataChannel, isCtrl: boolean): void {
    if (isCtrl) entry.ctrl = ch; else entry.state = ch;
    ch.onopen = () => {
      if (entry.closed || this.closed) return;
      if (isCtrl && !entry.opened) {
        entry.opened = true;
        if (!this.isHost && !this.readyFired) { this.readyFired = true; this.handlers.onReady(this.localId); }
        this.handlers.onPeerOpen(entry.peerId);
        if (!this.isHost && entry.state?.readyState === "open") this.closeSignalingOnly();
      } else if (!isCtrl && !this.isHost && entry.opened) this.closeSignalingOnly();
    };
    ch.onmessage = (ev) => {
      if (entry.closed || this.closed) return;
      try { this.handlers.onMessage(entry.peerId, JSON.parse(String(ev.data)) as Record<string, unknown>); } catch {}
    };
    if (isCtrl) ch.onclose = () => { if (!entry.closed) this.teardownPeer(entry.peerId, "Peer disconnected"); };
  }

  private async createOfferForPeer(peerId: string): Promise<void> {
    const e = this.createPeerEntry(peerId);
    this.bindChannel(e, e.pc.createDataChannel("ctrl", { ordered: true }), true);
    this.bindChannel(e, e.pc.createDataChannel("state", { ordered: false, maxRetransmits: 0 }), false);
    try {
      await e.pc.setLocalDescription(await e.pc.createOffer());
      this.sendSignal({ t: "offer", to: peerId, sdp: e.pc.localDescription });
    } catch { this.teardownPeer(peerId, "Failed to create WebRTC offer"); }
  }

  private async handleOfferFromHost(hostId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
    const e = this.createPeerEntry(hostId);
    e.pc.ondatachannel = (ev) => this.bindChannel(e, ev.channel, ev.channel.label === "ctrl");
    try {
      await e.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      e.remoteDescSet = true; await this.flushPendingIce(e);
      await e.pc.setLocalDescription(await e.pc.createAnswer());
      this.sendSignal({ t: "answer", to: hostId, sdp: e.pc.localDescription });
    } catch {
      this.handlers.onError("WebRTC handshake failed. Try rejoining the room.");
      this.teardownPeer(hostId, "Handshake failed");
    }
  }

  private async flushPendingIce(e: RtcPeerEntry): Promise<void> {
    for (const c of e.pendingIce.splice(0)) { try { await e.pc.addIceCandidate(new RTCIceCandidate(c)); } catch {} }
  }

  private closePeerChannels(e: RtcPeerEntry): void {
    e.closed = true;
    try { e.ctrl?.close(); } catch {}
    try { e.state?.close(); } catch {}
    try { e.pc.close(); } catch {}
  }

  private teardownPeer(peerId: string, reason?: string): void {
    const e = this.peers.get(peerId);
    if (!e || e.closed) return;
    this.peers.delete(peerId);
    const wasOpen = e.opened;
    this.closePeerChannels(e);
    if (wasOpen && !this.closed) {
      this.handlers.onPeerClose(peerId, reason);
      if (!this.isHost) this.handlers.onClose(reason || "Host disconnected");
    }
  }

  private closeSignalingOnly(): void { const ws = this.sigWs; this.sigWs = null; detachCloseWs(ws); }

  private sendRaw(e: RtcPeerEntry, raw: string, mode: DeliveryMode): void {
    if (e.closed) return;
    const ch = mode === "unreliable" && e.state?.readyState === "open" ? e.state : e.ctrl;
    if (ch?.readyState === "open") { try { ch.send(raw); } catch {} }
  }

  public sendTo(peerId: string, payload: unknown, mode: DeliveryMode = "reliable"): void {
    const e = this.peers.get(peerId);
    if (e) this.sendRaw(e, JSON.stringify(payload), mode);
  }

  public broadcast(payload: unknown, mode: DeliveryMode = "reliable", excludePeerId?: string): void {
    const raw = JSON.stringify(payload);
    for (const [pid, e] of this.peers) if (pid !== excludePeerId) this.sendRaw(e, raw, mode);
  }

  public getBufferedAmount(peerId: string): number {
    const e = this.peers.get(peerId);
    return e ? (e.state?.bufferedAmount || 0) + (e.ctrl?.bufferedAmount || 0) : 0;
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.closeSignalingOnly();
    for (const e of this.peers.values()) this.closePeerChannels(e);
    this.peers.clear();
  }
}

/** Offline Local LAN transport over lagoon-server WebSocket relay (4 players + spectators). */
export class LanWsTransport implements NetTransport {
  public readonly kind: NetMode = "lan";
  public localId = "";
  public readonly isHost: boolean;

  private ws: WebSocket | null = null;
  private knownPeers = new Set<string>();
  private readyFired = false;
  private closed = false;

  constructor(hostAddr: string, isHost: boolean, private handlers: TransportHandlers) {
    this.isHost = isHost;
    let ws: WebSocket;
    try { ws = new WebSocket(`ws://${hostAddr}/`); }
    catch { this.handlers.onError(`That address doesn't look right (${hostAddr}).`); return; }
    this.ws = ws;

    ws.onerror = () => {
      if (this.closed) return;
      this.handlers.onError(isHost
        ? `Couldn't reach the LAN server on this computer. Run <b>npm run build</b> &amp; start <b>python3 lagoon-server.py</b> (or <b>Start-Lagoon-Server</b>), then press Host again.`
        : `Couldn't reach <b>${hostAddr}</b>. Check the address, confirm the host's server is open, and allow firewall access.`);
    };
    ws.onclose = () => {
      if (this.closed) return;
      this.closed = true; this.ws = null;
      this.handlers.onClose("Disconnected from the LAN server.");
    };
    ws.onmessage = (ev) => {
      if (this.closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.t === "sys") {
          if (typeof msg.id === "string" && !this.localId) this.localId = msg.id;
          const ips = Array.isArray(msg.ips) ? (msg.ips as string[]) : [];
          const peers = Array.isArray(msg.peers) ? (msg.peers as string[]) : [];
          if (!this.readyFired && this.localId) { this.readyFired = true; this.handlers.onReady(this.localId); }
          this.handlers.onSysInfo?.(ips, peers);
          const next = new Set(peers.filter((id) => id !== this.localId));
          for (const id of next) if (!this.knownPeers.has(id)) { this.knownPeers.add(id); this.handlers.onPeerOpen(id); }
          for (const id of Array.from(this.knownPeers)) if (!next.has(id)) { this.knownPeers.delete(id); this.handlers.onPeerClose(id, "Disconnected"); }
          return;
        }
        this.handlers.onMessage(typeof msg.from === "string" ? msg.from : "peer", msg);
      } catch {}
    };
  }

  public sendTo(peerId: string, payload: unknown): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const obj = payload && typeof payload === "object" ? { ...(payload as Record<string, unknown>), to: peerId } : payload;
    this.ws.send(JSON.stringify(obj));
  }

  public broadcast(payload: unknown, _mode?: DeliveryMode, excludePeerId?: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    if (excludePeerId) {
      for (const pid of this.knownPeers) if (pid !== excludePeerId) this.sendTo(pid, payload);
      return;
    }
    this.ws.send(JSON.stringify(payload));
  }

  public getBufferedAmount(): number { return this.ws ? this.ws.bufferedAmount : 0; }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    const ws = this.ws; this.ws = null; this.knownPeers.clear();
    detachCloseWs(ws);
  }
}
