'use strict'; // @test area=build layer=entry kind=behaviour
// Sample rows with no key a later build could find them by (engine/features/tables/unkeyed-sample-rows.js). They are added only where no
// row can be there to match: a table the run made, or one that one read answers is empty. A table that has rows is left as it is with a
// warning, and the rest of the run goes on as a healthy run. A table that cannot be read stops the run before it adds a row, and rows to add
// that bind to a parent row that is left out stop it before it writes anything. A build that adds no sample data, or whose rows all have a key, asks nothing.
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
const ADVICE = 'Give every row a unique contoso_name, or declare a single-column alternate key on a text column and give every row a unique value in it. Sample rows that are already in the table are not found by it: remove those first, or they can be added a second time.';
// Said where rows are in the table, or may be: what adds nothing first, and a key only after they are removed.
const REMOVE = 'irst remove the rows of contoso_log, if nobody needs them, with an account that reads every row (while they are there, they can be added a second time); then give every row a unique contoso_name';
const ALL_THERE = 'If all of them are there, nothing has to be done. If some are missing, a later build does not add them either. To have all of them there, and found by later builds: ';
const THERE = `${ALL_THERE}f${REMOVE}, or declare a single-column alternate key on a text column and give every row a unique value in it.`;
const EMPTY_FIRST = 'Run it without --sample-data to leave the tables as they are. To have all of them added, contoso_log has to be empty first: remove the rows of contoso_log, if nobody needs them, with an account that reads every row, and run the same command again. A row of any other table that refers to a removed one loses that link, which no build sets again, or keeps it from being removed.';
const added = (name, rows) => `WARNING: the ${rows} sample row(s) for ${name} have no key, so a later build cannot match them. ${ADVICE}\n`;
// The tables to empty, in order: first those whose rows refer to this one's.
const emptying = (words, tables) => words.replace('the rows of contoso_log', `the rows of ${tables.join(', then of ')}`);
const left = (name, rows, held, tables = [name]) => `WARNING: the ${rows} sample row(s) for ${name} were left out: the table already has ${held}. This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. ${emptying(THERE, tables)}\n`;

// One environment over a run of builds: what each printed, and what it sent. `intercept(req)` may answer a request instead of the environment.
function environment(options = {}) {
  const org = createLifecycleOrg();
  let sent = [];
  let intercept = () => null;
  const request = async (req) => {
    const u = new URL(req.url);
    sent.push(`${req.method} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`);
    return intercept(req) || org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('unkeyed-rows-'), options);
  const build = async (s, options = {}, answer = () => null) => {
    sent = [];
    intercept = answer;
    const lines = [];
    const out = await withStderrLines(lines, () => harness.build(s, { verify: false, sleep: async () => {}, ...options })).catch((thrown) => ({ thrown }));
    return { ...out, sent, said: lines.filter((l) => l.startsWith('WARNING: the ')), writes: sent.filter((l) => !l.startsWith('GET ')) };
  };
  return { org, build, rows: (set) => org.find(set, () => true) };
}
const inserts = (sent) => sent.filter((l) => l.includes('CreateMultiple'));
const looks = (sent) => sent.filter((l) => l.includes('$count=true') || /\$select=LogicalName,EntitySetName,PrimaryIdAttribute(?:,MetadataId,TableType,Privileges)?$/.test(l));
// Right before the rows, the same read asks for what the rows' own ids are made of and the account's Read privilege too (sample-rows-once.test.js).
const LOOK_AT = (name) => `GET /EntityDefinitions(LogicalName='${name}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,MetadataId,TableType,Privileges`;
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
  assert.ok(second.log.some((l) => l.includes('2 record(s) -> contoso_log (left out: the table already has 2 rows, and this build cannot tell whether these rows are there)')), second.log.join('\n'));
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
  assert.deepEqual([inserts(again.sent), again.said], [[], [left('contoso_log', 2, '2 rows', ['contoso_entry', 'contoso_log']), there('contoso_entry', 2, 'contoso_name')]]);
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
  // The parents as an earlier version left them: with ids the service made, which say nothing of the spec.
  for (const set of ['contoso_entry', 'contoso_log']) for (const row of env.rows(`${set}s`)) await send(env, 'DELETE', `${set}s(${row[`${set}id`]})`);
  for (const row of NO_KEY) await send(env, 'POST', 'contoso_logs', row);
  for (const { $parent: _parent, ...row } of BOUND) await send(env, 'POST', 'contoso_entrys', row);
  const grown = await env.build(child([...BOUND, { contoso_name: 'E3', ...ofLog('first') }]));
  assert.deepEqual([grown.thrown && grown.thrown.code, grown.writes], ['SAMPLE_DATA_PARENT_NOT_ADDED', []], JSON.stringify(grown.result));
  assert.equal(grown.thrown.message, 'sample rows of contoso_entry have to be added, and they bind to sample rows of contoso_log that are not added: contoso_log already has 2 rows and its sample rows have no key, '
    + `so nothing says which row is the parent. Nothing was written. ${emptying(EMPTY_FIRST, ['contoso_entry', 'contoso_log'])}`);
  // Both tables without a key, and both with rows: neither is added, so no row needs its parent.
  const twoKeyless = await env.build(child([{ contoso_note: 'e', ...ofLog('first') }]));
  assert.equal(twoKeyless.result && twoKeyless.result.ok, true, JSON.stringify(twoKeyless.thrown || twoKeyless.result).slice(0, 800));
  assert.deepEqual([inserts(twoKeyless.sent), twoKeyless.said], [[], [left('contoso_log', 2, '2 rows', ['contoso_entry', 'contoso_log']), left('contoso_entry', 1, '2 rows')]]);
});

