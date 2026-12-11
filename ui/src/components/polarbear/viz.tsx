"use client";
// PolarBear visual layer — interactive solar visualisations (recharts + animated SVG).
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { GoalTape } from "./goal-tape";
import {
  Area, Bar, CartesianGrid, ComposedChart, Line,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

const WIB_MS = 7 * 3600_000;

export function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}

function wibDate(iso: string) {
  return new Date(new Date(iso).getTime() + WIB_MS);
}
function fmtClockWib(iso: string) {
  const d = wibDate(iso);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
function fmtDayWib(iso: string) {
  const d = wibDate(iso);
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
}
function lastDataLabel(iso: string | null | undefined) {
  if (!iso) return "belum ada data";
  const d = wibDate(iso);
  const now = wibDate(new Date().toISOString());
  const sameDay = d.getUTCFullYear() === now.getUTCFullYear() && d.getUTCMonth() === now.getUTCMonth() && d.getUTCDate() === now.getUTCDate();
  return `data terakhir ${sameDay ? "" : `${fmtDayWib(iso)} `}${fmtClockWib(iso)}`;
}
function fmtNum(v: number, digits = 0) {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
}

/* ---------------- animated number ---------------- */
export function useTween(value: number, ms = 650) {
  const [v, setV] = useState(value);
  const from = useRef(value);
  const raf = useRef<number | null>(null);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    const b = value;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      setV(a + (b - a) * e);
      if (p < 1) raf.current = requestAnimationFrame(step);
      else from.current = b;
    };
    raf.current = requestAnimationFrame(step);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      from.current = value;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, ms]);
  return v;
}

/* ---------------- sparkline ---------------- */
export function Sparkline({
  data, color = "var(--energy)", width = 116, height = 32, fill = true,
}: { data: number[]; color?: string; width?: number; height?: number; fill?: boolean }) {
  const id = useId().replace(/:/g, "");
  if (!data?.length) return <div style={{ width, height }} />;
  const max = Math.max(...data, 0.0001);
  const min = Math.min(...data, 0);
  const span = max - min || 1;
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1 || 1)) * width;
    const y = height - 2 - ((v - min) / span) * (height - 4);
    return [x, y] as const;
  });
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible" aria-hidden>
      <defs>
        <linearGradient id={`sp-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && <path d={area} fill={`url(#sp-${id})`} />}
      <path d={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
      {pts.length > 0 && (
        <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2.4" fill={color} />
      )}
    </svg>
  );
}

/* ---------------- SOC ring gauge ---------------- */
export function SocRing({
  soc, size = 132, stroke = 9, label = "SOC", color,
}: { soc: number; size?: number; stroke?: number; label?: string; color?: string }) {
  const id = useId().replace(/:/g, "");
  const r = (size - stroke) / 2 - 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, soc)) / 100;
  const tone =
    color ?? (soc <= 20 ? "var(--destructive)" : soc <= 45 ? "var(--solar)" : "var(--energy)");
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <defs>
          <linearGradient id={`soc-${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={tone} stopOpacity="0.85" />
            <stop offset="100%" stopColor={tone} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={stroke} opacity={0.6} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#soc-${id})`} strokeWidth={stroke}
          strokeDasharray={c} strokeDashoffset={c * (1 - pct)} strokeLinecap="round"
          style={{ transition: "stroke-dashoffset 900ms cubic-bezier(.22,1,.36,1)", filter: "drop-shadow(0 0 6px color-mix(in oklab, currentColor 45%, transparent))" }}
          className="text-[color:var(--energy)]"
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="stat-num font-bold leading-none" style={{ fontSize: size * 0.26 }}>
            {Math.round(soc)}<span className="text-[0.45em] font-semibold text-muted-foreground">%</span>
          </div>
          <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
        </div>
      </div>
    </div>
  );
}

