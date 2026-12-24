import { isLogRedactionEnabled, redactIdentifiers, redactLogArgs, safeLogText, sdkLogger } from './logRedaction';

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

describe('redactLogArgs and sdkLogger (#416)', () => {
  const account = 'G' + 'A'.repeat(55);

  it('leaves arguments unchanged when redaction is off', () => {
    const err = new Error(`bad account ${account}`);
    expect(redactLogArgs(['msg', account, err], false)).toEqual(['msg', account, err]);
  });

  it('masks string arguments and error messages when redaction is on', () => {
    const out = redactLogArgs(['failed for', account, new Error(`bad ${account}`)], true);
    expect(out[0]).toBe('failed for');
    expect(out[1]).toBe('GAAA…AAAA');
    expect(out[2]).toBe(`Error: bad GAAA…AAAA`);
  });

  it('sdkLogger passes through to console with redaction applied', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.env.SDK_REDACT_LOG_IDS;
    process.env.SDK_REDACT_LOG_IDS = 'true';
    try {
      sdkLogger.error('id', account);
      expect(spy.mock.calls[0][1]).toBe('GAAA…AAAA');
    } finally {
      if (previous === undefined) delete process.env.SDK_REDACT_LOG_IDS; else process.env.SDK_REDACT_LOG_IDS = previous;
      spy.mockRestore();
    }
  });
});
