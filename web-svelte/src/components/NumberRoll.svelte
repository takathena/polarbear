<script lang="ts" module>
  export interface NumberRollProps {
    value: number
    /** Intl.NumberFormat options, e.g. { style: "currency", currency: "USD" }. */
    format?: Intl.NumberFormatOptions
    /** Format in this locale everywhere. */
    locales?: string | string[]
    prefix?: string
    suffix?: string
    /** Start from this value and roll to `value` once mounted, e.g. 0 for stats. */
    from?: number
    /** Roll duration in ms. */
    duration?: number
    /** Always roll this way, e.g. "down" for a countdown's seconds, which wrap from 00 to 59. Defaults to the way the number moved. */
    direction?: 'up' | 'down'
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    style?: string | Record<string, string | number>
    [key: string]: unknown
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { reducedMotion } from '../lib/motion'

  /* ─────────────────────────────────────────────────────────
   * NUMBER ROLL: numbers that change like an odometer
   *
   *   rolling   each digit is a column that rolls to its new
   *             value, in the direction the number moved: going
   *             up, a 9 rolls on to 0 instead of spinning back
   *   places    new places slide open from nothing; lost ones
   *             fold away
   *   format    anything Intl.NumberFormat does: currency,
   *             percent, compact ("1.2K"), decimals
   *
   * The real number is always there as text for screen readers
   * and copy and paste; the columns are only what you see.
   * ───────────────────────────────────────────────────────── */

  type Column = { key: string; char: string; digit: number | null }

  const EASE = 'cubic-bezier(0.16,1,0.3,1)'
  const SETS = 5 // the strip repeats 0–9 five times so a roll never runs out of digits
  const MIDDLE = 20
  /** The strip as one text node, a digit a line: fifty lines, but one element to lay out instead of fifty. */
  const STRIP = Array.from({ length: SETS * 10 }, (_, i) => i % 10).join('\n')

  /** Digits are keyed by their place counted from the right, so the units column stays the units column. */
  function columnsOf(text: string): Column[] {
    const chars = [...text]
    const seen = new Map<string, number>()
    let place = 0
    const out: Column[] = []
    for (let i = chars.length - 1; i >= 0; i--) {
      const char = chars[i]
      if (/\d/.test(char)) out.push({ key: `d${place++}`, char, digit: Number(char) })
      else {
        // Symbols are keyed by how many of the same symbol sit to their right, so a comma that shifts is the same comma.
        const n = seen.get(char) ?? 0
        seen.set(char, n + 1)
        out.push({ key: `s${char}${n}`, char, digit: null })
      }
    }
    return out.reverse()
  }

  let {
    value,
    format,
    locales,
    prefix = '',
    suffix = '',
    from,
    duration = 900,
    direction,
    className = '',
    class: klass = '',
    style,
    ...rest
  }: NumberRollProps = $props()

  const reduced = $derived($reducedMotion)

  let shown = $state(from ?? value)

  // Roll from `from` to the real value once on screen (a frame later, so the start is painted).
  $effect(() => {
    const v = value
    const frame = requestAnimationFrame(() => {
      shown = v
    })
    return () => cancelAnimationFrame(frame)
  })

  const formatKey = $derived(JSON.stringify(format ?? null) + '|' + JSON.stringify(locales ?? null))
  const formatter = $derived.by(() => {
    void formatKey
    return new Intl.NumberFormat(locales, format)
  })
  const text = $derived(`${prefix}${formatter.format(shown)}${suffix}`)
  const cols = $derived(columnsOf(text))
  const realText = $derived(`${prefix}${formatter.format(value)}${suffix}`)

  // What changed since the last number: places that are new (they slide open and roll in from 0), places that
  // are gone (they fold away) and which way it moved.
  let lastText = $state(text)
  let lastShown = $state(shown)
  let leaving = $state<Column[]>([])
  let moved = $state(0)
  // Place keys that entered after first paint (accumulated: React's Place captures `enter` at mount and keeps it).
  let enterKeys = $state<ReadonlySet<string>>(new Set())
  let leaveTimer: ReturnType<typeof setTimeout> | undefined

  $effect.pre(() => {
    const t = text
    const colsNow = cols
    const shownNow = shown
    const r = reduced
    untrack(() => {
      if (lastText === t && lastShown === shownNow) return
      const beforeSet = new Set(columnsOf(lastText).map((c) => c.key))
      const afterSet = new Set(colsNow.map((c) => c.key))
      moved = Math.sign(shownNow - lastShown)
      const entering = colsNow.filter((c) => !beforeSet.has(c.key)).map((c) => c.key)
      if (entering.length) enterKeys = new Set([...enterKeys, ...entering])
      leaving = r ? [] : columnsOf(lastText).filter((c) => !afterSet.has(c.key))
      lastText = t
      lastShown = shownNow
      if (leaveTimer) clearTimeout(leaveTimer)
      if (leaving.length) {
        leaveTimer = setTimeout(() => {
          leaving = []
        }, 420)
      }
    })
  })

  const trend = $derived(direction === 'up' ? 1 : direction === 'down' ? -1 : moved)

  // Per-digit strip state, keyed like React's memoised Digit (start pose captured at first sight of the place).
  type DigitState = { pos: number; start: number; el: HTMLSpanElement | null }
  const digitStates = new Map<string, DigitState>()
  function digitState(col: Column): DigitState {
    let s = digitStates.get(col.key)
    if (!s) {
      const rollIn = enterKeys.has(col.key)
      const start = MIDDLE + (rollIn ? 0 : (col.digit ?? 0))
      s = { pos: start, start, el: null }
      digitStates.set(col.key, s)
    }
    return s
  }

  function placeStrip(colKey: string, pos: number, animate: boolean) {
    const strip = digitStates.get(colKey)?.el
    if (!strip) return
    strip.style.transition = animate ? `transform ${duration}ms ${EASE}` : 'none'
    strip.style.transform = `translateY(${(-pos * 100) / (SETS * 10)}%)`
  }

  function settle(colKey: string) {
    const s = digitStates.get(colKey)
    if (!s) return
    s.pos = MIDDLE + (((s.pos % 10) + 10) % 10)
    placeStrip(colKey, s.pos, false)
  }

  // Drive every digit strip to its new value (React Digit's layout effect), after the columns render.
  $effect(() => {
    const colsNow = cols
    const tr = trend
    const r = reduced
    const dur = duration
    void dur
    untrack(() => {
      for (const col of colsNow) {
        if (col.digit === null) continue
        const s = digitState(col)
        const digit = col.digit
        const current = s.pos
        const showing = ((current % 10) + 10) % 10
        if (showing === digit) continue
        if (r) {
          s.pos = MIDDLE + digit
          placeStrip(col.key, s.pos, false)
          continue
        }
        const up = tr > 0 || (tr === 0 && digit > showing)
        let target = up ? current + ((digit - showing + 10) % 10) : current - ((showing - digit + 10) % 10)
        // Values arriving faster than a roll (a progress percent) never let it re-centre, so before it runs off the strip,
        // jump the strip back by whole sets mid-roll (it looks identical) and roll on from there.
        if (target < 10 || target > SETS * 10 - 11) {
          const shift = Math.round((target - MIDDLE) / 10) * 10
          const strip = s.el
          if (strip?.offsetHeight) {
            let visual = current
            try {
              visual = -new DOMMatrixReadOnly(getComputedStyle(strip).transform).m42 / (strip.offsetHeight / (SETS * 10))
            } catch {}
            strip.style.transition = 'none'
            strip.style.transform = `translateY(${(-(visual - shift) * 100) / (SETS * 10)}%)`
            void strip.offsetHeight
          }
          target -= shift
        }
        s.pos = target
        placeStrip(col.key, target, true)
      }
    })
  })

  function attachStrip(node: HTMLSpanElement, col: Column) {
    const s = digitState(col)
    s.el = node
    // Apply the start pose imperatively too: the inline style below uses the captured start.
    return {
      destroy() {
        if (s.el === node) s.el = null
      },
    }
  }

  const styleStr = $derived(
    typeof style === 'string'
      ? style
      : style
        ? Object.entries(style)
            .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${v}`)
            .join(';')
        : undefined,
  )
</script>

<span class="inline-flex tabular-nums {className} {klass}" style={styleStr} {...rest}>
  <span class="sr-only">{realText}</span>
  <span aria-hidden="true" class="inline-flex items-baseline whitespace-pre">
    {#each leaving as c (`out-${c.key}`)}
      <span class="inline-block [clip-path:inset(0)] animate-[ui-col-out_400ms_cubic-bezier(0.16,1,0.3,1)_forwards]">{c.char}</span>
    {/each}
    {#each cols as c (c.key)}
      <span
        class="inline-block {enterKeys.has(c.key) && !reduced ? '[clip-path:inset(0)] animate-[ui-col-in_500ms_cubic-bezier(0.16,1,0.3,1)_both]' : ''}"
      >
        {#if c.digit === null}
          {c.char}
        {:else}
          {@const ds = digitState(c)}
          <span class="relative inline-block [clip-path:inset(0)]">
            <span class="invisible">{c.digit}</span>
            <span
              aria-hidden="true"
              ontransitionend={() => settle(c.key)}
              class="absolute inset-x-0 top-0 block whitespace-pre text-center"
              style="transform: translateY({(-ds.start * 100) / (SETS * 10)}%)"
              use:attachStrip={c}
            >
              {STRIP}
            </span>
          </span>
        {/if}
      </span>
    {/each}
  </span>
</span>
