/**
 * Deterministic Stellar testnet fixtures for wallet attempt lifecycle tests.
 *
 * All addresses, asset issuers and transaction hashes are synthetic public values.
 * No private keys, seeds or production data are stored in this fixture.
 */

import type {
  CanonicalStatusClient,
  CanonicalTransactionStatus,
} from '@/lib/sorobanTxHelpers';
import type { TransactionIntent } from '@/lib/wallet';

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

// Valid G/C StrKey values generated from throwaway test bytes.
export const TESTNET_ACCOUNT = 'GDQUMASKKHAHLH6VOEEYMTLGZAVNJ7NA5B2GBHYZ5FK23TZRJ4UHGEJN';
export const TESTNET_DESTINATION = 'GD7A4QFVCQ5P66BRSTHK4MJUAXXWUOWDUH3QBGM4IQ6LW6Y5IVMFKRUZ';
export const TESTNET_ISSUER = 'GBJ2DAJOJBEBELDHLEMHNQSFE4B7AE5VONYMGZRJITR7EMKPNVDVHY45';
export const TESTNET_CONTRACT = 'CADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP5KR';

export const TESTNET_USDC = {
  code: 'USDC',
  issuer: TESTNET_ISSUER,
} as const;

export const TESTNET_TX_HASH_SUCCESS =
  '1111111111111111111111111111111111111111111111111111111111111111';
export const TESTNET_TX_HASH_FAILED =
  '2222222222222222222222222222222222222222222222222222222222222222';
export const TESTNET_TX_HASH_UNKNOWN =
  '3333333333333333333333333333333333333333333333333333333333333333';

export function createTestnetPaymentIntent(
  overrides: Partial<TransactionIntent> = {}
): TransactionIntent {
  return {
    intentId: 'pact-420-testnet-payment-001',
    network: 'testnet',
    account: TESTNET_ACCOUNT,
    operation: 'payment',
    asset: TESTNET_USDC,
    amount: '10000000',
    destination: TESTNET_DESTINATION,
    ...overrides,
  };
}

export type StatusFixtureResponse = CanonicalTransactionStatus | Error;

/**
 * Deterministic canonical status client. Records each hash checked and can
 * return a status, throw a provider error, or hang to exercise timeouts.
 */
export function createFixtureStatusClient(
  responses: Record<string, StatusFixtureResponse>
): CanonicalStatusClient & {
  calls: string[];
  setResponse(hash: string, response: StatusFixtureResponse): void;
  setHanging(hash: string): void;
} {
  const table = new Map<string, StatusFixtureResponse>(Object.entries(responses));
  const hanging = new Set<string>();
  const calls: string[] = [];

  return {
    calls,
    async getTransaction(hash: string) {
      calls.push(hash);
      if (hanging.has(hash)) {
        return await new Promise<never>(() => {});
      }
      const response = table.get(hash);
      if (response instanceof Error) {
        throw response;
      }
      if (response) {
        return { status: response };
      }
      return { status: 'NOT_FOUND' as const };
    },
    setResponse(hash: string, response: StatusFixtureResponse) {
      hanging.delete(hash);
      table.set(hash, response);
    },
    setHanging(hash: string) {
      hanging.add(hash);
    },
  };
}
