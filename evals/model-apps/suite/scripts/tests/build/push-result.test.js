'use strict'; // @test area=build layer=unit kind=behaviour
// THE PUSH RESULT ADAPTER, OUTCOME BY OUTCOME (engine/transport/push-result.js).
//
// A newer SDK answers a push with a typed `outcome` (saved, adopted, unchanged, refused, failed, partial, unknown, and for a batch
// item notAttempted) instead of the `saved` flag the plugin reads. Each outcome, with each local recording state its declaration
// allows, is answered here per entry point — single (pushArtifact, pushPrepared: may throw) and item (pushAll, enrichDefaultViews
// results: never throws) — against the rule the adapter's head comment states. These are TABLE tests: the result objects are
// written here. Which rows a real bundle also produces is push-result-differential.test.js.
//
// The adapter is made in the typed mode for these rows, as it is for a bundle that answers typed outcomes. Made over the vendored
// bundle it is inert: everything it is given is returned as the same object (and the facade never calls it).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const SDK_CORE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const { WorkspaceManifestNotRecordedError: _typedOnly, ...LEGACY } = SDK_CORE;
const { createPushResultAdapter, answersTypedOutcomes, BY_VALUE_CODES } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { retryPolicyFor, RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { pushFailed, requireSuccessfulPush } = require('../../../../../../plugins/model-apps/scripts/host/push-outcome.js');
const { partialEnrichment } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-enrichment.js');
const { writeOutcome } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');

const A = createPushResultAdapter(SDK_CORE, { typed: true });
const ID = '00000000-0000-0000-0000-0000000000aa';
const base = { type: 'view', id: ID };
const coded = (code, message = code, extra = {}) => Object.assign(new SDK_CORE.SdkError(code, message), extra);
const serviceError = (status) => Object.assign(new SDK_CORE.SdkError('CONNECTION_ERROR', `HTTP ${status}`), { statusCode: status });
const timedOut = () => Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
// The newer SDK's own local error for a save it could not record: PUSH_SAVED_NOT_RECORDED, the disk's failure as its cause.
const savedNotRecorded = (cause = timedOut()) => Object.assign(coded('PUSH_SAVED_NOT_RECORDED', 'saved but not recorded'), { cause });
const local = (error) => ({ kind: 'notRecorded', error });
const RECORDED = { kind: 'recorded' };
const NOT_ATTEMPTED = { kind: 'notAttempted' };
const COMPLETE = { kind: 'complete' };
const NOT_REQUESTED = { kind: 'notRequested' };
const EFFECT = { phase: 'content', operation: 'update', targetId: ID };
const legacyFields = (row) => JSON.parse(JSON.stringify(row));
const enrichArgs = (options) => ['new_task', [{ name: 'new_name' }], options];
const DEFERRED = enrichArgs({ publish: false });

// Every outcome × recording state the newer SDK's types allow (the declaration test below derives the pairs from its .d.ts and
// fails on one with no row), with what each entry point answers. `single`/`item` are either a resolved legacy row
// { saved, shipped?, adoptedExisting?, code?, publishKind?, warns? } or { throws: <code> }; `final` asks that the error be
// transient:false with facts saying resend:'never'; `same`/`cause` name the SDK's own error object the answer must carry.
const CASES = [
  { name: 'saved · recorded, follow-up complete', result: { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: { kind: 'verified' } },
    single: { saved: true, shipped: true }, item: { saved: true, shipped: true } },
  { name: 'saved · recorded, follow-up partial (a step after the save was refused)', result: { ...base, outcome: 'saved', local: RECORDED, followUp: { kind: 'partial', error: new Error('pin refused'), effects: [EFFECT] }, publish: NOT_REQUESTED },
    single: { saved: true, warns: /pin refused/ }, item: { saved: true, warns: /pin refused/ } },
  { name: 'saved · recorded, follow-up and publish unanswered — the save stands, the publish is neither failed nor shipped: its effect is unknown', result: { ...base, outcome: 'saved', local: RECORDED, followUp: { kind: 'unknown', error: new Error('publish lost'), knownEffects: [] }, publish: { kind: 'unknown', error: new Error('publish lost') } },
    single: { saved: true, warns: /publish went unanswered.*not known/, publishKind: 'unknown' }, item: { saved: true, warns: /publish went unanswered.*not known/, publishKind: 'unknown' } },
  { name: 'saved · notRecorded (the SDK\u2019s PUSH_SAVED_NOT_RECORDED, a timed-out disk beneath it)', result: { ...base, outcome: 'saved', local: local(savedNotRecorded()), followUp: COMPLETE, publish: NOT_REQUESTED },
    single: { throws: 'PUSH_SAVED_NOT_RECORDED', final: true, same: (r) => r.local.error }, item: { saved: false, code: 'PUSH_SAVED_NOT_RECORDED', final: true, same: (r) => r.local.error, warns: /never push it again/ } },
  { name: 'saved · notRecorded with a follow-up that failed: the local stop wins', result: { ...base, outcome: 'saved', local: local(savedNotRecorded()), followUp: { kind: 'partial', error: new Error('pin refused'), effects: [EFFECT] }, publish: NOT_REQUESTED },
    single: { throws: 'PUSH_SAVED_NOT_RECORDED', final: true }, item: { saved: false, code: 'PUSH_SAVED_NOT_RECORDED', final: true, warns: /never push it again/ } },
  { name: 'adopted · recorded', result: { ...base, outcome: 'adopted', local: RECORDED, publish: NOT_REQUESTED },
    single: { saved: false, adoptedExisting: true }, item: { saved: false, adoptedExisting: true } },
  { name: 'adopted · notRecorded (a plain disk error: wrapped as PUSH_SAVED_NOT_RECORDED, the disk\u2019s error its cause)', result: { ...base, outcome: 'adopted', local: local(new Error('EACCES')), publish: NOT_REQUESTED },
    single: { throws: 'PUSH_SAVED_NOT_RECORDED', final: true, cause: (r) => r.local.error }, item: { saved: false, code: 'PUSH_SAVED_NOT_RECORDED', final: true, cause: (r) => r.local.error, warns: /never push it again/ } },
  { name: 'unchanged · recorded', result: { ...base, outcome: 'unchanged', local: RECORDED, publish: NOT_REQUESTED },
    single: { saved: true }, item: { saved: true } },
  { name: 'unchanged · notRecorded', result: { ...base, outcome: 'unchanged', local: local(new Error('EACCES')), publish: NOT_REQUESTED },
    single: { throws: 'PUSH_SAVED_NOT_RECORDED', final: true, cause: (r) => r.local.error }, item: { saved: false, code: 'PUSH_SAVED_NOT_RECORDED', final: true, warns: /never push it again/ } },
  ...[...BY_VALUE_CODES].map((code) => ({ name: `refused, by-value code ${code}`, result: { ...base, outcome: 'refused', error: coded(code) },
    single: { saved: false, code, same: (r) => r.error }, item: { saved: false, code } })),
  { name: 'refused, any other code (VALIDATION_ERROR)', result: { ...base, outcome: 'refused', error: coded('VALIDATION_ERROR') },
    single: { throws: 'VALIDATION_ERROR', retry: RETRY.NEVER, same: (r) => r.error }, item: { saved: false, code: 'VALIDATION_ERROR' } },
  { name: 'failed (a 503 before any write) — thrown and run again, as the vendored SDK threw it', result: { ...base, outcome: 'failed', error: serviceError(503) },
    single: { throws: 'CONNECTION_ERROR', retry: RETRY.SERVICE, same: (r) => r.error }, item: { saved: false, code: 'CONNECTION_ERROR' } },
  { name: 'partial · recorded, a later row refused with VERSION_CONFLICT after the primary committed', result: { ...base, outcome: 'partial', error: coded('VERSION_CONFLICT'), effects: [EFFECT], primary: 'committed', local: RECORDED, publish: NOT_REQUESTED },
    single: { saved: false, code: 'VERSION_CONFLICT' }, item: { saved: false, code: 'VERSION_CONFLICT' } },
  { name: 'partial · recorded, a rule left deactivated', result: { ...base, outcome: 'partial', error: coded('BUSINESS_RULE_LEFT_DEACTIVATED'), effects: [EFFECT], primary: 'committed', local: RECORDED, publish: NOT_REQUESTED },
    single: { saved: false, code: 'BUSINESS_RULE_LEFT_DEACTIVATED' }, item: { saved: false, code: 'BUSINESS_RULE_LEFT_DEACTIVATED' } },
  { name: 'partial · notRecorded, a later row refused: the remote code kept, made final', result: { ...base, outcome: 'partial', error: coded('VERSION_CONFLICT'), effects: [EFFECT], primary: 'committed', local: local(savedNotRecorded()), publish: { kind: 'notAttempted', reason: 'pushFailed' } },
    single: { saved: false, code: 'VERSION_CONFLICT', final: true }, item: { saved: false, code: 'VERSION_CONFLICT', final: true, warns: /never push it again/ } },
  { name: 'partial · notRecorded, any other code (a later step\u2019s 400): thrown, made final', result: { ...base, outcome: 'partial', error: serviceError(400), effects: [EFFECT], primary: 'committed', local: local(savedNotRecorded()), publish: NOT_REQUESTED },
    single: { throws: 'CONNECTION_ERROR', final: true, same: (r) => r.error }, item: { saved: false, code: 'CONNECTION_ERROR', final: true } },
  { name: 'partial · notAttempted, any other code', result: { ...base, outcome: 'partial', error: coded('VALIDATION_ERROR'), effects: [EFFECT], primary: 'compensated', local: NOT_ATTEMPTED, publish: NOT_REQUESTED },
    single: { throws: 'VALIDATION_ERROR', same: (r) => r.error }, item: { saved: false, code: 'VALIDATION_ERROR' } },
  { name: 'unknown · recorded, a 503 lost the write\u2019s answer — never saved, never run again', result: { ...base, outcome: 'unknown', error: serviceError(503), knownEffects: [], primary: 'unknown', local: RECORDED, publish: NOT_REQUESTED },
    single: { throws: 'PUSH_OUTCOME_UNKNOWN', final: true, cause: (r) => r.error }, item: { saved: false, code: 'PUSH_OUTCOME_UNKNOWN', final: true } },
  // The compat facade's typed refusal of a write before it left (transport/sdk-facade.js gateRefusal): the SDK cannot tell it from a lost
  // answer, so it answers `unknown`; the refusal, with the gate run's marker the configuration classifier reads, is what the caller holds.
  { name: 'unknown · recorded, the host\u2019s transport refused the write before it left (GATE_SCOPE_REFUSED) — handed on as itself, never run again', result: { ...base, outcome: 'unknown', error: Object.defineProperty(coded('GATE_SCOPE_REFUSED', 'a POST was not sent: its scope is closed'), Symbol.for('power-platform-skills.gate-refusal'), { value: Object.freeze({ sentBefore: 0 }) }), knownEffects: [], primary: 'unknown', local: RECORDED, publish: NOT_REQUESTED },
    single: { throws: 'GATE_SCOPE_REFUSED', final: true, same: (r) => r.error }, item: { saved: false, code: 'GATE_SCOPE_REFUSED', final: true } },
  // The app header guard's refusal of a text that is not plain (engine/transport/app-header-writes.js), made before the client is asked:
  // nothing left, so the maker reads what to change rather than a lost answer.
  { name: 'unknown · recorded, the host\u2019s client refused an app header that is not plain text before it left (APP_HEADER_NOT_PLAIN_TEXT) — handed on as itself, never run again', result: { ...base, outcome: 'unknown', error: Object.assign(coded('APP_HEADER_NOT_PLAIN_TEXT', 'the app\u2019s name is not plain text'), { transient: false }), knownEffects: [], primary: 'unknown', local: RECORDED, publish: NOT_REQUESTED },
    single: { throws: 'APP_HEADER_NOT_PLAIN_TEXT', final: true, same: (r) => r.error }, item: { saved: false, code: 'APP_HEADER_NOT_PLAIN_TEXT', final: true } },
  { name: 'unknown · notRecorded, a 429 after a create committed', result: { ...base, outcome: 'unknown', error: serviceError(429), knownEffects: [EFFECT], primary: 'committed', local: local(new Error('disk')), publish: { kind: 'notAttempted', reason: 'pushFailed' } },
    single: { throws: 'PUSH_OUTCOME_UNKNOWN', final: true }, item: { saved: false, code: 'PUSH_OUTCOME_UNKNOWN', final: true } },
  { name: 'unknown · notAttempted, a lost answer before anything was recorded', result: { ...base, outcome: 'unknown', error: Object.assign(timedOut(), { statusCode: 0 }), knownEffects: [], primary: 'unknown', local: NOT_ATTEMPTED, publish: NOT_REQUESTED },
    single: { throws: 'PUSH_OUTCOME_UNKNOWN', final: true }, item: { saved: false, code: 'PUSH_OUTCOME_UNKNOWN', final: true } },
  { name: 'notAttempted (batch only)', result: { ...base, outcome: 'notAttempted', reason: 'batchPreparationFailed', error: coded('PUSH_NOT_ATTEMPTED') },
    single: { throws: 'COMPAT_UNKNOWN_PUSH_RESULT', retry: RETRY.NEVER }, item: { saved: false, code: 'PUSH_NOT_ATTEMPTED' } },
];

function settle(fn, result) {
  try { return { row: fn(result) }; } catch (error) { return { error }; }
}
// What the build does with a row (host/push-outcome.js): goes on, or halts with a retry decision.
function buildDecision(row) {
  try {
    requireSuccessfulPush(row, `view ${row.id}`, () => {});
    return { goesOn: true };
  } catch (halt) {
    return { halt: halt.code, retry: halt.retry };
  }
}

function checkError(expected, error, result, label) {
  if (expected.same) assert.equal(error, expected.same(result), `${label}: the SDK's own error object, not a copy`);
  if (expected.cause) assert.equal(error.cause, expected.cause(result), `${label}: the SDK's own error, as the cause`);
  if (expected.retry) assert.equal(retryPolicyFor(error), expected.retry, `${label}: the build's retry decision`);
  if (expected.final) {
    assert.equal(error.transient, false, `${label}: transient:false on the error a caller holds`);
    assert.equal(retryPolicyFor(error), RETRY.NEVER, `${label}: never run again`);
    assert.equal(error.pushFacts.resend, 'never', `${label}: the facts say never send it again`);
    assert.deepEqual([error.pushFacts.type, error.pushFacts.id], [result.type, result.id], `${label}: the facts name the artifact`);
  }
}

function check(expected, outcome, result, label) {
  if ('throws' in expected) {
    assert.ok(outcome.error, `${label}: throws`);
    assert.equal(outcome.error.code, expected.throws, `${label}: the thrown code`);
    checkError(expected, outcome.error, result, label);
    if (expected.throws !== 'COMPAT_UNKNOWN_PUSH_RESULT') assert.equal(outcome.error.pushFacts.outcome, result.outcome, `${label}: the facts ride on the error`);
    return;
  }
  assert.ok(!outcome.error, `${label}: resolves (${outcome.error && outcome.error.message})`);
  const row = outcome.row;
  assert.equal(row.type, result.type);
  assert.equal(row.id, result.id);
  assert.equal(row.saved, expected.saved, `${label}: saved`);
  assert.equal(row.shipped, expected.shipped === true, `${label}: shipped only for a verified publish`);
  assert.equal(row.adoptedExisting === true, expected.adoptedExisting === true, `${label}: adoptedExisting`);
  assert.equal(row.error && row.error.code, expected.code, `${label}: the error code`);
  if (row.error) checkError(expected, row.error, result, label);
  if (!expected.saved) assert.deepEqual(row.publish, NOT_REQUESTED, `${label}: a result that is not a success publishes nothing`);
  if (expected.publishKind) assert.equal(row.publish.kind, expected.publishKind);
  if (expected.warns) assert.match((row.warnings || []).join(' '), expected.warns, `${label}: the warning`);
  assert.equal(pushFailed(row), !(expected.saved || expected.adoptedExisting), `${label}: the plugin's own reading of the row`);
  assert.equal(row.pushFacts.outcome, result.outcome, `${label}: the facts ride beside the legacy fields`);
  assert.ok(!Object.keys(row).includes('pushFacts'), `${label}: and are not enumerable`);
  assert.ok(!('outcome' in legacyFields(row)), `${label}: no typed field leaks into the legacy shape`);
}

for (const c of CASES) {
  test(`single push: ${c.name}`, () => check(c.single, settle((r) => A.single(r), c.result), c.result, 'single'));
  test(`batch item and enrichment result: ${c.name}`, () => check(c.item, settle((r) => A.item(r), c.result), c.result, 'item'));
}

// The pairs a PushResult variant's declaration allows: its outcome, and each recording kind its `local` may take — all of
// `Recording`'s, those an `Exclude<Recording…, { kind }>` leaves, or 'none' when the variant has no `local`.
function declaredPairs(types) {
  const recording = /type Recording<[^>]*> = ([\s\S]*?)\n\};/.exec(types);
  const kinds = [...recording[1].matchAll(/kind: '(\w+)'/g)].map((m) => m[1]);
  const pairs = new Set();
  for (const block of types.split(/\ntype (?=\w+PushResult = )/).slice(1)) {
    const body = block.slice(0, block.indexOf('\n};') + 3);
    const outcome = /readonly outcome: '(\w+)'/.exec(body);
    if (!outcome) continue;
    const local = /readonly local: (Exclude<Recording(?:<\w+>)?, \{\s*kind: '(\w+)';\s*\}>|Recording(?:<\w+>)?);/.exec(body);
    const allowed = !local ? ['none'] : local[2] ? kinds.filter((k) => k !== local[2]) : kinds;
    for (const kind of allowed) pairs.add(`${outcome[1]}/${kind}`);
  }
  return { pairs, kinds };
}

