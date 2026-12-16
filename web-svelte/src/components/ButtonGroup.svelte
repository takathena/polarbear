<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export type ButtonGroupVariant = 'outline' | 'solid'
  export type ButtonGroupSize = 'sm' | 'md'
  export type ButtonGroupOrientation = 'horizontal' | 'vertical'

  export interface ButtonGroupItem {
    id: string
    label: string
    icon?: Snippet
    /** Always show only the icon (the label becomes its accessible name). */
    iconOnly?: boolean
    /** Custom content in place of icon + label, e.g. a value between two steppers. */
    content?: Snippet | string
    onClick?: () => void
    href?: string
    disabled?: boolean
    /** The selected segment; the fill glides to it. */
    active?: boolean
  }

  export interface ButtonGroupProps {
    items: ButtonGroupItem[]
    variant?: ButtonGroupVariant
    /** sm: 28px tall, md: 36px tall. */
    size?: ButtonGroupSize
    orientation?: ButtonGroupOrientation
    /** Fold labels into icons when the row doesn't fit its parent. */
    collapseLabels?: boolean
    /** Accessible name of the group. */
    label?: string
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    onKeyDown?: (e: KeyboardEvent) => void
    [key: string]: unknown
  }

  let counter = 0
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { EASE_OUT, EASE_THROW, INTERACTION_FOCUS, INTERACTION_PRESS, createSpring, rubberBand, reducedMotion, type Spring } from '../lib/motion'
  import { liquidPath } from './LiquidTabs.svelte'

  /* ─────────────────────────────────────────────────────────
   * BUTTON GROUP: connected buttons that share one surface
   *
   *   press    every segment gives 3% under the finger and settles back
   *   select   the active segment's fill is one piece that is thrown
   *            to the new segment (slight overshoot) while its width
   *            eases; it never blinks off one and on the other
   *   divide   hairlines fade out beside the fill and the hovered one
   *   narrow   when the row stops fitting, labels fold into their
   *            icons (the label column eases 1fr → 0fr) and open
   *            again when there is room
   * ───────────────────────────────────────────────────────── */

  // Liquid highlight (from Liquid Tabs): the front edge is faster than the back —
  // the outline draws out then pinches for a moment, then is a pill again. No overshoot.
  const FRONT = { stiffness: 620, damping: 49.8 }
  const BEHIND = { stiffness: 380, damping: 39 }
  const WIDTH = { stiffness: 450, damping: 42.4 }
  const REACH = 0.45

  type Mark = { x: number; y: number; w: number; h: number }

  let {
    items,
    variant = 'outline',
    size = 'md',
    orientation = 'horizontal',
    collapseLabels = true,
    label = 'Actions',
    className = '',
    class: klass = '',
    onKeyDown,
    ...rest
  }: ButtonGroupProps = $props()

  const reduced = $derived($reducedMotion)
  let rootEl: HTMLDivElement | undefined
  let hoveredId = $state<string | null>(null)
  let compact = $state(false)
  let mark = $state<Mark | null>(null)
  let ready = $state(false)

  const vertical = $derived(orientation === 'vertical')
  const solid = $derived(variant === 'solid' && !vertical)
  const sm = $derived(size === 'sm')
  const activeId = $derived<string | null>(items.find((item) => item.active)?.id ?? null)
  const liquid = $derived(!vertical && !solid)
  const sheenId = `bg${++counter}-sheen`
  let measured = $state(false)
  let pathEl: SVGPathElement | undefined
  let sheenEl: SVGPathElement | undefined
  let springs: { left: Spring; right: Spring; rest: Spring } | null = null
  const motionState = { top: 0, bottom: 0, heading: 1 }
  const marks = new Map<string, { x: number; w: number }>()
  let activeIdRef = activeId

  const esc = (s: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'))

  // The fill sits under the active segment, measured from layout offsets (scale ignored).
  $effect(() => {
    const isLiquid = liquid
    const act = activeId
    const its = items
    if (isLiquid || !rootEl) return
    const root = rootEl
    const measure = () => {
      const el = act ? root.querySelector<HTMLElement>(`[data-group-item="${esc(act)}"]`) : null
      if (!el) {
        mark = null
        return
      }
      const next = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }
      if (!(mark && mark.x === next.x && mark.y === next.y && mark.w === next.w && mark.h === next.h)) mark = next
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(root)
    root.querySelectorAll('[data-group-item]').forEach((el) => ro.observe(el))
    void its
    return () => ro.disconnect()
  })

  // First placement lands without a transition; after that, it glides.
  $effect(() => {
    if (!mark || ready) return
    const frame = requestAnimationFrame(() => {
      ready = true
    })
    return () => cancelAnimationFrame(frame)
  })

  // Liquid highlight: one liquid outline redrawn per frame from three springs (left, right, width).
  const paint = () => {
    const s = springs
    if (!s) return
    const m = motionState
    const restW = s.rest.get()
    const height = m.bottom - m.top
    if (!activeIdRef || height <= 0) {
      pathEl?.setAttribute('d', '')
      sheenEl?.setAttribute('d', '')
      return
    }
    const most = restW + height * REACH
    let left = s.left.get()
    let right = s.right.get()
    const over = right - left - most
    if (over > 0) {
      const kept = rubberBand(over, height * 0.3)
      if (m.heading > 0) left = right - most - kept
      else right = left + most + kept
    }
    const d = liquidPath(left, right, restW, m.top, m.bottom)
    pathEl?.setAttribute('d', d)
    sheenEl?.setAttribute('d', d)
  }

  const measureMarks = () => {
    const root = rootEl
    if (!root) return false
    marks.clear()
    root.querySelectorAll<HTMLElement>('[data-group-item]').forEach((el) => {
      marks.set(el.dataset.groupItem!, { x: el.offsetLeft, w: el.offsetWidth })
      motionState.top = el.offsetTop
      motionState.bottom = motionState.top + el.offsetHeight
    })
    return marks.size > 0
  }

  const aim = (next: string | null, instant: boolean) => {
    const s = springs
    const mk = next ? marks.get(next) : undefined
    if (!s || !mk) return
    const m = motionState
    const end = mk.x + mk.w
    if (instant) {
      s.left.jump(mk.x)
      s.right.jump(end)
      s.rest.jump(mk.w)
      return
    }
    const heading = mk.x + mk.w / 2 >= (s.left.get() + s.right.get()) / 2 ? 1 : -1
    m.heading = heading
    ;(heading > 0 ? s.right : s.left).configure(FRONT)
    ;(heading > 0 ? s.left : s.right).configure(BEHIND)
    s.left.set(mk.x)
    s.right.set(end)
    s.rest.set(mk.w)
    paint()
  }

  let liquidObserver: ResizeObserver | null = null
  $effect(() => {
    const isLiquid = liquid
    untrack(() => {
      if (!isLiquid || !rootEl || !measureMarks()) return
      springs?.left.stop()
      springs?.right.stop()
      springs?.rest.stop()
      const start = activeIdRef ? marks.get(activeIdRef) : undefined
      const s = {
        left: createSpring(start?.x ?? 0, FRONT, paint),
        right: createSpring(start ? start.x + start.w : 0, BEHIND, paint),
        rest: createSpring(start?.w ?? 0, WIDTH, paint),
      }
      springs = s
      paint()
      measured = true
      liquidObserver?.disconnect()
      let first = true
      liquidObserver = new ResizeObserver(() => {
        if (first) return void (first = false)
        measureMarks()
        aim(activeIdRef, true)
      })
      liquidObserver.observe(rootEl!)
      document.fonts?.ready.then(() => {
        if (springs !== s) return
        measureMarks()
        aim(activeIdRef, true)
      })
    })
  })

  let shownActiveRef = activeId
  activeIdRef = activeId
  $effect(() => {
    const act = activeId
    const isLiquid = liquid
    const r = reduced
    activeIdRef = act
    untrack(() => {
      if (!isLiquid || shownActiveRef === act) return
      shownActiveRef = act
      aim(act, r)
      const root = rootEl
      const el = act ? root?.querySelector<HTMLElement>(`[data-group-item="${esc(act)}"]`) : null
      const scroller = root?.parentElement
      if (el && scroller && root && scroller.scrollWidth > scroller.clientWidth) {
        scroller.scrollTo({ left: root.offsetLeft + el.offsetLeft - (scroller.clientWidth - el.offsetWidth) / 2, behavior: r ? 'auto' : 'smooth' })
      }
    })
  })

  // Labels fold into icons when the row stops fitting its parent (with some hysteresis).
  $effect(() => {
    const doCollapse = collapseLabels
    const isVertical = vertical
    const its = items
    void its
    if (!rootEl || !doCollapse || isVertical) return
    const root = rootEl
    let full = 0
    const check = () => {
      const parent = root.parentElement
      const available = parent ? parent.clientWidth : window.innerWidth
      untrack(() => {
        if (!compact) full = Math.max(full, root.scrollWidth)
        if (!compact && full > available - 8) compact = true
        else if (compact && full + 24 <= available) compact = false
      })
    }
    check()
    const ro = new ResizeObserver(check)
    if (root.parentElement) ro.observe(root.parentElement)
    return () => ro.disconnect()
  })

  onDestroy(() => {
    liquidObserver?.disconnect()
    springs?.left.stop()
    springs?.right.stop()
    springs?.rest.stop()
    springs = null
  })

  const handleKeyDown = (e: KeyboardEvent) => {
    onKeyDown?.(e)
    const list = Array.from(rootEl?.querySelectorAll<HTMLElement>('[data-group-item]:not(:disabled)') ?? [])
    const index = list.findIndex((node) => node === document.activeElement)
    if (index < 0) return
    const forward = vertical ? 'ArrowDown' : 'ArrowRight'
    const back = vertical ? 'ArrowUp' : 'ArrowLeft'
    let next = -1
    if (e.key === forward) next = (index + 1) % list.length
    else if (e.key === back) next = (index - 1 + list.length) % list.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = list.length - 1
    if (next < 0) return
    e.preventDefault()
    list[next]?.focus()
  }

  const fill = $derived(vertical ? 'rounded-[8px] bg-accent' : solid ? 'rounded-full bg-primary-foreground/20' : 'rounded-full bg-primary')
  const hoverCls = $derived(solid ? 'hover:bg-primary-foreground/10' : 'hover:bg-accent/60')

  const fillStyle = $derived(
    `transform:translate3d(${mark?.x ?? 0}px, ${mark?.y ?? 0}px, 0);width:${mark?.w ?? 0}px;height:${mark?.h ?? 0}px;opacity:${mark ? 1 : 0};transition:${reduced || !ready ? 'none' : `transform 440ms ${EASE_THROW}, width 400ms ${EASE_OUT}, height 400ms ${EASE_OUT}, opacity 220ms ${EASE_OUT}`}`,
  )
</script>

<div
  bind:this={rootEl}
  role="group"
  aria-label={label}
  onkeydown={handleKeyDown}
  onpointerleave={() => (hoveredId = null)}
  class="relative isolate inline-flex max-w-full shrink-0 select-none {vertical
    ? 'w-48 flex-col gap-0.5 rounded-[12px] bg-card p-1 text-foreground shadow-[inset_0_0_0_1px_var(--border)]'
    : `flex-row items-center rounded-full p-0.5 ${solid ? 'bg-primary text-primary-foreground' : 'bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)]'}`} {className} {klass}"
  {...rest}
