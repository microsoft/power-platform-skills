'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The read scripts' operations run in a bare V8 realm with no Node — the engine bundled from an engine folder whose generated
// registry lists them (helpers/registered-engine.js), evaluated in a strict realm that throws on any Node global
// (helpers/strict-sdk-realms.js engineRealm). Each operation's I/O is its environment port, which the command line binds to its own
// Dataverse reads, so the proof is AT THE PORT: in the realm, over in-memory port methods that answer the same recorded texts, the
// operation calls the same methods with the same arguments in the same order and answers the same envelope as on Node — under the
// `local` profile (full diagnostics) and the `hosting` one (safe) — and leaves nothing behind in the realm. The host's collation
// (compareNames) is bound to the same code-unit order on both sides; the url service is Node's WHATWG parser behind the bridge.
// What the command line sends for the same reads is pinned by scripts/tests/reads-pinned.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm } = require('./helpers/strict-sdk-realms.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const { engineDir } = registeredEngine();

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
  const { engine: E } = registeredEngine();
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
