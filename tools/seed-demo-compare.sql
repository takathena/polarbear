-- Device dummy padat untuk latihan membaca grafik Perbandingan.
-- Data fiktif 365 hari terakhir, tidak menyentuh device asli.
-- Hapus kapan saja: DELETE FROM devices WHERE id = 'pb-dev-demo-compare';
-- (baris daily_energy ikut terhapus cascade)

SELECT setseed(0.42);

INSERT INTO devices (id, name, token_hash, profile_key, location, owner_user_id, status, loc_key)
SELECT
  'pb-dev-demo-compare',
  'DEMO - Contoh Perbandingan (dummy)',
  'demo-token-hash-not-usable',
  (SELECT key FROM profiles ORDER BY key LIMIT 1),
  'Jakarta (dummy)',
  (SELECT id FROM users ORDER BY email LIMIT 1),
  'online',
  'demo'
ON CONFLICT (id) DO NOTHING;

WITH gen AS (
  SELECT
    d::date AS day,
    GREATEST(1.2, 8.0 + 3.0 * sin(extract(doy FROM d) / 365.0 * 6.2832 - 1.2)
      + (random() - 0.5) * 4.0
      + CASE WHEN extract(isodow FROM d) >= 6 THEN 1.0 ELSE 0.0 END) AS pv,
    GREATEST(2.5, 5.5 + (random() - 0.5) * 3.0
      + CASE WHEN extract(isodow FROM d) >= 6 THEN 1.5 ELSE 0.0 END) AS load
  FROM generate_series(current_date - 364, current_date, interval '1 day') d
)
INSERT INTO daily_energy
  (device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, weather_condition, cloud_pct)
SELECT
  'pb-dev-demo-compare',
  day,
  round(pv::numeric, 2),
  round(load::numeric, 2),
  round((pv * 0.35)::numeric, 2),
  round((pv * 0.28)::numeric, 2),
  round(GREATEST(load - pv * 0.9, 0)::numeric, 2),
  round(LEAST(pv * 0.85, load * 0.85)::numeric, 2),
  (ARRAY['Cerah', 'Cerah Berawan', 'Berawan', 'Hujan Ringan', 'Cerah'])[1 + (extract(day FROM day)::int % 5)],
  15 + (extract(day FROM day)::int % 5) * 12
FROM gen
ON CONFLICT (device_id, day) DO NOTHING;
