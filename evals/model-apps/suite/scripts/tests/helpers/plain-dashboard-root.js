'use strict';
// A plain dashboard (one the spec does not declare) built on a sealed engine root (helpers/secure-build-root.js) through the engine
// entry pair, over a Dataverse that keeps each dashboard create and answers its two layers: the saved one (RetrieveUnpublished) as
// the create sent it, and the published one with its captions blank until the dashboard is published (the window the plain record
// publishes in, host/dashboard-plain-publication.js) unless `published` says the layers already agree. Nothing here stands in for
// the root's ordinary publish, guard, permit or store: they are the root's own, and its ordinary registration check is the
// production one (engine-build-parts.js), which a test may only watch or narrow (`verify`), never replace with one that admits.
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./temp-dirs.js');

const BOARD = 'Status board';
const SOLUTION = 'ContosoBoards';
const spec = (dashboards) => ({
  schemaVersion: 2,
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Boards', publisherPrefix: 'contoso' },
  app: { name: 'Boards', uniqueName: 'contoso_boards' },
  entities: [],
  dashboards: dashboards || [{ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
});
const NO_PAGES = Object.freeze({ dispose: async () => ({}) });
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
const SETS = Object.freeze({ systemform: 'systemforms', solution: 'solutions', solutioncomponent: 'solutioncomponents' });
const FORM = /\/systemforms\(([0-9a-f-]{36})\)/i;
const RECORD = /[\\/]dashboard-publication\.[0-9a-f]{64}\.json$/;
const blank = (xml) => String(xml).replace(/<label description="[^"]+"/g, '<label description=""');
// The plain dashboard record files a build left under `dir` (host/dashboard-create-journal.js), as one text.
const recordsIn = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => RECORD.test(`/${f}`)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

// Dataverse as far as a plain dashboard asks it. `hold(request, made)` may give its own answer first (null to let this one answer).
// Each create is kept by its formid; a publish naming it makes its published layer the saved one. `state` ({ made, shown }) is that
// Dataverse's memory, for a later build to find what an earlier one left.
function dashboardsOf({ hold = async () => null, published = false, state = { made: new Map(), shown: new Set() } } = {}) {
  const { made, shown } = state;
  return async (request) => {
    const given = await hold(request, made);
    if (given) return given;
    const where = request.path.replace(/^\/api\/data\/v9\.\d/, '');
    const set = /^\/EntityDefinitions\(LogicalName='([a-z]+)'\)\?\$select=EntitySetName$/.exec(where);
    if (set && SETS[set[1]]) return { status: 200, body: { EntitySetName: SETS[set[1]], LogicalName: set[1] } };
    if (request.method === 'POST' && /^\/systemforms(\?|$)/.test(where)) {
      const body = JSON.parse(request.body);
      made.set(String(body.formid).toLowerCase(), body);
      if (published) shown.add(String(body.formid).toLowerCase());
      return { status: 204, headers: { 'OData-EntityId': `https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(${body.formid})` } };
    }
    if (request.method === 'POST' && where === '/PublishXml') {
      for (const m of String(JSON.parse(request.body).ParameterXml).matchAll(/<dashboard>([^<]+)<\/dashboard>/g)) shown.add(m[1].toLowerCase());
      return { status: 204 };
    }
    if (request.method === 'POST' && where === '/AddSolutionComponent') return { status: 200, body: { id: '99999999-9999-4999-8999-999999999999' } };
    const form = request.method === 'GET' && FORM.exec(where);
    if (form && made.has(form[1].toLowerCase())) {
      const id = form[1].toLowerCase();
      const b = made.get(id);
      const row = { formid: id, name: b.name, description: b.description === undefined ? null : b.description, formxml: b.formxml, type: 0, objecttypecode: 'none', istabletenabled: Boolean(b.istabletenabled) };
      const saved = where.includes('RetrieveUnpublished');
      return { status: 200, body: saved || shown.has(id) ? row : { ...row, formxml: blank(row.formxml) } };
    }
    if (form) return { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
    return null;
  };
}

// One build of the plain dashboard's phase on a sealed engine root. Answers what the build threw, the root's posts and seen
// requests (each `{ method, path, headers, body }`), the workspace the build ran in and the run's publication barrier. `dashboards`
// replaces the spec's one plain dashboard; `carried(ref)` answers the lease the pair seals in place of the root's own, and
// `grouped(groups)` the binding groups the body is handed in place of the ones the root latched, and `verify(real)` the terminal
// part's ordinary registration check in place of the production one `real`.
async function plainDashboardBuild({ hold, published, state, dashboards, workspaceDir = makeTempDir('root-plain-dashboard-'), phases = ['dashboards'], before = () => {}, carried = (ref) => ref, grouped = (groups) => groups, verify = (real) => real } = {}) {
  const { createEngineEntry, openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const { secureBuildRoot, ORG, countingSeal } = require('./secure-build-root.js');
  const { TERMINAL } = require('./build-root-witness.js');
  const { D_KIT } = require('./gate-pairs-dispatch.js');
  const { MC_KIT } = require('./gate-pairs.js');
  const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
  const pair = createEngineEntry();
  const counting = countingSeal((ops, ref) => pair.seal(ops, carried(ref)));
  const s = spec(dashboards);
  const root = await secureBuildRoot({
    spec: s, answer: dashboardsOf({ hold, published, state }), extra: { dispatch: D_KIT, managedCreate: MC_KIT }, configuration: CONFIGURATION, seal: counting.seal,
    terminal: Object.freeze({ ...TERMINAL, runManagedFeature, protectedConfigurationFor: engineBuildParts(ORG).terminal.protectedConfigurationFor, consumeOrdinaryClaim: verify(engineBuildParts(ORG).terminal.consumeOrdinaryClaim) }),
  });
  const errors = [];
  let value;
  try {
    const groups = openBuildBindingGroups(s, { apply: true, env: ORG, workspaceDir, appDir: workspaceDir, barrier: root.built.publicationBarrier });
    root.built.latchBindingGroups(groups);
    before({ root, workspaceDir });
    value = await root.built.withAttempt('attempt', (lease) => pair.run(s, {
      apply: true, publish: true, workspaceDir, appDir: workspaceDir, env: ORG, bindingGroups: grouped(groups), phases, genpage: NO_PAGES, warn: () => {},
      publicationSettle: { sleep: async () => {} },
    }, lease.ops)).catch((err) => { errors.push(err); });
  } finally { await root.close(); }
  return { errors, value, posts: root.posts(), seen: root.seen, workspaceDir, barrier: root.built.publicationBarrier };
}

module.exports = { plainDashboardBuild, dashboardsOf, recordsIn, RECORD, BOARD, SOLUTION };
