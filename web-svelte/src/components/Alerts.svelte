<script lang="ts">
  import { AlertTriangle, Bell, Check, CheckCheck, Inbox, Info, MonitorSmartphone, OctagonAlert, Send } from "lucide-svelte";
  import { t } from "../lib/i18n";
  import { fmtDateTime, pbGet, pbPost, timeAgo, type Lang } from "../lib/pb";
  import { bumpRefresh, lang as langStore, refreshTick, setSelectedDeviceId, setView } from "../lib/store";
  import { toast } from "../lib/toast";
  import { cn } from "../lib/utils";
  import ButtonGroup from "./ButtonGroup.svelte";
  import SwipeActions from "./SwipeActions.svelte";

  type AlertRow = {
    id: string; deviceId: string; type: string; severity: string; message: string;
    ts: string; readAt: string | null; delivered: boolean; deviceName?: string;
  };
  type Filter = "all" | "unread" | "info" | "warning" | "critical";

  let { lang: langProp }: { lang?: Lang } = $props();
  const lang = $derived(langProp ?? $langStore);

  const SEV_ICON: Record<string, typeof Info> = { critical: OctagonAlert, warning: AlertTriangle, info: Info };

  const TYPE_LABEL: Record<string, { id: string; en: string }> = {
    device_offline: { id: "Perangkat offline", en: "Device offline" },
    offline: { id: "Perangkat offline", en: "Device offline" },
    low_soc: { id: "Baterai lemah", en: "Low battery" },
    high_temp: { id: "Suhu tinggi", en: "High temperature" },
    over_load: { id: "Beban berlebih", en: "Overload" },
    fault: { id: "Gangguan inverter", en: "Inverter fault" },
    warning: { id: "Peringatan inverter", en: "Inverter warning" },
    pv_anomaly: { id: "Produksi PV anomali", en: "PV output anomaly" },
    night_load: { id: "Beban malam tidak biasa", en: "Unusual night load" },
    good_news: { id: "Kabar baik", en: "Good news" },
    subscription: { id: "Langganan", en: "Subscription" },
  };

  function typeLabel(type: string) {
    const entry = TYPE_LABEL[type];
    if (entry) return lang === "id" ? entry.id : entry.en;
    return type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }

  let alerts = $state<AlertRow[] | null>(null);
  let filter = $state<Filter>("all");
  const toggleFilter = (f: Filter) => { filter = filter === f && f !== "all" ? "all" : f; };

  function load() {
    pbGet<{ alerts: AlertRow[] }>("/api/alerts?limit=100").then((d) => (alerts = d.alerts)).catch(() => (alerts = []));
  }
  $effect(() => { $refreshTick; load(); });

  async function markAll() {
    await pbPost("/api/alerts", { action: "readAll" }).catch(() => {});
    toast.success(t(lang, "markAllRead"));
    load();
  }
  async function markOne(id: string) {
    await pbPost("/api/alerts", { action: "read", id }).catch(() => {});
    load();
  }
  async function sendTest() {
    try {
      const r = await pbPost<{ delivered: boolean; reason: string }>("/api/alerts", { action: "test" });
      if (r.delivered) toast.success(t(lang, "testSent"));
      else toast.error(t(lang, "testFailed"));
      load();
    } catch { toast.error("..."); }
  }
  function openDevice(deviceId: string) {
    setSelectedDeviceId(deviceId);
    setView("devices");
    bumpRefresh();
  }

  const filtered = $derived((alerts ?? []).filter((a) =>
    filter === "all" ? true : filter === "unread" ? !a.readAt : a.severity === filter));
  const counts = $derived({
    total: alerts?.length ?? 0,
    unread: (alerts ?? []).filter((a) => !a.readAt).length,
    critical: (alerts ?? []).filter((a) => a.severity === "critical").length,
  });

  const stats = $derived([
    { k: lang === "id" ? "Total peringatan" : "Total alerts", v: counts.total, tone: "var(--battery)", icon: Bell, f: "all" as Filter },
    { k: lang === "id" ? "Belum dibaca" : "Unread", v: counts.unread, tone: "var(--solar)", icon: Inbox, f: "unread" as Filter },
    { k: t(lang, "sevCritical"), v: counts.critical, tone: "var(--destructive)", icon: OctagonAlert, f: "critical" as Filter },
  ]);

</script>

