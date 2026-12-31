'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const camera = fs.readFileSync(
  path.resolve(__dirname, '../../skills/add-native/add-camera/SKILL.md'),
  'utf8',
).replace(/\r\n?/g, '\n');

const example = /```typescript\n(\/\/ src\/native\/camera\.ts[\s\S]*?)\n```/.exec(camera)?.[1];
assert.ok(example, 'Expected the actual camera.ts example');

function cameraFunctions(ImagePicker, warnings) {
  // Only signatures/type declarations are omitted. Execute the actual JS bodies
  // so assertions catch rejected permissions in the prescribed example, not just prose.
  const functions = [
    ['requestPermission', 'request', 'PermissionResult'],
    ['permissionGranted', 'request', 'boolean'],
    ['requestCameraPermission', '', 'boolean'],
    ['requestMediaLibraryPermission', '', 'boolean'],
    ['takePhoto', 'options', 'PhotoResult'],
    ['pickImage', 'options', 'PhotoResult'],
  ].map(([name, parameters, result]) => {
    const pattern = new RegExp(
      `(?:export )?async function ${name}\\([\\s\\S]*?\\): Promise<${result}> \\{\\n([\\s\\S]*?)\\n\\}`,
    );
    const match = pattern.exec(example);
    assert.ok(match, `Missing function body: ${name}`);
    return `async function ${name}(${parameters}) {\n${match[1]}\n}`;
  });
  return vm.runInNewContext(`${functions.join('\n')}\n({
    requestCameraPermission, requestMediaLibraryPermission, takePhoto, pickImage
  })`, {
    ImagePicker,
    Error,
    console: { warn: (message) => warnings.push(message) },
  });
}

for (const [operation, publicPermission, permissionApi, launchApi] of [
  ['takePhoto', 'requestCameraPermission', 'requestCameraPermissionsAsync', 'launchCameraAsync'],
  ['pickImage', 'requestMediaLibraryPermission', 'requestMediaLibraryPermissionsAsync', 'launchImageLibraryAsync'],
]) {
  function harness(request, launch) {
    let launches = 0;
    const warnings = [];
    const api = {
      [permissionApi]: request,
      [launchApi]: launch && (async (...args) => {
        launches += 1;
        return launch(...args);
      }),
    };
    return { functions: cameraFunctions(api, warnings), warnings, launches: () => launches };
  }

  test(`${operation} requests permission only where the operation requires it`, async () => {
    const h = harness(
      async () => { throw new Error('native permission unavailable'); },
      async () => ({ canceled: true }),
    );
    const result = await h.functions[operation]();
    assert.equal(result.ok, false);
    assert.equal(result.reason, operation === 'takePhoto' ? 'error' : 'cancelled');
    if (operation === 'takePhoto') assert.equal(result.message, 'native permission unavailable');
    assert.equal(h.launches(), operation === 'takePhoto' ? 0 : 1);
    assert.equal(await h.functions[publicPermission](), false);
    assert.deepEqual(h.warnings, ['Device permission request failed (error).']);
  });

  test(`${operation} distinguishes denied permission from failed or missing APIs`, async () => {
    const denied = harness(async () => ({ status: 'denied' }), async () => ({ canceled: true }));
    assert.equal((await denied.functions[operation]()).reason, operation === 'takePhoto' ? 'permission-denied' : 'cancelled');
    assert.equal(await denied.functions[publicPermission](), false);
    assert.equal(denied.launches(), operation === 'takePhoto' ? 0 : 1);
    assert.deepEqual(denied.warnings, []);

    const missing = harness(undefined, async () => ({ canceled: true }));
    assert.equal((await missing.functions[operation]()).reason, operation === 'takePhoto' ? 'unsupported' : 'cancelled');
    assert.equal(await missing.functions[publicPermission](), false);
    assert.equal(missing.launches(), operation === 'takePhoto' ? 0 : 1);
    assert.deepEqual(missing.warnings, ['Device permission request failed (unsupported).']);
  });

  test(`${operation} preserves successful output and cancellation behavior`, async () => {
    const granted = async () => ({ status: 'granted' });
    const h = harness(granted, async (options) => {
      assert.equal(options.quality, 0.6);
      return { canceled: false, assets: [{ uri: 'file:///photo.jpg', width: 100, height: 80 }] };
    });
    const result = await h.functions[operation]({ quality: 0.6 });
    assert.equal(result.ok, true);
    assert.equal(result.uri, 'file:///photo.jpg');
    assert.equal(result.width, 100);
    assert.equal(await h.functions[publicPermission](), true);
    assert.deepEqual(h.warnings, []);

    const cancelled = harness(granted, async () => ({ canceled: true }));
    assert.equal((await cancelled.functions[operation]()).reason, 'cancelled');
  });

  test(`${operation} maps missing or rejecting launch APIs to failure results`, async () => {
    const granted = async () => ({ status: 'granted' });
    const missing = harness(granted, undefined);
    assert.equal((await missing.functions[operation]()).reason, 'unsupported');
    const rejected = harness(granted, async () => { throw new Error('launch failed'); });
    assert.equal((await rejected.functions[operation]()).reason, 'error');
  });
}

