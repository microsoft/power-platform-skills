'use strict';
// Conformance cases for the `environment` port of the operations that send one Web API request at a time (solution.addPage,
// dataverse.request), for any host: what each request puts on the wire, and the retry policy every host keeps — host/dataverse-auth.js
// dataverseRequest's, which is what the command line has always run.
//
//   registerEnvironmentConformance(label, ({ origin, answers, token, refreshedToken }) => ({ port, wire(), waits(), handovers() }))
//     answers: the scripted environment (helpers/memory-environment.js); wire(): each request sent, { method, url, headers, body };
//     waits(): each backoff, in milliseconds; handovers(): how many of those attempts may have reached the service (all but those
//     whose scripted failure carries `not-sent` evidence the port accepts as proof that nothing left).
// Run on the in-memory port (engine/tests/environment-port-conformance.test.js) and on the Node one
// (scripts/tests/hosts/environment-port-conformance.test.js), so a proof run over the in-memory port says what the Node port does.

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
      message: 'POST outcome unknown (incomplete response); this attempt was not retried. Settle it with GET accounts(<primary-key>) before resending.',
    });
    assert.equal(wire().length, 1);
  });

  // A POST creates or runs something: once it may have reached the service, it is sent again (the 401 refresh policy aside) only on
  // evidence it was not sent, was refused before execution, or was rolled back. A lost or cut answer, or another 5xx, stops
  // with an unknown outcome and the read that settles it, and the answer scripted behind the
  // first one - the success a second send would have drawn - is still there for the next request: it was never consumed.
  // `handovers()` counts the attempts that may have reached the service; an attempt the port proved never left is on the wire record
  // too, as each attempt is, but is no hand-over.
  const unknownWords = (what, collection) => `POST outcome unknown (${what}); this attempt was not retried. Settle it with GET ${collection}(<primary-key>) before resending.`;
  const thenCreated = (collection, first) => [{ method: 'POST', pathIncludes: collection, ...first, once: true }, { method: 'POST', pathIncludes: collection, status: 204, body: null }];
  const stillCreated = async (port, collection) => assert.equal((await port.request({ method: 'POST', path: collection, body: { name: 'A' } })).status, 204);

  run('a POST answered 500, 502, 503 or 504 is sent once, its outcome unknown, and the success behind it is never consumed', [
    ...thenCreated('accounts', { status: 500, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } }),
    ...thenCreated('contacts', { status: 502, body: null }),
    ...thenCreated('appointments', { status: 503, body: null }),
    ...thenCreated('tasks', { status: 504, body: null }),
  ], async ({ port, wire, waits, handovers }) => {
    for (const [collection, status] of [['accounts', 500], ['contacts', 502], ['appointments', 503], ['tasks', 504]]) {
      const [sent, handed] = [wire().length, handovers()];
      await assert.rejects(port.request({ method: 'POST', path: collection, body: { name: 'A' } }), { message: unknownWords(`HTTP ${status}`, collection) });
      assert.equal(wire().length - sent, 1, `${status}: one attempt`);
      await stillCreated(port, collection);
      assert.equal(handovers() - handed, 2);
    }
    assert.deepEqual(waits(), []);
  });

  run('a POST whose answer was lost or cut off is sent once, its outcome unknown, whatever the failure\'s words', [
    ...thenCreated('accounts', { error: 'socket hang up' }),
    ...thenCreated('contacts', { error: 'read ECONNRESET', evidence: { kind: 'no-answer', cause: 'reset', phase: 'before-headers', diagnosed: true } }),
    ...thenCreated('appointments', { error: 'Request timed out', evidence: { kind: 'no-answer', cause: 'timeout', phase: 'before-headers', diagnosed: false } }),
    ...thenCreated('tasks', { error: 'read ECONNRESET', evidence: { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 201, diagnosed: true } }),
    ...thenCreated('annotations', { error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', evidence: { kind: 'no-answer', cause: 'dns-temporary', diagnosed: true } }),
  ], async ({ port, wire, waits, handovers }) => {
    for (const [collection, what] of [['accounts', 'transport failure'], ['contacts', 'transport failure'], ['appointments', 'transport failure'], ['tasks', 'incomplete response'], ['annotations', 'transport failure']]) {
      const [sent, handed] = [wire().length, handovers()];
      await assert.rejects(port.request({ method: 'POST', path: collection, body: { name: 'A' } }), { message: unknownWords(what, collection) });
      assert.equal(wire().length - sent, 1, `${collection}: one attempt`);
      await stillCreated(port, collection);
      assert.equal(handovers() - handed, 2);
    }
    assert.deepEqual(waits(), []);
  });

  run('a POST\'s failure is judged by its dispatch evidence before its words: a status or a cut answer is an unknown outcome on the first attempt', [
    ...thenCreated('accounts', { error: '', incompleteResponse: true, statusCode: 401 }),
    ...thenCreated('contacts', { error: 'connect ECONNREFUSED 127.0.0.1:443', statusCode: 401, evidence: { kind: 'not-sent', cause: 'refused', diagnosed: true } }),
    ...thenCreated('tasks', { error: '', evidence: { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 201, diagnosed: true } }),
  ], async ({ port, wire, waits, handovers }) => {
    for (const collection of ['accounts', 'contacts', 'tasks']) {
      const [sent, handed] = [wire().length, handovers()];
      await assert.rejects(port.request({ method: 'POST', path: collection, body: { name: 'A' } }), { message: unknownWords('incomplete response', collection) });
      assert.equal(wire().length - sent, 1, `${collection}: one attempt`);
      await stillCreated(port, collection);
      assert.equal(handovers() - handed, 2, `${collection}: an attempt that drew a status was handed over`);
    }
    assert.deepEqual(waits(), []);
  });

  run('a POST answered 500 whose message only ends like the service\'s deadlock field is sent once, its outcome unknown', [
    ...thenCreated('accounts', { status: 500, body: { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. NotCRM ErrorCode: 0 Sql ErrorCode: 0 Sql Number: 1205' } } }),
  ], async ({ port, wire, waits }) => {
    await assert.rejects(port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }), { message: unknownWords('HTTP 500', 'accounts') });
    assert.equal(wire().length, 1);
    await stillCreated(port, 'accounts');
    assert.deepEqual(waits(), []);
  });

  run('a POST proved never to have left is sent again at once, with the same token', [
    { method: 'POST', error: 'getaddrinfo ENOTFOUND contoso.crm.dynamics.com', evidence: { kind: 'not-sent', cause: 'dns', diagnosed: true }, once: true },
    { method: 'POST', error: 'connect ECONNREFUSED 127.0.0.1:443', evidence: { kind: 'not-sent', cause: 'refused', diagnosed: true }, once: true },
    { method: 'POST', status: 204, body: null },
  ], async ({ port, wire, waits, handovers }) => {
    const asked = [];
    const tokens = { get: (resource, { fresh = false } = {}) => { asked.push([resource, fresh]); return 'source-token-0123456789abcdef'; } };
    assert.deepEqual(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }, { tokens }), { status: 204, data: null });
    assert.equal(wire().length, 3);
    assert.equal(handovers(), 1);
    assert.deepEqual(waits(), []);
    assert.deepEqual(asked, [[ORIGIN, false]]);
  });

  run('a POST that never left because the invocation ended - cancelled, or past its deadline - fails at once, with no re-send', [
    { method: 'POST', pathIncludes: 'accounts', error: 'The operation was aborted', evidence: { kind: 'not-sent', cause: 'cancelled', diagnosed: false } },
    { method: 'POST', pathIncludes: 'contacts', error: 'Request timed out', evidence: { kind: 'not-sent', cause: 'timeout', diagnosed: false } },
  ], async ({ port, wire, handovers }) => {
    await assert.rejects(port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }), { message: 'Request failed: The operation was aborted' });
    await assert.rejects(port.request({ method: 'POST', path: 'contacts', body: { name: 'A' } }), { message: 'Request failed: Request timed out' });
    assert.equal(wire().length, 2);
    assert.equal(handovers(), 0);
  });

  run('a POST proved never to have left on every attempt fails with its own words after the third', [
    { method: 'POST', error: 'getaddrinfo ENOTFOUND contoso.crm.dynamics.com', evidence: { kind: 'not-sent', cause: 'dns', diagnosed: true } },
  ], async ({ port, wire, handovers }) => {
    await assert.rejects(port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }), { message: 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com' });
    assert.equal(wire().length, 3);
    assert.equal(handovers(), 0);
  });

  const DEADLOCK = { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } };
  const PROTECTION = (code = '0x80072322') => ({ error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });
  run('a POST the service rolled back as a deadlock victim is sent again after 2 s, with no token read afresh', [
    { method: 'POST', status: 500, body: DEADLOCK, once: true },
    { method: 'POST', status: 204, body: null },
  ], async ({ port, wire, waits, handovers }) => {
    const asked = [];
    const tokens = { get: (resource, { fresh = false } = {}) => { asked.push([resource, fresh]); return 'source-token-0123456789abcdef'; } };
    assert.equal((await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }, { tokens })).status, 204);
    assert.equal(wire().length, 2);
    assert.equal(handovers(), 2);
    assert.deepEqual(waits(), [2000]);
    assert.deepEqual(asked, [[ORIGIN, false]]);
  });

  run('a POST a deadlock victim on every attempt is answered 500 after the third', [{ method: 'POST', status: 500, body: DEADLOCK }], async ({ port, wire, waits }) => {
    const answer = await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } });
    assert.deepEqual(answer, { status: 500, data: DEADLOCK });
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), [2000, 4000]);
  });

  const AHEAD = new Date(Date.now() + 3600000).toUTCString();
  run('a POST refused by the service protection limits with a wait asked is sent again on the attempt\'s schedule', [
    { method: 'POST', pathIncludes: 'accounts', status: 429, body: PROTECTION(), headers: { 'retry-after': '7' }, once: true },
    { method: 'POST', pathIncludes: 'accounts', status: 429, body: PROTECTION('0x80072326'), headers: { 'retry-after': AHEAD }, once: true },
    { method: 'POST', pathIncludes: 'accounts', status: 204, body: null },
  ], async ({ port, wire, waits }) => {
    assert.equal((await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } })).status, 204);
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), [2000, 4000]);
  });

  run('a POST answered 429 by anything but a service protection refusal that asked a wait is answered after one attempt', [
    { method: 'POST', pathIncludes: 'accounts', status: 429, body: PROTECTION('0x80071151'), headers: { 'retry-after': '7' } },
    { method: 'POST', pathIncludes: 'contacts', status: 429, body: PROTECTION('0x80040216'), headers: { 'retry-after': '7' } },
    { method: 'POST', pathIncludes: 'appointments', status: 429, body: PROTECTION(), headers: { 'retry-after': '0' } },
    { method: 'POST', pathIncludes: 'tasks', status: 429, body: PROTECTION() },
    { method: 'POST', pathIncludes: 'annotations', status: 429, body: PROTECTION(), headers: { 'retry-after': 'Thu, 01 Jan 2015 00:00:00 GMT' } },
    { method: 'POST', pathIncludes: 'emails', status: 429, body: PROTECTION(), headers: { 'retry-after': 'soon' } },
  ], async ({ port, wire, waits }) => {
    for (const collection of ['accounts', 'contacts', 'appointments', 'tasks', 'annotations', 'emails']) {
      const answer = await port.request({ method: 'POST', path: collection, body: { name: 'A' } });
      assert.equal(answer.status, 429, collection);
      assert.equal(answer.headers, undefined, `${collection}: the headers read for the decision are not handed back unasked`);
    }
    assert.equal(wire().length, 6);
    assert.deepEqual(waits(), []);
  });

  // RFC 9110 section 10.2.3: delay-seconds is any run of digits, so its length never makes a wait vanish; an HTTP-date must name a real
  // instant, its weekday included, and the UTC leap second 23:59:60 is one (https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7).
  run('a POST refused by the service protection limits is sent again on a delay of any length and on a leap second ahead', [
    { method: 'POST', pathIncludes: 'accounts', status: 429, body: PROTECTION(), headers: { 'retry-after': `1${'0'.repeat(309)}` }, once: true },
    { method: 'POST', pathIncludes: 'accounts', status: 429, body: PROTECTION(), headers: { 'retry-after': 'Fri, 31 Dec 2100 23:59:60 GMT' }, once: true },
    { method: 'POST', pathIncludes: 'accounts', status: 204, body: null },
  ], async ({ port, wire, waits }) => {
    assert.equal(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }).then((answer) => answer.status, (error) => error.message), 204);
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), [2000, 4000]);
  });

  run('a POST refused by the service protection limits with a date whose weekday is wrong, or a leap second off the minute\'s end, is answered 429 after one attempt', [
    { method: 'POST', pathIncludes: 'accounts', status: 429, body: PROTECTION(), headers: { 'retry-after': 'Mon, 01 Jan 2100 00:00:00 GMT' } },
    { method: 'POST', pathIncludes: 'contacts', status: 429, body: PROTECTION(), headers: { 'retry-after': 'Fri, 31 Dec 2100 23:58:60 GMT' } },
    { method: 'POST', pathIncludes: 'tasks', status: 429, body: PROTECTION(), headers: { 'retry-after': 'Mon Jan  1 00:00:00 2100' } },
  ], async ({ port, wire, waits }) => {
    for (const collection of ['accounts', 'contacts', 'tasks']) {
      assert.equal(await port.request({ method: 'POST', path: collection, body: { name: 'A' } }).then((answer) => answer.status, (error) => error.message), 429, collection);
    }
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), []);
  });

  // The exemption is the path a socket sends (https://url.spec.whatwg.org/#concept-basic-url-parser): a dot segment is resolved there, so
  // x/../ reaches the action; an extra slash, an encoded separator or an encoded letter is sent as written and is not the root action.
  const NO_READ = 'POST outcome unknown (HTTP 503); this attempt was not retried. No single settling read can be determined; verify the action\'s effect before resending.';
  run('a POST to the AddSolutionComponent action behind an extra slash, an encoded separator or an encoded letter is sent once, its outcome unknown', [
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 503, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 204, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 503, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 204, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 503, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 204, body: null, once: true },
  ], async ({ port, wire, waits }) => {
    for (const target of ['/AddSolutionComponent', 'x%2F..%2FAddSolutionComponent', '%41ddSolutionComponent']) {
      const sent = wire().length;
      assert.equal(await port.request({ method: 'POST', path: target, body: { ComponentId: '1' } }).then((answer) => answer.status, (error) => error.message), NO_READ, target);
      assert.equal(wire().length - sent, 1, `${target}: one attempt`);
      assert.equal(wire()[sent].url, `${ROOT}${target}`, `${target}: sent as given`);
      assert.equal((await port.request({ method: 'POST', path: target, body: { ComponentId: '1' } })).status, 204);
    }
    assert.deepEqual(waits(), []);
  });

  run('a POST refused by the service protection limits on every attempt is answered 429 after the third', [
    { method: 'POST', status: 429, body: PROTECTION(), headers: { 'retry-after': '7' } },
  ], async ({ port, wire, waits }) => {
    const answer = await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' }, includeHeaders: true });
    assert.equal(answer.status, 429);
    assert.equal(answer.headers['retry-after'], '7');
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), [2000, 4000]);
  });

  run('a POST shares one budget across a lost-before-sending attempt and a 401, and refreshes the token only for the 401', [
    { method: 'POST', error: 'connect ECONNREFUSED 127.0.0.1:443', evidence: { kind: 'not-sent', cause: 'refused', diagnosed: true }, once: true },
    { method: 'POST', status: 401, body: null, once: true },
    { method: 'POST', status: 401, body: null, once: true },
    { method: 'POST', status: 204, body: null },
  ], async ({ port, wire, waits, handovers }) => {
    assert.equal((await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } })).status, 401);
    assert.deepEqual(wire().map((r) => r.headers.Authorization), [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`, `Bearer ${REFRESHED}`]);
    assert.equal(handovers(), 2);
    assert.deepEqual(waits(), []);
  });

  run('a POST answered 401 on every attempt is answered 401 after the third, the token read afresh each time', [{ method: 'POST', status: 401, body: null }], async ({ port, wire }) => {
    const asked = [];
    const tokens = { get: (resource, { fresh = false } = {}) => { asked.push([resource, fresh]); return fresh ? 'source-token-fresh-0123456789abcdef' : 'source-token-0123456789abcdef'; } };
    assert.equal((await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }, { tokens })).status, 401);
    assert.equal(wire().length, 3);
    assert.deepEqual(asked, [[ORIGIN, false], [ORIGIN, true], [ORIGIN, true]]);
  });

  run('a POST whose token cannot be read afresh after a 401 fails, with no further send', [{ method: 'POST', status: 401, body: null }], async ({ port, wire }) => {
    const tokens = { get: (_resource, { fresh = false } = {}) => (fresh ? null : 'source-token-0123456789abcdef') };
    await assert.rejects(port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }, { tokens }), /Token refresh failed/);
    assert.equal(wire().length, 1);
  });

  run('with once, a POST is sent one time: a deadlock victim is answered, a never-sent attempt fails, and a 503 is an unknown outcome', [
    { method: 'POST', pathIncludes: 'accounts', status: 500, body: DEADLOCK },
    { method: 'POST', pathIncludes: 'contacts', error: 'getaddrinfo ENOTFOUND contoso.crm.dynamics.com', evidence: { kind: 'not-sent', cause: 'dns', diagnosed: true } },
    { method: 'POST', pathIncludes: 'appointments', status: 503, body: null },
  ], async ({ port, wire, waits }) => {
    assert.equal((await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }, { once: true })).status, 500);
    await assert.rejects(port.request({ method: 'POST', path: 'contacts', body: { name: 'A' } }, { once: true }), { message: 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com' });
    await assert.rejects(port.request({ method: 'POST', path: 'appointments', body: { name: 'A' } }, { once: true }), { message: unknownWords('HTTP 503', 'appointments') });
    assert.equal(wire().length, 3);
    assert.deepEqual(waits(), []);
  });

  run('a POST answered 408, 425 or 204 is handed back after one attempt, its headers only when asked', [
    { method: 'POST', pathIncludes: 'accounts', status: 408, body: null },
    { method: 'POST', pathIncludes: 'contacts', status: 425, body: null },
    { method: 'POST', pathIncludes: 'appointments', status: 204, body: null, headers: { 'odata-entityid': `${ROOT}appointments(1)` } },
  ], async ({ port, wire, waits }) => {
    assert.deepEqual(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }), { status: 408, data: null });
    assert.deepEqual(await port.request({ method: 'POST', path: 'contacts', body: { name: 'A' } }), { status: 425, data: null });
    assert.deepEqual(await port.request({ method: 'POST', path: 'appointments', body: { name: 'A' } }), { status: 204, data: null });
    assert.deepEqual((await port.request({ method: 'POST', path: 'appointments', body: { name: 'A' }, includeHeaders: true })).headers, { 'content-type': 'application/json', 'odata-entityid': `${ROOT}appointments(1)` });
    assert.equal(wire().length, 4);
    assert.deepEqual(waits(), []);
  });

  run('the root AddSolutionComponent action keeps the older loop, in any letter case and with a trailing slash', [
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 503, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 204, body: null, once: true },
    { method: 'POST', pathIncludes: 'addsolutioncomponent/', error: 'socket hang up', once: true },
    { method: 'POST', pathIncludes: 'addsolutioncomponent/', status: 204, body: null, once: true },
    { method: 'POST', pathIncludes: 'ADDSOLUTIONCOMPONENT', status: 504, body: null },
    { method: 'POST', pathIncludes: 'AddSolutionComponent?', error: 'Connection closed before the response completed', incompleteResponse: true, statusCode: 200 },
  ], async ({ port, wire, waits }) => {
    assert.equal((await port.request({ method: 'POST', path: 'AddSolutionComponent', body: { ComponentId: '1' } })).status, 204);
    assert.deepEqual(waits(), [2000]);
    assert.equal((await port.request({ method: 'POST', path: 'addsolutioncomponent/', body: { ComponentId: '1' } })).status, 204);
    assert.equal((await port.request({ method: 'POST', path: 'ADDSOLUTIONCOMPONENT', body: { ComponentId: '1' } })).status, 504);
    await assert.rejects(port.request({ method: 'POST', path: 'AddSolutionComponent?x=1', body: { ComponentId: '1' } }), {
      message: 'Request failed: Connection closed before the response completed — the server had already answered 200, so this POST may have been applied; it was not re-sent. Check the result before running it again.',
    });
    assert.equal(wire().length, 6);
    assert.deepEqual(waits(), [2000]);
  });

  run('the AddSolutionComponent action reached through a dot segment is the action the service runs, and keeps the older loop; its URL is sent as given', [
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 503, body: null, once: true },
    { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 204, body: null },
  ], async ({ port, wire, waits }) => {
    assert.equal(await port.request({ method: 'POST', path: 'x/../AddSolutionComponent', body: { ComponentId: '1' } }).then((answer) => answer.status, (error) => error.message), 204);
    assert.deepEqual(wire().map((r) => r.url), [`${ROOT}x/../AddSolutionComponent`, `${ROOT}x/../AddSolutionComponent`]);
    assert.deepEqual(waits(), [2000]);
  });

  run('a write that is not a POST keeps the older loop: a 502 waits and goes again, a 504 is answered, a lost answer is sent again', [
    { method: 'PATCH', pathIncludes: 'accounts(1)', status: 502, body: null, once: true },
    { method: 'PATCH', pathIncludes: 'accounts(1)', status: 204, body: null },
    { method: 'PATCH', pathIncludes: 'accounts(2)', status: 504, body: null },
    { method: 'DELETE', pathIncludes: 'accounts(3)', error: 'socket hang up', once: true },
    { method: 'DELETE', pathIncludes: 'accounts(3)', status: 204, body: null },
  ], async ({ port, wire, waits }) => {
    assert.equal((await port.request({ method: 'PATCH', path: 'accounts(1)', body: { name: 'B' } })).status, 204);
    assert.equal((await port.request({ method: 'PATCH', path: 'accounts(2)', body: { name: 'B' } })).status, 504);
    assert.equal((await port.request({ method: 'DELETE', path: 'accounts(3)', body: null })).status, 204);
    assert.equal(wire().length, 5);
    assert.deepEqual(waits(), [2000]);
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
