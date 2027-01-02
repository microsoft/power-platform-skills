'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node ports of the page operations for the one-process dispatcher (scripts/host/page-operations-node.js), against the contract
// (engine/contract/page-upload-ports.js, page-command-ports.js) and the in-memory supplier (engine/tests/helpers/page-upload-memory.js):
// each operation's ports have every member it pins; `environment.underLease` runs the deploy once — with no app at once, with one under
// the app's pages lease, let go however the run ends — and a lease another holder has refuses it before it runs; a missing Node hand is
// PORT_MISSING before anything is made; the hosted profile refuses both operations with no backend made and nothing called; and a switch
// of another type or a blank or malformed id is refused at admission with no hand of this machine reached.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PAGE_UPLOAD_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/page-upload-ports.js');
const pageCommand = require('../../../../../../plugins/model-apps/engine/operations/page-command.js');
const memory = require('../../../engine/tests/helpers/page-upload-memory.js');
const { pageOperationPorts, runPageLine, nodeHands, HANDS } = require('../../../../../../plugins/model-apps/scripts/host/page-operations-node.js');
const { acquireAppPagesLease, applyWorkspaceOf } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = memory.APP;
const UNIQUE = 'contoso_review';
const OPS = ['page.upload', 'page.command'];

// A page backend that names the app and records what it is asked; nothing is sent.
function backend() {
  const seen = [];
  const genpage = new Proxy({}, {
    get: (_, name) => (name === 'then' ? undefined : async (...args) => {
      seen.push(name);
      if (name === 'appUniqueName') return UNIQUE;
      if (name === 'dispose') return {};
      return `${String(name)}-answer`;
    }),
  });
  return { genpage, seen };
}

// This machine's hands, the backend replaced by `backend()` and its transport by nothing: what each was asked is in `made`.
function hands(genpage, over = {}) {
  const made = [];
  const real = nodeHands();
  return {
    made,
    hands: {
      ...real,
      makeGenpageSdk: (env, options) => { made.push(['makeGenpageSdk', env, Object.keys(options).sort()]); return genpage; },
      nodeTransport: () => ({}),
      stderr: () => {},
      ...over,
    },
  };
}

const appRun = (op, appDir) => (op === 'page.upload' ? { appDir } : { args: { appDir } });

test('each operation\'s Node ports and the memory supplier have every member the operation pins', () => {
  const pinned = { 'page.upload': PAGE_UPLOAD_PORTS.operation, 'page.command': pageCommand.calls };
  const supplier = { 'page.upload': memory.uploadWorld().ports, 'page.command': memory.commandWorld().ports };
  for (const op of OPS) {
    const node = pageOperationPorts(op, { env: ENV, input: {} }, hands(backend().genpage).hands);
    for (const [capability, members] of Object.entries(pinned[op])) {
      for (const member of members) {
        assert.equal(typeof node[capability][member], 'function', `node ${op} ${capability}.${member}`);
        assert.equal(typeof supplier[op][capability][member], 'function', `memory ${op} ${capability}.${member}`);
      }
    }
  }
});

test('underLease with no app runs the deploy once, at once, and answers its answer: on the Node host the backend is made then, and removed by settle', async () => {
  for (const op of OPS) {
    const { genpage, seen } = backend();
    const { hands: h, made } = hands(genpage);
    const ports = pageOperationPorts(op, { env: ENV, input: {} }, h);
    assert.deepEqual(made, [], `${op}: nothing is made before the run`);
    const runs = [];
    assert.equal(await ports.environment.underLease(null, (...args) => { runs.push(args); return 'deployed'; }), 'deployed');
    assert.deepEqual(runs, [[]], `${op}: run once, with nothing`);
    assert.equal(made.length, 1, `${op}: one backend`);
    assert.deepEqual(seen, [], `${op}: the backend is asked nothing`);
    assert.deepEqual(await ports.settle(), []);
    assert.deepEqual(seen, ['dispose'], `${op}: settle removes the backend`);
    const memoryRuns = [];
    const { ports: mem } = op === 'page.upload' ? memory.uploadWorld() : memory.commandWorld();
    assert.equal(await mem.environment.underLease(null, (...args) => { memoryRuns.push(args); return 'deployed'; }), 'deployed');
    assert.deepEqual(memoryRuns, [[]], `memory ${op}: run once, with nothing`);
  }
});

