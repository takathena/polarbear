<script module lang="ts">
  // Port of React dashboard.tsx WX_ICON (also exported for reports.tsx parity).
  import { Sun, CloudSun, Cloud, CloudRain, CloudOff } from "lucide-svelte";
  export const WX_ICON = { clear: Sun, partly: CloudSun, cloudy: Cloud, rain: CloudRain, nodata: CloudOff } as const;
</script>

<script lang="ts">
  type Props = {
    cond: string;
    size?: number;
  };
  let { cond, size = 4 }: Props = $props();

  const I = $derived(WX_ICON[cond as keyof typeof WX_ICON] ?? CloudSun);
</script>

<I aria-hidden style={`width:${size * 4}px;height:${size * 4}px`} />
