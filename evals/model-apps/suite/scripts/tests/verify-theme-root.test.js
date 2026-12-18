'use strict'; // @test area=build layer=root kind=behaviour
// The inline verify's app theme check after a build, on the engine route the command line takes. The
// app is built into the stateful fake organisation, its theme put in place as another maker's tools leave it (helpers/app-theme-seed.js)
// with the theme's two records members of the app's solution, and the build's own `--verify` reader (build-model-app.js
// inlineVerifyReader, over what the build host makes: the provision SDK and verify's isolated reader on the run's one
// client) checks the spec's theme. Every request the check sends is logged in order — `METHOD /path?query STATUS`, the query decoded
// and ids named by their rows (helpers/reach-ids.js) — so a read added, dropped, repeated or reordered fails.
// The fake does not model `solutioncomponentdefinitions` (each environment numbers its own component types), so the one read of it the
// theme's membership proof makes, for appsetting, is answered here with a placeholder type number.
// https://learn.microsoft.com/en-us/power-apps/maker/model-driven-apps/modern-theme-overrides
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { workspaceParent } = require('../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');
const { seedAppTheme, THEME_IDS } = require('./helpers/app-theme-seed.js');
const { seededNames, named } = require('./helpers/reach-ids.js');
const { TOKEN } = require('./helpers/reach-cli.js');
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { isolatedReaderFor } = require('../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { inlineVerifyReader } = require('../../../../../plugins/model-apps/scripts/build-model-app.js');
const { witness, noDryCreate, noRootReads } = require('./helpers/build-root-witness.js');
const { makers: PRODUCTION_MAKERS } = require('../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { engineBuildDeps } = require('../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
const { createPublicationBarrier } = require('../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { ensureAppThemeMembership } = require('../../../../../plugins/model-apps/engine/features/app/app-theme.js');

const APP = 'contoso_kitchensink';
const SOLUTION = 'ContosoReach';
// The theme the seed's web resource holds, as a spec states it.
const THEME = { basePaletteColor: '#0F6CBD', appHeader: { background: '#112233', foreground: '#FFFFFF' } };
const BUILT = {
  schemaVersion: 2,
  minimumPluginVersion: '2.13.0',
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Reach', publisherPrefix: 'contoso' },
  app: { name: 'Reach', uniqueName: APP },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
};
const SPEC = { ...BUILT, app: { ...BUILT.app, theme: THEME } };
const APPSETTING_TYPE = 10049;
const WEB_RESOURCE_TYPE = 61;

const json = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

// BUILT built into a fresh organisation, its theme seeded and in the solution. `request` is the transport every client of the case
// sends through, logging each request as it is answered.
async function builtWithTheme() {
  const root = makeTempDir('ma-verify-theme-root-');
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, root);
  const build = await harness.build(BUILT, { verify: false });
  assert.equal(build.result.ok, true, `the build failed: ${build.stderr}`);
  seedAppTheme(org);
  const [solution] = org.find('solutions', (row) => row.uniquename === SOLUTION);
  org.seedRow('solutioncomponents', { _solutionid_value: solution.solutionid, objectid: THEME_IDS.theme, componenttype: WEB_RESOURCE_TYPE, rootcomponentbehavior: null });
  org.seedRow('solutioncomponents', { _solutionid_value: solution.solutionid, objectid: THEME_IDS.row, componenttype: APPSETTING_TYPE, rootcomponentbehavior: null });
  const names = seededNames(org, {
    ...Object.fromEntries(Object.entries(THEME_IDS).map(([key, id]) => [`theme ${key}`, id])),
    'appmodules "Reach" idunique': org.find('appmodules', (row) => row.uniquename === APP)[0].appmoduleidunique,
  });
  const log = [];
  // `fault(url)`, when a case sets one, answers a request in place of the organisation (a read the service fails, say).
  const env = { root, org, harness, log, fault: null };
  env.request = async (req) => {
    const url = new URL(req.url);
    const entry = { line: named(names, `${req.method} ${url.pathname.replace(/^\/api\/data\/v9\.\d+/, '')}${decodeURIComponent(url.search)}`), status: null, headers: req.headers || {} };
    log.push(entry);
    const answer = (env.fault && env.fault(url)) || (req.method === 'GET' && url.pathname.endsWith('/solutioncomponentdefinitions') && url.searchParams.get('$filter') === "primaryentityname eq 'appsetting'"
      ? json({ value: [{ solutioncomponenttype: APPSETTING_TYPE, primaryentityname: 'appsetting' }] })
      : await org.request(req));
    entry.status = answer.statusCode;
    return answer;
  };
  return env;
}

// What the check sent, in order (each request's line and the headers it carried), and what it answered; the environment holds what it
// held before (a verify writes nothing).
async function observed(env, work) {
  const before = env.org.contents();
  const from = env.log.length;
  const states = await work();
  assert.deepEqual(env.org.unexpected, []);
  assert.deepEqual(env.org.contents(), before);
  return { states: states.map((s) => [s.key, s.ok, s.state]), codes: states.map((s) => s.code), trace: env.log.slice(from).map((entry) => `${entry.line} ${entry.status}`), headers: env.log.slice(from).map((entry) => sentHeaders(entry.headers)) };
}

// The headers a request carries, as sorted `name: value` pairs, without its credential and the connection's own (`host`, `connection`):
// today's route sends here through an in-process transport, the engine route through a loopback socket, which adds those two.
const WIRE_ONLY = Object.freeze(['authorization', 'host', 'connection']);
const sentHeaders = (headers) => Object.entries(headers).filter(([name]) => !WIRE_ONLY.includes(name.toLowerCase()))
  .map(([name, value]) => `${name.toLowerCase()}: ${value}`).sort().join('; ');

// Today's inline verify of the theme: build-model-app.js inlineVerifyReader over the two members of the ambient host's make that
// the theme check reads through, the provision SDK (the app's id) and verify's isolated reader on the same client.
async function todaysThemeCheck(env) {
  const client = createAzHttpClient(env.org.origin, { getToken: () => TOKEN, request: env.request, sleep: async () => {} });
  const provisionSdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(fs.mkdtempSync(path.join(env.root, 'provision-'))), instanceUrl: env.org.origin, httpClient: client });
  await provisionSdk.initWorkspace();
  const made = { provisionSdk, isolatedReader: isolatedReaderFor(env.org.origin, { httpClient: client }) };
  return observed(env, () => inlineVerifyReader(made, SPEC, { workspaceDir: env.harness.workspaceDir }).appTheme(SPEC));
}

