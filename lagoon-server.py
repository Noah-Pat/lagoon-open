#!/usr/bin/env python3
"""Lagoon Open - LAN & WebRTC Signaling Server (Python 3 stdlib only, serves ./dist/)."""
import base64, collections, gzip, hashlib, json, mimetypes, os, re, socket, struct, sys, threading, urllib.parse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
DIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dist")
WS_GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_FRAME, MAX_ROOM_PEERS = 4 * 1024 * 1024, 10
SIGNAL_PATH_RE = re.compile(r"^/signal/([A-Za-z0-9]{4})/?$")

MIME_EXTRA = {
    ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
    ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml",
    ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
}
COMPRESSIBLE_EXTS = {".html", ".js", ".mjs", ".css", ".json", ".svg", ".glb", ".gltf"}
IMMUTABLE_EXTS = {".glb", ".gltf", ".woff2", ".woff", ".png", ".jpg", ".jpeg", ".svg"}

clients, next_cid, signal_rooms, static_cache = [], 1, {}, {}
clients_lock, signal_lock, print_lock, static_cache_lock = [threading.Lock() for _ in range(4)]


def log(msg):
    with print_lock:
        print(msg, flush=True)


def ip_rank(ip):
    if ip.startswith("192.168."): return 0
    if ip.startswith("10."): return 1
    if ip.startswith("172."):
        try:
            if 16 <= int(ip.split(".")[1]) <= 31: return 3
        except ValueError:
            pass
    return 2


def lan_ips():
    ips = set()
    for probe in ("10.255.255.255", "192.168.255.255", "8.8.8.8"):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect((probe, 1))
            ips.add(s.getsockname()[0])
            s.close()
        except OSError:
            pass
    try:
        ips.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    return sorted([ip for ip in ips if not ip.startswith(("127.", "169.254.", "0."))], key=lambda ip: (ip_rank(ip), ip))


class Client:
    def __init__(self, sock, addr, cid=""):
        self.sock, self.addr, self.cid, self.alive = sock, addr, cid, True
        self._cond = threading.Condition()
        self._urgent, self._reliable, self._latest_snap = collections.deque(), collections.deque(), None
        threading.Thread(target=self._write_loop, daemon=True).start()

    @staticmethod
    def _frame(op, data):
        n = len(data)
        hdr = struct.pack("!BB", 0x80 | op, n) if n < 126 else struct.pack("!BBH", 0x80 | op, 126, n) if n < 65536 else struct.pack("!BBQ", 0x80 | op, 127, n)
        return hdr + data

    def send(self, op, data, coalescable=False, priority=False):
        if not self.alive: return
        pkt = self._frame(op, data)
        with self._cond:
            if not self.alive: return
            if coalescable: self._latest_snap = pkt
            elif priority:
                if len(self._urgent) > 64: self._urgent.popleft()
                self._urgent.append(pkt)
            else:
                if len(self._reliable) > 48: self._reliable.popleft()
                self._reliable.append(pkt)
            self._cond.notify()

    def close(self):
        with self._cond:
            self.alive = False
            self._cond.notify_all()
        try: self.sock.close()
        except OSError: pass

    def _write_loop(self):
        while True:
            with self._cond:
                while self.alive and not self._urgent and not self._reliable and self._latest_snap is None:
                    self._cond.wait(timeout=1.0)
                if not self.alive: return
                if self._urgent: pkt = self._urgent.popleft()
                elif self._reliable: pkt = self._reliable.popleft()
                else: pkt, self._latest_snap = self._latest_snap, None
            try: self.sock.sendall(pkt)
            except OSError: self.close(); return


