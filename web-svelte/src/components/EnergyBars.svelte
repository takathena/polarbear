<script lang="ts">
  // Port of React charts.tsx EnergyBars (Plotly builders, same props/visuals).
  import PlotlyChart from "./PlotlyChart.svelte";
  import { mono } from "../lib/pb";
  import { dark } from "../lib/theme";

  type Props = {
    days: { day: string; pvKwh: number; loadKwh: number; hematKwh: number }[];
    lang: "id" | "en";
  };
  let { days, lang }: Props = $props();

  const theme = $derived($dark ? "dark" : "light");
  const c = $derived(mono(theme));
  const traces = $derived.by(() => {
    const names = lang === "id"
      ? { pv: "PV", load: "Beban", hemat: "Hemat" }
      : { pv: "PV", load: "Load", hemat: "Saved" };
    const x = days.map((d) => d.day);
    const DAY_MS = 86400000;
    return [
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
  });
  const layout = $derived({
    barmode: "group",
    xaxis: { type: "date", tickformat: "%d %b", nticks: 8, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
    yaxis: { title: { text: "kWh", font: { size: 10.5, color: c.muted } }, gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
    hovermode: "x unified",
    margin: { l: 46, r: 16, t: 10, b: 30 },
  });
</script>

<PlotlyChart data={traces} layout={layout} style="height:280px" />
