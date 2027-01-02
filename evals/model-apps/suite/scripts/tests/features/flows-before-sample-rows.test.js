'use strict'; // @test area=features layer=entry kind=behaviour
// Dataverse gives a row its place in a process flow (an instance: the stage bar on its form) only when the row is made while the flow is active, with CreateMultiple too (seen live). So a build that adds sample rows to a
// table with a flow makes and activates its flows before it adds the rows. Every other build keeps its order, and only rows without a key in a table that is there and empty cost a build one read more. The rows stay ahead of the business rules, which could change them.
// Whole builds over the REAL vendored SDK and the plugin's own HTTP client, on the stateful fake Dataverse; a row is given its instance here, as the platform gives it.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { planFor, PHASES } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-build.js'));
const { STAGES } = require(path.join(PLUGIN_ROOT, 'engine', 'support', 'stages.js'));

const LIMIT = { timeout: 240000 };
const table = (name, label) => ({ schemaName: name, displayName: label, pluralName: `${label}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text' }] });
const flow = (entity = 'contoso_log', name = 'Log handling', rest = {}) => ({ name, entity, stages: [{ name: 'Start', steps: [{ name: 'Note', field: 'contoso_note' }] }], ...rest });
const named = (...names) => names.map((name) => ({ contoso_name: name }));
const spec = ({ flows = [flow()], rows = named('A', 'B'), rule = false } = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Logs' },
  entities: [table('contoso_log', 'Log'), table('contoso_entry', 'Entry')],
  ...(rows ? { sampleData: { contoso_log: rows } } : {}),
  businessProcessFlows: flows,
  ...(rule ? { businessRules: [{ name: 'Note needed', entity: 'contoso_log', conditions: [{ field: 'contoso_name', operator: 'Equals', value: 'A' }], actions: [{ type: 'SetBusinessRequired', field: 'contoso_note', required: true }] }] } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
});
const pathOf = (r) => decodeURIComponent(r.url).replace(/^.*\/api\/data\/v9\.\d/, '');
const ROWS = '/contoso_logs/Microsoft.Dynamics.CRM.CreateMultiple';

async function world() {
  const org = createLifecycleOrg({ processFlowTables: true });
  const instances = new Map(); // row name -> how many flows of its table were active when it was made
  let on = () => null, sent = [];
  const active = (entity) => org.find('workflows', (w) => Number(w.category) === 4 && w.primaryentity === entity && Number(w.statecode) === 1).length;
  const request = async (req) => {
    sent.push(`${req.method} ${pathOf(req)}`);
    const own = await on(req);
    if (own) return own;
    if (req.method === 'POST' && pathOf(req) === ROWS) for (const row of JSON.parse(req.body).Targets) instances.set(row.contoso_name, active('contoso_log'));
    return org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('flow-first-'));
  const build = async (s, answer = () => null) => {
    on = answer;
    sent = [];
    const { result, warnings = [] } = await harness.build(s, { verify: false }).catch((stop) => ({ result: { ok: false, error: stop.message } }));
    return { ok: result.ok, message: String(result.error || ((result.errors || [])[0] || {}).message || (result.errors || [])[0] || ''), warnings, sent, at: (pattern) => sent.findIndex((line) => pattern.test(line)) };
  };
  const call = (method, at, body) => org.request({ method, url: `${org.origin}/api/data/v9.2/${at}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { org, build, instances, call };
}

test('the sample rows of a table with a process flow are added once the flow is active, before any view, form or rule', LIMIT, async () => {
  const { build, instances } = await world();
  const r = await build(spec({ rule: true }));
  assert.equal(r.ok, true, r.message);
  assert.deepEqual([...instances], [['A', 1], ['B', 1]]);
  const rows = r.at(/^POST \/contoso_logs\//), views = r.at(/^(POST|PATCH) \/savedqueries/), rule = r.sent.findIndex((line, i) => i > rows && /^POST \/workflows/.test(line));
  assert.ok(rows > r.at(/^POST \/workflows/) && (views < 0 || views > rows) && rule > rows, r.sent.filter((line) => !line.startsWith('GET')).join('\n'));
});

test('both flows of one table are active before its rows', LIMIT, async () => {
  const { build, instances } = await world();
  const r = await build(spec({ flows: [flow(), flow('contoso_log', 'Log review')] }));
  assert.deepEqual([r.ok, [...instances]], [true, [['A', 2], ['B', 2]]], r.message);
});

test('a rebuild adds nothing for the rows that are there, and a new row meets the flow, also one somebody switched off', LIMIT, async () => {
  const { org, build, instances, call } = await world();
  assert.equal((await build(spec())).ok, true);
  const same = await build(spec());
  assert.deepEqual([same.ok, same.at(/^POST \/contoso_logs/)], [true, -1], same.message);
  const [{ workflowid }] = org.find('workflows', (w) => Number(w.category) === 4);
  assert.equal((await call('PATCH', `workflows(${workflowid})`, { statecode: 0, statuscode: 1 })).statusCode, 204);
  instances.clear();
  const more = await build(spec({ rows: named('A', 'B', 'C') }));
  assert.deepEqual([more.ok, [...instances]], [true, [['C', 1]]], more.message);
});

test('a flow Dataverse refuses to switch on again is warned of, and the rows are added all the same', LIMIT, async () => {
  const { org, build, instances, call } = await world();
  assert.equal((await build(spec())).ok, true);
  const [{ workflowid }] = org.find('workflows', (w) => Number(w.category) === 4);
  await call('PATCH', `workflows(${workflowid})`, { statecode: 0, statuscode: 1 });
  instances.clear();
  const no = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'not allowed' } }) };
  const r = await build(spec({ rows: named('A', 'B', 'C') }), (req) => (req.method === 'PATCH' && pathOf(req).startsWith('/workflows(') ? no : null));
  assert.deepEqual([r.ok, [...instances]], [true, [['C', 0]]], r.message);
  assert.ok(r.warnings.some((w) => /could not be activated/.test(w)), r.warnings.join('\n'));
});

