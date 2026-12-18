# Backend database migrations

This folder contains the forward-only payment-schema migration baseline for issue
[#399](https://github.com/LynxXProtocol/Pactum/issues/399). It uses Node's built-in
`node:sqlite` module (Node.js >= 22.5) and adds no package dependencies.

- `src/db/migrate.ts` — authorization-gated, checksum-verified, lock-aware forward-only
  migration runner plus snapshot/restore helpers.
- `src/db/legacyRead.ts` — legacy pact reader and additive payment summary reader.
- `src/db/migrations/0001_legacy_pact_baseline.sql` — frozen historical schema.
- `src/db/migrations/0002_create_payments_table.sql` — additive `payments` table.
- `src/db/migrations/0003_create_payment_audit_tables.sql` — additive attempt/event
  tables and summary view.
- `tests/` — focused tests and deterministic prior-schema fixture.

Run from the repository root:

```bash
npm run typecheck:backend
npm run test:backend
```

Design, compatibility assumptions, error codes, and the recovery procedure are in
[`docs/PAYMENT_SCHEMA_MIGRATIONS.md`](../docs/PAYMENT_SCHEMA_MIGRATIONS.md).
