'use strict'; // @test area=build layer=root kind=behaviour
// Verify of a spec that declares an app theme, through the real command line (verify-model-app.js main -> verifyDeployment ->
// host/verify-spec.js verifySpec) and through verifySpec over the entry's own reader (readerFor with isolatedReaderFor, as
// verifyDeployment wires them), over the stateful fake organisation. The theme check is the only one that reads under the strict
// theme read policy: readerFor's appTheme makes a throwaway SDK with that policy and runs verifyAppTheme through
// host/app-theme-reads.js ambientThemeRunFor, whose reads are sent through a theme read view of that SDK, so each request carries
// the operation's theme read scope. An in-process probe (helpers/reach-store-probe.js) counts the requests that carried it, so
// each case also proves the read really went through it — and the control, a spec with no theme, that nothing does.
//
// Each case asserts the whole observable result: the ordered physical read trace (every request the case sent, query included,
// ids named by their rows), stdout and stderr whole, the exit code, the exact store counts, and that the environment's content is
// what it was before (a verify writes nothing).
//
// The theme is put in place the way another maker's tools leave it (helpers/app-theme-seed.js: the app's published
// CustomThemeDefinition row naming a theme web resource), with the theme's two records made members of the app's solution.
// The fake does not model `solutioncomponentdefinitions` (each environment numbers its own component types), so this file
// answers the one read of it the theme membership proof makes, for appsetting, with a placeholder type number.
// https://learn.microsoft.com/en-us/power-apps/maker/model-driven-apps/modern-theme-overrides

const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const { installStoreProbe, touched, describeStores } = require('../helpers/reach-store-probe.js');

const probe = installStoreProbe();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { seedAppTheme, THEME_IDS, THEME_DEFINITIONS_READ } = require('../helpers/app-theme-seed.js');
const { runEntry, TOKEN } = require('../helpers/reach-cli.js');
const { seededNames, named } = require('../helpers/reach-ids.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readerFor, isolatedReaderFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');

after(() => probe.restore());

// helpers/app-theme-seed.js seeds the theme of the app named contoso_kitchensink.
const APP = 'contoso_kitchensink';
const SOLUTION = 'ContosoReach';
const SPEC = {
  schemaVersion: 2,
  minimumPluginVersion: '2.13.0',
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Reach', publisherPrefix: 'contoso' },
  app: { name: 'Reach', uniqueName: APP },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
};
// The theme the seed's web resource holds (<CustomTheme basePaletteColor="#0F6CBD"><AppHeaderColors background="#112233"
// foreground="#FFFFFF" /></CustomTheme>), as a spec states it.
const SEEDED_THEME = { basePaletteColor: '#0F6CBD', appHeader: { background: '#112233', foreground: '#FFFFFF' } };
const OTHER_THEME = { ...SEEDED_THEME, basePaletteColor: '#FF0000' };
const APPSETTING_TYPE = 10049;
const WEB_RESOURCE_TYPE = 61;
const OTHER_CHECKS = ['entity: contoso_project', 'subarea: Projects', 'app-table-component: contoso_project'];

const roots = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

const json = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

// SPEC built into a fresh environment, its theme seeded and in the solution; `theme` is what the verified spec declares
// (undefined: none). `request` is the transport every client of the case sends through; it logs every request in the order it
// was sent — `METHOD /path?query STATUS`, the query decoded, ids named by their rows (helpers/reach-ids.js) — the one read this
// file answers itself included, so the log is the whole physical read trace of a case.
async function themedEnvironment(theme) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-verify-theme-'));
  roots.push(root);
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, root);
  const build = await harness.build(SPEC, { verify: false });
  assert.equal(build.result.ok, true, `the build failed: ${build.stderr}`);
  seedAppTheme(org);
  const [solution] = org.find('solutions', (row) => row.uniquename === SOLUTION);
  org.seedRow('solutioncomponents', { _solutionid_value: solution.solutionid, objectid: THEME_IDS.theme, componenttype: WEB_RESOURCE_TYPE, rootcomponentbehavior: null });
  org.seedRow('solutioncomponents', { _solutionid_value: solution.solutionid, objectid: THEME_IDS.row, componenttype: APPSETTING_TYPE, rootcomponentbehavior: null });
  const names = seededNames(org, {
    ...Object.fromEntries(Object.entries(THEME_IDS).map(([key, id]) => [`theme ${key}`, id])),
    // The app's second id, the one its components are filed under.
    'appmodules "Reach" idunique': org.find('appmodules', (row) => row.uniquename === APP)[0].appmoduleidunique,
  });
  // GET /solutioncomponentdefinitions?$select=solutioncomponenttype,primaryentityname&$filter=primaryentityname eq 'appsetting'
  // is answered here; any other read of it goes on to the fake, which records it as unmodelled.
  const log = [];
  const request = async (req) => {
    const url = new URL(req.url);
    const entry = { line: named(names, `${req.method} ${url.pathname.replace(/^\/api\/data\/v9\.\d+/, '')}${decodeURIComponent(url.search)}`), status: null };
    log.push(entry);
    const answer = req.method === 'GET' && url.pathname.endsWith('/solutioncomponentdefinitions') && url.searchParams.get('$filter') === "primaryentityname eq 'appsetting'"
      ? json({ value: [{ solutioncomponenttype: APPSETTING_TYPE, primaryentityname: 'appsetting' }] })
      : await org.request(req);
    entry.status = answer.statusCode;
    return answer;
  };
  const spec = { ...SPEC, app: { ...SPEC.app, ...(theme === undefined ? {} : { theme }) } };
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  return { root, org, harness, request, spec, specPath, log };
}