/* ---------------- horizontal meter ---------------- */
export function Meter({ pct, color = "var(--energy)", height = 6, tip, goalLabel, goalMessages }: { pct: number; color?: string; height?: number; tip?: string; goalLabel?: string; goalMessages?: { add?: string; more?: string; unlocked?: string } | null }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const bar = tip ? (
    <GoalTape value={Math.max(0, Math.min(100, pct))} goals={[{ at: 100, label: goalLabel ?? "100%" }]} format={{ maximumFractionDigits: 0 }} messages={goalMessages} />
  ) : (
    <div className="w-full rounded-full bg-muted/70 overflow-hidden" style={{ height }}>
      <div
        className="h-full rounded-full transition-[width] duration-700 ease-out"
        style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: `linear-gradient(90deg, color-mix(in oklab, ${color} 60%, transparent), ${color})` }}
      />
    </div>
  );
  if (!tip) return bar;
  // Bubble mengikuti kursor: kiri-atas kursor seperti tooltip lain (portal agar tidak terjebak transform kartu).
  const flipX = pos ? pos.x < 290 : false;
  const flipY = pos ? pos.y < 80 : false;
  return (
    <div className="relative" onMouseMove={(e) => setPos({ x: e.clientX, y: e.clientY })} onMouseLeave={() => setPos(null)}>
      {bar}
      {pos && createPortal(
        <div className="pointer-events-none fixed z-50" style={{ left: pos.x, top: pos.y, transform: `translate(${flipX ? "10px" : "calc(-100% - 10px)"}, ${flipY ? "14px" : "calc(-100% - 10px)"})` }}>
          <div className="animate-tip-pop whitespace-nowrap rounded-lg border border-border bg-popover px-2.5 py-1 text-[11px] font-medium text-popover-foreground shadow-lg">
            {tip}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/* ---------------- power chart ---------------- */
export type PowerPoint = { ts: string; pv: number; load: number; battery?: number; soc?: number };

const ChartTip = ({ active, payload, unit, showSoc }: any) => {
  if (!active || !payload?.length) return null;
  const p = payload[0]?.payload as PowerPoint | undefined;
  if (!p) return null;
  const rows: { k: string; v: number; c: string }[] = [
    { k: "PV", v: p.pv, c: "var(--solar)" },
    { k: "Beban", v: p.load, c: "var(--battery)" },
  ];
  if (p.battery != null) rows.push({ k: "Baterai", v: p.battery, c: "var(--grid)" });
  return (
    <div className="rounded-xl px-3 py-2 text-xs shadow-xl" style={{ background: "color-mix(in oklab, var(--card) 96%, transparent)", border: "1px solid color-mix(in oklab, var(--foreground) 12%, transparent)" }}>
      <div className="mb-1 font-semibold text-muted-foreground">{fmtClockWib(p.ts)} WIB</div>
      {rows.map((r) => (
        <div key={r.k} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="h-2 w-2 rounded-full" style={{ background: r.c }} />{r.k}
          </span>
          <span className="stat-num font-semibold">{fmtNum(r.v, 0)} {unit}</span>
        </div>
      ))}
      {showSoc && p.soc != null && (
        <div className="mt-1 flex items-center justify-between gap-4 border-t border-border/60 pt-1">
          <span className="text-muted-foreground">SoC</span>
          <span className="stat-num font-semibold">{fmtNum(p.soc, 0)}%</span>
        </div>
      )}
    </div>
  );
};

export function PowerAreaChart({
  series, mode, unit = "W", showSoc = true,
}: { series: PowerPoint[]; mode: "24h" | "7d"; unit?: string; showSoc?: boolean }) {
  const mounted = useMounted();
  const data = useMemo(
    () => series.map((p) => ({ ...p, label: mode === "24h" ? fmtClockWib(p.ts) : fmtDayWib(p.ts) })),
    [series, mode],
  );
  if (!mounted) return <div className="h-[296px] w-full rounded-xl shimmer" />;
  return (
    <div className="h-[296px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 12, right: 10, left: -14, bottom: 0 }}>
          <defs>
            <linearGradient id="pvFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--solar)" stopOpacity={0.55} />
              <stop offset="100%" stopColor="var(--solar)" stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="loadFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--battery)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--battery)" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 6" stroke="color-mix(in oklab, var(--foreground) 9%, transparent)" vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={36} tick={{ fontSize: 11 }} dy={6} />
          <YAxis yAxisId="left" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} width={56}
            tickFormatter={(v) => `${fmtNum(Number(v) >= 1000 ? Number(v) / 1000 : Number(v), Number(v) >= 1000 ? 1 : 0)}${Number(v) >= 1000 ? "k" : ""}`} />
          {showSoc && (
            <YAxis yAxisId="right" orientation="right" domain={[0, 100]} tickLine={false} axisLine={false}
              tick={{ fontSize: 10 }} width={38} tickFormatter={(v) => `${v}%`} />
          )}
          <Tooltip content={<ChartTip unit={unit} showSoc={showSoc} />} cursor={{ stroke: "var(--energy)", strokeDasharray: "4 4", strokeOpacity: 0.4 }} />
          <Area yAxisId="left" type="monotone" dataKey="load" name="Beban" stroke="var(--battery)" strokeWidth={2.2}
            fill="url(#loadFill)" dot={false} activeDot={{ r: 4, strokeWidth: 0 }} animationDuration={700} />
          <Area yAxisId="left" type="monotone" dataKey="pv" name="PV" stroke="var(--solar)" strokeWidth={2.6}
            fill="url(#pvFill)" dot={false} activeDot={{ r: 4, strokeWidth: 0 }} animationDuration={700} />
          {series.some((p) => p.battery != null) && (
            <Line yAxisId="left" type="monotone" dataKey="battery" name="Baterai" stroke="var(--grid)" strokeWidth={1.7}
              strokeDasharray="5 5" dot={false} activeDot={{ r: 3 }} animationDuration={700} />
          )}
          {showSoc && series.some((p) => (p.soc ?? 0) > 0) && (
            <Line yAxisId="right" type="monotone" dataKey="soc" name="SoC" stroke="var(--energy)" strokeWidth={1.5}
              strokeDasharray="2 4" dot={false} activeDot={{ r: 3 }} animationDuration={700} />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ---------------- energy balance bars ---------------- */
export type EnergyDay = {
  day: string; pvKwh: number; loadKwh: number; hematKwh: number;
  battChargeKwh?: number; battDischargeKwh?: number; gridImportKwh?: number;
};

const BarTip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl px-3 py-2 text-xs shadow-xl" style={{ background: "color-mix(in oklab, var(--card) 96%, transparent)", border: "1px solid color-mix(in oklab, var(--foreground) 12%, transparent)" }}>
      <div className="mb-1 font-semibold text-muted-foreground">{label}</div>
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span className="h-2 w-2 rounded-full" style={{ background: p.color || p.fill }} />{p.name}
          </span>
          <span className="stat-num font-semibold">{fmtNum(Number(p.value), 1)} kWh</span>
        </div>
      ))}
    </div>
  );
};

export function EnergyBalanceChart({ days, height = 264 }: { days: EnergyDay[]; height?: number }) {
  const mounted = useMounted();
  const data = useMemo(
    () => days.map((d) => {
      const pvDirect = Math.max(0, d.pvKwh - (d.battChargeKwh ?? 0));
      return {
        label: `${d.day.slice(8)}/${d.day.slice(5, 7)}`,
        pvDirect,
        battery: Math.max(0, d.battDischargeKwh ?? 0),
        grid: Math.max(0, d.gridImportKwh ?? 0),
        load: d.loadKwh,
        hemat: d.hematKwh,
      };
    }),
    [days],
  );
  if (!mounted) return <div className="w-full rounded-xl shimmer" style={{ height }} />;
  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 6, left: -16, bottom: 0 }} barCategoryGap="28%">
          <CartesianGrid strokeDasharray="3 6" stroke="color-mix(in oklab, var(--foreground) 9%, transparent)" vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 10.5 }} dy={6} minTickGap={10} />
          <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11 }} width={46}
            tickFormatter={(v) => `${fmtNum(Number(v), 0)}`} />
          <Tooltip content={<BarTip />} cursor={{ fill: "color-mix(in oklab, var(--foreground) 5%, transparent)" }} />
          <Bar dataKey="pvDirect" name="PV langsung" stackId="s" fill="var(--solar)" radius={[0, 0, 0, 0]} animationDuration={650} />
          <Bar dataKey="battery" name="Baterai" stackId="s" fill="var(--grid)" animationDuration={650} />
          <Bar dataKey="grid" name="PLN" stackId="s" fill="var(--battery)" radius={[4, 4, 0, 0]} animationDuration={650} />
          <Line type="monotone" dataKey="load" name="Beban" stroke="var(--energy)" strokeWidth={2.2}
            dot={{ r: 2, strokeWidth: 0, fill: "var(--energy)" }} activeDot={{ r: 4 }} animationDuration={650} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ---------------- animated energy flow ---------------- */
