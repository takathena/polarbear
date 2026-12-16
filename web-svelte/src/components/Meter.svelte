<script lang="ts">
  // Port of React viz.tsx Meter. With `tip`, the bar is GoalTape (assumed port by
  // effects agent at ./GoalTape.svelte, props mirror React GoalTapeProps:
  // value, goals, format, messages) — same call shape as React viz.tsx.
  import GoalTape from "./GoalTape.svelte";

  type Props = {
    pct: number;
    color?: string;
    height?: number;
    tip?: string;
    goalLabel?: string;
    goalMessages?: { add?: string; more?: string; unlocked?: string } | null;
  };
  let { pct, color = "var(--energy)", height = 6, tip = undefined, goalLabel = undefined, goalMessages = undefined }: Props = $props();

  let pos: { x: number; y: number } | null = $state(null);
  const clamped = $derived(Math.max(0, Math.min(100, pct)));
  const flipX = $derived(pos ? pos.x < 290 : false);
  const flipY = $derived(pos ? pos.y < 80 : false);
</script>

{#if tip}
  <div
    class="relative"
    onmousemove={(e) => (pos = { x: e.clientX, y: e.clientY })}
    onmouseleave={() => (pos = null)}
  >
    <GoalTape value={clamped} goals={[{ at: 100, label: goalLabel ?? "100%" }]} format={{ maximumFractionDigits: 0 }} messages={goalMessages} />
    {#if pos}
      <div
        class="pointer-events-none fixed z-50"
        style={`left:${pos.x}px;top:${pos.y}px;transform:translate(${flipX ? "10px" : "calc(-100% - 10px)"}, ${flipY ? "14px" : "calc(-100% - 10px)"})`}
      >
        <div class="animate-tip-pop whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1 text-[11px] font-medium text-popover-foreground shadow-lg">
          {tip}
        </div>
      </div>
    {/if}
  </div>
{:else}
  <div class="w-full rounded-full bg-muted/70 overflow-hidden" style={`height:${height}px`}>
    <div
      class="h-full rounded-full transition-[width] duration-700 ease-out"
      style={`width:${clamped}%;background:linear-gradient(90deg, color-mix(in oklab, ${color} 60%, transparent), ${color})`}
    ></div>
  </div>
{/if}
