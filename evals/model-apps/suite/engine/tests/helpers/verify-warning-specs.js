'use strict';
// One App Spec for each rule that verification reports as a warning (engine/operations/app-verify.js VERIFY_LENIENCY), each broken in one way
// only, and the spec they start from, which breaks none. For verify-warning-rules.test.js.
//
// `before`: what release 2.20.2 answered for the same spec, by its own validator, as { build, verify } - each 'accepted', 'warning' or 'error' for
// the finding of this rule. It is what a service that still runs that release answers, recorded by running that release's validator
// with its own verify options (scripts/verify-model-app.js of that release: the first four rules as warnings). None of the specs names a
// `minimumPluginVersion`, so no answer is about a version.

const base = () => ({
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' },
  app: { name: 'Tasks' },
  entities: [
    { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 20 }] },
    { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }] },
  ],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } }],
  forms: [{ entity: 'contoso_task', name: 'Task', fields: ['contoso_name', 'contoso_note'] }],
  views: [{ entity: 'contoso_task', name: 'Open tasks', columns: ['contoso_name', 'contoso_note'] }],
  personas: [{ persona: 'Task Manager', jobs: [{ name: 'Work on tasks', privileges: [{ entity: 'contoso_task', access: ['read'], scope: 'organization' }] }] }],
  sampleData: { contoso_project: [{ contoso_name: 'Alpha' }, { contoso_name: 'Beta' }] },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_task', title: 'Tasks' }] }] }] },
});

// `rule` the option of the validator; `says` the finding; `change` breaks the rule in the base spec.
const RULES = [
  { rule: 'relationshipCollisions', before: { build: 'error', verify: 'warning' }, name: 'two relationships that would get one schema name', says: /relationship/i,
    change: (s) => { s.relationships.push({ type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_BackupProjectId', displayName: 'Backup project' } }); } },
  { rule: 'columnValues', before: { build: 'error', verify: 'warning' }, name: 'an AutoNumber column without a format', says: /contoso_number/,
    change: (s) => { s.entities[1].columns.push({ schemaName: 'contoso_number', displayName: 'Number', type: 'AutoNumber' }); } },
  { rule: 'columnValues', before: { build: 'error', verify: 'warning' }, name: 'a column that is required: "true"', says: /contoso_note required/,
    change: (s) => { s.entities[1].columns[0].required = 'true'; } },
  { rule: 'fieldOptionKeys', before: { build: 'error', verify: 'warning' }, name: 'a field option with a key a form does not take', says: /tooltipText/,
    change: (s) => { s.forms[0].fieldOptions = { contoso_note: { tooltipText: 'x' } }; } },
  { rule: 'primaryAttributeKeys', before: { build: 'error', verify: 'warning' }, name: 'a primary attribute with a key it does not take', says: /searchable/,
    change: (s) => { s.entities[1].primaryAttribute.searchable = true; } },
  { rule: 'viewKeys', before: { build: 'accepted', verify: 'accepted' }, name: 'a view with a key it does not take', says: /pageSize/,
    change: (s) => { s.views[0].pageSize = 50; } },
  { rule: 'viewKeys', before: { build: 'accepted', verify: 'accepted' }, name: 'a view filter with a key it does not take', says: /caseSensitive/,
    change: (s) => { s.views[0].filters = [{ attr: 'contoso_note', op: 'eq', value: 'x', caseSensitive: true }]; } },
  { rule: 'declaredKeyCollisions', before: { build: 'accepted', verify: 'accepted' }, name: 'two declared views of one name on one table', says: /same key/,
    change: (s) => { const view = { ...s.views[0], name: 'Mine', reconcile: 'declared' }; s.views = [view, { ...view, columns: ['contoso_name'] }]; } },
  { rule: 'sampleDataKeys', before: { build: 'accepted', verify: 'accepted' }, name: 'two sample rows with one name to Dataverse', says: /sampleData|sample/i,
    change: (s) => { s.sampleData.contoso_project = [{ contoso_name: 'Alpha' }, { contoso_name: 'ALPHA' }]; } },
  { rule: 'grantTables', before: { build: 'accepted', verify: 'accepted' }, name: 'a privilege on a table by its display name', says: /not a table logical name/,
    change: (s) => { s.personas[0].jobs[0].privileges.push({ entity: 'Task List', access: ['read'], scope: 'organization' }); } },
];

/** The spec of one rule: the base, broken by its `change`. */
const specOf = ({ change = () => {} } = {}) => { const spec = base(); change(spec); return spec; };

module.exports = { RULES, specOf };
