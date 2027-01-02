'use strict'; // @test area=teardown layer=root kind=behaviour
// REAL-BUNDLE tests of a business rule's delete that Dataverse answers HTTP 500 `0x80040251` "There is no active transaction" (live: 6 of 182 deletes of a rule's
// rows, and the same delete sent again worked). One such answer used to end the teardown with the rule's table and the solution kept. The answer does not say
// whether the delete ran, so the row is read again before every re-send: gone is done, and a row that somebody changed meanwhile is left alone - also one changed
// after that read, since the re-send is conditional on the version it read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeDataverse } = require('../helpers/fake-dataverse.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { clientAnsweringLook } = require('../helpers/teardown-preflight-answers.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');

const ENV = 'https://contoso.crm.dynamics.com';
const RULE = '6f3c1b2a-0000-4000-8000-00000000a001';
const COPY = '6f3c1b2a-0000-4000-8000-00000000a002';
const SPEC = {
  solution: { uniqueName: 'ContosoApp', friendlyName: 'Contoso', publisherPrefix: 'new' },
  entities: [{ schemaName: 'new_Order', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
  businessRules: [{ name: 'Lock closed orders', entity: 'new_Order' }],
};
const odata = (status, code, message) => ({ status, headers: {}, body: { error: { code, message } } });
const LOST = odata(500, '0x80040251', 'There is no active transaction. This error is usually caused by custom plug-ins that ignore errors from service calls and continue processing.');
const list = (value, more = {}, status = 200) => ({ status, headers: {}, body: { ...more, value } });

// `deletes[id]`: what the next deletes of that row answer, before they do anything; `{ done: true }` runs the delete and answers LOST all the same. `active`: whether
// the rule runs, with its activated copy. `reread(id, nth, rows)`: an answer of its own for the nth read of one row by its id; it may change the row first.
// `race(id, nth, rows)`: runs right before the nth delete of a row is looked at.
// `switches`: what the next switch-offs answer, each before it does anything; `{ done: true }` runs it and answers a 500 all the same.
// `tables`: what the next deletes of the rule's table answer.
async function world({ deletes = {}, switches = [], tables = [], active = true, reread = () => null, race = () => {} } = {}) {
  const fake = createFakeDataverse({ entities: { new_order: { attributes: { new_name: 'String' } } } });
  const rows = new Map([[RULE, { type: 1, statecode: active ? 1 : 0, version: 10 }], ...(active ? [[COPY, { type: 2, statecode: 1, version: 20, _parentworkflowid_value: RULE }]] : [])]);
  const state = { rows, table: true, sent: [], waits: [] };
  const reads = {};
  const asked = {};
  const shown = ([workflowid, { version, ...row }]) => ({ '@odata.etag': `W/"${version}"`, workflowid, ...row });
  const answer = (method, url, body, options) => {
    const at = decodeURIComponent(url.replace(/\+/g, ' ')).replace(/^.*\/api\/data\/v[\d.]+/, '');
    const held = options && options.headers && options.headers['If-Match'];
    state.sent.push(`${method} ${at.replaceAll(RULE, '<rule>').replaceAll(COPY, '<copy>')}${held ? ` if ${held}` : ''}`);
    const id = (/^\/workflows\(([0-9a-f-]{36})\)/.exec(at) || [])[1];
    if (id && method === 'PATCH') {
      const own = switches.shift();
      if (own && !own.done) return own;
      for (const [key, row] of rows) if (key === id || row._parentworkflowid_value === id) { Object.assign(row, body); row.version += 1; }
      return own ? odata(500, '0x80040216', 'An unexpected error occurred.') : { status: 204, headers: {}, body: {} };
    }
    if (id && method === 'DELETE') {
      asked[id] = (asked[id] || 0) + 1;
      race(id, asked[id], rows);
      const own = (deletes[id] || []).shift();
      if (own && !own.done) return own;
      const had = rows.get(id);
      if (!had) return odata(404, '0x80040217', `Entity 'workflow' With Id = ${id} Does Not Exist`);
      if (held && held !== `W/"${had.version}"`) return odata(412, '0x80060882', "The version of the existing record doesn't match the RowVersion property provided.");
      if (had.type === 2 && rows.has(had._parentworkflowid_value)) return odata(405, '0x80040227', 'Cascade Delete failed due to cascade restrict relation.');
      rows.delete(id);
      return own ? LOST : { status: 204, headers: {}, body: {} };
    }
    const one = (/^\/workflows\?.*workflowid eq ([0-9a-f-]{36})/.exec(at) || [])[1];
    if (one) {
      reads[one] = (reads[one] || 0) + 1;
      return reread(one, reads[one], rows) || list([...rows].filter(([key]) => key === one).map(shown));
    }
    if (at.startsWith('/workflows?')) return list(at.includes("name eq 'Lock closed orders'") ? [...rows].map(shown) : []);
    if (method === 'DELETE' && at.startsWith("/EntityDefinitions(LogicalName='new_order')")) {
      if (tables.length) return tables.shift(); state.table = false; return { status: 204, headers: {}, body: {} }; }
    if (at.startsWith('/EntityDefinitions?')) return list(state.table ? [{ LogicalName: 'new_order', SchemaName: 'new_Order', EntitySetName: 'new_orders', IsCustomEntity: true }] : []);
    return null;
  };
  const httpClient = { ...fake.httpClient };
  for (const verb of ['get', 'delete']) httpClient[verb] = async (url, options) => answer(verb.toUpperCase(), url, undefined, options) || fake.httpClient[verb](url, options);
  httpClient.patch = async (url, body, options) => answer('PATCH', url, body) || fake.httpClient.patch(url, body, options);
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('teardown-rule-')), instanceUrl: ENV, httpClient: clientAnsweringLook(httpClient) });
  await sdk.initWorkspace();
  // The waits between sends are real timers, which no test sits through.
  const delay = global.setTimeout;
  global.setTimeout = (fn, ms, ...rest) => { if (ms >= 1000 && ms <= 30000) state.waits.push(ms); return delay(fn, ms >= 1000 && ms <= 30000 ? 0 : ms, ...rest); };
  try { state.result = await runTeardown(SPEC, { apply: true }, { sdk, emit: () => {} }); } finally { global.setTimeout = delay; }
  state.ofRules = state.sent.filter((line) => line.includes('/workflows(') || /workflowid eq <(rule|copy)>/.test(line)).map((line) => line.replace(/^GET .*workflowid eq (<\w+>).*$/, 'read $1').replace(/^(\w+) \/workflows\((<\w+>)\).*?( if .*)?$/, (_, method, row, held = '') => `${method} ${row}${held}`));
  return state;
}
const finished = (s) => assert.deepEqual([s.result.errors, s.rows.size, s.table], [[], 0, false], JSON.stringify(s.sent, null, 1));
// The rule's step failed: its table is kept, with the rows that are left, for a run again.
const stopped = (s, words) => {
  assert.deepEqual(s.result.errors.map((e) => e.step), ['business rule "Lock closed orders" (new_order)']);
  assert.match(s.result.errors[0].message, /There is no active transaction/, 'the answer itself is still said');
  if (words) assert.match(s.result.errors[0].message, words);
  assert.equal(s.table, true);
};

