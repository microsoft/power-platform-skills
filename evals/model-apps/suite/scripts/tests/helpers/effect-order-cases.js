'use strict';
// The cases entry-effect-order.test.js runs beyond the command-line goldens' own (helpers/cli-cases-*.js and the read pins' extra
// cases): a NORMAL run (exit 0) of each engine-hosting entry whose goldens hold only refusals and failures, and `--help` for the
// entries whose goldens never pass it. Each normal run goes over the generic fake Power Platform (fake-power-platform-preload.js) or
// the generative-page fake, with the fewest answers that carry the script to a successful end: the point is WHEN its requests, files
// and output happen relative to each other, which only a run that gets past its first read can show.
//
// A rule answers every request whose path holds `pathIncludes` (the query string is not part of the path), the first matching rule
// winning — so the specific answers come before the catch-all `ok('/', …)`. An entity set name is answered per table, because the
// scripts build the next URL from it.
//
// plan-app-promotion.js has no normal run here: its only success is a READY plan, which needs the SDK's whole readiness protocol
// answered for two environments, and no fake answers it. Its runs that send requests and then fail are pinned (reads-pin-cases.js).
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const { write, copy, contract } = require('./cli-case-kit.js');
const { ENV, dv, ok } = require('./cli-cases-env-reads.js');
const { APP_ID } = require('./fake-genpage-server.js');

