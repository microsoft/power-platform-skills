'use strict'; // @test area=build layer=root kind=pin

// The whole build, through its app step, against the REAL vendored SDK and a stateful fake Dataverse whose change-set
// answers can be lost (helpers/app-pin-server.js). The SDK's guarded pin of an existing app's components is one `$batch`
// change set; when its answer is lost the SDK says APP_PIN_OUTCOME_UNKNOWN and re-sends nothing. The build then reads
// the app's components and either finds every intended one (no second push), makes exactly one repair push, or stops
// incomplete — never a third change set and never a warning only (engine/features/app/app-pin-recovery.js, sdk-build.js appWriters.push).
// The same harness drives "mainFormsOnUpdate": "exact" on the existing app: refused without the removal's authority,
// and with it the other Main form leaves the app and the publish is proven from the published layer — including the
// publish the pages phase's default-view placement makes with the page backend's own SDK.

// Before anything loads the build writer: the test-only look at an attempt's run state one case below injects through.
const { onWriterRun } = require('../helpers/writer-run-hook.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { standIn } = require('../helpers/sdk-views.js'); // a stand-in for an SDK member, where the plugin reads it
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { PAGE_TYPE_PATH, withPageType } = require('../helpers/page-component-type.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { membershipSpec, FORM_A, FORM_B, META } = require('../helpers/app-membership-sdk.js');
const { appPinServer, VIEW, CHART } = require('../helpers/app-pin-server.js');
const { pinIntentOf } = require('../../../../../../plugins/model-apps/engine/features/app/app-pin-recovery.js');
const { buildModelApp, isTransientHalt } = require('../helpers/build-host-for-test.js');
const { requireSuccessfulPush } = require('../../../../../../plugins/model-apps/engine/managed/push-outcome.js');

const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const ICON = '88888888-0000-4000-8000-000000000001';
const SOLUTION = '99999999-0000-4000-8000-000000000001';
// The entity set each system table is read through; the pin server answers every other EntityDefinitions read as the
// app's own table.
const SETS = { webresource: 'webresourceset', appmodule: 'appmodules', appmodulecomponent: 'appmodulecomponents', solution: 'solutions', solutioncomponent: 'solutioncomponents', sitemap: 'sitemaps' };
const ALL = [`1:${META.contoso_item}`, `60:${FORM_A}`, `26:${VIEW}`, `59:${CHART}`];

// The pin server models the app and its components; the app step also reads the solution and the app's icon, which
// this answers: both already exist, so the build creates neither.
// watchCopy: record what the workspace copy asks the server to hold just before and just after each app push.
// withhold: how many app publishes the SDK refuses before it sends one (APP_MAIN_FORM_PUBLISH_WITHHELD: nothing was published), with the words withheldMessage.
// answerPush(pushed, n): what the n-th app push (1 the build's own, 2 the repair) answers instead, the SDK's own answer in hand.
// page / aiDescription: the spec has a page subarea and a routing description, so an app-shell-only run pushes the copy for the description alone.
// unreadableAfterPin: the read of the app's whole component list, which follows a lost pin answer, fails on the wire.
// unreadableAfterRepair: that read fails only once the repair push (the second app push) has returned; every earlier one answers.
// copyUnreadableAfterPin: the first read of the app's workspace copy after the first app push fails, so the pin's intent is not recorded.
// refuseGuard: the first change set's guard is refused by a readable answer — 412 because another writer moved the app row
// just before it arrived (the server's own If-Match check), or the given status as the guard's one answer — and nothing in it is applied.
// Every read of the app's whole component list is kept in `membershipReads` (`ok` false for the failed one), and, with
// copyUnreadableAfterPin, every fetch of the app's copy in `appFetches`.
async function build(t, lose, { watchCopy = false, members, exact = false, allowDestructive, withhold = 0, withheldMessage = 'read-back unavailable; no publish sent', appName, answerPush, page = false, aiDescription, unreadableAfterPin = false, unreadableAfterRepair = false, copyUnreadableAfterPin = false, refuseGuard } = {}) {
  const server = appPinServer(t, { lose, members });
  if (refuseGuard) {
    const postRaw = server.httpClient.postRaw;
    let first = true;
    server.httpClient.postRaw = async (url, text) => {
      if (!first) return postRaw(url, text);
      first = false;
      if (refuseGuard === 412) { server.state.version += 1; return postRaw(url, text); }
      server.state.requests.push(`BATCH PATCH (guard refused ${refuseGuard})`);
      // One change-set answer: the guard's refusal alone, so the set rolled back as a whole.
      const body = ['--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', '', '--changesetresponse_x', 'Content-Type: application/http',
        'Content-Transfer-Encoding: binary', 'Content-ID: 1', '', `HTTP/1.1 ${refuseGuard} Refused`, 'Content-Type: application/json', '',
        JSON.stringify({ error: { code: '0x80040220', message: 'the guard was refused' } }), '--changesetresponse_x--', '--batchresponse_x--', ''].join('\r\n');
      return { status: 200, headers: {}, body };
    };
  }
  const get = server.httpClient.get;
  const membershipReads = [];
  let repairReturned = false;
  server.httpClient.get = async (url) => {
    const membership = url.includes('$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ');
    if (membership && (unreadableAfterPin || (unreadableAfterRepair && repairReturned))) {
      server.state.requests.push(`GET ${url}`);
      membershipReads.push({ ok: false, afterRepair: repairReturned });
      throw new Error('socket hang up');
    }
    if (membership) membershipReads.push({ ok: true, afterRepair: repairReturned });
    const answer = (body) => { server.state.requests.push(`GET ${url}`); return { status: 200, headers: {}, body }; };
    const definition = /EntityDefinitions\(LogicalName='([a-z]+)'\)/.exec(url);
    if (definition && SETS[definition[1]]) return answer({ EntitySetName: SETS[definition[1]], LogicalName: definition[1] });
    if (url.includes('/webresourceset')) return answer({ value: [{ webresourceid: ICON, name: 'contoso_membership_icon' }] });
    if (url.includes('/solutions?')) return answer({ value: [{ solutionid: SOLUTION }] });
    return get(url);
  };
  await server.sdk.initWorkspace();
  const appPublishes = [];
  const publish = server.sdk.publishArtifact.bind(server.sdk);
  // The build hands a publish a recorder's tap as its last argument; a withheld publish binds it and sends nothing, as the SDK's own withholding does.
  server.sdk.publishArtifact = async (kind, id, options, tap) => {
    if (kind !== 'app') return publish(kind, id, options, tap);
    if (appPublishes.length < withhold) {
      appPublishes.push('withheld');
      if (tap) tap[Symbol.for('power-platform-skills.model-apps.write-recorder')](null);
      return { type: kind, id, shipped: false, publish: { kind: 'failed', error: { code: 'APP_MAIN_FORM_PUBLISH_WITHHELD', message: withheldMessage } } };
    }
    appPublishes.push('sent');
    return publish(kind, id, options, tap);
  };
  const copies = [];
  if (watchCopy) {
    const push = server.sdk.pushArtifact.bind(server.sdk);
    server.sdk.pushArtifact = async (kind, id) => {
      const before = pinIntentOf(await server.sdk.getArtifact(kind, id));
      const pushed = await push(kind, id);
      copies.push({ before, after: pinIntentOf(await server.sdk.getArtifact(kind, id)), warnings: pushed.warnings || [] });
      return pushed;
    };
  }
  if (answerPush) {
    const push = server.sdk.pushArtifact.bind(server.sdk);
    let n = 0;
    server.sdk.pushArtifact = async (kind, id, options) => {
      const pushed = await push(kind, id, options);
      if (kind !== 'app') return pushed;
      n += 1;
      return answerPush(pushed, n);
    };
  }
  let appPushes = 0;
  {
    const push = server.sdk.pushArtifact.bind(server.sdk);
    server.sdk.pushArtifact = async (kind, id, options) => {
      const pushed = await push(kind, id, options);
      if (kind === 'app' && (appPushes += 1) === 2) repairReturned = true;
      return pushed;
    };
  }
  // Both are stood in where the plugin reads them (helpers/sdk-views.js standIn): the build reaches them through the SDK's session family.
  const appFetches = [];
  let copyFailures = 0;
  if (copyUnreadableAfterPin) {
    const fetchArtifact = server.sdk.fetchArtifact.bind(server.sdk);
    const getArtifact = server.sdk.getArtifact.bind(server.sdk);
    let copyFailed = false;
    standIn(server.sdk, {
      fetchArtifact: async (kind, id, options) => {
        if (kind === 'app') appFetches.push({ id, options });
        return fetchArtifact(kind, id, options);
      },
      getArtifact: async (kind, id, ...rest) => {
        if (copyUnreadableAfterPin && kind === 'app' && appPushes === 1 && !copyFailed) {
          copyFailed = true;
          copyFailures += 1;
          throw new Error('the workspace copy could not be read');
        }
        return getArtifact(kind, id, ...rest);
      },
    });
  }
  const warnings = [];
  const events = [];
  let result;
  let error;
  try {
    const spec = membershipSpec({ hidden: false, page, aiDescription });
    if (exact) spec.app.mainFormsOnUpdate = 'exact';
    if (appName) spec.app.name = appName;
    result = await runSdkBuild(spec, { sdk: server.sdk, apply: true, allowDestructive, phases: ['app-shell'], warn: (message) => warnings.push(message), log: () => {}, emit: (event) => events.push(event) });
  } catch (thrown) {
    error = thrown;
  }
  const changeSets = server.state.requests.filter((line) => line.startsWith('BATCH '));
  return { ...server, result, error, warnings, changeSets, copies, appPublishes, events, membershipReads, appFetches, copyFailures };
}

test('build: a pin answer lost after it committed is confirmed by reading the app; no second change set', async (t) => {
  const { state, error, warnings, changeSets, appPublishes } = await build(t, ['afterCommit']);
  // A confirmed pin is a proven success: the app is still published, once, as on any healthy build.
  assert.deepEqual(appPublishes, ['sent'], 'the confirmed app is published');
  assert.equal(error, undefined, error && error.stack);
  assert.equal(changeSets.length, 1, changeSets.join('\n'));
  assert.ok(warnings.some((line) => line.includes('every intended component is present')), warnings.join('\n'));
  assert.ok(!warnings.some((line) => line.includes('APP_PIN_OUTCOME_UNKNOWN')), 'the unknown answer is settled, not left as a warning');
  for (const key of ALL) assert.ok(state.members.has(key), key);
});

test('build: a pin answer lost before it committed is repaired by exactly one more push', async (t) => {
  const { state, error, changeSets, copies, appPublishes } = await build(t, ['beforeCommit'], { watchCopy: true });
  assert.deepEqual(appPublishes, ['sent'], 'the repaired app is published');
  assert.equal(error, undefined, error && error.stack);
  assert.equal(changeSets.length, 2, changeSets.join('\n'));
  // The repair is accepted only on the membership read that follows it, never on its answer alone.
  const repairAt = state.requests.map((line, i) => (line.startsWith('BATCH ') ? i : -1)).filter((i) => i >= 0)[1];
  assert.ok(state.requests.slice(repairAt + 1).some((line) => line.startsWith('GET ') && line.includes('$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ')),
    'the membership is read again after the repair push');
  // The build reads what the push intended from the workspace copy AFTER the push, and only when its pin answer was
  // lost: the SDK leaves the copy it pushed as it was, Main-form list included.
  assert.ok(copies[0].warnings.some((line) => line.startsWith('APP_PIN_OUTCOME_UNKNOWN')), JSON.stringify(copies[0].warnings));
  assert.deepEqual(copies[0].after, copies[0].before);
  assert.deepEqual(copies[0].after.mainFormsByTable, { contoso_item: [FORM_A] });
  for (const key of ALL) assert.ok(state.members.has(key), key);
  assert.ok(!state.members.has(`60:${FORM_B}`), 'the Main form the spec leaves out is not added by the repair');
});

test('build: the repair push losing its answer too stops the build incomplete, with no third change set', async (t) => {
  const { error, changeSets, state, warnings, events, result } = await build(t, ['beforeCommit', 'beforeCommit']);
  assert.equal(changeSets.length, 2, changeSets.join('\n'));
  assert.ok(error, 'the build does not end as a success');
  assert.equal(result, undefined);
  assert.equal(error.code, 'APP_PIN_UNCONFIRMED', error.stack);
  assert.ok((error.incomplete || []).some((entry) => entry.code === 'APP_PIN_UNCONFIRMED'), JSON.stringify(error.incomplete));
  // It stops at the push: the app is not published, and nothing is written after the repair's change set (its own reads only).
  assert.deepEqual(writesOf(state.requests), ['POST /AddSolutionComponent', `PATCH /sitemaps(${SITEMAP})`, 'BATCH PATCH', `PATCH /sitemaps(${SITEMAP})`, 'BATCH PATCH']);
  assert.equal(state.requests.length, 67, state.requests.join('\n'));
  assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, 'the app is not published');
  // The halt the step ends on: the pin's, a full re-run finishes it, and this run never runs it again.
  assert.equal(error.phase, 'app-shell');
  assert.equal(error.recoverable, true);
  assert.equal(error.retry, 'never');
  assert.equal(error.transient, false);
  assert.equal(error.stopsServiceWrites, true);
  assert.equal(error.message, unconfirmed('Membership'));
  assert.deepEqual(error.incomplete, [{ phase: 'app-shell', code: 'APP_PIN_UNCONFIRMED', message: unconfirmed('Membership') }]);
  assert.ok(!Object.keys(error).includes('incomplete') && !Object.keys(error).includes('stopsServiceWrites'), 'they ride along, never into a serialized error');
  assert.equal(isTransientHalt(error, { spec: membershipSpec({ hidden: false }) }), false);
  assert.deepEqual(events.at(-1), { phase: 'app-shell', status: 'error', label: 'app "Membership"', n: 2, total: 2, detail: unconfirmed('Membership') });
  // The push's own warning is said once; the unknown answer and the reconciler's "nothing more was sent" are not (the halt says what happened).
  assert.deepEqual(warnings, [`app Membership: Allow-listed Main forms are not in app '${APP}' after the push for table 'contoso_item': [${FORM_A}]; re-push to retry.`]);
});

// Why the SDK says it does not know, in its words of today and of a later version, and whether what is missing is sent once more: only for a reason known to name no
// refusal. Off (every other wording repaired): the words below that name a 403 are answered with a second change set, which the service may have refused.
for (const [reason, sends] of [
  ['its answer was lost (Request failed: HTTP request timed out)', 2],
  ['its answer (HTTP 502) could not be read as a change set', 2],
  ['its answer (HTTP 200) could not be read as a change set within the configured collection limit', 2],
  ['its answer reported 1 result(s) for 2 operation(s)', 2],
  ['its answer contradicts itself (HTTP 503, but no operation in it failed)', 2],
  ['its answer contradicts itself: HTTP 503 with a reply that reports no failed operation', 2],
  ['its answer contradicts itself (HTTP 503, and an operation in it that disagrees)', 1],
  ['its answer contradicts itself: HTTP 503 with a reply that answers an operation with HTTP 403, which its own status does not explain', 1],
  ['its answer contradicts itself: HTTP 200 with a reply that answers an operation with a success that carries an error', 1],
  ['the reply names HTTP 403 for one of its operations', 1],
  ['its answer was lost behind a gateway that says HTTP 403', 1],
]) {
  test(`build: a pin whose outcome is unknown because ${reason}: ${sends === 2 ? 'what is missing is added once' : 'nothing is sent again, and the build stops'}`, async (t) => {
    const reworded = (pushed) => ({ ...pushed, warnings: (pushed.warnings || []).map((line) => (sameAppTrigger(line) ? line.replace(/was sent, but [^;]*;/, () => `was sent, but ${reason};`) : line)) });
    const { error, changeSets } = await build(t, ['beforeCommit'], { answerPush: reworded });
    assert.equal(changeSets.length, sends, changeSets.join('\n'));
    assert.equal(error && error.code, sends === 2 ? undefined : 'APP_PIN_UNCONFIRMED', error && error.stack);
    if (sends === 1) assert.equal(error.message, unconfirmed('Membership', 'its answer may be a refusal, so what is missing was not sent again'));
  });
}

// The words the build stops with when the app's components could not be confirmed (writer/run-publish-app.js pinUnconfirmedHalt).
function unconfirmed(name, diagnosis = "the repair push's pin answer was lost too") {
  return `App ${name}: the build could not confirm all intended app components. App publication and the remaining steps were withheld. Diagnosis: ${diagnosis}. Earlier changes may remain. Keep this workspace and rerun the full build after checking the app and connection.`;
}
// What the fake was asked to change, in order: method and path, without the query and the host.
function writesOf(requests) {
  return requests.filter((line) => !line.startsWith('GET ')).map((line) => line.replace(/^(\S+ \S+?)(?:\?\S*)? .*$/, '$1').replace(/https:\/\/[^/]+\/api\/data\/v9\.\d/, ''));
}
const APP = '11111111-0000-4000-8000-000000000001';
const SITEMAP = '55555555-0000-4000-8000-000000000001';
const OTHER_APP = '11111111-0000-4000-8000-0000000000ff';
// What the repair push answers on top of the SDK's own warnings: a line of its own, the same line again, and another app's unknown pin, which
// is not this app's to settle. The build's own push answers a line of its own too: that push's warnings are not said again once the repair answered.
const INDEPENDENT = 'role Sales Manager: its privileges were read before the push';
const LOOKALIKE = `APP_PIN_OUTCOME_UNKNOWN: App '${OTHER_APP}': the change set adding its components was sent, but its answer was lost; it may have committed, and nothing was re-sent.`;
function withWarnings(pushed, n) {
  return { ...pushed, warnings: [...(pushed.warnings || []), ...(n === 1 ? ['the first push said this'] : [INDEPENDENT, INDEPENDENT, LOOKALIKE])] };
}
const sameAppTrigger = (line) => line.startsWith(`APP_PIN_OUTCOME_UNKNOWN: App '${APP}':`);

test('build: an unconfirmed pin says the repair push\'s other warnings once each, in order, under the app step\'s label', async (t) => {
  const answered = [];
  const { error, warnings } = await build(t, ['beforeCommit', 'beforeCommit'], { answerPush: (pushed, n) => { const out = withWarnings(pushed, n); answered.push(out.warnings); return out; } });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  assert.equal(answered.length, 2);
  assert.ok(answered[1].some(sameAppTrigger), 'the repair answered this app\'s unknown pin');
  assert.deepEqual(warnings, answered[1].filter((line) => !sameAppTrigger(line)).map((line) => `app Membership: ${line}`));
  assert.ok(warnings.includes(`app Membership: ${LOOKALIKE}`), 'another app\'s unknown pin is said');
  assert.equal(warnings.filter((line) => line === `app Membership: ${INDEPENDENT}`).length, 2);
  assert.ok(!warnings.some((line) => /nothing more was sent|whether its components were pinned/.test(line)), warnings.join('\n'));
});

test('build: an unconfirmed pin on the push that carries only the routing description says its warnings under that push\'s label', async (t) => {
  const { error, warnings, state } = await build(t, ['beforeCommit', 'beforeCommit'], { page: true, aiDescription: 'Routes item requests to the right team.', answerPush: withWarnings });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  assert.equal(error.message, unconfirmed('Membership'));
  assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, 'the app is not published');
  assert.deepEqual(warnings.filter((line) => line.includes(INDEPENDENT) || line.includes(OTHER_APP)),
    [`app Membership routing description: ${INDEPENDENT}`, `app Membership routing description: ${INDEPENDENT}`, `app Membership routing description: ${LOOKALIKE}`]);
  assert.ok(!warnings.some((line) => sameAppTrigger(line.replace(/^app Membership routing description: /, '')) || /nothing more was sent/.test(line)), warnings.join('\n'));
});

