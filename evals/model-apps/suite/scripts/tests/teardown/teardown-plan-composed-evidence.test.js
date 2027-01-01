'use strict'; // @test area=teardown layer=unit kind=behaviour
// The page-ownership evidence the registered app.teardown.plan COMPOSES, through dispatch (`createEngine(...).run`) over the Node
// host's read-only records port (scripts/host/node/records-reader.js) on a real folder.
//
// The preview reads the folder TWICE: one scan for the receipts (created, teardown), then one for the pending creations
// (engine/features/pages/ownership-records.js). Each scan is one observation; the two are not one, so what a writer does between them
// is composed — the receipts as the first scan saw them, the pending creations as the second did. Each case writes its records with
// the command line's own writers (scripts/host/page-ownership-records.js), changes the folder between the two scans, and is held to:
//   - the command line's dry run over a folder that holds exactly that composition (the receipts of the first state, the pending
//     creations of the second), the operation's requests in its global order (app-read-replay.js hostAnswering); and
//   - the page step's lines written out here, independently of either implementation: which pages, in which order, kept or deleted.
// Then what a scan refuses whatever was composed: a listing that does not hold still across its enumerations, a folder that is replaced
// between the scans, a receipt with a second link, and a folder entry named like a receipt that is not a file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ORG, CASES } = require('../helpers/teardown-plan-oracle.js');
const { isPreflightRead } = require('../helpers/known-lookups.js');
const { recordPlan, planBuilds, runPlanInNode } = require('../helpers/teardown-plan-replay.js');
const { hostAnswering } = require('../helpers/app-read-replay.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { cliEmit } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const writers = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const engineRecords = require('../../../../../../plugins/model-apps/engine/features/pages/ownership-records.js');
const { createNodeRecordReader } = require('../../../../../../plugins/model-apps/scripts/host/node/records-reader.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');

const PAGES_STEP = 'generative pages proven for this app';
// The kitchen-sink app's page, as the oracle's seeded GUID stream makes it (scripts/tests/golden/teardown-plan-oracle/pages.json).
// The kitchen page's id in the seeded GUID stream (helpers/download-oracle.js): b41 since the SDK derives a new dashboard tile's cell and
// control ids instead of minting them, three fewer GUIDs before it.
const PAGE = '00000000-0000-4000-8000-000000000b41';
const PAGE_NAME = 'Kitchen Page';
// Pages no environment holds: one a teardown receipt names, one a pending creation names.
const GONE = '55555555-0000-4000-8000-000000000001';
const PENDING = '33333333-0000-4000-8000-000000000001';
const SOURCE_SHA = 'a'.repeat(64);
// The cases plan over builds made once for the file (helpers/teardown-plan-replay.js planBuilds): a dry run changes nothing there.
const BUILDS = planBuilds(makeTempDir('teardown-plan-composed-builds-'));
// The empty-workspace case's environment, and a saved row for the pending creation's page: one function, so its build is shared too.
const WITH_PENDING_ROW = (org) => { CASES['empty-workspace'].environment(org); org.pageServer.seedProject(PENDING, 'Pending Page'); };

function render(lines) {
  const out = [];
  const emit = cliEmit((line) => out.push(line), { apply: false });
  for (const line of lines) emit({ ...line, status: 'plan' });
  return out;
}
const planLines = (log) => log.filter((line) => /^\n▶ |^ {2}\[\d+\/\d+\] ▢ /.test(line));
const withoutLines = ({ lines, ...rest }) => rest;
const pageLines = (plan) => plan.filter((label) => label.startsWith(PAGES_STEP));
const clear = (ws) => { for (const name of fs.readdirSync(ws)) fs.rmSync(path.join(ws, name), { recursive: true, force: true }); };

// The build's creation receipt: the app, the page's key and its name, which every record of a case is written for.
function builtReceipt(built) {
  const [name] = fs.readdirSync(built.workspace).filter((n) => /^page-ownership\.created\./.test(n));
  const r = JSON.parse(fs.readFileSync(path.join(built.workspace, name), 'utf8'));
  assert.equal(r.pageId, PAGE);
  assert.equal(r.name, PAGE_NAME);
  return r;
}
// A folder's records, written by the command line's writers: `created`, `teardown` and `pending` are lists of { id, name } (a
// teardown receipt has no key, as an earlier teardown writes it).
function write(ws, r, { created = [], teardown = [], pending = [] }) {
  fs.mkdirSync(ws, { recursive: true });
  for (const p of created) writers.recordPageCreation(ws, r.appUniqueName, r.key, p.id, p.name, ORG);
  if (teardown.length) writers.recordPageTeardown(ws, r.appUniqueName, teardown.map((p) => ({ key: null, id: p.id, name: p.name })), ORG);
  for (const p of pending) writers.recordPagePending(ws, r.appUniqueName, r.key, p.id, p.name, ORG, SOURCE_SHA);
}

// The case: the command line's dry run over the COMPOSITION (`before`'s receipts, `after`'s pending creations), then the operation over
// a folder holding `before` that becomes `after` between its two scans. Answers both, and how many scans the operation made.
// `environment(org)`, when given, is the built environment's change in place of the case's own (WITH_PENDING_ROW).
async function composed(t, { before, after, environment = null }) {
  const root = makeTempDir('teardown-plan-composed-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let receipt = null;
  const recorded = await recordPlan('empty-workspace', {
    root,
    builds: BUILDS,
    ...(environment ? { environment } : {}),
    workspace: (built, ws) => {
      receipt = builtReceipt(built);
      write(ws, receipt, { created: before.created, teardown: before.teardown, pending: after.pending });
    },
  });
  clear(recorded.workspace);
  write(recorded.workspace, receipt, before);
  let scans = 0;
  const records = (port) => Object.freeze({
    ...port,
    list: (prefix) => {
      scans += 1;
      if (scans === 2) { clear(recorded.workspace); write(recorded.workspace, receipt, after); }
      return port.list(prefix);
    },
  });
  const answering = hostAnswering(recorded.sent);
  const { answer } = await runPlanInNode(answering, recorded, { diagnostics: 'full', records });
  return { recorded, answering, answer, scans };
}

function sameAsCommandLine({ recorded, answering, answer, scans }) {
  assert.equal(scans, 2, 'one scan for the receipts, one for the pending creations');
  assert.deepEqual(answering.offOrder, [], 'every request is the command line\'s, in its order');
  assert.equal(answering.sentCount(), recorded.sent.length);
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(withoutLines(answer.result), recorded.result);
  assert.deepEqual(render(answer.result.lines), planLines(recorded.log));
}

test('a receipt retired after the receipts were scanned still proves its page: the first scan is the receipts\' observation', async (t) => {
  const ran = await composed(t, { before: { created: [{ id: PAGE, name: PAGE_NAME }] }, after: {} });
  sameAsCommandLine(ran);
  assert.deepEqual(pageLines(ran.answer.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
});

test('a pending creation added after the receipts were scanned is read by the second scan and proves the page it names', async (t) => {
  const ran = await composed(t, { before: {}, after: { pending: [{ id: PAGE, name: PAGE_NAME }] } });
  sameAsCommandLine(ran);
  assert.deepEqual(pageLines(ran.answer.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`]);
});

test('a receipt added after the receipts were scanned proves nothing in this preview: the second scan reads pending creations only', async (t) => {
  const ran = await composed(t, { before: {}, after: { created: [{ id: PAGE, name: PAGE_NAME }] } });
  sameAsCommandLine(ran);
  assert.deepEqual(pageLines(ran.answer.result.plan), [PAGES_STEP]);
});

test('a pending creation replaced between the scans by one that sent another name keeps the page, with the name it sent', async (t) => {
  const ran = await composed(t, { before: { pending: [{ id: PAGE, name: PAGE_NAME }] }, after: { pending: [{ id: PAGE, name: 'Renamed Page' }] } });
  sameAsCommandLine(ran);
  assert.deepEqual(pageLines(ran.answer.result.plan), [
    `${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (kept — a create this app started under this id was never acknowledged, but the page is named "${PAGE_NAME}", not what that create sent ("Renamed Page") — it is not proven to be the page that create was sending; inspect this id and remove it manually only if it is yours)`,
  ]);
});

// Order: the pages that exist, in the order they were looked up — every receipt's (created, then teardown), then each pending creation
// no receipt names — then the ones only a receipt names and the environment does not hold. The pending creation's page has a saved row
// (a create that landed and was never published), named as the create sent it, so it is looked up last and planned after the
// receipt's page. The saved layer is asked for the ids in that order, in one request.
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const savedLookups = (sent) => sent.filter((x) => /\/uxagentprojects\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(x.url))
  .map((x) => decodeURIComponent(x.url.split('?')[1] || '').match(GUID).map((id) => id.toLowerCase()));
test('the whole folder replaced between the scans: the receipts of the first, the pending creations of the second, in the preview\'s order', async (t) => {
  const ran = await composed(t, {
    before: { created: [{ id: PAGE, name: PAGE_NAME }], teardown: [{ id: GONE, name: 'Gone Page' }], pending: [{ id: PAGE, name: 'Never Read' }] },
    after: { created: [{ id: GONE, name: 'Gone Page' }], pending: [{ id: PENDING, name: 'Pending Page' }] },
    environment: WITH_PENDING_ROW,
  });
  sameAsCommandLine(ran);
  assert.deepEqual(pageLines(ran.answer.result.plan), [
    `${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`,
    `${PAGES_STEP}: ${PENDING} "Pending Page" (would delete)`,
    `${PAGES_STEP}: ${GONE} "Gone Page" (not found — manifest name only)`,
  ]);
  assert.deepEqual(savedLookups(ran.recorded.sent), [[PAGE, GONE, PENDING]], 'one saved-layer lookup: the receipts\' ids, then the pending creation\'s');
});

// What a scan REFUSES, whatever the other scan saw: the preview fails at the pages step and sends nothing.
async function refusedPlan(t, { workspace, records, mock }) {
  const root = makeTempDir('teardown-plan-composed-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let receipt = null;
  const recorded = await recordPlan('empty-workspace', {
    root,
    builds: BUILDS,
    workspace: (built, ws) => { receipt = builtReceipt(built); write(ws, receipt, { created: [{ id: PAGE, name: PAGE_NAME }] }); if (workspace) workspace(ws); },
  });
  if (recorded.skipped) return { skipped: recorded.skipped };
  if (mock) mock(recorded.workspace);
  const answering = hostAnswering(recorded.sent);
  const { answer } = await runPlanInNode(answering, recorded, { diagnostics: 'full', ...(records ? { records: records(recorded.workspace) } : {}) });
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answering.sentCount() - recorded.sent.filter((s) => isPreflightRead(s.url)).length, 0, 'the preview stops at the pages step, with only the preflight read');
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(answer.result.ok, false);
  assert.equal(answer.result.dryRun, true);
  assert.deepEqual(answer.result.errors.map((e) => e.step), [PAGES_STEP]);
  const at = answer.result.plan.findIndex((label) => label.startsWith(PAGES_STEP));
  assert.equal(answer.result.plan[at], `${PAGES_STEP} (page discovery failed: ${answer.result.errors[0].message})`);
  return { recorded, answer };
}

// The second scan's listing never holds still: every enumeration of the folder moves the receipt's modification time, so the witness
// taken after the first enumeration never matches the one after the second (scripts/host/node/records.js list: three tries, then
// 'unsafe'). The first scan read the receipt cleanly, and the preview still fails: no later scan turns an unstable one into "none".
test('a listing whose entries change between its enumerations in the second scan fails the preview, though the first scan was clean', async (t) => {
  let scans = 0;
  let touched = 0;
  const real = fs.opendirSync;
  const ran = await refusedPlan(t, {
    records: () => (port) => Object.freeze({ ...port, list: (prefix) => { scans += 1; return port.list(prefix); } }),
    mock: (ws) => {
      t.mock.method(fs, 'opendirSync', function opening(target, ...rest) {
        if (scans === 2 && path.resolve(String(target)) === path.resolve(ws)) {
          const [name] = fs.readdirSync(ws).filter((n) => /^page-ownership\.created\./.test(n));
          touched += 1;
          fs.utimesSync(path.join(ws, name), new Date(Date.UTC(2020, 0, 1, 0, 0, touched)), new Date(Date.UTC(2020, 0, 1, 0, 0, touched)));
        }
        return real.call(this, target, ...rest);
      });
    },
  });
  assert.equal(scans, 2);
  assert.equal(touched, 6, 'three tries, each two enumerations');
  assert.deepEqual(ran.answer.result.errors, [{ step: PAGES_STEP, message: 'the page-ownership records could not be listed (not a plain file)' }]);
});

// The workspace folder renamed away between the scans and another made in its place holding the same records: the port is anchored
// to the folder it first read (its device and inode), so the second scan is refused rather than read from the new folder.
test('a workspace folder replaced between the scans, even by one holding the same records, fails the preview', async (t) => {
  let scans = 0;
  const ran = await refusedPlan(t, {
    records: (ws) => (port) => Object.freeze({
      ...port,
      list: (prefix) => {
        scans += 1;
        if (scans === 2) {
          fs.renameSync(ws, `${ws}-moved`);
          fs.mkdirSync(ws);
          for (const name of fs.readdirSync(`${ws}-moved`)) fs.copyFileSync(path.join(`${ws}-moved`, name), path.join(ws, name));
        }
        return port.list(prefix);
      },
    }),
  });
  assert.equal(scans, 2);
  assert.deepEqual(ran.answer.result.errors, [{ step: PAGES_STEP, message: 'records: the workspace folder was replaced or moved' }]);
});

// A receipt with a second link (another name that can change its bytes), and a folder named like a receipt: neither is a record, and
// both sides fail — the command line naming the path, the operation the record's name (the approved record-name difference).
for (const [label, plant] of [
  ['a receipt with a second link', (ws) => {
    const [name] = fs.readdirSync(ws).filter((n) => /^page-ownership\.created\./.test(n));
    fs.linkSync(path.join(ws, name), path.join(ws, 'notes.json'));
    return name;
  }],
  ['a folder named like a receipt', (ws) => {
    const name = `page-ownership.created.${'e'.repeat(64)}.json`;
    fs.mkdirSync(path.join(ws, name));
    return name;
  }],
]) {
  test(`${label} is no record: both sides fail the preview, each naming it`, async (t) => {
    let planted = null;
    const ran = await refusedPlan(t, { workspace: (ws) => { planted = plant(ws); } });
    if (ran.skipped) { t.skip(ran.skipped); return; }
    const { recorded, answer } = ran;
    assert.equal(recorded.result.ok, false);
    assert.equal(recorded.result.errors.length, 1);
    assert.ok(recorded.result.errors[0].message.startsWith(`${path.join(recorded.workspace, planted)} is not a readable page-ownership record (not a plain file)`), recorded.result.errors[0].message);
    assert.deepEqual(answer.result.errors, [{ step: PAGES_STEP, message: `${planted} is not a readable page-ownership record (not a plain file) - inspect it; delete it only if no page it names still exists` }]);
  });
}

// The writers' mixed records: every kind, two apps, two environments and two pending creations under one id. Only this app's in this
// environment count; the pending creation names a page no environment holds.
function writeMixed(ws, app, key) {
  const other = 'https://fabrikam.crm.dynamics.com';
  writers.recordPageCreation(ws, app, key, PAGE, PAGE_NAME, ORG);
  writers.recordPageCreation(ws, app, key, GONE, 'Elsewhere', other);
  writers.recordPageCreation(ws, 'fabrikam_app', key, GONE, 'Other App', ORG);
  writers.recordPageTeardown(ws, app, [{ key: null, id: GONE, name: 'Gone Page' }], ORG);
  writers.recordPagePending(ws, app, 'details', PENDING, 'First Name', ORG, SOURCE_SHA);
  writers.recordPagePending(ws, app, 'details', PENDING, 'Second Name', ORG, 'b'.repeat(64));
}

test('records the command line writes are read back alike by the command line and through the records port', async (t) => {
  const ws = path.join(makeTempDir('teardown-plan-composed-'), 'ws');
  t.after(() => fs.rmSync(path.dirname(ws), { recursive: true, force: true }));
  writeMixed(ws, 'contoso_app', 'overview');
  const { port } = createNodeRecordReader({ root: ws, clock: createNodeClock() });
  const binding = { origin: ORG, appUniqueName: 'contoso_app' };
  const owned = await engineRecords.readPageOwnership(port, binding);
  assert.deepEqual(owned, writers.readPageOwnership(ws, 'contoso_app', ORG));
  assert.deepEqual(owned.created.map((r) => [r.pageId, r.name]), [[PAGE, PAGE_NAME]]);
  assert.deepEqual(owned.teardown.map((r) => [r.pageId, r.key, r.name]), [[GONE, null, 'Gone Page']]);
  const pending = await engineRecords.readPendingCreations(port, binding);
  assert.deepEqual([...pending], [...writers.readPendingCreations(ws, 'contoso_app', ORG)]);
  assert.deepEqual([...pending], [['details', [{ pageId: PENDING, sent: [{ name: 'First Name', sourceSha256: SOURCE_SHA }, { name: 'Second Name', sourceSha256: 'b'.repeat(64) }] }]]]);
});

// The same mixed records, written for the built app, planned by the command line and by the registered operation (both scans of one
// still folder): the same requests in order, the same result and lines. Only this app's receipts in this environment are candidates;
// the pending creation's page is looked up after them and, not held, is not reported (its request may still land).
test('the mixed records the command line writes are planned alike by the command line and the registered operation', async (t) => {
  const root = makeTempDir('teardown-plan-composed-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const recorded = await recordPlan('empty-workspace', {
    root,
    builds: BUILDS,
    workspace: (built, ws) => { const r = builtReceipt(built); fs.mkdirSync(ws, { recursive: true }); writeMixed(ws, r.appUniqueName, r.key); },
  });
  let scans = 0;
  const records = (port) => Object.freeze({ ...port, list: (prefix) => { scans += 1; return port.list(prefix); } });
  const answering = hostAnswering(recorded.sent);
  const { answer } = await runPlanInNode(answering, recorded, { diagnostics: 'full', records });
  sameAsCommandLine({ recorded, answering, answer, scans });
  assert.deepEqual(pageLines(answer.result.plan), [
    `${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`,
    `${PAGES_STEP}: ${GONE} "Gone Page" (not found — manifest name only)`,
  ]);
  assert.deepEqual(savedLookups(recorded.sent), [[PAGE, GONE, PENDING]]);
});