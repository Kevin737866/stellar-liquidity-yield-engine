import React from 'react';
import { render, screen } from '@testing-library/react';
import { GovernanceActionPreview } from '@/components/GovernanceActionPreview';
import type { GovernanceProposal } from '../../sdk/src/governance';
import { ProposalState } from '../../sdk/src/governance';

const proposal = (callData: GovernanceProposal['callData']): GovernanceProposal => ({
  id: 7,
  proposer: 'GPROPOSER',
  description: 'Change the performance fee',
  callData,
  votesFor: 0n,
  votesAgainst: 0n,
  eta: 0,
  startTime: 0,
  endTime: 0,
  snapshotBlock: 0,
  state: ProposalState.Active,
  forVoters: {},
  againstVoters: {},
  quorumReached: false,
  passed: false,
});

const parameters = {
  performanceFee: 200,
  withdrawalFee: 10,
  rebalanceThreshold: 500,
  insuranceReserveTarget: 1000,
};

describe('GovernanceActionPreview', () => {
  it('shows current and proposed values for affected parameters', () => {
    render(
      <GovernanceActionPreview
        proposal={proposal([
          {
            contractAddress: 'CGOVERNANCE',
            functionName: 'set_performance_fee',
            args: [250],
          },
        ])}
        protocolParameters={parameters}
      />,
    );

    expect(screen.getByText('Action preview')).toBeInTheDocument();
    expect(screen.getByText('performanceFee')).toBeInTheDocument();
    expect(screen.getByText('200')).toBeInTheDocument();
    expect(screen.getByText('250')).toBeInTheDocument();
  });

  it('marks an unchanged value as a no-op', () => {
    render(
      <GovernanceActionPreview
        proposal={proposal([
          {
            contractAddress: 'CGOVERNANCE',
            functionName: 'set_withdrawal_fee',
            args: [10],
          },
        ])}
        protocolParameters={parameters}
      />,
    );

    expect(screen.getByText('(unchanged)')).toBeInTheDocument();
  });

  it('reports when current parameters could not be read', () => {
    render(
      <GovernanceActionPreview
        proposal={proposal([
          {
            contractAddress: 'CGOVERNANCE',
            functionName: 'set_rebalance_threshold',
            args: [750],
          },
        ])}
        protocolParameters={null}
        parameterError="RPC unavailable"
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('RPC unavailable');
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('reports non-parameter proposals as having no parameter changes', () => {
    render(
      <GovernanceActionPreview
        proposal={proposal([
          { contractAddress: 'CGOVERNANCE', functionName: 'pause', args: [] },
        ])}
        protocolParameters={parameters}
      />,
    );

    expect(
      screen.getByText('This proposal does not change any known protocol parameter.'),
    ).toBeInTheDocument();
  });
});
