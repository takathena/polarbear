<script lang="ts">
  import { onMount } from 'svelte'
  import { get } from 'svelte/store'
  import { Eye, EyeOff, ShieldCheck, ArrowRight } from 'lucide-svelte'
  import BearLogo from './components/BearLogo.svelte'
  import LangToggle from './components/LangToggle.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import Topbar from './components/Topbar.svelte'
  import EnergyFlow from './components/EnergyFlow.svelte'
  import DashboardView from './components/Dashboard.svelte'
  import DevicesView from './components/Devices.svelte'
  import AlertsView from './components/Alerts.svelte'
  import ReportsView from './components/Reports.svelte'
  import SubscriptionView from './components/Subscription.svelte'
  import SubscriptionExpiredBanner from './components/SubscriptionExpiredBanner.svelte'
  import SettingsView from './components/Settings.svelte'
  import AdminView from './components/Admin.svelte'
  import CompareView from './components/CompareView.svelte'
  import ProgressView from './components/ProgressView.svelte'
  import GroupsView from './components/GroupsView.svelte'
  import {
    lang,
    view,
    session,
    refreshTick,
    setSession,
    setDevices,
    setProfiles,
    selectedDeviceId,
    setSelectedDeviceId,
    bumpRefresh,
  } from './lib/store'
  import { t, type DictKey } from './lib/i18n'
  import { toast } from './lib/toast'
  import { cn } from './lib/utils'
  import { pbGet, pbPost, type DeviceRow, type ProfileRow, type SessionUser } from './lib/pb'

  type MetaUser = {
    id: string
    name: string
    email: string
    role: string
    isActive?: boolean
    rateRpPerKwh: number
  }
  type Meta = {
    user: SessionUser
    users: MetaUser[]
    profiles: ProfileRow[]
    appSettings: Record<string, string>
  }

  const VIEW_TITLES: Record<string, DictKey> = {
    dashboard: 'dashTitle',
    devices: 'devTitle',
    alerts: 'alertTitle',
    reports: 'repTitle',
    subscription: 'progTitle',
    settings: 'setTitle',
    admin: 'adminTitle',
    compare: 'cmpTitle',
    progress: 'progTitle',
    groups: 'grpTitle',
  }

  const BTN_BASE =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive"
  const BTN_DEFAULT = 'bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]'
  const BTN_OUTLINE =
    'border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white'
  const BTN_SIZE_DEFAULT = 'h-9 px-4 py-1.5 has-[>svg]:px-3.5'
  const BTN_SIZE_SM = 'h-8 gap-1.5 px-3 has-[>svg]:px-2.5'
  const INPUT_BASE =
    'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive'
  const SKELETON_BASE = 'bg-accent animate-pulse rounded-md'

  let booted = $state(false)
  // Bulan terpilih di Progres; heatmap Langganan di bawahnya menyorot bulan yang sama.
  let selMonth = $state<string | null>(null)
  const setSelMonth = (v: string | null) => {
    selMonth = v
  }
  // Section Langganan di bawah Progres dimuat malas saat placeholdernya masuk viewport,
  // supaya Plotly CDN + 13 request laporan + fetch rencana tidak membebani buka pertama Progres.
  let subNear = $state(false)
  let subAnchorEl = $state<HTMLDivElement | null>(null)
  $effect(() => {
    const currentView = $view
    if (currentView !== 'progress' && currentView !== 'subscription') return
    if (subNear) return
    const el = subAnchorEl
    if (!el || typeof IntersectionObserver === 'undefined') {
      subNear = true
      return
    }
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          subNear = true
          io.disconnect()
        }
      },
      { rootMargin: '0px 0px -45% 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  })

  // /admin route (DR-13): route khusus owner di aplikasi yang sama
  const isAdminRoute = window.location.pathname.startsWith('/admin')

  // boot: validasi sesi via cookie
  onMount(() => {
    let alive = true
    pbGet<{ user: SessionUser; unread: number }>('/api/auth/me')
      .then((r) => {
        if (alive) setSession(r.user)
      })
      .catch(() => {
        if (alive) setSession(null)
      })
      .finally(() => {
        if (alive) booted = true
      })
    return () => {
      alive = false
    }
  })

  $effect(() => {
    if (!$session) return
    void $refreshTick
    let alive = true
    pbGet<Meta>('/api/meta')
      .then((m) => {
        if (!alive) return
        setProfiles(m.profiles)
        booted = true
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  })

  $effect(() => {
    const sess = $session
    if (!sess) return
    void $refreshTick
    let alive = true
    const load = () => {
      pbGet<{ devices: DeviceRow[] }>('/api/devices')
        .then((d) => {
          if (!alive) return
          setDevices(d.devices)
          const visible = d.devices.filter(
            (x) => sess.role === 'admin' || x.owner?.id === sess.id,
          )
          const sel = get(selectedDeviceId)
          if (!visible.length) setSelectedDeviceId(null)
          else if (!sel || !visible.some((x) => x.id === sel)) setSelectedDeviceId(visible[0].id)
        })
        .catch(() => {})
    }
    load()
    const iv = setInterval(load, 60000)
    return () => {
      alive = false
      clearInterval(iv)
    }
  })

  const title = $derived(t($lang, VIEW_TITLES[$view] ?? 'dashTitle'))

  // --- LoginScreen state (React: komponen terpisah di file yang sama) ---
  let email = $state('')
  let password = $state('')
  let showPw = $state(false)
  let busy = $state(false)

  const submitLogin = async () => {
    if (!email || !password) return
    busy = true
    try {
      const r = await pbPost<{ user: SessionUser }>('/api/auth/login', { email, password })
      setSession(r.user)
      bumpRefresh()
      toast.success(`${t($lang, 'loginTitle')} — ${r.user.name}`)
    } catch (e) {
      const err = e as { data?: { error?: string }; status?: number }
      if (err?.status === 429) toast.error(t($lang, 'loginLocked'))
      else toast.error(t($lang, 'loginBad'))
    }
    busy = false
  }

  const exitImpersonation = async () => {
    try {
      await pbPost('/api/admin/impersonate-stop', {})
      const r = await pbGet<{ user: SessionUser }>('/api/auth/me')
      setSession(r.user)
      bumpRefresh()
      toast.success('Kembali ke akun admin')
    } catch {
      toast.error('Gagal keluar dari mode bantuan')
    }
  }
</script>

{#if isAdminRoute && booted && (!$session || $session.role !== 'admin')}
  <div class="min-h-screen grid place-items-center bg-background px-4">
    <div class="text-center space-y-3 fade-up">
      <ShieldCheck class="h-10 w-10 text-muted-foreground/40 mx-auto" />
      <p class="text-sm text-muted-foreground">
        {$session ? t($lang, 'adminOnlyArea') : t($lang, 'loginTitle')}
      </p>
      <button
        type="button"
        class={cn(BTN_BASE, BTN_OUTLINE, BTN_SIZE_DEFAULT, 'rounded-full')}
        onclick={() => {
          window.location.href = '/'
        }}
      >
        {t($lang, 'navDashboard')}
      </button>
    </div>
  </div>
{:else if !booted}
  <div class="min-h-screen grid place-items-center bg-background">
    <div class="space-y-4 w-full max-w-md px-4">
      <div class="grid place-items-center">
        <div class={cn(SKELETON_BASE, 'h-16 w-16 rounded-3xl')}></div>
      </div>
      <div class={cn(SKELETON_BASE, 'h-6 w-48 mx-auto')}></div>
      <div class={cn(SKELETON_BASE, 'h-11 w-full rounded-xl')}></div>
      <div class={cn(SKELETON_BASE, 'h-11 w-full rounded-xl')}></div>
    </div>
  </div>
{:else if !$session}
  <div class="relative min-h-screen overflow-hidden">
    <div class="pointer-events-none absolute inset-0" aria-hidden="true"></div>

    <div
      class="relative mx-auto grid min-h-screen w-full max-w-7xl content-center items-stretch gap-10 px-5 py-8 lg:grid-cols-[1.1fr_minmax(400px,0.9fr)] lg:px-10"
    >
      <section class="hidden flex-col justify-center lg:flex">
        <h1 class="max-w-2xl text-4xl font-bold leading-[1.08] tracking-tight xl:text-[3rem]">
          {#if $lang === 'id'}
            Seluruh energi rumah,<br /><span class="text-gradient">dalam satu layar.</span>
          {:else}
            Every watt of your home,<br /><span class="text-gradient">on one screen.</span>
          {/if}
        </h1>
        <div class="mt-8 rounded-3xl border border-border/60 bg-card/90 p-2">
          <EnergyFlow online pvW={3240} loadW={780} battW={-1460} soc={78} gridW={0} />
        </div>
      </section>

      <section class="mx-auto flex w-full max-w-md flex-col">
        <div class="pb-card flex flex-1 flex-col justify-center p-6 md:p-7">
          <div class="mb-6 flex items-start justify-between gap-3">
            <div>
              <h2 class="text-xl font-bold tracking-tight">{t($lang, 'loginTitle')}</h2>
              <p class="mt-1 text-xs text-muted-foreground">{t($lang, 'loginSubReal')}</p>
            </div>
            <LangToggle />
          </div>

          <form
            class="space-y-4"
            onsubmit={(e) => {
              e.preventDefault()
              submitLogin()
            }}
          >
            <label class="block space-y-1.5">
              <span
                class="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                >{t($lang, 'loginEmail')}</span
              >
              <input
                type="email"
                autocomplete="username"
                required
                autofocus
                class={cn(INPUT_BASE, 'h-11 rounded-xl bg-background/60')}
                bind:value={email}
                placeholder="nama@domain.id"
              />
            </label>
            <label class="block space-y-1.5">
              <span
                class="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                >{t($lang, 'loginPassword')}</span
              >
              <div class="relative">
                <input
                  type={showPw ? 'text' : 'password'}
                  autocomplete="current-password"
                  required
                  class={cn(INPUT_BASE, 'h-11 rounded-xl bg-background/60 pr-10')}
                  bind:value={password}
                />
                <button
                  type="button"
                  aria-label={showPw ? 'hide' : 'show'}
                  onclick={() => (showPw = !showPw)}
                  class="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
                >
                  {#if showPw}
                    <EyeOff class="h-4 w-4" />
                  {:else}
                    <Eye class="h-4 w-4" />
                  {/if}
                </button>
              </div>
            </label>
            <button
              type="submit"
              class={cn(
                BTN_BASE,
                BTN_DEFAULT,
                BTN_SIZE_DEFAULT,
                'h-11 w-full rounded-xl font-semibold shadow-lg shadow-primary/20',
              )}
              disabled={busy || !email || !password}
            >
              {#if busy}
                <span class="inline-flex items-center gap-2"
                  ><span
                    class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground"
                  />{$lang === 'id' ? 'Memeriksa…' : 'Checking…'}</span
                >
              {:else}
                {t($lang, 'loginBtn')}<ArrowRight class="ml-1 h-4 w-4" />
              {/if}
            </button>
          </form>

          <div
            class="mt-5 flex items-start gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5 text-[10px] leading-relaxed text-muted-foreground"
          >
            <ShieldCheck class="mt-0.5 h-3.5 w-3.5 shrink-0 text-energy" />
            <span
              >{$lang === 'id'
                ? 'Koneksi terenkripsi. Lupa kata sandi? Hubungi admin PolarBear untuk reset aman.'
                : 'Encrypted connection. Forgot your password? Contact a PolarBear admin for a secure reset.'}</span
            >
          </div>
        </div>
      </section>
    </div>
  </div>
{:else}
  <div
    class="min-h-screen flex bg-background"
    style={`--stick-offset: ${$session.impersonated ? '116px' : '72px'}`}
  >
    <Sidebar />
    <div class="flex-1 flex flex-col min-w-0">
      <Topbar {title} />
      {#if $session.impersonated}
        <div
          class="sticky top-16 z-30 flex items-center justify-center gap-3 bg-foreground text-background px-4 py-2 text-xs font-semibold border-b border-foreground"
        >
          MODE BANTUAN — akun admin melihat akun {$session.email} (baca-saja)
          <button
            type="button"
            class={cn(
              BTN_BASE,
              BTN_OUTLINE,
              BTN_SIZE_SM,
              'h-7 rounded-full border-current bg-transparent text-current shadow-none hover:bg-foreground/10',
            )}
            onclick={exitImpersonation}
          >
            Keluar mode bantuan
          </button>
        </div>
      {/if}
      <main class="flex-1 w-full max-w-[1440px] mx-auto p-3 md:p-6">
        {#key $view}
          <div class="fade-up">
            {#if $view === 'dashboard'}
              <DashboardView />
            {:else if $view === 'devices'}
              <DevicesView lang={$lang} />
            {:else if $view === 'alerts'}
              <AlertsView lang={$lang} />
            {:else if $view === 'reports'}
              <ReportsView lang={$lang} />
            {:else if $view === 'settings'}
              <SettingsView lang={$lang} />
            {:else if $view === 'compare'}
              <CompareView lang={$lang} />
            {:else if $view === 'progress' || $view === 'subscription'}
              <div class="space-y-4">
                <SubscriptionExpiredBanner lang={$lang} />
                <ProgressView lang={$lang} {selMonth} {setSelMonth} />
                {#if subNear}
                  <SubscriptionView lang={$lang} highlightMonth={selMonth} hideExpiredBanner={true} />
                {:else}
                  <div bind:this={subAnchorEl} aria-hidden="true"
                    ><div class={cn(SKELETON_BASE, 'h-[420px] rounded-xl')}></div></div
                  >
                {/if}
              </div>
            {:else if $view === 'groups'}
              <GroupsView lang={$lang} />
            {:else if $view === 'admin'}
              <AdminView lang={$lang} />
            {/if}
          </div>
        {/key}
      </main>
      <footer
        class="mt-auto border-t border-border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground"
      >
        <span class="flex items-center gap-1.5">
          <BearLogo size={14} /> PolarBear v1.1 · {t($lang, 'appTag')}
        </span>
        <span>ESP32 · MicroPython · Modbus RS485 · {t($lang, 'about')}</span>
      </footer>
    </div>
  </div>
{/if}
