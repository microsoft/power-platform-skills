'use strict';
// One attempt's saves that can meet a conflict (engine/features/app/save-conflict.js): the app's header and navigation, the columns of a table's
// default views, and the views and forms of the spec. A host without the port, and a run with no workspace, keep the copy of a refused save as before.

const { familiesOf } = require('../../support/sdk-families.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { mayHaveWritten } = require('../../support/push-facts.js');

const REFUSED = 'VERSION_CONFLICT';
const isRefused = (error) => !!error && error.code === REFUSED;
const declaredWaits = (type, id, name) => new BuildHalt(`Take "reconcile": "declared" out of the ${type} "${name}" and run the same command again: that build settles the change of it (${id}) that an earlier save met, or shows it. Then put it back. The ${type} was not changed: one that is reconciled as declared cannot be checked against that change.`, { phase: `${type}s`, code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });
const sameName = (one, other) => String(one).trim().toLowerCase() === String(other).trim().toLowerCase();
const isKept = (error, type) => !!error && error.code === 'LOCAL_EDITS_WOULD_BE_LOST' && error.type === type;

function setupSaveConflicts(run) {
  const { spec, opts, provision } = run;
  const port = opts.apply ? run.ports.saveConflicts : undefined;
  const workspaceDir = port ? run.ports.leases.workspaceOf(opts) : undefined;
  let opened = null;
  const conflicts = () => opened || (opened = port.open({ workspaceDir, environment: opts.env, approved: opts.authorizedOverwrite, warn: opts.warn, flags: opts.allowDestructive === true ? '--allow-destructive ' : '', languages: opts.provisionedLanguages }));
  const possible = !!(port && workspaceDir && opts.env);
  // Looked at again at each use while there is none: the build of another app in this workspace may write down a conflict of a view both use at any
  // moment. One look is one stat of the folder, and nothing is read or loaded for it.
  let there = false;
  const any = () => {
    if (!possible) return false;
    if (there) return true;
    try { there = port.any(workspaceDir); return there; } catch (error) {
      throw require('../../features/app/save-conflict.js').folderUnreadable(`save-conflicts in ${workspaceDir}`, error);
    }
  };

  // The views and forms this attempt has checked: a publish of their table puts nothing of them live that nobody was asked about (tablesWaiting below).
  const passed = (run.owed && run.owed.passed) || new Set();
  const done = new Set();
  // A build that was ended, or an older one, left an edited copy and no record of it: what is there now may be somebody's. With the publish phase nothing of a table is published before the build
  // has come to it. Without, a view publishes its table at once, so these copies are looked for once, before this run edits the first. One that cannot be read is the stop of the step that comes to it.
  let found = null;
  const left = () => {
    if (found) return found;
    found = [];
    if (possible && run.has && !(run.publish && run.has('publish'))) try {
      found = port.unsaved(workspaceDir).map(({ type, id, copy }) => ({ type, id, about: { table: String(copy.entityLogicalName || '').toLowerCase() } }));
    } catch { /* see above */ }
    return found;
  };
  // One guard per save, whose three calls do nothing until there is a conflict.
  const guardOf = (type, id, about) => {
    let guard = null;
    const open = () => guard || (guard = conflicts().guard(provision, type, id, about));
    return Object.freeze({
      isRefused: (error) => possible && isRefused(error),
      check: async () => { if (any()) await open().check(); else if (!left().length) return; passed.add(String(id).toLowerCase()); },
      settled: (...words) => { if (guard) guard.settled(...words); },
      end: async () => { if (guard) await guard.end(); },
      unanswered: (row) => open().unanswered(row),
      gone: () => open().gone(),
      refused: (...args) => { passed.delete(String(id).toLowerCase()); return open().refused(...args); },
    });
  };
  const appGuard = (id, name) => guardOf('app', id, { key: `app:${appUniqueName(spec)}`, label: () => `The app "${name}"`, about: { name } });
  // A copy an earlier run left with an edit it never sent: written down, and replaced by the server's.
  const take = async (type, id, about) => {
    if (!possible) return false;
    there = true;
    return conflicts().takeCopy(provision, type, id, about);
  };

  // What each form and view was sent last in this run (steps.js has the session tell it): { url, body } as the SDK hands it to the client,
  //   patch, 'https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(<id>)?$select=formid', { formxml: '<form ...>', name: 'Loan', ... }
  const sent = new Map();
  const heard = (verb, args) => {
    const row = String(verb).startsWith('patch') ? /\/(?:systemforms|savedqueries)\(([0-9a-f-]{36})\)(?:\?[^/]*)?$/i.exec(String(args[0])) : null;
    if (row) sent.set(row[1].toLowerCase(), args[1]);
  };
  const sentOf = (id) => (sent.has(String(id).toLowerCase()) ? require('../../transport/saved-row.js').sentRow(sent.get(String(id).toLowerCase())) : null);

  // A view or a form of the spec that exists. One guard for all its saves in the run. What an ordinary build asks of it is answered at once, with no promise:
  // one more turn here would change the order in which forms that are built side by side send their requests.
  const artifact = (type, id, def, definition) => {
    left();
    const table = String(def.entityLogicalName || '').toLowerCase();
    const about = { name: def.name, table };
    const guard = guardOf(type, id, { key: `spec-${type}:${table}/${String(id).toLowerCase()}`, label: () => `The ${type} "${def.name}"`, about, definition: JSON.parse(JSON.stringify(definition)) });
    return Object.freeze({
      /** Whether open() has anything to do. */
      opens: (edits) => possible && (any() || edits.length > 0),
      /**
       * Before the run touches the copy: an edit an earlier run left in it is put aside where a conflict waits for the artifact. Answers whether it was; the copy is the
       * server's then. `rewritten`: the run is about to take a part of that edit back, so that the fetch after it would no longer say the copy was kept.
       */
      async open(edits, rewritten = false) {
        if (any()) conflicts().refuseDisplaced(type, id);
        if (!edits.length) return false;
        // A save whose answer was lost may not have arrived: then the server has not moved, and the copy is as good as it was.
        if (any() && conflicts().waits(type, id, true)) return take(type, id, about);
        if (!rewritten) return false;
        try { await familiesOf(provision).session.fetchArtifact(type, id); } catch (error) { if (!(await this.kept(error))) throw error; return true; }
        return false;
      },
      /** Whether `error` is the SDK's refusal to replace the edited copy, and the copy was put aside. */
      kept: async (error) => isKept(error, type) && (await take(type, id, about)),
      /** Whether check() has anything to do. */
      waits: any,
      check: guard.check, settled: guard.settled, end: guard.end,
      /** What a save that failed with `error` stops the build with: a refused one, and a form's whose answer was lost, are written down. */
      async failed(error) {
        passed.delete(String(id).toLowerCase());
        const refusal = [error, error && error.cause].find(guard.isRefused);
        if (refusal) return guard.refused(refusal);
        if (type === 'form' && possible && mayHaveWritten(error)) {
          const row = sentOf(id);
          if (row && 'formxml' in row) await guard.unanswered(row);
        }
        return error;
      },
    });
  };
  // Whether a step of this build may settle it: by the table alone. The service finds a form and a view by its name in any spelling, so a name that differs here says nothing for
  // certain, and the table waits until its views or its forms have been built (areDone).
  const comesTo = (type, table) => (type === 'form' ? (spec.forms || []).map((form) => form.entity) : [...(spec.entities || []).map((entity) => entity.schemaName), ...(spec.views || []).map((view) => view.entity)])
    .some((one) => String(one).toLowerCase() === table);
  const forms = new Map();
  const formOf = (id) => forms.get(String(id).toLowerCase());

  // A declared dashboard an earlier build left unfinished, by its key. It may end in a question too, and it comes after the views and forms: what this build saved of them
  // is not put live before that. Looked for once, in what the store has read already, and only where the spec declares one. One that stops this build for another cause is added as it stops.
  let boards = null;
  const waitingBoards = () => {
    if (boards) return boards;
    boards = new Map();
    const store = run.bindingGroups && run.bindingGroups.store;
    if (!store || !run.has('dashboards') || !(spec.dashboards || []).some((dash) => dash && dash.reconcile === 'declared')) return boards;
    const unfinished = new Set(store.snapshot().units().filter((unit) => !unit.invalid && unit.family === 'dashboard' && unit.attempt).map((unit) => unit.key));
    if (!unfinished.size) return boards;
    const { isDeclaredDashboardOn } = require('./common.js');
    const { dashboardKey } = require('../../features/dashboards/dashboard-reconcile.js');
    for (const dash of spec.dashboards) if (isDeclaredDashboardOn(dash) && unfinished.has(dashboardKey(dash))) boards.set(dashboardKey(dash), dash);
    return boards;
  };
  const tablesShown = (dash) => { const { dashboardTileOpts } = require('./dashboards.js'); return [...new Set((dash.tiles || []).map((tile) => dashboardTileOpts(spec, tile, run.result).targetEntity).filter(Boolean))]; };
  const shownByWaiting = () => [...waitingBoards().values()].flatMap((dash) => tablesShown(dash).map((table) => ({ type: 'dashboard', table, name: dash.name })));
  if (run.owed) run.owed.dashboardsWaiting = shownByWaiting;

  run.saveConflicts = Object.freeze({
    /** A declared dashboard that stopped this build, or that is settled. */
    dashboardStops: (key, dash) => { waitingBoards().set(key, dash); },
    dashboardSettled: (key) => { waitingBoards().delete(key); },
    heard: possible ? heard : null,
    /** The columns this run sent of a form or a view, or null where that is not known for certain. */
    sentOf,
    view: (id, def) => artifact('view', id, def, def),
    /** `form`: what the spec says of it, and `def` what the build makes of that (an automatic layout comes of the table's columns). */
    form(id, def, form) { if (!formOf(id)) forms.set(String(id).toLowerCase(), artifact('form', id, def, [form === undefined ? null : form, def])); return formOf(id); },
    /** Before a later step's save of a form: null where there is nothing to wait for. */
    checkForm(id) {
      if (!any()) return null;
      if (formOf(id)) return formOf(id).check();
      if (conflicts().waits('form', id)) throw new BuildHalt(`Run the same command again with the forms phase, or without --phases: the form ${id} has a change that an earlier save met, and that phase settles it or shows it. The form was not changed.`, { phase: 'pages', code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });
      return null;
    },
    /** Whether a view or a form of `table` that this build still comes to waits to be settled or asked about. What publishes the table after it then covers it, or the build stops before. */
    isPending: (table) => ((left().length > 0 || any()) && ['view', 'form'].some((type) => !done.has(type) && (opts.phases || [`${type}s`]).includes(`${type}s`)
      && [...left().filter((one) => one.type === type), ...(any() ? conflicts().waiting(type) : [])].some(({ id, about }) => about.table === table && !passed.has(String(id).toLowerCase()) && comesTo(type, table)))) || shownByWaiting().some((one) => one.table === table),
    /** The views (the default ones too) or the forms of the spec have all been built: one that still waits is none of them any more. */
    areDone(type) { done.add(type); },
    failedForm: async (id, error) => (formOf(id) ? formOf(id).failed(error) : error),
    /** After the last step that can save a form: what was dropped of an earlier edit is said. Null where there is nothing to wait for. */
    endForm: (id) => (formOf(id) && any() ? formOf(id).end() : null),
    /** A form with `reconcile: "declared"` goes another way too; its id is not known yet where this is asked. */
    refuseDeclaredForm(def, id) {
      const table = String(def.entityLogicalName || '').toLowerCase();
      const one = any() && conflicts().waiting('form').find(({ id: at, about }) => (id ? at.toLowerCase() === String(id).replace(/[{}]/g, '').toLowerCase() : about.table === table && sameName(about.name, def.name)));
      if (one) throw declaredWaits('form', one.id, def.name);
    },
    /** A view with `reconcile: "declared"` goes another way, where nothing checks it against a waiting conflict. */
    refuseDeclared(id, name) {
      if (!any()) return;
      conflicts().refuseDisplaced('view', id);
      if (conflicts().waits('view', id)) throw declaredWaits('view', id, name);
    },
    // A 412 while an unfinished app is being finished is that guard's (features/app/unfinished-app.js): it keeps the change, and the next run asks. A
    // conflict that waits is checked there as well.
    app: (id, name, finishing = false) => Object.freeze({ ...appGuard(id, name), ...(finishing ? { isRefused: () => false } : {}) }),
    /** `cols`: the columns this build saves. */
    defaultView: (id, table, cols) => guardOf('view', id, { key: `default-view:${table}/${String(id).toLowerCase()}`, label: (name) => `The default view ${name ? `"${name}"` : id} of ${table}`, about: { table }, ...(cols ? { unchanged: (copy) => ({ ...copy, columns: cols }) } : {}),
      keep: `To keep the view as it is, put "enrichDefaultViews": false on the table ${table} in the spec and run the same command again (a build then leaves the columns of both default views of this table alone, and new ones have to be added in Power Apps)` }),
    takeApp: (id, name) => take('app', id, { name }),
    /** Whether `error` is the SDK's refusal to replace the app's edited copy, and the copy was put aside: the server's is there then. */
    takeKeptApp: async (error, id, name) => isKept(error, 'app') && (await take('app', id, { name })),
    /** After a fetch that kept an edited copy, because the server has not moved: this run's edits would go over it. Only where a conflict may wait. */
    takeWaitingApp: async (id, name) => any() && (await take('app', id, { name })),
    /** The views of `table` the spec had once and a conflict is waiting for: no edit of this run goes over them. */
    heldViews: (table) => (any() ? conflicts().waiting('view').filter((one) => one.about.table === table && one.about.name).map((one) => one.id) : []),
    /** The default views of `table` a conflict is waiting for. Stops for one of them whose copy stands aside; where its table cannot be told, it may be one. */
    waitingViews: (table) => (left(), any() ? (conflicts().refuseDisplaced('view', undefined, (copy) => !copy || !copy.entityLogicalName || String(copy.entityLogicalName).toLowerCase() === table), conflicts()).waiting('view').filter((one) => one.about.table === table && !one.about.name).map((one) => one.id) : []),
    /** Whether `error` is the SDK's refusal to replace a view's edited copy, and the copy was put aside. */
    takeView: async (error, table) => isKept(error, 'view') && (await take('view', error.id, { table })),
    takeViewCopy: (id, table) => take('view', id, { table }),
    viewVersion: (id) => conflicts().versionOf('view', id),
    /** The save of a default view that follows is held to the copy the server just gave. */
    async holdView(id, table) { there = true; await conflicts().hold(provision, 'view', id, { table }); },
    isUnpublished: (id) => any() && conflicts().unpublished('view', id),
  });
}

/**
 * The tables one of whose views or forms waits to be settled or asked about, but for those in `passed`: [{ type, table }]. Asked when a build has stopped (halt-debts.js), also one that
 * stopped before the steps above were made: publishing what it owes on such a table would put live, unasked, what somebody saved in that view or form.
 */
function tablesWaiting(port, workspaceDir, opts, passed) {
  const conflicts = port.open({ workspaceDir, environment: opts.env, approved: opts.authorizedOverwrite, warn: opts.warn });
  const waiting = ['form', 'view'].flatMap((type) => conflicts.waiting(type).filter(({ id, about }) => about.table && !passed.has(String(id).toLowerCase())).map(({ about }) => ({ type, table: about.table })));
  return waiting.filter((one, i) => waiting.findIndex((other) => other.type === one.type && other.table === one.table) === i);
}

module.exports = { setupSaveConflicts, tablesWaiting };
