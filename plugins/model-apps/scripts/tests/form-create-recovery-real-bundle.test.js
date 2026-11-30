'use strict';
// A Main form create whose answer was LOST is never sent a second time, and the build stops with the id it sent.
//
// The SDK mints a form's id itself, so a create whose answer was lost — a reset before any answer, or a 2xx cut off after
// its status — may have made the row. The plugin's HTTP client (engine/transport/http-client.js) never sends such a create
// again, and marks its failure for the SDK as a lost create answer; the SDK then stops the push with
// ARTIFACT_CREATE_OUTCOME_UNKNOWN, keeping the draft and naming the id, and reads nothing: an unpublished form's read cannot
// prove the row is the one sent (an intervening unpublished edit can hide behind the same token). The build never runs that
// stop again by itself (lib/retry-policy.js); the maker checks the id, and pins it (`forms[].formId`) when it is theirs.
//
// A later DELIBERATE push of the kept draft sends the create once more at the same id, and then the SDK's existing rules
// answer: the row absent → created; a genuine 412 "already exists" → with `createRecovery: 'adoptExact'` the row is read and,
// only when it is exactly what was sent, adopted locally with nothing written; a 404-style build → refused.
//
// These tests drive the REAL bundle through the plugin's REAL HTTP client over a fake Dataverse that models
// the lost answer at the transport. The SDK is built from the options the build's own `makeSdk` passes (captured
// below), so a build that stops asking for the recovery fails here, rather than a test constructing its own SDK
// and proving only the bundle.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadCli } = require('./helpers/cli-harness.js');
const { withPlanHostMakerSdk } = require('./helpers/plan-host-maker-sdk.js');
const { createAzHttpClient } = require('../lib/sdk-http-client.js');
const { pushFailed, requireSuccessfulPush, reportPartialPush } = require('../lib/entity-provision.js');
const { RETRY, retryPolicyFor } = require('../lib/retry-policy.js');
const { unansweredCreateHalt } = require('../lib/push-outcome.js');

const scriptsDir = path.join(__dirname, '..');
const BUNDLE = path.join(scriptsDir, 'lib', 'sdk-bundle.js');
const ENV = 'https://contoso.crm.dynamics.com';
const SENTINEL = new Error('stop after construction');

const tempDirs = [];
test.after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

