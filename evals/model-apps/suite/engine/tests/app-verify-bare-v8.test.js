'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.verify runs natively: the operation (engine/operations/app-verify.js) and its run (engine/verify/verify-run.js) over the environment
// port of engine/contract/app-verify-ports.js, with no Node. The proof is AT THE PORT: in a strict V8 realm that throws on any Node global
// (helpers/strict-sdk-realms.js engineRealm, the engine bundled), over an in-memory environment built from the same source on both sides,
// the run calls the same members with the same arguments in the same order and answers the same envelope as on Node — for an app that
// matches, one that drifted, a workspace refused as a link, a workspace that is not there, a read that fails part-way (everything opened
// is disposed, in order) and an inspection of command controls. A planted mutant that reaches a Node global fails the proof.
// And the run's entry check: a host that leaves out a member is refused by name (PORT_MISSING) before any member is called.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm } = require('./helpers/strict-sdk-realms.js');
const { verifyDeployment } = require('../../../../../plugins/model-apps/engine/verify/verify-run.js');
const { VERIFY_RUN_PORTS, READER_HOST_MEMBERS } = require('../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const ENV = 'https://contoso.crm.dynamics.com';
// A spec verification accepts: one existing table, its form and a sitemap entry.
const SPEC = {
  solution: { uniqueName: 'ContosoOrders', publisherPrefix: 'contoso' },
  app: { name: 'Orders', tables: ['contoso_order'] },
  entities: [{ schemaName: 'contoso_order', displayName: 'Order', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  forms: [], views: [], charts: [],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
};
const INPUT = { spec: SPEC, env: ENV, specPath: '/apps/orders/app-spec.json', workspaceDir: '/apps/orders/.maker-workspace' };
const MATCHED = { ok: true, checks: [{ kind: 'app', name: 'contoso_orders', present: true }], missing: [] };
const DRIFTED = { ok: false, checks: [{ kind: 'app', name: 'contoso_orders', present: true }, { kind: 'view', name: 'Active Orders', present: false, detail: 'not found' }], missing: [{ kind: 'view', name: 'Active Orders', detail: 'not found' }] };

// The in-memory environment of one case, as source evaluated on Node and in the realm alike. Every member call is noted with the JSON-safe
// part of its arguments; the reader the run builds and the clients it opens are the run's own and are noted by name only.
function caseEnvironment(c, calls) {
  const note = (...entry) => { calls.push(entry); };
  const host = {};
  for (const name of ['readTranslationLabels', 'readLiveForm', 'readLiveDashboard', 'readLiveRule', 'readLiveBpf', 'configurationCheck', 'parseUrlFacts', 'ambientThemeRunFor', 'setTimer', 'clearTimer']) {
    host[name] = () => { note('reader.' + name); };
  }
  return {
    checkWorkspace: (dir) => {
      note('checkWorkspace', dir);
      if (c.workspace === 'link') throw Object.assign(new Error('refusing to use the workspace: it is a link'), { reason: 'link' });
      if (c.workspace === 'missing') throw Object.assign(new Error('the workspace could not be inspected'), { reason: 'uninspectable' });
    },
    workspaceRefusal: (err) => { note('workspaceRefusal', err.message); return err; },
    clientAuth: (auth) => { note('clientAuth', Object.keys(auth)); return auth; },
    openClient: (env, auth) => { note('openClient', env, Object.keys(auth)); return { client: 'run' }; },
    openSession: (env, client, prefix) => {
      note('openSession', env, client, prefix);
      return Promise.resolve({ sdk: { session: 'run' }, dispose() { note('session.dispose'); } });
    },
    openPageBackend: (env, options) => {
      note('openPageBackend', env, Object.keys(options));
      return { dispose(o) { note('genpage.dispose', o); return Promise.resolve(c.leftOnDisk ? { left: ['/temp/genpage-1'] } : {}); } };
    },
    environmentOrigin: (env) => { note('environmentOrigin', env); return env; },
    readBaseline: (dir, key) => { note('readBaseline', dir, key); return null; },
    readVerifyManifest: (key) => { note('readVerifyManifest', key); return { revision: 0, groups: [], pending: [], invalid: [] }; },
    specFolder: (specPath) => { note('specFolder', specPath); return '/apps/orders'; },
    isolatedReader: (env, options) => { note('isolatedReader', env, Object.keys(options)); return () => Promise.reject(new Error('not read')); },
    readerHost: () => { note('readerHost'); return host; },
    verifySpec: (spec, reader, options) => {
      note('verifySpec', spec.app.name, typeof reader, options);
      if (c.fault) return Promise.reject(Object.assign(new Error(c.fault), { statusCode: 500 }));
      return Promise.resolve(c.report);
    },
  };
}

// Evaluated in the engine realm, `caseEnvironment` evaluated there beside it; the url service is Node's WHATWG parser behind the bridge.
function composeVerify(engineApi, caseEnvironment, outer) {
  const url = { parse: (text, base) => JSON.parse(outer.url(JSON.stringify([text, base === undefined ? null : base]))) };
  return (caseText) => {
    const c = JSON.parse(caseText);
    const calls = [];
    const engine = engineApi.createEngine({ environment: caseEnvironment(c, calls), files: {} }, {
      profile: 'local', capabilities: ['environment', 'files'], diagnostics: 'full', services: { url, facts: { pluginVersion: '0.0.0-test' } },
    });
    return engine.run({ op: 'app.verify', input: c.input }).then((answer) => JSON.stringify({ answer, calls }));
  };
}

async function onNode(engine, c) {
  const calls = [];
  const answer = await engine.createEngine({ environment: caseEnvironment(c, calls), files: {} }, {
    profile: 'local', capabilities: ['environment', 'files'], diagnostics: 'full', services: { url: { parse: (text, base) => nodeUrlFacts(text, base) }, facts: { pluginVersion: '0.0.0-test' } },
  }).run({ op: 'app.verify', input: c.input });
  return JSON.parse(JSON.stringify({ answer, calls }));
}

const CASES = {
  matched: { input: INPUT, report: MATCHED },
  drifted: { input: INPUT, report: DRIFTED },
  link: { input: INPUT, report: MATCHED, workspace: 'link' },
  missingWorkspace: { input: INPUT, report: MATCHED, workspace: 'missing' },
  readFault: { input: INPUT, fault: 'HTTP 500 from the environment', leftOnDisk: true },
  inspect: { input: { ...INPUT, inspectComponents: true, languageCode: 1033 }, report: MATCHED },
};

async function sameInRealm(planted) {
  const { engineDir, engine } = planted || registeredEngine();
  const realms = engineRealm({ root: engineDir });
  const inner = realms.realm.evaluate(`(${caseEnvironment.toString()})`, { filename: 'verify-case-environment.js', owner: 'driver' });
  const run = realms.realm.evaluate(`(${composeVerify.toString()})`, { filename: 'verify-compose.js', owner: 'driver' })(
    realms.engineApi, inner, realms.bridge.toInner({ url: (argsText) => { const [text, base] = JSON.parse(argsText); return JSON.stringify(nodeUrlFacts(text, base === null ? undefined : base)); } }));
  const seen = {};
  for (const [name, c] of Object.entries(CASES)) {
    const node = await onNode(engine, c);
    const realm = JSON.parse(await run(JSON.stringify(c)));
    assert.deepEqual(realm, node, `${name}: the same envelope and member calls in the realm as on Node`);
    seen[name] = node;
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
  return seen;
}

test('app.verify answers and calls its environment in a bare V8 realm as on Node', async () => {
  const seen = await sameInRealm();
  const names = (calls) => calls.map(([name]) => name);
  const OPENED = ['readerHost', 'clientAuth', 'checkWorkspace', 'openClient', 'openSession', 'openPageBackend', 'environmentOrigin', 'readBaseline', 'environmentOrigin', 'readVerifyManifest', 'isolatedReader', 'reader.configurationCheck', 'specFolder', 'verifySpec'];
  const CLOSED = ['genpage.dispose', 'session.dispose'];
  assert.equal(seen.matched.answer.ok, true, JSON.stringify(seen.matched.answer.error));
  assert.deepEqual(seen.matched.answer.result.report, MATCHED);
  assert.deepEqual(names(seen.matched.calls), [...OPENED, ...CLOSED]);
  assert.deepEqual(seen.matched.calls.find(([name]) => name === 'openClient'), ['openClient', ENV, []]);
  assert.deepEqual(seen.matched.calls.find(([name]) => name === 'genpage.dispose'), ['genpage.dispose', { waitMs: 10000 }]);
  assert.equal(seen.drifted.answer.ok, true);
  assert.deepEqual(seen.drifted.answer.result.report.missing, DRIFTED.missing);
  // A link is refused before anything is opened; a workspace that is not there is one with no baseline.
  assert.equal(seen.link.answer.ok, false);
  assert.deepEqual(names(seen.link.calls), ['readerHost', 'clientAuth', 'checkWorkspace', 'workspaceRefusal']);
  assert.deepEqual(names(seen.missingWorkspace.calls), [...OPENED, ...CLOSED]);
  // A read that fails part-way still disposes what was opened, the page backend first; what it left on disk is warned.
  assert.equal(seen.readFault.answer.ok, false);
  assert.deepEqual(names(seen.readFault.calls), [...OPENED, ...CLOSED]);
  assert.ok(seen.readFault.answer.warnings.some((w) => /page source may be left on disk: \/temp\/genpage-1/.test(w)), JSON.stringify(seen.readFault.answer.warnings));
  // The inspection of a spec with no command controls has nothing to read, and says so.
  assert.equal(seen.inspect.answer.result.components.ok, true);
  assert.equal(seen.inspect.calls.find(([name]) => name === 'verifySpec')[3].languageCode, 1033);
});

test('a verify run that reaches a Node global fails the bare-realm proof', async () => {
  const file = 'verify/verify-run.js';
  const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', ...file.split('/')), 'utf8');
  const head = "const host = takePorts('verify', { environment }, RUN_PORTS).environment;";
  assert.ok(text.includes(head), 'the mutant has its place');
  const planted = registeredEngine({ plant: { [file]: text.replace(head, `void process.env.PATH; ${head}`) } });
  await assert.rejects(sameInRealm(planted), /the same envelope and member calls/);
});

test('a host that leaves out a member of the environment is refused by name (PORT_MISSING) before any member is called', async () => {
  for (const member of VERIFY_RUN_PORTS) {
    const called = [];
    const environment = Object.fromEntries(Object.entries(memoryVerifyEnvironment()).filter(([name]) => name !== member).map(([name, fn]) => [name, (...args) => { called.push(name); return fn(...args); }]));
    await assert.rejects(verifyDeployment(INPUT, { warn: () => {} }, environment), (err) => err.code === 'PORT_MISSING' && err.ports.includes(`environment.${member}`), member);
    assert.deepEqual(called, [], `${member}: nothing was called`);
  }
  for (const member of READER_HOST_MEMBERS) {
    const called = [];
    const { [member]: _left, ...host } = memoryVerifyEnvironment().readerHost();
    const environment = Object.fromEntries(Object.entries(memoryVerifyEnvironment({ readerHost: () => host })).map(([name, fn]) => [name, (...args) => { called.push(name); return fn(...args); }]));
    await assert.rejects(verifyDeployment(INPUT, { warn: () => {} }, environment), (err) => err.code === 'PORT_MISSING' && err.ports.includes(member), member);
    assert.deepEqual(called, ['readerHost'], `${member}: only the reader's hand-ins were asked for`);
  }
});