test('every outcome × recording pair the vendored SDK declares has a row here, and no row is for a pair it does not declare', () => {
  const covered = new Set(CASES.map((c) => `${c.result.outcome}/${(c.result.local && c.result.local.kind) || 'none'}`));
  const types = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.d.ts'), 'utf8');
  const { pairs, kinds } = declaredPairs(types);
  assert.deepEqual(kinds.sort(), ['notAttempted', 'notRecorded', 'recorded']);
  assert.deepEqual([...covered].sort(), [...pairs].sort(), 'the declared outcome × recording pairs are exactly the ones given a row');
  const publish = /type PublishState = ([\s\S]*?)\n\};/.exec(types)[1];
  assert.deepEqual([...publish.matchAll(/kind: '(\w+)'/g)].map((m) => m[1]).sort(),
    ['failed', 'notApplicable', 'notAttempted', 'notRequested', 'submitted', 'unknown', 'unverifiable', 'verified'], 'every publish state is one the adapter checks');
});

test('the typed mode is the vendored SDK\u2019s: detected from the bundle\u2019s exports, and agreeing with its declarations', () => {
  assert.equal(answersTypedOutcomes(SDK_CORE), true);
  assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.d.ts'), 'utf8'), /readonly outcome: 'saved'/);
  assert.equal(createPushResultAdapter(SDK_CORE).typed, true);
  assert.equal(answersTypedOutcomes(LEGACY), false, 'a bundle without the typed exports (2.28.0\u2019s) answers the legacy shape');
});