// The theme check's reads on today's route, in order: the app's id, then inside the theme read scope the app, the two setting
// definitions, the app's setting rows (saved and published), the settings as the platform resolves them and the theme web resource
// they name; a match goes on to prove the theme's two records are members of the app's solution.
const get = (where) => `GET ${where} 200`;
const BOTH = '_settingdefinitionid_value eq <theme themeDefinition> or _settingdefinitionid_value eq <theme headerDefinition>';
const APP_SETTINGS = (which) => [
  get(`/appsettings?$select=appsettingid,value,_settingdefinitionid_value&$filter=_parentappmoduleid_value eq <appmodules "Reach"> and (${which})`),
  get(`/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appsettingid,value,componentstate,_settingdefinitionid_value&$filter=_parentappmoduleid_value eq <appmodules "Reach"> and (${which})`),
];
const THEME_FILE = "name eq 'contoso_/apptheme/0123456789abcdef.xml'";
const TODAYS_THEME_READS = Object.freeze([
  get("/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName"),
  get(`/appmodules?$select=appmoduleid&$filter=uniquename eq '${APP}'&$top=1`),
  get('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,uniquename,name&$filter=appmoduleid eq <appmodules "Reach">'),
  get("/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=uniquename eq 'CustomThemeDefinition' or uniquename eq 'OverrideAppHeaderColor'"),
  ...APP_SETTINGS(BOTH),
  get(`/RetrieveSetting(SettingName='CustomThemeDefinition',AppUniqueName='${APP}')`),
  get("/RetrieveSetting(SettingName='CustomThemeDefinition')"),
  get(`/webresourceset?$select=webresourceid,name,webresourcetype,content&$filter=${THEME_FILE}`),
  get(`/RetrieveSetting(SettingName='OverrideAppHeaderColor',AppUniqueName='${APP}')`),
  get(`/webresourceset?$select=webresourceid,name,webresourcetype&$filter=${THEME_FILE}`),
  get("/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=uniquename eq 'CustomThemeDefinition'"),
  ...APP_SETTINGS('_settingdefinitionid_value eq <theme themeDefinition>'),
  get(`/solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged&$expand=publisherid($select=publisherid,uniquename,customizationprefix,customizationoptionvalueprefix)&$filter=uniquename eq '${SOLUTION}'`),
  get("/solutioncomponentdefinitions?$select=solutioncomponenttype,primaryentityname&$filter=primaryentityname eq 'appsetting'"),
  get(`/solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq <solutions "${SOLUTION}"> and (objectid eq <theme theme> or objectid eq <theme row>)`),
]);
const TODAYS_VERDICT = Object.freeze([['app.theme', true, 'live']]);
// What each of those reads carries: the OData headers, and a strongly consistent read of the app table's metadata first.
const ODATA = 'accept: application/json; odata-maxversion: 4.0; odata-version: 4.0';
const TODAYS_THEME_HEADERS = Object.freeze(TODAYS_THEME_READS.map((_, i) => (i === 0 ? 'accept: application/json; consistency: Strong; odata-maxversion: 4.0; odata-version: 4.0' : ODATA)));

