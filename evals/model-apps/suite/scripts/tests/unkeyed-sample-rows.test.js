'use strict'; // @test area=build layer=entry kind=behaviour
// Sample rows with no key a later build could find them by (engine/features/tables/unkeyed-sample-rows.js). They are added only where no
// row can be there to match: a table the run made, or one that one read answers is empty. A table that has rows is left as it is with a
// warning, and the rest of the run goes on as a healthy run. A table that cannot be read stops the run before it adds a row, and rows to add
// that bind to a parent row that is left out stop it before it writes anything. A build that adds no sample data, or whose rows all have a key, asks nothing.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');

const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const { decideUnkeyedSampleRows } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'unkeyed-sample-rows.js'));

const ENV = 'https://contoso.crm.dynamics.com';
const table = (schemaName, displayName) => ({
  schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }],
});
// A log table over an entry table that looks it up. `logs` and `entries` are their sample rows.
const spec = (sampleData) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Logs' },
  entities: [table('contoso_log', 'Log'), table('contoso_entry', 'Entry')],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_log', referencing: 'contoso_entry', lookup: { schemaName: 'contoso_logid1', displayName: 'Log' } }],
  views: [{ entity: 'contoso_log', name: 'All Logs', columns: ['contoso_name', 'contoso_note'] }],
  sampleData,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
});
const NO_KEY = [{ contoso_note: 'first' }, { contoso_note: 'second' }];
const ofLog = (note) => ({ $parent: { entity: 'contoso_log', match: { contoso_note: note } } });
const ADVICE = 'Give every row a unique contoso_name, or declare a single-column alternate key on a text column and give every row a unique value in it.';
const added = (name, rows) => `WARNING: the ${rows} sample row(s) for ${name} have no key, so a later build cannot match them. ${ADVICE}\n`;
const left = (name, rows, held) => `WARNING: the ${rows} sample row(s) for ${name} were not added: the table already has ${held}, and sample rows without a key cannot be matched to them. ${ADVICE}\n`;

// One environment over a run of builds: what each printed, and what it sent. `intercept(req)` may answer a request instead of the environment.
function environment() {
  const org = createLifecycleOrg();
  let sent = [];
  let intercept = () => null;
  const request = async (req) => {
    const u = new URL(req.url);
    sent.push(`${req.method} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`);
    return intercept(req) || org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('unkeyed-rows-'));
  const build = async (s, options = {}, answer = () => null) => {
    sent = [];
    intercept = answer;
    const lines = [];
    const write = process.stderr.write;
    process.stderr.write = (text) => { lines.push(String(text)); return true; };
    let out;
    try { out = await harness.build(s, { verify: false, sleep: async () => {}, ...options }); } catch (thrown) { out = { thrown }; } finally { process.stderr.write = write; }
    return { ...out, sent, said: lines.filter((l) => l.startsWith('WARNING: the ')), writes: sent.filter((l) => !l.startsWith('GET ')) };
  };
  return { org, build, rows: (set) => org.find(set, () => true) };
}
const inserts = (sent) => sent.filter((l) => l.includes('CreateMultiple'));
const looks = (sent) => sent.filter((l) => l.includes('$count=true') || l.endsWith('$select=LogicalName,EntitySetName,PrimaryIdAttribute'));
const LOOK_AT = (name) => `GET /EntityDefinitions(LogicalName='${name}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute`;
const COUNT_OF = (name) => `GET /${name}s?$select=${name}id&$count=true`;

