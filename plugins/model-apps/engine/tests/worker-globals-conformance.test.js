'use strict'; // @test area=hosts layer=root kind=behaviour
// The engine as the hosting worker runs it: ONE classic script bundled from engine/index.js by the engine's own bundler (the
// hosted single-script bundle), evaluated in a fresh bare-V8 realm whose globals are exactly the worker's
// (helpers/hosted-realm.js WORKER_GLOBALS: a `window` stub with a location and a navigator but no maker config, `navigator`, a
// frozen `process` with an empty frozen `env`, a silent `console`, `setTimeout` / `clearTimeout`, `URL` / `URLSearchParams` by
// name, `crypto`), and nothing of Node's. No `setInterval`, `queueMicrotask`, `fetch`, `AbortController`, `structuredClone`,
// `performance`, `DOMParser` or global `TextEncoder`: a lookup of any name outside the set is recorded with the engine file and
// line that made it, and throws there (helpers/strict-realm.js, mode 'throw').
//
// Pinned: every operation's descriptor loads (the registry checks each one when the bundle is evaluated) and is described in
// the realm as on Node, under the hosting profile and the local one with every capability named; the three operations that need
// no port (spec.validate, spec.lint, spec.render) run there to the same envelopes as on Node; and the realm recorded no reach outside the worker's globals —
// a failure lists each reach as `<kind> <global> at <engine file>:<line>`. The negative control reads two missing globals
// in a realm of its own and shows they are reported by name and module.

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostedRealm, WORKER_GLOBALS } = require('./helpers/hosted-realm.js');
const node = require('../index.js');
const { OPERATIONS } = require('../operations/index.js');

const CATALOG = path.join(__dirname, '..', 'operations', 'catalog');

const hosted = createHostedRealm();

// Made in the realm, so nothing of this (Node) realm is handed to the engine there: strings cross in and out. The url service
// refuses (the worker offers URL by name only; an operation that needed it here would fail visibly), and the facts are fixed.
const DRIVER = `(function (E) {
  'use strict';
  const services = { url: { parse: function parse() { throw new TypeError('url: not offered to this run'); } }, facts: { pluginVersion: '0.0.0-test' } };
  const engineFor = (options) => E.createEngine({}, Object.assign({ services: services }, JSON.parse(options)));
  return {
    describe: (options) => JSON.stringify(engineFor(options).describe()),
    run: (options, request) => engineFor(options).run(JSON.parse(request)).then((answer) => JSON.stringify(answer)),
  };
})`;
const driver = hosted.realm.evaluate(DRIVER, { filename: 'worker-globals-driver.js', owner: 'driver' })(hosted.engine);
const onNode = (options) => node.createEngine({}, {
  services: { url: { parse() { throw new TypeError('url: not offered to this run'); } }, facts: { pluginVersion: '0.0.0-test' } },
  ...options,
});

const HOSTING = { profile: 'hosting', capabilities: [] };
const LOCAL = { profile: 'local', capabilities: [...node.CAPABILITIES, 'legacy'] };

test.after(() => assert.deepEqual(hosted.trespass(), [], 'the engine reached for a global the hosting worker does not have'));

test('every operation\'s descriptor loads in the worker\'s globals and is described there as on Node', () => {
  for (const options of [HOSTING, LOCAL]) {
    const inRealm = JSON.parse(driver.describe(JSON.stringify(options)));
    assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode(options).describe())), options.profile);
  }
  const local = JSON.parse(driver.describe(JSON.stringify(LOCAL)));
  assert.deepEqual(local.operations.map((o) => o.id), OPERATIONS.map((o) => o.id), 'the local profile describes every operation the registry lists');
  const bundled = new Set(hosted.bundle.modules.map((m) => m.path));
  // operations/catalog/<id>.json names each operation's module (null for a policy-only one, which has no module).
  const declared = fs.readdirSync(CATALOG).map((name) => JSON.parse(fs.readFileSync(path.join(CATALOG, name), 'utf8')));
  assert.equal(declared.filter((d) => d.module !== null).length, OPERATIONS.length);
  for (const { id, module } of declared.filter((d) => d.module !== null)) {
    assert.ok(bundled.has(`operations/${module}`), `${id}: operations/${module} is in the hosted single script`);
  }
  assert.deepEqual(hosted.trespass(), []);
});

// The operations that need no port and no capability: their whole run path is driven here. Every other operation's run needs files,
// an environment or the SDK (the report of this change lists them); those are pinned above by their descriptors only.
const SPEC = {
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
};
const RUNS = [
  { op: 'spec.validate', input: { spec: SPEC } },
  { op: 'spec.lint', input: { spec: SPEC } },
  { op: 'spec.render', input: { spec: SPEC, view: 'app' } },
];

test('the operations that need no port (spec.validate, spec.lint, spec.render) run in the worker\'s globals to the envelopes they answer on Node', async () => {
  for (const request of RUNS) {
    const inRealm = JSON.parse(await driver.run(JSON.stringify(HOSTING), JSON.stringify(request)));
    assert.equal(inRealm.ok, true, `${request.op}: ${JSON.stringify(inRealm)}`);
    assert.deepEqual(inRealm, JSON.parse(JSON.stringify(await onNode(HOSTING).run(request))), request.op);
    assert.deepEqual(hosted.trespass(), [], request.op);
  }
  // Only the worker's own globals were read, if any.
  for (const name of hosted.globalsRead()) assert.ok(WORKER_GLOBALS.includes(name), name);
});

test('negative control: a module that reads a global the worker lacks is reported by the global\'s name and the module', () => {
  const control = createHostedRealm({ entries: { cancel: 'ports/cancel.js' } });
  const probe = control.realm.evaluate('(function () {\n  try { return typeof queueMicrotask(() => {}); } catch { /* refused */ }\n  try { return setInterval; } catch { return \'refused\'; }\n})',
    { filename: 'probe.js', owner: 'engine' });
  assert.equal(probe(), 'refused');
  const reached = control.trespass();
  for (const name of ['queueMicrotask', 'setInterval']) {
    assert.ok(reached.some((line) => line.includes(` ${name} at probe.js:`)), `${name}: ${reached.join(' | ')}`);
  }
});
