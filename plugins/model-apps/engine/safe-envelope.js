'use strict';
// The safe answer: under `diagnostics: 'safe'` (the default, and the only choice under the `hosting` profile) every envelope a run hands
// back is built here, new, from engine-owned parts - never a filtered copy of what an operation, a port or the policy made.
//
//   error   a registered code (anything else is OPERATION_FAILED, outcome 'unknown'); a fixed message for that code, in which only
//           identifiers the engine owns appear (an operation, variant, feature, rule, kind or capability id from the closed lists, the
//           profile's name and its reasons, a pinned SDK message); `retry` as a strict Boolean; a validated `outcome`; and only the
//           details the code's schema below declares, each typed and bounded. No caller value goes anywhere: a refusal or a notice
//           names what it is about by position only (a section from the closed list, an index, a count).
//   refusals, notices  each one rebuilt from its code and typed details. A hosted answer has them whole: one that can not be rebuilt fails the
//           answer, and more than MAX_PLACES of one kind in one section are one entry with their number (`grouped`).
//   findings  an invalid input, an invalid spec and a refused plan carry at most MAX_FINDINGS structured findings { code, path }:
//           a finding code from a closed list, and a path of engine-owned tokens (a section, an input or option name, an index); any
//           other token - a caller's own key - is '*'. Never the validator's text, never a nested Error.
//   result  assembled from the operation's declared result schema (result-schema.js): only the fields it declares, each by its text
//           class - authored text kept whole, engine values held to their registries, diagnostics replaced by a code, a count, a
//           presence flag or findings - read from data descriptors only. An answer that reports a failure in its domain (an invalid
//           spec judged by spec.validate, a lint report, a verify report with missing checks) still succeeds, and its diagnostics are
//           findings as a thrown failure's are: { code, path } with an engine-owned code, never the text.
//   warnings  free text an operation gave, so not handed out under 'safe' until warnings have codes: a failed answer carries the one
//           fixed note DROPPED_WARNINGS instead, a successful one the one fixed note WITHHELD_WARNINGS (and that note is all the
//           host's onWarning is told).
// Every read of a value the engine did not build goes through ownData (an own data property, read without running a getter or a
// trap), so a projection never throws on a hostile value; create-with-profile.js still runs it inside its guarded boundary.

const { CODES, SAFE, SESSION_FAULT_CODES } = require('./errors.js');
const PINNED = require('./sdk-safe-codes.json');
const {
  REQUEST_OPERATIONS, policyOnlyIn, notCallableMessage, OPERATION_VARIANTS, RULES, RULE_CODES, KIND_CODE, KINDS, REFUSAL_MESSAGES, NOTICE_MESSAGES,
  refusalMessage, notEnabledMessage, featureDisabledMessage,
} = require('./contract/request-policy.js');
const { SPEC_FEATURES, TOP_LEVEL_KEYS } = require('./contract/spec-features.js');
const { IDENTITY_CHANGED_MESSAGE } = require('./tokens.js');
const { assemble, MAX_PLACES } = require('./contract/result-schema.js');

const MAX_FINDINGS = 20;
const MAX_TEXT = 128;
const MAX_PATH = 8;
const OUTCOMES = Object.freeze(['nothing', 'partial', 'unknown']);
const DROPPED_WARNINGS = 'warnings given before this failure were dropped: a safe answer that failed carries no operation text';
const WITHHELD_WARNINGS = 'the operation gave warnings, which a safe answer does not carry: they are free text, and have no codes yet';
const FINDING_CODES = new Set([
  'not-an-object', 'required', 'unknown-property', 'wrong-type', 'not-in-enum', 'not-applicable',
  'section-malformed', 'entry-malformed', 'unencodable', 'not-plain-data', 'cycle', 'too-deep', 'too-large',
  'SPEC_ERROR', 'SPEC_WARNING', 'LINT_ERROR', 'LINT_WARNING', 'VERIFY_ERROR',
]);
const ASPECTS = Object.freeze(Object.keys(REFUSAL_MESSAGES.HOSTED_EXISTING_TABLE_MUTATION));
const REFUSAL_CODES = new Set([...Object.values(RULE_CODES), KIND_CODE]);
const FEATURES = new Map(SPEC_FEATURES.map((f) => [f.key, f]));

