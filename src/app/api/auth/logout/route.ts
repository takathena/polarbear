// POST /api/auth/logout
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuth, SESSION_COOKIE } from "@/lib/auth";

export async function POST(req: NextRequest) {
  const a = await getAuth(req);
  if (a) {
    await db.session.delete({ where: { id: a.sessionId } }).catch(() => {});
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
