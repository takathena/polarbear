<script lang="ts">
  import { tick } from 'svelte'
  import {
    Download, FileBarChart2, Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight,
    Printer, Leaf, Gauge, Sparkles, CloudSun, Cloud, CloudRain, CloudOff,
  } from 'lucide-svelte'
  import PlotlyChart from './PlotlyChart.svelte'
  import Meter from './Meter.svelte'
  import { pbGet, fmtKwh, fmtKwh2, fmtRp, mono, conditionIconKey, type Lang } from '../lib/pb'
  import { t, wxLabel } from '../lib/i18n'
  import { toast } from '../lib/toast'
  import { lang as langStore, session, selectedDeviceId, refreshTick } from '../lib/store'
  import { dark } from '../lib/theme'

  // lang prop diterima bila pemanggil meneruskan; default dari store $lang.
  let { lang: langIn }: { lang?: Lang } = $props()
  const lang = $derived<Lang>(langIn ?? $langStore)

  type ReportData = {
    month: string
    months: string[]
    totals: {
      pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number
      gridImportKwh: number; hematKwh: number; hematRp: number
    }
    daily: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; gridImportKwh: number; battChargeKwh: number; battDischargeKwh: number; weatherCondition: string; cloudPct: number; requests?: number }[]
    weatherMix: { condition: string; days: number }[]
  }

  let data = $state<ReportData | null>(null)
  let month = $state('')
  let wxFilter = $state<string | null>(null)

  $effect(() => {
    const id = $selectedDeviceId
    const m = month
    $refreshTick // pemicu refetch global
    if (!id) { data = null; return }
    let alive = true
    const url = `/api/reports?deviceId=${encodeURIComponent(id)}${m ? `&month=${encodeURIComponent(m)}` : ''}`
    pbGet<ReportData>(url)
      .then((d) => { if (alive) data = d })
      .catch(() => { if (alive) data = null })
    return () => { alive = false }
  })

  // Scroll ke hari cocok pertama saat filter cuaca dipilih.
  $effect(() => {
    const f = wxFilter
    const d = data
    if (!f || !d) return
    const first = d.daily.find((x) => conditionIconKey(x.weatherCondition) === f)
    if (!first) return
    const day = first.day
    void tick().then(() => document.getElementById(`wx-day-${day}`)?.scrollIntoView({ block: 'center' }))
  })

  const rate = $derived($session?.rateRpPerKwh ?? 1444.7)
  const selfSufficiency = $derived.by(() => {
    const T = data?.totals
    return T && T.loadKwh > 0 ? Math.max(0, Math.min(100, ((T.loadKwh - T.gridImportKwh) / T.loadKwh) * 100)) : 100
  })
  const cleanShare = $derived.by(() => {
    const T = data?.totals
    return T && T.loadKwh > 0 ? Math.max(0, Math.min(100, (T.pvKwh / T.loadKwh) * 100)) : 0
  })

  const rows = $derived.by(() => {
    const T = data?.totals
    if (!T) return []
    return [
      { icon: Sun, label: t(lang, 'pvEnergy'), kwh: T.pvKwh, tone: 'var(--solar)' },
      { icon: Home, label: t(lang, 'loadEnergy'), kwh: T.loadKwh, tone: 'var(--battery)' },
      { icon: BatteryCharging, label: t(lang, 'battCharge'), kwh: T.battChargeKwh, tone: 'var(--grid)' },
      { icon: BatteryMedium, label: t(lang, 'battDischarge'), kwh: T.battDischargeKwh, tone: 'var(--grid)' },
      { icon: ArrowLeftRight, label: t(lang, 'gridImport'), kwh: T.gridImportKwh, tone: 'var(--battery)' },
    ]
  })

  const weatherItems = $derived.by(() => {
    if (!data) return []
    const agg = new Map<string, { condition: string; days: number }>()
    for (const w of data.weatherMix) {
      const k = conditionIconKey(w.condition)
      const prev = agg.get(k)
      if (prev) prev.days += w.days
      else agg.set(k, { condition: w.condition, days: w.days })
    }
    return [...agg.values()]
  })

  // Neraca harian (port EnergyBalanceChart Recharts -> Plotly, trace bar stack + garis beban).
  const chart = $derived.by(() => {
    const c = mono($dark ? 'dark' : 'light')
    if (!data) return { traces: [] as any[], layout: {} as Record<string, unknown> }
    const x = data.daily.map((d) => `${d.day.slice(8)}/${d.day.slice(5, 7)}`)
    const pvDirect = data.daily.map((d) => Math.max(0, d.pvKwh - (d.battChargeKwh ?? 0)))
    const battery = data.daily.map((d) => Math.max(0, d.battDischargeKwh ?? 0))
    const grid = data.daily.map((d) => Math.max(0, d.gridImportKwh ?? 0))
    const names = { pvDirect: t(lang, 'srcPvDirect'), battery: t(lang, 'legendBatt'), grid: t(lang, 'srcGrid'), load: t(lang, 'legendLoad') }
    const traces: any[] = [
      { x, y: pvDirect, name: names.pvDirect, type: 'bar', marker: { color: c.series[0] }, hovertemplate: '%{y:.1f} kWh<extra>' + names.pvDirect + '</extra>' },
      { x, y: battery, name: names.battery, type: 'bar', marker: { color: c.series[3] }, hovertemplate: '%{y:.1f} kWh<extra>' + names.battery + '</extra>' },
      { x, y: grid, name: names.grid, type: 'bar', marker: { color: c.series[2] }, hovertemplate: '%{y:.1f} kWh<extra>' + names.grid + '</extra>' },
      {
        x, y: data.daily.map((d) => d.loadKwh), name: names.load, type: 'scatter', mode: 'lines+markers',
        line: { color: c.series[1], width: 2.2, shape: 'spline' }, marker: { size: 4, color: c.series[1] },
        hovertemplate: '%{y:.1f} kWh<extra>' + names.load + '</extra>',
      },
    ]
    const layout: Record<string, unknown> = {
      barmode: 'stack',
      xaxis: { type: 'category', gridcolor: c.grid, tickfont: { color: c.muted, size: 10.5 }, showline: false },
      yaxis: { title: { text: 'kWh', font: { size: 10.5, color: c.muted } }, gridcolor: c.grid, zerolinecolor: c.zeroline, tickfont: { color: c.muted, size: 10.5 }, rangemode: 'tozero' },
      hovermode: 'x unified',
      showlegend: false,
      margin: { l: 46, r: 16, t: 10, b: 30 },
    }
    return { traces, layout }
  })

  const PLOT_CONFIG = { responsive: true, displayModeBar: false, doubleClick: 'reset', displaylogo: false }

  const monthLabel = (m: string) =>
    new Intl.DateTimeFormat(lang === 'id' ? 'id-ID' : 'en-US', { month: 'long', year: 'numeric' }).format(new Date(m + '-02T00:00:00Z'))
