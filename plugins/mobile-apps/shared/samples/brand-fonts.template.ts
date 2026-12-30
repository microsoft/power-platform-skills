// __FONT_PRESET_HEADER__
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
import * as ExpoFont from 'expo-font';
import { defaultConfig } from '@tamagui/config/v5';
import { defaultConfig as v6DefaultConfig } from '@tamagui/config/v6';
// __FONT_IMPORTS__

type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
type FontRoleSpec = {
  family: string;
  weights: Partial<Record<FontWeight, ExpoFont.FontSource>>;
};

const ALL_WEIGHTS: readonly FontWeight[] = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const WEB_NOOP_FONTS: Record<string, ExpoFont.FontSource> = {};

const FONT_ROLES: Partial<Record<'heading' | 'body' | 'mono', FontRoleSpec>> = {
  // __FONT_ROLES__
};

function nearestWeight(weights: readonly FontWeight[], target: FontWeight): FontWeight {
  let best = weights[0];
  let bestDiff = Math.abs(best - target);
  for (const w of weights) {
    const diff = Math.abs(w - target);
    if (diff < bestDiff || (diff === bestDiff && w > best)) {
      best = w;
      bestDiff = diff;
    }
  }
  return best;
}

function resolveWebUri(source: unknown): string | null {
  if (typeof source === 'string') return source || null;
  if (typeof source === 'number') {
    const asset = Asset.fromModule(source);
    return asset?.uri || asset?.localUri || null;
  }
  if (source && typeof source === 'object') {
    const obj = source as { uri?: unknown; localUri?: unknown; default?: unknown };
    if (typeof obj.uri === 'number') return resolveWebUri(obj.uri);
    if (typeof obj.uri === 'string' && obj.uri) return obj.uri;
    if (typeof obj.localUri === 'string' && obj.localUri) return obj.localUri;
    if (obj.default !== undefined && obj.default !== source) return resolveWebUri(obj.default);
  }
  return null;
}

// Keep the same v5+v6 font token merge as @microsoft/power-apps-native-host so Tamagui v3
// components referencing named sizes ("xs", "sm", "base", "lg") resolve to numbers on native.
const baseBodyFont = {
  ...defaultConfig.fonts.body,
  size: {
    ...v6DefaultConfig.fonts.body.size,
    ...defaultConfig.fonts.body.size,
  },
  lineHeight: {
    ...v6DefaultConfig.fonts.body.lineHeight,
    ...defaultConfig.fonts.body.lineHeight,
  },
};

const baseHeadingFont = {
  ...defaultConfig.fonts.heading,
  size: {
    ...v6DefaultConfig.fonts.heading.size,
    ...defaultConfig.fonts.heading.size,
  },
  lineHeight: {
    ...v6DefaultConfig.fonts.heading.lineHeight,
    ...defaultConfig.fonts.heading.lineHeight,
  },
};

const nativeFontSources: Record<string, ExpoFont.FontSource> = {};
const webFontSpecs: Array<{ family: string; weight: FontWeight; source: ExpoFont.FontSource }> = [];

function buildRoleFont<T extends typeof baseBodyFont | typeof baseHeadingFont>(base: T, spec: FontRoleSpec): T {
  const weights = (Object.keys(spec.weights).map(Number) as FontWeight[]).sort((a, b) => a - b);
  if (weights.length === 0) return base;
  const aliasByWeight = new Map<FontWeight, string>();
  for (const weight of weights) {
    const source = spec.weights[weight];
    if (source === undefined) continue;
    const alias = `${spec.family}_${weight}`;
    nativeFontSources[alias] = source;
    aliasByWeight.set(weight, alias);
    webFontSpecs.push({ family: spec.family, weight, source });
  }
  // Map every numeric weight 100..900 to the nearest loaded alias so iOS/Android never silently
  // fall back to system fonts when a component requests an intermediate weight like 500 or 800.
  const face: Record<number, { normal: string }> = {};
  for (const w of ALL_WEIGHTS) {
    const match = aliasByWeight.get(nearestWeight(weights, w));
    if (match) face[w] = { normal: match };
  }
  return { ...base, family: spec.family, face };
}

export const appFonts = {
  ...defaultConfig.fonts,
  body: FONT_ROLES.body ? buildRoleFont(baseBodyFont, FONT_ROLES.body) : baseBodyFont,
  heading: FONT_ROLES.heading ? buildRoleFont(baseHeadingFont, FONT_ROLES.heading) : baseHeadingFont,
  mono: FONT_ROLES.mono ? buildRoleFont(baseBodyFont, FONT_ROLES.mono) : baseBodyFont,
};

/**
 * Loads custom font weights via `expo-font` on iOS/Android (with a 1500ms safety fallback so a
 * bad asset can never stall launch) and registers weight-aware `@font-face` rules on web without
 * blocking SSR or hydration.
 */
export function useAppFonts(): boolean {
  const [loaded, error] = ExpoFont.useFonts(Platform.OS === 'web' ? WEB_NOOP_FONTS : nativeFontSources);
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof document !== 'undefined' && webFontSpecs.length > 0) {
        const rules: string[] = [];
        for (const entry of webFontSpecs) {
          const uri = resolveWebUri(entry.source);
          if (uri) {
            rules.push(
              `@font-face{font-family:${JSON.stringify(entry.family)};font-weight:${entry.weight};font-style:normal;font-display:swap;src:url(${JSON.stringify(uri)});}`,
            );
          }
        }
        if (rules.length > 0) {
          const id = 'powerapps-app-fonts';
          let styleEl = document.getElementById(id) as HTMLStyleElement | null;
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = id;
            document.head?.appendChild(styleEl);
          }
          const css = rules.join('\n');
          if (styleEl.textContent !== css) styleEl.textContent = css;
        }
      }
      return undefined;
    }
    if (loaded || error) return undefined;
    const timer = setTimeout(() => setTimedOut(true), 1500);
    return () => clearTimeout(timer);
  }, [loaded, error]);

  return Platform.OS === 'web' || loaded || Boolean(error) || timedOut;
}
