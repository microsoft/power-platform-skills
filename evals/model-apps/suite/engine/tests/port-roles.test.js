'use strict'; // @test area=engine-core layer=unit kind=guard
// THE INVENTORY OF PORT METHODS AND ARGUMENT ROLES (fixtures/port-roles.json; scripts/tests/helpers/port-roles.js says what each
// part is and how it is written). An operation run through the public entry reaches its host in two ways, and the engine reads one
// of them: the port methods through which it TELLS the host something are a diagnostic exit, read by the engine's rule
// (redaction-engine-rule.test.js); the methods through which it ASKS the host to do work, what it hands them and the functions it
// lends them are the work itself, trusted and not read. This file holds the inventory to what it is written from:
//   - every port method an operation declares is in it, as told or asked; a method newly declared, or told apart otherwise, fails;
//   - every place a function is lent to an asked method has the kind its place gives it — a signer, a continuation, or a function
//     lent for the work — and the two signers a credentialed request hands (the host's transport builds the header) are there;
//   - the methods of a native run's invocation ports are in it, as the port CONTRACTS declare them — every way to write a
//     record, the ports a host need not offer — and a host that holds itself to the contracts offers none they do not declare;
//   - and the WATCH that keeps the roles current works: a function handed at a role the inventory does not list — however deep
//     in what was handed, in an array, in an object that holds itself — and a call that carries an argument more than the
//     inventory saw are written to the run's log (scripts/run-tests.js fails the run on either), and what is listed is not.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const { readInventory, declaredMethods, toldMethods, declaredInvocation, memoryHostMethods, kindOf } = require('../../scripts/tests/helpers/port-roles.js');
const { installPortRolesWatch } = require('../../scripts/tests/helpers/port-roles-watch.js');

const AGAIN = 'write the inventory again (scripts/tests/helpers/port-roles.js says how) and review what changed';

test('every port method an operation declares is in the inventory, as one that tells the host something or one that asks it to work', () => {
  const inventory = readInventory();
  const told = toldMethods();
  assert.deepEqual(inventory.told, told, `the methods that tell the host something are engine/redaction.js SINKS: ${AGAIN}`);
  assert.deepEqual(Object.keys(inventory.asked), declaredMethods().filter((name) => !told.includes(name)), `a port method was declared, removed or told apart otherwise: ${AGAIN}`);
  assert.ok(inventory.told.length > 0 && Object.keys(inventory.asked).length > 0);
  // Each told method is one an operation declares: a sink nothing declares would be read for nobody.
  for (const name of told) assert.ok(declaredMethods().includes(name), name);
});

test('every place a function is lent to a host has the kind its place gives it; a credentialed request lends its signer', () => {
  const { asked } = readInventory();
  let lent = 0;
  for (const [method, entry] of Object.entries(asked)) {
    assert.deepEqual(Object.keys(entry), ['args', 'lent'], method);
    assert.ok(entry.args === null || (Number.isInteger(entry.args) && entry.args >= 0), `${method}: args`);
    // A method no public-entry engine called in the suite has no role seen.
    if (entry.args === null) assert.deepEqual(entry.lent, {}, method);
    for (const [role, kind] of Object.entries(entry.lent)) {
      // 'arg1', 'arg1.tokens.get', an item of an array 'arg0.steps[].run', what a Map or a Set holds 'arg0.byName<>', a member
      // named by a symbol 'arg0.runner.Symbol(lagRefusals)', a key of a Map 'arg0.byFn<key>', or an object of a class lent whole, 'arg0{}'.
      assert.match(role, /^arg\d+(?:\.(?:[\w$]+|Symbol\([\w$. -]*\))|\[\]|<>|<key>)*(?:\{\})?$/, `${method} ${role}`);
      assert.equal(kind, kindOf(method, role), `${method} ${role}: ${AGAIN}`);
      assert.ok(['signer', 'continuation', 'lent'].includes(kind), `${method} ${role}`);
      lent += 1;
    }
  }
  assert.ok(lent > 0);
  // The signer is handed by design: the host's transport, not the engine, puts the token on the request.
  assert.equal(asked['environment.request'].lent['arg1.tokens.get'], 'signer');
  assert.equal(asked['environment.readAppAccess'].lent['arg2.tokens.get'], 'signer');
  // A lease's or a session's continuation: its answer goes to the host, and from the host back to the operation.
  assert.equal(asked['environment.withSession'].lent.arg0, 'continuation');
  assert.equal(asked['files.appLease'].lent.arg1, 'continuation');
  // The teardown's end lends the run's warning listener: the host's lease calls it with a message. No answer of the host's
  // comes back through it, so it is no continuation.
  assert.equal(asked['environment.endWarned'].lent.arg0, 'lent');
  assert.deepEqual(asked['environment.endFenced'].lent, {});
  // A function is listed at every place it is reached, however deep: the build's throttle is handed twice on one call.
  assert.equal(asked['environment.runChangedOnlyApply'].lent['arg0.deps.throttle.announce'], 'lent');
  assert.equal(asked['environment.runChangedOnlyApply'].lent['arg0.deps.buildDeps.throttle.announce'], 'lent');
});

