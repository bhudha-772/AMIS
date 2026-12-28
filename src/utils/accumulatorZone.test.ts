// Run: node node_modules/tsx/dist/cli.mjs src/utils/accumulatorZone.test.ts
import { appendTick, endsTrade, fromHistory, rangeAfter, readBarrierOffsets } from "./accumulatorZone";

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => { ok ? passed++ : (failed++, console.error("FAIL:", what)); };

// A real answer from Deriv for Volatility 100, 27 Dec 2026 (1% growth).
const offsets = readBarrierOffsets({ available: [{ contract_type: "CALL" }, {
  contract_type: "ACCU", growth_rate_range: [0.01, 0.05], growth_rate_barrier_offsets: [0.000606993494, 0.000472118296] }] });
check(offsets["0.01"] === 0.000606993494 && offsets["0.05"] === 0.000472118296, "offsets are read by growth rate");
check(Object.keys(readBarrierOffsets(undefined)).length === 0, "no answer gives no offsets");
const { upper, lower } = rangeAfter(344.22, offsets["0.01"]);
check(upper.toFixed(3) === "344.429" && lower.toFixed(3) === "344.011", "range matches Deriv's own quote");
check(!endsTrade(344.22, 344.42, offsets["0.01"]), "a move inside the range survives");
check(endsTrade(344.22, 344.43, offsets["0.01"]) && endsTrade(344.22, 344.01, offsets["0.01"]), "a move past either side ends the trade");

let ticks = fromHistory([1, 2, 2, 3], [10, 11, 12, 13], 100);
check(ticks.length === 3 && ticks[1].value === 11, "a repeated time in the history is dropped");
check(appendTick(ticks, { time: 3, value: 99 }, 100) === ticks, "a repeated tick changes nothing");
check(appendTick(ticks, { time: 4, value: 13 }, 100).length === 4, "an unchanged price is still a tick");
ticks = appendTick(ticks, { time: 5, value: 14 }, 3);
check(ticks.length === 3 && ticks[0].time === 2, "old ticks fall off the front");

console.log(`=== Accumulator Zone Tests: ${passed} passed, ${failed} failed ===`);
if (failed) process.exitCode = 1;
