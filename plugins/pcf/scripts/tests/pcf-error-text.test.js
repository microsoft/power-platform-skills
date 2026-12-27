'use strict';
// lib/pcf-error-text.js and the where-used reason in lib/pcf-dataverse.js: a failed read prints what pcf printed before the bundled SDK
// started keeping the transport's reason out of its message. Every expected text below was captured by running the earlier pcf
// (1.0.x, whose commands printed the error's message as it was) on the same failure; none is derived from the code under test.
// The transport failures are the SDK's own, made by its real connection over an HTTP client that throws as the production one does
// when it gets no token or no answer (host/sdk-http-client.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const { errorText, reasonWindow, scrubSecrets } = require('../lib/pcf-error-text.js');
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
  assert.equal(err.message, `Transport failure reaching ${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol').`, 'the SDK message holds no reason (the case this restores), and its url no query');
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

test('the output guard withholds an obtained token; push\'s scrubber also takes out the shapes of one it did not obtain', async () => {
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
});

// What inventory --where-used gives for a dependency read the service answers with `status` and a JSON `body`.
async function whereUsedAnswered(status, body) {
  const refuse = async () => { throw new Error('PCF reads only'); };
  const get = async () => ({ status, headers: { 'content-type': 'application/json' }, body });
  const sdk = await makePcfSdk(ORG, undefined, { get, post: refuse, patch: refuse, delete: refuse });
  const whereUsed = await dependentsOf(sdk, '11111111-1111-4111-8111-111111111111');
  assert.equal(whereUsed.ok, false);
  return whereUsed.reason;
}

test('the where-used cut shows the first 200 characters it showed before, with any obtained token they reach withheld whole', async () => {
  const obtained = 'obtainedtoken0123456789abcdefghijklmnopqrstuvwxyz';
  const short = 'shorttoken0123AB';
  noteToken(obtained);
  noteToken(short);
  const encoded = Buffer.from(obtained).toString('base64');
  const p = (count) => 'p'.repeat(count);
  // [what the read failed with, what the earlier pcf printed, what is printed now]. The earlier pcf cut the raw text at 200 characters
  // and its output guard took out only a token it could still recognise there: a whole one, or 24 characters or more of one. Now a
  // token the cut reaches is withheld whole, and nothing past the cut shows: the text is the earlier one up to the token, then <token>.
  const cases = [
    ['transport, a token straddles the cut', () => printed(new Error(`${p(10)} ${obtained} tail`)).then((r) => r.whereUsed),
      `${WHERE_USED_LEAD}: pppppppppp obtainedto`, `${WHERE_USED_LEAD}: pppppppppp <token>`],
    ['transport, a token inside the cut, text past it', () => printed(new Error(`a ${short} after the window and more`)).then((r) => r.whereUsed),
      `${WHERE_USED_LEAD}: a <token> af`, `${WHERE_USED_LEAD}: a <token> af`],
    ['transport, a base64 token at the cut', () => printed(new Error(`${p(10)} ${encoded} tail`)).then((r) => r.whereUsed),
      `${WHERE_USED_LEAD}: pppppppppp b2J0YWluZW`, `${WHERE_USED_LEAD}: pppppppppp <token>`],
    ['HTTP, a token straddles the cut', () => whereUsedAnswered(403, { error: { message: `${p(190)} ${obtained} tail` } }),
      `HTTP 403: ${p(190)} obtainedt`, `HTTP 403: ${p(190)} <token>`],
    ['HTTP, a token inside the cut, text past it', () => whereUsedAnswered(403, { error: { message: `${p(100)} ${obtained} ${'q'.repeat(150)}` } }),
      `HTTP 403: ${p(100)} <token> ${'q'.repeat(49)}`, `HTTP 403: ${p(100)} <token> ${'q'.repeat(49)}`],
    ['HTTP, a base64 token at the cut', () => whereUsedAnswered(403, { error: { message: `${p(190)} ${encoded} tail` } }),
      `HTTP 403: ${p(190)} b2J0YWluZ`, `HTTP 403: ${p(190)} <token>`],
  ];
  for (const [name, read, before, now] of cases) {
    assert.equal(await read(), now, name);
    // Now is before up to where the token began, then the marker: no character the earlier pcf did not show.
    assert.ok(now === before || before.startsWith(now.slice(0, -'<token>'.length)), `${name}: ${before}`);
  }
  // Several tokens before the cut each count their own length; the text `<token>` written by the service is kept as text.
  assert.equal(reasonWindow(`a ${short} b ${obtained} c ${'z'.repeat(300)}`, 200), `a <token> b <token> c ${'z'.repeat(127)}`);
  assert.equal(reasonWindow(`see <token> then ${obtained} end`, 200), 'see <token> then <token> end');
  assert.equal(reasonWindow(`${'z'.repeat(250)} ${obtained}`, 200), 'z'.repeat(200));
});

