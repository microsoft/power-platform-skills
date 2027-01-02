'use strict'; // @test area=build layer=root kind=behaviour
// The answer to a table's create can be lost: the connection resets after the request may have been written and before any answer
// byte, e.g. the Node port's
//   { error: 'socket hang up', code: 'ECONNRESET' }
// The SDK then calls the create's outcome unknown and not to be sent again (`readSchemaWriteOutcome`: outcome 'unknown', retryable false).
// These cases run the build over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake Dataverse the lifecycle tests share,
// with the answer of the table's create lost, and pin what was sent and what the build did:
//   * the table landed: the build reads it back and goes on with it, in the same run, and the create is sent once;
//   * it landed and its first read-back says it is missing (a table just made can read so for a moment): read again, found, sent once;
//   * it did not land, or the read cannot tell: the build stops, and is NOT run again with the create sent a second time (a run again would
//     send it while the service may still be making the first); the maker's re-run reads first and converges with no duplicate.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const TABLE = 'contoso_ticket';
const spec = {
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoLostCreate', displayName: 'Lost Create', publisherPrefix: 'contoso' },
  app: { name: 'Lost Create' },
  entities: [{
    schemaName: TABLE, displayName: 'Ticket', pluralName: 'Tickets',
    primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text' }],
  }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: TABLE, title: 'Tickets' }] }] }] },
};

const LOST = { error: 'socket hang up', code: 'ECONNRESET' };
const tableCreate = (r, url) => r.method === 'POST' && /\/EntityDefinitions$/.test(url);
// The table's own narrow read, as the build sends it, e.g.
//   GET /api/data/v9.0/EntityDefinitions(LogicalName='contoso_ticket')?$select=LogicalName,EntitySetName
const tableRead = (r, url) => r.method === 'GET' && url.includes(`/EntityDefinitions(LogicalName='${TABLE}')?$select=LogicalName,EntitySetName`) && !url.includes('$expand');
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const missing = () => json(404, { error: { code: '0x80060888', message: `Could not find an entity with name ${TABLE}` } });

// One environment and the harness over it. `answers` decides, per request, what to answer instead of the fake: `land` (send it to the fake,
// then lose its answer), `drop` (lose it before the fake sees it) or a response.
function world(label, decide) {
  const org = createLifecycleOrg();
  const original = org.request;
  const log = [];
  org.request = async (r) => {
    const url = decodeURIComponent(r.url);
    const what = decide(r, url, org);
    if (tableCreate(r, url)) log.push(what === 'drop' ? 'create (dropped)' : 'create');
    if (tableRead(r, url)) log.push(`read ${what && what.statusCode ? what.statusCode : org.metadata.tables.has(TABLE) ? 'present' : 'absent'}`);
    if (what === 'land') { await original(r); return LOST; }
    if (what === 'drop') return LOST;
    if (what && what.statusCode) return what;
    return original(r);
  };
  return { org, log, h: createLifecycleHarness(org, makeTempDir(`lost-create-${label}-`)) };
}
const build = (w) => w.h.measure(() => w.h.build(spec, { publish: false, sampleData: false, verify: false }));
const retriesOf = (step) => ((step.value && step.value.log) || []).filter((l) => /retry/i.test(l));
const creates = (w) => w.log.filter((e) => e.startsWith('create'));
// Answers `answer` to the first `n` requests `match` names after the table's create was sent, and nothing to the rest.
function first(n, match, answer) {
  let left = n;
  return (r, url, org, sent) => (sent && left > 0 && match(r, url) ? (left -= 1, answer()) : undefined);
}
function lose(how, afterCreate = () => undefined) {
  let lost = false;
  let sent = false;
  return (r, url, org) => {
    if (tableCreate(r, url)) {
      sent = true;
      if (!lost) { lost = true; return how; }
      return undefined;
    }
    return afterCreate(r, url, org, sent);
  };
}

test('a table create whose answer is lost and that landed is read back and adopted in the same run: one create, no run again', async () => {
  const w = world('landed', lose('land'));
  const step = await build(w);
  assert.equal(step.error, undefined, step.error && step.error.message);
  assert.equal(step.value.result.ok, true);
  assert.deepEqual(creates(w), ['create'], w.log.join('\n'));
  assert.deepEqual(retriesOf(step), [], 'the build is not run again');
  assert.ok(w.org.metadata.tables.has(TABLE));
  assert.ok(w.org.metadata.tables.get(TABLE).Attributes.has('contoso_note'), 'and its column is created');
});

test('a table create whose answer is lost and whose first read-back lags is read again, found and adopted: one create', async () => {
  const w = world('lagging', lose('land', first(1, tableRead, missing)));
  const step = await build(w);
  assert.equal(step.error, undefined, step.error && step.error.message);
  assert.equal(step.value.result.ok, true);
  assert.deepEqual(creates(w), ['create'], w.log.join('\n'));
  assert.deepEqual(w.log.slice(w.log.indexOf('create') + 1, w.log.indexOf('create') + 3), ['read 404', 'read present'], w.log.join('\n'));
  assert.deepEqual(retriesOf(step), []);
});

for (const [label, how, afterCreate, why] of [
  ['did not land', 'drop', () => undefined, 'it reads missing'],
  ['landed, the read lagging past the read-back', 'land', first(3, tableRead, missing), 'it reads missing'],
  ['cannot be read back', 'land', first(3, tableRead, () => json(400, { error: { code: '0x80040216', message: 'An unexpected error occurred.' } })), 'the read fails'],
]) {
  test(`a table create whose answer is lost and that ${label} stops the build when ${why}: the create is not sent again, and the re-run converges with none twice`, async () => {
    const w = world(label.replace(/\W+/g, '-'), lose(how, afterCreate));
    const step = await build(w);
    assert.ok(step.error, 'the build stops');
    assert.deepEqual(creates(w), [how === 'drop' ? 'create (dropped)' : 'create'], w.log.join('\n'));
    assert.deepEqual(retriesOf(step), [], 'the build is not run again');
    assert.equal(w.org.metadata.tables.has(TABLE), how === 'land');

    // The maker's re-run: the read answers what is there, and the table is created only when it is not.
    const again = await build(w);
    assert.equal(again.error, undefined, again.error && again.error.message);
    assert.equal(again.value.result.ok, true);
    assert.equal(creates(w).length, how === 'drop' ? 2 : 1, w.log.join('\n'));
    assert.ok(w.org.metadata.tables.get(TABLE).Attributes.has('contoso_note'));
  });
}
