'use strict'; // @test area=build layer=unit kind=behaviour
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const flow = require('../../../../../../plugins/model-apps/scripts/host/changed-only-flow.js');
const snap = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');
const store = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { annotateContentHashes } = require('../../../../../../plugins/model-apps/scripts/host/content-hash.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { withAppBuildLease } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');

// A build that takes its own lease takes the workspace's lease first, at its start (host/app-operation-lease.js), so a test that holds the
// workspace lease to refuse a write INSIDE the run takes the build lease first and lends it to the run.
const underBuildLease = (dir, fn) => withAppBuildLease({ workspaceDir: dir, appUniqueName: appUniqueName(baseSpec()) }, fn);

const LIVE = { orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: 'app-1' };

function ws() { return fs.mkdtempSync(path.join(os.tmpdir(), 'chg-flow-')); }
function rm(d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best-effort */ } }

// A minimal spec whose single page's bytes come from an injected content store.
function baseSpec() {
  return {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'App', icon: 'i1' },
    appShell: { areas: [{ label: 'M', groups: [{ subAreas: [{ page: 'overview' }] }] }] },
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    views: [], charts: [{ entity: 'new_x', name: 'By Status', kind: 'bar' }], forms: [], commands: [], dashboards: [], webResources: [],
    pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }],
    ai: {}, sampleData: {},
  };
}
const readFor = (content) => (rel) => (rel === 'overview.tsx' ? content : null);
const annotate = (spec, content) => annotateContentHashes(spec, readFor(content));

// Seed an ELIGIBLE snapshot whose priorSpec is `prior` (an already-annotated spec).
function seedEligible(dir, prior, gen = 'g0') {
  const env = snap.makeEnvelope(LIVE, { generation: gen });
  env.priorSpec = prior;
  env.artifacts = { pages: { overview: { pageId: 'page-1', sourceSha: prior.pages[0].__contentSha, deployedSha: prior.pages[0].__contentSha } } };
  snap.markEligible(env);
  store.writeSnapshotAtomic(dir, env);
  return env;
}

// A buildModelApp stub that records the opts it was handed and returns a successful full-ish result. Includes
// verify:{ok:true} — the real buildModelApp runs a mandatory page verify for page-bearing/pages-phase applies,
// and the flow re-blesses only when it passes.
function stubBuild(record, result) {
  return async (spec, opts) => { record.push({ phases: opts.phases, changedOnly: opts.changedOnly }); return result || { ok: true, dryRun: false, created: { app: 'app-1', pages: { overview: 'page-1' } }, verify: { ok: true } }; };
}
function baseDeps(dir, overrides = {}) {
  return {
    log: () => {},
    buildModelApp: overrides.buildModelApp || stubBuild(overrides.record || []),
    buildDeps: {},
    readContent: overrides.readContent || readFor('v2'),
    resolveLiveIdentity: overrides.resolveLiveIdentity || (async () => LIVE),
    ...overrides,
  };
}

// ---- decideChangedOnly (pure) ----

test('decide: no snapshot -> full (establish baseline)', () => {
  const d = flow.decideChangedOnly({ annotatedSpec: annotate(baseSpec(), 'v1'), snapshot: null, live: LIVE });
  assert.strictEqual(d.decision, 'full');
  assert.match(d.reason, /no snapshot/);
});

test('decide: eligible snapshot + page-content-only edit -> fast', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v2');
  const d = flow.decideChangedOnly({ annotatedSpec: cur, snapshot: env, live: LIVE });
  assert.strictEqual(d.decision, 'fast');
  assert.deepStrictEqual(d.pageKeys, ['overview']);
});

test('decide: eligible snapshot + no change -> noop', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = seedFromPrior(prior);
  const d = flow.decideChangedOnly({ annotatedSpec: annotate(baseSpec(), 'v1'), snapshot: env, live: LIVE });
  assert.strictEqual(d.decision, 'noop');
});

test('decide: eligible snapshot + unsupported (chart) edit -> full', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v1');
  cur.charts[0].kind = 'pie'; // additive-skipped edit
  const d = flow.decideChangedOnly({ annotatedSpec: cur, snapshot: env, live: LIVE });
  assert.strictEqual(d.decision, 'full');
});

test('decide: fast shape that is NOT page (view append) -> full (unwired in v1)', () => {
  const prior = annotate(baseSpec(), 'v1');
  prior.views = [{ entity: 'new_x', name: 'Active', columns: ['new_name'] }];
  const env = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v1');
  cur.views = [{ entity: 'new_x', name: 'Active', columns: ['new_name', 'createdon'] }]; // pure append = fast shape
  const d = flow.decideChangedOnly({ annotatedSpec: cur, snapshot: env, live: LIVE });
  assert.strictEqual(d.decision, 'full', 'a view-append is a valid fast shape but not wired for a partial run in v1');
});

test('decide: identity mismatch -> full (gate blocks)', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v2');
  const d = flow.decideChangedOnly({ annotatedSpec: cur, snapshot: env, live: { ...LIVE, orgId: 'other-org' } });
  assert.strictEqual(d.decision, 'full');
  assert.match(d.reason, /orgId/);
});

test('decide: a distrust marker forces a full build, even on an eligible snapshot with nothing changed', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v1');
  assert.strictEqual(flow.decideChangedOnly({ annotatedSpec: cur, snapshot: env, live: LIVE }).decision, 'noop', 'control: nothing changed');
  const d = flow.decideChangedOnly({ annotatedSpec: cur, snapshot: env, live: LIVE, distrust: { names: ['apply-snapshot.distrust.x.json'], reason: 'snapshot lease unavailable (held)' } });
  assert.strictEqual(d.decision, 'full');
  assert.match(d.reason, /could not invalidate the snapshot \(snapshot lease unavailable \(held\)\)/);
});

test('decide: ineligible (debt-carrying) snapshot -> full even for a page edit', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = snap.makeEnvelope(LIVE, { generation: 'g' });
  env.priorSpec = prior;
  snap.addDebt(env, { artifactType: 'chart', identity: 'new_x|By Status', reason: 'chart-edit-not-convergent' });
  snap.markEligible(env); // stays ineligible with debt
  const d = flow.decideChangedOnly({ annotatedSpec: annotate(baseSpec(), 'v2'), snapshot: env, live: LIVE });
  assert.strictEqual(d.decision, 'full');
  // A debt-carrying snapshot always has eligible:false (invariant), so the gate reports "not eligible"
  // (the direct consequence of the debt) before the debt-specific branch — either way it blocks the fast path.
  assert.match(d.reason, /not eligible|debt/);
});

test('decide: eligible snapshot but app DELETED (live appId null) -> full, not a false noop', () => {
  const prior = annotate(baseSpec(), 'v1');
  const env = seedFromPrior(prior); // records appId app-1
  // Same spec (would be noop) but the live app is gone -> identity fails -> full build, never noop.
  const d = flow.decideChangedOnly({ annotatedSpec: annotate(baseSpec(), 'v1'), snapshot: env, live: { ...LIVE, appId: null } });
  assert.strictEqual(d.decision, 'full');
  assert.match(d.reason, /app not found live/);
});

// helper: build an eligible in-memory snapshot from a prior annotated spec (no disk)
function seedFromPrior(prior) {
  const env = snap.makeEnvelope(LIVE, { generation: 'g0' });
  env.priorSpec = prior;
  env.artifacts = { pages: { overview: { pageId: 'page-1', sourceSha: prior.pages[0].__contentSha, deployedSha: prior.pages[0].__contentSha } } };
  snap.markEligible(env);
  return env;
}

// ---- resolveLiveIdentity ----

test('resolveLiveIdentity: WhoAmI orgId + app discovery', async () => {
  const id = await flow.resolveLiveIdentity({
    envUrl: 'https://e', appUniqueName: 'new_app',
    whoAmI: async () => ({ status: 200, data: { OrganizationId: 'org-9' } }),
    sdk: { queryRecords: async () => [{ appmoduleid: 'app-9' }] },
  });
  assert.deepStrictEqual(id, { orgId: 'org-9', envUrl: 'https://e', appUniqueName: 'new_app', appId: 'app-9', appIdKnown: true });
});

test('resolveLiveIdentity: WhoAmI failure -> null (degrade to full build)', async () => {
  const id = await flow.resolveLiveIdentity({ envUrl: 'https://e', appUniqueName: 'a', whoAmI: async () => { throw new Error('401'); }, sdk: {} });
  assert.strictEqual(id, null);
});

test('resolveLiveIdentity: app not found -> appId null (tolerated; fresh baseline)', async () => {
  const id = await flow.resolveLiveIdentity({
    envUrl: 'https://e', appUniqueName: 'a',
    whoAmI: async () => ({ data: { OrganizationId: 'org-9' } }),
    sdk: { queryRecords: async () => [] },
  });
  assert.strictEqual(id.appId, null);
  assert.strictEqual(id.orgId, 'org-9');
  assert.strictEqual(id.appIdKnown, true, 'an empty result is a PROVEN absence, not an unreadable one');
});

// #587.4 — a FAILED app query used to collapse to the same `appId: null` as a proven absence, and
// that null is the single fact certifying a fresh (ELIGIBLE) changed-only baseline. So one transient
// error against a PRE-EXISTING app minted an eligible baseline for an additive build that may not
// have converged, and a later page edit rode the fast path on it.
test('resolveLiveIdentity: a FAILED app query is distinguishable from a proven absence', async () => {
  const id = await flow.resolveLiveIdentity({
    envUrl: 'https://e', appUniqueName: 'a',
    whoAmI: async () => ({ data: { OrganizationId: 'org-9' } }),
    sdk: { queryRecords: async () => { throw new Error('transient 503'); } },
  });
  assert.strictEqual(id.appId, null, 'no id was read');
  assert.strictEqual(id.appIdKnown, false, 'and the caller must be able to tell it was UNREADABLE');
});

