'use strict';
// The download of an app whose solution holds a business rule, on the path the recorded download never takes: its inventory reads
// the solution's process ids and then those processes (engine/read/app-inventory.js), so it can name the rule as not round-tripped.
// The older read downloads it from the stateful fake environment and every request it sends is recorded (helpers/app-read-replay.js).
// The engine in Node, answered from that recording alone, must send exactly the same requests — the processes read included,
// admitted by the read session's policy in the form the download sends it and no other (engine/tests/read-policy.test.js) — and the
// command line, which reads through app.read, must leave the same files and say the same thing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { ORG, businessRuleApp, recordDownload, hostAnswering, runInNode, bytes, byIdOrder } = require('./helpers/app-read-replay.js');

test('app.read sends the inventory\'s read of a business rule, and the command line downloads the app as the older read did', async () => {
  const recorded = await recordDownload({ root: makeTempDir('app-read-rules-'), ...businessRuleApp() });
  const reads = recorded.sent.map((x) => x.url.slice(ORG.length));
  assert.ok(reads.some((u) => /^\/api\/data\/v9\.\d+\/workflows\?\$select=workflowid%2Cname%2Cprimaryentity%2Cdescription%2Ccategory%2Ctype&\$filter=workflowid%20eq%20/.test(u)), 'the older read read the processes');
  assert.match(recorded.stderr, /business rule/i, 'and named the rule as not round-tripped');
  assert.deepEqual(recorded.emitted.payload.notRoundTripped.entities.map((x) => x.businessRules), [['Require a salary']], 'its result names the rule');

  const answering = hostAnswering(recorded.sent);
  const { answer } = await runInNode(answering, recorded.app);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answering.sentCount(), recorded.sent.length, 'every request the older read sent, and no other');
  answering.host.assertDone();
  assert.ok(Buffer.from(recorded.files['app-spec.json']).equals(bytes(answering.host.stagingState().spec)), 'the same app-spec.json bytes');

  const switched = await recordDownload({ root: makeTempDir('app-read-rules-cli-'), ...businessRuleApp(), download: { legacyRead: false } });
  assert.ok(switched.emitted && switched.emitted.ok, switched.stderr);
  assert.deepEqual(byIdOrder({ ...switched.files, stderr: switched.stderr }), byIdOrder({ ...recorded.files, stderr: recorded.stderr }), 'the command line leaves the same files and says the same thing');
});
