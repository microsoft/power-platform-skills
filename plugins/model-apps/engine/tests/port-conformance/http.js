'use strict';
// Conformance cases for an `http` port (engine/ports/http.js), for any host. Register them with a fixture factory:
//
//   registerHttpConformance('memory host', async () => fixture)
//
// A fixture is made fresh for every case:
//   port            the http port under test;
//   now()           the clock the port's deadlineMs is measured on;
//   audience        an audience the port allow-lists the served origin for;
//   serve(name)     → { url, hits() }: arrange the scenario `name` at `url` (an allowed origin). hits() counts the requests the
//                   server saw for the scenario, the redirect target included. Scenarios:
//                     'ok'        200, a header `x-repeat` sent twice ('a', then 'b'), body 'hello';
//                     'big'       200, body BIG_BODY bytes;
//                     'hang-big'  200, a body announced far larger than BIG_BODY: twice BIG_BODY bytes arrive, then the
//                                 connection stays open and nothing more comes (an in-memory host may hand over what it has);
//                     'redirect'  302 with Location to a second path on the same origin (counted in hits);
//                     'auth'      401 with WWW-Authenticate: Bearer;
//                     'torn'      200 and its headers, then the connection breaks during the body;
//                     'silent'    the request is received and never answered;
//                     'trickle'   200, a body of 8 bytes arriving one byte every 40 ms (320 ms in all), each byte progress.
//                                 A host whose fixture cannot make an answer arrive in pieces answers null for it, and the
//                                 case says so rather than proving anything;
//   refusedUrl      a URL on an origin the port does NOT allow-list for `audience`; refusedHits() counts what reached it;
//   elapse(ms)      let `ms` pass on the port's clock (a manual clock steps; a real one waits);
//   finish(expected) anything the host must check at the end. `expected` is what the case provoked ON PURPOSE, for a host that
//                   records it (an in-memory fake): { contract, url, unmet, contractAt? } — how many calls were refused for
//                   breaking the contract (each at `contractAt`, a forbidden header at call.headers#0 when absent), how many for
//                   their URL, and how many served scenarios nothing was meant to reach. A host that records refusals must find
//                   exactly these and nothing else; a real server's fixture may ignore it.
// The port's own `idleTimeout` declaration decides what the idleMs cases expect: honoured, or ignored with nothing else changed.
// Every outcome is also held to checkHttpOutcome: each case checks the shape as well as the meaning.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkHttp, checkHttpOutcome } = require('../../ports/http.js');
const { createCancelController } = require('../../ports/cancel.js');

const BIG_BODY = 4096;

