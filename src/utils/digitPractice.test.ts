// Run: node node_modules/tsx/dist/cli.mjs src/utils/digitPractice.test.ts
import { lastDigit, newSeat, payout, playDigit, PLAYERS, START_MONEY, usualResult, wins, type Player, type Seat } from "./digitPractice";

let passed = 0, failed = 0;
const check = (ok: boolean, what: string) => { ok ? passed++ : (failed++, console.error("FAIL:", what)); };
const PAYS = 1.2315;
const [plan, github, warriors, switcher, flash] = PLAYERS;
const play = (player: Player, digits: number[], seat: Seat = newSeat()) => { const ended = digits.map((d) => playDigit(player, seat, d, PAYS)); return { seat, ended }; };

// ── Payouts, checked against real Deriv quotes on 31 December 2026 (Volatility 25 (1s)) ──
for (const [stake, real] of [[100, 123], [450, 554], [500, 616], [550, 677], [777, 957], [1000, 1232], [2025, 2494], [3025, 3725]])
  check(payout(stake, PAYS) === real, `a $${stake / 100} bet pays $${real / 100}`);

check(lastDigit(1234.5, 2) === 0 && lastDigit(1234.56, 2) === 6 && lastDigit(99.123, 3) === 3, "a hidden zero counts as the last digit");
check([0, 1].every((d) => !wins("over", d) && wins("under", d)) && [8, 9].every((d) => wins("over", d) && !wins("under", d)) && [2, 7].every((d) => wins("over", d) && wins("under", d)), "Over 1 wins on 2 to 9, Under 8 on 0 to 7");

// ── One bet a day ──
check(play(plan, [5]).seat.bet?.stake === 500 && play(plan, [5]).seat.days.length === 0, "the first price only places the bet");
check(play(plan, [5, 2]).seat.days.join() === "116" && play(plan, [5, 2]).ended.join() === "false,true", "a win is $1.16 and ends the day");
check(play(plan, [5, 1]).seat.days.join() === "-500" && play(plan, [5, 1]).seat.bet === null, "a loss is $5 and ends the day");
check(play(plan, [5, 1, 5, 3]).seat.days.join() === "-500,116", "the stake is $5 again after a loss");

// ── Under 8 Flash ──
let s = play(flash, [5, 9]).seat;
check(s.today === -100 && s.bet?.stake === 550 && s.bet.side === "under", "5.5x after a loss");
s = play(flash, [5, 9, 3]).seat;
check(s.today === -100 + 127 && s.bet?.stake === 100, "back to $1 after a win");
s = play(flash, [5, 9, 9, 9]).seat;
check(s.days.join() === "-3675" && s.today === 0 && s.lost === 0, "three losses in a row pass the $20 stop and end the day");

// ── Swapping sides, down to the last cent ──
s = play(switcher, [5]).seat;
check(s.bet?.side === "over" && play(switcher, [5, 5]).seat.bet?.side === "under", "it swaps sides after every bet");
const broke = play(switcher, [5, 0, 9, 0]).seat; // -1, -5.50, -30.25, and 5.5x would be $166.38
check(broke.today === -3675 && broke.bet?.stake === 6325, "it bets what is left when it cannot afford the next stake");
check(play(switcher, [9], broke).seat.days.join() === String(-START_MONEY), "losing that ends the day with nothing");

// ── Warriors: waits for three losing digits ──
check(play(warriors, [8, 9]).seat.bet === null && play(warriors, [8, 9, 5, 8]).seat.bet === null, "two losing digits are not enough");
check(play(warriors, [8, 9, 8]).seat.bet?.stake === 100, "the third in a row places a bet");
s = play(warriors, [8, 9, 8, 9]).seat;
check(s.today === -100 && s.bet === null && play(warriors, [8, 9, 8, 9, 9, 9]).seat.bet === null, "after a loss it counts three again");
check(play(warriors, [8, 9, 8, 9, 9, 9, 9]).seat.bet?.stake === 450, "and then bets 4.5x");

// ── The GitHub bot: either side, wins the loss back at once ──
check(play(github, [0, 1, 0]).seat.bet?.side === "over" && play(github, [9, 8, 9]).seat.bet?.side === "under", "it takes whichever side is ready");
check(play(github, [0, 1, 8]).seat.bet === null, "losing digits of the two sides do not add up");
s = play(github, [0, 1, 0, 1]).seat;
check(s.bet?.side === "over" && s.bet.stake === 577, "after a loss it bets at once: (1 + 0.21) / 0.21 = $5.77");
check(play(github, [0, 1, 0, 1, 0]).seat.bet?.stake === 3324, "and again: (6.77 + 0.21) / 0.21 = $33.24");
s = play(github, [0, 1, 0, 1, 5]).seat;
check(s.bet === null && s.today === -100 + 134 && s.lost === 0, "a win pays the loss back and it waits again");

// ── Targets ──
let day = newSeat(), prices = 0;
while (day.days.length === 0) { playDigit(flash, day, 4, PAYS); prices++; }
check(day.days[0] === 1012 && prices === 45, "wins only: 44 wins of $0.23 reach the $10 target");
check(day.bets === 0 && day.bet === null, "the next day starts clean");

// ── What usually happens ──
const began = Date.now();
const usual = PLAYERS.map((p) => usualResult(p, PAYS));
const took = Date.now() - began;
const exact = (days: number, win: number) => { // chance that one bet a day is ahead, worked out exactly
  let sum = 0;
  for (let k = 0; k <= days; k++) if (k * win - (days - k) * 500 > 0) { let c = 1; for (let i = 0; i < k; i++) c = (c * (days - i)) / (i + 1); sum += c * 0.8 ** k * 0.2 ** (days - k); }
  return sum;
};
check(Math.abs(usual[0].ahead - exact(30, 116)) < 0.02, `one bet a day is ahead as often as the exact sum says (${usual[0].ahead}, exact ${exact(30, 116)})`);
check(Math.abs(usual[0].average - 30 * (0.8 * 116 - 0.2 * 500)) < 0.01, `and its average fits (${usual[0].average.toFixed(0)} cents)`);
check(usual.slice(1).every((u) => u.average < usual[0].average), "every bot loses more on average than one bet a day");
check(JSON.stringify(usualResult(plan, PAYS)) === JSON.stringify(usual[0]), "the same question always gets the same answer");
const fair = usualResult(flash, 1.25);
check(Math.abs(fair.average) < 100, `with a fair payout nobody would lose on average (${fair.average.toFixed(0)} cents)`);

console.log(usual.map((u, i) => `${PLAYERS[i].name}: ${(u.ahead * 100).toFixed(1)}% ahead, average ${(u.average / 100).toFixed(2)}`).join("\n"));
console.log(`worked out in ${took} ms, ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
