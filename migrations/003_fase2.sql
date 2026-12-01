CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    max_gateways INTEGER NOT NULL,
    max_req_per_min INTEGER NOT NULL,
    retention_days INTEGER NOT NULL,
    price_idr INTEGER NOT NULL,
    description TEXT NOT NULL DEFAULT ''
);

INSERT INTO plans (id, name, max_gateways, max_req_per_min, retention_days, price_idr, description) VALUES
  ('free', 'Starter Free', 1, 10, 7, 0, '1 Gateway · Interval 10 dtk · Retensi 7 hari'),
  ('pro', 'Pro Solar', 5, 20, 90, 99000, '5 Gateway · Interval 3 dtk · Retensi 90 hari'),
  ('business', 'Business Fleet', 25, 60, 365, 349000, '25 Gateway · High-rate · Retensi 1 tahun')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES plans(id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS organizations (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS org_members (
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'viewer', -- 'owner' | 'teknisi' | 'viewer'
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS invoices (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id TEXT NOT NULL REFERENCES plans(id),
    amount_idr INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'paid' | 'expired'
    payment_ref TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    paid_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS tenant_api_keys (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    key_hash TEXT UNIQUE NOT NULL,
    key_prefix TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS firmware_releases (
    version TEXT PRIMARY KEY,
    notes TEXT NOT NULL DEFAULT '',
    download_url TEXT NOT NULL,
    sha256 TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO firmware_releases (version, notes, download_url, sha256) VALUES
  ('2.0.0', 'Generic multi-brand Modbus reader + dynamic poll_ms sync', '/api/ota/firmware/main.py', '')
ON CONFLICT (version) DO NOTHING;
