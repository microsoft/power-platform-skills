'use strict';
// The environment the publish-once tests run a build in (publish-once-build.test.js, publish-answer-shapes.test.js): the REAL vendored SDK,
// the plugin's own HTTP client and the stateful fake of helpers/fake-lifecycle-org.js, with a fault seam at the fake's socket - what
// reached the wire is recorded there, whatever a layer above made of the answer - and the answers and assertions those tests share.
const assert = require('node:assert/strict');
const { makeTempDir } = require('./temp-dirs.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('./lifecycle-harness.js');

const PUBLISH = /\/PublishXml$/;
// A Dataverse refusal is an OData error body:
//   { "error": { "code": "0x80040216", "message": "An unexpected error occurred." } }
// A deadlock victim is the generic SQL error whose message ends in the SQL deadlock number (http-client.js SQL_DEADLOCK_VICTIM).
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#parse-errors-from-the-response
const answer = (statusCode, code, message) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message } }) });
const UNAVAILABLE = () => answer(503, '0x80040216', 'An unexpected error occurred.');
const DEADLOCK = () => answer(500, '0x80044150', ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205');
// The same deadlock in its other form, live-captured on a publish (http-client.js swallowedDeadlock), and its code with other words, which is not one.
const SWALLOWED = () => answer(500, '0x80040255', 'The transaction of the SQL command has already been rolled back or committed; this is usually caused by a swallowed SQL deadlock exception.');
const NOT_SWALLOWED = () => answer(500, '0x80040255', 'The transaction of the SQL command has already been rolled back or committed.');
// The customization lock's refusal, with the wait it asks for: not the service protection refusal, and no proof the publish did not run.
const LOCKED = () => {
  const refused = answer(429, '0x80071151', 'Cannot start another [PublishXml] because there is a previous [Import] running at this moment.');
  return { ...refused, headers: { ...refused.headers, 'retry-after': '40' } };
};
const cut = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
// A service protection refusal (0x80072322, the number of requests) with the Retry-After it gives - none, '0' or a positive wait. Only one
// that asks for a positive wait is the documented refusal to start a request:
// https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
const PROTECTED = (retryAfter) => {
  const refused = answer(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.');
  return retryAfter === undefined ? refused : { ...refused, headers: { ...refused.headers, 'retry-after': retryAfter } };
};
// A 500 that is not the generic SQL error, whose words only quote the deadlock number: not a deadlock victim.
const QUOTES_DEADLOCK = () => answer(500, '0x80040216', 'Error while saving Sql Number: 1205');

// A fake environment behind a seam at its socket. `wire`: every request handed to the socket, in order - a PublishXml with its
// ParameterXml. A fault names the publish it meets by its place among the PublishXml POSTs sent since `arm()`, and whether it meets
// every send of that same body (`every`) or only the first; `read(where, body)` may answer a GET in place of the fake: one sent after the
// first publish since `arm()`; `write(where, req)` may answer any other request since then;
// `shape(where, answer)` may answer any GET since then with a changed copy of the fake's own answer. `createMakerSdk`: the
// harness's SDK factory, when a case reshapes what an SDK answers.
// The client's own waits are skipped unless a case brings its own `observer`.
function environment({ createMakerSdk, observer = { clientDeps: { sleep: async () => {} } } } = {}) {
  const org = createLifecycleOrg({ siteMapKeepsToken: true, newAppDefaults: true }); // as the service does: what a build does after a lost publish answer turns on it
  const forward = org.request;
  const wire = [];
  let armed = false;
  let publishes = 0;
  let fault = null;
  let met = null;
  let read = null;
  let write = null;
  let shape = null;
  org.request = async (req) => {
    const url = new URL(req.url);
    const where = decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, '');
    let body = {};
    try { body = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : {}; } catch { /* not JSON */ }
    const sent = { method: req.method, where, ...(PUBLISH.test(url.pathname) ? { xml: body.ParameterXml } : {}) };
    wire.push(sent);
    if (armed && sent.xml !== undefined) {
      const place = publishes++;
      if (fault && (place === fault.at || (fault.every && met !== null && sent.xml === met))) {
        if (met === null) met = sent.xml;
        sent.faulted = true;
        return fault.answer(req, sent, forward);
      }
    }
    // A read is replaced only after the first publish since arm(): what the run read before it is the fake's own.
    if (armed && read && publishes > 0 && req.method === 'GET') {
      const replaced = await read(where, req, forward);
      if (replaced) return replaced;
    }
    if (armed && write && req.method !== 'GET') {
      const replaced = await write(where, req, forward);
      if (replaced) return replaced;
    }
    return armed && shape && req.method === 'GET' ? shape(where, await forward(req)) : forward(req);
  };
  return {
    org,
    wire,
    arm(next = null, reads = null, options = {}) { armed = true; fault = next; read = reads; write = options.write || null; shape = options.shape || null; publishes = 0; met = null; return wire.length; },
    harness: createLifecycleHarness(org, makeTempDir('publish-once-'), { ...(createMakerSdk ? { createMakerSdk } : {}), ...(observer ? { observer } : {}) }),
  };
}
const publishesSince = (env, mark) => env.wire.slice(mark).filter((r) => r.xml !== undefined);
// How many times in a row the publish at `at` was sent: the same body, one send after another. The app's own publishes share a body, so
// a later publish of the app is not counted as a re-send of an earlier one.
const sendsInARow = (sent, at) => { let n = 1; while (sent[at + n] && sent[at + n].xml === sent[at].xml) n += 1; return n; };
// The scopes of a ParameterXml, its GUIDs elided, for a message: `<entities><entity>contoso_task</entity></entities>`.
const scopes = (xml) => String(xml).replace(/<\/?importexportxml>/g, '').replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'G');

