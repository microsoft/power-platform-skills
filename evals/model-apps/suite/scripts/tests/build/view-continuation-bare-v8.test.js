'use strict'; // @test area=build layer=unit kind=behaviour
// The view continuation and proof the engine now holds (engine/features/views/ordinary-view-continuation.js, ordinary-view-proof.js) in a
// bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/): a lost view create, recorded before
// the stop, and the rerun that sends it again at the SAME id with the same body, over the in-memory `stores.viewContinuations`
// (helpers/memory-writer-ports.js) and the scripted SDK of engine/tests/helpers/view-continuation-vectors.js, answers the very trace the
// Node route recorded (fixtures/view-continuation-golden.json): every request and SDK call, every record and every decision; and the
// proof by reads alone, handed the SDK through its `makerSdk` port, answers and sends what it does on Node.
const test = require('node:test');
const assert = require('node:assert/strict');
const GOLDEN = require('../fixtures/view-continuation-golden.json');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');

const RECORD = /^ordinary-view-create\..*\.json$/;
const text = (value) => JSON.stringify(value, null, 1);

const bare = () => loadBare({
  continuation: 'features/views/ordinary-view-continuation.js',
  proof: 'features/views/ordinary-view-proof.js',
  vectors: 'tests/helpers/view-continuation-vectors.js',
}).exports;

// The vectors' workspace fixture (see its head) over one memory composition: each scenario a fresh folder of its files.
function memoryFixtures(composition) {
  const { continuations, state } = composition;
  const { files, locks } = state.ports;
  let n = 0;
  return () => {
    const dir = `/memory/ws${(n += 1)}`;
    let lease = null;
    return {
      dir,
      plant: (file, body) => continuations.plantUntrusted(dir, file, body),
      putDraft: (id) => continuations.putDraft(dir, id),
      // As another build takes it: the record's own lock file, through the locks the store's lease takes.
      holdLease: (file) => {
        files.mkdirp(dir);
        lease = locks.takeRecordLock(files.resolve(dir), `${file}.lock`, {});
        if (!lease.ok) throw new Error(`the lease was not taken: ${lease.reason}`);
      },
      releaseLease: () => { locks.release(lease); lease = null; },
      records: () => {
        let names;
        try { names = files.readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
        return names.filter((name) => RECORD.test(name)).sort().map((file) => ({ file, text: files.readText(`${dir}/${file}`) }));
      },
    };
  };
}

test('in bare V8 over the memory store, a lost view create and its resend at the kept id decide, send and record what Node recorded', async () => {
  const engine = bare();
  const composition = createMemoryWriterPorts();
  const { ports } = composition;
  const api = engine.continuation.createViewContinuations({ stores: { viewContinuations: ports.stores.viewContinuations }, entropy: ports.entropy, url: ports.url, hash: ports.hash });
  const answers = await engine.vectors.continuationTraces(api, memoryFixtures(composition));
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN.continuation));
  for (const [name, steps] of Object.entries(answers)) assert.equal(text(steps), text(GOLDEN.continuation[name]), name);
});

test('in bare V8 the proof by reads alone, handed its SDK as a port, answers and sends what it does on Node', async () => {
  const engine = bare();
  const answers = await engine.vectors.proofTraces((args, maker) => engine.proof.proveViewCreate({ ...args, makerSdk: { load: () => maker } }));
  assert.equal(text(answers), text(GOLDEN.proof));
});

test('the continuation and the proof refuse a host that hands them no store or SDK port, before anything is read', async () => {
  const engine = bare();
  const { ports } = createMemoryWriterPorts();
  assert.throws(() => engine.continuation.createViewContinuations({ entropy: ports.entropy, url: ports.url }), (e) => e.code === 'PORT_MISSING'
    && text(e.ports) === text(['stores.viewContinuations.readRecord', 'stores.viewContinuations.amendRecord', 'stores.viewContinuations.holdsDraftFile']));
  let read = 0;
  const client = { get: async () => { read += 1; return { status: 200, body: {} }; } };
  await assert.rejects(engine.proof.proveViewCreate({ client, env: 'https://contoso.crm.dynamics.com', def: {}, id: 'x', draftSha256: 'y' }),
    (e) => e.code === 'PORT_MISSING' && text(e.ports) === text(['makerSdk.load']));
  assert.equal(read, 0);
});

// The proof takes its port before it reads the job: no argument at all, a `makerSdk` that is null or whose getter throws, and a job with
// no port whose `client` is a getter are each refused by name, and the job is never read — on Node as in bare V8.
test('the proof takes its SDK port before it reads the job, on Node and in bare V8', async () => {
  const engines = [['node', require('../../../../../../plugins/model-apps/engine/features/views/ordinary-view-proof.js')], ['bare', bare().proof]];
  for (const [where, proof] of engines) {
    const reads = [];
    const job = (extra) => Object.defineProperties({ env: 'https://contoso.crm.dynamics.com', def: {}, id: 'x', draftSha256: 'y' }, {
      client: { enumerable: true, get() { reads.push('client'); return { get: async () => ({ status: 200, body: {} }) }; } },
      ...extra,
    });
    const cases = [
      ['no argument', undefined],
      ['a null argument', null],
      ['no port', job({})],
      ['a null port', job({ makerSdk: { enumerable: true, value: null } })],
      ['a throwing port getter', job({ makerSdk: { enumerable: true, get() { throw new Error('the getter ran'); } } })],
    ];
    for (const [name, args] of cases) {
      await assert.rejects(proof.proveViewCreate(args), (e) => e.code === 'PORT_MISSING' && text(e.ports) === text(['makerSdk.load']), `${where}: ${name}`);
    }
    assert.deepEqual(reads, [], `${where}: the job was read before the port`);
  }
});
