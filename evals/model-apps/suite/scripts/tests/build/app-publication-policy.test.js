'use strict'; // @test area=build layer=unit kind=behaviour

// The publication port: what features owe is published once, through the build's own SDK app writer, and an app that
// asked for exact Main-form membership cannot be published around the SDK's guard.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAppPublication } = require('../../../../../../plugins/model-apps/engine/features/app/app-publication-policy.js');

const APP = '11111111-0000-4000-8000-000000000001';
const OTHER = '11111111-0000-4000-8000-000000000009';
const VIEW_ID = '66666666-0000-4000-8000-000000000001';
const exactPush = (published, membership = 'exact') => ({ saved: true, appMainForms: { mode: 'exact', tables: [{ table: 'contoso_item', membership }], published } });

function writer(answers = {}) {
  const calls = [];
  return {
    calls,
    publish: async (id) => {
      calls.push(id);
      const answer = answers[id];
      if (answer instanceof Error) throw answer;
      return answer || { type: 'app', id, shipped: true, publish: { kind: 'submitted' } };
    },
  };
}

test('queue: one entry per kind and id (any case or braces), every reason kept, a target without kind or id refused', () => {
  const port = createAppPublication({ appWrite: writer() });
  port.queue({ kind: 'app', id: APP, reason: 'app.tables' });
  port.queue({ kind: 'app', id: `{${APP.toUpperCase()}}`, reason: 'pages' });
  port.queue({ kind: 'app', id: APP, reason: 'app.tables' });
  port.queue({ kind: 'table', id: 'contoso_item' });
  assert.deepEqual(port.owed(), [{ kind: 'app', id: APP, reasons: ['app.tables', 'pages'] }, { kind: 'table', id: 'contoso_item', reasons: [] }]);
  assert.throws(() => port.queue({ kind: 'app' }), { code: 'PUBLICATION_TARGET_INVALID' });
});

test('flush publishes each owed app once through appWrite.publish and clears it; other kinds are left for the build', async () => {
  const appWrite = writer();
  const port = createAppPublication({ appWrite });
  port.queue({ kind: 'app', id: APP, reason: 'a' });
  port.queue({ kind: 'app', id: APP, reason: 'b' });
  port.queue({ kind: 'app', id: OTHER });
  port.queue({ kind: 'table', id: 'contoso_item' });
  assert.deepEqual(await port.flush(), { published: [APP, OTHER], withheld: [], failed: [] });
  assert.deepEqual(appWrite.calls, [APP, OTHER]);
  assert.deepEqual(port.owed().map((entry) => entry.kind), ['table']);
  assert.deepEqual(await port.flush(), { published: [], withheld: [], failed: [] }, 'nothing is published twice');
});

test('a withheld exact publish (thrown or answered as failed) stays owed and is reported by code; other failures are failed', async () => {
  const withheld = Object.assign(new Error('raw text'), { code: 'APP_MAIN_FORM_PUBLISH_WITHHELD' });
  const appWrite = writer({
    [APP]: withheld,
    [OTHER]: { type: 'app', id: OTHER, shipped: false, publish: { kind: 'failed', error: { code: 'APP_MAIN_FORM_PUBLISH_CONFLICT' } } },
  });
  const port = createAppPublication({ appWrite });
  port.queue({ kind: 'app', id: APP });
  port.queue({ kind: 'app', id: OTHER });
  const out = await port.flush();
  assert.deepEqual(out, { published: [], withheld: [{ id: APP, code: 'APP_MAIN_FORM_PUBLISH_WITHHELD' }, { id: OTHER, code: 'APP_MAIN_FORM_PUBLISH_CONFLICT' }], failed: [] });
  assert.ok(!JSON.stringify(out).includes('raw text'));
  assert.equal(port.owed().length, 2, 'still owed');

  const failing = createAppPublication({ appWrite: writer({ [APP]: { publish: { kind: 'failed' } } }) });
  failing.queue({ kind: 'app', id: APP });
  assert.deepEqual(await failing.flush(), { published: [], withheld: [], failed: [{ id: APP, code: 'APP_PUBLISH_FAILED' }] });
  const unavailable = createAppPublication({});
  unavailable.queue({ kind: 'app', id: APP });
  assert.deepEqual((await unavailable.flush()).failed, [{ id: APP, code: 'APP_PUBLICATION_UNAVAILABLE' }]);
  // An app publish that answers nothing is not a publish, as for any other scope.
  const silent = createAppPublication({ appWrite: { publish: async () => undefined } });
  silent.queue({ kind: 'app', id: APP });
  assert.deepEqual(await silent.flush(), { published: [], withheld: [], failed: [{ id: APP, code: 'PUBLICATION_UNCONFIRMED' }] });
  assert.equal(silent.owed().length, 1, 'still owed');
});

