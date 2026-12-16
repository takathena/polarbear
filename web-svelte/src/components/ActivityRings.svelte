<script lang="ts" module>
  export interface RingGoal {
    id: string
    label: string
    /** The day's target. */
    goal: number
    format?: Intl.NumberFormatOptions
  }

  export interface RingDay {
    key: string
    /** Under the small ring, e.g. "F". */
    label: string
    /** In the title, e.g. "Friday 9 October". */
    title?: string
    /** One per goal; null for a day still to come. */
    values: (number | null)[]
  }

  export interface ActivityRingsProps {
    /** Up to three, outermost first. */
    goals: RingGoal[]
    /** The week, oldest first. */
    days: RingDay[]
    value?: string
    defaultValue?: string
    onValueChange?: (key: string) => void
    locales?: string | string[]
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
   * ACTIVITY RINGS: three daily goals as concentric rings
   *
   *   arrive    the first time it's on screen the rings sweep
   *             round from the top, outer first, and every figure
   *             rolls up from zero
   *   day       the week sits underneath as seven small rings:
   *             pick a day and the big rings sweep to it, the
   *             day's name morphs and every figure rolls; days
   *             still to come are quiet and can't be picked
   *   past      a goal beaten carries on round for a second lap,
   *             with a dot marking where it's got to
   *   focus     point at a ring or its row and the other two step
   *             back
   *
   * The legend is real text (figure, goal and share), the week is
   * a radio group, and the rings themselves are decoration.
   * ───────────────────────────────────────────────────────── */

  const EASE = 'cubic-bezier(0.16,1,0.3,1)'
  const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40'
  const COLORS = ['#84cc16', '#10b981', 'var(--chart-3, #1baf7a)']
  const BIG = { size: 132, stroke: 12, gap: 3 }
  const SMALL = { size: 28, stroke: 3, gap: 1 }

  let { goals: allGoals, days, value = $bindable(undefined), defaultValue, onValueChange, locales, className = '', class: klass = '', ...rest }: ActivityRingsProps = $props()

  const reduced = $derived($reducedMotion)
  const goals = $derived(allGoals.slice(0, 3))
  const lastDay = $derived(Math.max(0, days.reduce((last, d, i) => (d.values.some((v) => v !== null) ? i : last), 0)))
  let own = $state<string | undefined>(defaultValue ?? days[Math.max(0, days.reduce((last, d, i) => (d.values.some((v) => v !== null) ? i : last), 0))]?.key)
  const dayKey = $derived(value ?? own)
  const index = $derived(Math.max(0, days.findIndex((d) => d.key === dayKey)))
  const day = $derived(days[index])
  let visible = $state(false)
  let focus = $state<number | null>(null)
  let rootEl: HTMLDivElement | undefined
  const dayRefs: (HTMLButtonElement | null)[] = []

  onMount(() => {
    const el = rootEl
    if (!el || typeof IntersectionObserver === 'undefined') {
      visible = true
      return
    }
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
  })

  const pick = (i: number, moveFocus = false) => {
    const target = days[i]
    if (!target || i > lastDay) return
    if (value === undefined) own = target.key
    value = target.key
    onValueChange?.(target.key)
    if (moveFocus) dayRefs[i]?.focus()
  }

  const share = (g: number, d = day) => (d && d.values[g] != null ? (d.values[g] as number) / (goals[g].goal || 1) : 0)
  const fmt = (n: number, g: RingGoal) => new Intl.NumberFormat(locales, g.format).format(n)

  function attachDay(node: HTMLButtonElement, i: number) {
    dayRefs[i] = node
    return {
      destroy() {
        dayRefs[i] = null
      },
    }
  }
</script>

{#snippet ring(geo: typeof BIG, i: number, shareVal: number, color: string, dim: boolean, delay: number, tip: boolean)}
  {@const r = geo.size / 2 - geo.stroke / 2 - i * (geo.stroke + geo.gap)}
  {@const c = 2 * Math.PI * r}
  {@const lap = Math.min(1, Math.max(0, shareVal))}
  {@const over = Math.min(1, Math.max(0, shareVal - 1))}
  {@const centre = geo.size / 2}
  {@const angle = over * 2 * Math.PI - Math.PI / 2}
  {@const sweep = reduced ? 'none' : `stroke-dashoffset 1100ms ${EASE} ${delay}ms, opacity 300ms ${EASE}`}
  <g style="opacity:{dim ? 0.3 : 1};transition:{reduced ? 'none' : `opacity 300ms ${EASE}`}">
    <circle cx={centre} cy={centre} r={r} fill="none" stroke="color-mix(in oklab, {color} 16%, var(--background))" stroke-width={geo.stroke} />
    <circle
      cx={centre}
      cy={centre}
      r={r}
      fill="none"
      stroke={color}
      stroke-width={geo.stroke}
      stroke-linecap="round"
      stroke-dasharray={c}
      transform="rotate(-90 {centre} {centre})"
      style="stroke-dashoffset:{c * (1 - lap)};opacity:{lap > 0 ? 1 : 0};transition:{sweep}"
    />
    {#if tip}
      <circle
        cx={centre}
        cy={centre}
        r={r}
        fill="none"
        stroke={color}
        stroke-width={geo.stroke}
        stroke-linecap="round"
        stroke-dasharray={c}
        transform="rotate(-90 {centre} {centre})"
        style="stroke-dashoffset:{c * (1 - over)};opacity:{over > 0 ? 1 : 0};transition:{sweep}"
      />
      <!-- Where the second lap has got to: a dot ringed in the surface colour, so it reads over the first lap. -->
      <circle
        cx={centre + r * Math.cos(angle)}
        cy={centre + r * Math.sin(angle)}
        r={geo.stroke / 2 - 1}
        fill={color}
        stroke="var(--background)"
        stroke-width={2}
        style="opacity:{over > 0.02 ? 1 : 0};transition:{reduced ? 'none' : `opacity 300ms ${EASE} ${over > 0.02 ? 900 + delay : 0}ms`}"
      />
    {/if}
  </g>
{/snippet}

<div bind:this={rootEl} class="@container w-full {className} {klass}" {...rest}>
  <div class="flex h-full flex-col">
    <p class="pb-2 text-[12px] text-muted-foreground @md:text-[13px]">
      <TextMorph children={day?.title ?? day?.label ?? ''} />
    </p>

    <div class="flex flex-1 items-center gap-4 @md:gap-6" onpointerleave={() => (focus = null)}>
      <svg aria-hidden="true" viewBox="0 0 {BIG.size} {BIG.size}" class="w-[116px] shrink-0 @md:w-[140px]">
        {#each goals as g, i (g.id)}
          {@render ring(BIG, i, visible ? share(i) : 0, COLORS[i], focus !== null && focus !== i, visible ? i * 120 : 0, true)}
        {/each}
      </svg>

      <ul class="min-w-0 flex-1 divide-y divide-border">
        {#each goals as g, i (g.id)}
          {@const v = day?.values[i]}
          {@const s = share(i)}
          <li
            onpointerenter={() => (focus = i)}
            class="py-1.5 transition-opacity duration-300 first:pt-0 last:pb-0 @md:py-2"
            style="opacity:{focus !== null && focus !== i ? 0.45 : 1}"
          >
            <span class="flex items-center gap-1.5 text-[11.5px] text-muted-foreground @md:text-[12px]">
              <span aria-hidden="true" class="size-[7px] shrink-0 rounded-full" style="background:{COLORS[i]}"></span>
              <span class="truncate">{g.label}</span>
            </span>
            <span class="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
              <span class="text-[14px] font-medium tracking-[-0.01em] text-foreground @md:text-[15px]">
                <NumberRoll value={visible && v != null ? v : 0} format={g.format} locales={locales} duration={900} />
              </span>
              <span class="text-[11px] text-muted-foreground @md:text-[11.5px]">/ {fmt(g.goal, g)}</span>
              <span class="ml-auto text-[11px] tabular-nums @md:text-[11.5px] {s >= 1 ? 'font-medium text-foreground' : 'text-muted-foreground'}">
                <NumberRoll value={visible ? s : 0} format={{ style: 'percent' }} duration={900} />
              </span>
            </span>
          </li>
        {/each}
      </ul>
    </div>

    <!-- The week: seven small rings; pick one to see that day. -->
    <div
      role="radiogroup"
      aria-label="Day"
      class="mt-auto grid grid-cols-7 gap-0.5 pt-3"
      onkeydown={(e) => {
        const moves: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: lastDay }
        if (!(e.key in moves)) return
        e.preventDefault()
        pick(Math.min(lastDay, Math.max(0, moves[e.key])), true)
      }}
    >
      {#each days as d, i (d.key)}
        {@const selected = i === index}
        {@const future = i > lastDay}
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-disabled={future || undefined}
          aria-label={`${d.title ?? d.label}${future ? ', still to come' : `: ${goals.map((g, gi) => `${g.label} ${Math.round(share(gi, d) * 100)}%`).join(', ')}`}`}
          tabindex={selected ? 0 : -1}
          onclick={() => pick(i)}
          class="flex flex-col items-center gap-1 rounded-[10px] py-1.5 transition-colors duration-300 {FOCUS} {selected ? 'bg-accent' : future ? 'cursor-default' : 'hover:bg-accent/60'}"
          use:attachDay={i}
        >
          <svg aria-hidden="true" viewBox="0 0 {SMALL.size} {SMALL.size}" class="w-6 @md:w-7" style="opacity:{future ? 0.35 : 1}">
            {#each goals as g, gi (g.id)}
              {@render ring(SMALL, gi, visible ? share(gi, d) : 0, COLORS[gi], false, visible ? i * 40 : 0, false)}
            {/each}
          </svg>
          <span class="text-[10.5px] leading-none @md:text-[11px] {selected ? 'font-medium text-foreground' : 'text-muted-foreground'}">{d.label}</span>
        </button>
      {/each}
    </div>
  </div>
</div>