test('today\'s inline verify after a build checks the theme with these reads, each once and in this order, and finds it live', async () => {
  const env = await builtWithTheme();
  const { states, trace, headers } = await todaysThemeCheck(env);
  assert.deepEqual(trace, TODAYS_THEME_READS);
  assert.deepEqual(headers, TODAYS_THEME_HEADERS);
  assert.deepEqual(states, TODAYS_VERDICT);
});

// The engine route's inline verify of the theme, over a production-composed build root (the witness host) whose loopback Dataverse
// is the same organisation: the lease's readers are the production readers part's isolated reader (verify-model-app.js
// isolatedReaderFor over the lease's own client) and a page backend that reads nothing; its theme maker is production's. An attempt
// lease opens the root's 'provision' theme run first, as a build's theme work does. The verify is engine-build-deps.js `verify`,
// whose post lease hands the inline verify reader its readers, as build-model-app.js `verifyOver` does. The ambient theme run's
// lookup and the ambient theme decorator are counted and fail, so a verify that reaches for either is seen. Every request the
// isolated reader's own client is asked to send is noted (`senders`). `build(run, lease)` runs in that attempt lease over the run it
// opened, as the build's theme work would; `alsoOver(lease, handed)` runs after the check, in the lease; `after(w, kept)` once the
// lease has ended, before the root does. `reopened` is the root's 'provision' run as a later attempt lease opens it.
async function engineThemeCheck(env, t, { build, alsoOver, after } = {}) {
  const owner = require('../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  let ambient = 0;
  t.mock.method(owner, 'ambientThemeRunFor', () => { ambient += 1; throw new Error('the ambient theme run was looked up'); });
  t.mock.method(owner, 'guardAppThemeReads', () => { ambient += 1; throw new Error('the ambient theme decorator was installed'); });
  const senders = [];
  const noted = (client) => new Proxy(Object.create(null), {
    get: (_, key) => (typeof client[key] === 'function' ? (...args) => { senders.push(`${String(key).toUpperCase()} ${args[0]}`); return Reflect.apply(client[key], client, args); } : client[key]),
    has: (_, key) => key in client,
  });
  const readers = {
    isolatedReader: (client, origin) => isolatedReaderFor(origin, { httpClient: noted(client) }),
    genpage: async () => Object.freeze({ dispose: async () => ({ removed: true }) }),
    dryCreate: noDryCreate, ...noRootReads,
  };
  const themeInputs = [];
  const makers = { theme: (given) => { themeInputs.push(given); return PRODUCTION_MAKERS.theme(given); } };
  const serverAnswer = async (s) => {
    const answer = await env.request({ url: `${env.org.origin}${s.url}`, method: s.method, headers: s.headers, body: s.body.length ? s.body.toString('utf8') : undefined });
    // The loopback server writes the type and length itself.
    const headers = Object.fromEntries(Object.entries(answer.headers || {}).filter(([k]) => !['content-length', 'content-type'].includes(k.toLowerCase())));
    return { status: answer.statusCode, headers, body: answer.body };
  };
  const w = await witness({ readers, makers, serverAnswer, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    assert.equal(w.error, null);
    const learned = await w.built.withAttempt('attempt', async (lease) => {
      const run = themeInputs.at(-1).openNamed('provision');
      if (build) await build(run, lease);
      return run;
    });
    let kept;
    const answered = [];
    const deps = engineBuildDeps(w.built, async () => assert.fail('the verify must not run a build'), {
      opts: { checkCollisions: false }, disposed: () => {},
      verifyOver: async (s, lease, genpage, _verifyOpts, { isolateOnly, ...handed }) => {
        kept = handed.themeRunFor;
        const themeRunFor = kept && ((sdk) => { const run = kept(sdk); answered.push(run); return run; });
        const seen = await observed(env, () => isolateOnly(inlineVerifyReader(lease, s, { genpage, workspaceDir: w.workspaceDir, ...handed, themeRunFor })).appTheme(s));
        return { ...seen, also: alsoOver ? await alsoOver(lease, handed) : undefined };
      },
    });
    const result = await deps.verify(SPEC, { strict: true });
    const later = after ? await after(w, kept) : undefined;
    const reopened = await w.built.withAttempt('attempt', async () => themeInputs.at(-1).openNamed('provision'));
    return { ...result, ambient, kept, learned, answered, senders, later, reopened };
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
}

test('after a build on the engine route the inline verify reads the theme with a verification state of its own: its GETs equal today\'s, and the ambient run is never looked up', async (t) => {
  const env = await builtWithTheme();
  const { states, trace, headers, ambient, learned, answered, senders, reopened } = await engineThemeCheck(env, t);
  assert.deepEqual(trace, TODAYS_THEME_READS);
  assert.deepEqual(headers, TODAYS_THEME_HEADERS);
  assert.deepEqual(states, TODAYS_VERDICT);
  assert.equal(ambient, 0, 'the ambient theme run was looked up, or its decorator installed');
  assert.equal(answered.length, 1);
  assert.notEqual(answered[0], learned, 'the verify was handed the run the attempt learned in, not a fresh verification state');
  assert.equal(reopened, learned, 'the verify cleared or replaced the root\'s own \'provision\' run');
  // The app's id is read on the provision SDK; every read of the theme scope goes through the verify's own GET-only reader.
  assert.deepEqual(senders.map((line) => line.split(' ')[0]), Array(TODAYS_THEME_READS.length - 2).fill('GET'));
});

// What the build's apply leaves on the root's 'provision' run when it has proved the theme's two records members of the solution
// (engine/features/app/app-theme.js ensureAppThemeMembership, the producer itself, read-only here since the seed already added them):
// the proven membership and the setting's component type. `then(env, run, appId)` runs after the proof, before the verify.
const appIdOf = (env) => env.org.find('appmodules', (row) => row.uniquename === APP)[0].appmoduleid;
const provedByBuild = (env, then = () => {}) => async (run, lease) => {
  const appId = appIdOf(env);
  const proof = await run.reads.open(lease.provisionSdk, { appId }, (_scope, sdk) => ensureAppThemeMembership({ sdk, themeRun: run, solution: SOLUTION }, appId, 'contoso_/apptheme/0123456789abcdef.xml'));
  assert.deepEqual(proof, { proven: true, missing: [], added: 0 });
  assert.deepEqual([run.members.size, run.settingType], [1, APPSETTING_TYPE], 'the build\'s proof was not recorded on its run');
  then(env, run, appId);
};
const MEMBERSHIP_READS = TODAYS_THEME_READS.slice(-3);
const membershipRemoved = (env) => {
  const rows = env.org.rowsOf('solutioncomponents');
  const [id] = [...rows].find(([, row]) => row.data.objectid === THEME_IDS.theme);
  rows.delete(id);
};
const membershipFails = (env) => {
  env.fault = (url) => (url.pathname.endsWith('/solutioncomponents') ? { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'not permitted' } }) } : null);
};

