'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Memory: settling a stopped data fix from its batch journal (engine/data/fix-batch-settle.js reconcileSend) holds one approved plan, a
// block of rows at a time and a few dozen bytes a plan row of its own (a row's state, where its outcome is, and - when a result written
// before the stop is checked - its digest): never every batch the journal holds, never a result's whole text. A plan can name 50,000
// rows, and a stop can come after any of them, so this is checked over the REAL CLI (scripts/data-fix.js resume, its real SDK, the fake of
// helpers/data-fix-org.js) on the four ways a stopped send is settled:
//   construct          the apply finished, its result and its entry were lost: the result is built from the journal;
//   construct-unknown  the same, and the last batch's outcome was lost too: its rows are unknown in the built result;
//   consume            the result was written whole and its entry lost: the result is checked against the journal and taken;
//   consume-unknown    the same, for a run a 502 stopped: the result names that batch's rows unknown and the rest not attempted.
//
// The check that always runs measures the settling's OWN memory (helpers/data-fix-settle-heap-preload.js: the live heap and the memory
// outside it, Buffers and typed arrays included, at every read and write inside reconcileSend: the largest reading less the smallest) at
// SMALL and LARGE rows, and the slope between them must stay within AUX_BYTES_PER_ROW - a settling that keeps each batch it reads, or that
// builds the whole result as one string, grows by hundreds of bytes a row. Each run's result is checked too: a built result is the SDK's
// own but for what the journal cannot know, a taken one is left byte for byte.
//
// The full check (MODEL_APPS_DATA_FIX_MEMORY_FULL=1, minutes) runs each way three times over FULL_ROWS rows under the heap an apply of as
// many rows needs before the batch journal existed, and each must give exactly what it gives under Node's own limit.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { childConfigDir } = require('../helpers/temp-dirs.js');
const { removeTreeSync } = require('../helpers/remove-tree.js');
const { createDataFixOrg, ORIGIN } = require('../helpers/data-fix-org.js');

