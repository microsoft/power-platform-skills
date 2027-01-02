'use strict'; // @test area=hosts layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What a caller can observe of the SDK uptake, measured on BOTH SDKs: the parent's (SDK commit 4e3a1001250e, read from git history by
// helpers/uptake-parent-bundle.js) and the vendored one. Each data-repair case
// runs one fixture - the same plan, rows, replies and scheduling - on each side (helpers/uptake-paired.js, whose header says what
// one observation holds: each request the plugin's client was asked to send, recorded before any fault, with its query, headers,
// body and answer status; the runner's whole answer or throw; each file left in the app folder by content; each row's fields; the
// callback log). A case names the places it lets differ (`admits`); the old and new value at each is pinned in
// fixtures/sdk-uptake-paired.json (written from the same fixtures: helpers/uptake-paired-cases.js --write). Any other difference -
// a changed, extra or missing request, file, row, field or log entry, or a changed exit - fails the case, and each case also
// checks that every generated one-place mutation of either side's observation fails it.
//
// Each case is labelled by who can reach it:
//   plugin    a shipped command or the engine's data.fix operation gets there through its own validation and binding; the case
//             says which entry point and what is forwarded.
//   SDK-only  no plugin path does; the case names the binding that excludes it. The command line's SDK is
//             scripts/host/sdk-bundle.js's, which hands the SDK no host record of its own; the one host record a command line
//             session is handed is the opt-in digest of an apply's two build bases and its page backend (engine/transport/sdk-facade.js `hostHash`), a
//             null-prototype record of `sha256` alone over the Node hash port, so no other host member (parseUrl, randomUUID, now,
//             sleep) can be faulted from the plugin; and its HTTP client, engine/transport/http-client.js, builds each answer as a
//             plain record of data (so an answer getter cannot be planted from it).
// These are SDK changes taken with the uptake, not plugin changes: the plugin passes them through as they are.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../helpers/uptake-paired.js');
const { CASES, PINS } = require('../helpers/uptake-paired-cases.js');
const { skipWithoutParent, requireParentFiles, requireParentSafeCodes, SOURCE, BLOBS } = require('../helpers/uptake-parent-bundle.js');
const { fromHistory } = require('../helpers/git-history.js');
const H = require('../helpers/push-result-bundles.js');
const S = require('../helpers/push-result-scenarios.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { hashPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/hash.js');
const { CORE } = require('../helpers/sdk-host-bootstrap.js');
const { ORIGIN, createDataFixOrg } = require('../helpers/data-fix-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { runDataFixOnEngine } = require('../../../../../../plugins/model-apps/scripts/host/data-fix-run.js');
// The engine as a host makes it (engine/index.js, two-argument form), so the projection checked is the one a run answers with.
const createEngine = require('../../../engine/tests/helpers/registered-engine.js').deploymentEngine();
const { planFiles, planSpec } = require('../../../engine/tests/helpers/plan-files.js');
const { SERVICES } = require('../../../engine/tests/helpers/node-url-facts.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const SAFE_CODES = require('../../../../../../plugins/model-apps/engine/sdk-safe-codes.json');

const PINNED = JSON.parse(fs.readFileSync(PINS, 'utf8'));
const skip = skipWithoutParent();
// The runner's own identity read; the SDK's requests name v9.0.
const WHO_AM_I = '/api/data/v9.2/WhoAmI';
const writes = (side) => side.requests.filter((r) => r.method !== 'GET');
const statuses = (side) => side.outcome.result.outcomes.map((o) => o.status);
const remainingIds = (side) => (side.outcome.result.remaining ? side.outcome.result.remaining.rows.map((r) => r.id) : []);
// A citation of a numbered section of a document the SDK does not publish ("<word>-<word> <n>.<n>"), which the old core's
// diagnostics carried, after a field (", <citation>") or alone in parentheses. Matched by shape, so no section is named here.
const INTERNAL_CITATION = /\b[a-z]+-[a-z]+ \d+\.\d+\b/;
const INTERNAL_CITATIONS = new RegExp(INTERNAL_CITATION.source, 'g');
const uncited = (text) => text.replace(new RegExp(`, ${INTERNAL_CITATION.source}`, 'g'), '');

const PAIRED = {
  waitRejects: {
    label: 'SDK-only (a host sleep)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/stoppedBy/code',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/code',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/message', '/outcome/answer/summary/stoppedBy/code',
      '/outcome/result/stoppedBy/code', '/outcome/result/stoppedBy/message',
    ],
    check(pair) {
      assert.equal(pair.old.outcome.answer.summary.stoppedBy.code, 'SDK_OPERATION_STOPPED');
      assert.equal(pair.new.outcome.answer.summary.stoppedBy.code, 'DATA_FIX_THROTTLE_WAIT_FAILED');
      assert.match(pair.new.outcome.result.stoppedBy.message, /^The wait before retrying the throttled rows failed\./);
      for (const side of [pair.old, pair.new]) {
        assert.equal(writes(side).length, 1, 'one write, not resent');
        assert.deepEqual(statuses(side), ['notAttempted']);
      }
    },
  },
  envelope429: {
    label: 'plugin (the reply to the data-fix command\'s own client)',
    // The newer SDK decodes the unframed JSON before it judges the reply, so it recognizes the service-protection refusal.
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/notAttempted',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/unknown',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/remaining',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/stoppedBy/code',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/stoppedBy/httpStatus',
      '/files/.data-fix~1plan~1result-002-apply.json/json/counts/notAttempted',
      '/files/.data-fix~1plan~1result-002-apply.json/json/counts/unknown',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/httpStatus',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/status',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/code',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/httpStatus',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/message',
      '/outcome/answer/operation/counts/notAttempted', '/outcome/answer/operation/counts/unknown', '/outcome/answer/operation/status',
      '/outcome/answer/summary/counts/notAttempted', '/outcome/answer/summary/counts/unknown', '/outcome/answer/summary/remaining',
      '/outcome/answer/summary/stoppedBy/code', '/outcome/answer/summary/stoppedBy/httpStatus',
      '/outcome/result/counts/notAttempted', '/outcome/result/counts/unknown', '/outcome/result/outcomes/0/httpStatus',
      '/outcome/result/outcomes/0/status', '/outcome/result/remaining', '/outcome/result/stoppedBy/code',
      '/outcome/result/stoppedBy/httpStatus', '/outcome/result/stoppedBy/message',
    ],
    check(pair) {
      // The fixture answers the write in place of the org (a 429 batch envelope); the recorder sits outside it, so the one batch
      // the client was asked to send is recorded with that answer on either side, and no other write follows it.
      for (const side of [pair.old, pair.new]) {
        assert.deepEqual(writes(side).map((r) => [r.method, r.target, r.status]), [['POST', '/api/data/v9.0/$batch', 429]]);
      }
      assert.deepEqual(pair.old.outcome.answer.summary.stoppedBy, { code: 'DATA_FIX_REQUEST_UNKNOWN_OUTCOME', httpStatus: 429 });
      assert.deepEqual(statuses(pair.old), ['unknown']);
      assert.deepEqual(pair.new.outcome.answer.summary.stoppedBy, { code: 'DATA_FIX_THROTTLE_WAIT_FAILED' });
      assert.deepEqual(statuses(pair.new), ['notAttempted']);
      assert.equal(P.valueAt(pair.old, BATCH_JOURNAL), undefined);
      const last = P.valueAt(pair.new, BATCH_JOURNAL).text.trimEnd().split('\n').at(-1);
      assert.deepEqual(JSON.parse(last), { event: 'outcome', index: 0, outcome: 'refused', httpStatus: 429,
        ids: ['row0'], rows: [{ id: 'row0', status: 'notAttempted' }] });
    },
  },
  stopNoCode: {
    label: 'SDK-only (the SDK\'s own stop error from a host sleep)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/complete',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/applied',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/notAttempted',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/remaining',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/revertible',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/stoppedBy',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/throttle/waitedMs',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/throttle/waits',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/verification/asPlanned',
      '/files/.data-fix~1plan~1result-002-apply.json/json/complete', '/files/.data-fix~1plan~1result-002-apply.json/json/counts/applied',
      '/files/.data-fix~1plan~1result-002-apply.json/json/counts/notAttempted',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/etag',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/revertible',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/status',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/stored',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/verification',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining', '/files/.data-fix~1plan~1result-002-apply.json/json/revert',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy',
      '/files/.data-fix~1plan~1result-002-apply.json/json/throttle/waitedMs',
      '/files/.data-fix~1plan~1result-002-apply.json/json/throttle/waits',
      '/files/.data-fix~1plan~1result-002-apply.json/json/verification/asPlanned', '/outcome/answer/operation/counts/applied',
      '/outcome/answer/operation/counts/notAttempted', '/outcome/answer/operation/status',
      '/outcome/answer/operation/verification/asPlanned', '/outcome/answer/summary/complete', '/outcome/answer/summary/counts/applied',
      '/outcome/answer/summary/counts/notAttempted', '/outcome/answer/summary/remaining', '/outcome/answer/summary/revertible',
      '/outcome/answer/summary/stoppedBy', '/outcome/answer/summary/throttle/waitedMs', '/outcome/answer/summary/throttle/waits',
      '/outcome/answer/summary/verification/asPlanned', '/outcome/result/complete', '/outcome/result/counts/applied',
      '/outcome/result/counts/notAttempted', '/outcome/result/outcomes/0/etag', '/outcome/result/outcomes/0/revertible',
      '/outcome/result/outcomes/0/status', '/outcome/result/outcomes/0/stored', '/outcome/result/outcomes/0/verification',
      '/outcome/result/remaining', '/outcome/result/revert', '/outcome/result/stoppedBy', '/outcome/result/throttle/waitedMs',
      '/outcome/result/throttle/waits', '/outcome/result/verification/asPlanned', '/requests/5', '/rows/0/contoso_note', '/rows/0/etag',
    ],
    check(pair) {
      assert.equal(writes(pair.old).length, 2, 'old: the throttled part, then its resend');
      assert.deepEqual(statuses(pair.old), ['applied']);
      assert.equal(writes(pair.new).length, 1, 'new: the throttled part only');
      assert.deepEqual(statuses(pair.new), ['notAttempted']);
      assert.equal(pair.new.outcome.answer.summary.stoppedBy.code, 'DATA_FIX_THROTTLE_WAIT_FAILED');
    },
  },
  nowFails: {
    label: 'SDK-only (a host clock)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/outcome/answer',
      '/outcome/result', '/outcome/threw',
    ],
    check(pair) {
      assert.deepEqual(pair.old.outcome.threw, { message: 'the host clock failed' });
      assert.deepEqual(statuses(pair.new), ['applied', 'applied']);
      assert.equal(writes(pair.old).length, 1);
      assert.equal(writes(pair.new).length, 1, 'no write is repeated');
      // The fallback stamp: the clock failed after the writes, so the revert plan carries the time the plan was made.
      assert.equal(pair.new.raw.outcome.result.revert.createdAt, pair.new.raw.plan.plan.createdAt);
    },
  },
  uuidFails: {
    label: 'SDK-only (a host id source)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/outcome/answer',
      '/outcome/result', '/outcome/threw',
    ],
    check(pair) {
      assert.deepEqual(pair.old.outcome.threw, { message: 'the host id source failed' });
      assert.deepEqual(statuses(pair.new), ['applied', 'applied']);
      assert.equal(writes(pair.new).length, 1, 'no write is repeated');
      // The fallback stamp: no new id could be minted, so the revert plan carries the applied plan's own id.
      assert.equal(pair.new.raw.outcome.result.revert.planId, pair.new.raw.planId);
    },
  },
  bodyBatch: {
    label: 'SDK-only (an answer getter)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/notAttempted',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/unknown',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/remaining',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/stoppedBy/code',
      '/files/.data-fix~1plan~1result-002-apply.json/json/counts/notAttempted',
      '/files/.data-fix~1plan~1result-002-apply.json/json/counts/unknown',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/0/status',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining/rows/0/before/contoso_note',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining/rows/0/etag',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining/rows/0/id',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining/rows/0/name',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining/rows/1',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/code',
      '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy/message', '/outcome/answer/operation/counts/notAttempted',
      '/outcome/answer/operation/counts/unknown', '/outcome/answer/operation/status', '/outcome/answer/summary/counts/notAttempted',
      '/outcome/answer/summary/counts/unknown', '/outcome/answer/summary/remaining', '/outcome/answer/summary/stoppedBy/code',
      '/outcome/result/counts/notAttempted', '/outcome/result/counts/unknown', '/outcome/result/outcomes/0/status',
      '/outcome/result/remaining/rows/0/before/contoso_note', '/outcome/result/remaining/rows/0/etag',
      '/outcome/result/remaining/rows/0/id', '/outcome/result/remaining/rows/0/name', '/outcome/result/remaining/rows/1',
      '/outcome/result/stoppedBy/code', '/outcome/result/stoppedBy/message',
    ],
    check(pair) {
      assert.equal(pair.old.outcome.answer.summary.stoppedBy.code, 'DATA_FIX_REQUEST_NOT_SENT');
      assert.deepEqual(statuses(pair.old), ['notAttempted', 'notAttempted']);
      assert.equal(pair.new.outcome.answer.summary.stoppedBy.code, 'DATA_FIX_REQUEST_UNKNOWN_OUTCOME');
      assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']);
      assert.deepEqual(remainingIds(pair.new), ['row1'], 'the uncertain row is not in the retryable remainder');
      for (const side of [pair.old, pair.new]) assert.equal(writes(side).length, 1);
    },
  },
  bodyDirect: {
    label: 'SDK-only (an answer getter)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/outcome/answer',
      '/outcome/result', '/outcome/threw',
    ],
    check(pair) {
      assert.deepEqual(pair.old.outcome.threw, { message: 'the answer body cannot be read' });
      assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']);
      assert.deepEqual(remainingIds(pair.new), ['row1'], 'the uncertain row is not in the retryable remainder');
      for (const side of [pair.old, pair.new]) assert.equal(writes(side).length, 1);
    },
  },
  statusCount: {
    label: 'SDK-only (an answer getter)',
    admits: [
      '/log/3',
    ],
    check(pair) {
      assert.equal(pair.old.log.length, 4);
      assert.equal(pair.new.log.length, 3);
    },
  },
  statusRead3: {
    label: 'SDK-only (an answer getter)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/outcome/answer',
      '/outcome/result', '/outcome/threw',
    ],
    check(pair) {
      assert.deepEqual(pair.old.outcome.threw, { message: 'the answer status cannot be read' });
      assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']);
      for (const side of [pair.old, pair.new]) assert.equal(writes(side).length, 1);
    },
  },
  statusRead4: {
    label: 'SDK-only (an answer getter)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/log/3',
      '/outcome/answer', '/outcome/result', '/outcome/threw', '/requests/5', '/rows/1/contoso_note', '/rows/1/etag',
    ],
    check(pair) {
      assert.deepEqual(pair.old.outcome.threw, { message: 'the answer status cannot be read' });
      assert.equal(writes(pair.old).length, 1, 'old: threw after one write');
      assert.equal(pair.new.log.length, 3, 'new: never makes the fourth read');
      assert.deepEqual(statuses(pair.new), ['unknown', 'applied'], 'new: goes on to the second row');
      assert.equal(writes(pair.new).length, 2);
    },
  },
  nullBatch: { label: 'plugin (the reply to the data-fix command\'s own client)', admits: [], check: (pair) => assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']) },
  nullDirect: { label: 'SDK-only (an HttpClient without postRaw)', admits: [], check: (pair) => assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']) },
  statusObjectBatch: { label: 'plugin (the reply to the data-fix command\'s own client)', admits: [], check: (pair) => assert.deepEqual(statuses(pair.new), ['applied', 'applied']) },
  statusObjectDirect: { label: 'SDK-only (an HttpClient without postRaw)', admits: [], check: (pair) => assert.deepEqual(statuses(pair.new), ['applied', 'applied']) },
  replyGetterBatch: {
    label: 'plugin (the reply to the data-fix command\'s own client)',
    admits: [],
    check: (pair) => {
      assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']);
      assert.deepEqual(pair.new.log, ['body read']);
    },
  },
  replyGetterDirect: { label: 'SDK-only (an HttpClient without postRaw)', admits: [], check: (pair) => assert.deepEqual(statuses(pair.new), ['unknown', 'notAttempted']) },
  ordinary: { label: 'plugin (the data-fix command, no fault)', admits: [], check: (pair) => assert.deepEqual(statuses(pair.new), ['applied', 'applied']) },
  beforeNotFunction: {
    label: 'plugin (engine data.fix options; see the engine case below)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/outcome/answer',
      '/outcome/result', '/outcome/threw', '/requests/2', '/requests/3', '/requests/4', '/requests/5', '/rows/0/contoso_note',
      '/rows/0/etag', '/rows/1/contoso_note', '/rows/1/etag',
    ],
    check(pair) {
      assert.deepEqual(statuses(pair.old), ['applied', 'applied'], 'old: the option was ignored');
      assert.deepEqual(pair.new.outcome.threw, { code: 'INVALID_ARGUMENT', message: 'applyDataFix `beforeBatch` must be a function, not string' });
      assert.deepEqual(pair.new.requests.map((r) => r.target), [WHO_AM_I, WHO_AM_I], 'new: only the runner\'s own reads; the SDK sent nothing');
    },
  },
  afterNotFunction: {
    label: 'plugin (engine data.fix options)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json', '/files/.data-fix~1plan~1result-002-apply.json', '/outcome/answer',
      '/outcome/result', '/outcome/threw', '/requests/2', '/requests/3', '/requests/4', '/requests/5', '/rows/0/contoso_note',
      '/rows/0/etag', '/rows/1/contoso_note', '/rows/1/etag',
    ],
    check(pair) {
      assert.deepEqual(pair.new.outcome.threw, { code: 'INVALID_ARGUMENT', message: 'applyDataFix `afterBatch` must be a function, not string' });
      assert.deepEqual(pair.new.requests.map((r) => r.target), [WHO_AM_I, WHO_AM_I]);
    },
  },
  bracket: {
    label: 'SDK-only (a function option: the engine refuses it as not plain data)',
    admits: [
      '/log/0/0', '/log/0/1', '/log/2', '/log/3', '/log/4', '/log/5',
    ],
    check(pair) {
      assert.deepEqual(pair.old.log, [['write', 'POST'], ['write', 'POST']], 'old: the callbacks were never called');
      const shape = pair.new.log.map((entry) => entry[0]);
      assert.deepEqual(shape, ['before', 'write', 'after', 'before', 'write', 'after']);
      assert.deepEqual(pair.new.log[0][1], { index: 0, ids: ['row0'], bytes: 628 });
      assert.equal(pair.new.log[2][1].outcome, 'done');
      assert.deepEqual(pair.new.log[5][1].rows.map((r) => [r.id, r.status]), [['row1', 'applied']]);
    },
  },
  beforeThrows: {
    label: 'SDK-only (a function option)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/refusedBeforeWrite',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/result',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary', '/files/.data-fix~1plan~1result-002-apply.json', '/log/0',
      '/outcome/answer', '/outcome/result', '/outcome/threw', '/requests/4', '/requests/5', '/rows/0/contoso_note', '/rows/0/etag',
      '/rows/1/contoso_note', '/rows/1/etag',
    ],
    check(pair) {
      assert.equal(pair.new.outcome.threw.code, 'DATA_FIX_HOST_CALLBACK_FAILED');
      assert.deepEqual(writes(pair.new), [], 'no write');
      assert.deepEqual(pair.new.rows.map((r) => r.contoso_note), ['SENTINEL-c0ffee-business-value-0', 'SENTINEL-c0ffee-business-value-1']);
    },
  },
  afterThrows: {
    label: 'SDK-only (a function option)',
    admits: [
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/complete',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/applied',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/counts/notAttempted',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/remaining',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/revertible',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/stoppedBy',
      '/files/.data-fix~1plan~1journal-002-apply-result.json/json/summary/verification/asPlanned',
      '/files/.data-fix~1plan~1result-002-apply.json/json/complete', '/files/.data-fix~1plan~1result-002-apply.json/json/counts/applied',
      '/files/.data-fix~1plan~1result-002-apply.json/json/counts/notAttempted',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/1/etag',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/1/revertible',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/1/status',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/1/stored',
      '/files/.data-fix~1plan~1result-002-apply.json/json/outcomes/1/verification',
      '/files/.data-fix~1plan~1result-002-apply.json/json/remaining', '/files/.data-fix~1plan~1result-002-apply.json/json/revert/planId',
      '/files/.data-fix~1plan~1result-002-apply.json/json/revert/rows/1', '/files/.data-fix~1plan~1result-002-apply.json/json/stoppedBy',
      '/files/.data-fix~1plan~1result-002-apply.json/json/verification/asPlanned', '/log/0', '/log/1',
      '/outcome/answer/operation/counts/applied', '/outcome/answer/operation/counts/notAttempted', '/outcome/answer/operation/status',
      '/outcome/answer/operation/verification/asPlanned', '/outcome/answer/summary/complete', '/outcome/answer/summary/counts/applied',
      '/outcome/answer/summary/counts/notAttempted', '/outcome/answer/summary/remaining', '/outcome/answer/summary/revertible',
      '/outcome/answer/summary/stoppedBy', '/outcome/answer/summary/verification/asPlanned', '/outcome/result/complete',
      '/outcome/result/counts/applied', '/outcome/result/counts/notAttempted', '/outcome/result/outcomes/1/etag',
      '/outcome/result/outcomes/1/revertible', '/outcome/result/outcomes/1/status', '/outcome/result/outcomes/1/stored',
      '/outcome/result/outcomes/1/verification', '/outcome/result/remaining', '/outcome/result/revert/planId',
      '/outcome/result/revert/rows/1', '/outcome/result/stoppedBy', '/outcome/result/verification/asPlanned', '/requests/5',
      '/rows/1/contoso_note', '/rows/1/etag',
    ],
    check(pair) {
      assert.deepEqual(statuses(pair.new), ['applied', 'notAttempted'], 'what was written is kept; the next write is not sent');
      assert.equal(pair.new.outcome.answer.summary.stoppedBy.code, 'DATA_FIX_HOST_CALLBACK_FAILED');
      assert.equal(writes(pair.new).length, 1);
    },
  },
};

