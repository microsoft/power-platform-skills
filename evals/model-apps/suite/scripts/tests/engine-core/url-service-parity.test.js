'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The App Spec contract's URL rules (an iframe tile's or a sitemap subarea's http(s) URL, a page binding's dataset) were decided by
// Node's `new URL`, bound in scripts/host/contract-host.js. The engine instead takes the host's parser once, as its url service
// (engine/ports/url.js; scripts/host/node/url.js on Node), and hands the contract `contractParse` over it. The two must answer
// alike, or a spec the command line accepted today would be judged differently by the engine. This holds them together:
//   - on every URL the plugin's fixtures, samples, evaluation specs and tests contain, and every text the contract hands its
//     parser while it judges the recorded spec corpus, plus forms that parsers are known to disagree on: each fact the same,
//     and a refusal where `new URL` throws;
//   - on the recorded corpus itself: every spec judged under every validation profile gets the same verdict either way.
const { PLUGIN_ROOT, TESTS_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseUrl: bindingParse } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { takeUrl, contractParse } = require('../../../../../../plugins/model-apps/engine/ports/url.js');
const contract = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { VALIDATION_PROFILES } = require('../../../../../../plugins/model-apps/engine/operations/spec-validate.js');
const { readCorpus } = require('../helpers/app-spec-contract-corpus.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const REPO = path.join(REPO_ROOT, '.');
const FACTS = ['href', 'origin', 'protocol', 'username', 'password', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'];

const serviceParse = contractParse(takeUrl(createNodeUrl()).port);
const pluginVersion = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.plugin', 'plugin.json'), 'utf8')).version;

// The forms the URL Standard treats specially and hand-written parsers get wrong; each must be answered as `new URL` does.
const ODD = [
  'https://user:pass@contoso.example/x', 'https://user@contoso.example', 'https://:pass@contoso.example', 'https://@contoso.example',
  'https:\\\\contoso.example\\a\\b', 'https://contoso.example\\path', '\\\\server\\share', 'HTTPS://CONTOSO.EXAMPLE/A',
  'https://contoso.example/a%2Fb%2fc', 'https://contoso.example/%2e%2E/x', 'https://contoso.example/a/../b/./c', 'https://contoso%2Eexample/',
  'https://contoso.example:443/', 'http://contoso.example:80/', 'https://contoso.example:8443/', 'https://contoso.example:99999/',
  'https://contoso.example?#', 'https://contoso.example/?a=1#h', 'https://[::1]/', 'https://[::1', 'https://127.1/', 'https://0x7f.0.0.1/',
  'https://xn--nxasmq6b.example/', 'https://bücher.example/', 'https://contoso .example/', ' https://contoso.example/ ', 'https://contoso.example/\t\n x',
  '/relative/path', 'relative', './a', '../a', '//contoso.example/a', '?q', '#h', '', ' ', 'https:', 'https:/', 'https://', 'https:contoso.example',
  'javascript:alert(1)', 'data:text/html,hi', 'file:///C:/x', 'mailto:maker@contoso.example', 'ftp://contoso.example/', 'blob:https://contoso.example/x',
  'contoso_/pages/home.html', '$webresource:contoso_/x.html', 'https://contoso.example/' + 'a'.repeat(3000),
];

// Every URL-like literal in a file: a scheme, '://', then anything up to a quote, a space or a closing bracket.
const URL_LITERAL = /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'`<>)\]]*/g;
const SCANNED = [
  path.join(PLUGIN, 'samples'),
  path.join(TESTS_ROOT, 'scripts', 'tests'),
  path.join(TESTS_ROOT, 'engine', 'tests'),
  path.join(REPO, 'evals', 'model-apps'),
];
function literals() {
  const found = new Set();
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!/\.(json|js|md)$/.test(entry.name)) continue;
      for (const match of fs.readFileSync(full, 'utf8').matchAll(URL_LITERAL)) found.add(match[0]);
    }
  };
  for (const dir of SCANNED) walk(dir);
  return found;
}
// What each parser answers for a text: the facts, or 'refused' where it throws.
function viaBinding(text) {
  let url;
  try { url = bindingParse(text); } catch { return 'refused'; }
  return Object.fromEntries(FACTS.map((name) => [name, url[name]]));
}
function viaService(text) {
  let facts;
  try { facts = serviceParse(text); } catch { return 'refused'; }
  return Object.fromEntries(FACTS.map((name) => [name, facts[name]]));
}

// A verdict, or the error a malformed corpus spec throws (some are recorded precisely because the validator throws on them).
function verdict(spec, profile, parseUrl) {
  try { return contract.validateAppSpec(spec, { profile }, { pluginVersion, parseUrl }); } catch (error) { return { threw: String(error && error.message) }; }
}

const corpus = readCorpus();
const specs = corpus.specs.map((text) => JSON.parse(text));

