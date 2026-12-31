// The dip rule for share indices, and what following it would have made. It only watches:
// nothing here can place an order. Every trade is worked out again from daily prices,
// so none is missed while AMIS is switched off.

export interface DayBar { day: string; open: number; close: number } // day as YYYY-MM-DD

export interface DipMarket { id: string; name: string; source: string; spread: number }
/** The six indices the rule was tested on. `spread` is the assumed cost of one trade, as a share of the price. */
export const DIP_MARKETS: DipMarket[] = [
  { id: "US30", name: "Dow Jones (US30)", source: "^DJI", spread: 0.00005 },
  { id: "US500", name: "S&P 500 (US500)", source: "^GSPC", spread: 0.00005 },
  { id: "USTEC", name: "Nasdaq (USTEC)", source: "^IXIC", spread: 0.00005 },
  { id: "UK100", name: "FTSE (UK100)", source: "^FTSE", spread: 0.00015 },
  { id: "DE30", name: "DAX (DE30)", source: "^GDAXI", spread: 0.0001 },
  { id: "JP225", name: "Nikkei (JP225)", source: "^N225", spread: 0.0002 },
];

/** The rule was tested on prices up to the day before this one. Do not move it: only later signals are new evidence. */
export const WATCH_FROM = "2026-12-31";
/** Exness's real overnight charge is not known, so this is a guess. */
export const YEARLY_CHARGE = 0.07;
/** What the same code made on the six indices from 2009 to 30 December 2026, after the same costs. */
export const PAST = { trades: 859, average: 0.0025, won: 0.68 };
export const ENOUGH_TRADES = 30;

const TREND_DAYS = 200;
const EXIT_DAYS = 5;
export const DIP_LEVEL = 10;

export interface DipTrade {
  market: string;
  /** Day of the close that gave the signal. */
  signal: string;
  bought: string;
  boughtAt: number;
  /** Missing while the trade is still open. */
  sold?: string;
  soldAt?: number;
  /** Gain after the spread and the overnight charge, as a share of the price. For an open trade: at the latest price. */
  result: number;
  isNew: boolean;
}
export type DipState = "waiting" | "falling" | "buy-next" | "holding" | "sell-next";
export interface DipReport { state: DipState; day: string; price: number; dip: number; trades: DipTrade[]; open?: DipTrade }

const nights = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86400000;

/**
 * Buy at the next open after a close with RSI(2) under 10 and above the 200-day average.
 * Sell at the next open after a close above the 5-day average. One trade at a time.
 * `closed` is how many of the bars are finished: a day still trading gives no signals.
 */
export function watchDips(market: DipMarket, bars: DayBar[], closed = bars.length): DipReport {
  if (closed <= TREND_DAYS) throw new Error(`Only ${closed} days of prices; more than ${TREND_DAYS} are needed.`);
  const average = (i: number, days: number) => {
    let sum = 0;
    for (let k = i - days + 1; k <= i; k++) sum += bars[k].close;
    return sum / days;
  };
  const latest = bars[bars.length - 1];
  const make = (signal: number, sold?: DayBar): DipTrade => {
    const buy = bars[signal + 1], end = sold ?? { day: latest.day, open: latest.close };
    return {
      market: market.id, signal: bars[signal].day, bought: buy.day, boughtAt: buy.open, ...(sold && { sold: sold.day, soldAt: sold.open }),
      result: end.open / buy.open - 1 - market.spread - (nights(buy.day, end.day) * YEARLY_CHARGE) / 365,
      isNew: bars[signal].day >= WATCH_FROM,
    };
  };

  const trades: DipTrade[] = [];
  let up = 0, down = 0, signal = -1, state: DipState = "waiting", dip = 50;
  for (let i = 1; i < closed; i++) {
    const change = bars[i].close - bars[i - 1].close;
    up = i === 1 ? Math.max(change, 0) : (up + Math.max(change, 0)) / 2;
    down = i === 1 ? Math.max(-change, 0) : (down + Math.max(-change, 0)) / 2;
    dip = up + down > 0 ? (100 * up) / (up + down) : 50;
    if (i < TREND_DAYS) continue;
    const price = bars[i].close, rising = price > average(i, TREND_DAYS);
    if (signal < 0) {
      state = rising ? "waiting" : "falling";
      if (rising && dip < DIP_LEVEL) { signal = i; state = bars[i + 1] ? "holding" : "buy-next"; }
    } else if (price > average(i, EXIT_DAYS)) {
      if (!bars[i + 1]) { state = "sell-next"; continue; }
      trades.push(make(signal, bars[i + 1]));
      signal = -1;
      state = rising ? "waiting" : "falling";
    } else state = "holding";
  }
  const isOpen = signal >= 0 && bars[signal + 1];
  return { state, day: latest.day, price: latest.close, dip, trades, ...(isOpen && { open: make(signal) }) };
}

export interface DipScore { trades: number; average: number; won: number; low: number; high: number }
/** Average result, with the range luck allows. Indices dip together, so trades of one month count as one group. */
export function scoreDips(trades: DipTrade[]): DipScore {
  const n = trades.length;
  if (!n) return { trades: 0, average: 0, won: 0, low: 0, high: 0 };
  const average = trades.reduce((sum, t) => sum + t.result, 0) / n;
  const months = new Map<string, number>();
  for (const t of trades) months.set(t.bought.slice(0, 7), (months.get(t.bought.slice(0, 7)) ?? 0) + t.result - average);
  const error = Math.sqrt([...months.values()].reduce((sum, v) => sum + v * v, 0)) / n;
  return { trades: n, average, won: trades.filter((t) => t.result > 0).length / n, low: average - 1.96 * error, high: average + 1.96 * error };
}
