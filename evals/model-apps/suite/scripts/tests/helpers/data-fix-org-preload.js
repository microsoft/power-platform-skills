'use strict';
// A `node --require` preload for END-TO-END runs of scripts/data-fix.js: the REAL CLI, the plugin's REAL az-token
// HttpClient and the REAL vendored SDK talk to the fake of helpers/data-fix-org.js — no token is read and no network
// is used — so a test sees exactly what the maker would see printed, and the exit code.
//
// FAKE_DATA_FIX_ORG names a JSON file holding `org.snapshot()` (the rows, their version counter, the identity), plus
//   { "batchAnswer": { "statusCode": 403, "body": "…" } }   every `$batch` is answered that instead (the rows are
//                                                            untouched: the service refused the whole request)
// The file is rewritten with the fake's rows as the process exits, so the next verb's child sees what this one wrote.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const client = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createDataFixOrg } = require('./data-fix-org.js');

const file = process.env.FAKE_DATA_FIX_ORG;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const org = createDataFixOrg({ seed: state });
if (state.batchAnswer) {
  org.onBatch = async () => ({ headers: { 'content-type': 'application/json' }, ...state.batchAnswer });
}
// What another maker did between two verbs, applied as this process starts:
//   { "touch": [["<row id>", "<note>"]] }   that row was edited (its token moved: a write planned over the old one conflicts)
//   { "remove": ["<row id>"] }              that row was deleted (a write to it is answered 404: the row is gone)
for (const [id, note] of state.touch || []) org.touch(id, note);
for (const id of state.remove || []) org.tickets.delete(id);
delete state.touch;
delete state.remove;
// `batchAnswers`: how each successive `$batch` of this process is answered, then as the fake answers; each entry is
//   null                                    carried out and answered by the fake
//   { "lost": true, "applied": true|false }  the answer is lost (a reset connection), the batch carried out or not
//   { "statusCode": 429, "headers": {…}, "body": "…" }   answered that instead, the rows untouched
// Consumed in this process only: the state file the next verb reads no longer holds it.
if (state.batchAnswers) {
  const queue = [...state.batchAnswers];
  delete state.batchAnswers;
  org.onBatch = async ({ body, headers }) => {
    if (!queue.length) return undefined;
    const next = queue.shift();
    if (!next) return undefined;
    if (!next.lost) return { headers: { 'content-type': 'application/json' }, ...next };
    if (next.applied) {
      const keep = org.onBatch;
      org.onBatch = null;
      try { await org.request({ url: `${org.origin}/api/data/v9.2/$batch`, method: 'POST', headers, body }); } finally { org.onBatch = keep; }
    }
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  };
}

const real = client.createAzHttpClient;
// data-fix.js destructures `createAzHttpClient` when it is loaded, which is after this preload, so replacing the export
// here is what it receives.
client.createAzHttpClient = (origin) => real(origin, { getToken: () => 'x'.repeat(48), request: org.request, sleep: async () => {} });

process.on('exit', () => {
  fs.writeFileSync(file, JSON.stringify({ ...state, ...org.snapshot() }));
});