test('a build adds rows with no key to the table it makes, and a later build leaves the table as it is and finishes', { timeout: 240000 }, async () => {
  const env = environment();
  const s = spec({ contoso_log: NO_KEY });
  const first = await env.build(s);
  assert.equal(first.result && first.result.ok, true, JSON.stringify(first.thrown || first.result).slice(0, 800));
  assert.deepEqual([inserts(first.sent).length, first.said, env.rows('contoso_logs').length], [1, [added('contoso_log', 2)], 2]);
  assert.deepEqual(looks(first.sent), [], 'the run made the table, so nothing is asked');
  // The unchanged rebuild: no row is added, the reason and the way to a key are said, and the build ends as a healthy one.
  const second = await env.build(s);
  assert.equal(second.result && second.result.ok, true, JSON.stringify(second.thrown || second.result).slice(0, 800));
  assert.deepEqual([inserts(second.sent), second.said, env.rows('contoso_logs').length], [[], [left('contoso_log', 2, '2 rows')], 2]);
  assert.deepEqual(looks(second.sent), [LOOK_AT('contoso_log'), COUNT_OF('contoso_log')]);
  assert.ok(second.log.some((l) => l.includes('2 record(s) -> contoso_log (not added: the table already has 2 rows and these rows have no key)')), second.log.join('\n'));
});

test('a table that is there and empty takes the rows, after one read of its rows', { timeout: 240000 }, async () => {
  const env = environment();
  const bare = spec(undefined);
  delete bare.sampleData;
  await env.build(bare);
  const r = await env.build(spec({ contoso_log: NO_KEY }));
  assert.equal(r.result && r.result.ok, true, JSON.stringify(r.thrown || r.result).slice(0, 800));
  assert.deepEqual([inserts(r.sent).length, r.said, env.rows('contoso_logs').length], [1, [added('contoso_log', 2)], 2]);
  assert.deepEqual(looks(r.sent), [LOOK_AT('contoso_log'), COUNT_OF('contoso_log')]);
  const asked = r.sent.indexOf(COUNT_OF('contoso_log'));
  assert.deepEqual(r.sent.slice(asked + 1, r.sent.indexOf(inserts(r.sent)[0])).filter((l) => !l.startsWith('GET ')), [], 'asked right before the insert, nothing written in between');
});

test('each table is asked right before its own insert: rows another run adds to the second while the first is filled are seen', { timeout: 240000 }, async () => {
  const env = environment();
  const both = spec({ contoso_log: NO_KEY, contoso_entry: [{ contoso_note: 'entry' }] });
  await env.build(both, { sampleData: false });
  let other = null;
  const r = await env.build(both, {}, (req) => {
    if (!other && /contoso_logs\/Microsoft\.Dynamics\.CRM\.CreateMultiple/.test(req.url)) other = env.org.request({ method: 'POST', url: `${env.org.origin}/api/data/v9.2/contoso_entrys`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_note: 'theirs' }) });
    return null;
  });
  assert.equal((await other).statusCode, 204);
  assert.equal(r.result && r.result.ok, true, JSON.stringify(r.thrown || r.result).slice(0, 800));
  assert.deepEqual([inserts(r.sent).length, env.rows('contoso_entrys').length, r.said], [1, 1, [added('contoso_log', 2), left('contoso_entry', 1, '1 row')]]);
  assert.deepEqual(looks(r.sent), [LOOK_AT('contoso_log'), COUNT_OF('contoso_log'), LOOK_AT('contoso_entry'), COUNT_OF('contoso_entry')], 'two reads a table, as before');
  assert.ok(r.sent.indexOf(COUNT_OF('contoso_entry')) > r.sent.indexOf(inserts(r.sent)[0]));
});

test('rows another run adds while this one builds are seen: the table is asked again right before its insert, also when other rows bind to it', { timeout: 240000 }, async () => {
  for (const [what, rows] of [['no row binds to the table', { contoso_log: NO_KEY }], ['rows of another table bind to it', { contoso_log: NO_KEY, contoso_entry: [{ contoso_name: 'E', ...ofLog('first') }] }]]) {
    const env = environment();
    await env.build(spec(rows), { sampleData: false });
    let other = null;
    // This run first adds a column, and the other run's row arrives with that write: after everything read before the first write.
    const grown = spec(rows);
    grown.entities[0].columns.push({ schemaName: 'contoso_more', displayName: 'More', type: 'Text', maxLength: 50 });
    const r = await env.build(grown, {}, (req) => {
      if (req.method === 'GET' || other) return null;
      other = env.org.request({ method: 'POST', url: `${env.org.origin}/api/data/v9.2/contoso_logs`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_note: 'first' }) });
      return null;
    });
    assert.ok(other, what);
    assert.equal((await other).statusCode, 204, what);
    assert.deepEqual([inserts(r.sent), env.rows('contoso_logs').length], [[], 1], what);
    if (rows.contoso_entry) assert.equal(r.thrown && r.thrown.code, 'SAMPLE_DATA_PARENT_NOT_ADDED', what);
    else assert.deepEqual([r.result && r.result.ok, r.said], [true, [left('contoso_log', 2, '1 row')]], what);
  }
});

