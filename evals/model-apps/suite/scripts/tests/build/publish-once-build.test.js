'use strict'; // @test area=build layer=root kind=behaviour
// A publish is sent once in one build, teardown or app create. A PublishXml whose answer was lost, cut, or left open by a status that
// does not prove nothing was applied is never sent again - not by the HTTP client, not by a fallback to one publish per target, not by
// the cleanup of a stopped build and not by another attempt of the whole build. Where a read can show the intended published state (a
// view the teardown reset, read on both layers by its content), it settles the publish; where none can (a table's publish also ships its
// labels and charts, an app's its navigation), the scope is left owed: the run stops with `publish-owed`, names it and is never re-run.
//
// What still takes its existing path, as controls: an answer that proves nothing was applied (a SQL deadlock victim, which the plugin's
// own HTTP client re-sends within its bound, and the SDK reports without a re-send), and a healthy build or teardown.
//
// Over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake of helpers/fake-lifecycle-org.js. The faults sit at the
// fake's socket: what reached the wire is recorded there, whatever a layer above made of the answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { createApp } = require('../../../../../../plugins/model-apps/scripts/apps.js');
const { DEADLOCK_RESENDS } = require('../../../../../../plugins/model-apps/engine/transport/http-client.js');
const { createMakerSdk: createVendoredMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const { PUBLISH, answer, UNAVAILABLE, DEADLOCK, LOCKED, cut, PROTECTED, QUOTES_DEADLOCK, environment, publishesSince, sendsInARow, scopes, build, ORDER, SHAPES, assertOwedStop } = require('../helpers/publish-once-env.js');
const { LOCK_ADVICE, LOCK_VARIANTS, DEADLOCK_VARIANTS, NOT_DEADLOCK, observedProtection, FIXED_NOW, VALID_DELAYS, INVALID_DELAYS } = require('../helpers/observed-publish-answers.js');

for (const [which, label, fault] of [
  ['envelope', 'an envelope whose answer is cut after the service applied part of it', {
    // The service applies the tables' part of the envelope, then the connection drops before its answer.
    answer: async (req, sent, forward) => {
      const part = sent.xml.replace(/<appmodules>.*<\/appmodules>/, '');
      await forward({ ...req, body: JSON.stringify({ ParameterXml: part }) });
      throw cut();
    },
  }],
  ['envelope', 'an envelope the customization lock refused, with a positive Retry-After', { answer: async () => LOCKED() }],
  ['plainTables', 'the publish of the tables before the app, its answer cut after it was applied', {
    answer: async (req, sent, forward) => { await forward(req); throw cut(); },
  }],
  ['plainTables', 'the publish of the tables before the app, answered 503', { answer: async () => UNAVAILABLE() }],
  ['pinnedApp', 'the app\u2019s publish after its tables are pinned, answered 503', { answer: async () => UNAVAILABLE() }],
  ...['plainTables', 'pinnedApp'].flatMap((which) => [
    [which, `the ${which === 'plainTables' ? 'publish of the tables before the app' : 'app\u2019s publish after its tables are pinned'}, refused by service protection with no Retry-After`, { answer: async () => PROTECTED() }],
    [which, `the ${which === 'plainTables' ? 'publish of the tables before the app' : 'app\u2019s publish after its tables are pinned'}, refused by service protection with a Retry-After of 0`, { answer: async () => PROTECTED('0') }],
    [which, `the ${which === 'plainTables' ? 'publish of the tables before the app' : 'app\u2019s publish after its tables are pinned'}, answered 500 with words that only quote the deadlock number`, { answer: async () => QUOTES_DEADLOCK() }],
  ]),
  ['sdkApp', 'the app\u2019s publish through the SDK, answered 503', { answer: async () => UNAVAILABLE() }],
  // A success status over an OData error says both, so the SDK's own publish of either kind is as open as one that got no answer.
  ...[['sdkApp', 'the app\u2019s publish through the SDK'], ['envelope', 'the envelope of the tables and the app']].map(([which, label]) => [which, `${label}, answered HTTP 200 with an error in its body`, {
    answer: async () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80040216","message":"An unexpected error occurred."}}' }),
  }]),
]) {
  test(`build: ${label} stops owed - one send, no fallback, no cleanup publish, no re-run`, async () => {
    const env = environment();
    const mark = env.arm({ at: ORDER[which], ...fault });
    const run = await build(env);
    assertOwedStop(run, env, mark, which);
  });
}

// A publish the customization lock refused stops owed as any other left open, and the stop says the lock refused it and gives the lock's
// advice, whichever route sent it (every form of the lock's answer: publish-answer-shapes.test.js).
for (const which of ['plainTables', 'pinnedApp', 'sdkApp', 'envelope']) {
  test(`build: the ${which} publish refused by the customization lock stops owed and names the lock`, async () => {
    const env = environment();
    const mark = env.arm({ at: ORDER[which], answer: async () => LOCKED() });
    const run = await build(env);
    assertOwedStop(run, env, mark, which);
    assert.match(run.halt.message, /was refused by the customization lock \(HTTP 429\)/);
    assert.ok(run.halt.message.includes(LOCK_ADVICE), run.halt.message);
  });
}

test('build: a healthy build sends each publish once, in the order the cases above name', async () => {
  const env = environment();
  const mark = env.arm();
  const run = await build(env);
  assert.equal(run.halt, null, run.halt && run.halt.message);
  assert.equal(run.out.result.ok, true);
  const sent = publishesSince(env, mark).map((r) => scopes(r.xml));
  assert.equal(sent.length, 12, sent.join(' | '));
  for (const [which, at] of Object.entries(ORDER)) assert.match(sent[at], SHAPES[which], which);
  assert.deepEqual(run.waits, []);
});

// The plugin's own HTTP client re-sends a publish answered as a deadlock victim, the plugin's own and the SDK's, within its bound, and
// nothing else does: the build goes on.
for (const [which, every, sends, label] of [
  ['plainTables', false, 2, 'the publish of the tables before the app, a deadlock victim once, is re-sent once and the build goes on'],
  ['plainTables', true, 1 + DEADLOCK_RESENDS, 'the publish of the tables before the app, a deadlock victim every time, is sent within the client\u2019s bound and the build goes on'],
  ['pinnedApp', false, 2, 'the app\u2019s publish after its tables are pinned, a deadlock victim once, is re-sent once and the build goes on'],
  ['sdkApp', false, 2, 'the app\u2019s publish through the SDK, a deadlock victim once, is re-sent once and the build goes on'],
  ['sdkApp', true, 1 + DEADLOCK_RESENDS, 'the app\u2019s publish through the SDK, a deadlock victim every time, is sent within the client\u2019s bound and the build goes on'],
]) {
  test(`build control: ${label}`, async () => {
    const env = environment();
    const mark = env.arm({ at: ORDER[which], every, answer: async () => DEADLOCK() });
    const run = await build(env);
    const sent = publishesSince(env, mark);
    const body = sent[ORDER[which]].xml;
    assert.match(scopes(body), SHAPES[which]);
    assert.equal(sendsInARow(sent, ORDER[which]), sends, sent.map((r) => scopes(r.xml)).join(' | '));
    assert.deepEqual(run.waits, []);
    assert.equal(run.halt, null, run.halt && run.halt.message);
    assert.equal(run.out.result.ok, true);
  });
}

// A service protection refusal that asks for a positive wait proves the publish was not started: the client waits and sends it again, and
// the build goes on.
for (const which of ['plainTables', 'pinnedApp']) {
  test(`build control: the ${which} publish refused by service protection with a positive Retry-After is sent again once and the build goes on`, async () => {
    const env = environment();
    const mark = env.arm({ at: ORDER[which], answer: async () => PROTECTED('1') });
    const run = await build(env);
    const sent = publishesSince(env, mark);
    assert.match(scopes(sent[ORDER[which]].xml), SHAPES[which]);
    assert.equal(sendsInARow(sent, ORDER[which]), 2, sent.map((r) => scopes(r.xml)).join(' | '));
    assert.equal(run.halt, null, run.halt && run.halt.message);
    assert.equal(run.out.result.ok, true);
  });
}

for (const [every, sends, label] of [
  [false, 2, 'once is re-sent whole'],
  [true, 1 + DEADLOCK_RESENDS, 'every time may be sent again, so each of its targets is published on its own'],
]) {
  test(`build control: an envelope answered as a deadlock victim ${label}`, async () => {
    const env = environment();
    const mark = env.arm({ at: ORDER.envelope, every, answer: async () => DEADLOCK() });
    const run = await build(env);
    const after = publishesSince(env, mark).slice(ORDER.envelope).map((r) => scopes(r.xml));
    for (const xml of after.slice(0, sends)) assert.match(xml, SHAPES.envelope);
    assert.deepEqual(after.slice(sends), every ? [...RESET_TABLES, '<appmodules><appmodule>G</appmodule></appmodules>'] : []);
    assert.equal(run.halt, null, run.halt && run.halt.message);
    assert.equal(run.out.result.ok, true);
  });
}

const ENVELOPE_ANSWERS = [
  ['403', true, async () => answer(403, '0x80040220', 'Access denied.')],
  ['404', true, async () => answer(404, '0x80040217', 'Does Not Exist')],
  ['lost answer', false, async (req, _sent, forward) => { await forward(req); throw cut(); }],
  ['customization lock', false, async () => LOCKED()],
  ['503', false, async () => UNAVAILABLE()],
];

test('build: a two-target envelope falls back only after a definite refusal', async (t) => {
  const { schemaVersion, solution, app } = kitchenSinkSpec();
  const spec = {
    schemaVersion, solution, app,
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } }],
    forms: [{ entity: 'contoso_project', name: 'Project', layout: 'auto' }],
    views: [{ entity: 'contoso_project', name: 'Open Projects', columns: ['contoso_name'] }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
  };
  for (const [label, refused, response] of ENVELOPE_ANSWERS) await t.test(label, async () => {
    const env = environment();
    const mark = env.arm({ at: 4, answer: async (req, sent, forward) => {
      // A missing app can be refused after the table went live. The plugin still uses its existing fallback.
      if (label === '404') {
        const tables = sent.xml.replace(/<appmodules>.*<\/appmodules>/, '');
        await forward({ ...req, body: JSON.stringify({ ParameterXml: tables }) });
      }
      return response(req, sent, forward);
    } });
    let result;
    let halt;
    try { ({ result } = await env.harness.build(spec, { sampleData: false, verify: false })); } catch (error) { halt = error; }
    const sent = publishesSince(env, mark);
    assert.equal(sent.findIndex((request) => request.faulted), 4);
    const [envelope, ...later] = sent.slice(4);
    assert.match(scopes(envelope.xml), /^<entities><entity>contoso_project<\/entity><\/entities><appmodules><appmodule>G<\/appmodule><\/appmodules>$/);
    const [table, appScope] = envelope.xml.match(/<entities>.*?<\/entities>|<appmodules>.*?<\/appmodules>/g);
    assert.deepEqual(later.map(({ xml }) => xml), refused ? [table, appScope].map((xml) => `<importexportxml>${xml}</importexportxml>`) : []);
    if (refused) {
      assert.ifError(halt);
      assert.equal(result.ok, true, JSON.stringify(result));
    } else {
      assert.equal(halt?.code, 'publish-owed', halt?.message);
      assert.equal(halt.retry, 'never');
    }
  });
});

