'use strict';

// Tests for firebase-client-files.js, the CLI that checks an app's own Firebase client files for
// push notifications: `validate` runs before /add-native push-notifications copies a file into
// firebase/, and `report-packaged` runs after /deploy builds the native packages. Each test runs
// the real script in a child process against a temporary app, so its exit codes and output are
// the contract under test. Run with: node --test plugins/mobile-apps/scripts/tests/

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'firebase-client-files.js');
const BUNDLE_ID = 'com.contoso.fieldservice';

// The script loads @expo/plist and expo/config from the app's own node_modules (createRequire on
// the app's package.json), never from the plugin. These stand-ins give each temporary app just
// enough of both: plist parsing that, like @expo/plist, throws on text that is not a property
// list, and a getConfig that returns app.json's `expo` object, as Expo does for a static config.
const APP_MODULES = {
  'package.json': JSON.stringify({ name: 'fixture-app', private: true }),
  'node_modules/@expo/plist/package.json': JSON.stringify({ name: '@expo/plist', version: '0.0.0-test', main: 'index.js' }),
  'node_modules/@expo/plist/index.js': `'use strict';
exports.__esModule = true;
exports.default = {
  parse(xml) {
    const root = /<plist\\b[^>]*>\\s*<dict>([\\s\\S]*?)<\\/dict>/.exec(xml);
    if (!root) throw new Error('Not a property list');
    const values = {};
    for (const [, key, value] of root[1].matchAll(/<key>([^<]*)<\\/key>\\s*<string>([^<]*)<\\/string>/g)) values[key] = value;
    return values;
  },
};
`,
  'node_modules/expo/package.json': JSON.stringify({ name: 'expo', version: '0.0.0-test' }),
  'node_modules/expo/config.js': `'use strict';
const fs = require('node:fs');
const path = require('node:path');
exports.getConfig = (projectRoot) => ({ exp: JSON.parse(fs.readFileSync(path.join(projectRoot, 'app.json'), 'utf8')).expo });
`,
};

/** A temporary app holding APP_MODULES plus `files`; a `null` entry leaves that file out. */
function app(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'firebase-client-files-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries({ ...APP_MODULES, ...files })) {
    if (content === null) continue;
    const target = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

function run(args, cwd = os.tmpdir()) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

// A google-services.json shaped like the Firebase console's download: one project, one client per
// Android app registered in it.
function googleServices(clients, projectInfo = { project_number: '123456789012', project_id: 'contoso-fs' }) {
  return JSON.stringify({
    project_info: { ...projectInfo, storage_bucket: 'contoso-fs.appspot.com' },
    client: clients.map(({ packageName, appId = `1:123456789012:android:${packageName}`, apiKey = 'AIzaFakeKeyForTests' }) => ({
      client_info: { mobilesdk_app_id: appId, android_client_info: { package_name: packageName } },
      oauth_client: [],
      api_key: [{ current_key: apiKey }],
    })),
    configuration_version: '1',
  });
}

// A GoogleService-Info.plist; a value passed as null leaves its key out.
function serviceInfo({
  bundleId = BUNDLE_ID, appId = '1:123456789012:ios:fake', apiKey = 'AIzaFakeKeyForTests',
  senderId = '123456789012', projectId = 'contoso-fs',
} = {}) {
  const values = { API_KEY: apiKey, GCM_SENDER_ID: senderId, BUNDLE_ID: bundleId, PROJECT_ID: projectId, GOOGLE_APP_ID: appId };
  const entries = Object.entries(values)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => `\t<key>${key}</key>\n\t<string>${value}</string>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${entries.join('\n')}\n\t<key>IS_GCM_ENABLED</key>\n\t<true/>\n</dict>\n</plist>\n`;
}

// The template's placeholder files: every value ends in `_tag`, for package/bundle com.test.wrap.
const PLACEHOLDER_ANDROID = googleServices(
  [{ packageName: 'com.test.wrap', appId: 'google_app_id_tag', apiKey: 'google_api_key_tag' }],
  { project_number: 'gcm_defaultSenderId_tag', project_id: 'project_id_tag' },
);
const PLACEHOLDER_IOS = serviceInfo({
  bundleId: 'com.test.wrap', appId: 'google_app_id_tag', apiKey: 'google_api_key_tag',
  senderId: 'gcm_defaultSenderId_tag', projectId: 'project_id_tag',
});

function assetManifest(pushNotificationsConfig) {
  return JSON.stringify({ assets: [], ...(pushNotificationsConfig ? { pushNotificationsConfig } : {}) });
}

test('validate accepts complete files for the wrap bundle ID on both platforms', (t) => {
  const root = app(t, {
    'google-services.json': googleServices([{ packageName: BUNDLE_ID }]),
    'GoogleService-Info.plist': serviceInfo(),
  });
  const result = run(['validate', BUNDLE_ID, path.join(root, 'google-services.json'),
    path.join(root, 'GoogleService-Info.plist'), '--project-root', root]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
    'OK: google-services.json (Android) for com.contoso.fieldservice, Firebase project contoso-fs',
    'OK: GoogleService-Info.plist (iOS) for com.contoso.fieldservice, Firebase project contoso-fs',
  ]);
});

