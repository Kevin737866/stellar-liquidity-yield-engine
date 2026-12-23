'use client';

import { useCallback, useEffect, useState } from 'react';
import { isFreighterAvailable, isFreighterConnected } from '@/lib/freighter';
import type { WalletConnectionStatus } from './types';

export interface UseWalletStatusReturn {
  status: WalletConnectionStatus;
  refresh: () => Promise<void>;
}

/**
 * Read the Freighter connection state for the receipt UI. Receipt data itself
 * stays public; this status only controls the explicit wallet notice.
 */
export function useWalletStatus(): UseWalletStatusReturn {
  const [status, setStatus] = useState<WalletConnectionStatus>('checking');

  const refresh = useCallback(async () => {
    setStatus('checking');
    if (!isFreighterAvailable()) {
      setStatus('disconnected');
      return;
    }
    try {
      const connected = await isFreighterConnected();
      setStatus(connected ? 'connected' : 'disconnected');
    } catch {
      setStatus('disconnected');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { status, refresh };
}
