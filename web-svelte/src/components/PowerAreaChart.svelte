<script module lang="ts">
  export type PowerPoint = { ts: string; pv: number; load: number; battery?: number; soc?: number };
</script>

<script lang="ts">
  // Port of React viz.tsx PowerAreaChart (recharts → PlotlyChart, same props/visuals:
  // PV+load filled areas, dashed battery line, dotted SOC on right axis).
  import PlotlyChart from "./PlotlyChart.svelte";
  import { mono } from "../lib/pb";
  import { dark } from "../lib/theme";

  type Props = {
    series: PowerPoint[];
    mode: "24h" | "7d";
    unit?: string;
    showSoc?: boolean;
  };
  let { series, mode, unit = "W", showSoc = true }: Props = $props();

  const WIB_MS = 7 * 3600_000;
  const wib = (iso: string) => new Date(new Date(iso).getTime() + WIB_MS).toISOString();
  function alpha(hex: string, a: number) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  const theme = $derived($dark ? "dark" : "light");
  const c = $derived(mono(theme));
  // hue mapping sama seperti recharts: PV solar(amber), load battery(teal), baterai grid(violet), SoC energy(slate)
  const x = $derived(series.map((p) => wib(p.ts)));
  const traces = $derived.by(() => {
    const t: any[] = [
      {
        x, y: series.map((p) => p.load), name: "Beban", type: "scatter", mode: "lines",
        line: { color: c.series[2], width: 2.2, shape: "spline" }, fill: "tozeroy", fillcolor: alpha(c.series[2], 0.14),
        hovertemplate: `%{y:.0f} ${unit}<extra>Beban</extra>`,
      },
      {
        x, y: series.map((p) => p.pv), name: "PV", type: "scatter", mode: "lines",
        line: { color: c.series[0], width: 2.6, shape: "spline" }, fill: "tozeroy", fillcolor: alpha(c.series[0], 0.2),
        hovertemplate: `%{y:.0f} ${unit}<extra>PV</extra>`,
      },
    ];
    if (series.some((p) => p.battery != null)) {
      t.push({
        x, y: series.map((p) => p.battery ?? null), name: "Baterai", type: "scatter", mode: "lines",
        line: { color: c.series[3], width: 1.7, dash: "dash", shape: "spline" }, connectgaps: true,
        hovertemplate: `%{y:.0f} ${unit}<extra>Baterai</extra>`,
      });
    }
    if (showSoc && series.some((p) => (p.soc ?? 0) > 0)) {
      t.push({
        x, y: series.map((p) => p.soc ?? null), name: "SoC", type: "scatter", mode: "lines", yaxis: "y2",
        line: { color: c.series[1], width: 1.5, dash: "dot", shape: "spline" }, connectgaps: true,
        hovertemplate: "%{y:.0f}%<extra>SoC</extra>",
      });
    }
    return t;
  });
  const layout = $derived({
    xaxis: { type: "date", tickformat: mode === "24h" ? "%H:%M" : "%d/%m", nticks: mode === "24h" ? 8 : 7, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
    yaxis: { title: { text: unit, font: { size: 10.5, color: c.muted } }, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 }, zerolinecolor: c.zeroline, rangemode: "tozero" },
    ...(showSoc
      ? { yaxis2: { overlaying: "y", side: "right", range: [0, 100], showgrid: false, tickfont: { color: c.muted, size: 10 }, ticksuffix: "%", tickvals: [0, 25, 50, 75, 100] } }
      : {}),
    hovermode: "x unified",
    margin: { l: 46, r: showSoc ? 40 : 16, t: 10, b: 30 },
  });
</script>

<PlotlyChart data={traces} layout={layout} style="height:296px" />
