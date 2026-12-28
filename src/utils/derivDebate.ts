// The debate for Deriv's Higher/Lower and Accumulators pages. A trade there is over in
// seconds and an AI debate takes a minute or more, so both sides argue from numbers.

import { DerivHistory, type MarketHistory } from "./derivHistory";
import {
  argue, decide, derivVotes, ownResults, recentSpeed, replayAccumulator, replayHigherLower, replayPoints,
  type Debate, type Point,
} from "./tradeDebate";

const TICKS = 10000;
const REFRESH_MS = 5 * 60 * 1000;

export interface OwnTrade { profit: number; stake: number }

interface Common {
  symbol: string;
  balance: number;
  /** The newest ticks, for how fast the market is moving now. */
  live: number[];
  /** Finished trades of this kind on this market. */
  own: OwnTrade[];
}

export class DerivDebater {
  private feed = new DerivHistory();
  private kept = new Map<string, { loadedAt: number; data: Promise<MarketHistory> }>();

  /** Past ticks. Loading takes up to 20 seconds, so old ones are used while newer ones load. */
  private history(symbol: string): Promise<MarketHistory> {
    const known = this.kept.get(symbol);
    if (known && Date.now() - known.loadedAt < REFRESH_MS) return known.data;
    const data = this.feed.load(symbol, TICKS, () => {});
    if (!known) {
      this.kept.set(symbol, { loadedAt: Date.now(), data });
      data.catch(() => this.kept.delete(symbol));
      return data;
    }
    known.loadedAt = Date.now(); // one refresh at a time; if it fails, try again in five minutes
    data.then(() => this.kept.set(symbol, { loadedAt: Date.now(), data }), () => {});
    return known.data;
  }

  /** Starts loading a market's past ticks, so that the first debate does not have to wait. */
  prepare(symbol: string) {
    this.history(symbol).catch(() => {}); // the debate itself reports a failure
  }

  async higherLower(idea: Common & {
    side: "HIGHER" | "LOWER"; offset: number; ticks: number;
    /** The stake for a given payout: some recovery stakes depend on it. */
    stake: (payout: number) => number;
    aiConfidence: number; drift?: string;
  }): Promise<Debate> {
    const offset = Math.abs(idea.offset);
    const { prices } = await this.history(idea.symbol);
    const payout = await this.feed.higherLowerPayout(idea.symbol, idea.side, idea.side === "HIGHER" ? -offset : offset, idea.ticks);
    const { replay, anyTime } = replayHigherLower(prices, idea.side, { offset, payout, ticks: idea.ticks });
    const points: Point[] = [
      ...replayPoints(replay),
      ...ownResults(idea.own.map((t) => t.profit), idea.own.map((t) => t.stake)),
      { leans: idea.aiConfidence >= 75, weight: 1, text: `The AI signal is ${Math.round(idea.aiConfidence)}% sure (75% or more counts for it).` },
    ];
    if (idea.drift === "HIGHER" || idea.drift === "LOWER") {
      points.push({ leans: idea.drift === idea.side, weight: 1, text: `This market has been drifting ${idea.drift === "HIGHER" ? "up" : "down"}.` });
    }
    const votes = derivVotes({
      stake: idea.stake(payout), balance: idea.balance, speed: recentSpeed(prices, idea.live), anyTime,
    });
    return decide({ symbol: idea.symbol, side: idea.side }, votes, replay, argue(points));
  }

  async accumulator(idea: Common & {
    growth: number; hold: number; stake: number; calmLimit: number; calm: number;
    /** Average result of Deriv's own last 100 trades, per 1 staked. */
    derivRuns: number;
  }): Promise<Debate> {
    const { prices, offsets } = await this.history(idea.symbol);
    const offset = offsets[String(idea.growth)];
    if (!offset) throw new Error("Deriv has not sent the range size for this market.");
    const { replay, anyTime } = replayAccumulator(prices, { offset, growth: idea.growth, hold: idea.hold, calmLimit: idea.calmLimit });
    const points: Point[] = [
      ...replayPoints(replay),
      ...ownResults(idea.own.map((t) => t.profit), idea.own.map((t) => t.stake)),
      { leans: idea.derivRuns > 0, weight: 1, text: `Deriv's own last 100 runs point to ${idea.derivRuns > 0 ? "a gain" : "a loss"} at this hold.` },
      { leans: idea.calm < 0.7, weight: 1, text: `The biggest recent move used ${Math.round(idea.calm * 100)}% of the range (under 70% counts for it).` },
    ];
    const votes = derivVotes({
      stake: idea.stake, balance: idea.balance, speed: recentSpeed(prices, idea.live), anyTime,
    });
    return decide({ symbol: idea.symbol, side: "ACCUMULATOR" }, votes, replay, argue(points));
  }

  close() {
    this.feed.close();
    this.kept.clear();
  }
}
