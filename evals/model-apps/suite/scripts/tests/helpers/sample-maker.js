'use strict';
// Makers for the tests of sample rows added once (sample-rows-once.test.js, named-rows-once.test.js): whole builds, or one of the other two entries that add sample rows, over the REAL vendored SDK and the plugin's own
// HTTP client, on one stateful fake Dataverse, whose answers a test may give in its place. `options`: the build's own, `sampleData: false` for one without --sample-data.
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const { makeTempDir } = require('./temp-dirs.js');
const { withStderrLines } = require('./stderr-lines.js');
const { createLifecycleHarness } = require('./lifecycle-harness.js');

const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));
const { createEngine } = require(path.join(PLUGIN_ROOT, 'engine', 'index.js'));

const table = (name, label) => ({
  schemaName: name, displayName: label, pluralName: `${label}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }],
});
const lookup = (referenced, referencing, name) => ({ type: 'OneToMany', referenced, referencing, lookup: { schemaName: name, displayName: 'Parent' } });
const spec = (rows, { app = 'Logs', entries } = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: app },
  entities: [table('contoso_log', 'Log'), table('contoso_entry', 'Entry')],
  relationships: [lookup('contoso_log', 'contoso_log', 'contoso_above'), lookup('contoso_log', 'contoso_entry', 'contoso_logref')],
  ...(rows || entries ? { sampleData: { ...(rows ? { contoso_log: rows } : {}), ...(entries ? { contoso_entry: entries } : {}) } } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
});
const below = (note) => ({ $parent: { entity: 'contoso_log', match: { contoso_note: note } } });

const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const refusal = (statusCode, code) => json(statusCode, { error: { code, message: 'refused' } });
const RESET = { error: 'socket hang up', code: 'ECONNRESET' };
const pathOf = (req) => decodeURIComponent(req.url).replace(/^.*\/v9\.\d/, '');
const isInsert = (req) => req.method === 'POST' && pathOf(req) === '/contoso_logs/Microsoft.Dynamics.CRM.CreateMultiple';
const isCount = (req) => req.method === 'GET' && pathOf(req) === '/contoso_logs?$select=contoso_logid&$count=true';
const isAnchorRead = (req) => req.method === 'GET' && /^\/contoso_logs\([^)]+\)\?\$select=contoso_logid$/.test(pathOf(req));
// The one read of the table after the refusal: its ids and nothing else.
const isReread = (req) => req.method === 'GET' && pathOf(req) === '/contoso_logs?$select=contoso_logid';
const targets = (req) => JSON.parse(req.body).Targets;

// One maker: a workspace of their own over `org`. `on(req)` may answer a request, or a promise of one, in the environment's place.
function maker(org, observer) {
  let on = () => null;
  const sent = [];
  const request = async (req) => {
    sent.push(req);
    return (await on(req)) || org.request(req);
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('rows-once-'), observer ? { observer } : {});
  return async (s, answer = () => null, options = {}) => {
    on = answer;
    sent.length = 0;
    const lines = [];
    const out = await withStderrLines(lines, () => harness.build(s, { verify: false, sleep: async () => {}, ...options })).catch((thrown) => ({ thrown }));
    const stop = out.thrown || (out.result && (out.result.errors || [])[0]) || null;
    return {
      ok: Boolean(out.result && out.result.ok), code: (stop && (stop.code || (stop.cause && stop.cause.code))) || null, message: String((stop && (stop.message || stop.error)) || ''), log: out.log || [],
      records: (out.result && out.result.created && out.result.created.records) || {},
      writes: sent.filter((r) => r.method !== 'GET').map(pathOf), inserts: sent.filter(isInsert).map(targets), gets: sent.filter((r) => r.method === 'GET').map(pathOf),
      said: lines.filter((l) => l.startsWith('WARNING: ')).map((l) => l.split('. ')[0]), told: lines.filter((l) => l.startsWith('WARNING: ')).at(-1), warnings: lines.filter((l) => l.startsWith('WARNING: ')),
      sent: sent.map((r) => `${r.method} ${pathOf(r)}`),
    };
  };
}
// The same through the other two entries that add sample rows: each over its own HTTP client, with `on(req)` as maker's.
async function through(entry, org, s, on) {
  const sent = [];
  const lines = [];
  const http = createAzHttpClient(org.origin, { getToken: () => 'rows-once-token-0123456789', sleep: async () => {}, request: async (req) => { sent.push(req); return (await on(req)) || org.request(req); } });
  const make = async (extra) => { const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('rows-once-')), instanceUrl: org.origin, httpClient: http, ...extra }); await sdk.initWorkspace(); return sdk; };
  const [sdk, provision] = [await make({ solutionUniqueName: s.solution.uniqueName }), await make({})];
  let ok, stop = null;
  await withStderrLines(lines, async () => {
    if (entry === 'provision-entities') {
      const { solution, entities, relationships, sampleData } = s;
      ok = (await provisionEntities({ solution, entities, relationships, sampleData }, { apply: true, sampleData: true }, { sdk, provision })).ok;
    } else {
      const { sampleData, ...rest } = s;
      const environment = { sampleRows: () => sampleData, emit: () => {}, line: (text) => lines.push(String(text)),
        withSampleRun: (work) => work({ origin: org.origin, sdk, provision, dataModel: { entities: {}, statusReasonValues: {} }, seeded: null, records: {} }) };
      const answer = await createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: {} }).run({ op: 'data.add', input: { spec: rest } });
      ok = answer.ok || JSON.stringify(answer.error);
      stop = answer.ok ? null : { code: (answer.error.cause || answer.error).code, message: answer.error.message };
    }
  }).catch((thrown) => { stop = thrown; });
  return { ok, code: stop && stop.code, message: String((stop && stop.message) || ''), inserts: sent.filter(isInsert).map(targets), writes: sent.filter((r) => r.method !== 'GET').map(pathOf), gets: sent.filter((r) => r.method === 'GET').map(pathOf), said: lines.join('') };
}

module.exports = { table, lookup, spec, below, json, refusal, RESET, pathOf, isInsert, isCount, isAnchorRead, isReread, targets, maker, through };
