'use strict'; // @test area=hosts layer=root kind=behaviour
// The hosted engine needs no URL parser from its host. The hosted single script (scripts/host/bundle-engine.js of engine/index.js, byte for
// byte what a hosting worker is given) is evaluated in a strict V8 realm with NO host global at all (helpers/strict-realm.js, mode 'throw':
// ECMAScript's built-ins only — no URL, no timer, no crypto, no console), and composed with the url service it exports itself,
// `createEngineUrl()` (engine/support/url-parse.js). Every run is under the HOSTING profile and is compared with the same run on Node, whose
// url service is Node's WHATWG parser (helpers/node-url-facts.js):
//   - spec.validate (on in the registered hosting profile), for specs whose sitemap links the contract judges through the parser: http(s)
//     links that pass, and `javascript:`, `file:`, a relative and a malformed link that do not;
//   - app.verify. Its hosting cell is 'later' in the registered profile and stays so (asserted below); these runs use the hosting profile
//     with that one cell opened in a COPY of the engine folder (helpers/registered-engine.js `hostingOn`), bundled the same way. A spec
//     whose links the contract does not take is refused before the environment is touched. Every recorded verify pass
//     (scripts/tests/golden/verify-spec-goldens.json.gz) is run through app.verify: the environment's comparison pass is the engine's own
//     verifier (engine/verify/verify-spec.js, with the app-scope AI proof of engine/features/app/ai-app-settings.js), bundled into the same
//     realm and run over the record's reads (helpers/verify-goldens-replay.js) with the spec and options the engine composed. A pass the
//     hosting profile admits reports what it recorded, taking every recorded read, in the recorded order, and every recorded port answer;
//     a pass it does not admit is refused before anything is read. The reader the engine builds over the SDK session is handed to the
//     comparison pass and checked to be one; the records are taken at the reader's surface, so the recorded read stands in for it.
// A link outside the engine's grammar (an internationalised host, which Node accepts) is refused in the realm — the parser fails closed, so
// the contract calls it no http(s) URL — and that is the only difference. The realms record no reach outside the language.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { bundleEngine } = require('../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const node = require('../../../../../plugins/model-apps/engine/index.js');
const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
const { version: PLUGIN_VERSION } = require('../../../../../plugins/model-apps/.plugin/plugin.json');
const { createStrictRealm } = require('./helpers/strict-realm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { caseEnvironment } = require('./helpers/verify-case-environment.js');
const { registeredEngine } = require('./helpers/registered-engine.js');
const replayKit = require('./helpers/verify-goldens-replay.js');

const ENV = 'https://contoso.crm.dynamics.com';
const LINKS_OK = ['https://contoso.example/help', 'http://intranet.contoso.example:8080/a/b?x=1#top', 'https://10.0.0.1/status'];
const LINKS_REFUSED = ['javascript:alert(1)', 'file:///c:/x', '/relative/only', 'https://exa mple.com/'];
const IDN = 'https://bücher.example/';
const GOLDENS = path.join(__dirname, '..', '..', 'scripts', 'tests', 'golden', 'verify-spec-goldens.json.gz');
const RECORDS = JSON.parse(zlib.gunzipSync(fs.readFileSync(GOLDENS)).toString('utf8')).records;
const specWith = (urls) => ({
  solution: { uniqueName: 'ContosoOrders', publisherPrefix: 'contoso' },
  app: { name: 'Orders', tables: ['contoso_order'] },
  entities: [{ schemaName: 'contoso_order', displayName: 'Order', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  forms: [], views: [], charts: [],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [
    { entity: 'contoso_order', title: 'Orders' },
    ...urls.map((url, i) => ({ url, title: `Link ${i}` })),
  ] }] }] },
});
const verifyInput = (spec) => ({ spec, env: ENV, specPath: '/apps/orders/app-spec.json', workspaceDir: '/apps/orders/.maker-workspace' });

