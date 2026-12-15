/**
 * AMIS ACCUMULATORS PREDICTION LEDGER ENGINE
 *
 * Same "observe it and see if we were right" discipline as
 * src/mt5PredictionLedger.ts and src/higherLowerPredictionLedger.ts, adapted
 * to ACCU: every autopilot entry records its EV-optimal hold length and
 * Wilson survival estimate, then is resolved the moment Deriv's own
 * `proposal_open_contract` reports the contract closed (knockout or manual
 * sell) — no reconstruction needed, Deriv's settlement is authoritative.
 *
 * Storage: data/accumulatorPredictions.json via src/persistence.ts (atomic writes).
 */

import { loadAccumulatorPredictions, saveAccumulatorPredictions } from "./persistence";
import { ACCUPredictionRecord, ACCUPredictionStats } from "./accumulatorPredictionTypes";

export const MAX_LEDGER_RECORDS = 500;

export interface RecordACCUPredictionInput {
  contractId: string;
  symbol: string;
  growthRate: number;
  stake: number;
  predictedHoldTicks: number;
  wilsonSurvivalAtHold: number;
  targetProfitDollar: number;
  ev: number;
  sampleSize: number;
  now?: number;
}

export interface ResolveACCUPredictionInput {
  contractId: string;
  actualTicksSurvived: number;
  actualProfit: number;
  now?: number;
}

function defaultLoad(): ACCUPredictionRecord[] {
  const raw = loadAccumulatorPredictions<ACCUPredictionRecord[]>([]);
  return Array.isArray(raw) ? raw : [];
}

function defaultSave(records: ACCUPredictionRecord[]) {
  saveAccumulatorPredictions(records.slice(-MAX_LEDGER_RECORDS));
}

interface LedgerStorage {
  load: () => ACCUPredictionRecord[];
  save: (records: ACCUPredictionRecord[]) => void;
}

const defaultStorage: LedgerStorage = { load: defaultLoad, save: defaultSave };
let storage: LedgerStorage = defaultStorage;

export function __setACCULedgerStorageForTests(next: LedgerStorage) {
  storage = next;
}

export function __resetACCULedgerStorageForTests() {
  storage = defaultStorage;
}

function ledger(): ACCUPredictionRecord[] {
  return storage.load();
}

function persist(records: ACCUPredictionRecord[]) {
  storage.save(records);
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function listACCUPredictions(): ACCUPredictionRecord[] {
  return ledger();
}

export function recordACCUPrediction(input: RecordACCUPredictionInput): ACCUPredictionRecord {
  const now = input.now ?? Date.now();
  const record: ACCUPredictionRecord = {
    id: `accu-${now}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
    contractId: input.contractId,
    symbol: input.symbol,
    growthRate: input.growthRate,
    stake: input.stake,
    predictedHoldTicks: input.predictedHoldTicks,
    wilsonSurvivalAtHold: input.wilsonSurvivalAtHold,
    targetProfitDollar: input.targetProfitDollar,
    ev: input.ev,
    sampleSize: input.sampleSize,
    status: "PENDING",
    resolvedAt: null,
    actualTicksSurvived: null,
    actualProfit: null,
    note: "",
  };
  persist([...ledger(), record]);
  return record;
}

/** Resolve a prediction against Deriv's own authoritative contract close. */
export function resolveACCUPrediction(input: ResolveACCUPredictionInput): ACCUPredictionRecord | null {
  const now = input.now ?? Date.now();
  const records = ledger();
  const idx = records.findIndex((r) => r.contractId === input.contractId && r.status === "PENDING");
  if (idx === -1) return null;

  const rec = { ...records[idx] };
  rec.resolvedAt = now;
  rec.actualTicksSurvived = input.actualTicksSurvived;
  rec.actualProfit = round2(input.actualProfit);
  rec.status = input.actualProfit > 0 ? "WIN" : "LOSS";
  rec.note =
    rec.status === "WIN"
      ? `Closed in profit after ${input.actualTicksSurvived} ticks (predicted hold ${rec.predictedHoldTicks}) — +${rec.actualProfit}.`
      : `Knocked out / closed at a loss after ${input.actualTicksSurvived} ticks (predicted hold ${rec.predictedHoldTicks}) — ${rec.actualProfit}.`;

  records[idx] = rec;
  persist(records);
  return rec;
}

export function computeACCUPredictionStats(records: ACCUPredictionRecord[]): ACCUPredictionStats {
  const wins = records.filter((r) => r.status === "WIN");
  const losses = records.filter((r) => r.status === "LOSS");
  const directional = wins.length + losses.length;

  const resolved = records.filter((r) => r.status === "WIN" || r.status === "LOSS");
  const avgAssumed =
    resolved.length > 0
      ? round2((resolved.reduce((s, r) => s + r.wilsonSurvivalAtHold, 0) / resolved.length) * 100)
      : null;
  const netProfit = resolved.length > 0 ? round2(resolved.reduce((s, r) => s + (r.actualProfit ?? 0), 0)) : null;

  const withTicks = resolved.filter((r) => typeof r.actualTicksSurvived === "number");
  const avgTicksDelta =
    withTicks.length > 0
      ? round2(
          withTicks.reduce((s, r) => s + ((r.actualTicksSurvived as number) - r.predictedHoldTicks), 0) /
            withTicks.length
        )
      : null;

  return {
    total: records.length,
    pending: records.filter((r) => r.status === "PENDING").length,
    wins: wins.length,
    losses: losses.length,
    voids: records.filter((r) => r.status === "VOID").length,
    hitRatePct: directional > 0 ? round2((wins.length / directional) * 100) : null,
    avgAssumedWinRatePct: avgAssumed,
    netProfit,
    avgTicksSurvivedVsPredicted: avgTicksDelta,
  };
}

export function emptyACCUStats(): ACCUPredictionStats {
  return computeACCUPredictionStats([]);
}
