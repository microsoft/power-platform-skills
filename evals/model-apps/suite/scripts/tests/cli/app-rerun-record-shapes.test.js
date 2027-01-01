'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The lines a create's record holds, as the real script writes them, against the reader a rerun folds them with
// (engine/features/app/create-reconcile.js). Every line any run writes - the first run's, a killed or refused run's, a rerun's, a rollback's -
// is one of the shapes below, exactly (no field more, none less), and every prefix of every record a run leaves reads back. A line changed to
// a shape no run writes is refused before anything is read or sent, whatever the environment holds by then. The first run's app is sent
// only to the environment the command was given.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../helpers/app-rerun-harness.js');
const I = require('../helpers/app-create-inventory.js');

const R = require(path.join(H.PLUGIN_ROOT, 'engine', 'features', 'app', 'create-reconcile.js'));
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'app-rerun-preload.js');

const PUBLISH = { method: 'POST', path: '^/PublishXml$' };
const ROLES = { method: 'GET', path: '^/roles\\?' };
const DEFINITIONS = { method: 'GET', path: '^/settingdefinitions\\?' };
const EXISTING = { method: 'GET', path: '^/appsettings/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\)\\?' };
const ROLE_POST = { method: 'POST', path: 'appmoduleroles_association/\\$ref$' };
const SETTING_POST = { method: 'POST', path: '^/appsettings$' };
const SITEMAP_POST = { method: 'POST', path: '^/sitemaps(\\?|$)' };
const ATTACH = { method: 'POST', path: '^/AddAppComponents$' };
const DELETE = { method: 'DELETE', path: '^/appmodules\\(' };
const PAGE_ADD = { method: 'POST', path: '^/AddSolutionComponent$', nth: 3 };
const CODED = { status: 400, code: '0x80040216', message: 'The request was refused.' };
const FAILED = { status: 500, code: '0x80040265', message: 'The service is unavailable.' };
const OTHER_ROOT = '9e1d2c3b-4a5f-4e6d-8c7b-6a5f4e3d2c1b';
const fault = (on, answer, more = {}) => ({ ...on, answer, ...more });
let createCalls;
function createCallOf(resource) {
  if (!createCalls) createCalls = I.captureRun(PRELOAD, H.PLUGIN_ROOT, H.machine(), H.createArgs());
  return createCalls.then(({ events }) => {
    const calls = events.filter((event) => event.t === 'call' && event.verb === 'post' && new URL(event.url).pathname.split('/').pop() === resource);
    assert.equal(calls.length, 1, `one SDK ${resource} create`);
    return calls[0].i;
  });
}

// Each shape a run writes: the line's fields and, for a line with facts, the facts' fields - exactly.
const SHAPES = {
  'open': [['kind', 'manifest']],
  'announce': [['kind', 'key']],
  'settle A': [['kind', 'key', 'disposition']],
  'settle A etag': [['kind', 'key', 'disposition', 'facts'], ['etag']],
  'settle A row of a POST': [['kind', 'key', 'disposition', 'facts'], ['rowId']],
  'settle A row of a PATCH': [['kind', 'key', 'disposition', 'facts'], ['rowId']],
  'settle W': [['kind', 'key', 'disposition', 'refusal', 'warning']],
  'settle N refused': [['kind', 'key', 'disposition', 'provenance']],
  'settle N unsent': [['kind', 'key', 'disposition', 'provenance']],
  'bind role': [['kind', 'key', 'facts'], ['roleId', 'roleRoot']],
  'bind role without a root': [['kind', 'key', 'facts'], ['roleId', 'roleRoot']],
  'bind setting definition': [['kind', 'key', 'facts'], ['definitionId']],
  'bind setting POST': [['kind', 'key', 'facts'], ['method']],
  'bind setting PATCH': [['kind', 'key', 'facts'], ['rowId', 'method', 'preimage']],
  'outcome F role': [['kind', 'key', 'disposition', 'warning']],
  'outcome F setting': [['kind', 'key', 'disposition', 'warning']],
  'outcome L role': [['kind', 'key', 'disposition', 'warning']],
  'outcome L setting definition': [['kind', 'key', 'disposition', 'warning']],
  'outcome L setting row': [['kind', 'key', 'disposition', 'warning']],
  'outcome K': [['kind', 'key', 'disposition', 'warning', 'facts'], ['rowId']],
  'conflict': [['kind', 'key', 'why']],
  'corroborate pending': [['kind', 'key', 'facts'], []],
  'corroborate pending POST': [['kind', 'key', 'facts'], ['rowId']],
  'corroborate keyless POST': [['kind', 'key', 'facts'], ['rowId']],
  'corroborate observed page': [['kind', 'key', 'facts', 'provenance'], []],
  'rollback-announce delete': [['kind', 'rollback']],
  'rollback-announce batch': [['kind', 'rollback']],
  'rollback-settle A': [['kind', 'disposition']],
  'rollback-settle N': [['kind', 'disposition']],
  'next-attempt': [['kind', 'attempt']],
};