test('takePhoto falls back to photo library when camera hardware is unavailable on simulator or iPad', async () => {
  const calls = [];
  const warnings = [];
  const fns = cameraFunctions({
    requestCameraPermissionsAsync: async () => ({ status: 'granted' }),
    launchCameraAsync: async () => {
      calls.push('camera');
      throw new Error('Camera not available on simulator');
    },
    launchImageLibraryAsync: async (options) => {
      calls.push('library');
      assert.equal(options.quality, 0.7);
      return { canceled: false, assets: [{ uri: 'file:///from-library.jpg', width: 640, height: 480 }] };
    },
  }, warnings);

  const fallbackResult = await fns.takePhoto({ quality: 0.7 });
  assert.equal(fallbackResult.ok, true);
  assert.equal(fallbackResult.uri, 'file:///from-library.jpg');
  assert.deepEqual(calls, ['camera', 'library']);

  // Callers that explicitly opt out of library fallback still receive the camera error.
  const optedOut = await fns.takePhoto({ fallbackToLibrary: false });
  assert.equal(optedOut.ok, false);
  assert.equal(optedOut.reason, 'error');
});

const packageCheck = /node - '<approved-artifact-keys-json>' <<'NODE'\n([\s\S]*?)\nNODE/.exec(camera)?.[1];
assert.ok(packageCheck, 'Expected artifact-scoped package prerequisite script');

function checkPackages(artifacts, dependencies) {
  return vm.runInNewContext(packageCheck, {
    require: (name) => {
      assert.equal(name, './package.json');
      return { dependencies };
    },
    process: {
      argv: ['node', '-', JSON.stringify(artifacts)],
      exit: (code) => { throw new Error(`exit ${code}`); },
    },
    console: { log: () => {}, error: () => {} },
  });
}

test('scanner-only and upload-only prerequisites do not require capture packages', () => {
  assert.doesNotThrow(() => checkPackages(['scanner'], { 'expo-camera': 'installed' }));
  assert.doesNotThrow(() => checkPackages(['upload'], { 'expo-file-system': 'installed' }));
  assert.doesNotThrow(() => checkPackages(['photo', 'gallery'], { 'expo-image-picker': 'installed' }));
});

test('public camera capabilities map to canonical artifact keys before the check', () => {
  const mappings = [...camera.matchAll(/^\| `(camera|image-picker|barcode-scanner|qr-scanner)` \| `(\[[^\n]+\])` \|$/gm)];
  assert.equal(mappings.length, 4);
  const expected = {
    camera: ['photo'],
    'image-picker': ['gallery'],
    'barcode-scanner': ['scanner'],
    'qr-scanner': ['scanner'],
  };
  for (const [row, capability, json] of mappings) {
    const keys = JSON.parse(json);
    assert.deepEqual(keys, expected[capability]);
    assert.ok(camera.indexOf(row) < camera.indexOf("node - '<approved-artifact-keys-json>'"));
    assert.doesNotThrow(() => checkPackages(keys, {
      [keys[0] === 'scanner' ? 'expo-camera' : 'expo-image-picker']: 'installed',
    }));
  }
  assert.match(camera, /Add `upload` only for an\nexplicitly approved custom Dataverse Image-upload helper/);
  assert.match(camera, /not raw `\$ARGUMENTS`/);
});

test('combined artifact prerequisites require the union and reject invalid scope', () => {
  assert.throws(() => checkPackages(['photo', 'scanner'], { 'expo-camera': 'installed' }), /exit 1/);
  assert.doesNotThrow(() => checkPackages(['photo', 'scanner'], {
    'expo-camera': 'installed',
    'expo-image-picker': 'installed',
  }));
  for (const invalid of [[], ['unknown'], ['__proto__'], [1], 'scanner']) {
    assert.throws(() => checkPackages(invalid, {}), /Expected a nonempty approved artifact list/);
  }
});

