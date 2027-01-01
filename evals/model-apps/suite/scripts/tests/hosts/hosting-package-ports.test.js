'use strict'; // @test area=hosts layer=root kind=guard
// The port shapes of the wire schema (.github/hosting-package/port-shapes.js) say what the engine's own port checkers take. A right value of
// each shape is changed in every way below, one member at a time, and the engine and the schema must agree about every one. Then a whole
// plan runs over a host that lets the engine sign and over one that signs itself, and everything that crossed is held to the schema.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const { problems } = require('../../../../../../.github/hosting-package/schema-check.js');

const engine = (file) => require(path.join(PLUGIN_ROOT, 'engine', ...file.split('/')));
const { engineSchema } = require(path.join(REPO_ROOT, '.github', 'hosting-package', 'engine-schema.js'));
const { DEFINITIONS } = require(path.join(REPO_ROOT, '.github', 'hosting-package', 'port-shapes.js'));
const { createEngine, createEngineUrl } = engine('index.js');
const HTTP = engine('ports/http.js');
const CREDENTIALS = engine('ports/credentials.js');
const { checkSleepOutcome } = engine('ports/clock.js');
const { checkUuid } = engine('ports/entropy.js');
require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
const core = require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'));

const SCHEMA = engineSchema();
const wrong = (name, value) => problems(SCHEMA.$defs[name], value, SCHEMA);
const ORIGIN = 'https://contoso.crm.dynamics.com';
const cancel = () => Object.freeze({ isCancelled: () => false, subscribe: () => () => {} });
const ISSUED = { issuanceId: 'issuance-1', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: ORIGIN };
const ISSUANCE = { ...ISSUED, organisation: ORIGIN };
const headers = { 'content-type': ['application/json'], 'x-many': ['a', 'b'] };
const body = Uint8Array.from([123, 125]);
const PORT = { credentials: 'engine', audiences: ['dataverse', 'second'], idleTimeout: false, tokens: { identity: () => null, read: () => ({ token: null, failure: 'signed-out' }) }, send: async () => null };

// Another value in the place of `value`: each way a host gets a member wrong. 'x\ny' is text that is no single line.
const OTHERS = [null, true, 7.5, -1, '', 'x\ny', [], {}, () => {}];
const isPlain = (v) => v !== null && typeof v === 'object' && !(v instanceof Uint8Array) && v !== core;
// [what was changed, the changed value] for every member at every depth of `value`: gone, another value, and one member too many.
function* changes(value, at = '') {
  if (!isPlain(value)) return;
  const copyWith = (edit) => { const copy = Array.isArray(value) ? [...value] : { ...value }; edit(copy); return copy; };
  yield [`${at}: one more member`, copyWith((c) => { if (Array.isArray(c)) c.push(7.5); else c.undeclared = 'x'; })];
  for (const key of Object.keys(value)) {
    const here = `${at}.${key}`;
    yield [`${here}: gone`, copyWith((c) => { if (Array.isArray(c)) c.splice(Number(key), 1); else delete c[key]; })];
    for (const other of OTHERS) yield [`${here}: ${typeof other === 'function' ? 'a function' : JSON.stringify(other)}`, copyWith((c) => { c[key] = other; })];
    for (const [what, inner] of changes(value[key], here)) yield [what, copyWith((c) => { c[key] = inner; })];
  }
}
const deepFreeze = (v) => { if (isPlain(v)) { Object.values(v).forEach(deepFreeze); Object.freeze(v); } return v; };

