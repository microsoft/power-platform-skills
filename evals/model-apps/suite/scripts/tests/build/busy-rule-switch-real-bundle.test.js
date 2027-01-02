'use strict'; // @test area=build layer=root kind=behaviour
// A business rule is switched on by a PATCH of its state. Dataverse refuses it while another customization is running (HTTP 429, seen live), and a gateway can
// answer it 503 with a Retry-After. Neither proves that it did not run: so the build waits, looks at the rule, and switches it on again only at the version it read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { answer } = require('../helpers/publish-once-env.js');
const { KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { world, finished } = require('../helpers/new-lag-world.js');

const LOCKED = () => answer(429, '0x80071151', 'Cannot start another [WorkflowSetState] because there is a previous [WorkflowSetState] running at this moment.');
const GATEWAY = (retryAfter) => () => ({ statusCode: 503, headers: { 'content-type': 'text/html', ...(retryAfter ? { 'retry-after': retryAfter } : {}) }, body: '<html><body>Service Unavailable</body></html>' });
const SWITCH = /^\/workflows\([^)]+\)$/;
const APPROVED = { authorize: KITCHEN_SINK_GRANT_KEYS };
const withRule = (s) => { s.businessRules = [{ entity: 'contoso_project', name: 'Hide headcount', conditions: [{ field: 'contoso_name', operator: 'Equals', value: 'x' }], actions: [{ type: 'SetVisibility', field: 'contoso_headcount', visible: false }] }]; };
const environment = () => world(withRule, { hostsRules: true });
const rulesOf = (w) => w.org.find('workflows', (r) => r.category === 2).map((r) => [r.name, r.statecode]);
const switches = (run) => run.posts(SWITCH, /"statecode":1/);
const fault = (how, more = {}) => ({ when: SWITCH, methods: ['PATCH'], body: /"statecode":1/, how, ...more });
const ON = [['Hide headcount', 1]];

for (const [name, how, waits] of [['the customization lock', LOCKED, null], ['a gateway that says when to come again', GATEWAY('7'), 7000]]) {
  test(`${name}: the build waits and switches the rule on again, at the version it read`, async () => {
    const w = environment();
    const conditions = [];
    const run = await w.run(fault((n, forward, req) => { conditions.push(req.headers['If-Match'] ?? req.headers['if-match']); return n < 3 ? how() : forward(); }, { times: 3 }), APPROVED);
    finished(run);
    assert.deepEqual([rulesOf(w), switches(run).length], [ON, 3]);
    assert.equal(conditions[0], undefined);
    for (const condition of conditions.slice(1)) assert.match(condition, /^W\/"\d+"$/, 'the second one can not take effect beside the first');
    if (waits) assert.deepEqual(run.waits.filter((ms) => ms === waits).length, 2);
  });
}

test('the first one had arrived: the rule is on, and nothing is sent again', async () => {
  for (const how of [LOCKED, GATEWAY('7')]) {
    const w = environment();
    const run = await w.run(fault(async (n, forward) => { await forward(); return how(); }), APPROVED);
    finished(run);
    assert.deepEqual([rulesOf(w), switches(run).length], [ON, 1]);
  }
});

test('it arrives late, after the look: the second one is refused by its condition, and the rule is on', async () => {
  const w = environment();
  const run = await w.run(fault(async (n, forward) => {
    if (n === 1) return LOCKED();
    await forward(); // what the first one asked for, done between the look and the second one
    return answer(412, '0x80060882', 'The version of the existing record doesn\'t match the RowVersion property provided.');
  }, { times: 2 }), APPROVED);
  finished(run);
  assert.deepEqual([rulesOf(w), switches(run).length], [ON, 2]);
});

test('a service that stays busy: the wait ends with the budget of the run, and the build stops as it did', async () => {
  const w = environment();
  const run = await w.run(fault(LOCKED, { times: Infinity }), APPROVED);
  assert.match(String(run.halt?.message), /business-rules failed/);
  const waited = run.waits.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited > 4 * 60000 && waited <= 5 * 60000, String(waited));
});

test('a 503 that does not ask to come again, a cut connection and a refusal are not waited out', async () => {
  for (const how of [GATEWAY(), () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }, () => answer(400, '0x80040216', 'An unexpected error occurred.')]) {
    const w = environment();
    const run = await w.run(fault(how, { times: Infinity }), APPROVED);
    assert.match(String(run.halt?.message), /business-rules failed/);
    assert.equal(switches(run).length, 1);
  }
});

test('a build that meets no busy answer sends and reads what it did', async () => {
  const w = environment();
  const run = await w.run(null, APPROVED);
  finished(run);
  assert.deepEqual([rulesOf(w), switches(run).length], [ON, 1]);
});
