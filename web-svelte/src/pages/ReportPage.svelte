<script lang="ts">
  // Halaman cetak A4 laporan bulanan. Query: /report?deviceId=…&month=YYYY-MM — butuh sesi login (cookie).
  import { onMount } from 'svelte'
  import { Printer, ArrowLeft } from 'lucide-svelte'
  import { pbGet, fmtKwh, fmtRp, fmtDate } from '../lib/pb'

  type Report = {
    month: string; monthLabel: string
    device: { id: string; name: string; serial: string | null; location: string | null }
    owner: { name: string; email: string } | null
    totals: { pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; socAvg: number | null; days: number }
    prev: { pvKwh: number; loadKwh: number; hematKwh: number; pvPct: number | null; hematPct: number | null } | null
    best: { day: string; hematKwh: number; pvKwh: number; weather: string } | null
    worst: { day: string; hematKwh: number; pvKwh: number; weather: string } | null
    subscription: { plan: string; status: string; expiresAt: string; daysLeft: number | null; renewSoon: boolean } | null
    rate: number
    daily: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; weather: string; cloudPct: number }[]
    generatedAt: string
  }

  const pct = (v: number | null) => (v === null ? '-' : `${v >= 0 ? '+' : ''}${v.toFixed(0)}%`)

  let data = $state<Report | null>(null)
  let err = $state(false)

  onMount(() => {
    const q = new URLSearchParams(window.location.search)
    const deviceId = q.get('deviceId') ?? ''
    const month = q.get('month') ?? ''
    pbGet<Report>(`/api/report?deviceId=${encodeURIComponent(deviceId)}&month=${encodeURIComponent(month)}`)
      .then((d) => (data = d))
      .catch(() => (err = true))
  })

  // Kelas button shadcn (variant outline/default, size sm, rounded-full) sebagai string.
  const btnBase =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive h-8 gap-1.5 px-3 has-[>svg]:px-2.5"
  const btnOutline =
    btnBase +
    ' border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white'
  const btnDefault = btnBase + ' bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]'
</script>

