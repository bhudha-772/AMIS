// The trade debate: before the autopilot buys, the idea has to win an argument, get past
// three risk votes, and make money when it is replayed on past prices. It can only stop
// a trade, never start one.
//
// A replay may only use prices up to the entry to decide the entry. tradeDebate.test.ts
// checks that.

import { endsTrade } from "./accumulatorZone";
import { MAX_SPREAD_SHARE } from "./metaLabel";
import { takeTrade, type Opinion } from "./quantStrategies";
import { emaValue, wilderRSI } from "./signalMath";
import { calculateBollingerBands, calculateRSI } from "./technicalIndicators";

export type DebateSide = "BUY" | "SELL" | "HIGHER" | "LOWER" | "ACCUMULATOR";

export interface Vote {
  name: "Money" | "Market" | "Cost";
  yes: boolean;
  reason: string;
}

export interface Replay {
  trades: number;
  wins: number;
  /** Win rate at which the bet neither makes nor loses money. */
  breakEven: number;
  /** Average result per 1 put at risk: 0.02 = 2 cents won per dollar. */
  average: number;
  /** The same, for the newest 40% of the trades. */
  recent: number;
  /** What was replayed, in plain words. */
  what: string;
}

export interface Arguments {
  for: string[];
  against: string[];
  /** 0-100: how much of the argument the "for" side won. */
  forShare: number;
  /** Why the judge decided so. Only when an AI judged. */
  judge?: string;
}

export interface Debate {
  symbol: string;
  side: DebateSide;
  at: number;
  approved: boolean;
  reason: string;
  /** The AI did not answer, so nothing was decided about the idea itself. */
  unfinished: boolean;
  /** Missing when the cheaper checks had already stopped the trade. */
  arguments?: Arguments;
  votes: Vote[];
  replay: Replay;
  /** What the quant strategies say, and who is stuck. MT5 only. */
  strategies?: Opinion[];
  stuck?: string;
}

export const MIN_REPLAYS = 30;
export const MIN_FOR_SHARE = 60;
export const VOTES_NEEDED = 2;

const percent = (n: number) => `${(n * 100).toFixed(1)}%`;
const money = (n: number) => `${n < 0 ? "-" : "+"}$${Math.abs(n * 100).toFixed(2)}`;

/** Why the replay or the votes stop this trade, or null when they do not. */
export function stoppedEarly(votes: Vote[], replay: Replay): string | null {
  if (replay.trades < MIN_REPLAYS) {
    return `Only ${replay.trades} similar moments in past prices. At least ${MIN_REPLAYS} are needed.`;
  }
  if (replay.average <= 0) {
    return `Replayed on ${replay.trades} past trades, it lost ${money(replay.average).slice(1)} for every $100 at risk.`;
  }
  const yes = votes.filter((v) => v.yes).length;
  if (yes < VOTES_NEEDED) return `Only ${yes} of ${votes.length} risk votes said yes.`;
  return null;
}

export function decide(
  idea: { symbol: string; side: DebateSide },
  votes: Vote[],
  replay: Replay,
  args?: Arguments,
): Debate {
  let stop = stoppedEarly(votes, replay);
  const unfinished = !stop && !args;
  if (unfinished) stop = "The debate did not finish, so there is no trade.";
  if (!stop && !(args!.forShare >= MIN_FOR_SHARE)) {
    stop = `The case for it won only ${Math.round(args!.forShare)}% of the debate. It needs ${MIN_FOR_SHARE}%.`;
  }
  const yes = votes.filter((v) => v.yes).length;
  return {
    ...idea, at: Date.now(), approved: !stop, unfinished, votes, replay, arguments: args,
    reason: stop ??
      `Won the debate ${Math.round(args!.forShare)}% to ${100 - Math.round(args!.forShare)}%, got ${yes} of ${votes.length} votes, and made ${money(replay.average)} per $100 at risk over ${replay.trades} replays.`,
  };
}

// ── Replays ─────────────────────────────────────────────────────────────────

const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

/** `results`: what each trade made per 1 at risk, in time order. */
function toReplay(results: number[], breakEven: number, what: string): Replay {
  return {
    trades: results.length,
    wins: results.filter((r) => r > 0).length,
    breakEven,
    average: mean(results),
    recent: mean(results.slice(Math.floor(results.length * 0.6))),
    what,
  };
}

export interface ReplayCandle { high: number; low: number; close: number }

const WARM_UP_BARS = 60;
const RSI_CLOSE = 10;

/**
 * Takes the same trade at every past bar that looked like now: same trend, similar RSI.
 * The stop and target keep their size compared with how far price was moving at the time.
 * One trade at a time.
 */