// ---- assembleBaselineSnapshot ----

test('baseline: fresh (no prior) -> eligible, empty debt, identity+artifacts recorded', () => {
  const env = flow.assembleBaselineSnapshot({ annotatedSpec: annotate(baseSpec(), 'v1'), created: { app: 'app-1', pages: { overview: 'page-1' } }, live: LIVE, prior: null });
  assert.strictEqual(env.eligible, true);
  assert.strictEqual(env.debt.length, 0);
  assert.strictEqual(env.appId, 'app-1');
  assert.strictEqual(env.orgId, 'org-1');
  assert.ok(env.artifacts.pages.overview);
});

test('baseline: an unsupported (chart) edit vs prior -> INELIGIBLE with sticky debt', () => {
  const prior = annotate(baseSpec(), 'v1');
  const cur = annotate(baseSpec(), 'v1');
  cur.charts[0].kind = 'pie';
  const env = flow.assembleBaselineSnapshot({ annotatedSpec: cur, created: { app: 'app-1' }, live: LIVE, prior: { priorSpec: prior, debt: [] } });
  assert.strictEqual(env.eligible, false);
  assert.ok(env.debt.some((d) => d.artifactType === 'chart'));
});

test('baseline: prior debt is STICKY across a full rebuild (never self-heals)', () => {
  const prior = annotate(baseSpec(), 'v1');
  const priorSnap = { priorSpec: prior, debt: [{ artifactType: 'chart', identity: 'new_x|By Status', reason: 'chart-edit-not-convergent' }] };
  // No new diff (same spec), but the prior debt must carry over -> ineligible.
  const env = flow.assembleBaselineSnapshot({ annotatedSpec: annotate(baseSpec(), 'v1'), created: { app: 'app-1' }, live: LIVE, prior: priorSnap });
  assert.strictEqual(env.eligible, false);
  assert.ok(env.debt.some((d) => d.reason === 'chart-edit-not-convergent'), 'a plain full rebuild must not clear the debt');
});

// ---- assembleFastSnapshot ----

test('fast snapshot: refreshes priorSpec + the changed page hash, stays eligible, bumps generation', () => {
  const prior = annotate(baseSpec(), 'v1');
  const snapshot = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v2');
  const env = flow.assembleFastSnapshot({ snapshot, annotatedSpec: cur, created: { pages: { overview: 'page-1' }, pageDeployedShas: { overview: sha256('v2') } }, pageKeys: ['overview'], generation: 'g1' });
  assert.strictEqual(env.eligible, true);
  assert.strictEqual(env.generation, 'g1');
  assert.strictEqual(env.artifacts.pages.overview.sourceSha, sha256('v2'));
  assert.strictEqual(env.artifacts.pages.overview.deployedSha, sha256('v2'));
  assert.strictEqual(env.priorSpec.pages[0].__contentSha, sha256('v2'));
});

test('fast snapshot: a nav-resolved page records the MEASURED deployedSha (≠ source), not an assumption', () => {
  const prior = annotate(baseSpec(), 'v1');
  const snapshot = seedFromPrior(prior);
  const cur = annotate(baseSpec(), 'v2');
  // The build reports a DIFFERENT deployed hash (PAGEREF resolved to GUIDs at upload).
  const env = flow.assembleFastSnapshot({ snapshot, annotatedSpec: cur, created: { pages: { overview: 'page-1' }, pageDeployedShas: { overview: 'measured-deployed-hash' } }, pageKeys: ['overview'], generation: 'g1' });
  assert.strictEqual(env.artifacts.pages.overview.sourceSha, sha256('v2'), 'source hash from the spec');
  assert.strictEqual(env.artifacts.pages.overview.deployedSha, 'measured-deployed-hash', 'deployed hash is the measured build value');
});

// ---- runChangedOnlyApply (orchestration, real temp workspace) ----

test('run: FAST apply calls buildModelApp pages-only + re-blesses the snapshot eligible', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v2') }) });
    assert.strictEqual(r.changedOnly.decision, 'fast');
    assert.deepStrictEqual(record[0].phases, ['pages'], 'buildModelApp ran pages-only');
    assert.strictEqual(record[0].changedOnly.fastApply, true);
    assert.strictEqual(record[0].changedOnly.resolvedAppId, 'app-1');
    assert.strictEqual(record[0].changedOnly.skipSitemapFinalize, true);
    assert.deepStrictEqual(record[0].changedOnly.selectedKeys, ['overview'], 'only the changed page key is uploaded (no clobber of unchanged pages)');
    const disk = store.readSnapshot(dir);
    assert.strictEqual(disk.eligible, true, 'snapshot re-blessed eligible after a verified fast apply');
    assert.strictEqual(disk.artifacts.pages.overview.sourceSha, sha256('v2'));
    assert.notStrictEqual(disk.generation, 'g0', 'generation bumped on the CAS write');
  } finally { rm(dir); }
});

// The fast apply writes the changed pages, and a navigation target only when it is absent (the pages phase makes it first). The build checks a page's bindings before it writes anything, before the pages
// phase has read which targets exist, so the flow tells it the pages its snapshot records the last verified apply deployed: a target among them is not checked, and one that is not may be absent.
test('run: a FAST apply tells the build which pages its snapshot records as deployed — each with a page id, and no other', async () => {
  const dir = ws();
  try {
    const prior = annotate(baseSpec(), 'v1');
    const env = snap.makeEnvelope(LIVE, { generation: 'g0' });
    env.priorSpec = prior;
    env.artifacts = { pages: {
      overview: { pageId: 'page-1', sourceSha: prior.pages[0].__contentSha, deployedSha: prior.pages[0].__contentSha },
      detail: { pageId: 'page-2', sourceSha: 'sha-detail', deployedSha: 'sha-detail' },
      unplaced: { pageId: null, sourceSha: 'sha-unplaced', deployedSha: 'sha-unplaced' },
    } };
    snap.markEligible(env);
    store.writeSnapshotAtomic(dir, env);
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v2') }) });
    assert.strictEqual(r.changedOnly.decision, 'fast');
    assert.deepStrictEqual(record[0].changedOnly.selectedKeys, ['overview']);
    assert.deepStrictEqual([...record[0].changedOnly.deployedKeys].sort(), ['detail', 'overview'], 'a record without a page id proves no page');
  } finally { rm(dir); }
});

test('run: a FAST apply over a snapshot that records no pages tells the build that none is deployed — so it checks every navigation target', async () => {
  const dir = ws();
  try {
    const prior = annotate(baseSpec(), 'v1');
    const env = snap.makeEnvelope(LIVE, { generation: 'g0' });
    env.priorSpec = prior;
    snap.markEligible(env);
    store.writeSnapshotAtomic(dir, env);
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v2') }) });
    assert.strictEqual(r.changedOnly.decision, 'fast');
    assert.deepStrictEqual(record[0].changedOnly.deployedKeys, []);
  } finally { rm(dir); }
});

test('run: a fast apply whose page VERIFY did not pass is NOT re-blessed (fail-closed)', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const failing = async () => ({ ok: true, dryRun: false, created: { app: 'app-1', pages: { overview: 'page-1' } }, verify: { ok: false, missing: [{ kind: 'page', name: 'Overview' }] } });
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: failing, readContent: readFor('v2') }) });
    assert.strictEqual(r.changedOnly.decision, 'fast');
    assert.strictEqual(store.readSnapshot(dir).eligible, false, 'a fast apply with a failed page verify must leave the snapshot invalidated');
  } finally { rm(dir); }
});

test('run: a FAILED fast apply leaves the snapshot INVALIDATED (not re-blessed)', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const record = [];
    const failing = async (s, o) => { record.push({ phases: o.phases }); return { ok: false, errors: ['boom'] }; };
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: failing, readContent: readFor('v2') }) });
    assert.strictEqual(r.ok, false);
    const disk = store.readSnapshot(dir);
    assert.strictEqual(disk.eligible, false, 'a failed fast apply must leave the snapshot invalidated (fail-safe)');
  } finally { rm(dir); }
});

test('run: NOOP with no pending receipt directory skips the build and the receipt store', async (t) => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const Module = require('node:module');
    const load = Module._load;
    const loads = t.mock.method(Module, '_load', function (request, ...args) { return load.call(this, request, ...args); });
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.noop, true);
    assert.strictEqual(record.length, 0, 'buildModelApp is not called for a noop');
    assert.ok(!loads.mock.calls.some(({ arguments: [request] }) => request.endsWith('primary-length-receipts.js')), 'no receipt store or its dependencies were loaded');
  } finally { rm(dir); }
});

test('run: a pending primary name length forces a full build even with an eligible unchanged snapshot', async () => {
  const dir = ws();
  try {
    const spec = baseSpec();
    spec.entities[0].primaryAttribute.maxLength = 32;
    const env = LIVE.envUrl;
    const receipts = require('../../../../../../plugins/model-apps/scripts/host/primary-length-receipts.js').openPrimaryLengthReceipts({ workspaceDir: dir, environment: env, solution: 'S', app: appUniqueName(spec) });
    const debt = { table: 'new_x', column: 'new_name', asked: 32, expectedLength: 850, tableId: 'aaaaaaaa-0000-4000-8000-000000000001', columnId: 'aaaaaaaa-0000-4000-8000-000000000002' };
    assert.ok(receipts.note('new_x', debt));
    seedEligible(dir, annotate(spec, 'v1'));
    const builds = [];
    const buildModelApp = async (s, opts) => {
      assert.strictEqual(opts.env, env, 'the full build uses the same environment as the receipt check');
      return stubBuild(builds)(s, opts);
    };
    const input = { spec, opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp, readContent: readFor('v1') }) };
    const classified = await flow.runChangedOnlyApply({ ...input, classifyOnly: true });
    assert.strictEqual(classified.decision, 'full');
    const result = await flow.runChangedOnlyApply({ ...input, classified });
    assert.match(result.changedOnly.reason, /primary name column length is pending/);
    assert.strictEqual(builds.length, 1);
    assert.ok(receipts.read('new_x'), 'the unresolved receipt still governs subsequent decisions');
  } finally { rm(dir); }
});

