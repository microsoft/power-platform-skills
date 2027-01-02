'use strict'; // @test area=features layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// app.theme (Preview) as the build, changed-only, verify and teardown reach it. The theme's own behaviour (plan, set,
// remove, reads, download capture) is pinned in app-theme*.test.js; here engine/features/app/app-theme.js's entry points are replaced by
// recorders, so what is pinned is WHERE the engine calls them, what it hands them, and what it does with the answer.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { childConfigDir } = require('../helpers/temp-dirs.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const { membershipSpec, membershipSdk, APP } = require('../helpers/app-membership-sdk.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const theme = require('../../../../../../plugins/model-apps/engine/features/app/app-theme.js');
const { classifyAppShell } = require('../../../../../../plugins/model-apps/engine/build/changed-only/classify.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readerFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { planTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { appMembershipWarnings, validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { setAppThemeFloor } = require('../../../../../../plugins/model-apps/engine/managed/app-components.js');

const THEME = { basePaletteColor: '#0f6cbd' };
const LOGO = 'contoso_/images/logo.svg';
const done = () => ({ saved: ['app.theme'], unchanged: [], pendingPublish: ['app.theme'], refused: [], unknown: [] });
const themed = (options) => { const spec = membershipSpec(options); spec.app.theme = THEME; return spec; };

const live = () => [{ key: 'app.theme', ok: true, state: 'live' }];

// Replaces applyDeclaredAppTheme with one that queues the app's publication as the real one does (applyAppTheme `owe`),
// and records the call among the fake SDK's own events, so its place in the run is visible. verifyAppTheme (the build's
// read-back after the paying publication) answers `proof` and is recorded the same way, as 'verify'.
function recordTheme(t, fake, answer = done, proof = live) {
  const calls = [];
  t.mock.method(theme, 'verifyAppTheme', async (spec, ctx) => {
    fake.events.push(['verify', ctx.appId]);
    return proof();
  });
  t.mock.method(theme, 'applyDeclaredAppTheme', async (spec, ctx) => {
    calls.push(ctx);
    fake.events.push(['theme', ctx.appId]);
    const result = answer();
    if (result.pendingPublish.length) ctx.publication.queue({ kind: 'app', id: ctx.appId, reason: 'app.theme' });
    return result;
  });
  return calls;
}
const indexOf = (events, name, from = 0) => events.findIndex(([event], i) => i >= from && event === name);
const count = (events, name) => events.filter(([event]) => event === name).length;

test('existing app, app step only: the theme is queued before the app\'s one publication, which pays it', async (t) => {
  const fake = membershipSdk({ existing: true });
  const calls = recordTheme(t, fake);
  const result = await runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] });
  const at = indexOf(fake.events, 'theme');
  assert.ok(at >= 0 && at < indexOf(fake.events, 'publish'), JSON.stringify(fake.events.map(([e]) => e)));
  assert.equal(count(fake.events, 'publish'), 1, 'no second app publication for the theme');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].appId, APP);
  assert.equal(typeof calls[0].publication.queue, 'function', 'the build\'s publication port is handed over');
  assert.equal(calls[0].publisherPrefix, 'contoso');
  assert.equal(calls[0].solution, 'ContosoMembership');
  assert.deepEqual(result.created.appTheme, done());
});

test('existing app with the pages phase: the theme is queued in the app step, before the finalizer\'s publication, and adds none', async (t) => {
  const run = async (spec) => {
    const fake = membershipSdk({ existing: true });
    const calls = recordTheme(t, fake);
    await runSdkBuild(spec, { sdk: fake.sdk, apply: true, phases: ['app-shell', 'pages', 'publish'], publish: true, genpage: fakeGenpage() });
    return { fake, calls };
  };
  const baseline = await run(membershipSpec());
  const { fake, calls } = await run(themed());
  const at = indexOf(fake.events, 'theme');
  assert.ok(at >= 0 && at < indexOf(fake.events, 'push') && at < indexOf(fake.events, 'publish'), JSON.stringify(fake.events.map(([e]) => e)));
  assert.equal(calls.length, 1, 'the finalizer\'s fallback finds the theme done');
  assert.equal(count(fake.events, 'publish'), count(baseline.fake.events, 'publish'), 'the theme adds no app publication');
  assert.equal(baseline.calls.length, 0);
});

