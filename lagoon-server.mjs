#!/usr/bin/env node
/**
 * Lagoon Open — Cross-Platform LAN & WebRTC Signaling Server (Node.js built-ins only, zero dependencies)
 *
 * Serves the built Vite game bundle from ./dist/, relays multi-peer LAN WebSocket traffic on /,
 * and hosts a local WebRTC signaling relay on /signal/<CODE>?role=host|guest matching
 * server/signaling/src/index.ts (Cloudflare Durable Objects) 1-to-1.
 *
 * Usage:
 *   npm run build && npm run lan
 *   node lagoon-server.mjs [port]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const PORT = Number(process.argv[2]) || 8765;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, "dist");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME = 4 * 1024 * 1024;
const MAX_ROOM_PEERS = 10; // Up to 4 players + 6 spectators
const SIGNAL_PATH_RE = /^\/signal\/([A-Za-z0-9]{4})\/?$/;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const IMMUTABLE_EXTS = new Set([".glb", ".gltf", ".woff2", ".woff", ".png", ".jpg", ".jpeg", ".svg"]);
const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".glb", ".gltf"]);
const STATIC_CACHE = new Map(); // fp -> { raw, gz, etag, ctype, cache, mtimeMs, size }

function ipRank(ip) {
  if (ip.startsWith("192.168.")) return 0;
  if (ip.startsWith("10.")) return 1;
  if (ip.startsWith("172.")) {
    const second = Number(ip.split(".")[1]);
    if (second >= 16 && second <= 31) return 3;
  }
  return 2;
}

function lanIps() {
  const ips = new Set();
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === "IPv4" && !info.internal) {
        const ip = info.address;
        if (!ip.startsWith("127.") && !ip.startsWith("169.254.") && !ip.startsWith("0.")) {
          ips.add(ip);
        }
      }
    }
  }
  return Array.from(ips).sort((a, b) => ipRank(a) - ipRank(b) || a.localeCompare(b));
}

function encodeWsFrame(opcode, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const len = buf.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.allocUnsafe(2);
    hdr[0] = 0x80 | opcode;
    hdr[1] = len;
  } else if (len < 65536) {
    hdr = Buffer.allocUnsafe(4);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.allocUnsafe(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, buf]);
}

class WsClient {
  constructor(socket, cid) {
    this.socket = socket;
    this.cid = cid;
    this.alive = true;
    this.urgent = [];
    this.reliable = [];
    this.latestSnap = null;
    this.draining = false;

    this._buf = Buffer.alloc(0);
    this._frag = [];
    this._fragOp = 1;
    this.onMessage = null;
    this.onClose = null;

    socket.setNoDelay(true);
    socket.on("drain", () => {
      this.draining = false;
      this._flush();
    });
    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this.close());
  }

  send(opcode, data, { coalescable = false, priority = false } = {}) {
    if (!this.alive) return;
    const pkt = encodeWsFrame(opcode, data);
    if (coalescable) {
      // Overwrite unsent periodic snapshot so Wi-Fi hiccups never cause bufferbloat
      this.latestSnap = pkt;
    } else if (priority) {
      if (this.urgent.length > 64) this.urgent.shift();
      this.urgent.push(pkt);
    } else {
      if (this.reliable.length > 48) this.reliable.shift();
      this.reliable.push(pkt);
    }
    if (!this.draining) this._flush();
  }

  sendJson(obj, opts) {
    this.send(1, Buffer.from(JSON.stringify(obj), "utf8"), opts);
  }

  _flush() {
    while (this.alive && !this.draining) {
      let pkt = null;
      if (this.urgent.length) pkt = this.urgent.shift();
      else if (this.reliable.length) pkt = this.reliable.shift();
      else if (this.latestSnap) {
        pkt = this.latestSnap;
        this.latestSnap = null;
      } else {
        return;
      }
      try {
        const ok = this.socket.write(pkt);
        if (!ok) {
          this.draining = true;
          return;
        }
      } catch {
        this.close();
        return;
      }
    }
  }

  _onData(chunk) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    while (this.alive && this._buf.length >= 2) {
      const b0 = this._buf[0];
      const b1 = this._buf[1];
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this._buf.length < 4) return;
        len = this._buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this._buf.length < 10) return;
        const big = this._buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_FRAME)) {
          this.close();
          return;
        }
        len = Number(big);
        off = 10;
      }
      if (len > MAX_FRAME) {
        this.close();
        return;
      }
      const need = off + (masked ? 4 : 0) + len;
      if (this._buf.length < need) return;

      let mask = null;
      if (masked) {
        mask = this._buf.subarray(off, off + 4);
        off += 4;
      }
      const payload = Buffer.from(this._buf.subarray(off, off + len));
      this._buf = this._buf.subarray(need);

      if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }

      if (op === 8) {
        this.send(8, Buffer.alloc(0));
        this.close();
        return;
      }
      if (op === 9) {
        this.send(10, payload, { priority: true });
        continue;
      }
      if (op === 10) continue;

      if (op === 1 || op === 2) {
        this._frag = [payload];
        this._fragOp = op;
      } else if (op === 0) {
        this._frag.push(payload);
      }
      if (fin) {
        const full = this._frag.length === 1 ? this._frag[0] : Buffer.concat(this._frag);
        this._frag = [];
        this.onMessage?.(this._fragOp, full);
      }
    }
  }

  close() {
    if (!this.alive) return;
    this.alive = false;
    try { this.socket.destroy(); } catch { /* ignore */ }
    this.onClose?.();
  }
}

