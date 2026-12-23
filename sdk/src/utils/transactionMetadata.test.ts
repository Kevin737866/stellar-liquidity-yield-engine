import {
  buildTransactionResult,
  extractTransactionMetadata,
  xdrToBase64,
} from './transactionMetadata';

describe('transaction metadata extraction', () => {
  it('returns inclusion ledger, fees, XDRs, and return value from RPC responses', () => {
    const returnValue = { toXDR: () => 'return-value-xdr' };
    const transaction = {
      fee: '200',
      source: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      operations: [{}, {}],
      toXDR: () => 'transaction-envelope-xdr',
    };
    const sendResponse = { status: 'PENDING', hash: 'tx-hash' };
    const getResponse = {
      status: 'SUCCESS',
      ledger: 123,
      createdAt: 1700000000,
      applicationOrder: 2,
      feeBump: false,
      feeCharged: '150',
      envelopeXdr: 'rpc-envelope-xdr',
      resultXdr: { toXDR: () => 'rpc-result-xdr' },
      resultMetaXdr: 'rpc-meta-xdr',
      returnValue,
    };

    const result = buildTransactionResult({
      hash: 'tx-hash',
      sendResponse,
      getResponse,
      transaction,
      success: true,
      status: 'SUCCESS',
    });

    expect(result).toMatchObject({
      hash: 'tx-hash',
      success: true,
      status: 'SUCCESS',
      ledger: 123,
      fee: '200',
      feeCharged: '150',
      maxFee: '200',
      envelopeXdr: 'rpc-envelope-xdr',
      resultXdr: 'rpc-result-xdr',
      resultMetaXdr: 'rpc-meta-xdr',
      returnValue,
      returnValueXdr: 'return-value-xdr',
      createdAt: 1700000000,
      applicationOrder: 2,
      metadata: {
        status: 'SUCCESS',
        ledger: 123,
        fee: '200',
        feeCharged: '150',
        maxFee: '200',
        envelopeXdr: 'rpc-envelope-xdr',
        resultXdr: 'rpc-result-xdr',
        resultMetaXdr: 'rpc-meta-xdr',
        returnValueXdr: 'return-value-xdr',
        createdAt: 1700000000,
        applicationOrder: 2,
        operationCount: 2,
      },
    });
  });

  it('extracts fee-bump fee source, inner fee, and inner operation count', () => {
    const feeBumpTransaction = {
      fee: '250',
      feeSource: 'GFEE',
      innerTransaction: {
        fee: '100',
        source: 'GINNER',
        operations: [{}],
      },
      toXDR: () => 'fee-bump-envelope-xdr',
    };

    const result = buildTransactionResult({
      hash: 'bump-hash',
      sendResponse: { status: 'PENDING', hash: 'bump-hash' },
      getResponse: { status: 'SUCCESS', ledger: 9, feeBump: true, feeCharged: '275' },
      transaction: feeBumpTransaction,
      success: true,
      status: 'SUCCESS',
    });

    expect(result).toMatchObject({
      feeBump: true,
      fee: '250',
      maxFee: '250',
      feeSource: 'GFEE',
      innerFee: '100',
      feeCharged: '275',
      envelopeXdr: 'fee-bump-envelope-xdr',
      metadata: {
        feeBump: true,
        fee: '250',
        maxFee: '250',
        feeSource: 'GFEE',
        innerFee: '100',
        innerSource: 'GINNER',
        innerOperationCount: 1,
        feeCharged: '275',
      },
    });
  });

  it('marks explicit timeout metadata as unsuccessful', () => {
    const result = buildTransactionResult({
      hash: 'timeout-hash',
      status: 'TIMEOUT',
      timedOut: true,
      timeoutMs: 25,
      code: 'CONFIRMATION_TIMEOUT',
      error: 'Timed out after 25ms waiting for transaction timeout-hash',
    });

    expect(result).toMatchObject({
      hash: 'timeout-hash',
      success: false,
      status: 'TIMEOUT',
      timedOut: true,
      timeoutMs: 25,
      code: 'CONFIRMATION_TIMEOUT',
      error: 'Timed out after 25ms waiting for transaction timeout-hash',
    });
  });

  it('normalizes XDR inputs safely', () => {
    expect(xdrToBase64('already-base64')).toBe('already-base64');
    expect(xdrToBase64(Uint8Array.from([1, 2, 3]))).toBe('AQID');
    expect(xdrToBase64({ toXDR: () => 'encoded' })).toBe('encoded');
    expect(xdrToBase64({ toXDR: () => { throw new Error('bad xdr'); } })).toBeUndefined();
    expect(xdrToBase64({ value: 1 })).toBeUndefined();
  });

  it('ignores missing and non-object metadata sources', () => {
    expect(extractTransactionMetadata(undefined, null, 'not-an-object', 42)).toEqual({});
  });
});
