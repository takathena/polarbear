<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export type SwipeTone = 'neutral' | 'primary' | 'destructive'
  export type SwipeSide = 'leading' | 'trailing'

  export interface SwipeAction {
    id: string
    label: string
    icon: Snippet
    tone?: SwipeTone
    /** The row leaves the list (archive, delete): it slides out and folds away at once, and comes back if onAction throws. Remove the item from your list when it resolves. */
    removes?: boolean
    onAction: () => void | Promise<void>
  }

  export interface SwipeActionsProps {
    /** Names the row for screen readers, e.g. the message subject. */
    label: string
    /** Under the left edge, revealed by swiping right. The first one runs on a full swipe. */
    leading?: SwipeAction[]
    /** Under the right edge, revealed by swiping left, listed from the edge inward. The first one runs on a full swipe. */
    trailing?: SwipeAction[]
    /** At the row's end, e.g. the time. With a mouse it gives way to the actions on hover. */
    meta?: Snippet
    /** Unfold on mount, for a row put back by an undo. */
    enter?: boolean
    /** A hairline under the row, folding away with it. */
    divider?: boolean
    disabled?: boolean
    children?: Snippet
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    [key: string]: unknown
  }
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { EASE_OUT, INTERACTION_FOCUS, projectInertia, rubberBand, softenVelocity, reducedMotion } from '../lib/motion'

  /* ─────────────────────────────────────────────────────────
   * SWIPE ACTIONS: a list row that slides over its actions
   *
   *   reveal    drag the row (or swipe two fingers on a
   *             trackpad) and the actions under that edge share
   *             the space it uncovers: each cell grows with the
   *             finger and its icon scales in once there's room
   *   open      let go past half the rail, or flick, and the row
   *             springs open with the actions at full size; tap
   *             the row, anywhere else or Escape to close it.
   *             Opening one row closes the others
   *   arm       keep going past most of the row and the first
   *             action takes the whole space, its icon riding the
   *             row's edge (a tick on phones). Let go to run it
   *   remove    an action that removes the row (archive, delete)
   *             slides it off and folds its height away at once;
   *             if the work fails, the row unfolds, slides back,
   *             shakes, and its time reads "Failed"
   *   hover     with a mouse, the row's time gives way to the same
   *             actions as icons, so nothing needs a swipe
   *
   * The icon buttons are the accessible actions: Tab reaches them,
   * and results are announced. The swipe cells repeat them for
   * pointers and stay out of the tab order.
   *
   * The swipe engine (React's use-swipe-row) lives below, in this
   * component: plain sim state + direct DOM transforms, one rAF loop.
   * ───────────────────────────────────────────────────────── */

  const CELL = 76
  const NONE: SwipeAction[] = []
  const TONES: Record<SwipeTone, string> = {
    neutral: 'bg-muted text-foreground shadow-[inset_1px_0_0_var(--border),inset_-1px_0_0_var(--border)]',
    primary: 'bg-primary text-primary-foreground',
    destructive: 'bg-destructive text-white',
  }

  type Sim = {
    x: number; v: number; target: number; spring: 'none' | 'settle' | 'out'
    arm: number; armTarget: number; armSide: SwipeSide; armIndex: number; armed: boolean
    width: number; last: number; done: (() => void) | null; moving: boolean
  }

  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const STEP = 1 / 240

  // One open row at a time, as in a mail list: opening one closes the others.
  const openRows = new Set<() => void>()

  let { label, leading = NONE, trailing = NONE, meta, enter = false, divider = true, disabled = false, children, className = '', class: klass = '', ...rest }: SwipeActionsProps = $props()

  const reduced = $derived($reducedMotion)
  let gone = $state(enter && !reduced)
  let failed = $state(false)
  let said = $state('')
  let busyFlag = false
  let alive = true
  let bodyEl: HTMLDivElement | undefined
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(
        () => {
          timers.delete(t)
          resolve()
        },
        reduced ? 0 : ms,
      )
      timers.add(t)
    })

  // --- swipe engine state (port of use-swipe-row) ---
  let surfaceEl: HTMLDivElement | undefined
  let frontEl: HTMLDivElement | undefined
  const cells: Record<SwipeSide, (HTMLElement | null)[]> = { leading: [], trailing: [] }
  const faces: Record<SwipeSide, (HTMLElement | null)[]> = { leading: [], trailing: [] }
  let faceWidths = new WeakMap<HTMLElement, number>()
  const sim: Sim = { x: 0, v: 0, target: 0, spring: 'none', arm: 0, armTarget: 0, armSide: 'trailing', armIndex: 0, armed: false, width: 0, last: 0, done: null, moving: false }
  let frame = 0
  let openSide = $state<SwipeSide | null>(null)
  let openRef: SwipeSide | null = null
  // Latest props for engine closures (React kept them in a ref updated every render).
  const opts = { get leadingCount() { return leading.length }, get trailingCount() { return trailing.length }, get reduced() { return reduced }, get disabled() { return disabled } }

  const widthOf = () => {
    if (!sim.width) sim.width = surfaceEl?.offsetWidth ?? 0
    return sim.width
  }
  const countOf = (side: SwipeSide) => (side === 'leading' ? opts.leadingCount : opts.trailingCount)
  const rail = (side: SwipeSide) => countOf(side) * CELL
  const threshold = (side: SwipeSide) => clamp(widthOf() * 0.62, rail(side) + 40, Math.max(rail(side) + 40, widthOf() - 32))

  const paint = () => {
    const s = sim
    const W = widthOf()
    const A = CELL
    if (frontEl) frontEl.style.transform = `translate3d(${s.x}px,0,0)`
    // Mark the row while it's off its rest, so hover affordances stand down until it's back.
    const movingNow = Math.abs(s.x) > 0.5
    if (surfaceEl && movingNow !== s.moving) {
      s.moving = movingNow
      surfaceEl.toggleAttribute('data-moving', movingNow)
    }
    for (const side of ['leading', 'trailing'] as const) {
      const k = countOf(side)
      const reveal = side === 'trailing' ? Math.max(0, -s.x) : Math.max(0, s.x)
      const slice = k ? reveal / k : 0
      for (let i = 0; i < k; i++) {
        const cell = cells[side][i]
        const face = faces[side][i]
        if (!cell) continue
        const armed = s.armSide === side && s.armIndex === i ? s.arm : 0
        const visible = lerp(slice, reveal, armed)
        // The cell's inner edge: where the face's edge is when this cell has taken over.
        const inner = side === 'trailing' ? lerp(W - (i + 1) * slice, W - reveal, armed) : lerp((i + 1) * slice, reveal, armed)
        cell.style.transform = `translate3d(${side === 'trailing' ? inner : inner - W}px,0,0)`
        cell.style.zIndex = String(armed > 0.01 ? 20 : k - i)
        // Closed, a cell sits exactly on the row's edge; at a fractional scale (125% displays, scaled previews) its colour
        // would bleed through as a 1px sliver, so it's hidden until the row moves.
        cell.style.visibility = reveal > 0.5 || armed > 0.01 ? '' : 'hidden'
        if (face) {
          // Measured once per face (labels don't change while it moves), so painting never reads layout.
          let fw = faceWidths.get(face)
          if (!fw) {
            fw = face.offsetWidth || A * 0.6
            faceWidths.set(face, fw)
          }
          const centre = lerp(slice / 2, Math.min(visible / 2, A / 2), armed)
          const x = side === 'trailing' ? centre - fw / 2 : W - centre - fw / 2
          const p = clamp((visible - 18) / (A * 0.62), 0, 1)
          face.style.transform = `translate3d(${x}px,0,0) scale(${0.72 + 0.28 * p})`
          face.style.opacity = String(p)
        }
      }
    }
  }

  const tick = (now: number) => {
    frame = 0
    const s = sim
    const dt = s.last ? Math.min(0.05, (now - s.last) / 1000) : 1 / 60
    s.last = now
    let movingNow = false
    if (s.spring !== 'none') {
      // Opening is a little springy (it overshoots outward, showing more of the same actions). Closing and
      // leaving are critically damped, and closing never crosses zero, so the other side's cells never flash.
      const k = 520
      const c = s.spring === 'out' || s.target === 0 ? 46 : 36
      const sideSign = Math.sign(s.x)
      for (let t = 0; t < dt - 1e-6; t += STEP) {
        const h = Math.min(STEP, dt - t)
        s.v += (-k * (s.x - s.target) - c * s.v) * h
        s.x += s.v * h
        if (s.target === 0 && sideSign !== 0 && Math.sign(s.x) !== sideSign) {
          s.x = 0
          s.v = 0
        }
      }
      if (Math.abs(s.x - s.target) < 0.4 && Math.abs(s.v) < 8) {
        s.x = s.target
        s.v = 0
        s.spring = 'none'
        const doneCb = s.done
        s.done = null
        doneCb?.()
      } else movingNow = true
    }
    const ka = 1 - Math.exp(-dt / 0.06)
    s.arm += (s.armTarget - s.arm) * ka
    if (Math.abs(s.armTarget - s.arm) < 0.002) s.arm = s.armTarget
    else movingNow = true
    paint()
    if (movingNow) frame = requestAnimationFrame(tick)
    else s.last = 0
  }

  const kick = () => {
    if (!frame) frame = requestAnimationFrame(tick)
  }

  let closeMine: () => void = () => {}
  const setOpenSide = (side: SwipeSide | null) => {
    if (openRef === side) return
    openRef = side
    openSide = side
    if (side) {
      openRows.forEach((close) => close !== closeMine && close())
      openRows.add(closeMine)
    } else openRows.delete(closeMine)
  }

  /** Spring to a resting place: 0 (closed) or a side's rail (open). */
  const settle = (target: number, velocity = 0) => {
    const s = sim
    s.target = target
    s.armTarget = 0
    s.armed = false
    setOpenSide(target < 0 ? 'trailing' : target > 0 ? 'leading' : null)
    if (opts.reduced) {
      s.x = target
      s.v = 0
      s.arm = 0
      s.spring = 'none'
      paint()
      return
    }
    s.v = velocity
    s.spring = 'settle'
    kick()
  }

  const close = () => settle(0)
  closeMine = close

  /** One action takes the whole row and the face slides off; resolves once it's gone. */
  const commit = (side: SwipeSide, index: number) =>
    new Promise<void>((resolve) => {
      const s = sim
      s.armSide = side
      s.armIndex = index
      s.armTarget = 1
      s.target = (side === 'trailing' ? -1 : 1) * (widthOf() + 2)
      setOpenSide(null)
      if (opts.reduced) {
        s.x = s.target
        s.arm = 1
        s.spring = 'none'
        paint()
        resolve()
        return
      }
      s.spring = 'out'
      s.done = resolve
      kick()
    })

  /** Bring the face back after a commit (the action failed, or it doesn't remove the row). */
  const restore = () => {
    sim.armed = false
    settle(0)
  }

  const fail = (action: SwipeAction) => {
    if (!alive) return
    failed = true
    said = `${label}: ${action.label} failed. Try again.`
    if (!reduced) bodyEl?.animate([{ transform: 'none' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(5px)' }, { transform: 'translateX(-3px)' }, { transform: 'none' }], { duration: 380, easing: 'ease-out' })
    const t = setTimeout(() => {
      timers.delete(t)
      failed = false
    }, 2600)
    timers.add(t)
  }

  const run = async (side: SwipeSide, index: number, via: 'swipe' | 'cell' | 'button') => {
    const action = (side === 'leading' ? leading : trailing)[index]
    if (!action || busyFlag || disabled) return
    busyFlag = true
    failed = false
    try {
      if (action.removes) {
        // Optimistic: the row leaves now, and comes back only if the work fails.
        await commit(side, index)
        if (!alive) return
        gone = true
        try {
          await action.onAction()
          if (alive) said = `${label}: ${action.label} done`
        } catch {
          if (!alive) return
          gone = false
          await wait(360)
          restore()
          await wait(420)
          fail(action)
        }
        return
      }
      if (via === 'swipe') await commit(side, index)
      else close()
      let ok = true
      try {
        await action.onAction()
      } catch {
        ok = false
      }
      if (!alive) return
      if (via === 'swipe') {
        await wait(140)
        restore()
      }
      if (ok) said = `${label}: ${action.label} done`
      else {
        await wait(380)
        fail(action)
      }
    } finally {
      busyFlag = false
    }
  }

  onMount(() => {
    alive = true
    return () => {
      alive = false
      timers.forEach(clearTimeout)
    }
  })

  // A row put back by an undo unfolds once it's mounted.
  onMount(() => {
    if (!gone || !enter) return
    let b = 0
    const a = requestAnimationFrame(() => {
      b = requestAnimationFrame(() => {
        gone = false
      })
    })
    return () => {
      cancelAnimationFrame(a)
      cancelAnimationFrame(b)
    }
  })

  // Labels changed (Read ↔ Unread): measure the faces again.
  const labelsKey = $derived([...leading, ...trailing].map((a) => a.label).join('|'))
  $effect(() => {
    void labelsKey
    untrack(() => {
      faceWidths = new WeakMap()
      paint()
    })
  })

  // Pointer and trackpad gestures.
  onMount(() => {
    const el = surfaceEl
    if (!el) return
    const s = sim
    let drag: { id: number; x: number; y: number; origin: number; started: boolean; samples: { x: number; t: number }[] } | null = null
    let quiet: ReturnType<typeof setTimeout> | null = null
    let wheelV = 0
    let wheelT = 0
    let suppress = false

    const follow = (raw: number) => {
      const W = widthOf()
      const side: SwipeSide = raw < 0 ? 'trailing' : 'leading'
      const k = countOf(side)
      let x: number
      if (!k) {
        x = Math.sign(raw) * rubberBand(Math.abs(raw), 80, 0.4)
      } else {
        const r = Math.abs(raw)
        const limit = rail(side)
        x = Math.sign(raw) * (r <= limit ? r : limit + rubberBand(r - limit, W || 320))
      }
      s.x = x
      // Arm past the threshold, disarm a little before it, so the boundary doesn't flicker.
      const reveal = Math.abs(x)
      const T = k ? threshold(side) : Infinity
      if (k && !s.armed && reveal >= T) {
        s.armed = true
        s.armSide = side
        s.armIndex = 0
        s.armTarget = 1
        try {
          if (drag && 'vibrate' in navigator) navigator.vibrate(6)
        } catch {
          /* not allowed yet */
        }
      } else if (s.armed && (reveal < T - 24 || s.armSide !== side)) {
        s.armed = false
        s.armTarget = 0
      }
      if (s.arm !== s.armTarget) kick()
      else paint()
    }

    const release = (velocity: number) => {
      const side: SwipeSide = s.x < 0 ? 'trailing' : 'leading'
      const reveal = Math.abs(s.x)
      const R = rail(side)
      const vPx = velocity * 1000
      const dir = side === 'trailing' ? -1 : 1
      const outwardV = dir * vPx
      const inwardV = -dir * vPx

      if (s.armed && countOf(side)) {
        s.armed = false
        void run(side, 0, 'swipe')
        return
      }

      // Projected travel based on flick velocity (120ms of inertia)
      const projected = projectInertia(reveal, outwardV / 1000, 0.12)
      const flung = countOf(side) && outwardV > 400 && projected > R * 0.4
      const shouldOpen = countOf(side) && inwardV < 300 && (projected > R * 0.5 || (reveal > R * 0.35 && outwardV > 150))

      if (shouldOpen || flung) {
        settle(dir * R, vPx)
      } else {
        const launchV = softenVelocity(vPx, s.x, 8)
        settle(0, launchV)
      }
    }

    const down = (e: PointerEvent) => {
      suppress = false
      if (opts.disabled || e.button !== 0 || !e.isPrimary) return
      if (s.spring === 'out') return
      const W = surfaceEl?.offsetWidth ?? 0
      s.width = W
      cancelAnimationFrame(frame)
      frame = 0
      s.spring = 'none'
      s.v = 0
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, origin: s.x, started: false, samples: [{ x: e.clientX, t: e.timeStamp }] }
    }
    const moveHandler = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return
      const dx = e.clientX - drag.x
      const dy = e.clientY - drag.y
      if (!drag.started) {
        if (Math.abs(dx) < 7 && Math.abs(dy) < 7) return
        // Mostly vertical: it's a scroll, not a swipe.
        if (Math.abs(dy) > Math.abs(dx)) {
          drag = null
          if (s.x !== 0 || s.arm) settle(openRef ? s.x : 0)
          return
        }
        drag.started = true
        // Compensate slop so drag originates seamlessly with zero initial jump:
        drag.x = e.clientX
        drag.y = e.clientY
        el.setPointerCapture(e.pointerId)
      }
      drag.samples.push({ x: e.clientX, t: e.timeStamp })
      while (drag.samples.length > 2 && e.timeStamp - drag.samples[0].t > 90) drag.samples.shift()
      follow(drag.origin + (e.clientX - drag.x))
    }
    const up = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return
      const d = drag
      drag = null
      if (!d.started) {
        // A tap on an open row's face closes it instead of opening whatever is under it.
        if (openRef && frontEl?.contains(e.target as Node)) {
          suppress = true
          close()
        } else if (s.x !== 0 && !openRef) settle(0)
        return
      }
      suppress = true
      const first = d.samples[0]
      const lastSample = d.samples[d.samples.length - 1]
      const fresh = e.timeStamp - lastSample.t < 80 && lastSample.t > first.t
      release(fresh ? (lastSample.x - first.x) / (lastSample.t - first.t) : 0)
    }
    const cancelHandler = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return
      drag = null
      settle(openRef ? (openRef === 'trailing' ? -rail('trailing') : rail('leading')) : 0)
    }
    const click = (e: MouseEvent) => {
      if (!suppress) return
      suppress = false
      e.preventDefault()
      e.stopPropagation()
    }
    // Two-finger swipes on a trackpad move the row too; vertical scrolling is left to the page.
    const wheel = (e: WheelEvent) => {
      if (opts.disabled || s.spring === 'out' || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
      e.preventDefault()
      if (!quiet) {
        s.width = surfaceEl?.offsetWidth ?? 0
        cancelAnimationFrame(frame)
        frame = 0
        s.spring = 'none'
        s.v = 0
      } else clearTimeout(quiet)
      const now = e.timeStamp
      const dt = Math.max(8, now - wheelT)
      wheelV = wheelV * 0.6 + (-e.deltaX / dt) * 0.4
      wheelT = now
      follow(s.x - e.deltaX)
      quiet = setTimeout(() => {
        quiet = null
        release(wheelV)
        wheelV = 0
      }, 110)
    }
    const away = (e: PointerEvent) => {
      if (openRef && !el.contains(e.target as Node)) close()
    }
    const resize = new ResizeObserver(() => {
      s.width = el.offsetWidth
      faceWidths = new WeakMap()
      if (openRef) s.x = openRef === 'trailing' ? -rail('trailing') : rail('leading')
      paint()
    })
    resize.observe(el)
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', moveHandler)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancelHandler)
    el.addEventListener('click', click, true)
    el.addEventListener('wheel', wheel, { passive: false })
    document.addEventListener('pointerdown', away)
    paint()
    const closeMineLocal = closeMine
    return () => {
      if (quiet) clearTimeout(quiet)
      cancelAnimationFrame(frame)
      frame = 0
      resize.disconnect()
      openRows.delete(closeMineLocal)
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', moveHandler)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancelHandler)
      el.removeEventListener('click', click, true)
      el.removeEventListener('wheel', wheel)
      document.removeEventListener('pointerdown', away)
    }
  })

  onDestroy(() => {
    openRows.delete(closeMine)
  })

  function attachCell(node: HTMLElement, params: { side: SwipeSide; i: number }) {
    cells[params.side][params.i] = node
    return {
      update(newParams: { side: SwipeSide; i: number }) {
        cells[params.side][params.i] = null
        params = newParams
        cells[params.side][params.i] = node
      },
      destroy() {
        cells[params.side][params.i] = null
      },
    }
  }
  function attachFace(node: HTMLElement, params: { side: SwipeSide; i: number }) {
    faces[params.side][params.i] = node
    return {
      update(newParams: { side: SwipeSide; i: number }) {
        faces[params.side][params.i] = null
        params = newParams
        faces[params.side][params.i] = node
      },
      destroy() {
        faces[params.side][params.i] = null
      },
    }
  }

  // Mouse users get the same actions as icons: the row's own edge first, so the order matches the swipe.
  const buttons = $derived([
    ...leading.map((a, i) => ({ a, side: 'leading' as const, i })),
    ...[...trailing].reverse().map((a) => ({ a, side: 'trailing' as const, i: trailing.indexOf(a) })),
  ])

  const goneStyle = $derived(
    `grid-template-rows:${gone ? '0fr' : '1fr'};opacity:${gone ? 0 : 1};transition:${reduced ? 'none' : `grid-template-rows 380ms ${EASE_OUT} ${gone ? '120ms' : '0ms'}, opacity ${gone ? 260 : 320}ms ${EASE_OUT} ${gone ? '160ms' : '0ms'}`}`,
  )