{#snippet iBell()}<Bell class="h-3.5 w-3.5" />{/snippet}
{#snippet iInbox()}<Inbox class="h-3.5 w-3.5" />{/snippet}
{#snippet iInfo()}<Info class="h-3.5 w-3.5" />{/snippet}
{#snippet iWarn()}<AlertTriangle class="h-3.5 w-3.5" />{/snippet}
{#snippet iCrit()}<OctagonAlert class="h-3.5 w-3.5" />{/snippet}
{#snippet iCheckCheck()}<CheckCheck class="h-3.5 w-3.5" />{/snippet}
{#snippet iSend()}<Send class="h-3.5 w-3.5" />{/snippet}
{#snippet iCheck()}<Check class="h-4 w-4" />{/snippet}
{#snippet iMonitor()}<MonitorSmartphone class="h-4 w-4" />{/snippet}

<div class="space-y-4 fade-up">
  <div class="grid gap-3 sm:grid-cols-3">
    {#each stats as s (s.k)}
      {@const Icon = s.icon}
      <button
        type="button"
        aria-pressed={filter === s.f}
        onclick={() => toggleFilter(s.f)}
        class={`pb-card flex items-center gap-3 p-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--solar)] ${filter === s.f ? "ring-1 ring-energy/50" : ""}`}
      >
        <span class="grid h-9 w-9 place-items-center rounded-xl" style={`background: color-mix(in oklab, ${s.tone} 14%, transparent); color: ${s.tone}`}><Icon class="h-4 w-4" /></span>
        <div>
          <div class="stat-num text-xl font-bold leading-none">{s.v}</div>
          <div class="mt-1 text-[10px] uppercase tracking-wider text-muted-foreground">{s.k}</div>
        </div>
      </button>
    {/each}
  </div>

  <div class="sticky top-[var(--stick-offset,72px)] z-50 flex justify-center pointer-events-none isolate">
    <div class="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
      <ButtonGroup label={lang === "id" ? "Filter peringatan" : "Alert filter"} items={[
        { id: "all", label: t(lang, "filterAll"), icon: iBell, active: filter === "all", onClick: () => toggleFilter("all") },
        { id: "unread", label: t(lang, "unread"), icon: iInbox, active: filter === "unread", onClick: () => toggleFilter("unread") },
        { id: "info", label: t(lang, "sevInfo"), icon: iInfo, active: filter === "info", onClick: () => toggleFilter("info") },
        { id: "warning", label: t(lang, "sevWarning"), icon: iWarn, active: filter === "warning", onClick: () => toggleFilter("warning") },
        { id: "critical", label: t(lang, "sevCritical"), icon: iCrit, active: filter === "critical", onClick: () => toggleFilter("critical") },
      ]} />
      <ButtonGroup label={lang === "id" ? "Aksi peringatan" : "Alert actions"} items={[
        { id: "readAll", label: t(lang, "markAllRead"), icon: iCheckCheck, onClick: markAll },
        { id: "test", label: t(lang, "sendTestAlert"), icon: iSend, onClick: sendTest },
      ]} />
    </div>
  </div>

  {#if !alerts}
    <div class="space-y-2">
      {#each [0, 1, 2, 3, 4] as i (i)}<div class="h-16 rounded-xl bg-accent animate-pulse"></div>{/each}
    </div>
  {:else if filtered.length === 0}
    <div class="pb-card grid place-items-center py-20 text-center">
      <Inbox class="h-10 w-10 text-muted-foreground/40" />
      <p class="mt-3 text-sm text-muted-foreground">{t(lang, "noAlerts")}</p>
    </div>
  {:else}
    <div class="pb-card overflow-hidden rounded-[12px]">
      {#each filtered as a (a.id)}
        {@const unread = !a.readAt}
        {@const Icon = SEV_ICON[a.severity] ?? Info}
        {@const tone = a.severity === "critical" ? "var(--destructive)" : a.severity === "warning" ? "var(--solar)" : "var(--battery)"}
        {#snippet metaTime()}<span title={fmtDateTime(a.ts)}>{timeAgo(a.ts)}</span>{/snippet}
        <SwipeActions
          label={`${typeLabel(a.type)} — ${a.deviceName ?? ""}`}
          meta={metaTime}
          leading={unread ? [{ id: "read", label: t(lang, "markRead"), icon: iCheck, tone: "primary", onAction: () => markOne(a.id) }] : []}
          trailing={[{ id: "device", label: lang === "id" ? "Buka perangkat" : "Open device", icon: iMonitor, onAction: () => openDevice(a.deviceId) }]}
        >
          <div class={`flex items-start gap-3 ${unread ? "" : "opacity-60"}`}>
            <div class="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl" style={`background: color-mix(in oklab, ${tone} 14%, transparent); color: ${tone}`}>
              <Icon class="h-4 w-4" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-semibold">{typeLabel(a.type)}</span>
                {#if unread}
                  <span class="inline-flex items-center justify-center rounded-md border border-transparent bg-primary px-2 h-5 rounded-full text-[10px] font-bold text-primary-foreground">{t(lang, "unread")}</span>
                {/if}
                <span class="text-[11px] text-muted-foreground">{a.deviceName}</span>
              </div>
              <p class="mt-1 text-xs text-muted-foreground">{a.message}</p>
              <div class="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                <span class="inline-flex items-center gap-1">
                  <Bell class="h-2.5 w-2.5" />
                  {a.delivered ? t(lang, "telegramDelivered") : t(lang, "telegramSim")}
                </span>
              </div>
            </div>
          </div>
        </SwipeActions>
      {/each}
    </div>
  {/if}
</div>
