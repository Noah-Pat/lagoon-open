/** Cloudflare Workers + Durable Objects WebRTC Signaling Relay for 4-letter Lagoon Open rooms. */
interface Env { ROOMS: DurableObjectNamespace; }
interface PeerMeta { id: string; isHost: boolean; }

const MAX_ROOM_PEERS = 10;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/signal\/([A-Za-z0-9]{4})\/?$/);
    if (!match) {
      if (url.pathname === "/" || url.pathname === "/health") {
        return new Response(JSON.stringify({ ok: true, service: "lagoon-open-signaling" }), {
          headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(match[1].toUpperCase())).fetch(request);
  },
};

export class RoomSignalingDO {
  private peers = new Map<WebSocket, PeerMeta>();
  private nextSeq = 1;

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const wantHost = new URL(request.url).searchParams.get("role") === "host";
    if (this.peers.size >= MAX_ROOM_PEERS) return new Response("Room is full", { status: 409 });

    const existingHost = this.findPeer((m) => m.isHost);
    if (wantHost && existingHost) return new Response("Room already has a host", { status: 409 });
    if (!wantHost && !existingHost) return new Response("Room not found", { status: 404 });

    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const peerId = wantHost ? "host" : `p${this.nextSeq++}`;
    const meta: PeerMeta = { id: peerId, isHost: wantHost };
    this.peers.set(server, meta);

    this.sendJson(server, { t: "welcome", id: peerId, isHost: wantHost, hostId: wantHost ? peerId : existingHost!.meta.id, count: this.peers.size });
    if (!wantHost && existingHost) this.sendJson(existingHost.ws, { t: "peer-joined", peerId, count: this.peers.size });

    server.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "offer" || msg.t === "answer" || msg.t === "ice") {
          const target = this.findPeer((m) => m.id === String(msg.to || ""));
          if (target) this.sendJson(target.ws, { ...msg, from: meta.id });
        } else if (msg.t === "ping") this.sendJson(server, { t: "pong", ts: msg.ts });
      } catch {}
    });

    const cleanup = () => {
      if (!this.peers.has(server)) return;
      this.peers.delete(server);
      if (meta.isHost) {
        for (const [ws] of this.peers) { this.sendJson(ws, { t: "host-left" }); try { ws.close(1000, "Host left"); } catch {} }
        this.peers.clear();
      } else {
        const host = this.findPeer((m) => m.isHost);
        if (host) this.sendJson(host.ws, { t: "peer-left", peerId: meta.id, count: this.peers.size });
      }
    };
    server.addEventListener("close", cleanup);
    server.addEventListener("error", cleanup);
    return new Response(null, { status: 101, webSocket: client });
  }

  private findPeer(pred: (m: PeerMeta) => boolean): { ws: WebSocket; meta: PeerMeta } | null {
    for (const [ws, meta] of this.peers) if (pred(meta)) return { ws, meta };
    return null;
  }

  private sendJson(ws: WebSocket, obj: unknown): void { try { ws.send(JSON.stringify(obj)); } catch {} }
}
