'use strict'; // @test area=teardown layer=unit kind=behaviour
// Thin wiring test for teardown-model-app.js: the validation gate, dry-run purity, that apply
// threads through to the teardown engine, and the phase-grouped [n/total] log + summary. The
// engine's per-kind behavior is covered exhaustively in sdk-teardown.test.js.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { teardownModelApp: engineTeardownModelApp, cliEmit } = require(path.join(PLUGIN_ROOT, 'scripts', 'teardown-model-app.js'));
const { answeringPreflight } = require('../helpers/teardown-preflight-answers.js');
const teardownModelApp = (spec, opts, deps) => answeringPreflight(engineTeardownModelApp)(spec, { env: 'https://contoso.crm.dynamics.com', ...opts }, deps);
const { validateFlagsFromParsed } = require('../helpers/fake-auth.js');
const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));

const desk = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));

// An SDK that reports every artifact as present (one id each) so apply performs deletes.
// Stateful for tables so the table delete flow simulates the SDK cosmetic-404 (deleteTable
// throws 404 even on success).
function presentSdk() {
  const calls = [];
  const deletedTables = new Set();
  const deletedRelationships = new Set();
  const resolveArtifact = async (kind, identity) => {
    calls.push({ method: 'resolveArtifact', kind, identity });
    if (kind === 'app') return [{ id: '00000000-0000-4000-8000-0000000000a1', name: 'App', appModuleIdUnique: 'unique-id1' }];
    if (kind === 'dashboard') return [{ id: 'id2', name: 'Dash' }];
    if (kind === 'form') return [{ id: 'id-form', name: 'Form' }];
    if (kind === 'chart') return [{ id: 'id-chart', name: 'Chart' }];
    if (kind === 'view') return [{ id: 'id-view', name: 'View' }];
    if (kind === 'command') return [{ id: identity.entity, entity: identity.entity }];
    if (kind === 'webResource') return [{ id: 'id4', name: 'wr' }];
    if (kind === 'solution') return [{ id: 'id5', name: 'Sol' }];
    return [];
  };
  const deleteAppCascade = async (appModuleId, appModuleIdUnique) => {
    calls.push({ method: 'deleteAppCascade', appModuleId, appModuleIdUnique });
  };
  const deleteRemoteArtifact = async (type, id) => {
    calls.push({ method: 'deleteRemoteArtifact', type, id });
  };
  const deleteRelationship = async (schemaName) => {
    calls.push({ method: 'deleteRelationship', schemaName });
    deletedRelationships.add(schemaName);
  };
  const deleteWebResource = async (id) => {
    calls.push({ method: 'deleteWebResource', id });
  };
  const deleteTable = async (logical) => {
    calls.push({ method: 'deleteTable', logical });
    deletedTables.add(logical);
    // SDK deleteTable throws not-found even on success
    const err = new Error('Could not find an entity with specified id');
    err.statusCode = 404;
    throw err;
  };
  const deleteSolution = async (id) => {
    calls.push({ method: 'deleteSolution', id });
  };
  // Form resolution now runs through resolveExistingFormId → queryRecords('systemform') (type-scoped),
  // replacing the old resolveArtifact('form'). Mirror the old single-form behavior: any form name/id
  // lookup resolves to 'id-form'.
  const queryRecords = async (entitySet, opts) => {
    calls.push({ method: 'queryRecords', entitySet });
    const filter = (opts && opts.filter) || '';
    if (entitySet === 'systemform') {
      if (/formid eq /.test(filter)) return [{ formid: 'id-form', objecttypecode: 'new_x', type: 2, name: 'Form' }];
      if (/name eq '/.test(filter)) return [{ formid: 'id-form' }];
    }
    return [];
  };
  return { resolveArtifact, queryRecords, deleteAppCascade, deleteRemoteArtifact, deleteRelationship, deleteWebResource, deleteTable, deleteSolution, calls };
}

const logCapture = () => { const logs = []; return { log: (m) => logs.push(m), logs }; };

test('rejects an invalid spec before any teardown', async () => {
  const sdk = presentSdk();
  const r = await teardownModelApp({ entities: [] }, { apply: true }, { sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.length);
  assert.strictEqual(sdk.calls.length, 0, 'no SDK calls on a bad spec');
});

test('dry-run returns the plan with read-only page discovery', async () => {
  const reads = [];
  const sdk = { queryRecords: async (entity) => { reads.push(entity); return []; } };
  const r = await teardownModelApp(desk, { apply: false }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.dryRun, true);
  assert.ok(r.plan.some((p) => /app module/.test(p)));
  assert.ok(r.plan.some((p) => /^table /.test(p)));
  assert.ok(r.plan.some((p) => /^solution /.test(p)));
  assert.deepStrictEqual(reads, ['webresource']);
});

test('apply without --allow-destructive halts before any delete (fail-closed)', async () => {
  const sdk = presentSdk();
  const cap = logCapture();
  const r = await teardownModelApp(desk, { apply: true }, { sdk, log: cap.log });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /allow-destructive/.test(e)));
  assert.strictEqual(sdk.calls.length, 0, 'no SDK calls — halted before touching anything');
  assert.ok(cap.logs.some((l) => /refusing to delete/.test(l)), 'a clear refusal is printed');
});

test('apply --allow-destructive performs the deletes', async () => {
  const sdk = presentSdk();
  const r = await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.ok(sdk.calls.some((c) => c.method === 'deleteAppCascade'), 'app deleted');
});

// A key a form's `fieldOptions` entry does not take is refused by the build and the lint, but a release before that check
// accepted it and built the form without the option. Teardown reads the spec under the structural profile, where that finding
// is a warning, so an app built from such a spec is still torn down, behind the same authorization as any other.
const FIELD_OPTION_TYPO = "form 'Ticket' (table new_ticket): unknown key 'readOnlyy' on fieldOptions['new_priority'] — did you mean 'readOnly'? (allowed: readOnly, hidden, after, colspan, rowspan)";
function deskWithFieldOptionTypo() {
  const spec = JSON.parse(JSON.stringify(desk));
  spec.forms.find((f) => f.entity === 'new_ticket').fieldOptions = { new_priority: { readOnlyy: true } };
  return spec;
}

test('a spec whose fieldOptions entry carries a key it does not take is still torn down: the dry run lists the same plan', async () => {
  const structural = validateAppSpec(deskWithFieldOptionTypo(), { profile: 'structural' });
  assert.deepStrictEqual([structural.ok, structural.errors, structural.warnings], [true, [], [FIELD_OPTION_TYPO]], 'the finding is a warning there');
  const reads = [];
  const r = await teardownModelApp(deskWithFieldOptionTypo(), { apply: false }, { sdk: { queryRecords: async (entity) => { reads.push(entity); return []; } } });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.strictEqual(r.dryRun, true);
  const plain = await teardownModelApp(desk, { apply: false }, { sdk: { queryRecords: async () => [] } });
  assert.deepStrictEqual(r.plan, plain.plan, 'the plan of the same spec without the key');
  assert.deepStrictEqual(reads, ['webresource']);
});

test('such a spec still needs --allow-destructive to be torn down, and with it the deletes run', async () => {
  const held = presentSdk();
  const refused = await teardownModelApp(deskWithFieldOptionTypo(), { apply: true }, { sdk: held });
  assert.strictEqual(refused.ok, false);
  assert.ok(refused.errors.some((e) => /requires --allow-destructive/.test(e)), JSON.stringify(refused.errors));
  assert.ok(!refused.errors.some((e) => /unknown key/.test(e)), JSON.stringify(refused.errors));
  assert.strictEqual(held.calls.length, 0, 'nothing was touched');
  const sdk = presentSdk();
  const r = await teardownModelApp(deskWithFieldOptionTypo(), { apply: true, allowDestructive: true }, { sdk });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.ok(sdk.calls.some((c) => c.method === 'deleteAppCascade'), 'app deleted');
});

test('such a spec is still refused before any teardown for any other problem, and the fieldOptions key is no part of the refusal', async () => {
  const spec = deskWithFieldOptionTypo();
  spec.forms.push({ entity: 'new_missing', name: 'Ghost' });
  const sdk = presentSdk();
  const r = await teardownModelApp(spec, { apply: true, allowDestructive: true }, { sdk });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.errors, ["form references unknown entity 'new_missing'"]);
  assert.strictEqual(sdk.calls.length, 0, 'no SDK calls on a bad spec');
});

