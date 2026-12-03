// PolarBear Telegram notifier — F-7 (bot milik tiap user), DR-27 template dua bahasa
import { db } from "./db";

const DEDUP_MS = 5 * 60_000; // anti-spam dedup per (userId+type), default 5 menit (F-7)
const lastSent = new Map<string, number>();

type EventType = "fault" | "warning" | "offline" | "low_soc" | "high_temp" | "over_load"
  | "subscription_expired" | "subscription_reminder" | "test" | "info";

// Template event dua bahasa (DR-27) — placeholder {device}, {detail}, {waktu}
const TEMPLATES: Record<EventType, { id: string; en: string }> = {
  fault: { id: "⚠️ FAULT {device}\nKode: {detail}\nWaktu: {waktu}", en: "⚠️ FAULT {device}\nCode: {detail}\nTime: {waktu}" },
  warning: { id: "⚠️ Warning {device}\n{detail}\nWaktu: {waktu}", en: "⚠️ Warning {device}\n{detail}\nTime: {waktu}" },
  offline: { id: "📴 {device} offline\nTidak ada data > 15 menit.\nWaktu: {waktu}", en: "📴 {device} offline\nNo data for > 15 minutes.\nTime: {waktu}" },
  low_soc: { id: "🔋 SOC rendah di {device}\n{detail}\nWaktu: {waktu}", en: "🔋 Low SoC on {device}\n{detail}\nTime: {waktu}" },
  high_temp: { id: "🌡️ Suhu tinggi di {device}\n{detail}\nWaktu: {waktu}", en: "🌡️ High temperature on {device}\n{detail}\nTime: {waktu}" },
  over_load: { id: "⚡ Beban berlebih di {device}\n{detail}\nWaktu: {waktu}", en: "⚡ Overload on {device}\n{detail}\nTime: {waktu}" },
  subscription_expired: { id: "⛔ Langganan {device} kedaluwarsa.\nIngest ditolak (HTTP 402) sampai diperpanjang.", en: "⛔ Subscription for {device} expired.\nIngest rejected (HTTP 402) until renewed." },
  subscription_reminder: { id: "⏰ Pengingat: {device}\n{detail}\nWaktu: {waktu}", en: "⏰ Reminder: {device}\n{detail}\nTime: {waktu}" },
  test: { id: "✅ Uji Telegram PolarBear — {device}\nWaktu: {waktu}", en: "✅ PolarBear Telegram test — {device}\nTime: {waktu}" },
  info: { id: "ℹ️ {device}: {detail}", en: "ℹ️ {device}: {detail}" },
};

export async function sendTelegram(botToken: string, chatId: string, text: string): Promise<boolean> {
  if (!botToken || !chatId) return false;
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "" }),
      signal: ctrl.signal,
    });
    clearTimeout(to);
    return r.ok;
  } catch {
    return false;
  }
}

// Kirim event ke bot pemilik device (atau user target). delivered=true hanya jika benar terkirim.
export async function notifyUser(user: {
  id: string; botToken: string | null; chatId: string | null;
  telegramEnabled: boolean; telegramEvents: string; locale?: string;
}, ev: EventType, deviceLabel: string, detail: string, opts?: { force?: boolean }) {
  const waktu = new Intl.DateTimeFormat("id-ID", {
    dateStyle: "short", timeStyle: "short", timeZone: "Asia/Jakarta",
  }).format(new Date());
  const lang = user.locale === "en" ? "en" : "id";
  const tpl = TEMPLATES[ev] ?? TEMPLATES.info;
  const text = tpl[lang]
    .replaceAll("{device}", deviceLabel)
    .replaceAll("{detail}", detail)
    .replaceAll("{waktu}", waktu);

  if (!user.telegramEnabled || !user.botToken || !user.chatId) return { delivered: false, reason: "no_cfg" };
  const events = user.telegramEvents.split(",").map((s) => s.trim()).filter(Boolean);
  if (!opts?.force && ev !== "test" && !events.includes(ev)) return { delivered: false, reason: "event_off" };
  if (!opts?.force && ev !== "test") {
    const k = `${user.id}:${ev}`;
    const last = lastSent.get(k) ?? 0;
    if (Date.now() - last < DEDUP_MS) return { delivered: false, reason: "dedup" };
    lastSent.set(k, Date.now());
  }
  const delivered = await sendTelegram(user.botToken, user.chatId, text);
  return { delivered, reason: delivered ? "sent" : "send_fail" };
}

// Event dari device → bot pemilik device (scoped: hanya bot milik user tsb, F-7)
export async function notifyDeviceEvent(deviceId: string, ev: EventType, detail: string, sev: "info" | "warning" | "critical" = "info") {
  const device = await db.device.findUnique({ where: { id: deviceId }, include: { owner: true } });
  const label = device?.name ?? deviceId;
  const owner = device?.owner;
  if (!owner) return { delivered: false, reason: "no_owner" };
  const res = await notifyUser({
    id: owner.id, botToken: owner.botToken, chatId: owner.chatId,
    telegramEnabled: owner.telegramEnabled, telegramEvents: owner.telegramEvents, locale: owner.locale,
  }, ev, label, detail);
  return res;
}

// Reminder & expired → admin (DR-19)
export async function notifyAdmins(ev: EventType, deviceLabel: string, detail: string) {
  const admins = await db.user.findMany({ where: { role: "admin", isActive: true } });
  for (const a of admins) {
    await notifyUser({
      id: a.id, botToken: a.botToken, chatId: a.chatId,
      telegramEnabled: a.telegramEnabled, telegramEvents: a.telegramEvents, locale: a.locale,
    }, ev, deviceLabel, detail, { force: ev === "subscription_reminder" ? false : true });
  }
}
