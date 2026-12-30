/**
 * Native device action helpers — tap-to-call, tap-to-email, tap-to-navigate in Maps,
 * native OS Share sheet, and clipboard copy with subtle haptic feedback.
 *
 * Every helper is fail-closed (returns `boolean`, never throws) and works cleanly
 * across iOS, Android, and Expo Web previews with zero extra native configuration.
 */

import { Linking, Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';

export type MapTarget =
  | string
  | {
      latitude: number;
      longitude: number;
      label?: string;
    };

function selectionHaptic() {
  if (Platform.OS === 'web') return;
  try {
    void Haptics.selectionAsync().catch(() => {});
  } catch {
    // Ignore when the simulator/device has no haptic engine.
  }
}

async function safeOpenUrl(url: string): Promise<boolean> {
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

/** Opens the native phone dialer for a phone number (`tel:`). Returns `false` if empty or unsupported. */
export async function openPhone(phone: string): Promise<boolean> {
  // Strip formatting spaces/dashes/parens while preserving an optional leading `+` and dialer tokens.
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^\d*#,;]/g, '');
  const cleaned = hasPlus ? `+${digits}` : digits;
  if (!/\d/.test(cleaned)) return false;
  selectionHaptic();
  return safeOpenUrl(`tel:${cleaned}`);
}

/** Opens the native email composer (`mailto:`) with optional pre-filled subject and body. */
export async function openEmail(
  email: string,
  options?: { subject?: string; body?: string },
): Promise<boolean> {
  const trimmed = email.trim();
  const parts = trimmed.split('@');
  // Keep `@` literal per RFC 6068 (`mailto:user@example.com`); encoding `@` as `%40` breaks native mail clients.
  if (parts.length !== 2 || !parts[0] || !parts[1] || /\s/.test(trimmed)) return false;
  const queryParts: string[] = [];
  // RFC 6068 uses percent-encoding (`%20`), not `application/x-www-form-urlencoded` `+` for spaces.
  if (options?.subject) queryParts.push(`subject=${encodeURIComponent(options.subject)}`);
  if (options?.body) queryParts.push(`body=${encodeURIComponent(options.body)}`);
  const query = queryParts.join('&');
  selectionHaptic();
  return safeOpenUrl(`mailto:${encodeURIComponent(parts[0])}@${encodeURIComponent(parts[1])}${query ? `?${query}` : ''}`);
}

/**
 * Opens an address or GPS coordinate in Apple Maps (iOS), Google Maps / native geo handler (Android),
 * or Google Maps web (Expo Web). Uses HTTPS Apple Maps universal links on iOS so apps do not need
 * custom `LSApplicationQueriesSchemes` declarations.
 */
export async function openMaps(target: MapTarget): Promise<boolean> {
  if (typeof target === 'string') {
    const query = target.trim();
    if (!query) return false;
    const encoded = encodeURIComponent(query);
    selectionHaptic();
    if (Platform.OS === 'ios') {
      return safeOpenUrl(`https://maps.apple.com/?q=${encoded}`);
    }
    if (Platform.OS === 'android') {
      const openedGeo = await safeOpenUrl(`geo:0,0?q=${encoded}`);
      if (openedGeo) return true;
    }
    return safeOpenUrl(`https://www.google.com/maps/search/?api=1&query=${encoded}`);
  }

  const { latitude, longitude, label } = target;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  const coords = `${latitude},${longitude}`;
  const encodedLabel = label ? encodeURIComponent(label.trim()) : '';
  selectionHaptic();

  if (Platform.OS === 'ios') {
    const q = encodedLabel ? `&q=${encodedLabel}` : '';
    return safeOpenUrl(`https://maps.apple.com/?ll=${coords}${q}`);
  }
  if (Platform.OS === 'android') {
    const q = encodedLabel ? `(${encodedLabel})` : '';
    const openedGeo = await safeOpenUrl(`geo:${coords}?q=${coords}${q}`);
    if (openedGeo) return true;
  }
  return safeOpenUrl(`https://www.google.com/maps/search/?api=1&query=${coords}`);
}

/** Copies text to the system clipboard with subtle haptic feedback. */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    // expo-clipboard resolves to `false` on web when clipboard access fails rather than rejecting.
    const copied = await Clipboard.setStringAsync(text);
    if (!copied) return false;
    selectionHaptic();
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens the native OS Share sheet (`Share.share` on iOS/Android, Web Share API on browsers),
 * falling back to clipboard copy on browsers that do not expose `navigator.share`.
 */
export async function shareContent({
  title,
  message,
  url,
}: {
  title?: string;
  message: string;
  url?: string;
}): Promise<boolean> {
  const payload = [message, url].filter(Boolean).join('\n');
  if (!payload.trim()) return false;

  if (Platform.OS === 'web') {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({ title, text: message, url });
        return true;
      } catch {
        return false;
      }
    }
    return copyToClipboard(payload);
  }

  try {
    // React Native's `ShareContent.url` is iOS-only; Android ignores `url`, so fold it into `message`.
    const content = Platform.OS === 'android'
      ? { title, message: payload }
      : { title, message, url };
    const result = await Share.share(content);
    return result.action !== Share.dismissedAction;
  } catch {
    return false;
  }
}
