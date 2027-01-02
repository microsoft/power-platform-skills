'use strict';
// The wire of a hosted engine, as one JSON Schema document: what a host may ask each operation, what it can be answered, every error, and
// the ports each call needs. A host that is not written in JavaScript builds and checks its own types against it.
//
//   node .github/hosting-package/engine-schema.js --write     rewrites engine-schema.json beside this file
//   node .github/hosting-package/engine-schema.js --check     exits 1 when that file is not what the engine says now
//
// NOTHING IS WRITTEN TWICE. The operations, their inputs and their answers are read from the very descriptors a run is admitted with and its
// answer is assembled from (engine/operations/registry.js, engine/bindings.js), which ports a call needs from the table admission judges and
// the operation's own row (engine/ports/requirements.js, engine/native-views.js), and every closed list (codes, features, rules, kinds) from the module that owns it. An engine change that
// moves the wire therefore moves this file, and the suite fails until it is written again:
// evals/model-apps/suite/scripts/tests/hosts/hosting-package-schema.test.js.
//
// Two parts the engine has as code and not as data. The shape of an error's `details` (engine/safe-envelope.js REBUILD) is spelled out in
// errorDetails() below, and the same test drives every error code through the engine's own projector. The shape of each port is in
// port-shapes.js, which says how it is held. That is what a generated file can promise: it says what these sources say, and the tests run
// the engine against it. It is no proof that they run every path.
//
// What the schema can not say, so that nobody reads more into it:
//   - a result field that is not `required` is left out when the engine can not state it: a host treats an absent one as NOT KNOWN, never as
//     false, zero or empty. A list is whole, or there is no answer (engine/contract/result-schema.js);
//   - a message is for people. A host decides by `code` and `details` alone;
//   - a request here is what a host SENDS: `op` and `input`, nothing beside them. The engine passes over another member of the request, so
//     the schema is the narrower of the two there, on purpose. For `input` the two agree.

const fs = require('node:fs');
const path = require('node:path');

const ENGINE = path.join(__dirname, '..', '..', 'plugins', 'model-apps', 'engine');
const engine = (file) => require(path.join(ENGINE, ...file.split('/')));

const { createEngine, createEngineUrl, CODES, PROFILES } = engine('index.js');
const { findChecked } = engine('operations/registry.js');
const HOSTED = engine('hosted-operations.js');
const { resultSchema, answerSchema, describedInput } = engine('bindings.js');
const { UNSUPPORTED_RESULT } = engine('contract/unsupported-items.js');
const { MAX_LIST, MAX_PLACES } = engine('contract/result-schema.js');
const { RULE_CODES, KIND_CODE, KINDS_RULE, RULES, KINDS, REFUSAL_MESSAGES, NOTICE_MESSAGES, OPERATION_VARIANTS } = engine('contract/request-policy.js');
const { SPEC_FEATURES } = engine('contract/spec-features.js');
const { SESSION_FAULT_CODES } = engine('errors.js');
const { SERVICES } = engine('services.js');
const { hostedRun } = engine('native-views.js');
const { DEFINITIONS, GUID, invocationOf } = require('./port-shapes.js');
const { NATIVE_CAPABILITY_NAMES, RUN_VIEWS } = engine('support/capability-names.js');
const { ADMISSION, LATER, PREDICATES } = engine('ports/requirements.js');
const { MAX_FINDINGS, MAX_PATH, DROPPED_WARNINGS, WITHHELD_WARNINGS, WIRE_LISTS } = engine('safe-envelope.js');
const SDK_CODES = engine('sdk-safe-codes.json');

const FILE = path.join(__dirname, 'engine-schema.json');
const PROFILE = PROFILES.hosting;
const COMMAND = 'node .github/hosting-package/engine-schema.js --write';

// --- small makers. Every object is closed: a member the engine starts to send is a change of the wire, not a surprise for the host.
const text = { type: 'string' };
const count = { type: 'integer', minimum: 0 };
// How many things of one kind one entry stands for (safe-envelope.js `grouped`).
const together = { type: 'integer', minimum: MAX_PLACES + 1, description: 'how many of this kind there are, when they are named together; without it the entry is one' };
const flag = { type: 'boolean' };
const oneOf = (values) => ({ enum: [...values] });
const closed = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const ref = (name) => ({ $ref: `#/$defs/${name}` });

// The operations a host can call today: what a hosted engine with every service describes. Never a list of its own here.
function callable() {
  const described = createEngine({ profile: PROFILE.name, url: createEngineUrl(), pluginVersion: '99.0.0' }).describe().operations;
  return described.map(({ id, mutates }) => ({ ...findChecked(id, HOSTED).record, mutates }));
}

