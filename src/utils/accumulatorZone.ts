// Accumulator range maths. On every tick Deriv draws a new range around the tick before
// it; a tick on or outside that range ends the trade. The size of the range depends only
// on the market and the growth rate, and comes from Deriv (`contracts_for`).

export interface ChartTick {
  time: number; // epoch seconds
  value: number;
}

/** Growth rate -> size of the range, as a fraction of the previous price. */
export type BarrierOffsets = Record<string, number>;

export function readBarrierOffsets(contractsFor: any): BarrierOffsets {
  const accu = (contractsFor?.available ?? []).find((c: any) => c?.contract_type === "ACCU");
  const rates: any[] = accu?.growth_rate_range ?? [];
  const sizes: any[] = accu?.growth_rate_barrier_offsets ?? [];
  const offsets: BarrierOffsets = {};
  rates.forEach((rate, i) => {
    if (Number(sizes[i]) > 0) offsets[String(Number(rate))] = Number(sizes[i]);
  });
  return offsets;
}

export function rangeAfter(previous: number, offset: number): { upper: number; lower: number } {
  return { upper: previous * (1 + offset), lower: previous * (1 - offset) };
}

/** Would this tick have ended a trade that was open on the tick before it? */
export function endsTrade(previous: number, value: number, offset: number): boolean {
  const { upper, lower } = rangeAfter(previous, offset);
  return value >= upper || value <= lower;
}

/** Adds a tick in time order; a repeated or late tick changes nothing. */
export function appendTick(ticks: ChartTick[], tick: ChartTick, limit: number): ChartTick[] {
  if (!(tick.time > 0) || !Number.isFinite(tick.value)) return ticks;
  if (ticks.length > 0 && tick.time <= ticks[ticks.length - 1].time) return ticks;
  return [...ticks.slice(-(limit - 1)), tick];
}

export function fromHistory(times: number[], prices: number[], limit: number): ChartTick[] {
  const ticks: ChartTick[] = [];
  times.forEach((time, i) => {
    const tick = { time: Number(time), value: Number(prices[i]) };
    if (tick.time > (ticks[ticks.length - 1]?.time ?? 0) && Number.isFinite(tick.value)) ticks.push(tick);
  });
  return ticks.slice(-limit);
}
