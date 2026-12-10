// PolarBear shared helpers: types, formatters, monochrome palette, fetchers

export type Lang = "id" | "en";
export type ViewKey =
  | "dashboard" | "devices" | "alerts" | "reports" | "subscription" | "settings" | "admin"
  | "compare" | "progress" | "groups";

export type SessionUser = {
  id: string; name: string; email: string; role: "client" | "admin"; rateRpPerKwh: number;
  locale: "id" | "en";
  botToken: string | null; chatId: string | null; telegramEnabled: boolean; telegramEvents: string;
  /** true = sesi ini dibuat admin lewat "mode bantuan" (read-only) */
  impersonated?: boolean;
};

export type DeviceRow = {
  id: string; name: string; serial: string | null; tokenMask: string; profileKey: string;
  location: string | null; lat: number | null; lon: number | null; imageUrl: string | null;
  status: string; lastSeenAt: string | null; createdAt: string;
  owner: { id: string; name: string; email: string } | null;
  subscription: { plan: string; status: string; startsAt: string; expiresAt: string; priceRp: number; daysLeft?: number } | null;
  latest?: { ts: string; pvW: number; loadW: number; battW: number; soc: number; gridW: number; tempC: number } | null;
};

export type ProfileWritable = {
  id: string; label: string; options?: string[]; min?: number; max?: number; step?: number;
  type?: string; danger?: boolean; dangerNote?: string;
  choices?: { label: string; value: number }[];
  flags?: { key: string; label: string; bit: number }[];
  hint?: string;
};

export type PlanRow = {
  key: string;
  labelId: string;
  labelEn: string;
  days: number;
  priceRp: number;
  isTrial: boolean;
  active: boolean;
};

export type PaymentRow = {
  id: string;
  deviceId: string;
  deviceName: string;
  plan: string | null;
  amountRp: number;
  method: string;
  note: string | null;
  paidAt: string;
  recordedBy: string;
};

export type ProfileRow = {
  key: string; vendor: string; model: string; description: string | null;
  writable: ProfileWritable[];
  metrics: { name: string; register: string; unit: string; access: string }[];
};

export type WeatherRow = {
  day: string; cloudPct: number; condition: string; tempMinC: number; tempMaxC: number;
  humidity: number; precipMm?: number; forecast: boolean;
};

export type DashboardData = {
  device: DeviceRow;
  rate: number;
  now: { ts: string; pvW: number; loadW: number; battW: number; soc: number; gridW: number; tempC: number } | null;
  today: { pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; hematKwh: number };
  yesterday: { pvKwh: number; loadKwh: number; hematKwh: number } | null;
  avg7dHemat: number;
  monthHematKwh: number;
  monthHematRp: number;
  monthPrevHematKwh: number;
  projHematKwh: number | null;
  sunnyPotentialKwh: number | null;
  series24h: { ts: string; pvW: number; loadW: number; battW: number; soc: number }[];
  hourly7d: { hourTs: string; pvWh: number; loadWh: number; hematWh: number; battNetWh: number; socAvg: number }[];
  daily30: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number }[];
  dailyYear?: { day: string; pvKwh: number; loadKwh: number; hematKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number }[];
  weather: WeatherRow[];
  weatherHourly?: { ts: string; tempC: number; cloudPct: number; precipMm: number; condition: string }[];
  weatherTomorrowHourly?: { ts: string; tempC: number; cloudPct: number; precipMm: number; condition: string }[];
  weatherAheadHourly?: { ts: string; tempC: number; cloudPct: number; precipMm: number; condition: string }[];
  pendingCommands?: { id: string; reg: number; value: number; label: string }[];
  spark: number[];
};

// ---------- solar palette (matches the command-center theme) ----------
export function mono(theme: "light" | "dark") {
  if (theme === "dark") {
    return {
      fg: "#e8f1f8", muted: "#8ba3ba", grid: "rgba(147,197,253,0.14)", zeroline: "rgba(147,197,253,0.25)",
      series: ["#fbbf24", "#94a3b8", "#2dd4bf", "#a78bfa"],
      fill: "rgba(251,191,36,0.14)",
      tooltipBg: "rgba(8,25,45,0.97)", font: "#e8f1f8",
    };
  }
  return {
    fg: "#0f2233", muted: "#5b748a", grid: "rgba(15,34,51,0.08)", zeroline: "rgba(15,34,51,0.16)",
    series: ["#d97706", "#64748b", "#0d9488", "#7c3aed"],
    fill: "rgba(217,119,6,0.12)",
    tooltipBg: "rgba(255,255,255,0.98)", font: "#0f2233",
  };
}

