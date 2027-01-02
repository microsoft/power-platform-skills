'use strict'; // @test area=build layer=unit kind=behaviour
// The default-view hold outlives the invocation (host/default-view-holds.js): a table whose enrichment left a view that may hold an
// unrecorded write is held in the workspace, so a LATER build neither enriches it again nor publishes it, and a later teardown stops,
// not ok, before it resets or deletes anything. Each invocation below gets a fresh barrier, as a new CLI run does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { enrichTableDefaultViews } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-enrich-step.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { defaultViewHolds, holdPersistedDefaultViews, readDefaultViewHolds } = require('../../../../../../plugins/model-apps/scripts/host/default-view-holds.js');
const { runTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { markGuardedDeletes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');

const ENV = 'https://contoso.crm.dynamics.com';
const VIEW = '00000000-0000-4000-8000-0000000000a1';
const lost = Object.defineProperty({ id: VIEW, type: 'view', saved: false }, 'pushFacts', { value: Object.freeze({ type: 'view', id: VIEW, outcome: 'unknown', resend: 'never' }) });

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-hold-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function enrichRun(barrier, holds) {
  return {
    authorViewIds: [], barrier, defer: false, typed: true, holds, recordOwed: () => {}, marked: (e) => e, managed: null,
    publishOne: async () => {}, requireSuccessfulPush: () => {},
  };
}

test('a view left unsettled holds its table in the workspace: the next invocation neither enriches nor publishes it, and another environment is not held', async (t) => {
  const workspaceDir = workspace(t);
  const first = createPublicationBarrier();
  const sdk = { enrichDefaultViews: async () => ({ updated: [], results: [lost], pendingPublish: [] }) };
  await enrichTableDefaultViews(sdk, 'account', [], enrichRun(first, defaultViewHolds({ workspaceDir, environment: ENV, apply: true })));
  assert.deepEqual(readDefaultViewHolds(workspaceDir, ENV), { account: [VIEW] });

  const second = holdPersistedDefaultViews(createPublicationBarrier(), { workspaceDir, environment: ENV });
  let sent = 0;
  const again = { enrichDefaultViews: async () => { sent += 1; return { updated: [], results: [], pendingPublish: [] }; } };
  assert.deepEqual(await enrichTableDefaultViews(again, 'account', [], enrichRun(second, null)), []);
  assert.equal(sent, 0, 'the held table is not enriched again');
  assert.equal(second.allow('account', 'publish account'), false, 'nor published');
  assert.match(second.withheld()[0].blockedBy[0], new RegExp(`view ${VIEW} may hold a write the workspace did not record`));

  const elsewhere = holdPersistedDefaultViews(createPublicationBarrier(), { workspaceDir, environment: 'https://fabrikam.crm.dynamics.com' });
  assert.equal(elsewhere.allow('account', 'publish account'), true);
});

test('a default view saved again after a conflict holds its table in the same way: by its answer, by a thrown one, and when only the workspace missed it', async (t) => {
  const facts = (more) => ({ value: Object.freeze({ type: 'view', id: VIEW, resend: 'never', ...more }) });
  const unrecorded = Object.defineProperty({ id: VIEW, type: 'view', saved: true }, 'pushFacts', facts({ outcome: 'saved', local: { kind: 'notRecorded' } }));
  const thrown = Object.defineProperty(new Error('no answer'), 'pushFacts', facts({ outcome: 'unknown' }));
  for (const [answer, stops] of [[async () => lost, false], [async () => unrecorded, false], [async () => { throw thrown; }, true]]) {
    for (const defer of [false, true]) {
      const workspaceDir = workspace(t);
      const barrier = createPublicationBarrier();
      const [sent, settled] = [[], []];
      const sdk = {
        fetchArtifact: async () => ({}), getArtifact: async () => ({ columns: [] }), updateElement: async () => ({}), diffArtifact: async () => ({ changes: [{ pointer: '/columns/0' }] }),
        pushArtifact: async () => { sent.push('push'); return answer(); }, enrichDefaultViews: async () => { sent.push('enrich'); return { updated: [], results: [], pendingPublish: [] }; },
      };
      const conflicts = { heldViews: () => [], waitingViews: () => [VIEW], defaultView: () => ({ isRefused: () => false, check: async () => {}, settled: () => settled.push(VIEW), gone: () => {} }), takeView: async () => false, takeViewCopy: async () => false, isUnpublished: () => false, sentOf: () => null };
      const run = { ...enrichRun(barrier, defaultViewHolds({ workspaceDir, environment: ENV, apply: true })), defer, conflicts, publishOne: async () => sent.push('publish') };
      const outcome = enrichTableDefaultViews(sdk, 'account', [], run);
      if (stops) await assert.rejects(outcome, new RegExp(`view ${VIEW} may hold a write the workspace did not record`)); else await outcome;
      assert.deepEqual(readDefaultViewHolds(workspaceDir, ENV), { account: [VIEW] });
      assert.equal(barrier.allow('account', 'publish account'), false);
      assert.deepEqual([sent, settled], [['push'], []], 'sent once, nothing published, and the conflict still waits');
    }
  }
});

test('an edit that the fetch kept in the copy of a waiting view is written down before the columns are replaced, and stops the save', async () => {
  const { createSaveConflicts } = require('../../../../../../plugins/model-apps/engine/features/app/save-conflict.js');
  // The server's row is the one this copy was read from, so the fetch keeps the copy with the width somebody gave the column: 475.
  const view = (width) => ({ id: VIEW, entityLogicalName: 'account', description: 'Theirs.', columns: [{ name: 'name', width }] });
  const server = view(300);
  let copy = view(475);
  const files = new Map([['first', JSON.stringify({ version: 1, environment: ENV, type: 'view', id: VIEW, about: { table: 'account' }, base: { ...view(100), description: '' }, local: { ...view(300), description: '' } })]]);
  const store = {
    list: () => [...files].map(([name, text]) => ({ name, type: 'view', id: VIEW, text })), add: (type, id, text) => { files.set('second', text); return 'second'; },
    remove: (name) => files.delete(name), fileOf: (name) => name, header: () => ({ version: 1 }), displaced: () => [], moveAway: () => { copy = null; return null; },
  };
  const conflicts = createSaveConflicts(store, { environment: ENV, sha256Hex: (text) => require('node:crypto').createHash('sha256').update(text).digest('hex') });
  const sent = [];
  const sdk = {
    fetchArtifact: async () => { copy ||= structuredClone(server); }, getArtifact: async () => structuredClone(copy), updateElement: async (type, id, pointer, value) => { copy.columns = structuredClone(value); },
    diffArtifact: async () => ({ changes: copy.columns[0].width === 300 ? [] : [{ pointer: '/columns/0/width', type: 'modified', oldValue: 300, newValue: copy.columns[0].width }] }),
    pushArtifact: async () => { sent.push(copy.columns[0].width); return { saved: true }; }, enrichDefaultViews: async () => ({ updated: [], results: [], pendingPublish: [] }),
  };
  const run = { ...enrichRun(createPublicationBarrier(), null), conflicts: { heldViews: () => [], waitingViews: () => [VIEW], defaultView: (id) => conflicts.guard(sdk, 'view', id, { key: 'default-view:account', label: () => 'The view', about: {} }), takeView: async () => false, takeViewCopy: (id) => conflicts.takeCopy(sdk, 'view', id, { table: 'account' }), isUnpublished: () => false, sentOf: () => null } };
  await assert.rejects(enrichTableDefaultViews(sdk, 'account', [{ name: 'name', width: 200 }], run), /the column name: width: 475 in the edit that was not saved/);
  assert.deepEqual([sent, files.size], [[], 2]);
});

test('a released hold takes what it was sent with it, and leaves the others as they are', (t) => {
  const workspaceDir = workspace(t);
  const OTHER = '00000000-0000-4000-8000-0000000000a2';
  const holds = defaultViewHolds({ workspaceDir, environment: ENV, apply: true });
  const sentOf = (id) => ({ name: id === VIEW ? 'Active' : 'Inactive' });
  holds.record('account', [VIEW, OTHER], sentOf);
  holds.release('account', VIEW);
  assert.deepEqual(holds.held(), [{ logical: 'account', id: OTHER, sent: { name: 'Inactive' } }]);
  const file = path.join(workspaceDir, 'default-view-holds.json');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /0000000000a1/);
  // A later save of it that nobody heard is not compared with an earlier one.
  holds.record('account', [OTHER]);
  assert.equal(holds.held()[0].sent, null);
  holds.release('account', OTHER);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).holds, {});
});

