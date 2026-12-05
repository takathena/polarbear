"use client";
// Dashboard — Solar Command Center: live energy flow, gauges, interactive analytics.
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight, Thermometer,
  TrendingUp, Info, CloudSun, Cloud, CloudRain, CloudFog, Zap, ChevronUp, ChevronDown,
  Activity, Gauge, Sparkles, Clock3, Bell, ArrowUpRight, Leaf,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useStore } from "@/lib/store";
import { t } from "@/lib/i18n";
import {
  pbGet, fmtW, fmtKwh, fmtKwh2, fmtRp, fmtPct, fmtClock, timeAgo,
  type DashboardData, type Lang,
} from "@/lib/pb";
import { Sparkline, SocRing, Meter, PowerAreaChart, EnergyBalanceChart, EnergyFlow, SavingsRing, useTween } from "./viz";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

export const WX_ICON = { clear: Sun, partly: CloudSun, cloudy: CloudFog, rain: CloudRain } as const;
export function WxIcon({ cond, size = 4 }: { cond: string; size?: number }) {
  const I = WX_ICON[cond as keyof typeof WX_ICON] ?? CloudSun;
  return <I aria-hidden style={{ width: size * 4, height: size * 4 }} />;
}

type AlertMini = { id: string; severity: string; message: string; ts: string; readAt: string | null; deviceName?: string };

function LiveClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const iv = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);
  if (!now) return <span className="tabular-nums">--:--:--</span>;
  const wib = new Date(now.getTime() + 7 * 3600_000);
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const mm = String(wib.getUTCMinutes()).padStart(2, "0");
  const ss = String(wib.getUTCSeconds()).padStart(2, "0");
  return <span className="tabular-nums">{hh}:{mm}<span className="opacity-50">:{ss}</span></span>;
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
          <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold ${delta.v >= 0 ? "bg-emerald-500/10 text-emerald-500" : "bg-rose-500/10 text-rose-400"}`}>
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

function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { v: T; label: string }[] }) {
  return (
    <div className="inline-flex rounded-full border border-border/70 bg-muted/40 p-0.5">
      {options.map((o) => (
        <button
          key={o.v}
          onClick={() => onChange(o.v)}
          className={`rounded-full px-3 py-1 text-[11px] font-semibold transition-all ${value === o.v ? "bg-background text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function DashboardView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, devices, refreshTick } = useStore();
  const [data, setData] = useState<DashboardData | null>(null);
  const [range, setRange] = useState<"24h" | "7d">("24h");
  const [barsRange, setBarsRange] = useState<"7d" | "30d">("7d");
  const [tick, setTick] = useState(0);
  const [alerts, setAlerts] = useState<AlertMini[]>([]);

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
    return () => { alive = false; };
  }, [selectedDeviceId, refreshTick, tick, lang]);

  useEffect(() => {
    const iv = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(iv);
  }, []);

  const monthly = useMemo(() => data?.daily30 ?? [], [data]);
  const supply = useMemo(() => {
    const pv = monthly.reduce((s, d) => s + d.pvKwh, 0);
    const chg = monthly.reduce((s, d) => s + d.battChargeKwh, 0);
    const dis = monthly.reduce((s, d) => s + d.battDischargeKwh, 0);
    const grid = monthly.reduce((s, d) => s + d.gridImportKwh, 0);
    const pvDirect = Math.max(0, pv - chg);
    const battNet = Math.max(0, dis);
    const total = pvDirect + battNet + grid;
    return { pvDirect, battNet, grid, total };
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
  const online = data.device.status === "online" && !!n;
  const independence = today.loadKwh > 0 ? Math.max(0, Math.min(100, ((today.loadKwh - today.gridImportKwh) / today.loadKwh) * 100)) : 100;
  const selfUse = today.pvKwh > 0 ? Math.max(0, Math.min(100, ((today.pvKwh - today.battChargeKwh) / today.pvKwh) * 100)) : 0;

  const diff = (cur: number, ref: number) => (ref ? ((cur - ref) / ref) * 100 : 0);
  const vsY = diff(today.hematKwh, data.yesterday?.hematKwh ?? 0);
  const vs7 = diff(today.hematKwh, data.avg7dHemat);

  const days = barsRange === "7d" ? monthly.slice(-7) : monthly;
  const hourly = data.hourly7d.map((h) => ({ ts: h.hourTs, pv: h.pvWh, load: h.loadWh }));
  const series24 = data.series24h.map((p) => ({ ts: p.ts, pv: p.pvW, load: p.loadW, battery: p.battW, soc: p.soc }));
  const chartTitle = range === "24h" ? L(lang, "Daya 24 jam terakhir", "Last 24 hours power") : L(lang, "Energi 7 hari terakhir", "Last 7 days energy");

  const interp = wxToday
    ? wxToday.condition === "clear" ? L(lang, "Langit cerah — produksi PLTS diprediksi optimal hari ini.", "Clear sky — solar output expected to peak today.")
    : wxToday.condition === "rain" ? L(lang, "Hujan — produksi turun, baterai jadi penopang utama.", "Rain — output drops, battery carries the load.")
    : L(lang, "Berawan — produksi moderat sepanjang hari.", "Cloudy — moderate output through the day.")
    : null;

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
            <span>{t(lang, "lastUpdate")}: {n ? `${fmtClock(n.ts)} (${timeAgo(n.ts)})` : "-"}</span>
            {data.device.location && (<><span>·</span><span className="truncate">{data.device.location}</span></>)}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold ${online ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400" : "border-border bg-muted/50 text-muted-foreground"}`}>
            <Activity className="h-3.5 w-3.5" />{online ? L(lang, "Sistem aktif", "System online") : L(lang, "Terputus", "Offline")}
          </span>
        </div>
      </div>

      {/* ===== KPI cards ===== */}
      <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard
          icon={<Sun className="h-4 w-4" />} tone="var(--solar)" label={L(lang, "PV saat ini", "Live PV")}
          value={fmtW(pvLive)} unit="W" spark={data.spark.slice(-24)}
          sub={<span>{fmtKwh(today.pvKwh)} kWh {L(lang, "hari ini", "today")}</span>}
        />
        <KpiCard
          icon={<Home className="h-4 w-4" />} tone="var(--battery)" label={L(lang, "Beban", "Load")}
          value={fmtW(loadLive)} unit="W"
          sub={<span>{fmtKwh(today.loadKwh)} kWh {L(lang, "hari ini", "today")}</span>}
        />
        <KpiCard
          icon={n && n.battW < 0 ? <BatteryCharging className="h-4 w-4" /> : <BatteryMedium className="h-4 w-4" />} tone="var(--grid)"
          label={L(lang, "Baterai", "Battery")} value={n ? fmtPct(n.soc) : "-"}
          sub={<span>{n ? (n.battW < 0 ? L(lang, "Mengisi", "Charging") : n.battW > 0 ? L(lang, "Menguras", "Discharging") : L(lang, "Siaga", "Idle")) : "-"}{n && n.battW !== 0 ? ` · ${fmtW(Math.abs(n.battW))} W` : ""}</span>}
        />
        <KpiCard
          icon={<ArrowLeftRight className="h-4 w-4" />} tone="var(--battery)" label="PLN"
          value={n && n.gridW > 0 ? fmtW(n.gridW) : "0"} unit="W"
          sub={<span>{fmtKwh(today.gridImportKwh)} kWh {L(lang, "impor", "import")}</span>}
        />
        <div className="col-span-2 md:col-span-1">
          <KpiCard
            icon={<Leaf className="h-4 w-4" />} tone="var(--energy)" label={L(lang, "Hemat hari ini", "Saved today")}
            value={fmtRp(today.hematKwh * rate)}
            sub={<span>{fmtKwh2(today.hematKwh)} kWh</span>} delta={{ v: vsY, label: L(lang, "vs kemarin", "vs yest.") }}
          />
        </div>
      </div>

      {/* ===== flow + SOC ===== */}
      <div className="grid gap-3 xl:grid-cols-3">
        <div className="pb-card xl:col-span-2 p-4 md:p-5">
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
          <div className="mt-1">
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

        <div className="pb-card flex flex-col items-center p-5">
          <div className="flex w-full items-center justify-between">
            <SectionTitle icon={<BatteryMedium className="h-4 w-4" />} title={L(lang, "Status baterai", "Battery status")} />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{L(lang, "real-time", "live")}</span>
          </div>
          <div className="my-3">
            <SocRing soc={n?.soc ?? 0} />
          </div>
          <div className="w-full space-y-2.5">
            <div>
              <div className="mb-1 flex justify-between text-[11px]"><span className="text-muted-foreground">{L(lang, "Energi masuk", "Charged")}</span><span className="stat-num font-semibold">{fmtKwh2(today.battChargeKwh)} kWh</span></div>
              <Meter pct={today.battChargeKwh ? 100 : 0} color="var(--solar)" />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-[11px]"><span className="text-muted-foreground">{L(lang, "Energi keluar", "Discharged")}</span><span className="stat-num font-semibold">{fmtKwh2(today.battDischargeKwh)} kWh</span></div>
              <Meter pct={today.battDischargeKwh ? 100 : 0} color="var(--grid)" />
            </div>
            <div className="flex items-center justify-between rounded-xl bg-muted/40 px-3 py-2 text-[11px]">
              <span className="flex items-center gap-1.5 text-muted-foreground"><Thermometer className="h-3.5 w-3.5" /> {L(lang, "Suhu", "Temp")}</span>
              <span className="stat-num font-semibold">{n ? `${n.tempC.toFixed(1)}°C` : "–"}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ===== chart + savings ===== */}
      <div className="grid gap-3 xl:grid-cols-3">
        <div className="pb-card xl:col-span-2 p-4 md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionTitle icon={<Gauge className="h-4 w-4" />} title={chartTitle} />
            <Segmented
              value={range}
              onChange={setRange}
              options={[
                { v: "24h", label: L(lang, "24 jam", "24 h") },
                { v: "7d", label: L(lang, "7 hari", "7 d") },
              ]}
            />
          </div>
          <div className="mt-3 flex items-center gap-4 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--solar)" }} />PV</span>
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--battery)" }} />{L(lang, "Beban", "Load")}</span>
            {range === "24h" && <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--grid)" }} />{L(lang, "Baterai", "Battery")}</span>}
          </div>
          <div className="mt-1">
            {range === "24h"
              ? <PowerAreaChart series={series24} mode="24h" unit="W" showSoc />
              : <PowerAreaChart series={hourly} mode="7d" unit="Wh" showSoc={false} />}
          </div>
        </div>

        <div className="pb-card p-5">
          <SectionTitle
            icon={<Sparkles className="h-4 w-4" />}
            title={L(lang, "Penghematan", "Savings")}
            right={
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button className="grid h-6 w-6 place-items-center rounded-full text-muted-foreground hover:bg-muted"><Info className="h-3.5 w-3.5" /></button>
                  </TooltipTrigger>
                  <TooltipContent side="left" className="max-w-64">
                    <p className="text-xs font-semibold">{t(lang, "methodFormula")}</p>
                    <p className="mt-1 text-xs font-normal text-muted-foreground">{t(lang, "methodDesc")}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            }
          />
          <div className="mt-4 flex flex-col items-center">
            <SavingsRing value={data.monthHematKwh} max={Math.max(data.monthPrevHematKwh, data.monthHematKwh, 1)} />
            <div className="mt-2 text-center">
              <div className="stat-num text-lg font-bold text-gradient">{fmtRp(data.monthHematKwh * rate)}</div>
              <div className="text-[11px] text-muted-foreground">{L(lang, "bulan ini", "this month")} · {fmtKwh(data.monthHematKwh)} kWh</div>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-border/60 bg-muted/30 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "Proyeksi akhir hari", "EOD projection")}</div>
              <div className="stat-num mt-0.5 text-sm font-semibold">{data.projHematKwh != null ? `${fmtKwh(data.projHematKwh)} kWh` : "–"}</div>
            </div>
            <div className="rounded-xl border border-border/60 bg-muted/30 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "Bulan lalu", "Last month")}</div>
              <div className="stat-num mt-0.5 text-sm font-semibold">{fmtKwh(data.monthPrevHematKwh)} kWh</div>
            </div>
          </div>
          <div className="mt-2 flex items-center justify-between rounded-xl bg-muted/30 px-3 py-2 text-[11px]">
            <span className="text-muted-foreground">{L(lang, "Rata-rata 7 hari", "7-day average")}</span>
            <span className="stat-num font-semibold">{fmtKwh(data.avg7dHemat)} kWh</span>
          </div>
          <div className="mt-1 flex items-center justify-between rounded-xl bg-muted/30 px-3 py-2 text-[11px]">
            <span className="text-muted-foreground">{L(lang, "Tarif listrik", "Electricity rate")}</span>
            <span className="stat-num font-semibold">{fmtRp(rate)}/kWh</span>
          </div>
        </div>
      </div>

      {/* ===== balance + weather + alerts ===== */}
      <div className="grid gap-3 xl:grid-cols-3">
        <div className="pb-card xl:col-span-2 p-4 md:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionTitle icon={<TrendingUp className="h-4 w-4" />} title={L(lang, "Neraca energi harian", "Daily energy balance")} />
            <Segmented
              value={barsRange}
              onChange={setBarsRange}
              options={[
                { v: "7d", label: L(lang, "7 hari", "7 d") },
                { v: "30d", label: L(lang, "30 hari", "30 d") },
              ]}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--solar)" }} />PV {L(lang, "langsung", "direct")}</span>
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--grid)" }} />{L(lang, "Baterai", "Battery")}</span>
            <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--battery)" }} />PLN</span>
            <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded" style={{ background: "var(--energy)" }} />{L(lang, "Beban", "Load")}</span>
          </div>
          <div className="mt-1">
            <EnergyBalanceChart days={days} />
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 border-t border-border/60 pt-3">
            {[
              { k: L(lang, "PV langsung", "PV direct"), v: supply.pvDirect, c: "var(--solar)" },
              { k: L(lang, "Baterai", "Battery"), v: supply.battNet, c: "var(--grid)" },
              { k: "PLN", v: supply.grid, c: "var(--battery)" },
            ].map((row) => {
              const pct = supply.total ? (row.v / supply.total) * 100 : 0;
              return (
                <div key={row.k}>
                  <div className="flex justify-between text-[10px] text-muted-foreground"><span>{row.k}</span><span className="stat-num">{pct.toFixed(0)}%</span></div>
                  <Meter pct={pct} color={row.c} height={5} />
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-3">
          <div className="pb-card p-4">
            <SectionTitle icon={<CloudSun className="h-4 w-4" />} title={L(lang, "Cuaca & potensi", "Weather & potential")} />
            {wxToday ? (
              <div className="mt-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="grid h-12 w-12 place-items-center rounded-2xl" style={{ background: "color-mix(in oklab, var(--solar) 16%, transparent)", color: "var(--solar)" }}>
                    <WxIcon cond={wxToday.condition} size={6} />
                  </div>
                  <div>
                    <div className="text-sm font-semibold">{t(lang, ("wx" + wxToday.condition[0].toUpperCase() + wxToday.condition.slice(1)) as any)}</div>
                    <div className="text-[11px] text-muted-foreground">{wxToday.tempMinC}–{wxToday.tempMaxC}°C · {fmtPct(wxToday.cloudPct)} {L(lang, "awan", "cloud")}</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{L(lang, "Potensi", "Potential")}</div>
                  <div className="stat-num text-sm font-semibold">{sunnyPot != null ? `${fmtKwh(sunnyPot)} kWh` : "–"}</div>
                </div>
              </div>
            ) : <div className="mt-3 text-xs text-muted-foreground">–</div>}
            {interp && <p className="mt-2 text-[11px] text-muted-foreground">{interp}</p>}
            <div className="mt-3 flex gap-1.5 overflow-x-auto pb-0.5">
              {data.weather.slice(1, 7).map((w) => (
                <div key={w.day} className="flex min-w-[48px] flex-col items-center gap-0.5 rounded-xl bg-muted/40 px-2 py-1.5">
                  <span className="text-[10px] text-muted-foreground">{w.day.slice(8)}/{w.day.slice(5, 7)}</span>
                  <WxIcon cond={w.condition} size={3.5} />
                  <span className="text-[10px] text-muted-foreground">{w.tempMaxC}°</span>
                </div>
              ))}
            </div>
          </div>

          <div className="pb-card p-4">
            <SectionTitle icon={<Bell className="h-4 w-4" />} title={L(lang, "Peringatan terbaru", "Latest alerts")}
              right={<a href="#" onClick={(e) => { e.preventDefault(); useStore.getState().setView("alerts"); }} className="text-[11px] font-semibold text-energy hover:underline">{L(lang, "Lihat semua", "View all")} <ArrowUpRight className="inline h-3 w-3" /></a>}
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
        </div>
      </div>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 grid-cols-2 xl:grid-cols-5">
        {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-[118px] rounded-2xl" />)}
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        <Skeleton className="h-[420px] rounded-2xl xl:col-span-2" />
        <Skeleton className="h-[420px] rounded-2xl" />
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        <Skeleton className="h-[360px] rounded-2xl xl:col-span-2" />
        <Skeleton className="h-[360px] rounded-2xl" />
      </div>
    </div>
  );
}
