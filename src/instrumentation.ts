// PolarBear background jobs — PRD jobs.rs equivalent
// - device offline sweep (15 menit) + alert + Telegram (F-7)
// - subscription expiry sweep → expired + 402 semantics (F-6)
// - reminder H-7 / H-1 ke admin (DR-19), sekali per hari ~08:00 WIB
// - refresh cuaca Open-Meteo per lokasi (F-8) per jam
// - retensi readings 30 hari (PRD §8.2) + bersih-bersih command kedaluwarsa
import { db } from "@/lib/db";
import { notifyDeviceEvent, notifyAdmins } from "@/lib/notify";
import { refreshAllWeather } from "@/lib/weather";

const OFFLINE_AFTER_MS = 15 * 60_000;
let running = false;

function jakartaNow() {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit",
  }).format(new Date()); // "2026-12-03 08:05"
  const [date, time] = fmt.split(" ");
  return { date, hour: Number(time.slice(0, 2)), minute: Number(time.slice(3, 5)) };
}

async function sweepOffline() {
  const cutoff = new Date(Date.now() - OFFLINE_AFTER_MS);
  const online = await db.device.findMany({ where: { status: "online" }, select: { id: true, name: true, lastSeenAt: true } });
  for (const d of online) {
    if (d.lastSeenAt && d.lastSeenAt > cutoff) continue;
    await db.device.update({ where: { id: d.id }, data: { status: "offline" } });
    const recent = await db.alert.findFirst({
      where: { deviceId: d.id, type: "device_offline", ts: { gte: new Date(Date.now() - 6 * 3600_000) } },
    });
    if (!recent) {
      const res = await notifyDeviceEvent(d.id, "offline", "tidak ada data > 15 menit", "critical");
      await db.alert.create({
        data: {
          deviceId: d.id, type: "device_offline", severity: "critical",
          message: "Gateway offline — tidak ada data lebih dari 15 menit.",
          delivered: res.delivered,
        },
      });
    }
  }
}

async function sweepExpiry() {
  const now = new Date();
  const subs = await db.subscription.findMany({
    where: { status: "active", expiresAt: { lt: new Date() } },
    include: { device: { select: { id: true, name: true } } },
  });
  for (const s of subs) {
    await db.subscription.update({ where: { id: s.id }, data: { status: "expired" } });
    const recent = await db.alert.findFirst({
      where: { deviceId: s.deviceId, type: "subscription_expired", ts: { gte: new Date(Date.now() - 12 * 3600_000) } },
    });
    if (!recent) {
      await notifyAdmins("subscription_expired", s.device.name, "HTTP 402 aktif");
      await db.alert.create({
        data: {
          deviceId: s.deviceId, type: "subscription_expired", severity: "critical",
          message: "Langganan kedaluwarsa — ingest ditolak (HTTP 402). Gateway masuk mode buffer offline.",
        },
      });
    }
  }
}

async function sweepReminders() {
  const { date, hour } = jakartaNow();
  if (hour !== 8) return;
  const done = await db.appSetting.findUnique({ where: { key: "reminder_done" } });
  if (done?.value === date) return;
  const now = Date.now();
  const in7 = new Date(now + 7 * 86400_000);
  const subs = await db.subscription.findMany({
    where: { status: "active", expiresAt: { gte: new Date(now), lte: in7 } },
    include: { device: { select: { id: true, name: true } } },
  });
  for (const s of subs) {
    const daysLeft = Math.ceil((s.expiresAt.getTime() - now) / 86400_000);
    if (daysLeft !== 7 && daysLeft !== 1) continue; // hanya H-7 dan H-1 (DR-19)
    const dupe = await db.alert.findFirst({
      where: {
        deviceId: s.deviceId, type: "subscription_reminder",
        ts: { gte: new Date(now - 20 * 3600_000) },
        message: { contains: `H-${daysLeft}` },
      },
    });
    if (dupe) continue;
    const msg = daysLeft === 7 ? "Langganan berakhir dalam 7 hari (H-7)." : "Langganan berakhir BESOK (H-1).";
    await notifyAdmins("subscription_reminder", s.device.name, msg);
    await db.alert.create({
      data: {
        deviceId: s.deviceId, type: "subscription_reminder", severity: "warning",
        message: `${msg} Perpanjang dari Panel Admin → Kelola Perangkat.`,
        delivered: true,
      },
    });
  }
  await db.appSetting.upsert({
    where: { key: "reminder_done" },
    update: { value: date },
    create: { key: "reminder_done", value: date },
  });
}

async function sweepCommands() {
  const cutoff = new Date(Date.now() - 5 * 60_000);
  await db.command.updateMany({
    where: { status: { in: ["pending", "sent"] }, createdAt: { lt: cutoff } },
    data: { status: "expired", resultDetail: "Device tidak mengambil/mengonfirmasi perintah dalam 5 menit." },
  });
}

async function sweepRetention() {
  const { hour, minute } = jakartaNow();
  if (hour !== 3 || minute > 10) return;
  const done = await db.appSetting.findUnique({ where: { key: "retention_done" } });
  const { date } = jakartaNow();
  if (done?.value === date) return;
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  await db.reading.deleteMany({ where: { ts: { lt: cutoff } } });
  await db.hourlyEnergy.deleteMany({ where: { hourTs: { lt: new Date(Date.now() - 120 * 86400_000) } } });
  await db.appSetting.upsert({
    where: { key: "retention_done" },
    update: { value: date },
    create: { key: "retention_done", value: date },
  });
}

async function tick() {
  if (running) return;
  running = true;
  try {
    await sweepOffline();
    await sweepExpiry();
    await sweepReminders();
    await sweepCommands();
    await sweepRetention();
    const { minute } = jakartaNow();
    if (minute % 60 === 7) await refreshAllWeather().catch(() => {});
  } catch (e) {
    console.error("job tick error", e);
  } finally {
    running = false;
  }
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.DISABLE_JOBS === "1") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  console.log("[polarbear] background jobs started (60s tick)");
  setTimeout(tick, 5000).unref?.();
  setInterval(tick, 60_000).unref?.();
}