// The bundle vendored before 2.30.0 answered the legacy shape: the same exports without the typed-outcome error class, which is how
// the adapter tells the two apart. No such bundle ships any more; the adapter keeps its inert path for one all the same, and that
// path is pinned over this stand-in so it stays a pass-through rather than half a mapping.
test('made over a bundle that answers no typed outcome the adapter is inert: everything is returned as the same object', () => {
  const inert = createPushResultAdapter(LEGACY);
  assert.equal(inert.typed, false);
  const row = { type: 'view', id: ID, saved: true, shipped: false, publish: NOT_REQUESTED };
  const typed = CASES[0].result;
  const record = { updated: [ID], results: [row], pendingPublish: [] };
  const error = SDK_CORE.withPartialEnrichment(new Error('stop'), record);
  for (const value of [row, typed, [row, typed], record, { mystery: true }]) {
    assert.equal(inert.single(value), value);
    assert.equal(inert.item(value), value);
    assert.equal(inert.batch(value), value);
    assert.equal(inert.enrichment(value, DEFERRED), value);
  }
  assert.equal(inert.enrichmentError(error), error);
  assert.equal(SDK_CORE.readPartialEnrichment(error), record, 'the receipt is not replaced');
  assert.equal(inert.batchError(error), error);
});

// Each a result that claims a known outcome but is not a variant of it, beside the problem it has.
const MALFORMED = [
  ['a legacy-shaped result (the newer SDK never makes one)', { ...base, saved: true, shipped: false, publish: NOT_REQUESTED }],
  ['saved with no follow-up and no publish', { ...base, outcome: 'saved', local: RECORDED }],
  ['saved with no publish', { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE }],
  ['saved whose publish was not attempted', { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: { kind: 'notAttempted', reason: 'pushFailed' } }],
  ['saved whose local recording was not attempted', { ...base, outcome: 'saved', local: NOT_ATTEMPTED, followUp: COMPLETE, publish: NOT_REQUESTED }],
  ['saved, notRecorded with no error', { ...base, outcome: 'saved', local: { kind: 'notRecorded' }, followUp: COMPLETE, publish: NOT_REQUESTED }],
  ['saved with a follow-up of an unknown kind', { ...base, outcome: 'saved', local: RECORDED, followUp: { kind: 'done' }, publish: NOT_REQUESTED }],
  ['saved with a follow-up partial that names no effects', { ...base, outcome: 'saved', local: RECORDED, followUp: { kind: 'partial', error: new Error('x') }, publish: NOT_REQUESTED }],
  ['saved with a failed publish and no error', { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: { kind: 'failed' } }],
  ['saved with warnings that are not text', { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED, warnings: [{ text: 'x' }] }],
  ['adopted with a publish', { ...base, outcome: 'adopted', local: RECORDED, publish: { kind: 'verified' } }],
  ['unchanged with no local', { ...base, outcome: 'unchanged', publish: NOT_REQUESTED }],
  ['refused with an uncoded error', { ...base, outcome: 'refused', error: new Error('no code') }],
  ['failed with no error', { ...base, outcome: 'failed' }],
  ['partial with no effects', { ...base, outcome: 'partial', error: coded('VERSION_CONFLICT'), effects: [], primary: 'committed', local: RECORDED, publish: NOT_REQUESTED }],
  ['partial with an effect of an unknown phase', { ...base, outcome: 'partial', error: coded('VERSION_CONFLICT'), effects: [{ phase: 'later', operation: 'update' }], primary: 'committed', local: RECORDED, publish: NOT_REQUESTED }],
  ['partial whose primary is unknown (only an unknown result may say so)', { ...base, outcome: 'partial', error: coded('VERSION_CONFLICT'), effects: [EFFECT], primary: 'unknown', local: RECORDED, publish: NOT_REQUESTED }],
  ['unknown with no known effects', { ...base, outcome: 'unknown', error: serviceError(503), primary: 'unknown', local: RECORDED, publish: NOT_REQUESTED }],
  ['notAttempted for another reason', { ...base, outcome: 'notAttempted', reason: 'skipped', error: coded('PUSH_NOT_ATTEMPTED') }],
  ['an empty id', { type: 'view', id: '', outcome: 'refused', error: coded('VERSION_CONFLICT') }],
  ['an outcome nobody declared', { ...base, outcome: 'published' }],
  ['no shape at all', null],
];

