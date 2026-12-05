-- ------------------------------------------------------------
-- 0002 — Fallback hourly_energy untuk PostgreSQL polos (tanpa TimescaleDB)
--
-- Latar: migrasi 0001 hanya membuat CONTINUOUS AGGREGATE `hourly_energy`
-- ketika ekstensi timescaledb terpasang. Di PostgreSQL polos (dipakai untuk
-- dev/CI), tabel agregat itu tidak ada sehingga GET /api/dashboard gagal
-- dengan "relation hourly_energy does not exist".
--
-- Solusi: bila timescaledb TIDAK aktif, buat `hourly_energy` sebagai VIEW
-- biasa dengan kolom yang identik dengan cagg (device_id, hour_ts, pv_wh,
-- load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh, soc_avg).
-- Aplikasi tidak perlu tahu bedanya; untuk data dev jumlahnya kecil.
--
-- PRODUKSI TETAP WAJIB TIMESCALEDB: image timescale/timescaledb:latest-pg16.
-- Saat timescaledb aktif, blok ini tidak melakukan apa-apa dan cagg asli
-- dari 0001 yang dipakai (real-time, terkompresi, berretensi 120 hari).
-- ------------------------------------------------------------
DO $fallback$
BEGIN
  IF to_regclass('public.hourly_energy') IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
    EXECUTE $view$
      CREATE VIEW hourly_energy AS
      SELECT
        device_id,
        date_trunc('hour', ts)        AS hour_ts,
        sum(pv_wh)                    AS pv_wh,
        sum(load_wh)                  AS load_wh,
        sum(batt_charge_wh)           AS batt_charge_wh,
        sum(batt_discharge_wh)        AS batt_discharge_wh,
        sum(grid_import_wh)           AS grid_import_wh,
        avg(soc)                      AS soc_avg
      FROM readings
      GROUP BY device_id, date_trunc('hour', ts)
    $view$;
    RAISE WARNING 'TimescaleDB tidak aktif: hourly_energy dibuat sebagai VIEW biasa (fallback dev). Untuk PRODUKSI pasang ekstensi timescaledb agar memakai continuous aggregate asli.';
  ELSE
    RAISE NOTICE 'hourly_energy sudah ada (cagg TimescaleDB atau fallback sebelumnya) — tidak ada perubahan.';
  END IF;
END
$fallback$;