// An operation's input in the engine's small shape (engine/input-shape.js: `type` a name, a list of names or 'any'; `enum`) as JSON Schema.
// A property that exists only for a variant this profile refuses is `false`: 'spec.lint.appDir' is the variant of the property `appDir`.
function inputSchema(op) {
  const shape = describedInput(op, true);
  const refused = new Set((op.variants || []).filter((v) => PROFILE.operations[v.id] !== 'on').map((v) => v.id.split('.').at(-1)));
  const properties = Object.fromEntries(Object.entries(shape.properties).map(([name, p]) => [name, refused.has(name) ? false
    : { ...(p.type === 'any' ? {} : { type: p.type }), ...(p.enum ? { enum: p.enum } : {}), description: p.description }]));
  if (op.admit && !op.inputRules) throw new Error(`'${op.id}' refuses inputs by code alone: state its rules as data (operations/registry.js inputRules)`);
  // `input` is taken only where the input `by` is `is`, and not beside `without`.
  const rules = (op.inputRules || []).filter((rule) => !refused.has(rule.input)).map(({ input, by, is, without }) => ({
    if: { required: [input] }, then: { properties: { [by]: { const: is }, ...(without === undefined || refused.has(without) ? {} : { [without]: false }) } },
  }));
  return { ...closed(properties, shape.required), ...(rules.length ? { allOf: rules } : {}) };
}

// The findings record of a diagnostic list (safe-envelope.js bounded): the first MAX_FINDINGS, and the real number.
// A finding of the spec's gates also says in words what is wrong and what to do (engine/contract/finding-rules.js explain). `rule` is left out where no
// gate names one. It is no closed list here: a check can be added in any version, and a host that does not know its name has the words.
const plain = (codes) => closed({ code: oneOf(codes), path: ref('path') }, ['code', 'path']);
const worded = (codes) => closed({
  code: oneOf(codes), rule: { type: 'string', pattern: '^[a-z][a-z-]*\\.[a-z][a-z-]*$', description: 'the name of the check, for a log; a later version can have others' },
  path: ref('path'), related: { type: 'array', minItems: 1, items: ref('path'), description: 'the other places it is about' }, message: { type: 'string', minLength: 1 },
}, ['code', 'path', 'message']);
const findings = (items) => closed({ findings: { type: 'array', maxItems: MAX_FINDINGS, items }, count, truncated: flag }, ['findings', 'count', 'truncated']);
// textFinding names the gate that found a line, so a list declared for the App Spec carries the lint's codes too.
const FOUND = { SPEC: (severity) => worded([`SPEC_${severity}`, `LINT_${severity}`]), VERIFY: () => plain(['VERIFY_ERROR']) };

// A result descriptor (engine/contract/result-schema.js, "Descriptors") as JSON Schema: what `assemble` makes of it, not what a run gives it.
const REQUESTED = { json: {}, guid: { type: 'string', pattern: GUID }, text: { type: 'string', minLength: 1 }, record: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } } };
function resultOf(d) {
  if (d.type === 'object') {
    const shape = closed(Object.fromEntries(Object.entries(d.fields).map(([name, field]) => [name, resultOf(field)])), d.always);
    if (!d.only) return shape;
    // Each field that is there exactly for some values of `by`: required there, and not taken anywhere else.
    const { by, of } = d.only;
    return { ...shape, allOf: [...new Set(Object.values(of).flat())].map((name) => ({
      if: { properties: { [by]: { enum: Object.keys(of).filter((value) => of[value].includes(name)) } } }, then: { required: [name] }, else: { properties: { [name]: false } },
    })) };
  }
  if (d.type === 'list' && d.items) return { type: 'array', maxItems: d.max || MAX_LIST, items: resultOf(d.items) };
  if (d.text === 'requested') return REQUESTED[d.type];
  if (d.text === 'diagnostic') {
    if (d.project === 'count') return count;
    if (d.project === 'findings') return findings(FOUND[d.source](d.severity || 'ERROR'));
    return { const: d.project === 'presence' ? true : d.code };
  }
  if (d.type === 'boolean') return flag;
  if (d.type === 'count') return count;
  if (d.type === 'scalar') return { type: ['string', 'number'] };
  // A withheld authored text is answered as its code, which is text too.
  if (d.type === 'string') return d.registry ? oneOf(d.registry) : text;
  throw new TypeError(`no JSON Schema for the result descriptor ${JSON.stringify(d)}`);
}