// A membership the build proved is proved again by the verify, with today's three ordered reads (the solution and its publisher, the
// setting's component type, the solution's components): the verify's theme state is its own, made fresh for its post lease, so the
// build's proof and its component type are not carried into it, and the root's run keeps both. A verify that trusted the build's
// proof would find a theme live whose records another maker has taken out of the solution since.
test('the inline verify re-proves the theme\'s membership the build proved, with today\'s three reads, and leaves the build\'s run as it was', async (t) => {
  const env = await builtWithTheme();
  const { states, trace, headers, learned, answered, reopened, senders, later } = await engineThemeCheck(env, t, { build: provedByBuild(env),
    after: (w) => w.built.withAttempt('post', async (lease) => lease.themeRunFor(lease.provisionSdk)) });
  assert.deepEqual(trace, TODAYS_THEME_READS);
  assert.deepEqual(trace.slice(-3), MEMBERSHIP_READS);
  assert.deepEqual(headers, TODAYS_THEME_HEADERS);
  assert.deepEqual(states, TODAYS_VERDICT);
  assert.notEqual(answered[0], learned);
  assert.notEqual(later, answered[0], 'a later post lease was handed the earlier verify\'s state');
  assert.notEqual(later, learned);
  assert.equal(reopened, learned);
  assert.deepEqual([learned.members.size, learned.settingType], [1, APPSETTING_TYPE], 'the verify cleared what the build proved on its own run');
  assert.deepEqual(senders.map((line) => line.split(' ')[0]), Array(TODAYS_THEME_READS.length - 2).fill('GET'));
});

test('a membership taken out of the solution between the build\'s proof and the verify is a mismatch, and nothing repairs it', async (t) => {
  const env = await builtWithTheme();
  const { states, codes, trace, senders } = await engineThemeCheck(env, t, { build: provedByBuild(env, membershipRemoved) });
  assert.deepEqual(states, [['app.theme', false, 'mismatch']]);
  assert.deepEqual(codes, ['APP_THEME_MEMBERSHIP_MISSING']);
  assert.deepEqual(trace, TODAYS_THEME_READS, 'the membership was not read again, or a repair was sent');
  assert.deepEqual(senders.map((line) => line.split(' ')[0]), Array(TODAYS_THEME_READS.length - 2).fill('GET'));
});