test('a row added to the spec later, below rows without a key that a build of it added, is added to the row it names', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(child(BOUND));
  const before = env.rows('contoso_entrys').map((row) => JSON.stringify(row));
  const grown = await env.build(child([...BOUND, { contoso_name: 'E3', ...ofLog('second') }]));
  assert.equal(grown.result && grown.result.ok, true, JSON.stringify(grown.thrown || grown.result).slice(0, 800));
  const added = env.rows('contoso_entrys').filter((row) => !before.includes(JSON.stringify(row)));
  assert.deepEqual([env.rows('contoso_logs').length, inserts(grown.sent).length, added.map((row) => [row.contoso_name, env.rows('contoso_logs').find((log) => log.contoso_logid === row._contoso_logid1_value).contoso_note])], [2, 1, [['E3', 'second']]]);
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
const unseen = (name, rows) => `WARNING: the ${rows} sample row(s) for ${name} were left out: the table may already have rows (this account is not allowed to read it, HTTP 403). This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. This account may not read every row of ${name}: look in the table with one that may. ${THERE}\n`;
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

// ---- Names that repeat beside a key on a column the spec does not declare --------------------------------------------------------------
// An existing table whose key's column the spec leaves out: the build reads that column's type, once, and a text one is the rows' key.
const typeRead = (sent) => sent.filter((l) => l.includes('/Attributes?$select=LogicalName,AttributeType'));
const TYPE_OF = "GET /EntityDefinitions(LogicalName='contoso_log')/Attributes?$select=LogicalName,AttributeType&$filter=LogicalName eq 'contoso_code'";
const SAME_NAMES = [{ contoso_name: 'Same', contoso_code: 'c1' }, { contoso_name: 'Same', contoso_code: 'c2' }];
const ofCode = (code) => ({ $parent: { entity: 'contoso_log', match: { contoso_code: code } } });
// The log table with a contoso_code column of `type` and a key on it: `declared` says whether the spec declares the column.
const coded = (type, declared, sampleData) => {
  const s = spec(sampleData);
  if (!sampleData) delete s.sampleData;
  const [log] = s.entities;
  if (declared) log.columns.push({ schemaName: 'contoso_code', displayName: 'Code', ...type });
  else log.existing = true;
  log.alternateKeys = [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }];
  return s;
};
const TEXT_CODE = { type: 'Text', maxLength: 20 };
const DECLARE = "Declare contoso_code among contoso_log's columns, with its type: a text column's key finds the rows. Or give every row a unique contoso_name. Sample rows that are already in the table are not found by it: remove those first, or they can be added a second time.";
const DECLARE_THERE = `${ALL_THERE}declare contoso_code among contoso_log's columns, with its type: a text column's key finds the rows. Or f${REMOVE}.`;
const succeeded = (r) => assert.equal(r.result && r.result.ok, true, JSON.stringify(r.thrown || r.result).slice(0, 800));

test('rows whose names repeat are found by their key on an undeclared text column: one read of its type, added once, and what binds to them finds them', { timeout: 240000 }, async () => {
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true)));
  const rows = { contoso_log: SAME_NAMES, contoso_entry: [{ contoso_name: 'E1', ...ofCode('c2') }] };
  const first = await env.build(coded(TEXT_CODE, false, rows));
  succeeded(first);
  assert.deepEqual([typeRead(first.sent), looks(first.sent), first.said, inserts(first.sent).length], [[TYPE_OF], [], [], 2]);
  assert.ok(first.sent.some((l) => l.startsWith('GET /contoso_logs?') && l.includes("contoso_code eq 'c1' or contoso_code eq 'c2'")), 'the rows are looked up by the key');
  // A later build finds both, adds the row that is new, and binds a new child row to a row that is there.
  const grown = { contoso_log: [...SAME_NAMES, { contoso_name: 'Same', contoso_code: 'c3' }], contoso_entry: [...rows.contoso_entry, { contoso_name: 'E2', ...ofCode('c1') }] };
  const second = await env.build(coded(TEXT_CODE, false, grown));
  succeeded(second);
  assert.deepEqual([typeRead(second.sent), second.said], [[TYPE_OF], []]);
  assert.deepEqual(env.rows('contoso_logs').map((r) => r.contoso_code).sort(), ['c1', 'c2', 'c3']);
  assert.equal(env.rows('contoso_entrys').length, 2);
});

