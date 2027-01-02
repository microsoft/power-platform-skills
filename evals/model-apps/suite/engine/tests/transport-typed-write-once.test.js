'use strict'; // @test area=hosts layer=unit kind=behaviour
// The send rule of a typed SDK's write (engine/transport/answer-evidence.js writesOnce, its use in http-client.js `call`, and the
// facade's mark, engine/transport/push-result.js sendsWritesOnce): a write an SDK that answers typed push outcomes makes is sent ONCE,
// but for the service protection refusal that asked for a wait, and for a publish or an app delete that lost a SQL deadlock; the same request unmarked is re-sent exactly as it always was.
// Loaded in a bare context, as the client's own tests load it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;

function client(answers) {
  const { exports: { http, evidence, compat, scope } } = loadBare({ http: 'transport/http-client.js', evidence: 'transport/answer-evidence.js', compat: 'transport/push-result.js', scope: 'context/request-scope.js' });
  const once = { WRITE_ONCE: evidence.WRITE_ONCE, writesOnce: evidence.writesOnce, markWriteOnce: compat.markWriteOnce, sendsWritesOnce: compat.sendsWritesOnce };
  const sent = [];
  const waited = [];
  const host = {
    request: async (opts) => { sent.push(opts); return answers.shift(); },
    getToken: () => 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.typed-write-once-test-token',
    now: () => Date.UTC(2026, 0, 1),
    random: () => 0.5,
    sleep: async (ms) => { waited.push(ms); },
    parseDate: (text) => Date.parse(text),
    dataverseOrigin: (text) => (text === ORG ? ORG : null),
    url: { parse: (text) => nodeUrlFacts(text) },
  };
  return { http: http.createHttpClient(ORG, host), once, scope, sent, waited };
}

const limit = (code) => JSON.stringify({ error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });
const ok = { statusCode: 204, headers: {}, body: '' };
const ANSWERS = {
  'a gateway 503': { statusCode: 503, headers: {}, body: '' },
  'a 500': { statusCode: 500, headers: {}, body: '' },
  'a deadlock victim': { statusCode: 500, headers: {}, body: JSON.stringify({ error: { code: '0x80044150', message: 'Generic SQL error. Sql Number: 1205' } }) },
  'the customization lock\'s 429': { statusCode: 429, headers: { 'retry-after': '1' }, body: limit('0x80071151') },
  'a service protection 429 with no wait': { statusCode: 429, headers: {}, body: limit('0x80072322') },
  'a lost answer': { error: 'socket hang up', code: 'ECONNRESET' },
};
// Each write the SDK sends: an update, a row create, a record delete, a column create change set's sibling, a publish.
const WRITES = {
  'a PATCH': (http, options) => http.patch(`${API}/savedqueries(00000000-0000-0000-0000-000000000001)`, { name: 'v' }, options),
  'a row create': (http, options) => http.post(`${API}/savedqueries?$select=savedqueryid`, { name: 'v' }, options),
  'a record DELETE': (http, options) => http.delete(`${API}/savedqueries(00000000-0000-0000-0000-000000000001)`, options),
  'a publish': (http, options) => http.post(`${API}/PublishXml`, { ParameterXml: '<importexportxml/>' }, options),
};

test('a typed SDK\'s write is sent once on every answer but the documented throttle, and a publish\'s deadlock', async () => {
  for (const [what, write] of Object.entries(WRITES)) {
    for (const [answer, res] of Object.entries(ANSWERS)) {
      if (what === 'a publish' && answer === 'a deadlock victim') continue;
      const { http, once, sent } = client([res, ok, ok, ok, ok, ok]);
      await write(http, once.markWriteOnce(undefined)).catch(() => undefined);
      assert.equal(sent.length, 1, `${what}, ${answer}: sent once`);
    }
  }
});

