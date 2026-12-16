<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export interface LiquidTab {
    value: string
    label: Snippet | string
    icon?: Snippet
    /** Required when `label` isn't text. */
    ariaLabel?: string
    /** Renders a link and reports aria-current instead of a tab. */
    href?: string
    disabled?: boolean
    /** The drop's colour on this tab, any CSS colour. Defaults to var(--primary). */
    color?: string
    /** The label's colour on the drop. Defaults to var(--primary-foreground). */
    foreground?: string
    /** The id of the panel this tab shows. */
    panelId?: string
  }

  export interface LiquidTabsProps {
    tabs: LiquidTab[]
    value?: string
    defaultValue?: string
    onValueChange?: (value: string) => void
    /** Accessible name of the row. */
    label: string
    /** 32px, 40px or 48px tall. */
    size?: 'sm' | 'md' | 'lg'
    /** Fill the parent with equal tabs. */
    block?: boolean
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    [key: string]: unknown
  }

  let counter = 0
  const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
  const n1 = (n: number) => Math.round(n * 100) / 100

  /** How far the highlight can draw out past its width, in heights, however far it's going. */
  const REACH = 0.45
  /** The most the waist pinches, as a share of the height. */
  const PINCH = 0.2

  /** One half's outline, end cap to waist: `tip` is the middle of the waist. */
  function half(capX: number, tipX: number, top: number, bottom: number, thin: number, side: 1 | -1) {
    const cy = (top + bottom) / 2
    const r = Math.min((bottom - top) / 2, Math.abs(tipX - capX))
    const start = capX + side * r
    const pull = (tipX - start) * 0.56
    const edge = (y: number, tipY: number) => `${n1(start + pull)} ${n1(y)} ${n1(tipX - pull)} ${n1(tipY)} ${n1(tipX)} ${n1(tipY)}`
    const sweep = side === 1 ? 1 : 0
    return {
      start: { x: n1(start), top: n1(cy - r), bottom: n1(cy + r) },
      r: n1(r),
      sweep,
      toTip: { top: edge(cy - r, cy - thin), bottom: edge(cy + r, cy + thin) },
      tipTop: n1(cy - thin),
      tipBottom: n1(cy + thin),
      backTop: `${n1(tipX - pull)} ${n1(cy - thin)} ${n1(start + pull)} ${n1(cy - r)} ${n1(start)} ${n1(cy - r)}`,
      backBottom: `${n1(tipX - pull)} ${n1(cy + thin)} ${n1(start + pull)} ${n1(cy + r)} ${n1(start)} ${n1(cy + r)}`,
    }
  }

  /**
   * The outline from its left and right edges, its resting width, and its top and bottom. A pure function: any interruption
   * is just another pair of edges, so it never has to restart anything.
   */
  export function liquidPath(left: number, right: number, rest: number, top: number, bottom: number) {
    const height = bottom - top
    const width = right - left
    const mid = (left + right) / 2
    const drawn = clamp((width - rest) / (height * REACH), 0, 1)
    const thin = (height / 2) * (1 - PINCH * drawn * (2 - drawn))
    const a = half(left, mid, top, bottom, thin, 1)
    const c = half(right, mid, top, bottom, thin, -1)
    return (
      `M${a.start.x} ${a.start.top}C${a.toTip.top}C${c.backTop}` +
      `A${c.r} ${c.r} 0 0 1 ${c.start.x} ${c.start.bottom}` +
      `C${c.toTip.bottom}C${a.backBottom}` +
      `A${a.r} ${a.r} 0 0 1 ${a.start.x} ${a.start.top}Z`
    )
  }
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { INTERACTION_FOCUS, MATERIAL_RECESS, createSpring, rubberBand, reducedMotion, type Spring } from '../lib/motion'

  /* ─────────────────────────────────────────────────────────
   * LIQUID TABS: a selection with a little surface tension
   *
   *   pick     the edge in front leads and the edge behind follows a
   *            moment later, so the highlight draws out slightly and
   *            its middle pinches, then it's a pill again. About 0.3s,
   *            with no overshoot: you can notice
   *            it, and you can use it all day without noticing it
   *   far      the same on a long jump: how far it can draw out has a
   *            limit, so the distance never makes it louder
   *   labels   each label turns exactly where the highlight touches
   *            it, because the same outline clips the light copy
   *   colour   with a colour per tab, the new one comes in from the
   *            front and the old one leaves with the tail
   *
   * The outline is one pure function of three springs, written to one
   * path per frame. No filter, no layout, no render while it moves.
   * ───────────────────────────────────────────────────────── */

  const SIZES = {
    sm: { row: 'h-8 p-[3px]', tab: 'px-3 text-[12.5px] gap-1.5 [&_svg]:size-3.5' },
    md: { row: 'h-10 p-1', tab: 'px-4 text-[13.5px] gap-2 [&_svg]:size-4' },
    lg: { row: 'h-12 p-[5px]', tab: 'px-5 text-[15px] gap-2 [&_svg]:size-[18px]' },
  } as const

  // Both critically damped, so nothing overshoots. The front is a touch quicker, and the difference is the whole effect.
  const FRONT = { stiffness: 620, damping: 49.8 }
  const BEHIND = { stiffness: 380, damping: 39 }
  const WIDTH = { stiffness: 450, damping: 42.4 }

  const colorOf = (tab?: LiquidTab) => tab?.color ?? 'var(--primary)'

  type Mark = { x: number; w: number }

  let { tabs, value = $bindable(undefined), defaultValue, onValueChange, label, size = 'md', block, className = '', class: klass = '', ...rest }: LiquidTabsProps = $props()

  const reduced = $derived($reducedMotion)
  let own = $state<string | undefined>(defaultValue ?? tabs[0]?.value)
  const current = $derived<string | undefined>(value !== undefined ? value : own)
  let measured = $state(false)
  let hovered = $state<string | null>(null)

  let rowEl: HTMLDivElement | undefined
  let pathEl: SVGPathElement | undefined
  let sheenEl: SVGPathElement | undefined
  let lightEl: HTMLDivElement | undefined
  let flowEl: SVGLinearGradientElement | undefined
  let fromStopEl: SVGStopElement | undefined
  let toStopEl: SVGStopElement | undefined
  const uid = `lt${++counter}`
  const flowId = `${uid}-flow`
  const sheenId = `${uid}-sheen`
  let springs: { left: Spring; right: Spring; rest: Spring } | null = null
  const motionState = { top: 0, bottom: 0, heading: 1, target: 0, flowing: false, frontFrom: 0, tailFrom: 0, tailTo: 0 }
  const marks = new Map<string, Mark>()

  const paint = () => {
    const s = springs
    if (!s) return
    const m = motionState
    const rest = s.rest.get()
    const height = m.bottom - m.top
    const most = rest + height * REACH
    let left = s.left.get()
    let right = s.right.get()
    // On a long jump the tail is carried along behind the front, so the distance never makes the shape any bigger.
    const over = right - left - most
    if (over > 0) {
      const kept = rubberBand(over, height * 0.3)
      if (m.heading > 0) left = right - most - kept
      else right = left + most + kept
    }
    const d = liquidPath(left, right, rest, m.top, m.bottom)
    pathEl?.setAttribute('d', d)
    sheenEl?.setAttribute('d', d)
    if (lightEl) lightEl.style.clipPath = `path("${d}")`

    // The new colour starts at the front of the drop and the old one leaves with its tail: where the two meet follows how
    // far both edges have got. Before the first frame of a flight the drop is all old colour, and after the last all new.
    const flow = flowEl
    if (m.flowing && flow) {
      const front = m.heading > 0 ? right : left
      const tail = m.heading > 0 ? left : right
      const done = (now: number, from: number, to: number) => clamp((now - from) / (Math.abs(to - from) < 1 ? 1 : to - from), 0, 1)
      const through = (done(front, m.frontFrom, m.target) + done(tail, m.tailFrom, m.tailTo)) / 2
      const soft = Math.min(20, Math.abs(front - tail) * 0.25)
      const a = front + m.heading * soft
      const seam = a + (tail - m.heading * soft - a) * through
      flow.setAttribute('x1', `${n1(seam - m.heading * soft)}`)
      flow.setAttribute('x2', `${n1(seam + m.heading * soft)}`)
      if (through > 0.995) m.flowing = false
    } else if (flow) {
      flow.setAttribute('x1', '0')
      flow.setAttribute('x2', '0')
    }
  }

  const measure = () => {
    const row = rowEl
    if (!row) return false
    marks.clear()
    row.querySelectorAll<HTMLElement>('[data-liquid-tab]').forEach((el) => {
      // Offsets count from the controls' own layer, which sits inside the row's padding.
      const layer = el.offsetParent as HTMLElement
      marks.set(el.dataset.liquidTab!, { x: layer.offsetLeft + el.offsetLeft, w: el.offsetWidth })
      motionState.top = layer.offsetTop + el.offsetTop
      motionState.bottom = motionState.top + el.offsetHeight
    })
    return true
  }

  const aim = (next: string | undefined, instant: boolean) => {
    const s = springs
    const mark = next ? marks.get(next) : undefined
    if (!s || !mark) return
    const m = motionState
    const end = mark.x + mark.w
    if (instant) {
      m.flowing = false
      s.left.jump(mark.x)
      s.right.jump(end)
      s.rest.jump(mark.w)
      return
    }
    const heading = mark.x + mark.w / 2 >= (s.left.get() + s.right.get()) / 2 ? 1 : -1
    m.heading = heading
    m.target = heading > 0 ? end : mark.x
    m.frontFrom = heading > 0 ? s.right.get() : s.left.get()
    m.tailFrom = heading > 0 ? s.left.get() : s.right.get()
    m.tailTo = heading > 0 ? mark.x : end
    m.flowing = true
    ;(heading > 0 ? s.right : s.left).configure(FRONT)
    ;(heading > 0 ? s.left : s.right).configure(BEHIND)
    s.left.set(mark.x)
    s.right.set(end)
    s.rest.set(mark.w)
    // Now, not next frame: the stops have already changed, and the drop must still be all old colour when it next paints.
    paint()
  }

  const esc = (s: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'))

  // The first placement, and again whenever the row changes size: springs are (re)made on mount/tab-count change,
  // and `current` is read from the row's data attribute from then on.
  let observer: ResizeObserver | null = null
  function initSprings() {
    const row = rowEl
    if (!row || !measure()) return
    springs?.left.stop()
    springs?.right.stop()
    springs?.rest.stop()
    const startKey = row.dataset.current || undefined
    const start = startKey ? marks.get(startKey) : undefined
    const s = {
      left: createSpring(start?.x ?? 0, FRONT, paint),
      right: createSpring(start ? start.x + start.w : 0, BEHIND, paint),
      rest: createSpring(start?.w ?? 0, WIDTH, paint),
    }
    springs = s
    paint()
    measured = true
    observer?.disconnect()
    let first = true
    observer = new ResizeObserver(() => {
      if (first) return void (first = false)
      measure()
      aim(row.dataset.current || undefined, true)
    })
    observer.observe(row)
    document.fonts?.ready.then(() => {
      if (springs !== s) return
      measure()
      aim(row.dataset.current || undefined, true)
    })
  }

  $effect(() => {
    void tabs.length
    untrack(() => initSprings())
  })

  // A new choice: the colour first, so its stops are right from the first frame of the flight.
  let shownRef = current
  $effect(() => {
    const cur = current
    const r = reduced
    const tabsNow = tabs
    untrack(() => {
      if (shownRef === cur) return
      const beforeTab = tabsNow.find((t) => t.value === shownRef)
      const afterTab = tabsNow.find((t) => t.value === cur)
      shownRef = cur
      fromStopEl?.setAttribute('stop-color', colorOf(beforeTab))
      toStopEl?.setAttribute('stop-color', colorOf(afterTab))
      aim(cur, r)
      const row = rowEl
      const el = row?.querySelector<HTMLElement>(`[data-liquid-tab="${esc(cur ?? '')}"]`)
      const scroller = row?.parentElement
      if (el && scroller && scroller.scrollWidth > scroller.clientWidth) {
        scroller.scrollTo({ left: el.offsetLeft - (scroller.clientWidth - el.offsetWidth) / 2, behavior: r ? 'auto' : 'smooth' })
      }
    })
  })

  onDestroy(() => {
    observer?.disconnect()
    springs?.left.stop()
    springs?.right.stop()
    springs?.rest.stop()
    springs = null
  })

  const pick = (next: string) => {
    if (value === undefined) own = next
    value = next
    onValueChange?.(next)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const enabled = tabs.filter((t) => !t.disabled)
    const index = enabled.findIndex((t) => t.value === current)
    let next = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % enabled.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + enabled.length) % enabled.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = enabled.length - 1
    if (next < 0) return
    event.preventDefault()
    const tab = enabled[next]
    pick(tab.value)
    rowEl?.querySelector<HTMLElement>(`[data-liquid-tab="${esc(tab.value)}"]`)?.focus()
  }

  const sizes = $derived(SIZES[size])
  const isNav = $derived(tabs.some((t) => t.href))
  const rowClass = $derived(`flex items-stretch ${block ? 'w-full' : 'w-max'}`)
  const cell = $derived(`flex min-w-0 items-center justify-center whitespace-nowrap rounded-full font-medium ${sizes.tab} ${block ? 'flex-1 basis-0' : ''}`)
  const activeTab = $derived(tabs.find((t) => t.value === current))
