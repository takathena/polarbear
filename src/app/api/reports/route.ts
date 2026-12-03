// GET /api/reports?deviceId=&month=YYYY-MM — laporan bulanan per sumber (DR-21, F-9/F-10)
// hemat_rp dihitung saat tampil dengan tarif user (DR-22)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth, deviceVisibleTo } from "@/lib/auth";

const JKT = 7 * 3600_000;
function currentJakartaMonth(): string {
  return new Date(Date.now() + JKT).toISOString().slice(0, 7);
}
function prevMonthStr(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;

  const deviceId = req.nextUrl.searchParams.get("deviceId");
  if (!deviceId) return NextResponse.json({ error: "missing_deviceId" }, { status: 400 });
  const vis = await deviceVisibleTo(user, deviceId);
  if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const month = req.nextUrl.searchParams.get("month") ?? currentJakartaMonth();
  const rate = user.rateRpPerKwh;

  const all = await db.dailyEnergy.findMany({ where: { deviceId }, orderBy: { day: "asc" } });
  const months = [...new Set(all.map((d) => d.day.slice(0, 7)))].sort().reverse();
  const monthRows = all.filter((d) => d.day.startsWith(month));
  const prevRows = all.filter((d) => d.day.startsWith(prevMonthStr(month)));

  const sumAll = (rows: typeof all) => {
    const acc = rows.reduce(
      (x, d) => ({
        pvKwh: x.pvKwh + d.pvKwh, loadKwh: x.loadKwh + d.loadKwh,
        battChargeKwh: x.battChargeKwh + d.battChargeKwh,
        battDischargeKwh: x.battDischargeKwh + d.battDischargeKwh,
        gridImportKwh: x.gridImportKwh + d.gridImportKwh,
        hematKwh: x.hematKwh + d.hematKwh,
      }),
      { pvKwh: 0, loadKwh: 0, battChargeKwh: 0, battDischargeKwh: 0, gridImportKwh: 0, hematKwh: 0 }
    );
    const r2 = (v: number) => Math.round(v * 100) / 100;
    return Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, r2(v)]));
  };
  const totals = sumAll(monthRows);
  const prev = sumAll(prevRows);

  const weatherMix = [...new Set(monthRows.map((d) => d.weatherCondition))].map((c) => ({
    condition: c,
    days: monthRows.filter((d) => d.weatherCondition === c).length,
  }));

  return NextResponse.json({
    month, months,
    rate,
    totals: { ...totals, hematRp: Math.round(totals.hematKwh * rate) },
    prev,
    daily: monthRows.map((d) => ({
      day: d.day, pvKwh: d.pvKwh, loadKwh: d.loadKwh, hematKwh: d.hematKwh,
      hematRp: Math.round(d.hematKwh * rate),
      gridImportKwh: d.gridImportKwh, battChargeKwh: d.battChargeKwh, battDischargeKwh: d.battDischargeKwh,
      weatherCondition: d.weatherCondition, cloudPct: d.cloudPct,
    })),
    weatherMix,
  });
}