test('underLease with an app runs the deploy once under the app\'s pages lease, which is let go when it answers and when it throws', async () => {
  for (const op of OPS) {
    const dir = makeTempDir('page-operations-node-');
    const appDir = path.join(dir, 'app');
    fs.mkdirSync(appDir);
    const ws = applyWorkspaceOf({ appDir });
    const { genpage, seen } = backend();
    const ports = pageOperationPorts(op, { env: ENV, input: appRun(op, appDir) }, hands(genpage).hands);
    const heldDuringRun = () => assert.throws(() => acquireAppPagesLease(ws, UNIQUE), (e) => e.code === 'pages-locked', `${op}: the lease is held while the deploy runs`);
    const runs = [];
    assert.equal(await ports.environment.underLease(APP, (info) => { runs.push(info); heldDuringRun(); return 'deployed'; }), 'deployed');
    assert.deepEqual(runs, [{ appUniqueName: UNIQUE }]);
    assert.deepEqual(seen, ['appUniqueName']);
    acquireAppPagesLease(ws, UNIQUE).release();
    const failed = new Error('the deploy failed');
    await assert.rejects(ports.environment.underLease(APP, () => { heldDuringRun(); throw failed; }), (e) => e === failed);
    acquireAppPagesLease(ws, UNIQUE).release();
    const memoryRuns = [];
    const { ports: mem } = op === 'page.upload' ? memory.uploadWorld() : memory.commandWorld();
    assert.equal(await mem.environment.underLease(APP, (...args) => { memoryRuns.push(args); return 'deployed'; }), 'deployed');
    assert.equal(memoryRuns.length, 1, `memory ${op}: run once`);
  }
});

test('a lease another holder has refuses the deploy (pages-locked, nothing done) before it runs', async () => {
  for (const op of OPS) {
    const dir = makeTempDir('page-operations-node-');
    const appDir = path.join(dir, 'app');
    fs.mkdirSync(appDir);
    const held = acquireAppPagesLease(applyWorkspaceOf({ appDir }), UNIQUE);
    try {
      const ports = pageOperationPorts(op, { env: ENV, input: appRun(op, appDir) }, hands(backend().genpage).hands);
      let ran = false;
      await assert.rejects(ports.environment.underLease(APP, () => { ran = true; }), (e) => e.code === 'pages-locked' && e.outcome === 'nothing');
      assert.equal(ran, false, `${op}: the deploy never ran`);
    } finally {
      held.release();
    }
  }
});

test('the managed fence opens before the backend is made; an upload marks a fence it could not open, and the operation names its code', async () => {
  const opened = [];
  const broken = () => { opened.push('fence'); throw new Error('the store is unreadable'); };
  for (const op of OPS) {
    opened.length = 0;
    const { hands: h, made } = hands(backend().genpage, { openStandaloneAppWriteFence: broken });
    const ports = pageOperationPorts(op, { env: ENV, input: appRun(op, 'app') }, h);
    await assert.rejects(ports.environment.underLease(APP, () => assert.fail('ran')), (e) => (op === 'page.upload'
      ? e.fenceUnopened === true && e.code === undefined && e.message === 'the store is unreadable'
      : e.message === 'the store is unreadable' && e.fenceUnopened === undefined));
    assert.deepEqual(opened, ['fence']);
    assert.deepEqual(made, [], `${op}: no backend is made`);
  }
});

// A page line run as the dispatcher runs it, over a backend that answers `answer(name)` and leaves its workspace behind: what the engine
// answered, and what `onWarning` was told, in order.
async function pageLine(op, input, answer, over = {}, told = []) {
  const genpage = new Proxy({}, { get: (_, name) => (name === 'then' ? undefined : async () => (name === 'dispose' ? { left: ['W'] } : answer(name))) });
  const envelope = await runPageLine({ op, input, env: ENV }, { onWarning: (w) => told.push(w) }, hands(genpage, over).hands);
  return { envelope, told };
}
const LEFT = 'the page workspace could not be removed, so page source may be left on disk: W — delete the folder by hand';

