'use strict';
// A command line that does each option justice: for every script (and each of its commands) the smallest argv that gets past its checks, and
// for every option a value to add to it. lib/surface-scenarios.js makes the recorded scenarios of these. An option with no value here, or a
// script with no base, is a red in the coverage join, so a new one cannot pass unseen.
//
// A value need not succeed: both versions are given the same one, and what is compared is everything they do with it.
const fs = require('node:fs');
const path = require('node:path');
const { ENVIRONMENT } = require('./setup.js');

const GUID = '44444444-4444-4444-8444-444444444444';
const FIRST_GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const APP = 'contoso_memoryreview'; // the name of the suite's measured app (memory-budget.js APP_NAME)
const app = (run, ...more) => path.join(run, 'app', ...more);
const spec = (run) => `@${app(run, 'app-spec.json')}`;
const put = (run, name, text) => { fs.writeFileSync(app(run, name), text); return app(run, name); };
const PLAN = '# Plan\n\n## Pages\n\n| Page | File | Purpose |\n| --- | --- | --- |\n| Page 0 | Page0.tsx | Review |\n';
const PAGE = "import * as React from 'react';\nexport default function KitchenPage() { return <div>Kitchen</div>; }\n";
// What a package starts with (a zip's local file header), and no more: the fakes stage whatever bytes they are sent.
const PACKAGE = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(' a solution package')]);

// Set-ups, run by the same version first (memory-budget.js measure(): each is a command line of its own, on the same fake).
const APPLY = { script: 'build-model-app.js', args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run), '--workspace', path.join(run, 'workspace'), '--apply'] };
const APPS = { script: 'apps.js', args: () => ['list', '--env', ENVIRONMENT], setup: APPLY };
const PAGES = { script: 'genpage.js', args: () => ['list', '--env', ENVIRONMENT], setup: APPS };
// The ids of the app and its first page, from what the listings printed: [the apply's, the apps', the pages'].
const appId = (printed) => (FIRST_GUID.exec((printed && printed[1]) || '') || [GUID])[0];
const pageId = (printed) => (FIRST_GUID.exec((printed && printed[2]) || '') || [GUID])[0];
const deployed = { setup: PAGES, input: 'pages3' };
const applied = { setup: 'apply-input' };

// { args(run, printed) without the option under test; setup, input; files(run) laid down before it runs; needsApprovedPlan }
// What the Power Platform hosts hold for the commands that read connections and connectors, in the config of the suite's own stand-in
// (helpers/fake-power-platform.js): two connections, one per connector, and each connector's operations.
const API = '/providers/Microsoft.PowerApps/apis';
const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const connection = (id, api, displayName) => ({ name: id, id: `${API}/${api}/connections/${id}`, type: 'Microsoft.PowerApps/apis/connections', properties: { apiId: `${API}/${api}`, displayName, statuses: [{ status: 'Connected' }], environment: { id: `/providers/Microsoft.PowerApps/environments/${ENVIRONMENT_ID}`, name: ENVIRONMENT_ID } } });
const operation = (operationId, summary) => ({ operationId, summary, parameters: [{ name: 'id', in: 'query', required: true, type: 'string' }], responses: { 200: { description: 'OK', schema: { type: 'object', properties: { id: { type: 'string' } } } } } });
const definition = (paths) => ({ swagger: '2.0', info: { title: 'Contoso', version: '1.0' }, host: 'connector.contoso.example', basePath: '/', schemes: ['https'], paths });
const PLATFORM = {
  connections: [connection('c0', 'shared_office365', 'maker@contoso.onmicrosoft.com'), connection('c1', 'shared_sql', 'contoso-sql')], pageSize: 1,
  swaggers: { shared_office365: definition({ '/mail': { post: operation('SendEmailV2', 'Send an email') } }), shared_sql: definition({ '/items': { get: operation('GetItems', 'Get rows') } }) },
};

