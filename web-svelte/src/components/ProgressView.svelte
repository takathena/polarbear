<script lang="ts">
  import {
    Flame, Trophy, Target, Save, MoreHorizontal, Flag, Leaf, Sun, Factory, Sunset,
    BatteryCharging, PlugZap, Wallet, CalendarDays, Coins, Ban, Lock, Check, Sparkles,
    PiggyBank, Sunrise,
  } from 'lucide-svelte'
  import StreakChain from './StreakChain.svelte'
  import ActivityRings from './ActivityRings.svelte'
  import Meter from './Meter.svelte'
  import Lasso from './Lasso.svelte'
  import Afterglow from './Afterglow.svelte'
  import type { AfterglowHandle } from './Afterglow.svelte'
  import ActionButton from './ActionButton.svelte'
  import { pbGet, pbPost, getAchievements, fmtKwh, fmtRp, fmtDate, type Lang } from '../lib/pb'
  import { lang as langStore, session, selectedDeviceId } from '../lib/store'
  import { toast } from '../lib/toast'

  // Kontrak MainApp (port React page.tsx): { lang, selMonth, setSelMonth }.
  // lang didahulukan dari prop, jatuh ke store; selMonth lokal + callback agar
  // heatmap Langganan ikut menyorot bulan yang sama.
  type Props = { lang?: Lang; selMonth?: string | null; setSelMonth?: (m: string | null) => void }
  let {
    lang: langProp = undefined,
    selMonth = $bindable<string | null>(null),
    setSelMonth = (_m: string | null) => {},
  }: Props = $props()
  const langNow = $derived(langProp ?? $langStore)
  function setSelM(m: string | null) {
    selMonth = m
    setSelMonth(m)
  }
  const L = (id: string, en: string) => (langNow === 'id' ? id : en)

  type StreakDay = 'done' | 'missed' | 'frozen'
  type GoalsData = {
    device: { id: string; name: string }
    goalKwh: number; goalAuto: boolean; dailyTargetKwh: number
    monthTotalKwh: number; todayHematKwh: number; streak: number; bestStreak?: number
    days: { day: string; hematKwh: number; pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; targetKwh: number; state: string }[]
    totalHematKwh?: number; totalPvKwh?: number; totalBattKwh?: number; offgridDays?: number; hematRpTotal?: number
    badges: { code: string; label: string; unlockedAt: string; level?: number; rewardDays?: number }[]
    badgeCatalog: { code: string; label: string }[]
  }
  type YearData = {
    year: number; goalKwh: number; dailyTargetKwh: number
    months: { month: string; totalKwh: number; days: string }[]
  }
  type BurstPiece = { id: number; tx: number; ty: number; rot: number; color: string; size: number; dur: number; delay: number }
  type UnlockItem = { code: string; label: string; level: number; rewardDays: number }

  const MONTH_SHORT: Record<string, string[]> = {
    id: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'],
    en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  }
  const MONTH_LONG: Record<string, string[]> = {
    id: ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'],
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  }

  // Metadata lencana berkeluarga (sama dengan React features.tsx).
  const BADGE_META: Record<string, { icon: any; anim: string; hint: { id: string; en: string } }> = {
    streak: { icon: Flame, anim: 'bf-flame', hint: { id: 'Capai target harian beruntun. Lencana ini naik level: 3, 7, 15, 30, 90, sampai 180 hari.', en: 'Hit your daily goal in a row. This badge levels up: 3, 7, 15, 30, 90, up to 180 days.' } },
    first_target: { icon: Flag, anim: 'bf-flag', hint: { id: 'Hemat harian mencapai target harian untuk pertama kali.', en: 'Daily savings hit the daily target for the first time.' } },
    dawn_champion: { icon: Sunrise, anim: 'bf-rise', hint: { id: 'PV menyala sebelum jam 7 pagi secara rutin.', en: 'PV regularly turns on before 7 AM.' } },
    dusk_champion: { icon: Sunset, anim: 'bf-rise', hint: { id: 'PV rutin masih menyala sampai sore, rata-rata jam terakhir di atas 17:30.', en: 'PV regularly stays on until evening, averaging past 5:30 PM.' } },
    hemat_kwh: { icon: Leaf, anim: 'bf-leaf', hint: { id: 'Akumulasi hemat sepanjang masa naik level: 100, 1.000, sampai 4.000 kWh.', en: 'All-time savings level up: 100, 1,000, up to 4,000 kWh.' } },
    hemat_rp: { icon: Coins, anim: 'bf-coin', hint: { id: 'Nilai hemat (kWh × tarif) naik level: Rp 1 jt, 5 jt, 25 jt, 100 jt, sampai 1 M.', en: 'Savings value (kWh × rate) levels up: Rp 1M, 5M, 25M, 100M, up to 1B.' } },
    pv_total: { icon: Factory, anim: 'bf-factory', hint: { id: 'Total produksi PV naik level: 1.000, sampai 4.000 kWh.', en: 'All-time PV production levels up: 1,000, up to 4,000 kWh.' } },
    pv_day15: { icon: Sun, anim: 'bf-sun', hint: { id: 'Produksi PV dalam satu hari mencapai 20 kWh.', en: 'Single-day PV production reaches 20 kWh.' } },
    batt_total: { icon: BatteryCharging, anim: 'bf-batt', hint: { id: 'Total energi yang dilepas baterai naik level: 500, sampai 1.000 kWh.', en: 'Total battery discharge levels up: 500, up to 1,000 kWh.' } },
    offgrid: { icon: PlugZap, anim: 'bf-zap', hint: { id: 'Hari tanpa impor PLN naik level: 1, 7, sampai 30 hari.', en: 'Days with zero grid import level up: 1, 7, up to 30 days.' } },
    goal_month: { icon: Target, anim: 'bf-target', hint: { id: 'Hemat bulan ini mencapai target bulanan.', en: 'This month\'s savings reach the monthly goal.' } },
    month50: { icon: Wallet, anim: 'bf-wallet', hint: { id: 'Dalam satu bulan, hemat mencapai 250 kWh. Target sistem besar.', en: 'In a single month, savings reach 250 kWh. A big-system target.' } },
  }

  type BadgeLevels = { thresholds: number[]; names: string[]; rewards: number[]; colors: string[] }
  const BADGE_LEVELS: Record<string, BadgeLevels> = {
    streak: { thresholds: [3, 7, 15, 30, 90, 180], names: ['Tiga Hari Hangat', 'Sepekan Kokoh', 'Dua Pekan Kuat', 'Sebulan Penuh', 'Sembilan Puluh', 'Setengah Tahun'], rewards: [3, 5, 7, 14, 30, 60], colors: ['#f59e0b', '#f97316', '#ef4444', '#8b5cf6', '#3b82f6', '#06b6d4'] },
    first_target: { thresholds: [1], names: ['Langkah Pertama'], rewards: [3], colors: ['#84cc16'] },
    dawn_champion: { thresholds: [1], names: ['Juara Fajar'], rewards: [7], colors: ['#eab308'] },
    dusk_champion: { thresholds: [1], names: ['Juara Senja'], rewards: [7], colors: ['#fb7185'] },
    hemat_kwh: { thresholds: [100, 1000, 4000], names: ['Seratus Pertama', 'Hari Seribu kWh', 'Empat Ribu kWh'], rewards: [3, 7, 30], colors: ['#22c55e', '#10b981', '#14b8a6'] },
    hemat_rp: { thresholds: [1e6, 5e6, 25e6, 100e6, 1e9], names: ['Sejuta Pertama', 'Lima Juta', 'Dua Puluh Lima Juta', 'Seratus Juta', 'Semiliar'], rewards: [7, 14, 30, 60, 90], colors: ['#059669', '#0d9488', '#6366f1', '#a855f7', '#ca8a04'] },
    pv_total: { thresholds: [1000, 4000], names: ['Seribu Pertama', 'Pembangkit Empat Ribu'], rewards: [7, 30], colors: ['#38bdf8', '#0284c7'] },
    pv_day15: { thresholds: [20], names: ['Hari Terang'], rewards: [7], colors: ['#d97706'] },
    batt_total: { thresholds: [500, 1000], names: ['Penabung Energi', 'Seribu Siklus'], rewards: [14, 30], colors: ['#84cc16', '#65a30d'] },
    offgrid: { thresholds: [1, 7, 30], names: ['Lepas PLN Sehari', 'Seminggu Mandiri', 'Sebulan Mandiri'], rewards: [3, 7, 30], colors: ['#94a3b8', '#64748b', '#38bdf8'] },
    goal_month: { thresholds: [1], names: ['Penembus Target'], rewards: [14], colors: ['#db2777'] },
    month50: { thresholds: [250], names: ['Sebulan Besar'], rewards: [30], colors: ['#c026d3'] },
  }

  const LEVEL_PALETTE = ['#9ca3af', '#b45309', '#22c55e', '#38bdf8', '#8b5cf6', '#eab308', '#ef4444']
  function levelColor(maxLv: number, lv: number): string {
    const idx = Math.max(0, Math.min(6, Math.round((lv / maxLv) * 6)))
    return LEVEL_PALETTE[idx]
  }

  function loadSeenUnlocks(): Set<string> {
    try {
      const raw: string[] = JSON.parse(localStorage.getItem('pb-seen-unlocks') ?? '[]')
      const out = new Set<string>(raw)
      for (const k of raw) {
        const parts = k.split(':')
        if (parts.length >= 4) out.add(`${parts[0]}:${parts[1]}:${parts[2]}`)
      }
      return out
    } catch { return new Set<string>() }
  }
  function saveSeenUnlocks(s: Set<string>) {
    try { localStorage.setItem('pb-seen-unlocks', JSON.stringify([...s])) } catch { /* storage penuh/privat: abaikan */ }
  }

  function badgeValue(code: string, data: GoalsData): number {
    switch (code) {
      case 'streak': return data.streak
      case 'hemat_kwh': return data.totalHematKwh ?? 0
      case 'hemat_rp': return data.hematRpTotal ?? 0
      case 'pv_total': return data.totalPvKwh ?? 0
      case 'batt_total': return data.totalBattKwh ?? 0
      case 'offgrid': return data.offgridDays ?? 0
      default: return 0
    }
  }

  function badgeProgress(code: string, level: number, data: GoalsData): { pct: number; label: string } | null {
    if (code === 'goal_month' && data.goalKwh > 0) {
      return { pct: Math.min(100, (data.monthTotalKwh / data.goalKwh) * 100), label: `${fmtKwh(data.monthTotalKwh)} / ${fmtKwh(data.goalKwh)} kWh` }
    }
    if (code === 'month50') {
      return { pct: Math.min(100, (data.monthTotalKwh / 250) * 100), label: `${fmtKwh(data.monthTotalKwh)} / 250 kWh` }
    }
    if (code === 'pv_day15') {
      const best = data.days.reduce((mx, d) => Math.max(mx, d.pvKwh), 0)
      return { pct: Math.min(100, (best / 20) * 100), label: `${fmtKwh(best)} / 20 kWh` }
    }
    const fam = BADGE_LEVELS[code]
    const value = badgeValue(code, data)
    if (!fam || value <= 0) return null
    const nextIdx = level
    const target = fam.thresholds[nextIdx]
    if (target === undefined) return null
    const fmtV = code === 'hemat_rp' ? fmtRp(value) : code === 'streak' || code === 'offgrid' ? `${value}` : fmtKwh(value)
    const fmtT = code === 'hemat_rp' ? fmtRp(target) : code === 'streak' || code === 'offgrid' ? `${target}` : fmtKwh(target)
    const unit = code === 'hemat_rp' ? '' : code === 'streak' ? ` ${L('hari streak', 'streak days')}` : code === 'offgrid' ? ` ${L('hari', 'days')}` : ' kWh'
    return { pct: Math.min(100, (value / target) * 100), label: `${fmtV} / ${fmtT}${unit} · ${L('berikutnya', 'next')}: ${fam.names[nextIdx]}` }
  }

  // Portal mini: modal fixed harus lolos dari ancestor bertransform (fade-up MainApp).
  function portal(node: HTMLElement) {
    document.body.appendChild(node)
    return { destroy() { node.remove() } }
  }

  const rate = $derived($session?.rateRpPerKwh || 1444.7)
  let data = $state<GoalsData | null>(null)
  let selDay = $state<string | null>(null)
  let goalMenuOpen = $state(false)
  let goalDraft = $state('')
  let goalRpDraft = $state('')
  let afterglowRef = $state<AfterglowHandle | undefined>(undefined)
  let showHematRp = $state(false)
  let yearData = $state<YearData | null>(null)
  let bursts = $state<Array<{ k: number; x: number; y: number; pieces: BurstPiece[] }>>([])
  let sparkKey = $state(0)
  let unlocks = $state<UnlockItem[]>([])
  let openBadge = $state<string | null>(null)
  let lencanaTipOpen = $state(false)
  let lencanaTipEl = $state<HTMLDivElement | null>(null)
  let burstSeq = 0
  let lastBlast = 0
  let prevStreak: number | undefined = undefined

  function enqueueUnlocks(deviceId: string, items: Array<{ code: string; label: string; level?: number; rewardDays?: number; unlockedAt?: string }>, cutoffMs = 0) {
    if (!items.length) return
    const seen = loadSeenUnlocks()
    const fresh: UnlockItem[] = []
    let changed = false
    for (const b of items) {
      const lv = b.level ?? 1
      const key = `${deviceId}:${b.code}:${lv}`
      const legacyKey = b.unlockedAt ? `${key}:${b.unlockedAt}` : ''
      if (seen.has(key) || (legacyKey && seen.has(legacyKey))) {
        if (!seen.has(key)) { seen.add(key); changed = true }
        continue
      }
      seen.add(key)
      changed = true
      if (!cutoffMs || (b.unlockedAt && new Date(b.unlockedAt).getTime() >= cutoffMs)) {
        fresh.push({ code: b.code, label: b.label, level: lv, rewardDays: b.rewardDays ?? 0 })
      }
    }
    if (changed) saveSeenUnlocks(seen)
    if (!fresh.length) return
    const merged = [...unlocks]
    for (const it of fresh) if (!merged.some((x) => x.code === it.code && x.level === it.level)) merged.push(it)
    unlocks = merged
  }

  function load() {
    const id = $selectedDeviceId
    if (!id) return
    const qs = selMonth ? `&month=${selMonth}` : ''
    pbGet<GoalsData>(`/api/goals?deviceId=${id}${qs}`).then((d) => {
      data = d
      enqueueUnlocks(id, d.badges, Date.now() - 24 * 3600 * 1000)
    }).catch(() => { data = null })
  }

  function loadYear() {
    const id = $selectedDeviceId
    if (!id) return
    pbGet<YearData>(`/api/goals/year?deviceId=${id}`).then((d) => { yearData = d }).catch(() => { yearData = null })
  }

  const yearLabel = (n: number) => {
    const mo = yearData?.months.find((x) => x.month === selMonth)
    if (!mo) return langNow === 'id' ? `${n} bulan` : `${n} month${n === 1 ? '' : 's'}`
    const met = (mo.days.match(/g/g) || []).length
    const close = (mo.days.match(/y/g) || []).length
    return langNow === 'id' ? `${fmtKwh(mo.totalKwh)} kWh hemat · ${met}${close > 0 ? ` (+${close})` : ''} hari tercapai` : `${fmtKwh(mo.totalKwh)} kWh saved · ${met}${close > 0 ? ` (+${close})` : ''} days met`
  }

  $effect(() => {
    const id = $selectedDeviceId
    const sm = selMonth
    void id; void sm
    load()
  })
  $effect(() => {
    const id = $selectedDeviceId
    if (!id) return
    loadYear()
    getAchievements<{ new?: UnlockItem[] }>(id)
      .then((j) => enqueueUnlocks(id, j.new ?? []))
      .catch(() => {})
  })
  $effect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') openBadge = null }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  $effect(() => {
    if (!unlocks.length) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') unlocks = unlocks.slice(1) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  async function saveGoal(): Promise<boolean> {
    const v = parseFloat(goalDraft.replace(',', '.'))
    const id = $selectedDeviceId
    if (!id || !Number.isFinite(v) || v < 5 || v > 10000) {
      toast.error(L('Goal harus 5 sampai 10.000 kWh', 'Goal must be between 5 and 10,000 kWh'))
      return false
    }
    try {
      await pbPost('/api/goals', { deviceId: id, monthlyKwh: v })
      toast.success(L('Goal diperbarui', 'Goal updated'))
      goalMenuOpen = false
      load()
      loadYear()
      return true
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? 'Gagal'); return false }
  }

  async function resetGoal() {
    const id = $selectedDeviceId
    if (!id) return
    try {
      await pbPost('/api/goals', { deviceId: id, action: 'reset' })
      toast.success(L('Goal kembali otomatis', 'Goal reset to auto'))
      goalMenuOpen = false
      load()
      loadYear()
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? 'Gagal') }
  }

  // Confetti burst saat streak pertama tiba (angka dihitung NumberRoll internal StreakChain).
  const BURST_COLORS = ['#f97316', '#fb923c', '#facc15', '#fde68a', '#ffffff']
  const pickColor = () => BURST_COLORS[Math.floor(Math.random() * BURST_COLORS.length)]
  function makeBurst(k: number, x: number, y: number) {
    return {
      k, x, y,
      pieces: Array.from({ length: 24 }, (_, i) => {
        const ang = Math.random() * Math.PI * 2
        const dist = 40 + Math.random() * 90
        return {
          id: i,
          tx: Math.cos(ang) * dist,
          ty: Math.sin(ang) * dist - 16,
          rot: Math.random() * 360 - 180,
          color: pickColor(),
          size: 5 + Math.random() * 6,
          dur: 0.75 + Math.random() * 0.55,
          delay: Math.random() * 0.08,
        }
      }),
    }
  }

  $effect(() => {
    const s = data?.streak
    if (!data || s === prevStreak) return
    prevStreak = s
    const k = ++burstSeq
    bursts = [makeBurst(k, -1, -1)]
    lastBlast = Date.now()
    sparkKey = k
    window.setTimeout(() => { bursts = bursts.filter((b) => b.k !== k) }, 1500)
    void afterglowRef?.play(undefined, { origin: 'center' })
  })

  function replayStreak(e: MouseEvent & { currentTarget: HTMLDivElement }) {
    if (!data) return
    const now = Date.now()
    if (now - lastBlast < 1000) return
    lastBlast = now
    const r = e.currentTarget.getBoundingClientRect()
    const k = ++burstSeq
    bursts = [...bursts, makeBurst(k, e.clientX - r.left, e.clientY - r.top)]
    window.setTimeout(() => { bursts = bursts.filter((b) => b.k !== k) }, 1500)
    sparkKey = k
    void afterglowRef?.play(undefined, { origin: 'press' })
  }

  // Kalender streak: grid satu bulan penuh (hari tanpa baris data = belum ada data).
  const calByDay = $derived(new Map((data?.days ?? []).map((d) => [d.day, d])))
  const calNow = new Date()
  const pad2 = (n: number) => String(n).padStart(2, '0')
  const calToday = `${calNow.getFullYear()}-${pad2(calNow.getMonth() + 1)}-${pad2(calNow.getDate())}`
  const calYM = $derived.by(() => {
    const [y, m] = (data?.days?.[0]?.day ?? calToday).split('-').map(Number)
    return { y, m }
  })
  const calDaysInMonth = $derived(new Date(calYM.y, calYM.m, 0).getDate())
  const calOffset = $derived((new Date(calYM.y, calYM.m - 1, 1).getDay() + 6) % 7)
  const calCells: (string | null)[] = $derived([
    ...Array.from({ length: calOffset }, () => null),
    ...Array.from({ length: calDaysInMonth }, (_, i) => `${calYM.y}-${pad2(calYM.m)}-${pad2(i + 1)}`),
  ])
  const calWeeks: (string | null)[][] = $derived.by(() => {
    const weeks: (string | null)[][] = []
    for (let i = 0; i < calCells.length; i += 7) weeks.push(calCells.slice(i, i + 7))
    return weeks
  })
  const effectiveSelDay = $derived(selDay ?? calToday)
  const WEEKDAYS = $derived(langNow === 'id'
    ? ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']
    : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])

  const stateAt = (i: number) => { const d = calCells[i]; return d ? calByDay.get(d)?.state : undefined }
  const isTrack = (s?: string) => s === 'green' || s === 'yellow'

  // Activity Rings: 7 hari terakhir, ring luar kumulatif bulan berjalan, ring dalam hemat hari itu.
  const ringDays = $derived(
    (data?.days ?? []).slice(-7).map((d) => {
      const cum = (data?.days ?? []).filter((x) => x.day.slice(0, 7) === d.day.slice(0, 7) && x.day <= d.day).reduce((s, x) => s + x.hematKwh, 0)
      const mul = showHematRp ? rate : 1
      const dt = new Date(d.day + 'T12:00:00')
      return {
        key: d.day,
        label: new Intl.DateTimeFormat(langNow === 'id' ? 'id-ID' : 'en-US', { weekday: 'narrow' }).format(dt),
        title: new Intl.DateTimeFormat(langNow === 'id' ? 'id-ID' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' }).format(dt),
        values: [cum * mul, d.hematKwh * mul],
      }
    }),
  )
  const goalStats = $derived(data ? [
    { v: fmtKwh(data.dailyTargetKwh), k: L('Target harian', 'Daily target') },
    { v: fmtKwh(Math.max(0, data.goalKwh - data.monthTotalKwh)), k: L('Sisa target', 'Target left') },
    { v: fmtKwh(data.goalKwh), k: L('Target', 'Target') },
  ] : [])
  // Nilai gauge bergantian kWh/rupiah tiap 5 detik; klik kartu mengganti dan mereset timer.
  $effect(() => {
    const v = showHematRp
    const t = setTimeout(() => { showHematRp = !v }, 5000)
    return () => clearTimeout(t)
  })

  // Riwayat rantai streak untuk StreakChain: 14 hari sebelum hari ini dari kalender bulan ini.
  const dayMet = (ds: string) => { const r = calByDay.get(ds); return !!r && (r.state === 'green' || r.state === 'yellow') }
  const chainHistory: StreakDay[] = $derived.by(() => {
    const hist: StreakDay[] = []
    for (let i = 14; i >= 1; i--) {
      const d = new Date(calNow)
      d.setDate(calNow.getDate() - i)
      hist.push(dayMet(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`) ? 'done' : 'missed')
    }
    const todayMet0 = dayMet(calToday)
    if (data) {
      let chainStreak = todayMet0 ? 1 : 0
      for (let i = hist.length - 1; i >= 0 && hist[i] === 'done'; i--) chainStreak++
      let breakIdx = hist.length - 1
      while (breakIdx >= 0 && hist[breakIdx] === 'done') breakIdx--
      for (let j = 0; j < data.streak - chainStreak && breakIdx - j >= 0; j++) hist[breakIdx - j] = 'done'
    }
    return hist
  })
  const todayMet = $derived(dayMet(calToday))
  const todayLeftLabel: string | undefined = $derived.by(() => {
    if (!data) return undefined
    const remaining = data.dailyTargetKwh - data.todayHematKwh
    if (remaining <= 0) return langNow === 'id' ? 'Goal hari ini tercapai' : "Today's goal reached"
    const dayStart = new Date(calNow); dayStart.setHours(6, 0, 0, 0)
    const elapsedH = Math.min(12, Math.max(0.25, (calNow.getTime() - dayStart.getTime()) / 3600000))
    const pace = data.todayHematKwh / elapsedH
    if (pace <= 0.01) return langNow === 'id' ? 'Belum ada hemat hari ini' : 'No savings yet today'
    const etaH = remaining / pace
    if (etaH < 1) return langNow === 'id' ? `~${Math.max(1, Math.round(etaH * 60))} mnt lagi capai goal hari ini` : `~${Math.max(1, Math.round(etaH * 60))}m more to today's goal`
    const eta = etaH.toFixed(1).replace('.', langNow === 'id' ? ',' : '.')
    return langNow === 'id' ? `~${eta} jam lagi capai goal hari ini` : `~${eta}h more to today's goal`
  })
  const chainDeadline = new Date(calNow)
  chainDeadline.setHours(24, 0, 0, 0)
  const streakColors: [string, string] = ['#f97316', '#facc15']

  const unlock = $derived(unlocks[0])
  const unlockFam = $derived(unlock ? BADGE_LEVELS[unlock.code] : undefined)
  const unlockMax = $derived(unlockFam?.thresholds.length ?? 0)
  const unlockIsMax = $derived(!!unlock && !!unlockFam && unlockFam.thresholds.length > 1 && unlock.level >= unlockFam.thresholds.length)
  const unlockColor = $derived(unlock && unlockFam ? (unlockFam.thresholds.length > 1 ? levelColor(unlockMax, unlock.level) : unlockFam.colors[unlock.level - 1] ?? unlockFam.colors[0]) : undefined)
  const totalBonusAllDays = Object.values(BADGE_LEVELS).reduce((a, f) => a + f.rewards.reduce((x, y) => x + y, 0), 0)
  const earnedBonusDays = $derived(data ? data.badges.reduce((a, b) => { const fam = BADGE_LEVELS[b.code]; return a + (fam ? fam.rewards.slice(0, b.level).reduce((x, y) => x + y, 0) : (b.rewardDays ?? 0)) }, 0) : 0)

  // Popup header Lencana mengikuti kursor: posisi ditulis langsung ke DOM (tanpa state).
  function moveLencanaTip(e: MouseEvent) {
    const el = lencanaTipEl
    if (!el) return
    const w = el.offsetWidth || 256
    const h = el.offsetHeight || 90
    const gap = 12
    const m = 8
    let left = e.clientX - gap - w
    if (left < m) left = e.clientX + gap
    let top = e.clientY - gap - h
    if (top < m) top = e.clientY + gap
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.transform = 'none'
  }

  const CARD = 'bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm'
  const CARD_HEADER =
    '@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6'
  const BTN_BASE =
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*=\'size-\'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive'
  const BTN_PRIMARY = `${BTN_BASE} bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]`
</script>

{#snippet saveIcon()}
  <Save class="h-3.5 w-3.5" />
{/snippet}

<div class="space-y-4">
  {#if !data}
    <div class="space-y-4">
      <div class="grid gap-4 md:grid-cols-3">
        <div class="space-y-4 md:col-span-2">
          <div class="grid gap-4 md:grid-cols-2">
            <div class="h-64 rounded-xl animate-pulse bg-muted/40"></div>
            <div class="h-64 rounded-xl animate-pulse bg-muted/40"></div>
          </div>
          <div class="h-56 rounded-xl animate-pulse bg-muted/40"></div>
        </div>
        <div class="h-[420px] rounded-xl animate-pulse bg-muted/40"></div>
      </div>
      <div class="grid gap-4 md:grid-cols-3">
        <div class="h-64 rounded-xl md:col-span-2 animate-pulse bg-muted/40"></div>
        <div class="h-64 rounded-xl animate-pulse bg-muted/40"></div>
      </div>
      <div class="h-28 rounded-xl animate-pulse bg-muted/40"></div>
    </div>
  {:else}
    <div class="grid gap-4 md:grid-cols-3">
      <div class="flex flex-col gap-4 md:col-span-2">
        <div class="grid gap-4 md:grid-cols-2">
          <Afterglow bind:ref={afterglowRef} className="h-full">
          <div class="animate-streak-pop relative h-full cursor-pointer select-none overflow-hidden rounded-[12px]" onclick={replayStreak} role="presentation">
            {#each bursts as burst (burst.k)}
              {#each burst.pieces as p (p.id)}
                <span
                  aria-hidden="true"
                  class="animate-confetti-fly pointer-events-none absolute z-10 rounded-[2px]"
                  style={`left:${burst.x >= 0 ? `${burst.x}px` : '50%'};top:${burst.y >= 0 ? `${burst.y}px` : '38%'};width:${p.size}px;height:${p.size}px;background-color:${p.color};animation-duration:${p.dur}s;animation-delay:${p.delay}s;--tx:${p.tx}px;--ty:${p.ty}px;--rot:${p.rot}deg`}
                ></span>
              {/each}
            {/each}
            <StreakChain
              className="h-full border border-border"
              history={chainHistory}
              today={todayMet}
              leftLabel={todayLeftLabel}
              best={data.bestStreak}
              deadline={chainDeadline}
              burstKey={sparkKey}
              date={calToday}
              title={L('Streak harian', 'Daily streak')}
              actionLabel={L('Selesaikan hari ini', 'Complete today')}
              colors={streakColors}
              locale={langNow === 'id' ? 'id-ID' : 'en-US'}
            />
          </div>
          </Afterglow>
          <div
            class="pb-card flex h-full cursor-pointer flex-col p-4 md:p-5" role="button" tabindex="0"
            aria-label={showHematRp ? L('Tampilkan hemat dalam kWh', 'Show savings in kWh') : L('Tampilkan hemat dalam rupiah', 'Show savings in rupiah')}
            title={L('Klik untuk ganti kWh/Rp', 'Click to toggle kWh/Rp')}
            onclick={() => { showHematRp = !showHematRp }}
            onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showHematRp = !showHematRp } }}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 text-sm font-semibold">
                <span class="text-energy"><PiggyBank class="h-4 w-4" /></span>
                {L('Hemat Bulan Ini', 'Saved This Month')}
              </div>
              <div class="relative ml-auto" onclick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={goalMenuOpen}
                  aria-label={L('Atur goal', 'Set goal')}
                  onclick={(e) => { e.stopPropagation(); goalDraft = String(data.goalKwh); goalRpDraft = String(Math.round(data.goalKwh * rate)); goalMenuOpen = !goalMenuOpen }}
                  class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                >
                  <MoreHorizontal class="h-4 w-4" />
                </button>
                {#if goalMenuOpen}
                  <button type="button" aria-label={L('Tutup', 'Close')} class="fixed inset-0 z-30 cursor-default" onclick={() => { goalMenuOpen = false }}></button>
                  <div class="absolute right-0 top-full z-40 mt-1 w-60 rounded-xl border border-border bg-card p-3 shadow-lg" role="menu">
                    <label class="text-[11px] font-semibold text-muted-foreground" for="pb-goal-kwh">{L('Goal bulanan (kWh)', 'Monthly goal (kWh)')}</label>
                    <input
                      id="pb-goal-kwh"
                      type="number" inputmode="decimal" min={5} max={10000} step="any" bind:value={goalDraft}
                      oninput={(e) => { const v = parseFloat(e.currentTarget.value.replace(',', '.')); goalRpDraft = Number.isFinite(v) ? String(Math.round(v * rate)) : '' }}
                      onkeydown={(e) => { if (e.key === 'Enter') void saveGoal(); if (e.key === 'Escape') goalMenuOpen = false }}
                      class="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                    />
                    <label class="mt-2 block text-[11px] font-semibold text-muted-foreground" for="pb-goal-rp">{L('Goal bulanan (Rp)', 'Monthly goal (Rp)')}</label>
                    <input
                      id="pb-goal-rp"
                      type="number" inputmode="numeric" min={0} step="any" bind:value={goalRpDraft}
                      oninput={(e) => { const v = parseFloat(e.currentTarget.value.replace(',', '.')); goalDraft = Number.isFinite(v) ? String(Math.round((v / rate) * 10) / 10) : '' }}
                      onkeydown={(e) => { if (e.key === 'Enter') void saveGoal(); if (e.key === 'Escape') goalMenuOpen = false }}
                      class="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                    />
                    {#if data.goalAuto}
                      <div class="mt-1 text-[10px] text-muted-foreground">{L('Saat ini otomatis dari rata-rata hemat', 'Currently auto from savings average')}</div>
                    {/if}
                    <div class="mt-2 flex items-center gap-3">
                      <ActionButton size="sm" icon={saveIcon} labels={{ pending: L('Menyimpan', 'Saving'), success: L('Tersimpan', 'Saved'), error: L('Coba lagi', 'Try again') }} action={async () => { if (await saveGoal() === false) throw new Error('save failed') }}>{L('Simpan', 'Save')}</ActionButton>
                      {#if !data.goalAuto}
                        <button type="button" onclick={() => void resetGoal()} class="text-[11px] font-medium text-muted-foreground transition hover:text-foreground">
                          {L('Kembali otomatis', 'Reset to auto')}
                        </button>
                      {/if}
                    </div>
                  </div>
                {/if}
              </div>
            </div>
            <div class="flex flex-1 flex-col pb-2" onclick={(e) => { if ((e.target as HTMLElement).closest('button')) e.stopPropagation() }}>
              <ActivityRings
                className="flex h-full flex-col"
                goals={[
                  { id: 'month', label: L('Hemat bulan ini', 'Saved this month'), goal: data.goalKwh * (showHematRp ? rate : 1), format: showHematRp ? { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 } },
                  { id: 'day', label: L('Hemat hari ini', 'Saved today'), goal: data.dailyTargetKwh * (showHematRp ? rate : 1), format: showHematRp ? { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 } },
                ]}
                days={ringDays}
                locales={langNow === 'id' ? 'id-ID' : 'en-US'}
              />
            </div>
            <div class="mt-auto grid grid-cols-3 divide-x divide-border/60 border-t border-border/60 pt-3 text-center">
              {#each goalStats as gs (gs.k)}
                <div class="px-1">
                  <div class="stat-num text-sm font-semibold">{gs.v} <span class="text-[10px] font-medium text-muted-foreground">kWh</span></div>
                  <div class="mt-0.5 text-[10px] text-muted-foreground">{gs.k}</div>
                </div>
              {/each}
            </div>
          </div>
        </div>
        <div data-slot="card" id="streak-cal" class={`${CARD} flex-1`}>
          <div data-slot="card-header" class={`${CARD_HEADER} pb-2`}>
            <div data-slot="card-title" class="leading-none font-semibold flex items-center gap-2 text-sm">
              <Flame class="h-4 w-4 text-solar" />
              {L('Kalender streak', 'Streak calendar')}
              {#if selMonth && selMonth !== calToday.slice(0, 7)}
                <button
                  type="button"
                  onclick={() => setSelM(null)}
                  class="inline-flex items-center gap-1 rounded-full bg-[var(--ice-strong)]/15 px-2 py-1 text-[11px] font-semibold leading-none text-solar transition hover:bg-[var(--ice-strong)]/25"
                >
                  {MONTH_LONG[langNow][Number(selMonth.slice(5, 7)) - 1]} {selMonth.slice(0, 4)} ×
                </button>
              {/if}
              <span class="ml-auto inline-flex items-center gap-1 rounded-full bg-solar/15 px-2 py-0.5 text-[11px] font-semibold text-solar">
                <Flame class="h-3 w-3" />{data.streak} {L('hari', 'days')}
              </span>
            </div>
          </div>
          <div data-slot="card-content" class="px-6 flex h-full flex-col">
            <div class="mx-auto w-full max-w-[34rem]">
              <div class="mb-2 grid grid-cols-7 gap-1.5 text-center text-[11px] font-medium text-muted-foreground">
                {#each WEEKDAYS as w (w)}<div>{w}</div>{/each}
              </div>
              <div class="space-y-3">
                {#each calWeeks as week, wi (wi)}
                  <div class="grid grid-cols-7 gap-1.5">
                    {#each week as dateStr, ci (wi * 7 + ci)}
                      {#if !dateStr}
                        <div></div>
                      {:else}
                        {@const ds = dateStr}
                        {@const info = calByDay.get(ds)}
                        {@const green = info?.state === 'green'}
                        {@const yellow = info?.state === 'yellow'}
                        {@const isToday = ds === calToday}
                        {@const isFuture = ds > calToday}
                        {@const isSel = ds === effectiveSelDay}
                        {@const flatIdx = wi * 7 + ci}
                        {@const prevTrack = (green || yellow) && isTrack(stateAt(flatIdx - 1))}
                        {@const nextTrack = (green || yellow) && isTrack(stateAt(flatIdx + 1))}
                        {@const roundCls = isToday ? 'rounded-full' : 'rounded-xl'}
                        {@const cls = [
                          'group relative flex aspect-[4/3] w-full items-center justify-center text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]',
                          green
                            ? 'text-[var(--ice-strong)]'
                            : yellow
                              ? 'text-[var(--ice-strong)]'
                              : isFuture
                                ? 'text-muted-foreground/35'
                                : info
                                  ? 'text-muted-foreground/70'
                                  : 'text-muted-foreground/50',
                          roundCls,
                          isToday ? 'relative z-10' : '',
                          isSel && !isToday ? 'ring-2 ring-[var(--ice-strong)]/70 ring-offset-1 ring-offset-card' : '',
                        ].join(' ')}
                        <button
                          type="button"
                          class={cls}
                          aria-label={`${fmtDate(ds)}: ${fmtKwh(info?.hematKwh ?? 0)} kWh`}
                          aria-pressed={isSel}
                          onclick={() => { selDay = ds }}
                        >
                          {#if green || yellow}
                            <span
                              aria-hidden="true"
                              class={`absolute top-1/2 h-[70%] -translate-y-1/2 ${prevTrack ? '-left-[3px]' : 'left-0'} ${nextTrack ? '-right-[3px]' : 'right-0'} ${green ? 'bg-[var(--ice-deep)]/45' : 'bg-[var(--ice-deep)]/20'} ${prevTrack ? '' : 'rounded-l-full'} ${nextTrack ? '' : 'rounded-r-full'}`}
                            ></span>
                          {/if}
                          {#if isToday}
                            <Flame class="relative h-5 w-5 text-[var(--ice-strong)] transition-transform group-hover:scale-125" />
                          {:else}
                            <span class="relative inline-block transition-transform group-hover:scale-125">{Number(ds.slice(8))}</span>
                          {/if}
                          {#if info}
                            <span class={`pointer-events-none absolute bottom-full z-30 mb-2 flex w-fit flex-col gap-1 whitespace-nowrap rounded-xl border border-border bg-card p-2.5 text-left opacity-0 shadow-lg transition-opacity group-hover:opacity-100 ${ci === 0 ? 'left-0' : ci === 6 ? 'right-0' : 'left-1/2 -translate-x-1/2'}`}>
                              <span class="text-[11px] font-semibold text-foreground">{fmtDate(ds)}</span>
                              <span class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span class="h-2 w-2 shrink-0 rounded-full bg-foreground" />
                                <span class="flex-1">PV</span>
                                <span class="font-medium text-foreground">{fmtKwh(info.pvKwh)} kWh</span>
                              </span>
                              <span class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span class="h-2 w-2 shrink-0 rounded-full bg-foreground" />
                                <span class="flex-1">{L('Beban', 'Load')}</span>
                                <span class="font-medium text-foreground">{fmtKwh(info.loadKwh)} kWh</span>
                              </span>
                              <span class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span class="h-2 w-2 shrink-0 rounded-full bg-foreground" />
                                <span class="flex-1">{L('Grid', 'Grid')}</span>
                                <span class="font-medium text-foreground">{fmtKwh(info.gridImportKwh)} kWh</span>
                              </span>
                              <span class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span class="h-2 w-2 shrink-0 rounded-full bg-foreground" />
                                <span class="flex-1">{L('Baterai', 'Battery')}</span>
                                <span class="font-medium text-foreground">{fmtKwh(info.battDischargeKwh)} / {fmtKwh(info.battChargeKwh)} kWh</span>
                              </span>
                              <span class="mt-0.5 border-t border-border/60 pt-1 text-[10px] text-muted-foreground">
                                {L('Hemat', 'Saved')} {fmtKwh(info.hematKwh)} kWh · {Math.round((info.hematKwh / Math.max(info.targetKwh, 0.01)) * 100)}%
                              </span>
                            </span>
                          {/if}
                        </button>
                      {/if}
                    {/each}
                  </div>
                {/each}
              </div>
              {#if data.days.length === 0}
                <p class="mt-2 text-xs text-muted-foreground">{L('Belum ada data bulan ini.', 'No data this month yet.')}</p>
              {/if}
            </div>
          </div>
        </div>
      </div>
      <div class="flex flex-col gap-4">
        <div data-slot="card" class={`${CARD} flex-1`}>
          <div data-slot="card-content" class="px-6 flex flex-1 flex-col justify-center p-4">
            {#if !yearData}
              <div class="h-40 rounded-xl animate-pulse bg-muted/40"></div>
            {:else}
              <Lasso className="flex-1" selected={selMonth ? [selMonth] : []} onSelectedChange={(ids) => setSelM(ids.length ? ids[ids.length - 1] : null)} color="var(--ice-strong)" hideChip label={yearLabel}>
              <div class="grid flex-1 grid-cols-3 grid-rows-4 gap-x-1.5 gap-y-3">
                {#each yearData.months as mo, mi (mo.month)}
                  {@const met = (mo.days.match(/g/g) || []).length}
                  {@const close = (mo.days.match(/y/g) || []).length}
                  {@const pct = yearData.goalKwh > 0 ? Math.round((mo.totalKwh / yearData.goalKwh) * 100) : 0}
                  {@const isSel = selMonth === mo.month}
                  {@const col = mi % 3}
                  {@const dayCells = Array.from({ length: new Date(yearData.year, mi + 1, 0).getDate() }, (_, di) => mo.days[di] ?? '.')}
                  <div class="group relative flex">
                    <button
                      type="button"
                      data-lasso-id={mo.month}
                      onclick={() => setSelM(isSel ? null : mo.month)}
                      aria-pressed={isSel}
                      aria-label={`${MONTH_LONG[langNow][mi]} ${yearData.year}`}
                      class={`flex w-full flex-col justify-center rounded-lg p-2.5 transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${isSel ? 'bg-[var(--ice-strong)]/10' : ''}`}
                    >
                      <div class="mb-1 text-center text-[10px] font-semibold text-muted-foreground">{MONTH_SHORT[langNow][mi]}</div>
                      <div class="grid grid-cols-7 gap-[3px]">
                        {#each dayCells as c, di (di)}
                          <span class={`mx-auto aspect-square w-[7px] rounded-full ${c === 'g' ? 'bg-[var(--ice-strong)]' : c === 'y' ? 'bg-[var(--ice)]' : c === 'm' ? 'bg-muted-foreground/35' : 'bg-muted-foreground/15'}`}></span>
                        {/each}
                      </div>
                    </button>
                    <div class={`animate-tip-pop pointer-events-none absolute bottom-full z-30 mb-1 hidden w-fit whitespace-nowrap rounded-xl border border-border bg-card p-2.5 opacity-0 shadow-lg transition-opacity group-hover:block group-hover:opacity-100 ${col === 0 ? 'left-0' : col === 2 ? 'right-0' : 'left-1/2 -translate-x-1/2'}`}>
                      <div class="text-[11px] font-semibold">{MONTH_LONG[langNow][mi]} {yearData.year}</div>
                      <div class="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                        <div class="flex justify-between"><span>{L('Total hemat', 'Total saved')}</span><span class="font-medium text-foreground">{fmtKwh(mo.totalKwh)} kWh</span></div>
                        <div class="flex justify-between"><span>{L('Pencapaian', 'Progress')}</span><span class="font-medium text-foreground">{pct}%</span></div>
                        <div class="flex justify-between"><span>{L('Hari tercapai', 'Days met')}</span><span class="font-medium text-foreground">{met}{close > 0 ? ` (+${close})` : ''}</span></div>
                      </div>
                    </div>
                  </div>
                {/each}
              </div>
              </Lasso>
            {/if}
          </div>
        </div>
        <div data-slot="card">
          <div
            data-slot="card-header" class={`${CARD_HEADER} group relative pb-2`}
            onmouseenter={(e) => { moveLencanaTip(e); lencanaTipOpen = true }}
            onmousemove={moveLencanaTip}
            onmouseleave={() => { lencanaTipOpen = false }}
          >
            <div data-slot="card-title" class="leading-none font-semibold flex items-center gap-2 text-sm">
              <Trophy class="h-4 w-4 text-foreground" />
              {L('Lencana', 'Badges')}
              <span class="ml-auto rounded-full bg-foreground/15 px-2 py-0.5 text-[11px] font-semibold text-foreground dark:text-foreground">
                {data.badges.length}/{data.badgeCatalog.length}
              </span>
            </div>
            <div
              bind:this={lencanaTipEl}
              use:portal
              style={`display:${lencanaTipOpen ? 'block' : 'none'}`}
              class="pointer-events-none fixed left-0 top-0 z-50 w-64 rounded-xl border border-border bg-card p-3 shadow-lg"
            >
              <div class="text-xs font-semibold">{L('Selesaikan semua achievement', 'Complete all achievements')}</div>
              <div class="mt-1 text-[11px] leading-snug text-muted-foreground">
                {L('Total bonus yang bisa diraih:', 'Total bonus you can earn:')} <span class="font-semibold text-foreground">{totalBonusAllDays} {L('hari gratis', 'free days')}</span>
              </div>
              <div class="mt-1 text-[11px] leading-snug text-muted-foreground">
                {L('Sudah diraih:', 'Already earned:')} <span class="font-semibold text-foreground">{earnedBonusDays} {L('hari', 'days')}</span> · {data.badges.length}/{data.badgeCatalog.length} {L('lencana', 'badges')}
              </div>
            </div>
          </div>
          <div data-slot="card-content" class="px-6">
            <div class="grid grid-cols-4 gap-3 px-1 py-1">
              {#each data.badgeCatalog as b (b.code)}
                {@const earned = data.badges.find((x) => x.code === b.code)}
                {@const meta = BADGE_META[b.code]}
                {@const Icon = meta?.icon ?? Sparkles}
                {@const parts = b.label.split(' — ')}
                {@const title = parts[0]}
                {@const desc = parts[1]}
                {@const lv = earned?.level ?? 0}
                {@const famLv = BADGE_LEVELS[b.code]}
                {@const levelName = lv > 0 ? famLv?.names[lv - 1] : undefined}
                {@const isMax = lv > 0 && !!famLv && famLv.thresholds.length > 1 && lv >= famLv.thresholds.length}
                {@const maxLv = famLv?.thresholds.length ?? 0}
                {@const done = lv > 0 && maxLv > 0 && lv >= maxLv}
                {@const color = famLv && famLv.thresholds.length > 1 ? levelColor(maxLv, lv) : famLv?.colors[lv > 0 ? lv - 1 : 0]}
                {@const rewardDays = !earned ? famLv?.rewards[0] : done ? (earned.rewardDays ?? famLv?.rewards[lv - 1]) : famLv?.rewards[lv]}
                {@const prog = badgeProgress(b.code, lv, data)}
                <div data-badge-pop class="group relative flex justify-center">
                  <button
                    type="button"
                    aria-label={`${title} — ${desc}`}
                    aria-haspopup="dialog"
                    aria-expanded={openBadge === b.code}
                    onclick={() => { openBadge = openBadge === b.code ? null : b.code }}
                    class="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                  >
                    <span
                      class="relative flex h-16 w-16 items-center justify-center rounded-full"
                      style={earned ? 'background:linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%);padding:3px' : 'padding:3px'}
                    >
                      <span class={`flex h-full w-full items-center justify-center rounded-full ${earned ? 'bg-card' : 'bg-muted'}`}>
                        <Icon class={`h-8 w-8 transition-transform duration-200 group-hover:scale-125 ${isMax ? 'opacity-70' : ''} ${earned ? '' : 'opacity-45'}`} color={color} />
                      </span>
                      <span class={`absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-card text-white ${earned ? '' : 'bg-muted-foreground/50'}`} style={earned ? `background:${isMax ? 'var(--card)' : 'linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%)'}` : undefined}>
                        {#if earned}
                          {#if isMax}
                            <Ban class="h-4 w-4 text-red-600" />
                          {:else}
                            <span class="text-[10px] font-bold leading-none">{lv}</span>
                          {/if}
                        {:else}
                          <Lock class="h-3 w-3" />
                        {/if}
                      </span>
                    </span>
                  </button>
                  {#if openBadge === b.code}
                    <div
                      use:portal
                      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${levelName ?? title} — ${desc}`}
                      onclick={(e) => { if (e.target === e.currentTarget) openBadge = null }}
                      onkeydown={(e) => { if (e.key === 'Escape') openBadge = null }}
                    >
                      <div class="w-[26rem] max-w-full rounded-3xl border border-border bg-card p-7 text-center shadow-2xl sm:p-8">
                        <div class="relative mx-auto flex h-24 w-24 items-center justify-center rounded-full" style={earned ? 'background:linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%);padding:4px' : 'padding:4px'}>
                          <span class={`flex h-full w-full items-center justify-center rounded-full ${earned ? 'bg-card' : 'bg-muted'}`}>
                            <Icon class={`h-12 w-12 ${isMax ? 'opacity-70' : ''} ${earned ? '' : 'opacity-60'}`} color={color} />
                          </span>
                          <span class={`absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-card text-white ${earned ? '' : 'bg-muted-foreground/50'}`} style={earned ? `background:${isMax ? 'var(--card)' : 'linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%)'}` : undefined}>
                            {#if earned}
                              {#if isMax}
                                <Ban class="h-4 w-4 text-red-600" />
                              {:else}
                                <span class="text-[11px] font-bold leading-none">{lv}</span>
                              {/if}
                            {:else}
                              <Lock class="h-3.5 w-3.5" />
                            {/if}
                          </span>
                        </div>
                        <div class="mt-4 text-xl font-bold">{levelName ?? title}</div>
                        <div class="mt-1 text-sm leading-snug text-muted-foreground">{desc}</div>
                        {#if famLv}
                          <div class="mt-3">
                            <div class="flex items-center justify-center gap-1.5">
                              <span class="text-[11px] font-semibold text-muted-foreground">{L('Level', 'Level')} {lv}/{maxLv}</span>
                              <span class="inline-flex items-center gap-1" aria-hidden="true">
                                {#each famLv.thresholds as _, i (i)}
                                  <span class="h-1.5 w-1.5 rounded-full" style={`background-color:${i < lv ? (famLv.thresholds.length > 1 ? levelColor(maxLv, i + 1) : famLv.colors[i]) : 'var(--muted-foreground)'};opacity:${i < lv ? 1 : 0.3}`}></span>
                                {/each}
                              </span>
                              {#if done}<span class="text-[11px] font-semibold text-muted-foreground">{L('Selesai', 'Complete')}</span>{/if}
                            </div>
                            {#if famLv.thresholds.length > 1}
                              <div class="mt-1 text-[11px] text-muted-foreground">{L('Reward per level: ', 'Reward per level: ')}{famLv.rewards.join(' → ')}</div>
                            {/if}
                          </div>
                        {/if}
                        {#if earned}
                          <div class="mt-3 inline-flex items-center gap-1 rounded-full bg-foreground/15 px-2.5 py-1 text-[11px] font-semibold text-foreground dark:text-foreground">
                            <Check class="h-3 w-3" />{L('diraih', 'earned')} {fmtDate(earned.unlockedAt)}
                          </div>
                        {:else if meta?.hint}
                          <div class="mt-2 text-xs leading-snug text-muted-foreground">{L(meta.hint.id, meta.hint.en)}</div>
                        {/if}
                        {#if prog}
                          <div class="mt-3">
                            <Meter pct={prog.pct} color="var(--ice-strong)" height={5} />
                            <div class="mt-1 text-[11px] text-muted-foreground">{prog.label}</div>
                          </div>
                        {/if}
                        {#if rewardDays}
                          <div class="mt-3 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                            <CalendarDays class="h-3 w-3" />+{rewardDays} {L('hari', 'days')}
                          </div>
                        {/if}
                        <button type="button" class={`${BTN_PRIMARY} mt-5 h-11 w-full`} onclick={() => { openBadge = null }}>{L('Tutup', 'Close')}</button>
                      </div>
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        </div>
      </div>
    </div>
  {/if}

  {#if unlock}
    {@const u = unlock}
    {@const uFam = BADGE_LEVELS[u.code]}
    {@const uMax = uFam?.thresholds.length ?? 0}
    {@const uIsMax = !!uFam && uFam.thresholds.length > 1 && u.level >= uFam.thresholds.length}
    {@const uColor = uFam ? (uFam.thresholds.length > 1 ? levelColor(uMax, u.level) : uFam.colors[u.level - 1] ?? uFam.colors[0]) : undefined}
    {@const UnlockIcon = BADGE_META[u.code]?.icon ?? Sparkles}
    {@const uAnim = BADGE_META[u.code]?.anim}
    {@const uParts = (u.label ?? '').split(' — ')}
    {@const uTitle = uParts[0]}
    {@const uDesc = uParts[1]}
    {@const uName = uFam ? uFam.names[u.level - 1] : uTitle}
    <div
      use:portal
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${L('Lencana diraih!', 'Badge earned!')} ${uName ?? ''}`}
      onclick={(e) => { if (e.target === e.currentTarget) unlocks = unlocks.slice(1) }}
    >
      <div class="badge-pop w-[26rem] max-w-full rounded-3xl border border-border bg-card p-7 text-center shadow-2xl sm:p-8">
        <div class="relative mx-auto flex h-24 w-24 items-center justify-center rounded-full text-white" style={`background-color:${uColor ?? 'var(--foreground)'}`}>
          <UnlockIcon class={`h-12 w-12 ${uIsMax ? 'opacity-70' : uAnim ?? ''}`} />
          {#if uIsMax}
            <span class="absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-card bg-card"><Ban class="h-4 w-4 text-red-600" /></span>
          {/if}
        </div>
        <div class="mt-4 text-xl font-bold">{L('Lencana diraih!', 'Badge earned!')}</div>
        <div class="mt-1 text-base font-semibold">{uName}{#if uFam && uMax > 1}<span class="text-muted-foreground"> · {L('Level', 'Level')} {u.level}/{uMax}</span>{/if}</div>
        {#if uDesc}<div class="mt-1.5 text-sm leading-snug text-muted-foreground">{uDesc}</div>{/if}
        {#if u.rewardDays > 0}
          <div class="mt-4 rounded-xl bg-emerald-500/15 px-3 py-3.5 text-base font-semibold text-emerald-700 dark:text-emerald-400">
            <span class="inline-flex items-center gap-1.5"><CalendarDays class="h-4 w-4" />+{u.rewardDays} {L('hari masa aktif', 'days of active time')}</span>
            <div class="mt-0.5 text-xs font-normal">{L('Masa aktif perangkatmu diperpanjang.', 'Your device access has been extended.')}</div>
          </div>
        {/if}
        {#if unlocks.length > 1}<div class="mt-2 text-[11px] text-muted-foreground">1 / {unlocks.length}</div>{/if}
        <button type="button" class={`${BTN_PRIMARY} mt-5 h-11 w-full`} onclick={() => { unlocks = unlocks.slice(1) }}>{unlocks.length > 1 ? L('Lanjut', 'Next') : L('Hebat!', 'Great!')}</button>
      </div>
    </div>
  {/if}
</div>
