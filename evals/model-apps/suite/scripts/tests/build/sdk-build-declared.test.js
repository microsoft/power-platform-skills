'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Declared reconciliation through the whole build: runSdkBuild over the REAL vendored SDK and the stateful fake environment
// (helpers/fake-app-build-org.js), so what is asserted is what reached the wire. Covers the declared view and chart branches
// (views[].reconcile / charts[].reconcile "declared"), Quick Find (entities[].quickFind), keyed commands, the creation port,
// the approvals a refusal names, settlement (a result that is not clean is reported and never published) and the run-wide table
// publication barrier (a table with a failed declared write is not published by any later publish in the run).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { standIn } = require('../helpers/sdk-views.js'); // a stand-in for an SDK member, where the plugin reads it
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild, previewTargetOf } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { authorizationKeys } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const ENTITIES = {
  contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_kind: 'Picklist' } },
  contoso_other: { attributes: { contoso_name: 'String', contoso_code: 'String' } },
};

const table = (schemaName, extra = {}) => ({
  schemaName, displayName: schemaName, existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }], ...extra,
});

function makeSpec(extra = {}) {
  return {
    solution: { uniqueName: 'ContosoDeclared', displayName: 'Contoso Declared', publisherPrefix: 'contoso' },
    app: { name: 'Declared Views', uniqueName: 'contoso_declaredviews' },
    entities: [table('contoso_item'), table('contoso_other')],
    views: [],
    charts: [],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
    ...extra,
  };
}

