'use strict'; // @test area=engine-core layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Planted changes: does the schedule replay see a wrong change to the code under test? Each plant (helpers/replay-plant-child.js PLANTS)
// is a small, deliberately wrong edit of product code, made in a child process as the module is compiled — nothing on disk changes —
// and each must be caught by an invariant of helpers/replay-trace.js or by a pinned trace or shape changing. The control plants
// promise turns (`await null`) at the same places. The held replay keeps every answer and write in place.
//
// The children run a few at a time; each is a whole build over the strict lifecycle fake, so this file takes tens of seconds.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { storedFor } = require('../helpers/replay-lifecycle.js');
const { isRecordedTrace } = require('../helpers/seeded-names.js');

const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'replay-plant-child.js');
const PARALLEL = 3;
const CHILD_TIMEOUT_MS = 240000;

const queue = [];
let running = 0;
const runs = new Map();

function pump() {
  while (running < PARALLEL && queue.length) {
    running += 1;
    queue.shift()();
  }
}

// One child run of `plant` over `scenario`, at most PARALLEL at once; the same pair is run once and shared by every test that asks.
function child(plant, scenario) {
  const key = `${plant}@${scenario}`;
  if (!runs.has(key)) {
    runs.set(key, new Promise((resolve, reject) => {
      queue.push(() => {
        const proc = spawn(process.execPath, [CHILD, plant, scenario, makeTempDir('replay-plant-')], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        proc.stdout.on('data', (d) => { out += d; });
        proc.stderr.on('data', (d) => { err += d; });
        const timer = setTimeout(() => proc.kill(), CHILD_TIMEOUT_MS);
        proc.on('close', (code) => {
          clearTimeout(timer);
          running -= 1;
          pump();
          const line = out.trim().split('\n').pop();
          if (code !== 0 || !line) return reject(new Error(`${key}: the child exited ${code}\n${err}`));
          resolve(JSON.parse(line));
        });
      });
      pump();
    }));
  }
  return runs.get(key);
}

const ok = (r) => assert.equal(r.failure, undefined, `${r.plant}@${r.scenario} failed: ${r.failure}`);
const planted = (r, files) => assert.deepEqual([...new Set(r.applied)].sort(), [...files].sort(), `${r.plant}@${r.scenario} planted ${r.applied}`);
const red = (r, name) => assert.ok((r.invariants[name] || []).length > 0, `${r.plant}@${r.scenario}: ${name} holds\n${JSON.stringify(r.invariants)}`);
const clean = (r) => assert.deepEqual(r.invariants, {}, `${r.plant}@${r.scenario}\n${r.text}`);

// What witness a pins of the last-asked schedule: the plain chart's lookup is held until the managed chart has finished, so its add
// leaves after the managed window closed and nothing is recorded for it.
const LAST_ASKED_SHAPE = { order: 'AB', insideAsWindow: false, storeWritten: false };

function swapHeldBuildReads(trace) {
  // Both reads are outstanding before either is answered. The extra map turn can swap just these two sends; the stored schedule
  // still releases each answer in the same place. Retag only these sends and their releases, leaving the rest of the trace exact.
  const pair = /^(s\d+) (GET \/EntityDefinitions\(LogicalName='contoso_task'\)\/ManyToOneRelationships\?\$select=SchemaName,ReferencedEntity,ReferencingAttribute #-)\n(s\d+) (GET \/WhoAmI #-)$/m;
  const match = pair.exec(trace);
  assert.ok(match, 'the two independent reads are adjacent in the stored build');
  const [line, first, firstRead, second, secondRead] = match;
  const releases = new RegExp(`^  <- (${first}|${second})(?= )`, 'gm');
  assert.equal([...trace.matchAll(releases)].length, 2, 'each read has one answer');
  return trace.replace(line, `${first} ${secondRead}\n${second} ${firstRead}`)
    .replace(releases, (_, id) => `  <- ${id === first ? second : first}`);
}

// Every run is started now, so the queue keeps PARALLEL children busy while the tests below wait on theirs in turn. The slowest (the
// kitchen-sink build under a plant) start first. A run's rejection is seen by the test that awaits it; nothing else waits on these.
const ALL = [
  ['mark-after-send', 'build:in-order'], ['await-before-commit', 'witness-a'], ['await-null', 'build:seed1'],
  ['await-null/pages-create.js', 'build:in-order'], ['await-null/map-limit.js', 'build:in-order'], ['fail-fast-map', 'witness-b'],
  ['resend-after-lost', 'witness-f'], ['await-null', 'witness-a'], ['await-null', 'witness-b'], ['await-null', 'witness-f'],
  ['none', 'witness-b'], ['none', 'witness-f'],
];
for (const [plant, scenario] of ALL) child(plant, scenario).catch(() => {});

test('planted: a send moved before its durable mark — the page create is answered before its pending-create record is written', async () => {
  const r = await child('mark-after-send', 'build:in-order');
  ok(r);
  planted(r, ['pages-create.js']);
  red(r, 'markBeforeSend');
  assert.equal(r.recorded, false);
});

test('planted: a failed step stops waiting for its sibling — the sibling\'s writes land after the halt\'s publish and the lock\'s release', async () => {
  const r = await child('fail-fast-map', 'witness-b');
  ok(r);
  planted(r, ['map-limit.js']);
  red(r, 'publishAfterWrites');
  red(r, 'nothingAfterRelease');
});

test('planted: an extra await lets a sibling overtake a managed commit — the plain chart\'s add is counted on the managed window', async () => {
  const r = await child('await-before-commit', 'witness-a');
  ok(r);
  planted(r, ['creates-stable-build.js']);
  assert.deepEqual(r.shape, { order: 'AB', insideAsWindow: true, storeWritten: true }, r.text);
});

test('planted: a conditional write re-sent after its answer was lost', async () => {
  const r = await child('resend-after-lost', 'witness-f');
  ok(r);
  planted(r, ['http-client.js']);
  red(r, 'resendAllowed');
});

test('control: promise turns preserve held answers and the replay of steps that run one thing at a time', async () => {
  const [seed1, inOrderPage, a, b, f, noneB, noneF] = await Promise.all([
    child('await-null', 'build:seed1'),
    child('await-null/pages-create.js', 'build:in-order'),
    child('await-null', 'witness-a'),
    child('await-null', 'witness-b'),
    child('await-null', 'witness-f'),
    child('none', 'witness-b'),
    child('none', 'witness-f'),
  ]);
  for (const r of [seed1, inOrderPage, a, b, f, noneB, noneF]) { ok(r); clean(r); }
  planted(seed1, ['pages-create.js', 'map-limit.js']);
  const held = storedFor('build', 'seed1').trace;
  assert.ok(seed1.recorded || isRecordedTrace(swapHeldBuildReads(held), seed1.text), seed1.text);
  planted(inOrderPage, ['pages-create.js']);
  assert.equal(inOrderPage.recorded, true, inOrderPage.text);
  planted(a, ['pages-create.js', 'map-limit.js', 'creates-stable-build.js']);
  assert.deepEqual(a.shape, LAST_ASKED_SHAPE, a.text);
  planted(b, ['pages-create.js', 'map-limit.js']);
  assert.equal(b.text, noneB.text);
  assert.equal(f.text, noneF.text);
});

// KNOWN LIMIT of the eager (in-order) replays, pinned — why they are a diagnostic and not order-neutrality evidence: the in-order set
// answers each request the moment it is asked, so the order in which concurrent workers ask is decided by how many promise turns each
// takes between its asks — real concurrency, as the lifecycle trail test runs it. An `await null` around every item of the bounded map
// moves one worker's next ask ahead of another's, and the replay of the stored in-order schedule refuses it, naming the ask. A held
// replay (the seeded set above) decides the answer order only when the code waits on nothing else: that order is unchanged. An
// order-neutral change to concurrently run code therefore fails the eager set, and re-recording it proves nothing.
test('control, KNOWN LIMIT (pinned): order-neutral promise turns in the bounded map reorder the asks of the eager in-order replay (a diagnostic, not evidence)', async () => {
  const r = await child('await-null/map-limit.js', 'build:in-order');
  planted(r, ['map-limit.js']);
  assert.match(String(r.failure), /^build: the code asked for a1 .+; the schedule names a1 .+ next \(answer \d+\)$/);
});
