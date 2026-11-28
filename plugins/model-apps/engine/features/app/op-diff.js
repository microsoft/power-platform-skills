'use strict';

// Read-only destructive-operation classifier for the app-builder safety gate. Given the spec plus
// READ-ONLY discovered state (collision result, deployed explicit-layout forms, deployed app sitemap)
// and — for teardown — the steps of the teardown plan, it classifies the ops an apply WOULD perform and
// surfaces the DESTRUCTIVE ones so the caller can fail closed unless --allow-destructive is set. This
// module performs NO I/O and holds NO SDK handle: the caller fetches state read-only and passes it in,
// keeping classification pure and offline-testable. See docs/app-builder-design.md §11
// (safety/autopilot) and §14 (additive commands/dashboards).
//
// It REUSES the existing single sources of truth rather than reimplementing them:
//   - formFieldLogicals (artifact-intent.js) — the exact field-logical set a form places, so a removal
//     here is the same set reconcileForm prunes (sdk-build.js:707-733).
//   - planTeardown (scripts/lib/sdk-teardown.js) — the ordered destructive delete plan, reused verbatim as the
//     teardown op set (so the gate and the engine can never disagree about what will be deleted). The plan is
//     built by the Node teardown, so a teardown-mode caller hands its steps in as `opts.teardownPlan`;
//     scripts/lib/op-diff.js does that for every caller that asks for teardown mode.
const { formFieldLogicals } = require('../forms/artifact-intent.js');

// Walk a sitemap CONTAINER ({ areas: [{ groups: [{ subAreas: [...] }] }] }) — the shape both the spec's
// `appShell` and a deployed app's structured `.siteMap` use (built by appDef, sdk-build.js:486-527, and
// fetched+rewritten by the app-shell reconcile, sdk-build.js:999-1010). Return the id-comparable
// navigation targets only: entity subareas as `entity:<logical>` and URL subareas as `url:<url>`.
// Dashboard / generative-page subareas are OMITTED in v1 — they have no stable pre-deploy identity to
// compare read-only, so a spec/deployed diff on them would be noise (design §11 v1 scope).
function sitemapTargets(container) {
  const out = [];
  for (const area of (container && container.areas) || []) {
    for (const group of (area.groups) || []) {
      for (const sub of (group.subAreas) || []) {
        if (sub && sub.entity) out.push(`entity:${String(sub.entity).toLowerCase()}`);
        else if (sub && sub.url) out.push(`url:${sub.url}`);
      }
    }
  }
  return out;
}

// The field logicals an EXPLICIT-layout form would remove from its deployed counterpart. Mirrors the
// reconcileForm prune (sdk-build.js:707-733): only an explicit layout prunes; an auto layout is purely
// additive and never removes, so it can never be destructive. `def` is a compiled form intent
// (compileFormIntent); `deployedForm` is the fetched deployed form. Never counts the primary field
// (reconcile never prunes it). Returns [] for an auto layout, prune:false, or when nothing is removed.
function formRemovals(deployedForm, def) {
  // Keep the read-only classifier tied to the engine's own destructive gate: sdk-build.js only enters
  // the prune pass for explicit layouts whose compiled intent has `__prune !== false`.
  if (!def || !def.__explicitLayout || def.__prune === false) return [];
  const want = new Set(formFieldLogicals(def));
  const primary = def.__primaryField;
  const removed = [];
  for (const logical of formFieldLogicals(deployedForm || {})) {
    if (primary && logical === primary) continue;
    if (!want.has(logical)) removed.push(logical);
  }
  return removed;
}

// Classify the destructive ops an apply WOULD perform against the discovered state. Returns
// { destructive: [{ kind, label, detail }], hasDestructive }. `kind` is one of:
//   'app-collision'      — an app already exists under our unique name. Reusing it rewrites its sitemap
//                          and components (sdk-build.js:999-1010) — a destructive overwrite the caller
//                          must authorize when unattended (design §11). Solution existence is NORMAL and
//                          never flagged here.
//   'form-field-removal' — an explicit-layout form would prune fields off the deployed form.
//   'sitemap-removal'    — the app sitemap rewrite would drop an entity/URL subarea present today.
//   'app-main-forms-removal' — app.mainFormsOnUpdate "exact" on an app that exists today: the push takes the
//                          table's other Main forms out of the app's membership (no form is deleted). One op
//                          per table listed in app.mainForms; nothing is read to list them, so the op names
//                          the scope, not the forms.
//   'teardown'           — a planTeardown delete step (opts.teardown mode only).
// `opts.teardown === true` switches to teardown mode: every step of `opts.teardownPlan` is destructive.
function classifyOps(spec, discovered = {}, opts = {}) {
  const destructive = [];

  if (opts.teardown) {
    // A teardown mode without the plan cannot classify anything, and an empty answer would read as "nothing destructive".
    if (!Array.isArray(opts.teardownPlan)) throw new TypeError('classifyOps: teardown mode needs opts.teardownPlan, the steps of planTeardown(spec)');
    // Teardown is wholly destructive by construction — reuse the pure plan verbatim.
    for (const step of opts.teardownPlan) {
      destructive.push({ kind: 'teardown', label: step.label, detail: step.phase });
    }
    return { destructive, hasDestructive: destructive.length > 0 };
  }

  const col = discovered.collision;
  if (col && col.appExists) {
    destructive.push({
      kind: 'app-collision',
      label: `app "${col.appUnique || (spec.app && spec.app.name) || ''}" already exists`,
      detail: 'reusing it rewrites its sitemap and app components',
    });
  }

  for (const f of discovered.forms || []) {
    const removed = formRemovals(f.deployedForm, f.def);
    if (removed.length) {
      destructive.push({ kind: 'form-field-removal', formId: f.formId, label: f.label, fields: removed, detail: `removes field(s): ${removed.join(', ')}` });
    }
  }

  if (discovered.sitemap) {
    const want = new Set(discovered.sitemap.wantTargets || []);
    const dropped = (discovered.sitemap.deployedTargets || []).filter((t) => !want.has(t));
    if (dropped.length) {
      destructive.push({ kind: 'sitemap-removal', label: 'app sitemap', targets: dropped, detail: `drops navigation target(s): ${dropped.join(', ')}` });
    }
  }

  // A NEW app holds nothing to take out, so "exact" removes nothing there; on an existing app it is a removal from
  // its membership, gated like the other removals.
  if (col && col.appExists) destructive.push(...exactMainFormsRemovals(spec));

  return { destructive, hasDestructive: destructive.length > 0 };
}

// The 'app-main-forms-removal' ops of app.mainFormsOnUpdate "exact", one per table listed in app.mainForms, whether or
// not the app exists: the caller knows that (classifyOps from its collision probe, the build's dry run from its live plan).
function exactMainFormsRemovals(spec) {
  const app = spec && spec.app;
  if (!app || app.mainFormsOnUpdate !== 'exact' || !app.mainForms || typeof app.mainForms !== 'object') return [];
  return Object.keys(app.mainForms).map((table) => {
    const logical = table.toLowerCase();
    return {
      kind: 'app-main-forms-removal',
      key: `app.mainForms.${logical}`,
      label: `app Main forms of ${logical}`,
      detail: `removes other Main forms of ${logical} from the app's membership; no form is deleted`,
    };
  });
}

module.exports = { classifyOps, sitemapTargets, formRemovals, exactMainFormsRemovals };
