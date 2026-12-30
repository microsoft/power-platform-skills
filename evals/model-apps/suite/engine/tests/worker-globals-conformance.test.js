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
// no port (spec.validate, spec.lint, spec.render) run there to the same envelopes as on Node; the engine composed from ONE capability
// object in the realm runs a read (table.list) and a write (solution.addPage) over in-realm memory capabilities to the same requests
// and envelopes as on Node (both cells are closed in the registered hosting profile, so that composition runs an engine copy with them
// on: helpers/registered-engine.js hostingOn), and a mutant of it per global the worker lacks, each reading that one, fails that comparison; and the realm recorded no reach outside the worker's globals —
// a failure lists each reach as `<kind> <global> at <engine file>:<line>`. The negative control reads two missing globals
// in a realm of its own and shows they are reported by name and module.

const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostedRealm, WORKER_GLOBALS } = require('./helpers/hosted-realm.js');
const node = require('../../../../../plugins/model-apps/engine/index.js');
const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();

const CATALOG = path.join(PLUGIN_ROOT, 'engine', 'operations', 'catalog');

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

// ---- one capability object ------------------------------------------------------------------------------------------------
// A host composes the engine from ONE object (engine/index.js createEngine(capabilities)): its profile, its services and each
// capability by name. The same composition runs here twice, once in the worker's globals over capabilities built in the realm
// and once on Node over the same ones built there, and the two answer and send the same: a read operation (table.list, over the
// environment's findTables) and a write (solution.addPage, over the in-memory Web API environment, to the pinned answers).
// `composeOneObject` is written to run in either realm: it names nothing outside its arguments but JSON, Promise and Object.
function composeOneObject(E, makeEnvironment) {
  'use strict';
  return function compose(setupText) {
    const setup = JSON.parse(setupText);
    const reads = [];
    const web = makeEnvironment({ origin: setup.origin, answers: setup.answers, token: setup.token });
    const findTables = function findTables(term, options) {
      reads.push([term === undefined ? null : term, options === undefined ? null : options]);
      const custom = Boolean(options && options.customOnly);
      return Promise.resolve(setup.tables.filter((t) => (!term || t.logicalName.indexOf(term) >= 0) && (!custom || t.isCustom)));
    };
    const engine = E.createEngine({
      profile: 'hosting',
      diagnostics: 'safe',
      url: { parse: function parse() { throw new TypeError('url: not offered to this run'); } },
      pluginVersion: '0.0.0-test',
      environment: Object.freeze({ origin: web.origin, request: web.request, ensureOk: web.ensureOk, findTables: findTables }),
    });
    return {
      run: (requestText) => engine.run(JSON.parse(requestText)).then((answer) => JSON.stringify(answer)),
      sent: () => JSON.stringify({ wire: web.wire(), reads: reads }),
    };
  };
}

const pinCases = require('../../scripts/tests/helpers/page-pin-cases.js');
const { createMemoryEnvironment, MEMORY_ENVIRONMENT_SOURCE } = require('./helpers/memory-environment.js');
const ADD_PAGE = pinCases.addPageCases().find((c) => c.id === 'pin/app-pages-refs');
const { positional: addPageArgs, flags: addPageFlags } = require('../../scripts/tests/helpers/entry-argv.js').parseArgs(ADD_PAGE.argv);
const listOf = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean);
const ONE_OBJECT_SETUP = JSON.stringify({
  origin: ADD_PAGE.argv[0],
  answers: ADD_PAGE.answers,
  token: pinCases.PIN_TOKEN,
  tables: [
    { logicalName: 'account', schemaName: 'Account', displayName: 'Account', isCustom: false },
    { logicalName: 'contoso_task', schemaName: 'contoso_Task', displayName: 'Task', isCustom: true },
  ],
});
// The registered hosting profile has table.list 'later' and solution.addPage off: the composition runs over an engine copy with both on,
// bundled into a worker realm of its own, and compared with that copy on Node.
const OPENED = require('./helpers/registered-engine.js').registeredEngine({ hostingOn: ['table.list', 'solution.addPage'] });
const opened = createHostedRealm({ root: OPENED.engineDir });
test.after(() => assert.deepEqual(opened.trespass(), [], 'the engine reached for a global the hosting worker does not have'));
const ONE_OBJECT_RUNS = [
  { op: 'table.list', input: { terms: ['contoso'], type: 'custom' } },
  { op: 'solution.addPage', input: { solutionUniqueName: addPageArgs[1], appId: addPageArgs[2], pageIds: listOf(addPageFlags['page-ids']), connectionRefs: listOf(addPageFlags['connection-refs']) } },
];

