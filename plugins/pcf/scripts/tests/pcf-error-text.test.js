'use strict';
// lib/pcf-error-text.js: the reason the bundled SDK keeps out of a "Transport failure reaching <url>." message is printed again after it,
// cleaned (the output guard; a caller's scrubber after it when one is passed) and bounded; every other error is printed as its message,
// unchanged.
// The transport failures here are the SDK's own, made by its real connection over an HTTP client that throws as the production one does
// when it gets no token or no answer (host/sdk-http-client.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const { REASON_MAX, errorText, scrubSecrets } = require('../lib/pcf-error-text.js');
const { makePcfSdk, findCustomControl, dependentsOf } = require('../lib/pcf-dataverse.js');
const { noteToken } = require('../host/output-redaction.js');

const ORG = 'https://contoso.crm.dynamics.com';
const LEAD = `Transport failure reaching ${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName`;

function throwingClient(error) {
  const refuse = async () => { throw new Error('PCF reads only'); };
  return { get: async () => { throw error; }, post: refuse, patch: refuse, delete: refuse };
}

async function transportFailure(cause) {
  const sdk = await makePcfSdk(ORG, undefined, throwingClient(cause));
  try {
    await findCustomControl(sdk, 'new_Contoso.StarRating');
  } catch (err) {
    return err;
  }
  throw new Error('the read was expected to fail');
}

test('the Azure CLI reason the SDK keeps in the cause is printed after the message', async () => {
  const err = await transportFailure(new Error(`Failed to get Azure CLI token for ${ORG}. Run 'az login' first.`));
  assert.equal(err.message, `${LEAD}.`, 'the SDK message holds no reason (the case this restores)');
  assert.equal(errorText(err), `${LEAD}: Failed to get Azure CLI token for ${ORG}. Run 'az login' first.`);
  assert.equal(errorText(err, { scrub: scrubSecrets }), `${LEAD}: Failed to get Azure CLI token for ${ORG}./… Run 'az login' first.`);
});

test('a network cause is printed after the message, and where-used reasons carry it too', async () => {
  const cause = new Error('Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com');
  assert.equal(errorText(await transportFailure(cause)), `${LEAD}: Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com`);
  const sdk = await makePcfSdk(ORG, undefined, throwingClient(cause));
  const whereUsed = await dependentsOf(sdk, '11111111-1111-1111-1111-111111111111');
  assert.equal(whereUsed.ok, false);
  assert.match(whereUsed.reason, /^Transport failure reaching https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/RetrieveDependentComponents\S*: Request failed: getaddrinfo ENOTFOUND contoso\.crm\.dynamics\.com$/);
});

test('the output guard withholds an obtained token in the cause; a scrubber, when passed, cleans the rest', async () => {
  const obtained = 'obtained-token-0123456789abcdefghijklmnop';
  noteToken(obtained);
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtYWtlciJ9.c2lnbmF0dXJlLXZhbHVl';
  const err = await transportFailure(new Error(`proxy said ${obtained} and ${jwt} access_token=abc123secret via https://proxy.contoso.com/p?sig=topsecret`));
  const guarded = errorText(err);
  assert.equal(guarded.includes(obtained), false, `the obtained token is not printed: ${guarded}`);
  assert.equal(guarded, `${LEAD}: proxy said <token> and ${jwt} access_token=abc123secret via https://proxy.contoso.com/p?sig=topsecret`);
  const scrubbed = errorText(err, { scrub: scrubSecrets });
  for (const secret of [obtained, jwt, 'abc123secret', 'topsecret']) assert.equal(scrubbed.includes(secret), false, `${secret} is not printed: ${scrubbed}`);
  assert.match(scrubbed, /<redacted-jwt>/);
  assert.match(scrubbed, /access_token=<redacted>/);
  assert.match(scrubbed, /https:\/\/proxy\.contoso\.com\/…/);
});

test('a long cause is put on one line and bounded', async () => {
  const text = errorText(await transportFailure(new Error(`first line\n${'x'.repeat(5000)}`)));
  const reason = text.slice(LEAD.length + 2);
  assert.equal(reason.length, REASON_MAX);
  assert.ok(reason.startsWith('first line x'));
  assert.ok(reason.endsWith('…'));
});

test('an error with no cause, or whose message already has its reason, is printed as its message', async () => {
  assert.equal(errorText(new Error('Custom control was not found')), 'Custom control was not found');
  assert.equal(errorText('plain text'), 'plain text');
  assert.equal(errorText(undefined), 'undefined');
  const reasonInMessage = Object.assign(new Error(`Transport failure reaching ${ORG}/x.`), {
    code: 'CONNECTION_ERROR', url: `${ORG}/x`, statusCode: 0, cause: new Error(`Transport failure reaching ${ORG}/x`),
  });
  assert.equal(errorText(reasonInMessage), `Transport failure reaching ${ORG}/x.`);
  const http = Object.assign(new Error(`HTTP 500 from ${ORG}/x: boom`), { code: 'CONNECTION_ERROR', url: `${ORG}/x`, statusCode: 500, cause: new Error('boom') });
  assert.equal(errorText(http), http.message);
});
