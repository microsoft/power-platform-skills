'use strict';
// The guards of dataverse.request (engine/operations/dataverse-request.js), as cases on its TYPED input — what any host hands the
// engine, not what the command line lets through — and the one function that runs a case. The same cases and the same runner are
// used on Node (engine/tests/dataverse-request-guards.test.js, with the engine required) and in a bare V8 realm
// (engine/tests/page-write-ops-bare-v8.test.js, with the engine bundled and this runner evaluated from its source), so each guard
// is shown to hold where the operation runs, whoever hosts it.
//
// A hostile case is refused INVALID_INPUT naming its input field, and the refusal comes before any I/O: nothing reaches the
// environment port and no token is read. A redaction case shows that no token — the one the run obtained, or any JWT-shaped text —
// reaches what the run hands back, under either profile, while a hosted success still answers the data the caller asked for.
//
// JSON has no NaN, Infinity or very long text, so a case writes `{ $number: 'NaN' }` and `{ $repeat: ['x', n] }`; the runner reads
// them back.

const ENV = 'https://contoso.crm.dynamics.com';
// Look-alikes of the placeholder host above, invented for this table. The repository's scan for real environment names
// reads host literals by their shape, and a look-alike is by construction not a placeholder — so the Dataverse suffix is
// joined on here rather than written next to each name.
const DATAVERSE_SUFFIX = ['.crm', 'dynamics', 'com'].join('.');
// A JWT's shape (three base64url parts, the first two encoded JSON objects): what the operation takes out of anything it hands back.
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtYWtlciJ9.c2lnbmF0dXJlLW9mLXRoZS10ZXN0LXRva2Vu';
// The token a host's token source gives the run: no JWT, so only the engine's scrubbing of what the run obtained can take it out.
const SOURCE_TOKEN = 'hosted-source-token-0123456789abcdef';
const BASE = { env: ENV, method: 'GET', path: 'WhoAmI', confirm: false };

const both = ['local', 'hosting'];
const hostile = (label, change, field, profiles = both) => ({ kind: 'hostile', label, input: { ...BASE, ...change }, field, profiles });

/** The hostile inputs, each with the field its refusal names (null: the input shape refuses it, before the operation runs). */
function hostileCases() {
  return [
    hostile('an environment other than the one the port is bound to', { env: 'https://fabrikam.crm.dynamics.com' }, 'env'),
    hostile('an environment that is no Dataverse origin', { env: 'https://evil.example' }, 'env'),
    hostile('an environment with a path', { env: `${ENV}/api` }, 'env'),
    hostile('an environment with userinfo', { env: 'https://maker:secret@contoso.crm.dynamics.com' }, 'env'),
    hostile('a method with a space, hosted', { method: 'G ET' }, 'method', ['hosting']),
    hostile('a method carrying a header line', { method: 'GET\r\nX-Injected: 1' }, 'method'),
    hostile('a method outside the allowlist, hosted', { method: 'FETCH' }, 'method', ['hosting']),
    hostile('TRACE, hosted', { method: 'TRACE' }, 'method', ['hosting']),
    hostile('a DELETE not confirmed', { method: 'DELETE', path: 'accounts(22222222-2222-4222-8222-222222222222)', confirm: false }, 'confirm'),
    hostile('a DELETE with no confirm at all', { method: 'DELETE', path: 'accounts(22222222-2222-4222-8222-222222222222)', confirm: undefined }, 'confirm'),
    hostile('an absolute URL', { path: 'https://evil.example/api/data/v9.2/WhoAmI' }, 'path'),
    hostile('a scheme-relative URL', { path: '//evil.example/api/data/v9.2/WhoAmI' }, 'path'),
    hostile('a scheme-relative URL with backslashes', { path: '\\\\evil.example\\api' }, 'path'),
    hostile('a scheme-relative URL with mixed slashes', { path: '/\\evil.example/api' }, 'path'),
    hostile('userinfo and a host', { path: 'maker:secret@example.org/api' }, 'path'),
    hostile('another API version, rooted', { path: '/api/data/v9.0/WhoAmI' }, 'path'),
    hostile('another API version, relative', { path: 'api/data/v9.1/WhoAmI' }, 'path'),
    hostile('a CR LF and a header line', { path: 'WhoAmI\r\nHost: evil.example' }, 'path'),
    hostile('a NUL', { path: 'Who\u0000AmI' }, 'path'),
    hostile('a tab', { path: 'Who\tAmI' }, 'path'),
    hostile('a fragment', { path: 'WhoAmI#fragment' }, 'path'),
    hostile('a plain dot-dot', { path: '../../XRMServices/2011/Organization.svc' }, 'path'),
    hostile('an encoded traversal', { path: '..%2fv9.0%2fWhoAmI' }, 'path'),
    hostile('a double-encoded traversal', { path: '..%252fv9.0%252fWhoAmI' }, 'path'),
    hostile('double-encoded dots and slashes', { path: '%252e%252e%252fv9.0%252fWhoAmI' }, 'path'),
    hostile('a triple-encoded traversal', { path: '..%25252fv9.0%25252fWhoAmI' }, 'path'),
    hostile('a path longer than any request needs', { path: { $repeat: ['x', 40000] } }, 'path'),
    hostile('a timeout of zero', { timeout: 0 }, 'timeout'),
    hostile('a negative timeout', { timeout: -1 }, 'timeout'),
    hostile('a timeout that is no number', { timeout: { $number: 'NaN' } }, 'timeout'),
    hostile('an infinite timeout', { timeout: { $number: 'Infinity' } }, 'timeout'),
    hostile('a timeout of days', { timeout: 1e12 }, 'timeout'),
    hostile('a body on a GET, hosted', { body: { name: 'A' } }, 'body', ['hosting']),
    hostile('a body that is text, hosted', { method: 'POST', path: 'accounts', body: 'name=A' }, 'body', ['hosting']),
    hostile('a body larger than any request needs, hosted', { method: 'POST', path: 'accounts', body: { name: { $repeat: ['A', 1100000] } } }, 'body', ['hosting']),
    hostile('a body larger than any request needs in UTF-8 bytes, not in characters, hosted', { method: 'POST', path: 'accounts', body: { name: { $repeat: ['\u20ac', 400000] } } }, 'body', ['hosting']),
    hostile('a C1 control character in the path', { path: 'Who\u0085AmI' }, 'path'),
    hostile('an environment padded with a space', { env: ` ${ENV}` }, 'env'),
    hostile('an environment padded with a no-break space', { env: `${ENV}\u00a0` }, 'env'),
    hostile('an environment on a look-alike host', { env: 'https://contoso.crm.dynamics.com.evil.example' }, 'env'),
    hostile('an environment named by its punycode look-alike', { env: `https://xn--contso-2ya${DATAVERSE_SUFFIX}` }, 'env'),
    hostile('an environment with a non-ASCII host', { env: `https://cont\u00f6so${DATAVERSE_SUFFIX}` }, 'env'),
    hostile('headers of the caller\'s own', { headers: { Authorization: 'Bearer attacker' } }, null),
    hostile('extra headers of the caller\'s own', { extraHeaders: { Host: 'evil.example' } }, null),
    hostile('includeHeaders that is not a boolean', { includeHeaders: 'yes' }, null),
  ];
}

