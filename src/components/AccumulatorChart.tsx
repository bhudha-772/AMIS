import React, { useEffect, useRef, useState } from "react";
import {
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  LineType,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { endsTrade, rangeAfter, type ChartTick } from "../utils/accumulatorZone";

export interface TradeMark {
  time: number; // epoch seconds
  kind: "open" | "won" | "lost";
  text: string;
}

interface Props {
  symbol: string;
  pipSize: number;
  ticks: ChartTick[];
  /** Range size for the growth rate in use, or undefined until Deriv has sent it. */
  offset?: number;
  trades: TradeMark[];
}

const GREEN = "#008832";
const RED = "#cc2e3d";
const START_BARS = 90;

type Series = ISeriesApi<"Line">;
interface Parts {
  chart: IChartApi;
  price: Series;
  upper: Series;
  lower: Series;
  marks: ISeriesMarkersPluginApi<Time>;
  upperLine: IPriceLine | null;
  lowerLine: IPriceLine | null;
}

const clock = (t: Time) => new Date(Number(t) * 1000).toLocaleTimeString([], { hourCycle: "h23" }); // the user's own time zone
const at = (time: number) => time as UTCTimestamp;

export function AccumulatorChart({ symbol, pipSize, ticks, offset, trades }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const partsRef = useRef<Parts | null>(null);
  // What is already on the chart, so a new tick is added instead of redrawing everything.
  const drawnRef = useRef<{ symbol: string; offset?: number; last: number } | null>(null);
  const [following, setFollowing] = useState(true);

  useEffect(() => {
    if (!boxRef.current) return;
    const chart = createChart(boxRef.current, {
      autoSize: true,
      layout: { background: { color: "#ffffff" }, textColor: "#475569", fontSize: 11 }, // shows the TradingView credit its licence asks for
      grid: { vertLines: { color: "#f1f5f9" }, horzLines: { color: "#f1f5f9" } },
      rightPriceScale: { borderColor: "#cbd5e1" },
      timeScale: { borderColor: "#cbd5e1", rightOffset: 6, tickMarkFormatter: clock },
      localization: { timeFormatter: clock },
    });
    const quiet = { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false } as const;
    const edge = { ...quiet, color: "rgba(0,136,50,0.45)", lineWidth: 1, lineType: LineType.WithSteps } as const;
    const upper = chart.addSeries(LineSeries, edge);
    const lower = chart.addSeries(LineSeries, edge);
    const price = chart.addSeries(LineSeries, { color: "#1e293b", lineWidth: 2, priceLineVisible: false });
    partsRef.current = { chart, price, upper, lower, marks: createSeriesMarkers(price, []), upperLine: null, lowerLine: null };
    const onMove = () => setFollowing(chart.timeScale().scrollPosition() > -1);
    chart.timeScale().subscribeVisibleLogicalRangeChange(onMove);
    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onMove);
      chart.remove();
      partsRef.current = null;
      drawnRef.current = null;
    };
  }, []);

  useEffect(() => {
    const parts = partsRef.current;
    if (!parts) return;
    for (const series of [parts.price, parts.upper, parts.lower]) {
      series.applyOptions({ priceFormat: { type: "price", precision: pipSize, minMove: 1 / 10 ** pipSize } });
    }
  }, [pipSize]);

  // Prices and the range each tick had to stay inside
  useEffect(() => {
    const parts = partsRef.current;
    if (!parts) return;
    const drawn = drawnRef.current;
    const last = ticks[ticks.length - 1];
    const previous = ticks[ticks.length - 2];
    const edges = (i: number) => rangeAfter(ticks[i - 1].value, offset!);

    const oneMore =
      drawn && last && previous && drawn.symbol === symbol && drawn.offset === offset && drawn.last === previous.time;
    if (oneMore) {
      parts.price.update({ time: at(last.time), value: last.value });
      if (offset) {
        const range = edges(ticks.length - 1);
        parts.upper.update({ time: at(last.time), value: range.upper });
        parts.lower.update({ time: at(last.time), value: range.lower });
      }
    } else {
      const tail = offset ? ticks.slice(1).map((t, i) => ({ time: at(t.time), ...edges(i + 1) })) : [];
      parts.price.setData(ticks.map((t) => ({ time: at(t.time), value: t.value })));
      parts.upper.setData(tail.map((t) => ({ time: t.time, value: t.upper })));
      parts.lower.setData(tail.map((t) => ({ time: t.time, value: t.lower })));
      if (ticks.length > 0 && drawn?.symbol !== symbol) {
        parts.chart.timeScale().setVisibleLogicalRange({ from: ticks.length - START_BARS, to: ticks.length + 6 });
      }
    }
    drawnRef.current = last ? { symbol, offset, last: last.time } : null;

    // The range the NEXT tick must stay inside
    if (last && offset) {
      const next = rangeAfter(last.value, offset);
      const set = (line: IPriceLine | null, price: number, title: string) => {
        if (line) line.applyOptions({ price });
        return line ?? parts.price.createPriceLine({ price, title, color: GREEN, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true });
      };
      parts.upperLine = set(parts.upperLine, next.upper, "Upper");
      parts.lowerLine = set(parts.lowerLine, next.lower, "Lower");
    } else {
      if (parts.upperLine) parts.price.removePriceLine(parts.upperLine);
      if (parts.lowerLine) parts.price.removePriceLine(parts.lowerLine);
      parts.upperLine = parts.lowerLine = null;
    }
  }, [symbol, ticks, offset]);

  // Ticks that broke the range, and the user's own trades
  useEffect(() => {
    const parts = partsRef.current;
    if (!parts || ticks.length === 0) {
      parts?.marks.setMarkers([]);
      return;
    }
    const marks: SeriesMarker<Time>[] = [];
    if (offset) {
      for (let i = 1; i < ticks.length; i++) {
        if (endsTrade(ticks[i - 1].value, ticks[i].value, offset)) {
          marks.push({ time: at(ticks[i].time), position: "inBar", shape: "circle", color: RED, size: 0.6 });
        }
      }
    }
    for (const trade of trades) {
      if (trade.time < ticks[0].time) continue;
      const tick = [...ticks].reverse().find((t) => t.time <= trade.time)!;
      const open = trade.kind === "open";
      marks.push({
        time: at(tick.time),
        position: open ? "belowBar" : "aboveBar",
        shape: open ? "arrowUp" : "arrowDown",
        color: open ? "#2563eb" : trade.kind === "won" ? GREEN : RED,
        text: trade.text,
      });
    }
    parts.marks.setMarkers(marks.sort((a, b) => Number(a.time) - Number(b.time)));
  }, [ticks, offset, trades]);

  return (
    <div className="relative w-full h-[340px]">
      <div ref={boxRef} className="absolute inset-0" />
      {!following && (
        <button
          type="button"
          onClick={() => partsRef.current?.chart.timeScale().scrollToRealTime()}
          className="absolute z-10 bottom-10 right-24 bg-white border border-slate-300 text-slate-700 text-[10px] font-bold px-3 py-1.5 rounded-lg shadow cursor-pointer"
        >
          Back to live
        </button>
      )}
    </div>
  );
}
