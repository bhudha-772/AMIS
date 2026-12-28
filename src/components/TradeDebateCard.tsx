import React, { useState } from "react";
import { Check, Scale, X } from "lucide-react";
import { describeOpinion, STRATEGIES_TESTED } from "../utils/quantStrategies";
import { MIN_FOR_SHARE, VOTES_NEEDED, type Debate } from "../utils/tradeDebate";

/** Remembers, per page, whether the debate must approve trades. On unless switched off. */
export function useDebateSwitch(page: "mt5" | "higher-lower" | "accumulator"): [boolean, (on: boolean) => void] {
  const key = `amis_debate_${page}`;
  const [on, setOn] = useState(() => localStorage.getItem(key) !== "off");
  return [on, (next) => {
    localStorage.setItem(key, next ? "on" : "off");
    setOn(next);
  }];
}

const LIGHT = {
  card: "bg-white border-slate-200 text-slate-800", soft: "text-slate-500", box: "bg-slate-50 border-slate-200",
  good: "text-emerald-700", bad: "text-rose-700", off: "bg-slate-300",
};
const DARK = {
  card: "bg-[#0d1117] border-[#30363d] text-[#c9d1d9]", soft: "text-[#8b949e]", box: "bg-[#161b22] border-[#30363d]",
  good: "text-[#3fb950]", bad: "text-[#f85149]", off: "bg-[#30363d]",
};

interface Props {
  on: boolean;
  setOn: (on: boolean) => void;
  debate: Debate | null;
  /** What it is doing right now, or why the last debate could not run. */
  status?: string;
  dark?: boolean;
  /** Results so far, or anything else to say under the debate. */
  children?: React.ReactNode;
}

export function TradeDebateCard({ on, setOn, debate, status, dark, children }: Props) {
  const c = dark ? DARK : LIGHT;
  const args = debate?.arguments;
  const share = args ? Math.round(args.forShare) : 0;
  const lists: [string, string[], string][] = args ? [["For", args.for, c.good], ["Against", args.against, c.bad]] : [];
  return (
    <section className={`rounded-2xl border p-4 space-y-3 text-left font-sans text-xs ${c.card}`} aria-label="Trade debate">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <Scale className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <div className="text-sm font-bold">Trade debate</div>
            <div className={c.soft}>
              {on ? "The autopilot only trades what the debate approves." : "Off: the autopilot trades without a debate."}
            </div>
          </div>
        </div>
        <button
          type="button" role="switch" aria-checked={on} aria-label="Trade debate" onClick={() => setOn(!on)}
          className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer shrink-0 ${on ? "bg-emerald-500" : c.off}`}
        >
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform ${on ? "translate-x-5" : ""}`} />
        </button>
      </div>

      {status && <div role="status" className={c.soft}>{status}</div>}
      {!debate && !status && <div className={c.soft}>No debate yet. It runs when the autopilot finds a trade.</div>}

      {debate && (
        <>
          <div className={`rounded-xl border p-3 ${c.box}`}>
            <div className={`text-sm font-bold ${debate.approved ? c.good : c.bad}`}>
              {debate.approved ? "Approved" : "Stopped"}: {debate.side.toLowerCase()} {debate.symbol}
              <span className={`ml-2 text-xs font-normal ${c.soft}`}>{new Date(debate.at).toLocaleTimeString()}</span>
            </div>
            <div className="mt-1 break-words">{debate.reason}</div>
          </div>

          {args ? (
            <div className="space-y-2">
              <div className="flex justify-between font-bold">
                <span className={c.good}>For {share}%</span>
                <span className={c.soft}>needs {MIN_FOR_SHARE}%</span>
                <span className={c.bad}>Against {100 - share}%</span>
              </div>
              <div className="h-2 rounded-full overflow-hidden bg-rose-500">
                <div className="h-full bg-emerald-500" style={{ width: `${share}%` }} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {lists.map(([title, points, colour]) => (
                  <div key={title} className="min-w-0">
                    <div className={`font-bold ${colour}`}>{title}</div>
                    <ul className="list-disc pl-4 space-y-1 break-words">
                      {points.map((p, i) => <li key={i}>{p}</li>)}
                      {points.length === 0 && <li className={c.soft}>Nothing</li>}
                    </ul>
                  </div>
                ))}
              </div>
              {args.judge && <div className="break-words"><b>Judge:</b> {args.judge}</div>}
            </div>
          ) : (
            <div className={c.soft}>There was no argument: the checks below had already stopped it, or the AI did not answer.</div>
          )}

          <div className="space-y-1">
            <div className="font-bold">Risk votes ({VOTES_NEEDED} of {debate.votes.length} needed)</div>
            {debate.votes.map((v) => (
              <div key={v.name} className="flex items-start gap-1.5">
                {v.yes ? <Check aria-label="yes" className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${c.good}`} /> : <X aria-label="no" className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${c.bad}`} />}
                <span><b>{v.name}:</b> {v.reason}</span>
              </div>
            ))}
          </div>

          <div>
            <b>Replay:</b> {debate.replay.trades} trades on {debate.replay.what}.
            {debate.replay.trades > 0 && ` Won ${((debate.replay.wins / debate.replay.trades) * 100).toFixed(1)}%, needs about ${(debate.replay.breakEven * 100).toFixed(1)}%.`}
          </div>

          {debate.stuck && <div><b>Who is stuck:</b> {debate.stuck}</div>}

          {!!debate.strategies?.length && (
            <div className="space-y-1">
              <div className="font-bold">Quant strategies</div>
              <div className={c.soft}>{STRATEGIES_TESTED}</div>
              {debate.strategies.filter((o) => o.says !== "nothing").map((o) => (
                <div key={o.name} title={o.idea}>{describeOpinion(o)}</div>
              ))}
              <div className={c.soft}>
                No view right now: {debate.strategies.filter((o) => o.says === "nothing").map((o) => o.name).join(", ") || "none"}.
              </div>
            </div>
          )}
        </>
      )}
      {children && <div className={c.soft}>{children}</div>}
    </section>
  );
}
