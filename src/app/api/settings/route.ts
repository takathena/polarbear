// POST /api/settings — tulis setting inverter (F-5, DR-24)
// - Validasi rentang/enum dari profil (server-side)
// - Setting `danger` wajib confirmDanger=true (modal konfirmasi old/new di UI)
// - Rate limit: maks 1 command per device per 10 detik (DR-24)
// - Masuk antrean Command → dikirim ke device pada ingest berikutnya → read-back
// - Semua tercatat di audit (old/new/status)
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth, deviceVisibleTo, audit } from "@/lib/auth";

// DR-24: maks 1 command per device per 10 detik
const lastCmd = new Map<string, number>();

export async function POST(req: NextRequest) {
  const a = await requireAuth(req);
  if ("res" in a) return a.res;
  const user = a.user;
  const body = await req.json().catch(() => ({}));
  const deviceId = String(body.deviceId ?? "");
  const key = String(body.key ?? "");
  const value = body.value;
  const confirmDanger = !!body.confirmDanger;

  if (!deviceId || !key) return NextResponse.json({ error: "missing_fields" }, { status: 400 });

  const vis = await deviceVisibleTo(user, deviceId);
  if (!vis) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const device = vis.device;

  const profile = await db.profile.findUnique({ where: { key: device.profileKey } });
  if (!profile) return NextResponse.json({ error: "no_profile" }, { status: 400 });
  const writable = JSON.parse(profile.writableJson || "[]") as {
    id: string; label: string; reg: number; type?: string;
    options?: string[]; min?: number; max?: number; step?: number; scale?: number; danger?: boolean;
  }[];
  const spec = writable.find((w) => w.id === key);
  if (!spec || spec.reg == null) return NextResponse.json({ error: "not_writable" }, { status: 400 });

  // validasi nilai
  let numeric: number;
  if (spec.type === "bool") {
    numeric = value === true || value === "true" || value === 1 ? 1 : 0;
  } else if (spec.options) {
    const idx = spec.options.indexOf(String(value));
    if (idx < 0) return NextResponse.json({ error: "bad_value", detail: "nilai tidak ada di daftar opsi profil" }, { status: 400 });
    numeric = idx;
  } else {
    numeric = Math.round(Number(value) / (spec.scale ?? 1));
    if (!isFinite(numeric)
      || (spec.min != null && numeric < Math.round(spec.min / (spec.scale ?? 1)))
      || (spec.max != null && numeric > Math.round(spec.max / (spec.scale ?? 1)))) {
      return NextResponse.json({
        error: "out_of_range",
        detail: `rentang aman profil: ${spec.min}–${spec.max}${spec.scale && spec.scale !== 1 ? ` (skala ${spec.scale})` : ""}`,
      }, { status: 400 });
    }
  }

  // danger → wajib konfirmasi eksplisit (DR-24)
  if (spec.danger && !confirmDanger) {
    return NextResponse.json({ error: "danger_confirm_required", label: spec.label }, { status: 428 });
  }

  // rate limit 1 command/device/10s
  const now = Date.now();
  const last = lastCmd.get(deviceId) ?? 0;
  if (now - last < 10_000) {
    return NextResponse.json({ error: "rate_limited", retryInSec: Math.ceil((10_000 - (now - last)) / 1000) }, { status: 429 });
  }

  // nilai lama utk audit
  const cur = await db.deviceSettings.findUnique({ where: { deviceId } });
  const values: Record<string, string | number | boolean> = cur ? JSON.parse(cur.values || "{}") : {};
  const oldValue = values[key];
  const shownNew = spec.options ? spec.options[numeric] : (spec.type === "bool" ? (numeric === 1) : (numeric * (spec.scale ?? 1)));
  const shownOld = oldValue !== undefined
    ? (spec.options ? String(oldValue) : (spec.type === "bool" ? oldValue : (Number(oldValue) / (spec.scale ?? 1))))
    : null;

  // antrean harus kosong (satu perintah dalam penerbangan)
  const inflight = await db.command.count({ where: { deviceId, status: { in: ["pending", "sent"] } } });
  if (inflight > 0) {
    return NextResponse.json({ error: "queue_busy", detail: "perintah sebelumnya belum dikonfirmasi device" }, { status: 409 });
  }

  lastCmd.set(deviceId, now);
  const cmd = await db.command.create({
    data: {
      deviceId, reg: spec.reg, value: numeric,
      label: spec.label,
      oldShown: shownOld != null ? String(shownOld) : null,
      detail: `via UI oleh ${user.role === "admin" ? "admin" : "client"}`,
    },
  });

  values[key] = spec.options ? spec.options[numeric] : (spec.type === "bool" ? numeric === 1 : Number(value));
  await db.deviceSettings.upsert({
    where: { deviceId },
    update: { values: JSON.stringify(values), updatedAt: new Date() },
    create: { deviceId, values: JSON.stringify(values) },
  });

  await audit({
    deviceId, userId: user.id, actor: user.role === "admin" ? "admin" : `client:${user.email}`,
    action: "write_setting", target: `${spec.label} (reg ${spec.reg})`,
    oldVal: shownOld != null ? String(shownOld) : null, newVal: String(shownNew), status: "queued",
    detail: `command ${cmd.id} menunggu device (FC6 + read-back)`,
  });

  await db.alert.create({
    data: {
      deviceId, type: "setting_changed", severity: "info",
      message: `Pengaturan "${spec.label}" diubah${shownOld != null ? ` ${shownOld} → ${shownNew}` : ` ke ${shownNew}`} oleh ${user.role === "admin" ? "admin" : "client"} — menunggu konfirmasi read-back.`,
    },
  });

  return NextResponse.json({ ok: true, commandId: cmd.id, queued: true, label: spec.label });
}
