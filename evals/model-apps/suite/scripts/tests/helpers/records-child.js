'use strict';
// A process for the process-level tests of the Node records adapter (scripts/tests/hosts/host-node-records-parity.test.js): what a write
// leaves when its process is killed in the middle of it (SIGKILL; TerminateProcess on Windows: no clean-up runs), and a lease held
// by a process other than the test's.
//
//   node records-child.js write <side> <pattern> <root> <stopAfter> <argJson>
//        runs one pattern of helpers/records-patterns.js (side `adapter` or `legacy`), saying `step <n> <step>` after each step
//        that changes the folder (helpers/records-trace.js). With <stopAfter> n > 0 it says `stopped <n>` right after step n and
//        waits to be killed; otherwise it says `done <outcome>` and ends.
//   node records-child.js hold <side> <family> <root> <name> <ms> [<behindMs>]
//        takes the lease of <name> (family `record`, `snapshot`, `pages` or `app`; today's for the last two: acquireAppPagesLease,
//        withAppBuildLease), says `held <the first lock file's text>`, holds it <ms> (-1: until
//        killed), lets it go and says `released`. <behindMs> sets the adapter's clock that far back: a holder that is alive and
//        whose stamp is old (an expired heartbeat, not a death).
//   node records-child.js churn <root> <argJson { names, rounds }>
//        today's writer replacing the records <names> round after round (says `churning`, then `done churn`).
const fs = require('node:fs');
const path = require('node:path');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { acquireLease, releaseLease, writeFileAtomic } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { withRecordLease } = require('../../../../../../plugins/model-apps/scripts/host/record-lease.js');
const { acquireAppPagesLease, withAppBuildLease, buildLockName, canonicalPagesLockName } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { physicalOf } = require('../../../../../../plugins/model-apps/scripts/host/node/records-names.js');
const patterns = require('./records-patterns.js');
const { traceSteps } = require('./records-trace.js');

const say = (line) => { fs.writeSync(1, `${line}\n`); };
// Blocks this thread for good: the process is at the step, and only a kill ends it.
const forever = () => { const cell = new Int32Array(new SharedArrayBuffer(4)); for (;;) Atomics.wait(cell, 0, 0, 60000); };
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

async function write([side, pattern, root, stopAfter, argJson]) {
  const stop = Number(stopAfter);
  const arg = JSON.parse(argJson);
  const clock = createNodeClock();
  const port = side === 'adapter' ? createNodeRecords({ root, clock }).port : null;
  traceSteps(root, {
    onStep(step, n) {
      say(`step ${n} ${step}`);
      if (n === stop) { say(`stopped ${n}`); forever(); }
    },
  });
  const outcome = side === 'adapter' ? await patterns.adapter[pattern]({ port, clock }, arg) : await patterns.legacy[pattern](root, arg);
  say(`done ${outcome}`);
}

async function hold([side, family, root, name, ms, behindMs]) {
  const wait = Number(ms);
  const LOCKS = { snapshot: () => 'apply-snapshot.lock', pages: canonicalPagesLockName, app: buildLockName };
  const lockOf = LOCKS[family] ? LOCKS[family](name) : `${physicalOf(name)}.lock`;
  const holding = () => {
    say(`held ${fs.readFileSync(path.join(root, lockOf), 'utf8')}`);
    if (wait < 0) forever();
    sleepSync(wait);
  };
  if (side === 'legacy') {
    if (family === 'pages' || family === 'app') {
      try {
        if (family === 'app') await withAppBuildLease({ workspaceDir: root, appUniqueName: name }, async () => holding());
        else { const lease = acquireAppPagesLease(root, name); try { holding(); } finally { lease.release(); } }
      } catch (error) { say(`refused ${error && error.code}`); return; }
    } else if (family === 'snapshot') {
      const lease = acquireLease(root);
      if (!lease.ok) { say(`refused ${lease.reason}`); return; }
      try { holding(); } finally { releaseLease(lease); }
    } else {
      const r = withRecordLease(root, name, holding);
      if (!r.ok) { say(`refused ${r.reason}`); return; }
    }
    say('released');
    return;
  }
  const behind = Number(behindMs || 0);
  const clock = createNodeClock({ now: () => Date.now() - behind });
  const { port } = createNodeRecords({ root, clock });
  const r = await port.withLease(name, { family }, async () => holding());
  if (r.kind !== 'held') { say(`refused ${r.kind}`); return; }
  say('released');
}

// Today's writer replacing records over and over, as a build does, until killed or <rounds> rounds are done: round i writes the
// text `<name>:<i>` to each name, through writeFileAtomic.
async function churn([root, argJson]) {
  const { names, rounds } = JSON.parse(argJson);
  say('churning');
  for (let i = 1; i <= rounds; i += 1) for (const name of names) writeFileAtomic(path.join(root, name), `${name}:${i}`);
  say('done churn');
}

const MODES = { write, hold, churn };
const [mode, ...rest] = process.argv.slice(2);
(MODES[mode] || (() => Promise.reject(new Error(`no mode ${mode}`))))(rest).catch((error) => { say(`error ${(error && error.stack) || error}`); process.exitCode = 3; });