test('an upload\'s throttle warnings are told as they happen, and carried with the folder its removal left in its result and warnings, in order', async () => {
  const dir = makeTempDir('page-operations-node-');
  const codeFile = path.join(dir, 'Overview.tsx');
  fs.writeFileSync(codeFile, memory.SOURCE);
  const after = [];
  const seen = [];
  const { envelope } = await pageLine('page.upload', { env: ENV, codeFile }, (name) => (name === 'create' ? { pageId: memory.PAGE, publish: { kind: 'published' } } : null), {
    makeThrottleBudget: ({ warn }) => { warn('throttled once'); seen.push([...after]); return {}; },
  }, after);
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.deepEqual(seen, [['throttled once']], 'told as it happened, before the run answered');
  assert.deepEqual(after, ['throttled once', LEFT]);
  assert.equal(envelope.result.warnings[0], 'throttled once');
  assert.equal(envelope.result.warnings.at(-1), LEFT);
  assert.deepEqual(envelope.warnings, ['throttled once', LEFT]);
});

test('page.command forwards the views-only warning to the listener before publishing', async () => {
  const dir = makeTempDir('page-operation-warning-');
  const events = [];
  const genpage = {
    describe: async () => ({ name: 'Overview', dataSources: [] }),
    placeInApp: async (_, options) => {
      await options.publishApp(() => { events.push('publish'); });
      return { added: [], alreadyPlaced: [], appEdited: true, pinnedViews: [] };
    },
    dispose: async () => ({}),
  };
  const supplied = hands(genpage, { withStandalonePagesLease: (_, run) => run({ appUniqueName: UNIQUE }), openStandaloneAppWriteFence: () => null });
  const result = await runPageLine({ op: 'page.command', env: ENV, input: { verb: 'add-to-app', args: { appId: APP, pageId: memory.PAGE, appDir: dir, viewsOnly: true } } },
    { onWarning: (text) => events.push(text) }, supplied.hands);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(events.length, 2);
  assert.match(events[0], /publishes every other change.*--draft/);
  assert.equal(events[1], 'publish');
});

test('a command\'s lease warnings come before its own and the folder its removal left after, in its answer — a refusal\'s too — and are told once it answers', async () => {
  const dir = makeTempDir('page-operations-node-');
  const lease = ({ warn }, run) => { warn('a stale lock was cleared'); return run({ appUniqueName: UNIQUE }); };
  const { envelope, told } = await pageLine('page.command', { verb: 'add-to-app', args: { appId: APP, pageId: memory.PAGE, appDir: dir } }, () => null, {
    withStandalonePagesLease: lease, openStandaloneAppWriteFence: () => null,
  });
  assert.equal(envelope.ok, false);
  assert.deepEqual(envelope.error.details.outcome.warnings, ['a stale lock was cleared', LEFT]);
  assert.deepEqual(envelope.warnings, ['a stale lock was cleared', LEFT]);
  assert.deepEqual(told, ['a stale lock was cleared', LEFT]);
});

test('a switch of another type, or a blank or malformed page or app id, is INVALID_INPUT on the Node host with nothing made: no fence, lease, backend or file', async () => {
  const dir = makeTempDir('page-operations-node-');
  const codeFile = path.join(dir, 'Overview.tsx');
  fs.writeFileSync(codeFile, memory.SOURCE);
  const lines = [
    ...memory.SWITCHES.flatMap((name) => memory.NOT_A_SWITCH.map(([what, value]) => [`${name} ${what}`, 'page.upload', { env: ENV, codeFile, appId: APP, appDir: dir, [name]: value }])),
    ...memory.BAD_ID_ARGS.map(([verb, args]) => [`${verb} ${JSON.stringify(args)}`, 'page.command', { verb, args: { ...args, appDir: dir } }]),
  ];
  for (const [label, op, input] of lines) {
    // Every hand of this machine is recorded: a refusal at admission reaches none of them — not the fence, the lease, the backend,
    // the throttle budget, the turn store nor a file. A hand that is a module (genpageBase) records each member taken from it.
    const used = [];
    const reached = (name) => (...args) => { used.push(name); throw new Error(`${name} reached with ${args.length} arguments`); };
    const over = Object.fromEntries(Object.entries(HANDS[op]).map(([name, members]) => [name, Array.isArray(members)
      ? new Proxy({}, { has: () => true, get: (_, member) => (typeof member === 'string' ? reached(`${name}.${member}`) : undefined) })
      : reached(name)]));
    const { envelope, told } = await pageLine(op, input, () => null, over);
    assert.equal(envelope.ok, false, label);
    assert.equal(envelope.error.code, 'INVALID_INPUT', `${label}: ${JSON.stringify(envelope.error)}`);
    assert.equal(envelope.error.outcome, 'nothing', label);
    assert.deepEqual(used, [], `${label}: nothing is made`);
    assert.deepEqual(told, [], label);
  }
  assert.deepEqual(fs.readdirSync(dir), ['Overview.tsx'], 'no file is written');
});

