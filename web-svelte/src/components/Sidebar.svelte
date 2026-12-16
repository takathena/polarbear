<script lang="ts">
  import { untrack } from 'svelte'
  import { toast } from '../lib/toast'
  import { t, type DictKey } from '../lib/i18n'
  import { pbGet, type ViewKey } from '../lib/pb'
  import {
    lang,
    view,
    session,
    devices,
    selectedDeviceId,
    sidebarW,
    setView,
    setSession,
    setSelectedDeviceId,
    setSidebarWValue,
  } from '../lib/store'
  import { cn } from '../lib/utils'
  import {
    LayoutDashboard,
    RadioTower,
    Bell,
    BarChart3,
    ShieldCheck,
    Settings,
    MonitorSmartphone,
    LogOut,
    GitCompareArrows,
    Trophy,
    Layers,
    ChevronDown,
  } from 'lucide-svelte'

  // Desktop Sidebar (chrome.tsx `Sidebar`) by default; `innerOnly` renders the
  // SidebarInner content alone for the Topbar mobile drawer (Sheet replacement).
  let { onNavigate, innerOnly = false }: { onNavigate?: () => void; innerOnly?: boolean } = $props()

  type NavItem = {
    key: ViewKey
    label: DictKey
    icon: typeof LayoutDashboard
    ownerOnly?: boolean
  }
  const GROUPS: { title: string; items: NavItem[] }[] = [
    {
      title: 'Monitor',
      items: [
        { key: 'dashboard', label: 'navDashboard', icon: LayoutDashboard },
        { key: 'devices', label: 'navDevices', icon: RadioTower },
        { key: 'alerts', label: 'navAlerts', icon: Bell },
      ],
    },
    {
      title: 'Analitik',
      items: [
        { key: 'reports', label: 'navReports', icon: BarChart3 },
        { key: 'compare', label: 'navCompare', icon: GitCompareArrows },
        { key: 'progress', label: 'navProgress', icon: Trophy },
        { key: 'groups', label: 'navGroups', icon: Layers },
      ],
    },
    {
      title: 'Operasional',
      items: [
        { key: 'admin', label: 'navAdmin', icon: ShieldCheck, ownerOnly: true },
        { key: 'settings', label: 'navSettings', icon: Settings },
      ],
    },
  ]

  const isOwner = $derived($session?.role === 'admin')
  const items = $derived(GROUPS.flatMap((g) => g.items).filter((i) => !i.ownerOnly || isOwner))

  // --- NavList: unread badge (refetch on view change + 45s interval, as React) ---
  let unread = $state(0)
  $effect(() => {
    void $view
    let alive = true
    const load = () => {
      pbGet<{ unread: number }>('/api/alerts?count=1')
        .then((d) => {
          if (alive) unread = d.unread
        })
        .catch(() => {})
    }
    load()
    const iv = setInterval(load, 45000)
    return () => {
      alive = false
      clearInterval(iv)
    }
  })

  // --- NavList: sliding ghost behind the current page ---
  let navEl = $state<HTMLElement | null>(null)
  let ghost = $state<{ top: number; h: number; ready: boolean }>({ top: 0, h: 36, ready: false })
  $effect(() => {
    void $view
    void items.length
    const nav = navEl
    if (!nav) return
    const measure = () =>
      untrack(() => {
        const el = nav.querySelector<HTMLElement>('[aria-current="page"]')
        if (!el) {
          if (ghost.ready) ghost = { ...ghost, h: 0 }
          return
        }
        ghost = { top: el.offsetTop, h: el.offsetHeight, ready: true }
      })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(nav)
    return () => ro.disconnect()
  })

  // --- SidebarInner state ---
  const visibleDevices = $derived(
    $devices.filter((d) => $session?.role === 'admin' || d.owner?.id === $session?.id),
  )
  const selectedDevice = $derived(visibleDevices.find((d) => d.id === $selectedDeviceId))
  const initials = $derived(
    $session
      ? $session.name
          .split(' ')
          .map((w) => w[0])
          .slice(0, 2)
          .join('')
          .toUpperCase()
      : '',
  )

  const handleDeviceChange = (e: Event & { currentTarget: HTMLSelectElement }) => {
    setSelectedDeviceId(e.currentTarget.value)
    onNavigate?.()
  }

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' })
    } catch {
      /* offline ok */
    }
    setSession(null)
    setView('dashboard')
    toast.success(t($lang, 'loggedOut'))
  }

  // --- desktop resize handle (chrome.tsx Sidebar) ---
  const w = $derived(Math.min($sidebarW, 258))
  const onResizeDown = (e: PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = w
    const move = (ev: PointerEvent) => {
      const raw = startW + ev.clientX - startX
      setSidebarWValue(raw < 90 ? 0 : raw)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const onResizeKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      setSidebarWValue(w + 12)
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      setSidebarWValue(w - 12)
    }
  }

  const BTN_BASE =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive"
  const BTN_GHOST = 'rounded-[4px] hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
</script>

