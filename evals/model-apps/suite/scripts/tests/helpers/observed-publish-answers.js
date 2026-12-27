'use strict';
// The unsuccessful answers a governed publish is tested against (publish-answer-shapes.test.js, publish-once-build.test.js): each says which
// of its bytes were OBSERVED on a real publish and which are VARIED, so a test replays what was observed as it came and varies the rest.
//   - the customization lock (HTTP 429, 0x80071151): its status, its code and its message as the build rendered it were observed on a real
//     publish; its headers and the exact envelope were not kept.
//   - the SQL deadlock victim (HTTP 500, 0x80044150, the message ending in the SQL deadlock diagnostic): its status, code and message were
//     observed on a real publish; its headers were not kept.
//   - the service protection refusal (HTTP 429, 0x80072326, Retry-After 510): observed on a real publish in full, its headers by name and,
//     where they hold nothing that names an environment or a request, by value.
// A Dataverse refusal is an OData error body, { "error": { "code": "0x80040216", "message": "..." } }:
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#parse-errors-from-the-response
// Service protection: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
const json = (value) => JSON.stringify(value);
const LATER = () => new Date(Date.now() + 30000).toUTCString();
const JSON_TYPE = { 'content-type': 'application/json' };

// The service protection refusal observed on a real publish (a scoped PublishXml), byte for byte in its body, and its headers in the order
// they came. Dropped, because they name a request, a host or a time: x-ms-service-request-id, REQ_ID, CRM.ServiceId, AuthActivityId,
// X-Source (twice), Public and Date.
const OBSERVED_PROTECTION_BODY = '{"error":{"code":"0x80072326","message":"Number of concurrent requests exceeded the limit of 100."}}';
const OBSERVED_PROTECTION_HEADERS = [
  ['Cache-Control', 'private'],
  ['Allow', 'OPTIONS,GET,HEAD,POST'],
  ['Content-Type', 'application/json; odata.metadata=minimal'],
  ['Retry-After', '510'],
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['x-ms-dop-hint', '8'],
  ['OData-Version', '4.0'],
  ['Content-Length', '100'],
];
// The observed answer with its Retry-After replaced: VARIED (`undefined` drops the header).
const observedProtectionHeaders = (retryAfter) => Object.fromEntries(OBSERVED_PROTECTION_HEADERS
  .filter(([name]) => name !== 'Retry-After' || retryAfter !== undefined)
  .map(([name, value]) => [name, name === 'Retry-After' ? retryAfter : value]));
const observedProtection = (retryAfter) => ({ statusCode: 429, headers: observedProtectionHeaders(retryAfter), body: OBSERVED_PROTECTION_BODY });
const PROTECTION_MESSAGE = 'Number of concurrent requests exceeded the limit of 100.';
const protection = (body, headers) => ({ statusCode: 429, headers: { ...JSON_TYPE, ...headers }, body: json(body) });

// The customization lock: status, code and message OBSERVED on a real publish (the message as the build rendered it); everything else VARIED.
const LOCK_CODE = '0x80071151';
const OBSERVED_LOCK_MESSAGE = 'Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment. Use Solution History for more details. -- The solution installation or removal failed due to the installation or removal of another solution at the same time. Please try again later.';
// The advice every governed publish the lock refused gives, written out here rather than imported, so a change to it is a change this
// test sees.
const LOCK_ADVICE = 'The customization lock was held. Check the saved changes once the other customization has ended, then publish them.';
const lock = ({ headers = JSON_TYPE, envelope = 'error', extra = {} } = {}) => ({ statusCode: 429, headers, body: json({ [envelope]: { code: LOCK_CODE, message: OBSERVED_LOCK_MESSAGE, ...extra } }) });
const REAL_HEADERS = Object.fromEntries(Object.entries(observedProtectionHeaders('40')).filter(([name]) => name !== 'Content-Length'));
const EXTRA_FIELDS = { '@Microsoft.PowerApps.CDS.HelpLink': 'https://go.microsoft.com/fwlink/?LinkID=398563', innererror: { message: 'held', type: 'System.ServiceModel.FaultException' } };
const LOCK_VARIANTS = {
  'no Retry-After': () => lock(),
  'Retry-After 0': () => lock({ headers: { ...JSON_TYPE, 'retry-after': '0' } }),
  'Retry-After 40': () => lock({ headers: { ...JSON_TYPE, 'retry-after': '40' } }),
  'Retry-After of 510 seconds': () => lock({ headers: { ...JSON_TYPE, 'retry-after': '510' } }),
  'Retry-After as an HTTP date': () => lock({ headers: { ...JSON_TYPE, 'retry-after': LATER() } }),
  'a malformed Retry-After': () => lock({ headers: { ...JSON_TYPE, 'retry-after': 'soon' } }),
  'no headers at all': () => lock({ headers: {} }),
  // The observed answer's other headers; its Content-Length was the length of another body.
  'the other headers of a real answer and extra body fields': () => lock({ headers: REAL_HEADERS, extra: EXTRA_FIELDS }),
  'a capitalised envelope and Retry-After 40': () => lock({ envelope: 'Error', headers: { ...JSON_TYPE, 'Retry-After': '40' } }),
  'a capitalised envelope, no Retry-After': () => lock({ envelope: 'Error' }),
  'a capitalised envelope, Retry-After as an HTTP date': () => lock({ envelope: 'Error', headers: { ...JSON_TYPE, 'retry-after': LATER() } }),
  'a capitalised envelope, no headers and extra body fields': () => lock({ envelope: 'Error', headers: {}, extra: EXTRA_FIELDS }),
};

