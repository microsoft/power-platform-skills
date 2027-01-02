'use strict'; // @test area=features layer=unit kind=behaviour
// Which tables each privilege applies to, as grant admission (engine/build/grant-admission.js) reads and checks it. One Dataverse
// privilege can apply to multiple tables; for example, account and customeraddress can list the same Read privilege.
// Admission requests `EntityDefinitions?$select=LogicalName,Privileges` with `Consistency: Strong` and checks its response
// against the granted tables' definitions. The tests exercise refusals for incomplete, invalid, or disagreeing metadata.
//
// The environment below answers as the Web API does; its shapes are the platform's, its ids and names synthetic:
//   GET EntityDefinitions?$select=LogicalName%2CPrivileges
//   -> { "value": [ { "LogicalName": "account", "MetadataId": "<guid>", "Privileges": [ { "PrivilegeId": "<guid>", "PrivilegeType": "Read", "Name": "prvReadAccount", ... }, ... ] },
//                   { "LogicalName": "customeraddress", "MetadataId": "<guid>", "Privileges": [ { "PrivilegeId": "<the account read id>", "PrivilegeType": "Read", ... } ] },
//                   { "LogicalName": "<a table no role can be granted>", "MetadataId": "<guid>", "Privileges": [] } ] }
//   GET privilegeobjecttypecodeses?...  -> 404 { "error": { "code": "0x80060888", "message": "Resource not found for the segment 'privilegeobjecttypecodeses'." } }
const test = require('node:test');
const assert = require('node:assert/strict');
const { admitSecurity } = require('../../../../../../plugins/model-apps/engine/build/grant-admission.js');
const { declaredGrants } = require('../../../../../../plugins/model-apps/engine/features/security/grant-approval.js');
const { declarationProblems, INLINE_ROUTES } = require('../helpers/fake-routes.js');

const CALLER = '11111111-0000-4000-8000-000000000003';
const ROOT_BU = '11111111-0000-4000-8000-000000000002';
const PM = '11111111-0000-4000-8000-000000000009';
const guid = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P = (n) => guid('00000000', n);
const M = (n) => guid('22222222', n);
const privilege = (id, type, name) => ({ PrivilegeId: id, PrivilegeType: type, Name: name, CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true });

// Every table the environment holds, as its own definition and as its row of the all-tables answer. customeraddress lists the account
// read privilege as its own read: one privilege, two tables.
function baseTables() {
  return [
    { LogicalName: 'new_ticket', MetadataId: M(1), Privileges: [privilege(P(1), 'Read', 'prvReadnew_ticket'), privilege(P(2), 'Write', 'prvWritenew_ticket')] },
    { LogicalName: 'new_note', MetadataId: M(2), Privileges: [privilege(P(3), 'Read', 'prvReadnew_note'), privilege(P(4), 'Write', 'prvWritenew_note')] },
    { LogicalName: 'account', MetadataId: M(3), Privileges: [privilege(P(5), 'Read', 'prvReadAccount'), privilege(P(6), 'Write', 'prvWriteAccount')] },
    { LogicalName: 'customeraddress', MetadataId: M(4), Privileges: [privilege(P(5), 'Read', 'prvReadAccount'), privilege(P(7), 'Write', 'prvWriteCustomerAddress')] },
    { LogicalName: 'appmodule', MetadataId: M(5), Privileges: [privilege(P(8), 'Read', 'prvReadAppModule'), privilege(P(9), 'Write', 'prvWriteAppModule')] },
    { LogicalName: 'contoso_unrelated', MetadataId: M(6), Privileges: [] },
  ];
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const NOT_SERVED = { status: 404, data: { error: { code: '0x80060888', message: "Resource not found for the segment 'privilegeobjecttypecodeses'." } } };

// `absent` the tables that answer 404 to their own read; `own(name, row)` rewrites one table's own definition; `map(answer)` rewrites the
// whole all-tables answer ({ status, data }). Every read is recorded with the options it was sent with.
function environment({ absent = [], own = (name, row) => row, map = (answer) => answer } = {}) {
  const reads = [];
  const tables = baseTables();
  const read = async (apiPath, options) => {
    reads.push({ apiPath, options });
    const path = decodeURIComponent(apiPath);
    // The first resource is checked before any pattern below (helpers/fake-routes.js): a name not declared is not modelled.
    if (!INLINE_ROUTES['privilege-map-admission'].admits(path)) return { status: 501, data: { error: { message: `not modelled: ${apiPath}` } } };
    if (/^businessunits\?/.test(path)) return { status: 200, data: { value: [{ businessunitid: ROOT_BU }] } };
    if (/^roles\?/.test(path)) return { status: 200, data: { value: /name eq 'PM'/.test(path) ? [{ roleid: PM, name: 'PM', ismanaged: false, _businessunitid_value: ROOT_BU }] : [] } };
    const one = /^EntityDefinitions\(LogicalName='([^']+)'\)\?/.exec(path);
    if (one) {
      const row = tables.find((t) => t.LogicalName === one[1]);
      if (!row || absent.includes(one[1])) return { status: 404, data: { error: { code: '0x80060888', message: `Could not find entity ${one[1]}` } } };
      return { status: 200, data: own(one[1], clone(row)) };
    }
    // Several tables' own definitions in one read: those of the named ones that are there, each as its own read answers it.
    if (/^EntityDefinitions\?\$select=LogicalName,MetadataId,Privileges&/.test(path)) {
      const named = [...path.matchAll(/LogicalName eq '([^']+)'/g)].map((m) => m[1]);
      return { status: 200, data: { value: tables.filter((t) => named.includes(t.LogicalName) && !absent.includes(t.LogicalName)).map((t) => own(t.LogicalName, clone(t))) } };
    }
    if (/^EntityDefinitions\?\$select=LogicalName,Privileges$/.test(path)) return map({ status: 200, data: { value: clone(tables.filter((t) => !absent.includes(t.LogicalName))) } });
    if (/^privilegeobjecttypecodeses/i.test(path)) return clone(NOT_SERVED);
    return { status: 501, data: { error: { message: `not modelled: ${apiPath}` } } };
  };
  return { read, reads };
}