test('REAL BUNDLE: a teardown whose rule deletes are answered reads and sends nothing more than before', async () => {
  const s = await world();
  finished(s);
  assert.deepEqual(s.ofRules, ['PATCH <rule>', 'DELETE <rule>', 'DELETE <copy>']);
  assert.deepEqual(s.waits, []);
});

test('REAL BUNDLE: the delete of a rule answered "no active transaction" is sent again once the rule is read unchanged, and the run finishes', async () => {
  const s = await world({ deletes: { [RULE]: [LOST] } });
  finished(s);
  assert.deepEqual(s.ofRules, ['PATCH <rule>', 'DELETE <rule>', 'read <rule>', 'read <rule>', 'DELETE <rule> if W/"11"', 'DELETE <copy>']);
  assert.deepEqual(s.waits, [1000]);
});

test('REAL BUNDLE: a rule that is not running needs one read, since its version was read with it', async () => {
  const s = await world({ active: false, deletes: { [RULE]: [LOST] } });
  finished(s);
  assert.deepEqual(s.ofRules, ['DELETE <rule>', 'read <rule>', 'DELETE <rule> if W/"10"']);
});

test('REAL BUNDLE: so is the delete of its activated copy', async () => {
  const s = await world({ deletes: { [COPY]: [LOST, LOST] } });
  finished(s);
  assert.deepEqual(s.ofRules, ['PATCH <rule>', 'DELETE <rule>', 'DELETE <copy>', 'read <copy>', 'read <copy>', 'DELETE <copy> if W/"21"', 'read <copy>', 'DELETE <copy> if W/"21"']);
  assert.deepEqual(s.waits, [1000, 2000]);
});

