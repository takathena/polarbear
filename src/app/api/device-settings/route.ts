// GET /api/device-settings?deviceId= — nilai settings writable saat ini (scoped, F-2)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth, deviceVisibleTo } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const deviceId = req.nextUrl.searchParams.get("deviceId");
  if (!deviceId) return NextResponse.json({ error: "missing_deviceId" }, { status: 400 });

  const vis = await deviceVisibleTo(a.user, deviceId);
  if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const s = await db.deviceSettings.findUnique({ where: { deviceId } });
  const values = s ? JSON.parse(s.values || "{}") : {};
  const pending = await db.command.findMany({
    where: { deviceId, status: { in: ["pending", "sent"] } },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  const recent = await db.command.findMany({
    where: { deviceId, status: { in: ["ack_ok", "ack_fail", "expired"] } },
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  return NextResponse.json({
    values,
    pending: pending.map((c) => ({ id: c.id, label: c.label, value: c.value, status: c.status, createdAt: c.createdAt })),
    recent: recent.map((c) => ({
      id: c.id, label: c.label, value: c.value, status: c.status,
      oldShown: c.oldShown, resultDetail: c.resultDetail, createdAt: c.createdAt, resultAt: c.resultAt,
    })),
  });
}
