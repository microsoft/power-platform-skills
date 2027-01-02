'use strict'; // @test area=features layer=root kind=behaviour
// A grant on a table needs no approval key only when this run confirmed it created that table. When a create was sent but its answer
// was lost, the run cannot show it made the table even though its own retry then finds it: the persona call that covers it is withheld
// whole while a separate call proceeds. A key given before the table was there does not change that: it counts only for the table this run
// made, and this run cannot tell which one it found. The next run reads that table before it decides, and the key counts for it. The refusals before any write are
// role-grant-approval.test.js's. The real vendored SDK over the stateful fake environment, as a maker's apply runs it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const [PLANNER_PROJECT] = KITCHEN_SINK_GRANT_KEYS;

// A first build whose create of contoso_project was sent but whose answer was lost: the build's own retry finds the table, but this
// run never saw its create acknowledged, so it cannot show it made it. The persona call that covers it is withheld whole (never sent
// reduced), the separate Basic User call on contoso_tag proceeds, and the run ends incomplete, never retried, with the key printed.
async function lostProjectCreate(authorize) {
  const org = createLifecycleOrg();
  let lose = true;
  const transport = (request) => async (req) => {
    const res = await request(req);
    if (lose && req.method === 'POST' && /\/EntityDefinitions$/.test(new URL(req.url).pathname) && /contoso_project/.test(String(req.body))) {
      lose = false;
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    return res;
  };
  const harness = createLifecycleHarness(org, makeTempDir('grant-lost-'), { observer: { transport } });
  const mark = org.mark();
  const result = await harness.build(kitchenSinkSpec(), { authorize }).then((r) => r.result, (error) => error);
  const writes = org.since(mark).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
  return { result, writes, basicUser: org.IDS.basicUser, again: (keys) => harness.build(kitchenSinkSpec(), { authorize: keys }).then((r) => r.result, (error) => error) };
}

test('a table whose create was sent but not confirmed in this run: the persona call covering it is withheld whole, a separate call proceeds, the run is incomplete with the key printed', async () => {
  const { result, writes, basicUser } = await lostProjectCreate([]);
  assert.equal(result.code, 'ROLE_GRANT_UNAUTHORIZED', String(result.message || result.error));
  assert.equal(result.retry, 'never');
  const said = String(result.message || result.error);
  assert.ok(said.includes(`--authorize ${PLANNER_PROJECT}`), said);
  assert.match(said, /could not confirm it created 'contoso_project' in this run/);
  assert.deepEqual(writes.filter((w) => /ReplacePrivilegesRole$/.test(w)), [], 'the persona replacement is never sent reduced');
  assert.deepEqual(writes.filter((w) => /AddPrivilegesRole$/.test(w)), [`POST /roles(${basicUser})/Microsoft.Dynamics.CRM.AddPrivilegesRole`], 'the Basic User grant on contoso_tag, a separate call, is sent');
});

test('the same unconfirmed create with its exact key given up front: the run stops all the same and asks for no key, and the next run counts it', async () => {
  const { result, writes, again } = await lostProjectCreate([PLANNER_PROJECT]);
  const said = String(result.message || result.error);
  assert.equal(result.code, 'ROLE_GRANT_UNAUTHORIZED', said);
  assert.match(said, /could not confirm it created 'contoso_project' in this run, and an approval counts only for a table it made or checked\. Run the same command again\./);
  assert.doesNotMatch(said, /--authorize/);
  assert.deepEqual(writes.filter((w) => /ReplacePrivilegesRole$/.test(w)), []);
  // The persona's other table is there now too, made by a run that did not get to its role. It needs its key like any other table that is there,
  // and the stop said so.
  assert.match(said, /The next run may ask you to approve access to a table this run already made: 'contoso_task'\./);
  const asked = await again([PLANNER_PROJECT]);
  assert.equal(asked.code, 'ROLE_GRANT_UNAUTHORIZED');
  const printed = [...new Set([...String(asked.message || asked.error).matchAll(/--authorize (\S+)/g)].map((m) => m[1]))];
  assert.ok(printed.length > 0 && !printed.includes(PLANNER_PROJECT), 'only what has no key yet is asked for');
  const next = await again([PLANNER_PROJECT, ...printed]);
  assert.equal(next.ok, true, String(next.message || next.error || JSON.stringify(next.errors)));
});

// Two separate grant calls, each on a table this run sent a create for and never saw acknowledged: both are withheld, the one without a key
// with its key printed, the one that has it with the word to run again, and the run ends incomplete, never retried.
const PM = '33333333-3333-3333-3333-333333333333';
const QA = '44444444-4444-4444-4444-444444444444';
const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });
function twoGrantsSpec() {
  return {
    solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
    app: { name: 'GA App', description: 'd' },
    entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    roleGrants: [
      { role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] },
      { role: 'QA', privileges: [{ entity: 'new_note', access: ['read'], scope: 'user' }] },
    ],
  };
}

test('two grants on two roles, each on a table whose create this run could not confirm, one key given: both are withheld, only the missing key is asked for, the run incomplete', async () => {
  const org = createLifecycleOrg();
  for (const [roleid, name] of [[PM, 'PM'], [QA, 'QA']]) {
    org.seedRow('roles', { roleid, name, _businessunitid_value: org.IDS.businessUnit, _parentrootroleid_value: roleid, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: org.IDS.user, _modifiedby_value: org.IDS.user });
  }
  const lost = new Set();
  const transport = (request) => async (req) => {
    const res = await request(req);
    const name = req.method === 'POST' && /\/EntityDefinitions$/.test(new URL(req.url).pathname) && (/new_ticket|new_note/.exec(String(req.body)) || [])[0];
    if (name && !lost.has(name)) {
      lost.add(name);
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    return res;
  };
  const harness = createLifecycleHarness(org, makeTempDir('grant-lost-two-'), { observer: { transport } });
  const mark = org.mark();
  const result = await harness.build(twoGrantsSpec(), { authorize: ['grant:role:pm@root/new_ticket/read=user'] }).then((r) => r.result, (error) => error);
  const writes = org.since(mark).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
  const said = String(result.message || result.error || JSON.stringify(result.errors));
  assert.deepEqual([...lost].sort(), ['new_note', 'new_ticket'], 'both creates were sent and their answers lost');
  assert.equal(result.code, 'ROLE_GRANT_UNAUTHORIZED', said);
  assert.equal(result.retry, 'never');
  assert.ok(said.includes('--authorize grant:role:qa@root/new_note/read=user'), said);
  assert.match(said, /could not confirm it created 'new_note' in this run/);
  assert.match(said, /Role 'PM': access to 'new_ticket' was not granted: this build could not confirm it created 'new_ticket' in this run, .*Run the same command again\./);
  assert.doesNotMatch(said, /--authorize grant:role:pm@/, 'the key that was given is not asked for again');
  assert.doesNotMatch(said, /The next run may ask/, 'no table of theirs is known to be this run\'s, and each key that is missing is printed');
  assert.deepEqual(writes.filter((w) => /PrivilegesRole$/.test(w)), []);
});
