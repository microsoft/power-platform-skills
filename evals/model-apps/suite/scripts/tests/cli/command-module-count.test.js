'use strict'; // @test area=cli layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What a command loads before it answers, and by the time it ends. Every command pays for each module it loads (the file is read,
// compiled and kept in the heap), so a require at the top of an entry, of the engine or of a module either loads at start-up is paid
// by every run - whether or not that run calls anything in it. Two guards, both counting modules and neither measuring time:
//
//   the pins    each command's number of plugin modules - when it first writes to stdout or stderr, and when it exits - as a
//               ceiling: a change that makes a command load MORE fails here and names what is new. The ceilings are the measured
//               counts, with no head-room: lower one when a change lowers the count; raise one only with the reason in the change.
//   by name     what each command must not load at all, which is what makes the counts what they are: a usage answer loads no
//               engine, no operation and no build writer; a lint loads the lint operation's descriptor and no other; a plan made
//               from the spec alone loads the plan operation's descriptor and no other, and none of the parts only a build runs
//               (BUILD_ONLY below).
//
// A plan made from the spec alone runs over one of two compositions. The ordinary one - `--env V --spec V --no-live-plan`, with at most
// a workspace and `--non-interactive` (engine/support/stages.js ownedPlanSpecArg) - has its own (scripts/host/build-plan-ports.js
// offlinePlan), which loads no part that only builds. Any other flag, one that changes nothing about the plan included, takes the
// command's whole composition, whose facade requires every part of the writer at its top; `--publish` stands for those here.
//
// HOW IT COUNTS (helpers/module-count-preload.js). Each case is the real entry script in a fresh process. The preload records every
// file a require loaded successfully, cumulatively, and how many were loaded at the process's first output; it reaches the process
// through NODE_OPTIONS, so a Node process the command starts records a line of its own, told apart by `main` and `ppid`. The pins
// are the command's own process's; these commands start no Node child, and each case asserts that (a child's modules would
// otherwise be a cost no pin sees).
//
// RE-MEASURING. `MODULE_COUNT_PRINT=1 node --test scripts/tests/cli/command-module-count.test.js` prints each command's two counts. The
// pins were measured on Windows with Node 26, and checked equal there on Node 22 and Node 20. No require in the plugin is chosen by
// platform, so the counts are expected to be the same on Linux and macOS; a platform that loads fewer passes, and one that loads
// more fails and prints the list - re-measure there and pin the larger number, saying which platform it is.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runFolderRelative } = require('../helpers/run-folder.js');
const { generate } = require('../helpers/memory-budget.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'module-count-preload.js').split(path.sep).join('/');
// A loaded file's path from the plugin root, with `/`, however the runner spells the root (a link, a short name, a drive letter's
// case); null for a file outside the plugin (the preload itself).
const pluginRelative = runFolderRelative(PLUGIN);

// The ceilings: plugin files (.js and .json) the command's own process had loaded at its first output, and at its exit.
// The ordinary offline plan is held to 250: what it loads (245) with room for five files, and not to be raised - a change that needs more
// moves what it added to where a build first needs it. The plan over the whole composition keeps the ceiling every offline plan had.
//
// A pin is a count the command is held to, not a list: the whole dry plan's 483 is what it loaded while every operation's descriptor
// loaded with the engine (531), less the 49 files that no longer load (37 other operations' descriptors and 12 files only they
// required), plus one file that is new (engine/operations/shared/plan-options.js) - so what it loads is not a subset of what it
// loaded before, and the pin says nothing of the order the files load in. 484 since engine/transport/dataverse-shim.js, the SDK
// session's raw `dataverse` client and worded transport cut out of engine/transport/sdk-session.js: sdk-facade.js and sdk-session.js
// require it at their top, so every plan loads it. 485 since engine/support/sdk-families.js, the table of the family each SDK read
// member is placed in: the plan builds SDK sessions and their family tables, so every plan loads it. A usage answer reads no SDK:
// the modules a usage answer loads take familiesOf through lazyFunctions, so help, verify and download keep their counts and
// never load it (SDK_FAMILIES below). The grant:role: approval keys (GRANT_KEYS below) are not in it: the sample spec declares no
// grant, and its plan neither shows a key nor checks an --authorize grant:role: token, so it never loads the module that makes them.
// A plan that does either loads it when it first needs it (a plan with a grant, and a stray token, below).
// 487 since engine/build/writer/run-save-conflicts.js, a part of the writer's run that every run sets up; what it uses of a conflict
// (scripts/host/save-conflicts.js, engine/features/app/save-conflict.js) loads only when a conflict is met or waiting.
// The request module binds its change-set reader as it loads. It adds one file to build help, dry plan, verify help and download help,
// but adds nothing to lint or the raw request command, which don't load the request module.
// The raw request command (dataverse-request.js) decides each attempt by the send rule in engine/transport/answer-evidence.js, a module
// every run of it already loaded: its usage answer loads 37 modules, and a path refused before any send 75.
// Build help and the whole dry plan load no verify command since only a build that can verify loads it (scripts/build-model-app.js loadVerifyCli): 208 and 486 before.
const PINS = Object.freeze({
  help: { first: 175, exit: 175 },
  lint: { first: 106, exit: 106 },
  'dry plan': { first: 250, exit: 250 },
  'dry plan, whole composition': { first: 466, exit: 466 },
  verify: { first: 135, exit: 135 },
  download: { first: 138, exit: 138 },
  'raw request usage': { first: 37, exit: 37 },
  'raw request refused path': { first: 75, exit: 75 },
});
const SDK_FAMILIES = 'engine/support/sdk-families.js';
// A host-signed read's own modules: loaded only for a port whose HOST signs, so no command-line run - usage, plan or request - loads
// either, and no pin above counts them.
const HOST_SIGNED_ONLY = Object.freeze(['engine/ports/http-signed.js', 'engine/transport/host-signed-run.js']);
const BUILD_APPLY_TOKEN = 'scripts/host/command-line-build.js';
const GRANT_KEYS = 'engine/features/security/grant-approval.js';
// A persona whose job reads a table the sample spec does not create, so its plan shows the grant's exact approval key.
const PERSONA = Object.freeze({ persona: 'Kitchen Planner', jobs: [{ name: 'Plan projects', surfaces: ['Projects'], privileges: [{ entity: 'contoso_project', access: ['read'], scope: 'businessUnit' }] }] });
const PERSONA_KEY = 'grant:role:kitchen%20planner@root/contoso_project/read=businessUnit';

// The parts only a build, a live plan or an importer of the command uses, by what each group is for: the ordinary offline plan loads
// none of them, and the plan over the whole composition loads every one (so a name that is no longer a module fails there).
const BUILD_ONLY = Object.freeze({
  'the build facade and the engine\'s build dependencies': ['scripts/host/sdk-build.js', 'scripts/host/engine-build-deps.js', 'engine/build/apply-deps.js', 'engine/build/host-select.js'],
  'an apply\'s ports, approvals and preflight': ['scripts/host/build-apply-ports.js', 'engine/build/apply-authorize.js', 'engine/build/apply-rules.js', 'engine/build/apply-discovery.js', 'engine/features/app/op-diff.js'],
  'the writer\'s entry, run and steps': ['entry', 'run', 'steps', 'plan', 'page-checks', 'command-states', 'field-security-steps', 'data-model', 'forms', 'pages', 'publish', 'when-used'].map((part) => `engine/build/writer/${part}.js`),
  'the plan host of a live plan': ['scripts/host/build-plan-host.js', 'scripts/host/build-root-bases.js', 'scripts/host/node-command-run.js', 'scripts/host/node/storage.js', 'scripts/host/node/workspace-upgrade.js'],
  'the page backend': ['scripts/host/genpage-sdk.js', 'engine/features/app/genpage-backend.js', 'scripts/host/page-bindings.js'],
  'the table provisioning': ['scripts/host/entity-provision.js', 'engine/features/tables/entity-provision.js'],
  'the command states\' run': ['scripts/host/command-state-contract.js', 'scripts/host/command-state-run.js', 'engine/features/commands/command-state-run.js', 'engine/features/commands/command-state-read.js', 'engine/features/commands/command-state-transport.js'],
  'the dashboard decisions and records': ['scripts/host/dashboard-decision-command.js', 'scripts/host/dashboard-create-journal.js', 'scripts/host/dashboard-creation-records.js', 'scripts/host/dashboard-reconcile.js'],
  'the managed settlements': ['scripts/host/managed-feature-contract.js', 'scripts/host/managed-bindings.js', 'scripts/host/form-layout-reconcile.js', 'engine/features/forms/artifact-intent.js', 'engine/features/web-resources/web-resource-reconcile.js', 'engine/contract/odata.js'],
  'the configuration runtime': ['scripts/host/configuration-build.js', 'scripts/host/configuration-transport.js', 'scripts/host/configuration-create-guard.js'],
  'the workspace records': ['scripts/host/page-ownership-records.js', 'scripts/host/page-publish-records.js', 'scripts/host/web-resource-records.js'],
  'the bindings an importer of the command reads': ['scripts/host/creates-passthrough.js', 'scripts/host/interaction-mode.js'],
});
// The verify command, which only a build that can verify loads (build/apply-sign-in-beside.test.js): no usage answer of the build command and no plan does.
const VERIFY_ONLY = Object.freeze(['scripts/verify-model-app.js', 'scripts/host/verify-node.js', 'engine/verify/verify-run.js', 'engine/verify/verify-reader.js']);
// What the offline plan does run, whichever composition it is made over: the SDK bundle's two files (its plan host opens the session a
// plan reads with), the publication barrier and the view holds the writer hands every attempt, the settling of what a halt owes, the
// writer's shared rules and the sealed entry pair.
const PLAN_NEEDS = Object.freeze(['scripts/vendor/cds-maker-sdk.core.cjs', 'scripts/vendor/cds-maker-sdk.node.cjs', 'scripts/host/publication-barrier.js', 'scripts/host/default-view-holds.js',
  'engine/build/writer/halt-debts.js', 'engine/build/writer/common.js', 'engine/build/writer/call-inputs.js', 'engine/build/entry-pair.js']);

const OPERATION_FILE = /^engine\/operations\/[^/]+\.js$/;
const REGISTRY = ['engine/operations/index.js', 'engine/operations/registry.js'];
const operationFilesOf = (loaded) => loaded.filter((m) => OPERATION_FILE.test(m) && !REGISTRY.includes(m)).sort();
function run(script, args, dir) {
  const list = path.join(dir, `${path.basename(script, '.js')}-${args.length}.jsonl`);
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = spawnSync(process.execPath, [path.join(PLUGIN, 'scripts', script), ...args], {
    cwd: dir, encoding: 'utf8', timeout: 120000,
    env: { ...env, NODE_OPTIONS: `--require "${PRELOAD}"`, MODULE_COUNT_FILE: list, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.ok(fs.existsSync(list), `${script}: nothing was recorded\n${r.stderr}`);
  const records = fs.readFileSync(list, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  // The command's own process is the one Node started with the entry script; any other record is a Node process it started.
  const own = records.filter((record) => pluginRelative(record.main) === `scripts/${script}`);
  assert.equal(own.length, 1, `${script}: one process ran the entry script`);
  const children = records.filter((record) => record !== own[0]).map((record) => `${record.main} (pid ${record.pid}, started by ${record.ppid})`);
  const loaded = own[0].loaded.map(pluginRelative).filter((m) => m !== null);
  const atFirstOutput = own[0].first === null ? null : own[0].first.map(pluginRelative).filter((m) => m !== null);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, loaded, atFirstOutput, children };
}

function appFolder(change = null) {
  const dir = makeTempDir('command-module-count-');
  fs.mkdirSync(path.join(dir, 'app'));
  const sample = path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json');
  if (change) fs.writeFileSync(path.join(dir, 'app', 'app-spec.json'), JSON.stringify(change(JSON.parse(fs.readFileSync(sample, 'utf8'))), null, 2));
  else fs.copyFileSync(sample, path.join(dir, 'app', 'app-spec.json'));
  return { dir, spec: `@${path.join(dir, 'app', 'app-spec.json')}` };
}
const DRY_PLAN = (spec, ...more) => ['--env', 'https://contoso.crm.dynamics.com', '--spec', spec, '--no-live-plan', ...more];

function assertWithinPins(name, { loaded, atFirstOutput, children }) {
  assert.deepEqual(children, [], `${name} started a Node process of its own: its modules are a cost these pins do not count`);
  assert.deepEqual(HOST_SIGNED_ONLY.filter((m) => loaded.includes(m)), [], `${name} loaded a host-signed read's module`);
  assert.ok(atFirstOutput !== null, `${name} wrote something (control)`);
  for (const [when, files] of [['at first output', atFirstOutput], ['at exit', loaded]]) {
    const request = files.indexOf('engine/transport/dataverse-requests.js');
    const reader = files.indexOf('engine/transport/change-set-answer.js');
    assert.equal(reader, request < 0 ? -1 : request - 1, `${name} ${when}: the change-set reader loads only with and just before its request module`);
  }
  if (process.env.MODULE_COUNT_PRINT === '1') process.stderr.write(`${name}: ${atFirstOutput.length} at first output, ${loaded.length} at exit\n`);
  const advice = 'Require what the command does not need at start where it is first used (engine/support/lazy-functions.js), or, when the new '
    + 'module is needed by every run, raise the pin and say why.';
  assert.ok(atFirstOutput.length <= PINS[name].first, `${name} had loaded ${atFirstOutput.length} plugin modules at its first output, more than its pin of ${PINS[name].first}. ${advice} Loaded:\n${atFirstOutput.join('\n')}`);
  assert.ok(loaded.length <= PINS[name].exit, `${name} loaded ${loaded.length} plugin modules by its exit, more than its pin of ${PINS[name].exit}. ${advice} Loaded:\n${loaded.join('\n')}`);
  // The raw request command's pins are exact: its send rule may load no module it did not, and a count that fell would hide one that
  // was swapped in for another.
  if (EXACT.has(name)) assert.deepEqual([atFirstOutput.length, loaded.length], [PINS[name].first, PINS[name].exit], `${name}: its modules at first output and at exit`);
}
const EXACT = new Set(['raw request usage', 'raw request refused path']);

test('a usage answer of the build command loads no engine, no operation, no build facade and no build writer', () => {
  const { dir } = appFolder();
  const ran = run('build-model-app.js', ['--help'], dir);
  assert.equal(ran.status, 1, ran.stderr);
  assert.match(ran.stderr, /Usage: node scripts\/build-model-app\.js/);
  assertWithinPins('help', ran);
  const { loaded } = ran;
  assert.ok(loaded.includes('scripts/build-model-app.js'), 'the build command ran (control)');
  // The workspace binding and the configuration guard ARE loaded with the build command, on purpose: a module of theirs that cannot be
  // loaded stops the command as it loads, before any sign-in (build-host-entrance.test.js).
  for (const never of [...VERIFY_ONLY, 'scripts/host/sdk-build.js', 'engine/index.js', SDK_FAMILIES, BUILD_APPLY_TOKEN]) {
    assert.ok(!loaded.includes(never), `--help loaded ${never}`);
  }
  assert.deepEqual(operationFilesOf(loaded), [], '--help loaded an operation\'s descriptor');
  assert.deepEqual(loaded.filter((m) => m.startsWith('engine/build/writer/')), [], '--help loaded the build writer');
});

test('a lint loads the lint operation\'s descriptor and no other operation\'s', () => {
  const { dir, spec } = appFolder();
  const ran = run('lint-app-spec.js', ['--spec', spec, '--json'], dir);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(JSON.parse(ran.stdout).ok, true, ran.stdout);
  assertWithinPins('lint', ran);
  // No operation's file requires another's: the validation profiles the lint takes are the contract's.
  assert.deepEqual(operationFilesOf(ran.loaded), ['engine/operations/spec-lint.js']);
});

// A small app (helpers/memory-budget.js `small`), beside the sample: a plan's size changes what it prints, not what it loads.
function smallFolder() {
  const dir = makeTempDir('command-module-count-small-');
  return { dir, spec: `@${generate('small', dir)}` };
}
function assertPlanned(name, ran) {
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /"ok":true,"dryRun":true,"livePlan":false/);
  assertWithinPins(name, ran);
  const { loaded } = ran;
  assert.ok(!loaded.includes(BUILD_APPLY_TOKEN), 'a dry plan does not mint a build apply token');
  assert.deepEqual(VERIFY_ONLY.filter((m) => loaded.includes(m)), [], 'a plan verifies nothing, so it loads no part of the verify command');
  assert.ok(!loaded.includes(GRANT_KEYS), 'a plan that declares no grant and is handed no grant approval loaded the approval-key module');
  // The plan operation's descriptor, with the option list it shares with app.build (engine/operations/shared/); no other operation.
  assert.deepEqual(operationFilesOf(loaded), ['engine/operations/app-plan.js']);
  assert.ok(loaded.includes('engine/operations/shared/plan-options.js'), 'the plan\'s options are loaded with its descriptor (control)');
  for (const needed of PLAN_NEEDS) assert.ok(loaded.includes(needed), `the plan loaded ${needed} (control)`);
}

for (const [what, folder] of [['the sample app', appFolder], ['a small app', smallFolder]]) {
  test(`the ordinary offline plan of ${what} loads the plan operation's descriptor, no other operation's and no part that only builds`, () => {
    const { dir, spec } = folder();
    const ran = run('build-model-app.js', DRY_PLAN(spec), dir);
    assertPlanned('dry plan', ran);
    for (const [group, files] of Object.entries(BUILD_ONLY)) assert.deepEqual(files.filter((m) => ran.loaded.includes(m)), [], `the offline plan loaded ${group}`);
    // The writer's three parts it does load hold rules every plan runs; the rest of the writer is for a build.
    assert.deepEqual(ran.loaded.filter((m) => /^(engine\/build\/writer|scripts\/host\/build-writer)\//.test(m)).sort(),
      ['engine/build/writer/call-inputs.js', 'engine/build/writer/common.js', 'engine/build/writer/halt-debts.js']);
  });

  test(`an offline plan of ${what} outside the ordinary command line is made over the whole composition, within the ceiling it always had`, () => {
    const { dir, spec } = folder();
    const ran = run('build-model-app.js', DRY_PLAN(spec, '--publish'), dir);
    assertPlanned('dry plan, whole composition', ran);
    // The writer is loaded whole, with the command's facade: every part a build step runs is there by the time the plan exits.
    for (const [group, files] of Object.entries(BUILD_ONLY)) assert.deepEqual(files.filter((m) => !ran.loaded.includes(m)), [], `the whole composition did not load ${group}`);
  });
}

// The approval-key module loads where it is first needed. These two are what makes it needed in a plan, each in a fresh process.
test('a plan with a grant on a table the spec does not create prints the grant\'s exact approval key', () => {
  const { dir, spec } = appFolder((sample) => ({ ...sample, personas: [PERSONA] }));
  const ran = run('build-model-app.js', DRY_PLAN(spec), dir);
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /"ok":true,"dryRun":true,"livePlan":false/);
  assert.ok(ran.stderr.includes(`Persona role 'Kitchen Planner': contoso_project \u2014 read at businessUnit. needs: --authorize ${PERSONA_KEY}\n`), ran.stderr);
  assert.ok(ran.loaded.includes(GRANT_KEYS), 'the plan loaded the approval-key module to show the key (control)');
});

test('a grant approval handed to a plan whose spec declares no grant is refused, with the token and the reason', () => {
  const { dir, spec } = appFolder();
  const ran = run('build-model-app.js', DRY_PLAN(spec, '--authorize', PERSONA_KEY), dir);
  assert.equal(ran.status, 1, ran.stderr);
  assert.equal(ran.stdout, '');
  assert.ok(ran.stderr.startsWith(`\u2717 --authorize: --authorize ${PERSONA_KEY} matched no grant in this App Spec (no declared grant gives that role access to 'contoso_project')\nUsage: node scripts/build-model-app.js `), ran.stderr);
  assert.ok(ran.loaded.includes(GRANT_KEYS), 'the token was checked by the approval-key module (control)');
});

for (const [name, script] of [['verify', 'verify-model-app.js'], ['download', 'download-model-app.js']]) {
  test(`a usage answer of the ${name} command loads no engine and no operation`, () => {
    const { dir } = appFolder();
    const ran = run(script, ['--help'], dir);
    assert.equal(ran.status, 1, ran.stderr);
    assert.match(ran.stderr, /Usage/);
    assertWithinPins(name, ran);
    assert.ok(ran.loaded.includes(`scripts/${script}`), `the ${name} command ran (control)`);
    assert.ok(!ran.loaded.includes('engine/index.js'), `${script} --help constructed the engine`);
    assert.ok(!ran.loaded.includes(SDK_FAMILIES), `${script} --help loaded ${SDK_FAMILIES}`);
    assert.deepEqual(operationFilesOf(ran.loaded), []);
  });
}

test('the raw request command answers its usage, and refuses a path that leaves the Web API root, with the modules it always loaded', () => {
  const { dir } = appFolder();
  const usage = run('dataverse-request.js', [], dir);
  assert.equal(usage.status, 1, usage.stderr);
  assert.match(usage.stderr, /Usage/);
  assertWithinPins('raw request usage', usage);
  const refused = run('dataverse-request.js', ['https://contoso.crm.dynamics.com', 'POST', '../x', '--body', '{}'], dir);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /leaves the Dataverse Web API root/);
  assertWithinPins('raw request refused path', refused);
  for (const ran of [usage, refused]) {
    assert.ok(ran.loaded.includes('scripts/dataverse-request.js'), 'the raw request command ran (control)');
    assert.ok(!ran.loaded.includes('engine/index.js'), 'the raw request command constructed the engine');
  }
});

// The counter itself: a file is counted when its load returns, whatever the cache holds by then. A module that takes itself out of
// the cache while it is evaluated loaded all the same - and one whose evaluation threw did not.
test('the counter counts a module that removed itself from the cache as it loaded, and not one whose load threw', () => {
  const dir = makeTempDir('module-counter-');
  fs.writeFileSync(path.join(dir, 'evicts-itself.js'), 'delete require.cache[__filename]; module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'throws.js'), 'throw new Error("no");\n');
  fs.writeFileSync(path.join(dir, 'plain.js'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(dir, 'main.js'), 'require("./evicts-itself.js"); require("./plain.js"); try { require("./throws.js"); } catch { /* counted as not loaded */ } process.stdout.write("done\\n"); require("node:fs");\n');
  const list = path.join(dir, 'count.jsonl');
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = spawnSync(process.execPath, [path.join(dir, 'main.js')], { cwd: dir, encoding: 'utf8', timeout: 60000, env: { ...env, NODE_OPTIONS: `--require "${PRELOAD}"`, MODULE_COUNT_FILE: list } });
  assert.equal(r.status, 0, r.stderr);
  const [record] = fs.readFileSync(list, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const names = (files) => files.map((file) => path.basename(file)).filter((name) => name !== 'module-count-preload.js').sort();
  assert.deepEqual(names(record.loaded), ['evicts-itself.js', 'main.js', 'plain.js']);
  assert.deepEqual(names(record.first), ['evicts-itself.js', 'main.js', 'plain.js']);
});
