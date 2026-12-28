// Classic quant strategies for the MT5 debate. Each one says buy, sell or nothing at a bar,
// using only bars up to that one, and is then judged by its own past trades on this market.
// They are arguments in the debate, never a reason to trade by themselves: see STRATEGIES_TESTED.

import { resolveFirstTouch, rMultipleNet } from "./metaLabel";

export interface Bar { open: number; high: number; low: number; close: number; volume: number; time: number }
export type Call = -1 | 0 | 1; // sell, nothing, buy

// Measured on 1.26 million real 5-minute, 15-minute and 1-hour bars. Shown on the card and told to the
// AI judge, so that neither takes these for proven signals. Measure again before changing the words.
export const STRATEGIES_TESTED =
  "Tested on real prices of 16 markets, January to October 2026: every one of these strategies lost money overall after the spread, and trades they agreed with did no better than the rest.";
export const STUCK_TESTED =
  "But on real prices, betting that stuck traders would be forced out did worse than betting against it.";

/** Bars every strategy may look back on. */
export const LOOKBACK = 200;
const LONGEST_TRADE_BARS = 100;

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1);
const spread = (x: number[]) => { const m = mean(x); return Math.sqrt(mean(x.map((v) => (v - m) ** 2))); };

/** Slope, middle and fit (0-1) of y against 0, 1, 2... or against x. */
function fitLine(y: number[], x: number[] = y.map((_, i) => i)) {
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < y.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { slope, base: my - slope * mx, fit: sxx > 0 && syy > 0 ? sxy ** 2 / (sxx * syy) : 0 };
}

export function averageRange(bars: Bar[], i: number, length = 14): number {
  let sum = 0;
  for (let k = i - length + 1; k <= i; k++) sum += Math.max(bars[k].high, bars[k - 1].close) - Math.min(bars[k].low, bars[k - 1].close);
  return sum / length;
}

/** What a trade makes per 1 at risk, or null when it is still open at the end of the data. */
export function takeTrade(
  bars: { high: number; low: number; close: number }[], i: number, side: "BUY" | "SELL",
  slDistance: number, tpDistance: number, spreadPrice: number,
): { result: number; bars: number } | null {
  const entry = bars[i].close, direction = side === "BUY" ? 1 : -1;
  const sl = entry - direction * slDistance, tp = entry + direction * tpDistance;
  const ahead = bars.slice(i + 1, i + 1 + LONGEST_TRADE_BARS).map((b, k) => ({ high: b.high, low: b.low, close: b.close, time: k + 1 }));
  const touch = resolveFirstTouch(side, sl, tp, ahead, 0, LONGEST_TRADE_BARS);
  if (touch.outcome === "TIMEOUT" && ahead.length < LONGEST_TRADE_BARS) return null;
  const exit = ahead[Math.max(0, touch.barsUsed - 1)].close;
  return { result: rMultipleNet(touch.outcome, side, entry, sl, tp, exit, spreadPrice), bars: touch.barsUsed };
}

// ── Who is stuck ────────────────────────────────────────────────────────────

export interface Stuck {
  side: "buyers" | "sellers";
  /** Share of the recent volume that is losing money at this price. */
  share: number;
  /** Where most of them got in. */
  entered: number;
  /** Where they are likely to have to get out: past the recent low or high. */
  exit: number;
  /** Price is already there, so their exits push it further. */
  leaving: boolean;
}

const STUCK_BARS = 96;
const STUCK_EXIT_BARS = 20;
export const STUCK_SHARE = 0.7;

/**
 * Buyers are stuck when most of the recent volume changed hands well above today's price.
 * They have to sell when price falls through the recent low. Mirrored for sellers.
 */
export function whoIsStuck(bars: Bar[], i: number): Stuck | null {
  const price = bars[i].close, gap = 1.5 * averageRange(bars, i);
  let total = 0, above = 0, below = 0, aboveAt = 0, belowAt = 0;
  for (let k = i - STUCK_BARS + 1; k <= i; k++) {
    const at = (bars[k].high + bars[k].low + bars[k].close) / 3, volume = bars[k].volume || 1;
    total += volume;
    if (at > price + gap) { above += volume; aboveAt += volume * at; }
    if (at < price - gap) { below += volume; belowAt += volume * at; }
  }
  const before = bars.slice(i - STUCK_EXIT_BARS, i);
  if (above / total >= STUCK_SHARE) {
    const exit = Math.min(...before.map((b) => b.low));
    return { side: "buyers", share: above / total, entered: aboveAt / above, exit, leaving: price < exit };
  }
  if (below / total >= STUCK_SHARE) {
    const exit = Math.max(...before.map((b) => b.high));
    return { side: "sellers", share: below / total, entered: belowAt / below, exit, leaving: price > exit };
  }
  return null;
}

