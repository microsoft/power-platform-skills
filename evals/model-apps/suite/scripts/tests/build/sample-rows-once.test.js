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
const { withStderrLines } = require('../helpers/stderr-lines.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { makeRunner, provisionSampleData } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'entity-provision.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const { createEngine } = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));
const { anchorIdOf, rowIdOf, sampleGroupDigests, identityReader, rowsThere, anchorRefusal, decideRefused, rowsToRemove, decideUnkeyedSampleRows } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'unkeyed-sample-rows.js'));
const { groupThere } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'sample-row-ids.js'));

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
    const out = await withStderrLines(lines, () => harness.build(s, { verify: false, sleep: async () => {} })).catch((thrown) => ({ thrown }));
    const stop = out.thrown || (out.result && (out.result.errors || [])[0]) || null;
    return {
      ok: Boolean(out.result && out.result.ok), code: (stop && (stop.code || (stop.cause && stop.cause.code))) || null, message: String((stop && (stop.message || stop.error)) || ''), log: out.log || [],
      records: (out.result && out.result.created && out.result.created.records) || {},
      writes: sent.filter((r) => r.method !== 'GET').map(pathOf), inserts: sent.filter(isInsert).map(targets), gets: sent.filter((r) => r.method === 'GET').map(pathOf),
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
// Rows that all state their own ids: they have ids, but no build looks for them by those.
const OWN_IDS_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log are added under the ids the spec states`;
const UNSURE = 'may already have rows (Dataverse refused these as duplicates, and this account cannot read the table\'s rows to confirm it)';
const UNSURE_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log were left out: the table ${UNSURE}`;
const LEFT_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log were left out: the table already has sample rows another build added`;
const STATED_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log were found by the ids the spec states: rows under them were added just before this build got to them, so they count as added and this build added none`;
const STATED_SAW = 'contoso_log has a row under each id the spec states for its sample rows, and such ids do not show whose rows they are.';
const THERE_SAID = (n, name = 'contoso_log') => `WARNING: another build added the ${n} sample row(s) for ${name} just before this one`;
// A build that lost to another one with the same rows: healthy, told, and with the ids of the rows that are there, after the one insert the service refused.
function assertThere(r, org, n) {
  assert.equal(r.ok, true, `${r.code}: ${r.message}`);
  assert.deepEqual([r.inserts.length, r.said.filter((l) => l.includes(' for contoso_log ')), [...r.records.contoso_log].sort()], [1, [NO_KEY_SAID(n), THERE_SAID(n)], ids(org)]);
  assert.deepEqual(r.records.contoso_log, r.inserts[0].map((row) => row.contoso_logid), 'each row by the id it was to have');
  assert.ok(r.log.some((l) => l.includes(`${n} record(s) -> contoso_log (already there: another build added them)`)), r.log.join('\n'));
}
// One that lost to other rows, or to rows that are not all there, or could not be read again (`saw`: what it found): its rows are left out.
const STATED_IDS = 'the ids the spec states for its sample rows do not show whose rows are there';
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
    + `A build binds rows only to sample rows it knows to be this spec's and all there, so no sample row of ${of} was added. Another build may still be adding them: let it finish, then run the same command again. If it stops here too, or leaves these rows out while some are missing: ${TO_HAVE_ALL} Or run it without --sample-data to leave the tables as they are.`);
}
const LEFT_STEP = (n) => `${n} record(s) -> contoso_log (left out: the table already has sample rows another build added, and this build cannot tell whether these rows are there)`;
// A build that found the table filled by another insert: healthy, told, with no row and no id of its own, after the one insert the service refused.
function assertLeftOut(r, n) {
  assert.equal(r.ok, true, `${r.code}: ${r.message}`);
  assert.deepEqual([r.inserts.length, r.said, r.records.contoso_log], [1, [NO_KEY_SAID(n), LEFT_SAID(n)], undefined]);
  assert.ok(r.log.some((l) => l.includes(LEFT_STEP(n))), r.log.join('\n'));
}
const anchorOf = (r) => r.inserts[0][0].contoso_logid;

test('two builds at once each get their own warnings, whichever ends first, and standard error is as it was afterwards', LIMIT, async () => {
  const before = process.stderr.write;
  const [first, second] = [createLifecycleOrg(), createLifecycleOrg()];
  let endFirst, startSecond;
  const [firstEnded, secondIn] = [new Promise((resolve) => { endFirst = resolve; }), new Promise((resolve) => { startSecond = resolve; })];
  let other = null;
  const one = await maker(first)(spec(NO_KEY), async (req) => {
    if (isInsert(req)) { other = maker(second)(spec([...NO_KEY, NO_KEY[0]]), async (r) => { if (r.method === 'GET') { startSecond(); await firstEnded; } return null; }); await secondIn; }
    return null;
  });
  endFirst();
  const two = await other;
  assert.deepEqual([one.said, two.said], [[NO_KEY_SAID(2)], [NO_KEY_SAID(3)]]);
  assert.equal(process.stderr.write, before);
});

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
    assert.ok(mine.log.some((l) => (whole ? /3 record\(s\) -> contoso_entry \(left out: the table already has 3 rows/ : /\u2713 3 record\(s\) -> contoso_entry/).test(l)), mine.log.join('\n'));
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
  const read = async (pages, wanted) => { const { asked, provision } = over(pages); const { there, why } = await rowsThere(provision, { set: 'rows', column: 'id', ids: wanted }); return { ...(there ? { there } : { why }), asked }; };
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

test('rows that all state their own ids are sent as they are, and a build that lost to the same rows counts them by those ids', LIMIT, async () => {
  const rows = NO_KEY.map((row, i) => ({ ...row, contoso_logid: [OWN, OTHER][i] }));
  const org = createLifecycleOrg();
  const r = await maker(org)(spec(rows));
  assert.deepEqual([r.ok, r.inserts[0].map((row) => row.contoso_logid), r.records.contoso_log, r.said], [true, [OWN, OTHER], [OWN, OTHER], [OWN_IDS_SAID(2)]], r.message);
  assert.match(r.told, /\. A later build does not look for sample rows by such ids, and adds these only while the table is empty\. Give every row a unique contoso_name, or /);
  const lost = await lose({ rows, theirs: (at, req) => at.request(req) });
  assert.deepEqual([lost.r.ok, lost.r.inserts.length, lost.r.said, lost.r.records.contoso_log, notes(lost.org)], [true, 1, [OWN_IDS_SAID(2), STATED_SAID(2)], [OWN, OTHER], ['first', 'second']], lost.r.message);
  assert.match(lost.r.told, /Their values were not compared\./);
  assert.equal(lost.org.find('appmodules', () => true).length, 1, 'the later steps ran');
  // Only one of them is there: what was found is said, and nothing is added.
  const some = await lose({ rows, theirs: async (at, req) => { await at.request(req); await drop(at, 'second'); } });
  assertGoesOn(some.r, some.org, 2, FOUND(1, 2, [1]));
  // A later build, with nothing bound to them, then with a child row whose own rows are there, and with one still to be added.
  const later = await maker(org)(spec(rows));
  assert.deepEqual([later.ok, later.said[0]], [true, `WARNING: the 2 sample row(s) for contoso_log were left out: the table already has 2 rows`]);
  assert.ok(later.log.some((l) => l.includes(`2 record(s) -> contoso_log (left out: the table already has 2 rows, and this build cannot tell whether these rows are there)`)), later.log.join('\n'));
  // A part after the first that is refused: the earlier part's row is there, and no build looks for it by its id.
  let waves = 0;
  const cut = await maker(createLifecycleOrg())(spec([rows[0], { ...rows[1], ...below('first') }]), (req) => (isInsert(req) && (waves += 1) === 2 ? refusal(400, '0x80044331') : null));
  assert.match(cut.message, /are in the contoso_log table, and a re-run does not look for rows by the ids they state, so the build stops here\. The next build with --sample-data adds sample rows that state their own ids only to a table that is empty, /);
  // Its rows cannot be counted.
  const unread = await maker(org)(spec(rows), (req) => (isCount(req) ? refusal(404, '0x80060888') : null));
  assert.deepEqual([unread.code, /contoso_log already has rows \(.+\)\. Its sample rows are added only while it is empty\. /.test(unread.message)], ['SAMPLE_DATA_STATE_UNREAD', true], unread.message);
});

// The parents' insert ran and its answer was lost: every later build finds a table with rows, and child rows still to be added below them.
const KNOWN_SAID = (n) => `WARNING: the ${n} sample row(s) for contoso_log are there already, each under the id a build of this spec gives it, so they count as added`;
const isIdRead = (g) => g.startsWith('/contoso_logs?$select=contoso_logid&$filter=');
async function answerLost(rows, entries, after = async () => {}) {
  const org = createLifecycleOrg();
  const build = maker(org);
  const lost = await build(spec(rows, { entries }), async (req) => { if (!isInsert(req)) return null; await org.request(req); return RESET; });
  assert.deepEqual([lost.ok, lost.code, rowsOf(org).length, org.find('contoso_entrys', () => true).length], [false, 'SAMPLE_DATA_OUTCOME_UNKNOWN', rows.length, 0]);
  await after(org);
  return { org, build, s: spec(rows, { entries }) };
}
const plain = async (org, row) => assert.equal((await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/contoso_logs`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(row) })).statusCode, 204);

// The stop after a lost answer, and what the same command does next: what the words say of that run is what it is seen to do.
const LOST = ({ of = 'contoso_log', n, known = false, bound = '', done = '', named = '' }) => `sample-data failed: The insert of ${n} sample row(s) for ${of} got no answer that says whether it ran (the connection was reset), so some or all of them may already be in the ${of} table. It was not sent again. `
  + `Run the same command again first. If the ${of} table is empty then, that build adds its ${n} sample row(s)${bound}. `
  + (known ? `If all ${n} are there, it leaves them as they are, and finds them by the ids they were sent with where rows of another table still have to be added below them. If only some of them are there, or only other rows, it adds none to ${of}`
    : 'If the table has rows, it adds none to it, since it cannot tell whether they are this spec\'s')
  + `, and stops if rows still to be added bind to them. ${done}Remove rows only if that build stops because of them, or leaves out rows you need: then remove the sample rows of the table it names, if nobody needs them, and run the command once more. `
  + 'A row of another table that refers to a removed one loses that link, or keeps it from being removed.' + named;
test('after a lost answer the maker is told to run the same command again, and that run does what was said, whichever rows are there', LIMIT, async () => {
  const child = [{ contoso_note: 'c', ...below('first') }];
  const ENTRIES = /^\/contoso_entrys\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;
  const STOPS = 'SAMPLE_DATA_PARENT_NOT_ADDED';
  const own = { bound: ', unless it cannot tell whether the sample rows of contoso_log that they bind to are this spec\'s: then it stops', done: 'The rows this build already added to contoso_log stay as they are. ', of: 'contoso_entry' };
  // [what, the rows, those below them, what became of the insert, the words, the next build: its code, the rows and the child rows there]
  for (const [what, rows, entries, became, words, code, held, children] of [
    ['all there', NO_KEY, child, 'ran', { n: 2, known: true }, null, 2, 1],
    ['none there', NO_KEY, child, 'did not', { n: 2, known: true }, null, 2, 1],
    ['some there, and nothing binds to them', NO_KEY, undefined, 'one is gone', { n: 2, known: true }, null, 1, 0],
    ['some there, and a child row binds to them', NO_KEY, child, 'one is gone', { n: 2, known: true }, STOPS, 1, 0],
    ['a single row, there', [NO_KEY[0]], child, 'ran', { n: 1 }, STOPS, 1, 0],
    ['rows that state their own ids, there', withIds(OWN, OTHER), child, 'ran', { n: 2 }, STOPS, 2, 0],
    ['rows that state their own ids, not there', withIds(OWN, OTHER), child, 'did not', { n: 2 }, null, 2, 1],
    ['child rows below two rows', NO_KEY, CHILDREN, 'did not', { n: 3, known: true, ...own, named: ' The rows of this insert are named \'C3\' and 2 more.' }, null, 2, 3],
    ['child rows below a single row', [NO_KEY[0]], [child[0], child[0]], 'did not', { n: 2, known: true, ...own }, STOPS, 1, 0],
  ]) {
    const org = createLifecycleOrg();
    const build = maker(org);
    const s = spec(rows, { entries });
    const stopped = await build(s, async (req) => {
      if (words.of ? !ENTRIES.test(pathOf(req)) : !isInsert(req)) return null;
      if (became !== 'did not') await org.request(req);
      return RESET;
    });
    assert.deepEqual([stopped.code, stopped.message], ['SAMPLE_DATA_OUTCOME_UNKNOWN', LOST(words)], what);
    if (became === 'one is gone') await drop(org, 'second');
    const next = await build(s);
    assert.deepEqual([next.ok, next.code, rowsOf(org).length, org.find('contoso_entrys', () => true).length], [code === null, code, held, children], `${what}: ${next.message}`);
    if (code === null) continue;
    // Only now are rows removed: those of the table the stop names.
    assert.match(next.message, /they bind to sample rows of contoso_log that are not added/, what);
    for (const row of rowsOf(org)) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${row.contoso_logid})`, headers: {} });
    const last = await build(s);
    assert.deepEqual([last.ok, rowsOf(org).length, org.find('contoso_entrys', () => true).length], [true, rows.length, entries.length], `${what}: ${last.message}`);
  }
});