test('run: an inaccessible receipt directory still consults the receipt store', async (t) => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const Module = require('node:module');
    const load = Module._load;
    const loads = t.mock.method(Module, '_load', function (request, ...args) { return load.call(this, request, ...args); });
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', function (file, ...args) {
      if (file === path.join(dir, 'primary-length-receipts')) throw Object.assign(new Error('access denied'), { code: 'EACCES' });
      return lstat.call(this, file, ...args);
    });
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { readContent: readFor('v1') }) });
    assert.strictEqual(r.noop, true, 'the receipt store handles an unreadable directory as before');
    assert.ok(loads.mock.calls.some(({ arguments: [request] }) => request.endsWith('primary-length-receipts.js')), 'errors other than ENOENT still reach the store');
  } finally { rm(dir); }
});

// Protected configuration's checks and edits run only in the full build (build-model-app.js, which never enters this flow while its
// managed-create gate exists): any caller that hands the flow that gate gets a full build, never a no-op or a fast apply.
test('run: with protected configuration in play (a managed-create gate) neither a NOOP nor a FAST apply is taken — the full build runs', async () => {
  for (const content of ['v1', 'v2']) {
    const dir = ws();
    try {
      seedEligible(dir, annotate(baseSpec(), 'v1'));
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: { ...baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor(content) }), managedCreateGate: {} } });
      assert.notStrictEqual(r.noop, true, content);
      assert.strictEqual(r.changedOnly.decision, 'full', content);
      assert.strictEqual(r.changedOnly.reason, flow.PROTECTED_CONFIGURATION_FULL, content);
      assert.strictEqual(record.length, 1, `${content}: the full build ran`);
      assert.strictEqual(record[0].phases, undefined, `${content}: every phase`);
    } finally { rm(dir); }
  }
});

// commandStates are applied only by a full build, which reads every declared row and asks for approval of what it finds: an unchanged spec is not
// proof that a row still holds its flags (it can have been edited in the designer since), so neither a NOOP nor a FAST apply is taken.
test('run: a spec that declares commandStates never takes a NOOP or a FAST apply — the full build runs', async () => {
  const withStates = () => ({ ...baseSpec(), commandStates: [{ entity: 'new_x', location: 'MainTab', scope: 'table', rowId: '11111111-1111-4111-8111-111111111111', hidden: true }] });
  for (const content of ['v1', 'v2']) {
    const dir = ws();
    try {
      seedEligible(dir, annotate(withStates(), 'v1'));
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: withStates(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor(content) }) });
      assert.notStrictEqual(r.noop, true, content);
      assert.strictEqual(r.changedOnly.decision, 'full', content);
      assert.strictEqual(r.changedOnly.reason, flow.COMMAND_STATES_FULL, content);
      assert.strictEqual(record.length, 1, `${content}: the full build ran`);
      assert.strictEqual(record[0].phases, undefined, `${content}: every phase`);
    } finally { rm(dir); }
  }
});
test('run: FULL baseline (fresh app, appId null at start) writes an ELIGIBLE snapshot', async () => {
  const dir = ws();
  try {
    const record = [];
    // A FRESH baseline: the app does NOT exist when the flow starts, so resolveLiveIdentity returns
    // appId:null; the build creates it (created.app='app-1'), and the baseline is certified eligible.
    const freshIdentity = async () => ({ orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: null });
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), resolveLiveIdentity: freshIdentity, readContent: readFor('v1') }) });
    assert.strictEqual(r.changedOnly.decision, 'full');
    assert.strictEqual(record[0].phases, undefined, 'a full build has no explicit phase range (=> PHASES)');
    assert.ok(!record[0].changedOnly, 'a full build carries no changedOnly seam');
    const disk = store.readSnapshot(dir);
    assert.ok(disk, 'baseline snapshot persisted');
    assert.strictEqual(disk.eligible, true, 'a fresh-create baseline is eligible');
    assert.strictEqual(disk.appId, 'app-1');
  } finally { rm(dir); }
});

test('run: FULL baseline against a PRE-EXISTING app is recorded INELIGIBLE (cannot certify convergence)', async () => {
  const dir = ws();
  try {
    const record = [];
    // The app ALREADY exists at flow start (appId non-null) -> a full build may have additive-skipped a
    // diverged artifact -> uncertified-baseline debt -> ineligible.
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), resolveLiveIdentity: async () => LIVE, readContent: readFor('v1') }) });
    assert.strictEqual(r.changedOnly.decision, 'full');
    const disk = store.readSnapshot(dir);
    assert.strictEqual(disk.eligible, false, 'a pre-existing-app baseline cannot be certified eligible');
    assert.ok(disk.debt.some((d) => /uncertified-baseline/.test(d.reason)));
  } finally { rm(dir); }
});

test('run: no live identity -> normal full build, snapshot untouched', async () => {
  const dir = ws();
  try {
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), resolveLiveIdentity: async () => null, readContent: readFor('v1') }) });
    assert.strictEqual(r.changedOnly.reason, 'no live identity');
    assert.strictEqual(record.length, 1);
    assert.strictEqual(store.readSnapshot(dir), null, 'no snapshot written when identity is unknown');
  } finally { rm(dir); }
});

test('run: invalidate failure (lease held) ABORTS a fast apply without building', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    // Hold the lease with THIS (live, young) pid so invalidateSnapshot cannot acquire it.
    await underBuildLease(dir, async (buildLease) => {
      const held = store.acquireLease(dir, { now: () => Date.now(), pid: process.pid, processAlive: () => true, staleMs: store.LEASE_STALE_MS });
      assert.ok(held.ok);
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v2') }) });
      assert.strictEqual(r.ok, false);
      assert.strictEqual(record.length, 0, 'must not build while another holds the lease');
      assert.match(r.errors[0], /invalidate/);
      store.releaseLease(held);
    });
  } finally { rm(dir); }
});

// #587 item 1: a teardown that tombstones the snapshot while a changed-only run is between its read and
// its first write must fence that run. Measured before the fix: the run resumed with decision FAST,
// invalidated the tombstoned copy, and its re-bless CAS still matched — leaving the snapshot eligible with
// no debt, i.e. the tombstone erased. The identity lookup is the slow network step where that lands.
for (const [path_, spec, content] of [
  ['FAST', baseSpec, 'v2'],
  ['FULL', () => { const s = baseSpec(); s.charts[0].kind = 'pie'; return s; }, 'v1'],
]) {
  test(`run: a teardown tombstone landing during identity discovery fences a ${path_} apply (#587 item 1)`, async () => {
    const dir = ws();
    try {
      seedEligible(dir, annotate(baseSpec(), 'v1'));
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: spec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, {
        buildModelApp: stubBuild(record), readContent: readFor(content),
        resolveLiveIdentity: async () => { assert.ok(store.tombstoneSnapshot(dir).ok); return LIVE; },
      }) });
      assert.strictEqual(r.changedOnly.decision, path_.toLowerCase(), 'precondition: the stale read still decides this path');
      assert.strictEqual(r.ok, false, 'the run must fail closed');
      assert.strictEqual(record.length, 0, 'nothing may be applied on a snapshot a teardown has fenced');
      assert.match(r.errors[0], /changed since/);
      const disk = store.readSnapshot(dir);
      assert.ok(snap.isTombstoned(disk) && disk.eligible === false, 'the tombstone survives');
    } finally { rm(dir); }
  });

  // The other window: the tombstone lands AFTER this run's invalidate, while its build is running. The
  // run's re-bless must then lose its CAS rather than write its pre-teardown view over the tombstone.
  test(`run: a teardown tombstone landing during a ${path_} build is not re-blessed away (#587 item 1)`, async () => {
    const dir = ws();
    try {
      seedEligible(dir, annotate(baseSpec(), 'v1'));
      const build = async () => {
        assert.ok(store.tombstoneSnapshot(dir).ok);
        return { ok: true, dryRun: false, created: { app: 'app-1', pages: { overview: 'page-1' } }, verify: { ok: true } };
      };
      const r = await flow.runChangedOnlyApply({ spec: spec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor(content) }) });
      assert.strictEqual(r.changedOnly.decision, path_.toLowerCase());
      const disk = store.readSnapshot(dir);
      assert.ok(snap.isTombstoned(disk) && disk.eligible === false, `the tombstone must survive the re-bless; got ${JSON.stringify({ eligible: disk && disk.eligible, debt: disk && disk.debt })}`);
      // And the run fails: what it built may already be deleted, and no baseline records it.
      assert.strictEqual(r.ok, false);
      assert.match(r.errors[r.errors.length - 1], /the workspace changed while this (fast apply|build) ran/);
    } finally { rm(dir); }
  });
}

