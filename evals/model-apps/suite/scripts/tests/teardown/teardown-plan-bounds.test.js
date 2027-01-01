'use strict'; // @test area=teardown layer=unit kind=behaviour
// The BOUNDS of the page-ownership evidence the registered app.teardown.plan reads through the Node host's read-only records port
// (scripts/host/node/records.js DEFAULT_LIMITS), each side of each: 256 page-ownership names in one listing, 4,096 entries enumerated
// in the workspace folder (unrelated names count), 32 MiB in one record, 64 MiB read by one listing — a hosted runtime's bounds
// (engine/contract/page-ownership-names.js RECORD_LIMITS), which these runs keep as they hand no limits of their own. At a bound the
// preview is the plan it was without the extra evidence; one past it is a FAILED preview — what pages the app made is then not known,
// so nothing is said to be removable. The older command line read past every one of these (it had no bound); the command line now
// hands far higher counts of its own (host/node-command-run.js LOCAL_RECORD_LIMITS), and past those is a declared pair of its
// (teardown-plan-command-pairs.test.js).
//
// One plan is recorded from the command line (helpers/teardown-plan-replay.js recordPlan, the oracle's `pages` case) and every
// variant is the same workspace grown at one bound, planned by the operation over the same ONE GLOBAL ORDER of requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { recordPlan, runPlanInNode } = require('../helpers/teardown-plan-replay.js');
const { hostAnswering } = require('../helpers/app-read-replay.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const pages = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');

const MiB = 1024 * 1024;
const LIST_MAX = 256;
const MAX_SCAN = 4096;
const MAX_RECORD = 32 * MiB;
const MAX_LIST = 64 * MiB;
const ORIGIN = 'https://contoso.crm.dynamics.com';
// One message per bound, so a failure says which bound it met (never "more than 256 names" for a folder or a byte bound), with the
// number in force (here a hosted runtime's: these runs hand no limits of their own) and one next step that removes nothing.
const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const OVERFLOW_MATCHES = exactly('The workspace folder has more than 256 names that look like page records; check that `--workspace` points to the workspace this app was built with.');
const OVERFLOW_SCANNED = exactly('The workspace folder has more than 4,096 files and folders to check; when the workspace is idle, move only files or folders you know are unrelated to the build workspace out of it.');
const OVERFLOW_BYTES = exactly('The page record files in the workspace folder together exceed 64 MiB; compare the largest ones with a backup of this workspace before changing any file.');

const ROOT = makeTempDir('teardown-plan-bounds-');
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));
let recorded = null;
let baseline = null;
let n = 0;

// The recorded workspace, copied to a fresh folder and grown by `grow(folder, receipts)`; then planned by the operation.
async function planGrown(grow) {
  if (!recorded) {
    recorded = await recordPlan('pages', { root: path.join(ROOT, 'recorded') });
    assert.ok(recorded.result && recorded.result.ok, 'the command line planned the case');
    baseline = (await runPlanInNode(hostAnswering(recorded.sent), recorded, { diagnostics: 'full' })).answer;
    assert.equal(baseline.ok && baseline.result.ok, true, JSON.stringify(baseline).slice(0, 400));
  }
  const workspace = path.join(ROOT, `case-${(n += 1)}`, '.maker-workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const receipts = fs.readdirSync(recorded.workspace);
  for (const name of receipts) fs.copyFileSync(path.join(recorded.workspace, name), path.join(workspace, name));
  grow(workspace, receipts);
  try {
    return (await runPlanInNode(hostAnswering(recorded.sent), { ...recorded, workspace }, { diagnostics: 'full' })).answer;
  } finally {
    fs.rmSync(path.dirname(workspace), { recursive: true, force: true });
  }
}
// Valid creation receipts of other apps, written by today's writer: page-ownership names this app's plan reads and sets aside.
function foreign(workspace, count, from = 1) {
  const names = [];
  for (let i = from; i < from + count; i += 1) {
    const id = `55555555-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
    const before = new Set(fs.readdirSync(workspace));
    pages.recordPageCreation(workspace, `other_app_${i}`, 'page', id, `Other ${i}`, ORIGIN);
    names.push(...fs.readdirSync(workspace).filter((name) => !before.has(name)));
  }
  return names;
}
// A valid record grown to `size` bytes with trailing whitespace, which JSON reads past on both sides.
function padTo(file, size) {
  const bytes = fs.readFileSync(file);
  assert.ok(size >= bytes.length, `${path.basename(file)} is ${bytes.length} bytes, over ${size}`);
  const fd = fs.openSync(file, 'r+');
  try { fs.ftruncateSync(fd, size); fs.writeSync(fd, Buffer.alloc(size - bytes.length, 0x20), 0, size - bytes.length, bytes.length); } finally { fs.closeSync(fd); }
}
const samePlan = (answer) => {
  assert.equal(answer.ok, true, JSON.stringify(answer.error || null));
  assert.deepEqual(answer.result, baseline.result);
};
const failedWith = (answer, why) => {
  assert.equal(answer.ok, true, JSON.stringify(answer.error || null));
  assert.equal(answer.result.ok, false);
  assert.equal(answer.result.dryRun, true);
  assert.ok(answer.result.errors.some((e) => why.test(e.message)), JSON.stringify(answer.result.errors));
};

test(`${LIST_MAX} page-ownership names are one listing; ${LIST_MAX + 1} fail the preview`, async () => {
  samePlan(await planGrown((ws, receipts) => foreign(ws, LIST_MAX - receipts.length)));
  failedWith(await planGrown((ws, receipts) => foreign(ws, LIST_MAX + 1 - receipts.length)), OVERFLOW_MATCHES);
});

test(`${MAX_SCAN} entries in the folder, unrelated names among them, are enumerated; ${MAX_SCAN + 1} fail the preview`, async () => {
  const unrelated = (ws, count) => { for (let i = 0; i < count; i += 1) fs.writeFileSync(path.join(ws, `notes-${i}.txt`), ''); };
  samePlan(await planGrown((ws, receipts) => { foreign(ws, 3); unrelated(ws, MAX_SCAN - receipts.length - 3); }));
  failedWith(await planGrown((ws, receipts) => { foreign(ws, 3); unrelated(ws, MAX_SCAN + 1 - receipts.length - 3); }), OVERFLOW_SCANNED);
});

test('a record of 32 MiB is read; one byte more fails the preview, naming the record', async () => {
  samePlan(await planGrown((ws, receipts) => padTo(path.join(ws, receipts[0]), MAX_RECORD)));
  const [name] = fs.readdirSync(recorded.workspace);
  failedWith(await planGrown((ws, receipts) => padTo(path.join(ws, receipts[0]), MAX_RECORD + 1)),
    exactly(`${name} is larger than the 32 MiB allowed for one page record; compare it with a backup of this workspace before changing it.`));
});

test('64 MiB read by one listing is a listing; one byte more fails the preview', async () => {
  // Three records: two foreign ones (the first padded to the record bound) and the app's own, padded to what makes the total exact.
  const grow = (extra) => (ws, receipts) => {
    const [a, b] = foreign(ws, 2);
    padTo(path.join(ws, a), MAX_RECORD);
    const rest = fs.statSync(path.join(ws, b)).size;
    padTo(path.join(ws, receipts[0]), MAX_LIST - MAX_RECORD - rest + extra);
  };
  samePlan(await planGrown(grow(0)));
  failedWith(await planGrown(grow(1)), OVERFLOW_BYTES);
});
