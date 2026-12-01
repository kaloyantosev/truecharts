"use client";

import React from "react";

export interface BacktestCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  volMult?: number | null;
  ltfBars?: [number, number, number, number, number, number][];
}

export interface VolBubblesFpSettings {
  enabled: boolean;
  showBubbles: boolean;
  showRays: boolean;
  showLondonOpen: boolean;
  showUsOpen: boolean;
  showPriceLine: boolean;
  showFootprint: boolean;
  showFpbs: boolean;
  thresholdMult: number;
  placement: "High/Low" | "Close";
  bubbleTextMode: "Volume" | "Multiple" | "Both";
  fpMode?: "classic" | "split";
  fpVolScale?: number;
  fpImbRatio?: number;
}

export const DEFAULT_VOL_BUBBLES_FP_SETTINGS: VolBubblesFpSettings = {
  enabled: true,
  showBubbles: true,
  showRays: true,
  showLondonOpen: true,
  showUsOpen: true,
  showPriceLine: true,
  showFootprint: true,
  showFpbs: true,
  thresholdMult: 1.5,
  placement: "High/Low",
  bubbleTextMode: "Volume",
  fpMode: "classic",
  fpVolScale: 10,
  fpImbRatio: 4.0,
};

interface VolBubblesFpOverlayProps {
  candles: BacktestCandle[];
  logicalToX: (logical: number) => number | null;
  priceToY: (price: number) => number | null;
  chartWidth: number;
  chartHeight: number;
  settings: VolBubblesFpSettings;
  londonOpen?: { hi: number; lo: number; label: string } | null;
  preMarketDelta?: number;
  histRowBase?: number;
  histDltBase?: number;
}

// =============================================================================
// Helpers (1:1 port of Pine Script "Volume Bubbles & Axia Footprint (SPY/QQQ)")
// =============================================================================

function fmtVol(v: number): string {
  const av = Math.abs(v);
  const sgn = v < 0 ? "-" : "";
  if (av < 0.5) return "0";
  if (av >= 1e9) return sgn + (av / 1e9).toFixed(1) + "B";
  if (av >= 1e7) return sgn + Math.round(av / 1e6) + "M";
  if (av >= 1e6) return sgn + (av / 1e6).toFixed(1) + "M";
  if (av >= 1e4) return sgn + Math.round(av / 1e3) + "K";
  if (av >= 1e3) return sgn + (av / 1e3).toFixed(1) + "K";
  return sgn + Math.round(av);
}

function getBarDir(o: number, h: number, l: number, c: number): number {
  const range = h - l;
  const mid = (h + l) * 0.5;
  if (range <= 0) return 0;
  if (c > mid) return 1;
  if (c < mid) return -1;
  return c > o ? 1 : c < o ? -1 : 0;
}

function getBubblePrice(dir: number, h: number, l: number, c: number, mode: "High/Low" | "Close"): number {
  if (mode === "Close") return c;
  return dir === 1 ? l : dir === -1 ? h : c;
}

function getSizeTier(mult: number, thresh: number): number {
  if (!Number.isFinite(mult) || mult < thresh) return 0;
  if (mult < 2.0) return 1;
  if (mult < 2.8) return 2;
  if (mult < 4.0) return 3;
  return 4;
}

