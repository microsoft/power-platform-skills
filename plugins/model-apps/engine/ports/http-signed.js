'use strict';
// HOST-SIGNED READS, the http port's part of them. engine/ports/http.js loads this file only for a port that carries an
// `issuance`, an outcome taken with the attestation option, or a caller of its takeBoundRead or takeBoundOutcome: a local run, which never signs
// through its host, never loads it.
//
// A 'host' port may carry an `issuance` (credentials.js: the record a hosting service's admission made, naming who the run reads
// as and holding no secret), as an own data property. What the engine hands such a port for each attempt of a read is a BOUND
// READ:
//   { issuanceId, method: 'GET', url, headers: [[name, value], ...], audience: 'dataverse', deadlineMs, idleMs?, maxResponseBytes,
//     cancel }
// plain data, frozen, exactly those members (`idleMs` only for a port that honours it); its headers a frozen list of frozen
// [name, value] pairs in their wire order, each name ONCE in any letter case (no read either operation sends repeats a field, so a
// repeat is refused, never joined or dropped); no Authorization in any letter case
// and no credential, impersonation, framing or method-override header; no body; and no `freshCredential`: the engine never asks
// the host to renew. The generic call (http.js takeSendCall) is a separate contract that names no issuance: a call it takes is
// never a bound read, and passing it is never an admission.
//
// The ONE taker of a bound read is takeBoundRead, and every party that judges one uses it: the session's read policy
// (transport/read-policy.js admitImage) judges the snapshot it answers, and a signer adapter takes what it is handed by it, with
// the issuance the read was admitted for as its TRUSTED expected parameter. So the policy, the wire and the signer judge one
// owned snapshot by one set of rules: each member read once by descriptor (no getter runs, nothing inherited counts), the
// numbers and the cancel signal checked, and what cannot be read - a Proxy whose trap throws, a revoked one - refused, bounded.
//
// Before EVERY attempt the host compares the credential it acquired (tenant, subject, audience, generation) with the issuance the
// read names; one that differs is answered { kind: 'not-sent', cause: 'binding-mismatch' } with nothing sent. Every other answer
// ('reply' and 'no-answer') carries `attestation` - { issuanceId, generation, tenant, subject, audience } of the credential the
// host signed with. The ONE reader of what the host's send resolved with is takeBoundOutcome: it captures the outcome's ENVELOPE
// (its kind, cause, phase, status and attestation) once, by own descriptor, judges it, and only for an outcome that stands takes
// the payload (headers, body) once into an owned snapshot that the port contract's parser reads. Nothing else - the generic parser,
// the host's hooks - is ever handed the host's value.

const { PORT_PROBLEMS, problem, plainPrototype } = require('./shape.js');
const { takeIssuance, issuanceText, takeAttestation, ATTESTATION_MEMBERS } = require('./credentials.js');

// The issuance a host-signing port carries: `read` is http.js's one attempt at the port's own `issuance` DESCRIPTOR (never its
// value: an accessor is a problem and is never run, and an inherited one is not the port's own, so none). Taken as an owned
// snapshot (credentials.js takeIssuance). The engine-signing shape carries none. Null with a problem.
function takePortIssuance(read, shape, problems) {
  if (!read.ok) {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, 'http.issuance'));
    return null;
  }
  if (!('value' in read.value)) {
    problems.push(problem(PORT_PROBLEMS.ACCESSOR, 'http.issuance'));
    return null;
  }
  if (shape !== 'host') {
    problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'http.issuance'));
    return null;
  }
  const taken = takeIssuance(read.value.value, 'http.issuance');
  problems.push(...taken.problems);
  return taken.value;
}

const BOUND_READ_MEMBERS = Object.freeze(['issuanceId', 'method', 'url', 'headers', 'audience', 'deadlineMs', 'idleMs', 'maxResponseBytes', 'cancel']);
const refused = (why) => Object.freeze({ ok: false, why });

