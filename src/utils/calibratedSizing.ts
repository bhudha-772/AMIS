/**
 * CALIBRATED SIZING — shared by the Higher/Lower and Accumulators autopilots.
 *
 * Scales the base stake by how well the strategy's OWN predicted win rate has
 * matched its MEASURED win rate on real settled outcomes, bounded so a short
 * losing/winning streak can't push size to zero or runaway. This does not
 * invent an edge: it only makes the stake track whatever edge (or lack of
 * one) the resolved ledger actually shows, the same convention used by
 * calibration-based position sizing in other disciplined trading systems
 * (bounded multiplier on measured hit rate vs. the model's own assumed rate).
 *
 * Pure function, no I/O — callers fetch the ledger stats, then call this.
 */

export interface CalibratedSizingInput {
  baseStake: number;
  /** Measured win rate on resolved (WIN+LOSS) predictions, 0-100. Null if no resolved rows yet. */
  measuredHitRatePct: number | null;
  /** The strategy's own assumed/target win rate for these trades, 0-100. */
  assumedWinRatePct: number;
  /** Resolved (WIN+LOSS) sample size backing measuredHitRatePct. */
  sampleSize: number;
  /** Resolved rows required before calibration kicks in. Default 20. */
  minSamplesForCalibration?: number;
  /** Floor on the multiplier. Default 0.25. */
  minMultiplier?: number;
  /** Ceiling on the multiplier. Default 1.5. */
  maxMultiplier?: number;
  /** Minimum stake after calibration, in the same currency units as baseStake. Default 1. */
  minStake?: number;
}

export interface CalibratedSizingResult {
  multiplier: number;
  calibratedStake: number;
  applied: boolean;
  reason: string;
}

export function computeCalibratedStake(input: CalibratedSizingInput): CalibratedSizingResult {
  const minSamples = input.minSamplesForCalibration ?? 20;
  const minMult = input.minMultiplier ?? 0.25;
  const maxMult = input.maxMultiplier ?? 1.5;
  const minStake = input.minStake ?? 1;

  if (
    input.measuredHitRatePct == null ||
    !Number.isFinite(input.measuredHitRatePct) ||
    input.sampleSize < minSamples ||
    !(input.assumedWinRatePct > 0)
  ) {
    return {
      multiplier: 1,
      calibratedStake: round2(Math.max(minStake, input.baseStake)),
      applied: false,
      reason: `Not enough resolved predictions yet (${input.sampleSize}/${minSamples}) — using base stake.`,
    };
  }

  const rawRatio = input.measuredHitRatePct / input.assumedWinRatePct;
  const multiplier = round2(clamp(rawRatio, minMult, maxMult));
  const calibratedStake = round2(Math.max(minStake, input.baseStake * multiplier));

  return {
    multiplier,
    calibratedStake,
    applied: true,
    reason:
      `Measured hit rate ${input.measuredHitRatePct.toFixed(1)}% vs assumed ${input.assumedWinRatePct.toFixed(1)}% ` +
      `(n=${input.sampleSize}) -> ${multiplier}x` +
      (rawRatio < minMult || rawRatio > maxMult ? ` (clamped from ${round2(rawRatio)}x)` : ""),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}
