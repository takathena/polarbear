<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export type IconMorphMode = 'blur' | 'rotate' | 'flip' | 'draw' | 'scale'

  export interface IconMorphProps {
    /** Shown while `active` is false. */
    from?: Snippet
    /** Shown while `active` is true. */
    to?: Snippet
    active?: boolean
    /** Any number of icons by name; `value` picks one. Order sets the direction of rotate and flip. */
    icons?: Record<string, Snippet>
    value?: string
    /** How the icons trade places. "scale" is the old name for "blur". */
    mode?: IconMorphMode
    /** Box size in px. */
    size?: number
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    style?: string | Record<string, string | number>
    [key: string]: unknown
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { EASE_OUT, EASE_THROW, reducedMotion } from '../lib/motion'

  /* ─────────────────────────────────────────────────────────
   * ICON MORPH: one icon becoming another
   *
   *   blur     the old icon shrinks into a 3px blur while the new
   *            one pops out of it with a slight overshoot
   *   rotate   a quarter turn that keeps its direction: forward
   *            turns clockwise, back turns the other way
   *   flip     a card turn: the old icon goes edge-on, the new one
   *            comes round from behind
   *   draw     the new icon's strokes draw themselves, one after
   *            another, as the old one blurs away
   *
   * Every change starts from wherever the last one is, so fast
   * toggling never jumps. Two icons (from/to + active) or any
   * number (icons + value). Reduced motion gets a short crossfade.
   * ───────────────────────────────────────────────────────── */

  type Pose = { opacity: string; transform: string; filter: string }

  const SHOWN: Pose = { opacity: '1', transform: 'none', filter: 'blur(0px)' }
  const STROKES = 'path, line, polyline, polygon, circle, rect, ellipse'

  function hidden(mode: IconMorphMode, dir: number, leaving: boolean): Pose {
    const side = leaving ? dir : -dir
    if (mode === 'rotate') return { opacity: '0', transform: `rotate(${90 * side}deg) scale(0.5)`, filter: 'blur(2px)' }
    if (mode === 'flip') return { opacity: '0', transform: `rotateY(${90 * side}deg)`, filter: 'blur(0px)' }
    if (mode === 'draw') return { opacity: '0', transform: 'scale(0.85)', filter: 'blur(3px)' }
    return { opacity: '0', transform: 'scale(0.6)', filter: 'blur(3px)' }
  }

  /**
   * Where a layer starts from. Mid-animation, that's wherever it is now (so a fast toggle turns
   * back instead of jumping); at rest, the pose it held before this render flipped its opacity.
   */
  function startPose(el: HTMLElement, rest: Pose): Pose {
    if (!el.getAnimations().some((a) => a.playState === 'running')) return rest
    const style = getComputedStyle(el)
    return { opacity: style.opacity, transform: style.transform, filter: style.filter === 'none' ? 'blur(0px)' : style.filter }
  }

  function animateLayer(el: HTMLElement, mode: IconMorphMode, dir: number, entering: boolean, reduced: boolean) {
    const from = startPose(el, entering ? hidden(mode, dir, false) : SHOWN)
    el.getAnimations().forEach((a) => a.cancel())
    el.querySelectorAll<SVGElement>(STROKES).forEach((s) => s.getAnimations().forEach((a) => a.cancel()))

    if (reduced) {
      el.animate([{ opacity: from.opacity }, { opacity: entering ? '1' : '0' }], { duration: 160, easing: 'ease-out' })
      return
    }

    if (!entering) {
      if (mode === 'flip') el.animate([from, hidden(mode, dir, true)], { duration: 170, easing: 'cubic-bezier(0.5,0,0.75,0)' })
      else el.animate([from, hidden(mode, dir, true)], { duration: 200, easing: EASE_OUT })
      return
    }

    if (mode === 'flip') {
      // Waits until the old face is edge-on, then comes round from behind.
      const wait = Number(from.opacity) < 0.02
      el.animate(wait ? [{ ...from, offset: 0 }, { ...from, offset: 0.34, easing: EASE_OUT }, { ...SHOWN, offset: 1 }] : [from, SHOWN], {
        duration: wait ? 500 : 340,
        easing: wait ? 'linear' : EASE_OUT,
      })
      return
    }
    el.animate([{ opacity: from.opacity, filter: from.filter }, { opacity: '1', filter: 'blur(0px)' }], { duration: mode === 'draw' ? 180 : 260, easing: EASE_OUT })
    el.animate([{ transform: from.transform }, { transform: 'none' }], { duration: mode === 'rotate' ? 480 : 440, easing: EASE_THROW })
    if (mode !== 'draw') return
    el.querySelectorAll<SVGGeometryElement>(STROKES).forEach((stroke, i) => {
      const length = typeof stroke.getTotalLength === 'function' ? stroke.getTotalLength() : 0
      if (!length) return
      stroke.animate([{ strokeDasharray: `${length}`, strokeDashoffset: `${length}` }, { strokeDasharray: `${length}`, strokeDashoffset: '0' }], {
        duration: 420,
        delay: 40 + Math.min(i, 5) * 60,
        easing: EASE_OUT,
        fill: 'backwards',
      })
    })
  }

  let { from, to, active = false, icons, value, mode = 'blur', size = 16, className = '', class: klass = '', style, ...rest }: IconMorphProps = $props()

  const reduced = $derived($reducedMotion)
  const layers = $derived<[string, Snippet | undefined][]>(icons ? Object.entries(icons) : [['from', from], ['to', to]])
  const key = $derived(icons ? (value ?? layers[0]?.[0]) : active ? 'to' : 'from')
  const refs = new Map<string, HTMLSpanElement>()
  let shownKey = key
  const kind = $derived<IconMorphMode>(mode === 'scale' ? 'blur' : mode)

  $effect(() => {
    const k = key
    const ls = layers
    const kd = kind
    const r = reduced
    untrack(() => {
      const prev = shownKey
      if (prev === k) return
      shownKey = k
      const order = ls.map(([race]) => race)
      const dir = order.indexOf(k) >= order.indexOf(prev) ? 1 : -1
      const leavingEl = refs.get(prev)
      const enteringEl = refs.get(k)
      if (leavingEl) animateLayer(leavingEl, kd, dir, false, r)
      if (enteringEl) animateLayer(enteringEl, kd, dir, true, r)
    })
  })

  function attachLayer(node: HTMLSpanElement, k: string) {
    refs.set(k, node)
    return {
      destroy() {
        refs.delete(k)
      },
    }
  }

  const styleStr = $derived.by(() => {
    const base = `width:${size}px;height:${size}px;${kind === 'flip' ? 'perspective:240px;' : ''}`
    if (!style) return base
    if (typeof style === 'string') return base + style
    return (
      base +
      Object.entries(style)
        .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${v}`)
        .join(';')
    )
  })
</script>

<span aria-hidden="true" class="relative inline-flex shrink-0 items-center justify-center {className} {klass}" style={styleStr} {...rest}>
  {#each layers as [k, node] (k)}
    <span
      class="absolute inset-0 flex items-center justify-center [backface-visibility:hidden] [&_svg]:size-full"
      style="opacity:{k === key ? 1 : 0};will-change:transform, opacity"
      use:attachLayer={k}
    >
      {#if node}{@render node()}{/if}
    </span>
  {/each}
</span>