// The same fence for a FIRST build, which has no snapshot to be fenced by. Its baseline write expected
// "no snapshot", and a teardown that found none either wrote nothing, so the build blessed an app the
// teardown had just deleted — the fence above only covered a workspace that already had a snapshot. The
// build now claims a placeholder before it builds, and a teardown tombstones even an empty workspace.
const FRESH = { orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: null };
test('run: a teardown landing during identity discovery stops a FIRST build before it builds anything', async () => {
  const dir = ws();
  try {
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, {
      buildModelApp: stubBuild(record), readContent: readFor('v1'),
      resolveLiveIdentity: async () => { assert.ok(store.tombstoneSnapshot(dir).ok); return FRESH; },
    }) });
    assert.match(r.changedOnly.reason, /no snapshot/, 'precondition: the run read no snapshot');
    assert.strictEqual(r.ok, false, 'the run must fail closed');
    assert.strictEqual(record.length, 0, 'nothing may be built while a teardown holds the workspace');
    assert.match(r.errors[0], /could not claim the workspace for the first baseline \(a snapshot appeared since/);
    const disk = store.readSnapshot(dir);
    assert.ok(snap.isTombstoned(disk) && disk.eligible === false, 'the tombstone survives');
  } finally { rm(dir); }
});

for (const [when, teardown] of [
  ['finishes with errors', (dir) => assert.ok(store.tombstoneSnapshot(dir).ok)],
  ['finishes cleanly', (dir) => { assert.ok(store.tombstoneSnapshot(dir).ok); assert.ok(store.deleteSnapshot(dir).ok); }],
]) {
  test(`run: a teardown that ${when} during a FIRST build leaves no eligible baseline behind`, async () => {
    const dir = ws();
    try {
      const build = async () => {
        teardown(dir);
        return { ok: true, dryRun: false, created: { app: 'app-1', pages: { overview: 'page-1' } }, verify: { ok: true } };
      };
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, resolveLiveIdentity: async () => FRESH, readContent: readFor('v1') }) });
      assert.match(r.changedOnly.reason, /no snapshot/);
      const disk = store.readSnapshot(dir);
      assert.ok(!disk || (disk.eligible === false && snap.isTombstoned(disk)), `no eligible baseline may be written over a teardown; got ${JSON.stringify(disk && { eligible: disk.eligible, debt: disk.debt })}`);
    } finally { rm(dir); }
  });
}

// The placeholder a crashed first build leaves must not poison the next one: no debt (a baseline inherits
// its prior's), and no identity mismatch in the reason a reader sees.
test('run: a FIRST build that fails leaves a debt-free placeholder, and the next run still certifies a fresh baseline', async () => {
  const dir = ws();
  try {
    const failed = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: async () => ({ ok: false, errors: ['boom'] }), resolveLiveIdentity: async () => FRESH, readContent: readFor('v1') }) });
    assert.strictEqual(failed.ok, false);
    const placeholder = store.readSnapshot(dir);
    assert.ok(placeholder && placeholder.eligible === false && placeholder.debt.length === 0 && placeholder.priorSpec === null, JSON.stringify(placeholder));
    const d = flow.decideChangedOnly({ annotatedSpec: annotate(baseSpec(), 'v1'), snapshot: placeholder, live: FRESH });
    assert.strictEqual(d.decision, 'full');
    assert.match(d.reason, /not eligible/, `reported as not eligible, not as an identity mismatch: ${d.reason}`);
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), resolveLiveIdentity: async () => FRESH, readContent: readFor('v1') }) });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(record.length, 1);
    const disk = store.readSnapshot(dir);
    assert.strictEqual(disk.eligible, true, `the retry certifies its fresh baseline; debt ${JSON.stringify(disk.debt)}`);
    assert.strictEqual(disk.appId, 'app-1');
  } finally { rm(dir); }
});

// A tombstone that lists a teardown still running means that teardown is deleting the app right now: a
// build would recreate what it deletes, and its fenced invalidate would pass — the generation it compares
// is the tombstone's own. So a changed-only run refuses and builds nothing until the teardown finishes.
test('run: a changed-only build refuses while a teardown of the workspace is still running', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const t = store.tombstoneSnapshot(dir);
    const before = store.readSnapshot(dir);
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /^changed-only: 1 teardown\(s\) of this workspace are still running \(pid \d+, last seen \d+s ago\) — re-run the build once they have finished\. A teardown that died stops counting 5 minutes after it was last seen\.$/);
    assert.strictEqual(record.length, 0, 'nothing is built while the teardown deletes');
    assert.deepStrictEqual(store.readSnapshot(dir), before, 'and the tombstone is untouched');
    assert.deepStrictEqual(store.releaseTombstone(dir, t.teardownId), { ok: true, deleted: true }, 'the teardown then finishes as usual');
  } finally { rm(dir); }
});

// …whichever build it would have run: a run that cannot resolve its live identity falls back to a plain
// full build, and that one waits for the teardown too — before it even asks for the identity.
test('run: the no-identity fallback also waits for a teardown still running', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    store.tombstoneSnapshot(dir);
    const record = [];
    let asked = 0;
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1'), resolveLiveIdentity: async () => { asked += 1; return null; } }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /teardown\(s\) of this workspace are still running/);
    assert.deepStrictEqual([record.length, asked], [0, 0], 'nothing built, and the identity never asked for');
  } finally { rm(dir); }
});

// …and a teardown that BEGINS while the identity is being resolved is not in the first read. The fenced
// branches catch it through their invalidate; the no-identity one writes no snapshot, so it reads the
// workspace again and refuses when it moved — a teardown's tombstone, or another build's invalidate.
test('run: the no-identity fallback refuses when the workspace changed during identity discovery', async () => {
  for (const [what, seed, during] of [
    ['a teardown began', (dir) => seedEligible(dir, annotate(baseSpec(), 'v1')), (dir) => store.tombstoneSnapshot(dir)],
    ['a teardown began on a workspace with no snapshot', () => {}, (dir) => store.tombstoneSnapshot(dir)],
    ['another build invalidated it', (dir) => seedEligible(dir, annotate(baseSpec(), 'v1')), (dir) => store.invalidateSnapshot(dir, { expectedGeneration: store.readSnapshot(dir).generation })],
  ]) {
    const dir = ws();
    try {
      seed(dir);
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1'), resolveLiveIdentity: async () => { during(dir); return null; } }) });
      assert.strictEqual(r.ok, false, what);
      assert.match(r.errors[0], /the workspace changed while the live identity was being resolved/, what);
      assert.strictEqual(record.length, 0, `${what}: nothing is built`);
    } finally { rm(dir); }
  }
});

// A teardown that begins after that re-read, while the build runs, is not fenced by it, and this path writes no
// baseline whose CAS could be refused. The workspace is read again when the build returns, and a moved generation
// fails the run: what the build made may already be partly deleted.
test('run: the no-identity fallback fails when the workspace changed while the build ran', async () => {
  for (const [what, seed, during] of [
    ['a teardown began', (dir) => seedEligible(dir, annotate(baseSpec(), 'v1')), (dir) => store.tombstoneSnapshot(dir)],
    ['a teardown began on a workspace with no snapshot', () => {}, (dir) => store.tombstoneSnapshot(dir)],
    ['another build invalidated it', (dir) => seedEligible(dir, annotate(baseSpec(), 'v1')), (dir) => store.invalidateSnapshot(dir, { expectedGeneration: store.readSnapshot(dir).generation })],
  ]) {
    const dir = ws();
    try {
      seed(dir);
      const record = [];
      const build = async (spec, opts) => { record.push(opts.phases); during(dir); return { ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } }; };
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
      assert.strictEqual(record.length, 1, `${what}: the build ran`);
      assert.strictEqual(r.ok, false, what);
      assert.match(r.errors[r.errors.length - 1], /the workspace changed while this build ran/, what);
      assert.strictEqual(r.changedOnly.reason, 'the workspace changed during the build', what);
    } finally { rm(dir); }
  }
  // CONTROL: nothing changes the workspace during the build — the full build's result stands.
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.changedOnly, { decision: 'full', reason: 'no live identity' });
  } finally { rm(dir); }
});

// With no snapshot there was no generation to compare: a teardown that began AND finished during the build wrote its
// tombstone and deleted it on release, and "none" before and after hid it. The run claims a placeholder first, and
// drops it afterwards when nothing raced, so this path still leaves no snapshot behind.
test('run: the no-identity fallback on a workspace with no snapshot sees a teardown that came and went during the build', async () => {
  const dir = ws();
  try {
    const record = [];
    const build = async (spec, opts) => {
      record.push(opts.phases);
      assert.ok(store.readSnapshot(dir), 'the build runs under the placeholder the run claimed');
      const t = store.tombstoneSnapshot(dir);
      assert.deepStrictEqual(store.releaseTombstone(dir, t.teardownId), { ok: true, deleted: true }, 'precondition: the teardown finished and deleted its tombstone');
      return { ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } };
    };
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
    assert.strictEqual(record.length, 1);
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[r.errors.length - 1], /the workspace changed while this build ran/);
  } finally { rm(dir); }
  // CONTROL: nothing raced — the build's result stands, and the placeholder is gone again.
  const quiet = ws();
  try {
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: quiet, apply: true }, deps: baseDeps(quiet, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.strictEqual(store.readSnapshot(quiet), null, 'no snapshot is left behind');
  } finally { rm(quiet); }
  // A claim that cannot be made (another writer holds the lease) stops the run before it builds anything.
  const busy = ws();
  try {
    await underBuildLease(busy, async (buildLease) => {
      fs.writeFileSync(store.leasePath(busy), JSON.stringify({ pid: process.pid, at: Date.now(), rnd: 'held' }));
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: busy, apply: true, buildLease }, deps: baseDeps(busy, { buildModelApp: stubBuild(record), readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
      assert.strictEqual(r.ok, false);
      assert.match(r.errors[0], /could not claim the workspace before the build/);
      assert.strictEqual(record.length, 0, 'nothing is built');
    });
  } finally { rm(busy); }
});

