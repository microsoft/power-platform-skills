'use strict'; // @test area=features layer=root kind=behaviour

// The build body's theme path, run twice over the real vendored SDK and the theme fake (helpers/app-theme-server.js): once as
// every command runs it today (runSdkBuild, whose theme run is the SDK's own, host/app-theme-reads.js ambientThemeRunFor), and
// once through the engine entry (createEngineEntry), whose theme run comes from its lease's theme port, `ops.theme.open(base)`.
// The port here is a double that answers each base with that same ambient run, so the two routes can differ only in WHICH
// run the body asks for and how often: requests, their order and the outcome must be equal, and the port must be opened on
// exactly the bases, and as many times, as the ambient run is looked up today. A changed theme (a conditional rewrite of
// the app's setting row), a removed one (its conditional delete) and a theme write refused after the read policy counted it
// (left unknown, the build stopped) are each one case. The theme set creates through `opts.creates`: today the command's plain
// pass-through, on the engine route the lease's own port, which the root seals beside its SDKs (build-root-leases.js leaseCreatesOf,
// the same allocator), the command's port stripped and never called. Both are counted, and must allocate alike.

const test = require('node:test');
const assert = require('node:assert/strict');
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { membershipSpec, APP } = require('../helpers/app-membership-sdk.js');
const { appThemeServer } = require('../helpers/app-theme-server.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const owner = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const { runSdkBuild, createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { configuration, configurationView } = require('../helpers/plain-configuration-lease.js');
// The engine route's options are the command's without the root's own (its create port among them), as the engine deps hand them.
const { withoutRootOwned } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');

const THEME = { basePaletteColor: '#0F6CBD', appHeader: { background: '#112233', foreground: '#FFFFFF' } };
const THEME_CHANGED = { basePaletteColor: '#0F6CBD', appHeader: { background: '#445566', foreground: '#FFFFFF' } };
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// The fake mints fresh ids per server, so two runs are compared with each id named by its first appearance.
function normalized(lines) {
  const names = new Map();
  return lines.map((line) => line.replace(GUID, (id) => {
    const key = id.toLowerCase();
    if (!names.has(key)) names.set(key, `<id${names.size}>`);
    return names.get(key);
  }));
}

const specWith = (theme) => {
  const built = membershipSpec({ hidden: false, mainForms: false });
  built.app.theme = theme;
  return built;
};

// One case on one route: a fresh server, the prior build (the theme in place, as a maker's earlier apply left it), then the
// measured build. Only the measured build's requests and outcome are compared.
async function measured(t, route, { prior, theme, arrange = () => {} }) {
  const server = appThemeServer(t, { engine: true });
  await server.sdk.initWorkspace();
  await server.sdk.fetchArtifact('app', APP);
  // Each route's create port allocates through the same plain allocator, its kinds counted: today's is the command's own option.
  const allocations = [];
  const counted = () => { const allocator = createPassthroughCreates(); return Object.freeze({ run: (desc, execute) => { allocations.push(desc.kind); return allocator.run(desc, execute); } }); };
  const opts = () => ({ apply: true, phases: ['app-shell'], creates: counted(), warn: () => {} });
  if (prior !== undefined) await inOwnFolder(runSdkBuild)(specWith(prior), { ...opts(), sdk: server.sdk, provisionSdk: server.sdk });
  arrange(server);
  const mark = server.theme.requests.length;
  allocations.length = 0;
  let callerPort = 0;
  const looked = [];
  const real = owner.ambientThemeRunFor;
  const lookup = t.mock.method(owner, 'ambientThemeRunFor', (sdk) => { looked.push(sdk); return real(sdk); });
  const opened = [];
  let outcome;
  try {
    if (route === 'ambient') {
      outcome = { result: await inOwnFolder(runSdkBuild)(specWith(theme), { ...opts(), sdk: server.sdk, provisionSdk: server.sdk }) };
    } else {
      const lease = { state: () => 'ready', sdk: server.sdk, provisionSdk: server.sdk, creates: counted(), bound: { configurationView } };
      const bases = { provision: lease.provisionSdk, sdk: lease.sdk };
      // The double: each base answered with the ambient run of that base's SDK (its own, real lookup), so the run's state is today's.
      const ops = Object.freeze({ configuration, theme: Object.freeze({ open: (base) => { opened.push(base); return real(bases[base]); } }) });
      const pair = createEngineEntry();
      const command = { ...opts(), creates: Object.freeze({ run: () => { callerPort += 1; return Promise.reject(new Error('the caller\'s create port was called')); } }) };
      outcome = { result: await inOwnFolder(pair.run)(specWith(theme), withoutRootOwned(command), pair.seal(ops, lease)) };
    }
  } catch (error) {
    outcome = { error: { code: error.code, incomplete: (error.incomplete || []).map((entry) => entry.code), retry: error.retry } };
  } finally {
    lookup.mock.restore();
  }
  const result = outcome.result && { ok: outcome.result.ok, appTheme: outcome.result.created && outcome.result.created.appTheme };
  return {
    requests: normalized(server.theme.requests.slice(mark)),
    outcome: result ? { result: JSON.parse(JSON.stringify(result).replace(GUID, '<id>')) } : outcome,
    bases: route === 'ambient' ? looked.map((sdk) => (sdk === server.sdk ? 'provision' : 'another SDK')) : opened,
    ambientLookups: route === 'ambient' ? null : looked.length,
    allocations: [...allocations],
    callerPort,
  };
}

const CASES = [
  ['a changed theme: the version web resource, then the setting row rewritten under its read version', { prior: THEME, theme: THEME_CHANGED, allocations: ['appTheme'], reaches: (today) => today.requests.some((line) => /^PATCH \/appsettings\(<id\d+>\) /.test(line)) }],
  ['a removed theme: only the setting row deleted, under its read version', { prior: THEME, theme: null, allocations: [], reaches: (today) => today.requests.some((line) => /^DELETE \/appsettings\(<id\d+>\)$/.test(line)) }],
  ['a theme write refused after the read policy counted it: the theme unknown and the build stopped, nothing handed over', {
    // After the prior build the app's icon exists, so the next web resource POST is the changed theme's version.
    prior: THEME, theme: THEME_CHANGED, allocations: ['appTheme'], arrange: (server) => server.refuseBeforeHandoff('POST /webresourceset'),
    reaches: (today) => today.outcome.error && today.outcome.error.code === 'APP_THEME_INCOMPLETE',
  }],
];

for (const [name, setup] of CASES) {
  test(`the build body's theme path through its lease's theme port equals today's: ${name}`, async (t) => {
    const today = await measured(t, 'ambient', setup);
    const port = await measured(t, 'engine', setup);
    assert.ok(setup.reaches(today), 'today\'s build reaches the case\'s own leg');
    assert.ok(today.bases.length > 0, 'today\'s body looks its theme run up');
    assert.deepEqual(port.requests, today.requests, 'the same requests, in the same order');
    assert.deepEqual(port.outcome, today.outcome, 'the same outcome');
    assert.deepEqual(port.bases, today.bases, 'the port is opened on the base, and as often, as the ambient run is looked up today');
    assert.equal(port.ambientLookups, 0, 'the engine body never looks the ambient run up itself');
    assert.deepEqual(today.allocations, setup.allocations, 'today\'s build allocates its theme set through its create port');
    assert.deepEqual(port.allocations, today.allocations, 'the engine body allocates alike, through the lease\'s own port');
    assert.equal(port.callerPort, 0, 'the caller\'s port is never called');
  });
}