export function describeStuck(stuck: Stuck | null, digits: number): string {
  if (!stuck) return "No large group of traders looks stuck.";
  const share = Math.round(stuck.share * 100);
  const story = stuck.side === "buyers"
    ? `Buyers look stuck: ${share}% of recent volume traded well above this price, around ${stuck.entered.toFixed(digits)}. ` +
      (stuck.leaving ? `Price is below ${stuck.exit.toFixed(digits)}, where they have to sell, which pushes it down.` : `They may have to sell if price falls below ${stuck.exit.toFixed(digits)}.`)
    : `Sellers look stuck: ${share}% of recent volume traded well below this price, around ${stuck.entered.toFixed(digits)}. ` +
      (stuck.leaving ? `Price is above ${stuck.exit.toFixed(digits)}, where they have to buy back, which pushes it up.` : `They may have to buy back if price rises above ${stuck.exit.toFixed(digits)}.`);
  return `${story} ${STUCK_TESTED}`;
}

// ── The strategies ──────────────────────────────────────────────────────────

interface Market { bars: Bar[]; closes: number[]; returns: number[]; hours: number[]; partner?: number[] }
export interface Strategy { name: string; idea: string; needsPartner?: boolean; call: (m: Market, i: number) => Call }

const sign = (x: number): Call => (x > 0 ? 1 : x < 0 ? -1 : 0);

const FEATURES = 6;
function features({ closes, returns }: Market, i: number): number[] {
  const size = spread(returns.slice(i - 49, i + 1)) || 1e-12;
  const over = (n: number) => Math.log(closes[i] / closes[i - n]) / (size * Math.sqrt(n));
  const recent = closes.slice(i - 19, i + 1);
  return [1, over(1), over(5), over(20), over(50), (closes[i] - mean(recent)) / (spread(recent) || 1e-12)];
}

