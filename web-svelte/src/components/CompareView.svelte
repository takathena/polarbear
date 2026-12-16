<script lang="ts">
  import { RefreshCw } from 'lucide-svelte'
  import PlotlyChart from './PlotlyChart.svelte'
  import ButtonGroup from './ButtonGroup.svelte'
  import Sparkline from './Sparkline.svelte'
  import { pbGet, fmtKwh, fmtRp, fmtDate, type Lang } from '../lib/pb'
  import { lang as langStore, session, selectedDeviceId } from '../lib/store'

  // MainApp mengoper lang (sumber sama dengan store); prop didahulukan bila ada.
  let { lang: langProp = undefined }: { lang?: Lang } = $props()
  const langNow = $derived(langProp ?? $langStore)
  const L = (id: string, en: string) => (langNow === 'id' ? id : en)

  function monthsBack(n = 13): string[] {
    const out: string[] = []
    const d = new Date()
    for (let i = 0; i < n; i++) {
      const m = new Date(d.getFullYear(), d.getMonth() - i, 1)
      out.push(`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`)
    }
    return out
  }

  const MONTH_SHORT: Record<string, string[]> = {
    id: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'],
    en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  }

  type CompareData = {
    device: { id: string; name: string }
    month: string; prevMonth: string; partial: boolean; alignedDays: number
    current: { day: number; pvKwh: number; loadKwh: number; hematKwh: number; weather: string }[]
    prev: { day: number; pvKwh: number; loadKwh: number; hematKwh: number; weather: string }[]
    summary: { pvPct: number | null; loadPct: number | null; hematPct: number | null; pvNow: number; pvPrev: number; loadNow: number; loadPrev: number; hematNow: number; hematPrev: number }
    best: { day: string; hematKwh: number; weather: string }[]
    worst: { day: string; hematKwh: number; weather: string }[]
  }

  type AllMonthsData = {
    device: { id: string; name: string }
    months: { month: string; pvKwh: number; loadKwh: number; hematKwh: number }[]
    bestDays?: Record<'pvKwh' | 'loadKwh' | 'hematKwh', { day: string; pvKwh: number; loadKwh: number; hematKwh: number; weather: string }[]>
  }

  type MetricKey = 'pvKwh' | 'loadKwh' | 'hematKwh' | 'hematRp'

  const rate = $derived($session?.rateRpPerKwh || 1444.7)
  const monthList = monthsBack(13)
  let mode = $state<'compare' | 'all'>('compare')
  let month = $state(monthList[0])
  let vsMonth = $state(monthList[1])
  let data = $state<CompareData | null>(null)
  let allData = $state<AllMonthsData | null>(null)
  let metric = $state<MetricKey>('hematKwh')

  $effect(() => {
    const id = $selectedDeviceId
    const m = month
    const vs = vsMonth
    const md = mode
    if (!id) return
    let alive = true
    if (md === 'all') {
      pbGet<AllMonthsData>(`/api/compare?deviceId=${id}&range=all`)
        .then((d) => { if (alive) allData = d })
        .catch(() => { if (alive) allData = null })
    } else {
      pbGet<CompareData>(`/api/compare?deviceId=${id}&month=${m}&vs=${vs}`)
        .then((d) => { if (alive) data = d })
        .catch(() => { if (alive) data = null })
    }
    return () => { alive = false }
  })

  const monthLabel = (m: string) => {
    const [y, mo] = m.split('-').map(Number)
    return `${MONTH_SHORT[langNow][mo - 1]} ${y}`
  }
  const isRp = $derived(metric === 'hematRp')
  const chartMetric = $derived<'pvKwh' | 'loadKwh' | 'hematKwh'>(isRp ? 'hematKwh' : (metric as 'pvKwh' | 'loadKwh' | 'hematKwh'))
  const metricLabel = $derived(
    { pvKwh: 'PV', loadKwh: L('Beban', 'Load'), hematKwh: L('Hemat', 'Savings'), hematRp: L('Hemat (Rp)', 'Savings (Rp)') }[metric],
  )
  const metricLabelKwh = $derived(
    { pvKwh: 'PV', loadKwh: L('Beban', 'Load'), hematKwh: L('Hemat', 'Savings') }[chartMetric],
  )
  const totalOf = (m: MetricKey, cur: boolean) =>
    !data ? 0 : cur
      ? (m === 'pvKwh' ? data.summary.pvNow : m === 'loadKwh' ? data.summary.loadNow : data.summary.hematNow)
      : (m === 'pvKwh' ? data.summary.pvPrev : m === 'loadKwh' ? data.summary.loadPrev : data.summary.hematPrev)
  const valOf = (d: { pvKwh: number; loadKwh: number; hematKwh: number }) => (metric === 'hematRp' ? d.hematKwh * rate : d[metric])

  let traces: any[] = $derived(
    mode === 'all'
      ? [{
          x: allData?.months.map((d) => monthLabel(d.month)) ?? [],
          y: allData?.months.map((d) => d[chartMetric]) ?? [],
          name: metricLabelKwh, type: 'bar',
          marker: { line: { width: 0 } },
          hovertemplate: `${metricLabelKwh}: %{y:.1f} kWh<extra></extra>`,
        }]
      : [
          {
            x: data?.current.map((d) => d.day) ?? [], y: data?.current.map(valOf) ?? [],
            name: data ? `${monthLabel(data.month)} · ${isRp ? fmtRp(totalOf(metric, true) * rate) : `${fmtKwh(totalOf(metric, true))} kWh`}` : '', type: 'bar',
            marker: { color: '#f59e0b', line: { width: 0 } },
            hovertemplate: data ? (isRp ? `${monthLabel(data.month)} %{x}: Rp %{y:.0f}<extra></extra>` : `${monthLabel(data.month)} %{x}: %{y:.1f} kWh<extra></extra>`) : '',
          },
          {
            x: data?.prev.map((d) => d.day) ?? [], y: data?.prev.map(valOf) ?? [],
            name: data ? `${monthLabel(data.prevMonth)} · ${isRp ? fmtRp(totalOf(metric, false) * rate) : `${fmtKwh(totalOf(metric, false))} kWh`}` : '', type: 'bar',
            marker: { color: '#b6c2cf', line: { width: 0 } },
            hovertemplate: data ? (isRp ? `${monthLabel(data.prevMonth)} %{x}: Rp %{y:.0f}<extra></extra>` : `${monthLabel(data.prevMonth)} %{x}: %{y:.1f} kWh<extra></extra>`) : '',
          },
        ],
  )
  const chartLayout: any = $derived({
    barmode: 'group',
    xaxis: {
      title: { text: L('Tanggal', 'Day') },
      gridcolor: 'rgba(140,140,140,0.18)', zerolinecolor: 'rgba(140,140,140,0.35)', linecolor: 'rgba(140,140,140,0.35)',
      tickfont: { size: 10.5 }, automargin: true,
    },
    yaxis: {
      title: { text: mode === 'all' ? `${metricLabelKwh} (kWh)` : isRp ? metricLabel : `${metricLabel} (kWh)` },
      gridcolor: 'rgba(140,140,140,0.18)', zerolinecolor: 'rgba(140,140,140,0.35)', linecolor: 'rgba(140,140,140,0.35)',
      tickfont: { size: 10.5 }, automargin: true,
    },
  })

  const loading = $derived(mode === 'all' ? !allData : !data)
  const topMonths = $derived(
    allData ? [...allData.months].sort((a, b) => b[chartMetric] - a[chartMetric]).slice(0, 10) : [],
  )

  const CARD = 'bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm'
  const CARD_HEADER =
    '@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6'
  const BADGE_OUTLINE =
    'inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground'