// An own data property of a value the engine did not build; undefined for an accessor, an absent key, or a read that throws. A
// throw is first told to `unread`, an embedding run's mark (the projector's `marking` below), so that it is that run's reading's
// failure, known by where it happened (redaction.js A FAILURE). The command line's runs give none.
function ownData(value, key, unread) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    if (typeof unread === 'function') unread();
    return undefined;
  }
}
const text = (v) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : undefined);
// The App Spec sections a refusal or a notice may name, a fixed list so no caller key is ever echoed. The last three are the
// hosted rules' (request-policy.js): noAssignment names `personas` or `fieldSecurityProfiles` - the same index in either is a
// different entry, so without the section a caller could not tell which one to fix - and chartMeasurePrimaryCount names `charts`.
const POSITIONED = Object.freeze(['entities', 'webResources', 'sampleData', 'personas', 'fieldSecurityProfiles', 'charts']);
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const oneOf = (v, list) => (typeof v === 'string' && list.includes(v) ? v : undefined);
// The first `max` entries of an array (default: at most 10000), each read as own data; [] for anything that is not an array.
function list(v, max = 10000, unread) {
  try {
    return Array.isArray(v) ? Array.from({ length: Math.min(ownData(v, 'length', unread) || 0, max) }, (_, i) => ownData(v, i, unread)) : [];
  } catch {
    if (typeof unread === 'function') unread();
    return [];
  }
}
// A new object of the entries whose value is defined.
const defined = (entries) => Object.fromEntries(entries.filter(([, v]) => v !== undefined));
// How many entries an array has, read once from its own length - not by walking it.
function size(v, unread) {
  try {
    return Array.isArray(v) ? count(ownData(v, 'length', unread)) || 0 : 0;
  } catch (thrown) {
    if (typeof unread === 'function') unread();
    throw thrown;
  }
}

// Rebuilt refusals or notices in their order, where more than MAX_PLACES of one kind (the same words) in one section are ONE entry in the place of the
// first: `count`, and of their details those that are the same in all of them. So one without a `count` is one thing, with its place.
function grouped(entries) {
  const kindOf = (entry) => JSON.stringify([entry.code, entry.message, entry.details.section]);
  const kinds = new Map();
  for (const entry of entries) {
    if (!kinds.has(kindOf(entry))) kinds.set(kindOf(entry), []);
    kinds.get(kindOf(entry)).push(entry);
  }
  return entries.flatMap((entry) => {
    const same = kinds.get(kindOf(entry));
    if (same.length <= MAX_PLACES) return [entry];
    if (entry !== same[0]) return [];
    const shared = Object.entries(entry.details).filter(([name, value]) => same.every(({ details }) => details[name] === value));
    return [{ ...entry, details: Object.fromEntries(shared), count: same.length }];
  });
}

/**
 * `operations` is what the profile can call: a list of descriptors, or - what an engine hands, so that making a projector loads no
 * operation's file - `{ ids, find(id) }`, the ids in catalogue order and the descriptor of one of them, loaded when it is asked for.
 * `tokens` is every callable operation's input names (operations/index.js PATH_TOKENS, generated): with it, rebuilding a refusal
 * loads no descriptor, so one operation's refusal cannot fail on another operation's file. Without it they are read off the descriptors.
 * @param {{ profile: object, capabilities: readonly string[], services: readonly string[],
 *   operations: ReadonlyArray<{ id: string, input: object }> | { ids: readonly string[], find: (id: string) => { id: string, input: object } },
 *   planOptions?: readonly string[] }} context
 */
