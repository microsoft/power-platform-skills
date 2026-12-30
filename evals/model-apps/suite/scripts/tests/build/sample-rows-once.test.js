'use strict'; // @test area=build layer=entry kind=behaviour
// Sample rows with no key are added once although two inserts were sent: the first row of a table's first insert carries an id every run of any spec works out alike (the anchor,
// engine/features/tables/unkeyed-sample-rows.js), so the service refuses the second insert whole; the other rows' ids say of which spec the rows that are there are. Each case is a whole build over the REAL vendored SDK, the plugin's
// own HTTP client and the build's own loop, on the stateful fake Dataverse, which refuses a create under an id that is there with 412 0x80040237 and rolls the insert
// back. That the service does so for sample rows is its documented contract, not something this file can show.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { makeRunner, provisionSampleData } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'entity-provision.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const { createEngine } = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));
const { anchorIdOf, rowIdOf, sampleGroupDigests, identityReader, rowsThere, anchorRefusal, decideRefused, rowsToRemove } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'unkeyed-sample-rows.js'));

const LIMIT = { timeout: 240000 };
const NO_KEY = [{ contoso_note: 'first' }, { contoso_note: 'second' }];
const table = (name, label) => ({
  schemaName: name, displayName: label, pluralName: `${label}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }],
});
const lookup = (referenced, referencing, name) => ({ type: 'OneToMany', referenced, referencing, lookup: { schemaName: name, displayName: 'Parent' } });
const spec = (rows, { app = 'Logs', entries } = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: app },
  entities: [table('contoso_log', 'Log'), table('contoso_entry', 'Entry')],
  relationships: [lookup('contoso_log', 'contoso_log', 'contoso_above'), lookup('contoso_log', 'contoso_entry', 'contoso_logref')],
  ...(rows || entries ? { sampleData: { ...(rows ? { contoso_log: rows } : {}), ...(entries ? { contoso_entry: entries } : {}) } } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
});
const below = (note) => ({ $parent: { entity: 'contoso_log', match: { contoso_note: note } } });

const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const refusal = (statusCode, code) => json(statusCode, { error: { code, message: 'refused' } });
const RESET = { error: 'socket hang up', code: 'ECONNRESET' };
const pathOf = (req) => decodeURIComponent(req.url).replace(/^.*\/v9\.\d/, '');
const isInsert = (req) => req.method === 'POST' && pathOf(req) === '/contoso_logs/Microsoft.Dynamics.CRM.CreateMultiple';
const isCount = (req) => req.method === 'GET' && pathOf(req) === '/contoso_logs?$select=contoso_logid&$count=true';
const isAnchorRead = (req) => req.method === 'GET' && /^\/contoso_logs\([^)]+\)\?\$select=contoso_logid$/.test(pathOf(req));
// The one read of the table after the refusal: its ids and nothing else.
const isReread = (req) => req.method === 'GET' && pathOf(req) === '/contoso_logs?$select=contoso_logid';
const targets = (req) => JSON.parse(req.body).Targets;

// One maker: a workspace of their own over `org`. `on(req)` may answer a request, or a promise of one, in the environment's place.
function maker(org, observer) {
  let on = () => null;
  const sent = [];
  const request = async (req) => {
    sent.push(req);
    return (await on(req)) || org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('rows-once-'), observer ? { observer } : {});
  return async (s, answer = () => null) => {
    on = answer;
    sent.length = 0;
    const lines = [];
    const write = process.stderr.write;
    process.stderr.write = (text) => { lines.push(String(text)); return true; };
    let out;
    try { out = await harness.build(s, { verify: false, sleep: async () => {} }); } catch (thrown) { out = { thrown }; } finally { process.stderr.write = write; }
    const stop = out.thrown || (out.result && (out.result.errors || [])[0]) || null;
    return {
      ok: Boolean(out.result && out.result.ok), code: (stop && (stop.code || (stop.cause && stop.cause.code))) || null, message: String((stop && stop.message) || ''), log: out.log || [],
      records: (out.result && out.result.created && out.result.created.records) || {},
      inserts: sent.filter(isInsert).map(targets), gets: sent.filter((r) => r.method === 'GET').map(pathOf),
      said: lines.filter((l) => l.startsWith('WARNING: ')).map((l) => l.split('. ')[0]), told: lines.filter((l) => l.startsWith('WARNING: ')).at(-1),
    };
  };
}
const OWN = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const rowsOf = (org) => org.find('contoso_logs', () => true);
const notes = (org) => rowsOf(org).map((row) => row.contoso_note).sort();
const ids = (org) => rowsOf(org).map((row) => row.contoso_logid).sort();
const NO_KEY_SAID = (n, name = 'contoso_log') => `WARNING: the ${n} sample row(s) for ${name} have no key, so a later build cannot match them`;
const UNSURE = 'may already have rows (Dataverse refused these as duplicates, and this account cannot read the table\'s rows to confirm it)';
const UNSURE_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log were not added: the table ${UNSURE}, and sample rows without a key cannot be matched to them`;
const LEFT_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log were not added: the table already has sample rows another build added, and sample rows without a key cannot be matched to them`;
const THERE_SAID = (n, name = 'contoso_log') => `WARNING: another build added the ${n} sample row(s) for ${name} just before this one`;
// A build that lost to another one with the same rows: healthy, told, and with the ids of the rows that are there, after the one insert the service refused.
function assertThere(r, org, n) {
  assert.equal(r.ok, true, `${r.code}: ${r.message}`);
  assert.deepEqual([r.inserts.length, r.said.filter((l) => l.includes(' for contoso_log ')), [...r.records.contoso_log].sort()], [1, [NO_KEY_SAID(n), THERE_SAID(n)], ids(org)]);
  assert.deepEqual(r.records.contoso_log, r.inserts[0].map((row) => row.contoso_logid), 'each row by the id it was to have');
  assert.ok(r.log.some((l) => l.includes(`${n} record(s) -> contoso_log (already there: another build added them)`)), r.log.join('\n'));
}
// One that lost to other rows, or to rows that are not all there, or could not be read again (`saw`: what it found): its rows are left out.
const TO_HAVE_ALL = 'To have all of them added, contoso_log has to be empty first: remove its rows, if nobody needs them, and run the same command again. A row of another table that refers to a removed one loses that link, or keeps it from being removed.';
const NOT_ALL_SAID = (n, saw) => `WARNING: the ${n} sample row(s) for contoso_log were not added: another build added sample rows to contoso_log first. ${saw} The table was left as it is. ${TO_HAVE_ALL}\n`;
const NOT_ALL_STEP = (n) => `${n} record(s) -> contoso_log (not added: another build added sample rows to contoso_log first, and these are not known to be all there)`;
const notFound = (at) => `Not found: sampleData['contoso_log'] ${at.map((i) => `[${i}]`).join(', ')}.`;
const FOUND = (n, of, at) => `Read again, this account finds ${n} of the ${of} sample rows in contoso_log, by the ids a build of this spec gives them. ${notFound(at)}`;
// The one row found is under the id every spec's first row has.
const SHARED = "contoso_log has a row under the id that a build gives the first sample row it adds there, whatever the spec, and nothing shows that it is this spec's.";
// Nothing binds to them: healthy, told what was found, its later steps run.
function assertGoesOn(r, org, n, saw, apps = 1) {
  assert.equal(r.ok, true, `${r.code}: ${r.message}`);
  assert.deepEqual([r.inserts.length, r.told, r.records.contoso_log], [1, NOT_ALL_SAID(n, saw), undefined]);
  assert.ok(r.log.some((l) => l.includes(NOT_ALL_STEP(n))), r.log.join('\n'));
  assert.equal(org.find('appmodules', () => true).length, apps, 'the later steps ran: the app is there');
}
// Rows of table `of` are still to be added and bind to them: it stops, in these words.
function assertStops(r, of, saw) {
  assert.deepEqual([r.ok, r.code, r.inserts.length], [false, 'SAMPLE_DATA_ROWS_NOT_THERE', 1], r.message);
  assert.equal(r.message.replace(/^sample-data failed: /, ''), `sample rows of ${of} have to be added, and they bind to sample rows of contoso_log that this build did not add: another build added sample rows to contoso_log first. ${saw} `
    + `A build binds rows only to a table's sample rows it knows to be all there, so no sample row of ${of} was added. If the other build is still running, let it finish, then run the same command again. If that stops here too: ${TO_HAVE_ALL} Or run it without --sample-data to leave the tables as they are.`);
}
const LEFT_STEP = (n) => `${n} record(s) -> contoso_log (not added: the table already has sample rows another build added and these rows have no key)`;
// A build that found the table filled by another insert: healthy, told, with no row and no id of its own, after the one insert the service refused.
function assertLeftOut(r, n) {
  assert.equal(r.ok, true, `${r.code}: ${r.message}`);
  assert.deepEqual([r.inserts.length, r.said, r.records.contoso_log], [1, [NO_KEY_SAID(n), LEFT_SAID(n)], undefined]);
  assert.ok(r.log.some((l) => l.includes(LEFT_STEP(n))), r.log.join('\n'));
}
const anchorOf = (r) => r.inserts[0][0].contoso_logid;

test('the anchor is one value for one table of one organization: the text it is the hash of is a contract between versions', () => {
  const facts = { organizationId: '0f8fad5b-d9cb-469f-a165-70867728950e', metadataId: '7c9e6679-7425-40de-944b-e07fc1f90ae7', table: 'contoso_log' };
  assert.equal(anchorIdOf(facts), 'e5cac98e-8512-8050-b6be-d672c0345e4e');
  assert.equal(anchorIdOf({ organizationId: '{0F8FAD5B-D9CB-469F-A165-70867728950E}', metadataId: facts.metadataId.toUpperCase(), table: 'Contoso_Log' }), anchorIdOf(facts), 'however the ids and the name are spelled');
  const others = [{ organizationId: facts.metadataId }, { metadataId: facts.organizationId }, { table: 'contoso_logs' }].map((other) => anchorIdOf({ ...facts, ...other }));
  assert.equal(new Set([anchorIdOf(facts), ...others]).size, 4);
  for (const bad of [undefined, null, '', 'tbl-1', '00000000-0000-0000-0000-000000000000']) assert.deepEqual([anchorIdOf({ ...facts, organizationId: bad }), anchorIdOf({ ...facts, metadataId: bad })], [null, null], String(bad));
});

test('the id of every other row is of its place in one group of one spec: the values, the order and WHICH parent rows it binds to', () => {
  const facts = { organizationId: '0f8fad5b-d9cb-469f-a165-70867728950e', metadataId: '7c9e6679-7425-40de-944b-e07fc1f90ae7', table: 'contoso_log' };
  const bindsOf = (s) => (e) => ((s.sampleData || {})[e.schemaName] || []).map((row) => (row.$parent ? [{ navProperty: 'contoso_logref', parentEntity: 'contoso_log', parentIndex: 0 }] : []));
  const digest = (s, name = 'contoso_log') => sampleGroupDigests(s, bindsOf(s))(name);
  const group = digest(spec(NO_KEY));
  assert.deepEqual([group, rowIdOf(facts, group, 1)], ['eb650aaf9952a2f455b9a288508a231672a8b599df0d575d39974206c5252f32', 'ae4fdec8-a1d5-862d-b8db-5ec166038345']);
  const row = { contoso_note: 'first', contoso_name: 'A' };
  assert.equal(digest(spec([row])), digest(spec([{ contoso_name: 'A', contoso_note: 'first' }])), 'the order its columns are written in says nothing');
  const all = [group, digest(spec([...NO_KEY].reverse())), digest(spec([NO_KEY[0]])), digest(spec([NO_KEY[0], { contoso_note: 'Second' }])), digest(spec([NO_KEY[0], { ...NO_KEY[1], contoso_name: null }]))];
  assert.equal(new Set(all).size, all.length);
  assert.equal(new Set([0, 1, 2].map((i) => rowIdOf(facts, group, i)).concat(anchorIdOf(facts), rowIdOf({ ...facts, organizationId: facts.metadataId }, group, 1))).size, 5);
  // The same rows below the first row of another set of parents are other rows.
  const child = [{ contoso_note: 'c', ...below('first') }];
  assert.notEqual(digest(spec(NO_KEY, { entries: child }), 'contoso_entry'), digest(spec([{ ...NO_KEY[0], contoso_name: 'Other' }, NO_KEY[1]], { entries: child }), 'contoso_entry'));
  // A group whose binds cannot be read has none: its own step says why.
  assert.equal(sampleGroupDigests(spec(NO_KEY), () => { throw new Error('no such parent'); })('contoso_log'), null);
  const s = spec(NO_KEY, { entries: child });
  const failing = sampleGroupDigests(s, (e) => { if (e.schemaName === 'contoso_log') throw new Error('no such parent'); return bindsOf(s)(e); });
  assert.deepEqual(['contoso_log', 'contoso_entry', 'contoso_entry'].map(failing), [null, null, null], 'nor has one below it, however often it is asked');
});

test('rows two specs send alike have one digest, and rows they send otherwise, or bind to parents they find otherwise, have two', () => {
  const digest = (s, name = 'contoso_log') => sampleGroupDigests(s, (e) => ((s.sampleData || {})[e.schemaName] || []).map((row) => (row.$parent ? [{ navProperty: 'contoso_logref', parentEntity: 'contoso_log', parentIndex: 0 }] : [])))(name);
  const over = (rows, more, entries) => { const s = spec(rows, { entries }); Object.assign(s.entities[0], more, { columns: [...s.entities[0].columns, ...(more.columns || [])] }); return s; };
  const kind = (rows, ...options) => digest(over(rows, { columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options }] }));
  const both = { 1033: 'Open', 3082: 'Abierto' };
  const row = (contoso_kind) => [...NO_KEY, { contoso_note: 'third', contoso_kind }];
  // One option by any of its labels, or by its value, is one number in the request.
  for (const [value, options] of [[100000000, [both, 'Closed']], [7, [{ value: 7, label: both }, 'Closed']]]) {
    assert.equal(new Set([kind(row('Open'), ...options), kind(row('Abierto'), ...options), kind(row(value), ...options), digest(spec(row(value)))]).size, 1, String(value));
  }
  assert.notEqual(kind(row('Open'), both, 'Closed'), kind(row('Open'), 'Closed', both), 'the same label, another value');

  // A status reason is sent as the state and the value the spec declares for its label.
  const status = (...statusReasons) => digest(over([NO_KEY[0], { ...NO_KEY[1], statusReason: 'Done' }], { statusReasons }));
  const plain = status({ label: 'Done' });
  assert.equal(status({ label: 'Done', state: 'Active', value: 100000000 }), plain, 'what is declared, and what stands for it when nothing is');
  assert.equal(status({ label: 'Done' }, { label: 'Other' }), plain, 'another reason of the table is not in the row');
  const apart = [plain, status({ label: 'Done', state: 'Inactive' }), status({ label: 'Done', value: 5 }), status({ label: 'Other' }, { label: 'Done' })];
  assert.equal(new Set(apart).size, apart.length);

  // Equal parent rows found by another column can be other rows of the table, once somebody has renamed one.
  const parents = [{ contoso_name: 'A', contoso_note: 'a' }, { contoso_name: 'B', contoso_note: 'b' }];
  const child = [{ contoso_note: 'c', $parent: { entity: 'contoso_log', match: { contoso_name: 'A' } } }];
  const keyed = (...columns) => digest(over(parents, { alternateKeys: columns.map((c) => ({ schemaName: `${c}key`, displayName: 'Key', columns: [c] })) }, child), 'contoso_entry');
  assert.notEqual(keyed('contoso_note'), keyed());
});

