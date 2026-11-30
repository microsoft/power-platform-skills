'use strict'; // @test area=build layer=root kind=transition
// A PUSH'S CONSUMERS, OVER BOTH REAL BUNDLES.
//
// compat-push-result-differential.test.js proves what the push-result adapter (engine/compat/push-result.js) answers for each
// scripted service answer and local fault, on today's vendored bundle and on a newer SDK's (MODEL_APPS_TRIAL_SDK_VENDOR; skipped,
// and saying so, where unset). This file runs the code that READS those answers over the same scenarios
// (helpers/push-result-scenarios.js): the build's halt for a failed push (lib/push-outcome.js), the create port's reading of a
// push (lib/creates-port.js), the declared reconcile's checked push (engine/contract/declared-reconcile.js pushChecked), the page
// backend (lib/genpage-sdk.js), and the publish the build and the teardown owe for a deferred default-view enrichment.
//
// On today's bundle no answer carries the adapter's facts, and each consumer is pinned to what it does today, word for word. On
// the newer SDK each consumer reads the facts: a write that may stand unknown to the workspace is never sent again and is
// reconciled by reading that artifact back; an adopted or unchanged row is never a create; what a partial push committed is said.
const assert = require('node:assert/strict');
const H = require('./helpers/push-result-bundles.js');
const S = require('./helpers/push-result-scenarios.js');
const { RETRY, retryPolicyFor } = require('../lib/retry-policy.js');
const { requireSuccessfulPush, reportPartialPush } = require('../lib/push-outcome.js');
const { interpretPushResult, interpretCompositePush } = require('../lib/creates-port.js');
const { pushChecked, createThroughPort } = require('../../engine/contract/declared-reconcile.js');
const { inOwnFolder } = require('./helpers/own-app-folder.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../lib/sdk-build.js');
const { runTeardown } = require('../lib/sdk-teardown.js');
const { createPublicationBarrier } = require('../lib/publication-barrier.js');
const { makeSimpleMockSdk } = require('./helpers/mock-sdk.js');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mapLimit } = require('../../engine/support/map-limit.js');
const { makeRunner } = require('../lib/entity-provision.js');
const { pushFactsOf, writeReceiptWords } = require('../../engine/support/push-facts.js');
const { markGuardedDeletes: markTypedOutcomes, typedOutcomesOf } = require('../../engine/compat/push-result.js');
const { createPassthroughCreates } = require('../lib/creates-passthrough.js');
const { reconcileUnconfirmedPin } = require('../lib/app-pin-recovery.js');
const { makeGenpageSdk } = require('../lib/genpage-sdk.js');
const { recordPagePending, recordPageVerdict, readPendingCreations } = require('../lib/page-ownership-records.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { APP } = require('./helpers/app-membership-sdk.js');
const PIN = require('./helpers/app-pin-double.js');

const resolved = (outcome) => {
  assert.ok(!outcome.error, `expected a result, got a throw: ${outcome.error && outcome.error.stack}`);
  return outcome.value;
};
// The halt the build raises for a row (or nothing, and the warnings it gave).
function buildHalt(row, what) {
  const warnings = [];
  try {
    requireSuccessfulPush(row, what, (w) => warnings.push(w));
    return { goesOn: true, warnings };
  } catch (halt) {
    return { code: halt.code, retry: halt.retry, message: halt.message, cause: halt.cause };
  }
}

// --- the build's halt for a failed push (lib/push-outcome.js) ------------------------------------------------------------------

S.both('push-outcome: a later-row conflict halts as a version conflict on both; the newer SDK\u2019s halt also says what the push committed', async (bundle, which) => {
  const { outcome } = await S.pushRuleUpdate(bundle, { patches: [H.dataverseError(412, '0x80060882', 'Version mismatch.')] });
  const row = resolved(outcome);
  const halt = buildHalt(row, 'business rule Rule');
  assert.deepEqual([halt.code, halt.retry], ['version-conflict', RETRY.NEVER]);
  const changed = ' — the artifact changed in Maker since it was fetched; re-download the app and rebuild (never overwrite a concurrent edit)';
  if (which === 'today') {
    assert.equal(halt.message, `push business rule Rule failed: ${row.error.message}${changed}`);
    return;
  }
  // The rule's bound update action committed (its content); the state PATCH after it was refused.
  assert.equal(halt.message, `push business rule Rule failed: ${row.error.message} — already committed by this push and NOT undone: content action${changed}`);
});

S.both('push-outcome: deliberate change — a batch item whose answer was lost: today halts with the SDK\u2019s CONNECTION_ERROR, run again; newer halts never to be sent again, reconciled by reading that view back', async (bundle, which) => {
  const org = S.viewOrg({ answer: S.NO_CONTENT }, { answer: H.LOST });
  const { sdk } = await H.sdkOver(bundle, org);
  await S.editViews(sdk, [S.A, S.B]);
  const rows = resolved(await H.settled(sdk.pushAll()));
  const halt = buildHalt(rows[1], `view ${S.B}`);
  if (which === 'today') {
    assert.deepEqual([halt.code, halt.retry], ['CONNECTION_ERROR', RETRY.SERVICE]);
    assert.doesNotMatch(halt.message, /not sent again/);
    return;
  }
  assert.deepEqual([halt.code, halt.retry], ['PUSH_OUTCOME_UNKNOWN', RETRY.NEVER]);
  assert.match(halt.message, new RegExp(`whether this write was applied is not known, so it is not sent again\\. Read view ${S.B} back from the environment and reconcile it before the next build$`));
  assert.doesNotMatch(halt.message, /delete everything|re-download/, 'no workspace reset and no app re-download: one artifact is reconciled');
  assert.equal(S.patchesOf(org, S.B), 1);
});

S.both('push-outcome: deliberate change — a batch item saved and not recorded (ETIMEDOUT): today the disk\u2019s error, run again; newer halts never to be sent again, fetched with overwrite and reviewed', async (bundle, which) => {
  let fault;
  const org = S.viewOrg({ answer: S.NO_CONTENT }, { answer: S.NO_CONTENT, onSend: () => { fault.armed = true; } });
  const made = await H.sdkOver(bundle, org);
  fault = Object.assign(made.fault, { code: 'ETIMEDOUT' });
  await S.editViews(made.sdk, [S.A, S.B]);
  const rows = resolved(await H.settled(made.sdk.pushAll()));
  const halt = buildHalt(rows[1], `view ${S.B}`);
  if (which === 'today') {
    assert.deepEqual([halt.code, halt.retry], ['ETIMEDOUT', RETRY.SERVICE]);
    return;
  }
  assert.deepEqual([halt.code, halt.retry], ['PUSH_SAVED_NOT_RECORDED', RETRY.NEVER]);
  assert.match(halt.message, new RegExp(`the server holds this write and the workspace did not record it, so it is not sent again\\. Fetch view ${S.B} with overwrite, review it against the spec, and reconcile it before the next build$`));
});

S.both('push-outcome: an existing row adopted after a lost create goes on with one warning; deliberate change — the newer SDK\u2019s adoption claims no earlier creator', async (bundle, which) => {
  const { sdk } = await H.sdkOver(bundle, S.adoptionOrg(), { createRecovery: 'adoptExact' });
  const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
  await S.afterLostCreate(sdk, form.id);
  const row = resolved(await H.settled(sdk.pushArtifact('form', form.id)));
  const decision = buildHalt(row, 'form Account form');
  assert.equal(decision.goesOn, true);
  assert.deepEqual(decision.warnings, [which === 'today'
    ? 'form Account form was already created by an earlier attempt whose answer was lost, and the row is exactly what this build would have written, so it was adopted — nothing was written again'
    : 'form Account form: an existing row at that id was adopted as it stands — this build wrote nothing to it and does not record it as created by this build']);
  const direct = [];
  reportPartialPush(row, 'form Account form', (w) => direct.push(w));
  assert.deepEqual(direct, decision.warnings);
});

// --- the create port's reading of a push (lib/creates-port.js) and the declared reconcile's (declared-reconcile.js pushChecked) ---

const NATIVE = { native: true };
const PLAIN = { native: false };
// The single-row port's verdict for a create sent at `id`: its outcome and evidence, or the stop it throws and the dispatch evidence
// it annotates a failure with.
function portReads(row, id, descriptor) {
  const attempt = { kind: row.type, key: 'k', id, childIds: {} };
  try {
    return interpretPushResult(row, id, descriptor, attempt);
  } catch (e) {
    return { thrown: e.code, evidence: e.createAttempt ? e.createAttempt.evidence : undefined };
  }
}
const composite = (row, id) => {
  const out = interpretCompositePush(row, { id, childIds: {} });
  return { outcome: out.outcome, code: out.code, evidence: out.evidence };
};

// Neither bundle answers `unchanged` for a row the port creates at a GUID: both send a clean view's PATCH again, and the newer SDK
// says unchanged for a command bar with nothing to send, which is keyed by its table. So the real bar's answer is moved to a GUID
// id here (the legacy fields and the facts exactly as the SDK answered them) — the one injected step in this file.
const UNCHANGED_AT = '00000000-0000-0000-0000-0000000000cc';
S.both('creates-port: deliberate change — an answer that wrote nothing is no create: today created; newer an observation (native) or a stop', async (bundle, which) => {
  const org = H.scriptedOrg([]);
  const { sdk } = await H.sdkOver(bundle, org);
  const bar = await sdk.createArtifact('command', { entityLogicalName: 'account', commandBars: [] });
  const real = resolved(await H.settled(sdk.pushArtifact('command', bar.id)));
  assert.equal(org.writes().length, 0, 'nothing was written, on both');
  const facts = Object.getOwnPropertyDescriptor(real, 'pushFacts');
  const row = { ...real, id: UNCHANGED_AT };
  if (facts) Object.defineProperty(row, 'pushFacts', facts);
  if (which === 'today') {
    assert.equal(facts, undefined);
    assert.deepEqual(portReads(row, UNCHANGED_AT, NATIVE), { outcome: 'created', evidence: 'sdk-acknowledged' });
    assert.deepEqual(portReads(row, UNCHANGED_AT, PLAIN), { outcome: 'created', evidence: 'sdk-acknowledged' });
    assert.deepEqual(composite(row, UNCHANGED_AT), { outcome: 'created', code: '', evidence: 'sdk-acknowledged' });
    return;
  }
  assert.equal(real.pushFacts.outcome, 'unchanged');
  assert.deepEqual(portReads(row, UNCHANGED_AT, NATIVE), { outcome: 'matched', evidence: 'sdk-unchanged' });
  assert.deepEqual(portReads(row, UNCHANGED_AT, PLAIN), { thrown: 'create-identity-unverified', evidence: undefined });
  assert.deepEqual(composite(row, UNCHANGED_AT), { outcome: 'matched', code: '', evidence: 'native-match' });
  // The checked push keeps the raw row, so the facts reach the composite port through it too.
  assert.deepEqual(composite({ outcome: 'saved', id: UNCHANGED_AT, sdkResult: row }, UNCHANGED_AT), { outcome: 'matched', code: '', evidence: 'native-match' });
});

S.both('creates-port: an existing row adopted after a lost create is matched, never created, on both', async (bundle) => {
  const { sdk } = await H.sdkOver(bundle, S.adoptionOrg(), { createRecovery: 'adoptExact' });
  const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
  await S.afterLostCreate(sdk, form.id);
  const row = resolved(await H.settled(sdk.pushArtifact('form', form.id)));
  assert.deepEqual(portReads(row, form.id, NATIVE), { outcome: 'matched', evidence: 'sdk-adopted-exact' });
  assert.deepEqual(composite(row, form.id), { outcome: 'matched', code: '', evidence: 'native-match' });
});

S.both('consumers of a form create whose answer was lost: the checked push and the create port never read a create or a match, and the build halts final on the SDK\u2019s words', async (bundle, which) => {
  const lostOver = async () => {
    const org = S.adoptionOrg();
    const { sdk } = await H.sdkOver(bundle, org, { createRecovery: 'adoptExact' });
    const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
    return { org, sdk, id: form.id };
  };
  const a = await lostOver();
  const checked = await pushChecked(a.sdk, 'form', a.id);
  const port = await H.settled(createPassthroughCreates().run({ kind: 'form', key: 'k' }, async () => { const b = await lostOver(); return b.sdk.pushArtifact('form', b.id); }));
  const c = await lostOver();
  const unknown = (await H.settled(c.sdk.pushArtifact('form', c.id))).error;
  const out = await buildAttempt(null, createPublicationBarrier(), { tweak: (mock) => {
    const push = mock.pushArtifact;
    mock.pushArtifact = async (type, ...rest) => { if (type === 'form') throw unknown; return push.call(mock, type, ...rest); };
  } });
  assert.equal(a.org.writes().length, 1, 'one create, never sent again');
  assert.ok(!(port.value && ['created', 'matched'].includes(port.value.outcome)), 'the port reads no create and no match');
  assert.equal(out.halt.retry, RETRY.NEVER, 'the build never runs it again by itself');
  if (which === 'trial') return;
  assert.deepEqual({ outcome: checked.outcome, code: checked.code }, { outcome: 'unknown', code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN' });
  assert.equal(retryPolicyFor(unknown), RETRY.NEVER);
  assert.ok(out.halt.message.includes(`The form may exist at ${c.id}; no second create was sent.`), out.halt.message);
});

S.both('creates-port + pushChecked: deliberate change — a later-row conflict: today refused (nothing happened); newer unknown, its primary write committed', async (bundle, which) => {
  let checked;
  const { outcome } = await S.pushRuleUpdate(bundle, { patches: [H.dataverseError(412, '0x80060882', 'Version mismatch.')] });
  const row = resolved(outcome);
  // The same scenario again, pushed by the declared reconcile's own call.
  const { outcome: again } = await S.pushRuleUpdate(bundle, {
    patches: [H.dataverseError(412, '0x80060882', 'Version mismatch.')],
    push: async (sdk, id) => { checked = await pushChecked(sdk, 'businessRule', id); return { value: checked }; },
  });
  assert.equal(again.value, checked);
  if (which === 'today') {
    assert.deepEqual(checked, { outcome: 'refused', code: 'PUSH_NOT_SAVED' });
    assert.deepEqual(composite(row, row.id), { outcome: 'refused', code: 'VERSION_CONFLICT', evidence: undefined });
    assert.deepEqual(portReads(row, row.id, NATIVE), { thrown: 'VERSION_CONFLICT', evidence: null });
    return;
  }
  assert.deepEqual({ outcome: checked.outcome, code: checked.code }, { outcome: 'unknown', code: 'VERSION_CONFLICT' });
  assert.equal(checked.sdkResult.pushFacts.primary, 'committed', 'the raw row rides along');
  assert.deepEqual(composite(row, row.id), { outcome: 'unknown', code: 'VERSION_CONFLICT', evidence: undefined });
  assert.deepEqual(portReads(row, row.id, NATIVE), { thrown: 'VERSION_CONFLICT', evidence: 'primary-committed' });
});

S.both('pushChecked: deliberate change — a rule the failed write left deactivated: today refused; newer unknown (the deactivation was written)', async (bundle, which) => {
  let checked;
  await S.pushRuleUpdate(bundle, {
    state: { statecode: 1, statuscode: 2 },
    update: H.dataverseError(400, '0x80045002', 'Cannot update a published workflow definition.'),
    patches: [{ statusCode: 204, headers: {}, body: '' }, H.dataverseError(400, '0x80040203', 'Restore refused.')],
    push: async (sdk, id) => { checked = await pushChecked(sdk, 'businessRule', id); return { value: checked }; },
  });
  if (which === 'today') assert.deepEqual(checked, { outcome: 'refused', code: 'PUSH_NOT_SAVED' });
  else assert.deepEqual({ outcome: checked.outcome, code: checked.code }, { outcome: 'unknown', code: 'BUSINESS_RULE_LEFT_DEACTIVATED' });
});

S.both('pushChecked: the preparation conflict’s real path (a clean view published, then moved on the server) is refused on both; the newer SDK sent no write', async (bundle, which) => {
  const { sdk, org } = await S.publishedThenMoved(bundle);
  assert.deepEqual(await pushChecked(sdk, 'view', S.A), { outcome: 'refused', code: 'PUSH_NOT_SAVED' });
  assert.equal(S.patchesOf(org, S.A), which === 'today' ? 1 : 0);
});

S.both('creates-port: deliberate change — a batch item whose answer was lost: today refused with CONNECTION_ERROR and no dispatch evidence; newer unknown, evidence outcome-unknown', async (bundle, which) => {
  const org = S.viewOrg({ answer: S.NO_CONTENT }, { answer: H.LOST });
  const { sdk } = await H.sdkOver(bundle, org);
  await S.editViews(sdk, [S.A, S.B]);
  const rows = resolved(await H.settled(sdk.pushAll()));
  if (which === 'today') {
    assert.deepEqual(composite(rows[1], S.B), { outcome: 'refused', code: 'CONNECTION_ERROR', evidence: undefined });
    assert.deepEqual(portReads(rows[1], S.B, NATIVE), { thrown: 'CONNECTION_ERROR', evidence: null });
    return;
  }
  assert.deepEqual(composite(rows[1], S.B), { outcome: 'unknown', code: 'PUSH_OUTCOME_UNKNOWN', evidence: undefined });
  assert.deepEqual(portReads(rows[1], S.B, NATIVE), { thrown: 'PUSH_OUTCOME_UNKNOWN', evidence: 'outcome-unknown' });
});

S.both('creates-port: deliberate change — a batch item saved and not recorded (ETIMEDOUT): today refused with the disk’s code; newer unknown, evidence saved-not-recorded', async (bundle, which) => {
  let fault;
  const org = S.viewOrg({ answer: S.NO_CONTENT }, { answer: S.NO_CONTENT, onSend: () => { fault.armed = true; } });
  const made = await H.sdkOver(bundle, org);
  fault = Object.assign(made.fault, { code: 'ETIMEDOUT' });
  await S.editViews(made.sdk, [S.A, S.B]);
  const rows = resolved(await H.settled(made.sdk.pushAll()));
  if (which === 'today') {
    assert.deepEqual(composite(rows[1], S.B), { outcome: 'refused', code: 'ETIMEDOUT', evidence: undefined });
    assert.deepEqual(portReads(rows[1], S.B, NATIVE), { thrown: 'ETIMEDOUT', evidence: null });
    return;
  }
  assert.deepEqual(composite(rows[1], S.B), { outcome: 'unknown', code: 'PUSH_SAVED_NOT_RECORDED', evidence: undefined });
  assert.deepEqual(portReads(rows[1], S.B, NATIVE), { thrown: 'PUSH_SAVED_NOT_RECORDED', evidence: 'saved-not-recorded' });
});

// --- the page backend (lib/genpage-sdk.js create and update) ------------------------------------------------------------------
// The backend settles a page write whose answer it could not use by READING the page, and sends it once more when the read finds
// it absent or as it was. On the newer SDK, a write the adapter marks never to be sent again is not read for, not sent again and not
// published: the backend stops with the instruction to reconcile that page.

const PAGE_ID = '0a0a0a0a-0000-4000-8000-00000000a0a0';
const pageCall = async (page, call) => {
  try {
    return { value: await call(page.genpage) };
  } finally {
    await page.genpage.dispose();
  }
};
const pageOutcome = async (page, call) => {
  try { return await pageCall(page, call); } catch (error) { return { error }; }
};
const createPage = (page) => pageOutcome(page, (g) => g.create({ name: 'P', source: S.PAGE_SOURCE }));
const updatePage = (page) => {
  page.server.seedPage(PAGE_ID, { name: 'P', source: 'export default function Old() { return null; }\n' });
  return pageOutcome(page, (g) => g.update(PAGE_ID, { source: S.PAGE_SOURCE, prompt: 'Change it' }));
};
const facts = (e) => [e.code, e.outcome, e.transient];

const PUBLISHED = /It was NOT sent again and NOT published/;
const lost = () => { throw new Error('Request failed: read ECONNRESET'); };
// Each fault, the backend's answer on each bundle, and the sends (change sets) and publishes it made. A string answer is the
// result's page id (the write went through); an array is the thrown [code, outcome] and the instruction the message ends with.
const PAGE_CASES = [
  { name: 'create, a change set that never arrived (the read finds no page)', run: createPage, fault: (p) => { p.server.strandBatch = (n) => n === 1; },
    today: { ok: true, sends: 2, publishes: 1 },
    trial: { thrown: ['PUSH_OUTCOME_UNKNOWN', 'unknown'], says: /whether creating it was applied is not known.*Read page \S+ back from the environment/s, sends: 1, publishes: 0 } },
  { name: 'create, an answer lost after the change set committed', run: createPage, fault: (p) => { p.server.afterCommit = lost; },
    today: { ok: true, sends: 1, publishes: 1 },
    trial: { thrown: ['PUSH_OUTCOME_UNKNOWN', 'unknown'], says: /whether creating it was applied is not known/, sends: 1, publishes: 0 } },
  { name: 'create, saved and not recorded (a full disk)', run: createPage, fault: (p) => { p.server.afterCommit = () => { p.fault().armed = true; }; },
    today: { thrown: ['ENOSPC', 'unknown'], says: /reading the page it would have .* failed too/, sends: 1, publishes: 0 },
    trial: { thrown: ['PUSH_SAVED_NOT_RECORDED', 'unknown'], says: /the service saved page \S+, but the workspace could not record it .*Fetch page \S+ with overwrite/s, sends: 1, publishes: 0 } },
  { name: 'update, a change set that never arrived (the read finds the page as it was)', run: updatePage, fault: (p) => { p.server.strandBatch = (n) => n === 1; },
    today: { ok: true, sends: 2, publishes: 1 },
    trial: { thrown: ['PUSH_OUTCOME_UNKNOWN', 'unknown'], says: /whether updating it was applied is not known.*Read page \S+ back/s, sends: 1, publishes: 0 } },
  { name: 'update, an answer lost after the change set committed', run: updatePage, fault: (p) => { p.server.afterCommit = lost; },
    today: { ok: true, sends: 1, publishes: 1 },
    trial: { thrown: ['PUSH_OUTCOME_UNKNOWN', 'unknown'], says: /whether updating it was applied is not known/, sends: 1, publishes: 0 } },
  { name: 'update, saved and not recorded (a full disk)', run: updatePage, fault: (p) => { p.server.afterCommit = () => { p.fault().armed = true; }; },
    today: { thrown: ['ENOSPC', 'unknown'], says: /MAY HAVE LANDED/, sends: 1, publishes: 0 },
    trial: { thrown: ['PUSH_SAVED_NOT_RECORDED', 'unknown'], says: /Fetch page \S+ with overwrite/, sends: 1, publishes: 0 } },
  // Identical on both: the change set refused with a 412 is a typed refusal the backend already stops on.
  { name: 'update, the change set refused with a 412', run: updatePage, fault: (p) => { p.server.failBatch = (n) => (n === 1 ? 412 : undefined); },
    today: { thrown: ['VERSION_CONFLICT', 'nothing'], says: /changed by someone else after it was read, and nothing was written/, sends: 1, publishes: 0 } },
  { name: 'create, the change set refused with a 412 (the SDK reads it as a replayed create)', run: createPage, fault: (p) => { p.server.failBatch = (n) => (n === 1 ? 412 : undefined); },
    today: { thrown: ['ARTIFACT_ALREADY_EXISTS', 'unknown'], says: /already exists, but no page \S+ can be read/, sends: 1, publishes: 0 } },
];

for (const c of PAGE_CASES) {
  const changed = c.trial !== undefined;
  const title = changed
    ? `genpage: deliberate change — ${c.name}: today ${c.today.ok ? `written, ${c.today.sends} send(s), published` : `stops with ${c.today.thrown[0]}`}; newer stops with ${c.trial.thrown[0]}, one send, nothing published`
    : `genpage: ${c.name} — the same on both bundles`;
  S.both(title, async (bundle, which) => {
    const page = S.pageBackend(bundle);
    c.fault(page);
    const out = await c.run(page);
    const want = which === 'trial' && changed ? c.trial : c.today;
    if (want.ok) {
      assert.ok(!out.error, out.error && out.error.message);
      assert.match(out.value.pageId, /^[0-9a-f-]{36}$/);
    } else {
      assert.ok(out.error, 'it stops');
      assert.deepEqual([out.error.code, out.error.outcome, out.error.transient], [...want.thrown, false]);
      assert.match(out.error.message, want.says);
      assert.match(out.error.pageId, /^[0-9a-f-]{36}$/, 'the error names the page to look for');
      if (which === 'trial' && changed) {
        assert.match(out.error.message, PUBLISHED);
        assert.equal(retryPolicyFor(out.error), RETRY.NEVER, 'the build does not run it again either');
      }
    }
    assert.deepEqual([page.sends(), page.publishes()], [want.sends, want.publishes], 'change sets sent, publishes');
  });
}

// --- the deferred default-view enrichment's publish (lib/sdk-build.js and engine/teardown/reset-publishes.js) --------------------
// The build (with --publish) and the teardown defer the enrichment's publish and owe the FIRST pending artifact of each table. Here
// one table's enrichment is the REAL bundle's, over the scripted views; the rest of the build is the simple mock. On the newer SDK a
// view the record or its receipt cannot vouch for withholds the WHOLE table's publish — in this attempt, in the next one (the same
// barrier, as build-model-app.js hands every attempt) and in the settle after a halt — and nothing of it is published.

const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const buildSpec = () => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoEnrich', displayName: 'Contoso Enrich', publisherPrefix: 'cnt' }, app: { name: 'Enrich App' },
  entities: ['project', 'task'].map((t) => ({ schemaName: `cnt_${t}`, displayName: t, pluralName: `${t}s`, primaryAttribute: { schemaName: 'cnt_name', displayName: 'Name' }, columns: [{ schemaName: 'cnt_code', displayName: 'Code', type: 'Text' }] })),
  forms: [{ entity: 'cnt_project', name: 'Project', formType: 'Main' }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Items', subAreas: [{ entity: 'cnt_project' }, { entity: 'cnt_task' }] }] }] },
});
const pendingOf = (logical) => ({ updated: [`defview-${logical}`], results: [], pendingPublish: [{ scope: { envelope: 'entity', entityLogicalName: logical }, artifacts: [{ type: 'view', id: `defview-${logical}` }] }] });
// One build attempt over `real` (cnt_task's enrichment; null: a mock one that saves) and the invocation's barrier: its halt, or none,
// and every publish it sent.
// `publish: false` is the build without --publish (the SDK publishes the enrichment itself); `tweak(sdk)` changes the mock first.
async function buildAttempt(real, barrier, { publish = true, tweak, place } = {}) {
  const { sdk, calls } = makeSimpleMockSdk();
  const query = sdk.queryRecords;
  sdk.queryRecords = async (entity, ...rest) => (entity === 'systemform' ? [] : query(entity, ...rest));
  sdk.enrichDefaultViews = async (logical, cols, opts) => (logical === 'cnt_task' && real ? real.enrichDefaultViews('new_task', S.COLUMNS, opts) : pendingOf(logical));
  // The mock stands for the SDK whose enrichment it hands on, so it answers typed outcomes exactly when that SDK does.
  if (real) markTypedOutcomes(sdk, typedOutcomesOf(real));
  sdk.publishArtifact = async (type, id) => { calls.push(['publish', `${type} ${id}`]); return { type, id, shipped: true, publish: { kind: 'verified' } }; };
  sdk.publishArtifacts = async (targets) => {
    calls.push(...targets.map(({ type, id }) => ['publish', `${type} ${id}`]));
    return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } }));
  };
  if (tweak) tweak(sdk);
  const published = () => calls.filter((c) => c[0] === 'publish').map((c) => c[1]);
  try {
    await runSdkBuild(buildSpec(), { sdk, apply: true, publish, publicationBarrier: barrier, warn: () => {}, ...place });
    return { published: published() };
  } catch (halt) {
    return { halt, published: published() };
  }
}