test('new app: the theme follows the create, whose own publication cannot pay it, and is paid by a later one', async (t) => {
  const fake = membershipSdk();
  recordTheme(t, fake);
  const result = await runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] });
  const create = indexOf(fake.events, 'create');
  const at = indexOf(fake.events, 'theme');
  assert.ok(create >= 0 && create < at, 'never before the app exists');
  assert.ok(indexOf(fake.events, 'publish', at) > at, `an app publication follows the theme: ${JSON.stringify(fake.events.map(([e]) => e))}`);
  assert.equal(result.created.app, APP);
  assert.deepEqual(result.incomplete || [], []);
});

test('a refused or unknown theme ends the build as APP_THEME_INCOMPLETE, never retried, and keeps what was saved', async (t) => {
  for (const answer of [
    () => ({ ...done(), saved: [], pendingPublish: [], refused: [{ key: 'app.theme', code: 'APP_THEME_PREREQUISITE_UNRESOLVED' }] }),
    () => ({ ...done(), pendingPublish: [], unknown: [{ key: 'app.theme', code: 'APP_THEME_READ_INCOMPLETE', afterWrite: true }] }),
  ]) {
    const fake = membershipSdk({ existing: true });
    t.mock.restoreAll();
    recordTheme(t, fake, answer);
    await assert.rejects(runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] }),
      (error) => error.code === 'APP_THEME_INCOMPLETE' && /APP_THEME_(PREREQUISITE_UNRESOLVED|READ_INCOMPLETE)/.test(error.message));
    assert.equal(count(fake.events, 'theme'), 1);
  }
});

test('the theme is read back once, after the app publication that paid it, with the theme\'s SDK', async (t) => {
  for (const existing of [true, false]) {
    const fake = membershipSdk({ existing });
    t.mock.restoreAll();
    recordTheme(t, fake);
    const result = await runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] });
    const events = fake.events.map(([e]) => e);
    assert.equal(count(fake.events, 'verify'), 1, JSON.stringify(events));
    assert.ok(events.lastIndexOf('publish') < events.indexOf('verify'), `the read-back follows the last app publication: ${JSON.stringify(events)}`);
    assert.deepEqual(result.incomplete || [], []);
  }
});

test('a theme that does not read back live after its publication ends the build incomplete (APP_THEME_UNVERIFIED), never retried', async (t) => {
  for (const proof of [
    () => [{ key: 'app.theme', ok: false, state: 'pendingPublish', reasons: ['resolvedDiffers'] }],
    () => [{ key: 'app.theme', ok: false, state: 'mismatch' }],
    () => [{ key: 'app.theme', ok: false, state: 'unknown', code: 'APP_THEME_READ_INCOMPLETE' }],
    () => { throw Object.assign(new Error('lost'), { code: 'CONNECTION_ERROR' }); },
  ]) {
    const fake = membershipSdk({ existing: true });
    t.mock.restoreAll();
    recordTheme(t, fake, done, proof);
    await assert.rejects(runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] }), (error) => {
      assert.deepEqual(error.incomplete.map((entry) => entry.code), ['APP_THEME_UNVERIFIED']);
      assert.match(error.incomplete[0].message, /what was saved is kept .*--verify/);
      assert.equal(error.retry, 'never');
      return true;
    });
    assert.equal(count(fake.events, 'publish'), 1, 'the app publication is not sent again');
    assert.equal(count(fake.events, 'verify'), 1);
  }
});