for (const [name, shape] of MALFORMED) {
  test(`refused, never read as saved or not: ${name}`, () => {
    assert.throws(() => A.single(shape), (error) => error.code === 'COMPAT_UNKNOWN_PUSH_RESULT' && retryPolicyFor(error) === RETRY.NEVER
      && error.transient === false && error.pushFacts.outcome === 'unrecognised' && error.pushFacts.resend === 'never', 'a single push throws the refusal');
    const row = A.item(shape);
    assert.deepEqual(legacyFields({ ...row, error: row.error.code }), {
      ...(row.type ? { type: row.type } : {}), ...(row.id ? { id: row.id } : {}),
      saved: false, shipped: false, publish: NOT_REQUESTED, error: 'COMPAT_UNKNOWN_PUSH_RESULT',
    }, 'an item is a refusal row, never a throw');
    assert.equal(pushFailed(row), true);
    assert.deepEqual(buildDecision(row), { halt: 'COMPAT_UNKNOWN_PUSH_RESULT', retry: RETRY.NEVER });
    assert.equal(row.pushFacts.result, shape, 'the result as the SDK gave it is kept beside the row');
  });
}

// A publish the SDK cannot show refused. Which ones that is differs between SDKs; what the publisher may do next is decided by the transport's own evidence, on
// the SDK's error. Off (every unknown marked owed): a throttled publish is never sent again, and the lock's advice is lost. Off (none marked): a success
// over an error is open only for want of any other evidence, and an answer with no error at all has nothing to be read by.
test('an unknown publish is a failed one with the SDK\u2019s own error, so a refusal the transport proved stays one; only a success over an error, or no error at all, is owed', () => {
  const { leftOpen, lockHeld, provedUnapplied, rule } = require('../../../../../../plugins/model-apps/engine/transport/governed-answer.js');
  const sent = (status, code, history) => Object.assign(serviceError(status), { url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', cause: Object.defineProperty({ error: { code, message: 'x' } }, Symbol.for('power-platform-skills.http-send-history'), { value: history }) });
  const handed = (error) => A.publication({ type: 'app', id: ID, shipped: false, publish: { kind: 'unknown', error } }).publish;
  const first = () => ({ sends: 6, earlierAmbiguous: false });
  const throttled = first();
  assert.equal(rule({ statusCode: 429, headers: { 'retry-after': '7' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'x' } }) }, throttled, () => 0), 'protection');
  for (const [what, error, open, locked, unapplied] of [
    ['the customization lock', sent(429, '0x80071151', first()), true, true, false],
    ['a throttle the client waited out', sent(429, '0x80072322', throttled), false, false, true],
    ['a 429 that proves nothing', sent(429, '0x80040216', first()), true, false, false],
    ['a plain 500', sent(500, '0x80040216', first()), true, false, false],
    ['a gateway', sent(503, '0x80040216', first()), true, false, false],
    ['no answer', Object.assign(serviceError(0), { cause: timedOut() }), true, false, false],
  ]) {
    const publish = handed(error);
    assert.deepEqual([publish.kind, publish.error === error], ['failed', true], what);
    assert.deepEqual([leftOpen(publish.error), lockHeld(publish.error), provedUnapplied(publish.error)], [open, locked, unapplied], what);
  }
  const refusedBefore = first();
  assert.equal(rule({ statusCode: 401, headers: {}, body: '' }, refusedBefore, () => 0), 'definitive');
  for (const [what, error] of [['a success over an error, after a refused send', Object.assign(sent(0, '0x80040216', refusedBefore), { statusCode: 0 })], ['no error', undefined]]) {
    const publish = handed(error);
    assert.deepEqual([publish.kind, publish.error.code, publish.error.cause === error, leftOpen(publish.error), provedUnapplied(publish.error)], ['failed', 'publish-owed', true, true, false], what);
  }
  for (const kind of ['submitted', 'verified', 'unverifiable', 'failed', 'notApplicable']) {
    const answer = { type: 'app', id: ID, publish: { kind } };
    assert.equal(A.publication(answer), answer, kind);
  }
});