// The two option bags the build hands `createMakerSdk` — [header-carrying `sdk`, `provisionSdk`] — captured by running its main() and
// stopping at the first workspace read. A dry run (and an apply, through its root) makes both in host/build-root-bases.js makeBuildBases,
// where loadCli's `requires` do not reach: helpers/plan-host-maker-sdk.js puts the recording factory there for this run.
async function buildOptions() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-app-'));
  tempDirs.push(dir);
  fs.copyFileSync(path.join(scriptsDir, '..', 'samples', 'app-spec.support-desk.json'), path.join(dir, 'app-spec.json'));
  const authCli = loadCli(path.join(scriptsDir, 'lib', 'dataverse-auth.js'));
  const captured = [];
  const cli = loadCli(path.join(scriptsDir, 'build-model-app.js'), {
    argv: ['--env', ENV, '--spec', `@${path.join(dir, 'app-spec.json')}`, '--no-live-plan'],
    requires: { './lib/dataverse-auth.js': authCli.exports },
  });
  const factory = { createMakerSdk: (options) => { captured.push(options); return { initWorkspace: async () => { throw SENTINEL; } }; } };
  await withPlanHostMakerSdk(factory, () => assert.rejects(cli.main(), (err) => err === SENTINEL));
  assert.strictEqual(captured.length, 2, 'the build constructs the header-carrying SDK and the workspace-owning one');
  return { sdk: captured[0], provision: captured[1] };
}
// A Dataverse that holds `systemforms` rows and loses the answer to the first create it receives — `lose` says how the transport
// reports it (makeRequest's words): 'reset' (no status line ever arrives) or 'cut' (a 204 status, then the body cut off), and
// `applied` whether that create made its row anyway. `answerForDuplicate` is what it says when a create names an id that exists:
// 412 0x80040237 (measured on production builds) or 404 0x80040217 (measured on a test build, where the SDK never adopts).
const LOST_ANSWERS = Object.freeze({
  reset: Object.freeze({ error: 'socket hang up' }),
  cut: Object.freeze({ error: 'aborted', code: 'ECONNRESET', incompleteResponse: true, statusCode: 204 }),
});
function fakeOrg({ lose = 'reset', applied = true, loseAgain = false, answerForDuplicate = 412, editAfterCommit } = {}) {
  const rows = new Map();
  const requests = [];
  let losses = 0;
  const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  async function request({ url, method, body }) {
    const u = new URL(url);
    requests.push({ method, path: decodeURIComponent(u.pathname + u.search), body });
    if (method === 'POST' && /\/systemforms$/.test(u.pathname)) {
      const sent = JSON.parse(body);
      const losing = lose && (losses === 0 || loseAgain);
      if (rows.has(sent.formid) && !losing) {
        return answerForDuplicate === 404
          ? json(404, { error: { code: '0x80040217', message: `Entity 'systemform' With Id = ${sent.formid} Does Not Exist` } })
          : json(412, { error: { code: '0x80040237', message: 'A record with matching key values already exists.' } });
      }
      if (!losing || applied) {
        const row = { formid: sent.formid, name: sent.name, objecttypecode: sent.objecttypecode, type: sent.type, formxml: sent.formxml, formpresentation: 0, formactivationstate: 1 };
        rows.set(sent.formid, row);
        if (editAfterCommit) editAfterCommit(row);
      }
      if (losing) {
        losses += 1;
        return LOST_ANSWERS[lose];
      }
      return { statusCode: 204, headers: { 'odata-entityid': `${ENV}/api/data/v9.0/systemforms(${sent.formid})` }, body: '' };
    }
    const read = /systemforms\(([0-9a-f-]+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished/i.exec(u.pathname + u.search);
    if (method === 'GET' && read && rows.has(read[1])) {
      return json(200, { ...rows.get(read[1]), '@odata.etag': 'W/"1001"' }, { etag: 'W/"1001"' });
    }
    return json(200, { value: [] });
  }
  return { request, requests, rows, writes: () => requests.filter((r) => r.method !== 'GET') };
}

// A real SDK with the build's own options, over the plugin's own HTTP client talking to `org`.
async function buildSdk(options, org, { withRecovery = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-ws-'));
  tempDirs.push(dir);
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const client = createAzHttpClient(ENV, { getToken: () => 'token', request: org.request, sleep: async () => {} });
  const { createRecovery, ...rest } = options;
  const sdk = createMakerSdk({ ...rest, ...(withRecovery && createRecovery ? { createRecovery } : {}), workspaceStorage: createNodeWorkspaceStorage(dir), httpClient: client });
  await sdk.initWorkspace();
  return sdk;
}

const mainForm = { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' };

// --- the option, as the build passes it ---------------------------------------------------------------

test('the build asks for the recovery on the SDK that creates forms, and on no other', async () => {
  const { sdk, provision } = await buildOptions();
  assert.strictEqual(provision.createRecovery, 'adoptExact', 'the workspace-owning SDK pushes every form');
  assert.strictEqual(sdk.createRecovery, undefined, 'the header-carrying SDK creates no artifact');
  // With a solution configured the SDK would also have to PROVE membership before adopting, and the plugin adds
  // a form to its solution after the push — a create lost without the header is never a member (the SDK measured
  // this). This SDK is header-less on purpose, so the recovery is judged on the row alone.
  assert.strictEqual(provision.solutionUniqueName, undefined);
});

// --- a lost answer: one create, a typed stop, the id kept -------------------------------------------------------------

// The build's own advice for a form whose create may stand (lib/push-outcome.js unansweredCreateHalt), whichever SDK worded the stop:
// the id it sent, that nothing was sent again, and the spec field that binds to that row — once.
const PIN_ADVICE = 'If it is your form, set `forms[].formId` to this ID and run the build again.';
const advisesPin = (message, id) => message.includes(`The form may exist at ${id}; no second create was sent.`) && message.split(PIN_ADVICE).length === 2;
const reads = (org) => org.requests.filter((r) => /RetrieveUnpublished/.test(r.path)).length;
// Today's bundle words the stop itself, advice included; a newer SDK (the trial lane, MODEL_APPS_TRIAL_SDK_VENDOR) words its own.
const TODAY_FORM_LOST = (id) => `The form create returned no usable answer. The form may exist at ${id}; no second create was sent. Keep the draft. Check that ID before rerunning. ${PIN_ADVICE}`;
const ON_TRIAL = !!process.env.MODEL_APPS_TRIAL_SDK_VENDOR;
async function stopsLost(sdk, org, id, what) {
  await assert.rejects(sdk.pushArtifact('form', id), (err) => {
    // The SDK's own classification, before the build's rule words it: a plain ConnectionError would be an SDK no longer typing the
    // lost create, which unansweredCreateHalt's fallback would otherwise mask.
    const sdkStop = err && err.code === 'PUSH_OUTCOME_UNKNOWN' ? err.cause : err;
    assert.strictEqual(sdkStop.code, 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', `${what}: the SDK typed the loss`);
    assert.strictEqual(retryPolicyFor(err), RETRY.NEVER, `${what}: the SDK's stop is final`);
    if (!ON_TRIAL) assert.strictEqual(err.message, TODAY_FORM_LOST(id), what);
    const stop = unansweredCreateHalt(err, { type: 'form', id, name: mainForm.name }) || err;
    assert.strictEqual(stop.code, 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', what);
    assert.ok(advisesPin(stop.message, id), `${what}: ${stop.message}`);
    assert.strictEqual(retryPolicyFor(stop), RETRY.NEVER, `${what}: the build never runs it again by itself`);
    return true;
  });
}

test('a Main form create whose answer was lost stops with its id: one POST, no read, nothing adopted, the draft kept', async () => {
  const { provision } = await buildOptions();
  for (const lose of ['reset', 'cut']) {
    for (const applied of [true, false]) {
      for (const withRecovery of [true, false]) {
        const what = `${lose}, ${applied ? 'applied' : 'not applied'}, recovery ${withRecovery ? 'asked' : 'not asked'}`;
        const org = fakeOrg({ lose, applied });
        const sdk = await buildSdk(provision, org, { withRecovery });
        const art = await sdk.createArtifact('form', mainForm);
        await stopsLost(sdk, org, art.id, what);
        assert.deepStrictEqual(org.writes().map((r) => r.method), ['POST'], `${what}: one create, never sent again`);
        assert.strictEqual(JSON.parse(org.writes()[0].body).formid, art.id, `${what}: at the draft's id`);
        assert.strictEqual(reads(org), 0, `${what}: no recovery read`);
        assert.strictEqual(org.rows.size, applied ? 1 : 0, what);
        assert.strictEqual((await sdk.getArtifact('form', art.id)).id, art.id, `${what}: the draft is kept`);
      }
    }
  }
});

test('a lost answer over a row edited after it was made — a stale matching token or a foreign unpublished edit — stops the same way', async () => {
  const { provision } = await buildOptions();
  for (const edit of [(row) => { row.formxml += '<!-- edited elsewhere -->'; }, () => {}]) {
    const org = fakeOrg({ editAfterCommit: edit });
    const sdk = await buildSdk(provision, org);
    const art = await sdk.createArtifact('form', mainForm);
    await stopsLost(sdk, org, art.id, 'edited');
    assert.strictEqual(reads(org), 0);
    assert.deepStrictEqual(org.writes().map((r) => r.method), ['POST']);
  }
});

test('a Quick Create form that lost its answer stops the same way', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg();
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', { ...mainForm, name: 'Account quick create', formType: 'QuickCreate' });
  await stopsLost(sdk, org, art.id, 'quick create');
  assert.deepStrictEqual(org.writes().map((r) => r.method), ['POST']);
});

// --- a later deliberate push of the kept draft, at the same id: the existing rules ------------------------------------

test('the kept draft pushed again: absent → created once at the same id', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg({ applied: false });
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', mainForm);
  await stopsLost(sdk, org, art.id, 'first');
  const result = await sdk.pushArtifact('form', art.id);
  assert.strictEqual(result.saved, true);
  assert.deepStrictEqual(org.writes().map((r) => JSON.parse(r.body).formid), [art.id, art.id], 'two deliberate pushes, one id');
  assert.strictEqual(org.rows.size, 1);
});

test('the kept draft pushed again: a genuine 412 over the exact row is adopted, nothing written again', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg();
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', mainForm);
  await stopsLost(sdk, org, art.id, 'first');
  const result = await sdk.pushArtifact('form', art.id);

  assert.strictEqual(result.adoptedExisting, true);
  assert.strictEqual(result.saved, false, 'nothing was written by this attempt — the SDK says so with saved:false');
  assert.strictEqual(pushFailed(result), false, 'an adoption is not a failure, whatever its saved flag says');
  const warnings = [];
  // The build's own create pushed again (lib/sdk-build.js pushes a minted or kept form with ownCreate), so it may say "earlier attempt".
  assert.strictEqual(requireSuccessfulPush(result, 'form Account form', (m) => warnings.push(m), { ownCreate: true }), result, 'the build goes on');
  assert.strictEqual(warnings.length, 1, 'and says what happened');
  assert.match(warnings[0], /form Account form/);
  assert.match(warnings[0], /already created.*adopted|adopted.*already created/i);
  assert.deepStrictEqual(org.writes().map((r) => r.method), ['POST', 'POST'], 'the two deliberate pushes; the recovery issues no PATCH, DELETE or publish');
  assert.strictEqual(reads(org), 1, 'one exact read by id decided it');
  assert.strictEqual(org.rows.size, 1, 'and no duplicate form exists');
});

test('the kept draft pushed again: a row that is not what was sent is refused, and the build says why it was not adopted', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg({ editAfterCommit: (row) => { row.formxml += '<!-- edited elsewhere -->'; } });
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', mainForm);
  await stopsLost(sdk, org, art.id, 'first');
  const result = await sdk.pushArtifact('form', art.id);
  assert.strictEqual(result.adoptedExisting, undefined);
  assert.strictEqual(pushFailed(result), true);
  assert.throws(() => requireSuccessfulPush(result, 'form Account form'), (err) => {
    assert.strictEqual(err.code, 'already-exists');
    assert.match(err.message, /did not adopt it: the existing row is not what this create wrote \(it differs in formxml\)/);
    assert.match(err.message, /delete everything in it except last-applied\.json/, 'the plugin\u2019s own workspace-reset advice is unchanged');
    return true;
  });
  assert.deepStrictEqual(org.writes().map((r) => r.method), ['POST', 'POST']);
});

test('the kept draft pushed again: a build that answers 404 for the existing row never adopts', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg({ answerForDuplicate: 404 });
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', mainForm);
  await stopsLost(sdk, org, art.id, 'first');
  const result = await sdk.pushArtifact('form', art.id);
  assert.strictEqual(result.error && result.error.code, 'ARTIFACT_ALREADY_EXISTS');
  assert.throws(() => requireSuccessfulPush(result, 'form Account form'), (err) => err.code === 'already-exists');
});

test('the kept draft pushed again: only a Main form is adopted — a Quick Create form halts', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg();
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', { ...mainForm, name: 'Account quick create', formType: 'QuickCreate' });
  await stopsLost(sdk, org, art.id, 'first');
  const result = await sdk.pushArtifact('form', art.id);
  assert.strictEqual(result.adoptedExisting, undefined);
  assert.throws(() => requireSuccessfulPush(result, 'form Account quick create'), (err) => err.code === 'already-exists' && /only a Main form is adopted/.test(err.message));
});

