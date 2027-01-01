'use strict';
// What the compat SDK (engine/transport/sdk-facade.js) touches on an UNGATED transport — every client today's command line
// makes — while it is made and while each `dataverse` member sends: the ordered log of every lookup and call a Proxy over the
// transport sees. A client whose methods are getters, or a Proxy that knows only the verbs it serves, depends on that log, so
// it must stay what the module answered before a gate run's call entry existed.
//
// Two transports:
//   logging      a Proxy with every trap logged (a symbol read, an `in`, a key listing, a descriptor read all show);
//   namedOnly    a Proxy that serves the seven verbs (their values and descriptors) and throws on ANY other lookup — the
//                strictest client a host may hand over.
//
// `baseFactory()` answers the module of the release this one replaces (helpers/downgrade-release.js RELEASES), so a test can compare the
// live module with it, or null where that release is not available. The committed fixture (fixtures/ungated-sdk-trace.json, written by
// record-ungated-sdk-trace.js from that same release) is the comparison that runs everywhere. It was first recorded from the commit before
// the gate entry, which is in no public history; the release records the same trace, so the fixture still says what it said then.
const path = require('node:path');
const { RELEASES, releaseRoot, requireRelease } = require('./downgrade-release.js');

const BASE = RELEASES[0];
const VERBS = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
const ORIGIN = 'https://contoso.crm.dynamics.com';
const keyText = (key) => (typeof key === 'symbol' ? `[${String(key)}]` : String(key));

function verbsOf(log) {
  const target = {};
  for (const verb of VERBS) target[verb] = async () => { log.push(`call ${verb}`); return { status: 204, headers: {}, body: undefined }; };
  return target;
}

function logging(log) {
  const note = (what) => log.push(what);
  return new Proxy(verbsOf(log), {
    get: (t, key, receiver) => { note(`get ${keyText(key)}`); return Reflect.get(t, key, receiver); },
    has: (t, key) => { note(`has ${keyText(key)}`); return Reflect.has(t, key); },
    ownKeys: (t) => { note('ownKeys'); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor: (t, key) => { note(`descriptor ${keyText(key)}`); return Reflect.getOwnPropertyDescriptor(t, key); },
    getPrototypeOf: (t) => { note('getPrototypeOf'); return Reflect.getPrototypeOf(t); },
    setPrototypeOf: (t, p) => { note('setPrototypeOf'); return Reflect.setPrototypeOf(t, p); },
    isExtensible: (t) => { note('isExtensible'); return Reflect.isExtensible(t); },
    preventExtensions: (t) => { note('preventExtensions'); return Reflect.preventExtensions(t); },
    defineProperty: (t, key, d) => { note(`define ${keyText(key)}`); return Reflect.defineProperty(t, key, d); },
    set: (t, key, v, receiver) => { note(`set ${keyText(key)}`); return Reflect.set(t, key, v, receiver); },
    deleteProperty: (t, key) => { note(`delete ${keyText(key)}`); return Reflect.deleteProperty(t, key); },
  });
}

function namedOnly(log) {
  const strange = (what) => { throw new Error(`the transport was asked for ${what}`); };
  return new Proxy(verbsOf(log), {
    get: (t, key) => (VERBS.includes(key) ? t[key] : strange(`get ${keyText(key)}`)),
    has: (t, key) => strange(`has ${keyText(key)}`),
    ownKeys: () => strange('ownKeys'),
    // A Proxy the SDK puts around the transport checks its invariants by reading the target's descriptor of each key it gets.
    getOwnPropertyDescriptor: (t, key) => (VERBS.includes(key) ? Reflect.getOwnPropertyDescriptor(t, key) : strange(`descriptor ${keyText(key)}`)),
    getPrototypeOf: () => strange('getPrototypeOf'),
    defineProperty: (t, key) => strange(`define ${keyText(key)}`),
    set: (t, key) => strange(`set ${keyText(key)}`),
    deleteProperty: (t, key) => strange(`delete ${keyText(key)}`),
  });
}

// The steps, each logged on its own: the SDK made, each of the eight `dataverse` members, a view made with `withTransport`
// (a wrap that hands the transport back as it is) and one GET through it. The options' `headers` getter and the URL port log too,
// so the place of each transport lookup among the caller's own reads is part of the trace.
async function traceWith(createMakerSdkFactory, { SDK_CORE, SDK_NODE, dir, transport }) {
  const log = [];
  const steps = {};
  const client = transport(log);
  const options = () => ({ get headers() { log.push('headers'); return { Prefer: 'x' }; } });
  const step = async (name, fn) => {
    log.length = 0;
    let out = 'ok';
    try { await fn(); } catch (error) { out = `threw: ${String((error && error.message) || error)}`; }
    steps[name] = { log: log.slice(), out };
  };
  let sdk = null;
  let view = null;
  await step('construct', () => {
    sdk = createMakerSdkFactory(SDK_CORE, { parseUrl: (t) => { log.push('parse'); return new URL(t); } })({
      workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, 'ws')), instanceUrl: ORIGIN, httpClient: client, solutionUniqueName: 'contoso',
    });
  });
  if (!sdk) return steps;
  const d = () => sdk.dataverse;
  const calls = {
    get: () => d().get('/EntityDefinitions', options()),
    getAbsolute: () => d().getAbsolute(`${ORIGIN}/api/data/v9.2/EntityDefinitions`, options()),
    post: () => d().post('/accounts', {}, options()),
    patch: () => d().patch('/accounts(1)', {}, options()),
    patchRaw: () => d().patchRaw('/accounts(1)/doc', new Uint8Array([1]), options()),
    put: () => d().put('/accounts(1)/x', {}, options()),
    delete: () => d().delete('/accounts(1)', options()),
    postBatch: () => d().postBatch('--b--', 'b', options()),
  };
  for (const [name, call] of Object.entries(calls)) await step(name, call);
  await step('withTransport', () => { view = sdk.withTransport((t) => t); });
  if (view) await step('view get', () => view.dataverse.get('/EntityDefinitions', options()));
  sdk.dispose();
  return steps;
}

/** Both traces of `createMakerSdkFactory` (or the released one): the logging transport's and the named-only transport's. */
async function ungatedTraces(createMakerSdkFactory, { SDK_CORE, SDK_NODE, dir }) {
  return {
    logging: await traceWith(createMakerSdkFactory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'logging'), transport: logging }),
    namedOnly: await traceWith(createMakerSdkFactory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'named'), transport: namedOnly }),
  };
}

/** The released module's `createMakerSdkFactory`, or null where the release is not available. */
const baseFactory = () => (releaseRoot(BASE) ? requireRelease(BASE, 'engine/transport/sdk-facade.js').createMakerSdkFactory : null);

module.exports = { BASE, ungatedTraces, baseFactory };
