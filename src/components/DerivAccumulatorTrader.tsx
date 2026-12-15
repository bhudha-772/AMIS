import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  RefreshCw,
  Key,
  LogOut,
  Clock,
  Zap,
  Activity,
  Coins,
  Sliders,
  X,
  BookOpen,
} from "lucide-react";
import { DERIV_PUBLIC_WS_URL } from "../config/derivConfig";
import { closeWebSocketGracefully } from "../utils/closeWebSocketGracefully";
import {
  fetchOptionsAccounts,
  requestAccountOtpUrl,
  redactDerivUrl,
} from "../utils/derivOptionsApi";

interface DerivAsset {
  name: string;
  symbol: string;
  category: "Volatility Indices" | "Daily Reset Indices";
}

// Deriv synthetic indices that support Accumulator (ACCU) contracts.
// RDBULL/RDBEAR (Daily Reset Indices) were previously listed here but Deriv's
// own ebook states Accumulators are volatility-indices-only - confirmed live
// by querying a real proposal for RDBEAR, which Deriv rejects outright with
// "TradingDurationNotAllowed". Removed rather than letting a user hit that
// error from a UI option that was never actually valid.
const SUPPORTED_ASSETS: DerivAsset[] = [
  { symbol: "R_50", name: "Volatility 50 Index", category: "Volatility Indices" },
  { symbol: "R_100", name: "Volatility 100 Index", category: "Volatility Indices" },
  { symbol: "R_10", name: "Volatility 10 Index", category: "Volatility Indices" },
  { symbol: "R_25", name: "Volatility 25 Index", category: "Volatility Indices" },
  { symbol: "R_75", name: "Volatility 75 Index", category: "Volatility Indices" },
  { symbol: "1HZ100V", name: "Volatility 100 (1s) Index", category: "Volatility Indices" },
  { symbol: "1HZ10V", name: "Volatility 10 (1s) Index", category: "Volatility Indices" },
  { symbol: "1HZ25V", name: "Volatility 25 (1s) Index", category: "Volatility Indices" },
  { symbol: "1HZ50V", name: "Volatility 50 (1s) Index", category: "Volatility Indices" },
  { symbol: "1HZ75V", name: "Volatility 75 (1s) Index", category: "Volatility Indices" },
];

// Deriv authoritative pip-size map per symbol.
const ASSET_PIP_SIZES: Record<string, number> = {
  "1HZ100V": 2,
  "1HZ10V": 2,
  "1HZ25V": 2,
  "1HZ50V": 2,
  "1HZ75V": 2,
  R_10: 3,
  R_25: 3,
  R_50: 4,
  R_75: 2,
  R_100: 2,
  RDBULL: 2,
  RDBEAR: 2,
};

interface DerivTick {
  ask: number;
  bid: number;
  epoch: number;
  id: string;
  pip_size: number;
  quote: number;
  symbol: string;
}

// Accumulator (ACCU) proposal returned by the API.
interface AccumulatorProposal {
  id: string;
  ask_price: number;
  payout: number;
  spot: number;
  maxPayout: number;
  maxTicks: number;
  barrierPercentage: string;
  highBarrier: string;
  lowBarrier: string;
  // Deriv's own real, observed survival-tick distribution for the last ~100
  // actual contracts on this exact symbol+growth-rate combination - returned
  // directly on the proposal, live. This is the ground truth the autopilot
  // strategy is built on (see computeAccuStrategyStats below), not an
  // invented indicator.
  ticksStayedIn: number[];
}

// A live accumulator position (from proposal_open_contract updates).
interface OpenAccuContract {
  contractId: number;
  symbol: string;
  growthRate: number;
  stake: number;
  entrySpot: number;
  currentSpot: number;
  entryTime: number;
  profit: number;
  profitPct: number;
  is_valid_to_sell: number;
  is_sold: number;
  is_expired: number;
  status: string;
  current_tick: number;
}

const GROWTH_RATES = [0.01, 0.02, 0.03, 0.04, 0.05];

// Growth rates the autopilot strategy actually supports, per request.
const AUTOPILOT_GROWTH_RATES = [0.01, 0.02] as const;
// Require at least this many real historical samples before trusting the
// survival-rate estimate at all - Deriv returns up to ~100. Raised from 20:
// live-confirmed (see below) that n=20-99 windows routinely overstated
// survival relative to Deriv's full ~100-sample history for the same quote.
const AUTOPILOT_MIN_SAMPLES = 50;
// Auto-pause after this many consecutive real losses, same spirit as the
// Higher/Lower Martingale streak cap - protects capital on an unexpected
// regime shift rather than assuming the historical odds still hold forever.
const AUTOPILOT_MAX_CONSECUTIVE_LOSSES = 5;
// Risk-management conventions pulled from real research (Deriv's own guide +
// independent strategy writeups) - these don't create positive EV, they just
// bound variance/ruin. Default to the middle of each researched range.
const DEFAULT_BANKROLL_PCT = 1.5; // researched range: 1-2% of balance per trade
const DEFAULT_SESSION_PROFIT_LOCK_PCT = 8; // researched range: 5-10% of session-start balance
const DEFAULT_SESSION_STOP_LOSS_PCT = 17.5; // researched range: 15-20% of session-start balance
// Don't search hold-lengths past this many ticks - past this point so few
// historical contracts survive that any apparent edge is just noise.
const MAX_HOLD_TICKS_SEARCHED = 15;
// Statistical confidence for the Wilson lower-bound on survival probability.
// Deriv's own ~100-sample history is itself a noisy estimate - trusting the
// raw point estimate, or searching many candidate hold-lengths and picking
// whichever looks best, manufactures a fake edge by chance. Raised from 90%
// (z=1.2816) to 99% (z=2.3263) one-sided: live-confirmed that at 90%
// confidence with the old $0.015/unit-stake EV margin, EVERY supported
// symbol's "favorable" call vanished under this stricter bar at the same
// instant - the apparent edges were sampling noise, not a real one, and the
// payout asymmetry (full-stake loss vs. a few cents of profit) means even a
// small overestimate of survival turns a "high win rate" into a net loser.
const WILSON_Z = 2.3263;
// Require the Wilson-adjusted EV to clear this fraction of stake before
// treating it as a real edge rather than noise sitting near zero. Raised
// from 0.15% - a thin edge that size is wiped out by being wrong about
// survival by a fraction of a percent, which is exactly what full-stake-loss
// vs. tiny-profit payouts are least forgiving of.
const MIN_EV_MARGIN_FRACTION = 0.01;
// Live-regime safety gate: Deriv's `ticks_stayed_in` sample is Deriv's own
// history for this symbol+rate, but it's backward-looking - it can't see a
// volatility spike happening right now. Confirmed live (R_75, both growth
// rates): the model called it "favorable" off historical data while the
// market's actual last-20-tick swing had ALREADY exceeded the width of the
// barrier currently being quoted - i.e. exactly the condition the user
// reported ("entering trades when the barriers are crossed literally").
// Require the largest recent tick-to-tick move to stay comfortably (10%+
// margin) inside the current barrier width before trusting the historical
// stats at all, regardless of how good the EV looks on paper.
const VOL_GATE_LOOKBACK_TICKS = 20;
const VOL_GATE_MAX_RATIO = 0.9;
// After any buy attempt (success OR failure), wait this long before the
// evaluate effect will act on a new proposal again. Without this, a failed
// buy (e.g. the quoted proposal went stale) frees `isBuying` immediately,
// and the very next one-shot proposal re-triggers another instant buy -
// "prediction after prediction after prediction" with no real pause to
// re-analyze, and extra request volume on a connection that may already be
// under load.
const BUY_RETRY_COOLDOWN_MS = 6000;
// NOTE: a fixed-dollar take-profit cap was tried and reverted - confirmed
// live that it made every one of the 10 supported symbols unfavorable at
// once, because the real edges that exist right now specifically depend on
// holding 2+ ticks (survival stays ~98%+ for one extra tick, which roughly
// doubles the payout for almost no added risk). Capping the payout without
// also reducing the hold-length requirement removes the reward that made
// the longer hold worth it, with nothing to replace it. Left uncapped: the
// model picks whichever hold-length has the best real expected value.

function wilsonLowerBound(successes: number, n: number, z: number = WILSON_Z): number {
  if (n === 0) return 0;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const center = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (center - margin) / denom);
}

// See VOL_GATE_MAX_RATIO above for why this exists: the historical survival
// stats are blind to a volatility spike happening right now. `spot`/barriers
// come straight off the live proposal (not a derived display value), so this
// always reflects the exact quote being evaluated.
function computeVolatilityGate(
  recentTicks: number[],
  highBarrier: number,
  lowBarrier: number,
  spot: number,
): { safe: boolean; volRatio: number } {
  if (!Number.isFinite(highBarrier) || !Number.isFinite(lowBarrier) || !spot) {
    return { safe: false, volRatio: Infinity };
  }
  const barrierHalfWidthPct = ((highBarrier - lowBarrier) / 2 / spot) * 100;
  const window = recentTicks.slice(-VOL_GATE_LOOKBACK_TICKS);
  if (window.length < 2 || barrierHalfWidthPct <= 0) {
    return { safe: false, volRatio: Infinity };
  }
  let maxMovePct = 0;
  for (let i = 1; i < window.length; i++) {
    const movePct = Math.abs((window[i] - window[i - 1]) / window[i - 1]) * 100;
    if (movePct > maxMovePct) maxMovePct = movePct;
  }
  const volRatio = maxMovePct / barrierHalfWidthPct;
  return { safe: volRatio < VOL_GATE_MAX_RATIO, volRatio };
}

// Core strategy logic: Deriv's own proposal response includes the real,
// observed tick-survival distribution for roughly the last 100 actual
// contracts on this exact symbol+growth-rate (`ticks_stayed_in`). Rather than
// assuming "bail at the very first tick of profit" is optimal - tested and
// found to be at best break-even and often slightly negative once sampling
// uncertainty is accounted for - this searches a small range of hold-lengths
// (k ticks) and picks whichever has the best statistically-conservative EV,
// using a Wilson lower-bound survival estimate (not the raw point estimate)
// so a thin apparent edge that's really just small-sample noise gets
// correctly rejected rather than traded on.
function computeAccuStrategyStats(
  ticksStayedIn: number[],
  growthRate: number,
  stake: number,
) {
  const n = ticksStayedIn.length;
  if (n === 0) {
    return {
      sampleSize: 0,
      bestHoldTicks: 0,
      rawSurvivalAtHold: 0,
      wilsonSurvivalAtHold: 0,
      targetProfitDollar: 0,
      ev: 0,
      favorable: false,
    };
  }
  const maxK = Math.min(MAX_HOLD_TICKS_SEARCHED, Math.max(...ticksStayedIn, 1));
  let best: {
    k: number;
    rawSurvival: number;
    wilsonSurvival: number;
    targetProfit: number;
    ev: number;
  } | null = null;
  for (let k = 1; k <= maxK; k++) {
    const targetProfit = stake * (Math.pow(1 + growthRate, k) - 1);
    const survived = ticksStayedIn.filter((t) => t >= k).length;
    const wilsonSurvival = wilsonLowerBound(survived, n);
    const ev = wilsonSurvival * targetProfit - (1 - wilsonSurvival) * stake;
    if (!best || ev > best.ev) {
      best = { k, rawSurvival: survived / n, wilsonSurvival, targetProfit, ev };
    }
  }
  const ev = best?.ev ?? -Infinity;
  const favorable = n >= AUTOPILOT_MIN_SAMPLES && ev > stake * MIN_EV_MARGIN_FRACTION;
  return {
    sampleSize: n,
    bestHoldTicks: best?.k ?? 0,
    rawSurvivalAtHold: best?.rawSurvival ?? 0,
    wilsonSurvivalAtHold: best?.wilsonSurvival ?? 0,
    targetProfitDollar: best?.targetProfit ?? 0,
    ev: best?.ev ?? 0,
    favorable,
  };
}

interface Toast {
  id: number;
  message: string;
}

// One observe -> decide (-> act -> settle) cycle of the autopilot, kept for
// the visible reasoning trace.
interface AutopilotLogEntry {
  id: number;
  time: number;
  sampleSize: number;
  bestHoldTicks: number;
  wilsonSurvivalAtHold: number;
  targetProfitDollar: number;
  ev: number;
  decision: "entered" | "held";
  volRatio: number;
  contractId?: number;
  outcome?: "win" | "loss";
  outcomeProfit?: number;
}


