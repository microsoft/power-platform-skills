'use strict'; // @test area=build layer=unit kind=behaviour
// #559 — the live dry-run plan. `runSdkBuild` used to print planFor's static, spec-derived listing
// and exit before any discovery, so the SAME plan appeared for a spec whose artifacts all exist and
// for one that would create everything from nothing.
//
// These drive `annotateLivePlan` directly with a purpose-built reader so each artifact kind and each
// failure mode is exercised on its own. The end-to-end behaviour (states reaching the CLI result) is
// covered in sdk-build.test.js.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { annotateLivePlan, planFor } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-build.js'));
const { relationshipSchemaName, manyToManySchemaName } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));

// A minimal provision double. `tables` maps logical -> { columns: [], relationships: [] }; `rows`
// maps an entity set to the rows a query should return. Records every read so the tests can assert
// on CACHING as well as on outcomes.
function reader({ tables = {}, rows = {}, failMetadata = false, failQuery = false } = {}) {
  const reads = [];
  const provision = {
    dataverse: {
      get: async (url) => {
        reads.push(url);
        if (failMetadata) throw new Error('metadata service unavailable');
        // Relationship collections: /EntityDefinitions(LogicalName='x')/OneToManyRelationships?$select=SchemaName
        const rel = /EntityDefinitions\(LogicalName='([^']+)'\)\/(OneToMany|ManyToMany)Relationships/.exec(url);
        if (rel) {
          const t = tables[rel[1]];
          if (!t) return { status: 404, body: {} };
          return { status: 200, body: { value: (t.relationships || []).map((s) => ({ SchemaName: s })) } };
        }
        // ManyToOne is a real collection the case-insensitive fallback reads. Answering it with the
        // entity body (the fallthrough below) is not "no rows" — it is an unreadable collection.
        const otherRel = /EntityDefinitions\(LogicalName='([^']+)'\)\/\w+Relationships/.exec(url);
        if (otherRel) {
          const t = tables[otherRel[1]];
          if (!t) return { status: 404, body: {} };
          return { status: 200, body: { value: [] } };
        }
        // /EntityDefinitions(LogicalName='x')?$select=... and .../Attributes?$select=...
        const m = /EntityDefinitions\(LogicalName='([^']+)'\)(\/Attributes)?/.exec(url);
        const logical = m && m[1];
        const t = tables[logical];
        if (!t) return { status: 404, body: {} };
        if (m[2]) {
          return { status: 200, body: { value: (t.columns || []).map((c) => ({ LogicalName: c, RequiredLevel: { Value: 'None' } })) } };
        }
        return { status: 200, body: { LogicalName: logical, EntitySetName: `${logical}s` } };
      },
    },
    queryRecords: async (set, o) => {
      reads.push(`${set}:${(o && o.filter) || ''}`);
      if (failQuery) throw new Error('query refused');
      return rows[set] || [];
    },
    fetchEntityMetadata: async (logical) => {
      reads.push(`fetchEntityMetadata:${logical}`);
      const t = tables[logical];
      if (!t) throw new Error('not found');
      return { logicalName: logical, entitySetName: `${logical}s`, attributes: (t.columns || []).map((c) => ({ logicalName: c })), relationships: (t.relationships || []).map((s) => ({ schemaName: s, type: 'OneToMany' })) };
    },
    findTables: async (q) => {
      reads.push(`findTables:${q}`);
      const logical = String(q).toLowerCase();
      return tables[logical] ? [{ logicalName: logical, entitySetName: `${logical}s` }] : [];
    },
  };
  return { provision, reads };
}

const stateOf = (plan, frag) => (plan.find((p) => p.label.includes(frag)) || {}).state;

test('#559 a table reads reuse when present and create when absent', async () => {
  const plan = [
    { phase: 'data-model', label: 'table new_here', key: { kind: 'table', entity: 'new_here' } },
    { phase: 'data-model', label: 'table new_gone', key: { kind: 'table', entity: 'new_gone' } },
  ];
  const { provision } = reader({ tables: { new_here: { columns: [] } } });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'new_here'), 'reuse');
  assert.strictEqual(stateOf(plan, 'new_gone'), 'create');
});

test('#559 a column on a MISSING table is create without reading its attributes', async () => {
  const plan = [
    { phase: 'data-model', label: 'table new_gone', key: { kind: 'table', entity: 'new_gone' } },
    { phase: 'data-model', label: 'column new_gone.new_x', key: { kind: 'column', entity: 'new_gone', name: 'new_x' } },
  ];
  const { provision, reads } = reader({ tables: {} });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'column new_gone.new_x'), 'create');
  assert.ok(!reads.some((r) => /\/Attributes/.test(r)),
    'asking for the attributes of a table that does not exist only produces a metadata-cache error');
});

