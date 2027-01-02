'use strict'; // @test area=build layer=entry kind=behaviour
// Sample rows whose status reason belongs to the Inactive state (engine/features/tables/inactive-sample-rows.js). Dataverse refuses to add such a row, and
// said so only once other rows were there. A build that has to add one now stops: before its first write where the table is there and answers, else right
// before the first row. A row that is there already, or left out, is not sent, and goes on building as it did.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { withStderrLines } = require('../helpers/stderr-lines.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));

const TIMEOUT = { timeout: 240000 };
const spec = (rows, more = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Orders' },
  entities: [{
    schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }],
    statusReasons: [{ label: 'In Review', state: 'Active' }, { label: 'Shipped', state: 'Inactive' }], ...more,
  }],
  views: [{ entity: 'contoso_order', name: 'All Orders', columns: ['contoso_name'] }],
  ...(rows ? { sampleData: { contoso_order: rows } } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
});
const ACTIVE = { contoso_name: 'A', statusReason: 'In Review' };
const SHIPPED = { contoso_name: 'B', statusReason: 'Shipped' };
const INACTIVE = ", and Dataverse adds no row as Inactive ('Shipped').";
const WITHOUT = 'emove `statusReason` from this row; you can deactivate it in the app after the build.';
const FIRST = `sampleData['contoso_order'][1]: This table was made in this run, so the build would add this one${INACTIVE} R${WITHOUT}`;
const MISSING = (i, name) => `sampleData['contoso_order'][${i}]: No row named '${name}' was found, so the build would add it${INACTIVE} If you renamed that row in the app, use its present name here and in each \`$parent.match\` that names the row. Otherwise r${WITHOUT}`;
const WARNED = "sampleData['contoso_order'][1]: the status reason 'Shipped' is one of the Inactive state, and Dataverse refuses to add a row in that state.";

const isInsert = (line) => line.includes('CreateMultiple');
const TABLE_READ = "GET /EntityDefinitions(LogicalName='contoso_order')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,TableType";
const STATUS_READ = "GET /EntityDefinitions(LogicalName='contoso_order')/Attributes/Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)";
const ownReads = (sent) => sent.filter((l) => l === TABLE_READ || l === STATUS_READ || /^GET \/contoso_orders\?/.test(l));

