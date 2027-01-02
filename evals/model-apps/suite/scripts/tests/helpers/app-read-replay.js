'use strict';
// app.read REPLAYED FROM THE COMMAND LINE'S OWN DOWNLOAD, for the proofs that compare the registered operation with it
// (scripts/tests/download/strict-app-read.test.js, and the app.read row of the engine parity eval, evals/model-apps/engine).
//
//   recordDownload({ root, spec, guessedPage, orgOptions, seed })
//                                          builds `spec` (default: the kitchen-sink app) into the stateful fake environment
//                                          (fake-lifecycle-org.js), gives its page a navigation, and has download-model-app.js
//                                          main() download it: every request in order with its answer, and the files written.
//                                          `guessedPage` (default true) puts an object literal divided by a number before the
//                                          navigation, which the lexer reads as a regex, so the page needs the parser. Its files go
//                                          under `root`, the caller's to remove (this module loads no test runner, so the eval can
//                                          use it). `orgOptions` go to createLifecycleOrg (`{ fieldSecurity: true }`), and
//                                          `seed(org)` adds rows after the build (a field security profile). A spec with no page
//                                          is downloaded as built. `rewrite(sent, answer)`, when given, answers the download's
//                                          requests instead of the fake (a case that has the service say something else), and
//                                          what it answers is what is recorded. download is the download's options
//                                          (lifecycle-harness.js: { includeCapabilities, allowLossy }).
//   securedApp({ profileName, tableName })  an app with secured columns (its download reads field security), for recordDownload;
//                                          the profile's and the table's display names may be given (a test plants markers in them).
//   pagedApp()                             the kitchen-sink app read in pages, on the SDK's pager and a raw one, for recordDownload.
//   hostAnswering(sent, order, { token })  a memory host (engine/tests/helpers/memory-host.js) answering from the recording
//                                          alone, its http port wrapped in ONE GLOBAL ORDER: the n-th request must be the n-th of
//                                          `order` (the recording's, or another as a negative control) — method, URL, body and
//                                          every header but the token — or it is refused unsent. `token`: the one its tokens
//                                          port hands out (default the memory host's).
//   runInStrictRealm(answering, app, { input })  the engine BUNDLE run in the strict engine realm, the SDK core in a realm of its own
//                                          behind the host adapter (engine/tests/helpers/sdk-marshalling-adapter.js), judged.
//   runInNode(answering, app, { diagnostics, ports, onWarning, input })
//                                          the engine `require`d in Node, over the vendored core loaded in Node (`diagnostics`
//                                          as createEngine takes it; default safe). `ports(ports)`, when given, answers the ports
//                                          the run is handed instead (a case that acts at a port's boundary wraps one of them);
//                                          `onWarning`, when given, is the run's warning hook.
// Both runs are `createEngine(…, { profile: 'local' }).run({ op: 'app.read', input: { app } }, { invocation })` with the same
// ports, a compiler port that counts its loads, and an absolute deadline from the host's clock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./lifecycle-harness.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { ORG, sdkRealm, engineRealm, settleThenJudge } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { createSdkAdapter } = require('../../../engine/tests/helpers/sdk-marshalling-adapter.js');
const { loadVendoredParser } = require('../../../../../../plugins/model-apps/scripts/host/typescript-views.js');
const PLUGIN_VERSION = require('../../../../../../plugins/model-apps/.plugin/plugin.json').version;
// The command line's download of the built app, recorded: its requests in order, each with its answer, and the files it wrote.
async function recordDownload({ root, spec = kitchenSinkSpec(), guessedPage = true, orgOptions = {}, seed = null, expectOk = true, rewrite = null, download = {} }) {
  const org = createLifecycleOrg(orgOptions);
  assert.equal(org.origin, ORG);
  let exchanges = null;
  const harness = createLifecycleHarness(org, root, {
    observer: {
      transport: (request) => async (sent) => {
        const served = await request(sent);
        const answer = exchanges && rewrite ? rewrite(sent, served) : served;
        if (exchanges) {
          exchanges.push({
            method: sent.method, url: sent.url, headers: { ...sent.headers }, body: sent.body === undefined || sent.body === null ? null : Buffer.from(sent.body),
            status: answer.statusCode, replyHeaders: { ...answer.headers }, replyBody: Buffer.isBuffer(answer.body) ? Buffer.from(answer.body) : Buffer.from(String(answer.body), 'utf8'),
          });
        }
        return answer;
      },
    },
  });
  const built = await harness.build(spec);
  assert.ok(built.result && built.result.ok, `the app is built: ${JSON.stringify(built.result && (built.result.steps || built.result))}`);
  const [page] = [...org.pageServer.state.projects.values()];
  if (page) {
    // A navigation to the page itself, after an object literal divided by a number: the lexer reads `/2; … /` as a regex and has to
    // guess, so reading it back needs the parser. Without it, the same navigation the lexer reads alone.
    const lead = guessedPage ? 'const count = {valueOf(){return 12;}}/2; const half = count / 2;' : 'const half = 3;';
    org.pageServer.otherWorkspaceDraft(page.id, 'src/pages/page.tsx', `${lead}\nexport default () => { navigateTo({pageType:"generative", pageId:"${page.id}"}); return half; };\n`);
    org.pageServer.otherWorkspacePublishes(page.id);
  }
  if (seed) seed(org);
  exchanges = [];
  const out = path.join(root, 'download');
  // The command line's own exchanges (it reads through app.read): the registered operation is replayed against what it sent.
  const done = await harness.download(appUniqueName(spec), out, download);
  const sent = exchanges;
  exchanges = null;
  // `expectOk: false` is for a download the command line is expected to fail (a server failure it does not tolerate): recorded as is.
  if (expectOk) assert.ok(done.emitted && done.emitted.ok, `the command line's download: ${done.stderr}`);
  assert.deepEqual(org.unexpected, []);
  const files = {};
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      else files[`${prefix}${entry.name}`] = fs.readFileSync(path.join(dir, entry.name));
    }
  };
  if (fs.existsSync(out)) walk(out, '');
  return { sent, files, emitted: done.emitted, stderr: done.stderr, pageId: page ? page.id : null, app: appUniqueName(spec) };
}

