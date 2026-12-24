# Deposit review

The yield vault card (`ui/src/components/YieldVaultCard.tsx`) shows a review
step before a deposit is signed and submitted.

## User-visible behavior

- The **Deposit** button is now **Review deposit**. It checks the two amounts
  and opens a **Review deposit** panel. Nothing is signed at this point.
- The panel lists the vault, vault address, network, signer, token A and B
  addresses, both amounts, the estimated shares, and the minimum shares (always
  0), plus two warnings. Addresses are shown in full so they can be checked
  character by character.
- **Confirm deposit** signs and submits exactly the amounts that were reviewed.
  **Back to edit** (or Escape while focus is in the panel) closes the panel, keeps the amounts, and returns
  focus to **Review deposit**.
- While the panel is open the amount inputs are disabled, so the reviewed
  values cannot change before they are submitted.
- The panel is a labelled group with a definition list. Focus moves to its
  heading when it opens.

## Validation rules

| Case | Result |
| --- | --- |
| Empty field | Inline error, no review |
| Not a whole number (`1.5`, `-1`, `+1`, `1e3`, inner spaces) | Inline error, no review |
| Above the contract maximum (`2^127 - 1`) | Inline error, no review |
| Both amounts 0 | Inline error, no review |
| The two amounts together above `2^127 - 1` | Inline error, no review |
| One amount 0, the other above 0 | Allowed while the per-leg minimum is 0 (the contract default, `DEFAULT_MIN_DEPOSIT`). An admin can raise it, and the contract then rejects a leg below it |
| Vault paused, or no wallet or keypair | Inline error, no review |
| Estimate is 0 shares | Inline error: too small, or the vault cannot price shares |
| Vault data not loaded | Review opens; estimated shares show "Not available" |

The estimate in the panel is recomputed from the live vault data (the card
refreshes every 30 seconds). Confirm is disabled, with the reason shown, if the
vault becomes paused, the signer goes away, a transaction is in progress, the
vault address, network or signer changed since the review, or the live estimate
becomes 0 shares. A second click while a
deposit is submitting is ignored.

## Estimate and its limits

The estimate follows the vault contract at a deposit fee of 0:

- First deposit (`total_shares == 0`): `amount_a + amount_b`.
- Otherwise: `(amount_a + amount_b) * total_shares / (total_amount_a + total_amount_b)`,
  rounded down; 0 if the vault total is 0 or less.

The on-chain deposit fee (0-500 bps) is not shown in the UI, so the estimate is
before that fee and the real share count can be lower. Minimum shares is sent
as 0, so the deposit is not protected against a share-price change before it
lands. See [Slippage policy](SLIPPAGE_POLICY.md); the contract rechecks
`min_shares` at execution.

## Result and retry

- Success: the amounts are cleared and the panel closes.
- After Confirm, focus returns to **Review deposit**.
- Retry is offered only when no transaction hash came back. If the deposit landed but the card's data refresh failed afterwards, the card can report a failure, so check the transaction history before retrying (existing hook behavior, unchanged here).
- Failure: the panel closes and the amounts are kept. **Retry transaction**
  reopens the review with the same amounts instead of submitting directly.
- Withdraw and harvest are unchanged.

## Verification

Run from the repository root:

```bash
cd ui
npx jest --runInBand tests/depositReview.test.ts tests/yieldVaultDepositReview.test.tsx
npm test -- --runInBand
```

The pure rules live in `ui/src/lib/depositReview.ts`; the panel is
`ui/src/components/DepositReview.tsx`. No new environment variables or
operational steps are required.
