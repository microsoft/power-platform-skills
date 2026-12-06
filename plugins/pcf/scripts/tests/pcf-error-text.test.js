'use strict';
// lib/pcf-error-text.js and the where-used reason in lib/pcf-dataverse.js: a failed read prints what pcf printed before the bundled SDK
// started keeping the transport's reason out of its message. Every expected text below was captured by running the earlier pcf
// (1.0.x, whose commands printed the error's message as it was) on the same failure; none is derived from the code under test.
// The transport failures are the SDK's own, made by its real connection over an HTTP client that throws as the production one does
// when it gets no token or no answer (host/sdk-http-client.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const { errorText, scrubSecrets } = require('../lib/pcf-error-text.js');
const { makePcfSdk, findCustomControl, dependentsOf } = require('../lib/pcf-dataverse.js');
const { noteToken } = require('../host/output-redaction.js');

const ORG = 'https://contoso.crm.dynamics.com';
const LEAD = `Transport failure reaching ${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName`;
const WHERE_USED_LEAD = `Transport failure reaching ${ORG}/api/data/v9.0/RetrieveDependentComponents(ObjectId=@o,ComponentType=@t)?@o=11111111-1111-4111-8111-111111111111&@t=66`;

function throwingClient(error) {
  const refuse = async () => { throw new Error('PCF reads only'); };
  return { get: async () => { throw error; }, post: refuse, patch: refuse, delete: refuse };
}

// What inventory / verify print for a failed control lookup, and the reason inventory --where-used gives, for a client that throws `cause`.
async function printed(cause) {
  const sdk = await makePcfSdk(ORG, undefined, throwingClient(cause));
  let find;
  try {
    await findCustomControl(sdk, 'new_Contoso.StarRating');
    throw new Error('the read was expected to fail');
  } catch (err) {
    find = errorText(err);
  }
  const whereUsed = await dependentsOf(sdk, '11111111-1111-4111-8111-111111111111');
  assert.equal(whereUsed.ok, false);
  return { find, whereUsed: whereUsed.reason };
}

test('the Azure CLI reason reads as before; push\'s scrubber still cuts its URL', async () => {
  const cause = new Error(`Failed to get Azure CLI token for ${ORG}. Run 'az login' first.`);
  const sdk = await makePcfSdk(ORG, undefined, throwingClient(cause));
  const err = await findCustomControl(sdk, 'new_Contoso.StarRating').then(() => null, (e) => e);
  assert.equal(err.message, `${LEAD}.`, 'the SDK message holds no reason (the case this restores)');
  assert.equal(errorText(err), `${LEAD}: Failed to get Azure CLI token for ${ORG}. Run 'az login' first.`);
  assert.equal(errorText(err, { scrub: scrubSecrets }), `Transport failure reaching ${ORG}/…'customcontrol')?$select=EntitySetName: Failed to get Azure CLI token for ${ORG}./… Run 'az login' first.`);
});

test('every reason shape prints as before: one level of an Error, String() of anything else, nothing reshaped', async () => {
  const cyclic = new Error('cyclic reason');
  cyclic.cause = cyclic;
  const cases = [
    [new Error('Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com'),
      `${LEAD}: Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com`,
      `${WHERE_USED_LEAD}: Request failed: getad`],
    [new Error('first line\n  second line\r\nthird'),
      `${LEAD}: first line\n  second line\r\nthird`,
      `${WHERE_USED_LEAD}: first line\n  second l`],
    [new Error('L'.repeat(600)), `${LEAD}: ${'L'.repeat(600)}`, `${WHERE_USED_LEAD}: ${'L'.repeat(21)}`],
    [new Error('EntitySetName'), `${LEAD}: EntitySetName`, `${WHERE_USED_LEAD}: EntitySetName`],
    [{ message: 'OBJECT-MARKER' }, `${LEAD}: [object Object]`, `${WHERE_USED_LEAD}: [object Object]`],
    ['a thrown string', `${LEAD}: a thrown string`, `${WHERE_USED_LEAD}: a thrown string`],
    [new Error('outer reason', { cause: new Error('INNER-MARKER') }), `${LEAD}: outer reason`, `${WHERE_USED_LEAD}: outer reason`],
    [cyclic, `${LEAD}: cyclic reason`, `${WHERE_USED_LEAD}: cyclic reason`],
  ];
  for (const [cause, find, whereUsed] of cases) {
    assert.deepEqual(await printed(cause), { find, whereUsed }, `cause ${String(cause && cause.message || cause).slice(0, 40)}`);
  }
});