test('a batch with one malformed item keeps every other item\u2019s receipt, the saves included', () => {
  const save = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
  const refused = { ...base, id: 'other', outcome: 'refused', error: coded('VERSION_CONFLICT') };
  const rows = A.batch([save, { ...base, id: 'bad', outcome: 'saved', local: RECORDED }, refused]);
  assert.deepEqual(rows.map((r) => [r.id, r.saved, r.error && r.error.code]), [[ID, true, undefined], ['bad', false, 'COMPAT_UNKNOWN_PUSH_RESULT'], ['other', false, 'VERSION_CONFLICT']]);
  assert.throws(() => A.batch({ results: [] }), { code: 'COMPAT_UNKNOWN_PUSH_RESULT' }, 'only an answer that is not a list is refused whole: it holds no receipts');
});

test('a batch is mapped item by item, never through the single rule: a failure of one item does not lose the others', () => {
  const results = CASES.map((c) => c.result);
  const rows = A.batch(results);
  assert.equal(rows.length, results.length);
  assert.deepEqual(rows.map((r) => r.pushFacts.outcome), results.map((r) => r.outcome));
});

test('a save the workspace did not record: no legacy field, and no error a caller holds, reads as "send it again"', () => {
  const frozen = Object.freeze(coded('PUSH_SAVED_NOT_RECORDED', 'frozen'));
  const markedTransient = Object.assign(coded('PUSH_SAVED_NOT_RECORDED', 'marked'), { transient: true, statusCode: 503 });
  const results = [];
  for (const [name, error] of [['timed-out disk', savedNotRecorded()], ['frozen error', frozen], ['an error marked transient', markedTransient], ['plain error', timedOut()]]) {
    results.push([`saved, ${name}`, { ...base, outcome: 'saved', local: local(error), followUp: COMPLETE, publish: { kind: 'verified' } }]);
    results.push([`adopted, ${name}`, { ...base, outcome: 'adopted', local: local(error), publish: NOT_REQUESTED }]);
    results.push([`unchanged, ${name}`, { ...base, outcome: 'unchanged', local: local(error), publish: { kind: 'submitted' } }]);
  }
  for (const [name, result] of results) {
    for (const [where, error, row] of [['single', settle((r) => A.single(r), result).error, null], ['item', null, A.item(result)]]) {
      const failure = error || row.error;
      const label = `${where}, ${name}`;
      assert.equal(failure.code, 'PUSH_SAVED_NOT_RECORDED', label);
      assert.equal(failure.transient, false, `${label}: the error a caller holds says not transient`);
      assert.equal(retryPolicyFor(failure), RETRY.NEVER, `${label}: never run again`);
      assert.equal(writeOutcome(failure), 'unknown', `${label}: the page writer's reading is "may have committed", never "nothing"`);
      assert.deepEqual([failure.pushFacts.type, failure.pushFacts.id, failure.pushFacts.resend, failure.pushFacts.local.kind], ['view', ID, 'never', 'notRecorded'], label);
      if (failure !== result.local.error) assert.equal(failure.cause, result.local.error, `${label}: the local failure kept as the cause`);
      if (!row) continue;
      assert.deepEqual(legacyFields({ ...row, error: undefined, warnings: undefined }), { type: 'view', id: ID, saved: false, shipped: false, publish: NOT_REQUESTED }, `${label}: no adoptedExisting, not shipped`);
      assert.equal(pushFailed(row), true);
      assert.deepEqual(buildDecision(row), { halt: 'PUSH_SAVED_NOT_RECORDED', retry: RETRY.NEVER });
      assert.match(row.warnings.join(' '), new RegExp(`${ID}.*never push it again`), `${label}: the warning names the id`);
    }
  }
  assert.equal(markedTransient.transient, true, 'an SDK error marked transient is wrapped, not rewritten');
});

