'use strict'; // @test area=build layer=entry kind=behaviour
// Which build route a run takes when it names no host: host/build-host-select.js chooses from the invocation alone, at the entrance of
// runBuildCommand (build-model-app.js). An apply without a push preview runs on the engine host; a plan and a preview on the plan host (a
// read-only session of the engine's transport, host/build-plan-host.js); an apply asking for a push preview, which the command line cannot
// make, is refused. Nothing in the environment chooses it. These tests drive the real selector; the entry-level
// runs live in build-entry-switch.test.js and the command line in build-route-ignored-cli.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const { buildHostOf } = require('../host/build-host-select.js');
const { buildGraph, closureOf } = require('./helpers/architecture.js');

const OPERATIONS = Object.freeze([
  ['an apply', Object.freeze({ apply: true }), 'engine'],
  ['a plan', Object.freeze({ apply: false }), 'plan'],
  ['a preview', Object.freeze({ apply: false, previewPush: true }), 'plan'],
  ['an apply asking for a push preview', Object.freeze({ apply: true, previewPush: true }), 'refused'],
]);

// One selection with no host named: which host it chose, how often it asked for the engine and the plan host, and every name it looked up in the
// environment (process.env swapped for a recording view of itself for the call alone).
function select(opts) {
  const engine = Object.freeze({ host: 'engine' });
  const plan = Object.freeze({ host: 'plan' });
  let asked = 0;
  let planAsked = 0;
  const looked = [];
  const real = process.env;
  const note = (key) => { looked.push(String(key)); };
  process.env = new Proxy(real, {
    get(t, key) { note(key); return Reflect.get(t, key); },
    has(t, key) { note(key); return Reflect.has(t, key); },
    getOwnPropertyDescriptor(t, key) { note(key); return Reflect.getOwnPropertyDescriptor(t, key); },
    ownKeys(t) { note('(keys)'); return Reflect.ownKeys(t); },
  });
  let host;
  try {
    host = buildHostOf({ opts: { ...opts } }, { engine: () => { asked += 1; return engine; }, plan: () => { planAsked += 1; return plan; } });
  } catch (error) {
    host = error.code;
  } finally {
    process.env = real;
  }
  return { chosen: host === engine ? 'engine' : host === plan ? 'plan' : host === 'build-host-refused' ? 'refused' : 'neither', asked, planAsked, looked };
}

test('an unnamed apply runs on the engine host, a plan or a preview on the plan host, and an apply asking for a push preview is refused; each host is asked for only for its own runs', () => {
  for (const [what, opts, route] of OPERATIONS) {
    const seen = select(opts);
    assert.deepStrictEqual([seen.chosen, seen.asked, seen.planAsked], [route, route === 'engine' ? 1 : 0, route === 'plan' ? 1 : 0], what);
  }
});

test('the selection reads nothing from the environment, and a build-route variable of any value changes nothing', () => {
  const VARIABLE = 'POWER_PLATFORM_SKILLS_MODEL_APPS_BUILD_ROUTE';
  const had = Object.prototype.hasOwnProperty.call(process.env, VARIABLE);
  const was = process.env[VARIABLE];
  try {
    for (const value of [undefined, 'engine', 'ambient', '', 'Ambient', 'garbage']) {
      if (value === undefined) delete process.env[VARIABLE];
      else process.env[VARIABLE] = value;
      for (const [what, opts, route] of OPERATIONS) {
        const seen = select(opts);
        const label = `${what} with ${VARIABLE}=${JSON.stringify(value)}`;
        assert.strictEqual(seen.chosen, route, label);
        assert.deepStrictEqual(seen.looked, [], `${label}: nothing in the environment is looked at`);
      }
    }
  } finally {
    if (had) process.env[VARIABLE] = was;
    else delete process.env[VARIABLE];
  }
});

// Standalone verify, teardown and download choose no build route: the selector is not in what their command lines can load.
test('standalone verify, teardown and download cannot reach the build route selector', () => {
  const graph = buildGraph();
  assert.ok(closureOf(graph, 'scripts/build-model-app.js').has('scripts/host/build-host-select.js'), 'the build command reaches the selector (control)');
  for (const entry of ['scripts/verify-model-app.js', 'scripts/teardown-model-app.js', 'scripts/download-model-app.js']) {
    const reach = closureOf(graph, entry);
    assert.ok(reach.size > 1, `${entry} has a module graph (control)`);
    assert.ok(!reach.has('scripts/host/build-host-select.js'), `${entry} does not load the build route selector`);
  }
});
