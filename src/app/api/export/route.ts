// GET /api/export?deviceId=&type=daily|readings&month=YYYY-MM — unduh CSV user-scoped (F-9)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth, deviceVisibleTo } from "@/lib/auth";

const JKT = 7 * 3600_000;
function currentJakartaMonth(): string {
  return new Date(Date.now() + JKT).toISOString().slice(0, 7);
}
function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;

  const deviceId = req.nextUrl.searchParams.get("deviceId");
  const type = req.nextUrl.searchParams.get("type") ?? "daily";
  const month = req.nextUrl.searchParams.get("month") ?? currentJakartaMonth();
  if (!deviceId) return NextResponse.json({ error: "missing_deviceId" }, { status: 400 });

  const vis = await deviceVisibleTo(user, deviceId);
  if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const device = vis.device;

  let csv = "";
  if (type === "readings") {
    // maks 31 hari terakhir bulan tsb, agregat per 5 menit → batasi 10.000 baris
    const start = new Date(`${month}-01T00:00:00Z`).getTime() - JKT;
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).getTime() - JKT;
    const rows = await db.reading.findMany({
      where: { deviceId, ts: { gte: new Date(start), lt: new Date(end) } },
      orderBy: { ts: "asc" },
      take: 10000,
    });
    csv = ["waktu_wib", "pv_w", "beban_w", "baterai_w", "soc_pct", "pln_w", "suhu_c"].join(",") + "\n"
      + rows.map((r) => {
        const wib = new Date(r.ts.getTime() + JKT).toISOString().slice(0, 16).replace("T", " ");
        return [wib, Math.round(r.pvW), Math.round(r.loadW), Math.round(r.battW), r.soc, Math.round(r.gridW), r.tempC].map(csvEscape).join(",");
      }).join("\n");
  } else {
    const rows = await db.dailyEnergy.findMany({
      where: { deviceId, day: { startsWith: month } },
      orderBy: { day: "asc" },
    });
    csv = ["hari", "pv_kwh", "beban_kwh", "baterai_masuk_kwh", "baterai_keluar_kwh", "impor_pln_kwh", "hemat_kwh", "hemat_rp", "cuaca", "awan_pct"].join(",") + "\n"
      + rows.map((d) => [
        d.day, d.pvKwh, d.loadKwh, d.battChargeKwh, d.battDischargeKwh,
        d.gridImportKwh, d.hematKwh, Math.round(d.hematKwh * user.rateRpPerKwh),
        d.weatherCondition, d.cloudPct,
      ].map(csvEscape).join(",")).join("\n");
  }

  const serialPart = device.serial || device.id.slice(-8);
  const fname = `polarbear_${serialPart}_${type}_${month}.csv`;
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fname}"`,
    },
  });
}