const ENTRY = path.join(path.resolve(PLUGIN_ROOT), 'scripts', 'data-fix.js');
const ORG_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-org-preload.js');
const HEAP_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-settle-heap-preload.js');
const SMALL = 5000;
const LARGE = 50000;
// The budget for what a settling holds of its own a plan row (a state byte, a line number, a slot, a 32-byte digest: 39 today).
const AUX_BYTES_PER_ROW = 48;
const FULL = process.env.MODEL_APPS_DATA_FIX_MEMORY_FULL === '1';
const FULL_ROWS = 50000;
// The smallest heap, on 2 MB rungs, at which an apply of FULL_ROWS rows by the build before the batch journal finishes three times in
// three (Node 26, Windows): the settling must need no more than the apply it settles.
const BASE_APPLY_MB = 78;
const BAD_GATEWAY = { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-fix-settle-memory-'));
after(() => removeTreeSync(root));

let runs = 0;
function freshRun(from) {
  const dir = path.join(root, `run-${(runs += 1)}`);
  if (from) fs.cpSync(from, dir, { recursive: true });
  else fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  return dir;
}

// One CLI process over the fake environment in `dir`: under `limitMb` (0: Node's own), its settling measured when `measure` is set.
function child(dir, args, { limitMb = 0, measure = false, ownership = false } = {}) {
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const heapFile = path.join(dir, 'heap.json');
  // v8.queryObjects (the ownership count) warns that it is experimental, on stderr: the warning is not the build's.
  const node = [...(limitMb ? [`--max-old-space-size=${limitMb}`] : []), ...(measure ? ['--expose-gc', ...(ownership ? ['--no-warnings'] : []), '--require', HEAP_PRELOAD] : [])];
  const proc = spawn(process.execPath, [...node, '--require', ORG_PRELOAD, ENTRY, ...args], {
    cwd: dir,
    env: { ...process.env, FAKE_DATA_FIX_ORG: path.join(dir, 'org.json'), DATA_FIX_HEAP_OUT: heapFile, DATA_FIX_OWNERSHIP: ownership ? '1' : '0', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir(), TMP: tmp, TEMP: tmp, TMPDIR: tmp },
  });
  const out = [];
  const err = [];
  proc.stdout.on('data', (c) => out.push(c));
  proc.stderr.on('data', (c) => err.push(c));
  return new Promise((resolve) => proc.on('close', (status) => {
    const text = Buffer.concat(out).toString('utf8');
    resolve({ status, text, err: Buffer.concat(err).toString('utf8').slice(-600), heap: measure && status !== null && fs.existsSync(heapFile) ? JSON.parse(fs.readFileSync(heapFile, 'utf8')) : null });
  }));
}

const verb = (name, approved) => [name, '--env', ORIGIN, '--app-dir', 'app', '--plan-id', approved.planId, '--approve', approved.approve];
const folderOf = (dir, approved) => path.join(dir, 'app', '.data-fix', approved.planId);
const LOG = 'batches-001-apply.jsonl';
const readLog = (folder) => fs.readFileSync(path.join(folder, LOG), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// A planned app folder over `rows` rows, and an apply of it run to the end (`answers`: how each `$batch` is answered, as
// helpers/data-fix-org-preload.js reads them; `batchSize`: the rows a batch, else the SDK's own). Answers the folder, the approval, and the SDK's own result.
async function appliedApp(rows, answers, batchSize) {
  const dir = freshRun();
  const org = createDataFixOrg({ rows });
  fs.writeFileSync(path.join(dir, 'org.json'), JSON.stringify(org.snapshot()));
  const plan = await child(dir, ['plan', '--env', ORIGIN, '--app-dir', 'app', '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', String(rows)]);
  assert.equal(plan.status, 0, plan.err);
  const planned = JSON.parse(plan.text);
  const approved = { planId: planned.planId, approve: planned.planDigest };
  if (answers) fs.writeFileSync(path.join(dir, 'org.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'org.json'), 'utf8')), batchAnswers: answers }));
  await child(dir, [...verb('apply', approved), ...(batchSize ? ['--batch-size', String(batchSize)] : [])]);
  const folder = folderOf(dir, approved);
  return { dir, approved, sdkResult: fs.readFileSync(path.join(folder, 'result-002-apply.json'), 'utf8') };
}

// The four ways, each from an applied folder: what is removed (the stop), and what the settled result must then be.
const WAYS = {
  construct: { stop: (folder) => fs.rmSync(path.join(folder, 'result-002-apply.json')) },
  'construct-unknown': {
    stop: (folder) => {
      fs.rmSync(path.join(folder, 'result-002-apply.json'));
      const records = readLog(folder);
      records.splice(records.map((r) => r.event).lastIndexOf('outcome'), 1);
      fs.writeFileSync(path.join(folder, LOG), `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    },
  },
  consume: { stop: () => {} },
  'consume-unknown': { stop: () => {}, stopped: true },
};

const prepared = new Map();
// The applied folder a way starts from, made once per size (a way that is stopped by a 502 has its own: the batch before the last
// answered 502, so its rows are unknown and the last batch's not attempted).
function preparedFor(way, rows, batchSize) {
  const key = `${WAYS[way].stopped ? 'stopped' : 'whole'}-${rows}-${batchSize || 0}`;
  if (!prepared.has(key)) {
    prepared.set(key, (async () => {
      if (!WAYS[way].stopped) return appliedApp(rows, null, batchSize);
      const whole = await preparedFor('consume', rows, batchSize);
      const batches = readLog(folderOf(whole.dir, whole.approved)).filter((r) => r.event === 'intent').length;
      return appliedApp(rows, [...Array(batches - 2).fill(null), BAD_GATEWAY], batchSize);
    })());
  }
  return prepared.get(key);
}

// A run folder for `way` over `rows` rows: the applied folder copied, its result entry removed, then the way's own stop.
async function stoppedRun(way, rows, batchSize) {
  const applied = await preparedFor(way, rows, batchSize);
  const dir = freshRun(applied.dir);
  const folder = folderOf(dir, applied.approved);
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  WAYS[way].stop(folder);
  return { ...applied, dir, folder, taken: fs.existsSync(path.join(folder, 'result-002-apply.json')) ? fs.readFileSync(path.join(folder, 'result-002-apply.json')) : null };
}

// What the settled result must be. A taken result is left byte for byte. A built one is the SDK's own result but for what the journal
// cannot know: the throttle time (and nothing else is unavailable here: no wait was taken), the id of its revert plan (the SDK draws it;
// the settling derives one), its revert plan's time, and - for the batch whose outcome was lost - each row unknown and without its
// inverse.
function checkSettled(way, run) {
  const bytes = fs.readFileSync(path.join(run.folder, 'result-002-apply.json'));
  if (run.taken) {
    assert.deepEqual(bytes, run.taken, `${way}: the result written before the stop is left as it was`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(run.folder, 'journal-002-apply-result.json'), 'utf8')).reconciled.from, 'result-002-apply.json');
    return;
  }
  const settled = JSON.parse(bytes);
  assert.equal(bytes.toString('utf8'), `${JSON.stringify(settled, null, 2)}\n`);
  const sdk = JSON.parse(run.sdkResult);
  const lost = new Set();
  if (way === 'construct-unknown') {
    const intents = readLog(run.folder).filter((r) => r.event === 'intent');
    for (const id of intents[intents.length - 1].ids) lost.add(id);
  }
  assert.equal(settled.outcomes.length, sdk.outcomes.length);
  settled.outcomes.forEach((o, i) => assert.deepEqual(o, lost.has(sdk.outcomes[i].id) ? { id: sdk.outcomes[i].id, status: 'unknown' } : sdk.outcomes[i]));
  const revertRows = sdk.revert.rows.filter((r) => !lost.has(r.id));
  assert.deepEqual(settled.revert.rows, revertRows);
  assert.deepEqual({ ...settled.revert, planId: 'id', createdAt: 'at', rows: [] }, { ...sdk.revert, planId: 'id', createdAt: 'at', rows: [] });
  assert.deepEqual(settled.throttle, { waits: 0, waitedMs: null });
  assert.deepEqual(settled.unavailable, ['throttle.waitedMs']);
  assert.equal(settled.complete, lost.size === 0);
  assert.equal(settled.counts.unknown, lost.size);
}

describe('settling a stopped data fix holds a few dozen bytes a plan row of its own', { concurrency: true }, () => {
  for (const way of Object.keys(WAYS)) {
    test(`${way}: the settling's own memory grows by at most ${AUX_BYTES_PER_ROW} bytes a row from ${SMALL} to ${LARGE} rows, and its result is the one it must be`, async (t) => {
      const aux = {};
      for (const rows of [SMALL, LARGE]) {
        const run = await stoppedRun(way, rows);
        const resumed = await child(run.dir, verb('resume', run.approved), { measure: true });
        assert.ok(resumed.heap && resumed.heap.settled === 1, `${way} ${rows}: the send is settled once (${resumed.status}: ${resumed.err})`);
        checkSettled(way, run);
        aux[rows] = resumed.heap.auxBytes;
      }
      const perRow = (aux[LARGE] - aux[SMALL]) / (LARGE - SMALL);
      t.diagnostic(`${way}: settling's own bytes ${JSON.stringify(aux)}; ${perRow.toFixed(1)} bytes a row`);
      assert.ok(perRow <= AUX_BYTES_PER_ROW, `${way}: the settling holds ${perRow.toFixed(1)} bytes a row of its own`);
    });
  }
});

// Held at once: a journal of one-row batches is where a settling that kept each batch it read would hold the most batches, and where its
// bytes a row would hide it best (a batch's outcome is a few hundred bytes). Each way's settling of SINGLETON_BATCHES one-row batches
// holds the outcome of ONE batch at a time (helpers/data-fix-settle-heap-preload.js, DATA_FIX_OWNERSHIP): the most it holds at once is 1.
const SINGLETON_BATCHES = 99;
describe('settling a stopped data fix holds one batch of the journal at a time', { concurrency: true }, () => {
  for (const way of Object.keys(WAYS)) {
    test(`${way}: ${SINGLETON_BATCHES} one-row batches, at most one batch's outcome held at once`, async (t) => {
      const run = await stoppedRun(way, SINGLETON_BATCHES, 1);
      // A run a 502 stopped never sent its last batch: one intent fewer.
      assert.equal(readLog(run.folder).filter((r) => r.event === 'intent').length, WAYS[way].stopped ? SINGLETON_BATCHES - 1 : SINGLETON_BATCHES);
      const resumed = await child(run.dir, verb('resume', run.approved), { measure: true, ownership: true });
      assert.ok(resumed.heap && resumed.heap.settled === 1, `${way}: the send is settled once (${resumed.status}: ${resumed.err})`);
      checkSettled(way, run);
      t.diagnostic(`${way}: ${resumed.heap.decodedBatches} batches' outcomes parsed, at most ${resumed.heap.peakDecodedBatches} held at once`);
      assert.ok(resumed.heap.decodedBatches >= SINGLETON_BATCHES - 2, `${way}: the settling read the batches' outcomes (${resumed.heap.decodedBatches})`);
      assert.equal(resumed.heap.peakDecodedBatches, 1, `${way}: batches' outcomes held at once`);
    });
  }
});

describe(`the full check, ${FULL_ROWS} rows, under the heap an apply of as many rows needs (MODEL_APPS_DATA_FIX_MEMORY_FULL=1)`, { concurrency: true, skip: !FULL && 'set MODEL_APPS_DATA_FIX_MEMORY_FULL=1 to run it' }, () => {
  for (const way of Object.keys(WAYS)) {
    test(`${way}: finishes three times in three under ${BASE_APPLY_MB} MB, as it does under Node's own limit`, async (t) => {
      const first = await stoppedRun(way, FULL_ROWS);
      // A resume that goes on to send names its result file, which lies in the run's own folder: that folder is the one difference.
      const inRun = (text, dir) => text.split(JSON.stringify(dir).slice(1, -1)).join('<run>');
      const want = await child(first.dir, verb('resume', first.approved));
      for (let i = 0; i < 3; i += 1) {
        const run = await stoppedRun(way, FULL_ROWS);
        const got = await child(run.dir, verb('resume', run.approved), { limitMb: BASE_APPLY_MB });
        assert.equal(got.status, want.status, `${way}, run ${i + 1}: ${got.err}`);
        assert.equal(inRun(got.text, run.dir), inRun(want.text, first.dir));
        checkSettled(way, run);
      }
      t.diagnostic(`${way}: three of three under ${BASE_APPLY_MB} MB`);
    });
  }
});
