// Run: node node_modules/tsx/dist/cli.mjs src/utils/dipWatch.test.ts
import { DIP_MARKETS, scoreDips, WATCH_FROM, watchDips, YEARLY_CHARGE, type DayBar, type DipTrade } from "./dipWatch";
import { createDipWatcher, readDays } from "../dipApi";

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => { ok ? passed++ : (failed++, console.error("FAIL:", what)); };
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const US30 = DIP_MARKETS[0];

const dayAt = (start: string, i: number) => new Date(Date.parse(start) + i * 86400000).toISOString().slice(0, 10);
/** A steady climb of 1 a day, then the given closes. Each open is 0.5 over the close before. */
const climb = (after: number[], start = "2026-01-01", length = 220): DayBar[] => {
  const closes = [...Array.from({ length }, (_, i) => 1000 + i), ...after];
  return closes.map((close, i) => ({ day: dayAt(start, i), open: (closes[i - 1] ?? close) + 0.5, close }));
};

// ── The rule ──
check(watchDips(US30, climb([])).trades.length === 0 && watchDips(US30, climb([])).state === "waiting", "no dip, no trade");

const dipped = climb([1205, 1195]); // both closes are far below the last 1219
const buy = watchDips(US30, dipped.slice(0, 221));
check(buy.state === "buy-next" && !buy.open && buy.trades.length === 0, "a dip at the last close waits for the next open");
const held = watchDips(US30, dipped);
check(held.state === "holding" && held.open?.bought === dipped[221].day && held.open.boughtAt === 1205.5, "it buys at the next open, not at the close that gave the signal");
check(near(held.open!.result, 1195 / 1205.5 - 1 - US30.spread), "an open trade is valued at the latest price, after the spread");

const bounce = climb([1205, 1195, 1230]);
check(watchDips(US30, bounce).state === "sell-next" && watchDips(US30, bounce).open !== undefined, "a bounce at the last close waits for the next open to sell");
const full = climb([1205, 1195, 1230, 1231]);
const done = watchDips(US30, full);
const t = done.trades[0];
check(done.trades.length === 1 && !done.open && t.soldAt === 1230.5 && t.sold === full[223].day, "it sells at the open after the bounce");
check(near(t.result, 1230.5 / 1205.5 - 1 - US30.spread - (2 * YEARLY_CHARGE) / 365), "the result pays the spread and two nights of charges");

const falling = Array.from({ length: 230 }, (_, i): DayBar => ({ day: dayAt("2026-01-01", i), open: 2000 - i, close: 2000 - i }));
check(watchDips(US30, falling).trades.length === 0 && watchDips(US30, falling).state === "falling", "a falling index is never bought");

// ── Days still trading ──
const live = watchDips(US30, dipped.slice(0, 221), 220);
check(live.state === "waiting" && live.trades.length === 0, "a dip during the day is not a signal until the close");
const boughtToday = watchDips(US30, dipped, 221);
check(boughtToday.state === "holding" && boughtToday.open?.boughtAt === 1205.5, "today's open can fill yesterday's signal");
for (let n = 205; n < full.length; n++) {
  const early = watchDips(US30, full.slice(0, n)).trades, late = watchDips(US30, full).trades.slice(0, early.length);
  check(JSON.stringify(early) === JSON.stringify(late), `later prices do not change finished trades (${n} days)`);
}
let refused = false;
try { watchDips(US30, climb([]).slice(0, 150)); } catch { refused = true; }
check(refused, "too little history is refused");

// ── New or old ──
const startFor = (signal: string) => new Date(Date.parse(signal) - 220 * 86400000).toISOString().slice(0, 10);
check(watchDips(US30, climb([1205, 1195], startFor(WATCH_FROM))).open?.isNew === true, "a signal on the first day of the watch is new");
check(watchDips(US30, climb([1205, 1195], startFor("2026-12-30"))).open?.isNew === false, "a signal the day before is not, even when it buys on the first day");

// ── Score ──
const trade = (bought: string, result: number) => ({ market: "US30", signal: bought, bought, boughtAt: 1, result, isNew: true }) as DipTrade;
check(scoreDips([]).trades === 0, "no trades, no score");
const score = scoreDips([trade("2027-01-04", 0.01), trade("2027-02-04", -0.005), trade("2027-03-04", 0.004)]);
check(near(score.average, 0.003) && near(score.won, 2 / 3) && score.low < 0 && score.high > 0.003, "average, wins and range");
const months = ["01", "02", "03", "04"], one = months.map((m, i) => trade(`2027-${m}-04`, i % 2 ? 0.01 : -0.01));
const width = (x: DipTrade[]) => scoreDips(x).high - scoreDips(x).low;
check(near(width(one), width([...one, ...one])), "the same dip seen on two indices is not twice the evidence");

// ── The price feed ──
const at = (iso: string) => Date.parse(iso) / 1000;
const answer = (days: string[], closes: (number | null)[], session: string) => ({ chart: { result: [{
  timestamp: days.map(at), indicators: { quote: [{ open: closes, close: closes }] },
  meta: { gmtoffset: -18000, currentTradingPeriod: { regular: { start: at(`${session}T14:30:00Z`), end: at(`${session}T21:00:00Z`) } } },
}] } });
const week = ["2027-01-04T14:30:00Z", "2027-01-05T14:30:00Z", "2027-01-05T18:00:00Z"];
const midday = readDays(answer(week, [10, 11, 12], "2027-01-05"), at("2027-01-05T18:00:00Z"));
check(midday.bars.length === 2 && midday.bars[1].close === 12 && midday.closed === 1, "a repeated day keeps the newest price and is not finished while trading");
check(readDays(answer(week, [10, 11, 12], "2027-01-05"), at("2027-01-05T21:10:00Z")).closed === 1, "just after the close the day is not finished yet");
check(readDays(answer(week, [10, 11, 12], "2027-01-05"), at("2027-01-05T21:31:00Z")).closed === 2, "half an hour after the close it is");
check(readDays(answer(week, [10, 11, 12], "2027-01-06"), at("2027-01-06T08:00:00Z")).closed === 2, "before the next open yesterday is finished");
check(readDays(answer(week, [10, null, 12], "2027-01-06")).bars.length === 2, "missing prices are skipped, not invented");
let empty = false;
try { readDays({ chart: { result: null } }); } catch { empty = true; }
check(empty, "an empty answer is an error");

const long = climb([1205, 1195, 1230, 1231]);
const good = { ok: true, json: async () => answer(long.map((b) => `${b.day}T14:30:00Z`), long.map((b) => b.close), "2030-01-01") };
let calls = 0;
const flaky = createDipWatcher((async (url: string) => { calls++; if (url.includes("FTSE")) return { ok: false, status: 500 }; return good; }) as any);
const [a, b] = await Promise.all([flaky(), flaky()]);
check(calls === DIP_MARKETS.length && a === b, "two pages asking together download once");
check(a.filter((m) => m.error).length === 1 && a.filter((m) => m.report).length === 5, "one failing index does not stop the others");
await flaky();
check(calls === DIP_MARKETS.length + 1, "fresh prices are reused, only the failed one is asked for again");

console.log(`=== Dip Watch Tests: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;