// The request as the global order judges it: method, URL, body, and every header but the token, by lower-cased name.
const headerLines = (headers) => Object.entries(headers || {})
  .map(([name, value]) => `${name.toLowerCase()}: ${[].concat(value).join(', ')}`)
  .filter((line) => !line.startsWith('authorization: '))
  .sort();
const shapeOf = ({ method, url, headers, body }) => JSON.stringify({ method, url, headers: headerLines(headers), body: body ? Buffer.from(body).toString('base64') : null });

// The memory host answering from the recording: every exchange declared on its fake Web API, and its http port's `send` wrapped in
// the global order. `order` is the recording's order of requests, or another (a negative control). `shapes` keeps every request
// it was asked to send, in order, as the order judges it (refused ones included).
function hostAnswering(sent, order = sent, { token } = {}) {
  const host = createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: {} }, staging: {}, ...(token ? { token } : {}) });
  for (const x of sent) {
    host.http.expect({ method: x.method, path: x.url.slice(ORG.length), ...(x.body ? { body: x.body } : {}), reply: { status: x.status, headers: x.replyHeaders, body: x.replyBody } });
  }
  const offOrder = [];
  const auth = [];
  const shapes = [];
  let next = 0;
  const send = host.ports.http.send;
  const ordered = (request) => {
    const at = next;
    next += 1;
    shapes.push(shapeOf(request));
    const header = Object.entries(request.headers || {}).find(([name]) => name.toLowerCase() === 'authorization');
    auth.push(Boolean(header && /^Bearer \S+$/.test([].concat(header[1]).join(''))));
    if (at >= order.length || shapeOf(request) !== shapeOf(order[at])) {
      offOrder.push(`request ${at + 1}: ${request.method} ${request.url}${at < order.length ? `, where the command line sent ${order[at].method} ${order[at].url}` : ', after the last the command line sent'}`);
      return Promise.resolve({ kind: 'not-sent', cause: 'refused-url' });
    }
    return send(request);
  };
  return { host, http: { ...host.ports.http, send: ordered }, offOrder, auth, shapes, sentCount: () => next };
}