test('exact obligation: raw publish refused once recorded, unsettled until a push proves it published, and a proven push settles the owed app', () => {
  const port = createAppPublication({ appWrite: writer() });
  port.assertRawPublishAllowed(APP);
  port.queue({ kind: 'app', id: APP, reason: 'app.tables' });
  const pending = port.recordExact(APP, exactPush('notRead'), 'Membership');
  assert.equal(pending.done, false);
  assert.throws(() => port.assertRawPublishAllowed(APP.toUpperCase()), { code: 'APP_PUBLISH_BYPASS_REFUSED' });
  port.assertRawPublishAllowed(OTHER);
  assert.deepEqual(port.unsettled().map((row) => row.appId), [APP]);
  assert.equal(port.owed().length, 1);
  assert.equal(port.recordExact(APP, exactPush('matches')).done, true);
  assert.deepEqual(port.unsettled(), []);
  assert.deepEqual(port.owed(), [], 'the proven publish settled what was owed');
  assert.throws(() => port.assertRawPublishAllowed(APP), { code: 'APP_PUBLISH_BYPASS_REFUSED' }, 'still only through the SDK writer');
  assert.equal(port.recordExact(APP, exactPush('matches', 'inconclusive')).done, false, 'the last answer stands');
  assert.equal(port.unsettled().length, 1);
});

test('an existing app publish through publishApp pays the queued app work: queue -> publishApp -> flush publishes the app exactly once', async () => {
  const appWrite = writer();
  const port = createAppPublication({ appWrite });
  port.queue({ kind: 'app', id: APP, reason: 'app.tables' });
  const answer = await port.publishApp(APP);
  assert.deepEqual(answer, { type: 'app', id: APP, shipped: true, publish: { kind: 'submitted' } }, 'the PublishResult comes back as it came');
  assert.deepEqual(port.owed(), []);
  assert.deepEqual(await port.flush(), { published: [], withheld: [], failed: [] });
  assert.deepEqual(appWrite.calls, [APP], 'one app publish in all');
});

test('publishApp: a publish answered failed keeps the app owed; a throw propagates and keeps it owed; no writer is refused by code', async () => {
  const failing = createAppPublication({ appWrite: writer({ [APP]: { publish: { kind: 'failed', error: { code: 'APP_MAIN_FORM_PUBLISH_WITHHELD' } } } }) });
  failing.queue({ kind: 'app', id: APP, reason: 'app.tables' });
  assert.equal((await failing.publishApp(APP)).publish.kind, 'failed');
  assert.equal(failing.owed().length, 1);
  const thrown = Object.assign(new Error('lost'), { code: 'ECONNRESET' });
  const throwing = createAppPublication({ appWrite: writer({ [APP]: thrown }) });
  throwing.queue({ kind: 'app', id: APP });
  await assert.rejects(throwing.publishApp(APP), (error) => error === thrown);
  assert.equal(throwing.owed().length, 1);
  await assert.rejects(createAppPublication({}).publishApp(APP), { code: 'APP_PUBLICATION_UNAVAILABLE' });
});

