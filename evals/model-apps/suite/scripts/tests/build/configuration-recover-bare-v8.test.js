'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The configuration recovery rules (engine/features/configuration/configuration-recovery-run.js and -arguments.js) and the operation
// configuration.recover reach no Node global. Three proofs:
//
// - Each loads in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) and exports there
//   what it exports on Node, by name, type and arity.
// - The operation loaded in that bare context, handed the Node host's environment over an org held in memory, makes the same port calls
//   (by member and argument count), sends the same requests and answers the same as the operation loaded on Node: inspect, prepare and
//   resolve after a create whose answer was lost, and a refused input (no port called).
// - The recovery pins (every fault position and kind, every argument form, the quarantine, a second process holding the lease, the
//   redaction) and the dispatcher's pins run again, unchanged, with these modules loaded with every global a fresh V8 context lacks
//   shadowed (helpers/bare-engine-swap.js), and pass; with a `process` read planted in the rule they fail, so it is the swapped code
//   they ran. The pins are dealt over files by group (helpers/configuration-recover-cases.js GROUPS), and each group runs bare in a
//   child and a test file of its own: configuration-recover-bare-v8-sample, -redaction and -switches. In one child, the dispatcher's
//   pins took more than the 60 s the child gives a file on a slow Windows runner and were cut off. This file holds the planted
//   failure and the guard that the split lost no pin file, test or case table.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { runSwapped } = require('../helpers/bare-engine-swap.js');
const { faultedState, copyApp } = require('../helpers/configuration-recovery-pins.js');
const { createConfigOrg } = require('../helpers/fake-config-org.js');
const { CODES } = require('../../../../../../plugins/model-apps/engine/errors.js');

const ROOT = path.resolve(PLUGIN_ROOT);
const { MODULES, splitGuard } = require('../helpers/configuration-recover-cases.js');

const MOVED = MODULES;
const RULE = 'features/configuration/configuration-recovery-run.js';
const RUN_ANCHOR = 'async function run(ports, deps, defaults, track, parse) {';

const shapes = (exports) => Object.keys(exports).sort().map((k) => [k, typeof exports[k], typeof exports[k] === 'function' ? exports[k].length : null]);

test('the recovery rules, their ports and the operation load in a bare V8 context and export what they export on Node', () => {
  const { exports } = loadBare(Object.fromEntries(MOVED.map((rel) => [rel, rel])));
  for (const rel of MOVED) assert.equal(JSON.stringify(shapes(exports[rel])), JSON.stringify(shapes(require(path.join(PLUGIN_ROOT, 'engine', rel)))), rel);
});

