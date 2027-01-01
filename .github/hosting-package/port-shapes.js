'use strict';
// How a host implements the ports a hosted run is handed: the shape of each port, of what the engine calls it with and of what it answers,
// as definitions of the wire schema (engine-schema.js puts them under `$defs`).
//
// The engine checks its ports by code (engine/ports/*.js) and not by a table, so these are spelled out here, with every closed list and
// limit taken from the module that owns it. What holds them to the engine is the test (evals/model-apps/suite/scripts/tests/hosts/
// hosting-package-ports.test.js): it changes a right value of each in every way it can and asks the engine's own checker and this
// schema about it, and it runs a whole plan over a host of each kind and holds what crossed to them.
//
// JSON Schema has no word for a function or for bytes, so two keywords of our own say it. A validator that does not know them passes over
// them:
//   x-method      { takes: [...], answers, async }   the member is a function; `async` when it answers a promise
//   x-javascript  the member is no JSON value: a 'Uint8Array', a 'function', or an 'object' for the SDK as it was evaluated

const path = require('node:path');

const ENGINE = path.join(__dirname, '..', '..', 'plugins', 'model-apps', 'engine');
const engine = (file) => require(path.join(ENGINE, ...file.split('/')));

const HTTP = engine('ports/http.js');
const { BOUND_READ_MEMBERS } = engine('ports/http-signed.js');
const { ISSUANCE_MEMBERS, ATTESTATION_MEMBERS, MAX_ISSUANCE_TEXT } = engine('ports/credentials.js');
const { SLEEP_OUTCOMES } = engine('ports/clock.js');

const closed = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
// A port is an object of the host's own: the engine takes the members it knows and passes over the rest. `never`: those it refuses.
const port = (properties, required = Object.keys(properties), never = []) => ({ type: 'object', properties: { ...properties, ...Object.fromEntries(never.map((name) => [name, false])) }, required });
const ref = (name) => ({ $ref: `#/$defs/${name}` });
const text = { type: 'string', minLength: 1 };
const count = { type: 'integer', minimum: 0 };
const time = { type: 'number', description: 'epoch milliseconds, by the now() of the clock port' };
const bytes = { 'x-javascript': 'Uint8Array' };
const method = (description, takes, answers, async = false) => ({ description, 'x-method': { takes, answers, async } });
const GUID = '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
const line = { type: 'string', pattern: '^[^\\r\\n\\u0000]*$' };
const NAME = "[!#$%&'*+.^_`|~0-9a-z-]";

const { maxHeaders, maxHeaderValues, minStatus, maxStatus } = HTTP.HOSTED_ANSWER_LIMITS;
const answerHeaders = {
  type: 'object', description: 'each name once, in lower case, with its values apart, as they arrived', maxProperties: maxHeaders,
  propertyNames: { pattern: `^${NAME}+$` }, additionalProperties: { type: 'array', minItems: 1, maxItems: maxHeaderValues, items: line },
};
const status = { type: 'integer', minimum: minStatus, maximum: maxStatus };
const dispatched = { enum: HTTP.HTTP_CAUSES.filter((cause) => !HTTP.NOT_SENT_ONLY_CAUSES.includes(cause)) };

// What `send` resolves with. `signed`: what a host that signs adds to every answer to a request that may have left.
function outcome(signed) {
  const more = signed ? { attestation: ref('http.attestation') } : {};
  const need = Object.keys(more);
  return { oneOf: [
    closed({ kind: { const: 'not-sent' }, cause: { enum: [...HTTP.HTTP_CAUSES] } }),
    closed({ kind: { const: 'no-answer' }, cause: dispatched, phase: { const: 'before-headers' }, ...more }),
    closed({ kind: { const: 'no-answer' }, cause: dispatched, phase: { const: 'during-body' }, status, headers: answerHeaders, ...more }, ['kind', 'cause', 'phase', ...need]),
    closed({ kind: { const: 'reply' }, status, headers: answerHeaders, body: bytes, ...more }),
  ] };
}

const opaque = { type: 'string', minLength: 1, maxLength: MAX_ISSUANCE_TEXT, pattern: '^[^\\u0000-\\u001f\\u007f]+$' };
const named = (members) => closed(Object.fromEntries(members.map((name) => [name, opaque])));
const URL_LIMIT = { type: 'string', minLength: 1, maxLength: HTTP.HOSTED_REQUEST_LIMITS.maxUrlLength };
const idleMs = { type: 'number', exclusiveMinimum: 0, description: 'milliseconds without progress; only for a port that declares idleTimeout' };
const audiences = { type: 'array', maxItems: 16, uniqueItems: true, items: text, contains: { const: 'dataverse' }, description: 'the audiences this port has a list of allowed origins for' };
// Who the host would sign in as: a name that is only compared, or null for nobody.
const who = { type: ['string', 'null'], minLength: 1 };
const idleTimeout = { type: 'boolean', description: 'whether the port honours idleMs; absent is false' };

