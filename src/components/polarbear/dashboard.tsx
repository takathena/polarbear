"use client";
// Dashboard — stat cards, Plotly power/energy charts, F10 savings card, weather strip
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight, Thermometer,
  TrendingUp, Info, CloudSun, Cloud, CloudRain, CloudFog, Zap, ChevronUp, ChevronDown,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { PowerChart, EnergyBars, SourceDonut } from "./charts";
import {
  pbGet, fmtW, fmtKwh, fmtKwh2, fmtRp, fmtPct, fmtClock, timeAgo,
  type DashboardData, type Lang,
} from "@/lib/pb";

function Sparkline({ data }: { data: number[] }) {
  if (!data.length) return null;
  const max = Math.max(...data, 1);
  const w = 90, h = 26;
  const pts = data.map((v, i) => `${(i / (data.length - 1 || 1)) * w},${h - (v / max) * (h - 2) - 1}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="opacity-60" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

const WX_ICON = {
  clear: Sun, partly: CloudSun, cloudy: CloudFog, rain: CloudRain,
} as const;

export function WxIcon({ cond, size = 4 }: { cond: string; size?: number }) {
  const I = WX_ICON[cond as keyof typeof WX_ICON] ?? CloudSun;
  return <I className={`h-${size} w-${size}`} aria-hidden style={{ width: size * 4, height: size * 4 }} />;
}

function StatCard({
  icon, label, value, unit, sub, spark, up, children,
}: {
  icon: React.ReactNode; label: string; value: string; unit?: string;
  sub?: React.ReactNode; spark?: number[]; up?: boolean; children?: React.ReactNode;
}) {
  return (
    <Card className="rounded-2xl shadow-sm hover:shadow-md transition-shadow">
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-muted-foreground text-xs font-medium">
          {icon}
          <span>{label}</span>
        </div>
        <div className="mt-2 flex items-end justify-between gap-2">
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
            {unit && <span className="text-xs text-muted-foreground mb-0.5">{unit}</span>}
          </div>
          {spark && <div className="text-foreground"><Sparkline data={spark} /></div>}
        </div>
        {sub && <div className="mt-1.5 text-[11px] text-muted-foreground flex items-center gap-1">{sub}</div>}
        {children}
      </CardContent>
    </Card>
  );
}

function SkeletonGrid() {
  return (
    <div className="space-y-4">
      <div className="grid gap-3 grid-cols-2 xl:grid-cols-5">
        {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-[104px] rounded-2xl" />)}
      </div>
      <Skeleton className="h-[380px] rounded-2xl" />
      <div className="grid gap-3 lg:grid-cols-2">
        <Skeleton className="h-[360px] rounded-2xl" />
        <Skeleton className="h-[360px] rounded-2xl" />
      </div>
    </div>
  );
}

export function DashboardView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, devices, refreshTick } = useStore();
  const [data, setData] = useState<DashboardData | null>(null);
  const [range, setRange] = useState<"24h" | "7d">("24h");
  const [barsRange, setBarsRange] = useState<"7d" | "30d">("7d");
  const [tick, setTick] = useState(0);

  const loading = !data || data.device.id !== selectedDeviceId;

  useEffect(() => {
    if (!selectedDeviceId) return;
    let alive = true;
    pbGet<DashboardData>(`/api/dashboard?deviceId=${selectedDeviceId}`)
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) toast.error("Gagal memuat dashboard"); });
    return () => { alive = false; };
  }, [selectedDeviceId, refreshTick, tick]);

  // gentle auto-refresh every 30s
  useEffect(() => {
    const iv = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(iv);
  }, []);

  const monthly = useMemo(() => data?.daily30 ?? [], [data]);
  const supply = useMemo(() => {
    const pv = monthly.reduce((s, d) => s + d.pvKwh, 0);
    const load = monthly.reduce((s, d) => s + d.loadKwh, 0);
    const chg = monthly.reduce((s, d) => s + d.battChargeKwh, 0);
    const dis = monthly.reduce((s, d) => s + d.battDischargeKwh, 0);
    const grid = monthly.reduce((s, d) => s + d.gridImportKwh, 0);
    const pvDirect = Math.max(0, pv - chg);
    const battNet = Math.max(0, dis - chg);
    return { pvDirect, battNet, grid, total: load || pvDirect + battNet + grid };
  }, [monthly]);

  if (!selectedDeviceId) {
    return (
      <Card className="rounded-2xl">
        <CardContent className="p-10 text-center text-muted-foreground text-sm">
          {lang === "id" ? "Pilih perangkat terlebih dahulu di bilah atas." : "Select a device in the top bar first."}
        </CardContent>
      </Card>
    );
  }
  if (loading || !data) return <SkeletonGrid />;

  const n = data.now;
  const today = data.today;
  const rate = data.rate || 1444.7;
  const sunnyPot = data.sunnyPotentialKwh;
  const wxToday = data.weather[0];
  const interp = wxToday
    ? wxToday.condition === "clear" ? t(lang, "interpSunny")
    : wxToday.condition === "rain" ? t(lang, "interpRain")
    : t(lang, "interpCloudy")
    : null;
  const upDown = (cur: number, ref: number) => {
    const diff = ref === 0 ? 0 : ((cur - ref) / ref) * 100;
    return { diff, up: diff >= 0 };
  };
  const vsY = upDown(today.hematKwh, data.yesterday?.hematKwh ?? 0);
  const vs7 = upDown(today.hematKwh, data.avg7dHemat);

  return (
    <div className="space-y-4">
      {/* headline status line */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
          <span className="relative flex h-2 w-2">
            <span className={`absolute inline-flex h-full w-full rounded-full ${n ? "animate-ping opacity-40" : ""} ${n && data.device.status === "online" ? "bg-foreground" : "bg-muted-foreground"}`} />
            <span className={`relative inline-flex h-2 w-2 rounded-full ${data.device.status === "online" ? "bg-foreground" : "bg-muted-foreground/50"}`} />
          </span>
          {data.device.status === "online" ? t(lang, "online") : t(lang, "offline")}
        </span>
        <span>·</span>
        <span>{t(lang, "lastUpdate")}: {n ? `${fmtClock(n.ts)} (${timeAgo(n.ts)})` : "-"}</span>
      </div>

      {/* stat cards */}
      <div className="grid gap-3 grid-cols-2 xl:grid-cols-5">
        <StatCard
          icon={<Sun className="h-3.5 w-3.5" />} label={t(lang, "pvPower")}
          value={n ? fmtW(n.pvW) : "0"} unit="W"
          spark={data.spark} sub={<span>{fmtKwh(today.pvKwh)} kWh {t(lang, "todayPv").toLowerCase()}</span>}
        />
        <StatCard
          icon={<Home className="h-3.5 w-3.5" />} label={t(lang, "loadPower")}
          value={n ? fmtW(n.loadW) : "0"} unit="W"
          sub={<span>{fmtKwh(today.loadKwh)} kWh {lang === "id" ? "hari ini" : "today"}</span>}
        />
        <StatCard
          icon={n && n.battW < 0 ? <BatteryCharging className="h-3.5 w-3.5" /> : <BatteryMedium className="h-3.5 w-3.5" />}
          label={t(lang, "soc")}
          value={n ? fmtPct(n.soc) : "-"}
          sub={
            n ? (
              <span>
                {t(lang, n.battW > 0 ? "discharging" : n.battW < 0 ? "charging" : "idle")} {n.battW !== 0 ? fmtW(Math.abs(n.battW)) + " W" : ""}
                {today.battChargeKwh > 0 && ` · ↑${fmtKwh(today.battChargeKwh)}`}
                {today.battDischargeKwh > 0 && ` · ↓${fmtKwh(today.battDischargeKwh)}`}
              </span>
            ) : null
          }
        >
          <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
            <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${n?.soc ?? 0}%` }} />
          </div>
        </StatCard>
        <StatCard
          icon={<ArrowLeftRight className="h-3.5 w-3.5" />} label={t(lang, "grid")}
          value={n && n.gridW > 0 ? fmtW(n.gridW) : "0"} unit="W"
          sub={<span>{n && n.gridW > 0 ? t(lang, "gridImportW") : lang === "id" ? "tidak impor" : "not importing"} · {fmtKwh(today.gridImportKwh)} kWh</span>}
        />
        <StatCard
          icon={<TrendingUp className="h-3.5 w-3.5" />} label={t(lang, "todayHemat")}
          value={fmtKwh2(today.hematKwh)} unit="kWh"
          sub={<span>{t(lang, "todayHematRp")} {fmtRp(today.hematKwh * rate)}</span>}
        >
          <div className="mt-2 flex gap-1 text-[10px]">
            <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5">
              {vsY.up ? <ChevronUp className="h-2.5 w-2.5" /> : <ChevronDown className="h-2.5 w-2.5" />}
              {Math.abs(vsY.diff).toFixed(0)}% {t(lang, "vsYesterday")}
            </span>
            <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5">
              {vs7.up ? <ChevronUp className="h-2.5 w-2.5" /> : <ChevronDown className="h-2.5 w-2.5" />}
              {Math.abs(vs7.diff).toFixed(0)}% {t(lang, "vsAvg7d")}
            </span>
          </div>
        </StatCard>
      </div>

      {/* power chart */}
      <Card className="rounded-2xl shadow-sm">
        <CardHeader className="pb-0 flex-row items-center justify-between space-y-0">
          <CardTitle className="text-sm font-semibold">{range === "24h" ? t(lang, "powerChart24") : t(lang, "powerChart7d")}</CardTitle>
          <div className="inline-flex rounded-full border border-border p-0.5">
            {(["24h", "7d"] as const).map((r) => (
              <button key={r} onClick={() => setRange(r)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${range === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {r === "24h" ? t(lang, "range24h") : t(lang, "range7d")}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="pt-2">
          {range === "24h" ? (
            <PowerChart lang={lang} mode="24h"
              series={data.series24h.map((p) => ({ ts: p.ts, pvW: p.pvW, loadW: p.loadW, battW: p.battW, soc: p.soc }))} />
          ) : (
            <PowerChart lang={lang} mode="7d"
              series={data.hourly7d.map((h) => ({
                ts: h.hourTs, pvW: h.pvWh, loadW: h.loadWh,
                battW: h.battNetWh ?? 0, soc: h.socAvg ?? 0,
              }))} />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-3 xl:grid-cols-2">
        {/* energy bars */}
        <Card className="rounded-2xl shadow-sm">
          <CardHeader className="pb-0 flex-row items-center justify-between space-y-0">
            <CardTitle className="text-sm font-semibold">{t(lang, "energyBars")}</CardTitle>
            <div className="inline-flex rounded-full border border-border p-0.5">
              {(["7d", "30d"] as const).map((r) => (
                <button key={r} onClick={() => setBarsRange(r)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${barsRange === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                  {r === "7d" ? t(lang, "energyBars7") : t(lang, "energyBars30")}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent className="pt-2">
            <EnergyBars lang={lang}
              days={(barsRange === "7d" ? monthly.slice(-7) : monthly).map((d) => ({ day: d.day, pvKwh: d.pvKwh, loadKwh: d.loadKwh, hematKwh: d.hematKwh }))} />
          </CardContent>
        </Card>

        {/* savings + weather card (F10) */}
        <Card className="rounded-2xl shadow-sm">
          <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Zap className="h-4 w-4" /> {t(lang, "monthToDate")}: {fmtKwh(data.monthHematKwh)} kWh
            </CardTitle>
            <TooltipProvider delayDuration={100}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full">
                    <Info className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="left" className="max-w-64">
                  <p className="font-semibold text-xs">{t(lang, "methodFormula")}</p>
                  <p className="text-xs font-normal mt-1 text-muted-foreground">{t(lang, "methodDesc")}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </CardHeader>
          <CardContent className="space-y-4 pt-0">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="rounded-full bg-muted px-2 py-0.5 font-medium">{t(lang, "methodNote")}</span>
              <code className="text-[11px] text-muted-foreground">PV + bat.dis − bat.chg</code>
              <span className="text-muted-foreground">≈ {fmtRp(data.monthHematKwh * rate)} / {t(lang, "monthToDate").toLowerCase()}</span>
            </div>

            {/* proyeksi + pembanding (F-10) */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-border p-2">
                <div className="text-[10px] text-muted-foreground">{t(lang, "projEod")}</div>
                <div className="text-sm font-semibold tabular-nums mt-0.5">
                  {data.projHematKwh != null ? `${fmtKwh(data.projHematKwh)} kWh` : "–"}
                </div>
              </div>
              <div className="rounded-xl border border-border p-2">
                <div className="text-[10px] text-muted-foreground">{t(lang, "monthToDate")}</div>
                <div className="text-sm font-semibold tabular-nums mt-0.5">{fmtKwh(data.monthHematKwh)} kWh</div>
                <div className="text-[10px] text-muted-foreground">≈ {fmtRp(data.monthHematKwh * rate)}</div>
              </div>
              <div className="rounded-xl border border-border p-2">
                <div className="text-[10px] text-muted-foreground">{t(lang, "monthPrev")}</div>
                <div className="text-sm font-semibold tabular-nums mt-0.5">{fmtKwh(data.monthPrevHematKwh)} kWh</div>
                <div className="text-[10px] text-muted-foreground">≈ {fmtRp(data.monthPrevHematKwh * rate)}</div>
              </div>
            </div>

            {interp && (
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <CloudSun className="h-3 w-3 shrink-0" />{interp}
              </p>
            )}

            {wxToday && (
              <div className="rounded-xl border border-border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <WxIcon cond={wxToday.condition} size={5} />
                    <div>
                      <div className="text-sm font-medium">
                        {t(lang, ("wx" + wxToday.condition[0].toUpperCase() + wxToday.condition.slice(1)) as DictKey)}
                        <span className="text-muted-foreground text-xs font-normal"> · {fmtPct(wxToday.cloudPct)} {t(lang, "cloudPct")}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">{t(lang, "weatherToday")} · {wxToday.tempMinC}–{wxToday.tempMaxC}°C</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-muted-foreground">{t(lang, "sunnyEstLabel")}</div>
                    <div className="text-sm font-semibold tabular-nums">
                      {sunnyPot != null ? `≈ ${fmtKwh(sunnyPot)} kWh · ${fmtRp(sunnyPot * rate)}` : "–"}
                    </div>
                  </div>
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {data.weather.slice(1, 7).map((w) => (
                    <div key={w.day} className="flex flex-col items-center gap-0.5 rounded-lg bg-muted/50 px-2 py-1.5 min-w-[52px]">
                      <span className="text-[10px] text-muted-foreground">{w.day.slice(8)}/{w.day.slice(5, 7)}</span>
                      <WxIcon cond={w.condition} size={3.5} />
                      <span className="text-[10px] text-muted-foreground">{w.tempMaxC}°</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* supply mix */}
            <div>
              <div className="text-xs font-medium text-muted-foreground mb-1">{t(lang, "sourceBreakdown")}</div>
              <div className="grid grid-cols-[auto_1fr] gap-2 items-center">
                <SourceDonut pvDirect={supply.pvDirect} batteryNet={supply.battNet} gridImport={supply.grid} total={supply.total} />
                <div className="space-y-2 text-xs">
                  {[
                    { k: "srcPvDirect", v: supply.pvDirect, c: "bg-primary" },
                    { k: "srcBattery", v: supply.battNet, c: "bg-primary/50" },
                    { k: "srcGrid", v: supply.grid, c: "bg-primary/20" },
                  ].map((row) => {
                    const pct = supply.total ? (row.v / supply.total) * 100 : 0;
                    return (
                      <div key={row.k}>
                        <div className="flex justify-between mb-0.5">
                          <span className="text-muted-foreground">{t(lang, row.k as DictKey)}</span>
                          <span className="font-medium tabular-nums">{fmtKwh(row.v)} kWh · {pct.toFixed(0)}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                          <div className={`h-full rounded-full ${row.c}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
