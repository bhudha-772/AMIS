// Run: npx tsx src/utils/quantStrategies.test.ts
import { alignPartner, allCalls, askStrategies, describeOpinion, describeStuck, followCalls, LOOKBACK, partnerOf, STRATEGY_NAMES, STUCK_TESTED, takeTrade, whoIsStuck, type Bar, type Call } from "./quantStrategies";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) passed++;
  else { failed++; console.error(`  FAIL ${name}`, detail); }
};
const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const toBars = (closes: number[], r = seeded(1)): Bar[] => closes.map((close, i) => {
  const open = closes[Math.max(0, i - 1)];
  return { time: 1.75e9 + i * 900, open, close, high: Math.max(open, close) * (1 + 0.0002 * r()), low: Math.min(open, close) * (1 - 0.0002 * r()), volume: 100 + Math.floor(200 * r()) };
});
const walk = (n: number, seed: number, next: (z: number, last: number) => number = (z) => z) => {
  const r = seeded(seed), out = [100];
  let last = 0;
  while (out.length < n) { last = next(0.0005 * normal(r), last); out.push(out[out.length - 1] * Math.exp(last)); }
  return out;
};
const size = { stop: 1.5, target: 3 };
const callsOf = (bars: Bar[], partner?: number[]) => Object.fromEntries(allCalls(bars, partner).map((s) => [s.name, s.calls]));

// ── No strategy may use the future
{
  const n = 1600, cut = 1200, a = walk(n, 11), b = [...a.slice(0, cut), ...walk(n - cut, 12).map((p) => (p / 100) * a[cut - 1] * 1.01)];
  const linked = (x: number[], s: number) => { const r = seeded(s); return x.map((p) => p * 1.3 * (1 + 0.0008 * normal(r))); };
  const barsA = toBars(a), barsB = toBars(b);
  const pa = linked(a, 5), pb = [...pa.slice(0, cut), ...linked(b, 6).slice(cut)];
  const before = callsOf(barsA, pa), after = callsOf(barsB, pb);
  for (const name of STRATEGY_NAMES) {
    const same = before[name].slice(0, cut).every((c, i) => c === after[name][i]);
    const used = before[name].slice(0, cut).filter(Boolean).length;
    check(`${name}: the past does not change with the future`, same);
    check(`${name}: does speak up sometimes, and not always`, used > 0 && used < cut - LOOKBACK, used);
    if (name !== "Time of day") check(`${name}: both ways`, before[name].includes(1) && before[name].includes(-1));
  }
}

// ── Each finds what it is meant to find
const averageOf = (bars: Bar[], name: string, partner?: number[]) => {
  const t = followCalls(bars, callsOf(bars, partner)[name], size, 0);
  return { n: t.length, average: t.reduce((s, x) => s + x.result, 0) / t.length };
};
const trending = toBars(walk(6000, 21, (z, last) => 0.35 * last + z));
const snapping = toBars(walk(6000, 22, (z, last) => -0.35 * last + z));
check("the test follows trends that exist", averageOf(trending, "Trend or snap-back test").average > 0.05, averageOf(trending, "Trend or snap-back test"));
check("the test fades moves that reverse", averageOf(snapping, "Trend or snap-back test").n > 20, averageOf(snapping, "Trend or snap-back test"));
{
  const r = seeded(31), centre: number[] = [100]; let p = 100;
  while (centre.length < 6000) { p += 0.15 * (100 - p) + 0.05 * normal(r); centre.push(p); }
  check("mean reversion works on a market that reverts", averageOf(toBars(centre), "Mean reversion").average > 0.15, averageOf(toBars(centre), "Mean reversion"));
  check("the learning model learns it", averageOf(toBars(centre), "Learning model").average > 0.15, averageOf(toBars(centre), "Learning model"));
  const other = walk(6000, 33), gap = centre.map((c) => (c - 100) / 100);
  const mine = other.map((o, i) => o * 1.2 * (1 + gap[i]));
  check("pairs works on two linked markets", averageOf(toBars(mine), "Pairs", other).average > 0.1, averageOf(toBars(mine), "Pairs", other));
}
{ // on random prices nothing may look good
  const sums: Record<string, number[]> = {};
  for (let seed = 50; seed < 62; seed++) {
    const bars = toBars(walk(3000, seed), seeded(seed)), partner = walk(3000, seed + 500);
    for (const { name, calls } of allCalls(bars, partner)) (sums[name] ??= []).push(...followCalls(bars, calls, size, 0).map((t) => t.result));
  }
  for (const [name, r] of Object.entries(sums)) {
    const m = r.reduce((a, b) => a + b, 0) / r.length, se = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length / r.length);
    check(`${name}: no edge on random prices`, r.length === 0 || m < 3 * se, [m, se, r.length]);
  }
}