</script>

{#snippet wxIcon(cond: string)}
  {#if cond === 'clear'}
    <Sun class="h-3 w-3" aria-hidden />
  {:else if cond === 'cloudy'}
    <Cloud class="h-3 w-3" aria-hidden />
  {:else if cond === 'rain'}
    <CloudRain class="h-3 w-3" aria-hidden />
  {:else if cond === 'nodata'}
    <CloudOff class="h-3 w-3" aria-hidden />
  {:else}
    <CloudSun class="h-3 w-3" aria-hidden />
  {/if}
{/snippet}

{#if !$selectedDeviceId}
  <div data-slot="card" class="flex flex-col gap-6 rounded-[12px] border bg-card py-6 text-card-foreground shadow-sm">
    <div class="p-10 text-center text-sm text-muted-foreground">
      {lang === 'id' ? 'Pilih perangkat terlebih dahulu di sidebar.' : 'Select a device in the sidebar first.'}
    </div>
  </div>
{:else if !data}
  <div class="space-y-3">
    <div class="bg-accent animate-pulse rounded-xl h-[130px]"></div>
    <div class="grid gap-3 sm:grid-cols-3">
      {#each Array(6) as _, i (i)}
        <div class="bg-accent animate-pulse rounded-xl h-[110px]"></div>
      {/each}
    </div>
    <div class="bg-accent animate-pulse rounded-xl h-[320px]"></div>
    <div class="bg-accent animate-pulse rounded-xl h-[300px]"></div>
  </div>
{:else}
  {@const T = data.totals}
  <div class="space-y-4">
    <div class="sticky top-[var(--stick-offset,72px)] z-50 flex justify-center pointer-events-none isolate">
      <div class="pointer-events-auto flex items-center gap-1 rounded-full border border-border bg-card p-1 shadow-sm">
        <select
          value={data.month}
          aria-label={t(lang, 'month')}
          onchange={(e) => { month = (e.currentTarget as HTMLSelectElement).value; wxFilter = null }}
          class="h-8 w-fit cursor-pointer whitespace-nowrap rounded-full border-0 bg-transparent px-3 text-sm shadow-none outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
        >
          {#each data.months as m (m)}
            <option value={m}>{monthLabel(m)}</option>
          {/each}
        </select>
        <span aria-hidden class="h-5 w-px bg-border"></span>
        {#if data.daily.length}
          <a
            href={`/api/export?deviceId=${encodeURIComponent($selectedDeviceId)}&type=daily&month=${encodeURIComponent(data.month)}`}
            onclick={() => toast.success(lang === 'id' ? 'CSV diunduh' : 'CSV downloaded')}
            class="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Download class="h-3.5 w-3.5" />{t(lang, 'exportCsv')}
          </a>
        {:else}
          <button type="button" disabled class="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition hover:bg-muted disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <Download class="h-3.5 w-3.5" />{t(lang, 'exportCsv')}
          </button>
        {/if}
        <button
          type="button"
          disabled={!data.daily.length}
          onclick={() => window.open(`/report?deviceId=${encodeURIComponent($selectedDeviceId)}&month=${encodeURIComponent(data.month)}`, '_blank')}
          class="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition hover:bg-muted disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Printer class="h-3.5 w-3.5" />{lang === 'id' ? 'Cetak PDF' : 'Print PDF'}
        </button>
      </div>
    </div>

    {#if data.daily.length === 0}
      <div class="grid place-items-center py-24 text-center">
        <FileBarChart2 class="h-10 w-10 text-muted-foreground/40" />
        <p class="mt-3 text-sm text-muted-foreground">{t(lang, 'noReportData')}</p>
      </div>
    {:else}
      <div class="grid gap-3 lg:grid-cols-4">
        <div class="pb-card overflow-hidden p-4 md:p-5 lg:col-span-2">
          <div class="eyebrow flex items-center gap-1.5"><Sparkles class="h-3 w-3" />{lang === 'id' ? 'Ringkasan bulan' : 'Monthly summary'}</div>
          <div class="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span class="stat-num text-4xl font-bold tracking-tight text-foreground">{fmtKwh2(T.hematKwh)}</span>
            <span class="text-base font-medium text-muted-foreground">kWh {lang === 'id' ? 'dihemat' : 'saved'}</span>
            <span class="rounded-full px-2.5 py-1 text-[22px] font-semibold text-emerald-600 dark:text-emerald-400">≈ {fmtRp(T.hematRp)}</span>
          </div>
          <p class="mt-1 max-w-md text-[11px] text-muted-foreground">
            {lang === 'id'
              ? `PLTS menutup ${selfSufficiency.toFixed(0)}% kebutuhan listrik bulan ini. Sisa ${fmtKwh(T.gridImportKwh)} kWh masih dari PLN.`
              : `Solar covered ${selfSufficiency.toFixed(0)}% of this month's demand. ${fmtKwh(T.gridImportKwh)} kWh still came from the grid.`}
          </p>
        </div>
        <div class="pb-card flex flex-col justify-center p-4 md:p-5">
          <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Gauge class="h-3.5 w-3.5" />{lang === 'id' ? 'Kemandirian' : 'Independence'}</div>
          <div class="stat-num mt-2 text-3xl font-bold leading-none text-foreground">{selfSufficiency.toFixed(0)}%</div>
          <div class="mt-2 text-[11px] text-muted-foreground">PLN {fmtKwh(T.gridImportKwh)} kWh</div>
          <div><Meter pct={selfSufficiency} color="var(--energy)" height={6} goalLabel={lang === 'id' ? 'mandiri penuh' : 'fully independent'} goalMessages={null} tip={lang === 'id' ? `Mandiri ${Math.round(selfSufficiency)}% · Belum mandiri ${Math.max(0, 100 - Math.round(selfSufficiency))}%` : `Independent ${Math.round(selfSufficiency)}% · Not yet independent ${Math.max(0, 100 - Math.round(selfSufficiency))}%`} /></div>
        </div>
        <div class="pb-card flex flex-col justify-center p-4 md:p-5">
          <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Leaf class="h-3.5 w-3.5" />{lang === 'id' ? 'Energi bersih' : 'Clean energy'}</div>
          <div class="stat-num mt-2 flex items-baseline gap-1.5 text-3xl font-bold leading-none text-foreground">{fmtKwh(T.pvKwh)}<span class="text-xs font-normal text-muted-foreground">kWh</span></div>
          <div class="mt-2 text-[11px] text-muted-foreground">{lang === 'id' ? 'Total PV bulan ini' : 'Total PV this month'}</div>
          <div><Meter pct={cleanShare} color="var(--solar)" height={6} goalMessages={null} tip={lang === 'id' ? `PV ${fmtKwh(T.pvKwh)} kWh · ${Math.round(cleanShare)}% dari beban ${fmtKwh(T.loadKwh)} kWh` : `PV ${fmtKwh(T.pvKwh)} kWh · ${Math.round(cleanShare)}% of ${fmtKwh(T.loadKwh)} kWh load`} /></div>
        </div>
      </div>

      <div class="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        {#each rows as r (r.label)}
          {@const Icon = r.icon}
          <div class="pb-card flex min-h-[92px] flex-col justify-center p-4">
            <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span style={`color:${r.tone}`}><Icon class="h-3.5 w-3.5" /></span>{r.label}
            </div>
            <div class="stat-num mt-1 text-[22px] font-semibold leading-tight text-foreground">{fmtKwh(r.kwh)}<span class="text-xs font-normal text-muted-foreground"> kWh</span></div>
          </div>
        {/each}
      </div>

      <div data-slot="card" class="flex flex-col gap-6 rounded-[12px] border bg-card py-6 text-card-foreground shadow-sm">
        <div class="flex flex-row items-center justify-between space-y-0 px-6 pb-0">
          <div>
            <div class="text-sm font-semibold leading-none">{lang === 'id' ? 'Neraca energi harian' : 'Daily energy balance'}</div>
            <p class="mt-0.5 text-[11px] text-muted-foreground">{lang === 'id' ? 'Sumber listrik tiap hari vs beban rumah' : 'Daily supply mix versus home load'}</p>
          </div>
          <div class="hidden items-center gap-3 text-[10px] text-muted-foreground sm:flex">
            <span class="flex items-center gap-1.5"><i class="h-2 w-2 rounded-full" style="background:var(--solar)"></i>PV</span>
            <span class="flex items-center gap-1.5"><i class="h-2 w-2 rounded-full" style="background:var(--grid)"></i>{lang === 'id' ? 'Baterai' : 'Battery'}</span>
            <span class="flex items-center gap-1.5"><i class="h-2 w-2 rounded-full" style="background:var(--battery)"></i>PLN</span>
            <span class="flex items-center gap-1.5"><i class="h-0.5 w-4 rounded" style="background:var(--energy)"></i>{lang === 'id' ? 'Beban' : 'Load'}</span>
          </div>
        </div>
        <div class="px-6 pt-2">
          <PlotlyChart data={chart.traces} layout={chart.layout} config={PLOT_CONFIG} style="width:100%;height:264px" />
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-2">
        <div role="group" aria-label={lang === 'id' ? 'Filter cuaca' : 'Weather filter'} class="inline-flex max-w-full flex-wrap items-center justify-center gap-0.5 rounded-full bg-card p-0.5 text-foreground shadow-[inset_0_0_0_1px_var(--border)]">
          {#each weatherItems as w (w.condition)}
            {@const key = conditionIconKey(w.condition)}
            {@const active = wxFilter === key}
            <button
              type="button"
              aria-pressed={active}
              onclick={() => (wxFilter = active ? null : key)}
              class={`relative z-10 inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-[9px] text-[13px] font-medium cursor-pointer transition-colors duration-200 ${active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-accent/60'}`}
            >
              <span aria-hidden="true" class={`inline-flex size-3.5 shrink-0 items-center justify-center ${active ? '' : 'opacity-70'}`}>{@render wxIcon(key)}</span>
              <span class="whitespace-nowrap pl-2">{wxLabel(lang, w.condition)} · {w.days} {lang === 'id' ? 'hari' : 'days'}</span>
            </button>
          {/each}
        </div>
      </div>

      <div data-slot="card" class="flex flex-col gap-6 rounded-[12px] border bg-card py-6 text-card-foreground shadow-sm">
        <div class="px-6 pb-2">
          <div class="text-sm font-semibold leading-none">{t(lang, 'dailyDetail')}</div>
        </div>
        <div class="px-0 pb-0">
          <div class="max-h-[420px] overflow-y-auto" style="scrollbar-width:thin">
            <table class="w-full text-xs">
              <thead class="sticky top-0 bg-card z-10 border-b border-border">
                <tr class="text-left text-muted-foreground">
                  <th class="px-4 py-2 font-medium">{t(lang, 'day')}</th>
                  <th class="px-3 py-2 font-medium text-right">PV</th>
                  <th class="px-3 py-2 font-medium text-right">{t(lang, 'loadPower')}</th>
                  <th class="px-3 py-2 font-medium text-right">{t(lang, 'hemat')}</th>
                  <th class="px-3 py-2 font-medium text-right">Rp</th>
                  <th class="px-4 py-2 font-medium text-right">{t(lang, 'weather')}</th>
                </tr>
              </thead>
              <tbody>
                {#each data.daily as d (d.day)}
                  <tr
                    id={`wx-day-${d.day}`}
                    class={`border-b border-border/60 transition hover:bg-muted/40 ${wxFilter && conditionIconKey(d.weatherCondition) === wxFilter ? 'bg-energy/15' : wxFilter ? 'opacity-35' : ''}`}
                  >
                    <td class="px-4 py-2 font-medium">{d.day.slice(8)}/{d.day.slice(5, 7)}</td>
                    <td class="px-3 py-2 text-right tabular-nums">{fmtKwh(d.pvKwh)}</td>
                    <td class="px-3 py-2 text-right tabular-nums">{fmtKwh(d.loadKwh)}</td>
                    <td class="px-3 py-2 text-right tabular-nums font-semibold">{fmtKwh(d.hematKwh)}</td>
                    <td class="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmtRp(d.hematRp)}</td>
                    <td class="px-4 py-2 text-right">
                      <span class="inline-flex items-center gap-1.5 justify-end text-muted-foreground">
                        {@render wxIcon(conditionIconKey(d.weatherCondition))}
                        <span class="tabular-nums text-[10px]">{d.cloudPct}%</span>
                      </span>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <p class="text-[11px] text-muted-foreground">
        {t(lang, 'methodNote')}: {t(lang, 'methodFormula')} — {t(lang, 'tariffNote')} ({fmtRp(rate)}/kWh)
      </p>
    {/if}
  </div>
{/if}
