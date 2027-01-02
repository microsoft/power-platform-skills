'use strict';
// A valid input for each operation in the registry, chosen so that every input-dependent capability and service applies (spec.lint's
// appDir, spec.render's doc view with an environment and its form view, app.plan's live plan, spec.writeDoc's envUrl): the tests that
// go over the whole catalogue (capability-object.test.js, no-contact-nothing.test.js) start each operation from these.

const ENV = 'https://contoso.crm.dynamics.com';
const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const APP = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPEC = {
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
};
// The input is checked before the ports, so each of these reaches them.
const INPUTS = {
  'spec.validate': [{ spec: SPEC }],
  'spec.lint': [{ spec: SPEC, appDir: 'app' }],
  'spec.render': [{ spec: SPEC, view: 'doc', envUrl: ENV }, { spec: SPEC, view: 'form' }],
  'app.plan': [{ spec: SPEC, env: ENV, workspaceDir: 'w', options: {} }],
  'app.build': [{ spec: SPEC, env: ENV, workspaceDir: 'w', options: { apply: true } }],
  'app.verify': [{ spec: SPEC, env: ENV, specPath: 'spec.json', workspaceDir: 'w' }],
  'app.read': [{ app: 'contoso_tasks' }],
  'app.teardown.plan': [{ spec: SPEC }],
  'app.teardown': [{ spec: SPEC }],
  'solution.provision': [{ uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' }],
  'app.list': [{}],
  'ai.preflight': [{}],
  'page.sharedCheck': [{ pageId: PAGE, appId: APP, confirmed: [] }],
  'page.baseCheck': [{ pageId: PAGE, appId: APP, file: 'page.tsx' }],
  'table.lookupMetadata': [{ tables: ['opportunity'] }],
  'app.commandStates': [{ app: 'contoso_Support' }],
  'connector.describe': [{ form: 'operations', connector: 'shared_office365users', connectionId: 'shared-office365users-0f8fad5b' }],
  'connection.list': [{}],
  'customApi.list': [{}],
  'language.list': [{}],
  'table.list': [{}],
  'solution.inspect': [{ solution: 'ContosoCore' }],
  'spec.writeDoc': [{ specFile: 'spec.json', envUrl: ENV }],
  'promotion.plan': [{ package: 'pkg.zip', app: 'contoso_Tickets' }],
  'solution.addPage': [{ solutionUniqueName: 'ContosoCore', pageIds: [PAGE], connectionRefs: [] }],
  'dataverse.request': [{ env: ENV, method: 'GET', path: 'accounts' }],
  'dataverse.read': [{ env: ENV, path: 'accounts' }],
  'data.plan': [{ spec: SPEC }],
  'data.add': [{ spec: SPEC }],
  'data.fix': [{ verb: 'plan', appDir: 'app' }],
  'solution.settings': [{ command: 'template', env: ENV, solution: 'ContosoCore', outPath: 'settings.json' }],
  'dataverseOperation.list': [{}],
  'connectionReference.create': [{ env: ENV, logicalName: 'contoso_office365users', connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365users' }],
  // entities.provision needs its environment only to apply, so both: the applied run takes it, the dry run is answered without it.
  'entities.provision': [{ document: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }], relationships: [] }, apply: true }, { document: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }], relationships: [] }, apply: false }],
  'app.create': [{ env: ENV, name: 'Task Tracker', solution: 'ContosoCore', pageIds: [PAGE] }],
  'page.upload': [{ env: ENV, codeFile: 'page.tsx', appId: APP, addToSitemap: true }],
  // prepare-compiler-refresh: the command that reads and then writes through the files port, its output checked before it is made.
  'page.command': [{ verb: 'list', args: {} }, { verb: 'download', args: { pageIds: [PAGE], outputDirectory: 'pages' } },
    { verb: 'prepare-compiler-refresh', args: { pageId: PAGE, file: 'page.tsx', outputFile: 'refresh/page.tsx' } }],
  'configuration.recover': [{ command: 'inspect', appDir: 'app' }],
};

// The inputs of an operation whose hosted form takes others (operations/catalog `hostedModule`).
const HOSTED_INPUTS = { ...INPUTS, 'app.list': [{ app: 'contoso_tasks' }] };

module.exports = { ENV, PAGE, APP, SPEC, INPUTS, HOSTED_INPUTS };