test('the url service answers every URL the fixtures, the tests and the contract use exactly as the Node binding does', () => {
  const texts = new Set([...ODD, ...literals()]);
  // The texts the contract itself hands its parser while it judges the corpus: the inputs that decide a verdict.
  const recording = (text) => { texts.add(text); return bindingParse(text); };
  for (const spec of specs) verdict(spec, 'plan', recording);
  assert.ok(texts.size > 200, `only ${texts.size} URLs found: the scan or the corpus moved`);
  const differ = [];
  for (const text of texts) {
    const [binding, service] = [viaBinding(text), viaService(text)];
    try { assert.deepEqual(service, binding); } catch { differ.push(`${JSON.stringify(text)}: binding ${JSON.stringify(binding)}, service ${JSON.stringify(service)}`); }
  }
  assert.deepEqual(differ, []);
  // The odd forms reach both outcomes, so the comparison is not vacuous.
  assert.ok(ODD.some((text) => viaService(text) === 'refused') && ODD.some((text) => viaService(text) !== 'refused'));
});

test('every corpus spec gets the same verdict under every validation profile from the url service as from the Node binding', () => {
  const differ = [];
  for (const [i, spec] of specs.entries()) {
    for (const profile of VALIDATION_PROFILES) {
      const binding = verdict(spec, profile, bindingParse);
      const service = verdict(spec, profile, serviceParse);
      try { assert.deepEqual(service, binding); } catch { differ.push(`spec ${i} (${profile})`); }
    }
  }
  assert.deepEqual(differ.slice(0, 5), [], `${differ.length} verdicts differ`);
});

// The read hands the same parser to the two places it judges a URL (download-model-app.js readModelApp `services`): a URL subarea's
// link (hydrate-spec.js subAreaToSpec, the contract's isSafeHttpUrl) and a connector binding's dataset (parseDownloadedPages, the
// contract's statableBindings). Each is held to what the Node binding decided there before the read was handed its parser.
const readContract = { appSpec: require('../../../../../../plugins/model-apps/scripts/host/app-spec.js'), pageBindings: require('../../../../../../plugins/model-apps/scripts/host/page-bindings.js') };
const enginePageBindings = require('../../../../../../plugins/model-apps/engine/contract/page-bindings.js');
const { subAreaToSpec } = require('../../../../../../plugins/model-apps/engine/features/app/hydrate-spec.js');
const { readModelApp, nodeReadServices } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const readParse = nodeReadServices().parseUrl;
const connector = (dataset) => [{ logicalName: 'new_weather', connectorId: '/providers/Microsoft.PowerApps/apis/shared_msnweather', dataset, operations: ['CurrentWeather'] }];

test('the read judges every URL a subarea link or a binding dataset could hold as it did with the Node binding', () => {
  const texts = new Set([...ODD, ...literals()]);
  for (const spec of specs) verdict(spec, 'plan', (text) => { texts.add(text); return bindingParse(text); });
  const differ = [];
  const outcomes = { link: new Set(), dataset: new Set() };
  for (const text of texts) {
    const link = [readContract.appSpec.isSafeHttpUrl(text), subAreaToSpec({ type: 'URL', url: text, title: 'T' }, new Map(), new Map(), readParse)];
    const linked = link[1] !== null;
    if (link[0] !== contract.isSafeHttpUrl(text, readParse) || (linked !== (link[0] || !!contract.webResourceNameFromRef(text)))) differ.push(`link ${JSON.stringify(text)}`);
    const binding = readContract.pageBindings.statableBindings('connectorBindings', connector(text));
    const service = enginePageBindings.statableBindings('connectorBindings', connector(text), readParse);
    try { assert.deepEqual(service, binding); } catch { differ.push(`dataset ${JSON.stringify(text)}`); }
    outcomes.link.add(linked);
    outcomes.dataset.add(!binding.problem);
  }
  assert.deepEqual(differ, []);
  // Both consumers reach both outcomes over these texts, so the comparison is not vacuous.
  assert.deepEqual([...outcomes.link].sort(), [false, true]);
  assert.deepEqual([...outcomes.dataset].sort(), [false, true]);
});

