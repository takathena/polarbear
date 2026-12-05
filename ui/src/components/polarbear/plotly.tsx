"use client";
// Plotly wrapper: monochrome light/dark, no modebar, double-click reset, re-renders on theme change.
import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { mono } from "@/lib/pb";

type PlotlyModule = typeof import("plotly.js-dist-min");
type Trace = Record<string, unknown>;
type Layout = Record<string, unknown>;

let plotlyPromise: Promise<PlotlyModule> | null = null;
function loadPlotly(): Promise<PlotlyModule> {
  if (!plotlyPromise) plotlyPromise = import("plotly.js-dist-min");
  return plotlyPromise;
}

const FONT_STACK = "var(--font-geist-sans), ui-sans-serif, system-ui, -apple-system, sans-serif";

export function usePlotlyTheme() {
  const { resolvedTheme } = useTheme();
  return resolvedTheme === "dark" ? "dark" : "light";
}

export function baseLayout(theme: "light" | "dark"): Layout {
  const c = mono(theme);
  return {
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: FONT_STACK, color: c.muted, size: 11.5 },
    margin: { l: 52, r: 16, t: 12, b: 34 },
    xaxis: {
      gridcolor: c.grid, zerolinecolor: c.zeroline, linecolor: c.grid,
      tickfont: { color: c.muted, size: 10.5 }, showline: false, automargin: true,
    },
    yaxis: {
      gridcolor: c.grid, zerolinecolor: c.zeroline, linecolor: c.grid,
      tickfont: { color: c.muted, size: 10.5 }, showline: false, automargin: true,
    },
    hoverlabel: {
      bgcolor: c.tooltipBg, bordercolor: c.grid, font: { family: FONT_STACK, color: c.font, size: 11.5 },
      align: "left",
    },
    legend: {
      orientation: "h", yanchor: "bottom", y: 1.02, xanchor: "left", x: 0,
      font: { size: 11, color: c.muted }, bgcolor: "rgba(0,0,0,0)",
    },
    showlegend: true,
    colorway: c.series,
  };
}

export const PLOT_CONFIG = {
  responsive: true,
  displayModeBar: false, // clean look; zoom via drag, reset via double-click
  doubleClick: "reset",
  displaylogo: false,
};

export default function Plot({
  data,
  layout,
  height = 300,
  className,
}: {
  data: Trace[];
  layout?: Layout;
  height?: number | string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [Plotly, setPlotly] = useState<PlotlyModule | null>(null);
  const theme = usePlotlyTheme();

  useEffect(() => {
    let alive = true;
    loadPlotly().then((P) => {
      if (alive) setPlotly(P);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!Plotly || !ref.current) return;
    const merged = { ...baseLayout(theme), ...layout, autosize: true };
    Plotly.react(ref.current, data, merged, PLOT_CONFIG);
    const el = ref.current;
    const onResize = () => Plotly.Plots.resize(el);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (el) Plotly.purge(el);
    };
  }, [Plotly, data, layout, theme]);

  return <div ref={ref} className={className} style={{ width: "100%", height }} />;
}
