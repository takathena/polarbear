// GET/POST /api/alerts — user-scoped (F-2), test alert pakai Telegram asli (F-7)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { notifyUser } from "@/lib/notify";

export async function GET(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;
  const sp = req.nextUrl.searchParams;
  const deviceWhere = user.role === "admin" ? {} : { ownerUserId: user.id };

  if (sp.get("count")) {
    const unread = await db.alert.count({ where: { readAt: null, device: deviceWhere } });
    return NextResponse.json({ unread });
  }

  const limit = Math.min(200, Math.max(1, Number(sp.get("limit") ?? 50)));
  const alerts = await db.alert.findMany({
    where: { device: deviceWhere },
    orderBy: { ts: "desc" },
    take: limit,
    include: { device: { select: { name: true, ownerUserId: true } } },
  });
  const unread = await db.alert.count({ where: { readAt: null, device: deviceWhere } });
  return NextResponse.json({
    unread,
    alerts: alerts.map((al) => ({
      id: al.id, deviceId: al.deviceId, deviceName: al.device.name, type: al.type,
      severity: al.severity, message: al.message, ts: al.ts.toISOString(),
      readAt: al.readAt ? al.readAt.toISOString() : null, delivered: al.delivered,
    })),
  });
}

export async function POST(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;
  const body = await req.json().catch(() => ({}));
  const action = body.action;

  const deviceWhere = user.role === "admin" ? {} : { ownerUserId: user.id };

  if (action === "read" && body.id) {
    // pastikan alert milik device user
    const al = await db.alert.findUnique({ where: { id: String(body.id) }, include: { device: { select: { ownerUserId: true } } } });
    if (!al) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (user.role !== "admin" && al.device.ownerUserId !== user.id) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    await db.alert.update({ where: { id: al.id }, data: { readAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (action === "readAll") {
    await db.alert.updateMany({ where: { readAt: null, device: deviceWhere }, data: { readAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (action === "test") {
    // Uji kirim ke bot milik user ini (F-7 tombol "Uji Kirim")
    const res = await notifyUser({
      id: user.id, botToken: user.botToken, chatId: user.chatId,
      telegramEnabled: true, telegramEvents: "*", locale: user.locale,
    }, "test", "PolarBear", "pengiriman uji", { force: true });
    await db.alert.create({
      data: {
        deviceId: (await db.device.findFirst({ where: deviceWhere, select: { id: true } }))?.id ?? (await db.device.findFirst({ select: { id: true } }))?.id ?? "",
        type: "test", severity: "info",
        message: res.delivered
          ? "Alert uji TERKIRIM ke Telegram Anda. Konfigurasi bot valid."
          : "Alert uji dibuat di dashboard, tapi pengiriman Telegram GAGAL — periksa bot token & chat id di Pengaturan.",
        delivered: res.delivered,
      },
    }).catch(() => {});
    return NextResponse.json({ ok: true, delivered: res.delivered, reason: res.reason });
  }
  return NextResponse.json({ error: "unknown_action" }, { status: 400 });
}
