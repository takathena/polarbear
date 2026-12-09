"use client";
// Fitur v1.1 sisi client (FEATURE-PLAN): B4 Perbandingan, B2 Progres & Lencana,
// C2 Grup Perangkat, C1+C3+C4+B3 di halaman Integrasi (Telegram, share link,
// API key, webhook, preferensi notifikasi).
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Copy, Check, Plus, Trash2, Flame, Trophy, Target, Send, Link2, KeyRound,
  Webhook, Share2, BellRing, RefreshCw, Printer, Sparkles, Unplug, Layers,
  CalendarCheck2, Sunrise, Zap, Lock, ChevronRight, MoreHorizontal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import Plot from "@/components/polarbear/plotly";
import { Sparkline, Meter } from "@/components/polarbear/viz";
import { useStore } from "@/lib/store";
import {
  pbGet, pbPost, pbDelete, fmtKwh, fmtRp, fmtDate,
  type DeviceRow, type Lang,
} from "@/lib/pb";

const L = (lang: Lang, id: string, en: string) => (lang === "id" ? id : en);

function monthsBack(n = 13): string[] {
  const out: string[] = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    const m = new Date(d.getFullYear(), d.getMonth() - i, 1);
    out.push(`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

// ------------------------------------------------------------------
// B4 — Perbandingan bulanan
// ------------------------------------------------------------------
type CompareData = {
  device: { id: string; name: string };
  month: string; prevMonth: string; partial: boolean; alignedDays: number;
  current: { day: number; pvKwh: number; loadKwh: number; hematKwh: number; weather: string }[];
  prev: { day: number; pvKwh: number; loadKwh: number; hematKwh: number; weather: string }[];
  summary: { pvPct: number | null; loadPct: number | null; hematPct: number | null; pvNow: number; pvPrev: number; loadNow: number; loadPrev: number; hematNow: number; hematPrev: number };
  best: { day: string; hematKwh: number; weather: string }[];
  worst: { day: string; hematKwh: number; weather: string }[];
};

type AllMonthsData = {
  device: { id: string; name: string };
  months: { month: string; pvKwh: number; loadKwh: number; hematKwh: number }[];
  bestDays?: Record<"pvKwh" | "loadKwh" | "hematKwh", { day: string; pvKwh: number; loadKwh: number; hematKwh: number; weather: string }[]>;
};

export function CompareView({ lang }: { lang: Lang }) {
  const { selectedDeviceId } = useStore();
  const monthList = monthsBack(13);
  const [mode, setMode] = useState<"compare" | "all">("compare");
  const [month, setMonth] = useState(monthList[0]);
  const [vsMonth, setVsMonth] = useState(monthList[1]);
  const [data, setData] = useState<CompareData | null>(null);
  const [allData, setAllData] = useState<AllMonthsData | null>(null);
  const [metric, setMetric] = useState<"pvKwh" | "loadKwh" | "hematKwh">("hematKwh");

  useEffect(() => {
    if (!selectedDeviceId) return;
    let alive = true;
    if (mode === "all") {
      pbGet<AllMonthsData>(`/api/compare?deviceId=${selectedDeviceId}&range=all`)
        .then((d) => alive && setAllData(d))
        .catch(() => alive && setAllData(null));
    } else {
      pbGet<CompareData>(`/api/compare?deviceId=${selectedDeviceId}&month=${month}&vs=${vsMonth}`)
        .then((d) => alive && setData(d))
        .catch(() => alive && setData(null));
    }
    return () => { alive = false; };
  }, [selectedDeviceId, month, vsMonth, mode]);

  const monthLabel = (m: string) => {
    const [y, mo] = m.split("-").map(Number);
    return `${MONTH_SHORT[lang][mo - 1]} ${y}`;
  };
  const metricLabel = { pvKwh: "PV", loadKwh: L(lang, "Beban", "Load"), hematKwh: L(lang, "Hemat", "Savings") }[metric];
  const totalOf = (m: "pvKwh" | "loadKwh" | "hematKwh", cur: boolean) =>
    !data ? 0 : cur
      ? (m === "pvKwh" ? data.summary.pvNow : m === "loadKwh" ? data.summary.loadNow : data.summary.hematNow)
      : (m === "pvKwh" ? data.summary.pvPrev : m === "loadKwh" ? data.summary.loadPrev : data.summary.hematPrev);
  const traces = mode === "all"
    ? [{
        x: allData?.months.map((d) => monthLabel(d.month)) ?? [],
        y: allData?.months.map((d) => d[metric]) ?? [],
        name: metricLabel, type: "bar",
        marker: { line: { width: 0 } },
        hovertemplate: `${metricLabel}: %{y:.1f} kWh<extra></extra>`,
      }]
    : [
        {
          x: data?.current.map((d) => d.day) ?? [], y: data?.current.map((d) => d[metric]) ?? [],
          name: data ? `${monthLabel(data.month)} · ${fmtKwh(totalOf(metric, true))} kWh` : "", type: "bar",
          marker: { color: "#f59e0b", line: { width: 0 } },
          hovertemplate: data ? `${monthLabel(data.month)} %{x}: %{y:.1f} kWh<extra></extra>` : "",
        },
        {
          x: data?.prev.map((d) => d.day) ?? [], y: data?.prev.map((d) => d[metric]) ?? [],
          name: data ? `${monthLabel(data.prevMonth)} · ${fmtKwh(totalOf(metric, false))} kWh` : "", type: "bar",
          marker: { color: "#b6c2cf", line: { width: 0 } },
          hovertemplate: data ? `${monthLabel(data.prevMonth)} %{x}: %{y:.1f} kWh<extra></extra>` : "",
        },
      ];
  const chartLayout = {
    barmode: "group",
    xaxis: {
      title: { text: L(lang, "Tanggal", "Day") },
      gridcolor: "rgba(140,140,140,0.18)", zerolinecolor: "rgba(140,140,140,0.35)", linecolor: "rgba(140,140,140,0.35)",
      tickfont: { size: 10.5 }, automargin: true,
    },
    yaxis: {
      title: { text: `${metricLabel} (kWh)` },
      gridcolor: "rgba(140,140,140,0.18)", zerolinecolor: "rgba(140,140,140,0.35)", linecolor: "rgba(140,140,140,0.35)",
      tickfont: { size: 10.5 }, automargin: true,
    },
  };

  // Pill persen: status naik/turun vs bulan pembanding (data asli, bukan dekorasi).
  const pctChip = (v: number | null) => {
    if (v === null || v === undefined)
      return <span className="inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-muted-foreground">-</span>;
    const up = v >= 0;
    return (
      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-card/60 px-2.5 py-0.5 text-[12px] font-semibold ${up ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
        <span className="text-[9px] leading-none">{up ? "▲" : "▼"}</span>{Math.abs(v).toFixed(0)}%
      </span>
    );
  };

  const monthSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <div className="w-36" aria-label={label}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger size="sm" style={{ height: 28 }} className="w-full rounded-lg border-0 bg-muted/50 px-3 text-xs shadow-none hover:bg-muted/80"><SelectValue /></SelectTrigger>
        <SelectContent>{monthList.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );

  const loading = mode === "all" ? !allData : !data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-xl border border-border bg-card p-[3px]">
          {(["compare", "all"] as const).map((m) => (
            <button
              key={m} type="button" onClick={() => setMode(m)}
              className={`flex h-7 items-center rounded-lg px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${mode === m ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {m === "compare" ? L(lang, "Dua Bulan", "Two Months") : L(lang, "Semua Bulan", "All Months")}
            </button>
          ))}
        </div>
        {mode === "all" && (
          <div className="ml-auto flex flex-wrap items-center rounded-xl border border-border bg-card p-[3px]">
            {(["pvKwh", "loadKwh", "hematKwh"] as const).map((m) => (
              <button
                key={m} type="button" onClick={() => setMetric(m)}
                className={`flex h-7 items-center rounded-lg px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${m === metric ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {m === "pvKwh" ? "PV" : m === "loadKwh" ? L(lang, "Beban", "Load") : L(lang, "Hemat", "Savings")}
              </button>
            ))}
          </div>
        )}
        {mode === "compare" && (
          <div className="ml-auto flex items-stretch gap-2">
            <button
              type="button" title={L(lang, "Tukar bulan", "Swap months")} aria-label={L(lang, "Tukar bulan", "Swap months")}
              onClick={() => { setMonth(vsMonth); setVsMonth(month); }}
              className="grid w-10 shrink-0 place-items-center self-stretch rounded-xl border border-border text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <div className="flex items-center gap-1 rounded-xl border border-border bg-card p-[3px]">
              {monthSelect(month, setMonth, L(lang, "Bulan pertama", "First month"))}
              <span className="w-6 shrink-0 text-center text-xs font-semibold text-muted-foreground">vs</span>
              {monthSelect(vsMonth, setVsMonth, L(lang, "Bulan pembanding", "Comparison month"))}
            </div>
          </div>
        )}
      </div>
      {mode === "compare" && data?.partial && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {L(lang,
            `Perbandingan adil: salah satu bulan baru berjalan ${data.alignedDays} hari, jadi bulan pembanding juga dipotong ke ${data.alignedDays} hari pertama. Karena itu angka pada kartu ringkasan hanya menghitung ${data.alignedDays} hari di kedua bulan.`,
            `Fair comparison: one of the months has only run for ${data.alignedDays} days, so the other month is also trimmed to its first ${data.alignedDays} days. That is why the summary cards only count ${data.alignedDays} days in both months.`)}
        </p>
      )}

      {loading ? (
        <Skeleton className="h-72 rounded-2xl" />
      ) : mode === "all" && allData ? (
        <>
          <Card>
            <CardHeader className="pb-0"><CardTitle className="text-sm">{metricLabel} — {L(lang, "12 bulan terakhir", "Last 12 months")}</CardTitle></CardHeader>
            <CardContent><Plot data={traces} layout={chartLayout} height={320} /></CardContent>
          </Card>
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "10 bulan terbaik", "Top 10 months")} · {metricLabel}</CardTitle></CardHeader>
              <CardContent className="space-y-1.5">
                {[...allData.months].sort((a, b) => b[metric] - a[metric]).slice(0, 10).length === 0 && (
                  <p className="text-xs text-muted-foreground">{L(lang, "Belum ada data 12 bulan terakhir.", "No data for the last 12 months yet.")}</p>
                )}
                {[...allData.months].sort((a, b) => b[metric] - a[metric]).slice(0, 10).map((m, i) => (
                  <div key={m.month} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
                    <span className="flex items-center gap-2"><span className="w-5 shrink-0 text-xs font-semibold text-muted-foreground">{i + 1}.</span>{monthLabel(m.month)}</span>
                    <span className="font-medium">{fmtKwh(m[metric])} kWh</span>
                  </div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "10 hari terbaik dari 12 bulan", "Top 10 days of the last 12 months")} · {metricLabel}</CardTitle></CardHeader>
              <CardContent className="space-y-1.5">
                {(allData.bestDays?.[metric] ?? []).length === 0 && (
                  <p className="text-xs text-muted-foreground">{L(lang, "Belum ada data 12 bulan terakhir.", "No data for the last 12 months yet.")}</p>
                )}
                {(allData.bestDays?.[metric] ?? []).map((r, i) => (
                  <div key={r.day} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
                    <span className="flex items-center gap-2"><span className="w-5 shrink-0 text-xs font-semibold text-muted-foreground">{i + 1}.</span>{fmtDate(r.day)}</span>
                    <span className="flex items-center gap-2">
                      <Badge variant="outline" className="text-[10px]">{r.weather}</Badge>
                      <span className="font-medium">{fmtKwh(r[metric])} kWh</span>
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
          <p className="text-xs text-muted-foreground">
            {L(lang,
              "Satu batang = total satu bulan penuh. Bulan berjalan hanya terisi sampai hari ini, jadi batangnya masih bisa tumbuh. Arahkan kursor ke batang untuk nilai persisnya.",
              "One bar = one full month total. The current month only includes days up to today, so its bar can still grow. Hover a bar for its exact value.")}
          </p>
        </>
      ) : data ? (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            {(["pvKwh", "loadKwh", "hematKwh"] as const).map((m) => {
              const nowV = m === "pvKwh" ? data.summary.pvNow : m === "loadKwh" ? data.summary.loadNow : data.summary.hematNow;
              const prevV = m === "pvKwh" ? data.summary.pvPrev : m === "loadKwh" ? data.summary.loadPrev : data.summary.hematPrev;
              const pctV = m === "pvKwh" ? data.summary.pvPct : m === "loadKwh" ? data.summary.loadPct : data.summary.hematPct;
              const label = m === "pvKwh" ? "PV" : m === "loadKwh" ? L(lang, "Beban", "Load") : L(lang, "Hemat", "Savings");
              const tone = m === "pvKwh" ? "var(--ice-strong)" : m === "loadKwh" ? "var(--battery)" : "var(--energy)";
              const series = data.current.map((d) => d[m]);
              return (
                <button
                  key={m}
                  onClick={() => setMetric(m)}
                  style={{ borderRadius: 24 }}
                  className={`pb-card group relative overflow-hidden p-5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${m === metric ? "ring-1 ring-energy/50" : ""}`}
                >
                  <div className="pointer-events-none absolute right-5 top-5 opacity-90 transition-opacity group-hover:opacity-100" aria-hidden>
                    <Sparkline data={series} color={tone} width={96} height={44} />
                  </div>
                  <div className="relative z-10 flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tone }} />{label}
                  </div>
                  <div className="stat-num relative z-10 mt-3 flex items-baseline gap-2 whitespace-nowrap text-[42px] font-extrabold leading-none tracking-tight" style={{ color: tone }}>
                    {fmtKwh(nowV)}<span className="text-[14px] font-medium text-muted-foreground">kWh</span>
                  </div>
                  <div className="relative z-10 mt-2.5 flex items-center justify-between gap-3">
                    <div className="text-[13px] text-muted-foreground">{L(lang, "vs", "vs")} {fmtKwh(prevV)} kWh · {MONTH_SHORT[lang][Number(data.prevMonth.split("-")[1]) - 1]}</div>
                    {pctChip(pctV)}
                  </div>
                </button>
              );
            })}
          </div>

          <Card>
            <CardHeader className="pb-0"><CardTitle className="text-sm">{metricLabel} — {monthLabel(data.month)} vs {monthLabel(data.prevMonth)}</CardTitle></CardHeader>
            <CardContent><Plot data={traces} layout={chartLayout} height={320} /></CardContent>
          </Card>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {L(lang,
              "Cara membaca: dua batang berdampingan di tanggal yang sama adalah hari yang sama di dua bulan, misalnya tanggal 5 di kiri bulan pertama dan di kanan bulan pembanding. Warna oranye selalu bulan pertama, biru selalu bulan pembanding, angka di legenda adalah total sebulan penuhnya. Batang lebih tinggi = pemakaian hari itu lebih besar. Arahkan kursor ke batang untuk nilai persis hari itu.",
              "How to read: two side-by-side bars on the same date are the same day in two different months, e.g. day 5 on the left is the first month, on the right the comparison month. Orange is always the first month, blue always the comparison month, and the legend shows each month's full total. A taller bar means higher usage that day. Hover a bar for its exact value.")}
          </p>

          <div className="grid gap-4 md:grid-cols-2">
            {([["best", L(lang, "9 hari terbaik", "Best 9 days")], ["worst", L(lang, "9 hari terlemah", "Worst 9 days")]] as const).map(([key, label]) => (
              <Card key={key}>
                <CardHeader className="pb-2"><CardTitle className="text-sm">{label}</CardTitle></CardHeader>
                <CardContent className="space-y-1.5">
                  {(data[key] as { day: string; hematKwh: number; weather: string }[]).length === 0 && (
                    <p className="text-xs text-muted-foreground">{L(lang, "Belum ada data bulan ini.", "No data this month yet.")}</p>
                  )}
                  {(data[key] as { day: string; hematKwh: number; weather: string }[]).map((r) => (
                    <div key={r.day} className="flex items-center justify-between text-sm border-b border-border/60 pb-1.5 last:border-0">
                      <span>{fmtDate(r.day)}</span>
                      <span className="flex items-center gap-2">
                        <Badge variant="outline" className="text-[10px]">{r.weather}</Badge>
                        <span className="font-medium">{fmtKwh(r.hematKwh)} kWh</span>
                      </span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      ) : (
        <Skeleton className="h-72 rounded-2xl" />
      )}
    </div>
  );
}


// ------------------------------------------------------------------
// B2 — Progres & Lencana
// ------------------------------------------------------------------
type GoalsData = {
  device: { id: string; name: string };
  goalKwh: number; goalAuto: boolean; dailyTargetKwh: number;
  monthTotalKwh: number; todayHematKwh: number; streak: number;
  days: { day: string; hematKwh: number; pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; targetKwh: number; state: string }[];
  badges: { code: string; label: string; unlockedAt: string }[];
  badgeCatalog: { code: string; label: string }[];
};

type YearData = {
  year: number; goalKwh: number; dailyTargetKwh: number;
  months: { month: string; totalKwh: number; days: string }[];
};

const MONTH_SHORT: Record<Lang, string[]> = {
  id: ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};
const MONTH_LONG: Record<Lang, string[]> = {
  id: ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

// Metadata lencana untuk tampilan achievement ala game: ikon per kode + petunjuk cara mendapatkannya.
const BADGE_META: Record<string, { icon: LucideIcon; hint: { id: string; en: string } }> = {
  streak7: { icon: Flame, hint: { id: "Capai target harian 7 hari beruntun.", en: "Hit your daily savings goal 7 days in a row." } },
  streak30: { icon: CalendarCheck2, hint: { id: "Capai target harian 30 hari beruntun.", en: "Hit your daily savings goal 30 days in a row." } },
  kwh1000: { icon: Zap, hint: { id: "Total hemat sepanjang masa mencapai 1.000 kWh.", en: "Total savings reach 1,000 kWh all time." } },
  dawn_champion: { icon: Sunrise, hint: { id: "PV menyala sebelum jam 7 pagi secara rutin.", en: "PV regularly turns on before 7 AM." } },
  goal_month: { icon: Target, hint: { id: "Hemat bulan ini mencapai target bulanan.", en: "This month's savings reach the monthly goal." } },
};

function badgeProgress(code: string, data: GoalsData, lang: Lang): { pct: number; label: string } | null {
  if (code === "streak7") {
    return { pct: Math.min(100, (data.streak / 7) * 100), label: `${Math.min(data.streak, 7)}/7 ${L(lang, "hari streak", "streak days")}` };
  }
  if (code === "streak30") {
    return { pct: Math.min(100, (data.streak / 30) * 100), label: `${Math.min(data.streak, 30)}/30 ${L(lang, "hari streak", "streak days")}` };
  }
  if (code === "goal_month" && data.goalKwh > 0) {
    return { pct: Math.min(100, (data.monthTotalKwh / data.goalKwh) * 100), label: `${fmtKwh(data.monthTotalKwh)} / ${fmtKwh(data.goalKwh)} kWh` };
  }
  return null;
}

type BurstPiece = { id: number; tx: number; ty: number; rot: number; color: string; size: number; dur: number; delay: number };

export function ProgressView({ lang }: { lang: Lang }) {
  const { selectedDeviceId, bumpRefresh } = useStore();
  const [data, setData] = useState<GoalsData | null>(null);
  const [selDay, setSelDay] = useState<string | null>(null);
  const [selBadge, setSelBadge] = useState<string | null>(null);
  const [goalMenuOpen, setGoalMenuOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [selMonth, setSelMonth] = useState<string | null>(null);
  const [yearData, setYearData] = useState<YearData | null>(null);
  const [dispStreak, setDispStreak] = useState(0);
  const [bursts, setBursts] = useState<Array<{ k: number; x: number; y: number; pieces: BurstPiece[] }>>([]);

  const load = useCallback(() => {
    if (!selectedDeviceId) return;
    const qs = selMonth ? `&month=${selMonth}` : "";
    pbGet<GoalsData>(`/api/goals?deviceId=${selectedDeviceId}${qs}`).then(setData).catch(() => setData(null));
  }, [selectedDeviceId, selMonth]);

  const loadYear = useCallback(() => {
    if (!selectedDeviceId) return;
    pbGet<YearData>(`/api/goals/year?deviceId=${selectedDeviceId}`).then(setYearData).catch(() => setYearData(null));
  }, [selectedDeviceId]);

  useEffect(loadYear, [loadYear]);
  useEffect(load, [load]);

  const saveGoal = async () => {
    const v = parseFloat(goalDraft.replace(",", "."));
    if (!selectedDeviceId || !Number.isFinite(v) || v < 5 || v > 10000) {
      toast.error(L(lang, "Goal harus 5 sampai 10.000 kWh", "Goal must be between 5 and 10,000 kWh"));
      return;
    }
    try {
      await pbPost("/api/goals", { deviceId: selectedDeviceId, monthlyKwh: v });
      toast.success(L(lang, "Goal diperbarui", "Goal updated"));
      setGoalMenuOpen(false);
      load();
      loadYear();
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  };

  const resetGoal = async () => {
    if (!selectedDeviceId) return;
    try {
      await pbPost("/api/goals", { deviceId: selectedDeviceId, action: "reset" });
      toast.success(L(lang, "Goal kembali otomatis", "Goal reset to auto"));
      setGoalMenuOpen(false);
      load();
      loadYear();
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  };

  // Animasi angka streak count-up (gaya Duolingo): naik dari 0 dengan ease-out kubik.
  const runCountUp = useCallback((target: number) => {
    const t0 = performance.now();
    const dur = 900;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setDispStreak(Math.round(target * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (!data) return;
    setBursts([makeBurst(1, -1, -1)]);
    return runCountUp(data.streak);
  }, [data?.streak, runCountUp]);

  // Pola ledakan acak penuh setiap klik: arah, jarak, ukuran, rotasi, warna, dan jeda
  // semuanya diundi ulang setiap klik.
  const BURST_COLORS = ["#ffffff", "#e8f6fd", "#bfe6f8", "#8fd0ec", "#5eb1dd"];
  const pickColor = () => BURST_COLORS[Math.floor(Math.random() * BURST_COLORS.length)];
  const makeBurst = (k: number, x: number, y: number) => ({
    k, x, y,
    pieces: Array.from({ length: 24 }, (_, i) => {
      const ang = Math.random() * Math.PI * 2;
      const dist = 40 + Math.random() * 90;
      return {
        id: i,
        tx: Math.cos(ang) * dist,
        ty: Math.sin(ang) * dist - 16,
        rot: Math.random() * 360 - 180,
        color: pickColor(),
        size: 5 + Math.random() * 6,
        dur: 0.75 + Math.random() * 0.55,
        delay: Math.random() * 0.08,
      };
    }),
  });

  const replayStreak = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!data) return;
    const r = e.currentTarget.getBoundingClientRect();
    setBursts((bs) => [...bs.slice(-5), makeBurst((bs[bs.length - 1]?.k ?? 0) + 1, e.clientX - r.left, e.clientY - r.top)]);
    runCountUp(data.streak);
  };

  // Kalender streak: bangun grid satu bulan penuh (hari tanpa baris data = belum ada data).
  const calByDay = new Map((data?.days ?? []).map((d) => [d.day, d]));
  const calNow = new Date();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const calToday = `${calNow.getFullYear()}-${pad2(calNow.getMonth() + 1)}-${pad2(calNow.getDate())}`;
  const [calY, calM] = (data?.days[0]?.day ?? calToday).split("-").map(Number);
  const calDaysInMonth = new Date(calY, calM, 0).getDate();
  const calOffset = (new Date(calY, calM - 1, 1).getDay() + 6) % 7; // Senin sebagai awal pekan
  const calCells: (string | null)[] = [
    ...Array.from({ length: calOffset }, () => null),
    ...Array.from({ length: calDaysInMonth }, (_, i) => `${calY}-${pad2(calM)}-${pad2(i + 1)}`),
  ];
  const calWeeks: (string | null)[][] = [];
  for (let i = 0; i < calCells.length; i += 7) calWeeks.push(calCells.slice(i, i + 7));
  const effectiveSelDay = selDay ?? calToday;
  const WEEKDAYS = lang === "id"
    ? ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"]
    : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const monthPct = data && data.goalKwh > 0 ? Math.round((data.monthTotalKwh / data.goalKwh) * 100) : 0;
  const gaugePct = Math.min(100, monthPct);
  const bubPct = hoverPct ?? gaugePct;
  const bubAng = Math.PI * (1 - bubPct / 100);
  const bubX = 100 + 84 * Math.cos(bubAng);
  const bubY = 105 - 84 * Math.sin(bubAng);
  const streakCheer = !data || data.streak === 0
    ? L(lang, "Mulai streak pertamamu hari ini!", "Start your first streak today!")
    : data.streak >= 30
      ? L(lang, "Sebulan penuh menyala, legendaris!", "A full month on fire, legendary!")
      : data.streak >= 7
        ? L(lang, "Seminggu menyala, luar biasa!", "A week on fire, amazing!")
        : L(lang, "Kamu hebat, terus apinya menyala!", "You're doing really great, on fire!");
  const weekStrip = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(calNow);
    d.setDate(calNow.getDate() - (6 - i));
    const ds = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const info = calByDay.get(ds);
    return {
      date: ds,
      label: WEEKDAYS[(d.getDay() + 6) % 7],
      met: info?.state === "green" || info?.state === "yellow",
      isToday: ds === calToday,
    };
  });
  const last7 = (data?.days ?? []).slice(-7);
  const maxBar = Math.max(data?.dailyTargetKwh ?? 0, ...last7.map((d) => d.hematKwh), 0.01);

  return (
    <div className="space-y-4">
      {!data ? <Skeleton className="h-64 rounded-2xl" /> : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
          <div className="flex flex-col gap-4 md:col-span-2">
          <div className="grid gap-4 md:grid-cols-2">
            <Card
              className="animate-streak-pop group relative cursor-pointer overflow-hidden border-0 pb-0 text-white shadow-lg"
              style={{ backgroundImage: "linear-gradient(160deg,#0284c7 0%,#0369a1 55%,#0c4a6e 100%)" }}
              onClick={replayStreak}
            >
              {bursts.flatMap((burst) => burst.pieces.map((p) => (
                <span
                  key={`b${burst.k}-${p.id}`}
                  aria-hidden
                  className="animate-confetti-fly pointer-events-none absolute rounded-[2px]"
                  style={{ left: burst.x >= 0 ? burst.x : "50%", top: burst.y >= 0 ? burst.y : "38%", width: p.size, height: p.size, backgroundColor: p.color, animationDuration: `${p.dur}s`, animationDelay: `${p.delay}s`, "--tx": `${p.tx}px`, "--ty": `${p.ty}px`, "--rot": `${p.rot}deg` } as React.CSSProperties}
                />
              )))}

              <CardContent className="relative flex h-full flex-col items-center px-5 pb-5 pt-5 text-center">
                <div className="flex flex-1 flex-col items-center justify-center gap-1.5">
                  <span className="relative grid h-16 w-16 place-items-center">
                    <Flame className="animate-flame-wobble h-10 w-10 fill-[#e0f2fe] text-[#e0f2fe] drop-shadow-[0_0_16px_rgba(255,255,255,0.9)]" />
                  </span>
                  <div className="stat-num mt-1 text-[22px] font-extrabold leading-none">
                    {dispStreak} {L(lang, "Hari Streak", "Days Streak")}
                  </div>
                  <div className="text-sm text-white/85">{streakCheer}</div>
                </div>
                <div className="mt-3 grid w-full grid-cols-7 gap-1 rounded-2xl bg-black/20 p-3">
                  {weekStrip.map((d) => (
                    <div key={d.date} className={`flex flex-col items-center gap-1.5 rounded-xl px-1 py-1.5 ${d.isToday ? "bg-white/25" : "bg-white/10"}`}>
                      {d.isToday ? (
                        <span className="grid h-8 w-8 place-items-center rounded-full">
                          <Flame className="h-5 w-5 fill-white text-white" />
                        </span>
                      ) : d.met ? (
                        <span className="grid h-8 w-8 place-items-center rounded-full bg-white text-[#2778ad] shadow">
                          <Check className="h-4 w-4" />
                        </span>
                      ) : (
                        <span className="grid h-8 w-8 place-items-center rounded-full border-2 border-white/35" />
                      )}
                      <span className={`text-[10px] ${d.isToday ? "font-bold text-white" : "text-white/70"}`}>{d.label}</span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
            <Card className="gap-0">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Target className="h-4 w-4 text-energy" />
                  {L(lang, "Hemat Bulan Ini", "Monthly savings")}
                  <div className="relative ml-auto">
                    <button
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={goalMenuOpen}
                      aria-label={L(lang, "Atur goal", "Set goal")}
                      onClick={() => { setGoalDraft(String(data.goalKwh)); setGoalMenuOpen((o) => !o); }}
                      className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    {goalMenuOpen && (
                      <>
                        <button type="button" aria-label={L(lang, "Tutup", "Close")} className="fixed inset-0 z-30 cursor-default" onClick={() => setGoalMenuOpen(false)} />
                        <div className="absolute right-0 top-full z-40 mt-1 w-60 rounded-xl border border-border bg-card p-3 shadow-lg" role="menu">
                          <label className="text-[11px] font-semibold text-muted-foreground">{L(lang, "Goal bulanan (kWh)", "Monthly goal (kWh)")}</label>
                          <input
                            type="number" inputMode="decimal" min={5} max={10000} step="any" value={goalDraft}
                            onChange={(e) => setGoalDraft(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") void saveGoal(); if (e.key === "Escape") setGoalMenuOpen(false); }}
                            className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                          />
                          {data.goalAuto && <div className="mt-1 text-[10px] text-muted-foreground">{L(lang, "Saat ini otomatis dari rata-rata hemat", "Currently auto from savings average")}</div>}
                          <div className="mt-2 flex items-center gap-3">
                            <Button size="sm" className="h-7 rounded-full px-3 text-[11px]" onClick={() => void saveGoal()}>{L(lang, "Simpan", "Save")}</Button>
                            {!data.goalAuto && (
                              <button type="button" onClick={() => void resetGoal()} className="text-[11px] font-medium text-muted-foreground transition hover:text-foreground">
                                {L(lang, "Kembali otomatis", "Reset to auto")}
                              </button>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col justify-between px-4 pb-5 pt-1">
                <div
                  className="group relative mx-auto w-full max-w-[320px]"
                  onMouseMove={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    const cx = r.width / 2;
                    const cy = (105 / 112) * r.height;
                    const dx = e.clientX - r.left - cx;
                    const dy = cy - (e.clientY - r.top);
                    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
                    setHoverPct(Math.min(100, Math.max(0, ((180 - deg) / 180) * 100)));
                  }}
                  onMouseLeave={() => setHoverPct(null)}
                >
                  <svg viewBox="0 0 200 112" className="w-full">
                    <defs>
                      <linearGradient id="gaugeGrad" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="#2778ad" />
                        <stop offset="100%" stopColor="#8fd0ec" />
                      </linearGradient>
                    </defs>
                    <path d="M16 105 A84 84 0 0 1 184 105" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="16" strokeLinecap="round" />
                    <path d="M16 105 A84 84 0 0 1 184 105" fill="none" stroke="url(#gaugeGrad)" strokeWidth="16" strokeLinecap="round" pathLength={100} strokeDasharray={`${gaugePct} 100`} />
                  </svg>
                  <div className="absolute flex -translate-x-1/2 -translate-y-[135%] flex-col items-center opacity-0 transition-opacity duration-200 group-hover:opacity-100" style={{ left: `${(bubX / 200) * 100}%`, top: `${(bubY / 112) * 100}%` }}>
                    <span className="rounded-md bg-neutral-800 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">{Math.round(bubPct)}%</span>
                    <span className="-mt-0.5 h-1.5 w-1.5 rotate-45 bg-neutral-800" />
                  </div>
                  <div className="absolute inset-x-0 bottom-6 text-center">
                    <div className="text-[11px] text-muted-foreground">{L(lang, "Total hemat", "Total saved")}</div>
                    <div className="stat-num text-4xl font-bold leading-tight">
                      {fmtKwh(data.monthTotalKwh)}<span className="text-base font-medium text-muted-foreground"> kWh</span>
                    </div>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  {[
                    { v: fmtKwh(data.dailyTargetKwh), l: L(lang, "Target harian", "Daily target"), c: "border-foreground" },
                    { v: fmtKwh(Math.max(0, data.goalKwh - data.monthTotalKwh)), l: L(lang, "Sisa target", "Remaining"), c: "border-foreground" },
                    { v: fmtKwh(data.goalKwh), l: L(lang, "Target", "Goal"), c: "border-foreground" },
                  ].map((s) => (
                    <div key={s.l} className={`border-t-2 ${s.c} pt-2`}>
                      <div className="stat-num text-sm font-bold">{s.v}<span className="text-[10px] font-medium text-muted-foreground"> kWh</span></div>
                      <div className="text-[10px] text-muted-foreground">{s.l}</div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
          <Card id="streak-cal" className="flex-1">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Flame className="h-4 w-4 text-solar" />
                {L(lang, "Kalender streak", "Streak calendar")}
                {selMonth && selMonth !== calToday.slice(0, 7) && (
                  <button
                    type="button"
                    onClick={() => setSelMonth(null)}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--ice-strong)]/15 px-2 py-0.5 text-[11px] font-semibold text-solar transition hover:bg-[var(--ice-strong)]/25"
                  >
                    {MONTH_LONG[lang][Number(selMonth.slice(5, 7)) - 1]} {selMonth.slice(0, 4)} ×
                  </button>
                )}
                <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-solar/15 px-2 py-0.5 text-[11px] font-semibold text-solar">
                  <Flame className="h-3 w-3" />{data.streak} {L(lang, "hari", "days")}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex h-full flex-col">
              <div className="mx-auto w-full max-w-[34rem]">
              <div className="mb-2 grid grid-cols-7 gap-1.5 text-center text-[11px] font-medium text-muted-foreground">
                {WEEKDAYS.map((w) => <div key={w}>{w}</div>)}
              </div>
              <div className="space-y-3">
                {calWeeks.map((week, wi) => (
                  <div key={wi} className="grid grid-cols-7 gap-1.5">
                    {week.map((dateStr, ci) => {
                      if (!dateStr) return <div key={`b-${wi}-${ci}`} />;
                      const info = calByDay.get(dateStr);
                      const green = info?.state === "green";
                      const yellow = info?.state === "yellow";
                      const isToday = dateStr === calToday;
                      const isFuture = dateStr > calToday;
                      const isSel = dateStr === effectiveSelDay;
                      // Bar ular: hari berturut-turut berstatus sama menyatu jadi satu garis
                      // menyambung antar-sel (ekor/kepala run membulat, tengah kotak).
                      const flatIdx = wi * 7 + ci;
                      const stateAt = (i: number) => { const d = calCells[i]; return d ? calByDay.get(d)?.state : undefined; };
                      const isTrack = (s?: string) => s === "green" || s === "yellow";
                      const prevTrack = (green || yellow) && isTrack(stateAt(flatIdx - 1));
                      const nextTrack = (green || yellow) && isTrack(stateAt(flatIdx + 1));
                      const roundCls = isToday ? "rounded-full" : "rounded-xl";
                      const cls = [
                        "group relative flex aspect-[4/3] w-full items-center justify-center text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]",
                        green
                          ? "text-[var(--ice-strong)]"
                          : yellow
                            ? "text-[var(--ice-strong)]"
                            : isFuture
                              ? "text-muted-foreground/35"
                              : info
                                ? "text-muted-foreground/70"
                                : "text-muted-foreground/50",
                        roundCls,
                        isToday ? "relative z-10" : "",
                        isSel && !isToday ? "ring-2 ring-[var(--ice-strong)]/70 ring-offset-1 ring-offset-card" : "",
                      ].join(" ");
                      return (
                        <button
                          key={dateStr}
                          type="button"
                          className={cls}
                          aria-label={`${fmtDate(dateStr)}: ${fmtKwh(info?.hematKwh ?? 0)} kWh`}
                          aria-pressed={isSel}
                          onClick={() => setSelDay(dateStr)}
                        >
                          {(green || yellow) && (
                            <span
                              aria-hidden
                              className={`absolute top-1/2 h-[70%] -translate-y-1/2 ${prevTrack ? "-left-[3px]" : "left-0"} ${nextTrack ? "-right-[3px]" : "right-0"} ${green ? "bg-[var(--ice-deep)]/45" : "bg-[var(--ice-deep)]/20"} ${prevTrack ? "" : "rounded-l-full"} ${nextTrack ? "" : "rounded-r-full"}`}
                            />
                          )}

                          {isToday ? (
                            <Flame className="relative h-5 w-5 text-[var(--ice-strong)] transition-transform group-hover:scale-125" />
                          ) : (
                            <span className="relative inline-block transition-transform group-hover:scale-125">{Number(dateStr.slice(8))}</span>
                          )}
                          {info && (
                            <span className={`pointer-events-none absolute bottom-full z-30 mb-2 flex w-44 flex-col gap-1 rounded-xl border border-border bg-card p-2.5 text-left opacity-0 shadow-lg transition-opacity group-hover:opacity-100 ${ci === 0 ? "left-0" : ci === 6 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
                              <span className="text-[11px] font-semibold text-foreground">{fmtDate(dateStr)}</span>
                              {([
                                { label: "PV", val: info.pvKwh, dot: "bg-foreground" },
                                { label: L(lang, "Beban", "Load"), val: info.loadKwh, dot: "bg-foreground" },
                                { label: L(lang, "Grid", "Grid"), val: info.gridImportKwh, dot: "bg-foreground" },
                              ]).map((r) => (
                                <span key={r.label} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                  <span className={`h-2 w-2 shrink-0 rounded-full ${r.dot}`} />
                                  <span className="flex-1">{r.label}</span>
                                  <span className="font-medium text-foreground">{fmtKwh(r.val)} kWh</span>
                                </span>
                              ))}
                              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <span className="h-2 w-2 shrink-0 rounded-full bg-foreground" />
                                <span className="flex-1">{L(lang, "Baterai", "Battery")}</span>
                                <span className="font-medium text-foreground">{fmtKwh(info.battDischargeKwh)} / {fmtKwh(info.battChargeKwh)} kWh</span>
                              </span>
                              <span className="mt-0.5 border-t border-border/60 pt-1 text-[10px] text-muted-foreground">
                                {L(lang, "Hemat", "Saved")} {fmtKwh(info.hematKwh)} kWh · {Math.round((info.hematKwh / Math.max(info.targetKwh, 0.01)) * 100)}%
                              </span>
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
              {data.days.length === 0 && (
                <p className="mt-2 text-xs text-muted-foreground">{L(lang, "Belum ada data bulan ini.", "No data this month yet.")}</p>
              )}
              </div>
            </CardContent>
          </Card>

          </div>
          <div className="flex flex-col gap-4">
            <Card className="flex-1">
              <CardContent className="flex flex-1 flex-col justify-center p-4">
                {!yearData ? <Skeleton className="h-40 rounded-xl" /> : (
                  <div className="grid flex-1 grid-cols-3 grid-rows-4 gap-x-1.5 gap-y-3">
                    {yearData.months.map((mo, mi) => {
                      const met = (mo.days.match(/g/g) || []).length;
                      const close = (mo.days.match(/y/g) || []).length;
                      const pct = yearData.goalKwh > 0 ? Math.round((mo.totalKwh / yearData.goalKwh) * 100) : 0;
                      const isSel = selMonth === mo.month;
                      const col = mi % 3;
                      return (
                        <div key={mo.month} className="group relative flex">
                          <button
                            type="button"
                            onClick={() => setSelMonth(isSel ? null : mo.month)}
                            aria-pressed={isSel}
                            aria-label={`${MONTH_LONG[lang][mi]} ${yearData.year}`}
                            className={`flex w-full flex-col justify-center rounded-lg p-2.5 transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${isSel ? "bg-[var(--ice-strong)]/10 ring-2 ring-[var(--ice-strong)]" : ""}`}
                          >
                            <div className="mb-1 text-center text-[10px] font-semibold text-muted-foreground">{MONTH_SHORT[lang][mi]}</div>
                            <div className="grid grid-cols-7 gap-[3px]">
                              {mo.days.split("").map((c, di) => (
                                <span key={di} className={`h-[6px] w-full rounded-[2px] ${c === "g" ? "bg-[var(--ice-strong)]" : c === "y" ? "bg-[var(--ice)]" : c === "m" ? "bg-muted-foreground/35" : "bg-white/[0.04]"}`} />
                              ))}
                            </div>
                          </button>
                          <div className={`pointer-events-none absolute bottom-full z-30 mb-1 hidden w-40 rounded-xl border border-border bg-card p-2.5 opacity-0 shadow-lg transition-opacity group-hover:block group-hover:opacity-100 ${col === 0 ? "left-0" : col === 2 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
                            <div className="text-[11px] font-semibold">{MONTH_LONG[lang][mi]} {yearData.year}</div>
                            <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                              <div className="flex justify-between"><span>{L(lang, "Total hemat", "Total saved")}</span><span className="font-medium text-foreground">{fmtKwh(mo.totalKwh)} kWh</span></div>
                              <div className="flex justify-between"><span>{L(lang, "Pencapaian", "Progress")}</span><span className="font-medium text-foreground">{pct}%</span></div>
                              <div className="flex justify-between"><span>{L(lang, "Hari tercapai", "Days met")}</span><span className="font-medium text-foreground">{met}{close > 0 ? ` (+${close})` : ""}</span></div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Trophy className="h-4 w-4 text-foreground" />
                {L(lang, "Lencana", "Badges")}
                <span className="ml-auto rounded-full bg-foreground/15 px-2 py-0.5 text-[11px] font-semibold text-foreground dark:text-foreground">
                  {data.badges.length}/{data.badgeCatalog.length}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-3 gap-3 px-1 py-1">
                {data.badgeCatalog.map((b, bi) => {
                  const earned = data.badges.find((x) => x.code === b.code);
                  const meta = BADGE_META[b.code];
                  const Icon = meta?.icon ?? Sparkles;
                  const [title, desc] = b.label.split(" — ");
                  const open = selBadge === b.code;
                  const prog = badgeProgress(b.code, data, lang);
                  const col = bi % 3;
                  return (
                    <div key={b.code} className="group relative flex justify-center">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`${title} — ${desc}`}
                        onClick={() => setSelBadge(open ? null : b.code)}
                        className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                      >
                        <span className={`relative flex h-16 w-16 items-center justify-center rounded-full shadow-sm transition-transform group-hover:scale-105 ${earned ? "bg-foreground text-background" : "bg-muted text-muted-foreground/50"}`}>
                          <Icon className="h-8 w-8" />
                          <span className={`absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-card ${earned ? "bg-foreground text-background" : "bg-muted-foreground/50 text-white"}`}>
                            {earned ? <Check className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                          </span>
                        </span>
                      </button>
                      <div className={`pointer-events-none absolute bottom-full z-30 mb-2 w-52 rounded-xl border border-border bg-card p-3 text-left shadow-lg transition-opacity ${open ? "block opacity-100" : "hidden opacity-0 group-hover:block group-hover:opacity-100 group-focus-within:block group-focus-within:opacity-100"} ${col === 0 ? "left-0" : col === 2 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
                        <div className="text-xs font-semibold">{title}</div>
                        <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{desc}</div>
                        {earned ? (
                          <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-foreground/15 px-2 py-0.5 text-[10px] font-semibold text-foreground dark:text-foreground">
                            <Check className="h-3 w-3" />{L(lang, "diraih", "earned")} {fmtDate(earned.unlockedAt)}
                          </div>
                        ) : meta?.hint ? (
                          <div className="mt-2 text-[11px] text-muted-foreground">{L(lang, meta.hint.id, meta.hint.en)}</div>
                        ) : null}
                        {prog && (
                          <div className="mt-2">
                            <Meter pct={prog.pct} color="var(--ice-strong)" height={5} />
                            <div className="mt-1 text-[10px] text-muted-foreground">{prog.label}</div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
          </div>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// C2 — Grup perangkat
// ------------------------------------------------------------------
type GroupRow = { id: string; name: string; members: number };
type GroupDash = {
  group: { id: string; name: string };
  totals: { pvTodayKwh: number; loadTodayKwh: number; hematTodayKwh: number; hematMonthKwh: number; socAvg: number | null; online: number; offline: number };
  devices: { deviceId: string; name: string; status: string; today: { pvKwh: number; loadKwh: number; hematKwh: number }; monthHematKwh: number; soc: number }[];
  series7: { day: string; pvKwh: number; hematKwh: number }[];
};

export function GroupsView({ lang }: { lang: Lang }) {
  const { devices, session, bumpRefresh } = useStore();
  const visible = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [name, setName] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [dash, setDash] = useState<GroupDash | null>(null);
  const [addDev, setAddDev] = useState("none");

  const load = useCallback(() => {
    pbGet<{ groups: GroupRow[] }>("/api/groups").then((d) => {
      setGroups(d.groups);
      setActive((a) => (a && d.groups.some((g) => g.id === a) ? a : d.groups[0]?.id ?? null));
    }).catch(() => setGroups([]));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (!active) { setDash(null); return; }
    pbGet<GroupDash>(`/api/groups/dashboard?groupId=${active}`).then(setDash).catch(() => setDash(null));
  }, [active, groups.length]);

  const act = async (body: Record<string, unknown>, ok: string) => {
    try { await pbPost("/api/groups", body); toast.success(ok); load(); bumpRefresh(); }
    catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Layers className="h-4 w-4" /> {L(lang, "Grup Saya", "My Groups")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Input className="rounded-xl h-9 w-56" placeholder={L(lang, "Nama grup baru", "New group name")} value={name} onChange={(e) => setName(e.target.value)} />
            <Button size="sm" className="rounded-xl h-9" disabled={!name.trim()}
              onClick={async () => { await act({ action: "create", name }, L(lang, "Grup dibuat", "Group created")); setName(""); }}>
              <Plus className="h-3.5 w-3.5" /> {L(lang, "Buat", "Create")}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <button key={g.id} onClick={() => setActive(g.id)}
                className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${active === g.id ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                {g.name} · {g.members}
              </button>
            ))}
            {groups.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Belum ada grup — buat satu untuk menggabungkan banyak inverter.", "No groups yet — create one to combine inverters.")}</p>}
          </div>
        </CardContent>
      </Card>

      {dash && (
        <>
          <div className="grid gap-3 md:grid-cols-4">
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">PV {L(lang, "hari ini", "today")}</div><div className="text-xl font-semibold">{fmtKwh(dash.totals.pvTodayKwh)} kWh</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">{L(lang, "Hemat bulan ini", "Savings this month")}</div><div className="text-xl font-semibold">{fmtKwh(dash.totals.hematMonthKwh)} kWh</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">SoC {L(lang, "rata-rata", "average")}</div><div className="text-xl font-semibold">{dash.totals.socAvg === null ? "-" : `${dash.totals.socAvg.toFixed(0)}%`}</div></CardContent></Card>
            <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">{L(lang, "Status", "Status")}</div><div className="text-xl font-semibold">{dash.totals.online} online · {dash.totals.offline} off</div></CardContent></Card>
          </div>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "Anggota & rincian", "Members & breakdown")}</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {dash.devices.map((d) => (
                <div key={d.deviceId} className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2 last:border-0">
                  <span className="flex items-center gap-2 text-sm">
                    <span className={`h-1.5 w-1.5 rounded-full ${d.status === "online" ? "bg-emerald-400" : "bg-muted-foreground/40"}`} />
                    {d.name}
                    <span className="text-[11px] text-muted-foreground">SoC {d.soc.toFixed(0)}%</span>
                  </span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    PV {fmtKwh(d.today.pvKwh)} · {L(lang, "hemat bulan", "month savings")} {fmtKwh(d.monthHematKwh)} kWh
                    <Button size="sm" variant="ghost" className="h-7 rounded-full px-2" onClick={() => act({ action: "remove-device", groupId: dash.group.id, deviceId: d.deviceId }, L(lang, "Dikeluarkan dari grup", "Removed"))}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </span>
                </div>
              ))}
              <div className="flex items-center gap-2 pt-1">
                <div className="w-56">
                  <Select value={addDev} onValueChange={setAddDev}>
                    <SelectTrigger className="h-8 rounded-xl text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{L(lang, "Pilih perangkat…", "Pick a device…")}</SelectItem>
                      {visible.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <Button size="sm" variant="outline" className="h-8 rounded-xl" disabled={addDev === "none"}
                  onClick={async () => { await act({ action: "add-device", groupId: dash.group.id, deviceId: addDev }, L(lang, "Ditambahkan", "Added")); setAddDev("none"); }}>
                  <Plus className="h-3.5 w-3.5" /> {L(lang, "Masukkan ke grup", "Add to group")}
                </Button>
                <Button size="sm" variant="ghost" className="h-8 rounded-xl text-foreground hover:text-foreground ml-auto"
                  onClick={() => act({ action: "delete", groupId: dash.group.id }, L(lang, "Grup dihapus", "Group deleted"))}>
                  <Trash2 className="h-3.5 w-3.5" /> {L(lang, "Hapus grup", "Delete group")}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-0"><CardTitle className="text-sm">{L(lang, "7 hari terakhir (jumlah grup)", "Last 7 days (group total)")}</CardTitle></CardHeader>
            <CardContent>
              <Plot data={[
                { x: dash.series7.map((s) => s.day), y: dash.series7.map((s) => s.pvKwh), name: "PV kWh", type: "bar", marker: { opacity: 0.85 } },
                { x: dash.series7.map((s) => s.day), y: dash.series7.map((s) => s.hematKwh), name: L(lang, "Hemat kWh", "Savings kWh"), type: "scatter", mode: "lines+markers", line: { width: 2.5 } },
              ]} height={260} />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// C1 + C3 + C4 + B3 — Integrasi (Telegram, share, API key, webhook, prefs)
// ------------------------------------------------------------------
type Prefs = { morningOn: boolean; pvAnomalyOn: boolean; nightLoadOn: boolean; batteryOn: boolean; goodNewsOn: boolean; linkedTelegram: boolean };
type TgStatus = { linked: boolean; chatId: string | null; linkedAt: string | null; pendingCode: string | null; pendingExpiresAt: string | null; botConfigured: boolean };
type ApiKeyRow = { id: string; name: string; prefix: string; deviceIds: string; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string };
type WebhookRow = { id: string; url: string; events: string; active: boolean; createdAt: string };
type ShareRow = { id: string; token: string; deviceId: string; label: string | null; expiresAt: string | null; revokedAt: string | null; createdAt: string };

const RULE_LABELS: { key: keyof Prefs; id: string; en: string }[] = [
  { key: "morningOn", id: "Selamat pagi (prediksi harian, 07:30)", en: "Good morning (daily forecast, 07:30)" },
  { key: "pvAnomalyOn", id: "PV turun tidak wajar vs cuaca serupa", en: "PV unusually low vs similar weather" },
  { key: "nightLoadOn", id: "Beban malam tidak biasa", en: "Unusual night-time load" },
  { key: "batteryOn", id: "Baterai sering terkeringkatan", en: "Battery hitting low threshold often" },
  { key: "goodNewsOn", id: "Kabar bagus (target tercapai)", en: "Good news (goal reached)" },
];

export function IntegrationsView({ lang }: { lang: Lang }) {
  const { devices, session, bumpRefresh } = useStore();
  const visible = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [tg, setTg] = useState<TgStatus | null>(null);
  const [sim, setSim] = useState("");
  const [simReply, setSimReply] = useState<string | null>(null);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [hooks, setHooks] = useState<WebhookRow[]>([]);
  const [hookUrl, setHookUrl] = useState("");
  const [hookSecret, setHookSecret] = useState<string | null>(null);
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [shareDev, setShareDev] = useState("none");
  const [shareDays, setShareDays] = useState("7");
  const [lastShare, setLastShare] = useState<string | null>(null);

  const loadAll = useCallback(() => {
    pbGet<Prefs>("/api/notification-prefs").then(setPrefs).catch(() => {});
    pbGet<TgStatus>("/api/telegram/link").then(setTg).catch(() => {});
    pbGet<{ keys: ApiKeyRow[] }>("/api/api-keys").then((d) => setKeys(d.keys)).catch(() => {});
    pbGet<{ webhooks: WebhookRow[] }>("/api/webhooks").then((d) => setHooks(d.webhooks)).catch(() => {});
    pbGet<{ links: ShareRow[] }>("/api/share-links").then((d) => setShares(d.links)).catch(() => {});
  }, []);
  useEffect(loadAll, [loadAll]);

  const togglePref = async (key: keyof Prefs) => {
    if (!prefs) return;
    const next = { ...prefs, [key]: !prefs[key] } as Prefs;
    setPrefs(next);
    await pbPost("/api/notification-prefs", { [key]: next[key] }).catch(() => toast.error(L(lang, "Gagal menyimpan", "Save failed")));
  };

  const genKey = async () => {
    try {
      const r = await pbPost<{ key: string }>("/api/api-keys", { name: keyName || "API key", expiresInDays: 365 });
      setNewKey(r.key); setKeyName(""); loadAll(); bumpRefresh();
    } catch { toast.error(L(lang, "Gagal membuat kunci", "Failed to create key")); }
  };

  const createHook = async () => {
    try {
      const r = await pbPost<{ secret: string }>("/api/webhooks", { url: hookUrl });
      setHookSecret(r.secret); setHookUrl(""); loadAll();
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); }
  };

  const createShare = async () => {
    if (shareDev === "none") return;
    try {
      const r = await pbPost<{ url: string }>("/api/share-links", { deviceId: shareDev, expiresInDays: Number(shareDays) || 0, label: "tautan bagikan" });
      setLastShare(`${window.location.origin}${r.url}`);
      loadAll();
    } catch { toast.error(L(lang, "Gagal membuat tautan", "Failed to create link")); }
  };

  return (
    <div className="space-y-4">
      <Tabs defaultValue="telegram" className="space-y-4">
        <TabsList className="rounded-full bg-muted/50 h-9 flex-wrap">
          <TabsTrigger value="telegram" className="rounded-full text-xs">Telegram</TabsTrigger>
          <TabsTrigger value="notif" className="rounded-full text-xs"><BellRing className="h-3 w-3 mr-1" />{L(lang, "Notifikasi Pintar", "Smart Alerts")}</TabsTrigger>
          <TabsTrigger value="share" className="rounded-full text-xs"><Share2 className="h-3 w-3 mr-1" />{L(lang, "Share Link", "Share Link")}</TabsTrigger>
          <TabsTrigger value="api" className="rounded-full text-xs"><KeyRound className="h-3 w-3 mr-1" />API & Webhook</TabsTrigger>
        </TabsList>

        {/* C1 Telegram */}
        <TabsContent value="telegram">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Send className="h-4 w-4" /> {L(lang, "Hubungkan Telegram", "Connect Telegram")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {!tg ? <Skeleton className="h-24 rounded-xl" /> : tg.linked ? (
                <div className="space-y-2">
                  <Badge variant="outline" className="text-foreground dark:text-foreground">✓ {L(lang, "Tersambung", "Connected")} — chat {tg.chatId}</Badge>
                  <p className="text-xs text-muted-foreground">{L(lang, "Chat ini menerima kabar inverter dan bisa menjawab perintah: hari ini · bulan ini · streak · status · langganan · bantuan.", "This chat receives device updates and answers commands: hari ini · bulan ini · streak · status · langganan · bantuan.")}</p>
                  <div className="flex flex-wrap gap-2">
                    <Input className="rounded-xl h-9 w-64" placeholder={L(lang, "Coba perintah: hari ini", "Try a command: hari ini")} value={sim} onChange={(e) => setSim(e.target.value)} />
                    <Button size="sm" variant="outline" className="h-9 rounded-xl" onClick={async () => {
                      try {
                        const r = await pbPost<{ reply: string }>("/api/telegram/simulate", { text: sim });
                        setSimReply(r.reply);
                      } catch { toast.error("Gagal"); }
                    }}>{L(lang, "Uji jawaban bot", "Test bot reply")}</Button>
                    <Button size="sm" variant="ghost" className="h-9 rounded-xl text-foreground" onClick={async () => {
                      await pbDelete("/api/telegram/link").catch(() => {});
                      loadAll(); toast.success(L(lang, "Terputus", "Disconnected"));
                    }}><Unplug className="h-3.5 w-3.5" /> {L(lang, "Putuskan", "Disconnect")}</Button>
                  </div>
                  {simReply && <pre className="whitespace-pre-wrap rounded-xl border border-border bg-muted/40 p-3 text-xs">{simReply}</pre>}
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">{L(lang, "Kirim perintah /start di bawah ini ke bot Telegram milikmu (yang bot token-nya diatur di Pengaturan), maka chat itu akan tersambung ke akunmu.", "Send the /start command below to your own Telegram bot (the one whose bot token is set in Settings) to link this account.")}</p>
                  <div className="flex items-center gap-2">
                    <Button size="sm" className="rounded-xl h-9" onClick={async () => {
                      try { await pbPost("/api/telegram/link", {}); loadAll(); } catch { toast.error("Gagal"); }
                    }}><Link2 className="h-3.5 w-3.5" /> {L(lang, "Buat kode penghubung", "Create link code")}</Button>
                    {tg.pendingCode && (
                      <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-1.5">
                        <code className="font-mono text-sm font-bold">{tg.pendingCode}</code>
                        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => { navigator.clipboard.writeText(`/start ${tg.pendingCode}`).catch(() => {}); toast.success(L(lang, "Perintah disalin", "Command copied")); }}>
                          <Copy className="h-3 w-3" />
                        </Button>
                      </div>
                    )}
                    {tg.pendingCode && <span className="text-[11px] text-muted-foreground">{L(lang, "berlaku 15 menit", "valid for 15 minutes")}</span>}
                  </div>
                  {!tg.botConfigured && <p className="text-[11px] text-foreground">{L(lang, "Catatan: atur dulu Bot Token di menu Pengaturan, lalu buat kode.", "Note: set your Bot Token in Settings first, then create the code.")}</p>}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* B3 prefs */}
        <TabsContent value="notif">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><BellRing className="h-4 w-4" /> {L(lang, "Preferensi Notifikasi Pintar", "Smart Notification Preferences")}</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-muted-foreground">{L(lang, "Setiap aturan maksimal 1 pesan per hari — anti-banjir pesan.", "Each rule sends at most 1 message per day — anti-spam.")}</p>
              {!prefs ? <Skeleton className="h-24 rounded-xl" /> : RULE_LABELS.map((r) => (
                <label key={r.key} className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5">
                  <span className="text-sm">{lang === "id" ? r.id : r.en}</span>
                  <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={Boolean(prefs[r.key])} onChange={() => togglePref(r.key)} />
                </label>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        {/* C3 share */}
        <TabsContent value="share">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Share2 className="h-4 w-4" /> {L(lang, "Tautan Baca-Saja", "Read-only Links")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <div className="w-52">
                  <Select value={shareDev} onValueChange={setShareDev}>
                    <SelectTrigger className="h-9 rounded-xl text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{L(lang, "Pilih perangkat", "Select device")}</SelectItem>
                      {visible.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="w-28">
                  <Select value={shareDays} onValueChange={setShareDays}>
                    <SelectTrigger className="h-9 rounded-xl text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">1 {L(lang, "hari", "day")}</SelectItem>
                      <SelectItem value="7">7 {L(lang, "hari", "days")}</SelectItem>
                      <SelectItem value="30">30 {L(lang, "hari", "days")}</SelectItem>
                      <SelectItem value="0">{L(lang, "tanpa batas", "no expiry")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button size="sm" className="h-9 rounded-xl" disabled={shareDev === "none"} onClick={createShare}><Plus className="h-3.5 w-3.5" /> {L(lang, "Buat tautan", "Create link")}</Button>
              </div>
              {lastShare && (
                <div className="flex items-center gap-2 rounded-xl border border-foreground/30 bg-muted/40 px-3 py-2">
                  <code className="flex-1 text-xs break-all">{lastShare}</code>
                  <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => { navigator.clipboard.writeText(lastShare).catch(() => {}); toast.success("Disalin"); }}><Copy className="h-3 w-3" /></Button>
                </div>
              )}
              <div className="space-y-1.5">
                {shares.map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-2 text-sm border-b border-border/60 pb-1.5 last:border-0">
                    <span className="truncate font-mono text-xs">/share/{s.token.slice(0, 12)}… {s.label ? `· ${s.label}` : ""}</span>
                    <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      {s.expiresAt ? fmtDate(s.expiresAt) : L(lang, "tanpa batas", "no expiry")}
                      {s.revokedAt ? <Badge variant="outline">{L(lang, "dicabut", "revoked")}</Badge> : (
                        <Button size="sm" variant="ghost" className="h-7 rounded-full px-2 text-foreground"
                          onClick={async () => { await pbPost("/api/share-links", { action: "revoke", id: s.id }); loadAll(); }}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      )}
                    </span>
                  </div>
                ))}
                {shares.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Belum ada tautan.", "No links yet.")}</p>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* C4 API & webhook */}
        <TabsContent value="api" className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><KeyRound className="h-4 w-4" /> API Key {L(lang, "(baca-saja)", "(read-only)")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                GET /api/v1/status?deviceId=… · /api/v1/daily · /api/v1/readings — header <code className="font-mono">X-API-Key</code>, {L(lang, "batas 60 permintaan/menit", "rate limit 60 req/min")}
              </p>
              <div className="flex gap-2">
                <Input className="rounded-xl h-9 w-56" placeholder={L(lang, "Nama kunci", "Key name")} value={keyName} onChange={(e) => setKeyName(e.target.value)} />
                <Button size="sm" className="h-9 rounded-xl" onClick={genKey}><Plus className="h-3.5 w-3.5" /> {L(lang, "Buat kunci", "Create key")}</Button>
              </div>
              {newKey && (
                <div className="space-y-1 rounded-xl border border-foreground/30 bg-muted/40 p-3">
                  <div className="text-[11px] font-semibold text-foreground">{L(lang, "TAMPIL SEKALI — salin sekarang:", "SHOWN ONCE — copy now:")}</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 font-mono text-xs break-all">{newKey}</code>
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => { navigator.clipboard.writeText(newKey).catch(() => {}); toast.success("Disalin"); }}><Copy className="h-3 w-3" /></Button>
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setNewKey(null)}><Check className="h-3 w-3" /></Button>
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                {keys.map((k) => (
                  <div key={k.id} className="flex items-center justify-between gap-2 text-sm border-b border-border/60 pb-1.5 last:border-0">
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-xs">{k.prefix}…</span>
                      <span className="text-xs text-muted-foreground">{k.name}</span>
                    </span>
                    <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      {k.lastUsedAt ? L(lang, `terakhir dipakai ${fmtDate(k.lastUsedAt)}`, `last used ${fmtDate(k.lastUsedAt)}`) : L(lang, "belum dipakai", "never used")}
                      {k.revokedAt ? <Badge variant="outline">{L(lang, "dicabut", "revoked")}</Badge> : (
                        <Button size="sm" variant="ghost" className="h-7 rounded-full px-2 text-foreground"
                          onClick={async () => { await pbPost("/api/api-keys", { action: "revoke", id: k.id }); loadAll(); }}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Webhook className="h-4 w-4" /> Webhook</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {L(lang, "Kejadian: device_offline · subscription_expired · daily_goal. Kiriman ditandatangani HMAC-SHA256 di header X-PolarBear-Signature.", "Events: device_offline · subscription_expired · daily_goal. Deliveries are signed with HMAC-SHA256 in the X-PolarBear-Signature header.")}
              </p>
              <div className="flex gap-2">
                <Input className="rounded-xl h-9 flex-1" placeholder="https://app-lain.example.com/hook" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} />
                <Button size="sm" className="h-9 rounded-xl" disabled={!/^https?:\/\//.test(hookUrl)} onClick={createHook}><Plus className="h-3.5 w-3.5" /> {L(lang, "Daftarkan", "Register")}</Button>
              </div>
              {hookSecret && (
                <div className="space-y-1 rounded-xl border border-foreground/30 bg-muted/40 p-3">
                  <div className="text-[11px] font-semibold text-foreground">{L(lang, "SECRET VERIFIKASI (simpan):", "VERIFICATION SECRET (save it):")}</div>
                  <code className="block font-mono text-xs break-all">{hookSecret}</code>
                  <Button size="sm" variant="outline" className="h-7 rounded-full" onClick={() => { navigator.clipboard.writeText(hookSecret).catch(() => {}); toast.success("Disalin"); }}><Copy className="h-3 w-3" /> Copy</Button>
                </div>
              )}
              <div className="space-y-1.5">
                {hooks.map((h) => (
                  <div key={h.id} className="flex items-center justify-between gap-2 text-sm border-b border-border/60 pb-1.5 last:border-0">
                    <span className="truncate text-xs font-mono">{h.url}</span>
                    <span className="flex items-center gap-2">
                      <Badge variant="outline" className="text-[10px]">{h.events}</Badge>
                      <Button size="sm" variant="ghost" className="h-7 rounded-full px-2 text-foreground"
                        onClick={async () => { await pbPost("/api/webhooks", { action: "delete", id: h.id }); loadAll(); }}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </span>
                  </div>
                ))}
                {hooks.length === 0 && <p className="text-xs text-muted-foreground">{L(lang, "Belum ada webhook.", "No webhooks yet.")}</p>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