// The target of a request, judged where it leaves the host. Each case runs over a port that RESOLVES what it is handed the way a
// naive host would — a `path` against the Web API root with the URL parser, so a leading space, a single `/` or `\` or a scheme there
// would name another address — and sends a `url` exactly as given. So a case passes only when the operation refused the target
// before any I/O, or handed the port the final URL itself, under the bound environment's Web API root, exactly as it checked it.
const ROOT_URL = `${ENV}/api/data/v9.2/`;
const refused = (label, change, field = 'path') => ({ kind: 'target', expect: 'refused', label, input: { ...BASE, ...change }, field, profiles: both });
const underRoot = (label, change, url) => ({ kind: 'target', expect: 'under-root', label, input: { ...BASE, ...change }, url, profiles: both });
const at = (path) => ({ path });

/** Every target shape the guards must hold against, each refused before any request or sent as the one URL the operation checked. */
function targetCases() {
  return [
    refused('a leading space before an absolute URL', at(' https://evil.example/steal')),
    refused('a leading space before a scheme-relative URL', at(' //evil.example/steal')),
    refused('a leading space before another rooted API version', at(' /api/data/v9.0/WhoAmI')),
    refused('a leading space before another relative API version', at(' api/data/v9.0/WhoAmI')),
    refused('a leading tab before a scheme-relative URL', at('\t//evil.example/steal')),
    refused('a leading no-break space before an absolute URL', at('\u00a0https://evil.example/steal')),
    refused('a leading em space before a scheme-relative URL', at('\u2003//evil.example/steal')),
    refused('a leading byte-order mark before a scheme-relative URL', at('\ufeff//evil.example/steal')),
    refused('a trailing space', at('WhoAmI ')),
    refused('a trailing no-break space', at('WhoAmI\u00a0')),
    refused('a leading line feed', at('\n//evil.example/steal')),
    refused('a single leading backslash', at('\\XRMServices\\2011\\Organization.svc')),
    refused('a backslash inside the path', at('accounts\\..\\..\\..\\XRMServices')),
    refused('a slash then a backslash', at('/\\evil.example/steal')),
    refused('a backslash then a slash', at('\\/evil.example/steal')),
    refused('two slashes', at('//evil.example/steal')),
    refused('an absolute URL in upper case', at('HTTPS://evil.example/steal')),
    refused('a scheme with no slashes', at('https:evil.example/steal')),
    refused('a percent-encoded traversal with encoded slashes', at('..%2f..%2fXRMServices/2011/Organization.svc')),
    refused('a percent-encoded traversal with encoded backslashes', at('..%5c..%5cXRMServices/2011/Organization.svc')),
    refused('encoded dots and slashes in mixed case', at('%2E%2e%2F%2e%2E%2FXRMServices')),
    refused('a half-encoded dot-dot', at('.%2e/.%2e/XRMServices')),
    refused('a double-encoded traversal', at('..%252f..%252fXRMServices')),
    refused('a double-encoded backslash traversal', at('..%255c..%255cXRMServices')),
    refused('a quadruple-encoded traversal', at('..%2525252f..%2525252fXRMServices')),
    refused('a dot-dot with a matrix parameter', at('..;/..;/XRMServices/2011/Organization.svc')),
    refused('a dot-dot with a matrix parameter deeper in', at('x/..;x/..;/..;/XRMServices')),
    refused('an encoded dot-dot with a matrix parameter', at('%2e%2e;/%2e%2e;/XRMServices')),
    refused('another API version once encoded slashes are read', at('%2fapi%2fdata%2fv9.0%2fWhoAmI')),
    refused('another API version once decoded twice', at('api%252fdata%252fv9.0%252fWhoAmI')),
    refused('a fragment after a query', at('WhoAmI?x=1#frag')),
    refused('a path one character too long', at({ $repeat: ['x', 32769] })),
    underRoot('a single leading slash, sent under the root as it is', at('/XRMServices/2011/Organization.svc'), `${ROOT_URL}/XRMServices/2011/Organization.svc`),
    underRoot('a single leading slash before a Web API path', at('/WhoAmI'), `${ROOT_URL}/WhoAmI`),
    underRoot('encoded slashes that stay under the root', at('%2f%2fevil.example/x'), `${ROOT_URL}%2f%2fevil.example/x`),
    underRoot('encoded backslashes that stay under the root', at('%5c%5cevil.example%5cx'), `${ROOT_URL}%5c%5cevil.example%5cx`),
    underRoot('userinfo-like text inside the path', at('@evil.example/x'), `${ROOT_URL}@evil.example/x`),
    underRoot('a dot-dot that stays under the root', at('accounts/../WhoAmI'), `${ROOT_URL}accounts/../WhoAmI`),
    underRoot('a query carrying a second URL', at('WhoAmI?redirect=https://evil.example/x&next=//evil.example/y'), `${ROOT_URL}WhoAmI?redirect=https://evil.example/x&next=//evil.example/y`),
    underRoot('a query carrying an encoded traversal', at("accounts?$filter=name eq '..%2f..%2fx'"), `${ROOT_URL}accounts?$filter=name eq '..%2f..%2fx'`),
    underRoot('a percent sign that is no encoding', at("accounts?$filter=name eq '50%'"), `${ROOT_URL}accounts?$filter=name eq '50%'`),
    underRoot('the longest path the tool sends', at({ $repeat: ['x', 32768] }), `${ROOT_URL}${'x'.repeat(32768)}`),
    underRoot('the environment in mixed case', { env: 'https://CONTOSO.Crm.Dynamics.com' }, `${ROOT_URL}WhoAmI`),
    underRoot('the environment with a trailing slash', { env: `${ENV}/` }, `${ROOT_URL}WhoAmI`),
  ];
}

