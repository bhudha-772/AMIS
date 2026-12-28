// Tests a trading idea on past Deriv ticks: reads a rule written in plain words, finds
// every tick where it was true, and works out what the bet would have paid.
//
// A rule at tick i may only use ticks up to and including i; the bet is decided by the
// ticks after it. ideaLab.test.ts checks that for every kind of rule.

import { endsTrade } from "./accumulatorZone";

export interface TickData {
  times: number[]; // epoch seconds
  prices: number[];
  decimals: number;
}

export type Bet =
  | { type: "differs" | "matches" | "over" | "under"; digit: number }
  | { type: "even" | "odd" }
  | { type: "accumulator"; growth: number; hold: number };

/** What Deriv charges: total payout per 1 staked for digits, range size for accumulators. */
export interface Terms {
  payout?: number;
  offset?: number;
}

// ── Reading the rule ────────────────────────────────────────────────────────

interface Series {
  n: number;
  digits: number[];
  prices: number[];
  times: number[];
  /** Size of the move into each tick, where 1 is this market's normal size. */
  moves: number[];
  offset?: number;
}

export interface Condition {
  /** How AMIS understood it, shown back to the user. */
  text: string;
  accumulatorOnly?: boolean;
  holds: (s: Series, i: number) => boolean;
}

type Rule = [RegExp, (m: RegExpMatchArray) => Condition | null];

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const MAX_LOOKBACK = 1000;

const lastAll = (count: number, test: (s: Series, i: number) => boolean) => (s: Series, i: number) => {
  if (i < count) return false;
  for (let k = i - count + 1; k <= i; k++) if (!test(s, k)) return false;
  return true;
};
const countDigit = (s: Series, i: number, digit: number, window: number) => {
  let hits = 0;
  for (let k = i - window + 1; k <= i; k++) if (s.digits[k] === digit) hits++;
  return hits;
};
const allowed = (count: number) => count >= 1 && count <= MAX_LOOKBACK;

const KINDS: Record<string, [string, (s: Series, i: number) => boolean]> = {
  even: ["even digits", (s, i) => s.digits[i] % 2 === 0],
  odd: ["odd digits", (s, i) => s.digits[i] % 2 === 1],
  high: ["high digits (5-9)", (s, i) => s.digits[i] >= 5],
  low: ["low digits (0-4)", (s, i) => s.digits[i] <= 4],
  rise: ["rises", (s, i) => s.prices[i] > s.prices[i - 1]],
  fall: ["falls", (s, i) => s.prices[i] < s.prices[i - 1]],
};

const SIZE = "(under|below|less than|over|above|more than) (\\d+(?:\\.\\d+)?) ?(?:x|times)?(?: the)?(?: normal)?(?: size)?";
const isUnder = (word: string) => /under|below|less/.test(word);

