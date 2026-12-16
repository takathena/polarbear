<script lang="ts" module>
  export type Billing = "monthly" | "yearly";
  export type ActionStatus = "idle" | "pending" | "success" | "error";

  export interface PricingPlan {
    id: string;
    name: string;
    description?: string;
    /** Per month, in major units; per seat when perSeat. Yearly is the monthly rate when billed yearly. */
    price: { monthly: number; yearly: number };
    perSeat?: boolean;
    minSeats?: number;
    maxSeats?: number;
    features: string[];
    /** The plan on the lit surface. */
    featured?: boolean;
    /** A short tag beside the name, e.g. "Most popular". */
    badge?: string;
    /** Button label; defaults to "Get <name>", "Start free" or Upgrade / Downgrade. */
    cta?: string;
    /** A link instead of checkout, e.g. "Contact sales" for an enterprise plan. */
    href?: string;
  }

  export interface PricingCheckout {
    plan: PricingPlan;
    billing: Billing;
    seats: number;
    /** What's due now, in major units: a month, or a year when billed yearly. */
    total: number;
  }

  export interface PricingPlansProps {
    plans: PricingPlan[];
    billing?: Billing;
    defaultBilling?: Billing;
    onBillingChange?: (billing: Billing) => void;
    /** The plan the account is on, for a billing settings page. */
    currentPlanId?: string;
    /** Start checkout; resolve once you're redirecting (or done), throw an Error to show its message. */
    onCheckout?: (checkout: PricingCheckout) => Promise<unknown>;
    currency?: string;
    locale?: string;
    className?: string;
  }
</script>

<script lang="ts">
  import { Check, Minus, Plus, X } from "lucide-svelte";

  // shortcut: Faces morph / NumberRoll / TextMorph / StepperInput / StatusButton / PricingToggle
  // diganti elemen native (slip checkout menimpa isi kartu, angka plain Intl, tombol status biasa);
  // upgrade: port primitive Hairline tersebut bila animasi morph diperlukan.
  let {
    plans,
    billing: billingProp,
    defaultBilling = "monthly",
    onBillingChange,
    currentPlanId,
    onCheckout,
    currency = "USD",
    locale,
    className = "",
  }: PricingPlansProps = $props();

  const EASE = "cubic-bezier(0.16,1,0.3,1)";
  const FACES_MORPH = 460;
  const PRESS = "transition-[background-color,color,box-shadow,opacity,scale] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100";
  const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background";
  const mix = (color: string, amount: number) => `color-mix(in oklab, ${color} ${amount}%, transparent)`;

  const LIT_SURFACE = `background-color: var(--primary); background-image: radial-gradient(120% 90% at 0% 0%, ${mix("var(--primary-foreground)", 22)} 0%, transparent 55%), linear-gradient(170deg, transparent 45%, ${mix("black", 22)} 100%); box-shadow: inset 0 1px 0 ${mix("var(--primary-foreground)", 36)}, inset 0 0 0 1px ${mix("var(--primary-foreground)", 12)}`;
  const LEDGER = `background-image: repeating-linear-gradient(180deg, transparent 0 11px, ${mix("var(--primary-foreground)", 10)} 11px 12px); mask-image: radial-gradient(130% 80% at 100% 0%, black 0%, transparent 70%); -webkit-mask-image: radial-gradient(130% 80% at 100% 0%, black 0%, transparent 70%)`;
  const LIT_ACTION = `background-image: linear-gradient(180deg, ${mix("var(--primary-foreground)", 16)}, transparent 60%); box-shadow: inset 0 1px 0 ${mix("var(--primary-foreground)", 32)}, inset 0 0 0 1px ${mix("black", 10)}`;
  const COLS: Record<number, string> = { 1: "", 2: "@[640px]:grid-cols-2", 3: "@[640px]:grid-cols-3", 4: "@[760px]:grid-cols-2 @[1040px]:grid-cols-4" };

  const money = (n: number) => {
    const whole = new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: 0 });
    const cents = new Intl.NumberFormat(locale, { style: "currency", currency });
    return (n % 1 ? cents : whole).format(n);
  };

  let ownBilling = $state<Billing>(defaultBilling);
  const billing = $derived<Billing>(billingProp ?? ownBilling);
  let openId = $state<string | null>(null);
  let seats = $state<Record<string, number>>({});
  let status = $state<{ id: string; status: "idle" | "pending" | "success" | "error"; error?: string } | null>(null);
  let reduced = $state(false);
  let slipEl = $state<HTMLDivElement | null>(null);

  $effect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fn = () => (reduced = mq.matches);
    fn();
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  });

  $effect(() => { if (openId && slipEl) slipEl.focus({ preventScroll: true }); });

  function setBilling(next: Billing) {
    if (next === billing) return;
    if (billingProp === undefined) ownBilling = next;
    onBillingChange?.(next);
  }

  const save = $derived(Math.max(0, ...plans.filter((p) => p.price.monthly > 0).map((p) => Math.round((1 - p.price.yearly / p.price.monthly) * 100))));
  const options = $derived([
    { value: "monthly" as Billing, label: "Monthly", badge: undefined as string | undefined },
    { value: "yearly" as Billing, label: "Yearly", badge: save > 0 ? `Save ${save}%` : undefined },
  ]);
  const current = $derived(plans.find((p) => p.id === currentPlanId));
  const busy = $derived(status?.status === "pending" || status?.status === "success");

  const seatsOf = (p: PricingPlan) => (p.perSeat ? Math.max(p.minSeats ?? 1, seats[p.id] ?? p.minSeats ?? 1) : 1);
  const totalOf = (p: PricingPlan) => p.price[billing] * seatsOf(p) * (billing === "yearly" ? 12 : 1);

  function close() {
    if (busy || !openId) return;
    const id = openId;
    openId = null;
    status = null;
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-cta="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }), reduced ? 0 : FACES_MORPH);
  }

  async function checkout(p: PricingPlan) {
    if (busy) return;
    status = { id: p.id, status: "pending" };
    try {
      await onCheckout?.({ plan: p, billing, seats: seatsOf(p), total: totalOf(p) } satisfies PricingCheckout);
      status = { id: p.id, status: "success" };
    } catch (e) {
      status = { id: p.id, status: "error", error: e instanceof Error && e.message ? e.message : "Couldn’t start checkout. Try again." };
    }
  }

  function ctaLabel(p: PricingPlan) {
    if (p.id === currentPlanId) return "Current plan";
    if (current) return p.price.monthly >= current.price.monthly ? `Upgrade to ${p.name}` : `Switch to ${p.name}`;
    return p.cta ?? (p.price.monthly === 0 ? "Start free" : `Get ${p.name}`);
  }

  const statusText = (st: string, labels: Record<string, string>) => labels[st] ?? labels.idle;
