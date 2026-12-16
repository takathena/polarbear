<script lang="ts">
  // Port of React charts.tsx SourceDonut (Plotly builders, same props/visuals).
  import PlotlyChart from "./PlotlyChart.svelte";
  import { mono } from "../lib/pb";
  import { dark } from "../lib/theme";

  type Props = {
    pvDirect: number;
    batteryNet: number;
    gridImport: number;
    total: number;
  };
  let { pvDirect, batteryNet, gridImport, total }: Props = $props();

  const theme = $derived($dark ? "dark" : "light");
  const c = $derived(mono(theme));
  const traces = $derived([
    {
      type: "pie",
      labels: ["PV", "Baterai", "PLN"],
      values: [Math.max(0, pvDirect), Math.max(0, batteryNet), Math.max(0, gridImport)],
      hole: 0.64,
      marker: { colors: [c.series[0], c.series[1], c.series[3]], line: { color: c.tooltipBg, width: 2 } },
      textinfo: "none", hoverinfo: "label+value+percent",
      hovertemplate: "%{label}<br>%{value:.1f} kWh (%{percent})<extra></extra>",
    },
  ]);
  const layout = $derived({
    margin: { l: 6, r: 6, t: 6, b: 6 }, showlegend: true,
    legend: { orientation: "h", yanchor: "top", y: -0.05, xanchor: "center", x: 0.5, font: { size: 11, color: c.muted } },
    annotations: [
      {
        text: `<span style="font-size:20px;font-weight:700;color:${c.fg}">${total.toFixed(0)}</span><br><span style="font-size:10px;color:${c.muted}">kWh</span>`,
        x: 0.5, y: 0.5, xref: "paper", yref: "paper", showarrow: false,
        xanchor: "center", yanchor: "middle", align: "center",
      },
    ],
  });
</script>

<PlotlyChart data={traces} layout={layout} style="height:260px" />
