"use client";
// Plotly wrapper: monochrome light/dark, no modebar, double-click reset, re-renders on theme change.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "next-themes";
import { mono } from "@/lib/pb";

type PlotlyModule = typeof import("plotly.js-dist-min");
type Trace = Record<string, unknown>;
type Layout = Record<string, unknown>;

let plotlyPromise: Promise<PlotlyModule> | null = null;
function loadPlotly(): Promise<PlotlyModule> {
  if (!plotlyPromise) plotlyPromise = import("plotly.js-dist-min");
  return plotlyPromise;
}

const FONT_STACK = "var(--font-geist-sans), ui-sans-serif, system-ui, -apple-system, sans-serif";

export function usePlotlyTheme() {
  const { resolvedTheme } = useTheme();
  return resolvedTheme === "dark" ? "dark" : "light";
}

export function baseLayout(theme: "light" | "dark"): Layout {
  const c = mono(theme);
  return {
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: FONT_STACK, color: c.muted, size: 11.5 },
    margin: { l: 52, r: 16, t: 12, b: 34 },
    xaxis: {
      gridcolor: c.grid, zerolinecolor: c.zeroline, linecolor: c.grid,
      tickfont: { color: c.muted, size: 10.5 }, showline: false, automargin: true,
    },
    yaxis: {
      gridcolor: c.grid, zerolinecolor: c.zeroline, linecolor: c.grid,
      tickfont: { color: c.muted, size: 10.5 }, showline: false, automargin: true,
    },
    hoverlabel: {
      bgcolor: c.tooltipBg, bordercolor: c.grid, font: { family: FONT_STACK, color: c.font, size: 11.5 },
      align: "left",
    },
    legend: {
      orientation: "h", yanchor: "bottom", y: 1.02, xanchor: "left", x: 0,
      font: { size: 11, color: c.muted }, bgcolor: "rgba(0,0,0,0)",
    },
    showlegend: true,
    colorway: c.series,
  };
}

export const PLOT_CONFIG = {
  responsive: true,
  displayModeBar: false, // clean look; zoom via drag, reset via double-click
  doubleClick: "reset",
  displaylogo: false,
};

// ---------- bubble hover custom (pengganti hoverlabel bawaan Plotly) ----------
// Bubble HTML portal nempel kursor; posisi/isi ditulis langsung ke DOM via ref
// supaya geser kursor tidak me-render ulang komponen induk.
// Warna: fill solid pucat (terang abu pucat, gelap putih pucat), teks gelap,
// border mengikuti aksen trace/slice.
export const TIP_BG_LIGHT = "#e7edf3";
export const TIP_BG_DARK = "#edf3f8";
export const TIP_INK = "#0b1c2c";
type HoverPoint = Record<string, any>; // bentuk point dari event Plotly (longgar)

export function tipInkOn(bg: string): string {
  const hex = bg.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  const rgba = bg.match(/rgba?\(([^)]+)\)/i)?.[1].split(",").map((s) => parseFloat(s));
  const rgb = hex
    ? [0, 2, 4].map((i) => parseInt(hex.length === 3 ? hex[i / 2] + hex[i / 2] : hex.slice(i, i + 2), 16))
    : rgba && rgba.length >= 3 ? rgba : null;
  if (!rgb) return "#ffffff";
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return lum > 0.62 ? "#0b1c2c" : "#ffffff";
}

export function placeTip(el: HTMLElement, x: number, y: number) {
  // Prioritas: samping kiri kursor, lalu samping kanan bila kiri tidak muat,
  // terakhir atas/bawah. Tidak terpaku satu posisi dan selalu di dalam viewport.
  const w = el.offsetWidth || 200;
  const h = el.offsetHeight || 40;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 12;
  const m = 8;
  const cx = Math.min(Math.max(x, w / 2 + m), Math.max(w / 2 + m, vw - w / 2 - m));
  const cy = Math.min(Math.max(y, h / 2 + m), Math.max(h / 2 + m, vh - h / 2 - m));
  let left = x - gap;
  let top = y - gap;
  let transform = "translate(-100%, -100%)";
  if (x - gap - w >= m && y - gap - h >= m) {
    // kiri atas kursor (pilihan utama)
  } else if (x - gap - w >= m) {
    top = cy;
    transform = "translate(-100%, -50%)";
  } else if (x + gap + w <= vw - m) {
    left = x + gap;
    transform = "translate(0, -50%)";
  } else if (y - gap - h >= m) {
    left = cx;
    top = y - gap;
    transform = "translate(-50%, -100%)";
  } else if (y + gap + h <= vh - m) {
    left = cx;
    top = y + gap;
    transform = "translate(-50%, 0)";
  } else {
    left = cx;
    top = Math.min(Math.max(y - gap - h, m), Math.max(m, vh - h - m));
    transform = "translate(-50%, 0)";
  }
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.transform = transform;
}

export function paintTip(el: HTMLElement, bg: string, fg: string, border = "transparent") {
  el.style.backgroundColor = bg;
  el.style.color = fg;
  el.style.borderColor = border;
}

function fmtVal(v: unknown, dec?: string): string {
  const n = Number(v);
  if (Number.isFinite(n) && v !== "" && v != null) return dec !== undefined ? n.toFixed(Number(dec)) : String(v);
  return v == null ? "" : String(v);
}

