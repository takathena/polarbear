<script lang="ts" module>
  import type { Snippet } from 'svelte'

  export const FACES_MORPH = 460

  export interface FacesProps {
    active: number
    reduced: boolean
    /** False until the first paint, so the faces don't animate into place on mount. */
    ready: boolean
    className?: string
    /**
     * React passes an array of nodes. Svelte equivalent: pass an array of
     * snippets (`children={[a, b]}` / `faces={[a, b]}`), or a single snippet
     * for one face. `faces` is accepted as an alias for the array form.
     */
    children?: Snippet | Snippet[]
    faces?: Snippet[]
    [key: string]: unknown
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte'

  // FACES: the states of one surface, in the same place. The active face is in
  // flow; the others are laid over it, faded and nudged aside, and the height
  // eases between the faces' measured heights.

  const EASE = 'cubic-bezier(0.16,1,0.3,1)'

  let { active, reduced, ready, className = '', children, faces, ...rest }: FacesProps = $props()

  const faceSnippets = $derived<Snippet[]>(
    faces ? faces : Array.isArray(children) ? children : children ? [children] : [],
  )

  let root = $state<HTMLDivElement | undefined>(undefined)
  let heights = $state<number[] | null>(null)

  $effect(() => {
    const count = faceSnippets.length
    if (!root || !count) return
    const els = Array.from(root.querySelectorAll<HTMLElement>('[data-face]')).slice(0, count)
    const measure = () => {
      const next = els.map((el) => el.offsetHeight ?? 0)
      untrack(() => {
        heights = heights && heights.length === next.length && heights.every((h, i) => h === next[i]) ? heights : next
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    els.forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  })

  function faceStyle(i: number): string {
    const on = i === active
    const transition = !ready
      ? 'none'
      : reduced
        ? 'opacity 160ms ease-out'
        : on
          ? `opacity 320ms ${EASE} 90ms, transform ${FACES_MORPH}ms ${EASE}, filter 320ms ${EASE} 90ms`
          : `opacity 140ms ease-out, transform ${FACES_MORPH}ms ${EASE}, filter 200ms ease-out`
    return [
      `opacity:${on ? 1 : 0}`,
      `transform:${on || reduced ? 'none' : `translateX(${i < active ? -18 : 18}px)`}`,
      `filter:${on || reduced ? 'none' : 'blur(4px)'}`,
      `transition:${transition}`,
    ].join(';')
  }

  const containerStyle = $derived(
    `${heights?.[active] != null ? `height:${heights[active]}px;` : ''}transition:${ready && !reduced ? `height ${FACES_MORPH}ms ${EASE}` : 'none'}`,
  )
</script>

<div bind:this={root} class={`relative overflow-clip ${className}`} style={containerStyle} {...rest}>
  {#each faceSnippets as snippet, i (i)}
    <div
      data-face
      inert={active !== i || undefined}
      aria-hidden={active !== i || undefined}
      class={active === i ? 'relative' : 'pointer-events-none absolute inset-x-0 top-0'}
      style={faceStyle(i)}
    >
      {@render snippet()}
    </div>
  {/each}
</div>
