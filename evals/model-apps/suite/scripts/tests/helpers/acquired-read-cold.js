'use strict';
// Run as a script (acquired-read-cold.test.js): one read in a process of its own, acquired as a caller acquires it - its module required
// and the function read off the module's exports - and then called with every way it could reach the host trapped: every function of
// node's fs and fs.promises, and reading process.env, .stderr, .stdout, .argv and .cwd. What the process does while it acquires the read is
// not counted, only what the read does while it runs: a read that loads code it took lazily at its first call (a `require`, which
// resolves and reads the file) is caught here, as a host with no disk would refuse it.
// `node acquired-read-cold.js <row>` prints one line of JSON: { violations, reached, thrown, result }. `reached` is the SDK members the
// read called, so a row that never reaches the SDK (and so proves nothing) is seen; `result` is what it answered (text as text, else its
// type), so a sitemap row that found no sitemap is seen too.
const fs = require('node:fs');
const path = require('node:path');

const violations = [];
let armed = false;
const record = (what) => {
  if (armed) violations.push(what);
};
// Capitalised members are classes (Stats, Dirent, ReadStream...), not calls. A guarded call records itself and throws.
const guard = (owner, label) => {
  for (const name of Object.keys(owner)) {
    if (typeof owner[name] !== 'function' || /^[A-Z]/.test(name)) continue;
    const real = owner[name];
    owner[name] = function guarded(...args) {
      if (!armed) return real.apply(this, args);
      record(`${label}.${name}(${typeof args[0] === 'string' ? path.basename(args[0]) : ''})`);
      throw new Error(`${label}.${name} was called`);
    };
  }
};
guard(fs, 'fs');
guard(fs.promises, 'fs.promises');
const realStdoutWrite = process.stdout.write.bind(process.stdout);
for (const name of ['env', 'stderr', 'stdout', 'argv', 'cwd']) {
  const own = Object.getOwnPropertyDescriptor(process, name);
  if (!own || !own.configurable) throw new Error(`process.${name} cannot be trapped here`);
  const read = own.get ? () => own.get.call(process) : () => own.value;
  Object.defineProperty(process, name, { configurable: true, enumerable: own.enumerable, get() { record(`process.${name}`); return read(); } });
}
const rowName = process.argv[2];