test('the kept draft pushed again whose answer is lost again stops again: one POST per push', async () => {
  const { provision } = await buildOptions();
  const org = fakeOrg({ loseAgain: true });
  const sdk = await buildSdk(provision, org);
  const art = await sdk.createArtifact('form', mainForm);
  await stopsLost(sdk, org, art.id, 'first');
  await stopsLost(sdk, org, art.id, 'again');
  assert.deepStrictEqual(org.writes().map((r) => r.method), ['POST', 'POST']);
  assert.strictEqual(reads(org), 0);
});

test('without the recovery a genuine 412 at the kept draft\u2019s id halts the build, as it did before', async () => {
  // The control: it is the option that makes the difference on a 412, not the fake.
  const { provision } = await buildOptions();
  const org = fakeOrg();
  const sdk = await buildSdk(provision, org, { withRecovery: false });
  const art = await sdk.createArtifact('form', mainForm);
  await stopsLost(sdk, org, art.id, 'first');
  const result = await sdk.pushArtifact('form', art.id);
  assert.strictEqual(result.error && result.error.code, 'ARTIFACT_ALREADY_EXISTS');
  assert.strictEqual(pushFailed(result), true);
  assert.throws(() => requireSuccessfulPush(result, 'form Account form'), (err) => err.code === 'already-exists');
});
// --- the plugin's reading of a push result ------------------------------------------------------------