// =========================================================================
// LAN RELAY STATE (/)
// =========================================================================
const lanClients = new Set();
let nextCid = 1;

function broadcastSys() {
  const ids = Array.from(lanClients, (c) => c.cid);
  const ips = lanIps();
  for (const c of lanClients) {
    c.sendJson({ t: "sys", count: ids.length, peers: ids, ips, id: c.cid });
  }
}

function isCoalescableSnapshot(opcode, text) {
  if (opcode !== 1) return false;
  const head = text.slice(0, 32);
  return head.includes('"t":"s"') && !text.includes('"ev":[') && !text.includes('"urg":1');
}

function isPriorityPacket(opcode, text) {
  if (opcode !== 1) return false;
  const head = text.slice(0, 32);
  return (
    head.includes('"t":"ping"') ||
    head.includes('"t":"pong"') ||
    head.includes('"t":"sw"') ||
    head.includes('"t":"ev"')
  );
}

function relayLan(sender, opcode, buf) {
  const text = opcode === 1 ? buf.toString("utf8") : "";
  const coalescable = isCoalescableSnapshot(opcode, text);
  const priority = !coalescable && isPriorityPacket(opcode, text);
  let targetId = null;
  let outBuf = buf;

  if (opcode === 1) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        targetId = typeof obj.to === "string" ? obj.to : null;
        obj.from = sender.cid;
        outBuf = Buffer.from(JSON.stringify(obj), "utf8");
      }
    } catch {
      // pass raw frame through
    }
  }

  for (const c of lanClients) {
    if (c === sender) continue;
    if (targetId && c.cid !== targetId) continue;
    c.send(opcode, outBuf, { coalescable, priority });
  }
}

// =========================================================================
// LOCAL WEBRTC SIGNALING ROOMS (/signal/<CODE>?role=host|guest)
// =========================================================================
const signalRooms = new Map(); // code -> { nextSeq, peers: Map<peerId, { client, isHost }> }

function upgradeWs(socket, key) {
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
}

function handleSignalUpgrade(req, socket, key, code, wantHost) {
  const upper = code.toUpperCase();
  let room = signalRooms.get(upper);
  if (!room) {
    if (!wantHost) {
      socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 14\r\nConnection: close\r\n\r\nRoom not found");
      return;
    }
    room = { nextSeq: 1, peers: new Map() };
    signalRooms.set(upper, room);
  }
  const hasHost = Array.from(room.peers.values()).some((p) => p.isHost);
  if (wantHost && hasHost) {
    socket.end("HTTP/1.1 409 Conflict\r\nContent-Length: 23\r\nConnection: close\r\n\r\nRoom already has a host");
    return;
  }
  if (!wantHost && !hasHost) {
    socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 14\r\nConnection: close\r\n\r\nRoom not found");
    return;
  }
  if (room.peers.size >= MAX_ROOM_PEERS) {
    socket.end("HTTP/1.1 409 Conflict\r\nContent-Length: 12\r\nConnection: close\r\n\r\nRoom is full");
    return;
  }

  const peerId = wantHost ? "host" : `p${room.nextSeq++}`;
  upgradeWs(socket, key);
  const client = new WsClient(socket, peerId);
  room.peers.set(peerId, { client, isHost: wantHost });
  const total = room.peers.size;

  console.log(`[signal:${upper}] + ${peerId} (${total} in room)`);
  client.sendJson({ t: "welcome", id: peerId, hostId: "host", count: total });

  if (!wantHost) {
    const hostEntry = room.peers.get("host");
    hostEntry?.client.sendJson({ t: "peer-joined", peerId, count: total });
  }

  client.onMessage = (op, buf) => {
    if (op !== 1) return;
    let msg;
    try {
      msg = JSON.parse(buf.toString("utf8"));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const to = typeof msg.to === "string" ? msg.to : "";
    if (!to) return;
    const target = room.peers.get(to);
    if (target) target.client.sendJson({ ...msg, from: peerId });
  };

  client.onClose = () => {
    const curRoom = signalRooms.get(upper);
    if (!curRoom || !curRoom.peers.has(peerId)) return;
    curRoom.peers.delete(peerId);
    const left = curRoom.peers.size;
    if (wantHost) {
      for (const { client: other } of curRoom.peers.values()) {
        other.sendJson({ t: "host-left" });
        other.close();
      }
      curRoom.peers.clear();
      signalRooms.delete(upper);
    } else {
      const hostEntry = curRoom.peers.get("host");
      hostEntry?.client.sendJson({ t: "peer-left", peerId, count: left });
      if (left === 0) signalRooms.delete(upper);
    }
    console.log(`[signal:${upper}] - ${peerId} (${left} left)`);
  };
}

// =========================================================================
// STATIC HTTP SERVER FOR ./dist/
// =========================================================================
function resolveDistFile(rawUrl) {
  const clean = decodeURIComponent((rawUrl || "/").split("?")[0]);
  const rel =
    clean === "" || clean === "/" || clean === "/index.html" || clean === "/models" || clean === "/models/"
      ? "index.html"
      : clean.replace(/^\/+/, "");
  const distReal = fs.existsSync(DIST) ? fs.realpathSync(DIST) : path.resolve(DIST);
  const full = path.resolve(distReal, rel);
  if (full !== distReal && !full.startsWith(distReal + path.sep)) return null;
  try {
    if (fs.statSync(full).isFile()) return full;
  } catch {
    return null;
  }
  return null;
}

function getCachedAsset(fp, distReal) {
  let st;
  try {
    st = fs.statSync(fp);
    if (!st.isFile()) return null;
  } catch {
    STATIC_CACHE.delete(fp);
    return null;
  }
  const prev = STATIC_CACHE.get(fp);
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
    return prev;
  }
  const raw = fs.readFileSync(fp);
  const ext = path.extname(fp).toLowerCase();
  const ctype = MIME[ext] || "application/octet-stream";
  const relPosix = path.relative(distReal, fp).split(path.sep).join("/");
  const isHashedAsset = relPosix.startsWith("assets/");
  const cache = isHashedAsset
    ? "public, max-age=31536000, immutable"
    : IMMUTABLE_EXTS.has(ext)
      ? "public, max-age=86400"
      : "no-cache";
  let gz = null;
  if (COMPRESSIBLE_EXTS.has(ext) && raw.length >= 256) {
    const comp = zlib.gzipSync(raw, { level: 6 });
    if (comp.length < raw.length) gz = comp;
  }
  const etag = `"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`;
  const entry = { raw, gz, etag, ctype, cache, mtimeMs: st.mtimeMs, size: st.size };
  STATIC_CACHE.set(fp, entry);
  return entry;
}