function getDirHex(dir: number): string {
  return dir === 1 ? "#089981" : dir === -1 ? "#F23645" : "#787B86";
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

function lerpColor(hexA: string, hexB: string, tRaw: number): string {
  const t = Math.max(0, Math.min(1, tRaw));
  const a = hexA.replace("#", "");
  const b = hexB.replace("#", "");
  const r1 = parseInt(a.slice(0, 2), 16), g1 = parseInt(a.slice(2, 4), 16), b1 = parseInt(a.slice(4, 6), 16);
  const r2 = parseInt(b.slice(0, 2), 16), g2 = parseInt(b.slice(2, 4), 16), b2 = parseInt(b.slice(4, 6), 16);
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const bl = Math.round(b1 + (b2 - b1) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

function axiaBlueBg(intensity: number): string {
  return lerpColor("#A6BDF8", "#1236C4", intensity);
}

function axiaRedBg(intensity: number): string {
  return lerpColor("#FFB8A3", "#9E1B0E", intensity);
}

function axiaDeltaBg(deltaVal: number, maxAbsRef: number): string {
  const t = maxAbsRef > 0 ? Math.max(0, Math.min(1, Math.abs(deltaVal) / maxAbsRef)) : 0;
  return deltaVal >= 0 ? axiaBlueBg(t) : axiaRedBg(t);
}

function axiaContrastText(intensity: number): string {
  return intensity < 0.34 ? "#0A0D14" : "#ffffff";
}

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

function getTzMinutes(unixSec: number, timeZone: string): number {
  const d = new Date((unixSec > 1e11 ? unixSec : unixSec * 1000));
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return h * 60 + m;
}

function medianOf(arr: number[]): number {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

export default function VolBubblesFpOverlay({
  candles,
  logicalToX,
  priceToY,
  chartWidth,
  chartHeight,
  settings,
  londonOpen,
  preMarketDelta = 0,
  histRowBase: propHistRowBase,
  histDltBase: propHistDltBase,
}: VolBubblesFpOverlayProps) {
  if (!settings.enabled || candles.length === 0 || chartWidth <= 0 || chartHeight <= 0) {
    return null;
  }

  const plotRight = Math.max(0, chartWidth - 65);
  const plotBottom = Math.max(0, chartHeight - 28);

  // Estimate pixel width of a single bar from adjacent bars
  let barPx = 14;
  if (candles.length >= 2) {
    const x0 = logicalToX(0);
    const x1 = logicalToX(1);
    if (x0 !== null && x1 !== null && Math.abs(x1 - x0) > 0.5) {
      barPx = Math.abs(x1 - x0);
    }
  } else {
    const x0 = logicalToX(0);
    const x1 = logicalToX(1);
    if (x0 !== null && x1 !== null && Math.abs(x1 - x0) > 0.5) {
      barPx = Math.abs(x1 - x0);
    }
  }

  // 1. Compute Bubbles, Top 3 S/R Rays, US Open 15m H/L, and DeltaDay across all revealed bars
  interface BubbleItem {
    barIdx: number;
    price: number;
    mult: number;
    vol: number;
    dir: number;
    tier: number;
    broken: boolean;
    brokenIdx: number | null;
  }

  const allBubbles: BubbleItem[] = [];
  const topBubbles: BubbleItem[] = [];

  const isSplitMode = settings.fpMode === "split";
  const fpVolScale = settings.fpVolScale ?? 10;
  const fpImbRatio = settings.fpImbRatio ?? (isSplitMode ? 2.2 : 4.0);
  const fpPurpleMult = 3.5;
  const fpYellowMult = 6.0;
  const fpDeltaMult = 4.5;
  const volHistory: number[] = [];
  const histLogBuf: number[] = [];
  let histLogSum = 0;
  const histDltBuf: number[] = [];
  let histDltSum = 0;

  interface FpBar {
    barIdx: number;
    o: number;
    h: number;
    l: number;
    c: number;
    haO: number;
    haH: number;
    haL: number;
    haC: number;
    totVol: number;
    barDelta: number;
    cumDelta: number;
    medBarVol: number;
    histRowBase: number;
    histDltBase: number;
    x: number;
    ltfBars?: [number, number, number, number, number, number][];
  }

  let sessionCumDelta = preMarketDelta;
  let prevHaO: number | null = null;
  let prevHaC: number | null = null;
  const fpAllBars: FpBar[] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const dir = getBarDir(c.open, c.high, c.low, c.close);
    const mult = c.volMult ?? null;

    if (mult !== null && mult >= settings.thresholdMult && c.volume > 0) {
      const price = getBubblePrice(dir, c.high, c.low, c.close, settings.placement);
      const tier = getSizeTier(mult, settings.thresholdMult);
      const item: BubbleItem = {
        barIdx: i,
        price,
        mult,
        vol: c.volume,
        dir,
        tier,
        broken: false,
        brokenIdx: null,
      };
      allBubbles.push(item);

      if (isSplitMode) {
        topBubbles.push({ ...item });
        if (topBubbles.length > 60) topBubbles.shift();
      } else {
        // Insert into Top 3 by mult
        let insertIdx = topBubbles.length;
        for (let t = 0; t < topBubbles.length; t++) {
          if (item.mult > topBubbles[t].mult) {
            insertIdx = t;
            break;
          }
        }
        if (insertIdx < 3) {
          topBubbles.splice(insertIdx, 0, { ...item });
          if (topBubbles.length > 3) topBubbles.pop();
        }
      }
    }

    // Check if any active top bubble was closed through by this bar (classic Top-3 mode only)
    const prevClose = i > 0 ? candles[i - 1].close : null;
    if (!isSplitMode) {
      for (const b of topBubbles) {
        if (!b.broken && i > b.barIdx) {
          let closedThrough = false;
          if (b.dir === 1) closedThrough = c.close < b.price;
          else if (b.dir === -1) closedThrough = c.close > b.price;
          else if (prevClose !== null) {
            closedThrough =
              (prevClose > b.price && c.close < b.price) ||
              (prevClose < b.price && c.close > b.price);
          }
          if (closedThrough) {
            b.broken = true;
            b.brokenIdx = i;
          }
        }
      }
    }

    // DeltaDay accumulation: real 1m intrabar breakdown when ltfBars present, else Pine Script fallback
    let barBuyTot = 0;
    let barSellTot = 0;
    if (c.ltfBars && c.ltfBars.length > 0) {
      let prevIC = c.open;
      for (const [, , ih, il, ic, iv] of c.ltfBars) {
        if (iv > 0) {
          const iR = ih - il;
          const bFrc = iR > 0 ? (ic - il) / iR : ic > prevIC ? 1.0 : ic < prevIC ? 0.0 : 0.5;
          barBuyTot += iv * bFrc;
          barSellTot += iv * (1.0 - bFrc);
          prevIC = ic;
        }
      }
    } else {
      const bRange = c.high - c.low;
      const bFrac = bRange > 0 ? (c.close - c.low) / bRange : c.close >= c.open ? 1.0 : 0.0;
      barBuyTot = (c.volume || 0) * bFrac;
      barSellTot = (c.volume || 0) * (1.0 - bFrac);
    }
    const barDelta = barBuyTot - barSellTot;
    const barTotVol = c.ltfBars && c.ltfBars.length > 0 && barBuyTot + barSellTot > 0 ? barBuyTot + barSellTot : c.volume || 0;
    sessionCumDelta += barDelta;
    volHistory.push(barTotVol);
    if (volHistory.length > 20) volHistory.shift();
    const medBarVol = medianOf(volHistory) || barTotVol;

    // Heikin Ashi OHLC (borderless candles)
    const haC: number = (c.open + c.high + c.low + c.close) / 4;
    const haO: number = prevHaO !== null && prevHaC !== null ? (prevHaO + prevHaC) / 2 : (c.open + c.close) / 2;
    const haH = Math.max(c.high, haO, haC);
    const haL = Math.min(c.low, haO, haC);
    prevHaO = haO;
    prevHaC = haC;

    // Historical log-mean row-volume & row-delta baselines
    if (barTotVol > 0) {
      const estRows = c.high > c.low ? Math.max(1, Math.min(40, Math.ceil((c.high - c.low) / 0.25))) : 1;
      const estRowV = Math.max(1, barTotVol / estRows);
      const lv = Math.log(estRowV);
      histLogBuf.push(lv);
      histLogSum += lv;
      if (histLogBuf.length > 1500) histLogSum -= histLogBuf.shift()!;

      const bodyFrac = c.high > c.low ? Math.max(0.15, Math.abs(c.close - c.open) / (c.high - c.low)) : 0.5;
      const estRowD = Math.max(1, estRowV * bodyFrac);
      const ld = Math.log(estRowD);
      histDltBuf.push(ld);
      histDltSum += ld;
      if (histDltBuf.length > 1500) histDltSum -= histDltBuf.shift()!;
    }
    const histRowBase = propHistRowBase ?? (histLogBuf.length > 0 ? Math.exp(histLogSum / histLogBuf.length) * 0.22 : Math.max(1, (medBarVol / 7) * 0.22));
    const histDltBase = propHistDltBase ?? (histDltBuf.length > 0 ? Math.exp(histDltSum / histDltBuf.length) * 0.22 : Math.max(1, histRowBase * 0.35));

    const x = logicalToX(i);
    if (x !== null && x >= -barPx && x <= plotRight + barPx) {
      fpAllBars.push({
        barIdx: i,
        o: c.open,
        h: c.high,
        l: c.low,
        c: c.close,
        haO,
        haH,
        haL,
        haC,
        totVol: barTotVol,
        barDelta,
        cumDelta: sessionCumDelta,
        medBarVol,
        histRowBase,
        histDltBase,
        x,
        ltfBars: c.ltfBars,
      });
    }
  }

  // 2. London Open 15m High/Low (08:00-08:15 Europe/London or 11:00-11:15 Europe/Sofia)
  let ldnHi: number | null = null;
  let ldnLo: number | null = null;
  let ldnConfIdx: number | null = null;
  let ldnLabel = "LDN/11:00";
  if (settings.showLondonOpen) {
    if (londonOpen && Number.isFinite(londonOpen.hi) && Number.isFinite(londonOpen.lo)) {
      ldnHi = londonOpen.hi;
      ldnLo = londonOpen.lo;
      ldnConfIdx = 0;
      ldnLabel = londonOpen.label || "LDN/11:00";
    } else {
      let ldnStartIdx: number | null = null;
      let ldnIsFb = false;
      for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const ldnMin = getTzMinutes(c.time, "Europe/London");
        const bgMin = getTzMinutes(c.time, "Europe/Sofia");
        const inPrimary = ldnMin >= 8 * 60 && ldnMin < 8 * 60 + 15;
        const inFallback = (ldnStartIdx === null || ldnIsFb) && bgMin >= 11 * 60 && bgMin < 11 * 60 + 15;
        if (inPrimary || inFallback) {
          if (ldnStartIdx === null) {
            ldnStartIdx = i;
            ldnHi = c.high;
            ldnLo = c.low;
            ldnIsFb = !inPrimary;
          } else {
            ldnHi = Math.max(ldnHi!, c.high);
            ldnLo = Math.min(ldnLo!, c.low);
          }
          ldnConfIdx = i;
        }
      }
      ldnLabel = ldnIsFb ? "LDN/11:00" : "LDN";
    }
  }

  // 2b. US Open 15m High / Low (09:30–09:45 America/New_York)
  let usHi: number | null = null;
  let usLo: number | null = null;
  let usConfIdx: number | null = null;
  if (settings.showUsOpen) {
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const nyMin = getTzMinutes(c.time, "America/New_York");
      if (nyMin >= 9 * 60 + 30 && nyMin < 9 * 60 + 45) {
        usHi = usHi === null ? c.high : Math.max(usHi, c.high);
        usLo = usLo === null ? c.low : Math.min(usLo, c.low);
        usConfIdx = i;
      }
    }
    if (usHi === null && candles.length >= 3) {
      usHi = Math.max(candles[0].high, candles[1].high, candles[2].high);
      usLo = Math.min(candles[0].low, candles[1].low, candles[2].low);
      usConfIdx = 2;
    }
  }

  // 3. Current Price Line
  const lastCandle = candles[candles.length - 1];
  const curPriceY = settings.showPriceLine ? priceToY(lastCandle.close) : null;
  const curPriceCol = isSplitMode ? "#FACC15" : lastCandle.close >= lastCandle.open ? "#00D936" : "#EE3322";

  // 4. Footprint Uniform Dynamic Step across visible bars
  const visFpBars = fpAllBars.filter((b) => b.x >= 0 && b.x <= plotRight);
  let gridStep = 0.01;
  let maxWinVol = 0;
  let maxWinDelta = 0;
  let maxWinCum = 0;
  if (visFpBars.length > 0) {
    let winLow = visFpBars[0].l;
    let winHigh = visFpBars[0].h;
    const ranges: number[] = [];
    for (const fb of visFpBars) {
      winLow = Math.min(winLow, fb.l);
      winHigh = Math.max(winHigh, fb.h);
      maxWinVol = Math.max(maxWinVol, fb.totVol);
      maxWinDelta = Math.max(maxWinDelta, Math.abs(fb.barDelta));
      maxWinCum = Math.max(maxWinCum, Math.abs(fb.cumDelta));
      if (fb.h > fb.l) ranges.push(fb.h - fb.l);
    }
    const winSpan = Math.max(winHigh - winLow, 0.1);
    const medRange = ranges.length > 0 ? medianOf(ranges) : winSpan / Math.max(1, visFpBars.length);
    const avgStep = medRange / 7;
    const screenStep = winSpan / 68;
    gridStep = isSplitMode ? niceStep(Math.max(avgStep, screenStep), 0.01) : Math.max(0.01, Math.round(Math.max(avgStep, screenStep) / 0.01) * 0.01);
  }

  const showFpCells = settings.showFootprint && (isSplitMode ? barPx >= 40 : barPx >= 46);
  const cellWidth = Math.max(30, Math.min(barPx * 0.88, 96));
  const compactCellText = cellWidth < 58;
  const cellFontSize = cellWidth < 48 ? "7.5px" : cellWidth < 60 ? "8.5px" : "9.5px";

  // Bottom FPBS strip geometry (3 rows of 14px each, right above the time axis)
  const fpbsRowH = 14;
  const fpbsTotalH = fpbsRowH * 3;
  const fpbsTop = plotBottom - fpbsTotalH - 2;
  const fpbsColW = Math.max(4, Math.min(barPx * 0.92, 54));

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style={{ zIndex: 15 }}
    >
      {/* SVG Layer: Current Price Line, US Open 15m H/L, Top 3 S/R Rays, Footprint Stripes */}
      <svg
        width={plotRight}
        height={plotBottom}
        className="absolute left-0 top-0"
      >
        {/* Current Price Horizontal Line */}
        {curPriceY !== null && curPriceY >= 0 && curPriceY <= plotBottom && (
          <line
            x1={0}
            y1={curPriceY}
            x2={plotRight}
            y2={curPriceY}
            stroke={curPriceCol}
            strokeWidth={1}
            strokeOpacity={0.85}
            strokeDasharray={isSplitMode ? "2,3" : undefined}
          />
        )}

        {/* London Open 15m High / Low */}
        {ldnHi !== null && ldnLo !== null && ldnConfIdx !== null && (() => {
          const xStart = Math.max(0, logicalToX(ldnConfIdx) ?? 0);
          const yHi = priceToY(ldnHi);
          const yLo = priceToY(ldnLo);
          return (
            <>
              {yHi !== null && yHi >= 0 && yHi <= plotBottom && (
                <line x1={xStart} y1={yHi} x2={plotRight} y2={yHi} stroke="#29B6F6" strokeWidth={2} />
              )}
              {yLo !== null && yLo >= 0 && yLo <= plotBottom && (
                <line x1={xStart} y1={yLo} x2={plotRight} y2={yLo} stroke="#29B6F6" strokeWidth={2} />
              )}
            </>
          );
        })()}

        {/* US Open 15m High / Low */}
        {usHi !== null && usLo !== null && usConfIdx !== null && (() => {
          const xStart = Math.max(0, logicalToX(usConfIdx) ?? 0);
          const yHi = priceToY(usHi);
          const yLo = priceToY(usLo);
          return (
            <>
              {yHi !== null && yHi >= 0 && yHi <= plotBottom && (
                <line
                  x1={xStart}
                  y1={yHi}
                  x2={plotRight}
                  y2={yHi}
                  stroke="#FFA726"
                  strokeWidth={2}
                />
              )}
              {yLo !== null && yLo >= 0 && yLo <= plotBottom && (
                <line
                  x1={xStart}
                  y1={yLo}
                  x2={plotRight}
                  y2={yLo}
                  stroke="#FFA726"
                  strokeWidth={2}
                />
              )}
            </>
          );
        })()}

        {/* Top 3 Session S/R Rays */}
        {settings.showRays &&
          topBubbles.map((b, idx) => {
            const y = priceToY(b.price);
            const x1 = logicalToX(b.barIdx);
            if (y === null || x1 === null || y < 0 || y > plotBottom) return null;
            const xStart = Math.max(0, x1);
            const xEnd = b.broken && b.brokenIdx !== null
              ? Math.max(xStart + 4, logicalToX(b.brokenIdx) ?? xStart + 4)
              : plotRight;
            const col = getDirHex(b.dir);
            return (
              <line
                key={`ray-${idx}-${b.barIdx}`}
                x1={xStart}
                y1={y}
                x2={xEnd}
                y2={y}
                stroke={col}
                strokeOpacity={b.broken ? 0.28 : 0.85}
                strokeWidth={b.broken ? 1 : isSplitMode ? (b.mult >= settings.thresholdMult * 2.0 ? 2 : 1) : 2}
                strokeDasharray={b.broken ? "2,3" : "6,4"}
              />
            );
          })}

        {/* Footprint Candles: Centered Borderless Heikin Ashi Candle (Split Mode) or Left-Edge Stripe (Classic Mode) */}
        {settings.showFootprint &&
          visFpBars.map((fb) => {
            const cO = isSplitMode ? fb.haO : fb.o;
            const cC = isSplitMode ? fb.haC : fb.c;
            const cH = isSplitMode ? fb.haH : fb.h;
            const cL = isSplitMode ? fb.haL : fb.l;
            const yO = priceToY(cO);
            const yC = priceToY(cC);
            const yH = priceToY(cH);
            const yL = priceToY(cL);
            if (yO === null || yC === null) return null;
            if (isSplitMode) {
              const candleCol = cC > cO ? "#089981" : cC < cO ? "#F23645" : "#787B86";
              const y1 = Math.abs(yC - yO) < 2 ? yC - 1.5 : yO;
              const y2 = Math.abs(yC - yO) < 2 ? yC + 1.5 : yC;
              return (
                <React.Fragment key={`fp-candle-${fb.barIdx}`}>
                  {yH !== null && yL !== null && (
                    <line x1={fb.x} y1={yH} x2={fb.x} y2={yL} stroke={candleCol} strokeWidth={1} />
                  )}
                  <line x1={fb.x} y1={y1} x2={fb.x} y2={y2} stroke={candleCol} strokeWidth={5} strokeLinecap="butt" />
                </React.Fragment>
              );
            }
            const stripeCol = fb.c >= fb.o ? "#00E639" : "#FF1E1E";
            const stripeX = showFpCells ? fb.x - cellWidth / 2 : fb.x - Math.max(2, barPx * 0.38);
            const y1 = Math.abs(yC - yO) < 2 ? yC - 1.5 : yO;
            const y2 = Math.abs(yC - yO) < 2 ? yC + 1.5 : yC;
            return (
              <line
                key={`fp-stripe-${fb.barIdx}`}
                x1={stripeX}
                y1={y1}
                x2={stripeX}
                y2={y2}
                stroke={fb.c === fb.o ? "#8A909E" : stripeCol}
                strokeWidth={4}
                strokeLinecap="butt"
              />
            );
          })}
      </svg>

      {/* London Open 15m Labels (in-range pill or pinned edge indicator when outside vertical viewport) */}
      {ldnHi !== null && ldnLo !== null && ldnConfIdx !== null && (() => {
        const yHi = priceToY(ldnHi);
        const yLo = priceToY(ldnLo);
        const lPrefix = ldnLabel;
        const pillStyle = (topPx: number): React.CSSProperties => ({
          position: "absolute",
          right: 70,
          top: topPx,
          background: "rgba(41, 182, 246, 0.88)",
          color: "#0A0D14",
          fontSize: "10px",
          fontWeight: 700,
          fontFamily: "Consolas, monospace",
          padding: "1px 5px",
          borderRadius: "3px",
          whiteSpace: "nowrap",
        });
        const hiInRange = yHi !== null && yHi >= 8 && yHi <= plotBottom - 8;
        const loInRange = yLo !== null && yLo >= 8 && yLo <= plotBottom - 8;
        const safeBot = settings.showFpbs && visFpBars.length > 0 && fpbsTop > 40 ? fpbsTop - 18 : plotBottom - 22;
        return (
          <>
            {yHi !== null && (
              <div style={pillStyle(hiInRange ? yHi - 10 : yHi < 8 ? 6 : safeBot)}>
                {hiInRange ? "" : yHi < 8 ? "▲ " : "▼ "}
                {lPrefix} H {ldnHi.toFixed(2)}
              </div>
            )}
            {yLo !== null && (
              <div
                style={pillStyle(
                  loInRange
                    ? yLo - 10
                    : yLo < 8
                    ? (!hiInRange && yHi !== null && yHi < 8 ? 24 : 6)
                    : (!hiInRange && yHi !== null && yHi > plotBottom - 8 ? safeBot - 18 : safeBot)
                )}
              >
                {loInRange ? "" : yLo < 8 ? "▲ " : "▼ "}
                {lPrefix} L {ldnLo.toFixed(2)}
              </div>
            )}
          </>
        );
      })()}

      {/* US Open 15m Labels */}
      {usHi !== null && usLo !== null && (() => {
        const yHi = priceToY(usHi);
        const yLo = priceToY(usLo);
        return (
          <>
            {yHi !== null && yHi >= 8 && yHi <= plotBottom - 8 && (
              <div
                style={{
                  position: "absolute",
                  right: 70,
                  top: yHi - 10,
                  background: "rgba(255, 167, 38, 0.88)",
                  color: "#0A0D14",
                  fontSize: "10px",
                  fontWeight: 700,
                  fontFamily: "Consolas, monospace",
                  padding: "1px 5px",
                  borderRadius: "3px",
                  whiteSpace: "nowrap",
                }}
              >
                US H {usHi.toFixed(2)}
              </div>
            )}
            {yLo !== null && yLo >= 8 && yLo <= plotBottom - 8 && (
              <div
                style={{
                  position: "absolute",
                  right: 70,
                  top: yLo - 10,
                  background: "rgba(255, 167, 38, 0.88)",
                  color: "#0A0D14",
                  fontSize: "10px",
                  fontWeight: 700,
                  fontFamily: "Consolas, monospace",
                  padding: "1px 5px",
                  borderRadius: "3px",
                  whiteSpace: "nowrap",
                }}
              >
                US L {usLo.toFixed(2)}
              </div>
            )}
          </>
        );
      })()}

      {/* Top 3 S/R Ray Labels */}
      {settings.showRays &&
        topBubbles.map((b, idx) => {
          const y = priceToY(b.price);
          if (y === null || y < 8 || y > plotBottom - 8) return null;
          const col = getDirHex(b.dir);
          const xBroken = b.broken && b.brokenIdx !== null ? logicalToX(b.brokenIdx) : null;
          return (
            <div
              key={`ray-lbl-${idx}-${b.barIdx}`}
              style={{
                position: "absolute",
                left: b.broken && xBroken !== null ? Math.min(plotRight - 40, Math.max(4, xBroken + 4)) : undefined,
                right: b.broken ? undefined : 70,
                top: y - 10,
                background: b.broken ? "transparent" : hexToRgba(col, 0.85),
                color: b.broken ? hexToRgba(col, 0.5) : "#ffffff",
                fontSize: "10px",
                fontWeight: 700,
                fontFamily: "Consolas, monospace",
                padding: b.broken ? "0px 2px" : "1px 5px",
                borderRadius: "3px",
                whiteSpace: "nowrap",
              }}
            >
              {b.mult.toFixed(1)}×
            </div>
          );
        })}

      {/* Footprint Cells (shown when zoomed in enough for readable Bid x Ask rows) */}
      {showFpCells &&
        visFpBars.map((fb) => {
          const fpLow = Math.floor(fb.l / gridStep + 1e-6) * gridStep;
          let rowH = gridStep;
          let rCount = fb.h > fb.l ? Math.max(1, Math.ceil((fb.h - fpLow) / rowH - 1e-6)) : 1;
          if (rCount > 35) {
            const mult = Math.max(2, Math.ceil((fb.h - fb.l) / (35 * rowH) - 1e-6));
            rowH = gridStep * mult;
            rCount = Math.max(1, Math.ceil((fb.h - fpLow) / rowH - 1e-6));
          }

          const rowBuy: number[] = new Array(rCount).fill(0);
          const rowSell: number[] = new Array(rCount).fill(0);

          if (fb.ltfBars && fb.ltfBars.length > 0) {
            let prevIClose = fb.o;
            const fpTopBound = fpLow + rCount * rowH;
            for (const [, io, ih, il, ic, iv] of fb.ltfBars) {
              if (iv <= 0) continue;
              const iRange = ih - il;
              const buyFrac = iRange > 0 ? (ic - il) / iRange : ic > prevIClose ? 1.0 : ic < prevIClose ? 0.0 : 0.5;
              const iBuy = iv * buyFrac;
              const iSell = iv * (1.0 - buyFrac);
              const iBull = ic >= io;
              prevIClose = ic;

              if (rCount === 1 || iRange <= 0) {
                const bIdx = Math.max(0, Math.min(rCount - 1, Math.floor((ic - fpLow) / rowH)));
                rowBuy[bIdx] += iBuy;
                rowSell[bIdx] += iSell;
              } else {
                const cLo = Math.max(il, fpLow);
                const cHi = Math.min(ih, fpTopBound);
                const cSpan = cHi - cLo;
                const bFrom = Math.max(0, Math.min(rCount - 1, Math.floor((cLo - fpLow) / rowH)));
                const bTo = Math.max(0, Math.min(rCount - 1, Math.floor((cHi - fpLow) / rowH)));
                if (cSpan <= 0) {
                  rowBuy[bFrom] += iBuy;
                  rowSell[bFrom] += iSell;
                } else {
                  const iBodyLo = Math.min(io, ic);
                  const iBodyHi = Math.max(io, ic);
                  const iMid = (cLo + cHi) * 0.5;
                  let wBuySum = 0;
                  let wSellSum = 0;
                  for (let b = bFrom; b <= bTo; b++) {
                    const binBot = fpLow + b * rowH;
                    const binTop = binBot + rowH;
                    const ov = Math.max(0, Math.min(cHi, binTop) - Math.max(cLo, binBot));
                    if (ov > 0) {
                      const bMid = (binBot + binTop) * 0.5;
                      const bodyW = bMid >= iBodyLo && bMid <= iBodyHi ? 2.0 : 1.0;
                      const buyT = iBull ? (bMid >= iMid ? 1.35 : 0.65) : bMid >= iMid ? 1.15 : 0.85;
                      const sellT = iBull ? (bMid <= iMid ? 1.15 : 0.85) : bMid <= iMid ? 1.35 : 0.65;
                      wBuySum += ov * bodyW * buyT;
                      wSellSum += ov * bodyW * sellT;
                    }
                  }
                  if (wBuySum > 0 && wSellSum > 0) {
                    for (let b = bFrom; b <= bTo; b++) {
                      const binBot = fpLow + b * rowH;
                      const binTop = binBot + rowH;
                      const ov = Math.max(0, Math.min(cHi, binTop) - Math.max(cLo, binBot));
                      if (ov > 0) {
                        const bMid = (binBot + binTop) * 0.5;
                        const bodyW = bMid >= iBodyLo && bMid <= iBodyHi ? 2.0 : 1.0;
                        const buyT = iBull ? (bMid >= iMid ? 1.35 : 0.65) : bMid >= iMid ? 1.15 : 0.85;
                        const sellT = iBull ? (bMid <= iMid ? 1.15 : 0.85) : bMid <= iMid ? 1.35 : 0.65;
                        rowBuy[b] += iBuy * ((ov * bodyW * buyT) / wBuySum);
                        rowSell[b] += iSell * ((ov * bodyW * sellT) / wSellSum);
                      }
                    }
                  }
                }
              }
            }
          } else {
            const buyFrac = fb.totVol > 0 ? Math.max(0, Math.min(1, ((fb.totVol + fb.barDelta) * 0.5) / fb.totVol)) : 0.5;
            const bodyBot = Math.min(fb.o, fb.c);
            const bodyTop = Math.max(fb.o, fb.c);
            const weights: number[] = [];
            let weightSum = 0;
            for (let r = 0; r < rCount; r++) {
              const binMid = fpLow + (r + 0.5) * rowH;
              const w = binMid >= bodyBot && binMid <= bodyTop ? 2.0 : 1.0;
              weights.push(w);
              weightSum += w;
            }
            for (let r = 0; r < rCount; r++) {
              const rv = fb.totVol * (weights[r] / (weightSum || 1));
              rowBuy[r] = rv * buyFrac;
              rowSell[r] = rv * (1 - buyFrac);
            }
          }

          let maxRowVol = 0;
          let maxRowDelta = 0;
          let pocIdx = 0;
          let nonEmptyCount = 0;
          const absDeltas: number[] = [];
          const hvnVols: number[] = [];
          for (let r = 0; r < rCount; r++) {
            const tot = rowBuy[r] + rowSell[r];
            const dlt = Math.abs(rowBuy[r] - rowSell[r]);
            if (tot > 0) nonEmptyCount++;
            if (tot > maxRowVol) {
              maxRowVol = tot;
              pocIdx = r;
            }
            if (dlt > maxRowDelta) maxRowDelta = dlt;
          }

          const purpleFloor = fb.histRowBase * fpPurpleMult;
          const yellowFloor = fb.histRowBase * fpYellowMult;
          const deltaFloor = fb.histDltBase * fpDeltaMult;
          const pocIsYellow = maxRowVol >= yellowFloor;

          for (let r = 0; r < rCount; r++) {
            const tot = rowBuy[r] + rowSell[r];
            const dlt = Math.abs(rowBuy[r] - rowSell[r]);
            if (tot > 0 && (!isSplitMode || dlt >= deltaFloor)) {
              const dispD = Math.round(dlt / fpVolScale);
              if (dispD > 0) absDeltas.push(dispD);
            }
            const skipAsYellow = r === pocIdx && pocIsYellow;
            if (!skipAsYellow && tot >= purpleFloor) {
              const dispV = Math.round(tot / fpVolScale);
              if (dispV > 0) hvnVols.push(dispV);
            }
          }

          let top3VolCut = 1e18;
          if (hvnVols.length > 0) {
            hvnVols.sort((a, b) => b - a);
            top3VolCut = hvnVols[Math.min(2, hvnVols.length - 1)];
          }
          let top3DltCut = 1e18;
          if (absDeltas.length > 0) {
            absDeltas.sort((a, b) => b - a);
            top3DltCut = absDeltas[Math.min(2, absDeltas.length - 1)];
          }
          const avgRowVol = nonEmptyCount > 0 ? fb.totVol / nonEmptyCount : fb.totVol;
          const minAggSideVol = avgRowVol * 1.0;
          const minNetDelta = Math.max(fb.medBarVol * 0.025, avgRowVol * 0.5);
          const hasIntrabar = Boolean(fb.ltfBars && fb.ltfBars.length > 0);
          const sideW = Math.max(12, Math.min(Math.floor((barPx - 10) * 0.46), 56));
          const drawnBars = visFpBars.length;
          const splitFont = barPx < 52 || drawnBars > 12 || rCount > 14 ? "7.5px" : "9.5px";

          return Array.from({ length: rCount }).map((_, r) => {
            const bv = rowBuy[r];
            const sv = rowSell[r];
            const tot = bv + sv;
            if (tot <= 0) return null;
            const binBot = fpLow + r * rowH;
            const binTop = binBot + rowH;
            const yTop = priceToY(binTop);
            const yBot = priceToY(binBot);
            if (yTop === null || yBot === null) return null;
            const boxH = Math.max(10, Math.abs(yBot - yTop));
            const rowDelta = bv - sv;
            const isPoc = r === pocIdx;

            if (isSplitMode) {
              const prevSv = r > 0 ? rowSell[r - 1] : 0;
              const nextBv = r < rCount - 1 ? rowBuy[r + 1] : 0;
              const diagBuy = r > 0 && (prevSv <= 0 ? bv > 0 : bv >= prevSv * fpImbRatio);
              const diagSell = r < rCount - 1 && (nextBv <= 0 ? sv > 0 : sv >= nextBv * fpImbRatio);
              const dltGate = Math.max(minNetDelta, deltaFloor * 0.65);
              const buyImb = hasIntrabar && diagBuy && (sv <= 0 || bv >= sv * 1.6) && bv >= minAggSideVol && (bv - sv) >= dltGate;
              const sellImb = hasIntrabar && diagSell && (bv <= 0 || sv >= bv * 1.6) && sv >= minAggSideVol && (sv - bv) >= dltGate;
              const isImb = buyImb || sellImb;

              const dltInt = maxRowDelta > 0 ? Math.min(1, Math.abs(rowDelta) / maxRowDelta) : 0;
              const scaledVol = tot / fpVolScale;
              const scaledDlt = rowDelta / fpVolScale;

              // LEFT OF CANDLE: ONLY Yellow POC & Top 3 Purple HVN numbers (no boxes, no unlabeled numbers)
              const dispVol = Math.round(scaledVol);
              const isYellowVol = isPoc && tot >= yellowFloor;
              const isHvn = !isYellowVol && tot >= purpleFloor && dispVol > 0 && dispVol >= top3VolCut;
              const showLeftVol = isYellowVol || isHvn;
              const volTxtC = isYellowVol ? "#FFE600" : "#A6B0C3";

              // RIGHT OF CANDLE: Top 3 historically significant Net Deltas + 2.2x imbalances get horizontal bars
              const dispAbsDlt = Math.round(Math.abs(scaledDlt));
              const isTop3Dlt = Math.abs(rowDelta) >= deltaFloor && dispAbsDlt > 0 && dispAbsDlt >= top3DltCut;
              const showDltBar = isTop3Dlt || isImb;
              const dltBarW = showDltBar ? Math.max(16, sideW * (0.45 + 0.55 * dltInt)) : 0;
              const dltBase = rowDelta > 0 ? lerpColor("#14532D", "#16A34A", dltInt) : rowDelta < 0 ? lerpColor("#7F1D1D", "#DC2626", dltInt) : "#000000";
              const dltBg = buyImb
                ? "rgba(0, 168, 70, 0.95)"
                : sellImb
                ? "rgba(217, 20, 20, 0.95)"
                : showDltBar
                ? dltBase.replace("rgb(", "rgba(").replace(")", ", 0.80)")
                : "transparent";
              const dltTxtC = isImb ? "#FFE600" : showDltBar ? "#ffffff" : rowDelta > 0 ? "#4ADE80" : rowDelta < 0 ? "#F87171" : "#8B95AB";
              const dltTxt = (scaledDlt >= 0.5 ? "+" : "") + fmtVol(scaledDlt);
              const rowTop = Math.min(yTop, yBot);

              return (
                <React.Fragment key={`fp-split-${fb.barIdx}-${r}`}>
                  {showLeftVol && (
                    <div
                      style={{
                        position: "absolute",
                        left: fb.x - 4 - sideW,
                        top: rowTop,
                        width: sideW,
                        height: boxH,
                        background: "transparent",
                        color: volTxtC,
                        fontSize: boxH < 12 ? "7.5px" : splitFont,
                        fontWeight: 700,
                        fontFamily: "Consolas, monospace",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "flex-end",
                        paddingRight: "3px",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                      }}
                    >
                      {fmtVol(scaledVol)}
                    </div>
                  )}
                  <div
                    style={{
                      position: "absolute",
                      left: fb.x + 4,
                      top: rowTop,
                      width: dltBarW > 0 ? dltBarW : sideW,
                      height: boxH,
                      background: dltBg,
                      borderRadius: "2px",
                      color: dltTxtC,
                      fontSize: boxH < 12 ? "7.5px" : splitFont,
                      fontWeight: isImb || isTop3Dlt ? 700 : 400,
                      fontFamily: "Consolas, monospace",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "flex-start",
                      paddingLeft: "3px",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                    }}
                  >
                    {dltTxt}
                  </div>
                </React.Fragment>
              );
            }

            const isPocClassic = r === pocIdx;
            const buyImb = hasIntrabar && (sv <= 0 ? bv > 0 : bv >= sv * fpImbRatio);
            const sellImb = hasIntrabar && (bv <= 0 ? sv > 0 : sv >= bv * fpImbRatio);
            const isImb = buyImb || sellImb;
            const intensity = maxRowDelta > 0 ? Math.min(1, Math.abs(rowDelta) / maxRowDelta) : 0;

            const bgCol = buyImb
              ? "#00A846"
              : sellImb
              ? "#D91414"
              : isPocClassic
              ? rowDelta >= 0
                ? "#0C217A"
                : "#4A0E08"
              : rowDelta >= 0
              ? axiaBlueBg(intensity)
              : axiaRedBg(intensity);
            const txtC = isImb || isPocClassic ? "#ffffff" : axiaContrastText(intensity);
            const cellLabel = compactCellText
              ? `${fmtVol(sv)}×${fmtVol(bv)}`
              : `${fmtVol(sv)} x ${fmtVol(bv)}`;

            return (
              <div
                key={`fp-${fb.barIdx}-${r}`}
                style={{
                  position: "absolute",
                  left: fb.x - cellWidth / 2 + 2,
                  top: Math.min(yTop, yBot),
                  width: cellWidth - 2,
                  height: boxH,
                  background: bgCol,
                  border: `${isImb ? 2 : 1}px solid #000000`,
                  color: txtC,
                  fontSize: boxH < 13 ? "7.5px" : cellFontSize,
                  fontWeight: isImb || isPocClassic ? 700 : 400,
                  fontFamily: "Consolas, monospace",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                }}
              >
                {cellLabel}
              </div>
            );
          });
        })}

      {/* Top-Layer Volume Bubbles + White Volume Numbers */}
      {settings.showBubbles &&
        allBubbles.map((b) => {
          const x = logicalToX(b.barIdx);
          const y = priceToY(b.price);
          if (x === null || y === null || x < -30 || x > plotRight + 30 || y < -30 || y > plotBottom + 30) {
            return null;
          }
          const baseHex = getDirHex(b.dir);
          const topRef = Math.max(settings.thresholdMult + 2.5, 4.0);
          const ratio = Math.max(0, Math.min(1, (b.mult - settings.thresholdMult) / (topRef - settings.thresholdMult)));
          const transp = Math.round(30 - ratio * 25);
          const alpha = (100 - transp) / 100;
          const diam = b.tier === 4 ? 42 : b.tier === 3 ? 34 : b.tier === 2 ? 28 : 22;

          const labelText =
            settings.bubbleTextMode === "Volume"
              ? fmtVol(b.vol)
              : settings.bubbleTextMode === "Multiple"
              ? `${b.mult.toFixed(1)}×`
              : `${fmtVol(b.vol)}\n${b.mult.toFixed(1)}×`;

          return (
            <div
              key={`bub-${b.barIdx}`}
              style={{
                position: "absolute",
                left: x - diam / 2,
                top: y - diam / 2,
                width: diam,
                height: diam,
                borderRadius: "50%",
                background: hexToRgba(baseHex, alpha),
                border: `1px solid ${hexToRgba(baseHex, Math.min(1, alpha + 0.2))}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                color: "#ffffff",
                fontSize: diam >= 34 ? "9.5px" : "8.5px",
                fontWeight: 700,
                fontFamily: "Consolas, monospace",
                lineHeight: 1.05,
                whiteSpace: "pre-line",
                boxShadow: "0 2px 6px rgba(0,0,0,0.45)",
              }}
            >
              {labelText}
            </div>
          );
        })}

      {/* Aligned 3-Row Bottom FPBS Summary Strip (Volume / Delta / DeltaDay) */}
      {settings.showFpbs && visFpBars.length > 0 && fpbsTop > 40 && (
        <>
          {visFpBars.map((d) => {
            const volInt = maxWinVol > 0 ? Math.min(1, d.totVol / maxWinVol) : 0;
            const dltInt = maxWinDelta > 0 ? Math.min(1, Math.abs(d.barDelta) / maxWinDelta) : 0;
            const cumInt = maxWinCum > 0 ? Math.min(1, Math.abs(d.cumDelta) / maxWinCum) : 0;
            const showTxt = fpbsColW >= 24;

            return (
              <React.Fragment key={`fpbs-${d.barIdx}`}>
                <div
                  style={{
                    position: "absolute",
                    left: d.x - fpbsColW / 2,
                    top: fpbsTop,
                    width: fpbsColW,
                    height: fpbsRowH,
                    background: axiaBlueBg(volInt),
                    border: "1px solid #222630",
                    color: axiaContrastText(volInt),
                    fontSize: "8.5px",
                    fontFamily: "Consolas, monospace",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                  }}
                >
                  {showTxt ? fmtVol(d.totVol) : ""}
                </div>
                <div
                  style={{
                    position: "absolute",
                    left: d.x - fpbsColW / 2,
                    top: fpbsTop + fpbsRowH,
                    width: fpbsColW,
                    height: fpbsRowH,
                    background: axiaDeltaBg(d.barDelta, maxWinDelta),
                    border: "1px solid #222630",
                    color: axiaContrastText(dltInt),
                    fontSize: "8.5px",
                    fontFamily: "Consolas, monospace",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                  }}
                >
                  {showTxt ? fmtVol(d.barDelta) : ""}
                </div>
                <div
                  style={{
                    position: "absolute",
                    left: d.x - fpbsColW / 2,
                    top: fpbsTop + fpbsRowH * 2,
                    width: fpbsColW,
                    height: fpbsRowH,
                    background: axiaDeltaBg(d.cumDelta, maxWinCum),
                    border: "1px solid #222630",
                    color: axiaContrastText(cumInt),
                    fontSize: "8.5px",
                    fontFamily: "Consolas, monospace",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                  }}
                >
                  {showTxt ? fmtVol(d.cumDelta) : ""}
                </div>
              </React.Fragment>
            );
          })}

          {/* Right-side FPBS Row Labels */}
          {[
            { label: "Volume", bg: "#1E4AD8", top: fpbsTop },
            { label: "Delta", bg: "#1E4AD8", top: fpbsTop + fpbsRowH },
            { label: "DeltaDay", bg: "#2A2E39", top: fpbsTop + fpbsRowH * 2 },
          ].map((row) => (
            <div
              key={row.label}
              style={{
                position: "absolute",
                right: 68,
                top: row.top,
                width: 52,
                height: fpbsRowH,
                background: row.bg,
                border: "1px solid #222630",
                color: "#ffffff",
                fontSize: "8.5px",
                fontWeight: 700,
                fontFamily: "Consolas, monospace",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {row.label}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
