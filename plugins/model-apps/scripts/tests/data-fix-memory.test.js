'use strict'; // @test area=cli layer=entry kind=behaviour
// Memory: a data fix through the engine (scripts/data-fix.js → host/data-fix-run.js → the data.fix operation) must not need more memory
// than the runner called directly, as the command line ran it before the operation existed (helpers/data-fix-memory-child.js). A plan
// can name 50,000 rows and an apply sends them all, so the request reaches the operation by reference (environment.planRequest), and
// the plan leaves its record before the SDK sends it (engine/data/fix-runner.js sendJournaled): neither is ever copied by the engine.
//
// Relative, never a fixed limit (helpers/heap-ladder.js): the direct path's smallest passing heap is found on THIS Node, and the entry
// must finish under that limit plus MARGIN_MB, each run a fresh process over its own copy of the fake environment
// (helpers/data-fix-org-preload.js). The margin is one rung: V8's noise near a limit, and the engine's own code, which every command-line
// route through the engine loads. A copy of the 50,000 rows (a request in the engine's input, a plan kept beside the SDK's own) costs
// more than that. The plan and the apply checks run at once: each is a ladder of whole processes over 50,000 rows.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir, childConfigDir } = require('./helpers/temp-dirs.js');
const { createDataFixOrg, ORIGIN } = require('./helpers/data-fix-org.js');
const { smallestPassing } = require('./helpers/heap-ladder.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const ENTRY = path.join(PLUGIN, 'scripts', 'data-fix.js');
const CHILD = path.join(__dirname, 'helpers', 'data-fix-memory-child.js');
const PRELOAD = path.join(__dirname, 'helpers', 'data-fix-org-preload.js');
const ROWS = 50000;
const MARGIN_MB = 8;

const root = makeTempDir('data-fix-memory-');
let runs = 0;

const ORG = createDataFixOrg({ rows: ROWS });
const STATE = JSON.stringify(ORG.snapshot());
const REQUEST = JSON.stringify({ table: 'contoso_ticket', rows: [...ORG.tickets.keys()].map((id) => ({ id, set: { contoso_note: 'fixed' } })) });

// A fresh run folder: a copy of `from` (an app folder already planned, and the org's rows), or the org's rows and a request naming them.
function freshRun(from) {
  const dir = path.join(root, `run-${(runs += 1)}`);
  if (from) fs.cpSync(from, dir, { recursive: true });
  else {
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'org.json'), STATE);
    fs.writeFileSync(path.join(dir, 'request.json'), REQUEST);
  }
  return dir;
}

function child(dir, limitMb, args) {
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const proc = spawn(process.execPath, [...(limitMb ? [`--max-old-space-size=${limitMb}`] : []), '--require', PRELOAD, ...args], {
    cwd: dir,
    env: { ...process.env, FAKE_DATA_FIX_ORG: path.join(dir, 'org.json'), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir(), TMP: tmp, TEMP: tmp, TMPDIR: tmp },
  });
  const out = [];
  const err = [];
  proc.stdout.on('data', (c) => out.push(c));
  proc.stderr.on('data', (c) => err.push(c));
  return new Promise((resolve) => proc.on('close', (status) => {
    const text = Buffer.concat(out).toString('utf8');
    resolve({ status, out: status === 0 ? JSON.parse(text) : null, err: Buffer.concat(err).toString('utf8').slice(-600) });
  }));
}

// One verb through the entry (`route`) or the runner called directly (`direct`), in a fresh child under `limitMb` (0: Node's own).
function verbRun(way, verb, dir, limitMb, approved) {
  if (way === 'route') {
    const flags = verb === 'plan' ? ['--request', 'request.json'] : ['--plan-id', approved.planId, '--approve', approved.approve];
    return child(dir, limitMb, [ENTRY, verb, '--env', ORIGIN, '--app-dir', 'app', ...flags]);
  }
  return child(dir, limitMb, [CHILD, verb, JSON.stringify({ env: ORIGIN, appDir: 'app', request: 'request.json', ...approved })]);
}

describe(`the data fix through the engine, ${ROWS} rows, needs no more heap than the runner called directly (margin ${MARGIN_MB} MB)`, { concurrency: true }, () => {
  test('a plan of named rows', async (t) => {
    const finishes = (way) => async (limitMb) => {
      const run = await verbRun(way, 'plan', freshRun(), limitMb);
      return run.status === 0 && run.out.summary.counts.write === ROWS;
    };
    const limit = await smallestPassing(finishes('direct'));
    const route = await verbRun('route', 'plan', freshRun(), limit + MARGIN_MB);
    t.diagnostic(`plan: the direct runner finishes under ${limit} MB`);
    t.diagnostic(`plan: the entry under ${limit + MARGIN_MB} MB exits ${route.status}`);
    assert.equal(route.status, 0, route.err);
    assert.equal(route.out.summary.counts.write, ROWS);
  });

  test('an apply of a filter plan', async (t) => {
    // One plan, made under Node's own limit; each apply runs over its own copy of the planned app folder and the org's rows.
    const planned = freshRun();
    const plan = await child(planned, 0, [ENTRY, 'plan', '--env', ORIGIN, '--app-dir', 'app', '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', String(ROWS)]);
    assert.equal(plan.status, 0, plan.err);
    const approved = { planId: plan.out.planId, approve: plan.out.planDigest };
    const finishes = (way) => async (limitMb) => {
      const run = await verbRun(way, 'apply', freshRun(planned), limitMb, approved);
      return run.status === 0 && run.out.operation.status === 'repaired';
    };
    const limit = await smallestPassing(finishes('direct'));
    const route = await verbRun('route', 'apply', freshRun(planned), limit + MARGIN_MB, approved);
    t.diagnostic(`apply: the direct runner finishes under ${limit} MB`);
    t.diagnostic(`apply: the entry under ${limit + MARGIN_MB} MB exits ${route.status}`);
    assert.equal(route.status, 0, route.err);
    assert.equal(route.out.operation.status, 'repaired');
  });
});