async function runOneObject(compose) {
  const host = compose(ONE_OBJECT_SETUP);
  const answers = [];
  for (const request of ONE_OBJECT_RUNS) answers.push(JSON.parse(await host.run(JSON.stringify(request))));
  return { answers, sent: JSON.parse(host.sent()) };
}
const inWorker = (realmed) => runOneObject(realmed.realm.evaluate(`(${composeOneObject})`, { filename: 'one-object-driver.js', owner: 'driver' })(
  realmed.engine, realmed.realm.evaluate(`(${MEMORY_ENVIRONMENT_SOURCE})({ now: () => Date.now() })`, { filename: 'memory-environment.js', owner: 'driver' })));

test('one capability object composes the engine in the worker\'s globals: a read and a write send and answer what they do on Node', async () => {
  const realm = await inWorker(opened);
  const onNodeRun = await runOneObject(composeOneObject(OPENED.engine, createMemoryEnvironment));
  for (const answer of realm.answers) assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(realm.answers.map((a) => a.op), ONE_OBJECT_RUNS.map((r) => r.op));
  assert.deepEqual(realm.sent.reads, [['contoso', { customOnly: true }]], 'the read reached the host\'s findTables once, with the custom option');
  assert.ok(realm.sent.wire.length > 0 && realm.sent.wire.every((r) => r.url.startsWith(`${ADD_PAGE.argv[0]}/api/data/v9.2/`)), 'the write sent its requests to the bound environment');
  assert.deepEqual(realm.answers, onNodeRun.answers);
  assert.deepEqual(realm.sent, onNodeRun.sent);
  assert.deepEqual(opened.trespass(), []);
  for (const name of opened.globalsRead()) assert.ok(WORKER_GLOBALS.includes(name), name);
});

// One mutant per global the worker lacks: each reaches for that one name from table.list's run, so a shim the realm let through for
// any of them would make its mutant answer as Node does, and fail here by that name.
const MISSING_GLOBALS = ['setInterval', 'queueMicrotask', 'fetch', 'AbortController', 'structuredClone', 'performance', 'DOMParser', 'TextEncoder'];
test('negative control: the same composition over an engine that reaches for any global the worker lacks fails the comparison, naming it', async () => {
  const RUN = 'return listTables(input, (term, options) => ports.environment.findTables(term, options));';
  const onNodeRun = await runOneObject(composeOneObject(OPENED.engine, createMemoryEnvironment));
  for (const name of MISSING_GLOBALS) {
    assert.ok(!WORKER_GLOBALS.includes(name), `${name} is not one of the worker's globals`);
    const mutant = createHostedRealm({
      root: OPENED.engineDir,
      mutate: (code) => {
        assert.equal(code.split(RUN).length, 2, 'the mutant edits table.list\'s run, once');
        return code.replace(RUN, `void ${name}; ${RUN}`);
      },
    });
    const realm = await inWorker(mutant);
    assert.notDeepEqual(realm.answers, onNodeRun.answers, `${name}: the mutant does not answer as the engine does on Node`);
    assert.equal(realm.answers[0].ok, false, name);
    assert.ok(mutant.trespass().some((line) => line.includes(` ${name} at engine/operations/table-list.js:`)), `${name}: ${mutant.trespass().join(' | ')}`);
  }
});