// A key a view or one of its filters does not take is refused by the build and the lint the same way (#827), and an earlier release accepted
// and ignored it: under the structural profile it is a warning, so an app built from such a spec is still torn down, behind the same authorization.
const VIEW_KEY_TYPO = "view 'Active Tickets': unknown key 'filter' — did you mean 'filters'?; the build does not read it, so it is refused rather than built without it (allowed: entity, name, description, columns, sort, filters, activeOnly, reconcile, key, viewId, linkEntities)";

test('a spec whose view carries a key it does not take is still torn down: the dry run lists the same plan, and apply deletes', async () => {
  const spec = JSON.parse(JSON.stringify(desk));
  spec.views.find((v) => v.name === 'Active Tickets').filter = [{ attr: 'new_status', op: 'eq', value: 1 }];
  const structural = validateAppSpec(spec, { profile: 'structural' });
  assert.deepStrictEqual([structural.ok, structural.errors, structural.warnings], [true, [], [VIEW_KEY_TYPO]], 'the finding is a warning there');
  const r = await teardownModelApp(spec, { apply: false }, { sdk: { queryRecords: async () => [] } });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  const plain = await teardownModelApp(desk, { apply: false }, { sdk: { queryRecords: async () => [] } });
  assert.deepStrictEqual(r.plan, plain.plan, 'the plan of the same spec without the key');
  const sdk = presentSdk();
  const applied = await teardownModelApp(spec, { apply: true, allowDestructive: true }, { sdk });
  assert.strictEqual(applied.ok, true, JSON.stringify(applied.errors));
  assert.ok(sdk.calls.some((c) => c.method === 'deleteAppCascade'), 'app deleted');
});

// A key a table's `primaryAttribute` does not take is refused the same way, and an earlier release accepted and ignored it just the
// same: under the structural profile it is a warning, so such an app is still torn down, behind the same authorization.
const PRIMARY_ATTRIBUTE_TYPO = "entity new_ticket: unknown key 'maxlength' on primaryAttribute — did you mean 'maxLength'? (allowed: schemaName, displayName, autoNumberFormat, required, maxLength)";
function deskWithPrimaryAttributeTypo() {
  const spec = JSON.parse(JSON.stringify(desk));
  spec.entities.find((e) => e.schemaName === 'new_ticket').primaryAttribute.maxlength = 200;
  return spec;
}

test('a spec whose primaryAttribute carries a key it does not take is still torn down: the dry run lists the same plan, and apply deletes', async () => {
  const structural = validateAppSpec(deskWithPrimaryAttributeTypo(), { profile: 'structural' });
  assert.deepStrictEqual([structural.ok, structural.errors, structural.warnings], [true, [], [PRIMARY_ATTRIBUTE_TYPO]], 'the finding is a warning there');
  const r = await teardownModelApp(deskWithPrimaryAttributeTypo(), { apply: false }, { sdk: { queryRecords: async () => [] } });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  const plain = await teardownModelApp(desk, { apply: false }, { sdk: { queryRecords: async () => [] } });
  assert.deepStrictEqual(r.plan, plain.plan, 'the plan of the same spec without the key');
  const sdk = presentSdk();
  const applied = await teardownModelApp(deskWithPrimaryAttributeTypo(), { apply: true, allowDestructive: true }, { sdk });
  assert.strictEqual(applied.ok, true, JSON.stringify(applied.errors));
  assert.ok(sdk.calls.some((c) => c.method === 'deleteAppCascade'), 'app deleted');
});

// REVERSED by #587 item 5, deliberately. This test used to assert that teardown CONTINUES after a
// failed app delete ("later steps still run after the app refusal"), on a best-effort rationale:
// one failure should not strand the rest. Deep lifecycle testing showed that is the wrong rule for
// THIS step specifically — the app module is the dependency ROOT, and tables/forms/views/charts are
// its components. Continuing strips a LIVE app of everything it renders and leaves it broken in the
// environment, which is strictly worse than stopping and leaving a consistent app to retry against.
//
// Continue-on-error still applies to every step after the root is gone, and to the case where the
// app row WAS deleted and only a cascade cleanup step failed (see the `success:false` test below,
// which still expects later steps to run).
test('deleteAppCascade rejection is reported as a failed app step and dependent teardown STOPS', async () => {
  const sdk = presentSdk();
  sdk.deleteAppCascade = async (appModuleId, appModuleIdUnique) => {
    sdk.calls.push({ method: 'deleteAppCascade', appModuleId, appModuleIdUnique });
    throw new Error('delete not confirmed: generative page is shared by another app');
  };
  const cap = logCapture();

  const r = await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk, log: cap.log });

  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => e.step === 'app module "Support Desk"' && /delete not confirmed/.test(e.message)));
  assert.ok(cap.logs.some((l) => /✗ app module "Support Desk" — delete not confirmed/.test(l)));
  assert.ok(!sdk.calls.some((c) => c.method === 'deleteSolution'),
    'the app was not deleted, so nothing that depends on it may be torn down');
  assert.ok(!sdk.calls.some((c) => /^delete/.test(c.method) && c.method !== 'deleteAppCascade'),
    'no dependent delete of any kind may run');
  assert.ok(cap.logs.some((l) => /teardown finished with errors/.test(l)), 'the summary stays visibly non-clean');
});

// After an app-delete abort the summary read "0 deleted, 8 not found, 1 failed" — eight steps never even
// QUERIED, reported as a fact about the environment. Likewise a step left in place on purpose (an
// `existing: true` table, a system table) is not "not found". Each skip is counted as what it is, and the
// counts must agree with the per-step lines the operator just read.
test('the teardown summary counts not-found, kept and not-attempted steps apart', async () => {
  const tally = (logs) => {
    const steps = logs.filter((l) => /^\s+\[\d+\/\d+\] ⊘ /.test(l));
    return {
      notFound: steps.filter((l) => /\(not found\)$/.test(l)).length,
      notAttempted: steps.filter((l) => /\(not attempted — /.test(l)).length,
      kept: steps.filter((l) => !/\(not found\)$/.test(l) && !/\(not attempted — /.test(l)).length,
    };
  };
  const summaryOf = (logs) => logs.find((l) => /teardown (complete|finished with errors) — /.test(l)) || '';

  const aborted = presentSdk();
  aborted.deleteAppCascade = async () => { throw new Error('delete not confirmed'); };
  const a = logCapture();
  await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk: aborted, log: a.log });
  const at = tally(a.logs);
  assert.ok(at.notAttempted > 0 && at.notFound === 0, JSON.stringify(at));
  assert.match(summaryOf(a.logs), new RegExp(`0 deleted, 0 not found, 1 failed, ${at.notAttempted} not attempted \\(`), summaryOf(a.logs));

  const retained = JSON.parse(JSON.stringify(desk));
  for (const e of retained.entities) e.existing = true;
  const k = logCapture();
  await teardownModelApp(retained, { apply: true, allowDestructive: true }, { sdk: presentSdk(), log: k.log });
  const kt = tally(k.logs);
  assert.ok(kt.kept >= retained.entities.length, JSON.stringify(kt));
  assert.match(summaryOf(k.logs), new RegExp(`, ${kt.notFound} not found, 0 failed, ${kt.kept} kept \\(`), summaryOf(k.logs));
  assert.doesNotMatch(summaryOf(k.logs), /not attempted/, 'nothing was abandoned, so the clause is omitted');
});

test('deleteAppCascade resolved success:false reports orphaned generative-page children', async () => {
  const sdk = presentSdk();
  sdk.deleteAppCascade = async (appModuleId, appModuleIdUnique) => {
    sdk.calls.push({ method: 'deleteAppCascade', appModuleId, appModuleIdUnique });
    return {
      success: false,
      deleted: [{ type: 'app', id: appModuleId }],
      failures: [
        { operation: 'delete', type: 'genPageFile', id: 'file-1', error: new Error('file remained') },
        { operation: 'delete', type: 'genPage', id: 'page-1', error: new Error('page remained') },
      ],
    };
  };
  const cap = logCapture();

  const r = await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk, log: cap.log });
  const message = r.errors.map((e) => e.message).join('\n');

  assert.strictEqual(r.ok, false);
  assert.match(message, /app "App" deleted, but 2 cascade cleanup step\(s\) failed \(orphaned rows remain\)/);
  assert.match(message, /delete genPageFile file-1: file remained/);
  assert.match(message, /delete genPage page-1: page remained/);
  assert.doesNotMatch(message, /sitemap/i, 'the app sitemap is no longer reported as a separate cascade target');
  assert.ok(cap.logs.some((l) => /✗ app module "Support Desk"/.test(l) && /orphaned rows remain/.test(l)));
});

