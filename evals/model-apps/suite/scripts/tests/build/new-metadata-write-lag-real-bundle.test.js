'use strict'; // @test area=build layer=root kind=behaviour
// THE RULE (engine/features/tables/new-metadata-lag.js writeLater): a write the service refuses because it does not know a table or a column yet, which THIS build made a moment ago, is sent
// again as it was; every other refusal is final. The answers are the ones seen live in first builds, over the real SDK and the plugin's own client. Off: the build stops with the service's
// text, or runs again whole and stops at an edit of its own that nobody sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const { answer, cut } = require('../helpers/publish-once-env.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { world, finished, NOT_CACHED, NO_TABLE } = require('../helpers/new-lag-world.js');

const NO_COLUMN = (table, column, code = '0x80040303') => answer(400, code, `The column, fetchxml, has invalid fetch.  Error : '${table}' entity doesn't contain attribute with Name = '${column}' and NameMapping = 'Logical' (look up attribute by name is case-sensitive).orgIndex: 41, id: 11111111-0000-4000-8000-000000000001, logicalName: ${table}`);
const NO_TYPE = () => answer(400, '0x80040203', 'Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml');
const PROJECT = 'contoso_project';
const OF_PROJECT = /"(?:returnedtypecode|objecttypecode)":"contoso_project"/;
const VIEWS = /^\/savedqueries$/, VIEW = /^\/savedqueries\(/;
const raw = /MetadataCache|invalid fetch|HTTP 400 from/;
const APPROVED = { authorize: KITCHEN_SINK_GRANT_KEYS, allowDestructive: true };
const again = 'Run the same command again in a few minutes: it goes on from what is already there. If it stops here again, check in Power Apps that the table, and the column or lookup, are still there.';
const declared = (s) => s.views.forEach((v, i) => Object.assign(v, { reconcile: 'declared', key: `v${i}` }));

// Every write after the tables that can get such an answer: the first one of its kind is refused twice.
const WRITES = [
  ['a view', { when: VIEWS, body: OF_PROJECT, how: () => NO_TABLE(PROJECT) }],
  ['a view, by a column of a table', { when: VIEWS, body: OF_PROJECT, how: () => NO_COLUMN(PROJECT, 'contoso_due') }],
  ['a declared view', { when: VIEWS, body: OF_PROJECT, how: () => NO_TABLE(PROJECT) }, declared],
  ['a default view, by a column', { when: VIEW, methods: ['PATCH'], how: () => NO_COLUMN(PROJECT, 'contoso_email') }],
  ['a default view, by a column no wrapper names', { when: VIEW, methods: ['PATCH'], how: () => NO_COLUMN(PROJECT, 'contoso_email', '0x80041103') }],
  ['a default view, by the table its request names', { when: VIEW, methods: ['PATCH'], how: NO_TYPE }],
  ['a view, by a lookup', { when: VIEWS, body: /contoso_task/, how: () => NO_COLUMN('contoso_task', 'contoso_projectid') }],
  ['a view, by the id column of a table', { when: VIEWS, body: OF_PROJECT, how: () => NO_COLUMN(PROJECT, 'contoso_projectid') }],
  ['a view, by the name column of a table', { when: VIEWS, body: OF_PROJECT, how: () => NO_COLUMN(PROJECT, 'contoso_name') }],
  ['a view, by the id of a table', { when: VIEWS, body: OF_PROJECT, how: (n, forward, req, w) => NOT_CACHED(w.tableId(PROJECT)) }],
  ['a chart', { when: /^\/savedqueryvisualizations$/, how: () => NO_TABLE(PROJECT) }],
  ['a chart, by a column no wrapper names', { when: /^\/savedqueryvisualizations$/, body: /"contoso_project"/, how: () => NO_COLUMN(PROJECT, 'contoso_due', '0x80041103') }],
  ['a form', { when: /^\/systemforms$/, body: OF_PROJECT, how: () => NO_TABLE(PROJECT) }],
  ['a form, by a column', { when: /^\/systemforms$/, body: OF_PROJECT, how: () => NO_COLUMN(PROJECT, 'contoso_due') }],
  ['a command', { when: /^\/appactions$/, how: () => NO_TABLE(PROJECT) }],
  ['an alternate key', { when: /^\/EntityDefinitions\(.*\)\/Keys$/, how: () => NO_TABLE(PROJECT) }],
  ['the components of the app', { when: /^\/AddAppComponents$/, how: () => NO_TABLE(PROJECT) }],
  ['a relationship, by name', { when: /^\/RelationshipDefinitions$/, how: () => NO_TABLE(PROJECT) }],
  ['sample rows, by name', { when: /^\/contoso_projects\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/, how: () => NO_TABLE(PROJECT) }],
];
for (const [what, fault, change] of WRITES) {
  test(`${what}: refused because the service does not know yet what this build made, the same request is sent again after a wait and the build goes on`, async () => {
    const w = world(change);
    const refused = [];
    const run = await w.run({ ...fault, times: 2, how: (n, forward, req) => { refused.push(`${req.url} ${req.body}`); return refused[0] === refused[n - 1] || n === 1 ? fault.how(n, forward, req, w) : forward(); } });
    finished(run);
    assert.doesNotMatch(run.said, raw);
    assert.match(run.said, /Dataverse does not know (?:column contoso_\w+ of )?table contoso_\w+ yet, which this build made a moment ago/);
    assert.equal((run.said.match(/\u25b6 data-model/g) || []).length, 1, 'the build does not run again');
    assert.ok(run.waits.length >= 1 && run.waits[0] >= 1000 && run.waits[0] <= 1250, String(run.waits));
    const [url, body] = [refused[0].slice(0, refused[0].indexOf(' ')), refused[0].slice(refused[0].indexOf(' ') + 1)];
    const where = decodeURIComponent(new URL(url).pathname).replace(/^\/api\/data\/v9\.\d/, '');
    assert.ok(run.posts({ test: (x) => x === where }).filter((r) => r.body === body).length >= 2, 'the same request');
  });
}

// Off (a column known only by its table): the build stops, where the column is as new as a table is.
test('a column this build added to a table that was there is new as well', async () => {
  const w = world();
  finished(await w.run());
  const spec = kitchenSinkSpec();
  spec.entities[0].columns.push({ schemaName: 'contoso_extra', displayName: 'Extra', type: 'Integer' });
  spec.views[0].columns.push('contoso_extra');
  const edit = { when: VIEW, methods: ['PATCH'], body: /contoso_extra/, how: () => NO_COLUMN(PROJECT, 'contoso_extra') };
  const stopped = await w.run({ ...edit, times: Infinity }, { ...APPROVED, spec });
  assert.equal(stopped.halt && stopped.halt.code, 'metadata-not-ready', stopped.halt && stopped.halt.message);
  assert.equal(stopped.met, 5);
  // Off (the edit left in the workspace): this run stops at it, since what the first one saved was published and moved the view.
  finished(await w.run(null, { ...APPROVED, spec }));
});

// Two views of one table are refused side by side. Off (each counts): the fifth refusal stops the build.
test('writes refused side by side for one table wait together, and one table has one budget for the whole build', async () => {
  const w = world();
  const run = await w.run({ when: VIEWS, body: /"returnedtypecode":"contoso_task"/, times: 6, hold: 60, how: () => NO_TABLE('contoso_task') });
  finished(run);
  assert.equal(run.met, 6);
  assert.ok(run.waits.length <= 4, `six refusals took ${run.waits.length} waits`);

  const v = world();
  let seen = 0;
  const both = await v.run({ when: /^\/(?:RelationshipDefinitions|savedqueryvisualizations)$/, times: Infinity, how: (n, forward, req) => {
    if (/Relationship/.test(req.url)) { seen += 1; return seen <= 3 ? NOT_CACHED(v.tableId(PROJECT)) : forward(); }
    return NO_TABLE(PROJECT);
  } });
  assert.equal(both.halt && both.halt.code, 'metadata-not-ready');
  assert.equal(both.posts(/^\/savedqueryvisualizations$/).length, 2, 'three waits went to the relationship, so one is left');
});

test('when the time is up the build stops in plain words, and the same command finishes it', async () => {
  for (const [what, fault] of WRITES.filter(([name]) => ['a view', 'a default view, by a column', 'a chart', 'a form', 'a command', 'an alternate key', 'the components of the app'].includes(name))) {
    const w = world();
    const run = await w.run({ ...fault, times: Infinity });
    assert.deepEqual([run.halt && run.halt.code, run.halt && run.halt.retry], ['metadata-not-ready', 'never'], `${what}: ${run.halt && run.halt.message}`);
    assert.match(run.halt.message, /^[\w-]+ failed: Dataverse has not caught up with (?:column contoso_email of )?table contoso_project, which this build made a moment ago: it refused \d+ request\(s\) in \d+ seconds \(HTTP 400 0x800\w+\), and nothing of them was written\. /);
    assert.ok(run.halt.message.includes(again) && !raw.test(run.halt.message), run.halt.message);
    assert.equal(run.waits.length, 4, what);
    finished(await w.run(null, APPROVED));
  }
});

test('any other refusal is final: the request is sent once, and nothing waits', async () => {
  const text = (given) => JSON.parse(given.body).error.message;
  // `sends`: a column the spec declares and the service does not show has always run the whole build again, three times (retry-policy.js).
  for (const [what, how, before, sends = 1] of [
    ['a column the spec misspells', () => NO_COLUMN(PROJECT, 'contoso_emial')],
    ['a column of another table', () => NO_COLUMN('contoso_tag', 'contoso_email')],
    ['a table this build did not make', () => NO_TABLE('contoso_other')],
    ['a table that was there before', () => NO_TABLE(PROJECT), true],
    ['a column that was there before', () => NO_COLUMN(PROJECT, 'contoso_due'), true, 4],
    ['a new table the request is not about', () => NO_TABLE('contoso_tag')],
    ['a new column of a table the request is not about', () => NO_COLUMN('contoso_tag', 'contoso_label'), false, 4],
    ['the words with another code', () => answer(400, '0x80040216', text(NO_TABLE(PROJECT)))],
    ['the code with other words', () => answer(400, '0x80041102', "The entity with ObjectTypeCode = 10021 was not found in the MetadataCache.LazyDynamicMetadataCache with version 1")],
    ['another status', () => ({ ...NO_TABLE(PROJECT), statusCode: 403 })],
    ['an answer that is cut', () => ({ ...NO_TABLE(PROJECT), body: NO_TABLE(PROJECT).body.slice(0, -30) })],
  ]) {
    const w = world();
    const spec = kitchenSinkSpec();
    if (before) { const first = kitchenSinkSpec(); first.views = []; first.dashboards = []; first.charts = []; first.forms = first.forms.filter((f) => !f.subgrids); first.personas = []; first.appShell.areas[0].groups[0].subAreas = first.appShell.areas[0].groups[0].subAreas.filter((a) => !a.dashboard); finished(await w.run(null, { spec: first })); }
    const run = await w.run({ when: VIEWS, body: /Open Projects/, how, times: Infinity }, { ...APPROVED, spec });
    assert.equal(run.halt && run.halt.phase, 'views', `${what}: ${run.halt && run.halt.message}`);
    assert.notEqual(run.halt.code, 'metadata-not-ready', what);
    assert.deepEqual([run.posts(VIEWS, /Open Projects/).length, run.waits], [sends, []], what);
  }
});

test('a write sent again whose answer is then lost is not sent a third time', async () => {
  const w = world();
  const run = await w.run({ when: VIEWS, body: /Open Projects/, times: 2, how: async (n, forward) => { if (n === 1) return NO_TABLE(PROJECT); await forward(); throw cut(); } });
  assert.ok(run.posts(VIEWS, /Open Projects/).length === 2, String(run.posts(VIEWS, /Open Projects/).length));
  assert.equal([...w.org.rowsOf('savedqueries').values()].filter((r) => r.data.name === 'Open Projects').length, 1);
});

// The answers of a service that lost its way before it carried a request out, or after: a 408 says nothing of which. The client's caller sends the request again; the 400 it then gets says
// nothing of the first send. Off (a 408 taken for a refusal): the request goes out a third time.
test('a write that was answered 408 before is not sent again for the lag', async () => {
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const answers = [answer(408, '0x80040216', 'Timed out.'), NO_TABLE(PROJECT)];
  const client = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 'token', request: async () => answers.shift(), sleep: async () => {} });
  const send = () => client.post('https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries', { name: 'v', returnedtypecode: PROJECT }, {});
  const history = (given) => given.body[Symbol.for('power-platform-skills.http-send-history')].earlierAmbiguous;
  assert.deepEqual([history(await send()), history(await send())], [false, true]);
});

