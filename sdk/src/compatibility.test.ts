import { evaluateStorageCompatibility, SDK_STORAGE_VERSION } from './compatibility';

describe('evaluateStorageCompatibility (#413)', () => {
  it('reports compatible only for an exact match', () => {
    const report = evaluateStorageCompatibility(SDK_STORAGE_VERSION);
    expect(report.status).toBe('compatible');
    expect(report.deployedStorageVersion).toBe(SDK_STORAGE_VERSION);
  });

  it('reports an older contract with a migration hint', () => {
    const report = evaluateStorageCompatibility(0, 2);
    expect(report.status).toBe('contract_older');
    expect(report.message).toMatch(/migration/i);
  });

  it('reports a newer contract with an SDK upgrade hint', () => {
    const report = evaluateStorageCompatibility(3, 2);
    expect(report.status).toBe('contract_newer');
    expect(report.message).toMatch(/upgrade the sdk/i);
  });

  it('treats missing or invalid versions as unknown without throwing', () => {
    for (const bad of [null, undefined, -1, 1.5, Number.NaN]) {
      const report = evaluateStorageCompatibility(bad as number | null | undefined);
      expect(report.status).toBe('unknown');
      expect(report.deployedStorageVersion).toBeNull();
    }
  });
});