test('#559 columns on an existing table resolve individually', async () => {
  const plan = [
    { phase: 'data-model', label: 'column new_t.new_a', key: { kind: 'column', entity: 'new_t', name: 'new_a' } },
    { phase: 'data-model', label: 'column new_t.new_b', key: { kind: 'column', entity: 'new_t', name: 'new_b' } },
  ];
  const { provision } = reader({ tables: { new_t: { columns: ['new_a'] } } });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'new_t.new_a'), 'reuse');
  assert.strictEqual(stateOf(plan, 'new_t.new_b'), 'create');
});

// A plan routinely carries dozens of columns per table. Re-reading the table's metadata per column
// would turn a dry run into a slow, rate-limit-prone crawl.
test('#559 table and attribute metadata are read ONCE per entity however many columns are planned', async () => {
  const plan = [{ phase: 'data-model', label: 'table new_t', key: { kind: 'table', entity: 'new_t' } }];
  for (let i = 0; i < 12; i++) plan.push({ phase: 'data-model', label: `column new_t.c${i}`, key: { kind: 'column', entity: 'new_t', name: `c${i}` } });
  const { provision, reads } = reader({ tables: { new_t: { columns: ['c0'] } } });
  await annotateLivePlan(plan, { spec: {}, provision });
  const defs = reads.filter((r) => /EntityDefinitions\(LogicalName='new_t'\)\?/.test(r)).length;
  const attrs = reads.filter((r) => /\/Attributes/.test(r)).length;
  assert.strictEqual(defs, 1, `table metadata read ${defs} times`);
  assert.strictEqual(attrs, 1, `attribute metadata read ${attrs} times`);
});

test('#559 a relationship resolves from the entity metadata', async () => {
  const plan = [
    { phase: 'data-model', label: 'relationship 1:N a->b', key: { kind: 'relationship', entity: 'new_child', name: 'new_a_b', relType: 'OneToMany' } },
    { phase: 'data-model', label: 'relationship 1:N a->c', key: { kind: 'relationship', entity: 'new_child', name: 'new_missing', relType: 'OneToMany' } },
  ];
  const { provision } = reader({ tables: { new_child: { columns: [], relationships: ['new_a_b'] } } });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'a->b'), 'reuse');
  assert.strictEqual(stateOf(plan, 'a->c'), 'create');
});

test('#559 views, charts and forms resolve through the identity query the BUILD uses', async () => {
  const plan = [
    { phase: 'views', label: 'view "Open" for new_t', key: { kind: 'view', entity: 'new_t', name: 'Open' } },
    { phase: 'charts', label: 'chart "By Status" for new_t', key: { kind: 'chart', entity: 'new_t', name: 'By Status' } },
    { phase: 'forms', label: 'form for new_t', key: { kind: 'form', entity: 'new_t', name: 'Main', formType: 'Main' } },
  ];
  const { provision, reads } = reader({
    tables: { new_t: { columns: [] } },
    rows: { savedquery: [{ savedqueryid: 'v1' }], savedqueryvisualization: [], systemform: [{ formid: 'f1' }] },
  });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'view "Open"'), 'reuse');
  assert.strictEqual(stateOf(plan, 'chart "By Status"'), 'create');
  assert.strictEqual(stateOf(plan, 'form for new_t'), 'reuse');
  // The form query must scope by TYPE, or a same-named Quick View would answer for the Main form.
  assert.ok(reads.some((r) => /^systemform:.*type eq 2/.test(r)), JSON.stringify(reads));
});

test('#559 a view/form/chart on a table that does not exist is create, with no artifact query', async () => {
  const plan = [{ phase: 'views', label: 'view "Open" for new_gone', key: { kind: 'view', entity: 'new_gone', name: 'Open' } }];
  const { provision, reads } = reader({ tables: {} });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'view "Open"'), 'create');
  assert.ok(!reads.some((r) => r.startsWith('savedquery:')), 'the filter would 400 on the metadata cache');
});

test('#559 the app module resolves by its deterministic unique name', async () => {
  const present = [{ phase: 'app-shell', label: 'app module "X" + sitemap', key: { kind: 'app', uniqueName: 'new_x' } }];
  const absent = [{ phase: 'app-shell', label: 'app module "Y" + sitemap', key: { kind: 'app', uniqueName: 'new_y' } }];
  await annotateLivePlan(present, { spec: {}, provision: reader({ rows: { appmodule: [{ appmoduleid: 'a1' }] } }).provision });
  await annotateLivePlan(absent, { spec: {}, provision: reader({ rows: {} }).provision });
  assert.strictEqual(present[0].state, 'reuse');
  assert.strictEqual(absent[0].state, 'create');
});

