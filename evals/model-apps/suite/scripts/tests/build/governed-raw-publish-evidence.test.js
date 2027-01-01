'use strict'; // @test area=build layer=root kind=behaviour
// Who knows that a RAW governed publish refused with a 401 was refused before it ran, whatever its body. The build's two raw publishes (its
// tables before the app: managed/table-publish.js publishTablesXml; its app after the tables are pinned: managed/app-components.js
// publishAppComponents) hand back the answer the client gave them under PUBLISH_RESPONSE. A 401 refuses a request before it runs, but the
// client can only keep its account of the sends on an answer whose body is a JSON object (http-client.js `deliver`): an empty, plain-text,
// JSON string or JSON null body carries none. So the session that sent the publish (transport/sdk-session.js) marks THAT answer object with
// its own account (send-hooks.js GOVERNED_EVIDENCE) when the publish made one write, its own post, and the client classed its last 401
// definitive after no send in doubt. Then the build goes on as it always did after a refused publish; without the mark the 401 proves
// nothing, and the build would stop owed.
//
// Observed here at the object each raw publish returns or throws, caught as it leaves the managed module: these tests replace the module's
// export with a recorder before the engine loads, as publication.js and run-publish-app.js take the function when they load. A controlled
// handoff that makes TWO writes inside one governed publish is the veto's case: the session cannot tell which write the answer was, so it
// marks nothing, and the build stops owed with nothing published after it.
//
// The same account reaches an SDK publish that REJECTS with its 401 rather than handing it back on its result. The vendored SDK hands a
// publish failure back on the result (`publish.error`), so the last tests make its session reject with that very failure instead, at the
// one place an SDK of the session's own can: the session object it opens (createAuthoringSession, and each view's withSessionTransport).
//
// Over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake of helpers/fake-lifecycle-org.js, faulted at its socket.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PROJECT, TASK, orderTablePair, assertTablePairControl } = require('../helpers/publish-order.js');

const PRODUCT = '../../../../../../plugins/model-apps/engine';
const tablePublish = require(`${PRODUCT}/managed/table-publish.js`);
const appComponents = require(`${PRODUCT}/managed/app-components.js`);
const { PUBLISH_RESPONSE, classOf } = require(`${PRODUCT}/transport/governed-answer.js`);
const { GOVERNED_EVIDENCE } = require(`${PRODUCT}/transport/send-hooks.js`);

// What each raw publish handed back in this process, in order; `twice` makes the next plain publish send its request two times inside the
// one governed publish (the veto's case).
const handed = { plain: [], pinned: [] };
let twice = false;
const originalPlain = tablePublish.publishTablesXml;
const originalPinned = appComponents.publishAppComponents;
tablePublish.publishTablesXml = async (...args) => {
  if (twice) { twice = false; await originalPlain(...args); }
  const outcome = await originalPlain(...args);
  handed.plain.push(outcome);
  return outcome;
};
appComponents.publishAppComponents = async (...args) => {
  try {
    return await originalPinned(...args);
  } catch (error) {
    handed.pinned.push(error);
    throw error;
  }
};

const { KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { environment, publishesSince, sendsInARow, scopes, build, ORDER, SHAPES } = require('../helpers/publish-once-env.js');

// A 401 in each form its body may take: an OData error, nothing, plain text, a JSON string, JSON null.
const BODIES = {
  'a JSON error body': { headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80072560","message":"The access token is invalid."}}' },
  'an empty body': { headers: {}, body: '' },
  'a plain-text body': { headers: { 'content-type': 'text/plain' }, body: 'Unauthorized' },
  'a JSON string body': { headers: { 'content-type': 'application/json' }, body: '"Unauthorized"' },
  'a JSON null body': { headers: { 'content-type': 'application/json' }, body: 'null' },
};
const PRIMITIVE = Object.keys(BODIES).filter((label) => label !== 'a JSON error body');

// One build of the kitchen sink whose publish at `which` is refused 401 at every send of its body.
async function refused(which, { headers, body }) {
  const env = environment();
  const mark = env.arm({ at: ORDER[which], every: true, answer: async () => ({ statusCode: 401, headers, body }) });
  const run = await build(env);
  return { env, mark, run, sent: publishesSince(env, mark) };
}
const listed = (sent) => sent.map((r) => scopes(r.xml)).join(' | ');
const evidenceOf = (answer) => Object.getOwnPropertyDescriptor(answer, GOVERNED_EVIDENCE);

for (const [label, answer] of Object.entries(BODIES)) {
  test(`the tables' raw publish refused 401 with ${label}: sent six times, its own answer carries the session's account, and the build goes on`, async () => {
    handed.plain.length = 0;
    const t = await refused('plainTables', answer);
    assert.match(scopes(t.sent[ORDER.plainTables].xml), SHAPES.plainTables);
    assert.equal(sendsInARow(t.sent, ORDER.plainTables), 6, listed(t.sent));
    assert.ok(t.sent.length > ORDER.plainTables + 6, `the build publishes on after it (sent: ${listed(t.sent)})`);
    assert.equal(t.run.halt, null, t.run.halt && t.run.halt.message);
    assert.equal(t.run.out.result.ok, true);
    const outcome = handed.plain.find((o) => o.ok === false);
    assert.ok(outcome, 'the tables\' publish handed back a failure');
    const response = outcome[PUBLISH_RESPONSE];
    assert.equal(response.status, 401);
    assert.deepEqual(evidenceOf(response), { value: 'definitive', writable: false, enumerable: false, configurable: false }, 'the answer the client gave is marked, not enumerably');
    assert.equal(classOf(response), 'definitive', 'the answer alone reads as a refusal before it ran');
  });

  test(`the app's raw publish after its pins refused 401 with ${label}: sent six times, then the pinned tables' cleanup, and the build fails as it always did`, async () => {
    handed.pinned.length = 0;
    const t = await refused('pinnedApp', answer);
    assert.match(scopes(t.sent[ORDER.pinnedApp].xml), SHAPES.pinnedApp);
    assert.deepEqual(t.sent.slice(ORDER.pinnedApp).map((r) => scopes(r.xml)), [
      ...Array(6).fill(scopes(t.sent[ORDER.pinnedApp].xml)),
      '<entities><entity>contoso_project</entity><entity>contoso_task</entity></entities>',
    ], 'six sends of the app\'s publish, then the cleanup publishes the tables it pinned, and nothing else');
    assert.equal(t.run.halt && t.run.halt.code, 'APP_TABLES_NOT_PUBLISHED', t.run.halt && t.run.halt.message);
    assert.match(t.run.halt.message, /tables were pinned but publishing returned HTTP 401; re-run the build/);
    assert.equal(handed.pinned.length, 1);
    const response = handed.pinned[0][PUBLISH_RESPONSE];
    assert.equal(response.status, 401);
    assert.deepEqual(evidenceOf(response), { value: 'definitive', writable: false, enumerable: false, configurable: false }, 'the answer under the error is marked itself');
    assert.equal(classOf(response), 'definitive', 'the answer under the error reads as a refusal before it ran on its own, without the error around it');
  });
}

// An answer whose status says done and whose body is an OData error proves neither, so the publish is unknown: sent once, owed, and nothing after it.
for (const [which, what] of [['plainTables', 'the tables\' raw publish'], ['pinnedApp', 'the app\'s raw publish after its pins']]) {
  for (const envelope of ['error', 'Error']) {
    test(`${what} answered HTTP 200 with an OData error under ${envelope} is not taken for done: the build stops owed, and the next build publishes`, async () => {
      const env = environment();
      const body = JSON.stringify({ [envelope]: { code: '0x80040216', message: 'An unexpected error occurred.' } });
      const mark = env.arm({ at: ORDER[which], every: true, answer: async () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body }) });
      const run = await build(env);
      const sent = publishesSince(env, mark);
      assert.match(scopes(sent[ORDER[which]].xml), SHAPES[which]);
      assert.equal(run.halt && run.halt.code, 'publish-owed', `${run.halt && run.halt.message} (sent: ${listed(sent)})`);
      assert.match(run.halt.message, /HTTP 200.*so it may still take effect; it was not sent again/);
      assert.equal(sent.length, ORDER[which] + 1, `sent once, and nothing is published after it: ${listed(sent)}`);
      const again = env.arm({ at: -1, answer: async () => { throw new Error('nothing is spoiled'); } });
      const next = await build(env, { authorize: KITCHEN_SINK_GRANT_KEYS });
      assert.equal(next.out && next.out.result.ok, true, next.halt ? next.halt.message : JSON.stringify(next.out.result).slice(0, 400));
      assert.ok(publishesSince(env, again).some((r) => scopes(r.xml) === scopes(sent[ORDER[which]].xml)), 'the next build sends the publish that was owed');
    });
  }
}

test('a gateway page or damaged UTF-8 answering a raw table publish stops the build without another send', async () => {
  for (const [label, contentType, body] of [
    ['gateway page', 'text/html', '<!doctype html><title>Gateway</title>'],
    ['damaged UTF-8', 'application/json', Buffer.from([0xff])],
  ]) {
    const env = environment();
    const mark = env.arm({ at: ORDER.plainTables, answer: async () => ({ statusCode: 200, headers: { 'content-type': contentType }, body }) });
    const run = await build(env);
    const sent = publishesSince(env, mark);
    assert.equal(sent.length, ORDER.plainTables + 1, label);
    assert.match(scopes(sent.at(-1).xml), SHAPES.plainTables);
    assert.equal(run.halt?.code, 'publish-owed', label);
    assert.equal(run.halt.retry, 'never', label);
  }
});

