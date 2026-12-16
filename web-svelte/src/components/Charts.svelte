<script lang="ts">
  // charts.tsx parity entry (Svelte = one component per file): this file is the
  // PowerChart alias with PowerChart's exact props. For the other charts.tsx
  // exports import EnergyBars.svelte / SourceDonut.svelte directly.
  import PowerChart from "./PowerChart.svelte";

  type Props = {
    series: { ts: string; pvW: number; loadW: number; battW: number; soc: number }[];
    mode: "24h" | "7d";
    lang: "id" | "en";
  };
  let { series, mode, lang }: Props = $props();
</script>

<PowerChart {series} {mode} {lang} />
