'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard's managed settle on the engine route (dashboard-reconcile.js settleDeclaredDashboard): it runs on the bound
// runner of the workspace scope the build opened over its lease's coordinator (engine/build/managed-lifecycle.js), so the attempt is
// marked, windowed, committed and ended on the dispatch of the workspace that scope registered last — its source, or its isolate
// once the preflight activated one. It hands the runner no owner, send observer or barrier of its own: the run's barrier, as the
// build handed it, is the one its holds are released on. Without a coordinator (today's route) the scope has no runner.
// The REAL runManagedFeature runs over the REAL lease publication, build dispatch and binding store on a write root over the memory
// host; only the dashboard's resolve / plan / apply / prove, its membership and its source-copy check are replaced (`apply` sends
// one change through the run's view), since what is pinned here is which runner, selection and keys the dashboard's settle hands
// the attempt, not what it writes.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { settleDeclaredDashboard, dashboardKey } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-reconcile.js');
const { withDashboardWorkspaceScope, runnerOf } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
const { lease: leaseOf, parts, halt, errorOf, codesOf, H, ID, APP, FP, SOURCE } = require('../helpers/bound-runner-lease.js');

const DASH = Object.freeze({ name: 'Ops', key: 'ops', reconcile: 'declared', description: 'Daily', tiles: [{ key: 'map', type: 'iframe', url: 'https://contoso.example/map', name: 'Map' }] });
const KEY = dashboardKey(DASH);
const FORM = ['form', 'account/main', '11111111-1111-4111-8111-111111111111'];
const ORDER = ['markSending', 'window', 'apply', 'noteAttemptDispatch', 'POST 204', 'prove', 'noteSaved', 'owner.commit', 'commitGroup', 'owner.endCommitted', 'release'];
// A made isolate for the scope's activation (dashboard-recovery-workspace.js deps.makerSdk).
const makerSdk = (made) => ({ createMakerSdk: () => made, createNodeWorkspaceStorage: () => ({}) });