// The three-state contract. Collapsing a failed read into either decision presents a guess as a
// fact: "create" overstates the work, "reuse" understates it.
test('#559 a read that fails on BOTH paths is unknown and carries the reason', async () => {
  const plan = [{ phase: 'data-model', label: 'table new_t', key: { kind: 'table', entity: 'new_t' } }];
  const { provision } = reader({ failMetadata: true });
  // findExistingTable falls back to findTables when the narrow metadata read is inconclusive, so a
  // genuine "cannot read" has to fail that too — otherwise the fallback legitimately answers.
  provision.findTables = async () => { throw new Error('metadata service unavailable'); };
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, 'unknown');
  assert.match(plan[0].stateWhy, /metadata service unavailable/);
});

// Documents the fallback rather than treating it as a failure: an inconclusive NARROW read followed
// by a conclusive findTables is a real answer, and reporting it as `unknown` would be needlessly
// pessimistic on an environment that answered the question.
test('#559 an inconclusive narrow read still resolves when findTables answers', async () => {
  const plan = [
    { phase: 'data-model', label: 'table new_here', key: { kind: 'table', entity: 'new_here' } },
    { phase: 'data-model', label: 'table new_gone', key: { kind: 'table', entity: 'new_gone' } },
  ];
  const { provision } = reader({ tables: { new_here: { columns: [] } }, failMetadata: true });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(stateOf(plan, 'new_here'), 'reuse', 'findTables found it');
  assert.strictEqual(stateOf(plan, 'new_gone'), 'create', 'findTables conclusively did not');
});

test('#559 a failed artifact query is unknown, not a silent create', async () => {
  const plan = [{ phase: 'views', label: 'view "Open" for new_t', key: { kind: 'view', entity: 'new_t', name: 'Open' } }];
  const { provision } = reader({ tables: { new_t: { columns: [] } }, failQuery: true });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, 'unknown');
  assert.match(plan[0].stateWhy, /query refused/);
});

// The SDK's own error for a refused read: its message quotes the address as it was sent, and it carries the address and the status beside it:
//   HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid&$filter=name eq 'Open': Principal user is missing a privilege
function refusedRead(route, status = 403) {
  const url = `https://contoso.crm.dynamics.com/api/data/v9.0${route}`;
  const lead = status ? `HTTP ${status} from ${url}` : `Transport failure reaching ${url}`;
  return Object.assign(new Error(`${lead}: Principal user is missing a privilege`), { name: 'ConnectionError', url, statusCode: status });
}