const VALUES = {
  'http.outcome': {
    right: [{ kind: 'not-sent', cause: 'refused-url' }, { kind: 'no-answer', cause: 'reset', phase: 'before-headers' }, { kind: 'no-answer', cause: 'too-large', phase: 'during-body', status: 200 },
      { kind: 'no-answer', cause: 'timeout', phase: 'during-body', status: 200, headers }, { kind: 'reply', status: 200, headers, body }],
    engine: (v) => HTTP.checkHttpOutcome(v).length === 0,
  },
  'http.signedOutcome': {
    right: [{ kind: 'not-sent', cause: 'cancelled' }, { kind: 'no-answer', cause: 'reset', phase: 'before-headers', attestation: ISSUED }, { kind: 'reply', status: 200, headers, body, attestation: ISSUED }],
    engine: (v) => HTTP.takeBoundOutcome(v, ISSUANCE).refusal === undefined,
  },
  'http.issuance': { right: [ISSUANCE], engine: (v) => CREDENTIALS.checkIssuance(v).length === 0 },
  'http.attestation': { right: [ISSUED], engine: (v) => CREDENTIALS.takeAttestation(v).problems.length === 0 },
  'tokens.answer': { right: [{ token: 'a' }, { token: 'a', expiresOn: 5, identity: 'maker' }, { token: null, failure: 'signed-out' }], engine: (v) => CREDENTIALS.checkTokenAnswer(v).length === 0 },
  'clock.slept': { right: [{ kind: 'elapsed' }, { kind: 'cancelled' }], engine: (v) => checkSleepOutcome(v).length === 0 },
  'http.call': {
    right: [{ method: 'GET', url: `${ORIGIN}/api`, headers: { Accept: 'application/json', 'x-many': ['a', 'b'] }, audience: 'dataverse', deadlineMs: 5, maxResponseBytes: 5, cancel: cancel() },
      { method: 'POST', url: `${ORIGIN}/api`, headers: {}, body, idleMs: 5, audience: 'dataverse', deadlineMs: 5, maxResponseBytes: 0, cancel: cancel() }],
    engine: (v) => HTTP.checkSendCall(v, { credentials: 'engine' }).length === 0,
  },
  'http.signedRead': {
    right: [{ issuanceId: 'issuance-1', method: 'GET', url: `${ORIGIN}/api`, headers: [['Accept', 'application/json']], audience: 'dataverse', deadlineMs: 5, idleMs: 5, maxResponseBytes: 5, cancel: cancel() }],
    engine: (v) => HTTP.takeBoundRead(deepFreeze(v), { issuanceId: 'issuance-1' }).ok,
    // The engine takes its own signal here, with nothing beside the two methods; a pair is of text, and its name is a header name.
    narrower: /^\.(?:cancel: one more member|cancel: .*|headers\.0\.0: (?:""|"x\\ny"))$/,
  },
};
for (const [name, { right, engine: takes, narrower }] of Object.entries(VALUES)) {
  test(`${name}: the engine and the schema take the same values`, () => {
    let refused = 0;
    for (const value of right) {
      assert.deepEqual([takes(value), wrong(name, value)], [true, []], JSON.stringify(value));
      for (const [what, changed] of changes(value)) {
        if (narrower && narrower.test(what)) continue;
        const engineTakes = takes(changed);
        assert.equal(wrong(name, changed).length === 0, engineTakes, `${what}: the engine ${engineTakes ? 'takes' : 'refuses'} it`);
        if (!engineTakes) refused += 1;
      }
    }
    assert.ok(refused >= OTHERS.length, String(refused));
  });
}

test('each audience is named once, and who signs in has a name or none', () => {
  for (const [audiences, code] of [[PORT.audiences, undefined], [['dataverse', 'dataverse'], 'PORT_DUPLICATE'], [['dataverse', 'second', 'second'], 'PORT_DUPLICATE']]) {
    const port = { ...PORT, audiences };
    assert.deepEqual([(HTTP.checkHttp(port)[0] || {}).code, wrong('port.http', port).length === 0], [code, code === undefined], String(audiences));
  }
  const { answers } = DEFINITIONS['port.tokens'].properties.identity['x-method'];
  const { takes: [{ properties: { identity: asked } }] } = DEFINITIONS['port.tokens'].properties.read['x-method'];
  for (const value of ['maker', null, '', 7, undefined]) {
    for (const shape of [answers, asked]) assert.equal(value !== undefined && problems(shape, value, SCHEMA).length === 0, CREDENTIALS.checkTokenIdentity(value).length === 0, String(value));
  }
});