function createSafeProjector({ profile, capabilities, services, operations, tokens: generated, findings = null }) {
  // The mark of the projection running now (`marking`): an embedding run's `unread` while its error or result is projected, else
  // none. A projection runs to its end without awaiting, so one is never interleaved with another; one nested in it (host code a
  // trap runs) puts the outer mark back as it ends.
  // `told`: what a hosted run's gates said of their findings while they made them (contract/finding-trace.js), held in the same way.
  let unread;
  let told = null;
  const marking = (given, body, trace = null) => {
    const before = unread;
    const toldBefore = told;
    unread = typeof given === 'function' ? given : undefined;
    told = findings ? trace : null;
    try {
      return body();
    } finally {
      unread = before;
      told = toldBefore;
    }
  };
  const data = (value, key) => ownData(value, key, unread);
  const items = (value, max) => list(value, max, unread);
  const sized = (value) => size(value, unread);
  const hosted = profile.name !== 'local';
  // Every entry of a list a host acts on, each rebuilt by `make`: [] is never said of a list with entries, nor a shorter list of a longer one. The
  // command line's profile keeps what it always had: at most 10000, without those `make` does not know.
  const rebuiltAll = (raw, make) => {
    if (!hosted) return items(raw).map(make).filter(Boolean);
    const all = items(raw, sized(raw)).map(make);
    if (!all.every(Boolean)) throw new Error('a refusal or a notice has no words');
    return grouped(all);
  };
  const listed = Array.isArray(operations);
  const opIds = listed ? operations.map((o) => o.id) : operations.ids;
  const descriptorOf = listed ? (id) => operations.find((o) => o.id === id) : (id) => (opIds.includes(id) ? operations.find(id) : undefined);
  // A LIST of descriptors is held as it was handed: each one's input names and result schema as they stand now, when the projector
  // is made - read in the order a list always was: every input's names, every admission's, then every result schema. Only the
  // lookup an engine hands is read later (and it hands the schema a run was admitted with, and the names).
  // A name only a hosted engine takes (`hostedInputs`) is, on the command line, any unknown one, so it is no token there.
  const inputNames = (o) => Object.keys(o.input.properties).filter((name) => profile.name !== 'local' || !(o.hostedInputs || []).includes(name));
  const listedNames = listed && !generated ? [...operations.flatMap(inputNames), ...operations.flatMap((o) => (o.admitTokens || []))] : null;
  const resultOf = listed ? new Map(operations.map((o) => [o.id, o.result])) : null;
  // Path tokens a finding may name: what the engine itself calls the parts of a request and of a spec. The input names of EVERY
  // callable operation are among them: the generated list when the engine hands it, else the names a list of descriptors held when
  // the projector was made, else read off the lookup's descriptors when the first path is rebuilt (which loads them then). Only the
  // SOURCE of the names is chosen here: the path itself is still read through the guarded `items`, under the run's mark.
  let tokens = null;
  const tokenSet = () => {
    if (tokens === null) {
      const all = generated || listedNames ? [] : opIds.map(descriptorOf);
      tokens = new Set([
        'spec', 'input', 'op', 'enabledKinds', ...TOP_LEVEL_KEYS,
        ...(generated || listedNames || [...all.flatMap(inputNames), ...all.flatMap((o) => (o.admitTokens || []))]),
        'uniqueName', 'schemaName', 'columns', 'alternateKeys', 'primaryAttribute', 'name',
      ]);
    }
    return tokens;
  };
  const path = (raw) => {
    const TOKENS = tokenSet();
    return items(raw, MAX_PATH).map((t) => (Number.isSafeInteger(t) && t >= 0 ? t : typeof t === 'string' && TOKENS.has(t) ? t : '*'));
  };
  const finding = (raw) => ({ code: FINDING_CODES.has(data(raw, 'code')) ? data(raw, 'code') : 'invalid', path: path(data(raw, 'path')) });
  // At most MAX_FINDINGS findings of an array of raw ones, each made by `make`, and the real number of raw ones: read once from the
  // array's own length, never by walking it, so a count is never capped below the truth however long the list is.
  // `make` is handed each one's place in the list as well, by which what is known of it is found.
  const bounded = (raw, make) => {
    const total = sized(raw);
    return { findings: items(raw, MAX_FINDINGS).map((r, i) => make(r, i)), count: total, truncated: total > MAX_FINDINGS };
  };
  const describeFindings = (shown) => shown.map((f) => `${f.code} at ${f.path.length ? f.path.join('/') : 'the top'}`).join('; ');

  // A validator's error is free text; its finding is SPEC_ERROR at the top-level section (and entry) it starts with, when it names one.
  //   "entities[1].columns: ..." -> ['entities', 1]     "forms: ..." -> ['forms']     anything else (an Error, a sentence) -> []
  const SECTION_AT = /^([A-Za-z][A-Za-z0-9]*)(?:\[(\d{1,6})\])?/;
  function specPath(raw) {
    const match = typeof raw === 'string' ? SECTION_AT.exec(raw) : null;
    if (!match || !TOP_LEVEL_KEYS.includes(match[1])) return [];
    return match[2] === undefined ? [match[1]] : [match[1], Number(match[2])];
  }
  // On a hosted engine a finding also says, in fixed words, what is wrong and what to do (contract/finding-rules.js): { code, rule?, path, related?, message }.
  // All of it is what the gate that made the text put BESIDE it, at its index in the list (contract/finding-trace.js). The text itself is not read, not even for
  // a place: one from outside the gates could name any ("entities[867530]: ..."). So a list no gate of this run made has no places.
  const besides = (raw) => (told ? told.of(raw) : null) || [];
  function worded(code, severity, known) {
    const { rule, path: at, related, message } = findings().explain(known || null, severity);
    return { code, ...(rule ? { rule } : {}), path: at, ...(related ? { related } : {}), message };
  }
  const specFindings = (raw) => {
    const known = besides(raw);
    return bounded(raw, (r, i) => (findings ? worded('SPEC_ERROR', 'ERROR', known[i]) : { code: 'SPEC_ERROR', path: specPath(r) }));
  };
  // A lint report's lines say which gate found them: "schema: entities[0] ..." (the validator) or "lint: ..." (the guardrails).
  const SOURCE = /^(schema|lint): /;
  function textFinding(raw, severity, known) {
    const match = typeof raw === 'string' ? SOURCE.exec(raw) : null;
    const source = match && match[1] === 'lint' ? 'LINT' : 'SPEC';
    if (findings) return worded(`${source}_${severity}`, severity, known);
    return { code: `${source}_${severity}`, path: specPath(match ? raw.slice(match[0].length) : raw) };
  }
  // A schema's findings field (result-schema.js): the validator's or the lint report's lines by the gate that found them, or a
  // verification's errors, each { code, path } - bounded, and counted from the array's own length.
  const findingsOf = (raw, source, severity) => {
    if (source === 'VERIFY') return bounded(raw, () => ({ code: 'VERIFY_ERROR', path: [] }));
    const known = besides(raw);
    return bounded(raw, (r, i) => textFinding(r, severity, known[i]));
  };

  const reasonFor = (id) => text(data(profile.reasons, id)) && profile.reasons[id];
  const cellFor = (section, id) => oneOf(data(profile[section], id), ['off', 'later']);

  // Each code's rebuild from the error the engine returned: { message, details? }, or null when the error does not fit the code's
  // schema (then the generic failure answers). `opId` is a registered operation's id, or null.
  const REBUILD = {
    [CODES.UNKNOWN_OPERATION]: () => ({ message: `unknown operation (known: ${opIds.join(', ')})` }),
    [CODES.OPERATION_NOT_CALLABLE]: (error, opId) => {
      if (!policyOnlyIn(profile.name).includes(opId)) return null;
      return { message: notCallableMessage(opId, opIds), details: { operation: opId, profile: profile.name, cell: data(profile.operations, opId) } };
    },
    [CODES.INVALID_INPUT]: (error, opId) => {
      const safe = data(error, SAFE);
      const details = bounded(data(safe, 'findings'), finding);
      const where = opId ? ` for '${opId}'` : '';
      return { message: `invalid input${where}${details.count ? `: ${describeFindings(details.findings)}${details.truncated ? '; \u2026' : ''}` : ''}`, details };
    },
    [CODES.SPEC_INVALID]: (error, opId) => {
      const details = specFindings(data(data(error, 'details'), 'errors'));
      return { message: `the App Spec is not valid for '${opId}' (${details.count} finding${details.count === 1 ? '' : 's'})`, details };
    },
    [CODES.PLAN_REFUSED]: (error) => {
      const details = specFindings(data(data(error, 'details'), 'errors'));
      return { message: `the build refused to plan this App Spec (${details.count} finding${details.count === 1 ? '' : 's'})`, details };
    },
    [CODES.POLICY_REFUSED]: (error, opId) => {
      const refusals = rebuiltAll(data(data(error, 'details'), 'refusals'), (r) => rebuildRefusal(r, opId));
      if (!refusals.length) return null;
      return { message: refusals.map((r) => r.message).join(' '), details: { operation: opId, profile: profile.name, refusals } };
    },
    [CODES.NOT_ENABLED_IN_PROFILE]: (error, opId) => {
      const d = data(error, 'details');
      const feature = data(d, 'feature');
      const variant = data(d, 'variant');
      let details;
      if (feature !== undefined) {
        if (!FEATURES.has(feature) || !cellFor('features', feature)) return null;
        details = { operation: opId, feature, profile: profile.name, cell: cellFor('features', feature), reason: reasonFor(feature) };
      } else if (variant !== undefined) {
        if (!OPERATION_VARIANTS.includes(variant) || !cellFor('operations', variant)) return null;
        details = { operation: opId, variant, profile: profile.name, cell: cellFor('operations', variant), reason: reasonFor(variant) };
      } else {
        if (!cellFor('operations', opId)) return null;
        details = { operation: opId, profile: profile.name, cell: cellFor('operations', opId), reason: reasonFor(opId) };
      }
      return { message: notEnabledMessage(details), details };
    },
    [CODES.FEATURE_DISABLED]: (error, opId) => {
      const feature = FEATURES.get(data(data(error, 'details'), 'feature'));
      if (!feature || !feature.rollout) return null;
      const details = { operation: opId, feature: feature.key, flag: feature.rollout };
      return { message: featureDisabledMessage(details), details };
    },
    [CODES.CAPABILITY_UNAVAILABLE]: (error, opId) => {
      const capability = oneOf(data(data(error, 'details'), 'capability'), capabilities);
      if (!capability) return null;
      return { message: `operation '${opId}' needs the '${capability}' capability, which this host did not supply`, details: { operation: opId, capability } };
    },
    [CODES.SERVICE_UNAVAILABLE]: (error, opId) => {
      const service = oneOf(data(data(error, 'details'), 'service'), services);
      if (!service) return null;
      return { message: `operation '${opId}' needs the '${service}' engine service, which this host did not supply`, details: { operation: opId, service } };
    },
    [CODES.IDENTITY_CHANGED]: () => ({ message: IDENTITY_CHANGED_MESSAGE }),
    [CODES.NOT_PLAIN_DATA]: (error, opId) => ({ message: `operation '${opId}' answered a value that is not plain data, so it was not handed back` }),
    [CODES.OPERATION_FAILED]: (error, opId, outcome) => {
      const d = data(error, 'details');
      const sdkCode = data(d, 'sdkCode');
      if (typeof sdkCode === 'string' && Object.prototype.hasOwnProperty.call(PINNED, sdkCode)) {
        const status = data(d, 'statusCode');
        const details = defined([
          ['sdkCode', sdkCode],
          ['statusCode', Number.isSafeInteger(status) && status >= 100 && status <= 599 ? status : undefined],
          ['unknown', PINNED[sdkCode].unknown === true || data(d, 'unknown') === true ? true : undefined],
          ['transient', typeof data(d, 'transient') === 'boolean' ? data(d, 'transient') : undefined],
          ['recoverable', typeof data(d, 'recoverable') === 'boolean' ? data(d, 'recoverable') : undefined],
        ]);
        return { message: `operation '${opId}' failed: ${PINNED[sdkCode].message}`, details };
      }
      // A run whose read session faulted (native-views.js faultFailure): the fault's code, from the closed list, and nothing else.
      const faultCode = oneOf(data(d, 'faultCode'), SESSION_FAULT_CODES);
      if (faultCode) {
        const changed = outcome === 'nothing' ? 'it changed nothing' : 'whether it changed anything is not known';
        return { message: `operation '${opId}' failed: its read session refused a read (${faultCode}); ${changed}`, details: { faultCode } };
      }
      return { message: genericMessage(opId, outcome) };
    },
  };

  function rebuildRefusal(raw, opId) {
    const code = data(raw, 'code');
    // A feature the profile does not have on, or whose flag is off, refused beside a rule: rebuilt as its own code would be.
    if (code === CODES.NOT_ENABLED_IN_PROFILE || code === CODES.FEATURE_DISABLED) {
      const rebuilt = REBUILD[code](raw, opId);
      return rebuilt && data(data(raw, 'details'), 'feature') !== undefined ? { rule: null, code, message: rebuilt.message, details: rebuilt.details } : null;
    }
    if (!REFUSAL_CODES.has(code)) return null;
    const d = data(raw, 'details');
    const details = defined([
      ['section', oneOf(data(d, 'section'), POSITIONED)],
      ['index', count(data(d, 'index'))],
      ['columnIndex', count(data(d, 'columnIndex'))],
      ['kind', oneOf(data(d, 'kind'), KINDS)],
      ['aspect', oneOf(data(d, 'aspect'), ASPECTS)],
      ['rows', count(data(d, 'rows'))],
      ['filterLength', count(data(d, 'filterLength'))],
      ['maxRows', count(data(d, 'maxRows'))],
    ]);
    if (code === KIND_CODE && !details.kind) return null;
    if (code === RULE_CODES.existingTableUnchanged && !details.aspect) return null;
    const rule = code === KIND_CODE ? 'enabledKinds' : RULES.find((r) => RULE_CODES[r] === code);
    return { rule, code, message: refusalMessage(code, details), details };
  }

  function genericMessage(opId, outcome) {
    if (!opId) return 'the request failed; whether it changed anything is not known';
    return `operation '${opId}' failed; ${outcome === 'nothing' ? 'it changed nothing' : 'whether it changed anything is not known'}`;
  }

  /**
   * A new error for `error`, which the engine returned for a run of `opId` (a registered id, or null), with the outcome the run decided
   * (`decided`, create-with-profile.js conclude) when it gives one. Never throws. `mark`, an embedding run's, is told a read of `raw` that threw.
   */
  function error(raw, opId, decided, mark, trace) {
    return marking(mark, () => rebuildError(raw, opId, decided), trace);
  }
  function rebuildError(raw, opId, decided) {
    let code = data(raw, 'code');
    let outcome = oneOf(decided, OUTCOMES) || oneOf(data(raw, 'outcome'), OUTCOMES) || 'unknown';
    let rebuilt = null;
    if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(REBUILD, code)) {
      try {
        rebuilt = REBUILD[code](raw, opId, outcome);
      } catch {
        rebuilt = null;
      }
    }
    if (!rebuilt) {
      code = CODES.OPERATION_FAILED;
      outcome = 'unknown';
      rebuilt = { message: genericMessage(opId, outcome) };
    }
    const out = { code, message: rebuilt.message, retry: data(raw, 'retry') === true, outcome };
    if (rebuilt.details !== undefined) out.details = rebuilt.details;
    return out;
  }

  /** The policy's notices, rebuilt: a fixed message per code, the table's position and the row count as typed details. Throws for a hosted run's notice that has no words. */
  function notices(raw) {
    return rebuiltAll(raw, (n) => {
      const code = data(n, 'code');
      if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(NOTICE_MESSAGES, code)) return null;
      const d = data(n, 'details');
      return { code, message: NOTICE_MESSAGES[code], details: defined([['section', oneOf(data(d, 'section'), POSITIONED)], ['index', count(data(d, 'index'))], ['rows', count(data(d, 'rows'))]]) };
    });
  }

  /**
   * A new answer for `value`, the operation's own, assembled from its declared result schema (result-schema.js; `admitted`). Throws
   * NOT_PLAIN_DATA for a declared position that is not plain data, and a contract violation for an engine value outside its registry.
   * `options.schema` is the schema the run was admitted with (it wins over any lookup); `options.unread`, an embedding run's mark, is
   * told an observation of `value` that threw (result-schema.js, ownData).
   */
  function result(opId, value, { schema: admitted, unread: mark, trace } = {}) {
    // The engine hands the schema the run was admitted with, and the run's mark, by name; a caller that hands no schema gets the one
    // the projector holds for that operation (a list's, taken when the projector was made) or, over a lookup, the descriptor's own.
    // That lookup is outside the mark: a descriptor that fails to load is the engine's defect, not an unread observation of `value`.
    const op = admitted === undefined && !listed ? descriptorOf(opId) : null;
    const schema = admitted !== undefined ? admitted : listed ? resultOf.get(opId) : (op ? op.result : undefined);
    if (!schema) throw new Error(`operation '${opId}' declares no result schema`);
    const assembled = marking(mark, () => assemble(schema, value, { findings: findingsOf, unread: mark }), trace);
    return assembled === undefined ? null : assembled;
  }

  return Object.freeze({ error, notices, result, genericMessage, DROPPED_WARNINGS, codes: Object.freeze(Object.keys(REBUILD)) });
}