// The run, IN THE ENGINE REALM: evaluated there from its source text, so it closes over nothing of this file, answering JSON text.
function driveInEngineRealm(parts) {
  'use strict';
  const { engineApi, url, invocation, pluginVersion, sdkCore } = parts;
  // A host's ports are its glue in the engine's realm, so what they answer is a promise of that realm (the teardown settles only a
  // native promise: anything else is "whether it did its work is unknown"). Across the bridge a host promise is a thenable proxy,
  // so the memory host's ports are seen through this membrane: a function's thenable answer becomes a promise of this realm, every
  // object reached is seen the same way, and a value handed back to the host is the one it gave.
  const seen = new WeakMap();
  const given = new WeakMap();
  const isObject = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');
  const back = (v) => (isObject(v) && given.has(v) ? given.get(v) : v);
  const thenable = (v) => isObject(v) && !ArrayBuffer.isView(v) && typeof v.then === 'function';
  const answer = (v) => (thenable(v) ? new Promise((resolve, reject) => { v.then((x) => resolve(through(x)), reject); }) : through(v));
  function through(v) {
    if (!isObject(v) || ArrayBuffer.isView(v) || Array.isArray(v)) return v;
    if (seen.has(v)) return seen.get(v);
    if (thenable(v)) return answer(v);
    const view = typeof v === 'function'
      ? new Proxy(v, { apply: (fn, self, args) => answer(Reflect.apply(fn, back(self), args.map(back))) })
      : new Proxy(v, {
        get: (target, key) => through(Reflect.get(target, key)),
        getOwnPropertyDescriptor: (target, key) => {
          const d = Reflect.getOwnPropertyDescriptor(target, key);
          return d && 'value' in d ? { ...d, value: through(d.value) } : d;
        },
      });
    seen.set(v, view);
    given.set(view, v);
    return view;
  }
  const ports = {};
  for (const name of Object.keys(invocation.ports)) ports[name] = through(invocation.ports[name]);
  // The sdk port: the host's adapter, already of this realm (see runInRealm).
  ports.sdk = { core: sdkCore, attestation: { sha256: '0'.repeat(64), byteLength: 1 } };
  const local = { ...invocation, ports };
  return async (requestText) => {
    const engine = engineApi.createEngine({}, { profile: 'local', services: { url, facts: { pluginVersion } } });
    return JSON.stringify(await engine.run(JSON.parse(requestText), { invocation: local }));
  };
}

let engineSide = null;
const sharedEngine = () => (engineSide ||= engineRealm());

async function runInStrictRealm(answering, app, { input = {} } = {}) {
  const { realm: outer, sdk, scheduler } = sdkRealm();
  const engine = sharedEngine();
  const { host, http } = answering;
  const ts = loadVendoredParser();
  let loads = 0;
  const compiler = { identity: { name: 'typescript', version: ts.version, sha256: '0'.repeat(64) }, load: async () => { loads += 1; return ts; } };
  const invocation = {
    ports: { ...host.ports, http, compiler },
    target: ORG, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 8 * 1024 * 1024,
    // The app the host opened the read for: the recording's, which the request names by its unique name.
    app: { uniqueName: app },
  };
  const driver = engine.realm.evaluate(`(${driveInEngineRealm.toString()})`, { filename: 'strict-app-read-driver.js', owner: 'driver' });
  const bridged = engine.bridge.toInner({ url: host.ports.url, invocation, pluginVersion: PLUGIN_VERSION });
  const adapter = createSdkAdapter({ realm: engine.realm, bridge: engine.bridge, core: sdk, sdkContext: outer.context });
  const sdkMark = outer.events.length;
  const answer = JSON.parse(await driver({ engineApi: engine.engineApi, url: bridged.url, invocation: bridged.invocation, pluginVersion: PLUGIN_VERSION, sdkCore: adapter.core })(JSON.stringify({ op: 'app.read', input: { ...input, app } })));
  // The core parses the forms and the site map it reads with the XML library it imports, and creates no global for it.
  const verdict = await settleThenJudge({ engine: engine.realm, sdk: outer, sdkMark, scheduler, api: host.http, storageTrail: [], expectedStorage: [], expectedGlobals: [] });
  return { answer, verdict, loads: () => loads };
}

const bytes = (value) => (value === null || value === undefined ? null : Buffer.from(typeof value === 'string' ? Buffer.from(value, 'utf8') : value));


const ATTESTATION = Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 });
let nodeCore = null;
function runInNode(answering, app, { diagnostics, ports: portsOf = null, onWarning, input = {} } = {}) {
  if (!nodeCore) {
    // The Node adapters first, in the order host/sdk-bundle.js loads them.
    require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
    nodeCore = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
  }
  const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
  const { host, http } = answering;
  const ts = loadVendoredParser();
  let loads = 0;
  const compiler = { identity: { name: 'typescript', version: ts.version, sha256: '0'.repeat(64) }, load: async () => { loads += 1; return ts; } };
  const invocation = {
    ports: { ...host.ports, http, compiler, sdk: { core: nodeCore, attestation: ATTESTATION } },
    target: ORG, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 8 * 1024 * 1024,
    // The app the host opened the read for: the recording's, which the request names by its unique name.
    app: { uniqueName: app },
  };
  if (portsOf) invocation.ports = portsOf(invocation.ports);
  const engine = createEngine({}, { profile: 'local', ...(diagnostics ? { diagnostics } : {}), services: { url: host.ports.url, facts: { pluginVersion: PLUGIN_VERSION } } });
  return engine.run({ op: 'app.read', input: { ...input, app } }, { invocation, ...(onWarning ? { onWarning } : {}) }).then((answer) => ({ answer: JSON.parse(JSON.stringify(answer)), loads: () => loads }));
}

