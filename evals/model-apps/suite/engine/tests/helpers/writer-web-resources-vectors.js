'use strict';
// What the build writer's web-resources phase (engine/build/writer/web-resources.js webResourcesPhase) sends, says and records over a
// few scenarios, with its content read through the writer's `files` port (appSource, then readText) and the web resources an earlier
// run could not confirm kept by the `stores.webResources` store (engine/state/web-resource-records.js), as the writer's run opens it
// (engine/build/writer/run.js: openUnconfirmedWebResources over the workspace and environment):
//   - ordinary: a new script read from a file (a byte order mark, CRLF and a byte that is not UTF-8, by a '\' path), an existing one
//     whose deployed bytes are the file's, one whose deployed bytes differ (said, and warned), an existing image whose deployed base64
//     is the spec's unpadded text padded, a new image sent as base64, an external one (never read), an existing one whose file is not
//     there and one the environment answers with no content (each "not compared"), and the table icons that point at them;
//   - missingSource: a new one whose file is not there — the step stops with the app-source refusal;
//   - receipt: one an earlier run recorded as unconfirmed — checked by id, written again by id, and its record cleared;
//   - unconfirmed: a create the SDK could not confirm — recorded in the workspace first, added to the solution, and the step stops;
//   - declared: a declared one (reconcile: "declared"), planned from the environment's reads and created through the create port.
//
// The client is STRICT: a scenario declares every call it expects, in order and with its answer, before the phase runs, and a call
// that was not declared next is refused and recorded — so two runs are held to the same requests, bodies included, not just the same
// answers. Written to run in Node AND in a hosted realm (helpers/hosted-realm.js): it requires nothing, the modules and the host (the
// app folder's files port and the records store) are handed in, and every answer is plain data, so two runs compare as JSON text.

const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const SOLUTION = Object.freeze({ uniqueName: 'ContosoSolution' });
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
const thrown = (err) => ({ threw: { name: err && err.name, code: err && err.code !== undefined ? err.code : null, message: String(err && err.message) } });

// The app folder's files, as bytes (a host writes them under its `appDir`).
const APP_FILES = Object.freeze({
  'scripts/form.js': [239, 187, 191, 97, 13, 10, 98, 255, 13, 10],
  'scripts/lf.js': [97, 10, 98, 10],
  'scripts/empty.js': [],
});
const LF_B64 = 'YQpiCg==';