const unrecordedB = (org, fault) => Object.assign(fault, { code: 'ETIMEDOUT', only: new RegExp(`^\\.metadata/views/${S.B}\\.`) });
// Each case: the second view's PATCH answer, the local fault, and per bundle the halt [code, retry] and the views the table's hold names.
const ENRICH_CASES = [
  { name: 'the second view saved and not recorded (ETIMEDOUT)', patchB: (arm) => ({ answer: S.NO_CONTENT, onSend: arm }), fault: unrecordedB,
    today: { halt: ['ETIMEDOUT', RETRY.SERVICE] }, trial: { halt: ['PUSH_SAVED_NOT_RECORDED', RETRY.NEVER], held: [S.B] } },
  { name: 'the second view\u2019s write answer lost', patchB: () => ({ answer: H.LOST }),
    today: { halt: ['CONNECTION_ERROR', RETRY.SERVICE] }, trial: { halt: ['PUSH_OUTCOME_UNKNOWN', RETRY.NEVER], held: [S.B] } },
  { name: 'the whole record not recorded (the manifest update failed)', patchB: (arm) => ({ answer: S.NO_CONTENT, onSend: arm }),
    fault: (org, fault) => Object.assign(fault, { on: 'readText', only: new RegExp(`${S.B}\\.json$`) }),
    today: { halt: null }, trial: { halt: ['WORKSPACE_MANIFEST_NOT_RECORDED', RETRY.NEVER], held: [S.A, S.B] } },
  // Identical on both: a refusal by value wrote nothing, so the first view's save is owed and published as today.
  { name: 'the second view refused after the first saved (412)', patchB: () => ({ answer: H.dataverseError(412, '0x80060882', 'Version mismatch.') }),
    today: { halt: ['version-conflict', RETRY.NEVER] } },
];
async function enrichOver(bundle, c) {
  let fault;
  const org = S.viewOrg({ answer: S.NO_CONTENT }, c.patchB(() => { fault.armed = true; }));
  const made = await H.sdkOver(bundle, org);
  fault = made.fault;
  if (c.fault) c.fault(org, fault);
  return { org, sdk: made.sdk };
}