/**
 * Take a BOUND READ (see the header): the one rule the read policy, the wire and the signer share.
 * @param {unknown} image any value
 * @param {{ issuanceId: string }} expected TRUSTED: the issuance the read was admitted for (the run's), never the image's to name
 * @param {object} rules TRUSTED: http.js's header rules (BOUND_READ_RULES), handed in so this file never requires http.js
 * @returns {Readonly<{ ok: true, read: object } | { ok: false, why: string }>} `read` an owned, frozen snapshot: the members as
 *   read, its pairs copied, its cancel signal's two methods captured once. `why` names no header value. Never throws for `image`.
 */
function takeBoundRead(image, expected, rules) {
  const issuanceId = expected !== null && typeof expected === 'object' && Object.hasOwn(expected, 'issuanceId') ? expected.issuanceId : undefined;
  if (!issuanceText(issuanceId)) throw new TypeError('takeBoundRead: the expected issuance is { issuanceId }, the one the read was admitted for');
  try {
    return boundRead(image, issuanceId, rules);
  } catch {
    // A Proxy whose trap throws, a revoked one: what cannot be read as plain data is no bound read.
    return refused('it could not be read as plain data');
  }
}

function boundRead(image, issuanceId, rules) {
  const own = ownRecord(image, BOUND_READ_MEMBERS);
  if (typeof own === 'string') return refused(own);
  for (const key of BOUND_READ_MEMBERS) if (key !== 'idleMs' && !(key in own)) return refused(`it has no ${key}`);
  if (own.issuanceId !== issuanceId) return refused('it names another issuance than the one it was admitted for');
  if (own.method !== 'GET') return refused('it is not a GET');
  if (own.audience !== 'dataverse') return refused('it is for another audience than a read run serves');
  if (typeof own.url !== 'string' || own.url === '' || own.url.length > rules.limits.maxUrlLength) return refused('its URL is not one a read is sent to');
  if (!Number.isFinite(own.deadlineMs)) return refused('its deadline is not a finite time');
  if ('idleMs' in own && !(Number.isFinite(own.idleMs) && own.idleMs > 0)) return refused('its idle limit is not a positive finite time');
  if (!(Number.isSafeInteger(own.maxResponseBytes) && own.maxResponseBytes >= 0)) return refused('its byte limit is not a whole number of bytes');
  const cancel = boundCancel(own.cancel);
  if (cancel === null) return refused('its cancel is not a cancel signal of plain data');
  const headers = boundPairs(own.headers, rules);
  if (typeof headers === 'string') return refused(headers);
  return Object.freeze({
    ok: true,
    read: Object.freeze({
      issuanceId, method: 'GET', url: own.url, headers, audience: 'dataverse', deadlineMs: own.deadlineMs,
      ...('idleMs' in own ? { idleMs: own.idleMs } : {}), maxResponseBytes: own.maxResponseBytes, cancel,
    }),
  });
}

// `value`'s own members, each read ONCE by descriptor into a null-prototype copy, or why it is not a frozen plain record of
// `members`: not an object, an array, a class instance, an accessor, a symbol or unknown key, or an object that can still change.
// "Plain" is the repository's realm-independent rule (shape.js plainPrototype): a null prototype, or one whose own prototype is
// null - an object literal of ANY realm. A signer may run in another realm than the engine that made the image (a bare V8 context),
// and a comparison with this realm's Object.prototype would refuse every image it is handed there.
// A why never quotes the value's own text: an unknown key is named only when it is one of the engine's own words below (a send
// call's members a bound read must not carry); any other is 'a member that is not one of its'.
const NAMED_STRANGERS = Object.freeze(['body', 'freshCredential', 'headerTuples', 'idleTimeoutMs', 'tokens', 'token', 'credentials']);
function ownRecord(value, members) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'it is not an object';
  if (plainPrototype(value) !== true) return 'it is not plain data';
  if (!Object.isFrozen(value)) return 'it is not frozen';
  const own = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !members.includes(key)) return NAMED_STRANGERS.includes(key) ? `it carries ${key}, which is not a member of one` : 'it carries a member that is not one of its';
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !('value' in descriptor)) return `its ${key} is not a plain value`;
    own[key] = descriptor.value;
  }
  return own;
}