const DEFINITIONS = {
  'port.cancel': port({
    isCancelled: method('whether the run is cancelled', [], { type: 'boolean' }),
    subscribe: method('calls the function once when the run is cancelled, at once when it already is; answers the function that unsubscribes', [{ 'x-javascript': 'function' }], { 'x-javascript': 'function' }),
  }),
  'port.clock': port({
    now: method('epoch milliseconds', [], { type: 'number' }),
    sleep: method('waits; a cancellation ends the wait itself', [{ type: 'number' }, closed({ cancel: ref('port.cancel') })], ref('clock.slept'), true),
  }),
  'clock.slept': closed({ kind: { enum: [...SLEEP_OUTCOMES] } }),
  'port.entropy': port({
    uuid: method('a random id', [], ref('entropy.uuid')),
    bytes: method('exactly that many random bytes', [count], bytes),
  }),
  'entropy.uuid': { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' },
  'port.url': port({
    parse: method('the facts of a URL (engine/support/url-facts.js), or null where the URL Standard says parsing fails. The engine brings one: createEngineUrl()', [{ type: 'string' }, { type: 'string', description: 'optional: the base' }], { type: ['object', 'null'] }),
  }),
  'port.sdk': port({
    core: { description: 'the SDK file of this package, evaluated in the realm of the engine', 'x-javascript': 'object' },
    attestation: closed({ sha256: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'of the bytes that were evaluated' }, byteLength: { type: 'integer', minimum: 1 } }),
  }),
  'port.http': { oneOf: [ref('port.http.engine'), ref('port.http.host')] },
  'port.http.engine': {
    description: 'The engine signs: it reads a token from `tokens` and sets the one authorization header.',
    ...port({ credentials: { const: 'engine' }, audiences, idleTimeout, tokens: ref('port.tokens'), send: method('one attempt at one request; never rejects', [ref('http.call')], ref('http.outcome'), true) }, ['credentials', 'audiences', 'tokens', 'send'], ['issuance']),
  },
  'port.http.host': {
    description: 'The host signs reads, for the one credential its `issuance` names. No token reaches JavaScript. Before each attempt it compares the credential it holds with the issuance; another one is not-sent, binding-mismatch.',
    ...port({ credentials: { const: 'host' }, audiences, idleTimeout, issuance: ref('http.issuance'), send: method('one attempt at one read; never rejects', [ref('http.signedRead')], ref('http.signedOutcome'), true) }, ['credentials', 'audiences', 'issuance', 'send'], ['tokens']),
  },
  'port.tokens': port({
    identity: method('an opaque name of who signs in now', [], who),
    read: method('a token for a resource, for that identity', [closed({ resource: text, identity: who, fresh: { type: 'boolean' } }, ['resource', 'identity'])], ref('tokens.answer')),
  }),
  'tokens.answer': { oneOf: [
    closed({ token: text, expiresOn: { type: ['number', 'null'], description: 'epoch milliseconds' }, identity: who }, ['token']),
    closed({ token: { const: null }, failure: { type: 'string', pattern: '^[a-z][a-z-]{0,31}$' } }),
  ] },
  'http.call': closed({
    method: { type: 'string', pattern: '^[A-Z]+$' }, url: URL_LIMIT,
    headers: {
      type: 'object', maxProperties: HTTP.HOSTED_REQUEST_LIMITS.maxHeaders, propertyNames: { pattern: `^(?:${NAME}|[A-Z])+$` },
      description: 'in any letter case. A host refuses a cookie, another authorization, an impersonation header and a framing header',
      additionalProperties: { oneOf: [line, { type: 'array', minItems: 1, maxItems: HTTP.HOSTED_REQUEST_LIMITS.maxHeaderValues, items: line }] },
    },
    body: bytes, audience: text, deadlineMs: time, idleMs, maxResponseBytes: count, cancel: ref('port.cancel'),
  }, ['method', 'url', 'headers', 'audience', 'deadlineMs', 'maxResponseBytes', 'cancel']),
  'http.signedRead': closed(Object.fromEntries(BOUND_READ_MEMBERS.map((name) => [name, {
    issuanceId: opaque, method: { const: 'GET' }, url: URL_LIMIT, audience: { const: 'dataverse' }, deadlineMs: time, idleMs, maxResponseBytes: count, cancel: ref('port.cancel'),
    headers: { type: 'array', description: '[name, value] pairs in their order on the wire; never an authorization', items: { type: 'array', minItems: 2, maxItems: 2, items: line } },
  }[name]])), BOUND_READ_MEMBERS.filter((name) => name !== 'idleMs')),
  'http.outcome': outcome(false),
  'http.signedOutcome': outcome(true),
  'http.issuance': { description: 'who the run reads as. It holds no secret', ...named(ISSUANCE_MEMBERS) },
  'http.attestation': { description: 'the credential the host did sign with; another than the issuance ends the run', ...named(ATTESTATION_MEMBERS) },
  selection: {
    description: 'the app the host opened the run for. It is the host that says it, never the caller',
    ...closed({ uniqueName: { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S' }, appId: { type: 'string', pattern: GUID } }, ['uniqueName']),
  },
};

/**
 * What a host hands with one call: `ports`, the names of the ports it needs, and the members of its invocation.
 * A port or a member nobody described here stops the generator: an operation is not published with a port no host could write.
 */
function invocationOf(id, ports, members, selection) {
  const shapes = {
    ports: port(Object.fromEntries(ports.map((name) => {
      if (!DEFINITIONS[`port.${name}`]) throw new Error(`'${id}' needs the port '${name}', which port-shapes.js does not describe yet`);
      return [name, ref(`port.${name}`)];
    })), ports),
    target: { type: 'string', pattern: '^https://[^\\s]+$', description: 'the URL of the one environment the run may talk to' },
    deadlineMs: { ...time, description: `the run's one deadline: ${time.description}` },
    maxResponseBytes: { ...count, description: 'the most one answer of the environment may hold' },
    app: ref('selection'),
  };
  const unknown = members.filter((name) => !shapes[name]);
  if (unknown.length) throw new Error(`'${id}' takes ${unknown.join(', ')} with a call, which port-shapes.js does not describe yet`);
  return port(Object.fromEntries(members.map((name) => [name, shapes[name]])), members.filter((name) => name !== 'app' || selection === 'invocation'));
}

module.exports = { DEFINITIONS, GUID, invocationOf };
