import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { attach } from "../src/server/websocket.ts";
import type { Snapshot } from "../src/shared/protocol.ts";
async function receive(ws: WebSocket): Promise<Snapshot> {
  const [data] = await once(ws, "message");
  return JSON.parse(data.toString());
}
test(
  "WebSocket private push, duplicate play, rejoin and lobby leave",
  { timeout: 5000 },
  async (t) => {
    const server = createServer();
    const close = attach(server, ":memory:");
    t.after(() => {
      close();
      server.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const connect = () =>
      new WebSocket("ws://127.0.0.1:" + address.port + "/room");
    const sockets = [connect(), connect()];
    await Promise.all(sockets.map((ws) => once(ws, "open")));
    const key = (i: number) => String(i).repeat(32);
    const send = (i: number, op: string, fields = {}) =>
      sockets[i].send(
        JSON.stringify({ op, name: "玩家" + i, key: key(i), ...fields }),
      );
    const both = () => Promise.all(sockets.map(receive));
    send(0, "create");
    const { id } = await receive(sockets[0]);
    send(1, "join", { id });
    await both();
    send(1, "leave", { id });
    const [alone, left] = await both();
    assert.equal(alone.ps.length, 1);
    assert.deepEqual(left, { left: true });
    send(1, "join", { id });
    await both();
    send(0, "start", { id });
    const states = await both();
    for (const [i, state] of states.entries()) {
      assert.equal(state.me, i);
      assert.equal(state.ps[i].hand?.length, 5);
      assert.equal(state.ps[1 - i].hand, null);
      assert.ok(!JSON.stringify(state).includes(key(i)));
    }
    const { turn, v } = states[0];
    const duplicate = new Promise<object>((resolve) => {
      const ws = sockets[turn];
      function handle(data: Buffer) {
        const result = JSON.parse(data.toString());
        if (result.error) {
          ws.off("message", handle);
          resolve(result);
        }
      }
      ws.on("message", handle);
    });
    const updates = both();
    for (let i = 0; i < 2; i++) send(turn, "play", { id, v, ids: [0] });
    for (const state of await updates) {
      assert.equal(state.v, v + 1);
      assert.equal(state.last?.cards, null);
    }
    assert.ok("error" in (await duplicate));
    sockets[turn].close();
    sockets[turn] = connect();
    await once(sockets[turn], "open");
    send(turn, "poll", { id });
    assert.equal((await receive(sockets[turn])).ps[turn].hand?.length, 4);
    send(1 - turn, "call", { id, v: v + 1 });
    for (const state of await both())
      assert.equal(state.last?.cards?.length, 1);
  },
);
