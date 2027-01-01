'use strict'; // @test area=teardown layer=recorded kind=behaviour
// THE REGISTERED app.teardown.plan IN THE STRICT REALM, over the real SDK: engine/operations/app-teardown-plan.js run as a host runs
// it — `createEngine(…).run({ op: 'app.teardown.plan', … }, { invocation })` from the engine's bundle, in a realm with only the
// allowed ECMAScript globals — with the vendored SDK core in its own realm behind the host's marshalling adapter, and every host port
// crossing the bridge: the memory host's (helpers/memory-host.js) and the Node host's read-only records port over the recorded
// workspace (scripts/host/node/records-reader.js). The membrane and the realms are strict-app-read.test.js's
// (helpers/app-read-replay.js driveInEngineRealm).
//
// THE ORACLE is the command line's plan mode: helpers/teardown-plan-replay.js recordPlan runs teardown-model-app.js in plan mode over
// the stateful fake environment and records every request it sent, in order, with its answer. The realm's run is answered from that
// recording alone through ONE GLOBAL ORDER — the n-th request must be the n-th the command line sent, or it is refused unsent — and
// must send every one of them and no other. Its answer must be the answer of the same operation in Node, field for field.
//
// The planted controls show the order is enforced, not assumed: two requests swapped, an order one request short (the engine's
// last request is "after the last"), and an order one request longer (the engine sends fewer than it holds).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { recordPlan, runPlanInNode, runPlanInStrictRealm } = require('../helpers/teardown-plan-replay.js');
const { hostAnswering } = require('../helpers/app-read-replay.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ROOT = makeTempDir('strict-teardown-plan-');
test.after(() => { disposeSdkRealm(); fs.rmSync(ROOT, { recursive: true, force: true }); });
const recordings = new Map();
async function recorded(name) {
  if (!recordings.has(name)) recordings.set(name, await recordPlan(name, { root: path.join(ROOT, name) }));
  return recordings.get(name);
}

// The plan (pages found and named), a failed preview (a receipt that is not one), records of a teardown and of pages pending, and a
// workspace that was never made.
for (const name of ['pages', 'malformed-receipt', 'teardown-receipt', 'pending', 'no-workspace']) {
  test(`${name}: the strict realm sends the command line's requests in its global order and answers as Node does`, async () => {
    const rec = await recorded(name);
    const answering = hostAnswering(rec.sent);
    const { answer, verdict } = await runPlanInStrictRealm(answering, rec);
    assert.deepEqual(answering.offOrder, []);
    assert.equal(answering.sentCount(), rec.sent.length, 'every request the command line sent, and no other');
    assert.ok(answering.auth.every(Boolean), 'every request carries a bearer token');
    assert.deepEqual(verdict.problems, []);
    // What the core asked of its host: nothing — no XML library, no `globalThis`, no bytes, and no clock or URL, which the engine hands
    // the SDK as host functions made from the host's ports (engine/transport/sdk-host.js).
    assert.deepEqual(verdict.coreTouches, []);
    answering.host.assertDone();
    const inNode = (await runPlanInNode(hostAnswering(rec.sent), rec)).answer;
    assert.deepEqual(answer, inNode, 'the same answer in Node');
    if (name === 'malformed-receipt') {
      assert.equal(answer.ok, false);
      assert.equal(answer.error.code, 'OPERATION_FAILED');
    } else {
      assert.equal(answer.ok, true, JSON.stringify(answer));
      assert.equal(answer.result.ok, true);
      assert.ok(answer.result.lines.length > 0, 'a plan with lines');
    }
    if (name === 'no-workspace') assert.equal(fs.existsSync(rec.workspace), false, 'the folder the plan reads is never made');
  });
}

test('planted: an order with two requests swapped, one short or one longer is each refused or seen', async () => {
  const { sent, ...rest } = await recorded('pages');
  const rec = { sent, ...rest };
  assert.notEqual(new URL(sent[0].url).pathname, new URL(sent[1].url).pathname);

  const swapped = hostAnswering(sent, [sent[1], sent[0], ...sent.slice(2)]);
  const a = (await runPlanInStrictRealm(swapped, rec)).answer;
  assert.ok(!(a.ok && a.result.ok), 'a swapped order is not a plan');
  assert.match(swapped.offOrder[0] || '', /^request 1: GET .+, where the command line sent GET /);

  const short = hostAnswering(sent, sent.slice(0, -1));
  const b = (await runPlanInStrictRealm(short, rec)).answer;
  assert.ok(!(b.ok && b.result.ok), 'an order one request short is not a plan');
  assert.match(short.offOrder[0] || '', new RegExp(`^request ${sent.length}: GET .+, after the last the command line sent$`));

  const longer = [...sent, sent[sent.length - 1]];
  const extra = hostAnswering(sent, longer);
  await runPlanInStrictRealm(extra, rec);
  assert.deepEqual(extra.offOrder, []);
  assert.notEqual(extra.sentCount(), longer.length, 'a request the order holds and the engine never sent is seen');
});
