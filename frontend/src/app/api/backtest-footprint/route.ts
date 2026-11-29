import { NextRequest, NextResponse } from "next/server";
import spyData from "@/data/backtest-footprint/SPY.json";
import qqqData from "@/data/backtest-footprint/QQQ.json";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const ticker = (searchParams.get("ticker") || "SPY").toUpperCase().trim();
    const timeframe = (searchParams.get("timeframe") || "5m").toLowerCase();
    const requestedDate = searchParams.get("date") || "";

    const dataset = ticker === "QQQ" ? qqqData : spyData;
    const availableDates = dataset.available_dates;

    if (!availableDates || availableDates.length === 0) {
      return NextResponse.json({ error: "No historical dates available" }, { status: 404 });
    }

    const selectedDate = availableDates.includes(requestedDate)
      ? requestedDate
      : availableDates[availableDates.length - 1];

    const dayData = (dataset.days as Record<string, any>)[selectedDate];
    if (!dayData) {
      return NextResponse.json({ error: `No data for date: ${selectedDate}` }, { status: 404 });
    }

    const validTimeframe = ["1m", "5m", "15m"].includes(timeframe) ? timeframe : "5m";
    const barSec = validTimeframe === "15m" ? 900 : validTimeframe === "1m" ? 60 : 300;
    const nyTimeFormatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const isRth = (ts: number) => {
      const parts = nyTimeFormatter.formatToParts(new Date(ts > 1e11 ? ts : ts * 1000));
      const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
      const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
      const mins = h * 60 + m;
      return mins >= 9 * 60 + 30 && mins < 16 * 60;
    };
    const filterRth = (arr: any[]) => {
      const rth = arr.filter((b: any) => isRth(Array.isArray(b) ? b[0] : b.time));
      return rth.length > 0 ? rth : arr;
    };
    const rawCandles = filterRth(dayData.candles?.[validTimeframe] || dayData.candles?.["5m"] || []);
    const rawLtf = filterRth(dayData.candles?.["1m"] || []);

    const slotFormatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const getSlotKey = (ts: number) => slotFormatter.format(new Date(ts > 1e11 ? ts : ts * 1000));
    const medianOf = (arr: number[]) => {
      if (arr.length === 0) return NaN;
      const sorted = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
    };

    // 15-session time-of-day volume baseline (matching Pine Script sessionsLookback = 15)
    const dateIdx = availableDates.indexOf(selectedDate);
    const lookbackStart = Math.max(0, dateIdx - 15);
    const slotVolMap = new Map<string, number[]>();
    const recentVols: number[] = [];

    for (let di = lookbackStart; di < dateIdx; di++) {
      const prevDay = (dataset.days as Record<string, any>)[availableDates[di]];
      if (!prevDay) continue;
      const prevRaw = filterRth(prevDay.candles?.[validTimeframe] || prevDay.candles?.["5m"] || []);
      for (const b of prevRaw) {
        const ts = Array.isArray(b) ? b[0] : b.time;
        const vol = Number(Array.isArray(b) ? b[5] : b.volume) || 0;
        if (vol > 0 && ts) {
          const key = getSlotKey(ts);
          const list = slotVolMap.get(key);
          if (list) list.push(vol);
          else slotVolMap.set(key, [vol]);
          recentVols.push(vol);
          if (recentVols.length > 30) recentVols.shift();
        }
      }
    }

    // Index 1m intrabars for fast slice attachment to each 5m/15m candle
    let ltfPtr = 0;
    const candles = rawCandles.map((b: any) => {
      const c = {
        time: b[0],
        open: b[1],
        high: b[2],
        low: b[3],
        close: b[4],
        volume: b[5] || 0,
      };

      let volMult: number | null = null;
      if (c.volume > 0 && c.time) {
        const key = getSlotKey(c.time);
        const slotList = slotVolMap.get(key);
        let baseline = NaN;
        if (slotList && slotList.length >= 3) baseline = medianOf(slotList);
        else if (recentVols.length >= 3) baseline = medianOf(recentVols);
        if (Number.isFinite(baseline) && baseline > 0) volMult = c.volume / baseline;
        recentVols.push(c.volume);
        if (recentVols.length > 30) recentVols.shift();
      }

      const ltfBars: [number, number, number, number, number, number][] = [];
      if (validTimeframe !== "1m" && rawLtf.length > 0) {
        const endTs = c.time + barSec;
        while (ltfPtr < rawLtf.length && rawLtf[ltfPtr][0] < c.time) ltfPtr++;
        let scan = ltfPtr;
        while (scan < rawLtf.length && rawLtf[scan][0] < endTs) {
          ltfBars.push(rawLtf[scan]);
          scan++;
        }
        ltfPtr = scan;
      }

      return ltfBars.length > 0 ? { ...c, volMult, ltfBars } : { ...c, volMult };
    });

    const spot = dayData.spot ?? (candles[2] ? candles[2].close : 0);

    return NextResponse.json({
      ticker,
      availableDates,
      selectedDate,
      timeframe: validTimeframe,
      spot,
      sinclair: dayData.sinclair,
      levels: dayData.levels || [],
      dom: { "0dte": [], weekly: [] },
      candles,
      summary: {
        sessionHours: "09:30 - 16:00 US Eastern (Alpaca IEX)",
        sofiaHours: "16:30 - 23:00 Europe/Sofia",
        snapshotTime: "09:40 US Eastern",
        totalCandles: candles.length,
      },
    });
  } catch (err: any) {
    console.error("Backtest Footprint API error:", err);
    return NextResponse.json({ error: err.message || "Failed to load footprint data" }, { status: 500 });
  }
}