// The newer SDK's WorkspaceManifestNotRecordedError, in its fields (the vendored bundle has no such class).
const manifestRejection = (partialResults) => Object.assign(new SDK_CORE.SdkError('WORKSPACE_MANIFEST_NOT_RECORDED', 'pushAll changed workspace files, but their manifest update could not be confirmed.'),
  { operation: 'pushAll', partialResults, manifestError: new Error('manifest') });

test('WORKSPACE_MANIFEST_NOT_RECORDED from a batch: a new error carries the SDK\'s, its partial results and their legacy rows, a malformed one included', () => {
  const partialResults = [
    { ...base, outcome: 'saved', local: local(savedNotRecorded()), followUp: COMPLETE, publish: NOT_REQUESTED },
    { ...base, id: 'other', outcome: 'refused', error: coded('VERSION_CONFLICT') },
    { ...base, id: 'bad', outcome: 'saved' },
  ];
  const error = manifestRejection(partialResults);
  const thrown = A.batchError(error);
  assert.notEqual(thrown, error, 'the SDK\'s own error is not written to');
  assert.equal(Object.getOwnPropertyNames(error).includes('legacyResults'), false);
  assert.deepEqual([thrown.code, thrown.message, thrown.cause], ['WORKSPACE_MANIFEST_NOT_RECORDED', error.message, error]);
  assert.equal(thrown.partialResults, partialResults, 'the SDK\'s own results are carried as it made them');
  assert.deepEqual(thrown.legacyResults.map((r) => [r.saved, r.error.code]), [[false, 'PUSH_SAVED_NOT_RECORDED'], [false, 'VERSION_CONFLICT'], [false, 'COMPAT_UNKNOWN_PUSH_RESULT']]);
  assert.equal(thrown.transient, false, 'the batch wrote: running it again would send its saves twice');
  assert.equal(retryPolicyFor(thrown), RETRY.NEVER);
  assert.equal(A.batchError(new Error('other')).message, 'other', 'any other batch error is the SDK\'s, as it was');
});

test('the newer SDK\'s own WorkspaceManifestNotRecordedError class is used for the carrier where the bundle exports it', () => {
  class WorkspaceManifestNotRecordedError extends SDK_CORE.SdkError {
    constructor(operation, partialResults, manifestError, primaryError) {
      super('WORKSPACE_MANIFEST_NOT_RECORDED', `${operation} changed workspace files, but their manifest update could not be confirmed.`);
      Object.assign(this, { operation, partialResults, manifestError, primaryError });
    }
  }
  const adapter = createPushResultAdapter({ ...SDK_CORE, WorkspaceManifestNotRecordedError });
  const save = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
  const error = Object.freeze(new WorkspaceManifestNotRecordedError('enrichDefaultViews', [save], new Error('manifest'), undefined));
  const thrown = adapter.batchError(error, 'enrichDefaultViews');
  assert.ok(thrown instanceof WorkspaceManifestNotRecordedError);
  assert.deepEqual([thrown.operation, thrown.partialResults, thrown.manifestError, thrown.cause], ['enrichDefaultViews', error.partialResults, error.manifestError, error]);
  assert.deepEqual(thrown.legacyResults.map((r) => r.saved), [true]);
});

// Plain data only: a getter is never run, so the items beside it — and their receipts — are never lost with it.
const throwingWarnings = (id) => Object.defineProperty({ ...base, id, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED }, 'warnings', {
  enumerable: true, get() { throw new Error('getter ran'); },
});
const SAVE_A = { ...base, id: 'A', outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };

test('a batch whose item B has a throwing getter keeps A\'s receipt: B alone is refused, and the getter is never run', () => {
  const rows = A.batch([SAVE_A, throwingWarnings('B')]);
  assert.deepEqual(rows.map((r) => [r.id, r.saved, r.error && r.error.code]), [['A', true, undefined], ['B', false, 'COMPAT_UNKNOWN_PUSH_RESULT']]);
  assert.match(rows[1].error.message, /warnings is an accessor/);
});

test('a manifest rejection carrying [A, B-with-a-throwing-getter], frozen: a new error carries A\'s receipt, B refused alone', () => {
  const error = Object.freeze(manifestRejection([SAVE_A, throwingWarnings('B')]));
  const thrown = A.batchError(error);
  assert.deepEqual(thrown.legacyResults.map((r) => [r.id, r.saved, r.error && r.error.code]), [['A', true, undefined], ['B', false, 'COMPAT_UNKNOWN_PUSH_RESULT']]);
  assert.equal(thrown.cause, error);
  assert.equal(thrown.partialResults, error.partialResults);
});

test('a batch slot that is an accessor, or a Proxy whose trap throws, is refused alone', () => {
  const list = [SAVE_A, null];
  Object.defineProperty(list, 1, { enumerable: true, get() { throw new Error('slot getter ran'); } });
  const trap = new Proxy({ ...SAVE_A, id: 'C' }, { getOwnPropertyDescriptor() { throw new Error('trap'); } });
  const rows = A.batch([SAVE_A, trap]);
  assert.deepEqual(rows.map((r) => [r.saved, r.error && r.error.code]), [[true, undefined], [false, 'COMPAT_UNKNOWN_PUSH_RESULT']]);
  const slotRows = A.batch(list);
  assert.deepEqual(slotRows.map((r) => [r.saved, r.error && r.error.code]), [[true, undefined], [false, 'COMPAT_UNKNOWN_PUSH_RESULT']]);
  assert.match(slotRows[1].error.message, /\[1\] is an accessor/);
});

