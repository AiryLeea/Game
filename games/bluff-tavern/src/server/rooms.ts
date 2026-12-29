import { DatabaseSync } from "node:sqlite";
import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { check, deal, lobby, move, start, type Game } from "../game/engine.ts";
import type { Command } from "../shared/protocol.ts";
const day = 86400000;
function join(game: Game, { key, name }: Command) {
  check(game.phase === "lobby" && game.ps.length < 4, "牌局已开始或房间已满");
  check(
    typeof name === "string" && /^[\p{L}\p{N}_-]{1,8}$/u.test(name),
    "昵称请用 1～8 个汉字、字母或数字",
  );
  check(!game.ps.some((p) => p.name === name), "昵称重复，请换一个");
  game.ps.push({ name, key, hand: [], hits: 0, dead: false, limit: 0 });
}
export function seat(game: Game, key: string) {
  return game.ps.findIndex((p) => p.key === key);
}
// Synchronous read, transition and write. Only one server owns this database.
export function openRooms(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,state TEXT NOT NULL,updated INTEGER NOT NULL)",
  );
  const read = db.prepare("SELECT state FROM rooms WHERE id=? AND updated>=?");
  const save = db.prepare("UPDATE rooms SET state=?,updated=? WHERE id=?");
  const insert = db.prepare("INSERT OR IGNORE INTO rooms VALUES(?,?,?)");
  const purge = db.prepare("DELETE FROM rooms WHERE updated<?");
  function run(a: Command, now = Date.now()) {
    check(
      a && typeof a.key === "string" && /^[a-f0-9]{32}$/.test(a.key),
      "身份异常，请刷新",
    );
    if (a.op === "create") {
      const game = lobby();
      join(game, a);
      purge.run(now - day);
      for (let attempt = 0; attempt < 10; attempt++) {
        const id = String(randomInt(100000, 1000000));
        if (insert.run(id, JSON.stringify(game), now).changes)
          return { id, game, changed: true };
      }
      throw Error("房间忙，请重试");
    }
    const id = a.id;
    check(typeof id === "string" && /^\d{6}$/.test(id), "请输入六位房间码");
    const row = read.get(id, now - day);
    check(row, "房间不存在或已过期");
    const game: Game = JSON.parse(String(row.state));
    const i = seat(game, a.key);
    if (a.op === "join" && i < 0) join(game, a);
    else {
      check(i >= 0, "你已离开房间");
      if (game.phase === "show" && now >= game.until)
        deal(game, game.turn, now);
      else if (game.phase === "play" && now >= game.until)
        move(game, game.last ? null : [0], now);
      else if (a.op === "leave") {
        check(game.phase === "lobby" || game.phase === "end");
        game.ps.splice(i, 1);
        game.phase = "lobby";
      } else if (a.op === "start") {
        check(
          i === 0 &&
            (game.phase === "lobby" || game.phase === "end") &&
            game.ps.length >= 2,
        );
        start(game, now);
      } else if (a.op === "play" || a.op === "call") {
        check(
          game.v === a.v && game.phase === "play" && game.turn === i,
          "牌局已更新，请重试",
        );
        if (a.op === "call") move(game, null, now);
        else {
          check(Array.isArray(a.ids));
          move(game, a.ids, now);
        }
      } else {
        check(a.op === "poll" || a.op === "join");
        return { id, game, changed: false };
      }
    }
    game.v++;
    save.run(JSON.stringify(game), now, id);
    return { id, game, changed: true };
  }
  return { run, close: () => db.close() };
}