// A plan line is copied into logs and issues: it says the status, the address and the service's reason, and leaves out the query, which names records and filters.
test('a table, a view or an app the live plan could not read is said with the address, and without its query', async () => {
  const plan = [
    { phase: 'data-model', label: 'table new_gone', key: { kind: 'table', entity: 'new_gone' } },
    { phase: 'data-model', label: 'table new_loc', key: { kind: 'table', entity: 'new_loc' } },
    { phase: 'views', label: 'view "Open" for new_t', key: { kind: 'view', entity: 'new_t', name: 'Open' } },
    { phase: 'app-shell', label: 'app module "Orders"', key: { kind: 'app', uniqueName: 'new_orders' } },
  ];
  const { provision } = reader({ tables: { new_t: { columns: [] } } });
  const answered = provision.dataverse.get;
  provision.dataverse.get = async (url) => { if (/new_t'/.test(url)) return answered(url); throw refusedRead(url); };
  provision.findTables = async () => { throw refusedRead("/EntityDefinitions(LogicalName='new_gone')?$select=LogicalName&$filter=LogicalName eq 'new_gone'"); };
  provision.queryRecords = async (set, o) => { throw refusedRead(`/${set}?$select=${o.select}&$filter=${o.filter}&$top=1`, set.startsWith('app') ? 0 : 403); };
  const spec = { entities: [{ schemaName: 'new_loc', displayName: { 1033: 'Localized', 3082: 'Localizada' }, columns: [] }] };
  await annotateLivePlan(plan, { spec, provision });

  assert.deepStrictEqual(plan.map((p) => p.state), ['unknown', 'unknown', 'unknown', 'unknown']);
  const [gone, localized, view, app] = plan.map((p) => p.stateWhy);
  assert.strictEqual(gone, "HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='new_gone'): Principal user is missing a privilege");
  assert.match(localized, /table 'new_loc' already exists \(HTTP 403 from https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/EntityDefinitions\(LogicalName='new_loc'\): Principal user/);
  assert.match(view, /^HTTP 403 from https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/\w+: Principal user is missing a privilege$/);
  assert.match(app, /^Transport failure reaching https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/\w+: Principal user is missing a privilege$/);
  for (const why of [gone, localized, view, app]) assert.doesNotMatch(why, /\$select|\$filter/);
});

test('the warning for columns the live plan could not read says the address without its query', async () => {
  const plan = [{ phase: 'data-model', label: 'column new_t.new_a', key: { kind: 'column', entity: 'new_t', name: 'new_a' } }];
  const { provision } = reader({ tables: { new_t: { columns: [] } } });
  const answered = provision.dataverse.get;
  provision.dataverse.get = async (url) => { if (/\/Attributes/.test(url)) throw refusedRead(url, 0); return answered(url); };
  const said = [];
  await annotateLivePlan(plan, { spec: {}, provision, warn: (text) => said.push(text) });
  assert.strictEqual(plan[0].state, 'unknown');
  assert.strictEqual(said.length, 1);
  assert.match(said[0], /^could not read existing columns for new_t \(Transport failure reaching https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/EntityDefinitions\(LogicalName='new_t'\)\/Attributes: Principal user is missing a privilege\)/);
});

test('#796 a form on a table that reads present, whose lookup meets the metadata-cache lag, is unknown, not create', async () => {
  // The answer that also means "no such table":
  //   HTTP 400 {"error":{"code":"0x80041102","message":"The entity with a name = 'new_t' with namemapping = 'Logical' was not found in the MetadataCache..."}}
  // The table was just read present, so here it is the table's lag, and the form may well be there.
  const plan = [{ phase: 'forms', label: 'form for new_t', key: { kind: 'form', entity: 'new_t', name: 'Information', formType: 'Main' } }];
  const { provision } = reader({ tables: { new_t: { columns: [] } } });
  provision.queryRecords = async () => { throw Object.assign(new Error("The entity with a name = 'new_t' with namemapping = 'Logical' was not found in the MetadataCache"), { statusCode: 400 }); };
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, 'unknown');
  assert.match(plan[0].stateWhy, /not found in the MetadataCache/);
});

test('#559 an item with no key is left unprobed rather than guessed', async () => {
  const plan = [{ phase: 'publish', label: 'publish customizations' }];
  const { provision, reads } = reader({});
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, undefined, 'no state at all — the plan line still prints');
  assert.deepStrictEqual(reads, [], 'and nothing is read for it');
});

// Review finding. `findExistingColumns` is written for the APPLY path, where a failed read safely
// means "assume every column is new" (the create absorbs duplicates). A dry run has nothing to
// absorb anything, so the same `[]` would print `+ create` for columns that exist.
test('#559 a failed ATTRIBUTE read is unknown, not "every column is new"', async () => {
  const plan = [{ phase: 'data-model', label: 'column new_t.new_a', key: { kind: 'column', entity: 'new_t', name: 'new_a' } }];
  const { provision } = reader({ tables: { new_t: { columns: ['new_a'] } } });
  const realGet = provision.dataverse.get;
  provision.dataverse.get = async (url) => (/\/Attributes/.test(url) ? { status: 503, body: {} } : realGet(url));
  provision.findColumns = undefined;
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, 'unknown');
  assert.match(plan[0].stateWhy, /attributes could not be read/);
});

// Review finding. `relationshipExists` returns null when inconclusive. The apply path treats that as
// absent because its create absorbs the race; a plan must say it does not know.
test('#559 an inconclusive RELATIONSHIP probe is unknown, not create', async () => {
  const plan = [{ phase: 'data-model', label: 'relationship 1:N a->b', key: { kind: 'relationship', entity: 'new_p', name: 'new_a_b', relType: 'OneToMany' } }];
  const { provision } = reader({ tables: { new_p: { columns: [], relationships: [] } } });
  provision.dataverse.get = async () => ({ status: 503, body: {} });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, 'unknown');
});

// Review finding. The BROAD `fetchEntityMetadata` fallback inside relationshipExists writes the
// fetched metadata into the on-disk workspace, which a read-only dry run must not do — it would
// change cached state a later apply reads.
test('#559 the relationship probe never takes the workspace-writing fetchEntityMetadata fallback', async () => {
  const plan = [{ phase: 'data-model', label: 'relationship 1:N a->b', key: { kind: 'relationship', entity: 'new_p', name: 'new_a_b', relType: 'OneToMany' } }];
  const { provision, reads } = reader({ tables: { new_p: { columns: [], relationships: ['new_a_b'] } } });
  provision.dataverse.get = async () => ({ status: 503, body: {} }); // force the inconclusive path
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.ok(!reads.some((r) => r.startsWith('fetchEntityMetadata:')), JSON.stringify(reads));
});

// Review finding. A pinned `formId` that is stale/foreign makes the APPLY halt. Reporting that as a
// confident create or reuse hides it; `resolveExistingFormId` raises, and the reason is actionable.
test('#559 a stale pinned formId surfaces as unknown with the resolver\'s own message', async () => {
  const plan = [{ phase: 'forms', label: 'form for new_t', key: { kind: 'form', entity: 'new_t', name: 'Main', formType: 'Main', formId: '11111111-1111-1111-1111-111111111111' } }];
  const { provision } = reader({ tables: { new_t: { columns: [] } }, rows: { systemform: [] } });
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.strictEqual(plan[0].state, 'unknown');
  assert.match(plan[0].stateWhy, /does not exist on this environment/);
});