// The URL facts the records' environment fingerprint reads (engine/state/page-ownership-records.js): an origin with no credentials.
const URL_PORT = Object.freeze({
  parse: (text) => {
    const m = /^([a-z]+:)\/\/([^/?#@]*)/i.exec(String(text));
    return m ? { protocol: m[1].toLowerCase(), username: '', password: '', origin: `${m[1].toLowerCase()}//${m[2].toLowerCase()}` } : null;
  },
});

/**
 * The in-memory host: the app folder and the workspace on the memory state ports (scripts/tests/helpers/memory-state-ports.js), the
 * records store made by the engine's own factory over them. Both factories are handed in, so this runs in a realm as it is.
 */
function memoryHost(createMemoryStatePorts, createWebResourceRecords) {
  const mem = createMemoryStatePorts('/memory', { url: URL_PORT });
  const appDir = '/memory/app';
  for (const rel of Object.keys(APP_FILES)) {
    const file = `${appDir}/${rel}`;
    mem.files.mkdirp(file.slice(0, file.lastIndexOf('/')));
    mem.files.writeAtomic(file, Uint8Array.from(APP_FILES[rel]));
  }
  return { files: mem.files, webResources: createWebResourceRecords(mem.ports), appDir, workspaceDir: '/memory/work' };
}

function declaredClient(out) {
  const declared = [];
  const send = async (name, args) => {
    const next = declared[0];
    if (!next || next.name !== name) {
      out.undeclared.push([name, ...args.map((a) => plain(a))]);
      throw new Error(`undeclared send: ${name}${next ? ` (declared next: ${next.name})` : ''}`);
    }
    declared.shift();
    out.sent.push([name, ...args.map((a) => plain(a))]);
    return next.answer(...args);
  };
  const method = (name) => (...args) => send(name, args);
  const provision = {
    queryRecords: method('queryRecords'),
    createWebResource: method('createWebResource'),
    updateWebResource: method('updateWebResource'),
    getWebResource: method('getWebResource'),
    addSolutionComponent: method('addSolutionComponent'),
    setEntityIcon: method('setEntityIcon'),
    dataverse: { get: method('dataverse.get'), getAbsolute: method('dataverse.getAbsolute'), post: method('dataverse.post') },
  };
  return { provision, declare: (name, answer) => { declared.push({ name, answer }); }, left: () => declared.map((d) => d.name) };
}

// The create port the build hands a declared create (the managed create bridge): it runs the create and answers it as created.
function createsPort(out) {
  return {
    run: async (request, execute) => {
      out.notes.push(['creates', plain(request)]);
      const pushed = await execute({ id: null, childIds: {} });
      return pushed.outcome === 'saved' ? { outcome: 'created', id: pushed.sdkResult.id, childIds: {}, result: pushed.sdkResult } : { outcome: 'unknown' };
    },
  };
}

const unverified = (id, name) => Object.assign(new Error(`Web resource '${name}' (${id}) was written, but publishing it failed`), { code: 'WEB_RESOURCE_UNVERIFIED', id, webResourceName: name });

// One run of the phase: `declare(client)` declares the calls it expects; `seed(record)` notes entries an earlier run left.
async function phaseRun({ webResources, makeRunner, publication }, host, { spec, declare, seed, entities = {} }) {
  const out = { sent: [], undeclared: [], events: [], warnings: [], notes: [] };
  const client = declaredClient(out);
  declare(client);
  const warn = (m) => out.warnings.push(String(m));
  if (seed) seed(host.webResources.openUnconfirmedWebResources({ workspaceDir: host.workspaceDir, environment: ENVIRONMENT, warn }));
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 20 });
  const result = { created: { webResources: {}, entities } };
  const opts = { appDir: host.appDir, env: ENVIRONMENT, warn };
  const callInputs = { spec, opts, provision: client.provision, ports: { files: host.files, stores: { webResources: host.webResources } } };
  const attemptState = {
    sol: SOLUTION, runner, result,
    tablePublication: publication.createTablePublication({ provision: client.provision, runner }),
    featureCtx: { appUniqueName: 'contoso_app', environmentFingerprint: 'env-1', creates: createsPort(out) },
    unconfirmedWebResources: host.webResources.openUnconfirmedWebResources({ workspaceDir: host.workspaceDir, environment: ENVIRONMENT, warn }),
    settleManagedResult: async (phase, label, r, how) => { out.notes.push(['settle', phase, label, plain(r), plain(how)]); },
  };
  try {
    await webResources.webResourcesPhase(callInputs, attemptState);
    out.answer = 'done';
  } catch (err) {
    out.answer = thrown(err);
  }
  out.result = plain(result);
  const recorded = host.webResources.readUnconfirmedWebResources(host.workspaceDir, ENVIRONMENT);
  out.workspace = [...recorded.values()].map((e) => [e.name, e.id]);
  out.left = client.left();
  return out;
}

const none = () => [];
const rows = (id, content) => () => [{ webresourceid: id, content }];

