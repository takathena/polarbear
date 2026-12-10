-- Paket Custom: durasi & harga nego via admin (diatur di panel admin), banner merah darah di UI.
INSERT INTO plans
  (key, label_id, label_en, days, price_rp, base_monthly_rp, discount_pct, is_trial, active, sort_order)
VALUES
  ('custom', 'Business Plan', 'Business Plan', 365, 0, 16000, 0, FALSE, TRUE, 5)
ON CONFLICT (key) DO NOTHING;
