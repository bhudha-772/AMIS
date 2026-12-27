/**
 * SETUP GATE - decides whether the MT5 autopilot may turn a setup into an order.
 *
 * On a demo account the signal-quality checks only advise: the owner wants to see
 * the bot trade end to end there. On a real account, or when the type is not known,
 * they block.
 */

/** From MT5's trade mode. "unknown" is anything that is not clearly demo or real. */
export type Mt5AccountType = "demo" | "real" | "unknown";

/** JYSR, the local engine, needs at least this confidence to trade off demo. */
export const JYSR_MIN_CONFIDENCE = 65;

export interface SetupChecks {
  /** Kimi approved the setup, or the session-scalp rule did. */
  verified: boolean;
  /** Kimi was unreachable, so the verdict came from the local stand-in. */
  isFallbackVerdict: boolean;
  /** JYSR itself calls the direction being traded. */
  jysrAgrees: boolean;
  jysrConfidence: number;
  /** The learned gate said yes / said no. Both are false when it could not run. */
  gateApproved: boolean;
  gateBlocked: boolean;
  counterTrend: boolean;
  intoRaid: boolean;
}

export function isSetupAllowed(account: Mt5AccountType, c: SetupChecks): boolean {
  if (account === "demo") {
    return c.verified || c.jysrAgrees || (c.isFallbackVerdict && c.gateApproved);
  }
  const jysrSure = c.jysrAgrees && c.jysrConfidence >= JYSR_MIN_CONFIDENCE;
  const authorised = c.verified || (c.gateApproved && (c.isFallbackVerdict || jysrSure));
  return authorised && !c.gateBlocked && !c.counterTrend && !c.intoRaid;
}