// Each code's `details` (safe-envelope.js REBUILD); null for a code that has none.
function errorDetails() {
  const operation = text;
  const profile = { const: PROFILE.name };
  const cell = oneOf(['off', 'later']);
  const rolledOut = SPEC_FEATURES.filter((f) => f.rollout);
  const notEnabled = (extra) => closed({ operation, ...extra, profile, cell, reason: text }, ['operation', ...Object.keys(extra), 'profile', 'cell']);
  const feature = notEnabled({ feature: oneOf(SPEC_FEATURES.map((f) => f.key)) });
  const disabled = closed({ operation, feature: oneOf(rolledOut.map((f) => f.key)), flag: oneOf(rolledOut.map((f) => f.rollout)) }, ['operation', 'feature', 'flag']);
  const position = { section: oneOf(WIRE_LISTS.positioned), index: count, rows: count };
  const refusal = (rule, code, details) => closed({ rule, code, message: text, details, count: together }, ['rule', 'code', 'message', 'details']);
  return {
    [CODES.UNKNOWN_OPERATION]: null,
    [CODES.OPERATION_NOT_CALLABLE]: closed({ operation, profile, cell: oneOf(['on', 'off', 'later']) }, ['operation', 'profile', 'cell']),
    [CODES.INVALID_INPUT]: findings(plain([...WIRE_LISTS.findingCodes, 'invalid'])),
    [CODES.SPEC_INVALID]: findings(worded(['SPEC_ERROR'])),
    [CODES.PLAN_REFUSED]: findings(worded(['SPEC_ERROR'])),
    [CODES.POLICY_REFUSED]: closed({
      operation, profile,
      refusals: { type: 'array', minItems: 1, maxItems: MAX_LIST, items: { oneOf: [
        refusal(oneOf([...RULES, KINDS_RULE]), oneOf([...Object.values(RULE_CODES), KIND_CODE]), closed({
          ...position, columnIndex: count, kind: oneOf(KINDS), aspect: oneOf(Object.keys(REFUSAL_MESSAGES[RULE_CODES.existingTableUnchanged])), filterLength: count, maxRows: count,
        })),
        refusal({ const: null }, { const: CODES.NOT_ENABLED_IN_PROFILE }, feature),
        refusal({ const: null }, { const: CODES.FEATURE_DISABLED }, disabled),
      ] } },
    }, ['operation', 'profile', 'refusals']),
    [CODES.NOT_ENABLED_IN_PROFILE]: { oneOf: [notEnabled({}), feature, notEnabled({ variant: oneOf(OPERATION_VARIANTS) })] },
    [CODES.FEATURE_DISABLED]: disabled,
    // An operation that is on declares no port of the older kind, but the projector takes those names too; the native ones are what a call meets.
    [CODES.CAPABILITY_UNAVAILABLE]: closed({ operation, capability: oneOf(NATIVE_CAPABILITY_NAMES) }, ['operation', 'capability']),
    [CODES.SERVICE_UNAVAILABLE]: closed({ operation, service: oneOf(SERVICES) }, ['operation', 'service']),
    [CODES.IDENTITY_CHANGED]: null,
    [CODES.NOT_PLAIN_DATA]: null,
    // Three failures under one code: the SDK's own, a refused read of the run's session, and any other, which has no details.
    [CODES.OPERATION_FAILED]: { optional: { oneOf: [
      closed({ sdkCode: oneOf(Object.keys(SDK_CODES)), statusCode: { type: 'integer', minimum: 100, maximum: 599 }, unknown: { const: true }, transient: flag, recoverable: flag }, ['sdkCode']),
      closed({ faultCode: oneOf(SESSION_FAULT_CODES) }, ['faultCode']),
    ] } },
  };
}

function errorSchemas() {
  return Object.fromEntries(Object.entries(errorDetails()).map(([code, details]) => {
    const optional = details !== null && details.optional;
    return [`error.${code}`, closed({ code: { const: code }, message: text, retry: flag, outcome: oneOf(WIRE_LISTS.outcomes), ...(details === null ? {} : { details: optional || details }) },
      ['code', 'message', 'retry', 'outcome', ...(details === null || optional ? [] : ['details'])])];
  }));
}

// What a host hands with a call of `op`, by the engine's own tables: `ports` before anything is read, `later` once a named condition is known.
// `credentials` is no port: it is what the http port is signed with, so it is said there (`signing`). A run that changes nothing may be signed
// by the host (engine/transport/host-signed-run.js); a write never is.
// `RUN_VIEWS` (the cancel signal and the URL parser) are no requirement of that table and are needed by every native run all the same.
function portsOf(op) {
  const services = [...op.services.map((service) => ({ service })), ...op.conditionalServices.flatMap((c) => c.services.map((service) => ({ service, when: c.when })))];
  if (!op.native) return { services, invocation: [], ports: [], later: [] };
  if (op.views.includes('staging.open')) throw new Error(`'${op.id}' publishes through the host's staging: say what its answers tell of that publication (safe-envelope.js fallbackWithPublication) here first`);
  const run = hostedRun(op.id);
  const facts = { input: run.input, profile: PROFILE.name, localRecordFeatures: false };
  const ofTheHost = ({ need, when }) => PREDICATES[when].test(facts) && need.capability !== 'credentials' && !(run.scratch === 'memory' && need.capability === 'storage' && need.purpose === 'scratch');
  const said = (need) => (need.capability === 'http' ? { ...need, access: op.mutates ? 'write' : 'read', signing: op.mutates ? ['engine'] : ['engine', 'host'] } : { ...need });
  return {
    services,
    invocation: [...run.invocation],
    ports: [...ADMISSION[op.id].needs.filter(ofTheHost).map(({ need }) => said(need)), ...RUN_VIEWS.map((capability) => ({ capability }))],
    later: LATER[op.id].needs.filter(({ when }) => !PREDICATES[when].reads.includes('profile')).map(({ need, when, after }) => ({ ...need, when, at: after })),
  };
}

