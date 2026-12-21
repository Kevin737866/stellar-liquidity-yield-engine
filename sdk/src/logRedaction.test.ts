import { isLogRedactionEnabled, redactIdentifiers, safeLogText } from './logRedaction';

const ACCOUNT = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
const HASH = 'a'.repeat(64);

describe('log redaction (#416)', () => {
  it('masks account IDs, contract IDs and 64-hex hashes, keeping the ends', () => {
    const out = redactIdentifiers(`acct ${ACCOUNT} contract ${CONTRACT} tx ${HASH}`);
    expect(out).toBe('acct GBRP…OX2H contract CAAA…D2KM tx aaaa…aaaa');
  });

  it('leaves ordinary text and short hex untouched', () => {
    expect(redactIdentifiers('pool 0xabc failed after 3 retries')).toBe('pool 0xabc failed after 3 retries');
  });

  it('is off by default and on only for true or 1', () => {
    expect(isLogRedactionEnabled({})).toBe(false);
    expect(isLogRedactionEnabled({ SDK_REDACT_LOG_IDS: 'false' })).toBe(false);
    expect(isLogRedactionEnabled({ SDK_REDACT_LOG_IDS: 'TRUE' })).toBe(true);
    expect(isLogRedactionEnabled({ SDK_REDACT_LOG_IDS: '1' })).toBe(true);
  });

  it('safeLogText returns the input unchanged when disabled', () => {
    expect(safeLogText(`id ${ACCOUNT}`, false)).toBe(`id ${ACCOUNT}`);
    expect(safeLogText(`id ${ACCOUNT}`, true)).not.toContain(ACCOUNT);
  });
});
