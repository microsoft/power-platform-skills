'use strict';
// What a request passes before an operation may touch a port, in this order (create-with-profile.js runs it after the input's shape):
//   policy     - the mode profile has the operation 'on'; the request keeps every rule the profile has on; every App Spec feature
//                the request uses is 'on' (contract/request-policy.js decides all three, from the profile's one schema);
//   rollout    - every rollout flag a used feature names is on (scripts/host/feature-flags.js and declared-features.js values,
//                passed in as data by the host; an unknown flag counts as off, as it does there);
//   capability - the host declared the optional capability it needs (a host without a browser cannot verify in one, whatever the
//                policy). Declared, not looked up: the host passes the names of the capabilities it supplies as inert metadata
//                (createEngine's `capabilities` option), so admission never reads a property of the ports.
// The profile is data the engine checks here and nowhere else: operations never see the mode name or a cell.

const { CODES, engineError } = require('./errors.js');
const { decideRequest, policyOnlyIn, notCallableMessage } = require('./contract/request-policy.js');
const { MAX_DEPTH_LIMIT } = require('./support/clone.js');

const CELLS = Object.freeze(['on', 'off', 'later']);
const RULE_CELLS = Object.freeze(['on', 'off']);
// The class of an operation or feature a profile does not have on, as the first word of its reason, so a reader of the profile, of
// describe() or of a refusal sees at once whether the gap is planned or deliberate:
//   [later]       planned: a later change offers it here, once what the reason names exists (a 'later' cell always has this tag);
//   [admin]       an administrator's task, not offered to the profile's callers;
//   [pro-dev]     a developer's tool, not offered to the profile's callers;
//   [not-hosted]  meaningless in a sandbox (it reads or writes a folder or an environment the caller names);
//   [service]     the service around the engine owns it.
// e.g. "[service] the service creates and owns the solution and publisher an app is built into, ...".
const REASON_TAGS = Object.freeze(['later', 'admin', 'pro-dev', 'not-hosted', 'service']);
const reasonTag = (text) => {
  const match = /^\[([a-z-]+)\] \S/.exec(text);
  return match && REASON_TAGS.includes(match[1]) ? match[1] : null;
};
// A profile's whole schema. Anything else at its top level is refused: a cell kept under another key (a nested section, say) is
// a cell nothing reads, so it would silently count as off - or as on.
const SECTIONS = Object.freeze(['name', 'summary', 'operations', 'features', 'rules', 'reasons', 'limits']);
// How much input the snapshot copies (snapshot.js): inputNodes, the values it may hold (a safe integer >= 1); inputDepth, how deep
// it may nest (a safe integer from 1 to clone.js's MAX_DEPTH_LIMIT, or null for no depth bound beyond the node budget).
const LIMITS = Object.freeze(['inputNodes', 'inputDepth']);

/**
 * @typedef {object} Profile
 * @property {string} name
 * @property {string} summary
 * @property {Record<string, 'on'|'off'|'later'>} operations a cell for every operation id the policy knows
 * @property {Record<string, 'on'|'off'|'later'>} features a cell for every App Spec feature
 * @property {Record<string, 'on'|'off'>} rules a switch for every finer rule of contract/request-policy.js
 * @property {Record<string, string>} reasons why a cell is not 'on', why a rule is on, and who runs a policy-only operation (request-policy.js policyOnlyIn) whatever its cell
 * @property {{ inputNodes: number, inputDepth: number|null }} limits how much input the snapshot copies
 */

/**
 * Fails, naming every gap, when the profile is not exactly the one schema: a cell for every known operation id and App Spec
 * feature, a switch for every rule, a reason for each cell that is not 'on' and each rule that is on, and nothing else - so adding
 * an operation, a feature or a rule without deciding it for every mode breaks the build instead of shipping unclassified.
 * @param {Profile} profile
 * @param {{ operations: string[], features: string[], rules: string[] }} known
 */
