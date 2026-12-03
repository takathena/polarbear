// GET /api/dashboard?deviceId= — semua data dashboard dalam satu panggilan (F-9, F-10, DR-22/23/26)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth, deviceVisibleTo } from "@/lib/auth";
import { locKey } from "@/lib/weather";

const JKT = 7 * 3600_000;
function jakartaDayStr(d: Date): string {
  return new Date(d.getTime() + JKT).toISOString().slice(0, 10);
}
function startOfJakartaDay(dayStr: string): Date {
  return new Date(new Date(dayStr + "T00:00:00Z").getTime() - JKT);
}

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;

  const deviceId = req.nextUrl.searchParams.get("deviceId");
  if (!deviceId) return NextResponse.json({ error: "missing_deviceId" }, { status: 400 });

  const vis = await deviceVisibleTo(user, deviceId);
  if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const device = vis.device;

  const now = new Date();
  const todayStr = jakartaDayStr(now);
  const todayStart = startOfJakartaDay(todayStr);
  const yStr = jakartaDayStr(new Date(todayStart.getTime() - 24 * 3600_000));

  const [latest, todayReadings, yesterdayDaily, last7, monthDaily, hourly7d, daily30] = await Promise.all([
    db.reading.findFirst({ where: { deviceId }, orderBy: { ts: "desc" } }),
    db.reading.findMany({ where: { deviceId, ts: { gte: todayStart } }, orderBy: { ts: "asc" } }),
    db.dailyEnergy.findUnique({ where: { deviceId_day: { deviceId, day: yStr } } }),
    db.dailyEnergy.findMany({ where: { deviceId }, orderBy: { day: "desc" }, take: 7 }),
    db.dailyEnergy.findMany({ where: { deviceId, day: { startsWith: todayStr.slice(0, 7) } }, orderBy: { day: "asc" } }),
    db.hourlyEnergy.findMany({ where: { deviceId, hourTs: { gte: new Date(now.getTime() - 7 * 24 * 3600_000) } }, orderBy: { hourTs: "asc" } }),
    db.dailyEnergy.findMany({ where: { deviceId }, orderBy: { day: "desc" }, take: 60 }),
  ]);

  const sum = (arr: { pvWh: number; loadWh: number; battChargeWh: number; battDischargeWh: number; gridImportWh: number }[]) =>
    arr.reduce(
      (acc, r) => ({
        pvKwh: acc.pvKwh + r.pvWh / 1000,
        loadKwh: acc.loadKwh + r.loadWh / 1000,
        battChargeKwh: acc.battChargeKwh + r.battChargeWh / 1000,
        battDischargeKwh: acc.battDischargeKwh + r.battDischargeWh / 1000,
        gridImportKwh: acc.gridImportKwh + r.gridImportWh / 1000,
      }),
      { pvKwh: 0, loadKwh: 0, battChargeKwh: 0, battDischargeKwh: 0, gridImportKwh: 0 }
    );

  const t = sum(todayReadings);
  const todayHemat = Math.max(0, t.pvKwh + t.battDischargeKwh - t.battChargeKwh);
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const avg7dHemat = last7.length ? last7.reduce((s, d) => s + d.hematKwh, 0) / last7.length : 0;
  const monthHematKwh = monthDaily.reduce((s, d) => s + d.hematKwh, 0);

  // bulan lalu (F-10: bulan berjalan vs bulan lalu)
  const prevMonth = new Date(Date.UTC(Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7)) - 1, 1) - JKT);
  const prevMonthStr = jakartaDayStr(prevMonth).slice(0, 7);
  const monthPrevHematKwh = daily30
    .filter((d) => d.day.startsWith(prevMonthStr))
    .reduce((s, d) => s + d.hematKwh, 0);

  // proyeksi akhir hari (F-10): pakai pola porsi PV per jam-of-day dari 7 hari terakhir
  const hourNow = new Date(now.getTime() + JKT).getUTCHours() + new Date(now.getTime() + JKT).getUTCMinutes() / 60;
  const byHour = new Map<number, number>();
  let total7 = 0;
  for (const h of hourly7d) {
    const hh = new Date(h.hourTs.getTime() + JKT).getUTCHours();
    byHour.set(hh, (byHour.get(hh) ?? 0) + h.pvWh);
    total7 += h.pvWh;
  }
  let harvestedByNow = 0;
  for (const [hh, wh] of byHour) if (hh <= hourNow) harvestedByNow += wh;
  const projHematKwh = harvestedByNow > 0 && total7 > 0
    ? Math.max(todayHemat, (todayHemat / (harvestedByNow / total7)) * 0.999)
    : null;

  // potensi jika cerah (F-10): median hemat 14 hari cerah terakhir
  const clearDays = daily30.filter((d) => d.weatherCondition === "clear").map((d) => d.hematKwh).sort((x, y) => x - y);
  const sunnyPotentialKwh = clearDays.length
    ? clearDays[Math.floor(clearDays.length / 2)]
    : null;

  const since24h = new Date(now.getTime() - 24 * 3600_000);
  const series24h = (await db.reading.findMany({ where: { deviceId, ts: { gte: since24h } }, orderBy: { ts: "asc" } }))
    .map((r) => ({ ts: r.ts.toISOString(), pvW: r.pvW, loadW: r.loadW, battW: r.battW, soc: r.soc }));

  // cuaca per lokasi device (F-8)
  let weather: unknown[] = [];
  if (device.lat != null && device.lon != null) {
    const k = locKey(device.lat, device.lon);
    weather = (await db.weatherDay.findMany({ where: { locKey: k, day: { gte: todayStr } }, orderBy: { day: "asc" }, take: 7 }))
      .map((w) => ({
        day: w.day, cloudPct: w.cloudPct, condition: w.condition,
        tempMinC: w.tempMinC, tempMaxC: w.tempMaxC, humidity: w.humidity,
        precipMm: w.precipMm, forecast: w.forecast,
      }));
  }

  // command pending untuk device (antrean write, PRD §10.1)
  const pendingCommands = await db.command.findMany({
    where: { deviceId, status: "pending" },
    select: { id: true, reg: true, value: true, label: true },
  });

  return NextResponse.json({
    device: {
      id: device.id, name: device.name, serial: device.serial, profileKey: device.profileKey,
      location: device.location, status: device.status,
      lastSeenAt: device.lastSeenAt?.toISOString() ?? null, createdAt: device.createdAt.toISOString(),
      owner: device.owner,
      subscription: device.subscription ? {
        plan: device.subscription.plan, status: device.subscription.status,
        startsAt: device.subscription.startsAt.toISOString(),
        expiresAt: device.subscription.expiresAt.toISOString(),
        priceRp: device.subscription.priceRp,
      } : null,
      latest: latest ? {
        ts: latest.ts.toISOString(), pvW: latest.pvW, loadW: latest.loadW,
        battW: latest.battW, soc: latest.soc, gridW: latest.gridW, tempC: latest.tempC,
      } : null,
    },
    rate: user.rateRpPerKwh, // DR-22: hemat_rp dihitung saat tampil dengan tarif user
    now: latest ? {
      ts: latest.ts.toISOString(), pvW: latest.pvW, loadW: latest.loadW,
      battW: latest.battW, soc: latest.soc, gridW: latest.gridW, tempC: latest.tempC,
    } : null,
    today: {
      pvKwh: round2(t.pvKwh), loadKwh: round2(t.loadKwh),
      battChargeKwh: round2(t.battChargeKwh), battDischargeKwh: round2(t.battDischargeKwh),
      gridImportKwh: round2(t.gridImportKwh), hematKwh: round2(todayHemat),
    },
    yesterday: yesterdayDaily
      ? { pvKwh: yesterdayDaily.pvKwh, loadKwh: yesterdayDaily.loadKwh, hematKwh: yesterdayDaily.hematKwh }
      : null,
    avg7dHemat: round2(avg7dHemat),
    monthHematKwh: round2(monthHematKwh),
    monthPrevHematKwh: round2(monthPrevHematKwh),
    projHematKwh: projHematKwh != null ? round2(projHematKwh) : null,
    sunnyPotentialKwh: sunnyPotentialKwh != null ? round2(sunnyPotentialKwh) : null,
    series24h,
    hourly7d: hourly7d.map((h) => ({
      hourTs: h.hourTs.toISOString(),
      pvWh: round2(h.pvWh), loadWh: round2(h.loadWh),
      hematWh: round2(Math.max(0, h.pvWh + h.battDischargeWh - h.battChargeWh)),
      battNetWh: round2(h.battDischargeWh - h.battChargeWh),
      socAvg: round2(h.socAvg),
    })),
    daily30: daily30.slice(0, 30).reverse().map((d) => ({
      day: d.day, pvKwh: d.pvKwh, loadKwh: d.loadKwh, hematKwh: d.hematKwh,
      battChargeKwh: d.battChargeKwh, battDischargeKwh: d.battDischargeKwh, gridImportKwh: d.gridImportKwh,
    })),
    weather,
    pendingCommands,
    spark: hourly7d.slice(-24).map((h) => h.pvWh),
  });
}
