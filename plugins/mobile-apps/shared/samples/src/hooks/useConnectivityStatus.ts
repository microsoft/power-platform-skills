/**
 * Real-time network connectivity status for `<OfflineBanner>` and offline-aware screens.
 * Uses `@react-native-community/netinfo` on iOS/Android and browser online/offline events on web.
 *
 * Usage:
 *   import { useConnectivityStatus } from '@/hooks';
 *   const { isOffline, isConnected, isInternetReachable } = useConnectivityStatus();
 */

import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { useNetInfo } from '@react-native-community/netinfo';

export interface ConnectivityStatus {
  /** True only when connectivity is confirmed lost (never flashes offline during initial probe). */
  isOffline: boolean;
  isConnected: boolean;
  isInternetReachable: boolean | null;
}

export function useConnectivityStatus(): ConnectivityStatus {
  const netInfo = useNetInfo();
  const [webOnline, setWebOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true,
  );

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    const onOnline = () => setWebOnline(true);
    const onOffline = () => setWebOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (Platform.OS === 'web') {
    return {
      isOffline: !webOnline,
      isConnected: webOnline,
      isInternetReachable: webOnline,
    };
  }

  // NetInfo initially reports `null` while probing; treat null as online to avoid a false offline flash on launch.
  const isConnected = netInfo.isConnected !== false;
  const isInternetReachable = netInfo.isInternetReachable ?? null;
  const isOffline = !isConnected || isInternetReachable === false;

  return {
    isOffline,
    isConnected,
    isInternetReachable,
  };
}