const PLUGIN = path.join(__dirname, '..', '..', '..', '..', '..', '..', 'plugins', 'model-apps');
const DOWNLOAD = path.join(PLUGIN, 'scripts', 'download-model-app.js');
const VERIFY = path.join(PLUGIN, 'scripts', 'verify-model-app.js');
const BUILD = path.join(PLUGIN, 'scripts', 'build-model-app.js');
const engineFile = (...parts) => path.join(PLUGIN, 'engine', ...parts);
const APP_ID = '00000000-0000-0000-0000-0000000000a1';
const DASHBOARD_ID = '00000000-0000-0000-0000-0000000000d1';
const VIEW_ID = '00000000-0000-0000-0000-0000000000e1';
const SITEMAP_ID = '00000000-0000-0000-0000-0000000000f1';
const SITEMAP_XML = '<SiteMap><Area Id="a" /></SiteMap>';
// The answers a sitemap read is given: the app, its one sitemap component and the sitemap, so the read goes all the way to the XML.
const SITEMAP_ANSWERS = {
  appmodule: [{ appmoduleid: APP_ID, appmoduleidunique: APP_ID }],
  appmodulecomponent: [{ objectid: SITEMAP_ID, componenttype: 62 }],
  sitemap: [{ sitemapxml: SITEMAP_XML }],
};
// A reader host (engine/contract/app-verify-ports.js READER_HOST_MEMBERS) whose every member is a function the construction never calls.
const readerHost = () => new Proxy({}, { get: (target, key) => (typeof key === 'string' ? () => undefined : Reflect.get(target, key)) });
// The collision check's host (engine/build/apply-discovery.js HOST): only appUniqueName is called.
const discoveryHost = () => ({ appUniqueName: (spec) => spec.app.uniqueName, compileFormIntent() {}, resolveExistingFormId() {}, isDeclaredForm() {}, findExistingTable() {}, entityHasLocalizedLabels() {} });
const COLLISION_SPEC = { solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { uniqueName: 'contoso_app' } };
const take = (name) => (mod) => mod[name];
// The rows: where the read is acquired from, how it is taken off that module (an export's name, or a function of the module's exports),
// a call that reaches the SDK through the read's family, and the answers the SDK gives by table (else every read answers empty).
const ROWS = {
  'download:resolveAppId': [DOWNLOAD, 'resolveAppId', (fn, sdk) => fn(sdk, 'contoso_app')],
  'download:readEntityWithDescriptions': [DOWNLOAD, 'readEntityWithDescriptions', (fn, sdk) => fn(sdk, 'account')],
  'download:readDescriptionInventory': [DOWNLOAD, 'readDescriptionInventory',
    (fn, sdk) => fn(sdk, APP_ID, null, [], {
      layer: { ok: true, appModuleIdUnique: APP_ID }, components: { get: () => [{ objectid: VIEW_ID }] }, componentProblems: { get: () => undefined },
    })],
  'download:readAppShellSettings': [DOWNLOAD, 'readAppShellSettings', (fn, sdk) => fn(sdk, APP_ID)],
  'download:iconWebResources': [DOWNLOAD, 'iconWebResources', (fn, sdk) => fn(sdk, ['contoso_/icons/app.svg'], ['contoso_/icons/app.svg'], 'contoso', true, [], [])],
  'download:readDashboards': [DOWNLOAD, 'readDashboards',
    (fn, sdk) => fn(sdk, { siteMap: { areas: [{ groups: [{ subAreas: [{ type: 'DashBoard', dashboardId: DASHBOARD_ID, title: 'Board' }] }] }] } }, () => {})],
  'download:recoverAppSolution': [DOWNLOAD, 'recoverAppSolution', (fn, sdk) => fn(sdk, APP_ID)],
  'engine:sitemapXmlFor': [engineFile('verify', 'verify-reader.js'), 'sitemapXmlFor', (fn, sdk) => fn(sdk, 'contoso_app'), SITEMAP_ANSWERS],
  'verify:sitemapXmlFor': [VERIFY, 'sitemapXmlFor', (fn, sdk) => fn(sdk, 'contoso_app'), SITEMAP_ANSWERS],
  'verify:appIdFor': [VERIFY, 'appIdFor', (fn, sdk) => fn(sdk, 'contoso_app')],
  'verify:appRoleIdsFor': [VERIFY, 'appRoleIdsFor', (fn, sdk) => fn(sdk, 'contoso_app')],
  // Construction is the first invocation: the reader is made, its ports taken and its scheduler set up; no check is run.
  'engine:createVerifyReader': [engineFile('verify', 'verify-reader.js'), 'createVerifyReader', (fn, sdk) => fn(sdk, 'contoso_app', {}, readerHost())],
  'verify:readerFor': [VERIFY, 'readerFor', (fn, sdk) => fn(sdk, 'contoso_app', {})],
  // The scheduler is made and one record read dispatched through it.
  'engine:singleFlightFirstReads': [engineFile('verify', 'single-flight-reads.js'), 'singleFlightFirstReads', (fn, sdk) => fn(sdk)('account', { top: 1 })],
  'engine:verify-reader.singleFlightFirstReads': [engineFile('verify', 'verify-reader.js'), 'singleFlightFirstReads', (fn, sdk) => fn(sdk)('account', { top: 1 })],
  // The factory is made and its collision check taken off what it answers, then one check queries the solution and the app.
  'engine:checkCollisions': [engineFile('build', 'apply-discovery.js'), (mod) => mod.createOpDiffDiscovery(discoveryHost()).checkCollisions, (fn, sdk) => fn(COLLISION_SPEC, sdk)],
  'build:checkCollisions': [BUILD, 'checkCollisions', (fn, sdk) => fn(COLLISION_SPEC, sdk)],
  // An SDK with no raw client: the columns are read through its discovery family.
  'engine:findExistingColumns': [engineFile('features', 'tables', 'entity-provision.js'), 'findExistingColumns', (fn, sdk) => fn(sdk, 'account', () => {})],
  'host:findExistingColumns': [path.join(PLUGIN, 'scripts', 'host', 'entity-provision.js'), 'findExistingColumns', (fn, sdk) => fn(sdk, 'account', () => {})],
};
const row = ROWS[rowName];
if (!row) throw new Error(`no row ${rowName}`);
const [file, acquire, call, answers = {}] = row;
// Acquired as a caller acquires it: the module required, then the read taken off its exports.
const fn = (typeof acquire === 'function' ? acquire : take(acquire))(require(file));

// A flat SDK (no family table of its own, so it is every family): each member answers an empty result, and is recorded when called.
const reached = [];
const sdk = new Proxy({}, {
  get(target, key) {
    if (typeof key !== 'string' || key === 'then') return Reflect.get(target, key);
    return async (...args) => {
      reached.push(key);
      if (key === 'fetchEntityMetadata' || key === 'fetchArtifact') return {};
      return key === 'queryRecords' && Object.hasOwn(answers, args[0]) ? answers[args[0]] : [];
    };
  },
});

(async () => {
  let thrown = null;
  let result;
  armed = true;
  try {
    const answer = await call(fn, sdk);
    result = typeof answer === 'string' ? answer : answer === null ? 'null' : typeof answer;
  } catch (error) {
    thrown = String((error && error.message) || error);
  } finally {
    armed = false;
  }
  realStdoutWrite(`${JSON.stringify({ violations, reached, thrown, result })}\n`);
})();
