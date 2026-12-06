'use strict';
// Scenarios for the create body a build pins its one create POST to (create-request-body.js): what the capture keeps of a scripted
// push's writes, and whether it answers that body or refuses it, on both routes — today's (expectedCreateBody with no fifth
// argument, over a throwaway SDK, the URL read against the origin) and an opener's entrance (captureCreateBody, held strictly to
// the SDK's own API root) — plus the handed dry create. Each scenario is a scripted SDK that records what it was asked for. Plain
// JavaScript with no host API, so the same scenarios run on Node and inside the bare-V8 realm (helpers/hosted-realm.js).

const ID = 'a1d1e2a3-0000-4000-8000-000000000001';
const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT = `${ORIGIN}/api/data/v9.0/`;
const VIEW = { kind: 'view', collection: 'savedqueries', idField: 'savedqueryid' };
const BOARD = { kind: 'dashboard', collection: 'systemforms', idField: 'formid', load: 'write' };
const body = (extra) => ({ name: 'Declared Items', savedqueryid: ID, ...extra });

// One write the push makes: [method, url, body]. `swallow`: the push catches the refusal of every write and goes on.
const URLS = [
  `${ROOT}savedqueries`, `${ROOT}savedqueries?$select=savedqueryid`, `${ROOT}savedqueries?$select=savedqueryid#x`, `${ROOT}SavedQueries`,
  `${ROOT}savedqueries/`, `${ROOT}savedqueries(${ID})`, `${ROOT}$batch`, `${ORIGIN}/api/data/v9.2/savedqueries`,
  'https://fabrikam.crm.dynamics.com/api/data/v9.0/savedqueries', 'https://user@contoso.crm.dynamics.com/api/data/v9.0/savedqueries',
  'https://contoso.crm.dynamics.com:443/api/data/v9.0/savedqueries', 'https://CONTOSO.crm.dynamics.com/api/data/v9.0/savedqueries',
  `${ROOT}x/../savedqueries`, `${ROOT}%73avedqueries`, '/api/data/v9.0/savedqueries', 'savedqueries', 'http://[bad', '',
];
const BODIES = [
  body(), JSON.stringify(body()), '{not json', [body()], null, 7, body({ savedqueryid: undefined }), body({ savedqueryid: `{${ID.toUpperCase()}}` }),
  body({ savedqueryid: 'e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5' }), JSON.stringify([1]), 'null',
];

function pushScenarios() {
  const out = [];
  for (const url of URLS) out.push({ name: `post ${url}`, writes: [['post', url, body()]] });
  for (const [i, b] of BODIES.entries()) out.push({ name: `body ${i}`, writes: [['post', `${ROOT}savedqueries`, b]] });
  for (const m of ['patch', 'put', 'delete']) out.push({ name: `verb ${m}`, writes: [[m, `${ROOT}savedqueries`, body()]] });
  out.push({ name: 'two writes, the push stops at the first', writes: [['post', `${ROOT}savedqueries`, body()], ['patch', `${ROOT}savedqueries(${ID})`, {}]] });
  out.push({ name: 'two writes, the push swallows the refusal', swallow: true, writes: [['post', `${ROOT}savedqueries`, body()], ['patch', `${ROOT}savedqueries(${ID})`, {}]] });
  out.push({ name: 'the push changes its body after the write', mutate: true, writes: [['post', `${ROOT}savedqueries`, body()]] });
  out.push({ name: 'no write', writes: [] });
  out.push({ name: 'the push fails before any write', failBefore: true, writes: [['post', `${ROOT}savedqueries`, body()]] });
  out.push({ name: 'reads before the write', reads: [`/EntityDefinitions(LogicalName='contoso_item')?$select=ObjectTypeCode`], writes: [['post', `${ROOT}savedqueries`, body()]] });
  out.push({ name: 'a row id that is no GUID', id: 'not-a-guid', writes: [['post', `${ROOT}savedqueries`, body({ savedqueryid: 'not-a-guid' })]] });
  for (const apiUrl of [undefined, 'throw', 7, `${ORIGIN}/api/data/v9.2/`, `${ORIGIN}/api/data/`, `${ORIGIN}/api/data/v9.0`, 'https://fabrikam.crm.dynamics.com/api/data/v9.0/']) {
    out.push({ name: `api root ${String(apiUrl)}`, apiUrl, writes: [['post', `${ROOT}savedqueries`, body()]] });
  }
  for (const origin of [`${ORIGIN}/`, 'https://Contoso.crm.dynamics.com', 'http://contoso.crm.dynamics.com', 'https://contoso.crm.dynamics.com.', 'https://user@contoso.crm.dynamics.com', 'not a url']) {
    out.push({ name: `origin ${origin}`, origin, writes: [['post', `${ROOT}savedqueries`, body()]] });
  }
  return out;
}

