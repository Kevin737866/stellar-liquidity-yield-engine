import {
  normalizeParameterValue,
  previewGovernanceAction,
} from './governance';

const CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

describe('normalizeParameterValue', () => {
  it('keeps bigint precision and trims strings', () => {
    expect(normalizeParameterValue(12345678901234567890n)).toBe(
      '12345678901234567890',
    );
    expect(normalizeParameterValue('  250  ')).toBe('250');
    expect(normalizeParameterValue(true)).toBe('true');
  });

  it('renders missing values as an empty string', () => {
    expect(normalizeParameterValue(null)).toBe('');
    expect(normalizeParameterValue(undefined)).toBe('');
  });
});

describe('previewGovernanceAction', () => {
  it('previews the affected parameter with its current and proposed values', () => {
    const preview = previewGovernanceAction(
      {
        contractAddress: CONTRACT,
        functionName: 'set_performance_fee',
        args: [250],
      },
      { performanceFee: 200, withdrawalFee: 10, rebalanceThreshold: 500, insuranceReserveTarget: 1000 },
    );

    expect(preview.parameterChanges).toEqual([
      {
        name: 'performanceFee',
        currentValue: '200',
        proposedValue: '250',
        changed: true,
      },
    ]);
    expect(preview.hasChanges).toBe(true);
    expect(preview.warnings).toEqual([]);
    expect(preview.unresolvedParameters).toEqual([]);
  });

  it('reports a no-op when the proposed value already matches', () => {
    const preview = previewGovernanceAction(
      {
        contractAddress: CONTRACT,
        functionName: 'set_withdrawal_fee',
        args: [10],
      },
      { withdrawalFee: 10 },
    );

    expect(preview.hasChanges).toBe(false);
    expect(preview.parameterChanges[0]).toMatchObject({
      name: 'withdrawalFee',
      currentValue: '10',
      proposedValue: '10',
      changed: false,
    });
  });

  it('resolves the target of a parameter-change proposal from its arguments', () => {
    const preview = previewGovernanceAction(
      {
        contractAddress: CONTRACT,
        functionName: 'propose_parameter_change',
        args: ['insurance_reserve_target', 1500n],
      },
      { insuranceReserveTarget: 1000n },
    );

    expect(preview.parameterChanges).toEqual([
      {
        name: 'insuranceReserveTarget',
        currentValue: '1000',
        proposedValue: '1500',
        changed: true,
      },
    ]);
  });

  it('flags parameters whose current value is unknown instead of hiding them', () => {
    const preview = previewGovernanceAction(
      {
        contractAddress: CONTRACT,
        functionName: 'set_rebalance_threshold',
        args: [750],
      },
      {},
    );

    expect(preview.parameterChanges[0]).toMatchObject({
      name: 'rebalanceThreshold',
      currentValue: null,
      proposedValue: '750',
      changed: true,
    });
    expect(preview.warnings).toContain(
      'No current value is recorded for rebalanceThreshold.',
    );
  });

  it('names unknown arguments positionally and warns', () => {
    const preview = previewGovernanceAction(
      {
        contractAddress: CONTRACT,
        functionName: 'custom_action',
        args: [1, 2],
      },
      {},
      { parameterNames: ['first'] },
    );

    expect(preview.parameterChanges.map((change) => change.name)).toEqual([
      'first',
      'arg1',
    ]);
    expect(preview.unresolvedParameters).toEqual(['arg1']);
    expect(preview.warnings.join(' ')).toContain('Argument 1');
  });

  it('handles an action with no arguments as a no-op with a warning', () => {
    const preview = previewGovernanceAction(
      { contractAddress: CONTRACT, functionName: 'pause', args: [] },
      {},
    );

    expect(preview.parameterChanges).toEqual([]);
    expect(preview.hasChanges).toBe(false);
    expect(preview.warnings[0]).toContain('no arguments');
  });

  it('rejects malformed call data', () => {
    expect(() =>
      previewGovernanceAction(
        { contractAddress: CONTRACT, functionName: '', args: [] },
        {},
      ),
    ).toThrow(TypeError);
    expect(() =>
      previewGovernanceAction(
        {
          contractAddress: CONTRACT,
          functionName: 'set_performance_fee',
          args: 'nope' as unknown as unknown[],
        },
        {},
      ),
    ).toThrow(TypeError);
    expect(() => previewGovernanceAction(null as any, {})).toThrow(TypeError);
  });
});