// One lease (helpers/bound-runner-lease.js) with the dashboard's settle as the build's dashboards phase calls it, inside the scope
// opened over the lease's coordinator.
const lease = (body) => leaseOf((h) => {
  const { lc, drive, store, runBarrier } = h;
  const settle = (extra = {}, made = Object.freeze({ initWorkspace: async () => undefined })) => withDashboardWorkspaceScope(
    { sourceSdk: SOURCE, coordinator: lc.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' }), deps: { makerSdk: makerSdk(made) } },
    (workspaceScope) => { drive.scope = workspaceScope; return settleDeclaredDashboard({
      dashboard: DASH, catalog: { identityFor() { throw new Error('not in the catalog'); } }, sdk: SOURCE, workspaceScope, store, barrier: runBarrier, halt,
      ensureMembership: async () => undefined, approvals: {}, ctx: { appUniqueName: APP, environmentFingerprint: FP }, ...extra,
    }).then((out) => ({ out, workspaceScope })); },
  );
  return body({ ...h, settle });
});

test('on the engine route a dashboard settles on its scope\'s bound runner: marked, windowed, committed and ended on the source\'s selection, released on the run\'s barrier', async () => {
  await lease(async ({ settle, trace, takes, seen, attempts, store, runBarrier }) => {
    const { out } = await settle();
    assert.equal(out.key, KEY);
    assert.ok(out.committedGroup, 'committed');
    assert.deepEqual(trace, ORDER);
    assert.equal(takes.length, 1, 'one owner: the source selection\'s');
    assert.deepEqual(attempts, ['POST']);
    // What the dashboard handed the runner: none of the build's own keys, the latched store, and the run's barrier itself.
    const [args] = seen;
    assert.equal(args.family, 'dashboard');
    assert.equal(Object.getPrototypeOf(args.store), store, 'the latched store, behind the invocation\'s keyed claim and saved note');
    assert.equal(args.barrier, runBarrier, 'the barrier the build handed, never one of its own');
    assert.equal(Object.hasOwn(args, 'sendObserver'), false);
  });
});

test('a scope whose preflight activated an isolate counts the attempt on the isolate\'s selection, never the source it replaced', async () => {
  await lease(async ({ settle, drive, trace, takes, lp }) => {
    let sourceSel = null;
    // Inside the attempt's preflight, as the dashboard's own preflight activates one for a retained create draft.
    drive.beforePreflight = async () => { sourceSel = drive.scope.selection; await drive.scope.activateIsolated({ id: ID, draftSha256: H('9') }); };
    const { out, workspaceScope } = await settle();
    assert.ok(out.committedGroup);
    assert.equal(takes.length, 1);
    assert.notEqual(takes[0], sourceSel);
    assert.equal(takes[0], workspaceScope.selection);
    assert.throws(() => lp.publication(sourceSel), { code: TERMINAL_CODES.REFUSED }, 'the source, replaced, is revoked');
    assert.throws(() => lp.publication(takes[0]), { code: TERMINAL_CODES.REFUSED }, 'and the scope closed what it registered');
    assert.deepEqual(trace, ORDER);
  });
});

test('an engine settle handed a send observer of its own is refused before anything is marked or sent', async () => {
  await lease(async ({ settle, trace, takes, attempts, seen }) => {
    const err = await errorOf(settle({ sendObserver: Object.freeze({ installed: true }) }));
    assert.ok(err);
    assert.ok(codesOf(err).includes(TERMINAL_CODES.REFUSED), `refused: ${codesOf(err)}`);
    assert.deepEqual([trace, takes, attempts, seen], [[], [], [], []]);
  });
});

test('a scope opened without a coordinator, or a scope-like object a caller made, has no runner', async () => {
  let plain;
  await withDashboardWorkspaceScope({ sourceSdk: SOURCE }, async (scope) => { plain = scope; });
  assert.equal(runnerOf(plain), undefined);
  assert.equal(runnerOf({ runFeature: () => null }), undefined);
  assert.equal(runnerOf(null), undefined);
});

// Two dispatches over one store: the base workspace's selection (a form's settle) and a dashboard scope's selection over the same
// provision SDK are two selections, each with its own owner, token and epoch. The build settles them one after another, so their
// windows do not overlap there; a window left trailing by a failed commit is the one way a later attempt's sends meet it. Forced to
// overlap here (the form's send leaves while the dashboard's window is open, the dashboard's while the form's still trails), every
// send is counted on each attempt whose window was open or trailing, never on none, and each window ends only after its own commit.
test('a base selection and a dashboard scope\'s selection over the same SDK: overlapping attempts keep their own epochs, and no send goes uncounted', async () => {
  await lease(async ({ lc, settle, drive, trace, takes, store, post, tokens }) => {
    let releaseForm;
    const formMayPost = new Promise((r) => { releaseForm = r; });
    let dashboardOpen;
    const dashboardWindowOpen = new Promise((r) => { dashboardOpen = r; });
    const formParts = parts(trace, async () => { const w = await Promise.race([dashboardWindowOpen.then(() => 'open'), new Promise((r) => setTimeout(() => r('timeout'), 500))]); trace.push('form-waited:' + w); const s = await post(); releaseForm(); return s; }, FORM, { tag: 'form:' });
    drive.parts = (args) => {
      const p = parts(trace, async () => { dashboardOpen(); const w = await Promise.race([formMayPost.then(() => 'posted'), new Promise((r) => setTimeout(() => r('timeout'), 1000))]); trace.push('dash-waited:' + w); return post(); }, [args.family, args.key, ID], { tag: 'dash:' });
      return p;
    };
    const runForm = lc.managed('provision');
    const form = runForm({ phase: 'forms', family: 'form', key: FORM[1], knownScopes: [{ type: 'table', table: 'account' }], knownIds: [FORM[2]], halt, preflight: async () => undefined, ...formParts });
    const [f, d] = await Promise.all([errorOf(form), errorOf(settle())]);
    assert.deepEqual([f, d], [null, null]);
    // The two attempts did overlap: the form's send left while the dashboard's window was open, before the dashboard's own.
    assert.ok(trace.includes('form-waited:open') && trace.includes('dash-waited:posted'), trace.join(', '));
    assert.equal(takes.length, 2, 'one owner per selection');
    assert.notEqual(takes[0], takes[1]);
    const dash = store.readGroup('dashboard', KEY).committed;
    const formGroup = store.readGroup('form', FORM[1]).committed;
    assert.ok(dash && formGroup);
    const [formMark, dashMark] = tokens.filter((t) => t.startsWith('markSending:'));
    const tokenOf = (mark) => mark.slice('markSending:'.length, mark.indexOf('@'));
    assert.notEqual(tokenOf(formMark), tokenOf(dashMark), 'two attempts, two tokens');
    assert.deepEqual([formMark, dashMark].map((m) => m.slice(m.indexOf('@'))), ['@1', '@1'], 'each attempt\'s epoch is its own');
    // Both sends left over the one connection the two selections share, while both windows were open or trailing: each is
    // counted on BOTH attempts, never on neither. Counting a send on an attempt that did not make it is the safe direction (a
    // later run proves that attempt rather than continuing it as unsent); a send counted on no attempt would be re-sent.
    const notes = tokens.filter((t) => t.startsWith('noteAttemptDispatch:'));
    assert.deepEqual(notes.map((n) => n.slice(n.indexOf(':') + 1)).sort(), [tokenOf(formMark), tokenOf(formMark), tokenOf(dashMark), tokenOf(dashMark)].sort());
    assert.ok(trace.indexOf('form:POST 204') < trace.indexOf('dash:POST 204'));
    // Each window ended only after its own commit.
    assert.deepEqual(trace.filter((t) => ['owner.commit', 'commitGroup', 'owner.endCommitted'].includes(t)), ['owner.commit', 'commitGroup', 'owner.endCommitted', 'owner.commit', 'commitGroup', 'owner.endCommitted']);
  });
});
