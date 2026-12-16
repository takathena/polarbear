<script lang="ts">
  import { toasts, toast } from '../lib/toast'
  import { CheckCircle2, XCircle, Info, X } from 'lucide-svelte'
</script>

<div class="pointer-events-none fixed bottom-4 right-4 z-[120] flex w-[min(92vw,360px)] flex-col gap-2">
  {#each $toasts as t (t.id)}
    <div
      class="pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-lg backdrop-blur animate-in fade-in slide-in-from-bottom-2 duration-200
        {t.kind === 'error'
        ? 'border-destructive/40 bg-card text-destructive'
        : 'border-border bg-card text-foreground'}"
      role="status"
    >
      {#if t.kind === 'success'}
        <CheckCircle2 class="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
      {:else if t.kind === 'error'}
        <XCircle class="mt-0.5 h-4 w-4 shrink-0" />
      {:else}
        <Info class="mt-0.5 h-4 w-4 shrink-0 text-sky-500" />
      {/if}
      <p class="flex-1 text-sm leading-snug">{t.msg}</p>
      <button type="button" aria-label="Tutup" class="shrink-0 opacity-60 hover:opacity-100" onclick={() => toast.dismiss(t.id)}>
        <X class="h-3.5 w-3.5" />
      </button>
    </div>
  {/each}
</div>
