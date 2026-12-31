// Past ticks, payouts and range sizes from Deriv's public feed. No login, and it cannot
// place orders. One request at a time: Deriv limits how fast it may be asked.

import { DERIV_PUBLIC_WS_URL } from "../config/derivConfig";
import { readBarrierOffsets, type BarrierOffsets } from "./accumulatorZone";
import type { Bet, TickData } from "./ideaLab";

const PAGE = 2000; // most ticks Deriv sends at once
const ANSWER_TIMEOUT_MS = 15000;
const SILENCE_MS = 20000; // live prices come every second or two

export interface MarketHistory extends TickData {
  offsets: BarrierOffsets;
}

export class DerivHistory {
  private socket: WebSocket | null = null;
  private lastId = 0;
  private waiting = new Map<number, (answer: any) => void>();

  private async open(): Promise<WebSocket> {
    if (this.socket?.readyState === WebSocket.OPEN) return this.socket;
    return this.connect().catch(() => this.connect()); // one more try after a dropped connection
  }

  private async connect(): Promise<WebSocket> {
    const socket = new WebSocket(DERIV_PUBLIC_WS_URL);
    this.socket = socket;
    socket.onmessage = (event) => {
      const answer = JSON.parse(event.data);
      this.waiting.get(answer.req_id)?.(answer);
    };
    await new Promise<void>((resolve, reject) => {
      const failed = () => {
        socket.close();
        reject(new Error("Could not reach Deriv. Check the internet connection and try again."));
      };
      const timer = setTimeout(failed, ANSWER_TIMEOUT_MS);
      socket.onopen = () => { clearTimeout(timer); resolve(); };
      socket.onerror = () => { clearTimeout(timer); failed(); };
    });
    socket.onerror = null;
    socket.onclose = () => {
      for (const answer of this.waiting.values()) answer({ error: { message: "Deriv closed the connection. Try again." } });
    };
    return socket;
  }

  private async ask(request: Record<string, unknown>): Promise<any> {
    const socket = await this.open();
    const id = ++this.lastId;
    const answer = await new Promise<any>((resolve) => {
      const timer = setTimeout(() => {
        resolve({ error: { message: "Deriv did not answer in time. Try again." } });
        // The connection has gone silent, so the next question gets a new one.
        if (this.socket === socket) this.socket = null;
        socket.close();
      }, ANSWER_TIMEOUT_MS);
      this.waiting.set(id, (data) => { clearTimeout(timer); resolve(data); });
      socket.send(JSON.stringify({ ...request, req_id: id }));
    });
    this.waiting.delete(id);
    if (answer.error) throw new Error(answer.error.message);
    return answer;
  }

  /** The latest `count` ticks, oldest first; stops early at `since` (epoch seconds). */
  async load(symbol: string, count: number, onProgress: (loaded: number) => void, since = 0): Promise<MarketHistory> {
    const offsets = readBarrierOffsets((await this.ask({ contracts_for: symbol })).contracts_for);
    let times: number[] = [];
    let prices: number[] = [];
    let decimals = 2;
    while (times.length < count && !(times[0] <= since)) {
      const end = times.length ? String(times[0] - 1) : "latest";
      const page = { ticks_history: symbol, count: PAGE, end, style: "ticks" };
      const answer = await this.ask(page).catch(() => this.ask(page)); // Deriv sometimes drops one
      const older: number[] = (answer.history?.times ?? []).map(Number);
      if (older.length === 0 || older[older.length - 1] >= times[0]) break; // no older ticks
      times = [...older, ...times];
      prices = [...answer.history.prices.map(Number), ...prices];
      decimals = Number(answer.pip_size ?? decimals);
      onProgress(times.length);
    }
    return { times, prices, decimals, offsets };
  }

  /** The prices between two times (epoch seconds), oldest first, at most 2,000 of them. */
  async between(symbol: string, start: number, end: number): Promise<TickData & { decimals: number }> {
    const answer = await this.ask({ ticks_history: symbol, start, end: String(end), count: PAGE, style: "ticks" });
    return { times: (answer.history?.times ?? []).map(Number), prices: (answer.history?.prices ?? []).map(Number), decimals: Number(answer.pip_size ?? 2) };
  }

  /** Every new price as it comes, until the returned function is called. `onLost` is called once if they stop coming. */
  async follow(symbol: string, onPrice: (price: number, decimals: number) => void, onLost: () => void): Promise<() => void> {
    const socket = await this.open();
    const id = ++this.lastId;
    let silence: ReturnType<typeof setTimeout>;
    const stop = () => { clearTimeout(silence); this.waiting.delete(id); };
    const lost = () => { stop(); this.close(); onLost(); };
    const expect = () => { clearTimeout(silence); silence = setTimeout(lost, SILENCE_MS); };
    this.waiting.set(id, ({ tick }) => {
      if (!tick) return lost();
      expect();
      onPrice(Number(tick.quote), Number(tick.pip_size));
    });
    expect();
    socket.send(JSON.stringify({ ticks: symbol, subscribe: 1, req_id: id }));
    return stop;
  }

  /** Total Deriv pays back per 1 staked when this digit bet wins. */
  async payout(symbol: string, bet: Exclude<Bet, { type: "accumulator" }>): Promise<number> {
    const kinds = { differs: "DIGITDIFF", matches: "DIGITMATCH", over: "DIGITOVER", under: "DIGITUNDER", even: "DIGITEVEN", odd: "DIGITODD" };
    const stake = 100;
    const { proposal } = await this.ask({
      proposal: 1, amount: stake, basis: "stake", currency: "USD", underlying_symbol: symbol,
      contract_type: kinds[bet.type], duration: 1, duration_unit: "t",
      ...("digit" in bet ? { barrier: String(bet.digit) } : {}),
    });
    return Number(proposal.payout) / stake;
  }

  /** Total Deriv pays back per 1 staked when a Higher/Lower bet wins. Offset is signed. */
  async higherLowerPayout(symbol: string, side: "HIGHER" | "LOWER", offset: number, ticks: number): Promise<number> {
    const stake = 100;
    const { proposal } = await this.ask({
      proposal: 1, amount: stake, basis: "stake", currency: "USD", underlying_symbol: symbol,
      contract_type: side, duration: ticks, duration_unit: "t", barrier: `${offset >= 0 ? "+" : ""}${offset}`,
    });
    return Number(proposal.payout) / stake;
  }

  close() {
    this.socket?.close();
    this.socket = null;
  }
}