test('a membership read the service fails during the verify leaves the theme unknown, after a build that proved it, and nothing repairs it', async (t) => {
  const env = await builtWithTheme();
  const { states, codes, trace } = await engineThemeCheck(env, t, { build: provedByBuild(env, membershipFails) });
  assert.deepEqual(states, [['app.theme', false, 'unknown']]);
  assert.deepEqual(codes, ['APP_THEME_READ_INCOMPLETE']);
  assert.deepEqual(trace, [...TODAYS_THEME_READS.slice(0, -1), TODAYS_THEME_READS.at(-1).replace(/ 200$/, ' 403')]);
});

// The build's fail-closed answer for an app whose theme set ended uncertain is kept by the verify's fresh state: a read that happens
// to match cannot settle a set whose outcome is not known, so the verify answers unknown without reading the theme at all. The app
// is marked as the apply's own uncertain path marks it, on the root's run.
test('a theme set the build left uncertain stays unknown in the verify, which reads nothing of the theme', async (t) => {
  const env = await builtWithTheme();
  const { states, codes, trace, senders, learned } = await engineThemeCheck(env, t, { build: provedByBuild(env, (_env, run, appId) => run.unknown.add(appId.toLowerCase())) });
  assert.deepEqual(states, [['app.theme', false, 'unknown']]);
  assert.deepEqual(codes, ['create-outcome-unknown']);
  assert.deepEqual(trace, TODAYS_THEME_READS.slice(0, 2), 'only the app\'s id is read');
  assert.deepEqual(senders, []);
  assert.deepEqual([...learned.unknown], [appIdOf(env).toLowerCase()], 'the verify cleared the build\'s uncertain set');
});

test('the verify\'s theme run answers only the lease\'s live theme readers: a disposed, foreign or copied one is refused, a write is never sent, and a kept selector refuses with the lease', async (t) => {
  const env = await builtWithTheme();
  const APP_ID = '00000000-0000-0000-0000-0000000000a1';
  const codeOf = (fn) => { try { fn(); return 'answered'; } catch (error) { return error.code; } };
  let earlier;
  let earlierLive;
  const settled = (promise) => promise.then(() => 'sent', (error) => error.code || error.message);
  const alsoOver = async (lease, { themeRunFor }) => {
    const [one, two, plain] = [await lease.isolatedReader({ themeReads: true }), await lease.isolatedReader({ themeReads: true }), await lease.isolatedReader()];
    // Never disposed by the verify: still admitted when its lease ends, so only the lease it was handed by may answer it.
    earlierLive = (await lease.isolatedReader({ themeReads: true })).sdk;
    const run = themeRunFor(one.sdk);
    const out = { same: themeRunFor(two.sdk) === run, plain: codeOf(() => themeRunFor(plain.sdk)), copy: codeOf(() => themeRunFor({ ...one.sdk })) };
    let saved;
    const sent = env.log.length;
    out.write = await run.reads.open(one.sdk, { appId: APP_ID }, async (_scope, sdk) => { saved = sdk.dataverse.get; return settled(sdk.dataverse.post('/$batch', {})); });
    out.writeSent = env.log.length - sent;
    one.dispose();
    out.disposed = codeOf(() => themeRunFor(one.sdk));
    out.savedOpen = await settled(Promise.resolve().then(() => run.reads.open(one.sdk, { appId: APP_ID }, async () => assert.fail('work ran on a disposed reader'))));
    const before = env.log.length;
    out.savedGet = await settled(Promise.resolve().then(() => saved('/WhoAmI')));
    out.deadSent = env.log.length - before;
    out.other = await run.reads.open(two.sdk, { appId: APP_ID }, async (_scope, sdk) => (await sdk.dataverse.get('/WhoAmI')).status);
    two.dispose();
    plain.dispose();
    earlier = two.sdk;
    // Not awaited: the task outlives the work, so it runs while the lease drains.
    lease.task('drain', async () => { await new Promise((resolve) => setTimeout(resolve, 30)); out.drained = codeOf(() => themeRunFor(lease.provisionSdk)); });
    return out;
  };
  const after = async (w, kept) => {
    const ended = { retained: codeOf(() => kept(null)) };
    ended.during = await w.built.withAttempt('post', async (lease) => [codeOf(() => kept(null)), codeOf(() => lease.themeRunFor(earlier)), codeOf(() => lease.themeRunFor(earlierLive))]);
    return ended;
  };
  const { also, later, ambient, kept } = await engineThemeCheck(env, t, { alsoOver, after });
  // The reader's own GET-only client refuses the write before it is sent; the disposed reader's SDK refuses a saved method itself.
  assert.deepEqual(also, {
    same: true, plain: 'APP_THEME_READ_INCOMPLETE', copy: 'APP_THEME_READ_INCOMPLETE', write: 'CONNECTION_ERROR', writeSent: 0,
    disposed: 'APP_THEME_READ_INCOMPLETE', savedOpen: 'APP_THEME_READ_INCOMPLETE', savedGet: 'SESSION_DISPOSED', deadSent: 0, other: 200,
    drained: 'lease-finishing',
  });
  assert.deepEqual(later, { retained: 'lease-finished', during: ['lease-finished', 'APP_THEME_READ_INCOMPLETE', 'APP_THEME_READ_INCOMPLETE'] });
  assert.equal(codeOf(() => kept(null)), 'WRITE_ROOT_CLOSED');
  assert.equal(ambient, 0);
});

