'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.list (engine/operations/app-list.js) run through the engine's one pipeline — under 'local', as `apps.js list` runs it, and
// under 'hosting' with its cell opened (the registered hosting profile has it 'later'), where it runs when the host supplies an
// environment port:
//   - both profiles list it;
//   - a host with no environment port, or one without the reader's methods, is refused CAPABILITY_UNAVAILABLE naming the port,
//     before any read;
//   - the two layers are read in order (saved first, then published) and the apps come back as the command line listed them:
//     drafts included, an app deleted between the reads left out, sorted by name then id, `search` narrowing by name or unique
//     name and echoed;
//   - a failed read is the thrown error, kept whole as the envelope's cause under 'full' (the command line prints it as it did),
//     and under 'safe' the apps are counted, never handed out.
// The HTTP requests the command line sends are pinned by scripts/tests/cli/write-scripts-pinned.test.js; the same requests leaving a
// bare-V8 host are proven by engine/tests/write-ops-bare-v8.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine, commandLineEntry } = require('./helpers/registered-engine.js');

// The registered hosting profile has these cells 'later' or 'off' (engine/tests/hosted-scope.test.js); the engine here opens them
// (helpers/registered-engine.js hostingOn), so the hosted path a later change enables stays proved: safe diagnostics, the same ports.
const { engine: E, engineDir } = registeredEngine({ hostingOn: ['app.list'] });
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const SAVED = [
  { appmoduleid: B, name: 'beta', uniquename: 'cto_beta', description: null, componentstate: 1 },
  { appmoduleid: A.toUpperCase(), name: 'Alpha', uniquename: 'cto_alpha', description: 'first', componentstate: 0 },
  { appmoduleid: C, name: 'Gone', uniquename: 'cto_gone', description: null, componentstate: 0 },
  { appmoduleid: D, name: 'Draft', uniquename: 'cto_draft', description: null, componentstate: 1 },
];
const PUBLISHED = [{ appmoduleid: A }, { appmoduleid: B }];

/** An in-memory reader with the SDK dataverse client's shape; every call recorded. `fail` answers that status to every read. */
function memoryReader({ fail } = {}) {
  const calls = [];
  const port = {
    apiUrl: (p) => `https://contoso.crm.dynamics.com/api/data/v9.2${p}`,
    async get(p) {
      calls.push(['get', p]);
      if (fail) return { status: fail, body: { error: { code: '0x80040220', message: 'The user is not a member of the organization.' } } };
      return { status: 200, body: { value: p.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') ? SAVED : PUBLISHED } };
    },
    async getAbsolute(url) {
      calls.push(['getAbsolute', url]);
      return { status: 500 };
    },
  };
  return { port, calls };
}
const engineOver = (profile, port, entry = E) => entry.createEngine(port ? { environment: port } : {}, {
  profile, capabilities: port ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe',
});

test('app.list: both profiles list it', () => {
  for (const profile of ['local', 'hosting']) {
    assert.ok(engineOver(profile, memoryReader().port).describe().operations.some((o) => o.id === 'app.list'), profile);
  }
});

test('app.list: no environment port, or one without the reader methods, is refused naming the port before any read', async () => {
  for (const profile of ['local', 'hosting']) {
    const none = await engineOver(profile, null).run({ op: 'app.list', input: {} });
    assert.equal(none.ok, false);
    assert.equal(none.error.code, 'CAPABILITY_UNAVAILABLE');
    assert.equal(none.error.details.capability, 'environment');
    assert.equal(none.error.outcome, 'nothing');
    const half = { get: async () => { throw new Error('read'); } };
    const partial = await engineOver(profile, half).run({ op: 'app.list', input: {} });
    assert.equal(partial.error.code, 'CAPABILITY_UNAVAILABLE', profile);
  }
});

test('app.list: the saved layer then the published one; drafts listed, one deleted between the reads left out, sorted by name', async () => {
  const { port, calls } = memoryReader();
  const answer = await engineOver('local', port).run({ op: 'app.list', input: {} });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(calls, [
    ['get', '/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,description,componentstate'],
    ['get', '/appmodules?$select=appmoduleid'],
  ]);
  assert.deepEqual(answer.result, {
    count: 3,
    apps: [
      { id: A, name: 'Alpha', uniqueName: 'cto_alpha', description: 'first', published: true, unpublishedChanges: false },
      { id: B, name: 'beta', uniqueName: 'cto_beta', description: '', published: true, unpublishedChanges: true },
      { id: D, name: 'Draft', uniqueName: 'cto_draft', description: '', published: false, unpublishedChanges: true },
    ].sort((x, y) => (x.name.toLowerCase() < y.name.toLowerCase() ? -1 : 1)),
  });
});

test('app.list: search narrows by name or unique name, any case, and is echoed', async () => {
  const answer = await engineOver('local', memoryReader().port).run({ op: 'app.list', input: { search: 'ALP' } });
  assert.deepEqual(answer.result.search, 'ALP');
  assert.deepEqual(answer.result.apps.map((a) => a.id), [A]);
  const byUnique = await engineOver('local', memoryReader().port).run({ op: 'app.list', input: { search: 'cto_dr' } });
  assert.deepEqual(byUnique.result.apps.map((a) => a.id), [D]);
});

test('app.list: a failed read is the thrown error, kept whole under full; the safe answer counts the apps', async () => {
  // The command line's answer (its host reads its own engine's answers: helpers/registered-engine.js commandLineEntry): the thrown
  // value itself is the cause. A host that embeds the engine is answered the same words, read, without it.
  const failed = await engineOver('local', memoryReader({ fail: 401 }).port, commandLineEntry(engineDir)).run({ op: 'app.list', input: {} });
  const embedded = await engineOver('local', memoryReader({ fail: 401 }).port).run({ op: 'app.list', input: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(embedded)), JSON.parse(JSON.stringify(failed)));
  assert.equal(Object.getOwnPropertyDescriptor(embedded.error, 'cause'), undefined);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'OPERATION_FAILED');
  assert.equal(failed.error.cause.code, 'CONNECTION_ERROR');
  assert.match(failed.error.cause.message, /^the model-driven apps: HTTP 401 from https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.2\/appmodules\/.*The user is not a member/);
  const safe = await engineOver('hosting', memoryReader().port).run({ op: 'app.list', input: {} });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(safe.result, { count: 3, apps: 3 });
});