export function DerivAccumulatorTrader() {
  // --- Auth / tokens (same flow as Rise & Fall) ---
  // SECURITY: this used to default to a hardcoded, real-looking PAT (and the
  // SAME one for both demo and real accounts) - already committed and pushed
  // to the repo's git history. Revoke that token on Deriv's dashboard if it's
  // still live. Every other trader component defaults to "" and reads from
  // localStorage; this one should too.
  const [demoToken, setDemoToken] = useState<string>(
    () => localStorage.getItem("deriv_demo_token") || "",
  );
  const [realToken, setRealToken] = useState<string>(
    () => localStorage.getItem("deriv_real_token") || "",
  );
  const [activeAccountType, setActiveAccountType] = useState<"demo" | "real">(
    () =>
      (localStorage.getItem("deriv_active_account_type") as "demo" | "real") || "demo",
  );

  const [demoAuthInfo, setDemoAuthInfo] = useState<{
    balance: number;
    currency: string;
    email: string;
    fullname: string;
    is_virtual: number;
    loginid: string;
    scopes: string[];
  } | null>(() => {
    const saved = localStorage.getItem("deriv_demo_auth_info");
    return saved ? JSON.parse(saved) : null;
  });

  const [realAuthInfo, setRealAuthInfo] = useState<{
    balance: number;
    currency: string;
    email: string;
    fullname: string;
    is_virtual: number;
    loginid: string;
    scopes: string[];
  } | null>(() => {
    const saved = localStorage.getItem("deriv_real_auth_info");
    return saved ? JSON.parse(saved) : null;
  });

  const [demoInput, setDemoInput] = useState<string>("");
  const [realInput, setRealInput] = useState<string>("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState<boolean>(false);
  const [showTokenSettings, setShowTokenSettings] = useState<boolean>(false);
  const [isJournalOpen, setIsJournalOpen] = useState<boolean>(false);

  // Persist seeded/provided PAT so the trading socket can mint an OTP session.
  useEffect(() => {
    if (demoToken) localStorage.setItem("deriv_demo_token", demoToken);
  }, [demoToken]);
  useEffect(() => {
    if (realToken) localStorage.setItem("deriv_real_token", realToken);
  }, [realToken]);

  const derivToken = activeAccountType === "demo" ? demoToken : realToken;
  const authInfo = activeAccountType === "demo" ? demoAuthInfo : realAuthInfo;

  const [sandboxBalance, setSandboxBalance] = useState<number>(() => {
    const saved = localStorage.getItem("deriv_sandbox_balance");
    return saved ? Number(saved) : 10000.0;
  });

  useEffect(() => {
    localStorage.setItem("deriv_sandbox_balance", String(sandboxBalance));
  }, [sandboxBalance]);

  const balance = authInfo ? Number(authInfo.balance) : sandboxBalance;

  // --- Market & trade inputs ---
  const [activeAsset, setActiveAsset] = useState<DerivAsset>(SUPPORTED_ASSETS[0]);
  const [showAssetDropdown, setShowAssetDropdown] = useState<boolean>(false);
  const [lastTick, setLastTick] = useState<DerivTick | null>(null);

  const [stake, setStake] = useState<number>(10.0);
  const [growthRate, setGrowthRate] = useState<number>(0.01);
  const [takeProfit, setTakeProfit] = useState<string>("");

  // --- Bankroll-% staking + session profit-lock/stop-loss: risk management,
  // not an edge generator. Bounds variance/ruin regardless of whether any
  // given strategy has real EV. ---
  const [useBankrollStaking, setUseBankrollStaking] = useState<boolean>(false);
  const [bankrollPct, setBankrollPct] = useState<number>(DEFAULT_BANKROLL_PCT);
  const [sessionProfitLockPct, setSessionProfitLockPct] = useState<number>(DEFAULT_SESSION_PROFIT_LOCK_PCT);
  const [sessionStopLossPct, setSessionStopLossPct] = useState<number>(DEFAULT_SESSION_STOP_LOSS_PCT);
  const [sessionStartBalance, setSessionStartBalance] = useState<number | null>(null);
  const [sessionHaltReason, setSessionHaltReason] = useState<"profit_lock" | "stop_loss" | null>(null);

  // --- Autopilot: sell-at-first-profit strategy, gated on Deriv's own real
  // survival-tick data (see computeAccuStrategyStats) ---
  const [autoPilotEnabled, setAutoPilotEnabled] = useState<boolean>(false);
  const [autoPilotGrowthRate, setAutoPilotGrowthRate] = useState<0.01 | 0.02>(0.01);
  const [autoPilotLastCheck, setAutoPilotLastCheck] = useState<ReturnType<typeof computeAccuStrategyStats> | null>(null);
  const [autoPilotVolGate, setAutoPilotVolGate] = useState<{ safe: boolean; volRatio: number } | null>(null);
  const [autoPilotConsecutiveLosses, setAutoPilotConsecutiveLosses] = useState<number>(0);
  // Visible reasoning trace: one entry per observe-decide cycle, so the
  // actual analysis (sample size, chosen hold length, survival estimate, EV)
  // is on screen rather than hidden in the console. Entries that result in a
  // real buy get their outcome filled in once the contract settles - a real,
  // transparent record of predicted vs. actual, not a cosmetic "learning" UI.
  const [autoPilotLog, setAutoPilotLog] = useState<AutopilotLogEntry[]>([]);
  // Cross-market scan: the autopilot only ever gets to analyze whichever
  // single symbol happens to be charted via the normal poller. Confirmed
  // live that a given symbol can easily show negative EV while OTHER
  // supported symbols, same instant, show a real positive edge - so
  // "trade automatically by itself" requires scanning all of them, not
  // waiting for the user to manually find the right one.
  const [scanResults, setScanResults] = useState<Record<string, ReturnType<typeof computeAccuStrategyStats>>>({});
  const lastSwitchAtRef = useRef<number>(0);
  const autoPilotLogIdRef = useRef(0);
  const pendingAutoPilotLogIdRef = useRef<number | null>(null);
  // Mirrors autoPilotLog so the WS onmessage closure (set up once) can read
  // the current log without a stale snapshot - same reason stakeRef/growthRateRef exist.
  const autoPilotLogRef = useRef<AutopilotLogEntry[]>([]);
  useEffect(() => {
    autoPilotLogRef.current = autoPilotLog;
  }, [autoPilotLog]);
  const autoPilotEvaluatedProposalIdRef = useRef<string | null>(null);
  const lastBuyAttemptAtRef = useRef<number>(0);
  const autoPilotEnabledRef = useRef<boolean>(false);
  useEffect(() => {
    autoPilotEnabledRef.current = autoPilotEnabled;
  }, [autoPilotEnabled]);

  // --- Live stream + trading state ---
  const [tickHistory, setTickHistory] = useState<number[]>([]);
  const [wsStatus, setWsStatus] =
    useState<"connecting" | "connected" | "disconnected">("disconnected");
  const [isWsAuthorized, setIsWsAuthorized] = useState<boolean>(false);
  const [reconnectTrigger, setReconnectTrigger] = useState<number>(0);

  const [proposal, setProposal] = useState<AccumulatorProposal | null>(null);
  const [openContract, setOpenContract] = useState<OpenAccuContract | null>(null);
  const [closedContracts, setClosedContracts] = useState<OpenAccuContract[]>([]);
  const [isBuying, setIsBuying] = useState<boolean>(false);
  const [isClosing, setIsClosing] = useState<boolean>(false);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef<number>(0);

  const addToast = useCallback((message: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  // --- Refs the socket effect reads so it never needs to re-run on input changes ---
  const activeAssetRef = useRef<DerivAsset>(activeAsset);
  useEffect(() => {
    activeAssetRef.current = activeAsset;
  }, [activeAsset]);
  // When bankroll-% staking is on, the effective stake tracks the live
  // balance instead of a flat dollar amount - recomputed any time balance,
  // the flat stake, or the mode/percentage changes.
  const bankrollStake = useBankrollStaking
    ? Math.max(1, Math.round(balance * (bankrollPct / 100) * 100) / 100)
    : stake;

  // Calibrated-sizing: scale that stake by measured hit rate vs. the
  // strategy's own assumed win rate (Wilson survival estimate) from the
  // prediction ledger (see src/utils/calibratedSizing.ts and
  // src/accumulatorPredictionLedger.ts). Bounded 0.25x-1.5x, and only applied
  // once enough resolved trades exist - stays at 1x (no change) before then.
  const [accuCalibration, setAccuCalibration] = useState<{ multiplier: number; applied: boolean; reason: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/accumulators/predictions?baseStake=${encodeURIComponent(String(bankrollStake))}&limit=1`);
        const data = await res.json();
        if (!cancelled && data?.success && data.sizing) {
          setAccuCalibration({ multiplier: data.sizing.multiplier, applied: data.sizing.applied, reason: data.sizing.reason });
        }
      } catch {
        // Non-fatal - calibration just stays at its last known value / 1x.
      }
    };
    poll();
    const id = setInterval(poll, 60000);
    return () => { cancelled = true; clearInterval(id); };
  }, [bankrollStake]);

  const effectiveStake = accuCalibration?.applied
    ? Math.max(1, Math.round(bankrollStake * accuCalibration.multiplier * 100) / 100)
    : bankrollStake;
  const stakeRef = useRef<number>(effectiveStake);
  useEffect(() => {
    if (accuCalibration?.applied && effectiveStake !== bankrollStake) {
      console.log(`[CALIBRATED SIZING] ${accuCalibration.reason} -> stake $${bankrollStake} adjusted to $${effectiveStake}.`);
    }
    stakeRef.current = effectiveStake;
  }, [effectiveStake, accuCalibration, bankrollStake]);
  const growthRateRef = useRef<number>(growthRate);
  useEffect(() => {
    growthRateRef.current = growthRate;
  }, [growthRate]);
  const takeProfitRef = useRef<string>(takeProfit);
  useEffect(() => {
    takeProfitRef.current = takeProfit;
  }, [takeProfit]);
  const tickHistoryRef = useRef<number[]>(tickHistory);
  useEffect(() => {
    tickHistoryRef.current = tickHistory;
  }, [tickHistory]);
  const accountTypeRef = useRef<"demo" | "real">(activeAccountType);
  useEffect(() => {
    accountTypeRef.current = activeAccountType;
  }, [activeAccountType]);
  // Mirrors isWsAuthorized so the socket effect can gate pricing without re-running.
  const isWsAuthorizedRef = useRef<boolean>(false);
  useEffect(() => {
    isWsAuthorizedRef.current = isWsAuthorized;
  }, [isWsAuthorized]);

  // Format a quote to its native decimals (no padding/truncation).
  const formatFullTickQuote = (
    quote: number | undefined | null,
    tick?: DerivTick | null,
    symbol?: string,
  ): string => {
    if (quote === undefined || quote === null || isNaN(quote)) return "---";
    if (tick && typeof tick.pip_size === "number" && tick.pip_size >= 0) {
      return quote.toFixed(tick.pip_size);
    }
    const sym = symbol || tick?.symbol || activeAssetRef.current.symbol;
    if (sym in ASSET_PIP_SIZES) {
      return quote.toFixed(ASSET_PIP_SIZES[sym]);
    }
    if (sym.includes("frx")) return quote.toFixed(5);
    const str = String(quote);
    if (str.includes(".")) {
      return quote.toFixed(str.split(".")[1].length);
    }
    return quote.toFixed(2);
  };

  // Bumped to force the socket effect to re-request a fresh ACCU proposal.
  const [proposalNonce, setProposalNonce] = useState<number>(0);


  // Reset accumulator session state on token/account change.
  useEffect(() => {
    setProposal(null);
    setOpenContract(null);
    setClosedContracts([]);
  }, [derivToken, activeAccountType]);

  // --- OTP session (pre-authenticated WS URL for live trading) ---
  const [otpWsUrl, setOtpWsUrl] = useState<string | null>(null);
  const otpMintCacheRef = useRef<{ key: string; url: string; at: number } | null>(null);

  const mintFreshOtp = async (): Promise<string | null> => {
    const token = derivToken.trim();
    if (!token) return null;
    const cacheKey = `${activeAccountType}:${token}`;
    const cached = otpMintCacheRef.current;
    // 90s, not the OTP's full 120s validity - leaves margin for network
    // latency on the WS dial itself. Was 15s, which meant any component
    // re-minting on every reconnect (as this one does) could hit Deriv's
    // OTP REST endpoint several times a minute; combined with OTHER trader
    // pages doing the same for the same account, that's a plausible source
    // of the throttling that showed up as "CORS" failures in the console.
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 90000) {
      return cached.url;
    }
    const accounts = await fetchOptionsAccounts(token);
    if (!accounts || accounts.length === 0) {
      throw new Error("no Options accounts for this token");
    }
    const filtered = accounts.filter((acc) => acc.account_type === activeAccountType);
    const account = filtered.length > 0 ? filtered[0] : accounts[0];
    const url = await requestAccountOtpUrl(account.account_id, token);
    if (!url) throw new Error("Deriv did not return an OTP WebSocket URL");
    otpMintCacheRef.current = { key: cacheKey, url, at: Date.now() };
    return url;
  };

  useEffect(() => {
    let cancelled = false;
    const mintOtpSession = async () => {
      setOtpWsUrl(null);
      setIsWsAuthorized(false);
      if (!derivToken || derivToken.trim() === "") {
        setAuthError(null);
        setIsAuthenticating(false);
        return;
      }
      setIsAuthenticating(true);
      try {
        const url = await mintFreshOtp();
        if (!cancelled) setOtpWsUrl(url);
      } catch {
        if (!cancelled) setOtpWsUrl(null);
      } finally {
        if (!cancelled) setIsAuthenticating(false);
      }
    };
    mintOtpSession();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derivToken, activeAccountType]);

  // --- Save / logout handlers ---
  const handleLogout = () => {
    if (activeAccountType === "demo") {
      setDemoToken("");
      setDemoAuthInfo(null);
      localStorage.removeItem("deriv_demo_token");
      localStorage.removeItem("deriv_demo_auth_info");
    } else {
      setRealToken("");
      setRealAuthInfo(null);
      localStorage.removeItem("deriv_real_token");
      localStorage.removeItem("deriv_real_auth_info");
    }
    setIsWsAuthorized(false);
    setReconnectTrigger((prev) => prev + 1);
    addToast("Logged out of Deriv account. Switched to Sandbox Mode.");
  };

  const handleSaveToken = () => {
    const value = activeAccountType === "demo" ? demoInput : realInput;
    if (!value.trim()) return;
    setAuthError(null);
    if (activeAccountType === "demo") {
      setDemoToken(value.trim());
      setDemoAuthInfo(null);
      localStorage.setItem("deriv_demo_token", value.trim());
      localStorage.setItem("deriv_active_account_type", "demo");
    } else {
      setRealToken(value.trim());
      setRealAuthInfo(null);
      localStorage.setItem("deriv_real_token", value.trim());
      localStorage.setItem("deriv_active_account_type", "real");
    }
    addToast(`${activeAccountType === "demo" ? "Demo" : "Real"} token saved. Connecting...`);
  };


  // A single live socket ref shared by buy/sell actions (assigned in connectWS).
  const socketRef = useRef<WebSocket | null>(null);

  // --- WebSocket: connect, subscribe to ticks + accumulator proposal ---
  useEffect(() => {
    // NEW Deriv Options API transport (matches DerivRiseFallTrader): an OTP
    // URL is pre-authenticated for live trading; otherwise the public
    // market-data socket powers ticks while proposals stay unavailable in
    // Sandbox mode. The legacy ws.derivws.com v3 gateway is intentionally
    // avoided (returns Cloudflare 520 — see derivConfig.ts).
    const socket = otpWsUrl || DERIV_PUBLIC_WS_URL;

    let ws: WebSocket;
    let pingInterval: ReturnType<typeof setInterval>;
    let reconnectTimeout: ReturnType<typeof setTimeout>;
    let isMounted = true;
    // Consecutive-failure counter for exponential backoff (same formula as
    // the shared DerivWSContext). A flat 3s retry forever meant that when
    // the OTP endpoint was already under load from other trader pages
    // authenticating the same account, this component kept re-minting and
    // re-dialing in lockstep every 3s, compounding rather than easing the
    // problem. Backing off further on each consecutive failure, with a
    // 30s ceiling, gives Deriv's side room to recover instead.
    let reconnectAttempts = 0;

    // --- Message router (reads refs/state setters; stable across re-renders) ---
    const handleMessage = (data: any) => {
      // A. Authorize
      if (data.msg_type === "authorize") {
        if (data.error) {
          setIsWsAuthorized(false);
          setAuthError(
            data.error.message || "Invalid API token. Operating in Sandbox Mode.",
          );
        } else if (data.authorize) {
          const auth = data.authorize;
          const scopes = auth.scopes || [];
          if (scopes.length > 0 && !scopes.includes("trade")) {
            setAuthError(
              "Your token is missing the 'trade' scope. Create a token on developers.deriv.com with 'trade' & 'trading_information' scopes.",
            );
            setIsWsAuthorized(false);
            return;
          }
          const updatedAuth = {
            balance: Number(auth.balance),
            currency: auth.currency || "USD",
            email: auth.email || "",
            fullname: auth.fullname || "",
            is_virtual: Number(auth.is_virtual),
            loginid: auth.loginid || "",
            scopes,
          };
          if (accountTypeRef.current === "demo") {
            setDemoAuthInfo(updatedAuth);
            localStorage.setItem("deriv_demo_auth_info", JSON.stringify(updatedAuth));
          } else {
            setRealAuthInfo(updatedAuth);
            localStorage.setItem("deriv_real_auth_info", JSON.stringify(updatedAuth));
          }
          setIsWsAuthorized(true);
          setAuthError(null);
        }
      }

      // B. Balance
      if (data.msg_type === "balance" && data.balance) {
        const balanceVal = Number(data.balance.balance);
        if (accountTypeRef.current === "demo") {
          setDemoAuthInfo((prev) => (prev ? { ...prev, balance: balanceVal } : null));
        } else {
          setRealAuthInfo((prev) => (prev ? { ...prev, balance: balanceVal } : null));
        }
      }

      // C. Tick history
      if (data.msg_type === "history" && data.history) {
        const prices: number[] = data.history.prices || [];
        const times: number[] = data.history.times || [];
        const respSymbol = data.echo_req?.ticks_history || activeAssetRef.current.symbol;
        if (prices.length > 0 && respSymbol === activeAssetRef.current.symbol) {
          const lastPrice = prices[prices.length - 1];
          const lastEpoch =
            times[times.length - 1] || Math.floor(Date.now() / 1000);
          if (prices.length === 1) {
            setTickHistory((prev) => {
              if (prev.length > 0 && prev[prev.length - 1] === lastPrice) return prev;
              return [...prev.slice(-39), lastPrice];
            });
          } else {
            setTickHistory(prices.slice(-40));
          }
          setLastTick({
            ask: lastPrice,
            bid: lastPrice,
            epoch: lastEpoch,
            id: `hist-${lastEpoch}`,
            pip_size: data.history?.pip_size ?? 4,
            quote: lastPrice,
            symbol: respSymbol,
          });
        }
      }

      // D. Live tick stream
      if (data.msg_type === "tick" && data.tick) {
        const tickData: DerivTick = data.tick;
        if (tickData.symbol === activeAssetRef.current.symbol) {
          setLastTick(tickData);
          setTickHistory((prev) => {
            if (prev.length > 0 && prev[prev.length - 1] === tickData.quote) return prev;
            return [...prev.slice(-39), tickData.quote];
          });
          setOpenContract((prev) =>
            prev ? { ...prev, currentSpot: tickData.quote } : null,
          );
        }
      }

      // E. Accumulator proposal
      if (data.msg_type === "proposal" && data.proposal) {
        const p = data.proposal;
        const details = p.contract_details || {};
        // The proposal object itself carries no contract_type field (confirmed
        // against a live Deriv response) - only echo_req echoes back the
        // request we sent, so that's what must be checked instead.
        if ((data.echo_req?.contract_type || "") !== "ACCU") return;
        const reqSymbol = data.echo_req?.underlying_symbol;
        const ticksStayedIn: number[] = Array.isArray(details.ticks_stayed_in)
          ? details.ticks_stayed_in
          : [];
        if (reqSymbol && reqSymbol !== activeAssetRef.current.symbol) {
          // Response to the autopilot's cross-market scan (see below), not the
          // currently-charted symbol - score it and store it, don't touch the
          // tradeable `proposal` state at all.
          const reqGrowthRate = Number(data.echo_req?.growth_rate);
          if (Number.isFinite(reqGrowthRate) && ticksStayedIn.length > 0) {
            const scanStats = computeAccuStrategyStats(ticksStayedIn, reqGrowthRate, stakeRef.current);
            setScanResults((prev) => ({ ...prev, [reqSymbol]: scanStats }));
          }
          return;
        }
        setProposal({
          id: p.id,
          ask_price: Number(p.ask_price),
          payout: Number(p.payout),
          spot: Number(p.spot),
          maxPayout:
            details.maximum_payout ?? Number(p.validation_params?.payout?.max ?? 0),
          maxTicks: details.maximum_ticks ?? (p.validation_params?.max_ticks ?? 0),
          barrierPercentage: details.tick_size_barrier_percentage
            ? `±${details.tick_size_barrier_percentage}`
            : "",
          highBarrier: details.high_barrier ?? "",
          lowBarrier: details.low_barrier ?? "",
          ticksStayedIn,
        });
      }


      // F. Buy confirmation → begin live tracking
      if (data.msg_type === "buy" && data.buy) {
        const buy = data.buy;
        setIsBuying(false);
        setOpenContract({
          contractId: Number(buy.contract_id),
          symbol: buy.underlying_symbol || activeAssetRef.current.symbol,
          growthRate: growthRateRef.current,
          stake: stakeRef.current,
          entrySpot: Number(buy.buy_price),
          currentSpot: Number(buy.buy_price),
          entryTime: Math.floor(Date.now() / 1000),
          profit: 0,
          profitPct: 0,
          is_valid_to_sell: 0,
          is_sold: 0,
          is_expired: 0,
          status: "open",
          current_tick: 0,
        });
        // Start streaming this contract's live ticks / profit / barrier state.
        socketRef.current?.send(
          JSON.stringify({ proposal_open_contract: 1, contract_id: Number(buy.contract_id), subscribe: 1 }),
        );
        // Stop re-pricing proposals while a contract is open (the dedicated
        // polling effect keys off `openContract` and will resume on close).
        if (proposalPollRef.current) {
          clearInterval(proposalPollRef.current);
          proposalPollRef.current = null;
        }
        setProposal(null);
        if (pendingAutoPilotLogIdRef.current !== null) {
          const linkedId = pendingAutoPilotLogIdRef.current;
          pendingAutoPilotLogIdRef.current = null;
          setAutoPilotLog((prev) =>
            prev.map((entry) =>
              entry.id === linkedId ? { ...entry, contractId: Number(buy.contract_id) } : entry,
            ),
          );
          // Record the prediction for later scoring (see
          // src/accumulatorPredictionLedger.ts) - the linked log entry is the
          // exact EV-optimal hold/Wilson-survival estimate that led to this
          // buy. Fire-and-forget: purely observational, never affects trading.
          const linkedEntry = autoPilotLogRef.current.find((e) => e.id === linkedId);
          if (linkedEntry) {
            fetch("/api/accumulators/predictions", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contractId: String(buy.contract_id),
                symbol: buy.underlying_symbol || activeAssetRef.current.symbol,
                growthRate: growthRateRef.current,
                stake: stakeRef.current,
                predictedHoldTicks: linkedEntry.bestHoldTicks,
                wilsonSurvivalAtHold: linkedEntry.wilsonSurvivalAtHold,
                targetProfitDollar: linkedEntry.targetProfitDollar,
                ev: linkedEntry.ev,
                sampleSize: linkedEntry.sampleSize,
              }),
            }).catch((err) => console.warn("[ACCU LEDGER] Record failed:", err));
          }
        }
        addToast(
          `Accumulator bought @ ${(growthRateRef.current * 100).toFixed(0)}% growth rate!`,
        );
      } else if (data.msg_type === "buy" && data.error) {
        setIsBuying(false);
        pendingAutoPilotLogIdRef.current = null;
        lastBuyAttemptAtRef.current = Date.now();
        console.warn(`[ACCU AUTOPILOT] Buy failed: ${data.error.message} - waiting ${BUY_RETRY_COOLDOWN_MS / 1000}s before re-evaluating.`);
        addToast(`Buy failed: ${data.error.message}`);
      }

      // G. Live contract (POC) updates
      if (data.msg_type === "proposal_open_contract") {
        const poc = data.proposal_open_contract;
        if (!poc) return;
        const isClosed = !!poc.is_sold || !!poc.is_expired || poc.status !== "open";
        setOpenContract((prev) => {
          if (!prev || prev.contractId !== poc.contract_id) return prev;
          return {
            ...prev,
            profit: Number(poc.profit ?? 0),
            profitPct: Number(poc.profit_percentage ?? 0),
            is_valid_to_sell: poc.is_valid_to_sell ?? 0,
            is_sold: poc.is_sold ?? 0,
            is_expired: poc.is_expired ?? 0,
            status: poc.status ?? "open",
            current_tick: poc.tick_count ?? 0,
            currentSpot: Number(poc.current_spot ?? prev.currentSpot),
          };
        });
        // Side effects kept OUT of the state updater to preserve updater purity.
        if (isClosed) {
          setClosedContracts((c) => [
            {
              contractId: Number(poc.contract_id),
              symbol: poc.underlying_symbol || activeAssetRef.current.symbol,
              growthRate: growthRateRef.current,
              stake: Number(poc.buy_price ?? 0),
              entrySpot: Number(poc.entry_spot ?? 0),
              currentSpot: Number(poc.current_spot ?? 0),
              entryTime: Number(poc.date_start ?? 0),
              profit: Number(poc.profit ?? 0),
              profitPct: Number(poc.profit_percentage ?? 0),
              is_valid_to_sell: poc.is_valid_to_sell ?? 0,
              is_sold: poc.is_sold ?? 0,
              is_expired: poc.is_expired ?? 0,
              status: poc.status ?? "closed",
              current_tick: poc.tick_count ?? 0,
            },
            ...c,
          ]);
          // Settlement never cleared `openContract` back to null - every
          // autopilot effect (poller, scanner, evaluate-and-buy) gates on
          // `!openContract`, so the very first settled trade permanently
          // froze the whole pipeline: it predicted, won/lost, then just
          // stopped. This is the actual fix for that.
          setOpenContract((prev) =>
            prev && prev.contractId === poc.contract_id ? null : prev,
          );
          const fp = Number(poc.profit ?? 0);
          addToast(
            fp >= 0
              ? `Accumulator closed. Profit: +$${fp.toFixed(2)}`
              : `Accumulator closed. Loss: $${fp.toFixed(2)} (barrier hit)`,
          );
        }
      }

      // H. Sell confirmation
      if (data.msg_type === "sell" && data.sell) {
        setIsClosing(false);
        addToast(`Accumulator sold for $${Number(data.sell.sold_for).toFixed(2)}`);
      } else if (data.msg_type === "sell" && data.error) {
        setIsClosing(false);
        addToast(`Sell failed: ${data.error.message}`);
      }
    };

    const connectWS = async () => {
      if (!isMounted) return;
      setWsStatus("connecting");

      // Fresh credential per dial (Deriv guidance): while an OTP session is
      // active, re-mint before EVERY (re)connection — a URL minted for an
      // earlier socket must never be re-dialled after a drop. On mint failure
      // fall back to the last known URL; its failure re-enters the retry loop.
      let dialUrl = socket;
      if (otpWsUrl) {
        try {
          const fresh = await mintFreshOtp();
          if (fresh) dialUrl = fresh;
        } catch (err) {
          console.warn("[DERIV ACCU WS] OTP re-mint failed; re-dialing last known URL:", err);
        }
        if (!isMounted) return;
      }
      console.log(
        `[DERIV ACCU WS] Connecting to ${otpWsUrl ? "OTP authenticated" : "public"} socket -> ${redactDerivUrl(dialUrl)}`,
      );
      ws = new WebSocket(dialUrl);
      socketRef.current = ws;

      ws.onopen = () => {
        if (!isMounted) return;
        setWsStatus("connected");
        reconnectAttempts = 0;

        // OTP socket is already authenticated — never send `authorize` on it.
        // The public socket can't hold an account session, so trading stays in
        // Sandbox mode there (proposal/buy reply AuthorizationRequired).
        if (otpWsUrl) {
          setIsWsAuthorized(true);
          setAuthError(null);
          ws.send(JSON.stringify({ balance: 1, subscribe: 1 }));
        } else {
          setIsWsAuthorized(false);
        }

        const primarySym = activeAssetRef.current.symbol;
        ws.send(
          JSON.stringify({
            ticks_history: primarySym,
            count: 50,
            end: "latest",
            style: "ticks",
          }),
        );
        ws.send(JSON.stringify({ ticks: primarySym, subscribe: 1 }));

        // NOTE: ACCU pricing is an account-only call — the public socket replies
        // AuthorizationRequired. Proposal polling (effect below) only starts once
        // `isWsAuthorized` flips true, which happens exclusively on the OTP path
        // (set in onopen above + confirmed by the balance subscription there).

        pingInterval = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ping: 1 }));
        }, 30000);
      };

      ws.onmessage = (event) => {
        if (!isMounted) return;
        let data: any;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        handleMessage(data);
      };

      ws.onclose = () => {
        if (!isMounted) return;
        clearInterval(pingInterval);
        // Invalidate the OTP cache so the next dial mints a fresh URL instead
        // of reusing one that just failed - the 90s cache (below) exists to
        // cut down on REST calls on healthy reconnects, but reusing a URL
        // that JUST failed for up to 90s would just redial the same bad
        // credential over and over (this matches what showed up in testing:
        // the identical short otp value failing on every attempt).
        if (otpWsUrl) otpMintCacheRef.current = null;
        setWsStatus("disconnected");
        const delay = Math.max(2000, Math.min(2000 * Math.pow(2, reconnectAttempts), 30000));
        reconnectAttempts += 1;
        console.warn(`[DERIV ACCU WS] Closed - reconnect attempt ${reconnectAttempts} in ${delay}ms`);
        reconnectTimeout = setTimeout(() => {
          if (isMounted) connectWS();
        }, delay);
      };

      ws.onerror = () => {
        if (isMounted) setWsStatus("disconnected");
      };
    };

    connectWS();

    return () => {
      isMounted = false;
      clearInterval(pingInterval);
      clearTimeout(reconnectTimeout);
      closeWebSocketGracefully(ws);
    };
    // NOTE: proposalNonce is intentionally excluded here. A fresh proposal on
    // input change is handled by the polling effect below (which already
    // reacts to proposalNonce) by sending a new request over the EXISTING
    // open socket - no need to tear down and reconnect the whole connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otpWsUrl, reconnectTrigger]);


  // Re-request a fresh proposal whenever a trade input changes.
  useEffect(() => {
    if (wsStatus === "connected") setProposalNonce((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAsset.symbol, stake, growthRate, takeProfit]);

  // Start/resume ACCU proposal polling as soon as the session is authorized and
  // no contract is open. The initial (public-socket authorize) path lands here
  // after the authorize response flips isWsAuthorized to true.
  const proposalPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    const sock = socketRef.current;
    if (!isWsAuthorized || openContract || wsStatus !== "connected" || !sock) return;

    // NOTE: deliberately one-shot (no subscribe:1). Confirmed live against
    // Deriv: a subscribed proposal's FIRST push carries the full ~100-sample
    // ticks_stayed_in history, but every subsequent tick-driven push on that
    // same subscription collapses it to a single-element array - and with
    // subscribe:1 resent every interval tick without ever being forgotten,
    // old subscriptions pile up and interleave stale/degenerate updates into
    // the single `proposal` state. A plain one-shot request reliably returns
    // the full historical sample every time, with no leaked subscriptions.
    const sendProposal = () => {
      if (sock.readyState !== WebSocket.OPEN) return;
      const payload: Record<string, unknown> = {
        proposal: 1,
        amount: stakeRef.current,
        basis: "stake",
        contract_type: "ACCU",
        currency: "USD",
        underlying_symbol: activeAssetRef.current.symbol,
        growth_rate: growthRateRef.current,
      };
      const tp = parseFloat(takeProfitRef.current);
      if (tp && tp > 0) payload.limit_order = { take_profit: tp };
      sock.send(JSON.stringify(payload));
    };

    sendProposal();
    proposalPollRef.current = setInterval(sendProposal, 2500);
    return () => {
      if (proposalPollRef.current) {
        clearInterval(proposalPollRef.current);
        proposalPollRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWsAuthorized, openContract, wsStatus, proposalNonce]);

  // Force growth rate to the autopilot's selected value whenever autopilot is
  // on, so the proposal poller requests the right contract. Take-profit is
  // NOT forced to a fixed value here - it's computed dynamically per-cycle
  // in the evaluate effect below, from the EV-optimal hold length.
  useEffect(() => {
    if (!autoPilotEnabled) return;
    if (growthRate !== autoPilotGrowthRate) setGrowthRate(autoPilotGrowthRate);
  }, [autoPilotEnabled, autoPilotGrowthRate, growthRate]);

  // Cross-market scanner: rotates through the OTHER supported symbols ONE
  // at a time, one request every 3s (the currently-charted one is already
  // covered by the normal poller) at the autopilot's growth rate, purely to
  // score them - these never touch `proposal`/buy, see the echo_req routing
  // in the message handler above. Previously this fired a `proposal`
  // request to all 9 other symbols simultaneously every 4s - confirmed live
  // that volume was enough to get the OTP-authenticated socket closed by
  // Deriv's side mid-session (the repeating "Closed - reconnect" cycles),
  // which is also the same class of throttling the OTP/CORS fixes targeted
  // elsewhere. Rotating one at a time keeps a full scan of all 9 running
  // (just spread over ~27s instead of instantaneous) at roughly 1/9th the
  // request rate.
  const scanRotationIndexRef = useRef(0);
  useEffect(() => {
    if (!autoPilotEnabled || openContract) return;
    const sock = socketRef.current;
    if (!isWsAuthorized || wsStatus !== "connected" || !sock) return;

    const scanNext = () => {
      if (sock.readyState !== WebSocket.OPEN) return;
      const others = SUPPORTED_ASSETS.filter((a) => a.symbol !== activeAssetRef.current.symbol);
      if (others.length === 0) return;
      const asset = others[scanRotationIndexRef.current % others.length];
      scanRotationIndexRef.current += 1;
      sock.send(
        JSON.stringify({
          proposal: 1,
          amount: stakeRef.current,
          basis: "stake",
          contract_type: "ACCU",
          currency: "USD",
          underlying_symbol: asset.symbol,
          growth_rate: autoPilotGrowthRate,
        }),
      );
    };

    scanNext();
    const scanInterval = setInterval(scanNext, 3000);
    return () => clearInterval(scanInterval);
  }, [autoPilotEnabled, autoPilotGrowthRate, openContract, isWsAuthorized, wsStatus]);

  // Compare every scanned market against the one currently charted and
  // switch to whichever has the best real EV right now - this runs even
  // when the charted symbol IS already favorable, otherwise the first
  // market that clears the bar would get traded forever and the rest of
  // the scan would be analysis nobody ever acts on. A market already being
  // traded needs a meaningfully better challenger (not just a noisier
  // measurement of about the same edge) before switching, and switches are
  // rate-limited so two close markets can't flap back and forth.
  const SWITCH_COOLDOWN_MS = 15000;
  useEffect(() => {
    if (!autoPilotEnabled || openContract || isBuying) return;
    if (Date.now() - lastSwitchAtRef.current < SWITCH_COOLDOWN_MS) return;
    const currentEv = autoPilotLastCheck?.favorable ? autoPilotLastCheck.ev : 0;
    const requiredEv = currentEv > 0 ? currentEv * 1.5 : stakeRef.current * MIN_EV_MARGIN_FRACTION;
    let bestSymbol: string | null = null;
    let bestEv = currentEv;
    for (const [sym, stats] of Object.entries(scanResults)) {
      if (stats.favorable && stats.ev > requiredEv && stats.ev > bestEv) {
        bestEv = stats.ev;
        bestSymbol = sym;
      }
    }
    if (bestSymbol && bestSymbol !== activeAsset.symbol) {
      const asset = SUPPORTED_ASSETS.find((a) => a.symbol === bestSymbol);
      if (asset) {
        console.log(`[ACCU AUTOPILOT] Switching to ${bestSymbol} - scan found EV=$${bestEv.toFixed(4)} vs current EV=$${currentEv.toFixed(4)} on ${activeAsset.symbol}.`);
        lastSwitchAtRef.current = Date.now();
        setActiveAsset(asset);
        setScanResults({});
      }
    }
  }, [scanResults, autoPilotEnabled, autoPilotLastCheck, openContract, isBuying, activeAsset]);

  // Safety stop: auto-pause after too many consecutive REAL losses, same
  // spirit as the Higher/Lower Martingale streak cap - protects capital if
  // the historical odds this strategy trades on stop holding.
  const lastEvaluatedClosedIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (closedContracts.length === 0) return;
    const latest = closedContracts[0];
    if (lastEvaluatedClosedIdRef.current === latest.contractId) return;
    lastEvaluatedClosedIdRef.current = latest.contractId;
    if (latest.profit < 0) {
      setAutoPilotConsecutiveLosses((prev) => {
        const next = prev + 1;
        if (autoPilotEnabledRef.current && next >= AUTOPILOT_MAX_CONSECUTIVE_LOSSES) {
          setAutoPilotEnabled(false);
          addToast(`Autopilot paused: ${next} consecutive losses. Review before re-enabling.`);
        }
        return next;
      });
    } else {
      setAutoPilotConsecutiveLosses(0);
    }
    notifyTelegram(
      latest.profit >= 0
        ? `✅ <b>ACCU settled WIN</b>\n${latest.symbol}: +$${latest.profit.toFixed(2)} (stake $${latest.stake.toFixed(2)})`
        : `❌ <b>ACCU settled LOSS</b>\n${latest.symbol}: -$${Math.abs(latest.profit).toFixed(2)} (stake $${latest.stake.toFixed(2)})`,
    );
    // Close the loop: attach the real outcome to whichever log entry
    // predicted this exact contract, so predicted-vs-actual is visible.
    setAutoPilotLog((prev) =>
      prev.map((entry) =>
        entry.contractId === latest.contractId
          ? { ...entry, outcome: latest.profit >= 0 ? "win" : "loss", outcomeProfit: latest.profit }
          : entry,
      ),
    );
    // Resolve the prediction ledger entry (if this contract had one - see
    // src/accumulatorPredictionLedger.ts) against Deriv's real contract close.
    // Fire-and-forget: purely observational, never affects trading.
    fetch(`/api/accumulators/predictions/${encodeURIComponent(String(latest.contractId))}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actualTicksSurvived: latest.current_tick,
        actualProfit: latest.profit,
      }),
    }).catch((err) => console.warn("[ACCU LEDGER] Resolve failed:", err));
  }, [closedContracts, addToast]);

  // Capture the session's starting balance the first time autopilot is
  // turned on, so session P&L can be measured against it. Resetting happens
  // explicitly via handleResetSession, not automatically, so a session spans
  // intentional on/off toggles rather than restarting every time.
  useEffect(() => {
    if (autoPilotEnabled && sessionStartBalance === null) {
      setSessionStartBalance(balance);
      setSessionHaltReason(null);
    }
  }, [autoPilotEnabled, sessionStartBalance, balance]);

  const handleResetSession = () => {
    setSessionStartBalance(balance);
    setSessionHaltReason(null);
  };

  // Session profit-lock / stop-loss: pure risk management, not an edge. Pauses
  // autopilot once realized session P&L crosses either bound, same spirit as
  // the consecutive-loss stop above but measured in dollars/balance rather
  // than streak length - catches a slow bleed of small losses just as well
  // as a sudden streak.
  useEffect(() => {
    if (!autoPilotEnabled || sessionStartBalance === null || sessionStartBalance <= 0) return;
    const sessionPnl = balance - sessionStartBalance;
    const sessionPnlPct = sessionPnl / sessionStartBalance;
    if (sessionPnlPct >= sessionProfitLockPct / 100) {
      setAutoPilotEnabled(false);
      setSessionHaltReason("profit_lock");
      addToast(
        `Session profit lock hit: +$${sessionPnl.toFixed(2)} (+${(sessionPnlPct * 100).toFixed(1)}%). Autopilot paused.`,
      );
    } else if (sessionPnlPct <= -(sessionStopLossPct / 100)) {
      setAutoPilotEnabled(false);
      setSessionHaltReason("stop_loss");
      addToast(
        `Session stop-loss hit: -$${Math.abs(sessionPnl).toFixed(2)} (-${(sessionPnlPct * 100).toFixed(1)}%). Autopilot paused.`,
      );
    }
  }, [balance, autoPilotEnabled, sessionStartBalance, sessionProfitLockPct, sessionStopLossPct, addToast]);

  const handleBuy = () => {
    if (!proposal) return;
    setIsBuying(true);
    lastBuyAttemptAtRef.current = Date.now();
    socketRef.current?.send(
      JSON.stringify({ buy: proposal.id, price: proposal.ask_price }),
    );
  };

  // Fire-and-forget Telegram alert. Never blocks or affects trading logic -
  // a failed/slow notify should never delay or break a real trade decision.
  const notifyTelegram = (text: string) => {
    fetch("/api/telegram/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    }).catch((err) => console.warn("[ACCU AUTOPILOT] Telegram notify failed:", err));
  };

  const handleClose = () => {
    if (!openContract) return;
    setIsClosing(true);
    // ACCU positions are closed by selling at the current bid price.
    socketRef.current?.send(JSON.stringify({ sell: openContract.contractId, price: 1 }));
  };

  // --- Autopilot: evaluate each fresh proposal (every ~2.5s via the poller
  // above) against Deriv's own real survival-tick data. Computes the
  // EV-optimal hold length and its dollar take-profit target; if the
  // proposal's take-profit doesn't match that target yet (growth rate just
  // changed, or the target shifted since the last cycle), re-price first and
  // wait for the next proposal before deciding anything - never buy on a
  // contract whose baked-in take-profit doesn't match what was analyzed.
  useEffect(() => {
    if (!autoPilotEnabled || !proposal || openContract || isBuying) return;
    if (Date.now() - lastBuyAttemptAtRef.current < BUY_RETRY_COOLDOWN_MS) return; // cooling off after a buy attempt
    if (growthRateRef.current !== autoPilotGrowthRate) return; // proposal hasn't caught up to the selected rate yet
    if (proposal.id === autoPilotEvaluatedProposalIdRef.current) return; // already acted on this exact quote

    const stats = computeAccuStrategyStats(proposal.ticksStayedIn, autoPilotGrowthRate, stakeRef.current);
    setAutoPilotLastCheck(stats);
    if (stats.sampleSize === 0) return;

    const roundedTarget = Math.max(0.01, Math.round(stats.targetProfitDollar * 100) / 100);
    const currentTp = parseFloat(takeProfitRef.current) || 0;
    if (Math.abs(currentTp - roundedTarget) > 0.001) {
      // Re-price with the correct take-profit baked in before deciding.
      setTakeProfit(roundedTarget.toFixed(2));
      return;
    }

    const volGate = computeVolatilityGate(
      tickHistoryRef.current,
      parseFloat(proposal.highBarrier),
      parseFloat(proposal.lowBarrier),
      proposal.spot,
    );
    setAutoPilotVolGate(volGate);

    autoPilotEvaluatedProposalIdRef.current = proposal.id;
    const decision: "entered" | "held" = stats.favorable && volGate.safe ? "entered" : "held";
    const logId = ++autoPilotLogIdRef.current;
    setAutoPilotLog((prev) => [
      {
        id: logId,
        time: Math.floor(Date.now() / 1000),
        sampleSize: stats.sampleSize,
        bestHoldTicks: stats.bestHoldTicks,
        wilsonSurvivalAtHold: stats.wilsonSurvivalAtHold,
        targetProfitDollar: stats.targetProfitDollar,
        ev: stats.ev,
        decision,
        volRatio: volGate.volRatio,
      },
      ...prev,
    ].slice(0, 40));

    if (stats.favorable && volGate.safe) {
      console.log(
        `[ACCU AUTOPILOT] Entering: hold ${stats.bestHoldTicks} ticks, wilson-survival ${(stats.wilsonSurvivalAtHold * 100).toFixed(1)}%, target +$${stats.targetProfitDollar.toFixed(2)}, EV=$${stats.ev.toFixed(4)} (n=${stats.sampleSize}), vol-gate ${volGate.volRatio.toFixed(2)}x.`,
      );
      notifyTelegram(
        `🎯 <b>ACCU Autopilot entering</b>\n` +
          `Symbol: ${activeAsset.symbol}\n` +
          `Growth rate: ${(autoPilotGrowthRate * 100).toFixed(0)}%\n` +
          `Hold: ${stats.bestHoldTicks} ticks (Wilson survival ${(stats.wilsonSurvivalAtHold * 100).toFixed(1)}%, n=${stats.sampleSize})\n` +
          `Target: +$${stats.targetProfitDollar.toFixed(2)} | EV: $${stats.ev.toFixed(4)}\n` +
          `Vol-gate: ${volGate.volRatio.toFixed(2)}x of barrier width`,
      );
      pendingAutoPilotLogIdRef.current = logId;
      handleBuy();
    } else if (stats.favorable && !volGate.safe) {
      console.log(
        `[ACCU AUTOPILOT] Held: EV=$${stats.ev.toFixed(4)} looks favorable but vol-gate failed (${volGate.volRatio.toFixed(2)}x of barrier width) - recent price action already too close to/past the live barrier.`,
      );
    } else {
      console.log(
        `[ACCU AUTOPILOT] Held: best hold ${stats.bestHoldTicks} ticks, EV=$${stats.ev.toFixed(4)} doesn't clear the margin (n=${stats.sampleSize}).`,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposal, autoPilotEnabled, autoPilotGrowthRate, openContract, isBuying]);

  // --- Derived display values ---
  const currencySymbol = authInfo ? authInfo.currency : "USD";
  const highBarrierNum = proposal ? parseFloat(proposal.highBarrier) : NaN;
  const lowBarrierNum = proposal ? parseFloat(proposal.lowBarrier) : NaN;
  const currentSpot = lastTick?.quote ?? 0;
  const hasCrossedBarrier =
    !!lastTick &&
    !isNaN(highBarrierNum) &&
    !isNaN(lowBarrierNum) &&
    (currentSpot >= highBarrierNum || currentSpot <= lowBarrierNum);
  const activePipSize = ASSET_PIP_SIZES[activeAsset.symbol] ?? 2;

  // Full multi-market analysis table: the charted symbol's own stats plus
  // every background-scanned symbol, merged and ranked by EV so the whole
  // comparison the autopilot is actually making is visible, not just the
  // one symbol on screen.
  const marketScanRows = useMemo(() => {
    const rows: Array<{ symbol: string; name: string; isActive: boolean } & ReturnType<typeof computeAccuStrategyStats>> = [];
    for (const asset of SUPPORTED_ASSETS) {
      const isActive = asset.symbol === activeAsset.symbol;
      const stats = isActive ? autoPilotLastCheck : scanResults[asset.symbol];
      if (!stats) continue;
      rows.push({ symbol: asset.symbol, name: asset.name, isActive, ...stats });
    }
    return rows.sort((a, b) => b.ev - a.ev);
  }, [scanResults, autoPilotLastCheck, activeAsset]);


  return (
    <div className="flex flex-col h-full bg-slate-50 text-slate-900 select-none overflow-hidden font-sans">
      {/* HEADER */}
      <header className="bg-white border-b border-slate-200 px-4 py-2.5 flex items-center justify-between shadow-2xs shrink-0">
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 rounded-xl bg-[#f0b90b] flex items-center justify-center text-white font-black text-xs shadow-sm">
            <Activity className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h1 className="text-sm font-black text-slate-900 tracking-tight uppercase">
                Deriv Accumulators Trading App
              </h1>
              <span className="bg-amber-100 text-amber-800 text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider">
                ACCU Contract
              </span>
            </div>
            <p className="text-[10px] text-slate-500 font-semibold text-left">
              Growth-rate accumulators — payout compounds per tick while price stays
              inside the barrier range.
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-3">
          <div className="flex items-center space-x-2 px-3 py-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-bold font-mono">
            <span
              className={`w-2 h-2 rounded-full ${
                wsStatus === "connected" ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
              }`}
            />
            <span className="text-slate-700 uppercase">{wsStatus}</span>
          </div>

          <button
            type="button"
            onClick={() => setShowTokenSettings(!showTokenSettings)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-mono font-bold flex items-center space-x-1.5 transition cursor-pointer ${
              isWsAuthorized
                ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                : "bg-amber-50 border-amber-300 text-amber-900"
            }`}
          >
            <Key className="w-3.5 h-3.5" />
            <span>
              {isWsAuthorized
                ? authInfo?.is_virtual
                  ? "DEMO ACCOUNT"
                  : "REAL ACCOUNT"
                : "SANDBOX MODE"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setIsJournalOpen(true)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-mono font-bold flex items-center space-x-1.5 transition cursor-pointer hover:bg-slate-50"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>JOURNAL</span>
          </button>

          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-3.5 py-1.5 rounded-xl font-mono text-left shadow-2xs">
            <span className="text-[8px] font-bold block uppercase text-emerald-600 tracking-wider">
              {isWsAuthorized ? "Deriv Live Balance" : "Sandbox Practice Balance"}
            </span>
            <span className="text-xs font-black">
              ${balance.toLocaleString(undefined, { minimumFractionDigits: 2 })}{" "}
              {currencySymbol}
            </span>
          </div>
        </div>
      </header>


      {/* TOKEN SETTINGS PANEL */}
      {showTokenSettings && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-3 shrink-0">
          <div className="max-w-2xl space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-black uppercase tracking-wider text-amber-900">
                Deriv API Token
              </span>
              <div className="flex bg-white border border-amber-200 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() => setActiveAccountType("demo")}
                  className={`px-3 py-1 text-[10px] font-black uppercase ${
                    activeAccountType === "demo"
                      ? "bg-amber-500 text-white"
                      : "text-amber-800"
                  }`}
                >
                  Demo
                </button>
                <button
                  type="button"
                  onClick={() => setActiveAccountType("real")}
                  className={`px-3 py-1 text-[10px] font-black uppercase ${
                    activeAccountType === "real"
                      ? "bg-amber-500 text-white"
                      : "text-amber-800"
                  }`}
                >
                  Real
                </button>
              </div>
            </div>
            <p className="text-[10px] text-amber-800 leading-relaxed">
              Paste a token created on developers.deriv.com with the{" "}
              <strong>trade</strong> &amp; <strong>trading_information</strong>{" "}
              scopes. Leave empty to stay in Sandbox (market data still live).
            </p>
            <div className="flex items-center space-x-2">
              <input
                type="password"
                placeholder={`Enter ${activeAccountType === "demo" ? "Demo" : "Real"} API token...`}
                value={activeAccountType === "demo" ? demoInput : realInput}
                onChange={(e) =>
                  activeAccountType === "demo"
                    ? setDemoInput(e.target.value)
                    : setRealInput(e.target.value)
                }
                className="flex-1 bg-white border border-amber-200 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSaveToken}
                className="bg-emerald-600 text-white px-4 py-2 rounded-xl text-xs font-bold hover:bg-emerald-700 transition"
              >
                Connect
              </button>
            </div>
            {authError && (
              <div className="text-[10px] text-rose-700 font-bold font-mono bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {authError}
              </div>
            )}
            {derivToken && (
              <div className="pt-2 border-t border-amber-200 flex items-center justify-between">
                <span className="text-xs text-emerald-700 font-bold font-mono">
                  Token Saved &amp; Active
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="text-xs text-rose-600 hover:text-rose-800 font-bold flex items-center space-x-1"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Disconnect</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MAIN CONTENT */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-y-auto lg:overflow-hidden divide-y lg:divide-y-0 lg:divide-x divide-slate-200">

        {/* LEFT PANE: Asset selector, spot quote & barrier-band chart */}
        <div className="flex-1 flex flex-col min-h-0 bg-slate-50 lg:overflow-y-auto custom-scrollbar p-4 space-y-4">

          {/* Asset Picker */}
          <div className="bg-white border border-slate-200 p-3.5 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowAssetDropdown(!showAssetDropdown)}
                className="bg-white border border-slate-300 hover:border-slate-400 px-4 py-2 rounded-xl text-xs font-black flex items-center space-x-2 transition cursor-pointer shadow-2xs text-slate-800"
              >
                <Coins className="w-4 h-4 text-[#f0b90b]" />
                <span>
                  {activeAsset.name} ({activeAsset.symbol})
                </span>
                <Sliders className="w-3.5 h-3.5 text-slate-400" />
              </button>
              {showAssetDropdown && (
                <div className="absolute left-0 mt-2 w-72 bg-white border border-slate-200 rounded-xl shadow-2xl z-50 divide-y divide-slate-100 overflow-hidden text-left max-h-96 overflow-y-auto">
                  <div className="p-2 bg-slate-50 text-[10px] font-black text-slate-400 uppercase tracking-wider sticky top-0">
                    Select Deriv Synthetic Index
                  </div>
                  {SUPPORTED_ASSETS.map((asset) => (
                    <button
                      key={asset.symbol}
                      type="button"
                      onClick={() => {
                        setActiveAsset(asset);
                        setShowAssetDropdown(false);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-lg text-xs flex items-center justify-between transition cursor-pointer ${
                        activeAsset.symbol === asset.symbol
                          ? "bg-amber-50 text-[#f0b90b] font-black border border-amber-100"
                          : "text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <span>{asset.name}</span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {asset.symbol}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center space-x-3 font-mono">
              <span
                className={`text-2xl sm:text-3xl font-black tracking-tight transition-colors duration-200 ${
                  tickHistory.length > 1 &&
                  tickHistory[tickHistory.length - 1] >= tickHistory[tickHistory.length - 2]
                    ? "text-[#0ecb81]"
                    : "text-[#f6465d]"
                }`}
              >
                {lastTick ? formatFullTickQuote(lastTick.quote, lastTick) : "---"}
              </span>
              {tickHistory.length > 1 && (
                <span
                  className={`text-sm font-black px-2 py-0.5 rounded-md flex items-center ${
                    tickHistory[tickHistory.length - 1] >= tickHistory[tickHistory.length - 2]
                      ? "bg-emerald-100 text-[#0ecb81]"
                      : "bg-rose-100 text-[#f6465d]"
                  }`}
                >
                  {tickHistory[tickHistory.length - 1] >= tickHistory[tickHistory.length - 2]
                    ? "▲"
                    : "▼"}
                </span>
              )}
            </div>
          </div>

          {/* Barrier-Band Chart */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-center min-h-[360px] relative">
            {/* Barrier legend */}
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center space-x-1.5">
                <Activity className="w-3.5 h-3.5 text-[#f0b90b]" />
                <span>Accumulator Barrier Zone</span>
              </span>
              <span
                className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                  hasCrossedBarrier
                    ? "bg-rose-100 text-rose-700"
                    : "bg-emerald-100 text-emerald-700"
                }`}
              >
                {hasCrossedBarrier ? "⚠ BARRIER CROSSED" : "● INSIDE ZONE"}
              </span>
            </div>

            {tickHistory.length > 1 ? (
              (() => {
                const min = Math.min(...tickHistory);
                const max = Math.max(...tickHistory);
                const padding = (max - min) * 0.1 || 1;
                const yMin = min - padding;
                const yMax = max + padding;

                const width = 1000;
                const height = 300;
                const padLeft = 100;
                const padRight = 40;
                const padTop = 20;
                const padBottom = 40;
                const plotW = width - padLeft - padRight;
                const plotH = height - padTop - padBottom;

                const svgCoords = tickHistory.map((val, idx) => {
                  const x = padLeft + (idx / (tickHistory.length - 1)) * plotW;
                  const y = padTop + plotH - ((val - yMin) / (yMax - yMin)) * plotH;
                  return { x, y, val };
                });

                const barrierY = (val: number) =>
                  padTop + plotH - ((val - yMin) / (yMax - yMin)) * plotH;
                const clamp = (y: number) =>
                  Math.max(padTop, Math.min(padTop + plotH, y));
                const highY = isNaN(highBarrierNum) ? padTop : clamp(barrierY(highBarrierNum));
                const lowY = isNaN(lowBarrierNum)
                  ? padTop + plotH
                  : clamp(barrierY(lowBarrierNum));
                const bandColor = hasCrossedBarrier ? "#cc2e3d" : "#008832";

                return (
                  <div className="relative w-full h-[300px] select-none">
                    <svg
                      viewBox="0 0 1000 300"
                      className="w-full h-full overflow-visible"
                      preserveAspectRatio="none"
                    >
                      <defs>
                        <linearGradient id="accuGradient" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={bandColor} stopOpacity="0.18" />
                          <stop offset="100%" stopColor={bandColor} stopOpacity="0.02" />
                        </linearGradient>
                      </defs>

                      {/* Barrier band */}
                      {!isNaN(highBarrierNum) && !isNaN(lowBarrierNum) && (
                        <rect
                          x={padLeft}
                          y={highY}
                          width={plotW}
                          height={Math.max(0, lowY - highY)}
                          fill={bandColor}
                          fillOpacity="0.08"
                        />
                      )}

                      {/* Axes */}
                      <line
                        x1={padLeft}
                        y1={padTop + plotH}
                        x2={width - padRight}
                        y2={padTop + plotH}
                        stroke="#cbd5e1"
                        strokeWidth="1.5"
                      />
                      <line
                        x1={padLeft}
                        y1={padTop}
                        x2={padLeft}
                        y2={padTop + plotH}
                        stroke="#cbd5e1"
                        strokeWidth="1.5"
                      />

                      {/* Barrier lines */}
                      {!isNaN(highBarrierNum) && (
                        <line
                          x1={padLeft}
                          y1={highY}
                          x2={width - padRight}
                          y2={highY}
                          stroke={bandColor}
                          strokeWidth="1.5"
                          strokeDasharray="6,4"
                        />
                      )}
                      {!isNaN(lowBarrierNum) && (
                        <line
                          x1={padLeft}
                          y1={lowY}
                          x2={width - padRight}
                          y2={lowY}
                          stroke={bandColor}
                          strokeWidth="1.5"
                          strokeDasharray="6,4"
                        />
                      )}


                      {/* Area + price line */}
                      <path
                        d={`M ${svgCoords[0]?.x},${padTop + plotH} L ${svgCoords
                          .map((c) => `${c.x},${c.y}`)
                          .join(" L ")} L ${svgCoords[svgCoords.length - 1]?.x},${
                          padTop + plotH
                        } Z`}
                        fill="url(#accuGradient)"
                      />
                      <path
                        d={`M ${svgCoords.map((c) => `${c.x},${c.y}`).join(" L ")}`}
                        fill="none"
                        stroke={bandColor}
                        strokeWidth="3"
                        strokeLinecap="round"
                      />

                      {/* Barrier labels */}
                      {!isNaN(highBarrierNum) && (
                        <text
                          x={padLeft + 6}
                          y={highY - 5}
                          fill={bandColor}
                          fontSize="10"
                          fontWeight="900"
                          fontFamily="monospace"
                        >
                          HIGH BARRIER: {highBarrierNum.toFixed(ASSET_PIP_SIZES[activeAsset.symbol] ?? 2)}
                        </text>
                      )}
                      {!isNaN(lowBarrierNum) && (
                        <text
                          x={padLeft + 6}
                          y={lowY + 13}
                          fill={bandColor}
                          fontSize="10"
                          fontWeight="900"
                          fontFamily="monospace"
                        >
                          LOW BARRIER: {lowBarrierNum.toFixed(activePipSize)}
                        </text>
                      )}
                    </svg>

                    <div className="absolute top-2.5 left-2 bg-white/90 border border-slate-200 p-2 rounded-xl text-[9px] font-mono shadow-2xs">
                      <span className="text-slate-600 font-extrabold">
                        ● Authentic Deriv Stream ({activeAsset.name})
                      </span>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="flex flex-col items-center justify-center h-[300px] text-slate-400 space-y-2">
                <RefreshCw className="w-8 h-8 text-[#f0b90b] animate-spin" />
                <span className="text-xs font-bold font-mono">
                  Connecting to live real-time Deriv ticks...
                </span>
              </div>
            )}
          </div>

          {/* Removed the SMC/"Institutional Confluence" panel that used to live
              here: it suggested direction affects how long an accumulator
              survives ("market leans UP -> may survive longer"), but Deriv's
              own FAQ states payout has zero correlation with direction - only
              volatility/range-containment matters. Keeping it would have been
              misleading for this contract type specifically. */}

          {/* Live Active Accumulator Card */}
          {openContract && (
            <div
              className={`border p-4 rounded-2xl text-left space-y-3 ${
                hasCrossedBarrier
                  ? "bg-rose-50 border-rose-200"
                  : "bg-amber-50 border-amber-200"
              }`}
            >
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black uppercase tracking-wider flex items-center space-x-1.5 text-slate-800">
                  <Clock className="w-4 h-4 text-[#f0b90b]" />
                  <span>Active Accumulator</span>
                </h4>
                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-white border border-slate-200 font-mono">
                  {openContract.growthRate * 100}% growth
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-white rounded-xl border border-slate-200 p-2.5">
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-wider block">
                    Entry Spot
                  </span>
                  <span className="text-sm font-black text-slate-800 font-mono">
                    {openContract.entrySpot.toFixed(activePipSize)}
                  </span>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-2.5">
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-wider block">
                    Current Spot
                  </span>
                  <span
                    className={`text-sm font-black font-mono ${
                      hasCrossedBarrier ? "text-rose-600" : "text-emerald-600"
                    }`}
                  >
                    {(openContract.currentSpot ?? currentSpot).toFixed(activePipSize)}
                  </span>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-2.5">
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-wider block">
                    Ticks Survived
                  </span>
                  <span className="text-sm font-black text-slate-800 font-mono">
                    {openContract.current_tick ?? 0}
                  </span>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-2.5">
                  <span className="text-[9px] text-slate-400 font-bold uppercase tracking-wider block">
                    Live P&amp;L
                  </span>
                  <span
                    className={`text-sm font-black font-mono ${
                      openContract.profit >= 0 ? "text-emerald-600" : "text-rose-600"
                    }`}
                  >
                    {openContract.profit >= 0 ? "+" : ""}${openContract.profit.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT PANE: Accumulator Controls */}
        <div className="w-full lg:w-80 bg-white p-5 flex flex-col justify-between shrink-0 space-y-4 shadow-md text-left">
          <div className="space-y-4">
            {/* Header */}
            <div className="border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-2">
                <Activity className="w-4 h-4 text-[#f0b90b]" />
                <h3 className="text-xs font-black uppercase text-slate-900 tracking-wider">
                  Accumulator Parameters
                </h3>
              </div>
              <p className="text-[10px] text-slate-500 pt-1 leading-relaxed">
                Payout compounds at the selected rate for every tick the price stays
                inside the barrier range. Touching a barrier closes the contract at a
                loss.
              </p>
            </div>

            {/* AUTOPILOT CARD — sell-at-first-profit strategy, gated on
                Deriv's own real survival-tick data (ticks_stayed_in) */}
            <div
              className={`rounded-2xl border p-4 space-y-3 transition-colors ${
                autoPilotEnabled
                  ? "bg-gradient-to-br from-emerald-50 to-white border-emerald-200 shadow-xs"
                  : "bg-slate-50 border-slate-200"
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Zap className={`w-4 h-4 ${autoPilotEnabled ? "text-emerald-500" : "text-slate-400"}`} />
                  <div>
                    <h3 className="text-xs font-black uppercase text-slate-900 tracking-wider">
                      Autopilot
                    </h3>
                    <p className="text-[9px] text-slate-500 font-semibold">
                      EV-optimal hold length, from real history
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!!openContract}
                  onClick={() => setAutoPilotEnabled(!autoPilotEnabled)}
                  aria-label="Toggle autopilot"
                  className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0 ${
                    autoPilotEnabled ? "bg-emerald-500" : "bg-slate-300"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform ${
                      autoPilotEnabled ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {AUTOPILOT_GROWTH_RATES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    disabled={!!openContract}
                    onClick={() => setAutoPilotGrowthRate(r)}
                    className={`py-1.5 rounded-lg text-[11px] font-black font-mono transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      autoPilotGrowthRate === r
                        ? "bg-slate-900 text-white shadow-xs"
                        : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {r * 100}% growth
                  </button>
                ))}
              </div>

              {autoPilotEnabled && (
                <div className="bg-white/70 rounded-xl border border-slate-200 p-2.5 text-[10px] font-mono space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 font-semibold">Status</span>
                    <span
                      className={`font-black px-1.5 py-0.5 rounded-full text-[9px] ${
                        openContract
                          ? "bg-sky-100 text-sky-700"
                          : !autoPilotLastCheck
                            ? "bg-slate-100 text-slate-500"
                            : autoPilotLastCheck.favorable && autoPilotVolGate?.safe
                              ? "bg-emerald-100 text-emerald-700"
                              : autoPilotLastCheck.favorable && autoPilotVolGate && !autoPilotVolGate.safe
                                ? "bg-rose-100 text-rose-700"
                                : "bg-amber-100 text-amber-700"
                      }`}
                    >
                      {openContract
                        ? "POSITION OPEN"
                        : !autoPilotLastCheck
                          ? "WARMING UP"
                          : autoPilotLastCheck.favorable && autoPilotVolGate?.safe
                            ? "ENTERING"
                            : autoPilotLastCheck.favorable && autoPilotVolGate && !autoPilotVolGate.safe
                              ? "VOL-BLOCKED"
                              : "WAITING"}
                    </span>
                  </div>
                  {!openContract && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Scanning other markets</span>
                      <span className="text-slate-800 font-black">
                        {Object.values(scanResults).filter((s) => s.favorable).length} / {Object.keys(scanResults).length || SUPPORTED_ASSETS.length - 1} favorable
                      </span>
                    </div>
                  )}
                  {marketScanRows.length > 0 && (
                    <div className="border-t border-slate-100 pt-1.5 space-y-1">
                      <div className="text-slate-500 text-[9px] uppercase tracking-wide">Full market scan (ranked by EV)</div>
                      {marketScanRows.map((row) => (
                        <div
                          key={row.symbol}
                          className={`flex items-center justify-between rounded px-1 py-0.5 ${
                            row.isActive ? "bg-slate-900/5 ring-1 ring-slate-300" : ""
                          }`}
                        >
                          <span className={`font-semibold ${row.isActive ? "text-slate-900" : "text-slate-600"}`}>
                            {row.isActive ? "▶ " : ""}
                            {row.symbol}
                            {row.sampleSize > 0 && (
                              <span className="text-slate-400"> (n={row.sampleSize}, hold={row.bestHoldTicks}t)</span>
                            )}
                          </span>
                          <span
                            className={`font-black ${
                              row.sampleSize === 0
                                ? "text-slate-400"
                                : row.favorable
                                  ? "text-emerald-600"
                                  : "text-amber-600"
                            }`}
                          >
                            {row.sampleSize === 0 ? "warming up" : `${row.ev >= 0 ? "+" : ""}$${row.ev.toFixed(3)}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {autoPilotLastCheck && autoPilotLastCheck.sampleSize > 0 && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">
                          Best hold (of last {autoPilotLastCheck.sampleSize} real trades)
                        </span>
                        <span className="text-slate-800 font-black">
                          {autoPilotLastCheck.bestHoldTicks} ticks
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Survival at that hold (99% conf.)</span>
                        <span className="text-slate-800 font-black">
                          {(autoPilotLastCheck.wilsonSurvivalAtHold * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Take-profit target</span>
                        <span className="text-slate-800 font-black">
                          +${autoPilotLastCheck.targetProfitDollar.toFixed(2)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Est. EV per trade</span>
                        <span
                          className={`font-black ${
                            autoPilotLastCheck.ev >= 0 ? "text-emerald-600" : "text-rose-600"
                          }`}
                        >
                          {autoPilotLastCheck.ev >= 0 ? "+" : ""}
                          ${autoPilotLastCheck.ev.toFixed(4)}
                        </span>
                      </div>
                      {autoPilotVolGate && (
                        <div className="flex items-center justify-between border-t border-slate-100 pt-1.5">
                          <span className="text-slate-500">Live vol-gate (recent move / barrier)</span>
                          <span
                            className={`font-black ${
                              autoPilotVolGate.safe ? "text-emerald-600" : "text-rose-600"
                            }`}
                          >
                            {autoPilotVolGate.volRatio.toFixed(2)}x {autoPilotVolGate.safe ? "safe" : "DANGER"}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                  {autoPilotConsecutiveLosses > 0 && (
                    <div className="flex items-center justify-between border-t border-slate-100 pt-1.5">
                      <span className="text-slate-500">Consecutive losses</span>
                      <span className="text-rose-600 font-black">
                        {autoPilotConsecutiveLosses} / {AUTOPILOT_MAX_CONSECUTIVE_LOSSES}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <p className="text-[9px] text-slate-400 leading-relaxed">
                Searches hold lengths up to {MAX_HOLD_TICKS_SEARCHED} ticks against Deriv's
                own real survival history for this symbol/rate, using a statistically
                conservative (99% confidence) survival estimate so a thin apparent edge that's
                really just sampling noise gets rejected. A second, independent check compares
                the market's actual last-20-tick price swing against the width of the barrier
                being quoted right now - historical stats can't see a live volatility spike,
                so a trade gets held even when the numbers look favorable if price action is
                already too close to the barrier. Also scans every other supported market in
                the background and switches the chart to whichever one currently has a real
                edge - the symbol you have open isn't always the one with an edge right now,
                so holding steady on it would mean missing a trade elsewhere.
              </p>
            </div>

            {/* AUTOPILOT REASONING LOG — observe -> decide -> (act -> settle)
                made visible, with real settlement outcomes linked back. */}
            {autoPilotEnabled && (
              <div className="rounded-2xl border border-slate-200 bg-slate-950 p-3 space-y-1.5 max-h-64 overflow-y-auto">
                <h3 className="text-[9px] font-black uppercase text-slate-400 tracking-wider pb-1 sticky top-0 bg-slate-950">
                  Reasoning Log
                </h3>
                {autoPilotLog.length === 0 && (
                  <p className="text-[10px] text-slate-500 font-mono">Analyzing first quote…</p>
                )}
                {autoPilotLog.map((entry) => (
                  <div
                    key={entry.id}
                    className="text-[10px] font-mono border-b border-slate-800 pb-1.5 last:border-0"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`font-black ${
                          entry.decision === "entered" ? "text-emerald-400" : "text-slate-500"
                        }`}
                      >
                        {entry.decision === "entered" ? "● ENTERED" : "○ held"}
                      </span>
                      <span className="text-slate-500">
                        {new Date(entry.time * 1000).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="text-slate-400">
                      n={entry.sampleSize} · hold={entry.bestHoldTicks}t · surv=
                      {(entry.wilsonSurvivalAtHold * 100).toFixed(0)}% · EV=
                      <span className={entry.ev >= 0 ? "text-emerald-400" : "text-rose-400"}>
                        ${entry.ev.toFixed(3)}
                      </span>
                      {" "}· vol=
                      <span className={entry.volRatio < VOL_GATE_MAX_RATIO ? "text-emerald-400" : "text-rose-400"}>
                        {entry.volRatio.toFixed(2)}x
                      </span>
                    </div>
                    {entry.outcome && (
                      <div
                        className={`font-black ${
                          entry.outcome === "win" ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        → settled {entry.outcome === "win" ? "WIN" : "LOSS"}:{" "}
                        {entry.outcomeProfit! >= 0 ? "+" : ""}${entry.outcomeProfit!.toFixed(2)}
                      </div>
                    )}
                    {entry.decision === "entered" && !entry.outcome && (
                      <div className="text-sky-400">→ waiting for settlement…</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Growth Rate Selector (manual trading - autopilot sets this itself) */}
            <div className="space-y-1.5">
              <span className="text-[10px] text-slate-400 uppercase font-black tracking-wider block">
                Growth Rate {autoPilotEnabled && <span className="text-emerald-500 normal-case">(set by autopilot)</span>}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {GROWTH_RATES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    disabled={!!openContract || autoPilotEnabled}
                    onClick={() => setGrowthRate(r)}
                    className={`py-2 rounded-xl text-xs font-black font-mono transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      growthRate === r
                        ? "bg-[#f0b90b] text-white shadow-xs"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {r * 100}%
                  </button>
                ))}
              </div>
            </div>

            {/* Stake Input */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400 uppercase font-black block tracking-wider">
                  Stake Amount (USD)
                </span>
                <label className="flex items-center gap-1.5 text-[9px] text-slate-500 font-bold uppercase cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useBankrollStaking}
                    onChange={(e) => setUseBankrollStaking(e.target.checked)}
                    className="cursor-pointer"
                  />
                  Bankroll %
                </label>
              </div>
              {useBankrollStaking ? (
                <div className="space-y-1">
                  <div className="flex items-center bg-slate-50 border border-slate-200 rounded-xl shadow-xs">
                    <input
                      type="number"
                      min="0.1"
                      step="0.1"
                      max="100"
                      value={bankrollPct}
                      onChange={(e) => setBankrollPct(Math.max(0.1, Math.min(100, Number(e.target.value))))}
                      className="w-full bg-transparent py-2.5 pl-3 border-none text-slate-800 font-black text-sm font-mono focus:outline-none"
                    />
                    <span className="px-3 text-[10px] text-slate-400 font-black font-mono">% of balance</span>
                  </div>
                  <p className="text-[9px] text-slate-400 font-mono">
                    = ${bankrollStake.toFixed(2)} of ${balance.toFixed(2)} balance (researched convention: 1-2%)
                    {accuCalibration?.applied && effectiveStake !== bankrollStake
                      ? ` -> calibrated to $${effectiveStake.toFixed(2)} (${accuCalibration.multiplier}x)`
                      : ""}
                  </p>
                </div>
              ) : (
                <div className="flex items-center bg-slate-50 border border-slate-200 rounded-xl shadow-xs">
                  <span className="px-3 text-slate-400 font-black font-mono">$</span>
                  <input
                    type="number"
                    min="1"
                    disabled={!!openContract}
                    value={stake}
                    onChange={(e) => setStake(Math.max(1, Number(e.target.value)))}
                    className="w-full bg-transparent py-2.5 border-none text-slate-800 font-black text-sm font-mono focus:outline-none disabled:opacity-50"
                  />
                  <span className="px-3 text-[10px] text-slate-400 font-black font-mono">USD</span>
                </div>
              )}
            </div>

            {/* Session Profit-Lock / Stop-Loss (risk management, not an edge) */}
            <div className="space-y-1.5">
              <span className="text-[10px] text-slate-400 uppercase font-black block tracking-wider">
                Session Profit-Lock / Stop-Loss
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <div className="flex items-center bg-slate-50 border border-slate-200 rounded-xl shadow-xs">
                  <input
                    type="number"
                    min="0.1"
                    step="0.5"
                    value={sessionProfitLockPct}
                    onChange={(e) => setSessionProfitLockPct(Math.max(0.1, Number(e.target.value)))}
                    className="w-full bg-transparent py-2 pl-3 border-none text-emerald-700 font-black text-xs font-mono focus:outline-none"
                  />
                  <span className="px-2 text-[9px] text-slate-400 font-black font-mono">% lock</span>
                </div>
                <div className="flex items-center bg-slate-50 border border-slate-200 rounded-xl shadow-xs">
                  <input
                    type="number"
                    min="0.1"
                    step="0.5"
                    value={sessionStopLossPct}
                    onChange={(e) => setSessionStopLossPct(Math.max(0.1, Number(e.target.value)))}
                    className="w-full bg-transparent py-2 pl-3 border-none text-rose-700 font-black text-xs font-mono focus:outline-none"
                  />
                  <span className="px-2 text-[9px] text-slate-400 font-black font-mono">% stop</span>
                </div>
              </div>
              {sessionStartBalance !== null ? (
                <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-[10px] font-mono">
                  <span className="text-slate-500">
                    Session P&amp;L (from ${sessionStartBalance.toFixed(2)})
                    {sessionHaltReason && (
                      <span className="text-rose-500 font-black">
                        {" "}· paused ({sessionHaltReason === "profit_lock" ? "profit lock" : "stop loss"})
                      </span>
                    )}
                  </span>
                  <span className={`font-black ${balance - sessionStartBalance >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                    {balance - sessionStartBalance >= 0 ? "+" : ""}${(balance - sessionStartBalance).toFixed(2)}{" "}
                    ({((balance - sessionStartBalance) / sessionStartBalance * 100).toFixed(1)}%)
                  </span>
                </div>
              ) : (
                <p className="text-[9px] text-slate-400 font-mono">No active session yet - starts when autopilot is first enabled.</p>
              )}
              <button
                type="button"
                onClick={handleResetSession}
                className="w-full text-[9px] text-slate-500 hover:text-slate-700 font-bold uppercase tracking-wider cursor-pointer underline"
              >
                Reset Session
              </button>
              <p className="text-[9px] text-slate-400 leading-relaxed">
                Bounds variance/ruin - does not change expected value. Autopilot auto-pauses when realized
                session P&amp;L crosses either bound; re-enable manually after reviewing.
              </p>
            </div>

            {/* Take Profit Input (manual trading - autopilot sets this itself) */}
            <div className="space-y-1.5">
              <span className="text-[10px] text-slate-400 uppercase font-black block tracking-wider">
                Take Profit (optional, USD) {autoPilotEnabled && <span className="text-emerald-500 normal-case">(set by autopilot)</span>}
              </span>
              <div className="flex items-center bg-slate-50 border border-slate-200 rounded-xl shadow-xs">
                <span className="px-3 text-slate-400 font-black font-mono">$</span>
                <input
                  type="number"
                  min="0"
                  disabled={!!openContract || autoPilotEnabled}
                  placeholder="Auto-close at profit"
                  value={takeProfit}
                  onChange={(e) => setTakeProfit(e.target.value)}
                  className="w-full bg-transparent py-2.5 border-none text-slate-800 font-black text-sm font-mono focus:outline-none disabled:opacity-50 placeholder:text-slate-300"
                />
                <span className="px-3 text-[10px] text-slate-400 font-black font-mono">USD</span>
              </div>
            </div>


            {/* Barrier Info Card */}
            <div className="bg-slate-50 rounded-xl border border-slate-200 p-3.5 text-xs font-mono space-y-2 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 font-semibold">
                <span>High Barrier</span>
                <span className="text-slate-800 font-black">
                  {!isNaN(highBarrierNum) ? highBarrierNum.toFixed(activePipSize) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-500 font-semibold">
                <span>Low Barrier</span>
                <span className="text-slate-800 font-black">
                  {!isNaN(lowBarrierNum) ? lowBarrierNum.toFixed(activePipSize) : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-500 font-semibold">
                <span>Barrier Width</span>
                <span className="text-amber-600 font-black">
                  {proposal?.barrierPercentage || "—"}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-500 font-semibold border-t border-slate-200 pt-2">
                <span>Max Payout</span>
                <span className="text-emerald-600 font-black">
                  {proposal?.maxPayout ? `$${proposal.maxPayout.toFixed(2)}` : "—"}
                </span>
              </div>
            </div>
          </div>

          {/* Action Button */}
          <div className="space-y-3 pt-4 border-t border-slate-100">
            {openContract ? (
              <button
                type="button"
                disabled={!openContract.is_valid_to_sell || isClosing}
                onClick={handleClose}
                className="w-full bg-[#f6465d] hover:bg-[#e03e54] disabled:bg-slate-200 disabled:text-slate-400 text-white font-black py-3.5 rounded-xl flex items-center justify-center space-x-2 transition duration-200 shadow-md shadow-rose-500/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
                <span className="text-xs font-black uppercase tracking-wider">
                  {isClosing
                    ? "Closing..."
                    : openContract.is_valid_to_sell
                      ? `Close @ $${openContract.profit.toFixed(2)}`
                      : "Waiting for sell window..."}
                </span>
              </button>
            ) : autoPilotEnabled ? (
              <div className="w-full bg-emerald-50 border border-emerald-200 rounded-xl py-3.5 px-4 flex items-center justify-center space-x-2">
                <Zap className="w-4 h-4 text-emerald-500 animate-pulse" />
                <span className="text-[11px] font-black uppercase tracking-wider text-emerald-700">
                  Autopilot live — buys automatically when favorable
                </span>
              </div>
            ) : (
              <button
                type="button"
                disabled={!proposal || !lastTick || wsStatus !== "connected" || isBuying}
                onClick={handleBuy}
                className="w-full bg-[#f0b90b] hover:bg-[#d9a70a] disabled:bg-slate-200 disabled:text-slate-400 text-white font-black py-3.5 rounded-xl flex items-center justify-between px-4 transition duration-200 shadow-md shadow-amber-500/10 cursor-pointer"
              >
                <div className="flex items-center space-x-2">
                  <Zap className="w-5 h-5 fill-white" />
                  <div className="text-left">
                    <span className="block text-xs font-black uppercase tracking-wider">
                      BUY ACCUMULATOR
                    </span>
                    <span className="block text-[8px] opacity-90 font-semibold font-mono">
                      {growthRate * 100}% compounding growth rate
                    </span>
                  </div>
                </div>
                <div className="text-right font-mono">
                  <span className="block text-[9px] text-white opacity-80 font-bold">
                    Payout:
                  </span>
                  <span className="block text-xs font-black">
                    {proposal?.maxPayout
                      ? `$${proposal.maxPayout.toFixed(2)}`
                      : `$${stake.toFixed(2)}`}
                  </span>
                </div>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ACCUMULATOR JOURNAL OVERLAY — same pattern as Rise/Fall's, built on
          closedContracts (populated from real proposal_open_contract
          settlement data, not a locally-recomputed guess). */}
      {isJournalOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs cursor-pointer"
            onClick={() => setIsJournalOpen(false)}
          />
          <div className="relative w-full max-w-lg bg-white h-full shadow-2xl flex flex-col z-10 font-sans text-left">
            <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <BookOpen className="w-5 h-5 text-purple-600" />
                <h3 className="font-black text-slate-900 text-sm uppercase">
                  Accumulator Trade History
                </h3>
              </div>
              <button
                onClick={() => setIsJournalOpen(false)}
                className="p-1 hover:bg-slate-200 text-slate-500 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 font-mono text-xs">
              {closedContracts.length === 0 ? (
                <div className="py-10 text-center text-slate-400">
                  No accumulator trades settled in this session yet.
                </div>
              ) : (
                closedContracts.map((c) => (
                  <div
                    key={c.contractId}
                    className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between"
                  >
                    <div>
                      <div className="font-black flex items-center space-x-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] ${
                            c.profit >= 0 ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          {c.profit >= 0 ? "WON" : "LOST"}
                        </span>
                        <span>
                          {(c.growthRate * 100).toFixed(0)}% growth on {c.symbol}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-1">
                        Contract #{c.contractId} | Stake: ${c.stake.toFixed(2)} | Entry: {c.entrySpot} | Exit:{" "}
                        {c.currentSpot}
                      </div>
                    </div>
                    <div className="text-right">
                      <span
                        className={`font-black block ${c.profit >= 0 ? "text-emerald-600" : "text-rose-500"}`}
                      >
                        {c.profit >= 0 ? "+" : ""}${c.profit.toFixed(2)}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="p-3 border-t border-slate-100 bg-slate-50">
              <p className="text-[9px] text-slate-400 leading-relaxed">
                Pulled live from Deriv's own proposal_open_contract settlement data for this
                session - the same contract IDs you'll see in Deriv's own statement/journal, so
                any mismatch there means a specific contract ID to compare field-by-field.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TOAST MESSAGES */}
      <div className="fixed bottom-4 right-4 z-50 space-y-2 pointer-events-none">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-lg text-xs font-bold flex items-center space-x-2 border border-slate-800"
          >
            <span>{toast.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
