'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/read/staging-publish.js: the engine's side of a staging session — bounds counted before a write is handed over, the commit
// dispatched once and judged against the steps due, and what it says kept across a cancellation. Each case is judged by what the
// maker's folder shows (the memory host's published state), not only by the publication answered.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { createCancelController } = require('../../../../../plugins/model-apps/engine/ports/cancel.js');
const { takeStaging } = require('../../../../../plugins/model-apps/engine/ports/staging.js');
const { openStagingPublish, stagingPublish, failureOutcome } = require('../../../../../plugins/model-apps/engine/read/staging-publish.js');

const bytesOf = (text) => new TextEncoder().encode(text);
const LIMITS = Object.freeze({ maxEntries: 10, maxTotalBytes: 1000 });

async function memoryPublish({ limits } = {}) {
  const host = createMemoryHost({ staging: limits ? { limits } : {} });
  const publisher = await openStagingPublish(takeStaging(host.ports.staging).port);
  const shows = () => {
    const state = host.stagingState();
    return { spec: state.spec, tree: Object.keys(state.tree).length ? state.tree : null, baseline: state.baseline, unpublished: state.unpublished };
  };
  return { host, publisher, shows };
}

// A session whose commit answers what the case says, and that records what it was asked.
function fakeSession(commit) {
  const calls = [];
  return {
    calls,
    session: {
      write: async (key) => { calls.push(`write ${key}`); },
      read: async () => null,
      commit: async () => { calls.push('commit'); return commit(); },
      abort: async () => { calls.push('abort'); },
    },
  };
}

test('staging-publish: a publish commits once, answers what the commit acknowledged, and aborts only the unpublished rest', async () => {
  const { host, publisher, shows } = await memoryPublish();
  await publisher.write('pages/p1/page.tsx', bytesOf('page'));
  await publisher.write('app-spec.json', bytesOf('new'));
  assert.deepEqual(await publisher.publish(), { state: 'published', baseline: 'written' });
  assert.deepEqual(shows(), { spec: 'new', tree: { 'pages/p1/page.tsx': 'page' }, baseline: 'new', unpublished: 0 });
  await assert.rejects(publisher.publish(), TypeError, 'never twice');
  await assert.rejects(publisher.write('pages/p2/page.tsx', bytesOf('late')), TypeError);
  await publisher.abort();
  assert.deepEqual(publisher.publication(), { state: 'published', baseline: 'written' });
  assert.equal(failureOutcome(publisher.publication()), 'unknown', 'a published read never says it changed nothing');
  assert.deepEqual(host.takeMisuse(), []);
});

test('staging-publish: an uncertain or refused commit is reported as the host acknowledged it, and is never retried', async () => {
  for (const [inject, expected, visible] of [
    [{ at: 'tree', took: true }, { state: 'partial', confirmed: 'checks', unknown: 'tree' }, { tree: { 'pages/p1/page.tsx': 'page' }, spec: null }],
    [{ at: 'checks' }, { state: 'none', dispatched: true }, { tree: null, spec: null }],
  ]) {
    const { host, publisher, shows } = await memoryPublish();
    await publisher.write('pages/p1/page.tsx', bytesOf('page'));
    await publisher.write('app-spec.json', bytesOf('new'));
    host.inject('staging.commit', inject);
    assert.deepEqual(await publisher.publish(), expected);
    const now = shows();
    assert.deepEqual({ tree: now.tree, spec: now.spec }, visible);
    assert.equal(now.unpublished, 0);
    assert.equal(failureOutcome(publisher.publication()), expected.state === 'none' ? 'nothing' : 'unknown');
    assert.deepEqual(host.takeMisuse(), []);
  }
});

test('staging-publish: a commit that throws, or answers what the contract does not define, leaves the publication unknown', async () => {
  const answers = [
    () => { throw new Error('the host went away'); },
    () => undefined,
    () => ({ kind: 'published' }),
    () => ({ kind: 'done' }),
    // A step that was not due: no page was staged, so no tree could have been confirmed or be unknown.
    () => ({ kind: 'uncertain', confirmed: 'checks', unknown: 'tree' }),
    () => ({ kind: 'uncertain', confirmed: 'tree', unknown: 'spec' }),
  ];
  for (const answer of answers) {
    const { calls, session } = fakeSession(answer);
    const publisher = stagingPublish(session, LIMITS);
    await publisher.write('app-spec.json', bytesOf('new'));
    assert.deepEqual(await publisher.publish(), { state: 'unknown' });
    assert.equal(failureOutcome(publisher.publication()), 'unknown');
    await new Promise(setImmediate);
    assert.deepEqual(calls, ['write app-spec.json', 'commit', 'abort'], 'committed once, then aborted');
  }
});

test('staging-publish: a cancellation before the commit publishes nothing; one during the wait leaves it unknown; one after changes nothing', async () => {
  {
    const { publisher, shows } = await memoryPublish();
    await publisher.write('app-spec.json', bytesOf('new'));
    const { signal, cancel } = createCancelController();
    cancel();
    assert.deepEqual(await publisher.publish({ cancel: signal }), { state: 'none', dispatched: false });
    assert.deepEqual(shows(), { spec: null, tree: null, baseline: null, unpublished: 0 });
    assert.equal(failureOutcome(publisher.publication()), 'nothing');
  }
  {
    let answer;
    const { calls, session } = fakeSession(() => new Promise((resolve) => { answer = resolve; }));
    const publisher = stagingPublish(session, LIMITS);
    await publisher.write('app-spec.json', bytesOf('new'));
    const { signal, cancel } = createCancelController();
    const publishing = publisher.publish({ cancel: signal });
    await new Promise(setImmediate);
    assert.deepEqual(publisher.publication(), { state: 'unknown' }, 'unknown from the moment it is dispatched');
    await publisher.abort();
    assert.deepEqual(calls, ['write app-spec.json', 'commit'], 'never aborted while the commit is in flight');
    cancel();
    assert.deepEqual(await publishing, { state: 'unknown' });
    answer({ kind: 'refused' });
    await new Promise(setImmediate);
    assert.deepEqual(publisher.publication(), { state: 'unknown' }, 'a late answer changes nothing reported');
    assert.deepEqual(calls, ['write app-spec.json', 'commit', 'abort'], 'aborted once the commit settled');
  }
  {
    const { publisher } = await memoryPublish();
    await publisher.write('app-spec.json', bytesOf('new'));
    const { signal, cancel } = createCancelController();
    assert.deepEqual(await publisher.publish({ cancel: signal }), { state: 'published', baseline: 'written' });
    cancel();
    assert.deepEqual(publisher.publication(), { state: 'published', baseline: 'written' });
  }
});

