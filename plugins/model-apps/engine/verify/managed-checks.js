'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Configuration and the managed manifest groups (declared forms, dashboards, rules and process flows).
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { odataLit } = require('../contract/odata.js');
const { subgridRelationshipName, childRelationshipsFor } = require('../contract/app-spec.js');
const { compileFormIntent } = require('../features/forms/artifact-intent.js');
const { TIMELINE_CLASS_ID } = require('../contract/form-timeline.js');
const { isDeclaredForm, formLayoutKey, verifyDeclaredForm } = require('../features/forms/form-layout-reconcile.js');
const { committedDeclaration } = require('../features/dashboards/dashboard-reconcile.js');
const { verifyDeclaredDashboard, unmarkedLanguage } = require('../features/dashboards/declared-dashboard-io.js');
const { resolveLanguageCode } = require('../features/tables/language-code.js');
const { verifyDeclaredRule, declaredRulesByKey } = require('../features/process-flows/declared-rule-io.js');
const { verifyDeclaredBpf, declaredBpfsByKey } = require('../features/process-flows/declared-bpf-io.js');
const { declaredFeatureOn } = require('../contract/declared-features.js');
const { boundFormAbsent } = require('./binding-identity.js');
const { resolveSubgridView } = require('./subgrid-checks.js');
const { declaredDashboardsByKey } = require('./dashboard-checks.js');

