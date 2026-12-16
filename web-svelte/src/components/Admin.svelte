<script lang="ts">
  // AdminView — port admin.tsx (F-1: wizard onboarding DR-25, langganan DR-18/03,
  // users DR-15/30, audit insert-only, banner H-7/H-1 DR-19). Store-driven:
  // $lang/$devices/$profiles (prop lang dari MainApp diterima, diabaikan). Section bisnis/kupon/broadcast/bantuan/
  // paket/profil dirender dari AdminFeatures.svelte (prop `section`).
  import { onMount } from "svelte";
  import {
    Plus, KeyRound, Copy, Check, RadioTower, UserPlus, ShieldCheck, Zap, RotateCcw, Ban,
    CircleCheck, Cpu, ArrowRight, RefreshCw, LayoutDashboard, Eye, EyeOff, History, Wallet,
    TicketPercent, Megaphone, LifeBuoy, Clock, MapPin, User, Search, X,
  } from "lucide-svelte";
  import AdminFeatures from "./AdminFeatures.svelte";
  import { toast } from "../lib/toast";
  import { cn } from "../lib/utils";
  import { t, type DictKey } from "../lib/i18n";
  import { lang, devices, profiles, setDevices, setSelectedDeviceId, setView, bumpRefresh } from "../lib/store";
  import { pbGet, pbPost, fmtDate, fmtDateTime, type DeviceRow, type Lang, type PlanRow } from "../lib/pb";

  // MainApp meneruskan lang={$lang}; komponen ini store-driven ($lang) sehingga prop diterima tapi diabaikan.
  let { lang: langProp }: { lang?: Lang } = $props();
  void langProp;

  type MetaUser = { id: string; name: string; email: string; role: string; isActive?: boolean; rateRpPerKwh: number };
  type Overview = {
    counts: { users: number; devices: number; activeSubs: number; expiredSubs: number };
    expiring: { deviceId: string; deviceName: string; expiresAt: string; daysLeft: number }[];
  };
  type AuditRow = {
    id: string; actor: string; action: string; target: string | null;
    oldVal: string | null; newVal: string | null; status: string; detail: string | null; ts: string;
  };

  // ---------- native pengganti shadcn (kelas verbatim dari ui/button|input|card|badge|dialog) ----------
  const btnBase = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive";
  const btnDefault = "bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]";
  const btnOutline = "border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white";
  const btnGhost = "rounded-[4px] hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]";
  const btnSm = "h-8 gap-1.5 px-3 has-[>svg]:px-2.5";
  const btnIcon = "size-9";
  const inputCls = "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive";
  const selectCls = "border-input data-[placeholder]:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50 flex w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 h-9";
  const cardCls = "bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm";
  const cardHeadCls = "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6";
  const cardTitleCls = "leading-none font-semibold";
  const badgeOutlineCls = "inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden text-foreground";
  const dialogPanelCls = "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg";

  const copyText = async (value: string) => { await navigator.clipboard.writeText(value).catch(() => {}); };

  // ================= state panel (semua section terpasang sekaligus, satu scroll) =================
  let users = $state<MetaUser[]>([]);
  let serverUrl = $state("");
  let overview = $state<Overview | null>(null);

  const loadOverview = () => { pbGet<Overview>("/api/admin").then((o) => (overview = o)).catch(() => {}); };
  const loadUsers = () => {
    pbGet<{ users: MetaUser[]; appSettings: Record<string, string> }>("/api/meta").then((m) => {
      users = m.users ?? [];
      if (m.appSettings.server_url) serverUrl = m.appSettings.server_url;
      loadOverview();
    }).catch(() => {});
  };

  // ---------- onboarding wizard ----------
  let wizStep = $state(1);
  let wizUserMode = $state<"existing" | "new">("existing");
  let wizOwnerId = $state("none");
  let wizNuName = $state("");
  let wizNuEmail = $state("");
  let wizNuPass = $state("");
  let wizProfileKey = $state($profiles[0]?.key ?? "");
  let wizName = $state("");
  let wizSerial = $state("");
  let wizLocation = $state("");
  let wizCreated = $state<{ id: string; name: string } | null>(null);
  let wizToken = $state<string | null>(null);
  let wizTokenVisible = $state(true);
  let wizTokenCopied = $state(false);
  let wizCopyOk = $state(false);
  let wizPlan = $state("m3");
  let wizCustomDays = $state("90");
  let wizPrice = $state("45000");
  let wizPlans = $state<PlanRow[]>([]);
  let wizMethod = $state("transfer");
  let wizNote = $state("");
  let wizBusy = $state(false);
  const wizStepKeys: DictKey[] = ["onbStepUser", "onbStep1", "onbStep2", "onbStep4"];

  $effect(() => { if (!wizProfileKey && $profiles[0]) wizProfileKey = $profiles[0].key; });

  const loadWizPlans = () => {
    pbGet<{ plans: PlanRow[] }>("/api/plans")
      .then((r) => {
        const paid = (r.plans ?? []).filter((p) => p.active && !p.isTrial);
        wizPlans = paid;
        const pick = paid.find((p) => p.key === "m3") ?? paid[0];
        if (pick) { wizPlan = pick.key; wizPrice = String(Math.round(pick.priceRp)); }
      })
      .catch(() => {});
  };

  const wizFinishUser = async (): Promise<string | null | undefined> => {
    if (wizUserMode === "existing") return wizOwnerId === "none" ? null : wizOwnerId;
    if (!wizNuName || !wizNuEmail || wizNuPass.length < 8) { toast.error(t($lang, "passwordNeeded")); return undefined; }
    try {
      const r = await pbPost<{ user: MetaUser }>("/api/admin", {
        action: "create-user", name: wizNuName, email: wizNuEmail, password: wizNuPass, role: "client",
      });
      loadUsers();
      toast.success(`${r.user.name} — ${r.user.email}`);
      return r.user.id;
    } catch (e: unknown) {
      const msg = (e as { data?: { error?: string } }).data?.error;
      toast.error(msg === "email_exists" ? ($lang === "id" ? "Email sudah dipakai" : "Email already in use") : "Failed");
      return undefined;
    }
  };

  const wizCreateDevice = async () => {
    if (!wizName) { toast.error($lang === "id" ? "Nama perangkat wajib diisi" : "Device name is required"); return; }
    wizBusy = true;
    try {
      const ownerUserId = await wizFinishUser();
      if (ownerUserId === undefined) { wizBusy = false; return; }
      const r = await pbPost<{ device: { id: string; name: string }; token: string }>("/api/admin", {
        action: "onboard", name: wizName, serial: wizSerial, profileKey: wizProfileKey, location: wizLocation, ownerUserId: ownerUserId ?? null,
      });
      wizCreated = r.device;
      wizToken = r.token; // tampil 1x (DR-32)
      wizStep = 3;
    } catch (e: unknown) {
      const msg = (e as { data?: { error?: string } }).data?.error;
      toast.error(msg === "serial_exists" ? ($lang === "id" ? "Serial sudah terdaftar" : "Serial already exists") : "Failed");
    }
    wizBusy = false;
  };

  const wizActivate = async () => {
    if (!wizCreated) return;
    wizBusy = true;
    try {
      await pbPost("/api/admin", {
        action: "activate-subscription", deviceId: wizCreated.id, plan: wizPlan,
        days: wizPlan === "custom" ? Number(wizCustomDays) || 90 : undefined,
        priceRp: Number(wizPrice) || 0,
        method: wizMethod, note: wizNote, recordPayment: true,
      });
      toast.success(t($lang, "onbDone"));
      bumpRefresh();
      wizStep = 4;
    } catch { toast.error("Failed"); }
    wizBusy = false;
  };

  const wizReset = () => {
    wizStep = 1; wizCreated = null; wizToken = null; wizName = ""; wizSerial = ""; wizLocation = "";
    wizNuName = ""; wizNuEmail = ""; wizNuPass = "";
  };

  // ---------- device management + renew dialog + token ----------
  let devBusyId = $state<string | null>(null);
  let revealedTokens = $state<Record<string, string>>({});
  let tokenBusyId = $state<string | null>(null);

  let rnFor = $state<DeviceRow | null>(null);
  let rnPlan = $state("m1");
  let rnDays = $state("30");
  let rnPrice = $state("16000");
  let rnPlans = $state<PlanRow[]>([]);
  let rnMethod = $state("transfer");
  let rnNote = $state("");
  let rnBusy = $state(false);

  const reloadDevices = async () => {
    const d = await pbGet<{ devices: DeviceRow[] }>("/api/devices");
    setDevices(d.devices);
    bumpRefresh();
  };
  const actDevice = async (payload: Record<string, unknown>, okMsg?: string) => {
    const deviceId = payload.deviceId as string;
    devBusyId = deviceId;
    try {
      await pbPost("/api/admin", payload);
      if (okMsg) toast.success(okMsg);
      await reloadDevices();
    } catch { toast.error("Failed"); }
    devBusyId = null;
  };
  const openRenew = (d: DeviceRow) => {
    rnFor = d; rnPlan = "m1"; rnDays = "30"; rnPrice = "16000"; rnMethod = "transfer"; rnNote = ""; rnBusy = false;
    pbGet<{ plans: PlanRow[] }>("/api/plans")
      .then((r) => {
        const paid = (r.plans ?? []).filter((p) => p.active && !p.isTrial);
        rnPlans = paid;
        const pick = paid.find((p) => p.key === "m1") ?? paid[0];
        if (pick) { rnPlan = pick.key; rnPrice = String(Math.round(pick.priceRp)); }
      })
      .catch(() => {});
  };
  const submitRenew = async () => {
    if (!rnFor) return;
    rnBusy = true;
    try {
      await pbPost("/api/admin", {
        action: "update-subscription", deviceId: rnFor.id, plan: rnPlan,
        days: rnPlan === "custom" ? Number(rnDays) || 30 : undefined,
        priceRp: Number(rnPrice) || undefined,
        method: rnMethod, note: rnNote, recordPayment: true,
      });
      toast.success(t($lang, "renewBtn"));
      rnFor = null;
      await reloadDevices();
    } catch { toast.error("Failed"); }
    rnBusy = false;
  };
  // token reveal/regen per perangkat (mirror TokenBox di devices.tsx React)
  const revealToken = async (d: DeviceRow) => {
    tokenBusyId = d.id;
    try {
      const r = await pbPost<{ token: string }>("/api/admin", { action: "reveal-token", deviceId: d.id });
      revealedTokens = { ...revealedTokens, [d.id]: r.token };
    } catch { toast.error("Failed"); }
    tokenBusyId = null;
  };
  const regenToken = async (d: DeviceRow) => {
    if (!window.confirm($lang === "id" ? "Ganti token? Token lama langsung tidak berlaku." : "Regenerate token? The old token is revoked immediately.")) return;
    tokenBusyId = d.id;
    try {
      const r = await pbPost<{ token: string }>("/api/admin", { action: "regenerate-token", deviceId: d.id });
      revealedTokens = { ...revealedTokens, [d.id]: r.token };
      toast.info(t($lang, "tokenRegenerated"));
    } catch { toast.error("Failed"); }
    tokenBusyId = null;
  };
  const hideToken = (id: string) => {
    const next = { ...revealedTokens };
    delete next[id];
    revealedTokens = next;
  };

  // ---------- users ----------
  let utName = $state("");
  let utEmail = $state("");
  let utPassword = $state("");
  let utRole = $state<"client" | "admin">("client");
  let utBusy = $state(false);
  let utResetFor = $state<MetaUser | null>(null);
  let utNewPass = $state("");

  const utCreate = async () => {
    if (!utName || !utEmail || utPassword.length < 8) { toast.error(t($lang, "passwordNeeded")); return; }
    utBusy = true;
    try {
      await pbPost("/api/admin", { action: "create-user", name: utName, email: utEmail, password: utPassword, role: utRole });
      toast.success(t($lang, "saved"));
      utName = ""; utEmail = ""; utPassword = "";
      loadUsers();
    } catch (e: unknown) {
      const msg = (e as { data?: { error?: string } }).data?.error;
      toast.error(msg === "email_exists" ? ($lang === "id" ? "Email sudah dipakai" : "Email already in use") : "Failed");
    }
    utBusy = false;
  };
  const utDoReset = async () => {
    if (!utResetFor) return;
    if (utNewPass.length < 8) { toast.error(t($lang, "passwordMin")); return; }
    try {
      await pbPost("/api/admin", { action: "reset-password", userId: utResetFor.id, password: utNewPass });
      toast.success(t($lang, "saved"));
      utResetFor = null; utNewPass = "";
    } catch { toast.error("Failed"); }
  };
  const utToggle = async (u: MetaUser) => {
    try {
      await pbPost("/api/admin", { action: "set-user-active", userId: u.id, isActive: u.isActive === false });
      loadUsers();
    } catch { toast.error("Failed"); }
  };
  const utSetTariff = async (u: MetaUser, rate: number) => {
    if (!rate || rate <= 0) return;
    try {
      await pbPost("/api/admin", { action: "update-user", userId: u.id, rateRpPerKwh: rate });
      loadUsers();
    } catch { toast.error("Failed"); }
  };

  // ---------- audit (insert-only) + filter klien ----------
  let auditRows = $state<AuditRow[] | null>(null);
  let auditQ = $state("");
  let auditStatus = $state("all");
  const auditStatuses = $derived([...new Set((auditRows ?? []).map((r) => r.status))]);
  const filteredAudit = $derived(
    (auditRows ?? []).filter((r) =>
      (auditStatus === "all" || r.status === auditStatus) &&
      (!auditQ.trim() || `${r.actor} ${r.action} ${r.target ?? ""} ${r.detail ?? ""} ${r.oldVal ?? ""} ${r.newVal ?? ""}`.toLowerCase().includes(auditQ.trim().toLowerCase())),
    ),
  );
  const loadAudit = () => {
    pbGet<{ audit: AuditRow[] }>("/api/admin?audit=1&limit=100").then((d) => (auditRows = d.audit)).catch(() => (auditRows = []));
  };

  // ---------- chip nav ----------
  let activeChip = $state("admin-overview");
  const chipsDerived = $derived([
    { id: "admin-overview", label: t($lang, "tabOverview"), icon: LayoutDashboard },
    { id: "admin-onboard", label: t($lang, "tabOnboard"), icon: Plus },
    { id: "admin-devices", label: t($lang, "tabDevices"), icon: RadioTower },
    { id: "admin-profiles", label: $lang === "id" ? "Profil & Register" : "Profiles & Registers", icon: Cpu },
    { id: "admin-users", label: t($lang, "tabUsers"), icon: UserPlus },
    { id: "admin-biz", label: t($lang, "bizTitle"), icon: Wallet },
    { id: "admin-plans", label: $lang === "id" ? "Paket & Harga" : "Plans & Pricing", icon: Wallet },
    { id: "admin-coupons", label: $lang === "id" ? "Kupon" : "Coupons", icon: TicketPercent },
    { id: "admin-broadcast", label: "Broadcast", icon: Megaphone },
    { id: "admin-assist", label: $lang === "id" ? "Bantuan User" : "User Assist", icon: LifeBuoy },
    { id: "admin-audit", label: t($lang, "tabAudit"), icon: History },
  ]);
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

  onMount(() => {
    loadUsers();
    loadOverview();
    loadWizPlans();
    loadAudit();
    const obs = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) activeChip = e.target.id; }, { rootMargin: "-15% 0px -78% 0px" });
    ["admin-overview", "admin-onboard", "admin-devices", "admin-profiles", "admin-users", "admin-biz", "admin-plans", "admin-coupons", "admin-broadcast", "admin-assist", "admin-audit"].forEach((id) => { const el = document.getElementById(id); if (el) obs.observe(el); });
    return () => obs.disconnect();
  });

  const onGlobalKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    rnFor = null;
    utResetFor = null;
  };