test('an app publish settles an exact obligation only on a published-layer proof that matches; no reader or no list keeps it pending', async () => {
  const proofClient = (members) => ({
    get: async (path) => {
      if (path.startsWith(`/appmodules(${APP})`)) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      if (path.startsWith('/appmodulecomponents')) return { status: 200, body: { value: members.map((objectid) => ({ objectid, componenttype: 60 })) } };
      if (path.startsWith('/systemforms')) {
        return { status: 200, body: { value: members.filter((id) => path.includes(id)).map((formid) => ({ formid, type: 2, objecttypecode: 'contoso_item', name: formid })) } };
      }
      return { status: 404, body: null };
    },
  });
  const FORM_A = '33333333-0000-4000-8000-000000000001';
  const FORM_B = '33333333-0000-4000-8000-000000000002';
  const MAIN = { contoso_item: [FORM_A] };

  const matched = createAppPublication({ appWrite: writer(), client: proofClient([FORM_A]) });
  matched.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: MAIN });
  await matched.publishApp(APP);
  assert.deepEqual(matched.unsettled(), []);

  const differs = createAppPublication({ appWrite: writer(), client: proofClient([FORM_A, FORM_B]) });
  differs.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: MAIN });
  await differs.publishApp(APP);
  assert.equal(differs.unsettled().length, 1);
  assert.match(differs.unsettled()[0].reason, /differs/);
  assert.equal(differs.unsettled()[0].code, 'APP_MAIN_FORMS_NOT_EXACT');

  const unread = createAppPublication({ appWrite: writer(), client: { get: async () => ({ status: 500, body: null }) } });
  unread.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: MAIN });
  await unread.publishApp(APP);
  assert.match(unread.unsettled()[0].reason, /unreadable/);

  const noReader = createAppPublication({ appWrite: writer() });
  noReader.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: MAIN });
  await noReader.publishApp(APP);
  assert.equal(noReader.unsettled().length, 1, 'never settled without a read');
});

test('a queued non-app publication is bridged to its scope: deferred to the build, published by flush, or reported as unbridged', async () => {
  const deferred = [];
  const published = [];
  const scopes = {
    table: {
      owe: (target) => { deferred.push(target.id); return target.id === 'contoso_item'; },
      publish: async (target) => { published.push(target.id); return { type: 'table', id: target.id, shipped: true, publish: { kind: 'submitted' } }; },
    },
  };
  const port = createAppPublication({ appWrite: writer(), scopes });
  port.queue({ kind: 'table', id: 'contoso_item', artifact: { type: 'view', id: VIEW_ID }, reason: 'quickFind' });
  port.queue({ kind: 'table', id: 'contoso_other', artifact: { type: 'view', id: VIEW_ID }, reason: 'quickFind' });
  port.queue({ kind: 'webResource', id: VIEW_ID, reason: 'logo' });
  assert.deepEqual(deferred, ['contoso_item', 'contoso_other']);
  assert.deepEqual(port.deferred('table'), ['contoso_item'], 'the build\'s own table publication will publish it');
  assert.deepEqual(port.owed().map((entry) => `${entry.kind}:${entry.id}${entry.deferred ? ':deferred' : ''}`), ['table:contoso_item:deferred', 'table:contoso_other', `webResource:${VIEW_ID}`], 'a deferral is still owed');
  port.noteScopePublished('table', 'CONTOSO_ITEM');
  const out = await port.flush();
  assert.deepEqual(published, ['contoso_other']);
  assert.deepEqual(out.failed, []);
  assert.deepEqual(port.owed().map((entry) => entry.kind), ['webResource']);
  assert.deepEqual(port.unsettled(), [{ kind: 'webResource', id: VIEW_ID, code: 'PUBLICATION_SCOPE_UNBRIDGED', reason: `a webResource publication of '${VIEW_ID}' was queued, but this build has no way to publish it` }]);

  const broken = createAppPublication({ appWrite: writer(), scopes: { table: { owe: () => false, publish: async () => { throw Object.assign(new Error('x'), { code: 'PUBLISH_FAILED' }); } } } });
  broken.queue({ kind: 'table', id: 'contoso_item', artifact: { type: 'view', id: VIEW_ID } });
  assert.deepEqual((await broken.flush()).failed, [{ kind: 'table', id: 'contoso_item', code: 'PUBLISH_FAILED', reasons: [] }]);
  assert.equal(broken.owed().length, 1, 'still owed');
});