// ── Stuck traders
const flat = (n: number, at: number, r: () => number) => Array.from({ length: n }, () => at + 0.05 * normal(r));
{
  const r = seeded(77);
  const fall = toBars([...flat(150, 100, r), ...flat(25, 99, r), 98.6]), i = fall.length - 1, s = whoIsStuck(fall, i);
  check("buyers above a fall are stuck and leaving", s?.side === "buyers" && s.leaving && s.share > 0.7 && s.entered > 99.5 && s.exit > 98.6, s);
  const waiting = whoIsStuck(fall, i - 1);
  check("stuck, but not at the exit yet", waiting?.side === "buyers" && !waiting.leaving, waiting);
  const rise = toBars([...flat(150, 100, r), ...flat(25, 101, r), 101.4]), up = whoIsStuck(rise, rise.length - 1);
  check("sellers below a rise are stuck and leaving", up?.side === "sellers" && up.leaving && up.entered < 100.5, up);
  check("nobody is stuck in a flat market", whoIsStuck(toBars(flat(200, 100, r)), 199) === null);
  check("it calls sell, then buy", callsOf(toBars([...flat(250, 100, r), ...flat(25, 99, r), 98.6]))["Stuck traders"].at(-1) === -1 && callsOf(toBars([...flat(250, 100, r), ...flat(25, 101, r), 101.4]))["Stuck traders"].at(-1) === 1);
  const heavy = fall.map((b, k) => ({ ...b, volume: k > 150 ? 1e6 : 1 }));
  check("volume counts, not the number of bars", whoIsStuck(heavy, i)!.entered < 99.2 && s!.entered > 99.5);
}

// ── Trades and opinions
const up = toBars(Array.from({ length: 150 }, (_, i) => 100 + i * 0.1));
check("a buy in a rise reaches the target", Math.abs(takeTrade(up, 0, "BUY", 1, 2, 0)!.result - 2) < 1e-9 && takeTrade(up, 0, "SELL", 1, 2, 0)!.result === -1);
check("a trade still open at the end has no result", takeTrade(up, 145, "BUY", 5, 10, 0) === null);
const everyBar: Call[] = trending.map(() => 1);
const trades = followCalls(trending, everyBar, size, 0);
check("one trade at a time", trades.every((t, k) => !k || t.i > trades[k - 1].i) && trades.length < trending.length / 2);
const opinions = askStrategies(trending, "BUY", size, 0);
check("no partner, no pairs", opinions.length === STRATEGY_NAMES.length - 1 && !opinions.some((o) => o.name === "Pairs"));
const flipped = askStrategies(trending, "SELL", size, 0);
check("agree and disagree swap with the side", opinions.every((o, k) => (o.says === "nothing" ? flipped[k].says === "nothing" : o.says !== flipped[k].says)));
check("too few bars gives no opinions", askStrategies(trending.slice(0, 150), "BUY", size, 0).length === 0);
const said = { name: "Momentum", idea: "", says: "agrees" as const, trades: 80, average: 0.254 };
check("an opinion comes with its record", describeOpinion(said) === "Momentum agrees (80 past trades here made +0.25 per 1 at risk)", describeOpinion(said));
check("a short record says so", describeOpinion({ ...said, trades: 12 }) === "Momentum agrees (only 12 past trades here, too few to judge)");
const trapped = { side: "buyers" as const, share: 0.8, entered: 101, exit: 99, leaving: false };
check("a stuck line always carries the test result", describeStuck(trapped, 2).endsWith(STUCK_TESTED) && describeStuck({ ...trapped, side: "sellers", leaving: true }, 2).endsWith(STUCK_TESTED));
check("nobody stuck, nothing to add", describeStuck(null, 2) === "No large group of traders looks stuck.");
check("partner lines up by time", JSON.stringify(alignPartner(up.slice(0, 4), [up[1], up[3]].map((b, k) => ({ ...b, close: k + 1 })))) === "[null,1,1,2]");
check("partner names", partnerOf("EURUSDm") === "GBPUSDm" && partnerOf("XAUUSD") === "XAGUSD" && partnerOf("US30m") === null);

console.log(`=== Quant Strategy Tests: ${passed} passed, ${failed} failed ===`);
if (failed) process.exit(1);
