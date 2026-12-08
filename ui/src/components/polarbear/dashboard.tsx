"use client";
// Dashboard — Solar Command Center: live energy flow, gauges, interactive analytics.
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight,
  CloudSun, Cloud, CloudRain, CloudOff, Zap, ChevronUp, ChevronDown,
  Activity, Gauge, Sparkles, Clock3, Bell, ArrowUpRight, Flame, Check, CreditCard, MessageCircle,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useStore } from "@/lib/store";
import { t, wxLabel } from "@/lib/i18n";
import {
  pbGet, fmtW, fmtKwh, fmtKwh2, fmtRp, fmtPct, fmtClock, timeAgo, daysUntil, conditionIconKey,
  type DashboardData, type Lang, type PlanRow,
} from "@/lib/pb";
import { Sparkline, PowerAreaChart, EnergyFlow, useTween } from "./viz";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

export const WX_ICON = { clear: Sun, partly: CloudSun, cloudy: Cloud, rain: CloudRain, nodata: CloudOff } as const;
export function WxIcon({ cond, size = 4 }: { cond: string; size?: number }) {
  const I = WX_ICON[cond as keyof typeof WX_ICON] ?? CloudSun;
  return <I aria-hidden style={{ width: size * 4, height: size * 4 }} />;
}

const WX_COLORS: Record<string, string> = { clear: "#f59e0b", partly: "#64748b", cloudy: "#94a3b8", rain: "#0ea5e9", nodata: "#9ca3af" };
/* Langit kartu cuaca per kondisi: hue langit membedakan cerah/hujan sekilas. */
const WX_SKY: Record<string, string> = {
  clear: "linear-gradient(160deg,#0284c7 0%,#0369a1 60%,#0c4a6e 100%)",
  partly: "linear-gradient(160deg,#64748b 0%,#475569 60%,#334155 100%)",
  cloudy: "linear-gradient(160deg,#5b6b7f 0%,#3d4c61 60%,#2a3648 100%)",
  rain: "linear-gradient(160deg,#33506e 0%,#22364f 55%,#16283d 100%)",
  nodata: "linear-gradient(160deg,#6b7c8f 0%,#475569 60%,#334155 100%)",
};

type AlertMini = { id: string; severity: string; message: string; ts: string; readAt: string | null; deviceName?: string };

function LiveClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const iv = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);
  if (!now) return <span className="font-mono tabular-nums">--:--:--</span>;
  const wib = new Date(now.getTime() + 7 * 3600_000);
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const mm = String(wib.getUTCMinutes()).padStart(2, "0");
  const ss = String(wib.getUTCSeconds()).padStart(2, "0");
  return <span className="font-mono tabular-nums">{hh}:{mm}<span className="opacity-50">:{ss}</span></span>;
}

