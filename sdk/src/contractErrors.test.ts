import {
  CONTRACT_ERROR_CODES,
  SorobanContractError,
  formatContractErrorMessage,
  isSorobanContractError,
  normalizeContractError,
  normalizeSdkError,
  normalizeSorobanRpcError,
  parseContractError,
} from './errors';

describe('typed contract errors', () => {
  it.each([
    ['EngineError', 2, 'Paused', 'CONTRACT_ENGINE_2'],
    ['VaultError', 10, 'InsufficientShares', 'CONTRACT_VAULT_10'],
    ['RebalanceError', 4, 'StrategyNotFound', 'CONTRACT_REBALANCE_4'],
    ['RewardError', 8, 'SlippageExceeded', 'CONTRACT_REWARD_8'],
  ] as const)(
    'maps %s error code %i to %s',
    (contract, code, name, stableCode) => {
      const error = normalizeContractError(
        { error: `HostError: Error(Contract, #${code})` },
        contract,
      );

      expect(error).toBeInstanceOf(SorobanContractError);
      expect(isSorobanContractError(error)).toBe(true);
      expect(error).toMatchObject({
        name: 'SorobanContractError',
        category: 'contract_error',
        code: stableCode,
        contract,
        contractErrorCode: code,
        contractErrorName: name,
        retryable: false,
      });
      expect(error?.message).toContain(name);
      expect(CONTRACT_ERROR_CODES[contract][code]).toBe(name);
    },
  );

  it('maps an explicitly named contract error without external context', () => {
    expect(parseContractError('Error(VaultError, #10)')).toEqual({
      contract: 'VaultError',
      code: 10,
      name: 'InsufficientShares',
      raw: 'Error(VaultError, #10)',
    });
  });

  it('returns undefined for unknown codes rather than fabricating a variant', () => {
    expect(
      normalizeContractError('HostError: Error(Contract, #999)', 'VaultError'),
    ).toBeUndefined();
  });

  it('normalizes raw RPC context into a typed contract error', () => {
    const error = normalizeSdkError(
      { error: 'HostError: Error(Contract, #4)' },
      { contract: 'VaultError', operation: 'deposit' },
    );

    expect(error).toBeInstanceOf(SorobanContractError);
    expect(error).toMatchObject({
      code: 'CONTRACT_VAULT_4',
      contract: 'VaultError',
      contractErrorCode: 4,
      contractErrorName: 'AmountBelowMinimum',
      operation: 'deposit',
    });
  });

  it('preserves simulation-failure classification without a contract hint', () => {
    const error = normalizeSorobanRpcError({
      error: 'HostError: Error(Contract, #4)',
    });

    expect(error).toMatchObject({
      source: 'soroban_rpc',
      category: 'simulation_failed',
      code: 'SOROBAN_RPC_SIMULATION_FAILED',
    });
  });

  it('formats mapped variants for users and logs', () => {
    expect(
      formatContractErrorMessage({
        contract: 'VaultError',
        code: 10,
        name: 'InsufficientShares',
      }),
    ).toBe('VaultError::InsufficientShares (contract error #10)');
  });
});