test('a build without sample data is not stopped by rows with no key: it warns, and asks nothing about them', { timeout: 240000 }, async () => {
  const env = environment();
  const s = spec({ contoso_log: NO_KEY });
  const [warning] = validateAppSpec(s, { profile: 'deploy' }).warnings;
  assert.match(warning, /^sampleData\['contoso_log'\]\[0\]: this row has no contoso_name value/);
  const r = await env.build(s, { sampleData: false });
  assert.equal(r.result && r.result.ok, true, JSON.stringify(r.thrown || r.result).slice(0, 800));
  assert.deepEqual([looks(r.sent), inserts(r.sent), r.said, r.result.warnings], [[], [], [], [warning]]);
});

test('a build whose sample rows all have a key sends no read of its own for them', { timeout: 240000 }, async () => {
  const env = environment();
  const s = spec({ contoso_log: [{ contoso_name: 'A' }, { contoso_name: 'B' }], contoso_entry: [{ contoso_name: 'E' }] });
  for (const run of [1, 2]) {
    const r = await env.build(s);
    assert.equal(r.result && r.result.ok, true, `build ${run}: ${JSON.stringify(r.thrown || r.result).slice(0, 800)}`);
    assert.deepEqual([looks(r.sent), r.said], [[], []], `build ${run}`);
  }
});

const there = (name, rows, column) => `WARNING: the ${rows} sample row(s) for ${name} are already there (found by ${column}) and were left as they are: they bind to sample rows without a key, which this build cannot match.\n`;
const child = (rows) => spec({ contoso_log: NO_KEY, contoso_entry: rows });
const BOUND = [{ contoso_name: 'E1', ...ofLog('first') }, { contoso_name: "E'2", ...ofLog('second') }];

test('an unchanged rebuild leaves keyed rows bound to rows without a key as they are, warns and finishes; what binds to them in turn still finds them', { timeout: 240000 }, async () => {
  const env = environment();
  const first = await env.build(child(BOUND));
  assert.equal(first.result && first.result.ok, true, JSON.stringify(first.thrown || first.result).slice(0, 800));
  const before = env.rows('contoso_entrys').map((row) => JSON.stringify(row)).sort();
  assert.equal(before.length, 2);
  const again = await env.build(child(BOUND));
  assert.equal(again.result && again.result.ok, true, JSON.stringify(again.thrown || again.result).slice(0, 800));
  assert.deepEqual([inserts(again.sent), again.said], [[], [left('contoso_log', 2, '2 rows'), there('contoso_entry', 2, 'contoso_name')]]);
  assert.deepEqual(env.rows('contoso_entrys').map((row) => JSON.stringify(row)).sort(), before, 'the rows are as they were, their parents included');
  // A new row of a third table, bound to one of the rows left as they are: it is added, to that row.
  const deeper = child(BOUND);
  deeper.entities.push(table('contoso_step', 'Step'));
  deeper.relationships.push({ type: 'OneToMany', referenced: 'contoso_entry', referencing: 'contoso_step', lookup: { schemaName: 'contoso_entryref', displayName: 'Entry' } });
  deeper.sampleData.contoso_step = [{ contoso_name: 'S', $parent: { entity: 'contoso_entry', match: { contoso_name: "E'2" } } }];
  const third = await env.build(deeper);
  assert.equal(third.result && third.result.ok, true, JSON.stringify(third.thrown || third.result).slice(0, 800));
  const [step] = env.rows('contoso_steps');
  assert.equal(step._contoso_entryref_value, env.rows('contoso_entrys').find((row) => row.contoso_name === "E'2").contoso_entryid);
});

