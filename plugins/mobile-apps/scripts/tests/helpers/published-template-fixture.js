'use strict';

/**
 * Minimal synthetic published-template fixture for unit tests.
 * Replaces the deleted bundled `plugins/mobile-apps/template/` snapshot so tests exercise
 * scripts against a realistic `@microsoft/power-apps-native-template` project layout in a temp dir.
 */

const fs = require('node:fs');
const path = require('node:path');

const OUTER_STACK_LAYOUT = `import { Redirect, Stack } from 'expo-router';
import { useAuth } from '@microsoft/power-apps-native-host';

export default function AppLayout() {
  const { isLoading, isSignedIn } = useAuth();

  if (!isLoading && !isSignedIn) {
    return <Redirect href="/login" />;
  }

  return (
    <Stack screenOptions={{ headerShown: false }} />
  );
}
`;

const ROOT_LAYOUT = `import { Slot } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PowerAppsProvider } from '@microsoft/power-apps-native-host';

import appConfig from '../app.json';
import authConfig from '../auth.config.json';
import tamaguiConfig from '../tamagui.config';
// @ts-ignore - power.config.json is auto-generated at build time
import powerConfig from '../power.config.json';
// @ts-ignore - connectorSchemas is auto-generated at build time
import { schemaMap } from '../src/generated/connectorSchemas';

declare const require: (id: string) => unknown;
function isMissingOfflineProfile(error: unknown): boolean {
  return error instanceof Error && (
    error.message === "Cannot find module '../offline-profile.json'" ||
    error.message === 'Cannot find module'
  );
}

let offlineProfile: Record<string, unknown> | undefined;
try {
  offlineProfile = require('../offline-profile.json') as Record<string, unknown>;
} catch (error: unknown) {
  if (!isMissingOfflineProfile(error)) throw error;
  offlineProfile = undefined;
}

export default function RootLayout() {
  const colorScheme = useColorScheme();

  return (
    <SafeAreaProvider>
      <PowerAppsProvider
        appConfig={appConfig}
        msalConfig={authConfig.msal}
        powerConfig={powerConfig}
        schemaMap={schemaMap}
        tamaguiConfig={tamaguiConfig}
        offlineProfile={offlineProfile}
        defaultTheme={colorScheme === 'dark' ? 'dark' : 'light'}
      >
        <StatusBar style="auto" />
        <Slot />
      </PowerAppsProvider>
    </SafeAreaProvider>
  );
}
`;

const LOGIN_SCREEN = `import { Redirect } from 'expo-router';
import { useAuth } from '@microsoft/power-apps-native-host';
export default function LoginScreen() {
  const { isSignedIn } = useAuth();
  if (isSignedIn) return <Redirect href="/(app)/home" />;
  return null;
}
`;

const INDEX_SCREEN = `import { Redirect } from 'expo-router';
export default function Index() { return <Redirect href="/(app)/home" />; }
`;

const OAUTH_SCREEN = `export default function OAuthCallback() { return null; }
`;

const HOME_SCREEN = `import { Text, View } from '@tamagui/tailwind';
export default function HomeScreen() {
  return <View className="flex-1 bg-surface0"><Text className="text-text0">Starter</Text></View>;
}
`;

const APP_CONFIG_JS = `const { createPowerAppsExpoConfig } = require('@microsoft/power-apps-native-host/config/expoConfig');

const APP_NAME = process.env.APP_DISPLAY_NAME || 'Power Apps Standalone';
const APP_SLUG = process.env.APP_SLUG || 'powerapps-standalone';

function customizeExpoConfig(config) {
  return config;
}

module.exports = ({ config }) =>
  createPowerAppsExpoConfig(config, { name: APP_NAME, slug: APP_SLUG }, customizeExpoConfig);
`;

const TAMAGUI_CONFIG = `import { createPowerAppsTamaguiConfig } from '@microsoft/power-apps-native-host/config/tamaguiConfig';
import type {} from 'tamagui';

// CUSTOMIZATION START - DO NOT REMOVE OR RENAME THE COMMENT
const customConfig = {};
// CUSTOMIZATION END - DO NOT REMOVE OR RENAME THE COMMENT

export const tamaguiConfig = createPowerAppsTamaguiConfig(customConfig);
export default tamaguiConfig;
`;

function writePublishedTemplateFixture(targetRoot, {
  dependencies = {
    '@microsoft/power-apps-native-host': '1.1.1',
    expo: '55.0.29',
    tamagui: '3.3.3',
    '@tamagui/core': '3.3.3',
    '@tamagui/config': '3.3.3',
    '@tamagui/tailwind': '3.3.3',
  },
  includeGuidance = true,
} = {}) {
  const files = {
    'package.json': `${JSON.stringify({
      name: 'powerapps-standalone-app',
      version: '1.0.0',
      main: 'expo-router/entry',
      scripts: {
        dev: 'power-apps-dev',
        predev: 'generate-connector-schemas',
        'generate-schemas': 'generate-connector-schemas',
        'type-check': 'tsc --noEmit',
      },
      dependencies,
    }, null, 2)}\n`,
    'app.json': `${JSON.stringify({
      expo: {
        name: 'Power Apps Standalone',
        slug: 'powerapps-standalone',
        extra: {
          powerappsNative: {
            schemaVersion: 1,
            templateVersion: 4,
            nativeRuntimeVersions: { android: 3, ios: 3 },
          },
        },
      },
    }, null, 2)}\n`,
    'app.config.js': APP_CONFIG_JS,
    'auth.config.json': `${JSON.stringify({ msal: { clientId: '', tenantId: '' } }, null, 2)}\n`,
    'tsconfig.json': `${JSON.stringify({ extends: '@microsoft/power-apps-native-host/config/tsconfig' }, null, 2)}\n`,
    'babel.config.js': "const { createPowerAppsBabelConfig } = require('@microsoft/power-apps-native-host/config/babelConfig');\nmodule.exports = (api) => createPowerAppsBabelConfig(api);\n",
    'metro.config.js': "const { createPowerAppsMetroConfig } = require('@microsoft/power-apps-native-host/config/metroConfig');\nmodule.exports = createPowerAppsMetroConfig(__dirname);\n",
    'tamagui.config.ts': TAMAGUI_CONFIG,
    'app/_layout.tsx': ROOT_LAYOUT,
    'app/index.tsx': INDEX_SCREEN,
    'app/login.tsx': LOGIN_SCREEN,
    'app/oauth-callback.tsx': OAUTH_SCREEN,
    'app/(app)/_layout.tsx': OUTER_STACK_LAYOUT,
    'app/(app)/home.tsx': HOME_SCREEN,
  };

  if (includeGuidance) {
    files['AGENTS.md'] = '# Power Apps mobile app guidance\n';
    files['CLAUDE.md'] = '@AGENTS.md\n';
    files['.github/copilot-instructions.md'] = 'Read [AGENTS.md](../AGENTS.md).\n';
  }

  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(targetRoot, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  }

  fs.mkdirSync(path.join(targetRoot, 'node_modules', 'expo'), { recursive: true });
  for (const [name, version] of Object.entries(dependencies)) {
    const dir = path.join(targetRoot, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }));
  }

  return targetRoot;
}

module.exports = {
  OUTER_STACK_LAYOUT,
  ROOT_LAYOUT,
  writePublishedTemplateFixture,
};
