'use strict'; // @test area=engine-core layer=unit kind=behaviour
// solution.settings runs in a bare V8 realm with no Node — the engine bundled from an engine folder whose generated registry lists
// it (helpers/registered-engine.js), evaluated in a strict realm that throws on any Node global (helpers/strict-sdk-realms.js
// engineRealm) — and asks its ports the same things in the same order, sends the same requests, writes the same file and answers
// the same as on Node: for a read (a template), writes (an import taken at once; one refused with 429 SolutionConcurrencyFailure,
// its job read, then sent again and taken; one whose answer was lost, its job's log then read), refused writes (the platform refuses
// the import; a settings file that is not JSON; a files hand-in that rejects later), a host whose tokens() answers null, and
// requests the command cannot run.
//
// The ports are the memory world of helpers/solution-settings-vectors.js: one self-contained function, so its SOURCE is evaluated
// in the realm (as the realm's URL parser is) and the realm's run never calls back into Node. Its environment client is the REAL
// long-action policy (engine/features/solution/settings-transport.js) over a memory socket: on Node the module the engine loads,
// in the realm the one bundled in the SAME module graph as the engine (so the marks it keeps, COMPOSED_MESSAGE, are the engine's).
// What the world records — every request at the socket, every wait, every port call, every file written, and the answer — crosses
// as JSON text only. The operation's implementation is loaded on its first run (engine/operations/solution-settings.js), so the
// bundle must carry it: a run that answers proves it does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm, disposeSdkRealm } = require('./helpers/strict-sdk-realms.js');
const { settingsWorld, settingsWorldOver } = require('./helpers/solution-settings-vectors.js');
const { createEngine } = require('../../../../../plugins/model-apps/engine/index.js');

const { engineDir } = registeredEngine();
test.after(disposeSdkRealm);

const OPTIONS = { profile: 'local', capabilities: ['environment', 'files'], diagnostics: 'full' };

// Evaluated in the engine realm: the memory world made there from its source over the realm's transport, the engine run over it,
// and what it recorded as text.
function compose(engineApi, transport, world, options) {
  return (scenario) => {
    const made = world(transport, scenario);
    return engineApi.createEngine(made.ports, JSON.parse(options)).run({ op: 'solution.settings', input: made.input }).then(made.record);
  };
}

async function onNode(scenario) {
  const made = settingsWorld(scenario);
  return made.record(await createEngine(made.ports, OPTIONS).run({ op: 'solution.settings', input: made.input }));
}

let bare;
function inRealm() {
  if (bare) return bare;
  const { realm, api, transport } = engineRealm({ root: engineDir, more: { api: 'index.js', transport: 'features/solution/settings-transport.js' } });
  const world = realm.evaluate(`(${settingsWorldOver.toString()})`, { filename: 'solution-settings-world.js', owner: 'driver' });
  const run = realm.evaluate(`(${compose.toString()})`, { filename: 'solution-settings-compose.js', owner: 'driver' })(api, transport, world, JSON.stringify(OPTIONS));
  bare = { realm, run };
  return bare;
}

const requests = (r) => r.trail.filter((c) => c.request).map((c) => `${c.request.method} ${c.request.url.replace(/^.*\/api\/data\/v9\.2\//, '')}`);
const ports = (r) => r.trail.filter((c) => c.port).map((c) => c.port);
const JOB_1 = '00000000-0000-4000-8000-000000000001';
const JOB_2 = '00000000-0000-4000-8000-000000000002';
const refusedAs = (code) => (r) => !r.answer.ok && r.answer.error.code === code;

