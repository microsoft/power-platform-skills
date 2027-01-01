'use strict';
// One English app in an organization of English alone, built, rebuilt, interrupted and resumed, left with a publish owed, and verified: run over the plugin of any
// checkout (record-english-only-line.js records 2.31.1 with it; features/english-only-line.test.js runs this one), always against this checkout's stand-in environment.
// What a step sent, answered and stopped with is written down in full, with the ids, times and folders that differ from run to run replaced by their place.
const fs = require('node:fs');
const path = require('node:path');

const APP = 'contoso_desk';
const spec = () => ({
  schemaVersion: 2, languageCode: 1033,
  solution: { uniqueName: 'ContosoDesk', displayName: 'Contoso Desk', publisherPrefix: 'contoso' },
  app: { name: 'Desk', uniqueName: APP },
  entities: [
    {
      schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }, { schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: [{ label: 'Fault', value: 100000000 }, { label: 'Wish', value: 100000001 }] }],
      statusReasons: [{ label: 'Waiting', state: 'Active' }, { label: 'Done', state: 'Inactive' }],
      alternateKeys: [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }],
    },
    { schemaName: 'contoso_note', displayName: 'Note', pluralName: 'Notes', primaryAttribute: { schemaName: 'contoso_subject', displayName: 'Subject' }, columns: [] },
  ],
  forms: [{ entity: 'contoso_ticket', type: 'Main', name: 'Ticket', layout: 'explicit', tabs: [{ name: 'tab_main', label: 'Overview', columns: [{ sections: [{ name: 'sec_main', label: 'Details', fields: ['contoso_name', 'contoso_code', 'contoso_kind'] }] }] }] }],
  views: [{ entity: 'contoso_ticket', name: 'Open tickets', columns: ['contoso_name', 'contoso_kind'], filters: [{ attr: 'contoso_kind', op: 'eq', value: 'Fault' }] }],
  charts: [{ entity: 'contoso_ticket', name: 'Tickets by kind', chartType: 'Pie', groupBy: 'contoso_kind', measure: 'count' }],
  dashboards: [
    { name: 'Plain', tiles: [{ type: 'chart', entity: 'contoso_ticket', chart: 'Tickets by kind', view: 'Open tickets', name: 'By kind' }, { type: 'iframe', url: 'https://contoso.example/map', name: 'Map' }] },
    { name: 'Ops', key: 'ops', reconcile: 'declared', description: 'Daily', tiles: [{ key: 'kind', type: 'chart', entity: 'contoso_ticket', chart: 'Tickets by kind', view: 'Open tickets', name: 'By kind' }, { key: 'map', type: 'iframe', url: 'https://contoso.example/map', name: 'Map' }] },
  ],
  sampleData: {
    contoso_ticket: [{ contoso_name: 'A', contoso_code: 'T-1', contoso_kind: 'Fault', statusReason: 'Waiting' }, { contoso_name: 'B', contoso_code: 'T-2', contoso_kind: 'Wish' }],
    contoso_note: [{ contoso_subject: 'First' }, { contoso_subject: 'Second' }],
  },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Desk', subAreas: [{ entity: 'contoso_ticket' }, { entity: 'contoso_note' }, { dashboard: 'Plain', title: 'Plain' }, { dashboard: 'Ops', title: 'Ops' }] }] }] },
});

const isBoardCreate = (name) => (r) => r.method === 'POST' && /\/systemforms(\?|$)/.test(r.where) && r.body.includes(`"name":"${name}"`);
// Each scenario: its steps, and for a step what the environment does with a request: a fault answers it, or answers null, and the last may change an answer.
const DROPPED = () => ({ error: new Error('socket hang up') });
const LIMITED = { statusCode: 429, headers: { 'retry-after': '1' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }) };
const whenSeen = (matches, answer) => () => { let seen = false; return (r) => { const was = seen; seen = seen || matches(r); return was ? answer() : null; }; };
const isOpsMember = (ids) => (r) => r.method === 'POST' && /\/AddSolutionComponent/.test(r.where) && !!ids.ops && r.body.toLowerCase().includes(ids.ops);
const SCENARIOS = {
  'built, rebuilt and verified': [['build'], ['build'], ['verify']],
  'the create of the declared dashboard refused, and built again': [['build', () => (r) => (isBoardCreate('Ops')(r) ? LIMITED : null)], ['build'], ['build'], ['verify']],
  'the create of the plain dashboard refused, and built again': [['build', () => (r) => (isBoardCreate('Plain')(r) ? LIMITED : null)], ['build'], ['verify']],
  'the connection lost after the declared dashboard was created, and built again': [['build', whenSeen(isBoardCreate('Ops'), DROPPED)], ['build'], ['verify']],
  'the plain dashboard read otherwise than it was sent, so the build holds it, and built again': [['build', () => () => null, (r, res) => (r.method === 'GET' && /\/systemforms\(.*RetrieveUnpublished/.test(r.where) ? { ...res, body: res.body.split('By kind').join('By sort') } : res)], ['build'], ['verify']],
  'the publish of the declared dashboard owed, and built again': [['build', (ids) => whenSeen(isOpsMember(ids), DROPPED)()], ['build'], ['build'], ['verify']],
};

// Ids, times and folders by their place of first appearance, so that two runs that do the same read the same.
function normalizer(root) {
  const seen = new Map();
  const spellings = [root, root.replace(/\\/g, '/'), JSON.stringify(root).slice(1, -1), fs.realpathSync.native(root)].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = String(text);
    for (const s of spellings) out = out.split(s).join('<root>');
    return out.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => { const k = id.toLowerCase(); if (!seen.has(k)) seen.set(k, `<id ${seen.size + 1}>`); return seen.get(k); })
      .replace(/\b[0-9a-f]{32}\b/g, '<token>').replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, '<time>').replace(/(<root>[\\/]+(?:sdk|preview|verify)-)\w+/g, '$1*').replace(/"(ms|durationMs|elapsedMs)":\d+(\.\d+)?/g, '"$1":0');
  };
}

