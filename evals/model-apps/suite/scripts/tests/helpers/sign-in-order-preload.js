'use strict';
// `--require`d into a command's process: the order in which it starts its sign-in, loads its modules and first connects. Each event is
// one line of the file SIGN_IN_ORDER_FILE names, written as it happens:
//   az spawn       the Azure CLI's helper process (host/process-runner.js `--tree-call`) was started without waiting for it
//   az spawnSync   the same helper, started and waited for with the process idle
//   load <file>    a plugin file's first load finished, by its path below the plugin with '/' separators (`engine/native-views.js`)
//   connect        a connection to the service was opened
//   open refused   (only with SIGN_IN_ORDER_REFUSE_OPEN) the SDK was asked to open its workspace, and refused
// The helper process is started with no Node flags of its own, so it is not recorded.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const tls = require('node:tls');

const out = process.env.SIGN_IN_ORDER_FILE;
const root = path.resolve(PLUGIN_ROOT) + path.sep;
const note = (line) => fs.appendFileSync(out, `${line}\n`);

for (const via of ['spawn', 'spawnSync']) {
  const real = childProcess[via];
  childProcess[via] = function startNoted(file, args, ...rest) {
    if (Array.isArray(args) && args.includes('--tree-call')) note(`az ${via}`);
    return real.call(this, file, args, ...rest);
  };
}

const seen = new Set();
const realLoad = Module._load;
Module._load = function loadNoted(request, parent, isMain) {
  const exports = realLoad.apply(this, arguments);
  let file = null;
  try { file = Module._resolveFilename(request, parent, isMain); } catch { /* the real load has answered; nothing to name */ }
  if (file !== null && file.startsWith(root) && !seen.has(file)) {
    seen.add(file);
    note(`load ${file.slice(root.length).split(path.sep).join('/')}`);
  }
  if (process.env.SIGN_IN_ORDER_REFUSE_OPEN && file !== null && path.basename(file) === 'maker-sdk.js') {
    return { ...exports, createMakerSdk: (...given) => {
      const sdk = exports.createMakerSdk(...given);
      sdk.initWorkspace = async () => { note('open refused'); throw new Error('the workspace cannot be opened'); };
      return sdk;
    } };
  }
  return exports;
};

const realConnect = tls.connect;
tls.connect = function connectNoted(...args) {
  note('connect');
  return realConnect.apply(this, args);
};