function assertProfileComplete(profile, known) {
  const problems = [];
  const name = profile && typeof profile.name === 'string' ? profile.name : '(unnamed)';
  const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isMap(profile)) {
    problems.push('a profile is a JSON object');
  } else {
    for (const key of Object.keys(profile)) {
      if (!SECTIONS.includes(key)) problems.push(`'${key}' is not part of a profile \u2014 a profile has exactly ${SECTIONS.join(', ')}; put its cells in those sections`);
    }
    for (const key of ['name', 'summary']) {
      if (typeof profile[key] !== 'string' || !profile[key].trim()) problems.push(`'${key}' must be a non-empty string`);
    }
    for (const key of ['operations', 'features', 'rules', 'reasons', 'limits']) {
      if (!isMap(profile[key])) problems.push(`'${key}' is missing \u2014 add "${key}": { \u2026 } to engine/profiles/${name}.json`);
    }
    if (isMap(profile.limits)) {
      const limits = profile.limits;
      for (const key of Object.keys(limits)) if (!LIMITS.includes(key)) problems.push(`limits '${key}' is not a limit \u2014 a profile's limits are exactly ${LIMITS.join(', ')}`);
      if (!Number.isSafeInteger(limits.inputNodes) || limits.inputNodes < 1) problems.push(`limits 'inputNodes' has ${JSON.stringify(limits.inputNodes)} \u2014 use a whole number of at least 1`);
      if (limits.inputDepth !== null && (!Number.isSafeInteger(limits.inputDepth) || limits.inputDepth < 1 || limits.inputDepth > MAX_DEPTH_LIMIT)) {
        problems.push(`limits 'inputDepth' has ${JSON.stringify(limits.inputDepth)} \u2014 use null, or a whole number from 1 to ${MAX_DEPTH_LIMIT}`);
      }
    }
  }
  const reasons = isMap(profile) && isMap(profile.reasons) ? profile.reasons : {};
  const hasReason = (id) => Object.prototype.hasOwnProperty.call(reasons, id) && typeof reasons[id] === 'string' && !!reasons[id].trim();
  const wantsReason = new Set();
  const check = (section, expected, allowed, what) => {
    const cells = isMap(profile) && isMap(profile[section]) ? profile[section] : {};
    for (const id of expected) {
      if (!Object.prototype.hasOwnProperty.call(cells, id)) {
        problems.push(`${section} '${id}' is not classified \u2014 add "${id}": ${allowed.map((c) => `"${c}"`).join(' | ')} to engine/profiles/${name}.json "${section}"`);
        continue;
      }
      if (!allowed.includes(cells[id])) {
        problems.push(`${section} '${id}' has ${JSON.stringify(cells[id])} \u2014 use ${allowed.map((c) => `"${c}"`).join(' or ')}`);
        continue;
      }
      // A cell that is not on needs a reason, so a refusal can say why; a rule that is on needs one, so a refusal it makes can too.
      // An operation the engine does not run under this profile (policyOnlyIn) needs one even when it is on: the cell decides a request for a host's
      // own writer, and the reason is what says so, in the profile and in describe(), so 'on' is never read as callable here.
      const policyOnly = section === 'operations' && policyOnlyIn(name).includes(id);
      const needs = section === 'rules' ? cells[id] === 'on' : cells[id] !== 'on' || policyOnly;
      if (!needs) continue;
      wantsReason.add(id);
      if (!hasReason(id) && policyOnly && cells[id] === 'on') {
        problems.push(`${section} '${id}' is "on" with no reason \u2014 it is policy only (the engine does not run it), so add "${id}": "<who runs it, and why not the engine>" to "reasons"`);
      } else if (!hasReason(id)) problems.push(`${section} '${id}' is "${cells[id]}" with no reason \u2014 add "${id}": "<why>" to "reasons", so a refusal can say why`);
      else if (section !== 'rules' && cells[id] !== 'on') {
        const tag = reasonTag(reasons[id]);
        const tags = REASON_TAGS.map((t) => `[${t}]`).join(', ');
        if (tag === null) problems.push(`${section} '${id}' is "${cells[id]}" and its reason has no class tag \u2014 start it with one of ${tags} and a space`);
        else if (cells[id] === 'later' && tag !== 'later') problems.push(`${section} '${id}' is "later" but its reason is tagged [${tag}] \u2014 a 'later' cell is planned, so its reason starts with [later]`);
      }
    }
    for (const id of Object.keys(cells)) {
      if (!expected.includes(id)) problems.push(`${section} '${id}' is classified but is not a known ${what} \u2014 remove it, or register it`);
    }
  };
  check('operations', known.operations, CELLS, 'operation');
  check('features', known.features, CELLS, 'App Spec feature');
  check('rules', known.rules, RULE_CELLS, 'rule');
  for (const id of Object.keys(reasons)) {
    if (!wantsReason.has(id)) problems.push(`reasons '${id}' explains nothing: no operation or feature '${id}' is off or later, and no rule '${id}' is on \u2014 remove it`);
  }
  if (problems.length) {
    const error = new Error(`mode profile '${name}' is incomplete:\n  - ${problems.join('\n  - ')}`);
    error.code = CODES.PROFILE_INCOMPLETE;
    error.problems = problems;
    throw error;
  }
}

