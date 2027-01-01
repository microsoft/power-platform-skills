'use strict'; // @test area=teardown layer=root kind=behaviour
// REAL BUNDLE: a teardown whose conditional delete is refused inside a grouped answer says the refusal it met and stops, and it says the same when the body of
// that refusal came in chunks (engine/transport/grouped-answer.js). A body that is cut proves no refusal: the teardown stops there too, and says it is not known.
const { test } = require('node:test');
const assert = require('node:assert');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, seedForeignWork } = require('../helpers/lifecycle-harness.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const REFUSED = '{"error":{"code":"0x80040220","message":"Principal user is missing privilege."}}';
const SIZE = REFUSED.length.toString(16);
const BODIES = {
  plain: ['', REFUSED],
  'in chunks': ['Transfer-Encoding: chunked', '', SIZE, REFUSED, '0', '', ''],
  cut: ['Transfer-Encoding: chunked', '', SIZE, REFUSED],
};
const answerTo = (body, lines) => ({ statusCode: 200, headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_1' },
  body: ['--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', '--changesetresponse_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary',
    `Content-ID: ${/^Content-ID: *(\S+)/im.exec(body)[1]}`, '', 'HTTP/1.1 403 Forbidden', 'Content-Type: application/json', ...lines, '--changesetresponse_1--', '--batchresponse_1--', ''].join('\r\n') });

for (const [what, target] of [['the app', /DELETE \S*appmodules/], ['a command bar button', /DELETE \S*appactions/]]) {
  test(`REAL BUNDLE: a teardown refused the delete of ${what} says that refusal, its body in chunks or not`, async () => {
    const org = createLifecycleOrg();
    await seedForeignWork(org);
    const real = org.request.bind(org);
    let lines = null;
    let refused = 0;
    org.request = async (req) => {
      const body = req.body == null ? '' : String(req.body);
      if (!lines || !req.url.endsWith('/$batch') || !target.test(body)) return real(req);
      refused += 1;
      return answerTo(body, lines);
    };
    const harness = createLifecycleHarness(org, makeTempDir('chunked-teardown-'));
    const spec = kitchenSinkSpec();
    await harness.build(spec, { authorize: KITCHEN_SINK_GRANT_KEYS });
    const told = {};
    for (const [how, body] of Object.entries(BODIES)) {
      lines = body;
      refused = 0;
      const { value } = await harness.measure(() => harness.teardown(spec));
      assert.strictEqual(value.result.ok, false, how);
      assert.strictEqual(refused, 1, `${how}: the delete is sent once`);
      told[how] = value.result.errors[0].message;
    }
    assert.match(told.plain, /HTTP (?:401\/)?403/);
    assert.strictEqual(told['in chunks'], told.plain);
    assert.match(told.cut, /cannot be confirmed/);
    lines = null;
    const after = await harness.measure(() => harness.teardown(spec));
    assert.strictEqual(after.value.result.ok, true, 'the next teardown finishes');
  });
}
