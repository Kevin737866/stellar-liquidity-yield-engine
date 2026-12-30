/** @jest-environment node */
import { renderToString } from 'react-dom/server';
import { RewardDashboard } from '@/components/RewardDashboard';

// react-icons is not an installed dependency of the UI package; stub the icons used by RewardDashboard.
jest.mock(
  'react-icons/fa',
  () => new Proxy({}, { get: (_target, name) => (name === '__esModule' ? true : () => null) }),
  { virtual: true },
);

it('sends the reward styles from the server unescaped, so the page hydrates cleanly', () => {
  const props = {
    user: 'GUSER',
    vault: 'CVAULT',
    rewardStreams: [],
    onClaim: jest.fn(),
    onSetAutoCompound: jest.fn(),
    onClaimAndConvert: jest.fn(),
    onEmergencyWithdraw: jest.fn(),
    horizonServer: {},
    networkPassphrase: 'Test',
  };
  const css = /<style>([\s\S]*?)<\/style>/.exec(renderToString(<RewardDashboard {...props} />))?.[1];
  expect(css).toContain('.reward-empty-state[role="alert"]');
  expect(css).not.toMatch(/&(quot|#x27|gt|amp);/);
});