for (const [when, commitFirst] of [['before the rerun\'s own insert arrives', true], ['after the rerun\'s own insert', false]]) {
  test(`an insert whose answer was lost commits ${when}, which read the table as empty: one copy of the rows`, LIMIT, async () => {
    const org = createLifecycleOrg();
    const build = maker(org);
    let held = null;
    const first = await build(spec(NO_KEY), (req) => { if (!isInsert(req)) return null; held = req; return RESET; });
    assert.deepEqual([first.ok, first.code, first.inserts.length, notes(org)], [false, 'SAMPLE_DATA_OUTCOME_UNKNOWN', 1, []], 'sent once, and not committed yet');
    let late = null;
    const rerun = await build(spec(NO_KEY), async (req) => {
      if (!isInsert(req)) return null;
      if (commitFirst) { late = await org.request(held); return null; }
      const own = await org.request(req);
      late = await org.request(held);
      return own;
    });
    assert.deepEqual(notes(org), ['first', 'second']);
    assert.equal(anchorOf(rerun), targets(held)[0].contoso_logid, 'the run that made the table and the run that found it name one anchor');
    assert.ok(ids(org).includes(anchorOf(rerun)));
    assert.equal(late.statusCode, commitFirst ? 200 : 412);
    if (commitFirst) assertThere(rerun, org, 2);
    else assert.deepEqual([rerun.ok, rerun.said, [...rerun.records.contoso_log].sort()], [true, [NO_KEY_SAID(2)], ids(org)]);
  });
}