// app.create (scripts/apps.js createApp) publishes the app it made through the SDK when asked: one PublishXml whatever its answer, but for a deadlock victim's. A
// failed publish fails the create, which reads back what it left: an app whose publish the service applied before the answer was lost
// reads published. One whose answer leaves open whether it was applied - a 5xx, a cut answer, the customization lock - is owed: the
// create says so with `publish-owed` and that it was not sent again.
const PAGE = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const contradictoryPublish = () => answer(200, '0x80040216', 'An unexpected error occurred.');
test('app create: a publish answered with an error under HTTP 200 stops owed and is never repeated', async () => {
  const { made, sent } = await createPublished(contradictoryPublish);
  assert.equal(sent.length, 1);
  assert.equal(made.ok, false);
  assert.equal(made.code, 'publish-owed', made.error);
  assert.match(made.error, /it was not sent again/);
});
for (const [label, fault, published] of [
  ['answered 503', async () => UNAVAILABLE(), false],
  ['answered 500', async () => answer(500, '0x80040216', 'An unexpected error occurred.'), false],
  ['answered 502', async () => answer(502, '0x80040216', 'Bad gateway.'), false],
  ['its answer cut after it was applied', async (req, sent, forward) => { await forward(req); throw cut(); }, true],
  ['refused by the customization lock', async () => LOCKED(), false],
]) {
  test(`app create --publish: a publish ${label} is sent once, and the create says what it left and that the publish is owed`, async () => {
    const env = environment();
    env.org.pageServer.seedPage(PAGE, { name: 'Overview' });
    env.org.pageServer.publishProject(env.org.pageServer.state, PAGE);
    const mark = env.arm({ at: 0, answer: fault });
    const made = await createApp({ env: env.org.origin, name: 'Account Metrics', solution: 'Default', pageIds: [PAGE], uniqueName: 'contoso_accountmetrics', publish: true }, env.harness.client);
    const sent = publishesSince(env, mark);
    assert.equal(sent.length, 1, sent.map((r) => scopes(r.xml)).join(' | '));
    assert.equal(made.ok, false, JSON.stringify(made));
    assert.equal(made.published === true, published, `the create reads the app ${published ? '' : 'not '}published: ${JSON.stringify(made).slice(0, 400)}`);
    assert.equal(made.code, 'publish-owed', made.error);
    assert.match(made.error, /it was not sent again/);
    // What to do next is what the read-back shows: an app that reads published with nothing pending is not to be published again.
    assert.equal(made.unpublishedChanges, !published, JSON.stringify(made).slice(0, 400));
    assert.equal(/there is nothing left to publish/.test(made.error), published, made.error);
    assert.equal(/then publish (?:it|them)/.test(made.error), !published, made.error);
    // The failure is said by its status and code, never the service's own text.
    assert.match(made.error, /sent and failed \(PublishXml (?:answered HTTP \d{3}, Dataverse error 0x[0-9a-f]{8}|got no usable answer \(ECONNRESET\))/);
    assert.doesNotMatch(made.error, /An unexpected error occurred|Bad gateway|Cannot start another/);
    if (label === 'refused by the customization lock') assert.ok(made.error.includes(LOCK_ADVICE), made.error);
  });
}

// The run after the one that made the app finds it there, and one without prompts refuses to update an existing app: a stop that says to run again names what
// that takes. One text, whichever publish is owed; not when the app was there before, nor when none was made yet.
test('build: a stop on an owed publish after this run created the app names what the next run without prompts needs, and that run then finishes', async () => {
  const NEEDS = /This build created the app, so the next run updates an app that exists: a run without prompts \(--non-interactive\) refuses that unless it is given --allow-destructive\..* the next run can ask for approval of that access, and then lists the --authorize keys\. It does not ask for a persona.s access to a table this build made, unless somebody else has added rows to it since\.$/;
  const stopAt = async (env, which) => { env.arm({ at: which, answer: async () => UNAVAILABLE() }); const { halt } = await build(env); assert.equal(halt && halt.code, 'publish-owed', halt && halt.message); return halt.message; };
  assert.doesNotMatch(await stopAt(environment(), ORDER.plainTables), NEEDS, 'before the app was made');
  const env = environment();
  assert.match(await stopAt(env, ORDER.pinnedApp), NEEDS);
  assert.match(await stopAt(environment(), ORDER.envelope), NEEDS);
  // The same command without prompts is refused as the stop said, and finishes with what it named: the flag, and the keys of the roles' access.
  env.arm();
  const unattended = { nonInteractive: true, authorize: KITCHEN_SINK_GRANT_KEYS };
  assert.equal((await build(env, { nonInteractive: true })).out.result.code, 'ROLE_GRANT_UNAUTHORIZED');
  const refused = await build(env, unattended);
  assert.equal(refused.out.result.ok, false);
  assert.match(refused.out.result.errors.join(' '), /refusing to overwrite an existing app\. Re-run with --allow-destructive/);
  const done = await build(env, { ...unattended, allowDestructive: true });
  assert.equal(done.halt, null, done.halt && done.halt.message);
  assert.equal(done.out.result.ok, true);
  // An app an earlier run made is not this run's: a rebuild stopped at its last publish, the envelope of its tables and the app.
  const mark = env.arm();
  assert.equal((await build(env)).halt, null);
  const last = publishesSince(env, mark).length - 1;
  assert.match(scopes(publishesSince(env, mark)[last].xml), /<appmodule>/);
  assert.doesNotMatch(await stopAt(env, last), NEEDS);
});

// What the create says of a lost publish is its status and code, whatever words the service answered with, and an app that is not there when it is read
// back is not said to be saved.
test('app create --publish: a publish the lock refused is said without the service\u2019s words, and an app that is gone when it is read back is not said to be saved', async () => {
  const make = async (fault) => {
    const env = environment();
    env.org.pageServer.seedPage(PAGE, { name: 'Overview' });
    env.org.pageServer.publishProject(env.org.pageServer.state, PAGE);
    const { client } = env.harness;
    let gone = false;
    const get = async (url, options) => (gone && /\/(appmodules|sitemaps)\b/.test(url) ? { status: 200, headers: {}, body: { value: [] } } : client.get(url, options));
    env.arm({ at: 0, answer: async () => { gone = fault.gone; return fault.answer(); } });
    return createApp({ env: env.org.origin, name: 'Account Metrics', solution: 'Default', pageIds: [PAGE], uniqueName: 'contoso_accountmetrics', publish: true }, new Proxy(client, { get: (t, k) => (k === 'get' ? get : Reflect.get(t, k, t)) }));
  };
  const locked = await make({ gone: false, answer: () => answer(429, '0x80071151', 'Cannot start the requested operation [Publish] because there is another [PrivateProject] running at this moment.') });
  assert.equal(locked.code, 'publish-owed', locked.error);
  assert.match(locked.error, /HTTP 429, Dataverse error 0x80071151 \(the customization lock was held: HTTP 429 0x80071151; another customization was running\)/);
  assert.doesNotMatch(locked.error, /PrivateProject/);
  const absent = await make({ gone: true, answer: UNAVAILABLE });
  assert.deepEqual([absent.code, absent.written, absent.left.app], ['publish-owed', false, false], JSON.stringify(absent));
  assert.doesNotMatch(absent.error, /The app is saved/);
  assert.match(absent.error, /The app was not found when it was read back/);
});

// Every form of the lock's answer, of the deadlock victim's and of words that only look like it, met by `app create --publish`. The lock's is
// sent once and owed with its advice; the victim is sent again, and one that never clears keeps the SDK's own code; the rest is sent once and owed.
async function createPublished(fault, clientDeps = null, every = false) {
  const env = environment(clientDeps ? { observer: { clientDeps } } : {});
  env.org.pageServer.seedPage(PAGE, { name: 'Overview' });
  env.org.pageServer.publishProject(env.org.pageServer.state, PAGE);
  const mark = env.arm({ at: 0, every, answer: async () => fault() });
  const made = await createApp({ env: env.org.origin, name: 'Account Metrics', solution: 'Default', pageIds: [PAGE], uniqueName: 'contoso_accountmetrics', publish: true }, env.harness.client);
  return { made, sent: publishesSince(env, mark) };
}
for (const [kind, variants, owed] of [['customization lock', LOCK_VARIANTS, 'lock'], ['not a deadlock victim', NOT_DEADLOCK, 'owed']]) {
  for (const [label, fault] of Object.entries(variants)) {
    test(`app create --publish, ${kind} (${label}): the publish is sent once and is owed`, async () => {
      const { made, sent } = await createPublished(fault);
      assert.equal(sent.length, 1, sent.map((r) => scopes(r.xml)).join(' | '));
      assert.equal(made.ok, false, JSON.stringify(made));
      assert.equal(made.code, 'publish-owed', made.error);
      assert.match(made.error, /it was not sent again/);
      assert.equal(made.error.includes(LOCK_ADVICE), owed === 'lock', made.error);
    });
  }
}
for (const [label, fault] of Object.entries(DEADLOCK_VARIANTS)) {
  test(`app create --publish, deadlock victim (${label}): the publish is sent again and the app is published`, async () => {
    const { made, sent } = await createPublished(fault);
    assert.equal(sent.length, 2, sent.map((r) => scopes(r.xml)).join(' | '));
    assert.deepEqual([made.ok, made.published], [true, true], JSON.stringify(made));
  });
}
test('app create --publish, deadlock victim every time: the publish is sent within the client\u2019s bound, and the create keeps the SDK\u2019s own code and says what it left', async () => {
  const { made, sent } = await createPublished(DEADLOCK, null, true);
  assert.equal(sent.length, 1 + DEADLOCK_RESENDS);
  assert.deepEqual([made.ok, made.published === true], [false, false], JSON.stringify(made));
  assert.notEqual(made.code, 'publish-owed', made.error);
});

// TEARDOWN. A build, then the teardown of the same spec: it resets the default views of the tables it keeps, deletes what it made, and
// publishes the reset in ONE envelope. A reset publish whose answer is lost is settled by reading every view the reset saved on that table,
// on both layers, by its content; when one does not read published as saved, or cannot be read, the run stops at that table before any
// relationship is deleted, and the publish is not sent again.
const RELATIONSHIP_DELETE = (r) => r.method === 'DELETE' && /^\/RelationshipDefinitions\(/.test(r.where);
// The published layer of a view: its row read without RetrieveUnpublished. The saved layer is the same row through RetrieveUnpublished.
const PUBLISHED_VIEW = /^\/savedqueries\(([0-9a-f-]{36})\)\?\$select=savedqueryid,name,description,fetchxml,layoutxml$/;
const SAVED_VIEW = /^\/savedqueries\(([0-9a-f-]{36})\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=savedqueryid,name,description,fetchxml,layoutxml$/;
// An older published layer of the view named `name`: the same row, the same id, a column the saved layer no longer has. `layers`: the
// reads answered so - by default the published one only.
const olderPublished = (name, layers = [PUBLISHED_VIEW]) => async (where, req, forward) => {
  if (!layers.some((layer) => layer.test(where))) return null;
  const res = await forward(req);
  const row = JSON.parse(res.body);
  if (row.name !== name) return res;
  row.fetchxml = row.fetchxml.replace('</entity>', '<attribute name="createdon" /></entity>');
  // The body changes length, so the fake's own length header goes with it.
  const headers = Object.fromEntries(Object.entries(res.headers || {}).filter(([k]) => k.toLowerCase() !== 'content-length'));
  return { ...res, headers, body: JSON.stringify(row) };
};
const failedRead = (name, ids) => async (where) => {
  const m = PUBLISHED_VIEW.exec(where);
  return m && ids.get(m[1]) === name ? answer(500, '0x80040216', 'An unexpected error occurred.') : null;
};

// A teardown SDK whose reset envelope answer is replaced, once the real one came back, by `reshape(results)`: what a layer below the run
// may hand it - an answer short of a target, or one whose entries do not stand where their targets do. Only the teardown's is reshaped.
function reshapedEnvelope(reshape) {
  const state = { on: false };
  const createMakerSdk = (options) => {
    const sdk = createVendoredMakerSdk(options);
    const real = sdk.publishArtifacts;
    sdk.publishArtifacts = async (...args) => { const results = await real(...args); return state.on ? reshape(results) : results; };
    return sdk;
  };
  return { state, createMakerSdk };
}
const SUBMITTED = (entry) => ({ ...entry, shipped: true, publish: { kind: 'submitted' } });

// `reads(ids)`: the reads to replace once the reset publish was sent, given the views' names by id. `clientDeps`: more of the client's own.
async function builtThenTornDown(fault, reads = () => null, reshaped = null, clientDeps = null) {
  const env = environment({ ...(reshaped ? { createMakerSdk: reshaped.createMakerSdk } : {}), ...(clientDeps ? { observer: { clientDeps } } : {}) });
  const built = await build(env);
  assert.equal(built.halt, null, built.halt && built.halt.message);
  if (reshaped) reshaped.state.on = true;
  const ids = new Map(env.org.find('savedqueries', () => true).map((row) => [row.savedqueryid, row.name]));
  const mark = env.arm(fault, reads(ids));
  const torn = await env.harness.teardown(kitchenSinkSpec());
  return { env, mark, torn, after: env.wire.slice(mark) };
}
const envelopeOf = (after) => after.filter((r) => r.xml !== undefined);
const LOST = { at: 0, answer: async (req, sent, forward) => { await forward(req); throw cut(); } };
const REFUSED = { at: 0, answer: async () => UNAVAILABLE() };

function assertTeardownStopped(t, table, why) {
  const sent = envelopeOf(t.after);
  assert.equal(sent.length, 1, `the reset publish is sent once: ${sent.map((r) => scopes(r.xml)).join(' | ')}`);
  assert.match(scopes(sent[0].xml), /^<entities>(<entity>contoso_[a-z]+<\/entity>)+<\/entities>$/);
  const publishAt = t.after.indexOf(sent[0]);
  assert.deepEqual(t.after.slice(publishAt).filter(RELATIONSHIP_DELETE).map((r) => r.where), [], 'no relationship is deleted after the stop');
  assert.notEqual(t.torn.result.ok, true, 'the teardown does not answer ok');
  const text = JSON.stringify(t.torn.result);
  assert.match(text, /publish-unproven/, text.slice(0, 600));
  assert.match(text, new RegExp(`default-view reset for ${table}: its publish was sent and [^"]*${why}`));
}

test('teardown: a reset publish whose answer is cut after it was applied is settled by reading its views, and is not sent again', async () => {
  const t = await builtThenTornDown(LOST);
  const sent = envelopeOf(t.after);
  assert.equal(sent.length, 1, sent.map((r) => scopes(r.xml)).join(' | '));
  assert.equal(t.torn.result.ok, true, JSON.stringify(t.torn.result).slice(0, 600));
  const publishAt = t.after.indexOf(sent[0]);
  const readBack = t.after.slice(publishAt).filter((r) => r.method === 'GET' && PUBLISHED_VIEW.test(r.where));
  assert.ok(readBack.length >= 2, 'the views the reset saved are read on their published layer');
  assert.ok(t.after.slice(publishAt).some(RELATIONSHIP_DELETE), 'the teardown went on to delete its relationships');
});

test('teardown: a reset publish answered 503 whose view reads an OLDER published layer under the same id stops owed - not settled by the id', async () => {
  const t = await builtThenTornDown(REFUSED, () => olderPublished('Active Projects'));
  assertTeardownStopped(t, 'contoso_project', 'does not read published as saved');
});

test('teardown: a reset publish answered with an error under HTTP 200 stops owed without deleting a relationship', async () => {
  const t = await builtThenTornDown({ at: 0, answer: contradictoryPublish }, () => olderPublished('Active Projects'));
  assertTeardownStopped(t, 'contoso_project', 'does not read published as saved');
  assert.equal(t.torn.result.code, 'publish-owed');
});

test('teardown: every view of the table is read - the first reads published as saved, the second an older layer: the table stays owed', async () => {
  const t = await builtThenTornDown(REFUSED, () => olderPublished('Inactive Projects'));
  assertTeardownStopped(t, 'contoso_project', 'does not read published as saved');
  const publishAt = t.after.findIndex((r) => r.xml !== undefined);
  const published = t.after.slice(publishAt).filter((r) => r.method === 'GET' && PUBLISHED_VIEW.test(r.where)).length;
  assert.ok(published >= 2, 'both views of the table are read before the stop');
});

// The envelope's answer is trusted only whole: one entry per target, each naming its own. A short answer, or one whose entries stand in
// another order, proves nothing of any target, so every table is read - none is taken as published by its place in the answer.
test('teardown: a reset envelope answered for its first table only is not trusted by position - every table is read, and an older one stops the run', async () => {
  const t = await builtThenTornDown(REFUSED, () => olderPublished('Active Projects'), reshapedEnvelope((results) => [SUBMITTED(results[0])]));
  assertTeardownStopped(t, 'contoso_project', 'does not read published as saved');
});

// What the SDK answers for a publish it sent and got no usable answer to. It is not a refusal, and it is not a publish: the table's views are read.
const UNACCOUNTED = (entry) => ({ ...entry, shipped: false, publish: { kind: 'unknown', error: new Error('the answer was lost') } });
test('teardown: a reset envelope answered `unknown` is no publish - with an older published layer the run stops before any relationship delete', async () => {
  const t = await builtThenTornDown(REFUSED, () => olderPublished('Active Projects'), reshapedEnvelope((results) => results.map(UNACCOUNTED)));
  assertTeardownStopped(t, 'contoso_project', 'does not read published as saved');
});
test('teardown: a reset envelope answered `unknown` that was applied is settled by reading its views, and is not sent again', async () => {
  const t = await builtThenTornDown(null, () => null, reshapedEnvelope((results) => results.map(UNACCOUNTED)));
  assert.equal(envelopeOf(t.after).length, 1);
  assert.equal(t.torn.result.ok, true, JSON.stringify(t.torn.result).slice(0, 600));
  const publishAt = t.after.findIndex((r) => r.xml !== undefined);
  assert.ok(t.after.slice(publishAt).some((r) => r.method === 'GET' && PUBLISHED_VIEW.test(r.where)), 'the views are read on their published layer');
  assert.ok(t.after.slice(publishAt).some(RELATIONSHIP_DELETE), 'and the teardown goes on');
});

test('teardown: a reset envelope whose answers stand in another order than its targets is not trusted by position', async () => {
  const t = await builtThenTornDown(REFUSED, () => olderPublished('Active Task Items'), reshapedEnvelope((results) => [results[1], SUBMITTED(results[0])]));
  assertTeardownStopped(t, 'contoso_task', 'does not read published as saved');
});

// Both layers read the same, but not what the reset saved: the reset's write was overtaken, or the read is of another state. Equal
// layers do not settle the publish; only both layers reading the reset's own definition does.
test('teardown: a reset publish answered 503 whose view reads the SAME older definition on both layers stops owed - not settled by equal layers', async () => {
  const t = await builtThenTornDown(REFUSED, () => olderPublished('Active Projects', [SAVED_VIEW, PUBLISHED_VIEW]));
  assertTeardownStopped(t, 'contoso_project', 'does not read as the reset saved it');
});

test('teardown: a reset publish answered 503 whose view cannot be read stops owed, naming the read', async () => {
  const t = await builtThenTornDown(REFUSED, (ids) => failedRead('Active Task Items', ids));
  assertTeardownStopped(t, 'contoso_task', 'could not be read');
});

// The reset envelope met by every form of the lock's answer: sent once, and nothing read can settle it - the publish the lock refused may
// still run once the lock ends - so no view is read back, nothing is published per table and no relationship is deleted; the run stops
// with the lock's advice.
for (const [label, fault] of Object.entries(LOCK_VARIANTS)) {
  test(`teardown: a reset publish refused by the customization lock (${label}) is sent once, read nowhere, and stops before any relationship delete with the lock's advice`, async () => {
    const t = await builtThenTornDown({ at: 0, answer: async () => fault() });
    const sent = envelopeOf(t.after);
    assert.equal(sent.length, 1, `the reset publish is sent once: ${sent.map((r) => scopes(r.xml)).join(' | ')}`);
    const publishAt = t.after.indexOf(sent[0]);
    assert.deepEqual(t.after.slice(publishAt).filter((r) => r.method === 'GET' && (PUBLISHED_VIEW.test(r.where) || SAVED_VIEW.test(r.where))).map((r) => r.where), [], 'no view is read back');
    assert.deepEqual(t.after.slice(publishAt).filter(RELATIONSHIP_DELETE).map((r) => r.where), [], 'no relationship is deleted');
    assert.notEqual(t.torn.result.ok, true);
    const text = JSON.stringify(t.torn.result);
    assert.match(text, /publish-unproven/, text.slice(0, 600));
    assert.match(text, /its publish was sent and was refused by the customization lock \(HTTP 429\)/);
    assert.ok(text.includes(LOCK_ADVICE), text.slice(0, 900));
  });
}

// The reset envelope met by a deadlock victim is sent again and the teardown goes on; where no send of it clears, each of its tables is
// published on its own. Met by words that only look like one: the envelope is sent once and never per table.
const RESET_TABLES = ['<entities><entity>contoso_project</entity></entities>', '<entities><entity>contoso_task</entity></entities>'];
test('teardown: a two-target reset envelope falls back only after a definite refusal', async (t) => {
  for (const [label, refused, response] of ENVELOPE_ANSWERS) await t.test(label, async () => {
    const run = await builtThenTornDown({ at: 0, answer: response }, () => label === '503' ? olderPublished('Active Projects') : null);
    assert.deepEqual(envelopeOf(run.after).map(({ xml }) => scopes(xml)), [
      '<entities><entity>contoso_project</entity><entity>contoso_task</entity></entities>',
      ...(refused ? RESET_TABLES : []),
    ]);
    if (refused || label === 'lost answer') {
      assert.equal(run.torn.result.ok, true, JSON.stringify(run.torn.result));
      if (!refused) {
        const publishAt = run.after.findIndex((request) => request.xml !== undefined);
        const afterPublish = run.after.slice(publishAt + 1);
        const read = afterPublish.findIndex((request) => request.method === 'GET' && PUBLISHED_VIEW.test(request.where));
        const deleted = afterPublish.findIndex(RELATIONSHIP_DELETE);
        assert.ok(read >= 0 && deleted > read, 'read the published views before going on');
      }
    } else {
      assertTeardownStopped(run, 'contoso_project', label === '503' ? 'does not read published as saved' : 'no read now settles it');
    }
  });
});

for (const [label, fault] of Object.entries(DEADLOCK_VARIANTS)) {
  test(`teardown: a reset envelope answered as a deadlock victim (${label}) is sent again, and the teardown goes on`, async () => {
    const t = await builtThenTornDown({ at: 0, answer: async () => fault() });
    const sent = envelopeOf(t.after).map((r) => scopes(r.xml));
    assert.match(sent[0], /^<entities>(<entity>contoso_[a-z]+<\/entity>){2}<\/entities>$/);
    assert.deepEqual(sent.slice(1), [sent[0]]);
    assert.equal(t.torn.result.ok, true, JSON.stringify(t.torn.result).slice(0, 600));
  });
}
test('teardown: a reset envelope that is a deadlock victim every time is sent within the client\u2019s bound, then each of its tables on its own, and the teardown goes on', async () => {
  const t = await builtThenTornDown({ at: 0, every: true, answer: async () => DEADLOCK() });
  const sent = envelopeOf(t.after).map((r) => scopes(r.xml));
  assert.deepEqual([new Set(sent.slice(0, 1 + DEADLOCK_RESENDS)).size, sent.slice(1 + DEADLOCK_RESENDS)], [1, RESET_TABLES]);
  assert.equal(t.torn.result.ok, true, JSON.stringify(t.torn.result).slice(0, 600));
});
for (const [label, fault] of Object.entries(NOT_DEADLOCK)) {
  test(`teardown: a reset envelope answered with words that are not a deadlock victim (${label}) is sent once and never per table`, async () => {
    const t = await builtThenTornDown({ at: 0, answer: async () => fault() });
    const sent = envelopeOf(t.after);
    assert.equal(sent.length, 1, `the reset publish is sent once: ${sent.map((r) => scopes(r.xml)).join(' | ')}`);
  });
}

// The service protection refusal's delay on a fixed host clock (every form, on each route of a build: publish-answer-shapes.test.js), met
// by `app create --publish` and by the teardown's reset envelope: a valid delay is sent again once after its wait and the run goes on; a
// day or time that does not exist, or more seconds than the clock can count, proves nothing - one send, no wait, and the run stops.
const DELAY_CONTROLS = [
  ...Object.entries(VALID_DELAYS).map(([label, value]) => [label, value, true]),
  ...['30 February', 'hour 24', 'a leap second', 'more seconds than a safe count of milliseconds'].map((label) => [label, INVALID_DELAYS[label], false]),
];
for (const [label, value, valid] of DELAY_CONTROLS) {
  const said = valid ? 'is sent again once after 30 s and the run goes on' : 'is sent once, with no wait, and the run stops';
  test(`app create --publish, service protection with a delay on a fixed clock (${label}): the publish ${said}`, async () => {
    const waits = [];
    const { made, sent } = await createPublished(() => observedProtection(value), { now: () => FIXED_NOW, sleep: async (ms) => { waits.push(ms); } });
    assert.equal(sent.length, valid ? 2 : 1, sent.map((r) => scopes(r.xml)).join(' | '));
    assert.deepEqual(waits, valid ? [30000] : []);
    if (valid) {
      assert.equal(made.ok, true, JSON.stringify(made).slice(0, 400));
    } else {
      assert.equal(made.code, 'publish-owed', made.error);
      assert.match(made.error, /it was not sent again/);
    }
  });
  test(`teardown, service protection with a delay on a fixed clock (${label}): the reset publish ${said}`, async () => {
    const waits = [];
    const fault = { at: 0, answer: async () => observedProtection(value) };
    // An older published layer for the reads that would settle a publish left open: the run stops on it rather than settles.
    const t = await builtThenTornDown(fault, () => olderPublished('Active Projects'), null, { now: () => FIXED_NOW, sleep: async (ms) => { waits.push(ms); } });
    const sent = envelopeOf(t.after);
    assert.equal(sent.length, valid ? 2 : 1, sent.map((r) => scopes(r.xml)).join(' | '));
    assert.ok(sent.every((r) => /^<entities>(<entity>contoso_[a-z]+<\/entity>){2}<\/entities>$/.test(scopes(r.xml))), 'the reset envelope, never a table on its own');
    assert.deepEqual(waits, valid ? [30000] : []);
    if (valid) {
      assert.equal(t.torn.result.ok, true, JSON.stringify(t.torn.result).slice(0, 600));
      assert.deepEqual(t.after.filter((r) => r.method === 'GET' && PUBLISHED_VIEW.test(r.where)), [], 'a publish sent again and answered is not read back');
    } else {
      assertTeardownStopped(t, 'contoso_project', 'does not read published as saved');
    }
  });
}

test('teardown control: a healthy teardown publishes its reset once and reads nothing back', async () => {
  const t = await builtThenTornDown(null);
  assert.equal(t.torn.result.ok, true);
  const sent = envelopeOf(t.after);
  assert.equal(sent.length, 1);
  const publishAt = t.after.indexOf(sent[0]);
  assert.deepEqual(t.after.slice(publishAt).filter((r) => r.method === 'GET' && PUBLISHED_VIEW.test(r.where)), []);
});

// The stop of a build is `publish-owed` (engine/build/writer/publish-owed.js), and it is never re-run (halt-retry-policy.test.js POLICY).
test('the stop of an owed publish is never run again by another attempt', async () => {
  const env = environment();
  env.arm({ at: ORDER.sdkApp, answer: async () => UNAVAILABLE() });
  const run = await build(env);
  assert.equal(run.halt && run.halt.code, 'publish-owed');
  assert.equal(run.halt.retry, 'never');
});