test('pushFailed: an adoption is the one saved:false that is not a failure', () => {
  assert.strictEqual(pushFailed({ saved: false, adoptedExisting: true }), false);
  // Everything that WAS a failure still is — including a result that claims adoption but carries an error.
  assert.strictEqual(pushFailed({ saved: false, error: { code: 'VERSION_CONFLICT' } }), true);
  assert.strictEqual(pushFailed({ saved: false }), true);
  assert.strictEqual(pushFailed({ success: false }), true);
  assert.strictEqual(pushFailed({ saved: false, adoptedExisting: true, error: new Error('x') }), true);
  assert.strictEqual(pushFailed({ saved: false, adoptedExisting: 'true' }), true, 'only the boolean the SDK sets counts');
  assert.strictEqual(pushFailed({ saved: true }), false);
  assert.strictEqual(pushFailed(undefined), false);
});

test('reportPartialPush tells the operator an adoption happened, and stays silent for an ordinary push', () => {
  const said = [];
  reportPartialPush({ saved: false, adoptedExisting: true }, 'form Contact', (m) => said.push(m));
  assert.strictEqual(said.length, 1);
  assert.match(said[0], /form Contact/);
  reportPartialPush({ saved: true, publish: { kind: 'notRequested' } }, 'form Contact', (m) => said.push(m));
  assert.strictEqual(said.length, 1);
});
