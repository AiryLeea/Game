import type { Snapshot } from "../shared/protocol.ts";
function combinations(n: number, k: number) {
  if (k < 0 || n < k) return 0;
  let v = 1;
  for (let i = 1; i <= k; i++) v = (v * (n - i + 1)) / i;
  return v;
}
export function advice(state: Snapshot) {
  const { ps, me, target, last, forced, history = [] } = state;
  const self = ps[me],
    hand = self.hand!,
    good: number[] = [],
    other: number[] = [];
  hand.forEach((c, i) => (c === target || c === "★" ? good : other).push(i));
  const known = self.initialGood ?? good.length,
    rest = 8 - known;
  const claims = history
    .filter((h) => h.seat !== me)
    .reduce((a, h) => a + h.count, 0);
  const details = [
    "目标 " + target + "　手中真牌 " + good.length + " / " + hand.length,
    (self.initialGood == null ? "已知" : "起手") +
      "真牌 " +
      known +
      " 张，其他玩家和未发牌中最多还有 " +
      rest +
      " 张真牌。",
  ];
  let suspicion = 0;
  if (last) {
    const p = ps[last.i],
      seen = p.reads?.seen || 0,
      fakes = p.reads?.fake || 0;
    const prior = Math.max(0, 5 - p.count - last.n);
    let possible = 0;
    for (let k = 0; k <= 5; k++) {
      const weight =
        (combinations(rest, k) * combinations(15 - rest, 5 - k)) /
        combinations(15, 5);
      // Discount older claims because some could already have been bluffs.
      if (k >= last.n) possible += weight * (k >= last.n + prior ? 1 : 0.42);
    }
    const pressure = Math.min(0.16, Math.max(0, claims - rest) * 0.05);
    const habit = (fakes - 0.45 * seen) / (seen + 4);
    suspicion = Math.max(
      0.05,
      Math.min(
        0.95,
        0.1 +
          0.7 * (1 - possible) +
          pressure +
          0.5 * habit +
          (p.count === 0 ? 0.08 : 0),
      ),
    );
    details.push(
      "上家这次报 " +
        last.n +
        " 张，剩 " +
        p.count +
        " 张。本轮其他玩家共报 " +
        (claims || last.n) +
        " 张。",
    );
    details.push(
      seen
        ? "上家本局被翻牌 " + seen + " 次，其中 " + fakes + " 次有假牌。"
        : "上家还没有被翻牌的记录。",
    );
    details.push(
      "诈唬估计 " +
        Math.round(100 * suspicion) +
        "% · 根据发牌组合、报牌和已翻牌记录粗估，不能确定暗牌。",
    );
    const threshold =
      (good.length === hand.length ? 0.78 : good.length ? 0.61 : 0.39) +
      self.hits * 0.025;
    if (forced || suspicion >= threshold) {
      return {
        ids: [],
        title: "建议质疑",
        why: forced
          ? "只剩你还有手牌，必须质疑"
          : !good.length
            ? "没有真牌，质疑比跟假牌更合适"
            : "上家的报牌可信度偏低",
        details,
      };
    }
  }
  let next = null;
  for (let j = 1; j < ps.length; j++) {
    const p = ps[(j + me) % ps.length];
    if (!p.dead && p.count) {
      next = p;
      break;
    }
  }
  const chances = next?.reads?.chances || 0,
    calls = next?.reads?.calls || 0;
  const cautious = chances >= 3 && calls / chances < 0.28;
  const forcedNext = ps.filter((p) => !p.dead && p.count).length === 2;
  let ids, why;
  if (!good.length) {
    const n = cautious && !self.hits && other.length > 2 ? 2 : 1;
    ids = other.slice(0, n);
    why = n === 2 ? "下家很少质疑，可试着诈两张" : "没有真牌，只报一张风险较低";
    if (forcedNext && hand.length === 1) why = "最后一张是假牌，下家必须质疑";
  } else if (
    good.length === 1 &&
    other.length >= 2 &&
    cautious &&
    self.hits < 2
  ) {
    ids = other.slice(0, 1);
    why = "下家很少质疑，留一张真牌收尾";
  } else {
    ids = good.slice(0, 3);
    if (
      other.length &&
      good.length > 1 &&
      good.length <= 3 &&
      !forcedNext &&
      self.hits < 3
    )
      ids.pop();
    why =
      ids.length === hand.length
        ? "全是真牌，可以安全出完"
        : ids.length < good.length && other.length
          ? "保留真牌，避免下次只能诈唬"
          : "这手全真，被质疑也安全";
  }
  if (chances)
    details.push(
      "下家有 " + chances + " 次质疑机会，主动质疑 " + calls + " 次。",
    );
  return {
    ids,
    title:
      "建议出 " + ids.length + " 张 · " + ids.map((i) => hand[i]).join(" "),
    why,
    details,
  };
}