// The one answer that needs nothing: built from literals each time, calling nothing a host or an operation supplied. What a safe run
// answers when anything between admission and settlement threw.
function fallbackEnvelope(opId) {
  return {
    ok: false,
    op: typeof opId === 'string' && REQUEST_OPERATIONS.includes(opId) ? opId : null,
    result: null,
    warnings: [],
    error: {
      code: 'OPERATION_FAILED',
      message: typeof opId === 'string' && REQUEST_OPERATIONS.includes(opId)
        ? `operation '${opId}' failed; whether it changed anything is not known`
        : 'the request failed; whether it changed anything is not known',
      retry: false,
      outcome: 'unknown',
    },
  };
}

// The fixed envelope with what the run's staging publication is known to have done (published, the engine's own reader -
// native-views.js), when it knows anything: a reader that throws adds nothing.
function fallbackWithPublication(opId, published) {
  const envelope = fallbackEnvelope(opId);
  let facts = null;
  try {
    facts = published();
  } catch {
    facts = null;
  }
  if (facts) envelope.error.publication = facts;
  return envelope;
}

// The closed lists an answer draws from, for the schema a host reads (.github/hosting-package/engine-schema.js): read there, never used here.
const WIRE_LISTS = Object.freeze({ findingCodes: Object.freeze([...FINDING_CODES]), outcomes: OUTCOMES, positioned: POSITIONED });

module.exports = { createSafeProjector, fallbackEnvelope, fallbackWithPublication, ownData, MAX_FINDINGS, MAX_TEXT, MAX_PATH, DROPPED_WARNINGS, WITHHELD_WARNINGS, WIRE_LISTS };
