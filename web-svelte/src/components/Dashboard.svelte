<script lang="ts">
  // Dashboard — Solar Command Center: live energy flow, gauges, interactive analytics.
  // Port of React dashboard.tsx DashboardView, store-driven (no props): lang/$selectedDeviceId/$refreshTick.
  import { onMount, untrack } from "svelte";
  import {
    Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight,
    CloudOff, Zap, ChevronUp, ChevronDown,
    Sparkles, Bell, ArrowUpRight,
    PiggyBank, BarChart3, MoreHorizontal, Save,
  } from "lucide-svelte";
  import { lang, selectedDeviceId, refreshTick, setView } from "../lib/store";
  import { wxLabel } from "../lib/i18n";
  import { toast } from "../lib/toast";
  import {
    pbGet, pbPost, fmtW, fmtKwh, fmtKwh2, fmtRp, fmtPct, fmtClock, fmtDateTime, timeAgo, conditionIconKey,
    type DashboardData, type Lang,
  } from "../lib/pb";
  import EnergyFlow from "./EnergyFlow.svelte";
  import EnergyBalanceChart from "./EnergyBalanceChart.svelte";
  import WxIcon from "./WxIcon.svelte";
  // Cross-imports assumed from other agents (props mirror React):
  // - ActivityRings.svelte: { goals, days, locales, class }
  // - ActionButton.svelte: { size?, icon?: Snippet, labels?, action?, children }
  import ActivityRings from "./ActivityRings.svelte";
  import ActionButton from "./ActionButton.svelte";

  const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);
  const wibDayKey = (ts: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
  function lastUpdatedLabel(ts: string | null | undefined, curLang: Lang): string {
    if (!ts) return L(curLang, "menunggu data", "waiting");
    const sameDay = wibDayKey(ts) === wibDayKey(new Date().toISOString());
    return sameDay
      ? L(curLang, `Diperbarui pukul ${fmtClock(ts)} WIB`, `Updated at ${fmtClock(ts)} WIB`)
      : L(curLang, `Diperbarui ${fmtDateTime(ts)} WIB`, `Updated ${fmtDateTime(ts)} WIB`);
  }

  const WX_COLORS: Record<string, string> = { clear: "#f59e0b", partly: "#64748b", cloudy: "#94a3b8", rain: "#0ea5e9", nodata: "#9ca3af" };
  /* Langit kartu cuaca per kondisi: hue langit membedakan cerah/hujan sekilas. */
  const WX_SKY: Record<string, string> = {
    clear: "linear-gradient(160deg,#f59e0b 0%,#ea580c 60%,#c2410c 100%)",
    partly: "linear-gradient(160deg,#78716c 0%,#57534e 60%,#44403c 100%)",
    cloudy: "linear-gradient(160deg,#6b7280 0%,#4b5563 60%,#374151 100%)",
    rain: "linear-gradient(160deg,#3b82f6 0%,#2563eb 55%,#1e40af 100%)",
    nodata: "linear-gradient(160deg,#525252 0%,#404040 60%,#2e2e2e 100%)",
  };

  type AlertMini = { id: string; severity: string; message: string; ts: string; readAt: string | null; deviceName?: string };
  type Goals = { goalKwh: number; goalAuto: boolean };

  let data: DashboardData | null = $state(null);
  let tick = $state(0);
  let alerts: AlertMini[] = $state([]);
  let showToday = $state(true);
  let showLive = $state(true);
  let showHematRp = $state(false);
  let goals: Goals | null = $state(null);
  let goalMenuOpen = $state(false);
  let goalDraft = $state("");
  // ponytail: goal Rp hanya konversi dari kWh via tarif, tersimpan tetap monthlyKwh. Tambah kolom server bila goal uang perlu tarif sendiri.
  let goalRpDraft = $state("");
  // ponytail: mode demo ?demo=1 memaksa aliran animasi menyala untuk showcase tanpa data live. Hapus bila tidak perlu.
  let demoFlow = $state(false);

  const view = $derived(data && data.device.id === $selectedDeviceId ? data : null);

  $effect(() => {
    const deviceId = $selectedDeviceId;
    void $refreshTick;
    void tick;
    const lg = $lang;
    if (!deviceId) return;
    let alive = true;
    pbGet<DashboardData>(`/api/dashboard?deviceId=${deviceId}`)
      .then((d) => { if (alive) data = d; })
      .catch(() => { if (alive) toast.error(L(lg, "Gagal memuat dashboard", "Failed to load dashboard")); });
    pbGet<{ alerts: AlertMini[] }>(`/api/alerts?limit=10`)
      .then((d) => { if (alive) alerts = d.alerts ?? []; })
      .catch(() => {});
    pbGet<Goals>(`/api/goals?deviceId=${deviceId}`)
      .then((d) => { if (alive) goals = d; })
      .catch(() => { if (alive) goals = null; });
    return () => { alive = false; };
  });

  onMount(() => {
    demoFlow = new URLSearchParams(window.location.search).has("demo");
  });

  $effect(() => {
    const iv = setInterval(() => (tick += 1), 30000);
    return () => clearInterval(iv);
  });

  $effect(() => {
    if (!goalMenuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") goalMenuOpen = false; };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Ringkasan bergantian hari/bulan tiap 5 detik; klik kartu mempercepat ganti dan mereset timer.
  $effect(() => {
    void showToday;
    const t = setTimeout(() => (showToday = !showToday), 5000);
    return () => clearTimeout(t);
  });

  // 4 kartu KPI bergantian live/hari ini tiap 5 detik; klik kartu mana pun mengganti semua dan mereset timer.
  $effect(() => {
    void showLive;
    const t = setTimeout(() => (showLive = !showLive), 5000);
    return () => clearTimeout(t);
  });

  // Gauge hemat bergantian kWh/rupiah tiap 5 detik; klik kartu mengganti dan mereset timer.
  $effect(() => {
    void showHematRp;
    const t = setTimeout(() => (showHematRp = !showHematRp), 5000);
    return () => clearTimeout(t);
  });

  const monthly = $derived(view?.daily30 ?? []);
  const monthTotals = $derived.by(() => {
    const hemat = monthly.reduce((s, d) => s + d.hematKwh, 0);
    const load = monthly.reduce((s, d) => s + d.loadKwh, 0);
    const grid = monthly.reduce((s, d) => s + d.gridImportKwh, 0);
    const ind = load > 0 ? Math.max(0, Math.min(100, ((load - grid) / load) * 100)) : 100;
    return { hemat, load, grid, ind };
  });

  const rateD = $derived(view?.rate || 1444.7);
  const nowD = $derived(view?.now ?? null);
  const todayD = $derived(view?.today ?? { pvKwh: 0, loadKwh: 0, battChargeKwh: 0, battDischargeKwh: 0, gridImportKwh: 0, hematKwh: 0 });
  // Kartu utama = cuaca jam berjalan (baris yang sama dengan strip per jam) supaya gif, label, dan suhu sinkron.
  const wxTodayD = $derived(view?.weather[0] ?? null);
  const wxNowD = $derived(view?.weatherHourly?.[0] ?? null);
  const wxKeyD = $derived(conditionIconKey(wxNowD?.condition ?? wxTodayD?.condition ?? ""));
  const onlineD = $derived(!!view && view.device.status === "online" && !!nowD);
  const flowOnlineD = $derived(onlineD || demoFlow);
  const latestTsD = $derived(nowD?.ts ?? view?.device.lastSeenAt ?? null);
  const independenceD = $derived(todayD.loadKwh > 0 ? Math.max(0, Math.min(100, ((todayD.loadKwh - todayD.gridImportKwh) / todayD.loadKwh) * 100)) : 100);
  const selfUseD = $derived(todayD.pvKwh > 0 ? Math.max(0, Math.min(100, ((todayD.pvKwh - todayD.battChargeKwh) / todayD.pvKwh) * 100)) : 0);

  // Target bulanan dari pengaturan goals (server); fallback rata-rata hemat 7 hari.
  const fallbackDailyD = $derived(view ? (view.avg7dHemat > 0 ? view.avg7dHemat : view.today.hematKwh) : 0);
  const monthTargetD = $derived.by(() => {
    const monthDays = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
    return goals?.goalKwh && goals.goalKwh > 0 ? goals.goalKwh : fallbackDailyD * monthDays;
  });
  const dailyTargetD = $derived(goals?.goalKwh && goals.goalKwh > 0 ? goals.goalKwh / 30 : fallbackDailyD);
  const remainingTargetD = $derived(Math.max(0, monthTargetD - (view?.monthHematKwh ?? 0)));

  // Activity Rings: 7 hari terakhir dari daily30 — ring luar hemat bulan berjalan (kumulatif s/d hari itu), ring dalam hemat hari itu.
  const ringDays = $derived.by(() => {
    const daily = view?.daily30 ?? [];
    const mul = showHematRp ? rateD : 1;
    const locale = $lang === "id" ? "id-ID" : "en-US";
    return daily.slice(-7).map((d) => {
      const cum = daily.filter((x) => x.day.slice(0, 7) === d.day.slice(0, 7) && x.day <= d.day).reduce((s, x) => s + x.hematKwh, 0);
      const dt = new Date(d.day + "T12:00:00");
      return {
        key: d.day,
        label: new Intl.DateTimeFormat(locale, { weekday: "narrow" }).format(dt),
        title: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }).format(dt),
        values: [cum * mul, d.hematKwh * mul],
      };
    });
  });
  const ringGoals = $derived([
    { id: "month", label: L($lang, "Hemat bulan ini", "Saved this month"), goal: monthTargetD * (showHematRp ? rateD : 1), format: showHematRp ? { style: "currency", currency: "IDR", maximumFractionDigits: 0 } as Intl.NumberFormatOptions : { minimumFractionDigits: 1, maximumFractionDigits: 1 } as Intl.NumberFormatOptions },
    { id: "day", label: L($lang, "Hemat hari ini", "Saved today"), goal: dailyTargetD * (showHematRp ? rateD : 1), format: showHematRp ? { style: "currency", currency: "IDR", maximumFractionDigits: 0 } as Intl.NumberFormatOptions : { minimumFractionDigits: 1, maximumFractionDigits: 1 } as Intl.NumberFormatOptions },
  ]);
  const goalStats: [string, string][] = $derived([
    [fmtKwh(dailyTargetD), L($lang, "Target harian", "Daily target")],
    [fmtKwh(remainingTargetD), L($lang, "Sisa target", "Target left")],
    [fmtKwh(monthTargetD), L($lang, "Target", "Target")],
  ]);
  const balanceDays = $derived(monthly.slice(-10));

  // useTween (viz.tsx) lokal: React hook tidak bisa diimpor sebagai .svelte;
  // logika sama, `from` dibaca via untrack supaya animasi tidak restart tiap frame.
  let pvLive = $state(0);
  let loadLive = $state(0);
  function tweenTo(from: number, to: number, apply: (v: number) => void) {
    const ms = 650;
    const start = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      apply(from + (to - from) * e);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }
  $effect(() => tweenTo(untrack(() => pvLive), data?.now?.pvW ?? 0, (v) => (pvLive = v)));
  $effect(() => tweenTo(untrack(() => loadLive), data?.now?.loadW ?? 0, (v) => (loadLive = v)));

  function reloadGoals() {
    if (!$selectedDeviceId) return;
    pbGet<Goals>(`/api/goals?deviceId=${$selectedDeviceId}`).then((d) => (goals = d)).catch(() => {});
  }
  async function saveGoal(): Promise<boolean> {
    const v = parseFloat(goalDraft.replace(",", "."));
    if (!$selectedDeviceId || !Number.isFinite(v) || v < 5 || v > 10000) {
      toast.error(L($lang, "Goal harus 5 sampai 10.000 kWh", "Goal must be between 5 and 10,000 kWh"));
      return false;
    }
    try {
      await pbPost("/api/goals", { deviceId: $selectedDeviceId, monthlyKwh: v });
      toast.success(L($lang, "Goal diperbarui", "Goal updated"));
      goalMenuOpen = false;
      reloadGoals();
      return true;
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); return false; }
  }
  async function resetGoal() {
    if (!$selectedDeviceId) return;
    try {
      await pbPost("/api/goals", { deviceId: $selectedDeviceId, action: "reset" });
      toast.success(L($lang, "Goal kembali otomatis", "Goal reset to auto"));
      goalMenuOpen = false;
      reloadGoals();
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  }
  async function saveGoalAction() {
    if ((await saveGoal()) === false) throw new Error("save failed");
  }

  const toggleLive = () => (showLive = !showLive);
  const toggleKey = (e: KeyboardEvent, fn: () => void) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); }
  };
