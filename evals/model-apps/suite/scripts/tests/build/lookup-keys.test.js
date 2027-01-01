'use strict'; // @test area=build layer=entry kind=behaviour
// Alternate keys over a lookup, which Dataverse refuses while the lookup is not there: the build makes them after the relationship that makes it, and both plans list them there. What a build says of a key whose
// index failed or is not ready. And the sample-data step, which says how many rows it added and how many were there. Whole builds, or the page flow's table command, over the REAL vendored SDK and the plugin's own
// HTTP client, on the stateful fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { withStderrLines } = require('../helpers/stderr-lines.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const host = (name) => require(path.join(PLUGIN_ROOT, 'scripts', 'host', name));
const { createAzHttpClient } = host('sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = host('sdk-bundle.js');
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const { lintAppSpec } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'spec-lint.js'));
const { createEngine } = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));

const LIMIT = { timeout: 240000 };
const column = (name) => ({ schemaName: name, displayName: name.slice(8), type: 'Text', maxLength: 50 });
const key = (name, columns, displayName = name) => ({ schemaName: name, displayName, columns });
const PLAIN = key('contoso_codekey', ['contoso_code']);
const OVER_LOOKUP = key('contoso_logcodekey', ['contoso_LogRef', 'contoso_code']);
const table = (name, label, extra = {}) => ({ schemaName: name, displayName: label, pluralName: `${label}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [column('contoso_code')], ...extra });
const PARENT = { type: 'OneToMany', referenced: 'contoso_log', referencing: 'contoso_entry', lookup: { schemaName: 'contoso_LogRef', displayName: 'Log' } };
const spec = ({ keys = [], name = {}, relationships = [PARENT], sampleData } = {}) => {
  const entry = table('contoso_entry', 'Entry', { alternateKeys: keys });
  Object.assign(entry.primaryAttribute, name);
  return {
    schemaVersion: 2, solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' }, app: { name: 'Logs' },
    entities: [entry, table('contoso_log', 'Log')], relationships, ...(sampleData ? { sampleData } : {}),
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
  };
};
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const pathOf = (req) => decodeURIComponent(req.url).replace(/^.*\/v9\.\d/, '');
const isKey = (line) => /^POST \/EntityDefinitions\([^)]*\)\/Keys/.test(line), isRelationship = (line) => line.startsWith('POST /RelationshipDefinitions');
const keysOf = (org, name = 'contoso_entry') => [...org.metadata.tables.get(name).Keys.values()].map((k) => k.SchemaName).sort();
const ordered = (sent) => sent.filter((line) => isKey(line) || isRelationship(line)).map((line) => (isKey(line) ? 'key' : 'relationship'));

function maker(org) {
  let on = () => null;
  const sent = [];
  const harness = createLifecycleHarness({ ...org, request: async (req) => { sent.push(`${req.method} ${pathOf(req)}`); return (await on(req)) || org.request(req); } }, makeTempDir('lookup-keys-'));
  return async (s, answer = () => null, options = {}) => {
    on = answer; sent.length = 0;
    const lines = [];
    const out = await withStderrLines(lines, () => harness.build(s, { verify: false, sleep: async () => {}, ...options })).catch((thrown) => ({ thrown }));
    const stop = out.thrown || (out.result && (out.result.errors || [])[0]) || null;
    return { ok: Boolean(out.result && out.result.ok), message: String((stop && (stop.message || stop.error)) || ''), sent: [...sent], log: [...(out.log || []), ...(out.warnings || []), ...lines].join('\n') };
  };
}
// The page flow's table command.
async function command(org, s, { apply = true } = {}) {
  const lines = [], events = [];
  const http = createAzHttpClient(org.origin, { getToken: () => 'lookup-keys-token-0123456789', sleep: async () => {}, request: (req) => org.request(req) });
  const make = async (extra) => { const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('lookup-keys-')), instanceUrl: org.origin, httpClient: http, ...extra }); await sdk.initWorkspace(); return sdk; };
  const { solution, entities, relationships, sampleData } = s;
  const deps = apply ? { sdk: await make({ solutionUniqueName: solution.uniqueName }), provision: await make({}), warn: (text) => lines.push(text), emit: (event) => events.push(event) } : {};
  const result = await withStderrLines(lines, () => provisionEntities({ solution, entities, relationships, ...(sampleData ? { sampleData } : {}) }, { apply, sampleData: Boolean(sampleData) }, deps));
  return { result, said: lines.join('\n'), events };
}

test('a key over a lookup is made after the relationship that makes the lookup; a key over plain columns where it always was', LIMIT, async () => {
  const org = createLifecycleOrg();
  const r = await maker(org)(spec({ keys: [OVER_LOOKUP, PLAIN] }));
  assert.equal(r.ok, true, r.message);
  assert.deepEqual([ordered(r.sent), keysOf(org)], [['key', 'relationship', 'key'], ['contoso_codekey', 'contoso_logcodekey']]);
  const other = await command(createLifecycleOrg(), spec({ keys: [OVER_LOOKUP] }));
  assert.equal(other.result.ok, true, other.said);
});

test('a folder that stopped at such a key gets through on the next run, and the run after it writes no schema', LIMIT, async () => {
  const org = createLifecycleOrg(), build = maker(org), s = spec({ keys: [PLAIN, OVER_LOOKUP] });
  // As the version before left it: both tables are there with their columns and the plain key, and neither the relationship nor the other key.
  const stopped = await build(s, (req) => (isRelationship(`${req.method} ${pathOf(req)}`) ? json(400, { error: { code: '0x80048403', message: 'stopped here' } }) : null));
  assert.deepEqual([stopped.ok, keysOf(org)], [false, ['contoso_codekey']]);
  const r = await build(s);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual([ordered(r.sent), keysOf(org)], [['relationship', 'key'], ['contoso_codekey', 'contoso_logcodekey']]);
  const again = await build(s);
  assert.deepEqual([again.ok, ordered(again.sent)], [true, []]);
});

test('the other rules of a key hold for one over a lookup too: the length of the name column, a label in several languages, a lookup that is there', LIMIT, async () => {
  const withName = key('contoso_lognamekey', ['contoso_logref', 'contoso_name']);
  for (const [what, keys, name] of [
    ['a name column whose length is set', [withName], { maxLength: 120 }],
    ['the same, labelled in several languages', [{ ...withName, displayName: { 1033: 'Log and name', 1031: 'Protokoll und Name' } }], { maxLength: 120 }],
  ]) {
    const org = createLifecycleOrg({ provisionedLanguages: [1033, 1031] });
    const r = await maker(org)(spec({ keys, name }));
    assert.deepEqual([r.ok, ordered(r.sent), keysOf(org)], [true, ['relationship', 'key'], ['contoso_lognamekey']], `${what}: ${r.message}`);
    const label = org.metadata.tables.get('contoso_entry').Keys.get('contoso_lognamekey').DisplayName.LocalizedLabels.length;
    assert.equal(label, typeof keys[0].displayName === 'string' ? 1 : 2, `${what}: its label`);
  }
  const org = createLifecycleOrg(), build = maker(org);
  const before = await build(spec());
  const bare = await build(spec());
  const r = await build(spec({ keys: [OVER_LOOKUP] }));
  assert.deepEqual([before.ok, r.ok, ordered(r.sent), r.sent.length - bare.sent.length], [true, true, ['key'], 1], r.message);
});

test('both plans list the keys where the build makes them', LIMIT, async () => {
  const s = spec({ keys: [OVER_LOOKUP, PLAIN, key('contoso_bothkey', ['contoso_logref', 'contoso_name'])], name: { maxLength: 120 } });
  const ORDER = ['alt key contoso_entry.contoso_codekey', 'relationship 1:N contoso_log->contoso_entry', 'alt key contoso_entry.contoso_logcodekey', 'primary column length contoso_entry.contoso_name', 'alt key contoso_entry.contoso_bothkey'];
  const listed = (labels) => labels.filter((label) => ORDER.some((one) => label.startsWith(one))).map((label) => ORDER.find((one) => label.startsWith(one)));
  const { planFor } = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'plan.js'));
  assert.deepEqual(listed(planFor(s, {}).map((item) => item.label)), ORDER);
  const dry = await command(createLifecycleOrg(), s, { apply: false });
  assert.deepEqual(listed(dry.result.plan), ORDER);
  const run = await command(createLifecycleOrg(), s);
  assert.deepEqual(listed(run.events.filter((event) => event.status !== 'start').map((event) => event.label)), ORDER);
});

test('the authoring check takes a key over a lookup that a relationship of the spec makes on that table, and no other', () => {
  const errors = (s) => lintAppSpec(s).errors.filter((line) => line.includes('Alternate key'));
  assert.deepEqual(errors(spec({ keys: [OVER_LOOKUP] })), []);
  const unknown = ["Alternate key contoso_entry.contoso_logcodekey references unknown column 'contoso_LogRef'"];
  assert.deepEqual(errors(spec({ keys: [OVER_LOOKUP], relationships: [] })), unknown, 'no relationship');
  assert.deepEqual(errors(spec({ keys: [OVER_LOOKUP], relationships: [{ ...PARENT, referenced: 'contoso_entry', referencing: 'contoso_log' }] })), unknown, 'the lookup is on the other table');
});

test('a build says of a key it finds that its index failed, or is not ready yet, without a request more, and goes on', LIMIT, async () => {
  const org = createLifecycleOrg(), build = maker(org), s = spec({ keys: [PLAIN] });
  assert.equal((await build(s)).ok, true);
  const index = (state) => { org.metadata.tables.get('contoso_entry').Keys.get('contoso_codekey').EntityKeyIndexStatus = state; };
  const quiet = await build(s);
  assert.doesNotMatch(quiet.log, /alt key contoso_entry\.contoso_codekey:/);
  for (const [state, words] of [
    ['Failed', /alt key contoso_entry\.contoso_codekey: the key is there, but its index could not be built \(Failed\), so Dataverse does not enforce it\. .*change or remove the repeated rows, then delete the key and run a full build/],
    ['Pending', /alt key contoso_entry\.contoso_codekey: the key is there, but its index is still being built \(Pending\), so Dataverse does not refuse a repeated value yet, and the index fails if rows repeat one\. The build does not wait for it: run verify later/],
    ['InProgress', /its index is still being built \(InProgress\)/],
  ]) {
    index(state);
    const r = await build(s);
    assert.deepEqual([r.ok, r.sent.length], [true, quiet.sent.length], state);
    assert.match(r.log, words);
    assert.match((await command(org, s)).said, words, `${state}, the table command`);
  }
});

test('the sample-data step says how many rows it added and how many were there, and the engine answers both', LIMIT, async () => {
  const rows = (...names) => ({ contoso_log: names.map((name) => ({ contoso_name: name })) });
  const org = createLifecycleOrg(), build = maker(org);
  const label = (r) => /(\d+ record\(s\) -> contoso_log[^\n]*)/.exec(r.log)[1];
  const seen = [];
  for (const names of [['A', 'B'], ['A', 'B'], ['A', 'B', 'C']]) { const r = await build(spec({ sampleData: rows(...names) })); assert.equal(r.ok, true, r.message); seen.push(label(r)); }
  assert.deepEqual(seen, ['2 record(s) -> contoso_log', '2 record(s) -> contoso_log (exists \u2014 reuse)', '3 record(s) -> contoso_log (1 added, 2 already there)']);
  const http = createAzHttpClient(org.origin, { getToken: () => 'lookup-keys-token-0123456789', sleep: async () => {}, request: (req) => org.request(req) });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('lookup-keys-')), instanceUrl: org.origin, httpClient: http });
  await sdk.initWorkspace();
  const add = async (names) => {
    const environment = { sampleRows: () => rows(...names), emit: () => {}, line: () => {}, withSampleRun: (work) => work({ origin: org.origin, sdk, provision: sdk, dataModel: { entities: {}, statusReasonValues: {} }, seeded: null, records: {} }) };
    return (await createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: {} }).run({ op: 'data.add', input: { spec: spec() } })).result;
  };
  assert.deepEqual(await add(['A', 'B', 'C', 'D']), { tables: [{ table: 'contoso_log', rows: 4, added: 1, there: 3 }] });
  assert.deepEqual(await add(['A', 'B', 'C', 'D']), { tables: [{ table: 'contoso_log', rows: 4, added: 0, there: 4 }] });
});