test('a missing Node hand is PORT_MISSING, naming it, before anything is made', () => {
  for (const op of OPS) {
    for (const missing of Object.keys(HANDS[op])) {
      const { hands: h, made } = hands(backend().genpage);
      delete h[missing];
      assert.throws(() => pageOperationPorts(op, { env: ENV, input: {} }, h), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.includes(missing), `${op} ${missing}`);
      assert.deepEqual(made, []);
    }
  }
});

test('the hosted profile refuses both page operations over these ports, with no backend made and nothing called', async () => {
  for (const op of OPS) {
    const { genpage, seen } = backend();
    const { hands: h, made } = hands(genpage);
    const ports = pageOperationPorts(op, { env: ENV, input: {} }, h);
    const engine = createEngine({ profile: 'hosting', environment: ports.environment, files: ports.files });
    const input = op === 'page.upload' ? { env: ENV, codeFile: 'page.tsx' } : { verb: 'list', args: {} };
    const envelope = await engine.run({ op, input });
    assert.equal(envelope.ok, false, op);
    assert.equal(envelope.error.code, 'NOT_ENABLED_IN_PROFILE', op);
    assert.equal(envelope.error.outcome, 'nothing', op);
    assert.deepEqual(made, [], `${op}: no backend`);
    assert.deepEqual(seen, [], `${op}: nothing called`);
    assert.deepEqual(await ports.settle(), []);
  }
});

// ── A failed create is answered as the error says, and only a rerun's refusal names a page or a record ────────────────────────────────────
const { failedCreate } = require('../helpers/page-upload-failure.js');
const { PLUGIN_ROOT: PLUGIN_ROOT_DIR } = require('../helpers/plugin-root.js');
const RECORD_HOST = path.join(PLUGIN_ROOT_DIR, 'scripts', 'host', 'page-create-record.js');
const placedInput = () => ({ appId: APP, addToSitemap: true, appDir: makeTempDir('page-operations-node-') });
// The app's name for its lease, and a navigation that holds no page (engine/features/pages/page-name-taken.js reads it before a placed create).
const placedAnswer = (name) => (name === 'appUniqueName' ? UNIQUE : name === 'enumeratePages' ? { ok: true, pages: [] } : null);
const PROBE = () => Object.assign(new Error('probe'), { outcome: 'unknown', pendingCreate: { outcome: 'nothing' } });

test('a create that fails is answered with its own message and outcome, whatever else the error carries, placed or not', async () => {
  for (const [what, over] of [['not placed', {}], ['placed', { input: placedInput(), answer: placedAnswer }]]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-operations-node-');
    const { envelope, created } = await failedCreate(PROBE, over);
    assert.equal(created.length, 1, `${what}: the create was called`);
    assert.deepEqual(envelope, {
      ok: false,
      op: 'page.upload',
      result: null,
      warnings: [],
      error: { code: 'OPERATION_FAILED', message: 'probe', retry: false, outcome: 'unknown', details: { outcome: { error: 'probe', outcome: 'unknown' } } },
    }, what);
  }
});

test('an error that only looks like a refusal - a getter, a copied code, a field of its name - adds nothing to the answer, and no getter of it is read', async () => {
  let reads = 0;
  const watched = () => Object.defineProperty(Object.assign(new Error('probe'), { outcome: 'unknown' }), 'pendingCreate', { get() { reads += 1; return { outcome: 'nothing' }; }, enumerable: true });
  const { outcome } = await failedCreate(watched);
  assert.deepEqual([outcome, reads], [{ error: 'probe', outcome: 'unknown' }, 0]);
  for (const [code, fact] of [['page-create-pending', 'existingPageId'], ['page-create-unresolved', 'record']]) {
    const imitated = Object.assign(new Error('probe'), { code, outcome: 'nothing', [fact]: 'x', pendingCreate: { [fact]: 'x' } });
    assert.deepEqual((await failedCreate(imitated)).outcome, { error: 'probe', outcome: 'nothing', code }, code);
  }
});

