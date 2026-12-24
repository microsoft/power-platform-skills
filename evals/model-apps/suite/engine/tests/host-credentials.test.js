'use strict'; // @test area=hosts layer=unit kind=guard
// engine/ports/credentials.js, host signing for reads: the issuance a hosting service's admission makes (a record that names a
// credential without holding it), the attestation the host returns with each answer, and the host mode of the engine's credentials,
// whose `read` refuses by type because no token ever reaches JavaScript. Every guard is shown with the listed inputs AND with
// unlisted ones: a getter (never invoked), an inherited member (never counted), an extra member, a non-text value.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ISSUANCE_MEMBERS, ATTESTATION_MEMBERS, MAX_ISSUANCE_TEXT, takeIssuance, checkIssuance, takeAttestation, attestationRefusal,
  composeHostCredentials, HostCredentialRefusal, HOST_CREDENTIAL_UNREADABLE,
} = require('../../../../../plugins/model-apps/engine/ports/credentials.js');

const ISSUANCE = Object.freeze({
  issuanceId: 'issuance-0001',
  tenant: 'tenant-placeholder',
  subject: 'subject-placeholder',
  organisation: 'https://contoso.crm.dynamics.com',
  audience: 'https://contoso.crm.dynamics.com',
  generation: 'generation-1',
});
const ATTESTED = Object.freeze({ issuanceId: 'issuance-0001', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: 'https://contoso.crm.dynamics.com' });
const codes = (problems) => problems.map((p) => `${p.code} ${p.at}`);

test('an issuance is taken as an owned, frozen snapshot of exactly its six members', () => {
  assert.deepEqual([...ISSUANCE_MEMBERS], ['issuanceId', 'tenant', 'subject', 'organisation', 'audience', 'generation']);
  const source = { ...ISSUANCE };
  const taken = takeIssuance(source);
  assert.deepEqual(taken.problems, []);
  assert.deepEqual({ ...taken.value }, ISSUANCE);
  assert.ok(Object.isFrozen(taken.value));
  source.subject = 'someone-else';
  assert.equal(taken.value.subject, 'subject-placeholder', 'a later change to the source changes nothing taken');
  assert.deepEqual(checkIssuance(Object.assign(Object.create(null), ISSUANCE)), [], 'a null-prototype record is plain data too');
});

test('an issuance with a getter, an inherited, a missing, an extra or a non-text member is refused, and no getter runs', () => {
  let ran = 0;
  const withGetter = { ...ISSUANCE };
  Object.defineProperty(withGetter, 'tenant', { enumerable: true, get: () => { ran += 1; return 'tenant-placeholder'; } });
  assert.deepEqual(codes(checkIssuance(withGetter)), ['PORT_ACCESSOR issuance.tenant']);
  assert.equal(ran, 0, 'the getter was never invoked');

  const { generation, ...rest } = ISSUANCE;
  const inherited = Object.assign(Object.create({ generation }), rest);
  assert.deepEqual(codes(checkIssuance(inherited)), ['PORT_NOT_AN_OBJECT issuance'], 'a record with a non-plain prototype is not data');
  assert.deepEqual(codes(checkIssuance(rest)), ['PORT_MISSING issuance.generation']);
  assert.deepEqual(codes(checkIssuance({ ...ISSUANCE, token: 'x' })), ['PORT_UNKNOWN_PROPERTY issuance#6'], 'a member the record does not define');
  assert.deepEqual(codes(checkIssuance({ ...ISSUANCE, [Symbol('s')]: 1 })), ['PORT_UNKNOWN_PROPERTY issuance#6']);
  for (const bad of [1, '', null, ['a'], { a: 1 }, 'two\nlines', 'tab\there', 'del\u007f', 'x'.repeat(MAX_ISSUANCE_TEXT + 1)]) {
    assert.deepEqual(codes(checkIssuance({ ...ISSUANCE, audience: bad })), ['PORT_BAD_VALUE issuance.audience'], JSON.stringify(bad));
  }
  assert.deepEqual(checkIssuance({ ...ISSUANCE, audience: 'x'.repeat(MAX_ISSUANCE_TEXT) }), [], 'the bound itself is admitted');
  for (const notRecord of [undefined, null, 'issuance', 7, [ISSUANCE], () => ISSUANCE, new Date(0)]) {
    assert.equal(takeIssuance(notRecord).value, null);
    assert.equal(checkIssuance(notRecord).length, 1);
  }
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.deepEqual(codes(checkIssuance(revoked.proxy)), ['PORT_UNREADABLE issuance']);
});

test('an attestation is refused unless it is one and every member equals the bound issuance', () => {
  assert.deepEqual([...ATTESTATION_MEMBERS], ['issuanceId', 'generation', 'tenant', 'subject', 'audience']);
  assert.equal(attestationRefusal(ISSUANCE, { ...ATTESTED }), null);
  assert.deepEqual(takeAttestation({ ...ATTESTED }).problems, []);
  for (const key of ATTESTATION_MEMBERS) {
    assert.equal(attestationRefusal(ISSUANCE, { ...ATTESTED, [key]: `${ATTESTED[key]}-other` }), `its answer was signed with another credential than the run's (its ${key} differs)`);
  }
  const none = 'its answer carries no attestation of the credential it was sent with';
  let ran = 0;
  const withGetter = { ...ATTESTED };
  Object.defineProperty(withGetter, 'subject', { enumerable: true, get: () => { ran += 1; return 'subject-placeholder'; } });
  const { audience, ...rest } = ATTESTED;
  for (const bad of [undefined, null, 'attested', [ATTESTED], rest, Object.assign(Object.create({ audience }), rest), { ...ATTESTED, organisation: ISSUANCE.organisation }, { ...ATTESTED, token: 'x' }, withGetter, { ...ATTESTED, generation: 1 }]) {
    assert.equal(attestationRefusal(ISSUANCE, bad), none);
  }
  assert.equal(ran, 0, 'the getter was never invoked');
});

test('host credentials name the issuance and refuse every read by type, whatever it is asked', () => {
  const credentials = composeHostCredentials({ ...ISSUANCE });
  assert.equal(credentials.mode, 'host');
  assert.ok(Object.isFrozen(credentials));
  assert.deepEqual(Object.keys(credentials), ['mode', 'issuance', 'read']);
  assert.deepEqual({ ...credentials.issuance() }, ISSUANCE);
  assert.ok(Object.isFrozen(credentials.issuance()));
  for (const args of [[], ['https://contoso.crm.dynamics.com'], ['https://contoso.crm.dynamics.com', { fresh: true }]]) {
    assert.throws(() => credentials.read(...args), (error) => error instanceof HostCredentialRefusal && error.code === HOST_CREDENTIAL_UNREADABLE
      && /no credential is readable/.test(error.message));
  }
  assert.equal(HOST_CREDENTIAL_UNREADABLE, 'HOST_CREDENTIAL_UNREADABLE');
  for (const bad of [undefined, null, {}, { ...ISSUANCE, extra: 'x' }, { ...ISSUANCE, generation: '' }]) {
    assert.throws(() => composeHostCredentials(bad), TypeError);
  }
});
