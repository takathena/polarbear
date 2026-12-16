<script lang="ts">
  // Halaman PUBLIK baca-saja (tanpa login). Segarkan otomatis tiap 30 detik.
  import { pbGet, fmtKwh, fmtW, fmtClock, timeAgo } from '../lib/pb'

  let { token }: { token: string } = $props()

  type ShareData = {
    share: boolean
    device: { id: string; name: string; status: string; lastSeenAt: string | null }
    latest: { ts: string; pvW: number; loadW: number; battW: number; soc: number; gridW: number; tempC: number } | null
    today: { pvKwh: number; loadKwh: number; hematKwh: number } | null
    hourly24: { hour: string; pvKwh: number; loadKwh: number }[]
    generatedAt: string
  }

  let data = $state<ShareData | null>(null)
  let dead = $state<string | null>(null)

  $effect(() => {
    const tk = token
    if (!tk) return
    let alive = true
    const load = () => {
      pbGet<ShareData>(`/api/share/${encodeURIComponent(tk)}`)
        .then((d) => { if (alive) { data = d; dead = null } })
        .catch((e) => {
          if (!alive) return
          // pbGet melempar Error("GET <url> <status>") tanpa properti status.
          const status = (e as { status?: number })?.status ?? Number(String((e as Error)?.message ?? '').match(/ (\d{3})$/)?.[1] ?? 0)
          dead = status === 410 ? 'revoked' : 'not_found'
        })
    }
    load()
    const iv = setInterval(load, 30000)
    return () => { alive = false; clearInterval(iv) }
  })

  const maxPv = $derived(data ? Math.max(...data.hourly24.map((x) => x.pvKwh), 0.5) : 0.5)

  const cardClass = 'flex flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm'
</script>

{#snippet bearLogo(size: number)}
  <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true" class="shrink-0">
    <circle cx="11.5" cy="12" r="6" fill="currentColor" />
    <circle cx="36.5" cy="12" r="6" fill="currentColor" />
    <circle cx="24" cy="26" r="16.5" fill="currentColor" />
    <ellipse cx="24" cy="31" rx="7.5" ry="6" fill="var(--background)" />
    <circle cx="17.5" cy="21" r="2.1" fill="var(--background)" />
    <circle cx="30.5" cy="21" r="2.1" fill="var(--background)" />
    <ellipse cx="24" cy="31.5" rx="2.6" ry="2" fill="currentColor" />
  </svg>
{/snippet}

<div class="min-h-screen bg-background">
  <header class="border-b border-border px-4 py-3 flex items-center gap-2">
    {@render bearLogo(22)}
    <span class="font-semibold tracking-tight text-sm">PolarBear</span>
    <span class="ml-auto rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">baca-saja</span>
  </header>
  <main class="mx-auto max-w-3xl p-4 md:p-8 space-y-4">
    {#if dead}
      <div data-slot="card" class={cardClass}>
        <div class="p-10 text-center text-sm text-muted-foreground">
          {dead === 'revoked' ? 'Tautan ini sudah dicabut atau kedaluwarsa.' : 'Tautan tidak ditemukan.'}
        </div>
      </div>
    {:else if !data}
      <div class="space-y-4">
        <div class="bg-accent animate-pulse rounded-xl h-8 w-56"></div>
        <div class="bg-accent animate-pulse rounded-xl h-[380px]"></div>
        <div class="grid gap-3 sm:grid-cols-3">
          {#each Array(3) as _, i (i)}
            <div class="bg-accent animate-pulse rounded-xl h-24"></div>
          {/each}
        </div>
      </div>
    {:else}
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-xl font-bold tracking-tight">{data.device.name}</h1>
          <p class="text-xs text-muted-foreground">
            {data.device.status === 'online' ? 'Online — data terakhir ' : 'Offline — data terakhir '}{timeAgo(data.device.lastSeenAt)}
          </p>
        </div>
        <div class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span class={`h-2 w-2 rounded-full ${data.device.status === 'online' ? 'bg-foreground' : 'bg-muted-foreground/40'}`}></span>
          diperbarui {fmtClock(data.generatedAt)} · 30 dtk
        </div>
      </div>

      <div class="grid gap-3 md:grid-cols-4">
        <div data-slot="card" class={cardClass}>
          <div class="p-4">
            <div class="text-xs text-muted-foreground">PV</div>
            <div class="text-xl font-semibold">{data.latest ? `${fmtW(data.latest.pvW)} W` : '-'}</div>
          </div>
        </div>
        <div data-slot="card" class={cardClass}>
          <div class="p-4">
            <div class="text-xs text-muted-foreground">Beban</div>
            <div class="text-xl font-semibold">{data.latest ? `${fmtW(data.latest.loadW)} W` : '-'}</div>
          </div>
        </div>
        <div data-slot="card" class={cardClass}>
          <div class="p-4">
            <div class="text-xs text-muted-foreground">Baterai</div>
            <div class="text-xl font-semibold">{data.latest ? `${data.latest.soc.toFixed(0)}%` : '-'}</div>
          </div>
        </div>
        <div data-slot="card" class={cardClass}>
          <div class="p-4">
            <div class="text-xs text-muted-foreground">Hemat hari ini</div>
            <div class="text-xl font-semibold">{data.today ? `${fmtKwh(data.today.hematKwh)} kWh` : '-'}</div>
          </div>
        </div>
      </div>

      <div data-slot="card" class={cardClass}>
        <div class="p-4">
          <div class="text-xs text-muted-foreground mb-2">24 jam terakhir (kWh per jam)</div>
          <div class="flex items-end gap-0.5 h-28">
            {#if data.hourly24.length === 0}
              <p class="text-xs text-muted-foreground">Belum ada data 24 jam terakhir.</p>
            {/if}
            {#each data.hourly24 as h (h.hour)}
              <div class="flex-1" title={`${fmtClock(h.hour)} — PV ${fmtKwh(h.pvKwh)} kWh`}>
                <div class="w-full rounded-t bg-foreground/75" style={`height:${Math.max(3, (h.pvKwh / maxPv) * 100)}px`}></div>
              </div>
            {/each}
          </div>
        </div>
      </div>

      <p class="text-[11px] text-muted-foreground text-center">
        Halaman baca-saja yang dibagikan pemilik perangkat — tidak bisa mengubah pengaturan apa pun.
      </p>
    {/if}
  </main>
</div>
