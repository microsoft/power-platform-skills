'use strict';
// One attempt's saves that can meet a conflict (engine/features/app/save-conflict.js): the app's header and navigation, and the columns of a table's
// default views. A host without the port, and a run with no workspace, keep the copy of a refused save as before.

const { familiesOf } = require('../../support/sdk-families.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');

const REFUSED = 'VERSION_CONFLICT';
const isRefused = (error) => !!error && error.code === REFUSED;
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

  // One guard per save, whose three calls do nothing until there is a conflict.
  const guardOf = (type, id, about) => {
    let guard = null;
    const open = () => guard || (guard = conflicts().guard(provision, type, id, about));
    return Object.freeze({
      isRefused: (error) => possible && isRefused(error),
      check: async () => { if (any()) await open().check(); },
      settled: () => { if (guard) guard.settled(); },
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

  run.saveConflicts = Object.freeze({
    /** A view the spec declares goes another way than the default views' columns, where nothing checks it against a waiting conflict yet. */
    refuseDeclared(id, name) {
      if (!any()) return;
      conflicts().refuseDisplaced('view', id);
      if (!conflicts().waiting('view').some((one) => String(one.id).toLowerCase() === String(id).toLowerCase())) return;
      throw new BuildHalt(`Take the view "${name}" out of the spec's views and run the same command again: that build settles the change of this default view that an earlier save met, or shows it. Then declare the view again. It was not changed: a view the spec declares itself cannot be checked against that change yet.`, { phase: 'views', code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });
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
    /** The default views of `table` a conflict is waiting for. Stops for one of them whose copy stands aside; where its table cannot be told, it may be one. */
    waitingViews: (table) => (any() ? (conflicts().refuseDisplaced('view', undefined, (copy) => !copy || !copy.entityLogicalName || String(copy.entityLogicalName).toLowerCase() === table), conflicts()).waiting('view').filter((one) => one.about.table === table).map((one) => one.id) : []),
    /** Whether `error` is the SDK's refusal to replace a view's edited copy, and the copy was put aside. */
    takeView: async (error, table) => isKept(error, 'view') && (await take('view', error.id, { table })),
    takeViewCopy: (id, table) => take('view', id, { table }),
  });
}

module.exports = { setupSaveConflicts };
