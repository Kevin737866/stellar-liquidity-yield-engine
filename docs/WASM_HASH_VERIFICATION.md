# Deployed WASM Hash Verification

Contract upgrades are only safe when the WASM running on chain is exactly the
artifact that was reviewed and released. `scripts/verify-wasm-hashes.cjs` makes
that comparison explicit: it hashes the build artifacts, checks them against the
hashes recorded for the release, and (when deployed hashes are recorded)
compares the release hashes with what is live on the network.

## When to run it

- In the release pipeline, before publishing a release manifest.
- After deploying or upgrading a contract, to confirm the deployed code matches
  the release.
- During incident response, to prove which binary a contract is running.

## Release manifest

The manifest lists each contract's artifact path and expected SHA-256 digest.
Hashes are lowercase hex encoded. Paths are resolved relative to the manifest
file unless `--artifacts-dir` is provided.

```json
{
  "artifacts": [
    {
      "name": "yield-vault",
      "path": "target/wasm32-unknown-unknown/release/stellar_liquidity_yield_engine.wasm",
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  ],
  "deployed": [
    {
      "name": "yield-vault",
      "contractId": "C...",
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  ]
}
```

`deployed` is optional. When it is present, every entry must name an artifact in
the same manifest; a deployed contract with no release artifact is reported as
`unreleased`, because a hand-built binary must not pass as a release.

## Running the check

```bash
node scripts/verify-wasm-hashes.cjs --manifest release-wasm.json
```

Options:

- `--manifest <file>` (required) — release manifest to verify.
- `--artifacts-dir <dir>` — base directory for relative artifact paths.
- `--json` — print a machine-readable report instead of the table.
- `--help` — usage.

Exit codes:

| Code | Meaning |
| ---- | ------- |
| 0 | Every artifact and deployed hash matches. |
| 1 | A hash mismatch, missing artifact, or invalid manifest. |
| 2 | Invalid command-line usage. |

The same check is available through npm:

```bash
npm run verify:wasm -- --manifest release-wasm.json
```

## Interpreting failures

- `MISMATCH <name>` — the file on disk differs from the recorded hash. Rebuild
  from the tagged commit and diff the artifacts; do not deploy a mismatched
  build.
- `MISSING <name>` — the artifact file is absent. Build the contract first
  (see `.github/workflows/ci.yml`, `wasm` job).
- `MISMATCH deployed <name>` — the on-chain code differs from the release.
  Do not approve an upgrade until the deployed hash is explained.
- `UNRELEASED deployed <name>` — the deployed contract has no matching release
  artifact. Publish the release artifact that produced it.

## Operational checklist

1. Build each contract with the `wasm` matrix job.
2. Compute hashes and write them into the release manifest.
3. Run `npm run verify:wasm -- --manifest <manifest>` in CI.
4. After deployment, record the observed code hash in `deployed` and re-run the
   check.
5. Keep the verified manifest with the release notes so the deployed hash can
   be audited later.