test('staging-publish: a write past the declared bounds aborts the session before it is handed over', async () => {
  const { host, publisher, shows } = await memoryPublish({ limits: { maxEntries: 2, maxTotalBytes: 10 } });
  await publisher.write('pages/p1/page.tsx', bytesOf('aaaa'));
  await publisher.write('pages/p1/page.tsx', bytesOf('aaaaaaaa'));
  await assert.rejects(publisher.write('app-spec.json', bytesOf('xyz')), (e) => e.code === 'STAGING_OVER_LIMIT' && e.bound === 'maxTotalBytes');
  assert.equal(shows().unpublished, 0, 'aborted');
  await assert.rejects(publisher.publish(), TypeError);
  assert.equal(failureOutcome(publisher.publication()), 'nothing');
  assert.deepEqual(host.takeMisuse(), [], 'the host was never handed a write past its bounds');
});

test('staging-publish: publish waits for every write handed over; one that failed publishes nothing', async () => {
  let release;
  const calls = [];
  const session = {
    write: (key) => { calls.push(`write ${key}`); return key === 'pages/p1/page.tsx' ? new Promise((_, reject) => { release = reject; }) : Promise.resolve(); },
    read: async () => null,
    commit: async () => { calls.push('commit'); return { kind: 'published', baseline: 'written' }; },
    abort: async () => { calls.push('abort'); },
  };
  const publisher = stagingPublish(session, LIMITS);
  const slow = publisher.write('pages/p1/page.tsx', bytesOf('page'));
  await publisher.write('app-spec.json', bytesOf('new'));
  const publishing = publisher.publish();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['write pages/p1/page.tsx', 'write app-spec.json'], 'no commit while a write is in flight');
  release(new Error('disk full'));
  await assert.rejects(slow);
  assert.deepEqual(await publishing, { state: 'none', dispatched: false });
  assert.deepEqual(calls, ['write pages/p1/page.tsx', 'write app-spec.json', 'abort']);
});

// A held session call: begin is logged when it is handed over, end when it settles; `settle()` lets it settle.
function heldSession() {
  const calls = [];
  const held = [];
  const hold = (call, key, value) => new Promise((resolve) => {
    calls.push(`begin-${call} ${key}`);
    held.push(() => { calls.push(`end-${call} ${key}`); resolve(value); });
  });
  return {
    calls,
    settle: () => held.splice(0).forEach((end) => end()),
    session: {
      write: (key) => hold('write', key, undefined),
      read: (key) => hold('read', key, null),
      commit: async () => { calls.push('commit'); return { kind: 'published', baseline: 'written' }; },
      abort: async () => { calls.push('abort'); },
    },
  };
}

test('staging-publish: an abort, or a write past the bounds, waits for every write and read already handed over before the session is aborted', async () => {
  for (const ending of ['abort', 'over-limit']) {
    const { calls, settle, session } = heldSession();
    const publisher = stagingPublish(session, { maxEntries: 1, maxTotalBytes: 1000 });
    const writing = publisher.write('pages/p1/page.tsx', bytesOf('page'));
    const reading = publisher.read('pages/p1/page.tsx');
    const ended = ending === 'abort'
      ? publisher.abort()
      : assert.rejects(publisher.write('app-spec.json', bytesOf('x')), (e) => e.code === 'STAGING_OVER_LIMIT');
    await new Promise(setImmediate);
    assert.ok(!calls.includes('abort'), `${ending}: not while a write or read is in flight (${calls.join(', ')})`);
    settle();
    await Promise.all([writing, reading, ended]);
    assert.deepEqual(calls.filter((c) => c === 'abort'), ['abort'], ending);
    assert.ok(calls.indexOf('abort') > calls.lastIndexOf(calls.find((c) => c.startsWith('end-'))), `${ending}: ${calls.join(', ')}`);
    assert.deepEqual(calls.filter((c) => !c.startsWith('end-') && c !== 'abort').length, calls.filter((c) => c.startsWith('end-')).length, `${ending}: every call handed over settled (${calls.join(', ')})`);
    await assert.rejects(publisher.write('app-spec.json', bytesOf('x')), TypeError, 'nothing is handed over after it ended');
    await assert.rejects(publisher.read('app-spec.json'), TypeError);
  }
});

test('staging-publish: a key the contract does not define, a publish with no spec, or a session that is not one is the caller\'s defect', async () => {
  const { session } = fakeSession(() => ({ kind: 'refused' }));
  const publisher = stagingPublish(session, LIMITS);
  await assert.rejects(publisher.write('notes.txt', bytesOf('x')), TypeError);
  await assert.rejects(publisher.publish(), /no spec staged/);
  await assert.rejects(openStagingPublish({ open: async () => ({}), limits: LIMITS }), TypeError);
});
