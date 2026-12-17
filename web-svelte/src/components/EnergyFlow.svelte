<script lang="ts">
  // Diagram aliran energi SVG (jalur siku 90° tegas tanpa node gateway).
  type Props = {
    online: boolean;
    pvW: number;
    loadW: number;
    battW: number;
    soc: number;
    gridW: number;
    lastSeenAt?: string | null;
  };
  let { online, pvW, loadW, battW, soc, gridW }: Props = $props();

  const numFmt = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0, minimumFractionDigits: 0 });
  const W = (v: number) => `${numFmt.format(v)} W`;

  const charging = $derived(battW < -1);
  const discharging = $derived(battW > 1);
  const battFlow = $derived(Math.abs(battW));
  const pvActive = $derived(online && pvW > 5);
  const loadActive = $derived(online && loadW > 5);
  const gridActive = $derived(online && gridW > 5);
  const battActive = $derived(online && battFlow > 5);

  // Jalur orthogonal bersiku 90° simetris terhadap inverter pusat (x=363).
  const PV_PATH = "M 104 82 L 236 82 L 236 158 L 363 158";
  const GRID_PATH = "M 104 259 L 236 259 L 236 182 L 363 182";
  const BATT_CHARGE_PATH = "M 363 158 L 490 158 L 490 87 L 600 87";
  const BATT_DISCHARGE_PATH = "M 600 87 L 490 87 L 490 158 L 363 158";
  const LOAD_PATH = "M 363 182 L 490 182 L 490 262 L 600 262";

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
      <filter id="flowGlow" x="-80" y="-80" width="880" height="500" filterUnits="userSpaceOnUse">
        <feGaussianBlur stdDeviation="4" result="b" />
        <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
    </defs>

    <!-- glow underlay: hanya jalur aktif -->
    {#if pvActive}<path d={PV_PATH} fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linejoin="miter" stroke-linecap="square" />{/if}
    {#if loadActive}<path d={LOAD_PATH} fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linejoin="miter" stroke-linecap="square" />{/if}
    {#if battActive}<path d={BATT_CHARGE_PATH} fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linejoin="miter" stroke-linecap="square" />{/if}
    {#if gridActive}<path d={GRID_PATH} fill="none" style="stroke:#14b8a6" stroke-width="9" opacity="0.38" filter="url(#flowGlow)" stroke-linejoin="miter" stroke-linecap="square" />{/if}

    <!-- jalur utama -->
    <path id="p-sun" d={PV_PATH} fill="none" stroke-width={pvActive ? 3.5 : 2.2} stroke-linejoin="miter" class="flow-dash" style={flowStyle(pvActive, "#22c55e")} />
    <path id="p-house" d={LOAD_PATH} fill="none" stroke-width={loadActive ? 3.5 : 2.2} stroke-linejoin="miter" class="flow-dash" style={flowStyle(loadActive, "#22c55e")} />
    <path id="p-batt" d={BATT_CHARGE_PATH} fill="none" stroke-width={battActive ? 3.5 : 2.2} stroke-linejoin="miter" class="flow-dash" style={flowStyle(battActive, "#22c55e", battActive && !charging)} />
    <path id="p-grid" d={GRID_PATH} fill="none" stroke-width={gridActive ? 3.5 : 2.2} stroke-linejoin="miter" class="flow-dash" style={flowStyle(gridActive, "#22c55e")} />

    <!-- dash putih di atas jalur aktif -->
    {#if pvActive}<path d={PV_PATH} fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="miter" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}
    {#if loadActive}<path d={LOAD_PATH} fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="miter" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}
    {#if battActive}<path d={BATT_CHARGE_PATH} fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="miter" style={`stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite${!charging ? ";animation-direction:reverse" : ""}`} />{/if}
    {#if gridActive}<path d={GRID_PATH} fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="miter" style="stroke-dasharray:8 24;animation:flowDash 1.1s linear infinite" />{/if}

    <!-- partikel komet mengalir -->
    {#if pvActive}{@render comet(PV_PATH, Math.max(1.6, 4.4 - Math.min(2.4, pvW / 1600)))}{/if}
    {#if loadActive}{@render comet(LOAD_PATH, 2.6)}{/if}
    {#if battActive}{@render comet(charging ? BATT_CHARGE_PATH : BATT_DISCHARGE_PATH, Math.max(1.5, 4.2 - Math.min(2.4, battFlow / 900)))}{/if}
    {#if gridActive}{@render comet(GRID_PATH, 2.8)}{/if}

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
  </svg>
</div>