// planFor must attach the keys the annotator joins on. A key silently dropped from a plan line turns
// that line permanently unprobed — which looks exactly like the bug #559 fixed.
// Review finding, HIGH. The probe identity must match the one the APPLY path uses, or an existing
// relationship is confidently reported as `create`. `provisionDataModel` queries the REFERENCED
// (parent) entity's OneToManyRelationships — the child's collection does not contain it — and builds
// the schema name WITH the publisher prefix. Both were wrong here, and both are invisible for a
// SELF-referencing relationship (referenced === referencing), which is the shape this was first
// tested on: the live run that "verified" it could not have caught either.
test('#559 the relationship key matches the identity the apply path probes', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'zzz' },
    app: { name: 'A' },
    entities: [
      { schemaName: 'zzz_parent', displayName: 'P', pluralName: 'Ps', primaryAttribute: { schemaName: 'zzz_name', displayName: 'N' }, columns: [] },
      { schemaName: 'zzz_child', displayName: 'C', pluralName: 'Cs', primaryAttribute: { schemaName: 'zzz_name', displayName: 'N' }, columns: [] },
    ],
    relationships: [
      { type: 'OneToMany', referenced: 'zzz_parent', referencing: 'zzz_child', lookup: { schemaName: 'zzz_ParentId', displayName: 'P' } },
      { type: 'ManyToMany', entity1: 'zzz_parent', entity2: 'zzz_child' },
    ],
  };
  const plan = planFor(spec, { sampleData: false, publish: false, phases: undefined });
  const oneToMany = plan.find((p) => p.label.includes('relationship 1:N')).key;
  const manyToMany = plan.find((p) => p.label.includes('relationship N:N')).key;

  assert.strictEqual(oneToMany.entity, 'zzz_parent',
    'the 1:N probe targets the REFERENCED entity — the child holds no OneToManyRelationships entry');
  assert.strictEqual(manyToMany.entity, 'zzz_parent', 'N:N probes entity1, as the apply path does');
  // The schema names must be the prefixed ones the apply path builds, or the probe looks for a name
  // Dataverse never created.
  assert.strictEqual(oneToMany.name, relationshipSchemaName(spec.relationships[0], 'zzz'));
  assert.strictEqual(manyToMany.name, manyToManySchemaName(spec.relationships[1], 'zzz'));
});

test('#559 planFor attaches keys to the probeable artifact classes', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'App' },
    entities: [{ schemaName: 'new_t', displayName: 'T', pluralName: 'Ts', primaryAttribute: { schemaName: 'new_name', displayName: 'N' }, columns: [{ schemaName: 'new_c', displayName: 'C', type: 'Text' }] }],
    relationships: [],
    views: [{ entity: 'new_t', name: 'Open', columns: ['new_name'] }],
    charts: [{ entity: 'new_t', name: 'By', chartType: 'Column', groupBy: 'new_c', aggregate: 'count' }],
    forms: [{ entity: 'new_t', formType: 'Main' }],
  };
  const plan = planFor(spec, { sampleData: false, publish: false, phases: undefined });
  const kindOf = (frag) => (plan.find((p) => p.label.includes(frag)) || {}).key;
  assert.strictEqual(kindOf('table new_t').kind, 'table');
  assert.strictEqual(kindOf('column new_t.new_c').kind, 'column');
  assert.strictEqual(kindOf('view "Open"').kind, 'view');
  assert.strictEqual(kindOf('chart "By"').kind, 'chart');
  assert.strictEqual(kindOf('form for new_t').kind, 'form');
  assert.strictEqual(kindOf('app module').kind, 'app');
});