// Off (the hook left on the session): a write of the same session after the build waits, and is sent five times, on the word of a build that is over.
test('what the session writes after the build is not judged by what the build made', async () => {
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  for (const stops of [false, true]) {
    const org = createLifecycleOrg();
    const forward = org.request;
    let over = false;
    let sent = 0;
    org.request = async (req) => {
      if (stops && !over && /\/savedqueryvisualizations$/.test(new URL(req.url).pathname)) return answer(400, '0x80040216', 'No.');
      if (!over || !/\/savedqueries$/.test(new URL(req.url).pathname) || req.method !== 'POST') return forward(req);
      sent += 1;
      return NO_TABLE(PROJECT);
    };
    const sdks = [];
    const harness = createLifecycleHarness(org, require('../helpers/temp-dirs.js').makeTempDir('write-lag-'), { createMakerSdk: (...args) => { const sdk = createMakerSdk(...args); sdks.push(sdk); return sdk; } });
    const halt = await harness.build(kitchenSinkSpec()).then(() => null, (error) => error);
    assert.equal(Boolean(halt), stops, halt && halt.message);
    over = true;
    for (const sdk of sdks) {
      sent = 0;
      const given = await requestClientOf(sdk).post('/savedqueries', { name: 'v', returnedtypecode: PROJECT });
      assert.deepEqual([given.status, sent], [400, 1]);
    }
  }
});

