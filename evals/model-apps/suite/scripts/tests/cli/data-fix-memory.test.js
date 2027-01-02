'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Memory: a data fix through the engine (scripts/data-fix.js → host/data-fix-run.js → the data.fix operation) must not need more memory
// than the runner called directly, as the command line ran it before the operation existed (helpers/data-fix-memory-child.js). A plan
// can name 50,000 rows and an apply sends them all, so the request reaches the operation by reference (environment.planRequest), and
// the plan leaves its record before the SDK sends it (engine/data/fix-runner.js sendJournaled): neither is ever copied by the engine.
//
// The check that always runs is fast, and relative: the LIVE heap (after a full collection) at every request and every file written
// (helpers/data-fix-heap-preload.js), the largest of a run, of the entry and of the direct runner, each in a fresh process, at SMALL and
// at LARGE rows. Read so, the same run reads the same to a fraction of a megabyte, on any Node, and two numbers tell the two failures
// apart:
//   the gap at SMALL rows — the code the entry loads beyond the runner's (the engine and its host). It must stay under CODE_MARGIN_MB:
//     an engine that loads every operation's implementation, or the whole build writer, for a data fix is over it;
//   how much faster the entry's heap grows than the runner's from SMALL to LARGE rows — a copy of the rows (a request in the engine's
//     input, a plan kept beside the SDK's own) grows with them. It must stay under ROW_MARGIN_MB.
//
// The full check, a ladder of `--max-old-space-size` over 50,000 rows (helpers/heap-ladder.js), takes minutes and runs only when asked:
//   MODEL_APPS_DATA_FIX_MEMORY_FULL=1 — the entry finishes a plan and an apply one rung above the runner's smallest passing heap, and,
//   at the runner's exact smallest heap for an approve (2 MB rungs), the entry sends every batch AND records its result: an apply that
//   runs out of heap after its writes leaves an outcome nobody can know (DATA_FIX_OUTCOME_UNKNOWN on every later verb).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { childConfigDir } = require('../helpers/temp-dirs.js');
const { removeTreeSync } = require('../helpers/remove-tree.js');
const { createDataFixOrg, ORIGIN } = require('../helpers/data-fix-org.js');
const { smallestPassing } = require('../helpers/heap-ladder.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const ENTRY = path.join(PLUGIN, 'scripts', 'data-fix.js');
const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-memory-child.js');
const ORG_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-org-preload.js');
const HEAP_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-heap-preload.js');
const SMALL = 2000;
const LARGE = 20000;
// Measured: the entry holds 1.8–2.1 MB more than the runner at both sizes (Node 20, 22, 26; three runs each, within 0.15 MB per
// Node) — the engine route's fixed cost; an engine that loaded every operation held 9 MB more, and a request copied into the engine's
// input grew 4 MB more than the runner from SMALL to LARGE rows.
const CODE_MARGIN_MB = 7.5;
const ROW_MARGIN_MB = 1.5;
const FULL = process.env.MODEL_APPS_DATA_FIX_MEMORY_FULL === '1';
const FULL_ROWS = 50000;
const MARGIN_MB = 8;

// The test's own folder, not the shared temp-dirs one, and removed with a reset of its access lists first. A child run out of heap can stop at any
// point; host/private-folder.js sets a folder's list in one write, so a stop leaves it as it was made or the user's alone — but a folder whose
// list ends up letting nobody in refuses its removal (EPERM) to its own owner for good, and this removal does not rest on that never happening:
// the owner may still rewrite the list, so it is reset to the inherited one and removed again.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-fix-memory-'));
function removeTree(dir) {
  try {
    removeTreeSync(dir);
  } catch (error) {
    if (process.platform !== 'win32' || (error.code !== 'EPERM' && error.code !== 'EACCES')) throw error;
    spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [dir, '/reset', '/T', '/C', '/Q'], { stdio: 'ignore' });
    removeTreeSync(dir);
  }
}
after(() => removeTree(root));

const orgs = new Map();
// The fake environment's rows and a request naming them all, made once per size.
function orgOf(rows) {
  if (!orgs.has(rows)) {
    const org = createDataFixOrg({ rows });
    orgs.set(rows, {
      state: JSON.stringify(org.snapshot()),
      request: JSON.stringify({ table: 'contoso_ticket', rows: [...org.tickets.keys()].map((id) => ({ id, set: { contoso_note: 'fixed' } })) }),
    });
  }
  return orgs.get(rows);
}

