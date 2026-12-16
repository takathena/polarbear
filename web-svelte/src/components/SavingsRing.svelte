<script lang="ts">
  // Port of React viz.tsx SavingsRing.
  type Props = {
    value: number;
    max: number;
    label?: string;
  };
  let { value, max, label = "kWh" }: Props = $props();

  const id = Math.random().toString(36).slice(2, 10);
  const size = 148;
  const stroke = 11;
  const r = (size - stroke) / 2 - 2;
  const c = 2 * Math.PI * r;
  const pct = $derived(Math.max(0, Math.min(1, max ? value / max : 0)));

  const fmtNum = (v: number, digits = 0) =>
    new Intl.NumberFormat("id-ID", { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
</script>

<div class="relative grid place-items-center" style={`width:${size}px;height:${size}px`}>
  <svg width={size} height={size} class="-rotate-90" aria-hidden>
    <defs>
      <linearGradient id={`sv-${id}`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="var(--solar)" />
        <stop offset="100%" stop-color="var(--energy)" />
      </linearGradient>
    </defs>
    <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" stroke-width={stroke} opacity={0.55} />
    <circle
      cx={size / 2}
      cy={size / 2}
      r={r}
      fill="none"
      stroke={`url(#sv-${id})`}
      stroke-width={stroke}
      stroke-dasharray={c}
      stroke-dashoffset={c * (1 - pct)}
      stroke-linecap="round"
      style="transition: stroke-dashoffset 1s cubic-bezier(.22,1,.36,1)"
    />
  </svg>
  <div class="absolute inset-0 grid place-items-center text-center">
    <div>
      <div class="stat-num text-2xl font-bold leading-none">{fmtNum(value, 1)}</div>
      <div class="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
    </div>
  </div>
</div>