// Two no-identity builds that read the same generation, one inside the other, each saw it unchanged at the end and
// both reported success. Each now takes a generation of its own before it builds, so the first sees the second's.
//
// The build lease (host/app-operation-lease.js) now refuses a second apply of the same app in the same workspace before it
// reads anything, so a build of this release can no longer start inside another. The snapshot's generation fence is still
// what guards against a writer the lease does not hold back — a build of an earlier release, which takes no build lease, a
// teardown — so the tests of that fence start their second writer with the first one's lease (`buildLease: o.buildLease`,
// what a nested apply borrows): it then runs beside the first exactly as such a writer would.
test('run: overlapping no-identity builds do not both pass', async () => {
  for (const [what, seed] of [
    ['on a workspace with no snapshot', () => {}],
    ['on a workspace with an eligible snapshot', (dir) => seedEligible(dir, annotate(baseSpec(), 'v1'))],
  ]) {
    const dir = ws();
    try {
      seed(dir);
      let inner = null;
      const innerDeps = baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => null });
      const build = async (s, o) => {
        inner = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease: o.buildLease }, deps: innerDeps });
        return { ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } };
      };
      const outer = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
      assert.ok(inner, `${what}: the second build ran inside the first`);
      assert.strictEqual(outer.ok, false, `${what}: the first build saw the second`);
      assert.match(outer.errors[outer.errors.length - 1], /the workspace changed while this build ran/, what);
    } finally { rm(dir); }
  }
});

// A no-identity build outdates the baseline it read, as any full build does, so the baseline is invalidated first —
// fenced to the generation read — and never left eligible behind the build.
test('run: the no-identity fallback invalidates an existing baseline before it builds', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const seen = store.readSnapshot(dir).generation;
    let during = null;
    const build = async () => { during = store.readSnapshot(dir); return { ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } }; };
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.ok(during && during.eligible === false && during.generation !== seen, 'invalidated, with a rotated generation, before the build ran');
    assert.strictEqual(store.readSnapshot(dir).eligible, false, 'and still ineligible afterwards');
  } finally { rm(dir); }
  // An invalidate that cannot be made (the lease is held) stops the run before it builds anything.
  const busy = ws();
  try {
    seedEligible(busy, annotate(baseSpec(), 'v1'));
    await underBuildLease(busy, async (buildLease) => {
      fs.writeFileSync(store.leasePath(busy), JSON.stringify({ pid: process.pid, at: Date.now(), rnd: 'held' }));
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: busy, apply: true, buildLease }, deps: baseDeps(busy, { buildModelApp: stubBuild(record), readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
      assert.strictEqual(r.ok, false);
      assert.match(r.errors[0], /could not invalidate the snapshot before the build/);
      assert.strictEqual(record.length, 0);
    });
  } finally { rm(busy); }
});

// A build that sees the workspace change under it cannot vouch for a baseline another build blessed meanwhile: it may
// have overwritten what that baseline certifies since. The snapshot it finds is made ineligible, so the next run
// cannot noop on it.
test('run: a build that saw the workspace change under it leaves no eligible baseline behind', async () => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  const blessedInside = async (dir, buildLease) => {
    const inner = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
    assert.strictEqual(inner.ok, true, JSON.stringify(inner.errors));
    assert.strictEqual(store.readSnapshot(dir).eligible, true, 'precondition: the inner build blessed a fresh baseline');
  };
  for (const [what, seed, outerIdentity] of [
    ['a no-identity build', () => {}, async () => null],
    ['a full build whose baseline write is refused', () => {}, async () => FRESH],
  ]) {
    const dir = ws();
    try {
      seed(dir);
      const build = async (s, o) => { await blessedInside(dir, o.buildLease); return { ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } }; };
      await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: outerIdentity }) });
      assert.strictEqual(store.readSnapshot(dir).eligible, false, `${what}: the baseline blessed meanwhile is no longer eligible`);
      const next = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => ({ ...LIVE }) }) });
      assert.notStrictEqual(next.noop, true, `${what}: the next run does not noop on it`);
    } finally { rm(dir); }
  }
});

// A fresh-app build that has built and verified still holds the generation its baseline write will CAS against, and
// its snapshot is ineligible until then. Distrust that skipped an ineligible snapshot left that generation standing,
// and the paused build then blessed a state the other build had since changed. Distrust rotates it.
test('run: a build paused before its baseline write cannot bless it after another build distrusted the workspace', async () => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  const dir = ws();
  try {
    let signalPaused;
    const paused = new Promise((res) => { signalPaused = res; });
    let release;
    const gate = new Promise((res) => { release = res; });
    let calls = 0;
    const innerDeps = baseDeps(dir, {
      // The build calls the Before it is handed at its end (the engine does, in its last lease), as stubBuild does not.
      buildModelApp: async (s, o, d) => { await d.before(o.buildLease); return stubBuild([])(s, o, d); },
      readContent: readFor('v1'),
      // The second lookup is the one a fresh build makes at its build's end, just before its baseline CAS.
      resolveLiveIdentity: async () => { calls += 1; if (calls === 2) { signalPaused(); await gate; } return FRESH; },
    });
    let inner = null;
    const outerBuild = async (s, o) => {
      inner = flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease: o.buildLease }, deps: innerDeps });
      await paused;
      return { ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } };
    };
    const outer = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: outerBuild, readContent: readFor('v1'), resolveLiveIdentity: async () => null }) });
    assert.strictEqual(outer.ok, false, 'the older build saw the newer one');
    release();
    await inner;
    assert.notStrictEqual(store.readSnapshot(dir).eligible, true, 'the paused build could not bless its baseline');
  } finally { rm(dir); }
});

// A build that fails verification, or halts, has still changed the environment. Its way out skipped the conflict check,
// and a baseline another build blessed while it ran stayed eligible.
test('run: a build that fails or throws still distrusts a baseline another build blessed while it ran', async () => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  for (const [what, finish, outerIdentity] of [
    ['a full build whose verify fails', () => ({ ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: false } }), async () => FRESH],
    ['a full build that throws', () => { throw new Error('build halted'); }, async () => FRESH],
    ['a no-identity build that throws', () => { throw new Error('build halted'); }, async () => null],
  ]) {
    const dir = ws();
    try {
      const build = async (s, o) => {
        const inner = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease: o.buildLease }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
        assert.strictEqual(inner.ok, true, `${what}: ${JSON.stringify(inner.errors)}`);
        assert.strictEqual(store.readSnapshot(dir).eligible, true, `${what}: precondition: the inner build blessed a baseline`);
        return finish();
      };
      let threw = null;
      try {
        await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: outerIdentity }) });
      } catch (e) { threw = e; }
      if (/throws/.test(what)) assert.match(String(threw && threw.message), /build halted/, `${what}: the original error goes on`);
      assert.strictEqual(store.readSnapshot(dir).eligible, false, `${what}: the baseline blessed meanwhile is no longer eligible`);
    } finally { rm(dir); }
  }
});

// A writer can also land late in the build, while a fresh-app build looks its identity up again at the build's end (the
// Before the build calls in its last lease). The run's refused CAS distrusts what that writer left, too.
test('run: a baseline blessed between a build and its own baseline write is distrusted', async () => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  const dir = ws();
  try {
    let calls = 0;
    // The other writer runs with this build's lease (see 'run: overlapping no-identity builds do not both pass'), which the build hands its builds.
    let held;
    const build = async (s, o, d) => { held = o.buildLease; await d.before(held); return stubBuild([])(s, o, d); };
    const resolve = async () => {
      calls += 1;
      if (calls === 2) {
        const inner = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease: held }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
        assert.strictEqual(inner.ok, true, JSON.stringify(inner.errors));
        assert.strictEqual(store.readSnapshot(dir).eligible, true, 'precondition: blessed between the build and the write');
      }
      return FRESH;
    };
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: resolve }) });
    assert.ok(calls >= 2, 'the fresh build looked its identity up again before writing');
    assert.strictEqual(store.readSnapshot(dir).eligible, false);
    assert.strictEqual(r.ok, false, 'the refused write was a conflict, so the run fails');
    assert.match(r.errors[r.errors.length - 1], /the workspace changed while this build ran/);
  } finally { rm(dir); }
});

// A write refused only because another writer held the lease for a moment is no conflict: the generation is still
// this run's, and the build's result stands.
test('run: a baseline write refused by a busy lease leaves the result standing', async (t) => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  const dir = ws();
  try {
    t.mock.method(store, 'casWriteSnapshot', () => ({ ok: false, reason: 'snapshot lease unavailable (held)' }));
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
    t.mock.restoreAll();
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.notStrictEqual(store.readSnapshot(dir).eligible, true, 'and nothing is blessed');
  } finally { rm(dir); }
});

// A baseline write refused by a busy lease looked like no conflict: the generation read then was still this run's. But
// that lease can be an older build's, about to rotate the generation. What distrust then sees decides it too, and a
// distrust that cannot land at all fails the run closed.
test('run: a busy-lease refusal whose lease turns out to be another writer\'s fails the run', async (t) => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  for (const [what, invalidate] of [
    ['another writer rotates the generation during distrust', (real) => {
      let calls = 0;
      return (d, o) => {
        calls += 1;
        if (calls === 1) { real(d, { expectedGeneration: o.expectedGeneration }); return { ok: false, reason: 'the snapshot changed since this run read it' }; }
        return real(d, o);
      };
    }],
    ['distrust never lands', () => () => ({ ok: false, reason: 'snapshot lease unavailable (held)' })],
  ]) {
    const dir = ws();
    try {
      const realInvalidate = store.invalidateSnapshot;
      t.mock.method(store, 'casWriteSnapshot', () => ({ ok: false, reason: 'snapshot lease unavailable (held)' }));
      t.mock.method(store, 'invalidateSnapshot', invalidate(realInvalidate));
      const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
      t.mock.restoreAll();
      assert.strictEqual(r.ok, false, what);
      assert.match(r.errors[r.errors.length - 1], /the workspace changed while this build ran/, what);
    } finally { t.mock.restoreAll(); rm(dir); }
  }
});

