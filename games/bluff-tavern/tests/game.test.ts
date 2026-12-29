import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRooms } from "../src/server/rooms.ts";
import { move, view } from "../src/game/engine.ts";
import { advice } from "../src/client/assistant.ts";
const user = (i: number) => ({
  key: String(i).padStart(32, "0"),
  name: "玩家" + i,
});
function setup(n: number, path = ":memory:") {
  const { run, close } = openRooms(path);
  const { id } = run({ op: "create", ...user(0) }, 0);
  for (let i = 1; i < n; i++) run({ op: "join", ...user(i), id }, 0);
  const { game } = run({ op: "start", id, ...user(0) }, 0);
  return { id, game, run, close };
}
for (const n of [2, 3, 4])
  test(n + " players: play to completion, restart", (t) => {
    const { game, id, run, close } = setup(n);
    t.after(close);
    assert.equal(game.ps.flatMap((p) => p.hand).length, n * 5);
    assert.throws(() => run({ op: "join", id, ...user(4) }, 0));
    assert.throws(() => run({ op: "poll", id, ...user(5) }, 0));
    let g = game,
      now = 0;
    for (let round = 1; round <= 24; round++) {
      const state = view(g, g.turn, id, now);
      assert.ok(advice(state).ids.length);
      for (const [i, p] of state.ps.entries()) {
        assert.equal(p.hand === null, i !== g.turn);
        assert.equal(p.initialGood === undefined, i !== g.turn);
        assert.ok(!("key" in p) && !("limit" in p));
      }
      const play = {
        op: "play" as const,
        id,
        ...user(g.turn),
        v: g.v,
        ids: [0],
      };
      assert.throws(() => run({ ...play, ids: [0, 0] }, now));
      assert.throws(() => run({ ...play, ids: [5] }, now));
      g = run(play, now).game;
      assert.equal(view(g, g.turn, id, now).last?.cards, null);
      assert.throws(() => run(play, now));
      const invalid = { ...play, ...user(g.turn), v: g.v, ids: false };
      assert.throws(() => run(JSON.parse(JSON.stringify(invalid)), now));
      g = run({ op: "call", id, ...user(g.turn), v: g.v }, now).game;
      assert.equal(view(g, g.turn, id, now).last?.cards?.length, 1);
      if (g.phase === "end") break;
      now = g.until;
      g = run({ op: "poll", id, ...user(0) }, now).game;
      assert.equal(g.round, round + 1);
    }
    assert.equal(g.phase, "end");
    assert.equal(g.ps.filter((p) => !p.dead).length, 1);
    assert.equal(run({ op: "start", id, ...user(0) }, now).game.round, 1);
  });
test("forced call, joker and elimination", (t) => {
  const { game: g, close } = setup(2);
  t.after(close);
  const i = g.turn,
    j = 1 - i;
  g.ps[i].hand = ["★"];
  g.ps[j].limit = 1;
  move(g, [0], 0);
  assert.throws(() => move(g, [0], 0));
  move(g, null, 0);
  assert.equal(g.penalty?.i, j);
  assert.equal(g.phase, "end");
  assert.equal(g.turn, i);
});
test("bluff, safe shot", (t) => {
  const { game: g, close } = setup(2);
  t.after(close);
  const i = g.turn;
  g.ps[i].limit = 2;
  g.target = "A";
  g.ps[i].hand = ["K", "A"];
  move(g, [0], 0);
  move(g, null, 0);
  assert.equal(g.penalty?.i, i);
  assert.equal(g.phase, "show");
  assert.equal(g.turn, i);
});
test("restart, timed actions and room expiry", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bluff-"));
  const path = join(dir, "test.db");
  const { id, close } = setup(3, path);
  close();
  const db = openRooms(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  const poll = { op: "poll" as const, id, ...user(0) };
  assert.equal(db.run(poll, 59999).changed, false);
  assert.equal(db.run(poll, 60000).game.last?.cards.length, 1);
  assert.ok(db.run(poll, 120000).game.penalty);
  assert.throws(() => db.run(poll, 120000 + 86400001));
});