// Runs `work` and measures it: the stores it touched, the read trace it left, and — a verify only reads — that it changed
// nothing: the environment holds, by content, exactly what it held before (every row, definition, link and page).
async function observed(env, work) {
  const before = env.org.contents();
  const from = env.log.length;
  const { result, stores } = await probe.measure(work);
  const trace = env.log.slice(from).map((entry) => `${entry.line} ${entry.status}`);
  assert.deepEqual(env.org.unexpected, []);
  assert.deepEqual(env.org.contents(), before);
  return { result, stores, trace };
}

async function verifyCli(env) {
  const { result, stores, trace } = await observed(env, () => runEntry('verify-model-app.js', { argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`], request: env.request }));
  assert.equal(result.thrown, null, result.thrown && result.thrown.stack);
  return { ...result, stores, trace };
}



// ---- The expected read traces ------------------------------------------------------------------------------------------------------
// Every case's physical reads, in order, as the transport saw them (themedEnvironment's log). A trace is the app reads every verify
// of SPEC makes, the theme check's own app-id lookup (only when the spec has a theme), the checks of SPEC's table and sitemap, then
// the theme reads; a read added, dropped, repeated or reordered — another lookup, a retried page, a read past a failure — fails.
const get = (where, status = 200) => `GET ${where} ${status}`;
const APP_IDS = get(`/appmodules?$select=appmoduleid,appmoduleidunique&$filter=uniquename eq '${APP}'&$top=1`);
const COMPONENTS = (type, top = '') => get(`/appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq <appmodules "Reach" idunique> and componenttype eq ${type}${top}`);
const BOTH = '_settingdefinitionid_value eq <theme themeDefinition> or _settingdefinitionid_value eq <theme headerDefinition>';
const DEFINITIONS = "/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=uniquename eq 'CustomThemeDefinition' or uniquename eq 'OverrideAppHeaderColor'";
const APP_SETTINGS = (which) => [
  get(`/appsettings?$select=appsettingid,value,_settingdefinitionid_value&$filter=_parentappmoduleid_value eq <appmodules "Reach"> and (${which})`),
  get(`/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appsettingid,value,componentstate,_settingdefinitionid_value&$filter=_parentappmoduleid_value eq <appmodules "Reach"> and (${which})`),
];
const THEME_FILE = "name eq 'contoso_/apptheme/0123456789abcdef.xml'";

// `command`: the verify command's own reader, which asks for more columns in two of them (engine/verify/setting-reads.js).
function expectedTrace({ theme, until, command = false }) {
  const reads = [
    get('/EntityDefinitions?$select=LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity'),
    APP_IDS,
    get(`/EntityDefinitions(LogicalName='contoso_project')/Attributes?$select=LogicalName,SchemaName,DisplayName,AttributeType,IsCustomAttribute${command ? ',RequiredLevel,IsValidForCreate,IsValidForRead,IsValidForUpdate,IsCustomizable' : ''}`),
    APP_IDS,
    // The theme check's app-id lookup (verify-model-app.js readerFor appTheme).
    ...(theme ? [get(`/appmodules?$select=appmoduleid&$filter=uniquename eq '${APP}'&$top=1`)] : []),
    COMPONENTS(1),
    get(`/EntityDefinitions(LogicalName='contoso_project')?$select=MetadataId${command ? ',IsQuickCreateEnabled' : ''}`),
    COMPONENTS(62, '&$top=1'),
    get("/EntityDefinitions(LogicalName='entity')?$select=MetadataId", 404),
    get('/sitemaps?$select=sitemapxml&$filter=sitemapid eq <sitemaps "Reach">&$top=1'),
  ];
  if (!theme) return reads;
  // The theme read, inside the theme read scope: the app, the two setting definitions, the app's setting rows (saved and
  // published), the settings as the platform resolves them, and the theme web resource they name.
  reads.push(get('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,uniquename,name&$filter=appmoduleid eq <appmodules "Reach">'));
  if (until === 'second definitions page fails') return [...reads, get(DEFINITIONS), get(`${DEFINITIONS}&$skiptoken=page1-2`, 400)];
  reads.push(
    get(DEFINITIONS),
    ...APP_SETTINGS(BOTH),
    get(`/RetrieveSetting(SettingName='CustomThemeDefinition',AppUniqueName='${APP}')`),
    get("/RetrieveSetting(SettingName='CustomThemeDefinition')"),
    get(`/webresourceset?$select=webresourceid,name,webresourcetype,content&$filter=${THEME_FILE}`),
    get(`/RetrieveSetting(SettingName='OverrideAppHeaderColor',AppUniqueName='${APP}')`),
  );
  if (until === 'mismatch') return reads;
  // A match goes on to prove the theme's two records are members of the app's solution — the definitions read this file answers
  // included.
  return [
    ...reads,
    get(`/webresourceset?$select=webresourceid,name,webresourcetype&$filter=${THEME_FILE}`),
    get("/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=uniquename eq 'CustomThemeDefinition'"),
    ...APP_SETTINGS('_settingdefinitionid_value eq <theme themeDefinition>'),
    get(`/solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged&$expand=publisherid($select=publisherid,uniquename,customizationprefix,customizationoptionvalueprefix)&$filter=uniquename eq '${SOLUTION}'`),
    get("/solutioncomponentdefinitions?$select=solutioncomponenttype,primaryentityname&$filter=primaryentityname eq 'appsetting'"),
    get(`/solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq <solutions "${SOLUTION}"> and (objectid eq <theme theme> or objectid eq <theme row>)`),
  ];
}

// What each case prints, whole. stdout is the one JSON document the entry emits (non-ASCII escaped, as emitResult writes it);
// stderr is the check list and the verdict.
const CHECK_LINES = '  ✓ entity: contoso_project\n  ✓ subarea: Projects\n  ✓ app-table-component: contoso_project\n';
const failed = (why) => ({
  stdout: `{"ok":false,"present":3,"total":4,"missing":["app-theme:app.theme (${why.ascii})"],"errors":["app-theme:app.theme (${why.ascii})"]}\n`,
  stderr: `${CHECK_LINES}  ✗ app-theme: app.theme — ${why.text}\n\n✗ verify FAIL — 1 missing (3/4 present)\nOperation completed with 1 error(s); see stdout JSON\n`,
});
const MISMATCH = { text: "the app's theme differs from the spec — re-run the build", ascii: "the app's theme differs from the spec \\u2014 re-run the build" };
const INCOMPLETE = { text: 'unknown (APP_THEME_READ_INCOMPLETE) — unverified, not proven correct', ascii: 'unknown (APP_THEME_READ_INCOMPLETE) \\u2014 unverified, not proven correct' };
const CASES = {
  match: {
    theme: SEEDED_THEME, exitCode: 0, stores: [], carried: 15,
    stdout: '{"ok":true,"present":4,"total":4,"missing":[],"errors":[]}\n',
    stderr: `${CHECK_LINES}  ✓ app-theme: app.theme\n\n✓ verify PASS (4/4 present)\n`,
  },
  mismatch: { theme: OTHER_THEME, exitCode: 1, stores: [], carried: 8, ...failed(MISMATCH) },
  'second definitions page fails': { theme: SEEDED_THEME, exitCode: 1, stores: [], carried: 2, ...failed(INCOMPLETE) },
  none: {
    theme: undefined, exitCode: 0, stores: [], carried: 0,
    stdout: '{"ok":true,"present":3,"total":3,"missing":[],"errors":[]}\n',
    stderr: `${CHECK_LINES}\n✓ verify PASS (3/3 present)\n`,
  },
};
// No ambient store is touched (there is none: a theme request is judged by the scope it carries alone); `carried` counts the
// theme requests that carried the operation's scope on themselves (every one of them) — so a route that sends a theme read
// outside the view, or more or fewer of them, shows here.
async function caseEnvironment(name) {
  const env = await themedEnvironment(CASES[name].theme);
  // The setting definitions come in pages of one, and the second page fails (HTTP 400).
  if (name === 'second definitions page fails') env.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1, fail: { page: 2, status: 400 } });
  return env;
}

describe('verify command line with an app theme', () => {
  for (const [name, title] of [
    ['match', 'the theme matches: the check passes, read inside the theme read scope'],
    ['mismatch', 'the theme differs: the check fails as a mismatch, before the membership proof, and the command exits 1'],
    ['second definitions page fails', 'a theme read fails: the check is unknown, never passed, nothing read past the failed page, exit 1'],
    ['none', 'no theme (control): no theme check, no theme read, the scope is never opened'],
  ]) {
    test(title, async () => {
      const expected = CASES[name];
      const env = await caseEnvironment(name);
      const run = await verifyCli(env);
      assert.deepEqual(run.trace, expectedTrace({ theme: expected.theme, until: name, command: true }));
      assert.equal(run.stdout, expected.stdout);
      assert.equal(run.stderr, expected.stderr);
      assert.equal(run.exitCode, expected.exitCode);
      assert.deepEqual(touched(run.stores), expected.stores, describeStores(run.stores));
      assert.equal(run.stores.theme.carried, expected.carried, 'the theme requests that carried the operation\'s scope');
    });
  }
});

describe('verifySpec over the entry\'s reader with an app theme', () => {
  // verifySpec as verifyDeployment calls it: readerFor over a run SDK, with an isolated reader sharing the run's client.
  async function verifyDirect(env) {
    const client = createAzHttpClient(env.org.origin, { getToken: () => TOKEN, request: env.request, sleep: async () => {} });
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(fs.mkdtempSync(path.join(env.root, 'run-'))), instanceUrl: env.org.origin, httpClient: client });
    await sdk.initWorkspace();
    const genpage = makeGenpageSdk(env.org.origin, { httpClient: client });
    try {
      const reader = readerFor(sdk, APP, { genpage, workspaceDir: env.harness.workspaceDir, isolatedReader: isolatedReaderFor(env.org.origin, { httpClient: client }) });
      return await observed(env, () => verifySpec(env.spec, reader, { languageCode: 1033 }));
    } finally {
      await genpage.dispose();
    }
  }

  for (const [name, check] of [
    ['match', { kind: 'app-theme', name: 'app.theme', present: true }],
    ['mismatch', { kind: 'app-theme', name: 'app.theme', present: false, detail: MISMATCH.text }],
    ['none', null],
  ]) {
    test(`${name === 'none' ? 'no theme (control)' : `the theme ${name === 'match' ? 'matches' : 'differs'}`}: the same reads and the same theme check as the command line`, async () => {
      const expected = CASES[name];
      const env = await caseEnvironment(name);
      const { result: report, stores, trace } = await verifyDirect(env);
      assert.deepEqual(trace, expectedTrace({ theme: expected.theme, until: name }));
      assert.equal(report.ok, expected.exitCode === 0);
      const themeChecks = report.checks.filter((c) => c.kind === 'app-theme').map((c) => Object.fromEntries(Object.entries(c).filter(([key]) => key in (check || {}))));
      assert.deepEqual(themeChecks, check ? [check] : []);
      assert.deepEqual(touched(stores), expected.stores, describeStores(stores));
      assert.equal(stores.theme.carried, expected.carried, 'the theme requests that carried the operation\'s scope');
    });
  }

  test('a reader handed its own theme run checks the theme with that run, never the SDK\'s ambient one; handed none, the theme is not proven', async (t) => {
    const owner = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
    const real = owner.ambientThemeRunFor;
    let ambient = 0;
    t.mock.method(owner, 'ambientThemeRunFor', () => { ambient += 1; throw new Error('the ambient theme run was looked up'); });
    for (const own of [true, false]) {
      const env = await caseEnvironment('match');
      const client = createAzHttpClient(env.org.origin, { getToken: () => TOKEN, request: env.request, sleep: async () => {} });
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(fs.mkdtempSync(path.join(env.root, 'run-'))), instanceUrl: env.org.origin, httpClient: client });
      await sdk.initWorkspace();
      const asked = [];
      const reader = readerFor(sdk, APP, { workspaceDir: env.harness.workspaceDir, isolatedReader: isolatedReaderFor(env.org.origin, { httpClient: client }),
        themeRunFor: (readerSdk) => { asked.push(readerSdk); return own ? real(readerSdk) : undefined; } });
      const states = await reader.appTheme(env.spec);
      assert.equal(asked.length, 1, `own run: ${own}`);
      assert.notEqual(asked[0], sdk, 'the run is asked for the isolated reader\'s SDK');
      assert.deepEqual(states.map((s) => [s.ok, s.state]), own ? [[true, 'live']] : [[false, 'unknown']], `own run: ${own}`);
    }
    assert.equal(ambient, 0);
  });
});