// The deadlock victim: status, code and message OBSERVED on a real publish; the headers and the envelope's casing VARIED.
const DEADLOCK_CODE = '0x80044150';
const OBSERVED_DEADLOCK_MESSAGE = ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
const deadlock = (headers, envelope = 'error') => ({ statusCode: 500, headers, body: json({ [envelope]: { code: DEADLOCK_CODE, message: OBSERVED_DEADLOCK_MESSAGE } }) });
const DEADLOCK_VARIANTS = {
  'Content-Type with a charset': () => deadlock({ 'content-type': 'application/json; charset=utf-8' }),
  'Content-Type with the OData parameters': () => deadlock({ 'content-type': 'application/json; odata.metadata=minimal; odata.streaming=true; IEEE754Compatible=false; charset=utf-8' }),
  'a capitalised envelope': () => deadlock(JSON_TYPE, 'Error'),
  'no headers at all': () => deadlock({}),
  'a Retry-After of 40': () => deadlock({ ...JSON_TYPE, 'retry-after': '40' }),
  'the other headers of a real answer': () => deadlock(REAL_HEADERS),
};
// The deadlock diagnostic where the parsed service error's message does not END in it: VARIED, each an answer that proves nothing rolled
// back. Sent once, no wait, no publish per target, an owed stop.
const victimLike = (message, { statusCode = 500, code = DEADLOCK_CODE } = {}) => ({ statusCode, headers: JSON_TYPE, body: json({ error: { code, message } }) });
const NOT_DEADLOCK = {
  'the number inside echoed XML': () => victimLike('<importexportxml><entities><entity>Sql Number: 1205</entity></entities></importexportxml>'),
  'the number quoted in a duplicate key': () => victimLike("The duplicate key value is ('Sql Number: 1205')."),
  'the number followed by more words': () => victimLike('Sql Number: 1205, then a timeout'),
  'the whole diagnostic followed by more words': () => victimLike(`${OBSERVED_DEADLOCK_MESSAGE}, then a timeout`),
  'the whole diagnostic on a 503': () => victimLike(OBSERVED_DEADLOCK_MESSAGE, { statusCode: 503 }),
  'the bare number': () => victimLike('Sql Number: 1205'),
  'both envelopes, each the whole diagnostic': () => ({ statusCode: 500, headers: JSON_TYPE, body: json({ error: { code: DEADLOCK_CODE, message: OBSERVED_DEADLOCK_MESSAGE }, Error: { code: DEADLOCK_CODE, message: OBSERVED_DEADLOCK_MESSAGE } }) }),
  'the number in a plain-text body': () => ({ statusCode: 500, headers: { 'content-type': 'text/plain' }, body: 'Sql Number: 1205' }),
  'the number in an HTML page': () => ({ statusCode: 500, headers: { 'content-type': 'text/html' }, body: '<html><body><h1>Server Error</h1><p>Sql Number: 1205</p></body></html>' }),
  'the number after echoed XML under another code': () => victimLike('<importexportxml><entities/></importexportxml> Sql Number: 1205', { code: '0x80040216' }),
  'the message in an unrelated field': () => ({ statusCode: 500, headers: JSON_TYPE, body: json({ error: { code: '0x80040216', message: 'An unexpected error occurred.', detail: OBSERVED_DEADLOCK_MESSAGE } }) }),
  'the message nested under innererror': () => ({ statusCode: 500, headers: JSON_TYPE, body: json({ error: { code: '0x80040216', message: 'An unexpected error occurred.', innererror: { code: DEADLOCK_CODE, message: OBSERVED_DEADLOCK_MESSAGE } } }) }),
  'a body that is not JSON': () => ({ statusCode: 500, headers: JSON_TYPE, body: `error ${DEADLOCK_CODE}${OBSERVED_DEADLOCK_MESSAGE}` }),
  'a truncated body': () => ({ statusCode: 500, headers: JSON_TYPE, body: json({ error: { code: DEADLOCK_CODE, message: OBSERVED_DEADLOCK_MESSAGE } }).slice(0, -3) }),
  'a near-miss number (12050)': () => victimLike(`${OBSERVED_DEADLOCK_MESSAGE}0`),
  'the message under another code': () => victimLike(OBSERVED_DEADLOCK_MESSAGE, { code: '0x80040216' }),
};

