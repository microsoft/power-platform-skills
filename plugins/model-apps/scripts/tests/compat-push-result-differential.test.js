'use strict'; // @test area=build layer=root kind=transition
// THE PUSH RESULT ADAPTER, OVER BOTH REAL BUNDLES (engine/compat/push-result.js).
//
// The same scripted service answers and local faults are given to two real SDK bundles behind the compat entry: today's vendored
// one, and a newer SDK's (MODEL_APPS_TRIAL_SDK_VENDOR; its tests skip, and say so, where that is unset). The newer SDK answers a
// push with a typed outcome; the adapter maps it back to the result the plugin reads. Each scenario pins, per bundle, what the
// entry point resolves with or throws, how many times the write went on the wire (the plugin's own HTTP client decides re-sends),
// what the build would do with it (lib/push-outcome.js and lib/retry-policy.js), and the richer facts carried beside it.
//
// Where the two bundles agree, the newer one is asserted to give the plugin the same legacy fields. Where the adapter's table
// makes a deliberate change, the test is named for it and states what today's bundle answers, so the change is reviewed, not
// discovered. On today's bundle the adapter is inert: no result carries the facts it adds (compat-push-result.test.js proves the
// same object is returned), and a push member is the very function every other member is, so it settles on the same job
// (the scheduling tests at the end).
//
// Reached here through a real bundle (outcome · local recording, R/N/– = recorded/notRecorded/notAttempted, as the newer SDK
// reports it and each test asserts): saved·R (follow-up complete, partial, and unknown — an environment variable's value refused or
// answered 408; publish submitted), saved·N (single, batch item, enrichment stop), refused by value (a write's 412, a preparation
// VERSION_CONFLICT with no write) and thrown (a validation refusal), failed·– (a 400), partial·– (a rule's later step: thrown, a
// later-row 412 and a rule left deactivated by value), partial·R and partial·N (a command bar's second button refused),
// partial·– with a publish that failed (403),
// unknown·– (lost, 408, 429, 5xx, a publish answering 408), unknown·R and unknown·N (a command bar's second button answering 408),
// adopted·R and adopted·N, unchanged·R and unchanged·N, notAttempted, and a whole-batch manifest rejection.
// Table-only (compat-push-result.test.js; no fake here makes either bundle produce them): a publish `verified`, `notApplicable` or
// `unverifiable` reached through a push, a compensated primary, a malformed or hostile answer, and by-value codes other than the
// ones above.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers/push-result-bundles.js');
const { retryPolicyFor, RETRY } = require('../lib/retry-policy.js');
const { pushFailed, requireSuccessfulPush, unansweredCreateHalt } = require('../lib/push-outcome.js');
const {
  A, B, NO_CONTENT, both, VIEWS, viewOrg, patchesOf, editViews, pushRuleUpdate, adoptionOrg, afterLostCreate, ENTITY, pushTwoButtons, pushPublishedApp,
  publishedThenMoved, COLUMNS, enrich,
} = require('./helpers/push-result-scenarios.js');

// What the build does with a row (push-outcome.js requireSuccessfulPush): goes on, or halts with a code and a retry decision.
function buildDecision(row) {
  try {
    requireSuccessfulPush(row, `view ${row.id}`, () => {});
    return { goesOn: true };
  } catch (halt) {
    return { halt: halt.code, retry: halt.retry };
  }
}
// The legacy fields of a row the plugin reads, without the SDK's own error object (its minified class name differs by bundle).
const legacy = (row) => ({
  saved: row.saved, shipped: row.shipped, publish: row.publish.kind,
  ...(row.adoptedExisting !== undefined ? { adoptedExisting: row.adoptedExisting } : {}),
  ...(row.error ? { code: row.error.code } : {}),
});
const thrown = (outcome) => {
  assert.ok(outcome.error, `expected a throw, got ${JSON.stringify(outcome.value)}`);
  return { code: outcome.error.code, retry: retryPolicyFor(outcome.error) };
};
const resolved = (outcome) => {
  assert.ok(!outcome.error, `expected a result, got a throw: ${outcome.error && outcome.error.stack}`);
  return outcome.value;
};

const noFacts = (value) => assert.equal(Object.getOwnPropertyDescriptor(value, 'pushFacts'), undefined, 'today\u2019s result passes through untouched');

// --- single push: the same answer on both ---------------------------------------------------------------------------------

both('an acknowledged save is saved:true, sent once', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A]);
  const row = resolved(await H.settled(sdk.pushArtifact('view', A)));
  assert.deepEqual(legacy(row), { saved: true, shipped: false, publish: 'notRequested' });
  assert.equal(patchesOf(org, A), 1);
  assert.deepEqual(buildDecision(row), { goesOn: true });
  if (which === 'today') noFacts(row);
  else assert.deepEqual({ outcome: row.pushFacts.outcome, local: row.pushFacts.local, followUp: row.pushFacts.followUp }, { outcome: 'saved', local: { kind: 'recorded' }, followUp: { kind: 'complete' } });
});

