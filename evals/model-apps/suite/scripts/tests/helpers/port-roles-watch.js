'use strict';
// The watch a run of the suite keeps on the functions operations hand their hosts (helpers/port-roles.js says what the inventory
// of port roles is; helpers/port-roles-preload.js is what watches). Its own module, with nothing of the plugin loaded: the
// runner (scripts/run-tests.js) requires it, and the runner reaches no module that obtains a token.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PRELOAD = path.join(__dirname, 'port-roles-preload.js');

// `install(parent)` makes the run's log in a folder of its own under `parent` (not the suite's temporary folder, which must end
// empty) and answers { env(base), unlisted(), seen(), remove() }: `env` is the environment the suite's processes start from —
// the preload in NODE_OPTIONS, after whatever is there, and the log's path.
function installPortRolesWatch(parent = os.tmpdir(), { all = false } = {}) {
  const dir = fs.mkdtempSync(path.join(parent, 'model-apps-port-roles-'));
  const log = path.join(dir, 'roles.log');
  fs.writeFileSync(log, '');
  const lines = () => [...new Set(fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean))].sort();
  // Each record is 'capability.method<TAB>role': split at the FIRST tab, so a role is compared whole (a member's name can hold a
  // tab, and `x<TAB>!stack` is a role, not the marker).
  const roleOf = (line) => line.slice(line.indexOf('\t') + 1);
  return {
    env(base) {
      const rest = {};
      // Windows names are case-insensitive: every spelling of NODE_OPTIONS already there is folded into the one handed on.
      let options = '';
      for (const [name, value] of Object.entries(base)) {
        if (/^NODE_OPTIONS$/i.test(name)) options = `${options} ${value || ''}`.trim();
        else rest[name] = value;
      }
      // NODE_OPTIONS splits on spaces outside double quotes and reads a backslash inside them as an escape: the path goes
      // quoted, with forward slashes (https://nodejs.org/api/cli.html#node_optionsoptions).
      const preload = `--require "${PRELOAD.replace(/\\/g, '/')}"`;
      // Once: a run started from inside a watched run (a test of this watch) already carries it.
      const watched = options.includes(preload) ? options : `${options} ${preload}`.trim();
      const { MODEL_APPS_PORT_ROLES_ALL: _dropped, ...kept } = rest;
      return { ...kept, NODE_OPTIONS: watched, MODEL_APPS_PORT_ROLES_LOG: log, ...(all ? { MODEL_APPS_PORT_ROLES_ALL: '1' } : {}) };
    },
    /**
     * What the inventory does not list: 'capability.method role' for a function handed at a role, 'capability.method #3' for a
     * call of three arguments to a method the inventory saw with fewer (or never saw called), 'capability.method !unread' for
     * what the watch could not look into. A run that writes the inventory again (`all`) is there to list newly seen roles and
     * positions, so those are not counted — but `!unread` is no role any inventory lists, and fails that run too. The exact
     * `!stack` is the watch's stated limit (port-roles-preload.js STACK): no role, and no failure, in either run.
     */
    unlisted: () => lines().filter((line) => roleOf(line) !== '!stack' && (!all || roleOf(line) === '!unread')).map((line) => line.replace('\t', ' ')),
    seen: lines,
    remove() { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); },
  };
}
function reportUnlisted(unlisted) {
  if (unlisted.length === 0) return '';
  const shown = unlisted.slice(0, 50).map((line) => `  ${line}\n`).join('');
  return `\n${unlisted.length} place(s) where an operation handed its host a function, or an argument position (#n: a call of n arguments), that the inventory of port roles does not list:\n${shown}`
    + 'What an operation hands a port method that asks its host to work is not read by the engine. Say what it is: write the inventory again (scripts/tests/helpers/port-roles.js says how) and review what it adds to engine/tests/fixtures/port-roles.json.\n';
}

module.exports = { installPortRolesWatch, reportUnlisted };
