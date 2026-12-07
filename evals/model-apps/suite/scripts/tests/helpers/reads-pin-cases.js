'use strict';
// The cases reads-pinned.test.js runs beyond the output goldens' own (helpers/cli-cases-env-*.js, cli-cases-host-tools.js): answers the
// goldens' fakes were never asked to give — a read that succeeds, an empty answer, a continuation, metadata the discovery refuses — so the
// pins hold what each read script sends and prints when the environment answers, not only when it refuses.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const { write, copy } = require('./cli-case-kit.js');
const { zipOf } = require('./translation-export.js');

const ENV = 'https://contoso.crm.dynamics.com';
const TARGET = 'https://fabrikam.crm.dynamics.com';
const preload = (name) => path.join(__dirname, name);
const SPEC = path.resolve(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json');

// A run over the generic fake Power Platform (fake-power-platform-preload.js) with the real Dataverse request code: a request no rule
// answers is left unanswered, as cli-cases-env-reads.js's own `dv` cases are.
const ok = (pathIncludes, body, host = 'contoso.crm.dynamics.com') => ({ host, pathIncludes, method: 'GET', status: 200, body });
const dv = (script, id, argv, failures = [], extra = {}) => ({
  script,
  id,
  argv,
  preload: preload('fake-power-platform-preload.js'),
  setup: (ctx) => { write(ctx, 'platform.json', JSON.stringify({ realDataverseRequest: true, failures })); if (extra.setup) extra.setup(ctx); },
  env: (ctx) => ({ FAKE_PLATFORM: path.join(ctx.run, 'platform.json') }),
});

// list-custom-apis.js over its own fake (fake-custom-api-preload.js), which answers the one discovery read from a fixture.
const customApis = (id, argv, fixture) => ({
  script: 'list-custom-apis.js',
  id,
  argv,
  preload: preload('fake-custom-api-preload.js'),
  setup: (ctx) => write(ctx, 'fixture.json', JSON.stringify(fixture)),
  env: (ctx) => ({ FAKE_CUSTOM_API_FIXTURE: path.join(ctx.run, 'fixture.json'), FAKE_CUSTOM_API_LOG: path.join(ctx.run, 'requests.json') }),
});
const api = (uniquename, extra = {}) => ({
  customapiid: `00000000-0000-4000-8000-${String(uniquename.length).padStart(12, '0')}`,
  uniquename, name: uniquename, displayname: uniquename, isfunction: false, bindingtype: 0, isprivate: false,
  CustomAPIRequestParameters: [{ uniquename: 'Input', type: 10, isoptional: false }],
  CustomAPIResponseProperties: [{ type: 10 }],
  ...extra,
});

// A package the promotion planner can read: the three manifests of a managed solution.
const SOLUTION_XML = '<?xml version="1.0" encoding="utf-8"?><ImportExportXml version="9.2" SolutionPackageVersion="9.2" languagecode="1033"><SolutionManifest>'
  + '<UniqueName>ContosoTickets</UniqueName><Version>1.0.0.0</Version><Managed>1</Managed><Publisher><UniqueName>contoso</UniqueName>'
  + '<CustomizationPrefix>contoso</CustomizationPrefix></Publisher><RootComponents/></SolutionManifest></ImportExportXml>';
const solutionZip = () => zipOf([
  { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/octet-stream"/></Types>' },
  { name: 'solution.xml', data: SOLUTION_XML },
  { name: 'customizations.xml', data: '<?xml version="1.0"?><ImportExportXml><Entities/></ImportExportXml>' },
]);
const promotionArgv = ['--source-env', ENV, '--target-env', TARGET, '--package', 'solution.zip', '--app', 'contoso_support'];

function extraReadsPinCases() {
  const lookup = { uniquename: 'Target', type: 5, isoptional: true, logicalentityname: 'account' };
  return [
    customApis('fake/lookups-and-kinds', [ENV, '--entities', ' account , ,contact'], { apis: [
      api('contoso_Zeta', { CustomAPIRequestParameters: [lookup, { uniquename: 'Count', type: 7, isoptional: false }, { uniquename: 'Odd', type: 12, isoptional: false }] }),
      api('contoso_alpha', { isfunction: true, bindingtype: 1, boundentitylogicalname: 'contact', CustomAPIRequestParameters: [{ uniquename: 'Any', type: 5, isoptional: false }] }),
      api('contoso_Rows', { bindingtype: 2, boundentitylogicalname: 'account' }),
      api('contoso_Entity', { CustomAPIResponseProperties: [{ type: 3 }] }),
      api('constructor', { displayname: null, name: null, CustomAPIRequestParameters: [{ uniquename: 'constructor', type: 0, isoptional: false }] }),
    ] }),
    customApis('fake/continuation', [ENV], { responseBody: { value: [], '@odata.nextLink': `${ENV}/api/data/v9.2/customapis?$skiptoken=2` } }),
    customApis('fake/no-value', [ENV], { responseBody: { values: [] } }),
    customApis('fake/privacy-unreadable', [ENV], { responseBody: { value: [{ uniquename: 'contoso_X', isprivate: 'no' }] } }),
    customApis('fake/expansion-missing', [ENV], { apis: [api('contoso_Echo')], unreadable: { navigation: 'CustomAPIRequestParameters', missing: true } }),
    customApis('fake/lookup-unreadable', [ENV], { apis: [api('contoso_Echo', { CustomAPIRequestParameters: [{ uniquename: 'Ref', type: 5, isoptional: 'yes' }] })] }),
    customApis('fake/duplicate-parameter', [ENV], { apis: [api('contoso_Echo', { CustomAPIRequestParameters: [{ uniquename: 'A', type: 10, isoptional: false }, { uniquename: 'A', type: 10, isoptional: false }] })] }),
    dv('solutions.js', 'fake/inspect-found', ['inspect', '--env', ENV, '--solution', 'ContosoCore'], [ok('solutions', { value: [{
      solutionid: '00000000-0000-4000-8000-000000000101', uniquename: 'ContosoCore', friendlyname: 'Contoso Core', version: '1.0.0.0', ismanaged: false,
      publisherid: { publisherid: '00000000-0000-4000-8000-000000000102', uniquename: 'contoso', friendlyname: 'Contoso', customizationprefix: 'contoso' },
    }] })]),
    dv('solutions.js', 'fake/inspect-not-found', ['inspect', '--env', ENV, '--solution', 'ContosoCore'], [ok('solutions', { value: [] })]),
    dv('plan-app-promotion.js', 'fake/package-unanswered', promotionArgv, [], { setup: (ctx) => write(ctx, 'solution.zip', solutionZip()) }),
    dv('plan-app-promotion.js', 'fake/not-a-zip', promotionArgv, [], { setup: (ctx) => write(ctx, 'solution.zip', 'PK\u0003\u0004 not really a zip\n') }),
    dv('write-app-spec-doc.js', 'fake/env-unanswered', ['--spec', '@app/app-spec.json', '--env', ENV, '--out', 'out/plan.md'], [], { setup: (ctx) => copy(ctx, SPEC, 'app/app-spec.json') }),
    dv('write-app-spec-doc.js', 'fake/env-no-app', ['--spec', '@app/app-spec.json', '--env', ENV, '--out', 'out/plan.md'], [ok('appmodules', { value: [] })], { setup: (ctx) => copy(ctx, SPEC, 'app/app-spec.json') }),
  ];
}

module.exports = { extraReadsPinCases, ENV, solutionZip };