test('build: a repair the service refused by value with a retryable failure stops the build on the pin, never to be run again', async (t) => {
  const refused = (pushed, n) => (n === 2 ? { ...pushed, saved: false, error: Object.assign(new Error('Service unavailable'), { code: 'CONNECTION_ERROR', statusCode: 503 }) } : pushed);
  const { error, state } = await build(t, ['beforeCommit'], { answerPush: refused });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  // The same answer read on its own is a failure of the service, which the push reader would run again.
  assert.throws(() => requireSuccessfulPush(refused({}, 2), 'app Membership', () => {}), (thrown) => thrown.code === 'CONNECTION_ERROR' && thrown.retry === 'service');
  assert.equal(error.retry, 'never');
  assert.equal(error.transient, false);
  assert.equal(error.stopsServiceWrites, true);
  assert.equal(isTransientHalt(error, { spec: membershipSpec({ hidden: false }) }), false);
  assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, 'the app is not published');
  for (const maxRetries of [3, 0]) {
    let attempts = 0;
    const settled = [];
    const settling = { publishArtifacts: async (targets) => { settled.push(targets); return []; }, publishArtifact: async (type, id) => { settled.push([{ type, id }]); return {}; } };
    await assert.rejects(buildModelApp(membershipSpec({ hidden: false }), { apply: true, env: 'https://contoso.crm.dynamics.com', retryDelayMs: 0, maxRetries, appDir: makeTempDir('pin-refused-app') }, {
      sdk: settling, provisionSdk: settling, sleep: async () => {}, log: () => {}, warn: () => {}, verify: async () => ({ ok: true }),
      discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
      runBuild: async () => { attempts += 1; throw error; },
    }), (thrown) => thrown === error);
    assert.equal(attempts, 1, `the whole build is sent once (${maxRetries} retries left)`);
    assert.deepEqual(settled, [], 'nothing is published to settle the run after the halt');
  }
});

