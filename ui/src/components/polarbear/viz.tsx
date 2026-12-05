"use client";
// PolarBear visual layer — interactive solar visualisations (recharts + animated SVG).
import { useEffect, useId, useMemo, useRef, useState } from "react";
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
export function Meter({ pct, color = "var(--energy)", height = 6 }: { pct: number; color?: string; height?: number }) {
  return (
    <div className="w-full rounded-full bg-muted/70 overflow-hidden" style={{ height }}>
      <div
        className="h-full rounded-full transition-[width] duration-700 ease-out"
        style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: `linear-gradient(90deg, color-mix(in oklab, ${color} 60%, transparent), ${color})` }}
      />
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

export function EnergyBalanceChart({ days }: { days: EnergyDay[] }) {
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
  if (!mounted) return <div className="h-[264px] w-full rounded-xl shimmer" />;
  return (
    <div className="h-[264px] w-full">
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
};

function flowStroke(active: boolean, color: string) {
  return { stroke: active ? color : "color-mix(in oklab, var(--foreground) 14%, transparent)", opacity: active ? 1 : 0.75 };
}

export function EnergyFlow({ online, pvW, loadW, battW, soc, gridW }: FlowProps) {
  const charging = battW < -1;
  const discharging = battW > 1;
  const battFlow = Math.abs(battW);
  const pvActive = online && pvW > 5;
  const loadActive = online && loadW > 5;
  const gridActive = online && gridW > 5;
  const battActive = online && battFlow > 5;
  const W = (v: number) => `${fmtNum(v, 0)} W`;

  return (
    <div className="relative w-full">
      <svg viewBox="0 0 720 340" className="w-full h-auto" role="img" aria-label="Diagram aliran energi">
        <defs>
          <filter id="flowGlow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
          <radialGradient id="sunGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--solar)" stopOpacity="0.55" />
            <stop offset="100%" stopColor="var(--solar)" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* halo matahari */}
        <circle cx="104" cy="82" r="78" fill="url(#sunGlow)" />

        {/* jalur */}
        {/* PV -> inverter */}
        <path id="p-sun" d="M 146 96 C 218 108, 272 128, 322 152" fill="none" strokeWidth="2.2" className="flow-dash" style={flowStroke(pvActive, "var(--solar)")} />
        {/* inverter -> rumah */}
        <path id="p-house" d="M 404 188 C 452 210, 496 226, 548 246" fill="none" strokeWidth="2.2" className="flow-dash" style={flowStroke(loadActive, "var(--battery)")} />
        {/* inverter <-> baterai */}
        <path id="p-batt" d="M 400 146 C 452 120, 496 106, 548 92" fill="none" strokeWidth="2.2" className="flow-dash" style={flowStroke(battActive, "var(--grid)")} />
        {/* grid -> inverter */}
        <path id="p-grid" d="M 146 258 C 216 246, 272 222, 322 196" fill="none" strokeWidth="2.2" className="flow-dash" style={flowStroke(gridActive, "var(--battery)")} />

        {/* partikel mengalir */}
        {pvActive && <circle r="3.6" fill="var(--solar)" filter="url(#flowGlow)"><animateMotion dur={`${Math.max(1.6, 4.4 - Math.min(2.4, pvW / 1600))}s`} repeatCount="indefinite" rotate="auto" path="M 146 96 C 218 108, 272 128, 322 152" /></circle>}
        {loadActive && <circle r="3.2" fill="var(--battery)" filter="url(#flowGlow)"><animateMotion dur="2.6s" repeatCount="indefinite" path="M 404 188 C 452 210, 496 226, 548 246" /></circle>}
        {battActive && (
          <circle r="3.2" fill="var(--grid)" filter="url(#flowGlow)">
            <animateMotion dur={`${Math.max(1.5, 4.2 - Math.min(2.4, battFlow / 900))}s`} repeatCount="indefinite" path={charging ? "M 400 146 C 452 120, 496 106, 548 92" : "M 548 92 C 496 106, 452 120, 400 146"} />
          </circle>
        )}
        {gridActive && <circle r="3.2" fill="var(--battery)" filter="url(#flowGlow)"><animateMotion dur="2.8s" repeatCount="indefinite" path="M 146 258 C 216 246, 272 222, 322 196" /></circle>}

        {/* ===== node: matahari / PV ===== */}
        <g className={pvActive ? "" : "opacity-60"}>
          <circle cx="104" cy="82" r="34" fill="color-mix(in oklab, var(--solar) 14%, var(--card))" stroke="color-mix(in oklab, var(--solar) 45%, transparent)" strokeWidth="1.4" />
          <g transform="translate(104 82)" stroke="var(--solar)" strokeWidth="2.4" strokeLinecap="round" fill="none">
            <circle r="8.5" fill="var(--solar)" stroke="none" />
            <g className={pvActive ? "spin-slow" : ""}>
              <path d="M0-17v4M0 13v4M-17 0h4M13 0h4M-12-12l3 3M9 9l3 3M12-12l-3 3M-9 9l-3 3" />
            </g>
          </g>
          <text x="104" y="136" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">PLTS</text>
          <text x="104" y="152" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--solar)" className="stat-num">{W(pvW)}</text>
        </g>

        {/* ===== node: baterai ===== */}
        <g className={battActive ? "" : "opacity-60"}>
          <rect x="556" y="58" width="88" height="58" rx="16" fill="color-mix(in oklab, var(--grid) 12%, var(--card))" stroke="color-mix(in oklab, var(--grid) 42%, transparent)" strokeWidth="1.4" />
          <g transform="translate(600 87)" stroke="var(--grid)" strokeWidth="2" fill="none" strokeLinecap="round">
            <rect x="-13" y="-8" width="26" height="16" rx="3" />
            <path d="M15-3v6" />
            <path d="M-5-3h6v6h4" />
          </g>
          <text x="600" y="136" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">BATERAI · {Math.round(soc)}%</text>
          <text x="600" y="152" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--grid)" className="stat-num">
            {charging ? "↑ " : discharging ? "↓ " : ""}{W(battFlow)}
          </text>
        </g>

        {/* ===== node: rumah / beban ===== */}
        <g className={loadActive ? "" : "opacity-60"}>
          <rect x="556" y="238" width="88" height="58" rx="16" fill="color-mix(in oklab, var(--battery) 12%, var(--card))" stroke="color-mix(in oklab, var(--battery) 42%, transparent)" strokeWidth="1.4" />
          <g transform="translate(600 267)" stroke="var(--battery)" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
            <path d="M-12 1 0-9 12 1" />
            <path d="M-8 1v9h16V1" />
          </g>
          <text x="600" y="316" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">BEBAN</text>
          <text x="600" y="332" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--battery)" className="stat-num">{W(loadW)}</text>
        </g>

        {/* ===== node: PLN ===== */}
        <g className={gridActive ? "" : "opacity-60"}>
          <rect x="60" y="232" width="88" height="58" rx="16" fill="color-mix(in oklab, var(--battery) 10%, var(--card))" stroke="color-mix(in oklab, var(--battery) 35%, transparent)" strokeWidth="1.4" />
          <g transform="translate(104 261)" stroke="var(--battery)" strokeWidth="2" fill="none" strokeLinecap="round">
            <path d="M0-11 10 11H-10L0-11Z" />
            <path d="M-6 3h12M-3 8h6" />
          </g>
          <text x="104" y="310" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">PLN</text>
          <text x="104" y="326" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--battery)" className="stat-num">
            {gridW > 5 ? W(gridW) : "0 W"}
          </text>
        </g>

        {/* ===== inverter (pusat) ===== */}
        <g>
          <circle cx="363" cy="170" r="60" fill="none" stroke="color-mix(in oklab, var(--energy) 28%, transparent)" strokeWidth="1.4" strokeDasharray="4 6" className={online ? "spin-slow" : ""} />
          <circle cx="363" cy="170" r="48" fill="color-mix(in oklab, var(--energy) 12%, var(--card))" stroke="color-mix(in oklab, var(--energy) 50%, transparent)" strokeWidth="1.6" />
          <g transform="translate(363 170)" stroke="var(--energy)" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round">
            <rect x="-15" y="-11" width="30" height="22" rx="4" />
            <path d="M-7 0h4l3-6 4 12 3-6h4" />
          </g>
          <text x="363" y="242" textAnchor="middle" fontSize="10.5" fontWeight="700" letterSpacing="1.6" fill="var(--muted-foreground)">INVERTER</text>
          <text x="363" y="258" textAnchor="middle" fontSize="11" fontWeight="700" fill={online ? "var(--energy)" : "var(--muted-foreground)"}>
            {online ? "● ONLINE" : "○ OFFLINE"}
          </text>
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
