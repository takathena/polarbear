#!/usr/bin/env node
/**
 * PolarBear — backup harian SQLite (DR-31 diadaptasi: simpan 7 versi).
 * Pakai `VACUUM INTO` (aman saat server berjalan).
 * Cron contoh (VPS): 10 3 * * * node /path/tools/backup.mjs /data/polarbear.db /backup
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [dbPath = "/data/polarbear.db", backupDir = "/data/backups"] = process.argv.slice(2);
const KEEP = 7;

if (!fs.existsSync(dbPath)) {
  console.error(`DB tidak ditemukan: ${dbPath}`);
  process.exit(1);
}
fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const target = path.join(backupDir, `polarbear-${stamp}.db`);

const db = new DatabaseSync(dbPath, { readOnly: false });
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
db.close();
console.log(`Backup OK: ${target} (${(fs.statSync(target).size / 1e6).toFixed(1)} MB)`);

// hapus versi lama, sisakan 7 (DR-31)
const old = fs.readdirSync(backupDir)
  .filter((f) => f.startsWith("polarbear-") && f.endsWith(".db"))
  .sort().reverse().slice(KEEP);
for (const f of old) {
  fs.unlinkSync(path.join(backupDir, f));
  console.log(`Dihapus (versi lama): ${f}`);
}
