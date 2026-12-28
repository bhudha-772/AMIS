// Run: node node_modules/tsx/dist/cli.mjs src/utils/ideaLab.test.ts
import { matchingTicks, readRule, testIdea, WARM_UP, zFor, type TickData } from "./ideaLab";

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => { ok ? passed++ : (failed++, console.error("FAIL:", what)); };

let seed = 1;
const random = () => { // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const market = (n: number, move = 0.00025): TickData => {
  const prices = [1000];
  while (prices.length < n) prices.push(Number((prices[prices.length - 1] * (1 + move * normal())).toFixed(2)));
  return { prices, times: prices.map((_, i) => 1_800_000_000 + i * 2), decimals: 2 };
};
const withDigits = (digits: number[]): TickData => ({
  prices: digits.map((d, i) => Number((100 + (i % 7) * 0.1 + d / 100).toFixed(2))),
  times: digits.map((_, i) => 1_800_000_000 + i), decimals: 2,
});

// ── Reading rules ──
const every = [
  "last digit is 7", "last digits 3 7", "4 evens in a row", "three odd digits in a row", "5 highs in a row", "5 lows in a row",
  "3 rises in a row", "3 falls in a row", "same digit 2 times", "digit 4 not seen for 20 ticks", "digit 4 at least 8 times in last 50",
  "digit 4 at most 2 times in the last 50 ticks", "digit 4 hottest in last 100", "digit 4 is the coldest in the last 100", "last move over 2x normal",
  "last 5 moves under 1.2x normal", "25 ticks since last knock-out", "after a knockout", "seconds 0 to 10", "hour 14", "hours 8-10",
];
for (const text of every) {
  const r = readRule(text);
  check(r.conditions.length === 1 && r.notUnderstood.length === 0, `understands "${text}"`);
}
const mixed = readRule("When 4 evens in a row and last digit is 2, the moon is full");
check(mixed.conditions.length === 2 && mixed.notUnderstood[0] === "the moon is full", "says which part it did not understand");
check(readRule("").conditions.length === 0 && readRule("  ").notUnderstood.length === 0, "an empty rule means any time");
check(readRule("last 5 moves under 0.5x normal").conditions[0]?.text.includes("0.5 times"), "a decimal is not split");
for (const bad of ["hour 25", "seconds 50 to 70", "0 evens in a row", "digit 4 not seen for 99999 ticks", "last digit is 12"]) {
  check(readRule(bad).conditions.length === 0, `rejects "${bad}"`);
}

// ── A rule never sees the future ──
const base = market(3000);
const cut = 2200;
const changed: TickData = { ...base, prices: base.prices.map((p, i) => (i > cut ? Number((p * 1.01 + 0.03).toFixed(2)) : p)) };
for (const text of every) {
  const c = readRule(text).conditions;
  const upTo = (d: TickData) => matchingTicks(d, c, 0.0006).filter((i) => i <= cut).join();
  check(upTo(base) === upTo(changed), `"${text}" does not change when later prices do`);
}

// ── Rules find the right ticks (compared with a slow, separate count) ──
const d = base.prices.map((p) => Number(p.toFixed(2).slice(-1)));
const same = (text: string, test: (i: number) => boolean) => {
  const want: number[] = [];
  for (let i = WARM_UP; i < d.length; i++) if (test(i)) want.push(i);
  check(want.length > 0 && matchingTicks(base, readRule(text).conditions).join() === want.join(), `"${text}" finds the right ticks`);
};
same("last digit is 7", (i) => d[i] === 7);
same("last digits 3 7", (i) => d[i - 1] === 3 && d[i] === 7);
same("3 evens in a row", (i) => [0, 1, 2].every((k) => d[i - k] % 2 === 0));
same("2 falls in a row", (i) => base.prices[i] < base.prices[i - 1] && base.prices[i - 1] < base.prices[i - 2]);
same("digit 4 not seen for 20 ticks", (i) => !d.slice(i - 19, i + 1).includes(4));
same("digit 4 at least 8 times in last 50", (i) => d.slice(i - 49, i + 1).filter((x) => x === 4).length >= 8);
same("digit 4 coldest in last 50", (i) => { const w = d.slice(i - 49, i + 1), c = (v: number) => w.filter((x) => x === v).length; return [0, 1, 2, 3, 5, 6, 7, 8, 9].every((v) => c(v) >= c(4)); });

// ── Paying out ──
const pattern = withDigits(Array.from({ length: WARM_UP + 1001 }, (_, i) => (i % 2 ? 7 : 2)));
const sure = testIdea(pattern, readRule("last digit is 2").conditions, { type: "matches", digit: 7 }, { payout: 8 });
check(sure.all.winRate === 1 && sure.all.average === 7, "a bet is decided by the NEXT digit");
const never = testIdea(pattern, readRule("last digit is 2").conditions, { type: "even" }, { payout: 1.95 });
check(never.all.wins === 0 && never.all.average === -1 && never.verdict === "loses", "a bet that never wins loses its stake");

const steady: TickData = { prices: Array(WARM_UP + 20).fill(100), times: Array.from({ length: WARM_UP + 20 }, (_, i) => i + 1), decimals: 2 };
steady.prices = steady.prices.map((p, i) => (i >= WARM_UP + 7 ? 101 : p)); // one jump, on tick 7
const accu = testIdea(steady, [], { type: "accumulator", growth: 0.05, hold: 3 }, { offset: 0.001 });
check(accu.outcomes.join() === "true,true,false,true,true,true,true", "accumulator trades run one at a time and end at the jump");
check(Math.abs(accu.winPays - 1.157625) < 1e-9, "accumulator growth compounds");

// ── Verdicts ──
check(Math.abs(zFor(0.025) - 1.96) < 0.001 && Math.abs(zFor(0.0005) - 3.2905) < 0.001, "confidence limits match the tables");
const fair = Array.from({ length: 31000 }, () => Math.floor(random() * 10));
const rigged = fair.slice();
for (let i = 3; i < rigged.length; i++) if (rigged[i - 1] === 2 && random() < 0.3) rigged[i] = 5;
const rule = readRule("last digit is 2").conditions, five = { type: "matches", digit: 5 } as const;
check(testIdea(withDigits(rigged), rule, five, { payout: 8.9 }, 50).verdict === "promising", "a real pattern is found, even after 50 ideas");
check(testIdea(withDigits(fair), rule, five, { payout: 8.9 }).verdict !== "promising", "random digits are not called promising");
check(testIdea(withDigits(fair), [], { type: "even" }, { payout: 1.92 }).verdict === "loses", "betting every tick shows Deriv's cut");
check(testIdea(withDigits(fair), readRule("last digits 1 2 3 4").conditions, five, { payout: 8.9 }).verdict === "too-few", "a handful of trades gives no verdict");
let lucky = 0;
for (let k = 0; k < 300; k++) {
  const digits = Array.from({ length: 4000 }, () => Math.floor(random() * 10));
  if (testIdea(withDigits(digits), [], { type: "even" }, { payout: 2 }, 300).verdict === "promising") lucky++;
}
check(lucky <= 2, `300 fair, random ideas give almost no false alarms (${lucky})`);

const half = base.times[2000];
const recent = testIdea(base, [], { type: "even" }, { payout: 1.95 }, 1, half);
check(recent.all.trades === base.prices.length - 2002, "a re-check counts only trades after the given time");

console.log(`=== Idea Lab Tests: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;