test('apply threads through to the engine (deletes issued) and returns ok', async () => {
  const sdk = presentSdk();
  const r = await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.ok(sdk.calls.some((c) => c.method === 'deleteAppCascade'), 'app deleted via deleteAppCascade');
  assert.ok(sdk.calls.some((c) => c.method === 'deleteTable'));
  assert.ok(sdk.calls.some((c) => c.method === 'deleteSolution'));
});

test('apply emits status-marked [n/total] lines under phase headers + a summary', async () => {
  const sdk = presentSdk();
  const cap = logCapture();
  await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk, log: cap.log });
  const lines = cap.logs.filter((l) => /\[\d+\/\d+\]/.test(l));
  assert.ok(lines.length >= 4);
  const totals = new Set(lines.map((l) => Number(l.match(/\[\d+\/(\d+)\]/)[1])));
  assert.strictEqual(totals.size, 1, 'one consistent total');
  assert.ok(cap.logs.some((l) => /▶ /.test(l)), 'phases grouped under ▶ headers');
  assert.ok(cap.logs.some((l) => /✓/.test(l)), 'deleted steps marked ✓');
  assert.ok(cap.logs.some((l) => /teardown complete — \d+ deleted/.test(l)), 'a closing summary is printed');
});

test('dry-run lists the plan with a ▢ marker and no summary', async () => {
  const throwing = { queryRecords: () => { throw new Error('no SDK'); } };
  const cap = logCapture();
  await teardownModelApp(desk, { apply: false }, { sdk: throwing, log: cap.log });
  assert.ok(cap.logs.some((l) => /\[\d+\/\d+\] ▢ /.test(l)), 'plan items use the ▢ marker');
  assert.ok(!cap.logs.some((l) => /teardown complete/.test(l)), 'no summary on a dry-run');
  assert.ok(!cap.logs.some((l) => /publisher/.test(l)), 'nor the publisher line, which belongs to the summary');
});

// A publisher is never deleted: the build reuses any publisher with the spec's prefix, and other solutions may share the one it made,
// so nothing tells a teardown that this app alone uses it. A maker who checks the environment afterwards finds it there, so the
// summary says so — one line, right after the closing count, on a clean run and on a failed one alike.
const PUBLISHER_KEPT = "▸ the publisher with prefix 'new' is kept: teardown never deletes a publisher, which other solutions may share — delete it in Power Apps (Solutions → Publishers) once nothing uses it";
test('the teardown summary says the publisher is kept, in one line after the closing count', async () => {
  const clean = logCapture();
  const sdk = presentSdk();
  const r = await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk, log: clean.log });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  const closing = clean.logs.findIndex((l) => /teardown complete — /.test(l));
  assert.ok(closing >= 0, clean.logs.join('\n'));
  assert.deepStrictEqual(clean.logs.slice(closing + 1), [PUBLISHER_KEPT]);
  assert.ok(!sdk.calls.some((c) => /publisher/i.test(JSON.stringify(c))), 'and nothing is asked of a publisher');

  const failed = logCapture();
  const refusing = presentSdk();
  refusing.deleteWebResource = async () => { throw new Error('HTTP 500: boom'); };
  const f = await teardownModelApp(desk, { apply: true, allowDestructive: true }, { sdk: refusing, log: failed.log });
  assert.strictEqual(f.ok, false);
  const closingFailed = failed.logs.findIndex((l) => /teardown finished with errors — /.test(l));
  assert.deepStrictEqual(failed.logs.slice(closingFailed + 1), [PUBLISHER_KEPT]);
});

test('cliEmit: an error event with no detail has no dangling separator', () => {
  const logs = [];
  const emit = cliEmit((m) => logs.push(m), { apply: true, counts: {} });
  emit({ phase: 'p', status: 'error', label: 'thing', n: 1, total: 2 }); // no detail
  emit({ phase: 'p', status: 'error', label: 'thing2', detail: 'boom', n: 2, total: 2 });
  const noDetail = logs.find((l) => /thing(?!2)/.test(l));
  const withDetail = logs.find((l) => /thing2/.test(l));
  assert.ok(!/—\s*$/.test(noDetail) && !noDetail.includes(' — '), `no dangling separator: ${JSON.stringify(noDetail)}`);
  assert.ok(withDetail.includes(' — boom'), 'detail still rendered with separator');
});

