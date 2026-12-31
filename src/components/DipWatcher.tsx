import React, { useCallback, useEffect, useState } from "react";
import { Eye, RefreshCw } from "lucide-react";
import { DIP_LEVEL, ENOUGH_TRADES, PAST, scoreDips, type DipState, type DipTrade } from "../utils/dipWatch";
import type { DipAnswer } from "../dipApi";

const REFRESH_MS = 15 * 60000;

const STATES: Record<DipState, { text: string; style: string }> = {
  waiting: { text: "Waiting for a dip", style: "bg-slate-100 text-slate-700" },
  falling: { text: "Not rising, so no buying", style: "bg-slate-100 text-slate-700" },
  "buy-next": { text: "Dip: would buy at the next open", style: "bg-emerald-100 text-emerald-800" },
  holding: { text: "Would be holding", style: "bg-sky-100 text-sky-800" },
  "sell-next": { text: "Bounced: would sell at the next open", style: "bg-amber-100 text-amber-900" },
};

const date = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const price = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 0 });
const percent = (value: number) => `${value < 0 ? "-" : "+"}${Math.abs(value * 100).toFixed(2)}%`;
const colour = (value: number) => (value < 0 ? "text-rose-700" : "text-emerald-700");

export function DipWatcher() {
  const [data, setData] = useState<{ from: string; markets: DipAnswer[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const answer = await (await fetch("/api/dips")).json();
      if (!answer.success) throw new Error(answer.error);
      setData(answer);
      setError(null);
    } catch {
      setError("AMIS could not check the prices. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const names = new Map((data?.markets ?? []).map((m) => [m.id, m.name]));
  const closed = (data?.markets ?? []).flatMap((m) => m.report?.trades ?? []);
  const open = (data?.markets ?? []).flatMap((m) => m.report?.open ?? []);
  const score = scoreDips(closed.filter((t) => t.isNew));
  const missing = (data?.markets ?? []).filter((m) => m.error).length;
  const rows: DipTrade[] = [...open, ...closed.sort((a, b) => b.bought.localeCompare(a.bought))];
  const card = "bg-white border border-slate-200 rounded-2xl p-4 shadow-sm";

  return (
    <div className="h-full overflow-y-auto bg-slate-50 text-slate-800 select-text">
      <div className="max-w-6xl mx-auto p-4 space-y-4 text-left">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-lg font-black text-slate-900 flex items-center gap-2"><Eye className="w-5 h-5" /> Dip Watcher</div>
            <p className="text-sm text-slate-600">Watches six share indices and works out what buying their sharp dips would have made. This page never places a trade.</p>
          </div>
          <button type="button" onClick={load} disabled={busy} className="text-sm font-bold border border-slate-300 bg-white rounded-lg px-3 py-2 text-slate-700 flex items-center gap-2 disabled:opacity-50 cursor-pointer">
            <RefreshCw className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>

        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        {!data && !error && <p className={`${card} text-sm text-slate-500 text-center py-10`}>Loading prices…</p>}

        {data && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className={card}>
                <div className="text-sm font-black text-slate-800">New trades since {date(data.from)}</div>
                {score.trades === 0 ? (
                  <p className="mt-2 text-sm text-slate-600">None finished yet. Expect about 4 a month across the six indices, often several at once.</p>
                ) : (
                  <>
                    <div className={`mt-1 text-2xl font-black ${colour(score.average)}`}>{percent(score.average)} <span className="text-sm font-bold text-slate-600">average per trade</span></div>
                    <p className="text-sm text-slate-600">{score.trades} finished, {Math.round(score.won * 100)}% won.</p>
                    <p className="mt-1 text-sm text-slate-600">
                      {score.trades < ENOUGH_TRADES
                        ? `Too few to judge: wait for at least ${ENOUGH_TRADES}.`
                        : `Allowing for luck, the real average is somewhere between ${percent(score.low)} and ${percent(score.high)}.`}
                    </p>
                  </>
                )}
                <p className="mt-2 text-xs text-slate-500">A gain this small takes about 10 years of new trades to prove. A rule that clearly loses shows up sooner.</p>
              </div>
              <div className={card}>
                <div className="text-sm font-black text-slate-800">Past test, 2009 to 2026</div>
                <div className={`mt-1 text-2xl font-black ${colour(PAST.average)}`}>{percent(PAST.average)} <span className="text-sm font-bold text-slate-600">average per trade</span></div>
                <p className="text-sm text-slate-600">{PAST.trades} trades, {Math.round(PAST.won * 100)}% won. Not proven: it was the best of 12 ideas, and the best of many can look good by luck. It was also not clearly better than just holding shares.</p>
              </div>
            </div>

            <div className={card}>
              <div className="text-sm font-black text-slate-800 mb-1">Now</div>
              {missing > 0 && <p className="text-sm text-rose-700 mb-1">Prices for {missing} of the {data.markets.length} indices could not be loaded, so their trades are missing below.</p>}
              <div className="divide-y divide-slate-200">
                {data.markets.map(({ id, name, report }) => (
                  <div key={id} className="py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <div>
                      <div className="font-bold text-sm">{name}</div>
                      {report && <div className="text-xs text-slate-500">{price(report.price)} on {date(report.day)}</div>}
                    </div>
                    {report ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-xs text-slate-500">Dip level {report.dip.toFixed(0)}</span>
                        <span className={`text-xs font-bold rounded-full px-2.5 py-1 ${STATES[report.state].style}`}>{STATES[report.state].text}</span>
                      </div>
                    ) : <span className="text-xs text-rose-700">Prices could not be loaded</span>}
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">
                It buys when the dip level closes under {DIP_LEVEL} while the price is above its 200-day average, and sells after a close above the 5-day average. The dip level (RSI over 2 days) runs from 0 to 100.
              </p>
            </div>

            <div className={card}>
              <div className="text-sm font-black text-slate-800">Trades</div>
              <p className="text-xs text-slate-500 mb-2">
                Only the ones marked New count above: the others came before the watch started. Results are after an estimated spread and a guessed overnight charge of 7% a year.
              </p>
              {rows.length === 0 ? <p className="text-sm text-slate-500 py-4 text-center">No trades yet.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead><tr className="text-xs text-slate-500 text-left"><th className="py-1 pr-3">Index</th><th className="pr-3">Bought</th><th className="pr-3">Sold</th><th className="text-right">Result</th></tr></thead>
                    <tbody>
                      {rows.map((t) => (
                        <tr key={`${t.market}-${t.bought}`} className="border-t border-slate-200 align-top">
                          <td className="py-2 pr-3 font-bold">{names.get(t.market)}{t.isNew && <span className="ml-2 text-xs bg-sky-100 text-sky-800 rounded-full px-2 py-0.5">New</span>}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{date(t.bought)}<div className="text-xs text-slate-500">at {price(t.boughtAt)}</div></td>
                          <td className="py-2 pr-3 whitespace-nowrap">{t.sold ? <>{date(t.sold)}<div className="text-xs text-slate-500">at {price(t.soldAt!)}</div></> : "Still open"}</td>
                          <td className={`py-2 text-right font-mono ${colour(t.result)}`}>{percent(t.result)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
