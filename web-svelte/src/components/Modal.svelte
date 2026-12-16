<script lang="ts" module>
  import type { Snippet } from 'svelte'

  /** Class for the full-window <dialog> the panel sits in. */
  export const MODAL_ROOT =
    // overflow: clip, never hidden: hidden can still be scrolled, and focusing something inside
    // the off-screen panel scrolled the dialog mid-slide (the sheet's jerk on opening).
    'fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-clip bg-transparent p-0 text-foreground outline-none backdrop:bg-transparent'

  /** The dim behind the surface: the page fades back under a veil of the background colour, no blur. */
  export const SCRIM = 'absolute inset-0 bg-[color-mix(in_oklab,var(--background)_62%,transparent)]'

  export interface ModalProps {
    open: boolean
    onClose: () => void
    /** Exit animation length in ms before the dialog unmounts. */
    exit?: number
    /** Accessible name of the dialog. */
    ariaLabel?: string
    /** Extra classes for the panel surface. */
    className?: string
    /** Svelte-idiom alias for className. */
    class?: string
    children?: Snippet
    [key: string]: unknown
  }
</script>

<script lang="ts">
  /* ─────────────────────────────────────────────────────────
   * MODAL: the native <dialog> (port of the useModal helper in modal.ts)
   *
   *   open     showModal() (focus trap, inert page, top layer) and
   *            the next frame turns `shown` on for the entry motion
   *   close    Escape and the scrim ask to close; the surface plays
   *            its exit, then dialog.close() and focus goes back to
   *            whatever opened it
   *   scroll   wheel and touch scrolling outside a scrollable part
   *            of the panel are stopped at the dialog, so the page
   *            behind never moves (the page's own styles are never
   *            touched: no layout shift, no restyle of <html>)
   * ───────────────────────────────────────────────────────── */

  let { open, onClose, exit = 220, ariaLabel, className = '', class: klass = '', children, ...rest }: ModalProps = $props()

  let dialogEl: HTMLDialogElement | undefined
  let mounted = $state(open)
  let shown = $state(false)
  let opener: HTMLElement | null = null

  // Open instantly when requested (React sets state during render), exit after the animation.
  $effect.pre(() => {
    if (open && !mounted) mounted = true
  })

  $effect(() => {
    const isOpen = open
    const isMounted = mounted
    const exitMs = exit
    if (!dialogEl) return
    const el = dialogEl
    if (isOpen && isMounted) {
      opener = document.activeElement as HTMLElement | null
      if (!el.open) el.showModal()
      // Start on the panel, not its first control: no keyboard popping up on phones, no
      // slider bubble or tooltip showing uninvited.
      el.querySelector<HTMLElement>('[data-modal-panel]')?.focus({ preventScroll: true })
      let inner = 0
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => {
          shown = true
        })
      })
      return () => {
        cancelAnimationFrame(outer)
        cancelAnimationFrame(inner)
      }
    }
    if (isOpen || !isMounted) return
    const timer = window.setTimeout(() => {
      if (el.open) el.close()
      mounted = false
      shown = false
      opener?.focus?.({ preventScroll: true })
    }, exitMs)
    return () => window.clearTimeout(timer)
  })

  $effect(() => {
    const isMounted = mounted
    void dialogEl
    if (!dialogEl || !isMounted) return
    const el = dialogEl
    const onCancel = (e: Event) => {
      e.preventDefault()
      onClose()
    }
    // Stop scrolling from leaking to the page unless it happens inside something that scrolls.
    const guard = (e: Event) => {
      let node = e.target as HTMLElement | null
      while (node && node !== el) {
        const style = getComputedStyle(node)
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return
        node = node.parentElement
      }
      e.preventDefault()
    }
    el.addEventListener('cancel', onCancel)
    el.addEventListener('wheel', guard, { passive: false })
    el.addEventListener('touchmove', guard, { passive: false })
    return () => {
      el.removeEventListener('cancel', onCancel)
      el.removeEventListener('wheel', guard)
      el.removeEventListener('touchmove', guard)
    }
  })
</script>

{#if mounted || open}
  <dialog bind:this={dialogEl} class={MODAL_ROOT} aria-label={ariaLabel} {...rest}>
    <div
      class={SCRIM}
      aria-hidden="true"
      style="opacity:{shown ? 1 : 0};transition:opacity {exit}ms cubic-bezier(0.16,1,0.3,1)"
      onclick={() => onClose()}
    ></div>
    <div
      data-modal-panel
      tabindex="-1"
      class="relative mx-auto mt-[8dvh] w-[min(92vw,32rem)] rounded-[12px] border border-border bg-card p-5 text-card-foreground shadow-xl outline-none {className} {klass}"
      style="opacity:{shown ? 1 : 0};transform:{shown ? 'none' : 'translateY(8px) scale(0.98)'};transition:opacity {exit}ms cubic-bezier(0.16,1,0.3,1), transform {exit}ms cubic-bezier(0.16,1,0.3,1)"
    >
      {#if children}{@render children()}{/if}
    </div>
  </dialog>
{/if}