function loadTeardownCli({
  parseResult,
  validation = { ok: true },
  runResult = { ok: true, dryRun: false },
  // The step events the stand-in teardown emits, or null for its one app step (ok or error, after runResult).
  runEvents = null,
  runThrows = null,
  sdkThrows = null,
  workspaceExists = true,
  invokeAsMain = false,
  emitThrows = false,
  // #587 item 8 — lets a test drive the destructive-cleanup guard both ways. `null` means the
  // guard accepts (the ordinary case); a string is the refusal reason.
  clearRefusedBecause = null,
  // What releasing the changed-only tombstone answers: deleted (the ordinary case), or left in place
  // because another teardown of the workspace is still running.
  releaseResult = { ok: true, deleted: true },
  // What the lease-held clear answers.
  clearResult = { ok: true },
  // #807: the configuration create halt the workspace's receipt check throws, or null when the workspace holds no receipt. A function is
  // asked on each check, with the folder and the check's 1-based number, and answers the halt or null.
  configurationHalt = null,
  // #807: the error the app build lease is refused with, or null when it is free.
  leaseRefusal = null,
}) {
  const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'teardown-model-app.js');
  // The entry as the command line runs it (main), with the teardown root stood in for below: this file pins the apply's wiring
  // around the root — its SDK workspace, lease and clear — and a preview, which ignores the host.
  const source = fs.readFileSync(scriptPath, 'utf8');
  const events = [];
  const stderr = [];
  const mod = { exports: {} };
  const sdkTemp = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\teardown-sdk';
  const fakeFs = {
    mkdtempSync: (prefix) => {
      events.push({ type: 'mkdtempSync', prefix });
      return sdkTemp;
    },
    rmSync: (dir, opts) => events.push({ type: 'rmSync', dir, opts }),
    existsSync: (dir) => {
      events.push({ type: 'existsSync', dir });
      return workspaceExists;
    },
  };
  const customRequire = (id) => {
    if (id === 'node:fs') return fakeFs;
    if (id === 'node:path') return path;
    // The throwaway workspace is made by the plugin's one maker of them (host/temp-workspace.js), which works on the real file system: the harness stands
    // in for it with the very call the script made before it existed, so what this test pins — where the workspace is, and that it is removed — is as it was.
    // Its removal (sdkWorkspace) is the real one, removing through the fake fs.
    if (id === './host/temp-workspace.js') {
      return {
        makeTempWorkspace: (prefix) => fakeFs.mkdtempSync(path.join('D:\\Projects\\power-platform-skills-sdk\\.test-workspace', prefix)),
        sdkWorkspace: (dirs) => require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js').sdkWorkspace(dirs, { rmSync: fakeFs.rmSync }),
      };
    }
    if (id === 'node:os') return { tmpdir: () => 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace' };
    // The real module: the script makes this sandbox's stand-in streams blocking before a last write, and a stand-in has no handle to change.
    if (id === './host/output-redaction.js') return require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
    if (id === './host/app-spec.js') {
      return {
        ...require('../../../../../../plugins/model-apps/scripts/host/app-spec.js'),
        validateAppSpec: () => validation,
        migrateAppSpec: (spec) => {
          events.push({ type: 'migrateAppSpec', spec });
          return { ...spec, migrated: true };
        },
      };
    }
    // The managed fence of the app's workspace (host/managed-standalone-fence.js) reads the real file system: the harness answers that no build left a
    // store there, which is what every case here is about, and records the workspace it was asked about.
    if (id === './host/managed-standalone-fence.js') {
      const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
      return { ...require('../../../../../../plugins/model-apps/scripts/host/managed-standalone-fence.js'), openStandaloneManagedFence: (o) => { events.push({ type: 'managedFence', workspaceDir: o.workspaceDir }); return { barrier: createPublicationBarrier(), absent: true, debt: [] }; } };
    }
    // The app build lease works on the real file system, which the harness's workspace paths are not: it stands in for the lease with a
    // recorded call around the held work.
    if (id === './host/app-operation-lease.js') {
      return {
        withAppBuildLease: async (o, fn) => {
          events.push({ type: 'appLease', workspaceDir: o.workspaceDir, appUniqueName: o.appUniqueName });
          if (leaseRefusal) throw leaseRefusal;
          try { return await fn(); } finally { events.push({ type: 'appLeaseReleased', workspaceDir: o.workspaceDir }); }
        },
      };
    }
    // The entry loads its heavier libraries at their first use through this helper; the requires it makes come back here, so each stub above still answers.
    if (id === '../engine/support/lazy-functions.js') return require('../../../../../../plugins/model-apps/engine/support/lazy-functions.js');
    if (id === '../engine/contract/app-unique-name.js') return require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');
    if (id === '../engine/teardown/delete-outcomes.js') return require('../../../../../../plugins/model-apps/engine/teardown/delete-outcomes.js');
    if (id === './host/configuration-create-guard.js') {
      return {
        assertTeardownClear: (dir) => {
          const n = events.filter((e) => e.type === 'assertTeardownClear').length + 1;
          events.push({ type: 'assertTeardownClear', dir });
          const halt = typeof configurationHalt === 'function' ? configurationHalt(dir, n) : configurationHalt;
          if (halt) throw halt;
        },
      };
    }
    if (id === './host/configuration-artifacts.js') return require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
    if (id === './host/teardown-apply-end.js') return require('../../../../../../plugins/model-apps/scripts/host/teardown-apply-end.js');
    if (id === '../engine/teardown/lines.js') return require('../../../../../../plugins/model-apps/engine/teardown/lines.js');
    if (id === './host/teardown-app-run.js') return require('../../../../../../plugins/model-apps/scripts/host/teardown-app-run.js');
    if (id === './host/engine-node-core.js') return require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
    if (id === './host/teardown-records.js') return require('../../../../../../plugins/model-apps/scripts/host/teardown-records.js');
    if (id === './host/dashboard-create-journal.js') return require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
    if (id === './host/ordinary-view-continuation.js') return require('../../../../../../plugins/model-apps/scripts/host/ordinary-view-continuation.js');
    if (id === './host/teardown-arguments.js') return require('../../../../../../plugins/model-apps/scripts/host/teardown-arguments.js');
    if (id === '../engine/features/tables/field-security.js') return require('../../../../../../plugins/model-apps/engine/features/tables/field-security.js');
    if (id === './host/sdk-teardown.js') {
      return {
        runTeardown: async (spec, opts, deps) => {
          events.push({ type: 'runTeardown', spec, opts });
          if (runThrows) throw runThrows;
          for (const e of runEvents || [{ phase: 'app', status: runResult.ok ? 'ok' : 'error', label: 'app module "Support Desk"', n: 1, total: 1, detail: runResult.ok ? '' : 'refused' }]) deps.emit(e);
          return runResult;
        },
      };
    }
    if (id === './host/workspace-paths.js') {
      return {
        WORKSPACE_DIR_NAME: '.maker-workspace',
        checkWorkspaceClearable: (dir) => {
          events.push({ type: 'checkWorkspaceClearable', dir });
          return clearRefusedBecause
            ? { ok: false, reason: clearRefusedBecause }
            : { ok: true, target: dir };
        },
      };
    }
    if (id === './host/page-ownership-records.js') {
      return { checkPageOwnershipClearable: () => ({ ok: true }) };
    }
    if (id === './host/sdk-http-client.js') {
      return { createAzHttpClient: (env) => ({ env }) };
    }
    // The plan mode's engine route has its own tests (app-teardown-plan, teardown-plan-command-pairs): here it only records what main handed it.
    if (id === './host/app-teardown-plan.js') {
      return {
        planForTeardown: async (o) => {
          events.push({ type: 'planForTeardown', env: o.env, workspaceDir: o.workspaceDir, spec: o.spec });
          return [true, { ok: true, dryRun: true, plan: [] }];
        },
      };
    }
    // The process socket is a mark the stand-in root below ignores: nothing here reaches a socket. The engine route over a real
    // socket is teardown-apply-routes.test.js's.
    if (id === './host/node-transport.js') {
      return { processSocket: () => ({ agents: 'the process socket (not reached)' }) };
    }
    // The teardown root (host/teardown-apply.js, engine/gates/teardown-root.js) with no Dataverse role behind it: it runs the owner
    // as the root does, hands it a stand-in client, and answers an end that is clean — so what is measured is the entry's wiring.
    if (id === './host/teardown-apply.js') {
      return {
        openTeardownApply: (o) => ({
          own: async (work) => {
            const outcome = { status: 'ok', cleanup: [] };
            try {
              return { failed: false, value: await work({ client: { env: o.env }, settle: async () => outcome }), outcome };
            } catch (error) {
              return { failed: true, error, outcome };
            }
          },
        }),
      };
    }
    if (id === './host/dataverse-auth.js') {
      return {
        parseArgs: () => parseResult,
        validateFlags: validateFlagsFromParsed(() => parseResult.flags),
        readJsonArg: (arg) => {
          events.push({ type: 'readJsonArg', arg });
          // Valid at the structural profile: the engine's app.teardown validates the spec itself (engine/contract/app-spec.js).
          return { app: { name: 'Support Desk' }, solution: { uniqueName: 'SupportDesk', publisherPrefix: 'new' }, entities: [{ schemaName: 'new_Ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'new_Name', displayName: 'Name' } }] };
        },
        emitResult: (ok, payload) => {
          events.push({ type: 'emitResult', ok, payload });
          if (emitThrows) {
            const err = new Error(`emitResult(${ok})`);
            err.exitCode = ok ? 0 : 1;
            throw err;
          }
        },
      };
    }
    if (id === './host/apply-snapshot-store.js') {
      return {
        tombstoneSnapshot: (workspaceDir) => { events.push({ type: 'tombstoneSnapshot', workspaceDir }); return { ok: true, generation: 'g-tomb', teardownId: 'td-1' }; },
        deleteSnapshot: (workspaceDir) => events.push({ type: 'deleteSnapshot', workspaceDir }),
        releaseTombstone: (workspaceDir, teardownId, deps) => { events.push({ type: 'releaseTombstone', workspaceDir, teardownId, keep: !!(deps && deps.keep) }); return releaseResult; },
        beatTeardown: (workspaceDir, teardownId) => { events.push({ type: 'beatTeardown', workspaceDir, teardownId }); return { ok: true }; },
        // The hooks run where the real clear runs them: before the move aside, and on the folder moved aside, whose refusal keeps it.
        clearWorkspace: (target, deps = {}) => {
          events.push({ type: 'clearWorkspace', target });
          if (!clearResult.ok) return clearResult;
          try {
            if (typeof deps.beforeRename === 'function') deps.beforeRename();
          } catch (e) { return { ok: false, reason: `it could not be moved aside (${e.message})` }; }
          try {
            if (typeof deps.beforeRemove === 'function') deps.beforeRemove(`${target}.cleared-test`);
          } catch (e) { return { ok: false, reason: `it was moved aside and kept (${e.message})` }; }
          return clearResult;
        },
        TEARDOWN_BEAT_MS: 60000,
      };
    }
    if (id === './host/maker-sdk.js') {
        return {
          // The CLI builds its store explicitly via the /node adapter now, so the mocked bundle
          // must expose it too. The marker carries the root so the assertions below can still
          // check WHERE the throwaway workspace was placed.
          createNodeWorkspaceStorage: (root) => ({ __mockWorkspaceRoot: root }),
        createMakerSdk: (cfg) => {
          events.push({ type: 'createMakerSdk', cfg });
          if (sdkThrows) throw sdkThrows;
          return {
            initWorkspace: () => events.push({ type: 'initWorkspace' }),
            resolveArtifact: async () => [],
          };
        },
      };
    }
    return require(id);
  };
  customRequire.main = invokeAsMain ? mod : {};
  const sandboxProcess = {
    argv: ['node', scriptPath],
    stderr: { write: (message) => stderr.push(message) },
    exit: (code) => {
      const err = new Error(`process.exit(${code})`);
      err.exitCode = code;
      throw err;
    },
  };
  vm.runInNewContext(source, {
    require: customRequire,
    module: mod,
    exports: mod.exports,
    process: sandboxProcess,
    Buffer,
    setImmediate,
    setInterval,
    clearInterval,
  }, { filename: scriptPath });
  return { main: mod.exports.main, events, stderr, sdkTemp, settle: () => new Promise((resolve) => setImmediate(resolve)) };
}

test('teardown CLI rejects usage errors before creating the destructive SDK client', async () => {
  const harness = loadTeardownCli({
    parseResult: { positional: [], flags: { env: 'https://org.example', spec: '@app-spec.json', workspace: true } },
  });

  await assert.rejects(harness.main(), (err) => err.exitCode === 1);
  assert.match(harness.stderr.join(''), /Usage: node scripts\/teardown-model-app\.js/);
  assert.ok(!harness.events.some((e) => e.type === 'createMakerSdk'), 'usage failures do not initialize the SDK');
});

test('teardown CLI applies, clears the local workspace only after a clean run, and cleans the SDK temp dir before emit', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\teardown-local';
  const harness = loadTeardownCli({
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main();
  const emitIndex = harness.events.findIndex((e) => e.type === 'emitResult');
  const sdkCleanupIndex = harness.events.findIndex((e) => e.type === 'rmSync' && e.dir === harness.sdkTemp);
  const workspaceCleanupIndex = harness.events.findIndex((e) => e.type === 'clearWorkspace' && e.target === workspaceDir);
  assert.ok(!harness.events.some((e) => e.type === 'rmSync' && e.dir === workspaceDir), 'never removed in place, outside the lease');

  assert.ok(harness.events.some((e) => e.type === 'createMakerSdk' && e.cfg.workspaceStorage.__mockWorkspaceRoot === harness.sdkTemp));
  assert.ok(harness.events.some((e) => e.type === 'runTeardown' && e.opts.apply === true));
  // The managed debt of the same workspace is read before the client is made, and its barrier is the one the engine withholds by.
  const fenceIndex = harness.events.findIndex((e) => e.type === 'managedFence' && e.workspaceDir === workspaceDir);
  assert.ok(fenceIndex > -1 && fenceIndex < harness.events.findIndex((e) => e.type === 'createMakerSdk'), 'the managed fence is read before the client exists');
  assert.ok(harness.events.some((e) => e.type === 'runTeardown' && e.opts.publicationBarrier && typeof e.opts.publicationBarrier.allow === 'function'));
  assert.ok(harness.events.some((e) => e.type === 'tombstoneSnapshot' && e.workspaceDir === workspaceDir));
  assert.ok(harness.events.some((e) => e.type === 'releaseTombstone' && e.workspaceDir === workspaceDir && e.teardownId === 'td-1'),
    'a clean teardown releases the tombstone entry IT wrote');
  assert.ok(workspaceCleanupIndex > -1, '--clear-workspace removes the caller workspace only after clean apply');
  // #807: the clear runs while the teardown still holds the app's build lease, so no build can start in the workspace in between.
  const leaseIndex = harness.events.findIndex((e) => e.type === 'appLease' && e.workspaceDir === workspaceDir);
  const leaseReleasedIndex = harness.events.findIndex((e) => e.type === 'appLeaseReleased');
  assert.ok(leaseIndex > -1 && leaseIndex < workspaceCleanupIndex && workspaceCleanupIndex < leaseReleasedIndex,
    `the clear runs under the lease: ${JSON.stringify(harness.events.map((e) => e.type))}`);
  assert.ok(sdkCleanupIndex > -1 && sdkCleanupIndex < emitIndex, 'emitResult exits, so SDK cleanup must happen first');
  assert.match(harness.stderr.join(''), /cleared workspace/);
  assert.strictEqual(harness.events[emitIndex].ok, true);
});

// #587 item 8 — the destructive half of the same flag. Cleanup runs right after a SUCCESSFUL
// teardown, so an unguarded recursive delete on a caller-supplied `--workspace` destroys data at
// the moment an operator is least expecting it. When the guard refuses, NOTHING may be removed —
// and the teardown must still report success, because the teardown itself did succeed and failing
// it would push the operator to re-run a destructive command.
test('teardown CLI does not delete a workspace the safety guard refuses', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\not-a-workspace';
  const harness = loadTeardownCli({
    clearRefusedBecause: "refusing to delete 'D:\\src': only a directory named '.maker-workspace' may be cleared",
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main();

  assert.ok(harness.events.some((e) => e.type === 'checkWorkspaceClearable' && e.dir === workspaceDir),
    'the guard must be consulted before any delete');
  assert.ok(!harness.events.some((e) => (e.type === 'rmSync' && e.dir === workspaceDir) || e.type === 'clearWorkspace'),
    'a refused workspace must NOT be removed');
  const err = harness.stderr.join('');
  assert.match(err, /skipped --clear-workspace/, 'the refusal must be reported, not silent');
  assert.doesNotMatch(err, /cleared workspace/, 'and it must not claim to have cleared anything');
  const emitted = harness.events.find((e) => e.type === 'emitResult');
  assert.strictEqual(emitted.ok, true,
    'the teardown succeeded; refusing an unsafe cleanup must not turn it into a failure');
});

// A run a kept row stopped (protected or unresolved) is incomplete: the workspace holds what a re-run needs to read that row again, so
// the clear is refused in words, the tombstone is kept, and the exit is nonzero.
test('teardown CLI refuses --clear-workspace, keeps the tombstone and exits nonzero when a row it owns stopped the teardown', async () => {
  const workspaceDir = 'C:\\fixture\\.maker-workspace';
  const view = 'view "Active Widgets" (new_widget)';
  const survivor = { step: view, id: '6f3c1b2a-0000-4000-8000-00000000b001', outcome: 'protected', cause: 'changed-since-read' };
  const harness = loadTeardownCli({
    runResult: { ok: false, dryRun: false, survivors: [survivor], errors: [{ step: view, message: 'kept a row this teardown owns (…); the teardown stops here' }] },
    runEvents: [
      { phase: 'views', status: 'skip', skip: 'protected', label: `${view} (0 deleted, 1 kept — protected: it changed after this teardown read it (a concurrent edit), so its conditional delete was refused, 1 not attempted)`, n: 1, total: 3 },
      { phase: 'tables', status: 'skip', skip: 'not-attempted', label: 'table new_Widget (not attempted — …)', n: 2, total: 3 },
      { phase: 'solution', status: 'skip', skip: 'not-attempted', label: 'solution Widgets (not attempted — …)', n: 3, total: 3 },
    ],
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@C:\\fixture\\app-spec.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main();

  assert.ok(!harness.events.some((e) => (e.type === 'rmSync' && e.dir === workspaceDir) || e.type === 'clearWorkspace' || e.type === 'checkWorkspaceClearable'), 'the workspace is not cleared');
  assert.ok(harness.events.some((e) => e.type === 'releaseTombstone' && e.keep === true), 'the changed-only tombstone is kept');
  const err = harness.stderr.join('');
  assert.match(err, /skipped --clear-workspace: the teardown stopped at view "Active Widgets" \(new_widget\), which kept a row it owns as protected or unresolved; the workspace \(its tombstone and page evidence\) is kept for a re-run, which reads that row again/);
  assert.match(err, /✗ teardown finished with errors — 0 deleted, 0 not found, 0 failed, 2 not attempted, 1 protected \(3 steps\)/);
  assert.strictEqual(harness.events.find((e) => e.type === 'emitResult').ok, false, 'the run is incomplete: nonzero exit');
});

// --clear-workspace removes the whole workspace — and with it the changed-only tombstone, which another
// teardown of the same workspace may still be relying on. The release reports that, and the clear is
// skipped rather than deleting the fence.
test('teardown CLI skips --clear-workspace while the workspace still holds another teardown\u2019s fence', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\overlapped';
  const harness = loadTeardownCli({
    releaseResult: { ok: true, deleted: false, left: true, reason: '1 other teardown(s) of this workspace are still running' },
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main();

  assert.ok(!harness.events.some((e) => (e.type === 'rmSync' && e.dir === workspaceDir) || e.type === 'clearWorkspace'), 'the fence is not deleted');
  assert.ok(!harness.events.some((e) => e.type === 'checkWorkspaceClearable'), 'the clear is not even considered');
  const err = harness.stderr.join('');
  assert.match(err, /the changed-only snapshot stays tombstoned: 1 other teardown\(s\) of this workspace are still running\. The last of them to finish removes it\./);
  assert.match(err, /skipped --clear-workspace: the workspace still holds the changed-only fence/);
  const emitted = harness.events.find((e) => e.type === 'emitResult');
  assert.strictEqual(emitted.ok, true, 'the teardown itself succeeded');
});

// The clear runs under the workspace's lease and refuses a snapshot written since this teardown's release —
// another teardown's tombstone. Removing the folder in place deleted it. The teardown itself still succeeded.
test('teardown CLI skips --clear-workspace when a fence appeared after its release', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\refenced';
  const harness = loadTeardownCli({
    clearResult: { ok: false, reason: 'a changed-only snapshot was written to it after this teardown finished — another teardown or build of it is running' },
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main();

  assert.ok(harness.events.some((e) => e.type === 'clearWorkspace' && e.target === workspaceDir));
  assert.ok(!harness.events.some((e) => e.type === 'rmSync' && e.dir === workspaceDir), 'nothing removed in place');
  const err = harness.stderr.join('');
  assert.match(err, /skipped --clear-workspace: a changed-only snapshot was written to it after this teardown finished/);
  assert.doesNotMatch(err, /cleared workspace/);
  assert.strictEqual(harness.events.find((e) => e.type === 'emitResult').ok, true, 'the teardown itself succeeded');
});

// #807: a workspace holding configuration create evidence is refused before the destructive client is made and before the fence: the
// receipt says the environment may hold configuration rows nobody has accounted for. The refusal is structured, never retried, and
// clears nothing.
const UNIT_ID = '11111111-2222-4333-8444-555555555555';
function configurationHaltFor(code) {
  return Object.assign(new Error(`a configuration create unit is not settled (${code})`), {
    name: 'ConfigurationCreateHalt', code, retry: 'never', unitId: UNIT_ID, nextStep: 'Run configuration-recovery.js inspect.',
  });
}
const applyFlags = (workspace) => ({
  env: 'https://org.example',
  spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
  apply: true,
  'allow-destructive': true,
  'clear-workspace': true,
  workspace,
});

test('teardown CLI refuses a workspace holding a configuration create receipt before the client, the fence or any delete', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\receipt';
  const harness = loadTeardownCli({ configurationHalt: configurationHaltFor('configuration-create-pending'), parseResult: { positional: [], flags: applyFlags(workspaceDir) } });

  await harness.main();

  assert.ok(harness.events.some((e) => e.type === 'assertTeardownClear' && e.dir === workspaceDir));
  for (const type of ['createMakerSdk', 'mkdtempSync', 'tombstoneSnapshot', 'runTeardown', 'clearWorkspace', 'checkWorkspaceClearable']) {
    assert.ok(!harness.events.some((e) => e.type === type), `no ${type} after the refusal`);
  }
  const emitted = harness.events.find((e) => e.type === 'emitResult');
  assert.strictEqual(emitted.ok, false);
  assert.strictEqual(emitted.payload.code, 'configuration-create-pending');
  assert.strictEqual(emitted.payload.retry, 'never');
  assert.strictEqual(emitted.payload.unitId, UNIT_ID);
  assert.strictEqual(emitted.payload.nextStep, 'Run configuration-recovery.js inspect.');
  assert.match(harness.stderr.join(''), /not settled \(configuration-create-pending\) Nothing was deleted\./);
});

test('teardown CLI checks the receipt again under the app build lease, before the fence', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\receipt-late';
  // Clear at the early check; a receipt written before the lease was taken is caught by the check inside it.
  const harness = loadTeardownCli({ configurationHalt: (dir, n) => (n === 2 ? configurationHaltFor('configuration-create-quarantined') : null), parseResult: { positional: [], flags: applyFlags(workspaceDir) } });

  await harness.main();

  const lease = harness.events.findIndex((e) => e.type === 'appLease' && e.workspaceDir === workspaceDir);
  const second = harness.events.findIndex((e, i) => e.type === 'assertTeardownClear' && i > lease);
  assert.ok(lease > -1 && second > lease, 'the second check runs while the lease is held');
  assert.ok(!harness.events.some((e) => e.type === 'tombstoneSnapshot' || e.type === 'runTeardown' || e.type === 'clearWorkspace'));
  assert.ok(harness.events.some((e) => e.type === 'appLeaseReleased'), 'the lease is let go');
  const emitted = harness.events.find((e) => e.type === 'emitResult');
  assert.strictEqual(emitted.ok, false);
  assert.strictEqual(emitted.payload.code, 'configuration-create-quarantined');
  assert.strictEqual(emitted.payload.retry, 'never');
});

test('teardown CLI keeps a cleared workspace when a receipt appears in it before the move or in the folder moved aside', async () => {
  for (const [at, reason] of [[3, /it could not be moved aside \(a configuration create unit is not settled/], [4, /it was moved aside and kept \(a configuration create unit is not settled/]]) {
    const workspaceDir = `D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\receipt-clear-${at}`;
    const harness = loadTeardownCli({ configurationHalt: (dir, n) => (n === at ? configurationHaltFor('configuration-create-pending') : null), parseResult: { positional: [], flags: applyFlags(workspaceDir) } });

    await harness.main();

    const checks = harness.events.filter((e) => e.type === 'assertTeardownClear').map((e) => e.dir);
    assert.deepStrictEqual(checks.slice(0, 3), [workspaceDir, workspaceDir, workspaceDir]);
    if (at === 4) assert.strictEqual(checks[3], `${workspaceDir}.cleared-test`, 'the folder moved aside is checked before it is removed');
    const err = harness.stderr.join('');
    assert.match(err, new RegExp(`skipped --clear-workspace: ${reason.source}`));
    assert.doesNotMatch(err, /cleared workspace/);
    assert.strictEqual(harness.events.find((e) => e.type === 'emitResult').ok, true, 'the teardown itself succeeded');
  }
});

test('teardown CLI is refused while a build of the app holds its lease, before any delete', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\leased';
  const refusal = Object.assign(new Error('another build of this app is running in this workspace'), { code: 'build-locked' });
  const harness = loadTeardownCli({ leaseRefusal: refusal, emitThrows: true, parseResult: { positional: [], flags: applyFlags(workspaceDir) } });

  await assert.rejects(harness.main(), (err) => err.exitCode === 1);

  assert.ok(harness.events.some((e) => e.type === 'appLease' && e.workspaceDir === workspaceDir && e.appUniqueName));
  assert.ok(!harness.events.some((e) => e.type === 'tombstoneSnapshot' || e.type === 'runTeardown' || e.type === 'clearWorkspace'));
  const failed = harness.events.find((e) => e.type === 'emitResult' && e.ok === false);
  assert.ok(failed && failed.payload === refusal, 'the lease refusal is the result');
  assert.ok(harness.events.some((e) => e.type === 'rmSync' && e.dir === harness.sdkTemp), 'the throwaway SDK workspace is still removed');
});

// A release that FAILED (a held lease, a busy file) leaves the tombstone in place — safe, since a
// --changed-only build then only full-builds — and so the workspace holding it is not cleared either.
test('teardown CLI keeps the workspace when releasing the tombstone fails, and says what that costs', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\busy';
  const harness = loadTeardownCli({
    releaseResult: { ok: false, deleted: false, reason: 'release failed: EBUSY: resource busy or locked' },
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main();

  assert.ok(!harness.events.some((e) => e.type === 'rmSync' && e.dir === workspaceDir));
  const err = harness.stderr.join('');
  assert.match(err, /stays tombstoned: release failed: EBUSY: resource busy or locked\. A --changed-only build full-builds until a clean teardown removes it\./);
  assert.match(err, /skipped --clear-workspace: the workspace still holds the changed-only fence \(release failed: EBUSY/);
  assert.strictEqual(harness.events.find((e) => e.type === 'emitResult').ok, true);
});

test('teardown CLI plans through the engine route: no SDK, scratch folder, fence or lease, and the default workspace', async () => {
  const specPath = path.resolve(path.sep, 'maker', 'apps', 'support-desk', 'app-spec.json');
  const harness = loadTeardownCli({
    parseResult: { positional: [specPath], flags: { env: 'https://org.example' } },
    runResult: { ok: true, dryRun: true, plan: ['app module "Support Desk"'] },
  });

  await harness.main();
  const planned = harness.events.filter((e) => e.type === 'planForTeardown');
  assert.deepStrictEqual(planned.map((e) => [e.env, e.workspaceDir, e.spec.migrated]), [['https://org.example', path.join(path.dirname(specPath), '.maker-workspace'), true]]);
  for (const type of ['createMakerSdk', 'mkdtempSync', 'runTeardown', 'managedFence', 'appLease', 'assertTeardownClear', 'tombstoneSnapshot', 'existsSync']) {
    assert.ok(!harness.events.some((e) => e.type === type), `a plan makes no ${type}`);
  }
  assert.deepStrictEqual(harness.events.filter((e) => e.type === 'emitResult').map((e) => [e.ok, e.payload.dryRun]), [[true, true]]);
});

test('teardown CLI emits an engine failure only after cleaning the SDK temp workspace', async () => {
  const harness = loadTeardownCli({
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
      },
    },
    runThrows: new Error('engine failed'),
    emitThrows: true,
  });

  await assert.rejects(harness.main(), (err) => err.exitCode === 1);
  const emitIndex = harness.events.findIndex((e) => e.type === 'emitResult');
  const sdkCleanupIndex = harness.events.findIndex((e) => e.type === 'rmSync' && e.dir === harness.sdkTemp);

  assert.ok(sdkCleanupIndex > -1 && sdkCleanupIndex < emitIndex);
  assert.strictEqual(harness.events[emitIndex].ok, false);
  assert.match(harness.events[emitIndex].payload.message, /engine failed/);
  // Even a teardown that throws drops its entry from the changed-only fence, keeping the tombstone.
  const released = harness.events.filter((e) => e.type === 'releaseTombstone');
  assert.deepStrictEqual(released.map((e) => [e.teardownId, e.keep]), [['td-1', true]]);
});

test('teardown CLI releases a teardown that finished with errors with keep, and clears nothing', async () => {
  const workspaceDir = 'D:\\Projects\\power-platform-skills-sdk\\.test-workspace\\failed';
  const harness = loadTeardownCli({
    runResult: { ok: false, dryRun: false, errors: ['app delete failed'] },
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        apply: true,
        'allow-destructive': true,
        'clear-workspace': true,
        workspace: workspaceDir,
      },
    },
  });

  await harness.main().catch(() => {});
  assert.deepStrictEqual(harness.events.filter((e) => e.type === 'releaseTombstone').map((e) => [e.teardownId, e.keep]), [['td-1', true]]);
  assert.ok(!harness.events.some((e) => e.type === 'rmSync' && e.dir === workspaceDir), 'a failed teardown clears no workspace');
  assert.strictEqual(harness.events.find((e) => e.type === 'emitResult').ok, false);
});

test('teardown CLI entrypoint reports SDK startup failures after removing the throwaway workspace', async () => {
  const harness = loadTeardownCli({
    parseResult: {
      positional: [],
      flags: {
        env: 'https://org.example',
        spec: '@D:\\Projects\\power-platform-skills-sdk\\plugins\\model-apps\\samples\\app-spec.support-desk.json',
        // Only --apply makes an SDK now: the plan is the engine's read and has no SDK to fail to start.
        apply: true,
        'allow-destructive': true,
      },
    },
    sdkThrows: new Error('SDK init failed'),
    invokeAsMain: true,
  });

  await harness.settle();
  const emitted = harness.events.find((e) => e.type === 'emitResult');

  assert.ok(harness.events.some((e) => e.type === 'rmSync' && e.dir === harness.sdkTemp));
  assert.strictEqual(emitted.ok, false);
  assert.match(emitted.payload.message, /SDK init failed/);
});

// ---- #changed-only snapshot lifecycle: tombstone-before-delete + delete-after-clean-teardown ----------
const os = require('node:os');
const snap = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');
const snapStore = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');

function eligibleSnap(ws, appId) {
  const env = snap.makeEnvelope({ orgId: 'o', envUrl: 'https://e', appUniqueName: 'a', appId }, { generation: 'g' });
  snap.markEligible(env);
  snapStore.writeSnapshotAtomic(ws, env);
}

test('teardown --apply TOMBSTONES the snapshot before deleting, then DELETES it after a clean teardown', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    const sdk = presentSdk();
    const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk });
    assert.strictEqual(r.ok, true);
    // A clean teardown removes the envelope entirely (fresh rebuild starts a new baseline).
    assert.strictEqual(snapStore.readSnapshot(ws), null, 'the snapshot is deleted after a clean teardown');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('a teardown that finishes WITH ERRORS leaves the tombstone (snapshot not deleted, stays ineligible)', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    // An SDK whose app delete fails -> teardown r.ok=false -> the envelope must survive as a tombstone.
    const sdk = presentSdk();
    sdk.deleteAppCascade = async () => { throw new Error('app delete failed'); };
    const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk });
    const disk = snapStore.readSnapshot(ws);
    assert.ok(disk, 'the snapshot survives a failed teardown');
    assert.strictEqual(disk.eligible, false, 'tombstoned ineligible');
    assert.ok(snap.isTombstoned(disk), 'carries the teardown-in-progress debt');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// A teardown that FINISHED is no longer in flight, whatever its outcome: its entry is dropped and only the
// tombstone stays. Left behind, the entry read as a teardown still running whenever its pid was alive —
// here the very process the clean re-run runs in — and that re-run then kept the fence for up to a day.
test('a failed teardown drops its entry, so a clean re-run in the same process removes the snapshot', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    const failing = presentSdk();
    failing.deleteAppCascade = async () => { throw new Error('app delete failed'); };
    const r1 = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk: failing });
    assert.strictEqual(r1.ok, false);
    const kept = snapStore.readSnapshot(ws);
    assert.ok(snap.isTombstoned(kept) && kept.eligible === false, 'the tombstone stays');
    assert.deepStrictEqual(kept.teardowns, [], 'but no longer lists the teardown that finished');
    const r2 = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk: presentSdk() });
    assert.strictEqual(r2.ok, true, JSON.stringify(r2.errors));
    assert.strictEqual(r2.snapshotKept, undefined, 'no other teardown is running');
    assert.strictEqual(snapStore.readSnapshot(ws), null, 'the clean re-run removes the snapshot');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// While it runs, a teardown refreshes its entry, so the entry keeps counting; once it has finished it stops.
// An entry that is no longer seen stops counting, which is what lets a KILLED teardown's entry go.
test('a running teardown keeps its entry fresh, and stops once it has finished', async (t) => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    t.mock.timers.enable({ apis: ['setInterval'] });
    const beat = t.mock.method(snapStore, 'beatTeardown');
    const sdk = presentSdk();
    let seen = null;
    const del = sdk.deleteAppCascade;
    sdk.deleteAppCascade = async (...args) => {
      const before = snapStore.readSnapshot(ws).teardowns[0].beat;
      t.mock.timers.tick(snapStore.TEARDOWN_BEAT_MS);
      seen = [before, snapStore.readSnapshot(ws).teardowns[0].beat];
      return del(...args);
    };
    const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.strictEqual(seen[0], undefined, 'no beat before the first interval');
    assert.strictEqual(typeof seen[1], 'number', 'a beat after it');
    const beats = beat.mock.callCount();
    t.mock.timers.tick(snapStore.TEARDOWN_BEAT_MS * 3);
    assert.strictEqual(beat.mock.callCount(), beats, 'a finished teardown beats no more');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('a teardown that throws drops its entry too, and keeps the tombstone', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    await assert.rejects(teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws },
      { sdk: presentSdk(), emit: () => { throw new Error('emit failed'); } }), /emit failed/);
    const kept = snapStore.readSnapshot(ws);
    assert.ok(snap.isTombstoned(kept) && kept.eligible === false);
    assert.deepStrictEqual(kept.teardowns, []);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('teardown dry-run does NOT tombstone or delete the snapshot', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    await teardownModelApp(desk, { apply: false, workspaceDir: ws }, { sdk: presentSdk() });
    const disk = snapStore.readSnapshot(ws);
    assert.ok(disk && disk.eligible === true, 'a dry-run leaves the eligible snapshot untouched');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// #587 item 2: the tombstone is the fence, so a teardown that cannot write it must not mutate. It used
// to warn and carry on — and if the app delete then failed after lower-level artifacts were gone, the
// old ELIGIBLE snapshot survived describing a state that no longer existed.
test('teardown --apply refuses to delete anything when the snapshot cannot be fenced', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    // Another live, young writer holds the workspace lease when the teardown fences the snapshot, so the tombstone cannot be written. It is taken
    // at the fence, not before the teardown starts: the teardown's build lease takes the workspace lease at its start and would wait for it there
    // instead (host/app-operation-lease.js).
    let held = null;
    const realTombstone = snapStore.tombstoneSnapshot;
    snapStore.tombstoneSnapshot = (...args) => {
      held = snapStore.acquireLease(ws, { now: () => Date.now(), pid: process.pid, processAlive: () => true, staleMs: snapStore.LEASE_STALE_MS });
      assert.ok(held.ok);
      return realTombstone(...args);
    };
    const sdk = presentSdk();
    const { log, logs } = logCapture();
    let r;
    try {
      r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk, log });
    } finally {
      snapStore.tombstoneSnapshot = realTombstone;
      if (held) snapStore.releaseLease(held);
    }
    assert.ok(held, 'the teardown reached its fence');
    assert.strictEqual(r.ok, false);
    assert.ok(r.errors.some((e) => /fence|tombstone/.test(e)), JSON.stringify(r.errors));
    assert.deepStrictEqual(sdk.calls.filter((c) => /^delete/.test(c.method)), [], 'no delete may run before the fence is in place');
    assert.ok(logs.some((m) => /nothing was deleted/i.test(m)), logs.join('\n'));
    const disk = snapStore.readSnapshot(ws);
    assert.ok(disk && disk.eligible === true && !snap.isTombstoned(disk), 'the untouched snapshot still describes the untouched app');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// A workspace with NO snapshot is fenced too — a FIRST changed-only build has none until it finishes, and
// "nothing to fence" let it bless the app this teardown was deleting. That means creating the folder when
// there is none: a clean teardown removes it again, and a failed one leaves the tombstone, which is what
// keeps a surviving artifact from being blessed by the next baseline.
test('teardown --apply from a folder with no workspace fences it while deleting, then leaves none behind', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    const ws = path.join(parent, '.maker-workspace');
    const sdk = presentSdk();
    let fencedDuringDelete = null;
    const deleteApp = sdk.deleteAppCascade;
    sdk.deleteAppCascade = async (...args) => { fencedDuringDelete = snap.isTombstoned(snapStore.readSnapshot(ws)); return deleteApp(...args); };
    const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.strictEqual(fencedDuringDelete, true, 'a tombstone must be in place while the app is deleted');
    assert.deepStrictEqual(fs.readdirSync(parent), [], 'a folder that never had a workspace is left without one');
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});