/** The whole document. */
function engineSchema() {
  const ops = callable();
  const codes = Object.keys(errorDetails());
  const defs = {
    // A path names parts of a request or a spec the engine knows; any other word of the caller is '*' (safe-envelope.js path).
    path: { type: 'array', maxItems: MAX_PATH, items: { type: ['string', 'integer'] } },
    notice: closed({ code: oneOf(Object.keys(NOTICE_MESSAGES)), message: text, details: closed({ section: oneOf(WIRE_LISTS.positioned), index: count, rows: count }), count: together }, ['code', 'message', 'details']),
    ...errorSchemas(),
    error: { oneOf: codes.map((code) => ref(`error.${code}`)) },
  };
  const failed = (op) => closed({ ok: { const: false }, op, result: { const: null }, warnings: { type: 'array', maxItems: 1, items: { const: DROPPED_WARNINGS } }, error: ref('error'), policyNotices: { type: 'array', items: ref('notice') } }, ['ok', 'op', 'result', 'warnings', 'error']);
  if (ops.some((op) => op.native)) Object.assign(defs, DEFINITIONS);
  for (const op of ops) {
    if (op.native) {
      const { ports, invocation } = portsOf(op);
      defs[`invocation.${op.id}`] = invocationOf(op.id, ports.map((p) => p.capability), invocation, hostedRun(op.id).selection);
    }
    const early = (op.uses || []).includes('unsupported') ? { UNSUPPORTED_RESULT } : null;
    defs[`request.${op.id}`] = closed({ op: { const: op.id }, input: inputSchema(op) }, ['op', 'input']);
    if (!resultSchema(op, true).always) throw new Error(`'${op.id}' does not say which fields its answer always has (engine/contract/result-schema.js, \`always\`)`);
    defs[`result.${op.id}`] = resultOf(answerSchema(resultSchema(op, true), early));
    defs[`answer.${op.id}`] = { oneOf: [
      closed({ ok: { const: true }, op: { const: op.id }, result: ref(`result.${op.id}`), warnings: { type: 'array', maxItems: 1, items: { const: WITHHELD_WARNINGS } }, policyNotices: { type: 'array', items: ref('notice') } }, ['ok', 'op', 'result', 'warnings']),
      failed({ const: op.id }),
    ] };
  }
  // A request for anything else is refused: its name when the policy knows it, else null.
  defs['answer.refused'] = failed({ type: ['string', 'null'] });
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'urn:model-apps-hosting:engine-wire:1',
    $comment: `Generated from plugins/model-apps/engine by ${COMMAND}. Do not edit by hand. A result field that is not required is left out when the engine can not state it: treat it as not known.`,
    title: 'model-apps engine, hosting profile: requests, answers, errors and ports',
    oneOf: ops.map((op) => ref(`request.${op.id}`)),
    'x-operations': Object.fromEntries(ops.map((op) => [op.id, { kind: op.mutates ? 'write' : op.native ? 'read' : 'pure', ...portsOf(op) }])),
    $defs: defs,
  };
}

const render = () => `${JSON.stringify(engineSchema(), null, 1)}\n`;
// A Windows checkout holds the file with CRLF; its text is compared, not its line ends.
const committed = () => (fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n') : null);

function main(argv) {
  if (argv.length !== 1 || !['--write', '--check'].includes(argv[0])) {
    process.stderr.write(`usage: ${COMMAND.replace('--write', '(--write | --check)')}\n`);
    return 2;
  }
  const next = render();
  if (next === committed()) return 0;
  if (argv[0] === '--write') {
    fs.writeFileSync(FILE, next);
    return 0;
  }
  process.stderr.write(`engine-schema.json is not what the engine says now. Run \`${COMMAND}\`, look at what changed for a host, and commit it.\n`);
  return 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { engineSchema, errorDetails, render, committed, FILE, COMMAND };