test('two makers fill one empty table at the same time: one set is there, and the other build counts it when it is its own, else leaves its rows out and says what it found', LIMIT, async () => {
  for (const [what, theirs, app] of [['the same spec', NO_KEY, 'Logs'], ['another app with other rows', [{ contoso_note: 'x' }, { contoso_note: 'y' }, { contoso_note: 'z' }], 'Other']]) {
    const org = createLifecycleOrg();
    const [one, two] = [maker(org), maker(org)];
    await one(spec(null));
    let other = null;
    const mine = await one(spec(NO_KEY), async (req) => {
      if (isInsert(req) && !other) other = await two(spec(theirs, { app })); // the other maker's whole build falls between this one's read and its insert
      return null;
    });
    assert.deepEqual([other.ok, other.said, other.inserts.length, [...other.records.contoso_log].sort()], [true, [NO_KEY_SAID(theirs.length)], 1, ids(org)], what);
    assert.deepEqual(notes(org), theirs.map((r) => r.contoso_note).sort(), what);
    if (app === 'Logs') assertThere(mine, org, 2);
    else assertGoesOn(mine, org, 2, `${SHARED} ${notFound([1])}`, 2);
  }
});

const CHILDREN = [{ contoso_note: 'c1', ...below('second') }, { contoso_note: 'c2', ...below('second') }, { contoso_name: 'C3', contoso_note: 'c3', ...below('first') }];
const childrenOf = (org) => org.find('contoso_entrys', () => true).map((c) => [c.contoso_note, rowsOf(org).find((l) => l.contoso_logid === c._contoso_logref_value).contoso_note]).sort();
const BOUND = [['c1', 'second'], ['c2', 'second'], ['c3', 'first']];

test('the build that loses the race counts the other\'s rows as added, binds its child rows to them and runs its later steps', LIMIT, async () => {
  for (const [what, whole] of [['the other build is done', true], ['the other build has added the parents only', false]]) {
    const org = createLifecycleOrg();
    const [one, two] = [maker(org), maker(org)];
    await one(spec(null));
    let other = null;
    const both = spec(NO_KEY, { entries: CHILDREN });
    const mine = await one(both, async (req) => {
      if (!isInsert(req) || other) return null;
      other = whole ? await two(both) : await org.request(req); // the same first id and the same rows: another build's insert
      return null;
    });
    if (whole) assert.equal(other.ok, true, other.message);
    assertThereWithChildren(mine, org, whole);
    // One read of the table's ids after the refusal, and no value of a row.
    assert.deepEqual(mine.gets.filter((g) => g.startsWith('/contoso_logs')).slice(-2), ['/contoso_logs?$select=contoso_logid&$count=true', '/contoso_logs?$select=contoso_logid'], what);
  }
  function assertThereWithChildren(mine, org, whole) {
    assert.equal(mine.ok, true, `${mine.code}: ${mine.message}`);
    assert.deepEqual([mine.inserts.length, notes(org), childrenOf(org)], [1, ['first', 'second'], BOUND]);
    assert.deepEqual(mine.said.slice(0, 2), [NO_KEY_SAID(2), THERE_SAID(2)]);
    assert.ok(mine.log.some((l) => (whole ? /3 record\(s\) -> contoso_entry \(not added: the table already has 3 rows/ : /\u2713 3 record\(s\) -> contoso_entry/).test(l)), mine.log.join('\n'));
    assert.equal(org.find('appmodules', () => true).length, 1);
  }
});

// A build whose insert loses to `theirs(req)`, the other build's part in it; `reread` answers its read of the table afterwards.
async function lose({ rows = NO_KEY, entries, theirs, reread = () => null, first = () => null }) {
  const org = createLifecycleOrg();
  const attempts = [];
  const build = maker(org, { attempt: (ms) => attempts.push(ms) });
  await build(spec(null));
  let raced = false;
  const r = await build(spec(rows, { entries }), async (req) => {
    if (isReread(req)) return reread();
    if (isAnchorRead(req)) return first();
    if (!isInsert(req) || raced) return null;
    raced = true;
    await theirs(org, req);
    return null;
  });
  return { r, org, attempts, children: () => org.find('contoso_entrys', () => true) };
}
const THREE = [...NO_KEY, { contoso_note: 'third' }];
const drop = async (org, note) => {
  const [gone] = org.find('contoso_logs', (d) => d.contoso_note === note);
  await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${gone.contoso_logid})`, headers: {} });
};

test('rows another build added first that are not all there are left out, with what was found; the build stops only when rows still to be added bind to them', LIMIT, async () => {
  const theirs = async (org, req) => { await org.request(req); await drop(org, 'second'); };
  for (const [rows, saw, held] of [[THREE, FOUND(2, 3, [1]), ['first', 'third']], [NO_KEY, `${SHARED} ${notFound([1])}`, ['first']]]) {
    const free = await lose({ rows, theirs });
    assertGoesOn(free.r, free.org, rows.length, saw);
    assert.deepEqual([free.attempts, notes(free.org), free.r.said.length], [[], held, 2]);
    const bound = await lose({ rows, theirs, entries: CHILDREN });
    assertStops(bound.r, 'contoso_entry', saw);
    assert.deepEqual([bound.attempts, notes(bound.org), bound.children(), bound.r.told], [[], held, [], NOT_ALL_SAID(rows.length, saw)]);
  }

  // Child rows that are there already are not still to be added: found by their key, or without one in a table that has rows.
  for (const [what, entries] of [['with a key', [{ contoso_name: 'E', ...below('first') }]], ['without a key', [{ contoso_note: 'c', ...below('first') }]]]) {
    const done = await lose({ entries, theirs: async (org, req) => {
      await theirs(org, req);
      const { $parent: _bind, ...row } = entries[0];
      assert.equal((await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/contoso_entrys`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(row) })).statusCode, 204);
    } });
    assert.deepEqual([done.r.ok, done.r.inserts.length, done.children().length], [true, 1, 1], `${what}: ${done.r.message}`);
  }
});