test('a failed teardown from a folder with no workspace leaves the fresh tombstone behind', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    const ws = path.join(parent, '.maker-workspace');
    const sdk = presentSdk();
    sdk.deleteAppCascade = async () => { throw new Error('app delete failed'); };
    const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk });
    assert.strictEqual(r.ok, false);
    const disk = snapStore.readSnapshot(ws);
    assert.ok(disk && snap.isTombstoned(disk) && disk.eligible === false, 'the tombstone outlives a failed teardown');
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});

// An existing workspace folder is the build's, so a clean teardown removes only the snapshot from it — even
// when that leaves it empty.
test('a clean teardown keeps a workspace folder that already existed, even one it leaves empty', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
  try {
    eligibleSnap(ws, 'app-1');
    const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk: presentSdk() });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.ok(fs.existsSync(ws), 'the folder survives');
    assert.deepStrictEqual(fs.readdirSync(ws), [], 'and only the snapshot is gone');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// Two teardowns can overlap — an agent re-running one that timed out. The tombstone lists each one in
// flight, and only the LAST to finish deletes it, in either finishing order. Deleting it when the first one
// finished let a first changed-only build claim and bless a baseline for an app the other was still deleting.
test('overlapping teardowns keep the fence until the last one finishes, whichever finishes first', async () => {
  for (const order of ['the other finishes after this one', 'the other finishes first']) {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'td-snap-'));
    try {
      const ws = path.join(parent, '.maker-workspace');
      const sdk = presentSdk();
      let other = null;
      let claimedDuring = null;
      const deleteApp = sdk.deleteAppCascade;
      sdk.deleteAppCascade = async (...args) => {
        other = snapStore.tombstoneSnapshot(ws);
        if (order === 'the other finishes first') {
          assert.deepStrictEqual(snapStore.releaseTombstone(ws, other.teardownId).left, true, 'the other leaves the fence to this one');
          claimedDuring = snapStore.claimBaselineSnapshot(ws, { orgId: 'o', envUrl: 'https://e', appUniqueName: 'a' });
        }
        return deleteApp(...args);
      };
      const logs = [];
      const r = await teardownModelApp(desk, { apply: true, allowDestructive: true, workspaceDir: ws }, { sdk, log: (m) => logs.push(m) });
      assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
      if (order === 'the other finishes first') {
        assert.strictEqual(claimedDuring.ok, false, 'no first build may claim while this teardown is still deleting');
        assert.strictEqual(snapStore.readSnapshot(ws), null, 'the last teardown to finish deletes the snapshot');
        assert.deepStrictEqual(fs.readdirSync(parent), [], 'and the folder it created');
        assert.strictEqual(r.snapshotKept, undefined);
      } else {
        const disk = snapStore.readSnapshot(ws);
        assert.ok(disk && snap.isTombstoned(disk), 'the other teardown\u2019s fence survives this one finishing');
        assert.deepStrictEqual(disk.teardowns.map((t) => t.id), [other.teardownId], 'with only the other\u2019s entry left');
        assert.match(r.snapshotKept, /1 other teardown\(s\) of this workspace are still running/);
        assert.ok(logs.some((m) => /stays tombstoned: .*The last of them to finish removes it/.test(m)), logs.join('\n'));
        assert.deepStrictEqual(snapStore.releaseTombstone(ws, other.teardownId), { ok: true, deleted: true }, 'the other, finishing last, deletes it');
      }
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  }
});

