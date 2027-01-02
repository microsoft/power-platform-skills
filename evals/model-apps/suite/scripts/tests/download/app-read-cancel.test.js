'use strict'; // @test area=download layer=root kind=behaviour
// CANCELLATION OWNS EVERY EFFECT of the registered app.read, at the boundaries a whole read crosses after its requests: a page file
// staged, a staged file read back, the page parser loaded. The read is the recorded download's (helpers/app-read-replay.js), run
// on the composed path — the engine in Node, its session root, gate view, checked transport and sending client, over the memory
// host's staging port — and the cancel arrives while one of those ports is answering. Whatever the port answers then, the read
// starts nothing after it: no later staging write or read, no parser load; the staging session is aborted, nothing is published,
// and the answer is a cancelled read that changed nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordDownload, hostAnswering, runInNode } = require('../helpers/app-read-replay.js');

let recording = null;
const recorded = () => (recording ||= recordDownload({ root: makeTempDir('app-read-cancel-') }));

const NOTHING_STAGED = { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 };

// The memory host's staging port, with each call of its session logged in `trail` and `onAnswered(call, key)` run as the port's
// answer arrives — before the engine sees it.
function watchedStaging(staging, trail, onAnswered) {
  return Object.freeze({
    purposes: staging.purposes,
    limits: staging.limits,
    async open(request) {
      const session = await staging.open(request);
      const watched = (call) => async (...args) => {
        trail.push(`${call}${typeof args[0] === 'string' ? ` ${args[0]}` : ''}`);
        const answered = await session[call](...args);
        onAnswered(call, args[0]);
        return answered;
      };
      return Object.freeze({ write: watched('write'), read: watched('read'), commit: watched('commit'), abort: watched('abort') });
    },
  });
}

async function cancelledRead({ at }) {
  const { sent, app } = await recorded();
  const answering = hostAnswering(sent);
  const { host } = answering;
  const trail = [];
  let cancelledAt = null;
  const cancelNow = () => {
    if (cancelledAt === null) { cancelledAt = trail.length; host.cancel(); }
  };
  const { answer, loads } = await runInNode(answering, app, {
    diagnostics: 'full',
    ports: (ports) => ({
      ...ports,
      staging: watchedStaging(ports.staging, trail, (call, key) => { if (at(call, key)) cancelNow(); }),
      compiler: { identity: ports.compiler.identity, load: async () => { trail.push('load'); const parser = await ports.compiler.load(); if (at('load')) cancelNow(); return parser; } },
    }),
  });
  assert.notEqual(cancelledAt, null, 'the case reached its boundary');
  return { answer, host, after: trail.slice(cancelledAt), loads: loads() };
}

function assertCancelledRead({ answer, host, after }) {
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.outcome, 'nothing');
  assert.match(answer.error.message, /cancelled/);
  assert.deepEqual(after, ['abort'], 'after the cancel: only the abort');
  assert.deepEqual(host.stagingState(), NOTHING_STAGED);
}

test('a cancel while a page file is being staged: no later page file is staged or read back, the parser is not loaded', async () => {
  const run = await cancelledRead({ at: (call, key) => call === 'write' && typeof key === 'string' && key.startsWith('pages/') });
  assertCancelledRead(run);
  assert.equal(run.loads, 0);
});

test('a cancel while a staged page file is read back: nothing later is read or written, the parser is not loaded', async () => {
  const run = await cancelledRead({ at: (call) => call === 'read' });
  assertCancelledRead(run);
  assert.equal(run.loads, 0);
});

test('a cancel while the page parser loads: the parser is not used and the page source is not rewritten', async () => {
  const run = await cancelledRead({ at: (call) => call === 'load' });
  assertCancelledRead(run);
  assert.equal(run.loads, 1);
});

// The views ask the cancel signal when they are entered, but the publication hands a write, a read or the commit to the port a
// promise turn later; so it asks again IN that turn, right before the port call. Here the cancel is queued as a microtask from the
// very check the view made — it lands in between — aimed by the synchronous stack the check was asked from: a page file's write and
// its read-back from the staging page sink (read/page-tree.js; the read-back is its `readBack`), the commit from the publication's
// publish. The port then sees `cancel → abort`, never a write, a read or a commit after the cancel, and nothing is published.
const AIMED = Object.freeze({
  write: (stack) => /page-tree\.js/.test(stack) && !/readBack/.test(stack),
  read: (stack) => /readBack/.test(stack),
  commit: (stack) => /staging-publish\.js/.test(stack),
});
for (const [step, aimed] of Object.entries(AIMED)) {
  test(`a cancel that lands between the staging ${step} view's check and its port call stops the hand-off: cancel → abort`, async () => {
    const { sent, app } = await recorded();
    const answering = hostAnswering(sent);
    const { host } = answering;
    const signal = host.ports.cancel;
    const trail = [];
    let cancelledAt = null;
    const cancel = Object.freeze({
      isCancelled: () => {
        const answered = signal.isCancelled();
        if (cancelledAt === null && !answered && aimed(new Error().stack)) {
          cancelledAt = -1;
          queueMicrotask(() => { cancelledAt = trail.length; host.cancel(); });
        }
        return answered;
      },
      subscribe: (fn) => signal.subscribe(fn),
    });
    const { answer } = await runInNode(answering, app, {
      diagnostics: 'full',
      ports: (ports) => ({ ...ports, cancel, staging: watchedStaging(ports.staging, trail, () => {}) }),
    });
    assert.ok(cancelledAt !== null && cancelledAt >= 0, `the ${step} check was reached`);
    assertCancelledRead({ answer, host, after: trail.slice(cancelledAt).map((call) => call.split(' ')[0]) });
  });
}