</script>

{#snippet pctChip(v: number | null)}
  {#if v === null || v === undefined}
    <span class="inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-muted-foreground">-</span>
  {:else}
    {@const up = v >= 0}
    <span class={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-card/60 px-2.5 py-0.5 text-[12px] font-semibold ${up ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
      <span class="text-[9px] leading-none">{up ? '▲' : '▼'}</span>{Math.abs(v).toFixed(0)}%
    </span>
  {/if}
{/snippet}

{#snippet monthSelect(value: string, onchange: (v: string) => void, label: string)}
  <div aria-label={label}>
    <select
      {value}
      aria-label={label}
      onchange={(e) => onchange(e.currentTarget.value)}
      style="height:28px"
      class="w-fit whitespace-nowrap rounded-lg border-0 bg-muted/50 px-3 text-xs shadow-none hover:bg-muted/80"
    >
      {#each monthList as m (m)}
        <option value={m}>{monthLabel(m)}</option>
      {/each}
    </select>
  </div>
{/snippet}

<div class="space-y-4">
  <div class="flex flex-wrap items-center gap-2">
    <ButtonGroup size="md" label={L('Mode perbandingan', 'Comparison mode')} items={[
      { id: 'compare', label: L('Dua Bulan', 'Two Months'), active: mode === 'compare', onClick: () => { mode = 'compare' } },
      { id: 'all', label: L('Semua Bulan', 'All Months'), active: mode === 'all', onClick: () => { mode = 'all' } },
    ]} />
    {#if mode === 'all'}
      <ButtonGroup className="ml-auto" size="md" label={L('Metrik', 'Metric')} items={[
        { id: 'pvKwh', label: 'PV', active: metric === 'pvKwh', onClick: () => { metric = 'pvKwh' } },
        { id: 'loadKwh', label: L('Beban', 'Load'), active: metric === 'loadKwh', onClick: () => { metric = 'loadKwh' } },
        { id: 'hematKwh', label: L('Hemat', 'Savings'), active: metric === 'hematKwh', onClick: () => { metric = 'hematKwh' } },
      ]} />
    {/if}
    {#if mode === 'compare'}
      <div class="ml-auto flex items-stretch gap-2">
        <button
          type="button" title={L('Tukar bulan', 'Swap months')} aria-label={L('Tukar bulan', 'Swap months')}
          onclick={() => { const t = month; month = vsMonth; vsMonth = t }}
          class="grid w-10 shrink-0 place-items-center self-stretch rounded-xl border border-border text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
        >
          <RefreshCw class="h-3.5 w-3.5" />
        </button>
        <div class="flex items-center gap-1 rounded-xl border border-border bg-card p-[3px]">
          {@render monthSelect(month, (v) => { month = v }, L('Bulan pertama', 'First month'))}
          <span class="w-6 shrink-0 text-center text-xs font-semibold text-muted-foreground">vs</span>
          {@render monthSelect(vsMonth, (v) => { vsMonth = v }, L('Bulan pembanding', 'Comparison month'))}
        </div>
      </div>
    {/if}
  </div>
  {#if mode === 'compare' && data?.partial}
    <p class="text-xs leading-relaxed text-muted-foreground">
      {L(
        `Perbandingan adil: salah satu bulan baru berjalan ${data.alignedDays} hari, jadi bulan pembanding juga dipotong ke ${data.alignedDays} hari pertama. Karena itu angka pada kartu ringkasan hanya menghitung ${data.alignedDays} hari di kedua bulan.`,
        `Fair comparison: one of the months has only run for ${data.alignedDays} days, so the other month is also trimmed to its first ${data.alignedDays} days. That is why the summary cards only count ${data.alignedDays} days in both months.`)}
    </p>
  {/if}

  {#if loading}
    <div class="space-y-4">
      <div class="h-[380px] rounded-xl animate-pulse bg-muted/40"></div>
      <div class="grid gap-4 md:grid-cols-2">
        <div class="h-40 rounded-xl animate-pulse bg-muted/40"></div>
        <div class="h-40 rounded-xl animate-pulse bg-muted/40"></div>
      </div>
    </div>
  {:else if mode === 'all' && allData}
    <div data-slot="card" class={CARD}>
      <div data-slot="card-header" class={`${CARD_HEADER} pb-0`}>
        <div data-slot="card-title" class="leading-none font-semibold text-sm">{metricLabelKwh} — {L('12 bulan terakhir', 'Last 12 months')}</div>
      </div>
      <div data-slot="card-content" class="px-6">
        <PlotlyChart data={traces} layout={chartLayout} style="height:320px;width:100%" />
      </div>
    </div>
    <div class="grid gap-4 md:grid-cols-2">
      <div data-slot="card" class={CARD}>
        <div data-slot="card-header" class={`${CARD_HEADER} pb-2`}>
          <div data-slot="card-title" class="leading-none font-semibold text-sm">{L('10 bulan terbaik', 'Top 10 months')} · {metricLabelKwh}</div>
        </div>
        <div data-slot="card-content" class="px-6 space-y-1.5">
          {#if topMonths.length === 0}
            <p class="text-xs text-muted-foreground">{L('Belum ada data 12 bulan terakhir.', 'No data for the last 12 months yet.')}</p>
          {/if}
          {#each topMonths as m, i (m.month)}
            <div class="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span class="flex items-center gap-2"><span class="w-5 shrink-0 text-xs font-semibold text-muted-foreground">{i + 1}.</span>{monthLabel(m.month)}</span>
              <span class="font-medium">{fmtKwh(m[chartMetric])} kWh</span>
            </div>
          {/each}
        </div>
      </div>
      <div data-slot="card" class={CARD}>
        <div data-slot="card-header" class={`${CARD_HEADER} pb-2`}>
          <div data-slot="card-title" class="leading-none font-semibold text-sm">{L('10 hari terbaik dari 12 bulan', 'Top 10 days of the last 12 months')} · {metricLabelKwh}</div>
        </div>
        <div data-slot="card-content" class="px-6 space-y-1.5">
          {#if (allData.bestDays?.[chartMetric] ?? []).length === 0}
            <p class="text-xs text-muted-foreground">{L('Belum ada data 12 bulan terakhir.', 'No data for the last 12 months yet.')}</p>
          {/if}
          {#each (allData.bestDays?.[chartMetric] ?? []) as r, i (r.day)}
            <div class="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span class="flex items-center gap-2"><span class="w-5 shrink-0 text-xs font-semibold text-muted-foreground">{i + 1}.</span>{fmtDate(r.day)}</span>
              <span class="flex items-center gap-2">
                <span data-slot="badge" class={`${BADGE_OUTLINE} text-[10px]`}>{r.weather}</span>
                <span class="font-medium">{fmtKwh(r[chartMetric])} kWh</span>
              </span>
            </div>
          {/each}
        </div>
      </div>
    </div>
    <p class="text-xs text-muted-foreground">
      {L(
        'Satu batang = total satu bulan penuh. Bulan berjalan hanya terisi sampai hari ini, jadi batangnya masih bisa tumbuh. Arahkan kursor ke batang untuk nilai persisnya.',
        'One bar = one full month total. The current month only includes days up to today, so its bar can still grow. Hover a bar for its exact value.')}
    </p>
  {:else if data}
    <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {#each (['pvKwh', 'loadKwh', 'hematKwh', 'hematRp'] as const) as m (m)}
        {@const nowV = m === 'pvKwh' ? data.summary.pvNow : m === 'loadKwh' ? data.summary.loadNow : data.summary.hematNow}
        {@const prevV = m === 'pvKwh' ? data.summary.pvPrev : m === 'loadKwh' ? data.summary.loadPrev : data.summary.hematPrev}
        {@const pctV = m === 'pvKwh' ? data.summary.pvPct : m === 'loadKwh' ? data.summary.loadPct : data.summary.hematPct}
        {@const label = m === 'pvKwh' ? 'PV' : m === 'loadKwh' ? L('Beban', 'Load') : m === 'hematRp' ? L('Hemat (Rp)', 'Savings (Rp)') : L('Hemat', 'Savings')}
        {@const tone = m === 'pvKwh' ? '#eab308' : m === 'loadKwh' ? 'var(--grid)' : m === 'hematRp' ? '#22c55e' : 'var(--tosca)'}
        {@const series = data.current.map((d) => (m === 'hematRp' ? d.hematKwh : d[m]))}
        <button
          type="button"
          onclick={() => { metric = m }}
          class={`pb-card group relative overflow-hidden p-5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${m === metric ? 'ring-1 ring-energy/50' : ''}`}
        >
          <div class="pointer-events-none absolute right-5 top-5 opacity-90 transition-opacity group-hover:opacity-100" aria-hidden="true">
            <Sparkline data={series} color={tone} width={96} height={44} />
          </div>
          <div class="relative z-10 flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
            <span class="h-1.5 w-1.5 shrink-0 rounded-full" style={`background:${tone}`}></span>{label}
          </div>
          <div class="stat-num relative z-10 mt-3 flex items-baseline gap-2 whitespace-nowrap font-bold leading-none tracking-tight text-[40px]" style={`color:${m === 'hematRp' ? '#22c55e' : 'var(--foreground)'}`}>
            {#if m === 'hematRp'}
              <span class="text-[16px] font-bold leading-none text-muted-foreground">Rp</span>{fmtRp(nowV * rate).replace(/^Rp /, '')}
            {:else}
              {fmtKwh(nowV)}<span class="text-[14px] font-normal text-muted-foreground">kWh</span>
            {/if}
          </div>
          <div class="relative z-10 mt-2.5 flex items-center justify-between gap-3">
            <div class="text-[13px] text-muted-foreground">{L('vs', 'vs')} {m === 'hematRp' ? fmtRp(prevV * rate) : `${fmtKwh(prevV)} kWh`} · {MONTH_SHORT[langNow][Number(data.prevMonth.split('-')[1]) - 1]}</div>
            {@render pctChip(pctV)}
          </div>
        </button>
      {/each}
    </div>

    <div data-slot="card" class={CARD}>
      <div data-slot="card-header" class={`${CARD_HEADER} pb-0`}>
        <div data-slot="card-title" class="leading-none font-semibold text-sm">{metricLabel} — {monthLabel(data.month)} vs {monthLabel(data.prevMonth)}</div>
      </div>
      <div data-slot="card-content" class="px-6">
        <PlotlyChart data={traces} layout={chartLayout} style="height:320px;width:100%" />
      </div>
    </div>
    <p class="text-xs leading-relaxed text-muted-foreground">
      {L(
        'Cara membaca: dua batang berdampingan di tanggal yang sama adalah hari yang sama di dua bulan, misalnya tanggal 5 di kiri bulan pertama dan di kanan bulan pembanding. Warna oranye selalu bulan pertama, biru selalu bulan pembanding, angka di legenda adalah total sebulan penuhnya. Batang lebih tinggi = pemakaian hari itu lebih besar. Arahkan kursor ke batang untuk nilai persis hari itu.',
        'How to read: two side-by-side bars on the same date are the same day in two different months, e.g. day 5 on the left is the first month, on the right the comparison month. Orange is always the first month, blue always the comparison month, and the legend shows each month\'s full total. A taller bar means higher usage that day. Hover a bar for its exact value.')}
    </p>

    <div class="grid gap-4 md:grid-cols-2">
      {#each ([['best', L('9 hari terbaik', 'Best 9 days')], ['worst', L('9 hari terlemah', 'Worst 9 days')]] as const) as [key, label] (key)}
        <div data-slot="card" class={CARD}>
          <div data-slot="card-header" class={`${CARD_HEADER} pb-2`}>
            <div data-slot="card-title" class="leading-none font-semibold text-sm">{label}</div>
          </div>
          <div data-slot="card-content" class="px-6 space-y-1.5">
            {#if data[key].length === 0}
              <p class="text-xs text-muted-foreground">{L('Belum ada data bulan ini.', 'No data this month yet.')}</p>
            {/if}
            {#each data[key] as r (r.day)}
              <div class="flex items-center justify-between text-sm border-b border-border/60 pb-1.5 last:border-0">
                <span>{fmtDate(r.day)}</span>
                <span class="flex items-center gap-2">
                  <span data-slot="badge" class={`${BADGE_OUTLINE} text-[10px]`}>{r.weather}</span>
                  <span class="font-medium">{fmtKwh(r.hematKwh)} kWh</span>
                </span>
              </div>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {:else}
    <div class="space-y-4">
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {#each [0, 1, 2, 3] as i (i)}
          <div class="h-[118px] rounded-xl animate-pulse bg-muted/40"></div>
        {/each}
      </div>
      <div class="h-[340px] rounded-xl animate-pulse bg-muted/40"></div>
    </div>
  {/if}
</div>