test('a row that has to be added and binds to a row left out stops the build before any write, naming both tables; rows left out themselves do not', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(child(BOUND));
  const grown = await env.build(child([...BOUND, { contoso_name: 'E3', ...ofLog('first') }]));
  assert.deepEqual([grown.thrown && grown.thrown.code, grown.writes], ['SAMPLE_DATA_PARENT_NOT_ADDED', []], JSON.stringify(grown.result));
  assert.equal(grown.thrown.message, 'sample rows of contoso_entry have to be added, and they bind to sample rows of contoso_log that are not added: contoso_log already has 2 rows and its sample rows have no key, '
    + `so nothing says which row is the parent. Nothing was written. For contoso_log: ${ADVICE} Or run the command without --sample-data.`);
  // Both tables without a key, and both with rows: neither is added, so no row needs its parent.
  const twoKeyless = await env.build(child([{ contoso_note: 'e', ...ofLog('first') }]));
  assert.equal(twoKeyless.result && twoKeyless.result.ok, true, JSON.stringify(twoKeyless.thrown || twoKeyless.result).slice(0, 800));
  assert.deepEqual([inserts(twoKeyless.sent), twoKeyless.said], [[], [left('contoso_log', 2, '2 rows'), left('contoso_entry', 1, '2 rows')]]);
});

test('keyed rows bound to rows left out whose own table cannot be read, or holds two rows for one key, stop the build before any write', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(child(BOUND));
  const refused = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no privilege' } }) };
  const lookup = (req) => /contoso_entrys\?/.test(req.url) && decodeURIComponent(req.url).includes("contoso_name eq '");
  const cut = await env.build(child(BOUND), {}, (req) => (lookup(req) ? refused : null));
  assert.deepEqual([cut.thrown && cut.thrown.code, cut.writes], ['SAMPLE_DATA_STATE_UNREAD', []], JSON.stringify(cut.result));
  assert.match(cut.thrown.message, /^could not read whether the sample rows of contoso_entry are already there \(.+\)\. They bind to rows without a key, so they can only be left as they are, and not added\. Nothing was written\. /);
  const two = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [1, 2].map((n) => ({ contoso_name: 'E1', contoso_entryid: `00000000-0000-4000-8000-00000000000${n}` })) }) };
  const doubled = await env.build(child(BOUND), {}, (req) => (lookup(req) ? two : null));
  assert.deepEqual([doubled.thrown && doubled.thrown.code, doubled.writes], ['SAMPLE_DATA_MATCH_AMBIGUOUS', []], JSON.stringify(doubled.result));
});

test('many keyed rows are looked up in parts a request line can hold, every page read, and one missing row is found out', async () => {
  const names = Array.from({ length: 300 }, (_, i) => `${'x'.repeat(60)} ${i}`);
  const s = child(names.map((name) => ({ contoso_name: name, ...ofLog('first') })));
  const world = (held) => {
    const asked = [];
    const rowsFor = (url) => [...decodeURIComponent(url).matchAll(/contoso_name eq '([^']*)'/g)].map((m) => m[1]).filter((name) => held.includes(name)).map((name) => ({ contoso_name: name, contoso_entryid: `id ${names.indexOf(name)}` }));
    const get = async (url) => {
      const logical = (/LogicalName='([^']+)'/.exec(url) || [])[1];
      if (logical) return { status: 200, body: { EntitySetName: `${logical}s`, PrimaryIdAttribute: `${logical}id` } };
      if (url.includes('$count=true')) return page(1, { '@odata.count': 1 });
      asked.push(url);
      const rows = rowsFor(url);
      return { status: 200, body: { value: rows.slice(0, 5), '@odata.nextLink': `${ENV}/next?${asked.length - 1}` } };
    };
    const getAbsolute = async (url) => ({ status: 200, body: { value: rowsFor(asked[Number(url.split('?')[1])]).slice(5) } });
    return { asked, provision: { dataverse: { get, getAbsolute } } };
  };
  const all = world(names);
  const decided = await decideUnkeyedSampleRows({ spec: s, provision: all.provision, stage: 'run' });
  assert.deepEqual(decided.get('contoso_entry'), { state: 'there', ids: names.map((_, i) => `id ${i}`), column: 'contoso_name' });
  assert.ok(all.asked.length > 1 && all.asked.every((url) => url.length < 10000), String(all.asked.map((url) => url.length)));
  await assert.rejects(decideUnkeyedSampleRows({ spec: s, provision: world(names.slice(0, -1)).provision, stage: 'run' }), { code: 'SAMPLE_DATA_PARENT_NOT_ADDED' });
});

