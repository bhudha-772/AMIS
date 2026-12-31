// Pretend-money practice for Over 1 and Under 8: one $5 bet a day next to four popular bots.
// Pure arithmetic on last digits. Nothing here can reach a Deriv account. Money is in cents.

export type Side = "over" | "under";

export interface Player {
  id: string;
  name: string;
  rule: string;
  /** "either" bets on the side that is ready first, "swap" changes side after every bet. */
  side: Side | "either" | "swap";
  /** Losing digits in a row it waits for before a bet. */
  wait: number;
  /** After a loss it bets again on the very next price. */
  chase: boolean;
  first: number;
  /** What a loss does to the next stake. */
  raise: "never" | "win-back" | number;
  /** The day ends at this much up, or this much down. */
  target: number;
  stop: number;
}

export const START_MONEY = 10000;

export const PLAYERS: Player[] = [
  { id: "plan", name: "One bet a day", rule: "One $5 bet, then stops", side: "over", wait: 0, chase: false, first: 500, raise: "never", target: 1, stop: 1 },
  { id: "github", name: "over1under8 (GitHub)", rule: "Waits for 3 losing digits, then wins losses back. Stops at +$10 or -$20", side: "either", wait: 3, chase: true, first: 100, raise: "win-back", target: 1000, stop: 2000 },
  { id: "warriors", name: "Warriors Under 8", rule: "Waits for 3 losing digits, 4.5x after a loss. Stops at +$5 or -$10", side: "under", wait: 3, chase: false, first: 100, raise: 4.5, target: 500, stop: 1000 },
  { id: "switcher", name: "TradeMtaani switcher", rule: "Swaps Over 1 and Under 8, 5.5x after a loss. Stops at +$10 or no money left", side: "swap", wait: 0, chase: false, first: 100, raise: 5.5, target: 1000, stop: START_MONEY },
  { id: "flash", name: "Under 8 Flash", rule: "Bets on every price, 5.5x after a loss. Stops at +$10 or -$20", side: "under", wait: 0, chase: false, first: 100, raise: 5.5, target: 1000, stop: 2000 },
];

const SMALLEST_BET = 100;
/** The GitHub bot works out its win-back stake as if a win paid 21%. */
const WIN_BACK_RATE = 0.21;

/** One player's pretend account. Plain data, so it can be saved. */
export interface Seat {
  /** Won or lost on each finished day. */
  days: number[];
  /** Won or lost so far today. */
  today: number;
  bets: number;
  /** Lost since the last win, and the stake that lost last. */
  lost: number;
  lastStake: number;
  lastSide: Side;
  /** Losing digits in a row for each side. */
  over: number;
  under: number;
  bet: { side: Side; stake: number } | null;
}

export const newSeat = (): Seat => ({ days: [], today: 0, bets: 0, lost: 0, lastStake: 0, lastSide: "under", over: 0, under: 0, bet: null });

export const lastDigit = (price: number, decimals: number) => Number(price.toFixed(decimals).slice(-1));
export const wins = (side: Side, digit: number) => (side === "over" ? digit > 1 : digit < 8);
/** What Deriv pays back on a win, to the nearest cent. `pays` is the payout per 1 staked. */
export const payout = (stake: number, pays: number) => Math.round(stake * pays + 1e-6);

function nextStake(player: Player, seat: Seat): number {
  let stake = player.first;
  if (seat.lost > 0 && player.raise === "win-back") stake = Math.ceil((seat.lost + player.first * WIN_BACK_RATE) / WIN_BACK_RATE - 1e-6);
  else if (seat.lost > 0 && typeof player.raise === "number") stake = Math.round(seat.lastStake * player.raise);
  return Math.min(stake, START_MONEY + seat.today); // it cannot bet money it has not got
}

function placeBet(player: Player, seat: Seat, side: Side) {
  seat.bet = { side, stake: nextStake(player, seat) };
  seat.lastSide = side;
  seat.over = seat.under = 0;
}

/** Pays or loses the open bet. True when that ended the day. */
function settleBet(player: Player, seat: Seat, won: boolean, pays: number): boolean {
  const { stake } = seat.bet!;
  seat.bet = null;
  seat.bets++;
  seat.lastStake = stake;
  seat.today += won ? payout(stake, pays) - stake : -stake;
  seat.lost = won ? 0 : seat.lost + stake;
  if (seat.today < player.target && seat.today > -player.stop && START_MONEY + seat.today >= SMALLEST_BET) return false;
  seat.days.push(seat.today);
  seat.today = seat.lost = seat.bets = 0;
  return true;
}

/** Plays the next price: settles the open bet, then bets again if the rule says so. True when the day ended. */
export function playDigit(player: Player, seat: Seat, digit: number, pays: number): boolean {
  if (seat.bet) {
    const { side } = seat.bet, won = wins(side, digit);
    if (settleBet(player, seat, won, pays)) return true;
    if (!won && player.chase) {
      placeBet(player, seat, side);
      return false;
    }
    if (player.wait > 0) return false; // the count starts again after a bet
  } else {
    seat.over = wins("over", digit) ? 0 : seat.over + 1;
    seat.under = wins("under", digit) ? 0 : seat.under + 1;
  }
  if (player.side === "swap") placeBet(player, seat, seat.lastSide === "over" ? "under" : "over");
  else if (player.side !== "under" && seat.over >= player.wait) placeBet(player, seat, "over");
  else if (player.side !== "over" && seat.under >= player.wait) placeBet(player, seat, "under");
  return false;
}

export interface Usual {
  /** Share of people who end ahead, 0 to 1. */
  ahead: number;
  /** What they won or lost on average, in cents. */
  average: number;
}

/** What usually happens: at least 1,000 people play this way for some days, each bet winning 8 times in 10. */
export function usualResult(player: Player, pays: number, days = 30): Usual {
  let seed = 20261231;
  const random = () => { // the same draws every time, so the answer does not flicker
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let people = 0, bets = 0, ahead = 0, expected = 0;
  for (; people < 1000 || bets < 300000; people++) { // more people for a player who bets little
    const seat = newSeat();
    while (seat.days.length < days) { // the waiting changes nothing, so it is skipped
      placeBet(player, seat, "over");
      const { stake } = seat.bet!;
      expected += 0.8 * payout(stake, pays) - stake; // steadier than adding up the luck of each bet
      settleBet(player, seat, random() < 0.8, pays);
      bets++;
    }
    if (seat.days.reduce((sum, day) => sum + day, 0) > 0) ahead++;
  }
  return { ahead: ahead / people, average: expected / people };
}