// Dashboards are loaded member by member (loadWholeDraft): what the SDK keeps decides whether a body is worked out at all.
const BOARD_DRAFT = { id: ID, name: 'Board', formxml: '<form/>', extra: { a: 1 } };
function boardScenarios() {
  const fine = { writes: [['post', `${ROOT}systemforms`, { formid: ID, name: 'Board' }]] };
  return [
    { name: 'dashboard loaded whole', ...fine },
    { name: 'dashboard made at another id', madeId: 'e5e5e5e5-e5e5-4e5e-8e5e-e5e5e5e5e5e5', ...fine },
    { name: 'dashboard read back differently', loadedExtra: { formxml: '<form x="1"/>' }, ...fine },
    { name: 'dashboard default already equal', defaults: { formxml: '<form/>' }, ...fine },
  ];
}

// The scripted SDK a throwaway workspace makes: `client` is the capture's HttpClient. Records every call into `log`.
function drySdk(scenario, client, log, draftOf) {
  const store = new Map();
  return {
    dataverse: {
      apiUrl(path) {
        log.push(['apiUrl', path]);
        if (scenario.apiUrl === 'throw') throw new Error('no api url');
        return scenario.apiUrl === undefined ? `${ROOT}${path}` : scenario.apiUrl;
      },
    },
    async initWorkspace() { log.push(['init']); },
    async createArtifact(kind, a) {
      log.push(['createArtifact', kind, JSON.stringify(a)]);
      const made = { ...(scenario.defaults || {}), ...a, id: scenario.madeId || a.id };
      store.set(a.id, made);
      return made;
    },
    async updateElement(kind, id, pointer, value) {
      log.push(['updateElement', kind, id, pointer, JSON.stringify(value)]);
      store.get(id)[pointer.slice(1)] = value;
    },
    async getArtifact(kind, id) {
      log.push(['getArtifact', kind, id]);
      return { ...store.get(id), ...(scenario.loadedExtra || {}) };
    },
    async pushArtifact(kind, id) {
      log.push(['push', kind, id]);
      if (scenario.failBefore) throw new Error('push failed before writing');
      for (const url of scenario.reads || []) log.push(['got', JSON.stringify(await client.get(url, { headers: { a: 1 } }))]);
      for (const [method, url, b] of scenario.writes) {
        try {
          await client[method](url, b);
        } catch (e) {
          log.push(['refused', method, e.message]);
          if (!scenario.swallow) {
            if (scenario.mutate && b && typeof b === 'object') b.name = 'changed after the write';
            throw e;
          }
        }
      }
      return draftOf;
    },
  };
}

const errorOf = (e) => ({ error: { name: e && e.name, message: e && e.message } });
const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));

/**
 * Every scenario through the module's exports. `expectedWith(withThrowawaySdk)` answers today's `expectedCreateBody` with the
 * throwaway opener replaced by the one handed (the scripted workspace) — how is the caller's business: a require stand-in for
 * the unchanged module, a port for the engine's.
 */
