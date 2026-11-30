'use strict'; // @test area=teardown layer=recorded kind=transition
// OLD/NEW PAIRS for the teardown preview's strengthenings that were pinned on the new side only: the command line's dry run
// (teardown-model-app.js teardownModelApp, apply off — the old side) and the registered app.teardown.plan through dispatch over the
// Node host's read-only records port (the new side), run on the SAME folder with the SAME change made to it, each held to what it
// answers, literally:
//   - bytes that are not UTF-8 in a record: the command line decodes them as U+FFFD and plans with them; the operation refuses the record;
//   - the order the folder's entries are enumerated in: the command line's plan follows it, and lists the folder once per step; the
//     operation reads the records in name order, whatever the enumeration, in two listings (the receipts, then the pending creations);
//   - a record rewritten between its listing and its read: the command line plans with what it read last; the operation refuses the
//     records as not one observation;
//   - scratch: the command line makes a scratch folder on disk to plan in (its SDK workspace, written to); the operation makes nothing.
// Every case starts from the plan oracle's 'empty-workspace' case (helpers/teardown-plan-oracle.js): the kitchen-sink app built, its
// page there, and a workspace made here — the build's creation receipt and teardown receipts of two pages the environment does not hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { recordPlan, planBuilds, runPlanInNode } = require('./helpers/teardown-plan-replay.js');
const { hostAnswering } = require('./helpers/app-read-replay.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const writers = require('../lib/page-ownership-records.js');
const { ORG } = require('./helpers/teardown-plan-oracle.js');

// The cases plan over one build made for the file (helpers/teardown-plan-replay.js planBuilds): a dry run changes nothing there.
const BUILDS = planBuilds(makeTempDir('teardown-plan-pairs-builds-'));

const PAGES_STEP = 'generative pages proven for this app';
// The kitchen-sink app's page, as the oracle's seeded GUID stream makes it (scripts/tests/golden/teardown-plan-oracle/pages.json).
const PAGE = '00000000-0000-4000-8000-000000000b44';
const PAGE_NAME = 'Kitchen Page';
// Pages no environment holds, each named by a teardown receipt.
const GONE_A = '55555555-0000-4000-8000-000000000001';
const GONE_B = '55555555-0000-4000-8000-000000000002';

const pageLines = (plan) => plan.filter((label) => label.startsWith(PAGES_STEP));
const gone = (id, name) => `${PAGES_STEP}: ${id} "${name}" (not found — manifest name only)`;
const caseWorkspace = (root) => path.join(root, 'case', 'app', '.maker-workspace');
// Two names of one folder: as the test made it, or by its real path, which the command line lists and reads by (a hosted Windows
// runner's temporary folder is an 8.3 name, `C:\Users\RUNNER~1\…`; macOS's is under /var, a link to /private/var).
const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const same = (a, b) => {
  const [x, y] = [path.resolve(String(a)), path.resolve(String(b))];
  return x === y || (path.basename(x) === path.basename(y) && realOf(x) !== null && realOf(x) === realOf(y));
};

// The build's creation receipt, copied as the build wrote it, and a teardown receipt for each page in `teardown`.
function workspaceOf(teardown) {
  return (built, ws) => {
    fs.mkdirSync(ws, { recursive: true });
    for (const name of fs.readdirSync(built.workspace).filter((n) => /^page-ownership\.created\./.test(n))) {
      fs.copyFileSync(path.join(built.workspace, name), path.join(ws, name));
    }
    const [receipt] = fs.readdirSync(ws).map((n) => JSON.parse(fs.readFileSync(path.join(ws, n), 'utf8')));
    writers.recordPageTeardown(ws, receipt.appUniqueName, teardown.map(([id, name]) => ({ key: null, id, name })), ORG);
  };
}
// The teardown receipt's file that names `id`.
const receiptOf = (ws, id) => fs.readdirSync(ws).find((n) => n.startsWith('page-ownership.teardown.') && JSON.parse(fs.readFileSync(path.join(ws, n), 'utf8')).pageId === id);

// The command line's dry run over the case's workspace, with `mock` set on that workspace's path (the build never touches it) and
// removed when the dry run is done; `made(ws)` is told when the workspace is made.
async function oldSideMocked(t, teardown, mock, made = () => {}) {
  const root = makeTempDir('teardown-plan-pairs-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const restore = mock(caseWorkspace(root));
  try {
    const recorded = await recordPlan('empty-workspace', { builds: BUILDS, root, workspace: (built, ws) => { workspaceOf(teardown)(built, ws); made(ws); } });
    if (recorded.skipped) { t.skip(recorded.skipped); return null; }
    return recorded;
  } finally {
    restore();
  }
}
async function newSide(recorded, options = {}) {
  const answering = hostAnswering(recorded.sent);
  const { answer } = await runPlanInNode(answering, recorded, { diagnostics: 'full', ...options });
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  return { answer, sent: answering.sentCount() };
}
// The new side's failed preview: refused at the pages step, before any request.
function refused({ answer, sent }, message) {
  assert.equal(sent, 0, 'the preview stops at the pages step, before any request');
  assert.equal(answer.result.ok, false);
  assert.equal(answer.result.dryRun, true);
  assert.deepEqual(answer.result.errors, [{ step: PAGES_STEP, message }]);
}
const notReadable = (name, why = 'unsupported version or malformed contents/identity') => `${name} is not a readable page-ownership record (${why}) - inspect it; delete it only if no page it names still exists`;

test('a record whose bytes are not UTF-8: the command line plans with U+FFFD in their place; the operation refuses the record', async (t) => {
  const root = makeTempDir('teardown-plan-pairs-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let name = null;
  const recorded = await recordPlan('empty-workspace', {
    builds: BUILDS,
    root,
    workspace: (built, ws) => {
      workspaceOf([[GONE_A, 'Gone Page']])(built, ws);
      name = receiptOf(ws, GONE_A);
      const bytes = fs.readFileSync(path.join(ws, name));
      const at = bytes.indexOf('Gone Page');
      assert.ok(at > 0);
      // "Gone Page" with its space replaced by 0xFF, a byte no UTF-8 text holds: the file name is unchanged (a teardown receipt's name is
      // not part of its identity), so only the decoding can tell.
      bytes[at + 4] = 0xff;
      fs.writeFileSync(path.join(ws, name), bytes);
    },
  });
  if (recorded.skipped) { t.skip(recorded.skipped); return; }
  // Old: decoded, planned, and the page named with the replacement character.
  assert.equal(recorded.result.ok, true, JSON.stringify(recorded.result.errors));
  assert.deepEqual(pageLines(recorded.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`, gone(GONE_A, 'Gone\uFFFDPage')]);
  // New: the record is refused, saying it is not UTF-8 text (apart from a record whose contents are not a record's).
  refused(await newSide(recorded), notReadable(name, 'not valid UTF-8 text'));
});

// The folder's entries enumerated in name order and in its reverse, on each side. The command line lists with readdirSync and plans in
// the order it answers; the Node adapter enumerates with opendirSync, and both it and the operation sort by name.
test('the order the folder is enumerated in: the command line\'s plan follows it; the operation\'s does not', async (t) => {
  const teardown = [[GONE_A, 'Gone A'], [GONE_B, 'Gone B']];
  const orders = { forward: (names) => [...names].sort(), reverse: (names) => [...names].sort().reverse() };
  const old = {};
  for (const [order, arrange] of Object.entries(orders)) {
    let listings = 0;
    const recorded = await oldSideMocked(t, teardown, (ws) => {
      const real = fs.readdirSync;
      const spy = t.mock.method(fs, 'readdirSync', function listing(target, ...rest) {
        const names = real.call(this, target, ...rest);
        if (!same(target, ws)) return names;
        listings += 1;
        return arrange(names);
      });
      return () => spy.mock.restore();
    });
    if (!recorded) return;
    old[order] = { recorded, listings };
  }
  // Old: the receipts' order is the enumeration's, so the two plans differ; the folder is listed once per step that reads it.
  const forwardNames = pageLines(old.forward.recorded.result.plan);
  const reverseNames = pageLines(old.reverse.recorded.result.plan);
  const nameOrder = [receiptOf(old.forward.recorded.workspace, GONE_A), receiptOf(old.forward.recorded.workspace, GONE_B)].sort();
  const goneInNameOrder = nameOrder.map((n) => (n === receiptOf(old.forward.recorded.workspace, GONE_A) ? gone(GONE_A, 'Gone A') : gone(GONE_B, 'Gone B')));
  assert.deepEqual(forwardNames, [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`, ...goneInNameOrder]);
  assert.deepEqual(reverseNames, [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`, ...[...goneInNameOrder].reverse()]);
  assert.equal(old.forward.listings, old.reverse.listings);
  assert.ok(old.forward.listings > 2, `the command line lists the folder once per step that reads it (${old.forward.listings})`);

  // New: the same folder, enumerated forward and in reverse — the same plan both times, the records in name order, in two listings.
  for (const order of Object.keys(orders)) {
    const recorded = old.forward.recorded;
    const real = fs.opendirSync;
    let enumerations = 0;
    let listings = 0;
    const spy = t.mock.method(fs, 'opendirSync', function opening(target, ...rest) {
      const dir = real.call(this, target, ...rest);
      if (!same(target, recorded.workspace) || order === 'forward') return dir;
      enumerations += 1;
      const entries = [];
      for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) entries.push(entry);
      dir.closeSync();
      entries.reverse();
      return { readSync: () => entries.shift() || null, closeSync: () => {} };
    });
    try {
      const ran = await newSide(recorded, { records: (port) => Object.freeze({ ...port, list: (prefix) => { listings += 1; return port.list(prefix); } }) });
      assert.equal(ran.answer.result.ok, true);
      assert.deepEqual(pageLines(ran.answer.result.plan), forwardNames, order);
      assert.equal(listings, 2, 'the receipts, then the pending creations');
      if (order === 'reverse') assert.ok(enumerations >= 2, 'the reversed enumeration was the one read');
    } finally {
      spy.mock.restore();
    }
  }
});

// A teardown receipt rewritten (another name, the same identity, so the same file name) after the folder is listed and before the
// record is read.
test('a record rewritten between its listing and its read: the command line plans with what it read; the operation refuses', async (t) => {
  const teardown = [[GONE_A, 'Gone A']];
  const realRead = fs.readFileSync;
  const realList = fs.readdirSync;
  const rewrite = (file) => fs.writeFileSync(file, realRead(file, 'utf8').replace('"Gone A"', '"Gone Z"'));
  let rewrites = 0;
  let target = null;
  const recorded = await oldSideMocked(t, teardown, (ws) => {
    let listed = false;
    const lists = t.mock.method(fs, 'readdirSync', function listing(dir, ...rest) {
      if (target && same(dir, ws)) listed = true;
      return realList.call(this, dir, ...rest);
    });
    const reads = t.mock.method(fs, 'readFileSync', function reading(file, ...rest) {
      if (listed && !rewrites && typeof file === 'string' && same(path.dirname(file), ws) && path.basename(file) === target) {
        rewrites += 1;
        rewrite(file);
      }
      return realRead.call(this, file, ...rest);
    });
    return () => { reads.mock.restore(); lists.mock.restore(); };
  }, (ws) => { target = receiptOf(ws, GONE_A); });
  if (!recorded) return;
  // Old: the plan names the page as the rewrite left it.
  assert.equal(rewrites, 1);
  assert.equal(recorded.result.ok, true, JSON.stringify(recorded.result.errors));
  assert.deepEqual(pageLines(recorded.result.plan), [`${PAGES_STEP}: ${PAGE} "${PAGE_NAME}" (would delete)`, gone(GONE_A, 'Gone Z')]);

  // New: on the folder as it was listed (the rewrite undone), rewritten between the operation's listing and its read of the record.
  const file = path.join(recorded.workspace, receiptOf(recorded.workspace, GONE_A));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Gone Z"', '"Gone A"'));
  const name = path.basename(file);
  let raced = 0;
  const ran = await newSide(recorded, {
    records: (port) => Object.freeze({ ...port, read: (n) => { if (n === name && !raced) { raced += 1; rewrite(file); } return port.read(n); } }),
  });
  assert.equal(raced, 1);
  refused(ran, `${name} changed while it was read, so the page-ownership records are not one observation - re-run the teardown`);
});

// What each side makes on disk while it plans: the folders it makes, and the files it writes, renames or removes — through the sync
// API, the promise API, and a file opened for writing.
test('scratch: the command line\'s dry run makes and writes a folder on disk; the operation makes nothing on disk', async (t) => {
  const SYNC = ['mkdtempSync', 'mkdirSync', 'writeFileSync', 'appendFileSync', 'copyFileSync', 'renameSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'openSync'];
  const PROMISED = ['mkdtemp', 'mkdir', 'writeFile', 'appendFile', 'copyFile', 'rename', 'rm', 'rmdir', 'unlink', 'open'];
  // A file opened only to read is no effect: `open`'s flags default to 'r'.
  const reading = (method, args) => /^open/.test(method) && (args[1] === undefined || args[1] === 'r' || args[1] === fs.constants.O_RDONLY);
  const watch = (calls, armed) => [...SYNC.map((m) => [fs, m]), ...PROMISED.map((m) => [fs.promises, m])].map(([owner, method]) => {
    const real = owner[method];
    return t.mock.method(owner, method, function mutating(...args) {
      const made = real.apply(this, args);
      if (armed() && !reading(method, args)) {
        if (method === 'mkdtempSync') calls.push([method, made]);
        else if (method === 'mkdtemp') made.then((dir) => calls.push([method, dir]), () => {});
        else calls.push([method, String(args[0])]);
      }
      return made;
    });
  });
  const oldCalls = [];
  let planning = false;
  const root = makeTempDir('teardown-plan-pairs-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Armed for the dry run only: the build and the case's workspace are made before it (recordPlan's `workspace`, which arms it last).
  const spies = watch(oldCalls, () => planning);
  let recorded;
  try {
    recorded = await recordPlan('empty-workspace', { builds: BUILDS, root, workspace: (built, ws) => { workspaceOf([[GONE_A, 'Gone A']])(built, ws); planning = true; } });
  } finally {
    planning = false;
    for (const spy of spies) spy.mock.restore();
  }
  if (recorded.skipped) { t.skip(recorded.skipped); return; }
  assert.equal(recorded.result.ok, true);
  // Old: one scratch folder on disk — the SDK workspace the command line makes before it plans (teardown-model-app.js main, a
  // makeTempWorkspace('teardown-') that the harness stands in for, lifecycle-harness.js teardown) — its folders made and its manifest
  // written there, and nothing anywhere else. Its removal is the command line's at the end of its process, which this in-process run
  // does not reach: the plan oracle proves it on the whole command line (teardown-plan-oracle.test.js, scratch written and removed).
  const scratch = oldCalls.filter(([method]) => /^mkdtemp/.test(method)).map(([, dir]) => path.resolve(dir));
  assert.equal(scratch.length, 1, JSON.stringify(oldCalls));
  const [dir] = scratch;
  assert.match(path.basename(dir), /^teardown-/);
  const inScratch = (target) => path.resolve(target) === dir || path.resolve(target).startsWith(`${dir}${path.sep}`);
  assert.deepEqual(oldCalls.filter(([, target]) => !inScratch(target)), [], 'nothing outside the scratch folder');
  assert.ok(oldCalls.some(([method]) => /^writeFile/.test(method)), 'written into');
  assert.ok(oldCalls.filter(([method]) => /^mkdir/.test(method)).length > 1, 'its folders made');

  // New: nothing made, written, renamed or removed, anywhere.
  const newCalls = [];
  let running = true;
  const newSpies = watch(newCalls, () => running);
  try {
    const ran = await newSide(recorded);
    assert.equal(ran.answer.result.ok, true);
    assert.deepEqual(ran.answer.result.plan, recorded.result.plan);
  } finally {
    running = false;
    for (const spy of newSpies) spy.mock.restore();
  }
  assert.deepEqual(newCalls, []);
});