test('build: a repair push that answers nothing stops the build on the pin, not as a refusal', async (t) => {
  const { error, state } = await build(t, ['beforeCommit'], { answerPush: (pushed, n) => (n === 2 ? undefined : pushed) });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  assert.equal(error.stopsServiceWrites, true);
  assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, 'the app is not published');
});

test('build: a repair refused by value as final keeps that refusal\'s own halt', async (t) => {
  for (const [code, expected] of [['VERSION_CONFLICT', 'version-conflict'], ['ARTIFACT_ALREADY_EXISTS', 'already-exists'], ['VALIDATION_ERROR', 'VALIDATION_ERROR']]) {
    const { error, state } = await build(t, ['beforeCommit'], { answerPush: (pushed, n) => (n === 2 ? { ...pushed, saved: false, error: Object.assign(new Error(`refused: ${code}`), { code }) } : pushed) });
    assert.equal(error && error.code, expected, error && error.stack);
    assert.equal(error.transient, false, code);
    assert.equal(error.stopsServiceWrites, undefined, `${code}: the refusal's own halt, not the pin's`);
    assert.match(error.message, new RegExp(`refused: ${code}`));
    assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, code);
  }
  // A repair whose answer the SDK marks final - returned by value or thrown - is the repair's own halt, never sent again.
  const final = () => Object.defineProperty(Object.assign(new Error('saved, not recorded'), { code: 'PUSH_SAVED_NOT_RECORDED' }), 'pushFacts', { value: Object.freeze({ type: 'app', id: APP, outcome: 'partial', resend: 'never' }) });
  for (const answerPush of [(pushed, n) => (n === 2 ? { ...pushed, saved: false, error: final() } : pushed), (pushed, n) => { if (n === 2) throw final(); return pushed; }]) {
    const { error, state } = await build(t, ['beforeCommit'], { answerPush });
    assert.equal(error && error.retry, 'never', error && error.stack);
    assert.equal(error.stopsServiceWrites, undefined, 'the final answer\'s own halt, not the pin\'s');
    assert.match(error.message, /saved, not recorded/);
    assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0);
  }
});