// An edit of the default view's copy while its last PATCH is out: by the session itself, whose turn comes once the push is over, or by another process. Off (the copy read anew whatever it
// holds): the edit is gone.
test('an edit made to the workspace copy while a refused PATCH was out stays there', async () => {
  const { dropRefusedEdits, writeLater } = require('../../../../../../plugins/model-apps/engine/features/tables/new-metadata-lag.js');
  const id = '11111111-0000-4000-8000-000000000001';
  const url = `https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries(${id})`;
  const HISTORY = Symbol.for('power-platform-skills.http-send-history');
  const refused = () => ({ status: 400, body: Object.defineProperty(JSON.parse(NO_TABLE(PROJECT).body), HISTORY, { value: { sends: 1, earlierAmbiguous: false } }) });
  const rules = { limit: 1, spent: () => false, wait: async () => true };
  for (const [edited, kept] of [[null, false], ['another draft', true]]) {
    const copies = { views: 'the refused draft' };
    const edits = [];
    const last = async () => { if (edited) copies.views = edited; return refused(); };
    const out = await writeLater(refused(), 'patch', [url, { returnedtypecode: PROJECT }], last, { createdTables: new Set([PROJECT]), refusedEdits: edits, copyOf: async (folder) => copies[folder] || null, rules, takeLag: () => ({ now: () => 0 }) });
    assert.equal(out.status, 400);
    const read = [];
    await dropRefusedEdits({ getArtifact: async () => ({}), fetchArtifact: async (...args) => { read.push(args); } }, edits);
    assert.deepEqual(read, kept ? [] : [['view', id, { overwrite: true }]]);
  }
});

