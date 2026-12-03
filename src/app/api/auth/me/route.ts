// GET /api/auth/me — bootstrap sesi + sliding refresh cookie (DR-29)
import { NextRequest, NextResponse } from "next/server";
import { getAuth, sessionCookie } from "@/lib/auth";
import { db } from "@/lib/db";

export async function GET(req: NextRequest) {
  const a = await getAuth(req);
  if (!a) return NextResponse.json({ user: null }, { status: 401 });

  // unread alerts milik user (device miliknya saja untuk client)
  const deviceFilter = a.user.role === "admin" ? {} : { ownerUserId: a.user.id };
  const unread = await db.alert.count({ where: { readAt: null, device: deviceFilter } });

  const res = NextResponse.json({ user: a.user, unread });
  const token = req.cookies.get("pb_session")?.value;
  if (token) {
    const s = await db.session.findUnique({ where: { id: token } });
    if (s && s.expiresAt.getTime() - Date.now() > 3.5 * 86400_000) {
      res.cookies.set(sessionCookie(token));
    }
  }
  return res;
}
