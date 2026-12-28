import React, { useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical, Play, RefreshCw, Trash2 } from "lucide-react";
import { DerivHistory, type MarketHistory } from "../utils/derivHistory";
import { MIN_TRADES, readRule, testIdea, WARM_UP, type Bet, type IdeaResult, type Verdict } from "../utils/ideaLab";

const MARKETS: [string, string][] = [
  ["R_10", "Volatility 10"], ["R_25", "Volatility 25"], ["R_50", "Volatility 50"], ["R_75", "Volatility 75"], ["R_100", "Volatility 100"],
  ["1HZ10V", "Volatility 10 (1s)"], ["1HZ25V", "Volatility 25 (1s)"], ["1HZ50V", "Volatility 50 (1s)"], ["1HZ75V", "Volatility 75 (1s)"], ["1HZ100V", "Volatility 100 (1s)"],
];
const marketName = (symbol: string) => MARKETS.find(([s]) => s === symbol)?.[1] ?? symbol;

const EXAMPLES = [
  "4 evens in a row",
  "digit 7 not seen for 25 ticks",
  "last digits 3 7",
  "digit 5 hottest in last 100",
  "3 falls in a row and last digit is 0",
  "last 5 moves under 0.8x normal",
  "last move over 2x normal",
  "50 ticks since last knock-out",
  "seconds 0 to 10",
  "hours 8 to 10",
];
const LENGTHS = [10000, 20000, 40000];
const BET_TYPES: [Bet["type"], string][] = [
  ["differs", "Differs"], ["matches", "Matches"], ["even", "Even"], ["odd", "Odd"], ["over", "Over"], ["under", "Under"], ["accumulator", "Accumulator"],
];

const VERDICTS: Record<Verdict, { title: string; box: string }> = {
  loses: { title: "This idea loses money", box: "bg-rose-50 border-rose-300 text-rose-800" },
  unclear: { title: "Not proven: this could be luck", box: "bg-amber-50 border-amber-300 text-amber-900" },
  promising: { title: "Promising. Check it on new prices before you use it", box: "bg-emerald-50 border-emerald-300 text-emerald-800" },
  "too-few": { title: "Too few trades to judge", box: "bg-slate-100 border-slate-300 text-slate-700" },
};

interface Summary {
  verdict: Verdict;
  trades: number;
  average: number;
}
interface SavedIdea {
  id: string;
  rule: string;
  symbol: string;
  bet: Bet;
  /** Time of the newest tick used, so a later check can use only prices after it. */
  testedTo: number;
  result: Summary;
  recheck?: Summary;
}
interface Notebook {
  /** Every different idea ever tested. Removing one from the list does not lower this. */
  tried: number;
  ideas: SavedIdea[];
}

const STORE = "amis_strategy_lab";
function readNotebook(): Notebook {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "");
    if (Array.isArray(saved.ideas) && saved.tried >= 0) return saved;
  } catch { /* nothing saved yet */ }
  return { tried: 0, ideas: [] };
}

function betName(bet: Bet): string {
  if (bet.type === "accumulator") return `Accumulator ${Math.round(bet.growth * 100)}%, hold ${bet.hold} tick${bet.hold === 1 ? "" : "s"}`;
  const name = BET_TYPES.find(([type]) => type === bet.type)![1];
  return "digit" in bet ? `${name} ${bet.digit}` : name;
}
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const money = (perOne: number) => `${perOne < 0 ? "-" : "+"}$${Math.abs(perOne * 100).toFixed(2)}`;
const summary = (r: IdeaResult): Summary => ({ verdict: r.verdict, trades: r.all.trades, average: r.all.average });