// The dry run must decide localization the way the APPLY path decides it: per entity. Two defects
// are pinned here at once.
//
// 1) The flag was read via `typeof localizedLabelLcidsInSpec === 'function'` on an identifier that
//    was never imported (it lives in entity-provision.js, not app-spec.js). `typeof` on an
//    undeclared name is legal and yields 'undefined', so the guard silently evaluated to false on
//    every run and the fail-closed path was unreachable.
// 2) It was computed once for the WHOLE spec. A single localized table anywhere would then force
//    every plain-label table down the fail-closed path, and the plan would contradict the apply.
//
// Localizing a label changes what an INCONCLUSIVE narrow read may do: for a plain-label table the
// broad `findTables` read may resolve it (the apply reuses the table, nothing is poisoned), but for
// a localized one that read is what makes Dataverse keep only the base-language label, so it is
// refused and the answer stays unknown.
test('#559 localization is per ENTITY, not per spec, when an existence probe is inconclusive', async () => {
  const spec = {
    entities: [
      { schemaName: 'new_loc', displayName: { 1033: 'Localized', 3082: 'Localizada' }, columns: [] },
      { schemaName: 'new_plain', displayName: 'Plain', columns: [] },
    ],
  };
  // Both narrow reads are inconclusive (500). Both tables DO exist, so findTables can prove it.
  const reads = [];
  const provision = {
    dataverse: { get: async () => ({ status: 500, body: {} }) },
    findTables: async (q) => { reads.push(`findTables:${q}`); return [{ logicalName: String(q).toLowerCase(), entitySetName: `${String(q).toLowerCase()}s` }]; },
    queryRecords: async () => [],
  };
  const plan = [
    { phase: 'data-model', label: 'table new_loc', key: { kind: 'table', entity: 'new_loc' } },
    { phase: 'data-model', label: 'table new_plain', key: { kind: 'table', entity: 'new_plain' } },
  ];
  await annotateLivePlan(plan, { spec, provision });

  assert.strictEqual(stateOf(plan, 'new_plain'), 'reuse',
    'a plain-label table may be resolved by the broad read, exactly as the apply path resolves it');
  assert.strictEqual(stateOf(plan, 'new_loc'), 'unknown',
    'a localized table must NOT be resolved by the broad read — that read is what drops the translations');

  // The state is the symptom; the SAFETY property is that the poisoning read never goes on the
  // wire. Asserting only the state would pass a change that takes the broad read and then reports
  // unknown anyway — by which point Dataverse has already been told to keep one language.
  assert.ok(!reads.includes('findTables:new_loc'),
    `the broad read must never be issued for a localized table: ${JSON.stringify(reads)}`);
  assert.ok(reads.includes('findTables:new_plain'),
    'the plain-label table SHOULD still use the fallback — otherwise this test would pass by doing nothing');
});

// The complement: with NO localized labels anywhere, nothing is forced into unknown.
test('#559 a spec with no localized labels resolves inconclusive probes through the broad read', async () => {
  const spec = { entities: [{ schemaName: 'new_plain', displayName: 'Plain', columns: [] }] };
  const provision = {
    dataverse: { get: async () => ({ status: 500, body: {} }) },
    findTables: async (q) => [{ logicalName: String(q).toLowerCase(), entitySetName: `${String(q).toLowerCase()}s` }],
    queryRecords: async () => [],
  };
  const plan = [{ phase: 'data-model', label: 'table new_plain', key: { kind: 'table', entity: 'new_plain' } }];
  await annotateLivePlan(plan, { spec, provision });
  assert.strictEqual(stateOf(plan, 'new_plain'), 'reuse');
});

// An inconclusive TABLE probe makes everything on that table unknowable too. Without this, the plan
// contradicts itself in adjacent lines — `? unknown` for the table and a confident `+ create` for
// every view and form on it — and the apply never reaches them: findExistingTable raises BuildHalt
// for exactly this state, outside any runner.run, so the build aborts in `data-model`.
//
// The form arm is the one that hides best: resolveExistingFormId by default swallows the
// MetadataCache 400 and returns null, and `!!null` is a confident "absent".
test('#559 a view/chart/form on a table whose probe was INCONCLUSIVE is unknown, not create', async () => {
  const spec = { entities: [{ schemaName: 'new_loc', displayName: { 1033: 'Localized', 3082: 'Localizada' }, columns: [] }] };
  const artifactReads = [];
  const provision = {
    dataverse: { get: async () => ({ status: 500, body: {} }) },
    findTables: async () => [{ logicalName: 'new_loc', entitySetName: 'new_locs' }],
    // Deliberately answer ABSENT rather than throwing. A throw is caught by annotateLivePlan's own
    // handler and also produces 'unknown', so a throwing double would make this test pass with or
    // without the guard under test — it has to be able to produce the WRONG answer ('create').
    queryRecords: async (set, o) => { artifactReads.push(`${set}:${(o && o.filter) || ''}`); return []; },
    findArtifact: async (kind, q) => { artifactReads.push(`findArtifact:${kind}:${q && q.name}`); return null; },
  };
  const plan = [
    { phase: 'data-model', label: 'table new_loc', key: { kind: 'table', entity: 'new_loc' } },
    { phase: 'views', label: 'view "V" for new_loc', key: { kind: 'view', entity: 'new_loc', name: 'V' } },
    { phase: 'forms', label: 'form for new_loc', key: { kind: 'form', entity: 'new_loc', name: 'F', formType: 'Main' } },
  ];
  await annotateLivePlan(plan, { spec, provision });

  assert.strictEqual(stateOf(plan, 'table new_loc'), 'unknown');
  assert.strictEqual(stateOf(plan, 'view "V"'), 'unknown', 'a view on an unknown table cannot be a confident create');
  assert.strictEqual(stateOf(plan, 'form for new_loc'), 'unknown', 'a form on an unknown table cannot be a confident create');
  assert.deepStrictEqual(artifactReads, [],
    `no artifact read should be issued for a table whose own probe was inconclusive: ${JSON.stringify(artifactReads)}`);
});