// The edit made elsewhere is refused only for the version the SDK read: Dataverse answers 412 to a PATCH whose If-Match names the
// ETag the GET returned, and applies one with no precondition, a wildcard or another tag — so the fake answers that by success,
// and a push that dropped or widened its precondition fails here instead of being refused for it. A request that names If-Match
// twice in two casings leaves with only one of them (Node keeps the last), so it is not a precondition the fake can trust either:
// the 412 needs exactly one If-Match, in any casing, equal to the read tag.
const onlyTheReadVersion = (sent, readEtag) => { const tags = H.headersOf(sent, 'If-Match'); return tags.length === 1 && tags[0] === readEtag; };
both('a 412 on the write is a VERSION_CONFLICT row, never sent again', async (bundle, which) => {
  const READ_ETAG = VIEWS[A]['@odata.etag'];
  const conflict = H.dataverseError(412, '0x80060882', 'The version of the existing record does not match.');
  // The control: only the read tag, sent once, is the precondition — not none, a wildcard, another tag or the read tag shadowed by a second casing.
  assert.deepEqual([{ 'If-Match': READ_ETAG }, { 'if-match': READ_ETAG }, {}, { 'If-Match': '*' }, { 'If-Match': 'W/"9"' }, { 'If-Match': READ_ETAG, 'if-match': '*' }]
    .map((headers) => onlyTheReadVersion({ headers }, READ_ETAG)), [true, true, false, false, false, false]);
  const org = viewOrg({ answer: (sent) => (onlyTheReadVersion(sent, READ_ETAG) ? conflict : NO_CONTENT) });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A]);
  const row = resolved(await H.settled(sdk.pushArtifact('view', A)));
  assert.deepEqual(org.requests.filter((r) => r.method === 'PATCH').map((r) => H.headersOf(r, 'If-Match')), [[READ_ETAG]], 'the write names the version it read, once');
  assert.deepEqual(legacy(row), { saved: false, shipped: false, publish: 'notRequested', code: 'VERSION_CONFLICT' });
  assert.equal(patchesOf(org, A), 1);
  assert.deepEqual(buildDecision(row), { halt: 'version-conflict', retry: RETRY.NEVER });
  if (which === 'trial') assert.equal(row.pushFacts.outcome, 'refused');
});

both('a 400 refusal throws the SDK\u2019s CONNECTION_ERROR, never run again', async (bundle, which) => {
  const org = viewOrg({ answer: H.dataverseError(400, '0x80040203', 'Invalid argument.') });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A]);
  const outcome = await H.settled(sdk.pushArtifact('view', A));
  assert.deepEqual(thrown(outcome), { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
  assert.equal(patchesOf(org, A), 1);
  if (which === 'trial') assert.equal(outcome.error.pushFacts.outcome, 'failed', 'the facts ride on the thrown error');
});

// The preparation-conflict exception, on the path that reaches it: a view fetched clean and published in this session, whose
// server version then moves, pushed with no edit. The vendored SDK sends the write and returns the server's 412 by value; the
// newer SDK refuses before sending (its published-token check) and returns the refusal by value. Same row, one write fewer.
both('deliberate change — a clean view published in the session whose server version then moved, pushed with no edit: today one refused PATCH; newer no write; both a by-value VERSION_CONFLICT row', async (bundle, which) => {
  const { sdk, org } = await publishedThenMoved(bundle);
  const row = resolved(await H.settled(sdk.pushArtifact('view', A)));
  assert.deepEqual(legacy(row), { saved: false, shipped: false, publish: 'notRequested', code: 'VERSION_CONFLICT' });
  assert.deepEqual(buildDecision(row), { halt: 'version-conflict', retry: RETRY.NEVER });
  assert.equal(patchesOf(org, A), which === 'today' ? 1 : 0);
  assert.deepEqual(org.writes().map((w) => w.path.replace(/\?.*$/, '')), which === 'today' ? ['/PublishXml', `/savedqueries(${A})`] : ['/PublishXml']);
  if (which === 'trial') assert.equal(row.pushFacts.outcome, 'refused');
  else noFacts(row);
});

// A store that times out (ETIMEDOUT, as a network share does) fails the recording with a code the plugin's retry policy also reads
// as a transport fault: today the build would run the push again, and send a write the server already acknowledged.
for (const [disk, todayRetry] of [['ENOSPC', RETRY.NEVER], ['ETIMEDOUT', RETRY.SERVICE]]) {
  const change = todayRetry === RETRY.NEVER ? '' : `deliberate change — today ${disk} is run again by the build; `;
  both(`${change}a write the server acknowledged but the workspace could not record (${disk}) stops with the local error, sent once and never again`, async (bundle, which) => {
    let fault;
    const org = viewOrg({ answer: NO_CONTENT, onSend: () => { fault.armed = true; } });
    const made = await H.sdkOver(bundle, org);
    fault = made.fault;
    fault.code = disk;
    await editViews(made.sdk, [A]);
    const outcome = await H.settled(made.sdk.pushArtifact('view', A));
    assert.equal(patchesOf(org, A), 1);
    if (which === 'today') {
      // Today's bundle throws the disk's own error.
      assert.deepEqual(thrown(outcome), { code: disk, retry: todayRetry });
      return;
    }
    // The newer SDK names what happened; the adapter makes it final, whatever the disk's code.
    assert.deepEqual(thrown(outcome), { code: 'PUSH_SAVED_NOT_RECORDED', retry: RETRY.NEVER });
    assert.equal(outcome.error.transient, false);
    assert.deepEqual(
      [outcome.error.pushFacts.outcome, outcome.error.pushFacts.id, outcome.error.pushFacts.local.kind, outcome.error.pushFacts.resend],
      ['saved', A, 'notRecorded', 'never'], 'the save stays acknowledged in the facts, with its id',
    );
  });
}

// --- single push: the deliberate changes for an answer that does not say what happened -----------------------------------------

for (const [label, answer, sends, todayRetry] of [
  // The plugin's client re-sends a 503 and a 429 itself (six attempts); the answer the push finally gets is still not a verdict.
  ['a 503 on every send', H.dataverseError(503, '0x80040216', 'Service unavailable.'), 6, RETRY.SERVICE],
  ['a 429 on every send', H.dataverseError(429, '0x80072322', 'Number of requests exceeded the limit.', { 'retry-after': '0' }), 6, RETRY.SERVICE],
  // A 408 is not re-sent, and today's build does not run it again either: the change there is the code and the facts.
  ['a 408', H.dataverseError(408, '0x80040217', 'Request timeout.'), 1, RETRY.NEVER],
  ['an answer lost in transport', H.LOST, 1, RETRY.SERVICE],
]) {
  both(`deliberate change — ${label}: today throws CONNECTION_ERROR; the newer SDK\u2019s unknown outcome throws PUSH_OUTCOME_UNKNOWN, never run again`, async (bundle, which) => {
    const org = viewOrg({ answer });
    const { sdk } = await H.sdkOver(bundle, org);
    await editViews(sdk, [A]);
    const outcome = await H.settled(sdk.pushArtifact('view', A));
    const got = thrown(outcome);
    // A typed SDK's write is sent once by the client (engine/transport/typed-write-once.js); the 429 here asks for no wait.
    assert.equal(patchesOf(org, A), which === 'today' ? sends : 1, 'the write went on the wire as often as the plugin\u2019s client sends it');
    if (which === 'today') {
      assert.equal(got.code, 'CONNECTION_ERROR');
      // Pinned as today answers it: a lost or 5xx/429 answer is run again by the build, which re-sends a write that may have landed.
      assert.equal(got.retry, todayRetry);
    } else {
      assert.deepEqual(got, { code: 'PUSH_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
      assert.equal(outcome.error.transient, false);
      assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind], ['unknown', 'notAttempted'],
        'a single-row write that threw leaves nothing for the workspace to record');
      assert.ok(outcome.error.cause, 'the SDK\u2019s own error is kept as the cause');
    }
  });
}

