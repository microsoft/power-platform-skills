'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/teardown.js: the one runner every clean-up step of the SDK sessions goes through. Whatever a step does — throw,
// reject, answer anything but nothing (synchronously or as what a native promise fulfils with: a thenable, a Proxy, an object
// with throwing accessors), fail in its own `after` — it becomes ONE named entry in the report, its `after` learns it is not known
// to have done its work, and every other step still runs exactly once. The runner reads nothing off a step's answer: no `then`
// is called, no accessor or trap runs once the answer is in.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runTeardown } = require('../../../../../plugins/model-apps/engine/support/teardown.js');

const failure = (code) => Object.assign(new Error('the host failed'), { code });
const allThrow = () => { throw new Error('this cannot be read'); };
const unreadable = () => new Proxy({}, { get: allThrow, getOwnPropertyDescriptor: allThrow, getPrototypeOf: allThrow, has: allThrow, ownKeys: allThrow });
// A Proxy every trap of which throws — and counts — once `armed`: armed only after a native promise has been fulfilled with it (the
// promise reads its `then` once, while it still answers), so any trap that runs later is the runner reading the fulfilled value.
const TRAPS = ['get', 'set', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf', 'defineProperty', 'deleteProperty', 'isExtensible', 'preventExtensions', 'setPrototypeOf', 'apply', 'construct'];
function armedProxy(seen) {
  let armed = false;
  const handler = Object.fromEntries(TRAPS.map((trap) => [trap, (...args) => {
    if (!armed) return Reflect[trap](...args);
    seen.reads += 1;
    throw new Error('this cannot be read');
  }]));
  const fulfilled = Promise.resolve(new Proxy(function target() {}, handler));
  armed = true;
  return fulfilled;
}
// Native promises fulfilled with what cannot be read: each read only once, by the promise's own resolution, before it settles.
const FULFILLED = {
  'is fulfilled with an object whose then getter throws': (seen) => {
    let reads = 0;
    return Promise.resolve({ get then() { reads += 1; if (reads === 1) return undefined; seen.reads += 1; throw new Error('no'); } });
  },
  'is fulfilled with a Proxy that throws on any trap': (seen) => armedProxy(seen),
  'is fulfilled with a revoked Proxy': () => { const { proxy, revoke } = Proxy.revocable({}, {}); const p = Promise.resolve(proxy); revoke(); return p; },
  'is fulfilled with throwing accessors': (seen) => Promise.resolve({ get kind() { seen.reads += 1; throw new Error('no'); }, get length() { seen.reads += 1; throw new Error('no'); } }),
  'is fulfilled with an ordinary value': () => Promise.resolve([]),
};

// Each mode: what the failing step does, and the code its entry carries (the failure's own, else the step's).
const MODES = {
  throws: { run: () => { throw failure('HOST_THREW'); }, code: 'HOST_THREW' },
  rejects: { run: () => Promise.reject(failure('HOST_REJECTED')), code: 'HOST_REJECTED' },
  'rejects with an unreadable failure': { run: () => Promise.reject(new Proxy(new Error('x'), { get: allThrow })), code: 'STEP_FAILED' },
  'answers an unreadable object': { run: () => unreadable(), code: 'STEP_FAILED' },
  'answers a thenable': { run: (seen) => ({ then() { seen.thens += 1; } }), code: 'STEP_FAILED' },
  'answers a promise with its own then': {
    run: (seen) => Object.assign(Promise.resolve(), { then() { seen.thens += 1; } }),
    code: 'STEP_FAILED',
  },
  'answers an object with a throwing getter': { run: () => ({ get done() { throw new Error('no'); } }), code: 'STEP_FAILED' },
  'answers an ordinary value': { run: () => [], code: 'STEP_FAILED' },
  ...Object.fromEntries(Object.entries(FULFILLED).map(([mode, run]) => [`answers a promise that ${mode}`, { run, code: 'STEP_FAILED' }])),
  'its after throws': { run: () => undefined, after: () => { throw failure('AFTER_FAILED'); }, code: 'AFTER_FAILED' },
};
const NAMES = ['a.close', 'b.dispose', 'c.release', 'd.unsubscribe'];

for (const [mode, how] of Object.entries(MODES)) {
  test(`a step that ${mode} is one named entry; every other step runs exactly once, in order`, async () => {
    for (const failing of NAMES) {
      for (const wait of [true, false]) {
        const seen = { thens: 0, reads: 0 };
        const runs = [];
        const report = [];
        const oks = {};
        const steps = NAMES.map((name) => {
          const step = { family: 'app', name, code: 'STEP_FAILED', run: () => { runs.push(name); return Promise.resolve(); }, after: (ok) => { oks[name] = ok; } };
          if (!wait) step.wait = false;
          if (name !== failing) return step;
          return {
            ...step,
            run: () => { runs.push(name); return how.run(seen); },
            ...(how.after ? { after: how.after } : {}),
          };
        });
        const settled = runTeardown(steps, { report: (entry) => report.push(entry) });
        assert.ok(settled instanceof Promise);
        assert.equal(await settled, undefined, 'it never rejects');
        assert.deepEqual(runs, NAMES, `${mode} at ${failing}: each step once, in order`);
        assert.equal(report.length, 1, `${mode} at ${failing}: one entry`);
        assert.deepEqual([report[0].family, report[0].step, report[0].code], ['app', failing, how.code]);
        assert.equal(typeof report[0].because, 'string');
        assert.ok(Object.isFrozen(report[0]));
        assert.equal(seen.thens, 0, 'a host thenable is never assimilated');
        assert.equal(seen.reads, 0, `${mode} at ${failing}: nothing is read off a step's answer`);
        if (!how.after) assert.deepEqual(oks, Object.fromEntries(NAMES.map((name) => [name, name !== failing])), `${mode} at ${failing}: only the failed step is not known to have done its work`);
      }
    }
  });
}

test('a step runs once per `ran` set, a skipped step is not marked as run, and a throwing skip or report stops nothing', async () => {
  const ran = new Set();
  const runs = [];
  const report = [];
  let due = false;
  const steps = () => [
    { name: 'x', code: 'C', run: () => { runs.push('x'); } },
    { name: 'later', code: 'C', skip: () => !due, run: () => { runs.push('later'); } },
    { name: 'undecidable', code: 'C', skip: () => { throw new Error('cannot tell'); }, run: () => { runs.push('undecidable'); } },
    { name: 'routed', code: 'C', report: () => { throw new Error('the report is gone'); }, run: () => { throw new Error('x'); } },
    { name: 'y', code: 'C', run: () => { runs.push('y'); } },
  ];
  await runTeardown(steps(), { ran, report: (entry) => report.push(entry) });
  due = true;
  await runTeardown(steps(), { ran, report: (entry) => report.push(entry) });
  assert.deepEqual(runs, ['x', 'y', 'later']);
  assert.deepEqual(report.map((entry) => entry.step), ['undecidable', 'undecidable']);
});

test('steps whose results are not promises run synchronously in the caller\'s turn; `wait: false` lets the next start at once', async () => {
  const runs = [];
  let resolveFirst;
  const first = new Promise((resolve) => { resolveFirst = resolve; });
  let afterFirst = null;
  const settled = runTeardown([
    { name: 'first', code: 'C', wait: false, run: () => { runs.push('first'); return first; }, after: (ok) => { afterFirst = ok; } },
    { name: 'second', code: 'C', run: () => { runs.push('second'); } },
  ], { report: () => assert.fail('nothing failed') });
  assert.deepEqual(runs, ['first', 'second'], 'both ran before the caller\'s next line');
  let done = false;
  settled.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false, 'the runner settles only once the detached step has');
  resolveFirst();
  await settled;
  assert.equal(afterFirst, true);
});
