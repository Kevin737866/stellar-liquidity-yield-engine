/**
 * Opt-in redaction of account and transaction identifiers in SDK log output (#416).
 *
 * Redaction is off by default, so existing log output is unchanged. Turn it on
 * with `SDK_REDACT_LOG_IDS=true` (or `1`). Redacted identifiers keep their first
 * and last four characters so operators can still match log lines.
 */

const ACCOUNT_ID = /\bG[A-Z2-7]{55}\b/g;
const CONTRACT_ID = /\bC[A-Z2-7]{55}\b/g;
/** 64 hex characters: transaction hashes and liquidity pool IDs. */
const HASH_HEX = /\b[0-9a-fA-F]{64}\b/g;

function mask(match: string): string {
  return `${match.slice(0, 4)}…${match.slice(-4)}`;
}

/** Replace account IDs, contract IDs and 64-hex hashes with masked forms. */
export function redactIdentifiers(text: string): string {
  return text.replace(ACCOUNT_ID, mask).replace(CONTRACT_ID, mask).replace(HASH_HEX, mask);
}

export function isLogRedactionEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.SDK_REDACT_LOG_IDS?.trim().toLowerCase();
  return value === 'true' || value === '1';
}

/** Return `text` redacted when redaction is enabled, otherwise unchanged. */
export function safeLogText(text: string, enabled: boolean = isLogRedactionEnabled()): string {
  return enabled ? redactIdentifiers(text) : text;
}