const SPEC = path.resolve(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json');
const APP = '11111111-1111-4111-8111-111111111111';
const APP_UNIQUE = '55555555-5555-4555-8555-555555555555';
const SITEMAP = '44444444-4444-4444-8444-444444444444';
const TABLE_META = '66666666-6666-4666-8666-666666666666';
const PAGE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHARED_PAGE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const ENTITY_SETS = {
  solution: 'solutions', publisher: 'publishers', webresource: 'webresourceset', savedquery: 'savedqueries',
  savedqueryvisualization: 'savedqueryvisualizations', systemform: 'systemforms', appmodule: 'appmodules', sitemap: 'sitemaps',
  appmodulecomponent: 'appmodulecomponents', uxagentproject: 'uxagentprojects', connectionreference: 'connectionreferences',
};
const entitySets = () => Object.entries(ENTITY_SETS).map(([logical, set]) => ok(`EntityDefinitions(LogicalName='${logical}')`, { EntitySetName: set, LogicalName: logical }));
const nothingElse = () => ok('/', { value: [] }, 'GET');

const appRow = (uniquename) => ({
  appmoduleid: APP, appmoduleidunique: APP_UNIQUE, uniquename, name: 'Contoso', componentstate: 0, ismanaged: false,
  overwritetime: '1900-01-01T00:00:00Z', solutionid: 'fd140aae-4df4-11dd-bd17-0019b9312238',
});
// One table and nothing else: the smallest spec verify and the teardown preview accept (a spec needs a table or an app-shell entry).
const ONE_TABLE = {
  solution: { uniqueName: 'ContosoProjects', displayName: 'Contoso Projects', publisherPrefix: 'new' },
  app: { name: 'Project Tracker' },
  entities: [{ schemaName: 'new_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] }],
};
const oneTableSpec = (ctx) => write(ctx, 'app/app-spec.json', JSON.stringify(ONE_TABLE));
const withSetup = (setup) => ({ setup });

function normalRuns() {
  return [
    dv('provision-solution.js', 'fake/exit0-created', [ENV, 'ContosoCore', 'Contoso Core'], [
      ...entitySets(),
      ok('publishers', { value: [{ publisherid: '22222222-2222-4222-8222-222222222222', uniquename: 'contoso', customizationprefix: 'contoso' }] }),
      ok('solutions', { value: [] }),
      ok('solutions', { solutionid: '33333333-3333-4333-8333-333333333333' }, 'POST'),
    ]),
    dv('add-page-to-solution.js', 'fake/exit0-added', [ENV, 'ContosoCore', APP, '--page-ids', PAGE], [
      ok("EntityDefinitions(LogicalName='uxagentproject')", { ObjectTypeCode: 10501, LogicalName: 'uxagentproject' }),
      ok('/', {}, 'POST'),
    ]),
    dv('list-command-states.js', 'fake/exit0-no-commands', ['--env', ENV, '--app', 'contoso_app'], [
      ok("EntityDefinitions(LogicalName='appaction')", { IsOptimisticConcurrencyEnabled: true }),
      ok('RetrieveUnpublishedMultiple', { value: [appRow('contoso_app')] }),
      ok('appmodules', { value: [appRow('contoso_app')] }),
      nothingElse(),
    ]),
    // The table is not there any more: a preview asks nothing else of it then.
    dv('teardown-model-app.js', 'fake/exit0-preview', ['--env', ENV, '--spec', '@app/app-spec.json'], [
      ...entitySets(),
      { ...ok("EntityDefinitions(LogicalName='new_project')", { error: { code: '0x80060888', message: 'Could not find an entity with the specified name.' } }), status: 404 },
      nothingElse(),
    ], withSetup(oneTableSpec)),
    dv('verify-model-app.js', 'fake/exit0-pass', ['--env', ENV, '--spec', '@app/app-spec.json'], [
      ...entitySets(),
      ok('v9.0/EntityDefinitions', { value: [{ LogicalName: 'new_project', SchemaName: 'new_project', EntitySetName: 'new_projects', MetadataId: TABLE_META, IsCustomEntity: true, DisplayName: { UserLocalizedLabel: { Label: 'Project' } } }] }),
      ok('appmodulecomponents', { value: [{ objectid: TABLE_META, componenttype: 1 }] }),
      ok('appmodules', { value: [appRow('new_projecttracker')] }),
      nothingElse(),
    ], withSetup(oneTableSpec)),
    // The navigation needs one area: an app whose sitemap has none is refused as one the SDK could not read consistently.
    dv('download-model-app.js', 'fake/exit0-downloaded', ['--env', ENV, '--app', 'contoso_app', '--out', 'out', '--language-code', '1033'], [
      ...entitySets(),
      ok('appmodules', { value: [appRow('contoso_app')] }),
      ok('appmodulecomponents', { value: [{ objectid: SITEMAP, componenttype: 62, _appmoduleidunique_value: APP_UNIQUE }] }),
      ok('sitemaps', { value: [{
        sitemapid: SITEMAP, sitemapname: 'Contoso', sitemapnameunique: 'contoso_app', componentstate: 0,
        sitemapxml: '<SiteMap IntroducedVersion="7.0.0.0"><Area Id="a1" Title="Work"><Group Id="g1" Title="Links"><SubArea Id="s1" Title="Status" Url="https://contoso.example/status" /></Group></Area></SiteMap>',
      }] }),
      nothingElse(),
    ]),
    // The generative-page fake serves one app (APP_ID) whose navigation names the page: no other app does, so it is not shared.
    {
      script: 'genpage-shared-check.js',
      id: 'fake/exit0-not-shared',
      argv: ['--env', ENV, '--app-id', APP_ID, '--page-id', SHARED_PAGE],
      preload: path.join(__dirname, 'fake-genpage-preload.js'),
      env: { FAKE_GENPAGE: JSON.stringify({ pages: [{ id: SHARED_PAGE, name: 'alpha', config: { dataSources: ['account'], model: '' }, prompt: 'Two' }], app: { published: [SHARED_PAGE] } }) },
    },
  ];
}

function helpRuns() {
  const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
  return ['preview-app.js', 'preview-form.js', 'write-app-spec-doc.js']
    .flatMap((script) => contract(script, [['help', ['--help'], { setup: spec }]]));
}

// provision-entities.js has its normal run over the fake lifecycle environment, the one fake that makes tables, columns,
// relationships and records as it is asked to: the run with the most writes of any entry here.
function provisionRuns() {
  return [{
    script: 'provision-entities.js',
    id: 'fake/exit0-provisioned',
    argv: ['--env', ENV, '--input', '@app/app-spec.json', '--apply', '--sample-data'],
    preload: path.join(__dirname, 'write-pin-lifecycle-org-preload.js'),
    setup: (ctx) => copy(ctx, SPEC, 'app/app-spec.json'),
  }];
}

function extraEffectOrderCases() {
  return [...normalRuns(), ...helpRuns(), ...provisionRuns()];
}

module.exports = { extraEffectOrderCases };