function registerHttpConformance(label, makeFixture) {
  const call = (fixture, url, overrides = {}) => ({
    method: 'GET', url, headers: {}, audience: fixture.audience, deadlineMs: fixture.now() + 30_000, maxResponseBytes: 1_000_000,
    cancel: createCancelController().signal, ...overrides,
  });
  const shaped = (outcome) => { assert.deepEqual(checkHttpOutcome(outcome), [], `the outcome breaks the contract: ${JSON.stringify(outcome)}`); return outcome; };
  const run = (name, body) => test(`${label}: http: ${name}`, async () => {
    const fixture = await makeFixture();
    const expected = { contract: 0, url: 0, unmet: 0 };
    try { await body(fixture, expected); } finally { await fixture.finish(expected); }
  });

  run('the port has the contract\'s shape', async (f) => {
    assert.deepEqual(checkHttp(f.port), []);
  });

  run('a reply is complete: the status, each repeated header value separately, the exact bytes', async (f) => {
    const { url, hits } = f.serve('ok');
    const outcome = shaped(await f.port.send(call(f, url)));
    assert.equal(outcome.kind, 'reply');
    assert.equal(outcome.status, 200);
    assert.deepEqual(outcome.headers['x-repeat'], ['a', 'b']);
    assert.equal(Buffer.from(outcome.body).toString('utf8'), 'hello');
    assert.equal(hits(), 1);
  });

  run('maxResponseBytes is enforced while reading: over it, no-answer too-large and no body', async (f) => {
    const { url } = f.serve('big');
    const outcome = shaped(await f.port.send(call(f, url, { maxResponseBytes: BIG_BODY - 1 })));
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'too-large', 'during-body', 200]);
    assert.equal('body' in outcome, false);
  });

  run('the byte limit cuts a body off as it passes the limit, not when the body ends: a stream that hangs past it is too-large', async (f) => {
    // A host that buffered the whole body and judged its size at the end would wait here until the deadline.
    const { url } = f.serve('hang-big');
    const outcome = shaped(await f.port.send(call(f, url, { maxResponseBytes: BIG_BODY, deadlineMs: f.now() + 5_000 })));
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'too-large', 'during-body', 200]);
  });

  run('a body of exactly maxResponseBytes is a reply', async (f) => {
    const { url } = f.serve('big');
    const outcome = shaped(await f.port.send(call(f, url, { maxResponseBytes: BIG_BODY })));
    assert.deepEqual([outcome.kind, outcome.body.length], ['reply', BIG_BODY]);
  });

  run('no redirect is followed: a 302 is the reply', async (f) => {
    const { url, hits } = f.serve('redirect');
    const outcome = shaped(await f.port.send(call(f, url)));
    assert.deepEqual([outcome.kind, outcome.status], ['reply', 302]);
    assert.ok(outcome.headers.location && outcome.headers.location.length === 1);
    assert.equal(hits(), 1, 'the redirect target was requested');
  });

  run('an auth challenge is answered by nobody: a 401 is the reply, and nothing is sent again', async (f) => {
    const { url, hits } = f.serve('auth');
    const outcome = shaped(await f.port.send(call(f, url)));
    assert.deepEqual([outcome.kind, outcome.status], ['reply', 401]);
    assert.equal(hits(), 1);
  });

  run('a write is sent once: a POST that breaks during the body is no-answer, never sent again', async (f) => {
    const { url, hits } = f.serve('torn');
    const outcome = shaped(await f.port.send(call(f, url, { method: 'POST', body: new Uint8Array(Buffer.from('{"a":1}')) })));
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'reset', 'during-body', 200]);
    assert.equal(hits(), 1);
  });

  run('after a possible dispatch it is never not-sent: a deadline that expires waiting is no-answer timeout', async (f) => {
    const { url, hits } = f.serve('silent');
    const pending = f.port.send(call(f, url, { deadlineMs: f.now() + 200 }));
    await f.elapse(250);
    const outcome = shaped(await pending);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
    assert.equal(hits(), 1);
  });

  // idleMs is advisory: a port that declares `idleTimeout: true` honours it, one that declares false (or nothing) ignores it.
  run('an honoured idleMs ends a silent wait as no-answer timeout before the deadline; an ignored one leaves it to the deadline', async (f) => {
    const { url, hits } = f.serve('silent');
    const honoured = f.port.idleTimeout === true;
    let settled = false;
    const pending = f.port.send(call(f, url, { deadlineMs: f.now() + 600, idleMs: 100 }));
    pending.then(() => { settled = true; });
    await f.elapse(300);
    assert.equal(settled, honoured, honoured ? 'the idle bound ended the wait' : 'a port that declares no idleTimeout waited on');
    await f.elapse(400);
    const outcome = shaped(await pending);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
    assert.equal(hits(), 1);
  });

  run('an honoured idleMs bounds inactivity, not the attempt: an answer whose bytes keep arriving inside it is a reply however long it takes', async (f) => {
    const served = f.serve('trickle');
    if (served === null) return; // this fixture cannot make an answer arrive in pieces
    const outcome = shaped(await f.port.send(call(f, served.url, { idleMs: 150 })));
    assert.deepEqual([outcome.kind, outcome.status, Buffer.from(outcome.body).toString('utf8')], ['reply', 200, 'x'.repeat(8)]);
    assert.equal(served.hits(), 1);
  });

  run('idleMs never extends deadlineMs: the deadline ends a silent wait however long the idle bound', async (f) => {
    const { url, hits } = f.serve('silent');
    const pending = f.port.send(call(f, url, { deadlineMs: f.now() + 200, idleMs: 3_600_000 }));
    await f.elapse(250);
    const outcome = shaped(await pending);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
    assert.equal(hits(), 1);
  });

  run('an idleMs the answer never runs into changes no outcome: the reply and the byte limit are as without it', async (f) => {
    const ok = f.serve('ok');
    const reply = shaped(await f.port.send(call(f, ok.url, { idleMs: 30_000 })));
    assert.deepEqual([reply.kind, reply.status, [...reply.headers['x-repeat']], Buffer.from(reply.body).toString('utf8')], ['reply', 200, ['a', 'b'], 'hello']);
    const big = f.serve('big');
    const over = shaped(await f.port.send(call(f, big.url, { idleMs: 30_000, maxResponseBytes: BIG_BODY - 1 })));
    assert.deepEqual([over.kind, over.cause, over.phase, over.status], ['no-answer', 'too-large', 'during-body', 200]);
    assert.deepEqual([ok.hits(), big.hits()], [1, 1]);
  });

  run('an idleMs that is not a positive finite number breaks the contract: not-sent other, nothing sent', async (f, expected) => {
    const { url, hits } = f.serve('ok');
    for (const idleMs of [0, -1, Number.POSITIVE_INFINITY, '100']) {
      assert.deepEqual(shaped(await f.port.send(call(f, url, { idleMs }))), { kind: 'not-sent', cause: 'other' }, String(idleMs));
    }
    Object.assign(expected, { contract: 4, unmet: 1, contractAt: 'call.idleMs' });
    assert.equal(hits(), 0);
  });

  run('a cancellation while waiting is no-answer cancelled — not timeout', async (f) => {
    const { url, hits } = f.serve('silent');
    const controller = createCancelController();
    const pending = f.port.send(call(f, url, { cancel: controller.signal }));
    await f.elapse(50);
    // "While waiting" means the request has reached the server. On a real host 50 ms is usually enough for that, but on a loaded machine the TLS handshake
    // alone can take longer, and a cancel then lands before dispatch (nothing reached the server). Wait, bounded, until it has arrived.
    for (let waited = 0; hits() === 0 && waited < 200; waited += 1) await f.elapse(50);
    controller.cancel();
    const outcome = shaped(await pending);
    assert.deepEqual([outcome.kind, outcome.cause], ['no-answer', 'cancelled']);
    assert.equal(hits(), 1);
  });

  run('already cancelled, or already past the deadline: not-sent, and nothing reaches the server', async (f, expected) => {
    const { url, hits } = f.serve('ok');
    expected.unmet = 1;
    const controller = createCancelController();
    controller.cancel();
    assert.deepEqual(shaped(await f.port.send(call(f, url, { cancel: controller.signal }))), { kind: 'not-sent', cause: 'cancelled' });
    assert.deepEqual(shaped(await f.port.send(call(f, url, { deadlineMs: f.now() - 1 }))), { kind: 'not-sent', cause: 'timeout' });
    assert.equal(hits(), 0);
  });

  run('an origin not allow-listed for the audience is refused, and nothing reaches it', async (f, expected) => {
    assert.deepEqual(shaped(await f.port.send(call(f, f.refusedUrl))), { kind: 'not-sent', cause: 'refused-url' });
    const { url, hits } = f.serve('ok');
    assert.deepEqual(shaped(await f.port.send(call(f, url, { audience: 'not-an-audience' }))), { kind: 'not-sent', cause: 'refused-url' });
    Object.assign(expected, { url: 2, unmet: 1 });
    assert.equal(f.refusedHits(), 0);
    assert.equal(hits(), 0);
  });

  run('a caller-supplied credential or impersonation header is refused, and nothing is sent', async (f, expected) => {
    const { url, hits } = f.serve('ok');
    const refused = [
      ...(f.port.credentials === 'host' ? [{ Authorization: 'Bearer from-javascript' }] : []),
      { Cookie: 'session=1' },
      { 'Proxy-Authorization': 'Basic eA==' },
      { MSCRMCallerID: '00000000-0000-0000-0000-000000000002' },
      { CallerObjectId: '00000000-0000-0000-0000-000000000002' },
    ];
    for (const headers of refused) {
      assert.deepEqual(shaped(await f.port.send(call(f, url, { headers }))), { kind: 'not-sent', cause: 'other' }, JSON.stringify(headers));
    }
    Object.assign(expected, { contract: refused.length, unmet: 1 });
    assert.equal(hits(), 0);
  });

  run('framing and authority headers come from the checked bytes and URL: a caller\'s value for one is refused', async (f, expected) => {
    const { url, hits } = f.serve('ok');
    const refused = [{ 'Content-Length': '5' }, { Host: 'fabrikam.crm.dynamics.com' }, { 'Transfer-Encoding': 'chunked' }];
    for (const headers of refused) {
      assert.deepEqual(shaped(await f.port.send(call(f, url, { method: 'POST', body: new Uint8Array(1), headers }))), { kind: 'not-sent', cause: 'other' }, JSON.stringify(headers));
    }
    Object.assign(expected, { contract: refused.length, unmet: 1 });
    assert.equal(hits(), 0);
  });
}

module.exports = { registerHttpConformance, BIG_BODY };