test('a table that cannot be read again after the refusal is judged alike: left out with the reason, or a stop when rows still to be added bind to it', LIMIT, async () => {
  const theirs = (org, req) => org.request(req);
  for (const [what, reread, why] of [
    ['refused', () => refusal(403, '0x80040220'), /^Whether all of them are there now cannot be told: the table's rows could not be read again \(HTTP 403\)\.$/],
    ['failed', () => RESET, /^Whether all of them are there now cannot be told: the table's rows could not be read again \(.*socket hang up.*\)\.$/],
  ]) {
    const free = await lose({ theirs, reread });
    const saw = free.r.told.split('to contoso_log first. ')[1].split(' The table was left as it is. ')[0];
    assert.match(saw, why, what);
    assertGoesOn(free.r, free.org, 2, saw);
    const bound = await lose({ theirs, reread, entries: CHILDREN });
    assertStops(bound.r, 'contoso_entry', saw);
    assert.deepEqual([bound.attempts, notes(bound.org), bound.children()], [[], ['first', 'second'], []], what);
  }
  // A cancellation is no answer about the table: it ends the run, and no row is said to be left out.
  const ended = Object.assign(new Error('The request was cancelled'), { code: 'CANCELLED' });
  const over = { dataverse: { get: async () => { throw ended; } } };
  const refused = { status: 412, code: '0x80040237', earlierAmbiguous: false };
  const rowIds = { column: 'id', ids: ['a'], anchor: 0, ofGroup: [] };
  for (const [what, call] of [
    ['the read of the ids', () => rowsThere(over, { set: 'rows', column: 'id', ids: ['a'] })],
    ['the read of the first row', () => anchorRefusal(over, { setOf: () => 'rows', anchor: { column: 'id', id: 'a' }, refused })],
    ['the read of the table\'s set', () => decideRefused({}, { e: { schemaName: 'row' }, spec: {}, keyless: {}, rowIds, refused, waves: [[0]], setOf: async () => { throw ended; } })],
  ]) await assert.rejects(call(), (thrown) => thrown === ended, what);
});

test('a 412 of another kind keeps its outcome, also when the row under the first row\'s id is there', LIMIT, async () => {
  const org = createLifecycleOrg();
  const [one, two] = [maker(org), maker(org)];
  await one(spec(null));
  let other = null;
  // An alternate key's refusal (0x80060892), sent while another build's rows went in: the table is not read again, and is left as one that has rows.
  const r = await one(spec(NO_KEY), async (req) => { if (!isInsert(req)) return null; other = other || await two(spec(NO_KEY)); return refusal(412, '0x80060892'); });
  assertLeftOut(r, 2);
  assert.equal(r.gets.filter((g) => g.startsWith('/contoso_logs?')).length, 1);
});

// The ids on their own, over pages of the table.
test('the table\'s ids are read page by page until all are found, and an answer that is only a part of them says nothing', async () => {
  const over = (pages) => { const asked = []; const answer = async (url) => { asked.push(url); return pages[asked.length - 1]; }; return { asked, provision: { dataverse: { get: answer, getAbsolute: answer } } }; };
  const page = (list, next) => ({ status: 200, body: { value: list.map((id) => ({ id })), ...(next ? { '@odata.nextLink': next } : {}) } });
  const [A, B, C] = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc'].map((start) => `${start}-0000-8000-8000-000000000001`);
  const read = async (pages, wanted) => { const { asked, provision } = over(pages); return { ...(await rowsThere(provision, { set: 'rows', column: 'id', ids: wanted })), asked }; };
  assert.deepEqual(await read([page([C, `{${A.toUpperCase()}}`], 'next'), page([B])], [A, B]), { there: [true, true], asked: ['/rows?$select=id', 'next'] });
  assert.deepEqual(await read([page([A, B], 'next')], [A, B]), { there: [true, true], asked: ['/rows?$select=id'] });
  assert.deepEqual((await read([page([A])], [A, null, B])).there, [true, false, false]);
  assert.match((await read([page([A], 'next'), { status: 503, body: {} }], [A, B])).why, /could not be read again \(HTTP 503\)/);
  assert.match((await read([{ status: 200, body: { value: [{ id: A }], '@Microsoft.Dynamics.CRM.morerecords': true } }], [A, B])).why, /only part of them/);
});

test('rows that are alike, that leave out what another one states, or that Dataverse or a maker has changed since are still those rows', LIMIT, async () => {
  const kinds = [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['One', 'Two'] }, { schemaName: 'contoso_ref', displayName: 'Reference', type: 'AutoNumber', autoNumberFormat: 'L-{SEQNUM:4}' }];
  const rows = [{ contoso_note: 'same' }, { contoso_note: 'same' }, { contoso_note: 'same', contoso_kind: 'Two', contoso_ref: 'L-0009' }, { contoso_note: 'alone' }];
  const s = spec(rows, { entries: [{ contoso_note: 'c', ...below('alone') }] });
  s.entities[0].columns.push(...kinds);
  const org = createLifecycleOrg();
  const [one, two] = [maker(org), maker(org)];
  await one({ ...s, sampleData: undefined });
  let raced = false;
  const mine = await one(s, async (req) => {
    if (!isInsert(req) || raced) return null;
    raced = true;
    assert.equal((await two({ ...s, sampleData: { contoso_log: rows } })).ok, true);
    // What the service fills in where a row states nothing, and what somebody edited since.
    for (const [i, id] of targets(req).map((row) => row.contoso_logid).entries()) {
      const body = JSON.stringify({ ...(i === 2 ? {} : { contoso_kind: 100000000, contoso_ref: `L-${i}` }), ...(i === 1 ? { contoso_note: 'edited' } : {}), _ownerid_value: OTHER });
      assert.equal((await org.request({ method: 'PATCH', url: `${org.origin}/api/data/v9.2/contoso_logs(${id})`, headers: { 'content-type': 'application/json' }, body })).statusCode, 204);
    }
    return null;
  });
  assertThere(mine, org, 4);
  assert.deepEqual(notes(org), ['alone', 'edited', 'same', 'same']);
  assert.deepEqual(childrenOf(org), [['c', 'alone']]);
});

test('a group of one row has only the id every spec shares, so it is never taken for this spec\'s: left out, or a stop when a row still to be added binds to it', LIMIT, async () => {
  const theirs = (org, req) => org.request(req);
  const free = await lose({ rows: [NO_KEY[0]], theirs });
  assertGoesOn(free.r, free.org, 1, SHARED);
  const bound = await lose({ rows: [NO_KEY[0]], theirs, entries: [{ contoso_note: 'c', ...below('first') }] });
  assertStops(bound.r, 'contoso_entry', SHARED);
  assert.deepEqual([notes(bound.org), bound.children()], [['first'], []]);
});

test('other rows that state their own ids are said to be there when they are, but do not say which spec the first row is from', LIMIT, async () => {
  const own = [NO_KEY[0], { ...NO_KEY[1], contoso_logid: OWN }];
  const pair = await lose({ rows: own, theirs: (org, req) => org.request(req) });
  assertGoesOn(pair.r, pair.org, 2, `${SHARED} The other sample row is there, by the id the spec states for it.`);
  assert.deepEqual([anchorOf(pair.r) === OWN, pair.r.inserts[0][1].contoso_logid, notes(pair.org)], [false, OWN, ['first', 'second']]);
  // Another spec with the same first two rows and no third.
  const some = await lose({ rows: [...own, { contoso_note: 'third' }], theirs: async (org) => { assert.equal((await maker(org)(spec(own, { app: 'Other' }))).ok, true); } });
  assertGoesOn(some.r, some.org, 3, `${SHARED} 1 of the other 2 is there, by the ids the spec states for them. ${notFound([2])}`, 2);
});

test('rows that all state their own ids are sent as they are, and a refusal of them ends as it did', LIMIT, async () => {
  const rows = NO_KEY.map((row, i) => ({ ...row, contoso_logid: [OWN, OTHER][i] }));
  const org = createLifecycleOrg();
  const r = await maker(org)(spec(rows));
  assert.deepEqual([r.ok, r.inserts[0].map((row) => row.contoso_logid), r.records.contoso_log, r.said], [true, [OWN, OTHER], [OWN, OTHER], [NO_KEY_SAID(2)]], r.message);
  const lost = await lose({ rows, theirs: (at, req) => at.request(req) });
  assert.deepEqual([lost.r.ok, lost.r.inserts.length, lost.r.said, lost.r.gets.some((g) => g === '/contoso_logs?$select=contoso_logid' || g.startsWith('/contoso_logs(')), notes(lost.org)], [false, 1, [NO_KEY_SAID(2)], false, ['first', 'second']]);
});

test('another spec\'s rows stop the build when a child row is still to be added below them, and its own child rows below other parents are not taken for theirs', LIMIT, async () => {
  const other = await lose({ entries: CHILDREN, theirs: async (org) => { assert.equal((await maker(org)(spec([{ contoso_note: 'x' }, { contoso_note: 'y' }], { app: 'Other' }))).ok, true); } });
  assertStops(other.r, 'contoso_entry', `${SHARED} ${notFound([1])}`);
  assert.deepEqual([notes(other.org), other.children()], [['x', 'y'], []]);

  // Parents found by their names, others in each spec, and below them rows that are alike but have no key.
  const family = (...names) => spec(names.map((contoso_name) => ({ contoso_name })), { app: names[0], entries: ['c', 'd'].map((contoso_note) => ({ contoso_note, $parent: { entity: 'contoso_log', match: { contoso_name: names[0] } } })) });
  const org = createLifecycleOrg();
  const [one, two] = [maker(org), maker(org)];
  await one(spec(null));
  let raced = false;
  const mine = await one(family('P1', 'P2'), async (req) => {
    if (req.method !== 'POST' || !/^\/contoso_entrys\/.*CreateMultiple$/.test(pathOf(req)) || raced) return null;
    raced = true;
    assert.equal((await two(family('Q1', 'Q2'))).ok, true);
    return null;
  });
  assert.equal(mine.ok, true, mine.message);
  assert.deepEqual([mine.records.contoso_entry, /contoso_entry has a row under the id that a build gives the first sample row it adds there, whatever the spec/.test(mine.told)], [undefined, true], mine.told);
  const q1 = rowsOf(org).find((row) => row.contoso_name === 'Q1').contoso_logid;
  assert.deepEqual(org.find('contoso_entrys', () => true).map((row) => row._contoso_logref_value), [q1, q1]);
});

test('the build\'s own retry finds the same ids: child rows not yet added are bound to the rows of the refused table', LIMIT, async () => {
  const org = createLifecycleOrg();
  const attempts = [];
  const build = maker(org, { attempt: (ms) => attempts.push(ms) });
  await build(spec(null));
  let raced = false;
  const r = await build(spec(NO_KEY, { entries: CHILDREN }), async (req) => {
    if (isInsert(req) && !raced) { raced = true; await org.request(req); }
    // The child table's own count, unavailable until the build's own loop runs every phase again.
    return raced && !attempts.length && req.method === 'GET' && pathOf(req) === '/contoso_entrys?$select=contoso_entryid&$count=true' ? refusal(503, '0x80044151') : null;
  });
  assert.deepEqual([r.ok, attempts.length, r.inserts.length, notes(org), childrenOf(org)], [true, 1, 1, ['first', 'second'], BOUND], r.message);
  assert.deepEqual(r.records.contoso_log, r.inserts[0].map((row) => row.contoso_logid));
  assert.equal(r.gets.filter((g) => g === '/contoso_logs?$select=contoso_logid').length, 1, 'read once, not once an attempt');
});

test('a duplicate\'s refusal whose row this account may not read stops the build when child rows are still to be added below it', LIMIT, async () => {
  const r = await lose({ entries: CHILDREN, theirs: (org, req) => org.request(req), reread: () => refusal(403, '0x80040220'), first: () => refusal(403, '0x80040220') });
  assert.deepEqual([r.r.ok, r.r.code, r.r.inserts.length, notes(r.org), r.children()], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED', 1, ['first', 'second'], []], r.r.message);
  assert.ok(r.r.message.includes(`contoso_log ${UNSURE}`), r.r.message);
});

test('a row that is not the first is the duplicate when somebody removed the first, and the account did not see the others: nothing is added again', LIMIT, async () => {
  const org = createLifecycleOrg();
  const build = maker(org);
  await build(spec(NO_KEY));
  await drop(org, 'first');
  const r = await build(spec(NO_KEY), (req) => (isCount(req) ? json(200, { '@odata.count': 0, value: [] }) : null));
  assertGoesOn(r, org, 2, FOUND(1, 2, [0]));
  // The same where the account still does not see it: it is shown not to read every row, so why the rows were refused is said to be not confirmed.
  org.callerPrivileges.set('prvReadcontoso_log', [{ Depth: 'Basic' }]);
  const blind = await build(spec(NO_KEY), (req) => (isAnchorRead(req) ? null : unseen(req)));
  assert.deepEqual([blind.ok, blind.inserts.length, blind.said.at(-1), notes(org)], [true, 1, UNSURE_SAID(2), ['second']], blind.message);
  // A group of one row has no other row that could be the duplicate: with none under its id the refusal is another rule's, and ends the build as it did.
  const single = await build(spec([NO_KEY[0]]), (req) => (isInsert(req) ? refusal(412, '0x80040237') : isAnchorRead(req) ? null : unseen(req)));
  assert.deepEqual([single.ok, single.inserts.length, single.said.length, single.said.some((l) => l.includes('were not added'))], [false, 1, 2, false], single.message);
});

// The same through the other two entries that add sample rows: each over its own HTTP client, with `on(req)` as maker's.
async function through(entry, org, s, on) {
  const sent = [];
  const lines = [];
  const http = createAzHttpClient(org.origin, { getToken: () => 'rows-once-token-0123456789', sleep: async () => {}, request: async (req) => { sent.push(req); return (await on(req)) || org.request(req); } });
  const make = async (extra) => { const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('rows-once-')), instanceUrl: org.origin, httpClient: http, ...extra }); await sdk.initWorkspace(); return sdk; };
  const [sdk, provision] = [await make({ solutionUniqueName: s.solution.uniqueName }), await make({})];
  const write = process.stderr.write;
  process.stderr.write = (text) => { lines.push(String(text)); return true; };
  let ok;
  try {
    if (entry === 'provision-entities') {
      const { solution, entities, relationships, sampleData } = s;
      ok = (await provisionEntities({ solution, entities, relationships, sampleData }, { apply: true, sampleData: true }, { sdk, provision })).ok;
    } else {
      const { sampleData, ...rest } = s;
      const environment = { sampleRows: () => sampleData, emit: () => {}, line: (text) => lines.push(String(text)),
        withSampleRun: (work) => work({ origin: org.origin, sdk, provision, dataModel: { entities: {}, statusReasonValues: {} }, seeded: null, records: {} }) };
      const answer = await createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: {} }).run({ op: 'data.add', input: { spec: rest } });
      ok = answer.ok || JSON.stringify(answer.error);
    }
  } finally { process.stderr.write = write; }
  return { ok, inserts: sent.filter(isInsert).map(targets), said: lines.join('') };
}
test('data.add and provision-entities count the rows of a build that came first as the build does, and bind child rows to them', LIMIT, async () => {
  for (const entry of ['data.add', 'provision-entities']) {
    const org = createLifecycleOrg();
    await maker(org)(spec(null));
    let raced = false;
    const s = spec(NO_KEY, { entries: CHILDREN });
    const r = await through(entry, org, s, async (req) => {
      if (isInsert(req) && !raced) { raced = true; await maker(org)(spec(NO_KEY)); }
      return null;
    });
    // The other build's spec has no child rows, and its rows are this one's: their ids say so.
    assert.deepEqual([r.ok, r.inserts.length, notes(org), childrenOf(org)], [true, 1, ['first', 'second'], BOUND], entry);
    assert.ok(r.said.includes(THERE_SAID(2)), `${entry}: ${r.said}`);
  }
});