// Written to run in either realm: it names nothing outside its arguments but JSON. `url` is the url service the engine is composed with.
// spec.validate runs with no ports; app.verify over helpers/verify-case-environment.js, whose verify pass is never reached by these specs
// in the realm (the contract refuses them first) and is reached on Node only by the internationalised host, which the test notes as such.
function composeRun(E, url, makeEnvironment, pluginVersion) {
  'use strict';
  return function run(requestText) {
    const request = JSON.parse(requestText);
    const calls = [];
    const services = { url, facts: { pluginVersion } };
    const engine = request.op === 'app.verify'
      ? E.createEngine({ environment: makeEnvironment({ report: { ok: true, checks: [], missing: [] } }, calls), files: {} }, { profile: 'hosting', capabilities: ['environment', 'files'], services })
      : E.createEngine({}, { profile: 'hosting', capabilities: [], services });
    return engine.run({ op: request.op, input: request.input }).then((answer) => JSON.stringify({ answer, calls: calls.map(([member]) => member) }));
  };
}

// Written to run in either realm, as composeRun is. Runs one recorded verify pass through app.verify under the hosting profile: `kit` is
// { verify, ai, replay } — the engine's verifier, its AI proof and the replay helper, all of the same realm as `E`. Answers, as JSON, the
// engine's answer, the environment members the run called, what the comparison pass answered (encoded as the record is) and the record's
// read and port logs.
function composeReplay(E, kit, url, makeEnvironment, pluginVersion) {
  'use strict';
  const wait = () => Promise.resolve();
  return function replayRecord(recordText) {
    const rec = JSON.parse(recordText);
    const { encode, decode, replayRead, memoryPorts } = kit.replay;
    const memory = memoryPorts(rec);
    const { verifySpec } = kit.verify.createVerifySpec({
      ...memory.ports,
      aiSettings: { proveAppOverride: (read, id, setting, opts) => kit.ai.proveAppOverride(read, id, setting, opts, wait) },
    });
    const { read, log } = replayRead(rec);
    const calls = [];
    const environment = makeEnvironment({}, calls);
    let pass = null;
    // The host's comparison pass: the engine's verifier over the recorded reads, handed the spec and the options the engine composed.
    environment.verifySpec = (spec, reader, options) => {
      calls.push(['verifySpec:' + (reader !== null && typeof reader === 'object' ? 'object' : typeof reader)]);
      return verifySpec(spec, read, options).then(
        (report) => { pass = { report: encode(report) }; return report; },
        (error) => { pass = { error: encode(error) }; throw error; });
    };
    const opts = decode(rec.opts);
    const languageCode = opts && typeof opts.languageCode === 'number' ? { languageCode: opts.languageCode } : {};
    const engine = E.createEngine({ environment, files: {} }, { profile: 'hosting', capabilities: ['environment', 'files'], services: { url, facts: { pluginVersion } } });
    return engine.run({ op: 'app.verify', input: { spec: decode(rec.spec), env: 'https://contoso.crm.dynamics.com', specPath: '/apps/orders/app-spec.json', workspaceDir: '/apps/orders/.maker-workspace', ...languageCode } })
      .then((answer) => JSON.stringify({ answer, calls: calls.map(([member]) => member), pass, order: log.order, mismatches: log.mismatches, unused: log.unused(), left: memory.left() }));
  };
}

// The hosted single script as registered, for spec.validate and the negative control.
const bundle = bundleEngine();
const realm = createStrictRealm({ mode: 'throw' });
const hostedEngine = realm.evaluate(bundle.code, { filename: 'hosted-engine.bundle.js', owner: 'engine', modules: bundle.modules });
const inRealm = realm.evaluate(`(${composeRun})`, { filename: 'hosted-url-driver.js', owner: 'driver' })(
  hostedEngine, hostedEngine.createEngineUrl(), realm.evaluate(`(${caseEnvironment})`, { filename: 'verify-case-environment.js', owner: 'driver' }), PLUGIN_VERSION);
const onNode = composeRun(node, { parse: (text, base) => nodeUrlFacts(text, base) }, caseEnvironment, PLUGIN_VERSION);

