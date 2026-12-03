// GET /api/devices — daftar device user-scoped (F-2); device kadaluarsa disembunyikan dari client (DR-02)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;
  const isAdmin = user.role === "admin";

  const where = isAdmin ? {} : { ownerUserId: user.id };
  const devices = await db.device.findMany({
    where,
    include: { subscription: true, owner: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });

  const now = Date.now();
  const rows: unknown[] = [];
  for (const d of devices) {
    const sub = d.subscription;
    const subActive = !!sub && sub.status === "active" && sub.expiresAt.getTime() > now;
    // DR-02: client tidak melihat device kadaluarsa / tanpa langganan aktif
    if (!isAdmin && !subActive) continue;

    const latest = await db.reading.findFirst({ where: { deviceId: d.id }, orderBy: { ts: "desc" } });
    const online = !!latest && now - latest.ts.getTime() < 15 * 60_000;
    rows.push({
      id: d.id, name: d.name, serial: d.serial, profileKey: d.profileKey,
      tokenMask: "pb_" + "•".repeat(32),
      location: d.location, lat: d.lat, lon: d.lon,
      status: online ? "online" : "offline",
      lastSeenAt: latest ? latest.ts.toISOString() : d.lastSeenAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
      owner: d.owner,
      subscription: sub ? {
        plan: sub.plan, status: sub.status,
        startsAt: sub.startsAt.toISOString(), expiresAt: sub.expiresAt.toISOString(),
        priceRp: sub.priceRp,
        daysLeft: Math.ceil((sub.expiresAt.getTime() - now) / 86400_000),
      } : null,
      latest: latest ? {
        ts: latest.ts.toISOString(), pvW: latest.pvW, loadW: latest.loadW,
        battW: latest.battW, soc: latest.soc, gridW: latest.gridW, tempC: latest.tempC,
      } : null,
    });
  }

  return NextResponse.json({ devices: rows });
}