test('parents whose insert ran although its answer was lost are known by their ids to the next build, which adds the child rows below them, after one read more', LIMIT, async () => {
  const keyed = CHILDREN.map((row, i) => ({ ...row, contoso_name: `E${i}` }));
  // Rows of the maker's own beside them, and an edit since, change nothing.
  const edited = async (org) => {
    await plain(org, { contoso_note: 'own' });
    const [row] = org.find('contoso_logs', (d) => d.contoso_note === 'first');
    assert.equal((await org.request({ method: 'PATCH', url: `${org.origin}/api/data/v9.2/contoso_logs(${row.contoso_logid})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_name: 'Renamed' }) })).statusCode, 204);
  };
  for (const [what, entries] of [['child rows without a key', CHILDREN], ['child rows with one', keyed]]) {
    const { org, build, s } = await answerLost(NO_KEY, entries, edited);
    const r = await build(s);
    assert.deepEqual([r.ok, r.inserts.length, notes(org), childrenOf(org)], [true, 0, ['first', 'own', 'second'], BOUND], `${what}: ${r.code} ${r.message}`);
    assert.equal(r.said[0], KNOWN_SAID(2), what);
    assert.ok(r.log.some((l) => l.includes('2 record(s) -> contoso_log (already there: a build of this spec added them)')), r.log.join('\n'));
    assert.deepEqual([r.gets.filter(isIdRead).length, r.gets.filter((g) => g.startsWith('/contoso_logs')).length], [1, 2], `${what}: the look at the table, and its ids`);
    assert.deepEqual(r.records.contoso_log.map((id) => rowsOf(org).find((row) => row.contoso_logid === id).contoso_note), ['first', 'second']);
    // Nothing is missing now: no id is read, and the table is left as any that has rows.
    const again = await build(s);
    assert.deepEqual([again.ok, again.inserts.length, again.gets.filter(isIdRead).length, again.said[0].includes('were left out: the table already has 3 rows')], [true, 0, 0, true], `${what}: ${again.message}`);
  }
});

// Child rows found by their names, below parents without a key: their insert is lost and commits after the next build looked them up, before or after its own insert.
const isEntryInsert = (req) => req.method === 'POST' && /^\/contoso_entrys\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/.test(pathOf(req));
const NAMED = CHILDREN.map((row, i) => ({ ...row, contoso_name: `E${i}` }));
async function childHeld(entries, prepare = () => {}, isHeld = isEntryInsert) {
  const org = createLifecycleOrg();
  const build = maker(org);
  await build(spec(null));
  prepare(org);
  const s = spec(NO_KEY, { entries });
  let held = null;
  const lost = await build(s, (req) => { if (!isHeld(req)) return null; held = req; return RESET; });
  assert.deepEqual([lost.code, notes(org)], ['SAMPLE_DATA_OUTCOME_UNKNOWN', ['first', 'second']], lost.message);
  const late = () => { const req = held; held = null; return req && org.request(req); };
  return { org, build, s, late, children: () => org.find('contoso_entrys', () => true) };
}
for (const commitFirst of [true, false]) {
  test(`child rows found by name below parents without a key are added once although their first insert commits ${commitFirst ? 'before' : 'after'} the next build's own`, LIMIT, async () => {
    for (const entry of ['the build', 'data.add', 'provision-entities']) {
      const { org, build, s, late, children } = await childHeld(NAMED);
      let answered = null;
      const on = async (req) => {
        if (!isEntryInsert(req)) return null;
        if (commitFirst) { answered = await late(); return null; }
        const own = await org.request(req);
        answered = await late();
        return own;
      };
      const r = entry === 'the build' ? await build(s, on) : await through(entry, org, s, on);
      assert.equal(children().length, 3, `${entry}: ${r.message}`);
      assert.deepEqual([r.ok, childrenOf(org), answered.statusCode], [true, BOUND, commitFirst ? 200 : 412], `${entry}: ${r.message}`);
      if (commitFirst && entry === 'the build') {
        assert.ok(r.said.includes(THERE_SAID(3, 'contoso_entry')), r.said.join('\n'));
        assert.deepEqual(r.records.contoso_entry.map((id) => children().find((c) => c.contoso_entryid === id).contoso_name), ['E0', 'E1', 'E2']);
      }
      const again = await build(s);
      assert.deepEqual([again.ok, children().length], [true, 3], again.message);
    }
  });
}

test('child rows whose insert was refused and that are not all found stop the build, which says so; run again it adds what is missing, and a renamed row is never added twice', LIMIT, async () => {
  // The spec has one more child row since: the late insert holds the others.
  const { org, build, late, children } = await childHeld(NAMED.slice(0, 2));
  const more = spec(NO_KEY, { entries: NAMED });
  const r = await build(more, async (req) => { if (isEntryInsert(req)) await late(); return null; });
  assert.deepEqual([r.ok, r.code, children().length], [false, 'SAMPLE_DATA_ROWS_NOT_THERE', 2], r.message);
  assert.match(r.message, /^sample-data failed: Dataverse refused the 3 sample row\(s\) this build sent for contoso_entry as duplicates of rows that are there, and added none of them\. 2 of them are there now\. Not found: 'E2'\. Run the same command again: it adds the rows that are not there\. If it stops here again, this account may not be shown a row that is there: /);
  assert.deepEqual([(await build(more)).ok, childrenOf(org)], [true, BOUND]);
  // Renamed by a maker: it still has the id, so the service refuses another one.
  const [row] = org.find('contoso_entrys', (d) => d.contoso_name === 'E0');
  assert.equal((await org.request({ method: 'PATCH', url: `${org.origin}/api/data/v9.2/contoso_entrys(${row.contoso_entryid})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_name: 'Mine' }) })).statusCode, 204);
  const renamed = await build(more);
  assert.deepEqual([renamed.ok, children().length, renamed.said.at(-1)], [true, 3, "WARNING: sample row(s) for contoso_entry are there already with another contoso_name: 'E0' is now 'Mine'"], renamed.message);
});

test('child rows of a table that is not Standard have no id to be refused by, so the build stops as it does at parents it does not know', LIMIT, async () => {
  for (const [what, entries] of [['found by name', NAMED], ['without a key', CHILDREN]]) {
    const { build, s, late, children } = await childHeld(entries, (org) => { org.metadata.tables.get('contoso_entry').TableType = 'Elastic'; });
    const r = await build(s, async (req) => { if (isEntryInsert(req)) await late(); return null; });
    assert.deepEqual([r.ok, r.code, children().length], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED', 0], `${what}: ${r.message}`);
    await late();
    assert.deepEqual([(await build(s)).ok, children().length], [true, 3], what);
  }
});

test('rows with a key further below keyless ones, and a later part of rows that refer to one another, are added once too', LIMIT, async () => {
  const up = (name) => ({ entity: 'contoso_entry', match: { contoso_name: name } });
  const whole = (s, entries, subs) => ({ ...s, entities: [...s.entities, table('contoso_sub', 'Sub')],
    relationships: [...s.relationships, lookup('contoso_entry', 'contoso_entry', 'contoso_up'), lookup('contoso_entry', 'contoso_sub', 'contoso_entryref')], sampleData: { contoso_log: NO_KEY, contoso_entry: entries, ...(subs ? { contoso_sub: subs } : {}) } });
  const first = below('first');
  const cases = [
    // The second part's insert: a row below the first part's.
    ['a later part', whole(spec(null), [{ contoso_name: 'E0', ...first }, { contoso_name: 'E1', $parents: [first.$parent, up('E0')] }]), (req) => isEntryInsert(req) && targets(req)[0].contoso_name === 'E1', null, 'contoso_entrys'],
    // One row of the table between was removed, so the next build adds it again and goes on to the rows below.
    ['a table further below', whole(spec(null), [{ contoso_name: 'E0', ...first }, { contoso_name: 'E1', ...first }], [{ contoso_name: 'S0', $parent: up('E0') }]), (req) => /^\/contoso_subs\/.*CreateMultiple$/.test(pathOf(req)), 'E1', 'contoso_subs'],
  ];
  for (const [what, s, isHeld, removed, set] of cases) {
    const org = createLifecycleOrg();
    const build = maker(org);
    let held = null;
    const lost = await build(s, (req) => { if (held || !isHeld(req)) return null; held = req; return RESET; });
    assert.equal(lost.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', `${what}: ${lost.message}`);
    if (removed) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_entrys(${org.find('contoso_entrys', (d) => d.contoso_name === removed)[0].contoso_entryid})`, headers: {} });
    let landed = null;
    const r = await build(s, async (req) => { if (isHeld(req)) landed = await org.request(held); return null; });
    assert.deepEqual([r.ok, landed && landed.statusCode, org.find('contoso_entrys', () => true).length, org.find(set, () => true).length], [true, 200, 2, set === 'contoso_subs' ? 1 : 2], `${what}: ${r.message}`);
    assert.equal((await build(s)).ok, true, what);
  }
});

// Tables below the keyless parents in a tree of their own: [name, table it is below, its rows, not Standard].
const tree = (...tables) => ({
  ...spec(NO_KEY), entities: [table('contoso_log', 'Log'), ...tables.map(([name]) => table(name, name.slice(8)))],
  relationships: tables.map(([name, above]) => lookup(above, name, `contoso_${above.slice(8)}ref`)), sampleData: { contoso_log: NO_KEY, ...Object.fromEntries(tables.map(([name, , rows]) => [name, rows])) },
});
const under = (above, rows) => rows.map((row) => ({ ...row, $parent: { entity: above, match: above === 'contoso_log' ? { contoso_note: 'first' } : { contoso_name: 'S0' } } }));
const TWO = [{ contoso_name: 'S0', contoso_note: 's0' }, { contoso_name: 'S1', contoso_note: 's1' }];
const insertInto = (set) => (req) => req.method === 'POST' && pathOf(req) === `/${set}/Microsoft.Dynamics.CRM.CreateMultiple`;
const noName = (rows) => rows.map(({ contoso_name: _name, ...row }) => row);
// Named rows two levels below rows without a key, and one of them renamed, or removed, by a maker.
function twoBelow() {
  const levels = (sides, frees, mores) => tree(['contoso_side', 'contoso_log', under('contoso_log', sides)], ['contoso_free', 'contoso_side', under('contoso_side', frees)], ...(mores ? [['contoso_more', 'contoso_free', under('contoso_free', mores)]] : []));
  const inFree = insertInto('contoso_frees'), names = (org) => org.find('contoso_frees', () => true).map((d) => d.contoso_name).sort();
  const idOf = (org, name) => org.find('contoso_frees', (d) => d.contoso_name === name)[0].contoso_freeid;
  const change = async (org, method, name, body) => assert.equal((await org.request({ method, url: `${org.origin}/api/data/v9.2/contoso_frees(${idOf(org, name)})`, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).statusCode, 204);
  const world = async (s = levels(TWO, TWO)) => { const org = createLifecycleOrg(), build = maker(org); assert.equal((await build(s)).ok, true); return { org, build }; };
  const counted = (build, s, on = () => null) => { const sent = []; return build(s, (req) => { if (inFree(req)) sent.push(targets(req).map((row) => row.contoso_name)); return on(req); }).then((r) => ({ ...r, sent })); };
  return { levels, inFree, names, idOf, change, world, counted };
}
test('a sample row a maker renamed, further below rows without a key, is still that row: the build goes on, adds nothing twice, binds new rows to it and says its name', LIMIT, async () => {
  const { levels, inFree, names, idOf, change, world, counted } = twoBelow();
  const SAYS = "WARNING: sample row(s) for contoso_free are there already with another contoso_name: 'S0' is now 'Mine'. They count as added and were left as they are; sample rows that refer to them are linked to them.\n";
  for (const [what, answer] of [['as an id that is there', () => null], ['as a SQL error', (req) => (inFree(req) ? SQL(2627) : null)]]) {
    const { org, build } = await world();
    const old = idOf(org, 'S0');
    await change(org, 'PATCH', 'S0', { contoso_name: 'Mine' });
    const r = await counted(build, levels(TWO, TWO, [{ contoso_name: 'M0' }]), answer);
    assert.deepEqual([r.ok, r.sent, names(org), r.told], [true, [['S0']], ['Mine', 'S1'], SAYS], `${what}: ${r.message}`);
    assert.ok(Object.values(org.find('contoso_mores', () => true)[0]).includes(old), what);
    assert.ok(r.log.some((l) => l.includes('contoso_free (exists')), 'the refused insert is no row added');
  }
  // A row of the spec that is not there goes in without the renamed one.
  const more = await world();
  await change(more.org, 'PATCH', 'S0', { contoso_name: 'Mine' });
  const S2 = { contoso_name: 'S2', contoso_note: 's2' };
  for (const sent of [[['S0', 'S2'], ['S2']], [['S0']]]) {
    const r = await counted(more.build, levels(TWO, [...TWO, S2]));
    assert.deepEqual([r.ok, r.sent, names(more.org)], [true, sent, ['Mine', 'S1', 'S2']], r.message);
  }
});

test('a renamed sample row that has another sample row\'s name now, or that this account is not shown, stops the build with words that help; two names swapped are two rows', LIMIT, async () => {
  const { levels, names, change, world, counted } = twoBelow();
  // Its new name is another sample row's: one row would stand for two, so the build stops and says which; what it says helps.
  const other = await world();
  await change(other.org, 'DELETE', 'S1');
  await change(other.org, 'PATCH', 'S0', { contoso_name: 'S1' });
  const stop = await counted(other.build, levels(TWO, TWO));
  assert.deepEqual([stop.code, names(other.org)], ['SAMPLE_DATA_ROWS_NOT_THERE', ['S1']], stop.message);
  assert.equal(stop.message, "sample-data failed: Dataverse refused the 1 sample row(s) this build sent for contoso_free as duplicates of rows that are there, and added none of them. The row a build added for 'S0' now has the contoso_name 'S1', which is another sample row's. The same command again stops here too: "
    + 'give that row its contoso_name back, or give the sample row \'S1\' another contoso_name in the App Spec. Or run the command without --sample-data.');
  assert.deepEqual([(await counted(other.build, levels(TWO, [TWO[0], { ...TWO[1], contoso_name: 'S9' }]))).ok, other.org.find('contoso_frees', () => true).map((d) => [d.contoso_name, d.contoso_note]).sort()], [true, [['S1', 's0'], ['S9', 's1']]], 'each row once, the right one added');
  // Two names swapped are two rows found by their names: nothing is sent.
  const swapped = await world();
  await change(swapped.org, 'PATCH', 'S0', { contoso_name: 'T' });
  await change(swapped.org, 'PATCH', 'S1', { contoso_name: 'S0' });
  await change(swapped.org, 'PATCH', 'T', { contoso_name: 'S1' });
  const same = await counted(swapped.build, levels(TWO, TWO));
  assert.deepEqual([same.ok, same.sent, names(swapped.org)], [true, [], ['S0', 'S1']], same.message);
  // A row under the id that is not shown stays a stop, and a read that fails is one to run again.
  const isById = (req) => req.method === 'GET' && /^\/contoso_frees\?.*\$filter=contoso_freeid eq /.test(pathOf(req));
  for (const [answer, code] of [[json(200, { value: [] }), 'SAMPLE_DATA_ROWS_NOT_THERE'], [refusal(400, '0x80040216'), 'SAMPLE_DATA_STATE_UNREAD']]) {
    const hidden = await world();
    await change(hidden.org, 'PATCH', 'S0', { contoso_name: 'Mine' });
    const r = await counted(hidden.build, levels(TWO, TWO), (req) => (isById(req) ? answer : null));
    assert.deepEqual([r.code, names(hidden.org)], [code, ['Mine', 'S1']], r.message);
    if (code === 'SAMPLE_DATA_ROWS_NOT_THERE') assert.match(r.message, /refused the 1 sample row\(s\) this build sent for contoso_free .* Not found: 'S0'\. Run the same command again: it adds the rows that are not there\. If it stops here again, this account may not be shown a row that is there: run it with an account that reads every row of contoso_free, or without --sample-data\./);
    assert.deepEqual([(await counted(hidden.build, levels(TWO, TWO))).ok, names(hidden.org)], [true, ['Mine', 'S1']], 'an account that reads every row ends well');
  }
});

test('where sample rows without a key are in the table, or may be, no message leads to a second copy: it says what adds nothing first, and a key only after the rows are removed', LIMIT, async () => {
  const CHILD = { contoso_name: 'C1', ...below('first') }, KEY = /unique contoso_name|alternate key/;
  // A build of an earlier version that ended after the parents: they have no ids a later one knows.
  const org = createLifecycleOrg(), build = maker(org), s = spec(NO_KEY, { entries: [CHILD] });
  await build(spec(null));
  for (const row of NO_KEY) await plain(org, row);
  const stop = await build(s);
  assert.equal(stop.code, 'SAMPLE_DATA_PARENT_NOT_ADDED');
  assert.doesNotMatch(stop.message, KEY);
  assert.ok(stop.message.endsWith(` Nothing was written. Run it without --sample-data to leave the tables as they are. ${TO_HAVE_ALL}`), stop.message);
  // The same rows with nothing below them are left out, and that warning gives a key only with the words for the rows that are there.
  const left = await build(spec(NO_KEY));
  assert.equal(left.ok, true, left.message);
  assert.ok(left.told.endsWith(' If all of them are there, nothing has to be done. If some are missing, a later build does not add them either. To have all of them there, and found by later builds: First remove the rows that are in the table, if nobody needs them (while they are there, all of them are added a second time); then give every row a unique contoso_name, '
    + 'or declare a single-column alternate key on a text column and give every row a unique value in it.\n'), left.told);
  // What the stop says to do: one copy of each row, and the child.
  for (const row of rowsOf(org)) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${row.contoso_logid})`, headers: {} });
  const done = await build(s);
  assert.deepEqual([done.ok, notes(org), org.find('contoso_entrys', () => true).length], [true, ['first', 'second'], 1], done.message);
  // Rows this account is not shown: another build, or an account that is shown them, comes before all that.
  const hidden = createLifecycleOrg(), other = maker(hidden);
  await other(spec(null));
  const unsure = await other(s, async (req) => { if (isInsert(req)) { await hidden.request(req); return null; } return unseen(req); });
  assert.equal(unsure.code, 'SAMPLE_DATA_PARENT_NOT_ADDED', unsure.message);
  assert.doesNotMatch(unsure.message, KEY);
  assert.match(unsure.message, /If another build is adding them, let it finish, then run the same command again\. This account may not read every row of contoso_log: run it with one that may\. That build adds the rows of contoso_entry if it can tell that the rows of contoso_log are this spec's and all there, and else it stops too\. Run it without --sample-data to leave the tables as they are\. To have all of them added, contoso_log has to be empty first: remove its rows, if nobody needs them, with an account that reads every row, and/);
  // An account that reads every row, as it says: this spec's rows are known, and somebody else's are not.
  const known = await other(s);
  assert.deepEqual([known.ok, notes(hidden), hidden.find('contoso_entrys', () => true).length], [true, ['first', 'second'], 1], known.message);
  assert.equal(stop.code, 'SAMPLE_DATA_PARENT_NOT_ADDED', 'the build above, which reads every row, could not tell');
});

// What an account is told that is not shown the rows, followed to the letter: the rows are there once, or the build says that some may be missing.
test('the messages about rows an account is not shown, or that are not all there, are so when they are followed', LIMIT, async () => {
  const HIDDEN = refusal(403, '0x80048306'), MISSING = refusal(404, '0x80040217'), SEVERAL = [{ contoso_note: 'first' }, { contoso_note: 'second', ...below('first') }];
  const MAY_MISS = "If all of them are there, nothing has to be done. If some are missing, a later build does not add them either. To have all of them there, and found by later builds: ";
  const asHidden = (org, before = async () => {}) => { let sent = false; return async (req) => {
    if (isInsert(req)) { if (!sent) { sent = true; await before(req); } return null; }
    return isAnchorRead(req) ? ((await org.request(req)).statusCode === 200 ? HIDDEN : MISSING) : unseen(req);
  }; };
  const empty = async (org) => { for (const row of rowsOf(org)) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${row.contoso_logid})`, headers: {} }); };
  const named = (rows) => rows.map((row, i) => ({ contoso_name: `N${i}`, ...row }));
  const world = async () => { const org = createLifecycleOrg(), build = maker(org); assert.equal((await build(spec(null))).ok, true); return { org, build }; };
  // Left out: "look in the table with one that may". A build of that account cannot tell either, and the message does not say that it can.
  const left = await world();
  const told = await left.build(spec(NO_KEY), asHidden(left.org, (req) => left.org.request(req)));
  assert.equal(told.ok, true, told.message);
  assert.ok(told.told.includes(`. This account may not read every row of contoso_log: look in the table with one that may. ${MAY_MISS}First remove the rows that are in the table, if nobody needs them, with an account that reads every row (while they are there`), told.told);
  const reads = await left.build(spec(NO_KEY));
  assert.deepEqual([reads.ok, notes(left.org), reads.told.includes(`the table already has 2 rows. This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. ${MAY_MISS}First remove`)], [true, ['first', 'second'], true], reads.told);
  await empty(left.org);
  for (let again = 0; again < 2; again += 1) assert.deepEqual([(await left.build(spec(named(NO_KEY)))).ok, notes(left.org)], [true, ['first', 'second']]);
  // The stop where a part is not shown to be there: the same again, then look; then what it says for each of the two findings.
  const part = await world();
  const stop = await part.build(spec(SEVERAL), asHidden(part.org, (req) => part.org.request(req)));
  assert.ok(stop.message.endsWith(' Another build may still be adding them: let it finish, then run the same command again. If it stops here again, look with an account that reads every row whether all sample rows of contoso_log are there. If they are, run the same command with that account: it leaves them as they are and goes on. '
    + `If some are missing, no build adds them while the table has rows. ${TO_HAVE_ALL.replace('if nobody needs them,', 'if nobody needs them, with an account that reads every row,')} Or run it without --sample-data to leave the tables as they are.`), stop.message);
  assert.equal((await part.build(spec(SEVERAL), asHidden(part.org))).code, 'SAMPLE_DATA_ROWS_NOT_THERE');
  const some = await part.build(spec(SEVERAL));
  assert.deepEqual([some.ok, notes(part.org), some.told.includes(`the table already has 1 row. This build cannot tell`), some.told.includes(MAY_MISS)], [true, ['first'], true, true], some.told);
  await empty(part.org);
  assert.deepEqual([(await part.build(spec(SEVERAL))).ok, notes(part.org)], [true, ['first', 'second']]);
  const all = await part.build(spec(SEVERAL));
  assert.deepEqual([all.ok, notes(part.org)], [true, ['first', 'second']], 'all there: left as they are');
  // The stop where the part that is missing is seen: run again, the build leaves the rows out, and the message says what then.
  const seen = await world();
  let raced = false;
  const first = await seen.build(spec(SEVERAL), async (req) => { if (isInsert(req) && !raced) { raced = true; await seen.org.request(req); } return null; });
  assertStops(first, 'contoso_log', `${SHARED} ${notFound([1])}`);
  const next = await seen.build(spec(SEVERAL));
  assert.deepEqual([next.ok, notes(seen.org), next.told.includes(MAY_MISS)], [true, ['first'], true], next.told);
  await empty(seen.org);
  assert.deepEqual([(await seen.build(spec(SEVERAL))).ok, notes(seen.org)], [true, ['first', 'second']]);
});

test('rows of a table that is not Standard are never sent a second time below parents known by any other way: a table beside it, one between, a refused insert, an earlier attempt', LIMIT, async () => {
  const inFree = insertInto('contoso_frees'), free = (org) => org.find('contoso_frees', () => true).length;
  const world = async (s) => {
    const org = createLifecycleOrg(), attempts = [], build = maker(org, { attempt: (ms) => attempts.push(ms) });
    await build({ ...s, sampleData: undefined });
    org.metadata.tables.get('contoso_free').TableType = 'Elastic';
    return { org, build, attempts };
  };
  const stopped = (r, org, what) => {
    assert.deepEqual([r.ok, r.code, free(org)], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED', 0], `${what}: ${r.message}`);
    assert.match(r.message, /sample rows of contoso_free have to be added, below sample rows of contoso_\w+ that an earlier or another build added/, what);
  };
  for (const [what, rows] of [['found by name', TWO], ['without a key', noName(TWO)]]) {
    for (const [where, s, less = 'contoso_side'] of [['beside', tree(['contoso_side', 'contoso_log', under('contoso_log', TWO)], ['contoso_free', 'contoso_log', under('contoso_log', rows)])],
      ['between', tree(['contoso_side', 'contoso_log', under('contoso_log', TWO)], ['contoso_free', 'contoso_side', under('contoso_side', rows)])],
      ['beside, after it', tree(['contoso_side', 'contoso_log', under('contoso_log', TWO)], ['contoso_free', 'contoso_side', under('contoso_side', rows)], ['contoso_more', 'contoso_log', under('contoso_log', TWO)]), 'contoso_more']]) {
      const label = `${what}, ${where}`;
      const { org, build } = await world(s);
      let held = null;
      const lost = await build(s, (req) => { if (!inFree(req)) return null; held = req; return RESET; });
      assert.equal(lost.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', lost.message);
      if (less === 'contoso_more') await build({ ...s, sampleData: { contoso_log: NO_KEY, contoso_more: s.sampleData.contoso_more } }); // the held build stopped ahead of it
      const gone = org.find(`${less}s`, (d) => d.contoso_name === 'S1')[0];
      if (gone) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/${less}s(${gone[`${less}id`]})`, headers: {} });
      let sent = 0;
      const r = await build(s, async (req) => { if (inFree(req)) { sent += 1; await org.request(held); } return null; });
      assert.equal(sent, 0, `${label}: ${r.message}`);
      stopped(r, org, label);
      // It has landed: every row is there, so nothing of the table is to be added and the build goes through.
      await org.request(held);
      const again = await build(s);
      assert.deepEqual([again.ok, free(org), org.find('contoso_sides', () => true).length], [true, 2, 2], `${label}: ${again.message}`);
    }
  }
  // The parents' own insert was refused as another build's, or that of the table between was.
  for (const [what, first] of [['the parents', isInsert], ['the table between', insertInto('contoso_sides')]]) {
    const s = tree(['contoso_side', 'contoso_log', under('contoso_log', TWO)], ['contoso_free', 'contoso_side', under('contoso_side', TWO)]);
    const { org, build } = await world(s);
    let raced = false;
    stopped(await build(s, async (req) => { if (first(req) && !raced) { raced = true; await org.request(req); } return null; }), org, `${what} refused`);
  }
  // An attempt of this command that knew the parents and added the row between, and then stopped on a read its own retry gets over.
  const s = tree(['contoso_side', 'contoso_log', under('contoso_log', TWO)], ['contoso_free', 'contoso_side', under('contoso_side', noName(TWO))]);
  const { org, build, attempts } = await world(s);
  await build(s, (req) => (inFree(req) ? RESET : null));
  await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_sides(${org.find('contoso_sides', (d) => d.contoso_name === 'S1')[0].contoso_sideid})`, headers: {} });
  const sides = insertInto('contoso_sides');
  let between = false;
  const r = await build(s, (req) => { if (sides(req)) between = true; return between && !attempts.length && req.method === 'GET' && /contoso_free/.test(pathOf(req)) ? refusal(503, '0x80044151') : null; });
  assert.ok(attempts.length >= 1 && between, 'the command ran every phase again');
  stopped(r, org, 'an earlier attempt');
});

test('two keys have one id when they differ in letter case only, whichever column the rows are found by, and the ids are a contract between versions', async () => {
  const { MEASURED, KEPT_APART } = require('../helpers/measured-names.js');
  const { keyedRows } = require('../../../../../../plugins/model-apps/engine/features/tables/keyed-sample-rows.js');
  const rows = await keyedRows(null, { e: table('contoso_log', 'Log'), facts: new Map(), made: { id: 'contoso_logid', tableType: 'Standard', metadataId: OWN }, who: async () => ({ OrganizationId: OTHER }) });
  const idOf = (matchOn, value) => { const body = { [matchOn]: value }; rows.giveIds({ matchOn, records: [{ body }] }); return body.contoso_logid; };
  const [composed, apart] = KEPT_APART;
  for (const column of ['contoso_name', 'contoso_note']) {
    for (const [one, other, equal] of [...MEASURED.map(([a, b, same]) => [a, b, same && a.toLowerCase() === b.toLowerCase()]), KEPT_APART, [`Caf\u00e9 ${composed}`, `CAF\u00c9 ${composed}`, true], [`Caf\u00e9 ${composed}`, `Cafe ${composed}`, false],
      ['Caf\u00e9', 'Caf\u00e8', false], ['\u041c\u043e\u0439', '\u041c\u041e\u0418\u0306', true], [`${composed}${apart}`, `${apart}${composed}`, false]]) {
      assert.equal(idOf(column, one) === idOf(column, other), equal, `${column}: ${JSON.stringify(one)} and ${JSON.stringify(other)}`);
    }
  }
  assert.notEqual(idOf('contoso_name', 'a'), idOf('contoso_note', 'a'), 'a value of another column is another key');
  // Keys the fold takes nothing from but letter case, and one it takes an accent from.
  assert.deepEqual(['C one', 'ALPHA-1', '\u041c\u043e\u0439 \u0444\u0430\u0439\u043b', '\ud55c\uad6d', 'Caf\u00e9'].map((key) => idOf('contoso_name', key)),
    ['487879aa-5c42-8910-bb01-abfc0440b7c3', '94f390b9-a442-8eb6-b071-2eacfd9170fc', 'e7ca7737-9276-8cc6-9f9c-3e96dcd8ca52', '1f424102-d521-8f9b-8d44-b15f330ed710', 'e4b95a4d-1475-8e00-b449-72cc01fb3175']);
});

test('a key replaced by one Dataverse keeps apart is another row, and is added beside the first', LIMIT, async () => {
  const { KEPT_APART: [composed, apart] } = require('../helpers/measured-names.js');
  for (const column of ['contoso_name', 'contoso_note']) {
    const with_ = (key) => { const s = tree(['contoso_side', 'contoso_log', under('contoso_log', TWO)], ['contoso_free', 'contoso_side', under('contoso_side', [{ [column]: key }])]);
      if (column === 'contoso_note') s.entities[2].alternateKeys = [{ schemaName: 'contoso_freekey', displayName: 'Key', columns: ['contoso_note'] }]; return s; };
    const org = createLifecycleOrg(), build = maker(org);
    assert.equal((await build(with_(composed))).ok, true, column);
    const r = await build(with_(apart));
    assert.deepEqual([r.ok, org.find('contoso_frees', () => true).map((row) => row[column])], [true, [composed, apart]], `${column}: ${r.message}`);
    assert.equal((await build(with_(apart))).ok, true, column);
  }
});

// In a language that tells accents apart, a key that differs by one is another row: it takes no id of the other.
{
  const ACCENT = 'Caf\u00e9', side = (name) => ({ contoso_name: name, ...below('first') });
  const first = tree(['contoso_side', 'contoso_log', [side('Cafe')]]), second = tree(['contoso_side', 'contoso_log', [side(ACCENT)]], ['contoso_free', 'contoso_side', [{ contoso_name: 'G', $parent: { entity: 'contoso_side', match: { contoso_name: ACCENT } } }]]);
  for (const [what, renamed, emptied, hidden] of [['renamed', 'Zed', false, false], ['renamed, its parents removed', 'Zed', true, false], ['its parents removed', null, true, false], ['its parents removed, not shown', null, true, true]]) {
    test(`in a language that tells accents apart, a key that differs by one is added beside the other row. The other one: ${what}`, LIMIT, async () => {
      const org = createLifecycleOrg(), build = maker(org), sides = () => org.find('contoso_sides', () => true);
      assert.equal((await build({ ...first, entities: second.entities, relationships: second.relationships })).ok, true);
      const [{ contoso_sideid: old }] = sides();
      const send = async (method, at, body) => assert.equal((await org.request({ method, url: `${org.origin}/api/data/v9.2/${at}`, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).statusCode, 204);
      if (renamed) await send('PATCH', `contoso_sides(${old})`, { contoso_name: renamed });
      if (emptied) for (const row of rowsOf(org)) await send('DELETE', `contoso_logs(${row.contoso_logid})`);
      // There the lookup answers the rows with the very letters asked for.
      const strict = (req) => {
        const at = pathOf(req);
        if (req.method !== 'GET' || !/^\/contoso_sides\?.*\$filter=/.test(at)) return null;
        const keys = [...at.matchAll(/contoso_name eq '([^']*)'/g)].map(([, name]) => name.toLowerCase()), byId = [...at.matchAll(/contoso_sideid eq ([-0-9a-f]{36})/g)].map(([, id]) => id);
        return json(200, { value: sides().filter((row) => (keys.includes(row.contoso_name.toLowerCase()) || byId.includes(row.contoso_sideid)) && !(hidden && row.contoso_sideid === old)).map(({ contoso_sideid, contoso_name }) => ({ contoso_sideid, contoso_name })) });
      };
      for (const sent of [1, 0]) {
        const writes = [];
        const r = await build(second, (req) => { if (req.method === 'POST' && /^\/contoso_sides\//.test(pathOf(req))) writes.push(req); return strict(req); });
        assert.deepEqual([r.ok, writes.length, sides().map((row) => row.contoso_name).sort()], [true, sent, [renamed || 'Cafe', ACCENT].sort()], `${what}: ${r.message}`);
        assert.deepEqual(org.find('contoso_frees', () => true).map((row) => sides().find((s) => s.contoso_sideid === row._contoso_sideref_value).contoso_name), [ACCENT], what);
      }
    });
  }
}

test('child rows of a table whose kind cannot be read are not sent without their ids', LIMIT, async () => {
  const org = createLifecycleOrg();
  const build = maker(org);
  await build(spec(null));
  const isKind = (req) => req.method === 'GET' && /^\/EntityDefinitions\(LogicalName='contoso_entry'\)\?\$select=LogicalName,EntitySetName,PrimaryIdAttribute,TableType$/.test(pathOf(req));
  const s = spec(NO_KEY, { entries: NAMED });
  const r = await build(s, (req) => (isKind(req) ? refusal(403, '0x80040220') : null));
  assert.deepEqual([r.code, org.find('contoso_entrys', () => true).length], ['SAMPLE_DATA_STATE_UNREAD', 0], r.message);
  const after = await build(s);
  assert.deepEqual([after.ok, after.gets.filter((g) => isKind({ method: 'GET', url: `/v9.2${g}` })).length, childrenOf(org)], [true, 1, BOUND], after.message);
});

test('after a lost insert of child rows the next build leaves them out and says that it cannot tell whether they are there, with no request more', LIMIT, async () => {
  const org = createLifecycleOrg(), build = maker(org), s = spec(NO_KEY, { entries: CHILDREN });
  const lost = await build(s, async (req) => { if (!isEntryInsert(req)) return null; await org.request(req); return RESET; });
  assert.equal(lost.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', lost.message);
  const WARNED = 'WARNING: the 3 sample row(s) for contoso_entry were left out: the table already has';
  const reads = (r) => r.gets.filter((g) => g.startsWith('/contoso_entrys')).length;
  const all = await build(s);
  assert.deepEqual([all.ok, reads(all), all.told.startsWith(`${WARNED} 3 rows. This build cannot tell whether they are there already: sample rows without a key cannot be matched to rows that are there. `)], [true, 1, true], all.told);
  assert.ok(all.log.some((l) => l.includes('3 record(s) -> contoso_entry (left out: the table already has 3 rows, and this build cannot tell whether these rows are there)')), all.log.join('\n'));
});

test('parents that are not all this spec\'s by their ids are left as before, and stop the build at the child rows before it writes', LIMIT, async () => {
  const cases = [
    ['one was deleted', NO_KEY, 1, (org) => drop(org, 'second')],
    ['an earlier version\'s, with ids the service made', NO_KEY, 1, async (org) => { for (const note of ['first', 'second']) { await drop(org, note); await plain(org, { contoso_note: note }); } }],
    ['a single one, whose id does not say which spec it is from', [NO_KEY[0]], 0, async () => {}],
  ];
  for (const [what, rows, reads, after] of cases) {
    const entries = [{ contoso_note: 'c', ...below('first') }];
    const { org, build, s } = await answerLost(rows, entries, after);
    const r = await build(s);
    assert.deepEqual([r.ok, r.code, r.inserts.length, org.find('contoso_entrys', () => true).length, r.gets.filter(isIdRead).length], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED', 0, 0, reads], `${what}: ${r.message}`);
    assert.match(r.message, /contoso_log already has \d rows? and its sample rows have no key/, what);
  }
  // Ids that cannot be read say nothing either; a cancellation ends the run.
  const { build, s } = await answerLost(NO_KEY, CHILDREN);
  const r = await build(s, (req) => (req.method === 'GET' && isIdRead(pathOf(req)) ? refusal(403, '0x80040220') : null));
  assert.deepEqual([r.ok, r.code], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED']);
});

test('as many ids are asked for in one request as its address holds, and none after a part that is not all there', async () => {
  const wanted = Array.from({ length: 250 }, (_, i) => `${String(i).padStart(8, '0')}-0000-8000-8000-000000000001`);
  const read = async (held) => {
    const asked = [];
    const get = async (url) => { asked.push(url); return { status: 200, body: { value: held.filter((id) => decodeURIComponent(url).includes(`id eq ${id}`)).map((id) => ({ id })) } }; };
    const { there } = await rowsThere({ dataverse: { get } }, { set: 'rows', column: 'id', ids: wanted, among: true });
    return { asked, found: there.filter(Boolean).length };
  };
  const whole = await read(wanted);
  assert.deepEqual([whole.found, whole.asked.length > 1, whole.asked.every((url) => url.length < 9000)], [250, true, true]);
  assert.equal((await read(wanted.slice(1))).asked.length, 1);
});

// Rows somebody else put there under the ids this spec states, with values of their own.
const foreign = (...held) => async (org) => { for (const [contoso_logid, contoso_note] of held) await plain(org, { contoso_logid, contoso_note }); };
const withIds = (...held) => held.map((contoso_logid, i) => ({ contoso_note: ['first', 'second'][i], contoso_logid }));

test('a stated id is no proof that a build of this spec made the row: child rows are not bound to rows found by such ids alone', LIMIT, async () => {
  const child = [{ contoso_note: 'c', ...below('first') }];
  for (const [what, rows, held] of [
    ['two rows of somebody else\'s', withIds(OWN, OTHER), [[OWN, 'x'], [OTHER, 'y']]],
    ['a group of one row', withIds(OWN), [[OWN, 'x']]],
    ['two rows that state one id, and one row under it', withIds(OWN, OWN), [[OWN, 'x']]],
    ['the first row sent with the id every spec shares', [NO_KEY[0], { ...NO_KEY[1], contoso_logid: OTHER }], [[OWN, 'x'], [OTHER, 'y']]],
  ]) {
    for (const entry of ['the build', 'data.add', 'provision-entities']) {
      const org = createLifecycleOrg();
      await maker(org)(spec(null));
      await foreign(...held)(org);
      const s = spec(rows, { entries: child });
      const r = entry === 'the build' ? await maker(org)(s) : await through(entry, org, s, () => null);
      assert.deepEqual([r.ok === true, r.code, r.inserts.length, org.find('contoso_entrys', () => true).length, r.gets.filter(isIdRead).length], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED', 0, 0, 0], `${what}, ${entry}: ${r.message}`);
      const why = rows.every((row) => row.contoso_logid) ? `${STATED_IDS}, so no row is bound to them. ` : 'its sample rows have no key, so nothing says which row is the parent. ';
      assert.ok(r.message.includes(`contoso_log already has ${held.length} row${held.length === 1 ? '' : 's'} and ${why}`), `${what}, ${entry}: ${r.message}`);
    }
  }
});

test('ids of this spec in a table that is not Standard prove nothing: no such id was ever sent to one', LIMIT, async () => {
  const { org, build, s } = await answerLost(NO_KEY, CHILDREN, async (at) => { at.metadata.tables.get('contoso_log').TableType = 'Elastic'; });
  const r = await build(s);
  assert.deepEqual([r.ok, r.code, org.find('contoso_entrys', () => true).length, r.gets.filter(isIdRead).length], [false, 'SAMPLE_DATA_PARENT_NOT_ADDED', 0, 0], r.message);
});

test('one row under an id that two rows state is one of them, never both', () => {
  const rowIds = { ids: [OWN, OWN, OTHER], anchor: null, ofGroup: [2] };
  assert.deepEqual(groupThere({ there: [true, true, true] }, rowIds), { missing: [1], shared: false, all: false });
  assert.equal(groupThere({ there: [true, true] }, { ids: [OWN, OTHER], anchor: null, ofGroup: [1] }).all, true);
});

test('child rows still to be added are not bound to rows found only by ids the spec states: the build stops, and run again after the other one it goes through', LIMIT, async () => {
  const rows = withIds(OWN, OTHER);
  // Somebody else's rows under those ids, and this spec's own: nothing tells them apart.
  for (const theirs of [foreign([OWN, 'x'], [OTHER, 'y']), (at, req) => at.request(req)]) {
    const bound = await lose({ rows, entries: CHILDREN, theirs });
    assertStops(bound.r, 'contoso_entry', STATED_SAW);
    assert.deepEqual([bound.children(), bound.attempts], [[], []]);
  }
  // Two whole builds of one spec: the other one has its parents in when this one is refused, and goes on to its child rows afterwards.
  for (const entries of [CHILDREN, CHILDREN.map((row, i) => ({ ...row, contoso_name: `E${i}` }))]) {
    const org = createLifecycleOrg();
    const [one, two] = [maker(org), maker(org)];
    await one(spec(null));
    const s = spec(rows, { entries });
    let parentsIn, goOn, other = null;
    const reached = new Promise((resolve) => { parentsIn = resolve; });
    const held = new Promise((resolve) => { goOn = resolve; });
    const mine = await one(s, async (req) => {
      if (!isInsert(req) || other) return null;
      // Its own inserts go straight in; the first read of the child table after them waits until this build has ended.
      let inserted = false;
      other = two(s, async (r) => { if (isInsert(r)) { inserted = true; return null; } if (inserted && pathOf(r).startsWith('/contoso_entrys')) { parentsIn(); await held; } return null; });
      await reached;
      return null;
    });
    assertStops(mine, 'contoso_entry', STATED_SAW);
    goOn();
    const done = await other;
    assert.deepEqual([done.ok, childrenOf(org)], [true, BOUND], done.message);
    const again = await one(s);
    assert.deepEqual([again.ok, again.inserts.length, notes(org), childrenOf(org)], [true, 0, ['first', 'second'], BOUND], again.message);
    if (entries !== CHILDREN) assert.ok(again.told.endsWith('they bind to sample rows known only by the ids they state, which do not show whose rows are there.\n'), again.told);
  }
  // Rows of the table itself that are to go below the first ones: none is added while they are not there, and all count once they are.
  const family = [{ contoso_note: 'child', contoso_logid: OTHER, ...below('root') }, { contoso_note: 'root', contoso_logid: OWN }];
  const early = await lose({ rows: family, theirs: (at, req) => at.request(req) });
  assertStops(early.r, 'contoso_log', FOUND(1, 2, [0]));
  assert.deepEqual(notes(early.org), ['root']);
  await plain(early.org, { contoso_note: 'child', contoso_logid: OTHER }); // the other build goes on
  const later = await maker(early.org)(spec(family));
  assert.deepEqual([later.ok, later.inserts.length, notes(early.org)], [true, 0, ['child', 'root']], later.message);
  const late = await lose({ rows: family, theirs: async (at) => { assert.equal((await maker(at)(spec(family))).ok, true); } });
  assert.deepEqual([late.r.ok, late.r.inserts.length, late.r.said, notes(late.org)], [true, 1, [OWN_IDS_SAID(2), STATED_SAID(2)], ['child', 'root']], late.r.message);
});

test('parents\' ids that could not be read stop the run as any row read does, to be run again; only a 403 says that they are not to be read', LIMIT, async () => {
  const isIdReadOf = (req) => req.method === 'GET' && isIdRead(pathOf(req));
  const failures = [['429', refusal(429, '0x80072322')], ['503', refusal(503, '0x80044150')], ['500', refusal(500, '0x80040216')], ['reset', RESET], ['a part', json(200, { value: [], '@Microsoft.Dynamics.CRM.morerecords': true })]];
  for (const entry of ['the build', 'data.add', 'provision-entities']) {
    for (const [what, answer] of failures) {
      const { org, build, s } = await answerLost(NO_KEY, CHILDREN);
      const on = (req) => (isIdReadOf(req) ? answer : null);
      const r = entry === 'the build' ? await build(s, on) : await through(entry, org, s, on);
      assert.deepEqual([r.ok === true, r.code, org.find('contoso_entrys', () => true).length], [false, 'SAMPLE_DATA_STATE_UNREAD', 0], `${entry}, ${what}: ${r.message}`);
      assert.match(r.message, /could not read whether the sample rows of contoso_log are the ones this spec's other rows bind to/, what);
      assert.doesNotMatch(r.message, /remove|unique contoso_name/, what);
    }
  }
  // The build's own retry then finds them.
  for (const [what, answer] of failures.slice(0, 2)) {
    const attempts = [];
    const { org, s } = await answerLost(NO_KEY, CHILDREN);
    const r = await maker(org, { attempt: (ms) => attempts.push(ms) })(s, (req) => (isIdReadOf(req) && !attempts.length ? answer : null));
    assert.deepEqual([r.ok, attempts.length, r.inserts.length, childrenOf(org)], [true, 1, 0, BOUND], `${what}: ${r.message}`);
  }
});

test('the organization that cannot be read is such a failure too, unless it is refused; provision-entities asks for it once', LIMIT, async () => {
  const isWho = (req) => /^\/WhoAmI/.test(pathOf(req));
  const asked = {}; // how often each way of failing is asked for, by entry
  for (const entry of ['data.add', 'provision-entities']) {
    for (const [what, answer, code] of [['503', refusal(503, '0x80044150'), 'SAMPLE_DATA_STATE_UNREAD'], ['reset', RESET, 'SAMPLE_DATA_STATE_UNREAD'], ['no organization named', json(200, {}), 'SAMPLE_DATA_STATE_UNREAD'], ['403', refusal(403, '0x80040220'), 'SAMPLE_DATA_PARENT_NOT_ADDED']]) {
      const { org, s } = await answerLost(NO_KEY, CHILDREN);
      const r = await through(entry, org, s, (req) => (isWho(req) ? answer : null));
      assert.deepEqual([r.ok === true, r.code], [false, code], `${entry}, ${what}: ${r.message}`);
      (asked[entry] = asked[entry] || {})[what] = r.gets.filter((g) => g.startsWith('/WhoAmI')).length;
    }
    const { org, s } = await answerLost(NO_KEY, CHILDREN);
    const r = await through(entry, org, s, () => null);
    assert.deepEqual([r.ok, r.gets.filter((g) => g.startsWith('/WhoAmI')).length, r.gets.filter(isIdRead).length], [true, 1, 1], entry);
  }
  // A failed answer is an answer: only the client's own tries of the one request are sent.
  assert.equal(asked['data.add']['403'], 1);
  assert.deepEqual(asked['provision-entities'], asked['data.add']);
});

test('rows that bind to one another in a circle have no first one: nothing is asked for them', async () => {
  const around = [{ contoso_note: 'a', ...below('b') }, { contoso_note: 'b', ...below('a') }];
  const s = spec(around, { entries: [{ contoso_note: 'c', ...below('a') }] });
  const asked = [];
  const get = async (url) => { asked.push(url); return { status: 200, body: url.startsWith('/EntityDefinitions') ? { EntitySetName: 'contoso_logs', PrimaryIdAttribute: 'contoso_logid', MetadataId: OWN, TableType: 'Standard' } : { '@odata.count': 2, value: [{ contoso_logid: OWN }] } }; };
  const bindsOf = (e) => s.sampleData[e.schemaName].map((row, i) => [{ navProperty: 'x', parentEntity: 'contoso_log', parentIndex: e.schemaName === 'contoso_log' ? 1 - i : 0 }]);
  const only = { ...s, sampleData: { contoso_log: around, contoso_entry: s.sampleData.contoso_entry } };
  await assert.rejects(decideUnkeyedSampleRows({ spec: only, provision: { dataverse: { get } }, stage: 'run', bindsOf, made: (table) => table === 'contoso_entry' }), { code: 'SAMPLE_DATA_PARENT_NOT_ADDED' });
  assert.deepEqual(asked.filter((url) => /WhoAmI|filter/.test(url)), []);
});

test('data.add and provision-entities find such parents too', LIMIT, async () => {
  for (const entry of ['data.add', 'provision-entities']) {
    const { org, s } = await answerLost(NO_KEY, CHILDREN);
    const r = await through(entry, org, s, () => null);
    assert.deepEqual([r.ok, r.inserts.length, notes(org), childrenOf(org)], [true, 0, ['first', 'second'], BOUND], `${entry}: ${r.said}`);
    assert.ok(r.said.includes(KNOWN_SAID(2)), `${entry}: ${r.said}`);
  }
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
  let ok, stop = null;
  await withStderrLines(lines, async () => {
    if (entry === 'provision-entities') {
      const { solution, entities, relationships, sampleData } = s;
      ok = (await provisionEntities({ solution, entities, relationships, sampleData }, { apply: true, sampleData: true }, { sdk, provision })).ok;
    } else {
      const { sampleData, ...rest } = s;
      const environment = { sampleRows: () => sampleData, emit: () => {}, line: (text) => lines.push(String(text)),
        withSampleRun: (work) => work({ origin: org.origin, sdk, provision, dataModel: { entities: {}, statusReasonValues: {} }, seeded: null, records: {} }) };
      const answer = await createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: {} }).run({ op: 'data.add', input: { spec: rest } });
      ok = answer.ok || JSON.stringify(answer.error);
      stop = answer.ok ? null : { code: (answer.error.cause || answer.error).code, message: answer.error.message };
    }
  }).catch((thrown) => { stop = thrown; });
  return { ok, code: stop && stop.code, message: String((stop && stop.message) || ''), inserts: sent.filter(isInsert).map(targets), writes: sent.filter((r) => r.method !== 'GET').map(pathOf), gets: sent.filter((r) => r.method === 'GET').map(pathOf), said: lines.join('') };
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


test('rows that refer to one another, refused for another reason while another build\'s first part is there: the later parts are looked for, not taken for done', LIMIT, async () => {
  const s = spec([{ contoso_note: 'root' }, { contoso_note: 'child', ...below('root') }]);
  for (const [what, whole] of [['the other build has added its first part only', false], ['the other build has added all of them', true]]) {
    const org = createLifecycleOrg(), attempts = [];
    const [one, two] = [maker(org, { attempt: (ms) => attempts.push(ms) }), maker(org)];
    await one(spec(null));
    let raced = false;
    const r = await one(s, async (req) => {
      if (!isInsert(req)) return null;
      if (!raced) { raced = true; if (whole) assert.equal((await two(s)).ok, true); else await org.request(req); }
      return refusal(400, '0x80073002'); // a race's loser was seen to be told another code than a duplicate's
    });
    assert.deepEqual([r.inserts.length, attempts.length], [1, 0], what);
    if (whole) assert.deepEqual([r.ok, r.said, r.records.contoso_log.length, notes(org)], [true, [NO_KEY_SAID(2), THERE_SAID(2)], 2, ['child', 'root']], r.message);
    else assertStops(r, 'contoso_log', `${SHARED} ${notFound([1])}`);
  }
});

test('rows that refer to one another, refused as duplicates of rows this account cannot read: the build ends well only when every later part is shown to be there', LIMIT, async () => {
  const ONE = NO_KEY, SEVERAL = [{ contoso_note: 'root' }, { contoso_note: 'child', ...below('root') }];
  const HIDDEN = refusal(403, '0x80048306'), MISSING = refusal(404, '0x80040217'), NO_RIGHT = refusal(403, '0x80040220');
  // [what, rows, what the other build has added, the insert's refusal when it is no duplicate's, the read of a row that is hidden and of one that is not there, the outcome, reads by id]
  for (const [what, rows, theirs, answer, hidden, absent, ends, reads] of [
    ['one part', ONE, 'first part', null, HIDDEN, MISSING, null, 1],
    ['its first part only', SEVERAL, 'first part', null, HIDDEN, MISSING, 'SAMPLE_DATA_ROWS_NOT_THERE', 2],
    ['all of it', SEVERAL, 'all', null, HIDDEN, MISSING, null, 2],
    ['a 403 that says nothing of the row', SEVERAL, 'all', null, NO_RIGHT, NO_RIGHT, 'SAMPLE_DATA_ROWS_NOT_THERE', 2],
    ['a duplicate of something else', SEVERAL, 'nothing', refusal(412, '0x80040237'), HIDDEN, NO_RIGHT, 'SAMPLE_DATA_ROWS_NOT_THERE', 2],
    ['another refusal', SEVERAL, 'first part', refusal(400, '0x80073002'), HIDDEN, MISSING, 'CONNECTION_ERROR', 1],
    ['another refusal, one part', ONE, 'first part', refusal(400, '0x80073002'), HIDDEN, MISSING, 'CONNECTION_ERROR', 1],
  ]) {
    const org = createLifecycleOrg();
    const [one, two] = [maker(org), maker(org)];
    await one(spec(null));
    let raced = false;
    const r = await one(spec(rows), async (req) => {
      if (isInsert(req)) {
        if (!raced) { raced = true; if (theirs === 'all') assert.equal((await two(spec(rows))).ok, true); else if (theirs !== 'nothing') await org.request(req); }
        return answer;
      }
      if (isAnchorRead(req)) return (await org.request(req)).statusCode === 200 ? hidden : absent;
      return unseen(req);
    });
    assert.deepEqual([r.ok, r.code, r.inserts.length, r.gets.filter((g) => g.startsWith('/contoso_logs(')).length], [ends === null, ends, 1, reads], `${what}: ${r.message}`);
    if (ends === null) assert.deepEqual(r.said, [NO_KEY_SAID(rows.length), UNSURE_SAID(rows.length)], what);
    if (ends === 'SAMPLE_DATA_ROWS_NOT_THERE') assert.match(r.message, /this account cannot read the rows that are there\. 1 of the 1 sample row\(s\) of contoso_log that bind to them is not shown to be there, and this build added none of them\. Another build may still be adding them: let it finish, then run the same command again\./, what);
  }
  // A read that fails is no answer: the run stops to be run again.
  const org = createLifecycleOrg(), one = maker(org);
  await one(spec(null));
  let at = 0;
  const r = await one(spec(SEVERAL), async (req) => { if (isInsert(req)) return refusal(412, '0x80040237'); if (isAnchorRead(req)) return (at += 1) === 1 ? HIDDEN : refusal(400, '0x80040216'); return unseen(req); });
  assert.deepEqual([r.ok, r.code], [false, 'SAMPLE_DATA_STATE_UNREAD'], r.message);
});

test('an answer that names no row, or another one, does not show that a later row is there', LIMIT, async () => {
  const HIDDEN = refusal(403, '0x80048306'), SEVERAL = [{ contoso_note: 'root' }, { contoso_note: 'child', ...below('root') }];
  for (const answer of [json(200, {}), json(200, { contoso_logid: OTHER })]) {
    const { r } = await hiddenFirst(SEVERAL, (at) => (at === 1 ? HIDDEN : answer));
    assert.deepEqual([r.ok, r.code, r.inserts.length], [false, 'SAMPLE_DATA_STATE_UNREAD', 1], r.message);
  }
});

test('two rows of one table that state one id stop a run that would add rows of the table before it writes anything, and no other run', LIMIT, async () => {
  const TWICE = [{ contoso_note: 'root', contoso_logid: OWN }, { contoso_note: 'child', contoso_logid: OWN.toUpperCase(), ...below('root') }];
  const named = TWICE.map((row, i) => ({ ...row, contoso_name: `L${i}` }));
  const WORDS = /State an id for one row only: sampleData\['contoso_log'\] rows \[0\] and \[1\] state the same one \([-0-9a-fA-F]+\), and Dataverse refuses the second\./;
  for (const [what, rows] of [['without a key', TWICE], ['without a key, the child first', [...TWICE].reverse()], ['with names', named]]) {
    for (const there of [false, true]) {
      const org = createLifecycleOrg(), build = maker(org);
      if (there) await build(spec(null));
      const r = await build(spec(rows));
      assert.deepEqual([r.ok, r.code, r.writes], [false, 'SAMPLE_DATA_KEY_REPEATED', []], `${what}, ${there ? 'an empty table' : 'no table yet'}: ${r.message}`);
      assert.match(r.message, WORDS, what);
      assert.ok(r.message.endsWith(' Nothing was written.'), r.message);
    }
  }
  const org = createLifecycleOrg(), build = maker(org);
  assert.equal((await build(spec(null))).ok, true);
  for (const entry of ['data.add', 'provision-entities']) {
    for (const rows of [TWICE, named]) {
      const r = await through(entry, org, spec(rows), () => null);
      assert.deepEqual([r.ok === true, r.inserts.length, rowsOf(org).length], [false, 0, 0], `${entry}: ${r.message}`);
      assert.match(`${r.ok} ${r.message} ${r.said}`, WORDS, entry);
    }
  }
  // In an elastic table a row is its id and its partition: two partitions are two rows, which are sent as every version sent them. The service answers the one id for both, which a build does not take for proof of two rows.
  const elastic = createLifecycleOrg(), other = maker(elastic);
  await other(spec(null));
  elastic.metadata.tables.get('contoso_log').TableType = 'Elastic';
  const parts = [{ contoso_note: 'a', contoso_logid: OWN, partitionid: 'p1' }, { contoso_note: 'b', contoso_logid: OWN, partitionid: 'p2' }];
  const sent = await other(spec(parts), (req) => (isInsert(req) ? json(200, { Ids: targets(req).map((row) => row.contoso_logid) }) : null));
  assert.deepEqual([sent.inserts.length, sent.code], [1, 'SAMPLE_DATA_OUTCOME_UNKNOWN'], sent.message);
  assert.equal((await other(spec(parts.map(({ partitionid: _none, ...row }) => row)))).code, 'SAMPLE_DATA_KEY_REPEATED', 'no partition stated is one partition');
  // Nothing of the table is to be added: it has rows, and these have no key; or the build loads no sample data.
  await plain(org, { contoso_note: 'own' });
  const left = await build(spec(TWICE));
  assert.deepEqual([left.ok, left.inserts.length, rowsOf(org).length], [true, 0, 1], left.message);
});

// The rows have names, so a run finds the ones that are there by them: the id both state is needed only for what it has to add.
const NAMED_TWO = [{ contoso_name: 'L0', contoso_note: 'first' }, { contoso_name: 'L1', contoso_note: 'second' }];
const ONE_ID = NAMED_TWO.map((row, i) => ({ ...row, contoso_logid: i ? OWN.toUpperCase() : OWN }));
const tableWith = async (rows) => { const org = createLifecycleOrg(), build = maker(org); assert.equal((await build(spec(null))).ok, true); for (const row of rows) await plain(org, row); return { org, build }; };
for (const [entry, run] of Object.entries({ build: (w, s) => w.build(s), 'data.add': (w, s) => through('data.add', w.org, s, () => null), 'provision-entities': (w, s) => through('provision-entities', w.org, s, () => null) })) {
  test(`two named rows that state one id stop a run only where that id is needed for both, not for rows that are there: ${entry}`, LIMIT, async () => {
    const WORDS = /State an id for one row only: sampleData\['contoso_log'\] rows \[0\] and \[1\] state the same one/, names = (org) => rowsOf(org).map((row) => row.contoso_name).sort();
    const both = await tableWith(NAMED_TWO);
    const held = JSON.stringify(rowsOf(both.org));
    for (const rows of [ONE_ID, [ONE_ID[0], { ...ONE_ID[1], ...below('first') }]]) {
      const asked = (await run(both, spec(rows.map(({ contoso_logid: _id, ...row }) => row)))).gets.length;
      const r = await run(both, spec(rows));
      assert.deepEqual([r.ok, r.inserts.length, JSON.stringify(rowsOf(both.org)) === held, String(r.said), r.gets.length - asked], [true, 0, true, '', 2], `${entry}, both there: ${r.message}`);
    }
    for (const [what, there] of [['none there', []], ['one there, under that id', [{ ...NAMED_TWO[1], contoso_logid: OWN }]]]) {
      const w = await tableWith(there);
      const r = await run(w, spec(ONE_ID));
      assert.deepEqual([r.ok === true, r.inserts.length, names(w.org)], [false, 0, there.map((row) => row.contoso_name)], `${entry}, ${what}`);
      assert.match(`${r.message} ${r.said}`, WORDS, `${entry}, ${what}`);
    }
    // The one that is there has an id of its own, so the id is needed once: the other row is added, as before 2.32.0.
    const one = await tableWith([NAMED_TWO[1]]);
    const r = await run(one, spec(ONE_ID));
    assert.deepEqual([r.ok, r.inserts.length, names(one.org), rowsOf(one.org).find((row) => row.contoso_name === 'L0').contoso_logid], [true, 1, ['L0', 'L1'], OWN], `${entry}, one there: ${r.message}`);
  });
}
test('two named rows that state one id, in a table still to be made, in a plan, and where they cannot be looked up', LIMIT, async () => {
  // A table still to be made: nothing at all is written, the solution neither.
  const made = await maker(createLifecycleOrg())(spec(ONE_ID));
  assert.deepEqual([made.ok, made.code, made.writes], [false, 'SAMPLE_DATA_KEY_REPEATED', []], made.message);
  const other = await through('provision-entities', createLifecycleOrg(), spec(ONE_ID), () => null);
  assert.deepEqual([other.ok === true, other.writes], [false, []], other.message);
  // A plan reads nothing, and says so in its line, as the command line's and the operation's do.
  const NOTE = ' (rows [0] and [1] state the same id: the run stops if it needs it for both)';
  const { planItems } = (await createLifecycleHarness(createLifecycleOrg(), makeTempDir('rows-once-')).build(spec(ONE_ID), { apply: false })).result;
  assert.deepEqual(planItems.filter((i) => i.phase === 'sample-data').map((i) => i.label), [`2 sample record(s) -> contoso_log${NOTE}`]);
  const { solution, entities, relationships, sampleData } = spec(ONE_ID);
  assert.ok((await provisionEntities({ solution, entities, relationships, sampleData }, { sampleData: true }, {})).plan.includes(`2 record(s) -> contoso_log${NOTE}`));
  // Rows that cannot be looked up: to be run again.
  const unread = await tableWith(NAMED_TWO);
  const r = await unread.build(spec(ONE_ID), (req) => (req.method === 'GET' && /contoso_name eq /.test(pathOf(req)) ? refusal(400, '0x80040216') : null));
  assert.deepEqual([r.ok, r.code, r.inserts.length], [false, 'SAMPLE_DATA_STATE_UNREAD', 0], r.message);
});

// The look before the step says only whether to stop: what is there is the step's own to find, as it was.
test('of two named rows that state one id, the step finds for itself what is there: a row deleted since the first look is added again, and an answer that does not say which rows are there is refused', LIMIT, async () => {
  const isLookup = (req) => req.method === 'GET' && /^\/contoso_logs\?.*contoso_name eq /.test(pathOf(req));
  for (const rows of [ONE_ID, NAMED_TWO]) {
    const { org, build } = await tableWith(NAMED_TWO);
    let looks = 0;
    const r = await build(spec(rows), async (req) => {
      if (!isLookup(req)) return null;
      looks += 1;
      const answer = await org.request(req);
      // Somebody deletes the second row right after the look before the first write; the same build of rows that state no id has no such look.
      if (looks === 1 && rows === ONE_ID) await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/contoso_logs(${rowsOf(org).find((row) => row.contoso_name === 'L1').contoso_logid})`, headers: {} });
      return answer;
    });
    assert.deepEqual([r.ok, r.inserts.map((sent) => sent.map((row) => row.contoso_name)), notes(org), looks], rows === ONE_ID ? [true, [['L1']], ['first', 'second'], 2] : [true, [], ['first', 'second'], 1], r.message);
  }
  for (const [what, idOf, says] of [['one id for both', () => OTHER, /^sample-data failed: Nothing was inserted for 2 sample row\(s\) of contoso_log: .* did not carry a valid id of its own for every row/],
    ['an id that is none', (row, i) => (i ? 'not-an-id' : row.contoso_logid), /^sample-data failed: .* a row whose id is not a GUID \("not-an-id"\), so the row cannot be reused/]]) {
    const answers = [];
    for (const rows of [NAMED_TWO, ONE_ID]) {
      const { org, build } = await tableWith(NAMED_TWO);
      const r = await build(spec(rows), async (req) => {
        if (!isLookup(req)) return null;
        const answer = JSON.parse((await org.request(req)).body);
        return json(200, { ...answer, value: answer.value.map((row, i) => ({ ...row, contoso_logid: idOf(row, i) })) });
      });
      assert.deepEqual([r.ok, r.inserts.length], [false, 0], what);
      assert.match(r.message, says, what);
      answers.push(r.message);
    }
    assert.equal(answers[0], answers[1], 'as rows that state no id');
  }
});

test('after a lost insert into a table that is not Standard the maker is told to wait and look first: a late insert would double the rows', LIMIT, async () => {
  const org = createLifecycleOrg(), build = maker(org);
  await build(spec(null));
  org.metadata.tables.get('contoso_log').TableType = 'Elastic';
  let held = null;
  const lost = await build(spec(NO_KEY), (req) => { if (!isInsert(req)) return null; held = req; return RESET; });
  assert.equal(lost.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN');
  assert.ok(lost.message.endsWith(' It was not sent again. Do not run the same command again at once: if this insert still arrives, the rows would be there twice. Wait some minutes, then look whether they are in the contoso_log table. '
    + 'If they are, leave --sample-data out from now on. If they are not, run the same command again.'), lost.message);
  // Not there, as when it never arrived: the same command adds them.
  assert.ok(held);
  assert.deepEqual([(await build(spec(NO_KEY))).ok, notes(org)], [true, ['first', 'second']]);
});

// The words a server has for a duplicate id in the first insert after a column was added (live-verified), and for others of the kind.
const SQL = (number) => json(400, { error: { code: '0x80073002', message: ` Sql error: The operation attempted to insert a duplicate value for an attribute with a unique constraint. CRM ErrorCode: -2147012606 Sql ErrorCode: -2146232060 Sql Number: ${number}` } });
test('an id that is there, told as a SQL error right after a column was added, is the same duplicate; the same words with no row under the ids are another rule\'s', LIMIT, async () => {
  const keyed = CHILDREN.map((row, i) => ({ ...row, contoso_name: `E${i}` }));
  for (const [what, set, held] of [['rows without a key', '/contoso_logs/', isInsert], ['rows with a key below them', '/contoso_entrys/', isEntryInsert]]) {
    const org = createLifecycleOrg(), build = maker(org), s = spec(NO_KEY, { entries: keyed });
    await build(spec(null));
    let late = null;
    assert.equal((await build(s, (req) => { if (!held(req)) return null; late = req; return RESET; })).code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', what);
    let sent = 0;
    const r = await build(s, async (req) => { if (!held(req)) return null; sent += 1; if (sent > 1) return null; await org.request(late); assert.equal((await org.request(req)).statusCode, 412, set); return SQL(2627); });
    assert.deepEqual([r.ok, sent, notes(org), childrenOf(org)], [true, 1, ['first', 'second'], BOUND], `${what}: ${r.message}`);
    assert.ok(r.said.includes(set === '/contoso_logs/' ? THERE_SAID(2) : THERE_SAID(3, 'contoso_entry')), r.said.join('\n'));
  }
  // Another row has the value of an alternate key, say: no row is there under the ids, so the build ends on the refusal, as it always did.
  for (const [what, held, answer, read] of [
    ['rows without a key', isInsert, SQL(2627), null], ['rows with a key', isEntryInsert, SQL(2627), null], ['another number, rows with a key', isEntryInsert, SQL(2601), null],
    ['a read the table is closed to', isInsert, SQL(2627), refusal(403, '0x80040220')],
  ]) {
    const org = createLifecycleOrg(), build = maker(org);
    await build(spec(null));
    const r = await build(spec(NO_KEY, { entries: keyed }), (req) => (held(req) ? answer : read && isAnchorRead(req) ? read : null));
    assert.deepEqual([r.ok, r.code, childrenOf(org).length], [false, 'CONNECTION_ERROR', 0], `${what}: ${r.message}`);
    assert.match(r.message, /HTTP 400/, what);
  }
  // A row under the id that this account may not read is told so by its own words.
  const org = createLifecycleOrg(), build = maker(org);
  await build(spec(null));
  const r = await build(spec(NO_KEY), (req) => (isInsert(req) ? SQL(2627) : isAnchorRead(req) ? refusal(403, '0x80048306') : null));
  assert.deepEqual([r.ok, r.said], [true, [NO_KEY_SAID(2), UNSURE_SAID(2)]], r.message);
});

// A build whose first part another build's insert came before, to an account that is shown none of the rows; `read(at)` answers its reads by id, `at` from 1.
async function hiddenFirst(rows, read) {
  const org = createLifecycleOrg(), one = maker(org);
  await one(spec(null));
  let raced = false, at = 0;
  const r = await one(spec(rows), async (req) => {
    if (isInsert(req)) { if (!raced) { raced = true; await org.request(req); } return null; }
    return isAnchorRead(req) ? read(at += 1) : unseen(req);
  });
  return { r, org };
}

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
  assert.ok(r.log.some((l) => l.includes(`2 record(s) -> contoso_log (left out: the table ${UNSURE}, and this build cannot tell whether these rows are there)`)), r.log.join('\n'));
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

test('a row that states its own id keeps it: a build that lost to the same rows, another of which has an id of this spec, counts them', LIMIT, async () => {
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
  const none = await identityReader({}, undefined)();
  assert.deepEqual([none.OrganizationId, none.UserId, none.unread.thrown instanceof TypeError], [undefined, undefined, true]);
});
