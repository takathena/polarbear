<script lang="ts">
  let { size = 26 }: { size?: number } = $props()
</script>

<svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true" class="shrink-0">
  <circle cx="11.5" cy="12" r="6" fill="currentColor" />
  <circle cx="36.5" cy="12" r="6" fill="currentColor" />
  <circle cx="24" cy="26" r="16.5" fill="currentColor" />
  <ellipse cx="24" cy="31" rx="7.5" ry="6" fill="var(--background)" />
  <circle cx="17.5" cy="21" r="2.1" fill="var(--background)" />
  <circle cx="30.5" cy="21" r="2.1" fill="var(--background)" />
  <ellipse cx="24" cy="31.5" rx="2.6" ry="2" fill="currentColor" />
</svg>
