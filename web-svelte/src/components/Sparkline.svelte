<script lang="ts">
  // Port of React viz.tsx Sparkline.
  type Props = {
    data: number[];
    color?: string;
    width?: number;
    height?: number;
    fill?: boolean;
  };
  let { data, color = "var(--energy)", width = 116, height = 32, fill = true }: Props = $props();

  const id = Math.random().toString(36).slice(2, 10);
  const max = $derived(Math.max(...(data ?? []), 0.0001));
  const min = $derived(Math.min(...(data ?? []), 0));
  const span = $derived(max - min || 1);
  const pts = $derived(
    (data ?? []).map((v, i) => {
      const x = (i / ((data.length - 1) || 1)) * width;
      const y = height - 2 - ((v - min) / span) * (height - 4);
      return [x, y] as const;
    })
  );
  const line = $derived(pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "));
  const area = $derived(`${line} L${width},${height} L0,${height} Z`);
</script>

{#if !data?.length}
  <div style={`width:${width}px;height:${height}px`}></div>
{:else}
  <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} class="overflow-visible" aria-hidden>
    <defs>
      <linearGradient id={`sp-${id}`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={color} stop-opacity="0.35" />
        <stop offset="100%" stop-color={color} stop-opacity="0" />
      </linearGradient>
    </defs>
    {#if fill}
      <path d={area} fill={`url(#sp-${id})`} />
    {/if}
    <path d={line} fill="none" stroke={color} stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" />
    {#if pts.length > 0}
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.4" fill={color} />
    {/if}
  </svg>
{/if}
