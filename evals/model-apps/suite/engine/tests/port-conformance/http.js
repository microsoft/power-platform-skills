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
//                     'trickle'   200, a body of TRICKLE.bytes bytes arriving one byte every TRICKLE.gapMs, each byte progress;
//                     'paused'    the same, except that after TRICKLE.pauseAfter bytes nothing arrives for TRICKLE.pauseMs (three
//                                 times TRICKLE.idleMs) before the rest does.
//                                 A host whose fixture cannot make an answer arrive in pieces answers null for these two, and the
//                                 cases say so rather than proving anything;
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
const { checkHttp, checkHttpOutcome } = require('../../../../../../plugins/model-apps/engine/ports/http.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');

const BIG_BODY = 4096;

// The answers that arrive in pieces, in the numbers a fixture plays and the cases judge by. The idle bound is ten gaps: a reply
// needs no pause of the case's process anywhere near idleMs, and the whole trickle (TRICKLE.bytes gaps) still outlasts it, or
// the case would prove nothing.
const TRICKLE = Object.freeze({ bytes: 12, gapMs: 40, idleMs: 400, pauseAfter: 3, pauseMs: 1_200 });

// A port's idle bound on a real clock is a timer in the process that runs the case, and on a loaded machine that process can go
// unscheduled for hundreds of milliseconds. When it runs again its timers run before its pending reads, so a pause longer than
// the head-room (idleMs less the gap between bytes) fires the idle timer before the byte that arrived meanwhile is read: a
// no-answer timeout the answer did not cause. A heartbeat measures the longest pause of this process's event loop during an
// attempt. An attempt that fails and saw a pause of half the head-room or more proved nothing either way and is run again, at
// most `tries` times; one that fails without such a pause fails the case. A port that bounded the attempt rather than the
// inactivity is wrong on every unpaused attempt, so a retry hides no fault. (It sees the pauses of an in-process port only.)
async function unlessPaused(headroomMs, attempt, tries = 6) {
  for (let n = 1; ; n += 1) {
    let last = performance.now();
    let longest = 0;
    const beat = setInterval(() => { const at = performance.now(); longest = Math.max(longest, at - last); last = at; }, 5);
    try {
      return await attempt(n);
    } catch (error) {
      longest = Math.max(longest, performance.now() - last);
      if (longest < headroomMs / 2 || n === tries) {
        throw new Error(`attempt ${n} of at most ${tries} failed; the longest pause of this process's event loop was ${Math.round(longest)} ms against ${headroomMs} ms of head-room`, { cause: error });
      }
    } finally {
      clearInterval(beat);
    }
  }
}

// How long this process stood still since the call, in ms: each gap between two beats that is longer than a timer's own coarseness (about 16 ms on
// Windows). A bound on real time allows for exactly that and no more, so a slow machine is given what it took and a port is not.
function watchPauses() {
  let last = performance.now();
  let total = 0;
  const beat = () => { const at = performance.now(); if (at - last > 20) total += at - last; last = at; };
  const timer = setInterval(beat, 5);
  return { total: () => { beat(); return total; }, stop: () => clearInterval(timer) };
}