</script>

{#snippet cellsFor(side: SwipeSide, list: SwipeAction[])}
  {#each list as action, i (`${side}-${action.id}`)}
    <button
      type="button"
      tabindex={-1}
      aria-hidden="true"
      onclick={() => void run(side, i, 'cell')}
      class="absolute inset-y-0 left-0 w-full cursor-pointer will-change-transform {TONES[action.tone ?? 'neutral']}"
      style={side === 'leading' ? 'transform:translate3d(-100%,0,0);visibility:hidden' : 'transform:translate3d(100%,0,0);visibility:hidden'}
      use:attachCell={{ side, i }}
    >
      <span
        class="absolute left-0 top-1/2 flex -translate-y-1/2 flex-col items-center gap-1 whitespace-nowrap text-[11px] font-medium will-change-transform [&_svg]:size-[18px] [&_svg]:stroke-[1.75]"
        style="opacity:0"
        use:attachFace={{ side, i }}
      >
        {@render action.icon()}
        {action.label}
      </span>
    </button>
  {/each}
{/snippet}

<div class="grid {className} {klass}" style={goneStyle} {...rest}>
  <div class="min-h-0 overflow-hidden">
    <div
      bind:this={surfaceEl}
      role="group"
      aria-label={label}
      data-failed={failed || undefined}
      onkeydown={(e) => {
        if (e.key === 'Escape' && openSide) {
          e.preventDefault()
          close()
        }
      }}
      class="group/row relative isolate touch-pan-y overflow-hidden {divider ? 'border-b border-border' : ''}"
    >
      {@render cellsFor('leading', leading)}
      {@render cellsFor('trailing', trailing)}
      <div
        bind:this={frontEl}
        class="relative z-30 flex items-center gap-3 bg-(--row-bg) px-4 py-3 transition-[background-color] duration-200 will-change-transform [--row-bg:var(--card)] pointer-fine:group-hover/row:[--row-bg:color-mix(in_oklab,var(--muted)_55%,var(--card))] {disabled ? 'opacity-60' : 'cursor-grab active:cursor-grabbing'}"
      >
        <div bind:this={bodyEl} class="min-w-0 flex-1">{#if children}{@render children()}{/if}</div>
        <div class="relative flex shrink-0 items-center self-stretch">
          <span class="grid text-right text-[11.5px] tabular-nums text-muted-foreground transition-opacity duration-200 pointer-fine:group-hover/row:opacity-0 group-focus-within/row:opacity-0 group-data-[moving]/row:opacity-100! group-data-[failed]/row:opacity-100!">
            <span class="col-start-1 row-start-1 transition-[opacity,filter] duration-300" style="opacity:{failed ? 0 : 1};filter:{failed ? 'blur(3px)' : 'none'}">
              {#if meta}{@render meta()}{/if}
            </span>
            <span class="col-start-1 row-start-1 text-red-600 transition-[opacity,filter] duration-300 dark:text-red-400" style="opacity:{failed ? 1 : 0};filter:{failed ? 'none' : 'blur(3px)'}">Failed</span>
          </span>
          {#if buttons.length > 0}
            <div
              class="pointer-events-none absolute right-0 top-1/2 flex -translate-y-1/2 translate-x-1 items-center gap-0.5 pl-6 opacity-0 transition-[opacity,transform] duration-200 pointer-fine:group-hover/row:pointer-events-auto pointer-fine:group-hover/row:translate-x-0 pointer-fine:group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:translate-x-0 group-focus-within/row:opacity-100 group-data-[moving]/row:pointer-events-none! group-data-[moving]/row:opacity-0! group-data-[failed]/row:pointer-events-none! group-data-[failed]/row:opacity-0!"
              style="background:linear-gradient(to right, transparent, var(--row-bg) 18px)"
            >
              {#each buttons as { a, side, i } (`${side}-${a.id}`)}
                <button
                  type="button"
                  aria-label={a.label}
                  title={a.label}
                  disabled={disabled}
                  onclick={() => void run(side, i, 'button')}
                  class="flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,box-shadow] duration-150 hover:bg-background hover:shadow-[0_0_0_1px_var(--border)] disabled:cursor-default [&_svg]:size-4 [&_svg]:stroke-[1.75] {a.tone === 'destructive' ? 'hover:text-red-600 dark:hover:text-red-400' : 'hover:text-foreground'} {INTERACTION_FOCUS}"
                >
                  {@render a.icon()}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    </div>
  </div>
  <span role="status" class="sr-only">{said}</span>
</div>