/** The shape of each of a record's lines, told from the line and the lines before it only - not from the reader under test. */
function shapesOf(lines) {
  let s = {};
  return lines.map(({ seq: _seq, sha256: _sum, ...line }) => {
    const f = line.facts;
    let row = 'unknown';
    if (line.kind === 'open' || line.kind === 'announce' || line.kind === 'conflict' || line.kind === 'next-attempt') row = line.kind;
    else if (line.kind === 'settle' && line.disposition === 'A') {
      row = !f ? 'settle A' : 'etag' in f ? 'settle A etag' : `settle A row of a ${s.method}`;
      if (line.key === 'setting') s.settingAcked = Boolean(f);
      if (line.key === 'setting' && !f) s.keyless = true;
    } else if (line.kind === 'settle') row = line.disposition === 'W' ? 'settle W' : `settle N ${line.provenance}`;
    else if (line.kind === 'bind' && line.key === 'role') row = f && f.roleRoot === null ? 'bind role without a root' : 'bind role';
    else if (line.kind === 'bind' && f && 'definitionId' in f) { row = 'bind setting definition'; s.definition = true; }
    else if (line.kind === 'bind' && f) { row = `bind setting ${f.method}`; s.method = f.method; }
    else if (line.kind === 'outcome' && line.disposition === 'K') row = 'outcome K';
    else if (line.kind === 'outcome' && line.disposition === 'F') row = `outcome F ${line.key}`;
    else if (line.kind === 'outcome') row = line.key === 'role' ? 'outcome L role' : s.definition ? 'outcome L setting row' : 'outcome L setting definition';
    else if (line.kind === 'corroborate') {
      row = line.provenance === 'observed' ? 'corroborate observed page' : f && f.rowId ? (s.keyless ? 'corroborate keyless POST' : 'corroborate pending POST') : 'corroborate pending';
      if (s.keyless && f && f.rowId) s.keyless = false;
    } else if (line.kind === 'rollback-announce') row = `rollback-announce ${line.rollback}`;
    else if (line.kind === 'rollback-settle') row = `rollback-settle ${line.disposition}`;
    if (line.kind === 'next-attempt') s = {};
    const shape = SHAPES[row];
    const exact = shape && JSON.stringify(Object.keys(line).sort()) === JSON.stringify([...shape[0]].sort())
      && (shape.length === 1 || JSON.stringify(Object.keys(f || {}).sort()) === JSON.stringify([...shape[1]].sort()));
    return exact ? row : `unexplained ${JSON.stringify(line)}`;
  });
}

const recordLines = (m) => (H.records(m).length ? H.lines(H.recordFile(m)) : []);
const notReadBack = (r) => Boolean(r && r.result && r.result.error && r.result.error.includes('could not be read'));

