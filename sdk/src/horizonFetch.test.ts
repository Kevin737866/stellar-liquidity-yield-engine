import { HorizonVolatilitySource, type SdkFetch } from './arbitrage';

const NOW_MS = Date.parse('2026-09-25T12:00:00Z');
const iso = (secondsAgo: number) => new Date(NOW_MS - secondsAgo * 1000).toISOString();

const records = [
  { ledger_close_time: iso(86400 * 6), price: { n: '100', d: '100' } },
  { ledger_close_time: iso(86400 * 5), price: { n: '110', d: '100' } },
  { ledger_close_time: iso(86400 * 4), price: { n: '100', d: '100' } },
  { ledger_close_time: iso(86400 * 3), price: { n: '110', d: '100' } },
  { ledger_close_time: iso(60 * 60), price: { n: '100', d: '100' } },
  { ledger_close_time: iso(60 * 30), price: { n: '110', d: '100' } },
  { ledger_close_time: iso(60), price: { n: '100', d: '100' } },
];

function fakeFetch(body: any, status = 200) {
  const calls: Array<{ url: string; init?: any }> = [];
  const fetchImpl: SdkFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}

describe('HorizonVolatilitySource with an injected fetch (#414)', () => {
  it('requests the pool trades through the injected fetch with the expected URL and headers', async () => {
    const { fetchImpl, calls } = fakeFetch({ _embedded: { records } });
    const source = new HorizonVolatilitySource('https://horizon.test/', { now: () => NOW_MS, fetch: fetchImpl });

    await source.getVolatility('pool/id');

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://horizon.test/liquidity_pools/pool%2Fid/trades?order=desc&limit=200');
    expect(calls[0].init.headers.accept).toBe('application/json');
  });

  it('computes volatility from the records in the response body', async () => {
    const { fetchImpl } = fakeFetch({ _embedded: { records } });
    const metrics = await new HorizonVolatilitySource('https://horizon.test', {
      now: () => NOW_MS,
      fetch: fetchImpl,
    }).getVolatility('pool');

    expect(metrics).not.toBeNull();
    expect(metrics!.sampleSize_7d).toBe(7);
  });

  it('returns null, and does not throw, on an HTTP error', async () => {
    const { fetchImpl } = fakeFetch({}, 503);
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const metrics = await new HorizonVolatilitySource('https://horizon.test', {
      now: () => NOW_MS,
      fetch: fetchImpl,
    }).getVolatility('pool');

    expect(metrics).toBeNull();
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it('treats a body without records as no history', async () => {
    const { fetchImpl } = fakeFetch({});
    const metrics = await new HorizonVolatilitySource('https://horizon.test', {
      now: () => NOW_MS,
      fetch: fetchImpl,
    }).getVolatility('pool');

    expect(metrics).toBeNull();
  });
});