</script>

{#snippet saveIcon()}
  <Save class="h-3.5 w-3.5" />
{/snippet}

{#if !$selectedDeviceId}
  <div class="pb-card grid place-items-center p-14 text-center text-sm text-muted-foreground">
    {L($lang, "Pilih perangkat terlebih dahulu di sidebar.", "Select a device in the sidebar first.")}
  </div>
{:else if !view}
  <!-- SkeletonGrid (React ui/skeleton di-inline: kelas identik bg-accent animate-pulse rounded-md + kelas aslinya) -->
  <div class="space-y-3">
    <div class="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div class="flex flex-col gap-3">
        <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {#each [0, 1, 2, 3] as i (i)}
            <div class="bg-accent animate-pulse rounded-xl h-[118px]"></div>
          {/each}
        </div>
        <div class="bg-accent animate-pulse rounded-xl h-[420px]"></div>
        <div class="grid gap-3 md:grid-cols-[minmax(0,1.55fr)_minmax(0,0.85fr)]">
          <div class="bg-accent animate-pulse rounded-xl h-[240px]"></div>
          <div class="bg-accent animate-pulse rounded-xl h-[240px]"></div>
        </div>
      </div>
      <div class="flex flex-col gap-3">
        <div class="bg-accent animate-pulse rounded-xl h-[148px]"></div>
        <div class="bg-accent animate-pulse rounded-xl h-[300px]"></div>
        <div class="bg-accent animate-pulse rounded-xl h-[280px]"></div>
        <div class="bg-accent animate-pulse rounded-xl h-[110px]"></div>
      </div>
    </div>
    <div class="bg-accent animate-pulse rounded-xl h-[320px]"></div>
  </div>
{:else}
  {@const n = view.now}
  {@const today = view.today}
  {@const rate = rateD}
  <div class="space-y-3 fade-up">
    <div class="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
      <!-- ===== kolom utama ===== -->
      <div class="flex min-w-0 flex-col gap-3">
        <!-- 4 stat card -->
        <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div
            class="pb-card flex h-full flex-col p-3.5 overflow-hidden cursor-pointer"
            role="button" tabindex="0"
            title={L($lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            onclick={toggleLive}
            onkeydown={(e) => toggleKey(e, toggleLive)}
          >
            <div class="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              <span class="grid h-7 w-7 shrink-0 place-items-center" style="color:var(--solar)"><Sun class="h-4 w-4" /></span>
              <span class="truncate">{showLive ? L($lang, "PV saat ini", "Live PV") : L($lang, "PV hari ini", "PV today")}</span>
            </div>
            {#key showLive ? "live" : "today"}
              <div class="fade-swap">
                <div class="mt-2 flex items-baseline gap-1.5">
                  <span class="stat-num text-[24px] font-bold leading-none tracking-tight">{showLive ? fmtW(pvLive) : fmtKwh(today.pvKwh)}</span>
                  <span class="text-[11px] font-medium text-muted-foreground">{showLive ? "W" : "kWh"}</span>
                </div>
                <div class="mt-1.5 flex min-h-4 flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {#if showLive}
                    <span class="font-mono">{fmtKwh(today.pvKwh)} kWh {L($lang, "hari ini", "today")}</span>
                  {:else}
                    <span class="font-mono">{fmtW(pvLive)} W {L($lang, "saat ini", "now")}</span>
                  {/if}
                </div>
              </div>
            {/key}
          </div>

          <div
            class="pb-card flex h-full flex-col p-3.5 overflow-hidden cursor-pointer"
            role="button" tabindex="0"
            title={L($lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            onclick={toggleLive}
            onkeydown={(e) => toggleKey(e, toggleLive)}
          >
            <div class="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              <span class="grid h-7 w-7 shrink-0 place-items-center" style="color:var(--battery)"><Home class="h-4 w-4" /></span>
              <span class="truncate">{L($lang, "Beban", "Load")}</span>
            </div>
            {#key showLive ? "live" : "today"}
              <div class="fade-swap">
                <div class="mt-2 flex items-baseline gap-1.5">
                  <span class="stat-num text-[24px] font-bold leading-none tracking-tight">{showLive ? fmtW(loadLive) : fmtKwh(today.loadKwh)}</span>
                  <span class="text-[11px] font-medium text-muted-foreground">{showLive ? "W" : "kWh"}</span>
                </div>
                <div class="mt-1.5 flex min-h-4 flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {#if showLive}
                    <span class="font-mono">{fmtKwh(today.loadKwh)} kWh {L($lang, "hari ini", "today")}</span>
                  {:else}
                    <span class="font-mono">{fmtW(loadLive)} W {L($lang, "saat ini", "now")}</span>
                  {/if}
                </div>
              </div>
            {/key}
          </div>

          <div
            class="pb-card flex h-full flex-col p-3.5 overflow-hidden cursor-pointer"
            role="button" tabindex="0"
            title={L($lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            onclick={toggleLive}
            onkeydown={(e) => toggleKey(e, toggleLive)}
          >
            <div class="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              <span class="grid h-7 w-7 shrink-0 place-items-center" style="color:var(--grid)">
                {#if n && n.battW < 0}<BatteryCharging class="h-4 w-4" />{:else}<BatteryMedium class="h-4 w-4" />{/if}
              </span>
              <span class="truncate">{L($lang, "Baterai", "Battery")}</span>
            </div>
            {#key showLive ? "live" : "today"}
              <div class="fade-swap">
                <div class="mt-2 flex items-baseline gap-1.5">
                  <span class="stat-num text-[24px] font-bold leading-none tracking-tight">{showLive ? (n ? fmtPct(n.soc) : "-") : fmtKwh(today.battDischargeKwh)}</span>
                  {#if !showLive}<span class="text-[11px] font-medium text-muted-foreground">kWh</span>{/if}
                </div>
                <div class="mt-1.5 flex min-h-4 flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {#if showLive}
                    <span class="font-mono">{n ? (n.battW < 0 ? L($lang, "Mengisi", "Charging") : n.battW > 0 ? L($lang, "Menguras", "Discharging") : L($lang, "Siaga", "Idle")) : "-"}{n && n.battW !== 0 ? ` · ${fmtW(Math.abs(n.battW))} W` : ""}</span>
                  {:else}
                    <span class="font-mono">{L($lang, "masuk", "in")} {fmtKwh(today.battChargeKwh)} kWh {L($lang, "hari ini", "today")}</span>
                  {/if}
                </div>
              </div>
            {/key}
          </div>

          <div
            class="pb-card flex h-full flex-col p-3.5 overflow-hidden cursor-pointer"
            role="button" tabindex="0"
            title={L($lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            onclick={toggleLive}
            onkeydown={(e) => toggleKey(e, toggleLive)}
          >
            <div class="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              <span class="grid h-7 w-7 shrink-0 place-items-center" style="color:var(--battery)"><ArrowLeftRight class="h-4 w-4" /></span>
              <span class="truncate">PLN</span>
            </div>
            {#key showLive ? "live" : "today"}
              <div class="fade-swap">
                <div class="mt-2 flex items-baseline gap-1.5">
                  <span class="stat-num text-[24px] font-bold leading-none tracking-tight">{showLive ? (n && n.gridW > 0 ? fmtW(n.gridW) : "0") : fmtKwh(today.gridImportKwh)}</span>
                  <span class="text-[11px] font-medium text-muted-foreground">{showLive ? "W" : "kWh"}</span>
                </div>
                <div class="mt-1.5 flex min-h-4 flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {#if showLive}
                    <span class="font-mono">{fmtKwh(today.gridImportKwh)} kWh {L($lang, "impor", "import")}</span>
                  {:else}
                    <span class="font-mono">{n && n.gridW > 0 ? fmtW(n.gridW) : "0"} W {L($lang, "saat ini", "now")}</span>
                  {/if}
                </div>
              </div>
            {/key}
          </div>
        </div>

        <!-- aliran energi -->
        <div class="pb-card flex flex-col p-4 md:p-5">
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2">
              <span class="text-energy"><Zap class="h-4 w-4" /></span>
              <h3 class="truncate text-sm font-semibold tracking-tight">{L($lang, "Aliran energi langsung", "Live energy flow")}</h3>
            </div>
            <span
              class="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground stat-num"
              title={latestTsD ? `${fmtDateTime(latestTsD)} WIB` : undefined}
            >
              <span class={`h-1.5 w-1.5 rounded-full ${flowOnlineD ? "bg-emerald-400" : "bg-muted-foreground"}`}></span>
              {lastUpdatedLabel(latestTsD, $lang)}
            </span>
          </div>
          <div class="mx-auto mt-1 flex w-full max-w-[900px] flex-1 items-center">
            <EnergyFlow online={flowOnlineD} pvW={demoFlow ? Math.max(n?.pvW ?? 0, 1186) : n?.pvW ?? 0} loadW={demoFlow ? Math.max(n?.loadW ?? 0, 951) : n?.loadW ?? 0} battW={demoFlow ? (n?.battW ? n.battW : -235) : n?.battW ?? 0} soc={demoFlow ? Math.max(n?.soc ?? 0, 42) : n?.soc ?? 0} gridW={n?.gridW ?? 0} lastSeenAt={view.device.lastSeenAt} />
          </div>
          <div class="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 border-t border-border/60 pt-3 text-center">
            <div>
              <div class="text-[10px] uppercase tracking-wider text-muted-foreground">{L($lang, "Suhu inverter", "Inverter temp")}</div>
              <div class="stat-num text-sm font-semibold">{n ? `${n.tempC.toFixed(1)}°C` : "–"}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-wider text-muted-foreground">{L($lang, "Suhu ruangan", "Room temp")}</div>
              <div class="stat-num text-sm font-semibold">{n?.roomTempC != null ? `${n.roomTempC.toFixed(1)}°C` : "–"}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-wider text-muted-foreground">{L($lang, "Kemandirian", "Independence")}</div>
              <div class="stat-num text-sm font-semibold text-energy">{independenceD.toFixed(0)}%</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-wider text-muted-foreground">{L($lang, "PV terpakai", "PV self-use")}</div>
              <div class="stat-num text-sm font-semibold">{selfUseD.toFixed(0)}%</div>
            </div>
          </div>
        </div>

        <!-- peringatan + hemat bulan ini -->
        <div class="grid h-[322px] gap-3 md:grid-cols-[minmax(0,1.75fr)_minmax(0,1.15fr)]">
          <div class="pb-card flex h-full min-h-[220px] flex-col p-4 md:p-5">
            <div class="flex items-center justify-between gap-3">
              <div class="flex min-w-0 items-center gap-2">
                <span class="text-energy"><Bell class="h-4 w-4" /></span>
                <h3 class="truncate text-sm font-semibold tracking-tight">{L($lang, "Peringatan terbaru", "Latest alerts")}</h3>
              </div>
              <a
                href="#"
                onclick={(e) => { e.preventDefault(); setView("alerts"); }}
                class="shrink-0 text-[11px] font-semibold text-energy hover:underline"
              >{L($lang, "Lihat semua", "View all")} <ArrowUpRight class="inline h-3 w-3" /></a>
            </div>
            <div class="mt-6 flex-1 overflow-y-auto pr-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {#if alerts.length === 0}
                <div class="grid h-full place-items-center py-6 text-sm text-muted-foreground">{L($lang, "Tidak ada peringatan.", "No alerts.")}</div>
              {:else}
                <div class="flex min-h-full flex-col justify-end divide-y divide-border/60">
                  {#each alerts.slice(0, 6) as a (a.id)}
                    <div class="flex items-start gap-3 py-3 first:pt-1 last:pb-0">
                      <span class={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${a.severity === "critical" ? "bg-rose-500" : a.severity === "warning" ? "bg-amber-400" : "bg-sky-400"}`}></span>
                      <div class="min-w-0">
                        <div class="text-sm font-semibold leading-snug">{a.message}</div>
                        <div class="mt-0.5 text-[11px] text-muted-foreground">{a.deviceName ?? view.device.name} · {timeAgo(a.ts)}</div>
                      </div>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          </div>

          <!-- hemat bulan ini -->
          <div
            class="pb-card flex h-full min-h-[322px] cursor-pointer flex-col p-4 md:p-5"
            role="button" tabindex="0"
            aria-label={showHematRp ? L($lang, "Tampilkan hemat dalam kWh", "Show savings in kWh") : L($lang, "Tampilkan hemat dalam rupiah", "Show savings in rupiah")}
            title={L($lang, "Klik untuk ganti kWh/Rp", "Click to toggle kWh/Rp")}
            onclick={() => (showHematRp = !showHematRp)}
            onkeydown={(e) => toggleKey(e, () => (showHematRp = !showHematRp))}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 text-sm font-semibold">
                <span class="text-energy"><PiggyBank class="h-4 w-4" /></span>
                {L($lang, "Hemat Bulan Ini", "Saved This Month")}
              </div>
              <div class="relative ml-auto" onclick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={goalMenuOpen}
                  aria-label={L($lang, "Atur goal", "Set goal")}
                  onclick={() => { goalDraft = String(Math.round(monthTargetD)); goalRpDraft = String(Math.round(monthTargetD * rate)); goalMenuOpen = !goalMenuOpen; }}
                  class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                >
                  <MoreHorizontal class="h-4 w-4" />
                </button>
                {#if goalMenuOpen}
                  <button type="button" aria-label={L($lang, "Tutup", "Close")} class="fixed inset-0 z-30 cursor-default" onclick={() => (goalMenuOpen = false)}></button>
                  <div class="absolute right-0 top-full z-40 mt-1 w-60 rounded-xl border border-border bg-card p-3 text-left shadow-lg" role="menu">
                    <label class="text-[11px] font-semibold text-muted-foreground" for="goal-kwh">{L($lang, "Goal bulanan (kWh)", "Monthly goal (kWh)")}</label>
                    <input
                      id="goal-kwh"
                      type="number" inputmode="decimal" min="5" max="10000" step="any" value={goalDraft}
                      oninput={(e) => { goalDraft = e.currentTarget.value; const v = parseFloat(e.currentTarget.value.replace(",", ".")); goalRpDraft = Number.isFinite(v) ? String(Math.round(v * rate)) : ""; }}
                      onkeydown={(e) => { if (e.key === "Enter") void saveGoal(); if (e.key === "Escape") goalMenuOpen = false; }}
                      class="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                    />
                    <label class="mt-2 block text-[11px] font-semibold text-muted-foreground" for="goal-rp">{L($lang, "Goal bulanan (Rp)", "Monthly goal (Rp)")}</label>
                    <input
                      id="goal-rp"
                      type="number" inputmode="numeric" min="0" step="any" value={goalRpDraft}
                      oninput={(e) => { goalRpDraft = e.currentTarget.value; const v = parseFloat(e.currentTarget.value.replace(",", ".")); goalDraft = Number.isFinite(v) ? String(Math.round((v / rate) * 10) / 10) : ""; }}
                      onkeydown={(e) => { if (e.key === "Enter") void saveGoal(); if (e.key === "Escape") goalMenuOpen = false; }}
                      class="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                    />
                    {#if goals?.goalAuto !== false}<div class="mt-1 text-[10px] text-muted-foreground">{L($lang, "Saat ini otomatis dari rata-rata hemat", "Currently auto from savings average")}</div>{/if}
                    <div class="mt-2 flex items-center gap-3">
                      <ActionButton size="sm" icon={saveIcon} labels={{ pending: L($lang, "Menyimpan", "Saving"), success: L($lang, "Tersimpan", "Saved"), error: L($lang, "Coba lagi", "Try again") }} action={saveGoalAction}>{L($lang, "Simpan", "Save")}</ActionButton>
                      {#if goals && !goals.goalAuto}
                        <button type="button" onclick={() => void resetGoal()} class="text-[11px] font-medium text-muted-foreground transition hover:text-foreground">
                          {L($lang, "Kembali otomatis", "Reset to auto")}
                        </button>
                      {/if}
                    </div>
                  </div>
                {/if}
              </div>
            </div>
            <div class="flex flex-1 flex-col pb-2" onclick={(e) => { if ((e.target as HTMLElement).closest("button")) e.stopPropagation(); }}>
              <ActivityRings class="flex h-full flex-col" goals={ringGoals} days={ringDays} locales={$lang === "id" ? "id-ID" : "en-US"} />
            </div>
            <div class="mt-auto grid grid-cols-3 divide-x divide-border/60 border-t border-border/60 pt-3 text-center">
              {#each goalStats as [v, k] (k)}
                <div class="px-1">
                  <div class="stat-num text-sm font-semibold">{v} <span class="text-[10px] font-medium text-muted-foreground">kWh</span></div>
                  <div class="mt-0.5 text-[10px] text-muted-foreground">{k}</div>
                </div>
              {/each}
            </div>
          </div>
        </div>
      </div>

      <!-- ===== kolom kanan ===== -->
      <div class="flex min-w-0 flex-col gap-3">
        <!-- ringkasan hari ini / bulan ini: klik atau otomatis 5 detik berganti -->
        <div
          class="relative overflow-clip rounded-[17px] p-[5px]"
          style="background-color:color-mix(in oklab, #84cc16 50%, #10b981);background-image:repeating-linear-gradient(115deg, color-mix(in oklab, var(--card) 16%, transparent) 0 1px, transparent 1px 7px), linear-gradient(105deg, #84cc16, #10b981);box-shadow:inset 0 1px 0 color-mix(in oklab, var(--card) 40%, transparent), inset 0 0 0 1px color-mix(in oklab, var(--foreground) 10%, transparent)"
        >
          <div
            class="relative flex min-h-[148px] cursor-pointer flex-col rounded-[12px] bg-card p-4 md:p-5"
            style="box-shadow:0 0 0 1px color-mix(in oklab, color-mix(in oklab, #84cc16 60%, var(--foreground)) 26%, transparent)"
            role="button" tabindex="0"
            aria-label={showToday ? L($lang, "Tampilkan ringkasan bulan ini", "Show this month summary") : L($lang, "Tampilkan ringkasan hari ini", "Show today's summary")}
            title={L($lang, "Klik untuk ganti hari/bulan", "Click to toggle day/month")}
            onclick={() => (showToday = !showToday)}
            onkeydown={(e) => toggleKey(e, () => (showToday = !showToday))}
          >
            <div class="flex items-center justify-between gap-2">
              {#key showToday ? "today" : "month"}
                <span class="eyebrow fade-swap flex items-center gap-1.5"><Sparkles class="h-3 w-3" />{showToday ? L($lang, "Ringkasan hari ini", "Today summary") : L($lang, "Ringkasan bulan ini", "This month summary")}</span>
              {/key}
              <span aria-hidden="true" class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted/50 text-muted-foreground">
                <ArrowUpRight class="h-3.5 w-3.5" />
              </span>
            </div>
            <div class="relative mt-3 min-h-[84px]">
              <div aria-hidden={showToday} class={`absolute inset-0 flex flex-col justify-end transition-opacity duration-700 ${showToday ? "pointer-events-none opacity-0" : "opacity-100"}`}>
                <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span class="stat-num text-[36px] font-bold leading-none tracking-tight">{fmtKwh2(monthTotals.hemat)}</span>
                  <span class="text-sm font-medium text-muted-foreground">kWh {L($lang, "dihemat", "saved")}</span>
                </div>
                <div class="mt-1 text-[22px] font-semibold leading-snug text-emerald-600 dark:text-emerald-400">≈ {fmtRp(monthTotals.hemat * rate)}</div>
              </div>
              <div aria-hidden={!showToday} class={`absolute inset-0 flex flex-col justify-end transition-opacity duration-700 ${showToday ? "opacity-100" : "pointer-events-none opacity-0"}`}>
                <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span class="stat-num text-[36px] font-bold leading-none tracking-tight">{fmtKwh2(today.hematKwh)}</span>
                  <span class="text-sm font-medium text-muted-foreground">kWh {L($lang, "dihemat", "saved")}</span>
                </div>
                <div class="mt-1 text-[22px] font-semibold leading-snug text-emerald-600 dark:text-emerald-400">≈ {fmtRp(today.hematKwh * rate)}</div>
              </div>
            </div>
            <p class="mt-auto pt-1 text-[11px] leading-relaxed text-muted-foreground">
              {$lang === "id"
                ? showToday
                  ? `PLTS menutup ${independenceD.toFixed(0)}% kebutuhan listrik hari ini. Sisa ${fmtKwh(today.gridImportKwh)} kWh masih dari PLN.`
                  : `PLTS menutup ${monthTotals.ind.toFixed(0)}% kebutuhan listrik bulan ini. Sisa ${fmtKwh(monthTotals.grid)} kWh masih dari PLN.`
                : showToday
                  ? `Solar covered ${independenceD.toFixed(0)}% of today's demand. ${fmtKwh(today.gridImportKwh)} kWh still came from the grid.`
                  : `Solar covered ${monthTotals.ind.toFixed(0)}% of this month's demand. ${fmtKwh(monthTotals.grid)} kWh still came from the grid.`}
            </p>
          </div>
        </div>

        <!-- perangkat -->
        <div
          class="pb-card flex max-h-[450px] flex-1 cursor-pointer flex-col overflow-hidden"
          role="button" tabindex="0"
          aria-label={`${view.device.name} · ${L($lang, "Pengaturan perangkat", "Device settings")}`}
          onclick={() => setView("devices")}
          onkeydown={(e) => toggleKey(e, () => setView("devices"))}
        >
          {#if view.device.imageUrl}
            <img src={view.device.imageUrl} alt={view.device.name} class="min-h-60 w-full flex-1 object-cover" />
          {:else}
            <div class="grid min-h-60 flex-1 place-items-center" style="background:color-mix(in oklab, var(--foreground) 8%, transparent);color:var(--muted-foreground)">
              <Zap class="h-10 w-10" />
            </div>
          {/if}
          <div class="p-4">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0 truncate text-sm font-semibold">{view.device.name}</div>
              {#if view.device.owner}<div class="shrink-0 text-[11px] text-muted-foreground">{view.device.owner.name}</div>{/if}
            </div>
            {#if view.device.location}<div class="mt-0.5 truncate text-[11px] text-muted-foreground">{view.device.location}</div>{/if}
            <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
              <span>SOC {n ? fmtPct(n.soc) : "-"}</span>
              <span>{L($lang, "Beban", "Load")} {fmtW(loadLive)} W</span>
              <span>{L($lang, "Baterai", "Battery")} {n ? fmtW(Math.abs(n.battW)) : 0} W</span>
            </div>
          </div>
        </div>

        <!-- cuaca saat ini -->
        {#if wxTodayD}
          <div class="relative h-[220px] shrink-0 overflow-hidden rounded-[12px] p-4 text-white" style={`background:${WX_SKY[wxKeyD] ?? WX_SKY.partly}`}>
            <div class="relative z-10 flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-sm font-semibold drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]">{view.device.location || view.device.name}</div>
                <div class="mt-0.5 text-[10.5px] font-medium text-white/85 drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]">
                  {L($lang, "Potensi PV hari ini", "Today PV potential")} · <span class="stat-num font-semibold text-white">{view.sunnyPotentialKwh != null ? `${fmtKwh(view.sunnyPotentialKwh)} kWh` : "–"}</span>
                </div>
              </div>
            </div>
            {#if wxKeyD === "rain" || wxKeyD === "clear" || wxKeyD === "cloudy" || wxKeyD === "partly"}
              <!-- GIF cuaca transparan (12/2026): clear Pixabay, cloudy awan putih, rain Tenor, partly matahari berawan. -->
              <img
                src={wxKeyD === "rain" ? "/weather/rain.gif" : wxKeyD === "clear" ? "/weather/clear.gif" : wxKeyD === "partly" ? "/weather/partly.gif" : "/weather/cloudy.gif"}
                alt="" aria-hidden="true"
                class={`pointer-events-none absolute object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)] ${wxKeyD === "rain" ? "h-44 w-44 right-3 top-6" : wxKeyD === "cloudy" ? "h-36 w-36 right-2 top-3" : "h-36 w-36 right-2 top-8"}`}
              />
            {:else}
              <div aria-hidden="true" class="pointer-events-none absolute right-4 top-8 text-white/90 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
                <WxIcon cond={wxKeyD} size={20} />
              </div>
            {/if}
            <div class="absolute inset-x-4 bottom-4 z-10 flex items-end justify-between gap-3">
              <div>
                <div class="stat-num text-[32px] font-bold leading-none text-white">{wxNowD ? Math.round(wxNowD.tempC) : wxTodayD.tempMaxC}°</div>
              </div>
              <div class="pb-0.5 text-right">
                <div class="text-base font-semibold leading-tight text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">{wxLabel($lang, wxNowD?.condition ?? wxTodayD.condition)}</div>
              </div>
            </div>
          </div>
        {:else}
          <div class="flex h-[220px] shrink-0 flex-col rounded-[12px] border border-border/60 bg-muted/30 p-4">
            <div class="truncate text-sm font-semibold">{view.device.location || view.device.name}</div>
            <div class="flex flex-1 flex-col items-center justify-center gap-2 py-4 text-center text-muted-foreground">
              <CloudOff class="h-6 w-6 opacity-50" />
              <div class="text-[11px]">{L($lang, "Data cuaca tidak tersedia.", "Weather unavailable.")}</div>
            </div>
          </div>
        {/if}

        <!-- ramalan cuaca hari ini per jam -->
        <div class="pb-card p-4">
          {#if view.weatherHourly && view.weatherHourly.length > 0}
            <div class="grid grid-cols-6 gap-0.5 text-center">
              {#each view.weatherHourly.slice(0, 6) as w (w.ts)}
                {@const k = conditionIconKey(w.condition)}
                <div class="flex flex-col items-center gap-1">
                  <span class="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{w.ts.slice(11, 16)}</span>
                  <span style={`color:${WX_COLORS[k]}`}><WxIcon cond={k} size={4.5} /></span>
                  <span class="stat-num text-sm font-bold leading-none">{Math.round(w.tempC)}°</span>
                </div>
              {/each}
            </div>
          {:else}
            <div class="grid grid-cols-6 gap-0.5 text-center">
              {#each view.weather.slice(0, 6) as w (w.day)}
                {@const k = conditionIconKey(w.condition)}
                <div class="flex flex-col items-center gap-1">
                  <span class="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {new Intl.DateTimeFormat($lang === "id" ? "id-ID" : "en-US", { weekday: "short" }).format(new Date(w.day + "T00:00:00"))}
                  </span>
                  <span style={`color:${WX_COLORS[k]}`}><WxIcon cond={k} size={4.5} /></span>
                  <span class="stat-num text-sm font-bold leading-none">{w.tempMaxC}°</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    </div>

    <!-- ===== neraca energi harian (full width) ===== -->
    <div class="pb-card p-4 md:p-5">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="text-energy"><BarChart3 class="h-4 w-4" /></span>
            <h3 class="text-sm font-semibold tracking-tight">{L($lang, "Neraca energi harian", "Daily energy balance")}</h3>
          </div>
          <p class="mt-0.5 text-[11px] text-muted-foreground">{L($lang, "Sumber listrik tiap hari vs beban rumah", "Daily power source vs household load")}</p>
        </div>
        <div class="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span class="flex items-center gap-1.5"><i class="h-2 w-2 rounded-full" style="background:var(--solar)"></i>{L($lang, "PV langsung", "PV direct")}</span>
          <span class="flex items-center gap-1.5"><i class="h-2 w-2 rounded-full" style="background:var(--grid)"></i>{L($lang, "Baterai", "Battery")}</span>
          <span class="flex items-center gap-1.5"><i class="h-2 w-2 rounded-full" style="background:var(--battery)"></i>PLN</span>
          <span class="flex items-center gap-1.5"><i class="h-0.5 w-3 rounded-full" style="background:var(--energy)"></i>{L($lang, "Beban", "Load")}</span>
        </div>
      </div>
      <div class="mt-4">
        <EnergyBalanceChart days={balanceDays} height={260} />
      </div>
    </div>
  </div>
{/if}