<svelte:head><style>body { background:#f5f5f5; }</style></svelte:head>

{#if err}
  <div class="min-h-screen grid place-items-center bg-background p-6 text-center text-sm text-muted-foreground">
    <div class="space-y-3">
      <p>Tidak dapat memuat laporan — pastikan Anda login dan membuka tautan yang benar.</p>
      <button type="button" class={btnOutline} onclick={() => (window.location.href = '/')}>
        <ArrowLeft class="h-3.5 w-3.5" /> Kembali
      </button>
    </div>
  </div>
{:else if !data}
  <div class="mx-auto max-w-[820px] bg-white text-neutral-900 min-h-screen p-10">
    <div class="bg-accent animate-pulse rounded-xl h-8 w-72"></div>
    <div class="mt-4 grid gap-3 sm:grid-cols-3">
      {#each Array(3) as _, i (i)}
        <div class="bg-accent animate-pulse rounded-xl h-36"></div>
      {/each}
    </div>
    <div class="bg-accent animate-pulse rounded-xl mt-4 h-80 w-full"></div>
    <div class="bg-accent animate-pulse rounded-xl mt-4 h-64 w-full"></div>
  </div>
{:else}
  <div class="min-h-screen bg-neutral-100 py-6 print:bg-white print:py-0">
    <div class="mx-auto max-w-[820px] print:max-w-none">
      <div class="mx-4 mb-3 flex items-center justify-between print:hidden">
        <button type="button" class={btnOutline} onclick={() => (window.location.href = '/')}>
          <ArrowLeft class="h-3.5 w-3.5" /> Kembali
        </button>
        <button type="button" class={btnDefault} onclick={() => window.print()}>
          <Printer class="h-3.5 w-3.5" /> Cetak / Simpan PDF
        </button>
      </div>

      <div class="mx-4 bg-white p-10 text-neutral-900 shadow-sm print:m-0 print:p-8 print:shadow-none">
        <header class="flex items-start justify-between border-b-2 border-neutral-900 pb-4">
          <div>
            <h1 class="text-2xl font-bold tracking-tight">LAPORAN BULANAN — {data.monthLabel}</h1>
            <p class="mt-1 text-sm text-neutral-600">
              {data.device.name}{data.device.serial ? ` · SN ${data.device.serial}` : ''}{data.owner ? ` — ${data.owner.name}` : ''}
            </p>
            {#if data.device.location}<p class="text-xs text-neutral-500">{data.device.location}</p>{/if}
          </div>
          <div class="text-right text-xs text-neutral-600">
            <div class="text-lg font-bold text-neutral-600">PolarBear</div>
            <div>monitoring inverter surya</div>
            <div>dibuat {fmtDate(data.generatedAt)}</div>
          </div>
        </header>

        <section class="mt-6 grid grid-cols-2 gap-6">
          <div class="space-y-2">
            <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">Total energi PV</span><span class="font-semibold">{fmtKwh(data.totals.pvKwh)} kWh</span></div>
            <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">Total beban</span><span class="font-semibold">{fmtKwh(data.totals.loadKwh)} kWh</span></div>
            <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">Total hemat ({fmtRp(data.rate)}/kWh)</span><span class="font-semibold">{fmtKwh(data.totals.hematKwh)} kWh · {fmtRp(data.totals.hematRp)}</span></div>
            <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">Rata-rata SoC</span><span class="font-semibold">{data.totals.socAvg === null ? '-' : `${data.totals.socAvg.toFixed(0)}%`}</span></div>
            <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">Hari dengan data</span><span class="font-semibold">{data.totals.days}</span></div>
          </div>
          <div class="space-y-2">
            {#if data.prev}
              <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">PV vs bulan lalu</span><span class="font-semibold">{pct(data.prev.pvPct)}</span></div>
              <div class="flex justify-between border-b border-neutral-200 pb-1"><span class="text-sm text-neutral-600">Hemat vs bulan lalu</span><span class="font-semibold">{pct(data.prev.hematPct)}</span></div>
            {/if}
            {#if data.best}
              <div class="flex justify-between border-b border-neutral-200 pb-1">
                <span class="text-sm text-neutral-600">Hari terbaik</span>
                <span class="font-semibold">{fmtDate(data.best.day)} ({fmtKwh(data.best.hematKwh)} kWh · {data.best.weather})</span>
              </div>
            {/if}
            {#if data.worst}
              <div class="flex justify-between border-b border-neutral-200 pb-1">
                <span class="text-sm text-neutral-600">Hari terlemah</span>
                <span class="font-semibold">{fmtDate(data.worst.day)} ({fmtKwh(data.worst.hematKwh)} kWh · {data.worst.weather})</span>
              </div>
            {/if}
          </div>
        </section>

        <section class="mt-6">
          <h2 class="mb-2 text-sm font-bold uppercase tracking-wide text-neutral-600">Rekap harian</h2>
          <table class="w-full border-collapse text-xs">
            <thead>
              <tr class="border-b border-neutral-200 text-left text-neutral-600">
                <th class="py-1.5 pr-2">Tanggal</th>
                <th class="py-1.5 pr-2 text-right">PV (kWh)</th>
                <th class="py-1.5 pr-2 text-right">Beban (kWh)</th>
                <th class="py-1.5 pr-2 text-right">Hemat (kWh)</th>
                <th class="py-1.5 pr-2 text-right">Hemat (Rp)</th>
                <th class="py-1.5 text-right">Cuaca</th>
              </tr>
            </thead>
            <tbody>
              {#each data.daily as d (d.day)}
                <tr class="border-b border-neutral-200">
                  <td class="py-1 pr-2">{fmtDate(d.day)}</td>
                  <td class="py-1 pr-2 text-right">{fmtKwh(d.pvKwh)}</td>
                  <td class="py-1 pr-2 text-right">{fmtKwh(d.loadKwh)}</td>
                  <td class="py-1 pr-2 text-right">{fmtKwh(d.hematKwh)}</td>
                  <td class="py-1 pr-2 text-right">{fmtRp(d.hematRp)}</td>
                  <td class="py-1 text-right text-neutral-600">{d.weather}</td>
                </tr>
              {/each}
              {#if data.daily.length === 0}
                <tr><td colspan="6" class="py-3 text-center text-neutral-600">Tidak ada data bulan ini</td></tr>
              {/if}
            </tbody>
          </table>
        </section>

        <footer class="mt-8 border-t border-neutral-200 pt-4 text-xs text-neutral-600">
          {#if data.subscription}
            {#if data.subscription.renewSoon}
              <p><strong>Langganan aktif s.d. {fmtDate(data.subscription.expiresAt)}</strong> — kurang dari 14 hari lagi. Hubungi admin untuk perpanjangan agar monitoring tetap berjalan.</p>
            {:else}
              <p>Langganan aktif s.d. {fmtDate(data.subscription.expiresAt)}{data.subscription.daysLeft !== null ? ` (${data.subscription.daysLeft} hari)` : ''}.</p>
            {/if}
          {:else}
            <p>Langganan tidak aktif — data berhenti tercatat sampai diperpanjang.</p>
          {/if}
          <p class="mt-1 text-neutral-600">Laporan dibuat otomatis oleh PolarBear — angka memakai data tercatat pada tanggal cetak.</p>
        </footer>
      </div>
    </div>
  </div>
{/if}
