'use strict';
// Profile agreement of the engine's authoring operations (spec.validate, spec.lint, spec.render): the same App Spec and request
// answered under `local` (the command line's engine, full diagnostics) and `hosting` (safe diagnostics) must agree on the
// verdict, on the number, codes and paths of the findings, and on every authored text (the preview, the wireframes and the
// document, byte for byte). Where `hosting` refuses what `local` allows, the refusal must be one of the named refusal codes.
// An answer that is not a complete envelope for the operation asked never agrees, and an operation that throws under both
// profiles is a crash, not an agreement. One field is the hosting answer's alone, and required there: `unsupported`, the list of
// what a build of the spec would be refused for (engine/contract/unsupported-items.js). `local` refuses nothing, so it has none.
//
// Shared by the plugin's own test (scripts/tests/engine-core/engine-profile-agreement.test.js, a few specs in Node) and the two-host parity eval
// (evals/model-apps/engine, every App Spec, and the hosting profile in a strict realm as well), so the two judge alike.
//
// A hosted engine turns each validator or lint line into a finding { code, rule?, path, related?, message } in words of its own
// (engine/contract/finding-rules.js), never the line's text. What each `local` line says of its finding is derived here from the line
// itself, and not by asking the engine: a finding that was dropped, reordered or misfiled is then a difference here instead of being
// reproduced on both sides. A line names the gate, and at most the section it is about; the finding's path goes on from there:
//   in a result's errors/warnings (the lint report and the validator's answer name the gate that found each line):
//     "schema: entities[1].columns: ..."  -> { code: 'SPEC_<severity>', path: ['entities', 1] }
//     "lint: forms: ..."                  -> { code: 'LINT_<severity>', path: ['forms'] }
//     "app.name is required"              -> { code: 'SPEC_<severity>', path: ['app'] }
//   in a refused spec's error details (validator lines only):  "entities[0]: ..." -> { code: 'SPEC_ERROR', path: ['entities', 0] }
//   a line that does not start with a top-level App Spec section has the path [], which any path goes on from.

const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
const { VALIDATION_PROFILES } = require('../../../../../../plugins/model-apps/engine/operations/spec-validate.js');
const { TOP_LEVEL_KEYS } = require('../../../../../../plugins/model-apps/engine/contract/spec-features.js');
const { MAX_FINDINGS, WITHHELD_WARNINGS } = require('../../../../../../plugins/model-apps/engine/safe-envelope.js');
const { createNodeEngine, rolloutFlags } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { pluginVersion } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');

// The refusals a `hosting` answer may give where `local` answers: a profile cell that is off, a rule of the hosting policy, a
// feature whose rollout flag is off. Anything else where `local` succeeded is a difference.
const NAMED_REFUSALS = new Set(['NOT_ENABLED_IN_PROFILE', 'POLICY_REFUSED', 'FEATURE_DISABLED']);

/** The requests every App Spec is put through: validate under each strictness profile, lint, and the three renders. */
function operationsFor(spec) {
  return [
    ...VALIDATION_PROFILES.map((profile) => ({ label: `spec.validate ${profile}`, request: { op: 'spec.validate', input: { spec, profile } } })),
    { label: 'spec.lint', request: { op: 'spec.lint', input: { spec } } },
    // The document's environment section reads a live environment (the environment port), which neither engine is given here,
    // so the doc is rendered without `envUrl`, as the command line renders it when it is not given one.
    ...['app', 'form', 'doc'].map((view) => ({ label: `spec.render ${view}`, request: { op: 'spec.render', input: { spec, view } } })),
  ];
}
const OPERATION_COUNT = operationsFor(null).length;
const OPERATION_LABELS = Object.freeze(operationsFor(null).map((o) => o.label));

// The result each operation answers when it succeeds, field by field. 'lines' is a validator or lint list: an array of strings
// under `local`, the bounded findings object under `hosting`. An answer with a field missing, an extra field or a field of
// another type is incomplete, and two incomplete answers never agree, however alike they are.
const VALIDATE_RESULT = { ok: 'boolean', profile: 'string', errors: 'lines', warnings: 'lines' };
const RESULT_SHAPE = Object.freeze({
  ...Object.fromEntries(VALIDATION_PROFILES.map((profile) => [`spec.validate ${profile}`, VALIDATE_RESULT])),
  'spec.lint': { ...VALIDATE_RESULT, schemaVersion: 'number' },
  'spec.render app': { view: 'string', text: 'string' },
  'spec.render form': { view: 'string', text: 'string' },
  'spec.render doc': { view: 'string', markdown: 'string', gaps: 'array' },
});

