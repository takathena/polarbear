CREATE TABLE IF NOT EXISTS inverter_profiles (
    id UUID PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    brand TEXT NOT NULL,
    mapping_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL DEFAULT '',
    latitude DOUBLE PRECISION NOT NULL DEFAULT -6.2088,
    longitude DOUBLE PRECISION NOT NULL DEFAULT 106.8456,
    tariff_per_kwh DOUBLE PRECISION NOT NULL DEFAULT 1444.70,
    currency TEXT NOT NULL DEFAULT 'Rp',
    dashboard_bg TEXT NOT NULL DEFAULT '',
    tz_offset_min INTEGER NOT NULL DEFAULT 420,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS dashboard_bg TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS tz_offset_min INTEGER NOT NULL DEFAULT 420;

CREATE TABLE IF NOT EXISTS gateways (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id UUID REFERENCES inverter_profiles(id) ON DELETE SET NULL,
    device_id TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    token_prefix TEXT NOT NULL,
    max_req_per_min INTEGER NOT NULL DEFAULT 15,
    drop_mode BOOLEAN NOT NULL DEFAULT FALSE,
    last_seen TIMESTAMPTZ,
    last_slave INTEGER,
    last_ok BOOLEAN NOT NULL DEFAULT FALSE,
    last_error TEXT,
    last_live JSONB,
    last_holding JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE gateways ADD COLUMN IF NOT EXISTS profile_id UUID REFERENCES inverter_profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_gateways_user_id ON gateways(user_id);
CREATE INDEX IF NOT EXISTS idx_gateways_token_hash ON gateways(token_hash);

CREATE TABLE IF NOT EXISTS commands (
    id BIGSERIAL PRIMARY KEY,
    gateway_id UUID NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
    reg INTEGER NOT NULL,
    label TEXT NOT NULL,
    value INTEGER NOT NULL,
    old_raw INTEGER,
    shown TEXT,
    old_shown TEXT,
    status TEXT NOT NULL DEFAULT 'menunggu',
    detail TEXT NOT NULL DEFAULT 'Manual',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_commands_gateway_status ON commands(gateway_id, status);

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGSERIAL PRIMARY KEY,
    gateway_id UUID NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
    reg INTEGER NOT NULL,
    label TEXT NOT NULL,
    old_val TEXT,
    new_val TEXT,
    status TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_gateway ON audit_logs(gateway_id, created_at DESC);

CREATE TABLE IF NOT EXISTS daily_savings (
    gateway_id UUID NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    pv_kwh DOUBLE PRECISION NOT NULL DEFAULT 0,
    tariff_per_kwh DOUBLE PRECISION NOT NULL DEFAULT 1444.70,
    savings_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (gateway_id, day)
);

CREATE INDEX IF NOT EXISTS idx_daily_savings_day ON daily_savings(day DESC);
