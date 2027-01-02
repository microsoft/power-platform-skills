'use strict'; // @test area=features layer=unit kind=behaviour
// Two things that came out of the same live-verification session, kept together because the second
// is what made the first testable:
//
//   1. #513 — Business Process Flow security-role grants.
//   2. The table existence probe defect (AB#6686428): the plugin's `findTables` idempotency probe
//      silently dropped every non-base-language label on the real build path. See the dedicated
//      section below; the localized-label surface itself is tested in localized-labels.test.js.
//
// The issue asked for live measurement BEFORE designing the surface ("assume the role path has its
// own such surprise"). It had two, and both shaped what is implemented:
//
//   1. The backing table's logical name is EXACTLY `bpfUniqueName(flow.name)` — the derivation this
//      repo already duplicates for its collision check. The issue expected it to need resolving from
//      the deployed workflow's `uniquename`; measured, they are the same string, so the grant needs
//      no id plumbing and can be planned before the flow exists.
//   2. The backing table is ORGANIZATION-OWNED and every privilege reports CanBeGlobal only
//      (Local/Deep/Basic all false). So there is no `scope` to author.
//
// Measured on a live org, on a flow named "Probe Flow 217190":
//   backing table new_probeflow217190  ownership=OrganizationOwned  isCustom=true
//   privileges Create(G) Read(G) Write(G) Delete(G) Append(G) AppendTo(G)
//   addEntityPrivilegesToRole(...) -> role held prvReadnew_probeflow217190 afterwards (was false)
const { test } = require('node:test');
const assert = require('node:assert');
const { validateAppSpec, bpfUniqueName, BPF_ROLE_ACCESS, SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
// An apply that names no app folder and no workspace gets an app folder of its own: it holds its build lease in its workspace (helpers/own-app-folder.js).
const { planFor } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');

const PERSONA = { persona: 'Dispatcher', jobs: [{ name: 'Dispatch', privileges: [{ entity: 'contoso_ticket', access: ['read'] }] }] };
const FLOW = {
  name: 'Ticket Handling',
  entity: 'contoso_ticket',
  status: 'Active',
  stages: [{ name: 'Triage', steps: [{ name: 'Notes', field: 'contoso_notes' }] }],
};

function base(flowExtra = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
    app: { name: 'Contoso' },
    entities: [{ schemaName: 'contoso_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_notes', type: 'Text' }] }],
    personas: [PERSONA],
    businessProcessFlows: [{ ...FLOW, ...flowExtra }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  };
}
const errorsFor = (flowExtra) => validateAppSpec(base(flowExtra), { profile: 'plan' }).errors || [];

// --- shape ----------------------------------------------------------------------------------------

test('#513 a flow may name the personas that can run it', () => {
  const s = base({ securityRoles: { personas: ['Dispatcher'] } });
  const r = validateAppSpec(s, { profile: 'deploy' });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
});

test('#513 absent stays valid — the block is optional', () => {
  assert.strictEqual(validateAppSpec(base(), { profile: 'deploy' }).ok, true);
});

test('#513 an unknown persona is rejected, like forms[].securityRoles', () => {
  assert.ok(errorsFor({ securityRoles: { personas: ['Nobody'] } }).some((e) => /is not declared in personas\[\]/.test(e)));
});

test('#513 a duplicate persona is rejected', () => {
  assert.ok(errorsFor({ securityRoles: { personas: ['Dispatcher', 'dispatcher'] } }).some((e) => /more than once/.test(e)));
});

test('#513 the FORM-only knobs are rejected BY NAME, explaining why', () => {
  // `everyone` / `fallbackForm` / `order` are formxml concepts. A flow's access is a privilege on a
  // table, so there is no <Everyone /> equivalent and no ordering — saying so is the whole point,
  // because the author reasonably expects one idiom to work everywhere.
  for (const k of ['everyone', 'fallbackForm', 'order']) {
    const errs = errorsFor({ securityRoles: { personas: ['Dispatcher'], [k]: true } });
    const hit = errs.find((e) => new RegExp(`securityRoles has unknown key '${k}'`).test(e));
    assert.ok(hit, `${k}: ${JSON.stringify(errs)}`);
    assert.match(hit, /PRIVILEGE on its backing table/);
  }
});

test('#513 an EMPTY personas[] is rejected — unlike a form, a flow defaults to nobody', () => {
  // A form with no assignment is offered to EVERY role, so an empty list there is a narrowing. A
  // flow's backing table grants to nobody by default, so an empty list is a request that cannot be
  // satisfied — silently granting nothing would leave the flow unusable with a green build.
  const errs = errorsFor({ securityRoles: { personas: [] } });
  const hit = errs.find((e) => /securityRoles.personas is empty/.test(e));
  assert.ok(hit, JSON.stringify(errs));
  assert.match(hit, /grants access to nobody by default/);
});

test('#513 securityRoles on a DRAFT flow is rejected — activation creates the table', () => {
  // Measured: the backing table is created by ACTIVATION. A Draft flow has none, so the grant would
  // target a table that does not exist. That is an authoring error, catchable before any write.
  const errs = errorsFor({ status: 'Draft', securityRoles: { personas: ['Dispatcher'] } });
  const hit = errs.find((e) => /cannot be applied to a Draft flow/.test(e));
  assert.ok(hit, JSON.stringify(errs));
  assert.match(hit, /created by ACTIVATION/);
});

test('#513 there is no scope knob, because the platform allows only one depth', () => {
  // The backing table is organization-owned and its privileges report CanBeGlobal only. Offering a
  // `scope` the platform rejects would be a knob that cannot work.
  assert.deepStrictEqual(BPF_ROLE_ACCESS, ['create', 'read', 'write', 'delete']);
  const errs = errorsFor({ securityRoles: { personas: ['Dispatcher'], scope: 'user' } });
  assert.ok(errs.some((e) => /securityRoles has unknown key 'scope'/.test(e)), JSON.stringify(errs));
});

// --- plan -----------------------------------------------------------------------------------------

test('#513 the plan names the flow and the accesses it adds to its backing table, not a guessed table name', () => {
  // The backing table is the thing actually granted on, so a dry run says what is added to it. Its name is the one activation
  // gives it, which only the apply reads back (a reused flow keeps the name it was stored with), so the plan does not derive one.
  const labels = planFor(base({ securityRoles: { personas: ['Dispatcher'] } }), {}).map((p) => p.label);
  assert.ok(labels.includes('flow roles for Ticket Handling: adds create, read, write and delete access at organization depth to the backing table of business process flow "Ticket Handling"'), labels.join(' | '));
  assert.ok(!labels.some((l) => l.includes(bpfUniqueName('Ticket Handling'))), labels.join(' | '));
});

// --- the label-loss defect found while live-verifying (AB#6686428) --------------------------------