// The runs of each case, on one machine, in order: `org` (beside the machine's), `faults`, `mutation` (helpers/app-create-inventory-preload.js:
// the SDK's call, or its answer, changed before the ledger sees it) or `killAtRetire`; `then(m, r)` after the run. `rows`: what its records hold.
const CASES = {
  'a create killed as it publishes, and the rerun that finishes it': {
    runs: [{ faults: [fault(PUBLISH, 'kill-after')] }, { killAtRetire: true }],
    rows: ['open', 'announce', 'settle A', 'settle A etag', 'bind role', 'bind setting definition', 'bind setting POST', 'settle A row of a POST', 'corroborate pending'],
  },
  'a role without a root': { org: { roles: [{ roleid: H.ROLE, _parentrootroleid_value: null }] }, runs: [{ faults: [fault(PUBLISH, 'kill-after')] }], rows: ['bind role without a root'] },
  'no role to associate': { org: { roles: [] }, runs: [{ killAtRetire: true }], rows: ['outcome F role'] },
  'the role lookup refused': { runs: [{ faults: [fault(ROLES, FAILED)], killAtRetire: true }], rows: ['outcome L role'] },
  'the role association refused': { runs: [{ faults: [fault(ROLE_POST, CODED)], killAtRetire: true }], rows: ['settle W'] },
  'the role association never sent': { runs: [{ faults: [fault(ROLE_POST, 'unsent')] }], rows: ['settle N unsent'] },
  'no setting definition': { org: { settingDefinitions: [] }, runs: [{ killAtRetire: true }], rows: ['outcome F setting'] },
  'the definition lookup refused': { runs: [{ faults: [fault(DEFINITIONS, FAILED)], killAtRetire: true }], rows: ['outcome L setting definition'] },
  'the row lookup refused': { runs: [{ faults: [fault(EXISTING, FAILED)], killAtRetire: true }], rows: ['outcome L setting row'] },
  'the row already holds the value': { org: { autoSetting: '2' }, runs: [{ killAtRetire: true }], rows: ['outcome K'] },
  'a row to update': { org: { autoSetting: '1' }, runs: [{ faults: [fault(PUBLISH, 'kill-after')] }], rows: ['bind setting PATCH', 'settle A row of a PATCH'] },
  'the setting refused': { runs: [{ faults: [fault(SETTING_POST, CODED)], killAtRetire: true }], rows: ['settle W'] },
  'a setting acknowledged without its row': {
    runs: [{ faults: [fault(SETTING_POST, { status: 204, headers: {}, body: '', apply: true }), fault(PUBLISH, 'kill-after')] }, { killAtRetire: true }],
    rows: ['settle A', 'corroborate keyless POST'],
  },
  'a setting whose answer was never read': { runs: [{ faults: [fault(SETTING_POST, 'kill-after')] }, { killAtRetire: true }], rows: ['corroborate pending POST'] },
  'a navigation answered without its ETag': {
    runs: [{ faults: [fault(PUBLISH, 'kill-after')], mutation: { at: 'answer', resource: 'sitemaps', path: ['body', '@odata.etag'], op: 'remove' } }, { killAtRetire: true }],
    rows: ['settle A'],
  },
  'a navigation refused, rolled back, and made again': {
    runs: [{ faults: [fault(SITEMAP_POST, CODED)] }, { killAtRetire: true }],
    rows: ['settle N refused', 'rollback-announce delete', 'rollback-settle A', 'next-attempt'],
  },
  'an attachment refused and its change set rolled back': { runs: [{ faults: [fault(ATTACH, CODED)] }], rows: ['rollback-announce batch', 'rollback-settle A'] },
  'a rollback refused': { runs: [{ faults: [fault(SITEMAP_POST, CODED), fault(DELETE, CODED)] }], rows: ['rollback-settle N'] },
  'a navigation other than the one recorded': {
    runs: [{ mutation: { at: 'request', resource: 'sitemaps', path: ['body', 'sitemapxml', '{xml}', 'SiteMap[0]', '@IntroducedVersion'], op: 'substitute' } }],
    rows: ['conflict'],
  },
  'a page added though its add was not sent': {
    // The add is refused unsent, each retry of it too (a rule answers once: one for each try); the environment is then given the page as if
    // another run had added it, so the rerun observes it.
    runs: [{ faults: Array.from({ length: 6 }, () => fault(PAGE_ADD, 'unsent')), then: (m, r) => {
      const add = r.attempts.filter((a) => a.method === 'POST' && a.url.endsWith('/AddSolutionComponent'))[2];
      fs.appendFileSync(m.journal, `${JSON.stringify({ method: add.method, url: add.url, headers: add.headers, body: add.body })}\n`);
    } }, { killAtRetire: true }],
    rows: ['corroborate observed page'],
  },
};

test('every line a run writes is a shape the record reads back, and every record a run leaves reads back', async () => {
  const seen = new Set();
  let records = 0;
  for (const [name, c] of Object.entries(CASES)) {
    const m = H.machine(c.org);
    const rows = new Set();
    for (const run of c.runs) {
      const r = run.mutation
        ? await I.captureRun(PRELOAD, H.PLUGIN_ROOT, m, H.createArgs(), { faults: run.faults || [], mutation: { ...run.mutation, i: await createCallOf(run.mutation.resource) } })
        : await H.run(m, H.createArgs(), { faults: run.faults || [], killAtRetire: Boolean(run.killAtRetire) });
      assert.ok(!notReadBack(r), `${name}: the run reads its own record back: ${r.result && r.result.error}`);
      if (run.then) run.then(m, r);
      const lines = recordLines(m);
      if (!lines.length) continue;
      records += 1;
      const shapes = shapesOf(lines);
      assert.deepEqual(shapes.filter((s) => !SHAPES[s]), [], `${name}: every line is a shape a run writes`);
      for (let n = 1; n <= lines.length; n += 1) {
        const prefix = lines.slice(0, n).map(({ sha256: _sum, ...l }) => l);
        assert.doesNotThrow(() => R.fold(prefix), `${name}: the record's first ${n} line(s) read back`);
      }
      shapes.forEach((s) => { rows.add(s); seen.add(s); });
    }
    for (const row of c.rows) assert.ok(rows.has(row), `${name}: its record holds '${row}': ${JSON.stringify([...rows])}`);
  }
  assert.deepEqual([...seen].sort(), Object.keys(SHAPES).sort(), 'every shape the reader accepts is one a run wrote here');
  console.log(`record shapes: ${seen.size}/${Object.keys(SHAPES).length} written by ${Object.keys(CASES).length} cases in ${records} records, every prefix read back`);
});