</script>

<svelte:window onkeydown={onGlobalKey} />

{#snippet sectionHeader(Icon, title)}
  <div class="mb-2 flex items-center gap-2">
    <span class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><Icon class="h-4 w-4" /></span>
    <h3 class="text-sm font-semibold">{title}</h3>
  </div>
{/snippet}

{#snippet skeleton(cls)}
  <div class={cn("bg-accent animate-pulse rounded-md", cls)}></div>
{/snippet}

{#snippet copyField(label, value)}
  <div>
    <div class="text-[10px] text-muted-foreground mb-1">{label}</div>
    <div class="flex items-center gap-1 rounded-xl border border-border bg-muted/40 px-2.5 py-1.5">
      <code class="flex-1 font-mono text-[11px] break-all select-all">{value}</code>
      <button type="button" class={cn(btnBase, btnGhost, "h-6 w-6 rounded-full shrink-0")} aria-label={t($lang, "copy")} onclick={async () => { await copyText(value); wizCopyOk = true; setTimeout(() => (wizCopyOk = false), 1500); }}>
        {#if wizCopyOk}<Check class="h-3 w-3" />{:else}<Copy class="h-3 w-3" />{/if}
      </button>
    </div>
  </div>
{/snippet}

{#snippet inverterArt(soc, online)}
  {@const bars = Math.round(Math.min(100, Math.max(0, soc)) / 25)}
  <svg viewBox="0 0 150 170" class="h-auto w-full" aria-hidden="true">
    <rect x="38" y="20" width="74" height="120" rx="10" fill="rgba(255,255,255,0.10)" stroke="rgba(255,255,255,0.55)" stroke-width="2" />
    <rect x="52" y="36" width="46" height="36" rx="4" fill="rgba(2,6,23,0.55)" stroke="rgba(255,255,255,0.35)" />
    <path d="M79 41 L68 58 H74 L70 68 L83 51 H77 Z" fill="#fbbf24" />
    {#each [0, 1, 2, 3] as i (i)}
      <rect x={56 + i * 11} y="82" width="7" height="10" rx="1.5" fill={i < bars ? "#38bdf8" : "rgba(255,255,255,0.25)"} />
    {/each}
    <circle cx="60" cy="106" r="4" fill={online ? "#34d399" : "#94a3b8"} />
    <circle cx="60" cy="106" r="7.5" fill="none" stroke={online ? "#34d399" : "#94a3b8"} stroke-opacity="0.5" />
    {#each [116, 123, 130] as y (y)}
      <line x1="54" y1={y} x2="96" y2={y} stroke="rgba(255,255,255,0.30)" stroke-width="3" stroke-linecap="round" />
    {/each}
    <rect x="56" y="140" width="12" height="8" rx="2" fill="rgba(255,255,255,0.45)" />
    <rect x="82" y="140" width="12" height="8" rx="2" fill="rgba(255,255,255,0.45)" />
  </svg>
{/snippet}

{#snippet overviewTab()}
  {#if !overview}
    <div class="grid gap-3 md:grid-cols-4">
      {#each Array(4) as _, i (i)}{@render skeleton("h-[118px] rounded-xl")}{/each}
    </div>
  {:else}
    {@const clientCount = users.filter((u) => u.role !== "admin").length}
    {@const adminCount = users.filter((u) => u.role === "admin").length}
    {@const onlineCount = $devices.filter((d) => d.status === "online").length}
    {@const cards = [
      { k: "tabUsers" as DictKey, v: overview.counts.users, to: "admin-users", tone: "#38bdf8", caption: `${clientCount} client · ${adminCount} admin` },
      { k: "navDevices" as DictKey, v: overview.counts.devices, to: "admin-devices", tone: "#facc15", caption: `${onlineCount} online` },
      { k: "active" as DictKey, v: overview.counts.activeSubs, to: "admin-plans", tone: "#22c55e", caption: `${overview.counts.expiredSubs} ${t($lang, "expired")}` },
      { k: "expired" as DictKey, v: overview.counts.expiredSubs, to: "admin-plans", tone: "#f87171", caption: `${overview.expiring.length} ${$lang === "id" ? "mendekati batas" : "expiring soon"}` },
    ]}
    <div class="space-y-3">
      {#if overview.expiring.length > 0}
        <div class={cn(cardCls, "rounded-[12px] border-destructive/30")}>
          <div class="px-6 space-y-2">
            <div class="text-sm font-semibold flex items-center gap-2">
              <CircleCheck class="h-4 w-4 text-destructive" />{t($lang, "bannerExpiring")}
            </div>
            <div class="space-y-1.5">
              {#each overview.expiring as e (e.deviceId)}
                <div class="flex items-center justify-between text-xs rounded-lg bg-muted/50 px-3 py-2">
                  <span class="font-medium">{e.deviceName}</span>
                  <span class={e.daysLeft <= 1 ? "font-semibold text-destructive" : "font-semibold"}>
                    {e.daysLeft <= 0 ? t($lang, "expired") : `H-${e.daysLeft}`} · {fmtDate(e.expiresAt)}
                  </span>
                </div>
              {/each}
            </div>
            <p class="text-[10px] text-muted-foreground">{t($lang, "renewNote")}</p>
            <button type="button" class={cn(btnBase, btnOutline, btnSm, "rounded-full text-xs")} onclick={() => setView("devices")}>
              {t($lang, "tabDevices")} <ArrowRight class="h-3 w-3 ml-1" />
            </button>
          </div>
        </div>
      {/if}
      <div class="grid gap-3 md:grid-cols-4">
        {#each cards as c (c.k)}
          <div class="pb-card cursor-pointer p-5 transition hover:border-foreground/40" onclick={() => jump(c.to)} role="button" tabindex="0" onkeydown={(e) => { if (e.key === "Enter") jump(c.to); }}>
            <div class="flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
              <span class="h-1.5 w-1.5 shrink-0 rounded-full" style={`background: ${c.tone}`}></span>{t($lang, c.k)}
            </div>
            <div class="stat-num mt-3 text-[40px] font-bold leading-none tracking-tight" style={`color: ${c.k === "active" || c.k === "expired" ? "var(--foreground)" : c.tone}`}>{c.v}</div>
            <div class="mt-2.5 text-[13px] text-muted-foreground">{c.caption}</div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet onboardWizard()}
  <div class={cn(cardCls, "rounded-[12px]")}>
    <div class={cn(cardHeadCls, "pb-3")}>
      <div class={cn(cardTitleCls, "text-sm flex items-center gap-2")}><Plus class="h-4 w-4" />{t($lang, "tabOnboard")}</div>
      <div class="flex items-center gap-1.5 pt-1 flex-wrap">
        {#each wizStepKeys as s, i (s)}
          <div class="flex items-center gap-1.5">
            <span class={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium border transition-colors",
              wizStep > i + 1 ? "border-border bg-muted text-muted-foreground line-through" :
              wizStep === i + 1 ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground")}>
              <span class={cn("h-1.5 w-1.5 rounded-full", wizStep >= i + 1 ? "bg-current" : "bg-muted-foreground/40")}></span>
              {t($lang, s)}
            </span>
            {#if i < wizStepKeys.length - 1}<ArrowRight class="h-3 w-3 text-muted-foreground/50" />{/if}
          </div>
        {/each}
      </div>
    </div>
    <div class="px-6 space-y-4">
      {#if wizStep === 1}
        <div class="space-y-4">
          <div class="inline-flex max-w-full shrink-0 select-none flex-row items-center rounded-full p-0.5 bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)]" role="group" aria-label="User mode">
            {#each [{ id: "existing" as const, label: t($lang, "onbUseExisting") }, { id: "new" as const, label: t($lang, "onbCreateNew") }] as item (item.id)}
              <button type="button" aria-pressed={wizUserMode === item.id} class={cn("relative z-10 inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium cursor-pointer transition-colors", wizUserMode === item.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-accent/60")} onclick={() => (wizUserMode = item.id)}>{item.label}</button>
            {/each}
          </div>
          {#if wizUserMode === "existing"}
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t($lang, "onbPickUser")}</span>
              <select class={cn(selectCls, "h-9 rounded-full w-72")} bind:value={wizOwnerId} aria-label={t($lang, "onbPickUser")}>
                <option value="none">{t($lang, "none")}</option>
                {#each users.filter((u) => u.isActive !== false) as u (u.id)}<option value={u.id}>{u.name} · {u.email}</option>{/each}
              </select>
            </label>
          {:else}
            <div class="grid gap-3 md:grid-cols-3">
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">{t($lang, "onbNewUserName")}</span>
                <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizNuName} />
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">{t($lang, "onbNewUserEmail")}</span>
                <input class={cn(inputCls, "rounded-full h-9")} type="email" bind:value={wizNuEmail} />
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">{t($lang, "onbNewUserPass")}</span>
                <input class={cn(inputCls, "rounded-full h-9")} type="password" bind:value={wizNuPass} placeholder="min. 8 karakter" />
              </label>
            </div>
          {/if}
          <button type="button" class={cn(btnBase, btnDefault, "rounded-full")} onclick={() => { if (wizUserMode === "new" && (!wizNuName || !wizNuEmail || wizNuPass.length < 8)) { toast.error(t($lang, "passwordNeeded")); return; } wizStep = 2; }}>
            {t($lang, "onbStep1")} <ArrowRight class="h-3.5 w-3.5 ml-1" />
          </button>
        </div>
      {/if}

      {#if wizStep === 2}
        <div class="space-y-4">
          <div class="grid gap-2 md:grid-cols-3">
            {#each $profiles as p (p.key)}
              <button type="button" onclick={() => (wizProfileKey = p.key)}
                class={cn("text-left rounded-xl border p-3 transition-all", wizProfileKey === p.key ? "border-primary ring-1 ring-primary bg-muted/30" : "border-border hover:bg-muted/40")}>
                <div class="text-sm font-semibold">{p.vendor}</div>
                <div class="text-xs text-muted-foreground">{p.model}</div>
                <div class="mt-1.5 flex gap-1">
                  <span class={cn(badgeOutlineCls, "rounded-full text-[9px]")}>Modbus</span>
                  <span class={cn(badgeOutlineCls, "rounded-full text-[9px]")}>{p.writable.length} write</span>
                </div>
              </button>
            {/each}
          </div>
          <div class="grid gap-3 md:grid-cols-3">
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t($lang, "onbName")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizName} placeholder={$lang === "id" ? "mis. Inverter Gudang" : "e.g. Warehouse Inverter"} />
            </label>
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t($lang, "onbSerial")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizSerial} placeholder="SN-... (opsional)" />
            </label>
            <label class="text-xs space-y-1.5 block">
              <span class="text-muted-foreground">{t($lang, "location")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizLocation} placeholder={$lang === "id" ? "Kota / bangunan" : "City / building"} />
            </label>
          </div>
          <button type="button" class={cn(btnBase, btnDefault, "rounded-full")} onclick={wizCreateDevice} disabled={wizBusy}>
            <KeyRound class="h-4 w-4 mr-1.5" />{wizBusy ? "..." : t($lang, "onbGenerate")}
          </button>
        </div>
      {/if}

      {#if wizStep === 3 && wizCreated && wizToken}
        <div class="space-y-3">
          <div class="rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground flex items-start gap-2">
            <ShieldCheck class="h-4 w-4 mt-0.5 shrink-0" />
            {t($lang, "onbProvNote")}
          </div>
          {@render copyField(t($lang, "serverUrl"), serverUrl || "(atur di Pengaturan → Server)")}
          <div>
            <div class="text-[10px] text-muted-foreground mb-1 flex items-center justify-between">
              <span>{t($lang, "deviceToken")}</span>
              <button type="button" class="inline-flex items-center gap-1 hover:text-foreground" onclick={() => (wizTokenVisible = !wizTokenVisible)} aria-label={wizTokenVisible ? t($lang, "hideToken") : t($lang, "revealToken")}>
                {#if wizTokenVisible}<EyeOff class="h-3 w-3" />{:else}<Eye class="h-3 w-3" />{/if}
              </button>
            </div>
            <div class="flex items-center gap-1 rounded-xl border border-primary/60 bg-muted/40 px-2.5 py-1.5">
              <code class="flex-1 font-mono text-[11px] break-all select-all font-bold">
                {wizTokenVisible ? wizToken : "pb_" + "•".repeat(32)}
              </code>
              <button type="button" class={cn(btnBase, btnGhost, "h-6 w-6 rounded-full shrink-0")} aria-label={t($lang, "copy")} onclick={async () => { await copyText(wizToken!); wizTokenCopied = true; setTimeout(() => (wizTokenCopied = false), 1500); toast.success(t($lang, "copied")); }}>
                {#if wizTokenCopied}<Check class="h-3 w-3" />{:else}<Copy class="h-3 w-3" />{/if}
              </button>
            </div>
            <p class="text-[10px] text-muted-foreground mt-1">{t($lang, "tokenShownOnceNote")}</p>
          </div>
          <div class="rounded-xl bg-muted/50 p-3 font-mono text-[11px] leading-relaxed overflow-x-auto">
            <div class="text-muted-foreground">POST /api/ingest</div>
            <div>Content-Type: application/json</div>
            <div>X-Device-Token: {wizToken.slice(0, 11)}…</div>
            <div class="text-muted-foreground">{"{\"ok\":true,\"slave\":1,\"input_raw\":[…90],\"holding_raw\":[…45],\"error\":null}"}</div>
          </div>
          <button type="button" class={cn(btnBase, btnDefault, "rounded-full")} onclick={() => (wizStep = 4)}>
            {t($lang, "onbStep4")} <ArrowRight class="h-3.5 w-3.5 ml-1" />
          </button>
        </div>
      {/if}

      {#if wizStep >= 4 && wizCreated}
        <div class="space-y-4">
          <div class="flex flex-wrap gap-2">
            {#each wizPlans as p (p.key)}
              <button type="button" onclick={() => { wizPlan = p.key; wizPrice = String(Math.round(p.priceRp)); }}
                class={cn("rounded-full border px-3 py-1.5 text-xs font-medium transition-colors", wizPlan === p.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40")}>
                {$lang === "id" ? p.labelId : p.labelEn} · {p.days}d
              </button>
            {/each}
            <button type="button" onclick={() => (wizPlan = "custom")}
              class={cn("rounded-full border px-3 py-1.5 text-xs font-medium transition-colors", wizPlan === "custom" ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40")}>
              {t($lang, "planCustom")}
            </button>
          </div>
          {#if wizPlan === "custom"}
            <label class="text-xs space-y-1.5 block max-w-44">
              <span class="text-muted-foreground">{t($lang, "onbCustomDays")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizCustomDays} inputmode="numeric" />
            </label>
          {/if}
          <div class="flex flex-wrap gap-3">
            <label class="text-xs space-y-1.5 block max-w-44">
              <span class="text-muted-foreground">{t($lang, "onbPrice")}</span>
              <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizPrice} inputmode="numeric" />
            </label>
            <label class="text-xs space-y-1.5 block max-w-36">
              <span class="text-muted-foreground">{$lang === "id" ? "Metode bayar" : "Payment method"}</span>
              <select class={cn(selectCls, "h-9 rounded-full")} bind:value={wizMethod} aria-label={$lang === "id" ? "Metode bayar" : "Payment method"}>
                <option value="transfer">Transfer</option>
                <option value="qris">QRIS</option>
                <option value="tunai">{$lang === "id" ? "Tunai" : "Cash"}</option>
                <option value="lainnya">{$lang === "id" ? "Lainnya" : "Other"}</option>
              </select>
            </label>
            <label class="text-xs space-y-1.5 block flex-1 min-w-44">
              <span class="text-muted-foreground">{$lang === "id" ? "Catatan (opsional)" : "Note (optional)"}</span>
              <input class={cn(inputCls, "rounded-full h-9")} bind:value={wizNote} />
            </label>
          </div>
          {#if wizStep === 4}
            <div class="flex flex-wrap items-center gap-3">
              <button type="button" class={cn(btnBase, btnDefault, "rounded-full")} onclick={wizActivate} disabled={wizBusy}>
                <Zap class="h-4 w-4 mr-1.5" />{wizBusy ? "..." : t($lang, "onbActivate")}
              </button>
              <span class="text-xs text-muted-foreground">{t($lang, "onbDone")}</span>
              <button type="button" class={cn(btnBase, btnOutline, btnSm, "rounded-full text-xs")} onclick={wizReset}>
                <Plus class="h-3 w-3 mr-1" />{t($lang, "onboardNew")}
              </button>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet deviceMgmt()}
  <div>
    <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {#each $devices as d (d.id)}
        {@const sub = d.subscription}
        {@const expired = !sub || sub.status !== "active" || new Date(sub.expiresAt).getTime() < Date.now()}
        {@const daysLeft = sub ? (sub.daysLeft ?? Math.ceil((new Date(sub.expiresAt).getTime() - Date.now()) / 86400000)) : null}
        {@const prof = $profiles.find((p) => p.key === d.profileKey)}
        {@const isOnline = d.status === "online"}
        {@const lv = d.latest}
        {@const revealed = revealedTokens[d.id]}
        <div class="pb-card flex h-full min-h-[228px] cursor-pointer overflow-hidden p-0" onclick={(e) => { if ((e.target as HTMLElement).closest('button, select, [role="combobox"], [role="listbox"], [role="option"]')) return; setSelectedDeviceId(d.id); setView("dashboard"); }}>
          <div class="relative aspect-[2/3] w-36 shrink-0 overflow-hidden" style={`background: ${d.imageUrl ? "#111111" : "#005bab"}`}>
            {#if d.imageUrl}
              <img src={d.imageUrl} alt="" referrerpolicy="no-referrer" class="absolute inset-0 h-full w-full object-cover" />
            {:else}
              <div class="flex h-full items-center justify-center p-3">
                <div class={cn("relative w-full max-w-[132px]", isOnline ? "" : "opacity-60 saturate-50")}>
                  {@render inverterArt(lv?.soc ?? 0, isOnline)}
                </div>
              </div>
            {/if}
            <span role="img" aria-label={d.lastSeenAt ? (isOnline ? t($lang, "online") : t($lang, "offline")) : t($lang, "devicesNever")} title={d.lastSeenAt ? (isOnline ? t($lang, "online") : t($lang, "offline")) : t($lang, "devicesNever")} class={cn("absolute left-2.5 top-2.5 z-10 h-3 w-3 rounded-full", isOnline ? "bg-emerald-400 animate-heartbeat-dot" : "bg-muted-foreground/60")}></span>
          </div>
          <div class="flex min-w-0 flex-1 flex-col p-4">
            <div class="flex items-start gap-2">
              <div class="stat-num min-w-0 flex-1 truncate text-base font-semibold tracking-tight" title={d.name}>{d.name}</div>
              {#if sub?.plan === "trial"}
                <span class={cn(badgeOutlineCls, "shrink-0 rounded-full bg-solar/15 text-[10px] text-solar")}>TRIAL</span>
              {/if}
            </div>
            <p class="mt-1.5 flex items-center gap-2 text-[13px] text-muted-foreground">
              <Zap class="h-4 w-4 shrink-0" />
              <span class="truncate">{prof ? [prof.vendor, prof.model].filter(Boolean).join(" ") : `Code #${d.serial ?? d.id.slice(0, 8).toUpperCase()}`}</span>
            </p>
            <p class="mt-0.5 flex items-start gap-2 text-[13px] text-muted-foreground">
              <MapPin class="mt-0.5 h-4 w-4 shrink-0" />
              <span class="line-clamp-1">{d.location ?? "-"}</span>
            </p>
            <div class="mt-2 flex items-center gap-2">
              <User class="h-4 w-4 shrink-0 text-muted-foreground" />
              <select class={cn(selectCls, "h-7 w-44 rounded-full text-xs")} value={d.owner?.id ?? "none"} aria-label={t($lang, "assignOwner")} onchange={(e) => { const v = e.currentTarget.value; actDevice({ action: "assign-device", deviceId: d.id, ownerUserId: v === "none" ? null : v }); }}>
                <option value="none">{t($lang, "none")}</option>
                {#each users as u (u.id)}<option value={u.id}>{u.name}</option>{/each}
              </select>
            </div>
            <p class="mt-1.5 flex items-center gap-2 text-[13px]">
              <Clock class="h-4 w-4 shrink-0 text-muted-foreground" />
              {#if sub}
                <span class="min-w-0 truncate"><span class="text-muted-foreground">{t($lang, "expires")}:</span> <span class={cn("font-medium", expired ? "text-destructive" : "")}>{fmtDate(sub.expiresAt)}</span> <span class="text-muted-foreground">· {daysLeft != null && daysLeft >= 0 ? `${daysLeft}d` : t($lang, "expired")}</span></span>
              {:else}
                <span class="text-muted-foreground">{t($lang, "noSubscription")}</span>
              {/if}
            </p>
            <div class="mt-auto grid grid-cols-3 gap-1.5 pt-3">
              <button type="button" class={cn(btnBase, btnOutline, btnSm, "h-8 w-full rounded-full px-0")} disabled={devBusyId === d.id} onclick={() => openRenew(d)} aria-label={t($lang, "extendSub")} title={t($lang, "extendSub")}>
                <RefreshCw class="h-3.5 w-3.5" />
              </button>
              <button type="button" class={cn(btnBase, btnOutline, btnSm, "h-8 w-full rounded-full px-0")} disabled={devBusyId === d.id || !expired} onclick={() => actDevice({ action: "restore-subscription", deviceId: d.id }, t($lang, "restoreSub"))} aria-label={t($lang, "restoreSub")} title={t($lang, "restoreSub")}>
                <RotateCcw class="h-3.5 w-3.5" />
              </button>
              <button type="button" class={cn(btnBase, btnOutline, btnSm, "h-8 w-full rounded-full px-0")} disabled={devBusyId === d.id} onclick={() => actDevice({ action: "revoke-subscription", deviceId: d.id }, t($lang, "revokeSub"))} aria-label={t($lang, "revokeSub")} title={t($lang, "revokeSub")}>
                <Ban class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      {/each}
    </div>

    {#if rnFor}
      <div class="fixed inset-0 z-50">
        <button type="button" aria-label={t($lang, "cancel")} class="absolute inset-0 h-full w-full bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0" onclick={() => (rnFor = null)}></button>
        <div role="dialog" aria-modal="true" aria-label={`${t($lang, "renewTitle")} — ${rnFor.name}`} class={cn(dialogPanelCls, "sm:max-w-md rounded-[12px]")}>
          <button type="button" class="absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4" onclick={() => (rnFor = null)} aria-label={t($lang, "cancel")}><X /></button>
          <div class="flex flex-col gap-2 text-center sm:text-left">
            <div class="text-lg leading-none font-semibold text-sm">{t($lang, "renewTitle")} — {rnFor.name}</div>
            <div class="text-muted-foreground text-sm text-xs">{t($lang, "renewStackNote")}</div>
          </div>
          <div class="space-y-3">
            <div class="flex flex-wrap gap-2">
              {#each rnPlans as p (p.key)}
                <button type="button" onclick={() => { rnPlan = p.key; rnPrice = String(Math.round(p.priceRp)); }}
                  class={cn("rounded-full border px-3 py-1.5 text-xs font-medium transition-colors", rnPlan === p.key ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40")}>
                  {$lang === "id" ? p.labelId : p.labelEn} · {p.days}d
                </button>
              {/each}
              <button type="button" onclick={() => (rnPlan = "custom")}
                class={cn("rounded-full border px-3 py-1.5 text-xs font-medium transition-colors", rnPlan === "custom" ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted/40")}>
                {t($lang, "planCustom")}
              </button>
            </div>
            {#if rnPlan === "custom"}
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">{t($lang, "renewCustomDays")}</span>
                <input class={cn(inputCls, "rounded-full h-9 w-40")} bind:value={rnDays} inputmode="numeric" />
              </label>
            {/if}
            <div class="flex flex-wrap gap-3">
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">{t($lang, "onbPrice")}</span>
                <input class={cn(inputCls, "rounded-full h-9 w-36")} bind:value={rnPrice} inputmode="numeric" />
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">{$lang === "id" ? "Metode bayar" : "Payment method"}</span>
                <select class={cn(selectCls, "h-9 rounded-full w-32")} bind:value={rnMethod} aria-label={$lang === "id" ? "Metode bayar" : "Payment method"}>
                  <option value="transfer">Transfer</option>
                  <option value="qris">QRIS</option>
                  <option value="tunai">{$lang === "id" ? "Tunai" : "Cash"}</option>
                  <option value="lainnya">{$lang === "id" ? "Lainnya" : "Other"}</option>
                </select>
              </label>
              <label class="text-xs space-y-1.5 block flex-1 min-w-40">
                <span class="text-muted-foreground">{$lang === "id" ? "Catatan (opsional)" : "Note (optional)"}</span>
                <input class={cn(inputCls, "rounded-full h-9")} bind:value={rnNote} />
              </label>
            </div>
          </div>
          <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" class={cn(btnBase, btnOutline, "rounded-full")} onclick={() => (rnFor = null)}>{t($lang, "cancel")}</button>
            <button type="button" class={cn(btnBase, btnDefault, "rounded-full")} onclick={submitRenew} disabled={rnBusy}>{t($lang, "renewBtn")}</button>
          </div>
        </div>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet usersTab()}
  <div class="space-y-4">
    <div class={cn(cardCls, "rounded-[12px]")}>
      <div class={cn(cardHeadCls, "pb-3")}><div class={cn(cardTitleCls, "text-sm flex items-center gap-2")}><UserPlus class="h-4 w-4" />{t($lang, "addUser")}</div></div>
      <div class="px-6 flex flex-wrap items-end gap-3">
        <label class="text-xs space-y-1.5 block">
          <span class="text-muted-foreground">{t($lang, "name")}</span>
          <input class={cn(inputCls, "rounded-full h-9 w-40")} bind:value={utName} />
        </label>
        <label class="text-xs space-y-1.5 block">
          <span class="text-muted-foreground">{t($lang, "email")}</span>
          <input class={cn(inputCls, "rounded-full h-9 w-52")} type="email" bind:value={utEmail} />
        </label>
        <label class="text-xs space-y-1.5 block">
          <span class="text-muted-foreground">{t($lang, "loginPassword")}</span>
          <input class={cn(inputCls, "rounded-full h-9 w-40")} type="password" bind:value={utPassword} placeholder="min. 8" />
        </label>
        <div class="inline-flex max-w-full shrink-0 select-none flex-row items-center rounded-full p-0.5 bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)]" role="group" aria-label="Role">
          {#each [{ id: "client" as const, label: "Client" }, { id: "admin" as const, label: "Admin" }] as item (item.id)}
            <button type="button" aria-pressed={utRole === item.id} class={cn("relative z-10 inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium cursor-pointer transition-colors", utRole === item.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-accent/60")} onclick={() => (utRole = item.id)}>{item.label}</button>
          {/each}
        </div>
        <button type="button" class={cn(btnBase, btnDefault, "rounded-full h-9")} onclick={utCreate} disabled={utBusy}>
          <Plus class="h-3.5 w-3.5 mr-1" />{t($lang, "create")}
        </button>
      </div>
    </div>

    <div class="space-y-2">
      {#each users as u (u.id)}
        <div class={cn(cardCls, "rounded-[12px]", u.isActive === false ? "opacity-50" : "")}>
          <div class="px-6 p-3.5 flex items-center gap-3 flex-wrap">
            <div class="h-8 w-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-xs font-bold">
              {u.name.split(" ").filter(Boolean).map((w) => w[0]).slice(0, 2).join("")}
            </div>
            <div class="flex-1 min-w-0">
              <div class="text-sm font-medium">{u.name}</div>
              <div class="text-[11px] text-muted-foreground">{u.email}</div>
            </div>
            <span class={cn(badgeOutlineCls, "rounded-full text-[10px] capitalize")}>{u.role}</span>
            <label class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              {t($lang, "tariffPerUser")}
              <input
                class={cn(inputCls, "h-7 w-24 rounded-full text-[11px] tabular-nums")} inputmode="numeric"
                value={String(u.rateRpPerKwh)}
                onblur={(e) => { const v = Number(e.currentTarget.value); if (v && v !== u.rateRpPerKwh) utSetTariff(u, v); }}
              />
            </label>
            <button type="button" class={cn(btnBase, btnGhost, btnSm, "rounded-full text-[11px] h-7")} onclick={() => { utResetFor = u; utNewPass = ""; }}>
              <KeyRound class="h-3 w-3 mr-1" />{t($lang, "resetPassword")}
            </button>
            <button type="button" class={cn(btnBase, btnGhost, btnSm, "rounded-full text-[11px] h-7")} onclick={() => utToggle(u)}>
              {u.isActive === false ? t($lang, "activateUser") : t($lang, "deactivate")}
            </button>
          </div>
        </div>
      {/each}
    </div>

    {#if utResetFor}
      <div class="fixed inset-0 z-50">
        <button type="button" aria-label={t($lang, "cancel")} class="absolute inset-0 h-full w-full bg-black/50 data-[state=open]:animate-in data-[state=open]:fade-in-0" onclick={() => (utResetFor = null)}></button>
        <div role="dialog" aria-modal="true" aria-label={`${t($lang, "resetPassword")} — ${utResetFor.name}`} class={cn(dialogPanelCls, "sm:max-w-sm rounded-[12px]")}>
          <button type="button" class="absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4" onclick={() => (utResetFor = null)} aria-label={t($lang, "cancel")}><X /></button>
          <div class="flex flex-col gap-2 text-center sm:text-left">
            <div class="text-lg leading-none font-semibold text-sm">{t($lang, "resetPassword")} — {utResetFor.name}</div>
            <div class="text-muted-foreground text-sm text-xs">{t($lang, "passwordMin")} · sesi user akan ditutup</div>
          </div>
          <input class={cn(inputCls, "rounded-full h-9")} type="password" placeholder={t($lang, "newPassword")} bind:value={utNewPass} />
          <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" class={cn(btnBase, btnOutline, "rounded-full")} onclick={() => (utResetFor = null)}>{t($lang, "cancel")}</button>
            <button type="button" class={cn(btnBase, btnDefault, "rounded-full")} onclick={utDoReset}>{t($lang, "resetPassword")}</button>
          </div>
        </div>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet auditTab()}
  {#if auditRows === null}
    <div class="space-y-2">{#each Array(6) as _, i (i)}{@render skeleton("h-10 rounded-xl")}{/each}</div>
  {:else if auditRows.length === 0}
    <div class="grid place-items-center py-20 text-center">
      <History class="h-10 w-10 text-muted-foreground/40" />
      <p class="mt-3 text-sm text-muted-foreground">{t($lang, "auditEmpty")}</p>
    </div>
  {:else}
    <div class={cn(cardCls, "rounded-[12px]")}>
      <div class="px-6 p-0">
        <div class="max-h-[560px] overflow-y-auto" style="scrollbar-width: thin">
          <table class="w-full text-xs">
            <thead class="sticky top-0 bg-card z-10 border-b border-border">
              <tr class="text-left text-muted-foreground">
                <th class="px-4 py-2 font-medium">{t($lang, "auditTime")}</th>
                <th class="px-3 py-2 font-medium">{t($lang, "auditActor")}</th>
                <th class="px-3 py-2 font-medium">{t($lang, "auditAction")}</th>
                <th class="px-3 py-2 font-medium">{t($lang, "auditTarget")}</th>
                <th class="px-4 py-2 font-medium">{t($lang, "auditChange")}</th>
              </tr>
            </thead>
            <tbody>
              {#each auditRows as r (r.id)}
                <tr class="border-b border-border/60 hover:bg-muted/40">
                  <td class="px-4 py-2 whitespace-nowrap text-muted-foreground">{fmtDateTime(r.ts)}</td>
                  <td class="px-3 py-2 font-medium">{r.actor}</td>
                  <td class="px-3 py-2">
                    <span class={cn("inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold border", r.status === "fail" || r.status === "denied" || r.status === "rejected" ? "text-destructive border-destructive/30" : "border-border")}>{r.action}</span>
                  </td>
                  <td class="px-3 py-2 text-muted-foreground">{r.target ?? "—"}</td>
                  <td class="px-4 py-2 text-muted-foreground">{r.oldVal || r.newVal ? `${r.oldVal ?? "—"} → ${r.newVal ?? "—"}` : (r.detail ?? "—")}</td>
                </tr>
              {/each}
              {#if filteredAudit.length === 0}
                <tr><td colspan="5" class="px-4 py-8 text-center text-muted-foreground">{t($lang, "auditEmpty")}</td></tr>
              {/if}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  {/if}
{/snippet}

<div class="space-y-5">
  <div class="sticky top-[var(--stick-offset,72px)] z-50 flex justify-center pointer-events-none isolate">
    <div class="pointer-events-auto max-w-full overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div class="inline-flex max-w-full shrink-0 select-none flex-row items-center rounded-full p-0.5 bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border)] [&>button]:h-9 [&>button]:text-sm" role="group" aria-label="Sections">
        {#each chipsDerived as c, i (c.id)}
          {#if i > 0}<span aria-hidden="true" class="h-3.5 w-px shrink-0 bg-border"></span>{/if}
          <button type="button" aria-pressed={activeChip === c.id} class={cn("relative z-10 inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-[9px] text-[13px] font-medium cursor-pointer transition-colors", activeChip === c.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-accent/60")} onclick={() => jump(c.id)}>
            <span aria-hidden="true" class="inline-flex size-3.5 shrink-0 items-center justify-center"><c.icon class="h-3.5 w-3.5" /></span>
            <span class="whitespace-nowrap pl-2">{c.label}</span>
          </button>
        {/each}
      </div>
    </div>
  </div>

  <section id="admin-overview" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(LayoutDashboard, t($lang, "tabOverview"))}
    {@render overviewTab()}
  </section>
  <section id="admin-onboard" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(Plus, t($lang, "tabOnboard"))}
    {@render onboardWizard()}
  </section>
  <section id="admin-devices" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(RadioTower, t($lang, "tabDevices"))}
    {@render deviceMgmt()}
  </section>
  <section id="admin-profiles" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(Cpu, $lang === "id" ? "Profil & Peta Register" : "Profiles & Register Maps")}
    <AdminFeatures section="profiles" />
  </section>
  <section id="admin-users" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(UserPlus, t($lang, "tabUsers"))}
    {@render usersTab()}
  </section>
  <section id="admin-biz" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(Wallet, t($lang, "bizTitle"))}
    <AdminFeatures section="business" />
  </section>
  <div class="grid items-start gap-5 xl:grid-cols-2">
    <section id="admin-plans" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
      {@render sectionHeader(Wallet, $lang === "id" ? "Paket & Harga" : "Plans & Pricing")}
      <AdminFeatures section="plans" />
    </section>
    <section id="admin-coupons" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
      {@render sectionHeader(TicketPercent, $lang === "id" ? "Kupon" : "Coupons")}
      <AdminFeatures section="coupons" />
    </section>
  </div>
  <section id="admin-broadcast" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(Megaphone, "Broadcast")}
    <AdminFeatures section="broadcast" />
  </section>
  <section id="admin-assist" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(LifeBuoy, $lang === "id" ? "Bantuan User" : "User Assist")}
    <AdminFeatures section="assist" />
  </section>
  <section id="admin-audit" class="scroll-mt-[calc(var(--stick-offset,72px)+52px)]">
    {@render sectionHeader(History, t($lang, "tabAudit"))}
    {@render auditTab()}
  </section>
</div>