// The plugin's per-batch journal (a listed change to what the command lines do) rides on the new SDK's beforeBatch /
// afterBatch seam, which the old SDK does not have: on the new side alone, every fixture whose apply reaches its first
// batch leaves the journal, and nothing else differs for it. The two fixtures whose callback is not a function are
// refused before any batch, so neither side has one.
const BATCH_JOURNAL = '/files/.data-fix~1plan~1batches-001-apply.jsonl';
const NO_BATCH = new Set(['beforeNotFunction', 'afterNotFunction']);
for (const [name, entry] of Object.entries(PAIRED)) {
  if (NO_BATCH.has(name)) continue;
  const { check } = entry;
  entry.admits = [...entry.admits, BATCH_JOURNAL];
  entry.check = (pair) => {
    check(pair);
    assert.equal(P.valueAt(pair.old, BATCH_JOURNAL), undefined, `${name}: the old SDK calls no per-batch callback`);
    const [header, first] = P.valueAt(pair.new, BATCH_JOURNAL).text.split('\n').map((line) => (line ? JSON.parse(line) : null));
    assert.deepEqual([header.kind, header.version, header.seq, header.phase], ['dataFixBatchLog', 1, 1, 'apply'], name);
    assert.deepEqual([first.event, first.index], ['intent', 0], `${name}: the first batch's intent is recorded before it is sent`);
  };
}