// The field only a hosting answer has: a list whose items each say what, where, why and what to do.
const HOSTING_ONLY = 'unsupported';
const isUnsupportedList = (v) => Array.isArray(v) && v.every((u) => u !== null && typeof u === 'object' && typeof u.code === 'string'
  && typeof u.id === 'string' && Array.isArray(u.path) && typeof u.message === 'string' && Array.isArray(u.options) && u.options.length > 0);

// The code of a failure the operation itself threw (a renderer or validator that crashed on a malformed spec): it is not an
// answer the two profiles can agree on, so where both crash agree() says 'crash', never 'equal'.
const CRASH = 'OPERATION_FAILED';

// Every failure carries these (errors.js engineError; safe-envelope.js rebuilds the same four), with `outcome` one of OUTCOMES.
const FAILURE_FIELDS = Object.freeze(['code', 'message', 'retry', 'outcome']);
const OUTCOMES = Object.freeze(['nothing', 'partial', 'unknown']);
// The result field that names the question a request asked (the second word of its label): a render answers the view asked
// for, a validation the profile asked under. The right answer to another question is not an answer.
const DISCRIMINATOR = Object.freeze({ 'spec.render': 'view', 'spec.validate': 'profile' });

// ---------------------------------------------------------------------------------------------------------------------------
// The comparison.

const SECTION_AT = /^([A-Za-z][A-Za-z0-9]*)(?:\[(\d{1,6})\])?/;
const SOURCE = /^(schema|lint): /;
function sectionPath(text) {
  const at = SECTION_AT.exec(text);
  if (!at || !TOP_LEVEL_KEYS.includes(at[1])) return [];
  return at[2] === undefined ? [at[1]] : [at[1], Number(at[2])];
}
/** The finding a result line should be: the gate it names (schema or lint; schema when it names none) and its section. */
function expectedFinding(line, severity) {
  const text = typeof line === 'string' ? line : '';
  const source = SOURCE.exec(text);
  return { code: `${source && source[1] === 'lint' ? 'LINT' : 'SPEC'}_${severity}`, path: sectionPath(source ? text.slice(source[0].length) : text) };
}
/** The finding a refused spec's validator line should be. */
const expectedSpecFinding = (line) => ({ code: 'SPEC_ERROR', path: sectionPath(typeof line === 'string' ? line : '') });
const FINDING_FIELDS = ['code', 'rule', 'path', 'related', 'message'];
const isText = (v) => typeof v === 'string' && v.trim() !== '';
// Whether a hosted finding is a whole one and the one the line should be: of the same gate, and at the line's section or inside it.
const fitsLine = (finding, { code, path }) => finding !== null && typeof finding === 'object' && Object.keys(finding).every((key) => FINDING_FIELDS.includes(key))
  && finding.code === code && Array.isArray(finding.path) && same(finding.path.slice(0, path.length), path) && isText(finding.message) && (finding.rule === undefined || isText(finding.rule));
// Whether a hosted findings record is the one of these lines: one finding a line, in their order, as many as an answer shows, and the real number.
const foundAs = (record, lines, make) => isFindings(record) && record.count === lines.length && record.truncated === (lines.length > MAX_FINDINGS)
  && record.findings.length === Math.min(lines.length, MAX_FINDINGS) && record.findings.every((finding, i) => fitsLine(finding, make(lines[i])));