test('a table that cannot be read stops the build before a row is added, whether its rows or the table itself are what cannot be read', { timeout: 240000 }, async () => {
  const env = environment();
  const s = spec({ contoso_log: NO_KEY });
  await env.build(s, { sampleData: false });
  const refused = { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'invalid argument' } }) };
  const signIn = { statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<html>Sign in</html>' };
  for (const [what, match, answer] of [['its rows refused', '$count=true', refused], ['its rows a sign-in page', '$count=true', signIn], ['the table refused', 'PrimaryIdAttribute', refused]]) {
    const r = await env.build(s, {}, (req) => (decodeURIComponent(req.url).includes(match) && /contoso_log/.test(req.url) ? answer : null));
    assert.deepEqual([r.thrown && r.thrown.code, inserts(r.sent)], ['SAMPLE_DATA_STATE_UNREAD', []], `${what}: ${JSON.stringify(r.result || r.thrown.message)}`);
    assert.match(r.thrown.message, /^could not read whether contoso_log already has rows \(.+\)\. Its sample rows have no key, so adding them could add them a second time\. No sample row of contoso_log was written\. /, what);
    // Rows of another table bind to it: that is asked before the first write, and stops the build there.
    const bound = await env.build(child(BOUND), {}, (req) => (decodeURIComponent(req.url).includes(match) && /contoso_log\b|contoso_logs/.test(decodeURIComponent(req.url)) ? answer : null));
    assert.deepEqual([bound.thrown && bound.thrown.code, bound.writes], ['SAMPLE_DATA_STATE_UNREAD', []], what);
    assert.match(bound.thrown.message, / Nothing was written\. /, what);
  }
});

const forbidden = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Principal user is missing prvReadcontoso_log privilege' } }) };
const unseen = (name, rows) => `WARNING: the ${rows} sample row(s) for ${name} were not added: the table may already have rows (this account is not allowed to read it, HTTP 403), and sample rows without a key cannot be matched to them. ${ADVICE}\n`;
test('a table the account may not read gets no row: the build says so in a warning and finishes', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(spec({ contoso_log: NO_KEY }), { sampleData: false });
  const count = (req) => (/contoso_logs\?/.test(req.url) && decodeURIComponent(req.url).includes('$count=true') ? forbidden : null);
  const r = await env.build(spec({ contoso_log: NO_KEY }), {}, count);
  assert.equal(r.result && r.result.ok, true, JSON.stringify(r.thrown || r.result).slice(0, 800));
  assert.deepEqual([inserts(r.sent), r.said], [[], [unseen('contoso_log', 2)]]);
  // Rows of another table to add that bind to its rows: nothing says which row is their parent, so the build stops before any write.
  const bound = await env.build(child(BOUND), {}, count);
  assert.deepEqual([bound.thrown && bound.thrown.code, bound.writes], ['SAMPLE_DATA_PARENT_NOT_ADDED', []], JSON.stringify(bound.result));
});