test('every paired data-repair fixture has its admitted places and pins, and no more', () => {
  assert.deepEqual(Object.keys(PAIRED).sort(), Object.keys(CASES).sort());
  assert.deepEqual(Object.keys(PINNED).sort(), Object.keys(CASES).sort());
  for (const [name, { admits }] of Object.entries(PAIRED)) assert.deepEqual(Object.keys(PINNED[name]).sort(), [...admits].sort(), name);
});

// The public commit fetched in CI contains all three pinned blobs: CI's shallow checkout fetches SOURCE
// (helpers/uptake-parent-bundle.js) by hash, and SOURCE's tree must hold every pinned blob.
test('the parent\'s SDK blobs come from the public commit CI fetches, and its tree holds each of them', { skip }, () => {
  const workflow = fs.readFileSync(path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', '.github', 'workflows', 'model-apps-script-tests.yml'), 'utf8');
  const step = /- name: fetch-sdk-uptake-parent\r?\n\s+shell: bash\r?\n\s+run: git fetch --no-tags --depth=1 origin ([0-9a-f]{40})\r?\n/.exec(workflow);
  assert.ok(step, 'the workflow has the fetch step');
  assert.equal(step[1], SOURCE, 'the step fetches the commit the blobs are read from');
  const tree = String(fromHistory(['ls-tree', '-r', '--full-tree', SOURCE], { cwd: SORTED_TESTS_DIR }) || '');
  for (const [name, { blob }] of Object.entries(BLOBS)) assert.match(tree, new RegExp(`\\bblob ${blob}\\t`), `${SOURCE} holds the parent's ${name}`);
});

for (const [name, { label, admits, check }] of Object.entries(PAIRED)) {
  test(`data repair, ${name} [${label}]: old and new differ exactly where admitted`, { skip }, async () => {
    const pair = await P.pairedRepair(CASES[name]);
    const admitted = Object.fromEntries(admits.map((pointer) => [pointer, PINNED[name][pointer]]));
    P.assertPaired(assert, pair, admitted);
    check(pair);
    // Every one-place change to either side - a leaf's value or kind, a list or record one longer or shorter - must fail.
    assert.ok(P.assertEveryMutationFails(assert, pair, admitted) > 100, 'mutations were generated');
  });
}

// The normaliser makes only a path below the app folder platform-neutral: one run's paths, written by path.win32 (either separator)
// or path.posix, give one observation; any other backslash - in a message, in JSON text a file holds - is kept as written. Every
// generated path (each segment shape, each depth, each separator mix Windows accepts) is checked, and a changed segment still differs.
test('the paired normaliser: an app-folder path reads the same from Windows and POSIX, and nothing else is rewritten', () => {
  const plan = '0f0e0d0c-0b0a-4908-8706-050403020100';
  const named = new Map([[plan, 'plan']]);
  const dirs = { win32: 'C:\\Users\\maker\\AppData\\Local\\Temp\\uptake-paired-app-Ab9', posix: '/tmp/uptake-paired-app-Ab9' };
  const segmentSets = [['result-002-apply.json'], ['.data-fix', plan, 'result-002-apply.json'], ['.data-fix', plan, 'journal-002-apply-result.json'], ['a_b', 'C.D', '0-9']];
  let checked = 0;
  for (const segments of segmentSets) {
    const seen = {};
    for (const [name, platform] of [['win32', path.win32], ['posix', path.posix]]) {
      // Each segment led by its separator: on Windows `\`, `/` or the two alternating; on POSIX `/`.
      const joins = name === 'win32' ? [(s) => s.map((x) => `\\${x}`).join(''), (s) => s.map((x) => `/${x}`).join(''), (s) => s.map((x, i) => (i % 2 ? `/${x}` : `\\${x}`)).join('')] : [(s) => s.map((x) => `/${x}`).join('')];
      for (const join of joins) {
        const file = `${dirs[name]}${join(segments)}`;
        const value = { resultFile: file, message: `Wrote ${file}.`, text: JSON.stringify({ file }), kept: 'a\\b \\d+ C:\\elsewhere\\x' };
        const out = P.normalise(value, { named, appDir: dirs[name], platform });
        const want = `<app>/${segments.map((s) => (s === plan ? 'plan' : s)).join('/')}`;
        assert.equal(out.resultFile, want, `${name} ${file}`);
        assert.equal(out.message, `Wrote ${want}.`);
        assert.equal(out.text, JSON.stringify({ file: want }));
        assert.equal(out.kept, value.kept, 'a backslash outside an app-folder path is kept');
        seen[name] = out;
        checked += 1;
      }
    }
    assert.deepEqual(seen.win32, seen.posix);
  }
  // A backslash on POSIX is part of a name, not a separator; and a changed segment is still a different observation.
  assert.equal(P.normalise({ f: `${dirs.posix}/a\\b` }, { named, appDir: dirs.posix, platform: path.posix }).f, '<app>/a\\b');
  assert.notDeepEqual(P.normalise({ f: path.win32.join(dirs.win32, 'x', 'result.json') }, { named, appDir: dirs.win32, platform: path.win32 }),
    P.normalise({ f: path.posix.join(dirs.posix, 'y', 'result.json') }, { named, appDir: dirs.posix, platform: path.posix }));
  assert.ok(checked >= 16, 'every generated form was checked');
});

// The recorder keeps the request target as the client was handed it. Each target the paired fixtures sent is mutated BEFORE the
// recorder sees it - another API version, one character percent-escaped or unescaped, one character changed, a query pair added -
// and every mutation must record as another entry. (Before, the path was percent-decoded and its `/api/data/v9.x` prefix removed,
// so /api/data/v9.1/WhoAmI and /api/data/v9.2/WhoAmI recorded as one.)
test('the paired recorder: every mutation of a sent request target, made before recording, records as another request', () => {
  const targets = new Set(['/api/data/v9.1/WhoAmI']);
  for (const pins of Object.values(PINNED)) {
    (function walk(v) {
      if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
      if (v && typeof v === 'object' && typeof v.target === 'string') targets.add(v.target);
    }(pins));
  }
  assert.ok(targets.size >= 4, 'the fixtures\' targets were read');
  const entry = (target) => JSON.stringify(P.requestEntry({ method: 'GET', url: `${ORIGIN}${target}`, headers: { Accept: 'application/json' } }));
  const mutationsOf = (target) => {
    const out = [];
    const version = /\/v(\d+)\.(\d+)\//.exec(target);
    if (version) for (const v of ['9.0', '9.1', '9.2', '10.0']) if (v !== `${version[1]}.${version[2]}`) out.push(target.replace(version[0], `/v${v}/`));
    for (let i = 1; i < target.length; i += 1) {
      const c = target[i];
      if (/[A-Za-z0-9',()$=]/.test(c)) out.push(`${target.slice(0, i)}%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}${target.slice(i + 1)}`);
      out.push(`${target.slice(0, i)}${c === 'x' ? 'y' : 'x'}${target.slice(i + 1)}`);
    }
    for (const m of target.matchAll(/%([0-9A-F]{2})/g)) out.push(`${target.slice(0, m.index)}${String.fromCharCode(parseInt(m[1], 16))}${target.slice(m.index + 3)}`);
    out.push(`${target}${target.includes('?') ? '&' : '?'}$top=1`);
    return out;
  };
  let tried = 0;
  for (const target of targets) {
    assert.equal(JSON.parse(entry(target)).target, target, 'the target is recorded as handed');
    for (const mutated of mutationsOf(target)) {
      tried += 1;
      assert.notEqual(entry(mutated), entry(target), `${target} -> ${mutated}`);
    }
  }
  assert.ok(tried > 500, `mutations were generated (${tried})`);
});

// End to end: the new side's client hands every request on under API version 9.1 (the runner's reads name 9.2, the SDK's 9.0) (as a changed SDK would send it), rewritten
// before the recorder; the paired assertion must fail on the target of each request.
test('data repair: a request target changed before recording on one side is a difference no case admits', { skip }, async () => {
  const name = 'envelope429';
  const spec = CASES[name];
  const pair = { old: (await P.pairedRepair(spec)).old };
  const rewrite = (req) => ({ ...req, url: req.url.replace(/\/api\/data\/v9\.\d+\//, '/api/data/v9.1/') });
  pair.new = (await P.pairedRepair({ ...spec, rewrite })).new;
  const admitted = Object.fromEntries(PAIRED[name].admits.map((pointer) => [pointer, PINNED[name][pointer]]));
  assert.throws(() => P.assertPaired(assert, pair, admitted), (error) => error instanceof assert.AssertionError && /\/requests\/0\/target/.test(error.message) && /\/plan\/requests\/0\/target/.test(error.message));
  assert.ok(pair.new.requests.every((r) => r.target.startsWith('/api/data/v9.1/')));
});

// The engine's data.fix takes `options` as any value (engine/operations/data-fix.js `options: { type: 'any' }`), checks only that it
// is plain data, and hands it on unchanged (engine/data/fix-runner.js applyAndRender: `sdk.applyDataFix(plan, options)`). So a
// nonfunction callback reaches the SDK from the plugin - the old SDK ignored it (the paired case above) and the new one refuses it -
// while a function, the only form a callback can run in, is refused by the engine first: that check is the exclusion of the callback
// cases.
test('engine data.fix: a nonfunction callback reaches the SDK and is refused before any SDK request; a function never reaches it', async () => {
  // Each attempt plans afresh: an apply that the runner journalled as sent is never resumed.
  const attempt = async (options) => {
    const org = createDataFixOrg({ rows: 2 });
    const httpClient = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request: org.request, sleep: async () => {} });
    const appDir = makeTempDir('uptake-engine-callback-');
    const plan = await runDataFixOnEngine({ verb: 'plan', appDir }, { env: ORIGIN, httpClient, request: P.REQUEST });
    const mark = org.requests.length;
    const error = await runDataFixOnEngine({ verb: 'apply', appDir, planId: plan.planId, approve: plan.planDigest, options }, { env: ORIGIN, httpClient }).then(() => null, (e) => e);
    return { error, sent: org.requests.slice(mark).map((r) => r.method + ' ' + r.path.split('?')[0]), rows: [...org.tickets.values()].map((t) => t.contoso_note) };
  };
  const untouched = ['SENTINEL-c0ffee-business-value-0', 'SENTINEL-c0ffee-business-value-1'];
  for (const key of ['beforeBatch', 'afterBatch']) {
    const { error, sent, rows } = await attempt({ batchSize: 1, [key]: 'x' });
    assert.equal(error && error.code, 'INVALID_ARGUMENT', key);
    assert.equal(error.message, 'applyDataFix `' + key + '` must be a function, not string');
    assert.deepEqual(sent.filter((r) => !/WhoAmI/.test(r)), [], key + ': the SDK sent nothing');
    assert.deepEqual(rows, untouched);
  }
  const { error, sent, rows } = await attempt({ batchSize: 1, beforeBatch: () => {} });
  assert.equal(error && error.code, 'INVALID_INPUT');
  assert.match(error.message, /not-plain-data at input\/options\/beforeBatch/);
  assert.deepEqual(sent, [], 'refused before any request');
  assert.deepEqual(rows, untouched);
});

test('the two new codes are classified apart: the thrown callback code is in the safe projection, the returned wait code is not', { skip }, async () => {
  assert.ok(SAFE_CODES.DATA_FIX_HOST_CALLBACK_FAILED, 'the thrown callback code is pinned');
  assert.equal(SAFE_CODES.DATA_FIX_THROTTLE_WAIT_FAILED, undefined, 'the wait code is returned in a result, never thrown');
  assert.equal(requireParentSafeCodes().DATA_FIX_HOST_CALLBACK_FAILED, undefined, 'it is new with the uptake');
  const core = P.bareCores().new;
  const org = createDataFixOrg({ rows: 1 });
  const http = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request: org.request, sleep: async () => {} });
  const records = core.createRecordsApi(core.createDataverseConnection({ instanceUrl: ORIGIN, httpClient: http, host: P.fixedHost() }));
  const plan = await records.planDataFix(P.REQUEST);
  const thrown = await records.applyDataFix(plan, { beforeBatch: () => { throw new Error('the host callback failed'); } }).then(() => null, (e) => e);
  assert.ok(thrown instanceof core.SdkError);
  assert.equal(core.toSafeError(thrown).code, 'DATA_FIX_HOST_CALLBACK_FAILED');
  // A run whose implementation throws that error, with this core handed in as the engine's SDK, answers with the pinned projection.
  const engine = createEngine({ files: planFiles({ fail: thrown }) }, { services: SERVICES, profile: 'local', capabilities: ['files'], sdk: core });
  const envelope = await engine.run({ op: 'app.plan', input: { spec: planSpec(), env: 'https://fabrikam.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } });
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.details.sdkCode, 'DATA_FIX_HOST_CALLBACK_FAILED');
  assert.equal(envelope.error.message, `operation 'app.plan' failed: ${SAFE_CODES.DATA_FIX_HOST_CALLBACK_FAILED.message}`);
});

// The connection binding's host record, on each bare core. SDK-only in what it refuses: the plugin's records hold `sha256` alone (an
// apply's two build bases and its page backend, engine/transport/sdk-facade.js `hostHash`) or parseUrl, randomUUID, now and sleep and a digest only over a hash
// port (engine/transport/sdk-host.js), each digest made by engine/transport/sdk-host-digest.js over the host's hash port, so no plugin
// path hands the SDK an unknown member or a digest that is not a function. The SDK checks a digest's four known answers when the
// connection is bound and afterwards only the form of each answer, so a digest that answers those four and is wrong elsewhere is not
// refused: `wrongDigest` below is refused because it fails a known answer, and the plugin binds only the Node port's real SHA-256.
test('host digest [SDK-only]: the record\'s members and sha256 are refused or accepted as pinned, with no request', { skip }, () => {
  const realSha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  const hosts = {
    unknownMember: { parseUrl: P.parseUrl, colour: 1 },
    notFunction: { parseUrl: P.parseUrl, sha256: 'x' },
    wrongDigest: { parseUrl: P.parseUrl, sha256: () => '0'.repeat(64) },
    realDigest: { parseUrl: P.parseUrl, sha256: realSha256 },
  };
  const RECORD = 'INVALID_ARGUMENT | A connection binding host must be a record with only now, randomUUID, sleep, parseUrl, log and signal.';
  const expected = {
    old: { unknownMember: RECORD, notFunction: RECORD, wrongDigest: RECORD, realDigest: RECORD },
    new: {
      unknownMember: 'INVALID_ARGUMENT | A connection binding host must be a record with only now, randomUUID, sleep, parseUrl, log, signal and sha256.',
      notFunction: 'INVALID_ARGUMENT | A connection binding host member sha256 must be a function (host.sha256).',
      wrongDigest: 'INVALID_ARGUMENT | A connection host sha256(bytes) must synchronously return the SHA-256 of bytes as 64 lower-case hexadecimal digits (host.sha256).',
      realDigest: 'accepted',
    },
  };
  for (const side of P.SIDES) {
    const core = P.bareCores()[side];
    const org = createDataFixOrg({ rows: 1 });
    const http = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request: org.request, sleep: async () => {} });
    const answer = (host) => {
      try {
        core.createDataverseConnection({ instanceUrl: ORIGIN, httpClient: http, host });
        return 'accepted';
      } catch (e) {
        return `${e.code} | ${e.message}`;
      }
    };
    assert.deepEqual(Object.fromEntries(Object.entries(hosts).map(([k, host]) => [k, answer(host)])), expected[side], side);
    assert.deepEqual(org.requests, [], `${side}: no request`);
  }
});

// The new side is opted in as an apply's two build bases and its page backend opt in (`hostHash` over the Node hash port, engine/transport/sdk-facade.js), so
// its connections are handed the Node port's digest; the parent SDK, which has no host digest (and refuses a host record that holds
// one), runs its own. The stored digests must be the same.
test('host digest [plugin]: the stored digests a fetch writes through the apply\'s opted-in host digest are those the parent SDK writes with its own', { skip }, async () => {
  const stored = {};
  for (const side of P.SIDES) {
    const bundle = P.bundles()[side];
    const org = S.viewOrg({ answer: S.NO_CONTENT });
    const dir = makeTempDir('uptake-digests-');
    const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
    const opted = side === 'new' ? { hostHash: hashPort() } : {};
    const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.node.createNodeWorkspaceStorage(dir), instanceUrl: H.ORIGIN, httpClient, ...opted });
    await sdk.initWorkspace();
    await sdk.fetchArtifact('view', S.A);
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    stored[side] = walk(dir).sort().map((f) => [path.relative(dir, f).split(path.sep).join('/'), [...fs.readFileSync(f, 'utf8').matchAll(/\b[0-9a-f]{64}\b/g)].map((m) => m[0])]);
  }
  assert.ok(stored.new.some(([, digests]) => digests.length > 0), 'the fetch stored digests to compare');
  assert.deepEqual(stored.new, stored.old);
});

