<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export interface TextMorphProps {
    /** String (React parity: `children`) or a text snippet; snippet text is read from the DOM. */
    children: string | Snippet
    /** Morph time in ms. */
    duration?: number
    /** Where new letters come from: below ("up") or above ("down"). */
    direction?: 'up' | 'down'
    /** Ease the box's width too; turn off for text that wraps. */
    animateWidth?: boolean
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
   * TEXT MORPH: text that changes the way it should
   *
   *   shared   letters both texts share stay alive and slide to
   *            their new place ("Save" → "Saving" keeps "Sav")
   *   new      letters that weren't there rise in out of a blur,
   *            one after another
   *   gone     letters that leave lift away and blur out where
   *            they stood
   *   width    the box eases to its new width, so a button or
   *            pill holding it resizes with it
   *
   * Texts with little in common crossfade as a whole instead of
   * flinging single letters across. The real text is always
   * there for screen readers.
   * ───────────────────────────────────────────────────────── */

  type Glyph = { key: number; char: string }
  type Leaving = Glyph & { x: number; y: number }

  const EASE = 'cubic-bezier(0.16,1,0.3,1)'

  /** Keep the letters two texts share (longest common subsequence); everything else is new. */
  function morph(previous: Glyph[], text: string, nextKey: () => number): Glyph[] {
    const a = previous.map((g) => g.char)
    const b = Array.from(text)
    const fresh = () => b.map((char) => ({ key: nextKey(), char }))
    if (!a.length || !b.length) return fresh()

    const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])

    // Too little in common reads as two different words: crossfade them instead.
    if (dp[0][0] < Math.min(a.length, b.length) * 0.5) return fresh()

    const out: Glyph[] = []
    let i = 0
    let j = 0
    while (j < b.length) {
      if (i < a.length && a[i] === b[j]) {
        out.push(previous[i++])
        j++
      } else if (i < a.length && dp[i + 1][j] >= dp[i][j + 1]) i++
      else out.push({ key: nextKey(), char: b[j++] })
    }
    return out
  }

  let {
    children,
    duration = 460,
    direction = 'up',
    animateWidth = true,
    className = '',
    class: klass = '',
    style,
    ...rest
  }: TextMorphProps = $props()

  const reduced = $derived($reducedMotion)
  const rise = $derived(direction === 'up' ? 0.35 : -0.35)

  // Snippet children have no string value: render them in a hidden node and read the text back.
  let snippetText = $state('')
  let probeEl: HTMLSpanElement | undefined
  $effect(() => {
    if (typeof children === 'string' || !probeEl) return
    const sync = () => {
      const t = probeEl?.textContent ?? ''
      if (t !== snippetText) snippetText = t
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(probeEl, { childList: true, characterData: true, subtree: true })
    return () => observer.disconnect()
  })

  const text = $derived(typeof children === 'string' ? children : snippetText)

  let counter = (typeof children === 'string' ? children : '').length
  const nextKey = () => ++counter
  let glyphs = $state<Glyph[]>(
    Array.from(typeof children === 'string' ? children : '').map((char, i) => ({ key: i + 1, char })),
  )
  let leaving = $state<Leaving[]>([])
  let rootEl: HTMLSpanElement | undefined
  const els = new Map<number, HTMLSpanElement>()
  const leavingEls = new Map<number, HTMLSpanElement>()
  let before: { at: Map<number, { x: number; y: number }>; width: number } | null = null
  const animatedLeaving = new Set<number>()

  // 1. The text changed: note where every letter stands, then work out which letters stay.
  $effect.pre(() => {
    const t = text
    const r = reduced
    untrack(() => {
      if (t === glyphs.map((g) => g.char).join('')) return
      if (!rootEl || r) {
        leaving = []
        glyphs = Array.from(t).map((char) => ({ key: nextKey(), char }))
        return
      }
      const box = rootEl.getBoundingClientRect()
      const at = new Map<number, { x: number; y: number }>()
      els.forEach((el, key) => {
        const rect = el.getBoundingClientRect()
        at.set(key, { x: rect.left - box.left, y: rect.top - box.top })
      })
      before = { at, width: box.width }
      const prev = glyphs
      const next = morph(prev, t, nextKey)
      const kept = new Set(next.map((g) => g.key))
      leaving = [...leaving, ...prev.filter((g) => !kept.has(g.key)).map((g) => ({ ...g, ...(at.get(g.key) ?? { x: 0, y: 0 }) }))]
      glyphs = next
    })
  })

  // 2. The new letters are in place: glide the ones that stayed, raise the new ones, ease the width.
  $effect(() => {
    void glyphs
    void duration
    void rise
    void animateWidth
    untrack(() => {
      const prev = before
      if (!prev || !rootEl) return
      before = null
      const box = rootEl.getBoundingClientRect()
      let order = 0
      for (const g of glyphs) {
        const el = els.get(g.key)
        if (!el) continue
        const from = prev.at.get(g.key)
        if (from) {
          const rect = el.getBoundingClientRect()
          const dx = from.x - (rect.left - box.left)
          const dy = from.y - (rect.top - box.top)
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)
            el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration, easing: EASE })
        } else {
          el.animate(
            [
              { opacity: 0, filter: 'blur(4px)', transform: `translateY(${rise}em)` },
              { opacity: 1, filter: 'blur(0px)', transform: 'none' },
            ],
            { duration, easing: EASE, delay: Math.min(order++ * 16, 160), fill: 'backwards' },
          )
        }
      }
      if (animateWidth && Math.abs(prev.width - box.width) > 0.5) {
        // Hold the words on one line while the box is narrower than them, or "No credits left" would wrap mid-morph.
        rootEl.style.whiteSpace = 'nowrap'
        const resize = rootEl.animate([{ width: `${prev.width}px` }, { width: `${box.width}px` }], { duration, easing: EASE })
        resize.onfinish = resize.oncancel = () => {
          if (rootEl) rootEl.style.whiteSpace = ''
        }
      }
    })
  })

  // Leaving glyphs lift away and blur out where they stood (React's LeavingGlyph).
  $effect(() => {
    void leaving
    untrack(() => {
      for (const g of leaving) {
        if (animatedLeaving.has(g.key)) continue
        const el = leavingEls.get(g.key)
        if (!el) continue
        animatedLeaving.add(g.key)
        const animation = el.animate(
          [
            { opacity: 1, filter: 'blur(0px)', transform: 'none' },
            { opacity: 0, filter: 'blur(4px)', transform: `translateY(${-rise}em)` },
          ],
          { duration: duration * 0.6, easing: EASE, fill: 'forwards' },
        )
        animation.onfinish = () => {
          leaving = leaving.filter((l) => l.key !== g.key)
          animatedLeaving.delete(g.key)
        }
      }
    })
  })

  function register(node: HTMLSpanElement, key: number) {
    els.set(key, node)
    return {
      destroy() {
        els.delete(key)
      },
    }
  }
  function registerLeaving(node: HTMLSpanElement, key: number) {
    leavingEls.set(key, node)
    return {
      destroy() {
        leavingEls.delete(key)
      },
    }
  }

  // Words stay unbroken; lines may only wrap at spaces.
  const words = $derived.by(() => {
    const out: Glyph[][] = []
    for (const g of glyphs) {
      if (g.char === ' ' || !out.length || out[out.length - 1][0]?.char === ' ') out.push([g])
      else out[out.length - 1].push(g)
    }
    return out
  })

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

<span bind:this={rootEl} class="relative inline-block {className} {klass}" style={styleStr} {...rest}>
  <span class="sr-only">{text}</span>
  {#if typeof children !== 'string'}
    <span bind:this={probeEl} class="sr-only" aria-hidden="true">{@render children()}</span>
  {/if}
  {#each words as word, w (w)}
    <span aria-hidden="true" class="inline-block whitespace-pre">
      {#each word as g (g.key)}
        <span class="inline-block" use:register={g.key}>{g.char}</span>
      {/each}
    </span>
  {/each}
  {#each leaving as g (`out-${g.key}`)}
    <span
      aria-hidden="true"
      class="pointer-events-none absolute whitespace-pre"
      style="left:{g.x}px;top:{g.y}px"
      use:registerLeaving={g.key}
    >
      {g.char}
    </span>
  {/each}
</span>
