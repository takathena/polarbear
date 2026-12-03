"use client";
// PolarBear charts — monochrome Plotly builders
import Plot from "./plotly";
import { mono } from "@/lib/pb";

function axisLabel(c: ReturnType<typeof mono>) {
  return c.muted;
}

// Plotly merender string ISO berakhiran "Z" apa adanya (UTC), tidak dikonversi ke
// zona waktu browser. Agar grafik selalu menampilkan WIB (sama dengan kartu & angka
// harian yang memakai Asia/Jakarta), timestamp digeser +7 jam lalu ditulis ulang
// sebagai "fake UTC" sehingga label jam yang muncul = jam WIB.
const WIB_MS = 7 * 3600_000;
function wib(iso: string): string {
  return new Date(new Date(iso).getTime() + WIB_MS).toISOString();
}

// ---------- 24h / 7d power curves ----------
export function PowerChart({
  series,
  mode,
  lang,
}: {
  series: { ts: string; pvW: number; loadW: number; battW: number; soc: number }[];
  mode: "24h" | "7d";
  lang: "id" | "en";
}) {
  const theme = usePlotThemeSafe();
  const c = mono(theme);
  const names =
    lang === "id"
      ? { pv: "PV", load: "Beban", batt: "Baterai", soc: "SOC" }
      : { pv: "PV", load: "Load", batt: "Battery", soc: "SoC" };

  const x = series.map((p) => wib(p.ts));
  const battNet = series.map((p) => p.battW); // + discharge, - charge
  const traces = [
    {
      x, y: series.map((p) => p.pvW), name: names.pv, type: "scatter", mode: "lines",
      line: { color: c.series[0], width: 2, shape: "spline" }, fill: "tozeroy", fillcolor: c.fill,
      hovertemplate: "%{y:.0f} W<extra>" + names.pv + "</extra>",
    },
    {
      x, y: series.map((p) => p.loadW), name: names.load, type: "scatter", mode: "lines",
      line: { color: c.series[1], width: 2, shape: "spline" },
      hovertemplate: "%{y:.0f} W<extra>" + names.load + "</extra>",
    },
    {
      x, y: battNet, name: names.batt, type: "scatter", mode: "lines",
      line: { color: c.series[2], width: 1.6, dash: "dash" },
      hovertemplate: "%{y:.0f} W<extra>" + names.batt + "</extra>",
    },
    {
      x, y: series.map((p) => p.soc), name: names.soc, type: "scatter", mode: "lines",
      line: { color: c.series[3], width: 1.6, dash: "dot" }, yaxis: "y2",
      hovertemplate: "%{y:.0f}%<extra>" + names.soc + "</extra>",
    },
  ];
  const spanMs = mode === "24h" ? 24 * 3600_000 : 7 * 24 * 3600_000;
  const nowMs = Date.now();
  const xrange = [wib(new Date(nowMs - spanMs).toISOString()), wib(new Date(nowMs).toISOString())];
  const layout = {
    xaxis: { type: "date", range: xrange, tickformat: mode === "24h" ? "%H:%M" : "%d %b", nticks: mode === "24h" ? 8 : 7, gridcolor: c.grid, tickfont: { color: axisLabel(c), size: 10.5 } },
    yaxis: { title: { text: "W", font: { size: 10.5, color: c.muted } }, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 }, zerolinecolor: c.zeroline, rangemode: "tozero" },
    yaxis2: {
      overlaying: "y", side: "right", range: [0, 100], showgrid: false,
      tickfont: { color: c.muted, size: 10 }, ticksuffix: "%", tickvals: [0, 25, 50, 75, 100],
    },
    hovermode: "x unified",
    margin: { l: 46, r: 40, t: 10, b: 30 },
  };
  return <Plot data={traces} layout={layout} height={300} />;
}

// ---------- daily energy bars (7d / 30d) ----------
export function EnergyBars({
  days,
  lang,
}: {
  days: { day: string; pvKwh: number; loadKwh: number; hematKwh: number }[];
  lang: "id" | "en";
}) {
  const theme = usePlotThemeSafe();
  const c = mono(theme);
  const names = lang === "id"
    ? { pv: "PV", load: "Beban", hemat: "Hemat" }
    : { pv: "PV", load: "Load", hemat: "Saved" };
  const x = days.map((d) => d.day);
  const DAY_MS = 86400000;
  const traces = [
    {
      x, y: days.map((d) => d.pvKwh), name: names.pv, type: "bar",
      marker: { color: c.series[0] }, width: DAY_MS * 0.6,
      hovertemplate: "%{y:.1f} kWh<extra>" + names.pv + "</extra>",
    },
    {
      x, y: days.map((d) => d.loadKwh), name: names.load, type: "bar",
      marker: { color: c.series[2] }, width: DAY_MS * 0.6,
      hovertemplate: "%{y:.1f} kWh<extra>" + names.load + "</extra>",
    },
    {
      x, y: days.map((d) => d.hematKwh), name: names.hemat, type: "scatter", mode: "lines+markers",
      line: { color: c.series[1], width: 2, shape: "spline" }, marker: { size: 5, color: c.series[1] },
      hovertemplate: "%{y:.1f} kWh<extra>" + names.hemat + "</extra>",
    },
  ];
  const layout = {
    barmode: "group",
    xaxis: { type: "date", tickformat: "%d %b", nticks: 8, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
    yaxis: { title: { text: "kWh", font: { size: 10.5, color: c.muted } }, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
    hovermode: "x unified",
    margin: { l: 46, r: 16, t: 10, b: 30 },
  };
  return <Plot data={traces} layout={layout} height={280} />;
}

// ---------- supply mix donut ----------
export function SourceDonut({
  pvDirect, batteryNet, gridImport, total,
}: {
  pvDirect: number; batteryNet: number; gridImport: number; total: number;
}) {
  const theme = usePlotThemeSafe();
  const c = mono(theme);
  const traces = [
    {
      type: "pie",
      labels: ["PV", "Baterai", "PLN"],
      values: [Math.max(0, pvDirect), Math.max(0, batteryNet), Math.max(0, gridImport)],
      hole: 0.64,
      marker: { colors: [c.series[0], c.series[1], c.series[3]], line: { color: c.tooltipBg, width: 2 } },
      textinfo: "none", hoverinfo: "label+value+percent",
      hovertemplate: "%{label}<br>%{value:.1f} kWh (%{percent})<extra></extra>",
    },
  ];
  const layout = {
    margin: { l: 6, r: 6, t: 6, b: 6 }, showlegend: true,
    legend: { orientation: "h", yanchor: "top", y: -0.05, xanchor: "center", x: 0.5, font: { size: 11, color: c.muted } },
    annotations: [
      {
        text: `<span style="font-size:20px;font-weight:700;color:${c.fg}">${total.toFixed(0)}</span><br><span style="font-size:10px;color:${c.muted}">kWh</span>`,
        x: 0.5, y: 0.5, xref: "paper", yref: "paper", showarrow: false,
        xanchor: "center", yanchor: "middle", align: "center",
      },
    ],
  };
  return <Plot data={traces} layout={layout} height={260} />;
}

// ---------- theme hook (shared) ----------
import { usePlotlyTheme } from "./plotly";
function usePlotThemeSafe(): "light" | "dark" {
  return usePlotlyTheme();
}