test('a theme whose app publication is still owed is not read back: the owed publication is what the build reports', async (t) => {
  // A publish the service refused outright (an answered 400) took no effect: the build runs to its end and reports it.
  const fake = membershipSdk({ existing: true });
  recordTheme(t, fake);
  fake.sdk.publishArtifact = async (kind, id) => {
    fake.events.push(['publish', kind]);
    return { type: kind, id, shipped: true, publish: { kind: 'failed', error: require('../helpers/refused-publish.js').answeredPublish('PublishXml refused (test)') } };
  };
  await assert.rejects(runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] }), (error) => {
    assert.deepEqual((error.incomplete || []).map((entry) => entry.code), ['CONNECTION_ERROR'], 'the build ran to its end and reports the owed publication, not the theme');
    return true;
  });
  assert.equal(count(fake.events, 'verify'), 0, JSON.stringify(fake.events.map(([e]) => e)));
});

test('a theme whose app publication was sent and its answer lost is not read back, and the publish is not sent again', async (t) => {
  const fake = membershipSdk({ existing: true });
  recordTheme(t, fake);
  fake.sdk.publishArtifact = async (kind, id) => {
    fake.events.push(['publish', kind]);
    return { type: kind, id, shipped: true, publish: { kind: 'failed', error: { code: 'CONNECTION_ERROR' } } };
  };
  await assert.rejects(runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell'] }), (error) => {
    assert.equal(error.code, 'publish-owed', error.message);
    assert.equal(error.retry, 'never');
    return true;
  });
  assert.equal(count(fake.events, 'publish'), 1, 'sent once');
  assert.equal(count(fake.events, 'verify'), 0, JSON.stringify(fake.events.map(([e]) => e)));
});

test('a build that does not reach the app step does not apply, and does not claim, the theme', async (t) => {
  const fake = membershipSdk({ existing: true });
  const calls = recordTheme(t, fake);
  await runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: true, phases: ['publish'] });
  assert.equal(calls.length, 0);
});

