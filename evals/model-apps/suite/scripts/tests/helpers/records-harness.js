'use strict';
// What the record-family parity tests share (host-node-records-families.test.js, host-node-records-teardown.test.js): one change
// run on a folder by today's module or by the adapter with its steps traced, the same change run on twin folders and compared,
// and the child processes of helpers/records-child.js that hold a lease or are killed in the middle of a change.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { treeOf, traceSteps } = require('./records-trace.js');
const patterns = require('./records-patterns.js');
const { takeReasons, assertReasons } = require('./records-reasons.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');

const CHILD = path.join(__dirname, 'records-child.js');

function folders(base) {
  let count = 0;
  return (label) => { const dir = path.join(base, `${label}-${(count += 1)}`); fs.mkdirSync(dir); return dir; };
}

// `before` runs just before the change on each side (the teardown tests reset the generation source there, so both sides mint
// the same generations and their snapshots compare byte for byte).
async function runOne(side, root, pattern, arg, { adapterPattern, before } = {}) {
  const clock = createNodeClock();
  const port = side === 'adapter' ? createNodeRecords({ root, clock }).port : null;
  if (before) before(side);
  takeReasons();
  const trace = traceSteps(root);
  try {
    const outcome = side === 'legacy' ? await patterns.legacy[pattern](root, arg) : await (adapterPattern || patterns.adapter[pattern])({ port, clock }, arg);
    return { outcome, trace, reasons: takeReasons() };
  } finally { trace.stop(); }
}

// Twin folders, one change each way: the outcome (held to `outcome`) and, first, the reasons each side's word was made from (held
// to `reasons`: { legacy, adapter }, helpers/records-reasons.js), the steps that changed the folder in order, every lock's
// contents after each write, and the folder after — by value, with only origin fields set aside (helpers/records-trace.js).
async function runBoth(folder, { setup = () => {}, pattern, arg, outcome: expected, reasons = {}, adapterPattern, before }) {
  const seen = {};
  for (const side of ['legacy', 'adapter']) {
    const root = folder(side);
    await setup(root);
    const { outcome, trace, reasons: noted } = await runOne(side, root, pattern, arg, { adapterPattern, before });
    seen[side] = { outcome, steps: trace.steps, locks: trace.locksAtWrite, tree: treeOf(root), root };
    assert.equal(outcome, expected, `${side}: the outcome`);
    assertReasons(side, noted, reasons[side]);
  }
  assert.deepEqual(seen.adapter.steps, seen.legacy.steps, 'the steps that changed the folder, in order');
  assert.deepEqual(seen.adapter.locks, seen.legacy.locks, 'the locks, with their contents, after each write');
  assert.deepEqual(seen.adapter.tree, seen.legacy.tree, 'the folder after');
  return seen;
}

// A child process of helpers/records-child.js. Every wait rejects when the child errors, exits, or runs past its time. `ended`
// settles at `close` and only there — for a child that errored, and for a spawn that failed (Node emits `close` after the
// `error` of a spawn with no pid too) — so `endAll` (for an afterEach) ends every child still running and waits for each to be
// gone. `exit` can come before the last of the output is read, so a wait still pending at `exit` is refused once stdout ends or
// EXIT_GRACE_MS later, whichever is first: an `exit` whose `close` never comes still rejects the wait within that bound. A child
// that ran past its time is killed; if even then no `close` comes within EXIT_GRACE_MS, `ended` rejects (bounded, never hangs).
// `finish` waits for a milestone and then for a clean exit: a child that said `done` and then failed is a failure. Every child
// that is meant to succeed is ended with `finish`. (`exec` replaces the Node executable only for the harness's own tests.)
const LIVE = new Set();
const EXIT_GRACE_MS = 2000;
function child(args, { timeoutMs = 30000, exec = process.execPath } = {}) {
  const proc = spawn(exec, [CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let failure = null;
  const waiters = new Set();
  const check = () => { for (const w of [...waiters]) { const m = out.match(w.pattern); if (m) { waiters.delete(w); w.resolve(m); } else if (failure) { waiters.delete(w); w.reject(new Error(`${failure}; it said:\n${out}`)); } } };
  proc.stdout.on('data', (chunk) => { out += chunk; check(); });
  proc.stderr.on('data', (chunk) => { out += chunk; });
  let closed = false;
  let timer = null;
  let backstop = null;
  const ended = new Promise((resolve, reject) => {
    proc.on('error', (error) => { failure = failure || `the child failed: ${error.message}`; check(); });
    proc.on('exit', (code, signal) => {
      const refuse = () => { failure = failure || `the child exited (${code === null ? signal : code})`; check(); };
      if (proc.stdout.readableEnded) { refuse(); return; }
      const grace = setTimeout(refuse, EXIT_GRACE_MS);
      proc.stdout.once('end', () => { clearTimeout(grace); refuse(); });
    });
    proc.on('close', (code, signal) => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(backstop);
      failure = failure || `the child ended (${code === null ? signal : code})`;
      check();
      LIVE.delete(entry);
      resolve({ code, signal });
    });
    timer = setTimeout(() => {
      failure = 'the child ran past its time';
      proc.kill('SIGKILL');
      check();
      backstop = setTimeout(() => { if (!closed) { LIVE.delete(entry); reject(new Error(`the child never closed after it was killed; it said:\n${out}`)); } }, EXIT_GRACE_MS);
    }, timeoutMs);
  });
  ended.catch(() => { /* awaited by the test or endAll, which see the rejection; never an unhandled one */ });
  const entry = { proc, ended };
  LIVE.add(entry);
  const waitFor = (pattern) => new Promise((resolve, reject) => { waiters.add({ pattern, resolve, reject }); check(); });
  return {
    proc, ended, output: () => out, waitFor,
    finish: async (pattern) => {
      const m = await waitFor(pattern);
      const end = await ended;
      assert.deepEqual([end.code, end.signal], [0, null], `the child exits cleanly after its milestone; it said:\n${out}`);
      return m;
    },
    kill: async () => { proc.kill('SIGKILL'); await ended; },
  };
}
async function endAll() { for (const { proc, ended } of [...LIVE]) { proc.kill('SIGKILL'); await ended; } }

module.exports = { folders, runOne, runBoth, child, endAll };