test('the table existence probe is a NARROW metadata read, not findTables', async () => {
  // FOUND BY LIVE VERIFICATION, and it made the whole localized-label feature a no-op on the real
  // build path while every unit test passed. Order-controlled measurement, 8 tables in the sequence
  // C,F,F,C,C,F,F,C so each arm appears early and late:
  //
  //     create only         kept both languages 4/4
  //     findTables + create kept both languages 0/4
  //
  // The outgoing EntityDefinitions body is byte-identical either way, so the loss is caused by the
  // preceding unfiltered `EntityDefinitions?$select=...DisplayName...` read that `findTables` issues,
  // not by the create payload. Switching the probe to a narrow single-table read took the plugin
  // path from 0/4 to 4/4 against the same org.
  //
  // This test pins the MECHANISM (which read is issued), because the consequence is only observable
  // against an org with two languages provisioned.
  const { provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const gets = [];
  const runner = {
    run: async (p, l, fn, o = {}) => { try { return await fn(); } catch (e) { if (o.skipIf && o.skipIf(e)) return undefined; throw e; } },
    skip: () => {},
    mapLimit: async (items, _n, fn) => { const out = []; for (const it of items) out.push(await fn(it)); return out; },
  };
  const created = [];
  const sdk = {
    createTable: async (o) => { created.push(o); return { logicalName: o.schemaName.toLowerCase(), entitySetName: `${o.schemaName.toLowerCase()}s` }; },
    createColumn: async (e, o) => ({ logicalName: o.schemaName.toLowerCase() }),
    updateTable: async () => undefined,
  };
  const provision = {
    dataverse: { get: async (url) => { gets.push(url); return { status: 404, headers: {}, body: {} }; } },
    findTables: async () => { throw new Error('findTables must NOT be used before createTable — it drops non-base-language labels'); },
    findColumns: async () => [],
    fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: `${l}s`, relationships: [] }),
    queryRecords: async () => [],
  };
  const spec = {
    solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
    languageCode: 1033,
    entities: [{ schemaName: 'contoso_probe', displayName: { 1033: 'Probe', 3082: 'Sonda' }, pluralName: { 1033: 'Probes', 3082: 'Sondas' }, primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    relationships: [],
  };
  await provisionDataModel({ spec, sdk, provision, runner, preResolvedLanguageCode: 1033 });
  assert.strictEqual(gets.length, 1, JSON.stringify(gets));
  assert.match(gets[0], /^\/EntityDefinitions\(LogicalName='contoso_probe'\)\?\$select=LogicalName,EntitySetName$/, gets[0]);
  // ...and the create still carried BOTH languages, unflattened.
  assert.deepStrictEqual(created[0].displayName, { 1033: 'Probe', 3082: 'Sonda' });
});

test('a 404 from the narrow probe means "absent", and a 200 means "reuse"', async () => {
  const { provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const runner = {
    run: async (p, l, fn, o = {}) => { try { return await fn(); } catch (e) { if (o.skipIf && o.skipIf(e)) return undefined; throw e; } },
    skip: () => {},
    mapLimit: async (items, _n, fn) => { const out = []; for (const it of items) out.push(await fn(it)); return out; },
  };
  const mk = (status, body) => {
    const created = [];
    return {
      created,
      sdk: { createTable: async (o) => { created.push(o); return { logicalName: o.schemaName.toLowerCase(), entitySetName: 'xs' }; }, createColumn: async (e, o) => ({ logicalName: o.schemaName }), updateTable: async () => undefined },
      provision: {
        // The table's columns read as an empty list; the probe of the table is what is under test.
        dataverse: { get: async (url) => (/\/Attributes\?/.test(url) ? { status: 200, headers: {}, body: { value: [] } } : { status, headers: {}, body }) },
        findColumns: async () => [],
        fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: 'xs', relationships: [] }),
        queryRecords: async () => [],
      },
    };
  };
  const spec = () => ({
    solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
    languageCode: 1033,
    entities: [{ schemaName: 'contoso_probe', displayName: 'Probe', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    relationships: [],
  });

  const absent = mk(404, {});
  await provisionDataModel({ spec: spec(), sdk: absent.sdk, provision: absent.provision, runner, preResolvedLanguageCode: 1033 });
  assert.strictEqual(absent.created.length, 1, 'a 404 must take the create path');

  const present = mk(200, { LogicalName: 'contoso_probe', EntitySetName: 'contoso_probes' });
  await provisionDataModel({ spec: spec(), sdk: present.sdk, provision: present.provision, runner, preResolvedLanguageCode: 1033 });
  assert.strictEqual(present.created.length, 0, 'a 200 must take the reuse path, not create a duplicate');
});

test('an INCONCLUSIVE probe falls back to findTables rather than assuming absent', async () => {
  // Assuming "absent" on a 500 would turn a transient read failure into a duplicate-create attempt.
  const { provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const runner = {
    run: async (p, l, fn, o = {}) => { try { return await fn(); } catch (e) { if (o.skipIf && o.skipIf(e)) return undefined; throw e; } },
    skip: () => {},
    mapLimit: async (items, _n, fn) => { const out = []; for (const it of items) out.push(await fn(it)); return out; },
  };
  let findTablesCalled = 0;
  const created = [];
  await provisionDataModel({
    spec: {
      solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
      languageCode: 1033,
      entities: [{ schemaName: 'contoso_probe', displayName: 'Probe', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
      relationships: [],
    },
    sdk: { createTable: async (o) => { created.push(o); return { logicalName: 'contoso_probe', entitySetName: 'xs' }; }, createColumn: async () => ({}), updateTable: async () => undefined },
    provision: {
      // The table's columns read as an empty list; the probe of the table is what is under test.
      dataverse: { get: async (url) => (/\/Attributes\?/.test(url) ? { status: 200, headers: {}, body: { value: [] } } : { status: 503, headers: {}, body: {} }) },
      findTables: async () => { findTablesCalled += 1; return [{ logicalName: 'contoso_probe', entitySetName: 'contoso_probes' }]; },
      findColumns: async () => [],
      fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: 'xs', relationships: [] }),
      queryRecords: async () => [],
    },
    runner,
    preResolvedLanguageCode: 1033,
  });
  assert.strictEqual(findTablesCalled, 1, 'an inconclusive status must fall back');
  assert.strictEqual(created.length, 0, 'and the fallback found it, so no duplicate create');
});

test('the COLUMN existence probe is a narrow read too — the reuse path was missed first time', async () => {
  // The table probe fix above was INCOMPLETE. `findColumns` poisons `createColumn` identically, and
  // it is called on the table-REUSE branch — i.e. adding a column to a table that already exists,
  // which is exactly the scenario AB#6686428 was reported against. A fresh-table build never reaches
  // it, which is why both the first fix and the end-to-end verification missed it.
  //
  // Order-controlled, 8 columns, C,F,F,C,C,F,F,C:
  //     createColumn only          kept both languages 4/4
  //     findColumns + createColumn kept both languages 0/4
  // After the fix, the plugin's reuse path measured 4/4 against the same org.
  const { provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const gets = [];
  const runner = {
    run: async (p, l, fn, o = {}) => { try { return await fn(); } catch (e) { if (o.skipIf && o.skipIf(e)) return undefined; throw e; } },
    skip: () => {},
    mapLimit: async (items, _n, fn) => { const out = []; for (const it of items) out.push(await fn(it)); return out; },
  };
  const createdColumns = [];
  const sdk = {
    createTable: async () => { throw new Error('the table exists — the reuse branch must not create it'); },
    createColumn: async (e, o) => { createdColumns.push(o); return { logicalName: o.schemaName.toLowerCase() }; },
    updateTable: async () => undefined,
    updateColumn: async () => undefined,
  };
  const provision = {
    dataverse: {
      get: async (url) => {
        gets.push(url);
        if (/^\/EntityDefinitions\(LogicalName='contoso_probe'\)\?/.test(url)) {
          return { status: 200, headers: {}, body: { LogicalName: 'contoso_probe', EntitySetName: 'contoso_probes' } };
        }
        if (/\/Attributes\?/.test(url)) {
          return { status: 200, headers: {}, body: { value: [{ LogicalName: 'contoso_name', RequiredLevel: { Value: 'ApplicationRequired' } }] } };
        }
        return { status: 404, headers: {}, body: {} };
      },
    },
    findColumns: async () => { throw new Error('findColumns must NOT be used before createColumn — it drops non-base-language labels'); },
    findTables: async () => { throw new Error('findTables must NOT be used before a create'); },
    fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: 'contoso_probes', relationships: [] }),
    queryRecords: async () => [],
  };
  await provisionDataModel({
    spec: {
      solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
      languageCode: 1033,
      entities: [{ schemaName: 'contoso_probe', displayName: 'Probe', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_note', type: 'Text', displayName: { 1033: 'Note', 3082: 'Nota' } }] }],
      relationships: [],
    },
    sdk, provision, runner, preResolvedLanguageCode: 1033,
  });
  assert.ok(gets.some((u) => /^\/EntityDefinitions\(LogicalName='contoso_probe'\)\/Attributes\?\$select=LogicalName,RequiredLevel$/.test(u)), JSON.stringify(gets));
  const note = createdColumns.find((c) => c.schemaName === 'contoso_note');
  assert.ok(note, JSON.stringify(createdColumns));
  assert.deepStrictEqual(note.displayName, { 1033: 'Note', 3082: 'Nota' });
});

test('an unreadable column list does NOT fall back to findColumns — that would re-poison the labels', async () => {
  // The obvious fallback is exactly the bug. `findColumns` is the poisoning read this function
  // exists to avoid, and this branch is the one where `createColumn` is guaranteed to run next, so
  // falling back would silently restore the defect on the very path it targets. Instead the build
  // stops before any column of the table is sent: a column the table already has would otherwise be
  // taken for new and sent again.
  const { provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  let findColumnsCalled = 0;
  const createdColumns = [];
  const warnings = [];
  const runner = {
    run: async (p, l, fn, o = {}) => { try { return await fn(); } catch (e) { if (o.skipIf && o.skipIf(e)) return undefined; throw e; } },
    skip: () => {},
    mapLimit: async (items, _n, fn) => { const out = []; for (const it of items) out.push(await fn(it)); return out; },
  };
  await assert.rejects(provisionDataModel({
    spec: {
      solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
      languageCode: 1033,
      entities: [{ schemaName: 'contoso_probe', displayName: 'Probe', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_note', type: 'Text', displayName: 'Note' }] }],
      relationships: [],
    },
    sdk: { createColumn: async (e, o) => { createdColumns.push(o); return { logicalName: o.schemaName }; }, updateTable: async () => undefined, updateColumn: async () => undefined },
    provision: {
      dataverse: {
        get: async (url) => {
          if (/^\/EntityDefinitions\(LogicalName='contoso_probe'\)\?/.test(url)) return { status: 200, headers: {}, body: { LogicalName: 'contoso_probe', EntitySetName: 'contoso_probes' } };
          return { status: 503, headers: {}, body: {} };
        },
      },
      findColumns: async () => { findColumnsCalled += 1; return [{ logicalName: 'contoso_note' }]; },
      fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: 'contoso_probes', relationships: [] }),
      queryRecords: async () => [],
    },
    runner,
    warn: (m) => warnings.push(String(m)),
    preResolvedLanguageCode: 1033,
  }), /could not read the existing columns of table contoso_probe \(GET .*?: HTTP 503\), so the build stops before creating any of its columns/);
  assert.strictEqual(findColumnsCalled, 0, 'the poisoning fallback must NOT run when a raw client is present');
  assert.strictEqual(createdColumns.length, 0, 'no column is taken for new');
  assert.deepStrictEqual(warnings, [], 'the stop says it, not a warning');
});

test('a raw read that THROWS is handled too — the client throws only on a persistent transport error', async () => {
  // `findExistingTable` and `findExistingColumns` must behave identically here. The az-backed client
  // resolves `{status}` for 404s and even persistent 5xx, and throws only when the transport itself
  // never produced a response; letting that propagate would abort a build over a blip that the
  // documented fallbacks are designed to survive.
  const { provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const createdColumns = [];
  const warnings = [];
  let findTablesCalled = 0;
  const runner = {
    run: async (p, l, fn, o = {}) => { try { return await fn(); } catch (e) { if (o.skipIf && o.skipIf(e)) return undefined; throw e; } },
    skip: () => {},
    mapLimit: async (items, _n, fn) => { const out = []; for (const it of items) out.push(await fn(it)); return out; },
  };
  await provisionDataModel({
    spec: {
      solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
      languageCode: 1033,
      entities: [{ schemaName: 'contoso_probe', displayName: 'Probe', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_note', type: 'Text', displayName: 'Note' }] }],
      relationships: [],
    },
    sdk: {
      createTable: async () => ({ logicalName: 'contoso_probe', entitySetName: 'contoso_probes' }),
      createColumn: async (e, o) => { createdColumns.push(o); return { logicalName: o.schemaName }; },
      updateTable: async () => undefined,
      updateColumn: async () => undefined,
    },
    provision: {
      dataverse: { get: async () => { throw new Error('ECONNRESET'); } },
      findTables: async () => { findTablesCalled += 1; return []; },
      fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: 'contoso_probes', relationships: [] }),
      queryRecords: async () => [],
    },
    runner,
    warn: (m) => warnings.push(String(m)),
    preResolvedLanguageCode: 1033,
  });
  // The table probe threw, so it fell back to findTables (which cannot poison a table that is about
  // to be CREATED — the poisoning is read-then-create on the SAME object, and this table is absent).
  assert.strictEqual(findTablesCalled, 1, 'a thrown table probe must fall back rather than abort the build');
  assert.strictEqual(createdColumns.length, 1, 'and the build proceeded to create the column');
});

// The security phase grants privileges, so an apply here runs the route a maker's apply takes (helpers/direct-writer-route.js): the real
// SDK over the fake environment, admitted first. The ticket table is declared and made in the same run, so the persona's grant needs no
// key; the flow's backing table is read back by the id of the flow this run built or reused, so its grant needs none either. The fake
// makes a flow's backing table when the flow is created (`processFlowTables`). Each grant the security phase sends is recorded as it goes.
const { directWriterRoute } = require('../helpers/direct-writer-route.js');
const FLOW_PHASES = ['solution', 'data-model', 'business-process-flows', 'security'];
const FLOW_ID = '66666666-6666-6666-6666-666666666666';
function flowRoute({ transport } = {}) {
  const calls = { addEntityPrivilegesToRole: [] };
  const route = directWriterRoute({ orgOptions: { processFlowTables: true }, transport, failing: { view: {
    addEntityPrivilegesToRole: (real) => async (roleId, privileges, ...rest) => { calls.addEntityPrivilegesToRole.push({ roleId, privileges }); return real(roleId, privileges, ...rest); },
  } } });
  const roleOf = (name) => (route.org.find('roles', (row) => row.name === name)[0] || {}).roleid;
  return { ...route, calls, roleOf };
}
// A flow made before this run: its row, and the backing table activation made for it.
function seedFlow(org, uniquename) {
  org.seedRow('workflows', { workflowid: FLOW_ID, name: FLOW.name, category: 4, type: 1, businessprocesstype: 0, primaryentity: 'contoso_ticket', statecode: 1, statuscode: 2, createdon: '2020-01-01', ...(uniquename ? { uniquename } : {}) });
  org.seedProcessFlowTable(uniquename || bpfUniqueName(FLOW.name));
}

test('#513 apply grants the fixed access set on the BACKING TABLE at organization scope', async () => {
  // Runs the flow phase too, so `created.businessProcessFlows` is populated the way a real build
  // does — otherwise this would only ever exercise the skip path below.
  const s = base({ securityRoles: { personas: ['Dispatcher'] } });
  const route = flowRoute();
  const run = await route.apply(s, { phases: FLOW_PHASES, emit: () => undefined });
  assert.ok(run.result, String(run.error || (run.refusal && run.refusal.message)));
  const r = run.result;
  assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.strictEqual(route.calls.addEntityPrivilegesToRole.length, 1, JSON.stringify(route.calls.addEntityPrivilegesToRole));
  const call = route.calls.addEntityPrivilegesToRole[0];
  assert.strictEqual(call.roleId, route.roleOf('Dispatcher'));
  // The DERIVED backing table, not the flow name and not the flow's own entity.
  assert.deepStrictEqual(call.privileges, [{ entity: 'new_tickethandling', access: ['create', 'read', 'write', 'delete'], scope: 'organization' }]);
  assert.deepStrictEqual(r.created.bpfRoleGrants['Ticket Handling'], { backingTable: 'new_tickethandling', personas: ['Dispatcher'] });
});

test('#513 a persona is matched CASE-INSENSITIVELY — the author types the display name twice', async () => {
  // A persona is a DISPLAY name repeated by hand in two unrelated sections of the spec
  // (`personas[].persona` and `businessProcessFlows[].securityRoles.personas[]`). An exact-case
  // Map lookup made "dispatcher" vs "Dispatcher" silently grant nothing while the build reported
  // success — the worst failure mode for a security feature. The SPEC GATE also accepts the
  // mismatch, so a case-sensitive apply would contradict its own validator.
  const s = base({ securityRoles: { personas: ['dispatcher'] } }); // persona is declared as 'Dispatcher'
  assert.deepStrictEqual(validateAppSpec(s, { profile: 'plan' }).errors || [], [], 'the gate must accept it too');
  const route = flowRoute();
  const run = await route.apply(s, { phases: FLOW_PHASES, emit: () => undefined });
  assert.ok(run.result, String(run.error || (run.refusal && run.refusal.message)));
  assert.strictEqual(run.result.ok, true, JSON.stringify(run.result).slice(0, 400));
  assert.strictEqual(route.calls.addEntityPrivilegesToRole.length, 1, 'the case-differing persona must still be granted');
  assert.deepStrictEqual(
    route.calls.addEntityPrivilegesToRole[0].privileges,
    [{ entity: 'new_tickethandling', access: ['create', 'read', 'write', 'delete'], scope: 'organization' }],
  );
});

test('#513 verify resolves the persona case-insensitively too, or it would report a false failure', async () => {
  // build and verify must agree. If build grants a case-differing persona but verify queries
  // `role` by the AS-WRITTEN casing, verify reports a missing grant that is actually present —
  // which is worse than no check, because it trains the operator to ignore the check.
  const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const BACKING = 'new_tickethandling';
  const privs = BPF_ROLE_ACCESS.map((a) => ({
    Name: `prv${a[0].toUpperCase()}${a.slice(1)}${BACKING}`, PrivilegeId: `bpf-${a}`, PrivilegeType: a[0].toUpperCase() + a.slice(1),
  }));
  const queried = [];
  const read = {
    findTable: async () => null,
    findColumns: async () => [],
    sitemapXml: async () => '',
    queryRecords: async (set, o) => {
      if (set === 'businessunit') return [{ businessunitid: '44444444-4444-4444-4444-444444444444' }];
      if (set === 'role') {
        queried.push((o && o.filter) || '');
        // The DEPLOYED role carries the persona's own casing, and OData `eq` on a string is
        // case-INsensitive in Dataverse — but the row is only returned for the canonical name here,
        // so this asserts the resolver picked it rather than relying on server-side collation.
        return /'Dispatcher'/.test((o && o.filter) || '') ? [{ roleid: 'role-1', name: 'Dispatcher', description: SDK_ROLE_MARKER }] : [];
      }
      if (set === 'workflow') return [{ workflowid: 'w1', statecode: 1 }];
      return [];
    },
    entityPrivileges: async (t) => (t === BACKING ? privs : []),
    rolePrivileges: async () => BPF_ROLE_ACCESS.map((a) => ({ privilegeId: `bpf-${a}`, depth: 'Global' })),
  };
  const s = base({ securityRoles: { personas: ['DISPATCHER'] } });
  const r = await verifySpec(s, read);
  const c = r.checks.find((x) => x.kind === 'bpf-roles');
  assert.ok(c && c.present, `expected a passing bpf-roles check; filters=${JSON.stringify(queried)} check=${JSON.stringify(c)}`);
});

test('#513 verify FAILS when the flow does not exist, instead of probing a derived table name', async () => {
  // The fail-open this closes: with no workflow row, `deployed` was falsy and the DERIVED backing
  // name (`bpfUniqueName(flow.name)`) stayed in place. If an unrelated table happened to hold that
  // name and the persona happened to hold privileges on it, verify reported PASS for a business
  // process flow that does not exist at all. A successful query returning NO ROWS is positive
  // evidence of absence — quite different from a read that threw, where the derivation still stands
  // and the privilege read fails closed on its own.
  const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const asked = [];
  const read = {
    findTable: async () => null,
    findColumns: async () => [],
    sitemapXml: async () => '',
    queryRecords: async (set) => {
      if (set === 'businessunit') return [{ businessunitid: '44444444-4444-4444-4444-444444444444' }];
      if (set === 'role') return [{ roleid: 'role-1', name: 'Dispatcher', description: SDK_ROLE_MARKER }];
      if (set === 'workflow') return []; // the flow was never created
      return [];
    },
    // The trap: a DIFFERENT table happens to carry the derived name and grants everything.
    entityPrivileges: async (t) => {
      asked.push(t);
      return BPF_ROLE_ACCESS.map((a) => ({ Name: `prv${a}`, PrivilegeId: `bpf-${a}`, PrivilegeType: a[0].toUpperCase() + a.slice(1) }));
    },
    rolePrivileges: async () => BPF_ROLE_ACCESS.map((a) => ({ privilegeId: `bpf-${a}`, depth: 'Global' })),
  };
  const r = await verifySpec(base({ securityRoles: { personas: ['Dispatcher'] } }), read);
  const c = r.checks.find((x) => x.kind === 'bpf-roles');
  assert.ok(c, 'a bpf-roles check must still be recorded');
  assert.strictEqual(c.present, false, `an absent flow must FAIL: ${JSON.stringify(c)}`);
  assert.match(c.detail, /no business process flow named/, c.detail);
  // Scoped to the DERIVED backing-table name. The persona role-privileges check legitimately reads
  // privileges for the spec's own entities, so asserting "nothing was asked" would fail for an
  // unrelated reason and prove nothing about this fix.
  const derived = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js').bpfUniqueName(FLOW.name);
  assert.ok(!asked.includes(derived),
    `it must not read privileges on '${derived}' — a name it could not confirm belongs to the flow; asked=${JSON.stringify(asked)}`);
});

test('#513 a flow the phase did not build is SKIPPED with a reason, never granted blind', async () => {
  // The backing table only exists once the flow is activated. Granting anyway would fail against a
  // missing table; skipping SILENTLY would report success while nobody can run the process.
  const s = base({ securityRoles: { personas: ['Dispatcher'] } });
  const route = flowRoute();
  const emitted = [];
  const run = await route.apply(s, { phases: ['solution', 'data-model', 'security'], emit: (e) => emitted.push(e) });
  assert.ok(run.result, String(run.error || (run.refusal && run.refusal.message)));
  assert.strictEqual(route.calls.addEntityPrivilegesToRole.length, 0, 'must not grant when the flow was not built in this run');
  // The REASON has to reach the operator. runner.run does not emit a returned value, so this is
  // reported as a labelled SKIP — assert on that, not on a message that never leaves the closure.
  const skipped = emitted.find((e) => e.status === 'skip' && /flow roles for Ticket Handling/.test(e.label || ''));
  assert.ok(skipped, JSON.stringify(emitted.map((e) => `${e.status} ${e.label}`)));
  assert.match(skipped.label, /did not run in this invocation/);
});
// --- the backing table is READ BACK, not derived -------------------------------------------------

test('#513 a REUSED flow grants on its DEPLOYED uniquename, not the derivation', async () => {
  // A flow authored in Maker (or renamed after creation) keeps a `uniquename` unrelated to its
  // display name -- and that name IS the backing table. Deriving would grant on a table that does
  // not exist, or on an unrelated one that happens to hold the derived name.
  const s = base({ securityRoles: { personas: ['Dispatcher'] } });
  const route = flowRoute();
  seedFlow(route.org, 'contoso_ticketprocess');
  const run = await route.apply(s, { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
  assert.ok(run.result, String(run.error || (run.refusal && run.refusal.message)));
  const r = run.result;
  assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.strictEqual(route.calls.addEntityPrivilegesToRole.length, 1, JSON.stringify(route.calls.addEntityPrivilegesToRole));
  assert.strictEqual(route.calls.addEntityPrivilegesToRole[0].privileges[0].entity, 'contoso_ticketprocess',
    'the DEPLOYED unique name, not bpfUniqueName("Ticket Handling")');
  assert.notStrictEqual(route.calls.addEntityPrivilegesToRole[0].privileges[0].entity, bpfUniqueName('Ticket Handling'),
    'and the derivation really is different here, so this asserts something');
  assert.strictEqual(r.created.bpfRoleGrants['Ticket Handling'].backingTable, 'contoso_ticketprocess');
});

test('#513 a flow whose unique name cannot be read back by its id is granted nothing, and the run says so', async () => {
  // Older projections do not carry the field, and the phase falls back to the derivation for its own records. A grant is different: it
  // goes only to the backing table read back by the id of the flow this run built or reused, never to a name derived from the display
  // name, which an unrelated table may hold. So the grant is withheld, and the run ends incomplete with the reason.
  const s = base({ securityRoles: { personas: ['Dispatcher'] } });
  const route = flowRoute();
  seedFlow(route.org);
  const run = await route.apply(s, { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
  assert.strictEqual(route.calls.addEntityPrivilegesToRole.length, 0, JSON.stringify(route.calls.addEntityPrivilegesToRole));
  assert.ok(run.error, 'the run must not finish as if the flow were granted');
  assert.match(run.error.message, /backing table of flow 'Ticket Handling' for persona 'Dispatcher' was not granted: the flow could not be read back as that table's business process flow definition/);
});

test('#513 verify reads the deployed uniquename too, or build and verify disagree', async () => {
  const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const DEPLOYED = 'contoso_ticketprocess';
  const privs = BPF_ROLE_ACCESS.map((a) => ({
    Name: `prv${a[0].toUpperCase()}${a.slice(1)}${DEPLOYED}`, PrivilegeId: `bpf-${a}`, PrivilegeType: a[0].toUpperCase() + a.slice(1),
  }));
  const asked = [];
  const read = {
    findTable: async () => null,
    findColumns: async () => [],
    sitemapXml: async () => '',
    queryRecords: async (set) => {
      if (set === 'businessunit') return [{ businessunitid: '44444444-4444-4444-4444-444444444444' }];
      if (set === 'role') return [{ roleid: 'role-1', name: 'Dispatcher', description: SDK_ROLE_MARKER }];
      if (set === 'workflow') return [{ workflowid: 'w1', statecode: 1, uniquename: DEPLOYED }];
      return [];
    },
    entityPrivileges: async (t) => { asked.push(t); return t === DEPLOYED ? privs : []; },
    rolePrivileges: async () => BPF_ROLE_ACCESS.map((a) => ({ privilegeId: `bpf-${a}`, depth: 'Global' })),
  };
  const r = await verifySpec(base({ securityRoles: { personas: ['Dispatcher'] } }), read);
  const c = r.checks.find((x) => x.kind === 'bpf-roles');
  assert.ok(c && c.present, `asked for: ${JSON.stringify(asked)}; check=${JSON.stringify(c)}`);
  assert.ok(asked.includes(DEPLOYED), 'verify must ask about the DEPLOYED table');
  assert.strictEqual(asked.includes(bpfUniqueName('Ticket Handling')), false, 'and never about the derivation');
});

test('#513 verify checks a DECLARED flow\'s grants on the table of the row its binding names, never on a namesake\'s', async () => {
  // The build grants a declared flow's roles on the backing table its settled row stores, read by that row's id (sdk-build.js), so verify
  // reads the same row: a same-named flow found by name has another table, and so may the display-name derivation. A binding the store
  // cannot settle (an unusable record, an unreadable store, a pending attempt that names no row), or a row read without its stored
  // table, leaves the grants unverified rather than proved on a table found by name or derived.
  const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const BOUND = '11111111-2222-4333-8444-555555555555';
  const OWN = 'contoso_ticketprocess';
  const OTHER = 'contoso_namesake';
  // The display-name derivation: never the table of a declared flow whose row does not say (the build refuses to guess it).
  const DERIVED = bpfUniqueName(FLOW.name);
  const TABLES = [OWN, OTHER, DERIVED];
  const KEY = 'contoso_ticket/Ticket Handling';
  const filters = [];
  const asked = [];
  const read = ({ answer } = {}) => ({
    findTable: async () => null,
    findColumns: async () => [],
    sitemapXml: async () => '',
    queryRecords: async (set, o) => {
      const filter = String((o && o.filter) || '');
      if (set === 'businessunit') return [{ businessunitid: '44444444-4444-4444-4444-444444444444' }];
      if (set === 'role') return [{ roleid: 'role-1', name: 'Dispatcher', description: SDK_ROLE_MARKER }];
      if (set !== 'workflow') return [];
      filters.push(filter);
      if (filter === `workflowid eq ${BOUND}`) return answer || [{ workflowid: BOUND, statecode: 1, uniquename: OWN }];
      // A name read answers an Active namesake whose backing table is another.
      return /\bname eq\b/.test(filter) ? [{ workflowid: '77777777-7777-4777-8777-777777777777', statecode: 1, uniquename: OTHER }] : [];
    },
    entityPrivileges: async (t) => {
      asked.push(t);
      return TABLES.includes(t) ? BPF_ROLE_ACCESS.map((a) => ({ Name: `prv${a[0].toUpperCase()}${a.slice(1)}${t}`, PrivilegeId: `${t}-${a}`, PrivilegeType: a[0].toUpperCase() + a.slice(1) })) : [];
    },
    // The persona holds the grants on EVERY table, so only the table verify reads decides what it proved.
    rolePrivileges: async () => TABLES.flatMap((t) => BPF_ROLE_ACCESS.map((a) => ({ privilegeId: `${t}-${a}`, depth: 'Global' }))),
  });
  const manifest = (over) => ({ revision: 1, groups: [], pending: [], invalid: [], ...over });
  const run = async (reconcile, m, reader = read()) => {
    filters.length = 0;
    asked.length = 0;
    const r = await verifySpec(base({ ...reconcile, securityRoles: { personas: ['Dispatcher'] } }), reader, { managedManifest: m });
    return { r, roles: r.checks.filter((x) => x.kind === 'bpf-roles'), nameReads: filters.filter((f) => /\bname eq\b/.test(f)) };
  };
  const declared = { reconcile: 'declared' };

  // Bound: the grants are proved on the bound row's own table, and the flow is never read by name.
  const bound = await run(declared, manifest({ groups: [{ family: 'bpf', key: KEY, root: { kind: 'bpf', key: KEY, id: BOUND } }] }));
  assert.deepStrictEqual(bound.roles.map((c) => [c.present, c.detail]), [[true, `4 privilege(s) held on ${OWN}`]], JSON.stringify(bound.roles));
  assert.deepStrictEqual(bound.nameReads, []);
  assert.ok(asked.includes(OWN) && !asked.includes(OTHER), JSON.stringify(asked));

  // Unsettled: unverified, with no name read and no table read.
  for (const [what, m, why] of [
    ['an unreadable store', manifest({ revision: 0, invalid: [{ family: 'store', key: 'managed-bindings', code: 'managed-binding-store-unreadable' }] }), /is not settled \(managed-binding-store-unreadable\)/],
    ['an unusable record', manifest({ invalid: [{ family: 'bpf', key: KEY, reason: 'its record is not usable' }] }), /is not settled \(its record is not usable\)/],
    ['a pending attempt naming no row', manifest({ pending: [{ family: 'bpf', key: KEY, code: 'managed-settlement-pending', root: null }] }), /the store does not name its row/],
  ]) {
    const u = await run(declared, m);
    assert.deepStrictEqual(u.roles, [], `${what}: ${JSON.stringify(u.roles)}`);
    assert.ok(u.r.unverified.some((x) => x.startsWith('bpf-roles:Ticket Handling (') && why.test(x)), `${what}: ${JSON.stringify(u.r.unverified)}`);
    assert.deepStrictEqual(u.nameReads, [], what);
    assert.deepStrictEqual(asked.filter((t) => t === OWN || t === OTHER), [], what);
  }

  // The bound row's read answering another row is unverified; the bound row gone fails, as the presence check fails it.
  const boundM = manifest({ groups: [{ family: 'bpf', key: KEY, root: { kind: 'bpf', key: KEY, id: BOUND } }] });
  const other = await run(declared, boundM, read({ answer: [{ workflowid: '77777777-7777-4777-8777-777777777777', uniquename: OTHER }] }));
  assert.deepStrictEqual(other.roles, []);
  assert.ok(other.r.unverified.some((x) => x.startsWith('bpf-roles:Ticket Handling (') && /answered another row/.test(x)), JSON.stringify(other.r.unverified));
  const gone = await run(declared, boundM, read({ answer: [] }));
  assert.deepStrictEqual(gone.roles.map((c) => c.present), [false]);
  assert.match(gone.roles[0].detail, new RegExp(`its bound row ${BOUND} is not there`));
  assert.deepStrictEqual(gone.nameReads, []);

  // The bound row read without a usable stored name of its backing table: unverified, never checked on the display-name derivation
  // (an adopted or renamed flow keeps another table), as the build never grants on one it derives.
  for (const uniquename of [undefined, null, '', 'Not a table']) {
    const row = { workflowid: BOUND, statecode: 1, ...(uniquename === undefined ? {} : { uniquename }) };
    const blind = await run(declared, boundM, read({ answer: [row] }));
    assert.deepStrictEqual(blind.roles, [], `${JSON.stringify(uniquename)}: ${JSON.stringify(blind.roles)}`);
    assert.ok(blind.r.unverified.some((x) => x.startsWith('bpf-roles:Ticket Handling (') && /without the name of its backing table/.test(x)), JSON.stringify(blind.r.unverified));
    assert.deepStrictEqual(asked.filter((t) => TABLES.includes(t)), [], `${JSON.stringify(uniquename)}: no table is read`);
  }

  // Controls: a legacy flow is read by its name whatever the store holds, and so is a declared flow the store holds nothing for.
  for (const [reconcile, m] of [[{}, manifest({ invalid: [{ family: 'store', key: 'managed-bindings', code: 'managed-binding-store-unreadable' }] })], [declared, manifest({})]]) {
    const c = await run(reconcile, m);
    assert.deepStrictEqual(c.roles.map((x) => [x.present, x.detail]), [[true, `4 privilege(s) held on ${OTHER}`]], JSON.stringify(c.roles));
    assert.ok(c.nameReads.length >= 1);
  }
});

// --- a rebuild whose role holds the persona's set and its flow's access ------------------------------------------------------------------

const privilegeWrites = (run) => run.sent.filter((r) => r.method === 'POST' && /PrivilegesRole$/.test(r.path)).map((r) => r.path.replace(/^.*\./, ''));
async function flowBuilt() {
  const route = flowRoute();
  seedFlow(route.org, 'contoso_ticketprocess');
  const said = [];
  const run = (s = base({ securityRoles: { personas: ['Dispatcher'] } })) => { said.length = 0; return route.apply(s, { phases: FLOW_PHASES, emit: () => undefined, warn: (line) => said.push(line) }); };
  const first = await run();
  assert.ok(first.result && first.result.ok, String((first.error || first.refusal || {}).message));
  const held = () => route.org.find('roleprivilegescollection', (r) => r.roleid === route.roleOf('Dispatcher')).map((r) => `${r.privilegeid}=${r.privilegedepthmask}`).sort();
  return { ...route, run, first, held, said };
}
const heldAfter = async (app, run) => { assert.ok(run.result && run.result.ok, String((run.error || run.refusal || {}).message)); return app.held(); };

test('an unchanged rebuild of a persona with a process flow sends no privilege write: the flow\'s access is not taken away and added again', async () => {
  const app = await flowBuilt();
  assert.deepStrictEqual(privilegeWrites(app.first), ['ReplacePrivilegesRole', 'AddPrivilegesRole']);
  const before = app.held();
  const again = await app.run();
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), []);
  assert.ok(again.result.created.bpfRoleGrants[FLOW.name], 'the flow is still reported as given to the persona');
  // The tables read by name at admission, and the flow's read back by its id, are what the SDK works its requests out from, and are not read
  // once more for a role that holds it all: with two tables, as many reads as 2.30.0 made of the same rebuild, and the one of the tables' ids
  // when the grants end.
  assert.strictEqual(again.sent.filter((r) => r.method === 'GET').length, 25, again.sent.map((r) => `${r.method} ${r.path}`).join('\n'));
});

test('a role that holds the persona\'s set but not its flow\'s access is only given that access, with no key', async () => {
  const app = await flowBuilt();
  const before = app.held();
  const flowTable = new Set(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.map((p) => String(p.PrivilegeId).toLowerCase()));
  const rows = app.org.rowsOf('roleprivilegescollection');
  for (const [id, row] of [...rows]) if (flowTable.has(String(row.data.privilegeid).toLowerCase())) rows.delete(id);
  // Measured live: with no approval to ask for, nothing said that whoever had been given the role meanwhile got the flow's access too.
  app.org.seedRow('systemusers', { systemuserid: '12121212-0000-4000-8000-000000000012', fullname: 'A user', domainname: 'user@contoso.com', _businessunitid_value: app.org.IDS.businessUnit });
  await app.org.request({ method: 'POST', url: `${app.org.origin}/api/data/v9.2/systemusers(12121212-0000-4000-8000-000000000012)/systemuserroles_association/$ref`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ '@odata.id': `${app.org.origin}/api/data/v9.2/roles(${app.roleOf('Dispatcher')})` }) });
  const again = await app.run();
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), ['AddPrivilegesRole']);
  assert.ok(app.said.includes("This build gives persona role 'Dispatcher' in the root business unit more rights: create, read, write, delete on contoso_ticketprocess (organization). Held by 1 person, who gets them too."), app.said.join('\n'));
});

test('a role that holds anything beyond the persona\'s set and its flow\'s access is replaced once, with the flow\'s access in the replacement', async () => {
  const app = await flowBuilt();
  const before = app.held();
  const extra = app.org.metadata.tables.get('contoso_ticket').Privileges.find((p) => p.PrivilegeType === 'Share').PrivilegeId;
  app.org.seedRow('roleprivilegescollection', { roleid: app.roleOf('Dispatcher'), privilegeid: String(extra).toLowerCase(), privilegedepthmask: 8 });
  const again = await app.run();
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
});

test('a flow that reads back with another table at its grant than at the comparison: nothing is granted on the second, and the run says so', async () => {
  const OTHER = 'contoso_otherprocess';
  let swapped = false;
  let reads = 0;
  const route = flowRoute({ transport: (request) => async (req) => {
    const res = await request(req);
    if (!swapped || req.method !== 'GET' || !/\/workflows\?/.test(req.url) || !/filter=workflowid eq/.test(decodeURIComponent(req.url)) || !/businessprocesstype/.test(req.url)) return res;
    reads += 1;
    const body = JSON.parse(res.body);
    return reads === 1 ? res : { ...res, body: JSON.stringify({ ...body, value: body.value.map((row) => ({ ...row, uniquename: OTHER })) }) };
  } });
  seedFlow(route.org, 'contoso_ticketprocess');
  route.org.seedProcessFlowTable(OTHER);
  const run = () => route.apply(base({ securityRoles: { personas: ['Dispatcher'] } }), { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
  const first = await run();
  assert.ok(first.result && first.result.ok, String((first.error || first.refusal || {}).message));
  swapped = true;
  const again = await run();
  assert.strictEqual(reads, 2, 'the flow was read at the comparison and at its grant');
  assert.ok(again.error, 'the run must not finish as if the flow were granted');
  assert.match(again.error.message, /Access to the backing table of flow 'Ticket Handling' for persona 'Dispatcher' was not granted/);
  assert.deepStrictEqual(privilegeWrites(again), []);
  const other = new Set(route.org.metadata.tables.get(OTHER).Privileges.map((p) => String(p.PrivilegeId).toLowerCase()));
  assert.deepStrictEqual(route.org.find('roleprivilegescollection', (r) => other.has(String(r.privilegeid).toLowerCase())), []);
});

// --- a flow that cannot be read is unknown, not a flow that gives nothing ---------------------------------------------------------------

// The same app, whose later runs may have one of the boundary's own reads refused: of the flow's definition (the one read that selects
// its process type, by id) or of its table (the one that selects whether it is a process flow's).
const isDefinitionRead = (url) => /\/workflows\?/.test(url) && /filter=workflowid eq/.test(url) && /businessprocesstype/.test(url);
const isTableRead = (url) => /EntityDefinitions\(LogicalName='contoso_ticketprocess'\)/.test(url) && /IsBPFEntity/.test(url);
async function flowRefusing() {
  const state = { refuse: () => false, reads: 0 };
  const route = flowRoute({ transport: (request) => async (req) => {
    const stopped = state.sent && state.sent(req);
    if (stopped) return stopped;
    const res = await request(req);
    if (state.cutShort && req.method === 'GET' && state.cutShort(decodeURIComponent(req.url))) return { ...res, body: JSON.stringify({ value: state.cutTo ? JSON.parse(res.body).value.slice(0, state.cutTo) : [], '@odata.nextLink': `${String(req.url).split('?')[0]}?$skiptoken=1` }) };
    if (state.empty && state.empty(decodeURIComponent(req.url))) return { ...res, body: JSON.stringify({ value: [] }) };
    return req.method === 'GET' && state.refuse(decodeURIComponent(req.url))
      ? (state.reads += 1, { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read access' } }) }) : res;
  } });
  seedFlow(route.org, 'contoso_ticketprocess');
  const run = (change = () => {}, options = {}) => { const s = base({ securityRoles: { personas: ['Dispatcher'] } }); s.personas = structuredClone(s.personas); change(s); return route.apply(s, { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined, ...options }); };
  const first = await run();
  assert.ok(first.result && first.result.ok, String((first.error || first.refusal || {}).message));
  const held = () => route.org.find('roleprivilegescollection', (r) => r.roleid === route.roleOf('Dispatcher')).map((r) => `${r.privilegeid}=${r.privilegedepthmask}`).sort();
  // Access the spec does not declare: the rebuild must take it away, so it must replace the role's privileges.
  const giveMore = () => {
    const extra = route.org.metadata.tables.get('contoso_ticket').Privileges.find((p) => p.PrivilegeType === 'Share').PrivilegeId;
    route.org.seedRow('roleprivilegescollection', { roleid: route.roleOf('Dispatcher'), privilegeid: String(extra).toLowerCase(), privilegedepthmask: 8 });
  };
  return { ...route, state, run, held, giveMore };
}
// Stopped before the first write to the role, saying what could not be read; every access it had is still there.
async function keepsAll(app, run, why) {
  const before = app.held();
  const again = await run();
  assert.ok(again.error, 'the run must not finish as if the role were settled');
  assert.match(again.error.message, why);
  assert.match(again.error.message, /the access this role must keep is not known and its privileges were not replaced/);
  assert.deepStrictEqual(privilegeWrites(again), []);
  assert.deepStrictEqual(app.held(), before);
}
const DEFINITION = /Persona role 'Dispatcher': the definition of process flow 'Ticket Handling' could not be read/;

test('an unchanged rebuild whose flow definition is refused finishes with every privilege in place, and sends none', async () => {
  const app = await flowRefusing();
  const before = app.held();
  assert.strictEqual(before.length, 6 + 4, 'the persona\'s two, its flow\'s four, and the four the platform keeps in every role');
  app.state.refuse = isDefinitionRead;
  const again = await app.run();
  assert.ok(app.state.reads > 0, 'the definition was asked for and refused');
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), []);
  assert.strictEqual(again.result.created.bpfRoleGrants[FLOW.name].backingTable, 'contoso_ticketprocess');
});

test('a rebuild that must take access away, with the flow definition refused, stops before it writes to the role', async () => {
  const app = await flowRefusing();
  app.giveMore();
  app.state.refuse = isDefinitionRead;
  await keepsAll(app, () => app.run(), DEFINITION);
});

test('an approved wider rebuild, with the flow definition refused, stops before it writes to the role', async () => {
  const app = await flowRefusing();
  app.state.refuse = isDefinitionRead;
  const wider = (s) => { s.personas[0].jobs[0].privileges[0].access.push('delete'); };
  const refused = await app.run(wider);
  const keys = [...new Set([...refused.refusal.message.matchAll(/--authorize (\S+)/g)].map((m) => m[1]))];
  await keepsAll(app, () => app.run(wider, { authorize: keys }), DEFINITION);
});

test('a rebuild that must take access away, with the flow table refused, stops before it writes to the role and names the table', async () => {
  const app = await flowRefusing();
  app.giveMore();
  app.state.refuse = isTableRead;
  await keepsAll(app, () => app.run(), /the table 'contoso_ticketprocess' of process flow 'Ticket Handling' could not be read/);
});

test('a flow table that does not list all the access the flow needs is unknown: the role is not replaced', async () => {
  const app = await flowRefusing();
  app.giveMore();
  const t = app.org.metadata.tables.get('contoso_ticketprocess');
  t.Privileges = t.Privileges.filter((p) => p.PrivilegeType !== 'Delete');
  await keepsAll(app, () => app.run(), /the privileges of the table 'contoso_ticketprocess' of process flow 'Ticket Handling' could not be read/);
});

// A run whose phases leave the flows out (the command refuses such an apply; the writer itself takes any phases), and a full run whose
// flow phase passed the flow over: nothing in it gives the flow's access again, so the flow is found by its table and name.
const NO_FLOWS = { phases: ['solution', 'data-model', 'security'] };
const isNameRead = (url) => /\/workflows\?/.test(url) && /businessprocesstype,/.test(url) && /name eq 'Ticket Handling'/.test(url);
const nameReads = (run) => run.sent.filter((r) => r.method === 'GET' && isNameRead(r.path)).length;
const WIDER = (s) => { s.personas[0].jobs[0].privileges[0].access.push('write'); };
const WIDER_KEY = 'grant:role:dispatcher@root/contoso_ticket/read=user,write=user';
const flowRow = (app) => [...app.org.rowsOf('workflows')].find(([, row]) => row.data.name === FLOW.name);
const STOPS = /process flow 'Ticket Handling' was not built in this run, and .*its privileges were not replaced; run a full build/;

test('a run without the flow phase, nothing changed: finishes with every privilege in place and sends none, for one read of the flow', async () => {
  const app = await flowRefusing();
  const before = app.held();
  const again = await app.run(undefined, NO_FLOWS);
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), []);
  assert.strictEqual(nameReads(again), 1);
});

test('a run without the flow phase and a wider persona: the role gets the change and keeps the flow\'s access, in one write', async () => {
  const app = await flowRefusing();
  const before = app.held();
  const again = await app.run(WIDER, { ...NO_FLOWS, authorize: [WIDER_KEY] });
  const now = await heldAfter(app, again);
  const write = String(app.org.metadata.tables.get('contoso_ticket').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  assert.deepStrictEqual(now, [...before, `${write}=1`].sort());
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
});

test('a run without the flow phase that must take access away: that alone goes, and the flow\'s access stays', async () => {
  const app = await flowRefusing();
  const before = app.held();
  app.giveMore();
  const again = await app.run(undefined, NO_FLOWS);
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
});

test('a run without the flow phase keeps only what the role holds of the flow\'s access, and gives none', async () => {
  const app = await flowRefusing();
  const drop = String(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  const rows = app.org.rowsOf('roleprivilegescollection');
  for (const [id, row] of [...rows]) if (String(row.data.privilegeid).toLowerCase() === drop) rows.delete(id);
  const before = app.held();
  app.giveMore();
  assert.deepStrictEqual(await heldAfter(app, await app.run(undefined, NO_FLOWS)), before);
});

test('a run without the flow phase whose flow is not there: it has no access to keep, and the role becomes what the persona declares', async () => {
  const app = await flowRefusing();
  app.org.rowsOf('workflows').delete(flowRow(app)[0]);
  const again = await app.run(undefined, NO_FLOWS);
  assert.strictEqual((await heldAfter(app, again)).length, 2 + 4, 'the persona\'s two, and the four the platform keeps in every role');
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
});

for (const [what, before, why] of [
  ['cannot be read', (app) => { app.state.refuse = isNameRead; }, /the definition of process flow 'Ticket Handling' could not be read/],
  ['is looked up by an empty page that names a next one', (app) => { app.state.cutShort = isNameRead; }, /the lookup of process flow 'Ticket Handling' was cut short/],
  ['is looked up by one row of an answer that names a next page', (app) => { app.state.cutShort = isNameRead; app.state.cutTo = 1; }, /the lookup of process flow 'Ticket Handling' was cut short/],
  ['is there twice', (app) => { app.org.seedRow('workflows', { ...flowRow(app)[1].data, workflowid: '66666666-6666-6666-6666-666666666667', uniquename: 'contoso_secondprocess' }); }, /more than one process flow 'Ticket Handling' is on table 'contoso_ticket'/],
  ['names a table that cannot be read', (app) => { app.state.refuse = isTableRead; }, /the table 'contoso_ticketprocess' of process flow 'Ticket Handling' could not be read/],
]) {
  test(`a run without the flow phase whose flow ${what}: stops before it writes to the role, and names the full build`, async () => {
    for (const [change, options] of [[undefined, NO_FLOWS], [WIDER, { ...NO_FLOWS, authorize: [WIDER_KEY] }]]) {
      const app = await flowRefusing();
      before(app);
      await keepsAll(app, () => app.run(change, options), why);
      await keepsAll(app, () => app.run(change, options), STOPS);
    }
  });
}

// The flow phase of a full run passes a flow over while an earlier change of it is not proved (run-artifacts.js heldName, heldRow): the
// boundary is then handed no id for it. Its input is changed here to say so.
async function passedOver(run) {
  const boundaries = require('../../../../../../plugins/model-apps/engine/build/writer/grant-boundary.js');
  const original = boundaries.createGrantBoundary;
  boundaries.createGrantBoundary = (input) => original({ ...input, flowIdOf: () => undefined, flowTableOf: () => undefined });
  try { return await run(); } finally { boundaries.createGrantBoundary = original; }
}
test('a full run that passed the flow over keeps its access when it is found, and stops when it is not, with no word of a full build', async () => {
  const app = await flowRefusing();
  const before = app.held();
  const found = await passedOver(() => app.run());
  assert.deepStrictEqual(app.held(), before);
  assert.deepStrictEqual(privilegeWrites(found), []);
  const hidden = await flowRefusing();
  const real = hidden.state;
  real.empty = isNameRead;
  await keepsAll(hidden, () => passedOver(() => hidden.run()), /was not built in this run, and it was not found, so the access this role must keep is not known and its privileges were not replaced\./);
});

test('a full run never looks a flow up by its name for a role', async () => {
  const app = await flowRefusing();
  app.giveMore();
  for (const run of [await app.run(), await app.run()]) assert.strictEqual(nameReads(run), 0);
});

// The replacement takes away whatever it does not name, so it names the flow's access the role holds: a run that stops right after it, before
// the flow's own step, leaves that access in place.
test('a role whose access changes, the run stopped right after the replacement: the flow\'s access is still there', async () => {
  const app = await flowRefusing();
  const before = app.held();
  let replaced = false;
  // Everything after the replacement is refused, so nothing of the rest of the run happens.
  app.state.sent = (req) => { if (replaced) return { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'stopped' } }) }; replaced = /ReplacePrivilegesRole$/.test(req.url); return undefined; };
  const again = await app.run(WIDER, { authorize: [WIDER_KEY] });
  assert.ok(again.error, 'the run stopped');
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
  const [replacement] = again.sent.filter((r) => /ReplacePrivilegesRole$/.test(r.path));
  const ids = replacement.body.Privileges.map((p) => p.PrivilegeId.toLowerCase());
  assert.strictEqual(new Set(ids).size, ids.length);
  const write = String(app.org.metadata.tables.get('contoso_ticket').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  assert.deepStrictEqual(app.held(), [...before, `${write}=1`].sort());
});

// What a role holds is not read for grants on tables this run makes, and a refused read of it says nothing: neither may cost it its flow's access.
const isHoldsRead = (url) => /\/roleprivilegescollection\?.*filter=roleid eq/.test(url);
const ONLY_NEW = (s) => { s.entities.push({ ...structuredClone(s.entities[0]), schemaName: 'contoso_fresh', displayName: 'Fresh' }); s.personas[0].jobs = [{ name: 'Work', privileges: [{ entity: 'contoso_fresh', access: ['read'] }] }]; };
const flowsHeld = (app) => { const ids = new Set(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.map((p) => String(p.PrivilegeId).toLowerCase())); return app.held().filter((p) => ids.has(p.split('=')[0])); };

test('a role now given only a table this run makes: what it holds is read before it is replaced, and the replacement keeps the flow\'s access', async () => {
  const app = await flowRefusing();
  const before = flowsHeld(app);
  assert.strictEqual(before.length, 4);
  await heldAfter(app, await app.run(ONLY_NEW).then((again) => { assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']); return again; }));
  assert.deepStrictEqual(flowsHeld(app), before);
});

for (const [what, change, authorize, from] of [['given only a table this run makes', ONLY_NEW, [], 1], ['whose wider access is approved', WIDER, [WIDER_KEY], 2]]) {
  test(`a role ${what}, with what it holds not readable: it is not replaced, and the run says why`, async () => {
    const app = await flowRefusing();
    let reads = 0;
    app.state.refuse = (url) => isHoldsRead(url) && (reads += 1) >= from;
    await keepsAll(app, () => app.run(change, { authorize }), /what this role holds now could not be read completely/);
  });
}

test('a role whose wider access is approved, with what it holds refused once: it is read again, and the replacement keeps the flow\'s access', async () => {
  const app = await flowRefusing();
  const before = flowsHeld(app);
  let reads = 0;
  app.state.refuse = (url) => isHoldsRead(url) && (reads += 1) === 2;
  const again = await app.run(WIDER, { authorize: [WIDER_KEY] });
  await heldAfter(app, again);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
  assert.deepStrictEqual(flowsHeld(app), before);
});

test('a persona that itself declares part of the flow\'s access: each privilege is in the replacement once', async () => {
  const app = await flowRefusing();
  const before = app.held();
  app.giveMore();
  const again = await app.run((s) => s.personas[0].jobs.push({ name: 'Correct the process', privileges: [{ entity: 'contoso_ticketprocess', access: ['write'], scope: 'organization' }] }));
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
  const ids = again.sent.find((r) => /ReplacePrivilegesRole$/.test(r.path)).body.Privileges.map((p) => p.PrivilegeId.toLowerCase());
  assert.strictEqual(new Set(ids).size, ids.length);
});

test('a role that lacks part of the flow\'s access when it is replaced: the replacement carries what it holds, and the flow\'s own step gives the rest', async () => {
  const app = await flowRefusing();
  const before = app.held();
  const write = String(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  const rows = app.org.rowsOf('roleprivilegescollection');
  for (const [id, row] of [...rows]) if (String(row.data.privilegeid).toLowerCase() === write) rows.delete(id);
  app.giveMore();
  const again = await app.run();
  assert.deepStrictEqual(await heldAfter(app, again), before);
  const [replacement, add] = again.sent.filter((r) => /PrivilegesRole$/.test(r.path)).map((r) => r.body.Privileges.map((p) => p.PrivilegeId.toLowerCase()));
  assert.ok(!replacement.includes(write), 'what the role was not read to hold is not given with the replacement');
  assert.deepStrictEqual(add, [write]);
});

test('a flow read at the comparison and refused at its grant: the role is replaced and keeps the flow\'s access', async () => {
  const app = await flowRefusing();
  const before = app.held();
  app.giveMore();
  let asked = 0;
  app.state.refuse = (url) => isDefinitionRead(url) && (asked += 1) > 1;
  const again = await app.run();
  assert.strictEqual(app.state.reads, 1);
  assert.deepStrictEqual(await heldAfter(app, again), before);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
});

test('a flow read at the comparison and refused at its grant, its role short of part of the access: what it held stays, and nothing is given', async () => {
  const app = await flowRefusing();
  const write = String(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  const rows = app.org.rowsOf('roleprivilegescollection');
  for (const [id, row] of [...rows]) if (String(row.data.privilegeid).toLowerCase() === write) rows.delete(id);
  const before = app.held();
  app.giveMore();
  let asked = 0;
  app.state.refuse = (url) => isDefinitionRead(url) && (asked += 1) > 1;
  const again = await app.run();
  assert.match(String(again.error && again.error.message), /for persona 'Dispatcher': the definition of process flow 'Ticket Handling' could not be read, and this role does not hold that access already/);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
  assert.deepStrictEqual(app.held(), before);
});

// Gone after the replacement kept it, someone else took it: a flow that can no longer be read does not give it back.
test('access of the flow that the replacement kept and someone took away before the flow\'s own grant is not given back', async () => {
  const app = await flowRefusing();
  const declares = (s) => s.personas[0].jobs.push({ name: 'Correct the process', privileges: [{ entity: 'contoso_ticketprocess', access: ['write'], scope: 'organization' }] });
  const settled = await app.run(declares);
  assert.ok(settled.result && settled.result.ok, String((settled.error || settled.refusal || {}).message));
  const write = String(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  const before = app.held();
  assert.ok(before.includes(`${write}=8`));
  app.giveMore();
  let asked = 0;
  let kept = false;
  app.state.refuse = (url) => {
    if (!isDefinitionRead(url) || (asked += 1) < 2) return false;
    const rows = app.org.rowsOf('roleprivilegescollection');
    for (const [id, row] of [...rows]) if (String(row.data.privilegeid).toLowerCase() === write) { kept = true; rows.delete(id); }
    return true;
  };
  const again = await app.run(declares);
  assert.ok(kept, 'the replacement kept the access');
  assert.match(String(again.error && again.error.message), /for persona 'Dispatcher': the definition of process flow 'Ticket Handling' could not be read, and this role does not hold that access already/);
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
  assert.deepStrictEqual(app.held(), before.filter((p) => p !== `${write}=8`));
});

// The tables' ids are read once when the grants end (engine/build/writer/grant-recreated.js; role-table-recreated.test.js).
// The last read of the flow's grant is what the role holds, the third time in a rebuild (admission, the role's own comparison, the grant): the
// table is made again once that was answered.
const afterFlowGrant = (then) => { let reads = 0; return (url) => { if (/\/roleprivilegescollection\?.*filter=roleid eq/.test(url) && (reads += 1) === 3) then(); return false; }; };
test('a flow\'s own table made again after its access was given: the run is incomplete and names it, and nothing more is sent', async () => {
  const app = await flowRefusing();
  app.state.refuse = afterFlowGrant(() => { app.org.metadata.tables.get('contoso_ticketprocess').MetadataId = '99999999-0000-4000-8000-000000000095'; });
  const again = await app.run();
  assert.match(String(again.error && again.error.message), /Role 'Dispatcher': its access to 'contoso_ticketprocess' is not confirmed: the table 'contoso_ticketprocess' was deleted and made again while this build ran\..*Run the same command again\./);
  assert.deepStrictEqual(privilegeWrites(again), []);
});

// A grant may name the backing table of a flow this build activates, its approval given before the table is there: that table is this build's
// own, made by its activation, so the approval counts for it and for no other of that name.
const BACKING = bpfUniqueName(FLOW.name);
const BACKING_ACCESS = [{ entity: BACKING, access: ['read'], scope: 'organization' }];
const HAND_ROLE = '44444444-4444-4444-4444-444444444444';
const TICKET_KEY = 'grant:role:dispatcher@root/contoso_ticket/read=user';
const namesBacking = (who) => {
  const s = base();
  if (who === 'persona') s.personas = [{ ...PERSONA, jobs: [...PERSONA.jobs, { name: 'Run', privileges: BACKING_ACCESS }] }];
  else s.roleGrants = [{ role: 'PM', privileges: BACKING_ACCESS }];
  return s;
};
const idReads = (run) => run.sent.filter((r) => /^\/EntityDefinitions\(LogicalName='new_tickethandling'\)\?\$select=LogicalName,MetadataId,IsBPFEntity$/.test(r.path)).length;
for (const [what, who, prepare] of [
  ['a new persona role', 'persona', () => {}],
  ['a persona role that is there already', 'persona', async (app) => { const first = await app.apply({ ...base(), businessProcessFlows: [] }, { phases: FLOW_PHASES, emit: () => undefined }); assert.ok(first.result && first.result.ok, String((first.error || first.refusal || {}).message)); }],
  ['a role someone else made', 'grant', () => {}],
  ['a persona role, the flow a draft until now', 'persona', (app) => app.org.seedRow('workflows', { workflowid: FLOW_ID, name: FLOW.name, category: 4, type: 1, businessprocesstype: 0, primaryentity: 'contoso_ticket', statecode: 0, statuscode: 1, createdon: '2020-01-01', uniquename: BACKING })],
]) {
  const authorize = [who === 'persona' ? `grant:role:dispatcher@root/${BACKING}/read=organization` : `grant:role:pm@root/${BACKING}/read=organization`, TICKET_KEY];
  const start = async (options) => {
    const app = flowRoute(options);
    app.org.seedRow('roles', { roleid: HAND_ROLE, name: 'PM', description: null, _businessunitid_value: app.org.IDS.businessUnit, _parentrootroleid_value: HAND_ROLE, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: app.org.IDS.user, _modifiedby_value: app.org.IDS.user });
    await prepare(app);
    return app;
  };
  const holdsRead = (app) => { const id = String(app.org.metadata.tables.get(BACKING).Privileges.find((p) => p.PrivilegeType === 'Read').PrivilegeId).toLowerCase(); return app.org.find('roleprivilegescollection', (r) => r.roleid === (who === 'persona' ? app.roleOf('Dispatcher') : HAND_ROLE) && String(r.privilegeid).toLowerCase() === id).length; };

  test(`access to the backing table of a flow this build activates, approved before it was there, for ${what}: it is given`, async () => {
    const app = await start();
    const run = await app.apply(namesBacking(who), { phases: FLOW_PHASES, emit: () => undefined, authorize });
    assert.ok(run.result && run.result.ok, String((run.error || run.refusal || {}).message));
    assert.strictEqual(holdsRead(app), 1);
    assert.strictEqual(idReads(run), 1, 'its id is read once, right after the activation');
  });

  test(`the same for ${what}, the table another one of that name by the time it is given: nothing is given, and the run stops`, async () => {
    let app;
    let read = false;
    app = await start({ transport: (request) => async (req) => {
      const res = await request(req);
      if (!read && /MetadataId,IsBPFEntity$/.test(decodeURIComponent(req.url))) { read = true; app.org.metadata.tables.get(BACKING).MetadataId = '99999999-0000-4000-8000-000000000093'; }
      return res;
    } });
    const run = await app.apply(namesBacking(who), { phases: FLOW_PHASES, emit: () => undefined, authorize });
    assert.ok(read);
    assert.match(String(run.error && run.error.message), /the table 'new_tickethandling' is not the one this build checked: it was deleted and made again since\. Run the same command again\./);
    assert.strictEqual(holdsRead(app), 0);
  });
}

test('a flow\'s table no grant names is not looked up by its id after the activation', async () => {
  const run = await flowRoute().apply(base({ securityRoles: { personas: ['Dispatcher'] } }), { phases: FLOW_PHASES, emit: () => undefined });
  assert.ok(run.result && run.result.ok, String((run.error || run.refusal || {}).message));
  assert.strictEqual(idReads(run), 0);
});

// A flow whose step the run leaves out is found by its table and name, and what the role holds of its access is kept: its table is looked at
// when the grants end like every other.
for (const [what, authorize, change, writes] of [
  ['unchanged', [], undefined, []],
  ['replaced with a wider set', [WIDER_KEY], WIDER, ['ReplacePrivilegesRole']],
]) {
  test(`a flow found by its name, its role ${what}, its table replaced before the grants end: the run is incomplete, and names the table`, async () => {
    const ids = /\/EntityDefinitions\?\$select=LogicalName,MetadataId&.*'contoso_ticketprocess'/;
    const healthy = await flowRefusing();
    const well = await healthy.run(change, { ...NO_FLOWS, authorize });
    await heldAfter(healthy, well);
    assert.strictEqual(well.sent.filter((r) => ids.test(r.path)).length, 1);
    const app = await flowRefusing();
    const table = app.org.metadata.tables.get('contoso_ticketprocess');
    let replaced = false;
    app.state.sent = (req) => {
      if (replaced || !/\/EntityDefinitions\?\$select=LogicalName,MetadataId&/.test(decodeURIComponent(req.url))) return undefined;
      replaced = true;
      const gone = new Set(table.Privileges.map((p) => String(p.PrivilegeId).toLowerCase()));
      table.MetadataId = '99999999-0000-4000-8000-000000000094';
      table.Privileges = table.Privileges.map((p, i) => ({ ...p, PrivilegeId: `99999999-0000-4000-8000-0000000002${10 + i}` }));
      for (const [id, row] of [...app.org.rowsOf('roleprivilegescollection')]) if (gone.has(String(row.data.privilegeid).toLowerCase())) app.org.rowsOf('roleprivilegescollection').delete(id);
      return undefined;
    };
    const again = await app.run(change, { ...NO_FLOWS, authorize });
    assert.ok(replaced);
    assert.match(String(again.error && again.error.message), /Role 'Dispatcher': its access to 'contoso_ticketprocess' is not confirmed: the table 'contoso_ticketprocess' was deleted and made again while this build ran\..*Run the same command again\./);
    assert.deepStrictEqual(privilegeWrites(again), writes);
  });
}

test('a role that lacks part of the flow\'s access, with the definition refused, is given nothing', async () => {
  const app = await flowRefusing();
  const drop = String(app.org.metadata.tables.get('contoso_ticketprocess').Privileges.find((p) => p.PrivilegeType === 'Write').PrivilegeId).toLowerCase();
  const rows = app.org.rowsOf('roleprivilegescollection');
  for (const [id, row] of [...rows]) if (String(row.data.privilegeid).toLowerCase() === drop) rows.delete(id);
  const before = app.held();
  app.state.refuse = isDefinitionRead;
  const again = await app.run();
  assert.match(String(again.error && again.error.message), /for persona 'Dispatcher': the definition of process flow 'Ticket Handling' could not be read, and this role does not hold that access already/);
  assert.deepStrictEqual(privilegeWrites(again), []);
  assert.deepStrictEqual(app.held(), before);
});

// The build is run again whole when the service was unavailable for a moment. The table its first run read the flow back with holds for the
// second run too: another one is not granted on, though by itself the second run would have found nothing wrong with it.
test('a flow that reads back with another table once the build is run again: nothing is granted on the second, and the run says so', async () => {
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const OTHER = 'contoso_otherprocess';
  const { org } = flowRoute();
  seedFlow(org, 'contoso_ticketprocess');
  org.seedProcessFlowTable(OTHER);
  const state = { armed: false, flowRead: false, attempts: 0 };
  const request = async (req) => {
    const url = decodeURIComponent(req.url);
    const flowRead = req.method === 'GET' && /\/workflows\?/.test(url) && /filter=workflowid eq/.test(url) && /businessprocesstype/.test(url);
    // Once the first run has read the flow's table for its first persona, the SDK's look for the second one's role gets no answer until the next run starts.
    if (state.armed && state.flowRead && !state.attempts && req.method === 'GET' && /\/roles\?.*name eq 'Planner'/.test(url)) return { statusCode: 503, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'Service unavailable' } }) };
    const res = await org.request(req);
    if (state.armed && req.method === 'GET' && /EntityDefinitions\(LogicalName='contoso_ticketprocess'\)\?.*Privileges,IsBPFEntity/.test(url)) state.flowRead = true;
    if (!flowRead || !state.attempts) return res;
    const body = JSON.parse(res.body);
    return { ...res, body: JSON.stringify({ ...body, value: body.value.map((row) => ({ ...row, uniquename: OTHER })) }) };
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('flow-again-'), { observer: { attempt: () => { state.attempts += 1; } } });
  const build = async () => { try { return (await harness.build({ ...base({ securityRoles: { personas: ['Dispatcher'] } }), personas: [PERSONA, { ...PERSONA, persona: 'Planner' }], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] } }, { publish: false, sampleData: false, verify: false })).result; } catch (error) { return { ok: false, error }; } };
  const first = await build();
  assert.ok(first.ok, String(first.error || first.message));
  state.armed = true;
  const again = await build();
  assert.ok(state.attempts > 0, 'the build was run again');
  assert.strictEqual(again.ok, false, 'the run must not finish as if the flow were granted');
  assert.match(String((again.error && again.error.message) || again.error || again.message), /Access to the backing table of flow 'Ticket Handling' for persona 'Dispatcher' was not granted|backing table of flow 'Ticket Handling'/);
  const other = new Set(org.metadata.tables.get(OTHER).Privileges.map((p) => String(p.PrivilegeId).toLowerCase()));
  assert.deepStrictEqual(org.find('roleprivilegescollection', (r) => other.has(String(r.privilegeid).toLowerCase())), []);
});

// The same second run, its flow's definition refused: what the first run read of the flow may show that a role holds the access, and nothing
// more. Access taken away between the two runs is not given back on the strength of it.
for (const [what, taken] of [['taken away in between', true], ['still held', false]]) {
  test(`a flow whose definition is refused once the build is run again, its access ${what}: ${taken ? 'nothing is given, and the run says so' : 'the run ends well and sends nothing'}`, async () => {
    const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
    const { makeTempDir } = require('../helpers/temp-dirs.js');
    const { org } = flowRoute();
    seedFlow(org, 'contoso_ticketprocess');
    const state = { armed: false, flowRead: false, attempts: 0, refused: 0, writes: [] };
    const answer = (statusCode, code, message) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message } }) });
    const request = async (req) => {
      const url = decodeURIComponent(req.url);
      if (state.armed && req.method === 'POST' && /PrivilegesRole$/.test(url)) state.writes.push(url.replace(/^.*\./, ''));
      if (state.armed && state.flowRead && !state.attempts && req.method === 'GET' && /\/roles\?.*name eq 'Planner'/.test(url)) return answer(503, '0x80040216', 'Service unavailable');
      if (state.attempts && req.method === 'GET' && isDefinitionRead(url)) { state.refused += 1; return answer(403, '0x80040220', 'no read access'); }
      const res = await org.request(req);
      if (state.armed && req.method === 'GET' && isTableRead(url) && /MetadataId/.test(url)) state.flowRead = true;
      return res;
    };
    const flowIds = () => new Set(org.metadata.tables.get('contoso_ticketprocess').Privileges.map((p) => String(p.PrivilegeId).toLowerCase()));
    const flowRows = () => { const [role] = org.find('roles', (r) => r.name === 'Dispatcher'); return [...org.rowsOf('roleprivilegescollection')].filter(([, row]) => row.data.roleid === role.roleid && flowIds().has(String(row.data.privilegeid).toLowerCase())); };
    const attempt = () => { state.attempts += 1; if (taken) for (const [id] of flowRows()) org.rowsOf('roleprivilegescollection').delete(id); };
    const harness = createLifecycleHarness({ ...org, request }, makeTempDir('flow-refused-'), { observer: { attempt } });
    const spec = { ...base({ securityRoles: { personas: ['Dispatcher'] } }), personas: [PERSONA, { ...PERSONA, persona: 'Planner' }], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] } };
    const build = async () => { try { return (await harness.build(spec, { publish: false, sampleData: false, verify: false })).result; } catch (error) { return { ok: false, error }; } };
    const first = await build();
    assert.ok(first.ok, String(first.error || first.message));
    state.armed = true;
    const again = await build();
    assert.ok(state.attempts > 0, 'the build was run again');
    assert.ok(state.refused >= 2, 'the definition was asked for at the comparison and at the grant');
    assert.deepStrictEqual(state.writes, []);
    assert.strictEqual(flowRows().length, taken ? 0 : 4);
    assert.strictEqual(again.ok, !taken, String((again.error && again.error.message) || again.error || again.message));
    if (taken) assert.match(String((again.error && again.error.message) || again.error || again.message), /for persona 'Dispatcher': the definition of process flow 'Ticket Handling' could not be read, and this role does not hold that access already/);
  });
}

