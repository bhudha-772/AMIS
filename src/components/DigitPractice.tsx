import React, { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Play, RefreshCw, Square } from "lucide-react";
import { DerivHistory } from "../utils/derivHistory";
import { lastDigit, newSeat, payout, playDigit, PLAYERS, usualResult, type Player, type Seat, type Usual } from "../utils/digitPractice";

const MARKETS: [string, string][] = [
  ["1HZ25V", "Volatility 25 (1s)"], ["R_10", "Volatility 10"], ["R_25", "Volatility 25"], ["R_50", "Volatility 50"], ["R_75", "Volatility 75"], ["R_100", "Volatility 100"],
  ["1HZ10V", "Volatility 10 (1s)"], ["1HZ50V", "Volatility 50 (1s)"], ["1HZ75V", "Volatility 75 (1s)"], ["1HZ100V", "Volatility 100 (1s)"],
];
const marketName = (symbol: string) => MARKETS.find(([s]) => s === symbol)?.[1] ?? symbol;
const COLOURS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac"]; // checked for colour-blind readers in this order

const DAYS_AT_A_TIME = 10;
const PAGE = 2000;
const PAGES_AHEAD = 6;
const DAY = 86400; // seconds
const RETRY_MS = 5000;

/** One set of results. Past prices and live prices each have their own. */
interface Game {
  symbol: string;
  seats: Seat[];
  /** Past prices: the stretch played so far, in epoch seconds. */
  from?: number;
  next?: number;
  /** Live: the calendar day on which each player's latest day began. */
  began: string[];
}
const newGame = (symbol: string): Game => ({ symbol, seats: PLAYERS.map(newSeat), began: PLAYERS.map(() => "") });
const played = (game: Game) => game.seats.some((s) => s.days.length > 0 || s.bets > 0 || s.bet);

const STORE = "amis_digit_practice";
function savedGame(): Game {
  try {
    const game = JSON.parse(localStorage.getItem(STORE) ?? "");
    if (MARKETS.some(([s]) => s === game.symbol) && game.seats.length === PLAYERS.length && game.seats.every((s: Seat) => Array.isArray(s.days))) return game;
  } catch { /* nothing saved yet */ }
  return newGame(MARKETS[0][0]);
}

