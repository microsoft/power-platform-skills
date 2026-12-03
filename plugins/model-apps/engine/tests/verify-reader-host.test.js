'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The verify reader (engine/verify/verify-reader.js) and the host it is handed: what it asks of the host and when.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVerifyReader, PAGE_READS_END_WAIT_MS } = require('../verify/verify-reader.js');
const { memoryReaderHost } = require('./helpers/verify-environment.js');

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