const findingText = (f) => `${f.code} at ${f.path.length ? f.path.join('/') : 'the top'}`;

/**
 * The one admission path, after the input's snapshot, the operation cell and the input's shape: the profile's operation and variant
 * cells, its rules, each used feature's cell and rollout flag (one decision of contract/request-policy.js), then capabilities. Pure:
 * it reads the snapshot, the profile, the flags and the host's capability metadata - never a port - so a refusal is decided before
 * any port is touched.
 *
 * The decision's codes map onto the engine's like this, so a caller sees one set of codes whatever the profile:
 *   NOT_ENABLED_IN_PROFILE, FEATURE_DISABLED -> the same code, message and details;
 *   SPEC_NOT_OBJECT, SPEC_MALFORMED, REQUEST_MALFORMED -> INVALID_INPUT (the spec's shape, and the per-call facts', are the input's),
 *                                              with the findings as text under details.problems and as structured findings for
 *                                              a safe answer;
 *   HOSTED_* (a rule, or the kinds a server enabled) -> POLICY_REFUSED, with every refusal under details.refusals as
 *                                              { rule, code, message, details } - `code` is the hosted builder's own;
 *   UNKNOWN_OPERATION                        -> cannot happen: only a registered operation gets here, and every registered
 *                                              operation is a known one (create-with-profile.js checks it when it loads).
 * Validating, linting and rendering a spec are decided on their operation cell alone: an author is never refused on a section.
 *
 * @param {{ op: object, input: object, profile: Profile, rollout: Record<string, boolean>, capabilities: string[], variants: string[],
 *   perCall?: { enabledKinds?: string[] } }} request
 * @returns {{ error: import('./errors.js').EngineError } | { notices: object[] }} the first refusal, or the policy's notices
 */
function gate({ op, input, profile, rollout, capabilities, variants, perCall = {} }) {
  const decision = decideRequest(profile, {
    operation: op.id,
    spec: input.spec,
    variants,
    rollout,
    enabledKinds: perCall.enabledKinds,
  });
  if (!decision.allowed) {
    const first = decision.refusals[0];
    if (first.code === CODES.NOT_ENABLED_IN_PROFILE || first.code === CODES.FEATURE_DISABLED) {
      return { error: engineError(first.code, first.message, { details: first.details }) };
    }
    if (first.code === 'SPEC_NOT_OBJECT' || first.code === 'SPEC_MALFORMED' || first.code === 'REQUEST_MALFORMED') {
      const findings = first.code === 'SPEC_NOT_OBJECT' ? [{ code: 'not-an-object', path: ['spec'] }]
        : first.code === 'SPEC_MALFORMED' ? first.details.findings.map((f) => ({ code: f.code, path: ['spec', ...f.path] }))
          : first.details.findings;
      const problems = first.code === 'SPEC_NOT_OBJECT' ? [first.message] : findings.map(findingText);
      return { error: engineError(CODES.INVALID_INPUT, `invalid input for '${op.id}': ${first.message}${first.code === 'SPEC_NOT_OBJECT' ? '' : ` (${problems.join('; ')})`}`, { details: { problems }, safe: { findings } }) };
    }
    return {
      error: engineError(CODES.POLICY_REFUSED, decision.message, {
        details: {
          operation: op.id,
          profile: profile.name,
          refusals: decision.refusals.map((r) => ({ rule: r.rule || null, code: r.code, message: r.message, details: r.details || {} })),
        },
      }),
    };
  }
  return capabilityRefusal(op, input, capabilities) ? { error: capabilityRefusal(op, input, capabilities) } : { notices: decision.notices };
}

