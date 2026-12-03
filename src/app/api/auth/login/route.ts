// POST /api/auth/login — F-2, DR-30 (scrypt + lockout 5 gagal/5 menit → lock 15 menit)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  verifyPassword, checkLocked, recordFail, clearFails, createSession, sessionCookie, audit,
} from "@/lib/auth";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

  if (!email || !password) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }

  if (checkLocked(email, ip)) {
    await audit({ actor: `login:${email}`, action: "login_locked", status: "denied", detail: "lockout aktif" });
    return NextResponse.json(
      { error: "locked", message: "Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit." },
      { status: 429 }
    );
  }

  const user = await db.user.findUnique({ where: { email } });
  const ok = !!user && user.isActive && verifyPassword(password, user.passwordHash);
  if (!ok) {
    recordFail(email, ip);
    await audit({ userId: user?.id ?? null, actor: `login:${email}`, action: "login_fail", status: "denied" });
    return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
  }

  clearFails(email, ip);
  const { token } = await createSession(user.id);
  await audit({ userId: user.id, actor: `login:${email}`, action: "login_ok" });

  const res = NextResponse.json({
    user: {
      id: user.id, name: user.name, email: user.email, role: user.role,
      rateRpPerKwh: user.rateRpPerKwh, locale: user.locale,
    },
  });
  res.cookies.set(sessionCookie(token));
  return res;
}
