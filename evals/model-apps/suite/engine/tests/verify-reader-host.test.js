'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The verify run (engine/verify/verify-run.js) and its reader (engine/verify/verify-reader.js), and the ports they are handed: each takes its
// ports first — before it reads its arguments or does anything — refuses a missing one by name (PORT_MISSING), and reads each once.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVerifyReader, PAGE_READS_END_WAIT_MS } = require('../../../../../plugins/model-apps/engine/verify/verify-reader.js');
const { verifyDeployment } = require('../../../../../plugins/model-apps/engine/verify/verify-run.js');
const { READER_HOST_MEMBERS } = require('../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
const { memoryReaderHost, memoryVerifyEnvironment } = require('./helpers/verify-environment.js');

const SDK = { queryRecords: async () => [], findTables: async () => [], dataverse: { get: async () => ({ status: 200, body: {} }) } };

test('endPageReads hands the timer a producer of its delay, asked only once the timer is being set', async () => {
  const events = [];
  const host = memoryReaderHost({
    setTimer: (fn, delayOf) => { events.push(['set', typeof delayOf]); events.push(['delay', delayOf()]); return 'timer'; },
    clearTimer: (timer) => { events.push(['clear', timer]); },
  });
  const genpage = { enumerateEnv: async () => ({ ok: true, ids: [] }), discardWorkspaces: async () => {} };
  await createVerifyReader(SDK, 'contoso_app', { genpage, endWaitMs: 50 }, host).endPageReads();
  await createVerifyReader(SDK, 'contoso_app', { genpage }, host).endPageReads();
  assert.deepEqual(events, [['set', 'function'], ['delay', 50], ['clear', 'timer'], ['set', 'function'], ['delay', PAGE_READS_END_WAIT_MS], ['clear', 'timer']]);
});

// An object whose every property read is noted, and answered from `target` (or refused, when `refuse` is set: a read that must not happen).
function watched(label, target, reads, refuse = false) {
  return new Proxy(target, {
    get(t, key, receiver) {
      if (typeof key === 'string') reads.push(`${label}.${key}`);
      if (refuse) throw new Error(`${label}.${String(key)} was read before the ports were taken`);
      return Reflect.get(t, key, receiver);
    },
  });
}

const refusedFor = (missing) => (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && JSON.stringify(err.ports) === JSON.stringify(missing);

test('a reader host that leaves a member out, or no host, is refused by name before the reader reads its arguments or anything else', () => {
  const reads = [];
  const { clearTimer, ...partial } = memoryReaderHost();
  void clearTimer;
  const sdk = watched('sdk', {}, reads, true);
  const opts = watched('opts', {}, reads, true);
  assert.throws(() => createVerifyReader(sdk, 'contoso_app', opts, partial), refusedFor(['clearTimer']));
  assert.throws(() => createVerifyReader(sdk, 'contoso_app', opts, undefined), refusedFor([...READER_HOST_MEMBERS]));
  assert.deepEqual(reads, []);
});

test('the reader reads each member of its host once, when it is made, and not again at each use', async () => {
  const reads = [];
  const host = watched('host', memoryReaderHost({ setTimer: (fn, delayOf) => { delayOf(); return 'timer'; } }), reads);
  const genpage = { enumerateEnv: async () => ({ ok: true, ids: [] }), discardWorkspaces: async () => {} };
  const reader = createVerifyReader(SDK, 'contoso_app', { genpage, endWaitMs: 5 }, host);
  const made = [...reads];
  assert.deepEqual([...made].sort(), READER_HOST_MEMBERS.map((m) => `host.${m}`).sort());
  await reader.endPageReads();
  await reader.endPageReads();
  await reader.configuration({}, undefined, undefined);
  assert.deepEqual(reads, made, 'no member of the host is read after the reader was made');
});

test('the run takes its environment and the reader host first: a missing member is refused before its arguments are read or anything is called', async () => {
  const reads = [];
  const calls = [];
  const args = watched('args', {}, reads, true);
  const context = watched('context', {}, reads, true);
  const noted = (environment) => Object.fromEntries(Object.entries(environment).map(([name, fn]) => [name, (...a) => { calls.push(name); return fn(...a); }]));
  const { verifySpec, ...partial } = memoryVerifyEnvironment();
  void verifySpec;
  await assert.rejects(verifyDeployment(args, context, noted(partial)), refusedFor(['environment.verifySpec']));
  const { setTimer, ...partialHost } = memoryReaderHost();
  void setTimer;
  await assert.rejects(verifyDeployment(args, context, noted(memoryVerifyEnvironment({ readerHost: () => partialHost }))), refusedFor(['setTimer']));
  assert.deepEqual({ reads, calls }, { reads: [], calls: ['readerHost'] });
});

test('the reader host the run takes is read once, and the reader is handed what was taken', async () => {
  const reads = [];
  const readerHost = watched('host', memoryReaderHost(), reads);
  const environment = memoryVerifyEnvironment({ readerHost: () => readerHost, verifySpec: async (spec, reader) => { await reader.configuration(spec); return { ok: true, checks: [], missing: [] }; } });
  const spec = { solution: { uniqueName: 'contoso' }, app: { uniqueName: 'contoso_app' } };
  await verifyDeployment({ env: 'https://contoso.crm.dynamics.com', spec, specPath: '/apps/a/app-spec.json', workspaceDir: '/apps/a/.maker-workspace' }, { warn: () => {} }, environment);
  assert.deepEqual([...reads].sort(), READER_HOST_MEMBERS.map((m) => `host.${m}`).sort());
});
