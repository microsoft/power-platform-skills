'use strict';
// Reconcile an App Spec against a DEPLOYED app: for every declared entity/column/view/chart/form and
// every sitemap subarea (+ icon), check whether it actually exists server-side. Catches silent
// partial builds. Pure/testable: `read` provides the server lookups; `verifySpec` returns
// { ok, checks:[{kind,name,present,detail}], missing:[...] } and, only when a check could not be decided
// (neither a pass nor a failure), `unverified: ["<kind>:<name> (<reason>)"]`. A passing check may also carry a `note` that
// qualifies what it proves (a same-named declared view present only as a distinct row, not attributed to its key: #845), and, in the verify a
// build ends with (`opts.insideBuild`), a `warning`: what the verify command would fail on and the build neither caused nor repairs.

const { resolveSurfaces } = require('../contract/surface-resolver.js');
const { formOrderSpecOf, isMainForm, selectDefaultForm } = require('../contract/form-order.js');
const { VERIFY_CONCURRENCY, makeCheckPlan } = require('./check-plan.js');
const { portsOnUse } = require('../support/required-ports.js');
const { registerEntities, registerRelationships } = require('./table-checks.js');
const { registerBindingIdentity } = require('./binding-identity.js');
const { registerViews } = require('./view-checks.js');
const { registerCharts } = require('./chart-checks.js');
const { registerDashboards } = require('./dashboard-checks.js');
const { registerForms } = require('./form-checks.js');
const { registerFormLabels } = require('./form-label-checks.js');
const { registerCommands } = require('./command-checks.js');
const { registerProcessFlows } = require('./process-flow-checks.js');
const { registerAppShell } = require('./app-checks.js');
const { registerPages } = require('./page-checks.js');
const { registerSecurity } = require('./security-checks.js');
const { registerAi } = require('./ai-checks.js');
const { registerManaged } = require('./managed-checks.js');

// The pass is pure over what it is handed: `read` (every server lookup; the pass sends nothing else, so it is read-only) and the
// host's ports, taken at the start of each pass (engine/support/required-ports.js portsOnUse: a port missing is a PORT_MISSING
// TypeError before the pass reads anything):
//   pageRefs.extractNavTargets(code), pageRefs.strayPageRefs(code)   the navigation targets and stray page references of a page's
//                                                                    code (engine/features/pages/pageref-resolver.js over the host's
//                                                                    TypeScript views);
//   webResources.contentState(webResource, appDir, liveContent)       whether a deployed web resource holds the spec's content
//                                                                    (engine/features/web-resources/web-resource-content.js over the
//                                                                    host's files);
//   aiSettings.proveAppOverride(read, appModuleId, setting, budget)   the app-scope AI setting's proof
//                                                                    (engine/features/app/ai-app-settings.js over the host's wait);
//   loadStableViewIdentity()                                          the build's stable view identity (`stableViewIdentityFor`),
//                                                                    called where a pass first needs it - only a spec with stable
//                                                                    create identities - so a verify loads nothing of the build
//                                                                    otherwise.
const VERIFY_PORTS = Object.freeze({
  pageRefs: Object.freeze(['extractNavTargets', 'strayPageRefs']),
  webResources: Object.freeze(['contentState']),
  aiSettings: Object.freeze(['proveAppOverride']),
  loadStableViewIdentity: null,
});

/**
 * @param {object} ports - see VERIFY_PORTS
 * @returns {Readonly<{ verifySpec: (spec: object, read: object, opts?: object) => Promise<object> }>}
 */
