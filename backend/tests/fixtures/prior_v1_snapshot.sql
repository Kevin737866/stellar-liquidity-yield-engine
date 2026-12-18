-- prior_v1_snapshot.sql
-- Deterministic snapshot of a database at schema version 1, before the payment
-- tables existed. Synthetic fixture data only: no private pact terms, keys, or
-- production identifiers. The checksum below must match 0001's frozen file.
-- Fixture interface for PACT-009 / PACT-013 while those backends are absent.

CREATE TABLE pacts (
    id TEXT PRIMARY KEY,
    network TEXT NOT NULL CHECK (network IN ('testnet', 'mainnet')),
    status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'completed', 'cancelled')),
    asset TEXT NOT NULL CHECK (length(asset) > 0),
    amount_stroops TEXT NOT NULL CHECK (
        length(amount_stroops) > 0 AND amount_stroops NOT GLOB '*[^0-9]*'
    ),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_pacts_status_created_at ON pacts (status, created_at);

CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
);

INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (
    1,
    'legacy_pact_baseline',
    'd4de2c5f79c8612ac7892c98bd0cc10a3131fef43cfc13ce710659ec34e58c6c',
    '2026-01-15T10:00:00.000Z'
);

INSERT INTO pacts (id, network, status, asset, amount_stroops, created_at, updated_at) VALUES
    ('pact-legacy-testnet-001', 'testnet', 'active', 'XLM', '25000000', '2026-01-10T09:00:00.000Z', '2026-01-12T09:00:00.000Z'),
    ('pact-legacy-mainnet-002', 'mainnet', 'completed', 'USDC', '1000000000', '2026-01-11T12:30:00.000Z', '2026-01-12T12:30:00.000Z'),
    ('pact-legacy-testnet-003', 'testnet', 'draft', 'USDC', '5000000', '2026-01-14T08:15:00.000Z', '2026-01-14T08:15:00.000Z');