// Three requests wait together and are sent side by side for 20, 50 and 30 seconds: that is 50 seconds of the table's budget. Off (only the first one's own time counted): 20.
test('what requests that waited together took is the longest of them', async () => {
  const { writeLater } = require('../../../../../../plugins/model-apps/engine/features/tables/new-metadata-lag.js');
  const { waitsFor } = require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js');
  const HISTORY = Symbol.for('power-platform-skills.http-send-history');
  const refused = () => ({ status: 400, body: Object.defineProperty(JSON.parse(NO_TABLE(PROJECT).body), HISTORY, { value: { sends: 1, earlierAmbiguous: false } }) });
  const createdTables = new Set([PROJECT]);
  let clock = 0;
  const due = [];
  const rules = { limit: 4, spent: () => false, wait: async () => { await new Promise((resolve) => { setImmediate(resolve); }); return true; } };
  const all = [20000, 50000, 30000].map((takes) => writeLater(refused(), 'post', ['https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries', { returnedtypecode: PROJECT }],
    () => new Promise((resolve) => { due.push([takes, resolve]); }), { createdTables, refusedEdits: [], copyOf: async () => null, rules, takeLag: () => ({ now: () => clock }) }));
  for (let turns = 0; due.length < 3 && turns < 1000; turns += 1) await new Promise((resolve) => { setImmediate(resolve); });
  for (const [takes, resolve] of due.sort(([a], [b]) => a - b)) { clock = takes; resolve({ status: 204 }); await new Promise((next) => { setImmediate(next); }); }
  await Promise.all(all);
  assert.equal(waitsFor(createdTables).get(PROJECT).spentMs, 50000);
});

// A table removed meanwhile is answered in the words of one the service is late with. Off: the stop promises that the same command finishes the build.
test('the stop promises nothing it cannot know, and names the rows that have to go whatever the insert was refused for', async () => {
  const w = world((s) => { s.sampleData.contoso_project = [{ contoso_name: 'Apollo' }, { contoso_headcount: 7 }]; });
  const run = await w.run({ when: /^\/contoso_tasks\/Microsoft/, times: Infinity, how: () => NO_TABLE('contoso_task') });
  assert.equal(run.halt && run.halt.code, 'metadata-not-ready', run.halt && run.halt.message);
  assert.doesNotMatch(run.halt.message, /finishes the build/);
  assert.match(run.halt.message, /^sample-data failed: sample rows of contoso_task are not there yet\. Dataverse has not caught up with table contoso_task, .* First remove the sample rows of contoso_project\. Then run the same command again/);
  for (const id of [...w.org.rowsOf('contoso_projects').keys()]) w.org.rowsOf('contoso_projects').delete(id);
  finished(await w.run(null, APPROVED));
  const v = world();
  const gone = await v.run({ when: /^\/savedqueryvisualizations$/, times: Infinity, how: () => NO_TABLE(PROJECT) });
  assert.doesNotMatch(gone.halt.message, /finishes the build/);
  assert.match(gone.halt.message, /If it stops here again, check in Power Apps that the table, and the column or lookup, are still there\./);
});
