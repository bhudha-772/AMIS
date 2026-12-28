// Run: npx tsx src/utils/tradeDebate.test.ts
import {
  argue, bounceSignal, decide, derivVotes, forexVotes, replayAccumulator, replayForex, replayHigherLower, stoppedEarly,
  recentSpeed, type Replay, type ReplayCandle, type Vote,
} from "./tradeDebate";
import { parseDebateRequest, runDebate } from "../debateApi";

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) passed++;
  else { failed++; console.error(`  FAIL ${name}`, detail); }
};
const near = (a: number, b: number, by = 1e-9) => Math.abs(a - b) <= by;
const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const normal = (random: () => number) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

// ── The decision
const good: Replay = { trades: 100, wins: 60, breakEven: 0.5, average: 0.1, recent: 0.1, what: "x" };
const votes = (...yes: boolean[]): Vote[] => yes.map((y, i) => ({ name: (["Money", "Market", "Cost"] as const)[i], yes: y, reason: "" }));
const idea = { symbol: "R_50", side: "HIGHER" as const };
const args = (forShare: number) => ({ for: ["a"], against: ["b"], forShare });
check("all good is approved", decide(idea, votes(true, true, true), good, args(72)).approved);
check("two votes are enough", decide(idea, votes(true, false, true), good, args(60)).approved);
check("one vote stops it", !decide(idea, votes(true, false, false), good, args(90)).approved);
check("59% stops it", !decide(idea, votes(true, true, true), good, args(59)).approved);
check("a score that is not a number stops it", !decide(idea, votes(true, true, true), good, args(NaN)).approved);
check("no debate stops it", !decide(idea, votes(true, true, true), good).approved);
check("only a missing answer is unfinished", decide(idea, votes(true, true, true), good).unfinished && !decide(idea, votes(true, false, false), good).unfinished && !decide(idea, votes(true, true, true), good, args(10)).unfinished);
check("a losing replay stops it", !decide(idea, votes(true, true, true), { ...good, average: -0.01 }, args(90)).approved);
check("a zero replay stops it", !decide(idea, votes(true, true, true), { ...good, average: 0 }, args(90)).approved);
check("29 replays are too few", stoppedEarly(votes(true, true, true), { ...good, trades: 29 }) !== null);
check("30 replays are enough", stoppedEarly(votes(true, true, true), { ...good, trades: 30 }) === null);
check("reason shows the loss", /lost \$2\.00 for every \$100/.test(decide(idea, votes(true, true, true), { ...good, average: -0.02 }).reason));

const split = argue([{ leans: true, weight: 3, text: "a" }, { leans: false, weight: 1, text: "b" }, { leans: true, weight: 0.5, text: "c" }]);
check("weights make the share", near(split.forShare, (3.5 / 4.5) * 100) && split.for.join() === "a,c" && split.against.join() === "b");
check("no points is no case", argue([]).forShare === 0);

// ── Votes
const yes = (list: Vote[]) => list.map((v) => (v.yes ? "y" : "n")).join("");
check("fair Deriv bet", yes(derivVotes({ stake: 1, balance: 100, speed: 1, anyTime: -0.012 })) === "yyy");
check("big stake, fast market, dear bet", yes(derivVotes({ stake: 6, balance: 100, speed: 2, anyTime: -0.04 })) === "nnn");
check("no balance is a no", yes(derivVotes({ stake: 1, balance: 0, speed: 1, anyTime: 0 })) === "nyy");
check("speed: live moves against the usual ones", near(recentSpeed([100, 101, 100, 101, 100], [100, 102, 100]), 2, 0.02) && recentSpeed([1, 1], []) === 1);
const fx = { riskPercent: 1, openTrades: 0, counterTrend: false, intoRaid: false, h1h4Agree: null, slPips: 10, tpPips: 20, spreadPips: 0.5 };
check("fair forex trade", yes(forexVotes(fx)) === "yyy");
check("a spread over 5% of the stop loses the cost vote", yes(forexVotes({ ...fx, spreadPips: 0.51 })) === "yyn" && forexVotes(fx)[2].reason.includes("5.0% of the stop (limit 5%)"), forexVotes(fx)[2]);
check("bad forex trade", yes(forexVotes({ ...fx, riskPercent: 3, h1h4Agree: false, spreadPips: 2 })) === "nnn");

// ── Higher/Lower replay
const walk = (n: number, seed: number, step = 0.0005) => {
  const random = seeded(seed), out = [100];
  while (out.length < n) out.push(out[out.length - 1] * (1 + step * normal(random)));
  return out;
};
const ticks = walk(12000, 7);
const terms = { offset: 0.02, payout: 1.3, ticks: 5 };
const hl = replayHigherLower(ticks, "HIGHER", terms);
{ // the same count, done by hand
  let n = 0, wins = 0, free = 0, all = 0, allWins = 0;
  for (let i = 50; i + 5 < ticks.length; i++) {
    const won = ticks[i + 5] > ticks[i] - 0.02;
    all++; if (won) allWins++;
    if (i >= free && bounceSignal(ticks.slice(i - 49, i + 1)) === "HIGHER") { n++; if (won) wins++; free = i + 5; }
  }
  check("H/L counts", hl.replay.trades === n && hl.replay.wins === wins && n > 500, [hl.replay, n, wins]);
  check("H/L average", near(hl.replay.average, (wins / n) * 1.3 - 1) && near(hl.anyTime, (allWins / all) * 1.3 - 1));
}
check("H/L barrier side: a wide barrier nearly always wins", replayHigherLower(ticks, "LOWER", { ...terms, offset: 5 }).replay.wins === replayHigherLower(ticks, "LOWER", { ...terms, offset: 5 }).replay.trades);
check("bounce signal: fall", bounceSignal(Array.from({ length: 50 }, (_, i) => 100 - i)) === "HIGHER");
check("bounce signal: rise", bounceSignal(Array.from({ length: 50 }, (_, i) => 100 + i)) === "LOWER");
{ // changing the future must not change which ticks were entered before it
  const cut = 6000, changed = [...ticks.slice(0, cut), ...walk(6000, 99)];
  const before = replayHigherLower(ticks.slice(0, cut), "HIGHER", terms).replay, after = replayHigherLower(changed.slice(0, cut), "HIGHER", terms).replay;
  check("H/L past unchanged by the future", before.trades === after.trades && before.wins === after.wins);
}