test('the methods of a native run\'s invocation ports are in the inventory as the port contracts declare them, and no engine module tells its warn or progress sink', () => {
  const { invocation } = readInventory();
  const declared = declaredInvocation();
  assert.deepEqual(declared.unresolved, [], 'a port contract takes a method in a form the generator does not read (scripts/tests/helpers/port-roles.js declaredInvocation)');
  assert.deepEqual(Object.keys(invocation), declared.methods, AGAIN);
  assert.deepEqual(declared.sinks, ['warn', 'progress']);
  for (const [name, kind] of Object.entries(invocation)) assert.equal(kind, name === 'warn' || name === 'progress' ? 'sink' : 'work', name);
  // What no single host offers at once: both ways to write a record, the unguarded publication, and the ports a host may leave out.
  for (const name of ['compiler.load', 'managed.restore', 'records.publish', 'records.retire', 'records.createExclusive', 'records.replaceUnderLease', 'records.removeUnderLease', 'records.write', 'records.remove']) {
    assert.equal(invocation[name], 'work', name);
  }
  // A host that holds itself to the contracts (helpers/memory-host.js), in each way it can be made, offers no method the
  // contracts do not declare — so the names read from the contracts' source are the names a host's ports carry.
  const base = { credentials: 'engine', sources: { form: 'files', files: {} }, staging: {} };
  const grant = { owner: true, unguarded: { 'distrust-marker': ['create', 'retire'] } };
  const offered = new Set();
  for (const records of [{ owner: true }, { writes: 'cas', ...grant }, { writes: 'under-lease', ...grant }]) {
    for (const name of memoryHostMethods({ ...base, records })) {
      assert.ok(declared.methods.includes(name), `the in-memory host offers ${name}, which no port contract declares`);
      offered.add(name);
    }
  }
  for (const name of ['records.publish', 'records.retire', 'records.createExclusive', 'records.replaceUnderLease', 'records.removeUnderLease', 'records.write', 'http.tokens.read', 'records.owner.stamp']) {
    assert.ok(offered.has(name), `${name}: offered by no configuration tried`);
  }
  // The sinks are defined by the port contract (engine/ports/sinks.js) and taken with the host's ports; a native run warns through
  // the caller's `onWarning` hook, which the reading hands over. A module that starts to tell a sink must do it through the reading.
  const ENGINE = path.join(PLUGIN_ROOT, 'engine');
  const telling = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (entry.name !== 'tests') walk(path.join(dir, entry.name)); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const code = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      // `views.warn(…)`, `views.progress(…)`, or either taken out of the composed views: `const { warn } = composed.views`.
      if (/\bviews\.(?:warn|progress)\s*\(/.test(code) || /\{[^}]*\b(?:warn|progress)\b[^}]*\}\s*=\s*(?:composed\.)?views\b/.test(code)) telling.push(path.relative(ENGINE, path.join(dir, entry.name)));
    }
  };
  walk(ENGINE);
  assert.deepEqual(telling, []);
});