function registerHttpConformance(label, makeFixture) {
  const call = (fixture, url, overrides = {}) => ({
    method: 'GET', url, headers: {}, audience: fixture.audience, deadlineMs: fixture.now() + 30_000, maxResponseBytes: 1_000_000,
    cancel: createCancelController().signal, ...overrides,
  });
  const shaped = (outcome) => { assert.deepEqual(checkHttpOutcome(outcome), [], `the outcome breaks the contract: ${JSON.stringify(outcome)}`); return outcome; };
  // An answered call first, so the host holds an open connection to the server and the call a case judges is on the wire at once. The bounds of the cases below
  // are short, and they hold the making of a connection too: on a busy machine it alone can outlast one (the call is then not-sent, rightly), and the
  // server's process, which is the case's own, can stand still between accepting a connection and its client hearing of it, which restarts an idle bound that late.
  const connected = async (f) => { assert.equal(shaped(await f.port.send(call(f, f.serve('ok').url))).kind, 'reply'); };
  // A bound can also end a call before this process has read the request the host sent: it is given the time to arrive.
  const arrived = async (f, hits, count = 1) => { for (let waited = 0; hits() < count && waited < 200; waited += 1) await f.elapse(50); assert.equal(hits(), count); };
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
    await connected(f);
    const { url, hits } = f.serve('silent');
    const pending = f.port.send(call(f, url, { deadlineMs: f.now() + 200 }));
    await f.elapse(250);
    const outcome = shaped(await pending);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
    await arrived(f, hits);
  });

  // idleMs is advisory: a port that declares `idleTimeout: true` honours it, one that declares false (or nothing) ignores it.
  run('an honoured idleMs ends a silent wait as no-answer timeout before the deadline; an ignored one leaves it to the deadline', async (f) => {
    await connected(f);
    const { url, hits } = f.serve('silent');
    const honoured = f.port.idleTimeout === true;
    // A deadline far off for a port that honours the bound: whatever the machine does, only the bound can have ended the wait before it.
    const started = f.now();
    const deadlineMs = started + (honoured ? 10_000 : 600);
    const pauses = watchPauses();
    try {
      let ended = null;
      const pending = f.port.send(call(f, url, { deadlineMs, idleMs: 100 }));
      pending.then(() => { ended = f.now(); });
      while (ended === null && f.now() < deadlineMs + 100) await f.elapse(25);
      const outcome = shaped(await pending);
      assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
      const [took, still] = [ended - started, pauses.total()];
      if (honoured) assert.ok(ended < deadlineMs && took <= 300 + still, `the idle bound of 100 ms ended the wait after ${Math.round(took)} ms, of which this process stood still for ${Math.round(still)} ms`);
      else assert.ok(ended >= deadlineMs, 'a port that declares no idleTimeout waited on');
    } finally { pauses.stop(); }
    await arrived(f, hits);
  });

  run('an honoured idleMs bounds inactivity, not the attempt: an answer whose bytes keep arriving inside it is a reply however long it takes', async (f) => {
    const served = f.serve('trickle');
    if (served === null) return; // this fixture cannot make an answer arrive in pieces
    await connected(f);
    await unlessPaused(TRICKLE.idleMs - TRICKLE.gapMs, async (attempt) => {
      const started = f.now();
      const outcome = shaped(await f.port.send(call(f, served.url, { idleMs: TRICKLE.idleMs })));
      // The kind first: any other outcome has no body to read, and the message says what it was.
      assert.equal(outcome.kind, 'reply', `the trickle ended as ${JSON.stringify(outcome)}`);
      assert.deepEqual([outcome.status, Buffer.from(outcome.body).toString('utf8')], [200, 'x'.repeat(TRICKLE.bytes)]);
      assert.ok(f.now() - started > TRICKLE.idleMs, 'the answer outlasted idleMs, or it proves nothing');
      await arrived(f, served.hits, attempt);
    });
  });

  run('an honoured idleMs ends an answer whose bytes stop for longer than it: no-answer timeout during the body; an ignored one waits for the rest', async (f) => {
    // The control of the case above: the same answer with one gap of three times idleMs is an idle failure, so a reply there is
    // not a port that ignores inactivity. Within the body a pause of this process only makes the gap longer; before the answer begins
    // one can end the wait there, which proves nothing either way.
    const served = f.serve('paused');
    if (served === null) return; // this fixture cannot make an answer arrive in pieces
    await connected(f);
    await unlessPaused(TRICKLE.idleMs - TRICKLE.gapMs, async (attempt) => {
      const outcome = shaped(await f.port.send(call(f, served.url, { idleMs: TRICKLE.idleMs })));
      if (f.port.idleTimeout === true) assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'during-body'], JSON.stringify(outcome));
      else assert.deepEqual([outcome.kind, outcome.status, Buffer.from(outcome.body).toString('utf8')], ['reply', 200, 'x'.repeat(TRICKLE.bytes)]);
      await arrived(f, served.hits, attempt);
    });
  });

  run('idleMs never extends deadlineMs: the deadline ends a silent wait however long the idle bound', async (f) => {
    await connected(f);
    const { url, hits } = f.serve('silent');
    const pending = f.port.send(call(f, url, { deadlineMs: f.now() + 200, idleMs: 3_600_000 }));
    await f.elapse(250);
    const outcome = shaped(await pending);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
    await arrived(f, hits);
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

module.exports = { registerHttpConformance, BIG_BODY, TRICKLE, unlessPaused };