test('build: an app whose components could not be read after the lost answer stops with no repair and no publish', async (t) => {
  const { error, state, changeSets } = await build(t, ['beforeCommit'], { unreadableAfterPin: true });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  assert.equal(changeSets.length, 1, 'no repair without a reading');
  assert.deepEqual(writesOf(state.requests), ['POST /AddSolutionComponent', `PATCH /sitemaps(${SITEMAP})`, 'BATCH PATCH']);
});

// A repair the SDK answers by value as refused, with a plain error that carries no code: the push reader's own halt for a refusal it
// cannot name is the concurrent edit's (push-outcome.js requireSuccessfulPush), never to be run again, and its remedy is a re-download.
// It is not the pin's halt: no stop marker rides on it, and nothing is published.
test('build: a repair refused without a code keeps the version-conflict halt and re-download remedy', async (t) => {
  const { error, state, changeSets } = await build(t, ['beforeCommit'], { answerPush: (pushed, n) => (n === 2 ? { ...pushed, saved: false, error: new Error('conflict') } : pushed) });
  assert.equal(error && error.code, 'version-conflict', `a repair refused without a code keeps the version-conflict halt and re-download remedy: ${error && error.stack}`);
  assert.match(error.message, /conflict \u2014 the artifact changed in Maker since it was fetched; re-download the app and rebuild \(never overwrite a concurrent edit\)$/);
  assert.equal(error.retry, 'never');
  assert.equal(error.transient, false);
  assert.equal(isTransientHalt(error, { spec: membershipSpec({ hidden: false }) }), false);
  assert.equal(error.stopsServiceWrites, undefined, 'the refusal\'s own halt carries no stop marker');
  assert.equal(changeSets.length, 2, changeSets.join('\n'));
  assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, 'the app is not published');
});

