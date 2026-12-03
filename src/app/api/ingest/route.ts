// POST /api/ingest — endpoint device ESP32 (kontrak terkunci PRD §10.1)
// Auth: header X-Device-Token (SHA-256 lookup, DR-32) → 401 jika salah/absen
// Langganan: aktif? jika tidak → HTTP 402 {error:"subscription_expired"} (F-6, DR-02)
// Body: raw {ok,slave,input_raw[],holding_raw[],error} → decode via profil (DR-01, F-4)
//       ATAU legacy {pvW,loadW,battW,soc,gridW,tempC} (transisi, R-05)
// Respons: {ok, commands:[{id,reg,value}]} — device eksekusi FC6 + read-back, lalu
//          laporkan hasil pada ingest berikut via cmd_results[{id,ok,readback}]
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sha256Hex } from "@/lib/auth";
import { decodeRegisters, deriveReading, type DecoderSpec } from "@/lib/contract";
import { notifyDeviceEvent } from "@/lib/notify";

const JKT = 7 * 3600_000;
function jakartaDayStr(d: Date): string {
  return new Date(d.getTime() + JKT).toISOString().slice(0, 10);
}

// rate limit ringan per token: 120 request/menit
const rl = new Map<string, { n: number; win: number }>();
function rateLimited(token: string): boolean {
  const now = Date.now();
  const win = Math.floor(now / 60_000);
  const e = rl.get(token);
  if (!e || e.win !== win) { rl.set(token, { n: 1, win }); return false; }
  e.n += 1;
  return e.n > 120;
}

