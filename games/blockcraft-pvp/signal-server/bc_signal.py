#!/usr/bin/env python3
"""
Blockcraft PvP — WebRTC signaling, directory and optional protocol 20 coordinator.
Gameplay stays on player links. Storage has its own bounded socket.
"""
import asyncio
import base64
import hashlib
import json
import os
import re
import signal
import sqlite3
import struct
import sys
import time
from collections import deque
from urllib.parse import urlparse, parse_qs
from pathlib import Path

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from bc_rooms import Coordinator, tell, VERSION

coordinator = None

HOST = os.environ.get("SIG_HOST", "127.0.0.1")
PORT = int(os.environ.get("SIG_PORT", "8765"))
MAX_ROOMS = 256
MAX_PEERS_PER_ROOM = 32
MAX_FRAME_BYTES = 32768
IDLE_TIMEOUT_SEC = 180
LISTING_TIMEOUT_SEC = 15  # hosts advertise every two seconds

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

rooms = {}  # room_code -> set(Peer)
directory = {}
directory_changes = deque(maxlen=1024)
directory_revision = time.time_ns()  # sent as a string; restarts invalidate all old cursors
directory_dirty = True
directory_expiry = 0


class Peer:
    __slots__ = ("reader", "writer", "room", "last_rx", "closed", "listing", "listed_at", "peer_id",
                 "managed", "lane", "quota", "refill")

    def __init__(self, reader, writer, room):
        self.reader = reader
        self.writer = writer
        self.room = room
        self.last_rx = time.monotonic()
        self.closed = False
        self.listing = None
        self.listed_at = 0
        self.peer_id = None
        self.managed = False
        self.lane = "main"
        self.quota = 256
        self.refill = self.last_rx

    def close(self):
        self.closed = True
        self.writer.close()

    def buffered(self):
        transport = getattr(self.writer, 'transport', None)
        return transport.get_write_buffer_size() if transport else 0

    def send_frame(self, opcode: int, payload: bytes):
        if self.closed or self.writer.is_closing():
            return
        # A slow reader must not suspend the sender's loop or grow its own
        # queue indefinitely. Only that reader reconnects on overflow.
        transport = getattr(self.writer, "transport", None)
        if transport and transport.get_write_buffer_size() > 128 * 1024:
            self.closed = True
            self.writer.close()
            return
        n = len(payload)
        if n < 126:
            header = struct.pack("!BB", 0x80 | opcode, n)
        elif n < 65536:
            header = struct.pack("!BBH", 0x80 | opcode, 126, n)
        else:
            header = struct.pack("!BBQ", 0x80 | opcode, 127, n)
        try:
            self.writer.write(header + payload)
        except Exception:
            self.closed = True

    def send_text(self, text: str):
        self.send_frame(0x1, text.encode("utf-8"))