// When distrust cannot land at all (every invalidate refused, the lease held by a live writer), the run fails, but the
// snapshot that writer leaves can read eligible, and the next run would noop on it. So distrust records the refusal
// beside the snapshot, outside the lease: the next run builds in full, and its landed baseline clears the marker.
test('run: a distrust that cannot land leaves a marker, and the next run builds in full and clears it', async () => {
  const FRESH = { ...LIVE, appId: null, appIdKnown: true };
  for (const [what, finish] of [
    ['a build that throws', () => { throw new Error('build halted'); }],
    ['a build that returns', () => ({ ok: true, dryRun: false, created: { app: 'app-1' }, verify: { ok: true } })],
  ]) {
    const dir = ws();
    try {
      const build = async (s, o) => {
        const inner = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, buildLease: o.buildLease }, deps: baseDeps(dir, { buildModelApp: stubBuild([]), readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
        assert.strictEqual(inner.ok, true, `${what}: ${JSON.stringify(inner.errors)}`);
        // Another live writer holds the lease, so no invalidate this run's distrust tries can land.
        fs.writeFileSync(store.leasePath(dir), JSON.stringify({ pid: process.pid, at: Date.now(), rnd: 'held' }));
        return finish();
      };
      let threw = null;
      let r = null;
      try {
        r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: build, readContent: readFor('v1'), resolveLiveIdentity: async () => FRESH }) });
      } catch (e) { threw = e; }
      if (/throws/.test(what)) assert.match(String(threw && threw.message), /build halted/, `${what}: the original error goes on`);
      else assert.strictEqual(r.ok, false, `${what}: the overlapped run fails`);
      assert.strictEqual(store.readSnapshot(dir).eligible, true, `${what}: precondition: the other writer's baseline stayed eligible`);
      assert.ok(store.readDistrust(dir), `${what}: the refusal is recorded`);
      fs.rmSync(store.leasePath(dir), { force: true });
      // Nothing changed since that eligible baseline, which alone would be a noop; the marker makes it a full build.
      let built = 0;
      const record = [];
      const next = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: async (...a) => { built += 1; return stubBuild(record)(...a); }, readContent: readFor('v1'), resolveLiveIdentity: async () => ({ ...LIVE }) }) });
      assert.strictEqual(next.ok, true, `${what}: ${JSON.stringify(next.errors)}`);
      assert.strictEqual(built, 1, `${what}: the next run builds`);
      assert.strictEqual(record[0].phases, undefined, `${what}: in full`);
      assert.match(next.changedOnly.reason, /could not invalidate the snapshot/, `${what}: because of the marker`);
      assert.strictEqual(store.readDistrust(dir), null, `${what}: its landed baseline clears the marker`);
    } finally { rm(dir); }
  }
});

// A full build clears only the marker it read when it started. One written while it built is another run's, which
// found the workspace changed under it, and this build's baseline cannot vouch for what that run did.
test('run: a full build clears the distrust marker it read, and leaves one written while it built', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'), 'g-seeded');
    assert.strictEqual(store.markDistrusted(dir, { reason: 'before' }).ok, true);
    const during = async (...a) => { store.markDistrusted(dir, { reason: 'during' }); return stubBuild([])(...a); };
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: during, readContent: readFor('v1'), resolveLiveIdentity: async () => ({ ...LIVE }) }) });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.strictEqual((store.readDistrust(dir) || {}).reason, 'during', 'the marker written during the build stays');
  } finally { rm(dir); }
});

// A writer can land between distrust's read and its invalidate (the fenced invalidate is then refused). What it left is
// read again and invalidated in turn, rather than left eligible.
test('distrustWorkspace invalidates a baseline that landed between its read and its invalidate', (t) => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'), 'g-first');
    const realInvalidate = store.invalidateSnapshot;
    let calls = 0;
    t.mock.method(store, 'invalidateSnapshot', (d, o) => {
      calls += 1;
      if (calls === 1) {
        seedEligible(dir, annotate(baseSpec(), 'v1'), 'g-landed');
        return realInvalidate(d, o);
      }
      return realInvalidate(d, o);
    });
    flow.distrustWorkspace(dir, () => {});
    t.mock.restoreAll();
    assert.strictEqual(calls, 2, 'the refused invalidate is retried');
    const disk = store.readSnapshot(dir);
    assert.strictEqual(disk.eligible, false, 'the baseline that landed is invalidated too');
    assert.notStrictEqual(disk.generation, 'g-landed', 'and its generation rotated');
  } finally { rm(dir); }
});

// readSnapshot answers null for an absent snapshot and for one it could not read alike. A snapshot that exists but reads
// as nothing, a transient read error, may still be another writer's eligible baseline, readable again by the next run,
// so distrust reads it again, and records the refusal if it never reads. Only a snapshot that is provably absent leaves
// nothing to distrust.
test('distrustWorkspace does not take a snapshot it cannot read for an absent one', (t) => {
  const dir = ws();
  const empty = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'), 'g-first');
    const realRead = store.readSnapshot;
    let failures = 1;
    t.mock.method(store, 'readSnapshot', (d) => (failures-- > 0 ? null : realRead(d)));
    const once = flow.distrustWorkspace(dir, () => {});
    t.mock.restoreAll();
    assert.strictEqual(once.resolved, true, 'a read that recovers is retried');
    assert.strictEqual(store.readSnapshot(dir).eligible, false, 'and the baseline is invalidated');
    assert.strictEqual(store.readDistrust(dir), null, 'with no marker needed');
    seedEligible(dir, annotate(baseSpec(), 'v1'), 'g-second');
    t.mock.method(store, 'readSnapshot', () => null);
    const never = flow.distrustWorkspace(dir, () => {});
    t.mock.restoreAll();
    assert.strictEqual(never.resolved, false, 'a snapshot that never reads is not an absent one');
    assert.strictEqual(store.readSnapshot(dir).eligible, true, 'precondition: it stayed as the other writer left it');
    assert.match(store.readDistrust(dir).reason, /exists but could not be read/, 'so the refusal is recorded');
    assert.deepStrictEqual(flow.distrustWorkspace(empty, () => {}), { foreign: false, resolved: true }, 'CONTROL: an absent snapshot');
    assert.strictEqual(store.readDistrust(empty), null, 'leaves nothing to record');
  } finally { t.mock.restoreAll(); rm(dir); rm(empty); }
});

test('dropBaselineClaim removes only the placeholder it was given', () => {
  const dir = ws();
  try {
    const claim = store.claimBaselineSnapshot(dir, {});
    assert.strictEqual(claim.ok, true);
    assert.strictEqual(store.dropBaselineClaim(dir, 'another-generation').ok, false, 'not a placeholder this run claimed');
    assert.ok(store.readSnapshot(dir), 'so it stays');
    assert.deepStrictEqual(store.dropBaselineClaim(dir, claim.generation), { ok: true });
    assert.strictEqual(store.readSnapshot(dir), null);
    assert.strictEqual(store.dropBaselineClaim(dir, claim.generation).ok, false, 'nothing left to drop');
  } finally { rm(dir); }
});

// A tombstone no teardown still holds — one that failed, or a day old — does not block: the build runs, and
// the tombstone's debt keeps its baseline ineligible, as it always did.
test('run: a tombstone no teardown still holds only makes the baseline ineligible', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    store.tombstoneSnapshot(dir, { now: () => Date.now() - store.TEARDOWN_STALE_MS - 1000 });
    assert.deepStrictEqual(store.teardownsInFlight(store.readSnapshot(dir)), [], 'precondition: no teardown is still running');
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.changedOnly.decision, 'full');
    assert.strictEqual(record.length, 1);
    const disk = store.readSnapshot(dir);
    assert.ok(disk && disk.eligible === false && snap.isTombstoned(disk), 'the teardown debt keeps the baseline ineligible');
  } finally { rm(dir); }
});

test('run: FULL fallback for an unsupported edit records the sticky debt (ineligible baseline)', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const editedSpec = baseSpec();
    editedSpec.charts[0].kind = 'pie'; // additive-skipped -> classify full + debt
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: editedSpec, opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.changedOnly.decision, 'full');
    const disk = store.readSnapshot(dir);
    assert.strictEqual(disk.eligible, false, 'an unsupported edit yields an ineligible baseline');
    assert.ok(disk.debt.some((d) => d.artifactType === 'chart'));
  } finally { rm(dir); }
});

test('run: --sample-data requested but baseline did not seed rows -> forced FULL, not noop', async () => {
  const dir = ws();
  try {
    // Baseline recorded sampleDataApplied:false (built without --sample-data).
    const env = snap.makeEnvelope(LIVE, { generation: 'g0' });
    env.priorSpec = annotate(baseSpec(), 'v1');
    env.artifacts = { pages: { overview: { pageId: 'page-1', sourceSha: sha256('v1'), deployedSha: sha256('v1') } } };
    env.sampleDataApplied = false;
    snap.markEligible(env);
    store.writeSnapshotAtomic(dir, env);
    const record = [];
    // Same spec (would be noop) but --sample-data is now requested -> must force a full build so rows seed.
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true, sampleData: true }, deps: baseDeps(dir, { buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.changedOnly.decision, 'full');
    assert.match(r.changedOnly.reason, /sample-data/);
    assert.strictEqual(record.length, 1, 'a full build ran to seed the sample data');
  } finally { rm(dir); }
});

