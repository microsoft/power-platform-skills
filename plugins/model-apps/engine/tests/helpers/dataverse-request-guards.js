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
    hostile('a method in lower case, hosted', { method: 'get' }, 'method', ['hosting']),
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
    hostile('userinfo and a host', { path: 'maker:secret@evil.example/api' }, 'path'),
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
    hostile('headers of the caller\'s own', { headers: { Authorization: 'Bearer attacker' } }, null),
    hostile('extra headers of the caller\'s own', { extraHeaders: { Host: 'evil.example' } }, null),
    hostile('includeHeaders that is not a boolean', { includeHeaders: 'yes' }, null),
  ];
}

/** What no token may reach: the answer of a success, the words of a failure — under either profile. */
function redactionCases() {
  const echo = (label, profile) => ({
    kind: 'redaction', label, profile, port: 'echo', input: { ...BASE, includeHeaders: true },
    ...(profile === 'hosting' ? { sourceToken: SOURCE_TOKEN } : {}),
  });
  const thrown = (label, profile, throwText) => ({ kind: 'redaction', label, profile, port: 'throw', throwText, input: BASE, ...(profile === 'hosting' ? { sourceToken: SOURCE_TOKEN } : {}) });
  return [
    echo('a JWT in the data, the headers and a key of a success, local', 'local'),
    echo('the token the run obtained and a JWT in a hosted success, which still answers the data', 'hosting'),
    thrown('a JWT in the words of a failure, local', 'local', `Request failed: rejected Bearer ${JWT}`),
    thrown('the token the run obtained in the words of a hosted failure', 'hosting', 'Request failed: rejected Bearer <obtained> and ' + JWT),
  ];
}

// Runs one case: evaluated as it is in a bare V8 realm, so it reaches nothing outside its arguments. `engineApi` is the engine's
// public API, `makeEnvironment` the in-memory environment port (memory-environment.js), `hostUrl(text, base)` the host's URL parser
// answering its facts as JSON text. Answers JSON text: the answer's parts a test judges, how many requests left, how many tokens were read.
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
  const obtained = (tokens) => (tokens ? tokens.get(ENV_TEXT) : JWT_TEXT);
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
        throw new Error(c.throwText.split('<obtained>').join(obtained(tokens)));
      },
    };
  } else {
    environment = { origin: memory.origin, request: memory.request };
  }
  const ports = { environment };
  // A hostile case is given a token source too, so a refusal that came after a token read would show.
  const sourceToken = c.sourceToken || (c.kind === 'hostile' ? 'hostile-case-source-token-0123456789' : null);
  if (sourceToken) {
    ports.tokens = { read: () => { tokenReads += 1; return { token: sourceToken, expiresOn: null }; }, now: () => 0, identity: () => 'maker' };
  }
  const engine = engineApi.createEngine(ports, { profile: c.profile, capabilities: ['environment'], diagnostics: c.profile === 'hosting' ? 'safe' : 'full', services: { url } });
  const input = { ...c.input };
  for (const key of Object.keys(input)) if (input[key] === undefined) delete input[key];
  return engine.run({ op: 'dataverse.request', input }).then((answer) => {
    const error = answer.ok ? null : answer.error;
    const cause = error && error.cause ? (typeof error.cause.message === 'string' ? error.cause.message : JSON.stringify(error.cause)) : null;
    return JSON.stringify({
      ok: answer.ok,
      result: answer.ok ? answer.result : null,
      error: error ? { code: error.code, message: error.message, details: error.details || null, cause } : null,
      sent: sent + memory.wire().length,
      tokenReads,
    });
  });
}

/** Judges what runGuardCase answered for `c`, with the test's own `assert`. */
function judgeGuardCase(assert, c, out) {
  if (c.kind === 'hostile') {
    assert.equal(out.ok, false, 'the hostile input was accepted');
    assert.equal(out.error.code, 'INVALID_INPUT', JSON.stringify(out.error));
    if (c.field) {
      // A full answer names the field in its details; a safe one keeps only the findings (safe-envelope.js).
      const details = out.error.details || {};
      const finding = details.findings && details.findings[0];
      const named = details.field || (finding && finding.path && finding.path[0]);
      assert.equal(named, c.field, JSON.stringify(out.error));
    }
    assert.equal(out.sent, 0, 'a request left before the refusal');
    assert.equal(out.tokenReads, 0, 'a token was read before the refusal');
    return;
  }
  const text = JSON.stringify(out);
  assert.ok(!text.includes('eyJ'), `a JWT reached the answer: ${text}`);
  assert.ok(!text.includes(SOURCE_TOKEN), `the token the run obtained reached the answer: ${text}`);
  if (c.port === 'echo') {
    assert.equal(out.ok, true, text);
    assert.equal(out.result.status, 200);
    // The answer is the environment's data, not a flag saying there was some.
    assert.equal(typeof out.result.data, 'object', text);
    assert.equal(typeof out.result.data.echoed, 'string', text);
    assert.equal(typeof out.result.headers['x-echo'], 'string', text);
  } else {
    assert.equal(out.ok, false, text);
  }
}
const RUN_GUARD_CASE_SOURCE = runGuardCase.toString();

/** Every case of the table, as text for the runner, once per profile it holds in. */
function guardCases() {
  return [
    ...hostileCases().flatMap((c) => c.profiles.map((profile) => ({ ...c, profile, id: `${c.label} (${profile})` }))),
    ...redactionCases().map((c) => ({ ...c, id: `${c.label}` })),
  ];
}

module.exports = { ENV, JWT, SOURCE_TOKEN, guardCases, runGuardCase, judgeGuardCase, RUN_GUARD_CASE_SOURCE };
