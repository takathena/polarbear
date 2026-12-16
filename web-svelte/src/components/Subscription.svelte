<script lang="ts">
  import { ArrowUpRight, Check, Info } from "lucide-svelte";
  import { onMount } from "svelte";
  import { t, type DictKey } from "../lib/i18n";
  import {
    daysUntil, fmtDate, fmtInt, fmtRp, getAchievements, pbGet, pbPost,
    type Lang, type PaymentRow, type PlanRow,
  } from "../lib/pb";
  import { bumpRefresh, devices, lang as langStore, selectedDeviceId, session } from "../lib/store";
  import { toast } from "../lib/toast";
  import { cn } from "../lib/utils";
  import SubscriptionExpiredBanner from "./SubscriptionExpiredBanner.svelte";
  import GradientASCII from "./GradientAscii.svelte";

  // shortcut: Plotly CDN sunburst / TokenBucket animasi / ActivityHeatmap pill
  // diganti SVG manual yang sama datanya, progress bar, dan grid CSS polos.
  // Upgrade: pakai PlotlyChart.svelte bila butuh sunburst Plotly penuh.

  let { lang: langProp, hideExpiredBanner = false }: { lang?: Lang; highlightMonth?: string | null; hideExpiredBanner?: boolean } = $props();
  const lang = $derived(langProp ?? $langStore);

  const device = $derived($devices.find((d) => d.id === $selectedDeviceId));
  const sub = $derived(device?.subscription);
  const isAdmin = $derived($session?.role === "admin");

  // Tier rank menurut durasi paket (hari) — warna solid + medali, sama seperti kartu di dashboard.
  const RANK_TIERS = [
    { maxDays: 31, id: "Biru", en: "Blue", bg: "#075985", border: "#38bdf8", accent: "#7dd3fc", medal: "/rank/medal4.png" },
    { maxDays: 183, id: "Ungu", en: "Purple", bg: "#4c1d95", border: "#a78bfa", accent: "#ddd6fe", medal: "/rank/medal6.png" },
    { maxDays: 366, id: "Emas", en: "Gold", bg: "#854d0e", border: "#facc15", accent: "#fde68a", medal: "/rank/medal5.png" },
    { maxDays: 1096, id: "Merah", en: "Red", bg: "#991b1b", border: "#f87171", accent: "#fecaca", medal: "/rank/medal3.png" },
    { maxDays: Infinity, id: "Hitam", en: "Black", bg: "#0b0b0d", border: "#e5e7eb", accent: "#f9fafb", medal: "/rank/medal2.png" },
  ];
  const tierOfPlan = (days: number) => RANK_TIERS.find((x) => days <= x.maxDays) ?? RANK_TIERS[0];

  // Salinan lokal BADGE_LEVELS dari features.tsx (hanya rewards/colors yang dipakai di sini).
  const BADGE_LEVELS: Record<string, { rewards: number[]; colors: string[] }> = {
    streak: { rewards: [3, 5, 7, 14, 30, 60], colors: ["#f59e0b", "#f97316", "#ef4444", "#8b5cf6", "#3b82f6", "#06b6d4"] },
    first_target: { rewards: [3], colors: ["#84cc16"] },
    dawn_champion: { rewards: [7], colors: ["#eab308"] },
    dusk_champion: { rewards: [7], colors: ["#fb7185"] },
    hemat_kwh: { rewards: [3, 7, 30], colors: ["#22c55e", "#10b981", "#14b8a6"] },
    hemat_rp: { rewards: [7, 14, 30, 60, 90], colors: ["#059669", "#0d9488", "#6366f1", "#a855f7", "#ca8a04"] },
    pv_total: { rewards: [7, 30], colors: ["#38bdf8", "#0284c7"] },
    pv_day15: { rewards: [7], colors: ["#d97706"] },
    batt_total: { rewards: [14, 30], colors: ["#84cc16", "#65a30d"] },
    offgrid: { rewards: [3, 7, 30], colors: ["#94a3b8", "#64748b", "#38bdf8"] },
    goal_month: { rewards: [14], colors: ["#db2777"] },
    month50: { rewards: [30], colors: ["#c026d3"] },
  };

  // Sunburst rincian masa aktif: ring dalam = kategori (paket/bonus/admin), ring luar = bonus per lencana.
  type SunSlice = { d: string; color: string; title: string; label?: { x: number; y: number; text: string } };
  const SUN_C = 160, SUN_R0 = 54, SUN_R1 = 106, SUN_R2 = 156;
  function sunPolar(r: number, a: number): [number, number] { return [SUN_C + Math.cos(a) * r, SUN_C + Math.sin(a) * r]; }
  function sunAnnulus(rO: number, rI: number, a0: number, a1: number): string[] {
    const span = a1 - a0;
    if (span >= Math.PI * 2 - 1e-6) { const m = a0 + Math.PI; return [...sunAnnulus(rO, rI, a0, m), ...sunAnnulus(rO, rI, m, a1)]; }
    const [x0, y0] = sunPolar(rO, a0), [x1, y1] = sunPolar(rO, a1), [x2, y2] = sunPolar(rI, a1), [x3, y3] = sunPolar(rI, a0);
    const large = span > Math.PI ? 1 : 0;
    return [`M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rO} ${rO} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rI} ${rI} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`];
  }
  function sunLabel(rMid: number, a0: number, a1: number, text: string) {
    if ((a1 - a0) * rMid < text.length * 5.2 + 10) return undefined;
    const [x, y] = sunPolar(rMid, (a0 + a1) / 2);
    return { x, y, text };
  }

  type ActivityDay = { day: string; requests?: number };
  type BadgeBonus = { code: string; label: string; level: number; totalRewardDays: number; unlockedAt: string };

  let plans = $state<PlanRow[]>([]);
  let adminWa = $state("");
  let plusAnnual = $state(false);
  let activity = $state<ActivityDay[] | null>(null);
  let badgeBonus = $state<BadgeBonus[]>([]);
  let showRenewInfo = $state(false);
  let payments = $state<PaymentRow[]>([]);
  let paymentsLoaded = $state(false);

  onMount(() => {
    pbGet<{ plans: PlanRow[]; adminWhatsapp: string }>("/api/plans")
      .then((r) => {
        plans = (r.plans ?? []).filter((p) => p.active && !p.isTrial);
        adminWa = r.adminWhatsapp ?? "";
      })
      .catch(() => {});
  });

  // Heatmap request per hari: tarik laporan 13 bulan terakhir untuk perangkat aktif.
  $effect(() => {
    const dev = device;
    if (!dev) { activity = null; return; }
    let alive = true;
    activity = null;
    const now = new Date();
    const months: string[] = [];
    for (let i = 0; i < 13; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    Promise.allSettled(months.map((m) => pbGet<{ daily: ActivityDay[] }>(`/api/reports?deviceId=${dev.id}&month=${m}`)))
      .then((results) => {
        if (!alive) return;
        const merged = new Map<string, ActivityDay>();
        for (const r of results) if (r.status === "fulfilled") for (const d of r.value.daily ?? []) merged.set(d.day, d);
        activity = [...merged.values()];
      });
    return () => { alive = false; };
  });

  // Bonus masa aktif dari lencana (kumulatif semua level yang pernah diraih).
  $effect(() => {
    const dev = device;
    if (!dev) { badgeBonus = []; return; }
    let alive = true;
    getAchievements<{ badges?: Array<{ code: string; label: string; level?: number; rewardDays?: number; unlockedAt: string }> }>(dev.id)
      .then((j) => {
        if (!alive) return;
        badgeBonus = (j.badges ?? []).map((b) => {
          const lv = b.level ?? 1;
          const fam = BADGE_LEVELS[b.code];
          const totalRewardDays = fam ? fam.rewards.slice(0, lv).reduce((s, r) => s + r, 0) : (b.rewardDays ?? 0);
          return { code: b.code, label: b.label, level: lv, totalRewardDays, unlockedAt: b.unlockedAt };
        }).filter((b) => b.totalRewardDays > 0);
      })
      .catch(() => { if (alive) badgeBonus = []; });
    return () => { alive = false; };
  });

  // Riwayat pembayaran perangkat ini (admin saja; endpoint /api/admin/payments).
  $effect(() => {
    const dev = device;
    if (!isAdmin || !dev) { payments = []; paymentsLoaded = false; return; }
    let alive = true;
    pbGet<{ payments: PaymentRow[] }>("/api/admin/payments")
      .then((r) => { if (alive) { payments = (r.payments ?? []).filter((p) => p.deviceId === dev.id); paymentsLoaded = true; } })
      .catch(() => { if (alive) { payments = []; paymentsLoaded = true; } });
    return () => { alive = false; };
  });

  async function subAction(action: string, okMsg: string) {
    if (!device) return;
    try {
      await pbPost("/api/admin", { action, deviceId: device.id });
      toast.success(okMsg);
      bumpRefresh();
    } catch { toast.error("Failed"); }
  }

  const daysLeft = $derived(sub ? daysUntil(sub.expiresAt) : 0);
  const totalDays = $derived(sub ? Math.max(1, Math.round((new Date(sub.expiresAt).getTime() - new Date(sub.startsAt).getTime()) / 86400000)) : 1);
  const elapsed = $derived(Math.max(0, totalDays - daysLeft));
  const expired = $derived(!sub || sub.status !== "active" || daysLeft <= 0);
  const warn = $derived(daysLeft > 0 && daysLeft <= 7);
  const isTrial = $derived(sub?.plan === "trial");
  const usedPct = $derived(Math.max(0, Math.min(100, (elapsed / totalDays) * 100)));

  const planLabel = $derived(!sub ? "" : isTrial
    ? (lang === "id" ? "Trial 14 hari" : "14-day trial")
    : sub.plan === "custom" ? "Business Plan"
    : (t(lang, (`plan${sub.plan.toUpperCase()}` as DictKey)) || sub.plan));

  const breakdown = $derived.by(() => {
    const badgeDaysAll = badgeBonus.reduce((s, b) => s + b.totalRewardDays, 0);
    let badgeDays = sub?.status === "revoked" ? 0 : badgeDaysAll;
    const planDaysRaw = sub ? (sub.plan === "trial" ? 14 : plans.find((p) => p.key === sub.plan)?.days ?? 0) : 0;
    let baseDays = planDaysRaw > 0 ? planDaysRaw : Math.max(0, totalDays - badgeDays);
    let otherDays = totalDays - baseDays - badgeDays;
    if (otherDays < 0) {
      otherDays = 0;
      baseDays = Math.max(0, totalDays - badgeDays);
      if (baseDays === 0 && planDaysRaw > 0) { baseDays = planDaysRaw; badgeDays = Math.max(0, totalDays - planDaysRaw); }
    }
    return { badgeDaysAll, badgeDays, baseDays, otherDays };
  });
  const badgeDaysAll = $derived(breakdown.badgeDaysAll);
  const badgeDays = $derived(breakdown.badgeDays);
  const baseDays = $derived(breakdown.baseDays);
  const otherDays = $derived(breakdown.otherDays);
  const baseEnd = $derived(sub ? new Date(new Date(sub.startsAt).getTime() + baseDays * 86400000) : null);
  const baseColor = $derived(sub?.plan === "custom" ? "#991b1b" : tierOfPlan(baseDays).bg);
  const chartAria = $derived(`${lang === "id" ? "Rincian masa aktif" : "Active period breakdown"}: ${lang === "id" ? "paket" : "plan"} ${fmtInt(baseDays)} ${lang === "id" ? "hari" : "days"}${badgeDays > 0 ? `, ${lang === "id" ? "bonus lencana" : "badge bonus"} ${fmtInt(badgeDays)} ${lang === "id" ? "hari" : "days"}` : ""}${otherDays > 0 ? `, ${lang === "id" ? "perpanjangan admin" : "admin extension"} ${fmtInt(otherDays)} ${lang === "id" ? "hari" : "days"}` : ""}, ${lang === "id" ? "total" : "total"} ${fmtInt(totalDays)} ${lang === "id" ? "hari" : "days"}`);

  const sun = $derived.by(() => {
    const sun1: SunSlice[] = [];
    const sun2: SunSlice[] = [];
    const segs: Array<{ key: string; label: string; value: number; color: string; title: string }> = [
      { key: "paket", label: lang === "id" ? "Paket" : "Plan", value: baseDays, color: baseColor, title: `${lang === "id" ? "Paket" : "Plan"} ${planLabel} · ${fmtInt(baseDays)} ${lang === "id" ? "hari" : "days"}` },
      ...(badgeDays > 0 ? [{ key: "bonus", label: "Bonus", value: badgeDays, color: "#10b981", title: `${lang === "id" ? "Bonus lencana" : "Badge bonus"} · ${fmtInt(badgeDays)} ${lang === "id" ? "hari" : "days"}` }] : []),
      ...(otherDays > 0 ? [{ key: "admin", label: "Admin", value: otherDays, color: "#f59e0b", title: `${lang === "id" ? "Perpanjangan admin" : "Admin extension"} · ${fmtInt(otherDays)} ${lang === "id" ? "hari" : "days"}` }] : []),
    ];
    const badgeScale = badgeDaysAll > 0 ? badgeDays / badgeDaysAll : 0;
    let acc = -Math.PI / 2;
    for (const seg of segs) {
      if (seg.value <= 0) continue;
      const span = (seg.value / totalDays) * Math.PI * 2;
      const a0 = acc, a1 = acc + span;
      sunAnnulus(SUN_R1, SUN_R0, a0, a1).forEach((d, i) => sun1.push({ d, color: seg.color, title: seg.title, label: i === 0 ? sunLabel((SUN_R0 + SUN_R1) / 2, a0, a1, seg.label) : undefined }));
      if (seg.key === "bonus") {
        let ca = a0;
        for (const b of badgeBonus) {
          const cs = ((b.totalRewardDays * badgeScale) / seg.value) * span;
          if (cs <= 0) continue;
          const fam = BADGE_LEVELS[b.code];
          const title = `${b.label} · Lv ${b.level} · +${fmtInt(b.totalRewardDays)} ${lang === "id" ? "hari" : "days"} · ${fmtDate(b.unlockedAt)}`;
          sunAnnulus(SUN_R2, SUN_R1, ca, ca + cs).forEach((d, i) => sun2.push({ d, color: fam?.colors[b.level - 1] ?? "#10b981", title, label: i === 0 ? sunLabel((SUN_R1 + SUN_R2) / 2, ca, ca + cs, b.label.split(" —")[0]) : undefined }));
          ca += cs;
        }
      }
      acc = a1;
    }
    return { sun1, sun2 };
  });

  // Heatmap request: target/hari = persentil 90 hari terlengkap (hari ini dikecualikan).
  function dateKey(d: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  const heatMap = $derived.by(() => {
    const m = new Map<string, number>();
    for (const d of activity ?? []) if (typeof d.requests === "number") m.set(d.day, d.requests);
    return m;
  });
  const heatExpected = $derived.by(() => {
    const todayKey = dateKey(new Date());
    const counts = [...heatMap.entries()].filter(([day]) => day !== todayKey).map(([, v]) => v).filter((v) => v > 0).sort((a, b) => a - b);
    return counts.length ? counts[Math.floor(0.9 * (counts.length - 1))] : 0;
  });
  const heatUnsupported = $derived(activity !== null && activity.length > 0 && activity.every((d) => d.requests === undefined));
  const heatStats = $derived.by(() => {
    const entries = [...heatMap.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    const total = entries.reduce((s, [, v]) => s + v, 0);
    const activeDays = entries.filter(([, v]) => v > 0).length;
    const first = entries.find(([, v]) => v > 0)?.[0];
    const todayKey = dateKey(new Date());
    const below = first && heatExpected > 0 ? entries.filter(([day, v]) => day >= first && day < todayKey && v < heatExpected).length : 0;
    return { total, activeDays, below };
  });
  const heatColumns = $derived.by(() => {
    const weeks = 53;
    const today = new Date();
    const endMid = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const lastRow = (endMid.getDay() + 6) % 7; // Senin = 0
    const first = endMid.getTime() - ((weeks - 1) * 7 + lastRow) * 86400000;
    const levelOf = (v: number) => (v <= 0 || heatExpected <= 0 ? 0 : v >= heatExpected ? 4 : v >= heatExpected * 0.75 ? 3 : v >= heatExpected * 0.5 ? 2 : 1);
    return Array.from({ length: weeks }, (_, col) =>
      Array.from({ length: 7 }, (_, row) => {
        const dt = new Date(first + (col * 7 + row) * 86400000);
        const key = dateKey(dt);
        const value = heatMap.get(key) ?? 0;
        return { key, value, future: dt.getTime() > endMid.getTime(), level: levelOf(value) };
      }));
  });

  // ponytail: 6/12 bulan disembunyikan sebagai card sendiri (data tetap di DB); m12 tetap dipakai sbg mode Tahunan di kartu Plus.
  const sortedPlans = $derived(plans.filter((p) => p.key !== "m6" && p.key !== "m12").sort((a, b) => a.days - b.days));
  const annualPlan = $derived(plans.find((p) => p.key === "m12"));
  const pricedPlans = $derived(sortedPlans.filter((p) => p.key !== "custom" && p.days > 0 && p.priceRp > 0));
  const bestValueKey = $derived(pricedPlans.length > 1 ? [...pricedPlans].sort((a, b) => a.priceRp / a.days - b.priceRp / b.days)[0]?.key ?? null : null);

  const badgeBase = "inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none overflow-hidden";
</script>

{#if !device}
  <div data-slot="card" class="bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm rounded-[12px]">
    <div class="px-6 p-10 text-center text-sm text-muted-foreground">
      {lang === "id" ? "Pilih perangkat terlebih dahulu di sidebar." : "Select a device in the sidebar first."}
    </div>
  </div>
{:else}
  <div class="fade-up grid gap-4 lg:grid-cols-5">
    {#if !hideExpiredBanner}
      <SubscriptionExpiredBanner {lang} class="lg:col-span-5" />
    {/if}

    {#if sub}
      <div class="pb-card flex h-full flex-col overflow-hidden lg:order-3 lg:col-span-2">
        <div class="relative flex items-center justify-between gap-2 border-b border-border/60 px-5 py-3">
          <div class="flex h-7 min-w-0 items-center gap-2">
            <h2 class="min-w-0 truncate text-sm font-semibold leading-none tracking-tight">{device.name}</h2>
            <span class={cn(badgeBase, "rounded-full text-[10px] leading-none shrink-0", expired ? "border-destructive/40 text-destructive" : "border-emerald-500/40 text-emerald-600 dark:text-emerald-400")}>
              {expired ? t(lang, "expired") : t(lang, "active")}
            </span>
            {#if warn}
              <span class={cn(badgeBase, "rounded-full border-transparent bg-solar/15 text-[10px] leading-none text-solar")}>{isTrial ? "Trial" : "H-7"}</span>
            {/if}
          </div>
          <div class="relative flex h-7 shrink-0 items-center gap-1.5">
            <span class="text-[10px] font-semibold uppercase leading-none tracking-[0.16em] text-muted-foreground">{lang === "id" ? "Langganan" : "Subscription"}</span>
            <button
              type="button"
              aria-label={lang === "id" ? "Info perpanjangan" : "Renewal info"}
              aria-expanded={showRenewInfo}
              onmouseenter={() => (showRenewInfo = true)}
              onmouseleave={() => (showRenewInfo = false)}
              onfocus={() => (showRenewInfo = true)}
              onblur={() => (showRenewInfo = false)}
              onkeydown={(e) => { if (e.key === "Escape") showRenewInfo = false; }}
              class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
            >
              <Info class="h-3.5 w-3.5" />
            </button>
            {#if showRenewInfo}
              <div role="note" class="absolute right-0 top-[calc(100%+8px)] z-30 w-64 rounded-xl border border-border bg-popover p-3 text-xs leading-relaxed text-popover-foreground shadow-xl">
                {t(lang, "renewNote")}
              </div>
            {/if}
          </div>
        </div>

        <div class="px-5 pb-5 pt-2">
          <div class="min-w-0">
            <div>
              <div
                role="meter"
                aria-label={lang === "id" ? "Sisa masa aktif" : "Active period left"}
                aria-valuemin={0}
                aria-valuemax={totalDays}
                aria-valuenow={Math.max(0, daysLeft)}
                aria-valuetext={`${fmtInt(Math.max(0, daysLeft))} / ${fmtInt(totalDays)} ${lang === "id" ? "hari" : "days"} ${lang === "id" ? "tersisa" : "left"}, ${usedPct.toFixed(0)}% ${lang === "id" ? "terpakai" : "used"}`}
                class="w-full"
              >
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <p class="truncate text-[12.5px] text-muted-foreground">{lang === "id" ? "Sisa masa aktif" : "Active period left"}</p>
                    <p class="mt-0.5 truncate font-mono text-[11.5px] text-muted-foreground/80">{fmtDate(sub.startsAt)} → {fmtDate(sub.expiresAt)}</p>
                  </div>
                  <p class="shrink-0 text-right text-[12px] tabular-nums text-muted-foreground">{usedPct.toFixed(0)}% {lang === "id" ? "terpakai" : "used"}</p>
                </div>
                <div class="mt-2.5 flex items-baseline gap-1.5">
                  <span class={`text-[30px] font-medium leading-none tracking-[-0.04em] tabular-nums ${daysLeft <= totalDays * 0.1 ? "text-amber-600 dark:text-amber-400" : "text-foreground"}`}>{fmtInt(Math.max(0, daysLeft))}</span>
                  <span class="text-[13px] text-muted-foreground tabular-nums">/ {fmtInt(totalDays)} {lang === "id" ? "hari tersisa" : "days left"}</span>
                </div>
                <div aria-hidden="true" class="relative mt-3.5 h-11 overflow-hidden rounded-[12px] bg-muted">
                  <div class="absolute inset-y-0 left-0 transition-[width] duration-500" style={`width: ${totalDays > 0 ? Math.max(0, Math.min(100, (daysLeft / totalDays) * 100)) : 0}%; background: ${expired ? "var(--destructive)" : "var(--energy)"}`}></div>
                </div>
              </div>
              <div class="mt-1.5 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>{fmtDate(sub.startsAt)}</span>
                <span>{fmtDate(sub.expiresAt)}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="border-t border-border/60 px-5 py-4">
          <div class="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{lang === "id" ? "Rincian masa aktif" : "Active period breakdown"}</div>
          <div class="mt-2 flex flex-col items-center gap-3 min-[480px]:flex-row min-[480px]:items-center">
            <svg viewBox="0 0 320 320" class="h-auto w-full max-w-[168px] shrink-0" role="group" aria-label={chartAria}>
              {#each sun.sun2 as s, i (i)}
                <path d={s.d} fill={s.color} fill-opacity={0.62} stroke="var(--card)" stroke-width={1.25} tabindex={0} aria-label={s.title} class="outline-none transition-opacity hover:opacity-85 focus-visible:opacity-85 focus-visible:stroke-foreground"><title>{s.title}</title></path>
              {/each}
              {#each sun.sun1 as s, i (i)}
                <path d={s.d} fill={s.color} fill-opacity={0.82} stroke="var(--card)" stroke-width={1.25} tabindex={0} aria-label={s.title} class="outline-none transition-opacity hover:opacity-85 focus-visible:opacity-85 focus-visible:stroke-foreground"><title>{s.title}</title></path>
              {/each}
              {#each [...sun.sun1, ...sun.sun2] as s, i (i)}
                {#if s.label}
                  <text x={s.label.x} y={s.label.y} text-anchor="middle" dominant-baseline="central" font-size={10} font-weight={500} fill="#ffffff" fill-opacity={0.92} style="pointer-events: none">{s.label.text}</text>
                {/if}
              {/each}
              <text x={SUN_C} y={SUN_C - 4} text-anchor="middle" dominant-baseline="central" font-size={23} font-weight={600} class="stat-num fill-foreground">{fmtInt(totalDays)}</text>
              <text x={SUN_C} y={SUN_C + 14} text-anchor="middle" font-size={8.5} font-weight={500} letter-spacing="0.12em" class="fill-muted-foreground">{lang === "id" ? "HARI TOTAL" : "TOTAL DAYS"}</text>
            </svg>
            <div class="min-w-0 flex-1 self-stretch">
              <ul class="space-y-1.5 text-[11px]">
                <li class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                  <span class="inline-flex min-w-0 items-center gap-1.5">
                    <span class="h-2 w-2 shrink-0 rounded-full" style={`background: ${baseColor}`}></span>
                    <span class="truncate">{lang === "id" ? "Paket" : "Plan"} {planLabel}</span>
                  </span>
                  <span class="shrink-0 text-muted-foreground"><span class="stat-num font-semibold text-foreground">{fmtInt(baseDays)}</span> {lang === "id" ? "hari" : "days"} · {fmtDate(sub.startsAt)} → {baseEnd ? fmtDate(baseEnd.toISOString()) : ""}</span>
                </li>
                {#if badgeDays > 0}
                  <li class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <span class="inline-flex min-w-0 items-center gap-1.5">
                      <span class="h-2 w-2 shrink-0 rounded-full bg-emerald-500"></span>
                      <span class="truncate">{lang === "id" ? "Bonus lencana" : "Badge bonus"}</span>
                    </span>
                    <span class="shrink-0 text-muted-foreground"><span class="stat-num font-semibold text-emerald-600 dark:text-emerald-400">+{fmtInt(badgeDays)}</span> {lang === "id" ? "hari" : "days"}</span>
                  </li>
                {/if}
                {#if otherDays > 0}
                  <li class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <span class="inline-flex min-w-0 items-center gap-1.5">
                      <span class="h-2 w-2 shrink-0 rounded-full bg-amber-500"></span>
                      <span class="truncate">{lang === "id" ? "Perpanjangan admin" : "Admin extension"}</span>
                    </span>
                    <span class="shrink-0 text-muted-foreground"><span class="stat-num font-semibold text-amber-600 dark:text-amber-400">+{fmtInt(otherDays)}</span> {lang === "id" ? "hari" : "days"}</span>
                  </li>
                {/if}
              </ul>
              {#if badgeDays > 0 && badgeBonus.length > 0}
                <details class="mt-2.5">
                  <summary class="cursor-pointer text-[11px] font-medium text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground">
                    {lang === "id" ? "Rincian bonus per lencana" : "Bonus per badge details"} ({badgeBonus.length})
                  </summary>
                  <ul class="mt-1.5 space-y-1">
                    {#each badgeBonus as b (b.code)}
                      <li class="flex items-center justify-between gap-2 text-[11px]">
                        <span class="min-w-0 truncate text-muted-foreground">{b.label} · Lv {b.level}</span>
                        <span class="shrink-0 font-medium text-emerald-600 dark:text-emerald-400">+{fmtInt(b.totalRewardDays)} {lang === "id" ? "hari" : "days"} · {fmtDate(b.unlockedAt)}</span>
                      </li>
                    {/each}
                  </ul>
                </details>
              {/if}
            </div>
          </div>

        </div>
      </div>
    {:else}
      <div class="pb-card flex h-full flex-col items-center justify-center p-6 text-center lg:order-3 lg:col-span-2">
        <img src="/rank/medal1.png" alt="" class="mx-auto h-20 w-20 object-contain drop-shadow-[0_8px_18px_rgba(0,0,0,0.35)]" />
        <h2 class="mt-3 text-lg font-bold">{lang === "id" ? "Belum ada paket aktif" : "No active plan"}</h2>
        <p class="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{t(lang, "noSub")}</p>
        {#if isAdmin}<p class="mt-1 text-xs text-muted-foreground">{t(lang, "tabOnboard")} → Admin</p>{/if}
      </div>
    {/if}

    <div class="min-w-0 lg:order-1 lg:col-span-5">
      {#if activity === null}
        <div class="h-28 animate-pulse rounded-xl bg-muted/40" aria-label={lang === "id" ? "Memuat" : "Loading"}></div>
      {:else if heatUnsupported}
        <p class="rounded-xl border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground">
          {lang === "id"
            ? "Hitungan request per hari belum dikirim server. Deploy Rust terbaru untuk mengaktifkan heatmap ini."
            : "Daily request counts are not sent by the server yet. Deploy the latest Rust build to enable this heatmap."}
        </p>
      {:else if heatExpected === 0}
        <p class="text-xs text-muted-foreground">
          {lang === "id" ? "Belum ada request masuk dalam 12 bulan terakhir." : "No incoming requests in the last 12 months."}
        </p>
      {:else}
        <div class="w-full rounded-[12px] border border-border bg-card">
          <div class="p-4">
            <p class="text-[15px] font-medium text-foreground"><span class="stat-num">{fmtInt(heatStats.total)}</span> {lang === "id" ? "request dalam setahun terakhir" : "requests in the last year"}</p>
            <p class="mt-0.5 text-[12px] text-muted-foreground">
              {heatStats.activeDays} {lang === "id" ? "hari aktif" : "active days"} · {lang === "id" ? "di bawah target" : "below target"}: <span class="stat-num font-semibold text-foreground">{heatStats.below}</span> {lang === "id" ? "hari" : "days"} · {lang === "id" ? "target/hari" : "daily target"}: <span class="stat-num font-semibold text-foreground">{fmtInt(heatExpected)}</span> {lang === "id" ? "request" : "requests"}
            </p>
            <div class="mt-3 overflow-x-auto pb-1">
              <div class="mx-auto flex w-max gap-[3px]" role="img" aria-label={`${heatStats.total} ${lang === "id" ? "request" : "requests"}`}>
                {#each heatColumns as col, ci (ci)}
                  <div class="flex flex-col gap-[3px]">
                    {#each col as cell (cell.key)}
                      <span class="size-[11px] rounded-[3px]" style={`background: ${cell.future ? "transparent" : `var(--heat-${cell.level})`}`} title={cell.future ? undefined : `${fmtInt(cell.value)} ${lang === "id" ? "request" : "requests"}, ${cell.key}`}></span>
                    {/each}
                  </div>
                {/each}
              </div>
            </div>
          </div>
        </div>
      {/if}
    </div>

    <div class="flex min-w-0 flex-col lg:order-2 lg:col-span-3">
      {#if plans.length === 0}
        <p class="pb-card mt-3 p-6 text-center text-xs text-muted-foreground">{lang === "id" ? "Memuat paket…" : "Loading plans…"}</p>
      {:else}
        <div class="grid flex-1 auto-rows-fr gap-3 sm:grid-cols-2">
          {#each sortedPlans as x (x.key)}
            {@const best = x.key === bestValueKey}
            {@const label = lang === "id" ? x.labelId : x.labelEn}
            {@const perMonth = x.days > 0 ? x.priceRp / (x.days / 30) : x.priceRp}
            {@const perDay = x.days > 0 ? x.priceRp / x.days : x.priceRp}
            {@const isCustom = x.key === "custom"}
            {@const displayName = x.key === "m6" ? "Pro Plan" : x.key === "m12" ? "Ultra Plan" : isCustom ? "Business Plan" : "Plus Plan"}
            {@const isAnnualView = x.key === "m1" && plusAnnual && !!annualPlan && annualPlan.priceRp > 0}
            {@const annualPerMonth = annualPlan ? annualPlan.priceRp / 12 : 0}
            {@const annualSavePct = annualPlan && x.priceRp > 0 ? Math.round((1 - annualPlan.priceRp / (x.priceRp * 12)) * 100) : 0}
            {@const lit = plusAnnual && x.key === "m1"}
            {@const monthlyLit = x.key === "m1" && !plusAnnual}
            {@const mut = "text-muted-foreground"}
            {@const feats: string[] = [
              lang === "id" ? "Kontrol inverter jarak jauh" : "Remote inverter control",
              lang === "id" ? "Notifikasi Telegram pintar" : "Smart Telegram notifications",
              lang === "id" ? "Bot Telegram interaktif" : "Interactive Telegram bot",
              lang === "id" ? "Bonus hari masa aktif dari lencana hemat" : "Bonus active days from savings badges",
              lang === "id" ? "Grup multi-inverter" : "Multi-inverter groups",
              ...(isCustom ? [lang === "id" ? "Durasi & harga sesuai kebutuhan perusahaan" : "Duration & pricing tailored to your company"] : []),
            ]}
            <div class="relative overflow-hidden rounded-[24px] p-[12px]" style="background-color: #191919; box-shadow: inset 0 1px 0 color-mix(in oklab, var(--card) 40%, transparent), inset 0 0 0 1px color-mix(in oklab, var(--foreground) 10%, transparent)">
              {#if lit}<div aria-hidden="true" class="pointer-events-none absolute inset-0"><GradientASCII colors={["#0d9488", "#5eead4", "#f0fdfa"]} seed={3.7} speed={0.35} shape="horizon" cellSize={13} density={0.85} glyphOpacity={0.9} glow={0.35} flicker={0.2} flow={0.5} /></div>{/if}
              {#if isCustom}<div aria-hidden="true" class="pointer-events-none absolute inset-0"><GradientASCII colors={["#be123c", "#f43f5e", "#fda4af", "#fff1f2"]} seed={11.3} speed={0.3} shape="horizon" cellSize={13} density={0.85} glyphOpacity={1} glow={0.7} flicker={0.2} flow={0.5} /></div>{/if}
              {#if monthlyLit}<div aria-hidden="true" class="pointer-events-none absolute inset-0"><GradientASCII colors={["#3b82f6", "#f6f8ff", "#a5d8ff", "#38bdf8"]} seed={7.9} speed={0.4} shape="horizon" cellSize={13} density={0.85} glyphOpacity={1} glow={0.7} flicker={0.2} flow={0.5} /></div>{/if}
              <div class="relative flex h-full flex-col overflow-hidden rounded-[12px] border border-border bg-card/20 backdrop-blur-sm">
                {#if best}
                  <span class="absolute right-3 top-3 z-10 rounded-full bg-foreground px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-background">{lang === "id" ? "Paling hemat" : "Best value"}</span>
                {/if}
                {#if x.key === "m1" && annualPlan && annualPlan.priceRp > 0}
                  <button type="button" aria-pressed={plusAnnual} aria-label={lang === "id" ? "Periode pembayaran" : "Billing period"} onclick={() => (plusAnnual = !plusAnnual)} class="absolute right-3 top-3 z-10 inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-slate-900 shadow-sm transition hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">
                    {plusAnnual ? (lang === "id" ? "Bulanan" : "Monthly") : (lang === "id" ? "Tahunan" : "Annual")}
                    <ArrowUpRight class="h-3.5 w-3.5" />
                  </button>
                {/if}
                <div class="flex flex-1 flex-col p-5">
                  <div class="mt-auto text-xl font-bold leading-tight">
                    {isAnnualView && annualPlan ? (lang === "id" ? "1 tahun" : "1 year") : label}{#if isAnnualView && annualPlan}<span class="ml-2 inline-flex align-middle rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm">{lang === "id" ? "Hemat" : "Save"} {annualSavePct}%</span>{/if}
                  </div>
                  <div class={`mt-0.5 text-xs ${mut}`}>{isCustom ? (lang === "id" ? "Business Plan · untuk perusahaan" : "Business Plan · for companies") : `${isAnnualView && annualPlan ? "Ultra Plan" : displayName} · ${isAnnualView && annualPlan ? annualPlan.days : x.days} ${lang === "id" ? "hari" : "days"}`}</div>
                  {#if isCustom}
                    <div class="mt-4">
                      {#if adminWa}
                        <a
                          href={`https://wa.me/${adminWa}?text=${encodeURIComponent(lang === "id" ? `Halo admin PolarBear, saya tertarik dengan Business Plan.\n\nDevice: ${device.name}\nKebutuhan: durasi & harga disepakati` : `Hello PolarBear admin, I am interested in the Business Plan.\n\nDevice: ${device.name}\nNeed: duration & pricing to be agreed`)}`}
                          target="_blank" rel="noreferrer"
                          class="group inline-flex items-start gap-1 rounded-sm text-2xl font-bold leading-none transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground text-foreground"
                          aria-label={lang === "id" ? "Hubungi Sales via WhatsApp" : "Contact Sales via WhatsApp"}
                        >
                          {lang === "id" ? "Hubungi Sales" : "Contact Sales"}
                          <ArrowUpRight class="mt-0.5 h-6 w-6 shrink-0 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
                        </a>
                      {:else}
                        <span class="text-3xl font-bold">{lang === "id" ? "Hubungi Sales" : "Contact Sales"}</span>
                      {/if}
                      <div class={`mt-1 text-[11px] ${mut}`}>{lang === "id" ? "Harga disesuaikan dengan kebutuhan perusahaan Anda" : "Pricing tailored to your company needs"}</div>
                    </div>
                  {:else}
                    <div class="mt-4 flex h-[80px] flex-col">
                      {#if isAnnualView && annualPlan}
                        <span class={`text-sm line-through ${mut}`}>{fmtRp(x.priceRp * 12)}</span>
                        <div class="flex items-baseline gap-1.5">
                          <span class="stat-num text-3xl font-bold">{fmtRp(annualPlan.priceRp)}</span>
                          <span class={`text-xs ${mut}`}>/ {lang === "id" ? "tahun" : "year"}</span>
                        </div>
                        <div class={`mt-1 text-[11px] ${mut}`}>= {fmtRp(annualPerMonth)}/{lang === "id" ? "bln" : "mo"} · ± {fmtRp(annualPlan.priceRp / 365)}/{lang === "id" ? "hari" : "day"}</div>
                      {:else}
                        {#if x.key === "m1" && x.priceRp > 0 && x.priceRp < 20000}
                          <span class={`text-sm line-through ${mut}`}>{fmtRp(20000)}</span>
                        {/if}
                        <div class="flex items-baseline gap-1.5">
                          <span class="stat-num text-3xl font-bold">{fmtRp(x.priceRp)}</span>
                          <span class={`text-xs ${mut}`}>/ {x.days} {lang === "id" ? "hari" : "days"}</span>
                        </div>
                        <div class={`mt-1 text-[11px] ${mut}`}>± {fmtRp(perMonth)}/{lang === "id" ? "bln" : "mo"} · {fmtRp(perDay)}/{lang === "id" ? "hari" : "day"}</div>
                      {/if}
                    </div>
                  {/if}
                  <div class="mt-4 pt-4 border-t border-border/60">
                    <div class={`text-[10px] font-semibold uppercase tracking-[0.16em] ${mut}`}>{lang === "id" ? "Fitur unggulan" : "Standout features"}</div>
                    <ul class="mt-2.5 space-y-2 text-xs leading-snug">
                      {#each feats as title (title)}
                        <li class="flex items-start gap-2">
                          <Check class="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
                          <span class="font-medium text-foreground">{title}</span>
                        </li>
                      {/each}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
{/if}