// The verify's selectors are the post lease's alone: a pre lease (the changed-only flow's identity read) and an attempt lease (the
// build) carry neither the theme run selector nor the translation export reader, even on a root that reserved the export role, and an
// isolated reader opened there for theme reads is admitted to no theme run: the root's 'provision' run refuses it before any work.
test('a pre lease and an attempt lease carry neither a theme run selector nor a translation export reader, and admit no theme reader', async () => {
  const themeInputs = [];
  const makers = { theme: (given) => { themeInputs.push(given); return PRODUCTION_MAKERS.theme(given); } };
  const readers = {
    isolatedReader: (client, origin) => isolatedReaderFor(origin, { httpClient: client }),
    genpage: async () => Object.freeze({ dispose: async () => ({ removed: true }) }),
    dryCreate: noDryCreate, ...noRootReads,
  };
  const w = await witness({ readers, makers, roles: { translationExport: true }, writeRootExtra: { barrier: createPublicationBarrier() } });
  try {
    assert.equal(w.error, null);
    const seen = {};
    for (const kind of ['pre', 'attempt']) {
      seen[kind] = await w.built.withAttempt(kind, async (lease) => {
        const reader = await lease.isolatedReader({ themeReads: true });
        const opened = await themeInputs.at(-1).openNamed('provision').reads.open(reader.sdk, { appId: '00000000-0000-0000-0000-0000000000a1' }, async () => 'read')
          .then((value) => value, (error) => error.code);
        await reader.dispose();
        return [lease.themeRunFor, lease.translationExport, opened];
      });
    }
    assert.deepEqual(seen, { pre: [undefined, undefined, 'APP_THEME_READ_INCOMPLETE'], attempt: [undefined, undefined, 'APP_THEME_READ_INCOMPLETE'] });
    const post = await w.built.withAttempt('post', async (lease) => [typeof lease.themeRunFor, typeof lease.translationExport]);
    assert.deepEqual(post, ['function', 'function'], 'the post lease of the same root still carries both');
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});

// The throwaway folders verify's isolated reader makes, in the order they are made: host/temp-workspace.js names each
// `<prefix><pid>-<random>` in the plugin's own temp folder, e.g. `verify-theme-4242-AbC123`. Only the verify's are kept, never the
// bases' or a harness's. `kindOf` is the prefix a folder was made with.
function throwawaysMade(t) {
  const made = [];
  const real = fs.mkdtempSync;
  t.mock.method(fs, 'mkdtempSync', (start, ...rest) => {
    const dir = real.call(fs, start, ...rest);
    if (path.basename(dir).startsWith('verify-')) made.push(dir);
    return dir;
  });
  return made;
}
const kindOf = (dir) => (/^(verify-(?:theme|dashboard)-)\d+-/.exec(path.basename(dir)) || [null, path.basename(dir)])[1];
const contentsOf = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

// The engine's themed post-read is named for what it is, as today's is, though the engine never asks the SDK for the ambient theme
// policy (the lease's theme read child judges its reads): the post lease's own themed reader gets a `verify-theme-` throwaway and a
// plain read a `verify-dashboard-` one, in the one plugin temp folder, with the same contents, each removed when it is disposed. The
// build's proved membership is read again by the verify, with today's reads.
test('on the engine route the themed post-read is made in a verify-theme- throwaway and a plain read in a verify-dashboard- one: one parent, the same contents, both removed, and the theme policy never made', async (t) => {
  const env = await builtWithTheme();
  const made = throwawaysMade(t);
  const alsoOver = async (lease) => {
    const opened = async (options) => {
      const from = made.length;
      const reader = await lease.isolatedReader(options);
      assert.equal(made.length, from + 1, 'one throwaway per reader');
      return { reader, dir: made[from], contents: contentsOf(made[from]) };
    };
    const themed = await opened({ themeReads: true });
    const plain = await opened();
    await themed.reader.dispose();
    await plain.reader.dispose();
    return { themed: themed.contents, plain: plain.contents, left: [themed.dir, plain.dir].filter((dir) => fs.existsSync(dir)) };
  };
  const { states, trace, ambient, also } = await engineThemeCheck(env, t, { build: provedByBuild(env), alsoOver });
  assert.deepEqual(states, TODAYS_VERDICT);
  assert.deepEqual(trace, TODAYS_THEME_READS, 'the verify did not prove the membership again with today\'s reads');
  assert.equal(ambient, 0, 'the ambient theme policy was made on the engine route');
  assert.deepEqual(made.map(kindOf), ['verify-theme-', 'verify-theme-', 'verify-dashboard-'], 'the verify\'s own themed read, then the two opened over its lease');
  assert.deepEqual([...new Set(made.map((dir) => path.dirname(dir)))], [workspaceParent()], 'every throwaway is in the plugin\'s own temp folder');
  assert.ok(also.themed.length > 0);
  assert.deepEqual(also.themed, also.plain, 'the themed throwaway holds what a plain one does');
  assert.deepEqual(also.left, []);
  assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), [], 'a throwaway was left behind');
});

