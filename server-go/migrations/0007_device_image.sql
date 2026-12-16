-- Foto inverter per device (URL eksternal). Kosong = pakai ilustrasi bawaan di kartu.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS image_url TEXT;