both('deliberate change — a lost answer to a prepared push and to a push through withTransport: today CONNECTION_ERROR; newer PUSH_OUTCOME_UNKNOWN', async (bundle, which) => {
  const org = viewOrg({ answer: H.LOST }, { answer: H.LOST });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A, B]);
  const prepared = await H.settled(sdk.pushPrepared(await sdk.preparePush('view', A)));
  const through = sdk.withTransport((transport) => ({ ...transport }));
  const viaFacade = await H.settled(through.pushArtifact('view', B));
  for (const outcome of [prepared, viaFacade]) {
    assert.deepEqual(thrown(outcome), which === 'today'
      ? { code: 'CONNECTION_ERROR', retry: RETRY.SERVICE }
      : { code: 'PUSH_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
    if (which === 'trial') assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind], ['unknown', 'notAttempted']);
  }
  assert.deepEqual([patchesOf(org, A), patchesOf(org, B)], [1, 1]);
});

// --- a business rule: a later step, a later-row conflict, a rule left deactivated --------------------------------------------

both('a refused step after the saved content throws the SDK\u2019s error on both; the newer SDK says the content was committed', async (bundle, which) => {
  const { outcome, org } = await pushRuleUpdate(bundle, { patches: [H.dataverseError(400, '0x80040203', 'State change refused.')] });
  assert.deepEqual(thrown(outcome), { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
  assert.equal(org.sends('POST', /UpdateProcessWithWfomJson/), 1);
  if (which === 'trial') {
    assert.equal(outcome.error.pushFacts.outcome, 'partial');
    assert.equal(outcome.error.pushFacts.primary, 'committed');
    assert.equal(outcome.error.pushFacts.local.kind, 'notAttempted', 'a rule keeps no member tokens: nothing for the workspace to record');
    assert.ok(outcome.error.pushFacts.effects.length > 0, 'the effects the service acknowledged are carried');
  }
});

both('a later-row conflict (the state PATCH answers 412) is a VERSION_CONFLICT row on both; the newer SDK carries primary:committed', async (bundle, which) => {
  const { outcome } = await pushRuleUpdate(bundle, { patches: [H.dataverseError(412, '0x80060882', 'Version mismatch.')] });
  const row = resolved(outcome);
  assert.deepEqual(legacy(row), { saved: false, shipped: false, publish: 'notRequested', code: 'VERSION_CONFLICT' });
  assert.deepEqual(buildDecision(row), { halt: 'version-conflict', retry: RETRY.NEVER });
  if (which === 'trial') assert.deepEqual([row.pushFacts.outcome, row.pushFacts.primary, row.pushFacts.local.kind], ['partial', 'committed', 'notAttempted']);
});

both('a rule the failed write left deactivated is a BUSINESS_RULE_LEFT_DEACTIVATED row on both', async (bundle, which) => {
  const { outcome, org } = await pushRuleUpdate(bundle, {
    state: { statecode: 1, statuscode: 2 },
    update: H.dataverseError(400, '0x80045002', 'Cannot update a published workflow definition.'),
    patches: [{ statusCode: 204, headers: {}, body: '' }, H.dataverseError(400, '0x80040203', 'Restore refused.')],
  });
  const row = resolved(outcome);
  assert.deepEqual(legacy(row), { saved: false, shipped: false, publish: 'notRequested', code: 'BUSINESS_RULE_LEFT_DEACTIVATED' });
  assert.equal(buildDecision(row).retry, RETRY.NEVER);
  assert.equal(org.sends('PATCH', /workflows\(/), 2, 'the deactivation and the failed restore, nothing more');
  if (which === 'trial') assert.deepEqual([row.pushFacts.outcome, row.pushFacts.primary, row.pushFacts.local.kind], ['partial', 'notCommitted', 'notAttempted']);
});

// --- a form create whose answer was lost, stopped with its id ------------------------------------------------------------------

// The build's own advice for a form whose create may stand (lib/push-outcome.js unansweredCreateHalt), whichever SDK worded the stop:
// the id it sent, that nothing was sent again, and the spec field that binds to that row — once.
const PIN_ADVICE = 'If it is your form, set `forms[].formId` to this ID and run the build again.';
const advisesPin = (message, id) => message.includes(`The form may exist at ${id}; no second create was sent.`) && message.split(PIN_ADVICE).length === 2;
const buildStop = (error, id) => unansweredCreateHalt(error, { type: 'form', id, name: 'Account form' }) || error;
// What the SDK itself threw, before the build's rule words it: its own stop on today's bundle, beneath the adapter's PUSH_OUTCOME_UNKNOWN
// on the newer one. A plain ConnectionError here is an SDK that no longer types the lost create — which the build's rule would mask.
const sdkStopOf = (error) => (error && error.code === 'PUSH_OUTCOME_UNKNOWN' ? error.cause : error);
const TODAY_FORM_LOST = (id) => `The form create returned no usable answer. The form may exist at ${id}; no second create was sent. Keep the draft. Check that ID before rerunning. ${PIN_ADVICE}`;
// How the transport reports the lost answer: a reset before any of it (the older socket's words), or a 2xx status cut off.
const LOST_CUTS = [['a reset before headers', H.LOST], ['a 204 cut after its status', Object.freeze({ error: 'aborted', code: 'ECONNRESET', incompleteResponse: true, statusCode: 204 })]];

both('a form create whose answer was lost stops with its id: one POST, no read, ARTIFACT_CREATE_OUTCOME_UNKNOWN, never run again by the build', async (bundle, which) => {
  for (const [cut, answer] of LOST_CUTS) {
    for (const recovery of [{ createRecovery: 'adoptExact' }, {}]) {
      const what = `${cut}${recovery.createRecovery ? ', recovery asked' : ''}`;
      const org = H.scriptedOrg([{ method: 'POST', path: /\/systemforms(\?|$)/, answer }, { method: 'GET', path: /RetrieveUnpublished/, answer: H.json(404, {}) }]);
      const { sdk } = await H.sdkOver(bundle, org, recovery);
      const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
      const outcome = await H.settled(sdk.pushArtifact('form', form.id));
      assert.deepEqual(org.writes().map((w) => w.method), ['POST'], `${what}: one create, never sent again`);
      assert.equal(org.writes()[0].body.formid, form.id, `${what}: at the draft's id`);
      assert.deepEqual({ code: sdkStopOf(outcome.error).code, retry: retryPolicyFor(outcome.error) }, { code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', retry: RETRY.NEVER }, `${what}: the SDK typed the loss`);
      const stop = buildStop(outcome.error, form.id);
      assert.deepEqual({ code: stop.code, retry: retryPolicyFor(stop) }, { code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', retry: RETRY.NEVER }, what);
      assert.ok(advisesPin(stop.message, form.id), `${what}: ${stop.message}`);
      assert.equal(org.sends('GET', /RetrieveUnpublished/), 0, `${what}: no recovery read`);
      if (which === 'trial') continue;
      assert.deepEqual(thrown(outcome), { code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', retry: RETRY.NEVER }, what);
      assert.equal(stop, outcome.error, `${what}: today's stop is kept as the SDK threw it`);
      assert.equal(stop.message, TODAY_FORM_LOST(form.id), what);
      assert.equal(outcome.error.cause && outcome.error.cause.code, 'CONNECTION_ERROR', `${what}: the transport failure is its cause`);
      assert.equal((await sdk.getArtifact('form', form.id)).id, form.id, `${what}: the draft is kept`);
    }
  }
});

both('neighbour: a form create that ended in a local timeout or a complete 503 is not an answer lost: the bundle\u2019s own failure, still sent once', async (bundle, which) => {
  for (const answer of [Object.freeze({ error: 'Request timed out', code: 'ETIMEDOUT' }), H.dataverseError(503, '0x80040216', 'Service unavailable.')]) {
    const org = H.scriptedOrg([{ method: 'POST', path: /\/systemforms(\?|$)/, answer }]);
    const { sdk } = await H.sdkOver(bundle, org, { createRecovery: 'adoptExact' });
    const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
    const outcome = await H.settled(sdk.pushArtifact('form', form.id));
    assert.equal(org.writes().length, 1);
    const failure = outcome.error || (outcome.value && outcome.value.error);
    assert.ok(failure, 'it fails');
    if (which === 'today') assert.notEqual(failure.code, 'ARTIFACT_CREATE_OUTCOME_UNKNOWN');
  }
});

// --- a create whose answer was lost, adopted ---------------------------------------------------------------------------------

both('an existing row adopted after a lost create is adoptedExisting with saved:false, two POSTs and no other write — the repush of the draft meets a genuine 412', async (bundle, which) => {
  const org = adoptionOrg();
  const { sdk } = await H.sdkOver(bundle, org, { createRecovery: 'adoptExact' });
  const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
  await afterLostCreate(sdk, form.id);
  const row = resolved(await H.settled(sdk.pushArtifact('form', form.id)));
  assert.deepEqual(legacy(row), { saved: false, shipped: false, publish: 'notRequested', adoptedExisting: true });
  assert.equal(pushFailed(row), false);
  assert.deepEqual(org.writes().map((w) => w.method), ['POST', 'POST']);
  if (which === 'trial') assert.deepEqual([row.pushFacts.outcome, row.pushFacts.local.kind], ['adopted', 'recorded']);
});

// --- nothing to send, and a save whose follow-up failed -------------------------------------------------------------------------

both('a command bar with nothing to send is saved:true on both and sends no write; the newer SDK says unchanged', async (bundle, which) => {
  const org = H.scriptedOrg([]);
  const { sdk } = await H.sdkOver(bundle, org);
  const bar = await sdk.createArtifact('command', { entityLogicalName: 'account', commandBars: [] });
  const row = resolved(await H.settled(sdk.pushArtifact('command', bar.id)));
  assert.deepEqual(legacy(row), { saved: true, shipped: false, publish: 'notRequested' });
  assert.deepEqual(buildDecision(row), { goesOn: true });
  assert.equal(org.writes().length, 0);
  if (which === 'trial') assert.deepEqual([row.pushFacts.outcome, row.pushFacts.local.kind], ['unchanged', 'recorded']);
  else noFacts(row);
});

both('an environment variable whose value is refused (403) keeps the acknowledged definition: saved:true with one warning, on both', async (bundle, which) => {
  const DEFINITION = '11111111-1111-1111-1111-111111111111';
  const org = H.scriptedOrg([
    { method: 'POST', path: /^\/environmentvariabledefinitions/, answer: { statusCode: 204, headers: { 'odata-entityid': `${H.ORIGIN}/api/data/v9.2/environmentvariabledefinitions(${DEFINITION})` }, body: '' } },
    { method: 'POST', path: /^\/environmentvariablevalues/, answer: H.dataverseError(403, '0x80040220', 'Principal user is missing prvCreateEnvironmentVariableValue privilege.') },
  ]);
  const { sdk } = await H.sdkOver(bundle, org);
  const variable = await sdk.createArtifact('environmentVariable', { schemaName: 'contoso_Probe', name: 'Probe', type: 'string', defaultValue: 'x', currentValue: { value: 'y' }, isRequired: false });
  const row = resolved(await H.settled(sdk.pushArtifact('environmentVariable', variable.id)));
  assert.deepEqual(legacy(row), { saved: true, shipped: false, publish: 'notRequested' });
  assert.equal(row.id, DEFINITION);
  assert.equal(row.warnings.length, 1, 'the value\u2019s refusal is said once, not once by the SDK and again by the adapter');
  assert.match(row.warnings[0], /definition of environment variable 'contoso_Probe' was saved; the value was NOT/);
  assert.deepEqual(buildDecision(row), { goesOn: true });
  assert.deepEqual(org.writes().map((w) => w.method), ['POST', 'POST'], 'each POST once: nothing is sent again');
  if (which === 'trial') assert.deepEqual([row.pushFacts.outcome, row.pushFacts.local.kind, row.pushFacts.followUp.kind], ['saved', 'recorded', 'partial']);
  else noFacts(row);
});

both('an environment variable whose value POST answers 408 keeps the acknowledged definition: saved:true with one warning, on both; the newer SDK says the follow-up is unknown', async (bundle, which) => {
  const DEFINITION = '11111111-1111-1111-1111-111111111111';
  const org = H.scriptedOrg([
    { method: 'POST', path: /^\/environmentvariabledefinitions/, answer: { statusCode: 204, headers: { 'odata-entityid': `${H.ORIGIN}/api/data/v9.2/environmentvariabledefinitions(${DEFINITION})` }, body: '' } },
    { method: 'POST', path: /^\/environmentvariablevalues/, answer: H.dataverseError(408, '0x80040217', 'Request timeout.') },
  ]);
  const { sdk } = await H.sdkOver(bundle, org);
  const variable = await sdk.createArtifact('environmentVariable', { schemaName: 'contoso_Probe', name: 'Probe', type: 'string', defaultValue: 'x', currentValue: { value: 'y' }, isRequired: false });
  const row = resolved(await H.settled(sdk.pushArtifact('environmentVariable', variable.id)));
  assert.deepEqual(legacy(row), { saved: true, shipped: false, publish: 'notRequested' });
  assert.equal(row.warnings.length, 1);
  assert.deepEqual(buildDecision(row), { goesOn: true }, 'a lost follow-up never makes the build send the committed create again');
  assert.deepEqual(org.writes().map((w) => w.method), ['POST', 'POST']);
  if (which === 'trial') assert.deepEqual([row.pushFacts.outcome, row.pushFacts.local.kind, row.pushFacts.followUp.kind], ['saved', 'recorded', 'unknown']);
  else noFacts(row);
});

// --- the recording states the newer SDK reports beside an adoption, an unchanged push, a partial and an unknown ---------------
//
// Above, every partial and unknown is a single-row write that threw, so the newer SDK had nothing to record (`notAttempted`). A
// composite write keeps per-row tokens: a command bar whose first button POST was acknowledged and whose second was refused (403,
// partial) or lost (408, unknown) records the first row's token (`recorded`), or fails to (`notRecorded`) when the store times out
// on the bar's metadata. An adoption and an unchanged push record locally too, and that can fail as well.

both('deliberate change — an adopted form the workspace could not record (ETIMEDOUT on its projection, after its metadata): today the disk\u2019s error, run again by the build; newer a final PUSH_SAVED_NOT_RECORDED', async (bundle, which) => {
  // A description the create did not send: the row is still exactly what was written, and its projection differs from the
  // authored copy, so the adoption rewrites the projection file.
  const org = adoptionOrg({ description: 'Noted on the server' });
  const { sdk, fault } = await H.sdkOver(bundle, org, { createRecovery: 'adoptExact' });
  const form = await sdk.createArtifact('form', { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' });
  await afterLostCreate(sdk, form.id);
  Object.assign(fault, { armed: true, code: 'ETIMEDOUT', only: new RegExp(`^forms/${form.id}\\.json$`) });
  const outcome = await H.settled(sdk.pushArtifact('form', form.id));
  assert.deepEqual(org.writes().map((w) => w.method), ['POST', 'POST']);
  assert.equal(fault.failed, 1);
  if (which === 'today') {
    assert.deepEqual(thrown(outcome), { code: 'ETIMEDOUT', retry: RETRY.SERVICE });
    return;
  }
  assert.deepEqual(thrown(outcome), { code: 'PUSH_SAVED_NOT_RECORDED', retry: RETRY.NEVER });
  assert.equal(outcome.error.transient, false);
  assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind, outcome.error.pushFacts.resend], ['adopted', 'notRecorded', 'never']);
  assert.ok(fault.paths.some((p) => p === `.metadata/forms/${form.id}.meta.json`), 'the metadata was stored before the projection failed');
});

both('deliberate change — an empty command bar the workspace could not record (ETIMEDOUT): no write on either; today the disk\u2019s error, run again by the build; newer a final PUSH_SAVED_NOT_RECORDED for an unchanged push', async (bundle, which) => {
  const org = H.scriptedOrg([ENTITY]);
  const { sdk, fault } = await H.sdkOver(bundle, org);
  const bar = await sdk.createArtifact('command', { entityLogicalName: 'account', commandBars: [] });
  Object.assign(fault, { armed: true, code: 'ETIMEDOUT' });
  const outcome = await H.settled(sdk.pushArtifact('command', bar.id));
  assert.equal(org.writes().length, 0);
  if (which === 'today') {
    assert.deepEqual(thrown(outcome), { code: 'ETIMEDOUT', retry: RETRY.SERVICE });
    return;
  }
  assert.deepEqual(thrown(outcome), { code: 'PUSH_SAVED_NOT_RECORDED', retry: RETRY.NEVER });
  assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind, outcome.error.pushFacts.resend], ['unchanged', 'notRecorded', 'never']);
  assert.match(outcome.error.message, /already matches the server/, 'never said to have saved anything');
});

for (const metaTimesOut of [false, true]) {
  const kind = metaTimesOut ? 'notRecorded' : 'recorded';
  const store = metaTimesOut ? 'its metadata timing out (ETIMEDOUT)' : 'the first row\u2019s token recorded';
  both(`a command bar whose second button is refused (403) after the first was acknowledged, ${store}: today ${metaTimesOut ? 'the disk\u2019s error in place of the 403' : 'CONNECTION_ERROR'}; newer the 403 as a partial, ${kind}`, async (bundle, which) => {
    const { outcome, fault } = await pushTwoButtons(bundle, H.dataverseError(403, '0x80040220', 'Principal user is missing a privilege.'), { metaTimesOut });
    assert.equal(fault.failed, metaTimesOut ? 1 : 0);
    if (which === 'today') {
      // Deliberate change where the store failed: today's bundle throws the disk's error and loses the service's refusal.
      assert.deepEqual(thrown(outcome), metaTimesOut ? { code: 'ETIMEDOUT', retry: RETRY.SERVICE } : { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
      return;
    }
    assert.deepEqual(thrown(outcome), { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
    assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind], ['partial', kind]);
    assert.equal(outcome.error.pushFacts.effects.length, 1, 'the one acknowledged button');
    if (metaTimesOut) assert.deepEqual([outcome.error.transient, outcome.error.pushFacts.resend], [false, 'never']);
  });
  both(`deliberate change — a command bar whose second button POST answers 408 after the first was acknowledged, ${store}: today ${metaTimesOut ? 'the disk\u2019s error' : 'CONNECTION_ERROR'}; newer PUSH_OUTCOME_UNKNOWN, ${kind}, never run again`, async (bundle, which) => {
    const { outcome } = await pushTwoButtons(bundle, H.dataverseError(408, '0x80040217', 'Request timeout.'), { metaTimesOut });
    if (which === 'today') {
      assert.deepEqual(thrown(outcome), metaTimesOut ? { code: 'ETIMEDOUT', retry: RETRY.SERVICE } : { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
      return;
    }
    assert.deepEqual(thrown(outcome), { code: 'PUSH_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
    assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind, outcome.error.pushFacts.resend], ['unknown', kind, 'never']);
  });
}

// --- an app pushed with published:true: the publish answered, refused, or lost -------------------------------------------------

both('an app created with published:true whose publish is acknowledged (204) is saved:true, shipped:false, publish submitted, on both', async (bundle, which) => {
  const row = resolved(await pushPublishedApp(bundle, { statusCode: 204, headers: {}, body: '' }));
  assert.deepEqual([row.saved, row.shipped, row.publish.kind], [true, false, 'submitted']);
  assert.deepEqual(buildDecision(row), { goesOn: true });
  if (which === 'trial') {
    assert.deepEqual([row.pushFacts.outcome, row.pushFacts.local.kind, row.pushFacts.publish.kind, row.pushFacts.publishScope.envelope], ['saved', 'recorded', 'submitted', 'appmodule']);
  } else noFacts(row);
});

both('an app created with published:true whose publish is refused (403) throws CONNECTION_ERROR on both, never run again; the newer SDK says partial, publish failed', async (bundle, which) => {
  const outcome = await pushPublishedApp(bundle, H.dataverseError(403, '0x80040220', 'Principal user is missing prvPublishCustomizations.'));
  assert.deepEqual(thrown(outcome), { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
  if (which === 'trial') {
    assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind, outcome.error.pushFacts.publish.kind], ['partial', 'notAttempted', 'failed']);
  }
});

both('deliberate change — an app created with published:true whose publish answers 408: today CONNECTION_ERROR; newer PUSH_OUTCOME_UNKNOWN with the publish unknown, never run again', async (bundle, which) => {
  const outcome = await pushPublishedApp(bundle, H.dataverseError(408, '0x80040217', 'Request timeout.'));
  if (which === 'today') {
    assert.deepEqual(thrown(outcome), { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
    return;
  }
  assert.deepEqual(thrown(outcome), { code: 'PUSH_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
  assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.local.kind, outcome.error.pushFacts.publish.kind, outcome.error.pushFacts.resend], ['unknown', 'notAttempted', 'unknown', 'never']);
});

both('a rule the SDK refuses before sending (no action step) throws VALIDATION_ERROR on both, with no write; the newer SDK says refused', async (bundle, which) => {
  const org = H.scriptedOrg([]);
  const { sdk } = await H.sdkOver(bundle, org);
  const rule = await sdk.createArtifact('businessRule', { name: 'Rule', entityLogicalName: 'account', scope: 'Entity', status: 'Draft' });
  const outcome = await H.settled(sdk.pushArtifact('businessRule', rule.id));
  assert.deepEqual(thrown(outcome), { code: 'VALIDATION_ERROR', retry: RETRY.NEVER });
  assert.equal(org.writes().length, 0);
  if (which === 'trial') assert.equal(outcome.error.pushFacts.outcome, 'refused');
});

// --- a batch: mapped row by row, never through the throwing single mapper ------------------------------------------------------

both('a batch with a later-row refusal keeps the earlier save and reports the refusal by value', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT }, { answer: H.dataverseError(412, '0x80060882', 'Version mismatch.') });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A, B]);
  const rows = resolved(await H.settled(sdk.pushAll()));
  assert.deepEqual(rows.map(legacy), [
    { saved: true, shipped: false, publish: 'notRequested' },
    { saved: false, shipped: false, publish: 'notRequested', code: 'VERSION_CONFLICT' },
  ]);
  if (which === 'trial') assert.deepEqual(rows.map((r) => r.pushFacts.outcome), ['saved', 'refused']);
  else rows.forEach(noFacts);
});

both('a batch item that fails preparation leaves every item unsent: PUSH_NOT_ATTEMPTED and the refusal, by value', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A]);
  // A rule with no action step fails the SDK's own validation before anything is sent.
  await sdk.createArtifact('businessRule', { name: 'Rule', entityLogicalName: 'account', scope: 'Entity', status: 'Draft' });
  const rows = resolved(await H.settled(sdk.pushAll()));
  assert.deepEqual(rows.map((r) => [r.type, r.saved, r.error && r.error.code]), [['view', false, 'PUSH_NOT_ATTEMPTED'], ['businessRule', false, 'VALIDATION_ERROR']]);
  assert.equal(org.writes().length, 0);
  if (which === 'trial') assert.deepEqual(rows.map((r) => r.pushFacts.outcome), ['notAttempted', 'refused']);
});

both('deliberate change — a batch item whose answer was lost: today a CONNECTION_ERROR row the build runs again; newer a PUSH_OUTCOME_UNKNOWN row it never runs again', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT }, { answer: H.LOST });
  const { sdk } = await H.sdkOver(bundle, org);
  await editViews(sdk, [A, B]);
  const rows = resolved(await H.settled(sdk.pushAll()));
  assert.equal(rows[0].saved, true);
  assert.equal(rows[1].saved, false, 'a lost answer is never reported as saved');
  assert.equal(patchesOf(org, B), 1);
  assert.deepEqual(buildDecision(rows[1]), which === 'today'
    ? { halt: 'CONNECTION_ERROR', retry: RETRY.SERVICE }
    : { halt: 'PUSH_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
  if (which === 'trial') assert.deepEqual([rows[1].pushFacts.outcome, rows[1].pushFacts.local.kind], ['unknown', 'notAttempted']);
});

for (const [disk, todayRetry] of [['ENOSPC', RETRY.NEVER], ['ETIMEDOUT', RETRY.SERVICE]]) {
  const change = todayRetry === RETRY.NEVER ? '' : `deliberate change — today the ${disk} row is run again by the build; `;
  both(`${change}a batch item saved but not recorded (${disk}): today the disk\u2019s error by value; newer a final PUSH_SAVED_NOT_RECORDED row with a warning naming the id`, async (bundle, which) => {
    let fault;
    const org = viewOrg({ answer: NO_CONTENT }, { answer: NO_CONTENT, onSend: () => { fault.armed = true; } });
    const made = await H.sdkOver(bundle, org);
    fault = made.fault;
    fault.code = disk;
    await editViews(made.sdk, [A, B]);
    const rows = resolved(await H.settled(made.sdk.pushAll()));
    assert.deepEqual([patchesOf(org, A), patchesOf(org, B)], [1, 1]);
    assert.deepEqual(rows.map((r) => [r.saved, r.error && r.error.code]), [[true, undefined], [false, which === 'today' ? disk : 'PUSH_SAVED_NOT_RECORDED']]);
    if (which === 'today') {
      assert.equal(buildDecision(rows[1]).retry, todayRetry);
      return;
    }
    assert.deepEqual(buildDecision(rows[1]), { halt: 'PUSH_SAVED_NOT_RECORDED', retry: RETRY.NEVER });
    assert.equal(rows[1].error.transient, false);
    assert.equal(rows[1].warnings.length, 1);
    assert.match(rows[1].warnings[0], new RegExp(`view ${B} .*did not record it: never push it again`));
    assert.deepEqual([rows[1].pushFacts.outcome, rows[1].pushFacts.local.kind, rows[1].pushFacts.resend], ['saved', 'notRecorded', 'never']);
  });
}

both('deliberate change — a batch whose manifest update fails: today resolves both saves; newer rejects the whole batch with the mapped rows beside it', async (bundle, which) => {
  let fault;
  const org = viewOrg({ answer: NO_CONTENT }, { answer: NO_CONTENT, onSend: () => { fault.armed = true; } });
  const made = await H.sdkOver(bundle, org);
  fault = made.fault;
  // The newer SDK reads each touched file again for its single manifest update; a failing read leaves it unable to say whose
  // change was lost. Today's bundle records each push as it goes and never makes that read.
  fault.on = 'readText';
  fault.only = new RegExp(`${B}\\.json$`);
  await editViews(made.sdk, [A, B]);
  const outcome = await H.settled(made.sdk.pushAll());
  assert.deepEqual([patchesOf(org, A), patchesOf(org, B)], [1, 1]);
  if (which === 'today') {
    assert.deepEqual(resolved(outcome).map((r) => r.saved), [true, true]);
    return;
  }
  assert.deepEqual(thrown(outcome), { code: 'WORKSPACE_MANIFEST_NOT_RECORDED', retry: RETRY.NEVER });
  assert.deepEqual(outcome.error.legacyResults.map(legacy), [
    { saved: true, shipped: false, publish: 'notRequested' }, { saved: true, shipped: false, publish: 'notRequested' },
  ]);
  assert.deepEqual(outcome.error.partialResults.map((r) => r.outcome), ['saved', 'saved'], 'the SDK\u2019s own results are kept');
});

// --- the deferred default-view enrichment -------------------------------------------------------------------------------------

both('a deferred enrichment whose second view is refused returns both rows and owes the first view\u2019s publish', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT }, { answer: H.dataverseError(412, '0x80060882', 'Version mismatch.') });
  const { sdk } = await H.sdkOver(bundle, org);
  const record = resolved(await enrich(sdk));
  assert.deepEqual(record.updated, [A]);
  assert.deepEqual(record.results.map(legacy), [
    { saved: true, shipped: false, publish: 'notRequested' },
    { saved: false, shipped: false, publish: 'notRequested', code: 'VERSION_CONFLICT' },
  ]);
  assert.deepEqual(record.pendingPublish.flatMap((p) => p.artifacts.map((a) => a.id)), [A]);
  if (which === 'trial') {
    assert.equal(record.pendingPublish[0].artifacts[0].workspace, 'recorded', 'the newer SDK\u2019s recording state is kept');
    assert.deepEqual(record.pushFacts.results.map((r) => r.outcome), ['saved', 'refused']);
  } else noFacts(record);
});

both('deliberate change — a deferred enrichment whose second write was lost: today CONNECTION_ERROR; newer PUSH_OUTCOME_UNKNOWN; both keep the first save\u2019s receipt', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT }, { answer: H.LOST });
  const { sdk } = await H.sdkOver(bundle, org);
  const outcome = await enrich(sdk);
  assert.deepEqual(thrown(outcome), which === 'today'
    ? { code: 'CONNECTION_ERROR', retry: RETRY.SERVICE }
    : { code: 'PUSH_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
  assert.equal(patchesOf(org, B), 1);
  const receipt = bundle.v2.readPartialEnrichment(outcome.error);
  assert.deepEqual(receipt.updated, [A]);
  assert.deepEqual(receipt.pendingPublish.flatMap((p) => p.artifacts.map((a) => a.id)), [A]);
  // The newer SDK also lists the write it lost; the adapter maps it, and never as saved.
  assert.deepEqual(receipt.results.map(legacy), which === 'today'
    ? [{ saved: true, shipped: false, publish: 'notRequested' }]
    : [{ saved: true, shipped: false, publish: 'notRequested' }, { saved: false, shipped: false, publish: 'notRequested', code: 'PUSH_OUTCOME_UNKNOWN' }]);
  if (which === 'trial') assert.deepEqual([receipt.results[1].pushFacts.outcome, receipt.results[1].pushFacts.local.kind], ['unknown', 'notAttempted']);
});