const CASES = [
  ['a read: a template exported from the environment and staged', 'template',
    (r) => r.answer.ok && r.answer.result.source === 'sdk' && r.written['/work/settings.json'].length > 0
      && JSON.stringify(requests(r)) === JSON.stringify(['POST ExportSolution', 'POST StageSolution'])],
  ['a write: an import the platform took at once', 'import',
    (r) => r.answer.ok && r.answer.result.importJobId === JOB_1 && JSON.stringify(requests(r)) === JSON.stringify(['POST ImportSolution'])],
  ['a write: an import refused with 429 SolutionConcurrencyFailure, its job read (404), then sent again under a new job and taken', 'import-resent',
    (r) => r.answer.ok && r.answer.result.importAttempts === 2 && r.answer.result.importJobId === JOB_2
      && JSON.stringify(requests(r)) === JSON.stringify(['POST ImportSolution', `GET importjobs(${JOB_1})?$select=importjobid,completedon,data`, 'POST ImportSolution'])
      && r.trail.some((c) => c.wait === 10000)
      && r.trail.filter((c) => c.request && c.request.method === 'POST').map((c) => JSON.parse(c.request.body).ImportJobId).join() === `${JOB_1},${JOB_2}`],
  ['a write whose answer was lost: not sent again, its job\'s log read, the failure names the job', 'import-lost',
    (r) => refusedAs('OPERATION_FAILED')(r) && /got no answer/.test(r.answer.error.message) && r.answer.error.message.includes(JOB_1)
      && JSON.stringify(requests(r)) === JSON.stringify(['POST ImportSolution', `GET importjobs(${JOB_1})?$select=data`])],
  ['a refused write: the platform refuses the import, and its job log says why', 'import-refused',
    (r) => !r.answer.ok && r.trail.some((c) => c.port === 'readJobLogFailure') && /cto_flow failed to import/.test(r.answer.error.message)],
  ['a refused write: the settings file is not JSON, and nothing is sent', 'import-bad-settings', (r) => !r.answer.ok && !r.trail.some((c) => c.port === 'sdkFirst')],
  ['files hand-ins that answer promises are awaited: success only once the write has installed the file', 'template-async',
    (r) => r.answer.ok && typeof r.written['/work/settings.json'] === 'string'],
  ['a refused preflight that rejects later prevents every effect', 'template-out-refused-async',
    (r) => !r.answer.ok && /already exists/.test(r.answer.error.message) && JSON.stringify(ports(r)) === JSON.stringify(['checkOutTarget'])],
  ['a write that rejects later is the run\'s failure, not a success', 'template-write-refused-async',
    (r) => !r.answer.ok && /refused the write/.test(r.answer.error.message) && Object.keys(r.written).length === 0],
  ['tokens() answering null is refused, typed, after the file preflights and before the environment is asked anything', 'import-tokens-null',
    (r) => refusedAs('CAPABILITY_UNAVAILABLE')(r) && JSON.stringify(ports(r)) === JSON.stringify(['readSettingsBytes']) && requests(r).length === 0],
  ['tokens() answering a proxy around the Set is refused the same way: checked by the Set operations the run uses, before any send', 'import-tokens-proxy',
    (r) => refusedAs('CAPABILITY_UNAVAILABLE')(r) && JSON.stringify(ports(r)) === JSON.stringify(['readSettingsBytes']) && requests(r).length === 0],
  ['tokens() answering an object that is only tagged as a Set is refused the same way', 'import-tokens-lookalike',
    (r) => refusedAs('CAPABILITY_UNAVAILABLE')(r) && JSON.stringify(ports(r)) === JSON.stringify(['readSettingsBytes']) && requests(r).length === 0],
  ['an import without an environment, a package or a settings file is refused before any port is asked', 'import-empty',
    (r) => refusedAs('INVALID_INPUT')(r) && r.trail.length === 0],
  ['a template with no out file is refused before any port is asked', 'template-empty', (r) => refusedAs('INVALID_INPUT')(r) && r.trail.length === 0],
  ['a template naming both a solution and a package is refused before any port is asked', 'template-both', (r) => refusedAs('INVALID_INPUT')(r) && r.trail.length === 0],
  ['an import whose environment, package or settings file is blank is refused, as the command line refuses a flag that requires a value', 'import-blank',
    (r) => refusedAs('INVALID_INPUT')(r) && /'env' requires a value/.test(r.answer.error.message) && r.trail.length === 0],
  ['a template whose out file is blank is refused before any port is asked', 'template-blank-out',
    (r) => refusedAs('INVALID_INPUT')(r) && /'outPath' requires a value/.test(r.answer.error.message) && r.trail.length === 0],
  ['a template whose environment is blank is refused, not made offline by pac', 'template-blank-env',
    (r) => refusedAs('INVALID_INPUT')(r) && /'env' requires a value/.test(r.answer.error.message) && r.trail.length === 0],
];

for (const [label, scenario, shows] of CASES) {
  test(`solution.settings in a bare V8 realm asks, sends, writes and answers as on Node: ${label}`, async () => {
    const node = await onNode(scenario);
    assert.ok(shows(JSON.parse(node)), `${scenario}: the Node run answered something else: ${node.slice(0, 1200)}`);
    const { realm, run } = inRealm();
    const mark = realm.events ? realm.events.length : 0;
    const realmText = await run(scenario);
    assert.equal(realmText, node, `${scenario}: the bare realm's run differs from Node's`);
    // Nothing in the run reached for a global the strict realm traps (a Node global, a timer, an ambient read).
    if (realm.events) assert.deepEqual(realm.events.slice(mark).filter((e) => e.owner !== 'driver'), [], `${scenario}: the run touched a trapped global`);
  });
}