test('REAL BUNDLE: a delete that ran although it was answered so is done: nothing is sent again', async () => {
  const s = await world({ deletes: { [RULE]: [{ done: true }], [COPY]: [{ done: true }] } });
  finished(s);
  assert.deepEqual(s.ofRules, ['PATCH <rule>', 'DELETE <rule>', 'read <rule>', 'DELETE <copy>', 'read <copy>']);
  assert.deepEqual(s.result.deleted.businessRules, [RULE, COPY]);
});

test('REAL BUNDLE: it is sent four times at most, and the step then fails as it did', async () => {
  const s = await world({ deletes: { [RULE]: [LOST, LOST, LOST, LOST, LOST] } });
  stopped(s);
  assert.equal(s.ofRules.filter((line) => line.startsWith('DELETE <rule>')).length, 4);
  assert.deepEqual(s.waits, [1000, 2000, 4000]);
  assert.equal(s.rows.size, 2);
});

const changed = (at, change) => (id, nth, rows) => { if (id === RULE && nth === at) Object.assign(rows.get(RULE), change); return null; };
for (const [what, options, words] of [
  ['somebody saved it during the wait', { reread: changed(2, { version: 99 }) }, /not sent again: the rule was changed meanwhile/],
  ['somebody saved it before the delete was answered', { active: false, reread: changed(1, { version: 99 }) }, /not sent again: the rule was changed meanwhile/],
  ['somebody switched it on', { reread: changed(1, { statecode: 1 }) }, /not sent again: the rule was changed meanwhile/],
  ['the read is denied', { reread: () => odata(403, '0x80040220', 'Principal user is missing prvReadWorkflow privilege') }, /not sent again: the rule could not be read again/],
  ['the read fails', { reread: () => { throw new Error('socket hang up'); } }, /not sent again: the rule could not be read again/],
  ['an empty page that is not the last', { reread: () => list([], { '@Microsoft.Dynamics.CRM.morerecords': true }) }, /not sent again: the rule could not be read again/],
  ['an empty partial answer', { reread: () => list([], {}, 206) }, /not sent again: the rule could not be read again/],
  ['a row without its version', { reread: () => list([{ workflowid: RULE, statecode: 0 }]) }, /not sent again: the rule could not be read again/],
]) {
  test(`REAL BUNDLE: a rule is not deleted again when the read before it does not show it unchanged: ${what}`, async () => {
    const s = await world({ deletes: { [RULE]: [LOST] }, ...options });
    stopped(s, words);
    assert.equal(s.ofRules.filter((line) => line.startsWith('DELETE <rule>')).length, 1);
    assert.equal(s.rows.has(RULE), true);
  });
}

// Between the read and the re-send: the condition holds what the read cannot.
test('REAL BUNDLE: a rule saved after the read and before the re-send is not deleted, and the step says why', async () => {
  const s = await world({ deletes: { [RULE]: [LOST] }, race: (id, nth, rows) => { if (id === RULE && nth === 2) rows.get(RULE).version = 99; } });
  assert.deepEqual(s.result.errors.map((e) => e.step), ['business rule "Lock closed orders" (new_order)']);
  assert.match(s.result.errors[0].message, /There is no active transaction.* not deleted again: the rule was changed meanwhile/);
  assert.deepEqual([s.rows.has(RULE), s.rows.has(COPY), s.table], [true, true, true]);
  assert.deepEqual(s.ofRules.slice(-2), ['read <rule>', 'DELETE <rule> if W/"11"'], 'and it is not sent a third time');
});

test('REAL BUNDLE: a rule that somebody else deleted after the read is gone, and the run goes on', async () => {
  const s = await world({ deletes: { [RULE]: [LOST] }, race: (id, nth, rows) => { if (id === RULE && nth === 2) rows.delete(RULE); } });
  finished(s);
});

test('REAL BUNDLE: another answer to the re-send fails the step with its own words, and is not sent again', async () => {
  for (const [answer, words] of [[odata(403, '0x80040220', 'Principal user is missing prvDeleteWorkflow privilege'), /HTTP 403 .*prvDeleteWorkflow/], [{ status: 202, headers: {}, body: {} }, /HTTP 202/]]) {
    const s = await world({ deletes: { [RULE]: [LOST, answer] } });
    assert.match(s.result.errors[0].message, words);
    assert.equal(s.ofRules.filter((line) => line.startsWith('DELETE <rule>')).length, 2);
    assert.equal(s.table, true);
  }
});

