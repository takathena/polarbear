"use client";
// Reports view — monthly by-source summary + daily table + CSV export
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, FileBarChart2, Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight, Printer, Leaf, Gauge, Sparkles } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useStore } from "@/lib/store";
import { t, wxLabel } from "@/lib/i18n";
import { pbGet, fmtKwh, fmtKwh2, fmtRp, type Lang, conditionIconKey } from "@/lib/pb";
import { WxIcon } from "./dashboard";
import { ButtonGroup } from "@/components/polarbear/button-group";
import { EnergyBalanceChart, Meter } from "./viz";

type ReportData = {
  month: string;
  months: string[];
  totals: {
    pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number;
    gridImportKwh: number; hematKwh: number; hematRp: number;
  };
  daily: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; gridImportKwh: number; battChargeKwh: number; battDischargeKwh: number; weatherCondition: string; cloudPct: number; requests?: number }[];
  weatherMix: { condition: string; days: number }[];
};

export function ReportsView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, session, refreshTick } = useStore();
  const [data, setData] = useState<ReportData | null>(null);
  const [month, setMonth] = useState<string>("");
  const [wxFilter, setWxFilter] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedDeviceId) return;
    const url = `/api/reports?deviceId=${selectedDeviceId}${month ? `&month=${month}` : ""}`;
    pbGet<ReportData>(url).then(setData).catch(() => setData(null));
  }, [selectedDeviceId, month, refreshTick]);

  // Scroll ke hari cocok pertama saat filter cuaca dipilih.
  useEffect(() => {
    if (!wxFilter || !data) return;
    const first = data.daily.find((d) => conditionIconKey(d.weatherCondition) === wxFilter);
    if (first) document.getElementById(`wx-day-${first.day}`)?.scrollIntoView({ block: "center" });
  }, [wxFilter, data]);

  const csv = useMemo(() => {
    if (!data) return "";
    const head = "day,pv_kwh,load_kwh,batt_charge_kwh,batt_discharge_kwh,grid_import_kwh,hemat_kwh,hemat_rp,weather,cloud_pct";
    const rows = data.daily.map((d) =>
      [d.day, d.pvKwh, d.loadKwh, d.battChargeKwh, d.battDischargeKwh, d.gridImportKwh, d.hematKwh, Math.round(d.hematRp), d.weatherCondition, d.cloudPct].join(",")
    );
    return [head, ...rows].join("\n");
  }, [data]);

  const exportCsv = () => {
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `polarbear-laporan-${data?.month ?? ""}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success(lang === "id" ? "CSV diunduh" : "CSV downloaded");
  };

  if (!selectedDeviceId) {
    return (
      <Card className="rounded-[12px]">
        <CardContent className="p-10 text-center text-sm text-muted-foreground">
          {lang === "id" ? "Pilih perangkat terlebih dahulu di sidebar." : "Select a device in the sidebar first."}
        </CardContent>
      </Card>
    );
  }
  if (!data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-[130px] rounded-xl" />
        <div className="grid gap-3 sm:grid-cols-3">
          {[...Array(6)].map((_, i) => <Skeleton key={i} className="h-[110px] rounded-xl" />)}
        </div>
        <Skeleton className="h-[320px] rounded-xl" />
        <Skeleton className="h-[300px] rounded-xl" />
      </div>
    );
  }

  const T = data.totals;
  const rate = session?.rateRpPerKwh ?? 1444.7;
  const selfSufficiency = T.loadKwh > 0 ? Math.max(0, Math.min(100, ((T.loadKwh - T.gridImportKwh) / T.loadKwh) * 100)) : 100;
  const cleanShare = T.loadKwh > 0 ? Math.max(0, Math.min(100, (T.pvKwh / T.loadKwh) * 100)) : 0;
  const rows: { icon: React.ReactNode; label: string; kwh: number; tone: string }[] = [
    { icon: <Sun className="h-3.5 w-3.5" />, label: t(lang, "pvEnergy"), kwh: T.pvKwh, tone: "var(--solar)" },
    { icon: <Home className="h-3.5 w-3.5" />, label: t(lang, "loadEnergy"), kwh: T.loadKwh, tone: "var(--battery)" },
    { icon: <BatteryCharging className="h-3.5 w-3.5" />, label: t(lang, "battCharge"), kwh: T.battChargeKwh, tone: "var(--grid)" },
    { icon: <BatteryMedium className="h-3.5 w-3.5" />, label: t(lang, "battDischarge"), kwh: T.battDischargeKwh, tone: "var(--grid)" },
    { icon: <ArrowLeftRight className="h-3.5 w-3.5" />, label: t(lang, "gridImport"), kwh: T.gridImportKwh, tone: "var(--battery)" },
  ];

  const weatherItems = (() => {
    const agg = new Map<string, { condition: string; days: number }>();
    for (const w of data.weatherMix) {
      const k = conditionIconKey(w.condition);
      const prev = agg.get(k);
      if (prev) prev.days += w.days;
      else agg.set(k, { condition: w.condition, days: w.days });
    }
    return [...agg.values()];
  })();

  return (
    <div className="space-y-4">
      <div className="sticky top-[var(--stick-offset,72px)] z-50 flex justify-center pointer-events-none isolate">
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border bg-card p-1 shadow-sm">
          <Select value={data.month} onValueChange={(m) => { setMonth(m); setWxFilter(null); }}>
            <SelectTrigger className="h-8 w-fit whitespace-nowrap rounded-full border-0 bg-transparent px-3 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {data.months.map((m) => (
                <SelectItem key={m} value={m}>
                  {new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { month: "long", year: "numeric" }).format(new Date(m + "-02T00:00:00Z"))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span aria-hidden className="h-5 w-px bg-border" />
          <button type="button" disabled={!data.daily.length} onClick={exportCsv} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition hover:bg-muted disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <Download className="h-3.5 w-3.5" />{t(lang, "exportCsv")}
          </button>
          <button type="button" disabled={!data.daily.length} onClick={() => window.open(`/report?deviceId=${selectedDeviceId}&month=${data.month}`, "_blank")} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition hover:bg-muted disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <Printer className="h-3.5 w-3.5" />{lang === "id" ? "Cetak PDF" : "Print PDF"}
          </button>
        </div>
      </div>

      {data.daily.length === 0 ? (
        <div className="grid place-items-center py-24 text-center">
          <FileBarChart2 className="h-10 w-10 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">{t(lang, "noReportData")}</p>
        </div>
      ) : (
        <>
          {/* hero summary + kemandirian + energi bersih (card terpisah, layout sketsa) */}
          <div className="grid gap-3 lg:grid-cols-4">
            <div className="pb-card overflow-hidden p-4 md:p-5 lg:col-span-2">
              <div className="eyebrow flex items-center gap-1.5"><Sparkles className="h-3 w-3" />{lang === "id" ? "Ringkasan bulan" : "Monthly summary"}</div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="stat-num text-4xl font-bold tracking-tight text-foreground">{fmtKwh2(T.hematKwh)}</span>
                <span className="text-base font-medium text-muted-foreground">kWh {lang === "id" ? "dihemat" : "saved"}</span>
                <span className="rounded-full px-2.5 py-1 text-[22px] font-semibold text-emerald-600 dark:text-emerald-400">≈ {fmtRp(T.hematRp)}</span>
              </div>
              <p className="mt-1 max-w-md text-[11px] text-muted-foreground">
                {lang === "id"
                  ? `PLTS menutup ${selfSufficiency.toFixed(0)}% kebutuhan listrik bulan ini. Sisa ${fmtKwh(T.gridImportKwh)} kWh masih dari PLN.`
                  : `Solar covered ${selfSufficiency.toFixed(0)}% of this month's demand. ${fmtKwh(T.gridImportKwh)} kWh still came from the grid.`}
              </p>
            </div>
            <div className="pb-card flex flex-col justify-center p-4 md:p-5">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Gauge className="h-3.5 w-3.5" />{lang === "id" ? "Kemandirian" : "Independence"}</div>
              <div className="stat-num mt-2 text-3xl font-bold leading-none text-foreground">{selfSufficiency.toFixed(0)}%</div>
              <div className="mt-2 text-[11px] text-muted-foreground">PLN {fmtKwh(T.gridImportKwh)} kWh</div>
              <div><Meter pct={selfSufficiency} color="var(--energy)" height={6} goalLabel={lang === "id" ? "mandiri penuh" : "fully independent"} goalMessages={null} tip={lang === "id" ? `Mandiri ${Math.round(selfSufficiency)}% · Belum mandiri ${Math.max(0, 100 - Math.round(selfSufficiency))}%` : `Independent ${Math.round(selfSufficiency)}% · Not yet independent ${Math.max(0, 100 - Math.round(selfSufficiency))}%`} /></div>
            </div>
            <div className="pb-card flex flex-col justify-center p-4 md:p-5">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Leaf className="h-3.5 w-3.5" />{lang === "id" ? "Energi bersih" : "Clean energy"}</div>
              <div className="stat-num mt-2 flex items-baseline gap-1.5 text-3xl font-bold leading-none text-foreground">{fmtKwh(T.pvKwh)}<span className="text-xs font-normal text-muted-foreground">kWh</span></div>
              <div className="mt-2 text-[11px] text-muted-foreground">{lang === "id" ? "Total PV bulan ini" : "Total PV this month"}</div>
              <div><Meter pct={cleanShare} color="var(--solar)" height={6} goalMessages={null} tip={lang === "id" ? `PV ${fmtKwh(T.pvKwh)} kWh · ${Math.round(cleanShare)}% dari beban ${fmtKwh(T.loadKwh)} kWh` : `PV ${fmtKwh(T.pvKwh)} kWh · ${Math.round(cleanShare)}% of ${fmtKwh(T.loadKwh)} kWh load`} /></div>
            </div>
          </div>

          {/* totals: 5 sumber + hemat */}
          <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
            {rows.map((r) => (
              <div key={r.label} className="pb-card flex min-h-[92px] flex-col justify-center p-4">
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span style={{ color: r.tone }}>{r.icon}</span>{r.label}
                </div>
                <div className="stat-num mt-1 text-[22px] font-semibold leading-tight text-foreground">{fmtKwh(r.kwh)}<span className="text-xs font-normal text-muted-foreground"> kWh</span></div>
              </div>
            ))}
          </div>

          {/* daily balance chart */}
          <Card className="rounded-[12px]">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-0">
              <div>
                <CardTitle className="text-sm font-semibold">{lang === "id" ? "Neraca energi harian" : "Daily energy balance"}</CardTitle>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{lang === "id" ? "Sumber listrik tiap hari vs beban rumah" : "Daily supply mix versus home load"}</p>
              </div>
              <div className="hidden items-center gap-3 text-[10px] text-muted-foreground sm:flex">
                <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--solar)" }} />PV</span>
                <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--grid)" }} />{lang === "id" ? "Baterai" : "Battery"}</span>
                <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: "var(--battery)" }} />PLN</span>
                <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded" style={{ background: "var(--energy)" }} />{lang === "id" ? "Beban" : "Load"}</span>
              </div>
            </CardHeader>
            <CardContent className="pt-2">
              <EnergyBalanceChart days={data.daily} />
            </CardContent>
          </Card>

          {/* weather mix */}
          <div className="flex flex-wrap items-center justify-center gap-2">
            <ButtonGroup size="md" label={lang === "id" ? "Filter cuaca" : "Weather filter"} items={weatherItems.map((w) => { const key = conditionIconKey(w.condition); const active = wxFilter === key; return { id: w.condition, label: `${wxLabel(lang, w.condition)} · ${w.days} ${lang === "id" ? "hari" : "days"}`, icon: <WxIcon cond={key} size={3} />, active, onClick: () => setWxFilter(active ? null : key) }; })} />
          </div>

          {/* daily table */}
          <Card className="rounded-[12px]">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">{t(lang, "dailyDetail")}</CardTitle>
            </CardHeader>
            <CardContent className="px-0 pb-0">
              <div className="max-h-[420px] overflow-y-auto" style={{ scrollbarWidth: "thin" }}>
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-card z-10 border-b border-border">
                    <tr className="text-left text-muted-foreground">
                      <th className="px-4 py-2 font-medium">{t(lang, "day")}</th>
                      <th className="px-3 py-2 font-medium text-right">PV</th>
                      <th className="px-3 py-2 font-medium text-right">{t(lang, "loadPower")}</th>
                      <th className="px-3 py-2 font-medium text-right">{t(lang, "hemat")}</th>
                      <th className="px-3 py-2 font-medium text-right">Rp</th>
                      <th className="px-4 py-2 font-medium text-right">{t(lang, "weather")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.daily.map((d) => (
                      <tr
                        key={d.day}
                        id={`wx-day-${d.day}`}
                        className={`border-b border-border/60 transition hover:bg-muted/40 ${wxFilter && conditionIconKey(d.weatherCondition) === wxFilter ? "bg-energy/15" : wxFilter ? "opacity-35" : ""}`}
                      >
                        <td className="px-4 py-2 font-medium">{d.day.slice(8)}/{d.day.slice(5, 7)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtKwh(d.pvKwh)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtKwh(d.loadKwh)}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold">{fmtKwh(d.hematKwh)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmtRp(d.hematRp)}</td>
                        <td className="px-4 py-2 text-right">
                          <span className="inline-flex items-center gap-1.5 justify-end text-muted-foreground">
                            <WxIcon cond={conditionIconKey(d.weatherCondition)} size={3} />
                            <span className="tabular-nums text-[10px]">{d.cloudPct}%</span>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          <p className="text-[11px] text-muted-foreground">
            {t(lang, "methodNote")}: {t(lang, "methodFormula")} — {t(lang, "tariffNote")} ({fmtRp(rate)}/kWh)
          </p>
        </>
      )}
    </div>
  );
}