test('the tables to empty before the rest can be added include one whose rows another build added just before', () => {
  const s = spec(NO_KEY, { entries: CHILDREN });
  const of = (entry) => rowsToRemove({ spec: s, table: 'contoso_entry', written: 0, decided: new Map([['contoso_log', entry]]) });
  assert.deepEqual([of({ state: 'there', anchored: true, ids: [] }), of({ state: 'add' }), of({ state: 'left', anchored: true }), of({ state: 'there', ids: [], column: 'contoso_name' })], [['contoso_log'], ['contoso_log'], [], []]);
});

test('every row carries an id of its own, the first one the anchor, and rows with a key carry none', LIMIT, async () => {
  const org = createLifecycleOrg();
  const r = await maker(org)(spec(NO_KEY, { entries: [{ contoso_name: 'E', ...below('second') }] }));
  assert.equal(r.ok, true, r.message);
  const facts = { organizationId: (await org.request({ method: 'GET', url: `${org.origin}/api/data/v9.2/WhoAmI`, headers: {} }).then((a) => JSON.parse(a.body))).OrganizationId, metadataId: org.metadata.tables.get('contoso_log').MetadataId, table: 'contoso_log' };
  const sent = r.inserts[0].map((row) => row.contoso_logid);
  assert.deepEqual(sent, [anchorIdOf(facts), rowIdOf(facts, sampleGroupDigests(spec(NO_KEY), () => [[], []])('contoso_log'), 1)]);
  assert.deepEqual([r.records.contoso_log, ids(org)], [sent, [...sent].sort()]);
  const [entry] = org.find('contoso_entrys', () => true);
  assert.equal(entry._contoso_logref_value, rowsOf(org).find((row) => row.contoso_note === 'second').contoso_logid);
  assert.notEqual(entry.contoso_entryid, anchorIdOf({ ...facts, metadataId: org.metadata.tables.get('contoso_entry').MetadataId, table: 'contoso_entry' }));
});

