<script lang="ts">
  // Port of React charts.tsx PowerChart (Plotly builders, same props/visuals).
  import PlotlyChart from "./PlotlyChart.svelte";
  import { mono } from "../lib/pb";
  import { dark } from "../lib/theme";

  type Props = {
    series: { ts: string; pvW: number; loadW: number; battW: number; soc: number }[];
    mode: "24h" | "7d";
    lang: "id" | "en";
  };
  let { series, mode, lang }: Props = $props();

  const WIB_MS = 7 * 3600_000;
  const wib = (iso: string) => new Date(new Date(iso).getTime() + WIB_MS).toISOString();

  const theme = $derived($dark ? "dark" : "light");
  const c = $derived(mono(theme));
  const names = $derived(
    lang === "id"
      ? { pv: "PV", load: "Beban", batt: "Baterai", soc: "SOC" }
      : { pv: "PV", load: "Load", batt: "Battery", soc: "SoC" }
  );
  const traces = $derived.by(() => {
    const x = series.map((p) => wib(p.ts));
    return [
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
        x, y: series.map((p) => p.battW), name: names.batt, type: "scatter", mode: "lines",
        line: { color: c.series[2], width: 1.6, dash: "dash" },
        hovertemplate: "%{y:.0f} W<extra>" + names.batt + "</extra>",
      },
      {
        x, y: series.map((p) => p.soc), name: names.soc, type: "scatter", mode: "lines",
        line: { color: c.series[3], width: 1.6, dash: "dot" }, yaxis: "y2",
        hovertemplate: "%{y:.0f}%<extra>" + names.soc + "</extra>",
      },
    ];
  });
  const layout = $derived.by(() => {
    const spanMs = mode === "24h" ? 24 * 3600_000 : 7 * 24 * 3600_000;
    const nowMs = Date.now();
    const xrange = [wib(new Date(nowMs - spanMs).toISOString()), wib(new Date(nowMs).toISOString())];
    return {
      xaxis: { type: "date", range: xrange, tickformat: mode === "24h" ? "%H:%M" : "%d %b", nticks: mode === "24h" ? 8 : 7, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
      yaxis: { title: { text: "W", font: { size: 10.5, color: c.muted } }, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 }, zerolinecolor: c.zeroline, rangemode: "tozero" },
      yaxis2: {
        overlaying: "y", side: "right", range: [0, 100], showgrid: false,
        tickfont: { color: c.muted, size: 10 }, ticksuffix: "%", tickvals: [0, 25, 50, 75, 100],
      },
      hovermode: "x unified",
      margin: { l: 46, r: 40, t: 10, b: 30 },
    };
  });
</script>

<PlotlyChart data={traces} layout={layout} style="height:300px" />
