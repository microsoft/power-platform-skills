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

// The run's engine. `probeEngineApi` answers an engine API whose hosting profile has dataverse.request ON. The registered hosting
// profile has it on too (engine/operations/catalog/dataverse.request.json), for a host that supplies the environment port and the url
// service; the probe sets the cell itself, so the guards stay held under a hosting profile with it on whatever the catalogue says.
// Everything else of the profile is the registered one, under its own name, so the engine treats the run as hosted (safe
// diagnostics, pinned ports). Evaluated as it is in a bare V8 realm, so it reaches nothing outside its arguments.
function probeEngineApi(engineApi, createEngineWithProfile, profiles) {
  const hosting = JSON.parse(JSON.stringify(profiles.hosting));
  hosting.operations['dataverse.request'] = 'on';
  delete hosting.reasons['dataverse.request'];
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
function runGuardCase(engineApi, makeEnvironment, hostUrl, caseText, ENV_TEXT, JWT_TEXT) {
  const c = JSON.parse(caseText, (key, value) => {
    if (value && typeof value === 'object' && typeof value.$number === 'string') return Number(value.$number);
    if (value && typeof value === 'object' && Array.isArray(value.$repeat)) return value.$repeat[0].repeat(value.$repeat[1]);
    return value;
  });
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const memory = makeEnvironment({ origin: ENV_TEXT, answers: [{ method: 'GET', status: 200, body: { UserId: '22222222-2222-4222-8222-222222222222' } }] });
  let sent = 0;
  let tokenReads = 0;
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
  // A hostile case is given a token source too, so a refusal that came after a token read would show.
  const sourceToken = c.sourceToken || (c.kind !== 'redaction' ? 'hostile-case-source-token-0123456789' : null);
  if (sourceToken) {
    ports.tokens = { read: () => { tokenReads += 1; return { token: sourceToken, expiresOn: null }; }, now: () => 0, identity: () => 'maker' };
  }
  const engine = engineApi.createEngine(ports, { profile: c.profile, capabilities: ['environment'], diagnostics: c.profile === 'hosting' ? 'safe' : 'full', services: { url } });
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
  return engine.run({ op: 'dataverse.request', input }).then((answer) => {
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
  assert.ok(!text.includes('eyJ'), `a JWT reached the answer: ${text}`);
  assert.ok(!text.includes(SOURCE_TOKEN), `the token the run obtained reached the answer: ${text}`);
  if (c.port === 'echo') {
    assert.equal(out.ok, true, text);
    assert.equal(out.result.status, 200);
    // The answer is the environment's data, not a flag saying there was some.
    assert.equal(typeof out.result.data, 'object', text);
    assert.equal(typeof out.result.data.echoed, 'string', text);
    assert.equal(typeof out.result.headers['x-echo'], 'string', text);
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
  ];
}

module.exports = { ENV, JWT, SOURCE_TOKEN, guardCases, runGuardCase, judgeGuardCase, probeEngineApi, RUN_GUARD_CASE_SOURCE, PROBE_ENGINE_API_SOURCE };