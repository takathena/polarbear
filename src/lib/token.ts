// Device token utils (DR-32) — dipakai auth.ts dan seed.
// Format: `pb_` + 32 karakter base62. Autentikasi: SHA-256. Salinan AES-256-GCM untuk
// re-display provisioning oleh owner (penyimpangan sadar dari DR-32 — terdokumentasi
// di IMPLEMENTATION-NOTES; token tidak pernah muncul di log & tidak terlihat client).
import crypto from "node:crypto";

const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function genDeviceToken(): string {
  const bytes = crypto.randomBytes(32);
  let s = "pb_";
  for (let i = 0; i < 32; i++) s += B62[bytes[i] % 62];
  return s;
}

export function sha256Hex(v: string): string {
  return crypto.createHash("sha256").update(v).digest("hex");
}

function encKey(): Buffer {
  return crypto.createHash("sha256").update(process.env.APP_SECRET || "polarbear-default-secret-change-me").digest();
}

export function encryptToken(token: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const enc = Buffer.concat([c.update(token, "utf8"), c.final()]);
  return `${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${enc.toString("hex")}`;
}

export function decryptToken(enc: string): string | null {
  try {
    const [ivHex, tagHex, dataHex] = enc.split(":");
    const d = crypto.createDecipheriv("aes-256-gcm", encKey(), Buffer.from(ivHex, "hex"));
    d.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([d.update(Buffer.from(dataHex, "hex")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