// What the memory host staged, as bytes: the spec, the baseline and each page file.
function stagedBytes(host) {
  const staged = host.stagingState();
  return {
    spec: bytes(staged.spec),
    baseline: bytes(staged.baseline),
    tree: Object.fromEntries(Object.keys(staged.tree || {}).sort().map((name) => [name, bytes(staged.tree[name])])),
  };
}
// An app whose download sends the reads a plain one does not (the recorded download never shows them): two secured columns, one
// opened by a custom field security profile, so the download's field-security report reads which profiles open them and then the
// profiles' names (engine/read/app-inventory.js readFieldSecurityProfiles). For recordDownload: `{ root, ...securedApp() }`.
const SECURED_PROFILE = '7a1c0e55-0000-4000-8000-00000000c0a5';
function securedApp({ profileName = 'Contoso Reviewers', tableName = 'Item' } = {}) {
  const spec = {
    schemaVersion: 2, solution: { uniqueName: 'ContosoReview', displayName: 'Review', publisherPrefix: 'contoso' },
    app: { name: 'Review', uniqueName: 'contoso_review' },
    entities: [{
      schemaName: 'contoso_item', displayName: tableName, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [
        { schemaName: 'contoso_salary', displayName: 'Salary', type: 'Text', isSecured: true },
        { schemaName: 'contoso_bonus', displayName: 'Bonus', type: 'Text', isSecured: true },
      ],
    }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
  };
  const seed = (org) => {
    org.seedRow('fieldsecurityprofiles', { fieldsecurityprofileid: SECURED_PROFILE, name: profileName, ismanaged: false });
    org.seedRow('fieldpermissions', { fieldpermissionid: '7a1c0e55-0000-4000-8000-00000000c0a3', _fieldsecurityprofileid_value: SECURED_PROFILE, entityname: 'contoso_item', attributelogicalname: 'contoso_salary', canread: 4, cancreate: 0, canupdate: 0 });
  };
  return { spec, orgOptions: { fieldSecurity: true }, seed };
}
// An app whose solution holds a business rule: a `workflows` row of category 2 (business rule) and type 1 (its definition), filed in
// the app's solution as a process (component type 29). Its download's inventory reads the solution's process ids and then those
// processes (engine/read/app-inventory.js), a read the recorded download never sends: the kitchen sink's build files no process.
// For recordDownload: `{ root, ...businessRuleApp() }`.
const BUSINESS_RULE = '7a1c0e55-0000-4000-8000-00000000b001';
function businessRuleApp() {
  const { spec } = securedApp();
  const plain = { ...spec, entities: spec.entities.map((entity) => ({ ...entity, columns: entity.columns.map(({ isSecured: _secured, ...column }) => column) })) };
  const seed = (org) => {
    org.seedRow('workflows', { workflowid: BUSINESS_RULE, name: 'Require a salary', primaryentity: 'contoso_item', description: 'Salary is required', category: 2, type: 1 });
    org.seedComponent(spec.solution.uniqueName, { objectid: BUSINESS_RULE, componenttype: 29 });
  };
  return { spec: plain, seed };
}
// The kitchen-sink app with its reads of views and forms answered ONE ROW A PAGE (fake-lifecycle-org.js `pageReads`), so the download
// follows continuation links on both paths a read can page by: the SDK's own pager (queryRecords with `paginate`: the views'
// savedqueries, the forms' systemforms) and a raw pager over the Dataverse client (collectionRows: the forms read by id and by table,
// on API-relative paths it does not encode; the fake's links are absolute, so these follow with getAbsolute). For recordDownload: `{ root, ...pagedApp() }`.
const PAGED_READS = /savedqueries\?\$select=savedqueryid,name|^\/?systemforms\?/;
function pagedApp() {
  return { guessedPage: false, seed: (org) => org.pageReads({ match: (where) => PAGED_READS.test(where), size: 1 }) };
}
// Two downloads from two fresh environments, compared: each id is named by the order it first appears in (file names, then contents,
// files in name order), since a fresh environment's ids are new. `files` maps a name to its bytes or text.
function byIdOrder(files) {
  const ids = new Map();
  const name = (text) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => { const key = id.toLowerCase(); if (!ids.has(key)) ids.set(key, `<id ${ids.size}>`); return ids.get(key); });
  return Object.fromEntries(Object.keys(files).sort().map((file) => [name(file), name(files[file].toString('utf8'))]));
}
module.exports = { driveInEngineRealm, ORG, PLUGIN_VERSION, SECURED_PROFILE, securedApp, businessRuleApp, pagedApp, sharedEngine, recordDownload, hostAnswering, runInStrictRealm, runInNode, stagedBytes, bytes, shapeOf, byIdOrder };