// What a closed schema refuses: each a typed result that differs from a valid save in one field (or one nested field).
const SAVE = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
const NOT_A_SAVE = [
  ['a typed save carrying a contradictory saved:false and error', { ...SAVE, saved: false, error: coded('VERSION_CONFLICT') }],
  ['an artifact type nobody declared', { ...SAVE, type: 'bogus' }],
  ['refreshed that is not `true`', { ...SAVE, refreshed: 'no' }],
  ['appMainForms that is a number', { ...SAVE, appMainForms: 42 }],
  ['appMainForms with a table of an unknown membership', { ...SAVE, appMainForms: { mode: 'exact', published: 'matches', tables: [{ table: 'account', membership: 'maybe', removed: [], retained: [], missing: [] }] } }],
  ['publishScope that is a string', { ...SAVE, publishScope: 'bad' }],
  ['publishScope with no envelope', { ...SAVE, publishScope: {} }],
  ['a `then` member (await would run it)', { ...SAVE, then() {} }],
  ['a publish with a field its kind does not declare', { ...SAVE, publish: { kind: 'verified', error: new Error('x') } }],
  ['a follow-up whose error is not an error', { ...SAVE, followUp: { kind: 'partial', error: 'pin refused', effects: [] } }],
  ['a local error whose code is a getter', { ...SAVE, local: { kind: 'notRecorded', error: Object.defineProperty(new Error('x'), 'code', { get: () => 'PUSH_SAVED_NOT_RECORDED' }) } }],
  ['an error that is a thenable', { ...base, outcome: 'refused', error: Object.assign(coded('VERSION_CONFLICT'), { then() {} }) }],
  ['an outcome read through a getter', Object.defineProperty({ ...SAVE }, 'outcome', { enumerable: true, get: () => 'saved' })],
  ['an instance of a class, not plain data', Object.assign(Object.create({ inherited: true }), SAVE)],
  ['an effects list with a hole', { ...base, outcome: 'partial', error: coded('VERSION_CONFLICT'), effects: Object.assign([], { 0: EFFECT, 2: EFFECT }), primary: 'committed', local: RECORDED, publish: NOT_REQUESTED }],
];
for (const [name, shape] of NOT_A_SAVE) {
  test(`refused by the closed schema: ${name}`, () => {
    assert.throws(() => A.single(shape), { code: 'COMPAT_UNKNOWN_PUSH_RESULT' });
    const [row, after] = A.batch([shape, SAVE_A]);
    assert.deepEqual([row.saved, row.error.code, pushFailed(row)], [false, 'COMPAT_UNKNOWN_PUSH_RESULT', true]);
    assert.deepEqual([after.id, after.saved], ['A', true], 'the item beside it keeps its receipt');
  });
}

test('a valid publish of each kind a save may carry is read as the SDK said it: only verified ships; failed, unverifiable and unknown warn or say so', () => {
  const kinds = [
    [{ kind: 'notApplicable' }, false],
    [{ kind: 'unverifiable', reason: 'the published layer could not be read' }, false],
    [{ kind: 'failed', error: coded('PUBLISH_FAILED', 'publish refused') }, false],
    [{ kind: 'submitted' }, false],
    [{ kind: 'verified' }, true],
  ];
  for (const [state, shipped] of kinds) {
    const result = { ...SAVE, publish: state, publishScope: { envelope: 'entity', entityLogicalName: 'new_task' } };
    for (const row of [A.single(result), A.item(result)]) {
      assert.deepEqual([row.saved, row.shipped, row.publish], [true, shipped, state], state.kind);
      assert.deepEqual(row.publishScope, result.publishScope, `${state.kind}: the scope it would publish under`);
      assert.equal(pushFailed(row), false, `${state.kind}: the save stands`);
      assert.equal(row.pushFacts.publish, row.publish);
    }
  }
});

test('an owned copy, not the SDK\'s object: the legacy row\'s nested facts are plain data of their own', () => {
  const result = { ...SAVE, publishScope: { envelope: 'entity', entityLogicalName: 'new_task', targetIds: [ID] }, warnings: ['w'] };
  const row = A.single(result);
  assert.notEqual(row.publishScope, result.publishScope);
  assert.deepEqual(row.publishScope, result.publishScope);
  result.publishScope.targetIds.push('later');
  assert.deepEqual(row.publishScope.targetIds, [ID], 'a later change to the SDK\'s object does not reach the row');
});

test('a deferred enrichment record: results mapped, views owing reconciliation listed in the facts, the record\'s other fields kept', () => {
  const saved = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
  const record = {
    updated: [ID],
    results: [saved, { ...base, id: 'refused', outcome: 'refused', error: coded('VERSION_CONFLICT') }],
    pendingPublish: [{ scope: { envelope: 'entity', entityLogicalName: 'new_task' }, artifacts: [{ type: 'view', id: ID, workspace: 'reconciliationRequired' }] }],
  };
  const mapped = A.enrichment(record, DEFERRED);
  assert.deepEqual(mapped.updated, record.updated);
  assert.deepEqual(mapped.pendingPublish, record.pendingPublish, 'the pending publish as the SDK said it, its workspace field included');
  assert.notEqual(mapped.pendingPublish, record.pendingPublish, 'an owned copy of it');
  assert.deepEqual(mapped.results.map((r) => r.saved), [true, false]);
  assert.deepEqual(mapped.pushFacts.reconciliationRequired, [{ type: 'view', id: ID }]);
  assert.equal(mapped.pushFacts.results, record.results);
});

