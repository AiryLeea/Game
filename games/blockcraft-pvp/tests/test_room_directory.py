"""Exercise the signaling handler with actual HTTP/WebSocket frames, without a listener."""
import asyncio
import importlib.util
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "bc_signal", Path(__file__).resolve().parents[1] / "signal-server" / "bc_signal.py")
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)


class Writer:
    def __init__(self):
        self.data = bytearray()
        self.closed = False
        self.pong = asyncio.Event()

    def write(self, chunk):
        self.data.extend(chunk)
        if b'{"k":"pong"}' in chunk:
            self.pong.set()

    async def drain(self):
        pass

    def is_closing(self):
        return self.closed

    def close(self):
        self.closed = True

    async def wait_closed(self):
        pass


def text_frame(message):
    payload = json.dumps(message, separators=(",", ":")).encode()
    mask = b"\x00\x01\x02\x03"
    size = len(payload)
    header = bytes((0x81, 0x80 | size)) if size < 126 else b"\x81\xfe" + size.to_bytes(2, "big")
    return header + mask + bytes(value ^ mask[i % 4] for i, value in enumerate(payload))


class RoomDirectory(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.clients = []
        self.addAsyncCleanup(self.close_clients)

    async def close_clients(self):
        for reader, task in self.clients:
            reader.feed_eof()
            await task
        self.assertEqual(relay.rooms, {})

    async def socket(self, room, message):
        reader, writer = asyncio.StreamReader(), Writer()
        reader.feed_data((f"GET /sig?room={room} HTTP/1.1\r\nHost: test\r\nUpgrade: websocket\r\n"
                          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n").encode())
        reader.feed_data(text_frame(message) + text_frame({"k": "ping"}))
        task = asyncio.create_task(relay.handle_client(reader, writer))
        self.clients.append((reader, task))
        await asyncio.wait_for(writer.pong.wait(), 2)
        return reader, task

    async def page(self, cursor=""):
        reader, writer = asyncio.StreamReader(), Writer()
        suffix = "?since=" + cursor if cursor else ""
        reader.feed_data(f"GET /sig/rooms{suffix} HTTP/1.1\r\nHost: test\r\n\r\n".encode())
        await relay.handle_client(reader, writer)
        headers, body = writer.data.split(b"\r\n\r\n", 1)
        self.assertIn(b"200 OK", headers)
        self.assertIn(b"Cache-Control: no-store", headers)
        return json.loads(body)

    async def directory(self):
        return (await self.page())["rooms"]

    async def test_game_relay_is_rejected_before_websocket_upgrade(self):
        reader,writer=asyncio.StreamReader(),Writer()
        reader.feed_data(b"GET /sig?room=ABC&coord=20&lane=relay HTTP/1.1\r\nHost: test\r\n"
                         b"Upgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n")
        reader.feed_eof()
        with patch.object(relay,'coordinator',SimpleNamespace(pending=set())):
            await relay.handle_client(reader,writer)
        self.assertTrue(writer.data.startswith(b'HTTP/1.1 503'))
        self.assertNotIn(b'101 Switching Protocols',writer.data)

    async def test_directory_changes_only_and_fallback(self):
        msg = {"k": "beacon", "from": "host", "v": 19}
        reader, task = await self.socket("FIRST", msg)
        await self.socket("KEEP", msg)
        page = await self.page()
        same = await self.page(page["revision"])
        self.assertEqual(same, dict(revision=page["revision"], delta=True, rooms=[], removed=[]))
        reader.feed_eof()
        await task
        await self.socket("ADDED", msg)
        change = await self.page(page["revision"])
        self.assertEqual(change["removed"], ["FIRST"])
        self.assertEqual(change["rooms"], [dict(code="ADDED", v=19)])
        fallback = await self.page("1")
        self.assertFalse(fallback.get("delta"))
        self.assertEqual({r["code"] for r in fallback["rooms"]}, {"ADDED", "KEEP"})

    async def test_same_protocol_relisted_with_a_different_build(self):
        peer = relay.Peer(None, Writer(), "MATCH")
        peer.managed = True
        room = SimpleNamespace(host="host", live={"host": peer}, term=1,
                               lease=float("inf"), version="20261215-69")
        msg = json.dumps({"k": "beacon", "from": "host", "term": 1, "v": relay.VERSION,
                          "listing": {"build": "not-authoritative"}}).encode()
        with patch.object(relay, "coordinator", SimpleNamespace(rooms={"MATCH": room})), \
             patch.dict(relay.rooms, {"MATCH": {peer}}):
            relay.route_signal(peer, msg)
            first = await self.page()
            self.assertEqual(first["rooms"], [dict(code="MATCH", v=relay.VERSION, build="20261215-69")])
            room.version = "20261215-70"
            relay.route_signal(peer, msg)
            delta = await self.page(first["revision"])
            self.assertEqual(delta["rooms"], [dict(code="MATCH", v=relay.VERSION, build="20261215-70")])
        relay.directory_dirty = True

    async def test_addressed_handshake_is_isolated_and_broadcast_still_works(self):
        group = [relay.Peer(None, Writer(), "ROUTE") for _ in range(32)]
        relay.rooms["ROUTE"] = set(group)
        try:
            for i, peer in enumerate(group):
                relay.route_signal(peer, json.dumps({"k": "hello", "from": "p"+str(i)}).encode())
            relay.route_signal(group[0], b'{"k":"offer","from":"p0","to":"p2"}')
            self.assertEqual([i for i,p in enumerate(group) if p.writer.data], [2])
            relay.route_signal(group[0], b'{"k":"who","from":"p0"}')
            self.assertTrue(all(b'"who"' in p.writer.data for p in group[1:]))
            self.assertFalse(group[0].writer.data)
        finally:
            del relay.rooms["ROUTE"]

    async def test_lone_hosts_and_queue_only_publish_room_metadata(self):
        await self.socket("SEARCH", {"k": "who", "from": "visitor"})
        listing = dict(mode="lockdown", name="阿杰", humans=2, bots=4, queued=1, admit="queue")
        await self.socket("FIRST", {"k": "beacon", "from": "first", "v": 10, "listing": listing,
                                    "to": "unused", "sdp": "not-a-listing-field"})
        await self.socket("SOLO", {"k": "beacon", "from": "solo", "v": 10,
                                   "listing": dict(listing, humans=1, bots=0, queued=0, admit="join")})
        rows = {row["code"]: row for row in await self.directory()}
        self.assertEqual(set(rows), {"FIRST", "SOLO"})
        self.assertEqual(rows["FIRST"], dict(code="FIRST", v=10, **listing))
        self.assertEqual(rows["SOLO"]["humans"], 1)
        self.assertNotIn("SEARCH", rows)

    async def test_takeover_disconnect_expiry_and_old_hosts(self):
        old, task = await self.socket("FIVE", {"k": "beacon", "from": "old", "v": 4})
        self.assertEqual(await self.directory(), [{"code": "FIVE", "v": 4}])
        await self.socket("FIVE", {"k": "beacon", "from": "new", "v": 5})
        old.feed_eof()
        await task
        self.assertEqual(await self.directory(), [{"code": "FIVE", "v": 5}])
        with patch.object(relay, "LISTING_TIMEOUT_SEC", -1):
            self.assertEqual(await self.directory(), [])
        await self.socket("FIVE", {"k": "offer", "from": "visitor", "v": 99})
        self.assertEqual(await self.directory(), [{"code": "FIVE", "v": 5}])

    async def test_full_bot_game_has_a_separate_waiting_list(self):
        listing = dict(name="test", mode="tdm", humans=1, bots=31, queued=3, admit="queue")
        await self.socket("LARGE", {"k": "beacon", "from": "host", "v": 19, "listing": listing})
        await self.socket("SEATS", {"k": "beacon", "from": "host", "v": 19,
                                    "listing": dict(listing, humans=2)})
        await self.socket("PEERS", {"k": "beacon", "from": "host", "v": 19,
                                    "listing": dict(listing, queued=32)})
        rooms = {row["code"]: row for row in await self.directory()}
        self.assertEqual(rooms["LARGE"], dict(code="LARGE", v=19, **listing))
        self.assertNotIn("humans", rooms["SEATS"])
        self.assertNotIn("humans", rooms["PEERS"])

    async def test_invalid_counts_never_become_real_players(self):
        await self.socket("COUNT", {"k": "beacon", "from": "test", "v": 5, "listing": {
            "name": "test", "mode": "tdm", "humans": True, "bots": -7, "queued": 0, "admit": "join"}})
        self.assertEqual(await self.directory(), [{"code": "COUNT", "v": 5}])


if __name__ == "__main__":
    unittest.main()
