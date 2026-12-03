"use client";
// Reports view — monthly by-source summary + daily table + CSV export
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, FileBarChart2, Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { pbGet, fmtKwh, fmtKwh2, fmtRp, type Lang, conditionIconKey } from "@/lib/pb";
import { WxIcon } from "./dashboard";

type ReportData = {
  month: string;
  months: string[];
  totals: {
    pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number;
    gridImportKwh: number; hematKwh: number; hematRp: number;
  };
  daily: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; hematRp: number; gridImportKwh: number; battChargeKwh: number; battDischargeKwh: number; weatherCondition: string; cloudPct: number }[];
  weatherMix: { condition: string; days: number }[];
};

export function ReportsView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, session, refreshTick } = useStore();
  const [data, setData] = useState<ReportData | null>(null);
  const [month, setMonth] = useState<string>("");

  useEffect(() => {
    if (!selectedDeviceId) return;
    const url = `/api/reports?deviceId=${selectedDeviceId}${month ? `&month=${month}` : ""}`;
    pbGet<ReportData>(url).then(setData).catch(() => setData(null));
  }, [selectedDeviceId, month, refreshTick]);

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
      <Card className="rounded-2xl">
        <CardContent className="p-10 text-center text-sm text-muted-foreground">
          {lang === "id" ? "Pilih perangkat terlebih dahulu di bilah atas." : "Select a device in the top bar first."}
        </CardContent>
      </Card>
    );
  }
  if (!data) {
    return <div className="space-y-3"><Skeleton className="h-40 rounded-2xl" /><Skeleton className="h-72 rounded-2xl" /></div>;
  }

  const T = data.totals;
  const rate = session?.rateRpPerKwh ?? 1444.7;
  const rows: { icon: React.ReactNode; label: string; kwh: number }[] = [
    { icon: <Sun className="h-3.5 w-3.5" />, label: t(lang, "pvEnergy"), kwh: T.pvKwh },
    { icon: <Home className="h-3.5 w-3.5" />, label: t(lang, "loadEnergy"), kwh: T.loadKwh },
    { icon: <BatteryCharging className="h-3.5 w-3.5" />, label: t(lang, "battCharge"), kwh: T.battChargeKwh },
    { icon: <BatteryMedium className="h-3.5 w-3.5" />, label: t(lang, "battDischarge"), kwh: T.battDischargeKwh },
    { icon: <ArrowLeftRight className="h-3.5 w-3.5" />, label: t(lang, "gridImport"), kwh: T.gridImportKwh },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={data.month} onValueChange={setMonth}>
          <SelectTrigger className="h-9 w-44 rounded-full text-sm">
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
        <Button variant="outline" size="sm" className="rounded-full text-xs" onClick={exportCsv} disabled={!data.daily.length}>
          <Download className="h-3.5 w-3.5 mr-1" />{t(lang, "exportCsv")}
        </Button>
      </div>

      {data.daily.length === 0 ? (
        <div className="grid place-items-center py-24 text-center">
          <FileBarChart2 className="h-10 w-10 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">{t(lang, "noReportData")}</p>
        </div>
      ) : (
        <>
          {/* totals */}
          <div className="grid gap-3 grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
            {rows.map((r) => (
              <Card key={r.label} className="rounded-2xl">
                <CardContent className="p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">{r.icon}{r.label}</div>
                  <div className="text-lg font-semibold tabular-nums mt-1">{fmtKwh(r.kwh)}<span className="text-xs text-muted-foreground font-normal"> kWh</span></div>
                </CardContent>
              </Card>
            ))}
            <Card className="rounded-2xl">
              <CardContent className="p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><TrendingUp className="h-3.5 w-3.5" />{t(lang, "hemat")}</div>
                <div className="text-lg font-semibold tabular-nums mt-1">{fmtKwh2(T.hematKwh)}<span className="text-xs text-muted-foreground font-normal"> kWh</span></div>
                <div className="text-[11px] text-muted-foreground">≈ {fmtRp(T.hematRp)}</div>
              </CardContent>
            </Card>
          </div>

          {/* weather mix */}
          <div className="flex flex-wrap gap-2">
            {data.weatherMix.map((w) => (
              <span key={w.condition} className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs">
                <WxIcon cond={conditionIconKey(w.condition)} size={3} />
                {t(lang, ("wx" + w.condition[0].toUpperCase() + w.condition.slice(1)) as DictKey)} · {w.days} {lang === "id" ? "hari" : "days"}
              </span>
            ))}
          </div>

          {/* daily table */}
          <Card className="rounded-2xl">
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
                      <tr key={d.day} className="border-b border-border/60 hover:bg-muted/40">
                        <td className="px-4 py-2 font-medium">{d.day.slice(8)}/{d.day.slice(5, 7)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtKwh(d.pvKwh)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtKwh(d.loadKwh)}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold">{fmtKwh(d.hematKwh)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmtRp(d.hematRp)}</td>
                        <td className="px-4 py-2">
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
