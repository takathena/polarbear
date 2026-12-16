<script lang="ts" module>
  export type StreakDay = 'done' | 'missed' | 'frozen'

  export interface StreakChainProps {
    /** Days before today, oldest first. */
    history: StreakDay[]
    /** Whether today is done, controlled; or leave it to the chain with defaultToday. */
    today?: boolean
    defaultToday?: boolean
    /** Save today. Throw or reject to undo it on screen. */
    onCompleteToday?: () => Promise<unknown> | void
    /** When today ends, for "5h 12m left". */
    deadline?: Date | string | number
    /** Override for the not-done status line (e.g. estimate to reach today's goal). */
    leftLabel?: string
    /** Streak freezes still available. */
    freezes?: number
    /** The longest streak so far. */
    best?: number
    /** Milestones to count toward. */
    milestones?: number[]
    /** Today's date, YYYY-MM-DD, for the day letters under the rings. */
    date?: string
    /** Increment to fire the joint sparks once (tied to an external blast). */
    burstKey?: number
    title?: string
    /** The button's words. */
    actionLabel?: string
    /** The chain's two colours: any CSS colours. */
    colors?: [string, string]
    locale?: string
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    [key: string]: unknown
  }

  let counter = 0
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { Snowflake } from 'lucide-svelte'
  import { createSpring, reducedMotion, type Spring } from '../lib/motion'
  import NumberRoll from './NumberRoll.svelte'
  import TextMorph from './TextMorph.svelte'

  /* ─────────────────────────────────────────────────────────
   * STREAK CHAIN: "don't break the chain", drawn big enough to care
   *
   *   chain     every day is a ring, joined to the next: done days in
   *             your colours, a frozen day pale with a frost mark that
   *             still holds, a missed day broken off and fallen
   *   today     today's ring hangs open off the end of the chain and
   *             sways a little, with the time left to save it under
   *   forge     complete today and the ring swings up and closes, your
   *             colour pours round it from the joint while sparks
   *             flick off, then the whole chain moves along one ring and
   *             tomorrow's empty ring slides in at the end: the chain
   *             visibly grew
   *   ahead     under the chain, the next milestone and how many days
   *             to it; at a milestone a glint runs the length of it
   *
   * The days are yours: pass the history, whether today is done, when
   * today ends and the freezes left. onCompleteToday saves it; if it
   * throws, the ring swings open again.
   * ───────────────────────────────────────────────────────── */

  const EASE = 'cubic-bezier(0.16,1,0.3,1)'
  const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background'
  const DEFAULT_COLORS: [string, string] = ['var(--chart-5, var(--primary))', 'var(--chart-2, var(--primary))']
  const MILESTONES = [7, 14, 30, 60, 100, 365]
  const OPEN_ANGLE = 26
  const OPEN_GAP = 30
  const MS = 86_400_000
  const TICKS = 'repeating-linear-gradient(to right, #000 0 2px, transparent 2px 4px)'

  const mix = (color: string, amount: number, into = 'transparent') => `color-mix(in oklab, ${color} ${amount}%, ${into})`

  /** A stadium traced clockwise from its rightmost point, so a gap there opens the ring away from the chain. */
  function stadium(cx: number, cy: number, w: number, h: number) {
    const r = h / 2
    const x1 = cx - w / 2
    const x2 = cx + w / 2
    return `M ${x2} ${cy} A ${r} ${r} 0 0 1 ${x2 - r} ${cy + r} L ${x1 + r} ${cy + r} A ${r} ${r} 0 0 1 ${x1} ${cy} A ${r} ${r} 0 0 1 ${x1 + r} ${cy - r} L ${x2 - r} ${cy - r} A ${r} ${r} 0 0 1 ${x2} ${cy}`
  }

  let {
    history,
    today: todayProp = $bindable(undefined),
    defaultToday = false,
    onCompleteToday,
    deadline,
    leftLabel,
    freezes,
    best,
    milestones = MILESTONES,
    date,
    burstKey,
    title = 'Daily streak',
    actionLabel = 'Complete today',
    colors = DEFAULT_COLORS,
    locale = 'en-US',
    className = '',
    class: klass = '',
    ...rest
  }: StreakChainProps = $props()

  const reduced = $derived($reducedMotion)
  let own = $state(defaultToday)
  let optimistic = $state<boolean | null>(null)
  const done = $derived(optimistic ?? todayProp ?? own)
  // The chain grows a ring once the forge has played; already done on arrival, it has grown.
  let grown = $state(done)
  let width = $state(0)
  let now = $state<number | null>(null)
  let said = $state('')
  const colorA = $derived(colors[0])
  const colorB = $derived(colors[1])

  let rootEl: HTMLDivElement | undefined
  let boxEl: HTMLDivElement | undefined
  let chainEl: SVGGElement | undefined
  let todayEl: SVGGElement | undefined
  let todayPathEl: SVGPathElement | undefined
  let pourPathEl: SVGPathElement | undefined
  let sparkEl: SVGGElement | undefined
  const ringRefs: (SVGGElement | null)[] = []
  const springs: { angle: Spring | null; gap: Spring | null } = { angle: null, gap: null }
  const geo = { pivotX: 0, pivotY: 0, sway: 0, frame: 0, onScreen: false }
  let timer: ReturnType<typeof setTimeout> | undefined
  const pourId = `streak-pour-${++counter}`

  // Done days back from today; a frozen day keeps the streak alive without adding to it.
  const streak = $derived.by(() => {
    let s = done ? 1 : 0
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i] === 'missed') break
      if (history[i] === 'done') s++
    }
    return s
  })
  const next = $derived(milestones.find((m) => m > streak) ?? null)
  const prevMilestone = $derived([...milestones].reverse().find((m) => m <= streak) ?? 0)

  $effect(() => {
    if (!done && grown) grown = false
  })

  onMount(() => {
    const box = boxEl
    if (!box) return
    const measure = () => {
      const w = box.offsetWidth
      if (w !== width) width = w
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  })

  // The clock for "left today": a minute is plenty.
  onMount(() => {
    const tick = () => {
      now = Date.now()
    }
    const first = window.setTimeout(tick, 0)
    const every = window.setInterval(tick, 30_000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(every)
    }
  })

  onDestroy(() => {
    if (timer) clearTimeout(timer)
    springs.angle?.stop()
    springs.gap?.stop()
    if (geo.frame) cancelAnimationFrame(geo.frame)
  })

  // As many rings as fit at a size you can see, today (and tomorrow, once grown) at the end.
  const slots = $derived(Math.max(5, Math.min(9, Math.round((width || 320) / 60))))
  type Slot = StreakDay | 'today' | 'tomorrow'
  const days = $derived<Slot[]>(grown ? [...history.slice(-(slots - 2)), 'today', 'tomorrow'] : [...history.slice(-(slots - 1)), 'today'])
  const n = $derived(days.length)
  const P = $derived((width || 320) / n)
  const ringW = $derived(P * 0.74)
  const ringH = $derived(Math.min(P * 0.52, 38))
  const stroke = $derived(Math.max(3, Math.min(5, P * 0.1)))
  const H = $derived(Math.ceil(ringH * 2.4 + 8))
  const cy = $derived(ringH * 0.9 + 4)
  const todayIndex = $derived(days.indexOf('today'))
  const colorAt = (i: number) => mix(colorA, Math.round(100 - (n > 1 ? i / (n - 1) : 1) * 100), colorB)
  const cxOf = (i: number) => (i + 0.5) * P

  // Today's ring: an angle and a gap on springs, plus a small sway while it waits, written straight to the SVG.
  const paintToday = () => {
    const g = todayEl
    const p = todayPathEl
    const angle = springs.angle
    const gap = springs.gap
    if (!g || !p || !angle || !gap) return
    const a = angle.get() + geo.sway
    const open = Math.max(0, gap.get())
    g.setAttribute('transform', `rotate(${a} ${geo.pivotX} ${geo.pivotY})`)
    p.style.strokeDasharray = `${100 - open} ${open}`
    p.style.strokeDashoffset = `${-open / 2}`
  }

  const startDone = done
  onMount(() => {
    springs.angle = createSpring(startDone ? 0 : OPEN_ANGLE, { stiffness: 300, damping: 12 }, paintToday, 0.02)
    springs.gap = createSpring(startDone ? 0 : OPEN_GAP, { stiffness: 340, damping: 26 }, paintToday, 0.02)
    paintToday()
  })

  $effect(() => {
    void todayIndex
    void ringW
    void stroke
    void cy
    untrack(() => {
      // Today's ring hangs from where it hooks into yesterday's: its left end.
      geo.pivotX = cxOf(todayIndex) - ringW / 2 + stroke
      geo.pivotY = cy
      paintToday()
    })
  })

  $effect(() => {
    const isDone = done
    const r = reduced
    untrack(() => {
      const angle = springs.angle
      const gap = springs.gap
      if (!angle || !gap) return
      if (r) {
        angle.jump(isDone ? 0 : OPEN_ANGLE)
        gap.jump(isDone ? 0 : OPEN_GAP)
      } else {
        angle.set(isDone ? 0 : OPEN_ANGLE)
        gap.set(isDone ? 0 : OPEN_GAP)
      }
    })
  })

  // While today waits, the open ring sways a little, on screen only.
  $effect(() => {
    const isDone = done
    const r = reduced
    const el = rootEl
    if (isDone || r || !el) {
      geo.sway = 0
      paintToday()
      return
    }
    const loop = (t: number) => {
      geo.sway = Math.sin(t / 620) * 3.2
      paintToday()
      geo.frame = geo.onScreen ? requestAnimationFrame(loop) : 0
    }
    const observer = new IntersectionObserver(([entry]) => {
      geo.onScreen = entry.isIntersecting
      if (geo.onScreen && !geo.frame) geo.frame = requestAnimationFrame(loop)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(geo.frame)
      geo.frame = 0
      geo.sway = 0
    }
  })

  // The chain grows: everything moves along one ring as tomorrow's slides in.
  let grewFrom = grown
  $effect(() => {
    const isGrown = grown
    const r = reduced
    const pNow = P
    const nNow = n
    const st = streak
    const prev = prevMilestone
    untrack(() => {
      if (grewFrom === isGrown) return
      grewFrom = isGrown
      if (!isGrown || r) return
      chainEl?.animate([{ transform: `translateX(${pNow}px)` }, { transform: 'translateX(0)' }], { duration: 680, easing: 'cubic-bezier(0.65,0,0.35,1)' })
      ringRefs[nNow - 1]?.animate(
        [
          { opacity: 0, transform: 'translateX(18px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 620, delay: 120, easing: EASE, fill: 'backwards' },
      )
      if (st === prev && prev > 0)
        ringRefs.forEach((el, i) =>
          el?.animate([{ filter: 'brightness(1)' }, { filter: 'brightness(1.5)' }, { filter: 'brightness(1)' }], { duration: 520, delay: 700 + i * 50, easing: 'ease-in-out' }),
        )
    })
  })

  function fireSparks(delayBase: number) {
    sparkEl?.querySelectorAll('line').forEach((l, i) =>
      l.animate(
        [
          { opacity: 0, transform: 'scale(0.3)' },
          { opacity: 1, transform: 'scale(1)', offset: 0.3 },
          { opacity: 0, transform: 'scale(1.7)' },
        ],
        { duration: 520, delay: delayBase + i * 22, easing: EASE, fill: 'backwards' },
      ),
    )
  }

  // External blast: fire the joint sparks once per burstKey, together with the caller's blast.
  $effect(() => {
    const bk = burstKey
    const r = reduced
    if (!bk || r) return
    untrack(() => fireSparks(0))
  })

  const forge = () => {
    if (reduced) return
    // The snap: a kick past closed, colour poured round from the joint, sparks off it.
    springs.angle?.push(-150)
    pourPathEl?.animate([{ strokeDashoffset: 100 }, { strokeDashoffset: 0 }], { duration: 560, delay: 120, easing: 'cubic-bezier(0.4,0,0.2,1)', fill: 'backwards' })
    fireSparks(140)
  }

  const complete = () => {
    if (done) return
    optimistic = true
    forge()
    said = `Today is done. ${streak + 1}-day streak.`
    if (timer) clearTimeout(timer)
    timer = setTimeout(
      () => {
        grown = true
      },
      reduced ? 0 : 760,
    )
    const settle = () => {
      if (todayProp === undefined) own = true
      else todayProp = true
      optimistic = null
    }
    const refuse = () => {
      if (timer) clearTimeout(timer)
      optimistic = false
      grown = false
      setTimeout(() => {
        optimistic = null
      }, 0)
      said = 'Couldn’t save today. Try again.'
    }
    let result: unknown
    try {
      result = onCompleteToday?.()
    } catch {
      refuse()
      return
    }
    if (result && typeof (result as Promise<unknown>).then === 'function') (result as Promise<unknown>).then(settle, refuse)
    else settle()
  }

  const letter = (i: number) => {
    if (!date) return ''
    const [y, m, d] = date.split('-').map(Number)
    const day = Date.UTC(y, m - 1, d) + (i - todayIndex) * MS
    return new Date(day).toLocaleDateString(locale, { weekday: 'narrow', timeZone: 'UTC' })
  }

  const end = $derived(deadline !== undefined ? new Date(deadline).getTime() : null)
  const left = $derived(end !== null && now !== null ? Math.max(0, end - now) : null)
  const leftText = $derived(left === null ? '' : left < 3_600_000 ? `${Math.max(1, Math.round(left / 60_000))}m left today` : `${Math.floor(left / 3_600_000)}h ${Math.round((left % 3_600_000) / 60_000)}m left today`)
  const urgent = $derived(left !== null && left < 3 * 3_600_000 && !done)
  const toNext = $derived(next ? next - streak : 0)
  const nextFill = $derived(next ? (streak - prevMilestone) / (next - prevMilestone) : 1)
  const ink = $derived(mix('var(--foreground)', 26, 'var(--border)'))

  function attachRing(node: SVGGElement, i: number) {
    ringRefs[i] = node
    return {
      update(newI: number) {
        ringRefs[i] = null
        i = newI
        ringRefs[i] = node
      },
      destroy() {
        ringRefs[i] = null
      },
    }
  }
  function attachToday(node: SVGGElement, i: number) {
    todayEl = node
    ringRefs[i] = node
    return {
      update(newI: number) {
        ringRefs[i] = null
        i = newI
        ringRefs[i] = node
      },
      destroy() {
        ringRefs[i] = null
        if (todayEl === node) todayEl = undefined
      },
    }
  }
</script>

{#snippet snow(cx: number, cyv: number, r: number)}
  <g stroke="var(--chart-1, var(--primary))" stroke-width={1.2} stroke-linecap="round" opacity={0.8}>
    {#each [0, 60, 120] as deg (deg)}
      {@const a = (deg * Math.PI) / 180}
      <line x1={cx - Math.cos(a) * r} y1={cyv - Math.sin(a) * r} x2={cx + Math.cos(a) * r} y2={cyv + Math.sin(a) * r} />
    {/each}
  </g>
{/snippet}

<div bind:this={rootEl} class="w-full rounded-[12px] bg-background shadow-[0_0_0_1px_var(--border)] {className} {klass}" {...rest}>
  <div aria-hidden="true" data-natural-width class="grid h-0" style="grid-template-columns:minmax(0, 400px)"></div>
  <div class="flex h-full flex-col p-4 sm:p-5">
    <div class="flex items-start justify-between gap-3">
      <div>
        <p class="text-[15px] text-muted-foreground">{title}</p>
        <p class="mt-1 flex items-baseline gap-2 text-foreground">
          <span class="text-[64px] font-medium leading-none tracking-[-0.045em] tabular-nums">
            <NumberRoll value={streak} duration={900} />
          </span>
          <span class="text-[18px] text-muted-foreground">{streak === 1 ? 'day' : 'days'}</span>
        </p>
      </div>
      <div class="flex flex-col items-end gap-1 pt-0.5 text-[12px] text-muted-foreground tabular-nums">
        {#if best !== undefined}
          <span>
            Best <span class="font-medium text-foreground">{Math.max(best, streak)}</span>
          </span>
        {/if}
        {#if freezes !== undefined}
          <span class="inline-flex items-center gap-1" title="Streak freezes">
            <Snowflake aria-hidden="true" class="size-3.5" style="color:var(--chart-1, var(--primary))" />
            <span class="font-medium text-foreground">{freezes}</span> {freezes === 1 ? 'freeze' : 'freezes'}
          </span>
        {/if}
      </div>
    </div>

    <div bind:this={boxEl} class="mt-6 w-full overflow-x-clip">
      {#if width > 0}
        <svg width={width} height={H + (date ? 16 : 0)} viewBox="0 0 {width} {H + (date ? 16 : 0)}" aria-hidden="true" class="block overflow-visible">
          <g bind:this={chainEl}>
            <!-- The joints between rings: a short bar hooked through each pair, missing where the chain broke. -->
            {#each days as d, i (i)}
              {#if !(i === 0 || d === 'tomorrow' || d === 'missed' || days[i - 1] === 'missed' || (d === 'today' && !done))}
                {@const x1 = cxOf(i - 1) + ringW / 2 - stroke * 1.4}
                {@const x2 = cxOf(i) - ringW / 2 + stroke * 1.4}
                {@const frozen = d === 'frozen' || days[i - 1] === 'frozen'}
                <rect
                  x={x1}
                  y={cy - stroke * 0.7}
                  width={Math.max(2, x2 - x1)}
                  height={stroke * 1.4}
                  rx={stroke * 0.7}
                  fill={frozen ? mix('var(--chart-1, var(--primary))', 40, 'var(--background)') : colorAt(i)}
                />
              {/if}
            {/each}
            {#each days as d, i (i)}
              {#if d !== 'today'}
                {@const cx = cxOf(i)}
                {@const missed = d === 'missed'}
                {@const frozen = d === 'frozen'}
                {@const ghost = d === 'tomorrow'}
                {@const color = missed ? ink : frozen ? mix('var(--chart-1, var(--primary))', 42, 'var(--background)') : ghost ? mix('var(--foreground)', 22, 'var(--border)') : colorAt(i)}
                <g
                  transform={missed ? `translate(0 ${ringH * 0.55}) rotate(14 ${cx} ${cy})` : undefined}
                  use:attachRing={i}
                >
                  <path
                    d={stadium(cx, cy, ringW, ringH)}
                    pathLength={100}
                    fill="none"
                    stroke={color}
                    stroke-width={stroke}
                    stroke-linecap="round"
                    style={missed ? 'stroke-dasharray:72 28;stroke-dashoffset:10' : ghost ? 'stroke-dasharray:5 5' : undefined}
                  />
                  {#if frozen}{@render snow(cx, cy, ringH * 0.24)}{/if}
                </g>
              {/if}
            {/each}

            <!-- Today: hanging open off the end, or forged shut. -->
            <g use:attachToday={todayIndex}>
              <path
                bind:this={todayPathEl}
                d={stadium(cxOf(todayIndex), cy, ringW, ringH)}
                pathLength={100}
                fill="none"
                stroke={done ? colorAt(todayIndex) : ink}
                stroke-width={stroke}
                stroke-linecap="round"
                style="transition:{reduced ? 'none' : `stroke 300ms ${EASE} 500ms`}"
              />
              <path
                bind:this={pourPathEl}
                d={stadium(cxOf(todayIndex), cy, ringW, ringH)}
                pathLength={100}
                fill="none"
                stroke="url(#{pourId})"
                stroke-width={stroke}
                stroke-linecap="round"
                style="stroke-dasharray:100;stroke-dashoffset:{done ? 0 : 100};opacity:{done ? 1 : 0};transition:opacity 1ms linear {done ? 0 : 300}ms"
              />
              <defs>
                <linearGradient id={pourId} x1="0" x2="1">
                  <stop offset="0" stop-color={colorA} />
                  <stop offset="1" stop-color={colorB} />
                </linearGradient>
              </defs>
            </g>
          </g>

          <g bind:this={sparkEl} stroke={colorB} stroke-width={1.6} stroke-linecap="round">
            {#each [-80, -45, -12, 20, 55] as deg (deg)}
              {@const a = (deg * Math.PI) / 180}
              {@const sx = cxOf(todayIndex) - ringW / 2 + stroke}
              <line
                x1={sx - Math.cos(a) * ringH * 0.7}
                y1={cy + Math.sin(a) * ringH * 0.7}
                x2={sx - Math.cos(a) * ringH * 1.15}
                y2={cy + Math.sin(a) * ringH * 1.15}
                style="opacity:0;transform-box:view-box;transform-origin:{sx}px {cy}px"
              />
            {/each}
          </g>

          {#if date}
            {#each days as d, i (i)}
              <text
                x={cxOf(i)}
                y={H + 11}
                text-anchor="middle"
                class="text-[10px] {d === 'today' ? 'fill-foreground font-semibold' : 'fill-muted-foreground'}"
              >
                {d === 'today' ? 'Today' : letter(i)}
              </text>
            {/each}
          {/if}
        </svg>
      {/if}
    </div>

    <div class="mt-auto flex items-center justify-between gap-3 pt-3 text-[12px] tabular-nums">
      <span class={urgent ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}>
        <TextMorph children={done ? 'Saved for today' : leftLabel || leftText || 'Today is still open'} />
      </span>
      {#if next}
        <span class="text-muted-foreground">
          <span class="font-medium text-foreground">
            <NumberRoll value={toNext} duration={700} direction="down" />
          </span>
          {toNext === 1 ? 'day' : 'days'} to {next}
        </span>
      {/if}
    </div>
    {#if next}
      <div aria-hidden="true" class="relative mt-1.5 h-2">
        <div class="absolute inset-0" style="background:{mix('var(--foreground)', 14)};mask-image:{TICKS};-webkit-mask-image:{TICKS}"></div>
        <div
          class="absolute inset-0 origin-left"
          style="background:linear-gradient(90deg, {colorA}, {colorB});mask-image:{TICKS};-webkit-mask-image:{TICKS};transform:scaleX({Math.max(0.02, nextFill)});transition:{reduced ? 'none' : `transform 700ms ${EASE} 600ms`}"
        ></div>
      </div>
    {/if}

    <p class="sr-only" aria-live="polite">
      {said}
    </p>
    <div class="sr-only">
      <ul aria-label="Recent days">
        {#each days.filter((d) => d !== 'tomorrow') as d, i (i)}
          <li>
            {date ? letter(i) : `Day ${i + 1}`}: {d === 'today' ? (done ? 'today, done' : 'today, not done yet') : d}
          </li>
        {/each}
      </ul>
    </div>
  </div>
</div>
