-- =============================================================
-- PolarBear v1.1 — TAHAP 1 (FEATURE-PLAN.md)
-- B3 Notifikasi Pintar · A1 Dashboard Bisnis · A4 Manajemen User · B4 Perbandingan
-- Semua statement ber-guard (IF NOT EXISTS) — aman dijalankan ulang dan
-- aman di PostgreSQL polos TANPA TimescaleDB.
-- Catatan A1: harga paket TIDAK perlu kolom baru — tabel subscriptions
-- sudah punya `price_rp` sejak 0001_init.sql, dipakai langsung.
-- =============================================================

-- ---------- B3: saklar preferensi notifikasi per user ----------
-- Default: semua aturan cerdas ON kecuali "selamat pagi" (sesuai rancangan).
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  morning_on     BOOLEAN NOT NULL DEFAULT FALSE,
  pv_anomaly_on  BOOLEAN NOT NULL DEFAULT TRUE,
  night_load_on  BOOLEAN NOT NULL DEFAULT TRUE,
  battery_on     BOOLEAN NOT NULL DEFAULT TRUE,
  good_news_on   BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- B3: jejak anti-banjir-pesan (maks 1x per jenis per hari WIB, persisten
-- antar-restart — bukan map in-memory).
CREATE TABLE IF NOT EXISTS notification_log (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule     TEXT NOT NULL,               -- morning|pv_anomaly|night_load|battery|good_news
  day      TEXT NOT NULL,               -- tanggal WIB "YYYY-MM-DD" saat terakhir terkirim
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, rule)
);

-- ---------- A4: penanda sesi impersonasi ----------
-- Menyimpan TOKEN sesi admin asal (bukan id user) supaya tombol "keluar
-- dari mode bantuan" bisa mengembalikan cookie admin dengan aman.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS impersonated_by TEXT;

-- ---------- A4: index pencarian audit ----------
CREATE INDEX IF NOT EXISTS idx_audits_action ON audits (action);
CREATE INDEX IF NOT EXISTS idx_audits_actor ON audits (actor);