test('an upload that does not both create a page and place it never loads the record of a placed create', async () => {
  const routes = [
    ['not placed', {}],
    ['an app, no navigation', { appId: APP, appDir: makeTempDir('page-operations-node-') }],
    ['a page id, placed', { ...placedInput(), pageId: memory.PAGE }],
    ['an update of a page id', { appId: APP, appDir: makeTempDir('page-operations-node-'), pageId: memory.PAGE }],
    ['a turn id', { ...placedInput(), turnId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' }],
  ];
  for (const [what, input] of routes) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-operations-node-');
    delete require.cache[RECORD_HOST];
    await failedCreate(PROBE, { input, answer: placedAnswer });
    assert.equal(require.cache[RECORD_HOST], undefined, what);
  }
});

test('a create that places its page loads its record, and the record host\'s refusal names the one fact it holds', async () => {
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-operations-node-');
  delete require.cache[RECORD_HOST];
  await failedCreate(PROBE, { input: placedInput(), answer: placedAnswer });
  assert.notEqual(require.cache[RECORD_HOST], undefined, 'the record host is loaded for the create that places its page');
  const { recoveryRefusal } = require(path.join(PLUGIN_ROOT_DIR, 'engine', 'features', 'pages', 'page-upload.js'));
  const pending = await failedCreate(recoveryRefusal('the page is there', 'page-create-pending', { existingPageId: memory.PAGE }));
  assert.deepEqual(pending.outcome, { error: 'the page is there', outcome: 'nothing', existingPageId: memory.PAGE, code: 'page-create-pending' });
  const stopped = await failedCreate(recoveryRefusal('the record is there', 'page-create-unresolved', { record: 'R' }));
  assert.deepEqual(stopped.outcome, { error: 'the record is there', outcome: 'nothing', record: 'R', code: 'page-create-unresolved' });
});

// The backend port page-operations-node.js hands each upload, seen through a fresh load of it over a watched host/page-upload-node.js.
async function portArguments(t, input) {
  const uploadNode = require(path.join(PLUGIN_ROOT_DIR, 'scripts', 'host', 'page-upload-node.js'));
  const operations = path.join(PLUGIN_ROOT_DIR, 'scripts', 'host', 'page-operations-node.js');
  const calls = [];
  const real = uploadNode.backendPort;
  t.mock.method(uploadNode, 'backendPort', (...args) => { calls.push(args); return real(...args); });
  const loaded = require.cache[operations];
  delete require.cache[operations];
  try {
    const run = await failedCreate(PROBE, { input, answer: placedAnswer });
    return { ...run, ports: calls.filter((args) => args[0] === run.genpage) };
  } finally {
    require.cache[operations] = loaded;
    t.mock.restoreAll();
  }
}

test('the dispatcher hands the backend port of a create that places its page the upload\'s flags, its record and its own warn; every other upload, the backend alone', async (t) => {
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-operations-node-');
  const placed = await portArguments(t, placedInput());
  assert.ok(placed.ports.length > 0);
  for (const args of placed.ports) {
    assert.equal(args.length, 4);
    assert.equal(args[1]['add-to-sitemap'], true);
    assert.equal(typeof args[2], 'function');
    assert.equal(args[3], placed.options[0].warn, 'the warn the backend was made with');
  }
  assert.equal('warn' in placed.created[0], false, 'warn is never one of the create\'s own arguments');
});

test('the dispatcher hands every upload that does not both create and place a page the backend port of the backend alone', async (t) => {
  for (const [what, input] of [
    ['not placed', {}],
    ['an app, no navigation', { appId: APP, appDir: makeTempDir('page-operations-node-') }],
    ['an update of a page id', { appId: APP, appDir: makeTempDir('page-operations-node-'), pageId: memory.PAGE }],
    ['a turn id', { ...placedInput(), turnId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' }],
  ]) {
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('page-operations-node-');
    const { ports } = await portArguments(t, input);
    assert.ok(ports.length > 0, what);
    assert.deepEqual(ports.map((args) => args.length), ports.map(() => 1), what);
  }
});