// The declared forms (forms[].reconcile "declared") the spec holds while the declared form build is on (engine/contract/declared-features.js),
// by layout key (`<table>/<form type>/<name>`, lower case: formLayoutKey) - the key a committed form group is stored under.
function declaredFormsByKey(spec) {
  const out = new Map();
  if (!declaredFeatureOn('forms')) return out;
  for (const f of (spec && Array.isArray(spec.forms) ? spec.forms : [])) if (isDeclaredForm(f)) out.set(formLayoutKey(f), f);
  return out;
}
// One committed form group the spec still declares, held to its declaration by the helper's oracle (verifyDeclaredForm) over a
// fresh read of the bound form. What verify cannot rebuild exactly as the build did is checked as far as it can be, and said so:
//   - a sub-grid's view is resolved as the build resolves it (resolveSubgridView) and matched exactly; a declared view the
//     environment does not hold fails the form, and one that cannot be identified leaves the host out, listed as unverified. A view the
//     spec DECLARES with a managed binding or a pin is the row that identity names (viewIdentity), never one of its name: one that is
//     unsettled or contradicted by its pin leaves the host out the same way, and a bound row that is gone or is not a public view of
//     the child table fails the form;
//   - a quick view's form is found by its (table, name) as a QuickView form; none or several answering cannot be judged, so the
//     host is left out and listed as unverified rather than failed. A quick view form the spec DECLARES (forms[].reconcile
//     "declared") with a managed binding is found by that binding instead (formIdentity, readBoundFormId), never by its name: one
//     unsettled, pinned elsewhere, or not answering as its bound row is left out and listed as unverified the same way.
// A group whose publication is still in flight (dispatching or unconfirmed) is checked on its saved form like any other, and listed
// as unverified too: the published layer it will show is not known yet.
async function verifyManagedForm(spec, f, g, read, { add, unverified, formIdentity, readBoundFormId, viewIdentity }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredForm !== 'function') { unverified.push(`managed:form ${g.key} (this reader cannot read a form by id)`); return; }
  if (!g.consumerState || !g.consumerState.children) { unverified.push(`managed:form ${g.key} (the managed group carries no child state to check)`); return; }
  const publication = g.publication && g.publication.state;
  if (publication === 'dispatching' || publication === 'unconfirmed') unverified.push(`managed:form ${g.key} (its publication is not confirmed: ${publication})`);
  let liveForm;
  try {
    liveForm = await read.declaredForm(g.root.id);
  } catch (error) {
    add('managed-form', name, false, String((error && error.message) || error));
    return;
  }
  const subgrids = [];
  const missingViews = [];
  const subgridSpecs = [...(f.subgrids || [])];
  if (f.autoSubgrids) {
    const declared = new Set(subgridSpecs.map((s) => String(s.childEntity).toLowerCase()));
    for (const c of childRelationshipsFor(spec, f.entity)) if (!declared.has(c.childEntity)) subgridSpecs.push({ childEntity: c.childEntity });
  }
  for (const sg of subgridSpecs) {
    const rel = sg && sg.childEntity ? subgridRelationshipName(spec, f.entity, sg.childEntity) : null;
    if (!rel) { unverified.push(`managed:form ${g.key} (the sub-grid for '${sg && sg.childEntity}' names no relationship the spec declares)`); continue; }
    const child = String(sg.childEntity).toLowerCase();
    const view = await resolveSubgridView(spec, sg, child, read, viewIdentity);
    if (view.missing) { missingViews.push(`form-host: ${view.missing}`); continue; }
    if (view.unverified) { unverified.push(`managed:form ${g.key} (${view.unverified})`); continue; }
    subgrids.push({ targetEntity: child, relationshipName: rel, viewId: view.id });
  }
  const quickViews = [];
  for (const qv of f.quickViews || []) {
    if (!qv || !qv.lookup || !qv.targetEntity || !qv.form) continue;
    const target = String(qv.targetEntity).toLowerCase();
    // The QuickView the spec declares for this lookup, as validation picks it (app-spec.js: its name on the target table, of type
    // QuickView - a same-named Main form is not it). Its binding decides which row it is; with none, the name query below stands.
    const declaredTarget = (spec.forms || []).find((x) => x && x.name === qv.form && String(x.entity).toLowerCase() === target && (x.formType || 'Main') === 'QuickView');
    const who = declaredTarget && typeof formIdentity === 'function' ? formIdentity(declaredTarget) : null;
    if (who) {
      const leftOut = (reason) => unverified.push(`managed:form ${g.key} (the quick view form '${qv.form}' of '${target}' for lookup '${qv.lookup}': ${reason}; the requested host target was not compared)`);
      if (who.open || who.conflict) { leftOut(who.open || who.conflict); continue; }
      let id = null;
      try { id = await readBoundFormId(declaredTarget, who); } catch (e) { leftOut(e.message); continue; }
      if (!id) { leftOut(boundFormAbsent(who)); continue; }
      quickViews.push({ lookupFieldName: String(qv.lookup).toLowerCase(), targetEntity: target, quickViewFormId: id });
      continue;
    }
    let rows = [];
    try {
      rows = typeof read.queryRecords === 'function'
        ? await read.queryRecords('systemform', { select: ['formid'], filter: `type eq 6 and objecttypecode eq '${odataLit(target)}' and name eq '${odataLit(qv.form)}'`, top: 2 })
        : [];
    } catch { rows = []; }
    if (!rows || rows.length !== 1 || !rows[0].formid) { unverified.push(`managed:form ${g.key} (the quick view form '${qv.form}' of '${target}' could not be identified)`); continue; }
    quickViews.push({ lookupFieldName: String(qv.lookup).toLowerCase(), targetEntity: target, quickViewFormId: rows[0].formid });
  }
  const intentTabs = compileFormIntent(spec, f, { notesClassId: TIMELINE_CLASS_ID }).tabs;
  const issues = verifyDeclaredForm({ form: f, spec, intentTabs, hosts: { subgrids, quickViews }, events: f.events || [], liveForm, group: g });
  const problems = [...missingViews, ...issues.map((i) => `${i.code}: ${i.message}`)];
  add('managed-form', name, problems.length === 0, problems.join('; '));
}
// One committed dashboard group the spec still declares, held to its last proof and its declaration (verifyDeclaredDashboard) over a
// fresh read of the bound dashboard. `read.declaredDashboard(id)` answers { artifact, languageCode }: the language is the reading SDK's,
// as the build's proof used its SDK's. A group that keeps no original declaration or no tile state proves nothing verify can check, so
// it is listed as unverified, never passed. A publication still in flight (dispatching or unconfirmed) is checked on the saved
// dashboard and listed as unverified too: the published layer it will show is not known yet. `buildLanguage()` answers the language the
// build writes in, or null; it is asked only for a proof of an earlier release that cannot be read without it (unmarkedLanguage).
async function verifyManagedDashboard(d, g, read, { add, unverified, buildLanguage }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredDashboard !== 'function') { unverified.push(`managed:dashboard ${g.key} (this reader cannot read a dashboard by id)`); return; }
  if (!committedDeclaration(g) || !g.consumerState || !g.proof) { unverified.push(`managed:dashboard ${g.key} (the managed group keeps no original declaration or proof to check)`); return; }
  const publication = g.publication && g.publication.state;
  if (publication === 'dispatching' || publication === 'unconfirmed') unverified.push(`managed:dashboard ${g.key} (its publication is not confirmed: ${publication})`);
  let live;
  try {
    live = await read.declaredDashboard(g.root.id);
  } catch (error) {
    add('managed-dashboard', name, false, String((error && error.message) || error));
    return;
  }
  const asRead = { art: live && live.artifact, languageCode: live && live.languageCode };
  const language = unmarkedLanguage(g, asRead.art, asRead.languageCode) !== null ? await buildLanguage() : undefined;
  const issues = verifyDeclaredDashboard({ dashboard: d, group: g, ...asRead, buildLanguage: language });
  add('managed-dashboard', name, issues.length === 0, issues.map((i) => `${i.code}: ${i.message}`).join('; '));
}
// One committed rule group the spec still declares, held to its last proof and its declaration (verifyDeclaredRule) over a fresh read of
// the bound rule. `read.declaredRule(id)` answers { artifact }. A group that keeps no declaration state or no proof proves nothing verify
// can check, so it is listed as unverified, never passed.
async function verifyManagedRule(rule, g, read, { add, unverified }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredRule !== 'function') { unverified.push(`managed:rule ${g.key} (this reader cannot read a business rule by id)`); return; }
  if (!g.declaration || !g.declaration.rule || !g.declaration.nodes || !g.proof) { unverified.push(`managed:rule ${g.key} (the managed group keeps no declaration or proof to check)`); return; }
  let live;
  try {
    live = await read.declaredRule(g.root.id);
  } catch (error) {
    add('managed-rule', name, false, String((error && error.message) || error));
    return;
  }
  const issues = verifyDeclaredRule({ rule, group: g, art: live && live.artifact });
  add('managed-rule', name, issues.length === 0, issues.map((i) => `${i.code}: ${i.message}`).join('; '));
}
// One committed process flow group the spec still declares, held to its last proof and its declaration (verifyDeclaredBpf) over a fresh
// read of the bound flow. `read.declaredBpf(id)` answers { artifact }. A group that keeps no declaration state or no proof proves nothing
// verify can check, so it is listed as unverified, never passed.
async function verifyManagedBpf(flow, g, read, { add, unverified }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredBpf !== 'function') { unverified.push(`managed:bpf ${g.key} (this reader cannot read a business process flow by id)`); return; }
  if (!g.declaration || !g.declaration.flow || !g.declaration.applied || !g.proof) { unverified.push(`managed:bpf ${g.key} (the managed group keeps no declaration or proof to check)`); return; }
  let live;
  try {
    live = await read.declaredBpf(g.root.id);
  } catch (error) {
    add('managed-bpf', name, false, String((error && error.message) || error));
    return;
  }
  const issues = verifyDeclaredBpf({ flow, group: g, art: live && live.artifact });
  add('managed-bpf', name, issues.length === 0, issues.map((i) => `${i.code}: ${i.message}`).join('; '));
}