// The repair is accepted and its answer arrives, so its change set committed; the membership read that must prove it then fails.
// That is no proof: the build stops on the pin, with no third change set and nothing written after the repair.
test('build: an unreadable inventory after an acknowledged repair stops before publication', async (t) => {
  const { error, state, changeSets, membershipReads } = await build(t, ['beforeCommit'], { unreadableAfterRepair: true });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', `an unreadable inventory after an acknowledged repair stops before publication: ${error && error.stack}`);
  const before = membershipReads.filter((read) => !read.afterRepair);
  assert.ok(before.length >= 1 && before.every((read) => read.ok), `the first recovery read answered: ${JSON.stringify(membershipReads)}`);
  assert.deepEqual(membershipReads.filter((read) => read.afterRepair), [{ ok: false, afterRepair: true }], 'the read after the repair was made and failed');
  assert.equal(changeSets.length, 2, changeSets.join('\n'));
  assert.ok(state.members.has(`26:${VIEW}`), 'the repair committed');
  assert.equal(error.stopsServiceWrites, true);
  assert.equal(error.retry, 'never');
  assert.equal(error.message, unconfirmed('Membership', 'the membership re-read failed: the app component list could not be read (Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/appmodulecomponents: socket hang up)'));
  assert.deepEqual(writesOf(state.requests), ['POST /AddSolutionComponent', `PATCH /sitemaps(${SITEMAP})`, 'BATCH PATCH', `PATCH /sitemaps(${SITEMAP})`, 'BATCH PATCH']);
  assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, 'the app is not published');
});

test('build: an acknowledged repair with a readable inventory names the components still missing', async (t) => {
  const { error, appPublishes, state, changeSets, membershipReads } = await build(t, ['beforeCommit', 'acknowledgedWithoutCommit']);
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  assert.equal(error.stopsServiceWrites, true);
  assert.equal(changeSets.length, 2);
  assert.deepEqual(appPublishes, []);
  assert.ok(membershipReads.some((read) => read.afterRepair && read.ok), 'the inventory was readable after the repair');
  assert.ok(!state.members.has(`26:${VIEW}`));
  assert.match(error.message, new RegExp(`component\\(s\\) are still missing after one repair push: .*26:${VIEW}`));
});

// An unconfirmed pin the build cannot read, or whose intent it never recorded, leaves no key known to be missing: an empty list there
// says nothing was read, not that every component is present. Both stop on the pin with the one guarded change set and no repair.
test('build: an incomplete pin with no missing keys is not proof of membership', async (t) => {
  for (const [name, options] of [['unreadable inventory', { unreadableAfterPin: true }], ['intent not recorded', { copyUnreadableAfterPin: true }]]) {
    const { error, state, changeSets, appFetches, appPublishes, copyFailures } = await build(t, ['beforeCommit'], options);
    assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', `an incomplete pin with no missing keys is not proof of membership (${name}): ${error && error.stack}`);
    assert.equal(error.stopsServiceWrites, true, name);
    assert.equal(changeSets.length, 1, `${name}: one guarded change set, no repair`);
    assert.deepEqual(appPublishes, [], `${name}: the app is not published`);
    assert.equal(state.requests.filter((line) => line.includes('/PublishXml')).length, 0, name);
    assert.deepEqual(writesOf(state.requests), ['POST /AddSolutionComponent', `PATCH /sitemaps(${SITEMAP})`, 'BATCH PATCH'], name);
    if (name === 'intent not recorded') {
      assert.equal(copyFailures, 1, 'the copy read after the push failed once');
      assert.deepEqual(appFetches.filter((f) => f.options && f.options.overwrite), [], 'with no intent the reconciler fetches nothing');
    }
  }
});

// Only the writer's own pin halt is finished as the pin's stop: a step that fails on another error, which merely carries the pin's code, is
// rethrown as the step runner wrapped it. TEST-ONLY INJECTION: the attempt's own pin signal is set to a distinct error with the same code,
// so the attempt has a signal to compare against and only the identity of the cause can tell the two apart.
test('build: a step failure that carries the pin code but is not the writer\'s pin halt is rethrown unchanged', async (t) => {
  const signals = [];
  onWriterRun((run) => { run.pinHaltSignal = Object.assign(new Error('the pin signal of this attempt'), { code: 'APP_PIN_UNCONFIRMED' }); signals.push(run.pinHaltSignal); }, t);
  const other = Object.assign(new Error('another write failed'), { code: 'APP_PIN_UNCONFIRMED' });
  const { error, appPublishes } = await build(t, [], { answerPush: () => { throw other; } });
  assert.ok(signals.length > 0 && error, `the attempt ran and failed: ${error && error.stack}`);
  assert.deepStrictEqual({ cause: error.cause === other, recoverable: error.recoverable, stopsServiceWrites: Object.prototype.hasOwnProperty.call(error, 'stopsServiceWrites'), incomplete: Object.prototype.hasOwnProperty.call(error, 'incomplete'), message: error.message.includes('could not confirm all intended app components') },
    { cause: true, recoverable: false, stopsServiceWrites: false, incomplete: false, message: false }, 'a step failure that carries the pin code but is not the writer\'s pin halt is rethrown unchanged');
  assert.deepEqual(appPublishes, [], 'the app is not published');
});
// A run's first attempt ends on a transient failure that owes a view's publish and a name column length; the second reaches the unconfirmed pin.
// The run stops there: no third attempt, and neither debt is settled after the halt (nothing is sent), and what is owed is said of this build.
test('build: an unconfirmed pin on a retried attempt is said again with its facts and sends nothing after it', async (t) => {
  const { error: pin } = await build(t, ['beforeCommit', 'beforeCommit']);
  assert.equal(pin && pin.code, 'APP_PIN_UNCONFIRMED', pin && pin.stack);
  const transient = Object.defineProperties(new Error('CustomizationLockException: try again later'), {
    owedPublishes: { value: [['view', '66666666-0000-4000-8000-0000000000a1', ['view Open Items']]] },
    owedLengths: { value: [{ table: 'contoso_item', column: 'contoso_name', asked: 120, tried: false, tableId: META.contoso_item }] },
  });
  const sent = [];
  const sdk = { publishArtifacts: async (targets) => { sent.push(['publish', targets]); return []; }, publishArtifact: async (type, id) => { sent.push(['publish', [{ type, id }]]); return {}; }, updateColumn: async (...args) => { sent.push(['column', args]); } };
  const warned = [];
  let attempts = 0;
  const halted = await buildModelApp(membershipSpec({ hidden: false }), { apply: true, env: 'https://contoso.crm.dynamics.com', retryDelayMs: 0, appDir: makeTempDir('pin-retried-app') }, {
    sdk, provisionSdk: sdk, sleep: async () => {}, log: () => {}, warn: (m) => warned.push(String(m)), verify: async () => ({ ok: true }),
    discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
    runBuild: async () => { attempts += 1; throw attempts === 1 ? transient : pin; },
  }).then(() => null, (thrown) => thrown);
  assert.equal(attempts, 2, 'the transient failure is run again once, the pin halt never');
  assert.deepEqual(sent, [], 'nothing is published or set after the halt');
  assert.ok(halted && halted !== pin && halted.cause === pin, 'the halt is said again for the second attempt');
  assert.equal(halted.code, 'APP_PIN_UNCONFIRMED');
  assert.equal(halted.phase, 'app-shell');
  assert.equal(halted.recoverable, true);
  assert.equal(halted.retry, 'never');
  assert.equal(halted.transient, false);
  assert.equal(halted.stopsServiceWrites, true);
  assert.equal(halted.incomplete, pin.incomplete);
  assert.match(halted.message, /^App Membership: the build could not confirm all intended app components\. .* That is attempt 2 of this run: /);
  assert.ok(warned.includes('the build stopped before its publish phase and sends nothing more in this run; this build saved and did not publish view Open Items \u2014 the change is SAVED but the runtime still serves the previously published copy until the next build publishes it'), warned.join('\n'));
  assert.ok(warned.some((m) => m.startsWith('table contoso_item, which this build created, may not have its name column contoso_name at 120 characters')), warned.join('\n'));
});

