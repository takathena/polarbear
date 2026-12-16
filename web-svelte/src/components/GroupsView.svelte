<script lang="ts">
  import { onMount } from 'svelte'
  import { Plus, Trash2, Zap, MoreHorizontal, Eye, ImagePlus, Save } from 'lucide-svelte'
  import PlotlyChart from './PlotlyChart.svelte'
  import Sparkline from './Sparkline.svelte'
  import ActionButton from './ActionButton.svelte'
  import { pbGet, pbPost, fmtKwh, fmtRp, type Lang } from '../lib/pb'
  import { lang as langStore, session, devices, setSelectedDeviceId, setView, bumpRefresh } from '../lib/store'
  import { toast } from '../lib/toast'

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

  type GroupRow = { id: string; name: string; members: number; imageUrl?: string | null }
  type StatKey = 'pv' | 'load' | 'grid' | 'hemat' | 'hematRp'
  type GroupDay = { day: string; pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; hematKwh: number }
  const DEVICE_COLORS = ['#facc15', '#38bdf8', '#34d399', '#a78bfa', '#fb7185', '#f472b6', '#2dd4bf', '#fb923c']
  type GroupDash = {
    group: { id: string; name: string }
    totals: { pvTodayKwh: number; loadTodayKwh: number; battChargeTodayKwh: number; battDischargeTodayKwh: number; gridTodayKwh: number; hematTodayKwh: number; hematMonthKwh: number; pvMonthKwh: number; pvPrevMonthKwh: number; loadMonthKwh: number; loadPrevMonthKwh: number; hematPrevMonthKwh: number; gridMonthKwh: number; gridPrevMonthKwh: number; socAvg: number | null; online: number; offline: number }
    devices: { deviceId: string; name: string; status: string; today: { pvKwh: number; loadKwh: number; hematKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number }; monthHematKwh: number; prevMonthHematKwh?: number; soc: number }[]
    series7: GroupDay[]
    seriesByDevice?: { deviceId: string; name: string; days: GroupDay[] }[]
    seriesMtd?: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; gridImportKwh: number }[]
  }

  // Portal mini: modal fixed harus lolos dari ancestor bertransform (fade-up MainApp).
  function portal(node: HTMLElement) {
    document.body.appendChild(node)
    return { destroy() { node.remove() } }
  }

  const visible = $derived($devices.filter((d) => $session?.role === 'admin' || d.owner?.id === $session?.id))
  let groups = $state<GroupRow[]>([])
  let name = $state('')
  let active = $state<string | null>(null)
  let dash = $state<GroupDash | null>(null)
  let addDev = $state('none')
  let showNewGroup = $state(false)
  let showAddDev = $state(false)
  let showDeleteConfirm = $state(false)
  let deleteTarget = $state<{ id: string; name: string } | null>(null)
  let menuGroupId = $state<string | null>(null)
  let menuDevId = $state<string | null>(null)
  let imgGroup = $state<{ id: string; name: string } | null>(null)
  let imgDraft = $state('')
  const devicesClosed = $state(false)
  let groupMin = $state(false)
  let showGroupIsland = $state(false)
  let ratesByUser = $state<Record<string, number>>({})
  let selStat = $state<StatKey>('pv')
  let chartMonth = $state(monthsBack(1)[0])

  function load() {
    pbGet<{ groups: GroupRow[] }>('/api/groups').then((d) => {
      groups = d.groups
      active = active && d.groups.some((g) => g.id === active) ? active : d.groups[0]?.id ?? null
    }).catch(() => { groups = [] })
  }
  function loadDash() {
    if (!active) { dash = null; return }
    pbGet<GroupDash>(`/api/groups/dashboard?groupId=${active}&month=${chartMonth}`).then((d) => { dash = d }).catch(() => { dash = null })
  }

  onMount(() => {
    load()
    // Tarif per pemilik untuk total hemat rupiah gabungan; gagal muat -> fallback tarif sesi.
    pbGet<{ users?: Array<{ id: string; rateRpPerKwh: number }> }>('/api/meta')
      .then((m) => { const map: Record<string, number> = {}; for (const u of m.users ?? []) if (u.rateRpPerKwh) map[u.id] = u.rateRpPerKwh; ratesByUser = map })
      .catch(() => {})
    const onScroll = () => { showGroupIsland = window.scrollY > 80 }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  })

  $effect(() => {
    const a = active
    const cm = chartMonth
    void a; void cm
    loadDash()
  })

  async function act(body: Record<string, unknown>, ok: string): Promise<boolean> {
    try { await pbPost('/api/groups', body); toast.success(ok); load(); loadDash(); bumpRefresh(); return true }
    catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? 'Gagal'); return false }
  }
  async function createGroup() {
    if (!name.trim()) return
    await act({ action: 'create', name }, L('Grup dibuat', 'Group created'))
    name = ''; showNewGroup = false
  }
  async function saveGroupImage(): Promise<boolean> {
    if (!imgGroup) return false
    const ok = await act({ action: 'set-image', groupId: imgGroup.id, imageUrl: imgDraft.trim() }, L('Gambar grup diperbarui', 'Group image updated'))
    if (ok) imgGroup = null
    return ok
  }

  // Total hemat rupiah gabungan: hemat tiap perangkat dikali tarif pemiliknya, lalu dijumlahkan.
  const rateOf = (deviceId: string) => {
    const vd = visible.find((x) => x.id === deviceId)
    return (vd?.owner?.id && ratesByUser[vd.owner.id]) || $session?.rateRpPerKwh || 1444.7
  }
  const hematMonthRp = $derived(dash ? dash.devices.reduce((sum, d) => sum + d.monthHematKwh * rateOf(d.deviceId), 0) : 0)
  const hematPrevRp = $derived(dash ? dash.devices.reduce((sum, d) => sum + (d.prevMonthHematKwh ?? 0) * rateOf(d.deviceId), 0) : 0)
  const pickMetric = (s: GroupDay, k: StatKey, rate: number) => k === 'pv' ? s.pvKwh : k === 'load' ? s.loadKwh : k === 'grid' ? s.gridImportKwh : k === 'hematRp' ? s.hematKwh * rate : s.hematKwh
  const prevMonthIdx = $derived(chartMonth.slice(5, 7) === '01' ? 11 : Number(chartMonth.slice(5, 7)) - 2)
  const cmpCards = $derived(dash ? [
    { key: 'pv' as StatKey, label: 'PV', tone: '#eab308', now: dash.totals.pvMonthKwh, prev: dash.totals.pvPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.pvKwh) },
    { key: 'load' as StatKey, label: L('Beban', 'Load'), tone: 'var(--grid)', now: dash.totals.loadMonthKwh, prev: dash.totals.loadPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.loadKwh) },
    { key: 'grid' as StatKey, label: L('Impor PLN', 'Grid import'), tone: '#38bdf8', now: dash.totals.gridMonthKwh, prev: dash.totals.gridPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.gridImportKwh) },
    { key: 'hemat' as StatKey, label: L('Hemat', 'Savings'), tone: 'var(--tosca)', now: dash.totals.hematMonthKwh, prev: dash.totals.hematPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.hematKwh) },
    { key: 'hematRp' as StatKey, label: L('Hemat (Rp)', 'Savings (Rp)'), tone: '#22c55e', now: hematMonthRp, prev: hematPrevRp, spark: (dash.seriesMtd ?? []).map((s) => s.hematKwh) },
  ] : [])
  const selLabel = $derived(cmpCards.find((c) => c.key === selStat)?.label ?? '')
  const chartMonthLabel = $derived(new Intl.DateTimeFormat(langNow === 'id' ? 'id-ID' : 'en-US', { month: 'long', year: 'numeric' }).format(new Date(chartMonth + '-02T00:00:00Z')))
  const chartTraces: any[] = $derived(dash ? dash.devices.map((d, di) => {
    const days = dash.seriesByDevice?.find((s) => s.deviceId === d.deviceId)?.days ?? []
    const rate = rateOf(d.deviceId)
    const total = days.reduce((a, s) => a + pickMetric(s, selStat, rate), 0)
    const dayFmt = new Intl.DateTimeFormat(langNow === 'id' ? 'id-ID' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' })
    const isRp = selStat === 'hematRp'
    return {
      x: days.map((s) => String(Number(s.day.slice(8)))),
      y: days.map((s) => pickMetric(s, selStat, rate)),
      text: days.map((s) => dayFmt.format(new Date(`${s.day}T12:00:00`))),
      textposition: 'none',
      hovertemplate: isRp ? `%{text}<br>${d.name}: Rp %{y:.0f}<extra></extra>` : `%{text}<br>${d.name}: %{y:.1f} kWh<extra></extra>`,
      name: isRp ? `${d.name} · ${fmtRp(total)}` : `${d.name} · ${fmtKwh(total)} kWh`,
      type: 'bar',
      marker: { color: DEVICE_COLORS[di % DEVICE_COLORS.length], opacity: 0.9 },
    }
  }) : [])

  function pickGroup(id: string) {
    menuGroupId = null
    if (active === id) groupMin = !groupMin
    else { active = id; groupMin = false }
  }

  const CARD = 'bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm'
  const CARD_HEADER =
    '@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6'
  const BTN_BASE =
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*=\'size-\'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive'
  const BTN_PRIMARY = `${BTN_BASE} bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]`
  const BTN_OUTLINE = `${BTN_BASE} border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white`
  const BTN_DESTRUCTIVE = `${BTN_BASE} bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/40`
  const INPUT_BASE =
    'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive'
  const SELECT_CLS =
    'h-9 rounded-full border border-border bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]'
</script>

{#snippet pctChip(nowV: number, prevV: number)}
  {@const v = prevV > 0 ? ((nowV - prevV) / prevV) * 100 : null}
  {#if v === null}
    <span class="inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-muted-foreground">-</span>
  {:else}
    {@const up = v >= 0}
    <span class={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-card/60 px-2.5 py-0.5 text-[12px] font-semibold ${up ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
      <span class="text-[9px] leading-none">{up ? '▲' : '▼'}</span>{Math.abs(v).toFixed(0)}%
    </span>
  {/if}
{/snippet}

{#snippet saveIcon()}
  <Save class="h-4 w-4" />
{/snippet}

<div class="space-y-4">
  {#if showGroupIsland && !devicesClosed && groups.length > 0}
    <div class="fade-up pointer-events-none fixed inset-x-0 top-[calc(var(--stick-offset,72px)+8px)] z-50 flex justify-center">
      <div class="pointer-events-auto flex max-w-[92vw] items-center gap-1 overflow-x-auto rounded-full border border-border bg-card/85 p-1 shadow-lg backdrop-blur-md [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {#each groups as g (g.id)}
          <button type="button" aria-pressed={active === g.id} onclick={() => pickGroup(g.id)} class={`shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${active === g.id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>{g.name}</button>
        {/each}
        <span aria-hidden="true" class="h-5 w-px shrink-0 bg-border"></span>
        <button type="button" onclick={() => { showAddDev = true }} class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"><Plus class="h-3.5 w-3.5" />{L('Tambah perangkat', 'Add device')}</button>
      </div>
    </div>
  {/if}
  <!-- Baris grup: kartu bergambar rumah + kartu grup baru, scroll menyamping bila melebihi lebar. -->
  <div>
    {#if !devicesClosed}
      <div class="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]">
        {#each groups as g (g.id)}
          <div
            role="button" tabindex="0" aria-pressed={active === g.id} aria-expanded={active === g.id ? !groupMin : undefined} aria-label={g.name}
            title={active === g.id ? (groupMin ? L('Klik untuk membuka perangkat', 'Click to show devices') : L('Klik lagi untuk menutup perangkat', 'Click again to hide devices')) : L('Buka perangkat grup ini', "Show this group's devices")}
            onclick={() => pickGroup(g.id)}
            onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickGroup(g.id) } }}
            class="group relative aspect-[4/3] w-[260px] shrink-0 cursor-pointer overflow-hidden rounded-[12px] text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] sm:w-[300px]"
            style="background:#005bab"
          >
            <img src={g.imageUrl || '/flow/house.png'} alt="" class="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
            <span class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 pt-10">
              <span class="block truncate text-sm font-semibold text-white">{g.name}</span>
              <span class="block text-[11px] text-white/75">{g.members} {L('perangkat', 'devices')}</span>
            </span>
            <button
              type="button" aria-label={L('Opsi grup', 'Group options')} aria-haspopup="menu" aria-expanded={menuGroupId === g.id}
              onclick={(e) => { e.stopPropagation(); menuGroupId = menuGroupId === g.id ? null : g.id }}
              class="absolute right-2 top-2 z-20 grid h-8 w-8 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <MoreHorizontal class="h-4 w-4" />
            </button>
            {#if menuGroupId === g.id}
              <div role="menu" class="absolute right-2 top-11 z-20 w-44 rounded-xl border border-border bg-card/80 p-1 text-foreground shadow-xl backdrop-blur-md" onclick={(e) => e.stopPropagation()}>
                <button
                  type="button" role="menuitem" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-muted"
                  onclick={() => { menuGroupId = null; imgGroup = { id: g.id, name: g.name }; imgDraft = g.imageUrl ?? '' }}
                >
                  <ImagePlus class="h-4 w-4" />{L('Ganti gambar', 'Change image')}
                </button>
                <button
                  type="button" role="menuitem" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-destructive hover:bg-destructive/10"
                  onclick={() => { menuGroupId = null; deleteTarget = { id: g.id, name: g.name }; showDeleteConfirm = true }}
                >
                  <Trash2 class="h-4 w-4" />{L('Hapus grup', 'Delete group')}
                </button>
              </div>
            {/if}
          </div>
        {/each}
        <button
          type="button" onclick={() => { showNewGroup = true }}
          class="flex aspect-[4/3] w-[260px] shrink-0 flex-col items-center justify-center gap-1 rounded-[12px] border-2 border-dashed border-border text-muted-foreground transition hover:border-foreground/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] sm:w-[300px]"
        >
          <Plus class="h-6 w-6" />
          <span class="text-sm font-medium">{L('grup baru', 'new group')}</span>
        </button>
      </div>
      {#if groups.length === 0 && !showNewGroup}
        <p class="mt-2 text-xs text-muted-foreground">{L('Belum ada grup — buat satu untuk menggabungkan banyak inverter.', 'No groups yet — create one to combine inverters.')}</p>
      {/if}
    {/if}
  </div>

  {#if dash}
    <!-- Baris perangkat grup: kartu tegak bergambar perangkat + kartu tambah perangkat. -->
    {#if !devicesClosed && !groupMin}
      <div class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {#each dash.devices as d (d.deviceId)}
          {@const vd = visible.find((x) => x.id === d.deviceId)}
          <div
            aria-label={d.name}
            class="group relative flex aspect-[3/4] flex-col overflow-hidden rounded-[12px] border border-border bg-card text-left transition hover:border-foreground/40"
          >
            <div class="relative flex-1 overflow-hidden" style={`background:${vd?.imageUrl ? '#111111' : '#1e293b'}`}>
              {#if vd?.imageUrl}
                <img src={vd.imageUrl} alt="" referrerpolicy="no-referrer" class="absolute inset-0 h-full w-full object-cover" />
              {:else}
                <div class="flex h-full items-center justify-center">
                  <Zap class={`h-10 w-10 text-white/60 ${d.status === 'online' ? '' : 'opacity-50'}`} />
                </div>
              {/if}
              <button
                type="button" aria-label={L('Opsi perangkat', 'Device options')} aria-haspopup="menu" aria-expanded={menuDevId === d.deviceId}
                onclick={(e) => { e.stopPropagation(); menuDevId = menuDevId === d.deviceId ? null : d.deviceId }}
                class="absolute right-2 top-2 z-10 grid h-7 w-7 place-items-center rounded-full bg-black/55 text-white transition hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <MoreHorizontal class="h-4 w-4" />
              </button>
              {#if menuDevId === d.deviceId}
                <div role="menu" class="absolute right-2 top-11 z-20 w-44 rounded-xl border border-border bg-card/80 p-1 text-foreground shadow-xl backdrop-blur-md">
                  <button
                    type="button" role="menuitem" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-muted"
                    onclick={() => { menuDevId = null; setSelectedDeviceId(d.deviceId); setView('dashboard') }}
                  >
                    <Eye class="h-4 w-4" />{L('Lihat data', 'View data')}
                  </button>
                  <button
                    type="button" role="menuitem" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-destructive hover:bg-destructive/10"
                    onclick={() => { menuDevId = null; void act({ action: 'remove-device', groupId: dash.group.id, deviceId: d.deviceId }, L('Dikeluarkan dari grup', 'Removed')) }}
                  >
                    <Trash2 class="h-4 w-4" />{L('Hapus dari grup', 'Remove from group')}
                  </button>
                </div>
              {/if}
            </div>
            <div class="border-t border-border bg-card p-3 text-foreground">
              <div class="flex items-center gap-1.5">
                <span class={`h-1.5 w-1.5 shrink-0 rounded-full ${d.status === 'online' ? 'bg-emerald-400' : 'bg-muted-foreground/40'}`}></span>
                <span class="min-w-0 flex-1 truncate text-[13px] font-semibold" title={d.name}>{d.name}</span>
                {#if vd?.owner?.name}<span class="max-w-[5rem] shrink-0 truncate text-[10px] font-medium capitalize text-muted-foreground">{vd.owner.name}</span>{/if}
              </div>
              <div class="truncate text-[11px] text-muted-foreground" title={vd?.location ?? undefined}>{vd?.location ?? '-'}</div>
              <div class="mt-0.5 truncate text-[10px] text-muted-foreground">PV {fmtKwh(d.today.pvKwh)} kWh · {L('hemat bkn', 'mo. savings')} {fmtKwh(d.monthHematKwh)} kWh</div>
            </div>
          </div>
        {/each}
        <button
          type="button" onclick={() => { showAddDev = true }}
          class="flex aspect-[3/4] flex-col items-center justify-center gap-1 rounded-[12px] border-2 border-dashed border-border text-muted-foreground transition hover:border-foreground/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
        >
          <Plus class="h-6 w-6" />
          <span class="px-2 text-center text-sm font-medium">{L('tambah baru', 'add new')}</span>
        </button>
      </div>
    {/if}

    <!-- Bar kontrol atas: pemilih grup di kiri, pemilih bulan di kanan. -->
    <div class="mt-4 mb-3 flex flex-wrap items-center gap-2">
      <select
        aria-label={L('Pilih grup', 'Select group')}
        value={active ?? ''}
        onchange={(e) => { active = e.currentTarget.value || null }}
        class={`${SELECT_CLS} w-56`}
      >
        {#if !groups.length}<option value="" disabled>{L('Pilih grup', 'Select group')}</option>{/if}
        {#each groups as g (g.id)}<option value={g.id}>{g.name}</option>{/each}
      </select>
      <div class="ml-auto flex items-center gap-2">
        <select aria-label={L('Bulan', 'Month')} bind:value={chartMonth} class={`${SELECT_CLS} w-44`}>
          {#each monthsBack(13) as m (m)}
            <option value={m}>{new Intl.DateTimeFormat(langNow === 'id' ? 'id-ID' : 'en-US', { month: 'long', year: 'numeric' }).format(new Date(m + '-02T00:00:00Z'))}</option>
          {/each}
        </select>
      </div>
    </div>

    <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
      {#each cmpCards as c (c.key)}
        {@const cardActive = selStat === c.key}
        {@const isRp = c.key === 'hematRp'}
        <button
          type="button" aria-pressed={cardActive} onclick={() => { selStat = c.key }}
          class={`pb-card group relative overflow-hidden p-5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${cardActive ? 'ring-1 ring-energy/50' : ''}`}
        >
          <div class="pointer-events-none absolute right-5 top-5 opacity-90 transition-opacity group-hover:opacity-100" aria-hidden="true">
            <Sparkline data={c.spark} color={c.tone} width={96} height={44} />
          </div>
          <div class="relative z-10 flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
            <span class="h-1.5 w-1.5 shrink-0 rounded-full" style={`background:${c.tone}`}></span>{c.label}
          </div>
          <div class="stat-num relative z-10 mt-3 flex items-baseline gap-2 whitespace-nowrap font-bold leading-none tracking-tight text-[40px]" style={`color:${isRp ? '#22c55e' : 'var(--foreground)'}`}>
            {#if isRp}
              <span class="text-[16px] font-bold leading-none text-muted-foreground">Rp</span>{fmtRp(c.now).replace(/^Rp /, '')}
            {:else}
              {fmtKwh(c.now)}<span class="text-[14px] font-normal text-muted-foreground">kWh</span>
            {/if}
          </div>
          <div class="relative z-10 mt-2.5 flex items-center justify-between gap-3">
            <div class="text-[13px] text-muted-foreground">{L('vs', 'vs')} {isRp ? fmtRp(c.prev) : `${fmtKwh(c.prev)} kWh`} · {MONTH_SHORT[langNow][prevMonthIdx]}</div>
            {@render pctChip(c.now, c.prev)}
          </div>
        </button>
      {/each}
    </div>

    <div data-slot="card" class={CARD}>
      <div data-slot="card-header" class={`${CARD_HEADER} pb-0`}>
        <div data-slot="card-title" class="leading-none font-semibold text-sm">{selLabel} — {chartMonthLabel} {L('per inverter', 'per inverter')}</div>
      </div>
      <div data-slot="card-content" class="px-6">
        <PlotlyChart data={chartTraces} layout={{ barmode: 'group' }} style="height:260px;width:100%" />
      </div>
    </div>
  {/if}

  <!-- Popup card tambah grup -->
  {#if showNewGroup}
    <div
      use:portal
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L('Grup baru', 'New group')}
      onclick={(e) => { if (e.target === e.currentTarget) { showNewGroup = false; name = '' } }}
    >
      <div class="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
        <h3 class="text-base font-bold">{L('Grup baru', 'New group')}</h3>
        <p class="mt-1 text-xs leading-snug text-muted-foreground">{L('Gabungkan beberapa inverter dalam satu grup untuk melihat totalnya bersama.', 'Combine several inverters into one group to see their combined totals.')}</p>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          autofocus class={`${INPUT_BASE} mt-4 h-11 rounded-xl`} placeholder={L('Nama grup baru', 'New group name')} bind:value={name}
          onkeydown={(e) => { if (e.key === 'Enter') void createGroup(); if (e.key === 'Escape') { showNewGroup = false; name = '' } }}
        />
        <div class="mt-4 flex gap-2">
          <button type="button" class={`${BTN_OUTLINE} h-10 flex-1 rounded-xl`} onclick={() => { showNewGroup = false; name = '' }}>{L('Batal', 'Cancel')}</button>
          <button type="button" class={`${BTN_PRIMARY} h-10 flex-1 rounded-xl`} disabled={!name.trim()} onclick={() => void createGroup()}>
            <Plus class="h-3.5 w-3.5" /> {L('Buat', 'Create')}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- Popup card tambah perangkat ke grup aktif. -->
  {#if dash && showAddDev}
    <div
      use:portal
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L('Tambahkan perangkat', 'Add device')}
      onclick={(e) => { if (e.target === e.currentTarget) { showAddDev = false; addDev = 'none' } }}
    >
      <div class="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
        <h3 class="text-base font-bold">{L('Tambahkan perangkat', 'Add device')}</h3>
        <p class="mt-1 truncate text-xs leading-snug text-muted-foreground">{dash.group.name}</p>
        <div class="mt-4">
          <select bind:value={addDev} class="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]">
            <option value="none">{L('Pilih perangkat…', 'Pick a device…')}</option>
            {#each visible as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
          </select>
        </div>
        <div class="mt-4 flex gap-2">
          <button type="button" class={`${BTN_OUTLINE} h-10 flex-1 rounded-xl`} onclick={() => { showAddDev = false; addDev = 'none' }}>{L('Batal', 'Cancel')}</button>
          <button
            type="button" class={`${BTN_PRIMARY} h-10 flex-1 rounded-xl`} disabled={addDev === 'none'}
            onclick={async () => { await act({ action: 'add-device', groupId: dash.group.id, deviceId: addDev }, L('Ditambahkan', 'Added')); addDev = 'none'; showAddDev = false }}
          >
            <Plus class="h-3.5 w-3.5" /> {L('Masukkan ke grup', 'Add to group')}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <!-- Popup card ganti gambar grup -->
  {#if imgGroup}
    <div
      use:portal
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L('Ganti gambar grup', 'Change group image')}
      onclick={(e) => { if (e.target === e.currentTarget) imgGroup = null }}
    >
      <div class="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
        <h3 class="text-base font-bold">{L('Ganti gambar grup', 'Change group image')}</h3>
        <p class="mt-1 truncate text-xs leading-snug text-muted-foreground">{imgGroup.name}</p>
        <div class="mt-4 overflow-hidden rounded-[12px] border border-border" style="background:#005bab">
          {#if imgDraft.trim()}
            <img src={imgDraft.trim()} alt="" class="h-36 w-full object-cover" />
          {:else}
            <div class="grid h-36 w-full place-items-center" aria-hidden="true">
              <ImagePlus class="h-10 w-10 text-white/70" />
            </div>
          {/if}
        </div>
        <!-- svelte-ignore a11y_autofocus -->
        <input
          autofocus class={`${INPUT_BASE} mt-3 h-11 rounded-xl`} placeholder={L('URL gambar (kosongkan untuk gambar bawaan)', 'Image URL (leave empty for the default image)')} bind:value={imgDraft}
          onkeydown={(e) => { if (e.key === 'Enter') void saveGroupImage(); if (e.key === 'Escape') imgGroup = null }}
        />
        <div class="mt-4 flex gap-2">
          <button type="button" class={`${BTN_OUTLINE} h-10 flex-1 rounded-xl`} onclick={() => { imgGroup = null }}>{L('Batal', 'Cancel')}</button>
          <ActionButton size="lg" className="flex-1" icon={saveIcon} labels={{ pending: L('Menyimpan', 'Saving'), success: L('Tersimpan', 'Saved'), error: L('Coba lagi', 'Try again') }} action={async () => { if (await saveGroupImage() === false) throw new Error('save failed') }}>{L('Simpan', 'Save')}</ActionButton>
        </div>
      </div>
    </div>
  {/if}

  <!-- Konfirmasi hapus grup -->
  {#if deleteTarget && showDeleteConfirm}
    <div
      use:portal
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L('Hapus grup', 'Delete group')}
      onclick={(e) => { if (e.target === e.currentTarget) { showDeleteConfirm = false; deleteTarget = null } }}
    >
      <div class="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
        <h3 class="text-base font-bold">{L('Hapus grup ini?', 'Delete this group?')}</h3>
        <p class="mt-1 text-xs leading-snug text-muted-foreground">
          {L(`Grup "${deleteTarget.name}" akan dihapus beserta keanggotaan perangkatnya. Perangkatnya sendiri tidak terhapus. Tindakan ini tidak bisa dibatalkan.`, `Group "${deleteTarget.name}" will be deleted along with its device memberships. The devices themselves are not deleted. This cannot be undone.`)}
        </p>
        <div class="mt-4 flex gap-2">
          <button type="button" class={`${BTN_OUTLINE} h-10 flex-1 rounded-xl`} onclick={() => { showDeleteConfirm = false; deleteTarget = null }}>{L('Batal', 'Cancel')}</button>
          <button
            type="button" class={`${BTN_DESTRUCTIVE} h-10 flex-1 rounded-xl`}
            onclick={async () => { const gid = deleteTarget.id; showDeleteConfirm = false; deleteTarget = null; await act({ action: 'delete', groupId: gid }, L('Grup dihapus', 'Group deleted')) }}
          >
            <Trash2 class="h-3.5 w-3.5" /> {L('Hapus grup', 'Delete group')}
          </button>
        </div>
      </div>
    </div>
  {/if}
</div>
