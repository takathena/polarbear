-- Gambar per grup (URL eksternal). Kosong = pakai gambar rumah bawaan di kartu grup.
ALTER TABLE device_groups ADD COLUMN IF NOT EXISTS image_url TEXT;