both('a deferred enrichment whose second view is refused with a 400 throws CONNECTION_ERROR on both, keeping the receipt', async (bundle, which) => {
  const org = viewOrg({ answer: NO_CONTENT }, { answer: H.dataverseError(400, '0x80040203', 'Invalid argument.') });
  const { sdk } = await H.sdkOver(bundle, org);
  const outcome = await enrich(sdk);
  assert.deepEqual(thrown(outcome), { code: 'CONNECTION_ERROR', retry: RETRY.NEVER });
  const receipt = bundle.v2.readPartialEnrichment(outcome.error);
  assert.deepEqual(receipt.updated, [A]);
  assert.deepEqual(receipt.results.map((r) => r.saved), which === 'today' ? [true] : [true, false]);
});

both('deliberate change — a deferred enrichment whose second save the workspace could not record (ETIMEDOUT): today the disk\u2019s error, run again by the build; newer a final PUSH_SAVED_NOT_RECORDED naming the view, the receipt kept', async (bundle, which) => {
  let fault;
  const org = viewOrg({ answer: NO_CONTENT }, { answer: NO_CONTENT, onSend: () => { fault.armed = true; } });
  const made = await H.sdkOver(bundle, org);
  fault = made.fault;
  fault.code = 'ETIMEDOUT';
  // Only the second view's own record: the manifest update still lands, so the enrichment stops on that save, not on the manifest.
  fault.only = new RegExp(`^\\.metadata/views/${B}\\.`);
  const outcome = await enrich(made.sdk);
  assert.deepEqual([patchesOf(org, A), patchesOf(org, B)], [1, 1]);
  const receipt = bundle.v2.readPartialEnrichment(outcome.error);
  assert.deepEqual(receipt.updated, [A, B]);
  if (which === 'today') {
    assert.deepEqual(thrown(outcome), { code: 'ETIMEDOUT', retry: RETRY.SERVICE });
    assert.deepEqual(receipt.results.map((r) => r.saved), [true]);
    return;
  }
  assert.deepEqual(thrown(outcome), { code: 'PUSH_SAVED_NOT_RECORDED', retry: RETRY.NEVER });
  assert.equal(outcome.error.transient, false);
  assert.deepEqual([outcome.error.pushFacts.outcome, outcome.error.pushFacts.id, outcome.error.pushFacts.resend], ['saved', B, 'never']);
  assert.deepEqual(receipt.results.map((r) => [r.saved, r.error && r.error.code, (r.warnings || []).length]), [[true, undefined, 0], [false, 'PUSH_SAVED_NOT_RECORDED', 1]]);
  assert.deepEqual(receipt.results.map((r) => buildDecision(r).retry), [undefined, RETRY.NEVER]);
});