test('a table publish is paid only by an accepted PublishXml: a failed-by-value or unconfirmed answer stays owed and is reported failed', async () => {
  const answers = {
    contoso_refused: { type: 'table', id: 'contoso_refused', shipped: false, publish: { kind: 'failed', error: { code: 'CONNECTION_ERROR', statusCode: 403 } } },
    contoso_silent: undefined,
    contoso_unread: { type: 'table', id: 'contoso_unread', shipped: true, publish: { kind: 'unverifiable' } },
    contoso_verified: { type: 'table', id: 'contoso_verified', shipped: true, publish: { kind: 'verified' } },
  };
  const calls = [];
  const port = createAppPublication({ appWrite: writer(), scopes: { table: { owe: () => false, publish: async (target) => { calls.push(target.id); return answers[target.id]; } } } });
  for (const id of Object.keys(answers)) port.queue({ kind: 'table', id, artifact: { type: 'view', id: VIEW_ID }, reason: 'quickFind' });
  const out = await port.flush();
  assert.deepEqual(out.published, ['contoso_unread', 'contoso_verified']);
  assert.deepEqual(out.failed, [
    { kind: 'table', id: 'contoso_refused', code: 'CONNECTION_ERROR', reasons: ['quickFind'] },
    { kind: 'table', id: 'contoso_silent', code: 'PUBLICATION_UNCONFIRMED', reasons: ['quickFind'] },
  ]);
  assert.deepEqual(port.owed().map((entry) => entry.id), ['contoso_refused', 'contoso_silent'], 'a requested publication that did not happen is still owed');
  assert.ok(!JSON.stringify(out).includes('403'), 'reported by code');
  const again = await port.flush();
  assert.deepEqual(again.failed.map((row) => row.id), ['contoso_refused', 'contoso_silent']);
  assert.deepEqual(calls, Object.keys(answers), 'a refused target is not published again by the same build');
});

test('a table deferred to the build stays owed until the build reports its publication: published pays, refused fails, unreported is published at flush', async () => {
  const calls = [];
  const scopes = { table: { owe: () => true, publish: async (target) => { calls.push(target.id); return { type: 'table', id: target.id, shipped: true, publish: { kind: 'submitted' } }; } } };
  const port = createAppPublication({ appWrite: writer(), scopes });
  for (const id of ['contoso_paid', 'contoso_refused', 'contoso_unreported']) port.queue({ kind: 'table', id, reason: 'quickFind' });
  assert.deepEqual(port.deferred('table'), ['contoso_paid', 'contoso_refused', 'contoso_unreported']);
  port.noteScopePublished('table', 'contoso_paid');
  port.noteScopePublished('table', 'contoso_refused', { error: { code: 'CONNECTION_ERROR', statusCode: 403, message: 'raw text' } });
  port.noteScopePublished('table', 'contoso_never_queued');
  assert.deepEqual(port.deferred('table'), ['contoso_unreported']);
  const out = await port.flush();
  assert.deepEqual(out.published, ['contoso_unreported']);
  assert.deepEqual(out.failed, [{ kind: 'table', id: 'contoso_refused', code: 'CONNECTION_ERROR', reasons: ['quickFind'] }]);
  assert.deepEqual(calls, ['contoso_unreported'], 'the refused table is not published again: the build already made its attempt');
  assert.deepEqual(port.owed().map((entry) => entry.id), ['contoso_refused']);
  assert.ok(!JSON.stringify(out).includes('raw text'));

  port.queue({ kind: 'table', id: 'contoso_refused', reason: 'form' });
  assert.deepEqual(port.deferred('table'), ['contoso_refused'], 'queued again, it is the next publication\'s to attempt');
});