function ordinary(modules, host) {
  return phaseRun(modules, host, {
    spec: {
      webResources: [
        { name: 'contoso_/scripts/form.js', displayName: 'Form', description: 'the form script', type: 'JS', contentPath: 'scripts\\form.js' },
        { name: 'contoso_/scripts/same.js', contentPath: 'scripts/lf.js' },
        { name: "contoso_/scripts/it's.js", content: 'next();\n' },
        { name: 'contoso_/images/logo.png', type: 'PNG', contentBase64: 'iVBORw0KGgoAAA' },
        { name: 'contoso_/images/new.png', type: 'png', contentBase64: 'AAECAw' },
        { name: 'contoso_/shared/lib.js', external: true, contentPath: 'scripts/missing.js' },
        { name: 'contoso_/scripts/gone.js', contentPath: 'scripts/missing.js' },
        { name: 'contoso_/scripts/empty.js', contentPath: 'scripts/empty.js' },
      ],
      entities: [
        { schemaName: 'contoso_Ticket', icon: 'contoso_/images/logo.png', vectorIcon: 'contoso_/images/new.png' },
        { schemaName: 'contoso_other', icon: 'contoso_/images/none.png' },
        { schemaName: 'contoso_unbuilt', icon: 'contoso_/images/logo.png' },
      ],
    },
    entities: { contoso_ticket: GUID(90), contoso_other: GUID(91) },
    declare: (c) => {
      c.declare('queryRecords', none);
      c.declare('createWebResource', () => ({ id: GUID(1) }));
      c.declare('addSolutionComponent', () => ({}));
      c.declare('queryRecords', rows(GUID(2), LF_B64));
      c.declare('queryRecords', rows(GUID(3), 'b2xkKCk7Cg=='));
      c.declare('queryRecords', rows(GUID(4), 'iVBORw0KGgoAAA=='));
      c.declare('queryRecords', none);
      c.declare('createWebResource', () => ({ id: GUID(5) }));
      c.declare('addSolutionComponent', () => ({}));
      c.declare('queryRecords', rows(GUID(6), 'AAAA'));
      c.declare('queryRecords', rows(GUID(7), LF_B64));
      c.declare('queryRecords', rows(GUID(8), null));
      c.declare('setEntityIcon', () => ({}));
      c.declare('dataverse.post', () => ({ status: 204 }));
    },
  });
}

function missingSource(modules, host) {
  return phaseRun(modules, host, {
    spec: { webResources: [{ name: 'contoso_/scripts/gone.js', contentPath: 'scripts/missing.js' }] },
    declare: (c) => c.declare('queryRecords', none),
  });
}

function receipt(modules, host) {
  return phaseRun(modules, host, {
    spec: { webResources: [{ name: 'contoso_/scripts/form.js', contentPath: 'scripts/form.js' }] },
    seed: (record) => record.note('contoso_/scripts/form.js', GUID(11)),
    declare: (c) => {
      c.declare('getWebResource', () => ({ name: 'contoso_/scripts/form.js' }));
      c.declare('updateWebResource', () => ({}));
      c.declare('addSolutionComponent', () => ({}));
    },
  });
}

function unconfirmed(modules, host) {
  return phaseRun(modules, host, {
    spec: { webResources: [{ name: 'contoso_/images/new.png', type: 'png', contentBase64: 'AAECAwQ=' }] },
    declare: (c) => {
      c.declare('queryRecords', none);
      c.declare('createWebResource', () => { throw unverified(GUID(12), 'contoso_/images/new.png'); });
      c.declare('addSolutionComponent', () => ({}));
    },
  });
}

function declared(modules, host) {
  return phaseRun(modules, host, {
    spec: { webResources: [{ name: 'contoso_/scripts/declared.js', reconcile: 'declared', contentPath: 'scripts/form.js' }] },
    declare: (c) => {
      c.declare('dataverse.get', () => ({ status: 200, body: { value: [] } }));
      c.declare('createWebResource', () => ({ id: GUID(13), name: 'contoso_/scripts/declared.js' }));
    },
  });
}

/**
 * @param {{ webResources: object, makeRunner: Function }} modules  the writer's web-resources part and the table provisioning's runner
 *   (engine/features/tables/entity-provision.js makeRunner), from the realm the vectors run in
 * @param {() => { files: object, webResources: object, appDir: string, workspaceDir: string }} newHost  a fresh app folder (APP_FILES)
 *   and workspace for each scenario: its writer `files` port and its `stores.webResources` store
 */
async function writerWebResourcesVectors(modules, newHost) {
  return {
    ordinary: await ordinary(modules, newHost()),
    missingSource: await missingSource(modules, newHost()),
    receipt: await receipt(modules, newHost()),
    unconfirmed: await unconfirmed(modules, newHost()),
    declared: await declared(modules, newHost()),
  };
}

module.exports = { writerWebResourcesVectors, memoryHost, APP_FILES, ENVIRONMENT };