def record_beacon(peer, text, msg, build=None):
    global directory_dirty
    # Only host advertisements are public. A search for a code also opens a
    # signaling socket, and offers/candidates contain private connection data.
    if len(text) > 2048 or '"beacon"' not in text or not re.fullmatch(r"[A-Z0-9]{1,12}", peer.room):
        return
    if msg.get("k") != "beacon":
        return
    version = msg.get("v")
    sender = msg.get("from")
    if (type(version) is not int or not 1 <= version <= 65535 or
            not isinstance(sender, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,40}", sender)):
        return
    # Old hosts are listed too; unknown counts must stay unknown.
    row = {"code": peer.room, "v": version}
    if build:
        row["build"] = build
    if msg.get("rn") == MAX_PEERS_PER_ROOM - 1:
        row["admit"] = "full"
    info = msg.get("listing")
    if isinstance(info, dict):
        counts = [info.get(key) for key in ("humans", "bots", "queued")]
        if (all(type(n) is int and 0 <= n <= MAX_PEERS_PER_ROOM for n in counts) and
                1 <= sum(counts) and counts[0] + counts[1] <= MAX_PEERS_PER_ROOM and
                counts[0] + counts[2] <= MAX_PEERS_PER_ROOM and
                info.get("admit") in ("join", "queue", "full") and
                isinstance(info.get("name"), str) and isinstance(info.get("mode"), str) and
                re.fullmatch(r"[a-z0-9_-]{1,24}", info["mode"])):
            row.update(name="".join(c for c in info["name"][:24] if c.isprintable()),
                       mode=info["mode"], humans=counts[0], bots=counts[1],
                       queued=counts[2], admit=info["admit"])
    if peer.listing != row or directory.get(peer.room) != row:
        directory_dirty = True
    peer.listing = row
    peer.listed_at = time.monotonic()


def directory_page(cursor):
    global directory_dirty, directory_expiry, directory_revision
    now = time.monotonic()
    if directory_dirty or now >= directory_expiry or LISTING_TIMEOUT_SEC <= 0:
        # Only the newest live host advertises a code during a handoff.
        fresh = {}
        directory_expiry = now + LISTING_TIMEOUT_SEC
        for code, peers in rooms.items():
            host = max((p for p in peers if not p.closed and p.listing and
                        p.listed_at + LISTING_TIMEOUT_SEC > now), key=lambda p: p.listed_at, default=None)
            if host:
                fresh[code] = host.listing
                directory_expiry = min(directory_expiry, host.listed_at + LISTING_TIMEOUT_SEC)
        for code in directory.keys() | fresh.keys():
            if directory.get(code) != fresh.get(code):
                directory_revision += 1
                directory_changes.append((directory_revision, code))
        directory.clear()
        directory.update(fresh)
        directory_dirty = False

    revision = str(directory_revision)
    if cursor and re.fullmatch(r"[0-9]{1,20}", cursor):
        start = int(cursor)
        if directory_revision - len(directory_changes) <= start <= directory_revision:
            changed = set()
            for rev, code in reversed(directory_changes):
                if rev <= start:
                    break
                changed.add(code)
            if len(changed) <= MAX_ROOMS:
                return {"revision": revision, "delta": True,
                        "rooms": [directory[k] for k in changed if k in directory],
                        "removed": [k for k in changed if k not in directory]}
    return {"revision": revision, "rooms": list(directory.values())}


def route_signal(peer, data):
    try:
        text = data.decode("utf-8")
        msg = json.loads(text)
    except (ValueError, RecursionError):
        return
    if not isinstance(msg, dict):
        return
    sender = msg.get("from")
    if not isinstance(sender, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,40}", sender):
        return
    if peer.peer_id is None:
        peer.peer_id = sender
    if peer.peer_id != sender or msg.get("k") == "hello":
        return
    if peer.managed:
        r = coordinator.rooms.get(peer.room)
        if (not r or r.live.get(sender)!=peer or msg.get('term')!=r.term or
                msg.get('v')!=VERSION or msg.get('k') not in
                ('beacon','who','offer','answer','cand','full','pathPlan','needPath','routeAsk','routeOK')):
            return
        if msg.get('k')=='beacon' and (sender!=r.host or r.lease<=time.time()):
            return
    elif msg.get('v') == VERSION and coordinator:
        return
    # Use the room's registered build, the same value checked on admission.
    # Protocol 20 by itself spans several incompatible game releases.
    record_beacon(peer, text, msg, r.version if peer.managed else None)
    target = msg.get("to")
    if target is None and msg.get("k") not in ("who", "beacon"):
        return
    # No per-recipient drain here. A stalled peer cannot block another
    # handshake, and addressed traffic never reaches unrelated sockets.
    for other in rooms.get(peer.room, ()):
        if other.managed == peer.managed and other is not peer and not other.closed and (target is None or other.peer_id == target):
            other.send_frame(0x1, data)


async def read_http_handshake(reader):
    lines = []
    total = 0
    while True:
        line = await asyncio.wait_for(reader.readline(), timeout=10)
        if not line:
            return None, None
        total += len(line)
        if total > 8192:
            return None, None
        if line == b"\r\n":
            break
        lines.append(line.decode("latin1").strip())
    if not lines:
        return None, None
    req_parts = lines[0].split(" ")
    if len(req_parts) < 2:
        return None, None
    path = req_parts[1]
    headers = {}
    for l in lines[1:]:
        if ":" in l:
            k, v = l.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    return path, headers


async def read_ws_frame(reader):
    hdr = await asyncio.wait_for(reader.readexactly(2), timeout=IDLE_TIMEOUT_SEC)
    b0, b1 = hdr[0], hdr[1]
    opcode = b0 & 0x0F
    masked = (b1 & 0x80) != 0
    length = b1 & 0x7F
    if length == 126:
        length = struct.unpack("!H", await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await reader.readexactly(8))[0]
    if length > MAX_FRAME_BYTES or not masked or not (b0 & 0x80):
        return None, None
    mask_key = await asyncio.wait_for(reader.readexactly(4),10)
    data = await asyncio.wait_for(reader.readexactly(length),10) if length else b""
    if masked and mask_key:
        data = bytes(data[i] ^ mask_key[i & 3] for i in range(len(data)))
    return opcode, data


async def handle_client(reader, writer):
    global directory_dirty
    peer = None
    try:
        path, headers = await read_http_handshake(reader)
        if not path or not headers:
            writer.close()
            return

        directory = path.partition("?")[0].rstrip("/") in ("/rooms", "/sig/rooms")
        if directory or path.startswith("/health") or path.startswith("/sig/health"):
            cursor = parse_qs(urlparse(path).query).get("since", [None])[0]
            data = directory_page(cursor) if directory else {"ok": True, "rooms": len(rooms),
                "coordinator": VERSION if coordinator else 0,
                "managed": len(coordinator.rooms) if coordinator else 0}
            body = json.dumps(data, separators=(",", ":")).encode()
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                + (b"Access-Control-Allow-Origin: *\r\n" if directory else b"")
                + b"Cache-Control: no-store\r\n"
                + f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode()
                + body
            )
            await writer.drain()
            writer.close()
            return

        ws_key = headers.get("sec-websocket-key")
        if not ws_key or headers.get("upgrade", "").lower() != "websocket":
            writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
            await writer.drain()
            writer.close()
            return

        qs = parse_qs(urlparse(path).query)
        raw_room = (qs.get("room") or [""])[0].strip().upper()
        room = "".join(c for c in raw_room if c.isalnum() or c in "-_")[:16]
        if not room:
            writer.write(b"HTTP/1.1 400 Missing Room\r\nConnection: close\r\n\r\n")
            await writer.drain()
            writer.close()
            return

        if room not in rooms and len(rooms) >= MAX_ROOMS:
            writer.write(b"HTTP/1.1 503 Server Busy\r\nConnection: close\r\n\r\n")
            await writer.drain()
            writer.close()
            return

        managed = qs.get('coord')==[str(VERSION)] and coordinator is not None
        lane = (qs.get('lane') or ['main'])[0] if managed else 'main'
        bucket = rooms.get(room,set())
        if (lane not in ('main','store') or (managed and
                (len(coordinator.pending)>=48 or not re.fullmatch('[A-Z0-9]{1,12}',room))) or
                (not managed and len(bucket)>=MAX_PEERS_PER_ROOM)):
            writer.write(b"HTTP/1.1 503 Room Full\r\nConnection: close\r\n\r\n")
            await writer.drain()
            writer.close()
            return

        accept = base64.b64encode(
            hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        writer.write(
            (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode("ascii")
        )
        peer = Peer(reader, writer, room)
        peer.managed,peer.lane=managed,lane
        if managed:
            coordinator.pending.add(peer)
            peer.send_text('{"k":"ready","coord":20}')
        else:
            rooms.setdefault(room,bucket).add(peer)
            peer.send_text('{"k":"ready"}')
        await writer.drain()

        while not peer.closed:
            if managed and not peer.peer_id:
                opcode,data = await asyncio.wait_for(read_ws_frame(reader),8)
            else:
                opcode, data = await read_ws_frame(reader)
            if opcode is None:
                break
            peer.last_rx = time.monotonic()
            peer.quota=min(256,peer.quota+(peer.last_rx-peer.refill)*160)
            peer.refill=peer.last_rx
            peer.quota-=1
            if peer.quota<0:
                break
            if opcode == 0x8:  # Close
                break
            elif opcode == 0x9:  # Ping -> Pong
                peer.send_frame(0xA, data[:125])
                await writer.drain()
            elif opcode == 0xA:  # Pong
                continue
            elif managed and opcode==2 and peer.peer_id:
                if lane=='store':
                    coordinator.chunk(peer,data)
            elif opcode == 0x1:  # Text signal message
                if not data:
                    continue
                if data == b'{"k":"ping"}':
                    peer.send_text('{"k":"pong"}')
                    await writer.drain()
                elif managed:
                    msg=json.loads(data)
                    if not isinstance(msg,dict):
                        break
                    if not peer.peer_id:
                        if lane=='main':
                            await coordinator.wait_for_round(room)
                        error = 'version' if any(not p.managed and p.listing and not p.closed for p in rooms.get(room,())) else None
                        error = error or coordinator.register(peer,msg,time.time())
                        coordinator.pending.discard(peer)
                        if error:
                            tell(peer,'reject',reason=error)
                            await writer.drain()
                            break
                        if lane=='main':
                            rooms.setdefault(room,set()).add(peer)
                    elif lane=='store':
                        await coordinator.store(peer,msg,time.time())
                    elif lane=='main' and msg.get('k')=='control':
                        coordinator.command(peer,msg,time.time())
                    elif lane=='main':
                        route_signal(peer,data)
                else:
                    route_signal(peer, data)
    except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionError, OSError,
            ValueError, OverflowError, RecursionError, TypeError, sqlite3.Error):
        pass
    finally:
        if peer is not None:
            peer.closed = True
            if peer.managed:
                coordinator.pending.discard(peer)
                coordinator.drop(peer,time.time())
            if peer.listing:
                directory_dirty = True
            bucket = rooms.get(peer.room)
            if bucket is not None:
                bucket.discard(peer)
                if not bucket:
                    rooms.pop(peer.room, None)
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def main():
    global coordinator
    coordinator=Coordinator(os.environ.get('BC_ARCHIVE',Path(__file__).resolve().parents[1] / 'data' / 'rooms.sqlite'))
    server = await asyncio.start_server(handle_client, HOST, PORT)
    print(f"[bc-signal] listening on ws://{HOST}:{PORT}", flush=True)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            pass
    async with server:
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(),.25)
            except asyncio.TimeoutError:
                coordinator.tick(time.time())
    # Handler finalizers can still persist seat deadlines during asyncio shutdown.


if __name__ == "__main__":
    asyncio.run(main())
