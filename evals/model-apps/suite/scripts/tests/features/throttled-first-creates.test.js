'use strict'; // @test area=features layer=root kind=behaviour
// The first create of a business rule or a process flow while Dataverse takes no more requests. Its answer then proves that the create did not start:
//   429, Retry-After: 2  { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// so the build waits as long as it may and sends the same create again, under the same id. Any other answer leaves open whether the create ran: nothing is sent again.
// Declared ones are sent once per record (service-waits.js sendCreate); the others are waited out by the HTTP client.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits
const test = require('node:test');
const assert = require('node:assert/strict');
require('../helpers/route-oracle-org.js').makeOrg(); // first: it sets the id source of the organisation the others load
const { mainRun, ruleSpec, workflowsOn } = require('../helpers/engine-entry-route.js');
const { world, finished } = require('../helpers/new-lag-world.js');
const { KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { AS, chain, engineBuild } = require('../helpers/workflow-reclaim-cut.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');

const coded = (statusCode, code, headers = {}) => ({ statusCode, headers, body: { error: { code, message: 'Not now.' } } });
const refused = (after) => ({ ...coded(429, '0x80072322', { 'retry-after': after }), unapplied: true });
const OPEN = {
  'the customization lock': coded(429, '0x80071151', { 'retry-after': '1' }),
  'a limit that asks for no wait': coded(429, '0x80072322'),
  'a gateway\'s 429': { statusCode: 429, headers: { 'retry-after': '1' }, body: 'Too Many Requests' },
  'a gateway\'s 503': coded(503, '0x80040216', { 'retry-after': '1' }),
};
const isCreate = (e) => e.method === 'POST' && /^workflows/.test(e.path);

// The waits of a run take no time: its clock is moved on by them.
async function waiting(run) {
  const own = { setTimeout: globalThis.setTimeout, now: Date.now };
  const waits = [];
  let ahead = 0;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (!(ms >= 900 && ms <= 11000)) return own.setTimeout(fn, ms, ...rest);
    waits.push(ms);
    ahead += ms;
    return own.setTimeout(fn, 0, ...rest);
  };
  Date.now = () => own.now() + ahead;
  try { return { ...(await run()), waits }; } finally { globalThis.setTimeout = own.setTimeout; Date.now = own.now; }
}

for (const kind of ['rule', 'bpf']) {
  const as = { ...AS[kind], phases: [AS[kind].phase] };
  // One environment and one app folder; `build` answers what one build of the declared rule or flow sent, and how it ended.
  const environment = () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('throttled-create-');
    return { wire, async build() {
      const [from, warned] = [wire.log.length, []];
      const warn = (line) => warned.push(line);
      const r = await waiting(() => engineBuild(as, { wire, dir, caller: () => ({ warn, throttle: makeThrottleBudget({ warn }) }) }));
      const sent = wire.log.slice(from).filter((e) => e.method !== 'GET');
      const store = r.store.readGroup(as.family, as.key);
      return { stop: chain(r.err || (r.out && r.out.error)), creates: sent.filter(isCreate).map((e) => JSON.stringify(e.body)), switched: sent.filter((e) => e.method === 'PATCH').length, waits: r.waits, warned: warned.join('\n'), pending: store.pending, made: store.committed && store.committed.records[0].origin };
    } };
  };

  test(`a declared ${kind} whose create Dataverse refused for too many requests is created by the same build, under the same id`, async () => {
    const { wire, build } = environment();
    wire.script(isCreate, refused('2'));
    wire.script(isCreate, refused('7'));
    const r = await build();
    assert.equal(r.stop, '');
    assert.deepEqual([r.creates.length, new Set(r.creates).size, r.switched, r.made], [3, 1, 1, 'created']);
    assert.deepEqual(r.waits.filter((ms) => ms > 1000), [2000, 7000], 'as long as it was asked');
    assert.match(r.warned, /Dataverse took no more requests when a (rule|process flow) was to be created \(HTTP 429\); waiting 7 s before sending it again \(9 s of the 5 minutes/);
    assert.equal(wire.rows.size, 1);
  });

  test(`a declared ${kind} whose wait does not fit in the run stops with nothing created, and the same command creates it under the same id`, async () => {
    const { wire, build } = environment();
    wire.script(isCreate, refused('3600'));
    const r = await build();
    assert.match(r.stop, /Dataverse took no more requests just now \(HTTP 429\), so it was not created\. Nothing of it is there\. Wait a few minutes, then run the same command again: it goes on from here/);
    assert.deepEqual([r.creates.length, r.waits.filter((ms) => ms > 1000), wire.rows.size], [1, [], 0]);
    const next = await build();
    assert.deepEqual([next.stop, next.creates, next.switched, next.made], ['', r.creates, 1, 'created']);
  });

  for (const [what, answer] of Object.entries(OPEN)) {
    for (const ran of [false, true]) {
      test(`a declared ${kind} whose create was answered by ${what} is not sent again, ${ran ? 'though it was carried out' : 'neither now nor by the next build'}`, async () => {
        const { wire, build } = environment();
        wire.script(isCreate, { ...answer, unapplied: !ran });
        const r = await build();
        assert.notEqual(r.stop, '');
        assert.deepEqual([r.creates.length, Boolean(r.pending)], [1, true]);
        assert.deepEqual([(await build()).creates, wire.rows.size], [[], ran ? 1 : 0]);
      });
    }
  }

  test(`a declared ${kind} refused for too many requests, then answered in a way that leaves it open, is not sent a third time`, async () => {
    const { wire, build } = environment();
    wire.script(isCreate, refused('2'));
    wire.script(isCreate, { ...OPEN['a gateway\'s 503'], unapplied: true });
    const r = await build();
    assert.notEqual(r.stop, '');
    assert.equal(r.creates.length, 2);
    assert.deepEqual((await build()).creates, []);
  });
}