test('a dry run records no hold', async (t) => {
  const workspaceDir = workspace(t);
  const sdk = { enrichDefaultViews: async () => ({ updated: [], results: [lost], pendingPublish: [] }) };
  await enrichTableDefaultViews(sdk, 'account', [], enrichRun(createPublicationBarrier(), defaultViewHolds({ workspaceDir, environment: ENV, apply: false })));
  assert.deepEqual(readDefaultViewHolds(workspaceDir, ENV), {});
});

test('a later teardown over a held workspace stops, not ok, before it resets, publishes or deletes anything', async (t) => {
  const workspaceDir = workspace(t);
  defaultViewHolds({ workspaceDir, environment: ENV, apply: true }).record('cnt_child', [VIEW]);
  const calls = [];
  const sdk = {
    resolveArtifact: async (kind, identity) => (kind === 'solution' ? [{ id: 'sol-1', name: identity.uniqueName }] : []),
    enrichDefaultViews: async (logical) => { calls.push(`reset ${logical}`); return { updated: [], results: [], pendingPublish: [] }; },
    publishArtifact: async (type, id) => { calls.push(`publish ${id}`); return { type, id, shipped: true }; },
    publishArtifacts: async (targets) => targets.map(({ type, id }) => { calls.push(`publish ${id}`); return { type, id, shipped: true }; }),
    deleteRelationship: async (name) => { calls.push(`delete ${name}`); },
    deleteTable: async (name) => { calls.push(`delete ${name}`); },
    deleteSolution: async () => { calls.push('delete solution'); },
  };
  markGuardedDeletes(sdk, true);
  const spec = {
    solution: { uniqueName: 'ContosoHold', publisherPrefix: 'cnt' },
    entities: ['cnt_parent', 'cnt_child'].map((s) => ({ schemaName: s, primaryAttribute: { schemaName: 'cnt_name' }, columns: [] })),
    relationships: [{ type: 'OneToMany', referenced: 'cnt_parent', referencing: 'cnt_child', lookup: { schemaName: 'cnt_ParentId' } }],
  };
  const warned = [];
  const result = await runTeardown(spec, { apply: true, env: ENV, workspaceDir }, { sdk, emit: () => {}, warn: (m) => warned.push(m) });
  assert.equal(result.ok, false);
  assert.deepEqual(result.survivors.map((r) => [r.id, r.cause]), [[VIEW, 'write-unrecorded']]);
  assert.deepEqual(calls, [], 'nothing reset, published or deleted');
  // The maker reads what settles it: a build, never an edit of the file.
  const words = `default-view reset of cnt_child was not started: the teardown stopped before its first step because view ${VIEW} may hold a write the workspace did not record. Build the app again first: that build reads the view and settles this, or says what it needs. Then run the teardown again`;
  assert.deepEqual([warned, result.warnings], [[words], [words]]);
});