test('build: a pin answer that arrives reads and writes nothing more than the build always did', async (t) => {
  const { state, error, changeSets, warnings } = await build(t, []);
  assert.equal(error, undefined, error && error.stack);
  assert.equal(changeSets.length, 1);
  assert.deepEqual(warnings, []);
  for (const key of ALL) assert.ok(state.members.has(key), key);
  // The trail the build made before the recovery existed: these writes, in this order, and 43 requests: 49 as on the retired SDK,
  // less the collection names of 6 platform tables, which the engine knows (engine/transport/dataverse-shim.js KNOWN_SET_NAMES).
  const writes = state.requests.filter((line) => !line.startsWith('GET ')).map((line) => line.replace(/^(\S+ \S+?)(?:\?\S*)? .*$/, '$1').replace(/https:\/\/[^/]+\/api\/data\/v9\.\d/, ''));
  assert.deepEqual(writes, ['POST /AddSolutionComponent', 'PATCH /sitemaps(55555555-0000-4000-8000-000000000001)', 'BATCH PATCH', 'POST /PublishXml', 'POST /AddSolutionComponent']);
  assert.equal(state.requests.length, 43, state.requests.join('\n'));
});

// A guard refused by a readable answer is a valid answer, not an unknown one: the change set rolled back, the SDK sends its plain
// component action once, and the build carries on to publish the app, reading nothing more than it always did.
for (const status of [412, 403]) {
  test(`build: a pin whose guard is refused (${status}) adds the components with one plain action, and the app is published`, async (t) => {
    const { state, error, changeSets, appPublishes } = await build(t, [], { refuseGuard: status });
    assert.equal(changeSets.length, 1, changeSets.join('\n'));
    const batchAt = state.requests.findIndex((line) => line.startsWith('BATCH '));
    const plain = state.requests.slice(batchAt + 1).filter((line) => /^POST \S+\/AddAppComponents /.test(line));
    assert.equal(plain.length, 1, `the refused guard is followed by one plain component action:\n${state.requests.join('\n')}`);
    assert.equal(error, undefined, error && error.stack);
    for (const key of ALL) assert.ok(state.members.has(key), key);
    assert.deepEqual(appPublishes, ['sent'], 'the app is published');
    assert.ok(!state.requests.some((line) => line.startsWith('GET ') && line.includes('$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ')),
      'a readable refusal reads no membership');
    const writes = state.requests.filter((line) => !line.startsWith('GET ')).map((line) => line.replace(/^(\S+ \S+?)(?:\?\S*)? .*$/, '$1').replace(/https:\/\/[^/]+\/api\/data\/v9\.\d/, ''));
    // The trail of a pin answered at once (49 requests, above) and the one plain action the refusal makes the SDK send.
    assert.deepEqual(writes, ['POST /AddSolutionComponent', 'PATCH /sitemaps(55555555-0000-4000-8000-000000000001)', 'BATCH PATCH', 'POST /AddAppComponents', 'POST /PublishXml', 'POST /AddSolutionComponent']);
    assert.equal(state.requests.length, 44, state.requests.join('\n'));
  });
}

// The app as it stands before the build: its table, its navigation and a second Main form (FORM_B) the spec leaves out.
const WITH_FORM_B = [`1:${META.contoso_item}`, '62:55555555-0000-4000-8000-000000000001', `60:${FORM_B}`];

