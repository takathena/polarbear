/**
 * PolarBear seed — demo data realistis 30 hari + akun + profil register map.
 * Jalankan: bun scripts/seed.ts   (DATABASE_URL wajib ada di .env)
 *
 * Akun demo:
 *   owner@polarbear.id / polarbear123  (admin)
 *   budi@contoh.id    / budi12345     (client)
 */
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/lib/password";
import { genDeviceToken, sha256Hex, encryptToken } from "../src/lib/token";

const db = new PrismaClient();

// ---------- deterministic RNG ----------
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const JKT_OFFSET_MS = 7 * 3600 * 1000;
function jakartaDayStr(d: Date): string {
  const j = new Date(d.getTime() + JKT_OFFSET_MS);
  return j.toISOString().slice(0, 10);
}
function minuteOfDayJakarta(d: Date): number {
  const j = new Date(d.getTime() + JKT_OFFSET_MS);
  return j.getUTCHours() * 60 + j.getUTCMinutes();
}
function locKeyOf(lat: number, lon: number): string {
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

// ---------- profiles (format PRD §9; register dari server.py/main.py v1.5 teruji) ----------
// Writable (F-5, DR-24): "Sering Dipakai" tanpa danger; "Lanjutan (berisiko)" = danger:true
const WRITABLE_5000ES = [
  { id: "output_source_priority", label: "Prioritas Sumber Output", reg: 1, options: ["SBU", "SOL", "UTI"], danger: false, dangerNote: "SOL = hanya PV; malam hari output mati." },
  { id: "charger_source_priority", label: "Prioritas Sumber Charger", reg: 2, options: ["PV first", "PV+Utility", "PV only"], danger: false },
  { id: "uti_out_start", label: "Jam Mulai PLN (output)", reg: 3, min: 0, max: 23, step: 1, scale: 1, danger: false },
  { id: "uti_out_end", label: "Jam Selesai PLN (output)", reg: 4, min: 0, max: 23, step: 1, scale: 1, danger: false },
  { id: "buzzer", label: "Buzzer Alarm", reg: 22, type: "bool", danger: false },
  { id: "ac_charge_max_a", label: "Batas Arus AC Charge (A)", reg: 34, min: 10, max: 130, step: 1, scale: 1, danger: true, dangerNote: "Arus charge dari PLN. Terlalu tinggi dapat memicu breaker dan merusak baterai." },
  { id: "bulk_v", label: "Voltase Bulk (V)", reg: 35, min: 50.0, max: 58.0, step: 0.1, scale: 0.1, danger: true, dangerNote: "Voltase charge cepat. Salah set = overcharge baterai." },
  { id: "float_v", label: "Voltase Float (V)", reg: 36, min: 50.0, max: 56.0, step: 0.1, scale: 0.1, danger: true, dangerNote: "Voltase jaga. Salah set memperpendek umur baterai." },
  { id: "low_v", label: "Voltase Cut-off Low (V)", reg: 37, min: 44.4, max: 51.4, step: 0.1, scale: 0.1, danger: true, dangerNote: "Terlalu rendah = deep discharge baterai rusak." },
];

// Decoder raw v2 (F-4, DR-01) — dari firmware generik: input_raw[90] + holding_raw[45]
const DECODER_5000ES = {
  input: [
    { i: 0, k: "status", t: "u16", s: 1 },
    { i: 1, k: "pv1_v", t: "u16", s: 0.1 },
    { i: 2, k: "pv2_v", t: "u16", s: 0.1 },
    { i: 3, k: "pv1_w", t: "u32", s: 0.1 },
    { i: 5, k: "pv2_w", t: "u32", s: 0.1 },
    { i: 7, k: "pv1_a", t: "u16", s: 0.1 },
    { i: 8, k: "pv2_a", t: "u16", s: 0.1 },
    { i: 9, k: "out_w", t: "u32", s: 0.1 },
    { i: 11, k: "out_va", t: "u32", s: 0.1 },
    { i: 13, k: "acchr_w", t: "u32", s: 0.1 },
    { i: 17, k: "bat_v", t: "u16", s: 0.01 },
    { i: 18, k: "soc", t: "u16", s: 1 },
    { i: 19, k: "bus_v", t: "u16", s: 0.1 },
    { i: 20, k: "grid_v", t: "u16", s: 0.1 },
    { i: 22, k: "out_v", t: "u16", s: 0.1 },
    { i: 25, k: "inv_temp", t: "u16", s: 0.1 },
    { i: 26, k: "dcdc_temp", t: "u16", s: 0.1 },
    { i: 27, k: "load_pct", t: "u16", s: 0.1 },
    { i: 34, k: "out_a", t: "s16", s: 0.1 },
    { i: 36, k: "acin_w", t: "s32", s: 0.1 },
    { i: 40, k: "fault", t: "u16", s: 1 },
    { i: 41, k: "warning", t: "u16", s: 1 },
    { i: 48, k: "epv1_today", t: "u32", s: 0.1 },
    { i: 52, k: "epv2_today", t: "u32", s: 0.1 },
    { i: 56, k: "acchr_kwh_today", t: "u32", s: 0.1 },
    { i: 60, k: "bat_dis_kwh_today", t: "u32", s: 0.1 },
    { i: 64, k: "acdis_kwh_today", t: "u32", s: 0.1 },
    { i: 68, k: "acchr_a", t: "u16", s: 0.1 },
    { i: 77, k: "bat_w", t: "s32", s: 0.1 },
    { i: 80, k: "overcharge", t: "u16", s: 1 },
  ],
  holding: [
    { i: 1, k: "output_source_priority" },
    { i: 2, k: "charger_source_priority" },
    { i: 22, k: "buzzer" },
    { i: 34, k: "ac_charge_max_a" },
    { i: 35, k: "bulk_v" },
    { i: 36, k: "float_v" },
    { i: 37, k: "low_v" },
  ],
};

const METRICS_5000ES = [
  { name: "PV1 Voltage", register: "0x0001", unit: "V", access: "R" },
  { name: "PV Power (1+2)", register: "0x0003–6", unit: "W", access: "R" },
  { name: "Output Power", register: "0x0009–A", unit: "W", access: "R" },
  { name: "AC Charge Power", register: "0x000D–E", unit: "W", access: "R" },
  { name: "Battery Voltage", register: "0x0011", unit: "V", access: "R" },
  { name: "Battery SOC", register: "0x0012", unit: "%", access: "R" },
  { name: "Grid Voltage", register: "0x0014", unit: "V", access: "R" },
  { name: "Inverter Temp", register: "0x0019", unit: "°C", access: "R" },
  { name: "Grid Import Power", register: "0x0024–5", unit: "W", access: "R" },
  { name: "Fault Code", register: "0x0028", unit: "-", access: "R" },
  { name: "EPV Today", register: "0x0030–7", unit: "kWh", access: "R" },
  { name: "AC Charge Today", register: "0x0038–9", unit: "kWh", access: "R" },
  { name: "Bat Discharge Today", register: "0x003C–D", unit: "kWh", access: "R" },
  { name: "Battery Power", register: "0x004D–E", unit: "W", access: "R" },
  { name: "Output Source Priority", register: "H 0x0001", unit: "-", access: "R/W" },
  { name: "Charger Source Priority", register: "H 0x0002", unit: "-", access: "R/W" },
  { name: "Max Charge Current", register: "H 0x0022", unit: "A", access: "R/W" },
  { name: "Bulk / Float / Low V", register: "H 0x0023–5", unit: "V", access: "R/W" },
];

const PROFILES = [
  {
    key: "growatt-spf-5000-es",
    vendor: "Growatt",
    model: "SPF 5000 ES",
    description: "Off-grid hybrid 5 kW. Baca/tulis Modbus RS485 tervalidasi di lapangan (v1.5).",
    writable: WRITABLE_5000ES,
    decoder: DECODER_5000ES,
    metrics: METRICS_5000ES,
  },
  {
    key: "growatt-spf-6000-plus",
    vendor: "Growatt",
    model: "SPF 6000 Plus",
    description: "Off-grid hybrid 6 kW. Fisik terpasang; write diaktifkan bertahap setelah cocok LCD (DR-17).",
    writable: WRITABLE_5000ES.map((w) => ({ ...w })),
    decoder: DECODER_5000ES,
    metrics: METRICS_5000ES,
  },
  {
    key: "deye-sun-6k-og03",
    vendor: "Deye",
    model: "SUN-6.6K-OG03LP1-EU-AM2",
    description: "Register map seri OG belum publik. Menunggu protokol resmi (DR-16); profil monitoring-only (write: []).",
    writable: [],
    decoder: { input: [], holding: [] },
    metrics: [
      { name: "PV Power", register: "TBD (scan)", unit: "W", access: "R" },
      { name: "Load Power", register: "TBD (scan)", unit: "W", access: "R" },
      { name: "Battery SOC", register: "TBD (scan)", unit: "%", access: "R" },
    ],
  },
];

// ---------- master data (konfigurasi wajib, bukan data demo) ----------
const APP_SETTINGS = [
  { key: "server_url", value: process.env.SERVER_URL || "http://localhost:3000" },
  { key: "weather_thresholds", value: JSON.stringify({ clearMaxPct: 30, rainMinPct: 70 }) },
];

/** Isi hanya profil inverter + app settings. Tidak menyentuh user/device/reading.
 *  Jalankan: npx tsx scripts/seed.ts --master-only */
async function seedMaster() {
  for (const p of PROFILES) {
    const data = {
      key: p.key, vendor: p.vendor, model: p.model, protocol: "modbus-rtu", baudrate: 9600,
      description: p.description,
      writableJson: JSON.stringify(p.writable),
      metricsJson: JSON.stringify(p.metrics),
      decoderJson: JSON.stringify(p.decoder),
    };
    await db.profile.upsert({ where: { key: p.key }, update: data, create: data });
  }
  for (const s of APP_SETTINGS) {
    await db.appSetting.upsert({ where: { key: s.key }, update: { value: s.value }, create: s });
  }
  console.log("MASTER OK", JSON.stringify({
    profiles: await db.profile.count(),
    settings: await db.appSetting.count(),
    users: await db.user.count(),
    devices: await db.device.count(),
  }));
}

// ---------- simulator ----------
type SimCfg = {
  seed: number; pvPeakW: number; batteryKwh: number; profile: "house" | "shop";
  weather: Map<string, { factor: number; condition: string; cloud: number }>;
};

function simulateDay(cfg: SimCfg, dayStartUtc: Date, rows: any[]) {
  const rnd = mulberry32(cfg.seed + dayStartUtc.getTime() / 86400000);
  const wf = cfg.weather.get(jakartaDayStr(dayStartUtc)) ?? { factor: 0.7, condition: "partly", cloud: 50 };
  const DT = 5; // minutes
  let soc = 52 + rnd() * 8;
  let cloudNoise = 1;
  for (let m = 0; m < 1440; m += DT) {
    const ts = new Date(dayStartUtc.getTime() + m * 60000);
    const minute = minuteOfDayJakarta(ts);
    const h = minute / 60;

    const sunrise = 350, sunset = 1090;
    let sun = 0;
    if (minute > sunrise && minute < sunset) {
      const x = (minute - sunrise) / (sunset - sunrise);
      sun = Math.sin(Math.PI * x) ** 1.25;
    }
    const target = wf.factor * (0.72 + 0.28 * rnd());
    cloudNoise = cloudNoise + (target - cloudNoise) * 0.06;
    const pvW = Math.max(0, Math.round(cfg.pvPeakW * sun * Math.min(1, cloudNoise) * (0.96 + 0.08 * rnd())));

    let loadW = 150 + (rnd() < 0.12 ? 130 : 0);
    if (cfg.profile === "house") {
      if (h >= 5.5 && h < 8.5) loadW += 380 * Math.exp(-((h - 6.7) ** 2) / 1.2) + 60;
      if (h >= 11 && h < 14.5) loadW += 240 + 80 * rnd();
      if (h >= 17.5 && h < 22.5) loadW += 520 * Math.exp(-((h - 19.4) ** 2) / 2.6) + 90;
      loadW += 50 * rnd();
    } else {
      if (h >= 7.5 && h < 17.5) loadW += 750 + (rnd() < 0.18 ? 1400 : 0);
      if (h >= 18 && h < 21.5) loadW += 260 + 60 * rnd();
      loadW += 60 * rnd();
    }
    loadW = Math.round(loadW);

    let battW = 0, gridW = 0;
    const surplus = pvW - loadW;
    const maxChargeW = Math.round(cfg.batteryKwh * 1000 * 0.5);
    const maxDischargeW = Math.round(cfg.batteryKwh * 1000 * 0.6);
    if (surplus >= 0 && soc < 100) {
      const c = Math.min(surplus, maxChargeW);
      battW = -c;
      soc += (c * DT / 60 / (cfg.batteryKwh * 1000)) * 100;
      if (soc >= 100) { battW = -Math.max(0, surplus - 120); soc = 100; }
    } else if (surplus < 0) {
      let deficit = -surplus;
      if (soc > 18) {
        const d = Math.min(deficit, maxDischargeW);
        battW = d;
        soc -= (d * DT / 60 / (cfg.batteryKwh * 1000)) * 100;
        deficit -= d;
      }
      if (deficit > 0 && soc < 24 && (h >= 22 || h < 5)) {
        const g = Math.min(deficit + 450, 4000);
        gridW = g; battW = -Math.min(450, g); soc += (Math.min(450, g) * DT / 60 / (cfg.batteryKwh * 1000)) * 100;
      }
    }
    soc = Math.min(100, Math.max(12, soc));
    const tempC = Math.round((26 + 9 * sun * wf.factor + (cfg.profile === "shop" ? 4 : 0) + 2 * rnd()) * 10) / 10;

    const kw = DT / 60;
    rows.push({
      ts, pvW, loadW, battW, soc: Math.round(soc * 10) / 10, gridW, gridV: gridW > 0 ? 228 : 0,
      batV: Math.round((48 + (soc - 50) * 0.06) * 100) / 100, fault: 0, tempC,
      pvWh: pvW * kw, loadWh: loadW * kw,
      battChargeWh: battW < 0 ? -battW * kw : 0,
      battDischargeWh: battW > 0 ? battW * kw : 0,
      gridImportWh: gridW > 0 ? gridW * kw : 0,
    });
  }
}

async function main() {
  if (process.argv.includes("--master-only")) {
    await seedMaster();
    return;
  }
  await db.audit.deleteMany();
  await db.command.deleteMany();
  await db.alert.deleteMany();
  await db.reading.deleteMany();
  await db.hourlyEnergy.deleteMany();
  await db.dailyEnergy.deleteMany();
  await db.deviceSettings.deleteMany();
  await db.subscription.deleteMany();
  await db.device.deleteMany();
  await db.profile.deleteMany();
  await db.session.deleteMany();
  await db.user.deleteMany();
  await db.appSetting.deleteMany();
  await db.weatherDay.deleteMany();

  // --- users (DR-30: password scrypt, min 8) ---
  const owner = await db.user.create({
    data: {
      name: "Owner PolarBear", email: "owner@polarbear.id", role: "admin", locale: "id",
      rateRpPerKwh: 1444.7, passwordHash: hashPassword("polarbear123"),
      telegramEnabled: false, telegramEvents: "fault,warning,offline,low_soc",
    },
  });
  const budi = await db.user.create({
    data: {
      name: "Budi Santoso", email: "budi@contoh.id", role: "client", locale: "id",
      rateRpPerKwh: 1444.7, passwordHash: hashPassword("budi12345"),
      telegramEnabled: false, telegramEvents: "fault,offline,low_soc",
    },
  });

  // --- profiles ---
  for (const p of PROFILES) {
    await db.profile.create({
      data: {
        key: p.key, vendor: p.vendor, model: p.model, protocol: "modbus-rtu", baudrate: 9600,
        description: p.description,
        writableJson: JSON.stringify(p.writable),
        metricsJson: JSON.stringify(p.metrics),
        decoderJson: JSON.stringify(p.decoder),
      },
    });
  }

  // --- cuaca 30 hari lalu + 7 ke depan, per lokasi (F-8) ---
  const LOCATIONS = [
    { label: "Rumah — Bandung", lat: -6.914444, lon: 107.606667 },
    { label: "Kedai Kopi Senja — Jakarta", lat: -6.2088, lon: 106.8456 },
    { label: "Toko Ladang — Depok", lat: -6.4, lon: 106.816666 },
  ];
  const weather = new Map<string, { factor: number; condition: string; cloud: number }>();
  const wrnd = mulberry32(20261202);
  const conditions = [
    { c: "clear", cloud: [4, 22], f: [0.88, 1.0], w: 0.34 },
    { c: "partly", cloud: [32, 62], f: [0.55, 0.85], w: 0.3 },
    { c: "cloudy", cloud: [66, 85], f: [0.3, 0.5], w: 0.21 },
    { c: "rain", cloud: [80, 97], f: [0.14, 0.3], w: 0.15 },
  ];
  const pick = () => {
    const r = wrnd();
    let acc = 0;
    for (const c of conditions) { acc += c.w; if (r <= acc) return c; }
    return conditions[1];
  };
  const now = new Date();
  const shifted = new Date(now.getTime() + JKT_OFFSET_MS);
  const todayJkt = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - JKT_OFFSET_MS
  );
  const perLoc = new Map<string, Map<string, { factor: number; condition: string; cloud: number }>>();
  for (const loc of LOCATIONS) {
    const key = locKeyOf(loc.lat, loc.lon);
    const days = new Map<string, { factor: number; condition: string; cloud: number }>();
    for (let i = -29; i <= 6; i++) {
      const d = new Date(todayJkt.getTime() + i * 86400000);
      const cond = pick();
      const cloud = cond.cloud[0] + wrnd() * (cond.cloud[1] - cond.cloud[0]);
      const factor = cond.f[0] + wrnd() * (cond.f[1] - cond.f[0]);
      const entry = { factor, condition: cond.c, cloud: Math.round(cloud) };
      days.set(jakartaDayStr(d), entry);
      weather.set(jakartaDayStr(d) + "|" + key, entry);
      await db.weatherDay.create({
        data: {
          locKey: key, day: jakartaDayStr(d), cloudPct: Math.round(cloud), condition: cond.c,
          tempMinC: Math.round((22.5 + wrnd() * 2.5) * 10) / 10,
          tempMaxC: Math.round((30 + wrnd() * 4.5) * 10) / 10,
          humidity: Math.round(62 + wrnd() * 28),
          windKph: Math.round(6 + wrnd() * 14),
          precipMm: cond.c === "rain" ? Math.round(wrnd() * 22) : 0,
          forecast: i > 0,
        },
      });
    }
    perLoc.set(key, days);
  }

  // --- devices (token: pb_+32, SHA-256 di DB, salinan AES utk reveal admin) ---
  const mkDevice = async (opts: {
    name: string; serial: string; profileKey: string; location: string;
    lat: number; lon: number; ownerUserId: string | null; status: string; lastSeenMinAgo: number | null;
  }) => {
    const token = genDeviceToken();
    return db.device.create({
      data: {
        name: opts.name, serial: opts.serial, profileKey: opts.profileKey,
        tokenHash: sha256Hex(token), tokenEnc: encryptToken(token),
        location: opts.location, lat: opts.lat, lon: opts.lon,
        ownerUserId: opts.ownerUserId,
        status: opts.status,
        lastSeenAt: opts.lastSeenMinAgo != null ? new Date(now.getTime() - opts.lastSeenMinAgo * 60000) : null,
      },
      include: { settings: true },
    });
  };

  const d1 = await mkDevice({
    name: "Inverter Garasi", serial: "GW5K-SPF-8821", profileKey: "growatt-spf-5000-es",
    location: "Rumah — Bandung", lat: LOCATIONS[0].lat, lon: LOCATIONS[0].lon,
    ownerUserId: budi.id, status: "online", lastSeenMinAgo: 2,
  });
  const d2 = await mkDevice({
    name: "Inverter Rooftop", serial: "GW6K-PLUS-4410", profileKey: "growatt-spf-6000-plus",
    location: "Kedai Kopi Senja — Jakarta", lat: LOCATIONS[1].lat, lon: LOCATIONS[1].lon,
    ownerUserId: budi.id, status: "online", lastSeenMinAgo: 3,
  });
  const d3 = await mkDevice({
    name: "Inverter Toko Baru", serial: "DEYE-66K-OG-2201", profileKey: "deye-sun-6k-og03",
    location: "Toko Ladang — Depok", lat: LOCATIONS[2].lat, lon: LOCATIONS[2].lon,
    ownerUserId: null, status: "offline", lastSeenMinAgo: null,
  });

  await db.subscription.create({
    data: {
      deviceId: d1.id, plan: "m6", status: "active",
      startsAt: new Date(now.getTime() - 30 * 86400000),
      expiresAt: new Date(now.getTime() + 150 * 86400000),
      priceRp: 800000,
    },
  });
  await db.subscription.create({
    data: {
      deviceId: d2.id, plan: "m3", status: "active",
      startsAt: new Date(now.getTime() - 12 * 86400000),
      expiresAt: new Date(now.getTime() + 78 * 86400000),
      priceRp: 450000,
    },
  });

  await db.deviceSettings.create({
    data: {
      deviceId: d1.id,
      values: JSON.stringify({
        output_source_priority: "SBU", charger_source_priority: "PV first",
        uti_out_start: 22, uti_out_end: 5, buzzer: true,
        ac_charge_max_a: 10, bulk_v: 56.4, float_v: 54.0, low_v: 46.0,
      }),
    },
  });
  await db.deviceSettings.create({
    data: {
      deviceId: d2.id,
      values: JSON.stringify({
        output_source_priority: "SBU", charger_source_priority: "PV first",
        uti_out_start: 23, uti_out_end: 4, ac_charge_max_a: 8, bulk_v: 56.4, float_v: 54.0, low_v: 46.0,
      }),
    },
  });

  // --- generate readings ---
  const DAYS1 = 30, DAYS2 = 14;
  async function genDevice(deviceId: string, cfg: SimCfg, days: number, locKey: string) {
    const rows: any[] = [];
    for (let i = -days + 1; i <= 0; i++) {
      const dayStart = new Date(todayJkt.getTime() + i * 86400000);
      const end = i === 0 ? now.getTime() : dayStart.getTime() + 86400000;
      const before = rows.length;
      simulateDay(cfg, dayStart, rows);
      for (let k = before; k < rows.length; k++) {
        if (rows[k].ts.getTime() > end) { rows.splice(k); break; }
      }
    }
    for (let i = 0; i < rows.length; i += 500) {
      await db.reading.createMany({ data: rows.slice(i, i + 500).map((r) => ({ ...r, deviceId })) });
    }
    const hourly = new Map<string, any>();
    for (const r of rows) {
      const hourTs = new Date(Math.floor(r.ts.getTime() / 3600000) * 3600000);
      const k = hourTs.toISOString();
      const e = hourly.get(k) ?? { deviceId, hourTs, pvWh: 0, loadWh: 0, battChargeWh: 0, battDischargeWh: 0, gridImportWh: 0, socSum: 0, n: 0 };
      e.pvWh += r.pvWh; e.loadWh += r.loadWh; e.battChargeWh += r.battChargeWh; e.battDischargeWh += r.battDischargeWh;
      e.gridImportWh += r.gridImportWh; e.socSum += r.soc; e.n++;
      hourly.set(k, e);
    }
    const hRows = [...hourly.values()].map((e) => ({
      deviceId, hourTs: e.hourTs, pvWh: e.pvWh, loadWh: e.loadWh, battChargeWh: e.battChargeWh,
      battDischargeWh: e.battDischargeWh, gridImportWh: e.gridImportWh, socAvg: e.socSum / e.n,
    }));
    for (let i = 0; i < hRows.length; i += 500) {
      await db.hourlyEnergy.createMany({ data: hRows.slice(i, i + 500) });
    }
    const daily = new Map<string, any>();
    for (const r of rows) {
      const day = jakartaDayStr(r.ts);
      const e = daily.get(day) ?? { day, pvKwh: 0, loadKwh: 0, battChargeKwh: 0, battDischargeKwh: 0, gridImportKwh: 0 };
      e.pvKwh += r.pvWh / 1000; e.loadKwh += r.loadWh / 1000; e.battChargeKwh += r.battChargeWh / 1000;
      e.battDischargeKwh += r.battDischargeWh / 1000; e.gridImportKwh += r.gridImportWh / 1000;
      daily.set(day, e);
    }
    for (const e of daily.values()) {
      const hemat = Math.max(0, e.pvKwh + e.battDischargeKwh - e.battChargeKwh);
      const w = perLoc.get(locKey)!.get(e.day)!;
      await db.dailyEnergy.create({
        data: {
          deviceId, day: e.day,
          pvKwh: Math.round(e.pvKwh * 100) / 100, loadKwh: Math.round(e.loadKwh * 100) / 100,
          battChargeKwh: Math.round(e.battChargeKwh * 100) / 100, battDischargeKwh: Math.round(e.battDischargeKwh * 100) / 100,
          gridImportKwh: Math.round(e.gridImportKwh * 100) / 100,
          hematKwh: Math.round(hemat * 100) / 100,
          weatherCondition: w.condition, cloudPct: w.cloud,
        },
      });
    }
  }

  await genDevice(d1.id, { seed: 4211, pvPeakW: 4300, batteryKwh: 10.2, profile: "house", weather }, DAYS1, locKeyOf(LOCATIONS[0].lat, LOCATIONS[0].lon));
  await genDevice(d2.id, { seed: 9177, pvPeakW: 5100, batteryKwh: 15.4, profile: "shop", weather }, DAYS2, locKeyOf(LOCATIONS[1].lat, LOCATIONS[1].lon));

  // --- riwayat command (read-back OK) + audit ---
  await db.command.create({
    data: {
      deviceId: d1.id, reg: 34, value: 10, label: "Batas Arus AC Charge (A)",
      oldShown: "20", status: "ack_ok", detail: "via UI oleh admin",
      createdAt: new Date(now.getTime() - 8 * 3600000), sentAt: new Date(now.getTime() - 8 * 3600000 + 2000),
      resultAt: new Date(now.getTime() - 8 * 3600000 + 6000), resultDetail: "read-back: 10",
    },
  });
  await db.command.create({
    data: {
      deviceId: d2.id, reg: 2, value: 0, label: "Prioritas Sumber Charger",
      oldShown: "PV+Utility", status: "ack_ok", detail: "via UI oleh admin",
      createdAt: new Date(now.getTime() - 3 * 86400000), sentAt: new Date(now.getTime() - 3 * 86400000 + 2000),
      resultAt: new Date(now.getTime() - 3 * 86400000 + 6000), resultDetail: "read-back: 0",
    },
  });

  const auditRows = [
    { userId: owner.id, actor: "login:owner@polarbear.id", action: "login_ok", ts: new Date(now.getTime() - 9 * 3600000) },
    { deviceId: d1.id, userId: owner.id, actor: "admin", action: "onboard", target: "Inverter Garasi (GW5K-SPF-8821)", newVal: "growatt-spf-5000-es", detail: "token digenerate, tampil 1x", ts: new Date(now.getTime() - 8.5 * 3600000) },
    { deviceId: d1.id, userId: owner.id, actor: "admin", action: "write_setting", target: "Batas Arus AC Charge (A) (reg 34)", oldVal: "20", newVal: "10", status: "queued", detail: "read-back OK oleh device", ts: new Date(now.getTime() - 8 * 3600000) },
    { deviceId: d2.id, userId: owner.id, actor: "admin", action: "subscription_renew", oldVal: "2026-12-01", newVal: "2027-02-19", detail: "+90 hari", ts: new Date(now.getTime() - 3 * 86400000) },
    { deviceId: d2.id, userId: owner.id, actor: "admin", action: "device_assign", target: "Inverter Rooftop", newVal: "budi@contoh.id", ts: new Date(now.getTime() - 3 * 86400000 + 60000) },
    { userId: budi.id, actor: "login:budi@contoh.id", action: "login_ok", ts: new Date(now.getTime() - 5 * 3600000) },
    { deviceId: d1.id, userId: budi.id, actor: "client:budi@contoh.id", action: "device_location", target: "Inverter Garasi", newVal: "Rumah — Bandung (-6.91,107.61)", detail: "cuaca disinkronkan", ts: new Date(now.getTime() - 4 * 3600000) },
  ];
  for (const r of auditRows) await db.audit.create({ data: r });

  // --- scripted alerts ---
  const alerts = [
    { deviceId: d1.id, type: "low_soc", severity: "warning", hoursAgo: 26, message: "SOC 19% pukul 02:10 — baterai hampir habis, AC-charge fallback aktif." },
    { deviceId: d1.id, type: "device_offline", severity: "critical", hoursAgo: 76, message: "Gateway offline 45 menit — koneksi WiFi terputus (auto-reconnect berhasil)." },
    { deviceId: d1.id, type: "info", severity: "info", hoursAgo: 74, message: "Gateway kembali online — 44 menit data ditangguhkan di buffer offline, sudah dikirim." },
    { deviceId: d2.id, type: "subscription_reminder", severity: "info", hoursAgo: 6 * 24, message: "Langganan Inverter Rooftop berakhir dalam 7 hari (H-7)." },
    { deviceId: d2.id, type: "high_temp", severity: "warning", hoursAgo: 99, message: "Suhu inverter 51°C — ventilasi ruang perlu diperiksa." },
    { deviceId: d2.id, type: "over_load", severity: "warning", hoursAgo: 17, message: "Beban 5.9 kW > 90% kapasitas inverter selama 4 menit." },
    { deviceId: d1.id, type: "setting_changed", severity: "info", hoursAgo: 8, message: "Pengaturan \"Batas Arus AC Charge (A)\" diubah 20 → 10 oleh admin — read-back OK." },
    { deviceId: d1.id, type: "info", severity: "info", hoursAgo: 200, message: "Gateway terhubung pertama kali — provisioning selesai." },
  ];
  for (const a of alerts) {
    await db.alert.create({
      data: {
        deviceId: a.deviceId, type: a.type, severity: a.severity, message: a.message,
        ts: new Date(now.getTime() - a.hoursAgo * 3600000), delivered: true,
        readAt: a.hoursAgo > 48 ? new Date(now.getTime() - (a.hoursAgo - 1) * 3600000) : null,
      },
    });
  }

  // --- app settings ---
  for (const s of APP_SETTINGS) await db.appSetting.create({ data: s });

  const counts = {
    users: await db.user.count(),
    devices: await db.device.count(),
    readings: await db.reading.count(),
    hourly: await db.hourlyEnergy.count(),
    daily: await db.dailyEnergy.count(),
    alerts: await db.alert.count(),
    audit: await db.audit.count(),
    weather: await db.weatherDay.count(),
  };
  console.log("SEED OK", JSON.stringify(counts));
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
