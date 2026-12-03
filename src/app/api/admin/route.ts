// POST /api/admin — semua mutasi owner (F-1). WAJIB role admin (DR-13, F-2).
// GET  /api/admin — overview counts + daftar kadaluarsa (banner reminder H-7/H-1, DR-19) + audit
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  requireAdmin, audit, genDeviceToken, sha256Hex, encryptToken, decryptToken,
  hashPassword, deviceVisibleTo,
} from "@/lib/auth";
import { notifyUser, notifyAdmins } from "@/lib/notify";
import { refreshWeather, locKey } from "@/lib/weather";

const PLAN_DAYS: Record<string, number> = { m1: 30, m3: 90, m6: 180, m12: 365 };

export async function GET(req: NextRequest) {
  const a = await requireAdmin(req);
  if ("res" in a) return a.res;

  const [users, devices, activeSubs, expiredSubs] = await Promise.all([
    db.user.count({ where: { isActive: true } }),
    db.device.count(),
    db.subscription.count({ where: { status: "active", expiresAt: { gt: new Date() } } }),
    db.subscription.count({ where: { status: { in: ["expired", "revoked"] } } }),
  ]);

  const now = Date.now();
  const in7 = new Date(now + 7 * 86400_000);
  const expiring = await db.subscription.findMany({
    where: { status: "active", expiresAt: { gte: new Date(now), lte: in7 } },
    include: { device: { select: { id: true, name: true } } },
    orderBy: { expiresAt: "asc" },
  });

  const sp = req.nextUrl.searchParams;
  if (sp.get("audit") !== null) {
    const limit = Math.min(500, Math.max(1, Number(sp.get("limit") ?? 50)));
    const deviceId = sp.get("deviceId") || undefined;
    const actor = sp.get("actor") || undefined;
    const rows = await db.audit.findMany({
      where: { ...(deviceId ? { deviceId } : {}), ...(actor ? { actor: { contains: actor } } : {}) },
      orderBy: { ts: "desc" },
      take: limit,
    });
    return NextResponse.json({
      audit: rows.map((r) => ({
        id: r.id, deviceId: r.deviceId, actor: r.actor, action: r.action, target: r.target,
        oldVal: r.oldVal, newVal: r.newVal, status: r.status, detail: r.detail, ts: r.ts.toISOString(),
      })),
    });
  }

  return NextResponse.json({
    counts: { users, devices, activeSubs, expiredSubs },
    expiring: expiring.map((s) => ({
      deviceId: s.deviceId, deviceName: s.device.name,
      expiresAt: s.expiresAt.toISOString(),
      daysLeft: Math.ceil((s.expiresAt.getTime() - now) / 86400_000),
    })),
  });
}