const server = http.createServer((req, res) => {
  const distReal = fs.existsSync(DIST) ? fs.realpathSync(DIST) : path.resolve(DIST);
  const fp = resolveDistFile(req.url || "/");
  if (fp) {
    const entry = getCachedAsset(fp, distReal);
    if (entry) {
      const inm = req.headers["if-none-match"];
      if (typeof inm === "string" && (inm === entry.etag || inm.split(",").some((t) => t.trim() === entry.etag))) {
        res.writeHead(304, {
          ETag: entry.etag,
          "Cache-Control": entry.cache,
          Vary: "Accept-Encoding",
        });
        res.end();
        return;
      }
      const ae = typeof req.headers["accept-encoding"] === "string" ? req.headers["accept-encoding"] : "";
      const useGz = entry.gz !== null && /\bgzip\b/i.test(ae);
      const body = useGz ? entry.gz : entry.raw;
      const headers = {
        "Content-Type": entry.ctype,
        "Content-Length": body.length,
        "Cache-Control": entry.cache,
        ETag: entry.etag,
        Vary: "Accept-Encoding",
      };
      if (useGz) headers["Content-Encoding"] = "gzip";
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
  }
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    const body = Buffer.from("Lagoon Open build not found in ./dist/. Run 'npm install && npm run build' first.");
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": body.length });
    res.end(body);
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key || typeof key !== "string") {
    socket.destroy();
    return;
  }
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const sigMatch = SIGNAL_PATH_RE.exec(url.pathname);
  if (sigMatch) {
    handleSignalUpgrade(req, socket, key, sigMatch[1], url.searchParams.get("role") === "host");
    return;
  }

  upgradeWs(socket, key);
  const cid = `c${nextCid++}`;
  const client = new WsClient(socket, cid);
  lanClients.add(client);
  const ip = (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  console.log(`[+] Player ${cid} connected from ${ip}  (${lanClients.size} online)`);
  broadcastSys();

  client.onMessage = (op, buf) => relayLan(client, op, buf);
  client.onClose = () => {
    lanClients.delete(client);
    console.log(`[-] Player ${cid} disconnected  (${lanClients.size} online)`);
    broadcastSys();
  };
});

server.listen(PORT, "0.0.0.0", () => {
  const ips = lanIps();
  console.log();
  console.log(`  LAGOON OPEN — LAN & Signaling server running on port ${PORT} (Node.js)`);
  console.log("  ---------------------------------------------------------------------");
  console.log(`  On THIS computer: open http://localhost:${PORT} , choose 'Online & LAN'`);
  if (ips.length) {
    console.log("  Your buddy opens: " + ips.map((ip) => `http://${ip}:${PORT}`).join("   "));
  } else {
    console.log("  No LAN address found — are you connected to Wi-Fi / Ethernet?");
  }
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    console.log("  WARNING: ./dist/index.html not found! Run 'npm install && npm run build' first.");
  }
  console.log("  Press Ctrl+C (or close this window) to stop the server.");
  console.log();
});
