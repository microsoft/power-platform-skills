'use strict';
// Conformance cases for the `environment` port of the operations that send one Web API request at a time (solution.addPage,
// dataverse.request), for any host: what each request puts on the wire, and the retry policy every host keeps — host/dataverse-auth.js
// dataverseRequest's, which is what the command line has always run.
//
//   registerEnvironmentConformance(label, ({ origin, answers, token, refreshedToken }) => ({ port, wire(), waits() }))
//     answers: the scripted environment (helpers/memory-environment.js); wire(): each request sent, { method, url, headers, body };
//     waits(): each backoff, in milliseconds.
// Run on the in-memory port (engine/tests/environment-port-conformance.test.js) and on the Node one
// (scripts/tests/environment-port-conformance.test.js), so a proof run over the in-memory port says what the Node port does.

const test = require('node:test');
const assert = require('node:assert/strict');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT = `${ORIGIN}/api/data/v9.2/`;
const TOKEN = 'conformance-token-0123456789abcdef';
const REFRESHED = 'conformance-token-refreshed-0123456789';
const READ_HEADERS = (token = TOKEN) => ({ Authorization: `Bearer ${token}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' });
const WRITE_HEADERS = { ...READ_HEADERS(), 'Content-Type': 'application/json; charset=utf-8' };

function registerEnvironmentConformance(label, makeFixture) {
  const run = (name, answers, body) => test(`${label}: environment: ${name}`, async () => body(await makeFixture({ origin: ORIGIN, answers, token: TOKEN, refreshedToken: REFRESHED })));

  run('origin() is the environment the port is bound to', [], ({ port }) => {
    assert.equal(port.origin(), ORIGIN);
  });

  run('a read is one GET of the origin, the Web API root and the path, with the bearer and the OData headers, answered parsed', [
    { method: 'GET', pathIncludes: 'WhoAmI', status: 200, body: { UserId: 'u' } },
  ], async ({ port, wire, waits }) => {
    const answer = await port.request({ method: 'GET', path: 'WhoAmI', body: null });
    assert.deepEqual(answer, { status: 200, data: { UserId: 'u' } });
    assert.deepEqual(wire(), [{ method: 'GET', url: `${ROOT}WhoAmI`, headers: READ_HEADERS(), body: null }]);
    assert.deepEqual(waits(), []);
  });

  run('a write sends its body as JSON with a JSON content type, and answers the headers when asked', [
    { method: 'POST', pathIncludes: 'accounts', status: 204, body: null, headers: { 'odata-entityid': `${ROOT}accounts(1)` } },
  ], async ({ port, wire }) => {
    const answer = await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' }, includeHeaders: true });
    assert.deepEqual(answer, { status: 204, data: null, headers: { 'content-type': 'application/json', 'odata-entityid': `${ROOT}accounts(1)` } });
    assert.deepEqual(wire(), [{ method: 'POST', url: `${ROOT}accounts`, headers: WRITE_HEADERS, body: '{"name":"A"}' }]);
  });

  run('an answer that is not a success is answered, not thrown, after one attempt', [
    { method: 'PATCH', status: 412, body: { error: { code: '0x80060882', message: 'mismatch' } } },
  ], async ({ port, wire }) => {
    const answer = await port.request({ method: 'PATCH', path: 'accounts(1)', body: { name: 'B' } });
    assert.deepEqual(answer, { status: 412, data: { error: { code: '0x80060882', message: 'mismatch' } } });
    assert.equal(wire().length, 1);
  });

  // dataverse.request builds and checks the whole URL itself and hands the port that URL: the port must send exactly it, never a
  // URL it resolved on its own, and must refuse one that is not under its environment's Web API root before anything is sent.
  run('a url under the Web API root is sent exactly as given', [
    { method: 'GET', pathIncludes: 'accounts', status: 200, body: { value: [] } },
  ], async ({ port, wire }) => {
    const url = `${ROOT}/accounts?$filter=name%20eq%20'a%2Fb'`;
    const answer = await port.request({ method: 'GET', url, body: null });
    assert.deepEqual(answer, { status: 200, data: { value: [] } });
    assert.deepEqual(wire(), [{ method: 'GET', url, headers: READ_HEADERS(), body: null }]);
  });

  run('a url that is not under the Web API root is refused, and nothing is sent', [{ method: 'GET', status: 200, body: {} }], async ({ port, wire }) => {
    for (const url of ['https://other.example/api/data/v9.2/WhoAmI', `${ORIGIN}/api/data/v9.0/WhoAmI`, `${ORIGIN}/XRMServices/2011/Organization.svc`, 'WhoAmI']) {
      await assert.rejects(port.request({ method: 'GET', url, body: null }), /is not a URL under/);
    }
    assert.deepEqual(wire(), []);
  });

  run('a 503 is sent again after 2 s, then 4 s', [
    { method: 'GET', status: 503, body: null, once: true },
    { method: 'GET', status: 503, body: null, once: true },
    { method: 'GET', status: 200, body: { ok: 1 } },
  ], async ({ port, wire, waits }) => {
    const answer = await port.request({ method: 'GET', path: 'WhoAmI', body: null });
    assert.deepEqual(answer, { status: 200, data: { ok: 1 } });
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), [2000, 4000]);
  });

  run('a 429 on every attempt is answered after the third', [{ method: 'GET', status: 429, body: null }], async ({ port, wire, waits }) => {
    const answer = await port.request({ method: 'GET', path: 'WhoAmI', body: null });
    assert.equal(answer.status, 429);
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), [2000, 4000]);
  });

  run('a 401 reads the token afresh and sends again with it', [
    { method: 'GET', status: 401, body: null, once: true },
    { method: 'GET', status: 200, body: { ok: 1 } },
  ], async ({ port, wire }) => {
    await port.request({ method: 'GET', path: 'WhoAmI', body: null });
    assert.deepEqual(wire().map((r) => r.headers.Authorization), [`Bearer ${TOKEN}`, `Bearer ${REFRESHED}`]);
  });

  // A host with a token source hands the run's tokens to the port (the engine's `tokens` view): the bearer is then the source's, for
  // the port's own origin, and a 401 asks the source afresh — so the engine knows every token sent, and takes it out of the answer.
  run("with the run's tokens, the bearer is the token source's, asked afresh after a 401", [
    { method: 'GET', status: 401, body: null, once: true },
    { method: 'GET', status: 200, body: { ok: 1 } },
  ], async ({ port, wire }) => {
    const asked = [];
    const tokens = { get: (resource, { fresh = false } = {}) => { asked.push([resource, fresh]); return fresh ? 'source-token-fresh-0123456789abcdef' : 'source-token-0123456789abcdef'; } };
    await port.request({ method: 'GET', path: 'WhoAmI', body: null }, { tokens });
    assert.deepEqual(wire().map((r) => r.headers.Authorization), ['Bearer source-token-0123456789abcdef', 'Bearer source-token-fresh-0123456789abcdef']);
    assert.deepEqual(asked, [[ORIGIN, false], [ORIGIN, true]]);
  });
  run('a read with no answer is sent three times, then thrown', [{ method: 'GET', error: 'socket hang up' }], async ({ port, wire }) => {
    await assert.rejects(port.request({ method: 'GET', path: 'WhoAmI', body: null }), { message: 'Request failed: socket hang up' });
    assert.equal(wire().length, 3);
  });

  // `once`: the caller wants one physical attempt (dataverse.read: one port call is one GET on the wire). Every re-send above is off
  // for it — a 401 is answered with no token read afresh, a 429 or a 5xx is answered with no wait, a failure is thrown — and nothing
  // else changes: the URL, the headers, the answer and the scrubbing are as without it.
  run('with once, a 401 is answered after one attempt and no token is read afresh', [
    { method: 'GET', status: 401, body: { error: { message: 'expired' } }, once: true },
    { method: 'GET', status: 200, body: { ok: 1 } },
  ], async ({ port, wire, waits }) => {
    const asked = [];
    const tokens = { get: (resource, { fresh = false } = {}) => { asked.push([resource, fresh]); return 'source-token-0123456789abcdef'; } };
    const answer = await port.request({ method: 'GET', path: 'WhoAmI', body: null }, { tokens, once: true });
    assert.deepEqual(answer, { status: 401, data: { error: { message: 'expired' } } });
    assert.deepEqual(wire(), [{ method: 'GET', url: `${ROOT}WhoAmI`, headers: READ_HEADERS('source-token-0123456789abcdef'), body: null }]);
    assert.deepEqual(asked, [[ORIGIN, false]]);
    assert.deepEqual(waits(), []);
  });

  run('with once, a 503 and a 429 are answered after one attempt, with no wait', [
    { method: 'GET', pathIncludes: 'busy', status: 503, body: null },
    { method: 'GET', pathIncludes: 'throttled', status: 429, body: null },
  ], async ({ port, wire, waits }) => {
    assert.equal((await port.request({ method: 'GET', path: 'busy', body: null }, { once: true })).status, 503);
    assert.equal((await port.request({ method: 'GET', path: 'throttled', body: null }, { once: true })).status, 429);
    assert.equal(wire().length, 2);
    assert.deepEqual(waits(), []);
  });

  run('with once, a read with no answer is thrown after one attempt', [{ method: 'GET', error: 'socket hang up' }], async ({ port, wire }) => {
    await assert.rejects(port.request({ method: 'GET', path: 'WhoAmI', body: null }, { once: true }), { message: 'Request failed: socket hang up' });
    assert.equal(wire().length, 1);
  });

  // No port follows a redirect, with `once` or without: an answer pointing elsewhere — off the origin here — is handed back as it came,
  // its Location included, after the one request that drew it.
  run('a redirect off the origin is answered as it came, never followed', [
    { method: 'GET', status: 302, body: null, headers: { location: 'https://other.example/api/data/v9.2/WhoAmI' } },
  ], async ({ port, wire }) => {
    for (const options of [{ once: true }, {}]) {
      const answer = await port.request({ method: 'GET', url: `${ROOT}WhoAmI`, body: null, includeHeaders: true }, options);
      assert.equal(answer.status, 302);
      assert.equal(answer.headers.location, 'https://other.example/api/data/v9.2/WhoAmI');
    }
    assert.deepEqual(wire().map((r) => r.url), [`${ROOT}WhoAmI`, `${ROOT}WhoAmI`]);
  });

  run('a POST whose answer was cut off after its status is sent once, never again', [
    { method: 'POST', error: 'Connection closed before the response completed', incompleteResponse: true, statusCode: 201 },
  ], async ({ port, wire }) => {
    await assert.rejects(port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }), {
      message: 'Request failed: Connection closed before the response completed — the server had already answered 201, so this POST may have been applied; it was not re-sent. Check the result before running it again.',
    });
    assert.equal(wire().length, 1);
  });

  run('the token sent is taken out of an answer that is not a success, and out of a failure', [
    { method: 'GET', pathIncludes: 'refused', status: 403, body: { error: { message: `refused for ${TOKEN}` } }, headers: { 'x-echo': TOKEN } },
    { method: 'GET', pathIncludes: 'broken', error: `socket closed while sending Bearer ${TOKEN}` },
  ], async ({ port }) => {
    const refused = await port.request({ method: 'GET', path: 'refused', body: null, includeHeaders: true });
    assert.deepEqual(refused.data, { error: { message: 'refused for <token>' } });
    assert.equal(refused.headers['x-echo'], '<token>');
    await assert.rejects(port.request({ method: 'GET', path: 'broken', body: null }), { message: 'Request failed: socket closed while sending Bearer <token>' });
  });

  run('a success is handed back as it came', [{ method: 'GET', status: 200, body: { echoed: TOKEN } }], async ({ port }) => {
    assert.deepEqual((await port.request({ method: 'GET', path: 'WhoAmI', body: null })).data, { echoed: TOKEN });
  });

  run('ensureOk hands a success back and throws the context, the status and the service\'s message otherwise', [], ({ port }) => {
    const ok = { status: 204, data: null };
    assert.equal(port.ensureOk(ok, 'Add'), ok);
    assert.throws(() => port.ensureOk({ status: 404, data: { error: { message: 'Resource not found for the segment.' } } }, 'Add component'), {
      message: 'Add component failed: HTTP 404 — Resource not found for the segment.',
    });
    assert.throws(() => port.ensureOk({ status: 500, data: null }, 'Add'), { message: 'Add failed: HTTP 500 — (no response body)' });
  });
}

module.exports = { registerEnvironmentConformance, CONFORMANCE_ORIGIN: ORIGIN, CONFORMANCE_TOKEN: TOKEN };
