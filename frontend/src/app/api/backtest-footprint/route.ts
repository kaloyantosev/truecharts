import fs from "fs";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import spyData from "@/data/backtest-footprint/SPY.json";
import qqqData from "@/data/backtest-footprint/QQQ.json";

const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const bgFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Sofia",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const ldnFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function getTzMinutes(ts: number, fmt: Intl.DateTimeFormat): number {
  const parts = fmt.formatToParts(new Date(ts > 1e11 ? ts : ts * 1000));
  const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return h * 60 + m;
}

function extractLondonOpen(d: any): { hi: number; lo: number; label: string } | null {
  if (!d) return null;
  if (d.londonOpen && Number.isFinite(d.londonOpen.hi) && Number.isFinite(d.londonOpen.lo)) {
    return d.londonOpen;
  }
  const c1 = d.candles?.["1m"] || [];
  const c5 = d.candles?.["5m"] || [];
  const src = c1.length > 0 ? c1 : c5;
  if (src.length === 0) return null;
  const firstTs = Array.isArray(src[0]) ? src[0][0] : src[0].time;
  if (getTzMinutes(firstTs, bgFmt) >= 11 * 60 + 15 && getTzMinutes(firstTs, ldnFmt) >= 8 * 60 + 15) {
    return null;
  }
  let ldnHi = -Infinity;
  let ldnLo = Infinity;
  let usedPrimary = false;
  for (const b of src) {
    const ts = Array.isArray(b) ? b[0] : b.time;
    const ldnMin = getTzMinutes(ts, ldnFmt);
    const bgMin = getTzMinutes(ts, bgFmt);
    const inPrimary = ldnMin >= 8 * 60 && ldnMin < 8 * 60 + 15;
    const inFallback = !usedPrimary && bgMin >= 11 * 60 && bgMin < 11 * 60 + 15;
    if (inPrimary || inFallback) {
      if (inPrimary && !usedPrimary) {
        ldnHi = -Infinity;
        ldnLo = Infinity;
        usedPrimary = true;
      }
      ldnHi = Math.max(ldnHi, Number(b[2]));
      ldnLo = Math.min(ldnLo, Number(b[3]));
    }
  }
  return Number.isFinite(ldnHi) && Number.isFinite(ldnLo)
    ? { hi: ldnHi, lo: ldnLo, label: usedPrimary ? "LDN" : "LDN/11:00" }
    : null;
}

const FALLBACK_VALID_DATES: string[] = (spyData.available_dates || []).filter((dt) => {
  const spyDay = (spyData.days as Record<string, any>)[dt];
  const qqqDay = (qqqData.days as Record<string, any>)[dt];
  return Boolean(extractLondonOpen(spyDay) && extractLondonOpen(qqqDay));
});

const medianOf = (arr: number[]) => {
  if (arr.length === 0) return NaN;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
};

function niceStep(rawVal: number, minTick = 0.01): number {
  const safe = Math.max(minTick, rawVal);
  const p10 = Math.pow(10, Math.floor(Math.log10(safe)));
  const norm = safe / p10;
  const nice =
    norm <= 1.25 ? 1.0 :
    norm <= 1.75 ? 1.5 :
    norm <= 2.25 ? 2.0 :
    norm <= 2.75 ? 2.5 :
    norm <= 3.5 ? 3.0 :
    norm <= 4.5 ? 4.0 :
    norm <= 6.25 ? 5.0 :
    norm <= 8.5 ? 7.5 : 10.0;
  return Math.max(minTick, Math.round((nice * p10) / minTick) * minTick);
}

function unpackDom(rawDom: any, spot: number) {
  if (!rawDom) return { "0dte": [], weekly: [] };
  const unpackList = (list: any[], isWeekly: boolean) => {
    if (!Array.isArray(list) || list.length === 0) return [];
    if (!Array.isArray(list[0])) return list;
    let maxC = 1;
    let maxP = 1;
    for (const row of list) {
      const pOi = Number(row[1]) || 0;
      const cOi = Number(row[2]) || 0;
      if (pOi > maxP) maxP = pOi;
      if (cOi > maxC) maxC = cOi;
    }
    let closestStrike = Number(list[0][0]);
    let minDiff = Math.abs(closestStrike - spot);
    for (const row of list) {
      const st = Number(row[0]);
      const diff = Math.abs(st - spot);
      if (diff < minDiff) {
        minDiff = diff;
        closestStrike = st;
      }
    }
    return list.map((row: any[]) => {
      const strike = Number(row[0]);
      const put_oi = Number(row[1]) || 0;
      const call_oi = Number(row[2]) || 0;
      const put_0dte_oi = row[3] !== undefined ? Number(row[3]) : isWeekly ? 0 : put_oi;
      const call_0dte_oi = row[4] !== undefined ? Number(row[4]) : isWeekly ? 0 : call_oi;
      const put_bar_pct = Math.min(100, Math.round((put_oi / maxP) * 100));
      const call_bar_pct = Math.min(100, Math.round((call_oi / maxC) * 100));
      const put_0dte_pct = isWeekly ? Math.min(put_bar_pct, Math.round((put_0dte_oi / maxP) * 100)) : put_bar_pct;
      const call_0dte_pct = isWeekly ? Math.min(call_bar_pct, Math.round((call_0dte_oi / maxC) * 100)) : call_bar_pct;
      return {
        strike,
        put_oi,
        call_oi,
        put_bar_pct,
        call_bar_pct,
        put_0dte_pct,
        call_0dte_pct,
        put_0dte_oi,
        call_0dte_oi,
        is_spot: strike === closestStrike,
      };
    });
  };
  return {
    "0dte": unpackList(rawDom["0dte"], false),
    weekly: unpackList(rawDom["weekly"], true),
  };
}

