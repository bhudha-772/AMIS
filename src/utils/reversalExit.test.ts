import { AMIS_MAGIC, CLOSE_RETRY_MS, MAX_SCAN_AGE_MS, ReversalExitWatcher, type ExitPosition } from "./reversalExit";

console.log("=== Running Reversal Early Exit Tests ===");
let passed = 0;
let failed = 0;

function assert(condition: boolean, name: string) {
  if (condition) passed++;
  else {
    failed++;
    console.error(`[FAIL] ${name}`);
  }
}

const T0 = 1_000_000;
const trade = (over: Partial<ExitPosition> = {}): ExitPosition =>
  ({ ticket: 1, symbol: "EURUSDm", type: "BUY", profit: 2, magic: AMIS_MAGIC, ...over });
const scan = (M15: string, scannedAt = T0) => ({ scannedAt, rows: [{ symbol: "EURUSDm", timeframes: { M15 } }] });

/** Feeds one scan after another to a new watcher; returns how many closes each asked for. */
function run(position: ExitPosition, trends: string[]): number[] {
  const watcher = new ReversalExitWatcher();
  return trends.map((trend) => watcher.takeExits([position], scan(trend), T0).length);
}
const same = (a: number[], b: number[]) => JSON.stringify(a) === JSON.stringify(b);

assert(same(run(trade(), ["BULLISH", "BEARISH"]), [0, 1]), "Buy is closed when the trend turns down");
assert(same(run(trade({ type: "SELL" }), ["BEARISH", "BULLISH"]), [0, 1]), "Sell is closed when the trend turns up");
assert(same(run(trade(), ["NEUTRAL", "BEARISH"]), [0, 1]), "Neutral to against counts as a turn");
assert(same(run(trade(), ["BULLISH", "NEUTRAL", "BULLISH"]), [0, 0, 0]), "Neutral alone does not close");
assert(same(run(trade(), ["BEARISH", "BEARISH"]), [0, 0]), "Opened against the trend: nothing has reversed");
assert(same(run(trade(), ["BEARISH", "NEUTRAL", "BEARISH"]), [0, 0, 1]), "It turned away and came back");
assert(same(run(trade(), ["BULLISH", "BEARISH", "BEARISH"]), [0, 1, 0]), "Asked to close only once");

assert(same(run(trade({ profit: 0.1 }), ["BULLISH", "BEARISH"]), [0, 0]), "0.10 profit is not enough");
assert(same(run(trade({ profit: -5 }), ["BULLISH", "BEARISH"]), [0, 0]), "A losing trade is left to its stop loss");
assert(same(run(trade({ profit: NaN }), ["BULLISH", "BEARISH"]), [0, 0]), "Unreadable profit does not close");
assert(same(run(trade({ magic: 0 }), ["BULLISH", "BEARISH"]), [0, 0]), "Trade opened by hand in MT5 is left alone");
assert(same(run(trade({ magic: undefined }), ["BULLISH", "BEARISH"]), [0, 0]), "Unknown owner is left alone");
assert(same(run(trade({ symbol: "XAUUSDm" }), ["BULLISH", "BEARISH"]), [0, 0]), "Market missing from the scan");
assert(same(run(trade(), ["", "SCAN"]), [0, 0]), "Unreadable trend is ignored");

{
  const watcher = new ReversalExitWatcher();
  watcher.takeExits([trade()], scan("BULLISH"), T0);
  const late = T0 + MAX_SCAN_AGE_MS + 1;
  assert(watcher.takeExits([trade()], scan("BEARISH"), late).length === 0, "Outdated scan does not close");
  assert(watcher.takeExits([trade({ profit: 0.05 })], scan("BEARISH", late), late).length === 0, "Turned, no profit yet");
  assert(watcher.takeExits([trade()], scan("BEARISH", late), late).length === 1, "Closed once profit appears");
}
{
  const watcher = new ReversalExitWatcher();
  const take = (now: number) => watcher.takeExits([trade()], scan("BEARISH", now), now).length;
  watcher.takeExits([trade()], scan("BULLISH"), T0);
  assert(take(T0) === 1, "First attempt");
  watcher.closeFailed(1, T0);
  assert(take(T0 + CLOSE_RETRY_MS - 1) === 0, "No retry on every poll after a failure");
  assert(take(T0 + CLOSE_RETRY_MS) === 1, "Retried after the delay");
}
{
  const watcher = new ReversalExitWatcher();
  const both = [trade(), trade({ ticket: 2, magic: 0 })];
  watcher.takeExits(both, scan("BULLISH"), T0);
  const exits = watcher.takeExits(both, scan("BEARISH"), T0);
  assert(exits.length === 1 && exits[0].ticket === 1, "Only the AMIS trade is picked from a mixed list");
}

console.log(`=== Reversal Early Exit Tests: ${passed} passed, ${failed} failed ===`);
process.exit(failed ? 1 : 0);
