"use client";
// Fitur v1.1 sisi client (FEATURE-PLAN): B4 Perbandingan, B2 Progres & Lencana,
// C2 Grup Perangkat, C1+C3+C4+B3 di tab Pengaturan > API & Integrasi
// (Telegram, share link, API key, webhook, preferensi notifikasi).
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import {
  Copy, Check, Plus, Trash2, Flame, Trophy, Target, Send, Link2, KeyRound, Save,
  Webhook, Share2, BellRing, RefreshCw, Sparkles, Unplug,
  Sunrise, Zap, Lock, MoreHorizontal, Eye,
  Flag, Leaf, Sun, Factory, Sunset, BatteryCharging, PlugZap, Wallet, X,
  CalendarDays, Coins, Ban, ImagePlus, ChevronDown, ChevronUp, PiggyBank,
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
import { StreakChain, type StreakDay } from "@/components/polarbear/streak-chain";
import { ActivityRings } from "@/components/polarbear/activity-rings";
import { Lasso } from "@/components/polarbear/lasso";
import { Afterglow, type AfterglowHandle } from "@/components/polarbear/afterglow";
import { ButtonGroup } from "@/components/polarbear/button-group";
import { ActionButton } from "@/components/polarbear/action-button";
import { Sparkline, Meter } from "@/components/polarbear/viz";
import { useStore } from "@/lib/store";
import {
  pbGet, pbPost, pbDelete, getAchievements, fmtKwh, fmtRp, fmtDate,
  type Lang,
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
  const { selectedDeviceId, session } = useStore();
  const rate = session?.rateRpPerKwh || 1444.7;
  const monthList = monthsBack(13);
  const [mode, setMode] = useState<"compare" | "all">("compare");
  const [month, setMonth] = useState(monthList[0]);
  const [vsMonth, setVsMonth] = useState(monthList[1]);
  const [data, setData] = useState<CompareData | null>(null);
  const [allData, setAllData] = useState<AllMonthsData | null>(null);
  const [metric, setMetric] = useState<"pvKwh" | "loadKwh" | "hematKwh" | "hematRp">("hematKwh");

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
  const isRp = metric === "hematRp";
  const chartMetric: "pvKwh" | "loadKwh" | "hematKwh" = isRp ? "hematKwh" : metric;
  const metricLabel = { pvKwh: "PV", loadKwh: L(lang, "Beban", "Load"), hematKwh: L(lang, "Hemat", "Savings"), hematRp: L(lang, "Hemat (Rp)", "Savings (Rp)") }[metric];
  const metricLabelKwh = { pvKwh: "PV", loadKwh: L(lang, "Beban", "Load"), hematKwh: L(lang, "Hemat", "Savings") }[chartMetric];
  const totalOf = (m: "pvKwh" | "loadKwh" | "hematKwh" | "hematRp", cur: boolean) =>
    !data ? 0 : cur
      ? (m === "pvKwh" ? data.summary.pvNow : m === "loadKwh" ? data.summary.loadNow : data.summary.hematNow)
      : (m === "pvKwh" ? data.summary.pvPrev : m === "loadKwh" ? data.summary.loadPrev : data.summary.hematPrev);
  const valOf = (d: { pvKwh: number; loadKwh: number; hematKwh: number }) => (metric === "hematRp" ? d.hematKwh * rate : d[metric]);
  const traces = mode === "all"
    ? [{
        x: allData?.months.map((d) => monthLabel(d.month)) ?? [],
        y: allData?.months.map((d) => d[chartMetric]) ?? [],
        name: metricLabelKwh, type: "bar",
        marker: { line: { width: 0 } },
        hovertemplate: `${metricLabelKwh}: %{y:.1f} kWh<extra></extra>`,
      }]
    : [
        {
          x: data?.current.map((d) => d.day) ?? [], y: data?.current.map(valOf) ?? [],
          name: data ? `${monthLabel(data.month)} · ${isRp ? fmtRp(totalOf(metric, true) * rate) : `${fmtKwh(totalOf(metric, true))} kWh`}` : "", type: "bar",
          marker: { color: "#f59e0b", line: { width: 0 } },
          hovertemplate: data ? (isRp ? `${monthLabel(data.month)} %{x}: Rp %{y:.0f}<extra></extra>` : `${monthLabel(data.month)} %{x}: %{y:.1f} kWh<extra></extra>`) : "",
        },
        {
          x: data?.prev.map((d) => d.day) ?? [], y: data?.prev.map(valOf) ?? [],
          name: data ? `${monthLabel(data.prevMonth)} · ${isRp ? fmtRp(totalOf(metric, false) * rate) : `${fmtKwh(totalOf(metric, false))} kWh`}` : "", type: "bar",
          marker: { color: "#b6c2cf", line: { width: 0 } },
          hovertemplate: data ? (isRp ? `${monthLabel(data.prevMonth)} %{x}: Rp %{y:.0f}<extra></extra>` : `${monthLabel(data.prevMonth)} %{x}: %{y:.1f} kWh<extra></extra>`) : "",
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
      title: { text: mode === "all" ? `${metricLabelKwh} (kWh)` : isRp ? metricLabel : `${metricLabel} (kWh)` },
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
    <div aria-label={label}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger size="sm" style={{ height: 28 }} className="w-fit whitespace-nowrap rounded-lg border-0 bg-muted/50 px-3 text-xs shadow-none hover:bg-muted/80"><SelectValue /></SelectTrigger>
        <SelectContent>{monthList.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );

  const loading = mode === "all" ? !allData : !data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <ButtonGroup size="md" label={L(lang, "Mode perbandingan", "Comparison mode")} items={[
          { id: "compare", label: L(lang, "Dua Bulan", "Two Months"), active: mode === "compare", onClick: () => setMode("compare") },
          { id: "all", label: L(lang, "Semua Bulan", "All Months"), active: mode === "all", onClick: () => setMode("all") },
        ]} />
        {mode === "all" && (
          <ButtonGroup className="ml-auto" size="md" label={L(lang, "Metrik", "Metric")} items={[
            { id: "pvKwh", label: "PV", active: metric === "pvKwh", onClick: () => setMetric("pvKwh") },
            { id: "loadKwh", label: L(lang, "Beban", "Load"), active: metric === "loadKwh", onClick: () => setMetric("loadKwh") },
            { id: "hematKwh", label: L(lang, "Hemat", "Savings"), active: metric === "hematKwh", onClick: () => setMetric("hematKwh") },
          ]} />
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
        <div className="space-y-4">
          <Skeleton className="h-[380px] rounded-xl" />
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-40 rounded-xl" />
            <Skeleton className="h-40 rounded-xl" />
          </div>
        </div>
      ) : mode === "all" && allData ? (
        <>
          <Card>
            <CardHeader className="pb-0"><CardTitle className="text-sm">{metricLabelKwh} — {L(lang, "12 bulan terakhir", "Last 12 months")}</CardTitle></CardHeader>
            <CardContent><Plot data={traces} layout={chartLayout} height={320} /></CardContent>
          </Card>
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "10 bulan terbaik", "Top 10 months")} · {metricLabelKwh}</CardTitle></CardHeader>
              <CardContent className="space-y-1.5">
                {[...allData.months].sort((a, b) => b[chartMetric] - a[chartMetric]).slice(0, 10).length === 0 && (
                  <p className="text-xs text-muted-foreground">{L(lang, "Belum ada data 12 bulan terakhir.", "No data for the last 12 months yet.")}</p>
                )}
                {[...allData.months].sort((a, b) => b[chartMetric] - a[chartMetric]).slice(0, 10).map((m, i) => (
                  <div key={m.month} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
                    <span className="flex items-center gap-2"><span className="w-5 shrink-0 text-xs font-semibold text-muted-foreground">{i + 1}.</span>{monthLabel(m.month)}</span>
                    <span className="font-medium">{fmtKwh(m[chartMetric])} kWh</span>
                  </div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">{L(lang, "10 hari terbaik dari 12 bulan", "Top 10 days of the last 12 months")} · {metricLabelKwh}</CardTitle></CardHeader>
              <CardContent className="space-y-1.5">
                {(allData.bestDays?.[chartMetric] ?? []).length === 0 && (
                  <p className="text-xs text-muted-foreground">{L(lang, "Belum ada data 12 bulan terakhir.", "No data for the last 12 months yet.")}</p>
                )}
                {(allData.bestDays?.[chartMetric] ?? []).map((r, i) => (
                  <div key={r.day} className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-sm last:border-0">
                    <span className="flex items-center gap-2"><span className="w-5 shrink-0 text-xs font-semibold text-muted-foreground">{i + 1}.</span>{fmtDate(r.day)}</span>
                    <span className="flex items-center gap-2">
                      <Badge variant="outline" className="text-[10px]">{r.weather}</Badge>
                      <span className="font-medium">{fmtKwh(r[chartMetric])} kWh</span>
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
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {(["pvKwh", "loadKwh", "hematKwh", "hematRp"] as const).map((m) => {
              const nowV = m === "pvKwh" ? data.summary.pvNow : m === "loadKwh" ? data.summary.loadNow : data.summary.hematNow;
              const prevV = m === "pvKwh" ? data.summary.pvPrev : m === "loadKwh" ? data.summary.loadPrev : data.summary.hematPrev;
              const pctV = m === "pvKwh" ? data.summary.pvPct : m === "loadKwh" ? data.summary.loadPct : data.summary.hematPct;
              const label = m === "pvKwh" ? "PV" : m === "loadKwh" ? L(lang, "Beban", "Load") : m === "hematRp" ? L(lang, "Hemat (Rp)", "Savings (Rp)") : L(lang, "Hemat", "Savings");
              const tone = m === "pvKwh" ? "#eab308" : m === "loadKwh" ? "var(--grid)" : m === "hematRp" ? "#22c55e" : "var(--tosca)";
              const series = data.current.map((d) => (m === "hematRp" ? d.hematKwh : d[m]));
              return (
                <button
                  key={m}
                  onClick={() => setMetric(m)}
                 
                  className={`pb-card group relative overflow-hidden p-5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${m === metric ? "ring-1 ring-energy/50" : ""}`}
                >
                  <div className="pointer-events-none absolute right-5 top-5 opacity-90 transition-opacity group-hover:opacity-100" aria-hidden>
                    <Sparkline data={series} color={tone} width={96} height={44} />
                  </div>
                  <div className="relative z-10 flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tone }} />{label}
                  </div>
                  <div className="stat-num relative z-10 mt-3 flex items-baseline gap-2 whitespace-nowrap font-bold leading-none tracking-tight text-[40px]" style={{ color: m === "hematRp" ? "#22c55e" : "var(--foreground)" }}>
                    {m === "hematRp" ? <><span className="text-[16px] font-bold leading-none text-muted-foreground">Rp</span>{fmtRp(nowV * rate).replace(/^Rp /, "")}</> : <>{fmtKwh(nowV)}<span className="text-[14px] font-normal text-muted-foreground">kWh</span></>}
                  </div>
                  <div className="relative z-10 mt-2.5 flex items-center justify-between gap-3">
                    <div className="text-[13px] text-muted-foreground">{L(lang, "vs", "vs")} {m === "hematRp" ? fmtRp(prevV * rate) : `${fmtKwh(prevV)} kWh`} · {MONTH_SHORT[lang][Number(data.prevMonth.split("-")[1]) - 1]}</div>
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
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-[118px] rounded-xl" />)}
          </div>
          <Skeleton className="h-[340px] rounded-xl" />
        </div>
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
  monthTotalKwh: number; todayHematKwh: number; streak: number; bestStreak?: number;
  days: { day: string; hematKwh: number; pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; targetKwh: number; state: string }[];
  totalHematKwh?: number; totalPvKwh?: number; totalBattKwh?: number; offgridDays?: number; hematRpTotal?: number;
  badges: { code: string; label: string; unlockedAt: string; level?: number; rewardDays?: number }[];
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

// Metadata lencana berkeluarga: satu slot yang BERTRANSFORMASI naik level.
// Ikon per keluarga + petunjuk; nama/warna/reward per level ada di BADGE_LEVELS.
const BADGE_META: Record<string, { icon: LucideIcon; anim: string; hint: { id: string; en: string } }> = {
  streak: { icon: Flame, anim: "bf-flame", hint: { id: "Capai target harian beruntun. Lencana ini naik level: 3, 7, 15, 30, 90, sampai 180 hari.", en: "Hit your daily goal in a row. This badge levels up: 3, 7, 15, 30, 90, up to 180 days." } },
  first_target: { icon: Flag, anim: "bf-flag", hint: { id: "Hemat harian mencapai target harian untuk pertama kali.", en: "Daily savings hit the daily target for the first time." } },
  dawn_champion: { icon: Sunrise, anim: "bf-rise", hint: { id: "PV menyala sebelum jam 7 pagi secara rutin.", en: "PV regularly turns on before 7 AM." } },
  dusk_champion: { icon: Sunset, anim: "bf-rise", hint: { id: "PV rutin masih menyala sampai sore, rata-rata jam terakhir di atas 17:30.", en: "PV regularly stays on until evening, averaging past 5:30 PM." } },
  hemat_kwh: { icon: Leaf, anim: "bf-leaf", hint: { id: "Akumulasi hemat sepanjang masa naik level: 100, 1.000, sampai 4.000 kWh.", en: "All-time savings level up: 100, 1,000, up to 4,000 kWh." } },
  hemat_rp: { icon: Coins, anim: "bf-coin", hint: { id: "Nilai hemat (kWh × tarif) naik level: Rp 1 jt, 5 jt, 25 jt, 100 jt, sampai 1 M.", en: "Savings value (kWh × rate) levels up: Rp 1M, 5M, 25M, 100M, up to 1B." } },
  pv_total: { icon: Factory, anim: "bf-factory", hint: { id: "Total produksi PV naik level: 1.000, sampai 4.000 kWh.", en: "All-time PV production levels up: 1,000, up to 4,000 kWh." } },
  pv_day15: { icon: Sun, anim: "bf-sun", hint: { id: "Produksi PV dalam satu hari mencapai 20 kWh.", en: "Single-day PV production reaches 20 kWh." } },
  batt_total: { icon: BatteryCharging, anim: "bf-batt", hint: { id: "Total energi yang dilepas baterai naik level: 500, sampai 1.000 kWh.", en: "Total battery discharge levels up: 500, up to 1,000 kWh." } },
  offgrid: { icon: PlugZap, anim: "bf-zap", hint: { id: "Hari tanpa impor PLN naik level: 1, 7, sampai 30 hari.", en: "Days with zero grid import level up: 1, 7, up to 30 days." } },
  goal_month: { icon: Target, anim: "bf-target", hint: { id: "Hemat bulan ini mencapai target bulanan.", en: "This month's savings reach the monthly goal." } },
  month50: { icon: Wallet, anim: "bf-wallet", hint: { id: "Dalam satu bulan, hemat mencapai 250 kWh. Target sistem besar.", en: "In a single month, savings reach 250 kWh. A big-system target." } },
};

// Level per keluarga: ambang, nama bentuk, reward (hari), warna. Sama dengan
// BADGE_FAMS di server (server/src/gamify.rs). Warna berubah mengikuti level.
type BadgeLevels = { thresholds: number[]; names: string[]; rewards: number[]; colors: string[] };
export const BADGE_LEVELS: Record<string, BadgeLevels> = {
  streak: { thresholds: [3, 7, 15, 30, 90, 180], names: ["Tiga Hari Hangat", "Sepekan Kokoh", "Dua Pekan Kuat", "Sebulan Penuh", "Sembilan Puluh", "Setengah Tahun"], rewards: [3, 5, 7, 14, 30, 60], colors: ["#f59e0b", "#f97316", "#ef4444", "#8b5cf6", "#3b82f6", "#06b6d4"] },
  first_target: { thresholds: [1], names: ["Langkah Pertama"], rewards: [3], colors: ["#84cc16"] },
  dawn_champion: { thresholds: [1], names: ["Juara Fajar"], rewards: [7], colors: ["#eab308"] },
  dusk_champion: { thresholds: [1], names: ["Juara Senja"], rewards: [7], colors: ["#fb7185"] },
  hemat_kwh: { thresholds: [100, 1000, 4000], names: ["Seratus Pertama", "Hari Seribu kWh", "Empat Ribu kWh"], rewards: [3, 7, 30], colors: ["#22c55e", "#10b981", "#14b8a6"] },
  hemat_rp: { thresholds: [1e6, 5e6, 25e6, 100e6, 1e9], names: ["Sejuta Pertama", "Lima Juta", "Dua Puluh Lima Juta", "Seratus Juta", "Semiliar"], rewards: [7, 14, 30, 60, 90], colors: ["#059669", "#0d9488", "#6366f1", "#a855f7", "#ca8a04"] },
  pv_total: { thresholds: [1000, 4000], names: ["Seribu Pertama", "Pembangkit Empat Ribu"], rewards: [7, 30], colors: ["#38bdf8", "#0284c7"] },
  pv_day15: { thresholds: [20], names: ["Hari Terang"], rewards: [7], colors: ["#d97706"] },
  batt_total: { thresholds: [500, 1000], names: ["Penabung Energi", "Seribu Siklus"], rewards: [14, 30], colors: ["#84cc16", "#65a30d"] },
  offgrid: { thresholds: [1, 7, 30], names: ["Lepas PLN Sehari", "Seminggu Mandiri", "Sebulan Mandiri"], rewards: [3, 7, 30], colors: ["#94a3b8", "#64748b", "#38bdf8"] },
  goal_month: { thresholds: [1], names: ["Penembus Target"], rewards: [14], colors: ["#db2777"] },
  month50: { thresholds: [250], names: ["Sebulan Besar"], rewards: [30], colors: ["#c026d3"] },
};

// Urutan warna level: abu → coklat → hijau → biru → ungu → emas → merah.
// Warna mewakili TAHAP: indeks palette diambil proporsional dari level/max.
// Contoh keluarga 3 level: L0 abu, L1 hijau, L2 ungu, L3 merah.
// Keluarga 6 level (streak): L1 coklat, L2 hijau, L3 biru, L4 ungu, L5 emas, L6 merah.
// Keluarga 2 level: L1 biru (tengah), L2 merah (akhir). Mentok: hanya ditambah tanda stop merah di pojok.
const LEVEL_PALETTE = ["#9ca3af", "#b45309", "#22c55e", "#38bdf8", "#8b5cf6", "#eab308", "#ef4444"];
function levelColor(maxLv: number, lv: number): string {
  const idx = Math.max(0, Math.min(6, Math.round((lv / maxLv) * 6)));
  return LEVEL_PALETTE[idx];
}

// Popup unlock hanya sekali per browser untuk tiap lencana+level+unlockedAt (localStorage).
function loadSeenUnlocks(): Set<string> {
  try { return new Set<string>(JSON.parse(localStorage.getItem("pb-seen-unlocks") ?? "[]")); } catch { return new Set<string>(); }
}
function saveSeenUnlocks(s: Set<string>) {
  try { localStorage.setItem("pb-seen-unlocks", JSON.stringify([...s])); } catch { /* storage penuh/privat: abaikan */ }
}

function badgeValue(code: string, data: GoalsData): number {
  switch (code) {
    case "streak": return data.streak;
    case "hemat_kwh": return data.totalHematKwh ?? 0;
    case "hemat_rp": return data.hematRpTotal ?? 0;
    case "pv_total": return data.totalPvKwh ?? 0;
    case "batt_total": return data.totalBattKwh ?? 0;
    case "offgrid": return data.offgridDays ?? 0;
    default: return 0;
  }
}

function badgeProgress(code: string, level: number, data: GoalsData, lang: Lang): { pct: number; label: string } | null {
  if (code === "goal_month" && data.goalKwh > 0) {
    return { pct: Math.min(100, (data.monthTotalKwh / data.goalKwh) * 100), label: `${fmtKwh(data.monthTotalKwh)} / ${fmtKwh(data.goalKwh)} kWh` };
  }
  if (code === "month50") {
    return { pct: Math.min(100, (data.monthTotalKwh / 250) * 100), label: `${fmtKwh(data.monthTotalKwh)} / 250 kWh` };
  }
  if (code === "pv_day15") {
    const best = data.days.reduce((mx, d) => Math.max(mx, d.pvKwh), 0);
    return { pct: Math.min(100, (best / 20) * 100), label: `${fmtKwh(best)} / 20 kWh` };
  }
  const fam = BADGE_LEVELS[code];
  const value = badgeValue(code, data);
  if (!fam || value <= 0) return null;
  const nextIdx = level; // level berjalan -> indeks ambang berikutnya
  const target = fam.thresholds[nextIdx];
  if (target === undefined) return null; // sudah level maksimal
  const fmtV = code === "hemat_rp" ? fmtRp(value) : code === "streak" || code === "offgrid" ? `${value}` : fmtKwh(value);
  const fmtT = code === "hemat_rp" ? fmtRp(target) : code === "streak" || code === "offgrid" ? `${target}` : fmtKwh(target);
  const unit = code === "hemat_rp" ? "" : code === "streak" ? ` ${L(lang, "hari streak", "streak days")}` : code === "offgrid" ? ` ${L(lang, "hari", "days")}` : " kWh";
  return { pct: Math.min(100, (value / target) * 100), label: `${fmtV} / ${fmtT}${unit} · ${L(lang, "berikutnya", "next")}: ${fam.names[nextIdx]}` };
}

type BurstPiece = { id: number; tx: number; ty: number; rot: number; color: string; size: number; dur: number; delay: number };

export function ProgressView({ lang, selMonth, setSelMonth }: { lang: Lang; selMonth: string | null; setSelMonth: (m: string | null) => void }) {
  const { selectedDeviceId, session } = useStore();
  const rate = session?.rateRpPerKwh || 1444.7;
  const [data, setData] = useState<GoalsData | null>(null);
  const [selDay, setSelDay] = useState<string | null>(null);
  const [goalMenuOpen, setGoalMenuOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const [goalRpDraft, setGoalRpDraft] = useState("");
  const [showHematRp, setShowHematRp] = useState(false);
  const [yearData, setYearData] = useState<YearData | null>(null);
  const [bursts, setBursts] = useState<Array<{ k: number; x: number; y: number; pieces: BurstPiece[] }>>([]);
  const burstSeqRef = useRef(0);
  const lastBlastRef = useRef(0);
  const [sparkKey, setSparkKey] = useState(0);
  const afterglowRef = useRef<AfterglowHandle>(null);
  // Antrean popup lencana baru diraih (dari `new` /api/achievements, server kirim hanya saat level naik).
  const [unlocks, setUnlocks] = useState<Array<{ code: string; label: string; level: number; rewardDays: number }>>([]);
  // Card detail lencana yang dibuka dari klik badge (bukan bubble hover).
  const [openBadge, setOpenBadge] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenBadge(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const enqueueUnlocks = useCallback((items: Array<{ code: string; label: string; level: number; rewardDays: number }>) => {
    if (!items.length) return;
    setUnlocks((prev) => {
      const merged = [...prev];
      for (const it of items) if (!merged.some((x) => x.code === it.code && x.level === it.level)) merged.push(it);
      return merged;
    });
  }, []);

  const load = useCallback(() => {
    if (!selectedDeviceId) return;
    const qs = selMonth ? `&month=${selMonth}` : "";
    pbGet<GoalsData>(`/api/goals?deviceId=${selectedDeviceId}${qs}`).then((d) => {
      setData(d);
      // Lencana yang diraih dalam 24 jam terakhir (termasuk grant job 21:00) memicu popup sekali per browser.
      const seen = loadSeenUnlocks();
      const cutoff = Date.now() - 24 * 3600 * 1000;
      const fresh: Array<{ code: string; label: string; level: number; rewardDays: number }> = [];
      for (const b of d.badges) {
        const key = `${selectedDeviceId}:${b.code}:${b.level ?? 1}:${b.unlockedAt}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (new Date(b.unlockedAt).getTime() >= cutoff) fresh.push({ code: b.code, label: b.label, level: b.level ?? 1, rewardDays: b.rewardDays ?? 0 });
      }
      saveSeenUnlocks(seen);
      enqueueUnlocks(fresh);
    }).catch(() => setData(null));
    // Cek lencana baru: yang levelnya baru naik memicu popup card + info perpanjangan masa aktif.
    getAchievements<{ new?: Array<{ code: string; label: string; level: number; rewardDays: number }> }>(selectedDeviceId)
      .then((j) => enqueueUnlocks(j.new ?? []))
      .catch(() => {});
  }, [selectedDeviceId, selMonth, enqueueUnlocks]);

  const loadYear = useCallback(() => {
    if (!selectedDeviceId) return;
    pbGet<YearData>(`/api/goals/year?deviceId=${selectedDeviceId}`).then(setYearData).catch(() => setYearData(null));
  }, [selectedDeviceId]);

  useEffect(loadYear, [loadYear]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!unlocks.length) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setUnlocks((u) => u.slice(1)); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [unlocks.length]);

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
      load();
      loadYear();
      return true;
    } catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); return false; }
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

  // Confetti burst saat streak pertama tiba; angka dihitung NumberRoll internal StreakChain.
  useEffect(() => {
    if (!data) return;
    const k = ++burstSeqRef.current;
    setBursts([makeBurst(k, -1, -1)]);
    lastBlastRef.current = Date.now();
    setSparkKey(k);
    window.setTimeout(() => setBursts((bs) => bs.filter((b) => b.k !== k)), 1500);
    afterglowRef.current?.play(undefined, { origin: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.streak]);

  // Pola ledakan acak penuh setiap klik: arah, jarak, ukuran, rotasi, warna, dan jeda
  // semuanya diundi ulang setiap klik.
  const BURST_COLORS = ["#f97316", "#fb923c", "#facc15", "#fde68a", "#ffffff"];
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
    // Jeda 1 detik antar-ledakan: klik beruntun diabaikan (tidak me-reset ledakan yang sedang berjalan, tidak menumpuk render).
    const now = Date.now();
    if (now - lastBlastRef.current < 1000) return;
    lastBlastRef.current = now;
    const r = e.currentTarget.getBoundingClientRect();
    const k = ++burstSeqRef.current;
    setBursts((bs) => [...bs, makeBurst(k, e.clientX - r.left, e.clientY - r.top)]);
    window.setTimeout(() => setBursts((bs) => bs.filter((b) => b.k !== k)), 1500);
    // Sparkle (Afterglow + ring sparks) ikut jeda 1 detik yang sama dan selalu muncul bareng blast.
    setSparkKey(k);
    afterglowRef.current?.play(undefined, { origin: "press" });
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
  // Activity Rings sama seperti Dashboard: 7 hari terakhir, ring luar kumulatif bulan berjalan, ring dalam hemat hari itu.
  const ringDays = (data?.days ?? []).slice(-7).map((d) => {
    const cum = (data?.days ?? []).filter((x) => x.day.slice(0, 7) === d.day.slice(0, 7) && x.day <= d.day).reduce((s, x) => s + x.hematKwh, 0);
    const mul = showHematRp ? rate : 1;
    const dt = new Date(d.day + "T12:00:00");
    return {
      key: d.day,
      label: new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { weekday: "narrow" }).format(dt),
      title: new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { day: "numeric", month: "long", year: "numeric" }).format(dt),
      values: [cum * mul, d.hematKwh * mul],
    };
  });
  // Sama seperti Dashboard: nilai gauge bergantian kWh/rupiah tiap 5 detik; klik kartu mengganti dan mereset timer.
  useEffect(() => {
    const t = setTimeout(() => setShowHematRp((v) => !v), 5000);
    return () => clearTimeout(t);
  }, [showHematRp]);
  // Riwayat rantai streak untuk StreakChain: 14 hari sebelum hari ini dari kalender bulan ini.
  const dayMet = (ds: string) => { const r = calByDay.get(ds); return !!r && (r.state === "green" || r.state === "yellow"); };
  const chainHistory: StreakDay[] = [];
  for (let i = 14; i >= 1; i--) {
    const d = new Date(calNow);
    d.setDate(calNow.getDate() - i);
    chainHistory.push(dayMet(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`) ? "done" : "missed");
  }
  const todayMet = dayMet(calToday);
  const todayLeftLabel = (() => {
    if (!data) return undefined;
    const remaining = data.dailyTargetKwh - data.todayHematKwh;
    if (remaining <= 0) return lang === "id" ? "Goal hari ini tercapai" : "Today's goal reached";
    const dayStart = new Date(calNow); dayStart.setHours(6, 0, 0, 0);
    const elapsedH = Math.min(12, Math.max(0.25, (calNow.getTime() - dayStart.getTime()) / 3600000));
    const pace = data.todayHematKwh / elapsedH;
    if (pace <= 0.01) return lang === "id" ? "Belum ada hemat hari ini" : "No savings yet today";
    const etaH = remaining / pace;
    if (etaH < 1) return lang === "id" ? `~${Math.max(1, Math.round(etaH * 60))} mnt lagi capai goal hari ini` : `~${Math.max(1, Math.round(etaH * 60))}m more to today's goal`;
    const eta = etaH.toFixed(1).replace(".", lang === "id" ? "," : ".");
    return lang === "id" ? `~${eta} jam lagi capai goal hari ini` : `~${eta}h more to today's goal`;
  })();
  // StreakChain menghitung streak dari history; bila rentetan server melewati awal bulan
  // (hari bulan lalu tidak ada di calByDay), panjangkan rentetan done-nya agar angkanya sama.
  if (data) {
    let chainStreak = todayMet ? 1 : 0;
    for (let i = chainHistory.length - 1; i >= 0 && chainHistory[i] === "done"; i--) chainStreak++;
    let breakIdx = chainHistory.length - 1;
    while (breakIdx >= 0 && chainHistory[breakIdx] === "done") breakIdx--;
    for (let j = 0; j < data.streak - chainStreak && breakIdx - j >= 0; j++) chainHistory[breakIdx - j] = "done";
  }
  const chainDeadline = new Date(calNow);
  chainDeadline.setHours(24, 0, 0, 0);

  const unlock = unlocks[0];
  const unlockFam = unlock ? BADGE_LEVELS[unlock.code] : undefined;
  const unlockMax = unlockFam?.thresholds.length ?? 0;
  const unlockIsMax = !!unlock && !!unlockFam && unlockFam.thresholds.length > 1 && unlock.level >= unlockFam.thresholds.length;
  const unlockColor = unlock && unlockFam ? (unlockFam.thresholds.length > 1 ? levelColor(unlockMax, unlock.level) : unlockFam.colors[unlock.level - 1] ?? unlockFam.colors[0]) : undefined;
  const UnlockIcon = unlock ? BADGE_META[unlock.code]?.icon ?? Sparkles : Sparkles;
  const unlockAnim = unlock ? BADGE_META[unlock.code]?.anim : undefined;
  const [unlockTitle, unlockDesc] = (unlock?.label ?? "").split(" — ");
  const unlockName = unlock && unlockFam ? unlockFam.names[unlock.level - 1] : unlockTitle;
  const totalBonusAllDays = Object.values(BADGE_LEVELS).reduce((a, f) => a + f.rewards.reduce((x, y) => x + y, 0), 0);
  const earnedBonusDays = data ? data.badges.reduce((a, b) => { const fam = BADGE_LEVELS[b.code]; return a + (fam ? fam.rewards.slice(0, b.level).reduce((x, y) => x + y, 0) : (b.rewardDays ?? 0)); }, 0) : 0;
  // Popup header Lencana mengikuti kursor: posisi ditulis langsung ke DOM (tanpa state) supaya tidak render ulang tiap gerak mouse.
  const lencanaTipRef = useRef<HTMLDivElement | null>(null);
  const [lencanaTipOpen, setLencanaTipOpen] = useState(false);
  const moveLencanaTip = (e: React.MouseEvent) => {
    const el = lencanaTipRef.current;
    if (!el) return;
    const w = el.offsetWidth || 256;
    const h = el.offsetHeight || 90;
    const gap = 12;
    const m = 8;
    let left = e.clientX - gap - w;
    if (left < m) left = e.clientX + gap;
    let top = e.clientY - gap - h;
    if (top < m) top = e.clientY + gap;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.transform = "none";
  };

  return (
    <div className="space-y-4">
      {!data ? (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-4 md:col-span-2">
              <div className="grid gap-4 md:grid-cols-2">
                <Skeleton className="h-64 rounded-xl" />
                <Skeleton className="h-64 rounded-xl" />
              </div>
              <Skeleton className="h-56 rounded-xl" />
            </div>
            <Skeleton className="h-[420px] rounded-xl" />
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <Skeleton className="h-64 rounded-xl md:col-span-2" />
            <Skeleton className="h-64 rounded-xl" />
          </div>
          <Skeleton className="h-28 rounded-xl" />
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
          <div className="flex flex-col gap-4 md:col-span-2">
          <div className="grid gap-4 md:grid-cols-2">
            <Afterglow ref={afterglowRef} className="h-full">
            <div className="animate-streak-pop relative h-full cursor-pointer select-none overflow-hidden rounded-[12px]" onClick={replayStreak}>
              {bursts.flatMap((burst) => burst.pieces.map((p) => (
                <span
                  key={`b${burst.k}-${p.id}`}
                  aria-hidden
                  className="animate-confetti-fly pointer-events-none absolute z-10 rounded-[2px]"
                  style={{ left: burst.x >= 0 ? burst.x : "50%", top: burst.y >= 0 ? burst.y : "38%", width: p.size, height: p.size, backgroundColor: p.color, animationDuration: `${p.dur}s`, animationDelay: `${p.delay}s`, "--tx": `${p.tx}px`, "--ty": `${p.ty}px`, "--rot": `${p.rot}deg` } as React.CSSProperties}
                />
              )))}
              <StreakChain
                className="h-full border border-border"
                key={`${selectedDeviceId}-${calToday}`}
                history={chainHistory}
                today={todayMet}
                leftLabel={todayLeftLabel}
                best={data.bestStreak}
                deadline={chainDeadline}
                burstKey={sparkKey}
                date={calToday}
                title={L(lang, "Streak harian", "Daily streak")}
                actionLabel={L(lang, "Selesaikan hari ini", "Complete today")}
                colors={["#f97316", "#facc15"]}
                locale={lang === "id" ? "id-ID" : "en-US"}
              />
            </div>
            </Afterglow>
            <div className="pb-card flex h-full cursor-pointer flex-col p-4 md:p-5" role="button" tabIndex={0}
              aria-label={showHematRp ? L(lang, "Tampilkan hemat dalam kWh", "Show savings in kWh") : L(lang, "Tampilkan hemat dalam rupiah", "Show savings in rupiah")}
              title={L(lang, "Klik untuk ganti kWh/Rp", "Click to toggle kWh/Rp")}
              onClick={() => setShowHematRp((v) => !v)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setShowHematRp((v) => !v); } }}>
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
                      onClick={() => { setGoalDraft(String(data.goalKwh)); setGoalRpDraft(String(Math.round(data.goalKwh * rate))); setGoalMenuOpen((o) => !o); }}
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
                          {data.goalAuto && <div className="mt-1 text-[10px] text-muted-foreground">{L(lang, "Saat ini otomatis dari rata-rata hemat", "Currently auto from savings average")}</div>}
                          <div className="mt-2 flex items-center gap-3">
                            <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} labels={{ pending: L(lang, "Menyimpan", "Saving"), success: L(lang, "Tersimpan", "Saved"), error: L(lang, "Coba lagi", "Try again") }} action={async () => { if (await saveGoal() === false) throw new Error("save failed"); }}>{L(lang, "Simpan", "Save")}</ActionButton>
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
                </div>
              <div className="flex flex-1 flex-col pb-2" onClick={(e) => { if ((e.target as HTMLElement).closest("button")) e.stopPropagation(); }}>
                <ActivityRings className="flex h-full flex-col"
                  goals={[
                    { id: "month", label: L(lang, "Hemat bulan ini", "Saved this month"), goal: data.goalKwh * (showHematRp ? rate : 1), format: showHematRp ? { style: "currency", currency: "IDR", maximumFractionDigits: 0 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 } },
                    { id: "day", label: L(lang, "Hemat hari ini", "Saved today"), goal: data.dailyTargetKwh * (showHematRp ? rate : 1), format: showHematRp ? { style: "currency", currency: "IDR", maximumFractionDigits: 0 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 } },
                  ]}
                  days={ringDays}
                  locales={lang === "id" ? "id-ID" : "en-US"}
                />
              </div>
              <div className="mt-auto grid grid-cols-3 divide-x divide-border/60 border-t border-border/60 pt-3 text-center">
                {[
                  [fmtKwh(data.dailyTargetKwh), L(lang, "Target harian", "Daily target")],
                  [fmtKwh(Math.max(0, data.goalKwh - data.monthTotalKwh)), L(lang, "Sisa target", "Target left")],
                  [fmtKwh(data.goalKwh), L(lang, "Target", "Target")],
                ].map(([v, k]) => (
                  <div key={k} className="px-1">
                    <div className="stat-num text-sm font-semibold">{v} <span className="text-[10px] font-medium text-muted-foreground">kWh</span></div>
                    <div className="mt-0.5 text-[10px] text-muted-foreground">{k}</div>
                  </div>
                ))}
              </div>
            </div>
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
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--ice-strong)]/15 px-2 py-1 text-[11px] font-semibold leading-none text-solar transition hover:bg-[var(--ice-strong)]/25"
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
                            <span className={`pointer-events-none absolute bottom-full z-30 mb-2 flex w-fit flex-col gap-1 whitespace-nowrap rounded-xl border border-border bg-card p-2.5 text-left opacity-0 shadow-lg transition-opacity group-hover:opacity-100 ${ci === 0 ? "left-0" : ci === 6 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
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
                  <Lasso className="flex-1" selected={selMonth ? [selMonth] : []} onSelectedChange={(ids) => setSelMonth(ids.length ? ids[ids.length - 1] : null)} color="var(--ice-strong)" hideChip label={(n) => { const mo = yearData?.months.find((x) => x.month === selMonth); if (!mo) return lang === "id" ? `${n} bulan` : `${n} month${n === 1 ? "" : "s"}`; const met = (mo.days.match(/g/g) || []).length; const close = (mo.days.match(/y/g) || []).length; return lang === "id" ? `${fmtKwh(mo.totalKwh)} kWh hemat · ${met}${close > 0 ? ` (+${close})` : ""} hari tercapai` : `${fmtKwh(mo.totalKwh)} kWh saved · ${met}${close > 0 ? ` (+${close})` : ""} days met`; }}>
                  <div className="grid flex-1 grid-cols-3 grid-rows-4 gap-x-1.5 gap-y-3">
                    {yearData.months.map((mo, mi) => {
                      const met = (mo.days.match(/g/g) || []).length;
                      const close = (mo.days.match(/y/g) || []).length;
                      const pct = yearData.goalKwh > 0 ? Math.round((mo.totalKwh / yearData.goalKwh) * 100) : 0;
                      const isSel = selMonth === mo.month;
                      const col = mi % 3;
                      // Bulan tanpa data: days kosong. Pad sampai penuh sebulan agar kotak kecil tetap terlihat.
                      const dayCells = Array.from({ length: new Date(yearData.year, mi + 1, 0).getDate() }, (_, di) => mo.days[di] ?? ".");
                      return (
                        <div key={mo.month} className="group relative flex">
                          <button
                            type="button"
                            data-lasso-id={mo.month}
                            onClick={() => setSelMonth(isSel ? null : mo.month)}
                            aria-pressed={isSel}
                            aria-label={`${MONTH_LONG[lang][mi]} ${yearData.year}`}
                            className={`flex w-full flex-col justify-center rounded-lg p-2.5 transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${isSel ? "bg-[var(--ice-strong)]/10" : ""}`}
                          >
                            <div className="mb-1 text-center text-[10px] font-semibold text-muted-foreground">{MONTH_SHORT[lang][mi]}</div>
                            <div className="grid grid-cols-7 gap-[3px]">
                              {dayCells.map((c, di) => (
                                <span key={di} className={`mx-auto aspect-square w-[7px] rounded-full ${c === "g" ? "bg-[var(--ice-strong)]" : c === "y" ? "bg-[var(--ice)]" : c === "m" ? "bg-muted-foreground/35" : "bg-muted-foreground/15"}`} />
                              ))}
                            </div>
                          </button>
                          <div className={`animate-tip-pop pointer-events-none absolute bottom-full z-30 mb-1 hidden w-fit whitespace-nowrap rounded-xl border border-border bg-card p-2.5 opacity-0 shadow-lg transition-opacity group-hover:block group-hover:opacity-100 ${col === 0 ? "left-0" : col === 2 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>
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
                  </Lasso>
                )}
              </CardContent>
            </Card>
          <Card>
            <CardHeader className="group relative pb-2" onMouseEnter={(e) => { moveLencanaTip(e); setLencanaTipOpen(true); }} onMouseMove={moveLencanaTip} onMouseLeave={() => setLencanaTipOpen(false)}>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Trophy className="h-4 w-4 text-foreground" />
                {L(lang, "Lencana", "Badges")}
                <span className="ml-auto rounded-full bg-foreground/15 px-2 py-0.5 text-[11px] font-semibold text-foreground dark:text-foreground">
                  {data.badges.length}/{data.badgeCatalog.length}
                </span>
              </CardTitle>
              {createPortal(
              <div ref={lencanaTipRef} style={{ display: lencanaTipOpen ? "block" : "none" }} className="pointer-events-none fixed left-0 top-0 z-50 w-64 rounded-xl border border-border bg-card p-3 shadow-lg">
                <div className="text-xs font-semibold">{L(lang, "Selesaikan semua achievement", "Complete all achievements")}</div>
                <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {L(lang, "Total bonus yang bisa diraih:", "Total bonus you can earn:")} <span className="font-semibold text-foreground">{totalBonusAllDays} {L(lang, "hari gratis", "free days")}</span>
                </div>
                <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {L(lang, "Sudah diraih:", "Already earned:")} <span className="font-semibold text-foreground">{earnedBonusDays} {L(lang, "hari", "days")}</span> · {data.badges.length}/{data.badgeCatalog.length} {L(lang, "lencana", "badges")}
                </div>
              </div>, document.body)}
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-4 gap-3 px-1 py-1">
                {data.badgeCatalog.map((b, bi) => {
                  const earned = data.badges.find((x) => x.code === b.code);
                  const meta = BADGE_META[b.code];
                  const Icon = meta?.icon ?? Sparkles;
                  const [title, desc] = b.label.split(" — ");
                  const lv = earned?.level ?? 0;
                  const famLv = BADGE_LEVELS[b.code];
                  const levelName = lv > 0 ? famLv?.names[lv - 1] : undefined;
                  const isMax = lv > 0 && !!famLv && famLv.thresholds.length > 1 && lv >= famLv.thresholds.length;
                  const maxLv = famLv?.thresholds.length ?? 0;
                  const done = lv > 0 && maxLv > 0 && lv >= maxLv;
                  const color = famLv && famLv.thresholds.length > 1 ? levelColor(maxLv, lv) : famLv?.colors[lv > 0 ? lv - 1 : 0];
                  // Reward yang ditampilkan: belum diraih = reward Lv1, sudah diraih belum mentok = reward Lv berikutnya (selalu naik), mentok = reward level terakhir.
                  const rewardDays = !earned ? famLv?.rewards[0] : done ? (earned.rewardDays ?? famLv?.rewards[lv - 1]) : famLv?.rewards[lv];
                  const prog = badgeProgress(b.code, lv, data, lang);
                  return (
                    <div key={b.code} data-badge-pop className="group relative flex justify-center">
                      <button
                        type="button"
                        aria-label={`${title} — ${desc}`}
                        aria-haspopup="dialog"
                        aria-expanded={openBadge === b.code}
                        onClick={() => setOpenBadge(openBadge === b.code ? null : b.code)}
                        className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"
                      >
                        <span
                          className="relative flex h-16 w-16 items-center justify-center rounded-full"
                          style={earned ? { background: "linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%)", padding: 3 } : { padding: 3 }}
                        >
                          <span className={`flex h-full w-full items-center justify-center rounded-full ${earned ? "bg-card" : "bg-muted"}`}>
                            <Icon className={`h-8 w-8 transition-transform duration-200 group-hover:scale-125 ${isMax ? "opacity-70" : ""} ${earned ? "" : "opacity-45"}`} style={{ color }} />
                          </span>
                          <span className={`absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-card text-white ${earned ? "" : "bg-muted-foreground/50"}`} style={earned ? { background: isMax ? "var(--card)" : "linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%)" } : undefined}>
                            {earned ? (isMax ? <Ban className="h-4 w-4 text-red-600" /> : <span className="text-[10px] font-bold leading-none">{lv}</span>) : <Lock className="h-3 w-3" />}
                          </span>
                        </span>
                      </button>
                      {openBadge === b.code && createPortal(
                        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${levelName ?? title} — ${desc}`} onClick={(e) => { if (e.target === e.currentTarget) setOpenBadge(null); }}>
                          <div className="w-[26rem] max-w-full rounded-3xl border border-border bg-card p-7 text-center shadow-2xl sm:p-8">
                            <div className="relative mx-auto flex h-24 w-24 items-center justify-center rounded-full" style={earned ? { background: "linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%)", padding: 4 } : { padding: 4 }}>
                              <span className={`flex h-full w-full items-center justify-center rounded-full ${earned ? "bg-card" : "bg-muted"}`}>
                                <Icon className={`h-12 w-12 ${isMax ? "opacity-70" : ""} ${earned ? "" : "opacity-60"}`} style={{ color }} />
                              </span>
                              <span className={`absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-card text-white ${earned ? "" : "bg-muted-foreground/50"}`} style={earned ? { background: isMax ? "var(--card)" : "linear-gradient(135deg, #38bdf8 0%, #34d399 50%, #f472b6 100%)" } : undefined}>
                                {earned ? (isMax ? <Ban className="h-4 w-4 text-red-600" /> : <span className="text-[11px] font-bold leading-none">{lv}</span>) : <Lock className="h-3.5 w-3.5" />}
                              </span>
                            </div>
                            <div className="mt-4 text-xl font-bold">{levelName ?? title}</div>
                            <div className="mt-1 text-sm leading-snug text-muted-foreground">{desc}</div>
                            {famLv ? (
                              <div className="mt-3">
                                <div className="flex items-center justify-center gap-1.5">
                                  <span className="text-[11px] font-semibold text-muted-foreground">{L(lang, "Level", "Level")} {lv}/{maxLv}</span>
                                  <span className="inline-flex items-center gap-1" aria-hidden="true">
                                    {famLv.thresholds.map((_, i) => (
                                      <span key={i} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: i < lv ? (famLv.thresholds.length > 1 ? levelColor(maxLv, i + 1) : famLv.colors[i]) : "var(--muted-foreground)", opacity: i < lv ? 1 : 0.3 }} />
                                    ))}
                                  </span>
                                  {done ? <span className="text-[11px] font-semibold text-muted-foreground">{L(lang, "Selesai", "Complete")}</span> : null}
                                </div>
                                {famLv.thresholds.length > 1 ? (
                                  <div className="mt-1 text-[11px] text-muted-foreground">{L(lang, "Reward per level: ", "Reward per level: ")}{famLv.rewards.join(" → ")}</div>
                                ) : null}
                              </div>
                            ) : null}
                            {earned ? (
                              <div className="mt-3 inline-flex items-center gap-1 rounded-full bg-foreground/15 px-2.5 py-1 text-[11px] font-semibold text-foreground dark:text-foreground">
                                <Check className="h-3 w-3" />{L(lang, "diraih", "earned")} {fmtDate(earned.unlockedAt)}
                              </div>
                            ) : meta?.hint ? (
                              <div className="mt-2 text-xs leading-snug text-muted-foreground">{L(lang, meta.hint.id, meta.hint.en)}</div>
                            ) : null}
                            {prog && (
                              <div className="mt-3">
                                <Meter pct={prog.pct} color="var(--ice-strong)" height={5} />
                                <div className="mt-1 text-[11px] text-muted-foreground">{prog.label}</div>
                              </div>
                            )}
                            {rewardDays ? (
                              <div className="mt-3 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                                <CalendarDays className="h-3 w-3" />+{rewardDays} {L(lang, "hari", "days")}
                              </div>
                            ) : null}
                            <Button className="mt-5 h-11 w-full" onClick={() => setOpenBadge(null)}>{L(lang, "Tutup", "Close")}</Button>
                          </div>
                        </div>,
                        document.body,
                      )}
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
      {unlock && createPortal(
        // Portal ke body: fixed di dalam <main class="fade-up"> (transform persisten) hanya menutup main,
        // sidebar/topbar tidak ikut ter-blur. Di body, overlay menutup viewport penuh.
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`${L(lang, "Lencana diraih!", "Badge earned!")} ${unlockName ?? ""}`} onClick={(e) => { if (e.target === e.currentTarget) setUnlocks((u) => u.slice(1)); }}>
          <div className="badge-pop w-[26rem] max-w-full rounded-3xl border border-border bg-card p-7 text-center shadow-2xl sm:p-8">
            <div className="relative mx-auto flex h-24 w-24 items-center justify-center rounded-full text-white" style={{ backgroundColor: unlockColor ?? "var(--foreground)" }}>
              <UnlockIcon className={`h-12 w-12 ${unlockIsMax ? "opacity-70" : unlockAnim ?? ""}`} />
              {unlockIsMax ? (
                <span className="absolute -bottom-0.5 -right-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-card bg-card"><Ban className="h-4 w-4 text-red-600" /></span>
              ) : null}
            </div>
            <div className="mt-4 text-xl font-bold">{L(lang, "Lencana diraih!", "Badge earned!")}</div>
            <div className="mt-1 text-base font-semibold">{unlockName}{unlockFam && unlockMax > 1 ? <span className="text-muted-foreground"> · {L(lang, "Level", "Level")} {unlock.level}/{unlockMax}</span> : null}</div>
            {unlockDesc ? <div className="mt-1.5 text-sm leading-snug text-muted-foreground">{unlockDesc}</div> : null}
            {unlock.rewardDays > 0 ? (
              <div className="mt-4 rounded-xl bg-emerald-500/15 px-3 py-3.5 text-base font-semibold text-emerald-700 dark:text-emerald-400">
                <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4" />+{unlock.rewardDays} {L(lang, "hari masa aktif", "days of active time")}</span>
                <div className="mt-0.5 text-xs font-normal">{L(lang, "Masa aktif perangkatmu diperpanjang.", "Your device access has been extended.")}</div>
              </div>
            ) : null}
            {unlocks.length > 1 ? <div className="mt-2 text-[11px] text-muted-foreground">1 / {unlocks.length}</div> : null}
            <Button className="mt-5 h-11 w-full" onClick={() => setUnlocks((u) => u.slice(1))}>{unlocks.length > 1 ? L(lang, "Lanjut", "Next") : L(lang, "Hebat!", "Great!")}</Button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// C2 — Grup perangkat
// ------------------------------------------------------------------
type GroupRow = { id: string; name: string; members: number; imageUrl?: string | null };
type StatKey = "pv" | "load" | "grid" | "hemat" | "hematRp";
type GroupDay = { day: string; pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; hematKwh: number };
const DEVICE_COLORS = ["#facc15", "#38bdf8", "#34d399", "#a78bfa", "#fb7185", "#f472b6", "#2dd4bf", "#fb923c"];
type GroupDash = {
  group: { id: string; name: string };
  totals: { pvTodayKwh: number; loadTodayKwh: number; battChargeTodayKwh: number; battDischargeTodayKwh: number; gridTodayKwh: number; hematTodayKwh: number; hematMonthKwh: number; pvMonthKwh: number; pvPrevMonthKwh: number; loadMonthKwh: number; loadPrevMonthKwh: number; hematPrevMonthKwh: number; gridMonthKwh: number; gridPrevMonthKwh: number; socAvg: number | null; online: number; offline: number };
  devices: { deviceId: string; name: string; status: string; today: { pvKwh: number; loadKwh: number; hematKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number }; monthHematKwh: number; prevMonthHematKwh?: number; soc: number }[];
  series7: GroupDay[];
  seriesByDevice?: { deviceId: string; name: string; days: GroupDay[] }[];
  seriesMtd?: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; gridImportKwh: number }[];
};

export function GroupsView({ lang }: { lang: Lang }) {
  const { devices, session, bumpRefresh, setSelectedDeviceId, setView } = useStore();
  const visible = devices.filter((d) => session?.role === "admin" || d.owner?.id === session?.id);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [name, setName] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [dash, setDash] = useState<GroupDash | null>(null);
  const [addDev, setAddDev] = useState("none");
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showAddDev, setShowAddDev] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [menuGroupId, setMenuGroupId] = useState<string | null>(null);
  const [menuDevId, setMenuDevId] = useState<string | null>(null);
  const [imgGroup, setImgGroup] = useState<{ id: string; name: string } | null>(null);
  const [imgDraft, setImgDraft] = useState("");
  const [devicesClosed, setDevicesClosed] = useState(false);
  const [groupMin, setGroupMin] = useState(false);
  const groupsRowRef = useRef<HTMLDivElement>(null);
  const [showGroupIsland, setShowGroupIsland] = useState(false);
  useEffect(() => {
    const onScroll = () => setShowGroupIsland(window.scrollY > 80);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  const [ratesByUser, setRatesByUser] = useState<Record<string, number>>({});
  const [selStat, setSelStat] = useState<StatKey>("pv");
  const [chartMonth, setChartMonth] = useState(() => monthsBack(1)[0]);

  const load = useCallback(() => {
    pbGet<{ groups: GroupRow[] }>("/api/groups").then((d) => {
      setGroups(d.groups);
      setActive((a) => (a && d.groups.some((g) => g.id === a) ? a : d.groups[0]?.id ?? null));
    }).catch(() => setGroups([]));
  }, []);
  useEffect(load, [load]);
  const loadDash = useCallback(() => {
    if (!active) { setDash(null); return; }
    pbGet<GroupDash>(`/api/groups/dashboard?groupId=${active}&month=${chartMonth}`).then(setDash).catch(() => setDash(null));
  }, [active, chartMonth]);
  useEffect(loadDash, [loadDash]);
  useEffect(() => {
    // Tarif per pemilik untuk total hemat rupiah gabungan; gagal muat -> fallback tarif sesi.
    pbGet<{ users?: Array<{ id: string; rateRpPerKwh: number }> }>("/api/meta")
      .then((m) => { const map: Record<string, number> = {}; for (const u of m.users ?? []) if (u.rateRpPerKwh) map[u.id] = u.rateRpPerKwh; setRatesByUser(map); })
      .catch(() => {});
  }, []);

  const act = async (body: Record<string, unknown>, ok: string) => {
    try { await pbPost("/api/groups", body); toast.success(ok); load(); loadDash(); bumpRefresh(); return true; }
    catch (e) { toast.error((e as { data?: { error?: string } }).data?.error ?? "Gagal"); return false; }
  };
  const createGroup = async () => {
    if (!name.trim()) return;
    await act({ action: "create", name }, L(lang, "Grup dibuat", "Group created"));
    setName(""); setShowNewGroup(false);
  };
  const saveGroupImage = async () => {
    if (!imgGroup) return false;
    const ok = await act({ action: "set-image", groupId: imgGroup.id, imageUrl: imgDraft.trim() }, L(lang, "Gambar grup diperbarui", "Group image updated"));
    if (ok) setImgGroup(null);
    return ok;
  };
  // Total hemat rupiah gabungan: hemat tiap perangkat dikali tarif pemiliknya, lalu dijumlahkan.
  const rateOf = (deviceId: string) => {
    const vd = visible.find((x) => x.id === deviceId);
    return (vd?.owner?.id && ratesByUser[vd.owner.id]) || session?.rateRpPerKwh || 1444.7;
  };
  const hematMonthRp = dash ? dash.devices.reduce((sum, d) => sum + d.monthHematKwh * rateOf(d.deviceId), 0) : 0;
  const hematPrevRp = dash ? dash.devices.reduce((sum, d) => sum + (d.prevMonthHematKwh ?? 0) * rateOf(d.deviceId), 0) : 0;
  const pickMetric = (s: GroupDay, k: StatKey, rate: number) => k === "pv" ? s.pvKwh : k === "load" ? s.loadKwh : k === "grid" ? s.gridImportKwh : k === "hematRp" ? s.hematKwh * rate : s.hematKwh;
  const prevMonthIdx = chartMonth.slice(5, 7) === "01" ? 11 : Number(chartMonth.slice(5, 7)) - 2;
  const cmpCards = dash ? [
    { key: "pv" as StatKey, label: "PV", tone: "#eab308", now: dash.totals.pvMonthKwh, prev: dash.totals.pvPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.pvKwh) },
    { key: "load" as StatKey, label: L(lang, "Beban", "Load"), tone: "var(--grid)", now: dash.totals.loadMonthKwh, prev: dash.totals.loadPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.loadKwh) },
    { key: "grid" as StatKey, label: L(lang, "Impor PLN", "Grid import"), tone: "#38bdf8", now: dash.totals.gridMonthKwh, prev: dash.totals.gridPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.gridImportKwh) },
    { key: "hemat" as StatKey, label: L(lang, "Hemat", "Savings"), tone: "var(--tosca)", now: dash.totals.hematMonthKwh, prev: dash.totals.hematPrevMonthKwh, spark: (dash.seriesMtd ?? []).map((s) => s.hematKwh) },
    { key: "hematRp" as StatKey, label: L(lang, "Hemat (Rp)", "Savings (Rp)"), tone: "#22c55e", now: hematMonthRp, prev: hematPrevRp, spark: (dash.seriesMtd ?? []).map((s) => s.hematKwh) },
  ] : [];
  const selLabel = cmpCards.find((c) => c.key === selStat)?.label ?? "";
  const chartMonthLabel = new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { month: "long", year: "numeric" }).format(new Date(chartMonth + "-02T00:00:00Z"));
  const pctChip = (nowV: number, prevV: number) => {
    const v = prevV > 0 ? ((nowV - prevV) / prevV) * 100 : null;
    if (v === null)
      return <span className="inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-muted-foreground">-</span>;
    const up = v >= 0;
    return (
      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-card/60 px-2.5 py-0.5 text-[12px] font-semibold ${up ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
        <span className="text-[9px] leading-none">{up ? "▲" : "▼"}</span>{Math.abs(v).toFixed(0)}%
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {showGroupIsland && !devicesClosed && groups.length > 0 && (
        <div className="fade-up pointer-events-none fixed inset-x-0 top-[calc(var(--stick-offset,72px)+8px)] z-50 flex justify-center">
          <div className="pointer-events-auto flex max-w-[92vw] items-center gap-1 overflow-x-auto rounded-full border border-border bg-card/85 p-1 shadow-lg backdrop-blur-md [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {groups.map((g) => (
              <button key={g.id} type="button" aria-pressed={active === g.id} onClick={() => { if (active === g.id) setGroupMin(!groupMin); else { setActive(g.id); setGroupMin(false); } }} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${active === g.id ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>{g.name}</button>
            ))}
            <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
            <button type="button" onClick={() => setShowAddDev(true)} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-[13px] font-medium transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]"><Plus className="h-3.5 w-3.5" />{L(lang, "Tambah perangkat", "Add device")}</button>
          </div>
        </div>
      )}
      {/* Baris grup: kartu bergambar rumah + kartu grup baru, scroll menyamping bila melebihi lebar. */}
      <div>
        {!devicesClosed && (<>
        <div ref={groupsRowRef} className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {groups.map((g) => (
            <div key={g.id} role="button" tabIndex={0} aria-pressed={active === g.id} aria-expanded={active === g.id ? !groupMin : undefined} aria-label={g.name}
              title={active === g.id ? (groupMin ? L(lang, "Klik untuk membuka perangkat", "Click to show devices") : L(lang, "Klik lagi untuk menutup perangkat", "Click again to hide devices")) : L(lang, "Buka perangkat grup ini", "Show this group's devices")}
              onClick={() => { setMenuGroupId(null); if (active === g.id) setGroupMin(!groupMin); else { setActive(g.id); setGroupMin(false); } }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (active === g.id) setGroupMin(!groupMin); else { setActive(g.id); setGroupMin(false); } } }}
              className="group relative aspect-[4/3] w-[260px] shrink-0 cursor-pointer overflow-hidden rounded-[12px] text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] sm:w-[300px]"
              style={{ background: "#005bab" }}>
              <img src={g.imageUrl || "/flow/house.png"} alt="" className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 pt-10">
                <span className="block truncate text-sm font-semibold text-white">{g.name}</span>
                <span className="block text-[11px] text-white/75">{g.members} {L(lang, "perangkat", "devices")}</span>
              </span>
              <button type="button" aria-label={L(lang, "Opsi grup", "Group options")} aria-haspopup="menu" aria-expanded={menuGroupId === g.id}
                onClick={(e) => { e.stopPropagation(); setMenuGroupId(menuGroupId === g.id ? null : g.id); }}
                className="absolute right-2 top-2 z-20 grid h-8 w-8 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {menuGroupId === g.id && (
                <div role="menu" className="absolute right-2 top-11 z-20 w-44 rounded-xl border border-border bg-card/80 p-1 text-foreground shadow-xl backdrop-blur-md" onClick={(e) => e.stopPropagation()}>
                  <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-muted"
                    onClick={() => { setMenuGroupId(null); setImgGroup({ id: g.id, name: g.name }); setImgDraft(g.imageUrl ?? ""); }}>
                    <ImagePlus className="h-4 w-4" />{L(lang, "Ganti gambar", "Change image")}
                  </button>
                  <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-destructive hover:bg-destructive/10"
                    onClick={() => { setMenuGroupId(null); setDeleteTarget({ id: g.id, name: g.name }); setShowDeleteConfirm(true); }}>
                    <Trash2 className="h-4 w-4" />{L(lang, "Hapus grup", "Delete group")}
                  </button>
                </div>
              )}
            </div>
          ))}
          <button type="button" onClick={() => setShowNewGroup(true)}
            className="flex aspect-[4/3] w-[260px] shrink-0 flex-col items-center justify-center gap-1 rounded-[12px] border-2 border-dashed border-border text-muted-foreground transition hover:border-foreground/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] sm:w-[300px]">
            <Plus className="h-6 w-6" />
            <span className="text-sm font-medium">{L(lang, "grup baru", "new group")}</span>
          </button>
        </div>
        {groups.length === 0 && !showNewGroup && (
          <p className="mt-2 text-xs text-muted-foreground">{L(lang, "Belum ada grup — buat satu untuk menggabungkan banyak inverter.", "No groups yet — create one to combine inverters.")}</p>
        )}
        </>)}
      </div>

      {dash && (
        <>
          {/* Baris perangkat grup: kartu tegak bergambar perangkat + kartu tambah perangkat. Disembunyikan saat penutup aktif; statistik dan grafik tetap tampil. */}
          {!devicesClosed && !groupMin && (<>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {dash.devices.map((d) => {
              const vd = visible.find((x) => x.id === d.deviceId);
              return (
                <div key={d.deviceId} aria-label={d.name}
                  className="group relative flex aspect-[3/4] flex-col overflow-hidden rounded-[12px] border border-border bg-card text-left transition hover:border-foreground/40">
                  <div className="relative flex-1 overflow-hidden" style={{ background: vd?.imageUrl ? "#111111" : "#1e293b" }}>
                    {vd?.imageUrl ? (
                      <img src={vd.imageUrl} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full items-center justify-center">
                        <Zap className={`h-10 w-10 text-white/60 ${d.status === "online" ? "" : "opacity-50"}`} />
                      </div>
                    )}
                    <button type="button" aria-label={L(lang, "Opsi perangkat", "Device options")} aria-haspopup="menu" aria-expanded={menuDevId === d.deviceId}
                      onClick={(e) => { e.stopPropagation(); setMenuDevId((m) => (m === d.deviceId ? null : d.deviceId)); }}
                      className="absolute right-2 top-2 z-10 grid h-7 w-7 place-items-center rounded-full bg-black/55 text-white transition hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    {menuDevId === d.deviceId && (
                      <div role="menu" className="absolute right-2 top-11 z-20 w-44 rounded-xl border border-border bg-card/80 p-1 text-foreground shadow-xl backdrop-blur-md">
                        <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-muted"
                          onClick={() => { setMenuDevId(null); setSelectedDeviceId(d.deviceId); setView("dashboard"); }}>
                          <Eye className="h-4 w-4" />{L(lang, "Lihat data", "View data")}
                        </button>
                        <button type="button" role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-destructive hover:bg-destructive/10"
                          onClick={() => { setMenuDevId(null); act({ action: "remove-device", groupId: dash.group.id, deviceId: d.deviceId }, L(lang, "Dikeluarkan dari grup", "Removed")); }}>
                          <Trash2 className="h-4 w-4" />{L(lang, "Hapus dari grup", "Remove from group")}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="border-t border-border bg-card p-3 text-foreground">
                    <div className="flex items-center gap-1.5">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${d.status === "online" ? "bg-emerald-400" : "bg-muted-foreground/40"}`} />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={d.name}>{d.name}</span>
                      {vd?.owner?.name && <span className="max-w-[5rem] shrink-0 truncate text-[10px] font-medium capitalize text-muted-foreground">{vd.owner.name}</span>}
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground" title={vd?.location ?? undefined}>{vd?.location ?? "-"}</div>
                    <div className="mt-0.5 truncate text-[10px] text-muted-foreground">PV {fmtKwh(d.today.pvKwh)} kWh · {L(lang, "hemat bkn", "mo. savings")} {fmtKwh(d.monthHematKwh)} kWh</div>
                  </div>
                </div>
              );
            })}
            <button type="button" onClick={() => setShowAddDev(true)}
              className="flex aspect-[3/4] flex-col items-center justify-center gap-1 rounded-[12px] border-2 border-dashed border-border text-muted-foreground transition hover:border-foreground/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)]">
              <Plus className="h-6 w-6" />
              <span className="px-2 text-center text-sm font-medium">{L(lang, "tambah baru", "add new")}</span>
            </button>
          </div>
          </>)}

      {/* Bar kontrol atas: menu pemilih grup di kiri, penutup perangkat + pemilih bulan di kanan. */}
      <div className="mt-4 mb-3 flex flex-wrap items-center gap-2">
        <Select value={active ?? ""} onValueChange={setActive}>
          <SelectTrigger className="h-9 w-56 rounded-full text-sm"><SelectValue placeholder={L(lang, "Pilih grup", "Select group")} /></SelectTrigger>
          <SelectContent>
            {groups.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-2">
          <Select value={chartMonth} onValueChange={setChartMonth}>
            <SelectTrigger className="h-9 w-44 rounded-full text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              {monthsBack(13).map((m) => (
                <SelectItem key={m} value={m}>
                  {new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { month: "long", year: "numeric" }).format(new Date(m + "-02T00:00:00Z"))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
            {cmpCards.map((c) => { const active = selStat === c.key; const isRp = c.key === "hematRp"; return (
              <button key={c.key} type="button" aria-pressed={active} onClick={() => setSelStat(c.key)}
                className={`pb-card group relative overflow-hidden p-5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ice-strong)] ${active ? "ring-1 ring-energy/50" : ""}`}>
                <div className="pointer-events-none absolute right-5 top-5 opacity-90 transition-opacity group-hover:opacity-100" aria-hidden>
                  <Sparkline data={c.spark} color={c.tone} width={96} height={44} />
                </div>
                <div className="relative z-10 flex items-center gap-1.5 text-[13px] font-semibold leading-none text-muted-foreground">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c.tone }} />{c.label}
                </div>
                <div className="stat-num relative z-10 mt-3 flex items-baseline gap-2 whitespace-nowrap font-bold leading-none tracking-tight text-[40px]" style={{ color: isRp ? "#22c55e" : "var(--foreground)" }}>
                  {isRp ? <><span className="text-[16px] font-bold leading-none text-muted-foreground">Rp</span>{fmtRp(c.now).replace(/^Rp /, "")}</> : <>{fmtKwh(c.now)}<span className="text-[14px] font-normal text-muted-foreground">kWh</span></>}
                </div>
                <div className="relative z-10 mt-2.5 flex items-center justify-between gap-3">
                  <div className="text-[13px] text-muted-foreground">{L(lang, "vs", "vs")} {isRp ? fmtRp(c.prev) : `${fmtKwh(c.prev)} kWh`} · {MONTH_SHORT[lang][prevMonthIdx]}</div>
                  {pctChip(c.now, c.prev)}
                </div>
              </button>
            ); })}
          </div>

          <Card>
            <CardHeader className="pb-0"><CardTitle className="text-sm">{selLabel} — {chartMonthLabel} {L(lang, "per inverter", "per inverter")}</CardTitle></CardHeader>
            <CardContent>
              <Plot layout={{ barmode: "group" }} data={dash.devices.map((d, di) => { const days = dash.seriesByDevice?.find((s) => s.deviceId === d.deviceId)?.days ?? []; const rate = rateOf(d.deviceId); const total = days.reduce((a, s) => a + pickMetric(s, selStat, rate), 0); const dayFmt = new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { day: "numeric", month: "long", year: "numeric" }); const isRp = selStat === "hematRp"; return { x: days.map((s) => String(Number(s.day.slice(8)))), y: days.map((s) => pickMetric(s, selStat, rate)), text: days.map((s) => dayFmt.format(new Date(`${s.day}T12:00:00`))), textposition: "none", hovertemplate: isRp ? `%{text}<br>${d.name}: Rp %{y:.0f}<extra></extra>` : `%{text}<br>${d.name}: %{y:.1f} kWh<extra></extra>`, name: isRp ? `${d.name} · ${fmtRp(total)}` : `${d.name} · ${fmtKwh(total)} kWh`, type: "bar", marker: { color: DEVICE_COLORS[di % DEVICE_COLORS.length], opacity: 0.9 } }; })} height={260} />
            </CardContent>
          </Card>
        </>
      )}

      {/* Popup card tambah grup: klik area luar, Batal, atau Escape untuk menutup. */}
      {showNewGroup && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L(lang, "Grup baru", "New group")}
          onClick={(e) => { if (e.target === e.currentTarget) { setShowNewGroup(false); setName(""); } }}>
          <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
            <h3 className="text-base font-bold">{L(lang, "Grup baru", "New group")}</h3>
            <p className="mt-1 text-xs leading-snug text-muted-foreground">{L(lang, "Gabungkan beberapa inverter dalam satu grup untuk melihat totalnya bersama.", "Combine several inverters into one group to see their combined totals.")}</p>
            <Input autoFocus className="mt-4 h-11 rounded-xl" placeholder={L(lang, "Nama grup baru", "New group name")} value={name} onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") createGroup(); if (e.key === "Escape") { setShowNewGroup(false); setName(""); } }} />
            <div className="mt-4 flex gap-2">
              <Button variant="outline" className="h-10 flex-1 rounded-xl" onClick={() => { setShowNewGroup(false); setName(""); }}>{L(lang, "Batal", "Cancel")}</Button>
              <Button className="h-10 flex-1 rounded-xl" disabled={!name.trim()} onClick={createGroup}>
                <Plus className="h-3.5 w-3.5" /> {L(lang, "Buat", "Create")}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Popup card tambah perangkat ke grup aktif. */}
      {dash && showAddDev && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L(lang, "Tambahkan perangkat", "Add device")}
          onClick={(e) => { if (e.target === e.currentTarget) { setShowAddDev(false); setAddDev("none"); } }}>
          <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
            <h3 className="text-base font-bold">{L(lang, "Tambahkan perangkat", "Add device")}</h3>
            <p className="mt-1 truncate text-xs leading-snug text-muted-foreground">{dash.group.name}</p>
            <div className="mt-4">
              <Select value={addDev} onValueChange={setAddDev}>
                <SelectTrigger className="h-11 w-full rounded-xl text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{L(lang, "Pilih perangkat…", "Pick a device…")}</SelectItem>
                  {visible.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="mt-4 flex gap-2">
              <Button variant="outline" className="h-10 flex-1 rounded-xl" onClick={() => { setShowAddDev(false); setAddDev("none"); }}>{L(lang, "Batal", "Cancel")}</Button>
              <Button className="h-10 flex-1 rounded-xl" disabled={addDev === "none"}
                onClick={async () => { await act({ action: "add-device", groupId: dash.group.id, deviceId: addDev }, L(lang, "Ditambahkan", "Added")); setAddDev("none"); setShowAddDev(false); }}>
                <Plus className="h-3.5 w-3.5" /> {L(lang, "Masukkan ke grup", "Add to group")}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Popup card ganti gambar grup: preview langsung berubah mengikuti URL, kosongkan untuk kembali ke gambar rumah bawaan. */}
      {imgGroup && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L(lang, "Ganti gambar grup", "Change group image")}
          onClick={(e) => { if (e.target === e.currentTarget) setImgGroup(null); }}>
          <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
            <h3 className="text-base font-bold">{L(lang, "Ganti gambar grup", "Change group image")}</h3>
            <p className="mt-1 truncate text-xs leading-snug text-muted-foreground">{imgGroup.name}</p>
            <div className="mt-4 overflow-hidden rounded-[12px] border border-border" style={{ background: "#005bab" }}>
              {imgDraft.trim() ? (
                <img src={imgDraft.trim()} alt="" className="h-36 w-full object-cover" />
              ) : (
                <div className="grid h-36 w-full place-items-center" aria-hidden>
                  <ImagePlus className="h-10 w-10 text-white/70" />
                </div>
              )}
            </div>
            <Input autoFocus className="mt-3 h-11 rounded-xl" placeholder={L(lang, "URL gambar (kosongkan untuk gambar bawaan)", "Image URL (leave empty for the default image)")} value={imgDraft} onChange={(e) => setImgDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") saveGroupImage(); if (e.key === "Escape") setImgGroup(null); }} />
            <div className="mt-4 flex gap-2">
              <Button variant="outline" className="h-10 flex-1 rounded-xl" onClick={() => setImgGroup(null)}>{L(lang, "Batal", "Cancel")}</Button>
              <ActionButton size="lg" className="flex-1" icon={<Save className="h-4 w-4" />} labels={{ pending: L(lang, "Menyimpan", "Saving"), success: L(lang, "Tersimpan", "Saved"), error: L(lang, "Coba lagi", "Try again") }} action={async () => { if (await saveGroupImage() === false) throw new Error("save failed"); }}>{L(lang, "Simpan", "Save")}</ActionButton>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Konfirmasi hapus grup: cegah terhapus sekali klik tanpa sengaja. */}
      {deleteTarget && showDeleteConfirm && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={L(lang, "Hapus grup", "Delete group")}
          onClick={(e) => { if (e.target === e.currentTarget) { setShowDeleteConfirm(false); setDeleteTarget(null); } }}>
          <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
            <h3 className="text-base font-bold">{L(lang, "Hapus grup ini?", "Delete this group?")}</h3>
            <p className="mt-1 text-xs leading-snug text-muted-foreground">
              {L(lang, `Grup "${deleteTarget.name}" akan dihapus beserta keanggotaan perangkatnya. Perangkatnya sendiri tidak terhapus. Tindakan ini tidak bisa dibatalkan.`, `Group "${deleteTarget.name}" will be deleted along with its device memberships. The devices themselves are not deleted. This cannot be undone.`)}
            </p>
            <div className="mt-4 flex gap-2">
              <Button variant="outline" className="h-10 flex-1 rounded-xl" onClick={() => { setShowDeleteConfirm(false); setDeleteTarget(null); }}>{L(lang, "Batal", "Cancel")}</Button>
              <Button variant="destructive" className="h-10 flex-1 rounded-xl"
                onClick={async () => { const gid = deleteTarget.id; setShowDeleteConfirm(false); setDeleteTarget(null); await act({ action: "delete", groupId: gid }, L(lang, "Grup dihapus", "Group deleted")); }}>
                <Trash2 className="h-3.5 w-3.5" /> {L(lang, "Hapus grup", "Delete group")}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// C1 + C3 + C4 + B3 — API & Integrasi, dirender di tab Pengaturan (settings.tsx)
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
