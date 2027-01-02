'use strict'; // @test area=build layer=root kind=behaviour
// The build root's bootstrap: what `make` does with the build command's own memoised bootstrap reads (its WhoAmI, and the organization's
// provisioned languages).
//
// The root refuses only where the build command halts today: a WhoAmI answered 401. A WhoAmI that throws, or answers any other
// failure, is an identity the build does not know, and the build goes on exactly as the command does today (which warns and
// proceeds); the root prints nothing and hands the outcome back so the command words it. A failed language read is `null`
// (unknown), never a refusal. Nothing is acquired before the bootstrap has settled, and the WhoAmI is asked at most once. The root never
// reads the languages by itself: it hands on the command's own member, so at most one read is made per root, on a reader's first need.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { evidencedBuildRoot, serve } = require('../helpers/write-root-probe.js');
const { TERMINAL } = require('../helpers/build-root-witness.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-bootstrap';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const SPEC = { schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Bootstrap Root' } };

// The command's memoised bootstrap: `answer` is what its WhoAmI got (a response or a throw); `languages` is its provisioned-language read,
// made on the first call and kept for every later one, a failure included. `sent` counts what it sent.
function commandBootstrap(answer, { languages = async () => [1033] } = {}) {
  const sent = { whoAmI: 0, languages: 0, asked: [] };
  let read = null;
  return {
    sent,
    bootstrap: Object.freeze({
      whoAmI: async () => { sent.asked.push('whoAmI'); sent.whoAmI += 1; return answer(); },
      provisionedLanguages: () => {
        sent.asked.push('provisionedLanguages');
        if (!read) { sent.languages += 1; read = languages(); }
        return read;
      },
    }),
  };
}

// A witness host over a loopback Dataverse: `reservations` counts the write roots it is asked to connect.
async function witness() {
  const server = await serve(() => ({ status: 200, body: { value: [] } }));
  const counts = { reservations: 0, makers: 0 };
  const never = () => { counts.makers += 1; throw new Error('no lease is opened by the bootstrap'); };
  const host = createBuildHostForTest({
    makers: Object.fromEntries(['configuration', 'managed', 'workflow', 'publication', 'theme', 'plain'].map((f) => [f, (...a) => never(...a)])),
    writeRoot: () => { counts.reservations += 1; return evidencedBuildRoot(server.origin, sources()).parts; },
    bases: () => { throw new Error('no base is made by the bootstrap'); },
    terminal: TERMINAL,
  });
  const input = (bootstrap, extra = {}) => ({
    route: 'engine', env: server.origin, spec: SPEC, workspaceDir: null, authoringLanguageCode: 1033, throttle: Object.freeze({}),
    persistent: true, apply: true, previewPush: false, roles: { commandState: false, translationExport: false, connectivity: false },
    workflow: 'off', managed: false, seal: () => { throw new Error('nothing is sealed by the bootstrap'); }, bootstrap, ...extra,
  });
  return { server, host, counts, input };
}

test('a WhoAmI answered 401 makes `make` reject bootstrap-failed with the answer as its cause, having acquired nothing', async () => {
  const w = await witness();
  try {
    const answer = Object.freeze({ status: 401, data: null, headers: {} });
    const { sent, bootstrap } = commandBootstrap(() => answer);
    const error = await w.host.make(w.input(bootstrap)).then(() => null, (e) => e);
    assert.equal(error && error.code, 'bootstrap-failed');
    assert.equal(error.status, 401);
    assert.equal(error.cause, answer, 'the answer itself, by identity');
    assert.deepEqual(sent.asked, ['whoAmI'], 'the languages are not asked after a refused identity');
    assert.equal(w.counts.reservations, 0, 'no write root was reserved, so there is nothing to release');
    assert.equal(w.server.seen.length, 0, 'nothing was sent');
  } finally { await w.server.close(); }
});

test('a WhoAmI that throws, or answers 403 or 5xx, does not refuse: the build goes on with the identity unknown and the outcome handed back', async () => {
  const thrown = new Error('socket hang up');
  const forbidden = Object.freeze({ status: 403, data: { error: { message: 'The user is not a member of the organization.' } } });
  const unavailable = Object.freeze({ statusCode: 503, data: '' });
  const cases = [
    ['a throw', () => { throw thrown; }, { status: null, cause: thrown }],
    ['403', () => forbidden, { status: 403, cause: forbidden }],
    ['503', () => unavailable, { status: 503, cause: unavailable }],
  ];
  for (const [what, answer, expected] of cases) {
    const w = await witness();
    try {
      const { sent, bootstrap } = commandBootstrap(answer);
      const built = await w.host.make(w.input(bootstrap));
      assert.equal(built.bootstrap.identity, 'unknown', what);
      assert.equal(built.bootstrap.status, expected.status, what);
      assert.equal(built.bootstrap.cause, expected.cause, `${what}: the cause by identity, for the command to word`);
      assert.equal(built.bootstrap.provisionedLanguages, bootstrap.provisionedLanguages, `${what}: the command's language member, handed on unread`);
      assert.equal(w.counts.reservations, 1, `${what}: the next step, the reservation, was reached`);
      assert.deepEqual(sent.asked, ['whoAmI'], `${what}: the identity asked once, and the languages not at all`);
      assert.equal(sent.whoAmI, 1, `${what}: no second WhoAmI`);
      assert.equal(w.server.seen.length, 0, `${what}: the root itself sent nothing`);
      assert.equal((await built.settle({ r: { ok: true }, thrown: null })).status, 'ok', what);
    } finally { await w.server.close(); }
  }
});

test('a known identity is handed back with its answer; the root never reads the languages by itself, so a root no reader asks reads none, and one a reader asks reads once, a failed read staying failed', async () => {
  const ok = Object.freeze({ status: 200, data: { UserId: '00000000-0000-0000-0000-000000000001' } });
  const unreadable = new Error('socket hang up');
  const cases = [
    ['no reader', async () => [1033, 1036], 0, null],
    ['two readers', async () => [1033, 1036], 2, { value: [1033, 1036] }],
    ['two readers, the read failing', async () => { throw unreadable; }, 2, { error: unreadable }],
  ];
  for (const [what, languages, readers, expected] of cases) {
    const w = await witness();
    try {
      const { sent, bootstrap } = commandBootstrap(() => ok, { languages });
      const built = await w.host.make(w.input(bootstrap));
      assert.equal(built.bootstrap.identity, 'known', what);
      assert.equal(built.bootstrap.status, 200, what);
      assert.equal(built.bootstrap.cause, undefined, what);
      assert.ok(Object.isFrozen(built) && Object.isFrozen(built.bootstrap), what);
      assert.equal(sent.languages, 0, `${what}: making the root reads no language`);
      const answers = [];
      for (let i = 0; i < readers; i += 1) answers.push(await built.bootstrap.provisionedLanguages().then((value) => ({ value }), (error) => ({ error })));
      await built.settle({ r: { ok: true }, thrown: null });
      assert.equal(sent.languages, readers ? 1 : 0, `${what}: at most one read per root, made on the first need and none by the end`);
      for (const answer of answers) {
        if (expected.error) assert.equal(answer.error, expected.error, `${what}: every reader is handed the same failure`);
        else assert.deepEqual(answer.value, expected.value, what);
      }
      assert.equal(sent.whoAmI, 1, what);
    } finally { await w.server.close(); }
  }
});

test('an input the engine route does not take is refused before the bootstrap is asked anything', async () => {
  const w = await witness();
  try {
    const { sent, bootstrap } = commandBootstrap(() => ({ status: 200, data: {} }));
    const refused = [
      ['a plan', { apply: false }], ['a preview', { previewPush: true }], ['the ambient route', { route: 'ambient' }],
      ['no bootstrap', { bootstrap: undefined }], ['a bootstrap without its languages', { bootstrap: { whoAmI: bootstrap.whoAmI } }],
      ['no sealer', { seal: undefined }], ['an unknown workflow mode', { workflow: 'on' }], ['roles not booleans', { roles: { commandState: 1, translationExport: false, connectivity: false } }],
    ];
    for (const [what, extra] of refused) {
      const error = await w.host.make(w.input(bootstrap, extra)).then(() => null, (e) => e);
      assert.equal(error && error.code, 'build-host-refused', what);
    }
    const notAnObject = await w.host.make(null).then(() => null, (e) => e);
    assert.equal(notAnObject && notAnObject.code, 'build-host-refused');
    assert.deepEqual(sent.asked, [], 'the bootstrap was never asked');
    assert.equal(w.counts.reservations, 0);
  } finally { await w.server.close(); }
});