class Reader:
    def __init__(self, sock): self.sock, self.buf = sock, b""

    def read_until(self, marker, limit=16384):
        while marker not in self.buf:
            if len(self.buf) > limit: return None
            chunk = self.sock.recv(4096)
            if not chunk: return None
            self.buf += chunk
        i = self.buf.index(marker) + len(marker)
        out, self.buf = self.buf[:i], self.buf[i:]
        return out

    def read_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(max(4096, n - len(self.buf)))
            if not chunk: raise ConnectionError("closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out


def unmask(data, mask):
    n = len(data)
    if not n: return data
    key = (mask * (n // 4 + 1))[:n]
    return (int.from_bytes(data, "big") ^ int.from_bytes(key, "big")).to_bytes(n, "big")


def send_ws_upgrade(sock, key):
    accept = base64.b64encode(hashlib.sha1(key.encode("ascii") + WS_GUID).digest()).decode("ascii")
    sock.sendall(f"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n".encode("ascii"))


def send_http_err(sock, status, body):
    raw = body.encode("utf-8") if isinstance(body, str) else body
    sock.sendall(f"HTTP/1.1 {status}\r\nContent-Length: {len(raw)}\r\nConnection: close\r\n\r\n".encode("ascii") + raw)


def broadcast_sys():
    with clients_lock:
        snap, ids = list(clients), [c.cid for c in clients]
    ips = lan_ips()
    for c in snap:
        c.send(1, json.dumps({"t": "sys", "count": len(ids), "peers": ids, "ips": ips, "id": c.cid}).encode("utf-8"))


def relay(sender, op, data):
    head = data[:32]
    coalescable = op == 1 and b'"t":"s"' in head and b'"ev":[' not in data and b'"urg":1' not in data
    priority = (not coalescable) and op == 1 and any(k in head for k in (b'"t":"ping"', b'"t":"pong"', b'"t":"sw"', b'"t":"ev"'))
    target_id, out_data = None, data
    if op == 1:
        try:
            obj = json.loads(data.decode("utf-8"))
            if isinstance(obj, dict):
                target_id, obj["from"] = obj.get("to"), sender.cid
                out_data = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        except (ValueError, UnicodeDecodeError):
            pass
    with clients_lock: snap = list(clients)
    for c in snap:
        if c is not sender and (not target_id or c.cid == target_id):
            c.send(op, out_data, coalescable=coalescable, priority=priority)


def read_ws_messages(client, reader, on_message):
    frag, frag_op = bytearray(), 1
    while client.alive:
        b0, b1 = reader.read_exact(2)
        fin, op, masked, n = b0 & 0x80, b0 & 0x0F, b1 & 0x80, b1 & 0x7F
        if n == 126: n = struct.unpack("!H", reader.read_exact(2))[0]
        elif n == 127: n = struct.unpack("!Q", reader.read_exact(8))[0]
        if n > MAX_FRAME: return
        mask = reader.read_exact(4) if masked else None
        data = reader.read_exact(n)
        if mask: data = unmask(data, mask)
        if op == 8: client.send(8, b""); return
        if op == 9: client.send(10, data); continue
        if op == 10: continue
        if op in (1, 2): frag, frag_op = bytearray(), op
        frag += data
        if fin: on_message(frag_op, bytes(frag)); frag = bytearray()


def signal_send(client, obj):
    client.send(1, json.dumps(obj, separators=(",", ":")).encode("utf-8"))


def handle_signal_ws(sock, addr, reader, hdrs, code, want_host):
    code = code.upper()
    with signal_lock:
        room = signal_rooms.get(code)
        if room is None:
            if not want_host: return send_http_err(sock, "404 Not Found", "Room not found")
            room = {"next_seq": 1, "peers": {}}
            signal_rooms[code] = room
        has_host = any(is_h for _, is_h in room["peers"].values())
        if want_host and has_host: return send_http_err(sock, "409 Conflict", "Room already has a host")
        if not want_host and not has_host: return send_http_err(sock, "404 Not Found", "Room not found")
        if len(room["peers"]) >= MAX_ROOM_PEERS: return send_http_err(sock, "409 Conflict", "Room is full")
        peer_id = "host" if want_host else f"p{room['next_seq']}"
        if not want_host: room["next_seq"] += 1

    send_ws_upgrade(sock, hdrs["sec-websocket-key"])
    client, host_client, peer_count = Client(sock, addr, cid=peer_id), None, 0
    with signal_lock:
        room = signal_rooms.get(code)
        if room is None: client.close(); return
        room["peers"][peer_id] = (client, want_host)
        peer_count = len(room["peers"])
        host_client = next(((pid, c) for pid, (c, h) in room["peers"].items() if h), None)

    log(f"[signal:{code}] + {peer_id} ({peer_count} in room)")
    signal_send(client, {"t": "welcome", "id": peer_id, "isHost": want_host, "hostId": host_client[0] if host_client else peer_id, "count": peer_count})
    if not want_host and host_client: signal_send(host_client[1], {"t": "peer-joined", "peerId": peer_id, "count": peer_count})

    def on_sig_msg(op, payload):
        if op != 1: return
        try: msg = json.loads(payload.decode("utf-8"))
        except (ValueError, UnicodeDecodeError): return
        if not isinstance(msg, dict): return
        kind = msg.get("t")
        if kind in ("offer", "answer", "ice"):
            to_id = str(msg.get("to") or "")
            with signal_lock:
                r = signal_rooms.get(code)
                target = r["peers"].get(to_id)[0] if (r and to_id in r["peers"]) else None
            if target: msg["from"] = peer_id; signal_send(target, msg)
        elif kind == "ping":
            signal_send(client, {"t": "pong", "ts": msg.get("ts")})

    try: read_ws_messages(client, reader, on_sig_msg)
    finally:
        client.close()
        to_close, notify_host, remaining = [], None, 0
        with signal_lock:
            room = signal_rooms.get(code)
            if room and peer_id in room["peers"]:
                del room["peers"][peer_id]
                remaining = len(room["peers"])
                if want_host:
                    to_close = [c for c, _ in room["peers"].values()]
                    room["peers"].clear(); del signal_rooms[code]
                else:
                    notify_host = next((c for c, h in room["peers"].values() if h), None)
                    if not room["peers"]: del signal_rooms[code]
        for other in to_close: signal_send(other, {"t": "host-left"}); other.close()
        if notify_host: signal_send(notify_host, {"t": "peer-left", "peerId": peer_id, "count": remaining})
        log(f"[signal:{code}] - {peer_id} ({remaining} left)")


def resolve_dist_file(url_path):
    clean = urllib.parse.unquote(url_path.split("?", 1)[0])
    rel = "index.html" if clean in ("", "/", "/index.html", "/models", "/models/") else clean.lstrip("/")
    dist_real = os.path.realpath(DIST)
    full = os.path.realpath(os.path.join(dist_real, rel))
    return full if (full == dist_real or full.startswith(dist_real + os.sep)) and os.path.isfile(full) else None


def get_cached_asset(fp):
    try: st = os.stat(fp)
    except OSError:
        with static_cache_lock: static_cache.pop(fp, None)
        return None
    with static_cache_lock:
        entry = static_cache.get(fp)
        if entry is not None and entry[0] == st.st_mtime_ns and entry[1] == st.st_size: return entry
    with open(fp, "rb") as f: raw = f.read()
    ext = os.path.splitext(fp)[1].lower()
    ctype = MIME_EXTRA.get(ext) or mimetypes.guess_type(fp)[0] or "application/octet-stream"
    rel_posix = os.path.relpath(fp, os.path.realpath(DIST)).replace(os.sep, "/")
    cache = "public, max-age=31536000, immutable" if rel_posix.startswith("assets/") else "public, max-age=86400" if ext in IMMUTABLE_EXTS else "no-cache"
    gz = None
    if ext in COMPRESSIBLE_EXTS and len(raw) >= 256:
        comp = gzip.compress(raw, compresslevel=6)
        if len(comp) < len(raw): gz = comp
    entry = (st.st_mtime_ns, st.st_size, raw, gz, f'"{st.st_size:x}-{st.st_mtime_ns // 1000000:x}"', ctype, cache)
    with static_cache_lock: static_cache[fp] = entry
    return entry


def serve_http(sock, path, method="GET", hdrs=None):
    hdrs = hdrs or {}
    fp = resolve_dist_file(path)
    entry = get_cached_asset(fp) if fp else None
    if entry is not None:
        _, _, raw, gz, etag, ctype, cache = entry
        inm = hdrs.get("if-none-match", "")
        if inm and (inm == etag or any(t.strip() == etag for t in inm.split(","))):
            sock.sendall(f"HTTP/1.1 304 Not Modified\r\nETag: {etag}\r\nCache-Control: {cache}\r\nVary: Accept-Encoding\r\nConnection: close\r\n\r\n".encode("ascii"))
            return
        use_gz = gz is not None and "gzip" in hdrs.get("accept-encoding", "").lower()
        body, enc = (gz if use_gz else raw), ("Content-Encoding: gzip\r\n" if use_gz else "")
        head = f"HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {len(body)}\r\nCache-Control: {cache}\r\nETag: {etag}\r\nVary: Accept-Encoding\r\n{enc}Connection: close\r\n\r\n".encode("ascii")
        sock.sendall(head if method == "HEAD" else head + body)
        return

    if not os.path.isfile(os.path.join(DIST, "index.html")):
        body, status, ctype = b"Lagoon Open build not found in ./dist/. Run 'npm install && npm run build' first.", "503 Service Unavailable", "text/plain; charset=utf-8"
    else:
        body, status, ctype = b"Not found", "404 Not Found", "text/plain"
    head = f"HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {len(body)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".encode("ascii")
    sock.sendall(head if method == "HEAD" else head + body)


def handle(sock, addr):
    global next_cid
    client = None
    try:
        sock.settimeout(None)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        reader = Reader(sock)
        head = reader.read_until(b"\r\n\r\n")
        if head is None: return
        lines = head.decode("latin-1").split("\r\n")
        parts = lines[0].split(" ")
        method, path = (parts[0].upper() if parts else "GET"), (parts[1] if len(parts) > 1 else "/")
        hdrs = {k.strip().lower(): v.strip() for ln in lines[1:] if ":" in ln for k, v in [ln.split(":", 1)]}
        if hdrs.get("upgrade", "").lower() == "websocket" and "sec-websocket-key" in hdrs:
            try: sock.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 8192)
            except OSError: pass
            parsed = urllib.parse.urlsplit(path)
            sig_m = SIGNAL_PATH_RE.match(parsed.path)
            if sig_m:
                handle_signal_ws(sock, addr, reader, hdrs, sig_m.group(1), urllib.parse.parse_qs(parsed.query).get("role", [""])[0] == "host")
                return
            send_ws_upgrade(sock, hdrs["sec-websocket-key"])
            with clients_lock:
                cid, next_cid = f"c{next_cid}", next_cid + 1
                client = Client(sock, addr, cid=cid)
                clients.append(client)
                n_online = len(clients)
            log(f"[+] Player {cid} connected from {addr[0]}  ({n_online} online)")
            broadcast_sys()
            read_ws_messages(client, reader, lambda op, payload: relay(client, op, payload))
        else:
            serve_http(sock, path, method, hdrs)
    except (OSError, ConnectionError, ValueError, struct.error):
        pass
    finally:
        if client is not None:
            client.close()
            with clients_lock:
                if client in clients: clients.remove(client)
                n_online = len(clients)
            log(f"[-] Player {client.cid} disconnected  ({n_online} online)")
            broadcast_sys()
        try: sock.close()
        except OSError: pass


def main():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if os.name != "nt": srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try: srv.bind(("0.0.0.0", PORT))
    except OSError as e:
        print(f"\nCould not start the server on port {PORT}: {e}\nIs another copy already running? Close it, or pass a different port number.")
        sys.exit(1)
    srv.listen(64); srv.settimeout(1.0)
    ips = lan_ips()
    print(f"\n  LAGOON OPEN - LAN server running on port {PORT}\n  ------------------------------------------------")
    print(f"  On THIS computer: open http://localhost:{PORT} , choose 'LAN Match', press 'Host Game'.")
    print("  Your buddy opens:  " + "   ".join(f"http://{ip}:{PORT}" for ip in ips) if ips else "  No LAN address found - are you connected to Wi-Fi / Ethernet?")
    if not os.path.isfile(os.path.join(DIST, "index.html")): print("  WARNING: ./dist/index.html not found! Run 'npm install && npm run build' first.")
    print("  Press Ctrl+C (or close this window) to stop the server.\n", flush=True)
    try:
        while True:
            try: sock, addr = srv.accept()
            except socket.timeout: continue
            threading.Thread(target=handle, args=(sock, addr), daemon=True).start()
    except KeyboardInterrupt:
        print("\nServer stopped.")
    finally:
        srv.close()


if __name__ == "__main__":
    main()
