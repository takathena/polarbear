-- 1. Hapus constraint global device_id, ganti per-user (user_id, device_id)
ALTER TABLE gateways DROP CONSTRAINT IF EXISTS gateways_device_id_key;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'gateways_user_device_unique'
    ) THEN
        ALTER TABLE gateways ADD CONSTRAINT gateways_user_device_unique UNIQUE (user_id, device_id);
    END IF;
END $$;

-- 2. Undangan Organisasi (persetujuan anggota)
CREATE TABLE IF NOT EXISTS org_invites (
    token TEXT PRIMARY KEY,
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    invited_username TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'viewer',
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Audit Log Admin (Impersonate, Approve Invoice, dll)
CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    action TEXT NOT NULL,
    target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Token Lupa Password
CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
