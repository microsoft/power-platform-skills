'use strict'; // @test area=engine-core layer=root kind=behaviour
// The bare-V8 write harness (helpers/hosted-write-host.js) end to end: the engine's write root, running in a bare V8 context
// over in-memory ports, sends one create, one update and one create whose answer is lost after the server applied it — and
// the run is judged from what a hosted proof can see: the answers, the dispatch records and what the server holds.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostedWriteHost } = require('./helpers/hosted-write-host.js');

test('hosted write: a create, an update and a create whose answer was lost run on bare V8 — the lost one is marked possibly applied, and its dispatch is on record', async () => {
  const host = createHostedWriteHost({ operation: 'app.build' });
  const dv = host.views.dataverse;

  const account = host.verbs.create('accounts', { body: { name: 'Contoso' } });
  const created = await dv.post(host.url('accounts'), { name: 'Contoso' });
  assert.equal(created.status, 204);
  assert.equal(created.headers['odata-entityid'], host.url(`accounts(${account})`));
  const etag = created.headers.etag;

  host.verbs.update('accounts', account, { ifMatch: etag, body: { name: 'Contoso Ltd' } });
  const updated = await dv.patch(host.url(`accounts(${account})`), { name: 'Contoso Ltd' }, { headers: { 'If-Match': etag } });
  assert.equal(updated.status, 204);

  // A form create (a row create the engine sends once): the server applies it and the connection resets before any answer.
  const form = host.verbs.create('systemforms', { answer: 'drop' });
  const lost = await dv.post(host.url('systemforms'), { formid: form, name: 'Main' }).then(() => null, (error) => error);
  assert.ok(lost !== null && !(lost instanceof Error), 'rejected with an error the bare realm made, not one of this realm');
  assert.equal(lost[host.marks.CREATE_ANSWER_LOST], true, 'the engine reads a lost create answer as possibly applied, never as failed');

  const judged = await host.end();
  assert.equal(judged.status, 'ok');
  assert.deepEqual(judged.attempts.map((a) => `${a.method} ${a.url.replace(/^.*\/v9\.0\//, '')}`), ['POST accounts', `PATCH accounts(${account})`, 'POST systemforms']);
  assert.deepEqual(judged.dispatch, ['attempt-0001', 'attempt-0002', 'attempt-0003'], 'every hand-off is on record, the unanswered one included');
  assert.deepEqual(Object.keys(judged.held).sort(), [`accounts(${account})`, `systemforms(${form})`], 'the server holds the lost create');
  assert.equal(judged.held[`accounts(${account})`].row.name, 'Contoso Ltd');
});

test('hosted write: the host refuses an operation the hosting profile does not offer, unless the proof says it is turning it on', () => {
  assert.throws(() => createHostedWriteHost({ operation: 'app.teardown' }), /'off' in the hosting profile/);
  const host = createHostedWriteHost({ operation: 'app.teardown', profileOverride: 'app.teardown' });
  assert.deepEqual({ ...host.profile }, { name: 'hosting', operation: 'app.teardown', state: 'off' });
  return host.end();
});

test('hosted write: a refused create gets its OData error and is not applied; a throttled one is waited out on the hosted clock and sent again', async () => {
  const host = createHostedWriteHost({ operation: 'data.add' });
  const dv = host.views.dataverse;
  host.verbs.create('accounts', { answer: { refuse: { status: 400, code: '0x80040203', message: 'Invalid argument.' } } });
  const refused = await dv.post(host.url('accounts'), { name: 'x' }).then((r) => r, (e) => e);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, '0x80040203');

  // Service protection: the 429 says "retry after 1 s"; the engine waits on the hosted clock (its own backoff, at least that
  // long), so the proof moves that clock until the re-send is answered — never a real wait.
  const contact = host.verbs.create('contacts', { answer: { throttle: 1 } });
  host.verbs.create('contacts', { id: contact });
  let answer = null;
  dv.post(host.url('contacts'), { lastname: 'Ito' }).then((r) => { answer = r; }, (e) => { answer = e; });
  for (let i = 0; i < 50 && host.clock.pendingTimers() === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.clock.pendingTimers(), 1, 'the throttled create waits on the hosted clock');
  const before = host.clock.now();
  for (let i = 0; i < 120 && answer === null; i += 1) await host.clock.advance(1000);
  assert.ok(host.clock.now() - before >= 1000, 'not re-sent before the Retry-After');
  assert.equal(answer && answer.status, 204);

  const judged = await host.end();
  assert.deepEqual(Object.keys(judged.held), [`contacts(${contact})`], 'the refused create left nothing; the throttled one landed once');
  assert.equal(judged.attempts.length, 3, 'the refused create, the throttled one, and its re-send');
});


test('hosted write: the other recorded write verbs answer as the recordings did — delete, CreateMultiple, AddSolutionComponent, PublishXml and a $batch change set', async () => {
  const host = createHostedWriteHost({ operation: 'data.add' });
  const dv = host.views.dataverse;
  const ids = host.verbs.createMultiple('contacts', { count: 2 });
  const bulk = await dv.post(host.url('contacts/Microsoft.Dynamics.CRM.CreateMultiple'), { Targets: [{}, {}] });
  assert.deepEqual([bulk.status, [...bulk.body.Ids]], [200, ids]);
  host.verbs.remove('contacts', ids[0], { ifMatch: '*' });
  assert.equal((await dv.delete(host.url(`contacts(${ids[0]})`), { headers: { 'If-Match': '*' } })).status, 204);
  const component = host.verbs.addSolutionComponent();
  assert.equal((await dv.post(host.url('AddSolutionComponent'), { ComponentId: ids[1], ComponentType: 1, SolutionUniqueName: 'Contoso', AddRequiredComponents: false })).body.id, component);
  host.verbs.publishXml();
  assert.equal((await dv.post(host.url('PublishXml'), { ParameterXml: '<importexportxml/>' })).status, 204);
  host.verbs.batch({ changes: 2 });
  const batch = await dv.post(host.url('$batch'), '--batch_x--', { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_x' } });
  assert.equal(batch.status, 200);
  assert.match(String(batch.headers['content-type']), /^multipart\/mixed; boundary=batchresponse_/);
  assert.equal((String(batch.body).match(/HTTP\/1\.1 204 No Content/g) || []).length, 2);
  const judged = await host.end();
  assert.deepEqual(Object.keys(judged.held).sort(), [`contacts(${ids[1]})`, `solutioncomponents(${component})`]);
});