const declaredView = (over = {}) => ({ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_code'], ...over });
const declaredChart = (over = {}) => ({ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared', ...over });

function newOrg() {
  const org = createFakeBuildOrg({ entities: ENTITIES });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-build-declared-'));
  dirs.push(dir);
  return { org, dir };
}

// One build over a fresh SDK on the same workspace folder, as the CLI's durable workspace is reused by a re-run.
async function build({ org, dir }, spec, opts = {}) {
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: org.httpClient });
  await sdk.initWorkspace();
  const mark = org.calls.length;
  const warns = [];
  let out;
  let err;
  try {
    out = await runSdkBuild(spec, { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: org.origin, warn: (w) => warns.push(w), ...opts });
  } catch (e) {
    err = e;
  }
  const calls = org.calls.slice(mark);
  return {
    out, err, warns, calls,
    writes: calls.filter((c) => c.method !== 'GET'),
    tablePublishes: org.tablePublishes(mark),
    named: (t) => org.tablePublishes(mark).filter((names) => names.includes(t)).length,
  };
}

// A port that records each call and each execute, over the build's own allocation.
function spyCreates() {
  const runs = [];
  const base = createPassthroughCreates();
  return {
    runs,
    run: async (request, execute) => {
      const entry = { kind: request.kind, key: request.key, executes: 0, id: null };
      runs.push(entry);
      const out = await base.run(request, async (ids) => { entry.executes += 1; entry.id = ids.id; return execute(ids); });
      return out;
    },
  };
}

const viewRows = (org) => org.fake.rows('savedqueries').map((r) => r.data);

test('a new declared view goes through the creation port once, keeps the id the port allocated, and is published once without the publish phase', async () => {
  const env = newOrg();
  const creates = spyCreates();
  const r = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views'], creates });
  assert.equal(r.err, undefined, r.err && r.err.message);
  assert.deepEqual(creates.runs.map((x) => [x.kind, x.key, x.executes]), [['view', 'contoso_item/Declared Items', 1]]);
  assert.equal(r.out.created.views['contoso_item|Declared Items'], creates.runs[0].id);
  assert.ok(viewRows(env.org).some((v) => v.savedqueryid === creates.runs[0].id && v.name === 'Declared Items'));
  assert.equal(r.writes.filter((c) => c.method === 'POST' && c.path.startsWith('/savedqueries')).length, 1);
  assert.equal(r.writes.filter((c) => c.path === '/AddSolutionComponent').length, 1);
  assert.equal(r.named('contoso_item'), 1);
});

test('a new declared view with the publish phase is published once, in the phase-8 envelope', async () => {
  const env = newOrg();
  const r = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views', 'publish'], publish: true });
  assert.equal(r.err, undefined, r.err && r.err.message);
  assert.equal(r.named('contoso_item'), 1);
});

test('a declared view rebuilt unchanged writes nothing; a changed one over an unbound view needs the adopt approval the halt names', async () => {
  const env = newOrg();
  const first = await build(env, makeSpec({ views: [declaredView({ columns: ['contoso_name'] })] }), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);

  const again = await build(env, makeSpec({ views: [declaredView({ columns: ['contoso_name'] })] }), { phases: ['views'] });
  assert.equal(again.err, undefined, again.err && again.err.message);
  assert.deepEqual(again.writes, []);

  // No managed-binding store is wired, so the view the first run created is unbound: a change to it is an adoption.
  const changed = makeSpec({ views: [declaredView()] });
  const refused = await build(env, changed, { phases: ['views'] });
  assert.ok(refused.err, 'the refused view halts the run');
  assert.equal(refused.err.code, 'view-adoption-not-authorized');
  assert.match(refused.err.message, /--authorize "adopt:view:contoso_item\/Declared Items"/);
  assert.deepEqual(refused.err.incomplete.map((x) => x.code), ['view-adoption-not-authorized']);
  assert.deepEqual(refused.writes, []);

  const adopted = await build(env, changed, { phases: ['views'], authorizedAdoption: approvals(changed, 'adopt:view:contoso_item/Declared Items').adopt });
  assert.equal(adopted.err, undefined, adopted.err && adopted.err.message);
  assert.equal(adopted.writes.filter((c) => c.method === 'PATCH' && /^\/savedqueries\(/.test(c.path)).length, 1);
  assert.equal(adopted.named('contoso_item'), 1);

  // Removing a column the view shows is destructive: the halt names the flag that approves it, and nothing is written.
  const narrowed = await build(env, makeSpec({ views: [declaredView({ columns: ['contoso_name'] })] }), { phases: ['views'], authorizedAdoption: new Set(['view:contoso_item/Declared Items']) });
  assert.equal(narrowed.err && narrowed.err.code, 'view-columns-removal-not-authorized');
  assert.match(narrowed.err.message, /--allow-destructive/);
  assert.deepEqual(narrowed.writes, []);
});

test('a declared view that has a key of its own: each stop prints an approval that says so, and the command line takes exactly that', async () => {
  const env = newOrg();
  const spec = (columns) => makeSpec({ views: [declaredView({ key: 'Contoso_item/Declared Items', columns })] });
  const first = await build(env, spec(['contoso_name']), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const wide = spec(['contoso_name', 'contoso_code']);
  const refused = await build(env, wide, { phases: ['views'] });
  assert.match(refused.err.message, /--authorize "adopt:view:key:Contoso_item\/Declared Items"/);
  const { adopt } = approvals(wide, 'adopt:view:key:Contoso_item/Declared Items');
  const { sdk } = await resetSdk(env, false);
  const id = first.out.created.views['contoso_item|Declared Items'];
  await sdk.fetchArtifact('view', id);
  await sdk.updateElement('view', id, '/description', 'A local edit');
  const unsent = await build(env, wide, { phases: ['views'], sdk, authorizedAdoption: adopt });
  assert.match(unsent.err.message, /--authorize "overwrite:view:key:Contoso_item\/Declared Items"/);
  const done = await build(env, wide, { phases: ['views'], sdk, authorizedAdoption: adopt, authorizedOverwrite: approvals(wide, 'overwrite:view:key:Contoso_item/Declared Items').overwrite });
  assert.equal(done.err, undefined, done.err && done.err.message);
});

test('a declared view whose name an existing view already holds is refused before any write, with no create and no solution add', async () => {
  const env = newOrg();
  await build(env, makeSpec({ views: [{ entity: 'contoso_item', name: 'Declared Items', columns: ['contoso_name'] }] }), { phases: ['views'] });
  const creates = spyCreates();
  const r = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views'], creates });
  assert.equal(r.err && r.err.code, 'view-adoption-not-authorized');
  assert.deepEqual(creates.runs, []);
  assert.deepEqual(r.writes, []);
});

test('chart parity: a declared chart without a title is published exactly as a legacy chart in the same phase set', async () => {
  for (const [phases, publish, expected] of [[['charts', 'publish'], true, 1], [['charts', 'publish'], false, 0], [['charts'], false, 0]]) {
    const counts = [];
    for (const chart of [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind' }, declaredChart()]) {
      const env = newOrg();
      const r = await build(env, makeSpec({ charts: [chart] }), { phases, publish });
      assert.equal(r.err, undefined, r.err && r.err.message);
      counts.push(r.named('contoso_item'));
    }
    assert.deepEqual(counts, [expected, expected], `${phases.join('+')} publish=${publish}`);
  }
});

test('a new declared chart goes through the creation port and keeps the id the port allocated', async () => {
  const env = newOrg();
  const creates = spyCreates();
  const r = await build(env, makeSpec({ charts: [declaredChart()] }), { phases: ['charts'], creates });
  assert.equal(r.err, undefined, r.err && r.err.message);
  assert.deepEqual(creates.runs.map((x) => [x.kind, x.key, x.executes]), [['chart', 'contoso_item/By Kind', 1]]);
  assert.equal(r.out.created.charts['contoso_item|By Kind'], creates.runs[0].id);
});

test('barrier: a declared chart that ends refused withholds its table from every later publish; another table is still published once', async () => {
  for (const publish of [true, false]) {
    const env = newOrg();
    const spec = makeSpec({
      views: [{ entity: 'contoso_other', name: 'Other Items', columns: ['contoso_name', 'contoso_code'], reconcile: 'declared' }],
      // A new chart cannot store a title, so the titled chart is created but never settles; its sibling on the same table is clean.
      charts: [declaredChart({ title: 'Kinds' }), { entity: 'contoso_item', name: 'Plain', chartType: 'Pie', groupBy: 'contoso_kind' }],
    });
    const r = await build(env, spec, { phases: ['views', 'charts', 'publish'], publish });
    assert.ok(r.err, `publish=${publish}: the run halts`);
    assert.ok(r.err.incomplete.some((x) => x.code === 'chart-title-not-stored'), JSON.stringify(r.err.incomplete));
    assert.equal(r.named('contoso_item'), 0, `publish=${publish}: ${JSON.stringify(r.tablePublishes)}`);
    assert.equal(r.named('contoso_other'), 1, `publish=${publish}: ${JSON.stringify(r.tablePublishes)}`);
    assert.equal(r.writes.filter((c) => c.path === '/AddSolutionComponent').length >= 2, true, 'the created charts still join the solution');
  }
});

// The fake answers no per-table attribute list; the SDK reads one to choose each find column's search template.
function answerAttributes(org, names) {
  return org.intercept((c) => c.method === 'GET' && /^\/EntityDefinitions\(LogicalName='contoso_item'\)\/Attributes/.test(c.path),
    () => ({ status: 200, headers: {}, body: { value: names.map((LogicalName) => ({ LogicalName, AttributeType: 'String' })) } }));
}

async function seedQuickFind(org, columns) {
  const base = `${org.origin}/api/data/v9.0`;
  const conds = columns.map((c) => `<condition attribute="${c}" operator="like" value="{0}"/>`).join('');
  const fetchxml = `<fetch version="1.0" mapping="logical"><entity name="contoso_item"><attribute name="contoso_name"/><filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter><filter type="or" isquickfindfields="1">${conds}</filter></entity></fetch>`;
  await org.fake.httpClient.post(`${base}/savedqueries`, { savedqueryid: randomUUID(), name: 'Quick Find Active Items', returnedtypecode: 'contoso_item', querytype: 4, isdefault: true, fetchxml,
    layoutxml: '<grid name="resultset" object="10001" jump="contoso_name" select="1" icon="1" preview="1"><row name="result" id="contoso_itemid"><cell name="contoso_name" width="300"/></row></grid>' });
  await org.fake.httpClient.post(`${base}/PublishXml`, { ParameterXml: '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>' });
}

const quickFindSpec = (findColumns) => makeSpec({ entities: [table('contoso_item', { quickFind: { findColumns }, enrichDefaultViews: false }), table('contoso_other')] });

test('Quick Find alone publishes its table exactly once, with and without the publish phase, and nothing when the list already matches', async () => {
  for (const [phases, publish] of [[['views'], false], [['views', 'publish'], true]]) {
    const env = newOrg();
    await seedQuickFind(env.org, ['contoso_name']);
    answerAttributes(env.org, ['contoso_name', 'contoso_code']);
    const r = await build(env, quickFindSpec(['contoso_name', 'contoso_code']), { phases, publish });
    assert.equal(r.err, undefined, r.err && r.err.message);
    assert.equal(r.named('contoso_item'), 1, `${phases.join('+')}: ${JSON.stringify(r.tablePublishes)}`);
    const again = await build(env, quickFindSpec(['contoso_name', 'contoso_code']), { phases, publish });
    assert.equal(again.err, undefined, again.err && again.err.message);
    assert.deepEqual(again.writes.filter((c) => c.path !== '/PublishXml'), []);
    assert.equal(again.named('contoso_item'), 0);
  }
});

test('a Quick Find list the SDK refuses is reported, publishes nothing, and is refused again on a re-run over the same workspace', async () => {
  const env = newOrg();
  await seedQuickFind(env.org, ['contoso_name']);
  answerAttributes(env.org, ['contoso_name']);
  for (let run = 0; run < 2; run += 1) {
    const r = await build(env, quickFindSpec(['contoso_name', 'contoso_code']), { phases: ['views'] });
    assert.equal(r.err && r.err.code, 'quick-find-rejected', `run ${run + 1}`);
    assert.deepEqual(r.writes, [], `run ${run + 1}`);
  }
});

// An SDK over the build's workspace whose reset reads (fetchArtifact with overwrite) can be made to fail, counting each.
async function resetSdk({ org, dir }, failResets) {
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: org.httpClient });
  await sdk.initWorkspace();
  const resets = { count: 0 };
  const fetch = sdk.fetchArtifact;
  standIn(sdk, { fetchArtifact: async (kind, id, options) => {
    if (options && options.overwrite) {
      resets.count += 1;
      if (failResets) throw Object.assign(new Error('reset read temporarily unavailable'), { code: 'ECONNRESET' });
    }
    return fetch.call(sdk, kind, id, options);
  } });
  return { sdk, resets };
}

// The workspace copy of a declared view, chart or Quick Find view that differs from the SDK's snapshot of the server's is never planned
// over and never reset by the build: a diff says that something changed, not who changed it. The item is refused before any write, the
// copy is kept as it is, and the refusal names the two ways on (refresh the copy, or approve replacing it).
const UNSENT = 'workspace-copy-unsent-edits';

// The approvals a maker gets by passing the given --authorize keys to the CLI.
function approvals(spec, ...keys) {
  const r = authorizationKeys(keys.flatMap((k) => ['--authorize', k]), spec);
  assert.equal(r.error, null);
  return r;
}

test('a refused Quick Find list whose copy reset failed is refused on the next run for its local copy, never read as already stored', async () => {
  const env = newOrg();
  await seedQuickFind(env.org, ['contoso_name']);
  answerAttributes(env.org, ['contoso_name']);
  const spec = quickFindSpec(['contoso_name', 'contoso_code']);
  const failing = await resetSdk(env, true);
  const first = await build(env, spec, { phases: ['views'], sdk: failing.sdk });
  assert.equal(first.err && first.err.code, 'quick-find-rejected');
  assert.equal(failing.resets.count, 1, 'the apply tried to reset the copy of its own unsent edit');

  // The next run finds a copy that differs from the server's: refused before any write, and the copy is not reset.
  const working = await resetSdk(env, false);
  const again = await build(env, spec, { phases: ['views'], sdk: working.sdk });
  assert.equal(again.err && again.err.code, UNSENT, 'a reset that failed cannot certify a list the server never stored');
  assert.match(again.err.message, /Quick Find on contoso_item: workspace-copy-unsent-edits — the local copy of the Quick Find view .* differs from the server's/);
  assert.match(again.err.message, /--authorize overwrite:quickfind:contoso_item(?![\w/])/);
  assert.deepEqual(again.writes, []);
  assert.equal(working.resets.count, 0, 'the local copy is never reset without the approval');
  assert.equal(again.named('contoso_item'), 0);
  assert.notEqual((await working.sdk.diffArtifact('view', viewRows(env.org).find((v) => v.querytype === 4).savedqueryid)).changes.length, 0, 'the copy is kept');

  // With the approval the copy is replaced by the server's and the list planned over it: refused for the list again, nothing written.
  const approved = await resetSdk(env, false);
  const replaced = await build(env, spec, { phases: ['views'], sdk: approved.sdk, authorizedOverwrite: approvals(spec, 'overwrite:quickfind:contoso_item').overwrite });
  assert.equal(replaced.err && replaced.err.code, 'quick-find-rejected');
  assert.deepEqual(replaced.writes, []);
  assert.equal(approved.resets.count, 2, 'the approved replacement, then the reset of this run\'s own refused edit');

  // An approved replacement whose read fails is not applied either, and says so.
  await build(env, spec, { phases: ['views'], sdk: (await resetSdk(env, true)).sdk });
  const blocked = await build(env, spec, { phases: ['views'], sdk: (await resetSdk(env, true)).sdk, authorizedOverwrite: approvals(spec, 'overwrite:quickfind:contoso_item').overwrite });
  assert.equal(blocked.err && blocked.err.code, UNSENT);
  assert.deepEqual(blocked.writes, []);
  assert.equal(blocked.named('contoso_item'), 0);
});

test('a copy whose comparison with the server\'s cannot be made is refused, never trusted: a diff that throws, or an SDK without one', async () => {
  const env = newOrg();
  await seedQuickFind(env.org, ['contoso_name']);
  answerAttributes(env.org, ['contoso_name']);
  const spec = quickFindSpec(['contoso_name', 'contoso_code']);
  const first = await build(env, spec, { phases: ['views'], sdk: (await resetSdk(env, true)).sdk });
  assert.equal(first.err && first.err.code, 'quick-find-rejected');
  const stored = () => viewRows(env.org).find((v) => v.querytype === 4).fetchxml;
  const before = stored();
  for (const [name, diffArtifact] of [
    ['a diff read that fails', async () => { throw Object.assign(new Error('workspace diff read EIO'), { code: 'EIO' }); }],
    ['no diff', undefined],
    ['a diff with no list of changes', async () => ({})],
  ]) {
    const { sdk, resets } = await resetSdk(env, false);
    standIn(sdk, { diffArtifact });
    const r = await build(env, spec, { phases: ['views'], sdk });
    assert.equal(r.err && r.err.code, UNSENT, name);
    assert.match(r.err.message, /could not be compared with the server's/, name);
    assert.deepEqual(r.writes, [], name);
    assert.equal(resets.count, 0, name);
  }
  assert.equal(stored(), before);

  // The same holds over a clean copy: no proof of a clean copy is no clean copy. The control: the real diff lets it through.
  const clean = newOrg();
  await seedQuickFind(clean.org, ['contoso_name']);
  answerAttributes(clean.org, ['contoso_name', 'contoso_code']);
  const { sdk } = await resetSdk(clean, false);
  standIn(sdk, { diffArtifact: async () => { throw new Error('EIO'); } });
  const unproven = await build(clean, spec, { phases: ['views'], sdk });
  assert.equal(unproven.err && unproven.err.code, UNSENT);
  assert.deepEqual(unproven.writes, []);
  const proven = await build(clean, spec, { phases: ['views'] });
  assert.equal(proven.err, undefined, proven.err && proven.err.message);
  assert.equal(proven.writes.filter((c) => c.method === 'PATCH' && /^\/savedqueries\(/.test(c.path)).length, 1);
});

test('a declared view whose copy holds an unsent edit is refused and kept; with the overwrite approval it is planned over the server\'s copy and written', async () => {
  const env = newOrg();
  const first = await build(env, makeSpec({ views: [declaredView({ columns: ['contoso_name'] })] }), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const id = first.out.created.views['contoso_item|Declared Items'];

  // An interrupted run: the column is added to the workspace copy and never pushed.
  const { sdk } = await resetSdk(env, false);
  await sdk.fetchArtifact('view', id);
  const copy = await sdk.getArtifact('view', id);
  await sdk.updateElement('view', id, '/columns', [...copy.columns, { ...copy.columns[0], name: 'contoso_code' }]);
  const stored = () => viewRows(env.org).find((v) => v.savedqueryid === id).layoutxml;
  assert.doesNotMatch(stored(), /contoso_code/);

  const adopt = new Set(['view:contoso_item/Declared Items']);
  const refused = await resetSdk(env, false);
  const r = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views'], authorizedAdoption: adopt, sdk: refused.sdk });
  assert.equal(r.err && r.err.code, UNSENT);
  assert.match(r.err.message, /view contoso_item\/Declared Items: workspace-copy-unsent-edits/);
  assert.match(r.err.message, /--authorize "overwrite:view:contoso_item\/Declared Items"/);
  assert.equal(refused.resets.count, 0);
  assert.deepEqual(r.writes, []);
  assert.ok((await refused.sdk.getArtifact('view', id)).columns.some((c) => c.name === 'contoso_code'), 'the local edit is kept');
  assert.doesNotMatch(stored(), /contoso_code/);

  const working = await resetSdk(env, false);
  const approved = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views'], authorizedAdoption: adopt, authorizedOverwrite: adopt, sdk: working.sdk });
  assert.equal(approved.err, undefined, approved.err && approved.err.message);
  assert.equal(working.resets.count, 1);
  assert.equal(approved.writes.filter((c) => c.method === 'PATCH' && /^\/savedqueries\(/.test(c.path)).length, 1, 'the column is sent, not taken as already there');
  assert.match(stored(), /contoso_code/);

  // A clean copy is planned as before: no reset read, and nothing written.
  const clean = await resetSdk(env, false);
  const again = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views'], authorizedAdoption: adopt, sdk: clean.sdk });
  assert.equal(again.err, undefined, again.err && again.err.message);
  assert.equal(clean.resets.count, 0);
  assert.deepEqual(again.writes, []);
});

test('a declared view edit the SDK does not save says nothing was sent only when that is known: a push answered as not saved does not say, a validation error thrown before a request does', async () => {
  const env = newOrg();
  const first = await build(env, makeSpec({ views: [declaredView({ columns: ['contoso_name'] })] }), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const invalid = Object.assign(new Error('the view is not valid'), { code: 'VALIDATION_ERROR', issues: [{ rule: 'view-column-unresolved' }] });
  for (const [pushArtifact, said] of [
    [async (type, id) => ({ type, id, saved: false }), 'the SDK did not save the view edit (whether a request was sent is not known)'],
    [async () => { throw invalid; }, 'the SDK refused the view edit before anything was sent'],
  ]) {
    const { sdk } = await resetSdk(env, false);
    standIn(sdk, { pushArtifact });
    // The first refusal's edit can be left in the local copy: the overwrite approval plans the second over the server's.
    const adopt = new Set(['view:contoso_item/Declared Items']);
    const r = await build(env, makeSpec({ views: [declaredView()] }), { phases: ['views'], authorizedAdoption: adopt, authorizedOverwrite: adopt, sdk });
    assert.equal(r.err && r.err.code, 'view-rejected', r.err && r.err.message);
    assert.ok(r.err.message.includes(`view-rejected \u2014 ${said}`), r.err.message);
    assert.deepEqual(r.writes, []);
  }
});

test('a maker\'s local edit the spec does not declare is never discarded: an unchanged declared rebuild refuses, and only the approval replaces it', async () => {
  const env = newOrg();
  const spec = makeSpec({ views: [declaredView({ columns: ['contoso_name'] })] });
  const first = await build(env, spec, { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const id = first.out.created.views['contoso_item|Declared Items'];
  const { sdk, resets } = await resetSdk(env, false);
  await sdk.fetchArtifact('view', id);
  await sdk.updateElement('view', id, '/description', 'Unsaved maker description outside the declared spec');

  const r = await build(env, spec, { phases: ['views'], sdk });
  assert.equal(r.err && r.err.code, UNSENT);
  assert.deepEqual(r.writes, []);
  assert.equal(resets.count, 0);
  assert.equal((await sdk.getArtifact('view', id)).description, 'Unsaved maker description outside the declared spec');
  assert.deepEqual((await sdk.diffArtifact('view', id)).changes.map((c) => c.pointer), ['/description']);

  // The maker approves replacing the local copy: the server's description comes back, and nothing is written.
  const approved = await build(env, spec, { phases: ['views'], sdk, authorizedOverwrite: approvals(spec, 'overwrite:view:contoso_item/Declared Items').overwrite });
  assert.equal(approved.err, undefined, approved.err && approved.err.message);
  assert.deepEqual(approved.writes, []);
  assert.equal(resets.count, 1);
  assert.doesNotMatch(String((await sdk.getArtifact('view', id)).description || ''), /Unsaved maker/);
});

test('a declared chart whose copy holds a local edit is refused before any write and kept', async () => {
  const env = newOrg();
  const spec = makeSpec({ charts: [declaredChart()] });
  const first = await build(env, spec, { phases: ['charts'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const id = first.out.created.charts['contoso_item|By Kind'];
  assert.ok(id, JSON.stringify(first.out.created.charts));
  const { sdk, resets } = await resetSdk(env, false);
  await sdk.fetchArtifact('chart', id);
  await sdk.updateElement('chart', id, '/description', 'Unsaved maker note');
  const r = await build(env, spec, { phases: ['charts'], sdk });
  assert.equal(r.err && r.err.code, UNSENT);
  assert.match(r.err.message, /chart contoso_item\/By Kind: workspace-copy-unsent-edits/);
  assert.match(r.err.message, /--authorize "overwrite:chart:contoso_item\/By Kind"/);
  assert.deepEqual(r.writes, []);
  assert.equal(resets.count, 0);
  assert.equal((await sdk.getArtifact('chart', id)).description, 'Unsaved maker note');

  // Following the printed key replaces the local copy with the server's.
  const approved = await build(env, spec, { phases: ['charts'], sdk, authorizedOverwrite: approvals(spec, 'overwrite:chart:contoso_item/By Kind').overwrite });
  assert.equal(approved.err, undefined, approved.err && approved.err.message);
  assert.deepEqual(approved.writes, []);
  assert.equal(resets.count, 1);
  assert.doesNotMatch(String((await sdk.getArtifact('chart', id)).description || ''), /Unsaved maker/);
});

// Approvals are typed by family (view:, chart:, quickfind:): a view, a chart and a table's Quick Find view can share one
// <table>/<name>, and an approval given for one of them must never replace or adopt another.
function recordResets(sdk) {
  const ids = [];
  const fetch = sdk.fetchArtifact;
  standIn(sdk, { fetchArtifact: async (kind, id, options) => {
    if (options && options.overwrite) ids.push(`${kind} ${id}`);
    return fetch.call(sdk, kind, id, options);
  } });
  return ids;
}

test('the Quick Find overwrite approval replaces only the Quick Find view\'s copy, never a declared view named quickFind on the same table', async () => {
  const env = newOrg();
  await seedQuickFind(env.org, ['contoso_name']);
  const spec = quickFindSpec(['contoso_name']);
  spec.views = [declaredView({ name: 'quickFind', columns: ['contoso_name'], activeOnly: false })];
  assert.deepEqual(validateAppSpec(spec).errors, []);
  const first = await build(env, spec, { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const ordinaryId = first.out.created.views['contoso_item|quickFind'];
  const quickFindId = viewRows(env.org).find((v) => v.querytype === 4).savedqueryid;
  assert.ok(ordinaryId && ordinaryId !== quickFindId);
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(env.dir), instanceUrl: env.org.origin, httpClient: env.org.httpClient });
  await sdk.initWorkspace();
  for (const [id, note] of [[ordinaryId, 'Keep my ordinary view note'], [quickFindId, 'Replace my Quick Find note']]) {
    await sdk.fetchArtifact('view', id);
    await sdk.updateElement('view', id, '/description', note);
  }
  const refused = await build(env, spec, { phases: ['views'], sdk });
  assert.equal(refused.err && refused.err.code, UNSENT);
  assert.match(refused.err.message, /view contoso_item\/quickFind: workspace-copy-unsent-edits.*--authorize overwrite:view:contoso_item\/quickFind/);
  assert.match(refused.err.message, /Quick Find on contoso_item: workspace-copy-unsent-edits.*--authorize overwrite:quickfind:contoso_item/);

  const resets = recordResets(sdk);
  const r = await build(env, spec, { phases: ['views'], sdk, authorizedOverwrite: approvals(spec, 'overwrite:quickfind:contoso_item').overwrite });
  assert.equal(r.err && r.err.code, UNSENT, 'the ordinary view stays refused');
  assert.deepEqual(r.err.incomplete.map((x) => x.code), [UNSENT]);
  assert.deepEqual(resets, [`view ${quickFindId}`], 'only the Quick Find view\'s copy is replaced');
  assert.deepEqual(r.writes, []);
  assert.equal((await sdk.getArtifact('view', ordinaryId)).description, 'Keep my ordinary view note');
  assert.doesNotMatch(String((await sdk.getArtifact('view', quickFindId)).description || ''), /Replace my Quick Find note/);
});

test('a declared view and a declared chart with the same table and name: each typed approval reaches only its own artifact', async () => {
  const env = newOrg();
  const spec = makeSpec({ views: [declaredView({ name: 'By Kind', columns: ['contoso_name'] })], charts: [declaredChart()] });
  const first = await build(env, spec, { phases: ['views', 'charts'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const viewId = first.out.created.views['contoso_item|By Kind'];
  const chartId = first.out.created.charts['contoso_item|By Kind'];
  assert.ok(viewId && chartId);
  const untyped = authorizationKeys(['--authorize', 'overwrite:contoso_item/By Kind'], spec);
  assert.match(untyped.error, /could approve more than one declared artifact.*overwrite:view:contoso_item\/By Kind or overwrite:chart:contoso_item\/By Kind/);

  // Unbound and changed, both ask for adoption, each with its own key; adopting the chart adopts only the chart.
  const changed = makeSpec({ views: [declaredView({ name: 'By Kind' })], charts: [declaredChart({ description: 'Items by kind' })] });
  const refused = await build(env, changed, { phases: ['views', 'charts'] });
  assert.deepEqual(refused.err.incomplete.map((x) => x.code).sort(), ['chart-adoption-not-authorized', 'view-adoption-not-authorized']);
  assert.match(refused.err.message, /--authorize "adopt:view:contoso_item\/By Kind"/);
  assert.match(refused.err.message, /--authorize "adopt:chart:contoso_item\/By Kind"/);
  assert.deepEqual(refused.writes, []);
  const chartOnly = await build(env, changed, { phases: ['views', 'charts'], authorizedAdoption: approvals(changed, 'adopt:chart:contoso_item/By Kind').adopt });
  assert.deepEqual(chartOnly.err.incomplete.map((x) => x.code), ['view-adoption-not-authorized']);
  assert.equal(chartOnly.writes.filter((c) => /^\/savedqueries\(/.test(c.path)).length, 0, 'the view is not written');
  assert.equal(chartOnly.writes.filter((c) => c.method === 'PATCH' && /^\/savedqueryvisualizations\(/.test(c.path)).length, 1, 'the chart is');

  // Both local copies edited and never sent: the chart's overwrite approval replaces the chart's copy only.
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(env.dir), instanceUrl: env.org.origin, httpClient: env.org.httpClient });
  await sdk.initWorkspace();
  await sdk.fetchArtifact('view', viewId);
  await sdk.updateElement('view', viewId, '/description', 'Keep my view note');
  await sdk.fetchArtifact('chart', chartId);
  await sdk.updateElement('chart', chartId, '/description', 'Replace my chart note');
  const resets = recordResets(sdk);
  const r = await build(env, changed, { phases: ['views', 'charts'], sdk, authorizedOverwrite: approvals(changed, 'overwrite:chart:contoso_item/By Kind').overwrite });
  assert.deepEqual(resets, [`chart ${chartId}`]);
  // The view, still unbound and changed, is refused for its local copy (and its adoption); the chart is not refused at all.
  assert.deepEqual(r.err.incomplete.map((x) => x.code), [UNSENT, 'view-adoption-not-authorized']);
  assert.match(r.err.message, /view contoso_item\/By Kind: workspace-copy-unsent-edits/);
  assert.doesNotMatch(r.err.message, /chart contoso_item\/By Kind:/);
  assert.equal(r.writes.filter((c) => /^\/savedqueries\(/.test(c.path)).length, 0);
  assert.equal((await sdk.getArtifact('view', viewId)).description, 'Keep my view note');
});

// An approval names a family and a key, `<table>/<name>`, never a row. Two declared artifacts of one family with one key would share
// one approval, so validation refuses them before any build work; a view's viewId pin picks a row but does not change its key.
test('two declared views pinned to different rows cannot share a name: validation refuses them, so one approval never replaces both copies', async () => {
  const env = newOrg();
  const first = await build(env, makeSpec({ views: ['First', 'Second'].map((name) => declaredView({ name, columns: ['contoso_name'] })) }), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const ids = ['First', 'Second'].map((name) => first.out.created.views[`contoso_item|${name}`]);
  assert.notEqual(ids[0], ids[1]);
  // Distinct saved views may share a display name; the spec pins their ids to tell them apart.
  for (const id of ids) {
    const renamed = await env.org.httpClient.patch(`${env.org.origin}/api/data/v9.2/savedqueries(${id})`, { name: 'Shared alias' });
    assert.ok(renamed.status >= 200 && renamed.status < 300);
  }
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(env.dir), instanceUrl: env.org.origin, httpClient: env.org.httpClient });
  await sdk.initWorkspace();
  for (const [i, id] of ids.entries()) {
    await sdk.fetchArtifact('view', id);
    await sdk.updateElement('view', id, '/description', `Unsent maker note ${i}`);
  }
  const spec = makeSpec({ minimumPluginVersion: '2.21.0', views: ids.map((viewId) => declaredView({ name: 'Shared alias', viewId, columns: ['contoso_name'] })) });
  assert.deepEqual(validateAppSpec(spec).errors, [
    "views[0] 'Shared alias' and views[1] 'Shared alias' are declared views with the same key (view:contoso_item/Shared alias): "
      + 'one --authorize adopt:view:contoso_item/Shared alias or overwrite:view:contoso_item/Shared alias would approve both, so give each its own name on the table',
  ]);
  for (const [i, id] of ids.entries()) assert.equal((await sdk.getArtifact('view', id)).description, `Unsent maker note ${i}`);
});

test('one key per declared view and per declared chart: pinned or not, a repeated key is refused; other names, tables and families are not', () => {
  const kind = { schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['Low', 'High'] };
  const entities = [table('contoso_item', { columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }, kind] }), table('contoso_other')];
  const errorsOf = (extra) => validateAppSpec(makeSpec({ minimumPluginVersion: '2.21.0', entities, ...extra })).errors;
  assert.deepEqual(errorsOf({ views: [declaredView(), declaredView({ columns: ['contoso_name'] })] }), [
    "views[0] 'Declared Items' and views[1] 'Declared Items' are declared views with the same key (view:contoso_item/Declared Items): "
      + 'one --authorize adopt:view:contoso_item/Declared Items or overwrite:view:contoso_item/Declared Items would approve both, so give each its own name on the table',
  ]);
  // The table is matched in any case, as the reconcile keys it; a chart's name is trimmed, as the chart reconcile reads it.
  assert.deepEqual(errorsOf({ charts: [declaredChart(), declaredChart({ entity: 'CONTOSO_ITEM', name: ' By Kind ', chartType: 'Bar' })] }), [
    "charts[0] 'By Kind' and charts[1] ' By Kind ' are declared charts with the same key (chart:contoso_item/By Kind): "
      + 'one --authorize adopt:chart:contoso_item/By Kind or overwrite:chart:contoso_item/By Kind would approve both, so give each its own name on the table',
  ]);
  // Unchanged: names of their own, the same name on two tables, a view and a chart sharing a name, and views without reconcile.
  assert.deepEqual(errorsOf({ views: [declaredView({ name: 'First' }), declaredView({ name: 'Second' })] }), []);
  assert.deepEqual(errorsOf({ views: [declaredView(), declaredView({ entity: 'contoso_other', columns: ['contoso_name'] })] }), []);
  assert.deepEqual(errorsOf({ views: [declaredView({ name: 'By Kind' })], charts: [declaredChart()] }), []);
  assert.deepEqual(errorsOf({ views: [declaredView(), { entity: 'contoso_item', name: 'Declared Items', columns: ['contoso_name'] }] }), []);
  assert.deepEqual(errorsOf({ views: [{ entity: 'contoso_item', name: 'Twin', columns: ['contoso_name'] }, { entity: 'contoso_item', name: 'Twin', columns: ['contoso_code'] }] }), []);
});

test('two pinned views with names of their own: each overwrite approval replaces only its own local copy', async () => {
  const env = newOrg();
  const names = ['First', 'Second'];
  const first = await build(env, makeSpec({ views: names.map((name) => declaredView({ name, columns: ['contoso_name'] })) }), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const ids = names.map((name) => first.out.created.views[`contoso_item|${name}`]);
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(env.dir), instanceUrl: env.org.origin, httpClient: env.org.httpClient });
  await sdk.initWorkspace();
  for (const [i, id] of ids.entries()) {
    await sdk.fetchArtifact('view', id);
    await sdk.updateElement('view', id, '/description', `Unsent maker note ${i}`);
  }
  const spec = makeSpec({ minimumPluginVersion: '2.21.0', views: ids.map((viewId, i) => declaredView({ name: names[i], viewId, columns: ['contoso_name'] })) });
  assert.deepEqual(validateAppSpec(spec).errors, []);
  const resets = recordResets(sdk);
  const r = await build(env, spec, { phases: ['views'], sdk, authorizedOverwrite: approvals(spec, 'overwrite:view:contoso_item/First').overwrite });
  assert.equal(r.err && r.err.code, UNSENT, 'the second view stays refused');
  assert.deepEqual(resets, [`view ${ids[0]}`]);
  assert.equal((await sdk.getArtifact('view', ids[1])).description, 'Unsent maker note 1');
});

// The refusal above protects a build's adopt/overwrite approvals. Teardown (the structural profile) and read-only verification use none, and an app built
// from such a spec before the check must still be planned for teardown and verified, so both take the finding as a warning in the same words. Any build,
// applying or planning, still refuses it before touching a dependency.
const sameKeyMessage = (family, name) => `${family}s[0] '${name}' and ${family}s[1] '${name}' are declared ${family}s with the same key (${family}:contoso_item/${name}): `
  + `one --authorize adopt:${family}:contoso_item/${name} or overwrite:${family}:contoso_item/${name} would approve both, so give each its own name on the table`;
const sameKeySpec = (family) => {
  const spec = makeSpec({ minimumPluginVersion: '2.21.0', [`${family}s`]: family === 'view' ? [declaredView(), declaredView({ columns: ['contoso_name'] })] : [declaredChart(), declaredChart({ chartType: 'Bar' })] });
  spec.entities[0].columns.push({ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['Low', 'High'] });
  return spec;
};

test('a build, applying or planning, refuses two same-key declared views or charts before it touches any dependency', async () => {
  const { buildModelApp } = require('../helpers/build-host-for-test.js');
  const untouchable = new Proxy({}, { get(_target, key) { throw new Error(`a dependency was read: ${String(key)}`); } });
  for (const [family, name] of [['view', 'Declared Items'], ['chart', 'By Kind']]) {
    for (const opts of [{ apply: true }, { apply: true, profile: 'deploy' }, { apply: false, profile: 'plan' }]) {
      const r = await buildModelApp(sameKeySpec(family), opts, untouchable);
      assert.equal(r.ok, false, `${family} ${JSON.stringify(opts)}`);
      assert.deepEqual(r.errors, [sameKeyMessage(family, name)]);
    }
  }
});

test('teardown still plans a spec with two same-key declared views or charts: the structural profile takes the finding as a warning', async () => {
  const { teardownModelApp } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
  for (const [family, name] of [['view', 'Declared Items'], ['chart', 'By Kind']]) {
    const spec = sameKeySpec(family);
    const structural = validateAppSpec(spec, { profile: 'structural' });
    assert.equal(structural.ok, true, JSON.stringify(structural.errors));
    assert.deepEqual(structural.warnings.filter((w) => w.includes('same key')), [sameKeyMessage(family, name)]);
    const r = await teardownModelApp(spec, { apply: false }, { sdk: {}, log: () => {} });
    assert.equal(r.ok, true, `${family}: ${JSON.stringify(r.errors)}`);
  }
});

test('verify CLI still verifies a spec with two same-key declared views or charts, and warns in the same words', () => {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-build-declared-verify-'));
  dirs.push(dir);
  for (const [family, name] of [['view', 'Declared Items'], ['chart', 'By Kind']]) {
    const specPath = path.join(dir, `${family}-spec.json`);
    fs.writeFileSync(specPath, JSON.stringify(sameKeySpec(family)));
    const run = spawnSync(process.execPath, [
      '--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-verify-preload.js'),
      path.join(PLUGIN_ROOT, 'scripts', 'verify-model-app.js'), '--env', 'https://contoso.crm.dynamics.com', '--spec', `@${specPath}`,
    ], {
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', FAKE_VERIFY: JSON.stringify({ result: { ok: true, checks: [], missing: [], unverified: [] } }) },
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, `${family}: ${run.stdout}${run.stderr}`);
    const result = JSON.parse(run.stdout);
    assert.equal(result.ok, true);
    assert.deepEqual(result.warnings, [sameKeyMessage(family, name)]);
    assert.ok(run.stderr.includes(`WARNING: ${sameKeyMessage(family, name)}\n`), run.stderr);
  }
  // Only read-only verification passes the option: the deploy profile without it still refuses.
  assert.deepEqual(validateAppSpec(sameKeySpec('view'), { profile: 'deploy', relationshipCollisions: 'warn', columnValues: 'warn', fieldOptionKeys: 'warn', primaryAttributeKeys: 'warn' }).errors,
    [sameKeyMessage('view', 'Declared Items')]);
  for (const declaredKeyCollisions of [undefined, 'WARN', true, 'error']) {
    assert.deepEqual(validateAppSpec(sameKeySpec('chart'), { profile: 'deploy', declaredKeyCollisions }).errors, [sameKeyMessage('chart', 'By Kind')]);
  }
  const lenient = validateAppSpec(sameKeySpec('chart'), { profile: 'deploy', declaredKeyCollisions: 'warn' });
  assert.deepEqual([lenient.ok, lenient.warnings], [true, [sameKeyMessage('chart', 'By Kind')]]);
});

test('the maker guidance states that declared charts, and declared views without their own keys, need their own names on a table, and that a viewId pin does not count', () => {
  // White space (line wrapping, a CRLF checkout) is not part of the rule.
  const read = (...parts) => fs.readFileSync(path.join(PLUGIN_ROOT, ...parts), 'utf8').replace(/\s+/g, ' ');
  const reference = read('references', 'app-spec-schema-advanced.md');
  for (const rule of [
    'two declared charts on one table need different names',
    'and so do two declared views unless each has its own `key`',
    "a chart's name is compared with its outer spaces trimmed",
    'it does not tell two same-named declared views apart',
    'The same name on another table, or on a view and a chart, is fine.',
  ]) assert.ok(reference.includes(rule), `the advanced reference says: ${rule}`);
  const skill = read('skills', 'app-builder', 'SKILL.md');
  assert.ok(skill.includes('Two declared charts on one table need different names, and so do two declared views unless each has its own `key`: a `viewId` pin does not tell them apart'), 'the skill says it too');
});

test('push preview: a declared view edit is not evaluated rather than previewed as unchanged; the apply writes it', async () => {
  const env = newOrg();
  const view = declaredView({ activeOnly: false });
  const first = await build(env, makeSpec({ views: [view] }), { phases: ['views'] });
  assert.equal(first.err, undefined, first.err && first.err.message);
  const spec = makeSpec({ views: [{ ...view, filters: [{ attr: 'contoso_code', op: 'eq', value: 'TARGET' }] }] });
  const authorizedAdoption = new Set(['view:contoso_item/Declared Items']);
  const preview = await build(env, spec, { phases: ['views'], apply: false, previewPush: true, authorizedAdoption, httpClient: env.org.httpClient });
  assert.equal(preview.err, undefined, preview.err && preview.err.message);
  assert.deepEqual(preview.writes, []);
  const p = preview.out.pushPreview;
  assert.ok(!(p.previews || []).some((x) => x.type === 'view'), JSON.stringify(p.previews));
  assert.ok((p.notEvaluated || []).some((x) => /^view:contoso_item:Declared Items/.test(x.key) && x.reason === 'noTypedTarget'), JSON.stringify(p.notEvaluated));
  const applied = await build(env, spec, { phases: ['views'], authorizedAdoption });
  assert.equal(applied.err, undefined, applied.err && applied.err.message);
  assert.equal(applied.writes.filter((c) => c.method === 'PATCH' && c.path.startsWith('/savedqueries(')).length, 1);
});

test('push preview targets: declared views and charts have none; a legacy reused view and a legacy new chart keep theirs', () => {
  const legacyView = { entity: 'contoso_item', name: 'Legacy Items', columns: ['contoso_name'] };
  const legacyChart = { entity: 'contoso_item', name: 'Plain', chartType: 'Pie', groupBy: 'contoso_kind' };
  const spec = makeSpec({ views: [declaredView(), legacyView], charts: [declaredChart(), legacyChart] });
  const liveId = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const reused = (v) => ({ state: 'reuse', liveId, key: { kind: 'view', entity: v.entity, name: v.name, declared: v } });
  const created = (c) => ({ state: 'create', key: { kind: 'chart', entity: c.entity, name: c.name } });
  assert.equal(previewTargetOf(reused(spec.views[0]), spec), null);
  assert.equal(previewTargetOf(created(spec.charts[0]), spec), null);
  const view = previewTargetOf(reused(legacyView), spec);
  assert.deepEqual([view.type, view.id, typeof view.liveEdits], ['view', liveId, 'function']);
  const chart = previewTargetOf(created(legacyChart), spec);
  assert.equal(chart.type, 'chart');
  assert.equal(chart.create.name, 'Plain');
});

test('verify: a declared view with object and joined-table columns passes on the layout the build stores; a missing one is named', async () => {
  const env = newOrg();
  const view = declaredView({ activeOnly: false, columns: [{ name: 'contoso_name', width: 180 }, { name: 'contoso_code', width: 150 }] });
  const built = await build(env, makeSpec({ views: [view] }), { phases: ['views'] });
  assert.equal(built.err, undefined, built.err && built.err.message);
  const rows = viewRows(env.org).filter((r) => r.name === view.name);
  assert.equal(rows.length, 1);
  const read = { sitemapXml: async () => '<SiteMap/>', queryRecords: async (set) => (set === 'savedquery' ? rows : []) };
  const verified = await verifySpec({ views: [view], entities: [] }, read);
  assert.equal(verified.ok, true, JSON.stringify(verified.missing));
  assert.ok(verified.checks.some((c) => c.kind === 'view-columns' && c.present));
  const legacy = await verifySpec({ views: [{ ...view, reconcile: undefined, columns: ['contoso_name', 'contoso_code'] }], entities: [] }, read);
  assert.equal(legacy.ok, true, 'a legacy string-column view verifies against the same row as before');

  const joined = declaredView({
    linkEntities: [{ name: 'contoso_other', from: 'contoso_otherid', to: 'contoso_otherid', alias: 'o' }],
    columns: [{ name: 'contoso_name', width: 180 }, { name: 'contoso_code', relatedEntity: 'o' }],
  });
  const layout = (cells) => [{ savedqueryid: rows[0].savedqueryid, layoutxml: `<grid name="resultset"><row name="result">${cells.map((c) => `<cell name="${c}" width="100"/>`).join('')}</row></grid>` }];
  const joinedRead = (cells) => ({ sitemapXml: async () => '<SiteMap/>', queryRecords: async (set) => (set === 'savedquery' ? layout(cells) : []) });
  assert.equal((await verifySpec({ views: [joined], entities: [] }, joinedRead(['contoso_name', 'o.contoso_code']))).ok, true);
  const missing = await verifySpec({ views: [joined], entities: [] }, joinedRead(['contoso_name']));
  assert.equal(missing.ok, false);
  assert.match(missing.missing.find((c) => c.kind === 'view-columns').detail, /missing column\(s\): o\.contoso_code$/);
});

// A reader over the fake org's saved queries that, like a hand-made reader, answers the whole set whatever the filter.
const quickFindReader = (rows, counter = { reads: 0 }) => ({
  sitemapXml: async () => '<SiteMap/>', findTable: async () => ({ logicalName: 'contoso_item' }), findColumns: async () => [],
  queryRecords: async (set) => { if (set === 'savedquery') counter.reads += 1; return typeof rows === 'function' ? rows() : rows; },
});
const qfSpec = (findColumns) => ({ entities: [{ schemaName: 'contoso_item', columns: [], quickFind: { findColumns } }] });
const qfCheck = (r) => r.checks.find((c) => c.kind === 'quick-find');

test('verify: a declared Quick Find list is read from the table\'s Quick Find view; the stored list passes, another fails', async () => {
  const env = newOrg();
  await seedQuickFind(env.org, ['contoso_name']);
  answerAttributes(env.org, ['contoso_name', 'contoso_code']);
  const built = await build(env, quickFindSpec(['contoso_code', 'contoso_name']), { phases: ['views'] });
  assert.equal(built.err, undefined, built.err && built.err.message);
  const counter = { reads: 0 };
  const read = quickFindReader(() => viewRows(env.org), counter);
  const ok = await verifySpec(qfSpec(['contoso_code', 'contoso_name']), read);
  assert.equal(ok.ok, true, JSON.stringify(ok.missing));
  assert.deepEqual([qfCheck(ok).name, qfCheck(ok).present], ['contoso_item', true]);
  assert.equal(counter.reads, 1);

  for (const declared of [['contoso_name', 'contoso_code'], ['contoso_name'], ['contoso_code', 'contoso_name', 'contoso_kind']]) {
    const r = await verifySpec(qfSpec(declared), read);
    assert.equal(r.ok, false, declared.join(','));
    assert.match(qfCheck(r).detail, /^expected find columns \[.*\], stored \[contoso_code, contoso_name\]$/);
  }

  // A spec that declares no Quick Find reads no view for it.
  const plain = { reads: 0 };
  const none = await verifySpec({ entities: [{ schemaName: 'contoso_item', columns: [] }] }, quickFindReader(() => viewRows(env.org), plain));
  assert.equal(none.ok, true);
  assert.equal(plain.reads, 0);
  assert.equal(qfCheck(none), undefined);
});

test('verify: a Quick Find view that is missing, ambiguous, unreadable or not a plain list never passes', async () => {
  const qf = (conds, over = {}) => ({ savedqueryid: randomUUID(), returnedtypecode: 'contoso_item', querytype: 4, isdefault: true, fetchxml: `<fetch><entity name="contoso_item"><filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>${conds}</entity></fetch>`, ...over });
  const list = '<filter type="or" isquickfindfields="1"><condition attribute="contoso_name" operator="like" value="{0}"/></filter>';
  const cases = [
    ['no view', [], /no default Quick Find view/],
    ['only a non-default one', [qf(list, { isdefault: false })], /no default Quick Find view/],
    ['another table\'s', [qf(list, { returnedtypecode: 'contoso_other' })], /no default Quick Find view/],
    ['two defaults', [qf(list), qf(list)], /2 default Quick Find views/],
    ['no find filter', [qf('')], /no find filter/],
    ['a nested filter', [qf('<filter type="or" isquickfindfields="1"><condition attribute="contoso_name" operator="like" value="{0}"/><filter type="and"><condition attribute="contoso_code" operator="like" value="{0}"/></filter></filter>')], /more than conditions/],
    ['a literal condition', [qf('<filter type="or" isquickfindfields="1"><condition attribute="contoso_name" operator="eq" value="x"/></filter>')], /not a find column/],
    ['a joined-table condition', [qf('<filter type="or" isquickfindfields="1"><condition entityname="o" attribute="contoso_name" operator="like" value="{0}"/></filter>')], /not a find column/],
    ['only inside a join', [qf(`<link-entity name="contoso_other" from="a" to="b">${list}</link-entity>`)], /no find filter/],
  ];
  for (const [name, rows, detail] of cases) {
    const r = await verifySpec(qfSpec(['contoso_name']), quickFindReader(rows));
    assert.equal(r.ok, false, name);
    assert.match(qfCheck(r).detail, detail, name);
  }
  const unreadable = await verifySpec(qfSpec(['contoso_name']), { ...quickFindReader([]), queryRecords: async () => { throw new Error('HTTP 503'); } });
  assert.equal(unreadable.ok, false);
  assert.match(qfCheck(unreadable).detail, /could not be read: HTTP 503/);
  // A reader that answers without the view's content (an existence-only stub) neither passes nor fails the list: it is
  // reported as not verified. A row carrying any of the fields is still judged.
  const stub = await verifySpec(qfSpec(['contoso_name']), quickFindReader([{ savedqueryid: 'x' }]));
  assert.equal(qfCheck(stub), undefined);
  assert.ok(stub.unverified.some((u) => /^quick-find:contoso_item \(the reader returned the view without its content\)$/.test(u)), JSON.stringify(stub.unverified));
  assert.equal((await verifySpec(qfSpec(['contoso_name']), quickFindReader([{ savedqueryid: 'x', querytype: 4, isdefault: true, returnedtypecode: 'contoso_item' }]))).ok, false);
  // The control: the same view with the declared list passes, its find filter self-closed or not.
  assert.equal((await verifySpec(qfSpec(['contoso_name']), quickFindReader([qf(list)]))).ok, true);
  assert.equal((await verifySpec(qfSpec([]), quickFindReader([qf('<filter type="or" isquickfindfields="1"/>')]))).ok, true);
});

// The shapes the bundled SDK will not model as a find-column list (it refuses the write, quick-find-filter-unsupported) never verify
// as one; the shapes it models, retained templates included, do.
test('verify: the find filter is read with the SDK\'s own constraints — marker place and count, plain conditions, a search placeholder', async () => {
  const qf = (conds) => ({ savedqueryid: randomUUID(), returnedtypecode: 'contoso_item', querytype: 4, isdefault: true, fetchxml: `<fetch><entity name="contoso_item"><attribute name="contoso_name"/>${conds}</entity></fetch>` });
  const find = (conds, attrs = 'type="or" isquickfindfields="1"') => `<filter ${attrs}>${conds}</filter>`;
  const cond = (attr, value = '{0}', operator = 'like') => `<condition attribute="${attr}" operator="${operator}" value="${value}"/>`;
  const fails = [
    ['the marked filter nested in another filter', `<filter type="and">${find(cond('contoso_name'))}</filter>`, /not a direct child of the view's table/],
    ['a condition without a placeholder', find('<condition attribute="contoso_name" operator="not-null"/>'), /not a find column/],
    ['a literal value', find(cond('contoso_name', 'x', 'eq')), /not a find column/],
    ['a placeholder the SDK does not use', find(cond('contoso_name', '{5}')), /not a find column/],
    ['an extra attribute', find('<condition attribute="contoso_name" operator="like" value="{0}" uiname="x"/>'), /not a find column/],
    ['a dotted column', find(cond('o.contoso_name')), /not a find column/],
    ['a column twice', find(cond('contoso_name') + cond('CONTOSO_NAME')), /names a column twice/],
    ['a comment in the find filter', find(`<!-- c -->${cond('contoso_name')}`), /more than conditions/],
    ['text in a condition', find('<condition attribute="contoso_name" operator="like" value="{0}">x</condition>'), /more than conditions/],
    ['the marker on a condition', `<filter type="or"><condition attribute="contoso_name" operator="like" value="{0}" isquickfindfields="1"/></filter>`, /marks a <condition>/],
    ['the marker not "1"', find(cond('contoso_name'), 'type="or" isquickfindfields="true"'), /isquickfindfields="true"/],
    ['a second marker in a join', `${find(cond('contoso_name'))}<link-entity name="contoso_other" from="a" to="b">${find(cond('contoso_name'))}</link-entity>`, /more than one find filter/],
    ['unreadable FetchXML', `${find(cond('contoso_name'))}<filter>`, /could not be read as XML/],
  ];
  for (const [name, conds, detail] of fails) {
    const r = await verifySpec(qfSpec(['contoso_name']), quickFindReader([qf(conds)]));
    assert.equal(r.ok, false, name);
    assert.match(qfCheck(r).detail, detail, name);
  }
  for (const [name, conds, declared] of [
    ['a retained wildcard template', find(cond('contoso_name', '{0}%') + cond('contoso_code')), ['contoso_name', 'contoso_code']],
    ['a number and a date placeholder', find(cond('contoso_name') + cond('contoso_code', '{1}', 'eq') + cond('createdon', '{3}', 'on')), ['contoso_name', 'contoso_code', 'createdon']],
    ['white space and attribute order', find(`\n  <condition value="{0}" operator="like" attribute="contoso_name" />\n`), ['contoso_name']],
    ['another filter beside it', `<filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>${find(cond('contoso_name'))}`, ['contoso_name']],
  ]) {
    const r = await verifySpec(qfSpec(declared), quickFindReader([qf(conds)]));
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(qfCheck(r))}`);
  }
});

// Replaces the seeded Quick Find view's FetchXML on the fake environment, as a maker's edit in the designer would.
async function setFindFilter(org, filter) {
  const row = viewRows(org).find((r) => r.querytype === 4);
  await org.fake.httpClient.patch(`${org.origin}/api/data/v9.0/savedqueries(${row.savedqueryid})`, { fetchxml: `<fetch version="1.0" mapping="logical"><entity name="contoso_item"><attribute name="contoso_name"/>${filter}</entity></fetch>` });
}

test('verify after a real build: a retained wildcard template verifies; a find filter the SDK refuses never does', async () => {
  const env = newOrg();
  await seedQuickFind(env.org, ['contoso_name']);
  answerAttributes(env.org, ['contoso_name', 'contoso_code']);
  await setFindFilter(env.org, '<filter type="or" isquickfindfields="1"><condition attribute="contoso_name" operator="like" value="{0}%"/></filter>');
  const spec = quickFindSpec(['contoso_name', 'contoso_code']);
  const built = await build(env, spec, { phases: ['views'] });
  assert.equal(built.err, undefined, built.err && built.err.message);
  assert.equal(built.writes.filter((c) => c.method === 'PATCH' && /^\/savedqueries\(/.test(c.path)).length, 1);
  assert.match(viewRows(env.org).find((r) => r.querytype === 4).fetchxml, /value="\{0\}%"/, 'the SDK keeps the existing template');
  const read = quickFindReader(() => viewRows(env.org));
  const verified = await verifySpec(qfSpec(['contoso_name', 'contoso_code']), read);
  assert.equal(verified.ok, true, JSON.stringify(qfCheck(verified)));

  for (const [name, filter] of [
    ['nested marker', '<filter type="and"><filter type="or" isquickfindfields="1"><condition attribute="contoso_name" operator="like" value="{0}"/></filter></filter>'],
    ['no placeholder', '<filter type="or" isquickfindfields="1"><condition attribute="contoso_name" operator="not-null"/></filter>'],
  ]) {
    const e = newOrg();
    await seedQuickFind(e.org, ['contoso_name']);
    await setFindFilter(e.org, filter);
    const r = await build(e, quickFindSpec(['contoso_name']), { phases: ['views'] });
    assert.equal(r.err && r.err.code, 'quick-find-filter-unsupported', name);
    const v = await verifySpec(qfSpec(['contoso_name']), quickFindReader(() => viewRows(e.org)));
    assert.equal(v.ok, false, `${name}: the verifier must not certify a list the SDK refuses to model`);
    assert.equal(qfCheck(v).present, false, name);
  }
});

test('a keyed command bar is refused without the managed-binding store, and nothing is written', async () => {
  const env = newOrg();
  const spec = makeSpec({
    webResources: [{ name: 'contoso_/a.js', type: 'js', content: 'function go(){}' }],
    commands: [{ entity: 'contoso_item', key: 'go', label: 'Go', library: 'contoso_/a.js', function: 'go' }],
  });
  const r = await build(env, spec, { phases: ['commands'] });
  assert.equal(r.err && r.err.code, 'managed-binding-port-unavailable');
  assert.deepEqual(r.writes, []);
});

test('a declared form layout, dashboard, business rule or business process flow takes reconcile in 2.21.0', () => {
  const declaredFlow = validateAppSpec(makeSpec({ businessProcessFlows: [{ name: 'Item Flow', entity: 'contoso_item', reconcile: 'declared', stages: [{ key: 'start', name: 'Start', steps: [{ key: 'name', name: 'Name', field: 'contoso_name' }] }] }] }));
  assert.ok(!declaredFlow.errors.some((e) => /reconcile/.test(e)), JSON.stringify(declaredFlow.errors));
  const declaredRule = validateAppSpec(makeSpec({ businessRules: [{ name: 'Item Rule', entity: 'contoso_item', reconcile: 'declared' }] }));
  assert.ok(!declaredRule.errors.some((e) => /reconcile is supported only/.test(e)), JSON.stringify(declaredRule.errors));
  const declaredDashboard = validateAppSpec(makeSpec({ dashboards: [{ name: 'Item Board', reconcile: 'declared' }] }));
  assert.ok(!declaredDashboard.errors.some((e) => /reconcile is supported only/.test(e)), JSON.stringify(declaredDashboard.errors));
  const declaredForm = validateAppSpec(makeSpec({ forms: [{ entity: 'contoso_item', name: 'Item', layout: 'auto', reconcile: 'declared' }] }));
  assert.ok(!declaredForm.errors.some((e) => /reconcile/.test(e)), JSON.stringify(declaredForm.errors));
  const legacy = validateAppSpec(makeSpec({ forms: [{ entity: 'contoso_item', name: 'Item', layout: 'auto' }] }));
  assert.ok(!legacy.errors.some((e) => /reconcile/.test(e)), JSON.stringify(legacy.errors));
});
