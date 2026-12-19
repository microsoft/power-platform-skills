'use strict';
// What the batch journal's tests (data-fix-batch-journal*.test.js) share: a data fix over the REAL vendored SDK and the plugin's HTTP
// client against the fake of data-fix-org.js, a run made to look stopped before its result was recorded, and readers and editors of
// the batch journal it leaves (`batches-NNN-<phase>.jsonl`, engine/data/fix-batch-reader.js says its format).
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./temp-dirs.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { createDataFixRunner } = require('../../../../../../plugins/model-apps/engine/data/fix-runner.js');
const { filesPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/files.js');
const { clockPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/clock.js');
const { operationsPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/operations.js');
const { ORIGIN, createDataFixOrg } = require('./data-fix-org.js');

const TOKEN = 'x'.repeat(48);
const LOG = 'batches-001-apply.jsonl';

// `org` (optional) is a fake already made: two runs over fakes made from one seed read the same rows and tokens.
function setup(options, org = createDataFixOrg(options)) {
  const appDir = makeTempDir('data-fix-batches-app-');
  const sdkDir = makeTempDir('data-fix-batches-sdk-');
  const httpClient = createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
  const makeSdk = (client) => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(sdkDir), instanceUrl: ORIGIN, httpClient: client });
  return { org, appDir, base: { origin: ORIGIN, httpClient, makeSdk, appDir }, ids: [...org.tickets.keys()] };
}
const nonGets = (org, mark = 0) => org.requests.slice(mark).filter((r) => r.method !== 'GET');
const filterFix = { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 };
const idsIn = (body) => [...String(body).matchAll(/contoso_tickets\(([0-9a-f-]{36})\)/gi)].map((m) => m[1].toLowerCase());
const lower = (list) => list.map((id) => String(id).toLowerCase());

// The batch journal's whole lines, parsed: a line the stop cut short (no line end) was never written.
function journalLines(folder, name = LOG) {
  const text = fs.readFileSync(path.join(folder, name), 'utf8');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
const shape = (records) => records.map((r) => `${r.event} ${r.index}`);

// The runner over the Node ports, with some of the `operations` port's methods (and, `files`, of the `files` port's) replaced.
function runnerWith(overrides, files = {}) {
  return createDataFixRunner({ files: { ...filesPort(), ...files }, clock: clockPort(), operations: { ...operationsPort(), ...overrides } });
}
// One Node port for every real append a test makes: the port keeps the identity of each file its first append made.
const realPort = operationsPort();
const realAppend = (...a) => realPort.appendPrivate(...a);

// An applied plan of `rows` rows, one per batch, whose run is then made to look stopped before its result was recorded: the result
// entry (and, unless `keepResult`, the result file) removed, so the journal ends with the send. `before(s)` runs ahead of the apply.
async function interrupted(rows, { keepResult = false, before } = {}) {
  const s = setup({ rows });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const approve = { planId: planned.planId, approve: planned.planDigest };
  if (before) before(s);
  await runner.applyApprovedPlan({ ...s.base, ...approve, options: { batchSize: 1 } });
  fs.rmSync(path.join(planned.folder, 'journal-002-apply-result.json'));
  if (!keepResult) fs.rmSync(path.join(planned.folder, 'result-002-apply.json'));
  const rowOrder = JSON.parse(fs.readFileSync(path.join(planned.folder, 'plan.json'), 'utf8')).plan.rows.map((r) => r.id.toLowerCase());
  return { ...s, planned, approve, folder: planned.folder, rowOrder };
}
// Sends a batch journal back to the lines it held at some moment of the run: its header, the first `records` records, and (`torn`)
// part of the next line, as a stop in the middle of a write leaves it.
function cutJournal(folder, records, torn = '', name = LOG) {
  const text = fs.readFileSync(path.join(folder, name), 'utf8');
  const lines = text.split('\n');
  fs.writeFileSync(path.join(folder, name), `${lines.slice(0, 1 + records).join('\n')}\n${torn ? lines[1 + records].slice(0, torn) : ''}`);
}
// Every write a verb sends, by the ids its `$batch` names.
function sentBy(org) {
  const sent = [];
  org.onBatch = async ({ body }) => { sent.push(...idsIn(body)); return null; };
  return sent;
}

module.exports = { LOG, setup, nonGets, filterFix, idsIn, lower, journalLines, shape, runnerWith, realPort, realAppend, interrupted, cutJournal, sentBy };