for (const c of ENRICH_CASES) {
  const changed = c.trial !== undefined;
  S.both(changed
    ? `build enrichment: deliberate change — ${c.name}: today the table's publish is owed (and paid); newer the whole table's publish is withheld in this attempt, the next one and the settle after the halt`
    : `build enrichment: ${c.name} — the same on both bundles`, async (bundle, which) => {
    const want = which === 'trial' && changed ? c.trial : c.today;
    const { org, sdk } = await enrichOver(bundle, c);
    const barrier = createPublicationBarrier();
    const first = await buildAttempt(sdk, barrier);
    assert.deepEqual([S.patchesOf(org, S.A), S.patchesOf(org, S.B)], [1, 1], 'each view written once, never again');
    assert.deepEqual(first.halt ? [first.halt.code, first.halt.retry] : null, want.halt);
    if (!want.held) {
      assert.deepEqual(barrier.withheld(), []);
      if (first.halt) assert.deepEqual(first.halt.owedPublishes.map((t) => t[1]), ['defview-cnt_project', S.A], 'the first saved view stands for its table');
      else assert.ok(first.published.includes(`view ${S.A}`), first.published.join(', '));
      const retry = await buildAttempt(null, barrier);
      assert.ok(!retry.halt && retry.published.includes('view defview-cnt_task'), 'the next attempt publishes the table');
      return;
    }
    assert.deepEqual(first.halt.owedPublishes.map((t) => t[1]), ['defview-cnt_project'], 'the halt owes no publish of the held table');
    assert.deepEqual(barrier.withheld().map((w) => [w.table, w.skipped]), [['cnt_task', ['default views of cnt_task']]]);
    assert.match(barrier.withheld()[0].blockedBy[0], new RegExp(`view ${want.held.join(', ')} may hold a write the workspace did not record — fetch it with overwrite and review it`));
    assert.equal(barrier.allowTarget(['view', S.A], 'settle after a halt'), true, 'a target the barrier never noted is not owed at all (the halt left it out)');
    // The next attempt saves the table's views cleanly and still publishes nothing of it: the app that holds its form is not written.
    const retry = await buildAttempt(null, barrier);
    assert.equal(retry.halt && retry.halt.code, 'publication-withheld');
    assert.deepEqual(retry.published.filter((p) => /cnt_task|^app /.test(p)), [], 'nothing of the held table is published');
  });
}

