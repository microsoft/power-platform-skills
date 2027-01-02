'use strict'; // @test area=download layer=recorded kind=golden
// The download of an app whose solution holds a business rule, on the path the recorded download never takes: its inventory reads
// the solution's process ids and then those processes (engine/read/app-inventory.js), so it can name the rule as not round-tripped.
// The command line downloads it from the stateful fake environment and every request it sends is recorded (helpers/app-read-replay.js).
// The engine in Node, answered from that recording alone, must send exactly the same requests — the processes read included,
// admitted by the read session's policy in the form the download sends it and no other (engine/tests/read-policy.test.js) — and the
// command line must leave the files the older read left and say what it said, as recorded on that read before it was removed
// (golden/older-read/app-read-business-rules.json; each id named by the order it first appears in).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const OLDER = require('../golden/older-read/app-read-business-rules.json');
const { ORG, businessRuleApp, recordDownload, hostAnswering, runInNode, bytes, byIdOrder } = require('../helpers/app-read-replay.js');

test('app.read sends the inventory\'s read of a business rule, and the command line downloads the app as the older read did', async () => {
  const recorded = await recordDownload({ root: makeTempDir('app-read-rules-'), ...businessRuleApp() });
  const reads = recorded.sent.map((x) => x.url.slice(ORG.length));
  assert.ok(reads.some((u) => /^\/api\/data\/v9\.\d+\/workflows\?\$select=workflowid%2Cname%2Cprimaryentity%2Cdescription%2Ccategory%2Ctype&\$filter=workflowid%20eq%20/.test(u)), 'the command line read the processes');
  assert.match(recorded.stderr, /business rule/i, 'and named the rule as not round-tripped');
  assert.deepEqual(recorded.emitted.payload.notRoundTripped.entities.map((x) => x.businessRules), [['Require a salary']], 'its result names the rule');

  const answering = hostAnswering(recorded.sent);
  const { answer } = await runInNode(answering, recorded.app);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answering.sentCount(), recorded.sent.length, 'every request the command line sent, and no other');
  answering.host.assertDone();
  assert.ok(Buffer.from(recorded.files['app-spec.json']).equals(bytes(answering.host.stagingState().spec)), 'the same app-spec.json bytes');
  assert.equal(OLDER.source.route, 'older');
  assert.deepEqual(byIdOrder({ ...recorded.files, stderr: recorded.stderr }), OLDER.files, 'the command line leaves the files the older read left and says what it said');
});
