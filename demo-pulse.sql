-- Demo pulse: satu titik data 5 menit yang natural untuk dua perangkat demo.
-- Dijalankan oleh cron setiap 5 menit agar dashboard terasa hidup.
DO $$
DECLARE
  d RECORD;
  h NUMERIC;
  kwp NUMERIC;
  loadbase NUMERIC;
  evening NUMERIC;
  cap NUMERIC;
  cloud NUMERIC;
  pv NUMERIC;
  load_w NUMERIC;
  soc NUMERIC;
  batt NUMERIC;
  ch NUMERIC;
  dis NUMERIC;
  grid NUMERIC;
  dt NUMERIC := 5.0 / 60.0;
  pv_wh NUMERIC;
  load_wh NUMERIC;
  ch_wh NUMERIC;
  dis_wh NUMERIC;
  grid_wh NUMERIC;
  today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  last_ts TIMESTAMPTZ;
BEGIN
  h := extract(hour FROM (now() AT TIME ZONE 'Asia/Jakarta'))
     + extract(minute FROM (now() AT TIME ZONE 'Asia/Jakarta')) / 60.0;

  FOR d IN SELECT id FROM devices WHERE id IN ('pb-dev-cmh-rina', 'pb-dev-bdg-kos') LOOP
    SELECT max(ts) INTO last_ts FROM readings WHERE device_id = d.id;
    IF last_ts IS NOT NULL AND last_ts > now() - interval '4 minutes' THEN
      CONTINUE;
    END IF;

    IF d.id = 'pb-dev-cmh-rina' THEN
      kwp := 3.4; loadbase := 0.35; evening := 1.15; cap := 10.0;
    ELSE
      kwp := 2.9; loadbase := 0.75; evening := 1.65; cap := 15.0;
    END IF;

    SELECT r.soc INTO soc FROM readings r WHERE r.device_id = d.id ORDER BY r.ts DESC LIMIT 1;
    soc := COALESCE(soc, 85);

    cloud := 0.9 + 0.07 * sin(extract(epoch FROM now()) / 2400.0
      + (CASE WHEN d.id = 'pb-dev-cmh-rina' THEN 0.0 ELSE 2.1 END));
    pv := GREATEST(0, kwp * sin(pi() * (h - 6) / 12)) * cloud * 1000;
    IF h < 6 OR h > 18 THEN pv := 0; END IF;

    load_w := (loadbase
      + 0.55 * exp(-power((h - 7.2) / 0.9, 2))
      + evening * exp(-power((h - 19.2) / 1.4, 2))
      + 0.08 * sin(extract(epoch FROM now()) / 900.0
        + (CASE WHEN d.id = 'pb-dev-cmh-rina' THEN 1.0 ELSE 4.0 END))) * 1000;
    load_w := GREATEST(120, load_w);

    IF pv > load_w THEN
      ch := LEAST(pv - load_w, 1800, GREATEST(0, (99.5 - soc) / 100.0 * cap * 1000 / dt));
      dis := 0;
      batt := -ch;
    ELSE
      dis := LEAST(load_w - pv, 1500, GREATEST(0, (soc - 18) / 100.0 * cap * 1000 / dt));
      ch := 0;
      batt := dis;
    END IF;
    grid := GREATEST(0, load_w - pv - dis);

    soc := GREATEST(15, LEAST(100, soc + (ch - dis) * dt / (cap * 1000) * 100));

    pv_wh := pv * dt; load_wh := load_w * dt; ch_wh := ch * dt; dis_wh := dis * dt; grid_wh := grid * dt;

    INSERT INTO readings (
      id, device_id, ts, ts_source, pv_w, load_w, batt_w, soc, grid_w, grid_v, bat_v, temp_c,
      fault, warning, pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh
    ) VALUES (
      'rd-pulse-' || d.id || '-' || extract(epoch FROM now())::bigint,
      d.id, now(), 'device',
      round(pv)::int, round(load_w)::int, round(batt)::int, round(soc::numeric, 1),
      round(grid)::int,
      round((230 + 1.5 * sin(extract(epoch FROM now()) / 300.0))::numeric, 1),
      round((48 + soc * 0.05)::numeric, 1),
      round((26 + (pv / 1000.0) * 2.8 + 1.2 * sin(extract(epoch FROM now()) / 600.0))::numeric, 1),
      0, 0,
      round(pv_wh::numeric, 1), round(load_wh::numeric, 1), round(ch_wh::numeric, 1),
      round(dis_wh::numeric, 1), round(grid_wh::numeric, 1)
    );

    INSERT INTO daily_energy (
      device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh,
      grid_import_kwh, hemat_kwh, weather_condition, cloud_pct, updated_at
    ) VALUES (
      d.id, today, pv_wh / 1000.0, load_wh / 1000.0, ch_wh / 1000.0, dis_wh / 1000.0,
      grid_wh / 1000.0, GREATEST(0, (pv_wh + dis_wh - ch_wh) / 1000.0),
      CASE WHEN cloud < 0.85 THEN 'rain' WHEN cloud < 0.92 THEN 'cloudy' ELSE 'clear' END,
      round(cloud * 100::numeric, 1), now()
    ) ON CONFLICT (device_id, day) DO UPDATE SET
      pv_kwh = daily_energy.pv_kwh + EXCLUDED.pv_kwh,
      load_kwh = daily_energy.load_kwh + EXCLUDED.load_kwh,
      batt_charge_kwh = daily_energy.batt_charge_kwh + EXCLUDED.batt_charge_kwh,
      batt_discharge_kwh = daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh,
      grid_import_kwh = daily_energy.grid_import_kwh + EXCLUDED.grid_import_kwh,
      hemat_kwh = GREATEST(0,
        daily_energy.pv_kwh + EXCLUDED.pv_kwh
        + daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh
        - daily_energy.batt_charge_kwh - EXCLUDED.batt_charge_kwh),
      updated_at = now();

    UPDATE devices SET last_seen_at = now(), status = 'online' WHERE id = d.id;
  END LOOP;
END $$;

CALL refresh_continuous_aggregate('hourly_energy', now() - interval '3 hours', now());