test('a build that stops at the flow has added no row, and the same command finishes it', LIMIT, async () => {
  const { org, build, instances } = await world();
  const no = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'not allowed' } }) };
  const r = await build(spec(), (req) => (req.method === 'POST' && pathOf(req).startsWith('/workflows') ? no : null));
  assert.deepEqual([r.ok, instances.size, org.find('contoso_logs', () => true).length], [false, 0, 0]);
  const again = await build(spec());
  assert.deepEqual([again.ok, [...instances]], [true, [['A', 1], ['B', 1]]], again.message);
});

test('rows that are left out, or not asked for, move nothing: the build goes in the order it always had', LIMIT, async () => {
  // A table that holds a maker's row, and a spec that gets its flow now: once without sample rows, once with rows of no key, which are left out there.
  const run = async (rows) => {
    const { org, build, call } = await world();
    assert.equal((await build(spec({ rows: null, flows: [] }))).ok, true);
    assert.equal((await call('POST', 'contoso_logs', { contoso_name: 'Of a maker' })).statusCode, 204);
    const r = await build(spec({ rows }));
    assert.deepEqual([r.ok, org.find('contoso_logs', () => true).length], [true, 1], r.message);
    return r;
  };
  const plain = await run(null), left = await run([{ contoso_note: 'one' }, { contoso_note: 'two' }]);
  assert.ok(left.at(/^POST \/workflows/) > left.at(/^GET \/savedqueries/), 'the flow is made at its own place, after the views');
  // But for the look at the rows of the table, before anything is written, it sends what the build without sample rows sends, in the same order.
  const asked = ({ sent }) => sent.map((line) => line.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')).filter((line) => !/^GET \/contoso_logs|^GET \/EntityDefinitions\(LogicalName='contoso_log'\)\?/.test(line));
  assert.deepEqual(asked(left), asked(plain));
});

test('rows without a key meet the flow too, in a table that was there and is empty: one look at it more', LIMIT, async () => {
  const { build, instances, org } = await world();
  assert.equal((await build(spec({ rows: null, flows: [] }))).ok, true);
  const r = await build(spec({ rows: [{ contoso_note: 'one' }, { contoso_note: 'two' }] }));
  assert.deepEqual([r.ok, [...instances], org.find('contoso_logs', () => true).length], [true, [[undefined, 1]], 2], r.message);
  assert.equal(r.sent.filter((line) => /^GET \/contoso_logs\?.*\$count=true/.test(line)).length, 2);
});

test('a persona that may run the flow gets its access in the security phase, where its role is made, in either order', LIMIT, async () => {
  const { org, build } = await world();
  const s = { ...spec({ flows: [flow('contoso_log', 'Log handling', { securityRoles: { personas: ['Clerk'] } })] }), personas: [{ persona: 'Clerk', jobs: [{ name: 'Work', privileges: [{ entity: 'contoso_log', access: ['read'] }] }] }] };
  const r = await build(s);
  assert.equal(r.ok, true, r.message);
  const [role] = org.find('roles', (x) => x.name === 'Clerk'), grant = r.sent.findIndex((line) => /AddPrivilegesRole$/.test(line));
  assert.ok(role && grant > r.at(/^POST \/roles/) && r.at(/^POST \/roles/) > r.at(/^POST \/contoso_logs\//), r.sent.filter((line) => !line.startsWith('GET')).join('\n'));
});

const PHASE_ORDER = (s, options = {}) => [...new Set(planFor(s, { phases: PHASES, sampleData: true, ...options }).map((item) => item.phase))].filter((phase) => ['sample-data', 'web-resources', 'business-rules', 'business-process-flows'].includes(phase));
test('the plan lists the flows where the build makes them: first only when this run adds rows to the table of one', () => {
  assert.deepEqual(PHASE_ORDER(spec({ rule: true })), ['business-process-flows', 'sample-data', 'business-rules']);
  const last = ['sample-data', 'business-rules', 'business-process-flows'];
  assert.deepEqual(PHASE_ORDER(spec({ rule: true, flows: [flow('contoso_entry')] })), last, 'a flow of a table without rows');
  assert.deepEqual(PHASE_ORDER(spec({ rule: true, flows: [flow('contoso_log', 'Draft', { status: 'Draft' })] })), last, 'a Draft flow gives no instance');
  assert.deepEqual(PHASE_ORDER(spec({ rule: true }), { sampleData: false }), ['business-rules', 'business-process-flows']);
  assert.deepEqual(PHASE_ORDER(spec({ rule: true }), { phases: STAGES.data }), ['sample-data']);
  assert.deepEqual(PHASE_ORDER(spec({ rule: true, flows: [flow('Contoso_Log'), flow('contoso_entry', 'Other')] })), ['business-process-flows', 'sample-data', 'business-rules'], 'all flows together, whatever the spelling of the table');
});
