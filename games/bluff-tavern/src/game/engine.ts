import { randomInt as rand } from "node:crypto";
import type { Card, PublicPlayer, Snapshot } from "../shared/protocol.ts";
interface Player extends Omit<PublicPlayer, "hand" | "count"> {
  key: string;
  hand: Card[];
  limit: number;
}
export interface Game extends Omit<
  Snapshot,
  "id" | "me" | "forced" | "remain" | "last" | "ps"
> {
  ps: Player[];
  until: number;
  last: { i: number; cards: Card[] } | null;
}
export function check(ok: unknown, msg = "当前不能这样操作"): asserts ok {
  if (!ok) throw Error(msg);
}
export function lobby(): Game {
  return {
    ps: [],
    phase: "lobby",
    log: [],
    v: 1,
    round: 0,
    turn: 0,
    target: "A",
    history: [],
    penalty: null,
    last: null,
    until: 0,
  };
}
export function start(g: Game, now: number) {
  for (const p of g.ps)
    Object.assign(p, {
      hits: 0,
      limit: 1 + rand(6),
      dead: false,
      reads: undefined,
    });
  g.log = [];
  g.round = 0;
  g.result = undefined;
  deal(g, rand(g.ps.length), now);
}
function next(g: Game, i: number, hand = true): number {
  for (let k = 1; k <= g.ps.length; k++) {
    let j = (i + k) % g.ps.length,
      p = g.ps[j];
    if (!p.dead && (!hand || p.hand.length)) return j;
  }
  throw Error("无可用座位");
}
export function deal(g: Game, i: number, now: number) {
  let deck: Card[] = [..."AAAAAAKKKKKKQQQQQQ★★"] as Card[];
  for (let p of g.ps)
    p.hand = p.dead
      ? []
      : Array.from({ length: 5 }, () => deck.splice(rand(deck.length), 1)[0]);
  Object.assign(g, {
    phase: "play",
    turn: i,
    target: "AKQ"[rand(3)],
    round: g.round + 1,
    history: [],
    last: null,
    until: now + 60000,
  });
  for (const p of g.ps)
    p.initialGood = p.hand.filter((c) => c === g.target || c === "★").length;
  g.log.push("第 " + g.round + " 轮 · 目标 " + g.target);
}
const forced = (g: Game) =>
  g.last && g.ps.filter((p) => p.hand.length).length === 1;
export function move(g: Game, ids: number[] | null, now: number) {
  let i = g.turn,
    p = g.ps[i];
  for (const player of g.ps)
    player.reads ??= { seen: 0, fake: 0, chances: 0, calls: 0 };
  if (g.last && !forced(g)) {
    p.reads!.chances++;
    if (!ids) p.reads!.calls++;
  }
  if (ids) {
    check(
      Array.isArray(ids) &&
        ids.length >= 1 &&
        ids.length <= 3 &&
        new Set(ids).size === ids.length &&
        ids.every((n) => Number.isInteger(n) && p.hand[n]) &&
        !forced(g),
    );
    g.history ??= [];
    g.history.push({ seat: i, count: ids.length });
    g.last = { i, cards: ids.map((j) => p.hand[j]) };
    p.hand = p.hand.filter((_, j) => !ids.includes(j));
    g.turn = next(g, i);
    g.until = now + 60000;
    g.log.push(p.name + " 声称出了 " + ids.length + " 张 " + g.target);
  } else {
    check(g.last);
    let fake = g.last.cards.some((c) => c !== g.target && c !== "★"),
      j = fake ? g.last.i : i,
      q = g.ps[j];
    const reads = g.ps[g.last.i].reads!;
    reads.seen++;
    if (fake) reads.fake++;
    q.dead = ++q.hits === q.limit;
    g.penalty = { i: j, dead: q.dead, caller: i };
    g.result =
      p.name +
      " 质疑" +
      g.ps[g.last.i].name +
      "，" +
      (fake ? "抓到假牌" : "全是真牌") +
      " · " +
      q.name +
      (q.dead ? " 出局" : " 安全");
    g.log.push(g.result + "（" + g.last.cards.join(" ") + "）");
    g.turn = q.dead ? next(g, j, false) : j;
    g.phase = g.ps.filter((p) => !p.dead).length === 1 ? "end" : "show";
    g.until = now + 6500;
  }
  g.log = g.log.slice(-40);
}
export function view(g: Game, i: number, id: string, now: number): Snapshot {
  let { phase, turn, round, target, log, until, result, v, last } = g;
  return {
    id,
    phase,
    turn,
    round,
    target,
    log,
    history: g.history,
    penalty: phase === "show" || phase === "end" ? g.penalty : null,
    remain: until - now || 0,
    result,
    v,
    me: i,
    forced: !!forced(g),
    last: last && {
      i: last.i,
      n: last.cards.length,
      cards: phase === "play" ? null : last.cards,
    },
    ps: g.ps.map(({ name, dead, hits, hand, initialGood, reads }, j) => ({
      name,
      dead,
      hits,
      reads,
      initialGood: j === i ? initialGood : undefined,
      count: hand.length,
      hand: j === i ? hand : null,
    })),
  };
}
