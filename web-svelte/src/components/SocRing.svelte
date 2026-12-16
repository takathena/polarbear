<script lang="ts">
  // Port of React viz.tsx SocRing.
  type Props = {
    soc: number;
    size?: number;
    stroke?: number;
    label?: string;
    color?: string;
  };
  let { soc, size = 132, stroke = 9, label = "SOC", color = undefined }: Props = $props();

  const id = Math.random().toString(36).slice(2, 10);
  const r = $derived((size - stroke) / 2 - 2);
  const c = $derived(2 * Math.PI * r);
  const pct = $derived(Math.max(0, Math.min(100, soc)) / 100);
  const tone = $derived(
    color ?? (soc <= 20 ? "var(--destructive)" : soc <= 45 ? "var(--solar)" : "var(--energy)")
  );
</script>

<div class="relative grid place-items-center" style={`width:${size}px;height:${size}px`}>
  <svg width={size} height={size} class="-rotate-90" aria-hidden>
    <defs>
      <linearGradient id={`soc-${id}`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color={tone} stop-opacity="0.85" />
        <stop offset="100%" stop-color={tone} />
      </linearGradient>
    </defs>
    <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" stroke-width={stroke} opacity={0.6} />
    <circle
      cx={size / 2}
      cy={size / 2}
      r={r}
      fill="none"
      stroke={`url(#soc-${id})`}
      stroke-width={stroke}
      stroke-dasharray={c}
      stroke-dashoffset={c * (1 - pct)}
      stroke-linecap="round"
      style="transition: stroke-dashoffset 900ms cubic-bezier(.22,1,.36,1); filter: drop-shadow(0 0 6px color-mix(in oklab, currentColor 45%, transparent))"
      class="text-[color:var(--energy)]"
    />
  </svg>
  <div class="absolute inset-0 grid place-items-center text-center">
    <div>
      <div class="stat-num font-bold leading-none" style={`font-size:${size * 0.26}px`}>
        {Math.round(soc)}<span class="text-[0.45em] font-semibold text-muted-foreground">%</span>
      </div>
      <div class="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
    </div>
  </div>
</div>
