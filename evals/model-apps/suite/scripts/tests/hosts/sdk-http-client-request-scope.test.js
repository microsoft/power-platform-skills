'use strict'; // @test area=hosts layer=unit kind=behaviour
// The explicit request scope (engine/context/request-scope.js) on its way through the HTTP client: a request sent through a
// scoped client hands its scope to the low-level `request` as well as to `sendOnce` and the write gate, so a wrapper of
// `request` (the publication barrier's gateRequest, an observer) reads the same authority the client judged the request by.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { scopedClient, scopeOf } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';

function harness(deps = {}) {
  const seen = [];
  const request = async (req) => {
    seen.push(req);
    return { statusCode: 204, headers: {}, body: '' };
  };
  const client = createAzHttpClient(ORG, { getToken: () => TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0, ...deps });
  return { client, seen };
}

test('a scoped request hands its scope to the low-level request', async () => {
  const { client, seen } = harness();
  const scope = { configurationWrite: true };
  await scopedClient(client, scope).post(`${API}/accounts`, { name: 'a' });
  assert.equal(seen.length, 1);
  assert.deepEqual(scopeOf(seen[0]), scope);
});

test('the build client sends a configuration write once by its explicit scope, with no ambient scope around it', async () => {
  const { buildSendOnce } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const { CONFIGURATION_WRITE } = require('../../../../../../plugins/model-apps/engine/context/configuration-scope.js');
  const seen = [];
  const request = async (req) => {
    seen.push(req);
    return { error: 'socket hang up', code: 'ECONNRESET' };
  };
  const client = createAzHttpClient(ORG, { getToken: () => TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0, sendOnce: buildSendOnce });
  await assert.rejects(scopedClient(client, CONFIGURATION_WRITE).post(`${API}/environmentvariabledefinitions`, { schemaname: 'a' }), /socket hang up/);
  assert.equal(seen.length, 1);
  // Outside the scope the same write keeps the transport retry.
  seen.length = 0;
  await assert.rejects(client.post(`${API}/environmentvariabledefinitions`, { schemaname: 'a' }), /socket hang up/);
  assert.equal(seen.length, 6);
});

test('a request sent through the plain client carries no scope to the low-level request', async () => {
  const { client, seen } = harness();
  await client.post(`${API}/accounts`, { name: 'a' });
  assert.equal(scopeOf(seen[0]), null);
  assert.deepEqual(Object.getOwnPropertySymbols(seen[0]), []);
});