/** The first capability an admitted input needs that the host did not declare, as its refusal, or null. */
function capabilityRefusal(op, input, capabilities) {
  // The legacy delegates come last, so a host that lacks a capability is told about that one first, as it always was.
  for (const capability of [...requiredCapabilities(op, input), ...(op.legacy ? [LEGACY] : [])]) {
    if (!capabilities.includes(capability)) return capabilityUnavailable(op, capability, 'which this host did not supply');
  }
  return null;
}

// The name a host uses to say it binds the legacy delegates (`ports.legacy`: the function in scripts/ that app.plan still hands its
// work to). It is declared beside the capabilities, as the same inert metadata, because only a host that has those
// scripts can bind them: a sandboxed host has none, and must be neither offered an operation that needs them nor fail inside one.
// The command line's profile always has them, so `local` needs no declaration (create-with-profile.js readOptions). It is not one of
// CAPABILITIES - describe() does not list it - and it goes away with the last operation that lists legacy members.
const LEGACY = 'legacy';

/** What an operation needs whatever its input: its own capabilities and, while it lists legacy members, the delegates. */
const alwaysNeeded = (op) => (op.legacy ? [...op.capabilities, LEGACY] : op.capabilities);

/**
 * What a host declared, from the names it gave: `capabilities`, those of the known list, in that list's order (what describe() shows),
 * and `declared`, the same with the legacy delegates when the host has them. The command line's own scripts are the delegates, so
 * `local` always has them and its list is not searched for the name; any other host has them only by saying so. A host that hands
 * the one capability object (index.js) says so by handing them, under every profile (`byPresence`): describe() and run() then agree.
 */
function declare(profile, named, known, byPresence = false) {
  const capabilities = Object.freeze(known.filter((name) => named.includes(name)));
  const legacy = (profile.name === 'local' && !byPresence) || named.includes(LEGACY);
  return { capabilities, declared: legacy ? Object.freeze([...capabilities, LEGACY]) : capabilities };
}

// The option key, private to the engine, through which index.js says its names come from the members present (declare above).
const BY_PRESENCE = Symbol('capabilities by presence');

/** The capabilities an admitted input needs: the operation's own, and each input-dependent one whose condition holds. */
function requiredCapabilities(op, input) {
  return [...op.capabilities, ...op.conditionalCapabilities.filter((c) => c.applies(input)).map((c) => c.capability)];
}

function capabilityUnavailable(op, capability, why) {
  return engineError(CODES.CAPABILITY_UNAVAILABLE, `operation '${op.id}' needs the '${capability}' capability, ${why}`, { details: { operation: op.id, capability } });
}

// The names a profile decides that no host can call through the engine under it (contract/request-policy.js policyOnlyIn).
// describe() lists them apart, with the profile's cell and its reason, so a host never reads an 'on' cell as an operation it can run.
const policyOnlyListing = (profile) => policyOnlyIn(profile.name).map((id) => ({ id, cell: profile.operations[id], reason: profile.reasons[id] }));

/**
 * The refusal of a call to a policy-only name, or null for any other name. Such a name is not unknown, and its cell is not decided:
 * whatever the profile says of it, the engine cannot run it, so a stable code of its own says so, with the cell the profile gives it
 * (an 'on' there is a decision for a host's own writer, docs/architecture/hosted-operations.md).
 * @param {unknown} id @param {Profile} profile @param {string[]} callable the ids the profile can call
 */
function notCallable(id, profile, callable) {
  if (!policyOnlyIn(profile.name).includes(/** @type {string} */ (id))) return null;
  const details = { operation: id, profile: profile.name, cell: profile.operations[/** @type {string} */ (id)] };
  return engineError(CODES.OPERATION_NOT_CALLABLE, notCallableMessage(/** @type {string} */ (id), callable), { details });
}

module.exports = { CELLS, RULE_CELLS, REASON_TAGS, reasonTag, SECTIONS, assertProfileComplete, gate, capabilityRefusal, requiredCapabilities, capabilityUnavailable, LEGACY, BY_PRESENCE, alwaysNeeded, declare, policyOnlyListing, notCallable };