const isFindings = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.findings) && 'count' in v && 'truncated' in v;
const SEVERITY = { errors: 'ERROR', warnings: 'WARNING' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const brief = (v) => {
  const t = JSON.stringify(v);
  return t === undefined ? 'undefined' : t.length > 160 ? `${t.slice(0, 160)}…` : t;
};

/**
 * What is wrong with one answer to the operation `label`, or null when it is a complete envelope: { ok, op, warnings } with
 * `op` the operation asked for, and either a result of that operation's shape (RESULT_SHAPE) answering the question asked (the
 * view a render was asked for, the profile a validation was asked under), or a null result and an error of the failure schema
 * (errors.js: a code, a message, a Boolean `retry` and an `outcome`).
 * `side` is 'local' or 'hosting': it decides what a 'lines' field must hold.
 */
function envelopeProblem(answer, label, side) {
  const r = answer && answer.r;
  if (r === null || typeof r !== 'object' || Array.isArray(r)) return `no envelope (${brief(r)})`;
  if (typeof r.ok !== 'boolean') return `ok is ${brief(r.ok)}`;
  const [op, asked] = label.split(' ');
  if (r.op !== op) return `op is ${brief(r.op)}`;
  if (!Array.isArray(r.warnings)) return `warnings is ${brief(r.warnings)}`;
  if (!r.ok) {
    const e = r.error;
    if (e === null || typeof e !== 'object' || typeof e.code !== 'string' || !e.code) return `a failure with no error code (${brief(e)})`;
    const missing = FAILURE_FIELDS.filter((key) => !(key in e));
    if (missing.length) return `a failure without the failure fields: ${missing.join(', ')} (${brief(e)})`;
    if (typeof e.message !== 'string') return `error.message is not a string: ${brief(e.message)}`;
    if (typeof e.retry !== 'boolean') return `error.retry is not a Boolean: ${brief(e.retry)}`;
    if (!OUTCOMES.includes(e.outcome)) return `error.outcome is ${brief(e.outcome)}, not one of ${OUTCOMES.join(', ')}`;
    return r.result === null ? null : `a failure with a result (${brief(r.result)})`;
  }
  const shape = RESULT_SHAPE[label];
  const result = r.result;
  if (!shape) return `no result shape is known for ${label}`;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return `no result (${brief(result)})`;
  if (side === 'hosting' && !isUnsupportedList(result[HOSTING_ONLY])) return `result.${HOSTING_ONLY} is not the list of what a build would be refused for: ${brief(result[HOSTING_ONLY])}`;
  const fields = Object.keys(result).filter((key) => side === 'local' || key !== HOSTING_ONLY).sort();
  if (!same(fields, Object.keys(shape).sort())) return `result fields ${brief(fields)}, expected ${brief(Object.keys(shape).sort())}`;
  for (const [key, type] of Object.entries(shape)) {
    const v = result[key];
    const fits = type === 'lines' ? (side === 'local' ? Array.isArray(v) && v.every((line) => typeof line === 'string') : isFindings(v))
      : type === 'array' ? Array.isArray(v) : typeof v === type;
    if (!fits) return `result.${key} is not ${type === 'lines' ? `${side} lines` : type}: ${brief(v)}`;
  }
  const discriminator = DISCRIMINATOR[op];
  if (discriminator && result[discriminator] !== asked) return `result.${discriminator} is ${brief(result[discriminator])}, asked ${brief(asked)}`;
  return null;
}

/**
 * Compare one `local` answer with one `hosting` answer to the operation `label` (an entry of OPERATION_LABELS). Returns
 * { status: 'equal' }; { status: 'refused', code } (a named refusal where `local` answered); { status: 'crash', message } (both
 * failed with OPERATION_FAILED: the operation threw on both, which the caller must account for itself, by the error `local`
 * reports); or { status: 'differ', reason }, which an incomplete answer on either side always is.
 */
function agree(local, hosting, label) {
  if (local.rejected || hosting.rejected) return { status: 'differ', reason: `a run rejected: local ${brief(local.rejected)}, hosting ${brief(hosting.rejected)}` };
  for (const [side, answer] of [['local', local], ['hosting', hosting]]) {
    const problem = envelopeProblem(answer, label, side);
    if (problem) return { status: 'differ', reason: `incomplete ${side} answer: ${problem}` };
  }
  const [l, h] = [local.r, hosting.r];
  if (l.ok && !h.ok && NAMED_REFUSALS.has(h.error && h.error.code)) return { status: 'refused', code: h.error.code };
  const verdict = (e) => `ok=${e.ok}${e.ok ? '' : ` (${e.error.code})`}`;
  if (l.ok !== h.ok) return { status: 'differ', reason: `verdict: local ${verdict(l)}, hosting ${verdict(h)}` };
  if (l.op !== h.op) return { status: 'differ', reason: `op: local ${brief(l.op)}, hosting ${brief(h.op)}` };
  if (!l.ok) {
    for (const key of ['code', 'outcome', 'retry']) {
      if (l.error[key] !== h.error[key]) return { status: 'differ', reason: `error.${key}: local ${brief(l.error[key])}, hosting ${brief(h.error[key])}` };
    }
    // A spec the operation refuses carries the validator's lines; the safe answer, a finding for each. Any other failure's
    // message is free text under `local` and a fixed sentence under `hosting` by design, so only its code is compared.
    const lines = l.error.details && Array.isArray(l.error.details.errors) ? l.error.details.errors : null;
    if (lines && !foundAs(h.error.details, lines, expectedSpecFinding)) {
      return { status: 'differ', reason: `error.details: local ${lines.length} line(s) ${brief(lines.slice(0, 3))}, hosting ${brief(h.error.details)}` };
    }
    return l.error.code === CRASH ? { status: 'crash', message: l.error.message } : { status: 'equal' };
  }
  // A safe answer never carries an operation's free-text warnings: it carries the one fixed note that there were some.
  const withheld = l.warnings.length ? [WITHHELD_WARNINGS] : [];
  if (!same(h.warnings, withheld)) return { status: 'differ', reason: `warnings: local gave ${l.warnings.length}, hosting carries ${brief(h.warnings)}` };
  const keys = Object.keys(h.result).filter((key) => key !== HOSTING_ONLY);
  if (!same([...keys].sort(), Object.keys(l.result).sort())) return { status: 'differ', reason: `result fields: local ${brief(Object.keys(l.result))}, hosting ${brief(keys)}` };
  for (const key of keys) {
    const [lv, hv] = [l.result[key], h.result[key]];
    if (isFindings(hv) && Array.isArray(lv)) {
      if (!SEVERITY[key]) return { status: 'differ', reason: `result.${key}: a findings field this comparison has no severity for` };
      if (!foundAs(hv, lv, (line) => expectedFinding(line, SEVERITY[key]))) {
        return { status: 'differ', reason: `result.${key}: local ${lv.length} line(s) ${brief(lv.slice(0, 3))}, hosting ${brief(hv)}` };
      }
    } else if (!same(lv, hv)) {
      // Everything else is authored text (the preview, the wireframes, the document) or an engine value: byte for byte.
      return { status: 'differ', reason: `result.${key}: local ${brief(lv)}, hosting ${brief(hv)}` };
    }
  }
  return { status: 'equal' };
}

/** One engine's answer to a request: { r: the envelope, warnings: what onWarning was told }, or { rejected } if run() threw. */
async function answer(engine, request) {
  const warnings = [];
  try {
    const r = await engine.run(request, { onWarning: (w) => warnings.push(w) });
    return { r, warnings };
  } catch (e) {
    return { rejected: String(e && e.message) };
  }
}

/**
 * The two profiles in Node, given the same rollout flags (the committed ones, no environment override) so a feature switch is
 * never the difference between them:
 *   local    the command line's engine (scripts/host/engine-node-core.js createNodeEngine) with no port: these operations need
 *            none;
 *   hosting  the engine required in Node, given the Node host's own services (scripts/host/node/url.js).
 */
function createProfileEngines({ rollout = rolloutFlags({}), version = pluginVersion() } = {}) {
  const hosting = createEngine({}, { profile: 'hosting', services: { url: createNodeUrl(), facts: { pluginVersion: version } }, rollout });
  const local = createNodeEngine({ profile: 'local', capabilities: [], env: {} });
  return { rollout, version, local: (request) => answer(local, request), hosting: (request) => answer(hosting, request) };
}

module.exports = {
  NAMED_REFUSALS, OPERATION_COUNT, OPERATION_LABELS, RESULT_SHAPE, CRASH, operationsFor, envelopeProblem, agree, expectedFinding,
  createProfileEngines, answer,
};
