/**
 * REVERSAL EARLY EXIT - decides when the MT5 autopilot closes a trade that is in
 * profit because the 15-minute trend has turned against it. No I/O: the caller
 * sends the order and reports back with closeFailed().
 *
 * It reads the scanner's M15 trend, not its overall `bias`: that one scores
 * opportunity rather than direction and stays NEUTRAL even in strong downtrends,
 * so it can never show a trend turning down.
 */

/** Magic number mt5_connector.py puts on every order AMIS places. */
export const AMIS_MAGIC = 234000;
/** A trade must be up by more than this (account currency) to be closed early. */
export const MIN_EXIT_PROFIT = 0.1;
/** An older scan says nothing reliable about the current trend. */
export const MAX_SCAN_AGE_MS = 60_000;
export const CLOSE_RETRY_MS = 60_000;

export interface ExitPosition {
  ticket: number;
  symbol: string;
  type: "BUY" | "SELL";
  profit: number;
  magic?: number;
}

export interface TrendScan {
  scannedAt: number;
  rows: Array<{ symbol: string; timeframes: { M15: string } }>;
}

const AGAINST = { BUY: "BEARISH", SELL: "BULLISH" } as const;

export class ReversalExitWatcher {
  /** Trades seen while the trend was not against them, so a later turn is a real reversal. */
  private readonly trendWasFine = new Set<number>();
  private readonly nextAttemptAt = new Map<number, number>();

  /** Trades to close now. Each one is returned once, unless closeFailed() is called. */
  takeExits<P extends ExitPosition>(positions: P[], scan: TrendScan, now: number): P[] {
    if (now - scan.scannedAt > MAX_SCAN_AGE_MS) return [];

    return positions.filter((pos) => {
      // Trades opened by hand in MT5, or by another robot, are not ours to close.
      if (pos.magic !== AMIS_MAGIC) return false;

      const trend = scan.rows.find((row) => row.symbol === pos.symbol)?.timeframes?.M15;
      if (trend !== "BULLISH" && trend !== "BEARISH" && trend !== "NEUTRAL") return false;
      if (trend !== AGAINST[pos.type]) {
        this.trendWasFine.add(pos.ticket);
        return false;
      }

      if (!this.trendWasFine.has(pos.ticket) || !(pos.profit > MIN_EXIT_PROFIT)) return false;
      if (now < (this.nextAttemptAt.get(pos.ticket) ?? 0)) return false;
      this.nextAttemptAt.set(pos.ticket, Infinity);
      return true;
    });
  }

  /** MT5 refused or did not answer: allow another try later, not on every poll. */
  closeFailed(ticket: number, now: number): void {
    this.nextAttemptAt.set(ticket, now + CLOSE_RETRY_MS);
  }
}