// ── Accumulator replay
const acc = { offset: 0.001, growth: 0.02, hold: 4, calmLimit: 0.9 };
const steady = Array.from({ length: 2000 }, (_, i) => 100 * (1 + 0.0001 * (i % 2)));
const calm = replayAccumulator(steady, acc);
check("calm market always survives", calm.replay.wins === calm.replay.trades && near(calm.replay.average, 1.02 ** 4 - 1, 1e-12));
const jumpy = steady.map((p, i) => (i % 10 === 0 ? p * 1.01 : p));
check("jumpy market never looks calm", replayAccumulator(jumpy, acc).replay.trades === 0 && replayAccumulator(jumpy, acc).anyTime < 0);
{
  const p = walk(12000, 21, 0.0005), r = replayAccumulator(p, { ...acc, calmLimit: Infinity });
  check("no calm limit is the same as any time", near(r.replay.average, r.anyTime, 1e-12) && r.replay.trades > 1000);
}

// ── Forex replay
const bars = (closes: number[], wick = 0.0002): ReplayCandle[] => closes.map((c, i) => {
  const open = closes[Math.max(0, i - 1)];
  return { close: c, high: Math.max(open, c) + wick, low: Math.min(open, c) - wick };
});
const now = { slDistance: 0.0015, tpDistance: 0.003, spread: 0.0001 };
const noise = bars(walk(1500, 5, 0.0005).map((p) => p / 90));
const buy = replayForex(noise, "BUY", now);
check("forex replay finds trades", buy.trades >= 10, buy);
check("forex break-even with spread", near(buy.breakEven, 0.0016 / 0.0045));
check("a dearer spread never helps", replayForex(noise, "BUY", { ...now, spread: 0.0005 }).average < buy.average);
{
  const random = seeded(3), rising = [1];
  while (rising.length < 1500) rising.push(rising[rising.length - 1] + 0.0003 + 0.0004 * normal(random));
  const up = bars(rising);
  check("rising market: buying pays, selling does not", replayForex(up, "BUY", now).average > 0.3 && replayForex(up, "SELL", now).average < 0);
  const down = bars(rising.map((p) => 3 - p));
  const a = replayForex(up, "BUY", now), b = replayForex(down, "SELL", now);
  check("falling is treated like rising", Math.abs(a.average - b.average) < 0.15, [a, b]);
}
check("too few bars", replayForex(noise.slice(0, 40), "BUY", now).trades === 0);
{ // random prices must not look like a winning strategy
  let total = 0, n = 0;
  for (let seed = 100; seed < 160; seed++) {
    const r = replayForex(bars(walk(1500, seed, 0.0005).map((p) => p / 90)), seed % 2 ? "BUY" : "SELL", now);
    total += r.average * r.trades; n += r.trades;
  }
  check("random forex prices lose about the spread", total / n < 0.03 && total / n > -0.25, [total / n, n]);
}

// ── The AI debate, with a pretend AI
const request = parseDebateRequest({ symbol: "EURUSDm", side: "BUY", facts: ["a", "b", "c"] });
const refuses = async (name: string, run: () => unknown) => {
  try { await run(); check(name, false, "was accepted"); } catch { check(name, true); }
};
await refuses("bad side", () => parseDebateRequest({ symbol: "EURUSDm", side: "HOLD", facts: ["a", "b", "c"] }));
await refuses("bad symbol", () => parseDebateRequest({ symbol: "EUR;rm", side: "BUY", facts: ["a", "b", "c"] }));
await refuses("no facts", () => parseDebateRequest({ symbol: "EURUSDm", side: "BUY", facts: [] }));
await refuses("no body", () => parseDebateRequest(undefined));
const ai = (verdict: any) => async (prompt: string) =>
  prompt.includes("Two traders") ? verdict : { points: [prompt.includes("case FOR buying") ? "PRO" : "CON"] };
for (const forIsA of [true, false]) {
  let seen = "";
  const spy = async (p: string) => { if (p.includes("Two traders")) seen = p; return ai(forIsA ? { caseA: 80, caseB: 20, reason: "r" } : { caseA: 20, caseB: 80, reason: "r" })(p); };
  const r = await runDebate(request, spy, forIsA);
  check(`judge order ${forIsA ? "A" : "B"}`, r.forShare === 80 && r.for[0] === "PRO" && r.against[0] === "CON" && r.judge === "r");
  check(`judge sees them in that order (${forIsA})`, (seen.indexOf("PRO") < seen.indexOf("CON")) === forIsA);
}
for (const bad of [{}, null, { caseA: 0, caseB: 0 }, { caseA: "x", caseB: 5 }, { caseA: -5, caseB: 5 }]) {
  await refuses(`judge answer ${JSON.stringify(bad)}`, () => runDebate(request, ai(bad)));
}
await refuses("a side with no arguments", () => runDebate(request, async () => ({ points: [] })));

console.log(`=== Trade Debate Tests: ${passed} passed, ${failed} failed ===`);
if (failed) process.exit(1);