test('rows whose names repeat and whose key is a whole number go only to an empty table, and the warning says why the key does not find them', { timeout: 240000 }, async () => {
  const numbered = { contoso_log: SAME_NAMES.map((r, i) => ({ ...r, contoso_code: i + 1 })) };
  const generic = ADVICE;
  for (const declared of [false, true]) {
    const env = environment();
    succeeded(await env.build(coded({ type: 'Integer' }, true)));
    const read = declared ? '' : 'contoso_code tells the rows apart, but it is not a text column (Integer), so no row can be found by it. ';
    const why = `${read}${generic}`;
    const first = await env.build(coded({ type: 'Integer' }, declared, numbered));
    succeeded(first);
    assert.deepEqual([typeRead(first.sent), inserts(first.sent).length, first.said], [declared ? [] : [TYPE_OF], 1, [`WARNING: the 2 sample row(s) for contoso_log have no key, so a later build cannot match them. ${why}\n`]]);
    const second = await env.build(coded({ type: 'Integer' }, declared, numbered));
    succeeded(second);
    assert.deepEqual([inserts(second.sent), env.rows('contoso_logs').length, second.said],
      [[], 2, [`WARNING: the 2 sample row(s) for contoso_log were left out: the table already has 2 rows. This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. ${read ? THERE.replace(': first', `: ${read}First`) : THERE}\n`]]);
  }
});

test('rows with no name are found by their key on an undeclared text column, with the same one read; a whole-number key does not find them', { timeout: 240000 }, async () => {
  const nameless = (...codes) => ({ contoso_log: codes.map((contoso_code) => ({ contoso_code })) });
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true)));
  const first = await env.build(coded(TEXT_CODE, false, nameless('c1', 'c2')));
  succeeded(first);
  assert.deepEqual([typeRead(first.sent), looks(first.sent), first.said, inserts(first.sent).length], [[TYPE_OF], [], [], 1]);
  const same = await env.build(coded(TEXT_CODE, false, nameless('c1', 'c2')));
  succeeded(same);
  assert.deepEqual([typeRead(same.sent), same.said, inserts(same.sent)], [[TYPE_OF], [], []]);
  // A row that is new is added to the table that has rows, which a build without the key leaves as it is.
  succeeded(await env.build(coded(TEXT_CODE, false, nameless('c1', 'c2', 'c3'))));
  assert.deepEqual(env.rows('contoso_logs').map((r) => r.contoso_code).sort(), ['c1', 'c2', 'c3']);

  const other = environment();
  succeeded(await other.build(coded({ type: 'Integer' }, true)));
  const why = `contoso_code tells the rows apart, but it is not a text column (Integer), so no row can be found by it. ${ADVICE}`;
  const added1 = await other.build(coded({ type: 'Integer' }, false, nameless(1, 2)));
  succeeded(added1);
  assert.deepEqual([typeRead(added1.sent), added1.said], [[TYPE_OF], [`WARNING: the 2 sample row(s) for contoso_log have no key, so a later build cannot match them. ${why}\n`]]);
  const again = await other.build(coded({ type: 'Integer' }, false, nameless(1, 2)));
  succeeded(again);
  assert.deepEqual([inserts(again.sent), other.rows('contoso_logs').length], [[], 2]);
});

test('names that mix numbers and text are written as text, found by it on the next build, and warned about', { timeout: 240000 }, async () => {
  const env = environment();
  const s = spec({ contoso_log: [{ contoso_name: 'A' }, { contoso_name: 7 }] });
  const first = await env.build(s);
  succeeded(first);
  assert.deepEqual([env.rows('contoso_logs').map((r) => r.contoso_name), first.said, first.result.warnings.length], [['A', '7'], [], 1]);
  assert.match(first.result.warnings[0], /contoso_name value 7 is a number, but row 0 gives a string/);
  const second = await env.build(s);
  succeeded(second);
  assert.deepEqual([inserts(second.sent), env.rows('contoso_logs').length], [[], 2]);
  // The same in a key on an undeclared column, once its type is read as text.
  const other = environment();
  succeeded(await other.build(coded(TEXT_CODE, true)));
  const mixed = coded(TEXT_CODE, false, { contoso_log: [SAME_NAMES[0], { ...SAME_NAMES[1], contoso_code: 5 }] });
  for (const adds of [1, 0]) {
    const r = await other.build(mixed);
    succeeded(r);
    assert.deepEqual([inserts(r.sent).length, r.said, other.rows('contoso_logs').map((row) => row.contoso_code)], [adds, [], ['c1', '5']]);
  }
});