// A cancel signal of plain data - frozen, exactly `isCancelled` and `subscribe`, each an own function (the engine's own signals
// are: cancel.js createCancelController, takeCancel) - with its two methods captured once; null for anything else.
function boundCancel(value) {
  const own = ownRecord(value, ['isCancelled', 'subscribe']);
  if (typeof own === 'string' || typeof own.isCancelled !== 'function' || typeof own.subscribe !== 'function') return null;
  const { isCancelled, subscribe } = own;
  return Object.freeze({ isCancelled: () => Reflect.apply(isCancelled, value, []), subscribe: (fn) => Reflect.apply(subscribe, value, [fn]) });
}

// A frozen list's items by own descriptor - exactly its indexes and `length`, each a data property, at most `max` - or null.
function frozenItems(list, max) {
  if (!Array.isArray(list) || !Object.isFrozen(list)) return null;
  const length = Object.getOwnPropertyDescriptor(list, 'length').value;
  if (!Number.isSafeInteger(length) || length > max || Reflect.ownKeys(list).length !== length + 1) return null;
  const items = [];
  for (let i = 0; i < length; i += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(list, String(i));
    if (descriptor === undefined || !('value' in descriptor)) return null;
    items.push(descriptor.value);
  }
  return items;
}

// A bound read's header pairs, copied, or why they are not: each a frozen [name, value] pair of text, the name a token and the
// value one line (http.js's own patterns), never a forbidden name in any letter case (`rules.forbidden`, lower-cased), within
// http.js's request limits. A name repeats only where `rules.repeatable` lists it - for a bound read none does (http.js
// BOUND_READ_RULES), so a second pair of a name in any letter case is refused; which names a READ may send is the read policy's
// (read-policy.js). No value, and no name but a forbidden one in lower case, is ever
// quoted in the answer: a refused header is named by its position.
function boundPairs(value, rules) {
  const items = frozenItems(value, rules.limits.maxHeaders * rules.limits.maxHeaderValues);
  if (items === null) return 'its headers are not a frozen list of [name, value] pairs';
  const pairs = [];
  const counts = new Map();
  for (const [index, item] of items.entries()) {
    const pair = frozenItems(item, 2);
    if (pair === null || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') return 'a header is not a frozen [name, value] pair of text';
    const [name, text] = pair;
    if (!rules.name.test(name)) return 'a header name is not a token';
    if (!rules.value.test(text)) return `its header ${index + 1} has a value that is not one line`;
    const lower = name.toLowerCase();
    if (rules.forbidden.includes(lower)) return `it carries ${lower}, which a bound read never does`;
    if (counts.has(lower) && !rules.repeatable.includes(lower)) return `its header ${index + 1} repeats a name a bound read sends once`;
    counts.set(lower, (counts.get(lower) || 0) + 1);
    if (counts.get(lower) > rules.limits.maxHeaderValues) return `its header ${index + 1} repeats a name more often than a read may`;
    pairs.push(Object.freeze([name, text]));
  }
  if (counts.size > rules.limits.maxHeaders) return 'it carries more headers than a read may';
  return Object.freeze(pairs);
}

const ABSENT = Symbol('absent');
// One own member of an outcome, by descriptor: its value, or ABSENT. An accessor throws (no getter runs).
function member(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return ABSENT;
  if (!('value' in descriptor)) throw new TypeError(`${key} is not a plain value`);
  return descriptor.value;
}
const refusedWith = (kind, why) => Object.freeze({ refusal: Object.freeze({ kind, why }) });
const MALFORMED = refusedWith('binding-mismatch', 'its outcome does not carry the evidence a read its host signs must');
const HOST_REFUSED = refusedWith('binding-mismatch', 'the host found the credential it would sign with is not the one this run was admitted with, and sent nothing');
const UNATTESTED = refusedWith('binding-mismatch', 'its answer carries no attestation of the credential it was sent with');
const UNTAKEN = refusedWith('binding-mismatch', 'its outcome is not one a port answers');
const REAUTH = refusedWith('reauth', 'the service refused the run\'s credential (HTTP 401)');
// THE ENVELOPE TABLE - closed. For each outcome kind the port contract answers (http.js: its header, HttpOutcome and
// takeHttpOutcome), every ENVELOPE member it carries - whether it must, the type its value has and the closed set or range that value
// is in - and every PAYLOAD key it may carry and whether it must. `during` names the phase a member needs: a failure reports a status
// or headers only once its headers arrived ('during-body'). The sets are the port contract's own, handed in (`contract`), never
// copies. takeBoundOutcome judges the whole envelope by this table BEFORE it reads any payload member: an outcome kind, a member, a
// key, a type or a value the table does not accept is 'binding-mismatch' from the envelope alone, its headers and body never read.
// A payload key is judged by its PRESENCE alone (a key, never a descriptor); its value is the port contract parser's to read, after.
const field = (required, type, values, during = null) => Object.freeze({ required, type, values, during });
const ENVELOPE_TABLE = Object.freeze({
  'not-sent': Object.freeze({
    envelope: Object.freeze({ cause: field(true, 'string', 'cause') }),
    payload: Object.freeze({}),
  }),
  'no-answer': Object.freeze({
    envelope: Object.freeze({
      cause: field(true, 'string', 'answer-cause'),
      phase: field(true, 'string', 'phase'),
      status: field(false, 'number', 'status', 'during-body'),
      attestation: field(true, 'object', 'attestation'),
    }),
    payload: Object.freeze({ headers: field(false, 'object', null, 'during-body') }),
  }),
  reply: Object.freeze({
    envelope: Object.freeze({ status: field(true, 'number', 'status'), attestation: field(true, 'object', 'attestation') }),
    payload: Object.freeze({ headers: field(true, 'object', null), body: field(true, 'object', null) }),
  }),
});
// What each `values` name of the table accepts. 'cause': any cause of the contract (a not-sent's); 'answer-cause': one a dispatched
// attempt can have, never a not-sent-only one; 'phase': the contract's phases; 'status': a whole number in the answer limits' range;
// 'attestation': a record, judged next against the run's issuance (credentials.js takeAttestation).
const VALUES = Object.freeze({
  cause: (value, contract) => contract.HTTP_CAUSES.includes(value),
  'answer-cause': (value, contract) => contract.HTTP_CAUSES.includes(value) && !contract.NOT_SENT_ONLY_CAUSES.includes(value),
  phase: (value, contract) => contract.HTTP_PHASES.includes(value),
  status: (value, contract, limits) => Number.isInteger(value) && value >= limits.minStatus && value <= limits.maxStatus,
  attestation: (value) => value !== null && !Array.isArray(value),
});

/**
 * Take a bound read's outcome: the ONE reader of what the port's `send` resolved with (see the header). In this ORDER:
 *   1. its keys, once; its `kind`, then every other envelope member present, once each, by own descriptor (no getter runs, nothing
 *      inherited counts);
 *   2. the WHOLE envelope judged by ENVELOPE_TABLE: a kind it does not name, a key its kind's row does not name, a required member
 *      or payload key missing, a member of another type or outside its set or range, or a member or payload key a phase does not
 *      carry is 'binding-mismatch' (missing or malformed evidence is never an ordinary failure). Then, still before any payload:
 *      - a not-sent 'binding-mismatch': 'binding-mismatch';
 *      - an answer's attestation taken as an owned record (credentials.js takeAttestation) and compared with `issuance`: one that
 *        cannot be taken, or is another credential's, is 'binding-mismatch';
 *      - an attested answer whose status is 401 - a complete reply, or a failure after its status arrived: 'reauth';
 *   3. only then its payload (headers, body), once, by own descriptor, into an owned frozen snapshot with the owned attestation,
 *      which the port contract's parser (http.js takeHttpOutcome) reads: one it cannot take is 'binding-mismatch'.
 * No header or body is read, copied or handed to a hook for any outcome refused in 1 or 2.
 * THE ONE EXCEPTION to "every outcome is attested" is a not-sent of any other cause: the host proves the attempt never left, so
 * nothing was signed and there is nothing to attest; it is taken as the not-sent it is. Total: never throws for `raw`.
 * @param {unknown} raw what the port's `send` resolved with
 * @param {Readonly<Record<string, string>>} issuance TRUSTED: the run's, taken (credentials.js takeIssuance)
 * @param {Readonly<object>} limits TRUSTED: the answer limits, taken (http.js answerLimits)
 * @param {Readonly<{ takeHttpOutcome: Function, HTTP_CAUSES: string[], NOT_SENT_ONLY_CAUSES: string[], HTTP_PHASES: string[] }>} contract
 *   TRUSTED: the port contract's parser and closed sets, handed in by http.js so this file never requires it
 * @returns {Readonly<{ refusal: Readonly<{ kind: 'binding-mismatch' | 'reauth', why: string }> } | { outcome: Readonly<object> }>}
 */
function takeBoundOutcome(raw, issuance, limits, contract) {
  let snapshot;
  try {
    const envelope = boundEnvelope(raw, issuance, limits, contract);
    if (envelope.refusal !== undefined) return envelope;
    snapshot = envelope.snapshot;
  } catch {
    return MALFORMED;
  }
  const read = contract.takeHttpOutcome(snapshot, limits, ATTESTED_OPTION);
  return read.value === null ? UNTAKEN : Object.freeze({ outcome: read.value });
}
const ATTESTED_OPTION = Object.freeze({ attestation: true });

// Steps 1 and 2 of takeBoundOutcome, then 3: { refusal } or { snapshot }. Throws only for an accessor (takeBoundOutcome: MALFORMED).
function boundEnvelope(raw, issuance, limits, contract) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || plainPrototype(raw) !== true) return MALFORMED;
  const keys = Reflect.ownKeys(raw);
  if (keys.some((key) => typeof key !== 'string')) return MALFORMED;
  const kind = keys.includes('kind') ? member(raw, 'kind') : ABSENT;
  if (typeof kind !== 'string' || !Object.hasOwn(ENVELOPE_TABLE, kind)) return MALFORMED;
  const row = ENVELOPE_TABLE[kind];
  if (keys.some((key) => key !== 'kind' && !Object.hasOwn(row.envelope, key) && !Object.hasOwn(row.payload, key))) return MALFORMED;
  if (Object.entries(row.payload).some(([key, rule]) => rule.required && !keys.includes(key))) return MALFORMED;
  const snapshot = Object.create(null);
  snapshot.kind = kind;
  for (const [key, rule] of Object.entries(row.envelope)) {
    if (!keys.includes(key)) {
      if (rule.required) return MALFORMED;
      continue;
    }
    const value = member(raw, key);
    if (typeof value !== rule.type || !VALUES[rule.values](value, contract, limits)) return MALFORMED;
    snapshot[key] = value;
  }
  const during = (rules) => Object.entries(rules).some(([key, rule]) => rule.during !== null && keys.includes(key) && snapshot.phase !== rule.during);
  if (during(row.envelope) || during(row.payload)) return MALFORMED;
  if (kind === 'not-sent') return snapshot.cause === 'binding-mismatch' ? HOST_REFUSED : Object.freeze({ snapshot: Object.freeze(snapshot) });
  const attested = takeAttestation(snapshot.attestation);
  if (!attested.value) return UNATTESTED;
  const differs = ATTESTATION_MEMBERS.find((key) => attested.value[key] !== issuance[key]);
  if (differs !== undefined) return refusedWith('binding-mismatch', `its answer was signed with another credential than the run's (its ${differs} differs)`);
  if (snapshot.status === 401) return REAUTH;
  snapshot.attestation = attested.value;
  for (const key of Object.keys(row.payload)) if (keys.includes(key)) snapshot[key] = member(raw, key);
  return Object.freeze({ snapshot: Object.freeze(snapshot) });
}

// takeHttpOutcome's TRUSTED options, the engine's own: absent, or exactly { attestation: boolean }. Answers whether the outcome
// may carry an attestation; anything else is the engine's programming error, and throws.
function attestedOption(options) {
  if (options === null || typeof options !== 'object' || Reflect.ownKeys(options).some((key) => key !== 'attestation') || typeof options.attestation !== 'boolean') {
    throw new TypeError('takeHttpOutcome: options are { attestation: boolean }');
  }
  return options.attestation;
}

module.exports = { takePortIssuance, takeBoundRead, takeBoundOutcome, attestedOption, BOUND_READ_MEMBERS, ENVELOPE_TABLE };