test('public and planner capability tables agree with artifact package prerequisites', () => {
  const publicSkill = fs.readFileSync(path.resolve(__dirname, '../../skills/add-native/SKILL.md'), 'utf8');
  const planner = fs.readFileSync(path.resolve(__dirname, '../../agents/native-app-planner.md'), 'utf8');
  for (const [capability, artifact, module] of [
    ['camera', 'photo', 'expo-image-picker'],
    ['image-picker', 'gallery', 'expo-image-picker'],
    ['barcode-scanner', 'scanner', 'expo-camera'],
  ]) {
    const row = publicSkill.split('\n').find(line =>
      line.startsWith(`| \`${capability}\``) && line.includes('| `src/native/'));
    assert.ok(row, `Missing supported capability: ${capability}`);
    assert.equal(row.split('|')[2].trim(), `\`${module}\``);
    assert.ok(planner.includes(`| \`${capability}\` | \`${module}\` | \`/add-native ${capability}\` |`));
    assert.doesNotThrow(() => checkPackages([artifact], { [module]: 'installed' }));
    const otherModule = module === 'expo-camera' ? 'expo-image-picker' : 'expo-camera';
    assert.throws(() => checkPackages([artifact], { [otherModule]: 'installed' }), /exit 1/);
  }
});

test('scanner permission is user-triggered with recovery, and blur unmounts the preview', () => {
  const scanner = /```tsx\n(\/\/ src\/native\/barcodeScanner\.tsx[\s\S]*?)\n```/.exec(camera)?.[1];
  assert.ok(scanner);
  assert.match(scanner, /async function requestScannerPermission\(\)[\s\S]*try[\s\S]*await requestPermission\(\);[\s\S]*catch[\s\S]*setPermissionError/);
  assert.match(scanner, /permissionError.*<Text\b[^>]*accessibilityRole="alert"[^>]*>/);
  assert.match(scanner, /Grant Camera Access.*Open Settings/);
  assert.match(scanner, /onPress=\{\(\) => void requestScannerPermission\(\)\}/);
  assert.match(scanner, /await Linking\.openSettings\(\)/);
  assert.doesNotMatch(scanner, /React\.useEffect\([\s\S]*?await requestPermission\(\)/);
  assert.match(scanner, /const isFocused = useIsFocused\(\)/);
  assert.match(scanner, /import \{ useIsFocused \} from 'expo-router'/);
  assert.doesNotMatch(scanner, /from '@react-navigation\//);
  assert.match(camera, /For older hosts, verify that export/);
  assert.match(scanner, /\{isFocused \? <CameraView[\s\S]*?\/> : null\}/);
});

test('scanner rechecks permission on app resume, reports failures and removes its listener', async () => {
  const scanner = /```tsx\n(\/\/ src\/native\/barcodeScanner\.tsx[\s\S]*?)\n```/.exec(camera)?.[1];
  assert.ok(scanner);
  assert.match(scanner, /\[permission, requestPermission, getPermission\] = useCameraPermissions\(\)/);
  const body = /React\.useEffect\(\(\) => \{\n(    let active = true;[\s\S]*?)\n  \}, \[getPermission\]\);/.exec(scanner)?.[1];
  assert.ok(body);
  let listener;
  let removed = false;
  let permission = 'denied';
  let fail = false;
  const errors = [];
  const cleanup = vm.runInNewContext(`(function() {${body}\n})()`, {
    AppState: { addEventListener: (event, fn) => {
      assert.equal(event, 'change');
      listener = fn;
      return { remove: () => { removed = true; } };
    } },
    getPermission: async () => {
      if (fail) throw new Error('unavailable');
      permission = 'granted';
    },
    setPermissionError: error => errors.push(error),
  });
  listener('background');
  assert.equal(permission, 'denied');
  listener('active');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(permission, 'granted');
  assert.equal(errors.at(-1), null);
  fail = true;
  listener('active');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(errors.at(-1), /Unable to access camera permissions/);
  cleanup();
  assert.equal(removed, true);
  const count = errors.length;
  listener('active');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors.length, count);
});

test('image bytes use the modern File API and propagate read errors', async () => {
  const body = /async function readUriAsBase64\(uri: string\): Promise<string> \{([\s\S]*?)\n\}/.exec(camera)?.[1];
  assert.ok(body);
  const seen = [];
  const read = vm.runInNewContext(`(async function(uri) {${body}\n})`, {
    File: class {
      constructor(uri) { seen.push(uri); }
      async base64() {
        if (seen.at(-1) === 'file:///missing.jpg') throw new Error('Unreadable image');
        return 'aW1hZ2U=';
      }
    },
  });
  assert.equal(await read('/photo.jpg'), 'aW1hZ2U=');
  assert.equal(await read('file:///photo.jpg'), 'aW1hZ2U=');
  assert.deepEqual(seen, ['file:///photo.jpg', 'file:///photo.jpg']);
  await assert.rejects(read('file:///missing.jpg'), /Unreadable image/);
});

test('takePhoto propagates canAskAgain=false for permanent-denial Settings recovery', async () => {
  const warnings = [];
  const fns = cameraFunctions({
    requestCameraPermissionsAsync: async () => ({ status: 'denied', canAskAgain: false }),
    launchCameraAsync: async () => ({ canceled: true }),
  }, warnings);
  const result = await fns.takePhoto();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'permission-denied');
  assert.equal(result.canAskAgain, false);
  assert.deepEqual(warnings, []);
});

