'use strict';
// Credentials: who signs a send, and for whom. The invocation pins a credential BINDING per audience -
// { tenant, subject, generation }, where `generation` names the sign-in, not a token renewal - and every send is made for that
// binding only, never for whoever happens to be signed in when the request leaves.
//
// The http port declares one of two shapes in `http.credentials`:
//   'host'    The host signs each send itself (reads and retries included) for the pinned binding only, and can prove that
//             binding is the authorized one. There is no token port, and no signing credential ever reaches JavaScript. After a
//             401 the engine may make a NEW one-attempt send with `freshCredential: true`, for the same binding; the host never
//             sends again by itself.
//   'engine'  The host hands the engine a `tokens` port, exactly the one engine/tokens.js defines and caches (that module is
//             the definition; this one only checks the shape):
//               identity() -> an opaque string naming who the host would sign in as now, or null;
//               read({ resource, identity }) -> { token, expiresOn?, identity? } | { token: null, failure }
//             both synchronous, because the client that asks for a token asks synchronously. A hosted acquisition proves its pinned
//             binding. A local bridge to a command-line sign-in cannot prove one: it reports the key it reads from each acquired
//             token's own claims (tenant and subject, unverified - the download's, scripts/host/node/engine-node-tokens.js), or, for the
//             dispatcher, the profile key it observes AFTER acquiring. The engine compares that key with its pinned one on every
//             acquisition, before use, and uses it as a cache key for the run only - a comparison key, never an authenticated
//             subject (the service verifies the token).
// Only the trusted signer, or the engine's token adapter, sets the authorization header (http.js forbiddenHeaders).

const { PORT_PROBLEMS, problem, portObject, takeMethod, ownData, isText, nonEmptyText, taking, takingPort } = require('./shape.js');

/**
 * @typedef {{ tenant: string, subject: string, generation: string }} CredentialBinding
 * @typedef {{ identity(): string | null, read(request: { resource: string, identity: string | null }): TokenAnswer }} TokensPort
 * @typedef {{ token: string, expiresOn?: number | null, identity?: string | null } | { token: null, failure: string }} TokenAnswer
 * @typedef {TokensPort & { now(): number }} TokenSource what engine/tokens.js consumes: the tokens port and the invocation clock
 *
 * This implementation's limits: a failure kind is a short lower-case word (a letter, then up to 31 letters or hyphens); the
 * identity and every binding member are opaque non-empty strings, compared exactly, never parsed.
 */

const CREDENTIAL_SHAPES = Object.freeze(['host', 'engine']);

// The kinds of failure a token read names, short words of the host's own (engine/tokens.js words its error from them).
const FAILURE_KIND = /^[a-z][a-z-]{0,31}$/;

/**
 * Take a `tokens` port: `identity` and `read`, each read once and bound. Calls nothing.
 * @param {unknown} port
 * @param {string} [at]
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<TokensPort> | null }>}
 */
function takeTokens(port, at = 'tokens') {
  return takingPort(at, (problems) => {
    if (!portObject(port, at, problems)) return null;
    const identity = takeMethod(port, 'identity', at, problems);
    const read = takeMethod(port, 'read', at, problems);
    return Object.freeze({ identity, read });
  });
}

/** Check a `tokens` port's shape. */
const checkTokens = (port, at = 'tokens') => takeTokens(port, at).problems;

/**
 * The token source engine/tokens.js consumes, composed EXPLICITLY from the taken `tokens` port and the invocation's clock - the
 * token cache judges expiry by `now()`, so the clock it reads is named here, never found on the tokens object. Throws TypeError
 * when either input is not usable: composing is wiring done by the engine, not a judgment of a host answer.
 * @param {{ tokens: unknown, clock: unknown }} parts
 * @returns {Readonly<TokenSource>}
 */
function composeTokenSource({ tokens, clock }) {
  const taken = takeTokens(tokens);
  if (!taken.port) throw new TypeError('composeTokenSource: tokens is not a tokens port');
  const problems = [];
  const now = portObject(clock, 'clock', problems) ? takeMethod(clock, 'now', 'clock', problems) : undefined;
  if (!now) throw new TypeError('composeTokenSource: clock has no now()');
  return Object.freeze({ identity: taken.port.identity, read: taken.port.read, now });
}

/** Take what `tokens.identity()` answered: an opaque non-empty string, or null. */
function takeTokenIdentity(value) {
  return taking('identity', (problems) => {
    if (value !== null && !nonEmptyText(value)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'identity'));
    return value;
  });
}

/** Check what `tokens.identity()` answered. */
const checkTokenIdentity = (value) => takeTokenIdentity(value).problems;

/**
 * Take what `tokens.read(...)` answered.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<TokenAnswer> | null }>}
 */
function takeTokenAnswer(value) {
  return taking('answer', (problems) => {
    const fields = ownData(value, 'answer', problems, { allowed: ['token', 'expiresOn', 'identity', 'failure'], required: ['token'] });
    if (!fields || !('token' in fields)) return null;
    if (fields.token === null) {
      if (!('failure' in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, 'answer.failure'));
      else if (!(isText(fields.failure) && FAILURE_KIND.test(fields.failure))) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'answer.failure'));
      for (const key of ['expiresOn', 'identity']) if (key in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `answer.${key}`));
      return Object.freeze({ token: null, failure: fields.failure });
    }
    if (!nonEmptyText(fields.token)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'answer.token'));
    if ('failure' in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, 'answer.failure'));
    if ('expiresOn' in fields && fields.expiresOn !== null && fields.expiresOn !== undefined && !Number.isFinite(fields.expiresOn)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'answer.expiresOn'));
    if ('identity' in fields && fields.identity !== null && fields.identity !== undefined && !nonEmptyText(fields.identity)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'answer.identity'));
    const answer = { token: fields.token };
    if ('expiresOn' in fields) answer.expiresOn = fields.expiresOn;
    if ('identity' in fields) answer.identity = fields.identity;
    return Object.freeze(answer);
  });
}

/** Check what `tokens.read(...)` answered. */
const checkTokenAnswer = (value) => takeTokenAnswer(value).problems;

/**
 * Take a credential binding: { tenant, subject, generation }, each an opaque non-empty string.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<CredentialBinding> | null }>}
 */
function takeCredentialBinding(value) {
  return taking('binding', (problems) => {
    const fields = ownData(value, 'binding', problems, { allowed: ['tenant', 'subject', 'generation'], required: ['tenant', 'subject', 'generation'] });
    if (!fields) return null;
    for (const key of ['tenant', 'subject', 'generation']) if (key in fields && !nonEmptyText(fields[key])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `binding.${key}`));
    return Object.freeze({ tenant: fields.tenant, subject: fields.subject, generation: fields.generation });
  });
}

/** Check a credential binding. */
const checkCredentialBinding = (value) => takeCredentialBinding(value).problems;

module.exports = {
  CREDENTIAL_SHAPES, checkTokens, takeTokens, composeTokenSource, checkTokenIdentity, takeTokenIdentity, checkTokenAnswer,
  takeTokenAnswer, checkCredentialBinding, takeCredentialBinding,
};