// The same, from a copy of the engine folder whose hosting profile has app.verify's cell on, with the engine's verifier and the replay
// helper evaluated in the same realm (the helper is a CommonJS file that requires nothing; it is wrapped as one).
const opened = registeredEngine({ hostingOn: ['app.verify'] });
const verifyBundle = bundleEngine({ root: opened.engineDir });
const verifierBundle = bundleEngine({ root: opened.engineDir, entries: { verify: 'verify/verify-spec.js', ai: 'features/app/ai-app-settings.js' } });
const verifyRealm = createStrictRealm({ mode: 'throw' });
const verifyEngine = verifyRealm.evaluate(verifyBundle.code, { filename: 'hosted-engine-verify-open.bundle.js', owner: 'engine', modules: verifyBundle.modules });
const verifier = verifyRealm.evaluate(verifierBundle.code, { filename: 'engine-verifier.bundle.js', owner: 'engine', modules: verifierBundle.modules });
const replaySource = fs.readFileSync(path.join(__dirname, 'helpers', 'verify-goldens-replay.js'), 'utf8');
const realmReplayKit = verifyRealm.evaluate(`(function () { const module = { exports: {} }; (function (exports, require, module) {${replaySource}\n})(module.exports, null, module); return module.exports; })()`,
  { filename: 'verify-goldens-replay.js', owner: 'driver' });
const realmCase = verifyRealm.evaluate(`(${caseEnvironment})`, { filename: 'verify-case-environment.js', owner: 'driver' });
const verifyInRealm = verifyRealm.evaluate(`(${composeRun})`, { filename: 'hosted-url-driver.js', owner: 'driver' })(
  verifyEngine, verifyEngine.createEngineUrl(), realmCase, PLUGIN_VERSION);
const verifyOnNode = composeRun(opened.engine, { parse: (text, base) => nodeUrlFacts(text, base) }, caseEnvironment, PLUGIN_VERSION);
const replayInRealm = verifyRealm.evaluate(`(${composeReplay})`, { filename: 'hosted-verify-replay.js', owner: 'driver' })(
  verifyEngine, { verify: verifier.verify, ai: verifier.ai, replay: realmReplayKit }, verifyEngine.createEngineUrl(), realmCase, PLUGIN_VERSION);
const replayOnNode = composeReplay(opened.engine, {
  verify: require(path.join(opened.engineDir, 'verify', 'verify-spec.js')),
  ai: require(path.join(opened.engineDir, 'features', 'app', 'ai-app-settings.js')),
  replay: replayKit,
}, { parse: (text, base) => nodeUrlFacts(text, base) }, caseEnvironment, PLUGIN_VERSION);

const both = async (request, realmRun = inRealm, nodeRun = onNode) => [JSON.parse(await realmRun(JSON.stringify(request))), JSON.parse(await nodeRun(JSON.stringify(request)))];
const bothVerify = (input) => both({ op: 'app.verify', input }, verifyInRealm, verifyOnNode);
// How many problems a run reported: under the hosting profile spec.validate answers a count of its errors and app.verify refuses an invalid
// spec with a count of its findings (no text). The specs here have no problem but their links.
const refused = (answer) => (answer.op === 'spec.validate' ? answer.result.errors.count
  : answer.error && answer.error.code === 'SPEC_INVALID' ? answer.error.details.count : 0);

test.after(async () => {
  for (const [name, r] of [['registered', realm], ['app.verify opened', verifyRealm]]) {
    await r.drain();
    assert.deepEqual(r.leaks(), [], `the hosted engine (${name}) reached outside the language in a realm with no host global`);
  }
});

test('the hosted engine bundle carries its own URL parser', () => {
  assert.equal(typeof hostedEngine.createEngineUrl, 'function');
  assert.ok(bundle.modules.some((m) => m.path === 'support/url-parse.js'), 'engine/support/url-parse.js is in the hosted single script');
});

test('app.verify stays closed in the registered hosting profile; these runs open it in a copy, and only it', () => {
  assert.equal(PROFILES.hosting.operations['app.verify'], 'later');
  const copy = JSON.parse(fs.readFileSync(path.join(opened.engineDir, 'profiles', 'hosting.json'), 'utf8'));
  assert.equal(copy.operations['app.verify'], 'on');
  assert.deepEqual({ ...copy.operations, 'app.verify': 'later' }, PROFILES.hosting.operations);
  assert.deepEqual(copy.features, PROFILES.hosting.features);
});