// SDK-only: every plugin binding supplies an id source - the command line's SDK runs where Node's crypto.randomUUID is present
// (scripts/host/sdk-bundle.js), and the hosted record passes the entropy port's (engine/transport/sdk-host.js `randomUUID`).
test('no id source [SDK-only]: a batched repair is refused with the same code, after two metadata reads before and none now', { skip }, async () => {
  const got = {};
  for (const side of P.SIDES) {
    const core = P.bareCores()[side];
    const org = createDataFixOrg({ rows: 2 });
    const http = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request: org.request, sleep: async () => {} });
    const plan = await core.createRecordsApi(core.createDataverseConnection({ instanceUrl: ORIGIN, httpClient: http, host: P.fixedHost() })).planDataFix(P.REQUEST);
    const { randomUUID, ...noIds } = P.fixedHost();
    assert.equal(typeof randomUUID, 'function');
    const mark = org.requests.length;
    const error = await core.createRecordsApi(core.createDataverseConnection({ instanceUrl: ORIGIN, httpClient: http, host: noIds })).applyDataFix(plan, { batchSize: 2 }).then(() => null, (e) => e);
    got[side] = { code: error && error.code, message: error && error.message, requests: org.requests.slice(mark).map((r) => `${r.method} ${r.path.split('?')[0]}`) };
  }
  const message = `This engine has no crypto.randomUUID, so the SDK cannot mint an id here: give the connection binding a host with randomUUID (host.randomUUID).`;
  const { message: oldMessage, ...oldRest } = got.old;
  assert.deepEqual(oldRest, {
    code: 'INVALID_ARGUMENT',
    requests: ["GET /EntityDefinitions(LogicalName='contoso_ticket')", "GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes"],
  });
  assert.match(oldMessage, INTERNAL_CITATION);
  assert.equal(uncited(oldMessage), message);
  assert.deepEqual(got.new, { code: 'INVALID_ARGUMENT', message, requests: [] });
});