test('REAL BUNDLE: every other answer to the delete of a rule is sent once, and nothing is read for it', async () => {
  for (const answer of [odata(500, '0x80040216', 'An unexpected error occurred.'), odata(500, '0x80044150', LOST.body.error.message), odata(503, '0x80040251', LOST.body.error.message), odata(400, '0x80040251', LOST.body.error.message)]) {
    const s = await world({ deletes: { [RULE]: [answer] } });
    assert.deepEqual(s.ofRules, ['PATCH <rule>', 'DELETE <rule>'], JSON.stringify(answer));
    assert.equal(s.result.errors.length, 1);
    assert.equal(s.table, true);
  }
});

// The switch-off a running rule needs before its delete. Live: answered HTTP 429 while another job was changing the environment, and not started.
const LOCKED = odata(429, '0x80071151', 'Cannot start the requested operation [WorkflowSetState] because there is another [Publish] running at this moment. Use Solution History for more details.');
const leftOn = (s, words) => {
  assert.deepEqual(s.result.errors.map((e) => e.step), ['business rule "Lock closed orders" (new_order)']);
  assert.match(s.result.errors[0].message, words);
  assert.equal(s.sent.some((line) => line.startsWith('DELETE')), false, 'neither the rule, nor its copy, nor its table');
  assert.deepEqual([...s.rows.values()].map((row) => row.statecode), [1, 1]);
};

test('REAL BUNDLE: a rule whose switch-off was not started, as something else was changing the environment, is switched off after a wait and deleted', async () => {
  const s = await world({ switches: [LOCKED, LOCKED] });
  finished(s);
  assert.deepEqual(s.ofRules, ['PATCH <rule>', 'PATCH <rule>', 'PATCH <rule>', 'DELETE <rule>', 'DELETE <copy>']);
  assert.deepEqual(s.waits, [5000, 15000]);
});

test('REAL BUNDLE: a rule that could not be switched off is not deleted, and the run says so', async () => {
  const locked = await world({ switches: [LOCKED, LOCKED, LOCKED, LOCKED] });
  leftOn(locked, /another \[Publish\] running.*The rule could not be switched off, as something else was changing the environment, so it was not deleted\. Run the teardown again\.$/);
  assert.deepEqual(locked.waits, [5000, 15000, 30000]);
  const refused = await world({ switches: [odata(403, '0x80040220', 'missing prvActivateBusinessRule')] });
  leftOn(refused, /missing prvActivateBusinessRule\. The rule could not be switched off, so it was not deleted\./);
  assert.deepEqual(refused.waits, []);
});

test('REAL BUNDLE: a switch-off that failed and was done all the same is followed by the delete', async () => {
  const s = await world({ switches: [{ done: true }] });
  finished(s);
  assert.deepEqual(s.ofRules, ['PATCH <rule>', 'read <rule>', 'DELETE <rule>', 'DELETE <copy>']);
});

// Any other delete answered 429. `asked`: its Retry-After, as the HTTP client hands it on (transport/http-client.js HTTP_RETRY_AFTER).
const busy = (asked = 0, code = '0x80071151') => {
  const answer = odata(429, code, 'Cannot start the requested operation [Delete] because there is another [Publish] running at this moment.');
  if (asked) Object.defineProperty(answer.body, Symbol.for('power-platform-skills.http-retry-after'), { value: { askedMs: asked, notBefore: 0 } });
  return answer;
};
const tableDeletes = (s) => s.sent.filter((line) => line.startsWith('DELETE /EntityDefinitions')).length;

test('REAL BUNDLE: a delete that was not started, as something else was changing the environment, is sent again after the time it asks for', async () => {
  const s = await world({ tables: [busy(), busy(20000)], deletes: { [RULE]: [busy(7000)] } });
  finished(s);
  assert.equal(tableDeletes(s), 3);
  assert.deepEqual(s.waits, [7000, 5000, 20000]);
});

test('REAL BUNDLE: it is sent again three times at most, and not at all when it asks for minutes or the client has waited it out', async () => {
  for (const [what, tables, sends, waits] of [
    ['always busy', [busy(), busy(), busy(), busy()], 4, [5000, 15000, 30000]],
    ['asks for three minutes', [busy(180000)], 1, []],
    ['a service protection limit, which the HTTP client has waited out', [busy(4000, '0x80072322')], 1, []],
  ]) {
    const s = await world({ tables });
    assert.equal(s.result.ok, false, what);
    assert.deepEqual([tableDeletes(s), s.waits, s.table], [sends, waits, true], what);
    assert.match(s.result.errors[0].message, /HTTP 429/, what);
  }
});