// ---- What the answers of the two reads mean ------------------------------------------------------------------------------------------
const reader = (page, { definition = { status: 200, body: { LogicalName: 'contoso_log', EntitySetName: 'contoso_logs', PrimaryIdAttribute: 'contoso_logid' } } } = {}) => {
  const sent = [];
  const get = async (url, options) => { sent.push([url, options]); return url.startsWith('/EntityDefinitions') ? definition : page; };
  return { sent, provision: { dataverse: { get } } };
};
const page = (rows, extra = {}) => ({ status: 200, body: { value: Array.from({ length: rows }, (_, i) => ({ contoso_logid: String(i) })), ...extra } });
const decide = async (provision, options = {}) => {
  try { return (await decideUnkeyedSampleRows({ spec: spec({ contoso_log: NO_KEY }), provision, ...options })).get('contoso_log'); } catch (err) { return err.code; }
};

test('the count is asked with one row a page, and only a count of zero over a whole empty page is taken as empty', async () => {
  const next = { '@odata.nextLink': `${ENV}/next` };
  const unproven = { state: 'left', count: 0, capped: false, unproven: true };
  const cases = [
    ['empty', page(0, { '@odata.count': 0 }), { state: 'add' }],
    ['three rows', page(1, { '@odata.count': 3, ...next }), { state: 'left', count: 3, capped: false }],
    ['the most the service counts', page(1, { '@odata.count': 5000, ...next }), { state: 'left', count: 5000, capped: true }],
    ['a row, and a count of none', page(1, { '@odata.count': 0 }), { state: 'left', count: 1, capped: false }],
    ['a row, more to come and no count', page(1, next), { state: 'left', count: 1, capped: true }],
    ['no row on a page that is not the last', page(0, { '@odata.count': 0, ...next }), unproven],
    ['no row, no link, but more rows said', page(0, { '@odata.count': 0, '@Microsoft.Dynamics.CRM.morerecords': true }), unproven],
    ['no row and no count', page(0), unproven],
    ['no row and a count below zero', page(0, { '@odata.count': -1 }), unproven],
    ['no row and a count that is no number', page(0, { '@odata.count': '0' }), unproven],
    ['no row and a count of some', page(0, { '@odata.count': 2 }), { state: 'left', count: 2, capped: false }],
    ['a row and a count below zero', page(1, { '@odata.count': -1 }), { state: 'left', count: 1, capped: false }],
    ['no list', { status: 200, body: {} }, 'SAMPLE_DATA_STATE_UNREAD'],
    ['a read this account may not make', { status: 403, body: { error: {} } }, { state: 'left', count: 0, capped: false, refused: true }],
    ['another refusal', { status: 400, body: { error: {} } }, 'SAMPLE_DATA_STATE_UNREAD'],
  ];
  for (const [what, answer, expected] of cases) {
    const { sent, provision } = reader(answer);
    assert.deepEqual(await decide(provision), expected, what);
    assert.deepEqual(sent[1], ['/contoso_logs?$select=contoso_logid&$count=true', { headers: { Prefer: 'odata.maxpagesize=1' } }], what);
  }
});

test('an answer that does not show the table is empty adds no row: the build says so in a warning and finishes', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(spec({ contoso_log: NO_KEY }), { sampleData: false });
  const noCount = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [] }) };
  const r = await env.build(spec({ contoso_log: NO_KEY }), {}, (req) => (decodeURIComponent(req.url).includes('$count=true') ? noCount : null));
  assert.equal(r.result && r.result.ok, true, JSON.stringify(r.thrown || r.result).slice(0, 800));
  assert.deepEqual([inserts(r.sent), r.said], [[], [`WARNING: the 2 sample row(s) for contoso_log were not added: the table may already have rows (its answer does not show that it is empty), and sample rows without a key cannot be matched to them. ${ADVICE}\n`]]);
});