// SDK-only, as the id source above: every plugin binding has a URL parser.
test('diagnostics [SDK-only]: a binding with no URL parser is refused with the same code and the internal citation gone', { skip }, async () => {
  const got = {};
  for (const side of P.SIDES) {
    const core = P.bareCores()[side];
    const org = createDataFixOrg({ rows: 1 });
    const http = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request: org.request, sleep: async () => {} });
    const { parseUrl, ...noUrl } = P.fixedHost();
    assert.equal(typeof parseUrl, 'function');
    const error = await Promise.resolve().then(() => core.createRecordsApi(core.createDataverseConnection({ instanceUrl: ORIGIN, httpClient: http, host: noUrl })).planDataFix(P.REQUEST)).then(() => null, (e) => e);
    got[side] = { code: error && error.code, message: error && error.message, requests: org.requests.length };
  }
  const message = `This engine has no URL, so the SDK cannot parse the instance URL: give the connection binding a host with parseUrl (host.parseUrl).`;
  assert.match(got.old.message, INTERNAL_CITATION);
  assert.deepEqual({ ...got.old, message: uncited(got.old.message) }, { code: 'INVALID_ARGUMENT', message, requests: 0 });
  assert.deepEqual(got.new, { code: 'INVALID_ARGUMENT', message, requests: 0 });
});