// #587.4, end to end: the consequence of the identity distinction, not just the field.
// An unreadable app id must produce an INELIGIBLE baseline carrying `uncertified-baseline` debt,
// exactly as a known-pre-existing app does — otherwise a later page edit takes the fast path on a
// baseline that was never proven to be a fresh create.
test('run: an unreadable app id must not certify an eligible fresh baseline', async () => {
  const dir = ws();
  try {
    const unreadable = async () => ({ ...LIVE, appId: null, appIdKnown: false });
    await flow.runChangedOnlyApply({
      spec: baseSpec(),
      opts: { workspaceDir: dir, apply: true },
      deps: baseDeps(dir, { resolveLiveIdentity: unreadable }),
    });
    const snap = store.readSnapshot(dir);
    assert.ok(snap, `a snapshot must still be written; got ${JSON.stringify(snap)}`);
    assert.strictEqual(snap.eligible, false,
      'an identity we could not read cannot certify a fresh create');
    assert.ok(JSON.stringify(snap.debt || []).includes('uncertified-baseline'),
      `the reason must be recorded as debt; got ${JSON.stringify(snap.debt)}`);
  } finally { rm(dir); }
});

// The control: a PROVEN absence still certifies a fresh baseline, so the fix cannot be satisfied by
// making every baseline ineligible.
test('run: a PROVEN absent app still certifies an eligible fresh baseline', async () => {
  const dir = ws();
  try {
    const absent = async () => ({ ...LIVE, appId: null, appIdKnown: true });
    await flow.runChangedOnlyApply({
      spec: baseSpec(),
      opts: { workspaceDir: dir, apply: true },
      deps: baseDeps(dir, { resolveLiveIdentity: absent }),
    });
    const snap = store.readSnapshot(dir);
    assert.strictEqual(snap.eligible, true,
      `a fresh create must still yield an eligible baseline; debt=${JSON.stringify(snap.debt)}`);
  } finally { rm(dir); }
});

// #845: an edit of the earlier of two same-named declared views, made with a page edit. Aligned by name alone it was hidden by
// its later namesake, so the run was pages-only, skipped the views phase and recorded the edited spec as applied: the next
// run was a no-op and the edit was never made.
test('run: an edit of the earlier of two same-named views beside a page edit runs the FULL build, and only a page edit stays fast', async () => {
  const twins = (columns) => ({ ...baseSpec(), views: [
    { key: 'v1', entity: 'new_x', name: 'Twin', reconcile: 'declared', columns },
    { key: 'v2', entity: 'new_x', name: 'Twin', reconcile: 'declared', columns: ['new_name', 'createdon'] },
  ] });
  for (const [label, columns, decision] of [['earlier view edited', ['new_name', 'createdon'], 'full'], ['page only', ['new_name'], 'fast']]) {
    const dir = ws();
    try {
      seedEligible(dir, annotate(twins(['new_name']), 'v1'));
      const record = [];
      const r = await flow.runChangedOnlyApply({ spec: twins(columns), opts: { workspaceDir: dir, apply: true }, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v2') }) });
      assert.strictEqual(r.changedOnly.decision, decision, label);
      assert.deepStrictEqual(record[0].phases, decision === 'full' ? undefined : ['pages'], `${label}: a full build has no phase range`);
    } finally { rm(dir); }
  }
});

test('the flow made over a host that leaves out a port it uses is refused PORT_MISSING before the lease, the spec or the snapshot is read', async () => {
  const { createChangedOnlyFlow } = require('../../../../../../plugins/model-apps/engine/build/changed-only/flow.js');
  const called = [];
  const port = (name) => (...args) => { called.push(name); return args[0]; };
  const members = (names) => Object.fromEntries(names.map((n) => [n, port(n)]));
  const host = {
    snapshotStore: members(['readSnapshot', 'readDistrust', 'teardownsInFlight', 'teardownStaleMs', 'claimBaselineSnapshot', 'invalidateSnapshot',
      'dropBaselineClaim', 'casWriteSnapshot', 'clearDistrust', 'snapshotAbsent', 'markDistrusted']),
    lease: members(['withAppBuildLease', 'applyWorkspaceOf']),
    generations: members(['newGeneration', 'makeEnvelope', 'bumpGeneration']),
    annotateContentHashes: port('annotateContentHashes'),
    assertConfigurationCreatesClear: port('assertConfigurationCreatesClear'),
    clock: port('clock'),
  };
  let read = false;
  const input = new Proxy({ spec: baseSpec(), opts: {}, deps: {} }, { get(target, key) { read = true; return target[key]; } });
  await assert.rejects(createChangedOnlyFlow(host).runChangedOnlyApply(input), (e) => e.code === 'PORT_MISSING' && e.ports.join() === 'sleep');
  assert.equal(read, false);
  assert.deepEqual(called, []);
});

// ---- A classified run (a spec that grants: engine/build/apply-run.js classifies it before admission) ----
// The apply classifies the flow read-only before it admits it, then hands the classification back. The run re-reads everything it decides
// on under its lease and stops, before it invalidates, claims or builds, when any of it moved: switching branches would run a writer the
// admission never saw.

const listing = (dir) => fs.readdirSync(dir).sort().map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]);
const classify = (dir, content, extra = {}) => flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classifyOnly: true, deps: baseDeps(dir, { readContent: readFor(content), ...extra }) });

test('classify: reads what the run decides on and writes nothing — no claim, invalidation, marker or build', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const before = listing(dir);
    const record = [];
    const c = await classify(dir, 'v2', { buildModelApp: stubBuild(record) });
    assert.deepStrictEqual({ decision: c.decision, selectedKeys: c.selectedKeys, observedGeneration: c.observedGeneration }, { decision: 'fast', selectedKeys: ['overview'], observedGeneration: 'g0' });
    assert.ok(Object.isFrozen(c));
    assert.deepStrictEqual(listing(dir), before, 'the classification leaves the workspace byte-identical');
    assert.strictEqual(record.length, 0);
  } finally { rm(dir); }
});

test('run: a classified no-op whose snapshot moved since is stopped before its no-op — nothing is built or invalidated', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const classified = await classify(dir, 'v1');
    assert.strictEqual(classified.decision, 'noop');
    seedEligible(dir, annotate(baseSpec(), 'v1'), 'g1');
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /changed since this run classified it/);
    assert.strictEqual(r.noop, undefined);
    assert.strictEqual(record.length, 0);
    const disk = store.readSnapshot(dir);
    assert.deepStrictEqual([disk.generation, disk.eligible], ['g1', true], 'the snapshot is left as it was found');
  } finally { rm(dir); }
});

test('run: a run classified as a no-op whose page content changed since is stopped, not switched to a pages-only apply', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const classified = await classify(dir, 'v1');
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v2') }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /changed since this run classified it/);
    assert.strictEqual(record.length, 0);
    assert.deepStrictEqual([store.readSnapshot(dir).generation, store.readSnapshot(dir).eligible], ['g0', true]);
  } finally { rm(dir); }
});

test('run: a classified pages-only apply uploads exactly the pages it was classified with', async () => {
  const dir = ws();
  try {
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const classified = await classify(dir, 'v2');
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v2'), resolveLiveIdentity: async () => { throw new Error('a classified run does not resolve its identity again'); } }) });
    assert.strictEqual(r.changedOnly.decision, 'fast');
    assert.deepStrictEqual(record[0].changedOnly.selectedKeys, ['overview']);
    assert.notStrictEqual(record[0].changedOnly.selectedKeys, classified.selectedKeys, 'the run hands the build its own copy');
  } finally { rm(dir); }
});

test('run: a classified first build does not claim over a snapshot file that appeared since and cannot be parsed', async () => {
  const dir = ws();
  try {
    const classified = await classify(dir, 'v1');
    assert.deepStrictEqual([classified.decision, classified.observedAbsent], ['full', true]);
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.ok, false);
    // Stopped where it compares what it observed (absent, now unreadable), before the claim that would also refuse it.
    assert.match(r.errors[0], /changed since this run classified it/);
    assert.strictEqual(record.length, 0);
    assert.strictEqual(fs.readFileSync(store.snapshotPath(dir), 'utf8'), '{ not json', 'the unreadable file is left for the maker, not replaced');
  } finally { rm(dir); }
});

test('classify (protected): an unreadable snapshot file is observed as present, not absent', async () => {
  const dir = ws();
  try {
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    const seen = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classifyOnly: true, managed: true, deps: baseDeps(dir) });
    assert.deepStrictEqual({ ...seen }, { observedGeneration: null, observedAbsent: false, observedState: 'unreadable' });
    const none = ws();
    try {
      const absent = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: none, apply: true }, classifyOnly: true, managed: true, deps: baseDeps(none) });
      assert.deepStrictEqual({ ...absent }, { observedGeneration: null, observedAbsent: true, observedState: 'absent' });
      assert.deepStrictEqual(fs.readdirSync(none), [], 'observing writes nothing');
    } finally { rm(none); }
  } finally { rm(dir); }
});