export async function POST(req: NextRequest) {
  const token = req.headers.get("x-device-token")?.trim();
  if (!token) {
    return NextResponse.json({ error: "missing_token" }, { status: 401 });
  }
  if (rateLimited(token)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const device = await db.device.findUnique({
    where: { tokenHash: sha256Hex(token) },
    include: { subscription: true, settings: true },
  });
  if (!device) {
    return NextResponse.json({ error: "invalid_token" }, { status: 401 });
  }

  const now = new Date();
  const sub = device.subscription;
  if (!sub || sub.status !== "active" || sub.expiresAt.getTime() < now.getTime()) {
    return NextResponse.json(
      { error: "subscription_expired", message: "HTTP 402 — perpanjang langganan untuk melanjutkan ingest. Gateway memasuki mode buffer offline." },
      { status: 402 }
    );
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  // ---------- decode ----------
  const profile = await db.profile.findUnique({ where: { key: device.profileKey } });
  const intervalSec = Math.max(1, Math.min(3600, Number(body.interval_sec) || 300));
  const kw = intervalSec / 3600;

  let r: { pvW: number; loadW: number; battW: number; soc: number; gridW: number; tempC: number; fault: number; warning: number; batV: number; gridV: number };
  if (Array.isArray(body.input_raw)) {
    const dec = profile ? (JSON.parse(profile.decoderJson || "{}") as DecoderSpec) : { input: [] };
    const { fields } = decodeRegisters(dec, body.input_raw, Array.isArray(body.holding_raw) ? body.holding_raw : undefined);
    r = deriveReading(fields);
    if (body.ok === false) r.fault = r.fault || 1;
  } else {
    const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) ? v : d);
    r = {
      pvW: num(body.pvW, 0), loadW: num(body.loadW, 0), battW: num(body.battW, 0),
      soc: Math.max(0, Math.min(100, num(body.soc, 50))), gridW: num(body.gridW, 0),
      tempC: num(body.tempC, 28), fault: Math.max(0, Math.round(num(body.fault, 0))),
      warning: 0, batV: num(body.batV, 0), gridV: num(body.gridV, 0),
    };
  }

  const delta = {
    pvWh: r.pvW * kw,
    loadWh: r.loadW * kw,
    battChargeWh: r.battW < 0 ? -r.battW * kw : 0,
    battDischargeWh: r.battW > 0 ? r.battW * kw : 0,
    gridImportWh: r.gridW > 0 ? r.gridW * kw : 0,
  };

  const reading = await db.reading.create({
    data: {
      deviceId: device.id, ts: now,
      pvW: r.pvW, loadW: r.loadW, battW: r.battW, soc: r.soc,
      gridW: r.gridW, gridV: r.gridV, batV: r.batV, tempC: r.tempC,
      fault: r.fault,
      ...delta,
    },
  });

  await db.device.update({ where: { id: device.id }, data: { status: "online", lastSeenAt: now } });

  // ---------- hourly aggregate ----------
  const hourTs = new Date(Math.floor(now.getTime() / 3600_000) * 3600_000);
  const existing = await db.hourlyEnergy.findUnique({ where: { deviceId_hourTs: { deviceId: device.id, hourTs } } });
  if (existing) {
    await db.hourlyEnergy.update({
      where: { id: existing.id },
      data: {
        pvWh: existing.pvWh + delta.pvWh, loadWh: existing.loadWh + delta.loadWh,
        battChargeWh: existing.battChargeWh + delta.battChargeWh,
        battDischargeWh: existing.battDischargeWh + delta.battDischargeWh,
        gridImportWh: existing.gridImportWh + delta.gridImportWh,
        socAvg: Math.round(((existing.socAvg * 4 + r.soc) / 5) * 10) / 10,
      },
    });
  } else {
    await db.hourlyEnergy.create({ data: { deviceId: device.id, hourTs, ...delta, socAvg: r.soc } });
  }

  // ---------- daily aggregate + F10 hemat (DR-22) ----------
  const day = jakartaDayStr(now);
  const dExisting = await db.dailyEnergy.findUnique({ where: { deviceId_day: { deviceId: device.id, day } } });
  if (dExisting) {
    const pvKwh = dExisting.pvKwh + delta.pvWh / 1000;
    const loadKwh = dExisting.loadKwh + delta.loadWh / 1000;
    const chg = dExisting.battChargeKwh + delta.battChargeWh / 1000;
    const dis = dExisting.battDischargeKwh + delta.battDischargeWh / 1000;
    const hemat = Math.max(0, pvKwh + dis - chg);
    await db.dailyEnergy.update({
      where: { id: dExisting.id },
      data: {
        pvKwh: Math.round(pvKwh * 100) / 100, loadKwh: Math.round(loadKwh * 100) / 100,
        battChargeKwh: Math.round(chg * 100) / 100, battDischargeKwh: Math.round(dis * 100) / 100,
        gridImportKwh: Math.round((dExisting.gridImportKwh + delta.gridImportWh / 1000) * 100) / 100,
        hematKwh: Math.round(hemat * 100) / 100,
      },
    });
  } else {
    const hemat = Math.max(0, delta.pvWh / 1000 + delta.battDischargeWh / 1000 - delta.battChargeWh / 1000);
    await db.dailyEnergy.create({
      data: {
        deviceId: device.id, day,
        pvKwh: delta.pvWh / 1000, loadKwh: delta.loadWh / 1000,
        battChargeKwh: delta.battChargeWh / 1000, battDischargeKwh: delta.battDischargeWh / 1000,
        gridImportKwh: delta.gridImportWh / 1000,
        hematKwh: hemat,
      },
    });
  }

  // ---------- alerts + Telegram (F-7) ----------
  if (r.soc < 20) {
    const last = await db.alert.findFirst({
      where: { deviceId: device.id, type: "low_soc", ts: { gte: new Date(now.getTime() - 12 * 3600_000) } },
    });
    if (!last) {
      const res = await notifyDeviceEvent(device.id, "low_soc", `SOC ${r.soc.toFixed(0)}% — baterai hampir habis.`, "warning");
      await db.alert.create({
        data: { deviceId: device.id, type: "low_soc", severity: "warning", message: `SOC ${r.soc.toFixed(0)}% — baterai hampir habis.`, delivered: res.delivered },
      });
    }
  }
  if (r.tempC > 50) {
    const last = await db.alert.findFirst({
      where: { deviceId: device.id, type: "high_temp", ts: { gte: new Date(now.getTime() - 6 * 3600_000) } },
    });
    if (!last) {
      const res = await notifyDeviceEvent(device.id, "high_temp", `Suhu inverter ${r.tempC.toFixed(1)}°C.`, "warning");
      await db.alert.create({
        data: { deviceId: device.id, type: "high_temp", severity: "warning", message: `Suhu inverter ${r.tempC.toFixed(1)}°C — periksa ventilasi.`, delivered: res.delivered },
      });
    }
  }
  if (r.fault > 0) {
    const last = await db.alert.findFirst({
      where: { deviceId: device.id, type: "fault", ts: { gte: new Date(now.getTime() - 1 * 3600_000) } },
    });
    if (!last) {
      const res = await notifyDeviceEvent(device.id, "fault", `fault code ${r.fault}`, "critical");
      await db.alert.create({
        data: { deviceId: device.id, type: "fault", severity: "critical", message: `FAULT inverter — kode ${r.fault}. Cek LCD inverter.`, delivered: res.delivered },
      });
    }
  }

  // ---------- hasil read-back command ----------
  if (Array.isArray(body.cmd_results)) {
    for (const cr of body.cmd_results) {
      if (!cr?.id) continue;
      const cmd = await db.command.findUnique({ where: { id: String(cr.id) } }).catch(() => null);
      if (!cmd || cmd.deviceId !== device.id) continue;
      const okResult = !!cr.ok;
      await db.command.update({
        where: { id: cmd.id },
        data: {
          status: okResult ? "ack_ok" : "ack_fail",
          resultAt: now,
          resultDetail: okResult ? `read-back: ${cr.readback ?? cmd.value}` : `gagal: ${cr.error ?? "mismatch"} (read-back: ${cr.readback ?? "-"})`,
        },
      });
      await db.audit.create({
        data: {
          deviceId: device.id, actor: "device", action: "command_result",
          target: `${cmd.label} (reg ${cmd.reg})`, oldVal: cmd.oldShown, newVal: String(cmd.value),
          status: okResult ? "ok" : "fail", detail: cr.error ?? `read-back ${cr.readback ?? "-"}`,
        },
      }).catch(() => {});
    }
  }

  // ---------- antrean write untuk device (PRD §10.1) ----------
  const pending = await db.command.findMany({
    where: { deviceId: device.id, status: "pending" },
    orderBy: { createdAt: "asc" },
    take: 5,
  });
  if (pending.length) {
    await db.command.updateMany({
      where: { id: { in: pending.map((c) => c.id) } },
      data: { status: "sent", sentAt: now },
    });
  }

  return NextResponse.json({
    ok: true,
    readingId: reading.id,
    ts: now.toISOString(),
    intervalSec,
    bufferedMode: false,
    commands: pending.map((c) => ({ id: c.id, reg: c.reg, value: c.value })),
  });
}
