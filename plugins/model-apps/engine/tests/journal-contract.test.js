'use strict';
// The journal contract (helpers/journal-contract.js) over the three adapters: memory, an environment row (a fake with
// ETags), and the Node host's workspace files.

const fs = require('node:fs');
const path = require('node:path');
const { runJournalContract } = require('./helpers/journal-contract.js');
const { createFakeRows } = require('./helpers/fake-rows.js');
const { createFakeDataverseHttp, defineJournalTables, FAKE_API } = require('./helpers/fake-dataverse-http.js');
const { createDataverseRows } = require('../journal/dataverse-rows.js');
const { createMemoryJournal, createMemoryStore } = require('../journal/memory.js');
const { createRowJournal } = require('../journal/row.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { createNodeFilesJournal, jsonFamily } = require('../../scripts/lib/journal-node-files.js');
const { writeFileAtomic } = require('../../scripts/lib/apply-snapshot-store.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');

runJournalContract('memory', () => {
  let store = createMemoryStore();
  return {
    durable: false,
    open: ({ schemaVersion = 1, maxBytes } = {}) => createMemoryJournal({ codec: createJsonCodec({ schemaVersion, maxBytes }), store }),
    restart: () => { store = createMemoryStore(); },
  };
});

runJournalContract('environment row (fake)', () => {
  const fake = createFakeRows();
  return {
    durable: true,
    open: ({ schemaVersion = 1, maxBytes } = {}) => createRowJournal({ codec: createJsonCodec({ schemaVersion, maxBytes }), rows: fake.rows }),
    restart: () => {},
    failNextWrite: ({ committed }) => { fake.failNext('update', { committed }); },
  };
});

// The same row journal, over environment rows reached through the Web API: keyed rows, If-Match updates, and the
// answers (412 and its error codes) the service gives.
runJournalContract('environment rows over the Web API (fake)', () => {
  const fake = createFakeDataverseHttp();
  const tables = defineJournalTables(fake);
  const rows = createDataverseRows({ http: fake.http, apiUrl: FAKE_API, tables, batchIds: () => ({ batchId: 'b', changeSetId: 'c' }) });
  return {
    durable: true,
    open: ({ schemaVersion = 1, maxBytes } = {}) => createRowJournal({ codec: createJsonCodec({ schemaVersion, maxBytes }), rows: rows.scopePort('coord') }),
    restart: () => {},
    failNextWrite: ({ committed }) => { fake.dropNext({ applied: committed, match: (req) => req.method === 'PATCH' }); },
  };
});

runJournalContract('node files', () => {
  const workspaceDir = makeTempDir('journal-contract-');
  let fault = null;
  // The atomic write, with a fault the test arms: thrown before the write (nothing reached the disk) or after it (the
  // file was replaced and the answer lost).
  const writeFile = (file, text) => {
    const f = fault;
    fault = null;
    if (f && !f.committed) throw new Error('the disk refused the write');
    writeFileAtomic(file, text);
    if (f) throw Object.assign(new Error('the answer of the write was lost'), { uncertain: true });
  };
  const family = (schemaVersion, maxBytes) => jsonFamily({ schemaVersion, ...(maxBytes ? { maxBytes } : {}) });
  return {
    durable: true,
    open: ({ schemaVersion = 1, maxBytes } = {}) => createNodeFilesJournal({ workspaceDir, family: family(schemaVersion, maxBytes), writeFile }),
    restart: () => {},
    failNextWrite: ({ committed }) => { fault = { committed }; },
    age: (scope) => {
      const file = path.join(workspaceDir, family(1).fileName(scope));
      const epoch = new Date(0);
      fs.utimesSync(file, epoch, epoch);
    },
  };
});