test('a table is asked right before its insert: not when this run made it, inserted its rows already, or read rows in it before its first write', async () => {
  const quiet = () => reader(page(1, { '@odata.count': 1 }));
  for (const [what, options, expected] of [
    ['made by this run', { made: () => true }, { state: 'add' }],
    ['read as having rows before the first write', { prior: new Map([['contoso_log', { state: 'left', count: 4, capped: false }]]) }, { state: 'left', count: 4, capped: false }],
    ['its rows inserted by an earlier attempt', { seeded: { environment: ENV, done: new Map([[JSON.stringify([ENV, 'contoso_log']), () => []]]) } }, undefined],
  ]) {
    const { sent, provision } = quiet();
    assert.deepEqual([await decide(provision, options), sent], [expected, []], what);
  }
  // Missing or empty before the first write, and not made by this run: someone else may have made or filled it since, so it is asked again.
  for (const state of ['new', 'add']) {
    const { sent, provision } = quiet();
    assert.deepEqual([await decide(provision, { prior: new Map([['contoso_log', { state }]]) }), sent.length], [{ state: 'left', count: 1, capped: false }, 2], state);
  }
  // Before the first write a table is asked only when other sample rows bind to it.
  const alone = quiet();
  assert.deepEqual([await decide(alone.provision, { stage: 'run' }), alone.sent], [undefined, []]);
  const gone = reader(page(0), { definition: { status: 404, body: {} } });
  const bound = await decideUnkeyedSampleRows({ spec: child(BOUND), provision: gone.provision, stage: 'run' });
  assert.deepEqual([bound.get('contoso_log'), await decide(gone.provision)], [{ state: 'new' }, 'SAMPLE_DATA_STATE_UNREAD']);
});

// ---- provision-entities ---------------------------------------------------------------------------------------------------------------
test('provision-entities adds rows with no key to a table it makes, leaves them out on the next run, and adds none when it cannot tell', { timeout: 240000 }, async () => {
  const org = createLifecycleOrg();
  const { solution, entities, relationships, sampleData } = spec({ contoso_log: NO_KEY });
  const input = { solution, entities, relationships, sampleData };
  const plan = await provisionEntities(input, { sampleData: true }, {});
  assert.ok(plan.ok && plan.plan.includes('2 record(s) -> contoso_log (no key: added only while the table is empty)'), JSON.stringify(plan));
  const run = async (answer = () => null) => {
    const sent = [];
    const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
    const request = async (req) => { sent.push(`${req.method} ${decodeURIComponent(req.url)}`); return answer(req) || org.request(req); };
    const make = async (extra) => {
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('unkeyed-rows-provision-')), instanceUrl: org.origin,
        httpClient: createAzHttpClient(org.origin, { getToken: () => 'unkeyed-rows-token-0123456789', request, sleep: async () => {} }), ...extra });
      await sdk.initWorkspace();
      return sdk;
    };
    const deps = { sdk: await make({ solutionUniqueName: solution.uniqueName }), provision: await make({}) };
    const said = [];
    const write = process.stderr.write;
    process.stderr.write = (text) => { said.push(String(text)); return true; };
    try { return { result: await provisionEntities(input, { apply: true, sampleData: true }, deps), sent, said }; } catch (thrown) { return { thrown, sent, said }; } finally { process.stderr.write = write; }
  };
  const first = await run();
  assert.equal(first.result && first.result.ok, true, String(first.thrown));
  assert.deepEqual([first.result.records.contoso_log.length, first.said], [2, [added('contoso_log', 2)]]);
  const cut = await run((req) => (decodeURIComponent(req.url).includes('$count=true') ? { statusCode: 400, headers: {}, body: '{"error":{"code":"0x80040203","message":"no"}}' } : null));
  assert.deepEqual([cut.thrown && cut.thrown.code, inserts(cut.sent)], ['SAMPLE_DATA_STATE_UNREAD', []]);
  const second = await run();
  assert.equal(second.result && second.result.ok, true, String(second.thrown));
  assert.deepEqual([second.result.records, second.said, inserts(second.sent)], [{}, [left('contoso_log', 2, '2 rows')], []]);
});