test('spec.validate answers in a realm with no host global, over the engine\'s own parser, as on Node', async () => {
  const [ok, okNode] = await both({ op: 'spec.validate', input: { spec: specWith(LINKS_OK) } });
  assert.deepEqual(ok, okNode);
  assert.equal(ok.answer.result.ok, true, JSON.stringify(ok.answer));
  assert.equal(refused(ok.answer), 0);
  const [bad, badNode] = await both({ op: 'spec.validate', input: { spec: specWith(LINKS_REFUSED) } });
  assert.deepEqual(bad, badNode);
  assert.equal(refused(bad.answer), LINKS_REFUSED.length, JSON.stringify(bad.answer));
});

test('app.verify refuses a spec whose links the contract does not take before it touches the environment, in the realm as on Node', async () => {
  const [bad, badNode] = await bothVerify(verifyInput(specWith(LINKS_REFUSED)));
  assert.deepEqual(bad, badNode);
  assert.equal(refused(bad.answer), LINKS_REFUSED.length, JSON.stringify(bad.answer));
  assert.deepEqual(bad.calls, []);
});

// The recorded passes the hosting profile admits, by source, one entry per record (49; `memory-budget verify#1` names three).
// Each must stay admitted and replay as recorded, so a pass that stops replaying fails by name; a newly admitted pass is welcome.
const ADMITTED = Object.freeze([
  'form-field-flags-real-bundle.test.js#10', 'form-reconcile-roundtrip-real-bundle.test.js#1',
  'form-subgrid-placement-real-bundle.test.js#10', 'form-subgrid-placement-real-bundle.test.js#11',
  'form-subgrid-placement.test.js#21', 'form-subgrid-placement.test.js#24', 'form-subgrid-placement.test.js#26',
  'form-subgrid-placement.test.js#30', 'form-timeline-real-bundle.test.js#39', 'form-timeline-real-bundle.test.js#41',
  'form-timeline-real-bundle.test.js#47', 'form-timeline-real-bundle.test.js#57', 'form-timeline-real-bundle.test.js#59',
  'form-timeline-real-bundle.test.js#63', 'form-timeline-real-bundle.test.js#65', 'form-timeline-real-bundle.test.js#71',
  'form-timeline-real-bundle.test.js#75', 'form-timeline-real-bundle.test.js#77', 'memory-budget verify#1',
  'memory-budget verify#1', 'memory-budget verify#1', 'verify-compile-roundtrip-real-bundle.test.js#10',
  'verify-model-app.test.js#111', 'verify-model-app.test.js#15', 'verify-spec.test.js#196', 'verify-spec.test.js#221',
  'verify-spec.test.js#224', 'verify-spec.test.js#234', 'verify-spec.test.js#237', 'verify-spec.test.js#257',
  'verify-spec.test.js#263', 'verify-spec.test.js#293', 'verify-spec.test.js#307', 'verify-spec.test.js#314',
  'verify-spec.test.js#315', 'verify-spec.test.js#332', 'verify-spec.test.js#333', 'verify-spec.test.js#335',
  'verify-spec.test.js#338', 'verify-spec.test.js#340', 'verify-spec.test.js#343', 'verify-spec.test.js#348',
  'verify-spec.test.js#361', 'verify-spec.test.js#366', 'verify-spec.test.js#374', 'verify-spec.test.js#435',
  'view-filter-labels.test.js#13', 'view-filter-labels.test.js#14', 'view-filter-labels.test.js#23',
]);

