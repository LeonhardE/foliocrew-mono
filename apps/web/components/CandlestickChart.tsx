"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  CandlestickSeries,
  ColorType,
  LineStyle,
  TickMarkType,
  createChart,
  type CandlestickData,
  type IChartApi,
  type Time,
  type IPriceLine,
  type ISeriesApi,
} from "lightweight-charts";
import {
  type Candle,
  type ChartRange,
  type CandleResponse,
  type DailyQuote,
} from "@/lib/market-data";

export function CandlestickChart({
  data,
  quote = null,
  range,
  interval,
  theme,
  locale,
}: {
  data: Candle[];
  quote?: DailyQuote | null;
  range: ChartRange;
  interval: CandleResponse["interval"];
  theme: "dark" | "light";
  locale: string;
}) {
  const t = useTranslations();
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const quoteLineRef = useRef<IPriceLine | null>(null);
  const quoteTitle = t("chart.dailySnapshot");

  const buildChartOptions = (
    currentInterval: CandleResponse["interval"],
    currentTheme: "dark" | "light",
    currentLocale: string,
  ) => ({
    layout: {
      background: { type: ColorType.Solid, color: "transparent" },
      textColor: currentTheme === "light" ? "#59687c" : "#8c99ae",
      fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
      fontSize: 10,
    },
    grid: {
      vertLines: { color: currentTheme === "light" ? "#e8edf3" : "rgba(121, 139, 165, 0.07)" },
      horzLines: { color: currentTheme === "light" ? "#e1e7ef" : "rgba(121, 139, 165, 0.1)" },
    },
    rightPriceScale: { borderColor: "rgba(121, 139, 165, 0.16)" },
    timeScale: {
      borderColor: "rgba(121, 139, 165, 0.16)",
      timeVisible: currentInterval !== "1d",
      secondsVisible: false,
      rightOffset: 2,
      tickMarkFormatter: (time: Time, type: TickMarkType) => {
        if (typeof time !== "number") return null;
        return new Intl.DateTimeFormat(currentLocale, {
          timeZone: "America/New_York",
          ...(type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds
            ? { hour: "2-digit", minute: "2-digit", hour12: false }
            : { month: "short", day: "numeric" }),
        }).format(new Date(time * 1000));
      },
    },
    localization: {
      locale: currentLocale,
      timeFormatter:
        currentInterval !== "1d"
          ? (time: Time) =>
              typeof time === "number"
                ? new Intl.DateTimeFormat(currentLocale, {
                    timeZone: "America/New_York",
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  }).format(new Date(time * 1000)) + " ET"
                : String(time)
          : undefined,
    },
    crosshair: {
      vertLine: { color: "rgba(128, 145, 170, 0.45)", labelBackgroundColor: "#243044" },
      horzLine: { color: "rgba(128, 145, 170, 0.45)", labelBackgroundColor: "#243044" },
    },
    handleScroll: {
      mouseWheel: true,
      pressedMouseMove: true,
      horzTouchDrag: true,
      vertTouchDrag: false,
    },
    handleScale: {
      axisPressedMouseMove: true,
      axisDoubleClickReset: true,
      mouseWheel: true,
      pinch: true,
    },
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      autoSize: true,
      ...buildChartOptions(interval, theme, locale),
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#26a69a",
      downColor: "#ef6976",
      borderVisible: false,
      wickUpColor: "#26a69a",
      wickDownColor: "#ef6976",
      // A range's last bar is historical OHLC, not the canonical daily quote.
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chartRef.current = chart;
    seriesRef.current = series;
    quoteLineRef.current = null;

    let resizeFrame = 0;
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => chart.timeScale().fitContent());
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      cancelAnimationFrame(resizeFrame);
      chartRef.current = null;
      seriesRef.current = null;
      quoteLineRef.current = null;
      chart.remove();
    };
    // Create chart canvas once per mount; option and data updates apply in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    chartRef.current?.applyOptions(buildChartOptions(interval, theme, locale));
  }, [interval, theme, locale]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    series.setData(
      data.map((candle) => ({
        time: candle.time as Time,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      })) as CandlestickData<Time>[],
    );
    chart.timeScale().fitContent();
    // Opt-in local measurement includes navigation, hydration, data, and chart paint.
    // No telemetry is sent, and normal production builds omit this debug branch.
    let paintFrame = 0;
    if (process.env.NEXT_PUBLIC_PERFORMANCE_DEBUG === "true") {
      paintFrame = requestAnimationFrame(() => {
        paintFrame = requestAnimationFrame(() => {
          if (!performance.getEntriesByName("folioview:first-chart").length) {
            performance.mark("folioview:first-chart");
            console.info(
              `[Foliocrew performance] first chart painted at ${Math.round(performance.now())} ms from navigation`,
            );
          }
        });
      });
    }
    return () => cancelAnimationFrame(paintFrame);
  }, [data, interval]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    if (quoteLineRef.current) {
      series.removePriceLine(quoteLineRef.current);
      quoteLineRef.current = null;
    }
    const price = quote?.latestClose;
    if (price == null || !Number.isFinite(price) || price <= 0) return;
    quoteLineRef.current = series.createPriceLine({
      price,
      title: quoteTitle,
      color: theme === "light" ? "#4479c6" : "#82aaf0",
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
    });
    // Recreate the reference after chart recreation, but never change the OHLC
    // series to make different historical intervals look like the same snapshot.
  }, [data, interval, theme, locale, quote?.latestClose, quoteTitle]);

  return (
    <div
      className="chart-container"
      ref={containerRef}
      role="img"
      aria-label={t("chart.description", {
        range: t(`ranges.${range}`),
        count: data.length,
        close: data.at(-1)?.close.toFixed(2) ?? t("chart.unavailable"),
      })}
    />
  );
}