// A teardown never deletes a configuration item (nothing proves this app owns one), so it names each declared item as kept —
// names only, never a value — and says when a Custom API bound to a table the spec makes will block that table's delete.
test('a spec with configuration items: each is named as kept, without its value, before anything is deleted', async () => {
  const spec = JSON.parse(JSON.stringify(desk));
  const table = spec.entities.find((e) => e.existing !== true).schemaName;
  spec.environmentVariables = [{ schemaName: 'contoso_ApiBase', displayName: 'API base', type: 'string', defaultValue: 'https://api.contoso.com/v1' }];
  spec.connectionReferences = [{ logicalName: 'contoso_sharepoint', displayName: 'SharePoint', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }];
  spec.customApis = [{ uniqueName: 'contoso_Escalate', boundEntityLogicalName: table }];
  spec.duplicateDetectionRules = [{ key: 'same-email', name: 'Same email', entity: 'contact' }];
  const sdk = presentSdk();
  const warnings = [];
  const r = await teardownModelApp(spec, { apply: false }, { sdk, warn: (m) => { warnings.push({ m, calls: sdk.calls.length }); } });
  assert.strictEqual(r.ok, true);
  const kept = warnings.filter((w) => / kept: /.test(w.m));
  assert.deepStrictEqual(kept.map((w) => w.m.split(' kept:')[0]), [
    'environment variable contoso_ApiBase',
    'connection reference contoso_sharepoint',
    'Custom API contoso_Escalate',
    'duplicate detection rule same-email',
  ]);
  assert.ok(kept.every((w) => w.calls === 0), 'named before any SDK call');
  assert.match(kept[2].m, new RegExp(`bound to ${table.toLowerCase()}, so delete the Custom API first`));
  assert.ok(!warnings.some((w) => /api\.contoso\.com/.test(w.m)), 'no value is echoed');
});