const roleGrant = (privileges) => ({ schemaVersion: 2, entities: [], roleGrants: [{ role: 'PM', privileges }] });
const READ = (entity, scope = 'user') => ({ entity, access: ['read'], scope });
const key = (table, access = 'read', scope = 'user') => `grant:role:pm@root/${table}/${access}=${scope}`;
const TICKET = roleGrant([READ('new_ticket')]);
const TICKET_KEYS = [key('new_ticket')];

async function admit(spec, approved, env) {
  const result = await admitSecurity(spec, { read: env.read, callerId: async () => CALLER, approved: new Set(approved), brand: {} });
  return result;
}
const mapReads = (env) => env.reads.filter((r) => /^EntityDefinitions\?/.test(r.apiPath) && !/MetadataId/.test(r.apiPath));
// The valid environment admits: every refusal below is a property of the answer it rewrites, not of the spec or its keys.
async function admitsWhenValid(spec = TICKET, approved = TICKET_KEYS) {
  const env = environment();
  const result = await admit(spec, approved, env);
  assert.ok(result.verdict, `the valid map admits: ${result.refusal && result.refusal.message}`);
  return env;
}
const refusal = (result) => (result.refusal ? result.refusal.message : `admitted: ${JSON.stringify(Object.keys(result))}`);
const INCOMPLETE = (name) => `The tables the privilege '${name}' applies to could not be read completely, so this build will not grant it.`;
const UNMAPPED = (name, table) => `The privilege '${name}' of '${table}' does not read back as applying to '${table}', so this build will not grant it.`;

test('an admitted grant reads the map once, as every table\'s privileges sent with Consistency: Strong, and never the private set', async () => {
  const env = await admitsWhenValid();
  assert.deepEqual(mapReads(env).map((r) => [r.apiPath, r.options]), [['EntityDefinitions?$select=LogicalName%2CPrivileges', { headers: { Consistency: 'Strong' } }]]);
  assert.deepEqual(env.reads.filter((r) => /privilegeobjecttypecodes/i.test(r.apiPath)), []);
});

test('a persona and a role grant over several present tables still read the map once', async () => {
  const spec = { ...roleGrant([READ('new_ticket'), READ('new_note')]), personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'account', access: ['read'] }, { entity: 'customeraddress', access: ['read'] }] }] }] };
  const env = environment();
  const result = await admit(spec, declaredGrants(spec).map((g) => g.key), env);
  assert.ok(result.verdict, refusal(result));
  assert.equal(mapReads(env).length, 1);
});

// A table that can be granted to no role lists `Privileges: []`: a valid row, not a malformed one.
test('a table with no privileges is a valid row of the map', async () => {
  const env = await admitsWhenValid();
  assert.ok(mapReads(env).length === 1);
});

