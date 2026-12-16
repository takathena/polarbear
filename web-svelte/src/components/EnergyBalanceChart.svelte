<script module lang="ts">
  export type EnergyDay = {
    day: string; pvKwh: number; loadKwh: number; hematKwh: number;
    battChargeKwh?: number; battDischargeKwh?: number; gridImportKwh?: number;
  };
</script>

<script lang="ts">
  // Port of React viz.tsx EnergyBalanceChart (recharts → PlotlyChart, same props/visuals:
  // stacked PV-direct/battery/grid bars + load line).
  import PlotlyChart from "./PlotlyChart.svelte";
  import { mono } from "../lib/pb";
  import { dark } from "../lib/theme";

  type Props = {
    days: EnergyDay[];
    height?: number;
  };
  let { days, height = 264 }: Props = $props();

  const theme = $derived($dark ? "dark" : "light");
  const c = $derived(mono(theme));
  const labels = $derived(days.map((d) => `${d.day.slice(8)}/${d.day.slice(5, 7)}`));
  const traces = $derived([
    {
      x: labels, y: days.map((d) => Math.max(0, d.pvKwh - (d.battChargeKwh ?? 0))), name: "PV langsung", type: "bar",
      marker: { color: c.series[0] }, hovertemplate: "%{y:.1f} kWh<extra>PV langsung</extra>",
    },
    {
      x: labels, y: days.map((d) => Math.max(0, d.battDischargeKwh ?? 0)), name: "Baterai", type: "bar",
      marker: { color: c.series[3] }, hovertemplate: "%{y:.1f} kWh<extra>Baterai</extra>",
    },
    {
      x: labels, y: days.map((d) => Math.max(0, d.gridImportKwh ?? 0)), name: "PLN", type: "bar",
      marker: { color: c.series[2] }, hovertemplate: "%{y:.1f} kWh<extra>PLN</extra>",
    },
    {
      x: labels, y: days.map((d) => d.loadKwh), name: "Beban", type: "scatter", mode: "lines+markers",
      line: { color: c.series[1], width: 2.2, shape: "spline" }, marker: { size: 4, color: c.series[1] },
      hovertemplate: "%{y:.1f} kWh<extra>Beban</extra>",
    },
  ]);
  const layout = $derived({
    barmode: "stack",
    xaxis: { type: "category", gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 } },
    yaxis: { gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 }, zerolinecolor: c.zeroline, rangemode: "tozero" },
    hovermode: "x unified",
    margin: { l: 46, r: 10, t: 8, b: 30 },
  });
</script>

<PlotlyChart data={traces} layout={layout} style={`height:${height}px`} />