// One page and one URL subarea per odd form, read whole twice: once handed the Node binding (what the read decided with before it was
// handed a parser) and once handed the command line's services. Every fact the read answers — the spec, the page files, the warnings,
// the kept and dropped subareas and bindings — is the same.
test('a whole read answers the same handed the Node binding or the command line\'s services', async () => {
  const { pagesApp } = require('../helpers/page-swap.js');
  const { fakeGenpage } = require('../helpers/fake-genpage.js');
  const forms = [...ODD, 'https://contoso.example/data', ''];
  const ids = forms.map((_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
  const read = async (services) => {
    const app = pagesApp(ids, { urls: forms });
    const genpage = fakeGenpage({ pages: ids.map((pageId, i) => ({ pageId, name: `Page ${i}`, connectorBindings: connector(forms[i]) })) });
    return readModelApp(app.sdk, { genpage, outDir: 'HELD-OUT-FOLDER', appId: app.appId, appUnique: app.appUnique, allowLossy: true }, { services });
  };
  const binding = await read({ parseUrl: bindingParse });
  const service = await read(nodeReadServices());
  assert.equal(binding.ok, true, JSON.stringify(binding).slice(0, 400));
  assert.deepEqual(service, binding);
  // Not vacuous: some links and some bindings are kept, and some are not.
  const links = binding.spec.appShell.areas.flatMap((a) => a.groups.flatMap((g) => g.subAreas)).filter((s) => s.url !== undefined);
  assert.ok(links.length > 0 && binding.droppedSubareas > 0, `kept ${links.length} links, dropped ${binding.droppedSubareas}`);
  const kept = binding.spec.pages.filter((p) => p.connectorBindings).length;
  assert.ok(kept > 0 && kept < forms.length, `kept the bindings of ${kept} of ${forms.length} pages`);
  // ...and a URL is among what is kept in each place, so a read that judged URLs with no parser (which keeps none) cannot pass.
  assert.ok(links.some((s) => s.url === 'https://contoso.example/data'));
  assert.ok(binding.spec.pages.some((p) => p.connectorBindings && p.connectorBindings[0].dataset === 'https://contoso.example/data'));
});

test('a read handed no URL parser is refused before it reads anything', async () => {
  let reads = 0;
  const sdk = new Proxy({}, { get: () => { reads += 1; return async () => ({}); } });
  for (const bag of [undefined, {}, { services: {} }, { services: { parseUrl: 'new URL' } }]) {
    await assert.rejects(readModelApp(sdk, { appId: 'x' }, bag), (error) => error instanceof TypeError && /services\.parseUrl/.test(error.message));
  }
  await assert.rejects(require('../../../../../../plugins/model-apps/engine/features/app/hydrate-spec.js').hydrateSpec({}, undefined), TypeError);
  assert.throws(() => subAreaToSpec({ type: 'URL', url: 'https://contoso.example/' }, new Map(), new Map()), TypeError);
  assert.equal(reads, 0);
});

// The tests above hold the parser to the binding; this one holds the engine to its services. spec.validate and spec.lint
// judge a URL and a version floor only on the facts createEngine was given, and an operation that dropped them would refuse
// every http(s) URL and fail every floor in BOTH profiles alike, so the cross-profile parity eval cannot see it.
test('spec.validate and spec.lint judge URLs and the version floor on the services the engine was given', async () => {
  const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
  const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
  // The declared-dashboard fixture has an https iframe tile and a floor this plugin meets.
  const spec = JSON.parse(fs.readFileSync(path.join(REPO, 'evals', 'model-apps', 'app-builder', 'fixtures', '22-declared-dashboard', 'app-spec.json'), 'utf8'));
  const validate = (engine, input, op = 'spec.validate') => engine.run({ op, input });
  const services = { url: createNodeUrl(), facts: { pluginVersion } };
  const engines = {
    'the Node host': createNodeEngine({ profile: 'local', capabilities: [], env: {} }),
    'hosting given the services': createEngine({}, { profile: 'hosting', services }),
  };
  for (const [name, engine] of Object.entries(engines)) {
    for (const op of ['spec.validate', 'spec.lint']) {
      const answer = await validate(engine, { spec }, op);
      assert.equal(answer.ok && answer.result.ok, true, `${name} ${op}: ${JSON.stringify(answer)}`);
    }
  }
  // The floor is compared with the version the services named, not read some other way.
  const above = await validate(engines['the Node host'], { spec: { ...spec, minimumPluginVersion: '999.0.0' } });
  assert.match(above.result.errors.join('\n'), new RegExp(`the running plugin is ${pluginVersion.replace(/\./g, '\\.')}\\b`));
  // The same spec on other services: a parser that knows no URL and an older plugin each fail their rule, so the answers above are
  // the services' doing.
  const other = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: { parse: () => null }, facts: { pluginVersion: '0.0.1' } } });
  for (const op of ['spec.validate', 'spec.lint']) {
    const errors = (await validate(other, { spec }, op)).result.errors.join('\n');
    assert.match(errors, /iframe tile url must be an http\(s\) URL/, op);
    assert.match(errors, /the running plugin is 0\.0\.1\b/, op);
  }
  // With a service missing, the host cannot judge the spec: a named refusal, never findings that blame the spec.
  for (const [services, missing] of [[undefined, 'url'], [{ url: createNodeUrl() }, 'facts'], [{ url: createNodeUrl(), facts: { pluginVersion: null } }, 'facts']]) {
    for (const op of ['spec.validate', 'spec.lint']) {
      const answer = await validate(createEngine({}, { profile: 'local', diagnostics: 'full', services }), { spec }, op);
      assert.equal(answer.ok, false, `${op} without ${missing}`);
      assert.equal(answer.error.code, 'SERVICE_UNAVAILABLE', `${op} without ${missing}`);
      assert.deepEqual(answer.error.details, { operation: op, service: missing });
    }
  }
  // A service of the wrong shape is refused at construction, not at the first URL.
  assert.throws(() => createEngine({}, { profile: 'hosting', services: { url: {} } }), TypeError);
  assert.throws(() => createEngine({}, { profile: 'hosting', services: { facts: { pluginVersion: 3 } } }), TypeError);
});