test('a spec without configuration items has no kept-item warning', async () => {
  const warnings = [];
  const r = await teardownModelApp(desk, { apply: false }, { sdk: presentSdk(), warn: (m) => warnings.push(m) });
  assert.strictEqual(r.ok, true);
  assert.ok(!warnings.some((m) => / kept: a teardown does not delete configuration items/.test(m)));
});

// A teardown has no step for field security profiles and never deletes one (users and teams can hold it beyond this app), so it names
// each declared profile as kept — its name only — the way it names configuration items.
test('a spec with field security profiles: each is named as kept, by name only, before anything is deleted', async () => {
  const spec = JSON.parse(JSON.stringify(desk));
  spec.fieldSecurityProfiles = [
    { key: 'hr', name: 'HR Confidential', permissions: [{ table: 'new_employee', column: 'new_salary', read: true }], assignTo: { teams: ['11111111-2222-3333-4444-555555555555'] } },
    { key: 'audit', name: 'Audit Readers', permissions: [] },
  ];
  const sdk = presentSdk();
  const warnings = [];
  const r = await teardownModelApp(spec, { apply: false }, { sdk, warn: (m) => { warnings.push({ m, calls: sdk.calls.length }); } });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  const kept = warnings.filter((w) => /^field security profile .* kept: /.test(w.m));
  assert.deepStrictEqual(kept.map((w) => w.m.split(' kept:')[0]), [
    'field security profile "HR Confidential"',
    'field security profile "Audit Readers"',
  ]);
  assert.ok(kept.every((w) => w.calls === 0), 'named before any SDK call');
  assert.ok(kept.every((w) => /a teardown does not delete field security profiles/.test(w.m)));
  assert.ok(!warnings.some((w) => /new_salary|11111111-2222/.test(w.m)), 'no permission or holder is echoed');
});

// The neighbour: a spec that declares no profile (absent or empty) prints exactly what it printed before — every log line and warning.
test('a spec without field security profiles prints exactly what it did before', async () => {
  const run = async (spec) => {
    const logs = [];
    const warnings = [];
    const r = await teardownModelApp(spec, { apply: false }, { sdk: presentSdk(), log: (m) => logs.push(m), warn: (m) => warnings.push(m) });
    assert.strictEqual(r.ok, true);
    return { logs, warnings };
  };
  const without = await run(desk);
  const empty = await run({ ...JSON.parse(JSON.stringify(desk)), fieldSecurityProfiles: [] });
  assert.deepStrictEqual(empty, without);
  assert.ok(![...without.logs, ...without.warnings].some((m) => /field security profile/.test(m)));
});
