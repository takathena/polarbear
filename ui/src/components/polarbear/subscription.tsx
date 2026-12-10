"use client";
// Subscription view — ring, plan info, expired banner (402 explainer)
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Info, Check, ArrowUpRight } from "lucide-react";
import { BADGE_LEVELS } from "./features";
import { placeTip, paintTip, TIP_BG_LIGHT, TIP_BG_DARK, TIP_INK } from "./plotly";
import { useStore } from "@/lib/store";
import { t, type DictKey } from "@/lib/i18n";
import { pbGet, getAchievements, fmtDate, daysUntil, fmtInt, fmtRp, type Lang, type PlanRow } from "@/lib/pb";

// Tier rank menurut durasi paket (hari) — warna solid + medali, sama seperti kartu di dashboard.
const RANK_TIERS = [
  { maxDays: 31, id: "Biru", en: "Blue", bg: "#075985", border: "#38bdf8", accent: "#7dd3fc", medal: "/rank/medal4.png" },
  { maxDays: 183, id: "Ungu", en: "Purple", bg: "#4c1d95", border: "#a78bfa", accent: "#ddd6fe", medal: "/rank/medal6.png" },
  { maxDays: 366, id: "Emas", en: "Gold", bg: "#854d0e", border: "#facc15", accent: "#fde68a", medal: "/rank/medal5.png" },
  { maxDays: 1096, id: "Merah", en: "Red", bg: "#991b1b", border: "#f87171", accent: "#fecaca", medal: "/rank/medal3.png" },
  { maxDays: Infinity, id: "Hitam", en: "Black", bg: "#0b0b0d", border: "#e5e7eb", accent: "#f9fafb", medal: "/rank/medal2.png" },
];
const tierOfPlan = (days: number) => RANK_TIERS.find((t) => days <= t.maxDays) ?? RANK_TIERS[0];

// Sunburst rincian masa aktif (gaya Plotly branchvalues, SVG manual tanpa library):
// ring dalam = kategori (paket/bonus/admin), ring luar = bonus per lencana.
type SunSlice = { d: string; color: string; title: string; label?: { x: number; y: number; text: string } };
const SUN_C = 160, SUN_R0 = 54, SUN_R1 = 106, SUN_R2 = 156;
function sunPolar(r: number, a: number): [number, number] { return [SUN_C + Math.cos(a) * r, SUN_C + Math.sin(a) * r]; }
function sunAnnulus(rO: number, rI: number, a0: number, a1: number): string[] {
  const span = a1 - a0;
  if (span >= Math.PI * 2 - 1e-6) { const m = a0 + Math.PI; return [...sunAnnulus(rO, rI, a0, m), ...sunAnnulus(rO, rI, m, a1)]; }
  const [x0, y0] = sunPolar(rO, a0), [x1, y1] = sunPolar(rO, a1), [x2, y2] = sunPolar(rI, a1), [x3, y3] = sunPolar(rI, a0);
  const large = span > Math.PI ? 1 : 0;
  return [`M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rO} ${rO} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rI} ${rI} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`];
}
function sunLabel(rMid: number, a0: number, a1: number, text: string) {
  if ((a1 - a0) * rMid < text.length * 5.2 + 10) return undefined;
  const [x, y] = sunPolar(rMid, (a0 + a1) / 2);
  return { x, y, text };
}
function withAlpha(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
// Plotly lazy dari CDN (hanya view Langganan). Promise di-cache module-level supaya tidak dobel unduh saat remount.
let plotlyPromise: Promise<unknown> | null = null;
function loadPlotly(): Promise<unknown> {
  const w = window as unknown as { Plotly?: unknown };
  if (w.Plotly) return Promise.resolve(w.Plotly);
  if (!plotlyPromise) {
    plotlyPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.plot.ly/plotly-2.35.2.min.js";
      s.async = true;
      s.onload = () => resolve(w.Plotly);
      s.onerror = () => { plotlyPromise = null; reject(new Error("Plotly CDN load failed")); };
      document.head.appendChild(s);
    });
  }
  return plotlyPromise;
}
// Parse script Plotly (3,6MB) itu long task ratusan ms; jalankan saat browser idle supaya tidak menyumbat buka section.
function scheduleIdle(fn: () => void): () => void {
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(fn, { timeout: 3000 });
    return () => w.cancelIdleCallback?.(id);
  }
  const t = setTimeout(fn, 800);
  return () => clearTimeout(t);
}

// Heatmap request per hari (52 minggu), skala hijau ala grafik kontribusi GitHub
// supaya aktivitas kebaca sekilas. Target/hari = persentil 90 hari terlengkap;
// level 1-4 berdasarkan rasio terhadap target, hari penuh = level 4.
type ActivityDay = { day: string; requests?: number };

function dateKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function RequestHeatmap({ lang, days, highlightMonth }: { lang: Lang; days: ActivityDay[] | null; highlightMonth?: string | null }) {
  const unsupported = days !== null && days.length > 0 && days.every((d) => d.requests === undefined);
  const { map, expected } = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of days ?? []) if (typeof d.requests === "number") m.set(d.day, d.requests);
    const todayKey = dateKey(new Date());
    const counts = [...m.entries()]
      .filter(([day]) => day !== todayKey)
      .map(([, v]) => v)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    const exp = counts.length ? counts[Math.floor(0.9 * (counts.length - 1))] : 0;
    return { map: m, expected: exp };
  }, [days]);

  const stats = useMemo(() => {
    const entries = [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    const total = entries.reduce((s, [, v]) => s + v, 0);
    const active = entries.filter(([, v]) => v > 0);
    const first = active[0]?.[0];
    const todayKey = dateKey(new Date());
    const below = first && expected > 0
      ? entries.filter(([day, v]) => day >= first && day < todayKey && v < expected).length
      : 0;
    return { total, activeDays: active.length, below };
  }, [map, expected]);

  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - 363);
  start.setDate(start.getDate() - start.getDay()); // mundur ke Minggu
  const weeks: (Date | null)[][] = [];
  for (let w = 0; w < 53; w++) {
    const col: (Date | null)[] = [];
    for (let dow = 0; dow < 7; dow++) {
      const d = new Date(start);
      d.setDate(start.getDate() + w * 7 + dow);
      col.push(d <= today ? d : null);
    }
    if (col.every((c) => c === null)) break;
    weeks.push(col);
  }
  let prevMonth = -1;
  const monthLabels = weeks.map((col) => {
    const first = col.find(Boolean);
    if (!first || first.getMonth() === prevMonth) return "";
    prevMonth = first.getMonth();
    return new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { month: "short" }).format(first);
  });

  const levelBg = (req: number) => {
    if (req <= 0 || expected <= 0) return "var(--heat-0)";
    const level = req < expected * 0.5 ? 1 : req < expected * 0.75 ? 2 : req < expected ? 3 : 4;
    return `var(--heat-${level})`;
  };

  // ponytail: Plotly heatmap (library yang sama, sudah dimuat lazy oleh SubscriptionView) menggantikan grid DOM 371 sel.
  // Fallback: grid DOM lama tetap tampil bila CDN Plotly gagal.
  const heatRef = useRef<HTMLDivElement | null>(null);
  const heatTipRef = useRef<HTMLDivElement | null>(null);
  const [heatTipMounted, setHeatTipMounted] = useState(false);
  useEffect(() => { setHeatTipMounted(true); }, []);
  const [heatPlotOk, setHeatPlotOk] = useState(false);
  useEffect(() => {
    let alive = true;
    const cancel = scheduleIdle(() => { if (alive) loadPlotly().then(() => { if (alive) setHeatPlotOk(true); }).catch(() => { /* fallback grid DOM */ }); });
    return () => { alive = false; cancel(); };
  }, []);
  // Bubble heatmap: format tanggal hari bulan tahun lengkap, lalu nilai (sama seperti bubble grafik lain).
  const fmtHeatDate = (key: string) => new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" }).format(new Date(`${key}T12:00:00`));

  const heatRows = useMemo(() => {
    const rows: Array<Array<number | null>> = Array.from({ length: 7 }, () => []);
    const texts: string[][] = Array.from({ length: 7 }, () => []);
    const todayKey = dateKey(new Date());
    for (const col of weeks) {
      for (let di = 0; di < 7; di++) {
        const d = col[di];
        if (!d) { rows[di].push(null); texts[di].push(""); continue; }
        const key = dateKey(d);
        const req = map.get(key) ?? 0;
        rows[di].push(req);
        texts[di].push(`${fmtHeatDate(key)}: ${fmtInt(req)} request` + (key === todayKey ? (lang === "id" ? " (hari ini)" : " (today)") : "") + (req > 0 && req < expected ? (lang === "id" ? " · di bawah target" : " · below target") : ""));
      }
    }
    return { rows, texts };
  }, [weeks, map, expected, lang]);
  const heatKey = heatRows.rows.map((r) => r.map((v) => v ?? -1).join(",")).join(";");
  useEffect(() => {
    const el = heatRef.current;
    const P = (window as unknown as { Plotly?: { newPlot: (el: HTMLElement, data: unknown[], layout: unknown, config: unknown) => void; purge: (el: HTMLElement) => void } }).Plotly;
    if (!heatPlotOk || !el || !P || expected === 0) return;
    const token = (n: string, fb: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb;
    const heatCols = [0, 1, 2, 3, 4].map((i) => token(`--heat-${i}`, i === 0 ? "#ebebeb" : "#22c55e"));
    const levelOf = (req: number) => (req <= 0 || expected <= 0 ? 0 : req < expected * 0.5 ? 1 : req < expected * 0.75 ? 2 : req < expected ? 3 : 4);
    const z = heatRows.rows.map((row) => row.map((v) => (v === null ? null : levelOf(v))));
    const monthTicks = monthLabels.map((label, wi) => (label ? wi : -1)).filter((wi) => wi >= 0);
    // Sorot bulan terpilih dari Progres: kotak aksen membingkai kolom-kolom minggu bulan itu di heatmap.
    const hlCols = highlightMonth ? weeks.map((col, wi) => (col.some((d) => d && dateKey(d).startsWith(highlightMonth)) ? wi : -1)).filter((wi) => wi >= 0) : [];
    const hlShapes = hlCols.length ? [{ type: "rect", xref: "x", yref: "y", x0: Math.min(...hlCols) - 0.5, x1: Math.max(...hlCols) + 0.5, y0: -0.5, y1: 6.5, fillcolor: "rgba(2,132,199,0.10)", line: { color: "#0284c7", width: 2 }, layer: "above" }] : [];
    P.newPlot(el, [{
      type: "heatmap", z, x: weeks.map((_, wi) => wi),
      y: ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"],
      text: heatRows.texts, hoverinfo: "none", hoveron: "points",
      xgap: 3, ygap: 3, zmin: 0, zmax: 4, showscale: false,
      colorscale: [[0, heatCols[0]], [0.24, heatCols[0]], [0.25, heatCols[1]], [0.49, heatCols[1]], [0.5, heatCols[2]], [0.74, heatCols[2]], [0.75, heatCols[3]], [0.99, heatCols[3]], [1, heatCols[4]]],
    }], {
      margin: { t: 22, l: 28, r: 4, b: 4 }, paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", shapes: hlShapes,
      xaxis: { side: "top", showgrid: false, zeroline: false, showline: false, tickvals: monthTicks, ticktext: monthTicks.map((wi) => monthLabels[wi]), tickfont: { size: 9, color: token("--muted-foreground", "#888") } },
      yaxis: { autorange: "reversed", showgrid: false, zeroline: false, showline: false, tickvals: [1, 3, 5], ticktext: lang === "id" ? ["Sen", "Rab", "Jum"] : ["Mon", "Wed", "Fri"], tickfont: { size: 9, color: token("--muted-foreground", "#888") } },
    }, { displayModeBar: false, responsive: true });
    // Bubble custom nempel kursor (bukan bawaan Plotly), ditulis langsung ke DOM via ref.
    const gd = el as unknown as {
      on?: (ev: string, fn: (e: any) => void) => void;
      removeListener?: (ev: string, fn: (e: never) => void) => void;
    };
    const hideHeatTip = () => { const tip = heatTipRef.current; if (tip) tip.style.opacity = "0"; };
    const onHeatHover = (e: { points?: Array<{ text?: string; z?: number }>; event?: { clientX: number; clientY: number } }) => {
      const tip = heatTipRef.current;
      const pt = e.points?.[0];
      if (!tip || !pt || !e.event) return;
      tip.textContent = pt.text ?? "";
      const acc = heatCols[Math.max(0, Math.min(4, pt.z ?? 0))];
      const isDark = document.documentElement.classList.contains("dark");
      paintTip(tip, isDark ? TIP_BG_DARK : TIP_BG_LIGHT, TIP_INK, acc);
      placeTip(tip, e.event.clientX, e.event.clientY);
      tip.style.opacity = "1";
    };
    const onHeatMove = (ev: MouseEvent) => {
      const tip = heatTipRef.current;
      if (tip && tip.style.opacity !== "0") placeTip(tip, ev.clientX, ev.clientY);
    };
    gd.on?.("plotly_hover", onHeatHover);
    gd.on?.("plotly_unhover", hideHeatTip as (e: any) => void);
    el.addEventListener("mousemove", onHeatMove);
    return () => {
      el.removeEventListener("mousemove", onHeatMove);
      gd.removeListener?.("plotly_hover", onHeatHover as (e: never) => void);
      gd.removeListener?.("plotly_unhover", hideHeatTip as (e: never) => void);
      hideHeatTip();
      P.purge(el);
    };
  }, [heatPlotOk, heatKey, expected, lang, highlightMonth]);

  return (
    <div className="pb-card flex h-full flex-col p-5">
      {/* Header ala grafik kontribusi GitHub: total setahun di kiri. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {days === null || unsupported || expected === 0
            ? (lang === "id" ? "Aktivitas request perangkat" : "Device request activity")
            : <>
                <span className="stat-num">{fmtInt(stats.total)}</span>{" "}
                {lang === "id" ? "request dalam setahun terakhir" : "requests in the last year"}
              </>}
        </h3>
      </div>

      {days === null ? (
        <div className="mt-4 h-28 animate-pulse rounded-xl bg-muted/40" aria-label={lang === "id" ? "Memuat" : "Loading"} />
      ) : unsupported ? (
        <p className="mt-3 rounded-xl border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground">
          {lang === "id"
            ? "Hitungan request per hari belum dikirim server. Deploy Rust terbaru untuk mengaktifkan heatmap ini."
            : "Daily request counts are not sent by the server yet. Deploy the latest Rust build to enable this heatmap."}
        </p>
      ) : expected === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">
          {lang === "id" ? "Belum ada request masuk dalam 12 bulan terakhir." : "No incoming requests in the last 12 months."}
        </p>
      ) : (
        <>
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            {stats.activeDays} {lang === "id" ? "hari aktif" : "active days"}
            {" · "}{lang === "id" ? "di bawah target" : "below target"}: <span className="stat-num font-semibold text-foreground">{stats.below}</span> {lang === "id" ? "hari" : "days"}
            {" · "}{lang === "id" ? "target/hari" : "daily target"}: <span className="stat-num font-semibold text-foreground">{fmtInt(expected)}</span> {lang === "id" ? "request" : "requests"}
          </p>
          {heatPlotOk ? (
            <div ref={heatRef} className="mt-3 h-[198px] w-full" role="img" aria-label={(lang === "id" ? "Heatmap request 12 bulan terakhir. " : "Request heatmap for the last 12 months. ") + `${fmtInt(stats.total)} ${lang === "id" ? "request, " : "requests, "}${stats.activeDays} ${lang === "id" ? "hari aktif." : "active days."}`}
              onMouseMove={(ev) => { const tip = heatTipRef.current; if (tip && tip.style.opacity !== "0") placeTip(tip, ev.clientX, ev.clientY); }}
              onMouseLeave={() => { const tip = heatTipRef.current; if (tip) tip.style.opacity = "0"; }} />
          ) : (
          <div className="mt-4 flex flex-1 items-center overflow-x-auto pb-1" role="img" aria-label={(lang === "id" ? "Heatmap request 12 bulan terakhir. " : "Request heatmap for the last 12 months. ") + `${fmtInt(stats.total)} ${lang === "id" ? "request, " : "requests, "}${stats.activeDays} ${lang === "id" ? "hari aktif." : "active days."}`}>
            <div className="w-full min-w-[540px]">
              <div className="ml-[31px] flex gap-[3px]">
                {monthLabels.map((label, i) => (
                  <span key={i} className="h-4 flex-1 text-[9px] text-muted-foreground">{label}</span>
                ))}
              </div>
              <div className="flex w-full gap-[3px]">
                <div className="grid w-7 shrink-0 grid-rows-7 gap-[3px] text-[9px] leading-[10px] text-muted-foreground">
                  {["", lang === "id" ? "Sen" : "Mon", "", lang === "id" ? "Rab" : "Wed", "", lang === "id" ? "Jum" : "Fri", ""].map((s, i) => (
                    <span key={i} className="h-[10px] overflow-visible">{s}</span>
                  ))}
                </div>
                {weeks.map((col, wi) => (
                  <div key={wi} className={`grid flex-1 grid-rows-7 gap-[3px] ${highlightMonth && col.some((d) => d && dateKey(d).startsWith(highlightMonth)) ? "rounded-[4px] bg-[var(--ice-strong)]/10 ring-2 ring-[var(--ice-strong)]" : ""}`}>
                    {col.map((d, di) => {
                      if (!d) return <span key={di} className="block h-[10px] w-full" aria-hidden />;
                      const key = dateKey(d);
                      const req = map.get(key) ?? 0;
                      const isToday = key === dateKey(new Date());
                      const below = req > 0 && req < expected;
                      const title = `${fmtHeatDate(key)}: ${fmtInt(req)} request` + (isToday ? (lang === "id" ? " (hari ini)" : " (today)") : "") + (below ? (lang === "id" ? " · di bawah target" : " · below target") : "");
                      return (
                        <span
                          key={di}
                          tabIndex={0}
                          aria-label={title}
                          title={title}
                          className="block h-[10px] w-full rounded-[2px] outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                          style={{ background: levelBg(req) }}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
          )}
        </>
      )}
      {heatTipMounted && createPortal(
        <div ref={heatTipRef} role="tooltip" aria-hidden="true" className="pointer-events-none fixed left-0 top-0 z-50 w-max whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-medium leading-snug opacity-0 shadow-xl transition-opacity duration-100" />,
        document.body,
      )}
    </div>
  );
}

export function SubscriptionExpiredBanner({ lang, className = "" }: { lang: Lang; className?: string }) {
  const { devices, selectedDeviceId } = useStore();
  const device = devices.find((d) => d.id === selectedDeviceId);
  const sub = device?.subscription;
  if (!device || !sub) return null;
  const expired = sub.status !== "active" || daysUntil(sub.expiresAt) <= 0;
  if (!expired) return null;
  const isTrial = sub.plan === "trial";
  return (
    <div className={`flex items-start gap-2.5 rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm ${className}`}>
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
      <div>
        <p className="font-semibold text-destructive">
          {isTrial
            ? (lang === "id" ? "Masa trial berakhir — aktifkan paket untuk melanjutkan." : "Trial ended — activate a plan to continue.")
            : t(lang, "subExpiredBanner")}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">HTTP 402 · X-Device-Token · {t(lang, "device")}: {device.serial || "—"}</p>
      </div>
    </div>
  );
}

export function SubscriptionView({ lang, highlightMonth, hideExpiredBanner }: { lang: Lang; highlightMonth?: string | null; hideExpiredBanner?: boolean }) {
  const { devices, selectedDeviceId, session } = useStore();
  const device = devices.find((d) => d.id === selectedDeviceId);
  const sub = device?.subscription;
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [adminWa, setAdminWa] = useState("");
  const [plusAnnual, setPlusAnnual] = useState(false);

  useEffect(() => {
    pbGet<{ plans: PlanRow[]; adminWhatsapp: string }>("/api/plans")
      .then((r) => {
        setPlans((r.plans ?? []).filter((p) => p.active && !p.isTrial));
        setAdminWa(r.adminWhatsapp ?? "");
      })
      .catch(() => {});
  }, []);

  const [activity, setActivity] = useState<ActivityDay[] | null>(null);
  // Bonus masa aktif dari lencana (kumulatif semua level yang pernah diraih).
  const [badgeBonus, setBadgeBonus] = useState<Array<{ code: string; label: string; level: number; totalRewardDays: number; unlockedAt: string }>>([]);
  const [plotReady, setPlotReady] = useState(false);
  const plotRef = useRef<HTMLDivElement | null>(null);
  // Tooltip stripe masa aktif: posisi kursor dipetakan ke tanggal dalam periode langganan.
  const [periodTip, setPeriodTip] = useState<{ frac: number; x: number; y: number } | null>(null);
  // ponytail: bubble hover Plotly digambar di dalam SVG (overflow hidden) jadi kepotong di chart 196px.
  // Bubble bawaan dimatikan (hoverinfo none), diganti tooltip HTML portal seperti periodTip.
  // Posisi/teks bubble ditulis langsung ke DOM via ref (bukan state): setState tiap mousemove
  // me-render ulang seluruh SubscriptionView dan bikin geser kursor patah-patah.
  const plotTipRef = useRef<HTMLDivElement | null>(null);
  const showPlotTip = (text: string, x: number, y: number, color?: string) => {
    const el = plotTipRef.current; if (!el) return;
    el.textContent = text;
    // Fill solid pucat per tema (terang abu pucat, gelap putih pucat), border aksen slice.
    const isDark = document.documentElement.classList.contains("dark");
    paintTip(el, isDark ? TIP_BG_DARK : TIP_BG_LIGHT, TIP_INK, color ?? (isDark ? "#64748b" : "#94a3b8"));
    placeTip(el, x, y);
    el.style.opacity = "1";
  };
  const movePlotTip = (x: number, y: number) => {
    const el = plotTipRef.current; if (!el || el.style.opacity === "0") return;
    placeTip(el, x, y);
  };
  const hidePlotTip = () => { const el = plotTipRef.current; if (el) el.style.opacity = "0"; };
  const [tipMounted, setTipMounted] = useState(false);
  useEffect(() => { setTipMounted(true); }, []);
  const [showRenewInfo, setShowRenewInfo] = useState(false);
  useEffect(() => {
    if (!device) { setActivity(null); return; }
    let alive = true;
    setActivity(null);
    const now = new Date();
    const months: string[] = [];
    for (let i = 0; i < 13; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    Promise.allSettled(months.map((m) => pbGet<{ daily: ActivityDay[] }>(`/api/reports?deviceId=${device.id}&month=${m}`)))
      .then((results) => {
        if (!alive) return;
        const merged = new Map<string, ActivityDay>();
        for (const r of results) if (r.status === "fulfilled") for (const d of r.value.daily ?? []) merged.set(d.day, d);
        setActivity([...merged.values()]);
      });
    return () => { alive = false; };
  }, [device?.id]);

  useEffect(() => {
    if (!device) { setBadgeBonus([]); return; }
    let alive = true;
    getAchievements<{ badges?: Array<{ code: string; label: string; level?: number; rewardDays?: number; unlockedAt: string }> }>(device.id)
      .then((j) => {
        if (!alive) return;
        setBadgeBonus((j.badges ?? []).map((b) => {
          const lv = b.level ?? 1;
          const fam = BADGE_LEVELS[b.code];
          const totalRewardDays = fam ? fam.rewards.slice(0, lv).reduce((s, r) => s + r, 0) : (b.rewardDays ?? 0);
          return { code: b.code, label: b.label, level: lv, totalRewardDays, unlockedAt: b.unlockedAt };
        }).filter((b) => b.totalRewardDays > 0));
      })
      .catch(() => { if (alive) setBadgeBonus([]); });
    return () => { alive = false; };
  }, [device?.id]);

  if (!device) {
    return (
      <Card className="rounded-2xl"><CardContent className="p-10 text-center text-sm text-muted-foreground">
        {lang === "id" ? "Pilih perangkat terlebih dahulu di sidebar." : "Select a device in the sidebar first."}
      </CardContent></Card>
    );
  }
  const daysLeft = sub ? daysUntil(sub.expiresAt) : 0;
  const totalDays = sub ? Math.max(1, Math.round((new Date(sub.expiresAt).getTime() - new Date(sub.startsAt).getTime()) / 86400000)) : 1;
  const elapsed = Math.max(0, totalDays - daysLeft);
  const expired = !sub || sub.status !== "active" || daysLeft <= 0;
  const warn = daysLeft > 0 && daysLeft <= 7;

  const isTrial = sub?.plan === "trial";
  const usedPct = Math.max(0, Math.min(100, (elapsed / totalDays) * 100));
  // Rincian masa aktif: paket awal (hari sesuai plan) + bonus lencana + perpanjangan admin (sisa).
  // Renewal admin menambah expires_at tanpa mengubah starts_at, jadi totalDays = startsAt..expiresAt penuh.
  const planLabel = !sub ? "" : isTrial
    ? (lang === "id" ? "Trial 14 hari" : "14-day trial")
    : sub.plan === "custom" ? "Business Plan"
    : (t(lang, (`plan${sub.plan.toUpperCase()}` as DictKey)) || sub.plan);
  const badgeDaysAll = badgeBonus.reduce((s, b) => s + b.totalRewardDays, 0);
  // Reward lencana tidak dikreditkan saat langganan revoked (server: status<>'revoked'), jadi jangan tampilkan sebagai bonus.
  let badgeDays = sub?.status === "revoked" ? 0 : badgeDaysAll;
  const planDaysRaw = sub ? (sub.plan === "trial" ? 14 : plans.find((p) => p.key === sub.plan)?.days ?? 0) : 0;
  let baseDays = planDaysRaw > 0 ? planDaysRaw : Math.max(0, totalDays - badgeDays);
  let otherDays = totalDays - baseDays - badgeDays;
  if (otherDays < 0) {
    otherDays = 0;
    baseDays = Math.max(0, totalDays - badgeDays);
    if (baseDays === 0 && planDaysRaw > 0) { baseDays = planDaysRaw; badgeDays = Math.max(0, totalDays - planDaysRaw); }
  }
  const baseEnd = sub ? new Date(new Date(sub.startsAt).getTime() + baseDays * 86400000) : null;
  const baseColor = sub?.plan === "custom" ? "#991b1b" : tierOfPlan(baseDays).bg;
  const chartAria = `${lang === "id" ? "Rincian masa aktif" : "Active period breakdown"}: ${lang === "id" ? "paket" : "plan"} ${fmtInt(baseDays)} ${lang === "id" ? "hari" : "days"}${badgeDays > 0 ? `, ${lang === "id" ? "bonus lencana" : "badge bonus"} ${fmtInt(badgeDays)} ${lang === "id" ? "hari" : "days"}` : ""}${otherDays > 0 ? `, ${lang === "id" ? "perpanjangan admin" : "admin extension"} ${fmtInt(otherDays)} ${lang === "id" ? "hari" : "days"}` : ""}, ${lang === "id" ? "total" : "total"} ${fmtInt(totalDays)} ${lang === "id" ? "hari" : "days"}`;
  // Slice sunburst: sudut mulai dari atas (-90°) searah jarum jam, proporsional hari.
  const sun1: SunSlice[] = [];
  const sun2: SunSlice[] = [];
  {
    const sunSegs: Array<{ key: string; label: string; value: number; color: string; title: string }> = [
      { key: "paket", label: lang === "id" ? "Paket" : "Plan", value: baseDays, color: baseColor, title: `${lang === "id" ? "Paket" : "Plan"} ${planLabel} · ${fmtInt(baseDays)} ${lang === "id" ? "hari" : "days"}` },
      ...(badgeDays > 0 ? [{ key: "bonus", label: "Bonus", value: badgeDays, color: "#10b981", title: `${lang === "id" ? "Bonus lencana" : "Badge bonus"} · ${fmtInt(badgeDays)} ${lang === "id" ? "hari" : "days"}` }] : []),
      ...(otherDays > 0 ? [{ key: "admin", label: "Admin", value: otherDays, color: "#f59e0b", title: `${lang === "id" ? "Perpanjangan admin" : "Admin extension"} · ${fmtInt(otherDays)} ${lang === "id" ? "hari" : "days"}` }] : []),
    ];
    const badgeScale = badgeDaysAll > 0 ? badgeDays / badgeDaysAll : 0;
    let acc = -Math.PI / 2;
    for (const seg of sunSegs) {
      if (seg.value <= 0) continue;
      const span = (seg.value / totalDays) * Math.PI * 2;
      const a0 = acc, a1 = acc + span;
      sunAnnulus(SUN_R1, SUN_R0, a0, a1).forEach((d, i) => sun1.push({ d, color: seg.color, title: seg.title, label: i === 0 ? sunLabel((SUN_R0 + SUN_R1) / 2, a0, a1, seg.label) : undefined }));
      if (seg.key === "bonus") {
        let ca = a0;
        for (const b of badgeBonus) {
          const cs = ((b.totalRewardDays * badgeScale) / seg.value) * span;
          if (cs <= 0) continue;
          const fam = BADGE_LEVELS[b.code];
          const title = `${b.label} · Lv ${b.level} · +${fmtInt(b.totalRewardDays)} ${lang === "id" ? "hari" : "days"} · ${fmtDate(b.unlockedAt)}`;
          sunAnnulus(SUN_R2, SUN_R1, ca, ca + cs).forEach((d, i) => sun2.push({ d, color: fam?.colors[b.level - 1] ?? "#10b981", title, label: i === 0 ? sunLabel((SUN_R1 + SUN_R2) / 2, ca, ca + cs, b.label.split(" —")[0]) : undefined }));
          ca += cs;
        }
      }
      acc = a1;
    }
  }
  // Data Plotly sunburst (branchvalues="total"): root = total hari, anak = kategori, cucu = bonus per lencana.
  // ponytail: Plotly dimuat lazy dari CDN hanya di view ini; SVG manual jadi fallback bila CDN gagal.
  const cssVar = (name: string, fb: string) => (typeof document !== "undefined" ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb : fb);
  const plotIds: string[] = ["total"];
  const plotLabels: string[] = [`${fmtInt(totalDays)} ${lang === "id" ? "hari" : "days"}`];
  const plotParents: string[] = [""];
  const plotValues: number[] = [totalDays];
  const plotColors: string[] = [cssVar("--card", "#1b1b1e")];
  const plotCustom: string[] = [`${lang === "id" ? "Total masa aktif" : "Total active period"} · ${fmtInt(totalDays)} ${lang === "id" ? "hari" : "days"}`];
  const addPlot = (id: string, label: string, parent: string, value: number, color: string, custom: string) => {
    if (value <= 0) return;
    plotIds.push(id); plotLabels.push(label); plotParents.push(parent); plotValues.push(value); plotColors.push(color); plotCustom.push(custom);
  };
  addPlot("paket", `Paket ${planLabel}`, "total", baseDays, withAlpha(baseColor, 0.85), `${lang === "id" ? "Paket" : "Plan"} ${planLabel} · ${fmtInt(baseDays)} ${lang === "id" ? "hari" : "days"}`);
  if (badgeDays > 0) {
    addPlot("bonus", lang === "id" ? "Bonus lencana" : "Badge bonus", "total", badgeDays, withAlpha("#10b981", 0.85), `${lang === "id" ? "Bonus lencana" : "Badge bonus"} · ${fmtInt(badgeDays)} ${lang === "id" ? "hari" : "days"}`);
    const badgeScale2 = badgeDaysAll > 0 ? badgeDays / badgeDaysAll : 0;
    badgeBonus.forEach((b, i) => {
      const v = b.totalRewardDays * badgeScale2;
      if (v <= 0) return;
      const fam = BADGE_LEVELS[b.code];
      addPlot(`badge-${b.code}-${i}`, b.label.split(" —")[0], "bonus", v, withAlpha(fam?.colors[b.level - 1] ?? "#10b981", 0.7), `${b.label} · Lv ${b.level} · +${fmtInt(b.totalRewardDays)} ${lang === "id" ? "hari" : "days"} · ${fmtDate(b.unlockedAt)}`);
    });
  }
  addPlot("admin", lang === "id" ? "Admin" : "Admin", "total", otherDays, withAlpha("#f59e0b", 0.85), `${lang === "id" ? "Perpanjangan admin" : "Admin extension"} · ${fmtInt(otherDays)} ${lang === "id" ? "hari" : "days"}`);
  const plotKey = plotIds.join("|") + "#" + plotValues.join(",");
  useEffect(() => {
    let alive = true;
    const cancel = scheduleIdle(() => { if (alive) loadPlotly().then(() => { if (alive) setPlotReady(true); }).catch(() => { /* CDN gagal: fallback SVG manual tetap tampil */ }); });
    return () => { alive = false; cancel(); };
  }, []);
  useEffect(() => {
    const el = plotRef.current;
    const P = (window as unknown as { Plotly?: { newPlot: (el: HTMLElement, data: unknown[], layout: unknown, config: unknown) => void; purge: (el: HTMLElement) => void } }).Plotly;
    if (!plotReady || !el || !P) return;
    P.newPlot(el, [{
      type: "sunburst", ids: plotIds, labels: plotLabels, parents: plotParents, values: plotValues,
      branchvalues: "total", sort: false,
      marker: { colors: plotColors },
      customdata: plotCustom,
      hoverinfo: "none",
      textinfo: "label", textfont: { size: 11, color: "#ffffff" },
    }], {
      margin: { t: 0, l: 0, r: 0, b: 0 }, paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
    }, { displayModeBar: false, responsive: true });
    const gd = el as unknown as {
      on?: (ev: string, fn: (e: { points?: Array<{ customdata?: string }>; event?: { clientX: number; clientY: number } }) => void) => void;
      removeListener?: (ev: string, fn: (e: never) => void) => void;
    };
    const onHover = (e: { points?: Array<{ customdata?: string; pointNumber?: number; id?: string; marker?: { color?: unknown } }>; event?: { clientX: number; clientY: number } }) => {
      const pt = e.points?.[0];
      const text = pt?.customdata;
      const mc = pt?.marker?.color;
      const idx = typeof pt?.pointNumber === "number" ? pt.pointNumber : pt?.id ? plotIds.indexOf(pt.id) : -1;
      const color = typeof mc === "string" ? mc : idx >= 0 ? plotColors[idx] : undefined;
      if (text && e.event) showPlotTip(text, e.event.clientX, e.event.clientY, color);
    };
    const onUnhover = () => hidePlotTip();
    gd.on?.("plotly_hover", onHover);
    gd.on?.("plotly_unhover", onUnhover);
    return () => { gd.removeListener?.("plotly_hover", onHover as (e: never) => void); gd.removeListener?.("plotly_unhover", onUnhover as (e: never) => void); hidePlotTip(); P.purge(el); };
  }, [plotReady, plotKey]);
  // Tanggal pada fraksi periode (dibulatkan ke hari): 0 = hari pertama, 1 = hari terakhir.
  const periodTextAt = (frac: number) => {
    if (!sub) return "";
    const dayIdx = Math.round(Math.max(0, Math.min(1, frac)) * totalDays);
    const at = new Date(new Date(sub.startsAt).getTime() + dayIdx * 86400000);
    const remaining = Math.max(0, totalDays - dayIdx);
    if (dayIdx <= 0) return `${t(lang, "starts")}: ${fmtDate(sub.startsAt)}`;
    if (dayIdx >= totalDays) return `${t(lang, "expires")}: ${fmtDate(sub.expiresAt)} · 0 ${lang === "id" ? "hari tersisa" : "days left"}`;
    return `${fmtDate(at.toISOString())} · ${Math.round((dayIdx / totalDays) * 100)}% · ${remaining} ${lang === "id" ? "hari tersisa" : "days left"}`;
  };
  // ponytail: 6/12 bulan disembunyikan sebagai card sendiri (data tetap di DB); m12 tetap dipakai sbg mode Tahunan di kartu Plus.
  const sortedPlans = plans.filter((p) => p.key !== "m6" && p.key !== "m12").sort((a, b) => a.days - b.days);
  const annualPlan = plans.find((p) => p.key === "m12");
  const pricedPlans = sortedPlans.filter((p) => p.key !== "custom" && p.days > 0 && p.priceRp > 0);
  const bestValueKey = pricedPlans.length > 1 ? [...pricedPlans].sort((a, b) => a.priceRp / a.days - b.priceRp / b.days)[0]?.key ?? null : null;
  return (
    <div className="fade-up grid gap-4 lg:grid-cols-5">
      {!hideExpiredBanner && <SubscriptionExpiredBanner lang={lang} className="lg:col-span-5" />}

      {/* Layout referensi: heatmap full-width atas; bawahnya pricing kiri + status langganan kanan (lg). DOM tetap status→heatmap→pricing, urutan visual diatur lg:order. */}
        {sub ? (
          <div className="pb-card flex h-full flex-col overflow-hidden lg:order-3 lg:col-span-2">
            <div className="relative flex items-center justify-between gap-2 border-b border-border/60 px-5 py-3">
              <div className="flex h-7 min-w-0 items-center gap-2">
                <h2 className="min-w-0 truncate text-sm font-semibold leading-none tracking-tight">{device.name}</h2>
                <Badge variant="outline" className={`shrink-0 whitespace-nowrap rounded-full text-[10px] leading-none ${expired ? "border-destructive/40 text-destructive" : "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"}`}>
                  {expired ? t(lang, "expired") : t(lang, "active")}
                </Badge>
                {warn && <Badge className="rounded-full bg-solar/15 text-[10px] leading-none text-solar">{isTrial ? "Trial" : "H-7"}</Badge>}
              </div>
              <div className="relative flex h-7 shrink-0 items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase leading-none tracking-[0.16em] text-muted-foreground">{lang === "id" ? "Langganan" : "Subscription"}</span>
                <button
                  type="button"
                  aria-label={lang === "id" ? "Info perpanjangan" : "Renewal info"}
                  aria-expanded={showRenewInfo}
                  onMouseEnter={() => setShowRenewInfo(true)}
                  onMouseLeave={() => setShowRenewInfo(false)}
                  onFocus={() => setShowRenewInfo(true)}
                  onBlur={() => setShowRenewInfo(false)}
                  onKeyDown={(e) => { if (e.key === "Escape") setShowRenewInfo(false); }}
                  className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
                {showRenewInfo && (
                  <div role="note" className="absolute right-0 top-[calc(100%+8px)] z-30 w-64 rounded-xl border border-border bg-popover p-3 text-xs leading-relaxed text-popover-foreground shadow-xl">
                    {t(lang, "renewNote")}
                  </div>
                )}
              </div>
            </div>

            <div className="p-5">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{t(lang, "plan")}</div>
                <div className="mt-1 text-lg font-bold leading-tight">
                  {isTrial
                    ? (lang === "id" ? "Trial 14 hari" : "14-day trial")
                    : (t(lang, (`plan${sub.plan.toUpperCase()}` as DictKey)) || sub.plan)}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {fmtRp(sub.priceRp)} · {lang === "id" ? "berakhir" : "ends"} {fmtDate(sub.expiresAt)}
                </div>
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-[10px] text-muted-foreground">
                    <span>{lang === "id" ? "Masa aktif terpakai" : "Billing period used"}</span>
                    <span className="stat-num font-semibold">{usedPct.toFixed(0)}%</span>
                  </div>
                  {/* Stripe interaktif: hover/geser memunculkan bubble tanggal pada posisi itu.
                      0% = tanggal mulai, 100% = tanggal berakhir. Portal ke body karena
                      .pb-card:hover bertransform (containing block untuk fixed). */}
                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label={lang === "id" ? "Stripe masa aktif. Geser untuk melihat tanggal pada posisi tertentu." : "Billing period bar. Move to see the date at a given position."}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={periodTip ? Math.round(periodTip.frac * 100) : Math.round(usedPct)}
                    aria-valuetext={periodTip ? periodTextAt(periodTip.frac) : periodTextAt(usedPct / 100)}
                    className="relative h-5 cursor-pointer rounded-full outline-none focus-visible:ring-1 focus-visible:ring-foreground"
                    onMouseMove={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                      setPeriodTip({ frac, x: Math.min(Math.max(e.clientX, 96), window.innerWidth - 96), y: r.top });
                    }}
                    onMouseLeave={() => setPeriodTip(null)}
                    onFocus={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const frac = periodTip?.frac ?? usedPct / 100;
                      setPeriodTip({ frac, x: Math.min(Math.max(r.left + frac * r.width, 96), window.innerWidth - 96), y: r.top });
                    }}
                    onBlur={() => setPeriodTip(null)}
                    onKeyDown={(e) => {
                      const step = 1 / totalDays;
                      const cur = periodTip?.frac ?? usedPct / 100;
                      let next: number | null = null;
                      if (e.key === "ArrowRight") next = Math.min(1, cur + step);
                      else if (e.key === "ArrowLeft") next = Math.max(0, cur - step);
                      else if (e.key === "Home") next = 0;
                      else if (e.key === "End") next = 1;
                      if (next === null) return;
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      setPeriodTip({ frac: next, x: Math.min(Math.max(r.left + next * r.width, 96), window.innerWidth - 96), y: r.top });
                    }}
                  >
                    <div className="absolute inset-x-0 top-1/2 h-[7px] -translate-y-1/2 overflow-hidden rounded-full bg-muted/70">
                      <div
                        className="h-full rounded-full transition-[width] duration-700 ease-out"
                        style={{ width: `${expired ? 100 : usedPct}%`, background: `linear-gradient(90deg, color-mix(in oklab, ${expired ? "var(--destructive)" : "var(--energy)"} 60%, transparent), ${expired ? "var(--destructive)" : "var(--energy)"})` }}
                      />
                    </div>
                    {periodTip && (
                      <span className="pointer-events-none absolute top-1/2 h-4 w-[2px] -translate-y-1/2 rounded bg-foreground/70"
                        style={{ left: `calc(${periodTip.frac * 100}% - 1px)` }} />
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[10px] text-muted-foreground">
                    <span>{fmtDate(sub.startsAt)}</span>
                    <span>{fmtDate(sub.expiresAt)}</span>
                  </div>
                  {periodTip && createPortal(
                    <div role="tooltip" className="pointer-events-none fixed z-50 whitespace-nowrap rounded-lg bg-foreground px-2.5 py-1.5 text-[11px] font-medium text-background shadow-xl"
                      style={{ left: periodTip.x, top: periodTip.y, transform: "translate(-50%, calc(-100% - 10px))" }}>
                      {periodTextAt(periodTip.frac)}
                    </div>,
                    document.body,
                  )}
                </div>
              </div>
            </div>

            <div className="border-t border-border/60 px-5 py-4">
              <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{lang === "id" ? "Rincian masa aktif" : "Active period breakdown"}</div>
              <div className="mt-2 flex flex-col items-center gap-3 min-[480px]:flex-row min-[480px]:items-center">
                {plotReady ? (
                  <div ref={plotRef} className="h-[196px] w-[min(196px,100%)] shrink-0" role="img" aria-label={chartAria}
                    onMouseMove={(e) => movePlotTip(e.clientX, e.clientY)}
                    onMouseLeave={hidePlotTip} />
                ) : (
                <svg viewBox="0 0 320 320" className="h-auto w-full max-w-[168px] shrink-0" role="group" aria-label={chartAria}>
                  {sun2.map((s, i) => (
                    <path key={`o${i}`} d={s.d} fill={s.color} fillOpacity={0.62} stroke="var(--card)" strokeWidth={1.25} tabIndex={0} aria-label={s.title} className="outline-none transition-opacity hover:opacity-85 focus-visible:opacity-85 focus-visible:stroke-foreground"><title>{s.title}</title></path>
                  ))}
                  {sun1.map((s, i) => (
                    <path key={`i${i}`} d={s.d} fill={s.color} fillOpacity={0.82} stroke="var(--card)" strokeWidth={1.25} tabIndex={0} aria-label={s.title} className="outline-none transition-opacity hover:opacity-85 focus-visible:opacity-85 focus-visible:stroke-foreground"><title>{s.title}</title></path>
                  ))}
                  {[...sun1, ...sun2].map((s, i) => s.label ? (
                    <text key={`t${i}`} x={s.label.x} y={s.label.y} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={500} fill="#ffffff" fillOpacity={0.92} style={{ pointerEvents: "none" }}>{s.label.text}</text>
                  ) : null)}
                  <text x={SUN_C} y={SUN_C - 4} textAnchor="middle" dominantBaseline="central" fontSize={23} fontWeight={600} className="stat-num fill-foreground">{fmtInt(totalDays)}</text>
                  <text x={SUN_C} y={SUN_C + 14} textAnchor="middle" fontSize={8.5} fontWeight={500} letterSpacing="0.12em" className="fill-muted-foreground">{lang === "id" ? "HARI TOTAL" : "TOTAL DAYS"}</text>
                </svg>
                )}
                {tipMounted && createPortal(
                  <div ref={plotTipRef} role="tooltip" aria-hidden="true" className="pointer-events-none fixed z-50 w-fit max-w-[min(280px,calc(100vw-16px))] rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-medium leading-snug opacity-0 shadow-xl transition-opacity duration-100"
                    style={{ left: 0, top: 0, transform: "translate(-50%, calc(-100% - 10px))" }} />,
                  document.body,
                )}
                <div className="min-w-0 flex-1 self-stretch">
              <ul className="space-y-1.5 text-[11px]">
                <li className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: baseColor }} />
                    <span className="truncate">{lang === "id" ? "Paket" : "Plan"} {planLabel}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground"><span className="stat-num font-semibold text-foreground">{fmtInt(baseDays)}</span> {lang === "id" ? "hari" : "days"} · {fmtDate(sub.startsAt)} → {baseEnd ? fmtDate(baseEnd.toISOString()) : ""}</span>
                </li>
                {badgeDays > 0 && (
                  <li className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                      <span className="truncate">{lang === "id" ? "Bonus lencana" : "Badge bonus"}</span>
                    </span>
                    <span className="shrink-0 text-muted-foreground"><span className="stat-num font-semibold text-emerald-600 dark:text-emerald-400">+{fmtInt(badgeDays)}</span> {lang === "id" ? "hari" : "days"}</span>
                  </li>
                )}
                {otherDays > 0 && (
                  <li className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                      <span className="truncate">{lang === "id" ? "Perpanjangan admin" : "Admin extension"}</span>
                    </span>
                    <span className="shrink-0 text-muted-foreground"><span className="stat-num font-semibold text-amber-600 dark:text-amber-400">+{fmtInt(otherDays)}</span> {lang === "id" ? "hari" : "days"}</span>
                  </li>
                )}
              </ul>
              {badgeDays > 0 && badgeBonus.length > 0 && (
                <details className="mt-2.5">
                  <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground">
                    {lang === "id" ? "Rincian bonus per lencana" : "Bonus per badge details"} ({badgeBonus.length})
                  </summary>
                  <ul className="mt-1.5 space-y-1">
                    {badgeBonus.map((b) => (
                      <li key={b.code} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="min-w-0 truncate text-muted-foreground">{b.label} · Lv {b.level}</span>
                        <span className="shrink-0 font-medium text-emerald-600 dark:text-emerald-400">+{fmtInt(b.totalRewardDays)} {lang === "id" ? "hari" : "days"} · {fmtDate(b.unlockedAt)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="pb-card flex h-full flex-col items-center justify-center p-6 text-center lg:order-3 lg:col-span-2">
            <img src="/rank/medal1.png" alt="" className="mx-auto h-20 w-20 object-contain drop-shadow-[0_8px_18px_rgba(0,0,0,0.35)]" />
            <h2 className="mt-3 text-lg font-bold">{lang === "id" ? "Belum ada paket aktif" : "No active plan"}</h2>
            <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">{t(lang, "noSub")}</p>
            {session?.role === "admin" && <p className="mt-1 text-xs text-muted-foreground">{t(lang, "tabOnboard")} → Admin</p>}
          </div>
        )}

        <div className="min-w-0 lg:order-1 lg:col-span-5">
          <RequestHeatmap lang={lang} days={activity} highlightMonth={highlightMonth ?? null} />
        </div>

      <div className="flex min-w-0 flex-col lg:order-2 lg:col-span-3">
        {plans.length === 0 ? (
          <p className="pb-card mt-3 p-6 text-center text-xs text-muted-foreground">{lang === "id" ? "Memuat paket…" : "Loading plans…"}</p>
        ) : (
          <div className="grid flex-1 auto-rows-fr gap-3 sm:grid-cols-2">
            {sortedPlans.map((x) => {
              const tier = tierOfPlan(x.key === "m1" && plusAnnual && annualPlan ? annualPlan.days : x.days);
              const best = x.key === bestValueKey;
              const label = lang === "id" ? x.labelId : x.labelEn;
              const perMonth = x.days > 0 ? x.priceRp / (x.days / 30) : x.priceRp;
              const perDay = x.days > 0 ? x.priceRp / x.days : x.priceRp;
              const isCustom = x.key === "custom";
              const displayName = x.key === "m6" ? "Pro Plan" : x.key === "m12" ? "Ultra Plan" : isCustom ? "Business Plan" : "Plus Plan";
              const isAnnualView = x.key === "m1" && plusAnnual && !!annualPlan && annualPlan.priceRp > 0;
              const annualPerMonth = annualPlan ? annualPlan.priceRp / 12 : 0;
              const annualSavePct = annualPlan && x.priceRp > 0 ? Math.round((1 - annualPlan.priceRp / (x.priceRp * 12)) * 100) : 0;
              // Hanya pembeda esensial yang aplikasi monitoring lain umumnya tidak punya, judul saja.
              const feats: string[] = [
                lang === "id" ? "Kontrol inverter jarak jauh" : "Remote inverter control",
                lang === "id" ? "Notifikasi Telegram pintar" : "Smart Telegram notifications",
                lang === "id" ? "Bot Telegram interaktif" : "Interactive Telegram bot",
                lang === "id" ? "Bonus hari masa aktif dari lencana hemat" : "Bonus active days from savings badges",
                lang === "id" ? "Grup multi-inverter" : "Multi-inverter groups",
                ...(isCustom ? [lang === "id" ? "Durasi & harga sesuai kebutuhan perusahaan" : "Duration & pricing tailored to your company"] : []),
              ];
              // Gaya kartu ala Z.AI: banner gradasi tier di atas, konten di bawah.
              return (
                <div key={x.key} className={`relative flex flex-col overflow-hidden rounded-2xl border ${best ? "border-foreground/50" : "border-border"}`}>
                  <div className="relative h-28" style={{ background: isCustom ? "linear-gradient(135deg, #450a0a 0%, #7f1d1d 45%, #b91c1c 78%, #450a0a 100%)" : `linear-gradient(135deg, ${tier.bg} 0%, #111827 60%, ${tier.border}55 100%)` }}>
                    {best && <span className="absolute right-3 top-3 rounded-full border border-white/40 px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-white">{lang === "id" ? "Paling hemat" : "Best value"}</span>}
                    {x.key === "m1" && annualPlan && annualPlan.priceRp > 0 ? (
                      <button type="button" aria-pressed={plusAnnual} aria-label={lang === "id" ? "Periode pembayaran" : "Billing period"} onClick={() => setPlusAnnual(!plusAnnual)} className="absolute right-3 top-3 z-10 inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-slate-900 shadow-sm transition hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70">
                        {plusAnnual ? (lang === "id" ? "Bulanan" : "Monthly") : (lang === "id" ? "Tahunan" : "Annual")}
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                  {isAnnualView && annualPlan && (
                    <span className="absolute right-3 top-[128px] rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm">{lang === "id" ? "Hemat" : "Save"} {annualSavePct}%</span>
                  )}
                  <div className="flex flex-1 flex-col p-5">
                    <div className="text-xl font-bold leading-tight">{isAnnualView && annualPlan ? (lang === "id" ? "1 tahun" : "1 year") : label}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{isCustom ? (lang === "id" ? "Business Plan · untuk perusahaan" : "Business Plan · for companies") : `${isAnnualView && annualPlan ? "Ultra Plan" : displayName} · ${isAnnualView && annualPlan ? annualPlan.days : x.days} ${lang === "id" ? "hari" : "days"}`}</div>
                    {isCustom ? (
                      <div className="mt-4">
                        {adminWa ? (
                          <a href={`https://wa.me/${adminWa}?text=${encodeURIComponent(lang === "id" ? `Halo admin PolarBear, saya tertarik dengan Business Plan.\n\nDevice: ${device.name}\nKebutuhan: durasi & harga disepakati` : `Hello PolarBear admin, I am interested in the Business Plan.\n\nDevice: ${device.name}\nNeed: duration & pricing to be agreed`)}`}
                            target="_blank" rel="noreferrer"
                            className="group inline-flex items-start gap-1 rounded-sm text-3xl font-bold leading-none text-foreground transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
                            aria-label={lang === "id" ? "Hubungi Sales via WhatsApp" : "Contact Sales via WhatsApp"}>
                            {lang === "id" ? "Hubungi Sales" : "Contact Sales"}
                            <ArrowUpRight className="mt-0.5 h-6 w-6 shrink-0 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
                          </a>
                        ) : (
                          <span className="text-3xl font-bold">{lang === "id" ? "Hubungi Sales" : "Contact Sales"}</span>
                        )}
                        <div className="mt-1 text-[11px] text-muted-foreground">{lang === "id" ? "Harga disesuaikan dengan kebutuhan perusahaan Anda" : "Pricing tailored to your company needs"}</div>
                      </div>
                    ) : (
                      <div className="mt-4 flex h-[80px] flex-col">
                        {isAnnualView && annualPlan ? (
                          <>
                            <span className="text-sm text-muted-foreground line-through">{fmtRp(x.priceRp * 12)}</span>
                            <div className="flex items-baseline gap-1.5">
                              <span className="stat-num text-3xl font-bold">{fmtRp(annualPlan.priceRp)}</span>
                              <span className="text-xs text-muted-foreground">/ {lang === "id" ? "tahun" : "year"}</span>
                            </div>
                            <div className="mt-1 text-[11px] text-muted-foreground">= {fmtRp(annualPerMonth)}/{lang === "id" ? "bln" : "mo"} · ± {fmtRp(annualPlan.priceRp / 365)}/{lang === "id" ? "hari" : "day"}</div>
                          </>
                        ) : (
                          <>
                            {x.key === "m1" && x.priceRp > 0 && x.priceRp < 20000 && (
                              <span className="text-sm text-muted-foreground line-through">{fmtRp(20000)}</span>
                            )}
                            <div className="flex items-baseline gap-1.5">
                              <span className="stat-num text-3xl font-bold">{fmtRp(x.priceRp)}</span>
                              <span className="text-xs text-muted-foreground">/ {x.days} {lang === "id" ? "hari" : "days"}</span>
                            </div>
                            <div className="mt-1 text-[11px] text-muted-foreground">± {fmtRp(perMonth)}/{lang === "id" ? "bln" : "mo"} · {fmtRp(perDay)}/{lang === "id" ? "hari" : "day"}</div>
                          </>
                        )}
                      </div>
                    )}
                    <div className="mt-4 border-t border-border/60 pt-4">
                      <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{lang === "id" ? "Fitur unggulan" : "Standout features"}</div>
                      <ul className="mt-2.5 space-y-2 text-xs leading-snug">
                        {feats.map((title) => (
                          <li key={title} className="flex items-start gap-2">
                            <Check className="mt-0.5 h-4 w-4 shrink-0 text-foreground" />
                            <span className="font-medium text-foreground">{title}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
