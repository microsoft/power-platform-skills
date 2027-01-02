'use strict'; // @test area=build layer=root kind=behaviour
// An app that holds an exact Main-form list is published in a change set, a guard on its version and then PublishXml, through the real SDK. A change set is one transaction, so a
// whole answer that refuses it says that nothing was published, whatever the status of the refused part (engine/transport/governed-answer.js ROLLED_BACK): the build goes on,
// and its last step publishes the app. Off (the part's 500 read as one of a publish sent alone): the build stops at a publish that did not happen, where 2.30.0 finished.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { answer, cut } = require('../helpers/publish-once-env.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ofCreationRecord } = require('../helpers/creation-record-requests.js');

// The answer to a refused change set: a 200 around the one part that failed, here the second, PublishXml.
function refusedPart(status, code, message) {
  const [outer, inner] = [`batchresponse_${randomUUID()}`, `changesetresponse_${randomUUID()}`];
  return { statusCode: 200, headers: { 'content-type': `multipart/mixed; boundary=${outer}`, 'odata-version': '4.0' }, body: [
    `--${outer}`, `Content-Type: multipart/mixed; boundary=${inner}`, '', `--${inner}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 2', '',
    `HTTP/1.1 ${status} Error`, 'OData-Version: 4.0', 'Content-Type: application/json; odata.metadata=minimal', '', JSON.stringify({ error: { code, message } }), `--${inner}--`, `--${outer}--`, '',
  ].join('\r\n') };
}
const PART_500 = () => refusedPart(500, '0x80040216', 'An unexpected error occurred.');
const PART_429 = () => refusedPart(429, '0x80072322', 'Number of requests exceeded the limit.');
const PART_LOCKED = () => refusedPart(429, '0x80071151', 'Cannot start another [PublishXml] because there is a previous [Import] running at this moment.');
const OUTER_500 = () => answer(500, '0x80040216', 'An unexpected error occurred.');

// A first build of an exact app whose guarded publish is answered with `fault` the first `times` times. `published`: what each PublishXml after the first guarded one was.
async function build(fault, times) {
  const org = createLifecycleOrg();
  const forward = org.request;
  const published = [];
  let guarded = 0;
  org.request = async (req) => {
    const body = typeof req.body === 'string' ? req.body : '';
    const inSet = /\/\$batch$/.test(req.url) && /PublishXml/.test(body);
    if (guarded && /\/PublishXml$/.test(req.url)) published.push(/<appmodule>/.test(body) ? 'app' : 'other');
    if (!inSet) return forward(req);
    guarded += 1;
    published.push('app, guarded');
    return guarded <= times ? fault() : forward(req);
  };
  const harness = createLifecycleHarness(org, makeTempDir('exact-publish-'), { observer: { clientDeps: { sleep: async () => {} } } });
  const spec = kitchenSinkSpec();
  spec.app.mainForms = { contoso_project: ['Project'] };
  spec.app.mainFormsOnUpdate = 'exact';
  const halt = await harness.build(spec, { sleep: async () => {} }).then(({ result }) => { assert.equal(result.ok, true); return null; }, (error) => error);
  return { halt, published: published.filter((what) => what !== 'other'), org, harness, again: () => { times = 0; return harness.build(spec, { sleep: async () => {}, allowDestructive: true }); } };
}

for (const [what, fault] of [['a 500', PART_500], ['a 429', PART_429]]) {
  test(`a guarded app publish whose change set was refused with ${what} is a refusal: the build goes on and its last step publishes the app`, async () => {
    const { halt, published } = await build(fault, 1);
    assert.equal(halt, null, halt && halt.message);
    assert.deepEqual(published, ['app, guarded', 'app, guarded'], 'sent again once, at the end');
  });

  test(`one that is refused with ${what} every time ends the build incomplete, with the app owed`, async () => {
    const { halt, published } = await build(fault, Infinity);
    assert.deepEqual([halt.code, halt.retry], ['CONNECTION_ERROR', 'never'], halt.message);
    // The words of 2.30.0.
    assert.match(halt.message, /^the build ran every phase but did not finish what the spec asks for: app [0-9a-f-]{36}: its publication is owed \(CONNECTION_ERROR\); the change is saved, re-run once the cause is cleared; app 'Kitchen Sink': its publish failed \(CONNECTION_ERROR\) and may have reached the server, so its published Main forms are unproven; re-run/);
    assert.deepEqual(published, ['app, guarded', 'app, guarded', 'app, guarded']);
  });
}

// The solution's creation record (engine/build/writer/creation-record.js) is sent once nothing can stop the build any more, and this stop comes after the last step.
test('a build that ends with its app publish owed sends nothing of the creation record: the workspace holds the entries, and the next build writes them', async () => {
  const { halt, org, harness, again } = await build(PART_500, Infinity);
  assert.match(halt.message, /^the build ran every phase but did not finish/);
  assert.deepEqual([org.requests.filter((r) => ofCreationRecord({ url: r.path, body: r.body })), org.creationRecords()], [[], []]);
  const kept = () => fs.readdirSync(harness.workspaceDir).filter((f) => f.startsWith('creation-record')).map((f) => path.join(harness.workspaceDir, f));
  const held = JSON.parse(fs.readFileSync(kept()[0], 'utf8'));
  assert.equal(held.owed, true);
  for (const name of ['contoso_project', 'contoso_task', 'contoso_kitchensink']) assert.ok(held.entries.some((e) => e.name === name), name);

  const { result } = await again();
  assert.equal(result.ok, true, JSON.stringify(result.error || result.errors));
  const { entries } = JSON.parse(Buffer.from(org.creationRecords()[0].content, 'base64').toString('utf8'));
  const ids = (list) => list.map((e) => e.id).sort();
  assert.deepEqual([ids(entries), entries.every((e) => e.app !== null), kept()], [ids(held.entries), true, []]);
});
for (const [what, fault, words] of [
  ['answered with a 500 around the change set', OUTER_500, /got no usable answer/],
  ['not answered', () => { throw cut(); }, /got no usable answer/],
  ['refused by the customization lock', PART_LOCKED, /refused by the customization lock \(HTTP 429\)/],
]) {
  test(`a guarded app publish that was ${what} stays open: the build stops with it owed and sends no publish after it`, async () => {
    const { halt, published } = await build(fault, 1);
    assert.equal(halt && halt.code, 'publish-owed', halt ? halt.message : 'the build did not stop');
    assert.match(halt.message, words);
    assert.deepEqual(published, ['app, guarded']);
  });
}