test('rows that refer to one another: a build that lost to the same spec counts them once every wave is there, and stops while the later one is not', LIMIT, async () => {
  const rows = [{ contoso_note: 'child', ...below('root') }, { contoso_note: 'root' }, { contoso_note: 'alone' }];
  for (const whole of [true, false]) {
    const { r, org } = await lose({ rows, theirs: async (at, req) => { if (whole) assert.equal((await maker(at)(spec(rows))).ok, true); else await at.request(req); } });
    if (!whole) {
      // Both rows of the first wave are known to be there: the parent is no unknown one, but its child is not there yet.
      assertStops(r, 'contoso_log', FOUND(2, 3, [0]));
      assert.deepEqual(notes(org), ['alone', 'root']);
      continue;
    }
    assert.deepEqual([r.ok, r.inserts.length, r.said, notes(org)], [true, 1, [NO_KEY_SAID(3), THERE_SAID(3)], ['alone', 'child', 'root']], r.message);
    assert.deepEqual(r.records.contoso_log.map((id) => rowsOf(org).find((row) => row.contoso_logid === id).contoso_note), ['child', 'root', 'alone']);
  }
});

test('rows that refer to one another: the first wave alone carries the anchor, and a run whose first wave is refused sends no other', LIMIT, async () => {
  // Two specs with the same first row and other rows below it.
  const tree = (...children) => [{ contoso_note: 'child 0', ...below('root') }, { contoso_note: 'root' }, ...children.map((note) => ({ contoso_note: note, ...below('root') }))];
  const org = createLifecycleOrg();
  const [one, two] = [maker(org), maker(org)];
  await one(spec(null));
  let other = null;
  const mine = await one(spec(tree('mine')), async (req) => {
    if (isInsert(req) && !other) other = await two(spec(tree('theirs 1', 'theirs 2')));
    return null;
  });
  assert.equal(other.ok, true, other.message);
  assert.deepEqual(other.inserts.map((rows) => rows.map((row) => [row.contoso_note, 'contoso_logid' in row])), [[['root', true]], [['child 0', true], ['theirs 1', true], ['theirs 2', true]]]);
  assert.deepEqual(notes(org), ['child 0', 'root', 'theirs 1', 'theirs 2']);
  assertStops(mine, 'contoso_log', `${SHARED} ${notFound([0, 2])}`);

  // A wave after this run's own first one that is refused is no such refusal, although the anchor's row - its own - is there: it stops as it always did.
  const alone = createLifecycleOrg();
  let waves = 0;
  const cut = await maker(alone)(spec(tree()), (req) => (isInsert(req) && (waves += 1) === 2 ? refusal(400, '0x80044331') : null));
  assert.deepEqual([cut.ok, cut.code, cut.inserts.length, notes(alone), cut.said, cut.gets.some((g) => g.startsWith('/contoso_logs('))], [false, 'SAMPLE_DATA_OUTCOME_UNKNOWN', 2, ['root'], [NO_KEY_SAID(2)], false]);
});