{#snippet sidebarInner()}
  <div class="flex h-full flex-col">
    <div class="flex items-center gap-3 px-5 pb-5 pt-5">
      <div class="min-w-0 leading-tight">
        <div class="truncate text-[15px] font-bold tracking-tight">{t($lang, 'appName')}</div>
        <div class="truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Solar Command Center
        </div>
      </div>
    </div>

    <div class="px-5 pb-4">
      <div class="relative">
        <MonitorSmartphone
          class="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 shrink-0 -translate-y-1/2 opacity-70"
        />
        <select
          value={$selectedDeviceId ?? ''}
          onchange={handleDeviceChange}
          aria-label={t($lang, 'selectDevice')}
          class={cn(
            'dark:bg-input/30 border-input flex h-9 w-full min-w-0 appearance-none items-center rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50',
            'h-9 w-full min-w-0 rounded-full border-border/60 bg-background/50 pl-9 pr-8 text-xs',
          )}
        >
          <option value="" disabled hidden>{selectedDevice?.name ?? t($lang, 'selectDevice')}</option>
          {#each visibleDevices as d (d.id)}
            <option value={d.id}>{d.name}</option>
          {/each}
        </select>
        <ChevronDown
          class="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 shrink-0 -translate-y-1/2 opacity-70"
        />
      </div>
    </div>

    <div class="flex-1 overflow-y-auto" style="scrollbar-width: thin">
      <nav
        bind:this={navEl}
        class="relative flex flex-col gap-0.5 px-2 pb-3 [--ui-sb-active:color-mix(in_oklab,var(--foreground)_10%,var(--sidebar))] [--ui-sb-hover:color-mix(in_oklab,var(--foreground)_3.2%,transparent)]"
        aria-label="Main"
      >
        <div
          aria-hidden="true"
          class="pointer-events-none absolute left-2 right-2 rounded-[10px] bg-[var(--ui-sb-active)]"
          style={`top:${ghost.top}px;height:${ghost.h}px;opacity:${ghost.ready ? 1 : 0};transition:${ghost.ready ? 'top 300ms cubic-bezier(0.16,1,0.3,1), height 300ms cubic-bezier(0.16,1,0.3,1), opacity 150ms' : 'none'}`}
        ></div>
        {#each items as item (item.key)}
          {@const Icon = item.icon}
          {@const active = $view === item.key}
          <button
            type="button"
            onclick={() => {
              setView(item.key)
              onNavigate?.()
            }}
            aria-current={active ? 'page' : undefined}
            class={`relative z-[1] flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] pl-[14px] pr-2 text-left text-[13.5px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring/50 ${
              active
                ? 'font-medium text-foreground'
                : 'font-normal text-muted-foreground hover:bg-[var(--ui-sb-hover)] hover:text-foreground'
            }`}
          >
            <span
              aria-hidden="true"
              class={`pointer-events-none absolute left-1 top-1/2 h-3.5 w-[2.5px] -translate-y-1/2 rounded-full bg-primary transition-opacity duration-150 ${active ? 'opacity-100' : 'opacity-0'}`}
            ></span>
            <span class="relative flex size-4 shrink-0 items-center justify-center">
              <Icon class="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span
              class="min-w-0 flex-1 overflow-clip whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)]"
              >{t($lang, item.label)}</span
            >
            {#if item.key === 'alerts' && unread > 0}
              <span
                aria-hidden="true"
                class="pointer-events-none absolute right-1.5 top-1/2 -mt-[9px] flex h-[18px] min-w-[18px] items-center justify-center overflow-hidden rounded-full bg-primary px-[5px] text-[11px] font-medium leading-[1.15] tabular-nums text-primary-foreground"
                >{unread > 9 ? '9+' : unread}</span
              >
            {/if}
          </button>
        {/each}
      </nav>
    </div>

    <div class="border-t border-border/60 p-3">
      <div class="flex items-center gap-3 rounded-xl px-2 py-2">
        <div
          class="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-energy/30 to-battery/30 text-xs font-bold text-foreground ring-1 ring-border"
        >
          {initials}
        </div>
        <div class="min-w-0 flex-1">
          <div class="truncate text-[12px] font-semibold">{$session?.name}</div>
          <div class="truncate text-[10px] text-muted-foreground">{$session?.email}</div>
        </div>
        <button
          type="button"
          class={cn(
            BTN_BASE,
            BTN_GHOST,
            'size-9',
            'h-8 w-8 rounded-full text-muted-foreground hover:text-foreground',
          )}
          title={t($lang, 'logoutTitle')}
          onclick={logout}
        >
          <LogOut class="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  </div>
{/snippet}

{#if innerOnly}
  {@render sidebarInner()}
{:else}
  <aside
    style={`width:${w}px;${w === 0 ? 'border-right-width:0;' : ''}`}
    class="sticky top-0 hidden h-screen shrink-0 border-r border-border/60 bg-sidebar lg:flex lg:flex-col"
  >
    <div style={`width:${w}px`} class="h-full shrink-0 overflow-hidden">
      {@render sidebarInner()}
    </div>
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={$lang === 'id' ? 'Ubah ukuran sidebar' : 'Resize sidebar'}
      aria-valuenow={Math.round(w)}
      tabindex="0"
      title={$lang === 'id'
        ? 'Geser untuk ubah ukuran, di bawah 90px hilang, klik dua kali untuk reset'
        : 'Drag to resize, below 90px hides, double-click to reset'}
      onpointerdown={onResizeDown}
      ondblclick={() => setSidebarWValue(258)}
      onkeydown={onResizeKeyDown}
      class="absolute -right-1 top-0 z-20 h-full w-2 cursor-col-resize touch-none outline-none transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/15"
    ></div>
  </aside>
{/if}