test('build: "exact" Main forms on an existing app is refused without --allow-destructive, before the push writes the app', async (t) => {
  const { state, error, changeSets } = await build(t, [], { members: WITH_FORM_B, exact: true });
  assert.ok(error, 'the removal needs authority');
  assert.equal(error.code, 'APP_MAIN_FORMS_EXACT_UNAUTHORIZED', error.stack);
  assert.equal(error.transient, false, 'a run again has no more authority: it is never run again');
  assert.match(error.message, /takes the other Main forms of contoso_item out of the existing app's membership \(no form is deleted\)/);
  assert.deepEqual(changeSets, [], 'no change set was sent');
  assert.ok(state.members.has(`60:${FORM_B}`), 'the other Main form is still in the app');
});

test('build: "exact" Main forms with --allow-destructive takes the other Main form out and proves the published layer', async (t) => {
  const { state, error, result, appPublishes } = await build(t, [], { members: WITH_FORM_B, exact: true, allowDestructive: true });
  assert.equal(error, undefined, error && error.stack);
  assert.equal(result.incomplete, undefined);
  assert.ok(state.members.has(`60:${FORM_A}`), 'the listed Main form is in the app');
  assert.ok(!state.members.has(`60:${FORM_B}`), 'the other Main form is out of the app');
  assert.ok(state.requests.some((line) => line.startsWith('GET ') && line.includes('/appmodules(11111111-0000-4000-8000-000000000001)?$select=appmoduleidunique')),
    'the publish is proven from a read of the published layer');
  assert.deepEqual(appPublishes, ['sent'], 'an accepted publish pays what was owed: the final flush publishes nothing more');
});

test('build: an "exact" publish withheld once is published again by the final flush, and the build succeeds', async (t) => {
  const { state, error, result, appPublishes } = await build(t, [], { members: WITH_FORM_B, exact: true, allowDestructive: true, withhold: 1 });
  assert.equal(error, undefined, error && error.stack);
  assert.equal(result.incomplete, undefined);
  assert.deepEqual(appPublishes, ['withheld', 'sent']);
  assert.ok(!state.members.has(`60:${FORM_B}`), 'the other Main form is out of the app');
});

test('build: an "exact" publish withheld every time is tried once more, then stops the build incomplete', async (t) => {
  const { error, appPublishes } = await build(t, [], { members: WITH_FORM_B, exact: true, allowDestructive: true, withhold: 2 });
  assert.deepEqual(appPublishes, ['withheld', 'withheld']);
  assert.ok(error, 'the build does not end as a success');
  const codes = (error.incomplete || []).map((entry) => entry.code);
  assert.ok(codes.includes('APP_MAIN_FORM_PUBLISH_WITHHELD'), JSON.stringify(error.incomplete));
  assert.ok(codes.includes('APP_MAIN_FORMS_NOT_EXACT'), JSON.stringify(error.incomplete));
});

// The end of a build that left an exact app's publication owed (sdk-build.js, the incomplete halt): the change is saved, so running every phase
// again would push it again and cannot settle what the SDK withholds. Its words read as a transient failure here, and the build is still run once.
test('build: the incomplete halt of a withheld "exact" publish is never run again, even when its words read as transient', async (t) => {
  const LABEL = 'SQL Timeout 503 try again later';
  const { error } = await build(t, [], { members: WITH_FORM_B, exact: true, allowDestructive: true, withhold: 2, withheldMessage: LABEL, appName: LABEL });
  assert.ok(error && Array.isArray(error.incomplete), error && error.stack);
  assert.ok(error.message.includes(LABEL), 'the halt quotes the words the maker named: ' + error.message);
  assert.equal(error.transient, false);
  assert.equal(isTransientHalt(error, { spec: membershipSpec({ hidden: false }) }), false);
  let attempts = 0;
  const lines = [];
  const appDir = makeTempDir('incomplete-halt-app');
  await assert.rejects(buildModelApp(membershipSpec({ hidden: false }), { apply: true, env: 'https://contoso.crm.dynamics.com', retryDelayMs: 0, appDir }, {
    sdk: {}, provisionSdk: {}, sleep: async () => {}, log: (m) => lines.push(String(m)), warn: () => {}, verify: async () => ({ ok: true }),
    discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
    runBuild: async () => { attempts += 1; throw error; },
  }), (thrown) => thrown === error);
  assert.equal(attempts, 1, 'the whole build is sent once');
  assert.equal(lines.filter((l) => /retrying/.test(l)).length, 0, lines.join('\n'));
});
// The pages phase pins the default view of each table a page it wrote reads (sdk-build.js, appWriters.placeViews). When it pins one it pushes and
// publishes the app through the page backend's own SDK — the real backend here, over the same fake Dataverse — and that publish ships whatever
// Main forms the app holds by then. `drift` puts the other Main form back into the app just before the placement, as another maker could; `held` puts it back
// just before the app step's publish, so the build's SDK withholds that publish and still withholds the app's publication when the placement comes.
const PAGE_ID = '99999999-0000-4000-8000-000000000022';
const PAGE_VIEW = '66666666-0000-4000-8000-000000000022';
async function placementBuild(t, { exact = false, drift = false, held = false, lose, answerPush } = {}) {
  const appDir = makeTempDir('placement-app-');
  fs.writeFileSync(path.join(appDir, 'overview.tsx'), 'export default function Overview(){return null;}');
  const server = appPinServer(t, { lose });
  const get = server.httpClient.get;
  server.httpClient.get = async (url) => {
    const decoded = decodeURIComponent(url);
    const answer = (body) => { server.state.requests.push(`GET ${url}`); return { status: 200, headers: {}, body }; };
    const definition = /EntityDefinitions\(LogicalName='([a-z]+)'\)/.exec(url);
    if (definition && definition[1] === 'savedquery') return answer({ LogicalName: 'savedquery', EntitySetName: 'savedqueries' });
    if (definition && SETS[definition[1]]) return answer({ EntitySetName: SETS[definition[1]], LogicalName: definition[1] });
    if (url.includes('/webresourceset')) return answer({ value: [{ webresourceid: ICON, name: 'contoso_membership_icon' }] });
    if (url.includes('/solutions?')) return answer({ value: [{ solutionid: SOLUTION }] });
    if (decoded.includes('/savedqueries') && decoded.includes('isdefault eq true')) return answer({ value: [{ savedqueryid: PAGE_VIEW }] });
    return get(url);
  };
  await server.sdk.initWorkspace();
  const query = server.sdk.queryRecords.bind(server.sdk);
  standIn(server.sdk, { queryRecords: async (type, options = {}) => (type === 'webresource' && /_pagemanifest/.test(options.filter || '') ? [] : query(type, options)) });
  server.sdk.createWebResource = async () => ({ id: '88888888-0000-4000-8000-000000000022' });
  server.sdk.updateWebResource = async () => ({});
  // The page table's component type, answered on the fake's transport: the build reads it through the SDK's request call, which sends there.
  const transportGet = server.httpClient.get, typed = withPageType(transportGet);
  server.httpClient.get = async (url, ...rest) => (decodeURIComponent(url).endsWith(PAGE_TYPE_PATH) ? typed(PAGE_TYPE_PATH) : transportGet(url, ...rest));
  const ownerPublishes = [];
  if (held) {
    const publishArtifact = server.sdk.publishArtifact.bind(server.sdk);
    server.sdk.publishArtifact = async (type, id, options, tap) => {
      if (type === 'app' && !ownerPublishes.length) server.state.members.add(`60:${FORM_B}`);
      const answer = await publishArtifact(type, id, options, tap);
      if (type === 'app') ownerPublishes.push(answer.publish.kind === 'failed' ? answer.publish.error.code : answer.publish.kind);
      return answer;
    };
  }
  if (answerPush) {
    const push = server.sdk.pushArtifact.bind(server.sdk);
    let n = 0;
    server.sdk.pushArtifact = async (kind, id, options) => { const pushed = await push(kind, id, options); return kind === 'app' ? answerPush(pushed, ++n) : pushed; };
  }
  const spec = membershipSpec({ hidden: false });
  spec.schemaVersion = 2;
  if (exact) spec.app.mainFormsOnUpdate = 'exact';
  spec.pages = [{ key: 'overview', name: 'Overview', dataSources: ['contoso_other'], source: { kind: 'tsx', codeFile: 'overview.tsx' } }];
  const backend = makeGenpageSdk('https://contoso.crm.dynamics.com', { httpClient: server.httpClient });
  t.after(() => backend.dispose());
  const live = [];
  const pageAnswer = (options) => ({ pageId: PAGE_ID, name: options.name, publish: { kind: 'verified' }, warnings: [] });
  let placedAt;
  let placed;
  const warnings = [];
  const genpage = {
    enumerateEnv: async () => ({ ok: true, ids: live.map((row) => row.pageId), pages: live }),
    create: async (options) => { live.push({ pageId: PAGE_ID, name: options.name }); return pageAnswer(options); },
    update: async (_id, options) => pageAnswer(options),
    placeInApp: async (id, options) => {
      if (drift) server.state.members.add(`60:${FORM_B}`);
      placedAt = server.state.requests.length;
      placed = await backend.placeInApp(id, options);
      return placed;
    },
  };
  let result;
  let error;
  try {
    result = await runSdkBuild(spec, { sdk: server.sdk, apply: true, phases: ['app-shell', 'pages'], appDir, env: 'https://contoso.crm.dynamics.com', genpage,
      allowDestructive: exact, publish: false, warn: (message) => warnings.push(message), log: () => {} });
  } catch (thrown) {
    error = thrown;
  }
  const afterPlacement = placedAt === undefined ? [] : server.state.requests.slice(placedAt);
  return { result, error, placed, afterPlacement, ownerPublishes, warnings, requests: server.state.requests };
}
const appPublishOf = (lines) => lines.filter((line) => line.startsWith('POST ') && line.includes('/PublishXml') && line.includes('<appmodule>'));
const publishedLayerReads = (lines) => lines.filter((line) => line.startsWith('GET ') && line.includes('$select=appmoduleidunique'));

test('build: the default-view placement does not publish an "exact" app with a Main form put back since — the build does not succeed', async (t) => {
  const { result, error, afterPlacement } = await placementBuild(t, { exact: true, drift: true });
  assert.ok(afterPlacement.some((line) => line.includes('/AddAppComponents') && line.includes(PAGE_VIEW)), 'the placement pinned the view');
  assert.deepEqual(appPublishOf(afterPlacement), [], 'and the form another maker added is not put live');
  assert.equal(result, undefined);
  assert.equal(error && error.code, 'APP_MAIN_FORM_PUBLISH_WITHHELD', error && error.stack);
});
test('build: the default-view placement of an "exact" app is proven again from the published layer, and the build succeeds', async (t) => {
  const { result, error, afterPlacement } = await placementBuild(t, { exact: true });
  assert.equal(error, undefined, error && error.stack);
  assert.equal(result.incomplete, undefined);
  assert.equal(appPublishOf(afterPlacement).length, 1);
  assert.ok(publishedLayerReads(afterPlacement).length > 0, 'the placement publish is followed by a read of the published layer');
});

test('build: the default-view placement of an app with no exact list reads nothing more after its publish', async (t) => {
  const { result, error, afterPlacement } = await placementBuild(t);
  assert.equal(error, undefined, error && error.stack);
  assert.equal(result.incomplete, undefined);
  assert.equal(appPublishOf(afterPlacement).length, 1);
  assert.deepEqual(publishedLayerReads(afterPlacement), []);
});

test('build: an "exact" app whose publication the build SDK still withholds is not published by the default-view placement either', async (t) => {
  const { result, error, afterPlacement, ownerPublishes } = await placementBuild(t, { exact: true, held: true });
  assert.equal(ownerPublishes[0], 'APP_MAIN_FORM_PUBLISH_WITHHELD', 'the app step\'s publish was withheld');
  assert.ok(afterPlacement.length > 0, 'the placement ran');
  assert.deepEqual(appPublishOf(afterPlacement), [], 'no PublishXml of the app after the withheld one');
  assert.ok(ownerPublishes.length >= 2 && ownerPublishes.every((kind) => kind === 'APP_MAIN_FORM_PUBLISH_WITHHELD'), 'the placement asked the build SDK, which withheld it again');
  assert.equal(result, undefined);
  assert.ok(error && ['APP_MAIN_FORM_PUBLISH_WITHHELD', 'APP_MAIN_FORMS_NOT_EXACT'].includes(error.code), error && error.stack);
});

test('build: an unconfirmed pin on the sitemap finalize push stops the pages phase there, saying its other warnings under that push\'s label', async (t) => {
  const { error, warnings, requests, placed } = await placementBuild(t, { lose: ['beforeCommit', 'beforeCommit'], answerPush: withWarnings });
  assert.equal(error && error.code, 'APP_PIN_UNCONFIRMED', error && error.stack);
  assert.equal(error.phase, 'app-shell');
  assert.equal(error.message, unconfirmed('Membership'));
  assert.equal(error.stopsServiceWrites, true);
  assert.deepEqual((error.incomplete || []).map((entry) => entry.code), ['APP_PIN_UNCONFIRMED']);
  assert.equal(placed, undefined, 'no default-view placement after the stop');
  assert.equal(appPublishOf(requests).length, 0, 'the app is not published');
  assert.deepEqual(warnings.filter((line) => line.includes(INDEPENDENT) || line.includes(OTHER_APP)),
    [`app sitemap finalize: ${INDEPENDENT}`, `app sitemap finalize: ${INDEPENDENT}`, `app sitemap finalize: ${LOOKALIKE}`]);
  assert.ok(!warnings.some((line) => sameAppTrigger(line.replace(/^app sitemap finalize: /, '')) || /nothing more was sent/.test(line)), warnings.join('\n'));
});