const RULES: Rule[] = [
  [/^(?:the )?last digit (?:is |was |= ?)?(\d)$/, (m) => {
    const digit = Number(m[1]);
    return { text: `the last digit is ${digit}`, holds: (s, i) => s.digits[i] === digit };
  }],
  [/^(?:the )?last (?:\d+ )?digits (?:are |were |= ?)?(\d(?:[ -]?\d){1,5})$/, (m) => {
    const wanted = m[1].replace(/\D/g, "").split("").map(Number);
    return {
      text: `the last ${wanted.length} digits are ${wanted.join(", ")} (oldest first)`,
      holds: (s, i) => i >= wanted.length && wanted.every((d, k) => s.digits[i - wanted.length + 1 + k] === d),
    };
  }],
  [/^(\d+)(?: or more|\+)? (even|odd|high|low|rise|fall)s?(?: digits?)? in a row$/, (m) => {
    const count = Number(m[1]);
    const [name, test] = KINDS[m[2]];
    return allowed(count) ? { text: `at least ${count} ${name} in a row`, holds: lastAll(count, test) } : null;
  }],
  [/^(?:the )?same digit (\d+) times(?: in a row)?$/, (m) => {
    const count = Number(m[1]);
    return count >= 2 && count <= 10
      ? { text: `the same digit ${count} times in a row`, holds: lastAll(count - 1, (s, i) => s.digits[i] === s.digits[i - 1]) }
      : null;
  }],
  [/^digit (\d) (?:is |was )?(?:not seen|missing|absent)(?: for| in)?(?: the)?(?: last)? (\d+)(?: ticks)?$/, (m) => {
    const digit = Number(m[1]), window = Number(m[2]);
    return allowed(window)
      ? { text: `digit ${digit} has not come in the last ${window} ticks`, holds: lastAll(window, (s, i) => s.digits[i] !== digit) }
      : null;
  }],
  [/^digit (\d) (?:came |comes |seen )?(at least|at most) (\d+) times in(?: the)? last (\d+)(?: ticks)?$/, (m) => {
    const digit = Number(m[1]), least = m[2] === "at least", times = Number(m[3]), window = Number(m[4]);
    return allowed(window)
      ? {
          text: `digit ${digit} came ${m[2]} ${times} times in the last ${window} ticks`,
          holds: (s, i) => i >= window && (least ? countDigit(s, i, digit, window) >= times : countDigit(s, i, digit, window) <= times),
        }
      : null;
  }],
  [/^digit (\d) (?:is |was )?(?:the )?(hottest|coldest)(?: digit)? in(?: the)? last (\d+)(?: ticks)?$/, (m) => {
    const digit = Number(m[1]), hot = m[2] === "hottest", window = Number(m[3]);
    return allowed(window)
      ? {
          text: `digit ${digit} is the ${m[2]} of the last ${window} ticks`,
          holds: (s, i) => {
            if (i < window) return false;
            const mine = countDigit(s, i, digit, window);
            for (let d = 0; d < 10; d++) {
              const other = d === digit ? mine : countDigit(s, i, d, window);
              if (hot ? other > mine : other < mine) return false;
            }
            return true;
          },
        }
      : null;
  }],
  [new RegExp(`^(?:the )?last move (?:is |was )?${SIZE}$`), (m) => {
    const under = isUnder(m[1]), size = Number(m[2]);
    return {
      text: `the last move was ${under ? "under" : "over"} ${size} times the normal size`,
      holds: (s, i) => (under ? s.moves[i] < size : s.moves[i] > size),
    };
  }],
  [new RegExp(`^(?:the )?last (\\d+) moves (?:are |were )?(?:all )?${SIZE}$`), (m) => {
    const count = Number(m[1]), under = isUnder(m[2]), size = Number(m[3]);
    return allowed(count)
      ? {
          text: `each of the last ${count} moves was ${under ? "under" : "over"} ${size} times the normal size`,
          holds: lastAll(count, (s, i) => (under ? s.moves[i] < size : s.moves[i] > size)),
        }
      : null;
  }],
  [/^(\d+)(?: or more|\+)? ticks since(?: the)?(?: last)? knock-?out$/, (m) => {
    const count = Number(m[1]);
    return allowed(count)
      ? {
          text: `at least ${count} ticks since the range was last broken`,
          accumulatorOnly: true,
          holds: lastAll(count, (s, i) => !endsTrade(s.prices[i - 1], s.prices[i], s.offset!)),
        }
      : null;
  }],
  [/^(?:right )?after a knock-?out$/, () => ({
    text: "the range was broken on the last tick",
    accumulatorOnly: true,
    holds: (s, i) => i > 0 && endsTrade(s.prices[i - 1], s.prices[i], s.offset!),
  })],
  [/^seconds? (\d+)(?: ?(?:to|-) ?(\d+))?$/, (m) => {
    const from = Number(m[1]), to = Number(m[2] ?? m[1]);
    return from <= to && to <= 59
      ? { text: `the clock shows second ${from} to ${to}`, holds: (s, i) => s.times[i] % 60 >= from && s.times[i] % 60 <= to }
      : null;
  }],
  [/^hours? (\d+)(?: ?(?:to|-) ?(\d+))?$/, (m) => {
    const from = Number(m[1]), to = Number(m[2] ?? m[1]);
    const hour = (t: number) => Math.floor(t / 3600) % 24;
    return from <= to && to <= 23
      ? { text: `the GMT hour is ${from} to ${to}`, holds: (s, i) => hour(s.times[i]) >= from && hour(s.times[i]) <= to }
      : null;
  }],
];

export interface ReadRule {
  conditions: Condition[];
  notUnderstood: string[];
}

/** "4 evens in a row and last digit is 2" -> two conditions, which must both be true. */
export function readRule(text: string): ReadRule {
  const result: ReadRule = { conditions: [], notUnderstood: [] };
  const parts = text
    .toLowerCase()
    .split(/\s+and\s+|[,;\n&]+|\.(?!\d)/)
    .map((part) => part.trim().replace(/\s+/g, " ").replace(/^(?:and|when|if|after|there are|there were) (?!a knock)/, ""))
    .filter(Boolean);
  for (const part of parts) {
    const plain = part.replace(/\b[a-z]+\b/g, (word) => (WORDS.includes(word) ? String(WORDS.indexOf(word)) : word));
    let condition: Condition | null = null;
    for (const [pattern, build] of RULES) {
      const match = plain.match(pattern);
      if (match) {
        condition = build(match);
        break;
      }
    }
    if (condition) result.conditions.push(condition);
    else result.notUnderstood.push(part);
  }
  return result;
}

// ── Running the test ────────────────────────────────────────────────────────

const NORMAL_WINDOW = 500;
/** Ticks at the start that only serve as history for the rule. */
export const WARM_UP = MAX_LOOKBACK;

