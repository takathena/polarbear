-- Lencana berkeluarga: satu slot naik level (transformasi), bukan kode baru per level.
ALTER TABLE device_achievements ADD COLUMN IF NOT EXISTS level INTEGER NOT NULL DEFAULT 1;