test('a random id is held to the same form', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  for (const value of [id, id.toUpperCase().replace('4000', 'A000'), id.replace('-4', '-1'), id.replace('-8', '-c'), '', null, 7]) assert.equal(wrong('entropy.uuid', value).length === 0, checkUuid(value).length === 0, String(value));
});

const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' },
  app: { name: 'Tasks' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  sampleData: { contoso_task: [{ contoso_name: 'T1' }] },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_task', title: 'Tasks' }] }] }] },
};
// What a host hands with a call, of either kind. Every read is answered 403, which is an answer like another one to these shapes.
function invocation(signs, crossed) {
  let next = 1;
  const reply = { kind: 'reply', status: 403, headers: { 'content-type': ['application/json'] }, body: Uint8Array.from(Buffer.from('{"error":{"message":"no"}}')), ...(signs === 'host' ? { attestation: ISSUED } : {}) };
  return {
    ports: {
      cancel: cancel(),
      clock: { now: () => 1000, sleep: () => Promise.resolve({ kind: 'elapsed' }) },
      entropy: { uuid: () => `00000000-0000-4000-8000-${String(next++).padStart(12, '0')}`, bytes: (n) => new Uint8Array(n) },
      url: createEngineUrl(),
      sdk: { core, attestation: { sha256: '0'.repeat(64), byteLength: 1 } },
      http: {
        credentials: signs, audiences: ['dataverse'], idleTimeout: true,
        ...(signs === 'host' ? { issuance: ISSUANCE } : { tokens: { identity: () => 'maker', read: (asked) => { crossed.push(['asked', asked]); return { token: 'ports-token-0123456789abcdef', expiresOn: 9000000, identity: 'maker' }; } } }),
        send: async (call) => { crossed.push(['call', call]); return reply; },
      },
    },
    target: ORIGIN, deadlineMs: 10000000, maxResponseBytes: 4000000, app: { uniqueName: 'contoso_tasks', appId: '00000000-0000-4000-8000-000000000009' },
  };
}
const run = (given) => createEngine({ profile: 'hosting', url: createEngineUrl(), pluginVersion: '99.0.0' }).run({ op: 'data.plan', input: { spec: SPEC } }, { invocation: given });

for (const signs of ['engine', 'host']) {
  test(`a host where the ${signs} signs: what crosses the ports in a run fits, and the engine runs over an invocation exactly when it fits`, async () => {
    const crossed = [];
    const given = invocation(signs, crossed);
    assert.deepEqual(wrong('invocation.data.plan', given), []);
    const answer = await run(given);
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    const calls = crossed.filter(([what]) => what === 'call').map(([, call]) => call);
    assert.ok(calls.length > 0);
    for (const call of calls) assert.deepEqual(wrong(signs === 'host' ? 'http.signedRead' : 'http.call', call), []);
    if (signs === 'engine') {
      const [asked] = DEFINITIONS['port.tokens'].properties.read['x-method'].takes;
      assert.ok(crossed.some(([what]) => what === 'asked'));
      for (const [what, question] of crossed) if (what === 'asked') assert.deepEqual(problems(asked, question, SCHEMA), []);
    }
    // What no shape can say: a deadline that has passed, a function that does not do its work, an object that is not the SDK, another app.
    const ofTheRun = /^\.(?:deadlineMs: (?:7\.5|-1)|ports\..*: a function|ports\.sdk\.core: (?:\[\]|\{\})|app\.uniqueName: "x\\ny")$/;
    for (const [what, changed] of changes(given)) {
      if (ofTheRun.test(what)) continue;
      const mark = crossed.length;
      const { ok } = await run(changed);
      const ran = ok && crossed.slice(mark).some(([kind]) => kind === 'call');
      assert.equal(wrong('invocation.data.plan', changed).length === 0, ran, `${what}: the engine ${ran ? 'ran' : 'did not run'}`);
    }
  });
}
