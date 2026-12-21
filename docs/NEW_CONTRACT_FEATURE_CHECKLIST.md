# New contract feature checklist

Short internal checklist for adding a new contract feature, so placeholder
logic is never copied into production code by mistake.

## Example-only / non-production helpers

These helpers are illustrative only. They must **not** be used, copied, or
relied on by new production code:

| Helper | Location | Why it is example-only |
| --- | --- | --- |
| `calculate_pending_rewards` | `src/yield_vault.rs` | Ignores its arguments and always returns the simulated constant `1000`; it never queries the AMM pool for actual claimable rewards. Its only caller, `harvest`, is annotated at the call site. |

When you add another placeholder, add it to this table in the same PR and
mark it `EXAMPLE-ONLY / NON-PRODUCTION` in its doc comment. When a helper
gets a real implementation, remove its row in the same PR.

## Before opening a PR for a new contract feature

- [ ] No placeholder/simulated return values: every amount comes from real
      state or a real cross-contract call, and call failures are handled.
- [ ] No helper from the table above is called or copied.
- [ ] Public functions have `///` doc comments; no `unwrap()` in contract
      code (see `CONTRIBUTING.md`).
- [ ] Tests cover the new behaviour, including failure/edge cases, and
      existing tests still pass (`cargo test`).
- [ ] `cargo fmt` and `cargo clippy` pass.
- [ ] README/docs updated where behaviour changed, and this checklist's
      table updated if placeholders were added or removed.
