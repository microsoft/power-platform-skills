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
const isKept = (error, type) => !!error && error.code === 'LOCAL_EDITS_WOULD_BE_LOST' && error.type === type;

function setupSaveConflicts(run) {
  const { spec, opts, provision } = run;
  const port = opts.apply ? run.ports.saveConflicts : undefined;
  const workspaceDir = port ? run.ports.leases.workspaceOf(opts) : undefined;
  let opened = null;
  const conflicts = () => opened || (opened = port.open({ workspaceDir, environment: opts.env, approved: opts.authorizedOverwrite, warn: opts.warn, flags: opts.allowDestructive === true ? '--allow-destructive ' : '' }));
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

  // The forms this attempt has checked: a publish of their table puts nothing live that nobody was asked about (formsWaiting below).
  const passed = (run.owed && run.owed.passedForms) || new Set();
  // One guard per save, whose three calls do nothing until there is a conflict.
  const guardOf = (type, id, about) => {
    let guard = null;
    const open = () => guard || (guard = conflicts().guard(provision, type, id, about));
    return Object.freeze({
      isRefused: (error) => possible && isRefused(error),
      check: async () => { if (any()) await open().check(); },
      settled: (...words) => { if (guard) guard.settled(...words); },
      end: async () => { if (guard) await guard.end(); },
      unanswered: (row) => open().unanswered(row),
      gone: () => open().gone(),
      refused: (...args) => open().refused(...args),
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
      async check() { await guard.check(); passed.add(String(id).toLowerCase()); },
      settled: guard.settled, end: guard.end,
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
  const forms = new Map();
  const formOf = (id) => forms.get(String(id).toLowerCase());

  run.saveConflicts = Object.freeze({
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
    /** Whether a form of `table` that this build still comes to waits to be settled or asked about. Its own publish then sends the whole table, or the build stops before it. */
    formPending: (table) => !!spec.forms && (opts.phases || ['forms']).includes('forms') && any() && conflicts().waiting('form').some(({ id, about }) => about.table === table && !passed.has(String(id).toLowerCase())
      && spec.forms.some((form) => String(form.entity).toLowerCase() === table && (form.name === about.name || String(form.formId || '').replace(/[{}]/g, '').toLowerCase() === String(id).toLowerCase()))),
    failedForm: async (id, error) => (formOf(id) ? formOf(id).failed(error) : error),
    /** After the last step that can save a form: what was dropped of an earlier edit is said. Null where there is nothing to wait for. */
    endForm: (id) => (formOf(id) && any() ? formOf(id).end() : null),
    /** A form with `reconcile: "declared"` goes another way too; its id is not known yet where this is asked. */
    refuseDeclaredForm(def, id) {
      const table = String(def.entityLogicalName || '').toLowerCase();
      const one = any() && conflicts().waiting('form').find(({ id: at, about }) => (id ? at.toLowerCase() === String(id).replace(/[{}]/g, '').toLowerCase() : about.table === table && about.name === def.name));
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
    waitingViews: (table) => (any() ? (conflicts().refuseDisplaced('view', undefined, (copy) => !copy || !copy.entityLogicalName || String(copy.entityLogicalName).toLowerCase() === table), conflicts()).waiting('view').filter((one) => one.about.table === table && !one.about.name).map((one) => one.id) : []),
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
 * The tables one of whose forms waits to be settled or asked about, but for those in `passed`. Asked when a build has stopped (halt-debts.js), also one that stopped before the steps
 * above were made: publishing what it owes on such a table would put live, unasked, what somebody saved in that form.
 */
function formsWaiting(opts, ports, passed) {
  const port = opts.apply && opts.env ? ports.saveConflicts : undefined;
  const workspaceDir = port ? ports.leases.workspaceOf(opts) : undefined;
  try {
    if (!workspaceDir || !port.any(workspaceDir)) return [];
    const waiting = port.open({ workspaceDir, environment: opts.env, approved: opts.authorizedOverwrite, warn: opts.warn }).waiting('form');
    return [...new Set(waiting.filter(({ id, about }) => about.table && !passed.has(String(id).toLowerCase())).map(({ about }) => about.table))];
  } catch { return []; } // a folder that can not be read is the build's own stop
}

module.exports = { setupSaveConflicts, formsWaiting };
