"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  createChart,
  ColorType,
  CandlestickSeries,
  LineStyle,
  IChartApi,
  ISeriesApi,
} from "lightweight-charts";
import BacktestDomWidget, { DomRow, SinclairStats } from "./BacktestDomWidget";
import VolBubblesFpOverlay, {
  BacktestCandle,
  DEFAULT_VOL_BUBBLES_FP_SETTINGS,
  VolBubblesFpSettings,
} from "./VolBubblesFpOverlay";

// Read a design token (CSS custom property) for canvas-drawn chart elements.
const cssVar = (name: string, fallback: string) =>
  (typeof window !== "undefined" && getComputedStyle(document.documentElement).getPropertyValue(name).trim()) || fallback;


const DEFAULT_CANDLE_OPTS = {
  upColor: "#fbc02d",
  downColor: "#f57c00",
  borderVisible: true,
  wickVisible: true,
  borderUpColor: "#fbc02d",
  borderDownColor: "#f57c00",
  wickUpColor: "#fbc02d",
  wickDownColor: "#f57c00",
};

const TRANSPARENT_CANDLE_OPTS = {
  upColor: "rgba(0,0,0,0)",
  downColor: "rgba(0,0,0,0)",
  borderVisible: false,
  wickVisible: false,
  borderUpColor: "rgba(0,0,0,0)",
  borderDownColor: "rgba(0,0,0,0)",
  wickUpColor: "rgba(0,0,0,0)",
  wickDownColor: "rgba(0,0,0,0)",
};

interface PriceLevel {
  price: number;
  title: string;
  color: string;
}

interface BacktestChartProps {
  ticker: "SPY" | "QQQ";
  exchangeName: "AMEX" | "NASDAQ";
  chartTitle?: string;
  selectedDate: string;
  onDateChange?: (date: string) => void;
  availableDates?: string[];
  defaultTimeframe?: string;
  heightClass?: string;
  isBlindMode?: boolean;
  onRandomDay?: () => void;
  apiEndpoint?: string;
  defaultFpSettings?: Partial<VolBubblesFpSettings>;
}

type ToolMode = "cursor" | "ruler" | "long" | "short";

interface RulerDrawing {
  startLogical: number;
  startPrice: number;
  endLogical: number;
  endPrice: number;
  locked: boolean;
}

interface PositionDrawing {
  type: "long" | "short";
  startLogical: number;
  endLogical: number;
  entryPrice: number;
  tpPrice: number;
  slPrice: number;
}