test('an exact app is proven by every publish: a later differing or unreadable read, a publish failed by value or a lost answer un-proves it; only a publish the SDK refused before sending keeps the proof', async () => {
  const FORM_A = '33333333-0000-4000-8000-000000000001';
  const FORM_B = '33333333-0000-4000-8000-000000000002';
  // `members`: what is published. `saved`: what the app holds saved, which a publish after the first is checked against before it is sent; it
  // stays the listed form here, so each case below is a change that landed after that check.
  const SAVED = '11111111-0000-4000-8000-000000000003';
  const state = { members: [FORM_A], saved: [FORM_A], status: 200 };
  const client = {
    get: async (path) => {
      if (path.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return { status: 200, body: { value: [{ appmoduleid: APP, appmoduleidunique: SAVED, componentstate: 0 }] } };
      const members = path.includes(SAVED) ? state.saved : state.members;
      if (state.status !== 200 && path.startsWith('/appmodules(')) return { status: state.status, body: null };
      if (path.startsWith(`/appmodules(${APP})`)) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      if (path.startsWith('/appmodulecomponents')) return { status: 200, body: { value: members.map((objectid) => ({ objectid, componenttype: 60 })) } };
      if (path.startsWith('/systemforms')) {
        return { status: 200, body: { value: [FORM_A, FORM_B].filter((id) => path.includes(id)).map((formid) => ({ formid, type: 2, objecttypecode: 'contoso_item', name: formid })) } };
      }
      return { status: 404, body: null };
    },
  };
  const answers = {};
  const appWrite = writer(answers);
  const port = createAppPublication({ appWrite, client });
  port.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
  await port.publishApp(APP);
  assert.deepEqual(port.unsettled(), []);
  await port.publishApp(APP);
  assert.deepEqual(port.unsettled(), [], 'a second matching publish stays proven');

  state.members = [FORM_A, FORM_B];
  await port.publishApp(APP);
  assert.equal(port.unsettled().length, 1, 'a later publish that shipped another membership is not exact');
  assert.match(port.unsettled()[0].reason, /differs/);

  state.members = [FORM_A];
  await port.publishApp(APP);
  assert.deepEqual(port.unsettled(), []);
  state.status = 500;
  await port.publishApp(APP);
  assert.match(port.unsettled()[0].reason, /unreadable/, 'a later publish that cannot be read back is unproven');

  state.status = 200;
  await port.publishApp(APP);
  assert.deepEqual(port.unsettled(), []);
  // The SDK answers a PublishXml whose answer was lost BY VALUE; the server may have run it.
  answers[APP] = { type: 'app', id: APP, shipped: false, publish: { kind: 'failed', error: { code: 'CONNECTION_ERROR' } } };
  state.members = [FORM_A, FORM_B];
  await port.publishApp(APP);
  assert.equal(port.unsettled().length, 1, 'a publish failed by value may have shipped another membership');
  assert.match(port.unsettled()[0].reason, /failed \(CONNECTION_ERROR\) and may have reached the server/);

  for (const code of ['APP_MAIN_FORM_PUBLISH_WITHHELD', 'APP_MAIN_FORM_PUBLISH_CONFLICT']) {
    delete answers[APP];
    state.members = [FORM_A];
    await port.publishApp(APP);
    assert.deepEqual(port.unsettled(), []);
    answers[APP] = { type: 'app', id: APP, shipped: false, publish: { kind: 'failed', error: { code } } };
    state.members = [FORM_A, FORM_B];
    await port.publishApp(APP);
    assert.deepEqual(port.unsettled(), [], `${code}: nothing was published, so the proof stands`);
  }

  answers[APP] = Object.assign(new Error('lost'), { code: 'ECONNRESET' });
  await assert.rejects(port.publishApp(APP), { code: 'ECONNRESET' });
  assert.equal(port.unsettled().length, 1, 'a lost answer may have shipped anything');
  assert.match(port.unsettled()[0].reason, /not answered \(ECONNRESET\)/);
});

test('an exact app is not published again once its saved Main forms left the list, or cannot be read: nothing is sent, the proof stands, and the app stays owed', async () => {
  const FORM_A = '33333333-0000-4000-8000-000000000001';
  const FORM_B = '33333333-0000-4000-8000-000000000002';
  const SAVED = '11111111-0000-4000-8000-000000000003';
  const state = { saved: [FORM_A], status: 200 };
  const reads = [];
  const client = {
    get: async (path) => {
      reads.push(path);
      if (path.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return state.status === 200 ? { status: 200, body: { value: [{ appmoduleid: APP, appmoduleidunique: SAVED, componentstate: 1 }] } } : { status: state.status, body: null };
      if (path.startsWith(`/appmodules(${APP})`)) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      const members = path.includes(SAVED) ? state.saved : [FORM_A];
      if (path.startsWith('/appmodulecomponents')) return { status: 200, body: { value: members.map((objectid) => ({ objectid, componenttype: 60 })) } };
      return { status: 200, body: { value: [FORM_A, FORM_B].filter((id) => path.includes(id)).map((formid) => ({ formid, type: 2, objecttypecode: 'contoso_item', name: formid })) } };
    },
  };
  const appWrite = writer();
  const port = createAppPublication({ appWrite, client });
  port.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
  assert.equal(await port.withheldByDrift(APP), null);
  assert.deepEqual(reads, [], 'the first publish is the SDK\'s to guard: nothing is read here');
  await port.publishApp(APP);

  for (const [change, why] of [[{ saved: [FORM_A, FORM_B] }, /no longer the listed ones: 'contoso_item' \(1 extra, 0 missing\)/], [{ saved: [] }, /\(0 extra, 1 missing\)/], [{ status: 500 }, /could not be read/]]) {
    Object.assign(state, { saved: [FORM_A], status: 200 }, change);
    const { publish } = await port.publishApp(APP);
    assert.deepEqual([publish.kind, publish.error.code], ['failed', 'APP_MAIN_FORM_PUBLISH_WITHHELD']);
    assert.match(publish.error.message, why);
    assert.equal(appWrite.calls.length, 1, 'no publish is sent');
    assert.deepEqual(port.unsettled(), [], 'what is published is still the list');
    assert.deepEqual(await port.flush(), { published: [], withheld: [{ id: APP, code: 'APP_MAIN_FORM_PUBLISH_WITHHELD', why: publish.error.why }], failed: [] });
    assert.match(publish.error.why, why);
  }
  Object.assign(state, { saved: [FORM_A], status: 200 });
  assert.deepEqual((await port.flush()).published, [APP], 'on the list again, the owed publish is sent');
  assert.equal(await port.withheldByDrift(OTHER), null, 'an app with no list is never checked');
});

// A pages-only changed-only run pushes no app, so nothing recorded its exact list, and its publish shipped a Main form another maker had only saved.
test('a run that only publishes an app with an exact list checks its saved Main forms before that publish, reads nothing before one is asked for, and holds a drifted one back', async () => {
  const [FORM_A, FORM_B] = ['33333333-0000-4000-8000-000000000001', '33333333-0000-4000-8000-000000000002'];
  const LAYER = '11111111-0000-4000-8000-000000000003';
  const run = async (saved) => {
    const reads = [];
    const client = { get: async (path) => {
      reads.push(path);
      if (path.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return { status: 200, body: { value: [{ appmoduleid: APP, appmoduleidunique: LAYER, componentstate: 1 }] } };
      if (path.startsWith(`/appmodules(${APP})`)) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      if (path.startsWith('/appmodulecomponents')) return { status: 200, body: { value: (path.includes(LAYER) ? saved : [FORM_A]).map((objectid) => ({ objectid, componenttype: 60 })) } };
      return { status: 200, body: { value: [FORM_A, FORM_B].filter((id) => path.includes(id)).map((formid) => ({ formid, type: 2, objecttypecode: 'contoso_item', name: formid })) } };
    } };
    const appWrite = writer();
    const port = createAppPublication({ appWrite, client });
    let asked = 0;
    port.expectExact(APP, { name: 'Membership', mainFormsByTable: async () => { asked += 1; return { contoso_item: [FORM_A] }; } });
    assert.deepEqual([asked, reads.length, port.holdsExact(APP)], [0, 0, true]);
    const { publish } = await port.publishApp(APP);
    return { sent: appWrite.calls.length, code: publish.error && publish.error.code, asked, unsettled: port.unsettled().length };
  };
  assert.deepEqual(await run([FORM_A]), { sent: 1, code: undefined, asked: 1, unsettled: 0 });
  assert.deepEqual(await run([FORM_A, FORM_B]), { sent: 0, code: 'APP_MAIN_FORM_PUBLISH_WITHHELD', asked: 1, unsettled: 0 });
});

test('a form of the app that was never published does not hold a healthy exact app back: its saved forms are looked up where they are saved', async () => {
  const FORM_A = '33333333-0000-4000-8000-000000000001';
  const QUICK = '33333333-0000-4000-8000-000000000009';
  const SAVED = '11111111-0000-4000-8000-000000000003';
  const FORMS = { [FORM_A]: 2, [QUICK]: 7 }; // Main, and a Quick Create saved as a draft
  let reads = [];
  const client = {
    get: async (path) => {
      reads.push(path);
      const rows = (value) => ({ status: 200, body: { value } });
      if (path.startsWith('/appmodules/')) return rows([{ appmoduleid: APP, appmoduleidunique: SAVED, componentstate: 1 }]);
      if (path.startsWith('/appmodules(')) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      if (path.startsWith('/appmodulecomponents')) return rows((path.includes(SAVED) ? [FORM_A, QUICK] : [FORM_A]).map((objectid) => ({ objectid, componenttype: 60 })));
      // A plain read of the forms answers the published ones only.
      const seen = path.startsWith('/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') ? [FORM_A, QUICK] : [FORM_A];
      return rows(seen.filter((id) => path.includes(id)).map((formid) => ({ formid, type: FORMS[formid], objecttypecode: 'contoso_item', name: formid })));
    },
  };
  const appWrite = writer();
  const port = createAppPublication({ appWrite, client });
  port.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
  await port.publishApp(APP);
  const first = reads.length;
  reads = [];
  assert.equal((await port.publishApp(APP)).publish.kind, 'submitted');
  assert.equal(appWrite.calls.length, 2, 'the second publish is sent too');
  assert.deepEqual(port.unsettled(), []);
  assert.deepEqual(reads.slice(0, reads.length - first).map((path) => path.replace(/\?.*$/, '')), ['/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', '/appmodulecomponents',
    '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'], 'what the check adds to a later publish');
});

test('noteAppPublication: an app publish the build made itself is judged by its answer: published pays and proves, a refusal before sending keeps the proof, anything else un-proves', async () => {
  const FORM_A = '33333333-0000-4000-8000-000000000001';
  const FORM_B = '33333333-0000-4000-8000-000000000002';
  const state = { members: [FORM_A] };
  const client = {
    get: async (path) => {
      if (path.startsWith(`/appmodules(${APP})`)) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      if (path.startsWith('/appmodulecomponents')) return { status: 200, body: { value: state.members.map((objectid) => ({ objectid, componenttype: 60 })) } };
      if (path.startsWith('/systemforms')) {
        return { status: 200, body: { value: state.members.filter((id) => path.includes(id)).map((formid) => ({ formid, type: 2, objecttypecode: 'contoso_item', name: formid })) } };
      }
      return { status: 404, body: null };
    },
  };
  const appWrite = writer();
  const port = createAppPublication({ appWrite, client });
  port.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
  port.queue({ kind: 'app', id: APP, reason: 'pages' });
  assert.deepEqual(await port.noteAppPublication(APP, { answer: { type: 'app', id: APP, shipped: true, publish: { kind: 'verified' } } }), { accepted: true });
  assert.deepEqual(port.owed(), [], 'the build\'s publish paid the queued work');
  assert.deepEqual(port.unsettled(), []);

  for (const code of ['APP_MAIN_FORM_PUBLISH_WITHHELD', 'APP_MAIN_FORM_PUBLISH_CONFLICT']) {
    port.queue({ kind: 'app', id: APP, reason: 'pages' });
    state.members = [FORM_A, FORM_B];
    assert.deepEqual(await port.noteAppPublication(APP, { answer: { publish: { kind: 'failed', error: { code } } } }), { accepted: false, code });
    assert.deepEqual(port.unsettled(), [], `${code}: nothing was published`);
    assert.equal(port.owed().length, 1, 'still owed');
    state.members = [FORM_A];
  }

  const lost = Object.assign(new Error('lost'), { code: 'ECONNRESET' });
  for (const [outcome, code, reason] of [
    [{ answer: { publish: { kind: 'failed', error: { code: 'CONNECTION_ERROR', statusCode: 504, message: 'raw text' } } } }, 'CONNECTION_ERROR', /failed \(CONNECTION_ERROR\) and may have reached the server/],
    [{ answer: { publish: { kind: 'failed' } } }, 'APP_PUBLISH_FAILED', /failed \(APP_PUBLISH_FAILED\)/],
    [{ answer: undefined }, 'PUBLICATION_UNCONFIRMED', /not confirmed/],
    [{ answer: { publish: { kind: 'notRequested' } } }, 'PUBLICATION_UNCONFIRMED', /not confirmed/],
    [{ error: lost }, 'ECONNRESET', /not answered \(ECONNRESET\)/],
  ]) {
    await port.noteAppPublication(APP, { answer: { publish: { kind: 'submitted' } } });
    assert.deepEqual(port.unsettled(), []);
    port.queue({ kind: 'app', id: APP, reason: 'pages' });
    assert.deepEqual(await port.noteAppPublication(APP, outcome), { accepted: false, code });
    assert.equal(port.unsettled().length, 1, code);
    assert.match(port.unsettled()[0].reason, reason);
    assert.ok(!port.unsettled()[0].reason.includes('raw text'), 'named by code');
    assert.equal(port.owed().length, 1, 'still owed');
  }
  assert.deepEqual(appWrite.calls, [], 'noting a publish publishes nothing');
  assert.equal(port.notePublished, undefined, 'no way to note an app published without its answer');

  const plain = createAppPublication({ appWrite: writer() });
  plain.queue({ kind: 'app', id: OTHER });
  assert.deepEqual(await plain.noteAppPublication(OTHER, { answer: undefined }), { accepted: false, code: 'PUBLICATION_UNCONFIRMED' });
  assert.equal(plain.owed().length, 1);
  assert.deepEqual(await plain.noteAppPublication(`{${OTHER.toUpperCase()}}`, { answer: { publish: { kind: 'unverifiable' } } }), { accepted: true });
  assert.deepEqual(plain.owed(), []);
  assert.deepEqual(plain.unsettled(), []);
});

test('the published-layer proof reads strictly: a component row it cannot place makes the proof unreadable, never a match', async () => {
  const FORM_A = '33333333-0000-4000-8000-000000000001';
  const client = {
    get: async (path) => {
      if (path.startsWith(`/appmodules(${APP})`)) return { status: 200, body: { appmoduleidunique: '11111111-0000-4000-8000-000000000002' } };
      if (path.startsWith('/appmodulecomponents')) return { status: 200, body: { value: [{ objectid: FORM_A, componenttype: 60 }, { objectid: '33333333-0000-4000-8000-000000000002', componenttype: 'sixty' }] } };
      if (path.startsWith('/systemforms')) return { status: 200, body: { value: [{ formid: FORM_A, type: 2, objecttypecode: 'contoso_item', name: 'A' }] } };
      return { status: 404, body: null };
    },
  };
  const port = createAppPublication({ appWrite: writer(), client });
  port.recordExact(APP, exactPush('notRead'), { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
  await port.publishApp(APP);
  assert.equal(port.unsettled().length, 1);
  assert.match(port.unsettled()[0].reason, /unreadable \(.*cannot place/);
});