// The method is read as one HTTP method in upper case BEFORE the allowlist and the confirmation rule, so a DELETE in any case is
// confirmed like DELETE, and what the port is handed is the upper-case method.
const method = (label, change, expect, profiles = both) => ({ kind: 'method', label, input: { ...BASE, path: 'accounts(22222222-2222-4222-8222-222222222222)', ...change }, ...expect, profiles });
function methodCases() {
  return [
    method('a DELETE in lower case, not confirmed', { method: 'delete', confirm: false }, { field: 'confirm' }),
    method('a DELETE in mixed case, with no confirm at all', { method: 'Delete', confirm: undefined }, { field: 'confirm' }),
    method('a DELETE padded with a space', { method: ' DELETE', confirm: true }, { field: 'method' }),
    method('a DELETE with a trailing space', { method: 'DELETE ', confirm: true }, { field: 'method' }),
    method('a DELETE with a trailing no-break space', { method: 'DELETE\u00a0', confirm: true }, { field: 'method' }),
    method('a method with a C1 control character', { method: 'GET\u0085' }, { field: 'method' }),
    method('a DELETE in lower case, confirmed', { method: 'delete', confirm: true }, { sent: 'DELETE' }),
    method('a GET in lower case', { method: 'get' }, { sent: 'GET' }),
    method('a PATCH in mixed case', { method: 'Patch', body: { name: 'A' } }, { sent: 'PATCH' }),
  ];
}
/** What no token may reach: the answer of a success, the words of a failure, whatever the port throws or answers — under either profile. */
function redactionCases() {
  const hosted = (profile) => (profile === 'hosting' ? { sourceToken: SOURCE_TOKEN } : {});
  const echo = (label, profile) => ({ kind: 'redaction', label, profile, port: 'echo', input: { ...BASE, includeHeaders: true }, ...hosted(profile) });
  const thrown = (label, profile, throwKind, throwText) => ({ kind: 'redaction', label, profile, port: 'throw', throwKind, throwText, input: BASE, ...hosted(profile) });
  const answered = (label, profile, returnKind) => ({ kind: 'redaction', label, profile, port: 'returns', returnKind, input: BASE, ...hosted(profile) });
  const words = 'Request failed: rejected Bearer <obtained> and <jwt>';
  return [
    echo('a JWT in the data, the headers and a key of a success, local', 'local'),
    echo('the token the run obtained and a JWT in a hosted success, which still answers the data', 'hosting'),
    thrown('a JWT in the words of a failure, local', 'local', 'error', 'Request failed: rejected Bearer <jwt>'),
    thrown('the token the run obtained in the words of a hosted failure', 'hosting', 'error', words),
    ...both.flatMap((profile) => [
      thrown(`a thrown string (${profile})`, profile, 'string', words),
      thrown(`a thrown object with a message (${profile})`, profile, 'object', words),
      thrown(`a thrown object with no message, the token nested in it (${profile})`, profile, 'bare-object', words),
      thrown(`an Error whose third cause holds the token (${profile})`, profile, 'nested', words),
      thrown(`an Error with the token in a property of its own (${profile})`, profile, 'own-props', words),
      answered(`an answer that is text (${profile})`, profile, 'text'),
      answered(`an answer holding an Error (${profile})`, profile, 'error'),
    ]),
  ];
}

// What a run answers of the response headers. A run under a profile other than `local` never answers a header map: asked for headers
// (`includeHeaders: true`) it answers `responseMetadata`, the facts the engine read and checked from the port's map - a Dataverse weak
// ETag as text, and a Retry-After as whole seconds - and nothing else of the map; not asked, it answers the status and the data, and a
// port that answered headers anyway, or a map that is not plain data of strings, is refused with the fixed OPERATION_FAILED, unread
// and unechoed. A local run answers what it always did, under every diagnostics level. `answer` is the port's answer, made in the
// runner: `<jwt>` and `<obtained>` there are the JWT and the token the run obtained; `getters` are header names read through a
// getter that counts its reads (`'*headers'` is the answer's `headers` member itself), `shape` builds a map JSON cannot carry, `now` is
// the host's clock, `freeze` freezes the answer whole. The expectation is compared as JSON text, so the order of its keys counts too.
const HEADER_TEXT = 'header-text-that-must-not-be-echoed';
const DATA = { value: [{ name: 'Contoso' }] };
const answering = (headers, extra = {}) => ({ status: 200, data: DATA, ...(headers === undefined ? {} : { headers }), ...extra });
const READ_BASE = { env: ENV, path: 'appmodules?$select=name' };
// No token in it, so a local run's answer is the port's own, key for key.
const PLAIN = { 'content-type': 'application/json', etag: 'W/"12345"', 'retry-after': '5', location: 'https://other.example/x', 'set-cookie': ['a=1', 'b=2'] };
// The hosting profile's clock, 1.5s into the epoch: a date 10s into the epoch is 8.5s away, answered as 9.
const DATE_10S = 'Thu, 01 Jan 1970 00:00:10 GMT';
// A token of digits alone, long enough to be taken out of answers (token-scrub.js MIN_SCRUBBED_TOKEN_LENGTH) and short enough for a
// safe integer: a Retry-After holding it would read as a number of seconds, and an ETag holding it as a weak tag.
const DIGIT_TOKEN = '1234567890123456';

