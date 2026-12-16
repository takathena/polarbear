-- Fase 0: paket harga yang bisa diubah admin, trial 14 hari, dan pencatatan
-- pembayaran manual (bukan payment gateway).
--
-- Catatan: seed di bawah hanya mengisi paket default bila key belum ada.
-- Tidak menyentuh data user/device/langganan yang sudah ada.

CREATE TABLE IF NOT EXISTS plans (
  key             TEXT PRIMARY KEY,                 -- m1|m3|m6|m12|trial|custom
  label_id        TEXT NOT NULL,
  label_en        TEXT NOT NULL,
  days            INTEGER NOT NULL,
  price_rp        DOUBLE PRECISION NOT NULL DEFAULT 0,
  base_monthly_rp DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount_pct    DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_trial        BOOLEAN NOT NULL DEFAULT FALSE,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO plans
  (key, label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, is_trial, active, sort_order)
VALUES
  ('trial', 'Trial 14 hari',       '14-day trial', 14,  0,      0,     0,     TRUE,  TRUE, 0),
  ('m1',    '1 bulan',             '1 month',      30,  16000,  16000, 0,     FALSE, TRUE, 1),
  ('m3',    '3 bulan',             '3 months',     90,  45000,  16000, 6.25,  FALSE, TRUE, 2),
  ('m6',    '6 bulan',             '6 months',     180, 84000,  16000, 12.5,  FALSE, TRUE, 3),
  ('m12',   '12 bulan',            '12 months',    365, 150000, 16000, 21.875,FALSE, TRUE, 4)
ON CONFLICT (key) DO NOTHING;

-- Menandai device yang sudah pernah memakai trial. Trial dimulai saat ingest
-- pertama berhasil, bukan saat device dibuat.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS payments (
  id          TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  plan        TEXT,
  amount_rp   DOUBLE PRECISION NOT NULL DEFAULT 0,
  method      TEXT NOT NULL DEFAULT 'transfer',     -- transfer|qris|tunai|lainnya
  note        TEXT,
  paid_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  recorded_by TEXT NOT NULL DEFAULT 'admin',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON payments (paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_device ON payments (device_id, paid_at DESC);