test('a persona no longer given the flow loses its access, as before', async () => {
  const app = await flowBuilt();
  const again = await app.run(base());
  assert.ok(again.result && again.result.ok, String((again.error || again.refusal || {}).message));
  assert.deepStrictEqual(privilegeWrites(again), ['ReplacePrivilegesRole']);
});

// --- the flow is shown to be that flow's definition, and its table that flow's backing table, before anything is granted on it ------

// The fake's answers changed on their way back once the security phase has begun (its first persona privilege replacement): `workflow`
// rewrites the flow's row as the grant boundary reads it back by id, `table` runs once the SDK has read the backing table's privileges.
function securityTimeRoute({ workflow, table } = {}) {
  let security = false;
  const fired = { workflow: 0, table: 0 };
  let route;
  route = flowRoute({ transport: (request) => async (req) => {
    const url = decodeURIComponent(req.url);
    if (req.method === 'POST' && /ReplacePrivilegesRole$/.test(new URL(req.url).pathname)) security = true;
    const res = await request(req);
    if (security && workflow && req.method === 'GET' && /\/workflows\?/.test(url) && /\$filter=workflowid eq/.test(url)) {
      const body = JSON.parse(res.body);
      fired.workflow += 1;
      return { ...res, body: JSON.stringify({ ...body, value: body.value.map((row) => ({ ...row, ...workflow })) }) };
    }
    if (security && table && req.method === 'GET' && /EntityDefinitions\(LogicalName='contoso_ticketprocess'\)/.test(url)) { fired.table += 1; table(route.org.metadata.tables.get('contoso_ticketprocess')); }
    return res;
  } });
  seedFlow(route.org, 'contoso_ticketprocess');
  return Object.assign(route, { fired });
}
const flowWithheldRun = async (route) => {
  const run = await route.apply(base({ securityRoles: { personas: ['Dispatcher'] } }), { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
  assert.ok(run.error, 'the run must not finish as if the flow were granted');
  assert.match(run.error.message, /backing table of flow 'Ticket Handling'/);
  assert.deepStrictEqual(run.sent.filter((r) => r.method === 'POST' && /AddPrivilegesRole$/.test(r.path)).map((r) => r.path), [], 'no grant on the flow table was sent');
  return run;
};

for (const [what, workflow] of [
  ['an activated copy (type 2), not the definition', { type: 2 }],
  ['a task flow (businessprocesstype 1)', { businessprocesstype: 1 }],
  ['a process that is not a business process flow (category 0)', { category: 0 }],
  ['a flow on another table (primaryentity account)', { primaryentity: 'account' }],
]) {
  test(`a flow whose id reads back as ${what} is granted nothing on its table, and the run says so`, async () => {
    const route = securityTimeRoute({ workflow });
    await flowWithheldRun(route);
    assert.ok(route.fired.workflow > 0, 'the flow was read back by its id during security');
  });
}

test('a flow whose stored backing table is not a process-flow table at the grant is granted nothing on it', async () => {
  const route = securityTimeRoute();
  route.org.metadata.tables.get('contoso_ticketprocess').IsBPFEntity = false;
  await flowWithheldRun(route);
});

test('a flow\'s backing table replaced by an ordinary table between the SDK\'s compile and the grant is granted nothing', async () => {
  const route = securityTimeRoute({ table: (t) => { t.MetadataId = '99999999-0000-4000-8000-000000000098'; t.IsBPFEntity = false; } });
  await flowWithheldRun(route);
  assert.ok(route.fired.table > 0, 'the backing table was replaced after the SDK read it');
});

// A definition field the row leaves out, or answers as null or empty, is not shown to be the definition's value: no number is read
// into it, and the flow's table is granted nothing.
for (const [what, workflow] of [
  ['no businessprocesstype', { businessprocesstype: undefined }],
  ['businessprocesstype null', { businessprocesstype: null }],
  ['no category', { category: undefined }],
  ['type as an empty string', { type: '' }],
]) {
  test(`a flow whose id reads back with ${what} is granted nothing on its table`, async () => {
    const route = securityTimeRoute({ workflow });
    await flowWithheldRun(route);
    assert.ok(route.fired.workflow > 0, 'the flow was read back by its id during security');
  });
}

test('a flow\'s backing table replaced by another process-flow table after the build read it back: the grant is withheld unsent', async () => {
  // The flag stays true: only the table's identity (its MetadataId) shows that it is not the one the build read back.
  const route = securityTimeRoute({ table: (t) => { t.MetadataId = '99999999-0000-4000-8000-000000000097'; } });
  await flowWithheldRun(route);
  assert.ok(route.fired.table > 0, 'the backing table was replaced during security');
  assert.equal(route.org.metadata.tables.get('contoso_ticketprocess').IsBPFEntity, true);
});

// The flow grant the security phase hands its call is matched against the one the build froze for that flow when it read its backing
// table back by the flow's id (its four accesses at organization depth on that table): the privileges sent are derived from that frozen
// record, never from what the phase passes. Here only the OUTGOING request changes: the boundary is wrapped, and the request objects the
// phase builds for this one call (the same objects it then hands the SDK to send) get a fifth access. The shared canonical list is left
// alone (it cannot be changed: it is frozen where it is defined, which the last two assertions pin). The call is refused before anything
// is sent.
test('a flow grant whose outgoing accesses differ from the four the build froze for that flow is refused unsent', async () => {
  const contract = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
  assert.strictEqual(contract.BPF_ROLE_ACCESS, BPF_ROLE_ACCESS, 'the security phase reads the same list');
  const boundaries = require('../../../../../../plugins/model-apps/engine/build/writer/grant-boundary.js');
  const original = boundaries.createGrantBoundary;
  let handed = 0;
  // security.js reads `createGrantBoundary` from this module when it builds the boundary, so the wrapper is the one the phase calls.
  boundaries.createGrantBoundary = (...args) => {
    const boundary = original(...args);
    return {
      ...boundary,
      flowCall: (call) => {
        handed += 1;
        // Each request object is the phase's own, built for this call; replacing its `access` (never pushing onto the shared list)
        // changes what this one call would send.
        for (const r of call.requests || []) r.access = [...r.access, 'append'];
        return boundary.flowCall(call);
      },
    };
  };
  try {
    const route = flowRoute();
    const run = await route.apply(base({ securityRoles: { personas: ['Dispatcher'] } }), { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
    assert.ok(handed > 0, 'the security phase called the wrapped boundary');
    assert.deepStrictEqual(run.sent.filter((r) => r.method === 'POST' && /AddPrivilegesRole$/.test(r.path)).map((r) => r.body), [], 'no grant on the flow table was sent');
    assert.ok(run.error, 'the run must not finish as if the flow were granted');
    const flow = (run.error.withheld || []).find((w) => w.call === 'flow');
    assert.ok(flow, JSON.stringify(run.error.withheld));
    assert.deepStrictEqual([flow.name, flow.persona, flow.kind], ['Ticket Handling', 'Dispatcher', 'blocked']);
  } finally {
    boundaries.createGrantBoundary = original;
  }
  assert.deepStrictEqual([...BPF_ROLE_ACCESS], ['create', 'read', 'write', 'delete']);
  assert.throws(() => BPF_ROLE_ACCESS.push('append'), TypeError, 'the canonical flow accesses cannot be changed after they are defined');
});

// The record a run halts with is one per persona the flow names, each naming its persona and its flow, so a caller reads which
// persona's access to the flow's table was not granted without parsing the words.
test('a flow whose table cannot be read back is withheld once for each persona it names, each record naming its persona', async () => {
  const route = securityTimeRoute({ workflow: { type: 2 } });
  const spec = base({ securityRoles: { personas: ['Dispatcher', 'Supervisor'] } });
  spec.personas = [PERSONA, { persona: 'Supervisor', jobs: [{ name: 'Oversee', privileges: [{ entity: 'contoso_ticket', access: ['read'] }] }] }];
  const run = await route.apply(spec, { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
  assert.ok(run.error, 'the run must not finish as if the flow were granted');
  const flows = (run.error.withheld || []).filter((w) => w.call === 'flow');
  assert.deepEqual(flows.map((w) => [w.name, w.persona, w.kind]), [['Ticket Handling', 'Dispatcher', 'blocked'], ['Ticket Handling', 'Supervisor', 'blocked']], JSON.stringify(run.error.withheld));
  for (const w of flows) assert.ok(String(run.error.message).includes(`Access to the backing table of flow 'Ticket Handling' for persona '${w.persona}' was not granted`), run.error.message);
  assert.deepStrictEqual(run.sent.filter((r) => r.method === 'POST' && /AddPrivilegesRole$/.test(r.path)), [], 'no grant on the flow table was sent');
});

// Each persona's grant on a flow's table is one call, made once: a flow and a persona are told apart as the pair they are, whatever
// characters their names hold. Here flow 'Ticket|handling' for persona 'Dispatcher' and flow 'Ticket' for persona 'Handling|Dispatcher'
// are two pairs whose names, joined with '|' (a persona's name in lower case), would read the same; both grants are sent, each exactly once.
test('two flow / persona pairs whose names would join to the same text are each granted once', async () => {
  const s = base();
  s.personas = [PERSONA, { persona: 'Handling|Dispatcher', jobs: [{ name: 'Handle', privileges: [{ entity: 'contoso_ticket', access: ['read'] }] }] }];
  s.businessProcessFlows = [
    { ...FLOW, name: 'Ticket|handling', securityRoles: { personas: ['Dispatcher'] } },
    { ...FLOW, name: 'Ticket', securityRoles: { personas: ['Handling|Dispatcher'] } },
  ];
  assert.deepStrictEqual(validateAppSpec(s, { profile: 'deploy' }).errors || [], [], 'the spec gate accepts both pairs');
  const route = flowRoute();
  const run = await route.apply(s, { phases: FLOW_PHASES, emit: () => undefined, warn: () => undefined });
  assert.ok(run.result, String(run.error || (run.refusal && run.refusal.message)));
  assert.strictEqual(run.result.ok, true, JSON.stringify(run.error && run.error.withheld));
  const sent = route.calls.addEntityPrivilegesToRole.map((c) => [c.roleId, c.privileges.map((p) => p.entity).join()]);
  assert.deepStrictEqual(sent.sort(), [
    [route.roleOf('Dispatcher'), bpfUniqueName('Ticket|handling')],
    [route.roleOf('Handling|Dispatcher'), bpfUniqueName('Ticket')],
  ].sort(), JSON.stringify(sent));
  assert.deepStrictEqual(Object.keys(run.result.created.bpfRoleGrants).sort(), ['Ticket', 'Ticket|handling']);
});

test('a flow whose persona\'s role call was withheld is said withheld with the keys that persona\'s call carried, and is not reported as granted', async () => {
  const s = base({ securityRoles: { personas: ['Dispatcher'] } });
  const unavailable = { statusCode: 503, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'Service unavailable' } }) };
  const route = flowRoute({ transport: (request) => async (req) => (req.method === 'POST' && /ReplacePrivilegesRole$/.test(new URL(req.url).pathname) ? unavailable : request(req)) });
  const events = [];
  const run = await route.apply(s, { phases: FLOW_PHASES, emit: (e) => events.push(e), warn: () => {} });
  const halt = run.error || (run.result && !run.result.ok ? run.result : undefined);
  assert.ok(halt, 'the run does not succeed');
  const flow = (halt.withheld || []).find((w) => w.call === 'flow');
  assert.ok(flow, JSON.stringify(halt.withheld));
  assert.equal(flow.name, 'Ticket Handling');
  assert.equal(flow.persona, 'Dispatcher');
  assert.deepEqual([...flow.keys], ['grant:role:dispatcher@root/contoso_ticket/read=user']);
  assert.match(String(halt.message), /flow 'Ticket Handling' for persona 'Dispatcher' was not granted/);
  assert.ok(String(halt.message).includes('  grant:role:dispatcher@root/contoso_ticket/read=user'), String(halt.message));
  assert.equal(route.calls.addEntityPrivilegesToRole.length, 0, 'no grant is sent on the flow table');
  const step = events.find((e) => e.status !== 'start' && /flow roles for Ticket Handling/.test(e.label || ''));
  assert.ok(step, 'the flow step ended');
  assert.equal(step.status, 'withheld');
});
