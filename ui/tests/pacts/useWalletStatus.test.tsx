import { act, renderHook, waitFor } from '@testing-library/react';
import { useWalletStatus } from '@/features/pacts/useWalletStatus';

jest.mock('@/lib/freighter', () => ({
  isFreighterAvailable: jest.fn(),
  isFreighterConnected: jest.fn(),
}));

import { isFreighterAvailable, isFreighterConnected } from '@/lib/freighter';

const mockAvailable = isFreighterAvailable as jest.MockedFunction<typeof isFreighterAvailable>;
const mockConnected = isFreighterConnected as jest.MockedFunction<typeof isFreighterConnected>;

describe('useWalletStatus', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports disconnected when Freighter is not installed', async () => {
    mockAvailable.mockReturnValue(false);

    const { result } = renderHook(() => useWalletStatus());

    await waitFor(() => expect(result.current.status).toBe('disconnected'));
    expect(mockConnected).not.toHaveBeenCalled();
  });

  it('reports connected when Freighter reports a connection', async () => {
    mockAvailable.mockReturnValue(true);
    mockConnected.mockResolvedValue(true);

    const { result } = renderHook(() => useWalletStatus());

    await waitFor(() => expect(result.current.status).toBe('connected'));
  });

  it('falls back to disconnected when the connection check fails', async () => {
    mockAvailable.mockReturnValue(true);
    mockConnected.mockRejectedValue(new Error('extension locked'));

    const { result } = renderHook(() => useWalletStatus());

    await waitFor(() => expect(result.current.status).toBe('disconnected'));
  });

  it('re-checks the wallet on refresh', async () => {
    mockAvailable.mockReturnValue(true);
    mockConnected.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const { result } = renderHook(() => useWalletStatus());
    await waitFor(() => expect(result.current.status).toBe('disconnected'));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.status).toBe('connected');
    expect(mockConnected).toHaveBeenCalledTimes(2);
  });
});
