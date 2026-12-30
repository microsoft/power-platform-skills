'use strict';
// One attempt's run state, part 4: what is left incomplete, the theme, what was saved or described, and the fresh reads.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { markFreshTable, isFreshTableReadLag } = require('../../transport/retry-policy.js');
const { declaredViewKey } = require('../../managed/view-reconcile.js');

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupNotes(run) {
  const { spec, opts, ops, provision, has, runner, result, appPublication } = run;
  // Work the maker asked for that the build could not finish or prove (an exact Main-form list Dataverse did not read back,
  // a publication still owed). Collected while the phases run, so one such entry never cuts the rest of the build short,
  // and turned into ONE halt after the last phase (below): never a warning only. The change is saved; the halt is
  // RETRY.NEVER because running the same attempt again cannot prove it - the maker re-runs once the cause is cleared.
  // An app's component pin that stays unconfirmed is recorded here too, but stops the build at once (run-publish-app.js
  // pinUnconfirmedHalt): its halt carries this list, earlier entries included.
  const incomplete = [];
  run.incomplete = incomplete;
  const markIncomplete = (entry) => { incomplete.push(entry); };
  run.markIncomplete = markIncomplete;

  // app.theme (Preview): the app's theme, set once per build on the header-less `provision` SDK (made with `themeReads` by
  // build-model-app.js), through engine/features/app/app-theme.js - required only here, so a spec without a theme never loads it.
  // The apply and the verify below are one theme run (themeRunOf: what the apply left unknown, the proven row key and
  // membership carry to the verify), read through a theme read view of that SDK per operation (host/app-theme-reads.js). The theme's
  // app publication is QUEUED on appPublication, never made here, so it must run BEFORE the app publication that is to pay it:
  //   existing app       in the app step, before either of its publishes and before the pages finalizer's;
  //   new app            after its create, whose own publication came first and cannot pay a later edit: the theme is paid by
  //                      the next app publication (the pages finalizer, phase 8's) or, failing those, by the flush at the end;
  //   pages-first app    inside createAppWithPages, once the app exists (the same payers as a new app);
  //   pages finalizer    before its publish, as a fallback that finds the theme already applied.
  // Done once (`themeDone`), and only after a real app id and a finished operation. A refused or unknown theme ends the build
  // (APP_THEME_INCOMPLETE, never retried: app-theme.js appThemeIncomplete); what was saved is kept in result.created.appTheme.
  const declaresTheme = Boolean(spec.app) && spec.app.theme !== undefined && has('app-shell');
  run.declaresTheme = declaresTheme;
  run.themeDone = false;
  run.themeAppId = null;
  // Kept per SDK, not per attempt: a whole-build retry with the same SDK keeps what the theme proved (app-theme-reads.js). On the engine route the run is the lease's theme port's, per base across leases; a lease with none hands no run (the feature refuses), never the SDK's.
  // On the ambient route it is the composition's (engine/ports/writer.js WRITER_DEFAULTS themeRun), asked here, where the build looked it up before.
  const themeRunOf = () => (ops ? ops.theme && ops.theme.open('provision') : run.defaults.themeRun(provision));
  run.themeRunOf = themeRunOf;
  const ensureThemeApplied = async (appId) => {
    if (!declaresTheme || run.themeDone || !appId) return;
    await runner.run('app-shell', 'app theme (Preview)', async () => {
      const { applyDeclaredAppTheme, isComplete, appThemeIncomplete } = require('../../features/app/app-theme.js');
      const applied = await applyDeclaredAppTheme(spec, {
        sdk: provision, themeRun: themeRunOf(), appId, publication: appPublication, creates: opts.creates,
        publisherPrefix: spec.solution && spec.solution.publisherPrefix, solution: spec.solution && spec.solution.uniqueName,
      });
      result.created.appTheme = applied;
      if (!isComplete(applied)) throw appThemeIncomplete(applied);
      return applied;
    });
    run.themeDone = true;
    run.themeAppId = appId;
  };
  run.ensureThemeApplied = ensureThemeApplied;

  // The names of what this run CREATED on each table (`view Open Tickets`, `form Ticket`, `chart By Area`), and of a
  // chart whose description it wrote - labels only. A created artifact is as unpublished as a reconciled one, but a
  // create defers no publish into `owed.tables` (only the reconcile, event-wiring and quick-view paths and the
  // default-view enrichment do), so on a first build a table's record held no more than what those left (its default
  // views, a quick view's placement, a form's event wiring) and a failed publish read as if only those were not live.
  // These names deliberately stay OUT of `owed.tables`: that record is what a halted build publishes, and a created
  // artifact in it would make a halt publish tables it has never published. Phase 8 reads them (forTable) to
  // complete the label of the table's one publish; no request, read or write depends on them.
  const savedOnTable = new Map();
  run.savedOnTable = savedOnTable;
  const noteSaved = (entityLogical, name) => {
    const logical = String(entityLogical || '').toLowerCase();
    if (!logical) return;
    if (!savedOnTable.has(logical)) savedOnTable.set(logical, new Set());
    savedOnTable.get(logical).add(name);
  };
  run.noteSaved = noteSaved;
  // The charts whose DESCRIPTION this run wrote, by table: a PATCH of the saved row, which only a publish of its table makes live. `savedOnTable` names
  // such a chart `chart <name>`, the same as one this run created; the warning for a refused pre-app publish (describePreAppRefusal) says which it was.
  const describedCharts = new Map();
  run.describedCharts = describedCharts;
  const noteDescribed = (entityLogical, name) => {
    const logical = String(entityLogical || '').toLowerCase();
    if (!logical) return;
    if (!describedCharts.has(logical)) describedCharts.set(logical, new Set());
    describedCharts.get(logical).add(name);
  };
  run.noteDescribed = noteDescribed;
  // The declared views this run settled through the binding store and proved as they are (the planner answered noChange for a row
  // the store binds, nothing was saved), as `<table>` -> Set of store keys. The publish phase used to ask for the table of EVERY declared view, changed or not, so a rebuild
  // that changed nothing on a stable app still republished each such table - shipping whatever else was saved there, by anyone. A
  // managed view owes its table a publish only through its store debt (managedTables.owedTables), which the phase pays anyway; so a
  // table is no longer asked for on account of a view listed here. Every other reason to publish it - a form, a chart this run wrote,
  // a deferred reconcile, a debt, a view not listed here - still asks for it. Only views; no request depends on it otherwise.
  const unchangedManagedViews = new Map();
  const noteUnchangedManagedView = (entityLogical, key) => {
    const logical = String(entityLogical || '').toLowerCase();
    if (!logical) return;
    if (!unchangedManagedViews.has(logical)) unchangedManagedViews.set(logical, new Set());
    unchangedManagedViews.get(logical).add(key);
  };
  run.noteUnchangedManagedView = noteUnchangedManagedView;
  const viewAsksForTable = (v) => !(v && v.reconcile === 'declared' && (unchangedManagedViews.get(String(v.entity).toLowerCase()) || new Set()).has(declaredViewKey(v)));
  run.viewAsksForTable = viewAsksForTable;
  // The fresh-table reads, over the tables this build created and the caller's retry of a lagging read: both are attempt-state
  // members the fresh-table-reads step sets after the solution steps (where they were always read from the options), so these
  // closures, called only by later steps, read them from there.
  const freshMark = (err, table) => {
    const logical = typeof table === 'string' ? table.toLowerCase() : '';
    return logical && run.attemptState.createdTables.has(logical) ? markFreshTable(err, logical) : err;
  };
  const readAgain = async (err, table) => {
    // Read off the member first, so the caller's retry is called as the plain function it always was (no receiver).
    const { retryFreshRead } = run.attemptState;
    return Boolean(retryFreshRead) && isFreshTableReadLag(err) && (await retryFreshRead(err, String(table).toLowerCase())) === true;
  };
  const readFresh = async (table, read) => {
    for (;;) {
      try {
        return await read();
      } catch (err) {
        const marked = freshMark(err, table);
        if (!(await readAgain(marked, table))) throw marked;
      }
    }
  };
  run.readFresh = readFresh;
  // A planner keeps a failed read by value, as an `unknown` finding whose (non-enumerable) cause is the read's own failure
  // (reconcile-common.js readFailure); a plan holding one sends nothing when applied. `planFresh` plans again, in place, while that
  // failure is the lag of a table this invocation created and the allowance lasts; once it is spent the plan is returned as it is, and
  // `throwFreshLag` throws that failure after the (empty) apply instead of settling the finding - settled, it would be a final stop
  // that hides the service's answer. Any other unknown settles exactly as before.
  const freshLagOf = (table, r) => {
    for (const u of (r && r.unknown) || []) {
      if (u && u.cause && isFreshTableReadLag(freshMark(u.cause, table))) return u.cause;
    }
    return null;
  };
  const planFresh = async (table, plan) => {
    for (;;) {
      const p = await plan();
      const lag = freshLagOf(table, p);
      if (!lag || !(await readAgain(lag, table))) return p;
    }
  };
  run.planFresh = planFresh;
  const throwFreshLag = (table, r) => {
    const lag = freshLagOf(table, r);
    if (lag) throw lag;
  };
  run.throwFreshLag = throwFreshLag;
  // The field security profiles, after the columns are secured and before any sample data (provisionFieldSecurityProfiles). A spec
  // that declares none takes no step and sends nothing.
  const fieldSecurityIds = new Map();
  run.fieldSecurityIds = fieldSecurityIds;
}

module.exports = { setupNotes };