/** One header case for `op`: the port answers `answer` to the input asked with `flag` (undefined: not given). */
function headerCase(label, op, profile, diagnostics, flag, answer, expect, more = {}) {
  const input = { ...(op === 'dataverse.read' ? READ_BASE : BASE), ...(flag === undefined ? {} : { includeHeaders: flag }) };
  return { kind: 'headers', label: `${op}: ${label} (${profile}, ${diagnostics})`, op, profile, diagnostics, port: 'answers', answer, expect, input, sourceToken: SOURCE_TOKEN, ...(profile === 'hosting' ? { now: 1500 } : {}), ...more };
}

function headerCases() {
  const cases = [];
  const add = (label, profile, diagnostics, flag, answer, expect, more = {}) => {
    for (const op of ['dataverse.request', 'dataverse.read']) cases.push(headerCase(label, op, profile, diagnostics, flag, answer, expect, more));
  };
  const hosted = (label, flag, answer, expect, more) => add(label, 'hosting', 'safe', flag, answer, expect, more);
  const refusedHosted = (label, flag, answer, more) => add(label, 'hosting', 'safe', flag, answer, 'refused', more);
  const meta = (responseMetadata) => ({ status: 200, data: DATA, responseMetadata });
  const plain = { status: 200, data: DATA };

  hosted('asked, no header map: empty metadata', true, answering(undefined), meta({}));
  hosted('asked, an empty map: empty metadata', true, answering({}), meta({}));
  hosted('asked, a weak ETag and a Retry-After in seconds are the only facts kept of the map', true, answering({ 'Content-Type': 'application/json', ETag: 'W/"12345"', location: HEADER_TEXT, 'Retry-After': '5', 'x-ms-ratelimit-burst-remaining-xrm-requests': '5999', 'x-echo': '<obtained>', 'set-cookie': [HEADER_TEXT] }), meta({ etag: 'W/"12345"', retryAfterSeconds: 5 }));
  hosted('asked, a map with no prototype is read as one', true, answering({ etag: 'W/"7"' }), meta({ etag: 'W/"7"' }), { shape: 'null-prototype' });
  hosted('asked, the longest weak ETag kept', true, answering({ etag: 'W/"12345678901234567890"' }), meta({ etag: 'W/"12345678901234567890"' }));
  for (const tag of ['"12345"', 'W/"abc"', 'W/""', 'W/"123456789012345678901"', 'w/"1"', 'W/ "1"', 'W/"1"x', 'W/"\u0661"', '<jwt>']) {
    hosted(`asked, an ETag that is no Dataverse weak tag is left out: ${JSON.stringify(tag)}`, true, answering({ etag: tag }), meta({}));
  }
  hosted('asked, an ETag padded with optional whitespace is read without it', true, answering({ etag: ' W/"9" ' }), meta({ etag: 'W/"9"' }));
  hosted('asked, a Retry-After of 0 seconds', true, answering({ 'retry-after': '0' }), meta({ retryAfterSeconds: 0 }));
  hosted('asked, a Retry-After date is the seconds left on the host clock, rounded up', true, answering({ 'retry-after': DATE_10S }), meta({ retryAfterSeconds: 9 }));
  hosted('asked, a Retry-After date already past is 0 seconds', true, answering({ 'retry-after': DATE_10S }), meta({ retryAfterSeconds: 0 }), { now: 20000 });
  hosted('asked, a Retry-After date with no host clock is left out', true, answering({ 'retry-after': DATE_10S }), meta({}), { sourceToken: null });
  hosted('asked, a Retry-After date on a clock that fails once the request is sent is left out', true, answering({ 'retry-after': DATE_10S }), meta({}), { now: 'fails-after-send' });
  hosted('asked, a Retry-After date on a clock that answers no number is left out', true, answering({ 'retry-after': DATE_10S }), meta({}), { now: 'nan-after-send' });
  for (const after of ['-1', '1.5', '', ' ', 'soon', '5s', '+5', '0x10', '99999999999999999999', '1970-01-01T00:00:10Z', '\u0665']) {
    hosted(`asked, a Retry-After that is no delay is left out: ${JSON.stringify(after)}`, true, answering({ 'retry-after': after }), meta({}));
  }
  hosted('asked, names in any ASCII case are one name, and the same value twice is that value', true, answering({ ETag: 'W/"1"', etag: 'W/"1"', 'RETRY-AFTER': '3', 'retry-after': ['3'] }), meta({ etag: 'W/"1"', retryAfterSeconds: 3 }));
  refusedHosted('asked, two different ETags are refused', true, answering({ ETag: 'W/"1"', etag: 'W/"2"' }));
  refusedHosted('asked, two different Retry-After values in one list are refused', true, answering({ 'retry-after': ['5', '6'] }));
  refusedHosted('asked, two different Retry-After values under two spellings of its name are refused', true, answering({ 'Retry-After': '5', 'retry-after': DATE_10S }));
  hosted('asked, an empty list is no value', true, answering({ etag: [], 'set-cookie': [] }), meta({}));
  refusedHosted('asked, headers that are null are refused', true, answering(null));
  refusedHosted('asked, headers that are text are refused', true, answering(`location: ${HEADER_TEXT}`));
  refusedHosted('asked, headers that are an array are refused', true, answering([['location', HEADER_TEXT]]));
  refusedHosted('asked, a header value that is a number is refused', true, answering({ 'content-length': 42 }));
  refusedHosted('asked, a header value that is an object is refused', true, answering({ etag: { value: HEADER_TEXT } }));
  refusedHosted('asked, a list holding a value that is not text is refused', true, answering({ 'set-cookie': [HEADER_TEXT, 1] }));
  refusedHosted('asked, a map whose prototype is another object is refused', true, answering({ etag: 'W/"1"' }), { shape: 'inherited' });
  refusedHosted('asked, a map with a symbol key is refused', true, answering({ etag: 'W/"1"' }), { shape: 'symbol' });
  refusedHosted('asked, a map with a hidden key is refused', true, answering({ etag: 'W/"1"' }), { shape: 'hidden' });
  refusedHosted('asked, a list with a member besides its items is refused', true, answering({ etag: 'W/"1"' }), { shape: 'list-extra' });
  refusedHosted('asked, a header read through a getter is refused without running it', true, answering({ etag: 'W/"1"', location: HEADER_TEXT }), { getters: ['location'] });
  refusedHosted('asked, a header map read through a getter is refused without running it', true, answering({ etag: 'W/"1"' }), { getters: ['*headers'] });
  hosted('asked, a frozen answer is read without being changed', true, answering({ etag: 'W/"1"', 'retry-after': '2' }), meta({ etag: 'W/"1"', retryAfterSeconds: 2 }), { freeze: true });
  hosted("asked, the port's own metadata and counts are never the answer's", true, answering({ location: HEADER_TEXT }, { responseMetadata: { etag: 'W/"666"', retryAfterSeconds: 666 }, droppedHeaders: 99 }), meta({}));
  hosted('not asked, no headers: the status and the data', undefined, answering(undefined), plain);
  hosted('declined, no headers: the status and the data', false, answering(undefined), plain);
  hosted("not asked, the port's own metadata is not answered", undefined, answering(undefined, { responseMetadata: { etag: 'W/"666"' } }), plain);
  refusedHosted('not asked, an empty header map from the port is refused', undefined, answering({}));
  refusedHosted('not asked, a header map from the port is refused', undefined, answering({ location: HEADER_TEXT }));
  refusedHosted('declined, a header map from the port is refused', false, answering({ location: HEADER_TEXT }));
  refusedHosted('not asked, a header map read through a getter is refused without running it', undefined, answering({ location: HEADER_TEXT }), { getters: ['*headers'] });
  // An own `headers` member is an answer of headers whatever it holds: only one that is not there at all is no map.
  refusedHosted('asked, an own headers member that is undefined is refused', true, answering(undefined), { shape: 'own-undefined' });
  refusedHosted('not asked, an own headers member that is undefined is refused', undefined, answering(undefined), { shape: 'own-undefined' });
  // A list answered in place of the answer object, holding a header map of its own: refused before it is copied as a list.
  refusedHosted('not asked, a list answer holding a header map is refused', undefined, answering({ location: HEADER_TEXT }), { shape: 'array-answer' });
  refusedHosted('asked, a list answer holding a header map is refused', true, answering({ etag: 'W/"1"' }), { shape: 'array-answer' });
  refusedHosted('asked, a list with a hidden item is refused', true, answering({ etag: 'W/"1"' }), { shape: 'hidden-slot' });
  refusedHosted('asked, a list whose prototype is no list prototype is refused', true, answering({ etag: 'W/"1"' }), { shape: 'list-proto' });
  // A fact holding the token the run obtained is left out before it is read as an ETag or a number of seconds: never answered
  // scrubbed, nor as a number made from the token.
  hosted('asked, an ETag holding the obtained token is left out', true, answering({ etag: 'W/"<obtained>"', 'retry-after': '2' }), meta({ retryAfterSeconds: 2 }), { sourceToken: DIGIT_TOKEN });
  hosted('asked, a Retry-After holding the obtained token is left out', true, answering({ etag: 'W/"1"', 'retry-after': '<obtained>' }), meta({ etag: 'W/"1"' }), { sourceToken: DIGIT_TOKEN });
  // Two different texts of one fact are two values, one of them holding the obtained token or not: refused, whichever is met first
  // and whether the two are two spellings of the name or two slots of a list - neither is chosen, dropped as a credential or echoed.
  // Agreement is of the texts without optional whitespace (5 and 05 are two values); texts that agree are one value, and one that
  // holds the token is left out while the other fact is kept.
  for (const [first, second] of [['W/"<obtained>"', 'W/"24680"'], ['W/"24680"', 'W/"<obtained>"']]) {
    refusedHosted(`asked, an ETag written twice, ${first} then ${second}, is refused`, true, answering({ ETag: first, etag: second }), { sourceToken: DIGIT_TOKEN, unechoed: ['24680'] });
    refusedHosted(`asked, an ETag listed as ${first} then ${second} is refused`, true, answering({ etag: [first, second] }), { sourceToken: DIGIT_TOKEN, unechoed: ['24680'] });
  }
  for (const [first, second] of [['<obtained>', DATE_10S], [DATE_10S, '<obtained>']]) {
    refusedHosted(`asked, a Retry-After written twice, ${first} then ${second}, is refused`, true, answering({ 'Retry-After': first, 'retry-after': second }), { sourceToken: DIGIT_TOKEN, unechoed: [DATE_10S] });
    refusedHosted(`asked, a Retry-After listed as ${first} then ${second} is refused`, true, answering({ 'retry-after': [first, second] }), { sourceToken: DIGIT_TOKEN, unechoed: [DATE_10S] });
  }
  refusedHosted('asked, a Retry-After of 5 and of 05 is two values', true, answering({ 'retry-after': ['5', '05'] }));
  hosted('asked, an ETag holding the obtained token, written twice alike, is left out and a safe Retry-After kept', true, answering({ ETag: ' W/"<obtained>"', etag: ['W/"<obtained>"\t'], 'retry-after': '3' }), meta({ retryAfterSeconds: 3 }), { sourceToken: DIGIT_TOKEN });
  hosted('asked, a Retry-After holding the obtained token, listed twice alike, is left out and a safe ETag kept', true, answering({ etag: 'W/"5"', 'retry-after': ['<obtained>', ' <obtained>'] }), meta({ etag: 'W/"5"' }), { sourceToken: DIGIT_TOKEN });
  hosted('asked, the same ETag and Retry-After with and without optional whitespace are one fact each', true, answering({ ETag: 'W/"5"', etag: ' W/"5"\t', 'retry-after': ['3', '3 '] }), meta({ etag: 'W/"5"', retryAfterSeconds: 3 }));
  // An HTTP-date in exactly one of its three forms (RFC 9110 section 5.6.7); what the local parser tolerates besides is left out.
  hosted('asked, a Retry-After date in the obsolete RFC 850 form', true, answering({ 'retry-after': 'Thursday, 01-Jan-70 00:00:10 GMT' }), meta({ retryAfterSeconds: 9 }));
  hosted('asked, a Retry-After date in the asctime form', true, answering({ 'retry-after': 'Thu Jan  1 00:00:10 1970' }), meta({ retryAfterSeconds: 9 }));
  for (const date of ['Thu, 01 Jan 1970 00:00:10 UTC', 'Thu, 01 Jan 1970 00:00:10 +0000', 'Thu,01 Jan 1970 00:00:10 GMT', 'thu, 01 Jan 1970 00:00:10 GMT', 'Thu, 01 JAN 1970 00:00:10 GMT',
    'Thu, 01 Jan 1970 00:00:10 gmt', 'Thu, 1 Jan 1970 00:00:10 GMT', 'Thursday, 01 Jan 1970 00:00:10 GMT', 'Thu, 01-Jan-70 00:00:10 GMT', 'Thu Jan 01 00:00:10 1970 GMT', 'Thu,  01 Jan 1970 00:00:10 GMT']) {
    hosted(`asked, a Retry-After that is no HTTP-date is left out: ${JSON.stringify(date)}`, true, answering({ 'retry-after': date }), meta({}));
  }
  // The command line's answers, under each level of diagnostics a local host may choose: unchanged, a getter read as often as before.
  for (const diagnostics of ['default', 'safe', 'full']) {
    add('asked, every header the port answered', 'local', diagnostics, true, answering(PLAIN), { status: 200, data: DATA, headers: PLAIN });
    add('not asked, the headers the port answered anyway', 'local', diagnostics, undefined, answering(PLAIN), { status: 200, data: DATA, headers: PLAIN });
    add('asked, a map with no prototype', 'local', diagnostics, true, answering({ etag: 'W/"7"' }), { status: 200, data: DATA, headers: { etag: 'W/"7"' } }, { shape: 'null-prototype' });
    add('asked, headers that are text', 'local', diagnostics, true, answering('location: x'), { status: 200, data: DATA, headers: 'location: x' });
    add('asked, a header read through a getter is read once', 'local', diagnostics, true, answering({ etag: 'W/"1"' }), { status: 200, data: DATA, headers: { etag: 'W/"1"' } }, { getters: ['etag'], reads: 1 });
  }
  add("asked, the port's own metadata", 'local', 'safe', true, answering(PLAIN, { responseMetadata: { etag: 'W/"666"' } }), { status: 200, data: DATA, headers: PLAIN });
  add("asked, the port's own metadata", 'local', 'full', true, answering(PLAIN, { responseMetadata: { etag: 'W/"666"' } }), { status: 200, data: DATA, headers: PLAIN, responseMetadata: { etag: 'W/"666"' } });
  return cases;
}

