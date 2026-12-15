'use strict'; // @test area=genpage layer=unit kind=behaviour
// engine/features/pages/typed-push.js refusedToStart: which page-write answers an SDK with typed outcomes calls unknown are the
// service protection limits declining to start the change set, and so are waited out and sent again (the one re-send the plan keeps
// for a typed bundle); every other answer stays final and is sent once.
const test = require('node:test');
const assert = require('node:assert/strict');
const { refusedToStart, typedPushMark } = require('../../../../../plugins/model-apps/engine/features/pages/typed-push.js');

const BATCH = 'https://contoso.crm.dynamics.com/api/data/v9.0/$batch';
const connectionError = (statusCode, body, url = BATCH) => Object.assign(new Error(`HTTP ${statusCode}`), { code: 'CONNECTION_ERROR', statusCode, url, cause: body });
// The adapter's own shape: frozen facts on a non-enumerable own data property (engine/transport/push-result.js).
const typedUnknown = (error, extra = {}) => Object.defineProperty(Object.assign(new Error('push genPage p1: unknown'), { code: 'PUSH_OUTCOME_UNKNOWN' }), 'pushFacts', {
  value: Object.freeze({ type: 'genPage', id: 'p1', outcome: 'unknown', primary: 'unknown', knownEffects: [], resend: 'never', error, ...extra }), enumerable: false,
});
const limit = (code) => ({ error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });

test('a service protection 429 at the page $batch is handed back as the client\'s own answer, which is no longer final', () => {
  for (const code of ['0x80072322', '0x80072321', '0x80072326']) {
    const answer = connectionError(429, limit(code));
    const thrown = typedUnknown(answer);
    assert.equal(typedPushMark(thrown), 'final', 'the SDK called it unknown');
    assert.equal(refusedToStart(thrown, 9000), answer, code);
    assert.equal(typedPushMark(refusedToStart(thrown, 9000)), null, `${code}: the backend sorts it as the vendored bundle's throttle`);
  }
});

test('every other answer stays as it came, and so stays final: sent once', () => {
  const cases = [
    ['the customization lock\'s 429', typedUnknown(connectionError(429, limit('0x80071151')))],
    ['a 429 with no code', typedUnknown(connectionError(429, { error: { message: 'busy' } }))],
    ['a 503', typedUnknown(connectionError(503, limit('0x80072322')))],
    ['not the $batch', typedUnknown(connectionError(429, limit('0x80072322'), 'https://contoso.crm.dynamics.com/api/data/v9.0/msdyn_pages'))],
    ['a committed effect', typedUnknown(connectionError(429, limit('0x80072322')), { knownEffects: [{ phase: 'primary', operation: 'create', targetId: 'p1' }] })],
    ['a partial', typedUnknown(connectionError(429, limit('0x80072322')), { outcome: 'partial' })],
  ];
  for (const [what, thrown] of cases) assert.equal(refusedToStart(thrown, 9000), thrown, what);
  // The vendored bundle: no facts, so the error is the backend's to read as it always was.
  const plain = connectionError(429, limit('0x80072322'));
  assert.equal(refusedToStart(plain, 9000), plain);
});

// D2 keeps the re-send for a service protection 429 WITH a `Retry-After`: the documented answer always carries one, so a 429 that asks
// for no wait is not the documented refusal and nothing proves it did not start. It stays final: sent once.
test('a service protection 429 that asks for no wait stays final', () => {
  const thrown = typedUnknown(connectionError(429, limit('0x80072322')));
  for (const asked of [0, undefined, -1, Number.NaN]) assert.equal(refusedToStart(thrown, asked), thrown, String(asked));
});
