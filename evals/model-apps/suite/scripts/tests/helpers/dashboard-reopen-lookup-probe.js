'use strict';
// Preloaded (NODE_OPTIONS --require) into a build's own process: once engine/features/dashboards/dashboard-create-reopen.js has loaded, its reopenedDraft
// export is replaced by a getter whose function notes each call in the file DASHBOARD_REOPEN_PROBE names and then does what the
// export did. Before the dashboard modules moved, host/dashboard-reconcile.js looked reopenedDraft up on that module at each call, so
// a replacement made after load is the one a build calls; the note proves the library path still looks it up there.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const target = path.join(PLUGIN_ROOT, 'engine', 'features', 'dashboards', 'dashboard-create-reopen.js');
const notes = process.env.DASHBOARD_REOPEN_PROBE;
const load = Module._load;
let done = false;
Module._load = function probeLoad(request, parent, isMain) {
  const loaded = load.apply(this, arguments);
  if (!done && notes) {
    let file = null;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { /* not a file this probe watches */ }
    if (file === target && typeof loaded.reopenedDraft === 'function') {
      done = true;
      const original = loaded.reopenedDraft;
      Object.defineProperty(loaded, 'reopenedDraft', {
        configurable: true, enumerable: true,
        get: () => function reopenedDraft(...args) { fs.appendFileSync(notes, 'reopenedDraft\n'); return original(...args); },
      });
    }
  }
  return loaded;
};
