// GET /api/meta — boot payload (auth wajib; daftar user hanya untuk admin)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;

  const [profiles, settings, serverUrlRow] = await Promise.all([
    db.profile.findMany({ orderBy: { key: "asc" } }),
    db.appSetting.findMany(),
    db.appSetting.findUnique({ where: { key: "server_url" } }),
  ]);

  const settingsMap = Object.fromEntries(settings.map((s) => [s.key, s.value]));

  // client hanya butuh profil untuk device miliknya; admin butuh semua + daftar user
  const isAdmin = user.role === "admin";
  let users: unknown[] = [];
  if (isAdmin) {
    const all = await db.user.findMany({ orderBy: { createdAt: "asc" } });
    users = all.map((u) => ({
      id: u.id, name: u.name, email: u.email, role: u.role, isActive: u.isActive,
      rateRpPerKwh: u.rateRpPerKwh, locale: u.locale,
      telegramEnabled: u.telegramEnabled, hasBot: !!u.botToken,
    }));
  }

  // lokasi device (untuk panel cuaca client)
  const locs = await db.device.findMany({
    where: isAdmin ? {} : { ownerUserId: user.id },
    select: { id: true, name: true, lat: true, lon: true, location: true },
  });

  return NextResponse.json({
    user,
    users,
    profiles: profiles.map((p) => ({
      key: p.key, vendor: p.vendor, model: p.model, description: p.description,
      writable: JSON.parse(p.writableJson || "[]"),
      metrics: JSON.parse(p.metricsJson || "[]"),
    })),
    appSettings: {
      server_url: serverUrlRow?.value ?? "",
      weather_thresholds: settingsMap.weather_thresholds ?? "",
    },
    locations: locs,
  });
}
