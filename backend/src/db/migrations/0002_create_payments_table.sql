-- 0002_create_payments_table.sql
-- Additive only: creates a new table and indexes. No historical table, column,
-- row, or index is modified, so readers built against 0001 keep working.

CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    pact_id TEXT NOT NULL REFERENCES pacts (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
    asset TEXT NOT NULL CHECK (length(asset) > 0),
    amount_stroops TEXT NOT NULL CHECK (
        length(amount_stroops) > 0 AND amount_stroops NOT GLOB '*[^0-9]*'
    ),
    status TEXT NOT NULL CHECK (
        status IN ('pending', 'submitted', 'confirmed', 'failed', 'cancelled')
    ),
    tx_hash TEXT CHECK (
        tx_hash IS NULL OR (
            length(tx_hash) = 64 AND tx_hash NOT GLOB '*[^0-9a-f]*'
        )
    ),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    confirmed_at TEXT,
    CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)),
    UNIQUE (pact_id, idempotency_key)
);

CREATE INDEX idx_payments_pact_created_at ON payments (pact_id, created_at DESC);
CREATE INDEX idx_payments_status ON payments (status);