// Read static per-month 5-year SIP files from public/data/backtest-footprint (fs locally, CDN fetch on Vercel)
async function readPublicJson(relPath: string, origin: string): Promise<any | null> {
  try {
    const localPath = path.join(process.cwd(), "public", "data", "backtest-footprint", relPath);
    if (fs.existsSync(localPath)) {
      return JSON.parse(fs.readFileSync(localPath, "utf-8"));
    }
  } catch {}
  try {
    const res = await fetch(`${origin}/data/backtest-footprint/${relPath}`, { cache: "force-cache" });
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const ticker = (searchParams.get("ticker") || "SPY").toUpperCase().trim();
    const timeframe = (searchParams.get("timeframe") || "5m").toLowerCase();
    const requestedDate = searchParams.get("date") || "";
    const origin = req.nextUrl.origin;

    const validTimeframe = ["1m", "5m", "15m"].includes(timeframe) ? timeframe : "5m";
    const barSec = validTimeframe === "15m" ? 900 : validTimeframe === "1m" ? 60 : 300;
    const isRth = (ts: number) => {
      const mins = getTzMinutes(ts, nyFmt);
      return mins >= 9 * 60 + 30 && mins < 16 * 60;
    };
    const filterRth = (arr: any[]) => {
      const rth = arr.filter((b: any) => isRth(Array.isArray(b) ? b[0] : b.time));
      return rth.length > 0 ? rth : arr;
    };

    // Prefer 5-year per-month SIP archive in public/data/backtest-footprint when present
    const indexJson = await readPublicJson("index.json", origin);
    let availableDates: string[] = [];
    let selectedDate = "";
    let dayData: any = null;
    const priorDaysMap: Record<string, any> = {};

    if (indexJson && Array.isArray(indexJson.available_dates) && indexJson.available_dates.length > 0) {
      availableDates = indexJson.available_dates;
      selectedDate = availableDates.includes(requestedDate)
        ? requestedDate
        : availableDates[availableDates.length - 1];

      const dateIdx = availableDates.indexOf(selectedDate);
      const lookbackStart = Math.max(0, dateIdx - 20);
      const neededMonths = new Set<string>([selectedDate.slice(0, 7)]);
      for (let di = lookbackStart; di < dateIdx; di++) {
        neededMonths.add(availableDates[di].slice(0, 7));
      }

      const monthResults = await Promise.all(
        Array.from(neededMonths).map((ym) => readPublicJson(`${ticker}/${ym}.json`, origin))
      );
      for (const m of monthResults) {
        if (m && m.days) Object.assign(priorDaysMap, m.days);
      }
      dayData = priorDaysMap[selectedDate];
    } else {
      const dataset = ticker === "QQQ" ? qqqData : spyData;
      availableDates = FALLBACK_VALID_DATES;
      if (availableDates.length === 0) {
        return NextResponse.json({ error: "No historical dates available" }, { status: 404 });
      }
      selectedDate = availableDates.includes(requestedDate)
        ? requestedDate
        : availableDates[availableDates.length - 1];
      dayData = (dataset.days as Record<string, any>)[selectedDate];
      Object.assign(priorDaysMap, dataset.days);
    }

    if (!dayData) {
      return NextResponse.json({ error: `No data for date: ${selectedDate}` }, { status: 404 });
    }

    const allTfCandles = dayData.candles?.[validTimeframe] || dayData.candles?.["5m"] || [];
    const all1mCandles = dayData.candles?.["1m"] || [];
    const londonOpen = extractLondonOpen(dayData);

    let preMarketDelta = typeof dayData.preMarketDelta === "number" ? dayData.preMarketDelta : 0;
    if (typeof dayData.preMarketDelta !== "number") {
      const preSrc = all1mCandles.length > 0 ? all1mCandles : allTfCandles;
      let prevPreClose: number | null = null;
      for (const b of preSrc) {
        const ts = Array.isArray(b) ? b[0] : b.time;
        const bgMin = getTzMinutes(ts, bgFmt);
        const nyMin = getTzMinutes(ts, nyFmt);
        if (bgMin >= 11 * 60 && nyMin < 9 * 60 + 30) {
          const ih = Number(b[2]);
          const il = Number(b[3]);
          const ic = Number(b[4]);
          const iv = Number(b[5]) || 0;
          if (iv > 0) {
            const iR = ih - il;
            const bFrc =
              iR > 0
                ? (ic - il) / iR
                : prevPreClose !== null && ic > prevPreClose
                ? 1.0
                : prevPreClose !== null && ic < prevPreClose
                ? 0.0
                : 0.5;
            preMarketDelta += iv * bFrc - iv * (1.0 - bFrc);
          }
          prevPreClose = ic;
        }
      }
    }

    const rawCandles = filterRth(allTfCandles);
    const rawLtf = filterRth(all1mCandles);
    const getSlotKey = (ts: number) => nyFmt.format(new Date(ts > 1e11 ? ts : ts * 1000));

    // 15-session time-of-day volume baseline + 1500-bar (~20-session) historical row-vol & row-delta baselines
    const dateIdx = availableDates.indexOf(selectedDate);
    const volLookbackStart = Math.max(0, dateIdx - 15);
    const histLookbackStart = Math.max(0, dateIdx - 20);
    const slotVolMap = new Map<string, number[]>();
    const recentVols: number[] = [];
    const histLogBuf: number[] = [];
    let histLogSum = 0;
    const histDltBuf: number[] = [];
    let histDltSum = 0;

    for (let di = histLookbackStart; di < dateIdx; di++) {
      const prevDay = priorDaysMap[availableDates[di]];
      if (!prevDay) continue;
      const prevRaw = filterRth(prevDay.candles?.[validTimeframe] || prevDay.candles?.["5m"] || []);
      const dayRanges: number[] = [];
      for (const b of prevRaw) {
        const bh = Number(Array.isArray(b) ? b[2] : b.high) || 0;
        const bl = Number(Array.isArray(b) ? b[3] : b.low) || 0;
        if (bh > bl) dayRanges.push(bh - bl);
      }
      const dayStep = dayRanges.length > 0 ? niceStep(medianOf(dayRanges) / 7, 0.01) : 0.1;

      for (const b of prevRaw) {
        const ts = Array.isArray(b) ? b[0] : b.time;
        const bo = Number(Array.isArray(b) ? b[1] : b.open) || 0;
        const bh = Number(Array.isArray(b) ? b[2] : b.high) || 0;
        const bl = Number(Array.isArray(b) ? b[3] : b.low) || 0;
        const bc = Number(Array.isArray(b) ? b[4] : b.close) || 0;
        const vol = Number(Array.isArray(b) ? b[5] : b.volume) || 0;
        if (vol > 0 && ts) {
          if (di >= volLookbackStart) {
            const key = getSlotKey(ts);
            const list = slotVolMap.get(key);
            if (list) list.push(vol);
            else slotVolMap.set(key, [vol]);
            recentVols.push(vol);
            if (recentVols.length > 30) recentVols.shift();
          }

          const rng = bh - bl;
          const estRows = rng > 0 ? Math.max(1, Math.min(40, Math.ceil(rng / dayStep))) : 1;
          const estRowV = Math.max(1, vol / estRows);
          const lv = Math.log(estRowV);
          histLogBuf.push(lv);
          histLogSum += lv;
          if (histLogBuf.length > 1500) histLogSum -= histLogBuf.shift()!;

          const bodyFrac = rng > 0 ? Math.max(0.15, Math.abs(bc - bo) / rng) : 0.5;
          const ld = Math.log(Math.max(1, estRowV * bodyFrac));
          histDltBuf.push(ld);
          histDltSum += ld;
          if (histDltBuf.length > 1500) histDltSum -= histDltBuf.shift()!;
        }
      }
    }

    // Scale RTH-only 1500-bar geometric mean by 0.22 to match PineScript's 11:00-23:00 (pre-market + RTH) baseline
    const histRowBase = histLogBuf.length > 0 ? Math.exp(histLogSum / histLogBuf.length) * 0.22 : null;
    const histDltBase = histDltBuf.length > 0 ? Math.exp(histDltSum / histDltBuf.length) * 0.22 : null;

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
    const dom = unpackDom(dayData.dom, spot);

    return NextResponse.json({
      ticker,
      availableDates,
      selectedDate,
      timeframe: validTimeframe,
      spot,
      sinclair: dayData.sinclair,
      levels: dayData.levels || [],
      dom,
      londonOpen,
      preMarketDelta,
      histRowBase,
      histDltBase,
      candles,
      summary: {
        sessionHours: "09:30 - 16:00 US Eastern",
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