</script>

<div
  class="w-full {className}"
  onkeydown={(e) => { if (e.key === "Escape" && openId) { e.preventDefault(); close(); } }}
>
  <div aria-hidden="true" data-natural-width class="grid h-0" style="grid-template-columns: minmax(0, 960px)"></div>
  <div class="@container w-full">
    <div class="flex justify-center">
      <div role="group" aria-label="Billing period" class="relative isolate inline-flex max-w-full shrink-0 select-none flex-row items-center rounded-full p-0.5 bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)]">
        {#each options as o (o.value)}
          <button
            type="button"
            aria-pressed={billing === o.value}
            onclick={() => setBilling(o.value)}
            class={`relative z-10 inline-flex items-center justify-center whitespace-nowrap font-medium cursor-pointer rounded-full h-8 px-3.5 text-[13px] gap-1.5 transition-colors duration-200 ${PRESS} ${FOCUS} ${billing === o.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-accent/60"}`}
          >
            {o.label}
            {#if o.badge}<span class="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">{o.badge}</span>{/if}
          </button>
        {/each}
      </div>
    </div>

    <ul class={`mt-6 grid grid-cols-1 items-stretch gap-3 ${COLS[Math.min(plans.length, 4)] ?? ""}`}>
      {#each plans as p (p.id)}
        {@const lit = Boolean(p.featured)}
        {@const isOpen = openId === p.id}
        {@const isCurrent = p.id === currentPlanId}
        {@const amount = p.price[billing]}
        {@const free = p.price.monthly === 0}
        {@const st = status?.id === p.id ? status : null}
        {@const n = seatsOf(p)}
        {@const total = totalOf(p)}
        {@const note = free ? "Free forever" : billing === "yearly" ? `${money(amount * 12)}${p.perSeat ? " per seat" : ""} billed yearly` : p.perSeat ? "Per seat, billed monthly" : "Billed monthly"}
        {@const muted = lit ? "text-primary-foreground/70" : "text-muted-foreground"}
        {@const dimmed = openId !== null && !isOpen}

        <li
          class={`relative flex flex-col overflow-clip rounded-[28px] ${isOpen ? "self-start" : ""} ${lit ? "text-primary-foreground" : "border border-border bg-card text-card-foreground"}`}
          style={`${lit ? LIT_SURFACE + ";" : ""} opacity: ${dimmed ? 0.5 : 1}; transform: ${dimmed && !reduced ? "scale(0.985)" : "none"}; transition: ${reduced ? "opacity 160ms" : `opacity 320ms ${EASE}, transform ${FACES_MORPH}ms ${EASE}`}`}
        >
          {#if lit}<span aria-hidden="true" class="pointer-events-none absolute inset-0" style={LEDGER}></span>{/if}

          {#if isOpen}
            <div class="p-2.5">
              <div bind:this={slipEl} tabindex="-1" role="group" aria-label={`Checkout for ${p.name}`} class="rounded-[20px] border border-border bg-card p-4 text-card-foreground outline-none">
                <div class="flex items-center justify-between gap-3">
                  <p class="text-[15px] font-medium tracking-[-0.01em]">{p.name} · {billing === "yearly" ? "Yearly" : "Monthly"}</p>
                  <button type="button" aria-label="Back to plans" onclick={close} class={`-mr-1.5 flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground ${PRESS} ${FOCUS}`}>
                    <X aria-hidden="true" class="size-4" />
                  </button>
                </div>

                {#if p.perSeat}
                  <div class="mt-4 flex items-center justify-between gap-3">
                    <span class="text-[13.5px] text-muted-foreground">Seats</span>
                    <div class="inline-flex items-center gap-1">
                      <button type="button" aria-label="Fewer seats" disabled={busy || n <= (p.minSeats ?? 1)} onclick={() => { if (!busy) seats = { ...seats, [p.id]: Math.max(p.minSeats ?? 1, n - 1) }; }} class={`flex size-7 cursor-pointer items-center justify-center rounded-full border border-border text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-40 ${PRESS} ${FOCUS}`}><Minus class="size-3.5" /></button>
                      <input
                        type="number"
                        aria-label="Seats"
                        class="h-7 w-12 rounded-full border border-border bg-transparent text-center text-[13px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        value={n}
                        min={p.minSeats ?? 1}
                        max={p.maxSeats ?? 500}
                        disabled={busy}
                        onchange={(e) => { if (!busy) seats = { ...seats, [p.id]: Math.min(p.maxSeats ?? 500, Math.max(p.minSeats ?? 1, Number(e.currentTarget.value) || (p.minSeats ?? 1))) }; }}
                      />
                      <button type="button" aria-label="More seats" disabled={busy || n >= (p.maxSeats ?? 500)} onclick={() => { if (!busy) seats = { ...seats, [p.id]: Math.min(p.maxSeats ?? 500, n + 1) }; }} class={`flex size-7 cursor-pointer items-center justify-center rounded-full border border-border text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-40 ${PRESS} ${FOCUS}`}><Plus class="size-3.5" /></button>
                    </div>
                  </div>
                {/if}

                <dl class="mt-4 space-y-2 border-t border-border pt-4 text-[13.5px]">
                  <div class="flex justify-between gap-3">
                    <dt class="text-muted-foreground">
                      {money(amount)}{p.perSeat ? " × " : ""}{p.perSeat ? n : ""}{p.perSeat ? (n === 1 ? " seat" : " seats") : ""}{billing === "yearly" ? " × 12 months" : " a month"}
                    </dt>
                    <dd class="tabular-nums">{money(total)}</dd>
                  </div>
                  {#if billing === "monthly" && p.price.yearly < p.price.monthly}
                    <div class="flex justify-between gap-3 text-[12.5px]">
                      <dt class="text-muted-foreground">Yearly saves {money((p.price.monthly - p.price.yearly) * 12 * n)}</dt>
                      <dd>
                        <button type="button" disabled={busy} onclick={() => setBilling("yearly")} class={`cursor-pointer rounded-full text-primary underline-offset-4 hover:underline disabled:cursor-default ${FOCUS}`}>Switch</button>
                      </dd>
                    </div>
                  {:else if billing === "yearly"}
                    <div class="flex justify-between gap-3 text-[12.5px]">
                      <dt class="text-muted-foreground">You save</dt>
                      <dd class="tabular-nums text-emerald-600 dark:text-emerald-400">{money((p.price.monthly - p.price.yearly) * 12 * n)}</dd>
                    </div>
                  {/if}
                </dl>

                <div class="mt-4 flex items-end justify-between gap-3 border-t border-border pt-4">
                  <span class="text-[13.5px] text-muted-foreground">Due today</span>
                  <span class="text-[32px] font-medium leading-none tracking-[-0.04em] tabular-nums">{money(total)}</span>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  aria-busy={st?.status === "pending" || undefined}
                  onclick={() => void checkout(p)}
                  class={`mt-4 flex h-12 w-full cursor-pointer items-center justify-center rounded-full text-[15px] font-medium disabled:cursor-default disabled:opacity-60 bg-primary text-primary-foreground hover:bg-primary/90 ${PRESS} ${FOCUS}`}
                  style={st?.status === "error" ? undefined : LIT_ACTION}
                >
                  {#if st?.status === "pending"}<span class="mr-2 inline-flex size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"></span>{/if}
                  {statusText(st?.status ?? "idle", { idle: "Continue to checkout", pending: "Opening checkout", success: "Redirecting", error: "Try again" })}
                </button>
                <p role={st?.status === "error" ? "alert" : undefined} class={`mt-2 min-h-[18px] text-center text-[12.5px] ${st?.status === "error" ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>
                  {st?.status === "error" ? st.error : "Cancel any time."}
                </p>
              </div>
            </div>
          {:else}
            <div class="flex h-full flex-col p-6">
              <div class="flex items-center gap-2">
                <h3 class="text-[16px] font-medium tracking-[-0.01em]">{p.name}</h3>
                {#if p.badge || isCurrent}
                  <span class={`rounded-full px-2 py-0.5 text-[11.5px] font-medium ${lit ? "bg-primary-foreground/15 text-primary-foreground" : "bg-primary/10 text-primary"}`}>
                    {isCurrent ? "Your plan" : p.badge}
                  </span>
                {/if}
              </div>
              {#if p.description}<p class={`mt-1.5 text-[13.5px] leading-relaxed ${muted}`}>{p.description}</p>{/if}

              <div class="mt-6 flex items-baseline gap-1.5">
                <span class="text-[clamp(40px,7cqw,52px)] font-medium leading-none tracking-[-0.045em] tabular-nums">{free ? "Free" : money(amount)}</span>
                {#if !free}<span class={`text-[13.5px] ${muted}`}>{p.perSeat ? "/seat/mo" : "/mo"}</span>{/if}
              </div>
              <div class={`relative mt-2 h-5 overflow-hidden text-[12.5px] ${muted}`}>
                {#key note}<span class="absolute inset-0 truncate">{note}</span>{/key}
              </div>

              <div class="mt-6">
                {#if p.href && !isCurrent}
                  <a href={p.href} data-cta={p.id} class={`flex h-12 w-full items-center justify-center rounded-full text-[15px] font-medium ${PRESS} ${FOCUS} ${lit ? "bg-primary-foreground text-primary" : "text-foreground shadow-[inset_0_0_0_1px_var(--border)] hover:bg-accent"}`}>
                    {p.cta ?? "Contact sales"}
                  </a>
                {:else if free && !isCurrent}
                  <button
                    type="button"
                    disabled={busy}
                    aria-busy={st?.status === "pending" || undefined}
                    onclick={() => void checkout(p)}
                    class={`flex h-12 w-full cursor-pointer items-center justify-center rounded-full text-[15px] font-medium disabled:cursor-default disabled:opacity-60 bg-transparent text-foreground shadow-[inset_0_0_0_1px_var(--border)] hover:bg-accent ${PRESS} ${FOCUS}`}
                  >
                    {#if st?.status === "pending"}<span class="mr-2 inline-flex size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"></span>{/if}
                    {statusText(st?.status ?? "idle", { idle: ctaLabel(p), pending: "Setting up", success: "You’re in", error: "Try again" })}
                  </button>
                {:else}
                  <button
                    type="button"
                    data-cta={p.id}
                    disabled={isCurrent}
                    aria-expanded={isOpen}
                    onclick={() => { status = null; openId = p.id; }}
                    class={`flex h-12 w-full cursor-pointer items-center justify-center rounded-full text-[15px] font-medium disabled:cursor-default ${PRESS} ${FOCUS} ${isCurrent ? (lit ? "bg-primary-foreground/15 text-primary-foreground/80" : "bg-muted text-muted-foreground") : lit ? "bg-primary-foreground text-primary hover:bg-primary-foreground/90" : "bg-primary text-primary-foreground hover:bg-primary/90"}`}
                    style={!lit && !isCurrent ? LIT_ACTION : undefined}
                  >
                    {ctaLabel(p)}
                  </button>
                {/if}
              </div>
              {#if st?.status === "error" && free}<p role="alert" class="mt-2 text-center text-[12.5px] text-red-600 dark:text-red-400">{st.error}</p>{/if}

              <ul class={`mt-6 space-y-2.5 border-t pt-5 text-[13.5px] ${lit ? "border-primary-foreground/15" : "border-border"}`}>
                {#each p.features as f (f)}
                  <li class="flex gap-2.5">
                    <span class={`mt-px flex size-[18px] shrink-0 items-center justify-center rounded-full ${lit ? "bg-primary-foreground/15" : "bg-primary/10 text-primary"}`}>
                      <Check aria-hidden="true" class="size-3" strokeWidth={2.5} />
                    </span>
                    <span class={lit ? "text-primary-foreground/90" : "text-foreground"}>{f}</span>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </div>
</div>
