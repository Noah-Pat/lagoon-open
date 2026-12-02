#!/usr/bin/env node
/** Lagoon Open — LAN & WebRTC Signaling Server (Node.js stdlib only, serves ./dist/). */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const PORT = Number(process.argv[2]) || 8765;
const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME = 4 * 1024 * 1024;
const MAX_ROOM_PEERS = 10;
const SIGNAL_PATH_RE = /^\/signal\/([A-Za-z0-9]{4})\/?$/;

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json", ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};
const IMMUTABLE_EXTS = new Set([".glb", ".gltf", ".woff2", ".woff", ".png", ".jpg", ".jpeg", ".svg"]);
const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".glb", ".gltf"]);
const STATIC_CACHE = new Map();

const ipRank = (ip) =>
  ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : ip.startsWith("172.") && Number(ip.split(".")[1]) >= 16 && Number(ip.split(".")[1]) <= 31 ? 3 : 2;

function lanIps() {
  const ips = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const info of list || []) {
      if (info.family === "IPv4" && !info.internal && !/^(127\.|169\.254\.|0\.)/.test(info.address)) ips.add(info.address);
    }
  }
  return Array.from(ips).sort((a, b) => ipRank(a) - ipRank(b) || a.localeCompare(b));
}

function encodeWsFrame(op, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const len = buf.length;
  const hdr = len < 126 ? Buffer.from([0x80 | op, len])
    : len < 65536 ? (Buffer.from([0x80 | op, 126, (len >> 8) & 255, len & 255]))
    : (() => { const b = Buffer.allocUnsafe(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
  return Buffer.concat([hdr, buf]);
}

class WsClient {
  constructor(socket, cid) {
    this.socket = socket; this.cid = cid; this.alive = true; this.draining = false;
    this.urgent = []; this.reliable = []; this.latestSnap = null;
    this._buf = Buffer.alloc(0); this._frag = []; this._fragOp = 1;
    this.onMessage = null; this.onClose = null;
    socket.setNoDelay(true);
    socket.on("drain", () => { this.draining = false; this._flush(); });
    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this.close());
  }

  send(op, data, { coalescable = false, priority = false } = {}) {
    if (!this.alive) return;
    const pkt = encodeWsFrame(op, data);
    if (coalescable) this.latestSnap = pkt;
    else if (priority) { if (this.urgent.length > 64) this.urgent.shift(); this.urgent.push(pkt); }
    else { if (this.reliable.length > 48) this.reliable.shift(); this.reliable.push(pkt); }
    if (!this.draining) this._flush();
  }

  sendJson(obj, opts) { this.send(1, Buffer.from(JSON.stringify(obj), "utf8"), opts); }

  _flush() {
    while (this.alive && !this.draining) {
      const pkt = this.urgent.shift() || this.reliable.shift() || (this.latestSnap ? ((p) => ((this.latestSnap = null), p))(this.latestSnap) : null);
      if (!pkt) return;
      try { if (!this.socket.write(pkt)) { this.draining = true; return; } }
      catch { this.close(); return; }
    }
  }

  _onData(chunk) {
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;
    while (this.alive && this._buf.length >= 2) {
      const b0 = this._buf[0], b1 = this._buf[1], fin = !!(b0 & 0x80), op = b0 & 0x0f, masked = !!(b1 & 0x80);
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this._buf.length < 4) return; len = this._buf.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (this._buf.length < 10) return;
        const big = this._buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_FRAME)) { this.close(); return; }
        len = Number(big); off = 10;
      }
      if (len > MAX_FRAME) { this.close(); return; }
      const need = off + (masked ? 4 : 0) + len;
      if (this._buf.length < need) return;
      const mask = masked ? this._buf.subarray(off, off + 4) : null;
      if (masked) off += 4;
      const payload = Buffer.from(this._buf.subarray(off, off + len));
      this._buf = this._buf.subarray(need);
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      if (op === 8) { this.send(8, Buffer.alloc(0)); this.close(); return; }
      if (op === 9) { this.send(10, payload, { priority: true }); continue; }
      if (op === 10) continue;
      if (op === 1 || op === 2) { this._frag = [payload]; this._fragOp = op; } else if (op === 0) this._frag.push(payload);
      if (fin) {
        const full = this._frag.length === 1 ? this._frag[0] : Buffer.concat(this._frag);
        this._frag = []; this.onMessage?.(this._fragOp, full);
      }
    }
  }

  close() {
    if (!this.alive) return;
    this.alive = false;
    try { this.socket.destroy(); } catch {}
    this.onClose?.();
  }
}