const sum = (days: number[]) => days.reduce((total, day) => total + day, 0);
const sign = (cents: number) => (cents < 0 ? "-" : "+");
const money = (cents: number) => `${sign(cents)}$${(Math.abs(cents) / 100).toFixed(2)}`;
const dollars = (cents: number) => `${sign(cents)}$${Math.round(Math.abs(cents) / 100)}`;
const colour = (cents: number) => (cents < 0 ? "text-rose-700" : cents > 0 ? "text-emerald-700" : "text-slate-600");
const today = () => new Date().toLocaleDateString("en-CA");
const when = (epoch: number) => new Date(epoch * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Each player's running total after every day. */
function MoneyChart({ seats }: { seats: Seat[] }) {
  const [at, setAt] = useState<number | null>(null);
  const totals = seats.map((s) => { let total = 0; return [0, ...s.days.map((day) => (total += day))]; });
  const days = Math.max(...totals.map((t) => t.length)) - 1;
  const high = Math.max(...totals.flat()), low = Math.min(...totals.flat());
  const step = [500, 1000, 2000, 5000, 10000, 20000, 50000, 100000].find((s) => (high - low) / s <= 5) ?? 200000;
  const top = Math.ceil(high / step) * step, bottom = Math.min(top - step, Math.floor(low / step) * step);
  const y = (cents: number) => ((top - cents) / (top - bottom)) * 100;
  const lines = Array.from({ length: (top - bottom) / step + 1 }, (_, i) => top - i * step);
  const move = (day: number) => setAt(Math.min(days, Math.max(0, day)));

  return (
    <div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 mb-2 text-xs text-slate-600">
        {PLAYERS.map((p, i) => <span key={p.id} className="flex items-center gap-1.5"><span className="w-3.5 h-0.5 rounded" style={{ background: COLOURS[i] }} />{p.name}</span>)}
      </div>
      <div className="flex gap-2">
        <div className="relative w-12 h-44 text-[11px] text-slate-500 tabular-nums">
          {lines.map((v) => <span key={v} className="absolute right-0 -translate-y-1/2" style={{ top: `${y(v)}%` }}>{v === 0 ? "$0" : dollars(v)}</span>)}
        </div>
        <div
          className="relative flex-1 h-44 outline-offset-4" tabIndex={0} role="img"
          aria-label={`Running total by day. ${PLAYERS.map((p, i) => `${p.name} ${money(sum(seats[i].days))}`).join(", ")}`}
          onPointerMove={(e) => { const box = e.currentTarget.getBoundingClientRect(); move(Math.round(((e.clientX - box.left) / box.width) * days)); }}
          onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
          onKeyDown={(e) => { const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (by) { e.preventDefault(); move((at ?? days) + by); } }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full overflow-visible">
            {lines.map((v) => <line key={v} x1="0" x2="100" y1={y(v)} y2={y(v)} stroke={v === 0 ? "#94a3b8" : "#e2e8f0"} vectorEffect="non-scaling-stroke" />)}
            {at !== null && <line x1={(at / days) * 100} x2={(at / days) * 100} y1="0" y2="100" stroke="#64748b" vectorEffect="non-scaling-stroke" />}
            {totals.map((t, i) => <polyline key={PLAYERS[i].id} points={t.map((v, day) => `${(day / days) * 100},${y(v)}`).join(" ")} fill="none" stroke={COLOURS[i]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />).reverse()}
          </svg>
          {at !== null && (
            <div className={`absolute top-1 z-10 pointer-events-none bg-white border border-slate-300 rounded-lg shadow-md px-2.5 py-2 text-xs whitespace-nowrap ${at > days / 2 ? "left-1" : "right-1"}`}>
              <div className="font-bold text-slate-800 mb-1">{at === 0 ? "Start" : `After day ${at}`}</div>
              {PLAYERS.map((p, i) => totals[i][at] !== undefined && (
                <div key={p.id} className="flex items-center gap-1.5 text-slate-600">
                  <span className="w-3 h-0.5 rounded" style={{ background: COLOURS[i] }} /><b className="text-slate-900 tabular-nums">{money(totals[i][at])}</b>{p.name}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="ml-14 mt-1 flex justify-between text-[11px] text-slate-500"><span>Start</span><span>Day {days}</span></div>
    </div>
  );
}

function doingNow(player: Player, seat: Seat, doneToday: boolean): string {
  if (doneToday) return `Done for today: ${money(seat.days[seat.days.length - 1])}`;
  const soFar = seat.bets > 0 ? `, ${money(seat.today)} today` : "";
  if (seat.bet) return `$${(seat.bet.stake / 100).toFixed(2)} on ${seat.bet.side === "over" ? "Over 1" : "Under 8"}${soFar}`;
  return player.wait > 0 ? `Waiting for 3 losing digits${soFar}` : `Waiting for a price${soFar}`;
}

export function DigitPractice() {
  const [mode, setMode] = useState<"past" | "live">("past");
  const past = useRef<Game>(newGame(MARKETS[0][0]));
  const live = useRef<Game | null>(null);
  live.current ??= savedGame();
  const [, redraw] = useReducer((n: number) => n + 1, 0); // the games are changed in place
  const game = mode === "past" ? past.current : live.current;
  const { symbol, seats } = game;

  const [isLive, setIsLive] = useState(false);
  const [price, setPrice] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pastError, setPastError] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const error = mode === "past" ? pastError : liveError;
  /** What Deriv pays back per $1 on a win: the same for Over 1 and Under 8. */
  const [pays, setPays] = useState<Record<string, number>>({});
  const [usual, setUsual] = useState<{ pays: number; results: Usual[] } | null>(null);
  const rate = pays[symbol];

  const stopPast = useRef<() => void>(() => {});
  useEffect(() => () => stopPast.current(), []);

  const askRate = async (feed: DerivHistory, market: string) => {
    const answer = await feed.payout(market, { type: "over", digit: 1 });
    setPays((known) => ({ ...known, [market]: answer }));
    return answer;
  };
  useEffect(() => {
    if (rate) return;
    const feed = new DerivHistory();
    askRate(feed, symbol).catch(() => { /* asked again when Play is pressed */ }).finally(() => feed.close());
  }, [symbol, rate]);

  useEffect(() => { // one player at a time, so the page stays quick
    if (!rate) return;
    const results: Usual[] = [];
    let timer = setTimeout(function next() {
      results.push(usualResult(PLAYERS[results.length], rate));
      setUsual({ pays: rate, results: [...results] });
      if (results.length < PLAYERS.length) timer = setTimeout(next);
    });
    return () => clearTimeout(timer);
  }, [rate]);

  const playPast = async () => {
    const run = past.current, feed = new DerivHistory();
    let stopped = false;
    stopPast.current = () => { stopped = true; feed.close(); setPlaying(false); };
    setPlaying(true);
    setPastError(null);
    try {
      const winPays = pays[run.symbol] ?? (await askRate(feed, run.symbol));
      const seconds = PAGE * (run.symbol.startsWith("1HZ") ? 1 : 2); // how long 2,000 prices take
      const now = Date.now() / 1000;
      if (!run.next || run.next > now - 4 * DAY) run.from = run.next = Math.floor(now - (8 + Math.random() * 22) * DAY);
      const goal = Math.max(...run.seats.map((s) => s.days.length)) + DAYS_AT_A_TIME;
      const load = (start: number) => {
        const ask = () => feed.between(run.symbol, start, start + seconds - 1);
        const page = ask().catch((err) => { if (stopped) throw err; return ask(); }); // Deriv sometimes drops one
        page.catch(() => {}); // pages still on their way when the playing ends
        return page;
      };
      const pages: ReturnType<typeof load>[] = [];
      while (run.seats.some((s) => s.days.length < goal)) {
        while (pages.length < PAGES_AHEAD) pages.push(load(run.next + pages.length * seconds));
        const { prices, decimals } = await pages.shift()!;
        if (stopped) return;
        if (prices.length === 0) throw new Error("Deriv has no prices for that time. Press Start over and try again.");
        const digits = prices.map((p) => lastDigit(p, decimals));
        PLAYERS.forEach((player, i) => {
          const seat = run.seats[i];
          for (let k = 0; k < digits.length && seat.days.length < goal; k++) playDigit(player, seat, digits[k], winPays);
        });
        run.next += seconds;
        redraw();
      }
    } catch (err: any) {
      if (!stopped) setPastError(err?.message || "The past prices could not be loaded.");
    } finally {
      if (stopped) feed.close(); // it may have connected again while stopping
      else stopPast.current();
    }
  };

  useEffect(() => {
    if (!isLive) return;
    const run = live.current!, feed = new DerivHistory();
    let stopped = false, retry: ReturnType<typeof setTimeout>;
    const lost = () => {
      if (stopped) return feed.close(); // it may have connected again while stopping
      setPrice(null);
      setLiveError("No live prices from Deriv. Trying again…");
      retry = setTimeout(start, RETRY_MS);
    };
    const start = async () => {
      try {
        const winPays = pays[run.symbol] ?? (await askRate(feed, run.symbol));
        if (stopped) return feed.close();
        run.seats.forEach((s) => { s.over = s.under = 0; }); // prices were missed, so the count starts again
        await feed.follow(run.symbol, (value, decimals) => {
          if (stopped) return;
          setLiveError(null);
          setPrice(value.toFixed(decimals));
          PLAYERS.forEach((player, i) => {
            const seat = run.seats[i], midDay = seat.bets > 0 || !!seat.bet;
            if (!midDay && run.began[i] === today()) return; // one day of play per calendar day
            playDigit(player, seat, lastDigit(value, decimals), winPays);
            if (!midDay && seat.bet) run.began[i] = today();
          });
          try { localStorage.setItem(STORE, JSON.stringify(run)); } catch { /* storage is full: keep it for this visit */ }
          redraw();
        }, lost);
      } catch { lost(); }
    };
    start();
    return () => { stopped = true; clearTimeout(retry); feed.close(); setPrice(null); setLiveError(null); };
  }, [isLive]);

  const choose = (market: string) => {
    if (mode === "past") past.current = newGame(market);
    else live.current = newGame(market);
    redraw();
  };
  const startOver = () => {
    if (!window.confirm(mode === "past" ? "Clear these practice results?" : "Clear all your live practice results?")) return;
    if (mode === "live") localStorage.removeItem(STORE);
    choose(symbol);
    setPastError(null);
  };

  const busy = mode === "past" ? playing : isLive;
  const days = Math.max(...seats.map((s) => s.days.length));
  const chart = useMemo(() => (days >= 2 ? <MoneyChart seats={seats} /> : null), [seats, seats.map((s) => s.days.length).join()]);
  const winBack = rate && payout(500, rate) - 500;
  const button = "rounded-xl px-4 py-2 text-sm font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-default";

  return (
    <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-4 text-left text-slate-800 select-text">
      <div>
        <div className="text-base font-black text-slate-900">Practice with pretend money</div>
        <p className="text-sm text-slate-600">Five ways to play Over 1 and Under 8 on Deriv's real prices. Each player starts every day with $100 of pretend money. Practice never places a real bet.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex bg-slate-100 rounded-xl p-1 text-sm font-bold">
          {([["past", "Past prices"], ["live", "Live prices"]] as const).map(([id, name]) => (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)} className={`rounded-lg px-3 py-1.5 cursor-pointer ${mode === id ? "bg-white shadow-sm text-slate-900" : "text-slate-600"}`}>{name}</button>
          ))}
        </div>
        <select aria-label="Practice market" value={symbol} onChange={(e) => choose(e.target.value)} disabled={busy || played(game)} title={played(game) ? "Press Start over to change the market" : undefined} className="border border-slate-300 rounded-xl px-3 py-2 text-sm font-bold disabled:opacity-60">
          {MARKETS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {busy ? (
          <button type="button" onClick={() => (mode === "past" ? stopPast.current() : setIsLive(false))} className={`${button} bg-slate-200 text-slate-800`}><Square className="w-4 h-4" /> {mode === "past" ? "Stop" : "Pause"}</button>
        ) : (
          <button type="button" onClick={() => (mode === "past" ? playPast() : setIsLive(true))} className={`${button} bg-[#7c3aed] text-white`}>
            <Play className="w-4 h-4" /> {mode === "past" ? `Play ${DAYS_AT_A_TIME} ${days ? "more " : ""}days` : played(game) ? "Carry on" : "Start"}
          </button>
        )}
        {played(game) && <button type="button" onClick={startOver} disabled={busy} className={`${button} border border-slate-300 text-slate-700`}>Start over</button>}
      </div>

      <div className="text-sm text-slate-600 space-y-1">
        {rate && <p>On {marketName(symbol)} a $5 bet that wins makes ${(winBack! / 100).toFixed(2)}, so each bet costs about {((1 - 0.8 * rate) * 100).toFixed(1)}% of its stake on average.</p>}
        {mode === "past" ? (
          <p className="flex items-center gap-2">
            {playing && <RefreshCw className="w-4 h-4 animate-spin shrink-0" />}
            {game.from === undefined ? "Plays ten days in under a minute, on a random stretch of last month's prices." : `${playing ? "Playing prices" : "Played prices"} from ${when(game.from!)} to ${when(game.next!)}.`}
          </p>
        ) : (
          <p>{isLive ? (price ? <>Latest price <b className="font-mono">{price.slice(0, -1)}<span className="text-[#7c3aed]">{price.slice(-1)}</span></b></> : "Connecting to Deriv…") : "Each player plays one day per real day. It only plays while this panel is open, and your results are kept."}</p>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-slate-500 text-right align-bottom">
              <th className="text-left py-1 pr-3">Player</th>
              {mode === "live" && <th className="text-left px-3">Now</th>}
              <th className="px-3">Total</th><th className="px-3">Days won</th><th className="px-3">Worst day</th><th className="pl-3">What 30 days usually does</th>
            </tr>
          </thead>
          <tbody>
            {PLAYERS.map((player, i) => {
              const seat = seats[i], total = sum(seat.days), expected = usual?.pays === rate ? usual?.results[i] : undefined;
              const done = !seat.bet && seat.bets === 0 && game.began[i] === today();
              return (
                <tr key={player.id} className="border-t border-slate-200 align-top text-right">
                  <td className="py-2.5 pr-3 text-left min-w-52">
                    <div className="flex items-center gap-2 font-bold"><span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: COLOURS[i] }} />{player.name}</div>
                    <div className="text-xs text-slate-500">{player.rule}</div>
                  </td>
                  {mode === "live" && <td className="py-2.5 px-3 text-left text-xs text-slate-600 min-w-40">{!isLive && !done ? "Paused" : doingNow(player, seat, done)}</td>}
                  <td className={`py-2.5 px-3 font-bold tabular-nums ${colour(total)}`}>{seat.days.length ? money(total) : "–"}</td>
                  <td className="py-2.5 px-3 tabular-nums whitespace-nowrap">{seat.days.length ? `${seat.days.filter((d) => d > 0).length} of ${seat.days.length}` : "–"}</td>
                  <td className={`py-2.5 px-3 tabular-nums ${seat.days.length ? colour(Math.min(...seat.days)) : ""}`}>{seat.days.length ? money(Math.min(...seat.days)) : "–"}</td>
                  <td className="py-2.5 pl-3 min-w-32">{expected ? <><b className="tabular-nums">{dollars(expected.average)}</b> on average<div className="text-xs text-slate-500">{Math.round(expected.ahead * 100)}% end ahead</div></> : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {chart}

      <p className="text-xs text-slate-500">
        {DAYS_AT_A_TIME} days can go either way by luck, so trust the last column more. It plays 30 days for at least 1,000 pretend people, with every bet winning 8 times in 10. Real Deriv digits won just as often: 80.04% of 1.2 million replayed bets.
        One bet a day loses the least because it bets the least. It is not a way to earn. TradeMtaani does not say when its bot stops, so AMIS stops it at +$10.
      </p>
    </div>
  );
}