function createVerifySpec(ports) {
  const take = portsOnUse('verifySpec', ports, VERIFY_PORTS);
  // The PER-APP setting each AI feature writes lives in engine/features/app/ai-app-settings.js, together with the
  // flag-resolution and override-proof helpers the BUILD uses - see that module for why one source of
  // truth matters here (ai-checks.js).

  // `opts.proofAttempts` / `opts.proofDelayMs` tune the app-scope override retry (see the ai-feature
  // block below). They exist so tests can drive the absent path without paying real backoff; the
  // defaults are the budget the build's own proof after a publish shares (AI_PROOF_BUDGET).
  //
  // `opts.languageCode` / `opts.preResolvedLanguageCode` are the language the BUILD wrote its labels in, as the
  // build holds it: its `--language-code` flag, and the language its SDK was made for (which is what every
  // label was written in). A form's string tab and section labels are held to it, ahead of the spec's
  // `languageCode` and the organization's base language (see `authoringLanguage`).
  async function verifySpec(spec, read, opts = {}) {
    const taken = take('pageRefs', 'webResources', 'aiSettings', 'loadStableViewIdentity');
    if (read && typeof read.beginVerificationPass === 'function') read.beginVerificationPass();
    // Every check below is a task of this plan and reports into its own buffers (see makeCheckPlan), which
    // are joined at the end in the order the tasks are listed - the order the checks were always reported in.
    // The section bodies keep the indentation they had when they ran one after another, so this reads as
    // additions around unchanged code.
    if (opts.concurrency !== undefined && (!Number.isInteger(opts.concurrency) || opts.concurrency < 1)) {
      throw new Error(`verify concurrency must be a positive integer (got ${JSON.stringify(opts.concurrency)})`);
    }
    const plan = makeCheckPlan(opts.concurrency === undefined ? VERIFY_CONCURRENCY : opts.concurrency);
    // Artifacts the BUILD reported as impossible on this environment, keyed `entity|name`. Supplied by
    // the caller because verify is also runnable standalone, where no build result exists - in that
    // case the set is empty and every declared rule is checked, which is the right default: absent a
    // build's own report, "not deployed" is the honest verdict.
    const environmentSkippedRules = new Set(
      ((opts.environmentSkipped && opts.environmentSkipped.businessRules) || []).map((k) => String(k)));
    // The phases the invocation actually ran, when it ran a SUBSET. A `--changed-only` fast apply runs
    // `phases: ['pages']`, so the business-rules loop never executes and `skipped.businessRules` comes
    // back empty - which made the skip list above useless on exactly the runs that need it most, and
    // reported every rule as missing on an environment that can never host one.
    //
    // Scoped to business rules on purpose. Business rules are the only artifact class that can be
    // PERMANENTLY absent through no fault of the run; everything else is absent because something
    // failed or has not been built yet, which is precisely what verify exists to report. Generalising
    // this would turn "verify is spec-complete regardless of --phases" into "verify checks whatever
    // this run happened to touch", and the failure mode of getting THAT wrong is a verify that
    // silently checks nothing.
    const ranPhases = Array.isArray(opts.phases) ? new Set(opts.phases) : null;
    const businessRulesPhaseRan = !ranPhases || ranPhases.has('business-rules');
    // Two DIFFERENT reasons a check was not performed, kept apart because they warrant opposite
    // messages. Reporting a phase that simply did not run as "this environment cannot host it" tells
    // an operator on a perfectly healthy environment that their environment is broken - and on the
    // normal `--changed-only` fast-apply path that would be wrong every single time. A THIRD thing is
    // neither: a check verify could not decide (`unverified` - the language a form's labels were written in
    // could not be established, or the form's read does not carry it). It is not a pass and it is not a failure, so it is listed apart and never
    // counted in `checks` or `missing`. (Each task collects its own `environmentSkipped` / `phaseSkipped` /
    // `unverified`; the plan joins them in report order.)

    const selectedDefaultForms = new Map();
    // The spec's Main forms the build promotes and orders, per table. A declared form (forms[].reconcile "declared") is not one of
    // them: the build sets neither its default flag nor its order (engine/contract/form-order.js formOrderSpecOf, the rule the build applies),
    // so no default-form, sibling or form-order check expects either of it; its own managed check holds its layout.
    const orderSpec = formOrderSpecOf(spec);
    const declaredMainFormsByEntity = new Map();
    for (const f of orderSpec.forms || []) {
      if (!isMainForm(f)) continue;
      const entity = String(f.entity || '').toLowerCase();
      if (!entity) continue;
      if (!declaredMainFormsByEntity.has(entity)) declaredMainFormsByEntity.set(entity, []);
      declaredMainFormsByEntity.get(entity).push(f);
    }
    // Mirror the BUILD's choice exactly (engine/contract/form-order.js `selectDefaultForm`, which sdk-build.js
    // promotes): an explicit `isDefault` or `mainFormOrder` on any table, the first-Main-form fallback
    // only on a table the spec owns. Asserting `isdefault` for a table the build deliberately never
    // promotes would make `--verify` permanently unsatisfiable for any spec that puts a Main form on
    // `account`, `contact`, or an `existing: true` table without choosing its default.
    for (const entity of declaredMainFormsByEntity.keys()) {
      const chosen = selectDefaultForm(orderSpec, entity);
      if (chosen) selectedDefaultForms.set(entity, chosen.form);
    }

    // The families, in the order the report lists their checks (each registers its checks on `plan` and answers what later
    // families read; see each module).
    // What the verify command's own reader keeps for its warnings (setting-reads.js); a build hands none, and nothing is said of settings.
    const seen = opts.seen || null;
    const ctx = { spec, read, opts, plan, seen, selectedDefaultForms, orderSpec, declaredMainFormsByEntity, ranPhases, environmentSkippedRules, businessRulesPhaseRan, ports: taken };
    Object.assign(ctx, registerEntities(ctx));
    Object.assign(ctx, registerBindingIdentity(ctx));
    Object.assign(ctx, registerViews(ctx));
    Object.assign(ctx, registerCharts(ctx));
    Object.assign(ctx, registerDashboards(ctx));
    Object.assign(ctx, registerForms(ctx));
    Object.assign(ctx, registerRelationships(ctx));
    Object.assign(ctx, registerFormLabels(ctx));
    Object.assign(ctx, registerCommands(ctx));
    Object.assign(ctx, registerProcessFlows(ctx));
    Object.assign(ctx, registerAppShell(ctx));
    Object.assign(ctx, registerPages(ctx));
    Object.assign(ctx, registerSecurity(ctx));
    Object.assign(ctx, registerAi(ctx));
    Object.assign(ctx, registerManaged(ctx));
    const { unableToRunNow } = ctx;

    // Every check above is registered and none has run yet: run them. The reads overlap (at most
    // `concurrency` at a time); the report below does not depend on which answered first.
    //
    // A page read the pass gave up on (see makeCheckPlan) can still be running when the pass ends: a request already sent
    // finishes on its own, and a read still to start would begin behind a pass that no longer needs it. So the reader is asked
    // to end what it started - to start no more page reads - before the pass returns, or throws, whichever it is, because a
    // verify CLI exits the moment it does. Best-effort: nothing it throws may replace the outcome of the pass.
    let ran;
    try {
      ran = await plan.run();
    } finally {
      if (plan.abandonedReads() && read && typeof read.endPageReads === 'function') {
        try { await read.endPageReads(); } catch { /* the pass's own outcome stands */ }
      }
    }
    const { checks, environmentSkipped, phaseSkipped, unverified } = ran;
    // What the spec states of things that are there and the environment has otherwise (setting-checks.js): warnings only.
    if (seen) {
      const settings = require('./setting-checks.js').settingChecks(spec, seen);
      checks.push(...settings.checks);
      unverified.push(...settings.unverified);
    }
    const add = (kind, name, present, detail) => checks.push({ kind, name, present: !!present, detail: detail || '' });
    await ctx.checkServedAgain({ add, unverified }); // the form order of a table whose first form was not served yet (form-checks.js)

    // JTBD rollup - translates a technical failure into the business impact it caused. Every other
    // check answers "is this artifact deployed?"; this one answers "can this persona still do this
    // job?".
    //
    // Deliberately a PURE ROLLUP over checks already computed - no extra reads, so it costs nothing
    // and cannot fail independently. A job fails when a surface it names resolves to a spec artifact
    // whose own check failed. An UNRESOLVED surface is NOT failed here: it may name an out-of-the-box
    // artifact this spec never authors (see engine/contract/surface-resolver.js), and spec-lint already warns at
    // authoring time - failing it here would turn a plan-time smell into a deploy-time error.
    const failedNames = new Set(checks.filter((c) => !c.present).map((c) => String(c.name).toLowerCase()));
    if (failedNames.size) {
      // Each check kind names itself differently (a view is `<entity>.<name>`, a form/page/subarea is
      // its bare name, an entity is its schemaName), so a resolved surface is mapped to the candidate
      // check-name(s) its kind would have produced. Derived here rather than in the resolver because
      // the naming convention belongs to THIS file - a resolver that guessed it would silently rot
      // the moment a check kind renamed itself.
      const candidatesFor = (m) => {
        const name = String(m.name || '');
        if (m.kind === 'view') return [`${String(m.entity || '').toLowerCase()}.${name}`];
        if (m.kind === 'entity') return [String(m.entity || name)];
        return [name]; // form - page - subarea - dashboard
      };
      for (const r of resolveSurfaces(spec).resolved) {
        const broken = r.matches
          .flatMap(candidatesFor)
          .filter((n) => n && failedNames.has(n.toLowerCase()));
        if (broken.length) {
          add('job-surface', `${r.persona} \u2192 ${r.job}`, false, `surface "${r.surface}" is not deployed (${[...new Set(broken)].join(', ')})`);
        }
      }
    }

    const missing2 = checks.filter((c) => !c.present);
    // Keep unableToRun absent (undefined) on the normal path so existing callers and tests are unaffected.
    // `environmentSkipped` / `phaseSkipped` / `unverified` are likewise omitted when empty, for the same reason.
    return {
      ok: missing2.length === 0 && !unableToRunNow(),
      checks,
      missing: missing2,
      unableToRun: unableToRunNow() || undefined,
      ...(environmentSkipped.length ? { environmentSkipped } : {}),
      ...(phaseSkipped.length ? { phaseSkipped } : {}),
      ...(unverified.length ? { unverified } : {}),
    };
  }
  return Object.freeze({ verifySpec });
}

module.exports = { createVerifySpec, VERIFY_PORTS };
