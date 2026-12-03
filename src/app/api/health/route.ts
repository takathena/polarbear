// GET /api/health — status server + DB (untuk monitoring/uptime)
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET() {
  let dbOk = true;
  try {
    await db.user.count();
  } catch {
    dbOk = false;
  }
  return NextResponse.json({
    ok: dbOk,
    service: "polarbear",
    version: "1.0.0",
    db: dbOk ? "up" : "down",
    time: new Date().toISOString(),
  });
}