test('a refusal is another build\'s rows only when the anchor\'s row is there: any other ends as it did, after one insert', LIMIT, async () => {
  const cases = [
    ['a value the table refuses', refusal(400, '0x80044331'), false],
    // A duplicate of something else: another uniqueness rule, or a row a plug-in made.
    ['a duplicate\'s code with no row under the anchor', refusal(412, '0x80040237'), false],
    ['a server error with the row there', refusal(500, '0x80044150'), true],
    ['the service\'s limits with the row there', refusal(408, '0x80040216'), true],
  ];
  for (const [what, answer, there] of cases) {
    const org = createLifecycleOrg();
    const build = maker(org);
    await build(spec(null));
    const r = await build(spec(NO_KEY), async (req) => { if (!isInsert(req)) return null; if (there) await org.request(req); return answer; });
    assert.deepEqual([r.ok, r.inserts.length, r.said, notes(org).length], [false, 1, [NO_KEY_SAID(2)], there ? 2 : 0], `${what}: ${r.code} ${r.message}`);
    assert.equal(r.gets.filter((g) => g.startsWith('/contoso_logs(')).length, there ? 0 : 1, what);
  }
  // Two inserts sent at once: the loser may be told another code than a duplicate's. The row decides.
  const org = createLifecycleOrg();
  const [one, two] = [maker(org), maker(org)];
  await one(spec(null));
  let other = null;
  assertLeftOut(await one(spec(NO_KEY), async (req) => { if (!isInsert(req)) return null; other = other || await two(spec(NO_KEY)); return refusal(400, '0x80073002'); }), 2);
  assert.deepEqual(notes(org), ['first', 'second']);
});

// An account that reads its own rows only: Dataverse answers a count of zero over a whole, empty page, as it does for an empty table.
const unseen = (req) => (isCount(req) ? json(200, { '@odata.count': 0, value: [] }) : isReread(req) ? json(200, { value: [] }) : isAnchorRead(req) ? refusal(403, '0x80040220') : null);

test('rows this account cannot see: those a build with ids of its own added are not added again; others are, as before, and the build says that it may be so', LIMIT, async () => {
  const IN_PART = 'WARNING: contoso_log reads as empty, but this account may not read every row of it, so its sample rows may already be there and be added a second time';
  for (const [what, before, after, said] of [
    ['added by a build with ids of its own', (build) => build(spec(NO_KEY)), 2, [NO_KEY_SAID(2), IN_PART, UNSURE_SAID(2)]],
    // As every earlier version left them: ids the service made.
    ['with ids the service made', async (build, org) => {
      await build(spec(null));
      for (const row of NO_KEY) assert.equal((await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/contoso_logs`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(row) })).statusCode, 204);
    }, 4, [NO_KEY_SAID(2), IN_PART]],
  ]) {
    const org = createLifecycleOrg();
    const build = maker(org);
    await before(build, org);
    const held = rowsOf(org).map((row) => JSON.stringify(row));
    assert.equal(held.length, 2, what);
    org.callerPrivileges.set('prvReadcontoso_log', [{ Depth: 'Basic' }]);
    const r = await build(spec(NO_KEY), unseen);
    assert.deepEqual([r.ok, r.inserts.length, rowsOf(org).length, r.said], [true, 1, after, said], `${what}: ${r.message}`);
    assert.deepEqual(rowsOf(org).map((row) => JSON.stringify(row)).filter((row) => held.includes(row)).length, 2, `${what}: the rows that were there are as they were`);
  }
});

test('an account whose Read privilege cannot be read adds the rows to an empty table with no word more, and is not stopped', LIMIT, async () => {
  const isPrivilegeRead = (req) => pathOf(req).includes('RetrieveUserSetOfPrivilegesByNames');
  for (const [what, answer] of [['refused', refusal(403, '0x80040220')], ['failed', RESET], ['an answer that is none', json(200, {})]]) {
    const org = createLifecycleOrg();
    const build = maker(org);
    await build(spec(null));
    org.callerPrivileges.set('prvReadcontoso_log', [{ Depth: 'Basic' }]); // what the read would have shown
    let asked = 0;
    const r = await build(spec(NO_KEY), (req) => { if (!isPrivilegeRead(req)) return null; asked += 1; return answer; });
    assert.deepEqual([r.ok, r.inserts.length, r.said, notes(org), asked > 0], [true, 1, [NO_KEY_SAID(2)], ['first', 'second'], true], `${what}: ${r.message}`);
  }
});

test('a duplicate\'s refusal whose row this account may not read proves no row: the build leaves its rows out, says it could not confirm why, and ends healthy', LIMIT, async () => {
  // The table is empty: another rule of it, or a plug-in, answered as a duplicate.
  const org = createLifecycleOrg();
  const build = maker(org);
  await build(spec(null));
  const r = await build(spec(NO_KEY), (req) => (isInsert(req) ? refusal(412, '0x80040237') : isAnchorRead(req) ? refusal(403, '0x80040220') : null));
  assert.deepEqual([r.ok, r.inserts.length, r.said, rowsOf(org)], [true, 1, [NO_KEY_SAID(2), UNSURE_SAID(2)], []], r.message);
  assert.ok(r.log.some((l) => l.includes(`2 record(s) -> contoso_log (not added: the table ${UNSURE} and these rows have no key)`)), r.log.join('\n'));
  // Beside any other code a 403 says nothing at all, and the refusal ends the build as it did.
  const other = await build(spec(NO_KEY), (req) => (isInsert(req) ? refusal(400, '0x80044331') : isAnchorRead(req) ? refusal(403, '0x80040220') : null));
  assert.deepEqual([other.ok, other.inserts.length, other.said], [false, 1, [NO_KEY_SAID(2)]]);
});

test('a refusal after an earlier send of the same rows that was not answered is an unknown outcome, whatever is there', LIMIT, async () => {
  for (const [what, second] of [['a duplicate, its row there', null], ['another refusal', refusal(400, '0x80044331')]]) {
    const org = createLifecycleOrg();
    await maker(org)(spec(null));
    const sent = [];
    // The first send of the insert is lost once the service has it, and applied; the client keeps that of its URL for its life.
    const http = createAzHttpClient(org.origin, { getToken: () => 'rows-once-token-0123456789', sleep: async () => {}, request: async (req) => {
      sent.push(req);
      if (!isInsert(req)) return isCount(req) ? json(200, { '@odata.count': 0, value: [] }) : org.request(req);
      if (sent.filter(isInsert).length === 1) { await org.request(req); return RESET; }
      return second || org.request(req);
    } });
    const facts = org.metadata.tables.get('contoso_log');
    const who = JSON.parse((await org.request({ method: 'GET', url: `${org.origin}/api/data/v9.2/WhoAmI`, headers: {} })).body);
    const anchor = anchorIdOf({ organizationId: who.OrganizationId, metadataId: facts.MetadataId, table: 'contoso_log' });
    await assert.rejects(http.post(`${org.origin}/api/data/v9.0/contoso_logs/Microsoft.Dynamics.CRM.CreateMultiple`, { Targets: [{ '@odata.type': 'Microsoft.Dynamics.CRM.contoso_log', contoso_note: 'first', contoso_logid: anchor }] }));
    const sdkOver = () => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('rows-once-')), instanceUrl: org.origin, httpClient: http });
    const [sdk, provision] = [sdkOver(), sdkOver()];
    const events = [];
    const stop = await provisionSampleData({ sdk, provision, runner: makeRunner({ emit: (event) => events.push(event.status), total: 1 }), spec: spec(NO_KEY), dataModel: { entities: {}, statusReasonValues: {} }, writeStderr: () => {} }).then(() => null, (error) => error);
    assert.equal(stop && stop.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', `${what}: ${stop && stop.message}`);
    assert.match(stop.message, /it was refused, but an earlier send of it was not answered/, what);
    assert.deepEqual([events, sent.filter(isInsert).length, sent.some(isAnchorRead), notes(org)], [['start', 'error'], 2, false, ['first']], what);
  }
});

test('the build\'s own retry does not send rows again that the service refused for the anchor, to a table it made or found', LIMIT, async () => {
  for (const [what, made, unsure] of [['a table it found', false, false], ['a table it made', true, false], ['not confirmed', false, true]]) {
    const org = createLifecycleOrg();
    const attempts = [];
    const build = maker(org, { attempt: (ms) => attempts.push(ms) });
    if (!made) await build(spec(null));
    let refusals = 0;
    const r = await build(spec(NO_KEY), async (req) => {
      if (isInsert(req)) {
        refusals += 1;
        if (unsure) return refusal(412, '0x80040237');
        // Another build's rows, under the same anchor; they are gone again by the time the retry would look.
        if (refusals === 1) await org.request(req);
        return null;
      }
      if (unsure && isAnchorRead(req)) return refusal(403, '0x80040220');
      // The views phase's first read, unavailable until the build's own loop runs every phase again.
      if (refusals && !attempts.length && req.method === 'GET' && /^\/savedqueries\?/.test(pathOf(req))) {
        for (const id of ids(org)) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${id})`, headers: {} });
        return refusal(500, '0x80044151');
      }
      return null;
    });
    const said = unsure ? UNSURE_SAID(2) : THERE_SAID(2);
    assert.deepEqual([r.ok, attempts.length, r.inserts.length, r.said, notes(org)], [true, 1, 1, [NO_KEY_SAID(2), said, said], []], `${what}: ${r.message}`);
  }
});

