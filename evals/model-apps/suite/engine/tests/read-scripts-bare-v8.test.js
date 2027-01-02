'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The read scripts' operations run in a bare V8 realm with no Node — the engine bundled from an engine folder whose generated
// registry lists them (helpers/registered-engine.js), evaluated in a strict realm that throws on any Node global
// (helpers/strict-sdk-realms.js engineRealm). Each operation's I/O is its environment port, which the command line binds to its own
// Dataverse reads, so the proof is AT THE PORT: in the realm, over in-memory port methods that answer the same recorded texts, the
// operation calls the same methods with the same arguments in the same order and answers the same envelope as on Node — under the
// `local` profile (full diagnostics) and the `hosting` one (safe) — and leaves nothing behind in the realm. The host's collation
// (compareNames) is bound to the same code-unit order on both sides; the url service is Node's WHATWG parser behind the bridge.
// What the command line sends for the same reads is pinned by scripts/tests/cli/reads-pinned.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm } = require('./helpers/strict-sdk-realms.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { SUPPORTED_KINDS, LIMITS } = require('../../../../../plugins/model-apps/engine/read/solution-inventory.js');

// The registered hosting profile has these cells 'later' or 'off' (engine/tests/hosted-scope.test.js); the engine here opens them
// (helpers/registered-engine.js hostingOn), so the hosted path a later change enables stays proved: safe diagnostics, the same ports.
const REGISTERED = registeredEngine({ hostingOn: ['customApi.list', 'language.list', 'table.list', 'solution.inspect', 'promotion.plan'] });
const { engineDir } = REGISTERED;