test('a dry run lists the theme as one app step and applies nothing', async (t) => {
  const fake = membershipSdk({ existing: true });
  const calls = recordTheme(t, fake);
  const result = await runSdkBuild(themed({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: false, phases: ['app-shell'] });
  assert.equal(count(fake.events, 'verify'), 0, 'a dry run reads nothing back');
  assert.deepEqual(result.planItems.filter((item) => /theme/.test(item.label)), [{ phase: 'app-shell', label: 'app theme (Preview)' }]);
  const bare = await runSdkBuild(membershipSpec({ hidden: false, mainForms: false }), { sdk: fake.sdk, apply: false, phases: ['app-shell'] });
  assert.deepEqual(bare.planItems.filter((item) => /theme/.test(item.label)), []);
  assert.equal(calls.length, 0);
});

test('the SDK factory guards theme reads only when asked (themeReads), innermost, and does not pass the option on', () => {
  const { withVendoredCompiler } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const { isThemeReadGuarded } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const passed = [];
  const factory = withVendoredCompiler((options) => { passed.push(options); return {}; });
  const httpClient = { get: async () => ({ status: 200, body: { value: [] } }) };
  assert.equal(isThemeReadGuarded(factory({ httpClient })), false);
  assert.equal(isThemeReadGuarded(factory({ httpClient, themeReads: true })), true);
  assert.equal(isThemeReadGuarded(factory({ themeReads: true })), false, 'no client, nothing to guard');
  assert.ok(passed.every((options) => !Object.hasOwn(options, 'themeReads')));
});

test('changed-only: an edit to app.theme alone is a full build of the app, never a sitemap-only fast path', () => {
  const prior = membershipSpec({ hidden: false, mainForms: false });
  const out = classifyAppShell(themed({ hidden: false, mainForms: false }), prior);
  assert.deepEqual(out.fast, []);
  assert.equal(out.full.length, 1);
  assert.deepEqual(classifyAppShell(prior, membershipSpec({ hidden: false, mainForms: false })), { fast: [], full: [], debt: [] });
});

function verifyFixture() {
  const read = readerFor({}, 'contoso_membership');
  read.sitemapXml = async () => '<SiteMap><Area><Group><SubArea Entity="contoso_item" Title="Items"/></Group></Area></SiteMap>';
  const spec = themed({ hidden: false, mainForms: false });
  spec.entities = [];
  return { read, spec };
}
const themeChecks = (result) => result.checks.filter((check) => check.kind === 'app-theme');

test('verify: only a live theme passes, and its detail says it is API state, not render proof', async () => {
  const cases = [
    [[{ key: 'app.theme', ok: true, state: 'live' }], true, /API state, not render proof/],
    [[{ key: 'app.theme', ok: false, state: 'pendingPublish', reasons: ['row'] }], false, /not published yet \(row\)/],
    [[{ key: 'app.theme', ok: false, state: 'mismatch', code: 'APP_THEME_MEMBERSHIP_MISSING' }], false, /differs from the spec \(APP_THEME_MEMBERSHIP_MISSING\)/],
    [[{ key: 'app.theme', ok: false, state: 'unknown', code: 'APP_THEME_READ_INCOMPLETE' }], false, /unknown \(APP_THEME_READ_INCOMPLETE\) — unverified/],
    [[{ key: 'app.theme', ok: true, state: 'unknown' }], false, /unknown/],
  ];
  for (const [answer, present, detail] of cases) {
    const { read, spec } = verifyFixture();
    read.appTheme = async () => answer;
    const [check] = themeChecks(await verifySpec(spec, read));
    assert.equal(check.present, present, JSON.stringify(answer));
    assert.match(check.detail, detail);
  }
});

test('verify: a theme reader that is missing, throws or answers nothing fails as unverified', async () => {
  for (const reader of [undefined, async () => { throw new Error('403'); }, async () => [], async () => null]) {
    const { read, spec } = verifyFixture();
    if (reader) read.appTheme = reader; else delete read.appTheme;
    const checks = themeChecks(await verifySpec(spec, read));
    assert.equal(checks.length, 1);
    assert.equal(checks[0].present, false);
    assert.match(checks[0].detail, /unverified, not proven correct/);
  }
  const { read, spec } = verifyFixture();
  delete spec.app.theme;
  let asked = false;
  read.appTheme = async () => { asked = true; return []; };
  assert.deepEqual(themeChecks(await verifySpec(spec, read)), []);
  assert.equal(asked, false, 'an omitted theme is not managed, so it is not read');
});

test('verify: the reader reads on an isolated SDK made with the strict theme policy, and disposes it', async (t) => {
  const asked = [];
  let disposed = 0;
  const sdk = { queryRecords: async (set) => (set === 'appmodule' ? [{ appmoduleid: APP }] : []) };
  const isolated = { getAppTheme: async () => ({}) };
  const read = readerFor(sdk, 'contoso_membership', { isolatedReader: async (options) => { asked.push(options); return { sdk: isolated, dispose: () => { disposed++; } }; } });
  const seen = [];
  t.mock.method(theme, 'verifyAppTheme', async (spec, ctx) => { seen.push(ctx); return [{ key: 'app.theme', ok: true, state: 'live' }]; });
  const spec = themed({ hidden: false, mainForms: false });
  assert.deepEqual(await read.appTheme(spec), [{ key: 'app.theme', ok: true, state: 'live' }]);
  assert.deepEqual(asked, [{ themeReads: true }]);
  assert.equal(seen[0].sdk, isolated);
  assert.equal(seen[0].appId, APP);
  assert.equal(seen[0].solution, 'ContosoMembership');
  assert.equal(disposed, 1);
  await assert.rejects(readerFor(sdk, 'contoso_membership').appTheme(spec), /isolated reader/);
});

test('teardown: a theme names its logo but owns nothing — an external logo is kept, a declared one is deleted as before', () => {
  const spec = (external) => ({
    solution: { uniqueName: 'ThemeSln', publisherPrefix: 'contoso' },
    app: { name: 'Theme App', theme: { logo: { webResourceName: LOGO } } },
    entities: [{ schemaName: 'contoso_widget', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    webResources: [{ name: LOGO, type: 'svg', contentBase64: 'PHN2Zz4=', ...(external ? { external: true } : {}) }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'contoso_widget' }] }] }] },
  });
  const names = (s) => planTeardown(s).filter((step) => step.kind === 'webResource').map((step) => step.target.name);
  assert.ok(!names(spec(true)).includes(LOGO), 'a downloaded (external) logo is never deleted');
  assert.ok(names(spec(false)).includes(LOGO), 'the theme does not take ownership away from a declared, owned resource');
  const bare = spec(false);
  delete bare.app.theme;
  assert.deepEqual(planTeardown(spec(false)).map((step) => step.kind), planTeardown(bare).map((step) => step.kind), 'a theme adds and removes no teardown step');
});