type FlowProps = {
  online: boolean;
  pvW: number; loadW: number; battW: number; soc: number; gridW: number;
  lastSeenAt?: string | null;
};

function flowStroke(active: boolean, color: string) {
  return { stroke: active ? color : "color-mix(in oklab, var(--foreground) 14%, transparent)", opacity: active ? 1 : 0.75 };
}

/* partikel ala referensi 9Router: orb putih besar di depan, titik kecil warna-warni berkedip di belakang */
const FLOW_PALETTE = ["#ffffff", "#22c55e", "#14b8a6", "#2dd4bf", "#4ade80", "#34d399", "#5eead4", "#86efac"];
function comet(path: string, dur: number) {
  return [5, 3.2, 2.8, 2.3, 1.9, 1.5, 1.2, 0.9].map((r, i) => {
    const peak = 1 - i * 0.09;
    return (
      <circle key={i} r={r} fill={FLOW_PALETTE[i % FLOW_PALETTE.length]} filter="url(#flowGlow)">
        <animateMotion dur={`${dur}s`} begin={`${(i * dur * 0.045).toFixed(3)}s`} repeatCount="indefinite" rotate="auto" path={path} />
        <animate attributeName="opacity" values={`${peak};${(peak * 0.35).toFixed(2)};${peak}`} dur="0.8s" begin={`${(i * 0.13).toFixed(2)}s`} repeatCount="indefinite" />
      </circle>
    );
  });
}