// The watch itself, in a process of its own with a log of its own: data.add, its run stood in, hands the environment's port a
// continuation the inventory lists, a function at a place it does not, one inside an object seven levels down, one in an array,
// one in an object that holds itself (named where it is first reached, and not again below itself: the walk ends), one in a Map. The inventory saw the
// method called with no argument: the call of two and the call of three are each a new position.
test('the watch writes a function handed at a role the inventory does not list, however deep, in an array or in an object that holds itself, and a call with an argument more; none that is listed', () => {
  const { asked } = readInventory();
  assert.equal(asked['environment.withSampleRun'].lent.arg0, 'continuation');
  assert.equal(asked['environment.withSampleRun'].args, 1);
  assert.equal(Object.keys(asked['environment.sampleRows'].lent).length, 0, 'the vehicle: a method that is lent nothing');
  assert.equal(asked['environment.sampleRows'].args, 0, 'the vehicle: a method seen called with no argument');
  const dir = makeTempDir('port-roles-');
  const watch = installPortRolesWatch(dir);
  try {
    const script = `
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      op.run = async ({ ports }) => {
        ports.environment.withSampleRun(() => 1);
        const self = { lends: () => 4, plain: [1, 'two'] };
        self.self = self;
        self.list = [self, { again: self }];
        ports.environment.sampleRows(() => 2, {
          nested: { deeper: { lends: () => 3 } }, plain: 'data',
          a: { b: { c: { d: { e: { f: { lends: () => 5 } } } } } },
          steps: [{ name: 'one' }, { run: () => 6 }, [() => 7]],
          self, byName: new Map([['x', { lends: () => 8 }]]),
        });
        ports.environment.sampleRows('data', { plain: 'data' }, 'one more');
        return {};
      };
      const environment = { sampleRows: () => ({}), withSampleRun: (fn) => fn(), emit() {}, line() {} };
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
        .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } })
        .then((answer) => { process.stdout.write(JSON.stringify(answer.ok)); });`;
    const child = spawnSync(process.execPath, ['-e', script], { env: watch.env(process.env), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, 'true', child.stderr);
    assert.deepEqual(watch.unlisted(), [
      'environment.sampleRows #2',
      'environment.sampleRows #3',
      'environment.sampleRows arg0',
      'environment.sampleRows arg1.a.b.c.d.e.f.lends',
      'environment.sampleRows arg1.byName<>.lends',
      'environment.sampleRows arg1.nested.deeper.lends',
      'environment.sampleRows arg1.self.lends',
      'environment.sampleRows arg1.steps[].run',
      'environment.sampleRows arg1.steps[][]',
    ]);
  } finally {
    watch.remove();
  }
});

// What the watch cannot pass over: a function at the end of a chain deeper than any stack, one on an array's own named member, one
// used as a Map's key — each written under its role — and a member it does not look into without running code of the host's (a
// getter) or that refuses to be looked into (a Proxy whose trap throws), written as `!unread`, which no inventory lists.
test('the watch names a function however deep the chain, on an array\'s named member and as a Map\'s key, and writes `!unread` for what it does not look into', () => {
  const dir = makeTempDir('port-roles-');
  const watch = installPortRolesWatch(dir);
  try {
    const script = `
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      op.run = async ({ ports }) => {
        let chain = { callback: () => 1 };
        for (let n = 0; n < 6000; n += 1) chain = { next: chain };
        const list = [1, 2];
        list.extra = () => 2;
        ports.environment.sampleRows();
        ports.environment.withSampleRun(chain);
        ports.environment.withSampleRun(list);
        ports.environment.withSampleRun(new Map([[() => 3, 'value']]));
        ports.environment.withSampleRun({ get lends() { throw new Error('a getter was run'); } });
        ports.environment.sampleRows(new Proxy({}, { ownKeys() { throw new Error('not to be looked into'); } }));
        return {};
      };
      const environment = { sampleRows: () => ({}), withSampleRun: () => 1, emit() {}, line() {} };
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
        .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } })
        .then((answer) => { process.stdout.write(JSON.stringify(answer.ok)); });`;
    const child = spawnSync(process.execPath, ['-e', script], { env: watch.env(process.env), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, 'true', child.stderr);
    // The deep role is written out in full; it is shortened here only so that a failure prints something readable.
    const deep = '.next'.repeat(6000);
    assert.deepEqual(watch.unlisted().map((role) => role.split(deep).join('.next×6000')).sort(), [
      'environment.withSampleRun arg0.next×6000.callback',
      'environment.withSampleRun !unread',
      'environment.sampleRows #1',
      'environment.sampleRows !unread',
      'environment.withSampleRun arg0.extra',
      'environment.withSampleRun arg0<key>',
    ].sort());
  } finally {
    watch.remove();
  }
});

// Every own key of whatever is handed is looked at, under its own name: a DataView is no typed array, so a member it holds is not
// passed over as an element, and an array's key that is no index of it (4294967295 is past the last one the language allows) is
// a named member. Only the elements of an actual typed array are numbers by construction, and passed over; an error's stack is
// `!stack`, which is no role (below).
test('the watch looks at every own key: a DataView\'s member, an array\'s key that is no index of it; only a typed array\'s elements are passed over', () => {
  const dir = makeTempDir('port-roles-');
  const watch = installPortRolesWatch(dir);
  try {
    const script = `
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      op.run = async ({ ports }) => {
        const view = new DataView(new ArrayBuffer(4));
        view[0] = () => 1;
        const empty = [];
        empty['4294967295'] = () => 2;
        const bytes = new Uint8Array(2);
        bytes.extra = () => 3;
        ports.environment.withSampleRun(view);
        ports.environment.withSampleRun(empty);
        ports.environment.withSampleRun(bytes);
        ports.environment.withSampleRun(new Error('looked at'));
        return {};
      };
      const environment = { sampleRows: () => ({}), withSampleRun: () => 1, emit() {}, line() {} };
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
        .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } })
        .then((answer) => { process.stdout.write(JSON.stringify(answer.ok)); });`;
    const child = spawnSync(process.execPath, ['-e', script], { env: watch.env(process.env), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, 'true', child.stderr);
    assert.deepEqual(watch.unlisted().sort(), [
      'environment.withSampleRun arg0.0',
      'environment.withSampleRun arg0.4294967295',
      'environment.withSampleRun arg0.extra',
    ]);
  } finally {
    watch.remove();
  }
});

// A function handed is looked into like any object: a function an operation hangs on it (a continuation's `close`) is a role of
// its own — the function itself too: a role is named before the walk asks whether the value is already on its path, so only looking
// into it again is left out. A stack is never made to be looked at: an own key `stack` — of an error, or of any holder a stack was
// captured on — is written as `!stack` before its descriptor is looked up, so no formatter and no getter of the host's (an error's
// `name`) is run, and what is behind it is not inventoried. `!stack` is no role, and fails no run.
test('the watch names a function hung on itself, and writes `!stack` for a stack without making it: no formatter or getter is run', () => {
  const dir = makeTempDir('port-roles-');
  const watch = installPortRolesWatch(dir);
  try {
    const script = `
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      op.run = async ({ ports }) => {
        const next = () => 1;
        next.close = () => 2;
        const again = () => 3;
        again.close = again;
        const failure = new Error('handed on');
        failure.stack = () => 4;
        let ran = 0;
        class Named extends Error { get name() { ran += 1; return 'Named'; } }
        const holder = {};
        Error.captureStackTrace(holder);
        ports.environment.withSampleRun(next);
        ports.environment.sampleRows(again);
        ports.environment.withSampleRun(failure);
        ports.environment.withSampleRun(new Named('no formatter of the host\\'s'));
        Error.prepareStackTrace = () => { ran += 1; return 'formatted by the host'; };
        ports.environment.withSampleRun(new Named('its stack is not made'));
        ports.environment.withSampleRun(holder);
        delete Error.prepareStackTrace;
        if (ran !== 0) throw new Error('the watch ran code of the host\\'s');
        return {};
      };
      const environment = { sampleRows: () => ({}), withSampleRun: () => 1, emit() {}, line() {} };
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
        .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } })
        .then((answer) => { process.stdout.write(JSON.stringify(answer.ok)); });`;
    const child = spawnSync(process.execPath, ['-e', script], { env: watch.env(process.env), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, 'true', child.stderr);
    assert.deepEqual(watch.unlisted().sort(), [
      'environment.sampleRows #1',
      'environment.sampleRows arg0',
      'environment.sampleRows arg0.close',
      'environment.withSampleRun arg0.close',
    ]);
    assert.deepEqual(watch.seen().filter((line) => line.includes('!') || line.includes('stack')), ['environment.withSampleRun\t!stack']);
  } finally {
    watch.remove();
  }
});

// A stack is excluded before ANY descriptor of it is looked up, a prototype's too: deciding whether an object is lent whole looks at
// its prototype's members, and a stack captured on that prototype is `!stack` there, never made (on Node 20 looking up its
// descriptor makes it, with the host's formatter).
test('the watch writes `!stack` for a stack captured on a prototype without making it: no formatter is run', () => {
  const dir = makeTempDir('port-roles-');
  const watch = installPortRolesWatch(dir);
  try {
    const script = `
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      let formatted = 0;
      op.run = async ({ ports }) => {
        function Holder() {}
        Error.captureStackTrace(Holder.prototype);
        Error.prepareStackTrace = () => { formatted += 1; return 'formatted by the host'; };
        ports.environment.withSampleRun(new Holder());
        delete Error.prepareStackTrace;
        return {};
      };
      const environment = { sampleRows: () => ({}), withSampleRun: () => 1, emit() {}, line() {} };
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
        .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } })
        .then((answer) => { process.stdout.write(JSON.stringify([answer.ok, formatted])); });`;
    const child = spawnSync(process.execPath, ['-e', script], { env: watch.env(process.env), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, '[true,0]', child.stderr);
    assert.deepEqual(watch.unlisted(), []);
    assert.deepEqual(watch.seen().filter((line) => line.includes('!')), ['environment.withSampleRun\t!stack']);
  } finally {
    watch.remove();
  }
});

// `!stack` is the whole role, compared by equality: a record is split at its FIRST tab, so a function whose name ends in a tab and
// `!stack` is a role like any other, reported whole by the runner and kept whole by the inventory writer.
test('a role whose name ends in a tab and `!stack` is no `!stack`: it is reported, and read, whole', () => {
  const dir = makeTempDir('port-roles-');
  const watch = installPortRolesWatch(dir);
  try {
    const script = `
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      op.run = async ({ ports }) => { ports.environment.withSampleRun({ ['tail\\t!stack']: () => 1 }); return {}; };
      const environment = { sampleRows: () => ({}), withSampleRun: () => 1, emit() {}, line() {} };
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
        .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } })
        .then((answer) => { process.stdout.write(JSON.stringify(answer.ok)); });`;
    const child = spawnSync(process.execPath, ['-e', script], { env: watch.env(process.env), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, 'true', child.stderr);
    assert.deepEqual(watch.unlisted(), ['environment.withSampleRun arg0.tail\t!stack']);
    const { readSeen } = require('../../scripts/tests/helpers/port-roles.js');
    assert.deepEqual([...readSeen(watch.env({}).MODEL_APPS_PORT_ROLES_LOG).lent.get('environment.withSampleRun')], ['arg0.tail\t!stack']);
  } finally {
    watch.remove();
  }
});

// The exact marker `!stack` is told apart by both of its readers: the runner does not count it (`!unread` stays fatal, in a run
// that writes the inventory again too), and the inventory writer leaves it out where it refuses `!unread`.
test('`!stack` is no role to the runner or to the inventory writer; `!unread` fails both', () => {
  for (const all of [false, true]) {
    const watch = installPortRolesWatch(makeTempDir('port-roles-'), { all });
    try {
      fs.appendFileSync(watch.env({}).MODEL_APPS_PORT_ROLES_LOG, 'environment.withSampleRun\t!stack\nenvironment.withSampleRun\t!unread\nenvironment.withSampleRun\targ9\n');
      assert.deepEqual(watch.unlisted(), all ? ['environment.withSampleRun !unread'] : ['environment.withSampleRun !unread', 'environment.withSampleRun arg9'], String(all));
    } finally {
      watch.remove();
    }
  }
  const { buildInventory } = require('../../scripts/tests/helpers/port-roles.js');
  const seen = (roles) => ({ lent: new Map([['environment.withSampleRun', new Set(roles)]]), args: new Map([['environment.withSampleRun', 1]]) });
  assert.deepEqual(buildInventory(seen(['arg0', '!stack'])).asked['environment.withSampleRun'].lent, buildInventory(seen(['arg0'])).asked['environment.withSampleRun'].lent);
  assert.throws(() => buildInventory(seen(['arg0', '!stack', '!unread'])), /environment\.withSampleRun: a call was not looked through \(!unread\)/);
});

// Writing the inventory again (PORT_ROLES_WRITE) counts no newly seen role or argument position as unlisted; what the watch could
// not look into is written as `!unread` there too, and fails the run, naming the method.
test('a run that writes the inventory again fails on what the watch could not look into, and names it', () => {
  const root = makeTempDir('port-roles-write-root-');
  const tmp = makeTempDir('port-roles-write-tmp-');
  const rolesFile = path.join(makeTempDir('port-roles-write-out-'), 'seen.txt');
  const files = {
    'scripts/tests/plain.test.js': "'use strict';\nrequire('node:test')('ran plain', () => {});\n",
    'engine/tests/accessor.test.js': `'use strict';
      const engineDir = ${JSON.stringify(path.join(PLUGIN_ROOT, 'engine'))};
      const { createEngine } = require(engineDir + '/index.js');
      const op = require(engineDir + '/operations/data-add.js');
      const { SERVICES } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'node-url-facts.js'))});
      require('node:test')('hands an accessor', async () => {
        op.run = async ({ ports }) => { ports.environment.withSampleRun({ get lends() { throw new Error('a getter was run'); } }); return {}; };
        const environment = { sampleRows: () => ({}), withSampleRun: () => 1, emit() {}, line() {} };
        await createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES })
          .run({ op: 'data.add', input: { spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [] } } });
      });
`,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const { withTempDir } = require('../../scripts/run-tests.js');
  const env = withTempDir({ ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', PORT_ROLES_WRITE: rolesFile }, tmp);
  delete env.NODE_TEST_CONTEXT;
  const program = `process.exitCode = require(${JSON.stringify(path.join(__dirname, '..', '..', 'scripts', 'run-tests.js'))}).main(['node', 'run-tests.js'], { testsRoot: ${JSON.stringify(root)} });`;
  const result = spawnSync(process.execPath, ['-e', program], { cwd: root, env, encoding: 'utf8', timeout: 180000 });
  const out = `${result.stdout}${result.stderr}`;
  assert.ok(out.includes('ran plain') && out.includes('hands an accessor'), out);
  assert.notEqual(result.status, 0, out);
  assert.ok(out.includes('environment.withSampleRun !unread'), out);
});