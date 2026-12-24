'use strict';
// The requests the observation tests send through host/dataverse-auth.js dataverseRequest's injected seam (helpers/request-observation.js),
// each with the answers the seam hands it. Every answer field is scripted: a read of any other throws (the recorder is strict). A field
// listed with more than one value answers a different value on a later read, so a port that reads it twice decides on what it saw last.
const FIELDS = ['error', 'code', 'incompleteResponse', 'statusCode', 'body', 'headers'];
/** An answer's plan: the fields given, every other one absent. */
const answer = (fields) => Object.fromEntries(FIELDS.map((key) => [key, fields[key] || ['$undefined']]));
const json = (value) => JSON.stringify(value);
const PROTECTION = json({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });
const DEADLOCK = json({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } });
const OTHER_SQL = json({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627' } });
const ok = (status, body = '') => answer({ statusCode: [status], body: [body] });
const POST = (path, answers, more = {}) => ({ method: 'POST', path, body: { name: 'A' }, answers, ...more });

// Requests the raw POST rule does not govern: each runs the loop of the base commit, so the base commit's own run is the oracle.
const UNGOVERNED = {
  'a GET whose connection dropped is sent again': { method: 'GET', path: 'accounts', answers: [{ plan: answer({ error: ['socket hang up'] }) }, { plan: ok(200, '{"value":[]}') }] },
  'a GET answered 401 reads a fresh token and is sent again': { method: 'GET', path: 'accounts', answers: [{ plan: ok(401) }, { plan: ok(200, '{"value":[]}') }] },
  'a GET answered 503 waits and is sent again': { method: 'GET', path: 'accounts', answers: [{ plan: ok(503) }, { plan: ok(200, '{"value":[]}') }] },
  'a GET whose failure has empty words is read as the older loop read it': { method: 'GET', path: 'accounts', answers: [{ plan: answer({ error: ['', '$undefined'], statusCode: [401] }) }, { plan: ok(200, '{"value":[]}') }] },
  'a GET cancelled before it was sent is not sent again': { method: 'GET', path: 'accounts', answers: [{ plan: answer({ error: ['The operation was aborted'] }), evidence: { kind: 'not-sent', cause: 'cancelled', diagnosed: false } }] },
  'a GET sent once hands its 503 back': { method: 'GET', path: 'accounts', opts: { once: true }, answers: [{ plan: ok(503) }] },
  'a PATCH answered 412 hands back its headers': { method: 'PATCH', path: 'accounts(1)', body: { name: 'A' }, opts: { includeHeaders: true }, answers: [{ plan: answer({ statusCode: [412], body: [json({ error: { code: '0x80060882', message: 'The version of the existing record does not match.' } })], headers: [{ $watch: 'answer0.headers', plan: { etag: ['W/"1"'] } }] }) }] },
  'the AddSolutionComponent action answered 503 waits and is sent again': POST('AddSolutionComponent', [{ plan: ok(503) }, { plan: ok(204) }]),
  'the AddSolutionComponent action cut off after its status is not sent again': POST('AddSolutionComponent', [{ plan: answer({ error: ['aborted'], incompleteResponse: [true], statusCode: [201] }) }]),
  'the AddSolutionComponent action reached through a dot segment keeps the older loop': POST('x/../AddSolutionComponent', [{ plan: ok(503) }, { plan: ok(204) }]),
};

// Raw POSTs: each answer is read in the fixed order - the private evidence, then error, the cut marker and the status once each, the
// body only for a 429 or 500 that may be retried and on return, the headers only for a Retry-After nothing private kept (and then only
// the one field) or when the caller asked for them - and the trace is exactly that, a field never read included by its absence.
const A = (n, ...fields) => fields.map((field) => `answer${n}.${field}`);
const HEAD = (n) => A(n, 'error', 'incompleteResponse', 'statusCode');
const ACCOUNTS = 'Settle it with GET accounts(<primary-key>) before resending.';
const NONE = 'No single settling read can be determined; verify the action\'s effect before resending.';
const unknown = (what, guidance = ACCOUNTS) => ({ error: `POST outcome unknown (${what}); this attempt was not retried. ${guidance}` });
const done = (status, data = null, headers = 'none') => ({ status, data, headers });
const AT = Date.UTC(2100, 11, 31, 23, 59, 0);

const GOVERNED = {
  'a 204 is read once, its headers only when asked for': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [204, 500], body: ['', 'read twice'], headers: [{ $watch: 'answer0.headers', plan: { 'odata-entityid': ['x'] } }] }) }], { opts: { includeHeaders: true } }),
    expected: { trace: [...HEAD(0), ...A(0, 'body', 'headers')], ended: done(204, null, 'given'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a 204 not asked for its headers never reads them': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [204], body: [''], headers: [{ $throw: 'headers read' }] }) }]),
    expected: { trace: [...HEAD(0), ...A(0, 'body')], ended: done(204), sent: 1, waits: [], tokenReads: [false] },
  },
  'an answer cut off stops on its cut marker, its status never read': {
    spec: POST('accounts', [{ plan: answer({ error: ['aborted'], incompleteResponse: [true, false], statusCode: [{ $throw: 'status read' }] }) }]),
    expected: { trace: A(0, 'error', 'incompleteResponse'), ended: unknown('incomplete response'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a failure with empty words and a status stops once, however it reads later': {
    spec: POST('accounts', [{ plan: answer({ error: ['', '$undefined'], statusCode: [401] }) }]),
    expected: { trace: HEAD(0), ended: unknown('incomplete response'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a lost answer stops on its words alone': {
    spec: POST('accounts', [{ plan: answer({ error: ['socket hang up'] }) }]),
    expected: { trace: HEAD(0), ended: unknown('transport failure'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a 503 stops on its status, its body never read': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [503], body: [{ $throw: 'body read' }] }) }]),
    expected: { trace: HEAD(0), ended: unknown('HTTP 503'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a 503 at a spelling that is not the root action stops naming no read': {
    spec: POST('/AddSolutionComponent', [{ plan: ok(503) }]),
    expected: { trace: HEAD(0), ended: unknown('HTTP 503', NONE), sent: 1, waits: [], tokenReads: [false] },
  },
  'a 500 whose body is no deadlock stops after one read of the body': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [500], body: [OTHER_SQL, DEADLOCK] }) }]),
    expected: { trace: [...HEAD(0), ...A(0, 'body')], ended: unknown('HTTP 500'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a proved deadlock waits and is sent again': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [500], body: [DEADLOCK, OTHER_SQL] }) }, { plan: ok(204) }]),
    expected: { trace: [...HEAD(0), ...A(0, 'body'), ...HEAD(1), ...A(1, 'body')], ended: done(204), sent: 2, waits: [2000], tokenReads: [false] },
  },
  'a proved deadlock on the last attempt is handed back from its one read': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [500], body: [DEADLOCK, OTHER_SQL] }) }], { opts: { once: true } }),
    expected: { trace: [...HEAD(0), ...A(0, 'body')], ended: done(500, JSON.parse(DEADLOCK)), sent: 1, waits: [], tokenReads: [false] },
  },
  'a protection 429 finds its Retry-After by name, reads it once, and the clock once for a date': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [429], body: [PROTECTION], headers: [{ $watch: 'answer0.headers', plan: { 'Content-Type': [{ $throw: 'unrelated value read' }], 'Retry-After': ['Fri, 31 Dec 2100 23:59:59 GMT', '0'] } }] }) }, { plan: ok(204) }], { nowMs: AT }),
    expected: { trace: [...HEAD(0), ...A(0, 'body', 'headers'), 'answer0.headers keys', 'answer0.headers describe Content-Type', 'answer0.headers describe Retry-After', 'answer0.headers.Retry-After', 'Date.now', ...HEAD(1), ...A(1, 'body')], ended: done(204), sent: 2, waits: [2000], tokenReads: [false] },
  },
  'a protection 429 on the last attempt reads no body for a decision and no header': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [429], body: [PROTECTION], headers: [{ $throw: 'headers read' }] }) }], { opts: { once: true } }),
    expected: { trace: [...HEAD(0), ...A(0, 'body')], ended: done(429, JSON.parse(PROTECTION)), sent: 1, waits: [], tokenReads: [false] },
  },
  'a protection 429 whose socket kept its Retry-After never reads the public headers': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [429], body: [PROTECTION], headers: [{ $throw: 'headers read' }] }), retryAfter: ['7'] }, { plan: ok(204) }]),
    expected: { trace: [...HEAD(0), ...A(0, 'body'), ...HEAD(1), ...A(1, 'body')], ended: done(204), sent: 2, waits: [2000], tokenReads: [false] },
  },
  'a protection 429 whose socket kept no Retry-After is handed back without reading the public headers': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [429], body: [PROTECTION], headers: [{ $throw: 'headers read' }] }), retryAfter: [] }]),
    expected: { trace: [...HEAD(0), ...A(0, 'body')], ended: done(429, JSON.parse(PROTECTION)), sent: 1, waits: [], tokenReads: [false] },
  },
  'a failure proved never sent is sent again': {
    spec: POST('accounts', [{ plan: answer({ error: ['connect ECONNREFUSED 127.0.0.1:443'] }), evidence: { kind: 'not-sent', cause: 'refused', diagnosed: true } }, { plan: ok(204) }]),
    expected: { trace: [...HEAD(0), ...HEAD(1), ...A(1, 'body')], ended: done(204), sent: 2, waits: [], tokenReads: [false] },
  },
  'a failure whose evidence names a status stops before any field is read': {
    spec: POST('accounts', [{ plan: answer({ error: [{ $throw: 'error read' }] }), evidence: { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 201, diagnosed: true } }]),
    expected: { trace: [], ended: unknown('incomplete response'), sent: 1, waits: [], tokenReads: [false] },
  },
  'a 401 reads a fresh token and is sent again': {
    spec: POST('accounts', [{ plan: answer({ statusCode: [401], body: [{ $throw: 'body read' }] }) }, { plan: ok(204) }]),
    expected: { trace: [...HEAD(0), ...HEAD(1), ...A(1, 'body')], ended: done(204), sent: 2, waits: [], tokenReads: [false, true] },
  },
};

module.exports = { UNGOVERNED, GOVERNED };