// Evaluated in the engine realm. `outer.spec()` names the port's asynchronous and synchronous methods; each call is recorded and
// answered from outside as JSON text (undefined stays undefined). compareNames is the realm's own code-unit order.
function composeRead(engineApi, outer) {
  const calls = [];
  const spec = JSON.parse(outer.spec());
  const parsed = (text) => (text === undefined ? undefined : JSON.parse(text));
  const environment = { compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };
  for (const name of spec.async) environment[name] = (...args) => { calls.push([name, ...args]); return outer.call(name, JSON.stringify(args)).then(parsed); };
  for (const name of spec.sync) environment[name] = (...args) => { calls.push([name, ...args]); return parsed(outer.callSync(name, JSON.stringify(args))); };
  const url = { parse: (text, base) => parsed(outer.url(JSON.stringify([text, base]))) };
  const engineFor = (profile, bound) => engineApi.createEngine(bound ? { environment } : {}, {
    profile, capabilities: bound ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe',
    services: { url, facts: { pluginVersion: '0.0.0-test' } },
  });
  return {
    run: (profile, op, input, bound) => engineFor(profile, bound).run({ op, input: JSON.parse(input) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

const urlText = (argsText) => {
  const [text, base] = JSON.parse(argsText);
  const facts = nodeUrlFacts(text, base === null ? undefined : base);
  return JSON.stringify(facts);
};

/**
 * One case: the operation, its input, the port's methods and what each answers (a function of the method and its arguments).
 * Runs it on Node and in the realm under both profiles; answers the Node envelopes and calls for the case's own assertions.
 */
async function sameInRealmAsOnNode({ op, input, methods, answer }) {
  const call = (name, argsText) => Promise.resolve(JSON.stringify(answer(name, JSON.parse(argsText))));
  const callSync = (name, argsText) => JSON.stringify(answer(name, JSON.parse(argsText)));
  const realms = engineRealm({ root: engineDir });
  const driver = realms.realm.evaluate(`(${composeRead.toString()})`, { filename: 'read-scripts-compose.js', owner: 'driver' })(
    realms.engineApi, realms.bridge.toInner({ spec: () => JSON.stringify(methods), call, callSync, url: urlText }));
  const { engine: E } = REGISTERED;
  const seen = {};
  for (const profile of ['local', 'hosting']) {
    const nodeCalls = [];
    const environment = { compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };
    for (const name of methods.async) environment[name] = (...args) => { nodeCalls.push([name, ...args]); return call(name, JSON.stringify(args)).then((t) => (t === undefined ? undefined : JSON.parse(t))); };
    for (const name of methods.sync) environment[name] = (...args) => { nodeCalls.push([name, ...args]); const t = callSync(name, JSON.stringify(args)); return t === undefined ? undefined : JSON.parse(t); };
    const services = { url: { parse: (text, base) => nodeUrlFacts(text, base) }, facts: { pluginVersion: '0.0.0-test' } };
    const onNode = await E.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe', services }).run({ op, input });
    const inRealm = JSON.parse(await driver.run(profile, op, JSON.stringify(input), true));
    assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${op} ${profile}`);
    assert.deepEqual(JSON.parse(driver.calls()), JSON.parse(JSON.stringify(nodeCalls)), `${op} ${profile}: the port calls`);
    // A host that binds no environment port is refused naming it, before any call, in the realm as on Node.
    const unbound = JSON.parse(await driver.run(profile, op, JSON.stringify(input), false));
    assert.equal(unbound.ok, false, `${op} ${profile} unbound`);
    assert.equal(unbound.error.code, 'CAPABILITY_UNAVAILABLE', `${op} ${profile} unbound`);
    assert.match(JSON.stringify(unbound.error), /environment/);
    assert.deepEqual(JSON.parse(driver.calls()), [], `${op} ${profile}: no call before the refusal`);
    seen[profile] = { answer: onNode, calls: nodeCalls };
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
  return seen;
}

// --- customApi.list --------------------------------------------------------------------------------------------------------
const ORIGIN = 'https://contoso.crm.dynamics.com';
const API_ID = '0a0a0a0a-0000-4000-8000-000000000001';
const apis = (linkQuery) => ({
  value: [
    { customapiid: API_ID, uniquename: 'contoso_Zeta', isprivate: false, bindingtype: 0, isfunction: false,
      CustomAPIRequestParameters: [{ uniquename: 'Target', type: 5, isoptional: true, logicalentityname: 'account' }, { uniquename: 'Count', type: 7, isoptional: false }],
      CustomAPIResponseProperties: [],
      ...(linkQuery === undefined ? {} : { 'CustomAPIRequestParameters@odata.nextLink': `${ORIGIN}/api/data/v9.2/customapis(${API_ID})/CustomAPIRequestParameters${linkQuery}` }) },
    { customapiid: 'b', uniquename: 'contoso_alpha', isprivate: false, bindingtype: 1, boundentitylogicalname: 'contact', isfunction: true, CustomAPIRequestParameters: [], CustomAPIResponseProperties: [] },
    { customapiid: 'c', uniquename: 'contoso_Entity', isprivate: false, bindingtype: 0, CustomAPIRequestParameters: [], CustomAPIResponseProperties: [{ type: 3 }] },
  ],
});
const customApiCase = (linkQuery) => ({
  op: 'customApi.list',
  input: { entities: ['contact'] },
  methods: { async: ['customApiQuery'], sync: ['origin'] },
  answer: (name) => (name === 'origin' ? ORIGIN : apis(linkQuery)),
});

test('customApi.list in a bare V8 host reads what it reads on Node and answers the same, with and without a relationship link', async () => {
  const plain = await sameInRealmAsOnNode(customApiCase(undefined));
  assert.equal(plain.local.answer.ok, true, JSON.stringify(plain.local.answer.error));
  assert.deepEqual(plain.local.answer.result.customApis.map((a) => a.name), ['contoso_Zeta', 'contoso_alpha']); // code-unit order: the collation both sides bind
  assert.equal(plain.local.calls.length, 1);
  assert.match(plain.local.calls[0][1], /^customapis\?\$select=customapiid,/);
  assert.deepEqual(plain.hosting.answer.result, { customApis: 2 });
  // A relationship link that repeats the same single-level query is accepted (the URL read by the host's parser, the origin asked).
  const linked = await sameInRealmAsOnNode(customApiCase('?$select=type,uniquename,isoptional,logicalentityname'));
  assert.equal(linked.local.answer.ok, true, JSON.stringify(linked.local.answer.error));
  assert.deepEqual(linked.local.calls.map((c) => c[0]), ['customApiQuery', 'origin']);
  // One with a paging option is refused in the realm as on Node, with the same words.
  const paged = await sameInRealmAsOnNode(customApiCase('?$select=type,uniquename,isoptional,logicalentityname&$skiptoken=1'));
  assert.equal(paged.local.answer.error.code, 'OPERATION_FAILED');
  assert.match(paged.local.answer.error.message, /incomplete or ambiguous relationship link/);
});

module.exports = { sameInRealmAsOnNode };

// --- language.list ---------------------------------------------------------------------------------------------------------
test('language.list in a bare V8 host reads what it reads on Node and answers the same, names from the host or none', async () => {
  const names = { 'en-US': 'English (United States)', 'ar-SA': 'Arabic (Saudi Arabia)' };
  const seen = await sameInRealmAsOnNode({
    op: 'language.list',
    input: {},
    methods: { async: ['environmentLanguages'], sync: ['languageName'] },
    answer: (name, args) => (name === 'environmentLanguages' ? { baseLanguage: 1033, provisioned: [1033, 1025, 4096], available: [1033, 1025, 1036] } : names[args[0]]),
  });
  assert.equal(seen.local.answer.ok, true, JSON.stringify(seen.local.answer.error));
  assert.deepEqual(seen.local.answer.result.summary, ['1033 en-US — RTL: No', '1025 ar-SA — RTL: Yes', '4096 unknown — RTL: unknown']);
  assert.deepEqual(seen.local.calls.map((c) => c[0]), ['environmentLanguages', 'languageName', 'languageName', 'languageName']);
});

// --- table.list ------------------------------------------------------------------------------------------------------------
test('table.list in a bare V8 host reads what it reads on Node — one read per term, the custom option passed through — and answers the same', async () => {
  const rows = { acc: [{ logicalName: 'account', schemaName: 'Account', displayName: 'Account', isCustom: false }, { logicalName: 'cr_accent', schemaName: 'cr_Accent', isCustom: true }], cr: [{ logicalName: 'cr_accent', schemaName: 'cr_Accent', isCustom: true }] };
  const seen = await sameInRealmAsOnNode({
    op: 'table.list',
    input: { terms: ['acc', 'cr'], type: 'custom' },
    methods: { async: ['findTables'], sync: [] },
    answer: (name, args) => rows[args[0]].filter((r) => !args[1] || r.isCustom),
  });
  assert.equal(seen.local.answer.ok, true, JSON.stringify(seen.local.answer.error));
  assert.deepEqual(seen.local.answer.result.tables.map((t) => t.logicalName), ['cr_accent']);
  assert.deepEqual(seen.local.calls, [['findTables', 'acc', { customOnly: true }], ['findTables', 'cr', { customOnly: true }]]);
});

// --- solution.inspect ------------------------------------------------------------------------------------------------------
// Its port hands out objects, not JSON: the environment's HttpClient and an SDK over the read-only wrapper the operation makes of it.
// The SDK here is one stand-in, the same source on both sides (evaluated in the realm, called directly on Node), that reads through the
// client it is handed — so what the proof compares is the engine's half: the port calls, the wrapper's GETs (answered from outside as
// JSON text), a write refused before it leaves, and the answer.
function inspectSdk(client) {
  return {
    getSolution: async (name) => { const got = await client.get(`solutions?$filter=uniquename eq '${name}'`); return got.data.value[0]; },
    initWorkspace: async () => {},
    fetchSolution: async (id) => {
      const page = await client.get(`solutioncomponents?$filter=_solutionid_value eq ${id}`);
      await client.patch(`solutions(${id})`, {}).catch(() => {});
      return { summaries: page.data.value, skipped: [{ componentId: 't1', componentType: 1, reason: 'unsupported' }, { componentId: 'x1', componentType: 300, reason: 'failed', error: { statusCode: 500, message: 'the service quoted a value' } }] };
    },
  };
}

function composeInspect(engineApi, outer, makeInspectSdk) {
  const calls = [];
  const client = {
    get: (url) => { calls.push(['get', url]); return outer.call('get', JSON.stringify([url])).then((t) => JSON.parse(t)); },
    patch: (url) => { calls.push(['patch', url]); return Promise.resolve({}); },
  };
  const environment = {
    sdkHttpClient: () => { calls.push(['sdkHttpClient']); return client; },
    makeSdk: (readOnly) => { calls.push(['makeSdk', readOnly === client ? 'the bare client' : 'a wrapper']); return makeInspectSdk(readOnly); },
  };
  const engineFor = (profile, bound) => engineApi.createEngine(bound ? { environment } : {}, {
    profile, capabilities: bound ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: { pluginVersion: '0.0.0-test' } },
  });
  return {
    run: (profile, input, bound) => engineFor(profile, bound).run({ op: 'solution.inspect', input: JSON.parse(input) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('solution.inspect in a bare V8 host reads through the read-only wrapper as on Node, refuses the write unsent, and answers the same', async () => {
  const rows = { solutions: { value: [{ solutionId: 's1', uniqueName: 'ContosoCore', friendlyName: 'Core', version: '1.0.0.0', isManaged: false, publisherUniqueName: 'contoso' }] }, solutioncomponents: { value: [{ type: 'form', id: 'f1', name: 'Main', entityLogicalName: 'account' }, { type: 'gadget', id: 'g1', name: 'G' }] } };
  const answerGet = (url) => ({ data: rows[url.split('?')[0]] });
  const realms = engineRealm({ root: engineDir });
  const inRealmSdk = realms.realm.evaluate(`(${inspectSdk.toString()})`, { filename: 'inspect-sdk.js', owner: 'driver' });
  const driver = realms.realm.evaluate(`(${composeInspect.toString()})`, { filename: 'inspect-compose.js', owner: 'driver' })(
    realms.engineApi, realms.bridge.toInner({ call: (name, argsText) => Promise.resolve(JSON.stringify(answerGet(JSON.parse(argsText)[0]))) }), inRealmSdk);
  const onNodeDriver = composeInspect(REGISTERED.engine, { call: (name, argsText) => Promise.resolve(JSON.stringify(answerGet(JSON.parse(argsText)[0]))) }, inspectSdk);
  const input = JSON.stringify({ solution: 'ContosoCore', includeArtifacts: true });
  for (const profile of ['local', 'hosting']) {
    const onNode = JSON.parse(await onNodeDriver.run(profile, input, true));
    const nodeCalls = JSON.parse(onNodeDriver.calls());
    assert.deepEqual(JSON.parse(await driver.run(profile, input, true)), onNode, profile);
    assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, `${profile}: the port and client calls`);
    assert.deepEqual(nodeCalls.map((c) => c[0]), ['sdkHttpClient', 'makeSdk', 'get', 'get'], `${profile}: the write never reaches the client`);
    assert.equal(nodeCalls[1][1], 'a wrapper');
    if (profile === 'local') {
      assert.equal(onNode.result.ok, false);
      assert.deepEqual(onNode.result.cost, { gets: 2, refusedWrites: 1 });
      assert.deepEqual(onNode.result.inventory.unknownKinds, ['gadget']);
      assert.doesNotMatch(JSON.stringify(onNode), /quoted a value/);
    } else {
      assert.deepEqual(onNode.result, { ok: false, solution: true, inventory: { supportedKinds: [...SUPPORTED_KINDS], byKind: true, artifacts: 2, notExpanded: 1, skipped: 1, unknownKinds: 1, complete: false, limits: [...LIMITS] }, cost: { gets: 2, refusedWrites: 1 } });
    }
    const unbound = JSON.parse(await driver.run(profile, input, false));
    assert.equal(unbound.error.code, 'CAPABILITY_UNAVAILABLE');
    assert.match(JSON.stringify(unbound.error), /environment/);
    assert.deepEqual(JSON.parse(driver.calls()), [], `${profile}: no call before the refusal`);
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});

// --- spec.writeDoc ---------------------------------------------------------------------------------------------------------
// Its I/O is the files port (the spec read, the document written) and, with an envUrl, the environment's readAppAccess: each call is
// recorded and answered from outside as JSON text, the write included, so the document the realm writes is compared with Node's.
function composeWriteDoc(engineApi, outer) {
  const calls = [];
  const relay = (name) => (...args) => { calls.push([name, ...args]); const t = outer.callSync(name, JSON.stringify(args)); return t === undefined ? undefined : JSON.parse(t); };
  const files = {};
  for (const name of ['resolve', 'dirname', 'join', 'readText', 'safeDir', 'writeSafe']) files[name] = relay(name);
  const environment = { readAppAccess: (...args) => { calls.push(['readAppAccess', ...args]); return outer.call('readAppAccess', JSON.stringify(args)).then((t) => JSON.parse(t)); } };
  const engineFor = (profile, bound) => engineApi.createEngine(bound ? { files, environment } : {}, {
    profile, capabilities: bound ? ['files', 'environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: { pluginVersion: '0.0.0-test' } },
  });
  return {
    run: (profile, input, bound) => engineFor(profile, bound).run({ op: 'spec.writeDoc', input: JSON.parse(input) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('spec.writeDoc in a bare V8 host reads the spec and the app\'s roles, and writes the same document, as on Node; hosting refuses it unread', async () => {
  const spec = { schemaVersion: 2, app: { name: 'Contoso', uniqueName: 'contoso_app' }, personas: [{ persona: 'Agent' }], tables: [] };
  const answers = {
    resolve: ([p]) => (p.startsWith('/') ? p : `/work/${p}`),
    dirname: ([p]) => p.slice(0, p.lastIndexOf('/')),
    join: (parts) => parts.join('/'),
    readText: () => JSON.stringify(spec),
    safeDir: () => undefined,
    writeSafe: () => undefined,
  };
  const outer = {
    callSync: (name, argsText) => { const v = answers[name](JSON.parse(argsText)); return v === undefined ? undefined : JSON.stringify(v); },
    call: () => Promise.resolve(JSON.stringify({ state: 'present', appUnique: 'contoso_app', roles: [{ roleId: 'r1', name: 'Agent', managed: false }] })),
  };
  const realms = engineRealm({ root: engineDir });
  const driver = realms.realm.evaluate(`(${composeWriteDoc.toString()})`, { filename: 'write-doc-compose.js', owner: 'driver' })(realms.engineApi, realms.bridge.toInner(outer));
  const onNodeDriver = composeWriteDoc(REGISTERED.engine, outer);
  for (const input of [{ specFile: 'app/app-spec.json', envUrl: ORIGIN }, { specFile: 'app/app-spec.json', out: 'docs/plan.md' }]) {
    const text = JSON.stringify(input);
    const onNode = JSON.parse(await onNodeDriver.run('local', text, true));
    const nodeCalls = JSON.parse(onNodeDriver.calls());
    assert.equal(onNode.ok, true, JSON.stringify(onNode.error));
    assert.deepEqual(JSON.parse(await driver.run('local', text, true)), onNode);
    assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, 'the files and environment calls, the document written included');
    const written = nodeCalls.find((c) => c[0] === 'writeSafe');
    assert.equal(written[1], onNode.result.docPath);
    assert.equal(Buffer.byteLength(written[2], 'utf8'), onNode.result.bytes);
    // Hosting has it off, and a local host with no files port is refused naming it — both before any call, in the realm as on Node.
    const hosted = JSON.parse(await driver.run('hosting', text, true));
    assert.equal(hosted.error.code, 'NOT_ENABLED_IN_PROFILE');
    const unbound = JSON.parse(await driver.run('local', text, false));
    assert.equal(unbound.error.code, 'CAPABILITY_UNAVAILABLE');
    assert.match(JSON.stringify(unbound.error), /files/);
    assert.deepEqual(JSON.parse(driver.calls()), []);
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});

// --- promotion.plan --------------------------------------------------------------------------------------------------------
// Its ports: the files (the package's bytes, the settings and requirements texts — answered from outside as JSON text, the bytes
// made a Uint8Array in the realm), each environment's HttpClient, an SDK over the read-only wrapper, and the host's codec. The SDK
// and the codec are stand-ins, the same source on both sides: the SDK reads through the client it is handed and attempts a write,
// and the codec's encoding reaches a GET, so the comparison covers the engine's half — the port calls in order, the wrapper's GETs,
// the write refused before it leaves, and the answer.
function promotionSdk(readOnly, side) {
  return {
    async planPromotion(source, input) {
      await readOnly.post('ImportSolution', {}).catch(() => {});
      await readOnly.get(`WhoAmI?side=${side}&source=${source.side}&package=${input.packageBase64}&values=${input.values.length}`);
      return { outcome: 'refused', importKind: 'undetermined', planDigest: 'd'.repeat(64), package: { solutionUniqueName: 'ContosoTickets' },
        intent: { appUniqueName: input.appUniqueName, mode: 'managed', values: input.values, connections: input.connections, settingOverrides: [], overwriteUnmanagedCustomizations: false, publishWorkflows: false, acknowledgeNonAtomicImport: input.acknowledgeNonAtomicImport, publishApp: false },
        problems: [{ code: 'PROMOTION_COVERAGE_GAP', phase: 'preflight', blocking: true, message: 'the service quoted a value' }],
        coverage: [], steps: [], reads: { getAttempts: 1 }, requirements: [] };
    },
  };
}
const standInCodec = () => ({ encodeBase64: (bytes) => `${bytes.length}bytes`, inflateRaw: () => { throw new Error('not used'); }, sha256: () => { throw new Error('not used'); } });

function composePromotion(engineApi, outer, makePromotionSdk, makeCodec) {
  const calls = [];
  const client = (side) => ({
    get: (url) => { calls.push([`${side} get`, url]); return outer.call('get', JSON.stringify([url])).then((t) => JSON.parse(t)); },
    post: (url) => { calls.push([`${side} post`, url]); return Promise.resolve({}); },
  });
  const clients = { source: client('source'), target: client('target') };
  const files = {
    readBytes: (p) => { calls.push(['readBytes', p]); return new Uint8Array(JSON.parse(outer.callSync('readBytes', JSON.stringify([p])))); },
    readText: (p) => { calls.push(['readText', p]); return JSON.parse(outer.callSync('readText', JSON.stringify([p]))); },
  };
  const environment = {
    sdkHttpClient: (side) => { calls.push(['sdkHttpClient', side]); return clients[side]; },
    makeSdk: (readOnly, side) => { calls.push(['makeSdk', readOnly === clients[side] ? 'the bare client' : 'a wrapper', side]); return { side, ...makePromotionSdk(readOnly, side) }; },
    promotionCodec: () => { calls.push(['promotionCodec']); return makeCodec(); },
  };
  const engineFor = (profile, bound) => engineApi.createEngine(bound ? { files, environment } : {}, {
    profile, capabilities: bound ? ['files', 'environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: { pluginVersion: '0.0.0-test' } },
  });
  return {
    run: (profile, input, bound) => engineFor(profile, bound).run({ op: 'promotion.plan', input: JSON.parse(input) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('promotion.plan in a bare V8 host reads the files, then both environments through read-only wrappers, as on Node; the write is refused unsent', async () => {
  const stored = { 'pkg.zip': [80, 75, 3, 4], 'settings.json': '\uFEFF{"EnvironmentVariables":[{"SchemaName":"contoso_A","Value":"v"}]}', 'requirements.json': '[]' };
  const outer = {
    callSync: (name, argsText) => JSON.stringify(stored[JSON.parse(argsText)[0]]),
    call: () => Promise.resolve(JSON.stringify({ status: 200, data: {} })),
  };
  const realms = engineRealm({ root: engineDir });
  const evaluate = (fn, filename) => realms.realm.evaluate(`(${fn.toString()})`, { filename, owner: 'driver' });
  const driver = evaluate(composePromotion, 'promotion-compose.js')(realms.engineApi, realms.bridge.toInner(outer), evaluate(promotionSdk, 'promotion-sdk.js'), evaluate(standInCodec, 'promotion-codec.js'));
  const onNodeDriver = composePromotion(REGISTERED.engine, outer, promotionSdk, standInCodec);
  const input = JSON.stringify({ package: 'pkg.zip', app: 'contoso_Tickets', settings: 'settings.json', requirements: 'requirements.json', acknowledgeNonAtomicImport: true });
  for (const profile of ['local', 'hosting']) {
    const onNode = JSON.parse(await onNodeDriver.run(profile, input, true));
    const nodeCalls = JSON.parse(onNodeDriver.calls());
    assert.equal(onNode.ok, true, JSON.stringify(onNode.error));
    assert.deepEqual(JSON.parse(await driver.run(profile, input, true)), onNode, profile);
    assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, `${profile}: the port and client calls`);
    assert.deepEqual(nodeCalls, [['readBytes', 'pkg.zip'], ['readText', 'settings.json'], ['readText', 'requirements.json'], ['sdkHttpClient', 'source'], ['sdkHttpClient', 'target'], ['promotionCodec'], ['makeSdk', 'a wrapper', 'target'], ['makeSdk', 'a wrapper', 'source'], ['target get', 'WhoAmI?side=target&source=source&package=4bytes&values=1']], `${profile}: the write never reaches the client`);
    assert.equal(onNode.result.writeAttempts, 1);
    if (profile === 'local') assert.equal(onNode.result.plan.intent.appUniqueName, 'contoso_Tickets');
    else assert.doesNotMatch(JSON.stringify(onNode), /contoso_Tickets|ContosoTickets|quoted a value/);
    const unbound = JSON.parse(await driver.run(profile, input, false));
    assert.equal(unbound.error.code, 'CAPABILITY_UNAVAILABLE');
    assert.deepEqual(JSON.parse(driver.calls()), [], `${profile}: no call before the refusal`);
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});