>
  {#if liquid}
    <svg aria-hidden="true" class="pointer-events-none absolute inset-0 size-full overflow-visible" style="opacity:{measured && activeId ? 1 : 0}">
      <defs>
        <linearGradient id={sheenId} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stop-color="white" stop-opacity="0.12" />
          <stop offset="0.5" stop-color="white" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path bind:this={pathEl} fill="var(--primary)" />
      <path bind:this={sheenEl} fill="url(#{sheenId})" />
    </svg>
  {:else}
    <span aria-hidden="true" class="pointer-events-none absolute left-0 top-0 z-0 {fill}" style={fillStyle}></span>
  {/if}

  {#each items as item, index (item.id)}
    {@const active = !!item.active}
    {@const prev = items[index - 1]}
    <!-- A divider fades when either neighbour is filled or hovered. -->
    {@const hideDivider = active || !!prev?.active || hoveredId === item.id || hoveredId === prev?.id}
    {@const iconOnly = !vertical && !!item.icon && (item.iconOnly || compact)}
    {@const custom = item.content !== undefined}
    {@const pad = vertical ? 'h-8 w-full justify-start px-2.5' : item.icon && !custom ? (sm ? 'h-6 px-[5px]' : 'h-8 px-[9px]') : sm ? 'h-6 px-2.5' : 'h-8 px-3.5'}
    {@const tone = active
      ? solid
        ? 'text-primary-foreground'
        : 'text-primary-foreground'
      : solid
        ? `text-primary-foreground/85 hover:text-primary-foreground ${hoverCls}`
        : `text-muted-foreground hover:text-foreground ${hoverCls}`}
    {@const itemClass = `relative z-10 inline-flex items-center justify-center whitespace-nowrap font-medium cursor-pointer disabled:cursor-default disabled:opacity-40 ${vertical ? 'rounded-[8px]' : 'rounded-full'} ${sm ? 'text-[12px]' : 'text-[13px]'} ${pad} ${tone} ${INTERACTION_FOCUS}${liquid ? ' transition-colors duration-200' : ''}`}
    {@const pressable = !custom || !!item.onClick || !!item.href}

    {#if !vertical && index > 0}
      <span
        aria-hidden="true"
        class="h-3.5 w-px shrink-0 {solid ? 'bg-primary-foreground/25' : 'bg-border'}"
        style="opacity:{hideDivider ? 0 : 1};transition:{reduced ? 'none' : `opacity 220ms ${EASE_OUT}`}"
      ></span>
    {/if}

    {#snippet itemContent()}
      {#if custom}
        <span class="relative inline-flex items-center px-1.5">
          {#if typeof item.content === 'string'}{item.content}{:else if item.content}{@render item.content()}{/if}
        </span>
      {:else}
        <span class="relative inline-flex items-center">
          {#if item.icon}
            <span aria-hidden="true" class="inline-flex size-3.5 shrink-0 items-center justify-center {active || solid ? '' : 'opacity-70'}">
              {@render item.icon()}
            </span>
          {/if}
          {#if item.icon && !vertical}
            <!-- The label column folds into the icon instead of disappearing. -->
            <span
              class="grid"
              style="grid-template-columns:{iconOnly ? '0fr' : '1fr'};transition:{reduced ? 'none' : `grid-template-columns 400ms ${EASE_OUT}`}"
            >
              <span class="min-w-0 overflow-hidden [clip-path:inset(-4px_0)]">
                <span
                  class="block w-max whitespace-nowrap {sm ? 'pl-1.5 pr-1' : 'pl-2 pr-1'}"
                  style="opacity:{iconOnly ? 0 : 1};filter:{iconOnly ? 'blur(4px)' : 'blur(0px)'};transition:{reduced ? 'none' : `opacity 220ms ${EASE_OUT}, filter 220ms ${EASE_OUT}`}"
                >
                  {item.label}
                </span>
              </span>
            </span>
          {:else}
            <span class="whitespace-nowrap {item.icon ? 'pl-2' : ''}">{item.label}</span>
          {/if}
        </span>
      {/if}
    {/snippet}

    {#if item.href}
      <a
        data-group-item={item.id}
        aria-label={iconOnly ? item.label : undefined}
        title={iconOnly ? item.label : undefined}
        aria-current={active ? 'page' : undefined}
        href={item.href}
        class="{pressable ? `${itemClass} ${INTERACTION_PRESS}` : `${itemClass} cursor-default`}"
        onclick={() => item.onClick?.()}
        onpointerenter={(e) => e.pointerType === 'mouse' && !item.disabled && (hoveredId = item.id)}
      >
        {@render itemContent()}
      </a>
    {:else if custom && !item.onClick}
      <span
        data-group-item={item.id}
        aria-label={iconOnly ? item.label : undefined}
        title={iconOnly ? item.label : undefined}
        class="{pressable ? `${itemClass} ${INTERACTION_PRESS}` : `${itemClass} cursor-default`}"
        onpointerenter={(e) => e.pointerType === 'mouse' && !item.disabled && (hoveredId = item.id)}
      >
        {@render itemContent()}
      </span>
    {:else}
      <button
        data-group-item={item.id}
        aria-label={iconOnly ? item.label : undefined}
        title={iconOnly ? item.label : undefined}
        type="button"
        disabled={item.disabled}
        aria-pressed={item.active === undefined ? undefined : active}
        class="{pressable ? `${itemClass} ${INTERACTION_PRESS}` : `${itemClass} cursor-default`}"
        onclick={() => item.onClick?.()}
        onpointerenter={(e) => e.pointerType === 'mouse' && !item.disabled && (hoveredId = item.id)}
      >
        {@render itemContent()}
      </button>
    {/if}
  {/each}
</div>