test('the output guard withholds an obtained token; the where-used cut comes after it, so no part of one shows', async () => {
  const obtained = 'obtainedtoken0123456789abcdefghijklmnopqrstuvwxyz';
  noteToken(obtained);
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtYWtlciJ9.c2lnbmF0dXJlLXZhbHVl';
  const sdk = await makePcfSdk(ORG, undefined, throwingClient(new Error(`proxy said ${obtained} and ${jwt} access_token=abc123secret via https://proxy.contoso.com/p?sig=topsecret`)));
  const err = await findCustomControl(sdk, 'new_Contoso.StarRating').then(() => null, (e) => e);
  assert.equal(errorText(err), `${LEAD}: proxy said <token> and ${jwt} access_token=abc123secret via https://proxy.contoso.com/p?sig=topsecret`);
  const scrubbed = errorText(err, { scrub: scrubSecrets });
  for (const secret of [obtained, jwt, 'abc123secret', 'topsecret']) assert.equal(scrubbed.includes(secret), false, `${secret} is not printed: ${scrubbed}`);
  assert.match(scrubbed, /<redacted-jwt>/);
  assert.match(scrubbed, /access_token=<redacted>/);
  assert.match(scrubbed, /https:\/\/proxy\.contoso\.com\/…/);

  // The token straddles the 200th character. The earlier pcf cut the raw message there and printed "…pppppppppp obtainedto".
  const { whereUsed } = await printed(new Error(`${'p'.repeat(10)} ${obtained} tail`));
  assert.equal(whereUsed, `${WHERE_USED_LEAD}: pppppppppp <token> ta`);
  assert.equal(whereUsed.length, 200);
});

test('errorText never throws, and an error that is not the SDK\'s hidden-reason transport failure is its message', () => {
  assert.equal(errorText(new Error('Custom control was not found')), 'Custom control was not found');
  assert.equal(errorText('plain text'), 'plain text');
  assert.equal(errorText(undefined), 'undefined');
  assert.equal(errorText(Object.create(null)), 'error (its text could not be read)');
  assert.equal(errorText(Object.assign(Object.create(null), { message: 'NULLPROTO' })), 'NULLPROTO');
  assert.equal(errorText({ get message() { throw new Error('getter'); } }), 'error (its text could not be read)');

  const transport = (extra) => Object.assign(new Error(`Transport failure reaching ${ORG}/x.`), { code: 'CONNECTION_ERROR', url: `${ORG}/x`, statusCode: 0 }, extra);
  const withDiagnostic = (descriptor, extra) => Object.defineProperty(transport(extra), 'diagnosticMessage', { enumerable: false, ...descriptor });
  assert.equal(errorText(withDiagnostic({ value: `Transport failure reaching ${ORG}/x: why` })), `Transport failure reaching ${ORG}/x: why`);
  // A getter is never run; a diagnostic that is not the message's own lead, or not a string, is not printed.
  assert.equal(errorText(withDiagnostic({ get() { throw new Error('diagnostic getter'); } })), `Transport failure reaching ${ORG}/x.`);
  assert.equal(errorText(withDiagnostic({ value: `Transport failure reaching ${ORG}/other: why` })), `Transport failure reaching ${ORG}/x.`);
  assert.equal(errorText(withDiagnostic({ value: { toString: () => 'why' } })), `Transport failure reaching ${ORG}/x.`);
  // An HTTP failure, or an error with no hidden reason, is printed as its message even when it carries a cause.
  assert.equal(errorText(withDiagnostic({ value: `Transport failure reaching ${ORG}/x: why` }, { statusCode: 500 })), `Transport failure reaching ${ORG}/x.`);
  const cyclic = transport();
  cyclic.cause = cyclic;
  assert.equal(errorText(cyclic), `Transport failure reaching ${ORG}/x.`);
  const http = Object.assign(new Error(`HTTP 500 from ${ORG}/x: boom`), { code: 'CONNECTION_ERROR', url: `${ORG}/x`, statusCode: 500, cause: new Error('boom') });
  assert.equal(errorText(http), http.message);
});