test('the whole command: the wait leaves nothing behind that would hold the table of the rule back from its publish', async (t) => {
  const wire = createWorkflowWire();
  wire.script(isCreate, refused('2'));
  const published = [];
  const serve = workflowsOn(wire);
  const answer = (req, text) => {
    if (/\/PublishXml$/.test(new URL(req.url).pathname)) published.push(text);
    return serve(req, text);
  };
  const { settled, run } = await waiting(() => mainRun(t, ruleSpec(), { answer }));
  const said = run.cli.stderrText();
  assert.equal(settled.exitCode, 0, `${settled.thrown && settled.thrown.message}\n${said}`);
  assert.equal(wire.log.filter(isCreate).length, 2);
  assert.ok(published.some((xml) => xml.includes('contoso_project')));
  assert.doesNotMatch(said, /was not published|refused or unknown/);
});

for (const [what, when, change] of [
  ['rule', /CreateProcessWithWfomJson/, (s) => { s.businessRules = [{ entity: 'contoso_project', name: 'Hide headcount', conditions: [{ field: 'contoso_name', operator: 'Equals', value: 'x' }], actions: [{ type: 'SetVisibility', field: 'contoso_headcount', visible: false }] }]; }],
  ['process flow', /^\/workflows$/, (s) => { s.businessProcessFlows = [{ entity: 'contoso_project', name: 'Steps', stages: [{ name: 'One', steps: [{ field: 'contoso_name', name: 'Name' }] }] }]; }],
]) {
  test(`a ${what} that is not declared is waited for by the HTTP client, and not sent again after an answer that leaves it open`, async () => {
    const answered = (a) => ({ ...a, headers: { ...a.headers, 'content-type': 'application/json' }, body: JSON.stringify(a.body) });
    const run = async (how) => world(change, { hostsRules: true }).run({ when, times: 9, how }, { authorize: KITCHEN_SINK_GRANT_KEYS });
    const waited = await run((n, forward) => (n < 3 ? answered(refused('2')) : forward()));
    finished(waited);
    assert.deepEqual([waited.posts(when).length, new Set(waited.posts(when).map((p) => p.body)).size], [3, 1]);
    for (const open of [OPEN['the customization lock'], OPEN['a gateway\'s 503']]) {
      const stopped = await run((n, forward) => (n === 1 ? answered(open) : forward()));
      assert.ok(stopped.halt);
      assert.equal(stopped.posts(when).length, 1);
    }
  });
}
