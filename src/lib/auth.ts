// PolarBear auth & security core — PRD F-2/F-3, DR-29/30/32
// - Password: scrypt (node:crypto) — KDF solid tanpa dependensi native; Argon2id menyusul saat port Rust
// - Sesi: cookie httpOnly + tabel Session, 7 hari sliding (DR-29)
// - Lockout login: 5 gagal / 5 menit per (email+IP) → lock 15 menit (DR-30)
// - Token device: `pb_` + 32 base62; autentikasi via SHA-256; salinan AES-256-GCM untuk
//   re-display provisioning oleh owner (penyimpangan sadar dari DR-32, terdokumentasi)
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { db } from "./db";
import { hashPassword, verifyPassword } from "./password";
import { genDeviceToken, sha256Hex, encryptToken, decryptToken } from "./token";

export { hashPassword, verifyPassword, genDeviceToken, sha256Hex, encryptToken, decryptToken };

export const SESSION_COOKIE = "pb_session";
const SESSION_DAYS = 7;
const LOCK = { windowMs: 5 * 60_000, maxFails: 5, lockMs: 15 * 60_000 };

// ---------- password (impl di lib/password) ----------

// ---------- lockout (in-memory, cukup untuk instance tunggal) ----------
const fails = new Map<string, { count: number; first: number; lockedUntil: number }>();
function lockKey(email: string, ip: string) { return `${email.toLowerCase()}|${ip}`; }

export function checkLocked(email: string, ip: string): boolean {
  const e = fails.get(lockKey(email, ip));
  return !!e && e.lockedUntil > Date.now();
}
export function recordFail(email: string, ip: string) {
  const k = lockKey(email, ip);
  const now = Date.now();
  const e = fails.get(k);
  if (!e || now - e.first > LOCK.windowMs) {
    fails.set(k, { count: 1, first: now, lockedUntil: 0 });
  } else {
    e.count += 1;
    if (e.count >= LOCK.maxFails) e.lockedUntil = now + LOCK.lockMs;
  }
}
export function clearFails(email: string, ip: string) { fails.delete(lockKey(email, ip)); }

// ---------- sessions ----------
function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.session.create({ data: { id: token, userId, expiresAt } });
  return { token, expiresAt };
}

export type AuthUser = {
  id: string; name: string; email: string; role: "client" | "admin";
  rateRpPerKwh: number; locale: "id" | "en";
  botToken: string | null; chatId: string | null; telegramEnabled: boolean; telegramEvents: string;
};

export async function getAuth(req: NextRequest): Promise<{ user: AuthUser; sessionId: string } | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const s = await db.session.findUnique({ where: { id: token }, include: { user: true } });
  if (!s) return null;
  if (s.expiresAt.getTime() < Date.now() || !s.user.isActive) {
    await db.session.delete({ where: { id: s.id } }).catch(() => {});
    return null;
  }
  // sliding window (DR-29): extend DB-side when more than half expired
  const remaining = s.expiresAt.getTime() - Date.now();
  if (remaining < (SESSION_DAYS * 86400_000) / 2) {
    await db.session.update({
      where: { id: s.id },
      data: { expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000), lastSeenAt: new Date() },
    });
  }
  const u = s.user;
  return {
    sessionId: s.id,
    user: {
      id: u.id, name: u.name, email: u.email, role: u.role === "admin" ? "admin" : "client",
      rateRpPerKwh: u.rateRpPerKwh, locale: u.locale === "en" ? "en" : "id",
      botToken: u.botToken, chatId: u.chatId, telegramEnabled: u.telegramEnabled, telegramEvents: u.telegramEvents,
    },
  };
}

export function sessionCookie(token: string, maxAgeSec = SESSION_DAYS * 86400) {
  return {
    name: SESSION_COOKIE, value: token,
    httpOnly: true, sameSite: "lax" as const, path: "/",
    maxAge: maxAgeSec,
    secure: process.env.NODE_ENV === "production" && process.env.FORCE_INSECURE_COOKIE !== "1",
  };
}

export function unauthorized() {
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}
export function forbidden() {
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

export async function requireAuth(req: NextRequest): Promise<{ user: AuthUser } | { res: NextResponse }> {
  const a = await getAuth(req);
  if (!a) return { res: unauthorized() };
  return { user: a.user };
}
export async function requireAdmin(req: NextRequest): Promise<{ user: AuthUser } | { res: NextResponse }> {
  const a = await requireAuth(req);
  if ("res" in a) return a;
  if (a.user.role !== "admin") return { res: forbidden() };
  return { user: a.user };
}

// ---------- audit (insert-only, PRD §9) ----------
export async function audit(entry: {
  deviceId?: string | null; userId?: string | null; actor: string; action: string;
  target?: string | null; oldVal?: string | number | null; newVal?: string | number | null;
  status?: string; detail?: string | null;
}) {
  await db.audit.create({
    data: {
      deviceId: entry.deviceId ?? null, userId: entry.userId ?? null,
      actor: entry.actor, action: entry.action, target: entry.target ?? null,
      oldVal: entry.oldVal != null ? String(entry.oldVal) : null,
      newVal: entry.newVal != null ? String(entry.newVal) : null,
      status: entry.status ?? "ok", detail: entry.detail ?? null,
    },
  }).catch((e) => console.error("audit failed", e?.message));
}

// ---------- device token (impl di lib/token) ----------

// ---------- scoping (F-2) ----------
export async function deviceVisibleTo(user: AuthUser, deviceId: string) {
  const device = await db.device.findUnique({
    where: { id: deviceId },
    include: { subscription: true, owner: { select: { id: true, name: true, email: true } } },
  });
  if (!device) return null;
  const subActive = !!device.subscription && device.subscription.status === "active"
    && device.subscription.expiresAt.getTime() > Date.now();
  if (user.role === "admin") return { device, subActive };
  if (device.ownerUserId !== user.id) return null;
  // DR-02: device kadaluarsa disembunyikan dari client
  if (!subActive) return null;
  return { device, subActive };
}