test('an HTTP failure gives the message the earlier pcf read from a JSON body, and nothing of any other body', async () => {
  assert.equal(await whereUsedAnswered(403, { error: { message: 'lower' } }), 'HTTP 403: lower');
  assert.equal(await whereUsedAnswered(403, { Error: { message: 'capitalised' } }), 'HTTP 403: capitalised');
  assert.equal(await whereUsedAnswered(403, { message: 'top level' }), 'HTTP 403: top level');
  assert.equal(await whereUsedAnswered(403, { Message: 'not read' }), 'HTTP 403');
  assert.equal(await whereUsedAnswered(403, {}), 'HTTP 403');
  assert.equal(await whereUsedAnswered(403, ''), 'HTTP 403');
  assert.equal(await whereUsedAnswered(403, { error: { message: 'x'.repeat(250) } }), `HTTP 403: ${'x'.repeat(200)}`);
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

// From SDK commit 49ea472bb2626ceda10de0094d0ad38d578b72b0 on, the SDK writes its bare transport sentence with the url WITHOUT its query (everything from the first `?` up to a `#`), while `url` and
// the diagnostic keep it whole:
//   message            Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol').
//   diagnosticMessage  Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName: <the reason>
// pcf prints the reason it printed before for that sentence too; the errors below are made as that SDK makes them, so this holds on any bundle.
test('the SDK\'s bare sentence written without the url\'s query prints the same reason; nothing that only resembles it does', () => {
  const url = `${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName`;
  const shown = `Transport failure reaching ${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')`;
  const SIGN_IN = `Failed to get Azure CLI token for ${ORG}. Run 'az login' first.`;
  const sdkShaped = (message, extra) => Object.assign(new Error(message), { code: 'CONNECTION_ERROR', url, statusCode: 0 }, extra);
  const hidden = (message, diagnostic, extra) => Object.defineProperty(sdkShaped(message, extra), 'diagnosticMessage', { value: diagnostic, enumerable: false });
  for (const reason of [SIGN_IN, 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com']) {
    const err = hidden(`${shown}.`, `${LEAD}: ${reason}`);
    assert.equal(errorText(err), `${LEAD}: ${reason}`, reason);
    assert.equal(errorText(err), errorText(hidden(`${LEAD}.`, `${LEAD}: ${reason}`)), 'the same text as for the sentence with the whole url');
  }
  assert.equal(errorText(hidden(`${shown}.`, `${LEAD}: ${SIGN_IN}`), { scrub: scrubSecrets }), `Transport failure reaching ${ORG}/…'customcontrol')?$select=EntitySetName: Failed to get Azure CLI token for ${ORG}./… Run 'az login' first.`);
  // A fragment stays in the shorter spelling.
  const fragment = `${ORG}/x?a=1#f`;
  assert.equal(errorText(hidden(`Transport failure reaching ${ORG}/x#f.`, `Transport failure reaching ${fragment}: why`, { url: fragment })), `Transport failure reaching ${fragment}: why`);
  // Not the SDK's bare sentence in either spelling, or not its diagnostic for this url: the message, as it is.
  const why = `${LEAD}: planted reason`;
  for (const message of [`${shown}?other=2.`, `${shown}/y.`, `${shown}x.`, `${shown}#f.`, `${shown}. More.`, `${shown}`, `${shown}..`, `Before. ${shown}.`, `${shown}: planted reason`,
    `Transport failure reaching ${ORG}/other.`, `HTTP 0 from ${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol').`]) {
    assert.equal(errorText(hidden(message, why)), message, JSON.stringify(message));
  }
  for (const [what, err] of [
    ['a diagnostic for another url', hidden(`${shown}.`, `Transport failure reaching ${ORG}/other: planted reason`)],
    ['a diagnostic that opens with the shorter spelling', hidden(`${shown}.`, `${shown}: planted reason`)],
    ['a diagnostic with no separator', hidden(`${shown}.`, `${LEAD}planted reason`)],
    ['an HTTP status', hidden(`${shown}.`, why, { statusCode: 500 })],
    ['another code', hidden(`${shown}.`, why, { code: 'OTHER' })],
    ['a url that is not a string', hidden(`${shown}.`, why, { url: undefined })],
    ['no diagnostic', sdkShaped(`${shown}.`)],
    ['an inherited diagnostic', Object.assign(Object.create(Object.assign(Object.create(Error.prototype), { diagnosticMessage: why })), { message: `${shown}.`, code: 'CONNECTION_ERROR', url, statusCode: 0 })],
    ['an accessor', Object.defineProperty(sdkShaped(`${shown}.`), 'diagnosticMessage', { get: () => why })],
    ['a diagnostic that is not a string', Object.defineProperty(sdkShaped(`${shown}.`), 'diagnosticMessage', { value: { toString: () => why } })],
  ]) assert.equal(errorText(err), `${shown}.`, what);
  // An HTTP failure in the shorter spelling is its message: nothing puts the query back.
  const http = Object.assign(new Error(`HTTP 500 from ${ORG}/x: boom`), { code: 'CONNECTION_ERROR', url: `${ORG}/x?a=1`, statusCode: 500, cause: new Error('boom') });
  assert.equal(errorText(http), http.message);
});