test('spec: app.theme asks for 2.21.0, is validated by the theme schema, and a download keeps a higher floor', () => {
  const spec = themed({ hidden: false, mainForms: false });
  spec.minimumPluginVersion = '2.13.0';
  assert.ok(appMembershipWarnings(spec).some((w) => /'2\.21\.0' or newer when using app\.theme/.test(w)));
  spec.minimumPluginVersion = '2.21.0';
  assert.ok(!appMembershipWarnings(spec).some((w) => /app\.theme/.test(w)));
  const invalid = themed({ hidden: false, mainForms: false });
  invalid.app.theme = { vibrancy: 500 };
  assert.ok(validateAppSpec(invalid).errors.some((e) => /theme/.test(e)), 'an invalid theme is refused before the build');
  assert.equal(setAppThemeFloor({ app: { theme: THEME } }).minimumPluginVersion, '2.21.0');
  assert.equal(setAppThemeFloor({ app: { theme: null }, minimumPluginVersion: '2.13.0' }).minimumPluginVersion, '2.21.0');
  assert.equal(setAppThemeFloor({ app: { theme: THEME } }, '2.30.0').minimumPluginVersion, '2.30.0');
  assert.equal(setAppThemeFloor({ app: {}, minimumPluginVersion: '2.13.0' }).minimumPluginVersion, '2.13.0', 'no theme, no floor');
});

test('the wiring loads the theme modules only for a spec that declares a theme (a separate process, so this file\'s own requires do not count)', () => {
  const { spawnSync } = require('node:child_process');
  const script = `
    const { inOwnFolder } = require('./helpers/own-app-folder.js');
    const { runSdkBuild } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
    const { membershipSpec, membershipSdk } = require('./helpers/app-membership-sdk.js');
    const { validateAppSpec, appMembershipWarnings } = require('../../../../../plugins/model-apps/scripts/host/app-spec.js');
    (async () => {
      const spec = membershipSpec();
      validateAppSpec(spec); appMembershipWarnings(spec);
      await inOwnFolder(runSdkBuild)(spec, { sdk: membershipSdk({ existing: true }).sdk, apply: true, phases: ['app-shell'] });
      const loaded = Object.keys(require.cache).filter((f) => /[\\\\/](host[\\\\/]app-theme-reads|features[\\\\/]app[\\\\/]app-theme(-identity)?)\\.js$/.test(f));
      process.stdout.write('\\nLOADED=' + JSON.stringify(loaded) + '\\n');
    })().catch((e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });`;
  // Without NODE_TEST_CONTEXT: the child loads node:test (helpers/own-app-folder.js → temp-dirs.js), and under this run's context it
  // would write node:test's binary v8 reporter frames to the stdout the LOADED line is read from. Its config folder is then named
  // here (temp-dirs.js childConfigDir), so no telemetry log of the child lands in the real home folder.
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir() };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ['-e', script], { cwd: SORTED_TESTS_DIR, encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith('LOADED='));
  assert.ok(line, run.stdout);
  assert.doesNotMatch(run.stdout, /[\u0000-\u0008\u000e-\u001f]/, 'no node:test v8 frame on the child\'s stdout');
  assert.deepEqual(JSON.parse(line.slice('LOADED='.length)), []);
  for (const file of [['scripts', 'host', 'app-theme-reads.js'], ['engine', 'features', 'app', 'app-theme.js'], ['engine', 'features', 'app', 'app-theme-identity.js']]) {
    assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, ...file)), file.join('/'));
  }
});