let runs = 0;
// A fresh run folder: a copy of `from` (an app folder already planned, and the org's rows), or the org's rows and a request naming them.
function freshRun(rows, from) {
  const dir = path.join(root, `run-${(runs += 1)}`);
  if (from) fs.cpSync(from, dir, { recursive: true });
  else {
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'org.json'), orgOf(rows).state);
    fs.writeFileSync(path.join(dir, 'request.json'), orgOf(rows).request);
  }
  return dir;
}

// One process over the fake environment: under `limitMb` (0: Node's own), its live heap measured when `measure` is set.
function child(dir, args, { limitMb = 0, measure = false } = {}) {
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const heapFile = path.join(dir, 'heap.json');
  const node = [...(limitMb ? [`--max-old-space-size=${limitMb}`] : []), ...(measure ? ['--expose-gc', '--require', HEAP_PRELOAD] : [])];
  const proc = spawn(process.execPath, [...node, '--require', ORG_PRELOAD, ...args], {
    cwd: dir,
    env: { ...process.env, FAKE_DATA_FIX_ORG: path.join(dir, 'org.json'), DATA_FIX_HEAP_OUT: heapFile, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir(), TMP: tmp, TEMP: tmp, TMPDIR: tmp },
  });
  const out = [];
  const err = [];
  proc.stdout.on('data', (c) => out.push(c));
  proc.stderr.on('data', (c) => err.push(c));
  return new Promise((resolve) => proc.on('close', (status) => {
    const text = Buffer.concat(out).toString('utf8');
    resolve({
      status,
      out: status === 0 ? JSON.parse(text) : null,
      err: Buffer.concat(err).toString('utf8').slice(-600),
      peakMb: measure && status === 0 ? JSON.parse(fs.readFileSync(heapFile, 'utf8')).peakMb : null,
    });
  }));
}

const filterPlanArgs = (rows) => [ENTRY, 'plan', '--env', ORIGIN, '--app-dir', 'app', '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', String(rows)];

// One verb through the entry (`route`) or the runner called directly (`direct`), in a fresh child.
function verbRun(way, verb, dir, approved, options) {
  if (way === 'route') {
    const flags = verb === 'plan' ? ['--request', 'request.json'] : ['--plan-id', approved.planId, '--approve', approved.approve];
    return child(dir, [ENTRY, verb, '--env', ORIGIN, '--app-dir', 'app', ...flags], options);
  }
  return child(dir, [CHILD, verb, JSON.stringify({ env: ORIGIN, appDir: 'app', request: 'request.json', ...approved })], options);
}

// An app folder with a filter plan over every row of `rows`, made under Node's own limit; an apply runs over a copy of it.
async function plannedApp(rows) {
  const dir = freshRun(rows);
  const plan = await child(dir, filterPlanArgs(rows));
  assert.equal(plan.status, 0, plan.err);
  return { dir, approved: { planId: plan.out.planId, approve: plan.out.planDigest } };
}

const VERBS = {
  plan: { done: (out) => out.summary.counts.write, from: () => null },
  apply: { done: (out) => (out.operation.status === 'repaired' ? out.operation.rows : -1), from: plannedApp },
};