for (const [what, map] of [
  ['a 404 for the map', () => clone(NOT_SERVED)],
  ['a 500 for the map', () => ({ status: 500, data: { error: { message: 'Server error' } } })],
  ['a success with no body', (a) => ({ ...a, data: null })],
  ['a value that is not a list', (a) => ({ ...a, data: { value: {} } })],
  ['an empty list', (a) => ({ ...a, data: { value: [] } })],
  ['a next page', (a) => ({ ...a, data: { ...a.data, '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=2' } })],
  ['a delta link', (a) => ({ ...a, data: { ...a.data, '@odata.deltaLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$deltatoken=2' } })],
  ['more records', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.morerecords': true } })],
  ['a paging cookie', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.fetchxmlpagingcookie': '<cookie page="1"/>' } })],
  ['a row whose Privileges are null', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, Privileges: null } : r)) } })],
  ['a row without Privileges', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { LogicalName: r.LogicalName, MetadataId: r.MetadataId } : r)) } })],
  ['a row without a name', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, LogicalName: '' } : r)) } })],
  ['a row whose MetadataId is not an id', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, MetadataId: 'not-an-id' } : r)) } })],
  ['a privilege whose id is not an id', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_note' ? { ...r, Privileges: [...r.Privileges, privilege('not-an-id', 'Read', 'x')] } : r)) } })],
  ['a privilege without a type', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_note' ? { ...r, Privileges: r.Privileges.map((p) => ({ ...p, PrivilegeType: '' })) } : r)) } })],
  ['two rows of one name', (a) => ({ ...a, data: { value: [...a.data.value, { LogicalName: 'NEW_NOTE', MetadataId: M(20), Privileges: [] }] } })],
  ['one MetadataId on two rows', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, MetadataId: M(2) } : r)) } })],
  ['one privilege twice in a row', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_note' ? { ...r, Privileges: [...r.Privileges, r.Privileges[0]] } : r)) } })],
  ['one privilege of two types across rows', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'customeraddress' ? { ...r, Privileges: r.Privileges.map((p) => (p.PrivilegeId === P(5) ? { ...p, PrivilegeType: 'Write' } : p)) } : r)) } })],
  // What a whole answer must not say about itself: that one row's privileges go on (a next page of that list, or a count above what it
  // lists), that the collection holds more rows than it supplies, or that it could not even count them.
  ['a next page of one unrelated row\'s privileges', (a) => ({ ...a, data: { ...a.data, value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, 'Privileges@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions(LogicalName=\'contoso_unrelated\')/Privileges?$skiptoken=1' } : r)) } })],
  ['one row\'s privileges counted above what they list', (a) => ({ ...a, data: { ...a.data, value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, 'Privileges@odata.count': 1 } : r)) } })],
  ['a count above the rows it supplies', (a) => ({ ...a, data: { ...a.data, '@odata.count': a.data.value.length + 1 } })],
  ['a total record count above the rows it supplies', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.totalrecordcount': a.data.value.length + 1 } })],
  ['a total record count over its limit', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.totalrecordcount': 5000, '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded': true } })],
  ['a count that is not a number', (a) => ({ ...a, data: { ...a.data, '@odata.count': String(a.data.value.length) } })],
  ['a paging cookie beside more records', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.morerecords': true, '@Microsoft.Dynamics.CRM.fetchxmlpagingcookie': '<cookie page="1"/>' } })],
  ['an unrelated privilege whose type is only spaces', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_note' ? { ...r, Privileges: r.Privileges.map((p) => (p.PrivilegeId === P(4) ? { ...p, PrivilegeType: '   ' } : p)) } : r)) } })],
  // These cases cover a count over its limit, next links under bare terms in the answer and a privilege list, a blank table name,
  // and a success status other than 200.
  ['a total record count not counted but over its limit', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.totalrecordcount': -1, '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded': true } })],
  ['a next page under a key without the @', (a) => ({ ...a, data: { ...a.data, 'odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=2' } })],
  ['a next page of one unrelated row under another of its keys', (a) => ({ ...a, data: { ...a.data, value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions(LogicalName=\'contoso_unrelated\')/Privileges?$skiptoken=1' } : r)) } })],
  ['a row whose name is only spaces', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, LogicalName: '   ' } : r)) } })],
  ['its rows carried by a success other than 200', (a) => ({ ...a, status: 203 })],
  // The six rows counted as seven under one spelling and six under another, in both key orders, and as seven under the bare spelling:
  // a list never shrinks to the count that agrees with it.
  ['six rows counted as 7 and then as 6', (a) => ({ ...a, data: { '@odata.count': 7, '@ODATA.COUNT': 6, ...a.data } })],
  ['six rows counted as 6 and then as 7', (a) => ({ ...a, data: { '@ODATA.COUNT': 6, '@odata.count': 7, ...a.data } })],
  ['six rows counted as 7 under the bare spelling', (a) => ({ ...a, data: { 'odata.count': 7, ...a.data } })],
]) {
  test(`a map with ${what} is not used: the grant is refused as not read completely`, async () => {
    await admitsWhenValid();
    const env = environment({ map });
    if (/^six rows/.test(what)) assert.equal(baseTables().length, 6, 'the answer lists six rows');
    const result = await admit(TICKET, TICKET_KEYS, env);
    assert.ok(refusal(result).includes(INCOMPLETE('prvReadnew_ticket')), refusal(result));
    assert.equal(mapReads(env).length, 1, 'the map is read once and never followed to another page');
  });
}