// The name follows the lease's actual themed post-reader, never the caller's word: a pre or attempt lease admits no theme reader, so a
// themed ask there is a plain read in a `verify-dashboard-` throwaway; a name a caller hands in is not taken, and that reader gains no
// theme rights. A throwaway left open when the lease ends, or when its work fails, is removed with the lease.
test('an engine lease names its throwaway from its own themed post-reader, never from the caller, and removes it when the lease ends with it open, its work fails or the root is ended under it', async (t) => {
  const themeInputs = [];
  const makers = { theme: (given) => { themeInputs.push(given); return PRODUCTION_MAKERS.theme(given); } };
  const readers = {
    isolatedReader: (client, origin) => isolatedReaderFor(origin, { httpClient: client }),
    genpage: async () => Object.freeze({ dispose: async () => ({ removed: true }) }),
    dryCreate: noDryCreate, ...noRootReads,
  };
  const codeOf = (fn) => { try { fn(); return 'answered'; } catch (error) { return error.code; } };
  const made = throwawaysMade(t);
  const w = await witness({ readers, makers, writeRootExtra: { barrier: createPublicationBarrier() } });
  let ending = null;
  try {
    assert.equal(w.error, null);
    const kinds = {};
    for (const kind of ['pre', 'attempt']) {
      kinds[kind] = await w.built.withAttempt(kind, async (lease) => {
        const from = made.length;
        await (await lease.isolatedReader({ themeReads: true })).dispose();
        return made.slice(from).map(kindOf);
      });
    }
    assert.deepEqual(kinds, { pre: ['verify-dashboard-'], attempt: ['verify-dashboard-'] });
    const from = made.length;
    const named = await w.built.withAttempt('post', async (lease) => {
      const asked = [await lease.isolatedReader({ throwawayPrefix: 'verify-theme-' }), await lease.isolatedReader({ throwawayPrefix: '../elsewhere-' })];
      const rights = asked.map((reader) => codeOf(() => lease.themeRunFor(reader.sdk)));
      await lease.isolatedReader({ themeReads: true });
      return { rights, open: made.slice(from).filter((dir) => fs.existsSync(dir)).length };
    });
    assert.deepEqual(named, { rights: ['APP_THEME_READ_INCOMPLETE', 'APP_THEME_READ_INCOMPLETE'], open: 3 });
    assert.deepEqual(made.slice(from).map(kindOf), ['verify-dashboard-', 'verify-dashboard-', 'verify-theme-'], 'a caller\'s name was taken');
    assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), [], 'a throwaway left open was kept past its lease');
    const failing = new Error('the work failed');
    const at = made.length;
    await assert.rejects(w.built.withAttempt('post', async (lease) => { await lease.isolatedReader({ themeReads: true }); throw failing; }), (error) => error === failing);
    assert.deepEqual(made.slice(at).map(kindOf), ['verify-theme-']);
    assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), [], 'a failed lease\'s throwaway was kept');
    // The cut: the root is ended while its post lease still holds a themed reader open.
    const cut = made.length;
    await w.built.withAttempt('post', async (lease) => {
      await lease.isolatedReader({ themeReads: true });
      ending = w.built.settle({ r: { ok: true }, thrown: null });
    });
    await ending;
    assert.deepEqual(made.slice(cut).map(kindOf), ['verify-theme-']);
    assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), [], 'a throwaway open when the root was ended was kept');
    assert.deepEqual([...new Set(made.map((dir) => path.dirname(dir)))], [workspaceParent()]);
  } finally {
    await (ending || w.built.settle({ r: { ok: true }, thrown: null }));
    await w.server.close();
  }
});