test('rows seen in the table are left alone, an earlier version\'s too, with no more requests than before', LIMIT, async () => {
  const org = createLifecycleOrg();
  const build = maker(org);
  await build(spec(null));
  await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/contoso_logs`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_note: 'edited' }) });
  const r = await build(spec(NO_KEY));
  assert.deepEqual([r.ok, r.inserts, notes(org)], [true, [], ['edited']]);
  assert.deepEqual(r.gets.filter((g) => /WhoAmI|RetrieveUserSetOf|^\/contoso_logs/.test(g)), ['/contoso_logs?$select=contoso_logid&$count=true']);
});

test('every sample row deleted and built again: added again, once, under the same first id', LIMIT, async () => {
  const org = createLifecycleOrg();
  const build = maker(org);
  const first = await build(spec(NO_KEY));
  for (const id of ids(org)) assert.equal((await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${id})`, headers: {} })).statusCode, 204);
  const again = await build(spec(NO_KEY));
  assert.deepEqual([again.ok, again.inserts.length, again.said, notes(org), anchorOf(again)], [true, 1, [NO_KEY_SAID(2)], ['first', 'second'], anchorOf(first)]);
  // What the build asks for a table that is there and empty: who runs it and what they may read, once each.
  assert.deepEqual(again.gets.filter((g) => /WhoAmI|RetrieveUserSetOf|^\/contoso_logs|PrimaryIdAttribute/.test(g)).map((g) => g.replace(/systemusers\([^)]+\)/, 'systemusers(<id>)')), [
    "/EntityDefinitions(LogicalName='contoso_log')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,MetadataId,TableType,Privileges", '/contoso_logs?$select=contoso_logid&$count=true', '/WhoAmI()',
    '/systemusers(<id>)/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=["prvReadcontoso_log"]']);
});

test('a table deleted and made again under its name is another table, with another anchor', LIMIT, async () => {
  const org = createLifecycleOrg();
  const first = await maker(org)(spec(NO_KEY));
  org.metadata.tables.get('contoso_log').MetadataId = '5d3f1c2a-0000-4000-8000-00000000abcd';
  for (const row of ids(org)) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${row})`, headers: {} });
  const second = await maker(org)(spec(NO_KEY));
  assert.deepEqual([second.ok, notes(org)], [true, ['first', 'second']]);
  assert.notEqual(anchorOf(second), anchorOf(first));
});

test('a row that states its own id keeps it, and is that row by it: a build that lost to the same rows counts them', LIMIT, async () => {
  const rows = [{ ...NO_KEY[0], contoso_logid: `{${OWN.toUpperCase()}}` }, NO_KEY[1]];
  const { r, org } = await lose({ rows, theirs: (at, req) => at.request(req) });
  assert.deepEqual([r.ok, r.inserts.length, r.said, r.records.contoso_log[0], notes(org)], [true, 1, [NO_KEY_SAID(2), THERE_SAID(2)], OWN, ['first', 'second']], r.message);
});

test('no anchor: a first row that states its own id keeps it, a table that is not Standard or an organization that cannot be read takes the rows as before', LIMIT, async () => {
  for (const [what, rows, prepare, answer] of [
    ['its own id', [{ ...NO_KEY[0], contoso_logid: OWN }, NO_KEY[1]], () => {}, () => null],
    ['an elastic table', NO_KEY, (org) => { org.metadata.tables.get('contoso_log').TableType = 'Elastic'; }, () => null],
    ['an activity', NO_KEY, (org) => { org.metadata.tables.get('contoso_log').TableType = 'Activity'; }, () => null],
    ['an organization that cannot be read', NO_KEY, () => {}, (req) => (/^\/WhoAmI/.test(pathOf(req)) ? refusal(403, '0x80040220') : null)],
  ]) {
    const org = createLifecycleOrg();
    const build = maker(org);
    await build(spec(null));
    prepare(org);
    const r = await build(spec(rows), answer);
    assert.deepEqual([r.ok, r.inserts.length, r.said, notes(org)], [true, 1, [NO_KEY_SAID(2)], ['first', 'second']], `${what}: ${r.message}`);
    const [first, second] = r.inserts[0].map((row) => row.contoso_logid);
    if (what === 'its own id') assert.deepEqual([first, /^[0-9a-f]{8}-[0-9a-f]{4}-8/.test(second)], [OWN, true]);
    else assert.deepEqual([first, second], [undefined, undefined], what);
  }
});

test('who runs the build is what its sign-in check was told, and is read once only where that says nothing', async () => {
  const ORG = '0f8fad5b-d9cb-469f-a165-70867728950e';
  let reads = 0;
  const provision = { dataverse: { get: async (url) => { reads += 1; assert.equal(url, '/WhoAmI()'); return { status: 200, body: { OrganizationId: ORG, UserId: ORG } }; } } };
  assert.equal((await identityReader(provision, async () => ({ OrganizationId: ORG }))()).OrganizationId, ORG);
  assert.equal(reads, 0);
  for (const known of [undefined, async () => undefined, async () => { throw new Error('the check sent nothing'); }]) {
    const who = identityReader(provision, known);
    assert.deepEqual([(await who()).UserId, (await who()).UserId], [ORG, ORG]);
  }
  assert.equal(reads, 3);
  assert.deepEqual(await identityReader({}, undefined)(), {});
});