export const STRATEGIES: Strategy[] = [
  { name: "Momentum", idea: "Go with a strong move over the last 48 bars.",
    call: ({ closes, returns }, i) => {
      const move = Math.log(closes[i] / closes[i - 48]) / ((spread(returns.slice(i - 99, i + 1)) || 1e-12) * Math.sqrt(48));
      return Math.abs(move) > 1 ? sign(move) : 0;
    } },
  { name: "Mean reversion", idea: "Bet on a return to the average when price is stretched and usually snaps back fast.",
    call: ({ closes }, i) => {
      const recent = closes.slice(i - 19, i + 1);
      const stretch = (closes[i] - mean(recent)) / (spread(recent) || 1e-12);
      if (Math.abs(stretch) < 2) return 0;
      const past = closes.slice(i - 99, i + 1);
      const pull = fitLine(past.slice(1).map((c, k) => c - past[k]), past.slice(0, -1)).slope; // speed of the pull back
      return pull < 0 && Math.log(2) / -pull < 20 ? sign(-stretch) : 0;
    } },
  { name: "Breakout", idea: "Go with a close beyond the highest or lowest price of 55 bars.",
    call: ({ bars, closes }, i) => {
      let high = -Infinity, low = Infinity;
      for (let k = i - 55; k < i; k++) { high = Math.max(high, bars[k].high); low = Math.min(low, bars[k].low); }
      return closes[i] > high ? 1 : closes[i] < low ? -1 : 0;
    } },
  { name: "Volatility squeeze", idea: "After a quiet spell, go with the first close outside the 20-bar range.",
    call: ({ bars, closes, returns }, i) => {
      if (spread(returns.slice(i - 20, i)) > 0.7 * spread(returns.slice(i - 120, i))) return 0;
      let high = -Infinity, low = Infinity;
      for (let k = i - 20; k < i; k++) { high = Math.max(high, bars[k].high); low = Math.min(low, bars[k].low); }
      return closes[i] > high ? 1 : closes[i] < low ? -1 : 0;
    } },
  { name: "Trend or snap-back test", idea: "Measure if moves here tend to continue or reverse, and follow that.",
    call: ({ closes, returns }, i) => {
      const five: number[] = [];
      for (let k = i - 194; k <= i; k++) five.push(Math.log(closes[k] / closes[k - 5]));
      const ratio = spread(five) ** 2 / (5 * spread(returns.slice(i - 199, i + 1)) ** 2 || 1e-12);
      const last = Math.log(closes[i] / closes[i - 5]);
      if (Math.abs(last) < spread(five)) return 0;
      return ratio > 1.15 ? sign(last) : ratio < 0.85 ? sign(-last) : 0;
    } },
  { name: "Straight-line trend", idea: "Go with a trend when 60 bars sit close to one straight line.",
    call: ({ closes }, i) => { const line = fitLine(closes.slice(i - 59, i + 1)); return line.fit > 0.8 ? sign(line.slope) : 0; } },
  { name: "Time of day", idea: "Go with what this hour usually did on past days.",
    call: ({ bars, returns, hours }, i) => {
      const hour = new Date((bars[i].time + (bars[i].time - bars[i - 1].time)) * 1000).getUTCHours(); // the next bar's hour
      const same: number[] = [];
      for (let k = Math.max(1, i - 1500); k <= i; k++) if (hours[k] === hour) same.push(returns[k]);
      if (same.length < 40) return 0;
      const strength = mean(same) / ((spread(same) || 1e-12) / Math.sqrt(same.length));
      return Math.abs(strength) > 2 ? sign(strength) : 0;
    } },
  { name: "Pairs", idea: "When two linked markets drift apart, bet that this one comes back.", needsPartner: true,
    call: ({ closes, partner }, i) => {
      if (!partner) return 0;
      const mine = closes.slice(i - 199, i + 1).map((v) => Math.log(v)), other = partner.slice(i - 199, i + 1).map((v) => Math.log(v));
      if (!other.every(Number.isFinite)) return 0;
      const line = fitLine(mine, other);
      if (line.fit < 0.5) return 0;
      const gaps = mine.map((v, k) => v - line.base - line.slope * other[k]);
      const stretch = gaps[gaps.length - 1] / (spread(gaps) || 1e-12);
      return Math.abs(stretch) > 2 ? sign(-stretch) : 0;
    } },
  { name: "Stuck traders", idea: "Go against traders who are losing, once price reaches where they must get out.",
    call: ({ bars }, i) => { const stuck = whoIsStuck(bars, i); return !stuck?.leaving ? 0 : stuck.side === "buyers" ? -1 : 1; } },
];

const MODEL_NAME = "Learning model";
const MODEL_AHEAD = 10;
const MODEL_TRAIN = 500;
const MODEL_STEP = 100;

/** Learns the next 10 bars from six price features. Retrained as it goes, on past bars only. */
function modelCalls(m: Market): Call[] {
  const calls: Call[] = new Array(m.closes.length).fill(0);
  const rows = m.closes.map((_, i) => (i >= LOOKBACK ? features(m, i) : null));
  for (let start = LOOKBACK + MODEL_TRAIN + MODEL_AHEAD; start < m.closes.length; start += MODEL_STEP) {
    // Ridge regression. The newest answer it may learn from is already known at `start`.
    const a = Array.from({ length: FEATURES }, (_, r) => Array.from({ length: FEATURES + 1 }, (_, c) => (r === c ? 50 : 0)));
    const answers: number[] = [];
    for (let i = start - MODEL_AHEAD - MODEL_TRAIN; i < start - MODEL_AHEAD; i++) {
      const x = rows[i]!, y = Math.log(m.closes[i + MODEL_AHEAD] / m.closes[i]);
      answers.push(y);
      for (let r = 0; r < FEATURES; r++) { for (let c = 0; c < FEATURES; c++) a[r][c] += x[r] * x[c]; a[r][FEATURES] += x[r] * y; }
    }
    for (let p = 0; p < FEATURES; p++) for (let r = 0; r < FEATURES; r++) if (r !== p) {
      const f = a[r][p] / a[p][p];
      for (let c = p; c <= FEATURES; c++) a[r][c] -= f * a[p][c];
    }
    const enough = 0.15 * spread(answers);
    for (let i = start; i < Math.min(start + MODEL_STEP, m.closes.length); i++) {
      const guess = rows[i]!.reduce((sum, v, r) => sum + (v * a[r][FEATURES]) / a[r][r], 0);
      calls[i] = Math.abs(guess) > enough ? sign(guess) : 0;
    }
  }
  return calls;
}

