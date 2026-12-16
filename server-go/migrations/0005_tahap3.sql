-- =============================================================
-- PolarBear v1.1 — TAHAP 3 (FEATURE-PLAN.md)
-- C3 Share Link · C2 Grup Device · C1 Bot Telegram · C4 API Publik & Webhook
-- =============================================================

-- ---------- C3: tautan baca-saja ----------
CREATE TABLE IF NOT EXISTS share_links (
  id         TEXT PRIMARY KEY,
  token      TEXT NOT NULL UNIQUE,           -- 24 hex acak (bisa ditebak = tidak)
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,                  -- email pembuat (user/admin)
  label      TEXT,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_share_device ON share_links (device_id);

-- ---------- C2: grup device ----------
CREATE TABLE IF NOT EXISTS device_groups (
  id            TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device_group_members (
  group_id  TEXT NOT NULL REFERENCES device_groups(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, device_id)
);

-- ---------- C1: bot Telegram ----------
-- Pemetaan chat Telegram <-> user (satu user satu chat utama; chat baru
-- menimpa yang lama). Kode penghubung sekali-pakai disimpan terpisah.
CREATE TABLE IF NOT EXISTS telegram_links (
  user_id   TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  chat_id   TEXT NOT NULL UNIQUE,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_link_codes (
  code       TEXT PRIMARY KEY,               -- "PB-XXXXXX"
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

-- ---------- C4: API publik & webhook ----------
CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,         -- SHA-256 hex dari kunci penuh
  key_prefix   TEXT NOT NULL,                -- 12 karakter pertama utk tampilan
  device_ids   TEXT NOT NULL DEFAULT '',     -- daftar id dipisah koma; kosong = semua device milik user
  expires_at   TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_apikeys_user ON api_keys (user_id);

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url        TEXT NOT NULL,
  secret     TEXT NOT NULL,                  -- utk tanda tangan HMAC-SHA256
  events     TEXT NOT NULL DEFAULT 'device_offline,subscription_expired,daily_goal',
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wh_endpoints_user ON webhook_endpoints (user_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id             TEXT PRIMARY KEY,
  endpoint_id    TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event          TEXT NOT NULL,
  payload        TEXT NOT NULL,              -- JSON body persis yang dikirim
  status         TEXT NOT NULL DEFAULT 'pending', -- pending|delivered|failed
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_code      INTEGER,
  last_error     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_whd_pending ON webhook_deliveries (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_whd_endpoint ON webhook_deliveries (endpoint_id, created_at DESC);