/**
 * Run the scenarios over the plugin of `checkout`, by its own lifecycle harness. `root`: an empty folder for the runs.
 * Answers { scenario: [{ step, requests: ['METHOD where body'], answer, warnings, stop }] }.
 */
async function runLine({ checkout, root, only = Object.keys(SCENARIOS) }) {
  const pluginRoot = path.join(checkout, 'plugins', 'model-apps');

  const { createLifecycleHarness } = require(path.join(checkout, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers', 'lifecycle-harness.js'));
  const { createAttemptSendObserver } = require(path.join(pluginRoot, 'scripts', 'host', 'managed-feature-contract.js'));
  const { readerFor, isolatedReaderFor } = require(path.join(pluginRoot, 'scripts', 'verify-model-app.js'));
  const { readVerifyManifest } = require(path.join(pluginRoot, 'scripts', 'host', 'declared-form-io.js'));
  const { verifySpec } = require(path.join(pluginRoot, 'scripts', 'host', 'verify-spec.js'));
  const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(pluginRoot, 'scripts', 'host', 'maker-sdk.js'));
  const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
  const out = {};
  for (const name of only) {
    const dir = fs.mkdtempSync(path.join(root, 'line-'));
    const org = createLifecycleOrg({ baseLanguage: 1033, provisionedLanguages: [1033], createPublishesDashboardCaptions: false });
    const normal = normalizer(dir);
    const ids = { ops: '' };
    let log = [];
    let fault = () => null;
    let alter = (r, res) => res;
    // Which languages are installed is read beside the build's own connection: written down as the request it is.
    const installed = org.pageServer.languages.provisioned;
    Object.defineProperty(org.pageServer.languages, 'provisioned', { get: () => { log.push('GET RetrieveProvisionedLanguages'); return installed; } });
    const request = async (req) => {
      const url = new URL(req.url);
      const r = { method: req.method, where: decodeURIComponent(url.pathname + url.search), body: req.body == null ? '' : String(req.body) };
      if (isBoardCreate('Ops')(r)) ids.ops = JSON.parse(r.body).formid.toLowerCase();
      log.push(`${r.method} ${r.where} ${r.body}`);
      return fault(r) || alter(r, await org.request(req));
    };
    const harness = createLifecycleHarness({ ...org, request }, dir);
    // verify-model-app.js, with the throwaway workspaces it reads declared items in.
    const verify = async () => {
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(fs.mkdtempSync(path.join(dir, 'verify-'))), instanceUrl: org.origin, httpClient: harness.client });
      await sdk.initWorkspace();
      return verifySpec(spec(), readerFor(sdk, APP, { workspaceDir: harness.workspaceDir, isolatedReader: isolatedReaderFor(org.origin, { httpClient: harness.client }) }), { languageCode: 1033, managedManifest: readVerifyManifest({ workspaceDir: harness.workspaceDir, environment: org.origin, appUniqueName: APP, solutionUniqueName: spec().solution.uniqueName }) });
    };
    out[name] = [];
    for (const [step, makeFault, altered] of SCENARIOS[name]) {
      log = [];
      fault = makeFault ? makeFault(ids) : () => null;
      alter = altered || ((r, res) => res);
      let value = null;
      let stop = null;
      try {
        value = step === 'verify' ? { result: await verify() } : await harness.build(spec(), { verify: false, sendObserver: createAttemptSendObserver(), publicationSettle: { sleep: async () => {} } });
      } catch (e) { stop = `${e.code || ''} ${e.message}`; }
      out[name].push({
        step, requests: log.map(normal), stop: stop && normal(stop),
        answer: value && normal(JSON.stringify(value.result)), warnings: ((value && value.warnings) || []).map(normal),
      });
    }
  }
  return out;
}

module.exports = { SCENARIOS, runLine };