test('an enrichment answer is read by the call that made it: the publishing form as an owned copy, a malformed one refused with the results it held', () => {
  const eager = { updated: [ID] };
  assert.deepEqual(A.enrichment(eager, enrichArgs(undefined)), eager);
  assert.deepEqual(A.enrichment(eager, enrichArgs({ publish: true })), eager);
  assert.throws(() => A.enrichment({ updated: [ID], then() {} }, enrichArgs(undefined)), { code: 'COMPAT_UNKNOWN_PUSH_RESULT' }, 'no thenable is handed on');
  assert.throws(() => A.enrichment({ updated: 'x' }, enrichArgs(undefined)), { code: 'COMPAT_UNKNOWN_PUSH_RESULT' });
  assert.throws(() => A.enrichment(eager, DEFERRED), { code: 'COMPAT_UNKNOWN_PUSH_RESULT' }, '{ updated } alone is not a deferred record');
  const saved = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
  const broken = { updated: [ID], results: [saved], pendingPublish: [{ scope: {}, artifacts: [{ type: 'view', id: ID, workspace: 'maybe' }] }] };
  assert.throws(() => A.enrichment(broken, DEFERRED), (error) => error.code === 'COMPAT_UNKNOWN_PUSH_RESULT'
    && error.partialResults === broken.results && error.legacyResults[0].saved === true && retryPolicyFor(error) === RETRY.NEVER);
  const scopeless = { updated: [ID], results: [saved], pendingPublish: [{ scope: {}, artifacts: [{ type: 'view', id: ID, workspace: 'recorded' }] }] };
  assert.throws(() => A.enrichment(scopeless, DEFERRED), (error) => /scope\.envelope is missing/.test(error.message) && error.legacyResults[0].saved === true,
    'a pending publish with no scope is refused, the save it held kept');
});

test('an enrichment stopped with a frozen SDK error: the receipt is carried by a new error, the SDK\'s never written to', () => {
  const saved = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
  const failed = { ...base, id: 'B', outcome: 'failed', error: serviceError(503) };
  const receipt = { updated: [ID], results: [saved, failed], pendingPublish: [] };
  SDK_CORE.withPartialEnrichment(failed.error, receipt);
  Object.freeze(failed.error);
  const thrown = A.enrichmentError(failed.error);
  assert.notEqual(thrown, failed.error);
  assert.deepEqual([thrown.code, thrown.cause], ['CONNECTION_ERROR', failed.error]);
  assert.equal(SDK_CORE.readPartialEnrichment(failed.error), receipt, 'the SDK\'s receipt is where it was');
  assert.deepEqual(partialEnrichment(thrown).results.map((r) => [r.id, r.saved]), [[ID, true], ['B', false]], 'A\'s save is not lost with B');
  assert.equal(retryPolicyFor(thrown), RETRY.SERVICE, 'a 503 before any write is run again as it was: the cause chain still says so');
  const unread = new Error('no receipt');
  assert.equal(A.enrichmentError(unread), unread, 'an error with no receipt is the SDK\'s, as it was');
});

test('an enrichment receipt with a throwing getter on B: A\'s receipt survives, B refused alone', () => {
  const failed = { ...base, id: 'C', outcome: 'failed', error: serviceError(503) };
  const receipt = { updated: [ID], results: [SAVE_A, throwingWarnings('B'), failed], pendingPublish: [] };
  const thrown = A.enrichmentError(SDK_CORE.withPartialEnrichment(failed.error, receipt));
  assert.deepEqual(partialEnrichment(thrown).results.map((r) => [r.id, r.saved, r.error && r.error.code]),
    [['A', true, undefined], ['B', false, 'COMPAT_UNKNOWN_PUSH_RESULT'], ['C', false, 'CONNECTION_ERROR']]);
});

test('an enrichment stopped by a lost answer throws PUSH_OUTCOME_UNKNOWN (never run again) with the mapped receipt', () => {
  const lost = { ...base, outcome: 'unknown', error: serviceError(503), knownEffects: [], primary: 'unknown', local: RECORDED, publish: NOT_REQUESTED };
  const receipt = { updated: [], results: [lost], pendingPublish: [] };
  const thrown = A.enrichmentError(SDK_CORE.withPartialEnrichment(lost.error, receipt));
  assert.equal(thrown.code, 'PUSH_OUTCOME_UNKNOWN');
  assert.equal(thrown.cause, lost.error);
  assert.equal(retryPolicyFor(thrown), RETRY.NEVER, 'the 503 beneath it would be run again on its own');
  assert.equal(retryPolicyFor(lost.error), RETRY.SERVICE);
  assert.deepEqual(partialEnrichment(thrown).results.map((r) => [r.saved, r.error.code]), [[false, 'PUSH_OUTCOME_UNKNOWN']]);
});

test('an enrichment stopped by a save the workspace did not record throws it final, with the saved id in its facts and the receipt mapped', () => {
  // As the newer SDK stops: two views saved, the second's workspace write timed out — receipt [recorded, notRecorded], the
  // second's local error thrown. Before the code was known to the retry policy its timed-out cause read as a service blip and the
  // build ran the push again; the code itself is final now, and the adapter's error keeps it so.
  const first = { ...base, outcome: 'saved', local: RECORDED, followUp: COMPLETE, publish: NOT_REQUESTED };
  const notRecorded = savedNotRecorded();
  const second = { ...base, id: 'second', outcome: 'saved', local: local(notRecorded), followUp: COMPLETE, publish: NOT_REQUESTED };
  assert.equal(retryPolicyFor(notRecorded), RETRY.NEVER, 'the SDK\'s error alone is final, by its code');
  const stop = SDK_CORE.withPartialEnrichment(notRecorded, { updated: [ID, 'second'], results: [first, second], pendingPublish: [] });
  const thrown = A.enrichmentError(stop);
  assert.equal(thrown.code, 'PUSH_SAVED_NOT_RECORDED');
  assert.equal(retryPolicyFor(thrown), RETRY.NEVER);
  assert.deepEqual([thrown.pushFacts.id, thrown.pushFacts.resend], ['second', 'never']);
  assert.deepEqual(partialEnrichment(thrown).results.map((r) => r.saved), [true, false], 'its receipt mapped in place');
  assert.deepEqual(partialEnrichment(thrown).updated, [ID, 'second'], 'both saved views still owe their publish');
});
