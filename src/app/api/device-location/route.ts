// POST /api/device-location — atur lokasi cuaca per device (F-8) — pemilik device atau admin
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth, deviceVisibleTo, audit } from "@/lib/auth";
import { refreshWeather, locKey } from "@/lib/weather";

export async function POST(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;
  const body = await req.json().catch(() => ({}));
  const { deviceId, label, lat, lon } = body;
  if (!deviceId || typeof lat !== "number" || typeof lon !== "number") {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }
  const vis = await deviceVisibleTo(user, deviceId);
  if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const device = await db.device.update({
    where: { id: deviceId },
    data: { location: label || null, lat, lon },
  });
  const ok = await refreshWeather(locKey(lat, lon)).catch(() => false);
  await audit({
    deviceId, userId: user.id,
    actor: user.role === "admin" ? "admin" : `client:${user.email}`,
    action: "device_location", target: device.name, newVal: `${label} (${lat},${lon})`,
    detail: ok ? "cuaca disinkronkan" : "fetch cuaca gagal — pakai data lama",
  });
  return NextResponse.json({ ok: true, weatherUpdated: ok });
}