/**
 * Configuration and the managed manifest groups (declared forms, dashboards, rules and process flows).
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerManaged(ctx) {
  const { spec, read, opts, plan, formIdentity, readBoundFormId, subgridViewIdentity } = ctx;

  // The configuration kinds: one check per declared item and aspect (definition, binding, value, implementation, publication, version),
  // in declaration order. A Custom API whose implementation is not proven (no plug-in type: a scaffold) is reported as unverified, not as
  // missing - the API is deployed; whether it runs is not something a read can prove. A reader without the getter says so. Under
  // `configurationIdentity: "stable-v1"` the getter reads each item at the id the workspace's binding store holds (`opts.managedManifest`),
  // and an item whose attempt is still pending (managed-settlement-pending) proves nothing yet: it is unverified, never a pass.
  if (require('../contract/configuration-artifacts.js').usesConfiguration(spec)) {
    plan.section(async ({ add, unverified }) => {
      if (!read || typeof read.configuration !== 'function') {
        unverified.push('configuration (this reader cannot read configuration items)');
        return;
      }
      for (const c of await read.configuration(spec, opts.configurationBindings, opts.managedManifest)) {
        const name = `${c.kind} ${c.key}: ${c.name}`;
        if (c.ok) add('configuration', name, true);
        else if (c.code === 'CUSTOM_API_IMPLEMENTATION_UNPROVEN' || c.code === 'managed-settlement-pending') unverified.push(`configuration:${name} (${c.code})`);
        else add('configuration', name, false, `${c.code}${Array.isArray(c.fields) && c.fields.length ? ` (${c.fields.join(', ')})` : ''}`);
      }
    });
  }

  // The managed bindings of this workspace (`opts.managedManifest`: managed-bindings.js managedManifestView, read-only). A committed view or
  // chart group is held to the row it is bound to, by a fresh read of the service by that id - the name checks above cannot tell a namesake
  // from the bound row. A group with an attempt still pending, or one whose stored record is not usable, proves nothing yet: it is listed as
  // unverified, never as a pass or a failure. Verify only reads: nothing here writes, binds, clears a debt or publishes.
  //
  // A committed FORM group the spec still declares (forms[].reconcile "declared") is held to its declaration and its last proof by the
  // form helper's own oracle (engine/features/forms/form-layout-reconcile.js verifyDeclaredForm): a fresh read of the form by the bound id through a
  // throwaway workspace (`read.declaredForm`, never the build's local copy), every declared field, section, span, flag, handler and host,
  // and every child the group proved still what and where it was proved. It needs the group's consumer state, which the manifest view
  // leaves out: host/declared-form-io.js readVerifyManifest adds it from the same discovery. One the spec no longer declares is held to
  // its bound id, like a view.
  //
  // A committed DASHBOARD group the spec still declares (dashboards[].reconcile "declared") is held to its last proof and its declaration
  // by the dashboard helper's one read-only projection (host/declared-dashboard-io.js verifyDeclaredDashboard): a fresh read of the
  // dashboard by the bound id through a throwaway workspace (`read.declaredDashboard`), its root and seed, every managed tile once, both
  // proof hashes, and the spec's declaration against the one the group settled. One the spec no longer declares is held to its bound id.
  //
  // A committed business RULE group the spec still declares (businessRules[].reconcile "declared") is held to its last proof and its
  // declaration (host/declared-rule-io.js verifyDeclaredRule): a fresh read of the rule by the bound id through a throwaway workspace
  // (`read.declaredRule`), its whole body and state against the proof's hash, and the spec's declaration against the one the group has
  // applied. One the spec no longer declares is held to its bound workflow id.
  //
  // A committed business PROCESS FLOW group the spec still declares (businessProcessFlows[].reconcile "declared") is held the same way
  // (host/declared-bpf-io.js verifyDeclaredBpf): a fresh read of the flow by the bound id (`read.declaredBpf`), its whole body, stages, steps
  // and state against the proof's hash, and the spec's declaration against the stages and steps the group holds and the one it has
  // applied. One the spec no longer declares is held to its bound workflow id.
  const managedManifest = opts.managedManifest;
  if (managedManifest && (managedManifest.groups.length || managedManifest.pending.length || managedManifest.invalid.length)) {
    plan.section(async ({ add, unverified }) => {
      for (const p of managedManifest.pending) unverified.push(`managed:${p.family} ${p.key} (${p.code})`);
      for (const p of managedManifest.invalid) unverified.push(`managed:${p.family} ${p.key} (${p.code || 'managed-binding-group-invalid'})`);
      const tables = { view: ['savedquery', 'savedqueryid'], chart: ['savedqueryvisualization', 'savedqueryvisualizationid'], form: ['systemform', 'formid'], dashboard: ['systemform', 'formid'], rule: ['workflow', 'workflowid'], bpf: ['workflow', 'workflowid'] };
      const declaredForms = declaredFormsByKey(spec);
      const declaredDashboards = declaredDashboardsByKey(spec);
      // Read only when a committed rule group is there: the rule helper loads the creates catalog (host/declared-rule-io.js).
      const declaredRules = declaredFeatureOn('rules') && managedManifest.groups.some((g) => g.family === 'rule') ? declaredRulesByKey(spec.businessRules) : new Map();
      // Likewise a committed flow group: the flow helper loads the creates catalog too (host/declared-bpf-io.js).
      const declaredBpfs = declaredFeatureOn('bpf') && managedManifest.groups.some((g) => g.family === 'bpf') ? declaredBpfsByKey(spec.businessProcessFlows) : new Map();
      for (const g of managedManifest.groups) {
        const t = tables[g.family];
        if (!t) continue;
        if (g.family === 'form' && declaredForms.has(g.key)) {
          await verifyManagedForm(spec, declaredForms.get(g.key), g, read, { add, unverified, formIdentity, readBoundFormId, viewIdentity: subgridViewIdentity });
          continue;
        }
        if (g.family === 'dashboard' && declaredDashboards.has(g.key)) {
          await verifyManagedDashboard(declaredDashboards.get(g.key), g, read, {
            add, unverified,
            buildLanguage: () => resolveLanguageCode({ provision: typeof read.queryRecords === 'function' ? { queryRecords: (...args) => read.queryRecords(...args) } : undefined, spec, languageCode: opts.preResolvedLanguageCode || opts.languageCode, undetermined: () => null }),
          });
          continue;
        }
        if (g.family === 'rule' && declaredRules.has(g.key)) {
          await verifyManagedRule(declaredRules.get(g.key), g, read, { add, unverified });
          continue;
        }
        if (g.family === 'bpf' && declaredBpfs.has(g.key)) {
          await verifyManagedBpf(declaredBpfs.get(g.key), g, read, { add, unverified });
          continue;
        }
        if (!read || typeof read.queryRecords !== 'function') { unverified.push(`managed:${g.family} ${g.key} (this reader cannot read by id)`); continue; }
        let rows = [];
        let readError = null;
        try {
          rows = await read.queryRecords(t[0], { select: [t[1]], filter: `${t[1]} eq ${odataGuid(g.root.id)}`, top: 1 });
        } catch (error) {
          readError = error;
        }
        // Present only when the row answered IS the bound row: a reader that answers some other row (a filter it did not apply) is not
        // evidence the bound id exists.
        const boundId = String(g.root.id || '').toLowerCase().replace(/^\{|\}$/g, '');
        const row = rows && rows[0];
        const same = !!row && String(row[t[1]] || '').toLowerCase().replace(/^\{|\}$/g, '') === boundId;
        add(`managed-${g.family}`, `${g.key} (${g.root.id})`, same, readError ? String(readError.message || readError) : row && !same ? 'the read answered another row than the bound id' : '');
      }
    });
  }
}

module.exports = { registerManaged };
