'use strict'; // @test area=features layer=unit kind=behaviour
// engine/features/app/app-theme.js with SDK doubles: validation, the comparison form, the refusals made before any read, the create
// port's answer shapes, how a failure is classified (refused only on no-write evidence, else unknown), download's capture
// and the build-level failure. The wire behaviour against the real bundle is pinned in app-theme-real-bundle.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateAppTheme, canonicalTheme, planAppTheme, applyAppTheme, captureAppTheme, appThemeDownloadOutcome, appThemeIncomplete, isComplete, KEY,
  createAppThemeRun, downloadAppTheme,
} = require('../../../../../../plugins/model-apps/engine/features/app/app-theme.js');
const { guardAppThemeReads, markThemeReadGuarded, ambientThemeReads, themeReadView } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { openDownloadThemeReads } = require('../helpers/download-theme-reads.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const APP = '11111111-1111-4111-8111-111111111111';
const DEF = '22222222-2222-4222-8222-222222222222';
const THEME = { basePaletteColor: '#0f6cbd', appHeader: { background: '#112233' }, logo: { webResourceName: 'contoso_/images/logo.svg', tooltip: 'Contoso' } };
const VERSION = 'contoso_/apptheme/0123456789abcdef.xml';

// After every set the stored theme is read back (proveStoredTheme): the version by name, then the app's setting row. This
// answers those reads with the version VERSION and one row holding it; any other read is a 404.
const ROW = '33333333-3333-4333-8333-333333333333';
function storedAnswer(path) {
  const url = decodeURIComponent(path);
  const rows = (value) => ({ status: 200, headers: {}, body: { value } });
  if (url.startsWith('/webresourceset?')) return rows([{ webresourceid: '44444444-4444-4444-8444-444444444444', name: VERSION, webresourcetype: 4 }]);
  if (url.startsWith('/settingdefinitions?')) return rows([{ settingdefinitionid: DEF, uniquename: 'CustomThemeDefinition', displayname: 'Custom theme definition' }]);
  if (url.startsWith('/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?')) return rows([{ appsettingid: ROW, value: VERSION, componentstate: 1, _settingdefinitionid_value: DEF }]);
  if (url.startsWith('/appsettings?')) return rows([{ appsettingid: ROW, value: VERSION, _settingdefinitionid_value: DEF }]);
  return { status: 404, headers: {}, body: {} };
}

// An SDK double made over a guarded client, as a themeReads SDK is. `methods(client)` gives its theme methods; a write
// sent through `client` is counted by the policy like one the real SDK sends. A theme operation runs on a view of the SDK
// (`withTransport`, as the real SDK's), so the methods of each view send through that view's client.
function guardedSdk(methods = () => ({})) {
  const client = {
    async get(path) { return storedAnswer(path); },
    async post() { return { status: 204, headers: {}, body: null }; },
  };
  const guard = guardAppThemeReads(client);
  const double = (dataverse) => ({ dataverse, withTransport: (wrap) => double(wrap(dataverse)), ...methods(dataverse) });
  return markThemeReadGuarded(double(guard), guard);
}

// One theme run, as a build's apply and verify share one: what it leaves unknown holds for the rest of that run.
const newRun = () => createAppThemeRun(ambientThemeReads);

const setPlan = (extra = {}) => ({
  operations: [{ key: KEY, kind: 'appTheme', target: APP, action: 'set', destructive: false, publicationScopes: ['app'], preconditions: [] }],
  unknown: [], theme: THEME, settingDefinitionId: DEF, pendingPublish: false, ...extra,
});
const removePlan = () => ({ ...setPlan(), operations: [{ ...setPlan().operations[0], action: 'remove', destructive: true }] });

function ports() {
  const queued = [];
  const runs = [];
  return {
    queued, runs,
    publication: { queue: (entry) => { queued.push(entry); } },
    passthrough: { run: async (descriptor, write) => { runs.push(descriptor); const result = await write(); return { outcome: 'created', id: null, childIds: {}, ids: {}, result }; } },
    fence: { run: async (descriptor, write) => { runs.push(descriptor); const result = await write(); return { outcome: 'applied', id: null, childIds: {}, result, evidence: 'sdk-acknowledged' }; } },
  };
}
const saved = (extra = {}) => ({ appId: APP, outcome: 'created', webResource: { name: VERSION }, pendingPublish: true, ...extra });

test('validation: a closed JSON theme of known fields only; raw attributes, URLs and non-JSON values are refused', () => {
  assert.deepEqual(validateAppTheme(THEME).errors, []);
  assert.deepEqual(validateAppTheme(undefined).errors, []);
  assert.deepEqual(validateAppTheme(null).errors, []);
  assert.deepEqual(validateAppTheme(Object.assign(Object.create(null), { basePaletteColor: '#000000' })).errors, []);
  const refused = (theme, words) => assert.match(validateAppTheme(theme).errors.join(' | '), words, JSON.stringify(theme));
  refused({}, /names no theme field/);
  refused([], /must be an object/);
  refused({ basePaletteColor: '#000000', additionalAttributes: {} }, /raw theme attributes are not supported/);
  refused({ basePaletteColor: '#00000' }, /colour/);
  refused({ vibrancy: 101 }, /-100 to 100/);
  refused({ vibrancy: Infinity }, /finite number/);
  refused({ appHeader: { foreground: '#000000' } }, /appHeader.background is required/);
  refused({ appHeader: ['#000000'] }, /must not be a list/);
  refused({ palette: { notASlot: '#000000' } }, /not a theme field/);
  refused({ logo: { webResourceName: 'https://contoso.example.com/logo.svg' } }, /not a URL/);
  refused({ logo: { webResourceName: '//cdn.example.com/logo.svg' } }, /not a URL/);
  refused({ logo: { tooltip: 7 } }, /tooltip must be text/);
  refused({ logo: {} }, /needs webResourceName or tooltip/);
  refused({ font: new String('Segoe') }, /plain JSON/);
  refused({ basePaletteColor: '#000000', extra: () => 1 }, /plain JSON|not a theme field/);
});

test('the comparison form ignores key order, colour case and undefined fields', () => {
  assert.deepEqual(canonicalTheme({ logo: { tooltip: 'a', webResourceName: 'x' }, basePaletteColor: '#0f6cbd', font: undefined }),
    { basePaletteColor: '#0F6CBD', logo: { tooltip: 'a', webResourceName: 'x' } });
  assert.equal(JSON.stringify(canonicalTheme({ b: 1, a: 2 })), '{"a":2,"b":1}');
});

test('plan: nothing is read for an omitted theme, an invalid theme, an app that is not a GUID or an SDK without strict reads', async () => {
  const sdk = guardedSdk(() => ({ getAppTheme: async () => { throw new Error('read'); } }));
  assert.deepEqual(await planAppTheme({ app: {} }, { sdk, themeRun: newRun(), appId: APP }), { operations: [], unknown: [] });
  const invalid = await planAppTheme({ app: { theme: { vibrancy: 500 } } }, { sdk, themeRun: newRun(), appId: APP });
  assert.equal(invalid.refused[0].code, 'APP_THEME_INVALID');
  assert.equal((await planAppTheme({ app: { theme: THEME } }, { sdk, themeRun: newRun(), appId: 'contoso' })).refused[0].code, 'APP_THEME_PREREQUISITE_UNRESOLVED');
  const plain = { getAppTheme: async () => { throw new Error('read'); }, dataverse: { get: async () => { throw new Error('read'); } } };
  assert.deepEqual((await planAppTheme({ app: { theme: THEME } }, { themeRun: newRun(), sdk: plain, appId: APP })).unknown, [{ key: KEY, code: 'APP_THEME_READ_INCOMPLETE' }]);
});

test('apply: a set through a fence-shaped or a passthrough port is saved and owes the app\'s publication', async () => {
  for (const kind of ['fence', 'passthrough']) {
    const p = ports();
    let args;
    const sdk = guardedSdk(() => ({ setAppTheme: async (...a) => { args = a; return saved(); } }));
    const result = await applyAppTheme(setPlan(), { sdk, themeRun: newRun(), creates: p[kind], publication: p.publication, publisherPrefix: 'contoso' });
    assert.deepEqual(result, { saved: [KEY], unchanged: [], pendingPublish: [KEY], refused: [], unknown: [], managedBindings: [] }, kind);
    assert.deepEqual(args, [APP, THEME, { publish: false, publisherPrefix: 'contoso' }]);
    assert.deepEqual(p.runs, [{ kind: 'appTheme', key: KEY, identity: { appId: APP, settingDefinitionId: DEF }, childKeys: [] }]);
    assert.deepEqual(p.queued, [{ kind: 'app', id: APP, reason: KEY }]);
  }
});

test('apply: refused before any write without a publication port, a create port, a prefix or a definition id', async () => {
  const p = ports();
  let calls = 0;
  const sdk = () => guardedSdk(() => ({ setAppTheme: async () => { calls += 1; return saved(); } }));
  const code = async (plan, ctx) => (await applyAppTheme(plan, { themeRun: newRun(), sdk: sdk(), ...ctx })).refused.map((entry) => entry.code);
  assert.deepEqual(await code(setPlan(), { creates: p.fence, publisherPrefix: 'contoso' }), ['APP_THEME_PUBLISH_BLOCKED']);
  assert.deepEqual(await code(setPlan(), { publication: p.publication, publisherPrefix: 'contoso' }), ['APP_THEME_CREATE_PORT_UNAVAILABLE']);
  assert.deepEqual(await code(setPlan(), { creates: p.fence, publication: p.publication, publisherPrefix: ' ' }), ['APP_THEME_PREREQUISITE_UNRESOLVED']);
  assert.deepEqual(await code(setPlan({ settingDefinitionId: undefined }), { creates: p.fence, publication: p.publication, publisherPrefix: 'contoso' }), ['APP_THEME_PREREQUISITE_UNRESOLVED']);
  assert.equal(calls, 0);
  // A removal creates nothing, so it needs no create port.
  const removed = await applyAppTheme(removePlan(), { themeRun: newRun(), sdk: guardedSdk(() => ({ setAppTheme: async () => ({ appId: APP, outcome: 'removed', pendingPublish: true }) })), publication: p.publication });
  assert.deepEqual(removed.saved, [KEY]);
});

test('apply: an answer that is not a known success is unknown, and nothing more is done to that app\'s theme in the same run', async () => {
  const p = ports();
  const sdk = guardedSdk(() => ({ setAppTheme: async () => saved() }));
  const odd = { run: async (descriptor, write) => ({ outcome: 'skipped', result: await write() }) };
  const ctx = { sdk, themeRun: newRun(), creates: odd, publication: p.publication, publisherPrefix: 'contoso' };
  assert.deepEqual((await applyAppTheme(setPlan(), ctx)).unknown, [{ key: KEY, code: 'APP_THEME_NOT_SAVED' }]);
  assert.deepEqual((await applyAppTheme(removePlan(), ctx)).unknown, [{ key: KEY, code: 'create-outcome-unknown' }]);
  assert.deepEqual((await planAppTheme({ app: { theme: null } }, { ...ctx, appId: APP })).unknown, [{ key: KEY, code: 'create-outcome-unknown' }]);
});

test('apply: a create port stop is passed on as it is, carrying the theme result', async () => {
  const p = ports();
  const stop = Object.assign(new Error('stopped'), { code: 'create-outcome-unknown' });
  const sdk = guardedSdk(() => ({ setAppTheme: async () => saved() }));
  const creates = { run: async () => { throw stop; } };
  const error = await applyAppTheme(setPlan(), { sdk, themeRun: newRun(), creates, publication: p.publication, publisherPrefix: 'contoso' }).catch((e) => e);
  assert.equal(error, stop);
  assert.deepEqual(error.appTheme.unknown, [{ key: KEY, code: 'create-outcome-unknown' }]);
  // A saved set whose answer names no version stops as completion-required, keeping what was saved.
  const missing = guardedSdk(() => ({ setAppTheme: async () => saved({ webResource: undefined }) }));
  const completion = await applyAppTheme(setPlan(), { themeRun: newRun(), sdk: missing, creates: p.fence, publication: p.publication, publisherPrefix: 'contoso' }).catch((e) => e);
  assert.equal(completion.code, 'create-completion-required');
  assert.deepEqual(completion.appTheme.saved, [KEY]);
});

test('apply: a failure is refused only with no write sent; after a write it is unknown; codes never carry words', async () => {
  const p = ports();
  const run = async (setAppTheme) => applyAppTheme(setPlan(), { themeRun: newRun(), sdk: guardedSdk((client) => ({ setAppTheme: () => setAppTheme(client) })), creates: p.fence, publication: p.publication, publisherPrefix: 'contoso' });
  assert.deepEqual((await run(async () => { throw Object.assign(new Error('x'), { code: 'PUBLISHER_NOT_FOUND' }); })).refused, [{ key: KEY, code: 'PUBLISHER_NOT_FOUND' }]);
  assert.deepEqual((await run(async () => { throw Object.assign(new Error('x'), { code: 'see https://contoso.example.com' }); })).refused, [{ key: KEY, code: 'APP_THEME_FAILED' }]);
  assert.deepEqual((await run(async () => { throw Object.assign(new Error('x'), { name: 'ValidationError' }); })).refused, [{ key: KEY, code: 'VALIDATION_ERROR' }]);
  const afterWrite = await run(async (client) => { await client.post('https://contoso.crm.dynamics.com/api/data/v9.2/webresourceset', {}); throw Object.assign(new Error('x'), { code: 'CONFLICT' }); });
  assert.deepEqual(afterWrite.refused, []);
  assert.deepEqual(afterWrite.unknown, [{ key: KEY, code: 'CONFLICT', afterWrite: true }]);
});

test('apply: an equal theme saved but unpublished is unchanged and still owes the publication; a failing queue is unknown', async () => {
  const p = ports();
  const noChange = { ...setPlan({ pendingPublish: true }), operations: [{ ...setPlan().operations[0], action: 'noChange' }] };
  const result = await applyAppTheme(noChange, { themeRun: newRun(), sdk: guardedSdk(), publication: p.publication });
  assert.deepEqual([result.unchanged, result.pendingPublish, p.queued.length], [[KEY], [KEY], 1]);
  const failing = await applyAppTheme(noChange, { themeRun: newRun(), sdk: guardedSdk(), publication: { queue: () => { throw Object.assign(new Error('x'), { code: 'PUBLISH_WITHHELD' }); } } });
  assert.deepEqual(failing.unknown, [{ key: KEY, code: 'PUBLISH_WITHHELD' }]);
  assert.equal(isComplete(failing), false);
  assert.equal(isComplete(null), true);
});

test('capture: the app\'s own exact theme is captured; absence, inherited, sentinel and inexact rows are not invented', () => {
  const row = (state, latestValue = VERSION) => ({ state, latestValue });
  const own = { source: 'app', exact: true, theme: { basePaletteColor: '#0f6cbd' } };
  assert.deepEqual(captureAppTheme({ row: row('absent'), afterPublish: { source: 'environment' } }), { status: 'omitted' });
  assert.deepEqual(captureAppTheme({ row: row('removalPending') }), { status: 'captured', theme: null, pendingPublish: true });
  assert.deepEqual(captureAppTheme({ row: row('draft'), afterPublish: own, pendingPublish: true }), { status: 'captured', theme: { basePaletteColor: '#0F6CBD' }, pendingPublish: true });
  assert.deepEqual(captureAppTheme({ row: row('published', '""'), afterPublish: { source: 'none' } }), { status: 'refused', code: 'APP_THEME_UNREPRESENTABLE' });
  assert.deepEqual(captureAppTheme({ row: row('published'), afterPublish: { ...own, exact: undefined } }), { status: 'refused', code: 'APP_THEME_UNREPRESENTABLE' });
  assert.deepEqual(captureAppTheme({ row: row('published'), afterPublish: { ...own, theme: { basePaletteColor: '#0f6cbd', additionalAttributes: {} } } }), { status: 'refused', code: 'APP_THEME_UNREPRESENTABLE' });
  assert.deepEqual(captureAppTheme({ row: row('published'), afterPublish: { source: 'unknown' } }), { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' });
  assert.deepEqual(captureAppTheme(null), { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' });
});

// What the download's capture is handed decides whether it may read at all: the theme run (and its reads port) is the
// caller's, so an SDK that is guarded but comes with no run is not read through, and nothing is remembered between runs.
test('download: with no theme run nothing is read and the capture is refused as unreadable, even over a guarded SDK', async () => {
  let reads = 0;
  const sdk = guardedSdk(() => ({ getAppTheme: async () => { reads += 1; return { row: { state: 'removalPending', latestValue: VERSION } }; } }));
  assert.deepEqual(await downloadAppTheme({ sdk, appId: APP }), { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' });
  assert.deepEqual(await downloadAppTheme({ sdk, appId: APP, themeRun: { reads: 'not a port' } }), { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' });
  assert.equal(reads, 0);
  assert.deepEqual(await downloadAppTheme({ sdk, appId: APP, themeRun: newRun() }), { status: 'captured', theme: null, pendingPublish: true });
  assert.equal(reads, 1);
  assert.throws(() => createAppThemeRun({ guarded: () => true }), TypeError, 'a port with no open is refused when the run is made');
});

// A read the SDK started but did not await when it answered (a warning-only lookup, say) still belongs to the operation:
// the capture decides on scope.incomplete only after every read it started has settled. The control is the same capture
// over a port whose scope does not wait (as before the join and the seal): it finalizes first and captures over the failed read.
test('download: a read left in flight when the SDK answered is waited for, and its failure refuses the capture', async () => {
  const LATE = 'https://contoso.crm.dynamics.com/api/data/v9.2/publishers?$select=publisherid';
  const capture = async (reads) => {
    const client = { async get() { await new Promise((resolve) => setTimeout(resolve, 20)); return { status: 200, headers: {}, body: { value: [], '@Microsoft.Dynamics.CRM.morerecords': true } }; } };
    const guard = guardAppThemeReads(client);
    const double = (dataverse) => ({ dataverse, withTransport: (wrap) => double(wrap(dataverse)), async getAppTheme() {
      this.dataverse.get(LATE).catch(() => {});
      return { row: { state: 'removalPending', latestValue: VERSION } };
    } });
    const sdk = markThemeReadGuarded(double(guard), guard);
    return downloadAppTheme({ sdk, appId: APP, themeRun: createAppThemeRun(reads) });
  };
  assert.deepEqual(await capture(ambientThemeReads), { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' });
  const noJoin = { guarded: ambientThemeReads.guarded, open: (sdk, descriptor, work) => { const { sdk: view, scope } = themeReadView(sdk, descriptor); return work(Object.assign(Object.create(scope), { join: async () => {}, seal: async () => ({ incomplete: scope.incomplete }) }), view); } };
  assert.deepEqual(await capture(noJoin), { status: 'captured', theme: null, pendingPublish: true });
});

// The capture's verdict is taken only once every read it started has settled AND no read can start any more: the scope is
// sealed in the same turn as its last empty check. Here the SDK queues a judged read `hops` microtasks after it answers,
// so for some hops the read starts while the capture is waiting and for others just after the wait found nothing in flight
// — the boundary. Its answer is held (one page, or a first page whose last page is held) and then released failing or
// succeeding. Whatever the order: a read that reached the socket is judged before the verdict (a failing one refuses the
// capture; nothing is reported while it is held); one that did not reach it was refused unsent, by the seal.
const SEAL_API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const SEAL_READ = `${SEAL_API}/publishers?$select=publisherid&$filter=${encodeURIComponent("customizationprefix eq 'x'")}`;
const SEAL_PAGE_2 = `${SEAL_API}/publishers?$select=publisherid&$skiptoken=2`;
const sealJson = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
function sealCapture(route, { hops, pages }) {
  const sent = [];
  const held = [];
  const transport = {
    request: (req) => {
      sent.push(req.url);
      if (req.url === (pages === 2 ? SEAL_PAGE_2 : SEAL_READ)) return new Promise((resolve) => held.push(resolve));
      return Promise.resolve(sealJson({ value: [{ publisherid: '00000000-0000-4000-8000-000000000001' }], '@odata.nextLink': SEAL_PAGE_2 }));
    },
    getToken: () => 'seal-test-token-0123456789',
    sleep: async () => {},
  };
  const late = { started: false, outcome: null };
  const double = (dataverse) => ({
    dataverse,
    withTransport(wrap) { return double(wrap(dataverse)); },
    async getAppTheme() {
      let queued = Promise.resolve();
      for (let i = 0; i < hops; i += 1) queued = queued.then(() => {});
      queued.then(() => { late.started = true; return this.dataverse.get(SEAL_READ); }).then(() => { late.outcome = 'answered'; }, (e) => { late.outcome = e; });
      return { row: { state: 'removalPending', latestValue: VERSION } };
    },
  });
  let sdk;
  let reads;
  if (route === 'ambient') {
    const guard = guardAppThemeReads(createAzHttpClient('https://contoso.crm.dynamics.com', transport));
    sdk = markThemeReadGuarded(double(guard), guard);
    reads = ambientThemeReads;
  } else {
    const session = openDownloadThemeReads(transport, (more) => createAzHttpClient('https://contoso.crm.dynamics.com', { ...transport, ...more }));
    ({ sdk, themeReads: reads } = session.adopt(double(session.base)));
  }
  return { sent, held, late, result: downloadAppTheme({ sdk, appId: APP, themeRun: createAppThemeRun(reads) }) };
}
for (const route of ['ambient', 'explicit']) {
  test(`download (${route}): the verdict is sealed — a read started at the boundary is judged first or refused unsent, never decided around`, async () => {
    const orders = new Set();
    for (const pages of [1, 2]) {
      for (const release of ['fails', 'succeeds']) {
        for (let hops = 0; hops <= 12; hops += 1) {
          const at = `${pages} page(s), ${release}, ${hops} hop(s)`;
          const c = sealCapture(route, { hops, pages });
          let settled = false;
          c.result.then(() => { settled = true; }, () => { settled = true; });
          await new Promise((resolve) => setImmediate(resolve));
          const reached = c.sent.includes(SEAL_READ);
          if (reached) {
            assert.equal(c.held.length, 1, `${at}: the held page was asked for`);
            assert.equal(settled, false, `${at}: no verdict while a read it started is held`);
            c.held[0](sealJson(release === 'fails' ? { value: [], '@Microsoft.Dynamics.CRM.morerecords': true } : { value: [] }));
            const result = await c.result;
            assert.deepEqual(result, release === 'fails' ? { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' } : { status: 'captured', theme: null, pendingPublish: true }, at);
            orders.add('judged');
          } else {
            const result = await c.result;
            await new Promise((resolve) => setImmediate(resolve));
            assert.equal(c.late.started, true, `${at}: the late read was asked for`);
            assert.ok(c.late.outcome instanceof Error, `${at}: refused unsent by the seal, not left to run`);
            assert.equal(c.sent.length, 0, at);
            assert.deepEqual(result, { status: 'captured', theme: null, pendingPublish: true }, at);
            orders.add('sealed');
          }
        }
      }
    }
    assert.deepEqual([...orders].sort(), ['judged', 'sealed'], 'both completion orders were reached');
  });
}

// A capture refuses when a REQUIRED read (engine/gates/theme-read.js themeReadOf) failed: an HTTP error, a transport failure
// (a reset the client gave up on after its retries, or a rejection it does not retry) or a cancellation, even when the SDK
// caught it and answered — awaited ("before": settled before the SDK answered) or detached ("after": held, released once
// the capture is waiting). Nothing read after it recovers it, the same read again included: the caller re-runs the capture.
// The SDK's web resource lookups are optional: it reports their failure in its answer, so they never set the latch (the
// operation's own strict logo lookup is another read: its failure refuses a strict download and is a warning in a lossy
// one, on both routes). The ambient
// route keeps no record and captures on all of these (approved difference (b), theme-read-session.js); the negative
// control is the explicit route with the failed read left out of its seal.
const SCRIPT_API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const SCRIPT_DEFS = `${SCRIPT_API}/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=${encodeURIComponent("uniquename eq 'CustomThemeDefinition'")}`;
const SCRIPT_DEFS_2 = `${SCRIPT_API}/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$skiptoken=2`;
const SCRIPT_LOGO = `${SCRIPT_API}/webresourceset?$select=webresourceid,name,webresourcetype&$filter=${encodeURIComponent("name eq 'contoso_/images/logo.svg'")}`;
const SCRIPT_CONTENT = `${SCRIPT_API}/webresourceset?$select=webresourceid,name,webresourcetype,content&$filter=${encodeURIComponent(`name eq '${VERSION}'`)}`;
const DEF_ROW = { settingdefinitionid: DEF, uniquename: 'CustomThemeDefinition', displayname: 'Custom theme definition' };
const SHARED_ABORT = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
const SCRIPT_FAILURES = {
  reset: () => Promise.resolve({ error: 'read ECONNRESET', code: 'ECONNRESET' }),
  rejected: () => Promise.reject(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })),
  status: () => Promise.resolve({ statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x0', message: 'bad' } }) }),
  cancelled: () => Promise.reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })),
  // One abort reason shared by two reads, and a rejection that is not an Error (the SDK wraps it as its error's `cause`).
  sharedAbort: () => Promise.reject(SHARED_ABORT),
  string: () => Promise.reject('cancelled'),
};
function failedReadCapture(route, { read, failing, failure, again, order, latch = true }) {
  const sent = [];
  const held = [];
  const failed = new Set();
  const counts = { failing: 0, again: 0 };
  const transport = {
    request: (req) => {
      sent.push(req.url);
      if (req.url === read && failed.has('again')) counts.again += 1;
      if (req.url === failing && !failed.has('again')) {
        counts.failing += 1;
        if (order === 'after' && held.length === 0) return new Promise((resolve) => held.push(resolve)).then(SCRIPT_FAILURES[failure]);
        return SCRIPT_FAILURES[failure]();
      }
      if (req.url === SCRIPT_DEFS && failing === SCRIPT_DEFS_2) return Promise.resolve(sealJson({ value: [DEF_ROW], '@odata.nextLink': SCRIPT_DEFS_2 }));
      if (req.url.startsWith(`${SCRIPT_API}/settingdefinitions`)) return Promise.resolve(sealJson({ value: [DEF_ROW] }));
      return Promise.resolve(sealJson({ value: [] }));
    },
    getToken: () => 'failed-read-token-0123456789',
    sleep: async () => {},
  };
  const double = (dataverse) => ({
    dataverse,
    withTransport(wrap) { return double(wrap(dataverse)); },
    async getAppTheme() {
      const once = this.dataverse.get(read).catch((e) => e);
      const readAgain = once.then(() => {
        if (!again) return undefined;
        failed.add('again');
        return this.dataverse.get(read).catch((e) => e);
      });
      if (order === 'before') await readAgain;
      return { row: { state: 'removalPending', latestValue: VERSION } };
    },
  });
  let sdk;
  let reads;
  if (route === 'ambient') {
    const guard = guardAppThemeReads(createAzHttpClient('https://contoso.crm.dynamics.com', transport));
    sdk = markThemeReadGuarded(double(guard), guard);
    reads = ambientThemeReads;
  } else {
    const session = openDownloadThemeReads(transport, (more) => createAzHttpClient('https://contoso.crm.dynamics.com', { ...transport, ...more }));
    ({ sdk, themeReads: reads } = session.adopt(double(session.base)));
    if (!latch) {
      const open = reads.open;
      reads = { guarded: reads.guarded, open: (s, descriptor, work) => open(s, descriptor, (scope, child) => work(Object.create(scope, {
        seal: { value: async () => ({ ...(await scope.seal()), failedRead: null }) },
      }), child)) };
    }
  }
  return { sent, held, counts, result: downloadAppTheme({ sdk, appId: APP, themeRun: createAppThemeRun(reads) }) };
}
const FAILED_READ_CASES = [
  // [name, read, failing, failure, read again, explicit refuses]
  ['a definitions page held then rejected with a reset (the detached-page case)', SCRIPT_DEFS, SCRIPT_DEFS_2, 'rejected', false, true],
  ['a definitions read reset on every send', SCRIPT_DEFS, SCRIPT_DEFS, 'reset', false, true],
  ['a definitions read reset, then read again successfully', SCRIPT_DEFS, SCRIPT_DEFS, 'reset', true, true],
  ['a definitions read answered HTTP 400', SCRIPT_DEFS, SCRIPT_DEFS, 'status', false, true],
  ['a definitions read cancelled', SCRIPT_DEFS, SCRIPT_DEFS, 'cancelled', false, true],
  ['a definitions read cancelled, then read again successfully', SCRIPT_DEFS, SCRIPT_DEFS, 'cancelled', true, true],
  ['the logo lookup reset on every send (optional)', SCRIPT_LOGO, SCRIPT_LOGO, 'reset', false, false],
  ['the logo lookup reset, then read again successfully', SCRIPT_LOGO, SCRIPT_LOGO, 'reset', true, false],
  ['the theme content read cancelled (optional)', SCRIPT_CONTENT, SCRIPT_CONTENT, 'cancelled', false, false],
];
for (const route of ['ambient', 'explicit']) {
  test(`download (${route}): a required read that failed refuses the capture, whatever is read after it; an optional one does not`, async () => {
    for (const [name, read, failing, failure, again, refuses] of FAILED_READ_CASES) {
      for (const order of ['before', 'after']) {
        const at = `${name}, settled ${order} the SDK answered`;
        const c = failedReadCapture(route, { read, failing, failure, again, order });
        if (order === 'after') {
          let settled = false;
          c.result.then(() => { settled = true; }, () => { settled = true; });
          for (let i = 0; i < 20 && c.held.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
          assert.equal(c.held.length, 1, `${at}: the failing send was held`);
          await new Promise((resolve) => setImmediate(resolve));
          assert.equal(settled, false, `${at}: no verdict while a read it started is held`);
          c.held[0]();
        }
        const expected = route === 'explicit' && refuses
          ? { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' } : { status: 'captured', theme: null, pendingPublish: true };
        assert.deepEqual(await c.result, expected, at);
        assert.equal(c.counts.failing, failure === 'reset' ? 6 : 1, `${at}: the failing read's sends (a reset is sent again by the client)`);
        assert.equal(c.counts.again, again ? 1 : 0, `${at}: the same read sent again after the failure`);
      }
    }
  });
}
test('download (explicit): with the failed read left out of its seal, a capture stands on a failed required read (the negative control)', async () => {
  for (const order of ['before', 'after']) {
    const c = failedReadCapture('explicit', { read: SCRIPT_DEFS, failing: SCRIPT_DEFS_2, failure: 'rejected', again: false, order, latch: false });
    if (order === 'after') {
      for (let i = 0; i < 20 && c.held.length === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
      c.held[0]();
    }
    assert.deepEqual(await c.result, { status: 'captured', theme: null, pendingPublish: true }, order);
  }
});

// Each logical read is judged once, as its one call of the client settles, and a required one that failed is never
// recovered. The SDK double runs `work(get)` — `get(url)` one call of the client, its failure caught and handed back —
// awaited ("before") or detached ("after", the failing answer held until the capture is waiting); the transport answers
// each URL from its queue (`held:` waits for its release, in `release` order). What is read after a failure does not
// matter: another page of the same query, an earlier request of the same query answering later, a full replay, or a strict
// logo read that fails on its own. A failure the client re-sends and recovers inside ONE call is no failure. A read refused
// at its admission was called, so it failed, though nothing was sent. An error the SDK passes on keeps its own code, as on
// the ambient route, whatever failed beside it (the test after this one).
// The operation's own strict logo lookup (app-theme.js webResourceByName), its query encoded as that module encodes it.
const LOGO_LOOKUP = `${SCRIPT_API}/webresourceset?$select=${encodeURIComponent('webresourceid,name,webresourcetype')}&$filter=${encodeURIComponent("name eq 'contoso_/images/logo.svg'")}`;
const DEFS_3 = `${SCRIPT_DEFS}&$skiptoken=3`;
const REMOVAL = { row: { state: 'removalPending', latestValue: VERSION } };
const LOGO_THEME = { row: { state: 'published', latestValue: VERSION }, pendingPublish: false,
  afterPublish: { source: 'app', exact: true, theme: { basePaletteColor: '#0f6cbd', logo: { webResourceName: 'contoso_/images/logo.svg' } } } };
const okBody = (url) => {
  if (url === SCRIPT_DEFS) return { value: [DEF_ROW] };
  if (url === SCRIPT_LOGO || url === LOGO_LOOKUP) return { value: [{ webresourceid: '44444444-4444-4444-8444-444444444444', name: 'contoso_/images/logo.svg', webresourcetype: 11 }] };
  return { value: [] };
};
function scriptedCapture(route, { answers, work, detach = false, info = REMOVAL }) {
  const queues = new Map(Object.entries(answers).map(([url, list]) => [url, [...list]]));
  const held = [];
  const sent = [];
  const answer = (kind, url) => {
    if (kind === 'ok') return Promise.resolve(sealJson(okBody(url)));
    if (kind === 'malformed') return Promise.resolve(sealJson({ wrong: [] }));
    if (kind === 'next') return Promise.resolve(sealJson({ value: [DEF_ROW], '@odata.nextLink': SCRIPT_DEFS_2 }));
    return SCRIPT_FAILURES[kind]();
  };
  const transport = {
    request: (req) => {
      sent.push(req.url);
      const queue = queues.get(req.url);
      const kind = queue && queue.length ? queue.shift() : 'ok';
      if (kind.startsWith('held:')) return new Promise((resolve) => held.push(resolve)).then(() => answer(kind.slice(5), req.url));
      return answer(kind, req.url);
    },
    getToken: () => 'scripted-test-token-0123456789',
    sleep: async () => {},
  };
  // The SDK's Dataverse client takes a path under the Web API, as the real one does (the strict logo lookup reads one).
  const double = (raw) => ({
    dataverse: { get: (url, options) => raw.get(url.startsWith('/') ? `${SCRIPT_API}${url}` : url, options) },
    withTransport(wrap) { return double(wrap(raw)); },
    async getAppTheme() {
      const done = work((url, options) => this.dataverse.get(url, options).catch((e) => e));
      if (!detach) await done;
      return info;
    },
  });
  let sdk;
  let reads;
  if (route === 'ambient') {
    const guard = guardAppThemeReads(createAzHttpClient('https://contoso.crm.dynamics.com', transport));
    sdk = markThemeReadGuarded(double(guard), guard);
    reads = ambientThemeReads;
  } else {
    const session = openDownloadThemeReads(transport, (more) => createAzHttpClient('https://contoso.crm.dynamics.com', { ...transport, ...more }));
    ({ sdk, themeReads: reads } = session.adopt(double(session.base)));
  }
  return { held, sent, result: downloadAppTheme({ sdk, appId: APP, themeRun: createAppThemeRun(reads) }) };
}
async function settle(c, { holds = 0, release = [] } = {}, at = '') {
  if (holds > 0) {
    let settled = false;
    c.result.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < 50 && c.held.length < holds; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(c.held.length, holds, `${at}: the held sends were asked for`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, `${at}: no verdict while a read it started is held`);
    for (const i of release) {
      c.held[i]();
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  return c.result;
}
const INCOMPLETE_RESULT = { status: 'refused', code: 'APP_THEME_READ_INCOMPLETE' };
const REMOVAL_CAPTURED = { status: 'captured', theme: null, pendingPublish: true };
const SCRIPTED_CASES = [
  // [name, (order, H) => { answers, work, info?, holds, release }, expected]
  ['another page of the same query read after a later page failed', (o, H) => ({
    answers: { [SCRIPT_DEFS]: ['next'], [SCRIPT_DEFS_2]: [`${H}rejected`], [DEFS_3]: ['ok'] },
    work: async (get) => { await get(SCRIPT_DEFS); await get(DEFS_3); },
  }), INCOMPLETE_RESULT],
  ['an earlier request of the same query answering after a later one failed', (o, H) => ({
    answers: { [SCRIPT_DEFS]: ['held:ok', `${H}rejected`] },
    work: (get) => { get(SCRIPT_DEFS); return get(SCRIPT_DEFS); },
    holds: o === 'after' ? 2 : 1, release: o === 'after' ? [1, 0] : [0],
  }), INCOMPLETE_RESULT],
  ['a later page answered HTTP 400, then the whole read replayed successfully', (o, H) => ({
    answers: { [SCRIPT_DEFS]: ['next', 'next'], [SCRIPT_DEFS_2]: [`${H}status`, 'ok'] },
    work: async (get) => { await get(SCRIPT_DEFS); await get(SCRIPT_DEFS); },
  }), INCOMPLETE_RESULT],
  ['a swallowed cancellation, then the logo found', (o, H) => ({
    answers: { [SCRIPT_DEFS]: [`${H}cancelled`] },
    work: (get) => get(SCRIPT_DEFS), info: LOGO_THEME,
  }), INCOMPLETE_RESULT],
  ['a required read refused at its admission (two Accept headers), its refusal swallowed: nothing sent', () => ({
    answers: {}, holds: 0, sends: 0,
    work: (get) => get(SCRIPT_DEFS, { headers: { Accept: 'application/json', accept: 'application/xml' } }),
  }), INCOMPLETE_RESULT],
  ['a reset the client re-sends and recovers inside one call', (o, H) => ({
    answers: { [SCRIPT_DEFS]: [`${H}reset`, 'ok'] },
    work: (get) => get(SCRIPT_DEFS),
  }), REMOVAL_CAPTURED],
];
test('download (explicit): a required read that failed is never recovered by what is read after it; a retry inside one call is no failure', async () => {
  for (const [name, make, expected] of SCRIPTED_CASES) {
    for (const order of ['before', 'after']) {
      const at = `${name}, settled ${order} the SDK answered`;
      const script = make(order, order === 'after' ? 'held:' : '');
      const holds = script.holds !== undefined ? script.holds : (order === 'after' ? 1 : 0);
      const release = script.release || (holds ? [0] : []);
      const c = scriptedCapture('explicit', { ...script, detach: order === 'after' });
      assert.deepEqual(await settle(c, { holds, release }, at), expected, at);
      if (script.sends !== undefined) assert.equal(c.sent.length, script.sends, `${at}: sends`);
    }
  }
});
// An error that propagates out of the capture gives what it gave on the ambient route — its own code — whatever failed
// beside it: the latch is not consulted and no error is compared with a failed read. (A swallowed required failure followed
// by another error was once refused APP_THEME_READ_INCOMPLETE; it keeps the propagated code now, a refusal either way.)
test('download: an error that propagates out of the capture keeps its own code on both routes, whatever failed beside it', async () => {
  const sdkError = (code, statusCode) => Object.assign(new Error(`the SDK's ${code}`), { code, ...(statusCode ? { statusCode } : {}) });
  const cases = [
    // [name, script, the code (when fixed), held sends]
    ['a reset passed on', { answers: { [SCRIPT_DEFS]: ['rejected'] }, work: async (get) => { throw await get(SCRIPT_DEFS); } }],
    ['an HTTP 400 passed on as the SDK words it', { answers: { [SCRIPT_DEFS]: ['status'] }, work: async (get) => { await get(SCRIPT_DEFS); throw sdkError('CONNECTION_ERROR', 400); } }, 'CONNECTION_ERROR'],
    ['a failure swallowed, then another required read\'s passed on', { answers: { [SCRIPT_DEFS]: ['rejected'], [DEFS_3]: ['rejected'] }, work: async (get) => { await get(SCRIPT_DEFS); throw await get(DEFS_3); } }],
    ['a failure swallowed, then an error of the SDK\'s own', { answers: { [SCRIPT_DEFS]: ['rejected'] }, work: async (get) => { await get(SCRIPT_DEFS); throw sdkError('APP_NOT_FOUND'); } }, 'APP_NOT_FOUND'],
    ['a required 400 swallowed, then an optional read\'s 400 passed on', { answers: { [SCRIPT_DEFS]: ['status'], [SCRIPT_CONTENT]: ['status'] }, work: async (get) => { await get(SCRIPT_DEFS); await get(SCRIPT_CONTENT); throw sdkError('CONNECTION_ERROR', 400); } }, 'CONNECTION_ERROR'],
    ['a required read left in flight, then an unrelated 400 thrown before it settles', { answers: { [SCRIPT_DEFS]: ['held:status'] }, work: async (get) => { get(SCRIPT_DEFS); throw sdkError('CONNECTION_ERROR', 400); } }, 'CONNECTION_ERROR', 1],
    ['one abort reason for two reads: the required one swallowed, the optional one passed on', { answers: { [SCRIPT_DEFS]: ['sharedAbort'], [SCRIPT_CONTENT]: ['sharedAbort'] }, work: async (get) => { await get(SCRIPT_DEFS); throw await get(SCRIPT_CONTENT); } }],
    ['a rejection that is not an Error, passed on as the SDK wraps it', { answers: { [SCRIPT_DEFS]: ['string'] }, work: async (get) => { const cause = await get(SCRIPT_DEFS); throw Object.assign(sdkError('CONNECTION_ERROR'), { cause }); } }, 'CONNECTION_ERROR'],
    ['a reset passed on under eight wrappers', { answers: { [SCRIPT_DEFS]: ['rejected'] }, work: async (get) => { let e = await get(SCRIPT_DEFS); for (let i = 0; i < 8; i += 1) e = Object.assign(sdkError('SDK_WRAPPED'), { cause: e }); throw e; } }, 'SDK_WRAPPED'],
    ['two required failures passed on together', { answers: { [SCRIPT_DEFS]: ['rejected'], [DEFS_3]: ['rejected'] }, work: async (get) => { const both = [await get(SCRIPT_DEFS), await get(DEFS_3)]; throw Object.assign(new AggregateError(both, 'both failed'), { code: 'BOTH_FAILED' }); } }, 'BOTH_FAILED'],
    ['a definitions read left in flight, the SDK throws its own code, then the read answers malformed', { answers: { [SCRIPT_DEFS]: ['held:malformed'] }, work: async (get) => { get(SCRIPT_DEFS); throw sdkError('APP_NOT_FOUND'); } }, 'APP_NOT_FOUND', 1],
    ['a definitions read left in flight, the SDK answers the "no theme" sentinel, then the read answers malformed', { answers: { [SCRIPT_DEFS]: ['held:malformed'] }, work: (get) => { get(SCRIPT_DEFS); }, info: { row: { state: 'published', latestValue: '""' } } }, 'APP_THEME_UNREPRESENTABLE', 1],
    ['a swallowed cancellation, then the strict logo read fails on its own', { answers: { [SCRIPT_DEFS]: ['cancelled'], [LOGO_LOOKUP]: ['rejected'] }, work: (get) => get(SCRIPT_DEFS), info: LOGO_THEME }],
  ];
  const run = async (route, script, holds) => {
    const c = scriptedCapture(route, script);
    for (let i = 0; i < 50 && c.held.length < (holds || 0); i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(c.held.length, holds || 0, `${route}: the held sends were asked for`);
    c.held.forEach((release) => release());
    return c.result;
  };
  for (const [name, script, code, holds] of cases) {
    const ambient = await run('ambient', script, holds);
    assert.equal(ambient.status, 'refused', name);
    assert.notEqual(ambient.code, 'APP_THEME_READ_INCOMPLETE', `${name}: the ambient route passes the code on`);
    if (code) assert.equal(ambient.code, code, name);
    assert.deepEqual(await run('explicit', script, holds), ambient, name);
  }
});

// The invariant itself, over a port whose seal answers the latch as given: {latch set, clear} x {the SDK answers a
// capturable theme (with a logo or without), the SDK throws code X} -> {INCOMPLETE, captured, X, X}.
test('download: the latch only turns a would-be capture into APP_THEME_READ_INCOMPLETE; it never changes the code of a refusal', async () => {
  const LOGO_ROW = { webresourceid: '44444444-4444-4444-8444-444444444444', name: 'contoso_/images/logo.svg', webresourcetype: 11 };
  const latches = [
    ['a failed required read', { operation: 'definition lookup', failure: 'answered HTTP 400', count: 1 }],
    ['a required read refused before it was sent', { operation: 'publisher lookup', failure: 'got no complete answer', count: 1 }],
    ['clear', null],
  ];
  const bodies = [
    ['a theme with no logo', () => REMOVAL, REMOVAL_CAPTURED],
    ['a theme with its logo', () => LOGO_THEME, null],
    ['the SDK throws', () => { throw Object.assign(new Error('the SDK\'s X'), { code: 'SOME_SDK_CODE' }); }, { status: 'refused', code: 'SOME_SDK_CODE' }],
  ];
  for (const [latch, failedRead] of latches) {
    for (const [body, answer, captured] of bodies) {
      const sealed = Object.freeze({ writes: 0, reads: 0, incomplete: null, failedRead });
      const scope = { ...sealed, definitions: { get: () => undefined, has: () => false }, join: async () => {}, seal: async () => sealed };
      const sdk = { dataverse: { get: async () => ({ status: 200, body: { value: [LOGO_ROW] } }) }, async getAppTheme() { return answer(); } };
      const reads = { guarded: (s) => s === sdk, open: (s, _descriptor, work) => work(scope, s) };
      const result = await downloadAppTheme({ sdk, appId: APP, themeRun: createAppThemeRun(reads) });
      const at = `${latch} x ${body}`;
      if (captured && captured.status === 'refused') assert.deepEqual(result, captured, `${at}: the refusal keeps its code`);
      else if (failedRead) assert.deepEqual(result, INCOMPLETE_RESULT, at);
      else assert.equal(result.status, 'captured', at);
      if (!failedRead && captured) assert.deepEqual(result, captured, at);
    }
  }
});
test('download outcome: a strict download refuses before output; --allow-lossy-download leaves the field out and names the loss', () => {
  const theme = { basePaletteColor: '#0F6CBD', logo: { webResourceName: 'contoso_/images/logo.svg' } };
  const logo = { webResourceName: 'contoso_/images/logo.svg', webResourceType: 11 };
  assert.deepEqual(appThemeDownloadOutcome({ status: 'captured', theme, pendingPublish: false, logo }),
    { write: true, theme, pendingPublish: false, logo: { ...logo, external: true } }, 'the logo is exported as an external binary, never owned');
  assert.deepEqual(appThemeDownloadOutcome({ status: 'captured', theme: null, pendingPublish: true }), { write: true, theme: null, pendingPublish: true });
  for (const allowLossy of [false, true]) assert.deepEqual(appThemeDownloadOutcome({ status: 'omitted' }, { allowLossy }), { write: false });
  for (const code of ['APP_THEME_UNREPRESENTABLE', 'APP_THEME_LOGO_UNAVAILABLE', 'APP_THEME_LOGO_INVALID', 'APP_THEME_READ_INCOMPLETE']) {
    const strict = appThemeDownloadOutcome({ status: 'refused', code });
    assert.equal(strict.write, false);
    assert.equal(strict.warning, undefined);
    assert.match(strict.error, new RegExp(`${code}.*--allow-lossy-download`));
    const lossy = appThemeDownloadOutcome({ status: 'refused', code }, { allowLossy: true });
    assert.equal(lossy.write, false);
    assert.equal(lossy.error, undefined);
    assert.match(lossy.warning, new RegExp(`LEFT OUT \\(${code}\\)`));
  }
  // A code that could carry words is never echoed.
  assert.match(appThemeDownloadOutcome({ status: 'refused', code: 'https://x y' }).error, /APP_THEME_FAILED/);
});

test('the build-level failure carries the result and is never retried', () => {
  const result = { saved: [KEY], unchanged: [], pendingPublish: [], refused: [], unknown: [{ key: KEY, code: 'APP_THEME_READ_INCOMPLETE', afterWrite: true }], managedBindings: [] };
  const error = appThemeIncomplete(result);
  assert.equal(error.code, 'APP_THEME_INCOMPLETE');
  assert.equal(error.recoverable, false);
  assert.equal(error.transient, false);
  assert.equal(error.retry, RETRY.NEVER);
  assert.equal(error.appTheme, result);
  assert.match(error.message, /APP_THEME_READ_INCOMPLETE.*What was saved is kept/);
});
