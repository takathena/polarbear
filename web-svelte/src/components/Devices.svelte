<script lang="ts">
  // Devices view — port devices.tsx: cards grid + detail sheet (live stats, token reveal,
  // writable settings 2 seksi DR-24 incl. 428 confirm, register map, foto inverter).
  // Store-driven; `lang` prop optional (mirror React DevicesView({lang}), fallback store $lang).
  import {
    RadioTower, MapPin, User, BatteryMedium, Sun, Home, Thermometer, KeyRound, Copy, Check,
    AlertTriangle, ChevronDown, Lock, Eye, EyeOff, RefreshCw, History,
    Zap, Activity, BatteryCharging, Leaf, Save, X,
  } from 'lucide-svelte'
  import {
    session, devices, profiles, refreshTick, lang as langStore,
    setSelectedDeviceId, bumpRefresh,
  } from '../lib/store'
  import { t, DICT, type DictKey } from '../lib/i18n'
  import {
    pbGet, pbPost, fmtW, fmtPct, timeAgo, daysUntil, fmtDate, fmtRp,
    type DeviceRow, type ProfileWritable, type Lang,
  } from '../lib/pb'
  import { toast } from '../lib/toast'
  import { cn } from '../lib/utils'
  // assumed cross-imports (viz diport terpisah): props sama persis dengan viz.tsx React.
  import EnergyFlow from './EnergyFlow.svelte' // {online,pvW,loadW,battW,soc,gridW,lastSeenAt}
  import SocRing from './SocRing.svelte' // {soc,size?,stroke?,label?}
  import Meter from './Meter.svelte' // {pct,color?,height?}

  type SettingValue = string | number | boolean
  type CmdRow = {
    id: string; label: string; value: number; status: string
    oldShown?: string | null; resultDetail?: string | null; createdAt?: string; resultAt?: string | null
  }
  type Live = NonNullable<DeviceRow['latest']>

  let { lang: langProp }: { lang?: Lang } = $props()
  const effectiveLang = $derived<Lang>(langProp ?? $langStore)
  const langIsId = $derived(effectiveLang === 'id')

  const isOwner = $derived($session?.role === 'admin')
  const visible = $derived($devices.filter((d) => isOwner || d.owner?.id === $session?.id))
  const onlineCount = $derived(visible.filter((d) => d.status === 'online').length)

  let openId = $state<string | null>(null)
  let statusFilter = $state<'up' | 'offline' | null>(null)
  const shown = $derived(
    visible.filter((d) =>
      statusFilter === 'up' ? d.status === 'online' : statusFilter === 'offline' ? d.status !== 'online' : true,
    ),
  )

  const openDevice = $derived(visible.find((d) => d.id === openId) ?? null)
  const openProfile = $derived(openDevice ? ($profiles.find((p) => p.key === openDevice.profileKey) ?? null) : null)
  const openSub = $derived(openDevice?.subscription ?? null)
  const openDaysLeft = $derived(openSub ? (openSub.daysLeft ?? daysUntil(openSub.expiresAt)) : null)
  const planLabel = $derived.by(() => {
    if (!openSub) return ''
    const p = openSub.plan
    const key = p.toLowerCase() === 'trial' ? 'planTrial' : p.toLowerCase() === 'custom' ? 'planCustom' : `plan${p.toUpperCase()}`
    return key in DICT ? t(effectiveLang, key as DictKey) : p
  })
  const commonWritable = $derived(openProfile?.writable.filter((w) => !w.danger) ?? [])
  const dangerWritable = $derived(openProfile?.writable.filter((w) => w.danger) ?? [])

  // --- detail state (hanya satu sheet terbuka dalam satu waktu, sama seperti React) ---
  let live = $state<Live | null>(null)
  let imgDraft = $state('')
  let imgStatus = $state<'idle' | 'pending' | 'success' | 'error'>('idle')
  let revealed = $state<string | null>(null)
  let tokenBusy = $state(false)
  let copyOk = $state(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  let values = $state<Record<string, SettingValue>>({})
  let drafts = $state<Record<string, SettingValue>>({})
  let syncedAt = $state<string | null>(null)
  let pending = $state<CmdRow[]>([])
  let recent = $state<CmdRow[]>([])
  let confirmSpec = $state<{ w: ProfileWritable; v: SettingValue } | null>(null)
  let wsBusy = $state(false)
  let historyOpen = $state(false)
  let regMapOpen = $state(false)
  let seenDeviceId: string | null = null

  // native equivalents of shadcn Button/Input/SelectTrigger (classes verbatim dari ui/button.tsx, ui/input.tsx, ui/select.tsx)
  const btnBase =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background [&_svg:not([class*='size-'])]:size-4 shrink-0"
  const btnDefault = `${btnBase} bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]`
  const btnOutline =
    `${btnBase} border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:hover:bg-white/10 dark:hover:text-white`
  const btnGhost = `${btnBase} bg-transparent hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]`
  const inputCls =
    'border-input placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 flex h-8 min-w-0 rounded-full border bg-transparent px-3 py-1 text-xs shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50'
  const selectCls =
    'border-input dark:bg-input/30 flex h-8 items-center justify-between gap-2 rounded-full border bg-transparent px-3 py-1 text-xs whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50'

  // Nilai register TOU disimpan sebagai angka HHMM (mis. 1730 = 17:30).
  function hhmmToTime(n: number): string {
    if (!Number.isFinite(n)) return ''
    const h = Math.floor(n / 100) % 24
    const m = n % 100
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }
  function timeToHhmm(s: string): number {
    const [h, m] = s.split(':').map(Number)
    if (!Number.isFinite(h) || !Number.isFinite(m)) return 0
    return h * 100 + m
  }
  function flagMaskOf(w: ProfileWritable): number {
    return (w.flags ?? []).reduce((a, f) => a | (1 << f.bit), 0)
  }
  function flagCombosOf(w: ProfileWritable) {
    const flags = w.flags ?? []
    return flags.length
      ? Array.from({ length: 1 << flags.length }, (_, i) => {
          const bits = flags.reduce((acc, f, idx) => acc | (((i >> idx) & 1) ? (1 << f.bit) : 0), 0)
          const label = i === 0 ? 'Off' : flags.filter((_, idx) => (i >> idx) & 1).map((f) => f.label).join(' + ')
          return { bits, label }
        })
      : []
  }
  function statusInfo(s: string): [DictKey, string] {
    const map: Record<string, [DictKey, string]> = {
      pending: ['cmdStatusPending', 'text-muted-foreground'],
      sent: ['cmdStatusSent', 'text-foreground'],
      ack_ok: ['cmdStatusAckOk', 'text-foreground'],
      ack_fail: ['cmdStatusAckFail', 'text-destructive'],
      expired: ['cmdStatusExpired', 'text-muted-foreground'],
    }
    return map[s] ?? ['cmdStatusPending', 'text-muted-foreground']
  }

  function setDraft(id: string, v: SettingValue) {
    drafts = { ...drafts, [id]: v }
  }
  function openDetail(id: string) {
    openId = id
    setSelectedDeviceId(id)
  }
  function closeDetail() {
    openId = null
    confirmSpec = null
  }

  async function reloadSettings() {
    const d = openDevice
    if (!d) return
    try {
      const data = await pbGet<{ values: Record<string, SettingValue>; syncedAt: string | null; pending: CmdRow[]; recent: CmdRow[] }>(
        `/api/device-settings?deviceId=${d.id}`,
      )
      const prev = values
      values = data.values ?? {}
      syncedAt = data.syncedAt ?? null
      pending = data.pending ?? []
      recent = data.recent ?? []
      // mirror SettingRow useEffect([value]): draft hanya ikut berubah saat nilai server-nya berubah
      const next = { ...drafts }
      for (const [k, v] of Object.entries(values)) {
        if (prev[k] !== v) next[k] = v
      }
      drafts = next
    } catch {}
  }

  // reset state detail saat perangkat berganti (React: DeviceDetail remount per device)
  $effect(() => {
    const d = openDevice
    if (!d) {
      seenDeviceId = null
      return
    }
    if (seenDeviceId === d.id) return
    seenDeviceId = d.id
    live = d.latest ?? null
    imgDraft = d.imageUrl ?? ''
    imgStatus = 'idle'
    revealed = null
    copyOk = false
    values = {}
    drafts = {}
    syncedAt = null
    pending = []
    recent = []
    confirmSpec = null
    historyOpen = false
    regMapOpen = false
    void reloadSettings()
  })

  // live stats segar tiap refreshTick (React DeviceDetail useEffect [open, device.id, refreshTick])
  const openDeviceId = $derived(openDevice?.id ?? null)
  $effect(() => {
    void $refreshTick
    const id = openDeviceId
    if (!id) return
    let alive = true
    pbGet<{ devices: DeviceRow[] }>('/api/devices')
      .then((res) => {
        if (!alive) return
        const me = res.devices.find((x) => x.id === id)
        if (me) live = me.latest ?? null
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  })

  // Esc menutup (confirm dulu, lalu sheet) — pengganti Radix Sheet/AlertDialog
  $effect(() => {
    if (!openDevice) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirmSpec) confirmSpec = null
      else closeDetail()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function sendSetting(w: ProfileWritable, v: SettingValue, confirmDanger = false) {
    const d = openDevice
    if (!d) return
    wsBusy = true
    try {
      await pbPost('/api/settings', { deviceId: d.id, key: w.id, value: v, confirmDanger })
      toast.success(t(effectiveLang, 'appliedQueued'))
      void reloadSettings()
      bumpRefresh()
    } catch (e) {
      const err = e as { status?: number; data?: { detail?: string } }
      const st = err?.status
      if (st === 428) {
        confirmSpec = { w, v }
      } else if (st === 429) {
        toast.error(t(effectiveLang, 'rateLimitedMsg'))
      } else if (st === 409) {
        toast.error(t(effectiveLang, 'queueBusyMsg'))
      } else if (st === 400) {
        toast.error(`${t(effectiveLang, 'outOfRangeMsg')}${err?.data?.detail ? `: ${err.data.detail}` : ''}`)
      } else {
        toast.error(`${st ?? (langIsId ? 'Gagal mengirim perintah' : 'Failed to send command')}`)
      }
    } finally {
      wsBusy = false
    }
  }

  async function copyRevealed() {
    if (!revealed) return
    try {
      await navigator.clipboard.writeText(revealed)
      copyOk = true
      toast.success(t(effectiveLang, 'copied'))
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => (copyOk = false), 1600)
    } catch {
      toast.error('Clipboard unavailable')
    }
  }

  async function revealToken() {
    const d = openDevice
    if (!d) return
    tokenBusy = true
    try {
      const r = await pbPost<{ token: string }>('/api/admin', { action: 'reveal-token', deviceId: d.id })
      revealed = r.token
    } catch {
      toast.error('Failed')
    } finally {
      tokenBusy = false
    }
  }
  async function regenToken() {
    const d = openDevice
    if (!d) return
    if (!window.confirm(langIsId ? 'Ganti token? Token lama langsung tidak berlaku.' : 'Regenerate token? The old token is revoked immediately.')) return
    tokenBusy = true
    try {
      const r = await pbPost<{ token: string }>('/api/admin', { action: 'regenerate-token', deviceId: d.id })
      revealed = r.token
      toast.info(t(effectiveLang, 'tokenRegenerated')) // toast.ts tak punya .warning (React sonner punya)
    } catch {
      toast.error('Failed')
    } finally {
      tokenBusy = false
    }
  }

  async function saveImage(): Promise<boolean> {
    const d = openDevice
    if (!d) return false
    imgStatus = 'pending'
    try {
      await pbPost('/api/device-image', { deviceId: d.id, imageUrl: imgDraft.trim() })
      toast.success(langIsId ? 'Foto diperbarui' : 'Photo updated')
      imgStatus = 'success'
      bumpRefresh()
      closeDetail()
      return true
    } catch (e) {
      imgStatus = 'error'
      toast.error((e as { data?: { error?: string } }).data?.error ?? 'Gagal')
      setTimeout(() => {
        if (imgStatus === 'error') imgStatus = 'idle'
      }, 2000)
      return false
    }
  }
</script>

{#snippet badge(text: string, extra: string)}
  <span
    class={cn(
      'inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 gap-1 transition-[color,box-shadow] overflow-hidden border-border text-foreground hover:bg-accent',
      extra,
    )}
  >{text}</span>
{/snippet}

{#snippet statusChip(s: string)}
  {@const info = statusInfo(s)}
  {@render badge(t(effectiveLang, info[0]), cn('rounded-full text-[9px]', info[1]))}
{/snippet}

{#snippet daysRing(days: number)}
  {@const total = 180}
  {@const pct = Math.max(0, Math.min(1, days / total))}
  {@const r = 15}
  {@const circ = 2 * Math.PI * r}
  <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden="true">
    <circle cx="19" cy="19" r={r} fill="none" stroke="var(--muted)" stroke-width="3.5" />
    <circle
      cx="19" cy="19" r={r} fill="none" stroke="currentColor" stroke-width="3.5"
      stroke-dasharray={circ} stroke-dashoffset={circ * (1 - pct)}
      stroke-linecap="round" transform="rotate(-90 19 19)"
    />
    <text x="19" y="22" text-anchor="middle" font-size="10" font-weight="600" fill="currentColor">{days}</text>
  </svg>
{/snippet}

<!-- Ilustrasi inverter untuk panel kiri kartu device (pengganti foto produk). React: InverterArt export — di sini snippet internal. -->
{#snippet inverterArt(soc: number, online: boolean)}
  {@const bars = Math.round(Math.min(100, Math.max(0, soc)) / 25)}
  <svg viewBox="0 0 150 170" class="h-auto w-full" aria-hidden="true">
    <rect x="38" y="20" width="74" height="120" rx="10" fill="rgba(255,255,255,0.10)" stroke="rgba(255,255,255,0.55)" stroke-width="2" />
    <rect x="52" y="36" width="46" height="36" rx="4" fill="rgba(2,6,23,0.55)" stroke="rgba(255,255,255,0.35)" />
    <path d="M79 41 L68 58 H74 L70 68 L83 51 H77 Z" fill="#fbbf24" />
    {#each [0, 1, 2, 3] as i}
      <rect x={56 + i * 11} y="82" width="7" height="10" rx="1.5" fill={i < bars ? '#38bdf8' : 'rgba(255,255,255,0.25)'} />
    {/each}
    <circle cx="60" cy="106" r="4" fill={online ? '#34d399' : '#94a3b8'} />
    <circle cx="60" cy="106" r="7.5" fill="none" stroke={online ? '#34d399' : '#94a3b8'} stroke-opacity="0.5" />
    {#each [116, 123, 130] as y}
      <line x1="54" y1={y} x2="96" y2={y} stroke="rgba(255,255,255,0.30)" stroke-width="3" stroke-linecap="round" />
    {/each}
    <rect x="56" y="140" width="12" height="8" rx="2" fill="rgba(255,255,255,0.45)" />
    <rect x="82" y="140" width="12" height="8" rx="2" fill="rgba(255,255,255,0.45)" />
  </svg>
{/snippet}

{#snippet settingRow(w: ProfileWritable)}
  {@const value = values[w.id]}
  {@const draft = drafts[w.id] ?? ''}
  {@const changed = String(draft) !== String(value ?? '')}
  {@const emptyDraft = draft === ''}
  {@const flagMask = flagMaskOf(w)}
  {@const currentNum = Number(draft) || 0}
  {@const currentBits = currentNum & flagMask}
  {@const flagCombos = flagCombosOf(w)}
  {@const selectedChoice = w.choices?.find((c) => String(c.value) === String(draft))}
  <div class="flex items-center justify-between gap-3 py-1">
    <div class="min-w-0">
      <div class="flex items-center gap-1.5 text-sm">
        <span class="truncate">{w.label}</span>
        {#if w.danger}
          <span
            title={w.dangerNote}
            class="inline-flex items-center rounded-full border border-border px-1.5 py-px text-[9px] font-semibold uppercase text-destructive cursor-help shrink-0"
          >{t(effectiveLang, 'dangerSetting')}</span>
        {/if}
      </div>
      {#if w.hint}<div class="mt-0.5 text-[10px] leading-tight text-muted-foreground/80">{w.hint}</div>{/if}
    </div>
    <div class="flex items-center gap-2 shrink-0">
      {#if w.options}
        <select
          class={cn(selectCls, 'w-36')}
          value={String(draft)}
          onchange={(e) => setDraft(w.id, e.currentTarget.value)}
        >
          {#each w.options as o}
            <option value={o} class="bg-popover text-popover-foreground">{o}</option>
          {/each}
        </select>
      {:else if w.choices}
        <select
          class={cn(selectCls, 'w-44')}
          value={selectedChoice ? String(selectedChoice.value) : ''}
          onchange={(e) => setDraft(w.id, Number(e.currentTarget.value))}
        >
          <option value="" class="bg-popover text-popover-foreground">—</option>
          {#each w.choices as c}
            <option value={String(c.value)} class="bg-popover text-popover-foreground">{c.label}</option>
          {/each}
        </select>
      {:else if w.type === 'bool'}
        <input
          type="checkbox"
          class="h-4 w-4 shrink-0 cursor-pointer accent-primary outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          checked={draft === true || draft === 'true'}
          onchange={(e) => setDraft(w.id, e.currentTarget.checked)}
        />
      {:else if w.type === 'time'}
        <input
          type="time"
          class={cn(inputCls, 'w-28')}
          value={emptyDraft ? '' : hhmmToTime(Number(draft))}
          onchange={(e) => setDraft(w.id, timeToHhmm(e.currentTarget.value))}
        />
      {:else if w.type === 'number'}
        <input
          type="number"
          inputmode="numeric"
          class={cn(inputCls, 'w-24 text-right tabular-nums')}
          min={w.min} max={w.max} step={w.step}
          value={emptyDraft ? '' : String(draft)}
          oninput={(e) => setDraft(w.id, e.currentTarget.value === '' ? '' : Number(e.currentTarget.value))}
        />
      {:else if w.type === 'flags' && w.flags}
        <select
          class={cn(selectCls, 'w-36')}
          value={String(currentBits)}
          onchange={(e) => setDraft(w.id, (currentNum & ~flagMask) | Number(e.currentTarget.value))}
        >
          {#each flagCombos as c}
            <option value={String(c.bits)} class="bg-popover text-popover-foreground">{c.label}</option>
          {/each}
        </select>
      {:else}
        <div class="flex items-center gap-2">
          <input
            type="range"
            class="w-24 accent-primary"
            min={w.min ?? 0} max={w.max ?? 100} step={w.step ?? 1}
            value={Number(draft) || w.min || 0}
            oninput={(e) => setDraft(w.id, e.currentTarget.valueAsNumber)}
          />
          <span class="text-xs tabular-nums w-7 text-right">{String(draft)}</span>
        </div>
      {/if}
      <button
        type="button"
        class={cn(changed ? btnDefault : btnOutline, 'rounded-full text-[11px] h-8 px-3')}
        disabled={!changed}
        onclick={() => void sendSetting(w, draft)}
      >{t(effectiveLang, 'applyBtn')}</button>
    </div>
  </div>
{/snippet}

{#if !visible.length}
  <div class="grid place-items-center py-24 text-center">
    <RadioTower class="h-10 w-10 text-muted-foreground/40" />
    <p class="mt-3 text-sm text-muted-foreground">
      {isOwner
        ? (langIsId ? 'Belum ada perangkat — mulai dari Admin → Onboarding.' : 'No devices yet — start from Admin → Onboarding.')
        : (langIsId ? 'Belum ada perangkat yang ditugaskan ke Anda.' : 'No devices assigned to you yet.')}
    </p>
  </div>
{:else}
  <div class="space-y-4 fade-up">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="mt-1 text-xl font-bold tracking-tight">
          {visible.length} {langIsId ? 'perangkat' : 'devices'}
        </h2>
        <p class="mt-0.5 text-[11px] text-muted-foreground">
          {onlineCount} {langIsId ? 'online' : 'online'} · {visible.length - onlineCount} {langIsId ? 'offline' : 'offline'}
        </p>
      </div>
      <select
        class={cn(selectCls, 'h-9 w-fit whitespace-nowrap rounded-full text-sm')}
        value={statusFilter ?? 'all'}
        aria-label={langIsId ? 'Filter status' : 'Status filter'}
        onchange={(e) => {
          const v = e.currentTarget.value
          statusFilter = v === 'all' ? null : (v as 'up' | 'offline')
        }}
      >
        <option value="all" class="bg-popover text-popover-foreground">{langIsId ? 'Semua perangkat' : 'All devices'}</option>
        <option value="up" class="bg-popover text-popover-foreground">{onlineCount} up</option>
        <option value="offline" class="bg-popover text-popover-foreground">{visible.length - onlineCount} offline</option>
      </select>
    </div>

    {#if !shown.length}
      <div class="rounded-[12px] border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        {statusFilter === 'up'
          ? (langIsId ? 'Tidak ada perangkat yang up saat ini.' : 'No up devices right now.')
          : (langIsId ? 'Semua perangkat up, tidak ada yang offline.' : 'All devices are up, none offline.')}
      </div>
    {:else}
      <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {#each shown as d (d.id)}
          {@const expired = d.subscription?.status !== 'active'}
          {@const isOnline = d.status === 'online'}
          {@const prof = $profiles.find((p) => p.key === d.profileKey)}
          {@const lv = d.latest}
          <button type="button" onclick={() => openDetail(d.id)} class="group block h-full w-full text-left">
            <div class={cn('pb-card flex h-full min-h-[228px] overflow-hidden p-0', expired && 'opacity-90')}>
              <div
                class="relative aspect-[2/3] shrink-0 overflow-hidden"
                style={`background: ${d.imageUrl ? '#111111' : '#005bab'}`}
              >
                {#if d.imageUrl}
                  <img src={d.imageUrl} alt="" referrerpolicy="no-referrer" class="absolute inset-0 h-full w-full object-cover" />
                {:else}
                  <div class="flex h-full items-center justify-center p-3">
                    <div class={cn('relative w-full max-w-[132px]', !isOnline && 'opacity-60 saturate-50')}>
                      {@render inverterArt(lv?.soc ?? 0, isOnline)}
                    </div>
                  </div>
                {/if}
                <span
                  role="img"
                  aria-label={isOnline ? t(effectiveLang, 'online') : t(effectiveLang, 'offline')}
                  title={isOnline ? t(effectiveLang, 'online') : t(effectiveLang, 'offline')}
                  class={cn(
                    'absolute left-2.5 top-2.5 z-10 h-3 w-3 rounded-full',
                    isOnline ? 'bg-emerald-400 animate-heartbeat-dot' : 'bg-muted-foreground/60',
                  )}
                />
              </div>

              <div class="flex min-w-0 flex-1 flex-col p-5">
                <div class="my-auto flex flex-col gap-2">
                  <div class="stat-num truncate text-base font-semibold tracking-tight" title={d.name}>{d.name}</div>
                  <p class="flex items-center gap-2 text-[13px] text-muted-foreground">
                    <Zap class="h-4 w-4 shrink-0" />
                    <span class="truncate">{prof ? [prof.vendor, prof.model].filter(Boolean).join(' ') : `Code #${d.serial ?? d.id.slice(0, 8).toUpperCase()}`}</span>
                  </p>
                  <p class="flex items-center gap-2 text-[13px] text-muted-foreground">
                    <User class="h-4 w-4 shrink-0" />
                    <span class="truncate">{d.owner?.name ?? t(effectiveLang, 'unassigned')}</span>
                  </p>
                  <p class="flex items-start gap-2 text-[13px] leading-snug text-muted-foreground">
                    <MapPin class="mt-0.5 h-4 w-4 shrink-0" />
                    <span class="line-clamp-2">{d.location ?? '-'}</span>
                  </p>
                </div>
                <div class={cn(
                  'mt-4 grid grid-cols-3 gap-x-2 gap-y-2 border-t border-border/60 pt-3 text-xs font-medium tabular-nums text-muted-foreground',
                  !isOnline && 'opacity-70',
                )}>
                  <span class="inline-flex items-center gap-1 justify-start" title={`PV: ${lv ? `${fmtW(lv.pvW)} W` : '-'}`}>
                    <Sun class="h-4 w-4 shrink-0" />{lv ? `${fmtW(lv.pvW)} W` : '-'}
                  </span>
                  <span class="inline-flex items-center gap-1 justify-start" title={`${t(effectiveLang, 'grid')}: ${lv ? `${fmtW(Math.max(0, lv.gridW))} W` : '-'}`}>
                    <RadioTower class="h-4 w-4 shrink-0" />{lv ? `${fmtW(Math.max(0, lv.gridW))} W` : '-'}
                  </span>
                  <span class="inline-flex items-center gap-1 justify-start" title={`${t(effectiveLang, 'loadPower')}: ${lv ? `${fmtW(lv.loadW)} W` : '-'}`}>
                    <Home class="h-4 w-4 shrink-0" />{lv ? `${fmtW(lv.loadW)} W` : '-'}
                  </span>
                  <span
                    class="inline-flex items-center gap-1 justify-start"
                    title={`${t(effectiveLang, 'battery')}: ${lv ? `${lv.battW < 0 ? '+' : lv.battW > 0 ? '−' : ''}${fmtW(Math.abs(lv.battW))} W` : '-'}`}
                  >
                    {#if lv && lv.battW < 0}<BatteryCharging class="h-4 w-4 shrink-0" />{:else}<BatteryMedium class="h-4 w-4 shrink-0" />{/if}{lv ? `${lv.battW < 0 ? '+' : lv.battW > 0 ? '−' : ''}${fmtW(Math.abs(lv.battW))} W` : '-'}
                  </span>
                  <span class="inline-flex items-center gap-1 justify-start" title={`SOC: ${lv ? fmtPct(lv.soc) : '-'}`}>
                    <Activity class="h-4 w-4 shrink-0" />{lv ? fmtPct(lv.soc) : '-'}
                  </span>
                  <span class="inline-flex items-center gap-1 justify-start" title={`${t(effectiveLang, 'temp')}: ${lv ? `${lv.tempC.toFixed(1)}°C` : '-'}`}>
                    <Thermometer class="h-4 w-4 shrink-0" />{lv ? `${lv.tempC.toFixed(1)}°C` : '-'}
                  </span>
                </div>
              </div>
            </div>
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

{#if openDevice}
  {@const dev = openDevice}
  {@const profile = openProfile}
  <!-- Sheet (React Radix Sheet side=right sm:max-w-lg) sebagai fixed overlay -->
  <div class="fixed inset-0 z-50">
    <button
      type="button"
      aria-label={t(effectiveLang, 'cancel')}
      class="absolute inset-0 bg-black/50"
      onclick={closeDetail}
    ></button>
    <div
      role="dialog" aria-modal="true"
      class="bg-background absolute inset-y-0 right-0 z-50 flex h-full w-full flex-col gap-4 shadow-lg sm:max-w-lg overflow-y-auto p-0 border-l"
      style="scrollbar-width: thin;"
    >
      <div class="px-5 pt-5 pb-3 border-b flex flex-col gap-1.5">
        <div class="text-foreground font-semibold flex items-center gap-2 text-base pr-8">
          {dev.name}
          {@render badge(dev.status === 'online' ? t(effectiveLang, 'online') : t(effectiveLang, 'offline'), 'rounded-full text-[10px] font-semibold')}
        </div>
        <div class="text-muted-foreground text-xs">
          {profile?.vendor} {profile?.model} · {dev.serial || '—'}
        </div>
        <button
          type="button"
          aria-label="Close"
          class="ring-offset-background focus:ring-ring absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden"
          onclick={closeDetail}
        >
          <X class="size-4" /><span class="sr-only">Close</span>
        </button>
      </div>

      <div class="px-5 py-4 space-y-5">
        {#if live}
          <div class="space-y-3">
            <div class="overflow-hidden rounded-[12px] border border-border/60 bg-muted/20 p-1.5">
              <div class="flex items-center justify-between px-2 pt-1">
                <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold"><Zap class="h-3.5 w-3.5 text-energy" />{langIsId ? 'Aliran energi langsung' : 'Live energy flow'}</span>
                <span class={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                  dev.status === 'online' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-muted text-muted-foreground',
                )}>
                  <span class={cn('h-1.5 w-1.5 rounded-full', dev.status === 'online' ? 'bg-emerald-400' : 'bg-muted-foreground')} />
                  {dev.status === 'online' ? t(effectiveLang, 'online') : t(effectiveLang, 'offline')}
                </span>
              </div>
              <EnergyFlow
                online={dev.status === 'online'}
                pvW={live.pvW} loadW={live.loadW} battW={live.battW}
                soc={live.soc} gridW={Math.max(0, live.gridW)} lastSeenAt={dev.lastSeenAt}
              />
            </div>

            <div class="grid grid-cols-3 gap-2">
              <div class="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                <div class="flex items-center gap-1 text-[10px] text-muted-foreground"><span style="color: var(--solar)"><Sun class="h-3.5 w-3.5" /></span>PV</div>
                <div class="stat-num mt-0.5 text-[13px] font-semibold">{fmtW(live.pvW)} W</div>
              </div>
              <div class="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                <div class="flex items-center gap-1 text-[10px] text-muted-foreground"><span style="color: var(--battery)"><Home class="h-3.5 w-3.5" /></span>{t(effectiveLang, 'loadPower')}</div>
                <div class="stat-num mt-0.5 text-[13px] font-semibold">{fmtW(live.loadW)} W</div>
              </div>
              <div class="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                <div class="flex items-center gap-1 text-[10px] text-muted-foreground"><span style="color: var(--grid)">{#if live.battW < 0}<BatteryCharging class="h-3.5 w-3.5" />{:else}<BatteryMedium class="h-3.5 w-3.5" />{/if}</span>{t(effectiveLang, 'battery')}</div>
                <div class="stat-num mt-0.5 text-[13px] font-semibold">{live.battW === 0 ? '' : live.battW < 0 ? '+' : '−'}{fmtW(Math.abs(live.battW))} W</div>
              </div>
              <div class="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                <div class="flex items-center gap-1 text-[10px] text-muted-foreground"><span style="color: var(--battery)"><RadioTower class="h-3.5 w-3.5" /></span>{t(effectiveLang, 'grid')}</div>
                <div class="stat-num mt-0.5 text-[13px] font-semibold">{fmtW(Math.max(0, live.gridW))} W</div>
              </div>
              <div class="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                <div class="flex items-center gap-1 text-[10px] text-muted-foreground"><span style="color: var(--energy)"><Thermometer class="h-3.5 w-3.5" /></span>{t(effectiveLang, 'temp')}</div>
                <div class="stat-num mt-0.5 text-[13px] font-semibold">{live.tempC.toFixed(1)}°C</div>
              </div>
              <div class="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                <div class="flex items-center gap-1 text-[10px] text-muted-foreground"><span style="color: var(--energy)"><Activity class="h-3.5 w-3.5" /></span>SOC</div>
                <div class="stat-num mt-0.5 text-[13px] font-semibold">{fmtPct(live.soc)}</div>
              </div>
            </div>

            <div class="flex items-center gap-4 rounded-[12px] border border-border/60 bg-muted/20 p-3">
              <SocRing soc={live.soc} size={84} stroke={7} label="SOC" />
              <div class="min-w-0 flex-1 space-y-2">
                <div>
                  <div class="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                    <span>{langIsId ? 'Baterai terisi' : 'Battery level'}</span>
                    <span class="stat-num font-semibold text-foreground">{fmtPct(live.soc)}</span>
                  </div>
                  <Meter pct={live.soc} color="var(--energy)" height={7} />
                </div>
                <div class="flex items-center justify-between rounded-lg bg-background/40 px-2 py-1.5 text-[10px]">
                  <span class="flex items-center gap-1 text-muted-foreground"><Leaf class="h-3 w-3" />{langIsId ? 'Status' : 'State'}</span>
                  <span class="font-semibold">{live.battW < 0 ? (langIsId ? 'Mengisi' : 'Charging') : live.battW > 0 ? (langIsId ? 'Menguras' : 'Discharging') : (langIsId ? 'Siaga' : 'Idle')}</span>
                </div>
              </div>
            </div>
          </div>
        {:else}
          <div class="rounded-[12px] border border-dashed border-border p-6 text-center">
            <RadioTower class="mx-auto h-6 w-6 text-muted-foreground/40" />
            <p class="mt-2 text-xs text-muted-foreground">{t(effectiveLang, 'awaitingProvision')}</p>
          </div>
        {/if}

        <div class="space-y-2 text-sm">
          <div class="flex justify-between gap-3">
            <span class="text-muted-foreground text-xs flex items-center gap-1.5">{t(effectiveLang, 'location')}</span>
            <span class="text-xs font-medium">{dev.location ?? '-'}</span>
          </div>
          <div class="flex justify-between gap-3">
            <span class="text-muted-foreground text-xs flex items-center gap-1.5">{t(effectiveLang, 'owner')}</span>
            <span class="text-xs font-medium">{dev.owner?.name ?? t(effectiveLang, 'unassigned')}</span>
          </div>
          <div class="flex justify-between gap-3">
            <span class="text-muted-foreground text-xs flex items-center gap-1.5">{t(effectiveLang, 'lastSeen')}</span>
            <span class="text-xs font-medium">{dev.lastSeenAt ? timeAgo(dev.lastSeenAt) : t(effectiveLang, 'devicesNever')}</span>
          </div>
        </div>

        <div class="rounded-xl border border-border p-3 flex items-center justify-between gap-3">
          <div class="text-xs space-y-1">
            <div class="flex items-center gap-2">
              <span class="font-semibold">{openSub ? planLabel : t(effectiveLang, 'noSubscription')}</span>
              {#if openSub}
                {@render badge(openSub.status === 'active' ? t(effectiveLang, 'active') : t(effectiveLang, 'expired'), cn('rounded-full text-[9px]', openSub.status === 'active' ? '' : 'text-destructive'))}
              {/if}
            </div>
            {#if openSub}
              <div class="text-muted-foreground">
                {t(effectiveLang, 'expires')}: {fmtDate(openSub.expiresAt)} · {fmtRp(openSub.priceRp)}
              </div>
            {/if}
          </div>
          {#if openDaysLeft !== null}{@render daysRing(Math.max(0, openDaysLeft))}{/if}
        </div>

        {#if isOwner}
          <div class="rounded-xl border border-border p-3 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-medium flex items-center gap-1.5"><KeyRound class="h-3 w-3" />{t(effectiveLang, 'deviceToken')}</span>
              <div class="flex items-center gap-1">
                {#if revealed}
                  <button type="button" class={cn(btnGhost, 'h-7 w-7 rounded-full')} aria-label={t(effectiveLang, 'copy')} onclick={() => void copyRevealed()}>
                    {#if copyOk}<Check class="h-3.5 w-3.5" />{:else}<Copy class="h-3.5 w-3.5" />{/if}
                  </button>
                  <button type="button" class={cn(btnGhost, 'h-7 w-7 rounded-full')} onclick={() => (revealed = null)} aria-label={t(effectiveLang, 'hideToken')}>
                    <EyeOff class="h-3.5 w-3.5" />
                  </button>
                {:else}
                  <button type="button" class={cn(btnGhost, 'rounded-full text-[11px] h-7 px-2.5')} disabled={tokenBusy} onclick={() => void revealToken()}>
                    <Eye class="h-3 w-3 mr-1" />{t(effectiveLang, 'revealToken')}
                  </button>
                {/if}
                <button type="button" class={cn(btnGhost, 'rounded-full text-[11px] h-7 px-2.5')} disabled={tokenBusy} onclick={() => void regenToken()}>
                  <RefreshCw class="h-3 w-3 mr-1" />{t(effectiveLang, 'regenerateToken')}
                </button>
              </div>
            </div>
            <code class="block rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[11px] break-all select-all">
              {revealed ?? dev.tokenMask}
            </code>
            <p class="text-[10px] text-muted-foreground leading-relaxed">{t(effectiveLang, 'tokenShownOnceNote')}</p>
          </div>
        {/if}

        <div>
          <div class="text-xs font-semibold mb-2">{t(effectiveLang, 'writableSettings')}</div>
          {#if !profile || profile.writable.length === 0}
            <div class="flex items-start gap-2 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
              <Lock class="h-3.5 w-3.5 mt-0.5 shrink-0" />
              {t(effectiveLang, 'noWritable')}
            </div>
          {:else}
            <div class="space-y-4">
              {#if !syncedAt}
                <div class="flex items-start gap-2 rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
                  <RefreshCw class="h-3.5 w-3.5 mt-0.5 shrink-0" />
                  <span>
                    {langIsId
                      ? 'Belum ada pembacaan dari inverter. Dashboard akan menampilkan nilai asli inverter setelah device terhubung. Tidak ada nilai yang dikirim ke inverter sampai Anda menekan Terapkan.'
                      : 'No reading from the inverter yet. The dashboard will show the inverter\'s actual values once the device connects. Nothing is sent to the inverter until you press Apply.'}
                  </span>
                </div>
              {/if}

              {#if commonWritable.length > 0}
                <div>
                  <div class="text-[10px] font-semibold tracking-widest uppercase text-muted-foreground/70 mb-1.5">{t(effectiveLang, 'sectionCommon')}</div>
                  <div class="divide-y divide-border/60 rounded-xl border border-border px-3">
                    {#each commonWritable as w (w.id)}
                      {@render settingRow(w)}
                    {/each}
                  </div>
                </div>
              {/if}

              {#if dangerWritable.length > 0}
                <div>
                  <div class="text-[10px] font-semibold tracking-widest uppercase text-destructive/80 mb-1.5 flex items-center gap-1">
                    <AlertTriangle class="h-3 w-3" />{t(effectiveLang, 'sectionDanger')}
                  </div>
                  <div class="divide-y divide-border/60 rounded-xl border border-border px-3">
                    {#each dangerWritable as w (w.id)}
                      {@render settingRow(w)}
                    {/each}
                  </div>
                </div>
              {/if}

              {#if pending.length > 0 || recent.length > 0}
                <div>
                  <button
                    type="button"
                    aria-expanded={historyOpen}
                    class="flex w-full items-center justify-between rounded-xl border border-border px-3 py-2 text-xs font-medium hover:bg-muted/50"
                    onclick={() => (historyOpen = !historyOpen)}
                  >
                    <span class="inline-flex items-center gap-1.5"><History class="h-3.5 w-3.5" />{t(effectiveLang, 'cmdRecent')}</span>
                    <span class="inline-flex items-center gap-2 text-[10px] text-muted-foreground">
                      {#if pending.length > 0}<span>{pending.length} {t(effectiveLang, 'cmdPending')}</span>{/if}
                      <ChevronDown class={cn('h-3.5 w-3.5 transition-transform', historyOpen && 'rotate-180')} />
                    </span>
                  </button>
                  {#if historyOpen}
                    <div class="mt-2 space-y-1.5">
                      {#each [...pending, ...recent] as c (c.id)}
                        <div class="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-[11px]">
                          <span class="font-medium truncate">{c.label}</span>
                          <span class="text-muted-foreground tabular-nums">{c.oldShown ? `${c.oldShown} → ` : ''}{c.value}</span>
                          {@render statusChip(c.status)}
                        </div>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}
        </div>

        {#if profile && profile.metrics.length > 0}
          <div>
            <button
              type="button"
              aria-expanded={regMapOpen}
              class="flex w-full items-center justify-between rounded-xl border border-border px-3 py-2 text-xs font-medium hover:bg-muted/50"
              onclick={() => (regMapOpen = !regMapOpen)}
            >
              {t(effectiveLang, 'regMap')}
              <ChevronDown class={cn('h-3.5 w-3.5 transition-transform', regMapOpen && 'rotate-180')} />
            </button>
            {#if regMapOpen}
              <div class="mt-2 rounded-xl border border-border overflow-hidden">
                <table class="w-full text-[11px]">
                  <thead class="bg-muted/60">
                    <tr>
                      <th class="text-left px-2.5 py-1.5 font-medium">{t(effectiveLang, 'register')}</th>
                      <th class="text-left px-2.5 py-1.5 font-medium">Unit</th>
                      <th class="text-left px-2.5 py-1.5 font-medium">{t(effectiveLang, 'access')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each profile.metrics as m}
                      <tr class="border-t border-border">
                        <td class="px-2.5 py-1.5 font-mono">{m.register}</td>
                        <td class="px-2.5 py-1.5">{m.unit}</td>
                        <td class="px-2.5 py-1.5">{m.access}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </div>
        {/if}

        <div class="space-y-2">
          <div class="text-xs font-semibold">{langIsId ? 'Foto inverter' : 'Inverter photo'}</div>
          <div class="flex gap-2">
            <input
              type="text"
              value={imgDraft}
              oninput={(e) => (imgDraft = e.currentTarget.value)}
              placeholder="https://contoh.com/foto-inverter.jpg"
              class={cn(inputCls, 'h-9 w-full text-xs')}
            />
            <button
              type="button"
              class={cn(btnDefault, 'h-9 px-4 text-[13px] rounded-full shrink-0')}
              disabled={imgStatus === 'pending'}
              onclick={() => void saveImage()}
            >
              {#if imgStatus === 'pending'}
                <span class="inline-flex rounded-full border-[1.5px] border-current border-t-transparent size-3.5 animate-spin" />
                {langIsId ? 'Menyimpan' : 'Saving'}
              {:else if imgStatus === 'success'}
                <Check class="h-3.5 w-3.5" />{langIsId ? 'Tersimpan' : 'Saved'}
              {:else if imgStatus === 'error'}
                {langIsId ? 'Coba lagi' : 'Try again'}
              {:else}
                <Save class="h-3.5 w-3.5" />{langIsId ? 'Simpan' : 'Save'}
              {/if}
            </button>
          </div>
          <p class="text-[10px] text-muted-foreground">
            {langIsId
              ? 'Tempel URL gambar inverter (harus diawali http:// atau https://). Kosongkan lalu Simpan untuk kembali ke ilustrasi bawaan di kartu perangkat.'
              : 'Paste an inverter image URL (must start with http:// or https://). Clear it and Save to fall back to the built-in illustration on the device card.'}
          </p>
        </div>
      </div>
    </div>
  </div>

  {#if confirmSpec}
    <div class="fixed inset-0 z-[60] grid place-items-center bg-black/50 p-4" role="alertdialog" aria-modal="true">
      <div class="bg-background grid w-full max-w-[calc(100%-2rem)] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg">
        <div class="flex flex-col gap-2 text-center sm:text-left">
          <div class="text-foreground text-lg font-semibold flex items-center gap-2 justify-center sm:justify-start">
            <AlertTriangle class="h-4 w-4 text-destructive" />{t(effectiveLang, 'cmdConfirmTitle')}
          </div>
          <p class="text-muted-foreground text-sm">
            {confirmSpec.w.dangerNote} {t(effectiveLang, 'cmdConfirmBody')}
          </p>
        </div>
        <div class="rounded-xl border border-border p-3 text-sm grid grid-cols-2 gap-3 text-center">
          <div>
            <div class="text-[10px] text-muted-foreground mb-1">{t(effectiveLang, 'cmdOld')}</div>
            <div class="font-semibold">{String(values[confirmSpec.w.id] ?? '-')}</div>
          </div>
          <div>
            <div class="text-[10px] text-muted-foreground mb-1">{t(effectiveLang, 'cmdNew')}</div>
            <div class="font-semibold">{String(confirmSpec.v)}</div>
          </div>
        </div>
        <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" class={cn(btnOutline, 'h-9 px-4 rounded-full')} onclick={() => (confirmSpec = null)}>
            {t(effectiveLang, 'cancel')}
          </button>
          <button
            type="button"
            class={cn(btnBase, 'h-9 px-4 rounded-full bg-destructive text-white hover:bg-destructive/90')}
            disabled={wsBusy}
            onclick={() => {
              if (confirmSpec) void sendSetting(confirmSpec.w, confirmSpec.v, true)
              confirmSpec = null
            }}
          >{t(effectiveLang, 'applyBtn')}</button>
        </div>
      </div>
    </div>
  {/if}
{/if}
