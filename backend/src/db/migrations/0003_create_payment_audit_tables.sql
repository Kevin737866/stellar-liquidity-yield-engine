-- 0003_create_payment_audit_tables.sql
-- Additive only: adds attempt/event tables and a read-only summary view.
-- Historical pacts rows stay valid; a pact with no payment row reads with a
-- NULL latest_payment_status instead of needing a backfill.

CREATE TABLE payment_attempts (
    id TEXT PRIMARY KEY,
    payment_id TEXT NOT NULL REFERENCES payments (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
    status TEXT NOT NULL CHECK (status IN ('pending', 'submitted', 'confirmed', 'failed')),
    error_code TEXT CHECK (
        error_code IS NULL OR (
            length(error_code) BETWEEN 1 AND 64
            AND error_code NOT GLOB '*[^A-Z0-9_]*'
        )
    ),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (payment_id, attempt_number)
);

CREATE INDEX idx_payment_attempts_payment ON payment_attempts (payment_id, attempt_number);

CREATE TABLE payment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_id TEXT NOT NULL REFERENCES payments (id) ON UPDATE RESTRICT ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (
        event_type IN ('created', 'submitted', 'confirmed', 'failed', 'cancelled')
    ),
    idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
    occurred_at TEXT NOT NULL,
    UNIQUE (payment_id, idempotency_key)
);

CREATE INDEX idx_payment_events_payment_occurred_at
    ON payment_events (payment_id, occurred_at);

CREATE VIEW pact_payment_summaries AS
SELECT
    p.id AS pact_id,
    p.status AS pact_status,
    p.asset AS asset,
    p.amount_stroops AS amount_stroops,
    (
        SELECT pay.status
        FROM payments pay
        WHERE pay.pact_id = p.id
        ORDER BY pay.created_at DESC, pay.id DESC
        LIMIT 1
    ) AS latest_payment_status
FROM pacts p;
