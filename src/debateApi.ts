/**
 * TRADE DEBATE (MT5) - one AI argues for the trade and one against it, each without
 * seeing the other. A third call judges the two cases. The judge sees them as "Case A"
 * and "Case B" in random order, so it cannot favour the trade itself.
 */

import type { Arguments } from "./utils/tradeDebate";
import { InputError, parseSymbol } from "./serverSecurity";

export type AskAI = (prompt: string, schema: object, system: string) => Promise<any>;

const text = { type: "string" };
const caseSchema = {
  type: "object",
  properties: { points: { type: "array", items: text } },
  required: ["points"],
  additionalProperties: false,
};
const verdictSchema = {
  type: "object",
  properties: { caseA: { type: "number" }, caseB: { type: "number" }, reason: text },
  required: ["caseA", "caseB", "reason"],
  additionalProperties: false,
};

const RULES =
  "Use only the facts given and quote their numbers. Never invent data, news or price levels. " +
  "Do not use anything you remember about this market. Write plain short sentences.";

export interface DebateRequest { symbol: string; side: "BUY" | "SELL"; facts: string[] }

export function parseDebateRequest(body: any): DebateRequest {
  const { side, facts } = body ?? {};
  if (side !== "BUY" && side !== "SELL") throw new InputError("side must be BUY or SELL");
  if (!Array.isArray(facts) || facts.length < 3 || facts.length > 40 || !facts.every((f) => typeof f === "string" && f.length <= 1500)) {
    throw new InputError("facts must be 3 to 40 short texts");
  }
  return { symbol: parseSymbol(body.symbol), side, facts };
}

function readPoints(answer: any): string[] {
  const points = (Array.isArray(answer?.points) ? answer.points : [])
    .filter((p: unknown) => typeof p === "string" && p.trim())
    .slice(0, 4)
    .map((p: string) => p.trim().slice(0, 300));
  if (points.length === 0) throw new Error("One side of the debate gave no arguments.");
  return points;
}

export async function runDebate({ symbol, side, facts }: DebateRequest, ask: AskAI, forIsA = Math.random() < 0.5): Promise<Arguments> {
  const trade = `${side === "BUY" ? "buying" : "selling"} ${symbol} now`;
  const brief = `Facts:\n${facts.map((f) => `- ${f}`).join("\n")}`;
  const makeCase = (stance: string) =>
    ask(
      `${brief}\n\nMake the strongest honest case ${stance} ${trade}, with the stop and target above. Give 2 to 4 points, strongest first. Reply as JSON: {"points": ["..."]}`,
      caseSchema,
      `You are one side in a trading debate. ${RULES}`,
    ).then(readPoints);
  const [pro, con] = await Promise.all([makeCase("FOR"), makeCase("AGAINST")]);

  const show = (points: string[]) => points.map((p) => `- ${p}`).join("\n");
  const verdict = await ask(
    `${brief}\n\nTwo traders disagree about ${trade}.\n\nCase A:\n${show(forIsA ? pro : con)}\n\nCase B:\n${show(forIsA ? con : pro)}\n\n` +
      `Score each case from 0 to 100 on how well the facts support it. Give no credit for points the facts do not support. ` +
      `Reply as JSON: {"caseA": 0, "caseB": 0, "reason": "one sentence"}. In the reason, name the deciding fact and do not write "Case A" or "Case B".`,
    verdictSchema,
    `You are the neutral judge of a trading debate. Most trades have no edge, so do not lean towards trading. ${RULES}`,
  );
  const a = Number(verdict?.caseA), b = Number(verdict?.caseB);
  if (!(a >= 0 && a <= 100 && b >= 0 && b <= 100 && a + b > 0)) throw new Error("The judge gave no usable score.");
  const forScore = forIsA ? a : b;
  return { for: pro, against: con, forShare: (forScore / (a + b)) * 100, judge: String(verdict.reason ?? "").trim().slice(0, 400) };
}