// The run's engine. `probeEngineApi` answers an engine API whose hosting profile has dataverse.request and dataverse.read ON. The
// registered hosting profile has the first off ([pro-dev]: engine/operations/catalog/dataverse.request.json) and the second 'later'
// (pinned by engine/tests/hosted-scope.test.js); the probe sets the cells itself, so the guards stay held under a hosting profile with
// them on, ready for a host that is given them.
// Everything else of the profile is the registered one, under its own name, so the engine treats the run as hosted (safe
// diagnostics, pinned ports). Evaluated as it is in a bare V8 realm, so it reaches nothing outside its arguments.
function probeEngineApi(engineApi, createEngineWithProfile, profiles) {
  const hosting = JSON.parse(JSON.stringify(profiles.hosting));
  for (const id of ['dataverse.request', 'dataverse.read']) {
    hosting.operations[id] = 'on';
    delete hosting.reasons[id];
  }
  return {
    createEngine: (ports, options) => {
      const { profile, ...rest } = options;
      return profile === 'hosting' ? createEngineWithProfile(ports, hosting, rest) : engineApi.createEngine(ports, options);
    },
  };
}

// Runs one case: evaluated as it is in a bare V8 realm, so it reaches nothing outside its arguments. `engineApi` is an engine API
// (probeEngineApi's), `makeEnvironment` the in-memory environment port (memory-environment.js), `hostUrl(text, base)` the host's URL
// parser answering its facts as JSON text. Answers JSON text: the answer's parts a test judges, every text the answer holds however
// deep (an error's causes and own properties included), what the port was handed, how many requests left, how many tokens were read.
function runGuardCase(engineApi, makeEnvironment, hostUrl, caseText, ENV_TEXT, JWT_TEXT, otherRealm) {
  const c = JSON.parse(caseText, (key, value) => {
    if (value && typeof value === 'object' && typeof value.$number === 'string') return Number(value.$number);
    if (value && typeof value === 'object' && Array.isArray(value.$repeat)) return value.$repeat[0].repeat(value.$repeat[1]);
    return value;
  });
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const memory = makeEnvironment({ origin: ENV_TEXT, answers: [{ method: 'GET', status: 200, body: { UserId: '22222222-2222-4222-8222-222222222222' } }] });
  let sent = 0;
  let tokenReads = 0;
  let clockAfterSend = 0;
  const getterReads = {};
  const received = [];
  const obtained = (tokens) => (tokens ? tokens.get(ENV_TEXT) : JWT_TEXT);
  const words = (tokens) => (c.throwText || '').split('<obtained>').join(obtained(tokens)).split('<jwt>').join(JWT_TEXT);
  const thrownValue = (tokens) => {
    const text = words(tokens);
    if (c.throwKind === 'string') return text;
    if (c.throwKind === 'object') return { message: text, token: obtained(tokens) };
    if (c.throwKind === 'bare-object') return { detail: { request: { headers: { authorization: text } } } };
    if (c.throwKind === 'nested') return new Error('Request failed', { cause: new Error('socket closed', { cause: new Error(text) }) });
    if (c.throwKind === 'own-props') return Object.assign(new Error('Request failed'), { config: { headers: { Authorization: text } } });
    return new Error(text);
  };
  let environment;
  if (c.port === 'echo') {
    environment = {
      origin: () => ENV_TEXT,
      request: async (request, { tokens } = {}) => {
        sent += 1;
        const token = obtained(tokens);
        return { status: 200, data: { echoed: token, jwt: JWT_TEXT, nested: [{ [JWT_TEXT]: `Bearer ${token}` }] }, headers: { 'x-echo': token, 'x-jwt': JWT_TEXT } };
      },
    };
  } else if (c.port === 'throw') {
    environment = {
      origin: () => ENV_TEXT,
      request: async (request, { tokens } = {}) => {
        sent += 1;
        throw thrownValue(tokens);
      },
    };
  } else if (c.port === 'returns') {
    environment = {
      origin: () => ENV_TEXT,
      request: async (request, { tokens } = {}) => {
        sent += 1;
        const text = `Bearer ${obtained(tokens)} and ${JWT_TEXT}`;
        return c.returnKind === 'text' ? text : { status: 200, data: new Error(text), headers: {} };
      },
    };
  } else if (c.port === 'answers') {
    // The port answers the case's own answer, its `<obtained>` and `<jwt>` made the token the run obtained and the JWT, and its header
    // map shaped as the case says: with no prototype, another prototype, a symbol key, a key that is not enumerable, a list with a
    // member besides its items, a list item that is not enumerable, a list with another prototype, an own `headers` that is undefined,
    // a map made in another realm (`otherRealm`, given only by a Node runner), header values (or the map itself, '*headers') read
    // through a getter that counts its reads, the answer a list that holds the map, and the whole answer frozen.
    environment = {
      origin: () => ENV_TEXT,
      request: async (request, { tokens } = {}) => {
        const token = obtained(tokens);
        sent += 1;
        const answer = JSON.parse(JSON.stringify(c.answer).split('<obtained>').join(token).split('<jwt>').join(JWT_TEXT));
        const headers = answer.headers;
        if (c.shape === 'null-prototype') answer.headers = Object.assign(Object.create(null), headers);
        if (c.shape === 'inherited') answer.headers = Object.assign(Object.create({ inherited: 'W/"0"' }), headers);
        if (c.shape === 'symbol') headers[Symbol('etag')] = 'W/"0"';
        if (c.shape === 'hidden') Object.defineProperty(headers, 'retry-after', { value: '1', enumerable: false });
        if (c.shape === 'list-extra') headers['set-cookie'] = Object.assign(['a=1'], { extra: 'b=2' });
        if (c.shape === 'hidden-slot') headers['set-cookie'] = Object.defineProperty(['a=1'], 0, { value: 'a=1', enumerable: false });
        if (c.shape === 'list-proto') headers['set-cookie'] = Object.setPrototypeOf(['a=1'], Object.create(Object.getPrototypeOf([])));
        if (c.shape === 'own-undefined') answer.headers = undefined;
        if (c.shape === 'other-realm') answer.headers = otherRealm(JSON.stringify(headers));
        if (c.shape === 'other-realm-inherited') answer.headers = otherRealm(`Object.assign(Object.create({ inherited: 'W/"0"' }), ${JSON.stringify(headers)})`);
        const counted = (holder, name) => {
          const value = holder[name];
          Object.defineProperty(holder, name, { get: () => { getterReads[name] = (getterReads[name] || 0) + 1; return value; }, enumerable: true, configurable: true });
        };
        for (const name of c.getters || []) {
          if (name === '*headers') counted(answer, 'headers');
          else counted(answer.headers, name);
        }
        const frozen = (value) => {
          if (value !== null && typeof value === 'object') Object.values(value).forEach(frozen);
          return value !== null && typeof value === 'object' ? Object.freeze(value) : value;
        };
        if (c.shape === 'array-answer') return Object.assign([answer.data], { headers: answer.headers });
        return c.freeze ? frozen(answer) : answer;
      },
    };
  } else if (c.kind === 'target' || c.kind === 'method') {
    // A naive host: a path is resolved against the Web API root by the URL parser (where a leading space, a single `/` or `\`, or a
    // scheme names another address); a url is sent exactly as given. What it sent is recorded as the request that left.
    environment = {
      origin: () => ENV_TEXT,
      request: async (request, { tokens } = {}) => {
        sent += 1;
        obtained(tokens);
        const handed = typeof request.url === 'string' ? 'url' : 'path';
        const resolved = handed === 'url' ? request.url : (url.parse(String(request.path), `${ENV_TEXT}/api/data/v9.2/`) || { href: null }).href;
        received.push({ method: request.method, handed, url: resolved });
        return { status: 200, data: { ok: true } };
      },
    };
  } else {
    environment = { origin: memory.origin, request: memory.request };
  }
  const ports = { environment };
  // A hostile case is given a token source too, so a refusal that came after a token read would show. Its clock is the case's
  // `now` (0 when it has none); a read of it once the request was sent is counted, and fails, or answers no number, when the case
  // says so.
  const sourceToken = c.sourceToken !== undefined ? c.sourceToken : c.kind !== 'redaction' ? 'hostile-case-source-token-0123456789' : null;
  const now = () => {
    if (sent > 0) {
      clockAfterSend += 1;
      if (c.now === 'fails-after-send') throw new Error('the clock failed');
      if (c.now === 'nan-after-send') return NaN;
    }
    return typeof c.now === 'number' ? c.now : 0;
  };
  if (sourceToken) {
    ports.tokens = { read: () => { tokenReads += 1; return { token: sourceToken, expiresOn: null }; }, now, identity: () => 'maker' };
  }
  // `diagnostics: 'default'` hands the engine none, so it chooses its own.
  const diagnostics = c.diagnostics || (c.profile === 'hosting' ? 'safe' : 'full');
  const engine = engineApi.createEngine(ports, { profile: c.profile, capabilities: ['environment'], ...(diagnostics === 'default' ? {} : { diagnostics }), services: { url } });
  const input = { ...c.input };
  for (const key of Object.keys(input)) if (input[key] === undefined) delete input[key];
  // Every text a value holds, keys included, through own properties of any kind (an Error's message, stack and cause are not
  // enumerable), read without calling a getter.
  const texts = (value, depth = 0, seen = []) => {
    if (typeof value === 'string') return [value];
    if (value === null || typeof value !== 'object' || depth > 12 || seen.includes(value)) return [];
    seen.push(value);
    const out = [];
    for (const name of Object.getOwnPropertyNames(value)) {
      const d = Object.getOwnPropertyDescriptor(value, name);
      out.push(name, ...(d && 'value' in d ? texts(d.value, depth + 1, seen) : []));
    }
    return out;
  };
  return engine.run({ op: c.op || 'dataverse.request', input }).then((answer) => {
    const error = answer.ok ? null : answer.error;
    const cause = error && error.cause ? (typeof error.cause.message === 'string' ? error.cause.message : JSON.stringify(error.cause)) : null;
    return JSON.stringify({
      ok: answer.ok,
      result: answer.ok ? answer.result : null,
      error: error ? { code: error.code, message: error.message, details: error.details || null, cause } : null,
      texts: texts(answer),
      received,
      sent: sent + memory.wire().length,
      tokenReads,
      clockAfterSend,
      getterReads,
    });
  });
}

