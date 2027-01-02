'use strict'; // @test area=features layer=root kind=behaviour
// The maintainer's live check of the answers a build relies on (scripts/check-create-answers-live.js), over the fake environment: what it
// says of a sound environment and of one that answers otherwise, and that it leaves nothing behind. No test starts it against a real one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { check } = require('../../check-create-answers-live.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const PREFIX = 'zzcheck';
// One run, each answer of the environment changed by `change(req, res, org, signals)`; `prepare(send)` makes what is there before it. `writes` are the
// run's own, `left` whether the environment holds what it held before the run and nothing else.
async function run(change = (req, res) => res, prepare = async () => {}) {
  const org = createLifecycleOrg();
  await prepare((method, path, body) => org.request({ method, url: `${org.origin}/api/data/v9.0${path}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  const before = org.inventory();
  const [lines, writes, signals] = [[], [], new EventEmitter()];
  const request = async (req) => {
    if (req.method !== 'GET') writes.push(`${req.method} ${decodeURIComponent(req.url).replace(/^.*\/api\/data\/v[\d.]+/, '')}`);
    return change(req, await org.request(req), org, signals);
  };
  const httpClient = createAzHttpClient(org.origin, { getToken: () => 'create-answers-token-0123456789', request, sleep: async () => {} });
  const code = await check(org.origin, { httpClient, print: (line) => lines.push(line), sleep: async () => {}, prefix: PREFIX, signals });
  assert.equal(signals.listenerCount('SIGINT'), 0);
  return { code, lines, writes, org, text: lines.join('\n'), left: JSON.stringify(org.inventory()) === JSON.stringify(before) };
}
const isPost = (req, tail) => req.method === 'POST' && decodeURIComponent(req.url).endsWith(tail);
const bodyOf = (req) => { try { return JSON.parse(req.body); } catch { return {}; } };const ids = /^(?:OData-EntityId|Location): .*\r?\n/gim;

test('a sound environment passes every line, whether the parts of a change set state ids or not, and is left as it was', async () => {
  const batches = [];
  for (const change of [undefined, (req, res) => { if (!/\$batch$/.test(req.url)) return res; batches.push(res.body); return { ...res, body: res.body.replace(ids, '') }; }]) {
    const { code, lines, text, left } = await run(change);
    assert.equal(code, 0, text);
    assert.equal(lines.filter((l) => l.startsWith('OK ')).length, 10, text);
    assert.equal(left, true, 'nothing it made is left');
    assert.doesNotMatch(lines.filter((l) => l.startsWith('OK ')).join('\n'), /contoso|zzcheck|[0-9a-f]{8}-[0-9a-f]{4}-/, 'no address, name or id is shown');
  }
  assert.ok(batches.length > 0 && batches.every((b) => ids.test(b) || ids.test(b)), 'the ids were there to take out');
});

test('an answer that is not as a build needs it is named, and what was made is deleted all the same', async () => {
  for (const [what, change, line] of [
    ['a Location that names another table', (req, res) => (isPost(req, '/EntityDefinitions') ? { ...res, headers: { ...res.headers, location: `${req.url}(LogicalName='x')` } } : res), /DIFFERS {2}the build completes - .*does not name what it made/],
    ['rows answered in another order', (req, res) => (isPost(req, '/Microsoft.Dynamics.CRM.CreateMultiple') ? { ...res, body: JSON.stringify({ ...JSON.parse(res.body), Ids: JSON.parse(res.body).Ids.reverse() }) } : res), /DIFFERS {2}sample rows: CreateMultiple answers one bare id per row, in the order/],
  ]) {
    const { code, text, left } = await run(change);
    assert.equal(code, 1, `${what}: ${text}`);
    assert.match(text, line, what);
    assert.equal(left, true, `${what}: nothing it made is left`);
  }
});

test('what could not be deleted is named, and the exit code says so', async () => {
  // The choice is still there after each delete of it, as when a delete is refused.
  let deletes = 0;
  const { code, text } = await run((req, res) => {
    if (!/GlobalOptionSetDefinitions/.test(req.url)) return res;
    if (req.method === 'DELETE') deletes += 1;
    return req.method === 'GET' && deletes ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ MetadataId: 'abcdef00-0000-4000-8000-000000000001', Name: `${PREFIX}_level` }) } : res;
  });
  assert.equal(code, 2, text);
  assert.ok(deletes > 1, 'it is tried again');
  assert.match(text, /MAY STILL BE THERE, look and delete by hand: global choice zzcheck_level$/m);
});

test('when anything already has one of its names or its prefix, it writes nothing, deletes nothing and does not pass', async () => {
  const publisher = { uniquename: 'someoneelse', friendlyname: 'Someone else', customizationprefix: PREFIX };
  const things = {
    'a publisher with its prefix': async (send) => { assert.equal((await send('POST', '/publishers', publisher)).statusCode, 204); },
    'a publisher with its name': async (send) => { assert.equal((await send('POST', '/publishers', { ...publisher, uniquename: `${PREFIX}publisher`, customizationprefix: 'other' })).statusCode, 204); },
    'a solution with its name': async (send) => {
      const made = await send('POST', '/publishers', { ...publisher, customizationprefix: 'other' });
      const id = /\(([0-9a-f-]{36})\)$/.exec(made.headers['odata-entityid'])[1];
      assert.equal((await send('POST', '/solutions', { uniquename: `${PREFIX}check`, friendlyname: 'Theirs', version: '1.0.0.0', 'publisherid@odata.bind': `/publishers(${id})` })).statusCode, 204);
    },
  };
  for (const [what, prepare] of Object.entries(things)) {
    const { code, text, writes, left } = await run(undefined, prepare);
    assert.equal(code, 2, `${what}: ${text}`);
    assert.match(text, /^It did not run: the environment already has a (?:publisher|solution) /m, what);
    assert.deepEqual(writes, [], what);
    assert.equal(left, true, what);
  }
});

test('only what its own creates were answered with is deleted, by id: a thing someone else made under one of its names meanwhile is left, and named', async () => {
  // Between the check of the names and the build's own look, someone makes a publisher with the prefix: the build takes it, and this run did not make it.
  let [theirs, seen] = [null, 0];
  const { code, text, writes, org } = await run(async (req, res, env) => {
    if (req.method !== 'POST' && !theirs && /\/solutions\?/.test(req.url) && /uniquename/.test(decodeURIComponent(req.url)) && seen++ === 1) {
      theirs = await env.request({ method: 'POST', url: `${env.origin}/api/data/v9.0/publishers`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uniquename: `${PREFIX}publisher`, friendlyname: 'Theirs', customizationprefix: PREFIX }) });
    }
    return res;
  });
  assert.equal(theirs && theirs.statusCode, 204);
  assert.equal(code, 0, text);
  assert.equal(writes.some((w) => /^(?:POST|DELETE) \/publishers/.test(w)), false, 'their publisher is neither made nor deleted');
  assert.match(JSON.stringify(org.inventory()), /zzcheckpublisher/);
  assert.ok(writes.filter((w) => w.startsWith('DELETE')).every((w) => /\([0-9a-f-]{36}\)$/.test(w)), 'each by its id');
});

test('a create with no answer that names what it made is not deleted, but named', async () => {
  const { code, text, writes } = await run((req, res) => (isPost(req, '/solutions') ? { statusCode: 500, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80040216","message":"An unexpected error occurred."}}' } : res));
  assert.equal(code, 2, text);
  assert.match(text, /MAY STILL BE THERE, look and delete by hand: solution zzcheckcheck/);
  assert.equal(writes.some((w) => w.startsWith('DELETE /solutions')), false);
});

test('Ctrl+C in the middle: the create on its way is waited for, nothing more is made, what was made is deleted, and the run does not pass', async () => {
  for (const [what, at] of [['as the second table is made', (req) => isPost(req, '/EntityDefinitions') && bodyOf(req).SchemaName === `${PREFIX}_note`], ['as the columns are made together', (req) => isPost(req, '/$batch')]]) {
    let [hit, after] = [false, []];
    const { code, text, left, writes } = await run((req, res, org, signals) => {
      if (hit && req.method !== 'GET') after.push(req.method);
      if (!hit && at(req)) { hit = true; assert.equal(signals.listenerCount('SIGINT'), 1); signals.emit('SIGINT'); signals.emit('SIGINT'); }
      return res;
    });
    assert.equal(hit, true, what);
    assert.equal(code, 2, `${what}: ${text}`);
    assert.ok(after.length > 0 && after.every((method) => method === 'DELETE'), `${what}: ${after}`);
    assert.equal(left, true, `${what}: ${text}\n${writes.join('\n')}`);
    assert.equal(text.split('Interrupted').length, 2, 'said once');
    assert.doesNotMatch(text, /^DIFFERS/m);
  }
});
