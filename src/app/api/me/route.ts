// PATCH /api/me — user mengubah preferensi miliknya (DR-26 tarif per user, locale F-9, Telegram F-7)
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth";
import { db } from "@/lib/db";
import { audit } from "@/lib/auth";

export async function PATCH(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const body = await req.json().catch(() => ({}));

  const data: Record<string, unknown> = {};
  if (typeof body.rateRpPerKwh === "number" && body.rateRpPerKwh > 0 && body.rateRpPerKwh < 100000) {
    data.rateRpPerKwh = body.rateRpPerKwh;
  }
  if (body.locale === "id" || body.locale === "en") data.locale = body.locale;
  if (typeof body.botToken === "string") data.botToken = body.botToken.trim() || null;
  if (typeof body.chatId === "string") data.chatId = body.chatId.trim() || null;
  if (typeof body.telegramEnabled === "boolean") data.telegramEnabled = body.telegramEnabled;
  if (typeof body.telegramEvents === "string") {
    const allowed = ["fault", "warning", "offline", "low_soc", "high_temp", "over_load"];
    data.telegramEvents = body.telegramEvents.split(",").map((s: string) => s.trim())
      .filter((s: string) => allowed.includes(s)).join(",") || "fault,offline";
  }
  if (!Object.keys(data).length) return NextResponse.json({ error: "nothing_to_update" }, { status: 400 });

  const before = await db.user.findUnique({ where: { id: a.user.id } });
  const user = await db.user.update({ where: { id: a.user.id }, data });

  await audit({
    userId: a.user.id, actor: `user:${a.user.email}`, action: "update_me",
    target: Object.keys(data).join(","),
    oldVal: JSON.stringify({ rate: before?.rateRpPerKwh, tg: before?.telegramEnabled }),
    newVal: JSON.stringify({ rate: user.rateRpPerKwh, tg: user.telegramEnabled }),
  });

  return NextResponse.json({
    user: {
      id: user.id, name: user.name, email: user.email, role: user.role,
      rateRpPerKwh: user.rateRpPerKwh, locale: user.locale,
      botToken: user.botToken, chatId: user.chatId,
      telegramEnabled: user.telegramEnabled, telegramEvents: user.telegramEvents,
    },
  });
}