// The same arm must keep answering from the table when the table is genuinely ABSENT — that is a
// real create, and the fix above must not turn it into unknown.
test('#559 a view/form on a table that is genuinely absent stays create', async () => {
  const spec = { entities: [{ schemaName: 'new_gone', displayName: 'Gone', columns: [] }] };
  const provision = {
    dataverse: { get: async () => ({ status: 404, body: {} }) },
    findTables: async () => [],
    queryRecords: async () => { throw new Error('must not query artifacts for a missing table'); },
  };
  const plan = [
    { phase: 'data-model', label: 'table new_gone', key: { kind: 'table', entity: 'new_gone' } },
    { phase: 'views', label: 'view "V" for new_gone', key: { kind: 'view', entity: 'new_gone', name: 'V' } },
    { phase: 'forms', label: 'form for new_gone', key: { kind: 'form', entity: 'new_gone', name: 'F', formType: 'Main' } },
  ];
  await annotateLivePlan(plan, { spec, provision });
  assert.strictEqual(stateOf(plan, 'table new_gone'), 'create');
  assert.strictEqual(stateOf(plan, 'view "V"'), 'create');
  assert.strictEqual(stateOf(plan, 'form for new_gone'), 'create');
});

// The halt text is a ~390-character remediation paragraph. It belongs on the table's own line, once
// — not copied onto every column/view/form of that table, which for a 20-column table would emit
// kilobytes of identical prose into the plan output.
test('#559 the long halt reason is printed on the table line only; dependents get a short one', async () => {
  const spec = { entities: [{ schemaName: 'new_loc', displayName: { 1033: 'Localized', 3082: 'Localizada' }, columns: [] }] };
  const provision = {
    dataverse: { get: async () => ({ status: 500, body: {} }) },
    findTables: async () => [{ logicalName: 'new_loc', entitySetName: 'new_locs' }],
    queryRecords: async () => [],
  };
  const plan = [
    { phase: 'data-model', label: 'table new_loc', key: { kind: 'table', entity: 'new_loc' } },
    { phase: 'data-model', label: 'column new_loc.new_a', key: { kind: 'column', entity: 'new_loc', name: 'new_a' } },
    { phase: 'views', label: 'view "V" for new_loc', key: { kind: 'view', entity: 'new_loc', name: 'V' } },
  ];
  await annotateLivePlan(plan, { spec, provision });

  const why = (frag) => (plan.find((p) => p.label.includes(frag)) || {}).stateWhy || '';
  assert.ok(why('table new_loc').length > 100, 'the table line keeps the actionable halt text');
  assert.ok(why('column new_loc.new_a').length < 100, `a column must not repeat it: ${why('column new_loc.new_a')}`);
  assert.ok(why('view "V"').length < 100, `a view must not repeat it: ${why('view "V"')}`);
  assert.ok(why('column new_loc.new_a').length > 0 && why('view "V"').length > 0, 'but they still say WHY they are unknown');
});

test('a live plan does not call a name held by a different relationship reuse', async () => {
  const declared = {
    type: 'OneToMany',
    referenced: 'contoso_project',
    referencing: 'contoso_task',
    lookup: { schemaName: 'contoso_ProjectId' },
    schemaName: 'contoso_project_contoso_task',
  };
  const plan = [{
    phase: 'data-model',
    label: 'relationship 1:N contoso_project->contoso_task',
    key: {
      kind: 'relationship',
      entity: 'contoso_project',
      name: 'contoso_project_contoso_task',
      relType: 'OneToMany',
      declared,
    },
  }];
  const provision = {
    dataverse: {
      get: async (url) => {
        if (url.includes("/EntityDefinitions(LogicalName='contoso_project')/OneToManyRelationships")) {
          return { status: 200, body: { value: [{
            SchemaName: 'contoso_project_contoso_task',
            ReferencingEntity: 'contoso_task',
            ReferencingAttribute: 'contoso_ownerid',
          }] } };
        }
        return { status: 200, body: { value: [] } };
      },
    },
  };
  await annotateLivePlan(plan, { spec: {}, provision });
  assert.notStrictEqual(plan[0].state, 'reuse', 'a different lookup must not be reported as the declared relationship');
  assert.strictEqual(plan[0].state, 'unknown');
  assert.match(plan[0].stateWhy, /1:N contoso_project -> contoso_task \(lookup contoso_ownerid\)/);
});

