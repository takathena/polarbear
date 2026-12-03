// Password hashing — scrypt (node:crypto). Dipakai auth.ts dan seed.
// Catatan: PRD DR-30 menyebut Argon2id — scrypt dipilih untuk rilis Node ini (tanpa
// dependensi native); migrasi ke Argon2id menyusul bersama port Rust.
import crypto from "node:crypto";

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const hash = crypto.scryptSync(pw, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  try {
    const [alg, Ns, rs, ps, saltHex, hashHex] = stored.split("$");
    if (alg !== "scrypt") return false;
    const hash = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 64, {
      N: Number(Ns), r: Number(rs), p: Number(ps),
    });
    return crypto.timingSafeEqual(hash, Buffer.from(hashHex, "hex"));
  } catch {
    return false;
  }
}
