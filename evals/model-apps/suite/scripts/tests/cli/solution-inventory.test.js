'use strict'; // @test area=cli layer=entry kind=pin
// Solution inventory (engine/read/solution-inventory.js, `solutions.js inspect`): over the REAL bundle and a recording fake
// transport. Pinned: every request is a GET and is counted; an artifact the SDK reads is listed by kind, id and name and
// never by value; an unmanaged table held with all its subcomponents is expanded into its members, a managed one is
// `notExpanded`, not silently "complete"; a component the SDK
// cannot map is `skipped` as unsupported and one whose read failed is `skipped` as failed and fails the result; without
// --include-artifacts only the solution row is read.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { inspectFromFlags } = require('../../../../../../plugins/model-apps/scripts/solutions.js');
const { SUPPORTED_KINDS } = require('../../../../../../plugins/model-apps/engine/read/solution-inventory.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const SOLUTION_ID = '44444444-4444-4444-4444-444444444444';
const ID = (n) => `aaaaaaaa-0000-0000-0000-00000000000${n}`;

// `failWith` replaces the default 404 a component read gets; `solutionFailWith` makes the solution read itself fail.
// The table ID(1) is held with all its subcomponents: the SDK reads its metadata (`tableManaged` sets IsManaged) and, for
// an unmanaged table, lists its members by table — here only the form ID(4), which the solution also lists on its own.
function fakeOrg({ solutionFound = true, failWith = null, solutionFailWith = null, tableManaged = false } = {}) {
  const requests = [];
  const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const typeCodes = { uxagentproject: 10100, connectionreference: 10101, customapi: 10102, customapirequestparameter: 10103, customapiresponseproperty: 10104 };
  const request = async ({ url, method }) => {
    const u = decodeURIComponent(url).replace(ORIGIN, '');
    requests.push(`${method} ${u}`);
    if (method !== 'GET') return json(500, { error: { code: 'unexpected', message: 'not a GET' } });
    if (u.startsWith('/api/data/v9.0/solutions?')) {
      if (solutionFailWith) return json(solutionFailWith.statusCode, { error: { code: solutionFailWith.code, message: solutionFailWith.message } });
      return json(200, { value: solutionFound ? [{
        solutionid: SOLUTION_ID, uniquename: 'ContosoTickets', friendlyname: 'Contoso Tickets', version: '1.2.0.0', ismanaged: false,
        publisherid: { publisherid: '55555555-5555-5555-5555-555555555555', uniquename: 'contoso', customizationprefix: 'contoso', customizationoptionvalueprefix: 10000 },
      }] : [] });
    }
    const def = /EntityDefinitions\(LogicalName='([a-z_]+)'\)/.exec(u);
    if (def) return json(200, { ObjectTypeCode: typeCodes[def[1]] });
    if (u.startsWith('/api/data/v9.0/solutioncomponents?')) {
      return json(200, { value: [
        { objectid: ID(1), componenttype: 1, rootcomponentbehavior: 0 },
        { objectid: ID(2), componenttype: 1, rootcomponentbehavior: 1 },
        { objectid: ID(3), componenttype: 380 },
        { objectid: ID(4), componenttype: 60 },
      ] });
    }
    if (u.startsWith(`/api/data/v9.0/environmentvariabledefinitions(${ID(3)})`)) {
      return json(200, { environmentvariabledefinitionid: ID(3), schemaname: 'contoso_ApiBase', displayname: 'API base', type: 100000000, defaultvalue: 'SENTINEL-value', environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: ID(5), value: 'SENTINEL-current' }] });
    }
    if (u.startsWith(`/api/data/v9.0/EntityDefinitions(${ID(1)})?`)) return json(200, { LogicalName: 'contoso_ticket', IsManaged: tableManaged });
    const member = /^\/api\/data\/v9\.0\/(savedqueries|workflows|savedqueryvisualizations|systemforms)\?.*\$filter=(returnedtypecode|primaryentity|primaryentitytypecode|objecttypecode) eq 'contoso_ticket'/.exec(u);
    if (member) return json(200, { value: member[1] === 'systemforms' ? [{ formid: ID(4), ismanaged: false }] : [] });
    if (failWith) return json(failWith.statusCode, { error: { code: failWith.code, message: failWith.message } });
    return json(404, { error: { code: '0x80040217', message: 'Does not exist' } });
  };
  const client = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), request, sleep: async () => {} });
  return { requests, client };
}