export default function BacktestChart({
  ticker,
  exchangeName,
  selectedDate,
  heightClass = "h-[640px]",
  isBlindMode = false,
  onRandomDay,
  apiEndpoint = "/api/backtest",
  defaultFpSettings,
}: BacktestChartProps) {
  // Fixed timeframe: 5-minute RTH
  const timeframe = "5m";
  const [spotPrice, setSpotPrice] = useState<number>(0);
  const [sinclair, setSinclair] = useState<SinclairStats | undefined>(undefined);
  const [domData, setDomData] = useState<{ "0dte": DomRow[]; weekly: DomRow[] } | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(true);

  // Full day candles & step-by-step replay state (starts at 3 candles!)
  const [candlesData, setCandlesData] = useState<any[]>([]);
  const [visibleCount, setVisibleCount] = useState<number>(3);
  const [levelsData, setLevelsData] = useState<PriceLevel[]>([]);
  const [londonOpen, setLondonOpen] = useState<{ hi: number; lo: number; label: string } | null>(null);
  const [preMarketDelta, setPreMarketDelta] = useState<number>(0);
  const [histRowBase, setHistRowBase] = useState<number | undefined>(undefined);
  const [histDltBase, setHistDltBase] = useState<number | undefined>(undefined);

  // Interactive Tools: Cursor, Ruler (Measure), Long Position, Short Position
  const [activeTool, setActiveTool] = useState<ToolMode>("cursor");
  const [ruler, setRuler] = useState<RulerDrawing | null>(null);
  const [position, setPosition] = useState<PositionDrawing | null>(null);
  const [dragPart, setDragPart] = useState<null | "tp" | "sl" | "entry" | "rightEdge">(null);

  // Vol Bubbles & Axia Footprint Indicator State
  const [fpSettings, setFpSettings] = useState<VolBubblesFpSettings>({
    ...DEFAULT_VOL_BUBBLES_FP_SETTINGS,
    ...defaultFpSettings,
  });
  const [showFpMenu, setShowFpMenu] = useState<boolean>(false);
  const hideNativeCandles = fpSettings.fpMode === "split" && fpSettings.enabled && fpSettings.showFootprint;
  const hideNativeRef = useRef<boolean>(hideNativeCandles);
  hideNativeRef.current = hideNativeCandles;

  // Lot Size & Contract Multiplier: 0.10 lot for SPY, 0.05 lot for QQQ
  const [lotSize, setLotSize] = useState<number>(ticker === "SPY" ? 0.10 : 0.05);
  const [contractMultiplier, setContractMultiplier] = useState<number>(100);

  useEffect(() => {
    setLotSize(ticker === "SPY" ? 0.10 : 0.05);
  }, [ticker]);

  // Force re-render of SVG/HTML overlay when chart pans/zooms
  const [, setOverlayTick] = useState<number>(0);
  const triggerOverlayUpdate = useCallback(() => {
    setOverlayTick((t) => t + 1);
  }, []);

  const containerRef = useRef<HTMLDivElement>(null);
  const chartWrapperRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const priceLinesRef = useRef<any[]>([]);
  const isInitialLoadRef = useRef<boolean>(true);

  // Apply sliced candles and option levels to chart
  const renderChartData = useCallback(
    (allCandles: any[], count: number, levels: PriceLevel[], resetViewport: boolean) => {
      if (!seriesRef.current || !chartRef.current || allCandles.length === 0) return;

      try {
        const sliced = allCandles.slice(0, Math.max(1, Math.min(count, allCandles.length)));
        seriesRef.current.setData(sliced as any);

        // Clear old price lines
        priceLinesRef.current.forEach((pl) => {
          try {
            seriesRef.current?.removePriceLine(pl);
          } catch {}
        });
        priceLinesRef.current = [];

        // Draw ThetaData 09:40 ET Options Levels (mask dates in titles if in blind mode)
        if (Array.isArray(levels)) {
          levels.forEach((lvl: PriceLevel) => {
            if (lvl.price > 0 && seriesRef.current && Number.isFinite(lvl.price)) {
              let displayTitle = lvl.title;
              if (isBlindMode) {
                // Strip date text like "(09:40 Oct 16)" -> "(09:40)"
                displayTitle = displayTitle.replace(/\s*\(\d{2}:\d{2}\s+[A-Za-z]+\s+\d+\)/, " (09:40)");
                displayTitle = displayTitle.replace(/\s*\([A-Za-z]+\s+\d+\)/, "");
              }
              const pl = seriesRef.current.createPriceLine({
                price: lvl.price,
                color: lvl.color,
                lineWidth: 2,
                lineStyle: LineStyle.Solid,
                axisLabelVisible: true,
                title: displayTitle,
              });
              priceLinesRef.current.push(pl);
            }
          });
        }

        if (resetViewport) {
          // Immediately center directly on price - fit the candles cleanly without floating in the air
          chartRef.current.timeScale().fitContent();
          setTimeout(() => {
            if (chartRef.current && seriesRef.current) {
              chartRef.current.timeScale().setVisibleLogicalRange({
                from: -1,
                to: 14,
              });
              seriesRef.current.priceScale().applyOptions({ autoScale: true });
            }
          }, 35);
        } else {
          // If the newly revealed bar is near or beyond the right edge, scroll gently
          const range = chartRef.current.timeScale().getVisibleLogicalRange();
          if (range && sliced.length - 1 > range.to - 2) {
            const span = range.to - range.from;
            chartRef.current.timeScale().setVisibleLogicalRange({
              from: sliced.length - 1 - span + 6,
              to: sliced.length - 1 + 6,
            });
          }
        }
        triggerOverlayUpdate();
      } catch (err) {
        console.error("Error rendering chart data:", err);
      }
    },
    [isBlindMode, triggerOverlayUpdate]
  );

  // Fetch backtest data for selected day
  const fetchBacktestData = useCallback(async () => {
    if (!selectedDate) return;
    setLoading(true);

    try {
      const res = await fetch(
        `${apiEndpoint}?ticker=${ticker}&timeframe=5m&date=${selectedDate}`
      );
      if (!res.ok) throw new Error("Failed to load backtest data");
      const data = await res.json();

      setSpotPrice(data.spot || 0);
      setSinclair(data.sinclair);
      setDomData(data.dom);
      setLondonOpen(data.londonOpen ?? null);
      setPreMarketDelta(typeof data.preMarketDelta === "number" ? data.preMarketDelta : 0);
      setHistRowBase(typeof data.histRowBase === "number" ? data.histRowBase : undefined);
      setHistDltBase(typeof data.histDltBase === "number" ? data.histDltBase : undefined);

      const loadedCandles = Array.isArray(data.candles) ? data.candles : [];
      const loadedLevels = Array.isArray(data.levels) ? data.levels : [];

      setCandlesData(loadedCandles);
      setLevelsData(loadedLevels);

      // Start each day at the first 3 candles (visibleCount = 3)
      const initialBars = Math.min(3, loadedCandles.length || 3);
      setVisibleCount(initialBars);
      isInitialLoadRef.current = true;

      if (seriesRef.current && loadedCandles.length > 0) {
        renderChartData(loadedCandles, initialBars, loadedLevels, true);
        isInitialLoadRef.current = false;
      }
    } catch (err) {
      console.error(`Error loading backtest data for ${ticker} on ${selectedDate}:`, err);
    } finally {
      setLoading(false);
    }
  }, [ticker, selectedDate, apiEndpoint, renderChartData]);

  // Initialize Lightweight Chart
  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: cssVar("--muted", "#71717a"),
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
      crosshair: {
        mode: 0,
        vertLine: { color: "rgba(255, 255, 255, 0.25)", width: 1, style: LineStyle.Dashed },
        horzLine: { color: "rgba(255, 255, 255, 0.25)", width: 1, style: LineStyle.Dashed },
      },
      localization: {
        locale: "en-US",
        dateFormat: "HH:mm",
        timeFormatter: (time: any) => {
          let date: Date;
          if (typeof time === "number") {
            date = new Date(time > 1e11 ? time : time * 1000);
          } else if (time && typeof time === "object" && "year" in time) {
            date = new Date(Date.UTC(time.year, time.month - 1, time.day));
          } else {
            date = new Date();
          }
          if (isBlindMode) {
            return new Intl.DateTimeFormat("en-US", {
              timeZone: "Europe/Sofia",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            }).format(date);
          }
          return new Intl.DateTimeFormat("en-US", {
            timeZone: "Europe/Sofia",
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          }).format(date);
        },
      },
      timeScale: {
        borderColor: cssVar("--line", "#e4e4e7"),
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        tickMarkFormatter: (time: any) => {
          let date: Date;
          if (typeof time === "number") {
            date = new Date(time > 1e11 ? time : time * 1000);
          } else if (time && typeof time === "object" && "year" in time) {
            date = new Date(Date.UTC(time.year, time.month - 1, time.day));
          } else {
            date = new Date();
          }
          return new Intl.DateTimeFormat("en-US", {
            timeZone: "Europe/Sofia",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          }).format(date);
        },
      },
      rightPriceScale: {
        borderColor: cssVar("--line", "#e4e4e7"),
        visible: true,
        autoScale: true,
      },
      autoSize: true,
    });

    const candleSeries = chart.addSeries(
      CandlestickSeries,
      hideNativeRef.current ? TRANSPARENT_CANDLE_OPTS : DEFAULT_CANDLE_OPTS
    );

    chartRef.current = chart;
    seriesRef.current = candleSeries;

    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      triggerOverlayUpdate();
    });

    const resizeObserver = new ResizeObserver((entries) => {
      if (!entries || entries.length === 0) return;
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) {
        chart.applyOptions({ width, height });
        triggerOverlayUpdate();
      }
    });

    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [isBlindMode, triggerOverlayUpdate]);

  useEffect(() => {
    fetchBacktestData();
  }, [fetchBacktestData]);

  // Update chart when visibleCount changes
  useEffect(() => {
    if (seriesRef.current && candlesData.length > 0) {
      renderChartData(candlesData, visibleCount, levelsData, isInitialLoadRef.current);
      isInitialLoadRef.current = false;
    }
  }, [candlesData, visibleCount, levelsData, renderChartData]);

  // Hide native candlestick bodies in split footprint mode so slim centered candles render cleanly
  useEffect(() => {
    if (!seriesRef.current) return;
    seriesRef.current.applyOptions(hideNativeCandles ? TRANSPARENT_CANDLE_OPTS : DEFAULT_CANDLE_OPTS);
  }, [hideNativeCandles, isBlindMode]);

  // Step controls (minimum 3 candles)
  const stepForward = useCallback(
    (step: number = 1) => {
      setVisibleCount((prev) => Math.min(candlesData.length, prev + step));
    },
    [candlesData.length]
  );

  const stepBackward = useCallback(() => {
    setVisibleCount((prev) => Math.max(3, prev - 1));
  }, []);

  const resetToThree = useCallback(() => {
    isInitialLoadRef.current = true;
    setVisibleCount(Math.min(3, candlesData.length || 3));
  }, [candlesData.length]);

  const showAllCandles = useCallback(() => {
    setVisibleCount(candlesData.length);
    setTimeout(() => {
      chartRef.current?.timeScale().fitContent();
      triggerOverlayUpdate();
    }, 30);
  }, [candlesData.length, triggerOverlayUpdate]);

  // Coordinate conversion helpers
  const xToLogical = (x: number): number => {
    if (!chartRef.current) return 0;
    const l = chartRef.current.timeScale().coordinateToLogical(x);
    return l !== null ? Number(l) : Math.max(0, visibleCount - 1);
  };

  const logicalToX = (logical: number): number | null => {
    if (!chartRef.current) return null;
    const x = chartRef.current.timeScale().logicalToCoordinate(logical as any);
    return x !== null ? Number(x) : null;
  };

  const yToPrice = (y: number): number => {
    if (!seriesRef.current) return spotPrice;
    const p = seriesRef.current.coordinateToPrice(y);
    return p !== null ? Number(p) : spotPrice;
  };

  const priceToY = (price: number): number | null => {
    if (!seriesRef.current) return null;
    const y = seriesRef.current.priceToCoordinate(price);
    return y !== null ? Number(y) : null;
  };

  // Mouse handlers on chart wrapper for Ruler & Long/Short Position placement and dragging
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!chartWrapperRef.current) return;
    const rect = chartWrapperRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Ignore clicks on right price axis (~65px) or bottom time axis (~28px)
    if (x > rect.width - 65 || y > rect.height - 28) return;

    const clickLogical = xToLogical(x);
    const clickPrice = yToPrice(y);

    if (activeTool === "ruler") {
      if (!ruler || ruler.locked) {
        setRuler({
          startLogical: Math.round(clickLogical),
          startPrice: clickPrice,
          endLogical: Math.round(clickLogical),
          endPrice: clickPrice,
          locked: false,
        });
      } else {
        setRuler({
          ...ruler,
          endLogical: Math.round(clickLogical),
          endPrice: clickPrice,
          locked: true,
        });
        setActiveTool("cursor");
      }
      return;
    }

    if (activeTool === "long" || activeTool === "short") {
      const isLong = activeTool === "long";
      const tpDist = clickPrice * 0.004;
      const slDist = clickPrice * 0.002;
      const startL = Math.max(0, Math.round(clickLogical));
      setPosition({
        type: activeTool,
        startLogical: startL,
        endLogical: startL + 12,
        entryPrice: Number(clickPrice.toFixed(2)),
        tpPrice: Number((isLong ? clickPrice + tpDist : clickPrice - tpDist).toFixed(2)),
        slPrice: Number((isLong ? clickPrice - slDist : clickPrice + slDist).toFixed(2)),
      });
      setActiveTool("cursor");
      return;
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!chartWrapperRef.current) return;
    const rect = chartWrapperRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (ruler && !ruler.locked) {
      setRuler((prev) =>
        prev
          ? {
              ...prev,
              endLogical: Math.round(xToLogical(x)),
              endPrice: yToPrice(y),
            }
          : null
      );
      return;
    }

    if (dragPart && position) {
      const newPrice = Number(yToPrice(y).toFixed(2));
      const newLogical = Math.round(xToLogical(x));

      setPosition((prev) => {
        if (!prev) return null;
        if (dragPart === "tp") {
          if (prev.type === "long") {
            return { ...prev, tpPrice: Math.max(prev.entryPrice + 0.05, newPrice) };
          } else {
            return { ...prev, tpPrice: Math.min(prev.entryPrice - 0.05, newPrice) };
          }
        }
        if (dragPart === "sl") {
          if (prev.type === "long") {
            return { ...prev, slPrice: Math.min(prev.entryPrice - 0.05, newPrice) };
          } else {
            return { ...prev, slPrice: Math.max(prev.entryPrice + 0.05, newPrice) };
          }
        }
        if (dragPart === "entry") {
          const tpDelta = prev.tpPrice - prev.entryPrice;
          const slDelta = prev.slPrice - prev.entryPrice;
          const widthL = prev.endLogical - prev.startLogical;
          const nextStart = Math.max(0, newLogical);
          return {
            ...prev,
            startLogical: nextStart,
            endLogical: nextStart + widthL,
            entryPrice: newPrice,
            tpPrice: Number((newPrice + tpDelta).toFixed(2)),
            slPrice: Number((newPrice + slDelta).toFixed(2)),
          };
        }
        if (dragPart === "rightEdge") {
          return {
            ...prev,
            endLogical: Math.max(prev.startLogical + 3, newLogical),
          };
        }
        return prev;
      });
    }
  };

  const handleMouseUp = () => {
    if (dragPart) {
      setDragPart(null);
      if (chartRef.current) {
        chartRef.current.applyOptions({ handleScroll: true, handleScale: true });
      }
    }
  };

  const startDraggingPart = (part: "tp" | "sl" | "entry" | "rightEdge") => (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setDragPart(part);
    if (chartRef.current) {
      chartRef.current.applyOptions({ handleScroll: false, handleScale: false });
    }
  };

  // Price at third candle
  const currentCandle =
    candlesData.length > 0
      ? candlesData[Math.min(visibleCount - 1, candlesData.length - 1)]
      : null;
  const currentClosePrice = currentCandle ? Number(currentCandle.close) : spotPrice;

  // Compute Ruler overlay coordinates & stats
  let rulerOverlay: React.ReactNode = null;
  if (ruler) {
    const x1 = logicalToX(ruler.startLogical);
    const x2 = logicalToX(ruler.endLogical);
    const y1 = priceToY(ruler.startPrice);
    const y2 = priceToY(ruler.endPrice);

    if (x1 !== null && x2 !== null && y1 !== null && y2 !== null) {
      const diff = ruler.endPrice - ruler.startPrice;
      const pct = ruler.startPrice > 0 ? (diff / ruler.startPrice) * 100 : 0;
      const barsCount = Math.abs(ruler.endLogical - ruler.startLogical);
      const minsPerBar = 5;
      const totalMins = barsCount * minsPerBar;
      const isUp = diff >= 0;
      const boxBg = isUp ? "rgba(56, 189, 248, 0.18)" : "rgba(244, 63, 94, 0.18)";
      const borderColor = isUp ? "#38bdf8" : "#f43f5e";

      const left = Math.min(x1, x2);
      const width = Math.max(4, Math.abs(x2 - x1));
      const top = Math.min(y1, y2);
      const height = Math.max(2, Math.abs(y2 - y1));

      rulerOverlay = (
        <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden font-mono">
          <div
            style={{
              position: "absolute",
              left,
              top,
              width,
              height,
              background: boxBg,
              border: `1.5px dashed ${borderColor}`,
            }}
          />
          <svg className="absolute inset-0 w-full h-full">
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={borderColor} strokeWidth="1.5" />
            <circle cx={x1} cy={y1} r="3.5" fill={borderColor} />
            <circle cx={x2} cy={y2} r="3.5" fill={borderColor} />
          </svg>
          <div
            style={{
              position: "absolute",
              left: Math.max(8, Math.min(left + width / 2 - 85, (chartWrapperRef.current?.clientWidth || 800) - 210)),
              top: y2 < y1 ? Math.max(8, top - 44) : top + height + 6,
              background: isUp ? "#0284c7" : "#e11d48",
              color: "#ffffff",
              padding: "4px 10px",
              borderRadius: "5px",
              fontSize: "11px",
              fontWeight: 900,
              boxShadow: "0 4px 14px rgba(0,0,0,0.75)",
              whiteSpace: "nowrap",
              border: "1px solid rgba(255,255,255,0.35)",
            }}
          >
            <div>
              {diff >= 0 ? "+" : ""}
              {diff.toFixed(2)} ({pct >= 0 ? "+" : ""}
              {pct.toFixed(2)}%)
            </div>
            <div className="text-[10px] font-normal opacity-90">
              {barsCount} bars · {totalMins} mins (${ruler.startPrice.toFixed(2)} → ${ruler.endPrice.toFixed(2)})
            </div>
          </div>
        </div>
      );
    }
  }

  // Compute TradingView Long / Short Position Overlay
  let positionOverlay: React.ReactNode = null;
  if (position) {
    const x1 = logicalToX(position.startLogical);
    const x2 = logicalToX(position.endLogical);
    const yEntry = priceToY(position.entryPrice);
    const yTp = priceToY(position.tpPrice);
    const ySl = priceToY(position.slPrice);

    if (x1 !== null && x2 !== null && yEntry !== null && yTp !== null && ySl !== null) {
      const left = Math.min(x1, x2);
      const width = Math.max(70, Math.abs(x2 - x1));
      const units = lotSize * contractMultiplier;

      const isLong = position.type === "long";
      const tpDiff = isLong
        ? position.tpPrice - position.entryPrice
        : position.entryPrice - position.tpPrice;
      const slDiff = isLong
        ? position.entryPrice - position.slPrice
        : position.slPrice - position.entryPrice;

      const tpPct = position.entryPrice > 0 ? (tpDiff / position.entryPrice) * 100 : 0;
      const slPct = position.entryPrice > 0 ? (slDiff / position.entryPrice) * 100 : 0;

      const tpDollars = tpDiff * units;
      const slDollars = slDiff * units;
      const rrRatio = slDiff > 0 ? tpDiff / slDiff : 0;

      const liveDiff = isLong
        ? currentClosePrice - position.entryPrice
        : position.entryPrice - currentClosePrice;
      const livePct = position.entryPrice > 0 ? (liveDiff / position.entryPrice) * 100 : 0;
      const liveDollars = liveDiff * units;

      const tpTop = Math.min(yEntry, yTp);
      const tpHeight = Math.max(2, Math.abs(yEntry - yTp));
      const slTop = Math.min(yEntry, ySl);
      const slHeight = Math.max(2, Math.abs(yEntry - ySl));

      positionOverlay = (
        <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden font-mono">
          {/* Take Profit Zone (Green) */}
          <div
            style={{
              position: "absolute",
              left,
              top: tpTop,
              width,
              height: tpHeight,
              background: "rgba(16, 185, 129, 0.24)",
              borderLeft: "2px solid #10b981",
              borderRight: "1px dashed rgba(16, 185, 129, 0.6)",
            }}
          />

          {/* Stop Loss Zone (Red) */}
          <div
            style={{
              position: "absolute",
              left,
              top: slTop,
              width,
              height: slHeight,
              background: "rgba(239, 68, 68, 0.24)",
              borderLeft: "2px solid #ef4444",
              borderRight: "1px dashed rgba(239, 68, 68, 0.6)",
            }}
          />

          {/* Draggable TP Line & Info Pill */}
          <div
            onMouseDown={startDraggingPart("tp")}
            title="Drag to adjust Take Profit (TP)"
            className="pointer-events-auto cursor-ns-resize group"
            style={{
              position: "absolute",
              left,
              top: yTp - 5,
              width,
              height: 10,
              display: "flex",
              alignItems: "center",
            }}
          >
            <div className="w-full h-[2px] bg-[var(--up)] group-hover:h-[3px]" />
            <div
              style={{
                position: "absolute",
                left: 6,
                top: isLong ? -24 : 8,
                background: "#065f46",
                border: "1px solid #10b981",
                color: "#ecfdf5",
                padding: "2px 8px",
                borderRadius: "4px",
                fontSize: "10.5px",
                fontWeight: 800,
                whiteSpace: "nowrap",
                boxShadow: "0 2px 8px rgba(0,0,0,0.8)",
              }}
            >
              TP: ${position.tpPrice.toFixed(2)} | +{tpPct.toFixed(2)}% (+${tpDiff.toFixed(2)}) | Profit: +${tpDollars.toFixed(2)}
            </div>
          </div>

          {/* Draggable Entry Line & Center Info Pill */}
          <div
            onMouseDown={startDraggingPart("entry")}
            title="Drag to move Entry position"
            className="pointer-events-auto cursor-move group"
            style={{
              position: "absolute",
              left,
              top: yEntry - 5,
              width,
              height: 10,
              display: "flex",
              alignItems: "center",
            }}
          >
            <div className="w-full h-[2px] bg-[var(--fg)] group-hover:bg-[var(--accent)]" />
            <div
              style={{
                position: "absolute",
                left: 6,
                top: -11,
                background: "var(--hover)",
                border: "1px solid #38bdf8",
                color: "var(--fg)",
                padding: "2px 8px",
                borderRadius: "4px",
                fontSize: "10.5px",
                fontWeight: 900,
                whiteSpace: "nowrap",
                boxShadow: "0 2px 8px rgba(0,0,0,0.85)",
              }}
            >
              <span className={isLong ? "text-[var(--up)]" : "text-[var(--down)]"}>
                {isLong ? "▲ LONG" : "▼ SHORT"}
              </span>{" "}
              {lotSize.toFixed(2)} lots ({units.toFixed(0)} units) @ ${position.entryPrice.toFixed(2)} | R:R 1:{rrRatio.toFixed(2)} |{" "}
              <span className={liveDollars >= 0 ? "text-[var(--up)]" : "text-[var(--down)]"}>
                Live: {liveDollars >= 0 ? "+" : ""}${liveDollars.toFixed(2)} ({livePct >= 0 ? "+" : ""}
                {livePct.toFixed(2)}%)
              </span>
            </div>
          </div>

          {/* Draggable SL Line & Info Pill */}
          <div
            onMouseDown={startDraggingPart("sl")}
            title="Drag to adjust Stop Loss (SL)"
            className="pointer-events-auto cursor-ns-resize group"
            style={{
              position: "absolute",
              left,
              top: ySl - 5,
              width,
              height: 10,
              display: "flex",
              alignItems: "center",
            }}
          >
            <div className="w-full h-[2px] bg-[var(--down)] group-hover:h-[3px]" />
            <div
              style={{
                position: "absolute",
                left: 6,
                top: isLong ? 8 : -24,
                background: "#7f1d1d",
                border: "1px solid #ef4444",
                color: "#fef2f2",
                padding: "2px 8px",
                borderRadius: "4px",
                fontSize: "10.5px",
                fontWeight: 800,
                whiteSpace: "nowrap",
                boxShadow: "0 2px 8px rgba(0,0,0,0.8)",
              }}
            >
              SL: ${position.slPrice.toFixed(2)} | -{slPct.toFixed(2)}% (-${slDiff.toFixed(2)}) | Loss: -${slDollars.toFixed(2)}
            </div>
          </div>

          {/* Right Edge Width Handle */}
          <div
            onMouseDown={startDraggingPart("rightEdge")}
            title="Drag to resize position width"
            className="pointer-events-auto cursor-ew-resize"
            style={{
              position: "absolute",
              left: left + width - 5,
              top: Math.min(tpTop, slTop),
              width: 10,
              height: Math.max(tpTop + tpHeight, slTop + slHeight) - Math.min(tpTop, slTop),
            }}
          />
        </div>
      );
    }
  }

  return (
    <div className={`relative w-full ${heightClass} bg-black border border-[var(--line)] rounded-lg overflow-hidden flex flex-col`}>
      {/* Replay & TradingView Drawing Tools Toolbar */}
      <div className="h-10 px-3 bg-[var(--surface)] border-b border-[var(--line)] flex items-center justify-between text-xs font-mono select-none flex-shrink-0 z-30">
        {/* Left: Candle-by-Candle Replay Controls (Starting at 3rd Candle) */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-[var(--muted)] uppercase mr-1">CANDLES:</span>

          <button
            onClick={resetToThree}
            title="Reset to first 3 candles"
            className="px-2 py-1 rounded bg-[var(--hover)] hover:bg-[var(--line)] text-[var(--fg)] border border-[var(--line)] text-[10.5px] font-bold transition-colors"
          >
            ⏮ First 3
          </button>

          <button
            onClick={stepBackward}
            disabled={visibleCount <= 3}
            title="Step back 1 candle"
            className={`px-2 py-1 rounded border text-[10.5px] font-bold transition-colors ${
              visibleCount > 3
                ? "bg-[var(--hover)] hover:bg-[var(--line)] text-[var(--fg)] border-[var(--line)]"
                : "bg-black/30 text-[var(--muted)] border-[var(--line)] cursor-not-allowed"
            }`}
          >
            ◀ -1
          </button>

          <button
            onClick={() => stepForward(1)}
            disabled={visibleCount >= candlesData.length}
            title="Step forward 1 candle"
            className={`px-3 py-1 rounded border text-[11px] font-bold transition-all ${
              visibleCount < candlesData.length
                ? "bg-[var(--up)] hover:bg-[var(--up)] text-white border-[var(--up)] active:scale-95"
                : "bg-black/30 text-[var(--muted)] border-[var(--line)] cursor-not-allowed"
            }`}
          >
            ▶ +1 Bar
          </button>

          <button
            onClick={() => stepForward(5)}
            disabled={visibleCount >= candlesData.length}
            title="Step forward 5 candles"
            className={`px-2 py-1 rounded border text-[10.5px] font-bold transition-colors ${
              visibleCount < candlesData.length
                ? "bg-[var(--hover)] hover:bg-[var(--line)] text-[var(--fg)] border-[var(--line)]"
                : "bg-black/30 text-[var(--muted)] border-[var(--line)] cursor-not-allowed"
            }`}
          >
            +5 ⏩
          </button>

          <button
            onClick={showAllCandles}
            disabled={visibleCount >= candlesData.length}
            title="Reveal all candles for the session"
            className="px-2 py-1 rounded bg-[var(--hover)] hover:bg-[var(--line)] text-[var(--fg)] border border-[var(--line)] text-[10.5px] font-bold transition-colors"
          >
            All
          </button>

          <div className="h-4 w-[1px] bg-[var(--line)] ml-1" />

          {/* Current Close Price display */}
          <span className="text-[11px] font-bold text-[var(--accent)] font-mono px-1">
            ${currentClosePrice.toFixed(2)}
          </span>
        </div>

        {/* Right: Random Day, Measure Tool, Long/Short Position Tools & Lot Calculator */}
        <div className="flex items-center gap-2">
          {/* Random Day Button placed right on this toolbar */}
          {onRandomDay && (
            <button
              onClick={onRandomDay}
              className="flex items-center gap-1.5 px-3 py-1 bg-[var(--accent)] hover:opacity-90 text-white rounded-md text-[11px] font-bold transition-all active:scale-95"
              title="Pick a random session without showing the date for a 100% unbiased backtest"
            >
              <span>🎲</span>
              <span>Random Day</span>
            </button>
          )}

          <div className="h-4 w-[1px] bg-[var(--line)]" />

          <button
            onClick={() => setActiveTool(activeTool === "ruler" ? "cursor" : "ruler")}
            className={`px-2.5 py-1 rounded border text-[10.5px] font-bold transition-all ${
              activeTool === "ruler"
                ? "bg-[var(--accent)] text-white border-[var(--accent)] font-bold"
                : "bg-[var(--hover)] hover:bg-[var(--line)] text-[var(--fg)] border-[var(--line)]"
            }`}
            title="Click 2 points on chart to measure percentage and price distance"
          >
            📏 Measure (%)
          </button>

          <button
            onClick={() => setActiveTool(activeTool === "long" ? "cursor" : "long")}
            className={`px-2.5 py-1 rounded border text-[10.5px] font-bold transition-all ${
              activeTool === "long"
                ? "bg-[var(--up)] text-white border-[var(--up)] font-bold"
                : "bg-[var(--up)]/60 hover:bg-[var(--up)] text-[var(--up)] border-[var(--up)]/50"
            }`}
            title="Click on chart to place a Long Position with TP & SL"
          >
            📈 Long
          </button>

          <button
            onClick={() => setActiveTool(activeTool === "short" ? "cursor" : "short")}
            className={`px-2.5 py-1 rounded border text-[10.5px] font-bold transition-all ${
              activeTool === "short"
                ? "bg-[var(--down)] text-[var(--fg)] border-[var(--down)] font-bold"
                : "bg-[var(--down)]/60 hover:bg-[var(--down)] text-[var(--down)] border-[var(--down)]/50"
            }`}
            title="Click on chart to place a Short Position with TP & SL"
          >
            📉 Short
          </button>

          {/* Lot Size & Multiplier Controls */}
          <div className="flex items-center gap-1 bg-[var(--hover)] px-2 py-0.5 rounded border border-[var(--line)]">
            <span className="text-[10px] text-[var(--muted)]">Lot:</span>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={lotSize}
              onChange={(e) => setLotSize(Math.max(0.01, parseFloat(e.target.value) || 0.01))}
              className="w-12 bg-black text-[var(--warn)] font-bold text-[11px] px-1 py-0.5 rounded border border-[var(--line)] text-center focus:outline-none"
            />
            <select
              value={contractMultiplier}
              onChange={(e) => setContractMultiplier(Number(e.target.value))}
              title="Contract unit multiplier (100 = standard Stock/ETF CFD lot)"
              className="bg-black text-[var(--fg)] text-[10px] px-1 py-0.5 rounded border border-[var(--line)] focus:outline-none"
            >
              <option value={100}>1 lot = 100</option>
              <option value={1000}>1 lot = 1000</option>
              <option value={10}>1 lot = 10</option>
              <option value={1}>1 lot = 1</option>
            </select>
          </div>

          {(ruler || position) && (
            <button
              onClick={() => {
                setRuler(null);
                setPosition(null);
                setActiveTool("cursor");
              }}
              className="px-2 py-1 rounded bg-[var(--hover)] hover:bg-rose-900 text-rose-200 border border-[var(--down)]/40 text-[10.5px] font-bold transition-colors"
              title="Clear active ruler and positions"
            >
              ✕ Clear
            </button>
          )}

          {/* Vol Bubbles & Axia Footprint Indicator Toggle & Settings */}
          <div className="relative">
            <div className="flex items-center">
              <button
                onClick={() => setFpSettings((s) => ({ ...s, enabled: !s.enabled }))}
                className={`px-2 py-1 rounded-l border text-[10.5px] font-bold transition-all ${
                  fpSettings.enabled
                    ? "bg-teal-600/25 text-teal-300 border-teal-500/60"
                    : "bg-[var(--hover)] text-[var(--muted)] border-[var(--line)]"
                }`}
                title="Toggle Volume Bubbles & Axia Footprint indicator"
              >
                🫧 Vol Bubbles FP
              </button>
              <button
                onClick={() => setShowFpMenu((v) => !v)}
                className={`px-1.5 py-1 rounded-r border-y border-r text-[10px] font-bold transition-all ${
                  fpSettings.enabled
                    ? "bg-teal-600/20 text-teal-300 border-teal-500/60 hover:bg-teal-600/35"
                    : "bg-[var(--hover)] text-[var(--muted)] border-[var(--line)]"
                }`}
                title="Indicator layers & settings"
              >
                ▾
              </button>
            </div>

            {showFpMenu && (
              <div
                className="absolute right-0 top-8 w-56 bg-[#0b0f17] border border-[#1e293b] rounded-md shadow-2xl p-2.5 z-50 text-[11px] font-mono space-y-1.5"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between text-[10px] text-[#94a3b8] font-bold border-b border-[#1e293b] pb-1">
                  <span>VOL BUBBLES &amp; AXIA FP</span>
                  <button onClick={() => setShowFpMenu(false)} className="text-[#64748b] hover:text-white">✕</button>
                </div>
                {[
                  { key: "showBubbles" as const, label: "Volume Bubbles" },
                  { key: "showRays" as const, label: "Top 3 S/R Rays" },
                  { key: "showLondonOpen" as const, label: "London Open 15m H/L" },
                  { key: "showUsOpen" as const, label: "US Open 15m H/L" },
                  { key: "showPriceLine" as const, label: "Current Price Line" },
                  { key: "showFootprint" as const, label: "Axia Footprint" },
                  { key: "showFpbs" as const, label: "Bottom FPBS Strip" },
                ].map((opt) => (
                  <label key={opt.key} className="flex items-center justify-between cursor-pointer text-[#e2e8f0] hover:text-white">
                    <span>{opt.label}</span>
                    <input
                      type="checkbox"
                      checked={fpSettings[opt.key]}
                      onChange={(e) =>
                        setFpSettings((s) => ({ ...s, [opt.key]: e.target.checked, enabled: true }))
                      }
                      className="accent-teal-500"
                    />
                  </label>
                ))}
                <div className="pt-1 border-t border-[#1e293b] flex items-center justify-between">
                  <span className="text-[#94a3b8]">Threshold (×)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="1.0"
                    value={fpSettings.thresholdMult}
                    onChange={(e) =>
                      setFpSettings((s) => ({
                        ...s,
                        thresholdMult: Math.max(1.0, parseFloat(e.target.value) || 1.5),
                      }))
                    }
                    className="w-14 bg-black text-[#e2e8f0] px-1 py-0.5 rounded border border-[#334155] text-center"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#94a3b8]">Bubble Text</span>
                  <select
                    value={fpSettings.bubbleTextMode}
                    onChange={(e) =>
                      setFpSettings((s) => ({
                        ...s,
                        bubbleTextMode: e.target.value as VolBubblesFpSettings["bubbleTextMode"],
                      }))
                    }
                    className="bg-black text-[#e2e8f0] px-1 py-0.5 rounded border border-[#334155] text-[10px]"
                  >
                    <option value="Volume">Volume</option>
                    <option value="Multiple">Multiple</option>
                    <option value="Both">Both</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Helper banner when an interactive tool is armed */}
      {activeTool !== "cursor" && (
        <div className="bg-[var(--accent)]/90 text-[var(--fg)] text-[11px] font-mono font-bold px-3 py-1 text-center z-30">
          {activeTool === "ruler" &&
            (ruler && !ruler.locked
              ? "📏 Move mouse and click second point to lock measurement..."
              : "📏 Click start point on chart to measure...")}
          {activeTool === "long" &&
            `📈 Click on chart to place LONG position (${lotSize.toFixed(2)} lots ${ticker})...`}
          {activeTool === "short" &&
            `📉 Click on chart to place SHORT position (${lotSize.toFixed(2)} lots ${ticker})...`}
        </div>
      )}

      {/* Main Body: 2-Column Side-by-Side Flex Layout */}
      <div className="relative flex-1 w-full flex flex-row min-h-0 bg-black overflow-hidden">
        {/* Left Column: Dedicated Fixed Space for Options DOM Only */}
        <div className="w-[316px] min-w-[316px] max-w-[316px] h-full bg-[var(--surface)] border-r border-[var(--line)] p-2 flex flex-col z-10 overflow-hidden">
          <BacktestDomWidget
            ticker={ticker}
            selectedDate={selectedDate}
            sinclair={sinclair}
            domData={domData}
            spot={currentClosePrice || spotPrice}
            isBlindMode={isBlindMode}
          />
        </div>

        {/* Right Column: Candlestick Chart Canvas + Interactive Overlays */}
        <div
          ref={chartWrapperRef}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          className={`relative flex-1 h-full min-w-0 bg-black ${
            activeTool !== "cursor" ? "cursor-crosshair" : ""
          }`}
        >
          <div ref={containerRef} className="w-full h-full" />

          {/* Volume Bubbles & Axia Footprint Indicator Overlay */}
          <VolBubblesFpOverlay
            candles={candlesData.slice(0, Math.max(1, Math.min(visibleCount, candlesData.length))) as BacktestCandle[]}
            logicalToX={logicalToX}
            priceToY={priceToY}
            chartWidth={chartWrapperRef.current?.clientWidth || 0}
            chartHeight={chartWrapperRef.current?.clientHeight || 0}
            settings={fpSettings}
            londonOpen={londonOpen}
            preMarketDelta={preMarketDelta}
            histRowBase={histRowBase}
            histDltBase={histDltBase}
          />

          {/* Ruler Overlay */}
          {rulerOverlay}

          {/* Long / Short Position Overlay */}
          {positionOverlay}

          {/* Loading Spinner */}
          {loading && (
            <div className="absolute inset-0 bg-black/60 flex items-center justify-center pointer-events-none z-30 font-mono text-xs text-[var(--muted)]">
              <span className="">
                Loading {ticker} session...
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