export function replayForex(
  candles: ReplayCandle[],
  side: "BUY" | "SELL",
  now: { slDistance: number; tpDistance: number; spread: number },
): Replay {
  const breakEven = (now.slDistance + now.spread) / (now.slDistance + now.tpDistance);
  const closes = candles.map((c) => c.close);
  const n = candles.length;
  const looks = (i: number) => {
    const seen = closes.slice(i - WARM_UP_BARS + 1, i + 1);
    let range = 0;
    for (let k = i - 13; k <= i; k++) {
      range += Math.max(candles[k].high, closes[k - 1]) - Math.min(candles[k].low, closes[k - 1]);
    }
    return { up: emaValue(seen, 20) >= emaValue(seen, 50), rsi: wilderRSI(seen, 14), atr: range / 14 };
  };
  if (n < WARM_UP_BARS + 1) return toReplay([], breakEven, "not enough price bars");
  const today = looks(n - 1);
  const results: number[] = [];
  let free = 0;
  for (let i = WARM_UP_BARS; i < n - 1; i++) {
    if (i < free) continue;
    const then = looks(i);
    if (then.up !== today.up || Math.abs(then.rsi - today.rsi) > RSI_CLOSE || !(then.atr > 0) || !(today.atr > 0)) continue;
    const scale = then.atr / today.atr;
    const trade = takeTrade(candles, i, side, now.slDistance * scale, now.tpDistance * scale, now.spread * scale);
    if (!trade) break; // still open at the end of the data: its result is not known yet
    results.push(trade.result);
    free = i + trade.bars;
  }
  return toReplay(results, breakEven, `past bars with the same trend (${today.up ? "up" : "down"}) and RSI near ${Math.round(today.rsi)}`);
}

/** The Higher/Lower signal exactly as server.ts works it out: RSI or Bollinger stretched, so expect a bounce. */
export function bounceSignal(prices: number[]): "HIGHER" | "LOWER" | "NEUTRAL" {
  const rsi = calculateRSI(prices, 14);
  const bands = calculateBollingerBands(prices, 14, 1.8);
  const last = prices[prices.length - 1];
  if (rsi <= 30 || last <= bands.lower) return "HIGHER";
  if (rsi >= 70 || last >= bands.upper) return "LOWER";
  return "NEUTRAL";
}

const SIGNAL_TICKS = 50; // what the page sends to its signal engine

/**
 * Buys at every past tick where the page's signal said the same. `offset` is the barrier
 * distance (always positive), `payout` what Deriv returns per 1 staked on a win.
 * `anyTime` is the same bet on every tick: what it costs when there is no signal at all.
 */
export function replayHigherLower(
  prices: number[],
  side: "HIGHER" | "LOWER",
  terms: { offset: number; payout: number; ticks: number },
): { replay: Replay; anyTime: number } {
  const signalled: number[] = [];
  const all: number[] = [];
  let free = 0;
  for (let i = SIGNAL_TICKS; i + terms.ticks < prices.length; i++) {
    const end = prices[i + terms.ticks];
    const won = side === "HIGHER" ? end > prices[i] - terms.offset : end < prices[i] + terms.offset;
    const result = won ? terms.payout - 1 : -1;
    all.push(result);
    if (i >= free && bounceSignal(prices.slice(i - SIGNAL_TICKS + 1, i + 1)) === side) {
      signalled.push(result);
      free = i + terms.ticks;
    }
  }
  return {
    replay: toReplay(signalled, 1 / terms.payout, `past ticks with the same ${side === "HIGHER" ? "bounce up" : "drop back"} signal, ${terms.ticks} ticks each`),
    anyTime: mean(all),
  };
}

const CALM_TICKS = 20;

/** Biggest of the last 20 moves, where 1 is the edge of the range. */
export function calmness(prices: number[], end: number, offset: number): number {
  let biggest = 0;
  for (let k = end - CALM_TICKS + 2; k <= end; k++) biggest = Math.max(biggest, Math.abs(prices[k] / prices[k - 1] - 1));
  return biggest / offset;
}

/** Holds for `hold` ticks from every past tick that was as calm as the page demands. */
export function replayAccumulator(
  prices: number[],
  terms: { offset: number; growth: number; hold: number; calmLimit: number },
): { replay: Replay; anyTime: number } {
  const pays = (1 + terms.growth) ** terms.hold - 1;
  const run = (wanted: (i: number) => boolean) => {
    const results: number[] = [];
    let i = CALM_TICKS;
    while (i + terms.hold < prices.length) {
      if (!wanted(i)) { i++; continue; }
      let end = i, alive = true;
      while (alive && end < i + terms.hold) {
        end++;
        alive = !endsTrade(prices[end - 1], prices[end], terms.offset);
      }
      results.push(alive ? pays : -1);
      i = end;
    }
    return results;
  };
  return {
    replay: toReplay(run((i) => calmness(prices, i, terms.offset) < terms.calmLimit), 1 / (1 + pays), `past calm moments, held ${terms.hold} ${terms.hold === 1 ? "tick" : "ticks"}`),
    anyTime: mean(run(() => true)),
  };
}