export const STRATEGY_NAMES = [...STRATEGIES.map((s) => s.name), MODEL_NAME];

/** Every strategy's call at every bar. */
export function allCalls(bars: Bar[], partner?: number[]): { name: string; idea: string; calls: Call[] }[] {
  const closes = bars.map((b) => b.close);
  const market: Market = {
    bars, closes, partner, hours: bars.map((b) => new Date(b.time * 1000).getUTCHours()),
    returns: closes.map((c, i) => (i ? Math.log(c / closes[i - 1]) : 0)),
  };
  return [
    ...STRATEGIES.filter((s) => !s.needsPartner || partner).map((s) => ({
      name: s.name, idea: s.idea, calls: closes.map((_, i): Call => (i < LOOKBACK ? 0 : s.call(market, i))),
    })),
    { name: MODEL_NAME, idea: "Learn from past bars which patterns came before rises and falls.", calls: modelCalls(market) },
  ];
}

/** Results per 1 at risk of following the calls, one trade at a time. */
export function followCalls(
  bars: Bar[], calls: Call[], size: { stop: number; target: number }, spreadPrice: number,
): { i: number; result: number }[] {
  const trades: { i: number; result: number }[] = [];
  let free = 0;
  for (let i = LOOKBACK; i < bars.length - 1; i++) {
    if (i < free || !calls[i]) continue;
    const range = averageRange(bars, i);
    if (!(range > 0)) continue;
    const trade = takeTrade(bars, i, calls[i] > 0 ? "BUY" : "SELL", size.stop * range, size.target * range, spreadPrice);
    if (!trade) break;
    trades.push({ i, result: trade.result });
    free = i + trade.bars;
  }
  return trades;
}

export interface Opinion {
  name: string;
  idea: string;
  says: "agrees" | "disagrees" | "nothing";
  trades: number;
  /** Average past result per 1 at risk on this market. */
  average: number;
}

export const MIN_STRATEGY_TRADES = 30;

/** What each strategy says about this trade now, and how it has done here. */
export function askStrategies(
  bars: Bar[], side: "BUY" | "SELL", size: { stop: number; target: number }, spreadPrice: number, partner?: number[],
): Opinion[] {
  if (bars.length <= LOOKBACK) return [];
  const wanted = side === "BUY" ? 1 : -1;
  return allCalls(bars, partner).map(({ name, idea, calls }) => {
    const now = calls[calls.length - 1];
    const results = followCalls(bars, calls, size, spreadPrice).map((t) => t.result);
    return {
      name, idea, says: !now ? "nothing" : now === wanted ? "agrees" : "disagrees",
      trades: results.length, average: mean(results),
    };
  });
}

/** One line per strategy that has something to say, with its past trades on this market. */
export function describeOpinion(o: Opinion): string {
  const record = o.trades < MIN_STRATEGY_TRADES
    ? `only ${o.trades} past trades here, too few to judge`
    : `${o.trades} past trades here made ${o.average >= 0 ? "+" : ""}${o.average.toFixed(2)} per 1 at risk`;
  return `${o.name} ${o.says} (${record})`;
}

/** A second market's last known close at each of these bars; NaN before its first one. */
export function alignPartner(bars: Bar[], partner: Bar[]): number[] {
  let k = -1;
  return bars.map((b) => {
    while (k + 1 < partner.length && partner[k + 1].time <= b.time) k++;
    return k < 0 ? NaN : partner[k].close;
  });
}

const PARTNERS: Record<string, string> = {
  EURUSD: "GBPUSD", GBPUSD: "EURUSD", AUDUSD: "NZDUSD", NZDUSD: "AUDUSD", USDCHF: "EURUSD", USDCAD: "AUDUSD",
  EURJPY: "GBPJPY", GBPJPY: "EURJPY", XAUUSD: "XAGUSD", XAGUSD: "XAUUSD", BTCUSD: "ETHUSD",
};
/** The linked market for the pairs strategy, with the broker's own ending ("m" at Exness). */
export function partnerOf(symbol: string): string | null {
  const plain = Object.keys(PARTNERS).find((p) => symbol.toUpperCase().startsWith(p));
  return plain ? PARTNERS[plain] + symbol.slice(plain.length) : null;
}