function formatHoverPoint(p: HoverPoint): string {
  const fd = (p.fullData ?? {}) as HoverPoint;
  const tpl = typeof p.hovertemplate === "string" ? p.hovertemplate : typeof fd.hovertemplate === "string" ? fd.hovertemplate : "";
  const name = String(p.label ?? fd.name ?? p.name ?? "");
  if (tpl) {
    const extra = tpl.match(/<extra[^>]*>(.*?)<\/extra>/i)?.[1]?.replace(/<[^>]+>/g, "").trim();
    const s = tpl
      .replace(/<extra[^>]*>[\s\S]*?<\/extra>/i, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/%\{y(?::\.(\d+)f)?\}/g, (_, d) => fmtVal(p.y, d))
      .replace(/%\{value(?::\.(\d+)f)?\}/g, (_, d) => fmtVal(p.value, d))
      .replace(/%\{x\}/g, () => fmtVal(p.x))
      .replace(/%\{label\}/g, () => String(p.label ?? name))
      .replace(/%\{percent\}/g, () => String(p.percent ?? ""))
      .replace(/%\{text\}/g, () => String(p.text ?? ""))
      .replace(/%\{name\}/g, () => String(fd.name ?? name));
    return extra && !s.includes(extra) ? `${extra}: ${s}` : s;
  }
  return `${String(fd.name ?? name)}: ${fmtVal(p.y ?? p.value)}`.replace(/^:\s*/, "");
}

function pointAccent(p: HoverPoint): string | undefined {
  const fd = (p.fullData ?? {}) as HoverPoint;
  const colors = fd.marker?.colors;
  if (Array.isArray(colors)) {
    const idx = Array.isArray(fd.labels) ? fd.labels.indexOf(p.label) : -1;
    if (idx >= 0 && typeof colors[idx] === "string") return colors[idx];
  }
  const direct = p.marker?.color ?? p.color ?? fd.marker?.color ?? fd.line?.color;
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct)) {
    const i = typeof p.pointNumber === "number" ? p.pointNumber : 0;
    if (typeof direct[i] === "string") return direct[i];
  }
  return undefined;
}

export default function Plot({
  data,
  layout,
  height = 300,
  className,
}: {
  data: Trace[];
  layout?: Layout;
  height?: number | string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const [tipMounted, setTipMounted] = useState(false);
  const [Plotly, setPlotly] = useState<PlotlyModule | null>(null);
  const theme = usePlotlyTheme();
  const hideTip = () => { const tip = tipRef.current; if (tip) tip.style.opacity = "0"; };

  useEffect(() => {
    setTipMounted(true);
    let alive = true;
    loadPlotly().then((P) => {
      if (alive) setPlotly(P);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!Plotly || !ref.current) return;
    const el = ref.current;
    const merged = { ...baseLayout(theme), ...layout, autosize: true };
    // Bubble bawaan Plotly dimatikan total; diganti bubble custom di bawah.
    const traces = data.map((t) => ({ ...t, hoverinfo: "none" }));
    Plotly.react(el, traces, merged, PLOT_CONFIG);
    const gd = el as unknown as {
      on?: (ev: string, fn: (e: any) => void) => void;
      removeListener?: (ev: string, fn: (e: never) => void) => void;
    };
    const onHover = (e: { points?: HoverPoint[]; event?: { clientX: number; clientY: number } }) => {
      const tip = tipRef.current;
      const pts = e.points ?? [];
      if (!tip || !pts.length || !e.event) return;
      tip.textContent = pts.map(formatHoverPoint).join("\n");
      const acc = pointAccent(pts[0]);
      paintTip(tip, theme === "dark" ? TIP_BG_DARK : TIP_BG_LIGHT, TIP_INK, acc ?? (theme === "dark" ? "#64748b" : "#94a3b8"));
      placeTip(tip, e.event.clientX, e.event.clientY);
      tip.style.opacity = "1";
    };
    const onMove = (ev: MouseEvent) => {
      const tip = tipRef.current;
      if (tip && tip.style.opacity !== "0") placeTip(tip, ev.clientX, ev.clientY);
    };
    gd.on?.("plotly_hover", onHover);
    gd.on?.("plotly_unhover", hideTip as (e: any) => void);
    el.addEventListener("mousemove", onMove);
    const onResize = () => Plotly.Plots.resize(el);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      el.removeEventListener("mousemove", onMove);
      gd.removeListener?.("plotly_hover", onHover as (e: never) => void);
      gd.removeListener?.("plotly_unhover", hideTip as (e: never) => void);
      hideTip();
      Plotly.purge(el);
    };
  }, [Plotly, data, layout, theme]);

  return (
    <>
      <div ref={ref} className={className} style={{ width: "100%", height }} onMouseLeave={hideTip} />
      {tipMounted && createPortal(
        <div ref={tipRef} role="tooltip" aria-hidden="true" className="pointer-events-none fixed left-0 top-0 z-50 w-fit max-w-[min(280px,calc(100vw-16px))] whitespace-pre-line rounded-lg border px-2.5 py-1.5 text-[11px] font-medium leading-snug opacity-0 shadow-xl transition-opacity duration-100" />,
        document.body,
      )}
    </>
  );
}
