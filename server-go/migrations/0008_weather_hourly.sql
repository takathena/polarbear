-- Prakiraan per jam (Open-Meteo hourly) untuk strip "6 jam ke depan" di dashboard.
-- hour_ts = waktu dinding WIB (naive), sama seperti rentang hari aplikasi.
CREATE TABLE IF NOT EXISTS weather_hourly (
  loc_key TEXT NOT NULL,
  hour_ts TIMESTAMP NOT NULL,
  temp_c DOUBLE PRECISION NOT NULL,
  cloud_pct DOUBLE PRECISION NOT NULL,
  precip_mm DOUBLE PRECISION NOT NULL,
  condition TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loc_key, hour_ts)
);
CREATE INDEX IF NOT EXISTS idx_weather_hourly_loc ON weather_hourly (loc_key, hour_ts);
