'use strict'; // @test area=features layer=unit kind=behaviour
// The grant:role: approval key: one serializer prints it, and only that whole token approves the one declared grant it names.
// A key that differs in its role, business unit, table, access or depth, or that spells the same grant another way, approves
// nothing — the command line refuses it before the build starts, and names the key the spec needs now.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const keys = () => require(path.join(PLUGIN_ROOT, 'engine', 'features', 'security', 'grant-approval.js'));
const { authorizationKeys } = require(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'));

const BU = '6F1C0000-0000-0000-0000-0000000000AA';
const ROLE_ID = '0B4C0000-0000-0000-0000-000000000001';
const spec = () => ({
  personas: [{ persona: ' Field Agent ', businessUnitId: BU, jobs: [{ name: 'j', privileges: [{ entity: 'Product', access: ['write', 'read'], scope: 'organization' }] }], additionalPrivileges: [{ entity: 'product', access: ['read', 'share'] }] }],
  roleGrants: [
    { role: 'Sales Manager', privileges: [{ entity: 'contact', access: ['write', 'read'], scope: 'businessUnit' }, { entity: 'account', access: ['read'] }] },
    { roleId: ROLE_ID, privileges: [{ entity: 'account', access: ['append', 'appendTo'], scope: 'parentChild' }] },
  ],
});

test('every declared role and table pair has one key, its accesses in the spec order at the deepest declared depth', () => {
  const declared = keys().declaredGrants(spec());
  assert.deepStrictEqual(declared.map((g) => g.key), [
    `grant:role:field%20agent@${BU.toLowerCase()}/product/read=organization,write=organization,share=user`,
    'grant:role:sales%20manager@root/contact/read=businessUnit,write=businessUnit',
    'grant:role:sales%20manager@root/account/read=user',
    `grant:role:id:${ROLE_ID.toLowerCase()}/account/append=parentChild,appendTo=parentChild`,
  ]);
  assert.strictEqual(keys().describeAccesses(declared[1]), 'contact — read at businessUnit, write at businessUnit');
});

test('the app-module read the build adds to a persona needs no key; one the spec declares does', () => {
  const injected = keys().declaredGrants({ personas: [{ persona: 'P', jobs: [{ name: 'j', privileges: [{ entity: 'contact', access: ['read'] }] }] }] });
  assert.deepStrictEqual(injected.map((g) => g.table), ['contact']);
  const declared = keys().declaredGrants({ personas: [{ persona: 'P', jobs: [{ name: 'j', privileges: [{ entity: 'appmodule', access: ['read'], scope: 'organization' }] }] }] });
  assert.deepStrictEqual(declared.map((g) => g.key), ['grant:role:p@root/appmodule/read=organization']);
});

test('a name is percent-encoded byte by byte, so no delimiter in it can split the key and two names never share one', () => {
  const [g] = keys().declaredGrants({ roleGrants: [{ role: 'A/B@C,d=e:f é', privileges: [{ entity: 'contact', access: ['read'] }] }] });
  assert.strictEqual(g.key, 'grant:role:a%2Fb%40c%2Cd%3De%3Af%20%C3%A9@root/contact/read=user');
  assert.deepStrictEqual(keys().parseGrantKey(g.key).pair, 'a%2Fb%40c%2Cd%3De%3Af%20%C3%A9@root/contact');
});

test('only the whole printed key approves its grant; a changed or respelled one is refused with the key the spec needs', () => {
  const [persona, contact, account, pinned] = keys().declaredGrants(spec()).map((g) => g.key);
  const ok = authorizationKeys(['--authorize', contact, `--authorize=${pinned}`], spec());
  assert.strictEqual(ok.error, null);
  assert.deepStrictEqual([...ok.roleGrants].sort(), [contact, pinned].sort());
  const refused = (token) => authorizationKeys(['--authorize', token], spec()).error;
  const changed = [
    ['an access left out', 'grant:role:sales%20manager@root/contact/read=businessUnit', /matched no grant; this build needs: --authorize grant:role:sales%20manager@root\/contact\/read=businessUnit,write=businessUnit/],
    ['a shallower depth', 'grant:role:sales%20manager@root/contact/read=user,write=businessUnit', /this build needs/],
    ['another table', 'grant:role:sales%20manager@root/lead/read=user', /matched no grant in this App Spec/],
    ['another role', account.replace('sales%20manager', 'sales%20lead'), /matched no grant in this App Spec/],
    ['another business unit', persona.replace(BU.toLowerCase(), 'root'), /matched no grant in this App Spec/],
    ['an id for a named role', `grant:role:id:${ROLE_ID.toLowerCase()}/contact/read=businessUnit,write=businessUnit`, /matched no grant in this App Spec/],
    ['the accesses reordered', 'grant:role:sales%20manager@root/contact/write=businessUnit,read=businessUnit', /out of order/],
    ['an access repeated', 'grant:role:sales%20manager@root/account/read=user,read=user', /each once/],
    ['a depth left out', 'grant:role:sales%20manager@root/account/read', /each once/],
    ['upper case', 'grant:role:Sales%20Manager@root/account/read=user', /lower case and percent-encoded/],
    ['an unencoded space', 'grant:role:sales manager@root/account/read=user', /lower case and percent-encoded/],
    ['a lower-case escape', 'grant:role:a%2fb@root/account/read=user', /lower case and percent-encoded/],
    ['a prefix of the key', contact.slice(0, -4), /./],
    ['the key with more after it', `${contact},share=user`, /./],
    ['no role part', 'grant:contact/read=user', /does not start with grant:role:/],
  ];
  for (const [why, token, message] of changed) {
    const error = refused(token);
    assert.ok(error, `${why}: refused`);
    assert.match(error, message, why);
  }
});

test('a grant: token is never read as another family’s key, and a spec with no grants refuses every one', () => {
  const error = authorizationKeys(['--authorize', 'grant:role:x@root/contact/read=user'], { entities: [] }).error;
  assert.match(error, /matched no grant in this App Spec/);
  assert.doesNotMatch(error, /is not dateTimeBehavior/);
});

test('a table is named by a lower-case logical name: a letter, then letters, digits or underscores, in a key and in the spec', () => {
  const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'app-spec.js'));
  for (const table of ['contoso.task', 'contoso-task', 'contoso~task', '1contoso', '_contoso']) {
    assert.match(keys().parseGrantKey(`grant:role:p@root/${table}/read=user`).problem || '', /lower-case logical name/, table);
    for (const spec of [
      { roleGrants: [{ role: 'P', privileges: [{ entity: table, access: ['read'] }] }] },
      { personas: [{ persona: 'P', jobs: [{ name: 'j', privileges: [{ entity: table, access: ['read'] }] }] }] },
    ]) {
      const errors = validateAppSpec(spec).errors.filter((e) => /logical name/.test(String(e)) && String(e).includes(table));
      assert.ok(errors.length, `${table}: the spec names the table by its logical name: ${JSON.stringify(validateAppSpec(spec).errors)}`);
    }
  }
  assert.equal(keys().parseGrantKey('grant:role:p@root/contoso_task2/read=user').problem, undefined);
  assert.deepEqual(validateAppSpec({ roleGrants: [{ role: 'P', privileges: [{ entity: 'Contoso_Task', access: ['read'] }] }] }).errors.filter((e) => /Contoso_Task/.test(String(e))), []);
});