const MODEL_APPS = {
  'add-page-to-solution': { '': { args: (run, p) => [ENVIRONMENT, 'ContosoKitchen', appId(p)], ...deployed } },
  'ai-preflight': { '': { args: () => ['--env', ENVIRONMENT] } },
  apps: { list: { args: () => ['list', '--env', ENVIRONMENT], ...applied }, create: { args: (run, p) => ['create', '--env', ENVIRONMENT, '--name', 'Second App', '--solution', 'ContosoKitchen', '--page-id', pageId(p)], ...deployed } },
  'build-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run)] } },
  'capture-fixture': { '': { args: (run) => ['--working-dir', app(run), '--eval', '1', '--slug', 'regress', '--skip-verify'] } },
  'check-auth': { '': { args: () => ['--env', ENVIRONMENT] } },
  'check-griffel-styles': { '': { args: (run) => ['--file', app(run, 'Page0.tsx')], input: 'pages3' } },
  'check-page-files': { '': { args: (run) => ['--plan', app(run, 'genpage-plan.md')], files: (run) => put(run, 'genpage-plan.md', PLAN) } },
  'check-version': { '': { args: () => [] } },
  'configuration-recovery': {
    inspect: { args: (run) => ['inspect', '--app-dir', app(run)] },
    prepare: { args: (run) => ['prepare', '--app-dir', app(run), '--env', ENVIRONMENT, '--unit', 'none', '--resolution', 'defer'] },
    resolve: { args: (run) => ['resolve', '--app-dir', app(run), '--env', ENVIRONMENT, '--unit', 'none', '--resolution', 'defer', '--approval-token', 'none'] },
  },
  connector: {
    operations: { platform: PLATFORM, args: () => ['operations', '--env', ENVIRONMENT, '--connector-id', 'shared_office365', '--connection-id', 'c0'] },
    schema: { platform: PLATFORM, args: () => ['schema', '--env', ENVIRONMENT, '--connector-id', 'shared_office365', '--connection-id', 'c0', '--operation', 'SendEmailV2'] },
  },
  'create-connection-reference': { '': { args: () => [ENVIRONMENT, 'contoso_ref', '/providers/Microsoft.PowerApps/apis/shared_office365'] } },
  'data-fix': {
    plan: { args: (run) => ['plan', '--env', ENVIRONMENT, '--app-dir', app(run), '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', '10'], service: 'data-fix' },
    apply: { args: (run, p, handed) => ['apply', '--env', ENVIRONMENT, '--app-dir', app(run), ...handed], service: 'data-fix', approves: true },
    resume: { args: (run, p, handed) => ['resume', '--env', ENVIRONMENT, '--app-dir', app(run), ...handed], service: 'data-fix', approves: true },
    revert: { args: (run, p, handed) => ['revert', '--env', ENVIRONMENT, '--app-dir', app(run), ...handed.slice(0, 2)], service: 'data-fix', approves: true },
  },
  // A body goes with a write: on a GET it is sent without framing, and no service answers it (a finding of its own).
  'dataverse-request': { '': { args: () => [ENVIRONMENT, 'GET', 'organizations?$select=name'], withOption: { body: () => [ENVIRONMENT, 'PATCH', 'organizations(11111111-0000-4000-8000-000000000001)'] } } },
  'download-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--app', APP, '--out', path.join(run, 'dl')], ...applied } },
  'feature-flags': { '': { args: () => ['--list'] } },
  'generate-page-manifest': { '': { args: (run) => [app(run), 'page-0'] } },
  'genpage-base': {
    record: { args: (run) => ['record', '--page-id', GUID, '--file', app(run, 'Page0.tsx')], input: 'pages3' },
    check: { args: (run, p) => ['check', '--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p), '--file', app(run, 'Page0.tsx')], ...deployed },
  },
  'genpage-plan-provenance': { '': { args: (run) => ['--plan', app(run, 'genpage-plan.md')], files: (run) => put(run, 'genpage-plan.md', PLAN) } },
  'genpage-shared-check': { '': { args: (run, p) => ['--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p)], ...deployed } },
  'genpage-upload': { '': { args: (run, p) => ['--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p), '--code-file', app(run, 'Page0.tsx'), '--prompt', 'p', '--agent-message', 'm'], ...deployed } },
  'genpage-worker-output': { '': { args: (run) => ['--file', app(run, 'Page0.tsx')], input: 'pages3' } },
  genpage: {
    list: { args: () => ['list', '--env', ENVIRONMENT], ...deployed },
    download: { args: (run, p) => ['download', '--env', ENVIRONMENT, '--page-id', pageId(p), '--output-directory', path.join(run, 'dl')], ...deployed },
    types: { args: (run) => ['types', '--env', ENVIRONMENT, '--data-sources', 'contoso_project', '--output-file', app(run, 'RuntimeTypes.ts')], ...deployed },
    'add-to-app': { args: (run, p) => ['add-to-app', '--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p)], ...deployed },
    'remove-from-app': { args: (run, p) => ['remove-from-app', '--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p)], ...deployed },
    delete: { args: (run, p) => ['delete', '--env', ENVIRONMENT, '--page-id', pageId(p)], ...deployed },
    'prepare-compiler-refresh': { args: (run, p) => ['prepare-compiler-refresh', '--env', ENVIRONMENT, '--page-id', pageId(p), '--file', app(run, 'Page0.tsx')], ...deployed },
  },
  'get-lookup-metadata': { '': { args: () => ['--env', ENVIRONMENT, '--tables', 'contoso_project'], ...applied } },
  'launch-playwright-mcp': { '': { args: () => [] } },
  'lint-app-spec': { '': { args: (run) => ['--spec', spec(run)] } },
  'list-command-states': { '': { args: () => ['--env', ENVIRONMENT, '--app', APP], ...applied } },
  'list-connections': { '': { platform: PLATFORM, args: () => [ENVIRONMENT] } },
  'list-custom-apis': { '': { args: () => [ENVIRONMENT] } },
  'list-dataverse-operations': { '': { args: () => [] } },
  'list-languages': { '': { args: () => ['--env', ENVIRONMENT] } },
  'list-tables': { '': { args: () => ['--env', ENVIRONMENT], ...applied } },
  modelapps: {
    'spec.validate': { args: (run) => ['spec.validate', '--spec', spec(run)] },
    'spec.lint': { args: (run) => ['spec.lint', '--spec', spec(run)] },
    'spec.render': { args: (run) => ['spec.render', '--spec', spec(run)] },
    'app.plan': { args: (run) => ['app.plan', '--spec', spec(run), '--env', ENVIRONMENT] },
    'app.verify': { args: (run) => ['app.verify', '--spec', spec(run), '--env', ENVIRONMENT], ...applied },
  },
  'plan-app-promotion': { '': { args: (run) => ['--source-env', ENVIRONMENT, '--target-env', ENVIRONMENT, '--package', app(run, 'solution.zip'), '--app', APP], files: (run) => put(run, 'solution.zip', PACKAGE) } },
  'preview-app': { '': { args: (run) => ['--spec', spec(run)] } },
  'preview-form': { '': { args: (run) => ['--spec', spec(run)] } },
  'promote-intent-pages': { '': { args: (run) => ['--spec', spec(run), '--working-dir', app(run)], input: 'pages3' } },
  'provision-entities': { '': { args: (run) => ['--env', ENVIRONMENT, '--input', spec(run)] } },
  'provision-solution': { '': { args: () => [ENVIRONMENT, 'ContosoSecond', 'Contoso Second'] } },
  'regenerate-verified-icons': { '': { args: () => [] } },
  'resolve-interaction-mode': { '': { args: () => [] } },
  'smoke-eval': { '': { args: () => ['--env', ENVIRONMENT] } },
  'solution-settings': {
    template: { args: (run) => ['template', '--package', app(run, 'solution.zip'), '--out', app(run, 'settings.json')], files: (run) => put(run, 'solution.zip', PACKAGE) },
    import: { args: (run) => ['import', '--env', ENVIRONMENT, '--package', app(run, 'solution.zip'), '--settings', app(run, 'settings.json')], files: (run) => { put(run, 'solution.zip', PACKAGE); put(run, 'settings.json', '{"EnvironmentVariables":[],"ConnectionReferences":[]}'); } },
  },
  solutions: { inspect: { args: () => ['inspect', '--env', ENVIRONMENT, '--solution', 'ContosoKitchen'], ...applied } },
  'teardown-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run)], ...applied } },
  'verify-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run)], ...applied } },
  'write-app-spec-doc': { '': { args: (run) => ['--spec', spec(run)] } },
  'write-page-plan': { '': { args: (run) => ['--spec', spec(run), '--working-dir', app(run)], input: 'pages3' } },
};

const SCAFFOLD = { script: 'pcf-scaffold.js', args: (run) => ['--template', 'field-standard', '--namespace', 'Contoso.Controls', '--name', 'StarRating', '--out', app(run, 'StarRating')] };
const control = (run) => app(run, 'StarRating');
const scaffolded = { setup: SCAFFOLD };
const intentFile = (run, tree) => fs.copyFileSync(path.join(tree.fixtures, 'pcf-verify', '001-intent-field-clean', 'pcf-intent.json'), app(run, 'pcf-intent.json'));
const PCF = {
  'check-auth': { '': { args: () => ['--env', ENVIRONMENT] } },
  'check-version': { '': { args: () => [] } },
  'lint-pcf': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'pcf-build': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'pcf-ci-build': { '': { args: () => ['--template', 'field-standard'] } },
  'pcf-doctor': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'pcf-gates': { '': { args: (run) => ['--project', control(run), '--skip', 'lint,test,build'], ...scaffolded } },
  'pcf-inventory': { '': { args: () => ['--env', ENVIRONMENT], service: 'pcf' } },
  'pcf-push': { '': { args: (run) => ['--project', control(run), '--env', ENVIRONMENT, '--solution', 'ContosoCore'], ...scaffolded, service: 'pcf' } },
  'pcf-scaffold': { '': { args: (run) => SCAFFOLD.args(run) } },
  'pcf-upgrade': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'resolve-interaction-mode': { '': { args: () => [] } },
  'telemetry-config': { '': { args: () => ['--action', 'status'] } },
  'verify-pcf': { '': { args: () => ['--env', ENVIRONMENT, '--control', 'new_Contoso.StarRating', '--table', 'account', '--form', 'Information', '--column', 'name'], service: 'pcf' } },
  'write-pcf-plan': { '': { args: (run) => ['--intent', `@${app(run, 'pcf-intent.json')}`], files: intentFile } },
};

// Every option's value, by name; `script --option` (or `script command --option`) when one script reads the name its own way.
const VALUES = {
  env: () => ENVIRONMENT, app: () => APP, spec, workspace: (run) => path.join(run, 'workspace'), 'app-dir': (run) => app(run), out: (run) => path.join(run, 'dl'), output: (run) => path.join(run, 'dl'),
  'app-id': (run, p) => appId(p), 'page-id': (run, p) => pageId(p), 'page-ids': (run, p) => pageId(p), 'connection-refs': () => GUID,
  search: () => 'contoso', type: () => 'custom', tables: () => 'contoso_project', entities: () => 'contoso_project', entity: () => 'contoso_project', location: () => 'MainTab',
  name: () => 'Renamed', 'name-file': (run) => put(run, 'name.txt', 'Named By File'), solution: () => 'ContosoKitchen', 'unique-name': () => 'contoso_second', description: () => 'A description', title: () => 'A title',
  stage: () => 'data', only: () => 'data-model', skip: () => 'publish', from: () => 'views', to: () => 'forms', 'language-code': () => '1033', languageCode: () => '3082',
  authorize: () => 'adopt:view:contoso_project/Open', 'deployment-settings': (run) => put(run, 'deployment.json', '{"EnvironmentVariables":[],"ConnectionReferences":[]}'), 'acknowledge-quarantined-configuration': () => GUID,
  'managed-manifest': (run) => put(run, 'none.json', '{}'), unit: () => 'none', resolution: () => 'cancel-unsent', 'approval-token': () => 'none', 'quarantine-id': () => GUID,
  'connector-id': () => '/providers/Microsoft.PowerApps/apis/shared_sql', 'connection-id': () => 'c1', operation: () => 'GetItems', dataset: () => 'default', table: () => 'contoso_ticket', 'display-name': () => 'A name',
  filter: () => "contoso_status eq 'open'", set: () => '{"contoso_note":"other"}', 'max-rows': () => '1', request: (run) => put(run, 'request.json', '{"table":"contoso_ticket","mode":"filter","filter":"contoso_status eq \'open\'","set":{"contoso_note":"x"},"maxRows":5}'),
  'plan-id': () => GUID, approve: () => '0'.repeat(64), 'batch-size': () => '1', 'max-throttle-wait-ms': () => '1000',
  body: () => '{"name":"x"}', timeout: () => '5000', 'confirmed-apps': () => 'contoso_other', 'code-file': (run) => put(run, 'Other.tsx', PAGE), 'compiled-code-file': (run) => put(run, 'Other.js', 'x'), file: (run) => put(run, 'Other.tsx', PAGE),
  'data-sources': () => 'contoso_project', prompt: () => 'another prompt', 'prompt-file': (run) => put(run, 'prompt.txt', 'a "quoted" prompt %PATH%\r\nñ'), 'agent-message': () => 'another message', 'agent-message-file': (run) => put(run, 'agent.txt', 'a message'),
  model: () => 'a-model', connectors: (run) => put(run, 'connectors.json', '[]'), actions: (run) => put(run, 'actions.json', '[]'), 'turn-id': () => '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63', 'deployed-sha256': () => 'a'.repeat(64), 'expected-base-sha256': () => 'a'.repeat(64),
  'output-directory': (run) => path.join(run, 'dl2'), 'output-file': (run) => app(run, 'out.ts'), detail: () => 'descriptions', profile: () => 'structural', view: () => 'app', input: (run) => spec(run),
  'source-env': () => ENVIRONMENT, 'target-env': () => 'https://fabrikam.crm.dynamics.com', package: (run) => put(run, 'other.zip', PACKAGE), settings: (run) => put(run, 'settings.json', '{"EnvironmentVariables":[],"ConnectionReferences":[]}'), requirements: (run) => put(run, 'requirements.json', '{}'), mode: () => 'managed',
  'working-dir': (run) => app(run), languages: () => 'English (1033) only', version: () => '1.2.3.4', publisher: () => 'contoso', plan: (run) => put(run, 'genpage-plan.md', PLAN), eval: () => '2', slug: () => 'other', stamp: (run) => app(run, 'Page0.tsx'), features: () => 'charts', prefix: () => 'smk', browser: () => 'msedge', config: (run) => put(run, 'config.json', '{}'),
  'lookup-metadata': (run) => put(run, 'lookup.json', '{}'),
  // pcf
  manifest: (run) => app(run, 'StarRating', 'StarRating', 'ControlManifest.Input.xml'), project: control, hosts: () => 'model,pages', against: (run) => app(run, 'StarRating', 'StarRating', 'ControlManifest.Input.xml'), template: () => 'dataset-standard', recipe: () => 'contextual-grid', 'npm-cli': (run) => app(run, 'npm-cli.js'),
  needs: () => 'build,push', control: () => 'new_Contoso.StarRating', 'publisher-prefix': () => 'contoso', verbosity: () => 'minimal', namespace: () => 'Contoso.Other', steps: () => 'none', action: () => 'off', form: () => 'Information', column: () => 'name', 'control-id': () => 'name', clients: () => 'web', param: () => 'max=static:5', intent: (run) => `@${app(run, 'pcf-intent.json')}`,
  'pcf-build --mode': () => 'development', 'pcf-gates --skip': () => 'lint', 'pcf-scaffold --out': (run) => app(run, 'Second'), 'pcf-scaffold --name': () => 'Second', 'write-pcf-plan --out': (run) => app(run, 'pcf-plan.md'), 'verify-pcf --version': () => '1.0.0',
  'solution-settings --out': (run) => app(run, 'other.json'), 'write-app-spec-doc --out': (run) => app(run, 'doc.md'),
};
const valueOf = (script, flag) => VALUES[`${script} --${flag}`] || VALUES[flag] || null;

module.exports = { MODEL_APPS, PCF, valueOf, GUID, APP };
