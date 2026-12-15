/**
 * AMIS HIGHER/LOWER PREDICTION LEDGER — SHARED TYPES
 *
 * Pure type module (no fs / no node imports) so it can be imported from BOTH
 * the browser bundle (DerivTrader.tsx) and the server-side ledger engine
 * (src/higherLowerPredictionLedger.ts) without dragging node built-ins into Vite.
 *
 * Unlike the MT5 ledger, resolution never needs to be reconstructed from
 * candles: Deriv's own `proposal_open_contract` settlement (status won/lost,
 * exit_spot, profit) is authoritative, so the resolve step is a direct report
 * from the client the moment the real contract closes.
 */

export type HLDirection = "HIGHER" | "LOWER";

/** Kimi's verified setup grade, same enum as the MT5 ledger's PredictionQuality. */
export type HLSetupQuality = "PERFECT" | "HIGH_PROBABILITY" | "VALID" | "POOR";

export type HLPredictionStatus = "PENDING" | "WIN" | "LOSS" | "VOID";

export interface HLPredictionRecord {
  id: string;
  createdAt: number;
  /** Deriv's real contract_id (the client only records after the buy confirms). */
  contractId: string;
  symbol: string;
  direction: HLDirection;
  entryPrice: number;
  barrierOffset: number;
  stake: number;
  payout: number;
  confidencePct: number;
  setupQuality: HLSetupQuality;
  decisionScore: number | null;
  /** The decision pipeline's own target win probability for this trade's barrier distance, 0-1. */
  targetWinProbability: number | null;
  durationValue: number;
  durationUnit: "t" | "m";

  status: HLPredictionStatus;
  resolvedAt: number | null;
  exitPrice: number | null;
  profit: number | null;
  note: string;
}

export interface HLPredictionStats {
  total: number;
  pending: number;
  wins: number;
  losses: number;
  voids: number;
  /** wins / (wins+losses), % */
  hitRatePct: number | null;
  /** Average of each resolved trade's own targetWinProbability, % — what the strategy assumed going in. */
  avgAssumedWinRatePct: number | null;
  netProfit: number | null;
  byQuality: Record<HLSetupQuality, { total: number; wins: number; losses: number; hitRatePct: number | null }>;
}
