"use client";
// Dashboard — Solar Command Center: live energy flow, gauges, interactive analytics.
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight,
  CloudSun, Cloud, CloudRain, CloudOff, Zap, ChevronUp, ChevronDown,
  Sparkles, Bell, ArrowUpRight,
  PiggyBank, BarChart3, MoreHorizontal, Save,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionButton } from "@/components/polarbear/action-button";
import { ActivityRings } from "@/components/polarbear/activity-rings";
import { useStore } from "@/lib/store";
import { wxLabel } from "@/lib/i18n";
import {
  pbGet, pbPost, fmtW, fmtKwh, fmtKwh2, fmtRp, fmtPct, timeAgo, conditionIconKey,
  type DashboardData, type Lang,
} from "@/lib/pb";
import { EnergyFlow, EnergyBalanceChart, useTween } from "./viz";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

export const WX_ICON = { clear: Sun, partly: CloudSun, cloudy: Cloud, rain: CloudRain, nodata: CloudOff } as const;
export function WxIcon({ cond, size = 4 }: { cond: string; size?: number }) {
  const I = WX_ICON[cond as keyof typeof WX_ICON] ?? CloudSun;
  return <I aria-hidden style={{ width: size * 4, height: size * 4 }} />;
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

function KpiCard({
  icon, tone, label, value, unit, sub, delta, onClick, clickTitle, swapKey,
}: {
  icon: React.ReactNode; tone: string; label: string; value: string; unit?: string;
  sub?: React.ReactNode; delta?: { v: number; label: string } | null;
  onClick?: () => void; clickTitle?: string; swapKey?: string;
}) {
  return (
    <div className={`pb-card flex h-full flex-col p-3.5 overflow-hidden ${onClick ? "cursor-pointer" : ""}`}
      {...(onClick ? { role: "button", tabIndex: 0, title: clickTitle, onClick, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } } : {})}>
      <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        <span className="grid h-7 w-7 shrink-0 place-items-center" style={{ color: tone }}>
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div key={swapKey} className="fade-swap">
        <div className="mt-2 flex items-baseline gap-1.5">
          <span className="stat-num text-[24px] font-bold leading-none tracking-tight">{value}</span>
          {unit && <span className="text-[11px] font-medium text-muted-foreground">{unit}</span>}
        </div>
        <div className="mt-1.5 flex min-h-4 flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {sub}
          {delta && (
            <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold ${delta.v >= 0 ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600 dark:text-rose-400"}`}>
              {delta.v >= 0 ? <ChevronUp className="h-2.5 w-2.5" /> : <ChevronDown className="h-2.5 w-2.5" />}
              {Math.abs(delta.v).toFixed(0)}% {delta.label}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ icon, title, right }: { icon: React.ReactNode; title: string; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-energy">{icon}</span>
        <h3 className="truncate text-sm font-semibold tracking-tight">{title}</h3>
      </div>
      {right}
    </div>
  );
}

/* Arc setengah lingkaran untuk total hemat bulan ini. */
function SavingsArc({ pct, value, lang, rp }: { pct: number; value: number; lang: Lang; rp?: number }) {
  const id = useId().replace(/:/g, "");
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="relative mx-auto w-full max-w-[272px]">
      <svg viewBox="0 0 240 132" className="w-full" role="img" aria-label={`Total hemat ${fmtKwh(value)} kWh`}>
        <defs>
          <linearGradient id={`arc-${id}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--ice)" />
            <stop offset="100%" stopColor="var(--ice-strong)" />
          </linearGradient>
        </defs>
        <path d="M 20 120 A 100 100 0 0 1 220 120" fill="none" stroke="color-mix(in oklab, var(--foreground) 20%, transparent)" strokeWidth="14" strokeLinecap="round" />
        <path
          d="M 20 120 A 100 100 0 0 1 220 120" fill="none" stroke={`url(#arc-${id})`} strokeWidth="14" strokeLinecap="round"
          pathLength={100} strokeDasharray="100" strokeDashoffset={100 - clamped}
          style={{ transition: "stroke-dashoffset 1s cubic-bezier(.22,1,.36,1)" }}
        />
      </svg>
      <div className="absolute inset-x-0 bottom-6 text-center">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "Total hemat", "Total saved")}</div>
        <div key={rp !== undefined ? "rp" : "kwh"} className="stat-num fade-swap mt-0.5 text-[27px] font-bold leading-none">
          {rp !== undefined ? <><span className="text-xs font-bold text-muted-foreground">Rp</span> {fmtRp(rp).replace(/^Rp /, "")}</> : <>{fmtKwh(value)} <span className="text-xs font-medium text-muted-foreground">kWh</span></>}
        </div>
      </div>
    </div>
  );
}

export function DashboardView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, refreshTick, setView } = useStore();
  const [data, setData] = useState<DashboardData | null>(null);
  const [tick, setTick] = useState(0);
  const [alerts, setAlerts] = useState<AlertMini[]>([]);
  const [showToday, setShowToday] = useState(true);
  const [showLive, setShowLive] = useState(true);
  const [showHematRp, setShowHematRp] = useState(false);
  const [goals, setGoals] = useState<{ goalKwh: number; goalAuto: boolean } | null>(null);
  const [goalMenuOpen, setGoalMenuOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  // ponytail: goal Rp hanya konversi dari kWh via tarif, tersimpan tetap monthlyKwh. Tambah kolom server bila goal uang perlu tarif sendiri.
  const [goalRpDraft, setGoalRpDraft] = useState("");
  // ponytail: mode demo ?demo=1 memaksa aliran animasi menyala untuk showcase tanpa data live. Hapus bila tidak perlu.
  const [demoFlow, setDemoFlow] = useState(false);

  const loading = !data || data.device.id !== selectedDeviceId;

  useEffect(() => {
    if (!selectedDeviceId) return;
    let alive = true;
    pbGet<DashboardData>(`/api/dashboard?deviceId=${selectedDeviceId}`)
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) toast.error(L(lang, "Gagal memuat dashboard", "Failed to load dashboard")); });
    pbGet<{ alerts: AlertMini[] }>(`/api/alerts?limit=10`)
      .then((d) => { if (alive) setAlerts(d.alerts ?? []); })
      .catch(() => {});
    pbGet<{ goalKwh: number; goalAuto: boolean }>(`/api/goals?deviceId=${selectedDeviceId}`)
      .then((d) => { if (alive) setGoals(d); })
      .catch(() => { if (alive) setGoals(null); });
    return () => { alive = false; };
  }, [selectedDeviceId, refreshTick, tick, lang]);

  useEffect(() => {
    setDemoFlow(new URLSearchParams(window.location.search).has("demo"));
  }, []);

  useEffect(() => {
    const iv = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    if (!goalMenuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setGoalMenuOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [goalMenuOpen]);

  // Ringkasan bergantian hari/bulan tiap 5 detik; klik kartu mempercepat ganti dan mereset timer.
  useEffect(() => {
    const t = setTimeout(() => setShowToday((v) => !v), 5000);
    return () => clearTimeout(t);
  }, [showToday]);

  // 4 kartu KPI bergantian live/hari ini tiap 5 detik; klik kartu mana pun mengganti semua dan mereset timer.
  useEffect(() => {
    const t = setTimeout(() => setShowLive((v) => !v), 5000);
    return () => clearTimeout(t);
  }, [showLive]);

  // Gauge hemat bergantian kWh/rupiah tiap 5 detik; klik kartu mengganti dan mereset timer.
  useEffect(() => {
    const t = setTimeout(() => setShowHematRp((v) => !v), 5000);
    return () => clearTimeout(t);
  }, [showHematRp]);

  const monthly = useMemo(() => data?.daily30 ?? [], [data]);
  const monthTotals = useMemo(() => {
    const hemat = monthly.reduce((s, d) => s + d.hematKwh, 0);
    const load = monthly.reduce((s, d) => s + d.loadKwh, 0);
    const grid = monthly.reduce((s, d) => s + d.gridImportKwh, 0);
    const ind = load > 0 ? Math.max(0, Math.min(100, ((load - grid) / load) * 100)) : 100;
    return { hemat, load, grid, ind };
  }, [monthly]);

  // Activity Rings: 7 hari terakhir dari daily30 — ring luar hemat bulan berjalan (kumulatif s/d hari itu), ring dalam hemat hari itu.
  const ringDays = (data?.daily30 ?? []).slice(-7).map((d) => {
    const cum = (data?.daily30 ?? []).filter((x) => x.day.slice(0, 7) === d.day.slice(0, 7) && x.day <= d.day).reduce((s, x) => s + x.hematKwh, 0);
    const mul = showHematRp ? (data?.rate || 1444.7) : 1;
    const dt = new Date(d.day + "T12:00:00");
    return {
      key: d.day,
      label: new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { weekday: "narrow" }).format(dt),
      title: new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { day: "numeric", month: "long", year: "numeric" }).format(dt),
      values: [cum * mul, d.hematKwh * mul],
    };
  });

  const pvLive = useTween(data?.now?.pvW ?? 0);
  const loadLive = useTween(data?.now?.loadW ?? 0);

  if (!selectedDeviceId) {
    return (
      <div className="pb-card grid place-items-center p-14 text-center text-sm text-muted-foreground">
        {L(lang, "Pilih perangkat terlebih dahulu di sidebar.", "Select a device in the sidebar first.")}
      </div>
    );
  }
  if (loading || !data) return <SkeletonGrid />;

  const n = data.now;
  const today = data.today;
  const rate = data.rate || 1444.7;
  const sunnyPot = data.sunnyPotentialKwh;
  const wxToday = data.weather[0];
  // Kartu utama = cuaca jam berjalan (baris yang sama dengan strip per jam) supaya gif, label, dan suhu sinkron.
  const wxNow = data.weatherHourly?.[0];
  const wxInId = data.device.lat != null && data.device.lon != null && data.device.lat >= -11 && data.device.lat <= 6 && data.device.lon >= 95 && data.device.lon <= 141;
  const wxKey = conditionIconKey(wxNow?.condition ?? wxToday?.condition ?? "");
  const online = data.device.status === "online" && !!n;
  const flowOnline = online || demoFlow;
  const independence = today.loadKwh > 0 ? Math.max(0, Math.min(100, ((today.loadKwh - today.gridImportKwh) / today.loadKwh) * 100)) : 100;
  const selfUse = today.pvKwh > 0 ? Math.max(0, Math.min(100, ((today.pvKwh - today.battChargeKwh) / today.pvKwh) * 100)) : 0;

  // Target bulanan dari pengaturan goals (server); fallback rata-rata hemat 7 hari.
  const fallbackDaily = data.avg7dHemat > 0 ? data.avg7dHemat : today.hematKwh;
  const monthDays = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
  const monthTarget = goals?.goalKwh && goals.goalKwh > 0 ? goals.goalKwh : fallbackDaily * monthDays;
  const dailyTarget = goals?.goalKwh && goals.goalKwh > 0 ? goals.goalKwh / 30 : fallbackDaily;
  const remainingTarget = Math.max(0, monthTarget - data.monthHematKwh);
  const arcPct = monthTarget > 0 ? (data.monthHematKwh / monthTarget) * 100 : 0;

  const reloadGoals = () => {
    if (!selectedDeviceId) return;
    pbGet<{ goalKwh: number; goalAuto: boolean }>(`/api/goals?deviceId=${selectedDeviceId}`).then(setGoals).catch(() => {});
  };
  const saveGoal = async () => {
    const v = parseFloat(goalDraft.replace(",", "."));
    if (!selectedDeviceId || !Number.isFinite(v) || v < 5 || v > 10000) {
      toast.error(L(lang, "Goal harus 5 sampai 10.000 kWh", "Goal must be between 5 and 10,000 kWh"));
      return false;
    }
    try {
      await pbPost("/api/goals", { deviceId: selectedDeviceId, monthlyKwh: v });
      toast.success(L(lang, "Goal diperbarui", "Goal updated"));
      setGoalMenuOpen(false);
      reloadGoals();
      return true;
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); return false; }
  };
  const resetGoal = async () => {
    if (!selectedDeviceId) return;
    try {
      await pbPost("/api/goals", { deviceId: selectedDeviceId, action: "reset" });
      toast.success(L(lang, "Goal kembali otomatis", "Goal reset to auto"));
      setGoalMenuOpen(false);
      reloadGoals();
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  };
  const balanceDays = monthly.slice(-10);

  return (
    <div className="space-y-3 fade-up">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* ===== kolom utama ===== */}
        <div className="flex min-w-0 flex-col gap-3">
          {/* 4 stat card */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard
              icon={<Sun className="h-4 w-4" />} tone="var(--solar)" label={showLive ? L(lang, "PV saat ini", "Live PV") : L(lang, "PV hari ini", "PV today")}
              value={showLive ? fmtW(pvLive) : fmtKwh(today.pvKwh)} unit={showLive ? "W" : "kWh"}
              sub={showLive ? <span className="font-mono">{fmtKwh(today.pvKwh)} kWh {L(lang, "hari ini", "today")}</span> : <span className="font-mono">{fmtW(pvLive)} W {L(lang, "saat ini", "now")}</span>}
              swapKey={showLive ? "live" : "today"} onClick={() => setShowLive((v) => !v)} clickTitle={L(lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            />
            <KpiCard
              icon={<Home className="h-4 w-4" />} tone="var(--battery)" label={L(lang, "Beban", "Load")}
              value={showLive ? fmtW(loadLive) : fmtKwh(today.loadKwh)} unit={showLive ? "W" : "kWh"}
              sub={showLive ? <span className="font-mono">{fmtKwh(today.loadKwh)} kWh {L(lang, "hari ini", "today")}</span> : <span className="font-mono">{fmtW(loadLive)} W {L(lang, "saat ini", "now")}</span>}
              swapKey={showLive ? "live" : "today"} onClick={() => setShowLive((v) => !v)} clickTitle={L(lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            />
            <KpiCard
              icon={n && n.battW < 0 ? <BatteryCharging className="h-4 w-4" /> : <BatteryMedium className="h-4 w-4" />} tone="var(--grid)"
              label={L(lang, "Baterai", "Battery")} value={showLive ? (n ? fmtPct(n.soc) : "-") : fmtKwh(today.battDischargeKwh)} unit={showLive ? undefined : "kWh"}
              sub={showLive ? <span className="font-mono">{n ? (n.battW < 0 ? L(lang, "Mengisi", "Charging") : n.battW > 0 ? L(lang, "Menguras", "Discharging") : L(lang, "Siaga", "Idle")) : "-"}{n && n.battW !== 0 ? ` · ${fmtW(Math.abs(n.battW))} W` : ""}</span> : <span className="font-mono">{L(lang, "masuk", "in")} {fmtKwh(today.battChargeKwh)} kWh {L(lang, "hari ini", "today")}</span>}
              swapKey={showLive ? "live" : "today"} onClick={() => setShowLive((v) => !v)} clickTitle={L(lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            />
            <KpiCard
              icon={<ArrowLeftRight className="h-4 w-4" />} tone="var(--battery)" label="PLN"
              value={showLive ? (n && n.gridW > 0 ? fmtW(n.gridW) : "0") : fmtKwh(today.gridImportKwh)} unit={showLive ? "W" : "kWh"}
              sub={showLive ? <span className="font-mono">{fmtKwh(today.gridImportKwh)} kWh {L(lang, "impor", "import")}</span> : <span className="font-mono">{n && n.gridW > 0 ? fmtW(n.gridW) : "0"} W {L(lang, "saat ini", "now")}</span>}
              swapKey={showLive ? "live" : "today"} onClick={() => setShowLive((v) => !v)} clickTitle={L(lang, "Klik untuk ganti live/hari ini", "Click to toggle live/today")}
            />
          </div>

          {/* aliran energi */}
          <div className="pb-card flex flex-col p-4 md:p-5">
            <SectionTitle
              icon={<Zap className="h-4 w-4" />}
              title={L(lang, "Aliran energi langsung", "Live energy flow")}
              right={
                <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className={`h-1.5 w-1.5 rounded-full ${flowOnline ? "bg-emerald-400" : "bg-muted-foreground"}`} />
                  {flowOnline ? L(lang, "real-time", "real-time") : L(lang, "menunggu data", "waiting")}
                </span>
              }
            />
            <div className="mx-auto mt-1 flex w-full max-w-[900px] flex-1 items-center">
              <EnergyFlow online={flowOnline} pvW={demoFlow ? Math.max(n?.pvW ?? 0, 1186) : n?.pvW ?? 0} loadW={demoFlow ? Math.max(n?.loadW ?? 0, 951) : n?.loadW ?? 0} battW={demoFlow ? (n?.battW ? n.battW : -235) : n?.battW ?? 0} soc={demoFlow ? Math.max(n?.soc ?? 0, 42) : n?.soc ?? 0} gridW={n?.gridW ?? 0} lastSeenAt={data.device.lastSeenAt} />
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-center">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "Suhu inverter", "Inverter temp")}</div>
                <div className="stat-num text-sm font-semibold">{n ? `${n.tempC.toFixed(1)}°C` : "–"}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "Kemandirian", "Independence")}</div>
                <div className="stat-num text-sm font-semibold text-energy">{independence.toFixed(0)}%</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "PV terpakai", "PV self-use")}</div>
                <div className="stat-num text-sm font-semibold">{selfUse.toFixed(0)}%</div>
              </div>
            </div>
          </div>

          {/* peringatan + hemat bulan ini */}
          <div className="grid h-[322px] gap-3 md:grid-cols-[minmax(0,1.75fr)_minmax(0,1.15fr)]">
            <div className="pb-card flex h-full min-h-[220px] flex-col p-4 md:p-5">
              <SectionTitle
                icon={<Bell className="h-4 w-4" />} title={L(lang, "Peringatan terbaru", "Latest alerts")}
                right={<a href="#" onClick={(e) => { e.preventDefault(); setView("alerts"); }} className="shrink-0 text-[11px] font-semibold text-energy hover:underline">{L(lang, "Lihat semua", "View all")} <ArrowUpRight className="inline h-3 w-3" /></a>}
              />
              <div className="mt-6 flex-1 overflow-y-auto pr-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {alerts.length === 0 ? (
                  <div className="grid h-full place-items-center py-6 text-sm text-muted-foreground">{L(lang, "Tidak ada peringatan.", "No alerts.")}</div>
                ) : (
                  <div className="flex min-h-full flex-col justify-end divide-y divide-border/60">
                    {alerts.slice(0, 6).map((a) => (
                      <div key={a.id} className="flex items-start gap-3 py-3 first:pt-1 last:pb-0">
                        <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${a.severity === "critical" ? "bg-rose-500" : a.severity === "warning" ? "bg-amber-400" : "bg-sky-400"}`} />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold leading-snug">{a.message}</div>
                          <div className="mt-0.5 text-[11px] text-muted-foreground">{a.deviceName ?? data.device.name} · {timeAgo(a.ts)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

          {/* hemat bulan ini */}
          <div
            className="pb-card flex h-full min-h-[322px] cursor-pointer flex-col p-4 md:p-5"
            role="button"
            tabIndex={0}
            aria-label={showHematRp ? L(lang, "Tampilkan hemat dalam kWh", "Show savings in kWh") : L(lang, "Tampilkan hemat dalam rupiah", "Show savings in rupiah")}
            title={L(lang, "Klik untuk ganti kWh/Rp", "Click to toggle kWh/Rp")}
            onClick={() => setShowHematRp((v) => !v)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShowHematRp((v) => !v); } }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <span className="text-energy"><PiggyBank className="h-4 w-4" /></span>
                {L(lang, "Hemat Bulan Ini", "Saved This Month")}
              </div>
              <div className="relative ml-auto" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={goalMenuOpen}
                  aria-label={L(lang, "Atur goal", "Set goal")}
                  onClick={() => { setGoalDraft(String(Math.round(monthTarget))); setGoalRpDraft(String(Math.round(monthTarget * rate))); setGoalMenuOpen((o) => !o); }}
                  className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                {goalMenuOpen && (
                  <>
                    <button type="button" aria-label={L(lang, "Tutup", "Close")} className="fixed inset-0 z-30 cursor-default" onClick={() => setGoalMenuOpen(false)} />
                    <div className="absolute right-0 top-full z-40 mt-1 w-60 rounded-xl border border-border bg-card p-3 text-left shadow-lg" role="menu">
                      <label className="text-[11px] font-semibold text-muted-foreground">{L(lang, "Goal bulanan (kWh)", "Monthly goal (kWh)")}</label>
                      <input
                        type="number" inputMode="decimal" min={5} max={10000} step="any" value={goalDraft}
                        onChange={(e) => { setGoalDraft(e.target.value); const v = parseFloat(e.target.value.replace(",", ".")); setGoalRpDraft(Number.isFinite(v) ? String(Math.round(v * rate)) : ""); }}
                        onKeyDown={(e) => { if (e.key === "Enter") void saveGoal(); if (e.key === "Escape") setGoalMenuOpen(false); }}
                        className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                      />
                      <label className="mt-2 block text-[11px] font-semibold text-muted-foreground">{L(lang, "Goal bulanan (Rp)", "Monthly goal (Rp)")}</label>
                      <input
                        type="number" inputMode="numeric" min={0} step="any" value={goalRpDraft}
                        onChange={(e) => { setGoalRpDraft(e.target.value); const v = parseFloat(e.target.value.replace(",", ".")); setGoalDraft(Number.isFinite(v) ? String(Math.round((v / rate) * 10) / 10) : ""); }}
                        onKeyDown={(e) => { if (e.key === "Enter") void saveGoal(); if (e.key === "Escape") setGoalMenuOpen(false); }}
                        className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                      />
                      {goals?.goalAuto !== false && <div className="mt-1 text-[10px] text-muted-foreground">{L(lang, "Saat ini otomatis dari rata-rata hemat", "Currently auto from savings average")}</div>}
                      <div className="mt-2 flex items-center gap-3">
                        <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} labels={{ pending: L(lang, "Menyimpan", "Saving"), success: L(lang, "Tersimpan", "Saved"), error: L(lang, "Coba lagi", "Try again") }} action={async () => { if (await saveGoal() === false) throw new Error("save failed"); }}>{L(lang, "Simpan", "Save")}</ActionButton>
                        {goals && !goals.goalAuto && (
                          <button type="button" onClick={() => void resetGoal()} className="text-[11px] font-medium text-muted-foreground transition hover:text-foreground">
                            {L(lang, "Kembali otomatis", "Reset to auto")}
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div className="flex flex-1 flex-col pb-2" onClick={(e) => { if ((e.target as HTMLElement).closest("button")) e.stopPropagation(); }}>
              <ActivityRings className="flex h-full flex-col"
                goals={[
                  { id: "month", label: L(lang, "Hemat bulan ini", "Saved this month"), goal: monthTarget * (showHematRp ? rate : 1), format: showHematRp ? { style: "currency", currency: "IDR", maximumFractionDigits: 0 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 } },
                  { id: "day", label: L(lang, "Hemat hari ini", "Saved today"), goal: dailyTarget * (showHematRp ? rate : 1), format: showHematRp ? { style: "currency", currency: "IDR", maximumFractionDigits: 0 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 } },
                ]}
                days={ringDays}
                locales={lang === "id" ? "id-ID" : "en-US"}
              />
            </div>
            <div className="mt-auto grid grid-cols-3 divide-x divide-border/60 border-t border-border/60 pt-3 text-center">
              {[
                [fmtKwh(dailyTarget), L(lang, "Target harian", "Daily target")],
                [fmtKwh(remainingTarget), L(lang, "Sisa target", "Target left")],
                [fmtKwh(monthTarget), L(lang, "Target", "Target")],
              ].map(([v, k]) => (
                <div key={k} className="px-1">
                  <div className="stat-num text-sm font-semibold">{v} <span className="text-[10px] font-medium text-muted-foreground">kWh</span></div>
                  <div className="mt-0.5 text-[10px] text-muted-foreground">{k}</div>
                </div>
              ))}
            </div>
          </div>
          </div>
        </div>

        {/* ===== kolom kanan ===== */}
        <div className="flex min-w-0 flex-col gap-3">
          {/* ringkasan hari ini / bulan ini: klik atau otomatis 5 detik berganti */}
          <div
            className="relative overflow-clip rounded-[17px] p-[5px]"
            style={{
              backgroundColor: "color-mix(in oklab, #84cc16 50%, #10b981)",
              backgroundImage: "repeating-linear-gradient(115deg, color-mix(in oklab, var(--card) 16%, transparent) 0 1px, transparent 1px 7px), linear-gradient(105deg, #84cc16, #10b981)",
              boxShadow: "inset 0 1px 0 color-mix(in oklab, var(--card) 40%, transparent), inset 0 0 0 1px color-mix(in oklab, var(--foreground) 10%, transparent)",
            }}
          >
          <div
            className="relative flex min-h-[148px] cursor-pointer flex-col rounded-[12px] bg-card p-4 md:p-5"
            style={{ boxShadow: "0 0 0 1px color-mix(in oklab, color-mix(in oklab, #84cc16 60%, var(--foreground)) 26%, transparent)" }}
            role="button"
            tabIndex={0}
            aria-label={showToday ? L(lang, "Tampilkan ringkasan bulan ini", "Show this month summary") : L(lang, "Tampilkan ringkasan hari ini", "Show today's summary")}
            title={L(lang, "Klik untuk ganti hari/bulan", "Click to toggle day/month")}
            onClick={() => setShowToday((v) => !v)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShowToday((v) => !v); } }}
          >
            <div className="flex items-center justify-between gap-2">
              <span key={showToday ? "today" : "month"} className="eyebrow fade-swap flex items-center gap-1.5"><Sparkles className="h-3 w-3" />{showToday ? L(lang, "Ringkasan hari ini", "Today summary") : L(lang, "Ringkasan bulan ini", "This month summary")}</span>
              <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted/50 text-muted-foreground">
                <ArrowUpRight className="h-3.5 w-3.5" />
              </span>
            </div>
            <div className="relative mt-3 min-h-[84px]">
              <div aria-hidden={showToday} className={`absolute inset-0 flex flex-col justify-end transition-opacity duration-700 ${showToday ? "pointer-events-none opacity-0" : "opacity-100"}`}>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="stat-num text-[36px] font-bold leading-none tracking-tight">{fmtKwh2(monthTotals.hemat)}</span>
                  <span className="text-sm font-medium text-muted-foreground">kWh {L(lang, "dihemat", "saved")}</span>
                </div>
                <div className="mt-1 text-[22px] font-semibold leading-snug text-emerald-600 dark:text-emerald-400">≈ {fmtRp(monthTotals.hemat * rate)}</div>
              </div>
              <div aria-hidden={!showToday} className={`absolute inset-0 flex flex-col justify-end transition-opacity duration-700 ${showToday ? "opacity-100" : "pointer-events-none opacity-0"}`}>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="stat-num text-[36px] font-bold leading-none tracking-tight">{fmtKwh2(today.hematKwh)}</span>
                  <span className="text-sm font-medium text-muted-foreground">kWh {L(lang, "dihemat", "saved")}</span>
                </div>
                <div className="mt-1 text-[22px] font-semibold leading-snug text-emerald-600 dark:text-emerald-400">≈ {fmtRp(today.hematKwh * rate)}</div>
              </div>
            </div>
            <p className="mt-auto pt-1 text-[11px] leading-relaxed text-muted-foreground">
              {lang === "id"
                ? showToday
                  ? `PLTS menutup ${independence.toFixed(0)}% kebutuhan listrik hari ini. Sisa ${fmtKwh(today.gridImportKwh)} kWh masih dari PLN.`
                  : `PLTS menutup ${monthTotals.ind.toFixed(0)}% kebutuhan listrik bulan ini. Sisa ${fmtKwh(monthTotals.grid)} kWh masih dari PLN.`
                : showToday
                  ? `Solar covered ${independence.toFixed(0)}% of today's demand. ${fmtKwh(today.gridImportKwh)} kWh still came from the grid.`
                  : `Solar covered ${monthTotals.ind.toFixed(0)}% of this month's demand. ${fmtKwh(monthTotals.grid)} kWh still came from the grid.`}
            </p>
          </div>
          </div>

          {/* perangkat */}
          <div
            className="pb-card flex max-h-[450px] flex-1 cursor-pointer flex-col overflow-hidden"
            role="button"
            tabIndex={0}
            aria-label={`${data.device.name} · ${L(lang, "Pengaturan perangkat", "Device settings")}`}
            onClick={() => setView("devices")}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setView("devices"); } }}
          >
            {data.device.imageUrl ? (
              <img src={data.device.imageUrl} alt={data.device.name} className="min-h-60 w-full flex-1 object-cover" />
            ) : (
              <div className="grid min-h-60 flex-1 place-items-center" style={{ background: "color-mix(in oklab, var(--foreground) 8%, transparent)", color: "var(--muted-foreground)" }}>
                <Zap className="h-10 w-10" />
              </div>
            )}
            <div className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 truncate text-sm font-semibold">{data.device.name}</div>
                {data.device.owner && <div className="shrink-0 text-[11px] text-muted-foreground">{data.device.owner.name}</div>}
              </div>
              {data.device.location && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{data.device.location}</div>}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                <span>SOC {n ? fmtPct(n.soc) : "-"}</span>
                <span>{L(lang, "Beban", "Load")} {fmtW(loadLive)} W</span>
                <span>{L(lang, "Baterai", "Battery")} {n ? fmtW(Math.abs(n.battW)) : 0} W</span>
              </div>
            </div>
          </div>

          {/* cuaca saat ini */}
              {wxToday ? (
                <div className="relative h-[220px] shrink-0 overflow-hidden rounded-[12px] p-4 text-white" style={{ background: WX_SKY[wxKey] ?? WX_SKY.partly }}>
                  <div className="relative z-10 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]">{data.device.location || data.device.name}</div>
                      <div className="mt-0.5 text-[10.5px] font-medium text-white/85 drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]">
                        {L(lang, "Potensi PV hari ini", "Today PV potential")} · <span className="stat-num font-semibold text-white">{sunnyPot != null ? `${fmtKwh(sunnyPot)} kWh` : "–"}</span>
                      </div>
                    </div>
                  </div>
                  {wxKey === "rain" || wxKey === "clear" || wxKey === "cloudy" || wxKey === "partly" ? (
                    /* GIF cuaca transparan (12/2026): clear Pixabay, cloudy awan putih, rain Tenor, partly matahari berawan. */
                    <img src={wxKey === "rain" ? "/weather/rain.gif" : wxKey === "clear" ? "/weather/clear.gif" : wxKey === "partly" ? "/weather/partly.gif" : "/weather/cloudy.gif"} alt="" aria-hidden className={`pointer-events-none absolute object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)] ${wxKey === "rain" ? "h-44 w-44 right-3 top-6" : wxKey === "cloudy" ? "h-36 w-36 right-2 top-3" : "h-36 w-36 right-2 top-8"}`} />
                  ) : (
                    <div aria-hidden className="pointer-events-none absolute right-4 top-8 text-white/90 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
                      <WxIcon cond={wxKey} size={20} />
                    </div>
                  )}
                  <div className="absolute inset-x-4 bottom-4 z-10 flex items-end justify-between gap-3">
                    <div>
                      <div className="stat-num text-[32px] font-bold leading-none text-white">{wxNow ? Math.round(wxNow.tempC) : wxToday.tempMaxC}°</div>
                    </div>
                    <div className="pb-0.5 text-right">
                      <div className="text-base font-semibold leading-tight text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">{wxLabel(lang, wxNow?.condition ?? wxToday.condition)}</div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex h-[220px] shrink-0 flex-col rounded-[12px] border border-border/60 bg-muted/30 p-4">
                  <div className="truncate text-sm font-semibold">{data.device.location || data.device.name}</div>
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 py-4 text-center text-muted-foreground">
                    <CloudOff className="h-6 w-6 opacity-50" />
                    <div className="text-[11px]">{L(lang, "Data cuaca tidak tersedia.", "Weather unavailable.")}</div>
                  </div>
                </div>
              )}

          {/* ramalan cuaca hari ini per jam */}
          <div className="pb-card p-4">
            {data.weatherHourly && data.weatherHourly.length > 0 ? (
              <div className="grid grid-cols-6 gap-0.5 text-center">
                {data.weatherHourly.slice(0, 6).map((w) => {
                  const k = conditionIconKey(w.condition);
                  return (
                    <div key={w.ts} className="flex flex-col items-center gap-1">
                      <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{w.ts.slice(11, 16)}</span>
                      <span style={{ color: WX_COLORS[k] }}><WxIcon cond={k} size={4.5} /></span>
                      <span className="stat-num text-sm font-bold leading-none">{Math.round(w.tempC)}°</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-6 gap-0.5 text-center">
                {data.weather.slice(0, 6).map((w) => {
                  const k = conditionIconKey(w.condition);
                  return (
                    <div key={w.day} className="flex flex-col items-center gap-1">
                      <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { weekday: "short" }).format(new Date(w.day + "T00:00:00"))}
                      </span>
                      <span style={{ color: WX_COLORS[k] }}><WxIcon cond={k} size={4.5} /></span>
                      <span className="stat-num text-sm font-bold leading-none">{w.tempMaxC}°</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ===== neraca energi harian (full width) ===== */}
      <div className="pb-card p-4 md:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-energy"><BarChart3 className="h-4 w-4" /></span>
              <h3 className="text-sm font-semibold tracking-tight">{L(lang, "Neraca energi harian", "Daily energy balance")}</h3>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{L(lang, "Sumber listrik tiap hari vs beban rumah", "Daily power source vs household load")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--solar)" }} />{L(lang, "PV langsung", "PV direct")}</span>
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--grid)" }} />{L(lang, "Baterai", "Battery")}</span>
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--battery)" }} />PLN</span>
            <span className="flex items-center gap-1.5"><i className="h-0.5 w-3 rounded-full" style={{ background: "var(--energy)" }} />{L(lang, "Beban", "Load")}</span>
          </div>
        </div>
        <div className="mt-4">
          <EnergyBalanceChart days={balanceDays} height={260} />
        </div>
      </div>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="space-y-3">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)}
          </div>
          <Skeleton className="h-[420px] rounded-xl" />
          <div className="grid gap-3 md:grid-cols-[minmax(0,1.55fr)_minmax(0,0.85fr)]">
            <Skeleton className="h-[240px] rounded-xl" />
            <Skeleton className="h-[240px] rounded-xl" />
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-[148px] rounded-xl" />
          <Skeleton className="h-[300px] rounded-xl" />
          <Skeleton className="h-[280px] rounded-xl" />
          <Skeleton className="h-[110px] rounded-xl" />
        </div>
      </div>
      <Skeleton className="h-[320px] rounded-xl" />
    </div>
  );
}
