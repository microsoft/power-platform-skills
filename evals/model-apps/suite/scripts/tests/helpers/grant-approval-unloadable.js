'use strict';
// Preloaded (`--require`) into a fresh process to make engine/features/security/grant-approval.js (the grant:role: approval keys) a
// module that cannot be loaded, as in an installation that lost or damaged that one file. The module is loaded where it is first
// needed, not with the operation that needs it, so what each command does when that load fails is part of its contract: a run that
// declares and approves no grant never asks for it, and every run that does must refuse rather than go on without its keys.
const Module = require('node:module');
const path = require('node:path');

const TARGET = '/engine/features/security/grant-approval.js';
const realLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  let resolved = null;
  try { resolved = Module._resolveFilename(request, parent, isMain); } catch { /* not a file this hook refuses */ }
  if (resolved && resolved.split(path.sep).join('/').endsWith(TARGET)) throw new Error('grant-approval.js cannot be loaded in this installation');
  return realLoad.apply(this, arguments);
};