</script>

<div class="relative isolate rounded-full bg-background outline outline-1 -outline-offset-1 outline-border {MATERIAL_RECESS} {block ? 'w-full' : 'w-fit max-w-full'} {className} {klass}" {...rest}>
  <div class="overflow-x-auto overflow-y-clip rounded-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
    <div
      bind:this={rowEl}
      data-current={current}
      role={isNav ? undefined : 'tablist'}
      aria-label={isNav ? undefined : label}
      onkeydown={isNav ? undefined : onKeyDown}
      class="relative grid select-none {sizes.row} {block ? 'w-full grid-cols-[minmax(0,1fr)]' : 'w-max'}"
    >
      <!-- What's under the highlight: the dark copy of the labels. Before the first measure the chosen tab paints its own drop. -->
      <div aria-hidden="true" class="{rowClass} [grid-area:1/1]">
        {#each tabs as tab (tab.value)}
          {@const on = tab.value === current}
          {@const lit = on && !measured}
          <span
            class="{cell} transition-colors duration-200 motion-reduce:transition-none {tab.disabled ? 'opacity-40' : ''} {hovered === tab.value && !on ? 'text-foreground' : 'text-muted-foreground'}"
            style={lit ? `background:${colorOf(tab)};color:${tab.foreground ?? 'var(--primary-foreground)'}` : undefined}
          >
            {#if tab.icon}{@render tab.icon()}{/if}
            {#if typeof tab.label === 'string'}{tab.label}{:else}{@render tab.label()}{/if}
          </span>
        {/each}
      </div>

      <svg aria-hidden="true" class="pointer-events-none absolute inset-0 size-full overflow-visible [contain:layout]" style="opacity:{measured ? 1 : 0}">
        <defs>
          <linearGradient bind:this={flowEl} id={flowId} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="0">
            <stop bind:this={fromStopEl} offset="0" stop-color={colorOf(activeTab)} />
            <stop bind:this={toStopEl} offset="1" stop-color={colorOf(activeTab)} />
          </linearGradient>
          <linearGradient id={sheenId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stop-color="white" stop-opacity="0.12" />
            <stop offset="0.5" stop-color="white" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path bind:this={pathEl} fill="url(#{flowId})" />
        <path bind:this={sheenEl} fill="url(#{sheenId})" />
      </svg>

      <!-- The same labels in the drop's text colour, cut to the drop's outline, so a letter turns exactly where the highlight reaches it. -->
      <div bind:this={lightEl} aria-hidden="true" class="{rowClass} pointer-events-none absolute inset-0 {sizes.row}" style="visibility:{measured ? 'visible' : 'hidden'}">
        {#each tabs as tab (tab.value)}
          <span class={cell} style="color:{tab.foreground ?? 'var(--primary-foreground)'}">
            {#if tab.icon}{@render tab.icon()}{/if}
            {#if typeof tab.label === 'string'}{tab.label}{:else}{@render tab.label()}{/if}
          </span>
        {/each}
      </div>

      <!-- The real controls, on top, invisible: their own text keeps the sizes and the names, and their focus ring shows over the highlight. -->
      <div class="{rowClass} relative [grid-area:1/1]">
        {#each tabs as tab (tab.value)}
          {@const on = tab.value === current}
          {@const sharedClass = `${cell} cursor-pointer text-transparent aria-disabled:cursor-default ${INTERACTION_FOCUS} [&_svg]:opacity-0`}
          {#if tab.href}
            <a
              data-liquid-tab={tab.value}
              href={tab.disabled ? undefined : tab.href}
              aria-current={on ? 'page' : undefined}
              aria-label={tab.ariaLabel}
              aria-disabled={tab.disabled || undefined}
              class={sharedClass}
              onclick={() => !tab.disabled && pick(tab.value)}
              onpointermove={(e) => {
                if (e.pointerType === 'mouse' && !tab.disabled && hovered !== tab.value) hovered = tab.value
              }}
              onpointerleave={() => (hovered = null)}
            >
              {#if tab.icon}{@render tab.icon()}{/if}
              {#if typeof tab.label === 'string'}{tab.label}{:else}{@render tab.label()}{/if}
            </a>
          {:else}
            <button
              data-liquid-tab={tab.value}
              type="button"
              role="tab"
              aria-selected={on}
              aria-label={tab.ariaLabel}
              aria-controls={tab.panelId}
              aria-disabled={tab.disabled || undefined}
              tabindex={on ? 0 : -1}
              class={sharedClass}
              onclick={() => !tab.disabled && pick(tab.value)}
              onpointermove={(e) => {
                if (e.pointerType === 'mouse' && !tab.disabled && hovered !== tab.value) hovered = tab.value
              }}
              onpointerleave={() => (hovered = null)}
            >
              {#if tab.icon}{@render tab.icon()}{/if}
              {#if typeof tab.label === 'string'}{tab.label}{:else}{@render tab.label()}{/if}
            </button>
          {/if}
        {/each}
      </div>
    </div>
  </div>
</div>
