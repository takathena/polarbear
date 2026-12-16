<script lang="ts">
  // AdminFeatures — port admin-features.tsx (A1 bisnis, A2 kupon, A3 broadcast,
  // A4 bantuan user, A5 paket&pembayaran, profil & peta register).
  // Satu komponen default; Admin.svelte memilih section lewat prop `section`
  // (pengganti named export React *Tab). Semua section adalah {#snippet} di file ini.
  import { onMount } from "svelte";
  import {
    Plus, TicketPercent, Send, Megaphone, LifeBuoy, Wallet, Copy, Check, Trash2,
    Search, Eye, RefreshCw, Receipt, Save, MessageCircle, Pencil, X,
  } from "lucide-svelte";
  import { toast } from "../lib/toast";
  import { cn } from "../lib/utils";
  import { t } from "../lib/i18n";
  import PlotlyChart from "./PlotlyChart.svelte";
  import { lang, devices, bumpRefresh, setSession } from "../lib/store";
  import { pbGet, pbPost, fmtRp, fmtDate, fmtDateTime, type PlanRow, type PaymentRow } from "../lib/pb";

  let { section }: { section: "business" | "coupons" | "broadcast" | "assist" | "plans" | "profiles" } = $props();

  const L = (id: string, en: string) => ($lang === "id" ? id : en);

  // ---------- native pengganti shadcn (kelas verbatim dari ui/button|input|card|badge) ----------
  const btnBase = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[8px] text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive";
  const btnDefault = "bg-primary text-primary-foreground hover:bg-[var(--primary-pressed)]";
  const btnOutline = "border border-black/10 bg-background text-[var(--primary-link)] shadow-none hover:bg-[#dfdcd9] hover:text-black dark:border-white/15 dark:bg-transparent dark:text-[var(--primary-link)] dark:hover:bg-white/10 dark:hover:text-white";
  const btnGhost = "rounded-[4px] hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.06]";
  const btnDestructive = "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/40";
  const btnSm = "h-8 gap-1.5 px-3 has-[>svg]:px-2.5";
  const btnIcon = "size-9";
  const inputCls = "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input flex h-9 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive";
  const selectCls = "border-input data-[placeholder]:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50 flex w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 h-9";
  const cardCls = "bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm";
  const cardHeadCls = "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6";
  const cardTitleCls = "leading-none font-semibold";
  const badgeOutlineCls = "inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden text-foreground";

  // ================= A1 — Dashboard Bisnis =================
  type Stats = {
    mrrNow: number; mrrPrev: number; growthPct: number | null;
    activeDevices: number; expiredDevices: number;
    revenueThisMonth: number; paymentsThisMonthCount: number;
    registrationsThisMonth: { day: string; count: number }[];
    deviceRegistrationsThisMonth: { day: string; count: number }[];
    recentPayments: { id: string; paidAt: string; amountRp: number; method: string; plan: string; deviceName: string }[];
    expiring: { deviceId: string; deviceName: string; ownerName: string | null; ownerEmail: string | null; expiresAt: string; daysLeft: number; priceRp: number }[];
    revenue12: { month: string; total: number }[];
  };
  let bizStats = $state<Stats | null>(null);
  const loadBiz = () => { pbGet<Stats>("/api/admin/stats").then((s) => (bizStats = s)).catch(() => (bizStats = null)); };
  const dayFmt = (day: string) => new Intl.DateTimeFormat($lang === "id" ? "id-ID" : "en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(new Date(`${day}T12:00:00`));
  const monthFmt = (m: string) => new Intl.DateTimeFormat($lang === "id" ? "id-ID" : "en-US", { month: "long", year: "numeric" }).format(new Date(`${m}-02T00:00:00`));
  const monthShort = (m: string) => new Intl.DateTimeFormat($lang === "id" ? "id-ID" : "en-US", { month: "short", year: "2-digit" }).format(new Date(`${m}-02T00:00:00`));

  // ================= A2 — Kupon & Promo =================
  type Coupon = { id: string; code: string; kind: string; value: number; maxUses: number; usedCount: number; active: boolean; validUntil: string | null; note: string | null; createdAt: string };
  type Redemption = { couponId: string; deviceId: string; deviceName: string; daysAdded: number; appliedBy: string; appliedAt: string };
  let coupRows = $state<Coupon[] | null>(null);
  let coupReds = $state<Redemption[]>([]);
  let coupKind = $state<"extra_days" | "percent_discount">("extra_days");
  let coupValue = $state("7");
  let coupCode = $state("");
  let coupNote = $state("");
  let coupApplyCode = $state("");
  let coupApplyDev = $state("none");
  const loadCoupons = () => {
    pbGet<{ coupons: Coupon[]; redemptions: Redemption[] }>("/api/admin/coupons")
      .then((d) => { coupRows = d.coupons; coupReds = d.redemptions; })
      .catch(() => (coupRows = []));
  };
  const createCoupon = async () => {
    try {
      const r = await pbPost<{ code: string }>("/api/admin/coupons", {
        action: "create", kind: coupKind, value: Number(coupValue), code: coupCode.trim() || undefined, note: coupNote.trim() || undefined,
      });
      toast.success(`${L("Kupon dibuat", "Coupon created")}: ${r.code}`);
      coupCode = ""; coupNote = ""; loadCoupons();
    } catch (e) {
      const err = (e as { data?: { error?: string } }).data?.error;
      toast.error(err === "code_exists" ? L("Kode sudah dipakai", "Code already exists") : L("Gagal membuat kupon", "Failed"));
    }
  };
  const applyCoupon = async () => {
    if (coupApplyDev === "none" || !coupApplyCode.trim()) return;
    try {
      const r = await pbPost<{ message: string }>("/api/admin/coupons", { action: "apply", code: coupApplyCode.trim().toUpperCase(), deviceId: coupApplyDev });
      toast.success(r.message); loadCoupons(); bumpRefresh();
    } catch (e) {
      const err = (e as { data?: { error?: string } }).data?.error;
      toast.error(err === "coupon_exhausted" ? L("Kuota kupon habis", "Coupon exhausted")
        : err === "coupon_expired" ? L("Kupon kedaluwarsa", "Coupon expired")
        : err === "coupon_inactive" ? L("Kupon nonaktif", "Coupon inactive")
        : err === "no_subscription" ? L("Device tidak punya langganan", "Device has no subscription")
        : L("Kode tidak ditemukan", "Unknown code"));
    }
  };

  // ================= A3 — Broadcast Telegram =================
  type BroadcastRow = { id: string; title: string; target: string; status: string; sent: string; createdAt: string };
  type BroadcastDetail = {
    title: string; body: string; target: string; createdAt: string; status: string;
    summary: { total: number; sent: number; failed: number; skipped: number };
    recipients: { status: string; name: string; email: string; detail: string | null; sentAt: string | null }[];
  };
  let bcRows = $state<BroadcastRow[]>([]);
  let bcTitle = $state("");
  let bcBody = $state("");
  let bcTarget = $state<"all" | "active" | "expired">("all");
  let bcBusy = $state(false);
  let bcDetail = $state<BroadcastDetail | null>(null);
  const loadBroadcasts = () => { pbGet<{ broadcasts: BroadcastRow[] }>("/api/admin/broadcast").then((d) => (bcRows = d.broadcasts)).catch(() => {}); };
  const sendBroadcast = async () => {
    bcBusy = true;
    try {
      const r = await pbPost<{ recipients: number; result: { sent: number; failed: number; skipped: number } }>("/api/admin/broadcast", { title: bcTitle, body: bcBody, target: bcTarget, sendNow: true });
      toast.success(`${L("Terbasis ke", "Delivered to")} ${r.recipients} ${L("penerima", "recipients")} — ${r.result.sent} terkirim, ${r.result.skipped} tanpa Telegram, ${r.result.failed} gagal`);
      bcTitle = ""; bcBody = ""; loadBroadcasts();
    } catch { toast.error(L("Gagal mengirim", "Send failed")); }
    bcBusy = false;
  };

  // ================= A4 — Bantuan User =================
  type AssistUserRow = { id: string; name: string; email: string; role: string; isActive: boolean; devices: number; createdAt: string };
  let assistUsers = $state<AssistUserRow[]>([]);
  let assistSearch = $state("");
  let assistTempPw = $state<{ email: string; pw: string } | null>(null);
  const loadAssist = () => {
    pbGet<{ users: AssistUserRow[] }>(`/api/admin/users?search=${encodeURIComponent(assistSearch)}`)
      .then((d) => (assistUsers = d.users)).catch(() => {});
  };
  const resetPwAssist = async (u: AssistUserRow) => {
    try {
      const r = await pbPost<{ tempPassword: string }>("/api/admin/users", { action: "reset-password", userId: u.id });
      assistTempPw = { email: u.email, pw: r.tempPassword };
    } catch { toast.error(L("Gagal reset", "Reset failed")); }
  };
  const impersonate = async (u: AssistUserRow) => {
    try {
      await pbPost("/api/admin/impersonate", { userId: u.id });
      const me = await pbGet<{ user: { id: string; name: string; email: string; role: "client" | "admin"; impersonated?: boolean; rateRpPerKwh: number; locale: "id" | "en"; botToken: string | null; chatId: string | null; telegramEnabled: boolean; telegramEvents: string } }>("/api/auth/me");
      setSession({ ...me.user, impersonated: true });
      bumpRefresh();
      toast.success(`${L("Mode bantuan untuk", "Assist mode for")} ${u.email}`);
    } catch { toast.error(L("Gagal masuk mode bantuan", "Failed to start assist mode")); }
  };
  // search berubah -> muat ulang (debounce pendek; React langsung per ketik)
  $effect(() => {
    if (section !== "assist") return;
    assistSearch;
    const timer = setTimeout(loadAssist, 300);
    return () => clearTimeout(timer);
  });

  // ================= Profil inverter & peta register =================
  type ProfileFull = { key: string; vendor: string; model: string; protocol: string; baudrate: number; description: string | null; decoderJson: string; writableJson: string; metricsJson: string; deviceCount: number };
  type DecRow = { i: string; k: string; t: string; s: string; o: string };
  type HoldRow = { i: string; k: string };
  const DEC_TYPES = ["u16", "s16", "u32", "s32", "u32r", "s32r"];
  const emptyDecRow = (): DecRow => ({ i: "", k: "", t: "u16", s: "1", o: "" });
  function prettyJson(raw: string, fallback: string): string {
    try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return fallback; }
  }
  function jsonValid(txt: string): boolean {
    try { JSON.parse(txt); return true; } catch { return false; }
  }
  function mapErr(e: unknown): string {
    const err = (e as { data?: { error?: string; detail?: string } })?.data;
    const raw = String(err?.detail ?? err?.error ?? "");
    if (raw.startsWith("profile_in_use:")) return L(`Profil masih dipakai ${raw.slice("profile_in_use:".length)} perangkat — pindahkan dulu perangkatnya.`, `Profile is still used by ${raw.slice("profile_in_use:".length)} devices — move them first.`);
    if (raw === "profile_exists") return L("Key profil sudah dipakai profil lain.", "Profile key already in use.");
    if (raw === "invalid_key_format") return L("Key hanya boleh huruf kecil, angka, - dan _ (3–60 karakter).", "Key may only contain lowercase letters, digits, - and _ (3–60 chars).");
    if (raw === "vendor_model_required") return L("Vendor dan model wajib diisi.", "Vendor and model are required.");
    if (raw.startsWith("decoder_json_invalid")) return L("Peta register (decoder) tidak valid: ", "Invalid register map (decoder): ") + raw.slice("decoder_json_invalid: ".length);
    if (raw.startsWith("writable_json_invalid")) return L("Konfigurasi writable tidak valid: ", "Invalid writable config: ") + raw.slice("writable_json_invalid: ".length);
    if (raw.startsWith("metrics_json_invalid")) return L("Metrics JSON tidak valid: ", "Invalid metrics JSON: ") + raw.slice("metrics_json_invalid: ".length);
    return L("Gagal menyimpan profil", "Failed to save profile");
  }
  let profList = $state<ProfileFull[] | null>(null);
  let profEditingKey = $state<string | null>(null);
  let profConfirmDeleteKey = $state<string | null>(null);
  let profBusy = $state(false);
  let fKey = $state("");
  let fVendor = $state("");
  let fModel = $state("");
  let fProtocol = $state("modbus-rtu");
  let fBaud = $state("9600");
  let fDesc = $state("");
  let inputRows = $state<DecRow[]>([]);
  let holdingRows = $state<HoldRow[]>([]);
  let writableText = $state("[]");
  let metricsText = $state("[]");
  const profIsNew = $derived(profEditingKey === "__new__");
  const writableOk = $derived(jsonValid(writableText));
  const metricsOk = $derived(jsonValid(metricsText));
  const loadProfiles = async () => {
    const r = await pbGet<{ profiles: ProfileFull[] }>("/api/admin/profiles").catch(() => null);
    profList = r?.profiles ?? [];
  };
  const resetProfForm = () => {
    fKey = ""; fVendor = ""; fModel = ""; fProtocol = "modbus-rtu"; fBaud = "9600"; fDesc = "";
    inputRows = [emptyDecRow()]; holdingRows = []; writableText = "[]"; metricsText = "[]";
  };
  const openCreateProfile = () => { resetProfForm(); profEditingKey = "__new__"; };
  const openEditProfile = (p: ProfileFull) => {
    fKey = p.key; fVendor = p.vendor; fModel = p.model; fProtocol = p.protocol;
    fBaud = String(p.baudrate); fDesc = p.description ?? "";
    try {
      const dec = JSON.parse(p.decoderJson) as { input?: Array<Record<string, unknown>>; holding?: Array<Record<string, unknown>> };
      inputRows = (dec.input ?? []).map((e) => ({ i: String(e.i ?? ""), k: String(e.k ?? ""), t: String(e.t ?? "u16"), s: e.s === undefined ? "" : String(e.s), o: e.o === undefined ? "" : String(e.o) }));
      holdingRows = (dec.holding ?? []).map((e) => ({ i: String(e.i ?? ""), k: String(e.k ?? "") }));
    } catch { inputRows = [emptyDecRow()]; holdingRows = []; }
    writableText = prettyJson(p.writableJson, "[]");
    metricsText = prettyJson(p.metricsJson, "[]");
    profEditingKey = p.key;
  };
  const closeProfForm = () => { profEditingKey = null; profConfirmDeleteKey = null; };
  const buildDecoder = () => ({
    input: inputRows.filter((r) => r.k.trim()).map((r) => {
      const e: Record<string, unknown> = { i: Number(r.i) || 0, k: r.k.trim() };
      if (r.t) e.t = r.t;
      const s = parseFloat(r.s); if (Number.isFinite(s)) e.s = s;
      const o = parseFloat(r.o); if (Number.isFinite(o)) e.o = o;
      return e;
    }),
    holding: holdingRows.filter((r) => r.k.trim()).map((r) => ({ i: Number(r.i) || 0, k: r.k.trim() })),
  });
  const saveProfile = async () => {
    if (!profEditingKey) return;
    if (profIsNew && !/^[a-z0-9][a-z0-9-_]{2,59}$/.test(fKey.trim().toLowerCase())) { toast.error(mapErr({ data: { error: "invalid_key_format" } })); return; }
    if (!fVendor.trim() || !fModel.trim()) { toast.error(L("Vendor dan model wajib diisi.", "Vendor and model are required.")); return; }
    if (!writableOk || !metricsOk) { toast.error(L("JSON writable/metrics belum valid.", "Writable/metrics JSON is not valid yet.")); return; }
    profBusy = true;
    try {
      await pbPost("/api/admin", {
        action: profIsNew ? "profile-create" : "profile-update",
        key: fKey.trim().toLowerCase(), vendor: fVendor.trim(), model: fModel.trim(),
        protocol: fProtocol, baudrate: Number(fBaud) || 9600, description: fDesc.trim(),
        decoderJson: JSON.stringify(buildDecoder()), writableJson: writableText, metricsJson: metricsText,
      });
      toast.success(L("Profil tersimpan", "Profile saved"));
      closeProfForm();
      await loadProfiles();
    } catch (e) { toast.error(mapErr(e)); }
    finally { profBusy = false; }
  };
  const removeProfile = async (p: ProfileFull) => {
    profBusy = true;
    try {
      await pbPost("/api/admin", { action: "profile-delete", key: p.key });
      toast.success(L("Profil dihapus", "Profile deleted"));
      await loadProfiles();
    } catch (e) { toast.error(mapErr(e)); }
    profBusy = false;
    profConfirmDeleteKey = null;
  };
  const profCounts = (p: ProfileFull) => {
    let inp = 0, hold = 0, wr = 0;
    try { const d = JSON.parse(p.decoderJson); inp = Array.isArray(d.input) ? d.input.length : 0; hold = Array.isArray(d.holding) ? d.holding.length : 0; } catch { /* ignore */ }
    try { const w = JSON.parse(p.writableJson); wr = Array.isArray(w) ? w.length : 0; } catch { /* ignore */ }
    return { inp, hold, wr };
  };

  // ================= A5 — Paket & Harga + pembayaran manual =================
  let plans = $state<PlanRow[]>([]);
  let planDraft = $state<Record<string, PlanRow>>({});
  let savingPlanKey = $state<string | null>(null);
  let payments = $state<PaymentRow[]>([]);
  let totalMonth = $state(0);
  let waNumber = $state("");
  let savingWa = $state(false);
  let payBusy = $state(false);
  let payForm = $state({
    deviceId: "", plan: "m1", amount: "", method: "transfer", note: "",
    paidAt: new Date().toISOString().slice(0, 10),
  });
  const loadPlans = async () => {
    const r = await pbGet<{ plans: PlanRow[]; adminWhatsapp: string }>("/api/plans").catch(() => null);
    if (r) {
      plans = r.plans ?? [];
      planDraft = Object.fromEntries((r.plans ?? []).map((p) => [p.key, { ...p }]));
      waNumber = r.adminWhatsapp ?? "";
    }
    const pay = await pbGet<{ payments: PaymentRow[]; totalThisMonth: number }>("/api/admin/payments").catch(() => null);
    if (pay) {
      payments = pay.payments ?? [];
      totalMonth = pay.totalThisMonth ?? 0;
    }
  };
  $effect(() => {
    if (section === "plans" && !payForm.deviceId && $devices[0]) payForm = { ...payForm, deviceId: $devices[0].id };
  });
  const savePlan = async (key: string) => {
    const d = planDraft[key];
    if (!d) return;
    savingPlanKey = key;
    try {
      await pbPost("/api/admin/plans", {
        key, labelId: d.labelId, labelEn: d.labelEn, days: Number(d.days),
        priceRp: Number(d.priceRp), active: d.active,
      });
      toast.success(L("Harga paket disimpan", "Plan price saved"));
      await loadPlans();
    } catch { toast.error(L("Gagal menyimpan paket", "Failed to save plan")); }
    finally { savingPlanKey = null; }
  };
  const saveWa = async () => {
    savingWa = true;
    try {
      await pbPost("/api/admin", { action: "update-settings", adminWhatsapp: waNumber });
      toast.success(L("Nomor WhatsApp admin disimpan", "Admin WhatsApp number saved"));
    } catch { toast.error(L("Gagal menyimpan nomor", "Failed to save number")); }
    finally { savingWa = false; }
  };
  const submitPayment = async () => {
    if (!payForm.deviceId) { toast.error(L("Pilih perangkat", "Pick a device")); return; }
    const amount = Number(payForm.amount);
    if (!(amount > 0)) { toast.error(L("Nominal harus lebih dari 0", "Amount must be above 0")); return; }
    payBusy = true;
    try {
      await pbPost("/api/admin", {
        action: "record-payment", deviceId: payForm.deviceId, plan: payForm.plan,
        amountRp: amount, method: payForm.method, note: payForm.note, paidAt: payForm.paidAt,
      });
      toast.success(L("Pembayaran dicatat", "Payment recorded"));
      payForm = { ...payForm, amount: "", note: "" };
      await loadPlans();
    } catch { toast.error(L("Gagal mencatat pembayaran", "Failed to record payment")); }
    payBusy = false;
  };
  const applyPlanPrice = (key: string) => {
    const p = plans.find((x) => x.key === key);
    if (!p) { payForm = { ...payForm, plan: key }; return; }
    payForm = { ...payForm, plan: p.key, amount: String(Math.round(p.priceRp)) };
  };

  onMount(() => {
    if (section === "business") loadBiz();
    else if (section === "coupons") loadCoupons();
    else if (section === "broadcast") loadBroadcasts();
    else if (section === "profiles") loadProfiles();
    else if (section === "plans") loadPlans();
    // assist: dimuat oleh $effect search di atas
  });
