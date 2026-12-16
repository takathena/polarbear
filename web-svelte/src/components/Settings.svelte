<script lang="ts">
  import {
    BellRing, Bot, Check, CloudSun, Coins, Copy, Info, KeyRound, Languages, Link2, MapPin,
    Palette, Plus, Save, Search, Send, Server, Share2, SunMedium, Trash2, Unplug, Webhook, Zap,
  } from "lucide-svelte";
  import { get } from "svelte/store";
  import { onMount, untrack } from "svelte";
  import { t, type DictKey } from "../lib/i18n";
  import { fmtDate, fmtRp, pbApiPatch, pbDelete, pbGet, pbPost, type Lang } from "../lib/pb";
  import { bumpRefresh, devices, lang as langStore, session, setLang, setSession } from "../lib/store";
  import { dark, setDark } from "../lib/theme";
  import { toast } from "../lib/toast";
  import { cn } from "../lib/utils";

  // shortcut: ButtonGroup liquid / ActionButton status-morph / shadcn Input/Select/Switch/Tabs
  // diganti segmented-button, tombol biasa + toast, dan native input/select/switch-button
  // berclass sama. Tema "system" diselesaikan ke preferensi OS (theme.ts hanya dark boolean).

  let { lang: langProp }: { lang?: Lang } = $props();
  const lang = $derived(langProp ?? $langStore);

  type GeoResult = { id: number; name: string; lat: number; lon: number; label: string };
  type Prefs = { morningOn: boolean; pvAnomalyOn: boolean; nightLoadOn: boolean; batteryOn: boolean; goodNewsOn: boolean; linkedTelegram: boolean };
  type TgStatus = { linked: boolean; chatId: string | null; linkedAt: string | null; pendingCode: string | null; pendingExpiresAt: string | null; botConfigured: boolean };
  type ApiKeyRow = { id: string; name: string; prefix: string; deviceIds: string; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string };
  type WebhookRow = { id: string; url: string; events: string; active: boolean; createdAt: string };
  type ShareRow = { id: string; token: string; deviceId: string; label: string | null; expiresAt: string | null; revokedAt: string | null; createdAt: string };

  const EVENT_KEYS: { id: string; key: DictKey }[] = [
    { id: "fault", key: "evFault" }, { id: "warning", key: "evWarning" },
    { id: "offline", key: "evOffline" }, { id: "low_soc", key: "evLowSoc" },
    { id: "high_temp", key: "evHighTemp" }, { id: "over_load", key: "evOverLoad" },
  ];
  const RULE_LABELS: { key: "morningOn" | "pvAnomalyOn" | "nightLoadOn" | "batteryOn" | "goodNewsOn"; id: string; en: string }[] = [
    { key: "morningOn", id: "Selamat pagi (prediksi harian, 07:30)", en: "Good morning (daily forecast, 07:30)" },
    { key: "pvAnomalyOn", id: "PV turun tidak wajar vs cuaca serupa", en: "PV unusually low vs similar weather" },
    { key: "nightLoadOn", id: "Beban malam tidak biasa", en: "Unusual night-time load" },
    { key: "batteryOn", id: "Baterai sering terkeringkatan", en: "Battery hitting low threshold often" },
    { key: "goodNewsOn", id: "Kabar bagus (target tercapai)", en: "Good news (goal reached)" },
  ];

  const initialSession = get(session);
  const isOwner = $derived($session?.role === "admin");
  const myDevices = $derived($devices.filter((d) => isOwner || d.owner?.id === $session?.id));

  let rate = $state(String(initialSession?.rateRpPerKwh ?? 1444.7));
  let tgEnabled = $state(initialSession?.telegramEnabled ?? false);
  let botToken = $state(initialSession?.botToken ?? "");
  let chatId = $state(initialSession?.chatId ?? "");
  let events = $state<string[]>(initialSession?.telegramEvents?.split(",") ?? ["fault", "offline", "low_soc"]);
  let savingTg = $state(false);

  let pwOld = $state("");
  let pwNew = $state("");
  let pwBusy = $state(false);

  let locDeviceId = $state("");
  let geoQ = $state("");
  let geoResults = $state<GeoResult[]>([]);
  let geoBusy = $state(false);
  let mapOpen = $state(false);
  let mapPick = $state<{ lat: number; lon: number; label: string } | null>(null);
  let mapDiv: HTMLDivElement | null = $state(null);
  let mapInst: { remove: () => void } | null = null;

  let thresholds = $state({ clearMaxPct: 30, rainMinPct: 70 });
  let serverUrl = $state("");
  let admBot = $state("");
  let admChat = $state("");

  let activeChip = $state("set-tampilan");
  let themeMode = $state<"light" | "dark" | "system">(get(dark) ? "dark" : "light");

  let tab = $state<"telegram" | "notif" | "share" | "api">("telegram");
  let prefs = $state<Prefs | null>(null);
  let tg = $state<TgStatus | null>(null);
  let sim = $state("");
  let simReply = $state<string | null>(null);
  let keys = $state<ApiKeyRow[]>([]);
  let newKey = $state<string | null>(null);
  let keyName = $state("");
  let hooks = $state<WebhookRow[]>([]);
  let hookUrl = $state("");
  let hookSecret = $state<string | null>(null);
  let shares = $state<ShareRow[]>([]);
  let shareDev = $state("none");
  let shareDays = $state("7");
  let lastShare = $state<string | null>(null);

  const L = (id: string, en: string) => (lang === "id" ? id : en);

  function loadIntegrations() {
    pbGet<Prefs>("/api/notification-prefs").then((v) => (prefs = v)).catch(() => {});
    pbGet<TgStatus>("/api/telegram/link").then((v) => (tg = v)).catch(() => {});
    pbGet<{ keys: ApiKeyRow[] }>("/api/api-keys").then((d) => (keys = d.keys)).catch(() => {});
    pbGet<{ webhooks: WebhookRow[] }>("/api/webhooks").then((d) => (hooks = d.webhooks)).catch(() => {});
    pbGet<{ links: ShareRow[] }>("/api/share-links").then((d) => (shares = d.links)).catch(() => {});
  }

  onMount(() => {
    pbGet<{
      appSettings: Record<string, string>;
      locations: { id: string; name: string; lat: number | null; lon: number | null; location: string | null }[];
    }>("/api/meta").then((m) => {
      if (m.appSettings.weather_thresholds) thresholds = JSON.parse(m.appSettings.weather_thresholds);
      if (m.appSettings.server_url) serverUrl = m.appSettings.server_url;
      if (m.locations?.length && !locDeviceId) locDeviceId = m.locations[0].id;
    }).catch(() => {});
    loadIntegrations();

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMq = () => { if (themeMode === "system") setDark(mq.matches); };
    mq.addEventListener("change", onMq);

    const obs = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) activeChip = e.target.id; }, { rootMargin: "-15% 0px -78% 0px" });
    ["set-tampilan", "set-akun", "set-password", "set-telegram", "set-integrasi", "set-lokasi", "set-formula", "set-server", "set-about"].forEach((id) => { const el = document.getElementById(id); if (el) obs.observe(el); });

    return () => { mq.removeEventListener("change", onMq); obs.disconnect(); };
  });

  $effect(() => {
    const s = $session;
    if (s) {
      rate = String(s.rateRpPerKwh);
      tgEnabled = s.telegramEnabled;
      events = (s.telegramEvents || "fault,offline,low_soc").split(",");
    }
  });

  // Pemilih titik peta (Leaflet CDN + tile OSM, tanpa dependensi build): klik → koordinat → /api/device-location.
  $effect(() => {
    if (!mapOpen) return;
    let cancelled = false;
    const centerDev = untrack(() => $devices.find((d) => d.id === locDeviceId));
    const cLat = centerDev?.lat ?? -2.5;
    const cLon = centerDev?.lon ?? 118;
    const init = () => {
      const Leaf = (window as unknown as { L: any }).L;
      const el = mapDiv;
      if (!Leaf || !el || cancelled) return;
      mapInst?.remove();
      const map = Leaf.map(el).setView([cLat, cLon], centerDev?.lat != null ? 12 : 5);
      Leaf.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      const marker = Leaf.marker([cLat, cLon]).addTo(map);
      map.on("click", async (e: { latlng: { lat: number; lng: number } }) => {
        const { lat, lng } = e.latlng;
        marker.setLatLng([lat, lng]);
        mapPick = { lat, lon: lng, label: `${lat.toFixed(4)}, ${lng.toFixed(4)}` };
        try {
          const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=id`, { headers: { Accept: "application/json" } });
          const j = await r.json();
          const label = typeof j?.display_name === "string" ? j.display_name.split(", ").slice(0, 3).join(", ") : "";
          if (!cancelled && label) mapPick = { lat, lon: lng, label };
        } catch { /* label koordinat tetap dipakai */ }
      });
      mapInst = map;
      setTimeout(() => map.invalidateSize(), 60);
    };
    const Lany = (window as unknown as { L?: unknown }).L;
    if (Lany) { init(); }
    else {
      const link = document.createElement("link");
      link.rel = "stylesheet"; link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      document.head.appendChild(link);
      const sc = document.createElement("script");
      sc.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
      sc.onload = init;
      document.head.appendChild(sc);
    }
    return () => { cancelled = true; mapInst?.remove(); mapInst = null; };
  });

  async function changePassword(): Promise<boolean> {
    if (!pwOld || pwNew.length < 8) { toast.error(t(lang, "pwFail")); return false; }
    pwBusy = true;
    try {
      await pbPost("/api/me/password", { oldPassword: pwOld, newPassword: pwNew });
      toast.success(t(lang, "pwOk"));
      pwOld = ""; pwNew = "";
      return true;
    } catch { toast.error(t(lang, "pwFail")); return false; }
    finally { pwBusy = false; }
  }

  async function saveMe(patch: Record<string, unknown>, okMsg?: string): Promise<boolean> {
    try {
      const r = await pbApiPatch<{ user: NonNullable<typeof $session> }>("/api/me", patch);
      setSession(r.user);
      if (okMsg) toast.success(okMsg);
      bumpRefresh();
      return true;
    } catch { toast.error("Failed"); return false; }
  }

  async function testTelegram() {
    try {
      const r = await pbPost<{ delivered: boolean; reason: string }>("/api/alerts", { action: "test" });
      if (r.delivered) toast.success(t(lang, "testSent"));
      else toast.error(t(lang, "testFailed") + ` (${r.reason})`);
    } catch { toast.error("Failed"); }
  }

  async function searchGeo() {
    if (!geoQ || geoQ.length < 2) return;
    geoBusy = true;
    try {
      const r = await pbGet<{ results: GeoResult[] }>(`/api/geocode?q=${encodeURIComponent(geoQ)}`);
      geoResults = r.results;
    } catch { geoResults = []; }
    geoBusy = false;
  }

  async function applyLoc(g: GeoResult) {
    try {
      const r = await pbPost<{ weatherUpdated: boolean }>("/api/device-location", {
        deviceId: locDeviceId, label: g.label, lat: g.lat, lon: g.lon,
      });
      toast.success(t(lang, "locApplied") + (r.weatherUpdated ? "" : " (fetch ulang menyusul)"));
      bumpRefresh();
    } catch { toast.error("Failed"); }
  }

  async function saveAdmin(): Promise<boolean> {
    try {
      await pbPost("/api/admin", {
        action: "update-settings", serverUrl,
        weatherThresholds: thresholds,
        adminTelegram: { botToken: admBot, chatId: admChat },
      });
      toast.success(t(lang, "saved"));
      return true;
    } catch { toast.error("Failed"); return false; }
  }

  function toggleEvent(ev: string) {
    events = events.includes(ev) ? events.filter((x) => x !== ev) : [...events, ev];
  }

  async function copyText(txt: string, msg?: string) {
    try {
      await navigator.clipboard.writeText(txt);
      toast.success(msg ?? (lang === "id" ? "Disalin" : "Copied"));
    } catch {}
  }

  async function togglePref(key: (typeof RULE_LABELS)[number]["key"]) {
    if (!prefs) return;
    const next = { ...prefs, [key]: !prefs[key] } as Prefs;
    prefs = next;
    await pbPost("/api/notification-prefs", { [key]: next[key] }).catch(() => toast.error(L("Gagal menyimpan", "Save failed")));
  }

  async function genKey() {
    try {
      const r = await pbPost<{ key: string }>("/api/api-keys", { name: keyName || "API key", expiresInDays: 365 });
      newKey = r.key; keyName = ""; loadIntegrations(); bumpRefresh();
    } catch { toast.error(L("Gagal membuat kunci", "Failed to create key")); }
  }

  async function createHook() {
    try {
      const r = await pbPost<{ secret: string }>("/api/webhooks", { url: hookUrl });
      hookSecret = r.secret; hookUrl = ""; loadIntegrations();
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  }

  async function createShare() {
    if (shareDev === "none") return;
    try {
      const r = await pbPost<{ url: string }>("/api/share-links", { deviceId: shareDev, expiresInDays: Number(shareDays) || 0, label: "tautan bagikan" });
      lastShare = `${window.location.origin}${r.url}`;
      loadIntegrations();
    } catch { toast.error(L("Gagal membuat tautan", "Failed to create link")); }
  }

  function applyTheme(m: "light" | "dark" | "system") {
    themeMode = m;
    if (m === "system") setDark(window.matchMedia("(prefers-color-scheme: dark)").matches);
    else setDark(m === "dark");
  }

  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const chips = $derived([
    { id: "set-tampilan", label: t(lang, "appearance"), icon: Palette },
    { id: "set-akun", label: t(lang, "myAccount"), icon: Coins },
    { id: "set-password", label: t(lang, "pwTitle"), icon: KeyRound },
    { id: "set-telegram", label: t(lang, "telegramUserCfg"), icon: Bot },
    { id: "set-integrasi", label: lang === "id" ? "Integrasi" : "Integrations", icon: Link2 },
    { id: "set-lokasi", label: t(lang, "weatherLocTitle"), icon: MapPin },
    { id: "set-formula", label: t(lang, "formulaSection"), icon: Zap },
    ...(isOwner ? [{ id: "set-server", label: t(lang, "serverCfg"), icon: Server }] : []),
    { id: "set-about", label: t(lang, "about"), icon: Info },
  ]);

  const inputCls = "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-sm shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive";
  const btnBase = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive";
  const btnP = (extra = "") => cn(btnBase, "bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)] h-9 px-4 py-1.5 has-[>svg]:px-3.5", extra);
  const btnO = (extra = "") => cn(btnBase, "border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white h-9 px-4 py-1.5 has-[>svg]:px-3.5", extra);
  const btnSmP = (extra = "") => cn(btnBase, "bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)] h-8 gap-1.5 px-3 has-[>svg]:px-2.5", extra);
  const btnSmO = (extra = "") => cn(btnBase, "border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white h-8 gap-1.5 px-3 has-[>svg]:px-2.5", extra);
  const btnGhost = (extra = "") => cn(btnBase, "rounded-[4px] hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06] h-9 px-4 py-1.5 has-[>svg]:px-3.5", extra);
  const iconBtn = "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-3.5";
  const badgeOutline = (extra = "") => cn("inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none overflow-hidden text-foreground hover:bg-accent border-border", extra);
  const cardCls = "bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm rounded-[12px] scroll-mt-[calc(var(--stick-offset,72px)+52px)]";
  const cardHeadCls = "grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 pb-3";
  const cardTitleCls = "leading-none font-semibold text-sm flex items-center gap-2";
  const segWrap = "relative isolate inline-flex max-w-full shrink-0 select-none flex-row items-center rounded-full p-0.5 bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)]";
  const segBtn = (active: boolean, extra = "") => cn(
    "relative z-10 inline-flex items-center justify-center whitespace-nowrap font-medium cursor-pointer rounded-full h-8 px-[9px] text-[13px] gap-1.5 [&_svg]:shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-[background-color,color,box-shadow,opacity,scale] duration-200 active:scale-[0.97] motion-reduce:active:scale-100",
    active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-accent/60",
    extra,
  );
  const tabBtn = (active: boolean) => cn(
    "rounded-full text-xs h-7 px-3 inline-flex cursor-pointer items-center justify-center gap-1 font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
    active ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground",
  );
</script>

{#snippet sw(on: boolean, label: string, fn: () => void)}
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    onclick={fn}
    class={cn(
      "peer inline-flex h-[1.15rem] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
      on ? "bg-primary" : "bg-input dark:bg-input/80",
    )}
  >
    <span class={cn(
      "pointer-events-none block size-4 rounded-full ring-0 transition-transform",
      on ? "bg-background dark:bg-primary-foreground translate-x-[calc(100%-2px)]" : "bg-background dark:bg-foreground translate-x-0",
    )}></span>
  </button>
{/snippet}

<div class="space-y-4">
  <div class="sticky top-[var(--stick-offset,72px)] z-50 flex justify-center pointer-events-none isolate">
    <div class="pointer-events-auto max-w-full overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div class={cn(segWrap, "[&>button]:h-9 [&>button]:text-sm")} role="group" aria-label="Sections">
        {#each chips as c (c.id)}
          {@const Icon = c.icon}
          <button type="button" aria-pressed={activeChip === c.id} onclick={() => jump(c.id)} class={segBtn(activeChip === c.id, "h-9 text-sm px-3.5")}>
            <Icon class="h-3.5 w-3.5" />{c.label}
          </button>
        {/each}
      </div>
    </div>
  </div>

  <div class="grid items-start gap-4 xl:grid-cols-2">
    <div id="set-tampilan" data-slot="card" class={cardCls}>
      <div class={cardHeadCls}><h3 class={cardTitleCls}><Palette class="h-4 w-4" />{t(lang, "appearance")}</h3></div>
      <div class="px-6 space-y-4">
        <div class="flex items-center justify-between">
          <span class="text-sm flex items-center gap-2"><SunMedium class="h-4 w-4 text-muted-foreground" />{t(lang, "theme")}</span>
          <div class={segWrap} role="group" aria-label={t(lang, "theme")}>
            <button type="button" aria-pressed={themeMode === "light"} onclick={() => applyTheme("light")} class={segBtn(themeMode === "light")}>{t(lang, "themeLight")}</button>
            <button type="button" aria-pressed={themeMode === "dark"} onclick={() => applyTheme("dark")} class={segBtn(themeMode === "dark")}>{t(lang, "themeDark")}</button>
            <button type="button" aria-pressed={themeMode === "system"} onclick={() => applyTheme("system")} class={segBtn(themeMode === "system")}>{t(lang, "themeSystem")}</button>
          </div>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-sm flex items-center gap-2"><Languages class="h-4 w-4 text-muted-foreground" />{t(lang, "language")}</span>
          <div class={segWrap} role="group" aria-label={t(lang, "language")}>
            <button type="button" aria-pressed={lang === "id"} onclick={() => setLang("id")} class={segBtn(lang === "id")}>ID</button>
            <button type="button" aria-pressed={lang === "en"} onclick={() => setLang("en")} class={segBtn(lang === "en")}>EN</button>
          </div>
        </div>
      </div>
    </div>

    <div id="set-akun" data-slot="card" class={cardCls}>
      <div class={cardHeadCls}>
        <h3 class={cardTitleCls}><Coins class="h-4 w-4" />{t(lang, "myAccount")}</h3>
      </div>
      <div class="px-6 space-y-3">
        <div class="flex items-center gap-3 flex-wrap">
          <span class="text-sm text-muted-foreground">{$session?.email}</span>
          <span class={badgeOutline("rounded-full text-[10px] capitalize")}>{$session?.role}</span>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-sm flex-1">{t(lang, "tariffEditable")}</span>
          <input class={cn(inputCls, "w-32 rounded-full h-9 text-right")} bind:value={rate} inputmode="decimal" />
          <span class="text-sm text-muted-foreground">Rp/kWh · {fmtRp(Number(rate) || 0)}</span>
          <button type="button" onclick={() => void saveMe({ rateRpPerKwh: Number(rate) || 0 }, t(lang, "saved"))} class={btnSmP("rounded-full")}><Save class="h-3.5 w-3.5" />{t(lang, "save")}</button>
        </div>
        <p class="text-[11px] text-muted-foreground">{t(lang, "tariffNote")}</p>
      </div>
    </div>
  </div>

  <div class="grid items-start gap-4 xl:grid-cols-2">
    <div id="set-password" data-slot="card" class={cardCls}>
      <div class={cardHeadCls}>
        <h3 class={cardTitleCls}><KeyRound class="h-4 w-4" />{t(lang, "pwTitle")}</h3>
        <p class="text-xs text-muted-foreground">{t(lang, "pwSub")}</p>
      </div>
      <div class="px-6 space-y-3">
        <div class="grid sm:grid-cols-2 gap-3">
          <label class="text-xs space-y-1.5 block">
            <span class="text-muted-foreground">{t(lang, "pwOld")}</span>
            <input class={cn(inputCls, "rounded-xl h-9")} type="password" autocomplete="current-password" bind:value={pwOld} />
          </label>
          <label class="text-xs space-y-1.5 block">
            <span class="text-muted-foreground">{t(lang, "pwNew")}</span>
            <input class={cn(inputCls, "rounded-xl h-9")} type="password" autocomplete="new-password" bind:value={pwNew} />
          </label>
        </div>
        <button type="button" disabled={pwBusy || !pwOld || pwNew.length < 8} onclick={async () => { await changePassword(); }} class={btnSmP("rounded-full")}><Save class="h-3.5 w-3.5" />{t(lang, "pwBtn")}</button>
      </div>
    </div>

    <div id="set-telegram" data-slot="card" class={cardCls}>
      <div class={cardHeadCls}>
        <h3 class={cardTitleCls}><Bot class="h-4 w-4" />{t(lang, "telegramUserCfg")}</h3>
        <p class="text-xs text-muted-foreground">{t(lang, "telegramUserSub")}</p>
      </div>
      <div class="px-6 space-y-3">
        <label class="text-xs space-y-1.5 block">
          <span class="text-muted-foreground">{t(lang, "botTokenLabel")}</span>
          <input class={cn(inputCls, "rounded-xl h-9 font-mono text-xs")} type="password" placeholder="123456:ABC-DEF…" bind:value={botToken} onblur={(e) => (botToken = e.currentTarget.value.trim())} />
        </label>
        <label class="text-xs space-y-1.5 block">
          <span class="text-muted-foreground">{t(lang, "chatIdLabel")}</span>
          <input class={cn(inputCls, "rounded-xl h-9 font-mono text-xs")} placeholder="123456789 / @nama_channel" bind:value={chatId} onblur={(e) => (chatId = e.currentTarget.value.trim())} />
        </label>
        <div class="flex items-center justify-between">
          <span class="text-sm">{t(lang, "eventsLabel")}</span>
          <div class="flex flex-wrap gap-1.5 justify-end">
            {#each EVENT_KEYS as e (e.id)}
              <button type="button" aria-pressed={events.includes(e.id)} onclick={() => toggleEvent(e.id)} class={`rounded-full border px-2.5 py-1 text-[10px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${events.includes(e.id) ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}>
                {t(lang, e.key)}
              </button>
            {/each}
          </div>
        </div>
        <div class="flex items-center justify-between">
          {@render sw(tgEnabled, t(lang, "telegramUserCfg"), () => (tgEnabled = !tgEnabled))}
          <div class="flex gap-2">
            <button type="button" onclick={() => void testTelegram()} class={btnSmO("rounded-full text-xs")}><Send class="h-3 w-3 mr-1" />{t(lang, "testSendBtn")}</button>
            <button
              type="button"
              disabled={savingTg}
              onclick={async () => {
                savingTg = true;
                try { await saveMe({ botToken, chatId, telegramEnabled: tgEnabled, telegramEvents: events.join(",") }, t(lang, "saved")); }
                finally { savingTg = false; }
              }}
              class={btnSmP("rounded-full")}
            ><Save class="h-3.5 w-3.5" />{t(lang, "save")}</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div id="set-integrasi" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    <div class="space-y-4">
      <div class="space-y-4">
        <div role="tablist" aria-label={lang === "id" ? "Integrasi" : "Integrations"} class="rounded-full bg-muted/50 h-9 flex-wrap inline-flex items-center gap-1 p-1">
          <button type="button" role="tab" aria-selected={tab === "telegram"} onclick={() => (tab = "telegram")} class={tabBtn(tab === "telegram")}>Telegram</button>
          <button type="button" role="tab" aria-selected={tab === "notif"} onclick={() => (tab = "notif")} class={tabBtn(tab === "notif")}><BellRing class="h-3 w-3 mr-1" />{L("Notifikasi Pintar", "Smart Alerts")}</button>
          <button type="button" role="tab" aria-selected={tab === "share"} onclick={() => (tab = "share")} class={tabBtn(tab === "share")}><Share2 class="h-3 w-3 mr-1" />{L("Share Link", "Share Link")}</button>
          <button type="button" role="tab" aria-selected={tab === "api"} onclick={() => (tab = "api")} class={tabBtn(tab === "api")}><KeyRound class="h-3 w-3 mr-1" />API & Webhook</button>
        </div>

        {#if tab === "telegram"}
          <div data-slot="card" class={cn(cardCls, "scroll-mt-auto")}>
            <div class={cn(cardHeadCls, "pb-2")}><h3 class={cardTitleCls}><Send class="h-4 w-4" /> {L("Hubungkan Telegram", "Connect Telegram")}</h3></div>
            <div class="px-6 space-y-3">
              {#if !tg}
                <div class="h-24 rounded-xl bg-accent animate-pulse"></div>
              {:else if tg.linked}
                <div class="space-y-2">
                  <span class={badgeOutline("text-foreground dark:text-foreground")}>✓ {L("Tersambung", "Connected")} — chat {tg.chatId}</span>
                  <p class="text-xs text-muted-foreground">{L("Chat ini menerima kabar inverter dan bisa menjawab perintah: hari ini · bulan ini · streak · status · langganan · bantuan.", "This chat receives device updates and answers commands: hari ini · bulan ini · streak · status · langganan · bantuan.")}</p>
                  <div class="flex flex-wrap gap-2">
                    <input class={cn(inputCls, "rounded-xl h-9 w-64")} placeholder={L("Coba perintah: hari ini", "Try a command: hari ini")} bind:value={sim} />
                    <button type="button" class={btnSmO("h-9 rounded-xl")} onclick={async () => {
                      try {
                        const r = await pbPost<{ reply: string }>("/api/telegram/simulate", { text: sim });
                        simReply = r.reply;
                      } catch { toast.error("Gagal"); }
                    }}>{L("Uji jawaban bot", "Test bot reply")}</button>
                    <button type="button" class={btnGhost("h-9 rounded-xl text-foreground")} onclick={async () => {
                      await pbDelete("/api/telegram/link").catch(() => {});
                      loadIntegrations(); toast.success(L("Terputus", "Disconnected"));
                    }}><Unplug class="h-3.5 w-3.5" /> {L("Putuskan", "Disconnect")}</button>
                  </div>
                  {#if simReply}<pre class="whitespace-pre-wrap rounded-xl border border-border bg-muted/40 p-3 text-xs">{simReply}</pre>{/if}
                </div>
              {:else}
                <div class="space-y-3">
                  <p class="text-xs text-muted-foreground">{L("Kirim perintah /start di bawah ini ke bot Telegram milikmu (yang bot token-nya diatur di Pengaturan), maka chat itu akan tersambung ke akunmu.", "Send the /start command below to your own Telegram bot (the one whose bot token is set in Settings) to link this account.")}</p>
                  <div class="flex items-center gap-2">
                    <button type="button" class={btnSmP("rounded-xl h-9")} onclick={async () => {
                      try { await pbPost("/api/telegram/link", {}); loadIntegrations(); } catch { toast.error("Gagal"); }
                    }}><Link2 class="h-3.5 w-3.5" /> {L("Buat kode penghubung", "Create link code")}</button>
                    {#if tg.pendingCode}
                      <div class="flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-1.5">
                        <code class="font-mono text-sm font-bold">{tg.pendingCode}</code>
                        <button type="button" aria-label={L("Perintah disalin", "Command copied")} class={iconBtn} onclick={() => void copyText(`/start ${tg.pendingCode}`, L("Perintah disalin", "Command copied"))}><Copy class="h-3 w-3" /></button>
                      </div>
                    {/if}
                    {#if tg.pendingCode}<span class="text-[11px] text-muted-foreground">{L("berlaku 15 menit", "valid for 15 minutes")}</span>{/if}
                  </div>
                  {#if !tg.botConfigured}<p class="text-[11px] text-foreground">{L("Catatan: atur dulu Bot Token di menu Pengaturan, lalu buat kode.", "Note: set your Bot Token in Settings first, then create the code.")}</p>{/if}
                </div>
              {/if}
            </div>
          </div>
        {:else if tab === "notif"}
          <div data-slot="card" class={cardCls}>
            <div class={cn(cardHeadCls, "pb-2")}><h3 class={cardTitleCls}><BellRing class="h-4 w-4" /> {L("Preferensi Notifikasi Pintar", "Smart Notification Preferences")}</h3></div>
            <div class="px-6 space-y-2">
              <p class="text-xs text-muted-foreground">{L("Setiap aturan maksimal 1 pesan per hari — anti-banjir pesan.", "Each rule sends at most 1 message per day — anti-spam.")}</p>
              {#if !prefs}
                <div class="h-24 rounded-xl bg-accent animate-pulse"></div>
              {:else}
                {#each RULE_LABELS as r (r.key)}
                  <div class="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5">
                    <span class="text-sm">{lang === "id" ? r.id : r.en}</span>
                    {@render sw(Boolean(prefs[r.key]), lang === "id" ? r.id : r.en, () => void togglePref(r.key))}
                  </div>
                {/each}
              {/if}
            </div>
          </div>
        {:else if tab === "share"}
          <div data-slot="card" class={cardCls}>
            <div class={cn(cardHeadCls, "pb-2")}><h3 class={cardTitleCls}><Share2 class="h-4 w-4" /> {L("Tautan Baca-Saja", "Read-only Links")}</h3></div>
            <div class="px-6 space-y-3">
              <div class="flex flex-wrap gap-2">
                <select class={cn(inputCls, "w-52 rounded-xl text-xs")} bind:value={shareDev} aria-label={L("Pilih perangkat", "Select device")}>
                  <option value="none">{L("Pilih perangkat", "Select device")}</option>
                  {#each myDevices as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
                </select>
                <select class={cn(inputCls, "w-28 rounded-xl text-xs")} bind:value={shareDays} aria-label={L("Masa berlaku tautan", "Link expiry")}>
                  <option value="1">1 {L("hari", "day")}</option>
                  <option value="7">7 {L("hari", "days")}</option>
                  <option value="30">30 {L("hari", "days")}</option>
                  <option value="0">{L("tanpa batas", "no expiry")}</option>
                </select>
                <button type="button" class={btnSmP("h-9 rounded-xl")} disabled={shareDev === "none"} onclick={() => void createShare()}><Plus class="h-3.5 w-3.5" /> {L("Buat tautan", "Create link")}</button>
              </div>
              {#if lastShare}
                <div class="flex items-center gap-2 rounded-xl border border-foreground/30 bg-muted/40 px-3 py-2">
                  <code class="flex-1 text-xs break-all">{lastShare}</code>
                  <button type="button" aria-label="Salin" class={iconBtn} onclick={() => void copyText(lastShare ?? "")}><Copy class="h-3 w-3" /></button>
                </div>
              {/if}
              <div class="space-y-1.5">
                {#each shares as s (s.id)}
                  <div class="flex items-center justify-between gap-2 text-sm border-b border-border/60 pb-1.5 last:border-0">
                    <span class="truncate font-mono text-xs">/share/{s.token.slice(0, 12)}… {s.label ? `· ${s.label}` : ""}</span>
                    <span class="flex items-center gap-2 text-[11px] text-muted-foreground">
                      {s.expiresAt ? fmtDate(s.expiresAt) : L("tanpa batas", "no expiry")}
                      {#if s.revokedAt}
                        <span class={badgeOutline()}>{L("dicabut", "revoked")}</span>
                      {:else}
                        <button type="button" aria-label={L("Cabut tautan", "Revoke link")} class={btnSmO("h-7 rounded-full px-2 text-foreground")} onclick={async () => { await pbPost("/api/share-links", { action: "revoke", id: s.id }); loadIntegrations(); }}><Trash2 class="h-3 w-3" /></button>
                      {/if}
                    </span>
                  </div>
                {/each}
                {#if shares.length === 0}<p class="text-xs text-muted-foreground">{L("Belum ada tautan.", "No links yet.")}</p>{/if}
              </div>
            </div>
          </div>
        {:else}
          <div class="space-y-4">
            <div data-slot="card" class={cardCls}>
              <div class={cn(cardHeadCls, "pb-2")}><h3 class={cardTitleCls}><KeyRound class="h-4 w-4" /> API Key {L("(baca-saja)", "(read-only)")}</h3></div>
              <div class="px-6 space-y-3">
                <p class="text-xs text-muted-foreground">
                  GET /api/v1/status?deviceId=… · /api/v1/daily · /api/v1/readings — header <code class="font-mono">X-API-Key</code>, {L("batas 60 permintaan/menit", "rate limit 60 req/min")}
                </p>
                <div class="flex gap-2">
                  <input class={cn(inputCls, "rounded-xl h-9 w-56")} placeholder={L("Nama kunci", "Key name")} bind:value={keyName} />
                  <button type="button" class={btnSmP("h-9 rounded-xl")} onclick={() => void genKey()}><Plus class="h-3.5 w-3.5" /> {L("Buat kunci", "Create key")}</button>
                </div>
                {#if newKey}
                  <div class="space-y-1 rounded-xl border border-foreground/30 bg-muted/40 p-3">
                    <div class="text-[11px] font-semibold text-foreground">{L("TAMPIL SEKALI — salin sekarang:", "SHOWN ONCE — copy now:")}</div>
                    <div class="flex items-center gap-2">
                      <code class="flex-1 font-mono text-xs break-all">{newKey}</code>
                      <button type="button" aria-label="Salin" class={iconBtn} onclick={() => void copyText(newKey ?? "")}><Copy class="h-3 w-3" /></button>
                      <button type="button" aria-label={L("Selesai", "Done")} class={iconBtn} onclick={() => (newKey = null)}><Check class="h-3 w-3" /></button>
                    </div>
                  </div>
                {/if}
                <div class="space-y-1.5">
                  {#each keys as k (k.id)}
                    <div class="flex items-center justify-between gap-2 text-sm border-b border-border/60 pb-1.5 last:border-0">
                      <span class="flex items-center gap-2">
                        <span class="font-mono text-xs">{k.prefix}…</span>
                        <span class="text-xs text-muted-foreground">{k.name}</span>
                      </span>
                      <span class="flex items-center gap-2 text-[11px] text-muted-foreground">
                        {k.lastUsedAt ? L(`terakhir dipakai ${fmtDate(k.lastUsedAt)}`, `last used ${fmtDate(k.lastUsedAt)}`) : L("belum dipakai", "never used")}
                        {#if k.revokedAt}
                          <span class={badgeOutline()}>{L("dicabut", "revoked")}</span>
                        {:else}
                          <button type="button" aria-label={L("Cabut kunci", "Revoke key")} class={btnSmO("h-7 rounded-full px-2 text-foreground")} onclick={async () => { await pbPost("/api/api-keys", { action: "revoke", id: k.id }); loadIntegrations(); }}><Trash2 class="h-3 w-3" /></button>
                        {/if}
                      </span>
                    </div>
                  {/each}
                </div>
              </div>
            </div>

            <div data-slot="card" class={cardCls}>
              <div class={cn(cardHeadCls, "pb-2")}><h3 class={cardTitleCls}><Webhook class="h-4 w-4" /> Webhook</h3></div>
              <div class="px-6 space-y-3">
                <p class="text-xs text-muted-foreground">
                  {L("Kejadian: device_offline · subscription_expired · daily_goal. Kiriman ditandatangani HMAC-SHA256 di header X-PolarBear-Signature.", "Events: device_offline · subscription_expired · daily_goal. Deliveries are signed with HMAC-SHA256 in the X-PolarBear-Signature header.")}
                </p>
                <div class="flex gap-2">
                  <input class={cn(inputCls, "rounded-xl h-9 flex-1")} placeholder="https://app-lain.example.com/hook" bind:value={hookUrl} />
                  <button type="button" class={btnSmP("h-9 rounded-xl")} disabled={!/^https?:\/\//.test(hookUrl)} onclick={() => void createHook()}><Plus class="h-3.5 w-3.5" /> {L("Daftarkan", "Register")}</button>
                </div>
                {#if hookSecret}
                  <div class="space-y-1 rounded-xl border border-foreground/30 bg-muted/40 p-3">
                    <div class="text-[11px] font-semibold text-foreground">{L("SECRET VERIFIKASI (simpan):", "VERIFICATION SECRET (save it):")}</div>
                    <code class="block font-mono text-xs break-all">{hookSecret}</code>
                    <button type="button" class={btnSmO("h-7 rounded-full")} onclick={() => void copyText(hookSecret ?? "")}><Copy class="h-3 w-3" /> Copy</button>
                  </div>
                {/if}
                <div class="space-y-1.5">
                  {#each hooks as h (h.id)}
                    <div class="flex items-center justify-between gap-2 text-sm border-b border-border/60 pb-1.5 last:border-0">
                      <span class="truncate text-xs font-mono">{h.url}</span>
                      <span class="flex items-center gap-2">
                        <span class={badgeOutline("text-[10px]")}>{h.events}</span>
                        <button type="button" aria-label={L("Hapus webhook", "Delete webhook")} class={btnSmO("h-7 rounded-full px-2 text-foreground")} onclick={async () => { await pbPost("/api/webhooks", { action: "delete", id: h.id }); loadIntegrations(); }}><Trash2 class="h-3 w-3" /></button>
                      </span>
                    </div>
                  {/each}
                  {#if hooks.length === 0}<p class="text-xs text-muted-foreground">{L("Belum ada webhook.", "No webhooks yet.")}</p>{/if}
                </div>
              </div>
            </div>
          </div>
        {/if}
      </div>
    </div>
  </div>

  <div id="set-lokasi" data-slot="card" class={cardCls}>
    <div class={cardHeadCls}>
      <h3 class={cardTitleCls}><MapPin class="h-4 w-4" />{t(lang, "weatherLocTitle")}</h3>
      <p class="text-xs text-muted-foreground">{t(lang, "weatherLocSub")}</p>
    </div>
    <div class="px-6 space-y-3">
      <select class={cn(inputCls, "h-9 rounded-full w-64")} bind:value={locDeviceId} aria-label={t(lang, "device")}>
        {#each myDevices as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
      </select>
      <div class="flex gap-2">
        <input class={cn(inputCls, "rounded-full h-9")} placeholder={t(lang, "searchCity")} bind:value={geoQ} onkeydown={(e) => { if (e.key === "Enter") void searchGeo(); }} />
        <button type="button" aria-label={t(lang, "searchCity")} class={btnSmO("rounded-full h-9")} onclick={() => void searchGeo()} disabled={geoBusy}><Search class="h-3.5 w-3.5" /></button>
      </div>
      <div>
        <button type="button" class={btnSmO("rounded-full h-9")} onclick={() => (mapOpen = !mapOpen)} aria-expanded={mapOpen}><MapPin class="h-3.5 w-3.5" />{t(lang, "mapPickBtn")}</button>
      </div>
      {#if mapOpen}
        <div class="space-y-2">
          <div bind:this={mapDiv} class="h-72 w-full overflow-hidden rounded-xl border border-border" role="application" aria-label={t(lang, "mapPickHint")}></div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {mapPick ? `${mapPick.label} (${mapPick.lat.toFixed(4)}, ${mapPick.lon.toFixed(4)})` : t(lang, "mapPickHint")}
            </span>
            <button type="button" class={btnSmP("rounded-full h-9")} disabled={!mapPick} onclick={() => { if (mapPick) void applyLoc({ id: 0, name: "", lat: mapPick.lat, lon: mapPick.lon, label: mapPick.label }); }}>
              {t(lang, "mapUsePoint")}
            </button>
          </div>
        </div>
      {/if}
      {#if geoResults.length > 0}
        <div class="space-y-1.5">
          {#each geoResults as g (g.id)}
            <button type="button" onclick={() => void applyLoc(g)} class="w-full flex cursor-pointer items-center justify-between rounded-xl border border-border px-3 py-2 text-xs hover:bg-muted/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              <span class="flex items-center gap-1.5"><MapPin class="h-3 w-3 text-muted-foreground" />{g.label}</span>
              <span class="text-[10px] text-muted-foreground">{g.lat.toFixed(2)}, {g.lon.toFixed(2)}</span>
            </button>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  <div class="grid items-start gap-4 xl:grid-cols-2">
    <div id="set-formula" data-slot="card" class={cardCls}>
      <div class={cardHeadCls}><h3 class={cardTitleCls}><Zap class="h-4 w-4" />{t(lang, "formulaSection")}</h3></div>
      <div class="px-6">
        <div class="rounded-xl bg-muted/50 p-3 text-sm font-mono">{t(lang, "methodFormula")}</div>
        <p class="text-xs text-muted-foreground mt-2">{t(lang, "methodDesc")}</p>
      </div>
    </div>

    {#if isOwner}
      <div id="set-server" data-slot="card" class={cardCls}>
        <div class={cardHeadCls}><h3 class={cardTitleCls}><CloudSun class="h-4 w-4" />{t(lang, "serverCfg")} · Admin</h3></div>
        <div class="px-6 space-y-4">
          <div class="grid sm:grid-cols-2 gap-4">
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t(lang, "clearMax")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} value={thresholds.clearMaxPct} oninput={(e) => (thresholds.clearMaxPct = Number(e.currentTarget.value) || 0)} inputmode="numeric" />
            </label>
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t(lang, "rainMin")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} value={thresholds.rainMinPct} oninput={(e) => (thresholds.rainMinPct = Number(e.currentTarget.value) || 0)} inputmode="numeric" />
            </label>
          </div>
          <label class="text-xs space-y-1.5 block">
            <span class="text-muted-foreground flex items-center gap-1.5"><Server class="h-3 w-3" />{t(lang, "serverUrl")}</span>
            <input class={cn(inputCls, "rounded-xl h-9 font-mono text-xs")} bind:value={serverUrl} placeholder="https://domainanda.com" />
          </label>
          <div class="grid sm:grid-cols-2 gap-4">
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t(lang, "botTokenLabel")} (admin)</span>
              <input class={cn(inputCls, "rounded-xl h-9 font-mono text-xs")} type="password" bind:value={admBot} placeholder="(terisi di DB)" />
            </label>
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t(lang, "chatIdLabel")} (admin)</span>
              <input class={cn(inputCls, "rounded-xl h-9 font-mono text-xs")} bind:value={admChat} placeholder="(terisi di DB)" />
            </label>
          </div>
          <div class="flex gap-2">
            <button type="button" class={btnSmP("rounded-full")} onclick={async () => { await saveAdmin(); }}><Save class="h-3.5 w-3.5" />{t(lang, "save")}</button>
            <button type="button" class={btnSmO("rounded-full")} onclick={() => pbPost<{ delivered: boolean }>("/api/admin", { action: "test-admin-telegram" }).then((r) => toast.success(r.delivered ? t(lang, "testSent") : t(lang, "testFailed"))).catch(() => toast.error(t(lang, "testFailed")))}>
              <Send class="h-3 w-3 mr-1" />{t(lang, "testSendBtn")}
            </button>
          </div>
        </div>
      </div>
    {/if}

    <div id="set-about" data-slot="card" class={cardCls}>
      <div class={cardHeadCls}><h3 class={cardTitleCls}>{t(lang, "about")}</h3></div>
      <div class="px-6">
        <p class="text-xs text-muted-foreground leading-relaxed">{t(lang, "aboutText")}</p>
        <div class="mt-2 flex gap-2 flex-wrap">
          <span class={badgeOutline("rounded-full text-[10px]")}>PolarBear v2.0 · Rust + TimescaleDB</span>
          <span class={badgeOutline("rounded-full text-[10px]")}>ESP32 · MicroPython</span>
          <span class={badgeOutline("rounded-full text-[10px]")}>Modbus RS485</span>
          <span class={badgeOutline("rounded-full text-[10px]")}>F1–F10 · DR-01–33</span>
        </div>
      </div>
    </div>
  </div>
</div>
