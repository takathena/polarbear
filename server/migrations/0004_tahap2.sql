-- =============================================================
-- PolarBear v1.1 — TAHAP 2 (FEATURE-PLAN.md)
-- B2 Gamifikasi · A2 Kupon & Promo · A3 Broadcast Telegram · B1 Laporan Bulanan
-- =============================================================

-- ---------- A2: kupon ----------
-- kind: 'extra_days' = tambah N hari langganan (nilai = N hari)
--       'percent_discount' = catatan potongan persen (nilai = 1..100, tanpa
--         perubahan tanggal — sistem belum ada pembayaran mandiri; potongan
--         dicatat sebagai buku besar + audit + pesan Telegram).
CREATE TABLE IF NOT EXISTS coupons (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,          -- unik, uppercase (mis. HEMAT50)
  kind        TEXT NOT NULL,
  value       INTEGER NOT NULL,
  max_uses    INTEGER NOT NULL DEFAULT 0,    -- 0 = tanpa batas
  used_count  INTEGER NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  valid_until TIMESTAMPTZ,
  note        TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id          TEXT PRIMARY KEY,
  coupon_id   TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  days_added  INTEGER NOT NULL DEFAULT 0,
  applied_by  TEXT NOT NULL,                 -- email admin pelaksana
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_coupon_red_coupon ON coupon_redemptions (coupon_id);
CREATE INDEX IF NOT EXISTS idx_coupon_red_device ON coupon_redemptions (device_id);

-- ---------- A3: broadcast ----------
CREATE TABLE IF NOT EXISTS broadcasts (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT 'all',    -- all | active | expired
  status     TEXT NOT NULL DEFAULT 'queued', -- queued | done
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id           TEXT PRIMARY KEY,
  broadcast_id TEXT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending|sent|failed|skipped
  detail       TEXT,
  sent_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_brec_broadcast ON broadcast_recipients (broadcast_id);

-- ---------- B2: gamifikasi ----------
CREATE TABLE IF NOT EXISTS device_goals (
  device_id   TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  monthly_kwh DOUBLE PRECISION NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device_achievements (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,    -- streak7|streak30|kwh1000|dawn_champion|goal_month
  label       TEXT NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, code)
);
CREATE INDEX IF NOT EXISTS idx_ach_device ON device_achievements (device_id);

-- ---------- B1: log laporan bulanan (cegah kirim dobel) ----------
CREATE TABLE IF NOT EXISTS report_logs (
  id         TEXT PRIMARY KEY,
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,                  -- YYYY-MM (bulan yang dilaporkan)
  status     TEXT NOT NULL DEFAULT 'pending',-- pending|sent|failed|skipped
  detail     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, month)
);
