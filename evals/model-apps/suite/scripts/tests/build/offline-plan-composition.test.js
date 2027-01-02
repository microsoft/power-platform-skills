'use strict'; // @test area=build layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build command's ordinary offline plan (`--env V --spec V --no-live-plan`, with at most `--workspace V` and `--non-interactive`) is
// made over a composition of its own (scripts/host/build-plan-ports.js offlinePlan) that loads no part which only builds. It is the same
// plan: this file runs one command line in both spellings - `--spec V`, and `--spec=V`, which takes the command's whole composition - and
// holds everything a person or a script can see of the two to be equal: stdout, stderr, the order they were written in, the exit status
// and the files left behind. Neither sends a request nor starts a process.
//
// Both spellings are held elsewhere too: what each loads (command-module-count.test.js), that a step of the plan sees a frozen spec
// (plan-owned-parse.test.js), and what an offline plan has always printed (route-oracle-plan.test.js, plan-entry-pins.test.js).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { deadPid, tempEnv } = require('../helpers/kill-target-client.js');
const { envWithOnlyOnPath } = require('../helpers/fake-pac.js');
const { generate } = require('../helpers/memory-budget.js');
const { kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { SHAPED_OPAQUE } = require('../helpers/synthetic-token.js');
const { specs } = require('../fixtures/route-oracle/build/scenarios.js');

const at = (rel) => require(path.join(PLUGIN_ROOT, rel));
const { ownedPlanSpecArg } = at('engine/support/stages.js');
const { offlinePlan } = at('scripts/host/build-plan-ports.js');
const { parseArgs } = at('scripts/host/dataverse-auth.js');

const COMMAND = path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js');
const PRELOADS = ['fake-power-platform-preload.js', 'module-count-preload.js'].map((name) => path.join(SORTED_TESTS_DIR, 'helpers', name).split(path.sep).join('/'));
const ENV = 'https://contoso.crm.dynamics.com';
// The whole composition loads this before it reads its arguments, so a run that fails at once shows which composition it was.
const BUILD_DEPS = 'scripts/host/engine-build-deps.js';
const PAGE = "import * as React from 'react';\nexport default function Page() { return <div>Projects</div>; }\n";
const clone = (value) => JSON.parse(JSON.stringify(value));

// A run folder: the spec under app/ (`content` as text, or an object written as JSON), and what `files` puts beside it.
function appFolder(content, files = {}) {
  const dir = makeTempDir('offline-plan-');
  fs.mkdirSync(path.join(dir, 'app'));
  fs.mkdirSync(path.join(dir, 'bin'));
  if (content !== undefined) fs.writeFileSync(path.join(dir, 'app', 'app-spec.json'), typeof content === 'string' ? content : JSON.stringify(content));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'app', name), text);
  return dir;
}

function filesUnder(dir) {
  const found = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) { found.push(`${path.relative(dir, full)}/`); walk(full); } else found.push(`${path.relative(dir, full)}:${fs.statSync(full).size}`);
    }
  };
  walk(dir);
  return found.sort();
}

let runs = 0;
// One command line in a fresh process, against the fake Power Platform and with no Azure CLI or pac on PATH. `merged`: stdout and stderr
// written to one file, so that the order the two were written in is what is compared. Each child gets its own temp root, so a
// sweep in one run cannot find another test's abandoned workspace or change what the paired run will see.
function run(dir, args, { env = {}, merged = false } = {}) {
  runs += 1;
  const side = makeTempDir('offline-plan-side-');
  fs.writeFileSync(path.join(side, 'platform.json'), '{}');
  const count = path.join(side, `count-${runs}.jsonl`);
  const { NODE_TEST_CONTEXT, ...base } = process.env;
  const both = merged ? fs.openSync(path.join(side, 'both.txt'), 'w') : null;
  const r = spawnSync(process.execPath, [COMMAND, ...args], {
    cwd: path.join(dir, 'app'), encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 28, stdio: ['ignore', both ?? 'pipe', both ?? 'pipe'],
    env: envWithOnlyOnPath(base, path.join(dir, 'bin'), {
      NODE_OPTIONS: PRELOADS.map((file) => `--require "${file}"`).join(' '), MODULE_COUNT_FILE: count, FAKE_PLATFORM: path.join(side, 'platform.json'),
      FAKE_PLATFORM_LOG: path.join(side, 'log.json'), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env, ...tempEnv(side),
    }),
  });
  assert.equal(r.error, undefined, String(r.error));
  if (both !== null) fs.closeSync(both);
  const processes = fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const root = fs.realpathSync.native(PLUGIN_ROOT);
  const inPlugin = (file) => [root, path.resolve(PLUGIN_ROOT)].map((base2) => path.relative(base2, file)).find((rel) => !rel.startsWith('..') && !path.isAbsolute(rel));
  return {
    seen: { status: r.status, stdout: merged ? fs.readFileSync(path.join(side, 'both.txt'), 'utf8') : r.stdout, stderr: r.stderr },
    requests: JSON.parse(fs.readFileSync(path.join(side, 'log.json'), 'utf8')).requests.length,
    processes: processes.length,
    loaded: processes[0].loaded.map(inPlugin).filter(Boolean).map((rel) => rel.split(path.sep).join('/')),
  };
}