// Today's route and stand-alone verify ask verify's isolated reader (readerFor) for a plain read with no options and for the theme's
// read with `{ themeReads: true }`. Those asks read the options exactly as they did before the engine could name a folder: `themeReads`
// once for the folder, after the client is made when one is, and once for the SDK; `throwawayPrefix` never, not even through
// Object.prototype, so a plain ask still reads nothing.
test('today\'s asks of verify\'s isolated reader read the options as they always did: themeReads after the client, once for the folder and once for the SDK, and never throwawayPrefix', async () => {
  const never = async () => { throw new Error('no request is made'); };
  const client = { request: never, get: never, post: never, patch: never, delete: never };
  const events = [];
  const open = isolatedReaderFor('https://contoso.crm.dynamics.com', { makeClient: () => { events.push('client'); return client; } });
  const traced = (options) => new Proxy(options, { get: (target, key, receiver) => { events.push(String(key)); return Reflect.get(target, key, receiver); } });
  // The getter sees every lookup of the name anywhere in the process while it is installed, including one made by lease work an
  // earlier failed test left in flight. Only lookups made inside this test's own asks (their async context) are counted, so such
  // work cannot turn this pin red while a lookup by the asks themselves still does.
  const asks = new AsyncLocalStorage();
  const mine = Object.freeze({});
  let inherited = 0;
  Object.defineProperty(Object.prototype, 'throwawayPrefix', { configurable: true, get() { if (asks.getStore() === mine) inherited += 1; return undefined; } });
  try {
    await asks.run(mine, async () => {
      (await open(traced({ themeReads: true }))).dispose();
      events.push('|');
      (await open()).dispose();
      events.push('|');
      (await open(traced({ themeReads: true }))).dispose();
    });
  } finally {
    delete Object.prototype.throwawayPrefix;
  }
  assert.deepEqual(events, ['client', 'themeReads', 'themeReads', '|', '|', 'themeReads', 'themeReads']);
  assert.equal(inherited, 0, 'today\'s ask looked up throwawayPrefix');
});

// A name alone, as the engine's lease gives it over the lease's own client (host/engine-build-parts.js), may be either of the two
// names verify knows and makes no theme policy; any other is refused before a folder or an SDK is made.
test('verify\'s isolated reader names its throwaway from themeReads as it always did, takes a name alone only when it is one of the two, and refuses any other before anything is made', async (t) => {
  const owner = require('../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  let guarded = 0;
  const real = owner.guardAppThemeReads;
  t.mock.method(owner, 'guardAppThemeReads', (...args) => { guarded += 1; return real(...args); });
  const made = throwawaysMade(t);
  const never = async () => { throw new Error('no request is made'); };
  const client = { request: never, get: never, post: never, patch: never, delete: never };
  let clients = 0;
  const open = isolatedReaderFor('https://contoso.crm.dynamics.com', { makeClient: () => { clients += 1; return client; } });
  const opened = async (options) => {
    const from = made.length;
    const before = guarded;
    const reader = await open(options);
    reader.dispose();
    return [made.slice(from).map(kindOf).join(), guarded - before];
  };
  assert.deepEqual(await opened({ themeReads: true }), ['verify-theme-', 1], 'today\'s themed read makes the theme policy');
  assert.deepEqual(await opened(), ['verify-dashboard-', 0]);
  assert.deepEqual(await opened({ throwawayPrefix: 'verify-theme-' }), ['verify-theme-', 0], 'a name alone made the theme policy');
  assert.deepEqual(await opened({ throwawayPrefix: 'verify-dashboard-' }), ['verify-dashboard-', 0]);
  assert.equal(clients, 1);
  const leased = isolatedReaderFor('https://contoso.crm.dynamics.com', { httpClient: client, makeClient: () => { clients += 1; return client; } });
  for (const throwawayPrefix of ['verify-other-', '../verify-theme-', path.join(workspaceParent(), 'verify-theme-'), 'verify-theme', '', null]) {
    const [from, before] = [made.length, guarded];
    await assert.rejects(leased({ throwawayPrefix }), TypeError, `${String(throwawayPrefix)} was taken`);
    assert.deepEqual([made.length - from, guarded - before], [0, 0], `${String(throwawayPrefix)}: a folder or a theme policy was made`);
  }
  assert.equal(clients, 1, 'the lease\'s client was not used');
  assert.deepEqual(made.filter((dir) => fs.existsSync(dir)), []);
});