test('validate checks the Android client whose package_name is the bundle ID, not the first one', (t) => {
  const root = app(t, {
    'google-services.json': googleServices([
      // A development app registered first, still holding a placeholder key: checking it fails.
      { packageName: `${BUNDLE_ID}.dev`, apiKey: 'google_api_key_tag' },
      { packageName: BUNDLE_ID },
    ]),
  });
  const file = path.join(root, 'google-services.json');

  const selected = run(['validate', BUNDLE_ID, file, '--project-root', root]);
  assert.equal(selected.code, 0, selected.stderr);
  assert.match(selected.stdout, /^OK: google-services\.json \(Android\) for com\.contoso\.fieldservice,/m);

  const unregistered = run(['validate', 'com.contoso.other', file, '--project-root', root]);
  assert.equal(unregistered.code, 1);
  assert.equal(unregistered.stdout, '');
  assert.match(unregistered.stderr, /^INVALID: google-services\.json has no Android app for package com\.contoso\.other$/m);
});

test('validate rejects an iOS file for another bundle ID', (t) => {
  const root = app(t, { 'GoogleService-Info.plist': serviceInfo({ bundleId: 'com.contoso.other' }) });
  const result = run(['validate', BUNDLE_ID, path.join(root, 'GoogleService-Info.plist'), '--project-root', root]);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr,
    /^INVALID: GoogleService-Info\.plist is for bundle ID com\.contoso\.other, not com\.contoso\.fieldservice$/m);
});

test('validate rejects the template placeholders and incomplete files on both platforms', (t) => {
  const root = app(t, {
    'placeholder/google-services.json': PLACEHOLDER_ANDROID,
    'placeholder/GoogleService-Info.plist': PLACEHOLDER_IOS,
    'incomplete/google-services.json': googleServices([{ packageName: 'com.test.wrap' }],
      { project_number: '  ', project_id: 'contoso-fs' }),
    'incomplete/GoogleService-Info.plist': serviceInfo({ bundleId: 'com.test.wrap', apiKey: null }),
  });
  for (const folder of ['placeholder', 'incomplete']) {
    const result = run(['validate', 'com.test.wrap', path.join(root, folder, 'google-services.json'),
      path.join(root, folder, 'GoogleService-Info.plist'), '--project-root', root]);
    assert.equal(result.code, 1, folder);
    assert.equal(result.stdout, '', folder);
    assert.match(result.stderr, /^INVALID: google-services\.json is incomplete or holds placeholder values; GoogleService-Info\.plist is incomplete or holds placeholder values$/m, folder);
  }
});

test('validate reports malformed files as unreadable and refuses other file types', (t) => {
  const root = app(t, {
    'google-services.json': '{ "project_info": ',
    // A google-services.json saved under the plist's name is not a property list.
    'GoogleService-Info.plist': googleServices([{ packageName: BUNDLE_ID }]),
    'firebase-config.txt': googleServices([{ packageName: BUNDLE_ID }]),
  });
  const files = ['google-services.json', 'GoogleService-Info.plist', 'firebase-config.txt'].map((name) => path.join(root, name));
  const result = run(['validate', BUNDLE_ID, ...files, '--project-root', root]);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^INVALID: google-services\.json could not be read: /m);
  assert.match(result.stderr, /; GoogleService-Info\.plist could not be read: /);
  assert.match(result.stderr, /; firebase-config\.txt is neither a google-services\.json nor a GoogleService-Info\.plist$/m);
});

test('usage errors exit 2', () => {
  for (const args of [[], ['validate', BUNDLE_ID], ['report-packaged', 'extra'], ['report-packaged', '--project-root'], ['check']]) {
    const result = run(args);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.match(result.stderr, /^Usage: node firebase-client-files\.js validate/m, JSON.stringify(args));
  }
});

test('report-packaged skips the template placeholders without reading any manifest', (t) => {
  const root = app(t, {
    'app.json': JSON.stringify({ expo: {} }),
    'firebase/google-services.json': PLACEHOLDER_ANDROID,
    'firebase/GoogleService-Info.plist': PLACEHOLDER_IOS,
  });
  const result = run(['report-packaged', '--project-root', root]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('report-packaged confirms a packaged file and warns about one that was not packaged', (t) => {
  const root = app(t, {
    // Android names its file in the Expo config; iOS falls back to firebase/.
    'app.json': JSON.stringify({ expo: { android: { googleServicesFile: './config/google-services.json' } } }),
    'config/google-services.json': googleServices([{ packageName: BUNDLE_ID }]),
    'firebase/GoogleService-Info.plist': serviceInfo(),
    'dist/powerapps-customer-assets-android/manifest.json':
      assetManifest({ path: 'firebase/google-services.json', sha256: '0'.repeat(64) }),
    'dist/powerapps-customer-assets-ios/manifest.json': assetManifest(),
  });
  const result = run(['report-packaged', '--project-root', root]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(),
    '✓ android Firebase client file packaged for push notifications (firebase/google-services.json)');
  assert.match(result.stderr, /^⚠ firebase\/GoogleService-Info\.plist was not packaged for ios: /m);
  assert.doesNotMatch(result.stderr, /android/);
});

test('report-packaged only warns, with exit 0, when it cannot read what it checks', (t) => {
  const cases = {
    'a missing manifest': {},
    'a malformed manifest': { 'dist/powerapps-customer-assets-android/manifest.json': '{ not json' },
    'an app without expo/config': { 'node_modules/expo/package.json': null, 'node_modules/expo/config.js': null },
  };
  for (const [name, files] of Object.entries(cases)) {
    const root = app(t, {
      'app.json': JSON.stringify({ expo: {} }),
      'firebase/google-services.json': googleServices([{ packageName: BUNDLE_ID }]),
      ...files,
    });
    const result = run(['report-packaged', '--project-root', root]);
    assert.equal(result.code, 0, name);
    assert.equal(result.stdout, '', name);
    assert.match(result.stderr, /^⚠ Could not check the packaged Firebase client files: /m, name);
  }
});
