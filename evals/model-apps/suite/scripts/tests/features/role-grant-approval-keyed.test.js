'use strict'; // @test area=features layer=root kind=behaviour
// A kitchen-sink app's first build creates every table it grants on, so it needs no approval key, as before; a rebuild did not create
// them in that run, so once the roles have lost that access it needs every key (`--authorize grant:role:…`), and with them it grants as
// before. A rebuild whose roles still hold it is role-grant-held.test.js's. The refusals without them are
// role-grant-approval.test.js's. The real vendored SDK over the stateful fake environment, as a maker's apply runs it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { setRoleAccess } = require('../helpers/role-access.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const PRIVILEGE_WRITE = /^\/roles\([^)]+\)\/Microsoft\.Dynamics\.CRM\.(ReplacePrivilegesRole|AddPrivilegesRole)$/;

test('a first build that creates every table it grants on needs no key, and a rebuild with every key grants again what the roles lost', async () => {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('grant-all-'));
  const spec = kitchenSinkSpec();
  const first = await harness.build(spec);
  assert.equal(first.result.ok, true, `the first build creates its tables, so it needs no key: ${JSON.stringify(first.result.errors || first.result.error)}`);
  assert.ok(org.writes().some((r) => PRIVILEGE_WRITE.test(r.path)), 'the first build granted');
  await setRoleAccess(org, 'Kitchen Planner');
  await setRoleAccess(org, 'Basic User');
  const mark = org.mark();
  const { result } = await harness.build(spec, { authorize: KITCHEN_SINK_GRANT_KEYS });
  assert.equal(result.ok, true, JSON.stringify(result.errors || result.error));
  const writes = org.since(mark).filter((r) => r.method !== 'GET');
  assert.ok(writes.some((r) => PRIVILEGE_WRITE.test(r.path)), `a privilege write was sent: ${writes.map((r) => `${r.method} ${r.path}`).join('\n')}`);
});
