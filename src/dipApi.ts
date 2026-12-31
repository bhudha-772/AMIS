// Daily share index prices for the dip watcher, from Yahoo's public price feed (no login, no key).
// When a feed fails, the last good prices are kept. It never fills in made-up ones.

import { DIP_MARKETS, watchDips, WATCH_FROM, type DayBar, type DipReport } from "./utils/dipWatch";

const START = Date.UTC(2025, 0, 1) / 1000; // enough for the 200-day average long before WATCH_FROM
const KEEP_MS = 15 * 60000;
const SETTLE_S = 30 * 60; // the closing price can still change just after the close

export interface DayPrices { bars: DayBar[]; closed: number }

export function readDays(answer: any, now = Date.now() / 1000): DayPrices {
  const result = answer?.chart?.result?.[0], quote = result?.indicators?.quote?.[0], meta = result?.meta;
  if (!Array.isArray(result?.timestamp) || !quote || !meta) throw new Error("the price feed sent no prices");
  const dayOf = (t: number) => new Date((t + (meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10);
  const days = new Map<string, DayBar>(); // the feed repeats the current day: keep the last one
  result.timestamp.forEach((t: number, i: number) => {
    const open = quote.open?.[i], close = quote.close?.[i];
    if (open > 0 && close > 0) days.set(dayOf(t), { day: dayOf(t), open, close });
  });
  const bars = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  const session = meta.currentTradingPeriod?.regular;
  const last = bars[bars.length - 1]?.day;
  const unfinished = session ? last === dayOf(session.start) && now < session.end + SETTLE_S : last === dayOf(now);
  return { bars, closed: bars.length - (unfinished ? 1 : 0) };
}

export interface DipAnswer { id: string; name: string; report?: DipReport; error?: string }

export function createDipWatcher(get: typeof fetch = fetch) {
  const kept = new Map<string, { at: number; prices: DayPrices }>();
  let running: Promise<DipAnswer[]> | null = null;

  const load = async (source: string): Promise<DayPrices> => {
    const old = kept.get(source);
    if (old && Date.now() - old.at < KEEP_MS) return old.prices;
    try {
      const end = Math.floor(Date.now() / 1000) + 86400;
      const answer = await get(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(source)}?interval=1d&period1=${START}&period2=${end}`,
        { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) },
      );
      if (!answer.ok) throw new Error(`the price feed answered ${answer.status}`);
      const prices = readDays(await answer.json());
      kept.set(source, { at: Date.now(), prices });
      return prices;
    } catch (err) {
      if (old) return old.prices;
      throw err;
    }
  };

  const watch = () => Promise.all(DIP_MARKETS.map(async (market): Promise<DipAnswer> => {
    const { id, name, source } = market;
    try {
      const { bars, closed } = await load(source);
      return { id, name, report: watchDips(market, bars, closed) };
    } catch (err: any) {
      console.warn(`[DIP WATCHER] ${id}: ${err?.message || err}`);
      return { id, name, error: "Prices could not be loaded." };
    }
  }));

  /** Two pages asking at once share one download. */
  return () => (running ??= watch().finally(() => { running = null; }));
}

export function registerDipRoutes(app: any) {
  const watcher = createDipWatcher();
  app.get("/api/dips", async (_req: any, res: any) => res.json({ success: true, from: WATCH_FROM, markets: await watcher() }));
}
