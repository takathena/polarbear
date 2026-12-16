<script lang="ts">
  import { Bell, Menu, Sun, Moon, PanelLeftClose, PanelLeftOpen, X } from 'lucide-svelte'
  import Sidebar from './Sidebar.svelte'
  import LangToggle from './LangToggle.svelte'
  import { t } from '../lib/i18n'
  import { pbGet } from '../lib/pb'
  import { lang, sidebarW, setView, setSidebarWValue } from '../lib/store'
  import { dark, toggleDark } from '../lib/theme'
  import { cn } from '../lib/utils'

  let { title }: { title: string } = $props()

  let mobileOpen = $state(false)
  let unread = $state(0)

  $effect(() => {
    let alive = true
    const load = () =>
      pbGet<{ unread: number }>('/api/alerts?count=1')
        .then((d) => {
          if (alive) unread = d.unread
        })
        .catch(() => {})
    load()
    const iv = setInterval(load, 45000)
    return () => {
      alive = false
      clearInterval(iv)
    }
  })

  const closeMobile = () => {
    mobileOpen = false
  }
  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && mobileOpen) closeMobile()
  }

  const BTN_BASE =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive"
  const BTN_GHOST = 'rounded-[4px] hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]'
  const BTN_ICON = 'size-9'
</script>

<svelte:window onkeydown={onWindowKeyDown} />

<header
  class="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border/60 bg-background/50 pl-4 pr-3 backdrop-blur-md md:pr-6 relative"
>
  <button
    type="button"
    class={cn(BTN_BASE, BTN_GHOST, BTN_ICON, 'rounded-full hover:bg-transparent dark:hover:bg-transparent lg:hidden')}
    aria-label="Menu"
    onclick={() => (mobileOpen = true)}
  >
    <Menu class="h-5 w-5" />
  </button>

  <button
    type="button"
    class={cn(
      BTN_BASE,
      BTN_GHOST,
      BTN_ICON,
      'hidden rounded-full hover:bg-transparent dark:hover:bg-transparent lg:inline-flex',
    )}
    aria-label={$sidebarW > 0
      ? $lang === 'id'
        ? 'Sembunyikan sidebar'
        : 'Hide sidebar'
      : $lang === 'id'
        ? 'Tampilkan sidebar'
        : 'Show sidebar'}
    title={$sidebarW > 0
      ? $lang === 'id'
        ? 'Sembunyikan sidebar'
        : 'Hide sidebar'
      : $lang === 'id'
        ? 'Tampilkan sidebar'
        : 'Show sidebar'}
    onclick={() => setSidebarWValue($sidebarW > 0 ? 0 : 258)}
  >
    {#if $sidebarW > 0}
      <PanelLeftClose class="h-5 w-5" />
    {:else}
      <PanelLeftOpen class="h-5 w-5" />
    {/if}
  </button>

  <div class="min-w-0 flex-1">
    <div class="truncate text-[15px] font-semibold tracking-tight">{title}</div>
    <div class="hidden text-[10px] uppercase tracking-[0.16em] text-muted-foreground sm:block">
      PolarBear · Monitoring
    </div>
  </div>

  <div class="flex items-center gap-2">
    <button
      type="button"
      class={cn(BTN_BASE, BTN_GHOST, BTN_ICON, 'rounded-full hover:bg-transparent dark:hover:bg-transparent')}
      aria-label="Toggle theme"
      onclick={toggleDark}
    >
      <span class="relative inline-flex h-4 w-4 items-center justify-center">
        <Sun
          class={`absolute h-4 w-4 transition-all duration-300 ${$dark ? 'rotate-90 scale-0 opacity-0' : 'rotate-0 scale-100 opacity-100'}`}
        />
        <Moon
          class={`absolute h-4 w-4 transition-all duration-300 ${$dark ? 'rotate-0 scale-100 opacity-100' : '-rotate-90 scale-0 opacity-0'}`}
        />
      </span>
    </button>
    <LangToggle />
    <button
      type="button"
      class={cn(
        BTN_BASE,
        BTN_GHOST,
        BTN_ICON,
        'relative rounded-full bg-background/40 hover:bg-transparent dark:hover:bg-transparent',
      )}
      aria-label={t($lang, 'navAlerts')}
      onclick={() => setView('alerts')}
    >
      <Bell class="h-4 w-4" />
      {#if unread > 0}
        <span
          class="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground text-background px-1 text-[9px] font-bold leading-none"
        >
          {unread > 9 ? '9+' : unread}
        </span>
      {/if}
    </button>
  </div>
</header>

{#if mobileOpen}
  <div class="fixed inset-0 z-50 lg:hidden">
    <button
      type="button"
      aria-label="Close"
      class="absolute inset-0 bg-black/50 animate-in fade-in-0 duration-200"
      onclick={closeMobile}
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      class="absolute inset-y-0 left-0 z-50 flex h-full w-64 flex-col gap-4 border-r border-border/60 bg-sidebar p-0 shadow-lg animate-in slide-in-from-left duration-200"
    >
      <span class="sr-only">Menu</span>
      <button
        type="button"
        aria-label="Close"
        class="ring-offset-background focus:ring-ring absolute top-4 right-4 z-10 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none"
        onclick={closeMobile}
      >
        <X class="size-4" />
        <span class="sr-only">Close</span>
      </button>
      <div class="h-full min-h-0 flex-1">
        <Sidebar innerOnly onNavigate={closeMobile} />
      </div>
    </div>
  </div>
{/if}