// The same command line in both spellings, in the same folder. Answers what both showed, having held them equal and each to its composition.
function both(what, dir, { url = ENV, more = [], ...options } = {}) {
  const before = filesUnder(dir);
  const own = run(dir, ['--env', url, '--spec', '@app-spec.json', '--no-live-plan', ...more], options);
  assert.deepEqual(filesUnder(dir), before, `${what}: the run folder is as it was`);
  const whole = run(dir, ['--env', url, '--spec=@app-spec.json', '--no-live-plan', ...more], options);
  assert.deepEqual(own.seen, whole.seen, what);
  assert.deepEqual([own.requests, whole.requests, own.processes, whole.processes], [0, 0, 1, 1], `${what}: no request, no process`);
  return { ...own, whole };
}
function assertOwnComposition(what, { loaded, whole }) {
  assert.ok(!loaded.includes(BUILD_DEPS), `${what}: made without what a build is made of`);
  assert.ok(whole.loaded.includes(BUILD_DEPS), `${what}: the other spelling is made over the whole composition (control)`);
}

// Each spec reaches rules the others do not; `says` is a line only that rule prints, so a rule left out of both compositions fails too.
const sample = (name) => JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', name), 'utf8'));
const generated = (input) => fs.readFileSync(generate(input, makeTempDir('offline-plan-input-')), 'utf8');
const securedSpec = () => {
  const spec = clone(specs.appSpec());
  spec.minimumPluginVersion = '2.21.0';
  spec.entities[0].columns.push({ schemaName: 'contoso_salary', displayName: 'Salary', type: 'Money', isSecured: true });
  spec.fieldSecurityProfiles = [{
    key: 'hr', name: 'HR Salary', permissions: [{ table: 'contoso_project', column: 'contoso_salary', read: true, update: true }],
    assignTo: { users: ['11111111-1111-4111-8111-111111111111'] },
  }];
  return spec;
};
// The persona reads a table the sample does not make, so its grant needs an approval.
const grantSpec = () => ({ ...sample('app-spec.project-tracker.json'), personas: [{ persona: 'Kitchen Planner', jobs: [{ name: 'Plan projects', surfaces: ['Projects'], privileges: [{ entity: 'contoso_project', access: ['read'], scope: 'businessUnit' }] }] }] });
const exactFormsSpec = () => {
  const spec = clone(specs.appSpec());
  spec.minimumPluginVersion = '2.21.0';
  Object.assign(spec.app, { mainFormsOnUpdate: 'exact', mainForms: { contoso_project: ['Project'] } });
  return spec;
};
const embedSpec = () => ({
  schemaVersion: 2, minimumPluginVersion: '2.28.0',
  solution: { uniqueName: 'Embeds', displayName: 'Embeds', publisherPrefix: 'contoso' }, app: { name: 'Embed App', description: 'Pages on forms.' },
  entities: [{ schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', description: 'An item.', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  forms: [{ entity: 'contoso_item', name: 'Item', tabs: [{ name: 'tab_general', sections: [{ name: 'section_general', fields: ['contoso_name'] }] }], genPages: [{ key: 'panel', page: 'panel', tab: 'tab_general', section: 'section_general' }] }],
  pages: [
    { key: 'overview', name: 'Overview', purpose: 'Shows every item.', navigatesTo: [{ targetKey: 'details' }], source: { kind: 'tsx', codeFile: 'Overview.tsx' } },
    { key: 'details', name: 'Details', purpose: 'Shows one item.', source: { kind: 'tsx', codeFile: 'Details.tsx' } },
    { key: 'panel', name: 'Panel', purpose: 'Shows an item on its form.', placement: 'form', source: { kind: 'tsx', codeFile: 'Panel.tsx' } },
  ],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ page: 'overview', title: 'Overview' }, { page: 'details', title: 'Details' }, { entity: 'contoso_item', title: 'Items' }] }] }] },
});
const lookupKeySpec = () => {
  const { schemaVersion, solution, app, entities: [item] } = embedSpec();
  const part = { ...item, schemaName: 'contoso_part', displayName: 'Part', pluralName: 'Parts', alternateKeys: [{ schemaName: 'contoso_partkey', displayName: 'Part key', columns: ['contoso_itemid', 'contoso_name'] }] };
  return { schemaVersion, solution, app, entities: [item, part], relationships: [{ type: 'OneToMany', referenced: 'contoso_item', referencing: 'contoso_part', lookup: { schemaName: 'contoso_ItemId', displayName: 'Item' } }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Items', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] } };
};
const SPECS = {
  'an alternate key over a lookup the spec makes': { spec: lookupKeySpec, says: /relationship 1:N contoso_item->contoso_part\n[^\n]*alt key contoso_part\.contoso_partkey\n/ },
  'a small app': { spec: () => generated('small'), says: /table contoso_project/ },
  'an app whose persona needs a grant approval': { spec: grantSpec, says: /needs: --authorize grant:role:/ },
  'the project tracker sample': { spec: () => sample('app-spec.project-tracker.json'), says: /dry run/ },
  'the support desk sample': { spec: () => sample('app-spec.support-desk.json'), says: /dry run/ },
  'an app that uses every feature': { spec: kitchenSinkSpec, files: { 'KitchenPage.tsx': PAGE }, says: /grant privileges on 1 table to existing role "Basic User"/ },
  'a declared view and chart': { spec: specs.managedSpec, says: /view "Items" for contoso_item/ },
  'a declared form': { spec: specs.declaredFormSpec, says: /form for contoso_project/ },
  'a declared dashboard': { spec: specs.declaredDashboardSpec, says: /dashboard "Status board"/ },
  'a declared business rule': { spec: specs.ruleSpec, says: /business rule "Hide notes when closed"/ },
  'an environment variable and a connection reference': { spec: specs.configSpec, says: /\u25a2 configuration\n/ },
  'command states': {
    spec: () => ({ ...clone(specs.appSpec()), minimumPluginVersion: '2.24.0', commandStates: [{ entity: 'contoso_project', location: 'MainTab', scope: 'table', rowId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', hidden: true }] }),
    says: /"commandStatePlan":\{"status":"unverified"/,
  },
  'a secured column and its profile': { spec: securedSpec, says: /field security profile "HR Salary" \(1 permission; to be given to/ },
  'an exact list of main forms': { spec: exactFormsSpec, says: /\(exact\): [^\n]*, if the app exists \u2014 needs --allow-destructive/ },
  'pages that navigate, and one on a form': { spec: embedSpec, files: { 'Overview.tsx': PAGE, 'Details.tsx': PAGE, 'Panel.tsx': PAGE }, says: /resolve cross-page navigation[\s\S]*embed generative pages on forms/ },
};
for (const [what, { spec, files, says }] of Object.entries(SPECS)) {
  test(`${what}: the offline plan prints what the whole composition prints, and sends nothing`, () => {
    const dir = appFolder(spec(), files);
    const answer = both(what, dir);
    assert.equal(answer.seen.status, 0, answer.seen.stderr + answer.seen.stdout);
    assert.match(answer.seen.stderr + answer.seen.stdout, says, `${what}: its own rule was reached (control)`);
    assertOwnComposition(what, answer);
  });
}

test('a name in the spec that has a credential\'s shape is masked in the plan\'s result, whichever composition made it', () => {
  const spec = JSON.parse(generated('small'));
  spec.views = [{ entity: 'contoso_project', name: `Bearer ${SHAPED_OPAQUE}`, columns: ['contoso_name'] }];
  const { seen } = both('a view named like a credential', appFolder(spec));
  assert.equal(seen.status, 0, seen.stderr);
  assert.ok(!seen.stdout.includes(SHAPED_OPAQUE), 'not in the result');
  assert.match(seen.stdout, /view \\"Bearer <token>\\" for contoso_project/);
});

test('what the offline plan writes to stdout and to stderr comes in the order the whole composition writes it', () => {
  const answer = both('a small app, one stream', appFolder(generated('small')), { merged: true });
  assert.match(answer.seen.stdout, /\u25a2 dry run[\s\S]*"ok":true|"ok":true[\s\S]*\u25a2 dry run/, 'both streams are in the one file (control)');
});

test('neither offline plan sweeps a workspace left in their inherited temp folder', () => {
  const { makeTempWorkspace, OWNER_FILE } = at('scripts/host/temp-workspace.js');
  const shared = makeTempDir('offline-plan-shared-');
  const orphan = makeTempWorkspace('model-app-', { os: { tmpdir: () => shared }, owner: { pid: deadPid() } });
  const marker = path.join(orphan, OWNER_FILE);
  const before = fs.readFileSync(marker, 'utf8');
  const { seen, whole } = both('a workspace left by another test', appFolder(generated('small')), { env: tempEnv(shared) });
  assert.equal(seen.status, 0, seen.stderr);
  for (const result of [seen, whole.seen]) assert.doesNotMatch(result.stderr, /removed \d+ temporary workspaces? left in/);
  assert.equal(fs.readFileSync(marker, 'utf8'), before, 'neither child touched the abandoned workspace');
});

test('an earlier apply\'s snapshot in the workspace is diffed as the whole composition diffs it', () => {
  const spec = clone(specs.appSpec());
  const dir = appFolder(spec);
  fs.mkdirSync(path.join(dir, 'app', 'ws'));
  fs.writeFileSync(path.join(dir, 'app', 'ws', 'last-applied.json'), JSON.stringify({ ...spec, app: { ...spec.app, description: 'Earlier' } }));
  const answer = both('a workspace with a snapshot', dir, { more: ['--workspace', 'ws', '--non-interactive'] });
  assert.match(answer.seen.stderr, /Changed since last apply: app-shell/);
  assertOwnComposition('a workspace with a snapshot', answer);
});

test('an offline plan that fails early fails with the same words, and loads no more to say them', () => {
  const small = generated('small');
  const broken = clone(specs.managedSpec());
  broken.views[0].columns = [{}];
  const CASES = [
    ['no spec file', undefined, {}],
    ['a spec that is not JSON', '{"schemaVersion": 2,', {}],
    ['a spec that is a list', '[]', {}],
    ['a spec with a byte order mark', `\ufeff${small}`, {}],
    ['a spec that is refused', { ...JSON.parse(small), app: {} }, {}],
    ['a declared view that does not compile', broken, {}],
    ['an environment that is no URL', small, { url: 'contoso' }],
    ['an environment that is not https', small, { url: 'http://contoso.crm.dynamics.com' }],
    ['a workspace that is a file', small, { more: ['--workspace', 'app-spec.json'] }],
  ];
  for (const [what, content, options] of CASES) {
    const answer = both(what, appFolder(content), options);
    assert.equal(answer.seen.status, 1, `${what}: ${answer.seen.stderr}`);
    assertOwnComposition(what, answer);
  }
});

test('an unattended run is told so by the environment as the whole composition is told', () => {
  const dir = appFolder(generated('small'));
  for (const value of ['1', '0', '']) both(`POWER_PLATFORM_SKILLS_NONINTERACTIVE=${JSON.stringify(value)}`, dir, { env: { POWER_PLATFORM_SKILLS_NONINTERACTIVE: value } });
  assert.equal(offlinePlan().envTruthy, at('scripts/host/interaction-mode.js').envTruthy, 'the one rule for what counts as set');
});

// ---- Which command line is the ordinary offline plan -----------------------------------------------------------------------------
const PLAN = [['--env', ENV], ['--spec', '@app-spec.json'], ['--no-live-plan']];
const ordersOf = (groups) => (groups.length < 2 ? [groups] : groups.flatMap((group, i) => ordersOf([...groups.slice(0, i), ...groups.slice(i + 1)]).map((rest) => [group, ...rest])));

test('the ordinary offline plan is told by its tokens in any order, and the command\'s own parser reads the same plan', () => {
  const extras = [[], [['--workspace', 'ws']], [['--non-interactive']], [['--workspace', 'a=b'], ['--non-interactive']]];
  const offline = offlinePlan();
  let lines = 0;
  for (const extra of extras) {
    for (const order of ordersOf([...PLAN, ...extra])) {
      const argv = order.flat();
      assert.equal(ownedPlanSpecArg(argv), '@app-spec.json', argv.join(' '));
      const { flags, positional } = parseArgs(argv);
      assert.deepEqual({ ...flags }, Object.fromEntries(order.map(([name, value]) => [name.slice(2), value === undefined ? true : value])), argv.join(' '));
      assert.equal(offline.assertPlanFlags(flags, positional), undefined);
      lines += 1;
    }
  }
  assert.equal(lines, 6 + 24 + 24 + 120);
});

test('every other command line is made over the whole composition', () => {
  const plan = PLAN.flat();
  const without = (name) => PLAN.filter(([flag]) => flag !== name).flat();
  const OTHERS = {
    'no arguments': [], help: ['--help'], 'a live plan': without('--no-live-plan'), 'no spec': without('--spec'), 'no environment': without('--env'),
    'a positional spec': [...without('--spec'), '@app-spec.json'], 'an extra positional': [...plan, 'more'],
    'a spec given with =': [...without('--spec'), '--spec=@app-spec.json'], 'a flag given a value': [...without('--no-live-plan'), '--no-live-plan=true'],
    'a flag and a stray value': [...without('--no-live-plan'), '--no-live-plan', 'true'], 'a flag twice': [...plan, '--no-live-plan'], 'an environment twice': [...plan, '--env', ENV],
    'a spec with no value': [...without('--spec'), '--spec'], 'an empty workspace': [...plan, '--workspace', ' '], 'a workspace that looks like a flag': [...plan, '--workspace', '-ws'],
    'a spec that looks like JSON': [...without('--spec'), '--spec', '{}'], 'a spec that looks like a JSON list, after @': [...without('--spec'), '--spec', '@[]'],
    'a name from the object prototype': [...plan, '--constructor', 'x'],
  };
  for (const flag of ['--apply', '--publish', '--sample-data', '--verify', '--changed-only', '--preview-push', '--allow-destructive', '--bogus', '-h', '--']) OTHERS[flag] = [...plan, flag];
  for (const flag of ['--stage', '--only', '--skip', '--from', '--to', '--language-code', '--languageCode', '--authorize', '--deployment-settings', '--acknowledge-quarantined-configuration']) OTHERS[flag] = [...plan, flag, 'data'];
  for (const [what, argv] of Object.entries(OTHERS)) assert.equal(ownedPlanSpecArg(argv), null, what);
  const offline = offlinePlan();
  for (const flags of [{ env: ENV, spec: 'x', 'no-live-plan': true, apply: true }, { env: ENV, spec: 'x' }, { env: ENV, spec: 'x', 'no-live-plan': 'true' }]) {
    assert.throws(() => offline.assertPlanFlags(flags, []), /read as an offline plan and as something else/, JSON.stringify(flags));
  }
  assert.throws(() => offline.assertPlanFlags({ env: ENV, spec: 'x', 'no-live-plan': true }, ['more']), /as something else/);
});

test('a script that requires the build command is handed the whole of it, whatever its own command line says', () => {
  const dir = makeTempDir('offline-plan-importer-');
  const importer = path.join(dir, 'importer.js');
  fs.writeFileSync(importer, `const build = require(${JSON.stringify(COMMAND)});
const loaded = Object.keys(require.cache).some((file) => file.endsWith('engine-build-deps.js'));
process.stdout.write(JSON.stringify({ loaded, types: ['buildModelApp', 'runBuildCommand', 'authorizationKeys', 'discoverOpDiffState', 'envTruthy', 'assertSnapshotInvalidated'].map((name) => typeof build[name]) }));\n`);
  const r = spawnSync(process.execPath, [importer, ...PLAN.flat()], { cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.stderr, '');
  assert.deepEqual(JSON.parse(r.stdout), { loaded: true, types: Array(6).fill('function') });
});

// ---- It cannot build -------------------------------------------------------------------------------------------------------------
test('the offline composition refuses an apply before anything of a build is reached, however it is asked', async () => {
  const touched = [];
  const watched = (name) => new Proxy({}, { get(_, key) { touched.push(`${name}.${String(key)}`); return undefined; } });
  const lease = { state: () => 'ready', sdk: watched('sdk'), provisionSdk: watched('provisionSdk'), creates: Object.freeze({ run: async () => { touched.push('creates.run'); } }), bound: Object.freeze({}) };
  const { seal, run: runBuild } = offlinePlan().createEngineEntry();
  const spec = clone(specs.appSpec());
  const workspaceDir = path.join(makeTempDir('offline-plan-apply-'), 'ws');
  for (const apply of [true, 1, 'yes']) {
    const events = [];
    await assert.rejects(runBuild(spec, { apply, env: ENV, workspaceDir, emit: (e) => events.push(e) }, seal(Object.freeze({}), lease)), /the offline plan cannot run a build; nothing was read, sent or written/);
    assert.deepEqual([touched, events, fs.existsSync(workspaceDir)], [[], [], false], 'nothing was read, said or written');
  }
  // The same pair does plan (control), and reads nothing for it but what the attempt's own set-up asks of the client it is handed.
  const plan = await runBuild(spec, { apply: false, livePlan: false, env: ENV, workspaceDir }, seal(Object.freeze({}), lease));
  assert.equal(plan.dryRun, true);
  assert.ok(plan.plan.length > 0);
  assert.ok(!touched.includes('creates.run'));
});