// The whole message an operation builds when a stop cuts it short, read from a core's syntax tree: every string or template literal
// that holds the operation's anchor, widened to the expression the message is built as (a choice between texts, a template the
// text is a part of, a sum of texts). A value the operation fills in at run time is `_`, so the minified names, which differ between
// builds, do not; every literal piece of the message is compared. Non-ASCII characters are written as \uXXXX.
const STOP_ANCHORS = {
  promotionCleanup: 'a stop came before it',
  bpfRestoration: 'the connection was stopped, so nothing more was sent',
  appTheme: 'came before the app\'s theme setting was written',
};
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
// It also gives the offset of each literal piece it renders (`pieces`), so a test can mark every piece and see it read. A choice's
// condition is not part of the message (it is `_`), so its literals are not pieces.
function stopMessages(coreText) {
  const ts = loadVendoredTypeScript();
  const source = ts.createSourceFile('core.cjs', coreText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ascii = (s) => s.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const render = (n, at) => {
    const piece = (p) => { at.push(p.getStart(source)); return ascii(p.text); };
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return JSON.stringify(piece(n));
    if (ts.isTemplateExpression(n)) {
      return `\`${piece(n.head)}${n.templateSpans.map((s) => `\${${render(s.expression, at)}}${piece(s.literal)}`).join('')}\``;
    }
    if (ts.isConditionalExpression(n)) return `_ ? ${render(n.whenTrue, at)} : ${render(n.whenFalse, at)}`;
    if (ts.isParenthesizedExpression(n)) return `(${render(n.expression, at)})`;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return `${render(n.left, at)} + ${render(n.right, at)}`;
    return '_';
  };
  const found = Object.fromEntries(Object.keys(STOP_ANCHORS).map((operation) => [operation, []]));
  const pieces = Object.fromEntries(Object.keys(STOP_ANCHORS).map((operation) => [operation, []]));
  const visit = (n) => {
    const literal = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)
      || ts.isTemplateMiddle(n) || ts.isTemplateTail(n);
    for (const [operation, anchor] of Object.entries(STOP_ANCHORS)) {
      if (!literal || !n.text.includes(anchor)) continue;
      let node = ts.isTemplateHead(n) ? n.parent : ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.parent.parent : n;
      for (;;) {
        const p = node.parent;
        if ((ts.isConditionalExpression(p) && p.condition !== node) || ts.isParenthesizedExpression(p)
          || (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.PlusToken)) node = p;
        else if (ts.isTemplateSpan(p)) node = p.parent;
        else break;
      }
      found[operation].push(render(node, pieces[operation]));
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return { messages: found, pieces };
}
const THEME_STOP = (cite) => '_ ? `${_ ? `The app\'s theme setting write was acknowledged (${_}${_})` : `The app\'s theme setting already held the '
  + `requested state (\${_}\${_}; no write was needed, read back)\`}, but a stop${cite} cut short \${_ ? "checking how the published app `
  + 'resolves it" : `${_ ? "" : "reading it back and "}how the app resolves it; this call did not publish the app`}. Nothing was '
  + `re-sent.\${_}\` : \`A stop${cite} came before the app's theme setting was written; nothing was written to it.\${_}\``;
const BPF_STOP = (cite) => `_ ? "it was NOT re-activated: the connection was stopped, so nothing more was sent${cite}" : "it was NOT `
  + 're-activated: it waited for the platform\'s concurrency lock, and no write of this operation proves the row is still its own, so a '
  + 're-activation could have enabled another writer\'s edit"';
// Per operation: the new core's messages, and the old core's with each citation as <cite> and the sha256 of its exact text.
const STOP_MESSAGES = {
  promotionCleanup: {
    new: ['_ ? "the journal stopped this attempt" : "a stop came before it"', '"a stop came before it"'],
    old: [
      ['_ ? "the journal stopped this attempt" : "a stop came before it (<cite>)"', '3e9a291ab38ddb249eed138824505931fc7b1689efb4f228bce014baec068f3d'],
      ['"a stop came before it (<cite>)"', '021a684725757c81010d7ee7675e6c1b113dabcc400ca755c6dd5959b59d576d'],
    ],
  },
  bpfRestoration: { new: [BPF_STOP('')], old: [[BPF_STOP(' (<cite>)'), 'f0116c8978ee184c7865039ca9b177a5d6d39cfdf2492e0d77a7cfd1f2f556ad']] },
  appTheme: { new: [THEME_STOP('')], old: [[THEME_STOP(' (<cite>)'), '4939773440c23527107902a213aad9ad1ecb19c9184e0a74d40536b116148bc5']] },
};

// The texts no run above reaches: the missing-timer diagnostic (a data repair's wait without a timer ends in the wait code, not this
// text) and the stop texts (the plugin hands the SDK no stop signal: engine/transport/sdk-host.js has none). Each side's core is read
// as it ships; the old one carried each old text and the new one each new text.
test('diagnostics: the timer and stop texts, each side\'s core holding its own wording and not the other\'s', { skip }, () => {
  const cores = { old: requireParentFiles().coreText, new: fs.readFileSync(CORE, 'utf8') };
  // The old timer text cited a numbered internal section after the host field; the new one is the same text without it.
  assert.match(cores.old, /give the connection binding a host with sleep \(host\.sleep, [a-z]+-[a-z]+ \d+\.\d+\)\./);
  assert.ok(!cores.old.includes('give the connection binding a host with sleep (host.sleep).'), 'the old timer text carried a citation');
  assert.ok(cores.new.includes('give the connection binding a host with sleep (host.sleep).'), 'new has the timer text');
  // Each operation's whole stop message, as each core builds it (see stopMessages): exactly these, in this order, on each side.
  const rendered = { old: stopMessages(cores.old).messages, new: stopMessages(cores.new).messages };
  for (const [operation, { old, new: now }] of Object.entries(STOP_MESSAGES)) {
    assert.deepEqual(rendered.new[operation], now, `new: ${operation}`);
    // The old texts are written here with the citation as <cite> (this repository names no such section); their exact bytes are
    // pinned by hash, so the placeholder admits only the citation the old core carried.
    assert.deepEqual(rendered.old[operation].map((m) => m.replace(INTERNAL_CITATIONS, '<cite>')), old.map(([text]) => text), `old: ${operation}`);
    assert.deepEqual(rendered.old[operation].map(sha256), old.map(([, digest]) => digest), `old, exact bytes: ${operation}`);
  }
  // No text of the new core cites an internal section; the old core's did.
  assert.ok((cores.old.match(INTERNAL_CITATIONS) || []).length > 0, 'old: cites internal sections');
  assert.deepEqual(cores.new.match(INTERNAL_CITATIONS), null, 'new: cites no internal section');
});

// The stop-message reader is checked by generated mutation of the shipped core: a marker written into each literal piece of each
// message must appear in what it reads, in place; a copy of a message elsewhere, or a message removed, changes what it reads.
test('diagnostics: the stop-message reader reads every literal piece of each message, and every occurrence', { skip }, () => {
  const core = fs.readFileSync(CORE, 'utf8');
  const { messages, pieces } = stopMessages(core);
  const marks = Object.entries(pieces).flatMap(([operation, at]) => at.map((offset) => [offset, operation])).sort((a, b) => b[0] - a[0]);
  assert.ok(marks.length >= 14, `pieces: ${marks.length}`);
  let marked = core;
  marks.forEach(([offset], k) => { marked = `${marked.slice(0, offset + 1)}#${k}#${marked.slice(offset + 1)}`; });
  const read = stopMessages(marked).messages;
  marks.forEach(([, operation], k) => {
    assert.equal(read[operation].join('\n').split(`#${k}#`).length, 2, `piece ${k} of ${operation} is read once`);
    assert.deepEqual(read[operation].map((m) => m.replace(/#\d+#/g, '')), messages[operation], `${operation}: only the marker changed`);
  });
  for (const [operation, anchor] of Object.entries(STOP_ANCHORS)) {
    const copied = stopMessages(`${core}\n;(() => ${JSON.stringify(anchor)})`).messages[operation];
    assert.equal(copied.length, messages[operation].length + 1, `${operation}: a copy is read`);
    const at = core.indexOf(anchor);
    const dropped = stopMessages(`${core.slice(0, at)}${anchor.toUpperCase()}${core.slice(at + anchor.length)}`).messages[operation];
    assert.notDeepEqual(dropped, messages[operation], `${operation}: a changed occurrence is seen`);
  }
});

// A prepared push whose local copy another writer changed before it was sent: the plugin's facade (each side's whole bundle behind
// engine/transport/sdk-facade.js, as the plugin's features call preparePush and pushPrepared - e.g.
// engine/features/views/ordinary-view-continuation.js sendKept) over one workspace, and a second SDK on the same workspace folder,
// as a second run on the same app would be. The thrown refusal is the same; the changed advice is the code's safe text, which is what
// the engine's failure projection shows (a run's answer through the pin each side shipped).
test('stale prepared push [plugin]: PUSH_PREPARATION_STALE on both, and the safe advice now covers edits during or after preparation', { skip }, async () => {
  const got = {};
  for (const side of P.SIDES) {
    const bundle = P.bundles()[side];
    const org = S.viewOrg({ answer: S.NO_CONTENT });
    const dir = makeTempDir('uptake-stale-');
    const httpClient = createAzHttpClient(H.ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
    const make = () => bundle.createMakerSdk({ workspaceStorage: bundle.node.createNodeWorkspaceStorage(dir), instanceUrl: H.ORIGIN, httpClient });
    const sdk = make();
    await sdk.initWorkspace();
    await S.editViews(sdk, [S.A]);
    const prep = await sdk.preparePush('view', S.A);
    await make().updateElement('view', S.A, '/name', 'Edited by another run');
    const { error } = await H.settled(sdk.pushPrepared(prep));
    const safe = bundle.core.toSafeError(error);
    got[side] = { code: error.code, message: error.message, patches: S.patchesOf(org, S.A), safe: { code: safe.code, message: safe.message } };
  }
  const thrown = { code: 'PUSH_PREPARATION_STALE', message: `The local view '${S.A}' or its version changed after this push was prepared; nothing was sent. Prepare it again.`, patches: 0 };
  assert.deepEqual(got.old, { ...thrown, safe: { code: 'PUSH_PREPARATION_STALE', message: 'The local artifact or its version changed after the push was prepared; prepare it again.' } });
  assert.deepEqual(got.new, {
    ...thrown,
    safe: { code: 'PUSH_PREPARATION_STALE', message: 'The local artifact or its version changed while the push was being prepared or after it was prepared; prepare it again.' },
  });
  // The engine shows the pinned safe text: the parent's pin had the old advice, this one the new.
  assert.equal(requireParentSafeCodes().PUSH_PREPARATION_STALE.message, got.old.safe.message);
  assert.equal(SAFE_CODES.PUSH_PREPARATION_STALE.message, got.new.safe.message);
});