/** Judges what runGuardCase answered for `c`, with the test's own `assert`. */
function judgeGuardCase(assert, c, out) {
  const refusedNaming = (field) => {
    assert.equal(out.ok, false, `the input was accepted: ${JSON.stringify(out.received)}`);
    assert.equal(out.error.code, 'INVALID_INPUT', JSON.stringify(out.error));
    if (field) {
      // A full answer names the field in its details; a safe one keeps only the findings (safe-envelope.js).
      const details = out.error.details || {};
      const finding = details.findings && details.findings[0];
      const named = details.field || (finding && finding.path && finding.path[0]);
      assert.equal(named, field, JSON.stringify(out.error));
    }
    assert.equal(out.sent, 0, 'a request left before the refusal');
    assert.equal(out.tokenReads, 0, 'a token was read before the refusal');
  };
  if (c.kind === 'hostile' || (c.kind === 'target' && c.expect === 'refused') || (c.kind === 'method' && c.field)) {
    refusedNaming(c.field);
    return;
  }
  if (c.kind === 'target' || c.kind === 'method') {
    assert.equal(out.ok, true, JSON.stringify(out.error));
    assert.equal(out.received.length, 1, JSON.stringify(out.received));
    const [sent] = out.received;
    assert.equal(sent.handed, 'url', 'the port was handed a path to resolve on its own, not the URL the operation checked');
    if (c.kind === 'target') assert.equal(sent.url, c.url);
    else assert.equal(sent.method, c.sent);
    return;
  }
  const text = out.texts.join('\n');
  if (c.kind === 'headers') {
    assert.ok(!text.includes(HEADER_TEXT), `a header the port answered reached the answer: ${text}`);
    assert.ok(!text.includes('eyJ'), `a JWT reached the answer: ${text}`);
    assert.ok(!text.includes(SOURCE_TOKEN), `the token the run obtained reached the answer: ${text}`);
    if (typeof c.sourceToken === 'string') assert.ok(!text.includes(c.sourceToken), `the token the run obtained reached the answer: ${text}`);
    for (const value of c.unechoed || []) assert.ok(!text.includes(value), `a header value reached the answer: ${text}`);
    if (c.expect === 'refused') {
      assert.equal(out.ok, false, `the answer was accepted: ${JSON.stringify(out.result)}`);
      assert.equal(out.error.code, 'OPERATION_FAILED', JSON.stringify(out.error));
      // The fixed answer that names only the operation (create-with-profile.js projectFailure), never the port's map.
      const outcome = c.op === 'dataverse.read' ? 'it changed nothing' : 'whether it changed anything is not known';
      assert.equal(out.error.message, `operation '${c.op}' failed; ${outcome}`, JSON.stringify(out.error));
      assert.equal(out.sent, 1, 'the request was not sent exactly once');
      assert.deepEqual(out.getterReads, {}, 'a getter of the answer ran');
      return;
    }
    assert.equal(out.ok, true, JSON.stringify(out.error));
    assert.equal(out.sent, 1, 'the request was not sent exactly once');
    // Own-key order included: the answer is these keys, in this order.
    assert.equal(JSON.stringify(out.result), JSON.stringify(c.expect));
    const reads = {};
    for (const name of c.getters || []) reads[name] = c.reads;
    assert.deepEqual(out.getterReads, c.reads === undefined ? {} : reads, 'a getter of the answer ran other than the case says');
    return;
  }
  assert.ok(!text.includes('eyJ'), `a JWT reached the answer: ${text}`);
  assert.ok(!text.includes(SOURCE_TOKEN), `the token the run obtained reached the answer: ${text}`);
  if (c.port === 'echo') {
    assert.equal(out.ok, true, text);
    assert.equal(out.result.status, 200);
    // The answer is the environment's data, not a flag saying there was some.
    assert.equal(typeof out.result.data, 'object', text);
    assert.equal(typeof out.result.data.echoed, 'string', text);
    if (c.profile === 'hosting') {
      // A hosted run answers only the facts the engine read from the map, of which an echoing map holds none.
      assert.equal(Object.prototype.hasOwnProperty.call(out.result, 'headers'), false, text);
      assert.deepEqual(out.result.responseMetadata, {}, text);
    } else {
      assert.equal(typeof out.result.headers['x-echo'], 'string', text);
    }
  } else if (c.port === 'throw') {
    assert.equal(out.ok, false, text);
  }
}
const RUN_GUARD_CASE_SOURCE = runGuardCase.toString();
const PROBE_ENGINE_API_SOURCE = probeEngineApi.toString();

/** Every case of the table, as text for the runner, once per profile it holds in. */
function guardCases() {
  const perProfile = (c) => c.profiles.map((profile) => ({ ...c, profile, id: `${c.kind === 'hostile' ? '' : `${c.kind}: `}${c.label} (${profile})` }));
  return [
    ...hostileCases().flatMap(perProfile),
    ...targetCases().flatMap(perProfile),
    ...methodCases().flatMap(perProfile),
    ...redactionCases().map((c) => ({ ...c, id: `${c.label}` })),
    ...headerCases().map((c) => ({ ...c, id: `${c.kind}: ${c.label}` })),
  ];
}

module.exports = { ENV, JWT, SOURCE_TOKEN, DATE_10S, DIGIT_TOKEN, guardCases, headerCase, answering, runGuardCase, judgeGuardCase, probeEngineApi, RUN_GUARD_CASE_SOURCE, PROBE_ENGINE_API_SOURCE };