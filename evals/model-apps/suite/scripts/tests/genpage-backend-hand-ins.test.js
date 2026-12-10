'use strict'; // @test area=genpage layer=root kind=pin
// What the two engine factories of the page backend take from their host: engine/features/app/genpage-backend.js (createGenpageBackend)
// and engine/features/app/app-component-scope.js (makeAppComponentScope). A host that hands a member missing, null, not callable, or
// behind a getter that throws is refused at once, by a typed PORT_MISSING that names every bad member, before anything is asked of it;
// each member is read once, so a getter that answers once and then null leaves the factory with the first answer; and nothing a member
// is for is asked before it is needed — a backend that is made and never used asks only for the compiler identity it binds.
require('./helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const { createGenpageBackend } = require('../../../../../plugins/model-apps/engine/features/app/genpage-backend.js');
const { makeAppComponentScope } = require('../../../../../plugins/model-apps/engine/features/app/app-component-scope.js');
const { INSTANCE } = require('./helpers/fake-genpage-server.js');

const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const APP = '11111111-2222-4333-8444-555555555555';

const BACKEND = {
  library: ['makeAppComponentScope', 'makeTempWorkspace', 'withCause', 'mergeBindings', 'normalizeTurnId', 'normalizeTurnRequest', 'hashEffectiveInputs', 'makeTurnRecord', 'validateTurnRecord', 'turnDifference', 'retiredCompilerRecord', 'isDeepStrictEqual'],
  pageView: ['enumerateGenPages', 'readServerPage', 'presentServerPage', 'readGenPage'],
  compiler: ['vendoredCompiler'],
  modules: ['makerSdk', 'httpClient', 'cliFailure', 'appComponents'],
  ambient: ['randomUUID', 'currentDateNow', 'currentMathRandom', 'setTimer', 'clearTimer', 'cloneStructured', 'currentRmSync', 'bytesOf', 'decodeUtf8Fatal'],
};
const ANSWERS = {
  'compiler.vendoredCompiler': () => ({ bundledCompilerIdentity: { compiler: 'probe' }, boundByRetiredSdk: () => false, boundByPriorBuild: () => null }),
  'ambient.currentDateNow': () => () => 0,
  'ambient.currentMathRandom': () => () => 0.5,
};

// A host of recording members: `calls` lists each member called, `reads` each member read off its group.
function backendHost() {
  const calls = [];
  const reads = [];
  const host = {};
  for (const [group, names] of Object.entries(BACKEND)) {
    const members = {};
    for (const name of names) {
      const label = `${group}.${name}`;
      const fn = (...args) => { calls.push(label); return ANSWERS[label] ? ANSWERS[label](...args) : undefined; };
      Object.defineProperty(members, name, { enumerable: true, configurable: true, get() { reads.push(label); return fn; } });
    }
    host[group] = members;
  }
  return { host, calls, reads };
}

function refusal(make, expected) {
  assert.throws(make, (error) => {
    assert.ok(error instanceof TypeError, String(error));
    assert.strictEqual(error.code, 'PORT_MISSING');
    assert.deepStrictEqual([...error.ports], expected);
    return true;
  });
}

test('page backend: missing, null, uncallable and throwing members are all named in one PORT_MISSING, and nothing is called', () => {
  const { host, calls } = backendHost();
  delete host.library.mergeBindings;
  Object.defineProperty(host.pageView, 'readGenPage', { get() { return null; } });
  Object.defineProperty(host.modules, 'cliFailure', { get() { return 'not a function'; } });
  Object.defineProperty(host.ambient, 'setTimer', { get() { throw new Error('getter fails'); } });
  refusal(() => createGenpageBackend(host), ['library.mergeBindings', 'pageView.readGenPage', 'modules.cliFailure', 'ambient.setTimer']);
  assert.deepStrictEqual(calls, []);
});

test('page backend: a missing or null group names each of its members', () => {
  const { host } = backendHost();
  delete host.compiler;
  host.pageView = null;
  refusal(() => createGenpageBackend(host), [...BACKEND.pageView.map((n) => `pageView.${n}`), 'compiler.vendoredCompiler']);
});

test('page backend: each member is read once, and a getter that answers once then null leaves the backend with its first answer', async () => {
  const { host, reads } = backendHost();
  let answered = false;
  const first = (...args) => args.length;
  Object.defineProperty(host.library, 'withCause', { get() { reads.push('library.withCause'); if (answered) return null; answered = true; return first; } });
  createGenpageBackend(host);
  const all = Object.entries(BACKEND).flatMap(([group, names]) => names.map((name) => `${group}.${name}`));
  assert.deepStrictEqual([...reads].sort(), [...all].sort(), 'every member read exactly once');
});

test('page backend: making it asks only for the compiler identity; a page client made and disposed unused asks only for its clock, random source and app limit', async () => {
  const { host, calls } = backendHost();
  const backend = createGenpageBackend(host);
  assert.deepStrictEqual(calls, ['compiler.vendoredCompiler']);
  const genpage = backend.makeGenpageSdk(INSTANCE, {});
  await genpage.dispose();
  // As before the move: each page client made its app component limit, and took Math.random and Date.now, when it was made.
  assert.deepStrictEqual(calls.slice(1).sort(), ['ambient.currentDateNow', 'ambient.currentMathRandom', 'library.makeAppComponentScope'], calls.join(', '));
});

const SCOPE = { hostBytes: ['owns', 'adopt'], url: ['parse'], sdkErrors: ['make'] };

function scopeHost() {
  const calls = [];
  const reads = [];
  const record = (label, fn) => (...args) => { calls.push(label); return fn(...args); };
  const host = {
    hostBytes: { owns: record('hostBytes.owns', () => false), adopt: record('hostBytes.adopt', (bytes) => bytes) },
    url: { parse: record('url.parse', (text) => new URL(text)) },
    sdkErrors: { make: record('sdkErrors.make', (code, message) => Object.assign(new Error(message), { code })) },
    addressText: record('addressText', (address) => String(address)),
    uuid: record('uuid', () => '00000000-0000-4000-8000-000000000000'),
  };
  for (const group of Object.keys(SCOPE)) {
    for (const name of SCOPE[group]) {
      const fn = host[group][name];
      Object.defineProperty(host[group], name, { enumerable: true, get() { reads.push(`${group}.${name}`); return fn; } });
    }
  }
  for (const name of ['addressText', 'uuid']) {
    const fn = host[name];
    Object.defineProperty(host, name, { enumerable: true, get() { reads.push(name); return fn; } });
  }
  return { host, calls, reads };
}

test('app limit: missing, null, uncallable and throwing ports are all named in one PORT_MISSING, and nothing is called', () => {
  const { host, calls } = scopeHost();
  delete host.hostBytes.adopt;
  Object.defineProperty(host.url, 'parse', { get() { return null; } });
  Object.defineProperty(host, 'sdkErrors', { get() { throw new Error('getter fails'); } });
  Object.defineProperty(host, 'uuid', { get() { return 42; } });
  refusal(() => makeAppComponentScope(host), ['hostBytes.adopt', 'url.parse', 'sdkErrors.make', 'uuid']);
  refusal(() => makeAppComponentScope(null), ['hostBytes.owns', 'hostBytes.adopt', 'url.parse', 'sdkErrors.make', 'addressText', 'uuid']);
  assert.deepStrictEqual(calls, []);
});

test('app limit: each port is read once, when the limit is made, and a getter that answers once then null leaves it with its first answer', async () => {
  const { host, reads, calls } = scopeHost();
  let answered = false;
  const first = host.addressText;
  reads.length = 0;
  Object.defineProperty(host, 'addressText', { get() { reads.push('addressText'); if (answered) return null; answered = true; return first; } });
  const scope = makeAppComponentScope(host);
  assert.deepStrictEqual([...reads].sort(), ['addressText', 'hostBytes.adopt', 'hostBytes.owns', 'sdkErrors.make', 'url.parse', 'uuid']);
  assert.deepStrictEqual(calls, [], 'making the limit asks for nothing');
  const sent = [];
  const wrapped = scope.wrap({ post: async () => ({ status: 204 }), postRaw: async (url, body) => { sent.push(body); return { status: 204 }; } });
  assert.deepStrictEqual(calls, [], 'wrapping a client asks for nothing');
  await scope.limit(APP, { views: [] }, async () => {
    await wrapped.postRaw(`${API}/AddAppComponents`, JSON.stringify({ AppId: APP, Components: [] }));
  });
  assert.strictEqual(reads.length, 6, 'no port is read again once the limit runs');
  assert.ok(calls.includes('addressText'), 'the first answer is the one used');
  assert.ok(!calls.includes('sdkErrors.make') && !calls.includes('uuid'), 'a refusal and a boundary are asked for only when one is made');
});