test('app.verify runs every recorded verify pass through the engine\'s verifier in the realm: what the hosting profile admits reports as recorded, the rest reads nothing', async () => {
  const admitted = [];
  for (const rec of RECORDS) {
    const text = JSON.stringify(rec);
    const got = JSON.parse(await replayInRealm(text));
    const onNodeRun = JSON.parse(await replayOnNode(text));
    assert.deepEqual(got, onNodeRun, `${rec.source}: the realm and Node differ`);
    if (!got.answer.ok) {
      assert.ok(['NOT_ENABLED_IN_PROFILE', 'POLICY_REFUSED', 'SPEC_INVALID'].includes(got.answer.error.code), `${rec.source}: ${JSON.stringify(got.answer.error)}`);
      assert.equal(got.pass, null, `${rec.source}: no comparison pass ran`);
      assert.deepEqual(got.calls, [], `${rec.source}: the environment was not touched`);
      assert.deepEqual(got.order, [], `${rec.source}: nothing was read`);
      continue;
    }
    assert.deepEqual(got.pass, rec.report !== undefined ? { report: rec.report } : { error: rec.error }, `${rec.source}: the verifier answers what it recorded`);
    assert.ok(got.calls.includes('verifySpec:object'), `${rec.source}: the engine handed the comparison pass its reader`);
    assert.deepEqual(got.mismatches, [], `${rec.source}: every read was a recorded one`);
    assert.deepEqual(got.unused, [], `${rec.source}: every recorded read was taken`);
    assert.deepEqual(got.order, rec.order, `${rec.source}: in the recorded order`);
    assert.deepEqual(got.left, [], `${rec.source}: every recorded port answer was taken`);
    const report = replayKit.decode(rec.report);
    assert.equal(got.answer.result.report.ok, report.ok, rec.source);
    assert.equal(got.answer.result.report.checks.length, report.checks.length, rec.source);
    assert.equal(got.answer.result.report.missing, report.missing.length, rec.source);
    admitted.push(rec.source);
  }
  const stopped = [...ADMITTED];
  for (const source of admitted) {
    const at = stopped.indexOf(source);
    if (at !== -1) stopped.splice(at, 1);
  }
  assert.deepEqual(stopped, [], `of the ${ADMITTED.length} passes admitted and replayed before, these no longer are (${admitted.length} of ${RECORDS.length} now)`);
});

test('a link outside the engine\'s grammar (an internationalised host) is refused in the realm, where Node\'s parser accepts it', async () => {
  const [validate, validateNode] = await both({ op: 'spec.validate', input: { spec: specWith([IDN]) } });
  assert.equal(refused(validateNode.answer), 0, 'spec.validate: Node\'s parser accepts the link');
  assert.equal(refused(validate.answer), 1, `spec.validate: the engine's parser refuses it, so the contract does: ${JSON.stringify(validate.answer)}`);
  assert.equal(validate.answer.result.ok, false);
  const [verify, verifyNode] = await bothVerify(verifyInput(specWith([IDN])));
  assert.equal(refused(verifyNode.answer), 0, 'app.verify: Node\'s parser accepts the link, so the run goes on to the environment');
  assert.ok(verifyNode.calls.length > 0);
  assert.equal(refused(verify.answer), 1, `app.verify: the engine's parser refuses it: ${JSON.stringify(verify.answer)}`);
  assert.deepEqual(verify.calls, [], 'app.verify: refused before the environment is touched');
});

test('negative control: the same proof over a bundle whose parser reaches for the host\'s URL fails, naming the global', async () => {
  const head = 'function parseUrl(text, base) {';
  assert.equal(bundle.code.split(head).length, 2, 'the mutant edits the parser\'s entry, once');
  const mutantRealm = createStrictRealm({ mode: 'throw' });
  const mutant = mutantRealm.evaluate(bundle.code.replace(head, `${head} void URL;`), { filename: 'hosted-engine.bundle.js', owner: 'engine', modules: bundle.modules });
  const run = mutantRealm.evaluate(`(${composeRun})`, { filename: 'hosted-url-driver.js', owner: 'driver' })(
    mutant, mutant.createEngineUrl(), mutantRealm.evaluate(`(${caseEnvironment})`, { filename: 'verify-case-environment.js', owner: 'driver' }), PLUGIN_VERSION);
  const request = { op: 'spec.validate', input: { spec: specWith(LINKS_OK) } };
  const realmRun = JSON.parse(await run(JSON.stringify(request)));
  const nodeRun = JSON.parse(await onNode(JSON.stringify(request)));
  assert.notDeepEqual(realmRun, nodeRun, 'the mutant does not answer as the engine does on Node');
  await mutantRealm.drain();
  assert.ok(mutantRealm.leaks().some((leak) => /^read URL at engine\/support\/url-parse\.js:\d+/.test(leak)), mutantRealm.leaks().join(' | '));
});