// A 429 that is not the documented service protection refusal, or an answer that proves nothing else: VARIED. Sent once, no wait, owed.
const UNKNOWN = {
  'no Retry-After (the observed answer without its delay)': () => observedProtection(undefined),
  'a Retry-After of 0 (the observed answer)': () => observedProtection('0'),
  'a negative Retry-After': () => observedProtection('-5'),
  'a fractional Retry-After': () => observedProtection('1.5'),
  'a malformed Retry-After': () => observedProtection('soon'),
  'a Retry-After date already past': () => observedProtection(new Date(Date.now() - 60000).toUTCString()),
  'a Retry-After date that is now': () => observedProtection(new Date().toUTCString()),
  'two Retry-After headers that conflict': () => ({ ...observedProtection('5'), headers: { ...observedProtectionHeaders('5'), 'retry-after': '7' } }),
  'the code nested under innererror': () => protection({ error: { code: '0x80040216', message: PROTECTION_MESSAGE, innererror: { code: '0x80072326' } } }, { 'retry-after': '5' }),
  'both envelopes': () => protection({ error: { code: '0x80072326', message: PROTECTION_MESSAGE }, Error: { code: '0x80072326', message: PROTECTION_MESSAGE } }, { 'retry-after': '5' }),
  'a 429 with no code': () => protection({ error: { message: 'Too many requests' } }, { 'retry-after': '5' }),
  'a 408': () => ({ statusCode: 408, headers: { ...JSON_TYPE, 'retry-after': '5' }, body: json({ error: { code: '0x80040216', message: 'Request Timeout' } }) }),
};

// The delay of the observed service protection refusal VARIED against a FIXED host clock (the client's own `now`): 2035-01-01T00:00:00Z, a
// Monday. A valid delay is whole seconds above zero, or an IMF-fixdate still ahead on a real calendar day of its own weekday, hour 00-23,
// minute and second 00-59 (https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3, #section-5.6.7). Each invalid one below names a day or
// time a lenient date parser would roll into a real one - `30 Feb 2035` into Friday 2 March, `24:00:00` into the next day - or a
// grammar the header does not have.
const FIXED_NOW = Date.UTC(2035, 0, 1);
const VALID_DELAYS = { 'whole seconds (30)': '30', 'an HTTP date 30 s ahead': 'Mon, 01 Jan 2035 00:00:30 GMT' };
const INVALID_DELAYS = {
  '30 February': 'Fri, 30 Feb 2035 15:00:00 GMT',
  'hour 24': 'Sun, 18 Mar 2035 24:00:00 GMT',
  'the wrong weekday': 'Tue, 01 Jan 2035 00:00:30 GMT',
  '29 February of a common year': 'Thu, 29 Feb 2035 00:00:30 GMT',
  '31 April': 'Tue, 31 Apr 2035 00:00:30 GMT',
  'a leap second': 'Mon, 01 Jan 2035 23:59:60 GMT',
  'minute 60': 'Mon, 01 Jan 2035 00:60:00 GMT',
  'more seconds than a safe count of milliseconds': '9007199254741',
  'a twenty-digit number': '99999999999999999999',
  'a one-digit day': 'Mon, 1 Jan 2035 00:00:30 GMT',
  'a zone other than GMT': 'Mon, 01 Jan 2035 00:00:30 UTC',
  'seconds with a sign': '+30',
  'seconds with a unit': '30s',
};

// An answer as the engine's own HTTP client hands it on: read by the governed publish's classifier with the client's account of one send and
// none earlier in doubt, and that account kept on the body under the client's key (http-client.js HTTP_SEND_HISTORY). For a test whose
// client stands in for the engine's (a fake org's client, an SDK double): with no account of the sends, the build cannot tell a genuine
// deadlock victim from an answer after a send in doubt, and owes the publish (governed-answer.js classOf).
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
function asTheEngineClientAnswers(statusCode, body, headers = {}) {
  const history = { sends: 1, earlierAmbiguous: false };
  require('../../../../../../plugins/model-apps/engine/transport/governed-answer.js').rule({ statusCode, body, headers }, history, () => NaN);
  return Object.defineProperty(body, HTTP_SEND_HISTORY, { value: history, enumerable: false });
}

module.exports = {
  asTheEngineClientAnswers, LATER, JSON_TYPE, OBSERVED_PROTECTION_BODY, observedProtectionHeaders, observedProtection, protection, PROTECTION_MESSAGE,
  LOCK_ADVICE, LOCK_VARIANTS, DEADLOCK_VARIANTS, NOT_DEADLOCK, UNKNOWN, FIXED_NOW, VALID_DELAYS, INVALID_DELAYS,
};
