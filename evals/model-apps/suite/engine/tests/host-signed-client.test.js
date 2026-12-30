'use strict'; // @test area=hosts layer=unit kind=guard
// engine/transport/http-client.js, `hostSigned`: a read session its host signs never asks for, keeps or attaches a token - each
// attempt leaves with exactly the three read headers and no Authorization - and a 401 is sent once and handed back, never
// answered by signing again. Its retry schedule for a throttled or failing service is the engine-signed one, send for send.
// Without the option the client is unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHttpClient } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const PLACEHOLDER_TOKEN = 'placeholder-engine-token-not-a-credential';
const json = (statusCode, body = {}) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// A client over answers the test gives; `seen` records every request it hands the socket and every token ask.
function clientWith(answers, options) {
  const seen = { requests: [], tokenAsks: 0, noted: [] };
  const host = {
    request: async (opts) => { seen.requests.push({ method: opts.method, url: opts.url, headers: { ...opts.headers } }); return answers.shift(); },
    getToken: () => { seen.tokenAsks += 1; return PLACEHOLDER_TOKEN; },
    noteToken: (token) => { seen.noted.push(token); },
    now: () => Date.UTC(2026, 0, 1),
    random: () => 0.5,
    sleep: async () => {},
    parseDate: (text) => Date.parse(text),
    dataverseOrigin: (text) => (text === ORG ? ORG : null),
    url: { parse: (text) => nodeUrlFacts(text) },
  };
  return { client: createHttpClient(ORG, host, options), seen };
}

test('a host-signed client sends no Authorization, asks for no token and tells none, on every attempt', async () => {
  const { client, seen } = clientWith([json(503), json(200, { value: [] })], { resendSafeReads: true, hostSigned: true });
  await client.get(`${API}/appmodules?$select=name`);
  assert.equal(seen.requests.length, 2);
  for (const request of seen.requests) {
    assert.deepEqual(Object.keys(request.headers), ['Accept', 'OData-MaxVersion', 'OData-Version'], 'exactly the three read headers');
    assert.equal(Object.keys(request.headers).some((name) => name.toLowerCase() === 'authorization'), false);
  }
  assert.equal(seen.tokenAsks, 0);
  assert.deepEqual(seen.noted, []);
});

test('a host-signed 401 is sent once and handed back; the engine-signed client still renews its token once', async () => {
  const host = clientWith([json(401, { error: { code: '0x80040220', message: 'unauthorised' } }), json(200)], { resendSafeReads: true, hostSigned: true });
  const answer = await host.client.get(`${API}/appmodules`);
  assert.equal(answer.status, 401, 'the 401 is handed back as it came');
  assert.equal(host.seen.requests.length, 1, 'sent exactly once');
  assert.equal(host.seen.tokenAsks, 0);
  const engine = clientWith([json(401), json(200, { value: [] })], { resendSafeReads: true });
  await engine.client.get(`${API}/appmodules`);
  assert.equal(engine.seen.requests.length, 2, 'the command line\'s rule is unchanged');
});

test('a host-signed GET is re-sent under 429, 503 and 500 exactly as often as an engine-signed one', async () => {
  for (const status of [429, 500, 502, 503, 504]) {
    const run = async (options) => {
      const { client, seen } = clientWith(Array.from({ length: 6 }, () => json(status)), options);
      await client.get(`${API}/appmodules`).catch(() => {});
      return seen.requests.length;
    };
    const engine = await run({ resendSafeReads: true });
    const hosted = await run({ resendSafeReads: true, hostSigned: true });
    assert.equal(hosted, engine, `HTTP ${status}`);
    assert.equal(hosted, 6, `HTTP ${status}: every attempt of the budget`);
  }
});

test('hostSigned is read by own descriptor: a getter is refused unrun, an inherited one is not the client\'s, a non-boolean is refused', () => {
  let ran = 0;
  const withGetter = { resendSafeReads: true };
  Object.defineProperty(withGetter, 'hostSigned', { enumerable: true, get: () => { ran += 1; return true; } });
  assert.throws(() => clientWith([], withGetter), /options\.hostSigned is true when given/);
  assert.equal(ran, 0, 'the getter was never invoked');
  for (const bad of ['true', 1, null, {}]) assert.throws(() => clientWith([], { resendSafeReads: true, hostSigned: bad }), /options\.hostSigned/);
  const inherited = Object.assign(Object.create({ hostSigned: true }), { resendSafeReads: true });
  const { client, seen } = clientWith([json(200, { value: [] })], inherited);
  return client.get(`${API}/appmodules`).then(() => {
    assert.equal(seen.tokenAsks, 1, 'an inherited hostSigned leaves the client engine-signed');
    assert.equal(seen.requests[0].headers.Authorization, `Bearer ${PLACEHOLDER_TOKEN}`);
    assert.equal(clientWith([], { resendSafeReads: true, hostSigned: false }).seen.tokenAsks, 0);
  });
});