// ── The argument from numbers (Deriv pages) ─────────────────────────────────

/** `leans` true = for the trade, false = against. Heavier points count more. */
export interface Point { leans: boolean; weight: number; text: string }

export function argue(points: Point[]): Arguments {
  const total = points.reduce((sum, p) => sum + p.weight, 0);
  const inFavour = points.filter((p) => p.leans).reduce((sum, p) => sum + p.weight, 0);
  const texts = (leans: boolean) => points.filter((p) => p.leans === leans).sort((a, b) => b.weight - a.weight).map((p) => p.text);
  return { for: texts(true), against: texts(false), forShare: total ? (inFavour / total) * 100 : 0 };
}

export function replayPoints(replay: Replay): Point[] {
  const won = replay.trades ? replay.wins / replay.trades : 0;
  return [
    { leans: replay.average > 0, weight: 3, text: `It won ${percent(won)} of ${replay.trades} replays and needs ${percent(replay.breakEven)} to break even.` },
    { leans: replay.recent > 0, weight: 2, text: `The newest 40% of those replays made ${money(replay.recent)} per $100.` },
  ];
}

/** Your own finished trades of this kind. Too few of them say nothing. */
export function ownResults(profits: number[], stakes: number[]): Point[] {
  if (profits.length < 10) return [];
  const average = profits.reduce((a, b) => a + b, 0) / Math.max(0.01, stakes.reduce((a, b) => a + b, 0));
  return [{ leans: average > 0, weight: 1, text: `Your last ${profits.length} trades like this made ${money(average)} per $100.` }];
}

/** How big the last 20 live moves are compared with this market's usual ones, where 1 is normal. */
export function recentSpeed(past: number[], live: number[]): number {
  const moves = (prices: number[]) => prices.slice(1).map((p, i) => Math.abs(p / prices[i] - 1));
  const usual = mean(moves(past));
  return usual > 0 && live.length > 1 ? mean(moves(live.slice(-21))) / usual : 1;
}

export const MAX_STAKE_SHARE = 0.05;
export const MAX_HOUSE_COST = 0.03;

export function derivVotes(facts: { stake: number; balance: number; speed: number; anyTime: number }): Vote[] {
  const share = facts.balance > 0 ? facts.stake / facts.balance : 1;
  return [
    {
      name: "Money", yes: share <= MAX_STAKE_SHARE,
      reason: `The next stake is ${percent(share)} of your balance (limit ${percent(MAX_STAKE_SHARE)}).`,
    },
    {
      name: "Market", yes: facts.speed >= 0.5 && facts.speed <= 1.6,
      reason: `Price is moving at ${facts.speed.toFixed(1)}x its normal speed (0.5x to 1.6x is fine).`,
    },
    {
      name: "Cost", yes: facts.anyTime >= -MAX_HOUSE_COST,
      reason: `With no signal at all, this bet made ${money(facts.anyTime)} per $100 (limit ${money(-MAX_HOUSE_COST)}).`,
    },
  ];
}

export function forexVotes(facts: {
  riskPercent: number; openTrades: number; counterTrend: boolean; intoRaid: boolean; h1h4Agree: boolean | null;
  slPips: number; tpPips: number; spreadPips: number;
}): Vote[] {
  const problems = [
    facts.counterTrend && "it goes against the trend",
    facts.intoRaid && "it trades into a fresh price spike",
    facts.h1h4Agree === false && "the 1-hour and 4-hour charts disagree with it",
  ].filter(Boolean);
  const spreadShare = facts.slPips > 0 ? facts.spreadPips / facts.slPips : 1;
  const reward = facts.slPips > 0 ? facts.tpPips / facts.slPips : 0;
  return [
    {
      name: "Money", yes: facts.riskPercent <= 2 && facts.openTrades < 3,
      reason: `It risks ${facts.riskPercent}% of the account (limit 2%) with ${facts.openTrades} trades already open (limit 2).`,
    },
    {
      name: "Market", yes: problems.length === 0,
      reason: problems.length ? `No, because ${problems.join(" and ")}.` : "The trend and the bigger charts do not object.",
    },
    {
      name: "Cost", yes: spreadShare <= MAX_SPREAD_SHARE && reward >= 1.5,
      reason: `The spread is ${percent(spreadShare)} of the stop (limit ${MAX_SPREAD_SHARE * 100}%) and the target is ${reward.toFixed(1)}x the stop (at least 1.5x).`,
    },
  ];
}
