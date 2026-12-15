/**
 * AMIS HIGHER/LOWER PREDICTION LEDGER ENGINE
 *
 * Same "observe it and see if we were right" discipline as src/mt5PredictionLedger.ts,
 * adapted to Deriv Higher/Lower: every trade the autopilot actually places
 * (moonshotSignal + decision/risk gate both cleared) is recorded, then
 * resolved the moment Deriv's own `proposal_open_contract` reports a final
 * WON/LOST status — no candle replay needed, Deriv's settlement is authoritative.
 *
 * Storage: data/higherLowerPredictions.json via src/persistence.ts (atomic writes).
 */

import { loadHigherLowerPredictions, saveHigherLowerPredictions } from "./persistence";
import { HLPredictionRecord, HLPredictionStats, HLSetupQuality, HLDirection } from "./higherLowerPredictionTypes";

export const MAX_LEDGER_RECORDS = 500;

export interface RecordHLPredictionInput {
  contractId: string;
  symbol: string;
  direction: HLDirection;
  entryPrice: number;
  barrierOffset: number;
  stake: number;
  payout: number;
  confidencePct: number;
  setupQuality: HLSetupQuality;
  decisionScore?: number | null;
  targetWinProbability?: number | null;
  durationValue: number;
  durationUnit: "t" | "m";
  now?: number;
}

export interface ResolveHLPredictionInput {
  contractId: string;
  status: "WIN" | "LOSS" | "VOID";
  exitPrice: number;
  profit: number;
  now?: number;
}

function defaultLoad(): HLPredictionRecord[] {
  const raw = loadHigherLowerPredictions<HLPredictionRecord[]>([]);
  return Array.isArray(raw) ? raw : [];
}

function defaultSave(records: HLPredictionRecord[]) {
  saveHigherLowerPredictions(records.slice(-MAX_LEDGER_RECORDS));
}

interface LedgerStorage {
  load: () => HLPredictionRecord[];
  save: (records: HLPredictionRecord[]) => void;
}

const defaultStorage: LedgerStorage = { load: defaultLoad, save: defaultSave };
let storage: LedgerStorage = defaultStorage;

export function __setHLLedgerStorageForTests(next: LedgerStorage) {
  storage = next;
}

export function __resetHLLedgerStorageForTests() {
  storage = defaultStorage;
}

function ledger(): HLPredictionRecord[] {
  return storage.load();
}

function persist(records: HLPredictionRecord[]) {
  storage.save(records);
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function listHLPredictions(): HLPredictionRecord[] {
  return ledger();
}

export function recordHLPrediction(input: RecordHLPredictionInput): HLPredictionRecord {
  const now = input.now ?? Date.now();
  const record: HLPredictionRecord = {
    id: `hl-${now}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
    contractId: input.contractId,
    symbol: input.symbol,
    direction: input.direction,
    entryPrice: input.entryPrice,
    barrierOffset: input.barrierOffset,
    stake: input.stake,
    payout: input.payout,
    confidencePct: input.confidencePct,
    setupQuality: input.setupQuality,
    decisionScore: input.decisionScore ?? null,
    targetWinProbability: input.targetWinProbability ?? null,
    durationValue: input.durationValue,
    durationUnit: input.durationUnit,
    status: "PENDING",
    resolvedAt: null,
    exitPrice: null,
    profit: null,
    note: "",
  };
  persist([...ledger(), record]);
  return record;
}

/** Resolve a prediction against Deriv's own authoritative settlement for this contract. */
export function resolveHLPrediction(input: ResolveHLPredictionInput): HLPredictionRecord | null {
  const now = input.now ?? Date.now();
  const records = ledger();
  const idx = records.findIndex((r) => r.contractId === input.contractId && r.status === "PENDING");
  if (idx === -1) return null;

  const rec = { ...records[idx] };
  rec.status = input.status;
  rec.resolvedAt = now;
  rec.exitPrice = input.exitPrice;
  rec.profit = round2(input.profit);
  rec.note =
    input.status === "WIN"
      ? `Deriv settled WON — exit ${input.exitPrice}, profit +${rec.profit}.`
      : input.status === "LOSS"
        ? `Deriv settled LOST — exit ${input.exitPrice}, profit ${rec.profit}.`
        : "Could not observe a real settlement for this contract.";

  records[idx] = rec;
  persist(records);
  return rec;
}

export function computeHLPredictionStats(records: HLPredictionRecord[]): HLPredictionStats {
  const qualities: HLSetupQuality[] = ["PERFECT", "HIGH_PROBABILITY", "VALID", "POOR"];
  const byQuality = {} as HLPredictionStats["byQuality"];
  for (const q of qualities) {
    const subset = records.filter((r) => r.setupQuality === q);
    const qWins = subset.filter((r) => r.status === "WIN").length;
    const qLosses = subset.filter((r) => r.status === "LOSS").length;
    byQuality[q] = {
      total: subset.length,
      wins: qWins,
      losses: qLosses,
      hitRatePct: qWins + qLosses > 0 ? round2((qWins / (qWins + qLosses)) * 100) : null,
    };
  }

  const wins = records.filter((r) => r.status === "WIN");
  const losses = records.filter((r) => r.status === "LOSS");
  const directional = wins.length + losses.length;

  const resolvedWithTarget = records.filter(
    (r) => (r.status === "WIN" || r.status === "LOSS") && typeof r.targetWinProbability === "number"
  );
  const avgAssumed =
    resolvedWithTarget.length > 0
      ? round2(
          (resolvedWithTarget.reduce((s, r) => s + (r.targetWinProbability as number), 0) /
            resolvedWithTarget.length) *
            100
        )
      : null;

  const resolvedProfit = records.filter((r) => r.status === "WIN" || r.status === "LOSS");
  const netProfit =
    resolvedProfit.length > 0 ? round2(resolvedProfit.reduce((s, r) => s + (r.profit ?? 0), 0)) : null;

  return {
    total: records.length,
    pending: records.filter((r) => r.status === "PENDING").length,
    wins: wins.length,
    losses: losses.length,
    voids: records.filter((r) => r.status === "VOID").length,
    hitRatePct: directional > 0 ? round2((wins.length / directional) * 100) : null,
    avgAssumedWinRatePct: avgAssumed,
    netProfit,
    byQuality,
  };
}

export function emptyHLStats(): HLPredictionStats {
  return computeHLPredictionStats([]);
}
