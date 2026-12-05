-- =============================================================
-- PolarBear v2 — skema PostgreSQL + TimescaleDB
-- Migrasi resmi (sqlx migrate run) — TIDAK ADA `db push` yang
-- dijalankan otomatis saat start (perbaikan P0-2).
-- =============================================================

-- Ekstensi TimescaleDB — dipasang bila tersedia; bila tidak, skema relasional
-- tetap dibuat dengan WARNING jelas (uji lokal tanpa Timescale tetap bisa jalan).
DO $ext$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS timescaledb;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Ekstensi timescaledb tidak tersedia di server ini — fitur hypertable/retensi/kompresi dinonaktifkan.';
    END;
  END IF;
END
$ext$;

-- ------------------------------------------------------------
-- Relasional (pasangan 1:1 model Prisma lama, snake_case)
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,                    -- "scrypt$N$r$p$salt$hash" atau "argon2id$..."
  role            TEXT NOT NULL DEFAULT 'client',   -- client | admin
  locale          TEXT NOT NULL DEFAULT 'id',       -- id | en
  rate_rp_per_kwh DOUBLE PRECISION NOT NULL DEFAULT 1444.7,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  bot_token       TEXT,
  chat_id         TEXT,
  telegram_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  telegram_events TEXT NOT NULL DEFAULT 'fault,warning,offline,low_soc',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT PRIMARY KEY,                    -- nilai cookie pb_session (di-hash? lihat P2; disimpan apa adanya seperti v1)
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS profiles (
  key           TEXT PRIMARY KEY,
  vendor        TEXT NOT NULL,
  model         TEXT NOT NULL,
  protocol      TEXT NOT NULL DEFAULT 'modbus-rtu',
  baudrate      INTEGER NOT NULL DEFAULT 9600,
  description   TEXT,
  writable_json TEXT NOT NULL DEFAULT '[]',
  metrics_json  TEXT NOT NULL DEFAULT '[]',
  decoder_json  TEXT NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  serial        TEXT UNIQUE,
  token_hash    TEXT NOT NULL UNIQUE,               -- SHA-256 hex dari token pb_...
  token_enc     TEXT NOT NULL DEFAULT '',           -- AES-256-GCM iv:tag:data (kompatibel format v1)
  profile_key   TEXT NOT NULL REFERENCES profiles(key),
  location      TEXT,
  lat           DOUBLE PRECISION,
  lon           DOUBLE PRECISION,
  loc_key       TEXT,                               -- "lat.toFixed(2),lon.toFixed(2)" (F-8)
  owner_user_id TEXT REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'offline',
  last_seen_at  TIMESTAMPTZ,
  alert_config  JSONB,                              -- P1-7: ambang per device (null = pakai global)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices (owner_user_id);

CREATE TABLE IF NOT EXISTS subscriptions (
  id         TEXT PRIMARY KEY,
  device_id  TEXT NOT NULL UNIQUE REFERENCES devices(id) ON DELETE CASCADE,
  plan       TEXT NOT NULL DEFAULT 'monthly',       -- m1|m3|m6|m12|custom
  status     TEXT NOT NULL DEFAULT 'active',        -- active|expired|revoked
  starts_at  TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  price_rp   DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_subs_status_expiry ON subscriptions (status, expires_at);

CREATE TABLE IF NOT EXISTS alerts (
  id        TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  type      TEXT NOT NULL,
  severity  TEXT NOT NULL,
  message   TEXT NOT NULL,
  ts        TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at   TIMESTAMPTZ,
  delivered BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_alerts_device_ts ON alerts (device_id, ts DESC);

-- P0-6: nilai aktual (reported) vs keinginan (desired) dipisah.
-- Kolom `values` = nilai TERLAPOR dari inverter (hasil baca holding), bukan keinginan UI.
CREATE TABLE IF NOT EXISTS device_settings (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  values    TEXT NOT NULL DEFAULT '{}',             -- reported (dari holding_raw)
  desired   TEXT NOT NULL DEFAULT '{}',             -- antrian keinginan UI (belum ack)
  synced_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS commands (
  id            TEXT PRIMARY KEY,
  device_id     TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  reg           INTEGER NOT NULL,
  value         INTEGER NOT NULL,
  label         TEXT NOT NULL,
  key           TEXT,                               -- id spec writable (utk rollback desired, P0-6)
  old_shown     TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',    -- pending|sent|ack_ok|ack_fail|expired
  detail        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at       TIMESTAMPTZ,
  result_at     TIMESTAMPTZ,
  result_detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_commands_device_status ON commands (device_id, status);
CREATE INDEX IF NOT EXISTS idx_commands_created ON commands (created_at);

CREATE TABLE IF NOT EXISTS audits (
  id        TEXT PRIMARY KEY,
  device_id TEXT,
  user_id   TEXT,
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL,
  target    TEXT,
  old_val   TEXT,
  new_val   TEXT,
  status    TEXT NOT NULL DEFAULT 'ok',
  detail    TEXT,
  ts        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audits_ts ON audits (ts DESC);
CREATE INDEX IF NOT EXISTS idx_audits_device ON audits (device_id);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weather_days (
  id        TEXT PRIMARY KEY,
  loc_key   TEXT NOT NULL DEFAULT 'global',
  day       TEXT NOT NULL,                          -- "YYYY-MM-DD" (zona lokasi Open-Meteo)
  cloud_pct DOUBLE PRECISION NOT NULL,
  condition TEXT NOT NULL,                          -- clear|partly|cloudy|rain
  temp_min_c DOUBLE PRECISION NOT NULL,
  temp_max_c DOUBLE PRECISION NOT NULL,
  humidity  DOUBLE PRECISION NOT NULL DEFAULT 70,
  wind_kph  DOUBLE PRECISION NOT NULL DEFAULT 0,
  precip_mm DOUBLE PRECISION NOT NULL DEFAULT 0,
  forecast  BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loc_key, day)
);
CREATE INDEX IF NOT EXISTS idx_weather_loc_day ON weather_days (loc_key, day DESC);

-- P1-3: dedupe payload idempoten (payload_id per device, dibersihkan job)
CREATE TABLE IF NOT EXISTS ingest_dedupe (
  device_id  TEXT NOT NULL,
  payload_id TEXT NOT NULL,
  ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, payload_id)
);

-- ------------------------------------------------------------
-- Time-series: readings HYPERTABLE (TimescaleDB)
-- Guard: bila ekstensi timescaledb tidak terpasang, skema relasional tetap
-- dibuat dan server tetap berjalan (fitur hypertable/cagg/retensi mati dengan
-- NOTICE jelas) — produksi WAJIB memakai image timescale/timescaledb.
-- ------------------------------------------------------------
-- ts = waktu DEVICE jika firmware v4 mengirim device_ts (P1-2),
--      selain itu waktu server. Delta energi disimpan penuh tanpa
--      pembulatan (perbaikan P0-1 — pembulatan hanya saat tampil).
CREATE TABLE IF NOT EXISTS readings (
  id               TEXT NOT NULL,
  device_id        TEXT NOT NULL,
  ts               TIMESTAMPTZ NOT NULL,
  ts_source        TEXT NOT NULL DEFAULT 'server',  -- server | device
  pv_w             DOUBLE PRECISION NOT NULL DEFAULT 0,
  load_w           DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_w           DOUBLE PRECISION NOT NULL DEFAULT 0,
  soc              DOUBLE PRECISION NOT NULL DEFAULT 50,
  grid_w           DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_v           DOUBLE PRECISION NOT NULL DEFAULT 0,
  bat_v            DOUBLE PRECISION NOT NULL DEFAULT 0,
  temp_c           DOUBLE PRECISION NOT NULL DEFAULT 30,
  fault            INTEGER NOT NULL DEFAULT 0,
  warning          INTEGER NOT NULL DEFAULT 0,
  pv_wh            DOUBLE PRECISION NOT NULL DEFAULT 0,
  load_wh          DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_charge_wh   DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_discharge_wh DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_import_wh   DOUBLE PRECISION NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_readings_device_ts ON readings (device_id, ts DESC);
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_readings_device_ts'
  ) THEN
    ALTER TABLE readings ADD CONSTRAINT uq_readings_device_ts UNIQUE (device_id, ts);
  END IF;
END $$;

DO $timescale$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
    -- Hypertable + idempotensi berbasis (device_id, ts) (P1-3)
    PERFORM create_hypertable('readings', 'ts', chunk_time_interval => INTERVAL '1 day',
      if_not_exists => TRUE, migrate_data => TRUE);

    -- Kompresi native setelah 7 hari (segment per device agar query per device tetap cepat)
    ALTER TABLE readings SET (
      timescaledb.compress,
      timescaledb.compress_segmentby = 'device_id',
      timescaledb.compress_orderby = 'ts DESC'
    );
    PERFORM add_compression_policy('readings', INTERVAL '7 days', if_not_exists => TRUE);

    -- Retensi raw 30 hari — menggantikan job retensi v1
    PERFORM add_retention_policy('readings', INTERVAL '30 days', if_not_exists => TRUE);

    -- Agregat per jam: CONTINUOUS AGGREGATE (real-time) — P1-4 & P1-5
    EXECUTE $cagg$
      CREATE MATERIALIZED VIEW hourly_energy
      WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
      SELECT
        device_id,
        time_bucket(INTERVAL '1 hour', ts)          AS hour_ts,
        sum(pv_wh)            AS pv_wh,
        sum(load_wh)          AS load_wh,
        sum(batt_charge_wh)   AS batt_charge_wh,
        sum(batt_discharge_wh) AS batt_discharge_wh,
        sum(grid_import_wh)   AS grid_import_wh,
        avg(soc)              AS soc_avg
      FROM readings
      GROUP BY device_id, hour_ts
      WITH NO DATA
    $cagg$;


    -- Retensi agregat jam 120 hari (sama seperti HourlyEnergy v1)
  ELSE
    RAISE WARNING 'Ekstensi timescaledb TIDAK terpasang — readings jadi tabel biasa, hourly_energy tidak dibuat. PASANG TIMESCALEDB UNTUK PRODUKSI (image timescale/timescaledb:latest-pg16).';
  END IF;
END
$timescale$;

-- ------------------------------------------------------------
-- Agregat harian: TABEL PERMANEN (bukan hypertable), di-upsert ATOMIK
-- dari jalur ingest dengan satu statement ON CONFLICT (perbaikan P1-4)
-- dan TANPA pembulatan (perbaikan P0-1). weather_condition diisi
-- langsung saat ingest + job sinkronisasi cuaca (perbaikan P1-1).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS daily_energy (
  device_id        TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  day              DATE   NOT NULL,                  -- tanggal Asia/Jakarta
  pv_kwh           DOUBLE PRECISION NOT NULL DEFAULT 0,
  load_kwh         DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_charge_kwh  DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_discharge_kwh DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_import_kwh  DOUBLE PRECISION NOT NULL DEFAULT 0,
  hemat_kwh        DOUBLE PRECISION NOT NULL DEFAULT 0,
  weather_condition TEXT NOT NULL DEFAULT '-',
  cloud_pct        DOUBLE PRECISION NOT NULL DEFAULT 50,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, day)
);
CREATE INDEX IF NOT EXISTS idx_daily_device_day ON daily_energy (device_id, day DESC);