// A token is read as a key before it is compared, on the command line and on the native entries (app.build and app.plan check the
// options with operations/shared/plan-options.js grantTokenFindings): a token that is not a well-formed key approves nothing, even when it is exactly what
// a spec that names its table another way would print.
test('a token that is not a well-formed key approves nothing, even when it equals the key a malformed spec prints', () => {
  const { grantTokenFindings } = require(path.join(PLUGIN_ROOT, 'engine', 'operations', 'shared', 'plan-options.js'));
  const malformed = { roleGrants: [{ role: 'P', privileges: [{ entity: 'contoso-task', access: ['read'] }] }] };
  const [token] = keys().declaredGrants(malformed).map((g) => g.key);
  assert.strictEqual(token, 'grant:role:p@root/contoso-task/read=user');
  const cli = authorizationKeys(['--authorize', token], malformed);
  assert.match(cli.error || '', /lower-case logical name/);
  assert.deepStrictEqual([...(cli.roleGrants || [])], []);
  const checked = keys().checkGrantTokens(malformed, [token]);
  assert.deepStrictEqual([...checked.approved], []);
  assert.deepStrictEqual(grantTokenFindings(malformed, [token]).map((f) => f.path.join('.')), ['options.authorizedRoleGrants']);
  assert.match(grantTokenFindings(malformed, [token])[0].problem, /lower-case logical name/);
});