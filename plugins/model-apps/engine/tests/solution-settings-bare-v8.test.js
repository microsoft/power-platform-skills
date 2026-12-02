'use strict'; // @test area=engine-core layer=unit kind=behaviour
// solution.settings runs in a bare V8 realm with no Node — the engine bundled from an engine folder whose generated registry lists
// it (helpers/registered-engine.js), evaluated in a strict realm that throws on any Node global (helpers/strict-sdk-realms.js
// engineRealm) — and asks its ports the same things in the same order, writes the same file and answers the same as on Node, for a
// read (a template), a write (an import) and refused writes (the platform refuses the import; a settings file that is not JSON).
//
// The ports are the memory world of helpers/solution-settings-vectors.js: one self-contained function, so its SOURCE is evaluated
// in the realm (as the realm's URL parser is) and the realm's run never calls back into Node. What the world records — every port
// call, every request the SDK would send, every file written, and the answer — crosses as JSON text only. The operation's
// implementation is loaded on its first run (engine/operations/solution-settings.js), so the bundle must carry it: a run that
// answers proves it does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm, disposeSdkRealm } = require('./helpers/strict-sdk-realms.js');
const { settingsWorld } = require('./helpers/solution-settings-vectors.js');
const { createEngine } = require('../index.js');

const { engineDir } = registeredEngine();
test.after(disposeSdkRealm);

const OPTIONS = { profile: 'local', capabilities: ['environment', 'files'], diagnostics: 'full' };

// Evaluated in the engine realm: the memory world made there from its source, the engine run over it, and what it recorded as text.
function compose(engineApi, world, options) {
  return (scenario) => {
    const made = world(scenario);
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
  const { realm, engineApi } = engineRealm({ root: engineDir });
  const world = realm.evaluate(`(${settingsWorld.toString()})`, { filename: 'solution-settings-world.js', owner: 'driver' });
  const run = realm.evaluate(`(${compose.toString()})`, { filename: 'solution-settings-compose.js', owner: 'driver' })(engineApi, world, JSON.stringify(OPTIONS));
  bare = { realm, run };
  return bare;
}

const CASES = [
  ['a read: a template exported from the environment and staged', 'template', (r) => r.answer.ok && r.answer.result.source === 'sdk' && r.written['/work/settings.json'].length > 0],
  ['a write: an import the platform refused once and took when it was sent again', 'import-resent', (r) => r.answer.ok && r.answer.result.importAttempts === 2],
  ['a refused write: the platform refuses the import, and its job log says why', 'import-refused', (r) => !r.answer.ok && r.trail.some((c) => c.port === 'readJobLogFailure')],
  ['a refused write: the settings file is not JSON, and nothing is sent', 'import-bad-settings', (r) => !r.answer.ok && !r.trail.some((c) => c.port === 'sdkFirst')],
];

for (const [label, scenario, shows] of CASES) {
  test(`solution.settings in a bare V8 realm asks, writes and answers as on Node: ${label}`, async () => {
    const node = await onNode(scenario);
    assert.ok(shows(JSON.parse(node)), `${scenario}: the Node run answered something else: ${node.slice(0, 400)}`);
    const { realm, run } = inRealm();
    const mark = realm.events ? realm.events.length : 0;
    const realmText = await run(scenario);
    assert.equal(realmText, node, `${scenario}: the bare realm's run differs from Node's`);
    // Nothing in the run reached for a global the strict realm traps (a Node global, a timer, an ambient read).
    if (realm.events) assert.deepEqual(realm.events.slice(mark).filter((e) => e.owner !== 'driver'), [], `${scenario}: the run touched a trapped global`);
  });
}