function KpiCard({
  icon, tone, label, value, unit, sub, spark, delta,
}: {
  icon: React.ReactNode; tone: string; label: string; value: string; unit?: string;
  sub?: React.ReactNode; spark?: number[]; delta?: { v: number; label: string } | null;
}) {
  return (
    <div className="pb-card p-4 overflow-hidden">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          <span className="grid h-7 w-7 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${tone} 16%, transparent)`, color: tone }}>
            {icon}
          </span>
          {label}
        </div>
        {spark && <Sparkline data={spark} color={tone} width={84} height={28} />}
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="stat-num text-[26px] font-bold leading-none">{value}</span>
        {unit && <span className="text-[11px] font-medium text-muted-foreground">{unit}</span>}
      </div>
      <div className="mt-2 flex min-h-4 items-center gap-2 text-[11px] text-muted-foreground">
        {sub}
        {delta && (
          <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold ${delta.v >= 0 ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-500/10 text-rose-600 dark:text-rose-400"}`}>
            {delta.v >= 0 ? <ChevronUp className="h-2.5 w-2.5" /> : <ChevronDown className="h-2.5 w-2.5" />}
            {Math.abs(delta.v).toFixed(0)}% {delta.label}
          </span>
        )}
      </div>
    </div>
  );
}

function SectionTitle({ icon, title, right }: { icon: React.ReactNode; title: string; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <span className="text-energy">{icon}</span>
        <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
      </div>
      {right}
    </div>
  );
}

export function DashboardView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, devices, refreshTick, setView } = useStore();
  const [data, setData] = useState<DashboardData | null>(null);
  const [range, setRange] = useState<"1h" | "24h" | "7d" | "30d" | "90d" | "6m" | "1y">("24h");
  const [tick, setTick] = useState(0);
  const [alerts, setAlerts] = useState<AlertMini[]>([]);
  const [showToday, setShowToday] = useState(false);
  const [goals, setGoals] = useState<{ streak: number; days: { day: string; state: string }[] } | null>(null);
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [adminWa, setAdminWa] = useState("");

  const loading = !data || data.device.id !== selectedDeviceId;

  useEffect(() => {
    if (!selectedDeviceId) return;
    let alive = true;
    pbGet<DashboardData>(`/api/dashboard?deviceId=${selectedDeviceId}`)
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) toast.error(L(lang, "Gagal memuat dashboard", "Failed to load dashboard")); });
    pbGet<{ alerts: AlertMini[] }>(`/api/alerts?limit=3`)
      .then((d) => { if (alive) setAlerts(d.alerts ?? []); })
      .catch(() => {});
    pbGet<{ streak: number; days: { day: string; state: string }[] }>(`/api/goals?deviceId=${selectedDeviceId}`)
      .then((d) => { if (alive) setGoals(d); })
      .catch(() => { if (alive) setGoals(null); });
    return () => { alive = false; };
  }, [selectedDeviceId, refreshTick, tick, lang]);

  useEffect(() => {
    const iv = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    const iv = setInterval(() => setShowToday((v) => !v), 4500);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    pbGet<{ plans: PlanRow[]; adminWhatsapp: string }>("/api/plans")
      .then((r) => {
        setPlans((r.plans ?? []).filter((p) => p.active && !p.isTrial));
        setAdminWa(r.adminWhatsapp ?? "");
      })
      .catch(() => {});
  }, []);

  const monthly = useMemo(() => data?.daily30 ?? [], [data]);
  const monthTotals = useMemo(() => {
    const hemat = monthly.reduce((s, d) => s + d.hematKwh, 0);
    const load = monthly.reduce((s, d) => s + d.loadKwh, 0);
    const grid = monthly.reduce((s, d) => s + d.gridImportKwh, 0);
    const ind = load > 0 ? Math.max(0, Math.min(100, ((load - grid) / load) * 100)) : 100;
    return { hemat, load, grid, ind };
  }, [monthly]);

  const pvLive = useTween(data?.now?.pvW ?? 0);
  const loadLive = useTween(data?.now?.loadW ?? 0);

  if (!selectedDeviceId) {
    return (
      <div className="pb-card grid place-items-center p-14 text-center text-sm text-muted-foreground">
        {L(lang, "Pilih perangkat terlebih dahulu di bilah atas.", "Select a device in the top bar first.")}
      </div>
    );
  }
  if (loading || !data) return <SkeletonGrid />;

  const n = data.now;
  const today = data.today;
  const rate = data.rate || 1444.7;
  const sunnyPot = data.sunnyPotentialKwh;
  const wxToday = data.weather[0];
  const wxAheadDays = data.weather.slice(1, 4);
  const wxAheadHourly = data.weatherAheadHourly ?? data.weatherTomorrowHourly ?? [];
  const wxDayName = (day: string) =>
    new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { weekday: "short" }).format(new Date(day + "T00:00:00"));
  // Rentang jam berurutan untuk satu hari, mis. 09-12 dari slot 09,10,11.
  type WxHour = (typeof wxAheadHourly)[number];
  const wxHourRanges = (rows: WxHour[], pred: (w: WxHour) => boolean) => {
    const hrs = rows.filter(pred).map((w) => parseInt(w.ts.slice(11, 13), 10)).sort((a, b) => a - b);
    const ranges: { start: number; end: number }[] = [];
    for (const h of hrs) {
      const last = ranges[ranges.length - 1];
      if (last && h === last.end + 1) last.end = h;
      else ranges.push({ start: h, end: h });
    }
    const p2 = (x: number) => String(x).padStart(2, "0");
    return ranges.map((r) => `${p2(r.start)}–${p2(r.end + 1)}`).join(", ");
  };
  const wxDayHours = (day: string) => {
    const rows = wxAheadHourly.filter((w) => w.ts.slice(0, 10) === day);
    return {
      hasHourly: rows.length > 0,
      rain: wxHourRanges(rows, (w) => conditionIconKey(w.condition) === "rain" || w.precipMm >= 0.2),
      // Cerah hanya jam siang (relevan PV); hujan semua jam.
      clear: wxHourRanges(rows, (w) => {
        const h = parseInt(w.ts.slice(11, 13), 10);
        return conditionIconKey(w.condition) === "clear" && h >= 6 && h < 18;
      }),
    };
  };
  const wxKey = wxToday ? conditionIconKey(wxToday.condition) : "nodata";
  const online = data.device.status === "online" && !!n;
  const independence = today.loadKwh > 0 ? Math.max(0, Math.min(100, ((today.loadKwh - today.gridImportKwh) / today.loadKwh) * 100)) : 100;
  const selfUse = today.pvKwh > 0 ? Math.max(0, Math.min(100, ((today.pvKwh - today.battChargeKwh) / today.pvKwh) * 100)) : 0;

  const streakNow = goals?.streak ?? 0;
  const streakCheer = streakNow === 0
    ? L(lang, "Mulai streak pertamamu hari ini!", "Start your first streak today!")
    : streakNow >= 30 ? L(lang, "Sebulan penuh menyala, legendaris!", "A full month on fire, legendary!")
    : streakNow >= 7 ? L(lang, "Seminggu menyala, luar biasa!", "A week on fire, amazing!")
    : L(lang, "Kamu hebat, terus apinya menyala!", "You're doing really great, on fire!");
  const pad2 = (x: number) => String(x).padStart(2, "0");
  const calByDay = new Map((goals?.days ?? []).map((d) => [d.day, d]));
  const calNow = new Date();
  const calToday = `${calNow.getFullYear()}-${pad2(calNow.getMonth() + 1)}-${pad2(calNow.getDate())}`;
  const WEEKDAYS = lang === "id" ? ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"] : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weekStrip = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(calNow);
    d.setDate(calNow.getDate() - (6 - i));
    const ds = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const info = calByDay.get(ds);
    return { date: ds, label: WEEKDAYS[(d.getDay() + 6) % 7], met: info?.state === "green" || info?.state === "yellow", isToday: ds === calToday };
  });
  const sub = data.device.subscription;
  const subDaysLeft = sub ? (sub.daysLeft ?? daysUntil(sub.expiresAt)) : 0;
  const suggestedPlan = plans.find((p) => p.key === sub?.plan) ?? plans[0];
  const waText = suggestedPlan
    ? `Halo admin PolarBear, saya ingin memperpanjang langganan.\n\nDevice: ${data.device.name}\nPaket: ${lang === "id" ? suggestedPlan.labelId : suggestedPlan.labelEn}\nHarga: ${fmtRp(suggestedPlan.priceRp)}`
    : `Halo admin PolarBear, saya ingin memperpanjang langganan device ${data.device.name}.`;
  const waLink = adminWa ? `https://wa.me/${adminWa}?text=${encodeURIComponent(waText)}` : "";
  const hourly = data.hourly7d.map((h) => ({ ts: h.hourTs, pv: h.pvWh, load: h.loadWh }));
  const series24 = data.series24h.map((p) => ({ ts: p.ts, pv: p.pvW, load: p.loadW, battery: p.battW, soc: p.soc }));
  const dailyAll = data.dailyYear ?? monthly;
  const dailySeries = (daysBack: number) => dailyAll.slice(-daysBack).map((d) => ({ ts: `${d.day}T00:00:00Z`, pv: d.pvKwh * 1000, load: d.loadKwh * 1000 }));
  const chartCfg =
    range === "1h" ? { series: series24.filter((p) => new Date(p.ts).getTime() >= Date.now() - 3600_000), mode: "24h" as const, unit: "W", soc: true, title: L(lang, "Daya 1 jam terakhir", "Last 1 hour power") }
    : range === "24h" ? { series: series24, mode: "24h" as const, unit: "W", soc: true, title: L(lang, "Daya 24 jam terakhir", "Last 24 hours power") }
    : range === "7d" ? { series: hourly, mode: "7d" as const, unit: "Wh", soc: false, title: L(lang, "Energi 7 hari terakhir", "Last 7 days energy") }
    : range === "30d" ? { series: dailySeries(30), mode: "7d" as const, unit: "Wh", soc: false, title: L(lang, "Energi 30 hari terakhir", "Last 30 days energy") }
    : range === "90d" ? { series: dailySeries(90), mode: "7d" as const, unit: "Wh", soc: false, title: L(lang, "Energi 90 hari terakhir", "Last 90 days energy") }
    : range === "6m" ? { series: dailySeries(180), mode: "7d" as const, unit: "Wh", soc: false, title: L(lang, "Energi 6 bulan terakhir", "Last 6 months energy") }
    : { series: dailySeries(365), mode: "7d" as const, unit: "Wh", soc: false, title: L(lang, "Energi 1 tahun terakhir", "Last 1 year energy") };

  return (
    <div className="space-y-4 fade-up">
      {/* ===== headline ===== */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="eyebrow flex items-center gap-2">
            <span className={`relative inline-flex h-2 w-2 rounded-full ${online ? "bg-emerald-400" : "bg-muted-foreground/50"} pulse-dot`} />
            {L(lang, "COMMAND CENTER", "COMMAND CENTER")}
          </div>
          <h2 className="mt-1 truncate text-xl font-bold tracking-tight md:text-2xl">{data.device.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" /> WIB <LiveClock /></span>
            <span>·</span>
            <span className="font-mono">{t(lang, "lastUpdate")}: {n ? `${fmtClock(n.ts)} (${timeAgo(n.ts)})` : "-"}</span>
            {data.device.location && (<><span>·</span><span className="truncate">{data.device.location}</span></>)}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold ${online ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "border-border bg-muted/50 text-muted-foreground"}`}>
            <Activity className="h-3.5 w-3.5" />{online ? L(lang, "Sistem aktif", "System online") : L(lang, "Terputus", "Offline")}
          </span>
        </div>
      </div>

      {/* ===== KPI cards + peringatan terbaru ===== */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_320px] xl:[grid-template-areas:'kpi_warn'_'flow_warn'_'flow_wx'] xl:[grid-template-rows:auto_auto_1fr]">
        <div className="grid gap-3 grid-cols-2 xl:grid-cols-4 xl:[grid-area:kpi]">
          <KpiCard
            icon={<Sun className="h-4 w-4" />} tone="var(--solar)" label={L(lang, "PV saat ini", "Live PV")}
            value={fmtW(pvLive)} unit="W"
            sub={<span className="font-mono">{fmtKwh(today.pvKwh)} kWh {L(lang, "hari ini", "today")}</span>}
          />
          <KpiCard
            icon={<Home className="h-4 w-4" />} tone="var(--battery)" label={L(lang, "Beban", "Load")}
            value={fmtW(loadLive)} unit="W"
            sub={<span className="font-mono">{fmtKwh(today.loadKwh)} kWh {L(lang, "hari ini", "today")}</span>}
          />
          <KpiCard
            icon={n && n.battW < 0 ? <BatteryCharging className="h-4 w-4" /> : <BatteryMedium className="h-4 w-4" />} tone="var(--grid)"
            label={L(lang, "Baterai", "Battery")} value={n ? fmtPct(n.soc) : "-"}
            sub={<span className="font-mono">{n ? (n.battW < 0 ? L(lang, "Mengisi", "Charging") : n.battW > 0 ? L(lang, "Menguras", "Discharging") : L(lang, "Siaga", "Idle")) : "-"}{n && n.battW !== 0 ? ` · ${fmtW(Math.abs(n.battW))} W` : ""}</span>}
          />
          <KpiCard
            icon={<ArrowLeftRight className="h-4 w-4" />} tone="var(--battery)" label="PLN"
            value={n && n.gridW > 0 ? fmtW(n.gridW) : "0"} unit="W"
            sub={<span className="font-mono">{fmtKwh(today.gridImportKwh)} kWh {L(lang, "impor", "import")}</span>}
          />
        </div>

        <div className="pb-card p-4 xl:[grid-area:warn]">
          <SectionTitle icon={<Bell className="h-4 w-4" />} title={L(lang, "Peringatan terbaru", "Latest alerts")}
            right={<a href="#" onClick={(e) => { e.preventDefault(); setView("alerts"); }} className="text-[11px] font-semibold text-energy hover:underline">{L(lang, "Lihat semua", "View all")} <ArrowUpRight className="inline h-3 w-3" /></a>}
          />
          <div className="mt-2 space-y-1.5">
            {alerts.length === 0 && <div className="py-4 text-center text-xs text-muted-foreground">{L(lang, "Tidak ada peringatan.", "No alerts.")}</div>}
            {alerts.slice(0, 3).map((a) => (
              <div key={a.id} className="flex items-start gap-2 rounded-xl bg-muted/30 px-2.5 py-2">
                <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${a.severity === "critical" ? "bg-rose-500" : a.severity === "warning" ? "bg-amber-400" : "bg-sky-400"}`} />
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-medium">{a.message}</div>
                  <div className="text-[10px] text-muted-foreground">{a.deviceName ?? data.device.name} · {timeAgo(a.ts)}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="pb-card flex flex-col p-4 md:p-5 xl:[grid-area:flow]">
          <SectionTitle
            icon={<Zap className="h-4 w-4" />}
            title={L(lang, "Aliran energi langsung", "Live energy flow")}
            right={
              <span className="hidden items-center gap-1.5 text-[11px] text-muted-foreground sm:inline-flex">
                <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-emerald-400" : "bg-muted-foreground"}`} />
                {online ? L(lang, "real-time", "real-time") : L(lang, "menunggu data", "waiting")}
              </span>
            }
          />
          <div className="mt-1 flex flex-1 items-center">
            <EnergyFlow online={online} pvW={n?.pvW ?? 0} loadW={n?.loadW ?? 0} battW={n?.battW ?? 0} soc={n?.soc ?? 0} gridW={n?.gridW ?? 0} />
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

        <div className="pb-card flex flex-col p-5 xl:[grid-area:wx]">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-lg font-bold leading-tight">{data.device.location || data.device.name}</div>
            </div>
            <div className="mt-0.5 shrink-0 text-right text-[11px] text-muted-foreground">{wxToday ? `${wxLabel(lang, wxToday.condition)}${lang === "id" ? " sekarang" : " now"}` : "—"}</div>
          </div>
          {wxToday ? (
            <>
              <div
                className="relative mt-3 h-44 shrink-0 overflow-hidden rounded-2xl"
                style={{ background: WX_SKY[wxKey] ?? WX_SKY.partly }}
              >
                {wxKey === "rain" || wxKey === "clear" || wxKey === "cloudy" ? (
                  /* GIF cuaca transparan (12/2026): clear Pixabay, cloudy awan putih, rain Tenor. */
                  <img src={wxKey === "rain" ? "/weather/rain.gif" : wxKey === "clear" ? "/weather/clear.gif" : "/weather/cloudy.gif"} alt="" aria-hidden className="absolute right-3 top-2 h-32 w-32 object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]" />
                ) : (
                  <>
                    <div aria-hidden className="absolute -bottom-8 -right-6 text-white/15">
                      <WxIcon cond={wxKey} size={40} />
                    </div>
                    <div aria-hidden className="absolute right-6 top-6 text-white/90 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
                      <WxIcon cond={wxKey} size={14} />
                    </div>
                  </>
                )}
                <div className="absolute inset-x-4 bottom-3 flex items-end justify-between gap-3">
                  <div className="stat-num text-3xl font-bold leading-none text-white">{wxToday.tempMaxC}°</div>
                  <div className="text-right">
                    <div className="text-base font-semibold leading-tight text-white">{wxLabel(lang, wxToday.condition)}</div>
                  </div>
                </div>
              </div>

              {data.weatherHourly && data.weatherHourly.length > 0 ? (
                <div className="mt-3 grid grid-cols-7 gap-1 text-center">
                  {data.weatherHourly.slice(0, 7).map((w) => {
                    const k = conditionIconKey(w.condition);
                    return (
                      <div key={w.ts} className="flex flex-col items-center gap-1">
                        <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                          {w.ts.slice(11, 16)}
                        </span>
                        <span style={{ color: WX_COLORS[k] }}><WxIcon cond={k} size={5} /></span>
                        <span className="text-base font-bold leading-none font-mono">{Math.round(w.tempC)}°</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-3 grid grid-cols-6 gap-1 text-center">
                  {data.weather.slice(0, 6).map((w, i) => {
                    const k = conditionIconKey(w.condition);
                    return (
                      <div key={w.day} className="flex flex-col items-center gap-1">
                        <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                          {new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { weekday: "short" }).format(new Date(w.day + "T00:00:00"))}
                        </span>
                        <span style={{ color: WX_COLORS[k] }}><WxIcon cond={k} size={5} /></span>
                        <span className="text-base font-bold leading-none font-mono">{w.tempMaxC}°</span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="mt-3 border-t border-border/60 pt-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {L(lang, "3 hari ke depan", "Next 3 days")}
                </div>
                {wxAheadDays.length ? (
                  <div className="mt-1 divide-y divide-border/60">
                    {wxAheadDays.map((w) => {
                      const k = conditionIconKey(w.condition);
                      const h = wxDayHours(w.day);
                      const precip = w.precipMm != null && w.precipMm > 0 ? `${Math.round(w.precipMm * 10) / 10} mm` : null;
                      const rainValue = h.rain && precip ? `${h.rain} (${precip})` : h.rain || precip;
                      return (
                        <div key={w.day} className="py-2 first:pt-1 last:pb-0">
                          <div className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-2">
                            <span className="text-sm font-bold">{wxDayName(w.day)}</span>
                            <span className="flex min-w-0 items-center gap-1.5 text-sm" title={wxLabel(lang, w.condition)}>
                              <span style={{ color: WX_COLORS[k] }} className="shrink-0"><WxIcon cond={k} size={3.5} /></span>
                              <span className="truncate">{wxLabel(lang, w.condition)}</span>
                            </span>
                            <span className="whitespace-nowrap text-sm font-semibold tabular-nums font-mono">{w.tempMinC}–{w.tempMaxC}°</span>
                          </div>
                          <div className="mt-1 grid grid-cols-[2rem_minmax(0,1fr)_auto] gap-x-2 text-[11px] tabular-nums font-mono">
                            <span aria-hidden />
                            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground">
                              {h.hasHourly ? (
                                <>
                                  {rainValue && (
                                    <span className="inline-flex items-center gap-1">
                                      <span style={{ color: WX_COLORS.rain }}><WxIcon cond="rain" size={3} /></span>
                                      {L(lang, "Hujan", "Rain")} <span className="font-semibold text-foreground">{rainValue}</span>
                                    </span>
                                  )}
                                  {h.clear && (
                                    <span className="inline-flex items-center gap-1">
                                      <span style={{ color: WX_COLORS.clear }}><WxIcon cond="clear" size={3} /></span>
                                      {L(lang, "Cerah", "Clear")} <span className="font-semibold text-foreground">{h.clear}</span>
                                    </span>
                                  )}
                                  {!rainValue && !h.clear && <span>{L(lang, "Tidak ada jam hujan/cerah.", "No rain or clear hours.")}</span>}
                                </>
                              ) : (
                                <span>{L(lang, "Jam per jam belum tersedia.", "Hourly not available yet.")}</span>
                              )}
                            </span>
                            <span aria-hidden />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">{L(lang, "Prakiraan 3 hari ke depan belum tersedia.", "No 3-day outlook yet.")}</p>
                )}
              </div>

              <div className="mt-auto pt-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">{L(lang, "Potensi PV hari ini", "Today PV potential")}</span>
                  <span className="stat-num font-semibold">{sunnyPot != null ? `${fmtKwh(sunnyPot)} kWh` : "–"}</span>
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-muted-foreground">
              <CloudOff className="h-8 w-8 opacity-50" />
              <div className="text-xs">{L(lang, "Data cuaca tidak tersedia untuk perangkat ini.", "Weather data not available for this device.")}</div>
            </div>
          )}
        </div>
      </div>

      {/* ===== perangkat + langganan | ringkasan + streak | chart energi ===== */}
      <div className="grid gap-3 xl:grid-cols-4">
        <div className="flex flex-col gap-3 xl:row-span-2">
          <div
            className="pb-card flex flex-1 cursor-pointer flex-col overflow-hidden"
            role="button"
            tabIndex={0}
            aria-label={`${data.device.name} · ${L(lang, "Pengaturan perangkat", "Device settings")}`}
            onClick={() => setView("devices")}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setView("devices"); } }}
          >
            {data.device.imageUrl ? (
              <img src={data.device.imageUrl} alt={data.device.name} className="min-h-52 w-full flex-1 object-cover" />
            ) : (
              <div className="grid min-h-52 flex-1 place-items-center" style={{ background: "color-mix(in oklab, var(--solar) 18%, transparent)", color: "var(--solar)" }}>
                <Zap className="h-10 w-10" />
              </div>
            )}
            <div className="p-4">
              <div className="truncate text-sm font-semibold">{data.device.name}</div>
              {data.device.location && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{data.device.location}</div>}
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${online ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>{online ? L(lang, "Online", "Online") : L(lang, "Offline", "Offline")}</span>
                <span className="text-muted-foreground font-mono">SOC {n ? fmtPct(n.soc) : "-"}</span>
              </div>
              <div className="mt-2 text-[11px] text-muted-foreground font-mono">
                {L(lang, "Beban", "Load")} {fmtW(loadLive)} W · {L(lang, "Baterai", "Battery")} {n ? fmtW(Math.abs(n.battW)) : 0} W
              </div>
              {data.device.owner && <div className="mt-1 truncate text-[11px] text-muted-foreground">{data.device.owner.name}</div>}
            </div>
          </div>

          <div>
            <div className="overflow-hidden rounded-3xl p-4 text-white" style={{ background: "linear-gradient(135deg,#0ea5e9 0%,#0369a1 55%,#082f49 100%)" }}>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold"><CreditCard className="h-4 w-4" />PolarBear</span>
                {sub && suggestedPlan && <span className="text-[10px] font-semibold uppercase tracking-wider text-white/80">{lang === "id" ? suggestedPlan.labelId : suggestedPlan.labelEn}</span>}
              </div>
              <div className="mt-4 h-8 w-11 rounded-md bg-foreground/90" aria-hidden />
              <div className="mt-4 grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[9px] uppercase tracking-wider text-white/70">Card holder</div>
                  <div className="mt-0.5 truncate text-xs font-semibold uppercase">{data.device.owner?.name ?? data.device.name}</div>
                </div>
                <div>
                  <div className="text-[9px] uppercase tracking-wider text-white/70">Expires</div>
                  <div className="mt-0.5 text-xs font-semibold">{sub ? `${pad2(new Date(sub.expiresAt).getMonth() + 1)}/${String(new Date(sub.expiresAt).getFullYear()).slice(2)}` : "—"}</div>
                </div>
              </div>
              <div className="mt-2 text-[11px] text-white/85">
                {sub ? `${Math.max(0, subDaysLeft)} ${L(lang, "hari lagi", "days left")}` : L(lang, "Belum ada paket aktif", "No active plan")}
              </div>
            </div>
            {waLink ? (
              <a href={waLink} target="_blank" rel="noreferrer" className="mt-3 flex items-center justify-center gap-1.5 rounded-full bg-[#22c55e] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#16a34a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22c55e]/50">
                <MessageCircle className="h-3.5 w-3.5" />{L(lang, "Perpanjang", "Extend")}
              </a>
            ) : (
              <button type="button" onClick={() => setView("subscription")} className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-full bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <MessageCircle className="h-3.5 w-3.5" />{L(lang, "Perpanjang", "Extend")}
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-3 xl:col-span-3 xl:grid-cols-2">
        <div
          className="pb-card cursor-pointer p-4 md:p-5"
          role="button"
          tabIndex={0}
          aria-label={showToday ? L(lang, "Tampilkan hasil bulan ini", "Show this month") : L(lang, "Tampilkan hasil hari ini", "Show today")}
          onClick={() => setShowToday((v) => !v)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShowToday((v) => !v); } }}
        >
          <div className="flex items-center justify-between gap-2">
            <div key={showToday ? "today" : "month"} className="eyebrow fade-swap flex items-center gap-1.5">
              <Sparkles className="h-3 w-3" />{showToday ? L(lang, "Ringkasan hari ini", "Today summary") : L(lang, "Ringkasan bulan", "Monthly summary")}
            </div>
            <a
              href="#"
              aria-label={L(lang, "Buka Laporan", "Open Reports")}
              title={L(lang, "Buka Laporan", "Open Reports")}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setView("reports"); }}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted/50 text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
          <div className="relative mt-4 min-h-[118px]">
            <div aria-hidden={showToday} className={`absolute inset-0 flex flex-col justify-end pb-3 transition-opacity duration-700 ${showToday ? "pointer-events-none opacity-0" : "opacity-100"}`}>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="stat-num text-[40px] font-bold leading-none tracking-tight text-gradient">{fmtKwh2(monthTotals.hemat)}</span>
                <span className="text-base font-medium text-muted-foreground">kWh {L(lang, "dihemat", "saved")}</span>
              </div>
              <div className="mt-1.5 text-xl font-semibold text-emerald-600 dark:text-emerald-400">≈ {fmtRp(monthTotals.hemat * rate)}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                {lang === "id"
                  ? `PLTS menutup ${monthTotals.ind.toFixed(0)}% kebutuhan listrik bulan ini. Sisa ${fmtKwh(monthTotals.grid)} kWh masih dari PLN.`
                  : `Solar covered ${monthTotals.ind.toFixed(0)}% of this month's demand. ${fmtKwh(monthTotals.grid)} kWh still came from the grid.`}
              </p>
            </div>
            <div aria-hidden={!showToday} className={`absolute inset-0 flex flex-col justify-end pb-3 transition-opacity duration-700 ${showToday ? "opacity-100" : "pointer-events-none opacity-0"}`}>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="stat-num text-[40px] font-bold leading-none tracking-tight text-gradient">{fmtKwh2(today.hematKwh)}</span>
                <span className="text-base font-medium text-muted-foreground">kWh {L(lang, "dihemat", "saved")}</span>
              </div>
              <div className="mt-1.5 text-xl font-semibold text-emerald-600 dark:text-emerald-400">≈ {fmtRp(today.hematKwh * rate)}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                {lang === "id"
                  ? `PLTS menutup ${independence.toFixed(0)}% kebutuhan listrik hari ini. Sisa ${fmtKwh(today.gridImportKwh)} kWh masih dari PLN.`
                  : `Solar covered ${independence.toFixed(0)}% of today's demand. ${fmtKwh(today.gridImportKwh)} kWh still came from the grid.`}
              </p>
            </div>
          </div>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => setView("progress")}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setView("progress"); } }}
          className="relative flex cursor-pointer flex-col overflow-hidden rounded-3xl p-4 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] md:p-5"
          style={{ backgroundImage: "linear-gradient(160deg,#0284c7 0%,#0369a1 55%,#0c4a6e 100%)" }}
        >
          <Flame aria-hidden className="animate-flame-wobble pointer-events-none absolute right-2 top-1/2 h-32 w-32 -translate-y-1/2 text-white/15" />
          <Flame aria-hidden style={{ animationDelay: "0.4s" }} className="animate-flame-wobble pointer-events-none absolute right-28 top-4 h-12 w-12 text-white/20" />
          <Flame aria-hidden style={{ animationDelay: "1.2s" }} className="animate-flame-wobble pointer-events-none absolute right-5 top-2 h-8 w-8 text-white/25" />
          <div className="relative flex flex-1 flex-col justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Flame aria-hidden className="animate-flame-wobble h-7 w-7 fill-[#e0f2fe] text-[#e0f2fe]" />
                <div className="stat-num text-xl font-extrabold leading-none">{streakNow} {L(lang, "Hari Streak", "Days Streak")}</div>
              </div>
              <div className="mt-1 text-sm text-white/85">{streakCheer}</div>
            </div>
            <div className="relative mt-3 max-w-xs">
              <div className="grid grid-cols-7 gap-1">
                {weekStrip.map((d) => (
                  <div key={d.date} className="flex flex-col items-center gap-1">
                    {d.isToday ? (
                      <span className="grid h-8 w-8 place-items-center"><Flame className="animate-flame-wobble h-8 w-8 fill-white text-white" /></span>
                    ) : d.met ? (
                      <span className="grid h-8 w-8 place-items-center text-white"><Check className="h-6 w-6" /></span>
                    ) : (
                      <span className="grid h-8 w-8 place-items-center"><span className="h-2 w-2 rounded-full bg-white/40" /></span>
                    )}
                    <span className={`text-[10px] ${d.isToday ? "font-bold text-white" : "text-white/70"}`}>{d.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        </div>

        <div className="pb-card p-4 md:p-5 xl:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionTitle icon={<Gauge className="h-4 w-4" />} title={chartCfg.title} />
            <Select value={range} onValueChange={(v) => setRange(v as typeof range)}>
              <SelectTrigger className="h-8 w-40 rounded-full text-xs" aria-label={L(lang, "Rentang waktu", "Time range")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1h">{L(lang, "1 Jam", "1 Hour")}</SelectItem>
                <SelectItem value="24h">{L(lang, "24 Jam", "24 Hours")}</SelectItem>
                <SelectItem value="7d">{L(lang, "7 Hari", "7 Days")}</SelectItem>
                <SelectItem value="30d">{L(lang, "30 Hari", "30 Days")}</SelectItem>
                <SelectItem value="90d">{L(lang, "90 Hari", "90 Days")}</SelectItem>
                <SelectItem value="6m">{L(lang, "6 Bulan", "6 Months")}</SelectItem>
                <SelectItem value="1y">{L(lang, "1 Tahun", "1 Year")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="mt-3 flex items-center gap-4 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--solar)" }} />PV</span>
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--battery)" }} />{L(lang, "Beban", "Load")}</span>
            {(range === "1h" || range === "24h") && <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--grid)" }} />{L(lang, "Baterai", "Battery")}</span>}
          </div>
          <div className="mt-5">
            <PowerAreaChart series={chartCfg.series} mode={chartCfg.mode} unit={chartCfg.unit} showSoc={chartCfg.soc} />
          </div>
        </div>

      </div>

    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 xl:grid-cols-4">
        <div className="grid gap-3 grid-cols-2 xl:col-span-3 xl:grid-cols-4">
          {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-[118px] rounded-2xl" />)}
        </div>
        <Skeleton className="h-[118px] rounded-2xl" />
      </div>
      <div className="grid gap-3 xl:grid-cols-4">
        <Skeleton className="h-[420px] rounded-2xl xl:col-span-3" />
        <Skeleton className="h-[420px] rounded-2xl" />
      </div>
      <div className="grid gap-3 xl:grid-cols-4">
        <Skeleton className="h-[360px] rounded-2xl xl:row-span-2" />
        <Skeleton className="h-[360px] rounded-2xl" />
        <Skeleton className="h-[360px] rounded-2xl xl:col-span-2" />
        <Skeleton className="h-[360px] rounded-2xl xl:col-span-3" />
      </div>
    </div>
  );
}
