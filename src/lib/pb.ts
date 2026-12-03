// PolarBear shared helpers: types, formatters, monochrome palette, fetchers

export type Lang = "id" | "en";
export type ViewKey =
  | "dashboard" | "devices" | "alerts" | "reports" | "subscription" | "settings" | "admin";

export type SessionUser = {
  id: string; name: string; email: string; role: "client" | "admin"; rateRpPerKwh: number;
  locale: "id" | "en";
  botToken: string | null; chatId: string | null; telegramEnabled: boolean; telegramEvents: string;
};

export type DeviceRow = {
  id: string; name: string; serial: string | null; tokenMask: string; profileKey: string;
  location: string | null; lat: number | null; lon: number | null;
  status: string; lastSeenAt: string | null; createdAt: string;
  owner: { id: string; name: string; email: string } | null;
  subscription: { plan: string; status: string; startsAt: string; expiresAt: string; priceRp: number; daysLeft?: number } | null;
  latest?: { ts: string; pvW: number; loadW: number; battW: number; soc: number; gridW: number; tempC: number } | null;
};

export type ProfileWritable = {
  id: string; label: string; options?: string[]; min?: number; max?: number; step?: number;
  type?: string; danger?: boolean; dangerNote?: string;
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
  weather: WeatherRow[];
  pendingCommands?: { id: string; reg: number; value: number; label: string }[];
  spark: number[];
};

// ---------- monochrome palette ----------
export function mono(theme: "light" | "dark") {
  if (theme === "dark") {
    return {
      fg: "#f5f5f5", muted: "#a3a3a3", grid: "#262626", zeroline: "#404040",
      series: ["#fafafa", "#bdbdbd", "#8a8a8a", "#5c5c5c"],
      fill: "rgba(250,250,250,0.10)",
      tooltipBg: "rgba(23,23,23,0.95)", font: "#e5e5e5",
    };
  }
  return {
    fg: "#171717", muted: "#737373", grid: "#ececec", zeroline: "#d4d4d4",
    series: ["#171717", "#595959", "#8c8c8c", "#bfbfbf"],
    fill: "rgba(23,23,23,0.08)",
    tooltipBg: "rgba(255,255,255,0.97)", font: "#171717",
  };
}

// ---------- formatters (id-ID style: 1.234,5) ----------
const nfmt = (min = 0, max = 1) => new Intl.NumberFormat("id-ID", { minimumFractionDigits: min, maximumFractionDigits: max });
export const fmtInt = (v: number) => nfmt(0, 0).format(v);
export const fmtW = (v: number) => fmtInt(Math.round(v));
export const fmtKwh = (v: number) => nfmt(1, 1).format(v);
export const fmtKwh2 = (v: number) => nfmt(2, 2).format(v);
export const fmtRp = (v: number) => "Rp " + nfmt(0, 0).format(Math.round(v));
export const fmtPct = (v: number) => nfmt(0, 0).format(v) + "%";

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

export const PLAN_DAYS: Record<string, number> = { m1: 30, m3: 90, m6: 180, m12: 365 };

export function conditionIconKey(condition: string): "clear" | "partly" | "cloudy" | "rain" {
  if (condition === "clear" || condition === "partly" || condition === "cloudy" || condition === "rain") return condition;
  return "partly";
}
