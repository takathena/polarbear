// PolarBear weather — Open-Meteo tanpa API key (F-8, DR-05), cache per lokasi ±1 jam
import { db } from "./db";

export function locKey(lat: number, lon: number): string {
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

function conditionOf(cloud: number, precip: number, clearMax: number, overcastMin: number): string {
  if (cloud > overcastMin && precip >= 1) return "rain";
  if (cloud < clearMax) return "clear";
  if (cloud < (clearMax + overcastMin) / 2 + 10) return "partly";
  return "cloudy";
}

async function thresholds(): Promise<{ clearMax: number; overcastMin: number }> {
  const row = await db.appSetting.findUnique({ where: { key: "weather_thresholds" } });
  const t = row ? JSON.parse(row.value) : { clearMaxPct: 30, rainMinPct: 70 };
  return { clearMax: t.clearMaxPct ?? 30, overcastMin: t.rainMinPct ?? 70 };
}

// Ambil & simpan prakiraan (dan 1 hari terakhir sebagai "recorded") untuk satu lokasi.
// Gagal → return false, pemanggil memakai data lama (F-8 kriteria: dashboard tidak error).
export async function refreshWeather(locKeyStr: string): Promise<boolean> {
  const [latS, lonS] = locKeyStr.split(",");
  const lat = Number(latS), lon = Number(lonS);
  if (!isFinite(lat) || !isFinite(lon)) return false;
  const { clearMax, overcastMin } = await thresholds();
  const url = "https://api.open-meteo.com/v1/forecast"
    + `?latitude=${lat}&longitude=${lon}`
    + "&daily=weather_code,temperature_2m_max,temperature_2m_min,cloud_cover_mean,precipitation_sum,wind_speed_10m_max,relative_humidity_2m_mean"
    + "&past_days=1&forecast_days=7&timezone=auto";
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 10000);
  let data: {
    daily?: {
      time: string[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[];
      cloud_cover_mean: number[]; precipitation_sum: number[]; wind_speed_10m_max: number[];
      relative_humidity_2m_mean: number[];
    };
  };
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) return false;
    data = await r.json();
  } catch {
    return false;
  } finally {
    clearTimeout(to);
  }
  const d = data.daily;
  if (!d?.time?.length) return false;
  const todayStr = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
  for (let i = 0; i < d.time.length; i++) {
    const cloud = d.cloud_cover_mean?.[i] ?? 50;
    const precip = d.precipitation_sum?.[i] ?? 0;
    const payload = {
      locKey: locKeyStr, day: d.time[i],
      cloudPct: Math.round(cloud),
      condition: conditionOf(cloud, precip, clearMax, overcastMin),
      tempMinC: Math.round((d.temperature_2m_min?.[i] ?? 0) * 10) / 10,
      tempMaxC: Math.round((d.temperature_2m_max?.[i] ?? 0) * 10) / 10,
      humidity: Math.round(d.relative_humidity_2m_mean?.[i] ?? 70),
      windKph: Math.round((d.wind_speed_10m_max?.[i] ?? 0) * 10) / 10,
      precipMm: precip,
      forecast: d.time[i] > todayStr,
    };
    await db.weatherDay.upsert({
      where: { locKey_day: { locKey: locKeyStr, day: d.time[i] } },
      update: payload, create: payload,
    }).catch(() => {});
  }
  return true;
}

// Refresh semua lokasi unik milik device yang punya koordinat (job per jam)
export async function refreshAllWeather(): Promise<number> {
  const devices = await db.device.findMany({ where: { lat: { not: null }, lon: { not: null } }, select: { lat: true, lon: true } });
  const keys = [...new Set(devices.map((d) => locKey(d.lat!, d.lon!)))];
  let ok = 0;
  for (const k of keys) {
    if (await refreshWeather(k)) ok += 1;
  }
  return ok;
}