export function EnergyFlow({ online, pvW, loadW, battW, soc, gridW, lastSeenAt }: FlowProps) {
  const charging = battW < -1;
  const discharging = battW > 1;
  const battFlow = Math.abs(battW);
  const pvActive = online && pvW > 5;
  const loadActive = online && loadW > 5;
  const gridActive = online && gridW > 5;
  const battActive = online && battFlow > 5;
  const W = (v: number) => `${fmtNum(v, 0)} W`;
  // ponytail: kurva seperti kabel lain; durasi komet disetarakan kecepatan jalur beban agar partikel tidak terlihat lambat/berhimpit di jalur pendek.
  const gwPath = "M 363 170 C 363 208, 318 238, 341 276";

  return (
    <div className="relative w-full">
      <svg viewBox="0 0 720 340" className="w-full h-auto" role="img" aria-label="Diagram aliran energi">
        <defs>
          {/* ponytail: userSpaceOnUse agar glow kabel vertikal gateway tidak kepotong (bbox lebar 0). Upgrade: perkecil region per elemen bila perf bermasalah. */}
          <filter id="flowGlow" x="-80" y="-80" width="880" height="500" filterUnits="userSpaceOnUse">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>

        {/* jalur */}
        {/* glow underlay: hanya jalur aktif */}
        {pvActive && <path d="M 104 82 C 218 108, 272 128, 363 170" fill="none" style={{ stroke: "#14b8a6" }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinecap="round" />}
        {loadActive && <path d="M 363 170 C 452 210, 496 226, 600 262" fill="none" style={{ stroke: "#14b8a6" }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinecap="round" />}
        {battActive && <path d="M 363 170 C 452 120, 496 106, 600 87" fill="none" style={{ stroke: "#14b8a6" }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinecap="round" />}
        {gridActive && <path d="M 104 259 C 216 246, 272 222, 363 170" fill="none" style={{ stroke: "#14b8a6" }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinecap="round" />}
        {online && <path d={gwPath} fill="none" style={{ stroke: "#14b8a6" }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinecap="round" />}
        {/* PV -> inverter */}
        <path id="p-sun" d="M 104 82 C 218 108, 272 128, 363 170" fill="none" strokeWidth={pvActive ? 3.5 : 2.2} className="flow-dash" style={flowStroke(pvActive, "#22c55e")} />
        {/* inverter -> rumah */}
        <path id="p-house" d="M 363 170 C 452 210, 496 226, 600 262" fill="none" strokeWidth={loadActive ? 3.5 : 2.2} className="flow-dash" style={flowStroke(loadActive, "#22c55e")} />
        {/* inverter <-> baterai: dash mundur saat baterai menyuplai */}
        <path id="p-batt" d="M 363 170 C 452 120, 496 106, 600 87" fill="none" strokeWidth={battActive ? 3.5 : 2.2} className="flow-dash" style={battActive && !charging ? { ...flowStroke(battActive, "#22c55e"), animationDirection: "reverse" as const } : flowStroke(battActive, "#22c55e")} />
        {/* grid -> inverter */}
        <path id="p-grid" d="M 104 259 C 216 246, 272 222, 363 170" fill="none" strokeWidth={gridActive ? 3.5 : 2.2} className="flow-dash" style={flowStroke(gridActive, "#22c55e")} />
        {/* inverter -> gateway: kabel selalu digambar seperti jalur lain (abu-abu saat nonaktif), animasi hijau hanya saat online */}
        <path id="p-gw" d={gwPath} fill="none" strokeWidth={online ? 3.5 : 2.2} className="flow-dash" style={flowStroke(online, "#22c55e")} />

        {/* dash putih di atas tabung teal, selaras animasi dash hijau */}
        {pvActive && <path d="M 104 82 C 218 108, 272 128, 363 170" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" style={{ strokeDasharray: "8 24", animation: "flowDash 1.1s linear infinite" }} />}
        {loadActive && <path d="M 363 170 C 452 210, 496 226, 600 262" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" style={{ strokeDasharray: "8 24", animation: "flowDash 1.1s linear infinite" }} />}
        {battActive && <path d="M 363 170 C 452 120, 496 106, 600 87" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" style={{ strokeDasharray: "8 24", animation: "flowDash 1.1s linear infinite", animationDirection: !charging ? "reverse" : undefined }} />}
        {gridActive && <path d="M 104 259 C 216 246, 272 222, 363 170" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" style={{ strokeDasharray: "8 24", animation: "flowDash 1.1s linear infinite" }} />}
        {online && <path d={gwPath} fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" style={{ strokeDasharray: "8 24", animation: "flowDash 1.1s linear infinite" }} />}

        {/* partikel komet mengalir */}
        {pvActive && comet("M 104 82 C 218 108, 272 128, 363 170", Math.max(1.6, 4.4 - Math.min(2.4, pvW / 1600)))}
        {loadActive && comet("M 363 170 C 452 210, 496 226, 600 262", 2.6)}
        {battActive && comet(charging ? "M 363 170 C 452 120, 496 106, 600 87" : "M 600 87 C 496 106, 452 120, 363 170", Math.max(1.5, 4.2 - Math.min(2.4, battFlow / 900)))}
        {gridActive && comet("M 104 259 C 216 246, 272 222, 363 170", 2.8)}
        {online && comet(gwPath, 1.2)}

        {/* ===== node: matahari / PV ===== */}
        <g className={pvActive ? "" : "opacity-60"}>
          <image href="/flow/pv-sun.png" x="68" y="46" width="72" height="72" preserveAspectRatio="xMidYMid meet" />
          <text x="104" y="136" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">PLTS</text>
          <text x="104" y="152" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--solar)" className="stat-num">{W(pvW)}</text>
        </g>

        {/* ===== node: baterai ===== */}
        <g className={battActive ? "" : "opacity-60"}>
          <image href="/flow/battery.png" x="577" y="49" width="46" height="76" preserveAspectRatio="xMidYMid meet" />
          <text x="600" y="136" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">BATERAI · {Math.round(soc)}%</text>
          <text x="600" y="152" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--grid)" className="stat-num">
            {charging ? "↑ " : discharging ? "↓ " : ""}{W(battFlow)}
          </text>
        </g>

        {/* ===== node: rumah / beban ===== */}
        <g className={loadActive ? "" : "opacity-60"}>
          <image href="/flow/house.png" x="536" y="224" width="128" height="77" preserveAspectRatio="xMidYMid meet" />
          <text x="600" y="316" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">BEBAN</text>
          <text x="600" y="332" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--battery)" className="stat-num">{W(loadW)}</text>
        </g>

        {/* ===== node: PLN ===== */}
        <g className={gridActive ? "" : "opacity-60"}>
          <image href="/flow/grid-tower.png" x="78" y="224" width="52" height="70" preserveAspectRatio="xMidYMid meet" style={{ filter: "brightness(1.55)" }} />
          <text x="104" y="310" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">PLN</text>
          <text x="104" y="326" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--battery)" className="stat-num">
            {gridW > 5 ? W(gridW) : "0 W"}
          </text>
        </g>

        {/* ===== inverter (pusat) ===== */}
        <g>
          <image href="/flow/inverter.png" x="331" y="128" width="64" height="84" preserveAspectRatio="xMidYMid meet" />
          <text x="363" y="120" textAnchor="middle" fontSize="10.5" fontWeight="700" letterSpacing="1.6" fill="var(--muted-foreground)" style={{ paintOrder: "stroke", stroke: "var(--card)", strokeWidth: 5 }}>INVERTER</text>
        </g>

        {/* ===== gateway / ESP terhubung ke inverter ===== */}
        <g className={online ? "" : "opacity-60"}>
          <image href="/flow/gateway.png" x="335" y="250" width="56" height="56" preserveAspectRatio="xMidYMid meet" />
          <text x="363" y="316" textAnchor="middle" fontSize="10.5" fontWeight="700" letterSpacing="1.6" fill="var(--foreground)">GATEWAY</text>
          {lastSeenAt !== undefined && (
            <text x="363" y="331" textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">{lastDataLabel(lastSeenAt)}</text>
          )}
        </g>
      </svg>
    </div>
  );
}

/* ---------------- savings ring ---------------- */
export function SavingsRing({ value, max, label = "kWh" }: { value: number; max: number; label?: string }) {
  const id = useId().replace(/:/g, "");
  const size = 148, stroke = 11, r = (size - stroke) / 2 - 2, c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(1, max ? value / max : 0));
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <defs>
          <linearGradient id={`sv-${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--solar)" />
            <stop offset="100%" stopColor="var(--energy)" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={stroke} opacity="0.55" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#sv-${id})`} strokeWidth={stroke}
          strokeDasharray={c} strokeDashoffset={c * (1 - pct)} strokeLinecap="round"
          style={{ transition: "stroke-dashoffset 1s cubic-bezier(.22,1,.36,1)" }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="stat-num text-2xl font-bold leading-none">{fmtNum(value, 1)}</div>
          <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{label}</div>
        </div>
      </div>
    </div>
  );
}
