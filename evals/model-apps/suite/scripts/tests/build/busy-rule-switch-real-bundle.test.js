'use strict'; // @test area=build layer=root kind=behaviour
// A business rule is switched on by a PATCH of its state. Dataverse refuses it while another customization is running (HTTP 429, seen live), and a gateway can
// answer it 503 with a Retry-After. Neither proves that it did not run: so the build waits, looks at the rule, and switches it on again only at the version it read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { answer } = require('../helpers/publish-once-env.js');
const { KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { world, finished } = require('../helpers/new-lag-world.js');
const ENGINE = '../../../../../../plugins/model-apps/engine';
const { switchLater } = require(`${ENGINE}/features/process-flows/busy-switch.js`);
const { makeThrottleBudget } = require(`${ENGINE}/transport/throttle-budget.js`);
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { withRequestScope } = require(`${ENGINE}/context/request-scope.js`);
const { createCancelController } = require(`${ENGINE}/ports/cancel.js`);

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
const LOOK = /^\/workflows\([^)]+\)$/;
// The switch and the look at the rule are on one address: `how` is asked for both, and told which it is.
const switchAndLook = (how, more = {}) => {
  let looks = 0;
  let sent = 0;
  return { when: LOOK, methods: ['PATCH', 'GET'], times: Infinity, ...more, how: (n, forward, req) => {
    const isLook = req.method === 'GET' && /statecode,statuscode/.test(decodeURIComponent(req.url));
    if (!isLook && !/"statecode":1/.test(req.body || '')) return forward();
    return how({ isLook, n: isLook ? (looks += 1) : (sent += 1) }, forward, req);
  } };
};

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

test('somebody saves the draft during the wait: it is not switched on, and the build says so', async () => {
  for (const how of [LOCKED, GATEWAY('7')]) {
    const w = environment();
    let states = null;
    const run = await w.run(switchAndLook(({ isLook, n }, forward) => (!isLook && n === 1 ? how() : forward()), {
      onWait: () => {
        const [row] = w.org.find('workflows', (r) => r.category === 2);
        const [stored] = [...w.org.rowsOf('workflows').values()].filter((r) => r.data.workflowid === row.workflowid);
        stored.version += 100000;
        stored.data.versionnumber = stored.version;
        stored.data.description = 'changed by a colleague';
        states ||= stored;
      },
    }), APPROVED);
    assert.match(String(run.halt?.message), /business-rules failed/);
    assert.deepEqual([switches(run).length, rulesOf(w), states.data.description], [1, [['Hide headcount', 0]], 'changed by a colleague']);
    assert.match(run.halt.message, /somebody changed it while the build waited\. The build did not switch it and kept it as it is now/);
  }
});

test('the draft the SDK takes back after such a stop is deleted at the version that was read', async () => {
  const w = environment();
  const deletes = [];
  const run = await w.run({ when: LOOK, methods: ['PATCH', 'DELETE'], times: Infinity, how: (n, forward, req) => {
    if (req.method === 'DELETE') deletes.push(req.headers['If-Match'] ?? req.headers['if-match']);
    return /"statecode":1/.test(req.body || '') ? LOCKED() : forward();
  } }, APPROVED);
  assert.match(String(run.halt?.message), /business-rules failed/);
  assert.deepEqual([deletes.length, rulesOf(w)], [1, []]);
  assert.match(deletes[0], /^W\/"\d+"$/);
});

test('the rule can not be read when the busy answer comes: nothing is waited for, and nothing sent again', async () => {
  const w = environment();
  const run = await w.run(switchAndLook(({ isLook, n }, forward) => (isLook || n === 1 ? GATEWAY('7')() : forward())), APPROVED);
  assert.match(String(run.halt?.message), /business-rules failed/);
  assert.deepEqual([switches(run).length, run.waits], [1, []]);
});