test('scanner provides web fallback, torch toggle, reticle, manual entry, and optional feedback hook without requiring expo-haptics', () => {
  const scanner = /```tsx\n(\/\/ src\/native\/barcodeScanner\.tsx[\s\S]*?)\n```/.exec(camera)?.[1];
  assert.ok(scanner);
  assert.match(scanner, /if \(Platform\.OS === 'web'\)/);
  assert.match(scanner, /enableTorch=\{torchOn\}/);
  assert.match(scanner, /onManualEntry\?:\s*\(\) => void/);
  assert.match(scanner, /onScanFeedback\?:\s*\(\) => void/);
  assert.doesNotMatch(scanner, /expo-haptics/, 'scanner-only apps may not have expo-haptics installed');
  assert.match(scanner, /Align barcode or QR code within the frame/);
});

test('screens-first native discovery, architecture mapping, DeviceResult canAskAgain, and Step 14.2 wrapper cleanup stay wired', () => {
  const read = (rel) => fs.readFileSync(path.resolve(__dirname, '../..', rel), 'utf8').replace(/\r\n?/g, '\n');
  const discovery = read('skills/create-mobile-app/references/requirements-discovery.md');
  assert.match(discovery, /barcode-scanner/);
  assert.match(discovery, /expo-local-authentication/);
  assert.match(discovery, /expo-haptics/);

  const arch = read('agents/architecture-planner.md');
  assert.match(arch, /\| `secure-store` \| `expo-secure-store` \| `\/add-native secure-store` \|/);
  assert.match(arch, /\| `file-system` \| `expo-file-system` \| `\/add-native file-system` \|/);
  assert.match(arch, /\| `sharing` \| `expo-sharing` \| `\/add-native sharing` \|/);

  // Declined Phase A wrappers must be removed with their callers in Step 14.2, not Step 13 before /add-connector tsc.
  const capStep = read('skills/create-mobile-app/references/native-capabilities.md');
  assert.match(capStep, /Do \*\*not\*\* delete declined Phase A/);
  const makeReal = read('skills/create-mobile-app/references/make-it-real.md');
  assert.match(makeReal, /remove the device action from `src\/hooks\/data\/device\.ts`, and delete any orphaned Phase A `src\/native\/<wrapper>\.ts\(x\)`/);

  const core = read('shared/samples/src/hooks/data/core.ts');
  assert.match(core, /DeviceResult<T>[\s\S]*?canAskAgain\?:\s*boolean/);

  const addNative = read('skills/add-native/SKILL.md');
  assert.match(addNative, /## Permission & recovery UX/);
  assert.match(addNative, /Linking\.openSettings\(\)/);
});

test('camera summary reports only fulfilled requested artifacts and conditional examples', () => {
  const summary = camera.slice(camera.indexOf('### Step 7 — Summary'), camera.indexOf('## Notes'));
  assert.match(summary, /<fulfilled requested capabilities only>/);
  assert.match(summary, /<one row per requested path: created \/ updated \/ reused>/);
  assert.match(summary, /Do not list `camera\.ts` for scanner-only or upload-only results/);
  assert.doesNotMatch(summary, /Camera \+ image picker wrappers generated|Camera wrapper\s+: src\/native\/camera\.ts/);
  for (const capability of ['capture and custom Image upload', 'gallery picking', 'scanner support']) {
    assert.ok(summary.includes(`Include this usage only when ${capability} `));
  }
});
