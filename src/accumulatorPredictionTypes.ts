/**
 * AMIS ACCUMULATORS PREDICTION LEDGER — SHARED TYPES
 *
 * Pure type module (no fs / no node imports) so it can be imported from BOTH
 * the browser bundle (DerivAccumulatorTrader.tsx) and the server-side ledger
 * engine (src/accumulatorPredictionLedger.ts) without dragging node built-ins
 * into Vite.
 *
 * ACCU contracts have no direction to call — the "prediction" is the
 * EV-optimal hold length and its Wilson-bound survival estimate, computed
 * from real recent survival-tick history (see computeAccuStrategyStats in
 * DerivAccumulatorTrader.tsx). Resolution is Deriv's own authoritative
 * contract close (knockout or manual sell), never reconstructed.
 */

export type ACCUPredictionStatus = "PENDING" | "WIN" | "LOSS" | "VOID";

export interface ACCUPredictionRecord {
  id: string;
  createdAt: number;
  contractId: string;
  symbol: string;
  growthRate: number;
  stake: number;
  /** EV-optimal hold length in ticks, from real survival history at entry. */
  predictedHoldTicks: number;
  /** Wilson lower-bound survival probability at that hold length, 0-1. */
  wilsonSurvivalAtHold: number;
  targetProfitDollar: number;
  ev: number;
  /** Sample size (prior survival observations) backing the estimate. */
  sampleSize: number;

  status: ACCUPredictionStatus;
  resolvedAt: number | null;
  actualTicksSurvived: number | null;
  actualProfit: number | null;
  note: string;
}

export interface ACCUPredictionStats {
  total: number;
  pending: number;
  wins: number;
  losses: number;
  voids: number;
  /** wins / (wins+losses), % — real survival-to-profit rate. */
  hitRatePct: number | null;
  /** Average of each resolved trade's own wilsonSurvivalAtHold, % — what the strategy assumed going in. */
  avgAssumedWinRatePct: number | null;
  netProfit: number | null;
  avgTicksSurvivedVsPredicted: number | null;
}