for (const label of PRIMITIVE) {
  test(`veto: a governed tables' publish that made two writes, each refused 401 with ${label}, is not marked; the build stops owed and publishes nothing after`, async () => {
    handed.plain.length = 0;
    twice = true;
    const t = await refused('plainTables', BODIES[label]);
    assert.equal(twice, false, 'the handoff sent twice');
    assert.equal(sendsInARow(t.sent, ORDER.plainTables), 12, listed(t.sent));
    assert.deepEqual(t.sent.slice(ORDER.plainTables + 12).map((r) => scopes(r.xml)), [], 'nothing is published after it');
    const outcome = handed.plain.find((o) => o.ok === false);
    assert.equal(evidenceOf(outcome[PUBLISH_RESPONSE]), undefined, 'the answer is not marked');
    assert.equal(classOf(outcome[PUBLISH_RESPONSE]), 'unknown');
    assert.equal(t.run.halt && t.run.halt.code, 'publish-owed', t.run.halt && t.run.halt.message);
    assert.equal(t.run.halt.retry, 'never');
    assert.match(t.run.halt.message, /answered HTTP 401, so it may still take effect; it was not sent again/);
  });
}

// The vendored SDK with one change: a session's publishArtifacts / publishArtifact that would hand back a target failed 401 rejects with
// that failure instead. The session object is frozen, so each one the SDK opens is answered by an object that inherits from it and
// replaces the two publishes; the SDK is handed back its own object wherever it takes a session (withSessionTransport).
const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const { createMakerSdkFactory } = require(`${PRODUCT}/transport/sdk-facade.js`);
const { withVendoredCompiler } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const rejected = [];
const own = new WeakMap();
const rejecting = (session) => {
  const answered = Object.create(session);
  for (const key of Reflect.ownKeys(session)) Object.defineProperty(answered, key, { ...Reflect.getOwnPropertyDescriptor(session, key), configurable: true });
  for (const member of ['publishArtifacts', 'publishArtifact']) {
    const publish = session[member];
    Object.defineProperty(answered, member, { configurable: true, value: async (...args) => {
      const outcome = await publish.apply(session, args);
      for (const result of [].concat(outcome)) {
        const error = result && result.publish && result.publish.kind === 'failed' ? result.publish.error : null;
        if (error && [error.status, error.statusCode].includes(401)) { rejected.push(error); throw error; }
      }
      return outcome;
    } });
  }
  own.set(answered, session);
  return answered;
};
const rejectingCore = {
  ...core,
  createAuthoringSession: (...args) => rejecting(core.createAuthoringSession(...args)),
  withSessionTransport: (session, ...rest) => rejecting(core.withSessionTransport(own.get(session) || session, ...rest)),
};
const createRejectingSdk = withVendoredCompiler(createMakerSdkFactory(rejectingCore, { parseUrl: (text) => new URL(text), isProxy: (value) => require('node:util').types.isProxy(value) }));

for (const label of ['an empty body', 'a plain-text body']) {
  test(`an SDK publish that REJECTS with its 401 (${label}): the failure it rejects with carries the session's account, and the build publishes table by table`, async () => {
    rejected.length = 0;
    const env = environment({ createMakerSdk: createRejectingSdk });
    const { headers, body } = BODIES[label];
    const mark = env.arm({ at: ORDER.envelope, every: true, answer: async () => ({ statusCode: 401, headers, body }) });
    const run = await build(env);
    const sent = publishesSince(env, mark);
    const combined = scopes(sent[ORDER.envelope].xml);
    assert.match(combined, SHAPES.envelope);
    const tail = sent.slice(ORDER.envelope).map((r) => scopes(r.xml));
    const want = [
      ...Array(6).fill(combined),
      PROJECT,
      TASK,
      '<appmodules><appmodule>G</appmodule></appmodules>',
    ];
    assert.deepEqual(orderTablePair(tail, 6), want, 'six sends of the combined publish, then each table and the app on its own');
    assertTablePairControl(want, 6);
    assert.equal(rejected.length, 1, 'the SDK publish rejected once, with its 401');
    assert.deepEqual(evidenceOf(rejected[0]), { value: 'definitive', writable: false, enumerable: false, configurable: false }, 'the failure it rejected with is marked');
    assert.equal(run.halt, null, run.halt && run.halt.message);
    assert.equal(run.out.result.ok, true);
  });
}
