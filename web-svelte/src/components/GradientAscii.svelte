<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export type GradientASCIIShape = 'horizon' | 'pinch' | 'rise' | 'eclipse'
  export type GradientAsciiShape = GradientASCIIShape

  export interface GradientASCIIProps {
    colors?: string[]
    shape?: GradientASCIIShape
    characters?: string
    cellSize?: number
    density?: number
    glyphOpacity?: number
    glow?: number
    flicker?: number
    softness?: number
    scale?: number
    flow?: number
    speed?: number
    gradientOpacity?: number
    seed?: number
    mouseInteraction?: boolean
    scrambleRadius?: number
    intro?: boolean
    className?: string
    style?: string | Record<string, string | number>
    children?: Snippet
    [key: string]: unknown
  }
  export type GradientAsciiProps = GradientASCIIProps
</script>

<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { prefersReducedMotion } from '../lib/motion'

  // Gradient ASCII (light 2D adaptation of the React Bits GradientASCII spec):
  // soft gradient glows drawn in ASCII characters that scramble under the cursor.

  const DEFAULT_COLORS = ['#1e3fd8', '#f6f8ff', '#a5d8ff', '#38bdf8']
  const DEFAULT_CHARACTERS = ' =+xX0S8#@'
  type Rgb = [number, number, number]

  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
  const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
  const hash2 = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s) }
  const noise2 = (x: number, y: number) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy)
    return hash2(ix, iy) * (1 - ux) * (1 - uy) + hash2(ix + 1, iy) * ux * (1 - uy) + hash2(ix, iy + 1) * (1 - ux) * uy + hash2(ix + 1, iy + 1) * ux * uy
  }

  let probeCtx: CanvasRenderingContext2D | null = null
  function resolveRgb(input: string): Rgb {
    let v = input.trim()
    if (v.startsWith('var(')) {
      const name = v.slice(4, -1).split(',')[0].trim()
      v = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || v
    }
    probeCtx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    if (!probeCtx) return [1, 1, 1]
    probeCtx.clearRect(0, 0, 1, 1)
    probeCtx.fillStyle = '#ffffff'
    probeCtx.fillStyle = v
    probeCtx.fillRect(0, 0, 1, 1)
    const d = probeCtx.getImageData(0, 0, 1, 1).data
    return [d[0] / 255, d[1] / 255, d[2] / 255]
  }

  const UNITLESS = new Set(['opacity', 'zIndex', 'fontWeight', 'lineHeight', 'flex', 'flexGrow', 'flexShrink', 'order'])
  function styleToString(s?: string | Record<string, string | number>): string {
    if (!s) return ''
    if (typeof s === 'string') return s
    return Object.entries(s)
      .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}:${typeof v === 'number' && !UNITLESS.has(k) ? v + 'px' : v}`)
      .join(';')
  }

  let {
    colors = DEFAULT_COLORS,
    shape = 'horizon',
    characters = DEFAULT_CHARACTERS,
    cellSize = 18,
    density = 0.8,
    glyphOpacity = 0.85,
    glow = 0.2,
    flicker = 0.2,
    softness = 0.5,
    scale = 1,
    flow = 0.5,
    speed = 1,
    gradientOpacity = 0.9,
    seed = 1.7,
    mouseInteraction = true,
    scrambleRadius = 0.1,
    intro = true,
    className = '',
    style,
    children,
    ...rest
  }: GradientASCIIProps = $props()

  const rootStyle = $derived(`width:100%;height:100%;${styleToString(style)}`)

  let wrap: HTMLDivElement | undefined
  let canvas: HTMLCanvasElement | undefined
  let mouse: { x: number; y: number } | null = null
  const settings = { colors, shape, characters, cellSize, density, glyphOpacity, glow, flicker, softness, scale, flow, speed, gradientOpacity, seed, mouseInteraction, scrambleRadius, intro }
  $effect.pre(() => {
    settings.colors = colors
    settings.shape = shape
    settings.characters = characters
    settings.cellSize = cellSize
    settings.density = density
    settings.glyphOpacity = glyphOpacity
    settings.glow = glow
    settings.flicker = flicker
    settings.softness = softness
    settings.scale = scale
    settings.flow = flow
    settings.speed = speed
    settings.gradientOpacity = gradientOpacity
    settings.seed = seed
    settings.mouseInteraction = mouseInteraction
    settings.scrambleRadius = scrambleRadius
    settings.intro = intro
  })

  function onMove(e: MouseEvent) {
    const el = wrap
    if (!el) return
    const r = el.getBoundingClientRect()
    mouse = { x: (e.clientX - r.left) / Math.max(1, r.width), y: (e.clientY - r.top) / Math.max(1, r.height) }
  }

  let cleanup: (() => void) | undefined

  onMount(() => {
    const cv = canvas
    const wr = wrap
    if (!cv || !wr) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const reduced = prefersReducedMotion()
    let raf = 0
    let lastDraw = 0
    let visible = true
    const start = performance.now()
    let stopsCache: { key: string; stops: Rgb[] } | null = null
    const stopsFor = (cols: string[]) => {
      const key = cols.join(',')
      if (!stopsCache || stopsCache.key !== key) stopsCache = { key, stops: cols.map(resolveRgb) }
      return stopsCache.stops
    }

    const field = (px: number, py: number, aspect: number, time: number, s: typeof settings) => {
      const span = 0.5 * Math.max(aspect, 1)
      if (s.shape === 'pinch') {
        const x = px / Math.max(0.01, span)
        const sway = 0.02 * Math.sin(x * 1.7 + time * 0.55)
        const breathe = 1 + 0.06 * Math.sin(time * 0.8)
        const width = (0.13 + 0.22 * x * x) * breathe * (0.85 + 0.35 * s.softness)
        const y = Math.abs(py - sway) / Math.max(0.001, width)
        const t = Math.exp(-Math.pow(y, 2.2)) * (0.42 + 0.58 * Math.exp(-x * x * 1.8))
        return { ch: [t, t, 0], order: clamp(Math.abs(py - sway) * 2.4 + Math.abs(x) * 0.3, 0, 1) }
      }
      if (s.shape === 'rise') {
        const wide = Math.max(aspect, 0.9)
        const cx = 0.05 * Math.sin(time * 0.45) * wide, cy = -0.7
        const rx = 0.82 * wide, ry = 0.64 * (1 + 0.04 * Math.sin(time * 0.8))
        const d = Math.hypot((px - cx) / rx, (py - cy) / ry)
        const soft = 0.6 + 0.55 * s.softness
        const t = clamp(Math.pow(clamp(1 - d, 0, 1), soft) * 1.35, 0, 1)
        return { ch: [t, t, 0], order: clamp((d - 0.2) * 1.3, 0, 1) }
      }
      if (s.shape === 'eclipse') {
        const fit = Math.min(1, aspect * 1.25)
        const r = 0.23 * fit * (1 + 0.015 * Math.sin(time * 0.9))
        const ang = Math.atan2(py, px)
        const rays = noise2(Math.cos(ang) * 2.2 + time * 0.08, Math.sin(ang) * 2.2) * 0.8 + 0.6
        const d = Math.hypot(px, py) - r
        const reach = (0.07 + 0.08 * s.softness) * rays * fit
        const t = smoothstep(-0.006, 0.006 + 0.02 * s.softness, d) * Math.exp(-Math.max(d, 0) / Math.max(0.001, reach))
        return { ch: [t, t, 0], order: clamp(d * 2, 0, 1) }
      }
      // horizon (default)
      const x = px / Math.max(0.01, span)
      const arch = -0.17 - 0.2 * x * x + 0.02 * Math.sin(time * 0.6)
      const soft = 0.05 + 0.17 * s.softness
      const edge = py - arch
      const rim = 0.38 * smoothstep(-soft, 0.42, edge)
      const sunX = 0.08 * Math.sin(time * 0.31) * span
      const spread = Math.hypot((px - sunX) / (0.95 * span), (py - 0.58) / 0.75)
      const sky = 0.55 + 0.45 * smoothstep(0.2, 0.95, spread)
      return { ch: [rim, sky, smoothstep(0.18, 0.62, edge)], order: clamp(edge * 1.3, 0, 1) }
    }

    const draw = (now: number) => {
      raf = 0
      if (!visible || document.hidden) return
      if (now - lastDraw < 50) { raf = requestAnimationFrame(draw); return }
      lastDraw = now
      const s = settings
      const w = wr.clientWidth, h = wr.clientHeight
      if (!w || !h) return
      const scalePx = 1
      const cw = Math.max(1, Math.round(w * scalePx)), ch = Math.max(1, Math.round(h * scalePx))
      if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch }
      ctx.setTransform(scalePx, 0, 0, scalePx, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const stops = stopsFor(s.colors)
      const rampAt = (t: number): Rgb => {
        const x = smoothstep(0.3, 1, t) * (stops.length - 1)
        const i = Math.min(stops.length - 2, Math.floor(x))
        const f = x - i
        const a = stops[i], b = stops[i + 1]
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
      }
      const time = ((now - start) / 1000) * s.speed
      const introT = s.intro && !reduced ? clamp((now - start) / 2400, 0, 1) : 1
      const aspect = w / Math.max(1, h)
      const cell = Math.max(6, s.cellSize)
      ctx.font = `700 ${cell * 0.92}px ui-monospace, SFMono-Regular, Menlo, monospace`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const mousePt = s.mouseInteraction && mouse ? { x: (mouse.x - 0.5) * aspect, y: mouse.y - 0.5 } : null
      const frameTick = Math.floor(now / 50)
      for (let gy = cell / 2; gy < h; gy += cell) {
        for (let gx = cell / 2; gx < w; gx += cell) {
          const px = ((gx / w) - 0.5) * aspect
          const py = (gy / h) - 0.5
          const qx = px / s.scale, qy = py / s.scale
          const wx = noise2(qx * 1.6 + s.seed, qy * 1.6 + time * 0.3) - 0.5
          const wy = noise2(qx * 1.6 + s.seed * 1.7 + 4.3, qy * 1.6 - time * 0.24) - 0.5
          const warpAmt = s.flow * (s.shape === 'eclipse' ? 0.04 : 0.18)
          const { ch, order } = field(qx + wx * warpAmt, qy + wy * warpAmt, aspect, time, s)
          let reveal = 1
          if (s.intro && !reduced) { const rv = clamp((introT * 1.45 - order) / 0.45, 0, 1); reveal = rv * rv * (3 - 2 * rv) }
          const t0 = clamp(ch[0] * (0.7 + 0.3 * reveal), 0, 1)
          const t1 = clamp(ch[1] * (0.7 + 0.3 * reveal), 0, 1)
          const c0 = rampAt(t0), c1 = rampAt(t1)
          const mixv = ch[2]
          const col: Rgb = [c0[0] + (c1[0] - c0[0]) * mixv, c0[1] + (c1[1] - c0[1]) * mixv, c0[2] + (c1[2] - c0[2]) * mixv]
          const luma = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2]
          const value = clamp(Math.pow(Math.max(0, luma), 0.75), 0, 1)
          const cellX = Math.floor(gx / cell), cellY = Math.floor(gy / cell)
          const pick = hash2(cellX * 3.7 + s.seed * 7.31, cellY * 2.9)
          const present = pick < s.density * (0.45 + 0.605 * value)
          if (!present || value < 0.03) continue
          const level = hash2(cellX * 1.73 + 4.1 + s.seed, cellY * 0.91)
          const tick = Math.floor(time * 9 + level * 9)
          const wobble = (hash2(cellX * 2.31 + tick * 17.7, cellY * 1.37) - 0.5) * s.flicker * 0.4 + (level - 0.5) * 0.1
          const tone = clamp(Math.pow(value, 0.75) + wobble, 0, 1)
          let index = Math.round(tone * (s.characters.length - 1))
          if (mousePt) {
            const dx = px - mousePt.x, dy = py - mousePt.y
            const scr = Math.exp(-(dx * dx + dy * dy) / Math.max(0.0001, s.scrambleRadius * s.scrambleRadius))
            if (scr > 0.02 && hash2(cellX * 3.7 + frameTick * 5.3, cellY * 2.2) < scr * 1.25) {
              index = 1 + Math.floor(hash2(cellX + frameTick * 1.37, cellY * 0.71) * (s.characters.length - 1))
            }
          }
          const glyph = s.characters[Math.min(s.characters.length - 1, Math.max(0, index))]
          if (!glyph || glyph === ' ') continue
          const alpha = s.glyphOpacity * smoothstep(0.03, 0.1, value) * (1 - 0.55 * 0.5) * reveal * (0.725 + 0.65 * level * 0.55)
          if (alpha <= 0.01) continue
          const cr = Math.round(clamp(col[0], 0, 1) * 255), cg = Math.round(clamp(col[1], 0, 1) * 255), cb = Math.round(clamp(col[2], 0, 1) * 255)
          if (s.glow > 0 && tone > 0.55) {
            ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(alpha * s.glow * 0.9).toFixed(3)})`
            ctx.font = `700 ${cell * 1.35}px ui-monospace, SFMono-Regular, Menlo, monospace`
            ctx.fillText(glyph, gx, gy)
            ctx.font = `700 ${cell * 0.92}px ui-monospace, SFMono-Regular, Menlo, monospace`
          }
          ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`
          ctx.fillText(glyph, gx, gy)
        }
      }
      if (!reduced) raf = requestAnimationFrame(draw)
    }
    const kick = () => { if (!raf) raf = requestAnimationFrame(draw) }
    const ro = new ResizeObserver(() => kick())
    ro.observe(wr)
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick() })
    io.observe(wr)
    const onVis = () => { if (!document.hidden) kick() }
    document.addEventListener('visibilitychange', onVis)
    const mo = new MutationObserver(() => { stopsCache = null; kick() })
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    kick()
    cleanup = () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); mo.disconnect(); document.removeEventListener('visibilitychange', onVis) }
  })

  onDestroy(() => cleanup?.())
</script>

<div bind:this={wrap} class={`relative h-full w-full overflow-hidden ${className}`} style={rootStyle} onmousemove={onMove} onmouseleave={() => { mouse = null }} {...rest}>
  <canvas bind:this={canvas} aria-hidden="true" class="absolute inset-0 block h-full w-full"></canvas>
  {#if children}<div class="relative h-full">{@render children()}</div>{/if}
</div>