test('planFor to annotateLivePlan: an N:N whose name a 1:N holds is not create', async () => {
  const spec = {
    solution: { uniqueName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Projects' },
    entities: [
      { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
      { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    ],
    relationships: [{ type: 'ManyToMany', entity1: 'contoso_project', entity2: 'contoso_task' }],
  };
  const plan = planFor(spec, { sampleData: false, publish: false });
  const paths = [];
  const provision = {
    dataverse: {
      get: async (url) => {
        paths.push(url);
        if (/ManyToManyRelationships/.test(url)) return { status: 200, body: { value: [] } };
        if (/OneToManyRelationships|ManyToOneRelationships/.test(url)) return { status: 200, body: { value: [] } };
        if (/RelationshipType/.test(url)) {
          return { status: 200, body: { '@odata.type': '#Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata', SchemaName: 'contoso_project_contoso_task', RelationshipType: 'OneToManyRelationship' } };
        }
        if (/OneToManyRelationshipMetadata/.test(url)) {
          return { status: 200, body: { SchemaName: 'contoso_project_contoso_task', ReferencedEntity: 'contoso_project', ReferencingEntity: 'contoso_task', ReferencingAttribute: 'contoso_projectid' } };
        }
        if (/EntityDefinitions\(LogicalName=/.test(url)) return { status: 404, body: { error: { message: 'does not exist' } } };
        return { status: 200, body: { value: [] } };
      },
    },
    findTables: async () => [],
    queryRecords: async () => [],
  };
  await annotateLivePlan(plan, { spec, provision });
  const item = plan.find((p) => /N:N/.test(p.label));
  assert.ok(item, 'planFor must emit the N:N line');
  assert.notStrictEqual(item.state, 'create');
  assert.strictEqual(item.state, 'unknown');
  assert.match(item.stateWhy, /1:N contoso_project -> contoso_task \(lookup contoso_projectid\)/);
  const exact = paths.filter((p) => p.startsWith('/RelationshipDefinitions('));
  assert.strictEqual(exact.length, 2, `one base read and its cast, not a collection scan: ${JSON.stringify(exact)}`);
});

test('a case-different holder is not create, and a fresh plan does not repeat collection reads', async () => {
  const spec = {
    solution: { uniqueName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Projects' },
    entities: [
      { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
      { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    ],
    relationships: [
      { type: 'ManyToMany', entity1: 'contoso_project', entity2: 'contoso_task' },
      { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_OtherId', displayName: 'Other' } },
    ],
  };
  const plan = planFor(spec, { sampleData: false, publish: false });
  const paths = [];
  const provision = {
    dataverse: {
      get: async (url) => {
        paths.push(url);
        if (/ManyToManyRelationships/.test(url)) return { status: 200, body: { value: [] } };
        if (/OneToManyRelationships/.test(url) && /contoso_project/.test(url)) {
          return { status: 200, body: { value: [{ SchemaName: 'Contoso_Project_Contoso_Task', ReferencingEntity: 'contoso_task', ReferencingAttribute: 'contoso_projectid' }] } };
        }
        if (/ManyToOneRelationships|OneToManyRelationships/.test(url)) return { status: 200, body: { value: [] } };
        if (url.startsWith('/RelationshipDefinitions(')) return { status: 404, body: { error: { message: "RelationshipMetadataBase With Id = SchemaName='contoso_project_contoso_task' does not exist." } } };
        if (/EntityDefinitions\(LogicalName=/.test(url)) return { status: 404, body: { error: { message: 'does not exist' } } };
        return { status: 200, body: { value: [] } };
      },
    },
    findTables: async () => [],
    queryRecords: async () => [],
  };
  await annotateLivePlan(plan, { spec, provision });
  const nn = plan.find((p) => /N:N/.test(p.label));
  assert.notStrictEqual(nn.state, 'create', 'a case-different 1:N holder must not be planned as create');
  assert.strictEqual(nn.state, 'unknown');
  assert.match(nn.stateWhy, /1:N contoso_project -> contoso_task/);
  const collections = paths.filter((p) => /\/(OneToMany|ManyToOne|ManyToMany)Relationships/.test(p));
  const unique = new Set(collections);
  assert.strictEqual(collections.length, unique.size, `collection reads must be memoized: ${JSON.stringify(collections)}`);
});

test('a fresh plan whose tables 404 still says create, with a bounded relationship read count', async () => {
  const spec = {
    solution: { uniqueName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Projects' },
    entities: [
      { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
      { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    ],
    relationships: [{ type: 'ManyToMany', entity1: 'contoso_project', entity2: 'contoso_task' }],
  };
  const plan = planFor(spec, { sampleData: false, publish: false });
  const paths = [];
  const provision = {
    dataverse: {
      get: async (url) => {
        paths.push(url);
        return { status: 404, body: { error: { message: 'does not exist' } } };
      },
    },
    findTables: async () => [],
    queryRecords: async () => [],
  };
  await annotateLivePlan(plan, { spec, provision });
  const nn = plan.find((p) => /N:N/.test(p.label));
  assert.strictEqual(nn.state, 'create');
  const relReads = paths.filter((p) => /Relationships/.test(p));
  assert.ok(relReads.length > 0 && relReads.length <= 8, `bounded relationship reads, got ${relReads.length}: ${JSON.stringify(relReads)}`);
});
