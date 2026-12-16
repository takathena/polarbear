<script lang="ts">
  import { lang, setLang } from '../lib/store'
  import type { Lang } from '../lib/pb'

  const next: Lang = $derived($lang === 'id' ? 'en' : 'id')
</script>

<button
  type="button"
  onclick={() => setLang(next)}
  aria-label={$lang === 'id' ? 'Switch to English' : 'Ganti ke Bahasa Indonesia'}
  title={$lang === 'id' ? 'English' : 'Bahasa Indonesia'}
  class="inline-flex h-8 w-10 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--solar)]"
>
  {#if $lang === 'id'}
    <svg viewBox="0 0 20 14" class="h-[13px] w-[18px] rounded-[3px] ring-1 ring-black/15" aria-hidden="true">
      <rect width="20" height="7" fill="#E70011" />
      <rect y="7" width="20" height="7" fill="#FFFFFF" />
    </svg>
  {:else}
    <svg viewBox="0 0 20 14" class="h-[13px] w-[18px] rounded-[3px] ring-1 ring-black/15" aria-hidden="true">
      <rect width="20" height="14" fill="#012169" />
      <path d="M0 0 L20 14 M20 0 L0 14" stroke="#FFFFFF" stroke-width="2.4" />
      <path d="M0 0 L20 14 M20 0 L0 14" stroke="#C8102E" stroke-width="1.1" />
      <path d="M10 0 V14 M0 7 H20" stroke="#FFFFFF" stroke-width="4" />
      <path d="M10 0 V14 M0 7 H20" stroke="#C8102E" stroke-width="2.4" />
    </svg>
  {/if}
</button>