async function createBodyAnswers({ expectedWith, captureCreateBody, expectedCreateBody }) {
  const out = [];
  const run = async (name, fn) => {
    const log = [];
    let answer;
    try { answer = { value: plain(await fn(log)) }; } catch (e) { answer = errorOf(e); }
    out.push({ name, answer, log });
  };
  const today = (scenario, family, artifact) => run(`today: ${scenario.name}`, (log) => {
    const withThrowawaySdk = (options, fn) => {
      log.push(['throwaway', options.env, options.prefix, typeof options.httpClient]);
      return fn((opts) => { log.push(['make', JSON.stringify(opts)]); return drySdk(scenario, options.httpClient, log); });
    };
    const sdk = {
      languageCode: 1033,
      dataverse: { instanceUrl: scenario.origin === undefined ? ORIGIN : scenario.origin, solutionUniqueName: 'contoso_app', httpClient: { get: async (url, o) => { log.push(['get', url, JSON.stringify(o)]); return { status: 200 }; } } },
    };
    return expectedWith(withThrowawaySdk)(sdk, family, scenario.id || ID, artifact);
  });
  const opener = (scenario, kind, artifact) => run(`opener: ${scenario.name}`, (log) => captureCreateBody({
    instanceUrl: scenario.origin === undefined ? ORIGIN : scenario.origin,
    get: async (url, o) => { log.push(['get', url, JSON.stringify(o)]); return { status: 200 }; },
    make: async (client) => { log.push(['make']); return drySdk(scenario, client, log); },
  }, kind, scenario.id || ID, artifact));
  for (const scenario of pushScenarios()) {
    await today(scenario, VIEW, { id: scenario.id || ID, name: 'Declared Items' });
    await opener(scenario, 'view', { id: scenario.id || ID, name: 'Declared Items' });
  }
  for (const scenario of boardScenarios()) {
    await today(scenario, BOARD, BOARD_DRAFT);
    await opener(scenario, 'dashboard', BOARD_DRAFT);
  }
  // Refusals before anything is made.
  await run('today: no connection', () => expectedCreateBody({ dataverse: { instanceUrl: ORIGIN, httpClient: {} } }, VIEW, ID, {}));
  await run('today: no SDK', () => expectedCreateBody(null, VIEW, ID, {}));
  for (const kind of ['form', 'constructor', '__proto__']) await run(`opener: kind ${kind}`, () => captureCreateBody({ make() {}, instanceUrl: ORIGIN, get() {} }, kind, ID, {}));
  for (const [i, o] of [null, {}, { make() {}, instanceUrl: 7, get() {} }, { make: 1, instanceUrl: ORIGIN, get() {} }].entries()) {
    await run(`opener: bad opener ${i}`, () => captureCreateBody(o, 'view', ID, {}));
  }
  // The handed dry create (a fifth argument).
  const dryAnswers = [body(), JSON.stringify(body()), body({ savedqueryid: 'x' }), [body()], null, { toJSON: () => body() }, { get savedqueryid() { return ID; } }];
  for (const [i, a] of dryAnswers.entries()) {
    await run(`dry: answer ${i}`, (log) => expectedCreateBody(null, VIEW, ID, { a: 1 }, { dry: async (...args) => { log.push(['dry', JSON.stringify(args)]); return a; } }));
  }
  await run('dry: not a function', () => expectedCreateBody(null, VIEW, ID, {}, { dry: 1 }));
  await run('dry: a null fifth argument', () => expectedCreateBody(null, VIEW, ID, {}, null));
  await run('dry: rejects', () => expectedCreateBody(null, VIEW, ID, {}, { dry: async () => { throw new Error('dry failed'); } }));
  await run('dry: a row id that is no GUID', () => expectedCreateBody(null, VIEW, 'x', {}, { dry: async () => body({ savedqueryid: 'x' }) }));
  return out;
}

module.exports = { createBodyAnswers };
