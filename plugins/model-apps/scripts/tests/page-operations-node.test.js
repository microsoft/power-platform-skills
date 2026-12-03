'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node ports of the page operations for the one-process dispatcher (scripts/host/page-operations-node.js), against the contract
// (engine/contract/page-upload-ports.js, page-command-ports.js) and the in-memory supplier (engine/tests/helpers/page-upload-memory.js):
// each operation's ports have every member it pins; `environment.underLease` runs the deploy once — with no app at once, with one under
// the app's pages lease, let go however the run ends — and a lease another holder has refuses it before it runs; a missing Node hand is
// PORT_MISSING before anything is made; and the hosted profile refuses both operations with no backend made and nothing called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PAGE_UPLOAD_PORTS } = require('../../engine/contract/page-upload-ports.js');
const pageCommand = require('../../engine/operations/page-command.js');
const memory = require('../../engine/tests/helpers/page-upload-memory.js');
const { pageOperationPorts, nodeHands, HANDS } = require('../host/page-operations-node.js');
const { acquireAppPagesLease, applyWorkspaceOf } = require('../lib/app-operation-lease.js');
const { createEngine } = require('../../engine/index.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');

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

test('the managed fence opens before the backend is made; an upload names an unreadable store that has no code of its own', async () => {
  const opened = [];
  const broken = () => { opened.push('fence'); throw new Error('the store is unreadable'); };
  for (const op of OPS) {
    opened.length = 0;
    const { hands: h, made } = hands(backend().genpage, { openStandaloneAppWriteFence: broken });
    const ports = pageOperationPorts(op, { env: ENV, input: appRun(op, 'app') }, h);
    await assert.rejects(ports.environment.underLease(APP, () => assert.fail('ran')), (e) => (op === 'page.upload'
      ? e.code === 'managed-binding-store-unreadable' && e.outcome === 'nothing' && /unreadable/.test(e.message)
      : e.message === 'the store is unreadable'));
    assert.deepEqual(opened, ['fence']);
    assert.deepEqual(made, [], `${op}: no backend is made`);
  }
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