</script>

{#snippet skeleton(cls)}
  <div class={cn("bg-accent animate-pulse rounded-md", cls)}></div>
{/snippet}

{#snippet badge(text, cls)}
  <span class={cn(badgeOutlineCls, cls)}>{text}</span>
{/snippet}

{#snippet businessTab()}
  {#if !bizStats}
    <div class="space-y-4">
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {#each Array(4) as _, i (i)}{@render skeleton("h-[118px] rounded-xl")}{/each}
      </div>
      {@render skeleton("h-[150px] rounded-xl")}
      <div class="grid items-start gap-4 xl:grid-cols-2">
        {@render skeleton("h-[300px] rounded-xl")}
        {@render skeleton("h-[300px] rounded-xl")}
      </div>
      {@render skeleton("h-[220px] rounded-xl")}
    </div>
  {:else}
    {@const regTotal = bizStats.registrationsThisMonth.reduce((s, r) => s + r.count, 0)}
    {@const devTotal = bizStats.deviceRegistrationsThisMonth.reduce((s, r) => s + r.count, 0)}
    {@const regToday = bizStats.registrationsThisMonth[bizStats.registrationsThisMonth.length - 1]?.count ?? 0}
    {@const growthText = bizStats.growthPct === null ? "-" : `${bizStats.growthPct >= 0 ? "+" : ""}${bizStats.growthPct.toFixed(0)}%`}
    {@const kpis = [
      { label: L("Pendapatan bulan ini", "Revenue this month"), value: fmtRp(bizStats.revenueThisMonth), tone: "#22c55e", caption: `${bizStats.paymentsThisMonthCount} ${L("transaksi", "transactions")}` },
      { label: `MRR ${L("berjalan", "current")}`, value: fmtRp(bizStats.mrrNow), tone: "#38bdf8", caption: `${growthText} ${L("vs bulan lalu", "vs last month")}` },
      { label: L("Client baru bulan ini", "New clients this month"), value: String(regTotal), tone: "#facc15", caption: `${regToday} ${L("hari ini", "today")}` },
      { label: L("Device aktif berlangganan", "Actively subscribed devices"), value: String(bizStats.activeDevices), tone: "var(--ice-strong)", caption: `${bizStats.expiredDevices} ${L("kedaluwarsa/dicabut", "expired/revoked")}` },
    ]}
    {@const regTraces = [
      {
        x: bizStats.registrationsThisMonth.map((r) => String(Number(r.day.slice(8)))),
        y: bizStats.registrationsThisMonth.map((r) => r.count),
        text: bizStats.registrationsThisMonth.map((r) => dayFmt(r.day)),
        textposition: "none",
        hovertemplate: "%{text}: %{y:.0f} client<extra></extra>",
        name: `${L("Client baru", "New clients")} · ${regTotal}`,
        type: "bar", marker: { color: "#facc15", opacity: 0.9 },
      },
      {
        x: bizStats.deviceRegistrationsThisMonth.map((r) => String(Number(r.day.slice(8)))),
        y: bizStats.deviceRegistrationsThisMonth.map((r) => r.count),
        text: bizStats.deviceRegistrationsThisMonth.map((r) => dayFmt(r.day)),
        textposition: "none",
        hovertemplate: "%{text}: %{y:.0f} perangkat<extra></extra>",
        name: `${L("Perangkat baru", "New devices")} · ${devTotal}`,
        type: "bar", marker: { color: "#38bdf8", opacity: 0.9 },
      },
    ]}
    {@const revTraces = [{
      x: bizStats.revenue12.map((r) => monthShort(r.month)),
      y: bizStats.revenue12.map((r) => r.total),
      text: bizStats.revenue12.map((r) => monthFmt(r.month)),
      textposition: "none",
      hovertemplate: "%{text}: Rp %{y:.0f}<extra></extra>",
      name: L("Pendapatan diterima", "Payments received"),
      type: "bar", marker: { color: "#38bdf8", opacity: 0.9 },
    }]}
    <div class="space-y-4">
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {#each kpis as k (k.label)}
          <div class="pb-card p-5">
            <div class="flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
              <span class="h-1.5 w-1.5 shrink-0 rounded-full" style={`background: ${k.tone}`}></span>{k.label}
            </div>
            <div class="stat-num mt-3 truncate text-[30px] font-bold leading-none tracking-tight" style={`color: ${k.tone}`}>{k.value}</div>
            <div class="mt-2.5 text-[13px] text-muted-foreground">{k.caption}</div>
          </div>
        {/each}
      </div>

      <div class={cardCls}>
        <div class={cn(cardHeadCls, "pb-2")}><div class={cardTitleCls}>{L("Langganan habis dalam 7 hari", "Expiring within 7 days")}</div></div>
        <div class="px-6 space-y-1.5">
          {#if bizStats.expiring.length === 0}<p class="text-xs text-muted-foreground">{L("Tidak ada — semua aman minggu ini.", "None — all clear this week.")}</p>{/if}
          {#each bizStats.expiring as e (e.deviceId)}
            <div class="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span class="truncate">
                <span class="font-medium">{e.deviceName}</span>
                {#if e.ownerEmail}<span class="text-[11px] text-muted-foreground"> · {e.ownerName ?? e.ownerEmail}</span>{/if}
              </span>
              <span class="flex items-center gap-2 text-xs">
                <span class="text-muted-foreground">H-{e.daysLeft} · {fmtDate(e.expiresAt)}</span>
                <span class="font-medium">{fmtRp(e.priceRp)}</span>
              </span>
            </div>
          {/each}
        </div>
      </div>

      <div class="grid items-start gap-4 xl:grid-cols-2">
        <div class={cardCls}>
          <div class={cn(cardHeadCls, "pb-2")}><div class={cardTitleCls}>{L("Client & perangkat baru bulan ini", "New clients & devices this month")}</div></div>
          <div class="px-6">
            <PlotlyChart data={regTraces} layout={{ barmode: "group" }} style="height:220px;width:100%" />
          </div>
        </div>
        <div class={cardCls}>
          <div class={cn(cardHeadCls, "pb-2")}><div class={cardTitleCls}>{L("Pembayaran diterima 12 bulan terakhir", "Payments received, last 12 months")}</div></div>
          <div class="px-6">
            <PlotlyChart data={revTraces} style="height:220px;width:100%" />
          </div>
        </div>
      </div>

      <div class={cardCls}>
        <div class={cn(cardHeadCls, "pb-2")}><div class={cn(cardTitleCls, "flex items-center gap-2")}><Receipt class="h-4 w-4" />{L("Pembayaran terakhir", "Recent payments")}</div></div>
        <div class="px-6 space-y-1.5">
          {#if bizStats.recentPayments.length === 0}<p class="text-xs text-muted-foreground">{L("Belum ada pembayaran tercatat.", "No payments recorded yet.")}</p>{/if}
          {#each bizStats.recentPayments as p (p.id)}
            <div class="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span class="min-w-0 truncate">
                <span class="font-medium">{p.deviceName}</span>
                <span class="text-[11px] text-muted-foreground"> · {fmtDateTime(p.paidAt)}</span>
              </span>
              <span class="flex shrink-0 items-center gap-2 text-xs">
                <span class="text-muted-foreground">{p.plan} · {p.method}</span>
                <span class="font-medium">{fmtRp(p.amountRp)}</span>
              </span>
            </div>
          {/each}
        </div>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet couponsTab()}
  <div class="space-y-4">
    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}><div class={cn(cardTitleCls, "flex items-center gap-2")}><TicketPercent class="h-4 w-4" /> {L("Buat kupon", "Create coupon")}</div></div>
      <div class="px-6 space-y-3">
        <div class="flex flex-wrap items-center gap-2">
          <div class="w-48">
            <select class={cn(selectCls, "h-9 rounded-xl text-xs")} bind:value={coupKind} onchange={(e) => { coupValue = e.currentTarget.value === "extra_days" ? "7" : "50"; }} aria-label={L("Jenis kupon", "Coupon kind")}>
              <option value="extra_days">{L("Tambah hari gratis", "Extra free days")}</option>
              <option value="percent_discount">{L("Potongan persen (catatan)", "Percent discount (recorded)")}</option>
            </select>
          </div>
          <input class={cn(inputCls, "rounded-xl h-9 w-20")} bind:value={coupValue} inputmode="numeric" aria-label="value" />
          <input class={cn(inputCls, "rounded-xl h-9 w-36")} placeholder={L("Kode (opsional)", "Code (optional)")} bind:value={coupCode} oninput={(e) => (coupCode = e.currentTarget.value.toUpperCase())} />
          <input class={cn(inputCls, "rounded-xl h-9 w-44")} placeholder={L("Catatan", "Note")} bind:value={coupNote} />
          <button type="button" class={cn(btnBase, btnDefault, btnSm, "h-9 rounded-xl")} onclick={createCoupon}><Plus class="h-3.5 w-3.5" /> {L("Buat", "Create")}</button>
        </div>
        <div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span class="text-xs text-muted-foreground">{L("Terapkan ke device:", "Apply to device:")}</span>
          <div class="w-52">
            <select class={cn(selectCls, "h-9 rounded-xl text-xs")} bind:value={coupApplyDev} aria-label={L("Pilih device", "Pick a device")}>
              <option value="none">{L("Pilih device…", "Pick a device…")}</option>
              {#each $devices as d (d.id)}<option value={d.id}>{d.name}{d.owner ? ` — ${d.owner.name}` : ""}</option>{/each}
            </select>
          </div>
          <input class={cn(inputCls, "rounded-xl h-9 w-32")} placeholder="KODE" bind:value={coupApplyCode} oninput={(e) => (coupApplyCode = e.currentTarget.value.toUpperCase())} />
          <button type="button" class={cn(btnBase, btnOutline, btnSm, "h-9 rounded-xl")} onclick={applyCoupon} disabled={coupApplyDev === "none"}>{L("Terapkan", "Apply")}</button>
        </div>
      </div>
    </div>

    {#if !coupRows}
      <div class="space-y-1.5">{#each Array(4) as _, i (i)}{@render skeleton("h-10 rounded-xl")}{/each}</div>
    {:else}
      <div class={cardCls}>
        <div class={cn(cardHeadCls, "pb-2")}><div class={cardTitleCls}>{L("Daftar kupon", "Coupons")}</div></div>
        <div class="px-6 space-y-1.5">
          {#if coupRows.length === 0}<p class="text-xs text-muted-foreground">{L("Belum ada kupon.", "No coupons yet.")}</p>{/if}
          {#each coupRows as c (c.id)}
            <div class="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span class="flex items-center gap-2">
                <code class="rounded-lg bg-muted px-2 py-0.5 font-mono text-xs font-bold">{c.code}</code>
                <span class="text-xs text-muted-foreground">
                  {c.kind === "extra_days" ? `+${c.value} ${L("hari", "days")}` : `${c.value}%`}
                  {c.maxUses > 0 ? ` · ${c.usedCount}/${c.maxUses}` : ` · ${c.usedCount}`}
                  {c.note ? ` · ${c.note}` : ""}
                </span>
              </span>
              <span class="flex items-center gap-2">
                {#if !c.active}{@render badge(L("nonaktif", "inactive"), "")}{/if}
                {#if c.active}
                  <button type="button" class={cn(btnBase, btnGhost, btnSm, "h-7 rounded-full px-2 text-foreground")} onclick={async () => { await pbPost("/api/admin/coupons", { action: "disable", id: c.id }); loadCoupons(); }} aria-label={L("Nonaktifkan kupon", "Disable coupon")}><Trash2 class="h-3 w-3" /></button>
                {/if}
              </span>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    {#if coupReds.length > 0}
      <div class={cardCls}>
        <div class={cn(cardHeadCls, "pb-2")}><div class={cardTitleCls}>{L("Riwayat pemakaian", "Redemption history")}</div></div>
        <div class="px-6 space-y-1.5">
          {#each coupReds as r, i (i)}
            <div class="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-xs last:border-0">
              <span>{r.deviceName} — {r.daysAdded > 0 ? `+${r.daysAdded} ${L("hari", "days")}` : L("potongan dicatat", "discount recorded")}</span>
              <span class="text-muted-foreground">{r.appliedBy} · {fmtDateTime(r.appliedAt)}</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet broadcastTab()}
  <div class="space-y-4">
    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}><div class={cn(cardTitleCls, "flex items-center gap-2")}><Megaphone class="h-4 w-4" /> {L("Pengumuman baru", "New announcement")}</div></div>
      <div class="px-6 space-y-3">
        <input class={cn(inputCls, "rounded-xl h-9")} placeholder={L("Judul (mis. Maintenance malam ini)", "Title (e.g. Maintenance tonight)")} bind:value={bcTitle} />
        <textarea class="min-h-24 w-full rounded-xl border border-border bg-transparent px-3 py-2 text-sm" placeholder={L("Isi pesan…", "Message body…")} bind:value={bcBody}></textarea>
        <div class="flex flex-wrap items-center gap-2">
          <div class="w-56">
            <select class={cn(selectCls, "h-9 rounded-xl text-xs")} bind:value={bcTarget} aria-label={L("Target broadcast", "Broadcast target")}>
              <option value="all">{L("Semua user", "All users")}</option>
              <option value="active">{L("Hanya langganan aktif", "Active subscriptions only")}</option>
              <option value="expired">{L("Hanya langganan habis (win-back)", "Expired only (win-back)")}</option>
            </select>
          </div>
          <button type="button" class={cn(btnBase, btnDefault, btnSm, "h-9 rounded-xl")} disabled={bcBusy || !bcTitle.trim() || !bcBody.trim()} onclick={sendBroadcast}>
            <Send class="h-3.5 w-3.5" /> {bcBusy ? "…" : L("Kirim sekarang", "Send now")}
          </button>
          <span class="text-[11px] text-muted-foreground">{L("User tanpa Telegram terhubung ditandai dilewati.", "Users without Telegram linked are marked skipped.")}</span>
        </div>
      </div>
    </div>

    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}><div class={cardTitleCls}>{L("Riwayat", "History")}</div></div>
      <div class="px-6 space-y-1.5">
        {#if bcRows.length === 0}<p class="text-xs text-muted-foreground">{L("Belum ada broadcast.", "No broadcasts yet.")}</p>{/if}
        {#each bcRows as b (b.id)}
          <button type="button" class="flex w-full items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0 hover:underline" onclick={async () => { try { bcDetail = await pbGet<BroadcastDetail>(`/api/admin/broadcast?id=${b.id}`); } catch {} }}>
            <span class="truncate">{b.title}</span>
            <span class="flex items-center gap-2 text-[11px] text-muted-foreground">
              {@render badge(b.target, "text-[10px]")}
              {b.sent} {L("terkirim", "sent")} · {fmtDateTime(b.createdAt)}
            </span>
          </button>
        {/each}
      </div>
    </div>

    {#if bcDetail}
      <div class={cardCls}>
        <div class={cn(cardHeadCls, "pb-2 flex-row items-center justify-between space-y-0")}>
          <div class={cardTitleCls}>{bcDetail.title} — {bcDetail.summary.sent}/{bcDetail.summary.total} {L("terkirim", "sent")} · {bcDetail.summary.skipped} {L("dilewati", "skipped")} · {bcDetail.summary.failed} gagal</div>
          <button type="button" class={cn(btnBase, btnGhost, btnSm, "h-7 rounded-full")} onclick={() => (bcDetail = null)} aria-label={L("Tutup", "Close")}>×</button>
        </div>
        <div class="px-6 space-y-1.5">
          {#each bcDetail.recipients as r, i (i)}
            <div class="flex items-center justify-between gap-2 text-xs border-b border-border/60 pb-1 last:border-0">
              <span>{r.email}</span>
              <span class="flex items-center gap-2">
                {@render badge(r.status, "text-[10px]")}
                {#if r.detail}<span class="text-muted-foreground">{r.detail}</span>{/if}
              </span>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet assistTab()}
  <div class="space-y-4">
    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}><div class={cn(cardTitleCls, "flex items-center gap-2")}><LifeBuoy class="h-4 w-4" /> {L("Bantu user lebih cepat", "Help users faster")}</div></div>
      <div class="px-6 space-y-3">
        <div class="relative">
          <Search class="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input class={cn(inputCls, "rounded-xl h-9 pl-8 w-72")} placeholder={L("Cari nama / email…", "Search name / email…")} bind:value={assistSearch} aria-label={L("Cari nama / email…", "Search name / email…")} />
        </div>
        {#if assistTempPw}
          <div class="space-y-1 rounded-xl border border-foreground/40 bg-foreground/10 p-3">
            <div class="text-[11px] font-semibold text-foreground dark:text-foreground">
              {L(`Password sementara untuk ${assistTempPw.email} — TAMPIL SEKALI:`, `Temporary password for ${assistTempPw.email} — SHOWN ONCE:`)}
            </div>
            <div class="flex items-center gap-2">
              <code class="rounded-lg bg-background px-2 py-1 font-mono text-sm font-bold">{assistTempPw.pw}</code>
              <button type="button" class={cn(btnBase, btnGhost, btnIcon, "h-6 w-6")} onclick={() => { navigator.clipboard.writeText(assistTempPw!.pw).catch(() => {}); toast.success("Disalin"); }} aria-label={t($lang, "copy")}><Copy class="h-3 w-3" /></button>
              <button type="button" class={cn(btnBase, btnGhost, btnIcon, "h-6 w-6")} onclick={() => (assistTempPw = null)} aria-label={L("Selesai", "Done")}><Check class="h-3 w-3" /></button>
            </div>
          </div>
        {/if}
        <div class="space-y-1.5">
          {#each assistUsers as u (u.id)}
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
              <span class="flex items-center gap-2">
                <span class="font-medium">{u.name}</span>
                <span class="text-xs text-muted-foreground">{u.email}</span>
                {@render badge(u.role, "text-[10px]")}
                {#if !u.isActive}{@render badge(L("nonaktif", "inactive"), "text-[10px] text-foreground")}{/if}
                <span class="text-[11px] text-muted-foreground">{u.devices} device</span>
              </span>
              <span class="flex items-center gap-2">
                <button type="button" class={cn(btnBase, btnOutline, btnSm, "h-8 rounded-xl text-xs")} onclick={() => resetPwAssist(u)}>
                  <RefreshCw class="h-3 w-3" /> {L("Reset password", "Reset password")}
                </button>
                {#if u.role === "client" && u.isActive}
                  <button type="button" class={cn(btnBase, btnOutline, btnSm, "h-8 rounded-xl text-xs")} onclick={() => impersonate(u)}>
                    <Eye class="h-3 w-3" /> {L("Lihat akun", "View account")}
                  </button>
                {/if}
              </span>
            </div>
          {/each}
        </div>
      </div>
    </div>
  </div>
{/snippet}

{#snippet profilesTab()}
  {#if profList === null}
    <div class="space-y-3">
      {@render skeleton("h-9 w-64 rounded-xl")}
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {#each Array(3) as _, i (i)}{@render skeleton("h-36 rounded-xl")}{/each}
      </div>
    </div>
  {:else}
    <div class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs text-muted-foreground">
          {profList.length} {L("profil inverter", "inverter profiles")} · {L("perubahan peta register langsung berlaku pada ingest berikutnya, tanpa deploy.", "Register map changes apply on the next ingest, no redeploy.")}
        </p>
        <button type="button" class={cn(btnBase, btnDefault, btnSm, "shrink-0 rounded-full text-xs")} onclick={openCreateProfile}><Plus class="h-3.5 w-3.5 mr-1" />{L("Profil baru", "New profile")}</button>
      </div>

      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {#each profList as p (p.key)}
          {@const c = profCounts(p)}
          <div class="pb-card p-4">
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-semibold">{p.vendor} {p.model}</div>
                <div class="font-mono text-[11px] text-muted-foreground">{p.key}</div>
              </div>
              {@render badge(`${p.protocol} · ${p.baudrate}`, "shrink-0 rounded-full text-[10px]")}
            </div>
            {#if p.description}<p class="mt-1.5 line-clamp-1 text-xs text-muted-foreground">{p.description}</p>{/if}
            <div class="mt-2 flex flex-wrap gap-1.5 text-[10px] font-medium text-muted-foreground">
              <span class="rounded-full bg-muted/60 px-2 py-0.5">{c.inp} input</span>
              <span class="rounded-full bg-muted/60 px-2 py-0.5">{c.hold} holding</span>
              <span class="rounded-full bg-muted/60 px-2 py-0.5">{c.wr} writable</span>
              <span class="rounded-full bg-muted/60 px-2 py-0.5">{p.deviceCount} {L("perangkat", "devices")}</span>
            </div>
            <div class="mt-3 flex items-center gap-2">
              <button type="button" class={cn(btnBase, btnOutline, btnSm, "rounded-full text-xs")} onclick={() => openEditProfile(p)}><Pencil class="h-3 w-3 mr-1" />{L("Ubah", "Edit")}</button>
              {#if profConfirmDeleteKey === p.key}
                <button type="button" class={cn(btnBase, btnDestructive, btnSm, "rounded-full text-xs")} disabled={profBusy} onclick={() => removeProfile(p)}>{L("Yakin hapus?", "Confirm delete?")}</button>
                <button type="button" class={cn(btnBase, btnGhost, btnSm, "rounded-full text-xs")} onclick={() => (profConfirmDeleteKey = null)}>{L("Batal", "Cancel")}</button>
              {:else}
                <button type="button" class={cn(btnBase, btnGhost, btnSm, "rounded-full text-xs text-destructive hover:bg-destructive/10 hover:text-destructive")} onclick={() => (profConfirmDeleteKey = p.key)}><Trash2 class="h-3 w-3 mr-1" />{L("Hapus", "Delete")}</button>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      {#if profEditingKey}
        <div class={cardCls}>
          <div class={cn(cardHeadCls, "pb-2")}>
            <div class={cn(cardTitleCls, "flex items-center gap-2")}>
              {profIsNew ? L("Profil baru", "New profile") : `${L("Ubah profil", "Edit profile")} · ${profEditingKey}`}
              <button type="button" aria-label={L("Tutup", "Close")} onclick={closeProfForm} class="ml-auto grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"><X class="h-4 w-4" /></button>
            </div>
          </div>
          <div class="px-6 space-y-4">
            <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">Key (unik)</span>
                <input class={cn(inputCls, "h-9 rounded-xl font-mono text-xs")} disabled={!profIsNew} bind:value={fKey} placeholder="growatt-spf-6000-plus" />
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">Vendor</span>
                <input class={cn(inputCls, "h-9 rounded-xl")} bind:value={fVendor} placeholder="Growatt" />
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">Model</span>
                <input class={cn(inputCls, "h-9 rounded-xl")} bind:value={fModel} placeholder="SPF 6000 Plus" />
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">Protocol</span>
                <select class={cn(selectCls, "h-9 rounded-xl")} bind:value={fProtocol} aria-label="Protocol">
                  <option value="modbus-rtu">Modbus RTU</option>
                  <option value="modbus-tcp">Modbus TCP</option>
                </select>
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="text-muted-foreground">Baudrate</span>
                <input class={cn(inputCls, "h-9 rounded-xl")} type="number" bind:value={fBaud} />
              </label>
              <label class="text-xs space-y-1.5 block sm:col-span-2 xl:col-span-3">
                <span class="text-muted-foreground">{L("Deskripsi", "Description")}</span>
                <input class={cn(inputCls, "h-9 rounded-xl")} bind:value={fDesc} />
              </label>
            </div>

            <div>
              <div class="mb-1.5 flex items-center justify-between">
                <span class="text-xs font-semibold">{L("Peta register input (dibaca gateway)", "Input register map (read by gateway)")}</span>
                <button type="button" class={cn(btnBase, btnOutline, "h-7 rounded-full text-[11px]")} onclick={() => (inputRows = [...inputRows, emptyDecRow()])}><Plus class="h-3 w-3 mr-1" />Register</button>
              </div>
              <p class="mb-2 text-[11px] text-muted-foreground">{L("Idx = nomor register Modbus. Tipe u32/s32 = dua register (word tinggi dulu), u32r/s32r = word rendah dulu. Skala mengalikan nilai mentah, offset ditambah setelah skala (mis. suhu: skala 0.1, offset -100). Baris tanpa nama field diabaikan.", "Idx = Modbus register number. Types u32/s32 = two registers (high word first), u32r/s32r = low word first. Scale multiplies the raw value, offset is added after scaling (e.g. temperature: scale 0.1, offset -100). Rows without a field name are ignored.")}</p>
              <div class="space-y-1.5">
                {#each inputRows as r, idx (idx)}
                  <div class="grid grid-cols-[72px_1fr_92px_72px_72px_28px] items-center gap-1.5">
                    <input class={cn(inputCls, "h-8 rounded-lg font-mono text-xs")} type="number" aria-label="Idx" bind:value={r.i} placeholder="0" />
                    <input class={cn(inputCls, "h-8 rounded-lg font-mono text-xs")} aria-label="Field" bind:value={r.k} placeholder="pv1_w" />
                    <select class={cn(selectCls, "h-8 rounded-lg text-xs")} bind:value={r.t} aria-label="Type">
                      {#each DEC_TYPES as ty (ty)}<option value={ty}>{ty}</option>{/each}
                    </select>
                    <input class={cn(inputCls, "h-8 rounded-lg font-mono text-xs")} type="number" step="any" aria-label="Skala" bind:value={r.s} placeholder="1" />
                    <input class={cn(inputCls, "h-8 rounded-lg font-mono text-xs")} type="number" step="any" aria-label="Offset" bind:value={r.o} placeholder="0" />
                    <button type="button" aria-label={L("Hapus baris", "Remove row")} onclick={() => (inputRows = inputRows.filter((_, i) => i !== idx))} class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"><Trash2 class="h-3.5 w-3.5" /></button>
                  </div>
                {/each}
              </div>
            </div>

            <div>
              <div class="mb-1.5 flex items-center justify-between">
                <span class="text-xs font-semibold">{L("Peta holding register (dibaca balik dari gateway)", "Holding register map (read back from gateway)")}</span>
                <button type="button" class={cn(btnBase, btnOutline, "h-7 rounded-full text-[11px]")} onclick={() => (holdingRows = [...holdingRows, { i: "", k: "" }])}><Plus class="h-3 w-3 mr-1" />Register</button>
              </div>
              <div class="space-y-1.5">
                {#each holdingRows as r, idx (idx)}
                  <div class="grid grid-cols-[72px_1fr_28px] items-center gap-1.5">
                    <input class={cn(inputCls, "h-8 rounded-lg font-mono text-xs")} type="number" aria-label="Idx" bind:value={r.i} placeholder="0" />
                    <input class={cn(inputCls, "h-8 rounded-lg font-mono text-xs")} aria-label="Field" bind:value={r.k} placeholder="max_charge_a" />
                    <button type="button" aria-label={L("Hapus baris", "Remove row")} onclick={() => (holdingRows = holdingRows.filter((_, i) => i !== idx))} class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"><Trash2 class="h-3.5 w-3.5" /></button>
                  </div>
                {/each}
                {#if holdingRows.length === 0}<p class="text-[11px] text-muted-foreground">{L("Belum ada holding register.", "No holding registers yet.")}</p>{/if}
              </div>
            </div>

            <div class="grid items-start gap-4 xl:grid-cols-2">
              <label class="text-xs space-y-1.5 block">
                <span class="flex items-center gap-2 text-muted-foreground">
                  Writable JSON
                  {#if writableOk}<span class="inline-flex items-center gap-1 text-emerald-500"><Check class="h-3 w-3" />{L("valid", "valid")}</span>{:else}<span class="text-destructive">{L("JSON belum valid", "Invalid JSON")}</span>{/if}
                  <button type="button" class="ml-auto text-[11px] font-medium text-primary hover:underline" onclick={() => (writableText = prettyJson(writableText, writableText))}>Format</button>
                </span>
                <textarea class="h-44 w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-[11px] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]" bind:value={writableText} spellcheck={false}></textarea>
              </label>
              <label class="text-xs space-y-1.5 block">
                <span class="flex items-center gap-2 text-muted-foreground">
                  Metrics JSON
                  {#if metricsOk}<span class="inline-flex items-center gap-1 text-emerald-500"><Check class="h-3 w-3" />{L("valid", "valid")}</span>{:else}<span class="text-destructive">{L("JSON belum valid", "Invalid JSON")}</span>{/if}
                  <button type="button" class="ml-auto text-[11px] font-medium text-primary hover:underline" onclick={() => (metricsText = prettyJson(metricsText, metricsText))}>Format</button>
                </span>
                <textarea class="h-44 w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-[11px] leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]" bind:value={metricsText} spellcheck={false}></textarea>
              </label>
            </div>

            <div class="flex items-center gap-2">
              <button type="button" class={cn(btnBase, btnDefault, "h-7 text-[12px] px-3 rounded-full font-medium")} disabled={profBusy || !writableOk || !metricsOk} onclick={saveProfile}>
                <Save class="h-3.5 w-3.5" />{profBusy ? L("Menyimpan", "Saving") : L("Simpan profil", "Save profile")}
              </button>
              <button type="button" class={cn(btnBase, btnOutline, btnSm, "rounded-full text-xs")} onclick={closeProfForm}>{L("Batal", "Cancel")}</button>
              <span class="text-[11px] text-muted-foreground">{L("Perubahan decoder langsung dipakai ingest berikutnya untuk semua perangkat profil ini.", "Decoder changes apply on the next ingest for all devices using this profile.")}</span>
            </div>
          </div>
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet plansTab()}
  <div class="space-y-4">
    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}>
        <div class={cn(cardTitleCls, "flex items-center gap-2")}><Wallet class="h-4 w-4" />{L("Paket & Harga", "Plans & Pricing")}</div>
        <p class="text-[11px] text-muted-foreground">{L("Perubahan langsung berlaku di halaman Langganan dan wizard onboarding. Tidak perlu deploy ulang.", "Changes apply directly to the Subscription page and onboarding wizard. No redeploy needed.")}</p>
      </div>
      <div class="px-6 space-y-2">
        {#if plans.length === 0}
          <div class="space-y-2">{#each Array(3) as _, i (i)}{@render skeleton("h-[76px] rounded-xl")}{/each}</div>
        {/if}
        {#each plans as p (p.key)}
          {@const d = planDraft[p.key] ?? p}
          <div class="grid grid-cols-2 items-end gap-2 rounded-xl border border-border/60 p-3 md:grid-cols-12">
            <label class="col-span-2 text-[10px] space-y-1 md:col-span-2">
              <span class="text-muted-foreground">{L("Nama (ID)", "Name (ID)")}</span>
              <input class={cn(inputCls, "h-8 rounded-lg text-xs")} bind:value={d.labelId} />
            </label>
            <label class="col-span-2 text-[10px] space-y-1 md:col-span-2">
              <span class="text-muted-foreground">{L("Nama (EN)", "Name (EN)")}</span>
              <input class={cn(inputCls, "h-8 rounded-lg text-xs")} bind:value={d.labelEn} />
            </label>
            <label class="text-[10px] space-y-1">
              <span class="text-muted-foreground">{L("Hari", "Days")}</span>
              <input class={cn(inputCls, "h-8 rounded-lg text-xs")} inputmode="numeric" type="number" bind:value={d.days} />
            </label>
            <label class="col-span-2 text-[10px] space-y-1">
              <span class="text-muted-foreground">{L("Harga (Rp)", "Price (Rp)")}</span>
              <input class={cn(inputCls, "h-8 rounded-lg text-xs")} inputmode="numeric" type="number" bind:value={d.priceRp} />
            </label>
            <div class="flex items-center gap-2">
              <button type="button" class={cn(btnBase, d.active ? btnDefault : btnOutline, "h-8 rounded-lg text-[10px]")} onclick={() => (d.active = !d.active)}>
                {d.active ? L("Aktif", "Active") : L("Nonaktif", "Off")}
              </button>
              <button type="button" class={cn(btnBase, btnDefault, "h-7 text-[12px] px-3 rounded-full")} disabled={savingPlanKey === p.key} onclick={() => savePlan(p.key)}>
                <Save class="h-3 w-3" />{savingPlanKey === p.key ? L("Menyimpan", "Saving") : L("Simpan", "Save")}
              </button>
            </div>
            {#if p.isTrial}
              {@render badge(L("Paket trial — dipakai otomatis saat ingest pertama", "Trial plan — auto-applied on first ingest"), "col-span-2 rounded-full text-[9px] md:col-span-12")}
            {/if}
          </div>
        {/each}
      </div>
    </div>

    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}>
        <div class={cn(cardTitleCls, "flex items-center gap-2")}><MessageCircle class="h-4 w-4" />{L("WhatsApp Admin", "Admin WhatsApp")}</div>
        <p class="text-[11px] text-muted-foreground">{L("Dipakai tombol “Perpanjang via WhatsApp” di halaman Langganan. Format internasional tanpa +, contoh 6281234567890.", "Used by the “Renew via WhatsApp” button on the Subscription page. International format without +, e.g. 6281234567890.")}</p>
      </div>
      <div class="px-6 flex flex-wrap items-end gap-2">
        <label class="flex-1 min-w-52 text-[10px] space-y-1">
          <span class="text-muted-foreground">{L("Nomor WhatsApp", "WhatsApp number")}</span>
          <input class={cn(inputCls, "h-9 rounded-lg text-xs")} bind:value={waNumber} placeholder="6281234567890" />
        </label>
        <button type="button" class={cn(btnBase, btnDefault, "h-9 text-[13px] px-4 rounded-full")} disabled={savingWa} onclick={saveWa}>
          <Save class="h-3.5 w-3.5" />{savingWa ? L("Menyimpan", "Saving") : L("Simpan nomor", "Save number")}
        </button>
      </div>
    </div>

    <div class={cardCls}>
      <div class={cn(cardHeadCls, "pb-2")}>
        <div class={cn(cardTitleCls, "flex items-center gap-2")}><Receipt class="h-4 w-4" />{L("Pembayaran Manual", "Manual Payments")}</div>
        <p class="text-[11px] text-muted-foreground">
          {L("Catat transfer/QRIS/tunai yang sudah diterima. Total bulan ini:", "Record received transfer/QRIS/cash. This month's total:")}
          <span class="stat-num font-semibold text-foreground">{fmtRp(totalMonth)}</span>
        </p>
      </div>
      <div class="px-6 space-y-3">
        <div class="grid grid-cols-2 items-end gap-2 rounded-xl border border-border/60 p-3 md:grid-cols-12">
          <label class="col-span-2 text-[10px] space-y-1 md:col-span-3">
            <span class="text-muted-foreground">{L("Perangkat", "Device")}</span>
            <select class={cn(selectCls, "h-8 rounded-lg text-xs")} bind:value={payForm.deviceId} aria-label={L("Perangkat", "Device")}>
              {#each $devices as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
            </select>
          </label>
          <label class="col-span-2 text-[10px] space-y-1">
            <span class="text-muted-foreground">{L("Paket", "Plan")}</span>
            <select class={cn(selectCls, "h-8 rounded-lg text-xs")} value={payForm.plan} onchange={(e) => applyPlanPrice(e.currentTarget.value)} aria-label={L("Paket", "Plan")}>
              {#each plans.filter((x) => x.active && !x.isTrial) as p (p.key)}
                <option value={p.key}>{$lang === "id" ? p.labelId : p.labelEn}</option>
              {/each}
              <option value="custom">{L("Kustom", "Custom")}</option>
            </select>
          </label>
          <label class="col-span-2 text-[10px] space-y-1">
            <span class="text-muted-foreground">{L("Nominal (Rp)", "Amount (Rp)")}</span>
            <input class={cn(inputCls, "h-8 rounded-lg text-xs")} inputmode="numeric" bind:value={payForm.amount} />
          </label>
          <label class="col-span-2 text-[10px] space-y-1">
            <span class="text-muted-foreground">{L("Metode", "Method")}</span>
            <select class={cn(selectCls, "h-8 rounded-lg text-xs")} bind:value={payForm.method} aria-label={L("Metode", "Method")}>
              <option value="transfer">Transfer</option>
              <option value="qris">QRIS</option>
              <option value="tunai">{L("Tunai", "Cash")}</option>
              <option value="lainnya">{L("Lainnya", "Other")}</option>
            </select>
          </label>
          <label class="col-span-2 text-[10px] space-y-1">
            <span class="text-muted-foreground">{L("Tanggal bayar", "Paid date")}</span>
            <input type="date" class={cn(inputCls, "h-8 rounded-lg text-xs")} bind:value={payForm.paidAt} />
          </label>
          <label class="col-span-2 flex-1 text-[10px] space-y-1 md:col-span-4">
            <span class="text-muted-foreground">{L("Catatan", "Note")}</span>
            <input class={cn(inputCls, "h-8 rounded-lg text-xs")} bind:value={payForm.note} />
          </label>
          <div class="col-span-2 md:col-span-12">
            <button type="button" class={cn(btnBase, btnDefault, "h-8 rounded-lg text-xs")} onclick={submitPayment} disabled={payBusy}>
              <Plus class="h-3.5 w-3.5 mr-1" />{L("Catat pembayaran", "Record payment")}
            </button>
          </div>
        </div>

        <div class="max-h-72 space-y-1 overflow-y-auto pr-1">
          {#if payments.length === 0}
            <p class="py-4 text-center text-[11px] text-muted-foreground">{L("Belum ada pembayaran tercatat.", "No payments recorded yet.")}</p>
          {/if}
          {#each payments as p (p.id)}
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 px-2.5 py-2 text-[11px]">
              <div class="min-w-0">
                <span class="font-medium">{p.deviceName}</span>
                <span class="ml-2 text-muted-foreground">{p.plan ?? "custom"} · {p.method}</span>
                {#if p.note}<span class="ml-2 text-muted-foreground">— {p.note}</span>{/if}
              </div>
              <div class="flex items-center gap-3">
                <span class="text-muted-foreground">{fmtDateTime(p.paidAt)}</span>
                <span class="stat-num font-semibold">{fmtRp(p.amountRp)}</span>
              </div>
            </div>
          {/each}
        </div>
      </div>
    </div>
  </div>
{/snippet}

{#if section === "business"}
  {@render businessTab()}
{:else if section === "coupons"}
  {@render couponsTab()}
{:else if section === "broadcast"}
  {@render broadcastTab()}
{:else if section === "assist"}
  {@render assistTab()}
{:else if section === "plans"}
  {@render plansTab()}
{:else if section === "profiles"}
  {@render profilesTab()}
{/if}