/** The record's line `n` (0-based) with `change(line)` applied and summed again, as the journal sums it. */
function reSumLine(m, n, change) {
  const file = H.recordFile(m);
  const text = fs.readFileSync(file, 'utf8').split('\n');
  const { sha256: _old, ...line } = JSON.parse(text[n]);
  change(line, text.filter(Boolean).map((x) => JSON.parse(x)));
  text[n] = JSON.stringify({ ...line, sha256: crypto.createHash('sha256').update(JSON.stringify(line)).digest('hex') });
  fs.writeFileSync(file, text.join('\n'));
}

/** A rerun of a record whose lines are refused: unresolved, nothing read or sent, the record kept byte for byte. */
async function refusedUnread(m, what, { org } = {}) {
  const file = H.recordFile(m);
  const before = fs.readFileSync(file);
  const r = await H.run(m, H.createArgs(), { org });
  H.assertUnresolved(m, r, what);
  assert.deepEqual(r.attempts, [], `${what}: no request at all, not even a read`);
  assert.ok(r.result.error.includes('could not be read: journal line'), `${what}: the record's line is refused: ${r.result.error}`);
  assert.ok(fs.readFileSync(file).equals(before), `${what}: the record is kept byte for byte`);
}

const lineOf = (m, pick) => H.lines(H.recordFile(m)).findIndex(pick);
const isBind = (key, field) => (l) => l.kind === 'bind' && l.key === key && l.facts && field in l.facts;

test('a binding changed to a shape no run writes is refused before anything is read or sent, the environment changed or not', async () => {
  const patched = H.machine({ autoSetting: '1' });
  await H.run(patched, H.createArgs(), { faults: [fault(PUBLISH, 'kill-after')] });
  const posted = H.machine();
  await H.run(posted, H.createArgs(), { faults: [fault(PUBLISH, 'kill-after')] });
  const rootless = H.machine({ roles: [{ roleid: H.ROLE, _parentrootroleid_value: null }] });
  await H.run(rootless, H.createArgs(), { faults: [fault(PUBLISH, 'kill-after')] });
  const rerooted = (m) => ({ ...m.org, roles: [{ roleid: H.ROLE, _parentrootroleid_value: OTHER_ROOT }] });
  const replaced = (m) => ({ ...m.org, settingRows: 'replace' });
  const cases = [
    ['a PATCH without its row', patched, isBind('setting', 'method'), (l) => { delete l.facts.rowId; }, replaced],
    ['a PATCH without the text the row held', patched, isBind('setting', 'method'), (l) => { delete l.facts.preimage; }, replaced],
    ['a PATCH whose method is another word', patched, isBind('setting', 'method'), (l) => { l.facts.method = 'PUT'; }, replaced],
    ['a PATCH whose method is no word', patched, isBind('setting', 'method'), (l) => { l.facts.method = 7; }, replaced],
    // The row the POST later made: only the binding's shape, not a rebinding, refuses it.
    ['a POST with a row', posted, isBind('setting', 'method'), (l, all) => { l.facts.rowId = all.find((x) => x.kind === 'settle' && x.key === 'setting').facts.rowId; }, replaced],
    ['a POST with a preimage', posted, isBind('setting', 'method'), (l) => { l.facts.preimage = '1'; }, replaced],
    ['a role without its root', posted, isBind('role', 'roleId'), (l) => { delete l.facts.roleRoot; }, rerooted],
    ['a rootless role without its root', rootless, isBind('role', 'roleId'), (l) => { delete l.facts.roleRoot; }, rerooted],
  ];
  for (const [what, left, pick, change, changedOrg] of cases) {
    for (const env of ['unchanged', 'changed']) {
      const m = H.cloneMachine(left);
      const n = lineOf(m, pick);
      assert.ok(n > 0, `${what}: the record holds the line`);
      reSumLine(m, n, change);
      await refusedUnread(m, `${what} (${env} environment)`, { org: env === 'changed' ? changedOrg(m) : undefined });
    }
  }
});