describe('the data fix through the engine holds no more than the runner called directly', { concurrency: true }, () => {
  for (const verb of Object.keys(VERBS)) {
    test(`${verb === 'plan' ? 'a plan of named rows' : 'an apply of a filter plan'}: the gap is the engine's code (< ${CODE_MARGIN_MB} MB) and does not grow with the rows (< ${ROW_MARGIN_MB} MB from ${SMALL} to ${LARGE})`, async (t) => {
      const peak = {};
      await Promise.all([SMALL, LARGE].map(async (rows) => {
        const planned = await VERBS[verb].from(rows);
        await Promise.all(['route', 'direct'].map(async (way) => {
          const run = await verbRun(way, verb, freshRun(rows, planned && planned.dir), planned && planned.approved, { measure: true });
          assert.equal(run.status, 0, `${way} ${verb} ${rows}: ${run.err}`);
          assert.equal(VERBS[verb].done(run.out), rows);
          peak[`${way}${rows}`] = run.peakMb;
        }));
      }));
      const gap = peak[`route${SMALL}`] - peak[`direct${SMALL}`];
      const growth = (peak[`route${LARGE}`] - peak[`route${SMALL}`]) - (peak[`direct${LARGE}`] - peak[`direct${SMALL}`]);
      t.diagnostic(`${verb}: live heap MB ${JSON.stringify(peak)}`);
      t.diagnostic(`${verb}: gap ${gap.toFixed(2)} MB, grows ${growth.toFixed(2)} MB faster`);
      assert.ok(gap < CODE_MARGIN_MB, `${verb}: the entry holds ${gap.toFixed(2)} MB more than the runner at ${SMALL} rows`);
      assert.ok(growth < ROW_MARGIN_MB, `${verb}: the entry's heap grows ${growth.toFixed(2)} MB faster than the runner's from ${SMALL} to ${LARGE} rows`);
    });
  }

  test('the clean-up removes a folder whose access list a stopped child left empty', { skip: process.platform !== 'win32' && 'Windows access lists only' }, (t) => {
    const dir = path.join(root, 'stopped');
    const locked = path.join(dir, 'app', '.data-fix', 'plan');
    fs.mkdirSync(locked, { recursive: true });
    fs.writeFileSync(path.join(locked, 'plan.json'), '{}');
    const icacls = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
    assert.equal(spawnSync(icacls, [locked, '/inheritance:r'], { stdio: 'ignore' }).status, 0);
    // Whether a plain removal is refused depends on the account, not the code: an ordinary user is refused (EPERM), while an
    // administrator (as on hosted CI runners) holds the privileges that bypass an empty access list and removes it at once. Where
    // the plain removal is refused, the hardened clean-up must remove the folder; where it is not, there is nothing to prove.
    let refused = null;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { refused = error; }
    if (refused) {
      assert.equal(refused.code, 'EPERM', refused.stack);
      removeTree(dir);
    } else {
      t.diagnostic('this account removes a folder with an empty access list plainly (an administrator): the hardened clean-up has nothing to prove on this machine');
    }
    assert.equal(fs.existsSync(dir), false);
  });
});

describe(`the full check, ${FULL_ROWS} rows, under the runner's own smallest heap (MODEL_APPS_DATA_FIX_MEMORY_FULL=1)`, { concurrency: true, skip: !FULL && 'set MODEL_APPS_DATA_FIX_MEMORY_FULL=1 to run it' }, () => {
  for (const verb of Object.keys(VERBS)) {
    test(`${verb === 'plan' ? 'a plan of named rows' : 'an apply of a filter plan'} finishes one rung (${MARGIN_MB} MB) above the runner's smallest heap`, async (t) => {
      const planned = await VERBS[verb].from(FULL_ROWS);
      const finishes = (way) => async (limitMb) => {
        const run = await verbRun(way, verb, freshRun(FULL_ROWS, planned && planned.dir), planned && planned.approved, { limitMb });
        return run.status === 0 && VERBS[verb].done(run.out) === FULL_ROWS;
      };
      const limit = await smallestPassing(finishes('direct'));
      const route = await verbRun('route', verb, freshRun(FULL_ROWS, planned && planned.dir), planned && planned.approved, { limitMb: limit + MARGIN_MB });
      t.diagnostic(`${verb}: the runner finishes under ${limit} MB; the entry under ${limit + MARGIN_MB} MB exits ${route.status}`);
      assert.equal(route.status, 0, route.err);
      assert.equal(VERBS[verb].done(route.out), FULL_ROWS);
    });
  }

  test('an approve: at the runner\'s exact smallest heap, the entry records its result too', async (t) => {
    // 2 MB rungs: the runner's smallest heap for an apply, the case the entry once missed by sending every batch and then running out
    // before the result was recorded. A rung the runner passes by luck is not a bound, so the runner must pass it three times.
    const rungs = Array.from({ length: 24 }, (_, i) => 56 + i * 2);
    const { dir, approved } = await plannedApp(FULL_ROWS);
    const applies = (way, limitMb) => verbRun(way, 'apply', freshRun(FULL_ROWS, dir), approved, { limitMb });
    const passes = async (limitMb) => {
      const run = await applies('direct', limitMb);
      return run.status === 0 && VERBS.apply.done(run.out) === FULL_ROWS;
    };
    let index = rungs.indexOf(await smallestPassing(passes, rungs));
    while (index < rungs.length && (!(await passes(rungs[index])) || !(await passes(rungs[index])))) index += 1;
    assert.ok(index < rungs.length, 'the runner never finished an apply three times on one rung');
    const route = await applies('route', rungs[index]);
    t.diagnostic(`approve: the runner finishes three times under ${rungs[index]} MB; the entry exits ${route.status}`);
    assert.equal(route.status, 0, route.err);
    assert.equal(VERBS.apply.done(route.out), FULL_ROWS);
  });
});
