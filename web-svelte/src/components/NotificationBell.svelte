<script lang="ts">
  // Hairline notification-bell ported with CSS keyframes instead of springs:
  // count increase / ringKey change restarts the swing via a keyed remount.
  const BELL =
    'M12 2.2a1.35 1.35 0 0 0-1.33 1.59C7.87 4.42 6 6.87 6 9.9v2.72c0 1.1-.46 2.16-1.27 2.91l-.52.48c-.84.78-.29 2.19.86 2.19h13.86c1.15 0 1.7-1.41.86-2.19l-.52-.48A3.97 3.97 0 0 1 18 12.62V9.9c0-3.03-1.87-5.48-4.67-6.11A1.35 1.35 0 0 0 12 2.2Z'

  type Props = {
    count?: number
    max?: number
    variant?: 'count' | 'dot'
    size?: number
    label?: string
    ringKey?: string | number
    className?: string
    style?: string
    onclick?: (e: MouseEvent) => void
    onpointerenter?: (e: PointerEvent) => void
    [key: string]: any
  }

  let {
    count = 0,
    max = 99,
    variant = 'count',
    size = 44,
    label = 'Notifications',
    ringKey = undefined,
    className = '',
    style = undefined,
    onclick = undefined,
    onpointerenter = undefined,
    ...rest
  }: Props = $props()

  const normalize = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0)
  const total = $derived(normalize(count))
  const dot = $derived(variant === 'dot')
  const name = $derived(total > 0 ? `${label}, ${total} unread` : label)
  const badgeSize = $derived(size * (dot ? 0.24 : 0.42))

  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // Badge keeps its last number while it shrinks away (React `shown` state).
  let shown = $state(normalize(count))
  $effect(() => {
    if (total > 0) shown = total
  })
  const over = $derived(shown > max)

  let swingId = $state(0)
  const hit = () => {
    if (!reduced) swingId++
  }

  let prevTotal = normalize(count)
  $effect(() => {
    const delta = total - prevTotal
    prevTotal = total
    if (delta > 0) hit()
  })

  let prevRing = ringKey
  $effect(() => {
    if (ringKey === prevRing) return
    prevRing = ringKey
    hit()
  })

  const handlePointerEnter = (e: PointerEvent) => {
    onpointerenter?.(e)
    if (e.pointerType === 'mouse' && !reduced) hit()
  }

  const shineId = 'pb-nb-' + Math.random().toString(36).slice(2, 9)
</script>

<span class="relative inline-flex">
  <button
    type="button"
    aria-label={name}
    {...rest}
    {onclick}
    onpointerenter={handlePointerEnter}
    class="relative grid cursor-pointer place-items-center rounded-full bg-[linear-gradient(to_bottom,var(--background),color-mix(in_oklab,var(--foreground)_4%,var(--background)))] text-foreground shadow-[0_1px_1.5px_rgb(0_0_0/0.07),0_3px_8px_-2px_rgb(0_0_0/0.1),inset_0_0.5px_0_rgb(255_255_255/0.8)] dark:shadow-[0_1px_2px_rgb(0_0_0/0.5),0_4px_10px_-2px_rgb(0_0_0/0.35),inset_0_0.5px_0_rgb(255_255_255/0.1)] transition-[background-color,color,box-shadow,opacity,scale] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background {className}"
    style={`width:${size}px;height:${size}px;${style ?? ''}`}
  >
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      class="overflow-visible [contain:layout]"
      style={`width:${size * 0.58}px;height:${size * 0.58}px`}
    >
      <defs>
        <linearGradient id={shineId} x1="0" x2="1" y1="0" y2="0.18">
          <stop offset="0.08" stop-color="var(--background)" stop-opacity="0.06" />
          <stop offset="0.3" stop-color="var(--background)" stop-opacity="0.5" />
          <stop offset="0.5" stop-color="var(--background)" stop-opacity="0.12" />
          <stop offset="1" stop-color="var(--background)" stop-opacity="0" />
        </linearGradient>
      </defs>
      {#key swingId}
        <g class={swingId > 0 ? 'nb-swing' : ''}>
          <g class={swingId > 0 ? 'nb-clapper' : ''}>
            <path d="M12 16.5v3.1" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
            <circle cx="12" cy="20.6" r="1.95" fill="var(--primary)" />
          </g>
          <path fill="currentColor" d={BELL} />
          <path fill={`url(#${shineId})`} d={BELL} />
          <path
            d="M5.2 16.3c1.6.5 3.9.8 6.8.8s5.2-.3 6.8-.8"
            fill="none"
            stroke="var(--background)"
            stroke-opacity="0.34"
            stroke-width="0.7"
            stroke-linecap="round"
          />
        </g>
      {/key}
    </svg>
  </button>

  <span
    aria-hidden="true"
    class="pointer-events-none absolute grid origin-center place-items-center rounded-full bg-primary font-semibold leading-none text-primary-foreground will-change-transform transition-transform duration-200 {total >
    0
      ? 'scale-100'
      : 'scale-0'}"
    style={`right:${dot ? size * 0.15 : size * 0.02}px;top:${dot ? size * 0.13 : size * -0.04}px;height:${badgeSize}px;min-width:${badgeSize}px;padding:${dot ? 0 : `0 ${size * 0.08}px`};font-size:${size * 0.235}px;box-shadow:0 0 0 2px var(--background)`}
  >
    {#if !dot}{Math.min(shown, max)}{over ? '+' : ''}{/if}
  </span>

  <span role="status" class="sr-only">
    {total > 0 ? `${total} unread` : ''}
  </span>
</span>

<style>
  .nb-swing {
    animation: nb-swing 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
    transform-box: view-box;
    transform-origin: 12px 3.4px;
  }
  .nb-clapper {
    animation: nb-clapper 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
    transform-box: view-box;
    transform-origin: 12px 17px;
  }
  @keyframes nb-swing {
    0% { transform: rotate(0deg); }
    15% { transform: rotate(22deg); }
    35% { transform: rotate(-16deg); }
    55% { transform: rotate(10deg); }
    75% { transform: rotate(-5deg); }
    100% { transform: rotate(0deg); }
  }
  @keyframes nb-clapper {
    0% { transform: rotate(0deg); }
    20% { transform: rotate(-14deg); }
    40% { transform: rotate(11deg); }
    60% { transform: rotate(-7deg); }
    80% { transform: rotate(3deg); }
    100% { transform: rotate(0deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .nb-swing,
    .nb-clapper {
      animation: none;
    }
  }
</style>