test('a Retry-After that is a date is kept to, and one that does not fit in the budget ends the wait', async () => {
  const at = (ms) => new Date(Date.now() + ms).toUTCString();
  for (const [ms, isSwitched] of [[9000, true], [10 * 60000, false]]) {
    const w = environment();
    const run = await w.run(fault((n, forward) => (n === 1 ? GATEWAY(at(ms))() : forward()), { times: 2 }), APPROVED);
    assert.equal(switches(run).length, isSwitched ? 2 : 1);
    if (isSwitched) { finished(run); assert.ok(run.waits.some((wait) => wait > 7000), String(run.waits)); } else assert.deepEqual([/business-rules failed/.test(run.halt?.message), run.waits], [true, []]);
  }
});

test('the look is answered busy too: it is waited for in the same budget, and the rule is switched on', async () => {
  const w = environment();
  const run = await w.run(switchAndLook(({ isLook, n }, forward) => ((isLook && n > 1 && n < 12) || (!isLook && n === 1) ? GATEWAY('9')() : forward())), APPROVED);
  finished(run);
  assert.deepEqual([rulesOf(w), switches(run).length, run.waits.filter((ms) => ms >= 9000).length], [ON, 2, 11]);
  const late = environment();
  const never = await late.run(switchAndLook(({ isLook, n }, forward) => ((isLook && n > 1) || !isLook ? GATEWAY('9')() : forward())), APPROVED);
  assert.match(String(never.halt?.message), /business-rules failed/);
  const waited = never.waits.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited > 4 * 60000 && waited <= 5 * 60000, String(waited));
});

test('a delete that has passed a gate already, where nothing can be added to it any more, is not sent without its condition', async () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const url = `https://contoso.crm.dynamics.com/api/data/v9.0/workflows(${id})`;
  const slot = { draftAt: null };
  const session = { dataverse: { get: async () => ({ status: 200, body: { workflowid: id, statecode: 0, statuscode: 1, '@odata.etag': 'W/"7"' } }) } };
  await switchLater({ status: 429, headers: { 'retry-after': '900' }, body: {} }, [url, { statecode: 1, statuscode: 2 }, {}], () => assert.fail('the wait does not fit'), { session, slots: [slot], throttle: makeThrottleBudget({}), lag: { now: () => 0, random: () => 0 } });
  assert.deepEqual(slot.draftAt('delete', [url])[1].headers, { 'If-Match': 'W/"7"' });
  const scoped = (options) => withRequestScope(options, Object.freeze({}));
  assert.throws(() => slot.draftAt('delete', [url, scoped({})]), { code: 'draft-kept' });
  const bound = [url, scoped({ headers: { 'If-Match': 'W/"7"' } })];
  assert.equal(slot.draftAt('delete', bound), bound);
  const other = [`${url}x`, scoped({})];
  assert.equal(slot.draftAt('delete', other), other, 'another row');
});

test('the run is cancelled during the wait: the wait ends at once with its timer, and the closed session refuses what would follow', async () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const cancel = createCancelController();
  const throttle = makeThrottleBudget({});
  throttle.endWith(cancel.signal); // as the transport of the run does
  const looks = [];
  const session = { dataverse: { get: async (path) => { looks.push(path); return { status: 200, body: { workflowid: id, statecode: 0, statuscode: 1, '@odata.etag': 'W/"7"' } }; } } };
  const args = [`https://contoso.crm.dynamics.com/api/data/v9.0/workflows(${id})`, { statecode: 1, statuscode: 2 }, {}];
  const closed = Object.assign(new Error('This session was closed; nothing was sent.'), { code: 'SESSION_CLOSED' });
  const ended = switchLater({ status: 429, headers: {}, body: {} }, args, async () => { throw closed; }, { session, throttle, clock: createNodeClock(), lag: { now: () => 0, random: () => 0, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } });
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  await new Promise(setImmediate);
  const waiting = timers();
  cancel.cancel();
  await assert.rejects(ended, closed);
  assert.equal(timers(), waiting - 1, 'a timer that is left keeps the process alive for the rest of the wait');
  assert.deepEqual([looks.length, args[2].headers['If-Match']], [1, 'W/"7"']);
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