// The operation `op` (as loaded on Node, or in the bare context) over a copy of the faulted app folder and a fresh memory org: every
// environment call by member and argument count, the requests the org saw, the warnings and the answers, paths and tokens normalised.
async function drive(op, state, name) {
  require('../../../../../../plugins/model-apps/scripts/configuration-recovery.js');
  const { registeredRecoveryHost } = require('../../../../../../plugins/model-apps/scripts/host/configuration-recovery-node.js');
  const sdkHttp = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const snapshot = JSON.parse(fs.readFileSync(state.orgFile, 'utf8'));
  const org = createConfigOrg({
    tables: [{ logicalName: 'contact', attributes: ['emailaddress1', 'lastname'] }],
    solution: { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso', id: snapshot.solutionId },
  });
  for (const [set, rows] of snapshot.sets) {
    org.sets.get(set).clear();
    for (const [id, row] of rows) org.sets.get(set).set(id, row);
  }
  const host = {
    ...registeredRecoveryHost(),
    httpClient: (origin) => sdkHttp.createAzHttpClient(origin, { getToken: () => 'test-token-0123456789abcdef', sleep: async () => {}, request: (req) => org.request(req) }),
  };
  const calls = [];
  const environment = Object.fromEntries(Object.entries(host).map(([member, fn]) => [member, (...args) => {
    calls.push(`${member}/${args.length}`);
    return fn(...args);
  }]));
  const appDir = copyApp(state, name);
  const warnings = [];
  const failure = (code, message, extra = {}) => ({ refused: { code, message, ...extra } });
  // As the engine runs it: admitted first (its types are the snapshot's here), then run.
  const run = (input) => {
    const admitted = op.admit(JSON.parse(JSON.stringify(input)));
    if (!Array.isArray(admitted) || admitted.length) return { refused: { code: 'INVALID_INPUT', admitted } };
    return op.run({ input: JSON.parse(JSON.stringify(input)), ports: { environment }, failure, warn: (text) => warnings.push(text), CODES });
  };
  const answers = [];
  const base = { appDir, env: state.origin };
  answers.push(await run({ command: 'inspect', ...base }));
  // What the rule throws is the operation's stop, as the command line prints it.
  if (answers[0].refused) throw new Error(answers[0].refused.message);
  answers.push(await run({ command: 'inspect', ...base, unit: 'x' }));
  const unit = answers[0].units.find((u) => u.state === 'open');
  const resolution = { ...base, unit: unit.unitId, resolution: 'accept-current', deploymentSettings: state.settingsFile };
  const prepared = await run({ command: 'prepare', ...resolution });
  answers.push(prepared);
  answers.push(await run({ command: 'resolve', ...resolution, approvalToken: prepared.approvalToken, acceptCurrentPrivateState: true }));
  answers.push(await run({ command: 'inspect', ...base }));
  const text = JSON.stringify({ calls, warnings, answers, requests: org.requests.map((r) => [r.method, r.path, r.status]) });
  return text.split(JSON.stringify(appDir).slice(1, -1)).join('<app>').split(prepared.approvalToken).join('<token>');
}

test('the operation in a bare V8 context calls the same ports, sends the same requests and answers the same as on Node', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-bare-'));
  try {
    const state = await faultedState(tmp, 'lost', 3);
    const onNode = await drive(require('../../../../../../plugins/model-apps/engine/operations/configuration-recover.js'), state, 'app-node');
    const { exports } = loadBare({ op: 'operations/configuration-recover.js' });
    const bare = await drive(exports.op, state, 'app-bare');
    assert.equal(bare, onNode);
    const seen = JSON.parse(onNode);
    assert.ok(seen.requests.length > 0 && seen.requests.every(([method]) => method === 'GET'), 'it read the org, with GETs only');
    assert.equal(seen.answers[1].refused.code, 'INVALID_INPUT');
    assert.ok(seen.answers[3].refused.outcome === 'partial', 'the resolution completed');

    // A `process` read planted in the rule makes the bare run throw where the Node run answered.
    const planted = loadBare({ op: 'operations/configuration-recover.js' }, {
      transform: (abs, source) => (abs === path.join(PLUGIN_ROOT, 'engine', RULE) ? source.replace(RUN_ANCHOR, `${RUN_ANCHOR} void process.pid;`) : source),
    });
    await assert.rejects(drive(planted.exports.op, state, 'app-planted'), /process is not defined/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

splitGuard();

test('the recovery pins fail over the swapped modules with a Node global planted in the rule', () => {
  // The pins' passing runs over the same swap are the group files' (configuration-recover-bare-v8-<group>.test.js).
  const mutant = runSwapped({ modules: MODULES, suites: ['configuration-recovery-pins', 'configuration-recovery-pins-redaction'], mutant: { file: RULE, anchor: RUN_ANCHOR } });
  assert.notEqual(mutant.status, 0, mutant.out.slice(-2000));
  assert.ok(mutant.fail > 0, mutant.out.slice(-2000));
  // The pins run the command in a child of their own, whose stderr they compare rather than print: the cause is shown on one such
  // child, run with the same swap and the same plant.
  const { spawnSync } = require('node:child_process');
  const swap = path.join(SORTED_TESTS_DIR, 'helpers', 'bare-engine-swap.js').replace(/\\/g, '/');
  const env = { ...process.env, MODEL_APPS_BARE_SWAP: JSON.stringify(MODULES), MODEL_APPS_BARE_SWAP_MUTANT: JSON.stringify({ file: RULE, anchor: RUN_ANCHOR }), NODE_OPTIONS: `--require "${swap}"` };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'configuration-recovery.js'), 'inspect', '--app-dir', ROOT], { env, encoding: 'utf8', timeout: 60000 });
  assert.notEqual(child.status, 0);
  assert.match(`${child.stdout}${child.stderr}`, /process is not defined|reading 'pid'/);
});