const lanClients = new Set();
let nextCid = 1;
const signalRooms = new Map();

function broadcastSys() {
  const ids = Array.from(lanClients, (c) => c.cid), ips = lanIps();
  for (const c of lanClients) c.sendJson({ t: "sys", count: ids.length, peers: ids, ips, id: c.cid });
}

function relayLan(sender, op, buf) {
  const text = op === 1 ? buf.toString("utf8") : "", head = text.slice(0, 32);
  const coalescable = op === 1 && head.includes('"t":"s"') && !text.includes('"ev":[') && !text.includes('"urg":1');
  const priority = !coalescable && op === 1 && /"t":"(ping|pong|sw|ev)"/.test(head);
  let targetId = null, outBuf = buf;
  if (op === 1) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        targetId = typeof obj.to === "string" ? obj.to : null;
        obj.from = sender.cid;
        outBuf = Buffer.from(JSON.stringify(obj), "utf8");
      }
    } catch {}
  }
  for (const c of lanClients) if (c !== sender && (!targetId || c.cid === targetId)) c.send(op, outBuf, { coalescable, priority });
}

function upgradeWs(socket, key) {
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
}

function rejectHttp(socket, status, body) {
  socket.end(`HTTP/1.1 ${status}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
}

function handleSignalUpgrade(socket, key, code, wantHost) {
  const upper = code.toUpperCase();
  let room = signalRooms.get(upper);
  if (!room) {
    if (!wantHost) return rejectHttp(socket, "404 Not Found", "Room not found");
    room = { nextSeq: 1, peers: new Map() }; signalRooms.set(upper, room);
  }
  const hasHost = Array.from(room.peers.values()).some((p) => p.isHost);
  if (wantHost && hasHost) return rejectHttp(socket, "409 Conflict", "Room already has a host");
  if (!wantHost && !hasHost) return rejectHttp(socket, "404 Not Found", "Room not found");
  if (room.peers.size >= MAX_ROOM_PEERS) return rejectHttp(socket, "409 Conflict", "Room is full");

  const peerId = wantHost ? "host" : `p${room.nextSeq++}`;
  upgradeWs(socket, key);
  const client = new WsClient(socket, peerId);
  room.peers.set(peerId, { client, isHost: wantHost });
  const total = room.peers.size;
  console.log(`[signal:${upper}] + ${peerId} (${total} in room)`);
  client.sendJson({ t: "welcome", id: peerId, hostId: "host", count: total });
  if (!wantHost) room.peers.get("host")?.client.sendJson({ t: "peer-joined", peerId, count: total });

  client.onMessage = (op, buf) => {
    if (op !== 1) return;
    try {
      const msg = JSON.parse(buf.toString("utf8"));
      if (msg && typeof msg === "object" && typeof msg.to === "string") room.peers.get(msg.to)?.client.sendJson({ ...msg, from: peerId });
    } catch {}
  };
  client.onClose = () => {
    const cur = signalRooms.get(upper);
    if (!cur?.peers.has(peerId)) return;
    cur.peers.delete(peerId);
    const left = cur.peers.size;
    if (wantHost) {
      for (const { client: other } of cur.peers.values()) { other.sendJson({ t: "host-left" }); other.close(); }
      cur.peers.clear(); signalRooms.delete(upper);
    } else {
      cur.peers.get("host")?.client.sendJson({ t: "peer-left", peerId, count: left });
      if (left === 0) signalRooms.delete(upper);
    }
    console.log(`[signal:${upper}] - ${peerId} (${left} left)`);
  };
}

function resolveDistFile(rawUrl, distReal) {
  const clean = decodeURIComponent((rawUrl || "/").split("?")[0]);
  const rel = ["", "/", "/index.html", "/models", "/models/"].includes(clean) ? "index.html" : clean.replace(/^\/+/, "");
  const full = path.resolve(distReal, rel);
  if (full !== distReal && !full.startsWith(distReal + path.sep)) return null;
  try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
}

function getCachedAsset(fp, distReal) {
  let st;
  try { st = fs.statSync(fp); if (!st.isFile()) return null; } catch { STATIC_CACHE.delete(fp); return null; }
  const prev = STATIC_CACHE.get(fp);
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return prev;
  const raw = fs.readFileSync(fp), ext = path.extname(fp).toLowerCase();
  const relPosix = path.relative(distReal, fp).split(path.sep).join("/");
  const cache = relPosix.startsWith("assets/") ? "public, max-age=31536000, immutable" : IMMUTABLE_EXTS.has(ext) ? "public, max-age=86400" : "no-cache";
  let gz = null;
  if (COMPRESSIBLE_EXTS.has(ext) && raw.length >= 256) {
    const comp = zlib.gzipSync(raw, { level: 6 });
    if (comp.length < raw.length) gz = comp;
  }
  const entry = { raw, gz, etag: `"${st.size.toString(16)}-${Math.trunc(st.mtimeMs).toString(16)}"`, ctype: MIME[ext] || "application/octet-stream", cache, mtimeMs: st.mtimeMs, size: st.size };
  STATIC_CACHE.set(fp, entry);
  return entry;
}

const server = http.createServer((req, res) => {
  const distReal = fs.existsSync(DIST) ? fs.realpathSync(DIST) : path.resolve(DIST);
  const fp = resolveDistFile(req.url || "/", distReal);
  const entry = fp ? getCachedAsset(fp, distReal) : null;
  if (entry) {
    const inm = req.headers["if-none-match"];
    if (typeof inm === "string" && (inm === entry.etag || inm.split(",").some((t) => t.trim() === entry.etag))) {
      res.writeHead(304, { ETag: entry.etag, "Cache-Control": entry.cache, Vary: "Accept-Encoding" });
      return res.end();
    }
    const useGz = entry.gz !== null && /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
    const body = useGz ? entry.gz : entry.raw;
    const hdrs = { "Content-Type": entry.ctype, "Content-Length": body.length, "Cache-Control": entry.cache, ETag: entry.etag, Vary: "Accept-Encoding" };
    if (useGz) hdrs["Content-Encoding"] = "gzip";
    res.writeHead(200, hdrs);
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    const body = Buffer.from("Lagoon Open build not found in ./dist/. Run 'npm install && npm run build' first.");
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": body.length });
    return res.end(body);
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key || typeof key !== "string") return socket.destroy();
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const sigMatch = SIGNAL_PATH_RE.exec(url.pathname);
  if (sigMatch) return handleSignalUpgrade(socket, key, sigMatch[1], url.searchParams.get("role") === "host");

  upgradeWs(socket, key);
  const cid = `c${nextCid++}`, client = new WsClient(socket, cid);
  lanClients.add(client);
  console.log(`[+] Player ${cid} connected from ${(req.socket.remoteAddress || "").replace(/^::ffff:/, "")}  (${lanClients.size} online)`);
  broadcastSys();
  client.onMessage = (op, buf) => relayLan(client, op, buf);
  client.onClose = () => { lanClients.delete(client); console.log(`[-] Player ${cid} disconnected  (${lanClients.size} online)`); broadcastSys(); };
});

server.listen(PORT, "0.0.0.0", () => {
  const ips = lanIps();
  console.log(`\n  LAGOON OPEN — LAN & Signaling server running on port ${PORT} (Node.js)`);
  console.log("  ---------------------------------------------------------------------");
  console.log(`  On THIS computer: open http://localhost:${PORT} , choose 'Online & LAN'`);
  console.log(ips.length ? "  Your buddy opens: " + ips.map((ip) => `http://${ip}:${PORT}`).join("   ") : "  No LAN address found — are you connected to Wi-Fi / Ethernet?");
  if (!fs.existsSync(path.join(DIST, "index.html"))) console.log("  WARNING: ./dist/index.html not found! Run 'npm install && npm run build' first.");
  console.log("  Press Ctrl+C (or close this window) to stop the server.\n");
});