function toSeries(data: TickData, offset?: number): Series {
  const { prices, times, decimals } = data;
  const digits = prices.map((p) => Math.round(p * 10 ** decimals) % 10);
  // Normal size = root mean square of the moves BEFORE this one.
  const moves: number[] = [];
  const squares: number[] = [];
  let sum = 0;
  for (let i = 0; i < prices.length; i++) {
    const move = i === 0 ? 0 : Math.abs(prices[i] / prices[i - 1] - 1);
    const seen = Math.min(i, NORMAL_WINDOW);
    moves.push(seen > 0 && sum > 0 ? move / Math.sqrt(sum / seen) : 1);
    squares.push(move * move);
    sum += move * move;
    if (i >= NORMAL_WINDOW) sum -= squares[i - NORMAL_WINDOW];
  }
  return { n: prices.length, digits, prices, times, moves, offset };
}

/** The ticks at which the rule was true. */
export function matchingTicks(data: TickData, conditions: Condition[], offset?: number): number[] {
  const series = toSeries(data, offset);
  const found: number[] = [];
  for (let i = WARM_UP; i < series.n; i++) {
    if (conditions.every((c) => c.holds(series, i))) found.push(i);
  }
  return found;
}

function digitWins(bet: Bet, digit: number): boolean {
  switch (bet.type) {
    case "differs": return digit !== bet.digit;
    case "matches": return digit === bet.digit;
    case "over": return digit > bet.digit;
    case "under": return digit < bet.digit;
    case "even": return digit % 2 === 0;
    case "odd": return digit % 2 === 1;
    default: return false;
  }
}

export interface Part {
  trades: number;
  wins: number;
  winRate: number;
  /** Average result per 1 staked: 0.02 = 2 cents won per dollar. */
  average: number;
}

export type Verdict = "too-few" | "loses" | "unclear" | "promising";

export interface IdeaResult {
  all: Part;
  first: Part;
  later: Part;
  /** Win rate at which this bet neither makes nor loses money. */
  breakEven: number;
  /** The average result is between these, allowing for luck and for the number of ideas tried. */
  low: number;
  high: number;
  verdict: Verdict;
  /** In time order. */
  outcomes: boolean[];
  winPays: number;
}

export const MIN_TRADES = 200;

/** z such that a normal value lies above it with probability p (Acklam's upper tail, by bisection). */
export function zFor(p: number): number {
  const tail = (z: number) => {
    // Abramowitz & Stegun 26.2.17
    const t = 1 / (1 + 0.2316419 * z);
    const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * poly;
  };
  let low = 0, high = 8;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (tail(mid) > p) low = mid;
    else high = mid;
  }
  return low;
}

function wilson(wins: number, n: number, z: number): [number, number] {
  if (n === 0) return [0, 1];
  const p = wins / n;
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const centre = p + (z * z) / (2 * n);
  return [(centre - spread) / (1 + (z * z) / n), (centre + spread) / (1 + (z * z) / n)];
}

/**
 * `ideasTried` counts every idea tested so far. Try enough of them and one will look good
 * by luck, so each extra idea raises the bar for all.
 */
export function testIdea(
  data: TickData,
  conditions: Condition[],
  bet: Bet,
  terms: Terms,
  ideasTried = 1,
  /** Only count trades entered after this time (epoch seconds). */
  after = 0,
): IdeaResult {
  const { prices, times, decimals } = data;
  const entries = matchingTicks(data, conditions, terms.offset).filter((i) => times[i] > after);
  const outcomes: boolean[] = [];

  let winPays: number; // total returned per 1 staked on a win
  if (bet.type === "accumulator") {
    if (!terms.offset) throw new Error("Deriv has not sent the range size for this market.");
    winPays = (1 + bet.growth) ** bet.hold;
    let free = 0; // one trade at a time
    for (const i of entries) {
      if (i < free || i + bet.hold >= prices.length) continue;
      let end = i;
      let alive = true;
      while (alive && end < i + bet.hold) {
        end++;
        alive = !endsTrade(prices[end - 1], prices[end], terms.offset);
      }
      outcomes.push(alive);
      free = end;
    }
  } else {
    if (!terms.payout) throw new Error("Deriv has not sent the payout for this bet.");
    winPays = terms.payout;
    for (const i of entries) {
      if (i + 1 >= prices.length) continue;
      outcomes.push(digitWins(bet, Math.round(prices[i + 1] * 10 ** decimals) % 10));
    }
  }

  const part = (list: boolean[]): Part => {
    const wins = list.filter(Boolean).length;
    const winRate = list.length ? wins / list.length : 0;
    return { trades: list.length, wins, winRate, average: list.length ? winRate * winPays - 1 : 0 };
  };
  const cut = Math.floor(outcomes.length * 0.6);
  const all = part(outcomes), first = part(outcomes.slice(0, cut)), later = part(outcomes.slice(cut));
  const [lowRate, highRate] = wilson(all.wins, all.trades, zFor(0.025 / Math.max(1, ideasTried)));
  const low = lowRate * winPays - 1, high = highRate * winPays - 1;

  let verdict: Verdict = "unclear";
  if (all.trades < MIN_TRADES) verdict = "too-few";
  else if (high < 0) verdict = "loses";
  else if (low > 0 && first.average > 0 && later.average > 0) verdict = "promising";

  return { all, first, later, breakEven: 1 / winPays, low, high, verdict, outcomes, winPays };
}