async function build(env, opts = {}) {
  const waits = [];
  try {
    const out = await env.harness.build(kitchenSinkSpec(), { sleep: async (ms) => { waits.push(ms); }, ...opts });
    return { halt: null, out, waits };
  } catch (halt) {
    return { halt, out: null, waits };
  }
}

// A healthy kitchen-sink build sends its PublishXml in this order (the fake answers each). A case names the one it faults by its place and
// checks the body it met, so a change of order fails here rather than faulting another publish.
const ORDER = {
  plainTables: 5, // the publish of the tables before the app (managed/table-publish.js publishTablesXml), raw
  pinnedApp: 7, // the app's publish after its tables are pinned (publishPinned), raw
  sdkApp: 10, // the app's publish through the SDK (publishApp)
  envelope: 11, // the tables and the app in one envelope through the SDK (publishTargets)
};
const SHAPES = {
  plainTables: /^<entities>(<entity>contoso_[a-z]+<\/entity>){3}<\/entities>$/,
  pinnedApp: /^<appmodules><appmodule>G<\/appmodule><\/appmodules>$/,
  sdkApp: /^<appmodules><appmodule>G<\/appmodule><\/appmodules>$/,
  envelope: /^<entities>(<entity>contoso_[a-z]+<\/entity>){2}<\/entities><appmodules><appmodule>G<\/appmodule><\/appmodules>$/,
};

// A build whose publish at `which` was sent and its answer left open stops owed: one send of that body, nothing published after it - not
// by a fallback, not by the stopped build's cleanup - no wait, and the stop is one no attempt runs again.
function assertOwedStop(run, env, mark, which) {
  const sent = publishesSince(env, mark);
  const faulted = sent.findIndex((r) => r.faulted);
  assert.equal(faulted, ORDER[which], `the publish faulted is the ${which} one (sent: ${sent.map((r) => scopes(r.xml)).join(' | ')})`);
  assert.match(scopes(sent[faulted].xml), SHAPES[which]);
  // What was sent is checked before how the build ended: a fallback or cleanup that sends again fails on the wire, not only on the exit.
  assert.deepEqual(sent.slice(faulted + 1).map((r) => scopes(r.xml)), [], 'no PublishXml is sent after the one left open');
  assert.equal(sendsInARow(sent, faulted), 1, 'the publish left open is sent once');
  assert.deepEqual(run.waits, [], 'no wait for another attempt');
  assert.ok(run.halt, `the build stopped (it answered ${run.out && JSON.stringify(run.out.result).slice(0, 300)})`);
  assert.equal(run.halt.code, 'publish-owed', run.halt.message);
  assert.equal(run.halt.retry, 'never', 'no attempt of the whole build runs it again');
  assert.match(run.halt.message, /it was not sent again/);
}

module.exports = { PUBLISH, answer, UNAVAILABLE, DEADLOCK, SWALLOWED, NOT_SWALLOWED, LOCKED, cut, PROTECTED, QUOTES_DEADLOCK, environment, publishesSince, sendsInARow, scopes, build, ORDER, SHAPES, assertOwedStop };