test('a role without a root is recorded as one: its rerun finishes, and one whose role has a root by then is not taken for it', async () => {
  const m = H.machine({ roles: [{ roleid: H.ROLE, _parentrootroleid_value: null }] });
  await H.run(m, H.createArgs(), { faults: [fault(PUBLISH, 'kill-after')] });
  const bound = H.lines(H.recordFile(m)).find(isBind('role', 'roleId'));
  assert.deepEqual(bound.facts, { roleId: H.ROLE, roleRoot: null }, 'the record names the role and that it has no root');
  const rooted = H.cloneMachine(m);
  const r = await H.run(m, H.createArgs());
  assert.equal(r.code, 0, `the rerun finishes: ${r.stdout}${r.stderr}`);
  assert.deepEqual(H.records(m), [], 'and removes its record');
  H.assertOneFinishedApp(r.state);
  const before = fs.readFileSync(H.recordFile(rooted));
  const again = await H.run(rooted, H.createArgs(), { org: { ...rooted.org, roles: [{ roleid: H.ROLE, _parentrootroleid_value: OTHER_ROOT }] } });
  H.assertUnresolved(rooted, again, 'a role with a root by the rerun');
  assert.ok(fs.readFileSync(H.recordFile(rooted)).equals(before), 'the record is kept byte for byte');
});

test('a setting acknowledged without its row: the rerun that finds the row keeps it, and the next one finishes from it', async () => {
  const m = H.machine();
  await H.run(m, H.createArgs(), { faults: [fault(SETTING_POST, { status: 204, headers: {}, body: '', apply: true }), fault(PUBLISH, 'kill-after')] });
  const acked = H.lines(H.recordFile(m)).find((l) => l.kind === 'settle' && l.key === 'setting');
  assert.deepEqual([acked.disposition, acked.facts], ['A', undefined], 'acknowledged, with no row');
  await H.run(m, H.createArgs(), { killAtRetire: true });
  const lines = H.lines(H.recordFile(m));
  const found = lines.filter((l) => l.kind === 'corroborate' && l.key === 'setting');
  assert.equal(found.length, 1, `the row the rerun found is kept: ${JSON.stringify(lines.slice(-4))}`);
  assert.match(found[0].facts.rowId, /^[0-9a-f-]{36}$/, 'by its id');
  const r = await H.run(m, H.createArgs());
  assert.equal(r.code, 0, `the next rerun finishes: ${r.stdout}${r.stderr}`);
  assert.deepEqual(H.records(m), [], 'and removes the record');
  assert.ok(!r.writes.some((w) => /appsettings/.test(w)), `the setting is not written again: ${JSON.stringify(r.writes)}`);
  H.assertOneFinishedApp(r.state);
});

test('a lookup answered with a success that holds no rows stops the create; it is not taken for a failed lookup', async () => {
  const m = H.machine();
  const r = await H.run(m, H.createArgs(), { faults: [fault(ROLES, { status: 204, headers: {}, body: '' })] });
  H.assertUnresolved(m, r, 'a role lookup answered 204', { writes: r.writes });
  assert.deepEqual(r.writes, ['POST /appmodules', 'POST /sitemaps', 'POST /AddAppComponents'], 'nothing after the lookup is sent');
  assert.ok(!H.lines(H.recordFile(m)).some((l) => l.kind === 'outcome'), 'no lookup outcome is recorded');
});

test('the first run sends its app only to the environment it was given', async () => {
  const m = H.machine();
  const r = await I.captureRun(PRELOAD, H.PLUGIN_ROOT, m, H.createArgs(), { mutation: { at: 'request', i: await createCallOf('appmodules'), path: ['url', '{url}', 'origin'], op: 'substitute' } });
  const attempts = H.lines(path.join(m.dir, 'run-1.attempts.jsonl'));
  assert.equal(attempts.filter((a) => a.method === 'POST' && /\/appmodules$/.test(new URL(a.url).pathname)).length, 0, `no app is sent: ${JSON.stringify(attempts.map((a) => `${a.method} ${a.url}`))}`);
  assert.deepEqual(attempts.filter((a) => a.method !== 'GET'), [], 'nothing is written anywhere');
  assert.ok(attempts.every((a) => new URL(a.url).origin === H.ENV), 'every read went to the environment given');
  assert.deepEqual(H.records(m), [], 'no record is made');
  assert.equal(r.result && r.result.ok, false, `the create fails: ${r.stdout}`);
});