// The hold outlives the invocation (lib/default-view-holds.js): a NEW build of the same workspace — a new barrier, as a new CLI run
// has — loads it, so the held table is neither enriched nor published again. Today's bundle holds nothing, so it records nothing.
S.both('build enrichment: deliberate change — a held table stays held for the next invocation of the same workspace', async (bundle, which) => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-hold-'));
  try {
    const place = { workspaceDir, env: H.ORIGIN };
    const { sdk } = await enrichOver(bundle, ENRICH_CASES[0]);
    const first = await buildAttempt(sdk, createPublicationBarrier(), { place });
    assert.ok(first.halt, 'the first invocation stops at the view');
    const file = path.join(workspaceDir, 'default-view-holds.json');
    assert.equal(fs.existsSync(file), which === 'trial');
    if (which !== 'trial') return;
    let enriched = 0;
    const second = await buildAttempt(null, createPublicationBarrier(), { place, tweak: (mock) => {
      markTypedOutcomes(mock, true);
      const enrich = mock.enrichDefaultViews;
      mock.enrichDefaultViews = async (logical, ...rest) => { if (logical === 'cnt_task') enriched += 1; return enrich(logical, ...rest); };
    } });
    assert.equal(enriched, 0, 'the held table is not enriched again');
    assert.deepEqual(second.published.filter((p) => /cnt_task|^app /.test(p)), [], 'nothing of the held table is published');
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

// The teardown resets the built-in default views of each table before its relationships are deleted, and pays the publish each reset
// owes once (engine/teardown/reset-publishes.js). cnt_child2's reset is the REAL bundle's.
const teardownSpec = () => ({
  solution: { uniqueName: 'ContosoTeardown', publisherPrefix: 'cnt' },
  entities: ['cnt_parent', 'cnt_child1', 'cnt_child2'].map((t) => ({ schemaName: t, primaryAttribute: { schemaName: 'cnt_name' }, columns: [{ schemaName: 'cnt_code', type: 'Text' }] })),
  relationships: [1, 2].map((i) => ({ type: 'OneToMany', referenced: 'cnt_parent', referencing: `cnt_child${i}`, lookup: { schemaName: `cnt_ParentId${i}` } })),
});
async function teardownOver(real) {
  const calls = [];
  const sdk = {
    resolveArtifact: async (kind, identity) => (kind === 'solution' ? [{ id: 'sol-1', name: identity.uniqueName }] : []),
    enrichDefaultViews: async (logical, cols, opts) => (logical === 'cnt_child2' ? real.enrichDefaultViews('new_task', S.COLUMNS, opts) : pendingOf(logical)),
    publishArtifact: async (type, id) => { calls.push(`${type} ${id}`); return { type, id, shipped: true, publish: { kind: 'verified' } }; },
    publishArtifacts: async (targets) => { calls.push(...targets.map(({ type, id }) => `${type} ${id}`)); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); },
    deleteRelationship: async (schemaName) => { calls.push(`delete ${schemaName}`); },
    deleteTable: async () => {},
    deleteSolution: async () => {},
  };
  const warnings = [];
  const result = await runTeardown(teardownSpec(), { apply: true, env: H.ORIGIN }, { sdk, emit: () => {}, warn: (w) => warnings.push(w) });
  return { result, published: calls.filter((c) => !c.startsWith('delete')), deletes: calls.filter((c) => c.startsWith('delete')), warnings };
}

for (const c of ENRICH_CASES) {
  const changed = c.trial !== undefined;
  S.both(changed
    ? `teardown reset: deliberate change — ${c.name}: today the table's reset is published; newer the teardown stops there, not ok — nothing more is published or deleted, and a warning names the view to fetch and review`
    : `teardown reset: ${c.name} — the same on both bundles`, async (bundle, which) => {
    const want = which === 'trial' && changed ? c.trial : c.today;
    const { org, sdk } = await enrichOver(bundle, c);
    const out = await teardownOver(sdk);
    assert.deepEqual([S.patchesOf(org, S.A), S.patchesOf(org, S.B)], [1, 1], 'each view written once, never again');
    if (!want.held) {
      assert.deepEqual(out.deletes, ['delete cnt_parent_cnt_child1', 'delete cnt_parent_cnt_child2'], 'the relationships are deleted as before');
      assert.deepEqual(out.published, ['view defview-cnt_child1', `view ${S.A}`]);
      assert.deepEqual(out.warnings.filter((w) => /default-view reset/.test(w)), []);
      return;
    }
    assert.equal(out.result.ok, false);
    assert.deepEqual(out.result.survivors.map((r) => [r.id, r.cause]), want.held.map((id) => [id, 'write-unrecorded']));
    assert.deepEqual(out.deletes, [], 'no relationship is deleted');
    assert.deepEqual(out.published, [], 'nothing is published after the stop');
    assert.deepEqual(out.warnings.filter((w) => /default-view reset/.test(w)), [
      'default-view reset for cnt_child1 is saved and was not published: the teardown stopped at a row it keeps, so nothing more was sent — the next relationship delete may still report the lookup as still referenced; build the app again to settle the managed change, then rerun the teardown',
      `default-view reset for cnt_child2 was not published: view ${want.held.join(', ')} may hold a write the workspace did not record — fetch it with overwrite and review it before its table is published; the next relationship delete may still report the lookup as still referenced`,
    ]);
  });
}

// --- closed gaps: what the consumers once did wrong on the newer SDK, each now asserting what happens -----------------------------
// No known gap is left (docs/architecture/guardrails.md, "The newer SDK bundle's typed outcomes: no known gap"). Each was a run-level
// hole, not one consumer's: a final outcome (unknown, saved but not recorded) has to veto the whole attempt — the limiter's other
// workers, the outer retry, publish, clean-up and a restart — and that is built on the write composition root. Each closed gap's
// test runs only with the newer bundle loaded (and skips, saying so, without it) and drives the real bundle. A gap found later is
// closed in the change that finds it, never listed: KNOWN_GAPS (below) is empty and its ceiling is 0.
const timedOut = () => Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' });
// A real final outcome of the newer SDK: a single view push whose answer was lost (PUSH_OUTCOME_UNKNOWN, never to be sent again).
async function lostViewPush(bundle) {
  const org = S.viewOrg({ answer: S.NO_CONTENT }, { answer: H.LOST });
  const { sdk } = await H.sdkOver(bundle, org);
  await S.editViews(sdk, [S.B]);
  return { org, sdk, push: () => sdk.pushArtifact('view', S.B) };
}

// A form create the SDK answered final: its table is blocked on the invocation's barrier before the attempt's error is chosen, so
// the halt owes no publish of that table, and the next attempt with the same barrier publishes nothing of it either. The block is
// the build's one choke point's (final-outcome-veto.js, installed on a typed provisioning SDK): the mock answers typed outcomes, and
// the SDK's final answer is re-addressed to the form this build pushed, as a typed SDK names the row it was asked to push.
closed('a form create of unknown outcome holds its table\u2019s publish, in the halt and in the next attempt', async (bundle) => {
  const made = await H.sdkOver(bundle, H.scriptedOrg([{ method: 'POST', path: /\/systemforms(\?|$)/, answer: H.LOST }]));
  const form = await made.sdk.createArtifact('form', { name: 'Project', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
  const unknown = (await H.settled(made.sdk.pushArtifact('form', form.id))).error;
  const pushedAs = (id) => Object.defineProperty(Object.assign(new Error(unknown.message, { cause: unknown.cause }), { code: unknown.code }), 'pushFacts', { value: Object.freeze({ ...pushFactsOf(unknown), id }) });
  const barrier = createPublicationBarrier();
  const out = await buildAttempt(null, barrier, { tweak: (mock) => {
    markTypedOutcomes(mock, true);
    const push = mock.pushArtifact;
    mock.pushArtifact = async (type, id, ...rest) => { if (type === 'form') throw pushedAs(id); return push.call(mock, type, id, ...rest); };
  } });
  // The form create's own stop (lib/push-outcome.js unansweredCreateHalt reads the SDK's error beneath the adapter's), never sent again.
  assert.deepEqual([out.halt.code, out.halt.retry], ['ARTIFACT_CREATE_OUTCOME_UNKNOWN', RETRY.NEVER]);
  assert.deepEqual(out.halt.owedPublishes.map((t) => t[1]).filter((id) => /cnt_project/.test(id)), [], 'the halt owes no publish of the form\u2019s table');
  assert.deepEqual(barrier.withheld().map((w) => w.table), ['cnt_project']);
  assert.match(barrier.withheld()[0].blockedBy[0], /^form form-1 \(PUSH_OUTCOME_UNKNOWN: its outcome is final, so it is not sent again; read it back/);
  const retry = await buildAttempt(null, barrier);
  assert.deepEqual(retry.published.filter((p) => /cnt_project|^app /.test(p)), [], 'nothing of the held table is published by the next attempt');
});

// The typed SDK's enrichment is the deferred, inspected form on every route (with --publish and without), and a table the
// invocation holds for a view that may hold an unrecorded write is not enriched again: the write is sent once. The teardown's own
// reset of such a view stops the run, not ok, before any relationship of its table is deleted.
closed('a default view whose write may stand is not sent again, with and without --publish, and stops the teardown', async (bundle) => {
  for (const publish of [true, false]) {
    const { org, sdk } = await enrichOver(bundle, ENRICH_CASES[1]);
    const barrier = createPublicationBarrier();
    const first = await buildAttempt(sdk, barrier, { publish });
    assert.deepEqual(first.halt && [first.halt.code, first.halt.retry], ['PUSH_OUTCOME_UNKNOWN', RETRY.NEVER], `publish ${publish}`);
    assert.deepEqual(barrier.withheld().map((w) => w.table), ['cnt_task'], `publish ${publish}`);
    await buildAttempt(sdk, barrier, { publish });
    assert.equal(S.patchesOf(org, S.B), 1, `publish ${publish}: the lost write is sent once`);
  }
  const { sdk } = await enrichOver(bundle, ENRICH_CASES[0]);
  const out = await teardownOver(sdk);
  assert.equal(out.result.ok, false, 'the teardown stops at the reset it cannot vouch for');
  assert.deepEqual(out.deletes, [], 'no relationship is deleted');
});

// A create receipt, and the origin and removal authority a created row's binding carries, come from the completed push's facts, never
// from the create branch chosen: an adopted or unchanged row wrote nothing, so the pass-through port answers it matched (bound as
// adopted, engine/contract/declared-reconcile.js createThroughPort), and the checked push answers it unchanged — never created,
// saved or refused.
closed('the pass-through create paths and the checked push answer an adopted or unchanged row as matched, never created', async (bundle) => {
  const adopt = async () => {
    const { sdk } = await H.sdkOver(bundle, S.adoptionOrg(), { createRecovery: 'adoptExact' });
    const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
    await S.afterLostCreate(sdk, form.id);
    return { sdk, id: form.id };
  };
  const a = await adopt();
  const out = await createPassthroughCreates().run({ kind: 'form', key: 'k' }, () => a.sdk.pushArtifact('form', a.id));
  assert.deepEqual([out.result.pushFacts.outcome, out.outcome, out.evidence, out.id], ['adopted', 'matched', 'native-match', a.id], 'the raw push');
  const b = await adopt();
  const checkedB = await pushChecked(b.sdk, 'form', b.id);
  assert.deepEqual([checkedB.outcome, checkedB.code, checkedB.id], ['unchanged', '', b.id], 'the checked push of an adoption');
  assert.deepEqual([interpretCompositePush(checkedB, { id: b.id }).outcome, interpretCompositePush(checkedB, { id: b.id }).evidence], ['matched', 'native-match'], 'the stable port reads it as a match');
  const c = await adopt();
  const port = await createThroughPort({ creates: createPassthroughCreates() }, { kind: 'form', key: 'k' }, () => pushChecked(c.sdk, 'form', c.id));
  assert.deepEqual([port.status, port.id], ['matched', c.id], 'the port: matched, which a helper binds as adopted');
  const { sdk } = await H.sdkOver(bundle, H.scriptedOrg([]));
  const bar = await sdk.createArtifact('command', { entityLogicalName: 'account', commandBars: [] });
  const checked = await pushChecked(sdk, 'command', bar.id);
  assert.deepEqual([checked.outcome, checked.sdkResult.pushFacts.outcome], ['unchanged', 'unchanged'], 'nothing written is unchanged');
  // A command bar's id is its table's logical name, never a GUID: its unchanged push through the port is matched all the same.
  const again = await H.sdkOver(bundle, H.scriptedOrg([]));
  const bar2 = await again.sdk.createArtifact('command', { entityLogicalName: 'account', commandBars: [] });
  const portBar = await createThroughPort({ creates: createPassthroughCreates() }, { kind: 'command', key: 'account' }, () => pushChecked(again.sdk, 'command', bar2.id));
  assert.deepEqual([portBar.status, portBar.id], ['matched', bar2.id], 'the port: a command bar is matched at its table, never unknown');
});

// A partial push (a bar whose first new button was created and whose second was refused, the workspace recording what came back)
// is never a create: the port answers it unknown, at the id the SDK answered (never one it minted), with what was proved.
closed('a partial push whose first write committed and was recorded is unknown, never created, and no id is invented', async (bundle) => {
  const refused = H.dataverseError(403, '0x80040220', 'Refused.');
  let run;
  await S.pushTwoButtons(bundle, refused, { metaTimesOut: false, push: async (sdk, id) => {
    run = await createPassthroughCreates().run({ kind: 'command', key: 'account' }, () => pushChecked(sdk, 'command', id));
    return { value: run };
  } });
  const facts = pushFactsOf(run.result.failure) || pushFactsOf(run.result.sdkResult);
  assert.deepEqual([facts.outcome, facts.primary, facts.local && facts.local.kind], ['partial', 'committed', 'recorded'], 'what the SDK said');
  assert.deepEqual([run.outcome, run.id], ['unknown', facts.id], 'the raw port: unknown, at the SDK\'s id');
  let port;
  await S.pushTwoButtons(bundle, refused, { metaTimesOut: false, push: async (sdk, id) => {
    port = await createThroughPort({ creates: createPassthroughCreates() }, { kind: 'command', key: 'account' }, () => pushChecked(sdk, 'command', id));
    return { value: port };
  } });
  assert.deepEqual([port.status, port.id, port.writeReceipt && port.writeReceipt.proved.map((e) => e.targetId)], ['unknown', facts.id, ['51111111-5555-5555-5555-555555555555']], 'createThroughPort: unknown, with what was proved');
});

// The checked push's unknown answer carries which effect was proved (with its id), which write is unknown, the recording state and
// both causes; a manifest failure halts naming every view it cannot vouch for.
closed('a partial or unknown push answers what was proved, what is not known, the recording state and both causes, and a manifest failure halts naming its views', async (bundle) => {
  // A refused second POST is the SDK's 'partial' (its effects); one whose answer timed out is 'unknown' (its known effects).
  for (const [status, code, effects] of [[403, 'CONNECTION_ERROR', 'effects'], [408, 'PUSH_OUTCOME_UNKNOWN', 'knownEffects']]) {
    let thrown;
    let checked;
    await S.pushTwoButtons(bundle, H.dataverseError(status, '0x80040220', 'Refused.'), { metaTimesOut: true, push: async (sdk, id) => {
      const wrapped = Object.create(sdk);
      wrapped.pushArtifact = (...args) => sdk.pushArtifact(...args).catch((e) => { thrown = e; throw e; });
      checked = await pushChecked(wrapped, 'command', id);
      return { value: checked };
    } });
    const facts = pushFactsOf(thrown);
    assert.deepEqual([facts.primary, facts.local.kind, facts[effects].map((e) => e.targetId)], ['committed', 'notRecorded', ['51111111-5555-5555-5555-555555555555']], `${status}: what the SDK said`);
    const r = checked.writeReceipt;
    assert.deepEqual([checked.outcome, checked.code, r.proved.map((e) => e.targetId), r.unknown, r.recording], ['unknown', code, ['51111111-5555-5555-5555-555555555555'], { type: 'command', id: facts.id }, 'notRecorded'], `${status}: the receipt`);
    assert.deepEqual(r.causes, { remote: facts.error.code, local: facts.local.error.code }, `${status}: both causes, each the SDK's own`);
    assert.ok(r.causes.remote && r.causes.local, `${status}: a remote and a local cause`);
    assert.match(writeReceiptWords(r), /^written for certain: 51111111-5555-5555-5555-555555555555; not known: command /, `${status}: in words`);
  }
  const { sdk } = await enrichOver(bundle, ENRICH_CASES[2]);
  const first = await buildAttempt(sdk, createPublicationBarrier());
  assert.equal(first.halt.code, 'WORKSPACE_MANIFEST_NOT_RECORDED');
  assert.equal(first.halt.retry, RETRY.NEVER);
  assert.ok(first.halt.message.includes(S.A) && first.halt.message.includes(S.B), `the halt names both views: ${first.halt.message}`);
});

// A closed gap: its test runs only with the newer bundle loaded, as a known gap's does, and asserts what now happens.
function closed(name, run) {
  test(`newer SDK: ${name}`, { skip: H.skipWithoutTrial() }, () => run(H.trial()));
}

// The limiter's winner: a final outcome in flight outranks a first-in-time failure that would run the attempt again, through the
// build's own runner too (each worker's failure wrapped in its step's halt), so the attempt ends never-retry naming that write.
closed('a final outcome in flight is what the limiter reports, over a first-in-time failure that would run the attempt again', async (bundle) => {
  for (const viaRunner of [false, true]) {
    const view = await lostViewPush(bundle);
    let final;
    const first = timedOut();
    const runner = makeRunner({ emit: () => {}, total: 2 });
    const limit = viaRunner ? runner.mapLimit : mapLimit;
    const step = (i, fn) => (viaRunner ? runner.run('views', `view ${i}`, fn) : fn());
    const thrown = await limit([0, 1], 2, (i) => step(i, async () => {
      if (i === 0) throw first;
      try { return await view.push(); } catch (e) { final = e; throw e; }
    })).then(() => null, (e) => e);
    assert.deepEqual([final.code, retryPolicyFor(final)], ['PUSH_OUTCOME_UNKNOWN', RETRY.NEVER], 'the in-flight write is final');
    assert.equal(retryPolicyFor(thrown), RETRY.NEVER, `runner ${viaRunner}: the attempt is never run again`);
    assert.equal(viaRunner ? thrown.cause : thrown, final, `runner ${viaRunner}: the final outcome is the one reported`);
    assert.equal(S.patchesOf(view.org, S.B), 1, 'the lost write was sent once');
  }
});

// A failed app-pin repair: the repair push's final error is what the repair answers, so the app is never accepted as saved.
closed('a failed app-pin repair answers the repair push\u2019s final error, never the earlier success', async (bundle) => {
  const view = await lostViewPush(bundle);
  const unknown = await view.push().then(() => assert.fail('the push is unknown'), (e) => e);
  const fake = PIN.double({ members: [] });
  const out = await reconcileUnconfirmedPin({ provision: fake.provision, appId: APP, intent: PIN.intent(), pushed: PIN.lostPin(), push: async () => { throw unknown; } })
    .then((value) => ({ value }), (error) => ({ error }));
  assert.equal(out.error, unknown, 'the repair rejects with the final error itself');
  assert.equal(pushFactsOf(out.error).resend, 'never');
  assert.equal(retryPolicyFor(out.error), RETRY.NEVER);
});

// A page create the SDK answered final: the build keeps that verdict in the create's own pending record (recordPageVerdict), and a
// backend that resumes the id with the record's sends refuses to send the change set again or publish, until the page is reviewed.
closed('a page create halted final keeps its verdict in its pending record, and a fresh backend resuming the id sends nothing', async (bundle) => {
  const page = S.pageBackend(bundle);
  page.server.strandBatch = (n) => n === 1;
  let sent = null;
  const first = await pageOutcome(page, (g) => g.create({ name: 'P', source: S.PAGE_SOURCE, beforeSend: async (id, what) => { sent = { id, what }; } }));
  assert.equal(first.error.code, 'PUSH_OUTCOME_UNKNOWN');
  const dir = makeTempDir('page-verdict-');
  recordPagePending(dir, 'contoso_app', 'p', sent.id, sent.what.name, H.ORIGIN, sent.what.sourceSha256);
  assert.equal(recordPageVerdict(dir, 'contoso_app', 'p', sent.id, sent.what, H.ORIGIN, first.error), true);
  const [record] = readPendingCreations(dir, 'contoso_app', H.ORIGIN).get('p');
  const fresh = makeGenpageSdk(H.ORIGIN, { createSdk: async () => (await H.sdkOver(bundle, null, { httpClient: page.server.http(), pageCompiler: true })).sdk });
  const again = await pageOutcome({ genpage: fresh }, (g) => g.create({ name: 'P', source: S.PAGE_SOURCE, pageId: record.pageId, sentBefore: record.sent }));
  assert.deepEqual([again.error && again.error.code, again.error && again.error.outcome, again.error && again.error.pageId], ['GENPAGE_CREATE_FINAL', 'unknown', sent.id]);
  assert.deepEqual([page.sends(), page.publishes()], [1, 0], 'one change set, no publish');
});

// The known gaps by name: none. Every gap once pinned here is closed and its test asserts what now happens; a gap found later is
// closed in the change that finds it, not listed (the ceiling is never raised).
const KNOWN_GAPS = Object.freeze([]);
const KNOWN_GAP_CEILING = 0;
// A known gap's registration as this file would write it, at the start of a line: gap('<name>', … Built from parts so that this
// line and the controls below are not registrations themselves.
const GAP_HEAD = ['gap', "('"];
const gapNames = (src) => [...new Set([...src.matchAll(new RegExp(`^${GAP_HEAD.join('').replace(/[()]/g, '\\$&')}([^']+)',`, 'gm'))].map((m) => m[1]))].sort();

test('known gaps: none is registered and the list stays empty; negative control — a gap registered without its name listed, or a listed gap whose test is gone, is a mismatch', () => {
  const src = fs.readFileSync(__filename, 'utf8').replace(/\r\n/g, '\n');
  const listed = [...KNOWN_GAPS].sort();
  assert.deepEqual(gapNames(src), listed, 'every known-gap test is listed, and every listed gap has its test');
  assert.ok(KNOWN_GAPS.length <= KNOWN_GAP_CEILING, 'the ceiling only goes down, and it is 0: a gap found later is closed, never listed');
  // Negative controls on a planted gap: registered without its name in the list it is a mismatch; listed, it matches; and the same
  // list with its registration gone is a mismatch again.
  const planted = `${src}\n${GAP_HEAD.join('')}an opening nobody listed', 'x', () => {});\n`;
  assert.notDeepEqual(gapNames(planted), listed, 'an unlisted gap');
  const plantedList = [...listed, 'an opening nobody listed'].sort();
  assert.deepEqual(gapNames(planted), plantedList, 'control: the planted gap, listed, matches');
  assert.notDeepEqual(gapNames(src), plantedList, 'a listed gap whose test is gone');
});
