'use strict';
// Credentials: who signs a send, and for whom. The invocation pins a credential BINDING per audience -
// { tenant, subject, generation }, where `generation` names the sign-in, not a token renewal - and every send is made for that
// binding only, never for whoever happens to be signed in when the request leaves.
//
// The http port declares one of two shapes in `http.credentials`:
//   'host'    The host signs each send itself (reads and retries included) for the pinned binding only, and can prove that
//             binding is the authorized one. There is no token port, and no signing credential ever reaches JavaScript. After a
//             401 the engine may make a NEW one-attempt send with `freshCredential: true`, for the same binding; the host never
//             sends again by itself. A host that signs READS for an ISSUANCE (below) has no `freshCredential` at all: its 401
//             ends the run (REAUTH_REQUIRED), and the engine's credentials are `composeHostCredentials`, whose `read` refuses.
//   'engine'  The host hands the engine a `tokens` port, exactly the one engine/tokens.js defines and caches (that module is
//             the definition; this one only checks the shape):
//               identity() -> an opaque string naming who the host would sign in as now, or null;
//               read({ resource, identity, fresh? }) -> { token, expiresOn?, identity? } | { token: null, failure }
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
 * @typedef {{ identity(): string | null, read(request: { resource: string, identity: string | null, fresh?: boolean }): TokenAnswer }} TokensPort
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

// HOST SIGNING FOR READS. A hosting service's trusted admission - code outside JavaScript - decides who a run reads as and makes an
// ISSUANCE: a record that names the credential without holding it,
//   { issuanceId, tenant, subject, organisation, audience, generation }
// `issuanceId` the admission's own opaque name for this grant; `tenant` and `subject` whose credential the host acquires;
// `organisation` the Dataverse environment origin the run is pinned to; `audience` the origin the credential is acquired for (the
// same environment: a read run serves one audience); `generation` the consent generation the grant was made under. Every member is
// opaque text, compared exactly and never parsed (the origins are checked against the pinned target by the run transport). It
// carries NO secret, so it may cross into JavaScript: the engine binds it into the run, and every send names it by `issuanceId`.
//
// The host's answer to each send carries an ATTESTATION of the credential it actually used,
//   { issuanceId, generation, tenant, subject, audience }
// which the engine compares with the bound issuance before it reads the answer (attestationRefusal).
const ISSUANCE_MEMBERS = Object.freeze(['issuanceId', 'tenant', 'subject', 'organisation', 'audience', 'generation']);
const ATTESTATION_MEMBERS = Object.freeze(['issuanceId', 'generation', 'tenant', 'subject', 'audience']);
// This implementation's bound on one member's length. A member is one line of printable text: it names, it never carries data.
const MAX_ISSUANCE_TEXT = 1024;
const ISSUANCE_TEXT = /^[^\u0000-\u001f\u007f]+$/;
const issuanceText = (value) => nonEmptyText(value) && value.length <= MAX_ISSUANCE_TEXT && ISSUANCE_TEXT.test(value);

// The record of `members`, each read once as an own data property (no getter runs, nothing inherited counts, nothing else may be
// present), or null with the problems.
function takeRecord(value, at, members, problems) {
  const fields = ownData(value, at, problems, { allowed: members, required: members });
  if (!fields) return null;
  for (const key of members) if (key in fields && !issuanceText(fields[key])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.${key}`));
  return Object.freeze(Object.fromEntries(members.map((key) => [key, fields[key]])));
}

/**
 * Take an issuance (see above): exactly its six members, each own data and one line of opaque text.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<Record<string, string>> | null }>}
 */
const takeIssuance = (value, at = 'issuance') => taking(at, (problems) => takeRecord(value, at, ISSUANCE_MEMBERS, problems));

/** Check an issuance. */
const checkIssuance = (value) => takeIssuance(value).problems;

/**
 * Take an attestation (see above): exactly its five members, each own data and one line of opaque text.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<Record<string, string>> | null }>}
 */
const takeAttestation = (value, at = 'attestation') => taking(at, (problems) => takeRecord(value, at, ATTESTATION_MEMBERS, problems));

/**
 * Why an attestation (any value) does not describe the credential of the bound `issuance` (a taken one), or null when every member
 * is the issuance's own. A value that is not an attestation is a refusal too: the engine reads an answer only once it is attested.
 * @returns {string | null}
 */
function attestationRefusal(issuance, value) {
  const taken = takeAttestation(value);
  if (!taken.value) return 'its answer carries no attestation of the credential it was sent with';
  const differs = ATTESTATION_MEMBERS.find((key) => taken.value[key] !== issuance[key]);
  return differs === undefined ? null : `its answer was signed with another credential than the run's (its ${differs} differs)`;
}

// The typed refusal of reading a token in host mode: no signing credential exists in JavaScript, so there is none to hand out.
const HOST_CREDENTIAL_UNREADABLE = 'HOST_CREDENTIAL_UNREADABLE';
class HostCredentialRefusal extends Error {
  constructor() {
    super('This run is signed by its host: no credential is readable in the engine, and nothing was sent.');
    this.name = 'HostCredentialRefusal';
    this.code = HOST_CREDENTIAL_UNREADABLE;
  }
}

/**
 * The credentials of a run its host signs: `mode` 'host', `issuance()` the bound record, and `read()`, which REFUSES - with a
 * HostCredentialRefusal, whatever it is asked - because no token is ever handed to the engine. A client given `read` as its token
 * getter is one that must never sign; if it ever asks, the ask throws before anything is sent. Throws TypeError for an issuance that
 * is not one: composing is the engine's wiring, not a judgment of a host answer.
 * @param {unknown} issuance
 * @returns {Readonly<{ mode: 'host', issuance(): Readonly<Record<string, string>>, read(): never }>}
 */
function composeHostCredentials(issuance) {
  const taken = takeIssuance(issuance);
  if (!taken.value) throw new TypeError(`composeHostCredentials: not an issuance (${taken.problems.map((p) => `${p.code} ${p.at}`).join(', ')})`);
  const record = taken.value;
  return Object.freeze({
    mode: 'host',
    issuance: () => record,
    read: () => { throw new HostCredentialRefusal(); },
  });
}

module.exports = {
  CREDENTIAL_SHAPES, checkTokens, takeTokens, composeTokenSource, checkTokenIdentity, takeTokenIdentity, checkTokenAnswer,
  takeTokenAnswer, checkCredentialBinding, takeCredentialBinding,
  ISSUANCE_MEMBERS, ATTESTATION_MEMBERS, MAX_ISSUANCE_TEXT, issuanceText, takeIssuance, checkIssuance, takeAttestation, attestationRefusal,
  composeHostCredentials, HostCredentialRefusal, HOST_CREDENTIAL_UNREADABLE,
};