// ---------- formatters (id-ID style: 1.234,5) ----------
const nfmt = (min = 0, max = 1) => new Intl.NumberFormat("id-ID", { minimumFractionDigits: min, maximumFractionDigits: max });
export const fmtInt = (v: number) => nfmt(0, 0).format(v);
export const fmtW = (v: number) => fmtInt(Math.round(v));
export const fmtKwh = (v: number) => nfmt(1, 1).format(v);
export const fmtKwh2 = (v: number) => nfmt(2, 2).format(v);
export const fmtRp = (v: number) => "Rp " + nfmt(0, 0).format(Math.round(v));export const fmtPct = (v: number) => nfmt(0, 0).format(v) + "%";

export function fmtClock(ts: string | Date): string {
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }).format(new Date(ts));
}
export function fmtDay(ts: string | Date): string {
  return new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", timeZone: "Asia/Jakarta" }).format(new Date(ts));
}
export function fmtDate(ts: string | Date): string {
  return new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Jakarta" }).format(new Date(ts));
}
export function fmtDateTime(ts: string | Date): string {
  return new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" }).format(new Date(ts));
}
export function timeAgo(ts: string | Date | null): string {
  if (!ts) return "-";
  const diff = Date.now() - new Date(ts).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "baru saja";
  if (m < 60) return `${m} menit lalu`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} jam lalu`;
  const d = Math.floor(h / 24);
  return `${d} hari lalu`;
}
export function daysUntil(ts: string | Date): number {
  return Math.ceil((new Date(ts).getTime() - Date.now()) / 86400000);
}

// ---------- fetch helper ----------
export async function pbGet<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`GET ${url} ${r.status}`);
  return r.json() as Promise<T>;
}
// Achievements dihitung server dari seluruh bacaan (300-900ms) dan dipakai Progres sekaligus Langganan;
// cache promise 60 dtk per perangkat supaya tidak dobel request tiap kedua section mount bersamaan.
const achCache = new Map<string, { at: number; p: Promise<unknown> }>();
export function getAchievements<T>(deviceId: string): Promise<T> {
  const hit = achCache.get(deviceId);
  if (hit && Date.now() - hit.at < 60000) return hit.p as Promise<T>;
  const p = pbGet<unknown>(`/api/achievements?deviceId=${deviceId}`).catch((e) => { achCache.delete(deviceId); throw e; });
  achCache.set(deviceId, { at: Date.now(), p });
  return p as Promise<T>;
}
export async function pbPost<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`POST ${url} ${r.status}`), { data: j, status: r.status });
  return j as T;
}
export async function pbDelete<T>(url: string): Promise<T> {
  const r = await fetch(url, { method: "DELETE", cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`DELETE ${url} ${r.status}`), { data: j, status: r.status });
  return j as T;
}
export async function pbApiPatch<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`PATCH ${url} ${r.status}`), { data: j, status: r.status });
  return j as T;
}

// Nilai DB berbahasa Indonesia ("Cerah", "Hujan Ringan"), nilai API berkode
// Inggris ("clear", "rain") — substring match mengikuti wxLabel di i18n.ts.
export function conditionIconKey(condition: string): "clear" | "partly" | "cloudy" | "rain" | "nodata" {
  const c = (condition ?? "").trim().toLowerCase();
  if (!c || c === "-" || c.includes("tidak ada data") || c.includes("no data")) return "nodata";
  if (c.includes("hujan") || c.includes("rain")) return "rain";
  if (c.includes("cerah berawan") || c.includes("berawan sebagian") || c.includes("partly")) return "partly";
  if (c.includes("berawan") || c.includes("cloud") || c.includes("mendung")) return "cloudy";
  if (c.includes("cerah") || c.includes("clear") || c.includes("sun")) return "clear";
  return "partly";
}