/** Running total of the same stake on every trade. */
function MoneyLine({ result }: { result: IdeaResult }) {
  const points = useMemo(() => {
    let total = 0;
    const totals = [0, ...result.outcomes.map((won) => (total += won ? result.winPays - 1 : -1))];
    const step = Math.max(1, Math.ceil(totals.length / 400));
    const shown = totals.filter((_, i) => i % step === 0 || i === totals.length - 1);
    const top = Math.max(...shown), bottom = Math.min(...shown), height = top - bottom || 1;
    const y = (v: number) => 95 - ((v - bottom) / height) * 90;
    return { line: shown.map((v, i) => `${(i / Math.max(1, shown.length - 1)) * 600},${y(v)}`).join(" "), zero: y(0), end: total };
  }, [result]);
  return (
    <div>
      <div className="text-xs font-bold text-slate-600 mb-1">$1 on every trade: {points.end < 0 ? "-" : "+"}${Math.abs(points.end).toFixed(2)} in the end</div>
      <svg viewBox="0 0 600 100" preserveAspectRatio="none" className="w-full h-28 bg-slate-50 rounded-lg" role="img" aria-label="Running total of the test">
        <line x1="0" x2="600" y1={points.zero} y2={points.zero} stroke="#94a3b8" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <polyline points={points.line} fill="none" stroke={points.end < 0 ? "#cc2e3d" : "#008832"} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

export function DerivStrategyLab() {
  const [rule, setRule] = useState("4 evens in a row");
  const [symbol, setSymbol] = useState("R_50");
  const [length, setLength] = useState(20000);
  const [betType, setBetType] = useState<Bet["type"]>("odd");
  const [digit, setDigit] = useState(5);
  const [growth, setGrowth] = useState(0.02);
  const [hold, setHold] = useState("5");

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<{ title: string; result: IdeaResult; tried: number; newOnly?: boolean } | null>(null);
  const [notebook, setNotebook] = useState<Notebook>(readNotebook);

  const feedRef = useRef<DerivHistory | null>(null);
  const cacheRef = useRef<{ symbol: string; length: number; at: number; history: MarketHistory } | null>(null);
  useEffect(() => () => feedRef.current?.close(), []);

  const save = (next: Notebook) => {
    setNotebook(next);
    try { localStorage.setItem(STORE, JSON.stringify(next)); } catch { /* storage is full: keep it for this visit */ }
  };

  const read = useMemo(() => readRule(rule), [rule]);
  const holdTicks = Number(hold);
  const accumulator = betType === "accumulator";
  const digitRange = betType === "over" ? [0, 8] : betType === "under" ? [1, 9] : [0, 9];
  const needsDigit = ["differs", "matches", "over", "under"].includes(betType);
  const bet: Bet = accumulator
    ? { type: "accumulator", growth, hold: holdTicks }
    : needsDigit
      ? ({ type: betType, digit: Math.min(digitRange[1], Math.max(digitRange[0], digit)) } as Bet)
      : ({ type: betType } as Bet);

  const problem =
    read.notUnderstood.length > 0
      ? `I don't understand "${read.notUnderstood.join('", "')}". Try wording it like one of the examples.`
      : !accumulator && read.conditions.some((c) => c.accumulatorOnly)
        ? "Knock-out rules only work with an Accumulator bet."
        : accumulator && !(Number.isInteger(holdTicks) && holdTicks >= 1 && holdTicks <= 200)
          ? "Hold time must be a whole number from 1 to 200 ticks."
          : null;

  const run = async (work: (feed: DerivHistory) => Promise<void>) => {
    setError(null);
    setBusy("Connecting to Deriv…");
    const feed = (feedRef.current ??= new DerivHistory());
    try {
      await work(feed);
    } catch (err: any) {
      setError(err?.message || "The test failed.");
    } finally {
      feed.close();
      setBusy(null);
    }
  };
  const progress = (loaded: number) => setBusy(`Loading prices: ${loaded.toLocaleString()}…`);
  const termsFor = async (feed: DerivHistory, market: string, b: Bet, history: MarketHistory) =>
    b.type === "accumulator" ? { offset: history.offsets[String(b.growth)] } : { payout: await feed.payout(market, b) };

  const test = () =>
    run(async (feed) => {
      let cached = cacheRef.current;
      if (!cached || cached.symbol !== symbol || cached.length !== length || Date.now() - cached.at > 5 * 60000) {
        cached = { symbol, length, at: Date.now(), history: await feed.load(symbol, length, progress) };
        cacheRef.current = cached;
      }
      const { history } = cached;
      const terms = await termsFor(feed, symbol, bet, history);
      const id = JSON.stringify([read.conditions.map((c) => c.text).sort(), symbol, bet]);
      const known = notebook.ideas.find((i) => i.id === id);
      const tried = notebook.tried + (known ? 0 : 1);
      const result = testIdea(history, read.conditions, bet, terms, tried);
      const idea: SavedIdea = { id, rule: rule.trim(), symbol, bet, testedTo: history.times[history.times.length - 1], result: summary(result) };
      save({ tried, ideas: [idea, ...notebook.ideas.filter((i) => i.id !== id)] });
      setShown({ title: `${betName(bet)} on ${marketName(symbol)}`, result, tried });
    });

  const recheck = (idea: SavedIdea) =>
    run(async (feed) => {
      const history = await feed.load(idea.symbol, 40000, progress, idea.testedTo - WARM_UP * 2 - 60);
      const terms = await termsFor(feed, idea.symbol, idea.bet, history);
      const result = testIdea(history, readRule(idea.rule).conditions, idea.bet, terms, notebook.tried, idea.testedTo);
      save({ ...notebook, ideas: notebook.ideas.map((i) => (i.id === idea.id ? { ...i, recheck: summary(result) } : i)) });
      setShown({ title: `New prices only: ${betName(idea.bet)} on ${marketName(idea.symbol)}`, result, tried: notebook.tried, newOnly: true });
    });

  const field = "w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white text-slate-800";
  const label = "block text-xs font-bold text-slate-600 mb-1";
  const card = "bg-white border border-slate-200 rounded-2xl p-4 shadow-sm";

  return (
    <div className="h-full overflow-y-auto bg-slate-50 text-slate-800 select-text">
      <div className="max-w-6xl mx-auto p-4 space-y-4 text-left">
        <div>
          <div className="text-lg font-black text-slate-900 flex items-center gap-2"><FlaskConical className="w-5 h-5" /> Strategy Lab</div>
          <p className="text-sm text-slate-600">Type an idea and test it on real Deriv prices. This page never places a trade.</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <div className={`${card} space-y-4`}>
            <div>
              <label className={label} htmlFor="lab-rule">When this happens (leave empty for "on every tick")</label>
              <textarea id="lab-rule" rows={2} value={rule} onChange={(e) => setRule(e.target.value)} className={field} placeholder="4 evens in a row and last digit is 2" />
              <p className="mt-1 text-xs text-slate-600">
                {read.conditions.length > 0 ? `AMIS reads this as: ${read.conditions.map((c) => c.text).join(", and ")}.` : read.notUnderstood.length === 0 ? "AMIS will bet whenever it can." : ""}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {EXAMPLES.map((example) => (
                  <button key={example} type="button" onClick={() => setRule(example)} className="text-xs border border-slate-300 rounded-full px-2.5 py-1 text-slate-700 hover:bg-slate-100 cursor-pointer">
                    {example}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">Join two rules with "and". Hours are GMT.</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label} htmlFor="lab-bet">Then bet on the next tick</label>
                <select id="lab-bet" value={betType} onChange={(e) => setBetType(e.target.value as Bet["type"])} className={field}>
                  {BET_TYPES.map(([type, name]) => <option key={type} value={type}>{name}</option>)}
                </select>
              </div>
              {needsDigit && "digit" in bet && (
                <div>
                  <label className={label} htmlFor="lab-digit">Digit</label>
                  <select id="lab-digit" value={bet.digit} onChange={(e) => setDigit(Number(e.target.value))} className={field}>
                    {Array.from({ length: digitRange[1] - digitRange[0] + 1 }, (_, i) => i + digitRange[0]).map((d) => <option key={d}>{d}</option>)}
                  </select>
                </div>
              )}
              {accumulator && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={label} htmlFor="lab-growth">Growth</label>
                    <select id="lab-growth" value={growth} onChange={(e) => setGrowth(Number(e.target.value))} className={field}>
                      {[0.01, 0.02, 0.03, 0.04, 0.05].map((g) => <option key={g} value={g}>{Math.round(g * 100)}%</option>)}
                    </select>
                  </div>
                  <div>
                    <label className={label} htmlFor="lab-hold">Hold (ticks)</label>
                    <input id="lab-hold" inputMode="numeric" value={hold} onChange={(e) => setHold(e.target.value)} className={field} />
                  </div>
                </div>
              )}
              <div>
                <label className={label} htmlFor="lab-market">Market</label>
                <select id="lab-market" value={symbol} onChange={(e) => setSymbol(e.target.value)} className={field}>
                  {MARKETS.map(([s, name]) => <option key={s} value={s}>{name}</option>)}
                </select>
              </div>
              <div>
                <label className={label} htmlFor="lab-length">Past prices to use</label>
                <select id="lab-length" value={length} onChange={(e) => setLength(Number(e.target.value))} className={field}>
                  {LENGTHS.map((n) => <option key={n} value={n}>{n.toLocaleString()}</option>)}
                </select>
              </div>
            </div>

            {(problem || error) && <p role="alert" className="text-sm text-rose-700">{problem ?? error}</p>}
            <button type="button" onClick={test} disabled={!!busy || !!problem} className="w-full bg-[#f0b90b] text-slate-900 font-black text-sm rounded-xl py-3 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed">
              {busy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              {busy ?? "Test this idea"}
            </button>
          </div>

          <div className={`${card} space-y-4`}>
            {!shown ? (
              <p className="text-sm text-slate-500 py-10 text-center">Your result will show here.</p>
            ) : (
              <>
                <div className="text-sm font-bold text-slate-700">{shown.title}</div>
                <div className={`border rounded-xl p-3 ${VERDICTS[shown.result.verdict].box}`}>
                  <div className="font-black text-base">{VERDICTS[shown.result.verdict].title}</div>
                  <div className="text-sm mt-1">
                    {shown.result.all.trades === 0
                      ? "It never came up in these prices."
                      : `Average ${money(shown.result.all.average)} for every $100 staked, over ${shown.result.all.trades.toLocaleString()} trades.`}
                    {shown.result.verdict === "too-few" && ` At least ${MIN_TRADES} trades are needed. ${shown.newOnly ? "Wait longer and check again." : "Use more prices, or a rule that comes up more often."}`}
                  </div>
                </div>
                {shown.result.all.trades > 0 && (
                  <>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-xs text-slate-500 text-right"><th className="text-left py-1">Prices</th><th>Trades</th><th>Won</th><th>Per $100</th></tr>
                      </thead>
                      <tbody>
                        {([["All", shown.result.all], ["First 60%", shown.result.first], ["Last 40%", shown.result.later]] as const).map(([name, part]) => (
                          <tr key={name} className="border-t border-slate-200 text-right font-mono">
                            <td className="text-left py-1.5 font-sans">{name}</td>
                            <td>{part.trades.toLocaleString()}</td>
                            <td>{part.trades ? percent(part.winRate) : "–"}</td>
                            <td className={part.average < 0 ? "text-rose-700" : "text-emerald-700"}>{part.trades ? money(part.average) : "–"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="text-xs text-slate-600">
                      To break even it must win {percent(shown.result.breakEven)}. Allowing for luck, the real average is somewhere between {money(shown.result.low)} and {money(shown.result.high)} per $100.
                      {shown.tried > 1 && ` You have tried ${shown.tried} ideas, and the more you try, the more likely one looks good by luck, so the test gets stricter each time.`}
                    </p>
                    <MoneyLine result={shown.result} />
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {notebook.ideas.length > 0 && (
          <div className={card}>
            <div className="text-sm font-black text-slate-800">Your ideas</div>
            <p className="text-xs text-slate-500 mb-2">"Check new prices" uses only prices that came after your first test. That is the fairest test: wait a few hours before you press it.</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-slate-500 text-left"><th className="py-1 pr-3">Idea</th><th className="pr-3">First test</th><th className="pr-3">New prices</th><th /></tr></thead>
                <tbody>
                  {notebook.ideas.map((idea) => (
                    <tr key={idea.id} className="border-t border-slate-200 align-top">
                      <td className="py-2 pr-3"><b>{idea.rule || "Every tick"}</b><div className="text-xs text-slate-500">{betName(idea.bet)}, {marketName(idea.symbol)}</div></td>
                      {[idea.result, idea.recheck].map((r, i) => (
                        <td key={i} className="py-2 pr-3 whitespace-nowrap">
                          {r ? <>{r.trades ? `${money(r.average)} per $100` : "No trades"}<div className="text-xs text-slate-500">{r.trades.toLocaleString()} trades, {{ loses: "loses", unclear: "not proven", promising: "promising", "too-few": "too few" }[r.verdict]}</div></> : <span className="text-slate-400">Not checked</span>}
                        </td>
                      ))}
                      <td className="py-2 whitespace-nowrap text-right">
                        <button type="button" disabled={!!busy} onClick={() => recheck(idea)} className="text-xs font-bold border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-700 disabled:opacity-50 cursor-pointer">Check new prices</button>
                        <button type="button" disabled={!!busy} aria-label="Remove this idea" onClick={() => save({ ...notebook, ideas: notebook.ideas.filter((i) => i.id !== idea.id) })} className="ml-2 p-1.5 text-slate-500 disabled:opacity-50 cursor-pointer"><Trash2 className="w-4 h-4 inline" /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
