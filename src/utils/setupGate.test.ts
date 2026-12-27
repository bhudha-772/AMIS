/**
 * Setup gate tests. Run with: npx tsx src/utils/setupGate.test.ts
 */
import { isSetupAllowed, JYSR_MIN_CONFIDENCE, type Mt5AccountType, type SetupChecks } from "./setupGate";

let passed = 0;
let failed = 0;
function assert(condition: boolean, name: string) {
  if (condition) passed++;
  else { failed++; console.error(`[FAIL] ${name}`); }
}

console.log("=== Running Setup Gate Tests ===");

const NOTHING: SetupChecks = {
  verified: false, isFallbackVerdict: false, jysrAgrees: false, jysrConfidence: 0,
  gateApproved: false, gateBlocked: false, counterTrend: false, intoRaid: false,
};
const allowed = (account: Mt5AccountType, checks: Partial<SetupChecks>) => isSetupAllowed(account, { ...NOTHING, ...checks });

const verified = { verified: true };
const jysr = { jysrAgrees: true, jysrConfidence: 90 };
const fallback = { isFallbackVerdict: true };

for (const account of ["demo", "real", "unknown"] as const) {
  assert(!allowed(account, {}), `${account}: nobody approved it`);
  assert(allowed(account, verified), `${account}: a verified setup with clean checks trades`);
  assert(!allowed(account, fallback), `${account}: the stand-in verdict alone never trades`);
  assert(allowed(account, { ...fallback, gateApproved: true }), `${account}: stand-in verdict the learned gate approved`);
  assert(allowed(account, { ...jysr, gateApproved: true }), `${account}: JYSR signal the learned gate approved`);
}

for (const objection of ["counterTrend", "intoRaid", "gateBlocked"] as const) {
  assert(allowed("demo", { ...verified, [objection]: true }), `demo: ${objection} only advises`);
  assert(!allowed("real", { ...verified, [objection]: true }), `real: ${objection} blocks`);
  assert(!allowed("unknown", { ...verified, [objection]: true }), `unknown: ${objection} blocks`);
}

assert(allowed("demo", jysr), "demo: a JYSR signal may trade before the learned gate exists");
assert(!allowed("real", jysr), "real: a JYSR signal needs the learned gate's approval");
assert(!allowed("unknown", jysr), "unknown: a JYSR signal needs the learned gate's approval");
assert(!allowed("real", { ...jysr, gateApproved: true, jysrConfidence: JYSR_MIN_CONFIDENCE - 1 }), "real: JYSR not sure enough");
assert(allowed("real", { ...jysr, gateApproved: true, jysrConfidence: JYSR_MIN_CONFIDENCE }), "real: JYSR just sure enough");

console.log(`=== Setup Gate Tests: ${passed} passed, ${failed} failed ===`);
process.exit(failed > 0 ? 1 : 0);
