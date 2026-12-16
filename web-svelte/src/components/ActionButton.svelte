<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export type ActionStatus = 'idle' | 'pending' | 'success' | 'error'

  export interface ActionButtonProps {
    /** Async or sync action to execute on click. Automatically handles idle -> pending -> success/error. */
    action?: () => Promise<unknown> | void
    /** Explicit click handler if action is not used. */
    onClick?: (e: MouseEvent) => void
    /** Controlled status state. If passed, overrides internal action state. */
    status?: ActionStatus
    /** Custom labels for each status. */
    labels?: Partial<Record<ActionStatus, string>>
    /** Default label in idle state if children is not provided. */
    label?: string
    /** Leading icon shown in idle state. */
    icon?: Snippet
    /** Visual variant. Defaults to primary. */
    variant?: 'primary' | 'secondary' | 'destructive' | 'outline' | 'ghost'
    /** Button sizing. Defaults to md (36px). */
    size?: 'sm' | 'md' | 'lg'
    /** Duration in ms to show success or error state before auto-reverting to idle. Defaults to 2000ms. */
    resetAfter?: number
    /** Callback fired when auto-reset triggers. */
    onReset?: () => void
    /** Called with whatever `action` threw. */
    onError?: (error: unknown) => void
    /** String children become the idle label (React parity); a text snippet is read from the DOM. */
    children?: string | Snippet
    disabled?: boolean
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    style?: string | Record<string, string | number>
    [key: string]: unknown
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'
  import { EASE_OUT, INTERACTION_FOCUS, INTERACTION_PRESS, interactionIcon, reducedMotion } from '../lib/motion'
  import TextMorph from './TextMorph.svelte'

  const DEFAULT_LABELS: Record<ActionStatus, string> = {
    idle: 'Save changes',
    pending: 'Saving',
    success: 'Saved',
    error: 'Try again',
  }

  const variantStyles = {
    primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
    secondary: 'bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)] hover:bg-accent',
    outline: 'bg-transparent text-foreground shadow-[inset_0_0_0_1px_var(--border)] hover:bg-accent',
    destructive:
      'bg-red-500/10 text-red-600 dark:text-red-400 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-red-500)_30%,transparent)] hover:bg-red-500/15',
    ghost: 'bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
  }

  const sizeStyles = {
    sm: { height: 'h-7 text-[12px] px-3', iconSize: 13, spinnerSize: 'size-3' },
    md: { height: 'h-9 text-[13px] px-4', iconSize: 14, spinnerSize: 'size-3.5' },
    lg: { height: 'h-10 text-[14px] px-5', iconSize: 16, spinnerSize: 'size-4' },
  }

  let {
    action,
    onClick,
    status: controlledStatus,
    labels,
    label: defaultLabel,
    icon,
    variant = 'primary',
    size = 'md',
    resetAfter = 2000,
    onReset,
    onError,
    children,
    disabled = false,
    className = '',
    class: klass = '',
    style,
    ...rest
  }: ActionButtonProps = $props()

  const reduced = $derived($reducedMotion)
  let internalStatus = $state<ActionStatus>('idle')
  let btnEl: HTMLButtonElement | undefined
  let resetTimer: ReturnType<typeof setTimeout> | undefined

  const status = $derived<ActionStatus>(controlledStatus ?? internalStatus)
  const busy = $derived(status === 'pending')
  const s = $derived(sizeStyles[size])

  // Snippet children (nested text in markup) have no string value: read their text from a hidden node,
  // the same way TextMorph does. Non-text snippet children are ignored, as in React.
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

  // Resolve current label text
  const initialText = $derived(typeof children === 'string' ? children : snippetText || defaultLabel)
  const statusLabels = $derived({
    ...DEFAULT_LABELS,
    idle: initialText || DEFAULT_LABELS.idle,
    ...labels,
  })
  const currentLabel = $derived(statusLabels[status])

  // Auto reset timer on success or error
  $effect(() => {
    const st = status
    const ms = resetAfter
    const controlled = controlledStatus
    const reset = onReset
    if (st !== 'success' && st !== 'error') return
    if (ms <= 0) return
    clearTimeout(resetTimer)
    resetTimer = setTimeout(() => {
      if (controlled === undefined) internalStatus = 'idle'
      reset?.()
    }, ms)
    return () => clearTimeout(resetTimer)
  })

  // Shake animation on error
  $effect(() => {
    const st = status
    const r = reduced
    untrack(() => {
      if (st !== 'error' || r || !btnEl) return
      btnEl.animate(
        [{ transform: 'none' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(-2px)' }, { transform: 'translateX(2px)' }, { transform: 'none' }],
        { duration: 380, easing: 'ease-out' },
      )
    })
  })

  // Click / execution handler
  const handleClick = async (e: MouseEvent) => {
    if (busy || disabled) {
      e.preventDefault()
      return
    }
    if (onClick) {
      onClick(e)
    }
    if (action) {
      e.preventDefault()
      internalStatus = 'pending'
      try {
        await action()
        internalStatus = 'success'
      } catch (err) {
        internalStatus = 'error'
        onError?.(err)
      }
    }
  }

  // Tone resolution for error/success overrides
  const toneClass = $derived(
    status === 'error'
      ? 'bg-red-500/10 text-red-600 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-red-500)_30%,transparent)] dark:text-red-400'
      : status === 'success' && variant === 'destructive'
        ? 'bg-emerald-500/10 text-emerald-600 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-emerald-500)_30%,transparent)] dark:text-emerald-400'
        : variantStyles[variant],
  )

  // Current status icon
  const showLeading = $derived(status !== 'idle' || Boolean(icon))

  function iconStyle(on: boolean): string {
    const st = interactionIcon(on, reduced)
    return `opacity:${st.opacity};transform:${st.transform};filter:${st.filter};transition:${st.transition}`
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

<button
  bind:this={btnEl}
  type="button"
  disabled={disabled}
  aria-disabled={busy || undefined}
  aria-busy={busy || undefined}
  onclick={handleClick}
  style={styleStr}
  class="relative inline-flex select-none items-center justify-center whitespace-nowrap rounded-full font-medium cursor-pointer disabled:cursor-default aria-disabled:cursor-default disabled:opacity-45 {s.height} {toneClass} {INTERACTION_PRESS} {INTERACTION_FOCUS} {className} {klass}"
  {...rest}
>
  <!-- The icon slot opens and closes; icons trade places through a blur. -->
  <span
    aria-hidden="true"
    class="relative flex shrink-0 items-center justify-center"
    style="width:{showLeading ? s.iconSize : 0}px;height:{s.iconSize}px;margin-right:{showLeading ? (size === 'sm' ? 6 : 8) : 0}px;transition:{reduced ? 'none' : `width 380ms ${EASE_OUT}, margin-right 380ms ${EASE_OUT}`}"
  >
    <span class="absolute inset-0 flex items-center justify-center" style={iconStyle(status === 'idle')}>
      {#if icon}{@render icon()}{/if}
    </span>
    <span class="absolute inset-0 flex items-center justify-center" style={iconStyle(status === 'pending')}>
      <!-- Spins only while pending, so a hidden spinner never keeps the page busy. -->
      <span class="inline-flex rounded-full border-[1.5px] border-current border-t-transparent {s.spinnerSize} {busy ? 'animate-spin' : ''}"></span>
    </span>
    <span class="absolute inset-0 flex items-center justify-center" style={iconStyle(status === 'success')}>
      <svg width={s.iconSize} height={s.iconSize} viewBox="0 0 16 16" fill="none" class="shrink-0">
        <path
          d="M3.5 8.5 6.5 11.5 12.5 4.5"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          pathLength={1}
          stroke-dasharray={1}
          style="stroke-dashoffset:{status === 'success' ? 0 : 1};transition:{status === 'success' && !reduced ? `stroke-dashoffset 420ms ${EASE_OUT} 120ms` : 'none'}"
        />
      </svg>
    </span>
    <span class="absolute inset-0 flex items-center justify-center" style={iconStyle(status === 'error')}>
      <svg width={s.iconSize} height={s.iconSize} viewBox="0 0 16 16" fill="none" class="shrink-0">
        <circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5" />
        <path d="M8 4.75v3.75" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
        <circle cx="8" cy="11" r="1" fill="currentColor" />
      </svg>
    </span>
  </span>
  <TextMorph children={currentLabel} />
</button>
<!-- Outside the button, so the announcement isn't read as part of its name. -->
<span role="status" class="sr-only">{status === 'idle' ? '' : currentLabel}</span>
{#if typeof children !== 'string' && children}
  <span bind:this={probeEl} class="sr-only" aria-hidden="true">{@render children()}</span>
{/if}
