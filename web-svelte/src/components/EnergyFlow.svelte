<script lang="ts">
  // Port of React viz.tsx EnergyFlow (animated SVG, flow images in public/flow/).
  type Props = {
    online: boolean;
    pvW: number;
    loadW: number;
    battW: number;
    soc: number;
    gridW: number;
    lastSeenAt?: string | null;
  };
  let { online, pvW, loadW, battW, soc, gridW, lastSeenAt = undefined }: Props = $props();

  const WIB_MS = 7 * 3600_000;
  function wibDate(iso: string) {
    return new Date(new Date(iso).getTime() + WIB_MS);
  }
  function fmtClockWib(iso: string) {
    const d = wibDate(iso);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }
  function fmtDayWib(iso: string) {
    const d = wibDate(iso);
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
  }
  function lastDataLabel(iso: string | null | undefined) {
    if (!iso) return "belum ada data";
    const d = wibDate(iso);
    const now = wibDate(new Date().toISOString());
    const sameDay = d.getUTCFullYear() === now.getUTCFullYear() && d.getUTCMonth() === now.getUTCMonth() && d.getUTCDate() === now.getUTCDate();
    return `data terakhir ${sameDay ? "" : `${fmtDayWib(iso)} `}${fmtClockWib(iso)}`;
  }
  function fmtNum(v: number, digits = 0) {
    return new Intl.NumberFormat("id-ID", { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
  }

  const charging = $derived(battW < -1);
  const discharging = $derived(battW > 1);
  const battFlow = $derived(Math.abs(battW));
  const pvActive = $derived(online && pvW > 5);
  const loadActive = $derived(online && loadW > 5);
  const gridActive = $derived(online && gridW > 5);
  const battActive = $derived(online && battFlow > 5);
  const W = (v: number) => `${fmtNum(v, 0)} W`;
  // ponytail: kurva seperti kabel lain; durasi komet disetarakan kecepatan jalur beban agar partikel tidak terlihat lambat/berhimpit di jalur pendek.
  const gwPath = "M 363 170 C 363 208, 318 238, 341 276";

  function flowStyle(active: boolean, color: string, reverse = false) {
    return `stroke:${active ? color : "color-mix(in oklab, var(--foreground) 14%, transparent)"};opacity:${active ? 1 : 0.75}${reverse ? ";animation-direction:reverse" : ""}`;
  }

  const FLOW_PALETTE = ["#ffffff", "#22c55e", "#14b8a6", "#2dd4bf", "#4ade80", "#34d399", "#5eead4", "#86efac"];
  const COMET_R = [5, 3.2, 2.8, 2.3, 1.9, 1.5, 1.2, 0.9];
</script>

{#snippet comet(path: string, dur: number)}
  {#each COMET_R as r, i (i)}
    {@const peak = 1 - i * 0.09}
    <circle r={r} fill={FLOW_PALETTE[i % FLOW_PALETTE.length]} filter="url(#flowGlow)">
      <animateMotion dur={`${dur}s`} begin={`${(i * dur * 0.045).toFixed(3)}s`} repeatCount="indefinite" rotate="auto" path={path} />
      <animate attributeName="opacity" values={`${peak};${(peak * 0.35).toFixed(2)};${peak}`} dur="0.8s" begin={`${(i * 0.13).toFixed(2)}s`} repeatCount="indefinite" />
    </circle>
  {/each}
{/snippet}

<div class="relative w-full">
  <svg viewBox="0 0 720 340" class="w-full h-auto" role="img" aria-label="Diagram aliran energi">
    <defs>
      <!-- ponytail: userSpaceOnUse agar glow kabel vertikal gateway tidak kepotong (bbox lebar 0). Upgrade: perkecil region per elemen bila perf bermasalah. -->
      <filter id="flowGlow" x="-80" y="-80" width="880" height="500" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="4" result="b" />
        <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
    </defs>

    <!-- jalur -->
    <!-- glow underlay: hanya jalur aktif -->
    {#if pvActive}<path d="M 104 82 C 218 108, 272 128, 363 170" fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linecap="round" />{/if}
    {#if loadActive}<path d="M 363 170 C 452 210, 496 226, 600 262" fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linecap="round" />{/if}
    {#if battActive}<path d="M 363 170 C 452 120, 496 106, 600 87" fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linecap="round" />{/if}
    {#if gridActive}<path d="M 104 259 C 216 246, 272 222, 363 170" fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linecap="round" />{/if}
    {#if online}<path d={gwPath} fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linecap="round" />{/if}
    <!-- PV -> inverter -->
    <path id="p-sun" d="M 104 82 C 218 108, 272 128, 363 170" fill="none" stroke-width={pvActive ? 3.5 : 2.2} class="flow-dash" style={flowStyle(pvActive, "#22c55e")} />
    <!-- inverter -> rumah -->
    <path id="p-house" d="M 363 170 C 452 210, 496 226, 600 262" fill="none" stroke-width={loadActive ? 3.5 : 2.2} class="flow-dash" style={flowStyle(loadActive, "#22c55e")} />
    <!-- inverter <-> baterai: dash mundur saat baterai menyuplai -->
    <path id="p-batt" d="M 363 170 C 452 120, 496 106, 600 87" fill="none" stroke-width={battActive ? 3.5 : 2.2} class="flow-dash" style={flowStyle(battActive, "#22c55e", battActive && !charging)} />
    <!-- grid -> inverter -->
    <path id="p-grid" d="M 104 259 C 216 246, 272 222, 363 170" fill="none" stroke-width={gridActive ? 3.5 : 2.2} class="flow-dash" style={flowStyle(gridActive, "#22c55e")} />
    <!-- inverter -> gateway: kabel selalu digambar seperti jalur lain (abu-abu saat nonaktif), animasi hijau hanya saat online -->
    <path id="p-gw" d={gwPath} fill="none" stroke-width={online ? 3.5 : 2.2} class="flow-dash" style={flowStyle(online, "#22c55e")} />

    <!-- dash putih di atas tabung teal, selaras animasi dash hijau -->
    {#if pvActive}<path d="M 104 82 C 218 108, 272 128, 363 170" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}
    {#if loadActive}<path d="M 363 170 C 452 210, 496 226, 600 262" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}
    {#if battActive}<path d="M 363 170 C 452 120, 496 106, 600 87" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" style={`stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite${!charging ? ";animation-direction:reverse" : ""}`} />{/if}
    {#if gridActive}<path d="M 104 259 C 216 246, 272 222, 363 170" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}
    {#if online}<path d={gwPath} fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}

    <!-- partikel komet mengalir -->
    {#if pvActive}{@render comet("M 104 82 C 218 108, 272 128, 363 170", Math.max(1.6, 4.4 - Math.min(2.4, pvW / 1600)))}{/if}
    {#if loadActive}{@render comet("M 363 170 C 452 210, 496 226, 600 262", 2.6)}{/if}
    {#if battActive}{@render comet(charging ? "M 363 170 C 452 120, 496 106, 600 87" : "M 600 87 C 496 106, 452 120, 363 170", Math.max(1.5, 4.2 - Math.min(2.4, battFlow / 900)))}{/if}
    {#if gridActive}{@render comet("M 104 259 C 216 246, 272 222, 363 170", 2.8)}{/if}
    {#if online}{@render comet(gwPath, 1.2)}{/if}

    <!-- ===== node: matahari / PV ===== -->
    <g class={pvActive ? "" : "opacity-60"}>
      <image href="/flow/pv-sun.png" x="68" y="46" width="72" height="72" preserveAspectRatio="xMidYMid meet" />
      <text x="104" y="136" text-anchor="middle" font-size="11" font-weight="700" fill="var(--foreground)">PLTS</text>
      <text x="104" y="152" text-anchor="middle" font-size="13" font-weight="700" fill="var(--solar)" class="stat-num">{W(pvW)}</text>
    </g>

    <!-- ===== node: baterai ===== -->
    <g class={battActive ? "" : "opacity-60"}>
      <image href="/flow/battery.png" x="577" y="49" width="46" height="76" preserveAspectRatio="xMidYMid meet" />
      <text x="600" y="136" text-anchor="middle" font-size="11" font-weight="700" fill="var(--foreground)">BATERAI · {Math.round(soc)}%</text>
      <text x="600" y="152" text-anchor="middle" font-size="12" font-weight="700" fill="var(--grid)" class="stat-num">
        {charging ? "↑ " : discharging ? "↓ " : ""}{W(battFlow)}
      </text>
    </g>

    <!-- ===== node: rumah / beban ===== -->
    <g class={loadActive ? "" : "opacity-60"}>
      <image href="/flow/house.png" x="536" y="224" width="128" height="77" preserveAspectRatio="xMidYMid meet" />
      <text x="600" y="316" text-anchor="middle" font-size="11" font-weight="700" fill="var(--foreground)">BEBAN</text>
      <text x="600" y="332" text-anchor="middle" font-size="13" font-weight="700" fill="var(--battery)" class="stat-num">{W(loadW)}</text>
    </g>

    <!-- ===== node: PLN ===== -->
    <g class={gridActive ? "" : "opacity-60"}>
      <image href="/flow/grid-tower.png" x="78" y="224" width="52" height="70" preserveAspectRatio="xMidYMid meet" style="filter:brightness(1.55)" />
      <text x="104" y="310" text-anchor="middle" font-size="11" font-weight="700" fill="var(--foreground)">PLN</text>
      <text x="104" y="326" text-anchor="middle" font-size="12" font-weight="700" fill="var(--battery)" class="stat-num">
        {gridW > 5 ? W(gridW) : "0 W"}
      </text>
    </g>

    <!-- ===== inverter (pusat) ===== -->
    <g>
      <image href="/flow/inverter.png" x="331" y="128" width="64" height="84" preserveAspectRatio="xMidYMid meet" />
      <text x="363" y="120" text-anchor="middle" font-size="10.5" font-weight="700" letter-spacing="1.6" fill="var(--muted-foreground)" style="paint-order:stroke;stroke:var(--card);stroke-width:5">INVERTER</text>
    </g>

    <!-- ===== gateway / ESP terhubung ke inverter ===== -->
    <g class={online ? "" : "opacity-60"}>
      <image href="/flow/gateway.png" x="335" y="250" width="56" height="56" preserveAspectRatio="xMidYMid meet" />
      <text x="363" y="316" text-anchor="middle" font-size="10.5" font-weight="700" letter-spacing="1.6" fill="var(--foreground)">GATEWAY</text>
      {#if lastSeenAt !== undefined}
        <text x="363" y="331" text-anchor="middle" font-size="10" fill="var(--muted-foreground)">{lastDataLabel(lastSeenAt)}</text>
      {/if}
    </g>
  </svg>
</div>