test('a typed SDK\'s publish and its app delete that lose a deadlock are sent again three times, 3 s, 6 s and 12 s apart, and on no other SQL number', async () => {
  const sql = (number) => ({ statusCode: 500, headers: {}, body: JSON.stringify({ error: { code: '0x80044150', message: ` Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: ${number}` } }) });
  const deletesApp = (http, options) => http.delete(`${API}/appmodules(00000000-0000-0000-0000-000000000001)`, options);
  for (const [what, write] of [['a publish', WRITES['a publish']], ['an app DELETE', deletesApp]]) {
    for (const [answers, sends, waits, status] of [
      [[sql(1205), ok], 2, [3000], 204],
      [[1, 2, 3, 4, 5].map(() => sql(1205)), 4, [3000, 6000, 12000], 500],
      [[sql(547), ok], 1, [], 500],
      [[{ statusCode: 503, headers: {}, body: '' }, ok], 1, [], 503],
    ]) {
      const { http, once, sent, waited } = client(answers);
      const res = await write(http, once.markWriteOnce(undefined));
      assert.deepEqual([sent.length, waited, res.status], [sends, waits, status], what);
    }
  }
});

test('one client waits a minute for deadlocks in all, however many publishes lose one', async () => {
  const { http, sent, waited } = client(Array.from({ length: 40 }, () => ANSWERS['a deadlock victim']));
  const sends = [];
  for (let i = 0; i < 5; i += 1) {
    const before = sent.length;
    assert.equal((await WRITES['a publish'](http, undefined)).status, 500);
    sends.push(sent.length - before);
  }
  assert.deepEqual(sends, [4, 4, 3, 3, 1]);
  assert.equal(waited.reduce((sum, ms) => sum + ms, 0), 60000);
});

test('a typed SDK\'s write refused by the service protection limits WITH a wait is sent again; a 401 refreshes the token', async () => {
  for (const [what, write] of Object.entries(WRITES)) {
    const { http, once, sent } = client([{ statusCode: 429, headers: { 'retry-after': '1' }, body: limit('0x80072322') }, ok]);
    const res = await write(http, once.markWriteOnce({ headers: { Prefer: 'return=representation' } }));
    assert.equal(res.status, 204, what);
    assert.equal(sent.length, 2, `${what}: the documented refusal is waited out`);
    assert.equal(sent[1].headers.Prefer, 'return=representation', `${what}: the caller's headers ride on the marked options`);
  }
  const { http, once, sent } = client([{ statusCode: 401, headers: {}, body: '' }, ok]);
  await WRITES['a PATCH'](http, once.markWriteOnce(undefined));
  assert.equal(sent.length, 2);
});

test('unmarked, the same write is re-sent as it always was', async () => {
  const { http, sent } = client([ANSWERS['a gateway 503'], ok]);
  const res = await WRITES['a PATCH'](http, undefined);
  assert.equal(res.status, 204);
  assert.equal(sent.length, 2);
});

test('the mark is put on the very options object (a gate admits a ticket only on its carrier, and the scope stays); frozen options are refused; read as own data only', () => {
  const { once, scope } = client([]);
  const carried = scope.withRequestScope({ headers: {} }, Object.freeze({ id: 'scope-1' }));
  const marked = once.markWriteOnce(carried);
  assert.equal(marked, carried, 'the same object');
  assert.equal(scope.scopeOf(marked).id, 'scope-1');
  assert.throws(() => once.markWriteOnce(Object.freeze({ headers: {} })), /send-once mark/);
  assert.equal(once.writesOnce(marked), true);
  assert.equal(once.writesOnce({ ...marked }), true, 'a copy carries it');
  assert.equal(once.writesOnce({}), false);
  assert.equal(once.writesOnce(Object.defineProperty({}, once.WRITE_ONCE, { get: () => { throw new Error('ran'); } })), false);
});

test('the facade marks a typed SDK\u2019s writes and nothing else; untyped, the host\u2019s client is handed back as it came', async () => {
  const { once } = client([]);
  const calls = [];
  const host = {};
  for (const verb of ['get', 'post', 'patch', 'delete', 'put']) host[verb] = async (...args) => { calls.push([verb, args]); };
  assert.equal(once.sendsWritesOnce(host, false), host);
  const marking = once.sendsWritesOnce(host, true);
  await marking.get('u', { a: 1 });
  await marking.patch('u', { b: 1 }, { headers: {} });
  await marking.delete('u');
  await marking.post('u', { c: 1 });
  assert.deepEqual(calls.map(([verb, args]) => [verb, once.writesOnce(args.at(-1))]), [['get', false], ['patch', true], ['delete', true], ['post', true]]);
  assert.deepEqual(calls[1][1][1], { b: 1 }, 'the body is not touched');
  assert.equal(marking.postRaw, undefined, 'a verb the host lacks stays absent');
});
