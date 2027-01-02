'use strict'; // @test area=download layer=recorded kind=behaviour
// The registered app.read on a path the recorded download never takes: an app with secured columns, whose download reads which
// field security profiles open them and then those profiles' names (engine/read/app-inventory.js readFieldSecurityProfiles). The
// command line downloads it from the stateful fake environment and every request it sends is recorded (helpers/app-read-replay.js);
// the engine in Node is answered from that recording alone, in its global order, and must send exactly the same requests — the two
// field-security reads included, admitted by the read session's policy in the form the download sends them and no other
// (engine/tests/read-policy.test.js) — stage the same app-spec.json, and report the profile as the command line did (the answer
// counts it present; its name stays in the command line's own output).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ORG, SECURED_PROFILE, securedApp, recordDownload, hostAnswering, runInNode, bytes } = require('../helpers/app-read-replay.js');

test('app.read sends the command line\'s field-security reads for an app with secured columns, and reports the profile it found', async () => {
  const recorded = await recordDownload({ root: makeTempDir('app-read-secured-'), ...securedApp() });
  const reads = recorded.sent.map((x) => x.url.slice(ORG.length));
  assert.ok(reads.some((u) => /^\/api\/data\/v9\.\d+\/fieldpermissions\?\$select=_fieldsecurityprofileid_value&\$filter=/.test(u)), 'the command line read the permissions');
  assert.ok(reads.some((u) => /^\/api\/data\/v9\.\d+\/fieldsecurityprofiles\?\$select=fieldsecurityprofileid%2Cname&\$filter=/.test(u)), 'and the profile');
  assert.deepEqual(recorded.emitted.payload.fieldSecurityProfiles.omitted.map((p) => p.id), [SECURED_PROFILE], 'the command line reported the profile');

  const answering = hostAnswering(recorded.sent);
  const { answer } = await runInNode(answering, recorded.app);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answering.sentCount(), recorded.sent.length, 'every request the command line sent, and no other');
  answering.host.assertDone();
  assert.equal(answer.result.fieldSecurityProfiles, true, 'the profile is reported, as the command line reported it');
  assert.ok(Buffer.from(recorded.files['app-spec.json']).equals(bytes(answering.host.stagingState().spec)), 'the same app-spec.json bytes');
});