test('a privilege the map lists under no table is not read completely', async () => {
  await admitsWhenValid();
  const env = environment({ map: (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_ticket' ? { ...r, Privileges: r.Privileges.filter((p) => p.PrivilegeId !== P(1)) } : r)) } }) });
  assert.ok(refusal(await admit(TICKET, TICKET_KEYS, env)).includes(INCOMPLETE('prvReadnew_ticket')));
});

test('a table whose own definition lists one privilege id twice is not read completely', async () => {
  await admitsWhenValid();
  const env = environment({ own: (name, row) => (name === 'new_ticket' ? { ...row, Privileges: [row.Privileges[0], { ...row.Privileges[1], PrivilegeId: P(1) }] } : row) });
  const result = await admit(TICKET, TICKET_KEYS, env);
  assert.ok(refusal(result).includes(INCOMPLETE('prvReadnew_ticket')), refusal(result));
});

// A missing row, different MetadataId, or different privilege ID/type mapping means the two reads do not agree.
for (const [what, map] of [
  ['another MetadataId', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_ticket' ? { ...r, MetadataId: M(99) } : r)) } })],
  ['its read and write privileges swapped', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_ticket' ? { ...r, Privileges: [privilege(P(1), 'Write', 'prvWritenew_ticket'), privilege(P(2), 'Read', 'prvReadnew_ticket')] } : r)) } })],
  ['one privilege fewer', (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_ticket' ? { ...r, Privileges: [r.Privileges[0]] } : r)).concat([{ LogicalName: 'new_holder', MetadataId: M(21), Privileges: [privilege(P(2), 'Write', 'prvWritenew_ticket')] }]) } })],
]) {
  test(`a map that lists the granted table with ${what} than its own definition: the privilege does not read back as applying to it`, async () => {
    await admitsWhenValid();
    const env = environment({ map });
    const result = await admit(TICKET, TICKET_KEYS, env);
    assert.ok(refusal(result).includes(UNMAPPED('prvReadnew_ticket', 'new_ticket')), refusal(result));
  });
}

// What a whole answer may say about itself and still be used: that there are no more records, a count equal to what it supplies, a total
// it did not count (-1) within its limit, and a row's privileges counted as many as they list.
for (const [what, map] of [
  ['a terminal more-records false', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.morerecords': false } })],
  ['a count equal to the rows it supplies', (a) => ({ ...a, data: { ...a.data, '@odata.count': a.data.value.length } })],
  ['a total record count not counted', (a) => ({ ...a, data: { ...a.data, '@Microsoft.Dynamics.CRM.totalrecordcount': -1, '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded': false } })],
  ['each row\'s privileges counted as many as they list', (a) => ({ ...a, data: { ...a.data, value: a.data.value.map((r) => ({ ...r, 'Privileges@odata.count': r.Privileges.length })) } })],
]) {
  test(`a map with ${what} is a whole answer: the grant is admitted`, async () => {
    const env = environment({ map });
    const result = await admit(TICKET, TICKET_KEYS, env);
    assert.ok(result.verdict, refusal(result));
    assert.equal(mapReads(env).length, 1);
  });
}

// Refuse the affected grant without dropping the disagreeing table. Here new_note's row newly lists new_ticket's read privilege;
// the grant for new_ticket must account for that row, and new_note's own grant reports that its privilege did not read back.
test('a map whose row for one granted table disagrees with that table\'s definition is not narrowed: every grant whose privilege it lists is refused', async () => {
  const spec = { ...roleGrant([READ('new_ticket')]), personas: [{ persona: 'Dispatcher', appAccess: false, jobs: [{ name: 'Note', privileges: [{ entity: 'new_note', access: ['read'] }] }] }] };
  const keys = declaredGrants(spec).map((g) => g.key);
  await admitsWhenValid(spec, keys);
  const env = environment({ map: (a) => ({ ...a, data: { value: a.data.value.map((r) => (r.LogicalName === 'new_note' ? { ...r, Privileges: [...r.Privileges, privilege(P(1), 'Read', 'prvReadnew_ticket')] } : r)) } }) });
  const result = await admit(spec, keys, env);
  assert.ok(refusal(result).includes(INCOMPLETE('prvReadnew_ticket')), refusal(result));
  assert.ok(refusal(result).includes(UNMAPPED('prvReadnew_note', 'new_note')), refusal(result));
});

// --- one privilege, several tables ---------------------------------------------------------------------------------------------------

test('read on account alone, with its key, is refused: the privilege also grants customeraddress, and the sentence says so', async () => {
  await admitsWhenValid(roleGrant([READ('account'), READ('customeraddress')]), [key('account'), key('customeraddress')]);
  const result = await admit(roleGrant([READ('account')]), [key('account')], environment());
  assert.ok(refusal(result).includes("Granting read on 'account' would also grant it on 'customeraddress' (they share one Dataverse privilege), which this build will not do."), refusal(result));
});

test('read on account and customeraddress at one scope, each with its key, is admitted, and the call carries the shared privilege once', async () => {
  const env = environment();
  const result = await admit(roleGrant([READ('account'), READ('customeraddress')]), [key('account'), key('customeraddress')], env);
  assert.ok(result.verdict, refusal(result));
  const ids = new Set(result.verdict.calls.roleGrants[0].members.flatMap((m) => m.contribution.map(([id]) => id)));
  assert.deepEqual([...ids], [P(5)]);
  assert.equal(mapReads(env).length, 1);
});

// Two scopes for one shared privilege are refused where the grant is compiled, from the two tables' own definitions, before the map is
// consulted (the landed order of refusals); another access on the second table reaches the map's check.
test('read on account with customeraddress at a shallower scope is refused where the grant is compiled', async () => {
  await admitsWhenValid(roleGrant([READ('account'), READ('customeraddress')]), [key('account'), key('customeraddress')]);
  const result = await admit(roleGrant([READ('account', 'organization'), READ('customeraddress', 'user')]), [key('account', 'read', 'organization'), key('customeraddress')], environment());
  assert.match(refusal(result), /'account' and 'customeraddress' share the privilege 'prvReadAccount' at different scopes/);
});

test('read on account with customeraddress granted another access is refused', async () => {
  await admitsWhenValid(roleGrant([READ('account'), READ('customeraddress')]), [key('account'), key('customeraddress')]);
  const result = await admit(roleGrant([READ('account'), { entity: 'customeraddress', access: ['write'], scope: 'user' }]), [key('account'), key('customeraddress', 'write')], environment());
  assert.match(refusal(result), /would also grant it on '(customeraddress|account)' \(they share one Dataverse privilege\)/);
});

// --- when the map is read at all ------------------------------------------------------------------------------------------------------

test('a persona whose declared tables are all absent still reads the map once, for the app access the build adds', async () => {
  const spec = { schemaVersion: 2, entities: [{ schemaName: 'new_ticket' }], personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }] };
  const env = environment({ absent: ['new_ticket'] });
  const result = await admit(spec, [], env);
  assert.ok(result.verdict, refusal(result));
  assert.equal(mapReads(env).length, 1);
});

test('a spec that grants nothing, and a role grant only on a table this run creates, read no map', async () => {
  const none = environment();
  assert.ok((await admit({ schemaVersion: 2, entities: [] }, [], none)).verdict);
  assert.deepEqual(mapReads(none), []);
  const absentOnly = environment({ absent: ['new_ticket'] });
  const result = await admit({ ...TICKET, entities: [{ schemaName: 'new_ticket' }] }, [], absentOnly);
  assert.ok(result.verdict, refusal(result));
  assert.deepEqual(mapReads(absentOnly), []);
});

// The environment above answers only the first resources it declares (helpers/fake-routes.js INLINE_ROUTES), checked before its
// patterns: a served name's neighbour is answered as an unknown route (501), and the historical private-set spelling 404.
// dataverse-route-names.test.js holds the declared names to the service-document fixture.
test('the admission environment answers only the first resources it declares, and the historical private-set spelling 404', async () => {
  const env = environment();
  const send = async (method, where) => { if (method !== 'GET') throw new Error('admission reads are GET only'); return (await env.read(where.slice(1))).status; };
  assert.equal(await send('GET', '/businessunits?$select=businessunitid'), 200);
  assert.deepEqual(await declarationProblems(INLINE_ROUTES['privilege-map-admission'], send), []);
});