// One environment over a run of builds. It refuses an inactive row as Dataverse does (live).
function environment() {
  const org = createLifecycleOrg();
  let sent = [];
  let intercept = () => null;
  const request = async (req) => {
    const u = new URL(req.url);
    sent.push(`${req.method} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`);
    if (/CreateMultiple$/.test(u.pathname) && JSON.parse(req.body).Targets.some((row) => row.statecode === 1)) {
      return { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80048408', message: '100000001 is not a valid status code for state code contoso_orderState.Active on contoso_order.' } }) };
    }
    return intercept(req) || org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('inactive-rows-'));
  const outcome = async (run, answer = () => null) => {
    sent = [];
    intercept = answer;
    const lines = [];
    const out = await withStderrLines(lines, run).catch((thrown) => ({ thrown }));
    return { ...out, lines: lines.join('\n'), ok: Boolean(out.result && out.result.ok), sent, writes: sent.filter((l) => !l.startsWith('GET ')), said: String((out.thrown && out.thrown.message) || '') };
  };
  const build = (s, options = {}, answer) => outcome(() => harness.build(s, { verify: false, sleep: async () => {}, ...options }), answer);
  // The provision-entities command's own function, over the same environment.
  const provision = ({ solution, entities, sampleData }) => outcome(async () => {
    const make = async (extra) => {
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('inactive-rows-sdk-')), instanceUrl: org.origin, httpClient: require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js')).createAzHttpClient(org.origin, { getToken: () => 'test-token', request, sleep: async () => {} }), ...extra });
      await sdk.initWorkspace();
      return sdk;
    };
    const deps = { sdk: await make({ solutionUniqueName: solution.uniqueName }), provision: await make({}) };
    return { result: await provisionEntities({ solution, entities, relationships: [], sampleData }, { apply: true, sampleData: true }, deps) };
  });
  const add = async (row) => assert.equal((await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/contoso_orders`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(row) })).statusCode, 204);
  const rename = async (from, to) => { org.find('contoso_orders', (row) => row.contoso_name === from)[0].contoso_name = to; };
  return { build, provision, add, rename, rows: () => org.find('contoso_orders', () => true).map((row) => row.contoso_name) };
}
const refusedBeforeAnyWrite = (r, words) => {
  assert.equal(r.ok, false);
  // Nothing was saved, so nothing is left to publish, and nothing is read to say so.
  assert.doesNotMatch(r.lines, /publish phase|publish these tables/);
  assert.deepEqual(r.sent.filter((l) => /^GET \/(savedqueries|systemforms|savedqueryvisualizations)\/.*RetrieveUnpublishedMultiple.*componentstate/.test(l)), []);
  assert.deepEqual(r.writes, [], 'nothing is written');
  assert.ok(r.said && r.said.includes(words) && r.said.includes('Nothing was written.'), r.said);
};

const refusedBeforeAnyRow = (r, words = FIRST) => {
  assert.equal(r.ok, false);
  assert.deepEqual(r.sent.filter(isInsert), [], 'no row is sent');
  assert.ok(r.said && r.said.includes(words) && r.said.includes('No sample row was written.'), r.said);
};

// That a table is not there proves nothing before the first write: for some seconds after it is made every answer can say so.
test('a first build with a row of an inactive status reason stops before its first row, in its own words', TIMEOUT, async () => {
  const env = environment();
  const r = await env.build(spec([ACTIVE, SHIPPED, { ...SHIPPED, contoso_name: 'C' }]));
  refusedBeforeAnyRow(r);
  assert.ok(r.said.includes(`${WITHOUT} The same goes for row 2. No sample row was written.`), r.said);
  assert.deepEqual([r.sent.filter((l) => l === TABLE_READ).length, r.sent.filter((l) => l === STATUS_READ).length], [1, 1], 'one read before the first write, one before the rows');
  assert.equal(r.thrown.code, 'SAMPLE_DATA_INACTIVE_STATUS');
  // The way forward: the same spec with an active reason.
  const active = await env.build(spec([ACTIVE, { ...SHIPPED, statusReason: 'In Review' }]));
  assert.equal(active.ok, true, active.said);
  assert.deepEqual(env.rows().sort(), ['A', 'B']);
});

test('provision-entities stops at the same row, before any is written', TIMEOUT, async () => {
  refusedBeforeAnyRow(await environment().provision(spec([ACTIVE, SHIPPED])));
});

// A server that has not caught up, about a table and a row that are there.
for (const [what, answer] of [
  ['the definition of the table is not found', (at) => at === TABLE_READ && { statusCode: 404, body: { error: { code: '0x80060888', message: 'x' } } }],
  ['the lookup of the rows is an empty page of more', (at) => /^GET \/contoso_orders\?/.test(at) && { statusCode: 206, body: { value: [] } }],
  ['the lookup of the rows names more rows and no next page', (at) => /^GET \/contoso_orders\?/.test(at) && { statusCode: 200, body: { value: [], '@Microsoft.Dynamics.CRM.morerecords': true } }],
]) {
  test(`a row that is there already builds when the first look does not say: ${what}`, TIMEOUT, async () => {
    const env = environment();
    assert.equal((await env.build(spec([ACTIVE]))).ok, true);
    await env.add({ contoso_name: 'B' });
    let stale = 0;
    const r = await env.build(spec([ACTIVE, SHIPPED]), {}, (req) => {
      const own = stale === 0 && answer(`${req.method} ${decodeURIComponent(new URL(req.url).pathname + new URL(req.url).search).replace(/^\/api\/data\/v9\.\d/, '')}`);
      if (own) stale += 1;
      return own ? { ...own, headers: { 'content-type': 'application/json' }, body: JSON.stringify(own.body) } : null;
    });
    assert.deepEqual([stale, r.ok, r.sent.filter(isInsert)], [1, true, []], r.said);
  });
}

test('in a table that is there, a row that is there already goes on building, and one that is missing stops the build before its first write', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec([ACTIVE]))).ok, true);
  await env.add({ contoso_name: 'B' });
  const there = await env.build(spec([ACTIVE, SHIPPED]));
  assert.equal(there.ok, true, there.said);
  assert.deepEqual(there.sent.filter(isInsert), []);
  // What the first look settled is not looked at again before the rows: one look more than the same build with an active reason sends, in the whole build.
  const plain = await env.build(spec([ACTIVE, { ...SHIPPED, statusReason: 'In Review' }]));
  assert.equal(plain.ok, true, plain.said);
  const [table, rows, status] = [there, plain].map(({ sent }) => [sent.filter((l) => l === TABLE_READ).length, sent.filter((l) => /^GET \/contoso_orders\?/.test(l)).length, sent.filter((l) => l === STATUS_READ).length]).reduce((a, b) => a.map((n, i) => n - b[i]));
  assert.deepEqual([table, rows, status, there.sent.length - plain.sent.length], [1, 1, 0, 2]);
  // Only the row to add is named.
  refusedBeforeAnyWrite(await env.build(spec([ACTIVE, SHIPPED, { ...SHIPPED, contoso_name: 'C' }])), MISSING(2, 'C'));
});

test('rows without a key stop the build while their table is empty, and are left out as before once it has rows', TIMEOUT, async () => {
  const env = environment();
  const rows = [{ contoso_note: 'first' }, { contoso_note: 'second', statusReason: 'Shipped' }];
  assert.equal((await env.build(spec())).ok, true);
  refusedBeforeAnyWrite(await env.build(spec(rows)), `sampleData['contoso_order'][1]: This table has no rows, so the build would add this one${INACTIVE} R${WITHOUT}`);
  await env.add({ contoso_note: 'first' });
  const left = await env.build(spec(rows));
  assert.equal(left.ok, true, left.said);
  assert.deepEqual(left.sent.filter(isInsert), []);
});

// A maker meets this without having done anything wrong: the build added the row, they renamed it in the app. Both ways out are followed as they are printed.
test('a row renamed in the app whose status reason is an inactive one: each way out the stop names ends in a finished build, and its present name adds no second row', TIMEOUT, async () => {
  const env = environment();
  const { statusReason, ...plain } = SHIPPED;
  assert.equal((await env.build(spec([ACTIVE, plain]))).ok, true);
  await env.rename('B', 'Renamed');
  refusedBeforeAnyWrite(await env.build(spec([ACTIVE, SHIPPED])), MISSING(1, 'B'));
  const present = await env.build(spec([ACTIVE, { ...SHIPPED, contoso_name: 'Renamed' }]));
  assert.deepEqual([present.ok, present.sent.filter(isInsert), env.rows().sort()], [true, [], ['A', 'Renamed']], present.said);
  const without = await env.build(spec([ACTIVE, { ...plain, contoso_name: 'C' }]));
  assert.deepEqual([without.ok, env.rows().sort()], [true, ['A', 'C', 'Renamed']], without.said);
});

test('the stop names the column of an alternate key, and the status code of a row that states one', () => {
  assert.equal(inactiveRowStop('contoso_order', [{ contoso_code: 7, statuscode: 2 }], [0], { missing: { column: 'contoso_code', value: 7, name: false } }),
    "sampleData['contoso_order'][0]: No row whose contoso_code is '7' was found, so the build would add it, and Dataverse adds no row as Inactive ('2'). If you changed the contoso_code of that row in the app, use its present value here and in each `$parent.match` that names the row. Otherwise remove `statuscode` from this row; you can deactivate it in the app after the build.");
});

test('what cannot be read stops nothing: the build goes on as it did', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec([ACTIVE]))).ok, true);
  await env.add({ contoso_name: 'B' });
  for (const [status, answer] of [[403, { statusCode: 403, headers: {}, body: '{}' }], ['a 200 that is no list', { statusCode: 200, headers: {}, body: '{}' }]]) {
    let refused = false;
    const r = await env.build(spec([ACTIVE, SHIPPED]), {}, (req) => (!refused && /\/contoso_orders\?/.test(req.url) ? (refused = true, answer) : null));
    assert.equal(refused, true);
    assert.equal(r.ok, true, `${status}: ${r.said}`);
  }
});

const { inactiveRowStop } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'sample-row-values.js'));
const { refuseInactiveSampleRows } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'inactive-sample-rows.js'));
// What the spec calls a reason is not read as what the deployed one is: it stops only for a code that Dataverse lists under the Inactive state.
test('only a code that is listed under the Inactive state now stops the run, whatever the spec calls it', async () => {
  const look = async (options, rows = [ACTIVE, SHIPPED], more = {}) => {
    const asked = [];
    const get = async (at) => {
      asked.push(`GET ${at}`);
      if (at.includes('StatusAttributeMetadata')) { if (options instanceof Error) throw options; return options; }
      return { status: 200, body: at.startsWith('/EntityDefinitions') ? { LogicalName: 'contoso_order', EntitySetName: 'contoso_orders', PrimaryIdAttribute: 'contoso_orderid', TableType: 'Standard' } : { value: [] } };
    };
    const stopped = await refuseInactiveSampleRows({ spec: spec(rows), provision: { dataverse: { get } }, ...more }).then(() => false, (e) => e.code);
    return [stopped, asked.length];
  };
  const listed = (...options) => ({ status: 200, body: { value: [{ LogicalName: 'statuscode', OptionSet: { Options: options.map(([Value, State]) => ({ Value, State })) } }] } });
  const STOPS = 'SAMPLE_DATA_INACTIVE_STATUS';
  assert.deepEqual(await look(listed([1, 0], [2, 1], [100000001, 1])), [STOPS, 3]);
  for (const options of [listed([1, 0], [2, 1], [100000001, 0]), listed([1, 0], [2, 1]), { status: 403, body: {} }, { status: 200, body: {} }, new Error('socket hang up')]) assert.deepEqual(await look(options), [false, 3], JSON.stringify(options));
  // A code of the row's own.
  assert.deepEqual(await look(listed([1, 0], [2, 1]), [{ contoso_name: 'A', statuscode: 2 }]), [STOPS, 3]);
  assert.deepEqual(await look(listed([1, 0], [2, 0]), [{ contoso_name: 'A', statuscode: 2 }]), [false, 3]);
  // A table this run made holds none of the rows, and its options are read all the same.
  const made = { made: (name) => name === 'contoso_order' };
  assert.deepEqual(await look(listed([100000001, 1]), undefined, made), [STOPS, 1]);
  assert.deepEqual(await look(listed([100000001, 0]), undefined, made), [false, 1]);
  // The value the run read for the reason, where it is another than the declared one.
  assert.deepEqual(await look(listed([100000001, 0], [100000007, 1]), undefined, { ...made, captured: { contoso_order: { Shipped: { value: 100000007, stateCode: 1 } } } }), [STOPS, 1]);
});

test('an answer with a row that does not say its id or its key is no answer about the rows, and stops nothing', async () => {
  const looked = async (...value) => {
    let statusReads = 0;
    const get = async (at) => {
      if (at.includes('StatusAttributeMetadata')) { statusReads += 1; return { status: 200, body: { value: [{ LogicalName: 'statuscode', OptionSet: { Options: [{ Value: 100000001, State: 1 }] } }] } }; }
      return { status: 200, body: at.startsWith('/EntityDefinitions') ? { LogicalName: 'contoso_order', EntitySetName: 'contoso_orders', PrimaryIdAttribute: 'contoso_orderid', TableType: 'Standard' } : { value } };
    };
    const settled = new Set();
    const stopped = await refuseInactiveSampleRows({ spec: spec([ACTIVE, SHIPPED, { ...SHIPPED, contoso_name: 'C' }]), provision: { dataverse: { get } }, settled }).then(() => false, (e) => e.message);
    return { stopped, statusReads, settled: settled.size };
  };
  const row = (contoso_name, contoso_orderid) => ({ ...(contoso_name ? { contoso_name } : {}), ...(contoso_orderid ? { contoso_orderid } : {}) });
  for (const rows of [[row('B')], [row('B', 'id-b'), row('C')], [row('B', 7)], [row(null, 'id-b')], [null], ['B'], [row('B', 'id-b'), {}], [{ contoso_name: '', contoso_orderid: 'id-b' }]]) assert.deepEqual(await looked(...rows), { stopped: false, statusReads: 0, settled: 0 }, JSON.stringify(rows));
  // Whole answers say what they said.
  assert.deepEqual(await looked(row('B', 'id-b'), row('C', 'id-c')), { stopped: false, statusReads: 0, settled: 1 });
  assert.match((await looked(row('B', 'id-b'))).stopped, /^sample-data failed: sampleData\['contoso_order'\]\[2\]: No row named 'C' was found/);
});

// Measured live: a new row with an inactive status code is refused with every state code, and one with `statecode: 1` alone is stored as Active.
test('a status code a row states itself is judged like a status reason, where it is known to be an inactive one', async () => {
  const refused = (s) => validateAppSpec(s, { profile: 'deploy' }).warnings.filter((w) => /is one of the Inactive state/.test(w));
  const one = (row, more) => spec([{ contoso_name: 'A', ...row }], more);
  assert.deepEqual(refused(one({ statuscode: 2 })), ["sampleData['contoso_order'][0]: the status code 2 is one of the Inactive state, and Dataverse refuses to add a row in that state. Give it an Active status reason or none, and deactivate the row in the app after the build."]);
  for (const row of [{ statuscode: 2, statecode: 1 }, { statuscode: 2, statecode: 0 }, { statuscode: 100000001 }]) assert.equal(refused(one(row)).length, 1, JSON.stringify(row));
  for (const row of [{ statuscode: 1 }, { statuscode: 100000000 }, { statuscode: 7 }, { statuscode: null }, { statuscode: 2, statusReason: 'In Review' }]) assert.deepEqual(refused(one(row)), [], JSON.stringify(row));
  assert.deepEqual(refused(one({ statuscode: 2 }, { existing: true })), [], 'a table the app did not make can have another code 2');

  const empty = { get: async (at) => ({ status: 200, body: at.includes('StatusAttributeMetadata') ? { value: [{ LogicalName: 'statuscode', OptionSet: { Options: [{ Value: 2, State: 1 }] } }] }
    : at.startsWith('/EntityDefinitions') ? { LogicalName: 'contoso_order', EntitySetName: 'contoso_orders', PrimaryIdAttribute: 'contoso_orderid', TableType: 'Standard' } : { value: [] } }) };
  const check = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'sample-data.js')).checkInactiveSampleRows;
  // Without the data-model phase too: such a row is sent as it is.
  for (const has of [() => true, (phase) => phase === 'sample-data']) {
    await assert.rejects(check({ spec: one({ statuscode: 2 }), provision: { dataverse: empty }, sampleData: true, has, opts: {} }), { code: 'SAMPLE_DATA_INACTIVE_STATUS' });
  }
});

test('a state code of its own is said to be passed over, and stops nothing', () => {
  const said = (row) => { const { errors, warnings } = validateAppSpec(spec([ACTIVE, { contoso_name: 'B', ...row }]), { profile: 'deploy' }); assert.deepEqual(errors, []); return warnings.filter((w) => /statecode/.test(w)); };
  assert.deepEqual(said({ statecode: 1 }), ["sampleData['contoso_order'][1]: Dataverse passes over statecode 1 when it adds a row, without a word: the row is added as Active. Leave statecode out, and deactivate the row in the app after the build."]);
  for (const row of [{ statecode: 0 }, { statecode: 1, statuscode: 2 }, { statecode: 1, statusReason: 'Shipped' }, {}]) assert.deepEqual(said(row), [], JSON.stringify(row));
});

test('a 404 of the table from a gateway stops no build whose rows are there', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec())).ok, true);
  await env.add({ contoso_name: 'A' });
  await env.add({ contoso_name: 'B' });
  let asked = 0;
  const r = await env.build(spec([ACTIVE, SHIPPED]), {}, (req) => (decodeURIComponent(req.url).endsWith(TABLE_READ.slice(4)) && !asked ? (asked += 1, { statusCode: 404, headers: { 'content-type': 'text/html' }, body: '<html><body>Not found</body></html>' }) : null));
  assert.deepEqual([asked, r.ok, r.sent.filter(isInsert)], [1, true, []], r.said);
});
test('a table whose rows are read only in part is not taken for an empty one: its rows without a key are left out, as before', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec())).ok, true);
  const partial = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ '@odata.count': 0, value: [], '@Microsoft.Dynamics.CRM.morerecords': true }) };
  const uncounted = { ...partial, body: JSON.stringify({ value: [] }) };
  for (const answer of [partial, uncounted]) {
    const r = await env.build(spec([{ contoso_note: 'x', statusReason: 'Shipped' }]), {}, (req) => (req.method === 'GET' && /\/contoso_orders\?/.test(req.url) ? answer : null));
    assert.equal(r.ok, true, r.said);
    assert.deepEqual(r.sent.filter(isInsert), []);
  }
});

// What the guide promises, and no more: rows found by a key on a column the spec does not declare are not looked up here.
test('rows with a text key the spec does not declare are not looked up in a table that is there: Dataverse refuses them, as the guide says', TIMEOUT, async () => {
  const env = environment();
  const code = { schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 20 };
  const keyed = (declared) => {
    const s = spec(declared ? undefined : [{ contoso_code: 'c1', contoso_name: 'B', statusReason: 'Shipped' }], { alternateKeys: [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }] });
    if (declared) s.entities[0].columns.push(code);
    return s;
  };
  const made = await env.build(keyed(true));
  assert.equal(made.ok, true, made.said);
  const r = await env.build(keyed(false));
  assert.equal(r.ok, false);
  assert.equal(r.sent.filter(isInsert).length, 1);
  assert.match(r.said, /is not a valid status code/);
  const guide = require('node:fs').readFileSync(path.join(PLUGIN_ROOT, 'references', 'app-spec-schema.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(guide, /when rows are found by a key on a column the spec does not declare, or when the environment does not answer, Dataverse refuses the row instead, after the tables were written/);
});

test('a build that adds no sample row asks nothing and goes on; the check of the spec warns wherever it is judged', TIMEOUT, async () => {
  const s = spec([ACTIVE, SHIPPED]);
  const warned = (options) => validateAppSpec(s, options).warnings.filter((w) => w.startsWith(WARNED));
  assert.equal(warned({ profile: 'deploy' }).length, 1);
  assert.equal(warned({ profile: 'deploy', sampleDataNotLoaded: true }).length, 1);
  assert.deepEqual(validateAppSpec(s, { profile: 'deploy' }).errors, []);
  assert.deepEqual(validateAppSpec(spec([ACTIVE]), { profile: 'deploy' }).warnings.filter((w) => w.includes('Inactive')), []);
  const r = await environment().build(s, { sampleData: false });
  assert.equal(r.ok, true, r.said);
  assert.deepEqual(ownReads(r.sent), []);
});
