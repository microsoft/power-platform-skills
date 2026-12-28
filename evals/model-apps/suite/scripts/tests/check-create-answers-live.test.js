'use strict'; // @test area=features layer=root kind=behaviour
// The maintainer's live check of the answers a build relies on (scripts/check-create-answers-live.js), over the fake environment: what it
// says of a sound environment and of one that answers otherwise, and that it leaves nothing behind. No test starts it against a real one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { check } = require('../check-create-answers-live.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const PREFIX = 'zzcheck';
// One run, each answer of the environment changed by `change(req, res)`.
async function run(change = (req, res) => res) {
  const org = createLifecycleOrg();
  const before = org.inventory();
  const lines = [];
  const request = async (req) => change(req, await org.request(req), org);
  const httpClient = createAzHttpClient(org.origin, { getToken: () => 'create-answers-token-0123456789', request, sleep: async () => {} });
  const code = await check(org.origin, { httpClient, print: (line) => lines.push(line), sleep: async () => {}, prefix: PREFIX });
  return { code, lines, text: lines.join('\n'), left: JSON.stringify(org.inventory()) === JSON.stringify(before) };
}
const ids = /^(?:OData-EntityId|Location): .*\r?\n/gim;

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
  const post = (req, tail) => req.method === 'POST' && decodeURIComponent(req.url).endsWith(tail);
  for (const [what, change, line] of [
    ['a Location that names the table by its name', (req, res) => (post(req, '/EntityDefinitions') ? { ...res, headers: { ...res.headers, location: `${req.url}(LogicalName='x')` } } : res), /DIFFERS {2}the build completes - .*does not name what it made/],
    ['rows answered in another order', (req, res) => (post(req, '/Microsoft.Dynamics.CRM.CreateMultiple') ? { ...res, body: JSON.stringify({ ...JSON.parse(res.body), Ids: JSON.parse(res.body).Ids.reverse() }) } : res), /DIFFERS {2}sample rows: CreateMultiple answers one bare id per row, in the order/],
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
    return req.method === 'GET' && deletes ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: `{"MetadataId":"${'0'.repeat(7)}1-0000-4000-8000-000000000001"}` } : res;
  });
  assert.equal(code, 2, text);
  assert.ok(deletes > 1, 'it is tried again');
  assert.match(text, /STILL THERE, delete by hand: global choice zzcheck_level$/m);
});