test('--include-artifacts lists what the SDK read, what it did not expand and what failed, by GET only', async () => {
  const org = fakeOrg();
  const result = await inspectFromFlags({ env: ORIGIN, solution: 'ContosoTickets', 'include-artifacts': true }, org.client);
  assert.deepEqual(result.solution, { solutionId: SOLUTION_ID, uniqueName: 'ContosoTickets', friendlyName: 'Contoso Tickets', version: '1.2.0.0', isManaged: false, publisherUniqueName: 'contoso' });
  const inv = result.inventory;
  assert.deepEqual(inv.supportedKinds, SUPPORTED_KINDS);
  assert.equal(inv.supportedKinds.length, 14);
  assert.deepEqual(inv.artifacts, [{ kind: 'environmentVariable', id: ID(3), name: 'API base' }]);
  assert.deepEqual(inv.byKind, { environmentVariable: 1 });
  assert.deepEqual(inv.notExpanded, [], 'an unmanaged table held with all subcomponents is expanded into its members');
  assert.ok(org.requests.some((r) => r.startsWith(`GET /api/data/v9.0/systemforms?`) && r.includes("objecttypecode eq 'contoso_ticket'")), 'its forms were listed by table');
  assert.equal(inv.skipped.length, 1, 'a member also listed on its own is read and reported once');
  assert.equal(inv.skipped[0].componentId, ID(4));
  assert.equal(inv.skipped[0].reason, 'failed');
  assert.equal(inv.skipped[0].error.statusCode, 404);
  assert.equal(inv.complete, false);
  assert.ok(inv.limits.some((l) => /not a list of everything the solution owns/.test(l)));
  assert.ok(inv.limits.some((l) => /managed .*notExpanded/.test(l)), 'the limits say which tables are not expanded');
  assert.equal(result.ok, false, 'a failed component read means the inventory is known to be short');
  assert.equal(JSON.stringify(result).includes('SENTINEL'), false, 'no value leaves the inventory');
  assert.ok(org.requests.every((r) => r.startsWith('GET ')));
  assert.equal(result.cost.gets, org.requests.length);
  assert.equal(result.cost.refusedWrites, 0);
});

test('a managed table held with all subcomponents is reported notExpanded: which members its solution carries cannot be told', async () => {
  const org = fakeOrg({ tableManaged: true });
  const result = await inspectFromFlags({ env: ORIGIN, solution: 'ContosoTickets', 'include-artifacts': true }, org.client);
  assert.deepEqual(result.inventory.notExpanded, [{ componentId: ID(1) }]);
  assert.equal(org.requests.some((r) => r.includes("eq 'contoso_ticket'")), false, 'no member of a managed table is listed');
  assert.equal(result.inventory.complete, false);
  assert.ok(org.requests.every((r) => r.startsWith('GET ')));
});

test('without --include-artifacts only the solution row is read', async () => {
  const org = fakeOrg();
  const result = await inspectFromFlags({ env: ORIGIN, solution: 'ContosoTickets' }, org.client);
  assert.equal(result.ok, true);
  assert.equal(result.inventory, undefined);
  assert.equal(org.requests.length, 1);
  assert.equal(result.cost.gets, 1);
});

test('a solution that does not exist is a failed result, not an empty inventory', async () => {
  const org = fakeOrg({ solutionFound: false });
  const result = await inspectFromFlags({ env: ORIGIN, solution: 'Missing', 'include-artifacts': true }, org.client);
  assert.equal(result.ok, false);
  assert.equal(result.inventory, undefined);
  assert.equal(typeof result.error.code, 'string');
  assert.equal(org.requests.length, 1);
});

test('the CLI has one read-only verb and refuses anything else', () => {
  const script = path.join(PLUGIN_ROOT, 'scripts', 'solutions.js');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const args of [
    ['--env', ORIGIN, '--solution', 'S'],
    ['delete', '--env', ORIGIN, '--solution', 'S'],
    ['inspect', '--env', ORIGIN],
    ['inspect', '--env', ORIGIN, '--solution', 'S', '--include-artifacts', 'yes'],
    ['inspect', '--env', ORIGIN, '--solution', 'S', '--apply'],
  ]) {
    const r = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 1, args.join(' '));
  }
});

test('CLI: a malformed --env is refused in the plugin\'s own words before anything is read', () => {
  const script = path.join(PLUGIN_ROOT, 'scripts', 'solutions.js');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [script, 'inspect', '--env', 'https://contoso.crm.dynamics.com/main.aspx', '--solution', 'S'], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--env: .*is not a Dataverse environment URL/);
});

test('a failed read reaches the result as its code and HTTP status only: the service\'s own words (which can quote a value) do not', async () => {
  const leak = { statusCode: 403, code: '0x80040220', message: 'Principal lacks read access to SENTINEL-row-name SECRET_VALUE_42' };
  const component = await inspectFromFlags({ env: ORIGIN, solution: 'ContosoTickets', 'include-artifacts': true }, fakeOrg({ failWith: leak }).client);
  assert.equal(component.inventory.skipped[0].error.statusCode, 403);
  assert.match(component.inventory.skipped[0].error.message, /HTTP 403/);
  assert.doesNotMatch(JSON.stringify(component), /SENTINEL|SECRET_VALUE/);
  const solution = await inspectFromFlags({ env: ORIGIN, solution: 'ContosoTickets', 'include-artifacts': true }, fakeOrg({ solutionFailWith: leak }).client);
  assert.equal(solution.ok, false);
  assert.equal(solution.error.statusCode, 403);
  assert.match(solution.error.message, /HTTP 403/);
  assert.doesNotMatch(JSON.stringify(solution), /SENTINEL|SECRET_VALUE/);
});