// --- scheduling: on today's bundle a push member is every other member ---------------------------------------------------------
//
// A caller that interleaves pushes with other work sees each settle on a particular microtask. On the vendored bundle the adapter
// must add no turn and remove none, so every push member, on the root facade and on a withTransport view, is the same plain async
// member fetchArtifact is, and a refused call (here: a disposed session) settles exactly where fetchArtifact's does.

const PUSH_MEMBERS = {
  pushArtifact: (sdk) => sdk.pushArtifact('view', A),
  pushPrepared: (sdk) => sdk.pushPrepared({}),
  pushAll: (sdk) => sdk.pushAll(),
  enrichDefaultViews: (sdk) => sdk.enrichDefaultViews('new_task', COLUMNS, { publish: false }),
};
// The order of the call's settlement against a chain of markers queued just after it.
async function settlesAt(start) {
  const order = [];
  const call = start();
  const done = call.then(() => order.push('resolved'), () => order.push('rejected'));
  let chain = Promise.resolve();
  for (let i = 1; i <= 4; i++) chain = chain.then(() => order.push(`marker${i}`));
  await Promise.all([done, chain]);
  return order;
}

test('today\u2019s bundle: every push member, on the root and through withTransport, is the plain async member fetchArtifact is', async () => {
  const { sdk } = await H.sdkOver(H.today(), viewOrg({ answer: NO_CONTENT }));
  const through = sdk.withTransport((transport) => ({ ...transport }));
  for (const facade of [sdk, through]) {
    for (const member of Object.keys(PUSH_MEMBERS)) assert.equal(facade[member].toString(), facade.fetchArtifact.toString(), member);
  }
});

test('today\u2019s bundle: a push refused by a disposed session rejects on the same microtask fetchArtifact\u2019s does, on the root and through withTransport', async () => {
  const { sdk } = await H.sdkOver(H.today(), viewOrg({ answer: NO_CONTENT }));
  const through = sdk.withTransport((transport) => ({ ...transport }));
  await sdk.dispose();
  for (const [name, facade] of [['root', sdk], ['withTransport', through]]) {
    const reference = await settlesAt(() => facade.fetchArtifact('view', A));
    assert.deepEqual(reference, ['marker1', 'marker2', 'rejected', 'marker3', 'marker4'], `${name}: fetchArtifact`);
    for (const [member, start] of Object.entries(PUSH_MEMBERS)) assert.deepEqual(await settlesAt(() => start(facade)), reference, `${name}: ${member}`);
  }
});