test('invalidateSnapshot fenced to an observed absence refuses a snapshot written since, and a file that cannot be read', () => {
  const dir = ws();
  try {
    assert.deepStrictEqual(store.invalidateSnapshot(dir, { expectAbsent: true }), { ok: true, reason: 'no snapshot to invalidate', generation: null });
    assert.strictEqual(fs.existsSync(store.snapshotPath(dir)), false);
    seedEligible(dir, annotate(baseSpec(), 'v1'));
    const moved = store.invalidateSnapshot(dir, { expectAbsent: true });
    assert.strictEqual(moved.ok, false);
    assert.strictEqual(store.readSnapshot(dir).eligible, true, 'a refused invalidation leaves the snapshot as it was');
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    assert.strictEqual(store.invalidateSnapshot(dir, { expectAbsent: true }).ok, false);
    assert.strictEqual(store.invalidateSnapshot(dir, { expectedGeneration: null }).ok, false, 'an unreadable file is not the generation-less snapshot observed');
  } finally { rm(dir); }
});

// ---- What a classified run observed of the snapshot: absent, readable (with its generation, which may be none) or unreadable ----
// The run compares the same three states under its lease, and the store compares them again inside its own operation: a run never claims
// or invalidates on the strength of a snapshot file it could not read.

const genlessSnapshot = (dir) => {
  const env = snap.makeEnvelope(LIVE, { generation: 'g-tmp' });
  delete env.generation;
  fs.writeFileSync(store.snapshotPath(dir), JSON.stringify(env));
};

test('run: a run classified over a snapshot file it could not read, which has since been removed, is stopped before it claims or builds', async () => {
  const dir = ws();
  try {
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    const classified = await classify(dir, 'v1');
    fs.rmSync(store.snapshotPath(dir));
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /changed since this run classified it/);
    assert.strictEqual(record.length, 0);
    assert.deepStrictEqual(fs.readdirSync(dir), [], 'nothing was claimed');
  } finally { rm(dir); }
});

test('run: a run without a live identity, classified over a snapshot file it could not read that has since been removed, is stopped before it claims', async () => {
  const dir = ws();
  try {
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    const noLive = { resolveLiveIdentity: async () => null };
    const classified = await classify(dir, 'v1', noLive);
    assert.strictEqual(classified.decision, 'full');
    fs.rmSync(store.snapshotPath(dir));
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1'), ...noLive }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /changed since this run classified it/);
    assert.strictEqual(record.length, 0);
    assert.deepStrictEqual(fs.readdirSync(dir), [], 'nothing was claimed');
  } finally { rm(dir); }
});

test('run: a run classified over no snapshot, where a readable snapshot without a generation has since appeared, is stopped before it invalidates it', async () => {
  const dir = ws();
  try {
    const classified = await classify(dir, 'v1');
    assert.strictEqual(classified.decision, 'full');
    genlessSnapshot(dir);
    const before = fs.readFileSync(store.snapshotPath(dir), 'utf8');
    const record = [];
    const r = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1') }) });
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /changed since this run classified it/);
    assert.strictEqual(record.length, 0);
    assert.strictEqual(fs.readFileSync(store.snapshotPath(dir), 'utf8'), before, 'the snapshot is left as it was found');
  } finally { rm(dir); }
});

test('classify: the snapshot is observed as absent, readable with its generation, or unreadable — on the protected branch too', async () => {
  const dir = ws();
  try {
    const observe = async (managed) => {
      const seen = await flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classifyOnly: true, ...(managed ? { managed: true } : {}), deps: baseDeps(dir, { readContent: readFor('v1') }) });
      return [seen.observedState, seen.observedGeneration];
    };
    for (const managed of [false, true]) {
      if (fs.existsSync(store.snapshotPath(dir))) fs.rmSync(store.snapshotPath(dir));
      assert.deepStrictEqual(await observe(managed), ['absent', null], `absent (managed ${managed})`);
      fs.writeFileSync(store.snapshotPath(dir), '{ not json');
      assert.deepStrictEqual(await observe(managed), ['unreadable', null], `unreadable (managed ${managed})`);
      genlessSnapshot(dir);
      assert.deepStrictEqual(await observe(managed), ['readable', null], `readable without a generation (managed ${managed})`);
      seedEligible(dir, annotate(baseSpec(), 'v1'), 'g7');
      assert.deepStrictEqual(await observe(managed), ['readable', 'g7'], `readable (managed ${managed})`);
    }
  } finally { rm(dir); }
});

test('invalidateSnapshot fenced to an observation compares absent, readable generation and unreadable inside its own operation, and never invalidates over an unreadable one', () => {
  const dir = ws();
  try {
    const unreadable = { expectObserved: { state: 'unreadable', generation: null } };
    const absent = { expectObserved: { state: 'absent', generation: null } };
    const genless = { expectObserved: { state: 'readable', generation: null } };
    genlessSnapshot(dir);
    const before = fs.readFileSync(store.snapshotPath(dir), 'utf8');
    assert.strictEqual(store.invalidateSnapshot(dir, unreadable).ok, false, 'an unreadable observation never invalidates, even a file readable since');
    assert.strictEqual(store.invalidateSnapshot(dir, absent).ok, false, 'an observed absence does not invalidate a snapshot that appeared since');
    assert.strictEqual(fs.readFileSync(store.snapshotPath(dir), 'utf8'), before, 'a refused invalidation leaves the file as it was');
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    assert.strictEqual(store.invalidateSnapshot(dir, unreadable).ok, false, 'an unreadable observation of a file still unreadable does not invalidate');
    assert.strictEqual(store.invalidateSnapshot(dir, genless).ok, false, 'a file unreadable since is not the readable snapshot observed');
    assert.strictEqual(fs.readFileSync(store.snapshotPath(dir), 'utf8'), '{ not json');
    fs.rmSync(store.snapshotPath(dir));
    assert.strictEqual(store.invalidateSnapshot(dir, unreadable).ok, false, 'an unreadable observation of a file removed since does not count as absent');
    assert.deepStrictEqual(store.invalidateSnapshot(dir, absent), { ok: true, reason: 'no snapshot to invalidate', generation: null });
    genlessSnapshot(dir);
    const inv = store.invalidateSnapshot(dir, genless);
    assert.strictEqual(inv.ok, true, 'the readable generation-less snapshot observed is the one invalidated');
    assert.strictEqual(store.readSnapshot(dir).eligible, false);
    assert.strictEqual(store.invalidateSnapshot(dir, genless).ok, false, 'its generation has rotated, so the observation no longer holds');
  } finally { rm(dir); }
});

// ---- A classified run claims a first baseline only over the absence it was classified on ----
// The claim is the last step before a first full build, and the store proves the absence under its own lease. That proof alone does not
// tell an absence the run classified from a snapshot file removed just before the claim: the run was decided on that file (or on not
// being able to read it), so it does not claim the workspace as having none.

// The snapshot file is removed at the final claim: after every comparison the run makes, immediately before the store takes its lease.
async function removedAtClaim(dir, fn) {
  const claim = store.claimBaselineSnapshot;
  const claims = [];
  store.claimBaselineSnapshot = (...args) => { claims.push(args[0]); fs.rmSync(store.snapshotPath(dir), { force: true }); return claim(...args); };
  try { return { r: await fn(), claims }; } finally { store.claimBaselineSnapshot = claim; }
}

test('run: a run classified over a snapshot file it could not read does not claim a first baseline when that file is removed at the claim', async () => {
  const dir = ws();
  try {
    fs.writeFileSync(store.snapshotPath(dir), '{ not json');
    const classified = await classify(dir, 'v1');
    assert.strictEqual(classified.observedState, 'unreadable');
    const record = [];
    const before = fs.readFileSync(store.snapshotPath(dir), 'utf8');
    const { r, claims } = await removedAtClaim(dir, () => flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1') }) }));
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /does not claim the workspace as having none/);
    assert.strictEqual(record.length, 0, 'no build ran');
    assert.strictEqual(claims.length, 0, 'no first baseline was claimed');
    if (fs.existsSync(store.snapshotPath(dir))) assert.strictEqual(fs.readFileSync(store.snapshotPath(dir), 'utf8'), before, 'the snapshot file is as it was');
  } finally { rm(dir); }
});

test('run: a run without a live identity, classified over a readable snapshot without a generation, does not claim a first baseline when that snapshot is removed at the claim', async () => {
  const dir = ws();
  try {
    genlessSnapshot(dir);
    const noLive = { resolveLiveIdentity: async () => null };
    const classified = await classify(dir, 'v1', noLive);
    assert.deepStrictEqual([classified.decision, classified.observedState, classified.observedGeneration], ['full', 'readable', null]);
    const record = [];
    const before = fs.readFileSync(store.snapshotPath(dir), 'utf8');
    const { r, claims } = await removedAtClaim(dir, () => flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1'), ...noLive }) }));
    assert.strictEqual(r.ok, false);
    assert.match(r.errors[0], /does not claim the workspace as having none/);
    assert.strictEqual(record.length, 0, 'no build ran');
    assert.strictEqual(claims.length, 0, 'no first baseline was claimed');
    if (fs.existsSync(store.snapshotPath(dir))) assert.strictEqual(fs.readFileSync(store.snapshotPath(dir), 'utf8'), before, 'the snapshot file is as it was');
  } finally { rm(dir); }
});

test('run: a run classified over no snapshot still claims its first baseline at the claim, under the store lease', async () => {
  const dir = ws();
  try {
    const classified = await classify(dir, 'v1');
    assert.deepStrictEqual([classified.decision, classified.observedState], ['full', 'absent']);
    const record = [];
    const { r, claims } = await removedAtClaim(dir, () => flow.runChangedOnlyApply({ spec: baseSpec(), opts: { workspaceDir: dir, apply: true }, classified, deps: baseDeps(dir, { record, buildModelApp: stubBuild(record), readContent: readFor('v1') }) }));
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.strictEqual(claims.length, 1, 'the absence it was classified on is claimed once');
    assert.strictEqual(record.length, 1, 'the build ran');
  } finally { rm(dir); }
});