export async function POST(req: NextRequest) {
  const a = await requireAdmin(req);
  if ("res" in a) return a.res;
  const admin = a.user;
  const body = await req.json().catch(() => ({}));
  const action = body.action;
  const ACT = "admin";

  switch (action) {
    // ---------- onboarding wizard (DR-25: user → profil → token → langganan) ----------
    case "onboard": {
      const { name, serial, profileKey, location, lat, lon, ownerUserId } = body;
      const serialVal = typeof serial === "string" ? serial.trim() : "";
      if (!name || !profileKey) {
        return NextResponse.json({ error: "missing_fields" }, { status: 400 });
      }
      if (serialVal) {
        const exists = await db.device.findUnique({ where: { serial: serialVal } });
        if (exists) return NextResponse.json({ error: "serial_exists" }, { status: 409 });
      }

      const profile = await db.profile.findUnique({ where: { key: profileKey } });
      const defaults: Record<string, string | number | boolean> = {};
      if (profile) {
        for (const w of JSON.parse(profile.writableJson || "[]")) {
          if (w.options) defaults[w.id] = w.options[0];
          else if (w.type === "bool") defaults[w.id] = true;
          else if (typeof w.min === "number") defaults[w.id] = w.min;
        }
      }
      const token = genDeviceToken(); // pb_ + 32 base62 (DR-32)
      const device = await db.device.create({
        data: {
          name, serial: serialVal || null, tokenHash: sha256Hex(token), tokenEnc: encryptToken(token), profileKey,
          location: location || null,
          lat: typeof lat === "number" ? lat : null,
          lon: typeof lon === "number" ? lon : null,
          ownerUserId: ownerUserId || null,
          settings: { create: { values: JSON.stringify(defaults) } },
        },
      });
      await db.alert.create({
        data: {
          deviceId: device.id, type: "info", severity: "info",
          message: `Perangkat "${name}" dibuat — menunggu provisioning WiFi & aktivasi langganan.`,
        },
      });
      await audit({
        deviceId: device.id, userId: admin.id, actor: ACT, action: "onboard",
        target: `${name}${serialVal ? ` (${serialVal})` : ""}`, newVal: profileKey, detail: "token digenerate, tampil 1x",
      });
      if (device.lat != null && device.lon != null) {
        await refreshWeather(locKey(device.lat, device.lon)).catch(() => {});
      }
      // token hanya ada di respons ini (DR-32)
      return NextResponse.json({ device: { id: device.id, name: device.name }, token });
    }

    case "regenerate-token": {
      const { deviceId } = body;
      const device = await db.device.findUnique({ where: { id: deviceId } });
      if (!device) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const token = genDeviceToken();
      await db.device.update({
        where: { id: deviceId },
        data: { tokenHash: sha256Hex(token), tokenEnc: encryptToken(token) },
      });
      await audit({
        deviceId, userId: admin.id, actor: ACT, action: "token_regen",
        target: device.name, detail: "token lama dicabut, token baru tampil 1x",
      });
      return NextResponse.json({ token });
    }

    case "reveal-token": {
      const { deviceId } = body;
      const device = await db.device.findUnique({ where: { id: deviceId } });
      if (!device) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const token = decryptToken(device.tokenEnc);
      if (!token) return NextResponse.json({ error: "decrypt_failed" }, { status: 500 });
      await audit({
        deviceId, userId: admin.id, actor: ACT, action: "token_reveal",
        target: device.name, status: "ok", detail: "token ditampilkan ulang oleh admin",
      });
      return NextResponse.json({ token });
    }

    // ---------- subscription lifecycle ----------
    case "activate-subscription": {
      const { deviceId, plan, days, priceRp } = body;
      const d = PLAN_DAYS[plan] ?? (typeof days === "number" && days > 0 ? Math.floor(days) : 90);
      const now = new Date();
      const sub = await db.subscription.upsert({
        where: { deviceId },
        update: {
          plan: plan ?? "custom", status: "active", startsAt: now,
          expiresAt: new Date(now.getTime() + d * 86400000), priceRp: priceRp ?? 0,
        },
        create: {
          deviceId, plan: plan ?? "custom", status: "active", startsAt: now,
          expiresAt: new Date(now.getTime() + d * 86400000), priceRp: priceRp ?? 0,
        },
      });
      await db.alert.create({
        data: {
          deviceId, type: "info", severity: "info",
          message: `Langganan diaktifkan (${sub.plan}, ${d} hari) — sampai ${sub.expiresAt.toISOString().slice(0, 10)}.`,
        },
      });
      await audit({
        deviceId, userId: admin.id, actor: ACT, action: "subscription_activate",
        target: sub.plan, newVal: `${d} hari`, detail: `harga Rp ${priceRp ?? 0}`,
      });
      return NextResponse.json({ subscription: sub });
    }

    case "update-subscription": {
      const { deviceId, plan, days, priceRp } = body;
      const sub = await db.subscription.findUnique({ where: { deviceId } });
      if (!sub) return NextResponse.json({ error: "no_subscription" }, { status: 404 });
      const d = PLAN_DAYS[plan] ?? (typeof days === "number" && days > 0 ? Math.floor(days) : 30);
      const base = Math.max(Date.now(), new Date(sub.expiresAt).getTime()); // durasi ditumpuk dari tanggal kadaluarsa (F-1)
      const updated = await db.subscription.update({
        where: { id: sub.id },
        data: {
          status: "active",
          ...(plan ? { plan } : {}),
          ...(priceRp != null ? { priceRp } : {}),
          expiresAt: new Date(base + d * 86400000),
        },
      });
      await db.alert.create({
        data: {
          deviceId, type: "info", severity: "info",
          message: `Langganan diperpanjang +${d} hari — sampai ${updated.expiresAt.toISOString().slice(0, 10)}.`,
        },
      });
      await audit({
        deviceId, userId: admin.id, actor: ACT, action: "subscription_renew",
        oldVal: sub.expiresAt.toISOString().slice(0, 10), newVal: updated.expiresAt.toISOString().slice(0, 10),
        detail: `+${d} hari`,
      });
      return NextResponse.json({ subscription: updated });
    }

    case "simulate-expire": {
      const { deviceId } = body;
      const sub = await db.subscription.findUnique({ where: { deviceId } });
      if (!sub) return NextResponse.json({ error: "no_subscription" }, { status: 404 });
      const updated = await db.subscription.update({
        where: { id: sub.id },
        data: { status: "expired", expiresAt: new Date(Date.now() - 86400000) },
      });
      await db.alert.create({
        data: {
          deviceId, type: "subscription_expired", severity: "critical",
          message: "Langganan KEDALUWARSA — ingest ditolak (HTTP 402). Gateway masuk mode buffer offline.",
        },
      });
      await audit({ deviceId, userId: admin.id, actor: ACT, action: "subscription_expire", detail: "disimulasikan utk uji 402" });
      return NextResponse.json({ subscription: updated });
    }

    case "restore-subscription": {
      const { deviceId } = body;
      const updated = await db.subscription.update({
        where: { deviceId },
        data: { status: "active", expiresAt: new Date(Date.now() + 30 * 86400000) },
      });
      await db.alert.create({
        data: {
          deviceId, type: "info", severity: "info",
          message: "Langganan diaktifkan kembali (+30 hari) — ingest normal, tanpa reboot device.",
        },
      });
      await audit({ deviceId, userId: admin.id, actor: ACT, action: "subscription_restore" });
      return NextResponse.json({ subscription: updated });
    }

    case "revoke-subscription": {
      const { deviceId } = body;
      const updated = await db.subscription.update({ where: { deviceId }, data: { status: "revoked" } });
      await db.alert.create({
        data: { deviceId, type: "subscription_expired", severity: "warning", message: "Langganan dicabut oleh admin (revoked)." },
      });
      await audit({ deviceId, userId: admin.id, actor: ACT, action: "subscription_revoke" });
      return NextResponse.json({ subscription: updated });
    }

    case "assign-device": {
      const { deviceId, ownerUserId } = body;
      const device = await db.device.update({
        where: { id: deviceId },
        data: { ownerUserId: ownerUserId || null },
        include: { owner: { select: { id: true, name: true, email: true } } },
      });
      await audit({
        deviceId, userId: admin.id, actor: ACT, action: "device_assign",
        target: device.name, newVal: device.owner?.email ?? "(tanpa pemilik)",
      });
      return NextResponse.json({ device });
    }

    case "update-device": {
      const { deviceId, name, location, lat, lon } = body;
      const data: Record<string, unknown> = {};
      if (name) data.name = name;
      if (location !== undefined) data.location = location || null;
      if (lat !== undefined) data.lat = lat === null ? null : Number(lat);
      if (lon !== undefined) data.lon = lon === null ? null : Number(lon);
      const device = await db.device.update({ where: { id: deviceId }, data });
      if (device.lat != null && device.lon != null) {
        await refreshWeather(locKey(device.lat, device.lon)).catch(() => {});
      }
      await audit({ deviceId, userId: admin.id, actor: ACT, action: "device_update", target: device.name, newVal: JSON.stringify(data) });
      return NextResponse.json({ device });
    }

    case "set-device-location": {
      // F-8: atur lokasi cuaca per device + fetch langsung
      const { deviceId, label, lat, lon } = body;
      const vis = await deviceVisibleTo(admin, deviceId);
      if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const device = await db.device.update({
        where: { id: deviceId },
        data: { location: label || null, lat: Number(lat), lon: Number(lon) },
      });
      const ok = await refreshWeather(locKey(Number(lat), Number(lon))).catch(() => false);
      await audit({ deviceId, userId: admin.id, actor: ACT, action: "device_location", target: device.name, newVal: `${label} (${lat},${lon})`, detail: ok ? "cuaca diperbarui" : "fetch cuaca gagal — pakai data lama" });
      return NextResponse.json({ device, weatherUpdated: ok });
    }

    // ---------- users (DR-15: hanya admin membuat user) ----------
    case "create-user": {
      const { name, email, password, role } = body;
      if (!name || !email || !password) return NextResponse.json({ error: "missing_fields" }, { status: 400 });
      if (String(password).length < 8) {
        return NextResponse.json({ error: "password_min", detail: "minimum 8 karakter (DR-30)" }, { status: 400 });
      }
      const exists = await db.user.findUnique({ where: { email: String(email).toLowerCase() } });
      if (exists) return NextResponse.json({ error: "email_exists" }, { status: 409 });
      const user = await db.user.create({
        data: {
          name, email: String(email).toLowerCase(),
          passwordHash: hashPassword(String(password)),
          role: role === "admin" ? "admin" : "client",
        },
      });
      await audit({ userId: user.id, actor: ACT, action: "user_create", target: user.email, newVal: user.role });
      return NextResponse.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
    }

    case "reset-password": {
      const { userId, password } = body;
      if (!password || String(password).length < 8) {
        return NextResponse.json({ error: "password_min", detail: "minimum 8 karakter (DR-30)" }, { status: 400 });
      }
      const u = await db.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(String(password)) } });
      await db.session.deleteMany({ where: { userId } }); // paksa re-login
      await audit({ userId, actor: ACT, action: "user_reset_password", target: u.email });
      return NextResponse.json({ ok: true });
    }

    case "set-user-active": {
      const { userId, isActive } = body;
      const u = await db.user.update({ where: { id: userId }, data: { isActive: !!isActive } });
      if (!isActive) await db.session.deleteMany({ where: { userId } });
      await audit({ userId, actor: ACT, action: isActive ? "user_activate" : "user_deactivate", target: u.email });
      return NextResponse.json({ ok: true });
    }

    case "update-user": {
      const { userId, rateRpPerKwh, locale } = body;
      const before = await db.user.findUnique({ where: { id: userId } });
      const data: Record<string, unknown> = {};
      if (typeof rateRpPerKwh === "number" && rateRpPerKwh > 0) data.rateRpPerKwh = rateRpPerKwh;
      if (locale === "id" || locale === "en") data.locale = locale;
      const u = await db.user.update({ where: { id: userId }, data });
      await audit({
        userId, actor: ACT, action: "user_update", target: u.email,
        oldVal: JSON.stringify({ rate: before?.rateRpPerKwh, locale: before?.locale }),
        newVal: JSON.stringify({ rate: u.rateRpPerKwh, locale: u.locale }),
      });
      return NextResponse.json({ user: { id: u.id, name: u.name, email: u.email, role: u.role, rateRpPerKwh: u.rateRpPerKwh, locale: u.locale } });
    }

    // ---------- app settings ----------
    case "update-settings": {
      const { serverUrl, weatherThresholds, adminTelegram } = body;
      if (typeof serverUrl === "string") {
        await db.appSetting.upsert({
          where: { key: "server_url" },
          update: { value: serverUrl },
          create: { key: "server_url", value: serverUrl },
        });
      }
      if (weatherThresholds) {
        await db.appSetting.upsert({
          where: { key: "weather_thresholds" },
          update: { value: JSON.stringify(weatherThresholds) },
          create: { key: "weather_thresholds", value: JSON.stringify(weatherThresholds) },
        });
        await audit({ userId: admin.id, actor: ACT, action: "settings_weather_thresholds", newVal: JSON.stringify(weatherThresholds) });
      }
      if (adminTelegram && typeof adminTelegram.botToken === "string" && typeof adminTelegram.chatId === "string") {
        await db.user.update({
          where: { id: admin.id },
          data: {
            botToken: adminTelegram.botToken || null,
            chatId: adminTelegram.chatId || null,
            telegramEnabled: !!adminTelegram.botToken && !!adminTelegram.chatId,
          },
        });
        await audit({ userId: admin.id, actor: ACT, action: "settings_admin_telegram", newVal: adminTelegram.chatId || "(kosong)" });
      }
      return NextResponse.json({ ok: true });
    }

    case "test-admin-telegram": {
      const res = await notifyUser({
        id: admin.id, botToken: admin.botToken, chatId: admin.chatId,
        telegramEnabled: true, telegramEvents: "*", locale: admin.locale,
      }, "test", "PolarBear Admin", "pengiriman uji", { force: true });
      return NextResponse.json({ ok: true, delivered: res.delivered, reason: res.reason });
    }

    // ---------- simulator ingest server-side (token tak pernah lewat browser) ----------
    case "simulate-ingest": {
      const { deviceId } = body;
      const device = await db.device.findUnique({ where: { id: deviceId }, include: { subscription: true } });
      if (!device) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const token = decryptToken(device.tokenEnc);
      if (!token) return NextResponse.json({ error: "decrypt_failed" }, { status: 500 });

      const hour = new Date().getHours() + new Date().getMinutes() / 60;
      const dayFactor = hour >= 6 && hour <= 18 ? Math.sin(Math.PI * ((hour - 6) / 12)) : 0;
      const pvW = Math.round(4300 * Math.max(0.02, dayFactor));
      const loadW = 280 + Math.round(320 * Math.abs(Math.sin(hour / 3)));
      const body2 = {
        pvW, loadW,
        battW: dayFactor > 0.4 ? -420 : 180,
        soc: Math.round(38 + dayFactor * 40),
        gridW: 0, tempC: 29 + Math.round(dayFactor * 8),
      };
      const origin = req.nextUrl.origin;
      const r = await fetch(`${origin}/api/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Device-Token": token },
        body: JSON.stringify(body2),
      });
      const status = r.status;
      await audit({
        deviceId, userId: admin.id, actor: ACT, action: "simulate_ingest",
        status: status === 200 ? "ok" : "rejected", detail: `HTTP ${status}`,
      });
      return NextResponse.json({ status, body: body2 });
    }

    default:
      return NextResponse.json({ error: "unknown_action" }, { status: 400 });
  }
}