test('a type that cannot be read leaves the rows without a key, and the warning names the column to declare', { timeout: 240000 }, async () => {
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true, { contoso_log: SAME_NAMES })));
  const body = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  for (const [what, answer] of [['refused', { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"no"}}' }], ['no such column', body({ value: [] })], ['no list', body({})], ['no type', body({ value: [{ LogicalName: 'contoso_code' }] })]]) {
    const r = await env.build(coded(TEXT_CODE, false, { contoso_log: SAME_NAMES }), {}, (req) => (decodeURIComponent(req.url).includes('LogicalName,AttributeType&') ? answer : null));
    succeeded(r);
    assert.deepEqual([typeRead(r.sent), inserts(r.sent), r.said],
      [[TYPE_OF], [], [`WARNING: the 2 sample row(s) for contoso_log were left out: the table already has 2 rows. This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. ${DECLARE_THERE}\n`]], what);
  }
});

// ---- Names that differ beside such a key --------------------------------------------------------------------------------------------------
// The key found the rows in 2.30.0. By their names alone a rebuild would take one row for another once a maker has renamed one.
const ORIGINAL = [{ contoso_name: 'Original', contoso_code: 'c1' }];
const send = (env, method, at, body) => env.org.request({ method, url: `${env.org.origin}/api/data/v9.2/${at}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// The log table with `row` in it, since renamed, and another row that has the name now.
const renamed = async (type, codes) => {
  const env = environment();
  succeeded(await env.build(coded(type, true)));
  assert.equal((await send(env, 'POST', 'contoso_logs', { contoso_name: 'Renamed', contoso_code: codes[0] })).statusCode, 204);
  assert.equal((await send(env, 'POST', 'contoso_logs', { contoso_name: 'Original', contoso_code: codes[1] })).statusCode, 204);
  return env;
};
const parentCode = (env) => {
  const [entry] = env.rows('contoso_entrys');
  const id = Object.entries(entry).find(([k]) => /contoso_logid1/i.test(k))[1];
  return env.rows('contoso_logs').find((r) => String(id).includes(r.contoso_logid)).contoso_code;
};

test('a row a maker renamed is still found by its key on an undeclared text column, and a child row binds to it, not to the row that has its old name', { timeout: 240000 }, async () => {
  const env = await renamed(TEXT_CODE, ['c1', 'c2']);
  const r = await env.build(coded(TEXT_CODE, false, { contoso_log: ORIGINAL, contoso_entry: [{ contoso_name: 'E1', ...ofCode('c1') }] }));
  succeeded(r);
  assert.deepEqual([typeRead(r.sent), looks(r.sent), r.said, env.rows('contoso_logs').length, parentCode(env)], [[TYPE_OF], [], [], 2, 'c1']);
  // A key on a column of another type finds nothing, as ever, so the name does: the read says so.
  const whole = await renamed({ type: 'Integer' }, [1, 2]);
  const n = await whole.build(coded({ type: 'Integer' }, false, { contoso_log: [{ contoso_name: 'Original', contoso_code: 1 }], contoso_entry: [{ contoso_name: 'E1', ...ofCode(1) }] }));
  succeeded(n);
  assert.deepEqual([typeRead(n.sent), n.said, parentCode(whole)], [[TYPE_OF], [], 2]);
});

test('of two keys every row fills, the first one declared finds the rows, as in 2.30.0: an undeclared text column ahead of a declared one, and not after it', { timeout: 240000 }, async () => {
  const REF = { schemaName: 'contoso_refkey', displayName: 'Ref', columns: ['contoso_ref'] };
  const column = { schemaName: 'contoso_ref', displayName: 'Ref', type: 'Text', maxLength: 20 };
  const two = (first, declared, sampleData) => {
    const s = coded(TEXT_CODE, declared, sampleData);
    s.entities[0].columns.push(column);
    s.entities[0].alternateKeys = first ? [...s.entities[0].alternateKeys, REF] : [REF, ...s.entities[0].alternateKeys];
    return s;
  };
  for (const [first, by, reads] of [[true, 'contoso_code', [TYPE_OF]], [false, 'contoso_ref', []]]) {
    const env = environment();
    succeeded(await env.build(two(first, true)));
    const r = await env.build(two(first, false, { contoso_log: [{ ...ORIGINAL[0], contoso_ref: 'r1' }] }));
    succeeded(r);
    assert.deepEqual([typeRead(r.sent), r.sent.filter((l) => l.startsWith('GET /contoso_logs?')).map((l) => (/(contoso_\w+) eq/.exec(l) || [])[1])], [reads, [by]]);
  }
});

test('an answer that does not say the type whole stops rows that would be found by their names, before any write', { timeout: 240000 }, async () => {
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true)));
  const body = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const row = { LogicalName: 'contoso_code', AttributeType: 'String' };
  const NOT_ONE = 'the answer does not say one type for each column';
  for (const [what, answer, why] of [
    ['a refusal', { statusCode: 400, headers: {}, body: '{"error":{"code":"0x80040203","message":"no"}}' }, null],
    ['another page', body({ value: [row], '@odata.nextLink': `${ENV}/next` }), 'the answer was only part of the list'],
    ['more rows said', body({ value: [row], '@Microsoft.Dynamics.CRM.morerecords': true }), 'the answer was only part of the list'],
    ['no list', body({}), 'the answer was not a list of its columns'],
    ['the column twice', body({ value: [row, { ...row, AttributeType: 'Integer' }] }), NOT_ONE],
    ['another column', body({ value: [row, { LogicalName: 'contoso_note', AttributeType: 'String' }] }), NOT_ONE],
    ['no type', body({ value: [{ LogicalName: 'contoso_code' }] }), NOT_ONE],
  ]) {
    const r = await env.build(coded(TEXT_CODE, false, { contoso_log: ORIGINAL }), {}, (req) => (decodeURIComponent(req.url).includes('LogicalName,AttributeType&') ? answer : null));
    assert.deepEqual([r.thrown && r.thrown.code, r.writes], ['SAMPLE_DATA_STATE_UNREAD', []], `${what}: ${JSON.stringify(r.result)}`);
    assert.match(r.thrown.message, /^could not read whether contoso_code of contoso_log is a text column \(.+\)\. .* found by their contoso_name instead, a row that was renamed could be taken for another one\. Nothing was written\. .*declare contoso_code among/, what);
    if (why) assert.ok(r.thrown.message.includes(`(${why})`), `${what}: ${r.thrown.message}`);
  }
  // A column the table does not have is no text key: the names find the rows, as they did.
  const none = await env.build(coded(TEXT_CODE, false, { contoso_log: ORIGINAL }), {}, (req) => (decodeURIComponent(req.url).includes('LogicalName,AttributeType&') ? body({ value: [] }) : null));
  succeeded(none);
});

// The page flow's entry over the same environment: what it answered or threw, and what it sent.
const provisioned = async (env, s, answer = () => null) => {
  const { solution, entities, relationships, sampleData } = s;
  const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
  const sent = [];
  const request = async (req) => { const u = new URL(req.url); sent.push(`${req.method} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`); return answer(req) || env.org.request(req); };
  const make = async (extra) => {
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('undeclared-keys-provision-')), instanceUrl: env.org.origin,
      httpClient: createAzHttpClient(env.org.origin, { getToken: () => 'undeclared-keys-token-0123456789', request, sleep: async () => {} }), ...extra });
    await sdk.initWorkspace();
    return sdk;
  };
  const deps = { sdk: await make({ solutionUniqueName: solution.uniqueName }), provision: await make({}) };
  const did = () => ({ sent, writes: sent.filter((l) => !l.startsWith('GET ')) });
  try { return { result: await provisionEntities({ solution, entities, relationships, sampleData }, { apply: true, sampleData: true }, deps), ...did() }; } catch (thrown) { return { thrown, ...did() }; }
};
const okBuild = (r) => Boolean(r.result && r.result.ok);
const ENTRIES = [['the build', (env, s, answer) => env.build(s, {}, answer)], ['provision-entities', provisioned]];
// The log table with two keys on columns the spec leaves out: contoso_code, then contoso_ref.
const twoKeys = (declared, sampleData) => {
  const s = coded(TEXT_CODE, declared, sampleData);
  if (declared) s.entities[0].columns.push({ schemaName: 'contoso_ref', displayName: 'Ref', type: 'Text', maxLength: 20 });
  s.entities[0].alternateKeys.push({ schemaName: 'contoso_refkey', displayName: 'Ref', columns: ['contoso_ref'] });
  return s;
};
const isTypeRead = (req) => decodeURIComponent(req.url).includes('LogicalName,AttributeType&');

test('a type answer that is a part, or a 404 for a table that is there, is no answer: no child row binds to the wrong parent, through either entry', { timeout: 240000 }, async () => {
  const rows = { contoso_log: [{ ...ORIGINAL[0], contoso_ref: 'r2' }], contoso_entry: [{ contoso_name: 'E1', ...ofCode('c1') }] };
  const part = { statusCode: 206, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [{ LogicalName: 'contoso_ref', AttributeType: 'String' }] }) };
  const missing = { statusCode: 404, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80060888","message":"not found"}}' };
  for (const [entry, run] of ENTRIES) {
    for (const [what, answer] of [['HTTP 206', part], ['HTTP 404', missing]]) {
      const env = environment();
      succeeded(await env.build(twoKeys(true)));
      // The renamed row holds the first key; another row has its old name, and the second key.
      for (const row of [{ contoso_name: 'Renamed', contoso_code: 'c1', contoso_ref: 'r1' }, { contoso_name: 'Original', contoso_code: 'c2', contoso_ref: 'r2' }]) assert.equal((await send(env, 'POST', 'contoso_logs', row)).statusCode, 204);
      const r = await run(env, twoKeys(false, rows), (req) => (isTypeRead(req) ? answer : null));
      assert.deepEqual([r.thrown && r.thrown.code, r.writes, env.rows('contoso_entrys')], ['SAMPLE_DATA_STATE_UNREAD', [], []], `${entry}, ${what}: ${JSON.stringify(r.result)}`);
      assert.ok(r.thrown.message.includes(`(${what})`), r.thrown.message);
    }
  }
});

test('a 404 is "no such table" only before the first write, and when the table\'s own read says so too', async () => {
  const s = coded(TEXT_CODE, false, { contoso_log: ORIGINAL });
  const asked = async (stage, table) => {
    const get = async (url) => (url.includes('/Attributes?') ? { status: 404, body: {} } : table);
    try { return (await decideUnkeyedSampleRows({ spec: s, provision: { dataverse: { get } }, ...(stage ? { stage } : {}) })).keyTypes; } catch (e) { return e.code; }
  };
  const gone = { status: 404, body: {} };
  const there = { status: 200, body: { LogicalName: 'contoso_log', EntitySetName: 'contoso_logs', PrimaryIdAttribute: 'contoso_logid' } };
  assert.deepEqual([await asked('run', gone), await asked('run', there), await asked('run', { status: 503, body: {} }), await asked(null, gone)],
    [undefined, 'SAMPLE_DATA_STATE_UNREAD', 'SAMPLE_DATA_STATE_UNREAD', 'SAMPLE_DATA_STATE_UNREAD']);
});

test('every key column the read shows to be text is sent as text, and the first one still finds the rows, through either entry', { timeout: 240000 }, async () => {
  for (const [entry, run] of ENTRIES) {
    const env = environment();
    succeeded(await env.build(twoKeys(true)));
    const s = twoKeys(false, { contoso_log: [{ contoso_name: 'A', contoso_code: 'c1', contoso_ref: true }, { contoso_name: 'B', contoso_code: 'c2', contoso_ref: 5 }] });
    for (const adds of [1, 0]) {
      const r = await run(env, s);
      assert.ok(okBuild(r), `${entry}: ${String(r.thrown || JSON.stringify(r.result)).slice(0, 500)}`);
      assert.deepEqual([inserts(r.sent).length, env.rows('contoso_logs').map((row) => row.contoso_ref)], [adds, ['true', '5']], entry);
      assert.deepEqual(r.sent.filter((l) => l.startsWith('GET /contoso_logs?')).map((l) => (/(contoso_\w+) eq/.exec(l) || [])[1]), ['contoso_code'], `${entry}: found by the first key`);
    }
    // And compared as text: 5 and '5' are one value of that key, which Dataverse would refuse with the first rows written.
    const pair = await run(env, twoKeys(false, { contoso_log: [{ contoso_name: 'C', contoso_code: 'c3', contoso_ref: 5 }, { contoso_name: 'D', contoso_code: 'c4', contoso_ref: '5' }] }));
    assert.deepEqual([pair.thrown && pair.thrown.code, pair.writes], ['SAMPLE_DATA_KEY_REPEATED', []], entry);
  }
});

test('a value of white space alone is a value like another: rows and their children are found by it, in a key and in the name, through either entry', { timeout: 240000 }, async () => {
  const first = { contoso_name: 'First', contoso_code: '  ' };
  const second = { contoso_name: 'Second', contoso_code: 'c2' };
  const byName = (declared, sampleData) => { const s = spec(sampleData); if (!sampleData) delete s.sampleData; if (!declared) s.entities[0].existing = true; return s; };
  const forms = [
    ['a key on an undeclared column', (declared, data) => coded(TEXT_CODE, declared, data), [first, second], { contoso_code: '  ' }, 'contoso_code'],
    ['a key on a declared column', (declared, data) => coded(TEXT_CODE, true, data), [first, second], { contoso_code: '  ' }, 'contoso_code'],
    ['the name', byName, [{ contoso_name: '  ', contoso_note: 'First' }, { contoso_name: 'c2', contoso_note: 'Second' }], { contoso_name: '  ' }, 'contoso_name'],
  ];
  for (const [entry, run] of ENTRIES) {
    for (const [form, make, parents, match, column] of forms) {
      const env = environment();
      succeeded(await env.build(make(true)));
      const what = `${entry}, ${form}`;
      const rows = { contoso_log: parents, contoso_entry: [{ contoso_name: 'E1', $parent: { entity: 'contoso_log', match } }] };
      for (const adds of [2, 0]) {
        const r = await run(env, make(false, rows));
        assert.ok(okBuild(r), `${what}: ${String(r.thrown || JSON.stringify(r.result)).slice(0, 500)}`);
        assert.deepEqual([inserts(r.sent).length, r.said || []], [adds, []], what);
        assert.ok(r.sent.some((l) => l.startsWith('GET /contoso_logs?') && l.includes(`${column} eq '  ' or ${column} eq 'c2'`)), what);
        assert.deepEqual([env.rows('contoso_logs').map((row) => row[column]), env.rows('contoso_entrys').length], [['  ', 'c2'], 1], what);
        const [entryRow] = env.rows('contoso_entrys');
        const bound = Object.entries(entryRow).find(([k]) => /contoso_logid1/i.test(k))[1];
        assert.equal(env.rows('contoso_logs').find((row) => String(bound).includes(row.contoso_logid))[column], '  ', what);
      }
    }
  }
});

test('a table read that fails after a 404 of the type read is the failure: its status is said, and the build runs again', { timeout: 240000 }, async () => {
  const attempts = [];
  const env = environment({ observer: { attempt: (ms) => attempts.push(ms) } });
  succeeded(await env.build(coded(TEXT_CODE, true)));
  const failing = (until) => (req) => {
    const url = decodeURIComponent(req.url);
    if (until()) return null;
    if (isTypeRead(req)) return { statusCode: 404, headers: {}, body: '{}' };
    return /\$select=LogicalName,EntitySetName,PrimaryIdAttribute(?:,MetadataId,TableType,Privileges)?$/.test(url) ? { statusCode: 503, headers: {}, body: '{"error":{"code":"0x80072321","message":"busy"}}' } : null;
  };
  const s = coded(TEXT_CODE, false, { contoso_log: ORIGINAL });
  const stopped = await env.build(s, {}, failing(() => false));
  assert.deepEqual([stopped.thrown && stopped.thrown.code, stopped.thrown && stopped.thrown.statusCode, stopped.writes], ['SAMPLE_DATA_STATE_UNREAD', 503, []]);
  assert.match(stopped.thrown.message, /is a text column \(HTTP 503\)/);
  attempts.length = 0;
  succeeded(await env.build(s, {}, failing(() => attempts.length > 0)));
  assert.ok(attempts.length >= 1, 'the build ran again once the service answered');
});

test('the line of the dry run reads the rows in place: it copies none', () => {
  const { sampleSteps } = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'sample-rows.js'));
  // Copying a row asks for its names (ownKeys); reading one of its values does not.
  let copies = 0;
  const watched = (row) => new Proxy(row, { ownKeys: (target) => { copies += 1; return Reflect.ownKeys(target); } });
  const label = (rows) => sampleSteps(coded(TEXT_CODE, false, { contoso_log: rows.map(watched) }), true)[0].label;
  assert.match(label([ORIGINAL[0], { contoso_name: 'Other', contoso_code: 'c2' }]), /else by contoso_name;/);
  assert.match(label(SAME_NAMES), /else added only while the table is empty\)$/);
  assert.match(label([{ contoso_code: 'c1' }]), /else added only while the table is empty\)$/);
  assert.equal(copies, 0);
});

test('the dry run of both entries says what the type of an undeclared key column decides, and says nothing where no such key is filled', async () => {
  const env = environment();
  const lineOf = async (s) => {
    const { solution, entities, relationships, sampleData } = s;
    const page = await provisionEntities({ solution, entities, relationships, sampleData }, { sampleData: true }, {});
    const app = await env.build(s, { apply: false });
    const items = (app.result && app.result.planItems) || [];
    return [page.plan.find((l) => l.includes(' record(s) -> contoso_log')), (items.find((i) => i.phase === 'sample-data') || {}).label];
  };
  const BY_NAME = ' (found by contoso_code if it is a text column, else by contoso_name; the run reads its type first, and stops if it cannot)';
  const TO_EMPTY = ' (found by contoso_code if it is a text column, else added only while the table is empty)';
  for (const [rows, note] of [[ORIGINAL, BY_NAME], [[SAME_NAMES[0]], BY_NAME], [[{ contoso_code: 'c1' }], TO_EMPTY], [[{ contoso_name: 'A' }], '']]) {
    assert.deepEqual(await lineOf(coded(TEXT_CODE, false, { contoso_log: rows })), [`1 record(s) -> contoso_log${note}`, `1 sample record(s) -> contoso_log${note}`]);
  }
  assert.deepEqual(await lineOf(coded(TEXT_CODE, true, { contoso_log: ORIGINAL })), ['1 record(s) -> contoso_log', '1 sample record(s) -> contoso_log']);
});

test('two values of the key that are one in a text column stop the build once the type is read, before any write', { timeout: 240000 }, async () => {
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true)));
  const r = await env.build(coded(TEXT_CODE, false, { contoso_log: [{ contoso_name: 'A', contoso_code: 'x' }, { contoso_name: 'B', contoso_code: 'X' }] }));
  assert.equal(r.thrown && r.thrown.code, 'SAMPLE_DATA_KEY_REPEATED');
  assert.deepEqual([r.thrown && /contoso_code value 'X' and row 0's 'x' are one value to Dataverse .* Nothing was written\.$/.test(r.thrown.message), r.writes], [true, []], String(r.thrown || JSON.stringify(r.result)));
});

test('a cancelled type read ends the run with the cancellation itself; another failure is an answer that could not be read', async () => {
  const s = coded(TEXT_CODE, false, { contoso_log: ORIGINAL });
  const thrownBy = async (thrown) => {
    try { await decideUnkeyedSampleRows({ spec: s, provision: { dataverse: { get: async () => { throw thrown; } } }, stage: 'run' }); return null; } catch (e) { return e; }
  };
  for (const thrown of [Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' }), Object.assign(new Error('the build was cancelled'), { code: 'CANCELLED' }), Object.assign(new Error('x'), { code: 'lease-cancelled' }),
    new Error('sample', { cause: new Error('Transport failure reaching /x: Request failed: The request was cancelled') })]) assert.equal(await thrownBy(thrown), thrown, thrown.message);
  const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const stopped = await thrownBy(reset);
  assert.deepEqual([stopped.code, stopped.cause], ['SAMPLE_DATA_STATE_UNREAD', reset]);
});

test('the type is read once in a run, also when the build runs every phase again', { timeout: 240000 }, async () => {
  const attempts = [];
  const env = environment({ observer: { attempt: (ms) => attempts.push(ms) } });
  succeeded(await env.build(coded(TEXT_CODE, true)));
  // The views phase's first read times out until the build's own loop runs the whole build again.
  let inserted = false;
  const r = await env.build(coded(TEXT_CODE, false, { contoso_log: ORIGINAL }), {}, (req) => {
    inserted = inserted || req.url.includes('CreateMultiple');
    return inserted && !attempts.length && req.method === 'GET' && /\/savedqueries$/.test(new URL(req.url).pathname) ? { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044151', message: 'SQL timeout expired.' } }) } : null;
  });
  succeeded(r);
  assert.ok(attempts.length >= 1, 'the build ran its phases again');
  assert.deepEqual([typeRead(r.sent), inserts(r.sent).length], [[TYPE_OF], 1]);
});

test('no type is read for rows a declared key finds first, or with no key on an undeclared column every row fills, nor without sample data', { timeout: 240000 }, async () => {
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true)));
  for (const [what, s, options] of [
    ['names that differ, the key missing in a row', coded(TEXT_CODE, false, { contoso_log: [{ contoso_name: 'N0', contoso_code: 'c1' }, { contoso_name: 'N1' }] }), {}],
    ['names that differ, no such key', spec({ contoso_log: [{ contoso_name: 'N3' }] }), {}],
    ['the column declared', coded(TEXT_CODE, true, { contoso_log: SAME_NAMES }), {}],
    ['no sample data', coded(TEXT_CODE, false, { contoso_log: SAME_NAMES }), { sampleData: false }],
  ]) {
    const r = await env.build(s, options);
    succeeded(r);
    assert.deepEqual([typeRead(r.sent), looks(r.sent), r.said], [[], [], []], what);
  }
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
  assert.deepEqual([inserts(r.sent), r.said], [[], [`WARNING: the 2 sample row(s) for contoso_log were left out: the table may already have rows (its answer does not show that it is empty). This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. ${THERE}\n`]]);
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
test('provision-entities lists and finds rows whose names repeat by their key on an undeclared text column', { timeout: 240000 }, async () => {
  const env = environment();
  succeeded(await env.build(coded(TEXT_CODE, true, { contoso_log: SAME_NAMES })));
  const { solution, entities, relationships, sampleData } = coded(TEXT_CODE, false, { contoso_log: [...SAME_NAMES, { contoso_name: 'Same', contoso_code: 'c3' }] });
  const input = { solution, entities, relationships, sampleData };
  const plan = await provisionEntities(input, { sampleData: true }, {});
  assert.ok(plan.ok && plan.plan.includes('3 record(s) -> contoso_log (found by contoso_code if it is a text column, else added only while the table is empty)'), JSON.stringify(plan));
  const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
  const sent = [];
  const request = async (req) => { const u = new URL(req.url); sent.push(`${req.method} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`); return env.org.request(req); };
  const make = async (extra) => {
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('undeclared-key-provision-')), instanceUrl: env.org.origin,
      httpClient: createAzHttpClient(env.org.origin, { getToken: () => 'undeclared-key-token-0123456789', request, sleep: async () => {} }), ...extra });
    await sdk.initWorkspace();
    return sdk;
  };
  const result = await provisionEntities(input, { apply: true, sampleData: true }, { sdk: await make({ solutionUniqueName: solution.uniqueName }), provision: await make({}) });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual([typeRead(sent), looks(sent), env.rows('contoso_logs').map((r) => r.contoso_code).sort()], [[TYPE_OF], [], ['c1', 'c2', 'c3']]);
});

test('provision-entities adds rows with no key to a table it makes, leaves them out on the next run, and adds none when it cannot tell', { timeout: 240000 }, async () => {
  const org = createLifecycleOrg();
  const { solution, entities, relationships, sampleData } = spec({ contoso_log: NO_KEY });
  const input = { solution, entities, relationships, sampleData };
  const plan = await provisionEntities(input, { sampleData: true }, {});
  assert.ok(plan.ok && plan.plan.includes('2 record(s) -> contoso_log (no key: added only while the table is empty)'), JSON.stringify(plan));
  const ownIds = { contoso_log: NO_KEY.map((row, i) => ({ ...row, contoso_logid: `0000000${i + 1}-0000-4000-8000-000000000001` })) };
  assert.ok((await provisionEntities({ ...input, sampleData: ownIds }, { sampleData: true }, {})).plan.includes('2 record(s) -> contoso_log (not found by the ids they state: added only while the table is empty)'));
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
    return withStderrLines(said, () => provisionEntities(input, { apply: true, sampleData: true }, deps)).then((result) => ({ result, sent, said }), (thrown) => ({ thrown, sent, said }));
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