// The engine route's own tests build against a loopback server (`http://127.0.0.1:<port>`), which no workspace record can be keyed by
// (page-ownership-records.js environmentFingerprint refuses any origin that is not HTTPS). A workspace with no hold file holds nothing
// whatever the environment is, so it is answered without the key; once a hold is kept, the key is required as before.
test('a workspace with no hold file holds nothing for any environment; once one is kept, only an HTTPS origin can read it', async (t) => {
  const workspaceDir = workspace(t);
  const loopback = 'http://127.0.0.1:1';
  assert.deepEqual(readDefaultViewHolds(workspaceDir, loopback), {});
  assert.deepEqual(readDefaultViewHolds(path.join(workspaceDir, 'absent'), loopback), {});
  defaultViewHolds({ workspaceDir, environment: ENV, apply: true }).record('account', [VIEW]);
  assert.throws(() => readDefaultViewHolds(workspaceDir, loopback), /HTTPS environment origin/);
});

test('a table whose held views were all released by hand (an empty list) neither stops the teardown nor warns', (t) => {
  const { stopHeldTeardown } = require('../../../../../../plugins/model-apps/scripts/host/default-view-holds.js');
  const workspaceDir = workspace(t);
  defaultViewHolds({ workspaceDir, environment: ENV, apply: true }).record('cnt_child', [VIEW]);
  defaultViewHolds({ workspaceDir, environment: ENV, apply: true }).record('cnt_other', []);
  const stopped = [];
  const warned = [];
  stopHeldTeardown({ stop: (entries) => stopped.push(...entries.map((e) => e.id)) }, { workspaceDir, environment: ENV }, { warn: (m) => warned.push(m) });
  assert.deepEqual(stopped, [VIEW]);
  assert.deepEqual(warned.map((m) => m.split(' was not started')[0]), ['default-view reset of cnt_child']);
});
