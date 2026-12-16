<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export interface HeatmapDay {
    /** "YYYY-MM-DD". Days missing from the data count as zero. */
    date: string
    value: number
  }

  export interface ActivityHeatmapProps {
    data: HeatmapDay[]
    /** The last day shown, "YYYY-MM-DD"; defaults to the latest day in the data. */
    end?: string
    /** The most weeks to show; fewer when the card is narrow. */
    weeks?: number
    /** The first row: 0 for Sunday, 1 for Monday. */
    weekStart?: 0 | 1
    /** What's being counted, e.g. { one: "order", other: "orders" }. */
    unit?: { one: string; other: string }
    /** The colour of the busiest days; the other steps are mixed from it. */
    color?: string
    /** Lower bounds of levels 1 to 4. By default they come from the data's own quartiles. */
    thresholds?: [number, number, number, number]
    title?: Snippet | string
    description?: Snippet | string
    action?: Snippet
    locales?: string | string[]
    onDayClick?: (day: HeatmapDay) => void
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    [key: string]: unknown
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import { reducedMotion } from '../lib/motion'
  import NumberRoll from './NumberRoll.svelte'
  import TextMorph from './TextMorph.svelte'

  /* ─────────────────────────────────────────────────────────
   * ACTIVITY HEATMAP: every day as a square, weeks across
   *
   *   arrive    the first time it's on screen the days fill in
   *             as a wave from the oldest week to the newest, and
   *             the total rolls up from zero
   *   point     point at a day (or move to it with the arrow keys)
   *             and one readout glides along the rail above the
   *             grid to its week: the count rolls, the date morphs.
   *             At rest the readout sits on the busiest day
   *   level     point at a step of the legend and every day
   *             outside that band steps back
   *   data      new numbers or a new colour ripple across the grid
   *             week by week instead of switching at once
   *   fit       it shows as many of the weeks as fit at a readable
   *             size, newest on the right
   *
   * The grid is a real ARIA grid: one tab stop, arrow keys, Home
   * and End, and each day's count and date as its label.
   * ───────────────────────────────────────────────────────── */

  const EASE = 'cubic-bezier(0.16,1,0.3,1)'
  const DAY = 86_400_000
  const GAP = 3
  const MIN_CELL = 10
  const MAX_CELL = 16
  const LABELS = 30
  const UNIT = { one: 'contribution', other: 'contributions' }
  const MIX = [0, 28, 52, 76, 100]

  const parse = (date: string) => Date.parse(`${date}T00:00:00Z`)
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10)

  /** The quartiles of the days that have anything, as the lower bounds of levels 2 to 4 (level 1 is anything above zero). */
  function quartiles(values: number[]): [number, number, number, number] {
    const sorted = values.filter((v) => v > 0).sort((a, b) => a - b)
    if (!sorted.length) return [1, 2, 3, 4]
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
    return [Number.MIN_VALUE, at(0.25), at(0.5), at(0.75)]
  }

  const levelOf = (v: number, t: [number, number, number, number]) => (v <= 0 ? 0 : v >= t[3] ? 4 : v >= t[2] ? 3 : v >= t[1] ? 2 : v >= t[0] ? 1 : 0)

  let {
    data,
    end,
    weeks = 26,
    weekStart = 0,
    unit = UNIT,
    color = 'var(--chart-3, #1baf7a)',
    thresholds,
    title,
    description,
    action,
    locales,
    onDayClick,
    className = '',
    class: klass = '',
    ...rest
  }: ActivityHeatmapProps = $props()

  const reduced = $derived($reducedMotion)
  const lang = $derived(locales)

  let rootEl: HTMLDivElement | undefined
  let bodyEl: HTMLDivElement | undefined
  let pillEl: HTMLDivElement | undefined
  const cellRefs = new Map<string, HTMLElement>()
  let width = $state(0)
  let pillWidth = $state(0)
  let visible = $state(false)
  let pointed = $state<string | null>(null)
  let focused = $state<string | null>(null)
  let band = $state<number | null>(null)

  onMount(() => {
    const el = rootEl
    if (!el || typeof IntersectionObserver === 'undefined') {
      visible = true
    } else {
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry.isIntersecting) {
            visible = true
            observer.disconnect()
          }
        },
        { rootMargin: '0px 0px -10% 0px' },
      )
      observer.observe(el)
      return () => observer.disconnect()
    }
  })

  onMount(() => {
    const el = bodyEl
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.floor(entry.contentRect.width)
      if (w !== width) width = w
    })
    observer.observe(el)
    return () => observer.disconnect()
  })

  onMount(() => {
    const el = pillEl
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const w = el.offsetWidth
      if (w !== pillWidth) pillWidth = w
    })
    observer.observe(el)
    return () => observer.disconnect()
  })

  // The weeks that fit: at least MIN_CELL a day, never more than asked for.
  const room = $derived(Math.max(0, width - LABELS))
  const shown = $derived(width ? Math.max(4, Math.min(weeks, Math.floor((room + GAP) / (MIN_CELL + GAP)))) : weeks)
  const cell = $derived(width ? Math.min(MAX_CELL, (room + GAP) / shown - GAP) : MAX_CELL)
  const gridWidth = $derived(shown * (cell + GAP) - GAP)

  const computed = $derived.by(() => {
    // Intl formatters are rebuilt only when the language or inputs change.
    const fmtDayLong = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    const fmtMonth = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', month: 'short' })
    void lang
    const values = new Map<string, number>()
    for (const d of data) values.set(d.date, (values.get(d.date) ?? 0) + d.value)
    const lastDate = end ?? data.reduce((latest, d) => (d.date > latest ? d.date : latest), data[0]?.date ?? '')
    const last = lastDate ? parse(lastDate) : 0
    const lastRow = last ? (new Date(last).getUTCDay() - weekStart + 7) % 7 : 0
    const first = last - ((shown - 1) * 7 + lastRow) * DAY

    // Columns are weeks, rows are weekdays; days after the last one are left out.
    const grid = Array.from({ length: 7 }, (_, row) =>
      Array.from({ length: shown }, (_, col) => {
        const t = first + (col * 7 + row) * DAY
        const date = iso(t)
        const value = values.get(date) ?? 0
        const future = t > last
        return { date, t, row, col, value, future, label: future ? undefined : `${value} ${value === 1 ? unit.one : unit.other}, ${fmtDayLong.format(t)}` }
      }),
    )
    // In date order (the grid itself runs row by row).
    const days = grid
      .flat()
      .filter((d) => !d.future && last)
      .sort((a, b) => a.t - b.t)
    const levels = thresholds ?? quartiles(days.map((d) => d.value))
    const total = days.reduce((sum, d) => sum + d.value, 0)
    const peak = days.reduce<(typeof days)[number] | null>((best, d) => (!best || d.value > best.value ? d : best), null)
    const endDate = iso(last)
    const monthTotal = days.filter((d) => d.date.slice(0, 7) === endDate.slice(0, 7)).reduce((sum, d) => sum + d.value, 0)
    const todayTotal = days.find((d) => d.date === endDate)?.value ?? 0

    // A month's name over the first week that starts in it, if there's room before the next.
    const months: { col: number; label: string }[] = []
    for (let col = 0; col < shown; col++) {
      const t = grid[0][col].t
      const prev = col > 0 ? grid[0][col - 1].t : null
      if (prev === null ? new Date(t).getUTCDate() <= 7 : new Date(t).getUTCMonth() !== new Date(prev).getUTCMonth()) {
        if (!months.length || col - months[months.length - 1].col >= 3) months.push({ col, label: fmtMonth.format(t) })
      }
    }
    return { grid, days, levels, total, peak, months, last, monthTotal, todayTotal, fmtDayLong }
  })

  const grid = $derived(computed.grid)
  const days = $derived(computed.days)
  const levels = $derived(computed.levels)
  const total = $derived(computed.total)
  const peak = $derived(computed.peak)
  const months = $derived(computed.months)
  const last = $derived(computed.last)
  const monthTotal = $derived(computed.monthTotal)
  const todayTotal = $derived(computed.todayTotal)
  const fmtDayLong = $derived(computed.fmtDayLong)
  const fmtDayShort = $derived(new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }))
  const fmtWeekday = $derived(new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'short' }))
  const weekdayLabels = $derived(Array.from({ length: 7 }, (_, row) => fmtWeekday.format(Date.UTC(2026, 0, 4 + ((row + weekStart) % 7)))))

  const current = $derived(days.find((d) => d.date === (pointed ?? focused)) ?? (peak && peak.value > 0 ? peak : null))
  const named = (n: number) => (n === 1 ? unit.one : unit.other)
  const dayLabel = (t: number, long = false) => (long ? fmtDayLong : fmtDayShort).format(t)

  // Header total cycles yearly → monthly → today every 5 seconds.
  let cycle = $state(0)
  onMount(() => {
    const iv = window.setInterval(() => {
      cycle = (cycle + 1) % 3
    }, 5000)
    return () => window.clearInterval(iv)
  })
  const cycleValue = $derived([total, monthTotal, todayTotal][cycle] ?? total)
  const isIdLocale = $derived((Array.isArray(locales) ? locales[0] : locales)?.startsWith('id') ?? false)
  const cycleCaption = $derived(
    cycle === 1 ? `${named(monthTotal)} ${isIdLocale ? 'bulan ini' : 'this month'}` : cycle === 2 ? `${named(todayTotal)} ${isIdLocale ? 'hari ini' : 'today'}` : `${named(total)} in the last ${shown} weeks`,
  )

  const centerOffset = $derived(Math.max(0, Math.floor((width - (LABELS + gridWidth)) / 2)))
  const x = $derived(current ? LABELS + centerOffset + current.col * (cell + GAP) + cell / 2 : LABELS + centerOffset)
  const half = $derived(pillWidth / 2)
  const pillX = $derived(Math.min(Math.max(x, half), Math.max(half, LABELS + centerOffset + gridWidth - half)))

  const fill = (level: number) =>
    level === 0 ? 'color-mix(in oklab, var(--foreground) 7%, transparent)' : `color-mix(in oklab, ${color} ${MIX[level]}%, var(--background))`
  const fills = $derived([0, 1, 2, 3, 4].map((level) => fill(level)))

  const move = (date: string) => {
    focused = date
    cellRefs.get(date)?.focus()
  }

  function registerCell(node: HTMLElement, date: string) {
    cellRefs.set(date, node)
    return {
      destroy() {
        cellRefs.delete(date)
      },
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const at = days.find((d) => d.date === focused) ?? peak ?? days[days.length - 1]
    if (!at) return
    const steps: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
    let next: number | null = null
    if (e.key in steps) next = at.t + steps[e.key] * DAY
    else if (e.key === 'Home') next = days[0]?.t ?? null
    else if (e.key === 'End') next = days[days.length - 1]?.t ?? null
    else if ((e.key === 'Enter' || e.key === ' ') && onDayClick) {
      e.preventDefault()
      onDayClick({ date: at.date, value: at.value })
      return
    }
    if (next === null) return
    e.preventDefault()
    if (next >= (days[0]?.t ?? 0) && next <= last) move(iso(next))
  }

  const tabStop = $derived(focused ?? current?.date ?? days[days.length - 1]?.date)
</script>

<div bind:this={rootEl} class="w-full rounded-[12px] border border-border bg-card {className} {klass}" {...rest}>
  <!-- Its natural width where the parent sizes to its content (a centred flex column), without forcing it on narrow screens. -->
  <div aria-hidden="true" data-natural-width class="grid h-0" style="grid-template-columns:minmax(0, 640px)"></div>
  <div class="@container w-full">
    <div class="p-4 @md:p-5">
      <div class="mb-1 flex items-start justify-between gap-3">
        <div class="min-w-0">
          {#if title}
            <p class="text-[15px] font-medium text-foreground @md:text-[16px]">
              {#if typeof title === 'string'}{title}{:else}{@render title()}{/if}
            </p>
          {/if}
          {#if description}
            <p class="mt-0.5 text-[12px] text-muted-foreground @md:text-[12.5px]">
              {#if typeof description === 'string'}{description}{:else}{@render description()}{/if}
            </p>
          {/if}
        </div>
        <div class="flex shrink-0 items-start gap-3">
          {#if action}<div class="shrink-0">{@render action()}</div>{/if}
          <p class="flex flex-col items-end text-[12px] text-muted-foreground @md:text-[12.5px]">
            <span class="text-[22px] font-semibold leading-none tracking-[-0.03em] text-foreground tabular-nums @md:text-[26px]">
              <NumberRoll value={visible ? cycleValue : 0} locales={locales} duration={1000} />
            </span>
            <span class="-mt-0.5 leading-tight"><TextMorph children={cycleCaption} /></span>
          </p>
        </div>
      </div>

      <div bind:this={bodyEl} class="relative mt-3 w-full" onpointerleave={() => (pointed = null)}>
        <!-- The readout: one pill that glides to the day being pointed at, or rests on the busiest one. -->
        <div class="relative h-7">
          <div
            bind:this={pillEl}
            aria-hidden="true"
            class="absolute left-0 top-0 flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full bg-foreground px-2.5 text-[11.5px] text-background"
            style="transform:translateX({pillX - half}px);opacity:{current && width ? 1 : 0};transition:{reduced ? 'none' : `transform 300ms ${EASE}, opacity 200ms ${EASE}`}"
          >
            <span class="font-medium tabular-nums">
              <NumberRoll value={current?.value ?? 0} locales={locales} duration={600} />
            </span>
            <span class="opacity-70">
              <TextMorph duration={360} children={`${named(current?.value ?? 0)} · ${current ? dayLabel(current.t) : ''}`} />
            </span>
          </div>
        </div>

        <!-- Month names over the weeks they start in. -->
        <div aria-hidden="true" class="relative h-4 text-[10.5px] text-muted-foreground @md:text-[11px]" style="margin-left:{LABELS + centerOffset}px">
          {#each months as m (m.col)}
            <span class="absolute top-0" style="left:{m.col * (cell + GAP)}px">{m.label}</span>
          {/each}
        </div>

        <div class="mt-1 flex justify-center">
          <div aria-hidden="true" class="grid shrink-0 text-[10.5px] text-muted-foreground @md:text-[11px]" style="width:{LABELS}px;grid-template-rows:repeat(7, {cell}px);row-gap:{GAP}px">
            {#each weekdayLabels as label, row (row)}
              <span class="leading-none" style="line-height:{cell}px">
                {weekStart === 0 ? (row % 2 === 1 ? label : '') : row % 2 === 0 && row < 6 ? label : ''}
              </span>
            {/each}
          </div>

          <div
            role="grid"
            aria-label={`${total} ${named(total)} in the last ${shown} weeks`}
            aria-readonly="true"
            onkeydown={onKeyDown}
            onblur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focused = null
            }}
            class="grid"
            style="width:{gridWidth}px;grid-template-columns:repeat({shown}, {cell}px);grid-template-rows:repeat(7, {cell}px);gap:{GAP}px"
          >
            {#each grid as rowCells, r (r)}
              <div role="row" class="contents">
                {#each rowCells as d (d.date)}
                  {@const level = levelOf(d.value, levels)}
                  {@const out = band !== null && level !== band}
                  <span
                    role="gridcell"
                    aria-label={d.label}
                    aria-hidden={d.future || undefined}
                    tabindex={!d.future && d.date === tabStop ? 0 : -1}
                    onpointerenter={(e) => !d.future && e.pointerType === 'mouse' && (pointed = d.date)}
                    onpointerdown={(e) => !d.future && e.pointerType !== 'mouse' && (pointed = d.date)}
                    onfocus={() => (focused = d.date)}
                    onclick={() => !d.future && onDayClick?.({ date: d.date, value: d.value })}
                    class="rounded-[3px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 {onDayClick && !d.future ? 'cursor-pointer' : ''}"
                    style="grid-column:{d.col + 1};grid-row:{d.row + 1};visibility:{d.future ? 'hidden' : 'visible'};background:{fills[visible ? level : 0]};opacity:{out ? 0.22 : 1};box-shadow:{(pointed ?? focused) === d.date ? 'inset 0 0 0 1.5px var(--foreground)' : 'none'};transition:{reduced ? 'none' : `background-color 520ms ${EASE} ${d.col * 16}ms, opacity 200ms ${EASE}, box-shadow 160ms ${EASE}`}"
                    use:registerCell={d.date}
                  ></span>
                {/each}
              </div>
            {/each}
          </div>
        </div>
      </div>

      <!-- The scale: point at a step to see only the days in it. -->
      <div class="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground" onpointerleave={() => (band = null)}>
        <span>Less</span>
        {#each [0, 1, 2, 3, 4] as level (level)}
          <span
            aria-hidden="true"
            onpointerenter={() => (band = level)}
            class="size-[11px] cursor-default rounded-[3px] transition-[box-shadow] duration-150"
            style="background:{fill(level)};box-shadow:{band === level ? '0 0 0 1.5px var(--foreground)' : 'none'};transition:{reduced ? 'none' : `background-color 520ms ${EASE}`}"
          ></span>
        {/each}
        <span>More</span>
      </div>
    </div>
  </div>
</div>
